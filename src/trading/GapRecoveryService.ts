/**
 * GapRecoveryService - Startup Gap Filling System
 * 
 * Recovers missed candle data after server downtime for Confluence soldiers.
 * 
 * Key Features:
 * - Detects gaps between last stored candle and current time
 * - Fetches ALL missing candles from exchange (check interval + HTF)
 * - Processes candles chronologically with full indicator calculations
 * - Generates signals and executes trades as if real-time
 * - Handles exchange rate limits with retry logic
 * - Provides comprehensive logging and UI status updates
 */

import { Exchange } from 'ccxt';
import { OHLCV } from '../types';
import { db } from '../database/Database';
import { EventEmitter } from 'events';

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

export interface GapInfo {
  timeframe: string;
  lastProcessedTimestamp: number;
  currentTimestamp: number;
  gapDurationMs: number;
  missingCandleCount: number;
  gapDurationFormatted: string;
}

export interface RecoveryProgress {
  soldierId: string;
  symbol: string;
  status: 'DETECTING' | 'FETCHING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  gaps: GapInfo[];
  totalMissingCandles: number;
  recoveredCandles: number;
  processedCandles: number;
  signalsGenerated: number;
  tradesExecuted: number;
  startTime: number;
  endTime?: number;
  error?: string;
}

export interface RecoveryResult {
  soldierId: string;
  symbol: string;
  success: boolean;
  gaps: GapInfo[];
  totalRecovered: number;
  totalProcessed: number;
  signalsGenerated: number;
  tradesExecuted: number;
  durationMs: number;
  error?: string;
}

export interface GapRecoveryConfig {
  maxGapHours: number;           // Maximum gap to recover (default: 72h)
  maxCandlesPerRequest: number;  // Exchange limit per request (default: 1000)
  rateLimitDelayMs: number;      // Delay between API calls (default: 100ms)
  retryAttempts: number;         // Number of retries on failure (default: 3)
  retryDelayMs: number;          // Delay between retries (default: 1000ms)
}

export interface RecoveryRunOptions {
  currentTimestamp?: number;
}

// Timeframe info for gap calculations
interface TimeframeInfo {
  tf: string;
  ms: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// SERVICE
// ═══════════════════════════════════════════════════════════════════════════

export class GapRecoveryService extends EventEmitter {
  private exchange: Exchange;
  private spotExchange: Exchange;
  private config: GapRecoveryConfig;
  private activeRecoveries: Map<string, RecoveryProgress> = new Map();

  // Timeframe to milliseconds mapping
  private readonly TF_MS: Record<string, number> = {
    '1m': 60 * 1000,
    '3m': 3 * 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '2h': 2 * 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '6h': 6 * 60 * 60 * 1000,
    '8h': 8 * 60 * 60 * 1000,
    '12h': 12 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
    '3d': 3 * 24 * 60 * 60 * 1000,
    '1w': 7 * 24 * 60 * 60 * 1000,
  };

  constructor(
    exchange: Exchange,
    spotExchange: Exchange,
    config?: Partial<GapRecoveryConfig>
  ) {
    super();
    this.exchange = exchange;
    this.spotExchange = spotExchange;
    this.config = {
      maxGapHours: 168,
      maxCandlesPerRequest: 1000,
      rateLimitDelayMs: 100,
      retryAttempts: 3,
      retryDelayMs: 1000,
      ...config,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PUBLIC API
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Detect gaps for a Confluence soldier
   * Returns gap information for all timeframes (check interval + HTF)
   */
  public detectGaps(
    soldierId: string,
    symbol: string,
    lastProcessedTimestamp: number | null,
    checkIntervalTf: string,
    tfCombination: string,
    currentTimestamp?: number
  ): GapInfo[] {
    const gaps: GapInfo[] = [];
    const now = currentTimestamp ?? Date.now();

    if (!lastProcessedTimestamp) {
      console.log(`📊 [GAP RECOVERY] ${soldierId.slice(-8)} | No last processed timestamp - fresh start`);
      return gaps;
    }

    // Get all timeframes to check
    const timeframes = this.getRequiredTimeframes(checkIntervalTf, tfCombination);

    for (const { tf, ms } of timeframes) {
      const gapMs = now - lastProcessedTimestamp;
      const missingCandles = Math.floor(gapMs / ms);

      // Only report if more than 1 candle is missing
      if (missingCandles > 1) {
        gaps.push({
          timeframe: tf,
          lastProcessedTimestamp,
          currentTimestamp: now,
          gapDurationMs: gapMs,
          missingCandleCount: missingCandles,
          gapDurationFormatted: this.formatDuration(gapMs),
        });
      }
    }

    return gaps;
  }

  /**
   * Execute full gap recovery for a Confluence soldier
   * Fetches all missing candles, processes them chronologically, and executes signals
   */
  public async recoverGaps(
    soldierId: string,
    symbol: string,
    lastProcessedTimestamp: number,
    checkIntervalTf: string,
    tfCombination: string,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC',
    processCandle: (candles: Map<string, OHLCV[]>, timestamp: number) => Promise<{ signal: string; trade: boolean }>,
    options: RecoveryRunOptions = {}
  ): Promise<RecoveryResult> {
    const startTime = Date.now();
    const recoveryNow = options.currentTimestamp ?? Date.now();
    const progress: RecoveryProgress = {
      soldierId,
      symbol,
      status: 'DETECTING',
      gaps: [],
      totalMissingCandles: 0,
      recoveredCandles: 0,
      processedCandles: 0,
      signalsGenerated: 0,
      tradesExecuted: 0,
      startTime,
    };

    this.activeRecoveries.set(soldierId, progress);
    this.emitProgress(progress);

    try {
      // Step 1: Detect gaps
      console.log('');
      console.log('╔═══════════════════════════════════════════════════════════════════════╗');
      console.log(`║  🔄 GAP RECOVERY STARTING: ${symbol}`);
      console.log('╚═══════════════════════════════════════════════════════════════════════╝');

      const gaps = this.detectGaps(
        soldierId,
        symbol,
        lastProcessedTimestamp,
        checkIntervalTf,
        tfCombination,
        recoveryNow
      );
      progress.gaps = gaps;

      if (gaps.length === 0) {
        console.log(`   ✅ No gaps detected - soldier is up to date`);
        progress.status = 'COMPLETED';
        progress.endTime = Date.now();
        this.emitProgress(progress);
        return this.createResult(progress, true);
      }

      // Log detected gaps
      for (const gap of gaps) {
        console.log(`   📊 ${gap.timeframe}: ${gap.missingCandleCount} candles missing (${gap.gapDurationFormatted})`);
        progress.totalMissingCandles += gap.missingCandleCount;
      }

      // Check if gap exceeds maximum
      const maxGapMs = this.config.maxGapHours * 60 * 60 * 1000;
      const largestGap = Math.max(...gaps.map(g => g.gapDurationMs));
      if (largestGap > maxGapMs) {
        console.warn(`   ⚠️ Gap exceeds maximum (${this.formatDuration(largestGap)} > ${this.config.maxGapHours}h)`);
        console.warn(`   ⚠️ Will recover only the most recent ${this.config.maxGapHours} hours`);
      }

      // Step 2: Fetch missing candles for all timeframes
      progress.status = 'FETCHING';
      this.emitProgress(progress);

      const timeframes = this.getRequiredTimeframes(checkIntervalTf, tfCombination);
      const candlesByTimeframe = new Map<string, OHLCV[]>();

      console.log('');
      console.log(`   📡 Fetching missing candles from exchange...`);

      for (const { tf, ms } of timeframes) {
        const startFetchTime = Math.max(
          lastProcessedTimestamp + ms,
          recoveryNow - maxGapMs
        );
        
        console.log(`   📡 Fetching ${tf}...`);
        const candles = await this.fetchCandlesInRange(
          symbol,
          tf,
          startFetchTime,
          recoveryNow,
          marketType,
          recoveryNow
        );

        if (candles.length > 0) {
          candlesByTimeframe.set(tf, candles);
          progress.recoveredCandles += candles.length;
          console.log(`   ✅ ${tf}: ${candles.length} candles recovered`);

          // Store in SQLite for persistence
          db.saveCandles(symbol, tf, candles, 5000);
        } else {
          console.log(`   ⚠️ ${tf}: No candles available`);
        }

        this.emitProgress(progress);
      }

      // Step 3: Process candles chronologically
      progress.status = 'PROCESSING';
      this.emitProgress(progress);

      console.log('');
      console.log(`   🔄 Processing ${progress.recoveredCandles} candles chronologically...`);

      // Get all unique timestamps from check interval candles
      const checkCandles = candlesByTimeframe.get(checkIntervalTf) || [];
      
      if (checkCandles.length === 0) {
        console.log(`   ⚠️ No check interval candles to process`);
        progress.status = 'COMPLETED';
        progress.endTime = Date.now();
        this.emitProgress(progress);
        return this.createResult(progress, true);
      }

      // Sort by timestamp (oldest first)
      const sortedCandles = [...checkCandles].sort((a, b) => a.timestamp - b.timestamp);

      // Process each candle
      let lastLogTime = 0;
      for (let i = 0; i < sortedCandles.length; i++) {
        const candle = sortedCandles[i];
        
        // Build candle snapshot for this timestamp
        const candleSnapshot = this.buildCandleSnapshot(
          candlesByTimeframe,
          candle.timestamp,
          timeframes
        );

        // Process through the provided callback
        try {
          const result = await processCandle(candleSnapshot, candle.timestamp);
          progress.processedCandles++;

          if (result.signal !== 'None' && result.signal !== 'HOLD') {
            progress.signalsGenerated++;
          }
          if (result.trade) {
            progress.tradesExecuted++;
          }

          // Log progress every 10 candles or 5 seconds
          const now = Date.now();
          if (i % 10 === 0 || now - lastLogTime > 5000) {
            const pct = ((i + 1) / sortedCandles.length * 100).toFixed(0);
            console.log(`   🔄 Progress: ${i + 1}/${sortedCandles.length} (${pct}%) | Signals: ${progress.signalsGenerated} | Trades: ${progress.tradesExecuted}`);
            lastLogTime = now;
            this.emitProgress(progress);
          }
        } catch (err) {
          console.error(`   ❌ Error processing candle at ${new Date(candle.timestamp).toISOString()}:`, err);
        }
      }

      // Step 4: Complete
      progress.status = 'COMPLETED';
      progress.endTime = Date.now();
      this.emitProgress(progress);

      const duration = progress.endTime - progress.startTime;
      console.log('');
      console.log('╔═══════════════════════════════════════════════════════════════════════╗');
      console.log(`║  ✅ GAP RECOVERY COMPLETE: ${symbol}`);
      console.log('╠═══════════════════════════════════════════════════════════════════════╣');
      console.log(`║  Duration: ${this.formatDuration(duration)}`);
      console.log(`║  Candles Recovered: ${progress.recoveredCandles}`);
      console.log(`║  Candles Processed: ${progress.processedCandles}`);
      console.log(`║  Signals Generated: ${progress.signalsGenerated}`);
      console.log(`║  Trades Executed: ${progress.tradesExecuted}`);
      console.log('╚═══════════════════════════════════════════════════════════════════════╝');
      console.log('');

      return this.createResult(progress, true);

    } catch (error: any) {
      progress.status = 'FAILED';
      progress.error = error.message;
      progress.endTime = Date.now();
      this.emitProgress(progress);

      console.error(`❌ [GAP RECOVERY] ${soldierId.slice(-8)} | Failed: ${error.message}`);
      return this.createResult(progress, false, error.message);
    } finally {
      this.activeRecoveries.delete(soldierId);
    }
  }

  /**
   * Get current recovery progress for a soldier
   */
  public getProgress(soldierId: string): RecoveryProgress | null {
    return this.activeRecoveries.get(soldierId) || null;
  }

  /**
   * Check if a soldier is currently recovering
   */
  public isRecovering(soldierId: string): boolean {
    return this.activeRecoveries.has(soldierId);
  }

  /**
   * Get status text for UI display
   */
  public getStatusText(progress: RecoveryProgress): string {
    switch (progress.status) {
      case 'DETECTING':
        return `🔍 Detecting gaps...`;
      case 'FETCHING':
        return `📡 Fetching ${progress.totalMissingCandles} missing candles...`;
      case 'PROCESSING':
        const pct = progress.totalMissingCandles > 0 
          ? ((progress.processedCandles / progress.recoveredCandles) * 100).toFixed(0)
          : '0';
        return `🔄 Processing: ${progress.processedCandles}/${progress.recoveredCandles} (${pct}%)`;
      case 'COMPLETED':
        return `✅ RECOVERED ${progress.recoveredCandles} CANDLES (${this.formatDuration(progress.gaps[0]?.gapDurationMs || 0)} downtime)`;
      case 'FAILED':
        return `❌ Recovery failed: ${progress.error}`;
      default:
        return 'Unknown status';
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PRIVATE METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get all required timeframes for a Confluence soldier
   */
  private getRequiredTimeframes(checkIntervalTf: string, tfCombination: string): TimeframeInfo[] {
    const timeframes: TimeframeInfo[] = [];
    const checkMs = this.TF_MS[checkIntervalTf] || 60 * 60 * 1000;

    // Always include check interval
    timeframes.push({ tf: checkIntervalTf, ms: checkMs });

    // Add HTF based on tfCombination
    if (tfCombination.includes('1h') && checkIntervalTf !== '1h') {
      timeframes.push({ tf: '1h', ms: this.TF_MS['1h'] });
    }
    if (tfCombination.includes('4h')) {
      timeframes.push({ tf: '4h', ms: this.TF_MS['4h'] });
    }
    if (tfCombination.includes('1d')) {
      timeframes.push({ tf: '1d', ms: this.TF_MS['1d'] });
    }

    return timeframes;
  }

  /**
   * Fetch candles within a time range with retry logic
   */
  private async fetchCandlesInRange(
    symbol: string,
    timeframe: string,
    startTime: number,
    endTime: number,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC',
    referenceNow: number = Date.now()
  ): Promise<OHLCV[]> {
    const allCandles: OHLCV[] = [];
    const tfMs = this.TF_MS[timeframe] || 60 * 60 * 1000;
    const maxBarsPerRequest = this.config.maxCandlesPerRequest;

    // Determine exchange client and symbol format
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    let ccxtSymbol: string;
    let exchangeClient: Exchange;

    if (isSpotMarket) {
      if (marketType === 'Spot USDC') {
        ccxtSymbol = symbol.includes('/') ? symbol : 
          symbol.endsWith('USDC') ? symbol.replace('USDC', '/USDC') : symbol.replace('USDT', '/USDC');
      } else {
        ccxtSymbol = symbol.includes('/') ? symbol : symbol.replace('USDT', '/USDT');
      }
      exchangeClient = this.spotExchange;
    } else {
      ccxtSymbol = symbol.replace('USDT', '/USDT:USDT');
      exchangeClient = this.exchange;
    }

    let currentStart = startTime;
    let pageCount = 0;
    const maxPages = 50; // Safety limit

    while (currentStart < endTime && pageCount < maxPages) {
      pageCount++;

      for (let attempt = 1; attempt <= this.config.retryAttempts; attempt++) {
        try {
          const raw = await exchangeClient.fetchOHLCV(
            ccxtSymbol,
            timeframe,
            currentStart,
            maxBarsPerRequest
          );

          if (!raw || raw.length === 0) {
            // No more data available
            return this.deduplicateCandles(allCandles);
          }

          const candles: OHLCV[] = raw.map((c: any) => ({
            timestamp: c[0],
            open: c[1],
            high: c[2],
            low: c[3],
            close: c[4],
            volume: c[5],
          }));

          // Filter to only include closed candles within range
          const currentCandleStart = Math.floor(referenceNow / tfMs) * tfMs;
          const filtered = candles.filter(
            c => c.timestamp >= startTime && 
                 c.timestamp <= endTime && 
                 c.timestamp < currentCandleStart  // Exclude forming candle
          );
          allCandles.push(...filtered);

          // Move to next page
          const lastTs = candles[candles.length - 1].timestamp;
          currentStart = lastTs + tfMs;

          // Rate limit delay
          await this.delay(this.config.rateLimitDelayMs);
          break; // Success, exit retry loop

        } catch (err: any) {
          if (attempt === this.config.retryAttempts) {
            console.error(`   ❌ Failed to fetch ${timeframe} after ${attempt} attempts: ${err.message}`);
            return this.deduplicateCandles(allCandles);
          }
          console.warn(`   ⚠️ Retry ${attempt}/${this.config.retryAttempts} for ${timeframe}: ${err.message}`);
          await this.delay(this.config.retryDelayMs * attempt);
        }
      }
    }

    return this.deduplicateCandles(allCandles);
  }

  /**
   * Build a snapshot of candles for all timeframes at a given timestamp
   * Returns the most recent closed candle for each timeframe up to the given timestamp
   */
  private buildCandleSnapshot(
    candlesByTimeframe: Map<string, OHLCV[]>,
    timestamp: number,
    timeframes: TimeframeInfo[]
  ): Map<string, OHLCV[]> {
    const snapshot = new Map<string, OHLCV[]>();

    for (const { tf, ms } of timeframes) {
      const allCandles = candlesByTimeframe.get(tf) || [];
      
      // Get all candles up to and including this timestamp
      const relevantCandles = allCandles.filter(c => c.timestamp <= timestamp);
      
      // Sort by timestamp
      relevantCandles.sort((a, b) => a.timestamp - b.timestamp);
      
      snapshot.set(tf, relevantCandles);
    }

    return snapshot;
  }

  /**
   * Deduplicate candles by timestamp
   */
  private deduplicateCandles(candles: OHLCV[]): OHLCV[] {
    const uniqueMap = new Map<number, OHLCV>();
    for (const candle of candles) {
      uniqueMap.set(candle.timestamp, candle);
    }
    return Array.from(uniqueMap.values()).sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Format duration in human-readable form
   */
  private formatDuration(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) {
      return `${days}d ${hours % 24}h`;
    }
    if (hours > 0) {
      return `${hours}h ${minutes % 60}m`;
    }
    if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    }
    return `${seconds}s`;
  }

  /**
   * Create result object from progress
   */
  private createResult(progress: RecoveryProgress, success: boolean, error?: string): RecoveryResult {
    return {
      soldierId: progress.soldierId,
      symbol: progress.symbol,
      success,
      gaps: progress.gaps,
      totalRecovered: progress.recoveredCandles,
      totalProcessed: progress.processedCandles,
      signalsGenerated: progress.signalsGenerated,
      tradesExecuted: progress.tradesExecuted,
      durationMs: (progress.endTime || Date.now()) - progress.startTime,
      error,
    };
  }

  /**
   * Emit progress event
   */
  private emitProgress(progress: RecoveryProgress): void {
    this.emit('progress', {
      ...progress,
      statusText: this.getStatusText(progress),
    });
  }

  /**
   * Simple delay helper
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

export default GapRecoveryService;
