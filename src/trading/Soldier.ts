import { ExchangeManager } from '../ExchangeManager';
import { CapitalManager } from './CapitalManager';
import { TradeManager } from './TradeManager';
import { ChampionResult } from '../backtest/ChampionSelector';
import { FeeModel } from '../backtest/Phase1Optimizer';
import { Logger } from '../utils/Logger';
import { v4 as uuidv4 } from 'uuid';

export interface SoldierConfig {
  id: string;
  champion: ChampionResult;
  symbol: string;
  exchange: string;
  leverage: number;
  capitalManager: CapitalManager;
  feeModel?: FeeModel; // optional fee model for net PnL calc
  requireManualStart?: boolean; // v5.2: Prevent auto-start, require manual trigger
}

export interface EntryParams {
  side: 'long' | 'short';
  entryPrice: number;        // current/desired market price
  atr: number;               // ATR at entry
  quantityOverride?: number; // optional amount override in base asset
}

export interface ExecutionResult {
  entryOrderId: string;
  exitOrderId: string; // the one that actually filled
  exitReason: 'SL' | 'TP';
  avgEntryPrice: number;
  avgExitPrice: number;
  quantity: number;
  pnlCurrency: number;
  pnlPercent: number;
}

export class Soldier {
  private static activeSymbols: Set<string> = new Set();
  private logger = Logger.getInstance();
  public readonly id: string;
  private config: SoldierConfig;
  private manager: ExchangeManager;
  private capitalManager: CapitalManager;
  private tradeManager?: TradeManager;
  private tradeTimestamps: number[] = [];
  private _status: 'ready' | 'active' | 'idle' | 'paused' | 'stopped' = 'ready';
  private _isActive = false;
  private _currentPosition?: any;  // Reserved for future use
  private _startedAt?: number;
  public deployedAt: string;
  public initialCapitalU: number;
  public tradesCount: number = 0;

  constructor(
    config: SoldierConfig,
    manager: ExchangeManager,
    tradeManager?: TradeManager
  ) {
    this.id = config.id || `soldier_${uuidv4()}`;
    this.config = config;
    this.manager = manager;
    this.capitalManager = config.capitalManager;
    this.tradeManager = tradeManager;
    this.deployedAt = new Date().toISOString();
    this.initialCapitalU = this.capitalManager.getCapital();

    if (Soldier.activeSymbols.has(config.symbol)) {
      throw new Error(`A Soldier is already active for ${config.symbol}`);
    }
    Soldier.activeSymbols.add(config.symbol);
  }

  public dispose(): void {
    Soldier.activeSymbols.delete(this.config.symbol);
  }

  public get symbol(): string { return this.config.symbol; }
  public get leverage(): number { return this.config.leverage; }
  public getStatus(): string { return this._status; }
  public getTradeHistory(): any[] { return this.tradeTimestamps; }
  public getChampion(): ChampionResult | undefined { return this.config.champion; }
  public getPnL(): number { return this.capitalManager.getCapital() - this.initialCapitalU; }
  public get isActive(): boolean { return this._isActive; }
  public get startedAt(): number | undefined { return this._startedAt; }

  /**
   * Check if can trade (respects 6 trades/24h limit)
   */
  private canTrade(): boolean {
    // If TradeManager is available, use it for validation
    if (this.tradeManager) {
      const direction = 'long'; // Default, will be overridden in actual trade
      const validation = this.tradeManager.validateTrade(
        this.config.symbol,
        this.id,
        direction
      );
      return validation.canTrade;
    }
    
    // Fallback to local tracking
    const now = Date.now();
    const cutoff = now - 24 * 60 * 60 * 1000;
    
    // Remove old timestamps
    this.tradeTimestamps = this.tradeTimestamps.filter(t => t > cutoff);
    
    // Check limit
    return this.tradeTimestamps.length < 6;
  }

  /**
   * Compute OCO SL/TP from champion risk config
   */
  private computeStops(side: 'long' | 'short', entryPrice: number, atr: number): { stopLoss: number; takeProfit: number } {
    const { slMultiplier, tpMultiplier } = this.config.champion.riskConfig;
    const slDist = atr * slMultiplier;
    const tpDist = slDist * tpMultiplier;

    if (side === 'long') {
      return {
        stopLoss: entryPrice - slDist,
        takeProfit: entryPrice + tpDist
      };
    } else {
      return {
        stopLoss: entryPrice + slDist,
        takeProfit: entryPrice - tpDist
      };
    }
  }

  /**
   * Position sizing in base asset amount
   */
  private computeAmount(entryPrice: number, quantityOverride?: number): number {
    if (quantityOverride && quantityOverride > 0) return quantityOverride;

    const capital = this.capitalManager.getCapital();
    const notional = capital * this.config.leverage;
    const amount = notional / entryPrice;
    return Math.max(amount, 0);
  }

  /**
   * Start the soldier (manual trigger required in v5.2)
   * Transitions from READY → ACTIVE state
   */
  public async start(): Promise<void> {
    if (this._status !== 'ready') {
      throw new Error(`Cannot start soldier in ${this._status} state. Must be 'ready'.`);
    }
    
    // Validate capital configuration
    const capital = this.capitalManager.getCapital();
    const goal = this.capitalManager.getGoal();
    
    if (!capital || capital < 1) {
      throw new Error(`Invalid capital: ${capital}. Must be at least $1.`);
    }
    
    if (!goal || goal <= capital) {
      throw new Error(`Invalid goal: ${goal}. Must be greater than capital ${capital}.`);
    }
    
    this._status = 'active';
    this._isActive = true;
    this._startedAt = Date.now();
    
    this.logger.info(
      `🚀 Soldier ${this.id} started trading on ${this.config.symbol} ` +
      `with champion ${this.config.champion.combo.maType} ` +
      `${this.config.champion.combo.fast}/${this.config.champion.combo.slow} ` +
      `Capital: $${capital} Goal: $${goal}`
    );
  }
  
  /**
   * Stop the soldier
   * Transitions to STOPPED state and closes any open positions
   */
  public async stop(): Promise<void> {
    if (this._status === 'stopped') {
      return; // Already stopped
    }
    
    this._status = 'stopped';
    this._isActive = false;
    
    // TODO: Close any open positions
    if (this._currentPosition) {
      this.logger.info(`Closing position for soldier ${this.id} on stop`);
      // await this.closePosition();
    }
    
    this.logger.info(`🛑 Soldier ${this.id} stopped`);
  }
  
  /**
   * Pause the soldier
   * Transitions to PAUSED state but keeps positions open
   */
  public pause(): void {
    if (this._status === 'active') {
      this._status = 'paused';
      this._isActive = false;
      this.logger.info(`⏸️ Soldier ${this.id} paused`);
    }
  }
  
  /**
   * Resume the soldier from pause
   * Transitions from PAUSED → ACTIVE
   */
  public resume(): void {
    if (this._status === 'paused') {
      this._status = 'active';
      this._isActive = true;
      this.logger.info(`▶️ Soldier ${this.id} resumed`);
    }
  }
  
  /**
   * Execute an OCO trade using live ExchangeManager
   * Only allowed when soldier is ACTIVE
   */
  public async executeOCO(params: EntryParams): Promise<ExecutionResult> {
    // Check if soldier is active
    if (this._status !== 'active') {
      throw new Error(`Soldier ${this.id} is not active (status: ${this._status}). Cannot execute trades.`);
    }
    // Validate trade with TradeManager if available
    if (this.tradeManager) {
      const validation = this.tradeManager.validateTrade(
        this.config.symbol,
        this.id,
        params.side
      );
      
      if (!validation.canTrade) {
        throw new Error(validation.reason || `Trade not allowed for ${this.config.symbol}`);
      }
    } else if (!this.canTrade()) {
      // Fallback to local validation
      throw new Error(`Soldier ${this.id} has reached 24h trade limit`);
    }

    const side = params.side === 'long' ? 'buy' : 'sell';

    // Try to set leverage (best effort)
    await this.manager.setLeverage(this.config.symbol, this.config.leverage);

    const { stopLoss, takeProfit } = this.computeStops(params.side, params.entryPrice, params.atr);
    const amount = this.computeAmount(params.entryPrice, params.quantityOverride);

    this.logger.info(`Soldier ${this.config.id} placing OCO on ${this.config.symbol} side=${side} amt=${amount.toFixed(6)} SL=${stopLoss} TP=${takeProfit}`);

    const oco = await this.manager.placeOCOOrder({
      symbol: this.config.symbol,
      type: 'market',
      side,
      amount,
      price: undefined,
      stopLoss,
      takeProfit,
      params: { leverage: this.config.leverage }
    });

    // Monitor child orders and compute PnL
    const result = await this.monitorAndFinalize(oco.orderId, oco.stopLossOrderId!, oco.takeProfitOrderId!, amount, params.side);

    // Apply capital update with reinvest logic
    this.config.capitalManager.applyPnL(result.pnlCurrency);

    // Track guardrail usage
    this.tradeTimestamps.push(Date.now());

    return result;
  }

  private async monitorAndFinalize(
    entryOrderId: string,
    slOrderId: string,
    tpOrderId: string,
    quantity: number,
    dir: 'long' | 'short'
  ): Promise<ExecutionResult> {
    // Compute average entry price from main order fills if available
    const entryOrder = await this.manager.fetchOrder(entryOrderId, this.config.symbol).catch(() => null);
    const avgEntryPrice = this.computeAvgPrice(entryOrder) || 0;

    let exitId = '';
    let exitReason: 'SL' | 'TP' = 'TP';
    let exitOrder: any = null;

    // Poll until one exit is closed
    /* eslint-disable no-constant-condition */
    while (true) {
      const sl = await this.manager.fetchOrder(slOrderId, this.config.symbol).catch(() => null);
      const tp = await this.manager.fetchOrder(tpOrderId, this.config.symbol).catch(() => null);

      const slClosed = sl && sl.status === 'closed';
      const tpClosed = tp && tp.status === 'closed';

      if (slClosed || tpClosed) {
        if (slClosed) { exitId = slOrderId; exitReason = 'SL'; exitOrder = sl; }
        if (tpClosed) { exitId = tpOrderId; exitReason = 'TP'; exitOrder = tp; }
        break;
      }

      await new Promise(r => setTimeout(r, 1500));
    }

    // Try cancel the other order to cleanup (if still open)
    try {
      const otherId = exitReason === 'SL' ? tpOrderId : slOrderId;
      const other = await this.manager.fetchOrder(otherId, this.config.symbol).catch(() => null);
      if (other && other.status !== 'canceled' && other.status !== 'closed') {
        await this.manager.cancelOrder(otherId, this.config.symbol);
      }
    } catch {}

    const avgExitPrice = this.computeAvgPrice(exitOrder) || 0;

    // Compute PnL in currency
    const grossPct = dir === 'long'
      ? (avgExitPrice - avgEntryPrice) / avgEntryPrice
      : (avgEntryPrice - avgExitPrice) / avgEntryPrice;

    const capital = this.config.capitalManager.getCapital();
    const feeBps = this.config.feeModel ? (this.config.feeModel.feeBps + this.config.feeModel.slippageBps) : 0;
    const feePct = (2 * feeBps) / 10000; // entry+exit
    const netPct = grossPct - feePct;

    const pnlCurrency = netPct * capital;

    return {
      entryOrderId,
      exitOrderId: exitId,
      exitReason,
      avgEntryPrice,
      avgExitPrice,
      quantity,
      pnlCurrency,
      pnlPercent: netPct
    };
  }

  private computeAvgPrice(order: any): number | null {
    if (!order) return null;
    if (order.average) return Number(order.average);
    if (order.fills && Array.isArray(order.fills) && order.fills.length > 0) {
      let qty = 0; let pv = 0;
      for (const f of order.fills) {
        const q = Number(f.amount || f.qty || f.size || 0);
        const p = Number(f.price || 0);
        qty += q; pv += q * p;
      }
      return qty > 0 ? pv / qty : null;
    }
    if (order.price) return Number(order.price);
    return null;
  }
}
