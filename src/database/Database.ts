/**
 * SQLite Database Module for MACO Moment v5.2
 * 
 * Replaces JSON file storage with SQLite for better performance:
 * - Soldier save time: < 10ms (vs ~1000ms with JSON)
 * - Symbol list load: < 100ms
 * - No more full-file rewrites
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { Logger } from '../utils/Logger';

// Types
export interface AccountRecord {
  id: string;
  accountId: string;
  exchange: string;
  apiKey: string;
  apiSecret: string;
  password?: string;
  subAccount?: string;
  riskProfileLink: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileRecord {
  id: string;
  name: string;
  profileKey: string;
  soldiers: number;
  initialCapitalU: number;
  goalTarget: number;
  reinvestPercent: number;
  leverage: number;
  direction: 'long' | 'short' | 'both';
  createdAt: string;
  updatedAt: string;
}

export interface StrategyConfigRecord {
  id: string;
  accountId: string;
  configJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface SoldierRecord {
  id: string;
  accountId: string;
  symbol: string;
  mode: 'live' | 'paper';
  status: 'active' | 'paused' | 'stopped' | 'exit_only';
  direction: 'long' | 'short' | 'both';
  capital: number;
  leverage: number;
  timeframe: string;
  marketType?: string;
  // Strategy as JSON
  strategyJson: string;
  // State tracking
  position: 'flat' | 'long' | 'short';
  entryPrice: number | null;
  entryTime: number | null;
  equity: number;
  totalTrades: number;
  winningTrades: number;
  lastProcessedCandleTimestamp: number | null;
  prevFastMA: number | null;
  prevSlowMA: number | null;
  currentFastMA: number | null;
  currentSlowMA: number | null;
  // Large JSON blobs stored separately for performance
  tradeLogJson: string;
  signalLogJson: string;
  // Capital management
  reinvestmentRate: number;
  initialCapital: number;
  lastReconfigTimestamp: number | null;
  pendingReconfigureJson: string | null;
  // Auto-optimize
  autoOptimize: boolean;
  autoOptimizeBacktestDays: number;
  lastReoptimizeTimestamp: number | null;
  reoptimizeCount: number;
  // Timestamps
  createdAt: string;
  updatedAt: string;
}

class DatabaseManager {
  private static instance: DatabaseManager;
  private db: Database.Database | null = null;
  private logger: Logger;
  private dbPath: string;
  private initialized: boolean = false;

  private constructor() {
    this.logger = Logger.getInstance();
    this.dbPath = path.join(process.cwd(), 'data', 'main.db');
  }

  public static getInstance(): DatabaseManager {
    if (!DatabaseManager.instance) {
      DatabaseManager.instance = new DatabaseManager();
    }
    return DatabaseManager.instance;
  }

  /**
   * Get raw database instance for advanced operations
   * Used by DataManagementService for direct queries
   */
  public getDatabase(): Database.Database {
    if (!this.db) throw new Error('Database not initialized');
    return this.db;
  }

  /**
   * Initialize database connection and create tables
   */
  public async initialize(): Promise<void> {
    if (this.initialized && this.db) {
      return;
    }

    // Ensure data directory exists
    const dataDir = path.dirname(this.dbPath);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    try {
      this.db = new Database(this.dbPath);
      
      // Enable WAL mode for better concurrent performance
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = NORMAL');
      this.db.pragma('cache_size = -64000'); // 64MB cache
      this.db.pragma('temp_store = MEMORY');
      
      // Create tables
      this.createTables();
      
      this.initialized = true;
      this.logger.info(`[Database] SQLite initialized at ${this.dbPath}`);
    } catch (error) {
      this.logger.error('[Database] Failed to initialize SQLite:', error as Error);
      throw error;
    }
  }

  private migrateTradeLogsSoldierIdNullable(): void {
    if (!this.db) return;

    const migrationName = 'trade_logs_soldierId_nullable_v1';

    if (this.hasMigrationRun(migrationName)) {
      return;
    }

    try {
      const columns = this.db.prepare("PRAGMA table_info('trade_logs')").all() as any[];
      const soldierIdCol = columns.find(c => c.name === 'soldierId');
      const needsNullable = !!soldierIdCol && soldierIdCol.notnull === 1;

      const fks = this.db.prepare("PRAGMA foreign_key_list('trade_logs')").all() as any[];
      const soldierFk = fks.find(fk => fk.from === 'soldierId');
      const onDelete = (soldierFk?.on_delete || '').toString().toUpperCase();
      const needsSetNull = onDelete !== 'SET NULL';

      if (!needsNullable && !needsSetNull) {
        this.recordMigration(migrationName);
        return;
      }

      this.logger.info('[Database] Migrating trade_logs schema to allow soldier deletion');

      this.db.exec('BEGIN TRANSACTION');

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS trade_logs_new2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          soldierId TEXT,
          tradeId INTEGER NOT NULL,
          direction TEXT NOT NULL,
          entryTime TEXT,
          entryTimestamp INTEGER,
          entryPrice REAL,
          exitTime TEXT,
          exitTimestamp INTEGER,
          exitPrice REAL,
          pnlPercent REAL,
          pnlDollar REAL,
          status TEXT NOT NULL,
          source TEXT NOT NULL,
          logJson TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          FOREIGN KEY (soldierId) REFERENCES soldiers(id) ON DELETE SET NULL
        )
      `);

      this.db.exec('INSERT INTO trade_logs_new2 SELECT * FROM trade_logs');
      this.db.exec('DROP TABLE trade_logs');
      this.db.exec('ALTER TABLE trade_logs_new2 RENAME TO trade_logs');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_trade_logs_soldierId ON trade_logs(soldierId)');

      this.db.exec('COMMIT');

      this.recordMigration(migrationName);
    } catch (err: any) {
      try {
        this.db.exec('ROLLBACK');
      } catch {}

      this.logger.error('[Database] trade_logs nullable soldierId migration failed:', err);
    }
  }

  /**
   * Create database tables if they don't exist
   */
  private createTables(): void {
    if (!this.db) throw new Error('Database not initialized');

    // Accounts table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        accountId TEXT UNIQUE NOT NULL,
        exchange TEXT NOT NULL,
        apiKey TEXT NOT NULL,
        apiSecret TEXT NOT NULL,
        password TEXT,
        subAccount TEXT,
        riskProfileLink TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);

    // Profiles table (risk profiles)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        profileKey TEXT UNIQUE NOT NULL,
        soldiers INTEGER NOT NULL,
        initialCapitalU REAL NOT NULL,
        goalTarget REAL NOT NULL,
        reinvestPercent INTEGER NOT NULL,
        leverage REAL NOT NULL,
        direction TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);

    // Strategy configurations table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS strategies (
        id TEXT PRIMARY KEY,
        accountId TEXT NOT NULL,
        configJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        UNIQUE(accountId)
      )
    `);

    // Soldiers table - main table without large JSON blobs
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS soldiers (
        id TEXT PRIMARY KEY,
        accountId TEXT NOT NULL,
        symbol TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('live', 'paper')),
        status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'stopped', 'exit_only')),
        direction TEXT NOT NULL CHECK(direction IN ('long', 'short', 'both')),
        capital REAL NOT NULL,
        leverage REAL NOT NULL,
        timeframe TEXT NOT NULL,
        marketType TEXT,
        strategyJson TEXT NOT NULL,
        position TEXT NOT NULL DEFAULT 'flat' CHECK(position IN ('flat', 'long', 'short')),
        entryPrice REAL,
        entryTime INTEGER,
        equity REAL NOT NULL DEFAULT 1.0,
        totalTrades INTEGER NOT NULL DEFAULT 0,
        winningTrades INTEGER NOT NULL DEFAULT 0,
        lastProcessedCandleTimestamp INTEGER,
        prevFastMA REAL,
        prevSlowMA REAL,
        currentFastMA REAL,
        currentSlowMA REAL,
        reinvestmentRate REAL NOT NULL DEFAULT 0.5,
        initialCapital REAL NOT NULL,
        lastReconfigTimestamp INTEGER,
        pendingReconfigureJson TEXT,
        autoOptimize INTEGER NOT NULL DEFAULT 0,
        autoOptimizeBacktestDays INTEGER NOT NULL DEFAULT 2,
        optimizationFrequency TEXT,
        lastReoptimizeTimestamp INTEGER,
        reoptimizeCount INTEGER NOT NULL DEFAULT 0,
        pendingLimitOrderJson TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);

    // Migration: Add pendingLimitOrderJson column if it doesn't exist
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN pendingLimitOrderJson TEXT`);
      console.log('📦 [DB] Added pendingLimitOrderJson column to soldiers table');
    } catch (e: any) {
      // Column already exists - ignore
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add name column if it doesn't exist (for custom soldier names)
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN name TEXT`);
      console.log('📦 [DB] Added name column to soldiers table');
    } catch (e: any) {
      // Column already exists - ignore
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add strategyType column (default 'ma' for existing soldiers)
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN strategyType TEXT NOT NULL DEFAULT 'ma'`);
      console.log('📦 [DB] Added strategyType column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add trendHunterStateJson column for Trend Hunter soldiers
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN trendHunterStateJson TEXT`);
      console.log('📦 [DB] Added trendHunterStateJson column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add confluenceStateJson column for Confluence soldiers
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN confluenceStateJson TEXT`);
      console.log('📦 [DB] Added confluenceStateJson column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add phStateJson column for PulseHunter V2 soldiers
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN phStateJson TEXT`);
      console.log('📦 [DB] Added phStateJson column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add optimizationFrequency column for autonomous scheduling
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN optimizationFrequency TEXT`);
      console.log('📦 [DB] Added optimizationFrequency column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add reoptimizeConfigJson column for storing re-optimization parameters
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN reoptimizeConfigJson TEXT`);
      console.log('📦 [DB] Added reoptimizeConfigJson column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add originalBTConfigJson — stores EXACT manual BT parameters for ReBackTest parity
    // WITHOUT this column, auto-ReBackTest tests only 1 combo instead of thousands (lost on restart)
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN originalBTConfigJson TEXT`);
      console.log('📦 [DB] Added originalBTConfigJson column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Add safety pause fields — without these, 2h recheck loop dies on restart
    const safetyColumns = [
      { name: 'safetyPausedAt', type: 'INTEGER' },
      { name: 'safetyPauseNextRecheckAt', type: 'INTEGER' },
      { name: 'stallDetectedAt', type: 'INTEGER' },
      { name: 'stallError', type: 'TEXT' },
      { name: 'stallRetryCount', type: 'INTEGER' },
      { name: 'stallNextRetryAt', type: 'INTEGER' },
      { name: 'stallRetryPhase', type: 'INTEGER' },
    ];
    for (const col of safetyColumns) {
      try {
        this.db.exec(`ALTER TABLE soldiers ADD COLUMN ${col.name} ${col.type}`);
        console.log(`📦 [DB] Added ${col.name} column to soldiers table`);
      } catch (e: any) {
        if (!e.message.includes('duplicate column')) {
          console.error('📦 [DB] Migration error:', e.message);
        }
      }
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS confluence_backtest_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        soldierId TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        startedAt INTEGER NOT NULL,
        completedAt INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        oldSettingsJson TEXT,
        newSettingsJson TEXT,
        metricsJson TEXT,
        error TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (soldierId) REFERENCES soldiers(id) ON DELETE CASCADE
      )
    `);

    // Trade logs table - separate for performance
    // CRITICAL: Using ON DELETE SET NULL instead of CASCADE to protect live trade history
    // When a soldier is deleted, trade logs are preserved with soldierId set to NULL
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS trade_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        soldierId TEXT,
        tradeId INTEGER NOT NULL,
        direction TEXT NOT NULL,
        entryTime TEXT,
        entryTimestamp INTEGER,
        entryPrice REAL,
        exitTime TEXT,
        exitTimestamp INTEGER,
        exitPrice REAL,
        pnlPercent REAL,
        pnlDollar REAL,
        status TEXT NOT NULL,
        source TEXT NOT NULL,
        logJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        FOREIGN KEY (soldierId) REFERENCES soldiers(id) ON DELETE CASCADE
      )
    `);

    // PulseHunter decision packets table (DecisionPacket per evaluation)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ph_decision_packets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        traceId TEXT NOT NULL UNIQUE,
        timestamp INTEGER NOT NULL,
        checkpointTs INTEGER,
        soldierId TEXT NOT NULL,
        symbol TEXT NOT NULL,
        profileId TEXT NOT NULL,
        triggerTF TEXT NOT NULL,
        barTimestamp INTEGER NOT NULL,
        candleFingerprint TEXT NOT NULL,
        decision TEXT NOT NULL,
        reasonCodes TEXT NOT NULL,
        regime TEXT NOT NULL,
        bias TEXT NOT NULL,
        packetJson TEXT NOT NULL,
        FOREIGN KEY(soldierId) REFERENCES soldiers(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_ph_packets_soldierId ON ph_decision_packets(soldierId);
      CREATE INDEX IF NOT EXISTS idx_ph_packets_timestamp ON ph_decision_packets(timestamp);
      CREATE INDEX IF NOT EXISTS idx_ph_packets_decision ON ph_decision_packets(decision);
    `);

    // Migration: Add checkpointTs for legacy databases
    try {
      this.db.exec(`ALTER TABLE ph_decision_packets ADD COLUMN checkpointTs INTEGER`);
      console.log('📦 [DB] Added checkpointTs column to ph_decision_packets');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        console.error('📦 [DB] Migration error:', e.message);
      }
    }

    // Migration: Ensure unique DecisionPacket per soldier/symbol/checkpoint
    // Clean legacy duplicates first so index creation does not fail.
    try {
      this.db.exec(`
        DELETE FROM ph_decision_packets
        WHERE checkpointTs IS NOT NULL
          AND id NOT IN (
            SELECT MIN(id)
            FROM ph_decision_packets
            WHERE checkpointTs IS NOT NULL
            GROUP BY soldierId, symbol, checkpointTs
          )
      `);

      this.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_ph_packets_unique_checkpoint
        ON ph_decision_packets(soldierId, symbol, checkpointTs)
        WHERE checkpointTs IS NOT NULL
      `);
    } catch (e: any) {
      console.error('📦 [DB] Migration warning (unique ph packet checkpoint index):', e.message);
    }

    // PulseHunter events table (lightweight events for radar universe)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ph_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        eventType TEXT NOT NULL,
        eventData TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ph_events_symbol ON ph_events(symbol);
      CREATE INDEX IF NOT EXISTS idx_ph_events_timestamp ON ph_events(timestamp);
    `);

    // Strategy history table - PERMANENT for active soldiers (audit trail)
    // Only deleted when soldier is permanently deleted
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS soldier_strategy_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        soldierId TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        triggerType TEXT NOT NULL,
        previousStrategyJson TEXT,
        newStrategyJson TEXT NOT NULL,
        topResultsJson TEXT,
        reason TEXT,
        status TEXT NOT NULL,
        deployed INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (soldierId) REFERENCES soldiers(id) ON DELETE CASCADE
      )
    `);

    // Signal logs table - separate for performance
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS signal_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        soldierId TEXT,
        timestamp INTEGER NOT NULL,
        candleTimestamp INTEGER NOT NULL,
        signal TEXT NOT NULL,
        action TEXT NOT NULL,
        logJson TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (soldierId) REFERENCES soldiers(id) ON DELETE SET NULL
      )
    `);

    // Candles table - for gap-filling and historical data
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS candles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume REAL NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(symbol, timeframe, timestamp)
      )
    `);

    // Create indexes for fast lookups
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_soldiers_accountId ON soldiers(accountId);
      CREATE INDEX IF NOT EXISTS idx_soldiers_status ON soldiers(status);
      CREATE INDEX IF NOT EXISTS idx_soldiers_symbol ON soldiers(symbol);
      CREATE INDEX IF NOT EXISTS idx_trade_logs_soldierId ON trade_logs(soldierId);
      CREATE INDEX IF NOT EXISTS idx_signal_logs_soldierId ON signal_logs(soldierId);
      CREATE INDEX IF NOT EXISTS idx_signal_logs_timestamp ON signal_logs(candleTimestamp);
      CREATE INDEX IF NOT EXISTS idx_candles_symbol_tf ON candles(symbol, timeframe);
      CREATE INDEX IF NOT EXISTS idx_candles_symbol_tf_ts ON candles(symbol, timeframe, timestamp);
      CREATE INDEX IF NOT EXISTS idx_cf_bt_history_soldierId ON confluence_backtest_history(soldierId);
      CREATE INDEX IF NOT EXISTS idx_cf_bt_history_startedAt ON confluence_backtest_history(startedAt);
      CREATE INDEX IF NOT EXISTS idx_strategy_history_soldierId ON soldier_strategy_history(soldierId);
      CREATE INDEX IF NOT EXISTS idx_strategy_history_timestamp ON soldier_strategy_history(timestamp);
    `);

    // Inspector findings table - Forensic Trade Integrity Inspector
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS inspector_findings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        runId TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        soldierId TEXT,
        symbol TEXT,
        tradeId INTEGER,
        signalLogId INTEGER,
        candleTimestamp INTEGER,
        area TEXT NOT NULL,
        checkId TEXT NOT NULL,
        issueType TEXT NOT NULL,
        severity TEXT NOT NULL CHECK(severity IN ('CRITICAL', 'WARNING')),
        expectedValue TEXT,
        actualValue TEXT,
        discrepancyPercent REAL,
        evidence TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE')),
        resolvedAt TEXT,
        resolvedBy TEXT,
        notes TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    // Inspector runs table - tracks each inspection run
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS inspector_runs (
        id TEXT PRIMARY KEY,
        startedAt TEXT NOT NULL,
        completedAt TEXT,
        trigger TEXT NOT NULL,
        soldiersInspected INTEGER NOT NULL DEFAULT 0,
        tradesInspected INTEGER NOT NULL DEFAULT 0,
        signalsInspected INTEGER NOT NULL DEFAULT 0,
        candlesInspected INTEGER NOT NULL DEFAULT 0,
        findingsTotal INTEGER NOT NULL DEFAULT 0,
        findingsCritical INTEGER NOT NULL DEFAULT 0,
        findingsWarning INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK(status IN ('RUNNING', 'COMPLETED', 'FAILED')),
        error TEXT,
        durationMs INTEGER
      )
    `);

    // Inspector indexes
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_findings_runId ON inspector_findings(runId);
      CREATE INDEX IF NOT EXISTS idx_findings_soldierId ON inspector_findings(soldierId);
      CREATE INDEX IF NOT EXISTS idx_findings_symbol ON inspector_findings(symbol);
      CREATE INDEX IF NOT EXISTS idx_findings_severity ON inspector_findings(severity);
      CREATE INDEX IF NOT EXISTS idx_findings_issueType ON inspector_findings(issueType);
      CREATE INDEX IF NOT EXISTS idx_findings_status ON inspector_findings(status);
    `);

    // Migration: add grouping/dedup columns to inspector_findings
    try {
      this.db.exec(`ALTER TABLE inspector_findings ADD COLUMN groupingKey TEXT`);
    } catch (e) { /* column already exists */ }
    try {
      this.db.exec(`ALTER TABLE inspector_findings ADD COLUMN occurrenceCount INTEGER NOT NULL DEFAULT 1`);
    } catch (e) { /* column already exists */ }
    try {
      this.db.exec(`ALTER TABLE inspector_findings ADD COLUMN firstSeenAt TEXT`);
    } catch (e) { /* column already exists */ }
    try {
      this.db.exec(`ALTER TABLE inspector_findings ADD COLUMN lastSeenAt TEXT`);
    } catch (e) { /* column already exists */ }
    try {
      this.db.exec(`ALTER TABLE inspector_findings ADD COLUMN sampleSignalLogIds TEXT`);
    } catch (e) { /* column already exists */ }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_findings_groupingKey ON inspector_findings(groupingKey);
    `);

    // Migration tracking table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        executedAt TEXT NOT NULL
      )
    `);

    // ═══════════════════════════════════════════════════════════════════════
    // PULSEHUNTER STRATEGY TABLES (Phase 1 - Parallel to Confluence)
    // ═══════════════════════════════════════════════════════════════════════
    
    // Attention events - records top gainers, volume spikes, funding extremes
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS attention_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        eventType TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        change24h REAL,
        volumeRatio REAL,
        fundingRate REAL,
        openInterest REAL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_attention_events_symbol ON attention_events(symbol);
      CREATE INDEX IF NOT EXISTS idx_attention_events_timestamp ON attention_events(timestamp);
      CREATE INDEX IF NOT EXISTS idx_attention_events_type ON attention_events(eventType);
    `);

    // Watch state - lifecycle state machine for instruments
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_state (
        symbol TEXT PRIMARY KEY,
        state TEXT NOT NULL DEFAULT 'ACTIVE',
        strategyMode TEXT NOT NULL DEFAULT 'pulsehunter',
        claimedBy TEXT,
        setupScore REAL NOT NULL DEFAULT 0,
        cyclePhase TEXT,
        lastTradeTimestamp INTEGER,
        lastUpdateTimestamp INTEGER NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (claimedBy) REFERENCES soldiers(id) ON DELETE SET NULL
      )
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_watch_state_state ON watch_state(state);
      CREATE INDEX IF NOT EXISTS idx_watch_state_claimed ON watch_state(claimedBy);
      CREATE INDEX IF NOT EXISTS idx_watch_state_mode ON watch_state(strategyMode);
    `);

    // Cycles - pump/crash cycle tracking for reversal strategies
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cycles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        startTimestamp INTEGER NOT NULL,
        peakTimestamp INTEGER,
        crashTimestamp INTEGER,
        lowTimestamp INTEGER,
        maxDrawdownPercent REAL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cycles_symbol ON cycles(symbol);
      CREATE INDEX IF NOT EXISTS idx_cycles_status ON cycles(status);
    `);

    // Universe config - for spot Top N strategies
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS universe_config (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        symbols TEXT NOT NULL,
        minVolume REAL,
        maxSpreadPercent REAL,
        lastUpdateTimestamp INTEGER NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    // Migration: Add PulseHunter config columns to soldiers table
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN strategyModeConfig TEXT`);
      this.logger.info('[Database] Added strategyModeConfig column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        this.logger.error('[Database] Migration error:', e);
      }
    }
    
    try {
      this.db.exec(`ALTER TABLE soldiers ADD COLUMN assignedSymbolPool TEXT`);
      this.logger.info('[Database] Added assignedSymbolPool column to soldiers table');
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) {
        this.logger.error('[Database] Migration error:', e);
      }
    }

    // Clean up duplicate signal log entries (keep only one per soldier+candleTimestamp)
    this.cleanupDuplicateSignalLogs();

    // ═══════════════════════════════════════════════════════════════════════
    // CRITICAL MIGRATION: Remove ON DELETE CASCADE from trade_logs
    // This protects live trade history from accidental deletion when soldiers are removed
    // ═══════════════════════════════════════════════════════════════════════
    this.migrateTradeLogsRemoveCascade();
    this.migrateTradeLogsSoldierIdNullable();

    this.logger.info('[Database] Tables created/verified');
  }

  /**
   * Remove duplicate signal log entries (keep oldest entry per soldier+candleTimestamp)
   */
  private cleanupDuplicateSignalLogs(): void {
    if (!this.db) return;
    
    try {
      // Delete duplicate entries, keeping only the one with the lowest id for each soldier+candleTimestamp
      const result = this.db.prepare(`
        DELETE FROM signal_logs 
        WHERE id NOT IN (
          SELECT MIN(id) FROM signal_logs 
          GROUP BY soldierId, candleTimestamp
        )
      `).run();
      
      if (result.changes > 0) {
        this.logger.info(`[Database] Cleaned up ${result.changes} duplicate signal log entries`);
      }
    } catch (err) {
      this.logger.warn('[Database] Failed to cleanup duplicate signal logs:', err as Error);
    }
  }

  /**
   * CRITICAL MIGRATION: Remove ON DELETE CASCADE from trade_logs table
   * 
   * This migration recreates the trade_logs table WITHOUT the CASCADE constraint
   * to protect live trade history from being deleted when soldiers are removed.
   * 
   * SQLite doesn't support ALTER TABLE to modify foreign key constraints,
   * so we need to:
   * 1. Create a new table without CASCADE
   * 2. Copy all data
   * 3. Drop old table
   * 4. Rename new table
   */
  private migrateTradeLogsRemoveCascade(): void {
    if (!this.db) return;
    
    const migrationName = 'remove_trade_logs_cascade_v1';
    
    // Check if migration already run
    if (this.hasMigrationRun(migrationName)) {
      return;
    }

    this.logger.info('[Database] Starting CRITICAL migration: Remove ON DELETE CASCADE from trade_logs');

    try {
      // Start transaction for safety
      this.db.exec('BEGIN TRANSACTION');

      // 1. Create new table without ON DELETE CASCADE
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS trade_logs_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          soldierId TEXT,
          tradeId INTEGER NOT NULL,
          direction TEXT NOT NULL,
          entryTime TEXT,
          entryTimestamp INTEGER,
          entryPrice REAL,
          exitTime TEXT,
          exitTimestamp INTEGER,
          exitPrice REAL,
          pnlPercent REAL,
          pnlDollar REAL,
          status TEXT NOT NULL,
          source TEXT NOT NULL,
          logJson TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          FOREIGN KEY (soldierId) REFERENCES soldiers(id) ON DELETE SET NULL
        )
      `);

      // 2. Copy all existing data
      this.db.exec(`
        INSERT INTO trade_logs_new 
        SELECT * FROM trade_logs
      `);

      // 3. Drop old table
      this.db.exec('DROP TABLE trade_logs');

      // 4. Rename new table
      this.db.exec('ALTER TABLE trade_logs_new RENAME TO trade_logs');

      // 5. Recreate index
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_trade_logs_soldierId ON trade_logs(soldierId)');

      // Commit transaction
      this.db.exec('COMMIT');

      // Record migration as complete
      this.recordMigration(migrationName);

      this.logger.info('[Database] ✅ CRITICAL migration complete: trade_logs now protected from cascade delete');
      console.log('🛡️ [DB-MIGRATION] trade_logs table migrated: ON DELETE CASCADE → ON DELETE SET NULL');
      console.log('🛡️ [DB-MIGRATION] Live trade history is now protected from accidental deletion');

    } catch (err: any) {
      // Rollback on error
      try {
        this.db.exec('ROLLBACK');
      } catch (rollbackErr) {
        // Ignore rollback errors
      }

      this.logger.error('[Database] CRITICAL migration failed:', err);
      console.error('❌ [DB-MIGRATION] Failed to migrate trade_logs:', err.message);
      
      // Don't throw - allow app to continue with old schema
      // The CASCADE behavior remains but app is functional
    }
  }

  /**
   * Get the raw database instance for advanced operations
   */
  public getDb(): Database.Database {
    if (!this.db) throw new Error('Database not initialized');
    return this.db;
  }

  /**
   * Check if a migration has been run
   */
  public hasMigrationRun(migrationName: string): boolean {
    if (!this.db) throw new Error('Database not initialized');
    const result = this.db.prepare('SELECT 1 FROM migrations WHERE name = ?').get(migrationName);
    return !!result;
  }

  /**
   * Record a migration as completed
   */
  public recordMigration(migrationName: string): void {
    if (!this.db) throw new Error('Database not initialized');
    this.db.prepare('INSERT INTO migrations (name, executedAt) VALUES (?, ?)').run(
      migrationName,
      new Date().toISOString()
    );
  }

  // ==================== ACCOUNT OPERATIONS ====================

  /**
   * Get all accounts
   */
  public getAllAccounts(): AccountRecord[] {
    if (!this.db) throw new Error('Database not initialized');
    return this.db.prepare('SELECT * FROM accounts').all() as AccountRecord[];
  }

  /**
   * Get account by accountId
   */
  public getAccount(accountId: string): AccountRecord | undefined {
    if (!this.db) throw new Error('Database not initialized');
    return this.db.prepare('SELECT * FROM accounts WHERE accountId = ?').get(accountId) as AccountRecord | undefined;
  }

  /**
   * Save or update account
   */
  public saveAccount(account: Omit<AccountRecord, 'createdAt' | 'updatedAt'> & { id?: string }): void {
    if (!this.db) throw new Error('Database not initialized');
    const now = new Date().toISOString();
    const id = account.id || `acc_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    this.db.prepare(`
      INSERT INTO accounts (id, accountId, exchange, apiKey, apiSecret, password, subAccount, riskProfileLink, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(accountId) DO UPDATE SET
        exchange = excluded.exchange,
        apiKey = excluded.apiKey,
        apiSecret = excluded.apiSecret,
        password = excluded.password,
        subAccount = excluded.subAccount,
        riskProfileLink = excluded.riskProfileLink,
        updatedAt = excluded.updatedAt
    `).run(id, account.accountId, account.exchange, account.apiKey, account.apiSecret, 
           account.password || null, account.subAccount || null, account.riskProfileLink, now, now);
  }

  /**
   * Delete account
   */
  public deleteAccount(accountId: string): void {
    if (!this.db) throw new Error('Database not initialized');
    this.db.prepare('DELETE FROM accounts WHERE accountId = ?').run(accountId);
  }

  // ==================== PROFILE OPERATIONS ====================

  /**
   * Get all profiles
   */
  public getAllProfiles(): ProfileRecord[] {
    if (!this.db) throw new Error('Database not initialized');
    return this.db.prepare('SELECT * FROM profiles').all() as ProfileRecord[];
  }

  /**
   * Get profile by key
   */
  public getProfile(profileKey: string): ProfileRecord | undefined {
    if (!this.db) throw new Error('Database not initialized');
    return this.db.prepare('SELECT * FROM profiles WHERE profileKey = ?').get(profileKey) as ProfileRecord | undefined;
  }

  /**
   * Save or update profile
   */
  public saveProfile(profile: Omit<ProfileRecord, 'id' | 'createdAt' | 'updatedAt'>): void {
    if (!this.db) throw new Error('Database not initialized');
    const now = new Date().toISOString();
    const id = `prof_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    this.db.prepare(`
      INSERT INTO profiles (id, name, profileKey, soldiers, initialCapitalU, goalTarget, reinvestPercent, leverage, direction, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(profileKey) DO UPDATE SET
        name = excluded.name,
        soldiers = excluded.soldiers,
        initialCapitalU = excluded.initialCapitalU,
        goalTarget = excluded.goalTarget,
        reinvestPercent = excluded.reinvestPercent,
        leverage = excluded.leverage,
        direction = excluded.direction,
        updatedAt = excluded.updatedAt
    `).run(id, profile.name, profile.profileKey, profile.soldiers, profile.initialCapitalU,
           profile.goalTarget, profile.reinvestPercent, profile.leverage, profile.direction, now, now);
  }

  // ==================== STRATEGY CONFIG OPERATIONS ====================

  /**
   * Get strategy config for account
   */
  public getStrategyConfig(accountId: string): any | undefined {
    if (!this.db) throw new Error('Database not initialized');
    const record = this.db.prepare('SELECT configJson FROM strategies WHERE accountId = ?').get(accountId) as { configJson: string } | undefined;
    return record ? JSON.parse(record.configJson) : undefined;
  }

  /**
   * Get global strategy config (no account prefix)
   */
  public getGlobalStrategyConfig(): any | undefined {
    return this.getStrategyConfig('__global__');
  }

  /**
   * Save strategy config
   */
  public saveStrategyConfig(accountId: string, config: any): void {
    if (!this.db) throw new Error('Database not initialized');
    const now = new Date().toISOString();
    const id = `strat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    this.db.prepare(`
      INSERT INTO strategies (id, accountId, configJson, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(accountId) DO UPDATE SET
        configJson = excluded.configJson,
        updatedAt = excluded.updatedAt
    `).run(id, accountId, JSON.stringify(config), now, now);
  }

  // ==================== SOLDIER OPERATIONS ====================

  /**
   * Get all soldiers
   */
  public getAllSoldiers(): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const soldiers = this.db.prepare('SELECT * FROM soldiers').all() as any[];
    return soldiers.map(s => this.deserializeSoldier(s));
  }

  /**
   * Get soldiers by account ID
   */
  public getSoldiersByAccount(accountId: string): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const soldiers = this.db.prepare('SELECT * FROM soldiers WHERE accountId = ?').all(accountId) as any[];
    return soldiers.map(s => this.deserializeSoldier(s));
  }

  /**
   * Get soldiers by status (active, paused, etc.)
   */
  public getSoldiersByStatus(status: string): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const soldiers = this.db.prepare('SELECT * FROM soldiers WHERE status = ?').all(status) as any[];
    return soldiers.map(s => this.deserializeSoldier(s));
  }

  /**
   * Get active soldiers (active, exit_only, or paused)
   * Paused soldiers must be loaded so safety-pause recheck and stall-retry loops
   * can find them and attempt recovery after server restarts.
   */
  public getActiveSoldiers(): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const soldiers = this.db.prepare("SELECT * FROM soldiers WHERE status IN ('active', 'exit_only', 'paused')").all() as any[];
    return soldiers.map(s => this.deserializeSoldier(s));
  }

  /**
   * Get soldier by ID
   */
  public getSoldier(soldierId: string): any | undefined {
    if (!this.db) throw new Error('Database not initialized');
    const soldier = this.db.prepare('SELECT * FROM soldiers WHERE id = ?').get(soldierId);
    return soldier ? this.deserializeSoldier(soldier) : undefined;
  }

  /**
   * Save soldier - optimized for < 10ms writes
   */
  public saveSoldier(soldier: any): void {
    if (!this.db) throw new Error('Database not initialized');
    const now = new Date().toISOString();
    
    // Serialize JSON fields
    const strategyJson = JSON.stringify(soldier.strategy || {});
    const pendingReconfigureJson = soldier.pendingReconfigure ? JSON.stringify(soldier.pendingReconfigure) : null;
    const pendingLimitOrderJson = soldier.pendingLimitOrder ? JSON.stringify(soldier.pendingLimitOrder) : null;
    const trendHunterStateJson = soldier.trendHunterState ? JSON.stringify(soldier.trendHunterState) : null;
    const confluenceStateJson = soldier.confluenceState ? JSON.stringify(soldier.confluenceState) : null;
    const phStateJson = soldier.phState ? JSON.stringify(soldier.phState) : null;
    const reoptimizeConfigJson = soldier.reoptimizeConfig ? JSON.stringify(soldier.reoptimizeConfig) : null;
    const originalBTConfigJson = soldier.originalBTConfig ? JSON.stringify(soldier.originalBTConfig) : null;
    
    const stmt = this.db.prepare(`
      INSERT INTO soldiers (
        id, name, accountId, symbol, mode, status, direction, capital, leverage, timeframe, marketType,
        strategyType, strategyJson, trendHunterStateJson, confluenceStateJson, phStateJson,
        position, entryPrice, entryTime, equity, totalTrades, winningTrades,
        lastProcessedCandleTimestamp, prevFastMA, prevSlowMA, currentFastMA, currentSlowMA,
        reinvestmentRate, initialCapital, lastReconfigTimestamp, pendingReconfigureJson,
        autoOptimize, autoOptimizeBacktestDays, optimizationFrequency, lastReoptimizeTimestamp, reoptimizeCount,
        pendingLimitOrderJson, reoptimizeConfigJson, originalBTConfigJson,
        safetyPausedAt, safetyPauseNextRecheckAt,
        stallDetectedAt, stallError, stallRetryCount, stallNextRetryAt, stallRetryPhase,
        createdAt, updatedAt
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        name = COALESCE(excluded.name, name),
        status = excluded.status,
        capital = excluded.capital,
        strategyType = excluded.strategyType,
        strategyJson = excluded.strategyJson,
        trendHunterStateJson = excluded.trendHunterStateJson,
        confluenceStateJson = excluded.confluenceStateJson,
        phStateJson = excluded.phStateJson,
        position = excluded.position,
        entryPrice = excluded.entryPrice,
        entryTime = excluded.entryTime,
        equity = excluded.equity,
        totalTrades = excluded.totalTrades,
        winningTrades = excluded.winningTrades,
        lastProcessedCandleTimestamp = excluded.lastProcessedCandleTimestamp,
        prevFastMA = excluded.prevFastMA,
        prevSlowMA = excluded.prevSlowMA,
        currentFastMA = excluded.currentFastMA,
        currentSlowMA = excluded.currentSlowMA,
        reinvestmentRate = excluded.reinvestmentRate,
        lastReconfigTimestamp = excluded.lastReconfigTimestamp,
        pendingReconfigureJson = excluded.pendingReconfigureJson,
        autoOptimize = excluded.autoOptimize,
        autoOptimizeBacktestDays = excluded.autoOptimizeBacktestDays,
        optimizationFrequency = excluded.optimizationFrequency,
        lastReoptimizeTimestamp = excluded.lastReoptimizeTimestamp,
        reoptimizeCount = excluded.reoptimizeCount,
        pendingLimitOrderJson = excluded.pendingLimitOrderJson,
        reoptimizeConfigJson = excluded.reoptimizeConfigJson,
        originalBTConfigJson = excluded.originalBTConfigJson,
        safetyPausedAt = excluded.safetyPausedAt,
        safetyPauseNextRecheckAt = excluded.safetyPauseNextRecheckAt,
        stallDetectedAt = excluded.stallDetectedAt,
        stallError = excluded.stallError,
        stallRetryCount = excluded.stallRetryCount,
        stallNextRetryAt = excluded.stallNextRetryAt,
        stallRetryPhase = excluded.stallRetryPhase,
        updatedAt = excluded.updatedAt
    `);

    stmt.run(
      soldier.id,
      soldier.name || null,  // Custom soldier name (null if not set)
      soldier.accountId,
      soldier.symbol,
      soldier.mode || 'paper',
      soldier.status || 'active',
      soldier.direction || 'both',
      soldier.capital || 0,
      soldier.leverage || 1,
      soldier.timeframe || '3m',
      soldier.marketType || null,
      soldier.strategyType || 'ma',  // Strategy type: 'ma', 'trend-hunter', or 'confluence'
      strategyJson,
      trendHunterStateJson,  // Trend Hunter state (null for MA soldiers)
      confluenceStateJson,   // Confluence state (null for non-Confluence soldiers)
      phStateJson,           // PulseHunter V2 state (null for non-PulseHunter soldiers)
      soldier.position || 'flat',
      soldier.entryPrice || null,
      soldier.entryTime || null,
      soldier.equity ?? 1.0,
      soldier.totalTrades || 0,
      soldier.winningTrades || 0,
      soldier.lastProcessedCandleTimestamp || null,
      soldier.prevFastMA || null,
      soldier.prevSlowMA || null,
      soldier.currentFastMA || null,
      soldier.currentSlowMA || null,
      soldier.reinvestmentRate ?? 0.5,
      soldier.initialCapital || soldier.capital || 0,
      soldier.lastReconfigTimestamp || null,
      pendingReconfigureJson,
      soldier.autoOptimize ? 1 : 0,
      soldier.autoOptimizeBacktestDays || 2,
      soldier.optimizationFrequency || null,
      soldier.lastReoptimizeTimestamp || null,
      soldier.reoptimizeCount || 0,
      pendingLimitOrderJson,
      reoptimizeConfigJson,
      originalBTConfigJson,
      soldier.safetyPausedAt || null,
      soldier.safetyPauseNextRecheckAt || null,
      soldier.stallDetectedAt || null,
      soldier.stallError || null,
      soldier.stallRetryCount || null,
      soldier.stallNextRetryAt || null,
      soldier.stallRetryPhase || null,
      soldier.createdAt || now,
      now
    );
  }

  public addConfluenceBacktestHistory(entry: {
    soldierId: string;
    trigger: string;
    status: string;
    startedAt: number;
    completedAt?: number | null;
    attempts?: number;
    oldSettings?: any;
    newSettings?: any;
    metrics?: any;
    error?: string | null;
  }): number {
    if (!this.db) throw new Error('Database not initialized');
    const res = this.db.prepare(`
      INSERT INTO confluence_backtest_history (
        soldierId, trigger, status, startedAt, completedAt, attempts,
        oldSettingsJson, newSettingsJson, metricsJson, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.soldierId,
      entry.trigger,
      entry.status,
      entry.startedAt,
      entry.completedAt ?? null,
      entry.attempts ?? 0,
      entry.oldSettings ? JSON.stringify(entry.oldSettings) : null,
      entry.newSettings ? JSON.stringify(entry.newSettings) : null,
      entry.metrics ? JSON.stringify(entry.metrics) : null,
      entry.error ?? null
    );
    return Number(res.lastInsertRowid);
  }

  public getConfluenceBacktestHistory(soldierId: string, limit: number = 50): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const rows = this.db.prepare(`
      SELECT * FROM confluence_backtest_history
      WHERE soldierId = ?
      ORDER BY startedAt DESC
      LIMIT ?
    `).all(soldierId, limit) as any[];

    return rows.map(r => ({
      ...r,
      oldSettings: r.oldSettingsJson ? JSON.parse(r.oldSettingsJson) : null,
      newSettings: r.newSettingsJson ? JSON.parse(r.newSettingsJson) : null,
      metrics: r.metricsJson ? JSON.parse(r.metricsJson) : null
    }));
  }

  /**
   * Update soldier status only - very fast operation
   */
  public updateSoldierStatus(soldierId: string, status: string): void {
    if (!this.db) throw new Error('Database not initialized');
    this.db.prepare('UPDATE soldiers SET status = ?, updatedAt = ? WHERE id = ?')
      .run(status, new Date().toISOString(), soldierId);
  }

  /**
   * Update soldier configuration in database
   * Preserves core data and updates strategy-specific state
   */
  public updateSoldier(soldierId: string, updatedSoldier: any): void {
    if (!this.db) throw new Error('Database not initialized');
    
    // Use saveSoldier which already handles upsert logic
    this.saveSoldier({ ...updatedSoldier, id: soldierId });
    this.logger.info(`[Database] Updated soldier ${soldierId}`);
  }

  /**
   * Get all trades for a specific soldier
   * Returns array of trade objects with PnL data
   */
  public getSoldierTrades(soldierId: string): any[] {
    if (!this.db) throw new Error('Database not initialized');
    
    const trades = this.db.prepare(`
      SELECT logJson, entryTime, exitTime, direction, entryPrice, exitPrice, 
             pnlPercent, pnlDollar, status
      FROM trade_logs 
      WHERE soldierId = ? 
      ORDER BY entryTimestamp ASC
    `).all(soldierId) as any[];
    
    return trades.map(t => {
      const parsed = JSON.parse(t.logJson || '{}');
      return {
        ...parsed,
        entryTime: t.entryTime,
        exitTime: t.exitTime,
        direction: t.direction,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        netPnlPercent: t.pnlPercent || parsed.pnlPercent || 0,
        netPnl: t.pnlDollar || parsed.pnlDollar || 0,
        status: t.status
      };
    });
  }

  /**
   * Delete soldier
   */
  public deleteSoldier(soldierId: string): void {
    if (!this.db) throw new Error('Database not initialized');
    // Trade logs and signal logs cascade delete
    this.db.prepare('DELETE FROM soldiers WHERE id = ?').run(soldierId);
  }

  /**
   * Deserialize soldier from database record
   */
  private deserializeSoldier(record: any): any {
    // Parse confluenceState and apply migrations
    let confluenceState = record.confluenceStateJson ? JSON.parse(record.confluenceStateJson) : undefined;
    if (confluenceState) {
      // Backwards-compat: some older records used `checkInterval` instead of `checkIntervalTf`
      if (!confluenceState.checkIntervalTf && confluenceState.checkInterval) {
        confluenceState.checkIntervalTf = confluenceState.checkInterval;
      }
      if (!confluenceState.checkInterval && confluenceState.checkIntervalTf) {
        confluenceState.checkInterval = confluenceState.checkIntervalTf;
      }
      // Ensure hardSlPercent has a sensible default
      if (!confluenceState.hardSlPercent || confluenceState.hardSlPercent === 0) {
        confluenceState.hardSlPercent = 3;
      }

      const slType = (confluenceState as any).slType;
      if (slType === 'fixed' || slType === 'atr') {
        (confluenceState as any).slType = 'atr2x';
      }
    }

    const reoptimizeConfig = record.reoptimizeConfigJson ? JSON.parse(record.reoptimizeConfigJson) : undefined;
    if (reoptimizeConfig?.testSlTypes && Array.isArray(reoptimizeConfig.testSlTypes)) {
      reoptimizeConfig.testSlTypes = reoptimizeConfig.testSlTypes.filter((t: any) => t !== 'fixed');
    }

    const originalBTConfig = record.originalBTConfigJson ? JSON.parse(record.originalBTConfigJson) : undefined;
    
    return {
      ...record,
      strategyType: record.strategyType || 'ma',  // Default to 'ma' for existing soldiers
      strategy: JSON.parse(record.strategyJson || '{}'),
      trendHunterState: record.trendHunterStateJson ? JSON.parse(record.trendHunterStateJson) : undefined,
      confluenceState,
      phState: record.phStateJson ? JSON.parse(record.phStateJson) : undefined,
      pendingReconfigure: record.pendingReconfigureJson ? JSON.parse(record.pendingReconfigureJson) : null,
      pendingLimitOrder: record.pendingLimitOrderJson ? JSON.parse(record.pendingLimitOrderJson) : undefined,
      reoptimizeConfig,
      originalBTConfig,
      autoOptimize: !!record.autoOptimize,
      optimizationFrequency: record.optimizationFrequency || null,
      // Safety pause fields (persisted so 2h recheck loop survives restarts)
      safetyPausedAt: record.safetyPausedAt || undefined,
      safetyPauseNextRecheckAt: record.safetyPauseNextRecheckAt || undefined,
      // Stall pause fields
      stallDetectedAt: record.stallDetectedAt || undefined,
      stallError: record.stallError || undefined,
      stallRetryCount: record.stallRetryCount || undefined,
      stallNextRetryAt: record.stallNextRetryAt || undefined,
      stallRetryPhase: record.stallRetryPhase || undefined,
      // Load trade log and signal log separately
      tradeLog: this.getTradeLogs(record.id),
      signalLog: this.getSignalLogs(record.id)
    };
  }

  // ==================== TRADE LOG OPERATIONS ====================

  /**
   * Get trade logs for soldier
   */
  public getTradeLogs(soldierId: string): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const logs = this.db.prepare('SELECT logJson FROM trade_logs WHERE soldierId = ? ORDER BY tradeId ASC').all(soldierId) as any[];
    return logs.map(l => JSON.parse(l.logJson));
  }

  /**
   * Add trade log entry
   */
  public addTradeLog(soldierId: string, trade: any): void {
    if (!this.db) throw new Error('Database not initialized');
    this.db.prepare(`
      INSERT INTO trade_logs (soldierId, tradeId, direction, entryTime, entryTimestamp, entryPrice, exitTime, exitTimestamp, exitPrice, pnlPercent, pnlDollar, status, source, logJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      soldierId,
      trade.id || 0,
      trade.direction || 'long',
      trade.entryTime || null,
      trade.entryTimestamp || null,
      trade.entryPrice || null,
      trade.exitTime || null,
      trade.exitTimestamp || null,
      trade.exitPrice || null,
      trade.pnlPercent || null,
      trade.pnlDollar || null,
      trade.status || 'open',
      trade.source || 'PAPER',
      JSON.stringify(trade),
      new Date().toISOString()
    );
  }

  /**
   * Update trade log (for closing trades)
   */
  public updateTradeLog(soldierId: string, tradeId: number, updates: any): void {
    if (!this.db) throw new Error('Database not initialized');
    
    // Get existing trade
    const existing = this.db.prepare('SELECT logJson FROM trade_logs WHERE soldierId = ? AND tradeId = ?').get(soldierId, tradeId) as any;
    if (!existing) return;
    
    const trade = { ...JSON.parse(existing.logJson), ...updates };
    
    this.db.prepare(`
      UPDATE trade_logs SET
        exitTime = ?,
        exitTimestamp = ?,
        exitPrice = ?,
        pnlPercent = ?,
        pnlDollar = ?,
        status = ?,
        logJson = ?
      WHERE soldierId = ? AND tradeId = ?
    `).run(
      trade.exitTime,
      trade.exitTimestamp,
      trade.exitPrice,
      trade.pnlPercent,
      trade.pnlDollar,
      trade.status,
      JSON.stringify(trade),
      soldierId,
      tradeId
    );
  }

  /**
   * Replace all trade logs for a soldier (for migration/import)
   */
  public replaceTradeLogs(soldierId: string, trades: any[]): void {
    if (!this.db) throw new Error('Database not initialized');
    
    const deleteStmt = this.db.prepare('DELETE FROM trade_logs WHERE soldierId = ?');
    const insertStmt = this.db.prepare(`
      INSERT INTO trade_logs (soldierId, tradeId, direction, entryTime, entryTimestamp, entryPrice, exitTime, exitTimestamp, exitPrice, pnlPercent, pnlDollar, status, source, logJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    const transaction = this.db.transaction(() => {
      deleteStmt.run(soldierId);
      for (const trade of trades) {
        insertStmt.run(
          soldierId,
          trade.id || 0,
          trade.direction || 'long',
          trade.entryTime || null,
          trade.entryTimestamp || null,
          trade.entryPrice || null,
          trade.exitTime || null,
          trade.exitTimestamp || null,
          trade.exitPrice || null,
          trade.pnlPercent || null,
          trade.pnlDollar || null,
          trade.status || 'closed',
          trade.source || 'PAPER',
          JSON.stringify(trade),
          new Date().toISOString()
        );
      }
    });
    
    transaction();
  }

  // ==================== SIGNAL LOG OPERATIONS ====================

  private readonly MAX_SIGNAL_LOG_ENTRIES = 5000;

  /**
   * Get signal logs for soldier (last N entries)
   */
  public getSignalLogs(soldierId: string, limit: number = this.MAX_SIGNAL_LOG_ENTRIES): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const logs = this.db.prepare(`
      SELECT logJson FROM signal_logs 
      WHERE soldierId = ? 
      ORDER BY candleTimestamp DESC 
      LIMIT ?
    `).all(soldierId, limit) as any[];
    
    // Return in chronological order
    return logs.map(l => JSON.parse(l.logJson)).reverse();
  }

  /**
   * Add signal log entry with rolling buffer (with deduplication)
   */
  public addSignalLog(soldierId: string, signal: any): void {
    if (!this.db) throw new Error('Database not initialized');
    
    // Check if entry already exists for this soldier + candleTimestamp (prevent duplicates)
    const existing = this.db.prepare(`
      SELECT id FROM signal_logs WHERE soldierId = ? AND candleTimestamp = ?
    `).get(soldierId, signal.candleTimestamp);
    
    if (existing) {
      // Entry already exists, skip insertion
      return;
    }
    
    // Insert new entry
    this.db.prepare(`
      INSERT INTO signal_logs (soldierId, timestamp, candleTimestamp, signal, action, logJson)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      soldierId,
      signal.timestamp,
      signal.candleTimestamp,
      signal.signal,
      signal.action,
      JSON.stringify(signal)
    );
    
    // Trim old entries beyond rolling buffer
    this.db.prepare(`
      DELETE FROM signal_logs WHERE soldierId = ? AND id NOT IN (
        SELECT id FROM signal_logs WHERE soldierId = ? ORDER BY candleTimestamp DESC LIMIT ?
      )
    `).run(soldierId, soldierId, this.MAX_SIGNAL_LOG_ENTRIES);
  }

  /**
   * Insert signal log entry (alias for addSignalLog for consistency)
   */
  public insertSignalLog(soldierId: string, signal: any): void {
    this.addSignalLog(soldierId, signal);
  }

  /**
   * Replace all signal logs for a soldier (for migration/import)
   */
  public replaceSignalLogs(soldierId: string, signals: any[]): void {
    if (!this.db) throw new Error('Database not initialized');
    
    const deleteStmt = this.db.prepare('DELETE FROM signal_logs WHERE soldierId = ?');
    const insertStmt = this.db.prepare(`
      INSERT INTO signal_logs (soldierId, timestamp, candleTimestamp, signal, action, logJson)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    // Keep only last N entries
    const trimmedSignals = signals.slice(-this.MAX_SIGNAL_LOG_ENTRIES);
    
    const transaction = this.db.transaction(() => {
      deleteStmt.run(soldierId);
      for (const signal of trimmedSignals) {
        insertStmt.run(
          soldierId,
          signal.timestamp,
          signal.candleTimestamp,
          signal.signal,
          signal.action,
          JSON.stringify(signal)
        );
      }
    });
    
    transaction();
  }

  /**
   * Clear all signal logs for a soldier
   */
  public clearSignalLogs(soldierId: string): void {
    if (!this.db) throw new Error('Database not initialized');
    this.db.prepare('DELETE FROM signal_logs WHERE soldierId = ?').run(soldierId);
  }

  public savePHDecisionPacket(packet: any): boolean {
    if (!this.db) throw new Error('Database not initialized');
    
    // Check if packet already exists for this checkpoint (use manual check since partial index can't use ON CONFLICT)
    if (packet.checkpointTs) {
      const existing = this.db.prepare(`
        SELECT 1 FROM ph_decision_packets 
        WHERE soldierId = ? AND symbol = ? AND checkpointTs = ?
        LIMIT 1
      `).get(packet.soldierId, packet.symbol, packet.checkpointTs);
      
      if (existing) {
        this.logger.warn(
          `[PulseHunter] duplicate prevented for ${packet.symbol} checkpoint=${packet.checkpointTs} soldier=${packet.soldierId}`
        );
        return false;
      }
    }
    
    // Prepare parameters with explicit values and validation
    const params = [
      packet.traceId,
      packet.timestamp,
      packet.checkpointTs ?? packet.barTimestamp,
      packet.soldierId,
      packet.symbol,
      packet.profileId,
      packet.triggerTF,
      packet.barTimestamp,
      packet.candleFingerprint,
      packet.decision,
      JSON.stringify(packet.reasonCodes || []),
      packet.regime,
      packet.bias,
      JSON.stringify(packet)
    ];
    
    // Validate all parameters are defined
    if (params.length !== 14) {
      throw new Error(`Expected 14 parameters, got ${params.length}`);
    }
    
    // Check for undefined parameters
    const undefinedIndices = params.map((p, i) => p === undefined ? i : -1).filter(i => i >= 0);
    if (undefinedIndices.length > 0) {
      const labels = ['traceId', 'timestamp', 'checkpointTs', 'soldierId', 'symbol', 'profileId', 
                      'triggerTF', 'barTimestamp', 'candleFingerprint', 'decision', 'reasonCodes', 
                      'regime', 'bias', 'packetJson'];
      const undefinedFields = undefinedIndices.map(i => labels[i]);
      this.logger.error(`[PH] Undefined packet fields: ${undefinedFields.join(', ')}`);
      this.logger.error(`[PH] Full packet: ${JSON.stringify(packet, null, 2)}`);
      throw new Error(`Packet has undefined fields: ${undefinedFields.join(', ')}`);
    }
    
    let result;
    try {
      result = this.db.prepare(`
        INSERT INTO ph_decision_packets 
        (traceId, timestamp, checkpointTs, soldierId, symbol, profileId, triggerTF, barTimestamp, 
         candleFingerprint, decision, reasonCodes, regime, bias, packetJson)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(traceId) DO NOTHING
      `).run(
        packet.traceId,
        packet.timestamp,
        packet.checkpointTs ?? packet.barTimestamp,
        packet.soldierId,
        packet.symbol,
        packet.profileId,
        packet.triggerTF,
        packet.barTimestamp,
        packet.candleFingerprint,
        packet.decision,
        JSON.stringify(packet.reasonCodes || []),
        JSON.stringify(packet.regime),
        JSON.stringify(packet.bias),
        JSON.stringify(packet)
      );
    } catch (err: any) {
      this.logger.error(`[PH] INSERT failed: ${err.message}`);
      this.logger.error(`[PH] Packet: ${JSON.stringify({
        traceId: packet.traceId,
        symbol: packet.symbol,
        decision: packet.decision,
        regime: packet.regime,
        bias: packet.bias,
        profileId: packet.profileId,
        triggerTF: packet.triggerTF
      })}`);
      throw err;
    }

    if (result.changes === 0) {
      this.logger.warn(
        `[PulseHunter] duplicate traceId for ${packet.symbol} traceId=${packet.traceId}`
      );
      return false;
    }

    return true;
  }

  public hasPHDecisionPacketForCheckpoint(soldierId: string, symbol: string, checkpointTs: number): boolean {
    if (!this.db) throw new Error('Database not initialized');
    const row = this.db.prepare(`
      SELECT 1
      FROM ph_decision_packets
      WHERE soldierId = ? AND symbol = ? AND checkpointTs = ?
      LIMIT 1
    `).get(soldierId, symbol, checkpointTs) as { 1?: number } | undefined;
    return !!row;
  }

  public getPHDecisionPackets(soldierId: string, limit: number = 100): any[] {
    if (!this.db) throw new Error('Database not initialized');
    const rows = this.db.prepare(`
      SELECT packetJson FROM ph_decision_packets WHERE soldierId = ? ORDER BY timestamp DESC LIMIT ?
    `).all(soldierId, limit);
    return rows.map((row: any) => JSON.parse(row.packetJson));
  }

  // ==================== UTILITY OPERATIONS ====================

  /**
   * Run a transaction
   */
  public transaction<T>(fn: () => T): T {
    if (!this.db) throw new Error('Database not initialized');
    return this.db.transaction(fn)();
  }

  /**
   * Close database connection
   */
  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.initialized = false;
      this.logger.info('[Database] Connection closed');
    }
  }

  /**
   * Get database stats
   */
  public getStats(): { soldiers: number; accounts: number; tradeLogs: number; signalLogs: number; candles: number } {
    if (!this.db) throw new Error('Database not initialized');
    
    const soldiers = (this.db.prepare('SELECT COUNT(*) as count FROM soldiers').get() as any).count;
    const accounts = (this.db.prepare('SELECT COUNT(*) as count FROM accounts').get() as any).count;
    const tradeLogs = (this.db.prepare('SELECT COUNT(*) as count FROM trade_logs').get() as any).count;
    const signalLogs = (this.db.prepare('SELECT COUNT(*) as count FROM signal_logs').get() as any).count;
    const candles = (this.db.prepare('SELECT COUNT(*) as count FROM candles').get() as any)?.count || 0;
    
    return { soldiers, accounts, tradeLogs, signalLogs, candles };
  }

  // ==================== CANDLE OPERATIONS ====================

  /**
   * Default max candles per symbol/timeframe (2 × maxSlowMA + 1000)
   * Can be overridden per call
   */
  private readonly DEFAULT_MAX_CANDLES = 2500;

  /**
   * Get candles for a symbol/timeframe within a time range
   */
  public getCandles(
    symbol: string, 
    timeframe: string, 
    startTime?: number, 
    endTime?: number,
    limit?: number
  ): Array<{ timestamp: number; open: number; high: number; low: number; close: number; volume: number }> {
    if (!this.db) throw new Error('Database not initialized');
    
    let query = 'SELECT timestamp, open, high, low, close, volume FROM candles WHERE symbol = ? AND timeframe = ?';
    const params: any[] = [symbol, timeframe];
    
    if (startTime) {
      query += ' AND timestamp >= ?';
      params.push(startTime);
    }
    if (endTime) {
      query += ' AND timestamp <= ?';
      params.push(endTime);
    }
    
    query += ' ORDER BY timestamp ASC';
    
    if (limit) {
      query += ' LIMIT ?';
      params.push(limit);
    }
    
    return this.db.prepare(query).all(...params) as any[];
  }

  /**
   * Get the newest candle timestamp for a symbol/timeframe
   */
  public getNewestCandleTimestamp(symbol: string, timeframe: string): number | null {
    if (!this.db) throw new Error('Database not initialized');
    
    const result = this.db.prepare(`
      SELECT MAX(timestamp) as maxTs FROM candles WHERE symbol = ? AND timeframe = ?
    `).get(symbol, timeframe) as any;
    
    return result?.maxTs || null;
  }

  /**
   * Get the oldest candle timestamp for a symbol/timeframe
   */
  public getOldestCandleTimestamp(symbol: string, timeframe: string): number | null {
    if (!this.db) throw new Error('Database not initialized');
    
    const result = this.db.prepare(`
      SELECT MIN(timestamp) as minTs FROM candles WHERE symbol = ? AND timeframe = ?
    `).get(symbol, timeframe) as any;
    
    return result?.minTs || null;
  }

  /**
   * Get candle count for a symbol/timeframe
   */
  public getCandleCount(symbol: string, timeframe: string): number {
    if (!this.db) throw new Error('Database not initialized');
    
    const result = this.db.prepare(`
      SELECT COUNT(*) as count FROM candles WHERE symbol = ? AND timeframe = ?
    `).get(symbol, timeframe) as any;
    
    return result?.count || 0;
  }

  /**
   * Save multiple candles (upsert - insert or update on conflict)
   * Also prunes old candles to keep only maxCandles
   */
  public saveCandles(
    symbol: string, 
    timeframe: string, 
    candles: Array<{ timestamp: number; open: number; high: number; low: number; close: number; volume: number }>,
    maxCandles: number = this.DEFAULT_MAX_CANDLES
  ): { inserted: number; pruned: number } {
    if (!this.db) throw new Error('Database not initialized');
    if (!candles || candles.length === 0) return { inserted: 0, pruned: 0 };

    const insertStmt = this.db.prepare(`
      INSERT INTO candles (symbol, timeframe, timestamp, open, high, low, close, volume, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(symbol, timeframe, timestamp) DO UPDATE SET
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume
    `);

    let inserted = 0;
    const transaction = this.db.transaction(() => {
      for (const candle of candles) {
        insertStmt.run(
          symbol,
          timeframe,
          candle.timestamp,
          candle.open,
          candle.high,
          candle.low,
          candle.close,
          candle.volume
        );
        inserted++;
      }
    });
    
    transaction();

    // Prune old candles to keep only maxCandles
    const pruned = this.pruneCandles(symbol, timeframe, maxCandles);

    return { inserted, pruned };
  }

  /**
   * Prune old candles to keep only the newest maxCandles
   */
  public pruneCandles(symbol: string, timeframe: string, maxCandles: number = this.DEFAULT_MAX_CANDLES): number {
    if (!this.db) throw new Error('Database not initialized');

    const count = this.getCandleCount(symbol, timeframe);
    if (count <= maxCandles) return 0;

    const toDelete = count - maxCandles;
    
    // Delete oldest candles
    const result = this.db.prepare(`
      DELETE FROM candles WHERE id IN (
        SELECT id FROM candles 
        WHERE symbol = ? AND timeframe = ? 
        ORDER BY timestamp ASC 
        LIMIT ?
      )
    `).run(symbol, timeframe, toDelete);

    return result.changes;
  }

  /**
   * Delete all candles for a symbol/timeframe
   */
  public deleteCandles(symbol: string, timeframe: string): number {
    if (!this.db) throw new Error('Database not initialized');
    
    const result = this.db.prepare(`
      DELETE FROM candles WHERE symbol = ? AND timeframe = ?
    `).run(symbol, timeframe);
    
    return result.changes;
  }

  /**
   * Get candle statistics for all symbols
   */
  public getCandleStats(): Array<{ symbol: string; timeframe: string; count: number; oldest: number; newest: number }> {
    if (!this.db) throw new Error('Database not initialized');
    
    return this.db.prepare(`
      SELECT 
        symbol, 
        timeframe, 
        COUNT(*) as count,
        MIN(timestamp) as oldest,
        MAX(timestamp) as newest
      FROM candles 
      GROUP BY symbol, timeframe
      ORDER BY symbol, timeframe
    `).all() as any[];
  }

  // ==================== MAINTENANCE OPERATIONS ====================

  /**
   * Clean up old Paper trades (keep Live trades forever)
   * Only deletes closed Paper trades older than specified days
   */
  public cleanupOldPaperTrades(daysToKeep: number = 90): number {
    if (!this.db) throw new Error('Database not initialized');
    
    const cutoffTimestamp = Date.now() - (daysToKeep * 24 * 60 * 60 * 1000);
    
    const result = this.db.prepare(`
      DELETE FROM trade_logs 
      WHERE source = 'PAPER' 
        AND exitTimestamp IS NOT NULL 
        AND exitTimestamp < ?
    `).run(cutoffTimestamp);
    
    return result.changes;
  }

  /**
   * Run SQLite VACUUM to reclaim disk space from deleted rows
   * Also runs ANALYZE to update query statistics
   * WARNING: Requires exclusive lock - run during low-activity window
   */
  public vacuum(): void {
    if (!this.db) throw new Error('Database not initialized');
    
    // VACUUM reclaims space from deleted rows
    this.db.exec('VACUUM');
    
    // ANALYZE updates statistics for query optimizer
    this.db.exec('ANALYZE');
  }

  /**
   * Get database file size in bytes
   */
  public getDatabaseSize(): number {
    if (!this.db) throw new Error('Database not initialized');
    
    const result = this.db.prepare(`
      SELECT page_count * page_size as size FROM pragma_page_count(), pragma_page_size()
    `).get() as any;
    
    return result?.size || 0;
  }

  // ==================== STRATEGY HISTORY OPERATIONS ====================

  /**
   * Strategy history entry interface
   */
  public saveStrategyHistory(entry: {
    soldierId: string;
    timestamp: number;
    triggerType: 'every_8h' | 'after_trade' | 'reassign' | 'manual' | 'initial_deploy';
    previousStrategy: any | null;
    newStrategy: any;
    topResults: any[] | null;
    reason: string | null;
    status: 'success' | 'failed';
    deployed: boolean;
  }): number {
    if (!this.db) throw new Error('Database not initialized');

    const stmt = this.db.prepare(`
      INSERT INTO soldier_strategy_history 
      (soldierId, timestamp, triggerType, previousStrategyJson, newStrategyJson, topResultsJson, reason, status, deployed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      entry.soldierId,
      entry.timestamp,
      entry.triggerType,
      entry.previousStrategy ? JSON.stringify(entry.previousStrategy) : null,
      JSON.stringify(entry.newStrategy),
      entry.topResults ? JSON.stringify(entry.topResults) : null,
      entry.reason,
      entry.status,
      entry.deployed ? 1 : 0
    );

    return result.lastInsertRowid as number;
  }

  /**
   * Get strategy history for a soldier (ordered by timestamp DESC)
   */
  public getStrategyHistory(soldierId: string, limit?: number): Array<{
    id: number;
    soldierId: string;
    timestamp: number;
    triggerType: string;
    previousStrategy: any | null;
    newStrategy: any;
    topResults: any[] | null;
    reason: string | null;
    status: string;
    deployed: boolean;
    createdAt: string;
  }> {
    if (!this.db) throw new Error('Database not initialized');

    let query = `
      SELECT * FROM soldier_strategy_history 
      WHERE soldierId = ? 
      ORDER BY timestamp DESC
    `;
    
    if (limit) {
      query += ` LIMIT ${limit}`;
    }

    const rows = this.db.prepare(query).all(soldierId) as any[];

    return rows.map(row => ({
      id: row.id,
      soldierId: row.soldierId,
      timestamp: row.timestamp,
      triggerType: row.triggerType,
      previousStrategy: row.previousStrategyJson ? JSON.parse(row.previousStrategyJson) : null,
      newStrategy: JSON.parse(row.newStrategyJson),
      topResults: row.topResultsJson ? JSON.parse(row.topResultsJson) : null,
      reason: row.reason,
      status: row.status,
      deployed: row.deployed === 1,
      createdAt: row.createdAt,
    }));
  }

  /**
   * Get latest strategy history entry for a soldier
   */
  public getLatestStrategyHistory(soldierId: string): {
    id: number;
    soldierId: string;
    timestamp: number;
    triggerType: string;
    previousStrategy: any | null;
    newStrategy: any;
    topResults: any[] | null;
    reason: string | null;
    status: string;
    deployed: boolean;
    createdAt: string;
  } | null {
    const history = this.getStrategyHistory(soldierId, 1);
    return history.length > 0 ? history[0] : null;
  }

  /**
   * Get strategy history count for a soldier
   */
  public getStrategyHistoryCount(soldierId: string): number {
    if (!this.db) throw new Error('Database not initialized');

    const result = this.db.prepare(`
      SELECT COUNT(*) as count FROM soldier_strategy_history WHERE soldierId = ?
    `).get(soldierId) as any;

    return result?.count || 0;
  }

  /**
   * Delete strategy history for a soldier (only called when soldier is permanently deleted)
   */
  public deleteStrategyHistory(soldierId: string): number {
    if (!this.db) throw new Error('Database not initialized');

    const result = this.db.prepare(`
      DELETE FROM soldier_strategy_history WHERE soldierId = ?
    `).run(soldierId);

    return result.changes;
  }
}

export const db = DatabaseManager.getInstance();
export { DatabaseManager };
