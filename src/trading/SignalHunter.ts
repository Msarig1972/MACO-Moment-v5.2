import { EventEmitter } from 'events';
import { MomentumScanner } from '../scanner/MomentumScanner';
import { ChampionResult } from '../backtest/ChampionSelector';
import { movingAverage } from '../backtest/MA';
import { CandleCache } from '../CandleCache';
import { ExchangeManager } from '../ExchangeManager';
import { Soldier } from './Soldier';
import { OrderExecutor } from './OrderExecutor';
import { TradeManager, TradeRecord } from './TradeManager';
import { Logger } from '../utils/Logger';
import { OHLCV } from '../types';

export interface TradableSignal {
  symbol: string;
  exchange: string;
  champion: ChampionResult;
  signalType: 'bullish' | 'bearish';
  signalStrength: number; // 0-1, based on MA separation
  timestamp: number;
  candles: OHLCV[];
  fastMA: number;
  slowMA: number;
  currentPrice: number;
  atr?: number;
}

export interface SignalHunterConfig {
  scanIntervalMs: number; // How often to scan for signals (e.g., 60000 for 1min)
  signalMaxAgeMs: number; // Max age for valid signals (e.g., 3600000 for 1h)
  cooldownMs: number;     // Normal cooldown between trades on same symbol (4h = 14400000)
  topN: number;           // Number of top gainers to monitor
  exchanges: string[];
}

export interface ActivePosition {
  symbol: string;
  soldier: Soldier;
  executor: OrderExecutor;
  entryTime: number;
  exitTime?: number;
  lastSignal: TradableSignal;
  tradeRecord?: TradeRecord;
}

export class SignalHunter extends EventEmitter {
  private logger = Logger.getInstance();
  private config: SignalHunterConfig;
  private scanner: MomentumScanner;
  private cache: CandleCache;
  // private exchangeManagers: Map<string, ExchangeManager>; // Not used after refactor
  private champions: Map<string, ChampionResult>;
  private tradeManager: TradeManager;
  
  // Tracking
  private activePositions: Map<string, ActivePosition> = new Map();
  private scanTimer?: NodeJS.Timeout;
  private isScanning = false;
  private lastOptimizationTime = 0;

  constructor(
    config: SignalHunterConfig,
    scanner: MomentumScanner,
    cache: CandleCache,
    _exchangeManagers: Map<string, ExchangeManager>, // Not used after refactor
    champions: Map<string, ChampionResult>,
    tradeManager: TradeManager
  ) {
    super();
    this.config = config;
    this.scanner = scanner;
    this.cache = cache;
    // this.exchangeManagers = exchangeManagers; // Not stored after refactor
    this.champions = champions;
    this.tradeManager = tradeManager;
  }

  /**
   * Start hunting for signals
   */
  public async start(): Promise<void> {
    this.logger.info('SignalHunter starting...');
    
    // Initial scan
    await this.scanForSignals();
    
    // Schedule periodic scans
    this.scanTimer = setInterval(async () => {
      if (!this.isScanning) {
        await this.scanForSignals();
      }
    }, this.config.scanIntervalMs);
    
    this.emit('started');
  }

  /**
   * Stop hunting
   */
  public async stop(): Promise<void> {
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = undefined;
    }
    
    // Close all active positions
    for (const [symbol, position] of this.activePositions) {
      await position.executor.forceExit('SHUTDOWN');
      this.activePositions.delete(symbol);
    }
    
    this.emit('stopped');
    this.logger.info('SignalHunter stopped');
  }

  /**
   * Main scanning logic
   */
  private async scanForSignals(): Promise<void> {
    if (this.isScanning) return;
    this.isScanning = true;
    
    try {
      // Get current tradable signals list (top N gainers with champions)
      const signals = await this.getTradableSignals();
      
      // Filter to signals ≤ 1h old
      const validSignals = signals.filter(
        s => Date.now() - s.timestamp <= this.config.signalMaxAgeMs
      );
      
      this.logger.debug(`Found ${validSignals.length} valid signals`);
      
      // Emit all valid signals for FIFO processing by server
      // Don't process them here - let server handle exclusivity and FIFO
      for (const signal of validSignals) {
        this.emit('signal', {
          symbol: signal.symbol,
          type: 'entry',
          price: signal.currentPrice,
          direction: signal.signalType === 'bullish' ? 'long' : 'short',
          champion: signal.champion,
          signalStrength: signal.signalStrength,
          timestamp: signal.timestamp,
          atr: signal.atr,
          isReversal: false  // Will be determined by server based on last position
        });
        
        this.logger.info(`📡 Emitted ${signal.signalType} signal for ${signal.symbol} at ${signal.currentPrice}`);
      }
      
      // Check for exits based on champion exit modes
      await this.checkActivePositions();
      
      // Trigger optimization if needed
      await this.checkOptimizationTrigger();
      
    } catch (error) {
      this.logger.error('Error scanning for signals', error as Error);
    } finally {
      this.isScanning = false;
    }
  }

  /**
   * Get tradable signals from scanner and calculate MA crossovers
   */
  private async getTradableSignals(): Promise<TradableSignal[]> {
    const signals: TradableSignal[] = [];
    
    // Get top N gainers from scanner
    const scanResult = await this.scanner.scan({
      topN: this.config.topN,
      minVolume24h: 1_000_000,
      excludeStablecoins: true,
      exchanges: this.config.exchanges,
      cacheResults: true
    });
    
    // For each gainer with a champion, check for MA signals
    for (const gainer of scanResult.topGainers) {
      const champion = this.champions.get(gainer.symbol);
      if (!champion) continue;
      
      // Fetch recent candles for MA calculation
      const candles = await this.fetchCandlesForSignal(
        gainer.symbol,
        champion.combo.timeframe,
        champion.combo.fast,
        champion.combo.slow
      );
      
      if (!candles || candles.length === 0) continue;
      
      // Calculate MAs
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
      
      // Check for crossover
      const signal = this.detectCrossover(
        candles,
        fastMA,
        slowMA,
        gainer.symbol,
        gainer.exchange,
        champion
      );
      
      if (signal) {
        signals.push(signal);
      }
    }
    
    return signals;
  }

  /**
   * Detect MA crossover and create signal
   */
  private detectCrossover(
    candles: OHLCV[],
    fastMA: number[],
    slowMA: number[],
    symbol: string,
    exchange: string,
    champion: ChampionResult
  ): TradableSignal | null {
    const len = candles.length;
    if (len < 2) return null;
    
    // Get last two valid MA values
    const currFast = fastMA[len - 1];
    const currSlow = slowMA[len - 1];
    const prevFast = fastMA[len - 2];
    const prevSlow = slowMA[len - 2];
    
    if (isNaN(currFast) || isNaN(currSlow) || isNaN(prevFast) || isNaN(prevSlow)) {
      return null;
    }
    
    // Check for bullish crossover
    if (prevFast <= prevSlow && currFast > currSlow) {
      const separation = Math.abs(currFast - currSlow) / currSlow;
      return {
        symbol,
        exchange,
        champion,
        signalType: 'bullish',
        signalStrength: Math.min(separation * 100, 1), // Normalize to 0-1
        timestamp: Date.now(),
        candles,
        fastMA: currFast,
        slowMA: currSlow,
        currentPrice: candles[len - 1].close
      };
    }
    
    // Check for bearish crossover
    if (prevFast >= prevSlow && currFast < currSlow) {
      const separation = Math.abs(currSlow - currFast) / currFast;
      return {
        symbol,
        exchange,
        champion,
        signalType: 'bearish',
        signalStrength: Math.min(separation * 100, 1),
        timestamp: Date.now(),
        candles,
        fastMA: currFast,
        slowMA: currSlow,
        currentPrice: candles[len - 1].close
      };
    }
    
    return null;
  }

  // Deprecated functions removed - signal processing now handled by server with FIFO logic

  /**
   * Check active positions for exit conditions
   */
  private async checkActivePositions(): Promise<void> {
    for (const [symbol, position] of this.activePositions) {
      try {
        // Check if exit is needed based on exit mode
        const shouldExit = await position.executor.checkExitCondition();
        
        if (shouldExit) {
          await this.exitPosition(symbol, shouldExit.reason);
        }
      } catch (error) {
        this.logger.error(`Error checking position ${symbol}`, error as Error);
      }
    }
  }

  /**
   * Exit a position
   */
  private async exitPosition(symbol: string, reason: string): Promise<void> {
    const position = this.activePositions.get(symbol);
    if (!position) return;
    
    try {
      // Execute exit through OrderExecutor
      await position.executor.exitPosition(reason);
      
      // Record exit time
      position.exitTime = Date.now();
      
      // Record trade exit with TradeManager
      if (position.tradeRecord) {
        // Calculate P&L (simplified - should get from actual execution)
        const exitPrice = position.lastSignal.currentPrice; // Get actual exit price
        const entryPrice = position.tradeRecord.entryPrice;
        const direction = position.tradeRecord.direction;
        const pnl = direction === 'long' 
          ? (exitPrice - entryPrice) * 100 // Simplified P&L calculation
          : (entryPrice - exitPrice) * 100;
        
        await this.tradeManager.recordExit(
          position.tradeRecord.id,
          exitPrice,
          reason,
          pnl
        );
      }
      
      // Remove from active
      this.activePositions.delete(symbol);
      
      // Cleanup soldier
      position.soldier.dispose();
      
      this.logger.info(`Exited position on ${symbol}, reason: ${reason}`);
      this.emit('positionExited', { symbol, reason, position });
      
    } catch (error) {
      this.logger.error(`Failed to exit position ${symbol}`, error as Error);
    }
  }

  /**
   * Check if new optimization should be triggered
   */
  private async checkOptimizationTrigger(): Promise<void> {
    const now = Date.now();
    const timeSinceLastOpt = now - this.lastOptimizationTime;
    
    // Trigger if recent exits and >1h since last optimization
    const recentTrades = this.tradeManager.getTrades({ since: now - 3600000 });
    const hasRecentExits = recentTrades.some(t => t.exitTime);
    
    if (hasRecentExits && timeSinceLastOpt > 3600000) {
      this.logger.info('Triggering new optimization cycle');
      this.emit('optimizationNeeded');
      this.lastOptimizationTime = now;
    }
  }

  /**
   * Fetch candles for signal detection
   */
  private async fetchCandlesForSignal(
    symbol: string,
    timeframe: string,
    _fastPeriod: number,
    slowPeriod: number
  ): Promise<OHLCV[] | null> {
    const warmupBars = Math.ceil(slowPeriod * 1.15);
    const tfMs = this.getTimeframeMs(timeframe);
    const since = Date.now() - (warmupBars * tfMs);
    
    // Try to get from cache first
    const candles = await this.cache.get(
      this.config.exchanges[0], // Use first exchange as default
      symbol,
      timeframe,
      since
    );
    
    return candles;
  }

  /**
   * Calculate ATR for position sizing
   * @deprecated - Not used after signal processing moved to server
   */
  private async calculateATR(candles: OHLCV[], period: number = 14): Promise<number> {
    if (candles.length < period) return 0;
    
    const trs: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;
      
      const tr = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      trs.push(tr);
    }
    
    // Simple average for last N periods
    const recentTRs = trs.slice(-period);
    const atr = recentTRs.reduce((sum, tr) => sum + tr, 0) / recentTRs.length;
    
    return atr;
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
   * Get active positions count
   */
  public getActivePositions(): Map<string, ActivePosition> {
    return this.activePositions;
  }

  /**
   * Get trade history
   */
  public getTradeHistory(options?: {
    symbol?: string;
    limit?: number;
    since?: number;
  }): TradeRecord[] {
    return this.tradeManager.getTrades(options);
  }

  /**
   * Update champions (after re-optimization)
   */
  public updateChampions(champions: Map<string, ChampionResult>): void {
    this.champions = champions;
    this.logger.info(`Updated champions for ${champions.size} symbols`);
  }
}
