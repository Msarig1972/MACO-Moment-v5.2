/**
 * Sniper Backtest Engine - Phase 1
 * 
 * Runs MA crossover backtests on a single symbol using exact Binance Kline data.
 * Time anchor: Backtest starts at midnight UTC of (today - backtestDays)
 */

import { MAType, movingAverage } from './MA';
import { Logger } from '../utils/Logger';

export interface SniperCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SniperFeeModel {
  feeBps: number;      // Fee per side in basis points (e.g., 4 = 0.04%)
  slippageBps: number; // Slippage per side in basis points
}

export interface SniperBacktestConfig {
  symbol: string;
  timeframe: string;
  backtestDays: number;
  maTypes: MAType[];
  fastPeriods: number[];
  slowPeriods: number[];
  feeModel: SniperFeeModel;
  direction: 'long' | 'short' | 'both';
}

export interface TradeRecord {
  id: number;
  direction: 'long' | 'short';
  entryTime: string;
  entryTimestamp: number;
  entryPrice: number;
  exitTime: string;
  exitTimestamp: number;
  exitPrice: number;
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  exitReason: string;
}

export interface ComboResult {
  rank: number;
  maType: MAType;
  fast: number;
  slow: number;
  netRoi: number;
  trades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  sharpeRatio: number;
  tradesPerDay: number;
  tradeLog: TradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
}

export interface MATypeStats {
  type: string;
  testedCombos: number;
  bestRoi: number;
  bestCombo: string; // e.g., "50/200"
  inTop50: number;
}

/**
 * Serializable backtest final state for soldier continuity
 * Allows live/paper soldiers to resume from backtest end point
 */
export interface BacktestFinalState {
  lastCandleTimestamp: number;
  lastCandleClose: number;
  lastFastMA: number;
  lastSlowMA: number;
  prevFastMA: number;
  prevSlowMA: number;
  position: 'flat' | 'long' | 'short';
  entryPrice: number | null;
  entryTime: number | null;
  equity: number;
  initialCapital: number;
  profitLocked: number;
  totalTrades: number;
  winningTrades: number;
  tradeLog: TradeRecord[];
  // Mark-to-market fields for open position
  unrealizedPnlPercent: number;  // Unrealized P&L as percentage (including estimated exit cost)
  hasOpenPosition: boolean;      // Quick flag to check if there's an open position
}

export interface SniperBacktestResult {
  symbol: string;
  timeframe: string;
  backtestDays: number;
  backtestStartTime: string;
  backtestEndTime: string;
  warmupCandles: number;
  backtestCandles: number;
  totalCombos: number;
  phase1Top50: ComboResult[];
  maTypeStats: MATypeStats[];
  executionTimeMs: number;
  // Final state of the top combo for soldier continuity
  topComboFinalState?: BacktestFinalState;
}

export class SniperBacktestEngine {
  private logger = Logger.getInstance();

  /**
   * Run Phase 1 Sniper Backtest
   * @param candles Full candle array (warmup + backtest)
   * @param config Backtest configuration
   * @returns Top 50 MA combo results sorted by ROI
   */
  public runPhase1(
    candles: SniperCandle[],
    config: SniperBacktestConfig
  ): SniperBacktestResult {
    const startTime = Date.now();
    
    // Calculate time boundaries
    const now = Date.now();
    const tfMinutes = this.parseTimeframeMinutes(config.timeframe);
    const tfMs = tfMinutes * 60 * 1000;
    
    // Backtest starts at midnight UTC of (today - backtestDays)
    const todayMidnightUTC = new Date(now);
    todayMidnightUTC.setUTCHours(0, 0, 0, 0);
    const backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * 24 * 60 * 60 * 1000);
    
    // Backtest ends at last closed candle
    const lastClosedCandleTime = Math.floor(now / tfMs) * tfMs - tfMs;
    
    this.logger.info(`[SniperBacktest] Running Phase 1 for ${config.symbol}`);
    this.logger.info(`[SniperBacktest] Backtest window: ${new Date(backtestStartTime).toISOString()} → ${new Date(lastClosedCandleTime).toISOString()}`);
    this.logger.info(`[SniperBacktest] Total candles: ${candles.length}`);
    
    // Find the backtest start index in candles
    const backtestStartIdx = candles.findIndex(c => c.timestamp >= backtestStartTime);
    if (backtestStartIdx === -1) {
      throw new Error('No candles found within backtest window');
    }
    
    const warmupCandles = backtestStartIdx;
    const backtestCandles = candles.length - backtestStartIdx;
    
    this.logger.info(`[SniperBacktest] Warmup candles: ${warmupCandles}, Backtest candles: ${backtestCandles}`);
    
    // Generate all valid MA combos
    // Internal type includes finalState which is stripped before returning
    const allResults: (ComboResult & { finalState: BacktestFinalState })[] = [];
    let comboCount = 0;
    
    for (const maType of config.maTypes) {
      for (const fast of config.fastPeriods) {
        for (const slow of config.slowPeriods) {
          if (fast >= slow) continue; // Fast must be less than slow
          
          comboCount++;
          const result = this.backtestCombo(
            candles,
            backtestStartIdx,
            fast,
            slow,
            maType,
            config.feeModel,
            config.direction,
            config.backtestDays
          );
          
          allResults.push({
            rank: 0, // Will be set after sorting
            maType,
            fast,
            slow,
            ...result
          });
        }
      }
    }
    
    // Build MA type statistics
    const maTypeCount: Record<string, number> = {};
    const maTypeBestRoi: Record<string, { roi: number; fast: number; slow: number }> = {};
    for (const r of allResults) {
      maTypeCount[r.maType] = (maTypeCount[r.maType] || 0) + 1;
      if (!maTypeBestRoi[r.maType] || r.netRoi > maTypeBestRoi[r.maType].roi) {
        maTypeBestRoi[r.maType] = { roi: r.netRoi, fast: r.fast, slow: r.slow };
      }
    }
    this.logger.info(`[SniperBacktest] MA Type Distribution: ${JSON.stringify(maTypeCount)}`);
    this.logger.info(`[SniperBacktest] Best ROI per MA Type: ${JSON.stringify(maTypeBestRoi)}`);
    
    // Sort by netRoi descending and assign ranks
    allResults.sort((a, b) => b.netRoi - a.netRoi);
    
    // Capture the top combo's final state for soldier continuity
    const topComboFinalState = allResults.length > 0 ? allResults[0].finalState : undefined;
    
    // Remove finalState from exported combos (not needed for display)
    const top50 = allResults.slice(0, 50).map((r, idx) => {
      const { finalState, ...rest } = r;
      return {
        ...rest,
        rank: idx + 1
      };
    });
    
    // Count top 50 distribution per MA type
    const top50MaTypes: Record<string, number> = {};
    for (const r of top50) {
      top50MaTypes[r.maType] = (top50MaTypes[r.maType] || 0) + 1;
    }
    this.logger.info(`[SniperBacktest] Top 50 MA Type Distribution: ${JSON.stringify(top50MaTypes)}`);
    
    // Build MA type stats array for response
    const maTypeStats: MATypeStats[] = config.maTypes.map(type => ({
      type,
      testedCombos: maTypeCount[type] || 0,
      bestRoi: maTypeBestRoi[type]?.roi || 0,
      bestCombo: maTypeBestRoi[type] ? `${maTypeBestRoi[type].fast}/${maTypeBestRoi[type].slow}` : '-',
      inTop50: top50MaTypes[type] || 0
    }));
    
    const executionTimeMs = Date.now() - startTime;
    this.logger.info(`[SniperBacktest] Phase 1 complete: ${comboCount} combos tested in ${executionTimeMs}ms`);
    if (topComboFinalState) {
      this.logger.info(`[SniperBacktest] Top combo final state: position=${topComboFinalState.position}, lastCandle=${new Date(topComboFinalState.lastCandleTimestamp).toISOString()}`);
    }
    
    return {
      symbol: config.symbol,
      timeframe: config.timeframe,
      backtestDays: config.backtestDays,
      backtestStartTime: new Date(backtestStartTime).toISOString(),
      backtestEndTime: new Date(lastClosedCandleTime).toISOString(),
      warmupCandles,
      backtestCandles,
      totalCombos: comboCount,
      phase1Top50: top50,
      maTypeStats,
      executionTimeMs,
      topComboFinalState
    };
  }

  private backtestCombo(
    candles: SniperCandle[],
    backtestStartIdx: number,
    fast: number,
    slow: number,
    maType: MAType,
    fees: SniperFeeModel,
    direction: 'long' | 'short' | 'both',
    backtestDays: number
  ): Omit<ComboResult, 'rank' | 'maType' | 'fast' | 'slow'> & { finalState: BacktestFinalState } {
    // Extract close prices for MA calculation
    const closes = candles.map(c => c.close);
    
    // Calculate MAs for entire candle array (including warmup)
    const fastMA = movingAverage(maType, closes, fast);
    const slowMA = movingAverage(maType, closes, slow);
    
    // Trading state
    let position: 'flat' | 'long' | 'short' = 'flat';
    let entryPrice = 0;
    let entryTime = 0;
    let entryIdx = 0;
    
    // Metrics
    let equity = 1.0; // Start with 1 unit
    let peak = 1.0;
    let maxDrawdown = 0;
    let totalTrades = 0;
    let winningTrades = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    const returns: number[] = [];
    const tradeLog: TradeRecord[] = [];
    const equityCurve: { timestamp: number; equity: number }[] = [];
    
    const feePerSide = fees.feeBps / 10000;
    const slippagePerSide = fees.slippageBps / 10000;
    const totalCostPerSide = feePerSide + slippagePerSide;
    
    // Start from backtestStartIdx (after warmup)
    // Need at least 'slow' periods of warmup for valid MA values
    const startIdx = Math.max(backtestStartIdx, slow);
    
    for (let i = startIdx; i < candles.length; i++) {
      const candle = candles[i];
      const prevFast = fastMA[i - 1];
      const prevSlow = slowMA[i - 1];
      const currFast = fastMA[i];
      const currSlow = slowMA[i];
      
      // Skip if MAs not valid
      if (isNaN(prevFast) || isNaN(prevSlow) || isNaN(currFast) || isNaN(currSlow)) {
        continue;
      }
      
      const close = candle.close;
      const timestamp = candle.timestamp;
      
      // Detect crossovers
      const bullishCross = prevFast <= prevSlow && currFast > currSlow;
      const bearishCross = prevFast >= prevSlow && currFast < currSlow;
      
      // Process exits first
      if (position === 'long' && bearishCross) {
        // Close long position
        const grossPnl = (close - entryPrice) / entryPrice;
        const totalFees = totalCostPerSide * 2; // Entry + exit
        const netPnl = grossPnl - totalFees;
        
        equity *= (1 + netPnl);
        totalTrades++;
        returns.push(netPnl);
        
        if (netPnl > 0) {
          winningTrades++;
          grossProfit += grossPnl;
        } else {
          grossLoss += Math.abs(grossPnl);
        }
        
        tradeLog.push({
          id: totalTrades,
          direction: 'long',
          entryTime: new Date(entryTime).toISOString(),
          entryTimestamp: entryTime,
          entryPrice,
          exitTime: new Date(timestamp).toISOString(),
          exitTimestamp: timestamp,
          exitPrice: close,
          grossPnlPercent: grossPnl * 100,
          feesPercent: feePerSide * 2 * 100,
          slippagePercent: slippagePerSide * 2 * 100,
          netPnlPercent: netPnl * 100,
          exitReason: 'MA Crossover (Bearish)'
        });
        
        position = 'flat';
        
        // Immediately enter short if direction allows
        if (direction === 'short' || direction === 'both') {
          position = 'short';
          entryPrice = close;
          entryTime = timestamp;
          entryIdx = i;
        }
      } else if (position === 'short' && bullishCross) {
        // Close short position
        const grossPnl = (entryPrice - close) / entryPrice;
        const totalFees = totalCostPerSide * 2;
        const netPnl = grossPnl - totalFees;
        
        equity *= (1 + netPnl);
        totalTrades++;
        returns.push(netPnl);
        
        if (netPnl > 0) {
          winningTrades++;
          grossProfit += grossPnl;
        } else {
          grossLoss += Math.abs(grossPnl);
        }
        
        tradeLog.push({
          id: totalTrades,
          direction: 'short',
          entryTime: new Date(entryTime).toISOString(),
          entryTimestamp: entryTime,
          entryPrice,
          exitTime: new Date(timestamp).toISOString(),
          exitTimestamp: timestamp,
          exitPrice: close,
          grossPnlPercent: grossPnl * 100,
          feesPercent: feePerSide * 2 * 100,
          slippagePercent: slippagePerSide * 2 * 100,
          netPnlPercent: netPnl * 100,
          exitReason: 'MA Crossover (Bullish)'
        });
        
        position = 'flat';
        
        // Immediately enter long if direction allows
        if (direction === 'long' || direction === 'both') {
          position = 'long';
          entryPrice = close;
          entryTime = timestamp;
          entryIdx = i;
        }
      }
      
      // Enter on crossover if flat
      if (position === 'flat') {
        if (bullishCross && (direction === 'long' || direction === 'both')) {
          position = 'long';
          entryPrice = close;
          entryTime = timestamp;
          entryIdx = i;
        } else if (bearishCross && (direction === 'short' || direction === 'both')) {
          position = 'short';
          entryPrice = close;
          entryTime = timestamp;
          entryIdx = i;
        }
      }
      
      // Track drawdown
      if (equity > peak) peak = equity;
      const drawdown = (peak - equity) / peak;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;
      
      // Record equity curve (sample every 20 candles to reduce data)
      if (i % 20 === 0 || i === candles.length - 1) {
        equityCurve.push({ timestamp, equity });
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // MARK-TO-MARKET: Include open position P&L in equity calculation
    // This ensures ROI reflects current portfolio value, not just closed trades
    // ═══════════════════════════════════════════════════════════════════════════
    let unrealizedPnl = 0;
    let openPositionPnl = 0;
    const lastCandle = candles[candles.length - 1];
    
    if (position !== 'flat' && entryPrice > 0) {
      const lastClose = lastCandle.close;
      
      // Calculate unrealized P&L based on position direction
      if (position === 'long') {
        openPositionPnl = (lastClose - entryPrice) / entryPrice;
      } else if (position === 'short') {
        openPositionPnl = (entryPrice - lastClose) / entryPrice;
      }
      
      // Subtract estimated exit cost (we'll need to pay fees when closing)
      unrealizedPnl = openPositionPnl - totalCostPerSide;
      
      // Apply mark-to-market P&L to equity
      equity *= (1 + unrealizedPnl);
    }
    
    // Calculate final metrics (now includes unrealized P&L)
    const netRoi = (equity - 1.0) * 100; // Percentage
    const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 999 : 0);
    const tradesPerDay = totalTrades / backtestDays;
    
    // Calculate Sharpe ratio (annualized)
    let sharpeRatio = 0;
    if (returns.length > 1) {
      const avgReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
      const variance = returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length;
      const stdDev = Math.sqrt(variance);
      if (stdDev > 0) {
        sharpeRatio = (avgReturn / stdDev) * Math.sqrt(252); // Annualized
      }
    }
    
    // Capture final state for soldier continuity
    const lastIdx = candles.length - 1;
    const finalState: BacktestFinalState = {
      lastCandleTimestamp: candles[lastIdx].timestamp,
      lastCandleClose: candles[lastIdx].close,
      lastFastMA: fastMA[lastIdx],
      lastSlowMA: slowMA[lastIdx],
      prevFastMA: fastMA[lastIdx - 1],
      prevSlowMA: slowMA[lastIdx - 1],
      position,
      entryPrice: position !== 'flat' ? entryPrice : null,
      entryTime: position !== 'flat' ? entryTime : null,
      equity,  // Now includes mark-to-market P&L
      initialCapital: 1.0,
      profitLocked: 0, // Can be extended for reinvestment tracking
      totalTrades,
      winningTrades,
      tradeLog,
      // Mark-to-market fields
      unrealizedPnlPercent: unrealizedPnl * 100,  // Convert to percentage
      hasOpenPosition: position !== 'flat'
    };

    return {
      netRoi,
      trades: totalTrades,
      winRate,
      maxDrawdown: maxDrawdown * 100, // Percentage
      profitFactor,
      sharpeRatio,
      tradesPerDay,
      tradeLog,
      equityCurve,
      finalState
    };
  }

  private parseTimeframeMinutes(tf: string): number {
    const map: Record<string, number> = {
      '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30,
      '1h': 60, '2h': 120, '4h': 240, '6h': 360, '12h': 720, '1d': 1440
    };
    return map[tf] || 3;
  }
}
