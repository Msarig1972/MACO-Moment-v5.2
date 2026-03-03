/**
 * Complete Trading System Integration
 * 
 * This integrates:
 * - MomentumScanner: Find top gainers
 * - Backtesting: Find champion combos
 * - SignalHunter: Monitor for MA crossovers
 * - OrderExecutor: Handle entry/exit state
 * - Soldier: Execute live OCO orders
 * - CapitalManager: Track and compound capital
 */

import { EventEmitter } from 'events';
import { MomentumScanner } from '../scanner/MomentumScanner';
import { CandleCache } from '../CandleCache';
import { ExchangeManager } from '../ExchangeManager';
import { RateLimiter } from '../RateLimiter';
import { BacktestIntegration } from '../backtest/BacktestIntegration';
import { ChampionResult } from '../backtest/ChampionSelector';
import { SignalHunter, SignalHunterConfig } from './SignalHunter';
import { CapitalManager, CapitalConfig } from './CapitalManager';
import { TradeManager } from './TradeManager';
import { Logger } from '../utils/Logger';
import { ExchangeConfig } from '../types';

export interface TradingSystemConfig {
  exchanges: Map<string, ExchangeConfig>;
  scanner: {
    topN: number;
    minVolume24h: number;
  };
  backtest: {
    runPhase1: boolean;
    runPhase2: boolean;
    maxTradesPerDay: number;
  };
  trading: {
    scanIntervalMs: number;
    signalMaxAgeMs: number;
    cooldownMs: number;
    leverage: number;
  };
  capital: CapitalConfig;
}

export class TradingSystem extends EventEmitter {
  private logger = Logger.getInstance();
  private config: TradingSystemConfig;
  
  // Core components
  private cache: CandleCache;
  private rateLimiter: RateLimiter;
  private exchangeManagers: Map<string, ExchangeManager>;
  private scanner: MomentumScanner;
  private backtest: BacktestIntegration;
  private signalHunter?: SignalHunter;
  private capitalManager: CapitalManager;
  private tradeManager: TradeManager;
  
  // State
  private champions: Map<string, ChampionResult> = new Map();
  private isRunning = false;
  private lastOptimization = 0;
  
  constructor(config: TradingSystemConfig) {
    super();
    this.config = config;
    
    // Initialize core components
    this.cache = new CandleCache({
      type: 'disk',
      diskPath: './cache/candles',
      ttlHours: 24
    });
    
    this.rateLimiter = new RateLimiter();
    this.exchangeManagers = new Map();
    this.capitalManager = new CapitalManager(config.capital);
    this.tradeManager = new TradeManager('./data/trade_manager_state.json');
    
    // Initialize exchange managers
    for (const [name, exConfig] of config.exchanges) {
      const manager = new ExchangeManager(exConfig, this.rateLimiter, this.cache);
      this.exchangeManagers.set(name, manager);
    }
    
    // Initialize scanner and backtest
    this.scanner = new MomentumScanner(
      config.exchanges,
      this.cache,
      this.rateLimiter
    );
    
    this.backtest = new BacktestIntegration(
      this.cache,
      config.exchanges,
      this.rateLimiter
    );
  }
  
  /**
   * Initialize the trading system
   */
  public async initialize(): Promise<void> {
    this.logger.info('Initializing trading system...');
    
    // Initialize cache
    await this.cache.initialize();
    
    // Initialize trade manager
    await this.tradeManager.initialize();
    
    // Initialize exchange managers
    for (const manager of this.exchangeManagers.values()) {
      await manager.initialize();
    }
    
    // Run initial optimization
    await this.runOptimization();
    
    // Create SignalHunter with champions
    this.createSignalHunter();
    
    this.logger.info('Trading system initialized');
  }
  
  /**
   * Start live trading
   */
  public async start(): Promise<void> {
    if (this.isRunning) {
      this.logger.warn('Trading system already running');
      return;
    }
    
    this.isRunning = true;
    this.logger.info('Starting trading system...');
    
    if (!this.signalHunter) {
      throw new Error('SignalHunter not initialized');
    }
    
    // Setup event handlers
    this.setupEventHandlers();
    
    // Start signal hunting
    await this.signalHunter.start();
    
    this.emit('started');
    this.logger.info('Trading system started');
  }
  
  /**
   * Stop trading
   */
  public async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }
    
    this.isRunning = false;
    this.logger.info('Stopping trading system...');
    
    // Stop signal hunter
    if (this.signalHunter) {
      await this.signalHunter.stop();
    }
    
    // Close exchange managers
    for (const manager of this.exchangeManagers.values()) {
      await manager.close();
    }
    
    // Save trade manager state
    await this.tradeManager.shutdown();
    
    // Close cache
    await this.cache.close();
    
    this.emit('stopped');
    this.logger.info('Trading system stopped');
  }
  
  /**
   * Run backtesting optimization
   */
  private async runOptimization(): Promise<void> {
    this.logger.info('Running optimization cycle...');
    
    const results = await this.backtest.runPipeline({
      phase1Options: {
        topN: this.config.scanner.topN,
        minVolume24h: this.config.scanner.minVolume24h,
        excludeStablecoins: true,
        exchanges: Array.from(this.config.exchanges.keys()),
        timeframes: ['3m', '5m', '15m'],
        windows: [
          { label: '1D', durationMs: 24 * 60 * 60 * 1000 },
          { label: '3D', durationMs: 3 * 24 * 60 * 60 * 1000 }
        ],
        maTypes: ['SMA', 'EMA', 'WMA', 'HMA'],
        feeModel: { feeBps: 10, slippageBps: 5 }
      },
      phase2Options: {
        backtestDays: 7,
        stabilityThreshold: 0.3,
        requirePositiveROI: true,
        maxTradesPerDay: this.config.backtest.maxTradesPerDay,
        adxPeriod: 14,
        adxThreshold: 20,
        atrPeriod: 14
      },
      runPhase2: this.config.backtest.runPhase2
    });
    
    // Update champions
    if (results.champions) {
      this.champions.clear();
      for (const [symbol, champion] of Object.entries(results.champions)) {
        this.champions.set(symbol, champion as ChampionResult);
      }
    }
    
    // Export results
    await this.backtest.exportResults(results);
    
    this.lastOptimization = Date.now();
    this.logger.info(`Optimization complete. Found ${this.champions.size} champions`);
  }
  
  /**
   * Create SignalHunter with current champions
   */
  private createSignalHunter(): void {
    const config: SignalHunterConfig = {
      scanIntervalMs: this.config.trading.scanIntervalMs,
      signalMaxAgeMs: this.config.trading.signalMaxAgeMs,
      cooldownMs: this.config.trading.cooldownMs,
      topN: this.config.scanner.topN,
      exchanges: Array.from(this.config.exchanges.keys())
    };
    
    this.signalHunter = new SignalHunter(
      config,
      this.scanner,
      this.cache,
      this.exchangeManagers,
      this.champions,
      this.tradeManager
    );
  }
  
  /**
   * Setup event handlers
   */
  private setupEventHandlers(): void {
    if (!this.signalHunter) return;
    
    // Position entered
    this.signalHunter.on('positionEntered', (data) => {
      this.logger.info(`Position entered: ${data.symbol} ${data.side}`);
      this.emit('positionEntered', data);
    });
    
    // Position exited
    this.signalHunter.on('positionExited', (data) => {
      this.logger.info(`Position exited: ${data.symbol}, reason: ${data.reason}`);
      this.emit('positionExited', data);
      
      // Update capital display
      const capital = this.capitalManager.getCapital();
      const withdrawn = this.capitalManager.getWithdrawnProfit();
      this.logger.info(`Capital: $${capital.toFixed(2)}, Withdrawn: $${withdrawn.toFixed(2)}`);
    });
    
    // Optimization needed
    this.signalHunter.on('optimizationNeeded', async () => {
      this.logger.info('Re-optimization triggered');
      
      // Run optimization in background
      this.runOptimization().then(() => {
        // Update signal hunter with new champions
        if (this.signalHunter) {
          this.signalHunter.updateChampions(this.champions);
        }
      }).catch(error => {
        this.logger.error('Optimization failed', error);
      });
    });
  }
  
  /**
   * Get system status
   */
  public getStatus(): any {
    const activePositions = this.signalHunter?.getActivePositions() || new Map();
    const tradeStats = this.tradeManager.getStatistics();
    
    return {
      isRunning: this.isRunning,
      capital: {
        current: this.capitalManager.getCapital(),
        withdrawn: this.capitalManager.getWithdrawnProfit(),
        hasReachedGoal: this.capitalManager.hasReachedGoal()
      },
      champions: this.champions.size,
      activePositions: activePositions.size,
      positions: Array.from(activePositions.values()).map(p => ({
        symbol: p.symbol,
        entryTime: p.entryTime,
        soldier: p.soldier.id
      })),
      trades: {
        total: tradeStats.totalTrades,
        active: tradeStats.activeTrades,
        totalPnL: tradeStats.totalPnL,
        winRate: tradeStats.winRate
      },
      lastOptimization: this.lastOptimization
    };
  }
}

/**
 * Example usage
 */
export async function runTradingSystem(): Promise<void> {
  // Setup exchange configs
  const exchanges = new Map<string, ExchangeConfig>();
  exchanges.set('binance', {
    exchange: 'binance',
    apiKey: process.env.BINANCE_API_KEY || '',
    apiSecret: process.env.BINANCE_API_SECRET || '',
    testnet: true
  });
  
  // Create system config
  const config: TradingSystemConfig = {
    exchanges,
    scanner: {
      topN: 10,
      minVolume24h: 1_000_000
    },
    backtest: {
      runPhase1: true,
      runPhase2: true,
      maxTradesPerDay: 4
    },
    trading: {
      scanIntervalMs: 60000,      // Scan every minute
      signalMaxAgeMs: 3600000,    // 1h max signal age
      cooldownMs: 14400000,       // 4h cooldown
      leverage: 10
    },
    capital: {
      initialCapital: 1000,
      reinvestPercent: 0.5,      // Reinvest 50% of profits
      goalTarget: 10000          // Target $10k
    }
  };
  
  // Create and run system
  const system = new TradingSystem(config);
  
  // Initialize
  await system.initialize();
  
  // Start trading
  await system.start();
  
  // Monitor status
  setInterval(() => {
    const status = system.getStatus();
    console.log('System Status:', JSON.stringify(status, null, 2));
  }, 30000);
  
  // Graceful shutdown
  process.on('SIGINT', async () => {
    console.log('Shutting down...');
    await system.stop();
    process.exit(0);
  });
}
