/**
 * BacktestResultsDB - Database-backed storage for backtest results
 * 
 * Solves memory issues by storing results incrementally in SQLite:
 * - No memory accumulation during testing
 * - Fast SQL queries for top results
 * - Supports multi-coin, multi-account batch testing
 * - Resumable sessions if interrupted
 * - Historical result tracking
 */

import Database from 'better-sqlite3';
import { Logger } from '../utils/Logger';

export interface BacktestSession {
  id: string;
  name: string;
  symbols: string[];         // Array of symbols being tested
  accountId?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  totalCombinations: number;
  completedCombinations: number;
  startedAt: string;
  completedAt?: string;
  configJson: string;        // Test configuration
}

export interface BacktestResult {
  sessionId: string;
  symbol: string;
  comboKey: string;
  // Strategy params
  smoothingLength: number;
  useMacdFilter: boolean;
  tfCombination: string;
  slType: string;
  tpType: string;
  backtestDays: number;
  checkInterval: string;
  fees: number;
  slippage: number;
  // Results
  netRoi: number;
  totalTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgTradePercent: number;
  tradesPerDay: number;
  slHitRate?: number;
  // Metadata
  btStart: number;
  btEnd: number;
  // Trade summary (not full log - save space)
  tradeSummaryJson?: string;
}

export class BacktestResultsDB {
  private db: Database.Database;
  private logger: Logger;
  private initialized: boolean = false;

  // Prepared statements for performance
  private stmtInsertResult!: Database.Statement;
  private stmtUpdateSession!: Database.Statement;
  private stmtIncrementProgress!: Database.Statement;

  constructor(db: Database.Database) {
    this.db = db;
    this.logger = Logger.getInstance();
  }

  /**
   * Initialize tables and indexes
   */
  public initialize(): void {
    if (this.initialized) return;

    // Backtest sessions table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS backtest_sessions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        symbolsJson TEXT NOT NULL,
        accountId TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        totalCombinations INTEGER NOT NULL DEFAULT 0,
        completedCombinations INTEGER NOT NULL DEFAULT 0,
        configJson TEXT NOT NULL,
        startedAt TEXT NOT NULL,
        completedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    // Backtest results table - one row per combo tested
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS backtest_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sessionId TEXT NOT NULL,
        symbol TEXT NOT NULL,
        comboKey TEXT NOT NULL,
        smoothingLength INTEGER NOT NULL,
        useMacdFilter INTEGER NOT NULL,
        tfCombination TEXT NOT NULL,
        slType TEXT NOT NULL,
        tpType TEXT NOT NULL,
        backtestDays INTEGER NOT NULL,
        checkInterval TEXT NOT NULL,
        fees REAL NOT NULL,
        slippage REAL NOT NULL,
        netRoi REAL NOT NULL,
        totalTrades INTEGER NOT NULL,
        winRate REAL NOT NULL,
        maxDrawdown REAL NOT NULL,
        profitFactor REAL NOT NULL,
        avgTradePercent REAL NOT NULL,
        tradesPerDay REAL NOT NULL DEFAULT 0,
        btStart INTEGER NOT NULL,
        btEnd INTEGER NOT NULL,
        tradeSummaryJson TEXT,
        slHitRate REAL NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (sessionId) REFERENCES backtest_sessions(id) ON DELETE CASCADE
      )
    `);

    // Migration: add slHitRate column to existing tables
    try {
      this.db.exec(`ALTER TABLE backtest_results ADD COLUMN slHitRate REAL NOT NULL DEFAULT 0`);
    } catch (e: any) {
      // Column already exists - expected after first migration
    }

    // Indexes for fast queries
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_bt_results_session ON backtest_results(sessionId);
      CREATE INDEX IF NOT EXISTS idx_bt_results_symbol ON backtest_results(symbol);
      CREATE INDEX IF NOT EXISTS idx_bt_results_roi ON backtest_results(netRoi DESC);
      CREATE INDEX IF NOT EXISTS idx_bt_results_session_symbol ON backtest_results(sessionId, symbol);
      CREATE INDEX IF NOT EXISTS idx_bt_results_session_roi ON backtest_results(sessionId, netRoi DESC);
      CREATE INDEX IF NOT EXISTS idx_bt_sessions_status ON backtest_sessions(status);
    `);

    // Prepare statements for fast inserts
    this.stmtInsertResult = this.db.prepare(`
      INSERT INTO backtest_results (
        sessionId, symbol, comboKey, smoothingLength, useMacdFilter, tfCombination,
        slType, tpType, backtestDays, checkInterval, fees, slippage,
        netRoi, totalTrades, winRate, maxDrawdown, profitFactor, avgTradePercent, tradesPerDay,
        btStart, btEnd, tradeSummaryJson, slHitRate
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmtUpdateSession = this.db.prepare(`
      UPDATE backtest_sessions SET status = ?, completedAt = ?, completedCombinations = ? WHERE id = ?
    `);

    this.stmtIncrementProgress = this.db.prepare(`
      UPDATE backtest_sessions SET completedCombinations = completedCombinations + 1 WHERE id = ?
    `);

    this.initialized = true;
    this.logger.info('[BacktestResultsDB] Initialized');
  }

  /**
   * Create a new backtest session
   */
  public createSession(
    name: string,
    symbols: string[],
    totalCombinations: number,
    config: any,
    accountId?: string
  ): string {
    const sessionId = `bt_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO backtest_sessions (id, name, symbolsJson, accountId, status, totalCombinations, configJson, startedAt)
      VALUES (?, ?, ?, ?, 'running', ?, ?, ?)
    `).run(sessionId, name, JSON.stringify(symbols), accountId || null, totalCombinations, JSON.stringify(config), now);

    this.logger.info(`[BacktestResultsDB] Created session ${sessionId}: ${symbols.length} symbols, ${totalCombinations} combos`);
    return sessionId;
  }

  /**
   * Add a single backtest result (called incrementally during test)
   */
  public addResult(result: BacktestResult): void {
    this.stmtInsertResult.run(
      result.sessionId,
      result.symbol,
      result.comboKey,
      result.smoothingLength,
      result.useMacdFilter ? 1 : 0,
      result.tfCombination,
      result.slType,
      result.tpType,
      result.backtestDays,
      result.checkInterval,
      result.fees,
      result.slippage,
      result.netRoi,
      result.totalTrades,
      result.winRate,
      result.maxDrawdown,
      result.profitFactor,
      result.avgTradePercent,
      result.tradesPerDay || 0,
      result.btStart,
      result.btEnd,
      result.tradeSummaryJson || null,
      result.slHitRate || 0
    );
  }

  /**
   * Add multiple results in a transaction (batch insert)
   */
  public addResultsBatch(results: BacktestResult[]): void {
    const transaction = this.db.transaction((items: BacktestResult[]) => {
      for (const result of items) {
        this.addResult(result);
      }
    });
    transaction(results);
  }

  /**
   * Increment session progress counter
   */
  public incrementProgress(sessionId: string): void {
    this.stmtIncrementProgress.run(sessionId);
  }

  /**
   * Update session status
   */
  public updateSessionStatus(sessionId: string, status: 'running' | 'completed' | 'failed' | 'cancelled'): void {
    const completedAt = status !== 'running' ? new Date().toISOString() : null;
    const session = this.getSession(sessionId);
    this.stmtUpdateSession.run(status, completedAt, session?.completedCombinations || 0, sessionId);
  }

  /**
   * Mark session as completed with final count
   */
  public completeSession(sessionId: string, finalCount: number): void {
    this.db.prepare(`
      UPDATE backtest_sessions SET status = 'completed', completedAt = ?, completedCombinations = ? WHERE id = ?
    `).run(new Date().toISOString(), finalCount, sessionId);
  }

  /**
   * Get session info
   */
  public getSession(sessionId: string): BacktestSession | null {
    const row = this.db.prepare('SELECT * FROM backtest_sessions WHERE id = ?').get(sessionId) as any;
    if (!row) return null;
    return {
      ...row,
      symbols: JSON.parse(row.symbolsJson),
      configJson: row.configJson
    };
  }

  /**
   * Get all sessions (recent first)
   */
  public getSessions(limit: number = 50): BacktestSession[] {
    const rows = this.db.prepare(`
      SELECT * FROM backtest_sessions ORDER BY startedAt DESC LIMIT ?
    `).all(limit) as any[];
    return rows.map(row => ({
      ...row,
      symbols: JSON.parse(row.symbolsJson)
    }));
  }

  /**
   * Get ALL results for a session (for riskScore computation)
   * NOTE: RiskScore is computed AFTER fetching, so we return all results
   * and let the caller sort by riskScore after computation.
   * Returns results ordered by netRoi as a secondary sort for ties.
   */
  public getAllResults(sessionId: string): any[] {
    return this.db.prepare(`
      SELECT * FROM backtest_results 
      WHERE sessionId = ? 
      ORDER BY netRoi DESC
    `).all(sessionId);
  }

  /**
   * Get top N results for a session (legacy - use getAllResults for riskScore sorting)
   * Ranking criteria:
   *   1. Net ROI (primary) - higher is better
   *   2. Win Rate (secondary) - higher is better
   *   3. Max Drawdown (tertiary) - lower is better
   *   4. Profit Factor (quaternary) - higher is better
   */
  public getTopResults(sessionId: string, limit: number = 10): any[] {
    return this.db.prepare(`
      SELECT * FROM backtest_results 
      WHERE sessionId = ? 
      ORDER BY netRoi DESC, winRate DESC, maxDrawdown ASC, profitFactor DESC 
      LIMIT ?
    `).all(sessionId, limit);
  }

  /**
   * Get top N results for a session per symbol
   * Uses same ranking criteria as getTopResults
   */
  public getTopResultsPerSymbol(sessionId: string, topN: number = 3): Map<string, any[]> {
    const symbols = this.db.prepare(`
      SELECT DISTINCT symbol FROM backtest_results WHERE sessionId = ?
    `).all(sessionId) as any[];

    const result = new Map<string, any[]>();
    for (const { symbol } of symbols) {
      const topCombos = this.db.prepare(`
        SELECT * FROM backtest_results 
        WHERE sessionId = ? AND symbol = ?
        ORDER BY netRoi DESC, winRate DESC, maxDrawdown ASC, profitFactor DESC 
        LIMIT ?
      `).all(sessionId, symbol, topN);
      result.set(symbol, topCombos);
    }
    return result;
  }

  /**
   * Get best combo per symbol for a session
   */
  public getBestPerSymbol(sessionId: string): any[] {
    return this.db.prepare(`
      SELECT r.* FROM backtest_results r
      INNER JOIN (
        SELECT symbol, MAX(netRoi) as maxRoi
        FROM backtest_results
        WHERE sessionId = ?
        GROUP BY symbol
      ) best ON r.symbol = best.symbol AND r.netRoi = best.maxRoi
      WHERE r.sessionId = ?
      ORDER BY r.netRoi DESC
    `).all(sessionId, sessionId);
  }

  /**
   * Get top results by period for a session
   * Uses same ranking criteria as getTopResults
   */
  public getTopResultsByPeriod(sessionId: string, limit: number = 3): Map<number, any[]> {
    const periods = this.db.prepare(`
      SELECT DISTINCT backtestDays FROM backtest_results WHERE sessionId = ?
    `).all(sessionId) as any[];

    const result = new Map<number, any[]>();
    for (const { backtestDays } of periods) {
      const topCombos = this.db.prepare(`
        SELECT * FROM backtest_results 
        WHERE sessionId = ? AND backtestDays = ?
        ORDER BY netRoi DESC, winRate DESC, maxDrawdown ASC, profitFactor DESC 
        LIMIT ?
      `).all(sessionId, backtestDays, limit);
      result.set(backtestDays, topCombos);
    }
    return result;
  }

  /**
   * Get results count for session
   */
  public getResultsCount(sessionId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM backtest_results WHERE sessionId = ?').get(sessionId) as any;
    return row?.count || 0;
  }

  /**
   * Get session progress
   */
  public getProgress(sessionId: string): { completed: number; total: number; percent: number } {
    const session = this.getSession(sessionId);
    if (!session) return { completed: 0, total: 0, percent: 0 };
    const completed = this.getResultsCount(sessionId);
    return {
      completed,
      total: session.totalCombinations,
      percent: session.totalCombinations > 0 ? (completed / session.totalCombinations) * 100 : 0
    };
  }

  /**
   * Delete session and all its results
   */
  public deleteSession(sessionId: string): void {
    this.db.prepare('DELETE FROM backtest_results WHERE sessionId = ?').run(sessionId);
    this.db.prepare('DELETE FROM backtest_sessions WHERE id = ?').run(sessionId);
  }

  /**
   * Clean up old sessions (keep last N days)
   */
  public cleanupOldSessions(daysToKeep: number = 7): number {
    const cutoff = new Date(Date.now() - daysToKeep * 24 * 60 * 60 * 1000).toISOString();
    
    // Get old session IDs
    const oldSessions = this.db.prepare(`
      SELECT id FROM backtest_sessions WHERE startedAt < ? AND status != 'running'
    `).all(cutoff) as any[];

    // Delete in transaction
    const transaction = this.db.transaction(() => {
      for (const { id } of oldSessions) {
        this.deleteSession(id);
      }
    });
    transaction();

    if (oldSessions.length > 0) {
      this.logger.info(`[BacktestResultsDB] Cleaned up ${oldSessions.length} old sessions`);
    }
    return oldSessions.length;
  }

  /**
   * Get statistics about stored results
   */
  public getStats(): { sessions: number; results: number; oldestSession: string | null } {
    const sessionsCount = (this.db.prepare('SELECT COUNT(*) as count FROM backtest_sessions').get() as any)?.count || 0;
    const resultsCount = (this.db.prepare('SELECT COUNT(*) as count FROM backtest_results').get() as any)?.count || 0;
    const oldest = (this.db.prepare('SELECT MIN(startedAt) as oldest FROM backtest_sessions').get() as any)?.oldest || null;
    return { sessions: sessionsCount, results: resultsCount, oldestSession: oldest };
  }
}

// Singleton export
let instance: BacktestResultsDB | null = null;

export function getBacktestResultsDB(db: Database.Database): BacktestResultsDB {
  if (!instance) {
    instance = new BacktestResultsDB(db);
    instance.initialize();
  }
  return instance;
}
