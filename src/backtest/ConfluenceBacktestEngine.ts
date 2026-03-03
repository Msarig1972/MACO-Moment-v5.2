/**
 * Confluence Backtest Engine
 * 
 * Backtests the Multi-TF Smoothed HA + MACD Filter strategy
 * Uses 1h, 4h, 1d timeframes for confluence-based entries/exits
 * 
 * Entry: All 3 TFs show GREEN smoothed HA (+ rising MACD hist if enabled)
 * Exit: ANY TF turns RED (or declining MACD hist if enabled)
 */

import { Logger } from '../utils/Logger';
import { calculateSmoothedHA, getHATrend } from './SmoothedHA';
import { calculateMACD } from './MACD';
import { computeRiskScore, buildStrategyMeta, computeMarketContextFromCandles, MarketContext, RegimeFit, formatMarketContextHeader } from './RiskAdjustedScoring';
import { OHLCV } from '../types';

export interface ConfluenceCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ConfluenceBacktestConfig {
  symbol: string;
  backtestDays: number;
  capital: number;
  leverage: number;
  direction: 'long' | 'short' | 'both';
  
  // Strategy-specific
  smoothingLength: number;       // EMA period for smoothed HA (1-10, default 5)
  useMacdFilter: boolean;        // Enable MACD histogram filter
  macdFast: number;              // MACD fast period (default 12)
  macdSlow: number;              // MACD slow period (default 26)
  macdSignal: number;            // MACD signal period (default 9)
  
  // TF Combination (which TFs to use for confluence)
  tfCombination?: '1h+4h+1d' | '1h+4h' | '1h+1d' | '4h+1d';
  
  // Risk - SL Options
  slType: 'atr1x' | 'atr2x' | 'atr3x' | 'none';
  hardSlPercent: number;         // Used when slType='fixed'
  
  // Risk - TP Options  
  tpType: 'none' | '2x' | '3x' | '4x' | '5x';  // Multiplier of SL distance
  
  // Cost settings
  fees: number;                  // Fee per side in percent (default 0.04)
  slippage: number;              // Slippage per side in percent (default 0.02)
  
  // Reinvestment
  reinvestmentRate?: number;     // 0-100%, portion of profits to reinvest (default 0 = fixed position size)
  
  // Check interval for signal evaluation
  checkInterval?: '3m' | '15m' | '1h';  // How often to check for signals (default '1h')
}

// Multi-option testing configuration
export interface MultiOptionTestConfig {
  symbol: string;
  capital: number;
  leverage: number;
  direction: 'long' | 'short' | 'both';
  
  // Options to test
  testSmoothingLengths: number[];      // e.g., [1,2,3,4,5,6,7,8,9,10]
  testMacdOptions: boolean[];          // e.g., [true, false]
  testTfCombinations: string[];        // e.g., ['1h+4h+1d', '1h+4h', ...]
  testSlTypes: string[];               // e.g., ['fixed', 'atr1x', 'atr2x', ...]
  testTpTypes: string[];               // e.g., ['none', '2x', '3x', ...]
  testPeriods: number[];               // e.g., [1, 3, 7, 30]
  testFees?: number[];                 // e.g., [0.02, 0.04, 0.06]
  testSlippages?: number[];            // e.g., [0.01, 0.02, 0.03]
  testReinvestmentRates?: number[];    // e.g., [0, 50, 100]
  
  // Check intervals to test
  testCheckIntervals?: string[];       // e.g., ['3m', '15m', '1h']
  
  // Fixed params
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  hardSlPercent: number;
  fees: number;
  slippage: number;
  reinvestmentRate?: number;
  checkInterval?: string;
}

// Result for a single combination test
export interface ComboTestResult {
  smoothingLength: number;
  useMacdFilter: boolean;
  tfCombination: string;
  slType: string;
  tpType: string;
  backtestDays: number;
  checkInterval: string;
  fees: number;
  slippage: number;
  reinvestmentRate: number;
  netRoi: number;
  totalTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgTradePercent: number;
  // Risk-adjusted scoring fields
  riskScore: number;
  slEnabled: boolean;
  regimeFit: RegimeFit;
  slHitRate?: number; // SL hits / total trades for whipsaw penalty
  comboKey?: string;
  // For detailed view
  tradeLog?: Array<{
    id: number;
    direction: string;
    entryTime: string;
    exitTime: string;
    entryPrice: number;
    exitPrice: number;
    netPnlPercent: number;
    exitReason: string;
  }>;
}

// Multi-option test result
export interface MultiOptionTestResult {
  symbol: string;
  totalCombinations: number;
  testedCombinations: number;
  executionTimeMs: number;
  topCombos: ComboTestResult[];       // Top 25 sorted by riskScore
  periodResults: {
    period: number;
    topCombo: ComboTestResult;
  }[];
  marketContext: MarketContext;
  marketContextHeader: string;
  marketContextRecommendation: string;
}

export interface ConfluenceTradeRecord {
  id: number;
  direction: 'long' | 'short';
  entryTime: string;
  entryTimestamp: number;
  entryPrice: number;
  exitTime: string;
  exitTimestamp: number;
  exitPrice: number;
  exitReason: 'HA_REVERSAL' | 'MACD_DECLINE' | 'HARD_SL' | 'END_OF_BACKTEST';
  exitTriggerTf: '1h' | '4h' | '1d' | 'SL' | 'EOB';
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  holdingTimeHours: number;
}

export interface ConfluenceBacktestResult {
  symbol: string;
  backtestDays: number;
  backtestStartTime: string;
  backtestEndTime: string;
  capital: number;
  leverage: number;
  direction: string;
  smoothingLength: number;
  useMacdFilter: boolean;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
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
  avgHoldingTimeHours: number;
  
  // Data
  tradeLog: ConfluenceTradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
  executionTimeMs: number;
  
  // Candle verification data (last 50 per TF for UI display)
  candleData: {
    tf1h: CandleVerificationRow[];
    tf4h: CandleVerificationRow[];
    tf1d: CandleVerificationRow[];
    totalCandles: { tf1h: number; tf4h: number; tf1d: number };
    warmupCandles: number;
  };
}

export interface CandleVerificationRow {
  timestamp: number;
  time: string;
  // Full OHLCV
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // Smoothed HA values
  haOpen: number;
  haClose: number;
  haColor: 'green' | 'red' | 'neutral';
  // MACD
  macdHist: number;
  macdTrend: 'rising' | 'declining' | 'flat';
  macdLine?: number;
  signalLine?: number;
}

interface TFState {
  haOpen: number;
  haClose: number;
  isGreen: boolean;
  isRed: boolean;
  macdHist: number;
  prevMacdHist: number;
  isHistRising: boolean;
  isHistDeclining: boolean;
}

export class ConfluenceBacktestEngine {
  private logger = Logger.getInstance();

  /**
   * Run Confluence backtest
   * 
   * @param candles1h - 1h candles
   * @param candles4h - 4h candles
   * @param candles1d - 1d candles
   * @param config - Backtest configuration
   */
  public runBacktest(
    candles1h: ConfluenceCandle[],
    candles4h: ConfluenceCandle[],
    candles1d: ConfluenceCandle[],
    config: ConfluenceBacktestConfig
  ): ConfluenceBacktestResult {
    const startTime = Date.now();

    this.logger.info(`[ConfluenceBacktest] Starting for ${config.symbol}`);
    this.logger.info(`[ConfluenceBacktest] Smoothing: ${config.smoothingLength}, MACD Filter: ${config.useMacdFilter}`);
    this.logger.info(`[ConfluenceBacktest] Candles - 1h: ${candles1h.length}, 4h: ${candles4h.length}, 1d: ${candles1d.length}`);

    // Time boundaries
    const HOUR_MS = 60 * 60 * 1000;
    const now = Date.now();
    const todayMidnightUTC = new Date(now);
    todayMidnightUTC.setUTCHours(0, 0, 0, 0);
    const backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * 24 * HOUR_MS);
    const backtestEndTime = Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS;

    // Find backtest start index in 1h candles (primary iteration TF)
    const backtestStartIdx = candles1h.findIndex(c => c.timestamp >= backtestStartTime);
    if (backtestStartIdx === -1) {
      throw new Error('No 1h candles found within backtest window');
    }

    // Pre-calculate all indicators for each timeframe
    const ha1h = calculateSmoothedHA(candles1h, config.smoothingLength);
    const ha4h = calculateSmoothedHA(candles4h, config.smoothingLength);
    const ha1d = calculateSmoothedHA(candles1d, config.smoothingLength);

    const closes1h = candles1h.map(c => c.close);
    const closes4h = candles4h.map(c => c.close);
    const closes1d = candles1d.map(c => c.close);

    const macd1h = calculateMACD(closes1h, config.macdFast, config.macdSlow, config.macdSignal);
    const macd4h = calculateMACD(closes4h, config.macdFast, config.macdSlow, config.macdSignal);
    const macd1d = calculateMACD(closes1d, config.macdFast, config.macdSlow, config.macdSignal);

    // Build lookup maps for 4h and 1d candles by timestamp
    const idx4hMap = new Map<number, number>();
    const idx1dMap = new Map<number, number>();
    candles4h.forEach((c, i) => idx4hMap.set(c.timestamp, i));
    candles1d.forEach((c, i) => idx1dMap.set(c.timestamp, i));

    // Initialize state
    let position: 'flat' | 'long' | 'short' = 'flat';
    let entryPrice = 0;
    let entryTimestamp = 0;
    let slPrice = 0;

    let equity = config.capital;
    const initialCapital = config.capital;
    const tradeLog: ConfluenceTradeRecord[] = [];
    const equityCurve: { timestamp: number; equity: number }[] = [];
    let tradeId = 0;

    const feesPct = config.fees / 100;
    const slippagePct = config.slippage / 100;
    const totalCostPct = (feesPct + slippagePct) * 2;

    let peakEquity = equity;
    let maxDrawdown = 0;

    // Helper to get TF state at a given 1h timestamp
    const getTFState = (tf: '1h' | '4h' | '1d', timestamp1h: number, idx1h: number): TFState | null => {
      let haValues: { haOpen: number[]; haClose: number[] };
      let macdValues: { histogram: number[] };
      let idx: number;

      if (tf === '1h') {
        haValues = ha1h;
        macdValues = macd1h;
        idx = idx1h;
      } else if (tf === '4h') {
        // Find the 4h candle that contains this 1h timestamp
        const tf4hMs = 4 * HOUR_MS;
        const aligned4hTs = Math.floor(timestamp1h / tf4hMs) * tf4hMs;
        idx = idx4hMap.get(aligned4hTs) ?? -1;
        if (idx < 0) {
          // Find nearest preceding 4h candle
          for (let i = candles4h.length - 1; i >= 0; i--) {
            if (candles4h[i].timestamp <= timestamp1h) {
              idx = i;
              break;
            }
          }
        }
        if (idx < 0) return null;
        haValues = ha4h;
        macdValues = macd4h;
      } else {
        // 1d
        const tf1dMs = 24 * HOUR_MS;
        const aligned1dTs = Math.floor(timestamp1h / tf1dMs) * tf1dMs;
        idx = idx1dMap.get(aligned1dTs) ?? -1;
        if (idx < 0) {
          for (let i = candles1d.length - 1; i >= 0; i--) {
            if (candles1d[i].timestamp <= timestamp1h) {
              idx = i;
              break;
            }
          }
        }
        if (idx < 0) return null;
        haValues = ha1d;
        macdValues = macd1d;
      }

      if (idx < 1) return null;

      const haOpen = haValues.haOpen[idx];
      const haClose = haValues.haClose[idx];
      const macdHist = macdValues.histogram[idx];
      const prevMacdHist = macdValues.histogram[idx - 1];

      if (isNaN(haOpen) || isNaN(haClose)) return null;

      return {
        haOpen,
        haClose,
        isGreen: haClose > haOpen,
        isRed: haClose < haOpen,
        macdHist: isNaN(macdHist) ? 0 : macdHist,
        prevMacdHist: isNaN(prevMacdHist) ? 0 : prevMacdHist,
        isHistRising: !isNaN(macdHist) && !isNaN(prevMacdHist) && macdHist > prevMacdHist,
        isHistDeclining: !isNaN(macdHist) && !isNaN(prevMacdHist) && macdHist < prevMacdHist
      };
    };

    // Check if all TFs are aligned for entry (LONG)
    const checkLongEntry = (tf1h: TFState, tf4h: TFState, tf1d: TFState): boolean => {
      // All must be GREEN
      if (!tf1h.isGreen || !tf4h.isGreen || !tf1d.isGreen) return false;
      
      // If MACD filter enabled, all must have rising histogram
      if (config.useMacdFilter) {
        if (!tf1h.isHistRising || !tf4h.isHistRising || !tf1d.isHistRising) return false;
      }
      
      return true;
    };

    // Check if all TFs are aligned for entry (SHORT)
    const checkShortEntry = (tf1h: TFState, tf4h: TFState, tf1d: TFState): boolean => {
      // All must be RED
      if (!tf1h.isRed || !tf4h.isRed || !tf1d.isRed) return false;
      
      // If MACD filter enabled, all must have declining histogram
      if (config.useMacdFilter) {
        if (!tf1h.isHistDeclining || !tf4h.isHistDeclining || !tf1d.isHistDeclining) return false;
      }
      
      return true;
    };

    // Check exit conditions for LONG
    const checkLongExit = (tf1h: TFState, tf4h: TFState, tf1d: TFState): { exit: boolean; reason: 'HA_REVERSAL' | 'MACD_DECLINE'; triggerTf: '1h' | '4h' | '1d' } | null => {
      // Exit if ANY TF turns RED
      if (tf1h.isRed) return { exit: true, reason: 'HA_REVERSAL', triggerTf: '1h' };
      if (tf4h.isRed) return { exit: true, reason: 'HA_REVERSAL', triggerTf: '4h' };
      if (tf1d.isRed) return { exit: true, reason: 'HA_REVERSAL', triggerTf: '1d' };
      
      // If MACD filter enabled, exit if ANY TF shows declining histogram
      if (config.useMacdFilter) {
        if (tf1h.isHistDeclining) return { exit: true, reason: 'MACD_DECLINE', triggerTf: '1h' };
        if (tf4h.isHistDeclining) return { exit: true, reason: 'MACD_DECLINE', triggerTf: '4h' };
        if (tf1d.isHistDeclining) return { exit: true, reason: 'MACD_DECLINE', triggerTf: '1d' };
      }
      
      return null;
    };

    // Check exit conditions for SHORT
    const checkShortExit = (tf1h: TFState, tf4h: TFState, tf1d: TFState): { exit: boolean; reason: 'HA_REVERSAL' | 'MACD_DECLINE'; triggerTf: '1h' | '4h' | '1d' } | null => {
      // Exit if ANY TF turns GREEN
      if (tf1h.isGreen) return { exit: true, reason: 'HA_REVERSAL', triggerTf: '1h' };
      if (tf4h.isGreen) return { exit: true, reason: 'HA_REVERSAL', triggerTf: '4h' };
      if (tf1d.isGreen) return { exit: true, reason: 'HA_REVERSAL', triggerTf: '1d' };
      
      // If MACD filter enabled, exit if ANY TF shows rising histogram
      if (config.useMacdFilter) {
        if (tf1h.isHistRising) return { exit: true, reason: 'MACD_DECLINE', triggerTf: '1h' };
        if (tf4h.isHistRising) return { exit: true, reason: 'MACD_DECLINE', triggerTf: '4h' };
        if (tf1d.isHistRising) return { exit: true, reason: 'MACD_DECLINE', triggerTf: '1d' };
      }
      
      return null;
    };

    // Reinvestment rate: 0 = fixed position size, 100 = full compounding
    const reinvestRate = (config.reinvestmentRate || 0) / 100;
    
    // Record trade
    const recordTrade = (
      dir: 'long' | 'short',
      entryTs: number,
      entryPx: number,
      exitTs: number,
      exitPx: number,
      reason: 'HA_REVERSAL' | 'MACD_DECLINE' | 'HARD_SL' | 'END_OF_BACKTEST',
      triggerTf: '1h' | '4h' | '1d' | 'SL' | 'EOB'
    ) => {
      const grossPnlPct = dir === 'long'
        ? ((exitPx - entryPx) / entryPx) * 100 * config.leverage
        : ((entryPx - exitPx) / entryPx) * 100 * config.leverage;

      const netPnlPct = grossPnlPct - (totalCostPct * 100);
      
      // Calculate position size based on reinvestment rate
      // 0% = always use initial capital, 100% = always use current equity
      const positionBase = config.capital + (equity - config.capital) * reinvestRate;
      const pnlAmount = (netPnlPct / 100) * positionBase;
      equity += pnlAmount;

      // Update drawdown
      if (equity > peakEquity) peakEquity = equity;
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDrawdown) maxDrawdown = dd;

      tradeLog.push({
        id: ++tradeId,
        direction: dir,
        entryTime: new Date(entryTs).toISOString(),
        entryTimestamp: entryTs,
        entryPrice: entryPx,
        exitTime: new Date(exitTs).toISOString(),
        exitTimestamp: exitTs,
        exitPrice: exitPx,
        exitReason: reason,
        exitTriggerTf: triggerTf,
        grossPnlPercent: grossPnlPct,
        feesPercent: feesPct * 2 * 100,
        slippagePercent: slippagePct * 2 * 100,
        netPnlPercent: netPnlPct,
        holdingTimeHours: (exitTs - entryTs) / HOUR_MS
      });
    };

    // Main backtest loop - iterate through 1h candles
    for (let i = backtestStartIdx; i < candles1h.length; i++) {
      const candle1h = candles1h[i];
      const price = candle1h.close;
      const timestamp = candle1h.timestamp;

      // Skip if beyond backtest end
      if (timestamp > backtestEndTime) break;

      // Get TF states
      const state1h = getTFState('1h', timestamp, i);
      const state4h = getTFState('4h', timestamp, i);
      const state1d = getTFState('1d', timestamp, i);

      if (!state1h || !state4h || !state1d) {
        equityCurve.push({ timestamp, equity });
        continue;
      }

      // Check for hard SL hit
      if (position === 'long' && price <= slPrice) {
        recordTrade('long', entryTimestamp, entryPrice, timestamp, slPrice, 'HARD_SL', 'SL');
        position = 'flat';
      } else if (position === 'short' && price >= slPrice) {
        recordTrade('short', entryTimestamp, entryPrice, timestamp, slPrice, 'HARD_SL', 'SL');
        position = 'flat';
      }

      // Check exits
      if (position === 'long') {
        const exitCheck = checkLongExit(state1h, state4h, state1d);
        if (exitCheck) {
          recordTrade('long', entryTimestamp, entryPrice, timestamp, price, exitCheck.reason, exitCheck.triggerTf);
          position = 'flat';
        }
      } else if (position === 'short') {
        const exitCheck = checkShortExit(state1h, state4h, state1d);
        if (exitCheck) {
          recordTrade('short', entryTimestamp, entryPrice, timestamp, price, exitCheck.reason, exitCheck.triggerTf);
          position = 'flat';
        }
      }

      // Check entries (only if flat)
      if (position === 'flat') {
        if ((config.direction === 'long' || config.direction === 'both') && checkLongEntry(state1h, state4h, state1d)) {
          position = 'long';
          entryPrice = price;
          entryTimestamp = timestamp;
          slPrice = price * (1 - config.hardSlPercent / 100);
        } else if ((config.direction === 'short' || config.direction === 'both') && checkShortEntry(state1h, state4h, state1d)) {
          position = 'short';
          entryPrice = price;
          entryTimestamp = timestamp;
          slPrice = price * (1 + config.hardSlPercent / 100);
        }
      }

      equityCurve.push({ timestamp, equity });
    }

    // Close any open position at end of backtest
    if (position !== 'flat' && candles1h.length > 0) {
      const lastCandle = candles1h[candles1h.length - 1];
      recordTrade(
        position,
        entryTimestamp,
        entryPrice,
        lastCandle.timestamp,
        lastCandle.close,
        'END_OF_BACKTEST',
        'EOB'
      );
    }

    // Calculate metrics
    const wins = tradeLog.filter(t => t.netPnlPercent > 0);
    const losses = tradeLog.filter(t => t.netPnlPercent <= 0);
    const totalWinPct = wins.reduce((s, t) => s + t.netPnlPercent, 0);
    const totalLossPct = Math.abs(losses.reduce((s, t) => s + t.netPnlPercent, 0));

    const avgHoldingTime = tradeLog.length > 0
      ? tradeLog.reduce((s, t) => s + t.holdingTimeHours, 0) / tradeLog.length
      : 0;

    // Build candle verification data (last 50 per TF)
    const buildCandleVerification = (candles: ConfluenceCandle[], smoothLen: number): CandleVerificationRow[] => {
      const ha = calculateSmoothedHA(candles, smoothLen);
      const closes = candles.map(c => c.close);
      const macd = calculateMACD(closes, config.macdFast, config.macdSlow, config.macdSignal);
      
      const rows: CandleVerificationRow[] = [];
      const startIdx = Math.max(0, candles.length - 50);
      
      for (let i = startIdx; i < candles.length; i++) {
        const haOpen = ha.haOpen[i];
        const haClose = ha.haClose[i];
        const hist = macd.histogram[i];
        const prevHist = i > 0 ? macd.histogram[i - 1] : hist;
        
        let haColor: 'green' | 'red' | 'neutral' = 'neutral';
        if (haClose > haOpen) haColor = 'green';
        else if (haClose < haOpen) haColor = 'red';
        
        let macdTrend: 'rising' | 'declining' | 'flat' = 'flat';
        if (!isNaN(hist) && !isNaN(prevHist)) {
          if (hist > prevHist) macdTrend = 'rising';
          else if (hist < prevHist) macdTrend = 'declining';
        }
        
        rows.push({
          timestamp: candles[i].timestamp,
          time: new Date(candles[i].timestamp).toISOString(),
          open: candles[i].open,
          high: candles[i].high,
          low: candles[i].low,
          close: candles[i].close,
          volume: candles[i].volume,
          haOpen: isNaN(haOpen) ? 0 : haOpen,
          haClose: isNaN(haClose) ? 0 : haClose,
          haColor,
          macdHist: isNaN(hist) ? 0 : hist,
          macdTrend,
          macdLine: macd.macdLine?.[i] || 0,
          signalLine: macd.signalLine?.[i] || 0
        });
      }
      return rows;
    };

    const candleData = {
      tf1h: buildCandleVerification(candles1h, config.smoothingLength),
      tf4h: buildCandleVerification(candles4h, config.smoothingLength),
      tf1d: buildCandleVerification(candles1d, config.smoothingLength),
      totalCandles: { tf1h: candles1h.length, tf4h: candles4h.length, tf1d: candles1d.length },
      warmupCandles: config.macdSlow + config.macdSignal + config.smoothingLength
    };

    const result: ConfluenceBacktestResult = {
      symbol: config.symbol,
      backtestDays: config.backtestDays,
      backtestStartTime: new Date(backtestStartTime).toISOString(),
      backtestEndTime: new Date(backtestEndTime).toISOString(),
      capital: config.capital,
      leverage: config.leverage,
      direction: config.direction,
      smoothingLength: config.smoothingLength,
      useMacdFilter: config.useMacdFilter,
      macdFast: config.macdFast,
      macdSlow: config.macdSlow,
      macdSignal: config.macdSignal,
      hardSlPercent: config.hardSlPercent,

      netRoi: ((equity - initialCapital) / initialCapital) * 100,
      totalTrades: tradeLog.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      winRate: tradeLog.length > 0 ? (wins.length / tradeLog.length) * 100 : 0,
      maxDrawdown,
      profitFactor: totalLossPct > 0 ? totalWinPct / totalLossPct : totalWinPct > 0 ? Infinity : 0,
      avgTradePercent: tradeLog.length > 0 ? tradeLog.reduce((s, t) => s + t.netPnlPercent, 0) / tradeLog.length : 0,
      avgWinPercent: wins.length > 0 ? totalWinPct / wins.length : 0,
      avgLossPercent: losses.length > 0 ? totalLossPct / losses.length : 0,
      tradesPerDay: config.backtestDays > 0 ? tradeLog.length / config.backtestDays : 0,
      avgHoldingTimeHours: avgHoldingTime,

      tradeLog,
      equityCurve,
      executionTimeMs: Date.now() - startTime,
      candleData
    };

    this.logger.info(`[ConfluenceBacktest] Complete: ${tradeLog.length} trades, ${result.netRoi.toFixed(2)}% ROI, ${result.winRate.toFixed(1)}% win rate`);

    return result;
  }

  /**
   * Run multi-option backtest testing all combinations
   */
  public runMultiOptionTest(
    candles1h: ConfluenceCandle[],
    candles4h: ConfluenceCandle[],
    candles1d: ConfluenceCandle[],
    config: MultiOptionTestConfig
  ): MultiOptionTestResult {
    const startTime = Date.now();
    const allResults: ComboTestResult[] = [];

    // Compute market context from 1h candles (last 24 candles = 24 hours)
    const recentCandles1h = candles1h.slice(-24);
    const ohlcvCandles: OHLCV[] = recentCandles1h.map(c => ({
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume
    }));
    const marketContext = computeMarketContextFromCandles(ohlcvCandles);
    const { header: marketContextHeader, recommendation: marketContextRecommendation } = formatMarketContextHeader(marketContext);

    // Get check intervals to test (default to single interval if not specified)
    const checkIntervalsToTest = config.testCheckIntervals && config.testCheckIntervals.length > 0 
      ? config.testCheckIntervals 
      : [config.checkInterval || '1h'];

    // Calculate total combinations
    const totalCombinations = 
      config.testSmoothingLengths.length *
      config.testMacdOptions.length *
      config.testTfCombinations.length *
      config.testSlTypes.length *
      config.testTpTypes.length *
      config.testPeriods.length *
      checkIntervalsToTest.length;

    this.logger.info(`[MultiOptionTest] Starting for ${config.symbol} - ${totalCombinations} combinations`);

    // Test each period
    for (const period of config.testPeriods) {
      // Test each check interval
      for (const checkInterval of checkIntervalsToTest) {
        // Test each combination
        for (const smoothing of config.testSmoothingLengths) {
          for (const useMacd of config.testMacdOptions) {
            for (const tfCombo of config.testTfCombinations) {
              for (const slType of config.testSlTypes) {
                for (const tpType of config.testTpTypes) {
                  try {
                    const btConfig: ConfluenceBacktestConfig = {
                      symbol: config.symbol,
                      backtestDays: period,
                      capital: config.capital,
                      leverage: config.leverage,
                      direction: config.direction,
                      smoothingLength: smoothing,
                      useMacdFilter: useMacd,
                      macdFast: config.macdFast,
                      macdSlow: config.macdSlow,
                      macdSignal: config.macdSignal,
                      tfCombination: tfCombo as any,
                      slType: slType as any,
                      hardSlPercent: config.hardSlPercent,
                      tpType: tpType as any,
                      fees: config.fees,
                      slippage: config.slippage,
                      checkInterval: checkInterval as any
                    };

                    const result = this.runBacktestFast(candles1h, candles4h, candles1d, btConfig);
                    
                    // Calculate risk score for this combo
                    const slEnabled = slType !== 'none';
                    const strategyMeta = buildStrategyMeta({
                      tfCombination: tfCombo,
                      checkInterval,
                      slType
                    });
                    const riskScoreBreakdown = computeRiskScore(
                      { roi: result.netRoi, winRate: result.winRate, maxDrawdown: result.maxDrawdown, slHitRate: result.slHitRate },
                      strategyMeta,
                      marketContext
                    );

                    const comboKey = `S${smoothing}_${useMacd ? 'M' : 'N'}_${tfCombo}_${slType}_${tpType}_${period}d_${checkInterval}`;

                    allResults.push({
                      smoothingLength: smoothing,
                      useMacdFilter: useMacd,
                      tfCombination: tfCombo,
                      slType,
                      tpType,
                      backtestDays: period,
                      checkInterval,
                      fees: config.fees,
                      slippage: config.slippage,
                      reinvestmentRate: config.reinvestmentRate || 0,
                      netRoi: result.netRoi,
                      totalTrades: result.totalTrades,
                      winRate: result.winRate,
                      maxDrawdown: result.maxDrawdown,
                      profitFactor: result.profitFactor,
                      avgTradePercent: result.avgTradePercent,
                      riskScore: riskScoreBreakdown.finalScore,
                      slEnabled,
                      regimeFit: riskScoreBreakdown.regimeFit,
                      slHitRate: result.slHitRate,
                      comboKey
                    });
                  } catch (err) {
                    // Skip failed combinations
                  }
                }
              }
            }
          }
        }
      }
    }

    // Sort by riskScore descending and take top 25
    allResults.sort((a, b) => b.riskScore - a.riskScore);
    const topCombos = allResults.slice(0, 25);

    // Get best combo per period
    const periodResults = config.testPeriods.map(period => {
      const periodCombos = allResults.filter(r => r.backtestDays === period);
      return {
        period,
        topCombo: periodCombos[0] || null as any
      };
    }).filter(r => r.topCombo);

    this.logger.info(`[MultiOptionTest] Complete: ${allResults.length} combinations tested in ${Date.now() - startTime}ms`);

    return {
      symbol: config.symbol,
      totalCombinations,
      testedCombinations: allResults.length,
      executionTimeMs: Date.now() - startTime,
      topCombos,
      periodResults,
      marketContext,
      marketContextHeader,
      marketContextRecommendation
    };
  }

  /**
   * Fast backtest without candle verification data (for multi-option testing)
   */
  private runBacktestFast(
    candles1h: ConfluenceCandle[],
    candles4h: ConfluenceCandle[],
    candles1d: ConfluenceCandle[],
    config: ConfluenceBacktestConfig
  ): { netRoi: number; totalTrades: number; winRate: number; maxDrawdown: number; profitFactor: number; avgTradePercent: number; slHitRate: number } {
    const HOUR_MS = 60 * 60 * 1000;
    const now = Date.now();
    const todayMidnightUTC = new Date(now);
    todayMidnightUTC.setUTCHours(0, 0, 0, 0);
    const backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * 24 * HOUR_MS);
    const backtestEndTime = Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS;

    const backtestStartIdx = candles1h.findIndex(c => c.timestamp >= backtestStartTime);
    if (backtestStartIdx === -1) {
      return { netRoi: 0, totalTrades: 0, winRate: 0, maxDrawdown: 0, profitFactor: 0, avgTradePercent: 0, slHitRate: 0 };
    }

    // Pre-calculate indicators
    const ha1h = calculateSmoothedHA(candles1h, config.smoothingLength);
    const ha4h = calculateSmoothedHA(candles4h, config.smoothingLength);
    const ha1d = calculateSmoothedHA(candles1d, config.smoothingLength);

    const closes1h = candles1h.map(c => c.close);
    const closes4h = candles4h.map(c => c.close);
    const closes1d = candles1d.map(c => c.close);

    const macd1h = calculateMACD(closes1h, config.macdFast, config.macdSlow, config.macdSignal);
    const macd4h = calculateMACD(closes4h, config.macdFast, config.macdSlow, config.macdSignal);
    const macd1d = calculateMACD(closes1d, config.macdFast, config.macdSlow, config.macdSignal);

    // Build lookup maps
    const idx4hMap = new Map<number, number>();
    const idx1dMap = new Map<number, number>();
    candles4h.forEach((c, i) => idx4hMap.set(c.timestamp, i));
    candles1d.forEach((c, i) => idx1dMap.set(c.timestamp, i));

    // Determine which TFs to use based on tfCombination
    const tfCombo = config.tfCombination || '1h+4h+1d';
    const use1h = tfCombo.includes('1h');
    const use4h = tfCombo.includes('4h');
    const use1d = tfCombo.includes('1d');

    // Calculate ATR for dynamic SL using LOWEST ACTIVE HTF (matches LAF engine)
    // Priority: 1h > 4h > 1d
    const atrSourceCandles = use1h ? candles1h : use4h ? candles4h : candles1d;
    const atr14 = this.calculateATR(atrSourceCandles, 14);

    // State
    let position: 'flat' | 'long' | 'short' = 'flat';
    let entryPrice = 0;
    let entryTimestamp = 0;
    let slPrice = 0;
    let tpPrice = 0;

    let equity = config.capital;
    const initialCapital = config.capital;
    let wins = 0;
    let losses = 0;
    let slHits = 0; // Track SL hits for whipsaw penalty
    let totalPnl = 0;
    let totalWinPnl = 0;
    let totalLossPnl = 0;

    const feesPct = config.fees / 100;
    const slippagePct = config.slippage / 100;
    const totalCostPct = (feesPct + slippagePct) * 2;

    let peakEquity = equity;
    let maxDrawdown = 0;

    // Helper to get TF state
    const getTFState = (tf: '1h' | '4h' | '1d', timestamp1h: number, idx1h: number): TFState | null => {
      let haValues: { haOpen: number[]; haClose: number[] };
      let macdValues: { histogram: number[] };
      let idx: number;

      if (tf === '1h') {
        haValues = ha1h; macdValues = macd1h; idx = idx1h;
      } else if (tf === '4h') {
        const tf4hMs = 4 * HOUR_MS;
        const aligned4hTs = Math.floor(timestamp1h / tf4hMs) * tf4hMs;
        idx = idx4hMap.get(aligned4hTs) ?? -1;
        if (idx < 0) {
          for (let i = candles4h.length - 1; i >= 0; i--) {
            if (candles4h[i].timestamp <= timestamp1h) { idx = i; break; }
          }
        }
        if (idx < 0) return null;
        haValues = ha4h; macdValues = macd4h;
      } else {
        const tf1dMs = 24 * HOUR_MS;
        const aligned1dTs = Math.floor(timestamp1h / tf1dMs) * tf1dMs;
        idx = idx1dMap.get(aligned1dTs) ?? -1;
        if (idx < 0) {
          for (let i = candles1d.length - 1; i >= 0; i--) {
            if (candles1d[i].timestamp <= timestamp1h) { idx = i; break; }
          }
        }
        if (idx < 0) return null;
        haValues = ha1d; macdValues = macd1d;
      }

      if (idx < 1) return null;
      const haOpen = haValues.haOpen[idx];
      const haClose = haValues.haClose[idx];
      const macdHist = macdValues.histogram[idx];
      const prevMacdHist = macdValues.histogram[idx - 1];
      if (isNaN(haOpen) || isNaN(haClose)) return null;

      return {
        haOpen, haClose,
        isGreen: haClose > haOpen,
        isRed: haClose < haOpen,
        macdHist: isNaN(macdHist) ? 0 : macdHist,
        prevMacdHist: isNaN(prevMacdHist) ? 0 : prevMacdHist,
        isHistRising: !isNaN(macdHist) && !isNaN(prevMacdHist) && macdHist > prevMacdHist,
        isHistDeclining: !isNaN(macdHist) && !isNaN(prevMacdHist) && macdHist < prevMacdHist
      };
    };

    // Entry/Exit checks with TF combination support
    const checkLongEntry = (s1h: TFState | null, s4h: TFState | null, s1d: TFState | null): boolean => {
      if (use1h && (!s1h || !s1h.isGreen)) return false;
      if (use4h && (!s4h || !s4h.isGreen)) return false;
      if (use1d && (!s1d || !s1d.isGreen)) return false;
      if (config.useMacdFilter) {
        if (use1h && (!s1h || !s1h.isHistRising)) return false;
        if (use4h && (!s4h || !s4h.isHistRising)) return false;
        if (use1d && (!s1d || !s1d.isHistRising)) return false;
      }
      return true;
    };

    const checkShortEntry = (s1h: TFState | null, s4h: TFState | null, s1d: TFState | null): boolean => {
      if (use1h && (!s1h || !s1h.isRed)) return false;
      if (use4h && (!s4h || !s4h.isRed)) return false;
      if (use1d && (!s1d || !s1d.isRed)) return false;
      if (config.useMacdFilter) {
        if (use1h && (!s1h || !s1h.isHistDeclining)) return false;
        if (use4h && (!s4h || !s4h.isHistDeclining)) return false;
        if (use1d && (!s1d || !s1d.isHistDeclining)) return false;
      }
      return true;
    };

    const checkLongExit = (s1h: TFState | null, s4h: TFState | null, s1d: TFState | null): boolean => {
      if (use1h && s1h?.isRed) return true;
      if (use4h && s4h?.isRed) return true;
      if (use1d && s1d?.isRed) return true;
      if (config.useMacdFilter) {
        if (use1h && s1h?.isHistDeclining) return true;
        if (use4h && s4h?.isHistDeclining) return true;
        if (use1d && s1d?.isHistDeclining) return true;
      }
      return false;
    };

    const checkShortExit = (s1h: TFState | null, s4h: TFState | null, s1d: TFState | null): boolean => {
      if (use1h && s1h?.isGreen) return true;
      if (use4h && s4h?.isGreen) return true;
      if (use1d && s1d?.isGreen) return true;
      if (config.useMacdFilter) {
        if (use1h && s1h?.isHistRising) return true;
        if (use4h && s4h?.isHistRising) return true;
        if (use1d && s1d?.isHistRising) return true;
      }
      return false;
    };

    // Calculate SL distance based on type
    const getSlDistance = (price: number, idx: number): number => {
      switch (config.slType) {
        case 'atr1x': return atr14[idx] || price * 0.02;
        case 'atr2x': return (atr14[idx] || price * 0.02) * 2;
        case 'atr3x': return (atr14[idx] || price * 0.02) * 3;
        case 'none': return price * 100; // Effectively no SL
        default: return atr14[idx] || price * 0.02;
      }
    };

    // Calculate TP distance based on SL distance
    const getTpDistance = (slDist: number): number => {
      switch (config.tpType) {
        case '2x': return slDist * 2;
        case '3x': return slDist * 3;
        case '4x': return slDist * 4;
        case '5x': return slDist * 5;
        case 'none': return Infinity;
        default: return Infinity;
      }
    };

    // Reinvestment rate: 0 = fixed position size, 100 = full compounding
    const reinvestRate = (config.reinvestmentRate || 0) / 100;

    // Record trade result
    const recordTrade = (dir: 'long' | 'short', entryPx: number, exitPx: number) => {
      const grossPnlPct = dir === 'long'
        ? ((exitPx - entryPx) / entryPx) * 100 * config.leverage
        : ((entryPx - exitPx) / entryPx) * 100 * config.leverage;
      const netPnlPct = grossPnlPct - (totalCostPct * 100);
      // Calculate position size based on reinvestment rate
      const positionBase = initialCapital + (equity - initialCapital) * reinvestRate;
      const pnlAmount = (netPnlPct / 100) * positionBase;
      equity += pnlAmount;
      totalPnl += netPnlPct;
      if (netPnlPct > 0) { wins++; totalWinPnl += netPnlPct; }
      else { losses++; totalLossPnl += Math.abs(netPnlPct); }
      if (equity > peakEquity) peakEquity = equity;
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDrawdown) maxDrawdown = dd;
    };

    // Main loop
    for (let i = backtestStartIdx; i < candles1h.length; i++) {
      const candle1h = candles1h[i];
      const price = candle1h.close;
      const timestamp = candle1h.timestamp;
      if (timestamp > backtestEndTime) break;

      const state1h = use1h ? getTFState('1h', timestamp, i) : null;
      const state4h = use4h ? getTFState('4h', timestamp, i) : null;
      const state1d = use1d ? getTFState('1d', timestamp, i) : null;

      // Check SL/TP hits
      if (position === 'long') {
        if (config.slType !== 'none' && price <= slPrice) {
          recordTrade('long', entryPrice, slPrice);
          slHits++;
          position = 'flat';
        } else if (config.tpType !== 'none' && price >= tpPrice) {
          recordTrade('long', entryPrice, tpPrice);
          position = 'flat';
        } else if (checkLongExit(state1h, state4h, state1d)) {
          recordTrade('long', entryPrice, price);
          position = 'flat';
        }
      } else if (position === 'short') {
        if (config.slType !== 'none' && price >= slPrice) {
          recordTrade('short', entryPrice, slPrice);
          slHits++;
          position = 'flat';
        } else if (config.tpType !== 'none' && price <= tpPrice) {
          recordTrade('short', entryPrice, tpPrice);
          position = 'flat';
        } else if (checkShortExit(state1h, state4h, state1d)) {
          recordTrade('short', entryPrice, price);
          position = 'flat';
        }
      }

      // Check entries
      if (position === 'flat') {
        if ((config.direction === 'long' || config.direction === 'both') && checkLongEntry(state1h, state4h, state1d)) {
          position = 'long';
          entryPrice = price;
          entryTimestamp = timestamp;
          const slDist = getSlDistance(price, i);
          slPrice = price - slDist;
          tpPrice = price + getTpDistance(slDist);
        } else if ((config.direction === 'short' || config.direction === 'both') && checkShortEntry(state1h, state4h, state1d)) {
          position = 'short';
          entryPrice = price;
          entryTimestamp = timestamp;
          const slDist = getSlDistance(price, i);
          slPrice = price + slDist;
          tpPrice = price - getTpDistance(slDist);
        }
      }
    }

    // Close open position at end
    if (position !== 'flat' && candles1h.length > 0) {
      const lastCandle = candles1h[candles1h.length - 1];
      recordTrade(position, entryPrice, lastCandle.close);
    }

    const totalTrades = wins + losses;
    return {
      netRoi: ((equity - initialCapital) / initialCapital) * 100,
      totalTrades,
      winRate: totalTrades > 0 ? (wins / totalTrades) * 100 : 0,
      maxDrawdown,
      profitFactor: totalLossPnl > 0 ? totalWinPnl / totalLossPnl : totalWinPnl > 0 ? Infinity : 0,
      avgTradePercent: totalTrades > 0 ? totalPnl / totalTrades : 0,
      slHitRate: totalTrades > 0 ? slHits / totalTrades : 0
    };
  }

  /**
   * Calculate ATR (Average True Range)
   */
  private calculateATR(candles: ConfluenceCandle[], period: number): number[] {
    const atr: number[] = [];
    if (candles.length < 2) return atr;

    const tr: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;
      tr.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
    }

    // First ATR is SMA of first 'period' TR values
    let sum = 0;
    for (let i = 0; i < period && i < tr.length; i++) {
      sum += tr[i];
      atr.push(NaN);
    }
    if (tr.length >= period) {
      atr.push(sum / period);
    }

    // Subsequent ATRs use Wilder smoothing
    for (let i = period; i < tr.length; i++) {
      const prevAtr = atr[atr.length - 1];
      atr.push((prevAtr * (period - 1) + tr[i]) / period);
    }

    // Pad the beginning with NaN to align with candle indices
    return [NaN, ...atr];
  }
}
