/**
 * AutoOptimizer - Autonomous Strategy Re-Optimization Engine
 * 
 * Triggered automatically after every trade exit when autoOptimize is enabled.
 * Runs full Phase 1 + Phase 2 backtest using fresh data up to current time,
 * then returns the new champion strategy for hot-swap deployment.
 * 
 * Key Features:
 * - Event-driven (no cooldowns, no timers)
 * - Includes open trades in ROI via mark-to-market
 * - No blacklisting or trade limits per combo
 * - Same combo can be reused if it wins again
 */

import { EventEmitter } from 'events';
import ccxt, { Exchange } from 'ccxt';
import { Logger } from '../utils/Logger';
import { SniperBacktestEngine, SniperBacktestConfig } from '../backtest/SniperBacktestEngine';
import { Phase2SniperEngine, Phase1Combo, Phase2Config, Phase2Champion } from '../backtest/Phase2SniperEngine';
import { MAType } from '../backtest/MA';
import { 
  computeRiskScore, 
  buildStrategyMeta, 
  computeMarketContextFromCandles,
  RiskScoreBreakdown 
} from '../backtest/RiskAdjustedScoring';

// Strategy configuration that will be applied to soldier
export interface OptimizedStrategy {
  maType: 'SMA' | 'EMA' | 'WMA' | 'HMA';
  fast: number;
  slow: number;
  useADX: boolean;
  adxThreshold: number;
  useATR: boolean;
  slMultiplier: number;
  useTP: boolean;
  tpMultiplier: number;
  exitMode: string;
}

// Result of re-optimization
export interface ReoptimizationResult {
  success: boolean;
  strategy: OptimizedStrategy | null;
  phase1TopRoi: number;
  phase2ChampionRoi: number;
  totalCombosEvaluated: number;
  executionTimeMs: number;
  reason: string;
  hasOpenPosition: boolean;
  unrealizedPnlPercent: number;
}

// Configuration for re-optimization
export interface AutoOptimizeConfig {
  symbol: string;
  timeframe: string;
  backtestDays: number;
  direction: 'long' | 'short' | 'both';
  fees: number;        // e.g., 0.04 for 0.04%
  slippage: number;    // e.g., 0.02 for 0.02%
  overtradingThreshold: number;  // max trades per day, default 6
}

// Default MA periods to test
const DEFAULT_FAST_PERIODS = [10, 20, 30, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350];
const DEFAULT_SLOW_PERIODS = [50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350, 400, 450, 500, 550, 600, 650, 700, 750];
const DEFAULT_MA_TYPES: MAType[] = ['SMA', 'EMA', 'WMA', 'HMA'];

export class AutoOptimizer extends EventEmitter {
  private logger = Logger.getInstance();
  private exchange: Exchange;
  private isRunning = false;

  constructor() {
    super();
    
    // Initialize Binance USDM Futures exchange client
    this.exchange = new ccxt.binanceusdm({
      enableRateLimit: true,
      options: {
        defaultType: 'future',
        adjustForTimeDifference: true
      }
    });
  }

  /**
   * Run full re-optimization: Phase 1 → Phase 2 → Champion Selection
   * 
   * @param config Re-optimization configuration
   * @returns Optimized strategy or null if optimization failed
   */
  async runReoptimization(config: AutoOptimizeConfig): Promise<ReoptimizationResult> {
    const startTime = Date.now();
    
    console.log(`🔍 [AUTO-OPTIMIZE] runReoptimization called for ${config.symbol}`);
    console.log(`🔍 [AUTO-OPTIMIZE] Config: days=${config.backtestDays}, direction=${config.direction}, isRunning=${this.isRunning}`);
    
    // Prevent concurrent re-optimizations for same soldier
    if (this.isRunning) {
      console.log(`⚠️ [AUTO-OPTIMIZE] BLOCKED: Re-optimization already in progress for another symbol`);
      return {
        success: false,
        strategy: null,
        phase1TopRoi: 0,
        phase2ChampionRoi: 0,
        totalCombosEvaluated: 0,
        executionTimeMs: 0,
        reason: 'Re-optimization already in progress',
        hasOpenPosition: false,
        unrealizedPnlPercent: 0
      };
    }

    this.isRunning = true;
    this.logger.info(`🔄 [AutoOptimizer] Starting re-optimization for ${config.symbol}`);
    console.log(`🔄 [AUTO-OPTIMIZE] Starting full Phase 1 + Phase 2 backtest for ${config.symbol}`);

    try {
      // ═══════════════════════════════════════════════════════════════════════════
      // STEP 1: Fetch fresh candles from exchange
      // ═══════════════════════════════════════════════════════════════════════════
      console.log(`📡 [AUTO-OPTIMIZE] Fetching fresh candles...`);
      const candles = await this.fetchCandles(config);
      
      if (!candles || candles.length < 200) {
        this.isRunning = false;
        return {
          success: false,
          strategy: null,
          phase1TopRoi: 0,
          phase2ChampionRoi: 0,
          totalCombosEvaluated: 0,
          executionTimeMs: Date.now() - startTime,
          reason: `Insufficient candles: ${candles?.length || 0} (need at least 200)`,
          hasOpenPosition: false,
          unrealizedPnlPercent: 0
        };
      }
      console.log(`✅ [AUTO-OPTIMIZE] Fetched ${candles.length} candles`);

      // ═══════════════════════════════════════════════════════════════════════════
      // STEP 2: Run Phase 1 Backtest - Screen all MA combos
      // ═══════════════════════════════════════════════════════════════════════════
      console.log(`🔬 [AUTO-OPTIMIZE] Running Phase 1 backtest (${DEFAULT_MA_TYPES.length} MA types × ${DEFAULT_FAST_PERIODS.length} fast × ${DEFAULT_SLOW_PERIODS.length} slow)...`);
      
      const phase1Engine = new SniperBacktestEngine();
      const phase1Config: SniperBacktestConfig = {
        symbol: config.symbol,
        timeframe: config.timeframe,
        backtestDays: config.backtestDays,
        maTypes: DEFAULT_MA_TYPES,
        fastPeriods: DEFAULT_FAST_PERIODS,
        slowPeriods: DEFAULT_SLOW_PERIODS,
        feeModel: {
          feeBps: config.fees * 100,      // Convert % to bps
          slippageBps: config.slippage * 100
        },
        direction: config.direction
      };
      
      const phase1Result = phase1Engine.runPhase1(candles, phase1Config);
      
      if (!phase1Result.phase1Top50 || phase1Result.phase1Top50.length === 0) {
        this.isRunning = false;
        return {
          success: false,
          strategy: null,
          phase1TopRoi: 0,
          phase2ChampionRoi: 0,
          totalCombosEvaluated: phase1Result.totalCombos,
          executionTimeMs: Date.now() - startTime,
          reason: 'Phase 1 found no valid combos',
          hasOpenPosition: false,
          unrealizedPnlPercent: 0
        };
      }
      
      const phase1TopRoi = phase1Result.phase1Top50[0].netRoi;
      console.log(`✅ [AUTO-OPTIMIZE] Phase 1 complete: ${phase1Result.totalCombos} combos tested, top ROI: ${phase1TopRoi.toFixed(2)}%`);

      // ═══════════════════════════════════════════════════════════════════════════
      // STEP 3: Run Phase 2 Refinement on top 5 combos
      // ═══════════════════════════════════════════════════════════════════════════
      const top5 = phase1Result.phase1Top50.slice(0, 5) as Phase1Combo[];
      console.log(`🎯 [AUTO-OPTIMIZE] Running Phase 2 refinement on top 5 combos...`);
      
      const phase2Engine = new Phase2SniperEngine();
      const phase2Config: Phase2Config = {
        symbol: config.symbol,
        timeframe: config.timeframe,
        backtestDays: config.backtestDays,
        fees: config.fees,
        slippage: config.slippage,
        overtradingThreshold: config.overtradingThreshold,
        direction: config.direction
      };
      
      const phase2Result = phase2Engine.runPhase2(candles, top5, phase2Config);
      
      if (!phase2Result.phase2Champions || phase2Result.phase2Champions.length === 0) {
        // Fallback to Phase 1 top combo if Phase 2 fails
        const fallback = phase1Result.phase1Top50[0];
        console.log(`⚠️ [AUTO-OPTIMIZE] Phase 2 found no champions, using Phase 1 top: ${fallback.maType} ${fallback.fast}/${fallback.slow}`);
        
        this.isRunning = false;
        return {
          success: true,
          strategy: {
            maType: fallback.maType as 'SMA' | 'EMA' | 'WMA' | 'HMA',
            fast: fallback.fast,
            slow: fallback.slow,
            useADX: false,
            adxThreshold: 25,
            useATR: false,
            slMultiplier: 1.5,
            useTP: false,
            tpMultiplier: 2,
            exitMode: 'MA_CROSS'
          },
          phase1TopRoi,
          phase2ChampionRoi: fallback.netRoi,
          totalCombosEvaluated: phase1Result.totalCombos + phase2Result.allVariants.length,
          executionTimeMs: Date.now() - startTime,
          reason: 'Phase 2 fallback to Phase 1 top',
          hasOpenPosition: phase1Result.topComboFinalState?.hasOpenPosition || false,
          unrealizedPnlPercent: phase1Result.topComboFinalState?.unrealizedPnlPercent || 0
        };
      }

      // ═══════════════════════════════════════════════════════════════════════════
      // STEP 4: Select champion using Risk Score (not just ROI)
      // ═══════════════════════════════════════════════════════════════════════════
      
      // Compute market context for risk scoring
      const marketContext = computeMarketContextFromCandles(candles);
      
      // Score all Phase 2 champions using risk-adjusted scoring
      interface ScoredChampion {
        champion: Phase2Champion;
        riskScore: RiskScoreBreakdown;
      }
      
      const scoredChampions: ScoredChampion[] = phase2Result.phase2Champions
        .filter(c => c.selectedVariant !== null)
        .map(c => {
          const variant = c.selectedVariant!;
          const strategyMeta = buildStrategyMeta({
            timeframe: config.timeframe,
            slMultiplier: variant.slMultiplier
          });
          const riskScore = computeRiskScore(
            {
              roi: variant.netRoi,
              winRate: variant.winRate,
              maxDrawdown: variant.maxDrawdown
            },
            strategyMeta,
            marketContext
          );
          return { champion: c, riskScore };
        });
      
      // Sort by Risk Score (finalScore) descending
      scoredChampions.sort((a, b) => b.riskScore.finalScore - a.riskScore.finalScore);
      
      if (scoredChampions.length === 0) {
        // Fallback to Phase 1 top combo if no scored champions
        const fallback = phase1Result.phase1Top50[0];
        console.log(`⚠️ [AUTO-OPTIMIZE] No scored champions, using Phase 1 top: ${fallback.maType} ${fallback.fast}/${fallback.slow}`);
        
        this.isRunning = false;
        return {
          success: true,
          strategy: {
            maType: fallback.maType as 'SMA' | 'EMA' | 'WMA' | 'HMA',
            fast: fallback.fast,
            slow: fallback.slow,
            useADX: false,
            adxThreshold: 25,
            useATR: false,
            slMultiplier: 1.5,
            useTP: false,
            tpMultiplier: 2,
            exitMode: 'MA_CROSS'
          },
          phase1TopRoi,
          phase2ChampionRoi: fallback.netRoi,
          totalCombosEvaluated: phase1Result.totalCombos + phase2Result.allVariants.length,
          executionTimeMs: Date.now() - startTime,
          reason: 'No scored champions, fallback to Phase 1',
          hasOpenPosition: false,
          unrealizedPnlPercent: 0
        };
      }
      
      const bestScored = scoredChampions[0];
      const champion = bestScored.champion;
      const selectedVariant = champion.selectedVariant;
      
      console.log(`📊 [AUTO-OPTIMIZE] Risk Scoring: Top champion score=${bestScored.riskScore.finalScore.toFixed(2)} (ROI=${selectedVariant!.netRoi.toFixed(2)}%, WR=${selectedVariant!.winRate.toFixed(1)}%, DD=${selectedVariant!.maxDrawdown.toFixed(1)}%)`);
      
      if (!selectedVariant) {
        // Use original Phase 1 combo if no variant selected
        console.log(`⚠️ [AUTO-OPTIMIZE] No Phase 2 variant selected, using original: ${champion.maType} ${champion.fast}/${champion.slow}`);
        
        this.isRunning = false;
        return {
          success: true,
          strategy: {
            maType: champion.maType as 'SMA' | 'EMA' | 'WMA' | 'HMA',
            fast: champion.fast,
            slow: champion.slow,
            useADX: false,
            adxThreshold: 25,
            useATR: false,
            slMultiplier: 1.5,
            useTP: false,
            tpMultiplier: 2,
            exitMode: 'MA_CROSS'
          },
          phase1TopRoi,
          phase2ChampionRoi: champion.originalRoi,
          totalCombosEvaluated: phase1Result.totalCombos + phase2Result.allVariants.length,
          executionTimeMs: Date.now() - startTime,
          reason: 'Phase 2 original combo selected',
          hasOpenPosition: false,
          unrealizedPnlPercent: 0
        };
      }

      // Build optimized strategy from Phase 2 champion
      const optimizedStrategy: OptimizedStrategy = {
        maType: champion.maType as 'SMA' | 'EMA' | 'WMA' | 'HMA',
        fast: champion.fast,
        slow: champion.slow,
        useADX: selectedVariant.useADX,
        adxThreshold: 25,  // Default ADX threshold
        useATR: selectedVariant.slMultiplier > 0,
        slMultiplier: selectedVariant.slMultiplier,
        useTP: selectedVariant.tpMultiplier > 0,
        tpMultiplier: selectedVariant.tpMultiplier,
        exitMode: selectedVariant.exitMode === 'OCO_Only' ? 'ATR_TRAIL' : 'MA_CROSS'
      };

      const executionTimeMs = Date.now() - startTime;
      const phase2ChampionRoi = selectedVariant.netRoi;
      
      console.log(`✅ [AUTO-OPTIMIZE] Champion selected: ${optimizedStrategy.maType} ${optimizedStrategy.fast}/${optimizedStrategy.slow}`);
      console.log(`   → ROI: ${phase2ChampionRoi.toFixed(2)}% | ADX: ${optimizedStrategy.useADX ? 'ON' : 'OFF'} | SL: ${optimizedStrategy.slMultiplier}x ATR | TP: ${optimizedStrategy.tpMultiplier}x SL`);
      console.log(`   → Execution time: ${executionTimeMs}ms`);

      this.isRunning = false;
      
      return {
        success: true,
        strategy: optimizedStrategy,
        phase1TopRoi,
        phase2ChampionRoi,
        totalCombosEvaluated: phase1Result.totalCombos + phase2Result.allVariants.length,
        executionTimeMs,
        reason: 'Phase 2 champion selected',
        hasOpenPosition: selectedVariant.tradeLog.some(t => t.exitReason === 'End_Of_Data'),
        unrealizedPnlPercent: 0  // Phase 2 now includes mark-to-market in ROI
      };

    } catch (error: any) {
      this.isRunning = false;
      this.logger.error('[AutoOptimizer] Re-optimization failed:', error);
      console.error(`❌ [AUTO-OPTIMIZE] Error:`, error);
      
      return {
        success: false,
        strategy: null,
        phase1TopRoi: 0,
        phase2ChampionRoi: 0,
        totalCombosEvaluated: 0,
        executionTimeMs: Date.now() - startTime,
        reason: `Error: ${error.message}`,
        hasOpenPosition: false,
        unrealizedPnlPercent: 0
      };
    }
  }

  /**
   * Fetch candles from exchange with warmup period
   */
  private async fetchCandles(config: AutoOptimizeConfig): Promise<any[] | null> {
    try {
      // Calculate required candles
      const maxSlowPeriod = Math.max(...DEFAULT_SLOW_PERIODS);
      const warmupCandles = Math.ceil(maxSlowPeriod * 1.25);
      const tfMinutes = this.parseTimeframeMinutes(config.timeframe);
      const tfMs = tfMinutes * 60 * 1000;
      
      // Time calculations
      const now = Date.now();
      const todayMidnightUTC = new Date(now);
      todayMidnightUTC.setUTCHours(0, 0, 0, 0);
      const backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * 24 * 60 * 60 * 1000);
      const warmupStartTime = backtestStartTime - (warmupCandles * tfMs);
      const lastClosedCandleTime = Math.floor(now / tfMs) * tfMs - tfMs;
      
      // Calculate total candles needed
      const backtestCandles = Math.ceil((lastClosedCandleTime - backtestStartTime) / tfMs);
      const totalRequired = warmupCandles + backtestCandles + 1;
      
      // Format symbol for CCXT
      const ccxtSymbol = config.symbol.replace('USDT', '/USDT:USDT');
      
      // Fetch candles in batches
      const allCandles: any[] = [];
      let fetchSince = warmupStartTime;
      const maxPerCall = 1000;
      
      while (allCandles.length < totalRequired) {
        const limit = Math.min(totalRequired - allCandles.length + 50, maxPerCall);
        const ohlcv = await this.exchange.fetchOHLCV(ccxtSymbol, config.timeframe, fetchSince, limit);
        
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
        
        // Small delay to respect rate limits
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      
      // Deduplicate and sort
      const candleMap = new Map(allCandles.map(c => [c.timestamp, c]));
      return Array.from(candleMap.values()).sort((a, b) => a.timestamp - b.timestamp);
      
    } catch (error) {
      this.logger.error('[AutoOptimizer] Failed to fetch candles:', error as Error);
      return null;
    }
  }

  /**
   * Parse timeframe string to minutes
   */
  private parseTimeframeMinutes(tf: string): number {
    const map: Record<string, number> = {
      '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30,
      '1h': 60, '2h': 120, '4h': 240, '6h': 360, '12h': 720, '1d': 1440
    };
    return map[tf] || 3;
  }

  /**
   * Check if re-optimization is currently running
   */
  isOptimizing(): boolean {
    return this.isRunning;
  }
}
