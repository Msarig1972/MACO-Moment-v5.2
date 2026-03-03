import { CandleCache } from '../CandleCache';
import { Logger } from '../utils/Logger';
import { OHLCV, Timeframe } from '../types';
import { MAType, movingAverage } from './MA';

export interface BacktestWindow {
  label: string;          // e.g., '1D', '3D', '7D'
  durationMs: number;     // duration in milliseconds
}

export interface FeeModel {
  feeBps: number;         // per side, in basis points
  slippageBps: number;    // per side, in basis points
}

export interface ComboParams {
  fast: number;
  slow: number;
  maType: MAType;
  timeframe: Timeframe;
  window: BacktestWindow;
}

export interface ComboResult extends ComboParams {
  symbol: string;
  exchange: string;
  roi: number;            // net ROI across the window
  trades: number;         // number of completed round trips
  start: number;
  end: number;
}

export interface PhaseOneOptions {
  topN: number;
  minVolume24h: number;
  excludeStablecoins: boolean;
  exchanges: string[];
  timeframes: Timeframe[];                  // ['3m','5m','15m']
  windows: BacktestWindow[];                // [{label:'1D',durationMs:86400000},...]
  maTypes: MAType[];                        // ['SMA','EMA','WMA','HMA']
  feeModel: FeeModel;                       // fees/slippage in bps
  fastPeriods?: number[];                   // optional override
  slowPeriods?: number[];                   // optional override
}

// Minimal scanner interface to avoid importing heavy scanner dependencies in tests
interface ScannerLike {
  scan(options: {
    topN: number;
    minVolume24h: number;
    excludeStablecoins: boolean;
    exchanges: string[];
    cacheResults?: boolean;
    cacheTtlMinutes?: number;
  }): Promise<{
    topGainers: Array<{
      symbol: string;
      exchange: string;
      volume24h: number;
      priceNow: number;
      price24hAgo: number;
      gain24h: number;
      timestamp: number;
    }>;
  }>;
}

export class Phase1Optimizer {
  private logger = Logger.getInstance();
  private cache: CandleCache;
  private scanner: ScannerLike;

  // Default period sets per spec counts
  private readonly DEFAULT_FAST: number[] = [
    10, 20, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300
  ]; // 13 values

  private readonly DEFAULT_SLOW: number[] = [
    50, 75, 100, 125, 150, 175, 200, 225, 250, 300,
    350, 400, 450, 500, 600, 650, 700, 750
  ]; // 18 values

  private readonly TF_MS: Record<Timeframe, number> = {
    '3m': 3 * 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000
  };

  constructor(cache: CandleCache, scanner: ScannerLike) {
    this.cache = cache;
    this.scanner = scanner;
  }

  public async optimize(options: PhaseOneOptions): Promise<Record<string, ComboResult[]>> {
    const startExec = Date.now();
    // Get top N gainers from scanner
    const scanResult = await this.scanner.scan({
      topN: options.topN,
      minVolume24h: options.minVolume24h,
      excludeStablecoins: options.excludeStablecoins,
      exchanges: options.exchanges,
      cacheResults: true,
      cacheTtlMinutes: 5
    });

    const fasts = options.fastPeriods?.slice() || this.DEFAULT_FAST;
    const slows = options.slowPeriods?.slice() || this.DEFAULT_SLOW;

    const perSymbolResults: Record<string, ComboResult[]> = {};

    for (const g of scanResult.topGainers) {
      const symbol = g.symbol;
      const exchange = g.exchange;
      const allResults: ComboResult[] = [];

      for (const timeframe of options.timeframes) {
        const tfMs = this.TF_MS[timeframe];

        for (const window of options.windows) {
          // Determine time range
          const end = Date.now();
          const start = end - window.durationMs;

          // Warm-up fetch range: use max slow across all combos to fetch once
          const maxSlow = Math.max(...slows);
          const fetchWarmupBars = Math.ceil(maxSlow * 1.15);
          const warmupMs = fetchWarmupBars * tfMs;
          const fetchStart = start - warmupMs;

          // Fetch cached candles only
          const candles = await this.cache.get(exchange, symbol, timeframe, fetchStart, end);
          if (!candles || candles.length < fetchWarmupBars + Math.ceil(window.durationMs / tfMs)) {
            this.logger.debug(`Skipping ${symbol} ${timeframe} ${window.label}: insufficient cached data`);
            continue;
          }

          // Slice last (warmup + windowBars) to minimize arrays
          const windowBars = Math.ceil(window.durationMs / tfMs);
          const needed = fetchWarmupBars + windowBars;
          const sliced = candles.slice(-needed);

          // Run all combos where fast < slow
          for (const fast of fasts) {
            for (const slow of slows) {
              if (fast >= slow) continue;

              for (const maType of options.maTypes) {
                const comboWarmup = Math.ceil(slow * 1.15);
                const backtestResult = this.backtestCombo(sliced, fast, slow, maType, options.feeModel, comboWarmup);
                const result: ComboResult & { 
                  winRate?: number; 
                  maxDrawdown?: number; 
                  profitFactor?: number; 
                  sharpe?: number;
                  tradeDetails?: any[]
                } = {
                  symbol,
                  exchange,
                  timeframe,
                  fast,
                  slow,
                  maType,
                  window,
                  roi: backtestResult.roi,
                  trades: backtestResult.trades,
                  start,
                  end,
                  winRate: backtestResult.winRate,
                  maxDrawdown: backtestResult.maxDrawdown,
                  profitFactor: backtestResult.profitFactor,
                  sharpe: backtestResult.sharpe,
                  tradeDetails: backtestResult.tradeDetails
                };
                allResults.push(result);
              }
            }
          }
        }
      }

      // Sort and keep top 5 per symbol
      perSymbolResults[symbol] = allResults
        .sort((a, b) => b.roi - a.roi)
        .slice(0, 5);
    }

    this.logger.info(`Phase 1 optimization complete in ${Date.now() - startExec}ms`);
    return perSymbolResults;
  }

  private backtestCombo(
    candles: OHLCV[],
    fast: number,
    slow: number,
    maType: MAType,
    fees: FeeModel,
    warmupBars: number
  ): { roi: number; trades: number; winRate: number; maxDrawdown: number; profitFactor: number; sharpe: number; tradeDetails: any[] } {
    const closes = candles.map(c => c.close);
    const fastMA = movingAverage(maType, closes, fast);
    const slowMA = movingAverage(maType, closes, slow);

    const startIndex = warmupBars; // ensure both MAs warmed
    let inPosition: 0 | 1 | -1 = 0; // 1 long, -1 short, 0 flat
    let entryPrice = 0;
    let entryTime = 0;
    let roi = 0;
    let trades = 0;
    let wins = 0;
    let losses = 0;
    let grossWins = 0;
    let grossLosses = 0;
    let peak = 0;
    let maxDrawdown = 0;
    let equity = 1; // Start with 1 unit
    const returns: number[] = [];
    const tradeDetails: any[] = [];

    const feePerSide = (fees.feeBps + fees.slippageBps) / 10000; // decimal

    for (let i = Math.max(startIndex + 1, slow); i < candles.length; i++) {
      const prevFast = fastMA[i - 1];
      const prevSlow = slowMA[i - 1];
      const currFast = fastMA[i];
      const currSlow = slowMA[i];
      if (Number.isNaN(prevFast) || Number.isNaN(prevSlow) || Number.isNaN(currFast) || Number.isNaN(currSlow)) {
        continue;
      }

      const close = closes[i];
      const time = candles[i].timestamp;

      // Detect crossovers
      const bullishCross = prevFast <= prevSlow && currFast > currSlow;
      const bearishCross = prevFast >= prevSlow && currFast < currSlow;

      // Exit on reverse cross
      if (inPosition === 1 && bearishCross) {
        const gross = (close - entryPrice) / entryPrice;
        const net = gross - 2 * feePerSide;
        roi += net;
        equity *= (1 + net);
        trades += 1;
        
        if (net > 0) {
          wins++;
          grossWins += gross;
        } else {
          losses++;
          grossLosses += Math.abs(gross);
        }
        
        returns.push(net);
        tradeDetails.push({
          entryTime: new Date(entryTime).toISOString(),
          exitTime: new Date(time).toISOString(),
          entryPrice,
          exitPrice: close,
          direction: 'long',
          pnl: net * 10000, // Convert to USD assuming $10k position
          pnlPercent: net * 100,
          exitReason: 'MA',
          fees: feePerSide * 100,
          slippage: feePerSide * 100,
          subPeriod: Math.floor(i / 100) // Simple sub-period grouping
        });
        
        inPosition = 0;
      } else if (inPosition === -1 && bullishCross) {
        const gross = (entryPrice - close) / entryPrice;
        const net = gross - 2 * feePerSide;
        roi += net;
        equity *= (1 + net);
        trades += 1;
        
        if (net > 0) {
          wins++;
          grossWins += gross;
        } else {
          losses++;
          grossLosses += Math.abs(gross);
        }
        
        returns.push(net);
        tradeDetails.push({
          entryTime: new Date(entryTime).toISOString(),
          exitTime: new Date(time).toISOString(),
          entryPrice,
          exitPrice: close,
          direction: 'short',
          pnl: net * 10000,
          pnlPercent: net * 100,
          exitReason: 'MA',
          fees: feePerSide * 100,
          slippage: feePerSide * 100,
          subPeriod: Math.floor(i / 100)
        });
        
        inPosition = 0;
      }

      // Track drawdown
      if (equity > peak) peak = equity;
      const drawdown = (peak - equity) / peak;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;

      // Enter on cross if flat
      if (inPosition === 0) {
        if (bullishCross) {
          inPosition = 1;
          entryPrice = close;
          entryTime = time;
        } else if (bearishCross) {
          inPosition = -1;
          entryPrice = close;
          entryTime = time;
        }
      }
    }

    // Calculate metrics
    const winRate = trades > 0 ? wins / trades : 0;
    const profitFactor = grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? 999 : 0;
    
    // Calculate Sharpe ratio
    let sharpe = 0;
    if (returns.length > 1) {
      const avgReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
      const variance = returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length;
      const stdDev = Math.sqrt(variance);
      if (stdDev > 0) {
        sharpe = (avgReturn / stdDev) * Math.sqrt(252); // Annualized
      }
    }

    return { 
      roi, 
      trades, 
      winRate, 
      maxDrawdown: maxDrawdown * 100,
      profitFactor,
      sharpe,
      tradeDetails
    };
  }
}
