import express from 'express';
import http from 'http';
import { Server as SocketIO } from 'socket.io';
import cors from 'cors';
import fs from 'fs-extra';
import path from 'path';
import { ConfigManager } from './config/ConfigManager';
import { RateLimiter } from './RateLimiter';
import { CandleCache } from './CandleCache';
import { ExchangeManager } from './ExchangeManager';
import { Logger } from './utils/Logger';
import { ExchangeConfig } from './types';
import AccountManager from './accounts/AccountManager';
import { MomentumScannerV2 } from './scanner/MomentumScannerV2';
import { ScannerOptions } from './scanner/ScannerTypes';
import { SoldierMonitor, SoldierConfig } from './trading/SoldierMonitor';
import { db } from './database/Database';
import { getBacktestResultsDB, BacktestResult } from './database/BacktestResultsDB';
import { ForensicInspector } from './inspector/ForensicInspector';

class MACOMomentServer {
  private app: express.Application;
  private server: http.Server;
  private io: SocketIO;
  private config: ConfigManager;
  private logger: Logger;
  private exchangeManagers: Map<string, ExchangeManager> = new Map();
  private rateLimiter: RateLimiter;
  private candleCache?: CandleCache;
  private port: number;
  private accounts: AccountManager;
  private scanner?: MomentumScannerV2;
  private soldierMonitor?: SoldierMonitor;
  private pulseHunterScanner?: any;

  constructor() {
    this.app = express();
    this.server = http.createServer(this.app);
    this.io = new SocketIO(this.server, {
      cors: {
        origin: '*',
        methods: ['GET', 'POST']
      }
    });

    // Scanner endpoint - get top gainers
    this.app.post('/api/scanner/top-gainers', async (req, res) => {
      try {
        console.log('✅ /api/scanner/top-gainers HIT', { method: req.method });
        if (!this.scanner) {
          return res.status(503).json({ error: 'Scanner not initialized' });
        }

        const { topN = 5, marketType = 'futures', minVolume24h = 1000000, excludeStablecoins = true } = req.body || {};

        const scanResult = await this.scanner.scan({
          topN,
          minVolume24h,
          excludeStablecoins,
          exchanges: ['binance'],
          cacheResults: false
        } as ScannerOptions);

        const topGainers = (scanResult.topGainers || []).map(g => ({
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

    // Accounts: status (runtime state)
    this.app.get('/api/accounts', (req, res) => {
      const states = this.accounts.getAllStates();
      res.json({ accounts: states });
    });

    // Accounts: config (for UI - returns id, exchange, displayName)
    this.app.get('/api/accounts/config', async (req, res) => {
      try {
        const configPath = path.join(process.cwd(), 'config', 'accountConfig.json');
        if (!await fs.pathExists(configPath)) {
          return res.json({ accounts: [] });
        }
        const raw = await fs.readJson(configPath);
        const accountsInput = Array.isArray(raw) ? raw : (raw.accounts || []);
        
        const accounts = accountsInput.map((a: any) => ({
          id: a.id || a.AccountID || a.accountId,
          exchange: (a.exchange || a.Exchange || 'binance').toLowerCase(),
          displayName: a.displayName || a.name || a.Name || a.id || a.AccountID,
          riskProfile: a.riskProfile || a.RiskProfileLink || 'default',
          active: a.active !== false
        }));
        
        res.json({ accounts });
      } catch (error: any) {
        this.logger.error('Failed to load account config', error);
        res.status(500).json({ error: error.message, accounts: [] });
      }
    });

    // Accounts: simulate trade (for isolation verification)
    this.app.post('/api/accounts/simulate-trade', async (req, res) => {
      const { accountId, deltaU } = req.body || {};
      if (!accountId || typeof deltaU !== 'number') {
        return res.status(400).json({ error: 'accountId and numeric deltaU required' });
      }
      try {
        await this.accounts.simulateTrade(accountId, deltaU);
        const state = this.accounts.getState(accountId);
        res.json({ success: true, state });
      } catch (error: any) {
        this.logger.error('simulate-trade failed', error);
        res.status(500).json({ error: error.message });
      }
    });

    this.config = ConfigManager.getInstance();
    this.logger = Logger.getInstance();
    this.rateLimiter = new RateLimiter();
    this.port = this.config.getPort();
    this.accounts = AccountManager.getInstance();

    this.setupMiddleware();
    this.setupRoutes();
    this.setupWebSocket();
  }

  private setupMiddleware(): void {
    this.app.use(cors());
    this.app.use(express.json({ limit: '50mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '50mb' }));

    // Ensure UTF-8 encoding for all JSON responses
    this.app.use((req, res, next) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      next();
    });

    // Request logging
    this.app.use((req, res, next) => {
      this.logger.info(`${req.method} ${req.path}`, {
        ip: req.ip,
        userAgent: req.get('user-agent')
      });
      next();
    });
  }

  private setupRoutes(): void {
    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        port: this.port,
        uptime: process.uptime(),
        exchanges: Array.from(this.exchangeManagers.keys()),
        cache: this.candleCache ? 'connected' : 'disconnected'
      });
    });

    // Exchange status endpoint
    this.app.get('/api/exchanges', (req, res) => {
      const exchanges = Array.from(this.exchangeManagers.entries()).map(([name, manager]) => ({
        name,
        status: 'connected',
        rateLimiter: this.rateLimiter.getQueueStatus(name)
      }));

      res.json({ exchanges });
    });

    // Fetch OHLCV endpoint
    this.app.post('/api/ohlcv', async (req, res) => {
      const { exchange, symbol, timeframe, since, limit } = req.body;

      if (!exchange || !symbol || !timeframe) {
        return res.status(400).json({
          error: 'Missing required parameters: exchange, symbol, timeframe'
        });
      }

      const manager = this.exchangeManagers.get(exchange);
      if (!manager) {
        return res.status(404).json({
          error: `Exchange ${exchange} not configured`
        });
      }

      try {
        const candles = await manager.fetchOHLCV(symbol, timeframe as any, since, limit);
        res.json({ candles });
      } catch (error: any) {
        this.logger.error('Error fetching OHLCV', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Fetch 24h tickers endpoint
    this.app.get('/api/tickers/:exchange', async (req, res) => {
      const { exchange } = req.params;

      const manager = this.exchangeManagers.get(exchange);
      if (!manager) {
        return res.status(404).json({
          error: `Exchange ${exchange} not configured`
        });
      }

      try {
        const tickers = await manager.fetchAll24hTickers();
        res.json({ tickers });
      } catch (error: any) {
        this.logger.error('Error fetching tickers', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Cache statistics endpoint
    this.app.get('/api/cache/stats', async (req, res) => {
      if (!this.candleCache) {
        return res.status(503).json({ error: 'Cache not initialized' });
      }

      try {
        const stats = await this.candleCache.getStats();
        res.json(stats);
      } catch (error: any) {
        this.logger.error('Error getting cache stats', error);
        res.status(500).json({ error: error.message });
      }
    });

    // ==================== PULSEHUNTER API ENDPOINTS ====================
    // Middleware: Admin token verification for protected endpoints
    const verifyAdminToken = (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const adminToken = process.env.PULSEHUNTER_ADMIN_TOKEN;
      const providedToken = req.headers['x-admin-token'];

      if (!adminToken) {
        return res.status(401).json({ error: 'Admin token not configured on server' });
      }

      if (providedToken !== adminToken) {
        return res.status(401).json({ error: 'Unauthorized: Invalid or missing admin token' });
      }

      next();
    };

    // GET /api/pulsehunter/scanner-status - Public endpoint, reports real state
    this.app.get('/api/pulsehunter/scanner-status', async (_req, res) => {
      try {
        if (!this.pulseHunterScanner) {
          return res.json({
            active: false,
            enabled: false,
            lastScanTime: null,
            message: 'disabled'
          });
        }

        const active = this.pulseHunterScanner.isActive();
        const lastScanTime = this.pulseHunterScanner.getLastScanTime();
        
        res.json({
          active,
          enabled: true,
          lastScanTime,
          message: active ? 'Scanner running normally' : 'Scanner stopped'
        });
      } catch (error: any) {
        this.logger.error('[PulseHunter] Scanner status error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // GET /api/pulsehunter/watchlist - Public endpoint
    this.app.get('/api/pulsehunter/watchlist', async (_req, res) => {
      try {
        if (!this.pulseHunterScanner) {
          return res.json({ watchlist: [] });
        }

        const watchlist = this.pulseHunterScanner.getWatchStates('ACTIVE');
        res.json({ watchlist });
      } catch (error: any) {
        this.logger.error('[PulseHunter] Watchlist error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // GET /api/pulsehunter/events - Public endpoint
    this.app.get('/api/pulsehunter/events', async (req, res) => {
      try {
        if (!this.pulseHunterScanner) {
          return res.json({ events: [] });
        }

        const limit = parseInt(req.query.limit as string || '50', 10);
        const events = this.pulseHunterScanner.getRecentEvents(limit);
        res.json({ events });
      } catch (error: any) {
        this.logger.error('[PulseHunter] Events error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // POST /api/pulsehunter/start - Admin only
    this.app.post('/api/pulsehunter/start', verifyAdminToken, async (req, res) => {
      try {
        // If scanner already exists and is running, return current state (idempotent)
        if (this.pulseHunterScanner && this.pulseHunterScanner.isActive()) {
          return res.json({
            enabled: true,
            active: true,
            lastScanTime: this.pulseHunterScanner.getLastScanTime(),
            message: 'Scanner already running'
          });
        }

        // Get config from request body or use defaults
        const { topN = 10, minVolumeUsd = 1000000, scanIntervalMs = 300000 } = req.body || {};

        // Create scanner if it doesn't exist
        if (!this.pulseHunterScanner) {
          if (!this.scanner) {
            return res.status(503).json({ error: 'MomentumScanner not initialized' });
          }

          const { PulseHunterScanner } = await import('./scanner/PulseHunterScanner');
          this.pulseHunterScanner = new PulseHunterScanner(this.scanner, {
            topN,
            minVolume24h: minVolumeUsd,
            scanIntervalMs
          });

          this.logger.info(`[PulseHunter] Scanner created with config: topN=${topN}, minVolumeUsd=${minVolumeUsd}, scanIntervalMs=${scanIntervalMs}`);
        }

        // Start scanner
        this.pulseHunterScanner.start();

        res.json({
          enabled: true,
          active: true,
          lastScanTime: this.pulseHunterScanner.getLastScanTime(),
          config: { topN, minVolumeUsd, scanIntervalMs },
          message: 'Scanner started successfully'
        });

        this.logger.info('[PulseHunter] Scanner started via API');
      } catch (error: any) {
        this.logger.error('[PulseHunter] Start error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // POST /api/pulsehunter/stop - Admin only
    this.app.post('/api/pulsehunter/stop', verifyAdminToken, async (_req, res) => {
      try {
        if (!this.pulseHunterScanner) {
          return res.json({
            enabled: false,
            active: false,
            message: 'Scanner not initialized'
          });
        }

        this.pulseHunterScanner.stop();

        res.json({
          enabled: false,
          active: false,
          message: 'Scanner stopped successfully'
        });

        this.logger.info('[PulseHunter] Scanner stopped via API');
      } catch (error: any) {
        this.logger.error('[PulseHunter] Stop error', error);
        res.status(500).json({ error: error.message });
      }
    });

    // POST /api/pulsehunter/scan-once - Admin only, triggers single scan
    this.app.post('/api/pulsehunter/scan-once', verifyAdminToken, async (_req, res) => {
      try {
        if (!this.pulseHunterScanner) {
          if (!this.scanner) {
            return res.status(503).json({ error: 'MomentumScanner not initialized' });
          }

          const { PulseHunterScanner } = await import('./scanner/PulseHunterScanner');
          this.pulseHunterScanner = new PulseHunterScanner(this.scanner, {
            topN: 10,
            minVolume24h: 1000000,
            scanIntervalMs: 300000
          });
        }

        await this.pulseHunterScanner.runScan();
        const watchlist = this.pulseHunterScanner.getWatchStates('ACTIVE');
        const events = this.pulseHunterScanner.getRecentEvents(10);

        res.json({
          success: true,
          watchlistCount: watchlist.length,
          eventsCount: events.length,
          message: 'Single scan completed'
        });

        this.logger.info('[PulseHunter] Manual scan-once completed');
      } catch (error: any) {
        this.logger.error('[PulseHunter] Scan-once error', error);
        res.status(500).json({ error: error.message });
      }
    });

    this.logger.info('[PULSEHUNTER] Routes registered in runtime server (index.ts)');
    // ==================== END PULSEHUNTER ENDPOINTS ====================

    // Get available Futures symbols endpoint (for Sniper Mode)
    this.app.get('/api/symbols/futures', async (_req, res) => {
      try {
        // Get an exchange manager
        const manager = this.exchangeManagers.get('binance');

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

    // Place OCO order endpoint
    this.app.post('/api/order/oco', async (req, res) => {
      const { exchange, symbol, side, amount, price, stopLoss, takeProfit } = req.body;

      if (!exchange || !symbol || !side || !amount || !stopLoss || !takeProfit) {
        return res.status(400).json({
          error: 'Missing required parameters for OCO order'
        });
      }

      const manager = this.exchangeManagers.get(exchange);
      if (!manager) {
        return res.status(404).json({
          error: `Exchange ${exchange} not configured`
        });
      }

      try {
        const result = await manager.placeOCOOrder({
          symbol,
          type: 'limit',
          side,
          amount,
          price,
          stopLoss,
          takeProfit
        });
        res.json({ success: true, order: result });
      } catch (error: any) {
        this.logger.error('Error placing OCO order', error);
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

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        this.logger.info(`[CandleVerify] Request: ${symbol} @ ${timeframe}, ${backtestDays}D, maxSlow=${maxSlowPeriod}`);

        // Calculate required candles
        const warmupCandles = Math.ceil(maxSlowPeriod * 1.25);
        const tfMinutes = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 }[timeframe] || 3;
        const tfMs = tfMinutes * 60 * 1000;
        
        // Time calculations
        const now = Date.now();
        const todayMidnightUTC = new Date(now);
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);
        const backtestStartTime = todayMidnightUTC.getTime() - (backtestDays * 24 * 60 * 60 * 1000);
        const warmupStartTime = backtestStartTime - (warmupCandles * tfMs);
        const lastClosedCandleTime = Math.floor(now / tfMs) * tfMs - tfMs;
        
        const backtestCandles = Math.ceil((lastClosedCandleTime - backtestStartTime) / tfMs) + 1;
        const totalRequired = warmupCandles + backtestCandles;

        this.logger.info(`[CandleVerify] Need ${totalRequired} candles (${warmupCandles} warmup + ${backtestCandles} backtest)`);
        this.logger.info(`[CandleVerify] Warmup start: ${new Date(warmupStartTime).toISOString()}`);
        this.logger.info(`[CandleVerify] Backtest start: ${new Date(backtestStartTime).toISOString()}`);
        this.logger.info(`[CandleVerify] Last candle: ${new Date(lastClosedCandleTime).toISOString()}`);

        // Get exchange manager
        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        // Normalize symbol for CCXT
        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
        
        // Fetch candles with pagination
        const allCandles: any[] = [];
        let fetchSince = warmupStartTime;
        const maxPerCall = 1000;
        
        while (allCandles.length < totalRequired) {
          const limit = Math.min(totalRequired - allCandles.length + 50, maxPerCall);
          this.logger.info(`[CandleVerify] Fetching batch: since=${new Date(fetchSince).toISOString()}, limit=${limit}`);
          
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
          
          // Rate limit
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        
        // Dedupe and sort
        const uniqueCandles = Array.from(
          new Map(allCandles.map(c => [c.timestamp, c])).values()
        ).sort((a, b) => a.timestamp - b.timestamp);
        
        // Filter to exact range
        const filteredCandles = uniqueCandles.filter(
          c => c.timestamp >= warmupStartTime && c.timestamp <= lastClosedCandleTime
        );
        
        // Build response
        const candles = filteredCandles.map((c, idx) => ({
          id: idx + 1,
          timestamp: c.timestamp,
          date: new Date(c.timestamp).toISOString(),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume
        }));

        this.logger.info(`[CandleVerify] Complete: ${candles.length} candles fetched`);

        res.json({
          symbol,
          timeframe,
          marketType,
          required: totalRequired,
          fetched: candles.length,
          sufficient: candles.length >= totalRequired * 0.95,
          backtestStartTime: new Date(backtestStartTime).toISOString(),
          warmupStartTime: new Date(warmupStartTime).toISOString(),
          lastCandleTime: new Date(lastClosedCandleTime).toISOString(),
          candles
        });
      } catch (error: any) {
        this.logger.error('[CandleVerify] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Sniper Phase 1 Backtest endpoint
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
          candles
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
          
          const manager = this.exchangeManagers.get('binance');
          if (!manager) {
            return res.status(503).json({ error: 'No exchange manager available' });
          }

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
          
          candleData = Array.from(
            new Map(allCandles.map(c => [c.timestamp, c])).values()
          ).sort((a, b) => a.timestamp - b.timestamp);
        }

        if (!candleData || candleData.length < 100) {
          return res.status(400).json({ error: `Insufficient candle data: ${candleData?.length || 0} candles` });
        }

        const result = engine.runPhase1(candleData, {
          symbol,
          timeframe,
          backtestDays,
          maTypes,
          fastPeriods,
          slowPeriods,
          feeModel: {
            feeBps: fees * 100,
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
          
          const manager = this.exchangeManagers.get('binance');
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

    // Trend Hunter Backtest endpoint
    this.app.post('/api/backtest/trend-hunter', async (req, res) => {
      try {
        const {
          symbol,
          ltfTimeframe = '3m',
          htfTimeframe = '1h',
          marketType = 'futures',
          backtestDays = 7,
          capital = 1000,
          leverage = 10,
          direction = 'both',
          boxLookback = 4,
          hardSlPercent = 2.0,
          fees = 0.04,
          slippage = 0.02
        } = req.body;

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        this.logger.info(`[Trend Hunter Backtest] Starting for ${symbol} @ LTF:${ltfTimeframe}, HTF:${htfTimeframe}, ${backtestDays}D`);

        // Import TrendHunterBacktestEngine
        const { TrendHunterBacktestEngine } = await import('./backtest/TrendHunterBacktestEngine');
        const engine = new TrendHunterBacktestEngine();

        // Parse timeframes to milliseconds
        const parseTimeframeMs = (tf: string): number => {
          const match = tf.match(/^(\d+)([mhd])$/i);
          if (!match) return 3 * 60 * 1000;
          const value = parseInt(match[1]);
          const unit = match[2].toLowerCase();
          switch (unit) {
            case 'm': return value * 60 * 1000;
            case 'h': return value * 60 * 60 * 1000;
            case 'd': return value * 24 * 60 * 60 * 1000;
            default: return 3 * 60 * 1000;
          }
        };
        const ltfMs = parseTimeframeMs(ltfTimeframe);
        const htfMs = parseTimeframeMs(htfTimeframe);
        
        // Calculate time boundaries
        const now = Date.now();
        const todayMidnightUTC = new Date(now);
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);
        const backtestStartTime = todayMidnightUTC.getTime() - (backtestDays * 24 * 60 * 60 * 1000);
        
        // Warmup: need extra HTF candles for box calculation
        const htfWarmupCandles = boxLookback + 2;
        const warmupStartTime = backtestStartTime - (htfWarmupCandles * htfMs);
        const lastClosedCandleTime = Math.floor(now / ltfMs) * ltfMs - ltfMs;

        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');

        // Fetch LTF candles
        this.logger.info(`[Trend Hunter Backtest] Fetching LTF (${ltfTimeframe}) candles...`);
        const ltfCandles: any[] = [];
        let fetchSince = warmupStartTime;
        const maxPerCall = 1000;
        
        while (fetchSince < lastClosedCandleTime) {
          const ohlcv = await manager.getExchange().fetchOHLCV(ccxtSymbol, ltfTimeframe, fetchSince, maxPerCall);
          if (!ohlcv || ohlcv.length === 0) break;
          
          const parsed = ohlcv.map((c: any) => ({
            timestamp: Number(c[0]),
            open: Number(c[1]),
            high: Number(c[2]),
            low: Number(c[3]),
            close: Number(c[4]),
            volume: Number(c[5])
          }));
          
          ltfCandles.push(...parsed);
          fetchSince = parsed[parsed.length - 1].timestamp + ltfMs;
          
          await new Promise(resolve => setTimeout(resolve, 50));
        }

        // Dedupe and sort LTF candles
        const uniqueLtfCandles = Array.from(
          new Map(ltfCandles.map(c => [c.timestamp, c])).values()
        ).sort((a, b) => a.timestamp - b.timestamp);

        this.logger.info(`[Trend Hunter Backtest] Fetched ${uniqueLtfCandles.length} LTF candles`);

        // Fetch HTF candles
        this.logger.info(`[Trend Hunter Backtest] Fetching HTF (${htfTimeframe}) candles...`);
        const htfCandles: any[] = [];
        fetchSince = warmupStartTime;
        
        while (fetchSince < lastClosedCandleTime) {
          const ohlcv = await manager.getExchange().fetchOHLCV(ccxtSymbol, htfTimeframe, fetchSince, maxPerCall);
          if (!ohlcv || ohlcv.length === 0) break;
          
          const parsed = ohlcv.map((c: any) => ({
            timestamp: Number(c[0]),
            open: Number(c[1]),
            high: Number(c[2]),
            low: Number(c[3]),
            close: Number(c[4]),
            volume: Number(c[5])
          }));
          
          htfCandles.push(...parsed);
          fetchSince = parsed[parsed.length - 1].timestamp + htfMs;
          
          await new Promise(resolve => setTimeout(resolve, 50));
        }

        // Dedupe and sort HTF candles
        const uniqueHtfCandles = Array.from(
          new Map(htfCandles.map(c => [c.timestamp, c])).values()
        ).sort((a, b) => a.timestamp - b.timestamp);

        this.logger.info(`[Trend Hunter Backtest] Fetched ${uniqueHtfCandles.length} HTF candles`);

        if (uniqueLtfCandles.length < 100) {
          return res.status(400).json({ error: `Insufficient LTF candle data: ${uniqueLtfCandles.length} candles` });
        }

        if (uniqueHtfCandles.length < boxLookback + 1) {
          return res.status(400).json({ error: `Insufficient HTF candle data: ${uniqueHtfCandles.length} candles` });
        }

        // Run backtest
        const result = engine.runBacktest(uniqueLtfCandles, uniqueHtfCandles, {
          symbol,
          ltfTimeframe,
          htfTimeframe,
          backtestDays,
          capital,
          leverage,
          direction,
          boxLookback,
          hardSlPercent,
          fees,
          slippage
        });

        this.logger.info(`[Trend Hunter Backtest] Complete: ${result.totalTrades} trades, ROI: ${result.netRoi.toFixed(2)}%`);

        res.json(result);
      } catch (error: any) {
        this.logger.error('[Trend Hunter Backtest] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Create PulseHunter Soldier endpoint (DecisionPacket architecture)
    this.app.post('/api/soldiers/pulsehunter/create', async (req, res) => {
      try {
        const { name, accountId = 'default', capital = 1000, mode = 'paper', profileId = 'volatile', symbol = 'BTCUSDT' } = req.body;
        const soldierId = `PH_${mode.toUpperCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        
        const { DEFAULT_PH_STATE } = await import('./trading/pulsehunter/PHState');
        
        const soldierConfig: any = {
          id: soldierId,
          name: name || `PulseHunter ${soldierId.slice(-8)}`,
          symbol,
          accountId,
          mode,
          status: 'active',
          strategyType: 'pulsehunter',
          strategy: { maType: 'EMA', fast: 20, slow: 20 },
          phState: { ...DEFAULT_PH_STATE, profileId },
          direction: 'both',
          capital,
          leverage: 1,
          timeframe: profileId === 'volatile' ? '15m' : '1h',
          marketType: 'Futures USD-M',
          lastProcessedCandleTimestamp: null,
          position: 'flat',
          entryPrice: null,
          entryTime: null,
          equity: capital,
          totalTrades: 0,
          winningTrades: 0,
          tradeLog: [],
          signalLog: [],
          reinvestmentRate: 0.5,
          initialCapital: capital,
          autoOptimize: false,
          autoOptimizeBacktestDays: 2
        };
        
        db.saveSoldier(soldierConfig);
        if (this.soldierMonitor) await this.soldierMonitor.addSoldier(soldierConfig);
        
        res.json({ success: true, soldier: soldierConfig });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get PulseHunter decision packets
    this.app.get('/api/soldiers/:id/ph-packets', async (req, res) => {
      try {
        const { id } = req.params;
        const limit = parseInt(req.query.limit as string) || 100;
        const packets = db.getPHDecisionPackets(id, limit);
        res.json({ success: true, packets });
      } catch (error: any) {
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
          profitGoal: config.profitGoal || 0,
          position: 'flat' as const,
          entryPrice: null,
          entryTime: null,
          entryCandleTimestamp: null,
          totalTrades: 0,
          winningTrades: 0,
          profitLocked: 0,
          createdAt: new Date().toISOString(),
          // MA state fields (required by SoldierConfig but not used for Trend Hunter)
          lastProcessedCandleTimestamp: null,
          prevFastMA: null,
          prevSlowMA: null,
          currentFastMA: null,
          currentSlowMA: null,
          autoOptimize: false,
          autoOptimizeBacktestDays: 2,
          reoptimizeCount: 0,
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
            maType: 'SMA' as const,  // Placeholder - Trend Hunter doesn't use MA
            fast: 0,
            slow: 0
          },
          tradeLog: [],
          signalLog: []
        };

        // Save to database
        db.saveSoldier(soldierConfig);

        // Register with soldier monitor for processing
        if (this.soldierMonitor) {
          await this.soldierMonitor.addSoldier(soldierConfig);
        }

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

    // Get Trend Hunter Soldier Details
    this.app.get('/api/soldiers/trend-hunter/:id', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Calculate performance metrics
        const tradeLog = soldier.tradeLog || [];
        const wins = tradeLog.filter((t: any) => t.netPnlPercent > 0);
        const losses = tradeLog.filter((t: any) => t.netPnlPercent <= 0);
        
        let maxDrawdown = 0;
        let peak = soldier.initialCapital || soldier.capital;
        let equity = soldier.initialCapital || soldier.capital;
        const equityCurve: { timestamp: number; equity: number }[] = [];

        for (const trade of tradeLog) {
          equity += (trade.netPnlPercent / 100) * equity;
          equityCurve.push({ timestamp: trade.exitTime, equity });
          if (equity > peak) peak = equity;
          const dd = ((peak - equity) / peak) * 100;
          if (dd > maxDrawdown) maxDrawdown = dd;
        }

        const grossWin = wins.reduce((sum: number, t: any) => sum + t.netPnlPercent, 0);
        const grossLoss = Math.abs(losses.reduce((sum: number, t: any) => sum + t.netPnlPercent, 0));

        const performance = {
          currentEquity: soldier.equity,
          startingCapital: soldier.initialCapital || soldier.capital,
          livePnl: soldier.equity - (soldier.initialCapital || soldier.capital),
          livePnlPercent: ((soldier.equity - (soldier.initialCapital || soldier.capital)) / (soldier.initialCapital || soldier.capital)) * 100,
          totalTrades: tradeLog.length,
          winningTrades: wins.length,
          losingTrades: losses.length,
          winRate: tradeLog.length > 0 ? (wins.length / tradeLog.length) * 100 : 0,
          maxDrawdown,
          profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
          avgWinPercent: wins.length > 0 ? grossWin / wins.length : 0,
          avgLossPercent: losses.length > 0 ? grossLoss / losses.length : 0,
          equityCurve
        };

        res.json({ soldier, performance });
      } catch (error: any) {
        this.logger.error('[Trend Hunter Get] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Update Trend Hunter Soldier Config
    this.app.put('/api/soldiers/trend-hunter/:id/config', async (req, res) => {
      try {
        const { id } = req.params;
        const config = req.body;
        const soldier = db.getSoldier(id);
        
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Update allowed fields
        if (config.symbol) soldier.symbol = config.symbol;
        if (config.ltfTimeframe) soldier.timeframe = config.ltfTimeframe;
        if (config.capital) soldier.capital = config.capital;
        if (config.leverage) soldier.leverage = config.leverage;
        if (config.direction) soldier.direction = config.direction;
        
        if (soldier.trendHunterState) {
          if (config.htfTimeframe) soldier.trendHunterState.htfTimeframe = config.htfTimeframe;
          if (config.boxLookback) soldier.trendHunterState.boxLookback = config.boxLookback;
          if (config.hardSlPercent) soldier.trendHunterState.hardSlPercent = config.hardSlPercent;
        }

        db.saveSoldier(soldier);
        this.logger.info(`[Trend Hunter] Updated config for ${id}`);

        res.json({ success: true, soldier });
      } catch (error: any) {
        this.logger.error('[Trend Hunter Config Update] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Trend Hunter Soldier Trades
    this.app.get('/api/soldiers/trend-hunter/:id/trades', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        const trades = (soldier.tradeLog || []).map((t: any, i: number) => ({
          id: i + 1,
          source: soldier.mode || 'paper',
          symbol: soldier.symbol,
          entryTime: t.entryTime,
          exitTime: t.exitTime,
          direction: t.direction,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          fees: t.fees || 0,
          netPnl: t.netPnl || 0,
          netPnlPercent: t.netPnlPercent,
          reinvestPercent: (soldier.reinvestmentRate || 0) * 100,
          exitReason: t.exitReason || 'unknown'
        }));

        res.json({ trades });
      } catch (error: any) {
        this.logger.error('[Trend Hunter Trades] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Trend Hunter Soldier Signals
    this.app.get('/api/soldiers/trend-hunter/:id/signals', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        const signals = (soldier.signalLog || []).map((s: any) => ({
          timestamp: s.timestamp,
          status: s.status || 'live',
          strategy: 'DBB-HA',
          boxTop: s.boxTop,
          boxBottom: s.boxBottom,
          haOpen: s.haOpen,
          close: s.close,
          position: s.position,
          signal: s.signal || 'none'
        }));

        res.json({ signals });
      } catch (error: any) {
        this.logger.error('[Trend Hunter Signals] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Reassign Trend Hunter Soldier to New Coin
    this.app.post('/api/soldiers/trend-hunter/:id/reassign', async (req, res) => {
      try {
        const { id } = req.params;
        const { newSymbol } = req.body;
        
        if (!newSymbol) {
          return res.status(400).json({ error: 'New symbol is required' });
        }

        const soldier = db.getSoldier(id);
        
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Close position if open
        if (soldier.position && soldier.position !== 'flat') {
          this.logger.info(`[Trend Hunter Reassign] Closing ${soldier.position} position before reassignment`);
          
          // Record the forced close in trade log
          if (soldier.entryPrice && soldier.entryTime) {
            const exitTrade = {
              direction: soldier.position,
              entryTime: soldier.entryTime,
              exitTime: Date.now(),
              entryPrice: soldier.entryPrice,
              exitPrice: soldier.entryPrice, // Simulated close at entry (actual close would be at market)
              exitReason: 'reassignment',
              netPnlPercent: 0,
              netPnl: 0,
              fees: 0
            };
            soldier.tradeLog = soldier.tradeLog || [];
            soldier.tradeLog.push(exitTrade);
          }
          
          soldier.position = 'flat';
          soldier.entryPrice = null;
          soldier.entryTime = null;
        }

        // Update symbol and reset state
        const oldSymbol = soldier.symbol;
        soldier.symbol = newSymbol.toUpperCase();
        
        if (soldier.trendHunterState) {
          soldier.trendHunterState.boxTop = null;
          soldier.trendHunterState.boxBottom = null;
          soldier.trendHunterState.haOpen = null;
          soldier.trendHunterState.haClose = null;
          soldier.trendHunterState.lastHtfTimestamp = null;
        }

        db.saveSoldier(soldier);
        this.logger.info(`[Trend Hunter] Reassigned ${id} from ${oldSymbol} to ${newSymbol}`);

        res.json({ 
          success: true, 
          message: `Soldier reassigned from ${oldSymbol} to ${newSymbol}`,
          soldier
        });
      } catch (error: any) {
        this.logger.error('[Trend Hunter Reassign] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // ═══════════════════════════════════════════════════════════════════════════
    // CONFLUENCE STRATEGY ENDPOINTS
    // Multi-TF Smoothed HA + MACD Filter
    // ═══════════════════════════════════════════════════════════════════════════

    // Confluence Backtest endpoint
    this.app.post('/api/backtest/confluence', async (req, res) => {
      try {
        const {
          symbol,
          marketType = 'futures',
          backtestDays = 30,
          capital = 1000,
          leverage = 10,
          direction = 'long',
          smoothingLength = 5,
          useMacdFilter = true,
          macdFast = 12,
          macdSlow = 26,
          macdSignal = 9,
          tfCombination = '1h+4h+1d',
          slType = 'atr2x',
          hardSlPercent = 3.0,
          tpType = 'none',
          fees = 0.04,
          slippage = 0.02
        } = req.body;

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        this.logger.info(`[Confluence Backtest] Starting for ${symbol}, ${backtestDays}D, Smoothing: ${smoothingLength}, MACD: ${useMacdFilter}`);

        // Import ConfluenceBacktestEngine
        const { ConfluenceBacktestEngine } = await import('./backtest/ConfluenceBacktestEngine');
        const engine = new ConfluenceBacktestEngine();

        // Parse timeframes to milliseconds
        const parseTimeframeMs = (tf: string): number => {
          const match = tf.match(/^(\d+)([mhd])$/i);
          if (!match) return 60 * 60 * 1000;
          const value = parseInt(match[1]);
          const unit = match[2].toLowerCase();
          switch (unit) {
            case 'm': return value * 60 * 1000;
            case 'h': return value * 60 * 60 * 1000;
            case 'd': return value * 24 * 60 * 60 * 1000;
            default: return 60 * 60 * 1000;
          }
        };

        const HOUR_MS = 60 * 60 * 1000;
        const ms1h = HOUR_MS;
        const ms4h = 4 * HOUR_MS;
        const ms1d = 24 * HOUR_MS;

        // Calculate time boundaries
        const now = Date.now();
        const todayMidnightUTC = new Date(now);
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);
        const backtestStartTime = todayMidnightUTC.getTime() - (backtestDays * 24 * HOUR_MS);

        // Warmup: need extra candles for MACD + smoothing
        const warmupCandles = macdSlow + macdSignal + smoothingLength + 10;
        const warmupStartTime = backtestStartTime - (warmupCandles * ms1d); // Use 1d for max warmup

        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
        const maxPerCall = 1000;

        // Helper to fetch candles for a timeframe
        const fetchCandles = async (tf: string, tfMs: number): Promise<any[]> => {
          const candles: any[] = [];
          let fetchSince = warmupStartTime;

          while (fetchSince < now) {
            const ohlcv = await manager.getExchange().fetchOHLCV(ccxtSymbol, tf, fetchSince, maxPerCall);
            if (!ohlcv || ohlcv.length === 0) break;

            const parsed = ohlcv.map((c: any) => ({
              timestamp: Number(c[0]),
              open: Number(c[1]),
              high: Number(c[2]),
              low: Number(c[3]),
              close: Number(c[4]),
              volume: Number(c[5])
            }));

            candles.push(...parsed);
            fetchSince = parsed[parsed.length - 1].timestamp + tfMs;

            await new Promise(resolve => setTimeout(resolve, 50));
          }

          // Dedupe and sort
          return Array.from(
            new Map(candles.map(c => [c.timestamp, c])).values()
          ).sort((a, b) => a.timestamp - b.timestamp);
        };

        this.logger.info(`[Confluence Backtest] Fetching 1h candles...`);
        const candles1h = await fetchCandles('1h', ms1h);
        this.logger.info(`[Confluence Backtest] Fetched ${candles1h.length} 1h candles`);

        this.logger.info(`[Confluence Backtest] Fetching 4h candles...`);
        const candles4h = await fetchCandles('4h', ms4h);
        this.logger.info(`[Confluence Backtest] Fetched ${candles4h.length} 4h candles`);

        this.logger.info(`[Confluence Backtest] Fetching 1d candles...`);
        const candles1d = await fetchCandles('1d', ms1d);
        this.logger.info(`[Confluence Backtest] Fetched ${candles1d.length} 1d candles`);

        if (candles1h.length < 100) {
          return res.status(400).json({ error: `Insufficient 1h candle data: ${candles1h.length} candles` });
        }
        if (candles4h.length < 50) {
          return res.status(400).json({ error: `Insufficient 4h candle data: ${candles4h.length} candles` });
        }
        if (candles1d.length < warmupCandles) {
          return res.status(400).json({ error: `Insufficient 1d candle data: ${candles1d.length} candles` });
        }

        // Run backtest
        const result = engine.runBacktest(candles1h, candles4h, candles1d, {
          symbol,
          backtestDays,
          capital,
          leverage,
          direction,
          smoothingLength,
          useMacdFilter,
          macdFast,
          macdSlow,
          macdSignal,
          tfCombination,
          slType,
          hardSlPercent,
          tpType,
          fees,
          slippage
        });

        this.logger.info(`[Confluence Backtest] Complete: ${result.totalTrades} trades, ROI: ${result.netRoi.toFixed(2)}%`);

        res.json(result);
      } catch (error: any) {
        this.logger.error('[Confluence Backtest] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Confluence Multi-Option Testing endpoint
    this.app.post('/api/backtest/confluence/multi', async (req, res) => {
      try {
        const {
          symbol,
          marketType = 'futures',
          capital = 1000,
          leverage = 10,
          direction = 'long',
          // Options to test
          testSmoothingLengths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
          testMacdOptions = [true, false],
          testTfCombinations = ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d'],
          testSlTypes = ['atr1x', 'atr2x', 'atr3x', 'none'],
          testTpTypes = ['none', '2x', '3x', '4x', '5x'],
          testPeriods = [1, 3, 7, 30],
          // Fixed params
          macdFast = 12,
          macdSlow = 26,
          macdSignal = 9,
          hardSlPercent = 3.0,
          fees = 0.04,
          slippage = 0.02
        } = req.body;

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        const totalCombos = testSmoothingLengths.length * testMacdOptions.length * 
          testTfCombinations.length * testSlTypes.length * testTpTypes.length * testPeriods.length;
        
        this.logger.info(`[Confluence Multi-Test] Starting for ${symbol} - ${totalCombos} combinations`);

        const { ConfluenceBacktestEngine } = await import('./backtest/ConfluenceBacktestEngine');
        const engine = new ConfluenceBacktestEngine();

        const HOUR_MS = 60 * 60 * 1000;
        const ms1h = HOUR_MS;
        const ms4h = 4 * HOUR_MS;
        const ms1d = 24 * HOUR_MS;

        const now = Date.now();
        const todayMidnightUTC = new Date(now);
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);
        
        // Use max period for data fetching
        const maxPeriod = Math.max(...testPeriods);
        const warmupCandles = macdSlow + macdSignal + 10 + 10;
        const warmupStartTime = todayMidnightUTC.getTime() - (maxPeriod * 24 * HOUR_MS) - (warmupCandles * ms1d);

        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
        const maxPerCall = 1000;

        const fetchCandles = async (tf: string, tfMs: number): Promise<any[]> => {
          const candles: any[] = [];
          let fetchSince = warmupStartTime;
          while (fetchSince < now) {
            const ohlcv = await manager.getExchange().fetchOHLCV(ccxtSymbol, tf, fetchSince, maxPerCall);
            if (!ohlcv || ohlcv.length === 0) break;
            const parsed = ohlcv.map((c: any) => ({
              timestamp: Number(c[0]),
              open: Number(c[1]),
              high: Number(c[2]),
              low: Number(c[3]),
              close: Number(c[4]),
              volume: Number(c[5])
            }));
            candles.push(...parsed);
            fetchSince = parsed[parsed.length - 1].timestamp + tfMs;
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          return Array.from(new Map(candles.map(c => [c.timestamp, c])).values())
            .sort((a, b) => a.timestamp - b.timestamp);
        };

        this.logger.info(`[Confluence Multi-Test] Fetching candles...`);
        const [candles1h, candles4h, candles1d] = await Promise.all([
          fetchCandles('1h', ms1h),
          fetchCandles('4h', ms4h),
          fetchCandles('1d', ms1d)
        ]);

        this.logger.info(`[Confluence Multi-Test] Candles: 1h=${candles1h.length}, 4h=${candles4h.length}, 1d=${candles1d.length}`);

        if (candles1h.length < 100 || candles4h.length < 50 || candles1d.length < 30) {
          return res.status(400).json({ error: 'Insufficient candle data for multi-option test' });
        }

        const result = engine.runMultiOptionTest(candles1h, candles4h, candles1d, {
          symbol,
          capital,
          leverage,
          direction,
          testSmoothingLengths,
          testMacdOptions,
          testTfCombinations,
          testSlTypes,
          testTpTypes,
          testPeriods,
          macdFast,
          macdSlow,
          macdSignal,
          hardSlPercent,
          fees,
          slippage
        });

        this.logger.info(`[Confluence Multi-Test] Complete: ${result.testedCombinations} combos in ${result.executionTimeMs}ms`);
        res.json(result);
      } catch (error: any) {
        this.logger.error('[Confluence Multi-Test] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // ============================================
    // LOOKAHEAD-FREE (LAF) Confluence Backtest Endpoints
    // ============================================

    // LAF Confluence Single Backtest endpoint
    this.app.post('/api/backtest/confluence/laf', async (req, res) => {
      try {
        const {
          symbol,
          marketType = 'futures',
          backtestDays = 30,
          warmupDays = 60,
          capital = 1000,
          leverage = 10,
          direction = 'long',
          smoothingLength = 5,
          useMacdFilter = true,
          macdFast = 12,
          macdSlow = 26,
          macdSignal = 9,
          tfCombination = '1h+4h+1d',
          slType = 'atr2x',
          hardSlPercent = 3.0,
          tpType = 'none',
          fees = 0.04,
          slippage = 0.02,
          checkInterval = '1h',
          debugMode = false
        } = req.body;

        if (!symbol) {
          return res.status(400).json({ error: 'Symbol is required' });
        }

        this.logger.info(`[LAF Backtest] Starting for ${symbol}, ${backtestDays}D, Check: ${checkInterval}, Warmup: ${warmupDays}D`);

        // Import LAF engine and cache service
        const { ConfluenceBacktestEngineLAF } = await import('./backtest/ConfluenceBacktestEngineLAF');
        const { CandleCacheService } = await import('./backtest/CandleCacheService');
        
        const engine = new ConfluenceBacktestEngineLAF();

        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');

        // Create fetch function for cache service
        const fetchOHLCV = async (sym: string, tf: string, since?: number, limit?: number) => {
          return manager.getExchange().fetchOHLCV(ccxtSymbol, tf, since, limit);
        };

        // Initialize cache service
        const cacheService = new CandleCacheService(db, fetchOHLCV);

        // Pre-cache all required candles (60 native HTF candles for warmup)
        this.logger.info(`[LAF Backtest] Fetching candles with DB caching...`);
        const { warmupCandles, ltfCandles, backtestStartTime, backtestEndTime, metadata, stats } = await cacheService.preCacheForBacktest(
          symbol,
          backtestDays,
          60, // Always 60 native HTF candles for warmup
          checkInterval as '3m' | '15m' | '1h'
        );

        this.logger.info(`[LAF Backtest] Warmup: 1h=${warmupCandles.tf1h.length}, 4h=${warmupCandles.tf4h.length}, 1d=${warmupCandles.tf1d.length}`);
        this.logger.info(`[LAF Backtest] LTF (${checkInterval}): ${ltfCandles.length} candles`);

        // ========================================
        // DATA_DEBUG: Validation logging as specified
        // ========================================
        const ltfIntervalMs = checkInterval === '3m' ? 3*60*1000 : checkInterval === '15m' ? 15*60*1000 : 60*60*1000;
        const expectedLtfCount = Math.floor((backtestEndTime - backtestStartTime) / ltfIntervalMs);
        console.log(`[DATA_DEBUG] Period: ${backtestDays}d, BT_START: ${new Date(backtestStartTime).toISOString()}, BT_END: ${new Date(backtestEndTime).toISOString()}`);
        console.log(`[DATA_DEBUG] LTF candles fetched: ${ltfCandles.length}, Expected: ${expectedLtfCount}`);
        const warmupEndTs = warmupCandles.tf1h.length > 0 ? warmupCandles.tf1h[warmupCandles.tf1h.length - 1].timestamp : 0;
        console.log(`[DATA_DEBUG] Warmup end: ${warmupEndTs ? new Date(warmupEndTs).toISOString() : 'N/A'}, Matches BT_START: ${warmupEndTs < backtestStartTime}`);
        const firstLtfTs = ltfCandles.length > 0 ? ltfCandles[0].timestamp : 0;
        const isolationCheckPassed = firstLtfTs >= backtestStartTime;
        console.log(`[DATA_DEBUG] Data isolation check: ${isolationCheckPassed} (first LTF: ${firstLtfTs ? new Date(firstLtfTs).toISOString() : 'N/A'})`);

        // ========================================
        // DIAGNOSTIC: Golden Reference Logging (SINGLE-RUN)
        // ========================================
        const comboKeyDiag = `${symbol}|${backtestDays}d|${checkInterval}|${tfCombination}|S${smoothingLength}|MACD${useMacdFilter}|${slType}|${tpType}|F${fees}|SL${slippage}`;
        this.logger.info(`[DIAG-SINGLE] ========== GOLDEN REFERENCE ==========`);
        this.logger.info(`[DIAG-SINGLE] comboKey: ${comboKeyDiag}`);
        this.logger.info(`[DIAG-SINGLE] btStart: ${backtestStartTime} (${new Date(backtestStartTime).toISOString()})`);
        this.logger.info(`[DIAG-SINGLE] btEnd: ${backtestEndTime} (${new Date(backtestEndTime).toISOString()})`);
        this.logger.info(`[DIAG-SINGLE] warmup 1h: ${warmupCandles.tf1h.length}, 4h: ${warmupCandles.tf4h.length}, 1d: ${warmupCandles.tf1d.length}`);
        this.logger.info(`[DIAG-SINGLE] LTF candles: ${ltfCandles.length}`);
        if (ltfCandles.length > 0) {
          this.logger.info(`[DIAG-SINGLE] LTF first: ${ltfCandles[0].timestamp} (${new Date(ltfCandles[0].timestamp).toISOString()})`);
          this.logger.info(`[DIAG-SINGLE] LTF last: ${ltfCandles[ltfCandles.length-1].timestamp} (${new Date(ltfCandles[ltfCandles.length-1].timestamp).toISOString()})`);
        }

        if (ltfCandles.length < 24) {
          return res.status(400).json({ error: `Insufficient LTF candle data: ${ltfCandles.length} candles (minimum 24)` });
        }

        // Run LAF backtest
        const result = engine.runBacktest(warmupCandles, ltfCandles, {
          symbol,
          backtestDays,
          warmupDays,
          capital,
          leverage,
          direction,
          smoothingLength,
          useMacdFilter,
          macdFast,
          macdSlow,
          macdSignal,
          tfCombination,
          slType,
          hardSlPercent,
          tpType,
          fees,
          slippage,
          checkInterval,
          debugMode,
          backtestStartTime,
          backtestEndTime
        });

        this.logger.info(`[LAF Backtest] Complete: ${result.totalTrades} trades, ROI: ${result.netRoi.toFixed(2)}%`);

        // ========================================
        // DIAGNOSTIC: Trade Results Logging (SINGLE-RUN)
        // ========================================
        this.logger.info(`[DIAG-SINGLE] RESULTS: ROI=${result.netRoi.toFixed(4)}%, Trades=${result.totalTrades}, Win%=${result.winRate.toFixed(2)}%, MaxDD=${result.maxDrawdown.toFixed(4)}%`);
        if (result.tradeLog && result.tradeLog.length > 0) {
          this.logger.info(`[DIAG-SINGLE] First trade: ${result.tradeLog[0].entryTime} @ ${result.tradeLog[0].entryPrice}`);
          this.logger.info(`[DIAG-SINGLE] Last trade: ${result.tradeLog[result.tradeLog.length-1].entryTime} @ ${result.tradeLog[result.tradeLog.length-1].entryPrice}`);
          result.tradeLog.slice(0, 5).forEach((t, i) => {
            this.logger.info(`[DIAG-SINGLE] Trade ${i}: entry=${t.entryTime}, exit=${t.exitTime}, PnL=${t.netPnlPercent?.toFixed(2) || 'N/A'}%`);
          });
        }
        this.logger.info(`[DIAG-SINGLE] ========== END GOLDEN REFERENCE ==========`);

        // ========================================
        // PERSIST SINGLE BACKTEST RESULT TO DB
        // Enables post-deployment audit and historical tracking
        // ========================================
        try {
          const backtestDB = getBacktestResultsDB(db.getDb());
          const comboKey = `${symbol}|${backtestDays}d|${checkInterval}|${tfCombination}|S${smoothingLength}|MACD${useMacdFilter}|${slType}|${tpType}|F${fees}|SL${slippage}`;
          
          // Create a session for this single backtest
          const sessionId = backtestDB.createSession(
            `Single ${symbol} ${backtestDays}d`,
            [symbol],
            1,
            { symbol, backtestDays, checkInterval, tfCombination, smoothingLength, useMacdFilter, slType, tpType, fees, slippage, direction, capital, leverage }
          );
          
          // Build trade summary (compact version of tradeLog for DB storage)
          const tradeSummary = result.tradeLog ? result.tradeLog.map(t => ({
            id: t.id,
            dir: t.direction,
            entry: t.entryPrice,
            exit: t.exitPrice,
            pnl: t.netPnlPercent,
            reason: t.exitReason,
            entryTime: t.entryTime,
            exitTime: t.exitTime
          })) : [];
          
          // Save the result
          backtestDB.addResult({
            sessionId,
            symbol,
            comboKey,
            smoothingLength,
            useMacdFilter,
            tfCombination,
            slType,
            tpType,
            backtestDays,
            checkInterval,
            fees,
            slippage,
            netRoi: result.netRoi,
            totalTrades: result.totalTrades,
            winRate: result.winRate,
            maxDrawdown: result.maxDrawdown,
            profitFactor: result.profitFactor,
            avgTradePercent: result.avgTradePercent,
            tradesPerDay: result.tradesPerDay,
            btStart: backtestStartTime,
            btEnd: backtestEndTime,
            tradeSummaryJson: JSON.stringify(tradeSummary)
          } as BacktestResult);
          
          // Mark session as completed
          backtestDB.completeSession(sessionId, 1);
          
          this.logger.info(`[LAF Backtest] Result saved to DB: session=${sessionId}`);
        } catch (dbErr: any) {
          // Non-fatal: log but don't fail the backtest response
          this.logger.warn(`[LAF Backtest] Failed to save result to DB: ${dbErr.message}`);
        }

        // Build candle data for UI transparency (same as multi-option)
        // NO LIMIT - send all candles for proper validation
        const mappedLtfCandles = ltfCandles.map((c, i) => ({
          index: i,
          timestamp: c.timestamp,
          timeISO: new Date(c.timestamp).toISOString(),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          source: 'native' as const
        }));
        
        const candleData = {
          ltf: {
            timeframe: checkInterval,
            candles: mappedLtfCandles,
            total: ltfCandles.length,
            // Store in timeframe-specific slot for consistency with multi-option
            tf3m: checkInterval === '3m' ? { candles: mappedLtfCandles, total: ltfCandles.length } : { candles: [], total: 0 },
            tf15m: checkInterval === '15m' ? { candles: mappedLtfCandles, total: ltfCandles.length } : { candles: [], total: 0 },
            tf1h: checkInterval === '1h' ? { candles: mappedLtfCandles, total: ltfCandles.length } : { candles: [], total: 0 }
          },
          warmup: {
            tf1h: warmupCandles.tf1h.map((c, i) => ({
              index: i,
              timestamp: c.timestamp,
              timeISO: new Date(c.timestamp).toISOString(),
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              source: 'native' as const
            })),
            tf4h: warmupCandles.tf4h.map((c, i) => ({
              index: i,
              timestamp: c.timestamp,
              timeISO: new Date(c.timestamp).toISOString(),
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              source: 'native' as const
            })),
            tf1d: warmupCandles.tf1d.map((c, i) => ({
              index: i,
              timestamp: c.timestamp,
              timeISO: new Date(c.timestamp).toISOString(),
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              source: 'native' as const
            }))
          }
        };

        res.json({
          ...result,
          metadata,
          candleDataNew: candleData
        });
      } catch (error: any) {
        this.logger.error('[LAF Backtest] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // ========================================
    // DIAGNOSTIC: Isolated Engine Ground Truth Test
    // This endpoint calls the engine with explicit parameters to establish ground truth
    // ========================================
    this.app.post('/api/backtest/confluence/laf/ground-truth', async (req, res) => {
      try {
        const {
          symbol = 'XRPUSDT',
          marketType = 'futures',
          backtestDays = 3,
          capital = 1000,
          leverage = 10,
          direction = 'long',
          smoothingLength = 4,
          useMacdFilter = false,
          macdFast = 12,
          macdSlow = 26,
          macdSignal = 9,
          tfCombination = '1h+4h+1d',
          slType = 'atr2x',
          hardSlPercent = 3.0,
          tpType = 'none',
          fees = 0.04,
          slippage = 0.02,
          checkInterval = '15m'
        } = req.body;

        this.logger.info(`[GROUND-TRUTH] ========== ISOLATED ENGINE TEST ==========`);
        this.logger.info(`[GROUND-TRUTH] Starting for ${symbol}, ${backtestDays}D, Check: ${checkInterval}`);

        const { ConfluenceBacktestEngineLAF } = await import('./backtest/ConfluenceBacktestEngineLAF');
        const { CandleCacheService } = await import('./backtest/CandleCacheService');
        
        const engine = new ConfluenceBacktestEngineLAF();

        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        const ccxtSymbol = symbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
        const fetchOHLCV = async (sym: string, tf: string, since?: number, limit?: number) => {
          return manager.getExchange().fetchOHLCV(ccxtSymbol, tf, since, limit);
        };

        const cacheService = new CandleCacheService(db, fetchOHLCV);

        // Fetch candles with explicit logging
        const { warmupCandles, ltfCandles, backtestStartTime, backtestEndTime, metadata } = await cacheService.preCacheForBacktest(
          symbol,
          backtestDays,
          60,
          checkInterval as '3m' | '15m' | '1h'
        );

        const comboKey = `${symbol}|${backtestDays}d|${checkInterval}|${tfCombination}|S${smoothingLength}|MACD${useMacdFilter}|${slType}|${tpType}|F${fees}|SL${slippage}`;
        
        this.logger.info(`[GROUND-TRUTH] comboKey: ${comboKey}`);
        this.logger.info(`[GROUND-TRUTH] btStart: ${backtestStartTime} (${new Date(backtestStartTime).toISOString()})`);
        this.logger.info(`[GROUND-TRUTH] btEnd: ${backtestEndTime} (${new Date(backtestEndTime).toISOString()})`);
        this.logger.info(`[GROUND-TRUTH] warmup 1h: ${warmupCandles.tf1h.length}, 4h: ${warmupCandles.tf4h.length}, 1d: ${warmupCandles.tf1d.length}`);
        this.logger.info(`[GROUND-TRUTH] LTF candles: ${ltfCandles.length}`);
        if (ltfCandles.length > 0) {
          this.logger.info(`[GROUND-TRUTH] LTF first: ${ltfCandles[0].timestamp} (${new Date(ltfCandles[0].timestamp).toISOString()})`);
          this.logger.info(`[GROUND-TRUTH] LTF last: ${ltfCandles[ltfCandles.length-1].timestamp} (${new Date(ltfCandles[ltfCandles.length-1].timestamp).toISOString()})`);
        }

        // Run engine directly - this is the ground truth
        const result = engine.runBacktest(warmupCandles, ltfCandles, {
          symbol,
          backtestDays,
          warmupDays: 60,
          capital,
          leverage,
          direction,
          smoothingLength,
          useMacdFilter,
          macdFast,
          macdSlow,
          macdSignal,
          tfCombination,
          slType,
          hardSlPercent,
          tpType,
          fees,
          slippage,
          checkInterval,
          debugMode: false,
          backtestStartTime,
          backtestEndTime
        });

        this.logger.info(`[GROUND-TRUTH] RESULTS: ROI=${result.netRoi.toFixed(4)}%, Trades=${result.totalTrades}, Win%=${result.winRate.toFixed(2)}%, MaxDD=${result.maxDrawdown.toFixed(4)}%`);
        if (result.tradeLog && result.tradeLog.length > 0) {
          this.logger.info(`[GROUND-TRUTH] First trade: ${result.tradeLog[0].entryTime} @ ${result.tradeLog[0].entryPrice}`);
          this.logger.info(`[GROUND-TRUTH] Last trade: ${result.tradeLog[result.tradeLog.length-1].entryTime} @ ${result.tradeLog[result.tradeLog.length-1].entryPrice}`);
          result.tradeLog.slice(0, 5).forEach((t, i) => {
            this.logger.info(`[GROUND-TRUTH] Trade ${i}: entry=${t.entryTime}, exit=${t.exitTime}, PnL=${t.netPnlPercent?.toFixed(2) || 'N/A'}%`);
          });
        }
        this.logger.info(`[GROUND-TRUTH] ========== END ISOLATED ENGINE TEST ==========`);

        res.json({
          comboKey,
          btStart: backtestStartTime,
          btStartISO: new Date(backtestStartTime).toISOString(),
          btEnd: backtestEndTime,
          btEndISO: new Date(backtestEndTime).toISOString(),
          warmupCounts: {
            tf1h: warmupCandles.tf1h.length,
            tf4h: warmupCandles.tf4h.length,
            tf1d: warmupCandles.tf1d.length
          },
          ltfCandleCount: ltfCandles.length,
          ltfFirst: ltfCandles.length > 0 ? new Date(ltfCandles[0].timestamp).toISOString() : null,
          ltfLast: ltfCandles.length > 0 ? new Date(ltfCandles[ltfCandles.length-1].timestamp).toISOString() : null,
          results: {
            netRoi: result.netRoi,
            totalTrades: result.totalTrades,
            winRate: result.winRate,
            maxDrawdown: result.maxDrawdown,
            profitFactor: result.profitFactor
          },
          trades: result.tradeLog.map(t => ({
            entryTime: t.entryTime,
            exitTime: t.exitTime,
            entryPrice: t.entryPrice,
            exitPrice: t.exitPrice,
            netPnlPercent: t.netPnlPercent
          }))
        });
      } catch (error: any) {
        this.logger.error('[GROUND-TRUTH] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // LAF Confluence Multi-Option Testing endpoint - DATABASE-BACKED for scalability
    this.app.post('/api/backtest/confluence/laf/multi', async (req, res) => {
      try {
        const {
          symbol,
          symbols = [],  // NEW: Support multiple symbols
          marketType = 'futures',
          capital = 1000,
          leverage = 10,
          direction = 'long',
          warmupDays = 60,
          // Options to test
          testSmoothingLengths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
          testMacdOptions = [true, false],
          testTfCombinations = ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'],
          testSlTypes = ['atr1x', 'atr2x', 'atr3x', 'none'],
          testTpTypes = ['none', '2x', '3x', '4x', '5x'],
          testPeriods = [1, 3, 7, 30],
          testCheckIntervals = ['1h'],
          // Fixed params
          macdFast = 12,
          macdSlow = 26,
          macdSignal = 9,
          hardSlPercent = 3.0,
          fees = 0.04,
          slippage = 0.02
        } = req.body;

        // Support single symbol or array of symbols
        const symbolsToTest = symbols.length > 0 ? symbols : (symbol ? [symbol] : []);
        if (symbolsToTest.length === 0) {
          return res.status(400).json({ error: 'Symbol or symbols array is required' });
        }

        const combosPerSymbol = testSmoothingLengths.length * testMacdOptions.length * 
          testTfCombinations.length * testSlTypes.length * testTpTypes.length * 
          testPeriods.length * testCheckIntervals.length;
        const totalCombos = combosPerSymbol * symbolsToTest.length;
        
        this.logger.info(`[LAF Multi-Test] Starting for ${symbolsToTest.length} symbol(s) - ${totalCombos} total combinations`);
        this.logger.info(`[LAF Multi-Test] MACD Options received: ${JSON.stringify(testMacdOptions)}`);
        this.logger.info(`[LAF Multi-Test] TF Combinations received: ${JSON.stringify(testTfCombinations)}`);

        const { ConfluenceBacktestEngineLAF } = await import('./backtest/ConfluenceBacktestEngineLAF');
        const { CandleCacheService } = await import('./backtest/CandleCacheService');

        const manager = this.exchangeManagers.get('binance');
        if (!manager) {
          return res.status(503).json({ error: 'No exchange manager available' });
        }

        // ========================================
        // DATABASE-BACKED STORAGE: Create session
        // ========================================
        const backtestDB = getBacktestResultsDB(db.getDb());
        const sessionId = backtestDB.createSession(
          `Multi-test ${symbolsToTest.join(',')}`,
          symbolsToTest,
          totalCombos,
          { testSmoothingLengths, testMacdOptions, testTfCombinations, testSlTypes, testTpTypes, testPeriods, testCheckIntervals, fees, slippage }
        );
        this.logger.info(`[LAF Multi-Test] Created DB session: ${sessionId}`);

        const startTime = Date.now();
        let completedCount = 0;
        const BATCH_SIZE = 50;  // Write to DB in batches for performance
        let resultBatch: BacktestResult[] = [];
        
        // ========================================
        // CRITICAL FIX: Dynamic Warmup for Multi-Period Tests
        // For each period, warmup must end EXACTLY at that period's BT_START
        // We need to fetch warmup that covers ALL periods (max to min)
        // ========================================
        
        // Calculate period boundaries first
        const minPeriod = Math.min(...testPeriods);
        const maxPeriod = Math.max(...testPeriods);
        const HOUR_MS = 60 * 60 * 1000;
        const DAY_MS = 24 * 60 * 60 * 1000;
        
        // For multi-period tests, we need extended warmup data
        // Max period has earliest BT_START, min period has latest BT_START
        // We need warmup that ends at the LATEST BT_START (min period)
        const periodGapDays = maxPeriod - minPeriod; // Days between max and min period BT_STARTs
        
        this.logger.info(`[LAF Multi-Test] Period gap: ${periodGapDays} days (max=${maxPeriod}d, min=${minPeriod}d)`);
        
        // Helper: Slice warmup candles for a specific period's BT_START
        // Returns exactly 60 candles ending just before periodBtStart
        const sliceWarmupForPeriod = (
          warmup: { tf1h: any[]; tf4h: any[]; tf1d: any[] },
          periodBtStart: number
        ) => {
          // Filter to candles BEFORE this period's BT_START, then take last 60
          const tf1h = warmup.tf1h.filter(c => c.timestamp < periodBtStart).slice(-60);
          const tf4h = warmup.tf4h.filter(c => c.timestamp < periodBtStart).slice(-60);
          const tf1d = warmup.tf1d.filter(c => c.timestamp < periodBtStart).slice(-60);
          return { tf1h, tf4h, tf1d };
        };
        
        // Helper: Slice LTF candles for a specific period
        // LTF candles should ONLY be from BT_START to BT_END (no warmup contamination)
        const sliceLTFForPeriod = (
          allLtfCandles: any[],
          periodBtStart: number,
          periodBtEnd: number
        ) => {
          return allLtfCandles.filter(c => c.timestamp >= periodBtStart && c.timestamp <= periodBtEnd);
        };

        // Store metadata from first interval for response
        let responseMetadata: any = null;
        // Store ALL LTF candles for each interval (not just first one)
        let responseCandleData: any = {
          ltf: {
            timeframe: testCheckIntervals[0], // Primary timeframe
            candles: [] as any[],
            total: 0,
            // Store ALL intervals' candles for UI validation
            tf3m: { candles: [] as any[], total: 0 },
            tf15m: { candles: [] as any[], total: 0 },
            tf1h: { candles: [] as any[], total: 0 }
          },
          warmup: {
            tf1h: [] as any[],
            tf4h: [] as any[],
            tf1d: [] as any[]
          },
          // NEW: Warmup data per period for UI display
          warmupByPeriod: {} as Record<number, {
            tf1h: any[];
            tf4h: any[];
            tf1d: any[];
            btStart: number;
            btStartISO: string;
          }>,
          // Store configured periods for UI
          configuredPeriods: testPeriods
        };

        // ========================================
        // MULTI-SYMBOL LOOP: Process each symbol
        // ========================================
        for (const currentSymbol of symbolsToTest) {
          this.logger.info(`[LAF Multi-Test] Processing symbol: ${currentSymbol} (${symbolsToTest.indexOf(currentSymbol) + 1}/${symbolsToTest.length})`);

          const ccxtSymbol = currentSymbol.replace(/USDT$/, '/USDT') + (marketType === 'futures' ? ':USDT' : '');
          const fetchOHLCV = async (sym: string, tf: string, since?: number, limit?: number) => {
            return manager.getExchange().fetchOHLCV(ccxtSymbol, tf, since, limit);
          };

          const { CandleCacheService } = await import('./backtest/CandleCacheService');
          const cacheService = new CandleCacheService(db, fetchOHLCV);
          const engine = new ConfluenceBacktestEngineLAF();

          // Calculate the LATEST period's BT_START (smallest period = latest start)
          const latestPeriodBtStart = cacheService.calculateBTStart(minPeriod);
          
          for (const checkInterval of testCheckIntervals) {
            this.logger.info(`[LAF Multi-Test] ${currentSymbol} - Fetching candles for interval ${checkInterval}, ${maxPeriod}D backtest...`);
            
            // Fetch candles specifically for THIS interval
            const { warmupCandles, ltfCandles, backtestStartTime: maxPeriodStartTime, backtestEndTime, metadata } = await cacheService.preCacheForBacktest(
              currentSymbol,
            maxPeriod,
            60, // Base 60 native HTF candles for warmup
            checkInterval as '3m' | '15m' | '1h',
            latestPeriodBtStart // Extended warmup end: covers gap to smallest period
          );

          // Store first interval's metadata for response
          if (!responseMetadata) {
            responseMetadata = metadata;
            // Store warmup candles (same for all intervals)
            responseCandleData.warmup = {
              tf1h: warmupCandles.tf1h.map((c: any, i: number) => ({
                index: i, timestamp: c.timestamp, timeISO: new Date(c.timestamp).toISOString(),
                open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, source: 'native' as const
              })),
              tf4h: warmupCandles.tf4h.map((c: any, i: number) => ({
                index: i, timestamp: c.timestamp, timeISO: new Date(c.timestamp).toISOString(),
                open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, source: 'native' as const
              })),
              tf1d: warmupCandles.tf1d.map((c: any, i: number) => ({
                index: i, timestamp: c.timestamp, timeISO: new Date(c.timestamp).toISOString(),
                open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, source: 'native' as const
              }))
            };
          }

          this.logger.info(`[LAF Multi-Test] Interval ${checkInterval}: Warmup 1h=${warmupCandles.tf1h.length}, 4h=${warmupCandles.tf4h.length}, 1d=${warmupCandles.tf1d.length}, LTF=${ltfCandles.length}`);

          if (ltfCandles.length < 10) {
            this.logger.warn(`[LAF Multi-Test] Skipping interval ${checkInterval}: insufficient candles (${ltfCandles.length})`);
            continue;
          }

          // MEMORY OPTIMIZATION: Only store first/last 50 candles for UI preview (not all)
          const candleLimit = 50;
          const firstCandles = ltfCandles.slice(0, candleLimit);
          const lastCandles = ltfCandles.slice(-candleLimit);
          const mappedCandles = [
            ...firstCandles.map((c: any, i: number) => ({
              index: i, timestamp: c.timestamp, timeISO: new Date(c.timestamp).toISOString(),
              open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, source: 'native' as const
            })),
            ...lastCandles.map((c: any, i: number) => ({
              index: ltfCandles.length - candleLimit + i, timestamp: c.timestamp, timeISO: new Date(c.timestamp).toISOString(),
              open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, source: 'native' as const
            }))
          ];
          
          // Store in the appropriate timeframe slot (limited for memory)
          if (checkInterval === '3m') {
            responseCandleData.ltf.tf3m = { candles: mappedCandles, total: ltfCandles.length };
          } else if (checkInterval === '15m') {
            responseCandleData.ltf.tf15m = { candles: mappedCandles, total: ltfCandles.length };
          } else if (checkInterval === '1h') {
            responseCandleData.ltf.tf1h = { candles: mappedCandles, total: ltfCandles.length };
          }
          
          // Set primary timeframe candles (first interval processed)
          if (responseCandleData.ltf.candles.length === 0) {
            responseCandleData.ltf.timeframe = checkInterval;
            responseCandleData.ltf.candles = mappedCandles;
            responseCandleData.ltf.total = ltfCandles.length;
          }

          // Freeze btEnd for this interval batch
          const frozenBtEnd = backtestEndTime;
          this.logger.info(`[LAF Multi-Test] Interval ${checkInterval}: frozenBtEnd=${new Date(frozenBtEnd).toISOString()}`);

          // Calculate period start times based on this interval's maxPeriodStartTime
          const periodStartTimes = new Map<number, number>();
          for (const period of testPeriods) {
            const periodStartTime = maxPeriodStartTime + (maxPeriod - period) * DAY_MS;
            periodStartTimes.set(period, periodStartTime);
          }

          // Test all combos for THIS interval with correct LTF candles
          for (const period of testPeriods) {
            const periodBacktestStartTime = periodStartTimes.get(period)!;
            
            // Slice warmup candles for THIS period (exactly 60 candles ending at periodBtStart)
            const periodWarmupCandles = sliceWarmupForPeriod(warmupCandles, periodBacktestStartTime);
            
            // MEMORY OPTIMIZATION: Store only last 10 warmup candles per period (not all 60)
            if (!responseCandleData.warmupByPeriod[period]) {
              const warmupLimit = 10;
              responseCandleData.warmupByPeriod[period] = {
                tf1h: periodWarmupCandles.tf1h.slice(-warmupLimit).map((c: any, i: number) => ({
                  index: periodWarmupCandles.tf1h.length - warmupLimit + i, timestamp: c.timestamp, 
                  timeISO: new Date(c.timestamp).toISOString(),
                  open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume
                })),
                tf4h: periodWarmupCandles.tf4h.slice(-warmupLimit).map((c: any, i: number) => ({
                  index: periodWarmupCandles.tf4h.length - warmupLimit + i, timestamp: c.timestamp,
                  timeISO: new Date(c.timestamp).toISOString(),
                  open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume
                })),
                tf1d: periodWarmupCandles.tf1d.slice(-warmupLimit).map((c: any, i: number) => ({
                  index: periodWarmupCandles.tf1d.length - warmupLimit + i, timestamp: c.timestamp,
                  timeISO: new Date(c.timestamp).toISOString(),
                  open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume
                })),
                btStart: periodBacktestStartTime,
                btStartISO: new Date(periodBacktestStartTime).toISOString()
              };
            }
            
            // Slice LTF candles for THIS specific period (critical fix)
            const periodLtfCandles = sliceLTFForPeriod(ltfCandles, periodBacktestStartTime, frozenBtEnd);
            
            // Calculate expected LTF candle count for this period
            const ltfIntervalMs = checkInterval === '3m' ? 3*60*1000 : checkInterval === '15m' ? 15*60*1000 : 60*60*1000;
            const expectedLtfCount = Math.floor((frozenBtEnd - periodBacktestStartTime) / ltfIntervalMs);
            
            // DATA_DEBUG logging - Enhanced to show all warmup timeframe boundaries
            console.log(`[DATA_DEBUG] ===== Period ${period}d =====`);
            console.log(`[DATA_DEBUG] BT_START: ${new Date(periodBacktestStartTime).toISOString()}, BT_END: ${new Date(frozenBtEnd).toISOString()}`);
            console.log(`[DATA_DEBUG] LTF (${checkInterval}) candles: ${periodLtfCandles.length} / ${expectedLtfCount} expected`);
            
            // Log warmup boundaries for ALL HTF timeframes
            const warmup1hEnd = periodWarmupCandles.tf1h.length > 0 ? periodWarmupCandles.tf1h[periodWarmupCandles.tf1h.length - 1].timestamp : 0;
            const warmup4hEnd = periodWarmupCandles.tf4h.length > 0 ? periodWarmupCandles.tf4h[periodWarmupCandles.tf4h.length - 1].timestamp : 0;
            const warmup1dEnd = periodWarmupCandles.tf1d.length > 0 ? periodWarmupCandles.tf1d[periodWarmupCandles.tf1d.length - 1].timestamp : 0;
            
            console.log(`[DATA_DEBUG] Warmup 1h: ${periodWarmupCandles.tf1h.length} candles, ends ${warmup1hEnd ? new Date(warmup1hEnd).toISOString() : 'N/A'}, valid: ${warmup1hEnd < periodBacktestStartTime}`);
            console.log(`[DATA_DEBUG] Warmup 4h: ${periodWarmupCandles.tf4h.length} candles, ends ${warmup4hEnd ? new Date(warmup4hEnd).toISOString() : 'N/A'}, valid: ${warmup4hEnd < periodBacktestStartTime}`);
            console.log(`[DATA_DEBUG] Warmup 1d: ${periodWarmupCandles.tf1d.length} candles, ends ${warmup1dEnd ? new Date(warmup1dEnd).toISOString() : 'N/A'}, valid: ${warmup1dEnd < periodBacktestStartTime}`);
            
            const firstLtfTs = periodLtfCandles.length > 0 ? periodLtfCandles[0].timestamp : 0;
            const isolationCheckPassed = firstLtfTs >= periodBacktestStartTime;
            console.log(`[DATA_DEBUG] Data isolation: ${isolationCheckPassed ? 'PASS' : 'FAIL'} (first LTF: ${firstLtfTs ? new Date(firstLtfTs).toISOString() : 'N/A'})`);
            
            this.logger.info(`[LAF Multi-Test] ${checkInterval}/${period}D: LTF=${periodLtfCandles.length}/${expectedLtfCount}, WU: 1h=${periodWarmupCandles.tf1h.length}, 4h=${periodWarmupCandles.tf4h.length}, 1d=${periodWarmupCandles.tf1d.length}`);
            
            for (const smoothing of testSmoothingLengths) {
              for (const useMacd of testMacdOptions) {
                for (const tfCombo of testTfCombinations) {
                  for (const slType of testSlTypes) {
                    for (const tpType of testTpTypes) {
                      try {
                        // Use period-sliced LTF candles (correctly sized per period)
                        const result = engine.runBacktestFast(periodWarmupCandles, periodLtfCandles, {
                          symbol: currentSymbol,
                          backtestDays: period,
                          warmupDays,
                          capital,
                          leverage,
                          direction,
                          smoothingLength: smoothing,
                          useMacdFilter: useMacd,
                          macdFast,
                          macdSlow,
                          macdSignal,
                          tfCombination: tfCombo as any,
                          slType: slType as any,
                          hardSlPercent,
                          tpType: tpType as any,
                          fees,
                          slippage,
                          checkInterval: checkInterval as any,
                          backtestStartTime: periodBacktestStartTime,
                          backtestEndTime: frozenBtEnd // Use frozen btEnd for consistency
                        });

                        // Generate deterministic comboKey for traceability (PART A1)
                        const comboKey = `${currentSymbol}|${period}d|${checkInterval}|${tfCombo}|S${smoothing}|MACD${useMacd}|${slType}|${tpType}|F${fees}|SL${slippage}`;
                        
                        // ========================================
                        // DIAGNOSTIC: Golden Reference Logging (MULTI-OPTION)
                        // Only log for specific golden reference combo
                        // ========================================
                        const isGoldenRef = currentSymbol === 'XRPUSDT' && period === 3 && checkInterval === '15m' && 
                                            tfCombo === '1h+4h+1d' && smoothing === 4 && useMacd === false &&
                                            slType === 'atr2x' && tpType === 'none';
                        if (isGoldenRef) {
                          this.logger.info(`[DIAG-MULTI] ========== GOLDEN REFERENCE ==========`);
                          this.logger.info(`[DIAG-MULTI] comboKey: ${comboKey}`);
                          this.logger.info(`[DIAG-MULTI] btStart: ${periodBacktestStartTime} (${new Date(periodBacktestStartTime).toISOString()})`);
                          this.logger.info(`[DIAG-MULTI] btEnd: ${frozenBtEnd} (${new Date(frozenBtEnd).toISOString()})`);
                          this.logger.info(`[DIAG-MULTI] warmup 1h: ${periodWarmupCandles.tf1h.length}, 4h: ${periodWarmupCandles.tf4h.length}, 1d: ${periodWarmupCandles.tf1d.length}`);
                          this.logger.info(`[DIAG-MULTI] LTF candles: ${ltfCandles.length}`);
                          if (ltfCandles.length > 0) {
                            this.logger.info(`[DIAG-MULTI] LTF first: ${ltfCandles[0].timestamp} (${new Date(ltfCandles[0].timestamp).toISOString()})`);
                            this.logger.info(`[DIAG-MULTI] LTF last: ${ltfCandles[ltfCandles.length-1].timestamp} (${new Date(ltfCandles[ltfCandles.length-1].timestamp).toISOString()})`);
                          }
                          this.logger.info(`[DIAG-MULTI] RESULTS: ROI=${result.netRoi.toFixed(4)}%, Trades=${result.totalTrades}, Win%=${result.winRate.toFixed(2)}%`);
                          if (result.tradeLog && result.tradeLog.length > 0) {
                            this.logger.info(`[DIAG-MULTI] First trade: ${result.tradeLog[0].entryTime} @ ${result.tradeLog[0].entryPrice}`);
                            this.logger.info(`[DIAG-MULTI] Last trade: ${result.tradeLog[result.tradeLog.length-1].entryTime} @ ${result.tradeLog[result.tradeLog.length-1].entryPrice}`);
                            result.tradeLog.slice(0, 5).forEach((t: any, i: number) => {
                              this.logger.info(`[DIAG-MULTI] Trade ${i}: entry=${t.entryTime}, exit=${t.exitTime}, PnL=${t.netPnlPercent?.toFixed(2) || 'N/A'}%`);
                            });
                          }
                          this.logger.info(`[DIAG-MULTI] ========== END GOLDEN REFERENCE ==========`);
                        }

                        // ========================================
                        // DATABASE STORAGE: Write result to DB instead of memory
                        // ========================================
                        const dbResult: BacktestResult = {
                          sessionId,
                          symbol: currentSymbol,
                          comboKey,
                          smoothingLength: smoothing,
                          useMacdFilter: useMacd,
                          tfCombination: tfCombo,
                          slType,
                          tpType,
                          backtestDays: period,
                          checkInterval,
                          fees,
                          slippage,
                          netRoi: result.netRoi,
                          totalTrades: result.totalTrades,
                          winRate: result.winRate,
                          maxDrawdown: result.maxDrawdown,
                          profitFactor: result.profitFactor,
                          avgTradePercent: result.avgTradePercent,
                          tradesPerDay: period > 0 ? result.totalTrades / period : 0,
                          btStart: periodBacktestStartTime,
                          btEnd: frozenBtEnd,
                          slHitRate: result.slHitRate,
                          // Store minimal trade summary as JSON
                          tradeSummaryJson: JSON.stringify((result.tradeLog || []).slice(0, 10).map((t: any) => ({
                            id: t.id, dir: t.direction, entry: t.entryTime, exit: t.exitTime, pnl: t.netPnlPercent
                          })))
                        };

                        // Add to batch
                        resultBatch.push(dbResult);
                        completedCount++;

                        // Write batch to DB when full (prevents memory buildup)
                        if (resultBatch.length >= BATCH_SIZE) {
                          backtestDB.addResultsBatch(resultBatch);
                          resultBatch = [];  // Clear batch
                          // Log progress every 500 results
                          if (completedCount % 500 === 0) {
                            this.logger.info(`[LAF Multi-Test] Progress: ${completedCount}/${totalCombos} (${((completedCount/totalCombos)*100).toFixed(1)}%)`);
                          }
                        }
                      } catch (err) {
                        // Skip failed combinations
                      }
                    }
                  }
                }
              }
            }
          }
        }  // End of checkInterval loop
        }  // End of symbol loop

        // ========================================
        // FLUSH REMAINING BATCH & COMPLETE SESSION
        // ========================================
        if (resultBatch.length > 0) {
          backtestDB.addResultsBatch(resultBatch);
          resultBatch = [];
        }
        backtestDB.completeSession(sessionId, completedCount);

        // ========================================
        // QUERY ALL RESULTS FROM DATABASE, COMPUTE RISKSCORE, THEN SORT
        // FIX: Previously pre-filtered by netRoi which defeated risk-adjusted scoring
        // ========================================
        const { computeRiskScore, applyTop3Penalties, buildStrategyMeta, computeMarketContextFromCandles, formatMarketContextHeader, passesStrategyRiskFilters } = await import('./backtest/RiskAdjustedScoring');
        
        // Compute market context from warmup 1h candles for risk scoring
        const warmup1hForContext = responseCandleData.warmup.tf1h.slice(-24).map((c: any) => ({
          timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume
        }));
        const marketContext = warmup1hForContext.length >= 2 
          ? computeMarketContextFromCandles(warmup1hForContext)
          : { volatility: 0, trendStrength: 0, regime: 'NORMAL' as const, trend: 'FLAT' as const };
        const { header: marketContextHeader, recommendation: marketContextRecommendation } = formatMarketContextHeader(marketContext);
        
        // Get ALL results to compute riskScore properly before sorting
        const allResults = backtestDB.getAllResults(sessionId);
        
        // Compute riskScore for ALL results
        const scoredResults = allResults.map(r => {
          const slEnabled = r.slType !== 'none';
          const strategyMeta = buildStrategyMeta({
            tfCombination: r.tfCombination,
            checkInterval: r.checkInterval,
            slType: r.slType
          });
          const rawBreakdown = computeRiskScore(
            { roi: r.netRoi, winRate: r.winRate, maxDrawdown: r.maxDrawdown, slHitRate: r.slHitRate || 0 },
            strategyMeta,
            marketContext
          );
          const riskScoreBreakdown = applyTop3Penalties(rawBreakdown, strategyMeta, marketContext);
          
          return {
            ...r,
            useMacdFilter: !!r.useMacdFilter,
            tradeLog: r.tradeSummaryJson ? JSON.parse(r.tradeSummaryJson) : [],
            decisionPoints: [],
            riskScore: riskScoreBreakdown.finalScore,
            slEnabled,
            regimeFit: riskScoreBreakdown.regimeFit
          };
        });
        
        // Sort ALL results by riskScore descending, THEN take top 25
        scoredResults.sort((a, b) => (b.riskScore || 0) - (a.riskScore || 0));
        
        // ========================================
        // RISK FILTERS: Reject unsafe strategies before selection
        // Filters: winRate >= 60%, maxConsecLosses <= 3, tradesPerDay <= 3, ROI > 0, maxDD <= 10%
        // ========================================
        const safeResults = scoredResults.filter(r => {
          const filterResult = passesStrategyRiskFilters({
            winRate: r.winRate,
            netRoi: r.netRoi,
            totalTrades: r.totalTrades ?? 0,
            backtestDays: r.backtestDays ?? 1,
            maxDrawdown: r.maxDrawdown,
            tradeLog: r.tradeLog || [],
          });
          return filterResult.passed;
        });
        this.logger.info(`[LAF Multi-Test] Risk filters: ${safeResults.length}/${scoredResults.length} strategies passed`);
        const topCombos = safeResults.slice(0, 25);

        // Get best combo per period (from DB)
        const topByPeriod = backtestDB.getTopResultsByPeriod(sessionId, 1);
        const periodResults = testPeriods.map(period => {
          const periodTop = topByPeriod.get(period);
          return {
            period,
            topCombo: periodTop && periodTop[0] ? {
              ...periodTop[0],
              useMacdFilter: !!periodTop[0].useMacdFilter,
              tradeLog: periodTop[0].tradeSummaryJson ? JSON.parse(periodTop[0].tradeSummaryJson) : []
            } : null
          };
        }).filter(r => r.topCombo);

        // Get best per symbol (for multi-symbol tests)
        const bestPerSymbol = backtestDB.getBestPerSymbol(sessionId).map(r => ({
          ...r,
          useMacdFilter: !!r.useMacdFilter,
          tradeLog: r.tradeSummaryJson ? JSON.parse(r.tradeSummaryJson) : []
        }));

        const executionTimeMs = Date.now() - startTime;

        this.logger.info(`[LAF Multi-Test] Complete: ${completedCount} combos in ${executionTimeMs}ms (session: ${sessionId})`);
        
        // Use candle data built during interval loop (already stored in responseCandleData)
        const candleData = responseCandleData || {
          ltf: { timeframe: '1h', candles: [], total: 0 },
          warmup: { tf1h: [], tf4h: [], tf1d: [] }
        };
        
        res.json({
          sessionId,  // NEW: Return session ID for future queries
          symbols: symbolsToTest,
          totalCombinations: totalCombos,
          testedCombinations: completedCount,
          executionTimeMs,
          topCombos,
          periodResults,
          bestPerSymbol,  // NEW: Best result per symbol
          lookaheadFree: true,
          // Market context for risk scoring display
          marketContext,
          marketContextHeader,
          marketContextRecommendation,
          // New: candle fetch metadata for UI transparency
          metadata: responseMetadata,
          candleData
        });
      } catch (error: any) {
        this.logger.error('[LAF Multi-Test] Error:', error);
        // Try to mark session as failed if it exists
        try {
          const backtestDB = getBacktestResultsDB(db.getDb());
          // Session ID might not exist if error was early
        } catch (e) {}
        res.status(500).json({ error: error.message });
      }
    });

    // ========================================
    // BACKTEST SESSION MANAGEMENT ENDPOINTS
    // ========================================
    
    // Get all backtest sessions
    this.app.get('/api/backtest/sessions', async (req, res) => {
      try {
        const backtestDB = getBacktestResultsDB(db.getDb());
        const limit = parseInt(req.query.limit as string) || 50;
        const sessions = backtestDB.getSessions(limit);
        res.json({ sessions });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get session details and top results
    this.app.get('/api/backtest/sessions/:sessionId', async (req, res) => {
      try {
        const backtestDB = getBacktestResultsDB(db.getDb());
        const { sessionId } = req.params;
        const limit = parseInt(req.query.limit as string) || 10;
        
        const session = backtestDB.getSession(sessionId);
        if (!session) {
          return res.status(404).json({ error: 'Session not found' });
        }
        
        const topResults = backtestDB.getTopResults(sessionId, limit);
        const progress = backtestDB.getProgress(sessionId);
        
        res.json({ session, topResults, progress });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get top results per symbol for a session
    this.app.get('/api/backtest/sessions/:sessionId/by-symbol', async (req, res) => {
      try {
        const backtestDB = getBacktestResultsDB(db.getDb());
        const { sessionId } = req.params;
        const topN = parseInt(req.query.topN as string) || 3;
        
        const resultsBySymbol = backtestDB.getTopResultsPerSymbol(sessionId, topN);
        const results: Record<string, any[]> = {};
        resultsBySymbol.forEach((v, k) => { results[k] = v; });
        
        res.json({ sessionId, resultsBySymbol: results });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Delete a session and its results
    this.app.delete('/api/backtest/sessions/:sessionId', async (req, res) => {
      try {
        const backtestDB = getBacktestResultsDB(db.getDb());
        const { sessionId } = req.params;
        backtestDB.deleteSession(sessionId);
        res.json({ success: true, message: `Session ${sessionId} deleted` });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Cleanup old sessions
    this.app.post('/api/backtest/sessions/cleanup', async (req, res) => {
      try {
        const backtestDB = getBacktestResultsDB(db.getDb());
        const daysToKeep = parseInt(req.body.daysToKeep) || 7;
        const deleted = backtestDB.cleanupOldSessions(daysToKeep);
        res.json({ success: true, deletedSessions: deleted });
      } catch (error: any) {
        res.status(500).json({ error: error.message });
      }
    });

    // Create Confluence Soldier endpoint
    this.app.post('/api/soldiers/confluence/create', async (req, res) => {
      try {
        const config = req.body;

        // Validate required fields
        if (!config.symbol || !config.accountId) {
          return res.status(400).json({ error: 'Missing required fields: symbol, accountId' });
        }

        // Validate soldier name format if provided
        if (config.name) {
          const namePattern = /^[A-Z]{2,}_[A-Z]{3}_\d+X_[A-Z]{2}_\d{6}_\d{2}_[A-Z]{2}$/;
          if (!namePattern.test(config.name)) {
            return res.status(400).json({ 
              error: 'Invalid soldier name format. Expected: XX_XXX_XXX_XX_XXXXXX_XX_XX' 
            });
          }
        }

        this.logger.info(`[Confluence] Creating soldier for ${config.symbol}`);
        this.logger.info(`[Confluence] Received config: smoothingLength=${config.smoothingLength}, checkInterval=${config.checkInterval}, htfTimeframe=${config.htfTimeframe}, enableMacdFilter=${config.enableMacdFilter}`);

        // Generate unique soldier ID for Confluence
        const soldierId = config.name || `CF_${config.symbol}_${Date.now()}`;

        // Prevent accidental overwrite when a user reuses the same config.name
        // Database save uses upsert semantics, so we must guard here for "create".
        const existing = db.getSoldier(soldierId);
        if (existing) {
          return res.status(409).json({
            error: `A Confluence soldier with id/name '${soldierId}' already exists. Please change the soldier name (use Auto-Generate) and deploy again.`
          });
        }

        // Build Confluence soldier config
        const soldierConfig = {
          id: soldierId,
          name: config.name || soldierId,
          symbol: config.symbol.toUpperCase(),
          accountId: config.accountId,
          mode: config.mode || 'paper',
          status: 'active' as const,
          strategyType: 'confluence' as const,
          direction: config.direction || 'long',
          capital: config.capital || 1000,
          initialCapital: config.capital || 1000,
          equity: config.capital || 1000,
          leverage: config.leverage || 10,
          timeframe: config.checkInterval || config.ltfTimeframe || '3m',
          marketType: config.marketType || 'Futures USD-M',
          reinvestmentRate: config.reinvestmentRate ?? 0.5,
          profitGoal: config.profitGoal || 0,
          position: 'flat' as const,
          entryPrice: null,
          entryTime: null,
          entryCandleTimestamp: null,
          totalTrades: 0,
          winningTrades: 0,
          profitLocked: 0,
          createdAt: new Date().toISOString(),
          // MA state fields (required by SoldierConfig but not used for Confluence)
          lastProcessedCandleTimestamp: null,
          prevFastMA: null,
          prevSlowMA: null,
          currentFastMA: null,
          currentSlowMA: null,
          autoOptimize: config.autoOptimize ?? false,
          autoOptimizeBacktestDays: config.backtestDays || 7,
          optimizationFrequency: config.optimizationFrequency || 'never',
          reoptimizeCount: 0,
          // Confluence-specific state
          confluenceState: {
            smoothingLength: config.smoothingLength ?? 5,
            haSmoothingMethod: config.haSmoothingMethod || 'EMA',
            useMacdFilter: config.enableMacdFilter ?? config.useMacdFilter ?? false,
            macdFast: config.macdFast || 12,
            macdSlow: config.macdSlow || 26,
            macdSignal: config.macdSignal || 9,
            // Timeframes - use nullish coalescing to preserve null values
            ltfTimeframe: config.ltfTimeframe ?? null,
            mtfTimeframe: config.mtfTimeframe ?? null,
            htfTimeframe: config.htfTimeframe ?? '1d',
            checkInterval: config.checkInterval ?? '3m',
            // Store tfCombination for display - build from individual TFs if not provided
            tfCombination: config.tfCombination || (() => {
              const tfs = [config.ltfTimeframe, config.mtfTimeframe, config.htfTimeframe].filter(Boolean);
              return tfs.length > 0 ? tfs.join('+') : config.htfTimeframe || '1d';
            })(),
            // ATR settings
            atrPeriod: config.atrPeriod || 14,
            slType: config.slType || 'atr2x',
            tpType: config.tpType || 'none',
            slMultiplier: config.slMultiplier || 1.5,
            tpMultiplier: config.tpMultiplier || 3.0,
            // Filters
            useAdxFilter: config.useAdxFilter ?? false,
            adxThreshold: config.adxThreshold || 25,
            useAtrSlTp: config.useAtrSlTp ?? true,
            enableConfluenceConfirmation: config.enableConfluenceConfirmation ?? true,
            maxTradeDurationHours: config.maxTradeDurationHours || null,
            // TF state
            tf1h: null,
            tf4h: null,
            tf1d: null,
            lastCheckTimestamp: null,
            isNewSoldier: true,
            // Required properties - use checkInterval config, not ltfTimeframe
            checkIntervalTf: config.checkInterval || '1h',
            hardSlPercent: config.hardSlPercent || 3
          },
          // Backtest reference
          backtestReference: {
            backtestDays: config.backtestDays || null,
            backtestNetRoi: config.backtestNetRoi || null,
            backtestWinRate: config.backtestWinRate || null
          },
          // Original BT Configuration - stores EXACT parameters from manual backtest for ReBackTest consistency
          originalBTConfig: config.originalBTConfig || {
            testPeriods: config.testPeriods || [config.backtestDays || 7],
            testTfCombinations: config.testTfCombinations || ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'],
            testCheckIntervals: config.testCheckIntervals || [config.checkInterval || '1h'],
            testSlTypes: config.testSlTypes || ['atr1x', 'atr2x', 'atr3x', 'none'],
            testTpTypes: config.testTpTypes || ['none', '2x', '3x', '4x', '5x'],
            testSmoothingLengths: config.testSmoothingLengths || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
            testMacdOptions: config.testMacdOptions || [true, false],
            fees: config.fees ?? 0.04,
            slippage: config.slippage ?? 0.02,
            createdAt: Date.now(),
            source: config.originalBTConfig ? config.originalBTConfig.source : 'deployment_modal'
          },
          // Recent Backtest Entries - last 5 entry signals from backtest for early entry detection
          // Allows bypassing Trend Start Guard when current price is within ±1% of recent backtest entry
          recentBacktestEntries: config.recentBacktestEntries || [],
          strategy: {
            maType: 'SMA' as const,
            fast: 0,
            slow: 0
          },
          tradeLog: [],
          signalLog: []
        };

        // Save to database
        db.saveSoldier(soldierConfig);

        // Register with soldier monitor for processing
        if (this.soldierMonitor) {
          await this.soldierMonitor.addSoldier(soldierConfig);
        }

        this.logger.info(`[Confluence] Created soldier: ${soldierId}`);

        res.json({
          success: true,
          soldierId,
          name: soldierConfig.name,
          message: `Confluence soldier created for ${config.symbol}`
        });
      } catch (error: any) {
        this.logger.error('[Confluence Create] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Confluence Soldier Details
    this.app.get('/api/soldiers/confluence/:id', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);

        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Calculate performance metrics
        const tradeLog = soldier.tradeLog || [];
        const wins = tradeLog.filter((t: any) => t.netPnlPercent > 0);
        const losses = tradeLog.filter((t: any) => t.netPnlPercent <= 0);

        let maxDrawdown = 0;
        let peak = soldier.initialCapital || soldier.capital;
        let equity = soldier.initialCapital || soldier.capital;
        const equityCurve: { timestamp: number; equity: number }[] = [];

        for (const trade of tradeLog) {
          equity += (trade.netPnlPercent / 100) * equity;
          equityCurve.push({ timestamp: trade.exitTimestamp, equity });
          if (equity > peak) peak = equity;
          const dd = ((peak - equity) / peak) * 100;
          if (dd > maxDrawdown) maxDrawdown = dd;
        }

        const grossWin = wins.reduce((sum: number, t: any) => sum + t.netPnlPercent, 0);
        const grossLoss = Math.abs(losses.reduce((sum: number, t: any) => sum + t.netPnlPercent, 0));

        const performance = {
          currentEquity: soldier.equity,
          startingCapital: soldier.initialCapital || soldier.capital,
          livePnl: soldier.equity - (soldier.initialCapital || soldier.capital),
          livePnlPercent: ((soldier.equity - (soldier.initialCapital || soldier.capital)) / (soldier.initialCapital || soldier.capital)) * 100,
          totalTrades: tradeLog.length,
          winningTrades: wins.length,
          losingTrades: losses.length,
          winRate: tradeLog.length > 0 ? (wins.length / tradeLog.length) * 100 : 0,
          maxDrawdown,
          profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
          avgWinPercent: wins.length > 0 ? grossWin / wins.length : 0,
          avgLossPercent: losses.length > 0 ? grossLoss / losses.length : 0,
          avgHoldingTimeHours: tradeLog.length > 0 ? tradeLog.reduce((s: number, t: any) => s + (t.holdingPeriodMs || 0) / 3600000, 0) / tradeLog.length : 0,
          equityCurve
        };

        res.json({ soldier, performance });
      } catch (error: any) {
        this.logger.error('[Confluence Get] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Confluence Soldier Trades
    this.app.get('/api/soldiers/confluence/:id/trades', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);

        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Get trade log from soldier (already loaded from DB)
        const tradeLog = soldier.tradeLog || [];
        
        // Transform to frontend format
        const trades = tradeLog.map((t: any, idx: number) => ({
          id: t.id || idx + 1,
          source: t.source?.toLowerCase() || (soldier.mode === 'live' ? 'live' : 'paper'),
          symbol: soldier.symbol,
          entryTime: t.entryTimestamp || new Date(t.entryTime).getTime(),
          exitTime: t.exitTimestamp || (t.exitTime ? new Date(t.exitTime).getTime() : null),
          direction: t.direction,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          fees: t.totalFees || ((t.entryFees || 0) + (t.exitFees || 0)),
          netPnl: t.pnlDollar || 0,
          netPnlPercent: t.pnlPercent || t.netPnlPercent || 0,
          reinvestPercent: 0,
          exitReason: t.exitReason || 'N/A',
          balanceAfter: t.balanceAfter
        }));

        res.json({ trades });
      } catch (error: any) {
        this.logger.error('[Confluence Trades] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Confluence Soldier Signals
    this.app.get('/api/soldiers/confluence/:id/signals', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);

        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Get signal log from soldier (already loaded from DB)
        const signalLog = soldier.signalLog || [];
        
        // Transform to frontend format
        const signals = signalLog.map((s: any) => ({
          timestamp: s.candleTimestamp || new Date(s.timestamp).getTime(),
          status: s.status || (s.source === 'LIVE' ? 'live' : 'paper'),
          strategy: s.activeStrategy || `Confluence HA${soldier.confluenceState?.smoothingLength || 10}`,
          close: s.candleClose || s.signalPrice || 0,
          position: s.position || 'flat',
          signal: s.action || s.signal || 'none',
          // Include TF state data for Confluence-specific display
          data: s.data || {
            tf1h: soldier.confluenceState?.tf1h || null,
            tf4h: soldier.confluenceState?.tf4h || null,
            tf1d: soldier.confluenceState?.tf1d || null,
            useMacdFilter: soldier.confluenceState?.useMacdFilter || false
          }
        }));

        res.json({ signals });
      } catch (error: any) {
        this.logger.error('[Confluence Signals] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Update Confluence Soldier Config
    this.app.put('/api/soldiers/confluence/:id/config', async (req, res) => {
      try {
        const { id } = req.params;
        const config = req.body || {};
        const soldier = db.getSoldier(id);

        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        if (soldier.strategyType !== 'confluence') {
          return res.status(400).json({ error: 'Soldier is not a Confluence soldier' });
        }

        // Persist scheduling config
        if (typeof config.autoOptimize === 'boolean') soldier.autoOptimize = config.autoOptimize;
        if (typeof config.autoOptimizeBacktestDays === 'number') soldier.autoOptimizeBacktestDays = config.autoOptimizeBacktestDays;
        if (typeof config.optimizationFrequency === 'string') soldier.optimizationFrequency = config.optimizationFrequency;

        if (soldier.confluenceState) {
          if (typeof config.smoothingLength === 'number') soldier.confluenceState.smoothingLength = config.smoothingLength;
          if (typeof config.checkInterval === 'string') soldier.confluenceState.checkIntervalTf = config.checkInterval;
          if (typeof config.useMacdFilter === 'boolean') soldier.confluenceState.useMacdFilter = config.useMacdFilter;
          if (typeof config.atrPeriod === 'number') (soldier.confluenceState as any).atrPeriod = config.atrPeriod;
          if (typeof config.slMultiplier === 'number') (soldier.confluenceState as any).slMultiplier = config.slMultiplier;
          if (typeof config.tpMultiplier === 'number') (soldier.confluenceState as any).tpMultiplier = config.tpMultiplier;
          if (typeof config.requireAllTfAgree === 'boolean') (soldier.confluenceState as any).requireAllTfAgree = config.requireAllTfAgree;
          if (typeof config.maxTradeDuration === 'number') (soldier.confluenceState as any).maxTradeDuration = config.maxTradeDuration;
          if (typeof config.slType === 'string') (soldier.confluenceState as any).slType = config.slType;
          if (typeof config.tpType === 'string') (soldier.confluenceState as any).tpType = config.tpType;
        }

        db.saveSoldier(soldier);

        // Update monitor state if running
        if (this.soldierMonitor) {
          const monitorSoldier = this.soldierMonitor.getSoldier(id);
          if (monitorSoldier) {
            this.soldierMonitor.updateSoldier(id, soldier);
          }
        }

        this.logger.info(`[Confluence] Updated config for ${id}`);
        res.json({ success: true, soldier });
      } catch (error: any) {
        this.logger.error('[Confluence Config Update] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Confluence Auto-Backtest History
    this.app.get('/api/soldiers/confluence/:id/backtests', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        if (!soldier) return res.status(404).json({ error: 'Soldier not found' });

        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const history = db.getConfluenceBacktestHistory(id, Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 50);
        res.json({ history });
      } catch (error: any) {
        this.logger.error('[Confluence Backtests] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Strategy History (permanent audit trail)
    this.app.get('/api/soldiers/:id/strategy-history', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        if (!soldier) return res.status(404).json({ error: 'Soldier not found' });

        const limit = req.query.limit ? Number(req.query.limit) : undefined;
        const history = db.getStrategyHistory(id, limit && Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Number(limit))) : undefined);
        const count = db.getStrategyHistoryCount(id);
        
        res.json({ 
          history,
          totalCount: count,
          soldierId: id,
        });
      } catch (error: any) {
        this.logger.error('[Strategy History] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Manually trigger Confluence auto-backtest
    this.app.post('/api/soldiers/confluence/:id/backtest', async (req, res) => {
      try {
        const { id } = req.params;
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not available' });
        }
        const result = await this.soldierMonitor.triggerConfluenceAutoBacktestManual(id);
        if (!result.success) return res.status(400).json({ error: result.message });
        res.json({ success: true, message: result.message });
      } catch (error: any) {
        this.logger.error('[Confluence Manual Backtest] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Clear Confluence Soldier Signal Logs (to refresh with new data structure)
    this.app.delete('/api/soldiers/confluence/:id/signals', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);

        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Clear signal logs from DB
        db.clearSignalLogs(id);
        
        // Also clear from soldier in memory
        soldier.signalLog = [];
        db.saveSoldier(soldier);
        
        // Update soldier monitor if running
        if (this.soldierMonitor) {
          const monitorSoldier = this.soldierMonitor.getSoldier(id);
          if (monitorSoldier) {
            monitorSoldier.signalLog = [];
            monitorSoldier.lastProcessedCandleTimestamp = undefined; // Reset so it reprocesses
          }
        }

        this.logger.info(`[Confluence] Cleared signal logs for soldier ${id}`);
        res.json({ success: true, message: 'Signal logs cleared' });
      } catch (error: any) {
        this.logger.error('[Confluence Clear Signals] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get Confluence Soldiers List
    this.app.get('/api/soldiers/confluence', async (req, res) => {
      try {
        const allSoldiers = db.getAllSoldiers();
        const confluenceSoldiers = allSoldiers.filter((s: any) => s.strategyType === 'confluence');
        res.json({ soldiers: confluenceSoldiers });
      } catch (error: any) {
        this.logger.error('[Confluence List] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Pause Confluence Soldier
    this.app.post('/api/soldiers/confluence/:id/pause', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }
        soldier.status = 'paused';
        db.saveSoldier(soldier);
        this.logger.info(`[Confluence] Paused soldier: ${id}`);
        res.json({ success: true, message: `Soldier ${id} paused` });
      } catch (error: any) {
        this.logger.error('[Confluence Pause] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Resume Confluence Soldier
    this.app.post('/api/soldiers/confluence/:id/resume', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }
        soldier.status = 'active';
        db.saveSoldier(soldier);
        this.logger.info(`[Confluence] Resumed soldier: ${id}`);
        res.json({ success: true, message: `Soldier ${id} resumed` });
      } catch (error: any) {
        this.logger.error('[Confluence Resume] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Reassign Confluence Soldier to New Coin (with staged pipeline handled by SoldierMonitor)
    this.app.post('/api/soldiers/confluence/:id/reassign', async (req, res) => {
      try {
        const { id } = req.params;
        const { newSymbol, reassignMode = 'wait_exit', retestMode = 'none' } = req.body || {};

        if (!newSymbol || typeof newSymbol !== 'string') {
          return res.status(400).json({ error: 'newSymbol is required' });
        }
        if (!['wait_exit', 'force_close'].includes(reassignMode)) {
          return res.status(400).json({ error: 'Invalid reassignMode (expected wait_exit|force_close)' });
        }
        if (!['none', 'quick', 'full'].includes(retestMode)) {
          return res.status(400).json({ error: 'Invalid retestMode (expected none|quick|full)' });
        }

        const soldier = db.getSoldier(id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }
        if (soldier.strategyType !== 'confluence') {
          return res.status(400).json({ error: 'Soldier is not a confluence soldier' });
        }

        const normalizedSymbol = String(newSymbol).trim().toUpperCase();
        if (normalizedSymbol === soldier.symbol) {
          return res.status(400).json({ error: 'newSymbol must be different from current soldier symbol' });
        }

        // Basic market validation (reject unsupported symbols)
        try {
          const manager = this.exchangeManagers.get('binance');
          if (manager) {
            const markets = await manager.getMarkets();
            const ccxtSymbol = normalizedSymbol.replace(/USDT$/, '/USDT') + ':USDT';
            if (!markets || !(markets as any)[ccxtSymbol]) {
              return res.status(400).json({ error: `Unsupported symbol for futures: ${normalizedSymbol}` });
            }
          }
        } catch (err: any) {
          this.logger.warn(`[Confluence Reassign] Market validation skipped/failed for ${normalizedSymbol}: ${err.message}`);
        }

        const now = Date.now();
        const hasOpenPosition = soldier.position && soldier.position !== 'flat';

        soldier.pendingReassign = {
          newSymbol: normalizedSymbol,
          reassignMode,
          retestMode,
          requestedAt: now,
          stage: hasOpenPosition
            ? (reassignMode === 'force_close' ? 'FORCE_CLOSING' : 'WAITING_EXIT')
            : 'BACKTESTING',
          stageStartedAt: now,
          closeTimeoutAt: now + (24 * 60 * 60 * 1000),
          backtestAttempts: 0,
          noReversalAlertAt: now + (48 * 60 * 60 * 1000),
          noReversalAlerted: false
        };

        soldier.confluenceState = soldier.confluenceState || {};
        soldier.confluenceState.reassignStatusText = hasOpenPosition
          ? (reassignMode === 'force_close'
              ? `CLOSING ${soldier.symbol} POSITION... (force close at market)`
              : `CLOSING ${soldier.symbol} POSITION... (waiting for exit signal)`)
          : `RUNNING BACKTEST ON ${normalizedSymbol}... (this may take 1-2 minutes)`;
        soldier.confluenceState.reassignTargetSymbol = normalizedSymbol;

        db.saveSoldier(soldier);

        // Update in-memory monitor copy (if active)
        if (this.soldierMonitor) {
          this.soldierMonitor.updateSoldier(id, soldier);
        }

        this.logger.info(`[Confluence Reassign] Scheduled reassignment ${id}: ${soldier.symbol} -> ${normalizedSymbol} mode=${reassignMode} retest=${retestMode}`);

        res.json({
          success: true,
          message: `Reassignment scheduled to ${normalizedSymbol} (${reassignMode}, retest=${retestMode})`,
          soldier
        });
      } catch (error: any) {
        this.logger.error('[Confluence Reassign] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Exit Position for Confluence Soldier
    this.app.post('/api/soldiers/confluence/:id/exit', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }
        if (soldier.position === 'flat') {
          return res.status(400).json({ error: 'Soldier has no open position' });
        }
        
        this.logger.info(`[Confluence] Manual exit requested for soldier: ${id}, position: ${soldier.position}`);
        
        // Mark for manual exit (soldier monitor will handle the actual exit)
        soldier.manualExitRequested = true;
        db.saveSoldier(soldier);
        
        res.json({ success: true, message: `Exit requested for soldier ${id}` });
      } catch (error: any) {
        this.logger.error('[Confluence Exit] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Delete Confluence Soldier
    this.app.delete('/api/soldiers/confluence/:id', async (req, res) => {
      try {
        const { id } = req.params;
        console.log(`🗑️ [CONFLUENCE DELETE] Attempting to delete soldier: ${id}`);
        
        const soldier = db.getSoldier(id);
        if (!soldier) {
          console.log(`🗑️ [CONFLUENCE DELETE] Soldier ${id} not found in database`);
          return res.status(404).json({ error: 'Soldier not found' });
        }
        
        console.log(`🗑️ [CONFLUENCE DELETE] Found soldier: ${soldier.symbol}, strategyType: ${soldier.strategyType}`);
        
        // CRITICAL: Remove from soldier monitor FIRST to prevent re-save race condition
        if (this.soldierMonitor) {
          this.soldierMonitor.removeSoldier(id);
          console.log(`🗑️ [CONFLUENCE DELETE] Removed from SoldierMonitor`);
        }
        
        // Delete from database
        db.deleteSoldier(id);
        console.log(`🗑️ [CONFLUENCE DELETE] Deleted from database`);
        
        // Verify deletion
        const verifyDeleted = db.getSoldier(id);
        if (verifyDeleted) {
          console.error(`❌ [CONFLUENCE DELETE] VERIFICATION FAILED - soldier still exists!`);
          return res.status(500).json({ error: 'Delete verification failed - soldier still exists' });
        }
        
        this.logger.info(`[Confluence] Deleted soldier: ${id}`);
        console.log(`✅ [CONFLUENCE DELETE] Successfully deleted soldier ${id}`);
        
        // CRITICAL: Emit WebSocket event to update all connected clients
        this.io.emit('soldier-deleted', { id });
        console.log(`📡 [CONFLUENCE DELETE] Emitted soldier-deleted event to all clients`);
        
        res.json({ success: true, message: `Soldier ${id} deleted` });
      } catch (error: any) {
        this.logger.error('[Confluence Delete] Error:', error);
        console.error(`❌ [CONFLUENCE DELETE] Error:`, error);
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
        
        // Create immutable soldier snapshot with initial state for continuity
        const soldierSnapshot = {
          id: soldierId,
          createdAt: new Date().toISOString(),
          status: 'active' as const, // All new soldiers start as 'active' (mode determines paper/live)
          ...soldierConfig,
          // AUTONOMOUS MODE: Default to disabled unless explicitly enabled
          autoOptimize: soldierConfig.autoOptimize ?? false,
          autoOptimizeBacktestDays: soldierConfig.autoOptimizeBacktestDays ?? 2,
          reoptimizeCount: 0,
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
          tradeLog: backtestFinalState?.tradeLog || []
        };

        // Save to config/{accountId}_soldiers.json
        const fs = await import('fs/promises');
        const path = await import('path');
        const configDir = path.join(process.cwd(), 'config');
        const soldiersFile = path.join(configDir, `${soldierConfig.accountId}_soldiers.json`);

        // Ensure config directory exists
        try {
          await fs.access(configDir);
        } catch {
          await fs.mkdir(configDir, { recursive: true });
        }

        // Load existing soldiers or create new array
        let soldiers: any[] = [];
        try {
          const existingData = await fs.readFile(soldiersFile, 'utf-8');
          soldiers = JSON.parse(existingData);
        } catch {
          // File doesn't exist yet, start with empty array
        }

        // Add new soldier
        soldiers.push(soldierSnapshot);

        // Save back to file
        await fs.writeFile(soldiersFile, JSON.stringify(soldiers, null, 2));

        this.logger.info(`[Manual Deploy] Soldier saved: ${soldierId} to ${soldiersFile}`);

        // Add soldier to monitoring (both live and paper modes)
        if (this.soldierMonitor && (soldierConfig.mode === 'live' || soldierConfig.mode === 'paper')) {
          this.soldierMonitor.addSoldier(soldierSnapshot as SoldierConfig);
          this.logger.info(`[Manual Deploy] Soldier ${soldierId} added to live monitor`);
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

    // List all deployed soldiers - reads from SQLite database
    // NOTE: This endpoint is used by the MACO (MA Crossover) dashboard.
    // Confluence and Trend Hunter soldiers have their own dedicated endpoints
    // (/api/soldiers/confluence, etc.) and must NOT appear here.
    this.app.get('/api/soldiers/list', async (req, res) => {
      try {
        // Read soldiers from SQLite database (includes signal logs)
        const allSoldiers = db.getAllSoldiers();

        // Filter out Confluence and Trend Hunter soldiers — they have dedicated endpoints
        const maSoldiers = allSoldiers.filter((s: any) =>
          s.strategyType !== 'confluence' && s.strategyType !== 'trend-hunter'
        );

        // Normalize soldier data with defaults for all required fields
        const normalizedSoldiers = maSoldiers.map((s: any) => ({
          id: s.id || `soldier_${Date.now()}`,
          name: s.name || null,  // No fallback - preserve custom name or null
          symbol: s.symbol || 'UNKNOWN',
          strategyType: s.strategyType,  // 'ma', 'trend-hunter', or 'confluence' - preserve exactly as stored
          trendHunterState: s.trendHunterState || null,  // Trend Hunter state (null for MA soldiers)
          maType: s.strategy?.maType || s.maType || 'SMA',
          fast: s.strategy?.fast || s.fast || 50,
          slow: s.strategy?.slow || s.slow || 200,
          accountId: s.accountId || '',
          capital: s.capital || 0,
          initialCapital: s.initialCapital ?? s.capital ?? 0,
          leverage: s.leverage || 1,
          // Fix status='paper' bug - normalize to valid status
          status: ['active', 'paused', 'exit_only', 'stopped'].includes(s.status) ? s.status : 'active',
          mode: s.mode || 'paper',
          createdAt: s.createdAt || new Date().toISOString(),
          // Numeric fields with defaults
          currentPnl: s.currentPnl ?? 0,
          equity: s.equity ?? s.capital ?? 0,
          profitLocked: s.profitLocked ?? 0,
          // Frontend field mappings (UI expects these names)
          capitalU: s.capital || 0,
          pnl: (s.equity ?? s.capital ?? 0) - (s.initialCapital ?? s.capital ?? 0),
          initialCapitalU: s.initialCapital ?? s.capital ?? 0,
          // Position info
          openPosition: s.openPosition || { direction: null, entryPrice: null, size: null, entryTime: null },
          lastSignalTime: s.lastSignalTime || null,
          pendingReconfigure: s.pendingReconfigure || null,
          pendingReassign: s.pendingReassign || null,
          strategy: s.strategy || {},
          // Trade tracking
          tradeLog: s.tradeLog || [],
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
          winningTrades: s.winningTrades ?? 0,
          // Signal Log & Phase 1 enhancements
          signalLog: s.signalLog || [],
          reinvestmentRate: s.reinvestmentRate ?? 0.5,
          lastReconfigTimestamp: s.lastReconfigTimestamp || null,
          // AUTONOMOUS MODE: Auto-optimization settings
          autoOptimize: s.autoOptimize ?? false,
          autoOptimizeBacktestDays: s.autoOptimizeBacktestDays ?? 2,
          reoptimizeCount: s.reoptimizeCount ?? 0,
          lastReoptimizeTimestamp: s.lastReoptimizeTimestamp || null
        }));

        res.json({ soldiers: normalizedSoldiers });
      } catch (error: any) {
        this.logger.error('[Soldiers List] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Update soldier status (pause, resume, stop, exit_only)
    this.app.post('/api/soldiers/status', async (req, res) => {
      try {
        const { soldierId, accountId, status } = req.body;
        
        if (!soldierId || !accountId || !status) {
          return res.status(400).json({ error: 'Missing required fields: soldierId, accountId, status' });
        }

        const fs = await import('fs/promises');
        const path = await import('path');
        const soldiersFile = path.join(process.cwd(), 'config', `${accountId}_soldiers.json`);

        // Load existing soldiers
        let soldiers: any[] = [];
        try {
          const existingData = await fs.readFile(soldiersFile, 'utf-8');
          soldiers = JSON.parse(existingData);
        } catch {
          return res.status(404).json({ error: 'Soldier file not found' });
        }

        // Update soldier status
        const soldierIndex = soldiers.findIndex((s: any) => s.id === soldierId);
        if (soldierIndex === -1) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        soldiers[soldierIndex].status = status;
        
        // Save back to file
        await fs.writeFile(soldiersFile, JSON.stringify(soldiers, null, 2));

        // Update soldier monitor
        if (this.soldierMonitor) {
          this.soldierMonitor.updateSoldierStatus(soldierId, status);
        }

        this.logger.info(`[Soldier Status] Updated ${soldierId} to ${status}`);
        
        res.json({ success: true, soldier: soldiers[soldierIndex] });
      } catch (error: any) {
        this.logger.error('[Soldier Status] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Pause soldier
    this.app.post('/api/soldiers/:id/pause', async (req, res) => {
      try {
        const soldierId = req.params.id;
        this.logger.info(`[Soldier Pause] Pausing soldier: ${soldierId}`);
        
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not initialized' });
        }

        this.soldierMonitor.updateSoldierStatus(soldierId, 'paused');
        
        // Also update in file storage
        const fs = await import('fs/promises');
        const path = await import('path');
        const configDir = path.join(process.cwd(), 'config');
        const files = await fs.readdir(configDir);
        const soldierFiles = files.filter((f: string) => f.endsWith('_soldiers.json'));
        
        for (const file of soldierFiles) {
          const filePath = path.join(configDir, file);
          const data = await fs.readFile(filePath, 'utf-8');
          const soldiers = JSON.parse(data);
          const idx = soldiers.findIndex((s: any) => s.id === soldierId);
          if (idx !== -1) {
            soldiers[idx].status = 'paused';
            await fs.writeFile(filePath, JSON.stringify(soldiers, null, 2));
            break;
          }
        }

        res.json({ success: true, status: 'paused' });
      } catch (error: any) {
        this.logger.error('[Soldier Pause] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Resume soldier
    this.app.post('/api/soldiers/:id/resume', async (req, res) => {
      try {
        const soldierId = req.params.id;
        this.logger.info(`[Soldier Resume] Resuming soldier: ${soldierId}`);
        
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not initialized' });
        }

        this.soldierMonitor.updateSoldierStatus(soldierId, 'active');
        
        // Also update in file storage
        const fs = await import('fs/promises');
        const path = await import('path');
        const configDir = path.join(process.cwd(), 'config');
        const files = await fs.readdir(configDir);
        const soldierFiles = files.filter((f: string) => f.endsWith('_soldiers.json'));
        
        for (const file of soldierFiles) {
          const filePath = path.join(configDir, file);
          const data = await fs.readFile(filePath, 'utf-8');
          const soldiers = JSON.parse(data);
          const idx = soldiers.findIndex((s: any) => s.id === soldierId);
          if (idx !== -1) {
            soldiers[idx].status = 'active';
            await fs.writeFile(filePath, JSON.stringify(soldiers, null, 2));
            break;
          }
        }

        res.json({ success: true, status: 'active' });
      } catch (error: any) {
        this.logger.error('[Soldier Resume] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Panic exit - immediately close all positions
    this.app.post('/api/soldiers/:id/panic-exit', async (req, res) => {
      try {
        const soldierId = req.params.id;
        this.logger.info(`[Panic Exit] Emergency close for soldier: ${soldierId}`);
        
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not initialized' });
        }

        // Get the soldier
        const soldier = this.soldierMonitor.getSoldier(soldierId);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        if (soldier.position === 'flat') {
          return res.json({ success: true, message: 'No position to close' });
        }

        // Set soldier to exit_only mode - this will trigger immediate market close in next monitor cycle
        this.soldierMonitor.updateSoldierStatus(soldierId, 'exit_only');
        
        // Also emit a panic exit event for immediate handling
        this.soldierMonitor.emit('panic-exit', { soldierId, soldier });

        this.logger.info(`[Panic Exit] Set ${soldierId} to exit_only mode for ${soldier.symbol}`);

        res.json({ success: true, message: 'Panic exit initiated, soldier set to exit_only mode' });
      } catch (error: any) {
        this.logger.error('[Panic Exit] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Retest strategy
    this.app.post('/api/soldiers/:id/retest', async (req, res) => {
      try {
        const soldierId = req.params.id;
        const { mode, symbol, backtestDays } = req.body;
        
        this.logger.info(`[Retest] Starting ${mode} retest for soldier: ${soldierId}`);
        
        if (!this.soldierMonitor) {
          return res.status(503).json({ error: 'Soldier monitor not initialized' });
        }

        const soldier = this.soldierMonitor.getSoldier(soldierId);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // For now, just acknowledge the retest request
        // Full implementation would trigger the backtester
        res.json({ 
          success: true, 
          message: `${mode} retest queued for ${symbol || soldier.symbol}`,
          mode,
          backtestDays: backtestDays || (mode === 'quick' ? 7 : 30)
        });
      } catch (error: any) {
        this.logger.error('[Retest] Error:', error);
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

    // Delete soldier
    this.app.delete('/api/soldiers/:soldierId', async (req, res) => {
      try {
        const { soldierId } = req.params;
        
        if (!soldierId) {
          return res.status(400).json({ error: 'Missing required field: soldierId' });
        }

        const fs = await import('fs/promises');
        const path = await import('path');
        const configDir = path.join(process.cwd(), 'config');

        // Find the soldier in all account files
        let found = false;
        try {
          const files = await fs.readdir(configDir);
          const soldierFiles = files.filter((f: string) => f.endsWith('_soldiers.json'));
          
          for (const file of soldierFiles) {
            const filePath = path.join(configDir, file);
            try {
              const data = await fs.readFile(filePath, 'utf-8');
              const soldiers: any[] = JSON.parse(data);
              const soldierIndex = soldiers.findIndex((s: any) => s.id === soldierId);
              
              if (soldierIndex !== -1) {
                // Found the soldier - remove it
                const deleted = soldiers.splice(soldierIndex, 1)[0];
                await fs.writeFile(filePath, JSON.stringify(soldiers, null, 2));
                this.logger.info(`[Soldier Delete] Removed ${soldierId} (${deleted.name || 'unnamed'}) from ${file}`);
                found = true;
                break;
              }
            } catch (parseErr) {
              this.logger.warn(`[Soldier Delete] Could not parse ${file}:`, parseErr);
            }
          }
        } catch (dirErr) {
          this.logger.warn('[Soldier Delete] Could not read config directory:', dirErr);
        }

        // Remove from soldier monitor regardless of file status
        if (this.soldierMonitor) {
          this.soldierMonitor.removeSoldier(soldierId);
        }

        // Also delete from SQLite database (primary storage)
        try {
          db.deleteSoldier(soldierId);
          this.logger.info(`[Soldier Delete] Deleted ${soldierId} from database`);
        } catch (dbErr) {
          this.logger.warn(`[Soldier Delete] Could not delete from DB:`, dbErr);
        }

        // Emit WebSocket event to update all connected clients
        this.io.emit('soldier-deleted', { id: soldierId });
        this.logger.info(`[Soldier Delete] Emitted soldier-deleted event`);

        if (found) {
          res.json({ success: true, soldierId });
        } else {
          // Return success anyway - soldier might have been created in-memory only
          this.logger.warn(`[Soldier Delete] Soldier ${soldierId} not found in files, may have been UI-only`);
          res.json({ success: true, soldierId, note: 'Soldier not found in files' });
        }
      } catch (error: any) {
        this.logger.error('[Soldier Delete] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Change soldier strategy endpoint
    this.app.post('/api/soldiers/:id/change-strategy', async (req, res) => {
      try {
        const { id } = req.params;
        const { targetStrategy } = req.body;

        if (!id || !targetStrategy) {
          return res.status(400).json({ error: 'Missing required fields: id, targetStrategy' });
        }

        const validStrategies = ['ma', 'confluence', 'trend-hunter'];
        if (!validStrategies.includes(targetStrategy)) {
          return res.status(400).json({ error: `Invalid strategy. Must be one of: ${validStrategies.join(', ')}` });
        }

        // Get soldier from database
        const soldier = db.getSoldier(id);
        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Check if position is flat
        if (soldier.position !== 'flat') {
          return res.status(400).json({ 
            error: 'Cannot switch strategy while position is open. Close position first.',
            position: soldier.position
          });
        }

        // Preserve core data
        const preservedData = {
          id: soldier.id,
          name: soldier.name,
          symbol: soldier.symbol,
          accountId: soldier.accountId,
          mode: soldier.mode,
          capital: soldier.capital,
          equity: soldier.equity,
          initialCapital: soldier.initialCapital,
          leverage: soldier.leverage,
          marketType: soldier.marketType,
          totalTrades: soldier.totalTrades,
          winningTrades: soldier.winningTrades,
          losingTrades: soldier.losingTrades,
          createdAt: soldier.createdAt,
          startedAt: soldier.startedAt
        };

        // Reset strategy-specific state based on target strategy
        let strategyState: any = {};
        if (targetStrategy === 'confluence') {
          strategyState = {
            strategyType: 'confluence',
            timeframe: '4h',
            direction: 'both',
            confluenceState: {
              smoothingLength: 5,
              ltfTimeframe: '5m',
              mtfTimeframe: '1h',
              htfTimeframe: '4h',
              checkInterval: '15m',
              slType: 'atr2x',
              tpType: 'none',
              useMacdFilter: false,
              requireAllTfAgree: true,
              lastSignal: null,
              trend1h: null,
              trend4h: null,
              trend1d: null
            }
          };
        } else if (targetStrategy === 'ma') {
          strategyState = {
            strategyType: 'ma',
            timeframe: '1h',
            direction: 'both',
            champion: {
              fast: 7,
              slow: 21,
              maType: 'EMA',
              timeframe: '1h',
              slType: 'fixed',
              slPercent: 2,
              tpType: 'rr_ratio',
              tpPercent: 4,
              adxFilter: 'off',
              exitMode: 'hybrid'
            }
          };
        } else if (targetStrategy === 'trend-hunter') {
          strategyState = {
            strategyType: 'trend-hunter',
            timeframe: '3m',
            direction: 'both',
            trendHunterState: {
              boxTop: null,
              boxBottom: null,
              haOpen: null,
              haClose: null,
              lastHtfTimestamp: null,
              htfTimeframe: '1h',
              boxLookback: 4,
              hardSlPercent: 2.0
            }
          };
        }

        // Merge preserved data with new strategy state
        const updatedSoldier = {
          ...preservedData,
          ...strategyState,
          status: 'paused', // Pause after strategy switch for safety
          position: 'flat',
          entryPrice: null,
          entryTime: null,
          updatedAt: Date.now()
        };

        // Update in database
        db.updateSoldier(id, updatedSoldier);

        // Update in soldier monitor if active
        if (this.soldierMonitor) {
          this.soldierMonitor.updateSoldier(id, updatedSoldier);
        }

        this.logger.info(`[Strategy Switch] Soldier ${id} switched from ${soldier.strategyType} to ${targetStrategy}`);

        res.json({ 
          success: true, 
          soldier: updatedSoldier,
          message: `Strategy switched to ${targetStrategy}. Soldier paused for safety - resume when ready.`
        });
      } catch (error: any) {
        this.logger.error('[Strategy Switch] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Unified soldier details endpoint - works for all strategy types
    this.app.get('/api/soldiers/:id/unified', async (req, res) => {
      try {
        const { id } = req.params;
        const soldier = db.getSoldier(id);

        if (!soldier) {
          return res.status(404).json({ error: 'Soldier not found' });
        }

        // Calculate performance metrics
        const trades = db.getSoldierTrades(id) || [];
        const winningTrades = trades.filter((t: any) => t.netPnl > 0);
        const losingTrades = trades.filter((t: any) => t.netPnl <= 0);
        
        const totalPnl = trades.reduce((sum: number, t: any) => sum + (t.netPnl || 0), 0);
        const winRate = trades.length > 0 ? (winningTrades.length / trades.length) * 100 : 0;
        
        const avgWin = winningTrades.length > 0 
          ? winningTrades.reduce((sum: number, t: any) => sum + (t.netPnlPercent || 0), 0) / winningTrades.length 
          : 0;
        const avgLoss = losingTrades.length > 0 
          ? Math.abs(losingTrades.reduce((sum: number, t: any) => sum + (t.netPnlPercent || 0), 0) / losingTrades.length)
          : 0;

        const grossWins = winningTrades.reduce((sum: number, t: any) => sum + Math.abs(t.netPnl || 0), 0);
        const grossLosses = losingTrades.reduce((sum: number, t: any) => sum + Math.abs(t.netPnl || 0), 0);
        const profitFactor = grossLosses > 0 ? grossWins / grossLosses : (grossWins > 0 ? Infinity : 0);

        // Build equity curve
        let runningEquity = soldier.initialCapital || soldier.capital || 1000;
        const equityCurve = trades.map((t: any) => {
          runningEquity += t.netPnl || 0;
          return {
            timestamp: t.exitTime || t.entryTime,
            equity: runningEquity
          };
        });

        // Calculate max drawdown
        let peak = soldier.initialCapital || soldier.capital || 1000;
        let maxDrawdown = 0;
        equityCurve.forEach((point: any) => {
          if (point.equity > peak) peak = point.equity;
          const drawdown = ((peak - point.equity) / peak) * 100;
          if (drawdown > maxDrawdown) maxDrawdown = drawdown;
        });

        const currentEquity = soldier.equity || soldier.capital || 1000;
        const startingCapital = soldier.initialCapital || soldier.capital || 1000;
        const livePnl = currentEquity - startingCapital;
        const livePnlPercent = startingCapital > 0 ? (livePnl / startingCapital) * 100 : 0;

        res.json({
          soldier,
          performance: {
            currentEquity,
            startingCapital,
            livePnl,
            livePnlPercent,
            totalTrades: trades.length,
            winningTrades: winningTrades.length,
            losingTrades: losingTrades.length,
            winRate,
            maxDrawdown,
            profitFactor,
            avgWinPercent: avgWin,
            avgLossPercent: avgLoss,
            roi: livePnlPercent,
            equityCurve
          }
        });
      } catch (error: any) {
        this.logger.error('[Unified Soldier Details] Error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Debug endpoint: Get soldier monitor status
    this.app.get('/api/soldiers/monitor-status', (req, res) => {
      if (!this.soldierMonitor) {
        return res.json({ 
          running: false, 
          error: 'SoldierMonitor not initialized',
          soldiers: []
        });
      }

      const soldiers = this.soldierMonitor.getAllSoldiers();
      res.json({
        running: true,
        soldierCount: this.soldierMonitor.getSoldierCount(),
        soldiers: soldiers.map(s => ({
          id: s.id,
          symbol: s.symbol,
          status: s.status,
          mode: s.mode,
          position: s.position,
          totalTrades: s.totalTrades,
          lastProcessedCandle: s.lastProcessedCandleTimestamp 
            ? new Date(s.lastProcessedCandleTimestamp).toISOString() 
            : null
        }))
      });
    });

    // ==================== DATA MANAGEMENT ENDPOINTS ====================

    // Get data management statistics
    this.app.get('/api/data-management/stats', async (_req, res) => {
      try {
        const { DataManagementService } = await import('./database/DataManagementService');
        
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

    // ═══════════════════════════════════════════════════════════════════════════
    // FORENSIC TRADE INTEGRITY INSPECTOR ENDPOINTS
    // ═══════════════════════════════════════════════════════════════════════════

    // Run on-demand inspection
    this.app.post('/api/inspector/run', async (req, res) => {
      try {
        const { soldierId } = req.body || {};
        const inspector = ForensicInspector.getInstance();
        const result = await inspector.run({
          trigger: 'manual',
          soldierId: soldierId || undefined,
        });
        res.json(result);
      } catch (error: any) {
        this.logger.error('[Inspector] Run error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get inspection runs
    this.app.get('/api/inspector/runs', (req, res) => {
      try {
        const limit = parseInt(req.query.limit as string) || 20;
        const offset = parseInt(req.query.offset as string) || 0;
        const inspector = ForensicInspector.getInstance();
        const runs = inspector.getRuns(limit, offset);
        res.json({ runs });
      } catch (error: any) {
        this.logger.error('[Inspector] Get runs error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get findings with filters
    this.app.get('/api/inspector/findings', (req, res) => {
      try {
        const inspector = ForensicInspector.getInstance();
        const findings = inspector.getFindings({
          runId: req.query.runId as string,
          soldierId: req.query.soldierId as string,
          symbol: req.query.symbol as string,
          severity: req.query.severity as string,
          status: req.query.status as string,
          area: req.query.area as string,
          limit: parseInt(req.query.limit as string) || 100,
          offset: parseInt(req.query.offset as string) || 0,
        });
        res.json({ findings });
      } catch (error: any) {
        this.logger.error('[Inspector] Get findings error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Update finding status (acknowledge, resolve, mark as false positive)
    this.app.patch('/api/inspector/findings/:id/status', (req, res) => {
      try {
        const findingId = parseInt(req.params.id);
        const { status, notes } = req.body;
        if (!['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE'].includes(status)) {
          return res.status(400).json({ error: 'Invalid status' });
        }
        const inspector = ForensicInspector.getInstance();
        inspector.updateFindingStatus(findingId, status, notes);
        res.json({ success: true });
      } catch (error: any) {
        this.logger.error('[Inspector] Update finding error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get health summary (per-soldier health status)
    this.app.get('/api/inspector/health', (req, res) => {
      try {
        const inspector = ForensicInspector.getInstance();
        const health = inspector.getHealthSummary();
        res.json({ health });
      } catch (error: any) {
        this.logger.error('[Inspector] Health error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Clear all inspector data (findings + runs)
    this.app.delete('/api/inspector/clear', (req, res) => {
      try {
        const inspector = ForensicInspector.getInstance();
        const result = inspector.clearAll();
        res.json({ success: true, ...result });
      } catch (error: any) {
        this.logger.error('[Inspector] Clear error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // 404 handler
    this.app.use((req, res) => {
      res.status(404).json({
        error: 'Not found',
        path: req.path
      });
    });

    // Error handler
    this.app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
      this.logger.error('Unhandled error', err);
      res.status(500).json({
        error: 'Internal server error',
        message: err.message
      });
    });
  }

  private setupWebSocket(): void {
    this.io.on('connection', (socket) => {
      this.logger.info('WebSocket client connected', { id: socket.id });

      socket.on('subscribe', (data) => {
        const { exchange, channel } = data;
        const manager = this.exchangeManagers.get(exchange);
        
        if (manager) {
          socket.join(`${exchange}:${channel}`);
          this.logger.debug(`Client ${socket.id} subscribed to ${exchange}:${channel}`);
        }
      });

      socket.on('unsubscribe', (data) => {
        const { exchange, channel } = data;
        socket.leave(`${exchange}:${channel}`);
        this.logger.debug(`Client ${socket.id} unsubscribed from ${exchange}:${channel}`);
      });

      socket.on('disconnect', () => {
        this.logger.info('WebSocket client disconnected', { id: socket.id });
      });
    });
  }

  public async initialize(): Promise<void> {
    try {
      this.logger.info('Initializing MACO Moment v5.2 server...');

      // Initialize cache
      const cacheConfig = this.config.getCacheConfig();
      this.candleCache = new CandleCache(cacheConfig);
      await this.candleCache.initialize();
      this.logger.info('Cache system initialized');

      // Start accounts if config present (hard isolation per account)
      try {
        await this.accounts.startAll();
        this.logger.info('Account manager started');
      } catch (err: any) {
        const msg = (err?.message || '').toString();
        if (msg.includes('not found')) {
          this.logger.warn(msg);
          this.logger.warn('Account manager not started (place ./config/accountConfig.json to enable accounts)');
        } else {
          this.logger.error('Invalid account configuration. Please fix ./config/accountConfig.json', err);
          process.exit(1);
        }
      }

      // Validate critical config files exist before heavy init
      try {
        const accountPath = path.join(process.cwd(), 'config', 'accountConfig.json');
        const strategyPath = path.join(process.cwd(), 'config', 'strategyConfig.json');
        const hasAccount = await fs.pathExists(accountPath);
        const hasStrategy = await fs.pathExists(strategyPath);
        if (!hasAccount) {
          this.logger.warn(`accountConfig.json not found at ${accountPath}`);
        }
        if (!hasStrategy) {
          this.logger.warn(`strategyConfig.json not found at ${strategyPath}`);
        }
      } catch (e) {
        console.error('⚠️ Config validation failed:', e);
      }

      // Initialize exchange managers
      const systemConfig = this.config.getConfig();
      for (const [name, exchangeConfig] of systemConfig.exchanges) {
        try {
          const manager = new ExchangeManager(
            exchangeConfig,
            this.rateLimiter,
            this.candleCache
          );
          
          await manager.initialize();
          this.exchangeManagers.set(name, manager);

          // Set up WebSocket event forwarding
          manager.on('wsMessage', (message) => {
            this.io.to(`${name}:realtime`).emit('market-update', message);
          });

          this.logger.info(`Exchange manager initialized for ${name}`);
        } catch (error) {
          this.logger.error(`Failed to initialize exchange ${name}`, error as Error);
          console.error('🚨 Exchange initialization failed:', name, error);
        }
      }

      if (this.exchangeManagers.size === 0) {
        this.logger.warn('No exchanges configured. Please set up API keys in .env file');
      }

      // Initialize MomentumScannerV2 (used by /api/scanner/top-gainers and PulseHunter)
      try {
        this.scanner = new MomentumScannerV2(systemConfig.exchanges, this.candleCache!, this.rateLimiter);
        await this.scanner.initialize();
        this.logger.info('MomentumScannerV2 initialized');
      } catch (err) {
        this.logger.error('Failed to initialize MomentumScanner', err as Error);
        console.error('🚨 Scanner initialization failed:', err);
        // Fail fast to avoid partial startup that causes ECONNRESET later
        process.exit(1);
      }

      // Initialize SoldierMonitor (live candle monitoring for deployed soldiers)
      try {
        const configDir = path.join(process.cwd(), 'config');
        this.soldierMonitor = new SoldierMonitor(this.candleCache!, configDir);
        
        // Listen for signals from soldier monitor
        this.soldierMonitor.on('signal', (signal) => {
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
        
        // Listen for autonomous re-optimization events
        this.soldierMonitor.on('soldierReoptimized', (data: {
          soldierId: string;
          symbol: string;
          oldStrategy: string;
          newStrategy: string;
          isSameStrategy: boolean;
          roi: number;
          combosEvaluated: number;
          executionTimeMs: number;
          reoptimizeCount: number;
          strategyConfig: any;
        }) => {
          console.log(`🔄 [REOPTIMIZED] ${data.soldierId.slice(-8)} | ${data.oldStrategy} → ${data.newStrategy} | ROI: ${data.roi.toFixed(2)}%`);
          // Broadcast to connected clients for real-time UI updates
          this.io.emit('soldierReoptimized', data);
        });
        
        // Listen for Confluence trade entry events
        this.soldierMonitor.on('confluenceEntry', (data: {
          soldierId: string;
          symbol: string;
          direction: string;
          price: number;
          timestamp: number;
        }) => {
          console.log(`🎯 [CONFLUENCE ENTRY] ${data.soldierId.slice(-8)} | ${data.direction.toUpperCase()} ${data.symbol} @ $${data.price.toFixed(4)}`);
          
          // Broadcast trade update to all WebSocket clients
          this.io.emit('trade-update', {
            eventType: 'confluenceEntry',
            soldierId: data.soldierId,
            symbol: data.symbol,
            direction: data.direction,
            entryPrice: data.price,
            timestamp: data.timestamp,
            strategyType: 'confluence'
          });
          
          // Also emit soldier update to refresh UI state
          const soldier = db.getSoldier(data.soldierId);
          if (soldier) {
            this.io.emit('soldier-update', soldier);
          }
        });
        
        // Listen for Confluence trade exit events
        this.soldierMonitor.on('confluenceExit', (data: {
          soldierId: string;
          symbol: string;
          direction: string;
          price: number;
          pnlPercent: number;
          reason: string;
          triggerTf?: string;
          timestamp: number;
        }) => {
          const pnlEmoji = data.pnlPercent >= 0 ? '✅' : '❌';
          console.log(`${pnlEmoji} [CONFLUENCE EXIT] ${data.soldierId.slice(-8)} | ${data.direction.toUpperCase()} ${data.symbol} @ $${data.price.toFixed(4)} | PnL: ${data.pnlPercent >= 0 ? '+' : ''}${data.pnlPercent.toFixed(2)}% | Reason: ${data.reason}`);
          
          // Broadcast trade update to all WebSocket clients
          this.io.emit('trade-update', {
            eventType: 'confluenceExit',
            soldierId: data.soldierId,
            symbol: data.symbol,
            direction: data.direction,
            exitPrice: data.price,
            pnlPercent: data.pnlPercent,
            reason: data.reason,
            triggerTf: data.triggerTf,
            timestamp: data.timestamp,
            strategyType: 'confluence'
          });
          
          // Also emit soldier update to refresh UI state
          const soldier = db.getSoldier(data.soldierId);
          if (soldier) {
            this.io.emit('soldier-update', soldier);
          }
        });
        
        await this.soldierMonitor.start();
        this.logger.info('🎖️ SoldierMonitor initialized and running');
      } catch (err) {
        this.logger.error('Failed to initialize SoldierMonitor', err as Error);
        console.error('🚨 SoldierMonitor initialization failed:', err);
        // Don't exit - soldier monitoring is not critical for basic operation
      }

      // Initialize Forensic Trade Integrity Inspector (8h scheduler)
      try {
        const inspector = ForensicInspector.getInstance();
        // Clear stale findings from pre-per-soldier-config era on startup
        inspector.clearAll();
        this.logger.info('🧹 Cleared stale inspector data (pre-config-fix findings)');
        inspector.startScheduler(8 * 3_600_000);
        this.logger.info('🔍 ForensicInspector scheduler started (every 8h)');
      } catch (err) {
        this.logger.error('Failed to initialize ForensicInspector', err as Error);
      }

      // Start server
      this.server.listen(this.port, () => {
        this.logger.info(`🚀 MACO Moment v5.2 server running on port ${this.port}`);
        this.logger.info(`📊 Health check: http://localhost:${this.port}/health`);
        this.logger.info(`🔌 WebSocket: ws://localhost:${this.port}`);
      });

    } catch (error) {
      this.logger.error('Failed to initialize server', error as Error);
      throw error;
    }
  }

  public async shutdown(): Promise<void> {
    this.logger.info('Shutting down MACO Moment server...');

    // Stop PulseHunter scanner
    if (this.pulseHunterScanner) {
      this.pulseHunterScanner.stop();
      this.logger.info('PulseHunter scanner stopped');
    }

    // Stop ForensicInspector scheduler
    try {
      ForensicInspector.getInstance().stopScheduler();
    } catch (e) { /* ignore */ }

    // Stop soldier monitor
    if (this.soldierMonitor) {
      this.soldierMonitor.stop();
      this.logger.info('SoldierMonitor stopped');
    }

    // Close exchange managers
    for (const [name, manager] of this.exchangeManagers) {
      await manager.close();
      this.logger.info(`Closed exchange manager for ${name}`);
    }

    // Close cache
    if (this.candleCache) {
      await this.candleCache.close();
    }

    // Close server
    this.io.close();
    this.server.close();

    this.logger.info('Server shutdown complete');
  }
}

// Main execution
const server = new MACOMomentServer();

// Initialize server
server.initialize().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

// Graceful shutdown handling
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

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

export { MACOMomentServer };



