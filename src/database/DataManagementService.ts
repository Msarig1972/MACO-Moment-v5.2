/**
 * DataManagementService.ts
 * 
 * Complete data management system with safety-first cleanup operations.
 * 
 * Features:
 * 1. Backtest Results Management - Delete old results, keep top 10 for 7 days, never delete in-use strategies
 * 2. Candle Data Management - Smart relevance-based cleanup, not time-based
 * 3. Warmup Data Management - Reference counting, preserve active data
 * 4. Safety guardrails - Always check if data is in use before deletion
 */

import Database from 'better-sqlite3';
import { Logger } from '../utils/Logger';
import { DatabaseManager } from './Database';
import { BacktestResultsDB } from './BacktestResultsDB';

// Time constants
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface CleanupResult {
  success: boolean;
  deleted: number;
  skipped: number;
  errors: string[];
  warnings: string[];
  details?: any;
}

export interface DataStats {
  backtestSessions: number;
  backtestResults: number;
  oldBacktestSessions: number;
  top10Sessions: number;
  inUseStrategies: number;
  candleSymbols: number;
  totalCandles: number;
  unusedCandleSymbols: number;
  activeSoldierSymbols: string[];
  databaseSizeBytes: number;
  databaseSizeMB: number;
}

export interface InUseStrategy {
  soldierId: string;
  soldierName: string;
  symbol: string;
  mode: 'live' | 'paper';
  status: string;
  strategyJson: string;
  tfCombination?: string;
  smoothingLength?: number;
  useMacdFilter?: boolean;
  slType?: string;
  tpType?: string;
}

export class DataManagementService {
  private db: Database.Database;
  private dbManager: DatabaseManager;
  private backtestDb: BacktestResultsDB;
  private logger: Logger;

  constructor(db: Database.Database, dbManager: DatabaseManager, backtestDb: BacktestResultsDB) {
    this.db = db;
    this.dbManager = dbManager;
    this.backtestDb = backtestDb;
    this.logger = Logger.getInstance();
  }

  // ==================== UTILITY METHODS ====================

  /**
   * Get all active soldier symbols (live or paper trading)
   */
  public getActiveSoldierSymbols(): string[] {
    const soldiers = this.db.prepare(`
      SELECT DISTINCT symbol FROM soldiers 
      WHERE status IN ('active', 'exit_only')
    `).all() as any[];
    return soldiers.map(s => s.symbol);
  }

  /**
   * Get all soldiers with their strategy details
   */
  public getActiveSoldiersWithStrategies(): InUseStrategy[] {
    const soldiers = this.db.prepare(`
      SELECT id, name, symbol, mode, status, strategyJson 
      FROM soldiers 
      WHERE status IN ('active', 'exit_only', 'paused')
    `).all() as any[];

    return soldiers.map(s => {
      let strategy: any = {};
      try {
        strategy = JSON.parse(s.strategyJson || '{}');
      } catch (e) { /* ignore */ }

      return {
        soldierId: s.id,
        soldierName: s.name || s.symbol,
        symbol: s.symbol,
        mode: s.mode,
        status: s.status,
        strategyJson: s.strategyJson,
        tfCombination: strategy.tfCombination,
        smoothingLength: strategy.smoothingLength,
        useMacdFilter: strategy.useMacdFilter,
        slType: strategy.slType,
        tpType: strategy.tpType
      };
    });
  }

  /**
   * Check if a backtest result matches any active soldier's strategy
   */
  public isStrategyInUse(result: any): boolean {
    const activeSoldiers = this.getActiveSoldiersWithStrategies();
    
    for (const soldier of activeSoldiers) {
      // Match by symbol and key strategy parameters
      if (soldier.symbol === result.symbol) {
        // If any soldier is trading this symbol, consider strategies for this symbol as potentially in-use
        // More strict matching: check if strategy params match
        if (soldier.tfCombination === result.tfCombination &&
            soldier.smoothingLength === result.smoothingLength &&
            soldier.useMacdFilter === (result.useMacdFilter === 1 || result.useMacdFilter === true) &&
            soldier.slType === result.slType &&
            soldier.tpType === result.tpType) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Get symbols that haven't been traded in the last N days
   */
  public getUnusedSymbols(daysThreshold: number = 14): string[] {
    const activeSymbols = this.getActiveSoldierSymbols();
    
    // Get all symbols with candles
    const candleSymbols = this.db.prepare(`
      SELECT DISTINCT symbol FROM candles
    `).all() as any[];
    
    const allCandleSymbols = candleSymbols.map(s => s.symbol);
    
    // Get symbols that were recently traded (check trade_logs)
    const cutoffTime = Date.now() - (daysThreshold * DAY_MS);
    const recentlyTradedSymbols = this.db.prepare(`
      SELECT DISTINCT s.symbol 
      FROM soldiers s
      JOIN trade_logs t ON t.soldierId = s.id
      WHERE t.entryTimestamp > ? OR t.exitTimestamp > ?
    `).all(cutoffTime, cutoffTime) as any[];
    
    const recentSymbols = new Set(recentlyTradedSymbols.map(s => s.symbol));
    const activeSet = new Set(activeSymbols);
    
    // Return symbols that have candles but are not active and not recently traded
    return allCandleSymbols.filter(symbol => 
      !activeSet.has(symbol) && !recentSymbols.has(symbol)
    );
  }

  // ==================== DATA STATISTICS ====================

  /**
   * Get comprehensive data statistics
   */
  public getDataStats(): DataStats {
    const activeSymbols = this.getActiveSoldierSymbols();
    const unusedSymbols = this.getUnusedSymbols(14);
    
    // Backtest stats
    const backtestSessions = (this.db.prepare('SELECT COUNT(*) as count FROM backtest_sessions').get() as any)?.count || 0;
    const backtestResults = (this.db.prepare('SELECT COUNT(*) as count FROM backtest_results').get() as any)?.count || 0;
    
    // Old sessions (> 24 hours, excluding running)
    const cutoff24h = new Date(Date.now() - DAY_MS).toISOString();
    const oldSessions = (this.db.prepare(`
      SELECT COUNT(*) as count FROM backtest_sessions 
      WHERE startedAt < ? AND status != 'running'
    `).get(cutoff24h) as any)?.count || 0;
    
    // Get top 10 sessions (by best ROI)
    const top10Sessions = this.getTop10PerformingSessions().length;
    
    // In-use strategies count
    const inUseStrategies = this.getActiveSoldiersWithStrategies().length;
    
    // Candle stats
    const candleSymbolCount = (this.db.prepare('SELECT COUNT(DISTINCT symbol) as count FROM candles').get() as any)?.count || 0;
    const totalCandles = (this.db.prepare('SELECT COUNT(*) as count FROM candles').get() as any)?.count || 0;
    
    // Database size
    const dbSize = this.dbManager.getDatabaseSize();
    
    return {
      backtestSessions,
      backtestResults,
      oldBacktestSessions: oldSessions,
      top10Sessions,
      inUseStrategies,
      candleSymbols: candleSymbolCount,
      totalCandles,
      unusedCandleSymbols: unusedSymbols.length,
      activeSoldierSymbols: activeSymbols,
      databaseSizeBytes: dbSize,
      databaseSizeMB: Math.round(dbSize / (1024 * 1024) * 100) / 100
    };
  }

  // ==================== BACKTEST RESULTS MANAGEMENT ====================

  /**
   * Get top 10 performing sessions based on best ROI across all results
   * These sessions are protected for 7 days
   */
  public getTop10PerformingSessions(): any[] {
    // Get the session with the best result for ranking
    const topSessions = this.db.prepare(`
      SELECT DISTINCT bs.*, MAX(br.netRoi) as bestRoi
      FROM backtest_sessions bs
      JOIN backtest_results br ON bs.id = br.sessionId
      WHERE bs.status = 'completed'
      GROUP BY bs.id
      ORDER BY bestRoi DESC
      LIMIT 10
    `).all() as any[];
    
    return topSessions;
  }

  /**
   * Check if a session is in the top 10 performing sessions
   */
  public isTop10Session(sessionId: string): boolean {
    const top10 = this.getTop10PerformingSessions();
    return top10.some(s => s.id === sessionId);
  }

  /**
   * Check if any result in a session is currently in use by a soldier
   */
  public isSessionInUse(sessionId: string): boolean {
    const results = this.db.prepare(`
      SELECT * FROM backtest_results WHERE sessionId = ?
    `).all(sessionId) as any[];
    
    for (const result of results) {
      if (this.isStrategyInUse(result)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Clean up old backtest results with safety checks
   * 
   * Rules:
   * - Delete sessions older than 24 hours EXCEPT:
   *   - Top 10 performing sessions (keep for 7 days)
   *   - Sessions with strategies currently in use by soldiers
   * - NEVER delete strategies in use by active soldiers
   */
  public cleanupOldBacktests(): CleanupResult {
    const result: CleanupResult = {
      success: true,
      deleted: 0,
      skipped: 0,
      errors: [],
      warnings: [],
      details: {
        deletedSessions: [] as string[],
        skippedTop10: [] as string[],
        skippedInUse: [] as string[],
        skippedRecent: [] as string[]
      }
    };

    try {
      const cutoff24h = new Date(Date.now() - DAY_MS).toISOString();
      const cutoff7d = new Date(Date.now() - 7 * DAY_MS).toISOString();
      
      // Get top 10 session IDs
      const top10SessionIds = new Set(this.getTop10PerformingSessions().map(s => s.id));
      
      // Get all sessions older than 24 hours (excluding running)
      const oldSessions = this.db.prepare(`
        SELECT id, startedAt FROM backtest_sessions 
        WHERE startedAt < ? AND status != 'running'
        ORDER BY startedAt ASC
      `).all(cutoff24h) as any[];

      this.logger.info(`[DataManagement] Found ${oldSessions.length} sessions older than 24h`);

      for (const session of oldSessions) {
        const sessionId = session.id;
        
        // Check 1: Is this a top 10 session?
        if (top10SessionIds.has(sessionId)) {
          // Top 10 sessions are kept for 7 days
          if (session.startedAt >= cutoff7d) {
            result.details.skippedTop10.push(sessionId);
            result.skipped++;
            continue;
          }
          // Top 10 session older than 7 days - can be deleted
        }
        
        // Check 2: Is any strategy in this session currently in use?
        if (this.isSessionInUse(sessionId)) {
          result.details.skippedInUse.push(sessionId);
          result.skipped++;
          result.warnings.push(`Session ${sessionId} skipped: contains strategy in use by active soldier`);
          continue;
        }
        
        // Safe to delete
        try {
          this.backtestDb.deleteSession(sessionId);
          result.details.deletedSessions.push(sessionId);
          result.deleted++;
        } catch (err: any) {
          result.errors.push(`Failed to delete session ${sessionId}: ${err.message}`);
        }
      }

      this.logger.info(`[DataManagement] Backtest cleanup: deleted=${result.deleted}, skipped=${result.skipped}`);
      
    } catch (err: any) {
      result.success = false;
      result.errors.push(`Cleanup failed: ${err.message}`);
      this.logger.error('[DataManagement] Backtest cleanup error:', err);
    }

    return result;
  }

  // ==================== CANDLE DATA MANAGEMENT ====================

  /**
   * Get candle statistics grouped by symbol
   */
  public getCandleStatsBySymbol(): Map<string, { count: number; timeframes: string[]; oldestTs: number; newestTs: number }> {
    const stats = new Map();
    
    const rows = this.db.prepare(`
      SELECT symbol, timeframe, COUNT(*) as count, MIN(timestamp) as oldest, MAX(timestamp) as newest
      FROM candles
      GROUP BY symbol, timeframe
    `).all() as any[];
    
    for (const row of rows) {
      if (!stats.has(row.symbol)) {
        stats.set(row.symbol, {
          count: 0,
          timeframes: [],
          oldestTs: Infinity,
          newestTs: 0
        });
      }
      const s = stats.get(row.symbol);
      s.count += row.count;
      s.timeframes.push(row.timeframe);
      s.oldestTs = Math.min(s.oldestTs, row.oldest);
      s.newestTs = Math.max(s.newestTs, row.newest);
    }
    
    return stats;
  }

  /**
   * Clean up candles for symbols not traded in the last N days
   * 
   * Rules:
   * - NEVER delete candles for symbols with active soldiers
   * - Only delete candles for symbols not traded in last 14 days
   * - Preserve all candles for active trading symbols regardless of age
   */
  public cleanupUnusedCandles(daysThreshold: number = 14): CleanupResult {
    const result: CleanupResult = {
      success: true,
      deleted: 0,
      skipped: 0,
      errors: [],
      warnings: [],
      details: {
        deletedSymbols: [] as string[],
        skippedActive: [] as string[],
        candlesDeleted: 0
      }
    };

    try {
      const activeSymbols = new Set(this.getActiveSoldierSymbols());
      const unusedSymbols = this.getUnusedSymbols(daysThreshold);
      
      this.logger.info(`[DataManagement] Found ${unusedSymbols.length} unused symbols (no activity in ${daysThreshold} days)`);
      this.logger.info(`[DataManagement] Active symbols protected: ${Array.from(activeSymbols).join(', ') || 'none'}`);

      for (const symbol of unusedSymbols) {
        // Double-check: NEVER delete if symbol is active
        if (activeSymbols.has(symbol)) {
          result.details.skippedActive.push(symbol);
          result.skipped++;
          result.warnings.push(`Symbol ${symbol} skipped: has active soldier`);
          continue;
        }
        
        // Safe to delete candles for this symbol
        try {
          // Delete all timeframes for this symbol
          const deleteResult = this.db.prepare(`
            DELETE FROM candles WHERE symbol = ?
          `).run(symbol);
          
          result.details.deletedSymbols.push(symbol);
          result.details.candlesDeleted += deleteResult.changes;
          result.deleted++;
        } catch (err: any) {
          result.errors.push(`Failed to delete candles for ${symbol}: ${err.message}`);
        }
      }

      this.logger.info(`[DataManagement] Candle cleanup: ${result.deleted} symbols, ${result.details.candlesDeleted} candles deleted`);
      
    } catch (err: any) {
      result.success = false;
      result.errors.push(`Candle cleanup failed: ${err.message}`);
      this.logger.error('[DataManagement] Candle cleanup error:', err);
    }

    return result;
  }

  /**
   * Prune old candles for active symbols (keep only what's needed for warmup)
   * This reduces database size while preserving necessary data
   */
  public pruneOldCandlesForActiveSymbols(maxDaysToKeep: number = 90): CleanupResult {
    const result: CleanupResult = {
      success: true,
      deleted: 0,
      skipped: 0,
      errors: [],
      warnings: [],
      details: {
        prunedSymbols: [] as string[],
        candlesPruned: 0
      }
    };

    try {
      const cutoffTime = Date.now() - (maxDaysToKeep * DAY_MS);
      const activeSymbols = this.getActiveSoldierSymbols();
      
      // Get all symbol/timeframe combinations
      const symbolTimeframes = this.db.prepare(`
        SELECT DISTINCT symbol, timeframe FROM candles
      `).all() as any[];

      for (const { symbol, timeframe } of symbolTimeframes) {
        // For active symbols, we keep more candles (for warmup)
        // For inactive symbols, we can be more aggressive
        const isActive = activeSymbols.includes(symbol);
        const actualCutoff = isActive ? cutoffTime : Date.now() - (30 * DAY_MS);
        
        try {
          const deleteResult = this.db.prepare(`
            DELETE FROM candles 
            WHERE symbol = ? AND timeframe = ? AND timestamp < ?
          `).run(symbol, timeframe, actualCutoff);
          
          if (deleteResult.changes > 0) {
            result.details.prunedSymbols.push(`${symbol}/${timeframe}`);
            result.details.candlesPruned += deleteResult.changes;
            result.deleted++;
          }
        } catch (err: any) {
          result.errors.push(`Failed to prune ${symbol}/${timeframe}: ${err.message}`);
        }
      }

      this.logger.info(`[DataManagement] Candle pruning: ${result.details.candlesPruned} old candles removed`);
      
    } catch (err: any) {
      result.success = false;
      result.errors.push(`Candle pruning failed: ${err.message}`);
    }

    return result;
  }

  // ==================== WARMUP DATA MANAGEMENT ====================

  /**
   * Get warmup data reference counts (how many active strategies use each symbol's warmup data)
   */
  public getWarmupDataReferenceCounts(): Map<string, number> {
    const refCounts = new Map<string, number>();
    const activeSoldiers = this.getActiveSoldiersWithStrategies();
    
    for (const soldier of activeSoldiers) {
      const symbol = soldier.symbol;
      refCounts.set(symbol, (refCounts.get(symbol) || 0) + 1);
    }
    
    return refCounts;
  }

  /**
   * Clean up warmup data (candles used for indicator seeding) with zero reference count
   * 
   * Rules:
   * - Only delete warmup data when no active strategy references it
   * - NEVER delete warmup data for currently traded symbols
   */
  public cleanupUnusedWarmupData(): CleanupResult {
    // Warmup data is stored as candles in the database
    // We only clean up symbols with zero active soldiers
    const result: CleanupResult = {
      success: true,
      deleted: 0,
      skipped: 0,
      errors: [],
      warnings: [],
      details: {
        symbolsWithZeroRefs: [] as string[],
        symbolsPreserved: [] as string[]
      }
    };

    try {
      const refCounts = this.getWarmupDataReferenceCounts();
      const candleStats = this.getCandleStatsBySymbol();
      
      // Find symbols with candles but zero reference count
      for (const [symbol, stats] of candleStats) {
        const refCount = refCounts.get(symbol) || 0;
        
        if (refCount === 0) {
          result.details.symbolsWithZeroRefs.push(symbol);
          // Note: We don't auto-delete here - this is informational
          // The cleanupUnusedCandles function handles actual deletion
        } else {
          result.details.symbolsPreserved.push(`${symbol} (refs: ${refCount})`);
          result.skipped++;
        }
      }

      // Actual cleanup is delegated to cleanupUnusedCandles with stricter threshold
      if (result.details.symbolsWithZeroRefs.length > 0) {
        const cleanupResult = this.cleanupUnusedCandles(14);
        result.deleted = cleanupResult.deleted;
        result.errors = cleanupResult.errors;
      }

      this.logger.info(`[DataManagement] Warmup cleanup: ${result.details.symbolsWithZeroRefs.length} symbols with zero refs`);
      
    } catch (err: any) {
      result.success = false;
      result.errors.push(`Warmup cleanup failed: ${err.message}`);
    }

    return result;
  }

  // ==================== COMBINED MAINTENANCE ====================

  /**
   * Run all cleanup operations with safety checks
   * Returns comprehensive results
   */
  public runFullMaintenance(): {
    backtestCleanup: CleanupResult;
    candleCleanup: CleanupResult;
    warmupCleanup: CleanupResult;
    vacuumed: boolean;
    stats: DataStats;
  } {
    this.logger.info('[DataManagement] Starting full maintenance...');
    
    // Get stats before cleanup
    const statsBefore = this.getDataStats();
    this.logger.info(`[DataManagement] Database size before: ${statsBefore.databaseSizeMB}MB`);
    
    // Run cleanups
    const backtestCleanup = this.cleanupOldBacktests();
    const candleCleanup = this.cleanupUnusedCandles(14);
    const warmupCleanup = this.cleanupUnusedWarmupData();
    
    // Vacuum database to reclaim space
    let vacuumed = false;
    try {
      this.dbManager.vacuum();
      vacuumed = true;
      this.logger.info('[DataManagement] Database vacuumed successfully');
    } catch (err: any) {
      this.logger.warn('[DataManagement] Vacuum failed:', err);
    }
    
    // Get stats after cleanup
    const statsAfter = this.getDataStats();
    this.logger.info(`[DataManagement] Database size after: ${statsAfter.databaseSizeMB}MB`);
    this.logger.info(`[DataManagement] Full maintenance complete`);
    
    return {
      backtestCleanup,
      candleCleanup,
      warmupCleanup,
      vacuumed,
      stats: statsAfter
    };
  }

  /**
   * Check if it's safe to delete specific data (for UI confirmation)
   */
  public checkDeletionSafety(type: 'backtest' | 'candles' | 'warmup', identifier?: string): {
    safe: boolean;
    warnings: string[];
    blockers: string[];
  } {
    const warnings: string[] = [];
    const blockers: string[] = [];
    
    switch (type) {
      case 'backtest':
        if (identifier) {
          if (this.isSessionInUse(identifier)) {
            blockers.push('Session contains strategy currently in use by active soldier');
          }
          if (this.isTop10Session(identifier)) {
            warnings.push('This is a top-10 performing session');
          }
        }
        break;
        
      case 'candles':
        if (identifier) {
          const activeSymbols = this.getActiveSoldierSymbols();
          if (activeSymbols.includes(identifier)) {
            blockers.push(`Symbol ${identifier} has active soldiers - cannot delete`);
          }
        }
        break;
        
      case 'warmup':
        const refCounts = this.getWarmupDataReferenceCounts();
        if (identifier && refCounts.get(identifier)) {
          blockers.push(`Warmup data for ${identifier} is referenced by ${refCounts.get(identifier)} active strategies`);
        }
        break;
    }
    
    return {
      safe: blockers.length === 0,
      warnings,
      blockers
    };
  }

  // ==================== TIMEFRAME-BASED CANDLE RETENTION ====================

  /**
   * Default retention periods by timeframe (in days)
   * Can be overridden by config file
   */
  private static DEFAULT_CANDLE_RETENTION: Record<string, number> = {
    '1m': 14,
    '3m': 14,
    '5m': 14,
    '15m': 14,
    '30m': 14,
    '1h': 30,
    '4h': 30,
    '1d': 30,
    '1w': 180
  };

  /**
   * Prune candles by timeframe with configurable retention periods
   * 
   * Safety rules:
   * - NEVER delete candles for active soldiers less than safetyMinDays old
   * - Each timeframe has its own retention period
   * - Logs detailed counts for auditing
   */
  public pruneByTimeframe(
    retentionByTimeframe?: Record<string, number>,
    safetyMinDaysForActiveSoldiers: number = 30
  ): CleanupResult {
    const retention = retentionByTimeframe || DataManagementService.DEFAULT_CANDLE_RETENTION;
    const result: CleanupResult = {
      success: true,
      deleted: 0,
      skipped: 0,
      errors: [],
      warnings: [],
      details: {
        byTimeframe: {} as Record<string, { deleted: number; cutoffDate: string }>,
        protectedSymbols: [] as string[],
        totalCandlesPruned: 0
      }
    };

    const startTime = Date.now();
    this.logger.info(`[DataManagement] Starting timeframe-based candle pruning at ${new Date().toISOString()}`);

    try {
      const activeSymbols = new Set(this.getActiveSoldierSymbols());
      const safetyMinMs = safetyMinDaysForActiveSoldiers * DAY_MS;
      const safetyMinCutoff = Date.now() - safetyMinMs;

      result.details.protectedSymbols = Array.from(activeSymbols);
      this.logger.info(`[DataManagement] Protected symbols (active soldiers): ${activeSymbols.size}`);

      // Get all timeframes present in database
      const timeframesInDb = this.db.prepare(`
        SELECT DISTINCT timeframe FROM candles
      `).all() as { timeframe: string }[];

      for (const { timeframe } of timeframesInDb) {
        const retentionDays = retention[timeframe];
        if (!retentionDays) {
          this.logger.warn(`[DataManagement] No retention policy for timeframe ${timeframe}, skipping`);
          continue;
        }

        const cutoffTime = Date.now() - (retentionDays * DAY_MS);
        const cutoffDate = new Date(cutoffTime).toISOString();

        // For active symbols, use the more conservative cutoff (safety minimum)
        // For inactive symbols, use the timeframe-specific cutoff
        let totalDeleted = 0;

        // Delete for inactive symbols (full retention policy)
        const inactiveDeleteResult = this.db.prepare(`
          DELETE FROM candles 
          WHERE timeframe = ? 
            AND timestamp < ?
            AND symbol NOT IN (SELECT DISTINCT symbol FROM soldiers WHERE status IN ('active', 'exit_only'))
        `).run(timeframe, cutoffTime);
        totalDeleted += inactiveDeleteResult.changes;

        // For active symbols, only delete if older than BOTH the retention period AND the safety minimum
        const activeCutoff = Math.min(cutoffTime, safetyMinCutoff);
        const activeDeleteResult = this.db.prepare(`
          DELETE FROM candles 
          WHERE timeframe = ? 
            AND timestamp < ?
            AND symbol IN (SELECT DISTINCT symbol FROM soldiers WHERE status IN ('active', 'exit_only'))
        `).run(timeframe, activeCutoff);
        totalDeleted += activeDeleteResult.changes;

        result.details.byTimeframe[timeframe] = {
          deleted: totalDeleted,
          cutoffDate
        };
        result.details.totalCandlesPruned += totalDeleted;
        result.deleted++;

        this.logger.info(`[DataManagement] Timeframe ${timeframe}: pruned ${totalDeleted} candles older than ${cutoffDate}`);
      }

      const durationMs = Date.now() - startTime;
      this.logger.info(`[DataManagement] Timeframe pruning complete: ${result.details.totalCandlesPruned} candles removed in ${durationMs}ms`);

    } catch (err: any) {
      result.success = false;
      result.errors.push(`Timeframe pruning failed: ${err.message}`);
      this.logger.error('[DataManagement] Timeframe pruning error:', err);
    }

    return result;
  }

  // ==================== DATABASE GROWTH MONITORING ====================

  /**
   * Get detailed table size breakdown
   */
  public getTableSizes(): Record<string, { rowCount: number; estimatedSizeBytes: number }> {
    const tables = ['candles', 'trade_logs', 'signal_logs', 'backtest_sessions', 'backtest_results', 'soldiers'];
    const sizes: Record<string, { rowCount: number; estimatedSizeBytes: number }> = {};

    for (const table of tables) {
      try {
        const countResult = this.db.prepare(`SELECT COUNT(*) as count FROM ${table}`).get() as any;
        const rowCount = countResult?.count || 0;

        // Estimate size based on average row size (rough approximation)
        // This is a heuristic - actual size depends on content
        let avgRowSize = 100; // default bytes per row
        switch (table) {
          case 'candles': avgRowSize = 80; break;
          case 'trade_logs': avgRowSize = 500; break;
          case 'signal_logs': avgRowSize = 300; break;
          case 'backtest_results': avgRowSize = 400; break;
          case 'backtest_sessions': avgRowSize = 200; break;
          case 'soldiers': avgRowSize = 2000; break;
        }

        sizes[table] = {
          rowCount,
          estimatedSizeBytes: rowCount * avgRowSize
        };
      } catch (err) {
        sizes[table] = { rowCount: 0, estimatedSizeBytes: 0 };
      }
    }

    return sizes;
  }

  /**
   * Record database growth snapshot and check for alerts
   * Returns growth data and any alerts triggered
   */
  public monitorDatabaseGrowth(
    previousSizeBytes?: number,
    alertThresholdPercent: number = 20
  ): {
    currentSizeBytes: number;
    currentSizeMB: number;
    tableSizes: Record<string, { rowCount: number; estimatedSizeBytes: number }>;
    growthPercent: number | null;
    alert: boolean;
    alertMessage: string | null;
    timestamp: string;
  } {
    const timestamp = new Date().toISOString();
    const currentSizeBytes = this.dbManager.getDatabaseSize();
    const currentSizeMB = Math.round(currentSizeBytes / (1024 * 1024) * 100) / 100;
    const tableSizes = this.getTableSizes();

    let growthPercent: number | null = null;
    let alert = false;
    let alertMessage: string | null = null;

    if (previousSizeBytes && previousSizeBytes > 0) {
      growthPercent = ((currentSizeBytes - previousSizeBytes) / previousSizeBytes) * 100;
      growthPercent = Math.round(growthPercent * 100) / 100;

      if (growthPercent > alertThresholdPercent) {
        alert = true;
        alertMessage = `⚠️ DATABASE GROWTH ALERT: Size increased by ${growthPercent.toFixed(1)}% in last 24 hours (threshold: ${alertThresholdPercent}%). Current size: ${currentSizeMB}MB`;
        this.logger.warn(alertMessage);
      }
    }

    // Log table breakdown
    this.logger.info(`[DataManagement] DB Size Monitor - Total: ${currentSizeMB}MB`);
    for (const [table, { rowCount }] of Object.entries(tableSizes)) {
      this.logger.info(`  - ${table}: ${rowCount.toLocaleString()} rows`);
    }

    return {
      currentSizeBytes,
      currentSizeMB,
      tableSizes,
      growthPercent,
      alert,
      alertMessage,
      timestamp
    };
  }

  // ==================== PAPER TRADE CLEANUP (ENHANCED) ====================

  /**
   * Clean up old paper trades with active soldier protection
   * 
   * Rules:
   * - Delete paper trades older than retentionDays
   * - For active paper soldiers: keep trade summary/history but can prune detailed logs
   * - NEVER delete live trades
   */
  public cleanupPaperTrades(
    retentionDays: number = 30,
    keepHistoryForActiveSoldiers: boolean = true
  ): CleanupResult {
    const result: CleanupResult = {
      success: true,
      deleted: 0,
      skipped: 0,
      errors: [],
      warnings: [],
      details: {
        tradesDeleted: 0,
        activeSoldiersProtected: 0
      }
    };

    const startTime = Date.now();
    const cutoffTime = Date.now() - (retentionDays * DAY_MS);
    const cutoffDate = new Date(cutoffTime).toISOString();

    this.logger.info(`[DataManagement] Starting paper trade cleanup at ${new Date().toISOString()}`);
    this.logger.info(`[DataManagement] Retention: ${retentionDays} days, cutoff: ${cutoffDate}`);

    try {
      // Get active paper soldier IDs to protect
      const activePaperSoldiers = this.db.prepare(`
        SELECT id FROM soldiers 
        WHERE mode = 'paper' AND status IN ('active', 'exit_only', 'paused')
      `).all() as { id: string }[];

      const activePaperIds = new Set(activePaperSoldiers.map(s => s.id));
      result.details.activeSoldiersProtected = activePaperIds.size;

      if (keepHistoryForActiveSoldiers && activePaperIds.size > 0) {
        // Delete old paper trades EXCEPT for active soldiers
        const deleteResult = this.db.prepare(`
          DELETE FROM trade_logs 
          WHERE soldierId IN (
            SELECT id FROM soldiers WHERE mode = 'paper'
          )
          AND soldierId NOT IN (
            SELECT id FROM soldiers WHERE mode = 'paper' AND status IN ('active', 'exit_only', 'paused')
          )
          AND (entryTimestamp < ? OR entryTimestamp IS NULL)
        `).run(cutoffTime);

        result.details.tradesDeleted = deleteResult.changes;
        result.deleted = deleteResult.changes;

        this.logger.info(`[DataManagement] Deleted ${deleteResult.changes} paper trades (${activePaperIds.size} active soldiers protected)`);
      } else {
        // Delete all old paper trades
        const deleteResult = this.db.prepare(`
          DELETE FROM trade_logs 
          WHERE soldierId IN (
            SELECT id FROM soldiers WHERE mode = 'paper'
          )
          AND (entryTimestamp < ? OR entryTimestamp IS NULL)
        `).run(cutoffTime);

        result.details.tradesDeleted = deleteResult.changes;
        result.deleted = deleteResult.changes;

        this.logger.info(`[DataManagement] Deleted ${deleteResult.changes} old paper trades`);
      }

      const durationMs = Date.now() - startTime;
      this.logger.info(`[DataManagement] Paper trade cleanup complete in ${durationMs}ms`);

    } catch (err: any) {
      result.success = false;
      result.errors.push(`Paper trade cleanup failed: ${err.message}`);
      this.logger.error('[DataManagement] Paper trade cleanup error:', err);
    }

    return result;
  }

  // ==================== AUTOMATED CLEANUP RUNNER ====================

  /**
   * Run automated cleanup with all configured retention policies
   * Designed to be called by scheduled cron job
   */
  public runAutomatedCleanup(config: {
    candleRetention?: Record<string, number>;
    safetyMinDaysForActiveSoldiers?: number;
    paperTradeRetentionDays?: number;
    keepPaperHistoryForActiveSoldiers?: boolean;
    runBacktestCleanup?: boolean;
  } = {}): {
    backtestCleanup?: CleanupResult;
    candlePruning: CleanupResult;
    paperTradeCleanup: CleanupResult;
    timestamp: string;
    totalDurationMs: number;
  } {
    const startTime = Date.now();
    const timestamp = new Date().toISOString();

    this.logger.info(`\n${'='.repeat(60)}`);
    this.logger.info(`[DataManagement] AUTOMATED CLEANUP STARTED at ${timestamp}`);
    this.logger.info(`${'='.repeat(60)}`);

    let backtestCleanup: CleanupResult | undefined;
    if (config.runBacktestCleanup !== false) {
      this.logger.info('\n[DataManagement] >>> Running backtest cleanup...');
      backtestCleanup = this.cleanupOldBacktests();
    }

    this.logger.info('\n[DataManagement] >>> Running timeframe-based candle pruning...');
    const candlePruning = this.pruneByTimeframe(
      config.candleRetention,
      config.safetyMinDaysForActiveSoldiers || 30
    );

    this.logger.info('\n[DataManagement] >>> Running paper trade cleanup...');
    const paperTradeCleanup = this.cleanupPaperTrades(
      config.paperTradeRetentionDays || 30,
      config.keepPaperHistoryForActiveSoldiers !== false
    );

    const totalDurationMs = Date.now() - startTime;

    this.logger.info(`\n${'='.repeat(60)}`);
    this.logger.info(`[DataManagement] AUTOMATED CLEANUP COMPLETED in ${totalDurationMs}ms`);
    this.logger.info(`  - Backtests: ${backtestCleanup?.deleted || 0} sessions deleted`);
    this.logger.info(`  - Candles: ${candlePruning.details?.totalCandlesPruned || 0} pruned`);
    this.logger.info(`  - Paper trades: ${paperTradeCleanup.details?.tradesDeleted || 0} deleted`);
    this.logger.info(`${'='.repeat(60)}\n`);

    return {
      backtestCleanup,
      candlePruning,
      paperTradeCleanup,
      timestamp,
      totalDurationMs
    };
  }
}

// Singleton instance
let instance: DataManagementService | null = null;

export function getDataManagementService(
  db: Database.Database,
  dbManager: DatabaseManager,
  backtestDb: BacktestResultsDB
): DataManagementService {
  if (!instance) {
    instance = new DataManagementService(db, dbManager, backtestDb);
  }
  return instance;
}
