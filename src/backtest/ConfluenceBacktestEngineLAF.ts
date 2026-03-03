/**
 * ConfluenceBacktestEngineLAF.ts (Lookahead-Free)
 * 
 * Redesigned Confluence backtest engine that eliminates lookahead bias.
 * 
 * Key differences from original:
 * 1. Uses native HTF candles ONLY for warm-up (indicator seeding)
 * 2. Uses LTF candles for backtest period with progressive HTF synthesis
 * 3. Decisions are made only with data available at the decision timestamp
 * 4. Check Interval controls the decision loop (3m/15m/1h)
 * 5. Integrates with SQLite DB for candle caching
 */

import { Logger } from '../utils/Logger';
import { HTFBarBuilder, LTFCandle, HTFBar } from './HTFBarBuilder';
import { IncrementalIndicators, TFIndicatorState } from './IncrementalIndicators';

// Re-export types from original engine for compatibility
export interface ConfluenceCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ConfluenceBacktestConfigLAF {
  symbol: string;
  backtestDays: number;
  warmupDays: number;              // Days of native HTF candles for indicator warm-up (default 60)
  capital: number;
  leverage: number;
  direction: 'long' | 'short' | 'both';
  
  // Strategy-specific
  smoothingLength: number;
  useMacdFilter: boolean;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  
  // TF Combination
  tfCombination?: '1h+4h+1d' | '1h+4h' | '1h+1d' | '4h+1d';
  
  // Risk - SL Options
  slType: 'atr1x' | 'atr2x' | 'atr3x' | 'none';
  hardSlPercent: number;
  
  // Risk - TP Options
  tpType: 'none' | '2x' | '3x' | '4x' | '5x';
  
  // Cost settings
  fees: number;
  slippage: number;
  
  // Reinvestment
  reinvestmentRate?: number;
  
  // Check interval - NOW ACTUALLY USED
  checkInterval: '3m' | '15m' | '1h';
  
  // Debug mode
  debugMode?: boolean;
  
  // Time boundaries (passed from CandleCacheService to prevent mismatch)
  backtestStartTime?: number;
  backtestEndTime?: number;
}

export interface LAFTradeRecord {
  id: number;
  direction: 'long' | 'short';
  entryTime: string;
  entryTimestamp: number;
  entryPrice: number;
  exitTime: string;
  exitTimestamp: number;
  exitPrice: number;
  exitReason: 'HA_REVERSAL' | 'MACD_DECLINE' | 'HARD_SL' | 'TAKE_PROFIT' | 'END_OF_BACKTEST';
  exitTriggerTf: '1h' | '4h' | '1d' | 'SL' | 'TP' | 'EOB';
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  holdingTimeHours: number;
}

// Decision point data for Details table - ALWAYS populated (not just debug mode)
export interface DecisionPoint {
  timestamp: number;
  timeISO: string;
  // Timeframe combination being used (for UI display)
  tfCombination: string;
  use1h: boolean;
  use4h: boolean;
  use1d: boolean;
  // LTF candle data
  ltfOhlcv: { open: number; high: number; low: number; close: number; volume: number };
  // HTF progress (e.g., "2/4" for 2nd 15m candle in 1h bar)
  progress1h: string;
  progress4h: string;
  progress1d: string;
  // HTF OHLC - current forming bar values
  ohlc1h: { open: number; high: number; low: number; close: number } | null;
  ohlc4h: { open: number; high: number; low: number; close: number } | null;
  ohlc1d: { open: number; high: number; low: number; close: number } | null;
  // HA values with color
  ha1h: { open: number; close: number; color: '🟢' | '🔴' | '⚪' } | null;
  ha4h: { open: number; close: number; color: '🟢' | '🔴' | '⚪' } | null;
  ha1d: { open: number; close: number; color: '🟢' | '🔴' | '⚪' } | null;
  // MACD histogram with direction
  macd1h: { value: number; direction: '↗️' | '↘️' | '➡️'; ready: boolean } | null;
  macd4h: { value: number; direction: '↗️' | '↘️' | '➡️'; ready: boolean } | null;
  macd1d: { value: number; direction: '↗️' | '↘️' | '➡️'; ready: boolean } | null;
  // Position state
  position: 'FLAT' | 'LONG' | 'SHORT';
  // SL/TP config and calculated values
  slType: string;
  slValue: number | null;
  tpType: string;
  tpValue: number | null;
  // Decision
  decision: string;
  decisionReason: string;
}

export interface LAFBacktestResult {
  symbol: string;
  backtestDays: number;
  warmupDays: number;
  checkInterval: string;
  backtestStartTime: string;
  backtestEndTime: string;
  capital: number;
  leverage: number;
  direction: string;
  smoothingLength: number;
  useMacdFilter: boolean;
  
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
  slHitRate: number;
  
  // Data
  tradeLog: LAFTradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
  executionTimeMs: number;
  
  // Lookahead-free verification
  ltfCandlesProcessed: number;
  htfBarsBuilt: { tf1h: number; tf4h: number; tf1d: number };
  warmupBarsUsed: { tf1h: number; tf4h: number; tf1d: number };
  
  // Decision points for Details table - ALWAYS populated
  decisionPoints?: DecisionPoint[];
  
  // Debug log (if enabled)
  debugLog?: DebugEntry[];
}

export interface DebugEntry {
  timestamp: number;
  timeISO: string;
  ltfCandle: { open: number; high: number; low: number; close: number };
  forming1h: { startTime: string; percentComplete: number } | null;
  forming4h: { startTime: string; percentComplete: number } | null;
  forming1d: { startTime: string; percentComplete: number } | null;
  lastClosed1h: { time: string; haColor: string } | null;
  lastClosed4h: { time: string; haColor: string } | null;
  lastClosed1d: { time: string; haColor: string } | null;
  decision: string;
  reason: string;
  // Enhanced fields for trade-level tracking
  tradeId?: number;
  positionState: 'flat' | 'long' | 'short';
  htfStatus: {
    tf1h: 'green' | 'red' | 'neutral';
    tf4h: 'green' | 'red' | 'neutral';
    tf1d: 'green' | 'red' | 'neutral';
  };
  // Entry condition breakdown (why entry didn't happen)
  entryConditions?: {
    direction: string;
    longConditionsMet: boolean;
    shortConditionsMet: boolean;
    details: string;
  };
  // Exit details (for EXIT_LONG / EXIT_SHORT)
  exitPrice?: number;
  exitReason?: string;
  // Entry details (for linking)
  entryPrice?: number;
  slPrice?: number;
  tpPrice?: number;
}

// Fast result for multi-option testing
export interface LAFFastResult {
  netRoi: number;
  totalTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgTradePercent: number;
  slHitRate: number;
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
  decisionPoints?: DecisionPoint[];  // For Details table
}

// Time constants
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// ============================================
// DATA INTEGRITY VALIDATION FUNCTIONS
// ============================================

/**
 * Validate timestamp alignment for LTF candles
 * Ensures candles align with the expected check interval
 */
function validateTimestampAlignment(candles: LTFCandle[], checkInterval: '3m' | '15m' | '1h'): void {
  if (candles.length === 0) return;
  
  const checkIntervalMinutes = checkInterval === '3m' ? 3 : checkInterval === '15m' ? 15 : 60;
  
  // Verify first candle aligns with interval
  const firstTimestamp = new Date(candles[0].timestamp);
  const minutes = firstTimestamp.getUTCMinutes();
  const expectedRemainder = minutes % checkIntervalMinutes;
  
  if (expectedRemainder !== 0) {
    throw new Error(`TIMESTAMP ALIGNMENT ERROR: First candle at ${firstTimestamp.toISOString()} does not align with ${checkIntervalMinutes}m interval. Expected remainder 0, got ${expectedRemainder}`);
  }
  
  // Verify all candles follow exact interval spacing (check first 100 to avoid perf hit)
  const checkLimit = Math.min(candles.length, 100);
  for (let i = 1; i < checkLimit; i++) {
    const prevTime = candles[i - 1].timestamp;
    const currTime = candles[i].timestamp;
    const diffMinutes = (currTime - prevTime) / MINUTE_MS;
    
    if (Math.abs(diffMinutes - checkIntervalMinutes) > 0.1) {
      throw new Error(`TIMESTAMP GAP DETECTED: Expected ${checkIntervalMinutes}m interval between candles, found ${diffMinutes.toFixed(1)}m gap at index ${i} (${new Date(prevTime).toISOString()} → ${new Date(currTime).toISOString()})`);
    }
  }
}

/**
 * Detect data gaps and quality issues in candle data
 * Validates completeness and data integrity
 */
function detectDataGaps(candles: LTFCandle[], backtestDays: number, checkInterval: '3m' | '15m' | '1h'): void {
  if (candles.length === 0) {
    throw new Error(`DATA GAP DETECTED: No candles provided for backtest. Cannot proceed.`);
  }
  
  // Calculate expected candle count
  const checkIntervalMinutes = checkInterval === '3m' ? 3 : checkInterval === '15m' ? 15 : 60;
  const candlesPerDay = (24 * 60) / checkIntervalMinutes;
  const expectedCount = Math.floor(candlesPerDay * backtestDays);
  
  // Allow 10% margin for edge cases (weekends for some assets, start/end boundary)
  if (candles.length < expectedCount * 0.90) {
    console.warn(`[DATA VALIDATION] Warning: Expected ~${expectedCount} candles for ${backtestDays} days, received ${candles.length} (${((candles.length / expectedCount) * 100).toFixed(1)}%)`);
  }
  
  // Check for zero volume candles (sample first 500)
  const sampleSize = Math.min(candles.length, 500);
  const zeroVolumeCandles = candles.slice(0, sampleSize).filter(c => c.volume === 0);
  if (zeroVolumeCandles.length > sampleSize * 0.1) { // More than 10% zero volume = issue
    console.warn(`[DATA VALIDATION] Warning: ${zeroVolumeCandles.length}/${sampleSize} sampled candles have zero volume. Data quality may be compromised.`);
  }
  
  // Check for extreme price spikes (indicating bad data) - sample check
  for (let i = 1; i < sampleSize; i++) {
    const prevClose = candles[i - 1].close;
    const currClose = candles[i].close;
    const percentChange = Math.abs(currClose - prevClose) / prevClose * 100;
    
    if (percentChange > 50) { // 50% single candle move = likely bad data
      throw new Error(`DATA ANOMALY DETECTED: Extreme price movement of ${percentChange.toFixed(1)}% at ${new Date(candles[i].timestamp).toISOString()}. Verify data quality.`);
    }
  }
}

/**
 * Validate OHLC data makes mathematical sense
 */
function validateOHLC(open: number, high: number, low: number, close: number, timestamp: number): void {
  if (high < low) {
    throw new Error(`OHLC VALIDATION FAILED at ${new Date(timestamp).toISOString()}: High (${high}) < Low (${low})`);
  }
  
  if (close > high || close < low) {
    throw new Error(`OHLC VALIDATION FAILED at ${new Date(timestamp).toISOString()}: Close (${close}) outside High-Low range [${low}, ${high}]`);
  }
  
  if (open > high || open < low) {
    throw new Error(`OHLC VALIDATION FAILED at ${new Date(timestamp).toISOString()}: Open (${open}) outside High-Low range [${low}, ${high}]`);
  }
}

export class ConfluenceBacktestEngineLAF {
  private logger = Logger.getInstance();
  
  /**
   * Run lookahead-free backtest
   * 
   * @param warmupCandles - Native HTF candles for indicator warm-up
   * @param ltfCandles - LTF candles for backtest period (decision loop)
   * @param config - Backtest configuration
   */
  public runBacktest(
    warmupCandles: { tf1h: ConfluenceCandle[]; tf4h: ConfluenceCandle[]; tf1d: ConfluenceCandle[] },
    ltfCandles: LTFCandle[],
    config: ConfluenceBacktestConfigLAF
  ): LAFBacktestResult {
    const startTime = Date.now();
    
    this.logger.info(`[LAF Backtest] Starting for ${config.symbol}`);
    this.logger.info(`[LAF Backtest] Check Interval: ${config.checkInterval}, Warmup: ${config.warmupDays}d, Backtest: ${config.backtestDays}d`);
    this.logger.info(`[LAF Backtest] Warmup candles - 1h: ${warmupCandles.tf1h.length}, 4h: ${warmupCandles.tf4h.length}, 1d: ${warmupCandles.tf1d.length}`);
    this.logger.info(`[LAF Backtest] LTF candles: ${ltfCandles.length}`);
    
    // DATA INTEGRITY VALIDATION
    validateTimestampAlignment(ltfCandles, config.checkInterval);
    detectDataGaps(ltfCandles, config.backtestDays, config.checkInterval);
    
    // Time boundaries - use passed values or calculate (for backwards compatibility)
    let backtestStartTime: number;
    let backtestEndTime: number;
    
    if (config.backtestStartTime && config.backtestEndTime) {
      backtestStartTime = config.backtestStartTime;
      backtestEndTime = config.backtestEndTime;
    } else {
      // Fallback: Use last completed LTF candle for ALL period lengths
      const now = Date.now();
      const todayMidnightUTC = new Date(now);
      todayMidnightUTC.setUTCHours(0, 0, 0, 0);
      backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * DAY_MS);
      
      const ltfMs = config.checkInterval === '3m' ? 3*60*1000 : config.checkInterval === '15m' ? 15*60*1000 : HOUR_MS;
      backtestEndTime = Math.floor(now / ltfMs) * ltfMs - ltfMs;
    }
    
    // Initialize HTF bar builder with backtestStartTime to init forming bars
    const htfBuilder = new HTFBarBuilder(config.checkInterval);
    
    // Seed with native HTF candles for warm-up (pass backtestStartTime to init forming bars)
    htfBuilder.seedWithNativeHTF(warmupCandles.tf1h, warmupCandles.tf4h, warmupCandles.tf1d, backtestStartTime);
    
    // ========================================
    // DIAGNOSTIC: Golden combo detailed logging (runBacktest path)
    // ========================================
    const isGoldenComboFull = config.symbol === 'XRPUSDT' && config.backtestDays === 3 && 
                              config.checkInterval === '15m' && config.tfCombination === '1h+4h+1d' &&
                              config.smoothingLength === 4 && config.useMacdFilter === false;
    
    if (isGoldenComboFull) {
      console.log(`[DIAG-FULL] ========== GOLDEN COMBO DIAGNOSTICS (runBacktest) ==========`);
      console.log(`[DIAG-FULL] btStart: ${backtestStartTime} (${new Date(backtestStartTime).toISOString()})`);
      console.log(`[DIAG-FULL] btEnd: ${backtestEndTime} (${new Date(backtestEndTime).toISOString()})`);
      console.log(`[DIAG-FULL] LTF candles total: ${ltfCandles.length}`);
      
      if (ltfCandles.length > 0) {
        console.log(`[DIAG-FULL] LTF first: ${ltfCandles[0].timestamp} (${new Date(ltfCandles[0].timestamp).toISOString()})`);
        console.log(`[DIAG-FULL] LTF last: ${ltfCandles[ltfCandles.length-1].timestamp} (${new Date(ltfCandles[ltfCandles.length-1].timestamp).toISOString()})`);
        
        // First 5 timestamps
        const first5 = ltfCandles.slice(0, 5).map(c => new Date(c.timestamp).toISOString());
        console.log(`[DIAG-FULL] LTF first 5: ${first5.join(', ')}`);
        
        // Last 5 timestamps  
        const last5 = ltfCandles.slice(-5).map(c => new Date(c.timestamp).toISOString());
        console.log(`[DIAG-FULL] LTF last 5: ${last5.join(', ')}`);
        
        // Interval integrity check
        const expectedIntervalMs = config.checkInterval === '3m' ? 3*60*1000 : 
                                   config.checkInterval === '15m' ? 15*60*1000 : 60*60*1000;
        let minDelta = Infinity, maxDelta = 0, irregularCount = 0;
        for (let i = 1; i < Math.min(50, ltfCandles.length); i++) {
          const delta = ltfCandles[i].timestamp - ltfCandles[i-1].timestamp;
          if (delta < minDelta) minDelta = delta;
          if (delta > maxDelta) maxDelta = delta;
          if (delta !== expectedIntervalMs) irregularCount++;
        }
        console.log(`[DIAG-FULL] Interval check (first 50): expectedMs=${expectedIntervalMs}, minDelta=${minDelta}, maxDelta=${maxDelta}, irregularCount=${irregularCount}`);
        
        // Check for duplicates
        const timestamps = ltfCandles.map(c => c.timestamp);
        const uniqueTs = new Set(timestamps);
        console.log(`[DIAG-FULL] Duplicates: total=${timestamps.length}, unique=${uniqueTs.size}, duplicates=${timestamps.length - uniqueTs.size}`);
        
        // Check sorting
        let isSorted = true;
        for (let i = 1; i < ltfCandles.length; i++) {
          if (ltfCandles[i].timestamp < ltfCandles[i-1].timestamp) {
            isSorted = false;
            break;
          }
        }
        console.log(`[DIAG-FULL] Sorted ascending: ${isSorted}`);
      }
      
      // Warmup stats
      console.log(`[DIAG-FULL] Warmup 1h: ${warmupCandles.tf1h.length} candles`);
      console.log(`[DIAG-FULL] Warmup 4h: ${warmupCandles.tf4h.length} candles`);
      console.log(`[DIAG-FULL] Warmup 1d: ${warmupCandles.tf1d.length} candles`);
      
      if (warmupCandles.tf1h.length > 0) {
        console.log(`[DIAG-FULL] Warmup 1h last: ${new Date(warmupCandles.tf1h[warmupCandles.tf1h.length-1].timestamp).toISOString()}`);
      }
      if (warmupCandles.tf4h.length > 0) {
        console.log(`[DIAG-FULL] Warmup 4h last: ${new Date(warmupCandles.tf4h[warmupCandles.tf4h.length-1].timestamp).toISOString()}`);
      }
      if (warmupCandles.tf1d.length > 0) {
        console.log(`[DIAG-FULL] Warmup 1d last: ${new Date(warmupCandles.tf1d[warmupCandles.tf1d.length-1].timestamp).toISOString()}`);
      }
      
      // HTF closed bars after seeding
      const seeded1h = htfBuilder.getClosedBars('1h').length;
      const seeded4h = htfBuilder.getClosedBars('4h').length;
      const seeded1d = htfBuilder.getClosedBars('1d').length;
      console.log(`[DIAG-FULL] Seeded closed bars: 1h=${seeded1h}, 4h=${seeded4h}, 1d=${seeded1d}`);
    }
    
    // Initialize incremental indicators
    const indicators = new IncrementalIndicators(
      config.smoothingLength,
      config.macdFast,
      config.macdSlow,
      config.macdSignal
    );
    
    // Seed indicators with warm-up bars
    const warmup1hBars = htfBuilder.getClosedBars('1h');
    const warmup4hBars = htfBuilder.getClosedBars('4h');
    const warmup1dBars = htfBuilder.getClosedBars('1d');
    
    indicators.seedWithClosedBars('1h', warmup1hBars);
    indicators.seedWithClosedBars('4h', warmup4hBars);
    indicators.seedWithClosedBars('1d', warmup1dBars);
    
    this.logger.info(`[LAF Backtest] Indicators seeded - 1h: ${warmup1hBars.length}, 4h: ${warmup4hBars.length}, 1d: ${warmup1dBars.length}`);
    
    // Debug: Check indicator readiness after seeding
    const indicatorDebug = indicators.getDebugInfo();
    this.logger.info(`[LAF Backtest] Indicator status after seeding:`);
    this.logger.info(`  1h: ${indicatorDebug.tf1h.barsProcessed} bars, HA=${indicatorDebug.tf1h.haReady}, MACD=${indicatorDebug.tf1h.macdReady}`);
    this.logger.info(`  4h: ${indicatorDebug.tf4h.barsProcessed} bars, HA=${indicatorDebug.tf4h.haReady}, MACD=${indicatorDebug.tf4h.macdReady}`);
    this.logger.info(`  1d: ${indicatorDebug.tf1d.barsProcessed} bars, HA=${indicatorDebug.tf1d.haReady}, MACD=${indicatorDebug.tf1d.macdReady}`);
    
    // Determine which TFs to use
    const tfCombo = config.tfCombination || '1h+4h+1d';
    const use1h = tfCombo.includes('1h');
    const use4h = tfCombo.includes('4h');
    const use1d = tfCombo.includes('1d');
    
    // Initialize trading state
    let position: 'flat' | 'long' | 'short' = 'flat';
    let entryPrice = 0;
    let entryTimestamp = 0;
    let slPrice = 0;
    let tpPrice = 0;
    
    let equity = config.capital;
    const initialCapital = config.capital;
    const tradeLog: LAFTradeRecord[] = [];
    const equityCurve: { timestamp: number; equity: number }[] = [];
    const debugLog: DebugEntry[] = [];
    const decisionPoints: DecisionPoint[] = [];  // ALWAYS populated for Details table
    let tradeId = 0;
    let entryChecksCount = 0;  // DIAGNOSTIC counter
    
    // DIAGNOSTIC: HA alignment tracking
    let haStats = { 
      total: 0, 
      g1h: 0, g4h: 0, g1d: 0, 
      r1h: 0, r4h: 0, r1d: 0,
      allGreen: 0, allRed: 0 
    };
    
    const feesPct = config.fees / 100;
    const slippagePct = config.slippage / 100;
    const totalCostPct = (feesPct + slippagePct) * 2;
    
    let peakEquity = equity;
    let maxDrawdown = 0;
    
    // Track ATR for dynamic SL (using 1h closed bars)
    let currentAtr = 0;
    
    // Reinvestment rate
    const reinvestRate = (config.reinvestmentRate || 0) / 100;
    
    // Record trade helper
    const recordTrade = (
      dir: 'long' | 'short',
      entryTs: number,
      entryPx: number,
      exitTs: number,
      exitPx: number,
      reason: LAFTradeRecord['exitReason'],
      triggerTf: LAFTradeRecord['exitTriggerTf']
    ) => {
      const grossPnlPct = dir === 'long'
        ? ((exitPx - entryPx) / entryPx) * 100 * config.leverage
        : ((entryPx - exitPx) / entryPx) * 100 * config.leverage;
      
      const netPnlPct = grossPnlPct - (totalCostPct * 100);
      const positionBase = initialCapital + (equity - initialCapital) * reinvestRate;
      const pnlAmount = (netPnlPct / 100) * positionBase;
      
      equity += pnlAmount;
      
      if (equity > peakEquity) peakEquity = equity;
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDrawdown) maxDrawdown = dd;
      
      tradeId++;
      tradeLog.push({
        id: tradeId,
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
    
    // Calculate SL distance based on type
    const getSlDistance = (price: number): number => {
      switch (config.slType) {
        case 'atr1x': return currentAtr || price * 0.02;
        case 'atr2x': return (currentAtr || price * 0.02) * 2;
        case 'atr3x': return (currentAtr || price * 0.02) * 3;
        case 'none': return price * 100;
        default: return currentAtr || price * 0.02;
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
    
    // Entry/Exit check helpers
    const checkLongEntry = (s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState): boolean => {
      const is1hGreen = !use1h || (s1h.smoothedHA?.isGreen === true);
      const is4hGreen = !use4h || (s4h.smoothedHA?.isGreen === true);
      const is1dGreen = !use1d || (s1d.smoothedHA?.isGreen === true);
      
      let macdOk = true;
      if (config.useMacdFilter) {
        const macd1hOk = !use1h || (s1h.macd?.isHistRising === true);
        const macd4hOk = !use4h || (s4h.macd?.isHistRising === true);
        const macd1dOk = !use1d || (s1d.macd?.isHistRising === true);
        macdOk = macd1hOk && macd4hOk && macd1dOk;
      }
      
      const canEnter = is1hGreen && is4hGreen && is1dGreen && macdOk;
      
      // Debug logging
      if (config.debugMode) {
        console.log(`[LAF] Evaluating LONG entry: 1h=${is1hGreen}, 4h=${is4hGreen}, 1d=${is1dGreen}, MACD_OK=${macdOk} => ${canEnter ? 'YES' : 'NO'}`);
      }
      
      return canEnter;
    };
    
    const checkShortEntry = (s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState): boolean => {
      const is1hRed = !use1h || (s1h.smoothedHA?.isRed === true);
      const is4hRed = !use4h || (s4h.smoothedHA?.isRed === true);
      const is1dRed = !use1d || (s1d.smoothedHA?.isRed === true);
      
      let macdOk = true;
      if (config.useMacdFilter) {
        const macd1hOk = !use1h || (s1h.macd?.isHistDeclining === true);
        const macd4hOk = !use4h || (s4h.macd?.isHistDeclining === true);
        const macd1dOk = !use1d || (s1d.macd?.isHistDeclining === true);
        macdOk = macd1hOk && macd4hOk && macd1dOk;
      }
      
      const canEnter = is1hRed && is4hRed && is1dRed && macdOk;
      
      // Debug logging
      if (config.debugMode) {
        console.log(`[LAF] Evaluating SHORT entry: 1h=${is1hRed}, 4h=${is4hRed}, 1d=${is1dRed}, MACD_OK=${macdOk} => ${canEnter ? 'YES' : 'NO'}`);
      }
      
      return canEnter;
    };
    
    // Exit on LOWEST active timeframe reversal (respects tfCombination)
    const checkLongExit = (s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState): { exit: boolean; tf: '1h' | '4h' | '1d'; reason: 'HA_REVERSAL' | 'MACD_DECLINE' } | null => {
      // Check lowest active TF first (1h > 4h > 1d priority)
      if (use1h && s1h.smoothedHA?.isRed) return { exit: true, tf: '1h', reason: 'HA_REVERSAL' };
      if (use4h && !use1h && s4h.smoothedHA?.isRed) return { exit: true, tf: '4h', reason: 'HA_REVERSAL' };
      if (use1d && !use1h && !use4h && s1d.smoothedHA?.isRed) return { exit: true, tf: '1d', reason: 'HA_REVERSAL' };
      // MACD exit on lowest active TF
      if (config.useMacdFilter) {
        if (use1h && s1h.macd?.isHistDeclining) return { exit: true, tf: '1h', reason: 'MACD_DECLINE' };
        if (use4h && !use1h && s4h.macd?.isHistDeclining) return { exit: true, tf: '4h', reason: 'MACD_DECLINE' };
        if (use1d && !use1h && !use4h && s1d.macd?.isHistDeclining) return { exit: true, tf: '1d', reason: 'MACD_DECLINE' };
      }
      return null;
    };
    
    // Exit on LOWEST active timeframe reversal (respects tfCombination)
    const checkShortExit = (s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState): { exit: boolean; tf: '1h' | '4h' | '1d'; reason: 'HA_REVERSAL' | 'MACD_DECLINE' } | null => {
      // Check lowest active TF first (1h > 4h > 1d priority)
      if (use1h && s1h.smoothedHA?.isGreen) return { exit: true, tf: '1h', reason: 'HA_REVERSAL' };
      if (use4h && !use1h && s4h.smoothedHA?.isGreen) return { exit: true, tf: '4h', reason: 'HA_REVERSAL' };
      if (use1d && !use1h && !use4h && s1d.smoothedHA?.isGreen) return { exit: true, tf: '1d', reason: 'HA_REVERSAL' };
      // MACD exit on lowest active TF
      if (config.useMacdFilter) {
        if (use1h && s1h.macd?.isHistRising) return { exit: true, tf: '1h', reason: 'MACD_DECLINE' };
        if (use4h && !use1h && s4h.macd?.isHistRising) return { exit: true, tf: '4h', reason: 'MACD_DECLINE' };
        if (use1d && !use1h && !use4h && s1d.macd?.isHistRising) return { exit: true, tf: '1d', reason: 'MACD_DECLINE' };
      }
      return null;
    };
    
    // ========================================
    // MAIN DECISION LOOP - Iterate on LTF candles
    // ========================================
    let ltfProcessed = 0;
    
    for (const ltfCandle of ltfCandles) {
      const currentTime = ltfCandle.timestamp;
      const price = ltfCandle.close;
      
      // Skip if before backtest start
      if (currentTime < backtestStartTime) continue;
      
      // Skip if after backtest end
      if (currentTime > backtestEndTime) break;
      
      ltfProcessed++;
      
      // Step 1: Update HTF bar builder with this LTF candle
      const barsClosed = htfBuilder.addLTFCandle(ltfCandle);
      
      // Step 2: If any HTF bar closed, update indicators
      // ATR calculated from lowest active timeframe for appropriate SL sizing
      if (barsClosed.closed1h) {
        const lastClosed1h = htfBuilder.getState('1h').lastClosed;
        if (lastClosed1h) {
          indicators.onBarClose('1h', lastClosed1h);
          if (use1h) currentAtr = this.calculateCurrentATR(htfBuilder.getClosedBars('1h'), 14);
        }
      }
      if (barsClosed.closed4h) {
        const lastClosed4h = htfBuilder.getState('4h').lastClosed;
        if (lastClosed4h) {
          indicators.onBarClose('4h', lastClosed4h);
          if (use4h && !use1h) currentAtr = this.calculateCurrentATR(htfBuilder.getClosedBars('4h'), 14);
        }
      }
      if (barsClosed.closed1d) {
        const lastClosed1d = htfBuilder.getState('1d').lastClosed;
        if (lastClosed1d) {
          indicators.onBarClose('1d', lastClosed1d);
          if (use1d && !use1h && !use4h) currentAtr = this.calculateCurrentATR(htfBuilder.getClosedBars('1d'), 14);
        }
      }
      
      // Step 3: Get current indicator states WITH forming bar data for intra-candle updates
      // This matches live trading behavior where MACD/HA update as price moves within a candle
      const forming1h = htfBuilder.getState('1h').forming;
      const forming4h = htfBuilder.getState('4h').forming;
      const forming1d = htfBuilder.getState('1d').forming;
      
      const state1h = indicators.getIndicatorsWithFormingBar('1h', forming1h);
      const state4h = indicators.getIndicatorsWithFormingBar('4h', forming4h);
      const state1d = indicators.getIndicatorsWithFormingBar('1d', forming1d);
      
      // Skip if indicators not ready for the TFs we're using
      // Only require MACD readiness if useMacdFilter is enabled
      const requireMacd = config.useMacdFilter;
      const indicatorsReady = (
        (!use1h || indicators.isReady('1h', requireMacd)) &&
        (!use4h || indicators.isReady('4h', requireMacd)) &&
        (!use1d || indicators.isReady('1d', requireMacd))
      );
      
      if (!indicatorsReady) {
        equityCurve.push({ timestamp: currentTime, equity });
        continue;
      }
      
      // Helper to get HTF status
      const getHtfStatus = () => ({
        tf1h: state1h.smoothedHA?.isGreen ? 'green' as const : state1h.smoothedHA?.isRed ? 'red' as const : 'neutral' as const,
        tf4h: state4h.smoothedHA?.isGreen ? 'green' as const : state4h.smoothedHA?.isRed ? 'red' as const : 'neutral' as const,
        tf1d: state1d.smoothedHA?.isGreen ? 'green' as const : state1d.smoothedHA?.isRed ? 'red' as const : 'neutral' as const
      });
      
      // Debug logging - create entry for this decision point
      let currentDebugEntry: DebugEntry | null = null;
      if (config.debugMode && debugLog.length < 500) {
        const htfDebug = htfBuilder.getDebugInfo();
        currentDebugEntry = {
          timestamp: currentTime,
          timeISO: new Date(currentTime).toISOString(),
          ltfCandle: { open: ltfCandle.open, high: ltfCandle.high, low: ltfCandle.low, close: ltfCandle.close },
          forming1h: htfDebug.forming1h ? { startTime: new Date(htfDebug.forming1h.startTimestamp).toISOString(), percentComplete: htfDebug.forming1h.percentComplete } : null,
          forming4h: htfDebug.forming4h ? { startTime: new Date(htfDebug.forming4h.startTimestamp).toISOString(), percentComplete: htfDebug.forming4h.percentComplete } : null,
          forming1d: htfDebug.forming1d ? { startTime: new Date(htfDebug.forming1d.startTimestamp).toISOString(), percentComplete: htfDebug.forming1d.percentComplete } : null,
          lastClosed1h: htfDebug.lastClosed1h ? { time: new Date(htfDebug.lastClosed1h.timestamp).toISOString(), haColor: state1h.smoothedHA?.isGreen ? 'green' : state1h.smoothedHA?.isRed ? 'red' : 'neutral' } : null,
          lastClosed4h: htfDebug.lastClosed4h ? { time: new Date(htfDebug.lastClosed4h.timestamp).toISOString(), haColor: state4h.smoothedHA?.isGreen ? 'green' : state4h.smoothedHA?.isRed ? 'red' : 'neutral' } : null,
          lastClosed1d: htfDebug.lastClosed1d ? { time: new Date(htfDebug.lastClosed1d.timestamp).toISOString(), haColor: state1d.smoothedHA?.isGreen ? 'green' : state1d.smoothedHA?.isRed ? 'red' : 'neutral' } : null,
          decision: 'HOLD',
          reason: '',
          positionState: position,
          htfStatus: getHtfStatus(),
          tradeId: position !== 'flat' ? tradeLog.length + 1 : undefined,
          entryPrice: position !== 'flat' ? entryPrice : undefined,
          slPrice: position !== 'flat' ? slPrice : undefined,
          tpPrice: position !== 'flat' && tpPrice !== Infinity ? tpPrice : undefined
        };
        debugLog.push(currentDebugEntry);
      }
      
      // ========================================
      // DECISION POINT DATA - Always populated for Details table
      // ========================================
      const htfDebugForDP = htfBuilder.getDebugInfo();
      const ltfIntervalMinutes = config.checkInterval === '3m' ? 3 : config.checkInterval === '15m' ? 15 : 60;
      const candlesPer1h = 60 / ltfIntervalMinutes;
      const candlesPer4h = 240 / ltfIntervalMinutes;
      const candlesPer1d = 1440 / ltfIntervalMinutes;
      
      // Helper to get HA color
      const getHaColor = (isGreen?: boolean, isRed?: boolean): '🟢' | '🔴' | '⚪' => {
        if (isGreen) return '🟢';
        if (isRed) return '🔴';
        return '⚪';
      };
      
      // Helper to get MACD direction
      const getMacdDirection = (isRising?: boolean, isDeclining?: boolean): '↗️' | '↘️' | '➡️' => {
        if (isRising) return '↗️';
        if (isDeclining) return '↘️';
        return '➡️';
      };
      
      // Build decision point - will be updated with decision after checks
      const currentDecisionPoint: DecisionPoint = {
        timestamp: currentTime,
        timeISO: new Date(currentTime).toISOString(),
        tfCombination: tfCombo,
        use1h,
        use4h,
        use1d,
        ltfOhlcv: { 
          open: ltfCandle.open, 
          high: ltfCandle.high, 
          low: ltfCandle.low, 
          close: ltfCandle.close, 
          volume: ltfCandle.volume 
        },
        // Progress within HTF bars
        progress1h: htfDebugForDP.forming1h ? `${htfDebugForDP.forming1h.ltfCandleCount}/${candlesPer1h}` : `0/${candlesPer1h}`,
        progress4h: htfDebugForDP.forming4h ? `${htfDebugForDP.forming4h.ltfCandleCount}/${candlesPer4h}` : `0/${candlesPer4h}`,
        progress1d: htfDebugForDP.forming1d ? `${htfDebugForDP.forming1d.ltfCandleCount}/${candlesPer1d}` : `0/${candlesPer1d}`,
        // HTF OHLC from forming bars
        ohlc1h: htfDebugForDP.forming1h ? { 
          open: htfDebugForDP.forming1h.open, 
          high: htfDebugForDP.forming1h.high, 
          low: htfDebugForDP.forming1h.low, 
          close: htfDebugForDP.forming1h.close 
        } : null,
        ohlc4h: htfDebugForDP.forming4h ? { 
          open: htfDebugForDP.forming4h.open, 
          high: htfDebugForDP.forming4h.high, 
          low: htfDebugForDP.forming4h.low, 
          close: htfDebugForDP.forming4h.close 
        } : null,
        ohlc1d: htfDebugForDP.forming1d ? { 
          open: htfDebugForDP.forming1d.open, 
          high: htfDebugForDP.forming1d.high, 
          low: htfDebugForDP.forming1d.low, 
          close: htfDebugForDP.forming1d.close 
        } : null,
        // HA values with colors (from last closed bars)
        ha1h: state1h.smoothedHA ? { 
          open: state1h.smoothedHA.haOpen, 
          close: state1h.smoothedHA.haClose, 
          color: getHaColor(state1h.smoothedHA.isGreen, state1h.smoothedHA.isRed) 
        } : null,
        ha4h: state4h.smoothedHA ? { 
          open: state4h.smoothedHA.haOpen, 
          close: state4h.smoothedHA.haClose, 
          color: getHaColor(state4h.smoothedHA.isGreen, state4h.smoothedHA.isRed) 
        } : null,
        ha1d: state1d.smoothedHA ? { 
          open: state1d.smoothedHA.haOpen, 
          close: state1d.smoothedHA.haClose, 
          color: getHaColor(state1d.smoothedHA.isGreen, state1d.smoothedHA.isRed) 
        } : null,
        // MACD histogram with direction
        macd1h: state1h.macd ? { 
          value: state1h.macd.histogram, 
          direction: getMacdDirection(state1h.macd.isHistRising, state1h.macd.isHistDeclining),
          ready: indicators.isReady('1h', true)
        } : null,
        macd4h: state4h.macd ? { 
          value: state4h.macd.histogram, 
          direction: getMacdDirection(state4h.macd.isHistRising, state4h.macd.isHistDeclining),
          ready: indicators.isReady('4h', true)
        } : null,
        macd1d: state1d.macd ? { 
          value: state1d.macd.histogram, 
          direction: getMacdDirection(state1d.macd.isHistRising, state1d.macd.isHistDeclining),
          ready: indicators.isReady('1d', true)
        } : null,
        // Position state
        position: position === 'flat' ? 'FLAT' : position === 'long' ? 'LONG' : 'SHORT',
        // SL/TP config values
        slType: config.slType === 'atr1x' ? '1xATR' : 
                config.slType === 'atr2x' ? '2xATR' : 
                config.slType === 'atr3x' ? '3xATR' : 'none',
        slValue: position !== 'flat' ? slPrice : null,
        tpType: config.tpType === 'none' ? 'none' : `${config.tpType.replace('x', '')}xSL`,
        tpValue: position !== 'flat' && tpPrice !== Infinity ? tpPrice : null,
        // Decision - will be updated below
        decision: 'HOLD',
        decisionReason: ''
      };
      
      // Step 4: Check SL/TP hits using candle LOW/HIGH (not just close)
      // This accurately simulates intrabar stop triggers during fast moves
      const candleLow = ltfCandle.low;
      const candleHigh = ltfCandle.high;
      
      if (position === 'long') {
        // LONG SL: triggers if candle LOW touches or breaches slPrice
        // LONG TP: triggers if candle HIGH touches or breaches tpPrice
        // If both SL and TP hit in same candle, SL takes priority (pessimistic)
        if (config.slType !== 'none' && candleLow <= slPrice) {
          recordTrade('long', entryTimestamp, entryPrice, currentTime, slPrice, 'HARD_SL', 'SL');
          if (currentDebugEntry) {
            currentDebugEntry.decision = 'EXIT_LONG';
            currentDebugEntry.reason = `SL Hit at ${slPrice.toFixed(8)} (candle low: ${candleLow.toFixed(8)})`;
            currentDebugEntry.exitPrice = slPrice;
            currentDebugEntry.exitReason = 'HARD_SL';
            currentDebugEntry.tradeId = tradeLog.length;
          }
          position = 'flat';
        } else if (config.tpType !== 'none' && tpPrice !== Infinity && candleHigh >= tpPrice) {
          recordTrade('long', entryTimestamp, entryPrice, currentTime, tpPrice, 'TAKE_PROFIT', 'TP');
          if (currentDebugEntry) {
            currentDebugEntry.decision = 'EXIT_LONG';
            currentDebugEntry.reason = `TP Hit at ${tpPrice.toFixed(8)} (candle high: ${candleHigh.toFixed(8)})`;
            currentDebugEntry.exitPrice = tpPrice;
            currentDebugEntry.exitReason = 'TAKE_PROFIT';
            currentDebugEntry.tradeId = tradeLog.length;
          }
          position = 'flat';
        } else {
          const exitCheck = checkLongExit(state1h, state4h, state1d);
          if (exitCheck) {
            recordTrade('long', entryTimestamp, entryPrice, currentTime, price, exitCheck.reason, exitCheck.tf);
            if (currentDebugEntry) {
              currentDebugEntry.decision = 'EXIT_LONG';
              currentDebugEntry.reason = `${exitCheck.tf} ${exitCheck.reason === 'HA_REVERSAL' ? 'candle turned RED' : 'MACD histogram declined'}`;
              currentDebugEntry.exitPrice = price;
              currentDebugEntry.exitReason = exitCheck.reason;
              currentDebugEntry.tradeId = tradeLog.length;
            }
            position = 'flat';
          }
        }
      } else if (position === 'short') {
        // SHORT SL: triggers if candle HIGH touches or breaches slPrice
        // SHORT TP: triggers if candle LOW touches or breaches tpPrice
        // If both SL and TP hit in same candle, SL takes priority (pessimistic)
        if (config.slType !== 'none' && candleHigh >= slPrice) {
          recordTrade('short', entryTimestamp, entryPrice, currentTime, slPrice, 'HARD_SL', 'SL');
          if (currentDebugEntry) {
            currentDebugEntry.decision = 'EXIT_SHORT';
            currentDebugEntry.reason = `SL Hit at ${slPrice.toFixed(8)} (candle high: ${candleHigh.toFixed(8)})`;
            currentDebugEntry.exitPrice = slPrice;
            currentDebugEntry.exitReason = 'HARD_SL';
            currentDebugEntry.tradeId = tradeLog.length;
          }
          position = 'flat';
        } else if (config.tpType !== 'none' && tpPrice !== Infinity && candleLow <= tpPrice) {
          recordTrade('short', entryTimestamp, entryPrice, currentTime, tpPrice, 'TAKE_PROFIT', 'TP');
          if (currentDebugEntry) {
            currentDebugEntry.decision = 'EXIT_SHORT';
            currentDebugEntry.reason = `TP Hit at ${tpPrice.toFixed(8)} (candle low: ${candleLow.toFixed(8)})`;
            currentDebugEntry.exitPrice = tpPrice;
            currentDebugEntry.exitReason = 'TAKE_PROFIT';
            currentDebugEntry.tradeId = tradeLog.length;
          }
          position = 'flat';
        } else {
          const exitCheck = checkShortExit(state1h, state4h, state1d);
          if (exitCheck) {
            recordTrade('short', entryTimestamp, entryPrice, currentTime, price, exitCheck.reason, exitCheck.tf);
            if (currentDebugEntry) {
              currentDebugEntry.decision = 'EXIT_SHORT';
              currentDebugEntry.reason = `${exitCheck.tf} ${exitCheck.reason === 'HA_REVERSAL' ? 'candle turned GREEN' : 'MACD histogram rising'}`;
              currentDebugEntry.exitPrice = price;
              currentDebugEntry.exitReason = exitCheck.reason;
              currentDebugEntry.tradeId = tradeLog.length;
            }
            position = 'flat';
          }
        }
      }
      
      // Step 5: Check entries
      if (position === 'flat') {
        entryChecksCount++;
        
        // Calculate entry conditions for debug
        const is1hGreen = !use1h || (state1h.smoothedHA?.isGreen === true);
        const is4hGreen = !use4h || (state4h.smoothedHA?.isGreen === true);
        const is1dGreen = !use1d || (state1d.smoothedHA?.isGreen === true);
        const is1hRed = !use1h || (state1h.smoothedHA?.isRed === true);
        const is4hRed = !use4h || (state4h.smoothedHA?.isRed === true);
        const is1dRed = !use1d || (state1d.smoothedHA?.isRed === true);
        
        // DIAGNOSTIC: Track HA alignment stats
        haStats.total++;
        if (is1hGreen) haStats.g1h++;
        if (is4hGreen) haStats.g4h++;
        if (is1dGreen) haStats.g1d++;
        if (is1hRed) haStats.r1h++;
        if (is4hRed) haStats.r4h++;
        if (is1dRed) haStats.r1d++;
        if (is1hGreen && is4hGreen && is1dGreen) haStats.allGreen++;
        if (is1hRed && is4hRed && is1dRed) haStats.allRed++;
        
        let macdLongOk = true, macdShortOk = true;
        if (config.useMacdFilter) {
          macdLongOk = (!use1h || state1h.macd?.isHistRising === true) && 
                       (!use4h || state4h.macd?.isHistRising === true) && 
                       (!use1d || state1d.macd?.isHistRising === true);
          macdShortOk = (!use1h || state1h.macd?.isHistDeclining === true) && 
                        (!use4h || state4h.macd?.isHistDeclining === true) && 
                        (!use1d || state1d.macd?.isHistDeclining === true);
        }
        
        const longConditionsMet = is1hGreen && is4hGreen && is1dGreen && macdLongOk;
        const shortConditionsMet = is1hRed && is4hRed && is1dRed && macdShortOk;
        
        // Build detailed breakdown
        const detailParts: string[] = [];
        if (config.direction === 'long' || config.direction === 'both') {
          if (!longConditionsMet) {
            const blockers: string[] = [];
            if (!is1hGreen) blockers.push('1h not GREEN');
            if (!is4hGreen) blockers.push('4h not GREEN');
            if (!is1dGreen) blockers.push('1d not GREEN');
            if (config.useMacdFilter && !macdLongOk) blockers.push('MACD not rising');
            detailParts.push(`LONG blocked: ${blockers.join(', ')}`);
          }
        }
        if (config.direction === 'short' || config.direction === 'both') {
          if (!shortConditionsMet) {
            const blockers: string[] = [];
            if (!is1hRed) blockers.push('1h not RED');
            if (!is4hRed) blockers.push('4h not RED');
            if (!is1dRed) blockers.push('1d not RED');
            if (config.useMacdFilter && !macdShortOk) blockers.push('MACD not declining');
            detailParts.push(`SHORT blocked: ${blockers.join(', ')}`);
          }
        }
        
        // Add entry conditions to debug entry
        if (currentDebugEntry && position === 'flat') {
          currentDebugEntry.entryConditions = {
            direction: config.direction,
            longConditionsMet,
            shortConditionsMet,
            details: detailParts.join(' | ') || 'Conditions met but direction not allowed'
          };
          if (!longConditionsMet && !shortConditionsMet) {
            currentDebugEntry.reason = detailParts[0] || 'No entry conditions met';
          }
        }
        
        if ((config.direction === 'long' || config.direction === 'both') && checkLongEntry(state1h, state4h, state1d)) {
          position = 'long';
          entryPrice = price;
          entryTimestamp = currentTime;
          const slDist = getSlDistance(price);
          slPrice = price - slDist;
          tpPrice = price + getTpDistance(slDist);
          
          if (currentDebugEntry) {
            currentDebugEntry.decision = 'ENTRY_LONG';
            currentDebugEntry.reason = `All TFs GREEN${config.useMacdFilter ? ' + MACD Rising' : ''}`;
            currentDebugEntry.tradeId = tradeLog.length + 1;
            currentDebugEntry.entryPrice = price;
            currentDebugEntry.slPrice = slPrice;
            currentDebugEntry.tpPrice = tpPrice !== Infinity ? tpPrice : undefined;
            currentDebugEntry.positionState = 'long';
          }
        } else if ((config.direction === 'short' || config.direction === 'both') && checkShortEntry(state1h, state4h, state1d)) {
          position = 'short';
          entryPrice = price;
          entryTimestamp = currentTime;
          const slDist = getSlDistance(price);
          slPrice = price + slDist;
          tpPrice = price - getTpDistance(slDist);
          
          if (currentDebugEntry) {
            currentDebugEntry.decision = 'ENTRY_SHORT';
            currentDebugEntry.reason = `All TFs RED${config.useMacdFilter ? ' + MACD Declining' : ''}`;
            currentDebugEntry.tradeId = tradeLog.length + 1;
            currentDebugEntry.entryPrice = price;
            currentDebugEntry.slPrice = slPrice;
            currentDebugEntry.tpPrice = tpPrice !== Infinity ? tpPrice : undefined;
            currentDebugEntry.positionState = 'short';
          }
        }
      }
      
      // Update decision point based on what happened this iteration
      // CRITICAL FIX: Always compute decision, not just in debug mode
      
      // Check if an exit happened this candle (last trade's exit time matches current time)
      const lastTrade = tradeLog[tradeLog.length - 1];
      const exitHappenedNow = lastTrade && lastTrade.exitTimestamp === currentTime;
      
      // Check if an entry happened this candle (entry timestamp matches current time)
      const entryHappenedNow = position !== 'flat' && entryTimestamp === currentTime;
      
      if (exitHappenedNow && entryHappenedNow) {
        // BOTH exit and re-entry happened on the same candle (e.g., TP hit then immediate re-entry)
        const exitDir = lastTrade.direction === 'long' ? 'LONG' : 'SHORT';
        const entryDir = position === 'long' ? 'LONG' : 'SHORT';
        currentDecisionPoint.decision = `EXIT ${exitDir} + ENTER ${entryDir}`;
        currentDecisionPoint.decisionReason = `${lastTrade.exitReason} then re-entered (All TFs ${position === 'long' ? 'GREEN' : 'RED'})`;
      } else if (exitHappenedNow) {
        // EXIT only - show the exit that just happened
        currentDecisionPoint.decision = lastTrade.direction === 'long' ? 'EXIT LONG' : 'EXIT SHORT';
        currentDecisionPoint.decisionReason = `${lastTrade.exitTriggerTf} ${lastTrade.exitReason === 'HA_REVERSAL' ? 'HA reversal' : lastTrade.exitReason}`;
      } else if (entryHappenedNow) {
        // ENTRY happened this candle
        currentDecisionPoint.decision = position === 'long' ? 'ENTER LONG' : 'ENTER SHORT';
        currentDecisionPoint.decisionReason = `All TFs ${position === 'long' ? 'GREEN' : 'RED'}${config.useMacdFilter ? ' + MACD confirmed' : ''}`;
      } else if (position !== 'flat') {
        // In a position but no entry/exit this candle = HOLD
        currentDecisionPoint.decision = 'HOLD';
        currentDecisionPoint.decisionReason = `${position.toUpperCase()} position active`;
      } else {
        // FLAT - check why no entry
        const is1hGreen = !use1h || (state1h.smoothedHA?.isGreen === true);
        const is4hGreen = !use4h || (state4h.smoothedHA?.isGreen === true);
        const is1dGreen = !use1d || (state1d.smoothedHA?.isGreen === true);
        const is1hRed = !use1h || (state1h.smoothedHA?.isRed === true);
        const is4hRed = !use4h || (state4h.smoothedHA?.isRed === true);
        const is1dRed = !use1d || (state1d.smoothedHA?.isRed === true);
        const allGreen = is1hGreen && is4hGreen && is1dGreen;
        const allRed = is1hRed && is4hRed && is1dRed;
        
        currentDecisionPoint.decision = 'FLAT';
        if (!allGreen && !allRed) {
          const blockers: string[] = [];
          if (use1h && !is1hGreen && !is1hRed) blockers.push('1h neutral');
          if (use4h && !is4hGreen && !is4hRed) blockers.push('4h neutral');
          if (use1d && !is1dGreen && !is1dRed) blockers.push('1d neutral');
          if (blockers.length === 0) blockers.push('TFs misaligned');
          currentDecisionPoint.decisionReason = blockers.join(', ');
        } else if (allGreen && config.direction === 'short') {
          currentDecisionPoint.decisionReason = 'All GREEN but short-only mode';
        } else if (allRed && config.direction === 'long') {
          currentDecisionPoint.decisionReason = 'All RED but long-only mode';
        } else {
          currentDecisionPoint.decisionReason = 'Waiting for confluence';
        }
      }
      
      // Also update debug entry if it exists
      if (currentDebugEntry) {
        currentDebugEntry.decision = currentDecisionPoint.decision;
        currentDebugEntry.reason = currentDecisionPoint.decisionReason;
      }
      
      // Update position and SL/TP values after any changes
      currentDecisionPoint.position = position === 'flat' ? 'FLAT' : position === 'long' ? 'LONG' : 'SHORT';
      if (position !== 'flat') {
        currentDecisionPoint.slValue = slPrice;
        currentDecisionPoint.tpValue = tpPrice !== Infinity ? tpPrice : null;
      }
      
      // Push decision point to array (limit to prevent memory issues)
      if (decisionPoints.length < 5000) {
        decisionPoints.push(currentDecisionPoint);
      }
      
      equityCurve.push({ timestamp: currentTime, equity });
    }
    
    // Close any open position at end
    if (position !== 'flat' && ltfCandles.length > 0) {
      const lastCandle = ltfCandles[ltfCandles.length - 1];
      recordTrade(position, entryTimestamp, entryPrice, lastCandle.timestamp, lastCandle.close, 'END_OF_BACKTEST', 'EOB');
    }
    
    // Calculate final metrics
    const wins = tradeLog.filter(t => t.netPnlPercent > 0);
    const losses = tradeLog.filter(t => t.netPnlPercent <= 0);
    const totalWinPct = wins.reduce((s, t) => s + t.netPnlPercent, 0);
    const totalLossPct = Math.abs(losses.reduce((s, t) => s + t.netPnlPercent, 0));
    const slHitsCount = tradeLog.filter(t => t.exitReason === 'HARD_SL').length;
    
    const avgHoldingTime = tradeLog.length > 0
      ? tradeLog.reduce((s, t) => s + t.holdingTimeHours, 0) / tradeLog.length
      : 0;
    
    const htfDebugFinal = htfBuilder.getDebugInfo();
    
    const result: LAFBacktestResult = {
      symbol: config.symbol,
      backtestDays: config.backtestDays,
      warmupDays: config.warmupDays,
      checkInterval: config.checkInterval,
      backtestStartTime: new Date(backtestStartTime).toISOString(),
      backtestEndTime: new Date(backtestEndTime).toISOString(),
      capital: config.capital,
      leverage: config.leverage,
      direction: config.direction,
      smoothingLength: config.smoothingLength,
      useMacdFilter: config.useMacdFilter,
      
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
      slHitRate: tradeLog.length > 0 ? slHitsCount / tradeLog.length : 0,
      
      tradeLog,
      equityCurve,
      executionTimeMs: Date.now() - startTime,
      
      ltfCandlesProcessed: ltfProcessed,
      htfBarsBuilt: {
        tf1h: htfDebugFinal.closed1hCount - warmup1hBars.length,
        tf4h: htfDebugFinal.closed4hCount - warmup4hBars.length,
        tf1d: htfDebugFinal.closed1dCount - warmup1dBars.length
      },
      warmupBarsUsed: {
        tf1h: warmup1hBars.length,
        tf4h: warmup4hBars.length,
        tf1d: warmup1dBars.length
      },
      
      // Decision points for Details table - ALWAYS populated
      decisionPoints,
      
      // DIAGNOSTIC: HA alignment stats (temporary for debugging)
      haAlignmentStats: isGoldenComboFull ? {
        totalChecks: haStats.total,
        green1h: haStats.g1h,
        green4h: haStats.g4h,
        green1d: haStats.g1d,
        red1h: haStats.r1h,
        red4h: haStats.r4h,
        red1d: haStats.r1d,
        allGreenCount: haStats.allGreen,
        allRedCount: haStats.allRed
      } : undefined,
      
      debugLog: config.debugMode ? debugLog : undefined
    } as any;
    
    this.logger.info(`[LAF Backtest] Complete: ${tradeLog.length} trades, ${result.netRoi.toFixed(2)}% ROI`);
    this.logger.info(`[LAF Backtest] LTF processed: ${ltfProcessed}, HTF bars built: 1h=${result.htfBarsBuilt.tf1h}, 4h=${result.htfBarsBuilt.tf4h}, 1d=${result.htfBarsBuilt.tf1d}`);
    
    // DIAGNOSTIC: Log HA alignment summary for golden combo
    if (isGoldenComboFull) {
      console.log(`[HA-ALIGNMENT] ========== SUMMARY ==========`);
      console.log(`[HA-ALIGNMENT] Total entry checks: ${haStats.total}`);
      console.log(`[HA-ALIGNMENT] 1h GREEN: ${haStats.g1h} (${(haStats.g1h/haStats.total*100).toFixed(1)}%) | RED: ${haStats.r1h} (${(haStats.r1h/haStats.total*100).toFixed(1)}%)`);
      console.log(`[HA-ALIGNMENT] 4h GREEN: ${haStats.g4h} (${(haStats.g4h/haStats.total*100).toFixed(1)}%) | RED: ${haStats.r4h} (${(haStats.r4h/haStats.total*100).toFixed(1)}%)`);
      console.log(`[HA-ALIGNMENT] 1d GREEN: ${haStats.g1d} (${(haStats.g1d/haStats.total*100).toFixed(1)}%) | RED: ${haStats.r1d} (${(haStats.r1d/haStats.total*100).toFixed(1)}%)`);
      console.log(`[HA-ALIGNMENT] ALL GREEN (entry signal): ${haStats.allGreen} times`);
      console.log(`[HA-ALIGNMENT] ALL RED (entry signal): ${haStats.allRed} times`);
    }
    
    // Debug: Log final indicator state
    const finalIndicatorDebug = indicators.getDebugInfo();
    this.logger.info(`[LAF Backtest] Final indicator state:`);
    this.logger.info(`  1h: ${finalIndicatorDebug.tf1h.barsProcessed} bars, HA=${finalIndicatorDebug.tf1h.haReady}, MACD=${finalIndicatorDebug.tf1h.macdReady}`);
    this.logger.info(`  4h: ${finalIndicatorDebug.tf4h.barsProcessed} bars, HA=${finalIndicatorDebug.tf4h.haReady}, MACD=${finalIndicatorDebug.tf4h.macdReady}`);
    this.logger.info(`  1d: ${finalIndicatorDebug.tf1d.barsProcessed} bars, HA=${finalIndicatorDebug.tf1d.haReady}, MACD=${finalIndicatorDebug.tf1d.macdReady}`);
    
    // Log a sample of indicator values if debug mode
    if (config.debugMode) {
      const s1h = indicators.getIndicators('1h');
      const s4h = indicators.getIndicators('4h');
      const s1d = indicators.getIndicators('1d');
      console.log(`[LAF] Final indicator values:`);
      console.log(`  1h: haOpen=${s1h.smoothedHA?.haOpen.toFixed(8)}, haClose=${s1h.smoothedHA?.haClose.toFixed(8)}, isGreen=${s1h.smoothedHA?.isGreen}, isRed=${s1h.smoothedHA?.isRed}`);
      console.log(`  4h: haOpen=${s4h.smoothedHA?.haOpen.toFixed(8)}, haClose=${s4h.smoothedHA?.haClose.toFixed(8)}, isGreen=${s4h.smoothedHA?.isGreen}, isRed=${s4h.smoothedHA?.isRed}`);
      console.log(`  1d: haOpen=${s1d.smoothedHA?.haOpen.toFixed(8)}, haClose=${s1d.smoothedHA?.haClose.toFixed(8)}, isGreen=${s1d.smoothedHA?.isGreen}, isRed=${s1d.smoothedHA?.isRed}`);
    }
    
    return result;
  }
  
  /**
   * Fast backtest for multi-option testing (no debug, minimal overhead)
   */
  public runBacktestFast(
    warmupCandles: { tf1h: ConfluenceCandle[]; tf4h: ConfluenceCandle[]; tf1d: ConfluenceCandle[] },
    ltfCandles: LTFCandle[],
    config: ConfluenceBacktestConfigLAF
  ): LAFFastResult {
    // DATA INTEGRITY VALIDATION
    validateTimestampAlignment(ltfCandles, config.checkInterval);
    detectDataGaps(ltfCandles, config.backtestDays, config.checkInterval);
    
    // Time boundaries - use passed values or calculate (for backwards compatibility)
    let backtestStartTime: number;
    let backtestEndTime: number;
    
    if (config.backtestStartTime && config.backtestEndTime) {
      // Use passed time boundaries to prevent mismatch with candle fetching
      backtestStartTime = config.backtestStartTime;
      backtestEndTime = config.backtestEndTime;
    } else {
      // Fallback: Use last completed LTF candle for ALL period lengths
      const now = Date.now();
      const todayMidnightUTC = new Date(now);
      todayMidnightUTC.setUTCHours(0, 0, 0, 0);
      backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * DAY_MS);
      
      const ltfMs = config.checkInterval === '3m' ? 3*60*1000 : config.checkInterval === '15m' ? 15*60*1000 : HOUR_MS;
      backtestEndTime = Math.floor(now / ltfMs) * ltfMs - ltfMs;
    }
    
    // Initialize HTF bar builder with backtestStartTime to init forming bars
    const htfBuilder = new HTFBarBuilder(config.checkInterval);
    htfBuilder.seedWithNativeHTF(warmupCandles.tf1h, warmupCandles.tf4h, warmupCandles.tf1d, backtestStartTime);
    
    // Get closed bars for indicator seeding
    const closedBars1h = htfBuilder.getClosedBars('1h');
    const closedBars4h = htfBuilder.getClosedBars('4h');
    const closedBars1d = htfBuilder.getClosedBars('1d');
    
    
    // Initialize incremental indicators
    const indicators = new IncrementalIndicators(
      config.smoothingLength,
      config.macdFast,
      config.macdSlow,
      config.macdSignal
    );
    
    // Seed indicators
    indicators.seedWithClosedBars('1h', closedBars1h);
    indicators.seedWithClosedBars('4h', closedBars4h);
    indicators.seedWithClosedBars('1d', closedBars1d);
    
    
    // TF combo
    const tfCombo = config.tfCombination || '1h+4h+1d';
    const use1h = tfCombo.includes('1h');
    const use4h = tfCombo.includes('4h');
    const use1d = tfCombo.includes('1d');
    
    // Trading state
    let position: 'flat' | 'long' | 'short' = 'flat';
    let entryPrice = 0;
    let entryTimestamp = 0;
    let slPrice = 0;
    let tpPrice = 0;
    
    let equity = config.capital;
    const initialCapital = config.capital;
    let wins = 0;
    let losses = 0;
    let slHits = 0;
    let totalPnl = 0;
    let totalWinPnl = 0;
    let totalLossPnl = 0;
    
    const feesPct = config.fees / 100;
    const slippagePct = config.slippage / 100;
    const totalCostPct = (feesPct + slippagePct) * 2;
    
    let peakEquity = equity;
    let maxDrawdown = 0;
    let currentAtr = 0;
    
    const reinvestRate = (config.reinvestmentRate || 0) / 100;
    
    // Simple trade log for top combos
    const tradeLog: Array<{ id: number; direction: string; entryTime: string; exitTime: string; entryPrice: number; exitPrice: number; netPnlPercent: number; exitReason: string }> = [];
    let tradeId = 0;
    
    // Decision points for Details table - POPULATED for transparency
    const decisionPoints: DecisionPoint[] = [];
    
    // Helper to get HA color
    const getHaColor = (haOpen: number, haClose: number): '🟢' | '🔴' | '⚪' => {
      if (haClose > haOpen) return '🟢';
      if (haClose < haOpen) return '🔴';
      return '⚪';
    };
    
    // Helper to get MACD direction
    const getMacdDirection = (curr: number, prev: number): '↗️' | '↘️' | '➡️' => {
      if (curr > prev) return '↗️';
      if (curr < prev) return '↘️';
      return '➡️';
    };
    
    // SL/TP type strings for display
    const slTypeStr = config.slType === 'atr1x' ? '1xATR' : 
                      config.slType === 'atr2x' ? '2xATR' : 
                      config.slType === 'atr3x' ? '3xATR' : 'none';
    const tpTypeStr = config.tpType === 'none' ? 'none' : `${config.tpType.replace('x', '')}xSL`;
    
    // Debug counters for entry condition analysis
    let debugEntryChecks = 0;
    let debugIndicatorsNotReady = 0;
    let debugHaConditionsFailed = 0;
    let debugMacdConditionsFailed = 0;
    let debugEntriesTriggered = 0;
    
    // DIAGNOSTIC: Loop processing counters
    let diagSkippedBeforeStart = 0;
    let diagSkippedAfterEnd = 0;
    let diagProcessed = 0;
    let diagBarsClosedCount1h = 0;
    let diagBarsClosedCount4h = 0;
    let diagBarsClosedCount1d = 0;
    
    const recordTrade = (dir: 'long' | 'short', entryTs: number, entryPx: number, exitTs: number, exitPx: number, reason: string) => {
      const grossPnlPct = dir === 'long'
        ? ((exitPx - entryPx) / entryPx) * 100 * config.leverage
        : ((entryPx - exitPx) / entryPx) * 100 * config.leverage;
      const netPnlPct = grossPnlPct - (totalCostPct * 100);
      const positionBase = initialCapital + (equity - initialCapital) * reinvestRate;
      equity += (netPnlPct / 100) * positionBase;
      totalPnl += netPnlPct;
      if (netPnlPct > 0) { wins++; totalWinPnl += netPnlPct; }
      else { losses++; totalLossPnl += Math.abs(netPnlPct); }
      if (equity > peakEquity) peakEquity = equity;
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDrawdown) maxDrawdown = dd;
      
      tradeId++;
      tradeLog.push({
        id: tradeId,
        direction: dir,
        entryTime: new Date(entryTs).toISOString(),
        exitTime: new Date(exitTs).toISOString(),
        entryPrice: entryPx,
        exitPrice: exitPx,
        netPnlPercent: netPnlPct,
        exitReason: reason
      });
    };
    
    const getSlDistance = (price: number): number => {
      switch (config.slType) {
        case 'atr1x': return currentAtr || price * 0.02;
        case 'atr2x': return (currentAtr || price * 0.02) * 2;
        case 'atr3x': return (currentAtr || price * 0.02) * 3;
        case 'none': return price * 100;
        default: return currentAtr || price * 0.02;
      }
    };
    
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
    
    // Main loop
    for (const ltfCandle of ltfCandles) {
      const currentTime = ltfCandle.timestamp;
      const price = ltfCandle.close;
      
      if (currentTime < backtestStartTime) {
        diagSkippedBeforeStart++;
        continue;
      }
      if (currentTime > backtestEndTime) {
        diagSkippedAfterEnd++;
        break;
      }
      
      diagProcessed++;
      
      const barsClosed = htfBuilder.addLTFCandle(ltfCandle);
      
      // Track bar closes
      if (barsClosed.closed1h) diagBarsClosedCount1h++;
      if (barsClosed.closed4h) diagBarsClosedCount4h++;
      if (barsClosed.closed1d) diagBarsClosedCount1d++;
      
      // ATR calculated from lowest active timeframe for appropriate SL sizing
      if (barsClosed.closed1h) {
        const lastClosed1h = htfBuilder.getState('1h').lastClosed;
        if (lastClosed1h) {
          indicators.onBarClose('1h', lastClosed1h);
          if (use1h) currentAtr = this.calculateCurrentATR(htfBuilder.getClosedBars('1h'), 14);
        }
      }
      if (barsClosed.closed4h) {
        const lastClosed4h = htfBuilder.getState('4h').lastClosed;
        if (lastClosed4h) {
          indicators.onBarClose('4h', lastClosed4h);
          if (use4h && !use1h) currentAtr = this.calculateCurrentATR(htfBuilder.getClosedBars('4h'), 14);
        }
      }
      if (barsClosed.closed1d) {
        const lastClosed1d = htfBuilder.getState('1d').lastClosed;
        if (lastClosed1d) {
          indicators.onBarClose('1d', lastClosed1d);
          if (use1d && !use1h && !use4h) currentAtr = this.calculateCurrentATR(htfBuilder.getClosedBars('1d'), 14);
        }
      }
      
      // Skip if indicators not ready for the TFs we're using
      // Only require MACD readiness if useMacdFilter is enabled
      const requireMacd = config.useMacdFilter;
      const indicatorsReady = (
        (!use1h || indicators.isReady('1h', requireMacd)) &&
        (!use4h || indicators.isReady('4h', requireMacd)) &&
        (!use1d || indicators.isReady('1d', requireMacd))
      );
      if (!indicatorsReady) {
        debugIndicatorsNotReady++;
        continue;
      }
      
      // Get indicator states WITH forming bar data for intra-candle updates
      // This matches live trading behavior where MACD/HA update as price moves within a candle
      const forming1h = htfBuilder.getState('1h').forming;
      const forming4h = htfBuilder.getState('4h').forming;
      const forming1d = htfBuilder.getState('1d').forming;
      
      const s1h = indicators.getIndicatorsWithFormingBar('1h', forming1h);
      const s4h = indicators.getIndicatorsWithFormingBar('4h', forming4h);
      const s1d = indicators.getIndicatorsWithFormingBar('1d', forming1d);
      
      // Check exits/SL/TP
      if (position === 'long') {
        if (config.slType !== 'none' && price <= slPrice) {
          recordTrade('long', entryTimestamp, entryPrice, currentTime, slPrice, 'HARD_SL');
          slHits++;
          position = 'flat';
        } else if (config.tpType !== 'none' && tpPrice !== Infinity && price >= tpPrice) {
          recordTrade('long', entryTimestamp, entryPrice, currentTime, tpPrice, 'TAKE_PROFIT');
          position = 'flat';
        } else if (this.checkLongExitFast(s1h, s4h, s1d, use1h, use4h, use1d, config.useMacdFilter)) {
          recordTrade('long', entryTimestamp, entryPrice, currentTime, price, 'HA_REVERSAL');
          position = 'flat';
        }
      } else if (position === 'short') {
        if (config.slType !== 'none' && price >= slPrice) {
          recordTrade('short', entryTimestamp, entryPrice, currentTime, slPrice, 'HARD_SL');
          slHits++;
          position = 'flat';
        } else if (config.tpType !== 'none' && tpPrice !== Infinity && price <= tpPrice) {
          recordTrade('short', entryTimestamp, entryPrice, currentTime, tpPrice, 'TAKE_PROFIT');
          position = 'flat';
        } else if (this.checkShortExitFast(s1h, s4h, s1d, use1h, use4h, use1d, config.useMacdFilter)) {
          recordTrade('short', entryTimestamp, entryPrice, currentTime, price, 'HA_REVERSAL');
          position = 'flat';
        }
      }
      
      // Check entries
      if (position === 'flat') {
        debugEntryChecks++;
        
        // Debug: Check why entry conditions fail
        const is1hGreen = !use1h || (s1h.smoothedHA?.isGreen === true);
        const is4hGreen = !use4h || (s4h.smoothedHA?.isGreen === true);
        const is1dGreen = !use1d || (s1d.smoothedHA?.isGreen === true);
        const is1hRed = !use1h || (s1h.smoothedHA?.isRed === true);
        const is4hRed = !use4h || (s4h.smoothedHA?.isRed === true);
        const is1dRed = !use1d || (s1d.smoothedHA?.isRed === true);
        
        const haLongOk = is1hGreen && is4hGreen && is1dGreen;
        const haShortOk = is1hRed && is4hRed && is1dRed;
        
        if (!haLongOk && !haShortOk) {
          debugHaConditionsFailed++;
        } else if (config.useMacdFilter) {
          // HA conditions passed, check MACD
          const macd1hRising = !use1h || (s1h.macd?.isHistRising === true);
          const macd4hRising = !use4h || (s4h.macd?.isHistRising === true);
          const macd1dRising = !use1d || (s1d.macd?.isHistRising === true);
          const macd1hDecl = !use1h || (s1h.macd?.isHistDeclining === true);
          const macd4hDecl = !use4h || (s4h.macd?.isHistDeclining === true);
          const macd1dDecl = !use1d || (s1d.macd?.isHistDeclining === true);
          
          const macdLongOk = macd1hRising && macd4hRising && macd1dRising;
          const macdShortOk = macd1hDecl && macd4hDecl && macd1dDecl;
          
          if ((haLongOk && !macdLongOk) || (haShortOk && !macdShortOk)) {
            debugMacdConditionsFailed++;
          }
        }
        
        if ((config.direction === 'long' || config.direction === 'both') && 
            this.checkLongEntryFast(s1h, s4h, s1d, use1h, use4h, use1d, config.useMacdFilter)) {
          position = 'long';
          entryPrice = price;
          entryTimestamp = currentTime;
          const slDist = getSlDistance(price);
          slPrice = price - slDist;
          tpPrice = price + getTpDistance(slDist);
          debugEntriesTriggered++;
        } else if ((config.direction === 'short' || config.direction === 'both') && 
                   this.checkShortEntryFast(s1h, s4h, s1d, use1h, use4h, use1d, config.useMacdFilter)) {
          position = 'short';
          entryPrice = price;
          entryTimestamp = currentTime;
          const slDist = getSlDistance(price);
          slPrice = price + slDist;
          tpPrice = price - getTpDistance(slDist);
          debugEntriesTriggered++;
        }
      }
      
      // Build decision point for this candle (limit to 5000 for memory)
      if (decisionPoints.length < 5000) {
        // Get HTF forming bar states
        const state1h = htfBuilder.getState('1h');
        const state4h = htfBuilder.getState('4h');
        const state1d = htfBuilder.getState('1d');
        
        // Calculate progress strings
        const candlesPer1h = config.checkInterval === '3m' ? 20 : config.checkInterval === '15m' ? 4 : 1;
        const candlesPer4h = candlesPer1h * 4;
        const candlesPer1d = candlesPer1h * 24;
        
        const prog1h = state1h.forming ? `${state1h.forming.ltfCandleCount}/${candlesPer1h}` : `0/${candlesPer1h}`;
        const prog4h = state4h.forming ? `${state4h.forming.ltfCandleCount}/${candlesPer4h}` : `0/${candlesPer4h}`;
        const prog1d = state1d.forming ? `${state1d.forming.ltfCandleCount}/${candlesPer1d}` : `0/${candlesPer1d}`;
        
        // Build OHLC from forming bars
        const ohlc1h = state1h.forming ? { open: state1h.forming.open, high: state1h.forming.high, low: state1h.forming.low, close: state1h.forming.close } : null;
        const ohlc4h = state4h.forming ? { open: state4h.forming.open, high: state4h.forming.high, low: state4h.forming.low, close: state4h.forming.close } : null;
        const ohlc1d = state1d.forming ? { open: state1d.forming.open, high: state1d.forming.high, low: state1d.forming.low, close: state1d.forming.close } : null;
        
        // Build HA values from indicators
        const ha1h = s1h.smoothedHA ? { open: s1h.smoothedHA.haOpen, close: s1h.smoothedHA.haClose, color: getHaColor(s1h.smoothedHA.haOpen, s1h.smoothedHA.haClose) } : null;
        const ha4h = s4h.smoothedHA ? { open: s4h.smoothedHA.haOpen, close: s4h.smoothedHA.haClose, color: getHaColor(s4h.smoothedHA.haOpen, s4h.smoothedHA.haClose) } : null;
        const ha1d = s1d.smoothedHA ? { open: s1d.smoothedHA.haOpen, close: s1d.smoothedHA.haClose, color: getHaColor(s1d.smoothedHA.haOpen, s1d.smoothedHA.haClose) } : null;
        
        // Build MACD values from indicators
        const macd1h = s1h.macd ? { value: s1h.macd.histogram, direction: getMacdDirection(s1h.macd.histogram, s1h.macd.prevHistogram), ready: true } : null;
        const macd4h = s4h.macd ? { value: s4h.macd.histogram, direction: getMacdDirection(s4h.macd.histogram, s4h.macd.prevHistogram), ready: true } : null;
        const macd1d = s1d.macd ? { value: s1d.macd.histogram, direction: getMacdDirection(s1d.macd.histogram, s1d.macd.prevHistogram), ready: true } : null;
        
        // Determine decision and reason
        let decision = 'HOLD';
        let decisionReason = '';
        
        // Check if this candle had an entry
        if (position === 'long' && entryTimestamp === currentTime) {
          decision = 'ENTER LONG';
          decisionReason = `All TFs GREEN${config.useMacdFilter ? ' + MACD Rising' : ''}`;
        } else if (position === 'short' && entryTimestamp === currentTime) {
          decision = 'ENTER SHORT';
          decisionReason = `All TFs RED${config.useMacdFilter ? ' + MACD Declining' : ''}`;
        } else if (position === 'flat') {
          decision = 'FLAT';
          // Build reason for why no entry
          const reasons: string[] = [];
          
          // Check HA alignment issues first
          const allGreen = (use1h ? s1h.smoothedHA?.isGreen : true) && 
                           (use4h ? s4h.smoothedHA?.isGreen : true) && 
                           (use1d ? s1d.smoothedHA?.isGreen : true);
          const allRed = (use1h ? s1h.smoothedHA?.isRed : true) && 
                         (use4h ? s4h.smoothedHA?.isRed : true) && 
                         (use1d ? s1d.smoothedHA?.isRed : true);
          
          if (!allGreen && !allRed) {
            // HA not aligned - show which TFs are blocking
            if (use1h && !s1h.smoothedHA?.isGreen && !s1h.smoothedHA?.isRed) reasons.push('1h HA neutral');
            else if (use1h && s1h.smoothedHA?.isGreen && config.direction === 'short') reasons.push('1h GREEN (short blocked)');
            else if (use1h && s1h.smoothedHA?.isRed && config.direction === 'long') reasons.push('1h RED (long blocked)');
            if (use4h && !s4h.smoothedHA?.isGreen && !s4h.smoothedHA?.isRed) reasons.push('4h HA neutral');
            else if (use4h && s4h.smoothedHA?.isRed && allGreen) reasons.push('4h RED (misaligned)');
            if (use1d && !s1d.smoothedHA?.isGreen && !s1d.smoothedHA?.isRed) reasons.push('1d HA neutral');
            else if (use1d && s1d.smoothedHA?.isRed && allGreen) reasons.push('1d RED (misaligned)');
          } else if (allGreen && config.useMacdFilter) {
            // All HAs green but MACD blocking - check which TFs have MACD issues
            if (use1h && s1h.macd && !s1h.macd.isHistRising) reasons.push('1h MACD not rising');
            if (use4h && s4h.macd && !s4h.macd.isHistRising) reasons.push('4h MACD not rising');
            if (use1d && s1d.macd && !s1d.macd.isHistRising) reasons.push('1d MACD not rising');
            if (use1h && !s1h.macd) reasons.push('1h MACD not ready');
            if (use4h && !s4h.macd) reasons.push('4h MACD not ready');
            if (use1d && !s1d.macd) reasons.push('1d MACD not ready');
          } else if (allRed && config.useMacdFilter) {
            // All HAs red but MACD blocking
            if (use1h && s1h.macd && !s1h.macd.isHistDeclining) reasons.push('1h MACD not declining');
            if (use4h && s4h.macd && !s4h.macd.isHistDeclining) reasons.push('4h MACD not declining');
            if (use1d && s1d.macd && !s1d.macd.isHistDeclining) reasons.push('1d MACD not declining');
          } else if (allGreen && config.direction === 'short') {
            reasons.push('All TFs GREEN (short only mode)');
          } else if (allRed && config.direction === 'long') {
            reasons.push('All TFs RED (long only mode)');
          }
          
          decisionReason = reasons.length > 0 ? reasons.join(', ') : 'Waiting for alignment';
        }
        
        // Check if this candle had an exit (look at last trade)
        const lastTrade = tradeLog[tradeLog.length - 1];
        if (lastTrade && new Date(lastTrade.exitTime).getTime() === currentTime) {
          decision = lastTrade.direction === 'long' ? 'EXIT LONG' : 'EXIT SHORT';
          decisionReason = lastTrade.exitReason;
        }
        
        decisionPoints.push({
          timestamp: currentTime,
          timeISO: new Date(currentTime).toISOString(),
          tfCombination: tfCombo,
          use1h,
          use4h,
          use1d,
          ltfOhlcv: { open: ltfCandle.open, high: ltfCandle.high, low: ltfCandle.low, close: ltfCandle.close, volume: ltfCandle.volume },
          progress1h: prog1h,
          progress4h: prog4h,
          progress1d: prog1d,
          ohlc1h,
          ohlc4h,
          ohlc1d,
          ha1h,
          ha4h,
          ha1d,
          macd1h,
          macd4h,
          macd1d,
          position: position === 'flat' ? 'FLAT' : position === 'long' ? 'LONG' : 'SHORT',
          slType: slTypeStr,
          slValue: position !== 'flat' ? slPrice : null,
          tpType: tpTypeStr,
          tpValue: position !== 'flat' && tpPrice !== Infinity ? tpPrice : null,
          decision,
          decisionReason
        });
      }
    }
    
    // Close open position
    if (position !== 'flat' && ltfCandles.length > 0) {
      const lastCandle = ltfCandles[ltfCandles.length - 1];
      recordTrade(position, entryTimestamp, entryPrice, lastCandle.timestamp, lastCandle.close, 'END_OF_BACKTEST');
    }
    
    const totalTrades = wins + losses;
    
    return {
      netRoi: ((equity - initialCapital) / initialCapital) * 100,
      totalTrades,
      winRate: totalTrades > 0 ? (wins / totalTrades) * 100 : 0,
      maxDrawdown,
      profitFactor: totalLossPnl > 0 ? totalWinPnl / totalLossPnl : totalWinPnl > 0 ? Infinity : 0,
      avgTradePercent: totalTrades > 0 ? totalPnl / totalTrades : 0,
      slHitRate: totalTrades > 0 ? slHits / totalTrades : 0,
      tradeLog,
      decisionPoints  // POPULATED for Details table transparency
    };
  }
  
  // Fast entry/exit checks - Fixed to use explicit boolean comparison
  private checkLongEntryFast(s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState, use1h: boolean, use4h: boolean, use1d: boolean, useMacd: boolean): boolean {
    const is1hGreen = !use1h || (s1h.smoothedHA?.isGreen === true);
    const is4hGreen = !use4h || (s4h.smoothedHA?.isGreen === true);
    const is1dGreen = !use1d || (s1d.smoothedHA?.isGreen === true);
    
    if (!is1hGreen || !is4hGreen || !is1dGreen) return false;
    
    if (useMacd) {
      const macd1hOk = !use1h || (s1h.macd?.isHistRising === true);
      const macd4hOk = !use4h || (s4h.macd?.isHistRising === true);
      const macd1dOk = !use1d || (s1d.macd?.isHistRising === true);
      if (!macd1hOk || !macd4hOk || !macd1dOk) return false;
    }
    return true;
  }
  
  private checkShortEntryFast(s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState, use1h: boolean, use4h: boolean, use1d: boolean, useMacd: boolean): boolean {
    const is1hRed = !use1h || (s1h.smoothedHA?.isRed === true);
    const is4hRed = !use4h || (s4h.smoothedHA?.isRed === true);
    const is1dRed = !use1d || (s1d.smoothedHA?.isRed === true);
    
    if (!is1hRed || !is4hRed || !is1dRed) return false;
    
    if (useMacd) {
      const macd1hOk = !use1h || (s1h.macd?.isHistDeclining === true);
      const macd4hOk = !use4h || (s4h.macd?.isHistDeclining === true);
      const macd1dOk = !use1d || (s1d.macd?.isHistDeclining === true);
      if (!macd1hOk || !macd4hOk || !macd1dOk) return false;
    }
    return true;
  }
  
  // Exit on LOWEST active timeframe reversal (respects tfCombination)
  private checkLongExitFast(s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState, use1h: boolean, use4h: boolean, use1d: boolean, useMacd: boolean): boolean {
    // Check lowest active TF first (1h > 4h > 1d priority)
    if (use1h && s1h.smoothedHA?.isRed) return true;
    if (use4h && !use1h && s4h.smoothedHA?.isRed) return true;
    if (use1d && !use1h && !use4h && s1d.smoothedHA?.isRed) return true;
    // MACD exit on lowest active TF
    if (useMacd) {
      if (use1h && s1h.macd?.isHistDeclining) return true;
      if (use4h && !use1h && s4h.macd?.isHistDeclining) return true;
      if (use1d && !use1h && !use4h && s1d.macd?.isHistDeclining) return true;
    }
    return false;
  }
  
  // Exit on LOWEST active timeframe reversal (respects tfCombination)
  private checkShortExitFast(s1h: TFIndicatorState, s4h: TFIndicatorState, s1d: TFIndicatorState, use1h: boolean, use4h: boolean, use1d: boolean, useMacd: boolean): boolean {
    // Check lowest active TF first (1h > 4h > 1d priority)
    if (use1h && s1h.smoothedHA?.isGreen) return true;
    if (use4h && !use1h && s4h.smoothedHA?.isGreen) return true;
    if (use1d && !use1h && !use4h && s1d.smoothedHA?.isGreen) return true;
    // MACD exit on lowest active TF
    if (useMacd) {
      if (use1h && s1h.macd?.isHistRising) return true;
      if (use4h && !use1h && s4h.macd?.isHistRising) return true;
      if (use1d && !use1h && !use4h && s1d.macd?.isHistRising) return true;
    }
    return false;
  }
  
  /**
   * Calculate current ATR from closed bars
   */
  private calculateCurrentATR(bars: HTFBar[], period: number): number {
    if (bars.length < period + 1) return 0;
    
    const recentBars = bars.slice(-period - 1);
    let atr = 0;
    
    for (let i = 1; i < recentBars.length; i++) {
      const high = recentBars[i].high;
      const low = recentBars[i].low;
      const prevClose = recentBars[i - 1].close;
      const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
      
      if (i === 1) {
        atr = tr;
      } else {
        atr = (atr * (period - 1) + tr) / period;
      }
    }
    
    return atr;
  }
}
