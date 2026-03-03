/**
 * PulseHunter Scanner Service
 * 
 * Detects market attention events and populates watchlist:
 * - Top gainers (24h % change)
 * - Volume spikes (ratio vs 20-period avg)
 * - Updates watch_state with setupScore
 * 
 * Phase 1: Runs independently, no trading logic
 */

import { Logger } from '../utils/Logger';
import { db } from '../database/Database';
import { MomentumScannerV2, TopGainer } from './MomentumScannerV2';

export interface AttentionEvent {
  symbol: string;
  eventType: 'TOP_GAINER' | 'VOLUME_SPIKE';
  timestamp: number;
  change24h?: number;
  volumeRatio?: number;
}

export interface WatchState {
  symbol: string;
  state: 'ACTIVE' | 'WARM' | 'DORMANT' | 'ARCHIVE';
  strategyMode: string;
  claimedBy: string | null;
  setupScore: number;
  cyclePhase: string | null;
  lastTradeTimestamp: number | null;
  lastUpdateTimestamp: number;
}

export interface ScannerConfig {
  topN: number;
  minVolume24h: number;
  volumeLookbackPeriods: number;
  scanIntervalMs: number;
}

export class PulseHunterScanner {
  private logger = Logger.getInstance();
  private momentumScanner: MomentumScannerV2;
  private config: ScannerConfig;
  private isRunning = false;
  private scanTimer: NodeJS.Timeout | null = null;
  private lastScanTime = 0;

  constructor(momentumScanner: MomentumScannerV2, config: Partial<ScannerConfig> = {}) {
    this.momentumScanner = momentumScanner;
    this.config = {
      topN: config.topN || 10,
      minVolume24h: config.minVolume24h || 1_000_000,
      volumeLookbackPeriods: config.volumeLookbackPeriods || 20,
      scanIntervalMs: config.scanIntervalMs || 300_000, // 5 minutes default
    };
  }

  /**
   * Start periodic scanning
   */
  public start(): void {
    if (this.isRunning) {
      this.logger.warn('[PulseHunterScanner] Already running');
      return;
    }

    this.isRunning = true;
    this.logger.info(`[PulseHunterScanner] Starting - scan interval: ${this.config.scanIntervalMs / 1000}s, top ${this.config.topN} gainers`);

    // Run first scan immediately
    this.runScan().catch(err => {
      this.logger.error('[PulseHunterScanner] Initial scan failed:', err as Error);
    });

    // Schedule periodic scans
    this.scanTimer = setInterval(() => {
      this.runScan().catch(err => {
        this.logger.error('[PulseHunterScanner] Periodic scan failed:', err as Error);
      });
    }, this.config.scanIntervalMs);
  }

  /**
   * Stop periodic scanning
   */
  public stop(): void {
    if (!this.isRunning) return;

    this.isRunning = false;
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    this.logger.info('[PulseHunterScanner] Stopped');
  }

  /**
   * Run a single scan cycle
   */
  public async runScan(): Promise<void> {
    const startTime = Date.now();
    this.logger.info('[PulseHunterScanner] Starting scan cycle...');

    try {
      // Step 1: Get top gainers from momentum scanner
      const scanResult = await this.momentumScanner.scan({
        topN: this.config.topN,
        minVolume24h: this.config.minVolume24h,
        excludeStablecoins: true,
      });

      if (!scanResult.topGainers || scanResult.topGainers.length === 0) {
        this.logger.warn('[PulseHunterScanner] No top gainers found');
        return;
      }

      this.logger.info(`[PulseHunterScanner] Found ${scanResult.topGainers.length} top gainers`);

      // Step 2: Process each gainer
      const timestamp = Date.now();
      const events: AttentionEvent[] = [];
      const watchStateUpdates: WatchState[] = [];

      for (const gainer of scanResult.topGainers) {
        // Create attention event
        const event: AttentionEvent = {
          symbol: gainer.symbol,
          eventType: 'TOP_GAINER',
          timestamp,
          change24h: gainer.changePercent24h,
          volumeRatio: this.calculateVolumeRatio(gainer),
        };
        events.push(event);

        // Calculate setup score (0-100)
        const setupScore = this.calculateSetupScore(gainer, scanResult.topGainers);

        // Create/update watch state
        const watchState: WatchState = {
          symbol: gainer.symbol,
          state: 'ACTIVE',
          strategyMode: 'pulsehunter',
          claimedBy: null,
          setupScore,
          cyclePhase: null,
          lastTradeTimestamp: null,
          lastUpdateTimestamp: timestamp,
        };
        watchStateUpdates.push(watchState);
      }

      // Step 3: Write to database
      await this.writeAttentionEvents(events);
      await this.updateWatchStates(watchStateUpdates);

      const duration = Date.now() - startTime;
      this.lastScanTime = Date.now();
      this.logger.info(`[PulseHunterScanner] Scan complete - ${events.length} events, ${watchStateUpdates.length} watch states updated (${duration}ms)`);

    } catch (error: any) {
      this.logger.error('[PulseHunterScanner] Scan error:', error);
      throw error;
    }
  }

  /**
   * Calculate volume ratio (simplified - using 24h volume vs min threshold)
   * In production, this would compare to rolling 20-period average
   */
  private calculateVolumeRatio(gainer: TopGainer): number {
    // Simplified: ratio of current volume to minimum threshold
    // Real implementation would fetch historical volume and compute rolling avg
    const ratio = gainer.volume24h / this.config.minVolume24h;
    return Math.min(ratio, 10); // Cap at 10x
  }

  /**
   * Calculate setup score (0-100) based on rank and volume
   */
  private calculateSetupScore(gainer: TopGainer, allGainers: TopGainer[]): number {
    // Component 1: Rank-based score (50 points max)
    const rank = allGainers.indexOf(gainer) + 1;
    const rankScore = Math.max(0, 50 - (rank - 1) * 5); // Top = 50, decreases by 5 per rank

    // Component 2: Volume ratio score (50 points max)
    const volumeRatio = this.calculateVolumeRatio(gainer);
    const volumeScore = Math.min(50, volumeRatio * 5); // 1x = 5pts, 10x = 50pts

    // Total score (0-100)
    const totalScore = Math.min(100, rankScore + volumeScore);

    return Math.round(totalScore);
  }

  /**
   * Write attention events to database
   */
  private async writeAttentionEvents(events: AttentionEvent[]): Promise<void> {
    const database = db.getDatabase();
    const stmt = database.prepare(`
      INSERT INTO attention_events (symbol, eventType, timestamp, change24h, volumeRatio)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const event of events) {
      try {
        stmt.run(
          event.symbol,
          event.eventType,
          event.timestamp,
          event.change24h || null,
          event.volumeRatio || null
        );
      } catch (err) {
        this.logger.error(`[PulseHunterScanner] Failed to write event for ${event.symbol}:`, err as Error);
      }
    }
  }

  /**
   * Update watch states (INSERT or UPDATE)
   */
  private async updateWatchStates(states: WatchState[]): Promise<void> {
    const database = db.getDatabase();
    
    // Use INSERT OR REPLACE to update existing or create new
    const stmt = database.prepare(`
      INSERT INTO watch_state (symbol, state, strategyMode, claimedBy, setupScore, cyclePhase, lastTradeTimestamp, lastUpdateTimestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        setupScore = excluded.setupScore,
        lastUpdateTimestamp = excluded.lastUpdateTimestamp,
        state = CASE WHEN claimedBy IS NULL THEN excluded.state ELSE state END
    `);

    for (const state of states) {
      try {
        stmt.run(
          state.symbol,
          state.state,
          state.strategyMode,
          state.claimedBy,
          state.setupScore,
          state.cyclePhase,
          state.lastTradeTimestamp,
          state.lastUpdateTimestamp
        );
      } catch (err) {
        this.logger.error(`[PulseHunterScanner] Failed to update watch state for ${state.symbol}:`, err as Error);
      }
    }
  }

  /**
   * Get current watch states
   */
  public getWatchStates(state?: 'ACTIVE' | 'WARM' | 'DORMANT'): WatchState[] {
    const database = db.getDatabase();
    let query = 'SELECT * FROM watch_state WHERE strategyMode = ?';
    const params: any[] = ['pulsehunter'];

    if (state) {
      query += ' AND state = ?';
      params.push(state);
    }

    query += ' ORDER BY setupScore DESC';

    return database.prepare(query).all(...params) as WatchState[];
  }

  /**
   * Get recent attention events
   */
  public getRecentEvents(limit = 50): AttentionEvent[] {
    const database = db.getDatabase();
    return database.prepare(`
      SELECT symbol, eventType, timestamp, change24h, volumeRatio
      FROM attention_events
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(limit) as AttentionEvent[];
  }

  /**
   * Get last scan time
   */
  public getLastScanTime(): number {
    return this.lastScanTime;
  }

  /**
   * Check if scanner is running
   */
  public isActive(): boolean {
    return this.isRunning;
  }
}
