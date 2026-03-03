/**
 * Central Signal Engine Module
 * 
 * Responsibilities:
 * 1. Run global optimization once per cycle for all Top N coins
 * 2. Store champions in coin-indexed map
 * 3. Monitor live signals for all Top N coins
 * 4. Emit signals respecting exclusivity and cooldown rules
 */

import { EventEmitter } from 'events';
import { ExchangeManager } from '../ExchangeManager';
import { CandleCache } from '../CandleCache';
import { RateLimiter } from '../RateLimiter';
import { MomentumScannerV2 } from '../scanner/MomentumScannerV2';
import { Phase1Optimizer } from '../backtest/Phase1Optimizer';
import { Phase2Optimizer } from '../backtest/Phase2Optimizer';
import { ChampionResult } from '../backtest/ChampionSelector';
import { movingAverage } from '../backtest/MA';
import { Logger } from '../utils/Logger';
import { OHLCV } from '../types';

export interface SignalEngineConfig {
  topN: number;
  timeframes: string[];
  periods: {
    fast: number[];
    slow: number[];
  };
  maTypes: string[];
  riskControls: {
    slMultiplier: number;
    tpMultiplier: number;
    exitMode: 'OCO_Only' | 'OCO_Plus_MA';
    useADX: boolean;
    adxThreshold: number;
  };
  marketType: 'futures' | 'spot';
  leverage: number;
  backtestPeriod: string;
  minVolume24h: number;
}

export interface TradeSignal {
  coin: string;
  direction: 'long' | 'short';
  price: number;
  timestamp: number;
  champion: {
    maType: string;
    fast: number;
    slow: number;
    timeframe: string;
    slMult: number;
    tpMult: number;
    exitMode: 'OCO_Only' | 'OCO_Plus_MA';
    adxEnabled: boolean;
  };
  indicators: {
    fastMA: number;
    slowMA: number;
    atr: number;
    adx?: number;
  };
  isReversal: boolean;
}

export class SignalEngine extends EventEmitter {
  private logger = Logger.getInstance();
  private config: SignalEngineConfig;
  private exchangeManager: ExchangeManager;
  private candleCache: CandleCache;
  private rateLimiter: RateLimiter;
  private scanner: MomentumScannerV2;
  
  // State
  private champions: Map<string, ChampionResult> = new Map();
  private activeSoldiers: Set<string> = new Set(); // Coins with active soldiers
  private lastSignalTime: Map<string, number> = new Map(); // For cooldown tracking
  private lastSignalDirection: Map<string, 'long' | 'short'> = new Map(); // For reversal detection
  private isOptimizing = false;
  private isMonitoring = false;
  private monitorInterval?: NodeJS.Timeout;
  private lastOptimizationTime = 0;
  private signalCount = 0;
  private topGainers: string[] = [];
  
  private readonly COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours
  private readonly MONITOR_INTERVAL_MS = 60000; // 1 minute

  constructor(
    config: SignalEngineConfig,
    exchangeManager: ExchangeManager,
    candleCache: CandleCache,
    rateLimiter: RateLimiter
  ) {
    super();
    this.config = config;
    this.exchangeManager = exchangeManager;
    this.candleCache = candleCache;
    this.rateLimiter = rateLimiter;
    
    // Initialize scanner with authenticated exchange manager
    const exchangeManagers = new Map();
    exchangeManagers.set('binance', exchangeManager);
    
    this.scanner = new MomentumScannerV2(
      exchangeManagers as any, // Pass managers directly, not configs
      candleCache,
      rateLimiter
    );
  }

  /**
   * Start the signal engine
   */
  public async start(): Promise<void> {
    if (this.isMonitoring) {
      this.logger.warn('Signal Engine already running');
      return;
    }
    
    this.logger.info('Starting Signal Engine...');
    
    // Initialize scanner
    await this.scanner.initialize();
    
    // Run initial optimization
    await this.optimize();
    
    // Start monitoring
    this.startMonitoring();
    
    this.emit('started', {
      lastOptimization: this.lastOptimizationTime,
      champions: this.champions.size,
      topGainers: this.topGainers
    });
    
    this.logger.info('Signal Engine started');
  }

  /**
   * Stop the signal engine
   */
  public stop(): void {
    if (!this.isMonitoring) return;
    
    this.logger.info('Stopping Signal Engine...');
    
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = undefined;
    }
    
    this.isMonitoring = false;
    this.emit('stopped');
    
    this.logger.info('Signal Engine stopped');
  }

  /**
   * Run global optimization for all Top N coins
   */
  public async optimize(): Promise<void> {
    if (this.isOptimizing) {
      this.logger.warn('Optimization already in progress');
      return;
    }
    
    this.isOptimizing = true;
    this.emit('optimizationStarted');
    
    try {
      this.logger.info(`🔄 Starting global optimization for Top ${this.config.topN} coins...`);
      
      // Step 1: Scan for top gainers
      const scanResult = await this.scanner.scan({
        topN: this.config.topN,
        minVolume24h: this.config.minVolume24h,
        excludeStablecoins: true,
        exchanges: ['binance'],
        marketType: this.config.marketType as 'spot' | 'futures' | 'usdc'
      });
      
      this.topGainers = scanResult.topGainers.map(g => g.symbol);
      
      this.logger.info(`📊 Top ${this.topGainers.length} gainers: ${this.topGainers.join(', ')}`);
      
      // Step 2: Run optimization for each coin
      const newChampions = new Map<string, ChampionResult>();
      
      for (const symbol of this.topGainers) {
        try {
          const champion = await this.optimizeCoin(symbol);
          if (champion) {
            newChampions.set(symbol, champion);
            this.logger.info(`✅ Champion found for ${symbol}: ${champion.combo.maType} ${champion.combo.fast}/${champion.combo.slow} @ ${champion.combo.timeframe}`);
          } else {
            this.logger.warn(`❌ No viable champion for ${symbol}`);
          }
        } catch (error) {
          this.logger.error(`Failed to optimize ${symbol}:`, error as Error);
        }
      }
      
      // Update champions
      this.champions = newChampions;
      this.lastOptimizationTime = Date.now();
      
      this.logger.info(`🎯 Optimization complete: ${this.champions.size} champions stored`);
      
      this.emit('optimizationComplete', {
        champions: this.champions.size,
        topGainers: this.topGainers,
        timestamp: this.lastOptimizationTime
      });
      
    } catch (error) {
      this.logger.error('Optimization failed:', error as Error);
      this.emit('optimizationFailed', error);
    } finally {
      this.isOptimizing = false;
    }
  }

  /**
   * Optimize a single coin
   */
  private async optimizeCoin(symbol: string): Promise<ChampionResult | null> {
    // Phase 1: Find best MA combo (per symbol)
    // Provide a minimal scanner that returns only the requested symbol
    const singleSymbolScanner = {
      scan: async () => ({
        topGainers: [
          {
            symbol,
            exchange: 'binance',
            volume24h: 0,
            priceNow: 0,
            price24hAgo: 0,
            gain24h: 0,
            timestamp: Date.now()
          }
        ]
      })
    } as any;

    const phase1 = new Phase1Optimizer(this.candleCache, singleSymbolScanner);

    if (typeof (phase1 as any).optimize !== 'function') {
      throw new Error('Phase1Optimizer missing optimize method');
    }

    const phase1Map = await phase1.optimize({
      topN: 1,
      minVolume24h: this.config.minVolume24h,
      excludeStablecoins: true,
      exchanges: ['binance'],
      timeframes: this.config.timeframes as any[],
      windows: [
        {
          label: this.config.backtestPeriod,
          durationMs: this.parseBacktestPeriod(this.config.backtestPeriod)
        }
      ],
      maTypes: this.config.maTypes as any[],
      feeModel: { feeBps: 10, slippageBps: 5 },
      fastPeriods: this.config.periods.fast,
      slowPeriods: this.config.periods.slow
    });

    const phase1Results = phase1Map[symbol] || [];
    if (phase1Results.length === 0) return null;
    
    // Phase 2: Add risk controls
    // Phase2Optimizer takes only CandleCache as constructor argument
    const phase2 = new Phase2Optimizer(this.candleCache);
    
    // Phase2Optimizer.optimize() expects:
    // - phase1Results: Record<string, ComboResult[]>
    // - feeModel: { feeBps, slippageBps }
    // - options: Phase2Options
    const phase2Results = await phase2.optimize(
      { [symbol]: phase1Results }, // Wrap in object by symbol
      { feeBps: 10, slippageBps: 5 },
      {
        maxTradesPerDay: 4,
        backtestDays: 7,
        stabilityThreshold: 0.3,
        adxPeriod: 14,
        adxThreshold: this.config.riskControls.adxThreshold || 25,
        atrPeriod: 14,
        requirePositiveROI: true
      }
    );
    
    const phase2Result = phase2Results[symbol];
    if (!phase2Result) return null;
    
    // Check stability gate using available Phase2Result properties
    const totalTrades = phase2Result.trades?.length ?? 0;
    const passesStability = phase2Result.passesStability ?? false;
    
    if (!passesStability || totalTrades < 10) {
      return null; // Doesn't pass stability gate
    }
    
    // Calculate win rate from trades
    const wins = phase2Result.trades?.filter(t => (t.pnl ?? 0) > 0).length ?? 0;
    const winRate = totalTrades > 0 ? wins / totalTrades : 0;
    
    return {
      symbol,
      exchange: 'binance',
      combo: phase2Result.combo,
      riskConfig: phase2Result.riskConfig,
      performance: {
        netRoi: phase2Result.netROI,
        winRate,
        totalTrades,
        maxDrawdown: 0,
        profitFactor: 0,
        sharpe: 0
      },
      trades: phase2Result.trades,
      passesGuardrails: phase2Result.passesGuardrails,
      tradesPerDay: phase2Result.tradesPerDay,
      passesStability: phase2Result.passesStability,
      stabilityRatio: phase2Result.stabilityRatio,
      subPeriodROIs: phase2Result.subPeriodROIs,
      selectedAt: new Date().toISOString()
    } as unknown as ChampionResult;
  }

  /**
   * Start monitoring for signals
   */
  private startMonitoring(): void {
    if (this.isMonitoring) return;
    
    this.isMonitoring = true;
    this.logger.info('📡 Starting signal monitoring...');
    
    // Initial scan
    this.scanForSignals().catch(err => 
      this.logger.error('Signal scan error:', err)
    );
    
    // Schedule periodic scans
    this.monitorInterval = setInterval(() => {
      this.scanForSignals().catch(err => 
        this.logger.error('Signal scan error:', err)
      );
    }, this.MONITOR_INTERVAL_MS);
  }

  /**
   * Scan all coins for signals
   */
  private async scanForSignals(): Promise<void> {
    for (const symbol of this.topGainers) {
      try {
        // Skip if coin has active soldier
        if (this.activeSoldiers.has(symbol)) {
          continue;
        }
        
        // Check cooldown
        if (!this.checkCooldown(symbol)) {
          continue;
        }
        
        // Get champion for this coin
        const champion = this.champions.get(symbol);
        if (!champion) {
          continue;
        }
        
        // Check for signal
        const signal = await this.checkForSignal(symbol, champion);
        if (signal) {
          this.emitSignal(signal);
        }
      } catch (error) {
        this.logger.error(`Error checking ${symbol}:`, error as Error);
      }
    }
  }

  /**
   * Check if a coin is ready for a new signal (cooldown)
   */
  private checkCooldown(symbol: string): boolean {
    const lastSignal = this.lastSignalTime.get(symbol);
    if (!lastSignal) return true;
    
    const timeSinceLastSignal = Date.now() - lastSignal;
    return timeSinceLastSignal >= this.COOLDOWN_MS;
  }

  /**
   * Check for MA crossover signal
   */
  private async checkForSignal(
    symbol: string,
    champion: ChampionResult
  ): Promise<TradeSignal | null> {
    const { combo, riskConfig } = champion;
    
    // Fetch candles
    const tfMs = this.getTimeframeMs(combo.timeframe);
    const warmupBars = Math.ceil(combo.slow * 1.15);
    const since = Date.now() - (warmupBars * tfMs);
    
    const candles = await this.candleCache.get(
      'binance',
      symbol,
      combo.timeframe,
      since
    );
    
    if (!candles || candles.length < combo.slow + 1) return null;
    
    // Calculate MAs
    const closes = candles.map(c => c.close);
    const fastMA = movingAverage(
      combo.maType as any,
      closes,
      combo.fast
    );
    const slowMA = movingAverage(
      combo.maType as any,
      closes,
      combo.slow
    );
    
    // Check for crossover
    const len = closes.length;
    const currFast = fastMA[len - 1];
    const currSlow = slowMA[len - 1];
    const prevFast = fastMA[len - 2];
    const prevSlow = slowMA[len - 2];
    
    if (isNaN(currFast) || isNaN(currSlow) || isNaN(prevFast) || isNaN(prevSlow)) {
      return null;
    }
    
    let direction: 'long' | 'short' | null = null;
    
    // Bullish crossover
    if (prevFast <= prevSlow && currFast > currSlow) {
      direction = 'long';
    }
    // Bearish crossover
    else if (prevFast >= prevSlow && currFast < currSlow) {
      direction = 'short';
    }
    
    if (!direction) return null;
    
    // Check ADX filter if enabled
    if (riskConfig.useADX) {
      const adxValue = this.calculateADX(candles, 14);
      
      if (adxValue < (riskConfig as any).adxThreshold) {
        return null; // ADX filter failed
      }
    }
    
    // Calculate ATR
    const atr = this.calculateATR(candles, 14);
    
    // Check for reversal
    const lastDirection = this.lastSignalDirection.get(symbol);
    const isReversal = lastDirection && lastDirection !== direction;
    
    // Create signal
    return {
      coin: symbol,
      direction,
      price: candles[len - 1].close,
      timestamp: Date.now(),
      champion: {
        maType: combo.maType,
        fast: combo.fast,
        slow: combo.slow,
        timeframe: combo.timeframe,
        slMult: riskConfig.slMultiplier,
        tpMult: riskConfig.tpMultiplier,
        exitMode: riskConfig.exitMode as 'OCO_Only' | 'OCO_Plus_MA',
        adxEnabled: riskConfig.useADX
      },
      indicators: {
        fastMA: currFast,
        slowMA: currSlow,
        atr,
        adx: riskConfig.useADX ? this.calculateADX(candles, 14) : undefined
      },
      isReversal: isReversal || false
    };
  }

  /**
   * Emit a trade signal
   */
  private emitSignal(signal: TradeSignal): void {
    // Update tracking
    this.lastSignalTime.set(signal.coin, signal.timestamp);
    this.lastSignalDirection.set(signal.coin, signal.direction);
    this.signalCount++;
    
    // Log signal
    this.logger.info(`📢 SIGNAL: ${signal.direction.toUpperCase()} ${signal.coin} @ ${signal.price.toFixed(4)}`);
    this.logger.info(`   Champion: ${signal.champion.maType} ${signal.champion.fast}/${signal.champion.slow} @ ${signal.champion.timeframe}`);
    
    // Emit to listeners
    this.emit('signal', signal);
    
    // Update UI
    this.emit('signalEmitted', {
      signal,
      totalSignals: this.signalCount
    });
  }

  /**
   * Update active soldiers (coins that are occupied)
   */
  public updateActiveSoldiers(soldiers: Array<{ symbol: string | null; status: string }>): void {
    this.activeSoldiers.clear();
    
    for (const soldier of soldiers) {
      if (soldier.symbol && soldier.status === 'active') {
        this.activeSoldiers.add(soldier.symbol);
      }
    }
    
    this.emit('activeSoldiersUpdated', Array.from(this.activeSoldiers));
  }

  /**
   * Calculate ADX (Average Directional Index)
   */
  private calculateADX(candles: OHLCV[], period: number = 14): number {
    if (candles.length < period * 2) return 0;
    
    // Simplified ADX calculation
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    
    // Calculate +DM and -DM
    const plusDM: number[] = [];
    const minusDM: number[] = [];
    
    for (let i = 1; i < candles.length; i++) {
      const highDiff = highs[i] - highs[i - 1];
      const lowDiff = lows[i - 1] - lows[i];
      
      plusDM.push(highDiff > lowDiff && highDiff > 0 ? highDiff : 0);
      minusDM.push(lowDiff > highDiff && lowDiff > 0 ? lowDiff : 0);
    }
    
    // Calculate ATR
    const atr = this.calculateATR(candles, period);
    if (atr === 0) return 0;
    
    // Smooth DI values
    const smoothedPlusDM = this.ema(plusDM, period);
    const smoothedMinusDM = this.ema(minusDM, period);
    
    // Calculate DI
    const plusDI = (smoothedPlusDM[smoothedPlusDM.length - 1] / atr) * 100;
    const minusDI = (smoothedMinusDM[smoothedMinusDM.length - 1] / atr) * 100;
    
    // Calculate DX
    const diSum = plusDI + minusDI;
    if (diSum === 0) return 0;
    
    const dx = (Math.abs(plusDI - minusDI) / diSum) * 100;
    
    // ADX is the smoothed DX
    return dx; // Simplified - should be smoothed over time
  }
  
  /**
   * Simple EMA calculation
   */
  private ema(values: number[], period: number): number[] {
    if (values.length === 0) return [];
    
    const k = 2 / (period + 1);
    const ema: number[] = [values[0]];
    
    for (let i = 1; i < values.length; i++) {
      ema.push(values[i] * k + ema[i - 1] * (1 - k));
    }
    
    return ema;
  }
  
  /**
   * Calculate ATR
   */
  private calculateATR(candles: OHLCV[], period: number = 14): number {
    if (candles.length < period) return 0;
    
    const trs: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;
      
      const tr = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      trs.push(tr);
    }
    
    const recentTRs = trs.slice(-period);
    return recentTRs.reduce((sum, tr) => sum + tr, 0) / recentTRs.length;
  }

  /**
   * Parse backtest period string
   */
  private parseBacktestPeriod(period: string): number {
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

  /**
   * Get timeframe in milliseconds
   */
  private getTimeframeMs(timeframe: string): number {
    const map: Record<string, number> = {
      '1m': 60 * 1000,
      '3m': 3 * 60 * 1000,
      '5m': 5 * 60 * 1000,
      '15m': 15 * 60 * 1000,
      '30m': 30 * 60 * 1000,
      '1h': 60 * 60 * 1000,
      '4h': 4 * 60 * 60 * 1000,
      '1d': 24 * 60 * 60 * 1000
    };
    return map[timeframe] || 5 * 60 * 1000;
  }

  /**
   * Get engine status
   */
  public getStatus() {
    return {
      isOptimizing: this.isOptimizing,
      isMonitoring: this.isMonitoring,
      lastOptimization: this.lastOptimizationTime,
      champions: this.champions.size,
      topGainers: this.topGainers,
      activeSoldiers: Array.from(this.activeSoldiers),
      signalCount: this.signalCount,
      config: this.config
    };
  }

  /**
   * Update configuration
   */
  public updateConfig(config: SignalEngineConfig): void {
    this.config = config;
    this.logger.info('Signal Engine config updated');
    this.emit('configUpdated', config);
  }
}
