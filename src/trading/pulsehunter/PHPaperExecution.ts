export type PHPaperSide = 'LONG' | 'SHORT';

export type PHPaperTradeStatus = 'OPEN' | 'CLOSED' | 'STOPPED' | 'TP_HIT';

export type PHPaperExitReason =
  | 'SL_HIT'
  | 'TP_HIT'
  | 'EXIT_GATED_CONFIRM'
  | 'TIME_STOP'
  | 'MANUAL';

export interface PHPaperExecutionConfig {
  feeBps: number;
  slippageBps: number;
  delayMs: number;
  defaultLeverage: number;
  defaultMarketType: string;
}

export interface PHPaperTrade {
  id: number;
  tradeId: string;
  traceId: string;
  soldierId: string;
  symbol: string;
  side: PHPaperSide;
  marketType: string;
  leverage: number;

  entryTs: number;
  entrySignalPrice: number;
  entryFillPrice: number;
  entryQty: number;
  entryNotional: number;

  exitTs: number | null;
  exitSignalPrice: number | null;
  exitFillPrice: number | null;
  exitQty: number | null;
  exitNotional: number | null;

  feesTotal: number;
  feeModelUsed: string;
  slippageBpsUsed: number;
  delayMsUsed: number;

  realizedPnlUsd: number | null;
  realizedPnlPct: number | null;

  maePct: number;
  mfePct: number;
  durationMin: number | null;

  status: PHPaperTradeStatus;
  exitReason: PHPaperExitReason | null;

  // Compatibility fields used by Database trade_logs helpers
  direction: 'long' | 'short';
  entryTime: string;
  entryTimestamp: number;
  entryPrice: number;
  exitTime: string | null;
  exitTimestamp: number | null;
  exitPrice: number | null;
  pnlPercent: number | null;
  pnlDollar: number | null;
  source: 'PAPER';
}

export class PHPaperExecution {
  private readonly feeBps: number;
  private readonly slippageBps: number;
  private readonly delayMs: number;
  private readonly defaultLeverage: number;
  private readonly defaultMarketType: string;

  constructor(config: PHPaperExecutionConfig) {
    this.feeBps = Number.isFinite(config.feeBps) ? config.feeBps : 4;
    this.slippageBps = Number.isFinite(config.slippageBps) ? config.slippageBps : 0;
    this.delayMs = Number.isFinite(config.delayMs) ? config.delayMs : 0;
    this.defaultLeverage = Number.isFinite(config.defaultLeverage) && config.defaultLeverage > 0
      ? config.defaultLeverage
      : 3;
    this.defaultMarketType = config.defaultMarketType || 'Futures USD-M';
  }

  public openTrade(params: {
    id: number;
    traceId: string;
    soldierId: string;
    symbol: string;
    side: PHPaperSide;
    signalPrice: number;
    capital: number;
    leverage?: number;
    marketType?: string;
    timestamp?: number;
  }): PHPaperTrade {
    const leverage = this.normalizeLeverage(params.leverage);
    const marketType = params.marketType || this.defaultMarketType;
    const now = params.timestamp ?? Date.now();

    const entrySignalPrice = Number(params.signalPrice);
    const entryFillPrice = this.applySlippage(entrySignalPrice, params.side, true);
    const entryNotional = this.computeEntryNotional(Number(params.capital), leverage, marketType);
    const entryQty = entryFillPrice > 0 ? entryNotional / entryFillPrice : 0;
    const entryFee = this.feeForNotional(entryNotional);

    return {
      id: params.id,
      tradeId: String(params.id),
      traceId: params.traceId,
      soldierId: params.soldierId,
      symbol: params.symbol,
      side: params.side,
      marketType,
      leverage,

      entryTs: now,
      entrySignalPrice,
      entryFillPrice,
      entryQty,
      entryNotional,

      exitTs: null,
      exitSignalPrice: null,
      exitFillPrice: null,
      exitQty: null,
      exitNotional: null,

      feesTotal: entryFee,
      feeModelUsed: `${this.feeBps}bps_taker_assumed`,
      slippageBpsUsed: this.slippageBps,
      delayMsUsed: this.delayMs,

      realizedPnlUsd: null,
      realizedPnlPct: null,

      maePct: 0,
      mfePct: 0,
      durationMin: null,

      status: 'OPEN',
      exitReason: null,

      direction: params.side === 'LONG' ? 'long' : 'short',
      entryTime: new Date(now).toISOString(),
      entryTimestamp: now,
      entryPrice: entryFillPrice,
      exitTime: null,
      exitTimestamp: null,
      exitPrice: null,
      pnlPercent: null,
      pnlDollar: null,
      source: 'PAPER'
    };
  }

  public closeTrade(params: {
    trade: PHPaperTrade;
    signalPrice: number;
    reason: PHPaperExitReason;
    timestamp?: number;
  }): PHPaperTrade {
    const now = params.timestamp ?? Date.now();
    const exitSignalPrice = Number(params.signalPrice);
    const exitFillPrice = this.applySlippage(exitSignalPrice, params.trade.side, false);
    const exitQty = params.trade.entryQty;
    const exitNotional = exitFillPrice * exitQty;
    const exitFee = this.feeForNotional(exitNotional);
    const feesTotal = params.trade.feesTotal + exitFee;

    const grossPnl = params.trade.side === 'LONG'
      ? (exitFillPrice - params.trade.entryFillPrice) * exitQty
      : (params.trade.entryFillPrice - exitFillPrice) * exitQty;
    const realizedPnlUsd = grossPnl - feesTotal;
    const baseNotional = params.trade.entryNotional || 1;
    const realizedPnlPct = (realizedPnlUsd / baseNotional) * 100;

    const durationMin = Math.max(0, (now - params.trade.entryTs) / 60000);
    const status: PHPaperTradeStatus = params.reason === 'SL_HIT'
      ? 'STOPPED'
      : params.reason === 'TP_HIT'
        ? 'TP_HIT'
        : 'CLOSED';

    return {
      ...params.trade,
      exitTs: now,
      exitSignalPrice,
      exitFillPrice,
      exitQty,
      exitNotional,
      feesTotal,
      realizedPnlUsd,
      realizedPnlPct,
      durationMin,
      status,
      exitReason: params.reason,
      exitTime: new Date(now).toISOString(),
      exitTimestamp: now,
      exitPrice: exitFillPrice,
      pnlPercent: realizedPnlPct,
      pnlDollar: realizedPnlUsd
    };
  }

  public markExtremes(trade: PHPaperTrade, currentPrice: number): PHPaperTrade {
    const side = trade.side;
    const entry = trade.entryFillPrice || 1;
    const current = Number(currentPrice);
    if (!Number.isFinite(current) || current <= 0) {
      return trade;
    }

    const rawMovePct = side === 'LONG'
      ? ((current - entry) / entry) * 100
      : ((entry - current) / entry) * 100;

    const mfePct = Math.max(trade.mfePct || 0, rawMovePct);
    const maePct = Math.min(trade.maePct || 0, rawMovePct);

    return {
      ...trade,
      mfePct,
      maePct
    };
  }

  private normalizeLeverage(leverage?: number): number {
    const value = Number(leverage ?? this.defaultLeverage);
    if (!Number.isFinite(value) || value <= 0) {
      return this.defaultLeverage;
    }
    return value;
  }

  private computeEntryNotional(capital: number, leverage: number, marketType: string): number {
    const safeCapital = Number.isFinite(capital) && capital > 0 ? capital : 0;
    const isSpot = marketType.toLowerCase().includes('spot');
    return isSpot ? safeCapital : safeCapital * leverage;
  }

  private feeForNotional(notional: number): number {
    if (!Number.isFinite(notional) || notional <= 0) {
      return 0;
    }
    return notional * (this.feeBps / 10000);
  }

  private applySlippage(price: number, side: PHPaperSide, isEntry: boolean): number {
    const safePrice = Number(price);
    if (!Number.isFinite(safePrice) || safePrice <= 0) {
      return 0;
    }

    if (!this.slippageBps) {
      return safePrice;
    }

    const direction = side === 'LONG' ? 1 : -1;
    const phase = isEntry ? 1 : -1;
    const adjustment = direction * phase * (this.slippageBps / 10000);
    return safePrice * (1 + adjustment);
  }
}

