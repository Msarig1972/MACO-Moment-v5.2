import { ExchangeManager } from '../ExchangeManager';
import { CandleCache } from '../CandleCache';
import { ChampionResult } from '../backtest/ChampionSelector';
import { Soldier, SoldierConfig } from './Soldier';
import { CapitalManager } from './CapitalManager';
import { FeeModel } from '../backtest/Phase1Optimizer';
import { movingAverage } from '../backtest/MA';
import { Logger } from '../utils/Logger';
import { OHLCV } from '../types';

export interface ExecutorConfig {
  symbol: string;
  exchange: string;
  champion: ChampionResult;
  exitMode: 'OCO_Only' | 'OCO_Plus_MA';
  leverage: number;
  capitalManager: CapitalManager;
  feeModel?: FeeModel;
}

export interface EntrySignal {
  side: 'long' | 'short';
  entryPrice: number;
  atr: number;
  signal?: any; // Original signal data
}

export interface ExitCondition {
  shouldExit: boolean;
  reason: string;
}

export enum OrderState {
  IDLE = 'IDLE',
  ENTERING = 'ENTERING',
  ACTIVE = 'ACTIVE',
  EXITING = 'EXITING',
  CLOSED = 'CLOSED'
}

/**
 * OrderExecutor handles the entry/exit state machine for a single position
 */
export class OrderExecutor {
  private logger = Logger.getInstance();
  private config: ExecutorConfig;
  private manager: ExchangeManager;
  private cache: CandleCache;
  private soldier?: Soldier;
  private state: OrderState = OrderState.IDLE;
  
  // Position tracking
  private entrySignal?: EntrySignal;
  private entryTime?: number;
  private exitTime?: number;
  private lastMACheck = 0;
  private maCheckIntervalMs = 60000; // Check MA every minute for OCO_Plus_MA
  
  constructor(
    config: ExecutorConfig,
    manager: ExchangeManager,
    cache: CandleCache
  ) {
    this.config = config;
    this.manager = manager;
    this.cache = cache;
  }

  /**
   * Enter a position based on signal
   */
  public async enterPosition(signal: EntrySignal): Promise<void> {
    if (this.state !== OrderState.IDLE) {
      throw new Error(`Cannot enter position in state ${this.state}`);
    }
    
    this.state = OrderState.ENTERING;
    this.entrySignal = signal;
    
    try {
      // Create Soldier if not exists
      if (!this.soldier) {
        const soldierConfig: SoldierConfig = {
          id: `soldier-${this.config.symbol}-${Date.now()}`,
          champion: this.config.champion,
          symbol: this.config.symbol,
          exchange: this.config.exchange,
          leverage: this.config.leverage,
          capitalManager: this.config.capitalManager,
          feeModel: this.config.feeModel
        };
        
        this.soldier = new Soldier(soldierConfig, this.manager);
      }
      
      // Execute OCO order through Soldier
      const result = await this.soldier.executeOCO({
        side: signal.side,
        entryPrice: signal.entryPrice,
        atr: signal.atr
      });
      
      this.entryTime = Date.now();
      this.state = OrderState.ACTIVE;
      
      this.logger.info(
        `Position entered for ${this.config.symbol}: ` +
        `${signal.side} at ${result.avgEntryPrice}, ` +
        `SL/TP set, orderId: ${result.entryOrderId}`
      );
      
    } catch (error) {
      this.state = OrderState.IDLE;
      this.logger.error(`Failed to enter position for ${this.config.symbol}`, error as Error);
      throw error;
    }
  }

  /**
   * Check if exit conditions are met
   */
  public async checkExitCondition(): Promise<ExitCondition | null> {
    if (this.state !== OrderState.ACTIVE) {
      return null;
    }
    
    // For OCO_Only mode, exit is handled by exchange (SL/TP)
    if (this.config.exitMode === 'OCO_Only') {
      // Check if OCO orders have been filled
      const ocoStatus = await this.checkOCOStatus();
      if (ocoStatus.filled) {
        return {
          shouldExit: true,
          reason: ocoStatus.reason || 'OCO_FILLED'
        };
      }
      return null;
    }
    
    // For OCO_Plus_MA mode, also check for MA reversal
    if (this.config.exitMode === 'OCO_Plus_MA') {
      const now = Date.now();
      
      // Throttle MA checks to avoid excessive API calls
      if (now - this.lastMACheck < this.maCheckIntervalMs) {
        return null;
      }
      
      this.lastMACheck = now;
      
      // Check for MA reversal
      const maReversal = await this.checkMAReversal();
      if (maReversal) {
        return {
          shouldExit: true,
          reason: 'MA_REVERSAL'
        };
      }
      
      // Also check OCO status
      const ocoStatus = await this.checkOCOStatus();
      if (ocoStatus.filled) {
        return {
          shouldExit: true,
          reason: ocoStatus.reason || 'OCO_FILLED'
        };
      }
    }
    
    return null;
  }

  /**
   * Exit the position
   */
  public async exitPosition(reason: string): Promise<void> {
    if (this.state !== OrderState.ACTIVE) {
      throw new Error(`Cannot exit position in state ${this.state}`);
    }
    
    this.state = OrderState.EXITING;
    
    try {
      // If MA reversal, cancel OCO and exit at market
      if (reason === 'MA_REVERSAL') {
        await this.exitAtMarket();
      }
      // Otherwise, OCO already handled the exit
      
      this.exitTime = Date.now();
      this.state = OrderState.CLOSED;
      
      this.logger.info(`Position exited for ${this.config.symbol}, reason: ${reason}`);
      
    } catch (error) {
      this.state = OrderState.ACTIVE; // Revert state on error
      this.logger.error(`Failed to exit position for ${this.config.symbol}`, error as Error);
      throw error;
    }
  }

  /**
   * Force exit (e.g., shutdown)
   */
  public async forceExit(reason: string): Promise<void> {
    if (this.state === OrderState.CLOSED || this.state === OrderState.IDLE) {
      return;
    }
    
    try {
      await this.exitAtMarket();
      this.state = OrderState.CLOSED;
      this.logger.info(`Force exited ${this.config.symbol}, reason: ${reason}`);
    } catch (error) {
      this.logger.error(`Failed to force exit ${this.config.symbol}`, error as Error);
    }
  }

  /**
   * Exit at market price
   */
  private async exitAtMarket(): Promise<void> {
    if (!this.soldier || !this.entrySignal) return;
    
    // Cancel any open orders first
    try {
      await this.manager.cancelAllOrders(this.config.symbol);
    } catch (error) {
      this.logger.warn(`Failed to cancel orders for ${this.config.symbol}`, error as Error);
    }
    
    // Place market exit order
    const exitSide = this.entrySignal.side === 'long' ? 'sell' : 'buy';
    
    // Fetch current balance to determine position size
    const balance = await this.manager.fetchBalance();
    const position = this.findPosition(balance);
    
    if (position && position.contracts > 0) {
      await this.manager.placeOCOOrder({
        symbol: this.config.symbol,
        type: 'market',
        side: exitSide,
        amount: position.contracts,
        params: { reduceOnly: true }
      });
    }
  }

  /**
   * Check OCO order status
   */
  private async checkOCOStatus(): Promise<{ filled: boolean; reason?: string }> {
    try {
      const orders = await this.manager.fetchOpenOrders(this.config.symbol);
      
      // If no open orders, position was likely closed
      if (orders.length === 0) {
        return { filled: true, reason: 'NO_OPEN_ORDERS' };
      }
      
      // Check if SL or TP was hit
      const closedOrders = await this.manager.fetchClosedOrders(this.config.symbol);
      const recentClosed = closedOrders.filter(o => 
        o.timestamp && Date.now() - o.timestamp < 300000 // Last 5 mins
      );
      
      for (const order of recentClosed) {
        if (order.type === 'stop' || order.type === 'stop_loss') {
          return { filled: true, reason: 'SL' };
        }
        if (order.type === 'limit' && order.reduceOnly) {
          return { filled: true, reason: 'TP' };
        }
      }
      
      return { filled: false };
      
    } catch (error) {
      this.logger.error(`Error checking OCO status for ${this.config.symbol}`, error as Error);
      return { filled: false };
    }
  }

  /**
   * Check for MA reversal (for OCO_Plus_MA mode)
   */
  private async checkMAReversal(): Promise<boolean> {
    if (!this.entrySignal) return false;
    
    try {
      const { champion } = this.config;
      const timeframe = champion.combo.timeframe;
      
      // Fetch recent candles
      const candles = await this.fetchRecentCandles(timeframe);
      if (!candles || candles.length < 2) return false;
      
      // Calculate current MAs
      const closes = candles.map(c => c.close);
      const fastMA = movingAverage(
        champion.combo.maType as 'SMA' | 'EMA' | 'WMA' | 'HMA',
        closes,
        champion.combo.fast
      );
      const slowMA = movingAverage(
        champion.combo.maType as 'SMA' | 'EMA' | 'WMA' | 'HMA',
        closes,
        champion.combo.slow
      );
      
      // Get latest values
      const len = fastMA.length;
      const currFast = fastMA[len - 1];
      const currSlow = slowMA[len - 1];
      const prevFast = fastMA[len - 2];
      const prevSlow = slowMA[len - 2];
      
      if (isNaN(currFast) || isNaN(currSlow) || isNaN(prevFast) || isNaN(prevSlow)) {
        return false;
      }
      
      // Check for reversal based on entry direction
      if (this.entrySignal.side === 'long') {
        // Exit long if bearish crossover
        return prevFast >= prevSlow && currFast < currSlow;
      } else {
        // Exit short if bullish crossover
        return prevFast <= prevSlow && currFast > currSlow;
      }
      
    } catch (error) {
      this.logger.error(`Error checking MA reversal for ${this.config.symbol}`, error as Error);
      return false;
    }
  }

  /**
   * Fetch recent candles for MA calculation
   */
  private async fetchRecentCandles(timeframe: string): Promise<OHLCV[] | null> {
    const { champion } = this.config;
    const warmupBars = Math.ceil(champion.combo.slow * 1.15);
    const tfMs = this.getTimeframeMs(timeframe);
    const since = Date.now() - (warmupBars * tfMs);
    
    return await this.cache.get(
      this.config.exchange,
      this.config.symbol,
      timeframe,
      since
    );
  }

  /**
   * Find position in balance
   */
  private findPosition(balance: any): { contracts: number } | null {
    // This varies by exchange
    // For Binance futures:
    if (balance.info && balance.info.positions) {
      const pos = balance.info.positions.find((p: any) => 
        p.symbol === this.config.symbol.replace('/', '')
      );
      if (pos && Math.abs(pos.positionAmt) > 0) {
        return { contracts: Math.abs(pos.positionAmt) };
      }
    }
    
    // For other exchanges, adapt as needed
    return null;
  }

  /**
   * Get timeframe in milliseconds
   */
  private getTimeframeMs(timeframe: string): number {
    const map: Record<string, number> = {
      '3m': 3 * 60 * 1000,
      '5m': 5 * 60 * 1000,
      '15m': 15 * 60 * 1000,
      '1h': 60 * 60 * 1000,
      '4h': 4 * 60 * 60 * 1000,
      '1d': 24 * 60 * 60 * 1000
    };
    return map[timeframe] || 5 * 60 * 1000;
  }

  /**
   * Get current state
   */
  public getState(): OrderState {
    return this.state;
  }

  /**
   * Get soldier instance
   */
  public getSoldier(): Soldier | undefined {
    return this.soldier;
  }

  /**
   * Cleanup
   */
  public dispose(): void {
    if (this.soldier) {
      this.soldier.dispose();
      this.soldier = undefined;
    }
  }
}
