import express from 'express';
import http from 'http';
import { Server as SocketIO } from 'socket.io';
import cors from 'cors';
import * as cron from 'node-cron';
import { ConfigManager } from './config/ConfigManager';
import { RateLimiter } from './RateLimiter';
import { CandleCache } from './CandleCache';
import { ExchangeManager } from './ExchangeManager';
import { Logger } from './utils/Logger';
import { TradingSystem } from './trading/TradingSystem';
import { SignalEngine, SignalEngineConfig, TradeSignal } from './trading/SignalEngine';
import { MomentumScannerV2 } from './scanner/MomentumScannerV2';
import { ExchangeConfig, Timeframe } from './types';
import path from 'path';
import fs from 'fs-extra';
import { v4 as uuidv4 } from 'uuid';
import { SoldierMonitor, SoldierConfig } from './trading/SoldierMonitor';
import { db } from './database/Database';

interface AccountConfig {
  id: string;
  exchange: string;
  apiKey: string;
  apiSecret: string;
  subAccount?: string;
  riskProfile: string;
  active: boolean;
  // Friendly user-facing name for UI display
  displayName?: string;
}

interface SoldierTemplate {
  id: string;
  name: string;
  initialCapitalU: number;
  goalTarget: number;
  reinvestPercent: number;
  leverage: number;
  marketType: 'futures' | 'spot';
  direction: 'both' | 'long' | 'short';
  riskProfile: string;
  stopLoss: number;
  takeProfit: number;
}

interface SoldierState {
  id: string;
  accountId: string;
  templateId?: string;
  symbol: string | null;  // Now nullable - assigned dynamically
  timeframe: Timeframe;
  status: 'ready' | 'idle' | 'active' | 'paused' | 'stopped';
  currentPrice?: number;
  entryPrice?: number;
  entryTime?: Date;
  pnl: number;
  capitalU: number;
  goalU: number;
  leverage: number;
  champion: any | null;  // Champion loaded when symbol assigned (phase 2 result)
  maType: string;
  fastPeriod: number;
  slowPeriod: number;
  marketType?: 'futures' | 'spot';
  createdAt: Date;
  startedAt?: Date;
  deployedAt: Date;  // For FIFO ordering
  idleSince?: Date;  // Track when soldier became idle
  direction?: 'long' | 'short';  // Current position direction
  pnlPercent?: number;  // P&L percentage
  // Optional risk/equity rules
  lockAfterGoal?: boolean; // If true, trade only with goal amount once reached
  feeModel?: { feeBps: number; slippageBps: number };
}

interface TopGainer {
  symbol: string;
  exchange: string;
  price: number;
  volume24h: number;
  change24h: number;
  changePercent24h: number;
}

interface MetricsState {
  accountId: string;
  totalEquity: number;
  roi24h: number;
  winRate: number;
  ddPercent: number;
}

class MACOMomentProductionServer {
  private app: express.Application;
  private server: http.Server;
  private io: SocketIO;
  private config: ConfigManager;
  private logger: Logger;
  private exchangeManagers: Map<string, ExchangeManager> = new Map();
  private rateLimiter: RateLimiter;
  private candleCache: CandleCache;
  private port: number;
  private tradingSystem?: TradingSystem;
  private scanner?: MomentumScannerV2;
  private signalEngine?: SignalEngine;
  private soldierMonitor?: SoldierMonitor;
  private pulseHunterScanner?: any; // PulseHunterScanner instance

  // Live state
  // Multi-account support
  private accounts: Map<string, AccountConfig> = new Map();
  private accountManagers: Map<string, ExchangeManager> = new Map();
  private soldierTemplates: Map<string, SoldierTemplate> = new Map();
  
  // Live state
  private soldiers: Map<string, SoldierState> = new Map();
  private metrics: Map<string, MetricsState> = new Map();
  private activeSymbols: Set<string> = new Set();
  private wsSubscriptions: Map<string, any> = new Map();
  private lastOptimization = 0;
  private topGainers: TopGainer[] = [];
  private champions: Map<string, any> = new Map();  // Symbol -> Champion mapping
  private lastSignalTime: Map<string, number> = new Map();  // Symbol -> Last trade exit time (for cooldown)
  private signalEngineConfig: SignalEngineConfig;
  private handleLegacyCandleVerify: (req: any, res: any) => Promise<void>;

  constructor() {
    this.app = express();
    this.server = http.createServer(this.app);
    this.io = new SocketIO(this.server, {
      cors: {
        origin: '*',
        methods: ['GET', 'POST']
      }
    });

    this.config = ConfigManager.getInstance();
    this.logger = Logger.getInstance();
    this.rateLimiter = new RateLimiter();
    this.port = parseInt(process.env.PORT || '9000', 10);

    // Initialize cache
    const cacheConfig = this.config.getCacheConfig();
    this.candleCache = new CandleCache(cacheConfig);

    // Setup middleware
    this.app.use(cors());
    this.app.use(express.json({ limit: '50mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '50mb' }));

    // Setup routes
    this.setupRoutes();
    // Setup WebSocket
    this.setupWebSocket();
  }

  private setupRoutes(): void {
    // Health check
    this.app.get('/health', (_, res) => {
      res.json({ 
        status: 'healthy', 
        uptime: process.uptime(),
        soldiers: this.soldiers.size,
        lastOptimization: this.lastOptimization
      });
    });

    // Soldier Monitor Diagnostics endpoint (placed early to avoid route conflicts)
    this.app.get('/api/soldiers/monitor-status', async (_req, res) => {
      console.log('📊 [API] Monitor status requested');
      try {
        if (!this.soldierMonitor) {
          console.log('📊 [API] SoldierMonitor not initialized');
          return res.json({ 
            status: 'NOT_INITIALIZED',
            message: 'SoldierMonitor has not been initialized yet. Server may still be starting.'
          });
        }
        
        const diagnostics = this.soldierMonitor.getDiagnostics();
        console.log(`📊 [API] Monitor status: ${diagnostics.isRunning ? 'RUNNING' : 'STOPPED'}, ${diagnostics.soldierCount} soldiers`);
        res.json({
          status: diagnostics.isRunning ? 'RUNNING' : 'STOPPED',
          ...diagnostics
        });
      } catch (error: any) {
        console.error('📊 [API] Monitor status error:', error);
        this.logger.error('[Monitor Status] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Simple soldier count endpoint for quick diagnostics
    this.app.get('/api/soldiers/loaded-count', async (_req, res) => {
      const monitorCount = this.soldierMonitor?.getSoldierCount() ?? 0;
      const monitorRunning = this.soldierMonitor?.getDiagnostics()?.isRunning ?? false;
      
      console.log(`📊 [API] Loaded count: ${monitorCount} soldiers, monitor running: ${monitorRunning}`);
      
      res.json({
        loadedInMonitor: monitorCount,
        monitorRunning,
        monitorInitialized: !!this.soldierMonitor
      });
    });

    // Get soldiers state
    this.app.get('/api/soldiers', (_, res) => {
      const soldiersByAccount: Record<string, SoldierState[]> = {};
      
      this.soldiers.forEach(soldier => {
        if (!soldiersByAccount[soldier.accountId]) {
          soldiersByAccount[soldier.accountId] = [];
        }
        soldiersByAccount[soldier.accountId].push(soldier);
      });

      res.json({ soldiers: soldiersByAccount });
    });

    // Get metrics
    this.app.get('/api/metrics', (_, res) => {
      const metricsObj: Record<string, MetricsState> = {};
      this.metrics.forEach((metric, accountId) => {
        metricsObj[accountId] = metric;
      });
      res.json({ metrics: metricsObj });
    });

    // Force optimization
    this.app.post('/api/optimize', async (_, res) => {
      try {
        await this.runOptimization();
        res.json({ success: true, message: 'Optimization started' });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Account Management
    this.app.get('/api/accounts', (_, res) => {
      const accounts = Array.from(this.accounts.values()).map(acc => ({
        ...acc,
        // Provide a fallback displayName for UI
        displayName: acc.displayName || acc.id,
        apiSecret: acc.apiSecret.substring(0, 8) + '...'  // Mask secret
      }));
      res.json({ accounts });
    });

    this.app.post('/api/accounts', async (req, res) => {
      try {
        const payload = req.body;
        const account: AccountConfig = {
          id: payload.id,
          exchange: payload.exchange,
          apiKey: payload.apiKey,
          apiSecret: payload.apiSecret,
          subAccount: payload.subAccount,
          riskProfile: payload.riskProfile || 'default',
          active: payload.active !== false,
          displayName: payload.displayName || 'New Account'
        };
        
        // Validate required fields
        if (!account.apiKey || !account.apiSecret || !account.exchange) {
          return res.status(400).json({ 
            success: false,
            error: 'Missing required fields: exchange, apiKey, and apiSecret are required' 
          });
        }
        
        // Auto-generate internal ID if missing
        if (!account.id || account.id.trim().length === 0) {
          const slug = (account.exchange || 'acct').toLowerCase();
          account.id = `${slug}-${Date.now()}`;
        }

        // Set default values
        account.active = account.active !== false;
        account.riskProfile = account.riskProfile || 'default';
        
        // Save to memory first
        this.accounts.set(account.id, account);
        
        // Try to save to file
        try {
          await this.saveAccountsToFile();
        } catch (fileError: any) {
          // Rollback memory change if file save fails
          this.accounts.delete(account.id);
          this.logger.error('Failed to save account to file', fileError);
          return res.status(500).json({ 
            success: false,
            error: `Failed to save configuration: ${fileError.message}` 
          });
        }
        
        // Try to initialize exchange manager (non-blocking)
        // Don't fail if exchange init fails - user may fix API keys later
        this.initializeAccountManager(account)
          .catch(error => {
            this.logger.warn(`Exchange initialization failed for ${account.id}, will retry on next startup`, error);
          });
        
        return res.json({ 
          success: true, 
          message: 'Account saved successfully',
          accountId: account.id,
          displayName: account.displayName
        });
      } catch (error: any) {
        this.logger.error('Account creation failed', error);
        return res.status(500).json({ 
          success: false,
          error: error.message || 'Internal server error' 
        });
      }
    });

    // Update account display name
    this.app.put('/api/accounts/:id/name', async (req, res) => {
      try {
        const accountId = req.params.id;
        const { displayName } = req.body || {};
        if (!displayName || typeof displayName !== 'string' || displayName.trim().length === 0) {
          return res.status(400).json({ error: 'displayName is required' });
        }
        const account = this.accounts.get(accountId);
        if (!account) {
          return res.status(404).json({ error: 'Account not found' });
        }
        account.displayName = displayName.trim();
        await this.saveAccountsToFile();
        return res.json({ success: true, accountId, displayName: account.displayName });
      } catch (error: any) {
        return res.status(500).json({ error: error.message });
      }
    });

    this.app.delete('/api/accounts/:id', async (req, res) => {
      try {
        const accountId = req.params.id;
        this.accounts.delete(accountId);
        this.accountManagers.delete(accountId);
        await this.saveAccountsToFile();
        res.json({ success: true });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Soldier Templates
    this.app.get('/api/soldier-templates', (_, res) => {
      const templates = Array.from(this.soldierTemplates.values());
      res.json({ templates });
    });

    this.app.post('/api/soldier-templates', async (req, res) => {
      try {
        const template: SoldierTemplate = req.body;
        
        if (!template.name) {
          return res.status(400).json({ error: 'Template name required' });
        }

        if (!template.id) {
          template.id = `template-${Date.now()}`;
        }

        this.soldierTemplates.set(template.id, template);
        await this.saveTemplatesToFile();
        
        return res.json({ success: true, message: 'Template saved' });
      } catch (error: any) {
        return res.status(500).json({ error: error.message });
      }
    });

    this.app.delete('/api/soldier-templates/:id', async (req, res) => {
      try {
        this.soldierTemplates.delete(req.params.id);
        await this.saveTemplatesToFile();
        res.json({ success: true });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Deploy Soldiers for Account (manual champion deployment supported; never auto-create)
    this.app.post('/api/soldiers/deploy', async (req, res) => {
      try {
        const {
          accountId,
          // Legacy bulk-deploy params
          count,
          // Manual deployment params
          symbol,
          timeframe,
          champion,
          capitalU,
          goalU,
          leverage,
          lockAfterGoal,
          feeBps,
          slippageBps,
          originalBTConfig,
          recentBacktestEntries
        } = req.body;

        const account = this.accounts.get(accountId);
        if (!account) {
          return res.status(400).json({ error: 'Invalid account' });
        }

        // Determine market type
        const strategyConfig = await this.config.loadStrategyConfig();
        const marketType = strategyConfig?.marketType || 'futures';

        const deployedSoldiers: SoldierState[] = [];

        // Path A: Manual deployment from a specific champion
        if (symbol && timeframe && champion) {
          if (!capitalU || capitalU <= 0) return res.status(400).json({ error: 'Capital must be > 0' });
          const lev = parseInt(String(leverage || 1), 10);
          if (marketType === 'futures' && (lev < 1 || lev > 50)) return res.status(400).json({ error: 'Leverage must be between 1 and 50' });

          const soldierId = `soldier_${uuidv4()}`;
          const now = new Date();

          const soldier: SoldierState = {
            id: soldierId,
            accountId,
            symbol,
            timeframe: timeframe as Timeframe,
            status: 'ready',
            pnl: 0,
            capitalU,
            goalU: goalU ?? 0,
            leverage: marketType === 'futures' ? lev : 1,
            champion,
            maType: champion?.combo?.maType || 'EMA',
            fastPeriod: champion?.combo?.fast || 20,
            slowPeriod: champion?.combo?.slow || 50,
            marketType,
            createdAt: now,
            deployedAt: now,
            lockAfterGoal: !!lockAfterGoal,
            feeModel: (feeBps || slippageBps) ? { feeBps: feeBps || 0, slippageBps: slippageBps || 0 } : undefined,
            originalBTConfig: originalBTConfig || undefined,
            recentBacktestEntries: recentBacktestEntries || undefined
          } as any;

          this.soldiers.set(soldierId, soldier);
          deployedSoldiers.push(soldier);

          await this.saveSoldiersToFile(accountId);
          this.broadcastState();
          this.logger.info(`[Deploy] Manual soldier ${soldierId} for ${symbol} (${timeframe}) on account ${accountId}`);
          return res.json({ success: true, soldiers: deployedSoldiers });
        }

        // Path B: Legacy bulk deployment (generic hunters)
        if (!count || count < 1 || count > 20) {
          return res.status(400).json({ error: 'Soldier count must be between 1 and 20' });
        }
        if (!capitalU || capitalU < 5) {
          return res.status(400).json({ error: 'Minimum capital is $5 per soldier' });
        }

        for (let i = 0; i < count; i++) {
          const soldierId = `soldier_${uuidv4()}`;
          const now = new Date();
          const soldier: SoldierState = {
            id: soldierId,
            accountId: accountId,
            symbol: null,
            timeframe: '5m' as Timeframe,
            status: 'ready',
            pnl: 0,
            capitalU: capitalU || 10,
            goalU: goalU || 100,
            leverage: marketType === 'futures' ? (leverage || 6) : 1,
            champion: null,
            maType: 'EMA',
            fastPeriod: 20,
            slowPeriod: 50,
            marketType: marketType,
            createdAt: now,
            deployedAt: now
          };
          this.logger.info(`[Deploy] Created ${marketType} soldier ${soldierId} (no symbol assigned - will hunt all Top N)`);
          this.soldiers.set(soldierId, soldier);
          deployedSoldiers.push(soldier);
        }

        await this.saveSoldiersToFile(accountId);
        this.broadcastState();
        this.logger.info(`Deployed ${count} soldiers for account ${accountId}`);
        return res.json({ success: true, soldiers: deployedSoldiers });
      } catch (error: any) {
        return res.status(500).json({ error: error.message });
      }
    });

    // Start individual soldier
    this.app.post('/api/soldiers/:id/start', async (req, res) => {
      try {
        const soldier = this.soldiers.get(req.params.id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }
        
        if (soldier.status === 'ready' || soldier.status === 'paused') {
          const now = new Date();
          soldier.status = 'idle';
          soldier.startedAt = now;
          soldier.idleSince = now;  // Track when became idle for FIFO
          
          // Don't subscribe to symbol yet - wait for signal assignment
          // await this.subscribeToSymbol(soldier.symbol, soldier.timeframe);
          
          await this.saveSoldiersToFile(soldier.accountId);
          this.broadcastState();
          
          this.logger.info(`Soldier ${soldier.id} started hunting (waiting for signals)`);
          return res.json({ success: true, message: 'Soldier started hunting' });
        } else {
          return res.status(400).json({ error: 'Soldier cannot be started from current state' });
        }
      } catch (error: any) {
        return res.status(500).json({ error: error.message });
      }
    });

    // Stop individual soldier
    this.app.post('/api/soldiers/:id/stop', async (req, res) => {
      try {
        const soldier = this.soldiers.get(req.params.id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }
        
        soldier.status = 'stopped';
        await this.saveSoldiersToFile(soldier.accountId);
        this.broadcastState();
        
        this.logger.info(`Soldier ${soldier.id} stopped`);
        return res.json({ success: true, message: 'Soldier stopped' });
      } catch (error: any) {
        return res.status(500).json({ error: error.message });
      }
    });

    // Delete individual soldier
    this.app.delete('/api/soldiers/:id', async (req, res) => {
      try {
        const soldierId = req.params.id;
        console.log(`🗑️ [DELETE] Attempting to delete soldier: ${soldierId}`);
        
        // Try to find soldier in memory first
        let soldier = this.soldiers.get(soldierId);
        
        // If not in memory, check SQLite database
        if (!soldier) {
          await db.initialize();
          soldier = db.getSoldier(soldierId);
          if (soldier) {
            console.log(`🗑️ [DELETE] Found soldier in SQLite database`);
          }
        }
        
        if (!soldier) {
          console.log(`🗑️ [DELETE] Soldier ${soldierId} not found`);
          return res.status(404).json({ 
            success: false, 
            error: 'Soldier not found' 
          });
        }
        
        // Delete from memory map if present
        this.soldiers.delete(soldierId);
        
        // Delete from SoldierMonitor if running
        if (this.soldierMonitor) {
          this.soldierMonitor.removeSoldier(soldierId);
        }
        
        // Delete from SQLite database (cascades to trade_logs and signal_logs)
        try {
          db.deleteSoldier(soldierId);
          console.log(`🗑️ [DELETE] Removed soldier from SQLite database`);
        } catch (err) {
          console.error(`🗑️ [DELETE] Error deleting from database:`, err);
        }
        
        // Delete backtest logs
        try {
          const { BacktestLogManager } = await import('./logging/BacktestLogManager');
          const logManager = new BacktestLogManager('./cache/backtests');
          const deletedLogs = logManager.deleteSoldierLogs(soldierId);
          console.log(`🗑️ [DELETE] Removed ${deletedLogs} backtest logs`);
        } catch {
          // Ignore backtest log errors
        }
        
        // Broadcast state update
        this.broadcastState();
        
        this.logger.info(`✅ Soldier ${soldierId} deleted successfully`);
        console.log(`✅ [DELETE] Soldier ${soldierId} deleted successfully`);
        
        return res.json({ 
          success: true, 
          message: `Soldier ${soldierId} deleted successfully`
        });
      } catch (error: any) {
        this.logger.error('Failed to delete soldier:', error);
        console.error(`❌ [DELETE] Error:`, error);
        return res.status(500).json({ 
          success: false,
          error: error.message || 'Failed to delete soldier' 
        });
      }
    });

    // Start all ready soldiers
    this.app.post('/api/soldiers/start-all', async (req, res) => {
      try {
        const { accountId } = req.body;
        let started = 0;
        
        for (const soldier of this.soldiers.values()) {
          if (accountId && soldier.accountId !== accountId) continue;
          
          if (soldier.status === 'ready') {
            soldier.status = 'idle';
            soldier.startedAt = new Date();
            await this.subscribeToSymbol(soldier.symbol, soldier.timeframe);
            started++;
          }
        }
        
        if (accountId) {
          await this.saveSoldiersToFile(accountId);
        } else {
          // Save all accounts
          const accountIds = new Set(Array.from(this.soldiers.values()).map(s => s.accountId));
          for (const id of accountIds) {
            await this.saveSoldiersToFile(id);
          }
        }
        
        this.broadcastState();
        this.logger.info(`Started ${started} soldiers`);
        return res.json({ success: true, message: `Started ${started} soldiers` });
      } catch (error: any) {
        return res.status(500).json({ error: error.message });
      }
    });

    // Get top gainers
    this.app.get('/api/top-gainers', (_, res) => {
      res.json({ 
        topGainers: this.topGainers,
        lastUpdate: this.lastOptimization
      });
    });

    // Strategy Configuration
    this.app.get('/api/strategy-config', async (req, res) => {
      try {
        const projectRoot = path.resolve(__dirname, '..');
        const configDir = path.join(projectRoot, 'config');
        const accountId = (req.query.accountId as string) || '';
        // Determine which file to read: per-account or global
        const perAccount = accountId && accountId !== 'all';
        const configPath = perAccount
          ? path.join(configDir, `${accountId}_strategyConfig.json`)
          : path.join(configDir, 'strategyConfig.json');
        const legacyPath = perAccount
          ? path.join(configDir, `${accountId}_strategyConfig.json.json`)
          : path.join(configDir, 'strategyConfig.json.json');
        
        let strategyConfig = {};
        if (await fs.pathExists(configPath)) {
          strategyConfig = await fs.readJson(configPath);
        } else if (await fs.pathExists(legacyPath)) {
          strategyConfig = await fs.readJson(legacyPath);
        }
        
        res.json(strategyConfig);
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    this.app.post('/api/strategy-config', async (req, res) => {
      try {
        const strategyConfig = req.body;
        const projectRoot = path.resolve(__dirname, '..');
        const configDir = path.join(projectRoot, 'config');
        const accountId = (req.query.accountId as string) || '';
        const perAccount = accountId && accountId !== 'all';
        const configPath = perAccount
          ? path.join(configDir, `${accountId}_strategyConfig.json`)
          : path.join(configDir, 'strategyConfig.json');
        const legacyPath = perAccount
          ? path.join(configDir, `${accountId}_strategyConfig.json.json`)
          : path.join(configDir, 'strategyConfig.json.json');
        
        await fs.ensureDir(configDir);
        
        // Save to both files for compatibility
        await fs.writeJson(configPath, strategyConfig, { spaces: 2 });
        await fs.writeJson(legacyPath, strategyConfig, { spaces: 2 }).catch(() => {});
        
        this.logger.info(`Strategy configuration updated${perAccount ? ` for ${accountId}` : ''}`);
        res.json({ success: true, message: 'Strategy configuration saved', scope: perAccount ? accountId : 'all' });
      } catch (error: any) {
        this.logger.error('Failed to save strategy config', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Trigger manual optimization
    this.app.post('/api/optimize', async (_, res) => {
      try {
        this.logger.info('Manual optimization triggered');
        // Run optimization in background
        this.runOptimization().catch(error => {
          this.logger.error('Optimization failed', error);
        });
        res.json({ success: true, message: 'Optimization started' });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Pause/Resume all soldiers
    this.app.post('/api/soldiers/pause-all', async (_, res) => {
      try {
        const isPaused = Array.from(this.soldiers.values()).some(s => s.status === 'paused');
        
        this.soldiers.forEach(soldier => {
          if (isPaused) {
            // Resume all paused soldiers
            if (soldier.status === 'paused') {
              soldier.status = 'idle';
            }
          } else {
            // Pause all active/idle soldiers
            if (soldier.status === 'active' || soldier.status === 'idle') {
              soldier.status = 'paused';
            }
          }
        });
        
        this.broadcastState();
        const action = isPaused ? 'resumed' : 'paused';
        this.logger.info(`All soldiers ${action}`);
        res.json({ success: true, message: `All soldiers ${action}` });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Trigger gap scan for a specific soldier
    this.app.post('/api/soldiers/:id/gap-scan', async (req, res) => {
      try {
        const soldierId = req.params.id;
        console.log(`🔧 [API] Gap scan requested for soldier: ${soldierId}`);
        
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not initialized' });
        }
        
        const result = await this.soldierMonitor.triggerGapScan(soldierId);
        res.json(result);
      } catch (error: any) {
        console.error('❌ [API] Gap scan error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Trigger gap scan for ALL soldiers
    this.app.post('/api/soldiers/gap-scan-all', async (req, res) => {
      try {
        console.log(`🔧 [API] Gap scan requested for ALL soldiers`);
        
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not initialized' });
        }
        
        const result = await this.soldierMonitor.triggerGapScanAll();
        res.json(result);
      } catch (error: any) {
        console.error('❌ [API] Gap scan all error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Signal Engine routes
    this.app.get('/api/signal-engine/status', (_, res) => {
      if (this.signalEngine) {
        res.json(this.signalEngine.getStatus());
      } else {
        res.status(503).json({ error: 'Signal engine not initialized' });
      }
    });
    
    this.app.post('/api/signal-engine/optimize', async (_, res) => {
      try {
        if (!this.signalEngine) {
          return res.status(503).json({ error: 'Signal engine not initialized' });
        }
        
        // Run optimization in background
        this.signalEngine.optimize().catch(error => {
          this.logger.error('Signal engine optimization failed', error);
        });
        
        res.json({ success: true, message: 'Optimization started' });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });
    
    // Scanner endpoint - get top gainers
    this.app.post('/api/scanner/top-gainers', async (req, res) => {
      try {
        console.log('✅ /api/scanner/top-gainers HIT', { method: req.method });
        if (!this.scanner) {
          return res.status(503).json({ error: 'Scanner not initialized' });
        }

        const { topN = 5, marketType = 'futures', minVolume24h = 1000000, excludeStablecoins = true } = req.body;

        // Run the scanner with the provided options
        const scanResult = await this.scanner.scan({
          topN,
          minVolume24h,
          excludeStablecoins,
          exchanges: ['binance'],
          marketType
        } as any);

        // Transform to match the dashboard's expected format
        const topGainers = scanResult.topGainers.map(g => ({
          symbol: g.symbol,
          price: g.price,
          change24h: g.change24h,
          changePercent24h: g.changePercent24h,
          volume24h: g.volume24h,
          marketType: marketType as 'futures' | 'spot' | 'usdc'
        }));

        res.json({ topGainers });
      } catch (error: any) {
        this.logger.error('Scanner error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get available Futures symbols endpoint (for Sniper Mode)
    this.app.get('/api/symbols/futures', async (req, res) => {
      try {
        // Get an exchange manager to fetch markets
        let manager = this.exchangeManagers.get('binance');
        
        if (!manager) {
          // Try to get from account managers
          for (const [, m] of this.accountManagers) {
            manager = m;
            break;
          }
        }

        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        // Fetch markets and filter for USDT perpetual futures
        const markets = await manager.getMarkets();
        const futuresSymbols: string[] = [];
        
        for (const [symbol, market] of Object.entries(markets)) {
          const m = market as any;
          // Filter for USD-M perpetual futures (linear contracts with USDT settlement)
          if (m.type === 'swap' && m.linear && m.quote === 'USDT' && m.active) {
            // Return raw symbol without slash or :USDT suffix (e.g., BTCUSDT)
            const rawSymbol = symbol.replace('/', '').replace(':USDT', '');
            futuresSymbols.push(rawSymbol);
          }
        }

        // Sort alphabetically
        futuresSymbols.sort();

        this.logger.info(`[Symbols] Fetched ${futuresSymbols.length} Binance USD-M Futures symbols`);
        res.json({ symbols: futuresSymbols });
      } catch (error: any) {
        this.logger.error('Failed to fetch futures symbols', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get available Spot symbols endpoint (for Spot USDT and Spot USDC markets)
    this.app.get('/api/symbols/spot', async (req, res) => {
      try {
        const { quote = 'USDT' } = req.query; // 'USDT' or 'USDC'
        const quoteAsset = String(quote).toUpperCase();
        
        // Create a temporary Binance Spot exchange client
        const ccxt = await import('ccxt');
        const spotExchange = new ccxt.default.binance({
          enableRateLimit: true,
          options: {
            defaultType: 'spot',
            adjustForTimeDifference: true
          }
        });

        // Fetch spot markets
        const markets = await spotExchange.loadMarkets();
        const spotSymbols: string[] = [];
        
        for (const [symbol, market] of Object.entries(markets)) {
          const m = market as any;
          // Filter for spot markets with the specified quote asset (USDT or USDC)
          if (m.type === 'spot' && m.quote === quoteAsset && m.active) {
            // Return raw symbol without slash (e.g., BTCUSDT or BTCUSDC)
            const rawSymbol = symbol.replace('/', '');
            spotSymbols.push(rawSymbol);
          }
        }

        // Sort alphabetically
        spotSymbols.sort();

        this.logger.info(`[Symbols] Fetched ${spotSymbols.length} Binance Spot ${quoteAsset} symbols`);
        res.json({ symbols: spotSymbols });
      } catch (error: any) {
        this.logger.error('Failed to fetch spot symbols', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Candle verification endpoint - Enhanced with live Kline API fetch
    this.app.post('/api/candles/verify', async (req, res) => {
      try {
        const { 
          symbol, 
          timeframe = '3m', 
          marketType = 'futures',
          backtestDays = 2,
          maxSlowPeriod = 750
        } = req.body;

        // ====== DIAGNOSTIC: Log input parameters ======
        console.log('\n========== CANDLE VERIFY DIAGNOSTIC ==========');
        console.log('📥 INPUT PARAMETERS:');
        console.log(`   symbol: ${symbol}`);
        console.log(`   timeframe: ${timeframe}`);
        console.log(`   marketType: ${marketType}`);
        console.log(`   backtestDays: ${backtestDays}`);
        console.log(`   maxSlowPeriod: ${maxSlowPeriod}`);
        console.log(`   Request body: ${JSON.stringify(req.body)}`);

        // Also support legacy format for backwards compatibility
        if (req.body.symbols && req.body.timeframes) {
          console.log('⚠️ LEGACY FORMAT DETECTED - redirecting to legacy handler');
          return this.handleLegacyCandleVerify(req, res);
        }

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        // Get exchange manager
        let manager = this.exchangeManagers.get('binance');
        if (!manager) {
          for (const [, m] of this.accountManagers) {
            manager = m;
            break;
          }
        }

        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        // ====== DIAGNOSTIC: Log exchange info ======
        const exchange = manager.getExchange();
        console.log('\n📡 EXCHANGE INFO:');
        console.log(`   Exchange ID: ${exchange.id}`);
        console.log(`   Exchange options.defaultType: ${exchange.options?.defaultType}`);
        console.log(`   Has fetchOHLCV: ${typeof exchange.fetchOHLCV === 'function'}`);

        // Calculate required candles
        const timeframeMinutes: Record<string, number> = {
          '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30,
          '1h': 60, '2h': 120, '4h': 240, '6h': 360, '12h': 720, '1d': 1440
        };
        const tfMinutes = timeframeMinutes[timeframe] || 3;
        const tfMs = tfMinutes * 60 * 1000;
        
        // warmupCandles = ceil(maxSlowPeriod * 1.25)
        const warmupCandles = Math.ceil(maxSlowPeriod * 1.25);

        // Normalize symbol for CCXT (e.g., BTCUSDT -> BTC/USDT:USDT for futures)
        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
        
        // ============================================================
        // TIME ANCHOR LOGIC:
        // - Backtest starts at MIDNIGHT UTC of (today - backtestDays)
        // - Warmup candles go BEFORE the backtest start
        // - Last warmup candle CLOSES at backtest start (opens 3min before)
        // ============================================================
        
        const now = Date.now();
        const todayMidnightUTC = new Date(now);
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);
        
        // Backtest start = midnight UTC of (today - backtestDays)
        const backtestStartTime = todayMidnightUTC.getTime() - (backtestDays * 24 * 60 * 60 * 1000);
        
        // Warmup start = backtestStart - (warmupCandles * tfMs)
        const warmupStartTime = backtestStartTime - (warmupCandles * tfMs);
        
        // Last warmup candle opens at (backtestStart - tfMs), closes at backtestStart
        const lastWarmupCandleOpen = backtestStartTime - tfMs;
        
        // End time = last closed candle before current time
        const lastClosedCandleTime = Math.floor(now / tfMs) * tfMs - tfMs;
        
        // Calculate actual candle counts
        const backtestCandles = Math.ceil((lastClosedCandleTime - backtestStartTime) / tfMs) + 1;
        const totalRequired = warmupCandles + backtestCandles;

        this.logger.info(`[Candles] Fetching ${totalRequired} candles for ${symbol} @ ${timeframe} (warmup: ${warmupCandles}, backtest: ${backtestCandles})`);

        // ====== DIAGNOSTIC: Log computed times ======
        console.log('\n========== CANDLE VERIFY DIAGNOSTIC ==========');
        console.log('📥 INPUT PARAMETERS:');
        console.log(`   symbol: ${symbol}`);
        console.log(`   timeframe: ${timeframe}`);
        console.log(`   marketType: ${marketType}`);
        console.log(`   backtestDays: ${backtestDays}`);
        console.log(`   maxSlowPeriod: ${maxSlowPeriod}`);
        
        console.log('\n⏰ TIME ANCHOR CALCULATION:');
        console.log(`   Current time (now): ${new Date(now).toISOString()}`);
        console.log(`   Today midnight UTC: ${new Date(todayMidnightUTC).toISOString()}`);
        console.log(`   BACKTEST START (midnight - ${backtestDays}d): ${new Date(backtestStartTime).toISOString()}`);
        console.log(`   WARMUP START: ${new Date(warmupStartTime).toISOString()}`);
        console.log(`   Last warmup candle OPENS at: ${new Date(lastWarmupCandleOpen).toISOString()}`);
        console.log(`   Last warmup candle CLOSES at: ${new Date(backtestStartTime).toISOString()}`);
        console.log(`   BACKTEST END (last closed): ${new Date(lastClosedCandleTime).toISOString()}`);
        
        console.log('\n📊 CANDLE COUNTS:');
        console.log(`   Warmup candles: ${warmupCandles}`);
        console.log(`   Backtest candles: ${backtestCandles}`);
        console.log(`   Total required: ${totalRequired}`);
        console.log(`   CCXT symbol: ${ccxtSymbol}`);
        
        this.logger.info(`[Candles] Time range: ${new Date(warmupStartTime).toISOString()} → ${new Date(lastClosedCandleTime).toISOString()}`);
        
        // Fetch candles with pagination (max 1000 per call) - FORWARD from warmupStartTime
        const allCandles: any[] = [];
        const maxPerCall = 1000;
        let fetchSince = warmupStartTime;
        
        while (allCandles.length < totalRequired) {
          const remaining = totalRequired - allCandles.length;
          const limit = Math.min(remaining, maxPerCall);
          
          this.logger.info(`[Candles] Fetching batch: ${allCandles.length}/${totalRequired}, limit=${limit}, since=${new Date(fetchSince).toISOString()}`);

          try {
            // CCXT fetchOHLCV fetches FORWARD from 'since' timestamp
            const ohlcv = await manager.getExchange().fetchOHLCV(
              ccxtSymbol,
              timeframe,
              fetchSince,
              limit
            );

            if (!ohlcv || ohlcv.length === 0) {
              this.logger.warn(`[Candles] No more candles available for ${symbol}`);
              break;
            }

            // Parse candles
            const parsed = ohlcv.map((candle: any) => ({
              timestamp: Number(candle[0]),
              open: Number(candle[1]),
              high: Number(candle[2]),
              low: Number(candle[3]),
              close: Number(candle[4]),
              volume: Number(candle[5])
            }));

            // Append since we're fetching forward in time
            allCandles.push(...parsed);

            // Move fetchSince forward for next batch (after the last fetched candle)
            if (parsed.length > 0) {
              fetchSince = parsed[parsed.length - 1].timestamp + tfMs;
            }

            // Stop if we've reached or passed the target end time
            if (fetchSince > lastClosedCandleTime) {
              break;
            }

            // Avoid rate limiting
            await new Promise(resolve => setTimeout(resolve, 100));

          } catch (fetchError: any) {
            this.logger.error(`[Candles] Fetch error: ${fetchError.message}`);
            break;
          }
        }

        // ====== DIAGNOSTIC: Log raw fetch results ======
        console.log('\n📦 RAW FETCH RESULTS:');
        console.log(`   Total raw candles fetched: ${allCandles.length}`);
        if (allCandles.length > 0) {
          console.log(`   First raw candle timestamp: ${allCandles[0].timestamp} = ${new Date(allCandles[0].timestamp).toISOString()}`);
          console.log(`   Last raw candle timestamp: ${allCandles[allCandles.length-1].timestamp} = ${new Date(allCandles[allCandles.length-1].timestamp).toISOString()}`);
        }

        // Remove duplicates and sort by timestamp (oldest first)
        const uniqueCandles = Array.from(
          new Map(allCandles.map(c => [c.timestamp, c])).values()
        ).sort((a, b) => a.timestamp - b.timestamp);

        // Add id and formatted date
        const formattedCandles = uniqueCandles.map((candle, idx) => ({
          id: idx + 1,
          timestamp: candle.timestamp,
          date: new Date(candle.timestamp).toISOString().replace('T', ' ').replace('.000Z', ' UTC'),
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: candle.volume
        }));

        // ====== DIAGNOSTIC: Log final results ======
        console.log('\n✅ FINAL RESULTS:');
        console.log(`   Unique candles: ${formattedCandles.length}`);
        if (formattedCandles.length > 0) {
          console.log(`   FIRST candle: ID=${formattedCandles[0].id}, Date=${formattedCandles[0].date}, Timestamp=${formattedCandles[0].timestamp}`);
          console.log(`   LAST candle: ID=${formattedCandles[formattedCandles.length-1].id}, Date=${formattedCandles[formattedCandles.length-1].date}, Timestamp=${formattedCandles[formattedCandles.length-1].timestamp}`);
        }
        console.log('==========================================\n');

        // Cache the candles
        if (this.candleCache && formattedCandles.length > 0) {
          const cacheKey = `${symbol}_${timeframe}_${marketType}`;
          await this.candleCache.set('binance', ccxtSymbol.replace(':USDT', ''), timeframe, 
            formattedCandles.map(c => ({
              timestamp: c.timestamp,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume
            }))
          );
          this.logger.info(`[Candles] Cached ${formattedCandles.length} candles with key pattern: binance:${ccxtSymbol}:${timeframe}`);
        }

        const status = formattedCandles.length >= totalRequired ? 'sufficient' : 'insufficient';

        this.logger.info(`[Candles] Verification complete: ${formattedCandles.length}/${totalRequired} (${status})`);

        res.json({
          symbol,
          timeframe,
          marketType,
          candles: formattedCandles,
          required: totalRequired,
          fetched: formattedCandles.length,
          backtestCandles,
          warmupCandles,
          status
        });

      } catch (error: any) {
        this.logger.error('Candle verification error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Legacy candle verify handler for backwards compatibility
    this.handleLegacyCandleVerify = async (req: any, res: any) => {
      try {
        const { symbols, timeframes } = req.body;
        const status = [];

        for (const symbol of symbols) {
          const symbolStatus: any = { symbol, timeframes: {} };

          for (const timeframe of timeframes) {
            try {
              const end = Date.now();
              const start = end - (30 * 24 * 60 * 60 * 1000);
              const candles = this.candleCache ? 
                await this.candleCache.get('binance', symbol, timeframe, start, end) : [];
              
              symbolStatus.timeframes[timeframe] = {
                count: candles ? candles.length : 0,
                sufficient: candles ? candles.length >= 750 : false,
                minRequired: 750
              };
            } catch (error: any) {
              symbolStatus.timeframes[timeframe] = {
                count: 0, sufficient: false, minRequired: 750, error: error.message
              };
            }
          }
          status.push(symbolStatus);
        }
        res.json({ status });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    };

    // Phase 1 backtest endpoint
    this.app.post('/api/backtest/phase1', async (req, res) => {
      try {
        if (!this.candleCache) {
          return res.status(503).json({ error: 'Cache not initialized' });
        }

        const {
          symbols,
          selectedTimeframes,
          selectedMATypes,
          selectedFastPeriods,
          selectedSlowPeriods,
          backtestDays,
          fees,
          slippage,
          marketType = 'futures'
        } = req.body;

        // Import Phase1Optimizer
        const { Phase1Optimizer } = await import('./backtest/Phase1Optimizer');
        
        // Create a minimal scanner for the selected symbols
        const symbolScanner = {
          scan: async () => ({
            topGainers: symbols.map((symbol: string) => ({
              symbol,
              exchange: 'binance',
              volume24h: 0,
              priceNow: 0,
              price24hAgo: 0,
              gain24h: 0,
              timestamp: Date.now()
            }))
          })
        };

        // Initialize Phase1Optimizer with cache and scanner
        const phase1 = new Phase1Optimizer(this.candleCache, symbolScanner);

        // Convert timeframes to match expected format
        const timeframeMap: any = {
          '3m': '3m',
          '5m': '5m',
          '15m': '15m',
          '30m': '30m',
          '1h': '1h',
          '4h': '4h'
        };

        // Run optimization
        const results = await phase1.optimize({
          topN: symbols.length,
          minVolume24h: 0,
          excludeStablecoins: false,
          exchanges: ['binance'],
          timeframes: selectedTimeframes.map((tf: string) => timeframeMap[tf] || tf),
          windows: [{
            label: `${backtestDays}D`,
            durationMs: backtestDays * 24 * 60 * 60 * 1000
          }],
          maTypes: selectedMATypes,
          feeModel: {
            feeBps: fees * 100, // Convert percentage to basis points
            slippageBps: slippage * 100
          },
          fastPeriods: selectedFastPeriods,
          slowPeriods: selectedSlowPeriods
        });

        // Transform results to match dashboard expectations
        const transformedResults: Record<string, any[]> = {};
        
        for (const [symbol, combos] of Object.entries(results)) {
          transformedResults[symbol] = combos.map((combo: any) => ({
            maType: combo.maType,
            fast: combo.fast,
            slow: combo.slow,
            timeframe: combo.timeframe,
            netRoi: combo.roi * 100, // Convert to percentage
            winRate: combo.winRate || 0,
            totalTrades: combo.trades,
            maxDrawdown: combo.maxDrawdown || 0,
            profitFactor: combo.profitFactor || 0,
            sharpe: combo.sharpe || 0,
            trades: combo.tradeDetails || []
          }));
        }

        res.json({ results: transformedResults });
      } catch (error: any) {
        this.logger.error('Phase 1 backtest error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Sniper Phase 1 Backtest endpoint - Single symbol, exact time anchor
    this.app.post('/api/backtest/phase1-sniper', async (req, res) => {
      try {
        const {
          symbol,
          timeframe = '3m',
          marketType = 'futures',
          backtestDays = 2,
          maTypes = ['SMA', 'EMA'],
          fastPeriods = [10, 20, 30, 50, 75, 100, 150, 200, 250, 300],
          slowPeriods = [50, 75, 100, 150, 200, 250, 300, 350, 400, 500, 600, 700, 750],
          fees = 0.04,
          slippage = 0.02,
          direction = 'both',
          candles // Pre-fetched candles from /api/candles/verify
        } = req.body;

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        this.logger.info(`[Sniper Phase 1] Starting backtest for ${symbol} @ ${timeframe}, ${backtestDays}D`);

        // Import SniperBacktestEngine
        const { SniperBacktestEngine } = await import('./backtest/SniperBacktestEngine');
        const engine = new SniperBacktestEngine();

        // If candles not provided, fetch them
        let candleData = candles;
        if (!candleData || candleData.length === 0) {
          // Fetch candles using the same logic as /api/candles/verify
          const maxSlowPeriod = Math.max(...slowPeriods);
          const warmupCandles = Math.ceil(maxSlowPeriod * 1.25);
          const tfMinutes = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 }[timeframe] || 3;
          const tfMs = tfMinutes * 60 * 1000;
          
          const now = Date.now();
          const todayMidnightUTC = new Date(now);
          todayMidnightUTC.setUTCHours(0, 0, 0, 0);
          const backtestStartTime = todayMidnightUTC.getTime() - (backtestDays * 24 * 60 * 60 * 1000);
          const warmupStartTime = backtestStartTime - (warmupCandles * tfMs);
          const lastClosedCandleTime = Math.floor(now / tfMs) * tfMs - tfMs;
          
          // Get exchange manager
          let manager = this.exchangeManagers.get('binance');
          if (!manager) {
            for (const [, m] of this.accountManagers) {
              manager = m;
              break;
            }
          }
          
          if (!manager) {
            return res.status(503).json({ error: 'No exchange manager available' });
          }

          const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
          const totalRequired = warmupCandles + Math.ceil((lastClosedCandleTime - backtestStartTime) / tfMs) + 1;
          
          // Fetch with pagination
          const allCandles: any[] = [];
          let fetchSince = warmupStartTime;
          const maxPerCall = 1000;
          
          while (allCandles.length < totalRequired) {
            const limit = Math.min(totalRequired - allCandles.length, maxPerCall);
            const ohlcv = await manager.getExchange().fetchOHLCV(ccxtSymbol, timeframe, fetchSince, limit);
            
            if (!ohlcv || ohlcv.length === 0) break;
            
            const parsed = ohlcv.map((c: any) => ({
              timestamp: Number(c[0]),
              open: Number(c[1]),
              high: Number(c[2]),
              low: Number(c[3]),
              close: Number(c[4]),
              volume: Number(c[5])
            }));
            
            allCandles.push(...parsed);
            if (parsed.length > 0) {
              fetchSince = parsed[parsed.length - 1].timestamp + tfMs;
            }
            if (fetchSince > lastClosedCandleTime) break;
            
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          
          // Dedupe and sort
          candleData = Array.from(
            new Map(allCandles.map(c => [c.timestamp, c])).values()
          ).sort((a, b) => a.timestamp - b.timestamp);
        }

        if (!candleData || candleData.length < 100) {
          return res.status(400).json({ error: `Insufficient candle data: ${candleData?.length || 0} candles` });
        }

        // Run the backtest
        const result = engine.runPhase1(candleData, {
          symbol,
          timeframe,
          backtestDays,
          maTypes,
          fastPeriods,
          slowPeriods,
          feeModel: {
            feeBps: fees * 100, // Convert percentage to basis points
            slippageBps: slippage * 100
          },
          direction
        });

        this.logger.info(`[Sniper Phase 1] Complete: ${result.totalCombos} combos tested, top ROI: ${result.phase1Top50[0]?.netRoi.toFixed(2)}%`);

        res.json(result);
      } catch (error: any) {
        this.logger.error('[Sniper Phase 1] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Sniper Phase 2 Backtest endpoint - Risk & Performance Refinement
    this.app.post('/api/backtest/phase2-sniper', async (req, res) => {
      try {
        const {
          symbol,
          timeframe = '3m',
          marketType = 'futures',
          backtestDays = 2,
          fees = 0.04,
          slippage = 0.02,
          overtradingThreshold = 6,
          direction = 'both',
          phase1Top5,
          candles
        } = req.body;

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        if (!phase1Top5 || phase1Top5.length === 0) {
          return res.status(400).json({ error: 'Phase 1 top 5 combos are required' });
        }

        this.logger.info(`[Sniper Phase 2] Starting refinement for ${symbol} with ${phase1Top5.length} combos`);

        // If candles not provided, fetch them (same as Phase 1)
        let candleData = candles;
        if (!candleData || candleData.length === 0) {
          // Get max slow period from phase1Top5
          const maxSlowPeriod = Math.max(...phase1Top5.map((c: any) => c.slow));
          const warmupCandles = Math.ceil(maxSlowPeriod * 1.25);
          const tfMinutes = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 }[timeframe] || 3;
          const tfMs = tfMinutes * 60 * 1000;
          
          const now = Date.now();
          const todayMidnightUTC = new Date(now);
          todayMidnightUTC.setUTCHours(0, 0, 0, 0);
          const backtestStartTime = todayMidnightUTC.getTime() - (backtestDays * 24 * 60 * 60 * 1000);
          const warmupStartTime = backtestStartTime - (warmupCandles * tfMs);
          const lastClosedCandleTime = Math.floor(now / tfMs) * tfMs - tfMs;
          
          // Get exchange manager
          let manager = this.exchangeManagers.get('binance');
          if (!manager) {
            for (const [, m] of this.accountManagers) {
              manager = m;
              break;
            }
          }
          
          if (!manager) {
            return res.status(503).json({ error: 'No exchange manager available' });
          }

          this.logger.info(`[Sniper Phase 2] Fetching candles for ${symbol}...`);
          const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
          const totalRequired = warmupCandles + Math.ceil((lastClosedCandleTime - backtestStartTime) / tfMs) + 1;
          
          const allCandles: any[] = [];
          let fetchSince = warmupStartTime;
          const maxPerCall = 1000;
          
          while (allCandles.length < totalRequired) {
            const limit = Math.min(totalRequired - allCandles.length, maxPerCall);
            const ohlcv = await manager.getExchange().fetchOHLCV(ccxtSymbol, timeframe, fetchSince, limit);
            
            if (!ohlcv || ohlcv.length === 0) break;
            
            const parsed = ohlcv.map((c: any) => ({
              timestamp: Number(c[0]),
              open: Number(c[1]),
              high: Number(c[2]),
              low: Number(c[3]),
              close: Number(c[4]),
              volume: Number(c[5])
            }));
            
            allCandles.push(...parsed);
            if (parsed.length > 0) {
              fetchSince = parsed[parsed.length - 1].timestamp + tfMs;
            }
            if (fetchSince > lastClosedCandleTime) break;
            
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          
          candleData = allCandles;
          this.logger.info(`[Sniper Phase 2] Fetched ${candleData.length} candles`);
        }

        if (!candleData || candleData.length === 0) {
          return res.status(400).json({ error: 'Failed to fetch candle data' });
        }

        // Import Phase2SniperEngine
        const { Phase2SniperEngine } = await import('./backtest/Phase2SniperEngine');
        const engine = new Phase2SniperEngine();

        const result = engine.runPhase2(candleData, phase1Top5, {
          symbol,
          timeframe,
          backtestDays,
          fees,
          slippage,
          overtradingThreshold,
          direction
        });

        this.logger.info(`[Sniper Phase 2] Complete: ${result.phase2Champions.length} champions selected`);

        res.json(result);
      } catch (error: any) {
        this.logger.error('[Sniper Phase 2] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Create Trend Hunter Soldier endpoint
    this.app.post('/api/soldiers/trend-hunter/create', async (req, res) => {
      try {
        const config = req.body;
        
        // Validate required fields
        if (!config.symbol || !config.accountId) {
          return res.status(400).json({ error: 'Missing required fields: symbol, accountId' });
        }

        this.logger.info(`[Trend Hunter] Creating soldier for ${config.symbol}`, config);

        // Generate unique soldier ID for Trend Hunter
        const soldierId = `TH_${config.symbol}_${Date.now()}`;
        
        // Build Trend Hunter soldier config
        const soldierConfig = {
          id: soldierId,
          name: config.name || null,
          symbol: config.symbol.toUpperCase(),
          accountId: config.accountId,
          mode: config.mode || 'paper',
          status: 'active' as const,
          strategyType: 'trend-hunter' as const,
          direction: config.direction || 'both',
          capital: config.capital || 1000,
          initialCapital: config.capital || 1000,
          equity: config.capital || 1000,
          leverage: config.leverage || 10,
          timeframe: config.timeframe || '3m',
          marketType: config.marketType || 'Futures USD-M',
          reinvestmentRate: config.reinvestmentRate ?? 0.5,
          profitGoal: config.profitGoal || 0,  // 0 = no limit, reinvest indefinitely
          position: 'flat' as const,
          entryPrice: null,
          entryCandleTimestamp: null,
          totalTrades: 0,
          winningTrades: 0,
          profitLocked: 0,
          createdAt: new Date().toISOString(),
          trendHunterState: {
            boxTop: null,
            boxBottom: null,
            haOpen: null,
            haClose: null,
            lastHtfTimestamp: null,
            htfTimeframe: config.trendHunterState?.htfTimeframe || '1h',
            boxLookback: config.trendHunterState?.boxLookback || 4,
            hardSlPercent: config.trendHunterState?.hardSlPercent || 2.0,
            pendingSlOrderId: undefined
          },
          strategy: {
            maType: 'TrendHunter',
            fast: 0,
            slow: 0
          },
          tradeLog: [],
          signalLog: []
        };

        // Save to database
        await db.initialize();
        db.saveSoldier(soldierConfig);

        // Add to in-memory soldiers map
        this.soldiers.set(soldierId, {
          id: soldierId,
          accountId: config.accountId,
          symbol: config.symbol.toUpperCase(),
          timeframe: config.timeframe || '3m',
          status: 'active',
          pnl: 0,
          capitalU: config.capital || 1000,
          goalU: 0,
          leverage: config.leverage || 10,
          champion: null,
          maType: 'TrendHunter',
          fastPeriod: 0,
          slowPeriod: 0,
          marketType: config.marketType === 'Futures COIN-M' ? 'futures' : 'futures',
          createdAt: new Date(),
          deployedAt: new Date()
        });

        this.logger.info(`[Trend Hunter] Created soldier: ${soldierId}`);

        res.json({ 
          success: true, 
          soldierId,
          message: `Trend Hunter soldier created for ${config.symbol}`
        });
      } catch (error: any) {
        this.logger.error('[Trend Hunter Create] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Manual Soldier Deployment endpoint
    this.app.post('/api/soldiers/manual-deploy', async (req, res) => {
      try {
        const soldierConfig = req.body;
        
        // Validate required fields
        if (!soldierConfig.symbol || !soldierConfig.accountId || !soldierConfig.strategy) {
          return res.status(400).json({ error: 'Missing required fields: symbol, accountId, strategy' });
        }

        this.logger.info(`[Manual Deploy] Deploying soldier for ${soldierConfig.symbol}`, soldierConfig);

        // Generate unique soldier ID
        const soldierId = `${soldierConfig.symbol}_${soldierConfig.strategy.maType}_${soldierConfig.strategy.fast}_${soldierConfig.strategy.slow}_${Date.now()}`;
        
        // Extract backtest final state for continuity (if provided)
        const backtestFinalState = soldierConfig.backtestFinalState || null;
        if (backtestFinalState) {
          const lastCandleInfo = backtestFinalState.lastCandleTimestamp 
            ? new Date(backtestFinalState.lastCandleTimestamp).toISOString() 
            : 'N/A (trade log only)';
          this.logger.info(`[Manual Deploy] Soldier will resume from backtest state: position=${backtestFinalState.position || 'flat'}, lastCandle=${lastCandleInfo}, trades=${backtestFinalState.tradeLog?.length || 0}`);
        }
        
        // Transform backtest TradeRecord to frontend TradeLogEntry format
        // IMPORTANT: Apply leverage to convert native returns to leveraged returns
        const transformBacktestTradeLog = (rawTrades: any[], symbol: string, capital: number, leverage: number, strategy: any) => {
          if (!rawTrades || rawTrades.length === 0) return [];
          
          const effectiveLeverage = leverage > 0 ? leverage : 1;
          
          return rawTrades.map((t: any, idx: number) => {
            const capitalBase = capital > 0 ? capital : 1000;
            const nativeNetPct = t.netPnlPercent ?? t.netPnl ?? 0;
            const nativeGrossPct = t.grossPnlPercent ?? t.grossPnl ?? 0;
            const nativeFeePct = t.feesPercent ?? t.fees ?? 0;
            const nativeSlippagePct = t.slippagePercent ?? 0;
            
            // Apply leverage to get actual dollar P&L
            const netPnlDollar = (nativeNetPct / 100) * effectiveLeverage * capitalBase;
            const grossPnlDollar = (nativeGrossPct / 100) * effectiveLeverage * capitalBase;
            const feesDollar = (nativeFeePct / 100) * effectiveLeverage * capitalBase;
            const slippageDollar = (nativeSlippagePct / 100) * effectiveLeverage * capitalBase;
            
            // Safely create timestamp - handle various formats
            let timestamp: string;
            if (t.exitTime && typeof t.exitTime === 'string') {
              timestamp = t.exitTime;
            } else if (t.entryTime && typeof t.entryTime === 'string') {
              timestamp = t.entryTime;
            } else if (t.exitTimestamp || t.entryTimestamp) {
              const ts = t.exitTimestamp || t.entryTimestamp;
              timestamp = new Date(ts).toISOString();
            } else {
              // Fallback to current time if no timestamp available
              timestamp = new Date().toISOString();
            }
            
            return {
              id: String(t.id ?? idx + 1),
              timestamp,
              type: 'EXIT',
              symbol: symbol,
              direction: (t.direction?.toUpperCase() || 'LONG'),
              entryPrice: t.entryPrice,
              exitPrice: t.exitPrice,
              size: capitalBase * effectiveLeverage,
              fees: feesDollar,
              slippage: slippageDollar,
              grossPnl: grossPnlDollar,
              netPnl: netPnlDollar,
              isBacktest: true, // Flag to distinguish backtest trades from live trades
              strategySnapshot: {
                maType: strategy?.maType || 'SMA',
                fast: strategy?.fast || 50,
                slow: strategy?.slow || 200,
                useADX: strategy?.useADX ?? false,
                adxThreshold: strategy?.adxThreshold,
                useATR: strategy?.useATR ?? false,
                slMultiplier: strategy?.slMultiplier,
                useTP: strategy?.useTP ?? false,
                tpMultiplier: strategy?.tpMultiplier
              },
              note: t.exitReason || t.note || ''
            };
          });
        };
        
        // Transform trade log from backtest format to frontend format (with leverage)
        const rawTradeLog = backtestFinalState?.tradeLog || [];
        console.log(`📊 [DEPLOY] Backtest trade log received: ${rawTradeLog.length} trades`);
        
        const transformedTradeLog = rawTradeLog.length > 0
          ? transformBacktestTradeLog(
              rawTradeLog, 
              soldierConfig.symbol, 
              soldierConfig.capital || 1000, 
              soldierConfig.leverage || 1,
              soldierConfig.strategy
            )
          : [];
        
        console.log(`📊 [DEPLOY] Transformed trade log: ${transformedTradeLog.length} entries (isBacktest=true)`);
        if (soldierConfig.reinvestmentRate !== undefined) {
          console.log(`💰 [DEPLOY] Reinvestment rate: ${(soldierConfig.reinvestmentRate * 100).toFixed(0)}%`);
        }
        
        // Create immutable soldier snapshot with initial state for continuity
        const soldierSnapshot = {
          id: soldierId,
          createdAt: new Date().toISOString(),
          status: 'active' as const,
          ...soldierConfig,
          // Soldier state initialization - hydrated from backtest if available
          lastProcessedCandleTimestamp: backtestFinalState?.lastCandleTimestamp || null,
          prevFastMA: backtestFinalState?.prevFastMA || null,
          prevSlowMA: backtestFinalState?.prevSlowMA || null,
          currentFastMA: backtestFinalState?.lastFastMA || null,
          currentSlowMA: backtestFinalState?.lastSlowMA || null,
          position: backtestFinalState?.position || 'flat',
          entryPrice: backtestFinalState?.entryPrice || null,
          entryTime: backtestFinalState?.entryTime || null,
          equity: backtestFinalState?.equity ?? 1.0,
          totalTrades: backtestFinalState?.totalTrades ?? 0,
          winningTrades: backtestFinalState?.winningTrades ?? 0,
          tradeLog: transformedTradeLog,
          // Phase 1 enhancements
          signalLog: [], // Fresh signal log for live trading
          reinvestmentRate: soldierConfig.reinvestmentRate ?? 0.5, // Default 50%
          initialCapital: soldierConfig.capital || 1000,
          pendingReconfigure: null,
          lastReconfigTimestamp: null
        };

        // Save to SQLite database (fast path - < 10ms target)
        const saveStartTime = Date.now();
        await db.initialize();
        db.saveSoldier(soldierSnapshot);
        
        // Save trade logs if present
        if (soldierSnapshot.tradeLog && soldierSnapshot.tradeLog.length > 0) {
          db.replaceTradeLogs(soldierId, soldierSnapshot.tradeLog);
        }
        
        const saveDuration = Date.now() - saveStartTime;
        this.logger.info(`[Manual Deploy] Soldier saved to SQLite: ${soldierId} (${saveDuration}ms)`);
        console.log(`✅ [DEPLOY] Soldier ${soldierId} saved to SQLite database (${saveDuration}ms)`);

        // Add soldier to monitoring (both live and paper modes)
        console.log(`🎖️ [DEPLOY] Checking monitor: soldierMonitor=${!!this.soldierMonitor}, mode=${soldierConfig.mode}`);
        
        if (this.soldierMonitor) {
          // Always add to monitor for live and paper modes
          if (soldierConfig.mode === 'live' || soldierConfig.mode === 'paper') {
            this.soldierMonitor.addSoldier(soldierSnapshot as any);
            const monitorCount = this.soldierMonitor.getSoldierCount();
            console.log(`🎖️ [DEPLOY] ✅ Soldier ${soldierId} added to SoldierMonitor | Total in monitor: ${monitorCount}`);
            this.logger.info(`[Manual Deploy] Soldier ${soldierId} added to live monitor | Total: ${monitorCount}`);
          } else {
            console.log(`🎖️ [DEPLOY] ⏸️ Soldier ${soldierId} NOT added (mode=${soldierConfig.mode}, not live/paper)`);
          }
        } else {
          console.error(`🎖️ [DEPLOY] ❌ SoldierMonitor not initialized! Cannot add soldier to monitor.`);
          this.logger.error(`[Manual Deploy] SoldierMonitor not initialized!`);
        }

        res.json({
          success: true,
          soldierId,
          message: `Soldier deployed successfully (${soldierConfig.mode} mode)`,
          soldier: soldierSnapshot
        });
      } catch (error: any) {
        this.logger.error('[Manual Deploy] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // List all deployed soldiers
    // NOTE: This endpoint is used by the MACO (MA Crossover) dashboard.
    // Confluence and Trend Hunter soldiers have their own dedicated endpoints.
    this.app.get('/api/soldiers/list', async (req, res) => {
      try {
        // Read all soldiers from SQLite database (fast path - < 100ms target)
        const loadStartTime = Date.now();
        await db.initialize();
        let allSoldiers: any[] = db.getAllSoldiers();
        const loadDuration = Date.now() - loadStartTime;
        
        if (loadDuration > 100) {
          this.logger.warn(`[Soldiers List] Slow load: ${loadDuration}ms for ${allSoldiers.length} soldiers`);
        }

        // Filter out Confluence and Trend Hunter soldiers — they have dedicated endpoints
        allSoldiers = allSoldiers.filter((s: any) =>
          s.strategyType !== 'confluence' && s.strategyType !== 'trend-hunter'
        );

        // Normalize soldier data with defaults
        const normalizedSoldiers = allSoldiers.map((s: any) => ({
          id: s.id || `soldier_${Date.now()}`,
          name: s.name || null,  // No fallback - preserve custom name or null
          symbol: s.symbol || 'UNKNOWN',
          strategyType: s.strategyType || 'ma',  // 'ma' or 'trend-hunter'
          trendHunterState: s.trendHunterState || null,  // Trend Hunter state (null for MA soldiers)
          maType: s.strategy?.maType || s.maType || 'SMA',
          fast: s.strategy?.fast || s.fast || 50,
          slow: s.strategy?.slow || s.slow || 200,
          accountId: s.accountId || '',
          capital: s.capital || 0,
          initialCapital: s.initialCapital ?? s.capital ?? 0,
          leverage: s.leverage || 1,
          status: ['active', 'paused', 'exit_only', 'stopped'].includes(s.status) ? s.status : 'active',
          mode: s.mode || 'paper',
          createdAt: s.createdAt || new Date().toISOString(),
          currentPnl: s.currentPnl ?? 0,
          equity: s.equity ?? s.capital ?? 0,
          profitLocked: s.profitLocked ?? 0,
          // Frontend field mappings (UI expects these names)
          capitalU: s.capital || 0,
          pnl: (s.equity ?? s.capital ?? 0) - (s.initialCapital ?? s.capital ?? 0),
          initialCapitalU: s.initialCapital ?? s.capital ?? 0,
          openPosition: s.openPosition || { direction: null, entryPrice: null, size: null, entryTime: null },
          lastSignalTime: s.lastSignalTime || null,
          pendingReconfigure: s.pendingReconfigure || null,
          pendingReassign: s.pendingReassign || null,
          strategy: s.strategy || {},
          tradeLog: s.tradeLog || [],
          // Phase 1 enhancements: signal log, reinvestment
          signalLog: s.signalLog || [],
          reinvestmentRate: s.reinvestmentRate ?? 0.5, // Default 50%
          lastReconfigTimestamp: s.lastReconfigTimestamp || null,
          direction: s.direction || s.strategy?.direction || 'both',
          useADX: s.useADX ?? s.strategy?.useADX ?? false,
          adxThreshold: s.adxThreshold ?? s.strategy?.adxThreshold ?? 25,
          useATR: s.useATR ?? s.strategy?.useATR ?? false,
          slMultiplier: s.slMultiplier ?? s.strategy?.slMultiplier ?? 1.0,
          useTP: s.useTP ?? s.strategy?.useTP ?? false,
          tpMultiplier: s.tpMultiplier ?? s.strategy?.tpMultiplier ?? 2.0,
          exitMode: s.exitMode ?? s.strategy?.exitMode ?? 'OCO_Plus_MA',
          profitGoal: s.profitGoal ?? s.strategy?.profitGoal?.value ?? 0,
          maxDrawdown: s.maxDrawdown ?? 0,
          winRate: s.winRate ?? (s.totalTrades > 0 ? (s.winningTrades / s.totalTrades) * 100 : 0),
          totalTrades: s.totalTrades ?? 0,
          winningTrades: s.winningTrades ?? 0
        }));

        res.json({ soldiers: normalizedSoldiers });
      } catch (error: any) {
        this.logger.error('[Soldiers List] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Phase 2 backtest endpoint  
    this.app.post('/api/backtest/phase2', async (req, res) => {
      try {
        if (!this.candleCache) {
          return res.status(503).json({ error: 'Cache not initialized' });
        }

        const limit = Math.max(1, Math.min(500, Number(req.query.limit ?? 25)));
        const offset = Math.max(0, Number(req.query.offset ?? 0));

        const {
          phase1Results,
          maxTradesPerDay = 6,
          backtestDays = 7,
          stabilityThreshold = 0.3,
          fees = 0.1,
          slippage = 0.05,
          requirePositiveROI = false
        } = req.body;

        // Import Phase2Optimizer
        const { Phase2Optimizer } = await import('./backtest/Phase2Optimizer');
        
        // Initialize Phase2Optimizer
        const phase2 = new Phase2Optimizer(this.candleCache);

        // Run optimization
        const detailed = await phase2.optimizeDetailed(
          phase1Results,
          {
            feeBps: fees * 100,
            slippageBps: slippage * 100
          },
          {
            maxTradesPerDay,
            backtestDays,
            stabilityThreshold,
            adxPeriod: 14,
            adxThreshold: 20,
            atrPeriod: 14,
            requirePositiveROI: Boolean(requirePositiveROI)
          }
        );

        const champions = detailed.champions;
        const candidatesAll = (detailed.candidates || [])
          .filter((c: any) => c && c.riskScore && Number.isFinite(c.riskScore.finalScore))
          .sort((a: any, b: any) => (b.riskScore.finalScore || 0) - (a.riskScore.finalScore || 0));

        const totalCandidates = candidatesAll.length;
        const candidatesSlice = candidatesAll.slice(offset, offset + limit);

        // Transform results for dashboard
        const transformedChampions: Record<string, any> = {};
        
        for (const [symbol, champion] of Object.entries(champions)) {
          transformedChampions[symbol] = {
            combo: {
              maType: champion.combo.maType,
              fast: champion.combo.fast,
              slow: champion.combo.slow,
              timeframe: champion.combo.timeframe
            },
            riskConfig: champion.riskConfig,
            netRoi: champion.netROI * 100, // Convert to percentage
            winRate: champion.trades.filter(t => t.pnl > 0).length / Math.max(1, champion.trades.length),
            totalTrades: champion.trades.length,
            tradesPerDay: champion.tradesPerDay,
            passesOvertrading: champion.tradesPerDay <= maxTradesPerDay,
            passesStability: champion.passesStability,
            stabilityRatio: champion.stabilityRatio,
            subPeriodROIs: champion.subPeriodROIs.map(roi => roi * 100), // Convert to percentages
            passesGuardrails: champion.passesGuardrails,
            // Risk-adjusted scoring transparency
            marketHeader: (champion as any).marketHeader || null,
            marketRecommendation: (champion as any).marketRecommendation || null,
            marketContext: (champion as any).marketContext || null,
            riskScore: (champion as any).riskScore ? {
              rawScore: (champion as any).riskScore.rawScore,
              finalScore: (champion as any).riskScore.finalScore,
              roi: (champion as any).riskScore.roi,
              winRate: (champion as any).riskScore.winRate,
              adjustedWinRate: (champion as any).riskScore.adjustedWinRate,
              slBonus: (champion as any).riskScore.slBonus,
              regimeBonus: (champion as any).riskScore.regimeBonus,
              maxDrawdown: (champion as any).riskScore.maxDrawdown,
              regimeFit: (champion as any).riskScore.regimeFit,
              penalties: (champion as any).riskScore.penalties
            } : null,
            top3Candidates: (champion as any).top3Candidates || null,
            trades: champion.trades.map(trade => ({
              entryTime: new Date(trade.entryBar * 300000).toISOString(), // Assuming 5m timeframe
              exitTime: new Date(trade.exitBar * 300000).toISOString(),
              entryPrice: trade.entryPrice,
              exitPrice: trade.exitPrice,
              direction: trade.direction,
              pnl: trade.pnl * 100, // Convert to percentage
              exitReason: trade.exitReason
            }))
          };
        }

        const transformedCandidates = candidatesSlice.map((c: any) => ({
          symbol: c.symbol,
          exchange: c.exchange,
          combo: c.combo,
          riskConfig: c.riskConfig,
          netRoi: (c.netROI ?? 0) * 100,
          winRate: c.winRate,
          totalTrades: c.totalTrades,
          tradesPerDay: c.tradesPerDay,
          passesOvertrading: c.passesOvertrading,
          passesStability: c.passesStability,
          stabilityRatio: c.stabilityRatio,
          passesGuardrails: c.passesGuardrails,
          marketHeader: c.marketHeader,
          marketRecommendation: c.marketRecommendation,
          marketContext: c.marketContext,
          riskScore: c.riskScore,
          trades: (c.trades || []).map((trade: any) => ({
            entryTime: new Date(trade.entryBar * 300000).toISOString(),
            exitTime: new Date(trade.exitBar * 300000).toISOString(),
            entryPrice: trade.entryPrice,
            exitPrice: trade.exitPrice,
            direction: trade.direction,
            pnl: trade.pnl * 100,
            exitReason: trade.exitReason
          }))
        }));

        res.json({
          champions: transformedChampions,
          candidates: transformedCandidates,
          page: {
            total: totalCandidates,
            limit,
            offset
          }
        });
      } catch (error: any) {
        this.logger.error('Phase 2 backtest error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get cache stats
    this.app.get('/api/cache/stats', async (_, res) => {
      try {
        const stats = await this.candleCache.getStats();
        const cacheDir = path.join(process.cwd(), 'cache', 'candles');
        const files = await fs.readdir(cacheDir).catch(() => []);
        
        let totalSize = 0;
        for (const file of files) {
          const stat = await fs.stat(path.join(cacheDir, file)).catch(() => null);
          if (stat) totalSize += stat.size;
        }

        res.json({ 
          ...stats,
          fileCount: files.length,
          totalSizeGB: (totalSize / 1024 / 1024 / 1024).toFixed(2),
          topGainers: this.topGainers.map(g => g.symbol)
        });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // ==================== DATA MANAGEMENT ENDPOINTS ====================

    // Get data management statistics
    this.app.get('/api/data-management/stats', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        const stats = dataManager.getDataStats();
        res.json({ success: true, stats });
      } catch (error: any) {
        this.logger.error('[Data Management] Stats error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Clean up old backtest results (with safety checks)
    this.app.post('/api/data-management/cleanup-backtests', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        this.logger.info('[Data Management] Starting backtest cleanup...');
        const result = dataManager.cleanupOldBacktests();
        
        this.logger.info(`[Data Management] Backtest cleanup complete: deleted=${result.deleted}, skipped=${result.skipped}`);
        res.json({ success: result.success, result });
      } catch (error: any) {
        this.logger.error('[Data Management] Backtest cleanup error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Clean up unused candle data (with safety checks)
    this.app.post('/api/data-management/cleanup-candles', async (req, res) => {
      try {
        const { daysThreshold = 14 } = req.body;
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        this.logger.info(`[Data Management] Starting candle cleanup (threshold: ${daysThreshold} days)...`);
        const result = dataManager.cleanupUnusedCandles(daysThreshold);
        
        this.logger.info(`[Data Management] Candle cleanup complete: deleted=${result.deleted} symbols`);
        res.json({ success: result.success, result });
      } catch (error: any) {
        this.logger.error('[Data Management] Candle cleanup error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Clean up unused warmup data (with safety checks)
    this.app.post('/api/data-management/cleanup-warmup', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        this.logger.info('[Data Management] Starting warmup data cleanup...');
        const result = dataManager.cleanupUnusedWarmupData();
        
        this.logger.info(`[Data Management] Warmup cleanup complete`);
        res.json({ success: result.success, result });
      } catch (error: any) {
        this.logger.error('[Data Management] Warmup cleanup error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Run full maintenance (all cleanups + vacuum)
    this.app.post('/api/data-management/full-maintenance', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        this.logger.info('[Data Management] Starting full maintenance...');
        const result = dataManager.runFullMaintenance();
        
        this.logger.info(`[Data Management] Full maintenance complete`);
        res.json({ success: true, result });
      } catch (error: any) {
        this.logger.error('[Data Management] Full maintenance error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Check deletion safety before cleanup
    this.app.post('/api/data-management/check-safety', async (req, res) => {
      try {
        const { type, identifier } = req.body;
        
        if (!type || !['backtest', 'candles', 'warmup'].includes(type)) {
          return res.status(400).json({ error: 'Invalid type. Must be: backtest, candles, or warmup' });
        }
        
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        const safety = dataManager.checkDeletionSafety(type, identifier);
        res.json({ success: true, safety });
      } catch (error: any) {
        this.logger.error('[Data Management] Safety check error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Get active soldiers info (for UI display)
    this.app.get('/api/data-management/active-soldiers', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        const soldiers = dataManager.getActiveSoldiersWithStrategies();
        const symbols = dataManager.getActiveSoldierSymbols();
        
        res.json({ 
          success: true, 
          activeSoldiers: soldiers,
          activeSymbols: symbols,
          count: soldiers.length
        });
      } catch (error: any) {
        this.logger.error('[Data Management] Active soldiers error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Prune candles by timeframe (manual trigger)
    this.app.post('/api/data-management/prune-candles-by-timeframe', async (req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        // Allow custom retention or use defaults from config
        const retentionConfig = this.loadRetentionConfig();
        const candleRetention = req.body.candleRetention || retentionConfig?.candleRetention?.byTimeframe || {
          '1m': 14, '3m': 14, '5m': 14, '15m': 14, '30m': 14,
          '1h': 30, '4h': 30, '1d': 30, '1w': 180
        };
        const safetyMinDays = req.body.safetyMinDays || retentionConfig?.candleRetention?.safetyMinDaysForActiveSoldiers || 30;
        
        this.logger.info('[Data Management] Manual candle pruning triggered');
        const result = dataManager.pruneByTimeframe(candleRetention, safetyMinDays);
        
        res.json({ success: true, result });
      } catch (error: any) {
        this.logger.error('[Data Management] Candle pruning error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Get database growth monitoring data
    this.app.get('/api/data-management/db-growth', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        const retentionConfig = this.loadRetentionConfig();
        const alertThreshold = retentionConfig?.dbGrowthMonitoring?.alertThresholdPercent || 20;
        
        const monitoring = dataManager.monitorDatabaseGrowth(this.previousDbSizeBytes, alertThreshold);
        
        res.json({ success: true, ...monitoring });
      } catch (error: any) {
        this.logger.error('[Data Management] DB growth monitoring error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Run automated cleanup (all operations)
    this.app.post('/api/data-management/run-automated-cleanup', async (req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        // Load config
        const retentionConfig = this.loadRetentionConfig();
        
        this.logger.info('[Data Management] Manual automated cleanup triggered');
        const result = dataManager.runAutomatedCleanup({
          candleRetention: retentionConfig?.candleRetention?.byTimeframe,
          safetyMinDaysForActiveSoldiers: retentionConfig?.candleRetention?.safetyMinDaysForActiveSoldiers || 30,
          paperTradeRetentionDays: retentionConfig?.tradeLogRetention?.paperTrading?.deleteOlderThanDays || 30,
          keepPaperHistoryForActiveSoldiers: retentionConfig?.tradeLogRetention?.paperTrading?.keepHistoryForActiveSoldiers !== false,
          runBacktestCleanup: req.body.includeBacktestCleanup !== false
        });
        
        res.json({ success: true, result });
      } catch (error: any) {
        this.logger.error('[Data Management] Automated cleanup error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Get retention config (for UI display)
    this.app.get('/api/data-management/retention-config', async (_req, res) => {
      try {
        const retentionConfig = this.loadRetentionConfig();
        res.json({ 
          success: true, 
          config: retentionConfig,
          configLoaded: retentionConfig !== null
        });
      } catch (error: any) {
        this.logger.error('[Data Management] Retention config error:', error);
        res.status(500).json({ success: false, error: error.message });
      }
    });
  }

  private setupWebSocket(): void {
    this.io.on('connection', (socket) => {
      // Quiet mode: only log errors, not connect/disconnect (reduces console noise)
      this.logger.debug('WebSocket client connected', { id: socket.id });

      // Send initial state with frontend field mappings
      const soldiersByAccount: Record<string, any[]> = {};
      this.soldiers.forEach(soldier => {
        if (!soldiersByAccount[soldier.accountId]) {
          soldiersByAccount[soldier.accountId] = [];
        }
        // Map backend fields to frontend-expected names
        const s = soldier as any;
        soldiersByAccount[soldier.accountId].push({
          ...soldier,
          capitalU: s.capital || s.capitalU || 0,
          pnl: (s.equity ?? s.capital ?? 0) - (s.initialCapital ?? s.capital ?? 0),
          initialCapitalU: s.initialCapital ?? s.capital ?? 0
        });
      });

      const metricsObj: Record<string, MetricsState> = {};
      this.metrics.forEach((metric, accountId) => {
        metricsObj[accountId] = metric;
      });

      // Emit real accounts with UI-friendly name
      const uiAccounts = Array.from(this.accounts.values()).map(a => ({
        id: a.id,
        name: a.displayName || a.id,
        exchange: a.exchange
      }));
      socket.emit('initial-state', {
        soldiers: soldiersByAccount,
        metrics: metricsObj,
        accounts: uiAccounts
      });

      socket.on('disconnect', () => {
        // Quiet mode: only log errors
        this.logger.debug('WebSocket client disconnected', { id: socket.id });
      });

      socket.on('error', (err: any) => {
        this.logger.error('WebSocket error', err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  public async initialize(): Promise<void> {
    try {
      this.logger.info('Initializing MACO Moment Production Server...');

      // Initialize SQLite database and run migration if needed
      console.log('');
      console.log('═══════════════════════════════════════════════════════════════════════');
      console.log('💾 [DATABASE] Initializing SQLite database...');
      console.log('═══════════════════════════════════════════════════════════════════════');
      
      await db.initialize();
      
      // Check if migration needed (no soldiers in DB but JSON files exist)
      const stats = db.getStats();
      if (stats.soldiers === 0) {
        const configDir = path.join(process.cwd(), 'config');
        const files = await fs.readdir(configDir).catch(() => []);
        const soldierFiles = files.filter((f: string) => f.endsWith('_soldiers.json') && !f.includes('_backup'));
        
        if (soldierFiles.length > 0) {
          console.log('📦 [DATABASE] JSON files found - run "npm run migrate:sqlite" to migrate');
          console.log('   Or migration will happen automatically when SoldierMonitor loads');
        }
      }
      
      const finalStats = db.getStats();
      console.log(`💾 [DATABASE] Ready | Soldiers: ${finalStats.soldiers} | Accounts: ${finalStats.accounts}`);
      console.log('═══════════════════════════════════════════════════════════════════════');
      console.log('');

      // Load configurations
      await this.loadConfigurations();

      // Initialize cache
      await this.candleCache.initialize();
      this.logger.info('Cache system initialized');

      // Initialize exchange managers
      await this.initializeExchanges();

      // Initialize scanner
      const exchangeConfigs = new Map<string, ExchangeConfig>();
      this.config.getConfig().exchanges.forEach((config, name) => {
        exchangeConfigs.set(name, config);
      });
      
      this.scanner = new MomentumScannerV2(exchangeConfigs, this.candleCache, this.rateLimiter);
      await this.scanner!.initialize();

      // Initialize PulseHunter Scanner (if enabled via env var)
      if (process.env.PULSEHUNTER_ENABLE === '1') {
        console.log('');
        console.log('═══════════════════════════════════════════════════════════════════════');
        console.log('🔍 [PULSEHUNTER] Feature enabled - initializing scanner...');
        console.log('═══════════════════════════════════════════════════════════════════════');
        
        try {
          const { PulseHunterScanner } = await import('./scanner/PulseHunterScanner');
          this.pulseHunterScanner = new PulseHunterScanner(this.scanner, {
            topN: parseInt(process.env.PULSEHUNTER_TOP_N || '10', 10),
            minVolume24h: parseInt(process.env.PULSEHUNTER_MIN_VOLUME || '1000000', 10),
            scanIntervalMs: parseInt(process.env.PULSEHUNTER_SCAN_INTERVAL_MS || '300000', 10),
          });
          this.pulseHunterScanner.start();
          
          console.log('🔍 [PULSEHUNTER] Scanner started successfully');
          console.log(`   Top N: ${process.env.PULSEHUNTER_TOP_N || '10'}`);
          console.log(`   Min Volume: $${parseInt(process.env.PULSEHUNTER_MIN_VOLUME || '1000000', 10).toLocaleString()}`);
          console.log(`   Scan Interval: ${parseInt(process.env.PULSEHUNTER_SCAN_INTERVAL_MS || '300000', 10) / 1000}s`);
          console.log('═══════════════════════════════════════════════════════════════════════');
          console.log('');
          
          this.logger.info('[PulseHunter] Scanner initialized and running');
        } catch (error) {
          console.error('🚨 [PULSEHUNTER] Failed to initialize scanner:', error);
          this.logger.error('[PulseHunter] Scanner initialization failed', error as Error);
          // Don't crash - PulseHunter is optional
        }
      } else {
        console.log('ℹ️  [PULSEHUNTER] Disabled (set PULSEHUNTER_ENABLE=1 to enable)');
      }

      // Initialize Trading System
      await this.initializeTradingSystem();

      // Initialize Signal Engine
      await this.initializeSignalEngine();

      // Initialize SoldierMonitor (live candle monitoring for deployed soldiers)
      try {
        const configDir = path.join(process.cwd(), 'config');
        console.log('');
        console.log('═══════════════════════════════════════════════════════════════════════');
        console.log(`🎖️ [SERVER] Initializing SoldierMonitor with configDir: ${configDir}`);
        console.log('═══════════════════════════════════════════════════════════════════════');
        
        this.soldierMonitor = new SoldierMonitor(this.candleCache, configDir);
        
        // Listen for signals from soldier monitor
        this.soldierMonitor.on('signal', (signal) => {
          console.log(`📡 [SIGNAL] ${signal.type.toUpperCase()} ${signal.direction} on ${signal.symbol} @ ${signal.price}`);
          this.logger.info(`[SoldierMonitor Signal] ${signal.type.toUpperCase()} ${signal.direction} on ${signal.symbol} @ ${signal.price}`);
          // Broadcast to connected clients
          this.io.emit('soldier-signal', signal);
        });
        
        // Listen for signal log updates for real-time UI
        this.soldierMonitor.on('signalLogUpdate', (data: { soldierId: string; newEntry: any }) => {
          console.log(`📋 [SIGNAL LOG] New entry for ${data.soldierId.slice(-8)} | Action: ${data.newEntry.action}`);
          // Broadcast to connected clients for real-time UI updates
          this.io.emit('soldierSignalLogUpdate', data);
        });
        
        // Listen for soldier state updates (e.g., after gap-fill) for real-time UI refresh
        this.soldierMonitor.on('soldierStateUpdate', (data: { soldierId: string; soldier: any; reason: string; backfilledCount?: number }) => {
          console.log(`🔄 [STATE UPDATE] Soldier ${data.soldierId.slice(-8)} | Reason: ${data.reason} | Backfilled: ${data.backfilledCount || 0}`);
          // Broadcast full soldier state to connected clients for immediate UI refresh
          this.io.emit('soldierStateUpdate', {
            soldierId: data.soldierId,
            soldier: data.soldier,
            reason: data.reason,
            backfilledCount: data.backfilledCount
          });
        });
        
        await this.soldierMonitor.start();
        
        const count = this.soldierMonitor.getSoldierCount();
        console.log(`🎖️ [SERVER] SoldierMonitor started successfully | Soldiers loaded: ${count}`);
        this.logger.info(`🎖️ SoldierMonitor initialized and running | Soldiers: ${count}`);
      } catch (err) {
        this.logger.error('Failed to initialize SoldierMonitor', err as Error);
        console.error('🚨 SoldierMonitor initialization FAILED:', err);
        // Don't exit - soldier monitoring is not critical for basic operation
      }

      // Setup scheduled tasks
      this.setupScheduledTasks();

      // Start server
      this.server.listen(this.port, () => {
        this.logger.info(`🚀 MACO Moment Production Server running on port ${this.port}`);
        this.logger.info(`📊 Dashboard: http://localhost:5173`);
        this.logger.info(`🔌 WebSocket: ws://localhost:${this.port}`);
      });

      // DISABLED: Auto-optimization disabled - using manual sniper mode only
      // setTimeout(() => {
      //   this.logger.info('Running initial optimization...');
      //   this.runOptimization().catch(err => {
      //     this.logger.error('Initial optimization failed', err as Error);
      //   });
      // }, 5000);
      this.logger.info('📋 Manual sniper mode: No auto-optimization on startup');

    } catch (error) {
      this.logger.error('Failed to initialize server', error as Error);
      throw error;
    }
  }

  private async loadConfigurations(): Promise<void> {
    const projectRoot = path.resolve(__dirname, '..');
    
    // Load accounts - try new filename first, then legacy
    const newAccountPath = path.join(projectRoot, 'config', 'accountConfig.json');
    const legacyAccountPath = path.join(projectRoot, 'config', 'accountConfig.json.json');
    
    let accountPath = newAccountPath;
    if (!(await fs.pathExists(accountPath))) {
      accountPath = legacyAccountPath;
    }
    
    if (await fs.pathExists(accountPath)) {
      try {
        const accountData = await fs.readJson(accountPath);
        
        // Handle both formats: direct array [...] or object with accounts property {accounts: [...]}
        let accountsList: any[] = [];
        if (Array.isArray(accountData)) {
          accountsList = accountData;
        } else if (accountData && Array.isArray(accountData.accounts)) {
          accountsList = accountData.accounts;
        }
        
        accountsList.forEach(acc => {
          // Handle both lowercase (id, exchange) and capitalized (AccountID, Exchange) property names
          const accountId = acc.id || acc.AccountID || acc.accountId || `${(acc.exchange || acc.Exchange || 'unknown')}-${Date.now()}`;
          const exchange = acc.exchange || acc.Exchange || 'unknown';
          const apiKey = acc.apiKey || acc.APIKey || '';
          const apiSecret = acc.apiSecret || acc.APISecret || '';
          const displayName = acc.displayName || acc.name || acc.Name || acc.label || acc.Label || accountId;
          
          const account: AccountConfig = {
            id: accountId,
            exchange: exchange,
            apiKey: apiKey,
            apiSecret: apiSecret,
            subAccount: acc.subAccount || acc.SubAccount,
            riskProfile: acc.riskProfile || acc.RiskProfileLink || 'default',
            active: acc.active !== false,
            displayName: displayName
          };
          
          // Only add if we have minimum required fields
          if (account.apiKey && account.apiSecret) {
            this.accounts.set(account.id, account);
            this.logger.info(`Loaded account: ${account.displayName} (${account.id}) on ${account.exchange}`);
          } else {
            this.logger.warn(`Skipping account ${accountId}: missing apiKey or apiSecret`);
          }
        });
        
        this.logger.info(`Loaded ${this.accounts.size} accounts from ${accountPath}`);
      } catch (error) {
        this.logger.error('Failed to load accounts', error as Error);
      }
    } else {
      this.logger.warn(`No account config found at ${accountPath}. Create config/accountConfig.json to add accounts.`);
    }

    // Load templates
    const templatePath = path.join(projectRoot, 'config', 'soldierTemplates.json');
    if (await fs.pathExists(templatePath)) {
      try {
        const templates = await fs.readJson(templatePath);
        if (Array.isArray(templates)) {
          templates.forEach(template => {
            this.soldierTemplates.set(template.id, template);
          });
        }
        this.logger.info(`Loaded ${this.soldierTemplates.size} templates`);
      } catch (error) {
        this.logger.error('Failed to load templates', error as Error);
      }
    }

    // Load strategy config
    const strategyPath = path.join(projectRoot, 'config', 'strategyConfig.json.json');
    if (await fs.pathExists(strategyPath)) {
      await this.config.loadStrategyConfig(strategyPath);
      this.logger.info('Loaded strategy configuration');
    }

    // Load soldiers from disk
    await this.loadSoldiersFromFile();
  }

  private async saveAccountsToFile(): Promise<void> {
    const projectRoot = path.resolve(__dirname, '..');
    const configDir = path.join(projectRoot, 'config');
    const accountPath = path.join(configDir, 'accountConfig.json');
    const legacyPath = path.join(configDir, 'accountConfig.json.json');
    
    try {
      // Ensure config directory exists
      await fs.ensureDir(configDir);
      
      const accounts = Array.from(this.accounts.values());
      
      // Write to the correct filename
      await fs.writeJson(accountPath, accounts, { spaces: 2 });
      
      // Also update legacy file for backward compatibility
      await fs.writeJson(legacyPath, accounts, { spaces: 2 }).catch(() => {});
      
      this.logger.info(`Saved ${accounts.length} accounts to config file`);
    } catch (error) {
      this.logger.error('Failed to save accounts to file', error as Error);
      throw new Error(`Failed to save accounts: ${(error as Error).message}`);
    }
  }

  private async saveTemplatesToFile(): Promise<void> {
    const projectRoot = path.resolve(__dirname, '..');
    const templatePath = path.join(projectRoot, 'config', 'soldierTemplates.json');
    
    const templates = Array.from(this.soldierTemplates.values());
    await fs.writeJson(templatePath, templates, { spaces: 2 });
    this.logger.info('Saved templates to config file');
  }

  private async saveSoldiersToFile(accountId: string): Promise<void> {
    const projectRoot = path.resolve(__dirname, '..');
    const configDir = path.join(projectRoot, 'config');
    const filePath = path.join(configDir, `${accountId}_soldiers.json`);
    
    await fs.ensureDir(configDir);
    
    const accountSoldiers = Array.from(this.soldiers.values())
      .filter(s => s.accountId === accountId);
    
    await fs.writeJson(filePath, accountSoldiers, { spaces: 2 });
    this.logger.info(`Saved ${accountSoldiers.length} soldiers for ${accountId}`);
  }

  private async loadSoldiersFromFile(): Promise<void> {
    const projectRoot = path.resolve(__dirname, '..');
    const configDir = path.join(projectRoot, 'config');
    
    if (!await fs.pathExists(configDir)) return;
    
    const files = await fs.readdir(configDir);
    const soldierFiles = files.filter(f => f.endsWith('_soldiers.json'));
    
    for (const file of soldierFiles) {
      try {
        const filePath = path.join(configDir, file);
        const soldiers: SoldierState[] = await fs.readJson(filePath);
        
        for (const soldier of soldiers) {
          // Skip Confluence soldiers - they are managed separately via /api/soldiers/confluence
          // and should not appear in the main SoldierOps page (MACO Moments)
          if ((soldier as any).strategyType === 'confluence') {
            this.logger.info(`[Load] Skipping Confluence soldier ${soldier.id} from file load (managed via DB)`);
            continue;
          }
          
          // Restore soldier state but set to ready if was active
          if (soldier.status === 'active' || soldier.status === 'idle') {
            soldier.status = 'ready';
          }
          this.soldiers.set(soldier.id, soldier);
        }
        
        this.logger.info(`Loaded ${soldiers.length} soldiers from ${file}`);
      } catch (error) {
        this.logger.error(`Failed to load soldiers from ${file}`, error as Error);
      }
    }
  }

  private async initializeAccountManager(account: AccountConfig): Promise<void> {
    try {
      // Get market type from strategy config
      const strategyConfig = await this.config.loadStrategyConfig();
      const marketType = strategyConfig?.marketType || 'spot';
      
      const exchangeConfig: ExchangeConfig = {
        exchange: account.exchange as any,
        apiKey: account.apiKey,
        apiSecret: account.apiSecret,
        testnet: false,
        enableWebSocket: false, // Manual sniper mode: REST API only
        options: {
          defaultType: marketType === 'futures' ? 'future' : 'spot',
          adjustForTimeDifference: true,
          recvWindow: 60000
        }
      };

      const manager = new ExchangeManager(
        exchangeConfig,
        this.rateLimiter,
        this.candleCache
      );
      
      await manager.initialize();
      this.accountManagers.set(account.id, manager);
      this.logger.info(`Exchange manager initialized for account: ${account.id}`);
    } catch (error) {
      this.logger.error(`Failed to initialize account ${account.id}`, error as Error);
      // Re-throw the error so caller knows initialization failed
      throw new Error(`Exchange initialization failed: ${(error as Error).message}`);
    }
  }

  private async initializeExchanges(): Promise<void> {
    const systemConfig = this.config.getConfig();
    
    for (const [name, exchangeConfig] of systemConfig.exchanges) {
      try {
        const manager = new ExchangeManager(
          { ...exchangeConfig, enableWebSocket: false }, // Manual sniper mode: REST only
          this.rateLimiter,
          this.candleCache
        );
        
        await manager.initialize();
        this.exchangeManagers.set(name, manager);
        this.logger.info(`Exchange manager initialized for ${name}`);
      } catch (error) {
        this.logger.error(`Failed to initialize exchange ${name}`, error as Error);
      }
    }
  }

  private async initializeTradingSystem(): Promise<void> {
    if (!this.tradingSystem) {
      this.logger.warn('TradingSystem not initialized yet');
      return;
    }
    
    const strategyConfig = await this.config.loadStrategyConfig();
    const leverage = strategyConfig?.leverage || 10;

    // Note: TradingSystem config is passed via constructor, not configure()
    // Trading system configuration is handled during construction
    
    await this.tradingSystem.initialize();
    this.logger.info('Trading system initialized');
    
    // Setup event handlers
    this.tradingSystem.on('signal', (signal: any) => {
      this.handleTradingSignal(signal);
    });

    this.tradingSystem.on('trade', (trade: any) => {
      this.handleTradeUpdate(trade);
    });
    
    // Store champions reference for signal processing
    this.tradingSystem.on('championsUpdated', (champions: Map<string, any>) => {
      this.champions = champions;
      this.logger.info(`Champions updated for ${champions.size} symbols`);
    });
  }

  private parseTopNScan(config: any): number {
    const topN = config?.topNScan || config?.scanner?.topN || 5;
    const parsed = parseInt(String(topN), 10);
    
    if (isNaN(parsed) || parsed < 1) {
      this.logger.warn(`Invalid topNScan value: ${topN}, using default 5`);
      return 5;
    }
    
    return parsed;
  }

  private _parseTimeframes(config: any): Timeframe[] {
    const timeframes = config?.timeframes || ['3m', '5m', '15m'];
    
    // Validate timeframes
    const validTimeframes: Timeframe[] = [];
    const allowed: Timeframe[] = ['3m', '5m', '15m', '1h', '4h', '1d'];
    
    for (const tf of timeframes) {
      if (allowed.includes(tf as Timeframe)) {
        validTimeframes.push(tf as Timeframe);
      }
    }
    
    return validTimeframes.length > 0 ? validTimeframes : ['3m', '5m', '15m'] as Timeframe[];
  }

  private _parseBacktestPeriod(period: string): number {
    const match = period.match(/^(\d+)([DHM])$/i);
    if (!match) return 24 * 60 * 60 * 1000; // Default 1 day
    
    const value = parseInt(match[1], 10);
    const unit = match[2].toUpperCase();
    
    switch(unit) {
      case 'M': return value * 60 * 1000;
      case 'H': return value * 60 * 60 * 1000;
      case 'D': return value * 24 * 60 * 60 * 1000;
      default: return 24 * 60 * 60 * 1000;
    }
  }

  // Track previous DB size for growth monitoring
  private previousDbSizeBytes: number = 0;

  /**
   * Load data retention configuration from config file
   */
  private loadRetentionConfig(): any {
    try {
      const configPath = path.join(process.cwd(), 'config', 'dataRetentionConfig.json');
      if (fs.existsSync(configPath)) {
        return fs.readJsonSync(configPath);
      }
    } catch (error) {
      this.logger.warn('Could not load dataRetentionConfig.json, using defaults');
    }
    return null;
  }

  private setupScheduledTasks(): void {
    // DISABLED: Auto-optimization disabled - using manual sniper mode only
    // cron.schedule('0 * * * *', async () => {
    //   this.logger.info('Running scheduled optimization...');
    //   try {
    //     await this.runOptimization();
    //   } catch (error) {
    //     this.logger.error('Scheduled optimization failed', error as Error);
    //   }
    // });
    this.logger.info('📋 Hourly auto-optimization DISABLED (manual sniper mode)');

    // ==================== PULSEHUNTER: STALE CLAIM CLEANUP ====================
    if (process.env.PULSEHUNTER_ENABLE === '1') {
      // Run every 5 minutes to clean up stale claims
      setInterval(async () => {
        try {
          const { watchlistService } = await import('./trading/WatchlistService');
          const maxAgeMs = parseInt(process.env.PULSEHUNTER_CLAIM_MAX_AGE_MS || '3600000', 10); // Default 1 hour
          const cleanedCount = watchlistService.cleanupStaleClaims(maxAgeMs);
          
          if (cleanedCount > 0) {
            this.logger.info(`🧹 [PulseHunter] Cleaned up ${cleanedCount} stale claim(s)`);
          }
        } catch (error) {
          this.logger.error('[PulseHunter] Stale claim cleanup failed', error as Error);
        }
      }, 300000); // 5 minutes
      
      this.logger.info('🧹 [PulseHunter] Stale claim cleanup scheduled (every 5 min)');
    }

    // Load retention config
    const retentionConfig = this.loadRetentionConfig();

    // ==================== 2 AM: BACKTEST CLEANUP ====================
    cron.schedule('0 2 * * *', async () => {
      this.logger.info('\n🧹 [2 AM] Running scheduled BACKTEST cleanup...');
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        const result = dataManager.cleanupOldBacktests();
        this.logger.info(`✅ Backtest cleanup complete: ${result.deleted} sessions deleted, ${result.skipped} protected`);
        
        if (result.errors.length > 0) {
          this.logger.warn('Backtest cleanup errors:', result.errors);
        }
      } catch (error) {
        this.logger.error('Backtest cleanup failed', error as Error);
      }
    });

    // ==================== 3 AM: CACHE CLEANUP ====================
    cron.schedule('0 3 * * *', async () => {
      this.logger.info('\n🗂️ [3 AM] Running scheduled CACHE cleanup...');
      try {
        await this.smartCacheCleanup();
        this.logger.info('✅ Cache cleanup complete');
      } catch (error) {
        this.logger.error('Cache cleanup failed', error as Error);
      }
    });

    // ==================== 4 AM: CANDLE PRUNING (TIMEFRAME-BASED) ====================
    cron.schedule('0 4 * * *', async () => {
      this.logger.info('\n📊 [4 AM] Running scheduled CANDLE PRUNING (timeframe-based)...');
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        // Load retention periods from config or use defaults
        const candleRetention = retentionConfig?.candleRetention?.byTimeframe || {
          '1m': 14, '3m': 14, '5m': 14, '15m': 14, '30m': 14,
          '1h': 30, '4h': 30, '1d': 30, '1w': 180
        };
        const safetyMinDays = retentionConfig?.candleRetention?.safetyMinDaysForActiveSoldiers || 30;
        
        const result = dataManager.pruneByTimeframe(candleRetention, safetyMinDays);
        this.logger.info(`✅ Candle pruning complete: ${result.details?.totalCandlesPruned || 0} candles removed`);
        
        // Log per-timeframe breakdown
        if (result.details?.byTimeframe) {
          for (const [tf, data] of Object.entries(result.details.byTimeframe as Record<string, any>)) {
            if (data.deleted > 0) {
              this.logger.info(`   - ${tf}: ${data.deleted} candles pruned (cutoff: ${data.cutoffDate})`);
            }
          }
        }
      } catch (error) {
        this.logger.error('Candle pruning failed', error as Error);
      }
    });

    // ==================== 4 AM SUNDAY: WEEKLY VACUUM ====================
    cron.schedule('0 4 * * 0', async () => {
      this.logger.info('\n🗑️ [Sunday 4 AM] Running weekly SQLite VACUUM...');
      try {
        const sizeBefore = db.getDatabaseSize();
        db.vacuum();
        const sizeAfter = db.getDatabaseSize();
        const savedMB = ((sizeBefore - sizeAfter) / (1024 * 1024)).toFixed(2);
        this.logger.info(`✅ VACUUM complete: ${savedMB} MB reclaimed (${(sizeBefore / 1024 / 1024).toFixed(2)}MB -> ${(sizeAfter / 1024 / 1024).toFixed(2)}MB)`);
      } catch (error) {
        this.logger.error('VACUUM failed', error as Error);
      }
    });

    // ==================== 5 AM: PAPER TRADE CLEANUP ====================
    cron.schedule('0 5 * * *', async () => {
      this.logger.info('\n📝 [5 AM] Running daily PAPER TRADE cleanup...');
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        // Load retention from config or default to 30 days
        const paperRetentionDays = retentionConfig?.tradeLogRetention?.paperTrading?.deleteOlderThanDays || 30;
        const keepHistoryForActive = retentionConfig?.tradeLogRetention?.paperTrading?.keepHistoryForActiveSoldiers !== false;
        
        const result = dataManager.cleanupPaperTrades(paperRetentionDays, keepHistoryForActive);
        
        if (result.deleted > 0) {
          this.logger.info(`✅ Paper trade cleanup: ${result.details?.tradesDeleted || 0} trades deleted (${result.details?.activeSoldiersProtected || 0} active soldiers protected)`);
        } else {
          this.logger.info('✅ No old paper trades to clean up');
        }
      } catch (error) {
        this.logger.error('Paper trade cleanup failed', error as Error);
      }
    });

    // ==================== 6 AM: DATABASE GROWTH MONITORING ====================
    cron.schedule('0 6 * * *', async () => {
      this.logger.info('\n📈 [6 AM] Running daily DATABASE GROWTH monitoring...');
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        const { getBacktestResultsDB } = await import('./database/BacktestResultsDB');
        
        await db.initialize();
        const backtestDb = getBacktestResultsDB(db.getDatabase());
        const dataManager = new DataManagementService(db.getDatabase(), db, backtestDb);
        
        const alertThreshold = retentionConfig?.dbGrowthMonitoring?.alertThresholdPercent || 20;
        const monitoring = dataManager.monitorDatabaseGrowth(this.previousDbSizeBytes, alertThreshold);
        
        // Update previous size for next check
        this.previousDbSizeBytes = monitoring.currentSizeBytes;
        
        // Log summary
        this.logger.info(`✅ DB Size: ${monitoring.currentSizeMB}MB`);
        if (monitoring.growthPercent !== null) {
          this.logger.info(`   Growth: ${monitoring.growthPercent.toFixed(1)}% since yesterday`);
        }
        
        // Log table breakdown
        this.logger.info('   Table breakdown:');
        for (const [table, { rowCount }] of Object.entries(monitoring.tableSizes)) {
          this.logger.info(`     - ${table}: ${rowCount.toLocaleString()} rows`);
        }
        
        // Check for alert
        if (monitoring.alert) {
          this.logger.warn(`\n${'!'.repeat(60)}`);
          this.logger.warn(monitoring.alertMessage);
          this.logger.warn(`${'!'.repeat(60)}\n`);
        }
        
        // Write to log file if configured
        const logFilePath = retentionConfig?.dbGrowthMonitoring?.logFilePath;
        if (logFilePath) {
          try {
            const logDir = path.dirname(logFilePath);
            fs.ensureDirSync(logDir);
            const logEntry = JSON.stringify({
              ...monitoring,
              tableSizes: Object.fromEntries(
                Object.entries(monitoring.tableSizes).map(([k, v]) => [k, v.rowCount])
              )
            }) + '\n';
            fs.appendFileSync(logFilePath, logEntry);
            this.logger.info(`   Log written to: ${logFilePath}`);
          } catch (logErr) {
            this.logger.warn('Could not write to DB growth log file:', logErr);
          }
        }
      } catch (error) {
        this.logger.error('Database growth monitoring failed', error as Error);
      }
    });

    // Update live prices every minute
    cron.schedule('* * * * *', async () => {
      await this.updateLivePrices();
    });

    this.logger.info('\n📅 Scheduled maintenance tasks configured:');
    this.logger.info('   - 2 AM daily: Backtest cleanup (24h old, top10 protected 7d)');
    this.logger.info('   - 3 AM daily: Cache cleanup');
    this.logger.info('   - 4 AM daily: Candle pruning (3m/15m: 14d, 1h/4h/1d: 30d, 1w: 180d)');
    this.logger.info('   - 4 AM Sunday: Database VACUUM');
    this.logger.info('   - 5 AM daily: Paper trade cleanup (30d, active soldiers protected)');
    this.logger.info('   - 6 AM daily: Database growth monitoring (alert >20% growth)');
    this.logger.info('   - Every minute: Live price updates\n');
  }

  private async runOptimization(): Promise<void> {
    try {
      this.lastOptimization = Date.now();
      
      // Get strategy config
      const strategyConfig = await this.config.loadStrategyConfig();
      const topN = this.parseTopNScan(strategyConfig);
      const marketType = strategyConfig?.marketType || 'futures';
      
      this.logger.info(`[Optimization] Starting with marketType: ${marketType}, topN: ${topN}`);

      // Get top gainers with CORRECT 24h calculation
      this.logger.info(`Scanning for top ${topN} gainers...`);
      const topGainers = await this.findTopGainers(topN);
      this.topGainers = topGainers;
      
      // Log top gainers with their percentage changes
      const gainersDisplay = topGainers
        .slice(0, 5)
        .map(g => `${g.symbol} (+${g.changePercent24h.toFixed(2)}%)`)
        .join(', ');
      
      this.logger.info(`[info] Top ${Math.min(5, topGainers.length)} gainers: [${gainersDisplay}]`);

      // Run backtesting to find champions for each symbol
      if (this.tradingSystem) {
        // Let TradingSystem handle backtesting and champion storage
        // Champions will be available via this.tradingSystem.getChampions()
        this.logger.info('Running backtest optimization for champions...');
        // TradingSystem will emit 'optimizationComplete' when done
      }

      // Do NOT auto-deploy soldiers - user must explicitly deploy them
      // Store top gainers for manual deployment
      this.logger.info('Optimization complete. Top gainers ready for manual soldier deployment.');

      // Update metrics
      this.updateMetrics();

      // Broadcast updates
      this.broadcastState();

    } catch (error) {
      this.logger.error('Optimization failed', error as Error);
    }
  }

  private async findTopGainers(topN: number): Promise<TopGainer[]> {
    // Initialize scanner if not already done
    if (!this.scanner) {
      const exchangeConfigs = new Map<string, ExchangeConfig>();
      
      // Add all configured exchange managers
      for (const [accountId] of this.accountManagers) {
        const account = this.accounts.get(accountId);
        if (account && account.active) {
          // Get market type from strategy config
          const strategyConfig = await this.config.loadStrategyConfig();
          const marketType = strategyConfig?.marketType || 'futures';
          
          exchangeConfigs.set(account.exchange, {
            exchange: account.exchange as any,
            apiKey: account.apiKey,
            apiSecret: account.apiSecret,
            testnet: false,
            options: {
              defaultType: marketType === 'futures' ? 'future' : 'spot',
              adjustForTimeDifference: true,
              recvWindow: 60000
            }
          });
          
          this.logger.info(`[Scanner] Initialized with marketType: ${marketType}`);
          break; // Use first active account for scanning
        }
      }
      
      // Fallback to default exchange configs if no accounts
      if (exchangeConfigs.size === 0) {
        this.config.getConfig().exchanges.forEach((config, name) => {
          exchangeConfigs.set(name, config);
        });
      }
      
      this.logger.info('Initializing scanner...');
      this.scanner = new MomentumScannerV2(
        exchangeConfigs,
        this.candleCache,
        this.rateLimiter
      );
      await this.scanner.initialize();
      this.logger.info('Scanner initialized');
    }
    
    try {
      // Get market type from strategy config
      const strategyConfig = await this.config.loadStrategyConfig();
      const marketType = strategyConfig?.marketType || 'futures';
      
      // Use the efficient scanner with proper market type
      const result = await this.scanner.scan({
        topN: topN,
        minVolume24h: 1_000_000, // $1M minimum volume
        excludeStablecoins: true,
        exchanges: ['binance'],
        marketType: marketType // Pass market type to scanner
      });
      
      this.logger.info(`[Scanner] Found ${result.topGainers.length} ${marketType} symbols`);
      
      return result.topGainers;
    } catch (error) {
      this.logger.error('Failed to find top gainers', error as Error);
      return [];
    }
  }

  private async subscribeToSymbol(symbol: string, timeframe: Timeframe): Promise<void> {
    const manager = this.exchangeManagers.get('binance');
    if (!manager) return;

    const subscriptionKey = `${symbol}_${timeframe}`;
    if (this.wsSubscriptions.has(subscriptionKey)) {
      return; // Already subscribed
    }

    try {
      // Subscribe to kline stream
      const streamName = `${symbol.replace('/', '').toLowerCase()}@kline_${timeframe}`;
      manager.subscribeToWebSocketChannel('kline', streamName);
      
      this.wsSubscriptions.set(subscriptionKey, true);
      this.activeSymbols.add(symbol);
      
      this.logger.info(`Subscribed to WebSocket for ${symbol} ${timeframe}`);
    } catch (error) {
      this.logger.error(`Failed to subscribe to ${symbol}`, error as Error);
    }
  }

  private async initializeSignalEngine(): Promise<void> {
    const strategyConfig = await this.config.loadStrategyConfig();
    
    const engineConfig: SignalEngineConfig = {
      topN: this.parseTopNScan(strategyConfig),
      timeframes: strategyConfig?.timeframes || ['5m'],
      periods: {
        fast: strategyConfig?.periods?.fast || [5, 10, 20],
        slow: strategyConfig?.periods?.slow || [20, 50, 100]
      },
      maTypes: strategyConfig?.maTypes || ['EMA', 'SMA'],
      riskControls: {
        slMultiplier: strategyConfig?.riskControls?.slMultiplier || 2.0,
        tpMultiplier: strategyConfig?.riskControls?.tpMultiplier || 3.0,
        exitMode: strategyConfig?.riskControls?.exitMode || 'OCO_Only',
        useADX: strategyConfig?.riskControls?.useADX || false,
        adxThreshold: strategyConfig?.riskControls?.adxThreshold || 25
      },
      marketType: strategyConfig?.marketType || 'futures',
      leverage: strategyConfig?.leverage || 10,
      backtestPeriod: strategyConfig?.backtestPeriod || '7D',
      minVolume24h: 1_000_000
    };
    
    // Create signal engine
    this.signalEngine = new SignalEngine(
      engineConfig,
      this.exchangeManagers.get('binance')!,
      this.candleCache,
      this.rateLimiter
    );
    
    // Listen for signals
    this.signalEngine.on('signal', (signal: TradeSignal) => {
      this.handleTradingSignal(signal);
    });
    
    // Listen for status updates
    this.signalEngine.on('optimizationComplete', (data) => {
      this.broadcastSignalEngineUpdate('optimizationComplete', data);
    });
    
    this.signalEngine.on('signalEmitted', (data) => {
      this.broadcastSignalEngineUpdate('signal', data.signal);
    });
    
    // DISABLED: Auto-scanning is disabled - using manual sniper mode only
    // User will manually select coin, fetch candles, and run backtest
    // await this.signalEngine.start();
    this.logger.info('Signal Engine initialized (auto-scanning DISABLED - manual sniper mode only)');
  }
  
  private async handleTradingSignal(signal: TradeSignal): Promise<void> {
    // FIFO-based signal assignment with exclusivity
    const signalCoin = (signal as any).symbol || signal.coin;
    
    // Step 1: Check exclusivity - is any soldier already active on this symbol?
    const activeSoldierOnSymbol = Array.from(this.soldiers.values()).find(s => 
      s.symbol === signalCoin && s.status === 'active'
    );
    
    if (activeSoldierOnSymbol) {
      this.logger.debug(`Signal for ${signalCoin} rejected - soldier ${activeSoldierOnSymbol.id} already active`);
      return;  // Exclusivity: only 1 soldier per coin
    }
    
    // Step 2: Check cooldown (unless it's a reversal signal)
    const lastTradeTime = this.lastSignalTime.get(signalCoin) || 0;
    const timeSinceLastTrade = Date.now() - lastTradeTime;
    const COOLDOWN_MS = 4 * 60 * 60 * 1000;  // 4 hours
    
    if (!(signal as any).isReversal && timeSinceLastTrade < COOLDOWN_MS) {
      this.logger.debug(`Signal for ${signalCoin} rejected - cooldown active (${Math.round(timeSinceLastTrade / 60000)}min since last trade)`);
      return;
    }
    
    // Step 3: Find idle soldiers, sorted by FIFO (oldest idle first)
    const idleSoldiers = Array.from(this.soldiers.values())
      .filter(s => s.status === 'idle')
      .sort((a, b) => {
        // Sort by idleSince (oldest first) or deployedAt if idleSince not set
        const aTime = a.idleSince?.getTime() || a.deployedAt?.getTime() || 0;
        const bTime = b.idleSince?.getTime() || b.deployedAt?.getTime() || 0;
        return aTime - bTime;  // Ascending order (oldest first)
      });
    
    if (idleSoldiers.length === 0) {
      this.logger.debug(`Signal for ${signalCoin} rejected - no idle soldiers available`);
      return;
    }
    
    // Step 4: Assign the oldest idle soldier to this signal
    const soldier = idleSoldiers[0];
    
    // Check if soldier already on this symbol (for reversals) or needs reassignment
    const needsReassignment = soldier.symbol !== signalCoin;
    
    if (needsReassignment) {
      // Unsubscribe from old symbol if any
      if (soldier.symbol) {
        const oldKey = `${soldier.symbol}_${soldier.timeframe}`;
        this.wsSubscriptions.delete(oldKey);
        this.activeSymbols.delete(soldier.symbol);
      }
      
      // Assign new symbol and load champion
      const signalSymbol = (signal as any).symbol || signal.coin;
      soldier.symbol = signalSymbol;
      soldier.champion = this.champions.get(signalSymbol) || null;
      
      if (soldier.champion) {
        // Update MA settings from champion
        soldier.maType = soldier.champion.maType || 'EMA';
        soldier.fastPeriod = soldier.champion.fast || 20;
        soldier.slowPeriod = soldier.champion.slow || 50;
      }
      
      // Subscribe to new symbol
      await this.subscribeToSymbol((signal as any).symbol || signal.coin, soldier.timeframe);
      
      this.logger.info(`Soldier ${soldier.id} reassigned from ${soldier.symbol || 'none'} to ${(signal as any).symbol || signal.coin}`);
    }
    
    // Step 5: Enter position (signals with direction are entry signals)
    if (signal.direction) {
      soldier.status = 'active';
      soldier.entryTime = new Date();
      soldier.entryPrice = signal.price;
      soldier.currentPrice = signal.price;
      soldier.direction = signal.direction || 'long';
      soldier.idleSince = undefined;  // No longer idle
      
      this.logger.info(`🎯 Soldier ${soldier.id} entered ${soldier.direction} position on ${(signal as any).symbol || signal.coin} at ${signal.price}`);
      const idleStartTime = (soldier.idleSince as Date | undefined)?.getTime() || (soldier.startedAt as Date | undefined)?.getTime() || (soldier.deployedAt ? new Date(soldier.deployedAt).getTime() : Date.now());
      this.logger.info(`  → FIFO: Was idle for ${Math.round((Date.now() - idleStartTime) / 60000)} minutes`);
      
      // Broadcast update
      await this.saveSoldiersToFile(soldier.accountId);
      this.broadcastSoldierUpdate(soldier);
    }
  }

  private handleTradeUpdate(trade: any): void {
    const soldier = Array.from(this.soldiers.values()).find(s => 
      s.symbol === trade.symbol && s.status === 'active'
    );

    if (soldier) {
      if (trade.type === 'exit') {
        const pnl = (trade.price - (soldier.entryPrice || 0)) * (soldier.direction === 'short' ? -1 : 1);
        soldier.pnl += pnl;
        soldier.pnlPercent = (pnl / soldier.capitalU) * 100;
        soldier.status = 'idle';
        soldier.currentPrice = trade.price;
        soldier.idleSince = new Date();  // Track when became idle for FIFO
        
        // Record exit time for cooldown tracking
        if (soldier.symbol) {
          this.lastSignalTime.set(soldier.symbol, Date.now());
        }
        
        // Keep symbol assigned for potential reversal signals
        // soldier.symbol remains unchanged
        
        this.logger.info(`🏁 Soldier ${soldier.id} exited ${soldier.symbol} at ${trade.price}, PnL: ${pnl.toFixed(2)} (${soldier.pnlPercent?.toFixed(2)}%)`);
        this.logger.info(`  → Soldier is now idle and available for next signal`);
        
      } else if (trade.type === 'update') {
        soldier.currentPrice = trade.price;
        const unrealizedPnl = (trade.price - (soldier.entryPrice || 0)) * (soldier.direction === 'short' ? -1 : 1);
        soldier.pnlPercent = (unrealizedPnl / soldier.capitalU) * 100;
      }

      this.saveSoldiersToFile(soldier.accountId).catch(err => 
        this.logger.error('Failed to save soldier state', err)
      );
      this.broadcastSoldierUpdate(soldier);
    }
  }

  private async updateLivePrices(): Promise<void> {
    const manager = this.exchangeManagers.get('binance');
    if (!manager) return;

    try {
      const tickers = await manager.fetch24hTickers();
      
      this.soldiers.forEach(soldier => {
        if (!soldier.symbol) return;
        const ticker = tickers[soldier.symbol];
        if (ticker && ticker.last) {
          soldier.currentPrice = ticker.last;
          
          if (soldier.status === 'active' && soldier.entryPrice) {
            const unrealizedPnl = (ticker.last - soldier.entryPrice) * 
              (soldier.direction === 'short' ? -1 : 1);
            soldier.pnlPercent = (unrealizedPnl / soldier.capitalU) * 100;
          }
        }
      });

      this.updateMetrics();
      this.broadcastState();
    } catch (error) {
      this.logger.error('Failed to update live prices', error as Error);
    }
  }

  private updateMetrics(): void {
    // Calculate aggregate metrics
    const accountMetrics: Map<string, MetricsState> = new Map();

    this.soldiers.forEach(soldier => {
      let metrics = accountMetrics.get(soldier.accountId);
      if (!metrics) {
        metrics = {
          accountId: soldier.accountId,
          totalEquity: 0,
          roi24h: 0,
          winRate: 0,
          ddPercent: 0
        };
        accountMetrics.set(soldier.accountId, metrics);
      }

      metrics.totalEquity += soldier.capitalU + soldier.pnl;
    });

    // Update global metrics
    accountMetrics.forEach((metrics, accountId) => {
      this.metrics.set(accountId, metrics);
    });
  }

  private async smartCacheCleanup(): Promise<void> {
    try {
      const cacheDir = path.join(process.cwd(), 'cache', 'candles');
      const files = await fs.readdir(cacheDir);
      
      let totalSize = 0;
      let deletedCount = 0;
      const maxSizeGB = 10; // Max 10GB cache
      
      // Get all file stats
      const fileStats: Array<{name: string, size: number, mtime: number}> = [];
      for (const file of files) {
        const filePath = path.join(cacheDir, file);
        const stat = await fs.stat(filePath);
        fileStats.push({
          name: file,
          size: stat.size,
          mtime: stat.mtimeMs
        });
        totalSize += stat.size;
      }

      // Sort by modification time (oldest first)
      fileStats.sort((a, b) => a.mtime - b.mtime);

      // Delete old files if over size limit
      const maxSizeBytes = maxSizeGB * 1024 * 1024 * 1024;
      if (totalSize > maxSizeBytes) {
        for (const file of fileStats) {
          if (totalSize <= maxSizeBytes * 0.8) break; // Keep 80% of max
          
          // Check if file is for active symbol
          const isActive = Array.from(this.activeSymbols).some((symbol: string) => 
            file.name.includes(symbol.replace('/', '_'))
          );
          
          const isTopGainer = this.topGainers.some(gainer => 
            file.name.includes(gainer.symbol.replace('/', '_'))
          );
          
          if (!isActive && !isTopGainer) {
            await fs.remove(path.join(cacheDir, file.name));
            totalSize -= file.size;
            deletedCount++;
          }
        }
      }

      // Delete files for coins not in Top N and with no active trades
      for (const file of fileStats) {
        // Parse symbol from filename if possible
        const isTopN = this.topGainers.some(gainer => 
          file.name.includes(gainer.symbol.replace('/', '_'))
        );
        
        const hasActiveTrade = Array.from(this.soldiers.values()).some(soldier => 
          soldier.symbol && file.name.includes(soldier.symbol.replace('/', '_')) && soldier.status === 'active'
        );
        
        if (!isTopN && !hasActiveTrade) {
          await fs.remove(path.join(cacheDir, file.name));
          deletedCount++;
        }
      }

      this.logger.info(`Cache cleanup complete: deleted ${deletedCount} files, size: ${(totalSize / 1024 / 1024 / 1024).toFixed(2)}GB`);
    } catch (error) {
      this.logger.error('Smart cache cleanup failed', error as Error);
    }
  }

  private broadcastSignalEngineUpdate(type: string, data: any): void {
    this.io.emit('signal-engine-update', { type, data });
  }
  
  private broadcastState(): void {
    // Update signal engine with active soldiers
    if (this.signalEngine) {
      const soldiers = Array.from(this.soldiers.values());
      this.signalEngine.updateActiveSoldiers(soldiers);
    }
    
    const soldiersByAccount: Record<string, any[]> = {};
    this.soldiers.forEach(soldier => {
      if (!soldiersByAccount[soldier.accountId]) {
        soldiersByAccount[soldier.accountId] = [];
      }
      // Map backend fields to frontend-expected names
      const s = soldier as any;
      soldiersByAccount[soldier.accountId].push({
        ...soldier,
        capitalU: s.capital || s.capitalU || 0,
        pnl: (s.equity ?? s.capital ?? 0) - (s.initialCapital ?? s.capital ?? 0),
        initialCapitalU: s.initialCapital ?? s.capital ?? 0
      });
    });

    const metricsObj: Record<string, MetricsState> = {};
    this.metrics.forEach((metric, accountId) => {
      metricsObj[accountId] = metric;
    });

    this.io.emit('state-update', {
      soldiers: soldiersByAccount,
      metrics: metricsObj
    });
  }

  private broadcastSoldierUpdate(soldier: SoldierState): void {
    // Map backend fields to frontend-expected names
    const s = soldier as any;
    this.io.emit('soldier-update', {
      ...soldier,
      capitalU: s.capital || s.capitalU || 0,
      pnl: (s.equity ?? s.capital ?? 0) - (s.initialCapital ?? s.capital ?? 0),
      initialCapitalU: s.initialCapital ?? s.capital ?? 0
    });
  }

  public async shutdown(): Promise<void> {
    this.logger.info('Shutting down MACO Moment Production Server...');

    // Stop PulseHunter scanner
    if (this.pulseHunterScanner) {
      this.pulseHunterScanner.stop();
      this.logger.info('PulseHunter scanner stopped');
    }

    // Stop trading system
    if (this.tradingSystem) {
      await this.tradingSystem.stop();
    }

    // Close exchange managers
    for (const [name, manager] of this.exchangeManagers) {
      await manager.close();
      this.logger.info(`Closed exchange manager for ${name}`);
    }

    // Close cache
    await this.candleCache.close();

    // Close server
    this.io.close();
    this.server.close();

    this.logger.info('Server shutdown complete');
  }
}

// Main execution
const server = new MACOMomentProductionServer();

// Initialize server
server.initialize().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, shutting down gracefully...');
  await server.shutdown();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('SIGINT received, shutting down gracefully...');
  await server.shutdown();
  process.exit(0);
});

export { MACOMomentProductionServer };
