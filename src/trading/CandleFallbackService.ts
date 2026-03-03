/**
 * CandleFallbackService.ts
 * 
 * Robust candle data fallback system for Confluence strategy.
 * Ensures continuous indicator calculations even when candle fetches fail.
 * 
 * Fallback Chain:
 * 1. DATABASE FIRST: Check SQLite for existing candles (initial backtest + live trading data)
 * 2. Primary: Retry exchange fetch with exponential backoff (1s, 2s, 4s)
 * 3. Secondary: Reconstruct from smaller timeframes (5m → 3m → 1m)
 * 4. Final: Use previous candle as temporary substitute
 * 
 * Features:
 * - Never stops trading due to missing data
 * - Full logging of all fallback triggers
 * - Alert system for consecutive failures
 * - Background retry for real data recovery
 * - DATABASE-FIRST approach: uses existing candles before fetching
 */

import { Exchange } from 'ccxt';
import { Logger } from '../utils/Logger';
import { db } from '../database/Database';

export interface OHLCV {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FallbackResult {
  candles: OHLCV[];
  method: 'primary' | 'retry' | 'reconstruct_5m' | 'reconstruct_3m' | 'reconstruct_1m' | 'previous_candle';
  attempts: number;
  reconstructedFrom?: string;
  warning?: string;
  error?: string;  // Specific error message from failed exchange fetch
}

export interface FallbackStats {
  symbol: string;
  timeframe: string;
  consecutiveFailures: number;
  lastFailureTime: number;
  lastSuccessTime: number;
  totalFallbacks: number;
  alertSent: boolean;
}

// Timeframe to milliseconds mapping
const TF_MS: Record<string, number> = {
  '1m': 60 * 1000,
  '3m': 3 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};

// Reconstruction mappings: target TF → source TF and count
const RECONSTRUCTION_MAP: Record<string, { source: string; count: number }[]> = {
  '15m': [
    { source: '5m', count: 3 },
    { source: '3m', count: 5 },
    { source: '1m', count: 15 },
  ],
  '1h': [
    { source: '15m', count: 4 },
    { source: '5m', count: 12 },
    { source: '3m', count: 20 },
    { source: '1m', count: 60 },
  ],
  '4h': [
    { source: '1h', count: 4 },
    { source: '15m', count: 16 },
    { source: '5m', count: 48 },
  ],
  '1d': [
    { source: '4h', count: 6 },
    { source: '1h', count: 24 },
    { source: '15m', count: 96 },
  ],
};

export class CandleFallbackService {
  private logger = Logger.getInstance();
  private stats: Map<string, FallbackStats> = new Map();
  private previousCandles: Map<string, OHLCV[]> = new Map();
  private backgroundRetryQueue: Map<string, NodeJS.Timeout> = new Map();
  
  // Alert callback - can be set externally for email/SMS integration
  private alertCallback?: (message: string, stats: FallbackStats) => void;
  
  // Alert threshold
  private readonly CONSECUTIVE_FAILURE_ALERT_THRESHOLD = 3;
  
  constructor() {
    this.logger.info('[CandleFallback] Service initialized');
  }
  
  /**
   * Set callback for alerts (email/SMS integration)
   */
  public setAlertCallback(callback: (message: string, stats: FallbackStats) => void): void {
    this.alertCallback = callback;
  }
  
  /**
   * Get stats key for a symbol/timeframe combination
   */
  private getStatsKey(symbol: string, timeframe: string): string {
    return `${symbol}:${timeframe}`;
  }
  
  /**
   * Get or create stats for a symbol/timeframe
   */
  private getStats(symbol: string, timeframe: string): FallbackStats {
    const key = this.getStatsKey(symbol, timeframe);
    if (!this.stats.has(key)) {
      this.stats.set(key, {
        symbol,
        timeframe,
        consecutiveFailures: 0,
        lastFailureTime: 0,
        lastSuccessTime: Date.now(),
        totalFallbacks: 0,
        alertSent: false,
      });
    }
    return this.stats.get(key)!;
  }
  
  /**
   * Record successful fetch - resets consecutive failure counter
   */
  private recordSuccess(symbol: string, timeframe: string): void {
    const stats = this.getStats(symbol, timeframe);
    stats.consecutiveFailures = 0;
    stats.lastSuccessTime = Date.now();
    stats.alertSent = false;
  }
  
  /**
   * Record failure and check if alert needed
   */
  private recordFailure(symbol: string, timeframe: string, method: string): void {
    const stats = this.getStats(symbol, timeframe);
    stats.consecutiveFailures++;
    stats.lastFailureTime = Date.now();
    stats.totalFallbacks++;
    
    this.logger.warn(`[CandleFallback] ${symbol} ${timeframe} failure #${stats.consecutiveFailures} - using ${method}`, {
      symbol,
      timeframe,
      consecutiveFailures: stats.consecutiveFailures,
      method,
    });
    
    // Check if we need to send an alert
    if (stats.consecutiveFailures >= this.CONSECUTIVE_FAILURE_ALERT_THRESHOLD && !stats.alertSent) {
      this.sendAlert(stats);
      stats.alertSent = true;
    }
  }
  
  /**
   * Send alert for consecutive failures
   */
  private sendAlert(stats: FallbackStats): void {
    const message = `⚠️ CANDLE FALLBACK ALERT: ${stats.symbol} ${stats.timeframe} has failed ${stats.consecutiveFailures} consecutive times. ` +
      `Using fallback data for indicator calculations. Last success: ${new Date(stats.lastSuccessTime).toISOString()}`;
    
    this.logger.error(`[CandleFallback] ALERT: ${message}`);
    console.error(`\n${'='.repeat(80)}\n${message}\n${'='.repeat(80)}\n`);
    
    if (this.alertCallback) {
      try {
        this.alertCallback(message, stats);
      } catch (err) {
        this.logger.error('[CandleFallback] Alert callback failed', err as Error);
      }
    }
  }
  
  /**
   * Sleep helper for exponential backoff
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  
  /**
   * Format symbol for CCXT exchange API calls
   * IDEMPOTENT: Safe to call multiple times on the same symbol
   * 
   * Canonical internal format: BASE/QUOTE (e.g., "CYBER/USDT")
   * Futures CCXT format: BASE/QUOTE:SETTLE (e.g., "CYBER/USDT:USDT")
   * Spot CCXT format: BASE/QUOTE (e.g., "CYBER/USDT")
   */
  private formatSymbol(symbol: string, marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'): string {
    if (!symbol) {
      this.logger.error('[CandleFallback] Invalid symbol: empty string');
      return symbol;
    }

    // Clean malformed symbols first (defensive)
    let cleaned = symbol.replace(/\/\/+/g, '/').replace(/:{2,}/g, ':');

    // Step 1: Normalize to canonical BASE/QUOTE format
    // Strip any existing futures suffix (:USDT, :USDC, etc.)
    let normalized = cleaned.split(':')[0];
    
    // If no slash, try to infer base/quote from common patterns
    if (!normalized.includes('/')) {
      if (normalized.endsWith('USDT')) {
        const base = normalized.slice(0, -4);
        normalized = `${base}/USDT`;
      } else if (normalized.endsWith('USDC')) {
        const base = normalized.slice(0, -4);
        normalized = `${base}/USDC`;
      } else if (normalized.endsWith('BUSD')) {
        const base = normalized.slice(0, -4);
        normalized = `${base}/BUSD`;
      } else {
        this.logger.warn(`[CandleFallback] Cannot parse symbol format: ${symbol}`);
        return symbol;
      }
    }

    // Step 2: Apply market-specific CCXT format
    if (marketType === 'Spot USDC') {
      // Convert USDT pairs to USDC for spot USDC market
      if (normalized.endsWith('/USDT')) {
        return normalized.replace('/USDT', '/USDC');
      }
      return normalized;
    } else if (marketType === 'Spot USDT') {
      return normalized;
    } else {
      // Futures USD-M: Add :USDT suffix
      if (normalized.endsWith('/USDT')) {
        return `${normalized}:USDT`;
      } else if (normalized.endsWith('/USDC')) {
        return `${normalized}:USDC`;
      } else {
        return `${normalized}:USDT`;
      }
    }
  }
  
  /**
   * Primary fetch with retry and exponential backoff
   */
  private async fetchWithRetry(
    exchange: Exchange,
    ccxtSymbol: string,
    timeframe: string,
    limit: number,
    maxRetries: number = 3
  ): Promise<{ candles: OHLCV[] | null; lastError: string | null }> {
    const backoffDelays = [1000, 2000, 4000]; // 1s, 2s, 4s
    let lastError: string | null = null;
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const raw = await exchange.fetchOHLCV(ccxtSymbol, timeframe, undefined, limit);
        
        if (raw && raw.length > 0) {
          return {
            candles: raw.map((c: any) => ({
              timestamp: c[0],
              open: c[1],
              high: c[2],
              low: c[3],
              close: c[4],
              volume: c[5],
            })),
            lastError: null,
          };
        }
      } catch (err) {
        lastError = (err as Error).message;
        
        // Check for invalid symbol errors - don't retry these
        const isInvalidSymbol = lastError.includes('does not have market symbol') || 
                                lastError.includes('market') && lastError.includes('not found');
        
        if (isInvalidSymbol) {
          this.logger.error(`[CandleFallback] Invalid symbol error for ${ccxtSymbol}: ${lastError}`);
          this.logger.error(`[CandleFallback] This is likely a symbol normalization bug. Check soldier symbol format.`);
          return { candles: null, lastError };
        }
        
        const delay = backoffDelays[attempt] || backoffDelays[backoffDelays.length - 1];
        this.logger.warn(`[CandleFallback] Fetch attempt ${attempt + 1}/${maxRetries + 1} failed for ${ccxtSymbol} ${timeframe}, retrying in ${delay}ms`, {
          error: lastError,
        });
        
        if (attempt < maxRetries) {
          await this.sleep(delay);
        }
      }
    }
    
    return { candles: null, lastError };
  }
  
  /**
   * Reconstruct candle from smaller timeframe candles
   * Uses volume-weighted average for OHLC where appropriate
   */
  private reconstructCandle(sourceCandles: OHLCV[], targetTimestamp: number): OHLCV {
    if (sourceCandles.length === 0) {
      throw new Error('Cannot reconstruct from empty candles');
    }
    
    // Sort by timestamp to ensure correct order
    const sorted = [...sourceCandles].sort((a, b) => a.timestamp - b.timestamp);
    
    const open = sorted[0].open;
    const close = sorted[sorted.length - 1].close;
    const high = Math.max(...sorted.map(c => c.high));
    const low = Math.min(...sorted.map(c => c.low));
    const volume = sorted.reduce((sum, c) => sum + c.volume, 0);
    
    return {
      timestamp: targetTimestamp,
      open,
      high,
      low,
      close,
      volume,
    };
  }
  
  /**
   * Attempt to reconstruct missing candles from smaller timeframes
   */
  private async reconstructFromSmallerTf(
    exchange: Exchange,
    ccxtSymbol: string,
    targetTf: string,
    neededCandles: number,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'
  ): Promise<{ candles: OHLCV[]; sourceTf: string } | null> {
    const reconstructionOptions = RECONSTRUCTION_MAP[targetTf];
    if (!reconstructionOptions) {
      this.logger.warn(`[CandleFallback] No reconstruction options for ${targetTf}`);
      return null;
    }
    
    const targetMs = TF_MS[targetTf];
    if (!targetMs) {
      this.logger.warn(`[CandleFallback] Unknown timeframe: ${targetTf}`);
      return null;
    }
    
    for (const option of reconstructionOptions) {
      const { source: sourceTf, count: candlesPerTarget } = option;
      const sourceLimit = neededCandles * candlesPerTarget + 10; // Extra buffer
      
      this.logger.info(`[CandleFallback] Attempting reconstruction: ${targetTf} from ${sourceTf} (${candlesPerTarget} per target)`);
      
      try {
        const sourceResult = await this.fetchWithRetry(exchange, ccxtSymbol, sourceTf, sourceLimit, 1);
        const sourceCandles = sourceResult.candles;
        
        if (!sourceCandles || sourceCandles.length < candlesPerTarget) {
          this.logger.warn(`[CandleFallback] Insufficient ${sourceTf} candles for reconstruction: ${sourceCandles?.length || 0}`);
          continue;
        }
        
        // Group source candles by target timeframe boundaries
        const sourceMs = TF_MS[sourceTf];
        const grouped: Map<number, OHLCV[]> = new Map();
        
        for (const candle of sourceCandles) {
          const targetBoundary = Math.floor(candle.timestamp / targetMs) * targetMs;
          if (!grouped.has(targetBoundary)) {
            grouped.set(targetBoundary, []);
          }
          grouped.get(targetBoundary)!.push(candle);
        }
        
        // Reconstruct target candles
        const reconstructed: OHLCV[] = [];
        const sortedBoundaries = Array.from(grouped.keys()).sort((a, b) => a - b);
        
        for (const boundary of sortedBoundaries) {
          const sourceGroup = grouped.get(boundary)!;
          // Only include complete candles (or near-complete for forming)
          if (sourceGroup.length >= Math.floor(candlesPerTarget * 0.8)) {
            reconstructed.push(this.reconstructCandle(sourceGroup, boundary));
          }
        }
        
        if (reconstructed.length >= neededCandles * 0.8) {
          this.logger.info(`[CandleFallback] Successfully reconstructed ${reconstructed.length} ${targetTf} candles from ${sourceTf}`);
          return { candles: reconstructed, sourceTf };
        }
        
        this.logger.warn(`[CandleFallback] Reconstruction yielded insufficient candles: ${reconstructed.length}`);
      } catch (err) {
        this.logger.warn(`[CandleFallback] Reconstruction from ${sourceTf} failed`, { error: (err as Error).message });
      }
    }
    
    return null;
  }
  
  /**
   * Get previous candles as final fallback
   */
  private getPreviousCandles(symbol: string, timeframe: string): OHLCV[] | null {
    const key = this.getStatsKey(symbol, timeframe);
    return this.previousCandles.get(key) || null;
  }
  
  /**
   * Store candles for future fallback use
   */
  private storePreviousCandles(symbol: string, timeframe: string, candles: OHLCV[]): void {
    const key = this.getStatsKey(symbol, timeframe);
    this.previousCandles.set(key, [...candles]);
  }
  
  /**
   * Schedule background retry to recover real data
   */
  private scheduleBackgroundRetry(
    symbol: string,
    timeframe: string,
    exchange: Exchange,
    ccxtSymbol: string,
    limit: number
  ): void {
    const key = this.getStatsKey(symbol, timeframe);
    
    // Clear any existing retry
    if (this.backgroundRetryQueue.has(key)) {
      clearTimeout(this.backgroundRetryQueue.get(key)!);
    }
    
    // Schedule retry in 30 seconds
    const timeout = setTimeout(async () => {
      this.backgroundRetryQueue.delete(key);
      
      try {
        const retryResult = await this.fetchWithRetry(exchange, ccxtSymbol, timeframe, limit, 2);
        if (retryResult.candles && retryResult.candles.length >= limit * 0.8) {
          this.logger.info(`[CandleFallback] Background retry SUCCESS for ${symbol} ${timeframe}`);
          this.storePreviousCandles(symbol, timeframe, retryResult.candles);
          this.recordSuccess(symbol, timeframe);
        } else {
          // Schedule another retry
          this.scheduleBackgroundRetry(symbol, timeframe, exchange, ccxtSymbol, limit);
        }
      } catch (err) {
        this.logger.warn(`[CandleFallback] Background retry failed for ${symbol} ${timeframe}`, {
          error: (err as Error).message,
        });
        // Schedule another retry
        this.scheduleBackgroundRetry(symbol, timeframe, exchange, ccxtSymbol, limit);
      }
    }, 30000);
    
    this.backgroundRetryQueue.set(key, timeout);
  }
  
  /**
   * Main entry point: Fetch candles with full fallback chain
   * CRITICAL: Always checks DATABASE FIRST before fetching from exchange
   */
  public async fetchCandlesWithFallback(
    symbol: string,
    timeframe: string,
    limit: number,
    exchange: Exchange,
    spotExchange: Exchange,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC' = 'Futures USD-M',
    confluenceMode: boolean = false
  ): Promise<FallbackResult> {
    const isSpot = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    const activeExchange = isSpot ? spotExchange : exchange;
    const ccxtSymbol = this.formatSymbol(symbol, marketType);
    
    // ========== STEP 0: CHECK DATABASE FIRST ==========
    // This is critical - we already have candles from initial backtest + live trading
    try {
      const dbCandleCount = db.getCandleCount(symbol, timeframe);
      console.log(`📊 [CandleFallback] DB check: ${symbol} ${timeframe} has ${dbCandleCount} candles in database (need ${limit})`);
      
      if (dbCandleCount >= limit * 0.8) {
        // Sufficient candles in DB - but check FRESHNESS before using
        const dbCandles = db.getCandles(symbol, timeframe, undefined, undefined, limit);
        
        if (dbCandles && dbCandles.length >= limit * 0.8) {
          // FRESHNESS VALIDATION: Ensure newest candle is not stale
          const newestCandleTime = dbCandles[dbCandles.length - 1].timestamp;
          const timeframeMs = TF_MS[timeframe] || 60 * 60 * 1000; // Default 1h
          const maxStaleMs = timeframeMs * 2; // Allow up to 2x timeframe age
          const ageMs = Date.now() - newestCandleTime;
          
          if (ageMs > maxStaleMs) {
            // DB candles are STALE - force exchange fetch
            const ageHours = (ageMs / (60 * 60 * 1000)).toFixed(1);
            console.log(`⚠️ [CandleFallback] Stale DB candles (${ageHours}h old, max ${(maxStaleMs / (60 * 60 * 1000)).toFixed(1)}h). Forcing Binance fetch for ${symbol} ${timeframe}`);
            // Fall through to exchange fetch below
          } else {
            // DB candles are fresh enough - use them
            console.log(`✅ [CandleFallback] Using ${dbCandles.length} candles from DATABASE for ${symbol} ${timeframe}`);
            
            const ohlcvCandles: OHLCV[] = dbCandles.map(c => ({
              timestamp: c.timestamp,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
            }));
            
            this.storePreviousCandles(symbol, timeframe, ohlcvCandles);
            this.recordSuccess(symbol, timeframe);
            
            return {
              candles: ohlcvCandles,
              method: 'primary', // DB is now primary source
              attempts: 1,
            };
          }
        }
      }
      
      // DB has some candles but not enough - we'll merge with exchange fetch
      if (dbCandleCount > 0) {
        console.log(`⚠️ [CandleFallback] DB has ${dbCandleCount} candles but need ${limit} - will fetch missing from exchange`);
      }
    } catch (dbErr) {
      this.logger.warn(`[CandleFallback] Database query failed for ${symbol} ${timeframe}`, { error: (dbErr as Error).message });
    }
    
    // ========== STEP 1: Exchange fetch with retry ==========
    console.log(`🔄 [CandleFallback] Fetching ${symbol} ${timeframe} from exchange (${limit} candles)`);
    
    const primaryResult = await this.fetchWithRetry(activeExchange, ccxtSymbol, timeframe, limit, 3);
    const primaryCandles = primaryResult.candles;
    const exchangeError = primaryResult.lastError;
    
    if (primaryCandles && primaryCandles.length >= limit * 0.8) {
      // Success! Store for future fallback and return
      this.storePreviousCandles(symbol, timeframe, primaryCandles);
      this.recordSuccess(symbol, timeframe);
      
      return {
        candles: primaryCandles,
        method: 'primary',
        attempts: 1,
      };
    }
    
    // Exchange fetch failed
    this.logger.warn(`[CandleFallback] Exchange fetch failed for ${symbol} ${timeframe} after retries`);
    
    // ═══════════════════════════════════════════════════════════════════════════
    // CONFLUENCE MODE: Do NOT return stale DB candles — return empty with error
    // Stale candles cause silent stalls in Confluence soldiers because the
    // dedup check sees already-processed timestamps and skips processing forever.
    // ═══════════════════════════════════════════════════════════════════════════
    if (confluenceMode) {
      const errorMsg = exchangeError || 'Exchange returned empty data after retries';
      this.recordFailure(symbol, timeframe, 'confluence_exchange_failure');
      console.error(`🚨 [CandleFallback] CONFLUENCE MODE: ${symbol} ${timeframe} — exchange fetch FAILED: ${errorMsg}`);
      
      return {
        candles: [],
        method: 'retry',
        attempts: 4,
        warning: `Exchange fetch FAILED — no stale fallback in Confluence mode`,
        error: errorMsg,
      };
    }
    
    // Non-confluence: Check if DB has ANY candles we can use
    try {
      const dbCandles = db.getCandles(symbol, timeframe);
      if (dbCandles && dbCandles.length > 0) {
        console.log(`🛡️ [CandleFallback] Exchange failed but DB has ${dbCandles.length} candles for ${symbol} ${timeframe} - using DB`);
        
        const ohlcvCandles: OHLCV[] = dbCandles.map(c => ({
          timestamp: c.timestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        }));
        
        this.storePreviousCandles(symbol, timeframe, ohlcvCandles);
        this.recordFailure(symbol, timeframe, 'db_stale_fallback');
        
        // Schedule background retry to recover real data
        this.scheduleBackgroundRetry(symbol, timeframe, activeExchange, ccxtSymbol, limit);
        
        return {
          candles: ohlcvCandles,
          method: 'retry',
          attempts: 4,
          warning: `Exchange fetch FAILED after retries — using ${ohlcvCandles.length} stale DB candles`,
          error: exchangeError || undefined,
        };
      }
    } catch (dbErr) {
      this.logger.warn(`[CandleFallback] DB fallback query failed`, { error: (dbErr as Error).message });
    }
    
    // ========== STEP 2: Try reconstruction from smaller timeframes ==========
    const reconstructed = await this.reconstructFromSmallerTf(
      activeExchange,
      ccxtSymbol,
      timeframe,
      limit,
      marketType
    );
    
    if (reconstructed) {
      this.storePreviousCandles(symbol, timeframe, reconstructed.candles);
      this.recordFailure(symbol, timeframe, `reconstruct_${reconstructed.sourceTf}`);
      
      // Schedule background retry to get real data
      this.scheduleBackgroundRetry(symbol, timeframe, activeExchange, ccxtSymbol, limit);
      
      return {
        candles: reconstructed.candles,
        method: `reconstruct_${reconstructed.sourceTf}` as any,
        attempts: 4, // 3 retries + 1 reconstruction
        reconstructedFrom: reconstructed.sourceTf,
        warning: `Candles reconstructed from ${reconstructed.sourceTf} data`,
      };
    }
    
    // Step 3: Final fallback - use previous candles
    const previousCandles = this.getPreviousCandles(symbol, timeframe);
    
    if (previousCandles && previousCandles.length > 0) {
      this.recordFailure(symbol, timeframe, 'previous_candle');
      
      // Schedule background retry
      this.scheduleBackgroundRetry(symbol, timeframe, activeExchange, ccxtSymbol, limit);
      
      // Update the last candle's close to approximate current price if we have partial data
      const updatedCandles = [...previousCandles];
      if (primaryCandles && primaryCandles.length > 0) {
        // Use whatever partial data we got to update the forming candle
        const latestPartial = primaryCandles[primaryCandles.length - 1];
        updatedCandles[updatedCandles.length - 1] = {
          ...updatedCandles[updatedCandles.length - 1],
          close: latestPartial.close,
          high: Math.max(updatedCandles[updatedCandles.length - 1].high, latestPartial.high),
          low: Math.min(updatedCandles[updatedCandles.length - 1].low, latestPartial.low),
        };
      }
      
      this.logger.warn(`[CandleFallback] Using previous candles for ${symbol} ${timeframe}`, {
        candleCount: updatedCandles.length,
        oldestTimestamp: new Date(updatedCandles[0].timestamp).toISOString(),
        newestTimestamp: new Date(updatedCandles[updatedCandles.length - 1].timestamp).toISOString(),
      });
      
      return {
        candles: updatedCandles,
        method: 'previous_candle',
        attempts: 4,
        warning: `Using previous candle data as fallback - real data unavailable`,
      };
    }
    
    // Complete failure - no fallback available
    this.logger.error(`[CandleFallback] COMPLETE FAILURE for ${symbol} ${timeframe} - no fallback data available`);
    this.recordFailure(symbol, timeframe, 'complete_failure');
    
    return {
      candles: [],
      method: 'previous_candle',
      attempts: 4,
      warning: 'CRITICAL: No candle data available and no fallback possible',
      error: exchangeError || 'All fetch methods exhausted',
    };
  }
  
  /**
   * Get all stats for monitoring
   */
  public getAllStats(): Map<string, FallbackStats> {
    return new Map(this.stats);
  }
  
  /**
   * Get stats for a specific symbol/timeframe
   */
  public getStatsFor(symbol: string, timeframe: string): FallbackStats | null {
    return this.stats.get(this.getStatsKey(symbol, timeframe)) || null;
  }
  
  /**
   * Clear all background retries (for shutdown)
   */
  public shutdown(): void {
    for (const timeout of this.backgroundRetryQueue.values()) {
      clearTimeout(timeout);
    }
    this.backgroundRetryQueue.clear();
    this.logger.info('[CandleFallback] Service shutdown complete');
  }
}

// Singleton instance
let instance: CandleFallbackService | null = null;

export function getCandleFallbackService(): CandleFallbackService {
  if (!instance) {
    instance = new CandleFallbackService();
  }
  return instance;
}
