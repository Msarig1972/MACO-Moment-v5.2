/**
 * Trend Hunter Backtest Engine
 * 
 * Backtests the DBB-HA (Dynamic Bollinger Box + Heiken Ashi) strategy
 * Uses HTF (1H) for box levels and LTF (3m) for entries/exits
 */

import { Logger } from '../utils/Logger';

export interface TrendHunterCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TrendHunterBacktestConfig {
  symbol: string;
  ltfTimeframe: string;      // LTF for entries/exits (default: 3m)
  htfTimeframe: string;      // HTF for box levels (default: 1h)
  backtestDays: number;
  capital: number;
  leverage: number;
  direction: 'long' | 'short' | 'both';
  boxLookback: number;       // Number of HTF candles for box (default: 4)
  hardSlPercent: number;     // Hard stop-loss percentage (default: 2.0)
  fees: number;              // Fee per side in percent (default: 0.04)
  slippage: number;          // Slippage per side in percent (default: 0.02)
}

export interface TrendHunterTradeRecord {
  id: number;
  direction: 'long' | 'short';
  entryTime: string;
  entryTimestamp: number;
  entryPrice: number;
  exitTime: string;
  exitTimestamp: number;
  exitPrice: number;
  exitReason: 'HA_O_CROSS' | 'HARD_SL' | 'END_OF_BACKTEST';
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  boxTop: number;
  boxBottom: number;
  haOpen: number;
}

export interface TrendHunterBacktestResult {
  symbol: string;
  ltfTimeframe: string;
  htfTimeframe: string;
  backtestDays: number;
  backtestStartTime: string;
  backtestEndTime: string;
  capital: number;
  leverage: number;
  direction: string;
  boxLookback: number;
  hardSlPercent: number;
  // Performance metrics
  netRoi: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgTradePercent: number;
  avgWinPercent: number;
  avgLossPercent: number;
  tradesPerDay: number;
  // Data
  tradeLog: TrendHunterTradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
  executionTimeMs: number;
}

export class TrendHunterBacktestEngine {
  private logger = Logger.getInstance();

  /**
   * Run Trend Hunter backtest
   * @param ltfCandles LTF candles (3m) for signal generation
   * @param htfCandles HTF candles (1H) for box levels
   * @param config Backtest configuration
   */
  public runBacktest(
    ltfCandles: TrendHunterCandle[],
    htfCandles: TrendHunterCandle[],
    config: TrendHunterBacktestConfig
  ): TrendHunterBacktestResult {
    const startTime = Date.now();
    
    this.logger.info(`[TrendHunterBacktest] Starting for ${config.symbol}`);
    this.logger.info(`[TrendHunterBacktest] LTF: ${config.ltfTimeframe}, HTF: ${config.htfTimeframe}, Days: ${config.backtestDays}`);
    this.logger.info(`[TrendHunterBacktest] LTF candles: ${ltfCandles.length}, HTF candles: ${htfCandles.length}`);
    
    // Calculate time boundaries
    const ltfTfMs = this.parseTimeframeMs(config.ltfTimeframe);
    const htfTfMs = this.parseTimeframeMs(config.htfTimeframe);
    
    const now = Date.now();
    const todayMidnightUTC = new Date(now);
    todayMidnightUTC.setUTCHours(0, 0, 0, 0);
    const backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * 24 * 60 * 60 * 1000);
    const lastClosedCandleTime = Math.floor(now / ltfTfMs) * ltfTfMs - ltfTfMs;
    
    // Find backtest start index in LTF candles
    const backtestStartIdx = ltfCandles.findIndex(c => c.timestamp >= backtestStartTime);
    if (backtestStartIdx === -1) {
      throw new Error('No LTF candles found within backtest window');
    }
    
    // Initialize state
    let boxTop: number | null = null;
    let boxBottom: number | null = null;
    let haOpen: number | null = null;
    let haClose: number | null = null;
    let lastHtfTimestamp: number = 0;
    
    let position: 'flat' | 'long' | 'short' = 'flat';
    let entryPrice: number = 0;
    let entryTimestamp: number = 0;
    let slPrice: number = 0;
    
    let equity = config.capital;
    const initialCapital = config.capital;
    const tradeLog: TrendHunterTradeRecord[] = [];
    const equityCurve: { timestamp: number; equity: number }[] = [];
    let tradeId = 0;
    
    const feesPct = config.fees / 100;
    const slippagePct = config.slippage / 100;
    const totalCostPct = (feesPct + slippagePct) * 2; // Entry + Exit
    
    // Track peak equity for drawdown calculation
    let peakEquity = equity;
    let maxDrawdown = 0;
    
    // Process LTF candles
    for (let i = backtestStartIdx; i < ltfCandles.length; i++) {
      const ltfCandle = ltfCandles[i];
      
      // Check if new HTF candle closed
      const htfCandleTime = Math.floor(ltfCandle.timestamp / htfTfMs) * htfTfMs;
      if (htfCandleTime > lastHtfTimestamp) {
        // Find closed HTF candles up to this point
        const closedHtfCandles = htfCandles.filter(c => c.timestamp < htfCandleTime);
        if (closedHtfCandles.length >= config.boxLookback) {
          // Update box levels
          const boxCandles = closedHtfCandles.slice(-config.boxLookback);
          boxTop = Math.max(...boxCandles.map(c => c.high));
          boxBottom = Math.min(...boxCandles.map(c => c.low));
          
          // Update HA values
          const lastHtf = closedHtfCandles[closedHtfCandles.length - 1];
          const newHaClose = (lastHtf.open + lastHtf.high + lastHtf.low + lastHtf.close) / 4;
          
          if (haOpen === null || haClose === null) {
            haOpen = (lastHtf.open + newHaClose) / 2;
          } else {
            haOpen = (haOpen + haClose) / 2;
          }
          haClose = newHaClose;
          
          lastHtfTimestamp = htfCandleTime;
        }
      }
      
      // Skip if levels not initialized
      if (boxTop === null || boxBottom === null || haOpen === null) {
        continue;
      }
      
      const close = ltfCandle.close;
      const high = ltfCandle.high;
      const low = ltfCandle.low;
      
      // ===== CHECK HARD SL (during candle) =====
      if (position === 'long' && low <= slPrice) {
        // Hard SL hit for long
        const exitPrice = slPrice;
        const grossPnl = ((exitPrice - entryPrice) / entryPrice) * 100 * config.leverage;
        const netPnl = grossPnl - (totalCostPct * 100);
        
        equity *= (1 + netPnl / 100);
        
        tradeLog.push({
          id: ++tradeId,
          direction: 'long',
          entryTime: new Date(entryTimestamp).toISOString(),
          entryTimestamp,
          entryPrice,
          exitTime: new Date(ltfCandle.timestamp).toISOString(),
          exitTimestamp: ltfCandle.timestamp,
          exitPrice,
          exitReason: 'HARD_SL',
          grossPnlPercent: grossPnl,
          feesPercent: feesPct * 100 * 2,
          slippagePercent: slippagePct * 100 * 2,
          netPnlPercent: netPnl,
          boxTop,
          boxBottom,
          haOpen
        });
        
        position = 'flat';
        entryPrice = 0;
        slPrice = 0;
      } else if (position === 'short' && high >= slPrice) {
        // Hard SL hit for short
        const exitPrice = slPrice;
        const grossPnl = ((entryPrice - exitPrice) / entryPrice) * 100 * config.leverage;
        const netPnl = grossPnl - (totalCostPct * 100);
        
        equity *= (1 + netPnl / 100);
        
        tradeLog.push({
          id: ++tradeId,
          direction: 'short',
          entryTime: new Date(entryTimestamp).toISOString(),
          entryTimestamp,
          entryPrice,
          exitTime: new Date(ltfCandle.timestamp).toISOString(),
          exitTimestamp: ltfCandle.timestamp,
          exitPrice,
          exitReason: 'HARD_SL',
          grossPnlPercent: grossPnl,
          feesPercent: feesPct * 100 * 2,
          slippagePercent: slippagePct * 100 * 2,
          netPnlPercent: netPnl,
          boxTop,
          boxBottom,
          haOpen
        });
        
        position = 'flat';
        entryPrice = 0;
        slPrice = 0;
      }
      
      // ===== CHECK HA_O EXIT (at candle close) =====
      if (position === 'long' && close < haOpen) {
        // Exit long
        const exitPrice = close;
        const grossPnl = ((exitPrice - entryPrice) / entryPrice) * 100 * config.leverage;
        const netPnl = grossPnl - (totalCostPct * 100);
        
        equity *= (1 + netPnl / 100);
        
        tradeLog.push({
          id: ++tradeId,
          direction: 'long',
          entryTime: new Date(entryTimestamp).toISOString(),
          entryTimestamp,
          entryPrice,
          exitTime: new Date(ltfCandle.timestamp).toISOString(),
          exitTimestamp: ltfCandle.timestamp,
          exitPrice,
          exitReason: 'HA_O_CROSS',
          grossPnlPercent: grossPnl,
          feesPercent: feesPct * 100 * 2,
          slippagePercent: slippagePct * 100 * 2,
          netPnlPercent: netPnl,
          boxTop,
          boxBottom,
          haOpen
        });
        
        position = 'flat';
        entryPrice = 0;
        slPrice = 0;
      } else if (position === 'short' && close > haOpen) {
        // Exit short
        const exitPrice = close;
        const grossPnl = ((entryPrice - exitPrice) / entryPrice) * 100 * config.leverage;
        const netPnl = grossPnl - (totalCostPct * 100);
        
        equity *= (1 + netPnl / 100);
        
        tradeLog.push({
          id: ++tradeId,
          direction: 'short',
          entryTime: new Date(entryTimestamp).toISOString(),
          entryTimestamp,
          entryPrice,
          exitTime: new Date(ltfCandle.timestamp).toISOString(),
          exitTimestamp: ltfCandle.timestamp,
          exitPrice,
          exitReason: 'HA_O_CROSS',
          grossPnlPercent: grossPnl,
          feesPercent: feesPct * 100 * 2,
          slippagePercent: slippagePct * 100 * 2,
          netPnlPercent: netPnl,
          boxTop,
          boxBottom,
          haOpen
        });
        
        position = 'flat';
        entryPrice = 0;
        slPrice = 0;
      }
      
      // ===== CHECK ENTRY (at candle close) =====
      if (position === 'flat') {
        // Long entry: close > boxTop
        if (close > boxTop && (config.direction === 'long' || config.direction === 'both')) {
          position = 'long';
          entryPrice = close;
          entryTimestamp = ltfCandle.timestamp;
          slPrice = entryPrice * (1 - config.hardSlPercent / 100);
        }
        // Short entry: close < boxBottom
        else if (close < boxBottom && (config.direction === 'short' || config.direction === 'both')) {
          position = 'short';
          entryPrice = close;
          entryTimestamp = ltfCandle.timestamp;
          slPrice = entryPrice * (1 + config.hardSlPercent / 100);
        }
      }
      
      // Update equity curve
      equityCurve.push({ timestamp: ltfCandle.timestamp, equity });
      
      // Update drawdown
      if (equity > peakEquity) {
        peakEquity = equity;
      }
      const drawdown = ((peakEquity - equity) / peakEquity) * 100;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
    
    // Close any open position at end of backtest
    if (position !== 'flat' && ltfCandles.length > 0) {
      const lastCandle = ltfCandles[ltfCandles.length - 1];
      const exitPrice = lastCandle.close;
      const grossPnl = position === 'long'
        ? ((exitPrice - entryPrice) / entryPrice) * 100 * config.leverage
        : ((entryPrice - exitPrice) / entryPrice) * 100 * config.leverage;
      const netPnl = grossPnl - (totalCostPct * 100);
      
      equity *= (1 + netPnl / 100);
      
      tradeLog.push({
        id: ++tradeId,
        direction: position,
        entryTime: new Date(entryTimestamp).toISOString(),
        entryTimestamp,
        entryPrice,
        exitTime: new Date(lastCandle.timestamp).toISOString(),
        exitTimestamp: lastCandle.timestamp,
        exitPrice,
        exitReason: 'END_OF_BACKTEST',
        grossPnlPercent: grossPnl,
        feesPercent: feesPct * 100 * 2,
        slippagePercent: slippagePct * 100 * 2,
        netPnlPercent: netPnl,
        boxTop: boxTop || 0,
        boxBottom: boxBottom || 0,
        haOpen: haOpen || 0
      });
    }
    
    // Calculate final metrics
    const netRoi = ((equity - initialCapital) / initialCapital) * 100;
    const totalTrades = tradeLog.length;
    const winningTrades = tradeLog.filter(t => t.netPnlPercent > 0).length;
    const losingTrades = tradeLog.filter(t => t.netPnlPercent <= 0).length;
    const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
    
    const wins = tradeLog.filter(t => t.netPnlPercent > 0);
    const losses = tradeLog.filter(t => t.netPnlPercent <= 0);
    const totalWins = wins.reduce((sum, t) => sum + t.netPnlPercent, 0);
    const totalLosses = Math.abs(losses.reduce((sum, t) => sum + t.netPnlPercent, 0));
    const profitFactor = totalLosses > 0 ? totalWins / totalLosses : totalWins > 0 ? Infinity : 0;
    
    const avgTradePercent = totalTrades > 0 ? tradeLog.reduce((sum, t) => sum + t.netPnlPercent, 0) / totalTrades : 0;
    const avgWinPercent = wins.length > 0 ? totalWins / wins.length : 0;
    const avgLossPercent = losses.length > 0 ? totalLosses / losses.length : 0;
    const tradesPerDay = config.backtestDays > 0 ? totalTrades / config.backtestDays : 0;
    
    const executionTimeMs = Date.now() - startTime;
    
    this.logger.info(`[TrendHunterBacktest] Complete: ${totalTrades} trades, ROI: ${netRoi.toFixed(2)}%, WinRate: ${winRate.toFixed(1)}%`);
    
    return {
      symbol: config.symbol,
      ltfTimeframe: config.ltfTimeframe,
      htfTimeframe: config.htfTimeframe,
      backtestDays: config.backtestDays,
      backtestStartTime: new Date(backtestStartTime).toISOString(),
      backtestEndTime: new Date(lastClosedCandleTime).toISOString(),
      capital: config.capital,
      leverage: config.leverage,
      direction: config.direction,
      boxLookback: config.boxLookback,
      hardSlPercent: config.hardSlPercent,
      netRoi,
      totalTrades,
      winningTrades,
      losingTrades,
      winRate,
      maxDrawdown,
      profitFactor,
      avgTradePercent,
      avgWinPercent,
      avgLossPercent,
      tradesPerDay,
      tradeLog,
      equityCurve,
      executionTimeMs
    };
  }

  private parseTimeframeMs(tf: string): number {
    const match = tf.match(/^(\d+)([mhd])$/i);
    if (!match) return 3 * 60 * 1000; // Default 3m
    
    const value = parseInt(match[1]);
    const unit = match[2].toLowerCase();
    
    switch (unit) {
      case 'm': return value * 60 * 1000;
      case 'h': return value * 60 * 60 * 1000;
      case 'd': return value * 24 * 60 * 60 * 1000;
      default: return 3 * 60 * 1000;
    }
  }
}
