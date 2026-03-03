import { CandleCache } from '../CandleCache';
import { Logger } from '../utils/Logger';
import { OHLCV } from '../types';
import { ComboResult, FeeModel } from './Phase1Optimizer';
import { movingAverage } from './MA';
import { calculateATR } from './ATR';
import { calculateADX } from './ADX';
import { applyTop3Penalties, buildStrategyMeta, computeMarketContextFromCandles, computeRiskScore, formatMarketContextHeader, MarketContext, RiskScoreBreakdown } from './RiskAdjustedScoring';
import { BacktestLogManager, BacktestLog } from '../logging/BacktestLogManager';
import { v4 as uuidv4 } from 'uuid';

export interface RiskConfig {
  useADX: boolean;           // ADX filter on/off
  slMultiplier: number;      // 0.5, 1.0, 1.5, 2.0 × ATR
  tpMultiplier: number;      // 2, 3, 4 × SL
  exitMode: 'OCO_Only' | 'OCO_Plus_MA';
}

export interface Trade {
  entryBar: number;
  exitBar: number;
  entryPrice: number;
  exitPrice: number;
  direction: 'long' | 'short';
  exitReason: 'SL' | 'TP' | 'MA' | 'EOD';
  pnl: number;  // net PnL after fees
  stopLoss?: number;
  takeProfit?: number;
  entryFastMA?: number;
  entrySlowMA?: number;
  entryADX?: number;
  entryATR?: number;
}

export interface Phase2Result {
  combo: ComboResult;
  riskConfig: RiskConfig;
  trades: Trade[];
  netROI: number;
  passesGuardrails: boolean;
  tradesPerDay: number;
  passesStability: boolean;
  stabilityRatio: number;
  subPeriodROIs: number[];

  // Risk-adjusted scoring (new)
  marketContext?: MarketContext;
  marketHeader?: string;
  marketRecommendation?: string;
  riskScore?: RiskScoreBreakdown;
  top3Candidates?: Array<{
    combo: { timeframe: string; fast: number; slow: number; maType: string };
    riskConfig: RiskConfig;
    netROI: number;
    winRate: number;
    maxDrawdown: number;
    regimeFit: string;
    rawScore: number;
    finalScore: number;
    penalties: Array<{ reason: string; multiplier: number }>;
  }>;
}

export interface Phase2Candidate {
  symbol: string;
  exchange: string;
  combo: { timeframe: string; fast: number; slow: number; maType: string };
  riskConfig: RiskConfig;
  netROI: number;
  winRate: number;
  maxDrawdown: number;
  trades: Trade[];
  totalTrades: number;
  tradesPerDay: number;
  passesOvertrading: boolean;
  passesStability: boolean;
  stabilityRatio: number;
  passesGuardrails: boolean;
  marketContext: MarketContext;
  marketHeader: string;
  marketRecommendation: string;
  riskScore: RiskScoreBreakdown;
}

export interface Phase2Options {
  maxTradesPerDay: number;  // Default 6
  backtestDays: number;     // Number of days for backtesting
  stabilityThreshold: number; // Min acceptable ratio (min/max ROI) - Default 0.3
  adxPeriod: number;        // Default 14
  adxThreshold: number;     // Default 20
  atrPeriod: number;        // Default 14
  requirePositiveROI: boolean; // Default true
}

export class Phase2Optimizer {
  private logger = Logger.getInstance();
  private cache: CandleCache;
  private logManager: BacktestLogManager;
  
  // All 48 risk configurations
  private readonly RISK_CONFIGS: RiskConfig[] = this.generateRiskConfigs();
  
  constructor(cache: CandleCache) {
    this.cache = cache;
    this.logManager = new BacktestLogManager('./cache/backtests');
  }

  private calculateWinRateAndMaxDrawdown(trades: Trade[]): { winRate: number; maxDrawdown: number } {
    if (!trades || trades.length === 0) return { winRate: 0, maxDrawdown: 0 };

    const winCount = trades.filter(t => t.pnl > 0).length;
    const winRate = winCount / trades.length;

    // compute max drawdown on a notional equity curve starting at 1.0
    let equity = 1;
    let peak = 1;
    let maxDrawdown = 0;
    for (const t of trades) {
      equity += t.pnl;
      if (equity > peak) peak = equity;
      const dd = peak > 0 ? 1 - (equity / peak) : 0;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }
    if (!Number.isFinite(maxDrawdown) || maxDrawdown < 0) maxDrawdown = 0;
    return { winRate, maxDrawdown };
  }

  private deriveMarketContextFromCandles(result: Phase2Result): MarketContext {
    // Use the same candles fetched for the combo; slice last 24h if possible
    // This satisfies "no new data sources" while still being 24h-based.
    const candles = (result as any).__candles as OHLCV[] | undefined;
    if (!candles || candles.length < 2) {
      return { volatility: 0, trendStrength: 0, regime: 'NORMAL', trend: 'FLAT' };
    }
    const endTs = candles[candles.length - 1].timestamp;
    const startTs = endTs - 24 * 60 * 60 * 1000;
    const slice = candles.filter(c => c.timestamp >= startTs);
    return computeMarketContextFromCandles(slice.length >= 2 ? slice : candles);
  }
  
  /**
   * Generate all 48 risk configurations
   */
  private generateRiskConfigs(): RiskConfig[] {
    const configs: RiskConfig[] = [];
    const adxOptions = [false, true];
    const slMultipliers = [0.5, 1.0, 1.5, 2.0];
    const tpMultipliers = [2, 3, 4];
    const exitModes: Array<'OCO_Only' | 'OCO_Plus_MA'> = ['OCO_Only', 'OCO_Plus_MA'];
    
    for (const useADX of adxOptions) {
      for (const slMult of slMultipliers) {
        for (const tpMult of tpMultipliers) {
          for (const exitMode of exitModes) {
            configs.push({
              useADX,
              slMultiplier: slMult,
              tpMultiplier: tpMult,
              exitMode
            });
          }
        }
      }
    }
    
    return configs;
  }
  
  /**
   * Run Phase 2 optimization on Phase 1 results
   * @param phase1Results Top 5 combos per symbol from Phase 1
   * @param feeModel Fee and slippage model
   * @param options Phase 2 specific options
   */
  public async optimize(
    phase1Results: Record<string, ComboResult[]>,
    feeModel: FeeModel,
    options: Phase2Options = {
      maxTradesPerDay: 6,
      backtestDays: 7,
      stabilityThreshold: 0.3,
      adxPeriod: 14,
      adxThreshold: 20,
      atrPeriod: 14,
      requirePositiveROI: true
    }
  ): Promise<Record<string, Phase2Result>> {
    const detailed = await this.optimizeDetailed(phase1Results, feeModel, options);
    return detailed.champions;
  }

  public async optimizeDetailed(
    phase1Results: Record<string, ComboResult[]>,
    feeModel: FeeModel,
    options: Phase2Options = {
      maxTradesPerDay: 6,
      backtestDays: 7,
      stabilityThreshold: 0.3,
      adxPeriod: 14,
      adxThreshold: 20,
      atrPeriod: 14,
      requirePositiveROI: true
    }
  ): Promise<{ champions: Record<string, Phase2Result>; candidates: Phase2Candidate[] }> {
    const champions: Record<string, Phase2Result> = {};
    const candidates: Phase2Candidate[] = [];

    for (const [symbol, top5Combos] of Object.entries(phase1Results)) {
      this.logger.info(`Phase 2 optimization for ${symbol}`);

      let bestForSymbol: { result: Phase2Result; finalScore: number } | null = null;

      for (const combo of top5Combos) {
        for (const riskConfig of this.RISK_CONFIGS) {
          const result = await this.testRiskConfig(combo, riskConfig, feeModel, options);
          if (!result) continue;

          const { winRate, maxDrawdown } = this.calculateWinRateAndMaxDrawdown(result.trades);
          const market = this.deriveMarketContextFromCandles(result);
          const header = formatMarketContextHeader(market);
          const strategyMeta = buildStrategyMeta({
            timeframe: result.combo.timeframe,
            slMultiplier: result.riskConfig.slMultiplier
          });

          const base = computeRiskScore(
            { roi: result.netROI, winRate, maxDrawdown },
            strategyMeta,
            market
          );
          const penalized = applyTop3Penalties(base, strategyMeta, market);

          const candidate: Phase2Candidate = {
            symbol,
            exchange: result.combo.exchange,
            combo: {
              timeframe: result.combo.timeframe,
              fast: result.combo.fast,
              slow: result.combo.slow,
              maType: result.combo.maType
            },
            riskConfig: result.riskConfig,
            netROI: result.netROI,
            winRate,
            maxDrawdown,
            trades: result.trades,
            totalTrades: result.trades.length,
            tradesPerDay: result.tradesPerDay,
            passesOvertrading: result.tradesPerDay <= options.maxTradesPerDay,
            passesStability: result.passesStability,
            stabilityRatio: result.stabilityRatio,
            passesGuardrails: result.passesGuardrails,
            marketContext: market,
            marketHeader: header.header,
            marketRecommendation: header.recommendation,
            riskScore: base
          };

          candidates.push(candidate);

          if (!bestForSymbol || (penalized.finalScore || 0) > bestForSymbol.finalScore) {
            bestForSymbol = { result, finalScore: penalized.finalScore || 0 };
            result.marketContext = market;
            result.marketHeader = header.header;
            result.marketRecommendation = header.recommendation;
            result.riskScore = penalized;
          }
        }
      }

      if (bestForSymbol) {
        const bestResult = bestForSymbol.result;
        const soldierId = `soldier_${uuidv4()}`;
        const backtestLog: BacktestLog = {
          soldierId,
          timestamp: new Date().toISOString(),
          symbol,
          champion: {
            maType: bestResult.combo.maType,
            fast: bestResult.combo.fast,
            slow: bestResult.combo.slow,
            timeframe: bestResult.combo.timeframe,
            exitMode: bestResult.riskConfig.exitMode,
            direction: (bestResult.combo as any).direction || 'both',
            adxFilter: bestResult.riskConfig.useADX
          },
          trades: bestResult.trades.map((trade: any) => ({
            timestamp: new Date(trade.entryBar * 1000).toISOString(),
            side: trade.direction || 'long',
            entryPrice: trade.entryPrice,
            exitPrice: trade.exitPrice,
            size: trade.capital || 100,
            pnl: trade.pnl,
            roi: trade.roi || ((trade.exitPrice - trade.entryPrice) / trade.entryPrice * 100),
            exitReason: trade.exitReason || 'unknown'
          })),
          summary: {
            totalTrades: bestResult.trades.length,
            winCount: bestResult.trades.filter(trade => trade.pnl > 0).length,
            lossCount: bestResult.trades.filter(trade => trade.pnl < 0).length,
            totalPnl: bestResult.trades.reduce((sum, trade) => sum + trade.pnl, 0),
            winRate: bestResult.trades.filter(trade => trade.pnl > 0).length / bestResult.trades.length,
            avgWin: bestResult.trades.filter(trade => trade.pnl > 0).reduce((sum, trade) => sum + trade.pnl, 0) / bestResult.trades.filter(trade => trade.pnl > 0).length,
            avgLoss: bestResult.trades.filter(trade => trade.pnl < 0).reduce((sum, trade) => sum + trade.pnl, 0) / bestResult.trades.filter(trade => trade.pnl < 0).length,
            profitFactor: bestResult.trades.filter(trade => trade.pnl > 0).reduce((sum, trade) => sum + trade.pnl, 0) / Math.abs(bestResult.trades.filter(trade => trade.pnl < 0).reduce((sum, trade) => sum + trade.pnl, 0)),
            maxDrawdown: 0,
            sharpeRatio: 0
          }
        };

        this.logManager.saveBacktestLog(backtestLog);
        champions[symbol] = bestResult;
        this.logger.info(`Champion for ${symbol}: ROI=${bestResult.netROI.toFixed(4)}, Trades=${bestResult.trades.length}`);
      } else {
        this.logger.warn(`No valid configuration found for ${symbol}`);
      }
    }

    return { champions, candidates };
  }
  
  /**
   * Test a specific combo with a specific risk configuration
   */
  private async testRiskConfig(
    combo: ComboResult,
    riskConfig: RiskConfig,
    feeModel: FeeModel,
    options: Phase2Options
  ): Promise<Phase2Result | null> {
    // Fetch candles for the combo
    const candles = await this.fetchCandlesForCombo(combo);
    if (!candles || candles.length === 0) {
      return null;
    }
    
    // Calculate indicators
    const closes = candles.map(c => c.close);
    const fastMA = movingAverage(combo.maType, closes, combo.fast);
    const slowMA = movingAverage(combo.maType, closes, combo.slow);
    const atrValues = calculateATR(candles, options.atrPeriod);
    const adxResult = calculateADX(candles, options.adxPeriod);
    const adxValues = adxResult.adx;
    
    // Run backtest with this risk config
    const trades = this.backtest(
      candles,
      fastMA,
      slowMA,
      atrValues,
      adxValues,
      combo,
      riskConfig,
      feeModel,
      options
    );
    
    // Calculate net ROI
    const netROI = trades.reduce((sum, trade) => sum + trade.pnl, 0);
    
    // Check overtrading guard
    const daysInPeriod = (combo.end - combo.start) / (24 * 60 * 60 * 1000);
    const tradesPerDay = trades.length / Math.max(1, daysInPeriod);
    const passesOvertrading = tradesPerDay <= options.maxTradesPerDay;
    
    // Stability Gate: Split trades into 3 equal sub-periods
    const { passesStability, stabilityRatio, subPeriodROIs } = this.checkStabilityGate(
      trades,
      combo.start,
      combo.end,
      options
    );
    
    // Final guardrail check
    const passesGuardrails = passesOvertrading && passesStability;

    const result: Phase2Result = {
      combo,
      riskConfig,
      trades,
      netROI,
      passesGuardrails,
      tradesPerDay,
      passesStability,
      stabilityRatio,
      subPeriodROIs
    };

    // Attach candles for regime detection/scoring (not part of API shape)
    (result as any).__candles = candles;

    return result;
  }
  
  /**
   * Fetch candles for a specific combo
   */
  private async fetchCandlesForCombo(combo: ComboResult): Promise<OHLCV[] | null> {
    // Calculate warm-up period
    const warmupBars = Math.ceil(combo.slow * 1.15);
    const tfMs = this.getTimeframeMs(combo.timeframe);
    const warmupMs = warmupBars * tfMs;
    
    // Fetch from cache
    const candles = await this.cache.get(
      combo.exchange,
      combo.symbol,
      combo.timeframe,
      combo.start - warmupMs,
      combo.end
    );
    
    return candles;
  }
  
  /**
   * Run backtest with specific risk configuration
   */
  private backtest(
    candles: OHLCV[],
    fastMA: number[],
    slowMA: number[],
    atrValues: number[],
    adxValues: number[],
    combo: ComboResult,
    riskConfig: RiskConfig,
    feeModel: FeeModel,
    options: Phase2Options
  ): Trade[] {
    const trades: Trade[] = [];
    const warmupBars = Math.ceil(combo.slow * 1.15);
    
    // Track current position
    let position: {
      direction: 'long' | 'short';
      entryBar: number;
      entryPrice: number;
      stopLoss: number;
      takeProfit: number;
    } | null = null;
    
    const feePerSide = (feeModel.feeBps + feeModel.slippageBps) / 10000;
    
    for (let i = warmupBars + 1; i < candles.length; i++) {
      const candle = candles[i];
      
      // Check for exit first if in position
      if (position) {
        let shouldExit = false;
        let exitReason: 'SL' | 'TP' | 'MA' | 'EOD' = 'EOD';
        let exitPrice = candle.close;
        
        // Check stop loss
        if (position.direction === 'long' && candle.low <= position.stopLoss) {
          shouldExit = true;
          exitReason = 'SL';
          exitPrice = position.stopLoss;
        } else if (position.direction === 'short' && candle.high >= position.stopLoss) {
          shouldExit = true;
          exitReason = 'SL';
          exitPrice = position.stopLoss;
        }
        
        // Check take profit
        if (!shouldExit) {
          if (position.direction === 'long' && candle.high >= position.takeProfit) {
            shouldExit = true;
            exitReason = 'TP';
            exitPrice = position.takeProfit;
          } else if (position.direction === 'short' && candle.low <= position.takeProfit) {
            shouldExit = true;
            exitReason = 'TP';
            exitPrice = position.takeProfit;
          }
        }
        
        // Check MA exit if enabled
        if (!shouldExit && riskConfig.exitMode === 'OCO_Plus_MA') {
          const prevFast = fastMA[i - 1];
          const prevSlow = slowMA[i - 1];
          const currFast = fastMA[i];
          const currSlow = slowMA[i];
          
          if (!isNaN(prevFast) && !isNaN(prevSlow) && !isNaN(currFast) && !isNaN(currSlow)) {
            const bearishCross = prevFast >= prevSlow && currFast < currSlow;
            const bullishCross = prevFast <= prevSlow && currFast > currSlow;
            
            if ((position.direction === 'long' && bearishCross) ||
                (position.direction === 'short' && bullishCross)) {
              shouldExit = true;
              exitReason = 'MA';
              exitPrice = candle.close;
            }
          }
        }
        
        // Check end of data
        if (!shouldExit && i === candles.length - 1) {
          shouldExit = true;
          exitReason = 'EOD';
          exitPrice = candle.close;
        }
        
        if (shouldExit) {
          // Calculate PnL
          let grossPnL: number;
          if (position.direction === 'long') {
            grossPnL = (exitPrice - position.entryPrice) / position.entryPrice;
          } else {
            grossPnL = (position.entryPrice - exitPrice) / position.entryPrice;
          }
          const netPnL = grossPnL - 2 * feePerSide;
          
          trades.push({
            entryBar: position.entryBar,
            exitBar: i,
            entryPrice: position.entryPrice,
            exitPrice,
            direction: position.direction,
            exitReason,
            pnl: netPnL,
            stopLoss: position.stopLoss,
            takeProfit: position.takeProfit,
            entryFastMA: (position as any).entryFastMA,
            entrySlowMA: (position as any).entrySlowMA,
            entryADX: (position as any).entryADX,
            entryATR: (position as any).entryATR
          });
          
          position = null;
        }
      }
      
      // Check for entry if not in position
      if (!position) {
        const prevFast = fastMA[i - 1];
        const prevSlow = slowMA[i - 1];
        const currFast = fastMA[i];
        const currSlow = slowMA[i];
        
        if (isNaN(prevFast) || isNaN(prevSlow) || isNaN(currFast) || isNaN(currSlow)) {
          continue;
        }
        
        const bullishCross = prevFast <= prevSlow && currFast > currSlow;
        const bearishCross = prevFast >= prevSlow && currFast < currSlow;
        
        // Check ADX filter if enabled
        if (riskConfig.useADX) {
          const currADX = adxValues[i];
          if (isNaN(currADX) || currADX <= options.adxThreshold) {
            continue;  // Skip entry if ADX not strong enough
          }
        }
        
        // Get ATR for stop calculation
        const currATR = atrValues[i];
        if (isNaN(currATR) || currATR === 0) {
          continue;
        }
        
        if (bullishCross) {
          // Enter long
          const entryPrice = candle.close;
          const slDistance = currATR * riskConfig.slMultiplier;
          const stopLoss = entryPrice - slDistance;
          const takeProfit = entryPrice + (slDistance * riskConfig.tpMultiplier);
          
          position = {
            direction: 'long',
            entryBar: i,
            entryPrice,
            stopLoss,
            takeProfit,
            entryFastMA: currFast,
            entrySlowMA: currSlow,
            entryADX: adxValues[i],
            entryATR: currATR
          } as any;
        } else if (bearishCross) {
          // Enter short
          const entryPrice = candle.close;
          const slDistance = currATR * riskConfig.slMultiplier;
          const stopLoss = entryPrice + slDistance;
          const takeProfit = entryPrice - (slDistance * riskConfig.tpMultiplier);
          
          position = {
            direction: 'short',
            entryBar: i,
            entryPrice,
            stopLoss,
            takeProfit,
            entryFastMA: currFast,
            entrySlowMA: currSlow,
            entryADX: adxValues[i],
            entryATR: currATR
          } as any;
        }
      }
    }
    
    return trades;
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
   * Check Stability Gate: Split backtest into 3 equal periods and check consistency
   */
  private checkStabilityGate(
    trades: Trade[],
    startTime: number,
    endTime: number,
    options: Phase2Options
  ): { passesStability: boolean; stabilityRatio: number; subPeriodROIs: number[] } {
    // Split time into 3 equal periods
    const periodLength = (endTime - startTime) / 3;
    const period1End = startTime + periodLength;
    const period2End = startTime + 2 * periodLength;
    
    // Allocate trades to each period based on entry time
    const period1Trades: Trade[] = [];
    const period2Trades: Trade[] = [];
    const period3Trades: Trade[] = [];
    
    for (const trade of trades) {
      // Convert bar index to timestamp (approximate)
      const entryTime = startTime + (trade.entryBar * this.getTimeframeMs('5m')); // Assume 5m for now
      
      if (entryTime < period1End) {
        period1Trades.push(trade);
      } else if (entryTime < period2End) {
        period2Trades.push(trade);
      } else {
        period3Trades.push(trade);
      }
    }
    
    // Calculate ROI for each period
    const roi1 = period1Trades.reduce((sum, t) => sum + t.pnl, 0);
    const roi2 = period2Trades.reduce((sum, t) => sum + t.pnl, 0);
    const roi3 = period3Trades.reduce((sum, t) => sum + t.pnl, 0);
    
    const subPeriodROIs = [roi1, roi2, roi3];
    
    // Check if any sub-period has negative ROI
    if (options.requirePositiveROI) {
      const hasNegativeROI = subPeriodROIs.some(roi => roi <= 0);
      if (hasNegativeROI) {
        return {
          passesStability: false,
          stabilityRatio: 0, // min/max when negative exists
          subPeriodROIs
        };
      }
    }
    
    // Calculate stability ratio (min/max for consistency check)
    const positiveROIs = subPeriodROIs.filter(roi => roi > 0);
    if (positiveROIs.length === 0) {
      return {
        passesStability: false,
        stabilityRatio: 0,
        subPeriodROIs
      };
    }
    
    const maxROI = Math.max(...positiveROIs);
    const minROI = Math.min(...positiveROIs);
    // Stability ratio is min/max (how much of max performance is the min)
    const stabilityRatio = maxROI > 0 ? minROI / maxROI : 0;
    
    // Check if ratio meets minimum threshold
    const passesStability = stabilityRatio >= options.stabilityThreshold;
    
    return {
      passesStability,
      stabilityRatio,
      subPeriodROIs
    };
  }
}
