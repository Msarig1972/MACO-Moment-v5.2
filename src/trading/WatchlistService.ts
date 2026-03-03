/**
 * WatchlistService - Atomic symbol claiming and lifecycle management
 * 
 * Provides thread-safe symbol claiming for PulseHunter soldiers:
 * - Atomic claim/release operations using DB locks
 * - State transitions (ACTIVE → WARM → DORMANT)
 * - One-symbol-per-soldier enforcement
 * 
 * Phase 1: Claim/release with TTL, no trading logic
 */

import { Logger } from '../utils/Logger';
import { db } from '../database/Database';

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

export interface ClaimResult {
  success: boolean;
  symbol?: string;
  error?: string;
}

export class WatchlistService {
  private logger = Logger.getInstance();
  private static instance: WatchlistService;

  private constructor() {}

  public static getInstance(): WatchlistService {
    if (!WatchlistService.instance) {
      WatchlistService.instance = new WatchlistService();
    }
    return WatchlistService.instance;
  }

  /**
   * Get active symbols available for claiming (sorted by setupScore)
   */
  public getActiveSymbols(strategyMode: string = 'pulsehunter', state: string = 'ACTIVE'): WatchState[] {
    const database = db.getDatabase();
    return database.prepare(`
      SELECT * FROM watch_state
      WHERE strategyMode = ? AND state = ? AND claimedBy IS NULL
      ORDER BY setupScore DESC
    `).all(strategyMode, state) as WatchState[];
  }

  /**
   * Get all symbols in watch state (including claimed)
   */
  public getAllWatchStates(strategyMode: string = 'pulsehunter'): WatchState[] {
    const database = db.getDatabase();
    return database.prepare(`
      SELECT * FROM watch_state
      WHERE strategyMode = ?
      ORDER BY setupScore DESC, lastUpdateTimestamp DESC
    `).all(strategyMode) as WatchState[];
  }

  /**
   * Atomically claim a symbol for a soldier
   * Returns success=true only if the claim was acquired
   */
  public claimSymbol(symbol: string, soldierId: string): ClaimResult {
    const database = db.getDatabase();

    try {
      // Attempt atomic claim using UPDATE WHERE claimedBy IS NULL
      const result = database.prepare(`
        UPDATE watch_state
        SET claimedBy = ?, lastUpdateTimestamp = ?
        WHERE symbol = ? AND claimedBy IS NULL
      `).run(soldierId, Date.now(), symbol);

      if (result.changes === 1) {
        this.logger.info(`[WatchlistService] ✅ Claimed ${symbol} for soldier ${soldierId}`);
        return { success: true, symbol };
      } else {
        // Symbol was already claimed or doesn't exist
        const existing = database.prepare('SELECT claimedBy FROM watch_state WHERE symbol = ?').get(symbol) as any;
        const error = existing
          ? `Symbol ${symbol} already claimed by ${existing.claimedBy}`
          : `Symbol ${symbol} not found in watch_state`;
        
        this.logger.warn(`[WatchlistService] ❌ Failed to claim ${symbol}: ${error}`);
        return { success: false, error };
      }
    } catch (err: any) {
      this.logger.error(`[WatchlistService] Claim error for ${symbol}:`, err);
      return { success: false, error: err.message };
    }
  }

  /**
   * Claim the best available symbol (highest setupScore)
   */
  public claimBestSymbol(soldierId: string, strategyMode: string = 'pulsehunter'): ClaimResult {
    // Get best unclaimed symbol
    const activeSymbols = this.getActiveSymbols(strategyMode, 'ACTIVE');

    if (activeSymbols.length === 0) {
      return { success: false, error: 'No active symbols available' };
    }

    // Try to claim the top symbol
    const bestSymbol = activeSymbols[0];
    return this.claimSymbol(bestSymbol.symbol, soldierId);
  }

  /**
   * Release a claimed symbol
   */
  public releaseSymbol(symbol: string, soldierId: string): boolean {
    const database = db.getDatabase();

    try {
      // Only release if claimed by this soldier (prevents race conditions)
      const result = database.prepare(`
        UPDATE watch_state
        SET claimedBy = NULL, lastUpdateTimestamp = ?
        WHERE symbol = ? AND claimedBy = ?
      `).run(Date.now(), symbol, soldierId);

      if (result.changes === 1) {
        this.logger.info(`[WatchlistService] Released ${symbol} from soldier ${soldierId}`);
        return true;
      } else {
        this.logger.warn(`[WatchlistService] Failed to release ${symbol} - not claimed by ${soldierId}`);
        return false;
      }
    } catch (err: any) {
      this.logger.error(`[WatchlistService] Release error for ${symbol}:`, err);
      return false;
    }
  }

  /**
   * Release all symbols claimed by a soldier (cleanup on soldier stop)
   */
  public releaseAllForSoldier(soldierId: string): number {
    const database = db.getDatabase();

    try {
      const result = database.prepare(`
        UPDATE watch_state
        SET claimedBy = NULL, lastUpdateTimestamp = ?
        WHERE claimedBy = ?
      `).run(Date.now(), soldierId);

      if (result.changes > 0) {
        this.logger.info(`[WatchlistService] Released ${result.changes} symbols from soldier ${soldierId}`);
      }
      return result.changes;
    } catch (err: any) {
      this.logger.error(`[WatchlistService] Release all error for soldier ${soldierId}:`, err);
      return 0;
    }
  }

  /**
   * Get symbol claimed by specific soldier
   */
  public getClaimedSymbol(soldierId: string): WatchState | null {
    const database = db.getDatabase();
    const result = database.prepare(`
      SELECT * FROM watch_state WHERE claimedBy = ?
    `).get(soldierId) as WatchState | undefined;

    return result || null;
  }

  /**
   * Update state of a symbol
   */
  public updateState(symbol: string, updates: Partial<WatchState>): boolean {
    const database = db.getDatabase();

    try {
      const fields: string[] = [];
      const values: any[] = [];

      // Build dynamic UPDATE statement
      if (updates.state !== undefined) {
        fields.push('state = ?');
        values.push(updates.state);
      }
      if (updates.setupScore !== undefined) {
        fields.push('setupScore = ?');
        values.push(updates.setupScore);
      }
      if (updates.cyclePhase !== undefined) {
        fields.push('cyclePhase = ?');
        values.push(updates.cyclePhase);
      }
      if (updates.lastTradeTimestamp !== undefined) {
        fields.push('lastTradeTimestamp = ?');
        values.push(updates.lastTradeTimestamp);
      }

      if (fields.length === 0) {
        return false; // No updates
      }

      // Always update timestamp
      fields.push('lastUpdateTimestamp = ?');
      values.push(Date.now());

      // Add WHERE clause
      values.push(symbol);

      const query = `UPDATE watch_state SET ${fields.join(', ')} WHERE symbol = ?`;
      const result = database.prepare(query).run(...values);

      return result.changes === 1;
    } catch (err: any) {
      this.logger.error(`[WatchlistService] Update state error for ${symbol}:`, err);
      return false;
    }
  }

  /**
   * Clean up stale claims (claimed but soldier no longer active)
   * Call periodically to prevent deadlocks from crashed soldiers
   */
  public cleanupStaleClaims(maxAgeMs: number = 3600_000): number {
    const database = db.getDatabase();
    const cutoffTime = Date.now() - maxAgeMs;

    try {
      // Release claims older than maxAge where soldier doesn't exist or is inactive
      const result = database.prepare(`
        UPDATE watch_state
        SET claimedBy = NULL, lastUpdateTimestamp = ?
        WHERE claimedBy IS NOT NULL 
          AND lastUpdateTimestamp < ?
          AND claimedBy NOT IN (SELECT id FROM soldiers WHERE status = 'active')
      `).run(Date.now(), cutoffTime);

      if (result.changes > 0) {
        this.logger.info(`[WatchlistService] Cleaned up ${result.changes} stale claims`);
      }
      return result.changes;
    } catch (err: any) {
      this.logger.error('[WatchlistService] Cleanup error:', err);
      return 0;
    }
  }

  /**
   * Get statistics
   */
  public getStats(strategyMode: string = 'pulsehunter'): {
    total: number;
    active: number;
    warm: number;
    dormant: number;
    claimed: number;
  } {
    const database = db.getDatabase();

    const total = (database.prepare(`SELECT COUNT(*) as count FROM watch_state WHERE strategyMode = ?`).get(strategyMode) as any).count;
    const active = (database.prepare(`SELECT COUNT(*) as count FROM watch_state WHERE strategyMode = ? AND state = 'ACTIVE'`).get(strategyMode) as any).count;
    const warm = (database.prepare(`SELECT COUNT(*) as count FROM watch_state WHERE strategyMode = ? AND state = 'WARM'`).get(strategyMode) as any).count;
    const dormant = (database.prepare(`SELECT COUNT(*) as count FROM watch_state WHERE strategyMode = ? AND state = 'DORMANT'`).get(strategyMode) as any).count;
    const claimed = (database.prepare(`SELECT COUNT(*) as count FROM watch_state WHERE strategyMode = ? AND claimedBy IS NOT NULL`).get(strategyMode) as any).count;

    return { total, active, warm, dormant, claimed };
  }
}

// Export singleton instance
export const watchlistService = WatchlistService.getInstance();
