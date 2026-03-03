/**
 * CandleCacheService.ts
 * 
 * Handles candle caching for lookahead-free backtests.
 * Uses SQLite database for persistent storage with retention policies.
 * 
 * Features:
 * - Fetch candles from DB if available
 * - Fetch missing candles from Binance
 * - Save fetched candles to DB
 * - Prune old candles based on retention policy
 */

import { DatabaseManager } from '../database/Database';
import { ConfluenceCandle } from './ConfluenceBacktestEngineLAF';

// Time constants
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface CandleFetchResult {
  candles: ConfluenceCandle[];
  fromDb: number;
  fromApi: number;
  saved: number;
  pruned: number;
}

// Extended candle with source tracking for UI transparency
export interface TrackedCandle extends ConfluenceCandle {
  source: 'native' | 'synthesized';
  index: number;
}

// Warmup candle with indicator state for UI display
export interface WarmupCandleRow {
  timestamp: number;
  timeISO: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // Indicator state at this candle
  haOpen?: number;
  haClose?: number;
  haColor?: 'green' | 'red' | 'neutral';
  macdLine?: number;
  macdSignal?: number;
  macdHist?: number;
  indicatorReady: boolean;
}

// Candle fetch metadata for UI
export interface CandleFetchMetadata {
  btStart: number;
  btStartISO: string;
  btEnd: number;
  btEndISO: string;
  warmupStart: number;
  warmupStartISO: string;
  requiredCandles: {
    ltf: number;
    tf1h: number;
    tf4h: number;
    tf1d: number;
  };
  actualCandles: {
    ltf: number;
    tf1h: number;
    tf4h: number;
    tf1d: number;
  };
}

export interface CacheStats {
  symbol: string;
  timeframe: string;
  count: number;
  oldest: number | null;
  newest: number | null;
  coverageDays: number;
}

export class CandleCacheService {
  private db: DatabaseManager;
  private fetchOHLCV: (symbol: string, timeframe: string, since?: number, limit?: number) => Promise<any[]>;
  
  constructor(
    db: DatabaseManager,
    fetchOHLCV: (symbol: string, timeframe: string, since?: number, limit?: number) => Promise<any[]>
  ) {
    this.db = db;
    this.fetchOHLCV = fetchOHLCV;
  }
  
  /**
   * Get timeframe duration in milliseconds
   */
  private getTimeframeMs(timeframe: string): number {
    switch (timeframe) {
      case '1m': return MINUTE_MS;
      case '3m': return 3 * MINUTE_MS;
      case '5m': return 5 * MINUTE_MS;
      case '15m': return 15 * MINUTE_MS;
      case '30m': return 30 * MINUTE_MS;
      case '1h': return HOUR_MS;
      case '4h': return 4 * HOUR_MS;
      case '1d': return DAY_MS;
      default: return HOUR_MS;
    }
  }
  
  /**
   * Calculate max candles to retain based on backtest days + warm-up
   */
  private calculateMaxCandles(timeframe: string, backtestDays: number, warmupDays: number): number {
    const tfMs = this.getTimeframeMs(timeframe);
    const totalDays = backtestDays + warmupDays + 10; // Extra buffer
    const candlesPerDay = Math.floor(DAY_MS / tfMs);
    return totalDays * candlesPerDay;
  }
  
  /**
   * Fetch candles for a symbol/timeframe within a time range
   * Uses DB cache with fallback to Binance API
   */
  public async fetchCandles(
    symbol: string,
    timeframe: string,
    startTime: number,
    endTime: number,
    backtestDays: number = 30,
    warmupDays: number = 60
  ): Promise<CandleFetchResult> {
    const result: CandleFetchResult = {
      candles: [],
      fromDb: 0,
      fromApi: 0,
      saved: 0,
      pruned: 0
    };
    
    // Step 1: Check DB for existing candles
    const dbCandles = this.db.getCandles(symbol, timeframe, startTime, endTime);
    result.fromDb = dbCandles.length;
    
    // Convert DB format to ConfluenceCandle
    const existingCandles: ConfluenceCandle[] = dbCandles.map(c => ({
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume
    }));
    
    // Step 2: Identify gaps in coverage
    const tfMs = this.getTimeframeMs(timeframe);
    const gaps = this.findGaps(existingCandles, startTime, endTime, tfMs);
    
    if (gaps.length === 0) {
      // Full coverage from DB
      result.candles = existingCandles;
      return result;
    }
    
    // Step 3: Fetch missing candles from API
    const allCandles = new Map<number, ConfluenceCandle>();
    
    // Add existing candles to map
    for (const c of existingCandles) {
      allCandles.set(c.timestamp, c);
    }
    
    // Fetch each gap (with retry + synthesis fallback for HTF)
    const isHTF = ['1h', '4h', '1d'].includes(timeframe);
    for (const gap of gaps) {
      let fetched: ConfluenceCandle[] = [];
      try {
        fetched = await this.fetchFromApiWithRetry(symbol, timeframe, gap.start, gap.end);
      } catch (err) {
        console.warn(`[CandleCache] API failed for ${symbol}/${timeframe} gap ${new Date(gap.start).toISOString()}→${new Date(gap.end).toISOString()}: ${err}`);
        // Fallback: synthesize HTF from LTF data
        if (isHTF) {
          console.log(`[CandleCache] Attempting HTF synthesis fallback for ${timeframe}...`);
          fetched = await this.synthesizeHTFFromLTF(symbol, timeframe, gap.start, gap.end);
        }
      }
      result.fromApi += fetched.length;
      
      for (const c of fetched) {
        if (c.timestamp >= startTime && c.timestamp <= endTime) {
          allCandles.set(c.timestamp, c);
        }
      }
    }
    
    // Step 4: Save new candles to DB
    const newCandles = Array.from(allCandles.values()).filter(
      c => !existingCandles.some(e => e.timestamp === c.timestamp)
    );
    
    if (newCandles.length > 0) {
      const maxCandles = this.calculateMaxCandles(timeframe, backtestDays, warmupDays);
      const saveResult = this.db.saveCandles(symbol, timeframe, newCandles, maxCandles);
      result.saved = saveResult.inserted;
      result.pruned = saveResult.pruned;
    }
    
    // Step 5: Sort and return all candles
    result.candles = Array.from(allCandles.values()).sort((a, b) => a.timestamp - b.timestamp);
    
    return result;
  }
  
  /**
   * Find gaps in candle coverage
   */
  private findGaps(
    candles: ConfluenceCandle[],
    startTime: number,
    endTime: number,
    tfMs: number
  ): Array<{ start: number; end: number }> {
    const gaps: Array<{ start: number; end: number }> = [];
    
    if (candles.length === 0) {
      // No candles - entire range is a gap
      gaps.push({ start: startTime, end: endTime });
      return gaps;
    }
    
    // Sort candles by timestamp
    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
    
    // Check start gap
    const firstCandle = sorted[0];
    if (firstCandle.timestamp > startTime) {
      gaps.push({ start: startTime, end: firstCandle.timestamp - tfMs });
    }
    
    // Check internal gaps
    for (let i = 1; i < sorted.length; i++) {
      const expectedTs = sorted[i - 1].timestamp + tfMs;
      if (sorted[i].timestamp > expectedTs) {
        gaps.push({ start: expectedTs, end: sorted[i].timestamp - tfMs });
      }
    }
    
    // Check end gap
    const lastCandle = sorted[sorted.length - 1];
    if (lastCandle.timestamp < endTime - tfMs) {
      gaps.push({ start: lastCandle.timestamp + tfMs, end: endTime });
    }
    
    return gaps;
  }
  
  /**
   * Fetch candles from Binance API
   */
  private async fetchFromApi(
    symbol: string,
    timeframe: string,
    startTime: number,
    endTime: number
  ): Promise<ConfluenceCandle[]> {
    const candles: ConfluenceCandle[] = [];
    const tfMs = this.getTimeframeMs(timeframe);
    const limit = 1000; // Binance max per request
    
    let since = startTime;
    
    while (since < endTime) {
      try {
        const batch = await this.fetchOHLCV(symbol, timeframe, since, limit);
        
        if (!batch || batch.length === 0) break;
        
        for (const c of batch) {
          if (c[0] >= startTime && c[0] <= endTime) {
            candles.push({
              timestamp: c[0],
              open: c[1],
              high: c[2],
              low: c[3],
              close: c[4],
              volume: c[5]
            });
          }
        }
        
        // Move to next batch
        const lastTs = batch[batch.length - 1][0];
        if (lastTs <= since) break; // Prevent infinite loop
        since = lastTs + tfMs;
        
        // Small delay to respect rate limits
        await new Promise(resolve => setTimeout(resolve, 50));
      } catch (err) {
        console.error(`[CandleCache] Error fetching ${symbol}/${timeframe}: ${err}`);
        break;
      }
    }
    
    return candles;
  }
  
  /**
   * Synthesize HTF candles from LTF candles when native HTF API fetch fails
   * Uses the same aggregation logic as HTFBarBuilder but in batch mode
   * 
   * @param symbol - Symbol to synthesize for
   * @param htfTimeframe - Target HTF timeframe ('1h', '4h', '1d')
   * @param startTime - Start of required range
   * @param endTime - End of required range
   * @returns Synthesized candles or empty array if LTF data unavailable
   */
  public async synthesizeHTFFromLTF(
    symbol: string,
    htfTimeframe: string,
    startTime: number,
    endTime: number
  ): Promise<ConfluenceCandle[]> {
    const htfMs = this.getTimeframeMs(htfTimeframe);
    
    // Determine which LTF to use for synthesis: pick the highest available LTF below the target
    const ltfCandidates: { tf: string; ms: number }[] = [];
    if (htfTimeframe === '1d') ltfCandidates.push({ tf: '4h', ms: 4 * HOUR_MS }, { tf: '1h', ms: HOUR_MS }, { tf: '15m', ms: 15 * MINUTE_MS }, { tf: '3m', ms: 3 * MINUTE_MS });
    else if (htfTimeframe === '4h') ltfCandidates.push({ tf: '1h', ms: HOUR_MS }, { tf: '15m', ms: 15 * MINUTE_MS }, { tf: '3m', ms: 3 * MINUTE_MS });
    else if (htfTimeframe === '1h') ltfCandidates.push({ tf: '15m', ms: 15 * MINUTE_MS }, { tf: '3m', ms: 3 * MINUTE_MS });
    else return []; // Cannot synthesize for LTF targets
    
    // Try each LTF candidate (highest first) - check DB first, then API
    for (const candidate of ltfCandidates) {
      // Check DB for LTF candles
      let ltfCandles = this.db.getCandles(symbol, candidate.tf, startTime, endTime)
        .map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
      
      // If DB has insufficient data, try API for this LTF
      const expectedCount = Math.floor((endTime - startTime) / candidate.ms);
      if (ltfCandles.length < expectedCount * 0.8) {
        try {
          const apiCandles = await this.fetchFromApi(symbol, candidate.tf, startTime, endTime);
          if (apiCandles.length > ltfCandles.length) {
            ltfCandles = apiCandles;
            // Save to cache
            if (ltfCandles.length > 0) {
              this.db.saveCandles(symbol, candidate.tf, ltfCandles, expectedCount + 100);
            }
          }
        } catch (err) {
          // API also failed for this LTF, try next candidate
          continue;
        }
      }
      
      if (ltfCandles.length < 2) continue;
      
      // Aggregate LTF candles into HTF bars
      const sorted = ltfCandles.sort((a, b) => a.timestamp - b.timestamp);
      const htfBars: ConfluenceCandle[] = [];
      let currentBar: { timestamp: number; open: number; high: number; low: number; close: number; volume: number } | null = null;
      
      for (const candle of sorted) {
        const htfBarStart = Math.floor(candle.timestamp / htfMs) * htfMs;
        
        if (!currentBar || htfBarStart > currentBar.timestamp) {
          // Close previous bar
          if (currentBar) {
            htfBars.push(currentBar);
          }
          // Start new bar
          currentBar = {
            timestamp: htfBarStart,
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            volume: candle.volume
          };
        } else {
          // Update forming bar
          currentBar.high = Math.max(currentBar.high, candle.high);
          currentBar.low = Math.min(currentBar.low, candle.low);
          currentBar.close = candle.close;
          currentBar.volume += candle.volume;
        }
      }
      // Don't push the last forming (incomplete) bar — only closed bars
      
      if (htfBars.length > 0) {
        console.log(`[CandleCache] Synthesized ${htfBars.length} ${htfTimeframe} candles from ${sorted.length} ${candidate.tf} candles`);
        return htfBars;
      }
    }
    
    console.warn(`[CandleCache] Failed to synthesize ${htfTimeframe} candles - no suitable LTF data available`);
    return [];
  }
  
  /**
   * Fetch candles from API with retry logic
   * Retries up to maxRetries times with exponential backoff before giving up
   */
  private async fetchFromApiWithRetry(
    symbol: string,
    timeframe: string,
    startTime: number,
    endTime: number,
    maxRetries: number = 2
  ): Promise<ConfluenceCandle[]> {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const candles = await this.fetchFromApi(symbol, timeframe, startTime, endTime);
        return candles;
      } catch (err) {
        if (attempt < maxRetries) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 5000);
          console.warn(`[CandleCache] Retry ${attempt + 1}/${maxRetries} for ${symbol}/${timeframe} after ${delay}ms`);
          await new Promise(resolve => setTimeout(resolve, delay));
        } else {
          throw err;
        }
      }
    }
    return [];
  }

  /**
   * Get cache statistics for a symbol/timeframe
   */
  public getCacheStats(symbol: string, timeframe: string): CacheStats {
    const count = this.db.getCandleCount(symbol, timeframe);
    const oldest = this.db.getOldestCandleTimestamp(symbol, timeframe);
    const newest = this.db.getNewestCandleTimestamp(symbol, timeframe);
    
    let coverageDays = 0;
    if (oldest && newest) {
      coverageDays = (newest - oldest) / DAY_MS;
    }
    
    return {
      symbol,
      timeframe,
      count,
      oldest,
      newest,
      coverageDays
    };
  }
  
  /**
   * Fetch native HTF candles for warmup (indicator seeding)
   * Per spec: 1h=60 candles (60 hours), 4h=60 candles (10 days), 1d=60 candles (60 days)
   * 
   * For multi-period tests, we need EXTENDED warmup to cover all periods:
   * - warmupCandleCount: base 60 candles for indicator seeding
   * - extendedEndTime: optional later end time for multi-period tests (latest period's BT_START)
   * 
   * Example: For 7d max period (BT_START=Jan 8) with 1d min period (BT_START=Jan 14):
   * - We fetch warmup starting 60 candles before Jan 8 (earliest BT_START)
   * - But ending at Jan 13 (just before Jan 14, the latest BT_START)
   * - This gives us warmup data that can be sliced for ANY period
   */
  public async fetchWarmupCandles(
    symbol: string,
    backtestStartTime: number,
    warmupCandleCount: number = 60,
    extendedEndTime?: number // Optional: for multi-period tests, this is the LATEST period's BT_START - 1
  ): Promise<{ tf1h: ConfluenceCandle[]; tf4h: ConfluenceCandle[]; tf1d: ConfluenceCandle[] }> {
    // Calculate fetch windows
    // Start: warmupCandleCount candles before the EARLIEST BT_START (backtestStartTime)
    const warmup1hStart = backtestStartTime - (warmupCandleCount * HOUR_MS);
    const warmup4hStart = backtestStartTime - (warmupCandleCount * 4 * HOUR_MS);
    const warmup1dStart = backtestStartTime - (warmupCandleCount * DAY_MS);
    
    // End: just before the LATEST BT_START (extendedEndTime if provided, else backtestStartTime)
    const warmupEndTime = extendedEndTime ? extendedEndTime - 1 : backtestStartTime - 1;
    
    // Calculate how many extra candles we need for multi-period coverage
    const extraMs = extendedEndTime ? (extendedEndTime - backtestStartTime) : 0;
    const extra1h = Math.ceil(extraMs / HOUR_MS);
    const extra4h = Math.ceil(extraMs / (4 * HOUR_MS));
    const extra1d = Math.ceil(extraMs / DAY_MS);
    
    const totalCandles1h = warmupCandleCount + extra1h;
    const totalCandles4h = warmupCandleCount + extra4h;
    const totalCandles1d = warmupCandleCount + extra1d;
    
    console.log(`[CandleCache] Fetching HTF warmup candles (base=${warmupCandleCount}, extended=${extendedEndTime ? 'yes' : 'no'}):`);
    console.log(`  1h: ${new Date(warmup1hStart).toISOString()} → ${new Date(warmupEndTime).toISOString()} (need ~${totalCandles1h} candles)`);
    console.log(`  4h: ${new Date(warmup4hStart).toISOString()} → ${new Date(warmupEndTime).toISOString()} (need ~${totalCandles4h} candles)`);
    console.log(`  1d: ${new Date(warmup1dStart).toISOString()} → ${new Date(warmupEndTime).toISOString()} (need ~${totalCandles1d} candles)`);
    
    // Fetch native HTF candles for warm-up (fetch more if extended)
    const [result1h, result4h, result1d] = await Promise.all([
      this.fetchCandles(symbol, '1h', warmup1hStart, warmupEndTime, 0, totalCandles1h),
      this.fetchCandles(symbol, '4h', warmup4hStart, warmupEndTime, 0, totalCandles4h),
      this.fetchCandles(symbol, '1d', warmup1dStart, warmupEndTime, 0, totalCandles1d)
    ]);
    
    // Return ALL fetched candles (slicing for specific periods happens in the caller)
    const tf1h = result1h.candles;
    const tf4h = result4h.candles;
    const tf1d = result1d.candles;
    
    console.log(`[CandleCache] Warm-up candles fetched:`);
    console.log(`  1h: ${tf1h.length} candles (DB: ${result1h.fromDb}, API: ${result1h.fromApi})`);
    console.log(`  4h: ${tf4h.length} candles (DB: ${result4h.fromDb}, API: ${result4h.fromApi})`);
    console.log(`  1d: ${tf1d.length} candles (DB: ${result1d.fromDb}, API: ${result1d.fromApi})`);
    
    if (tf1h.length > 0) {
      console.log(`  1h range: ${new Date(tf1h[0].timestamp).toISOString()} → ${new Date(tf1h[tf1h.length-1].timestamp).toISOString()}`);
    }
    if (tf1d.length > 0) {
      console.log(`  1d range: ${new Date(tf1d[0].timestamp).toISOString()} → ${new Date(tf1d[tf1d.length-1].timestamp).toISOString()}`);
    }
    
    return { tf1h, tf4h, tf1d };
  }
  
  /**
   * Fetch LTF candles for backtest period
   */
  public async fetchLTFCandles(
    symbol: string,
    ltfTimeframe: '3m' | '15m' | '1h',
    backtestStartTime: number,
    backtestEndTime: number,
    backtestDays: number
  ): Promise<CandleFetchResult> {
    console.log(`[CandleCache] Fetching LTF (${ltfTimeframe}) candles for backtest period...`);
    
    const result = await this.fetchCandles(
      symbol,
      ltfTimeframe,
      backtestStartTime,
      backtestEndTime,
      backtestDays,
      0 // No warm-up for LTF
    );
    
    console.log(`[CandleCache] LTF candles: ${result.candles.length} (DB: ${result.fromDb}, API: ${result.fromApi})`);
    
    return result;
  }
  
  /**
   * Calculate BT_START as midnight UTC of (today - backtestDays)
   * This is the SINGLE SOURCE OF TRUTH for backtest start time
   */
  public calculateBTStart(backtestDays: number): number {
    const now = new Date();
    // Get today's midnight UTC
    const todayMidnightUTC = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      0, 0, 0, 0
    ));
    // Subtract backtestDays
    return todayMidnightUTC.getTime() - (backtestDays * DAY_MS);
  }
  
  /**
   * Calculate required candle counts for a backtest period
   */
  public calculateRequiredCandles(
    btStart: number,
    btEnd: number,
    ltfTimeframe: '3m' | '15m' | '1h'
  ): { ltf: number; tf1h: number; tf4h: number; tf1d: number } {
    const duration = btEnd - btStart;
    const ltfMs = this.getTimeframeMs(ltfTimeframe);
    
    return {
      ltf: Math.ceil(duration / ltfMs),
      tf1h: Math.ceil(duration / HOUR_MS),
      tf4h: Math.ceil(duration / (4 * HOUR_MS)),
      tf1d: Math.ceil(duration / DAY_MS)
    };
  }
  
  /**
   * Pre-cache all required candles for a backtest
   * Returns summary of what was fetched/cached with full metadata for UI
   * 
   * For multi-period tests, pass extendedWarmupEndTime to fetch warmup data
   * that covers all periods (from max period's BT_START to min period's BT_START)
   */
  public async preCacheForBacktest(
    symbol: string,
    backtestDays: number,
    warmupCandleCount: number = 60,
    ltfTimeframe: '3m' | '15m' | '1h',
    extendedWarmupEndTime?: number // For multi-period: the LATEST period's BT_START
  ): Promise<{
    warmupCandles: { tf1h: ConfluenceCandle[]; tf4h: ConfluenceCandle[]; tf1d: ConfluenceCandle[] };
    ltfCandles: ConfluenceCandle[];
    backtestStartTime: number;
    backtestEndTime: number;
    metadata: CandleFetchMetadata;
    stats: {
      warmup: { fromDb: number; fromApi: number };
      ltf: { fromDb: number; fromApi: number };
      totalSaved: number;
      totalPruned: number;
    };
  }> {
    // BT_START = midnight UTC of (today - backtestDays)
    const btStart = this.calculateBTStart(backtestDays);
    
    // BT_END logic: Use last completed LTF candle for ALL period lengths
    // This maximizes data coverage without using incomplete candles
    const now = Date.now();
    const ltfMs = this.getTimeframeMs(ltfTimeframe);
    const btEnd = Math.floor(now / ltfMs) * ltfMs - ltfMs;
    const btEndReason = `last completed ${ltfTimeframe} candle`;
    
    // Warmup start is before BT_START
    const warmupStart = btStart - (warmupCandleCount * DAY_MS); // Use 1d for max lookback
    
    console.log(`[CandleCache] === BACKTEST CANDLE FETCH ==`);
    console.log(`  BT_START: ${new Date(btStart).toISOString()} (midnight UTC - ${backtestDays} days)`);
    console.log(`  BT_END:   ${new Date(btEnd).toISOString()} (${btEndReason})`);
    console.log(`  LTF:      ${ltfTimeframe}`);
    if (extendedWarmupEndTime) {
      console.log(`  Extended warmup end: ${new Date(extendedWarmupEndTime).toISOString()} (for multi-period)`);
    }
    
    // Calculate required candle counts
    const requiredCandles = this.calculateRequiredCandles(btStart, btEnd, ltfTimeframe);
    console.log(`  Required candles: LTF=${requiredCandles.ltf}, 1h=${requiredCandles.tf1h}, 4h=${requiredCandles.tf4h}, 1d=${requiredCandles.tf1d}`);
    
    // Fetch warm-up candles (pass extended end time for multi-period tests)
    const warmupCandles = await this.fetchWarmupCandles(symbol, btStart, warmupCandleCount, extendedWarmupEndTime);
    
    // Fetch LTF candles (from BT_START to BT_END only)
    const ltfResult = await this.fetchLTFCandles(symbol, ltfTimeframe, btStart, btEnd, backtestDays);
    
    // Build metadata for UI transparency
    const metadata: CandleFetchMetadata = {
      btStart,
      btStartISO: new Date(btStart).toISOString(),
      btEnd,
      btEndISO: new Date(btEnd).toISOString(),
      warmupStart,
      warmupStartISO: new Date(warmupStart).toISOString(),
      requiredCandles,
      actualCandles: {
        ltf: ltfResult.candles.length,
        tf1h: warmupCandles.tf1h.length,
        tf4h: warmupCandles.tf4h.length,
        tf1d: warmupCandles.tf1d.length
      }
    };
    
    console.log(`  Actual candles: LTF=${metadata.actualCandles.ltf}, 1h=${metadata.actualCandles.tf1h}, 4h=${metadata.actualCandles.tf4h}, 1d=${metadata.actualCandles.tf1d}`);
    
    // DATA_DEBUG: Validation logging
    const ltfFirst = ltfResult.candles.length > 0 ? ltfResult.candles[0].timestamp : 0;
    const ltfLast = ltfResult.candles.length > 0 ? ltfResult.candles[ltfResult.candles.length - 1].timestamp : 0;
    const warmup1hLast = warmupCandles.tf1h.length > 0 ? warmupCandles.tf1h[warmupCandles.tf1h.length - 1].timestamp : 0;
    console.log(`[DATA_DEBUG] preCacheForBacktest: BT_START=${new Date(btStart).toISOString()}, BT_END=${new Date(btEnd).toISOString()}`);
    console.log(`[DATA_DEBUG] LTF range: ${ltfFirst ? new Date(ltfFirst).toISOString() : 'N/A'} → ${ltfLast ? new Date(ltfLast).toISOString() : 'N/A'}`);
    console.log(`[DATA_DEBUG] Warmup 1h last: ${warmup1hLast ? new Date(warmup1hLast).toISOString() : 'N/A'}, ends before BT_START: ${warmup1hLast < btStart}`);
    console.log(`[DATA_DEBUG] LTF starts at/after BT_START: ${ltfFirst >= btStart}`);
    
    return {
      warmupCandles,
      ltfCandles: ltfResult.candles,
      backtestStartTime: btStart,
      backtestEndTime: btEnd,
      metadata,
      stats: {
        warmup: {
          fromDb: 0,
          fromApi: 0
        },
        ltf: {
          fromDb: ltfResult.fromDb,
          fromApi: ltfResult.fromApi
        },
        totalSaved: ltfResult.saved,
        totalPruned: ltfResult.pruned
      }
    };
  }
}
