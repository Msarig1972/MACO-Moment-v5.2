/**
 * Phase 2 Sniper Engine: Risk & Performance Refinement
 * 
 * For each top 5 Phase 1 combo, tests 48 filtered variants:
 * - ADX Filter: Off / On (threshold ≥ 25)
 * - Stop Loss: 0.5x, 1.0x, 1.5x, 2.0x ATR(14)
 * - Take Profit: 2x, 3x, 4x SL distance
 * - Exit Mode: OCO_Only / OCO_Plus_MA
 * 
 * Applies hard gates and selects highest ROI version.
 */

import { Logger } from '../utils/Logger';
import { movingAverage, MAType } from './MA';

// ===================== Types =====================

export interface Phase1Combo {
  rank: number;
  maType: MAType;
  fast: number;
  slow: number;
  netRoi: number;
  trades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  sharpeRatio: number;
  tradesPerDay: number;
  tradeLog: any[];
}

export interface SniperCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Phase2Config {
  symbol: string;
  timeframe: string;
  backtestDays: number;
  fees: number; // in percentage (e.g., 0.04 = 0.04%)
  slippage: number; // in percentage
  overtradingThreshold: number; // max trades per day (default 6)
  direction: 'long' | 'short' | 'both';
}

export interface VariantConfig {
  useADX: boolean;
  adxThreshold: number;
  slMultiplier: number; // ATR multiplier for SL
  tpMultiplier: number; // SL multiplier for TP (e.g., 2x SL distance)
  exitMode: 'OCO_Only' | 'OCO_Plus_MA';
}

export interface TradeRecord {
  // Core trade data
  id: number;
  entryTime: string;
  exitTime: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  exitReason: 'TP' | 'SL' | 'MA_Cross' | 'End_Of_Data';
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  
  // ATR & SL/TP data
  entryATR: number;
  slPrice: number;
  tpPrice: number;
  slDistance: number;
  tpDistance: number;
  exitDistanceToSL: number;  // Positive = exited away from SL (good)
  exitDistanceToTP: number;  // Positive = didn't reach TP
  
  // ADX filter data
  entryADX: number | null;   // null if ADX disabled
  adxThreshold: number;
  adxPassed: boolean;        // true if ADX >= threshold or ADX disabled
  
  // MA state at entry
  entryFastMA: number;
  entrySlowMA: number;
  
  // Filter audit fields
  wasBlocked: boolean;       // Was this entry blocked by filters?
  blockReason: 'ADX_WEAK' | null;
  
  // What-if analysis (for blocked trades only)
  hypotheticalEntry?: number;
  hypotheticalExit?: number;
  hypotheticalExitTime?: string;
  hypotheticalExitReason?: 'TP' | 'SL' | 'MA_Cross' | 'End_Of_Data';
  hypotheticalPnl?: number;
  filterDecisionCorrect?: boolean;  // true if blocking saved a loss
  savedLoss?: number;               // Amount saved if filter was correct
}

export interface GateResult {
  overtradingPassed: boolean;
  tradesPerDay: number;
  stabilityPassed: boolean;
  stabilityRatio: number;
  subPeriodRois: number[];
}

export interface VariantResult {
  variantId: number;
  useADX: boolean;
  slMultiplier: number;
  tpMultiplier: number;
  exitMode: 'OCO_Only' | 'OCO_Plus_MA';
  netRoi: number;
  trades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  sharpeRatio: number;
  tradesPerDay: number;
  gateResult: GateResult;
  passedAllGates: boolean;
  tradeLog: TradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
}

export interface Phase2Champion {
  phase1Rank: number;
  maType: MAType;
  fast: number;
  slow: number;
  originalRoi: number;
  selectedVariant: VariantResult | null;
  isOriginal: boolean; // true if original Phase 1 combo was selected
  passedGates: boolean;
}

export interface Phase2VariantFlat {
  phase1Rank: number;
  maType: MAType;
  fast: number;
  slow: number;
  originalRoi: number;
  variantId: number;
  useADX: boolean;
  adxThreshold: number;
  slMultiplier: number;
  tpMultiplier: number;
  exitMode: 'OCO_Only' | 'OCO_Plus_MA';
  netRoi: number;
  trades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  sharpeRatio: number;
  tradesPerDay: number;
  gateResult: GateResult;
  passedAllGates: boolean;
  tradeLog: TradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
}

export interface Phase2Result {
  symbol: string;
  timeframe: string;
  backtestDays: number;
  phase2Champions: Phase2Champion[];
  allVariants: Phase2VariantFlat[]; // All 240 variants for full transparency
  executionTimeMs: number;
}

// ===================== Engine =====================

export class Phase2SniperEngine {
  private logger = Logger.getInstance();

  /**
   * Run Phase 2 refinement on top 5 Phase 1 combos
   */
  runPhase2(
    candles: SniperCandle[],
    phase1Top5: Phase1Combo[],
    config: Phase2Config
  ): Phase2Result {
    const startTime = Date.now();
    
    this.logger.info(`[Phase2] Starting refinement for ${phase1Top5.length} combos`);
    
    // Calculate ATR(14) and ADX(14) for all candles
    const atr14 = this.calculateATR(candles, 14);
    const adx14 = this.calculateADX(candles, 14);
    
    // Time calculations
    const tfMinutes = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 }[config.timeframe] || 3;
    const tfMs = tfMinutes * 60 * 1000;
    const now = candles[candles.length - 1].timestamp;
    const todayMidnightUTC = new Date(now);
    todayMidnightUTC.setUTCHours(0, 0, 0, 0);
    const backtestStartTime = todayMidnightUTC.getTime() - (config.backtestDays * 24 * 60 * 60 * 1000);
    
    // Find backtest start index
    const backtestStartIdx = candles.findIndex(c => c.timestamp >= backtestStartTime);
    
    const champions: Phase2Champion[] = [];
    const allVariantsFlat: Phase2VariantFlat[] = []; // Collect ALL variants for transparency
    
    // Generate all 48 variant configs
    const variantConfigs = this.generateVariantConfigs();
    this.logger.info(`[Phase2] Testing ${variantConfigs.length} variants per combo`);
    
    for (const combo of phase1Top5) {
      this.logger.info(`[Phase2] Processing Phase 1 Rank #${combo.rank}: ${combo.maType} ${combo.fast}/${combo.slow}`);
      
      // Calculate MAs for this combo
      const closes = candles.map(c => c.close);
      const fastMA = movingAverage(combo.maType, closes, combo.fast);
      const slowMA = movingAverage(combo.maType, closes, combo.slow);
      
      // Test all 48 variants
      const variantResults: VariantResult[] = [];
      
      for (let i = 0; i < variantConfigs.length; i++) {
        const variantConfig = variantConfigs[i];
        const result = this.backtestVariant(
          candles,
          backtestStartIdx,
          fastMA,
          slowMA,
          atr14,
          adx14,
          combo,
          variantConfig,
          config,
          i + 1
        );
        variantResults.push(result);
        
        // Add to flat list for full transparency
        allVariantsFlat.push({
          phase1Rank: combo.rank,
          maType: combo.maType,
          fast: combo.fast,
          slow: combo.slow,
          originalRoi: combo.netRoi,
          variantId: result.variantId,
          useADX: result.useADX,
          adxThreshold: variantConfig.adxThreshold,
          slMultiplier: result.slMultiplier,
          tpMultiplier: result.tpMultiplier,
          exitMode: result.exitMode,
          netRoi: result.netRoi,
          trades: result.trades,
          winRate: result.winRate,
          maxDrawdown: result.maxDrawdown,
          profitFactor: result.profitFactor,
          sharpeRatio: result.sharpeRatio,
          tradesPerDay: result.tradesPerDay,
          gateResult: result.gateResult,
          passedAllGates: result.passedAllGates,
          tradeLog: result.tradeLog,
          equityCurve: result.equityCurve
        });
      }
      
      // Also include original Phase 1 combo as a candidate (variant 0)
      const originalResult = this.createOriginalVariantResult(combo, config);
      
      // Add original to flat list too
      allVariantsFlat.push({
        phase1Rank: combo.rank,
        maType: combo.maType,
        fast: combo.fast,
        slow: combo.slow,
        originalRoi: combo.netRoi,
        variantId: 0,
        useADX: false,
        adxThreshold: 25,
        slMultiplier: 0,
        tpMultiplier: 0,
        exitMode: 'OCO_Plus_MA',
        netRoi: originalResult.netRoi,
        trades: originalResult.trades,
        winRate: originalResult.winRate,
        maxDrawdown: originalResult.maxDrawdown,
        profitFactor: originalResult.profitFactor,
        sharpeRatio: originalResult.sharpeRatio,
        tradesPerDay: originalResult.tradesPerDay,
        gateResult: originalResult.gateResult,
        passedAllGates: originalResult.passedAllGates,
        tradeLog: originalResult.tradeLog,
        equityCurve: originalResult.equityCurve
      });
      
      // Core Principle: Select highest ROI - if filters degrade ROI, keep raw MA strategy
      // Only prefer a filtered variant if it:
      // 1. Passes all gates AND
      // 2. Has BETTER ROI than the original
      
      let selectedVariant: VariantResult | null = null;
      let isOriginal = false;
      let passedGates = false;
      
      // Find filtered variants that pass gates AND beat original ROI
      const improvingVariants = variantResults.filter(v => 
        v.passedAllGates && v.netRoi > originalResult.netRoi
      );
      
      if (improvingVariants.length > 0) {
        // Select the best improving variant
        improvingVariants.sort((a, b) => b.netRoi - a.netRoi);
        selectedVariant = improvingVariants[0];
        isOriginal = false;
        passedGates = true;
        this.logger.info(`[Phase2] Found improving variant ${selectedVariant.variantId} with ROI ${selectedVariant.netRoi.toFixed(2)}% (original: ${originalResult.netRoi.toFixed(2)}%)`);
      } else {
        // No filtered variant improves on original - keep the original MA crossover strategy
        selectedVariant = originalResult;
        isOriginal = true;
        passedGates = originalResult.passedAllGates;
        this.logger.info(`[Phase2] Keeping original (${originalResult.netRoi.toFixed(2)}%) - no filtered variant improves ROI`);
      }
      
      // Log comparison
      const bestFiltered = variantResults.filter(v => v.passedAllGates).sort((a, b) => b.netRoi - a.netRoi)[0];
      if (bestFiltered) {
        this.logger.info(`[Phase2] Best filtered variant: ${bestFiltered.variantId} @ ${bestFiltered.netRoi.toFixed(2)}% vs original @ ${originalResult.netRoi.toFixed(2)}%`);
      }
      
      champions.push({
        phase1Rank: combo.rank,
        maType: combo.maType,
        fast: combo.fast,
        slow: combo.slow,
        originalRoi: combo.netRoi,
        selectedVariant,
        isOriginal,
        passedGates
      });
    }
    
    const executionTimeMs = Date.now() - startTime;
    this.logger.info(`[Phase2] Complete in ${executionTimeMs}ms - ${allVariantsFlat.length} total variants`);
    
    // Sort all variants by Net ROI descending for transparency table
    allVariantsFlat.sort((a, b) => b.netRoi - a.netRoi);
    
    return {
      symbol: config.symbol,
      timeframe: config.timeframe,
      backtestDays: config.backtestDays,
      phase2Champions: champions,
      allVariants: allVariantsFlat,
      executionTimeMs
    };
  }

  /**
   * Generate all 48 variant configurations
   * ADX: 2 × SL: 4 × TP: 3 × ExitMode: 2 = 48
   */
  private generateVariantConfigs(): VariantConfig[] {
    const configs: VariantConfig[] = [];
    const adxOptions = [false, true];
    const slMultipliers = [0.5, 1.0, 1.5, 2.0];
    const tpMultipliers = [2, 3, 4]; // multiplier of SL distance
    const exitModes: ('OCO_Only' | 'OCO_Plus_MA')[] = ['OCO_Only', 'OCO_Plus_MA'];
    
    for (const useADX of adxOptions) {
      for (const slMult of slMultipliers) {
        for (const tpMult of tpMultipliers) {
          for (const exitMode of exitModes) {
            configs.push({
              useADX,
              adxThreshold: 25,
              slMultiplier: slMult,
              tpMultiplier: tpMult,
              exitMode
            });
          }
        }
      }
    }
    
    return configs;
  }

  /**
   * Create a variant result from original Phase 1 combo (variant 0)
   */
  private createOriginalVariantResult(combo: Phase1Combo, config: Phase2Config): VariantResult {
    // Apply gates to original combo
    const gateResult = this.applyGates(
      combo.tradesPerDay,
      combo.tradeLog,
      config.overtradingThreshold,
      config.backtestDays
    );
    
    return {
      variantId: 0,
      useADX: false,
      slMultiplier: 0,
      tpMultiplier: 0,
      exitMode: 'OCO_Plus_MA', // Original uses MA cross exit
      netRoi: combo.netRoi,
      trades: combo.trades,
      winRate: combo.winRate,
      maxDrawdown: combo.maxDrawdown,
      profitFactor: combo.profitFactor,
      sharpeRatio: combo.sharpeRatio,
      tradesPerDay: combo.tradesPerDay,
      gateResult,
      passedAllGates: gateResult.overtradingPassed && gateResult.stabilityPassed,
      tradeLog: combo.tradeLog,
      equityCurve: []
    };
  }

  /**
   * Backtest a single variant
   */
  private backtestVariant(
    candles: SniperCandle[],
    backtestStartIdx: number,
    fastMA: number[],
    slowMA: number[],
    atr14: number[],
    adx14: number[],
    combo: Phase1Combo,
    variantConfig: VariantConfig,
    config: Phase2Config,
    variantId: number
  ): VariantResult {
    const trades: TradeRecord[] = [];
    const equityCurve: { timestamp: number; equity: number }[] = [];
    let equity = 100;
    let tradeId = 0;
    
    const feePct = config.fees;
    const slippagePct = config.slippage;
    const totalCostPerSide = feePct + slippagePct;
    
    let inPosition = false;
    let positionDir: 'LONG' | 'SHORT' = 'LONG';
    let entryPrice = 0;
    let entryTime = '';
    let entryIdx = 0;
    let stopLoss = 0;
    let takeProfit = 0;
    let slDistance = 0;
    let tpDistance = 0;
    let entryATR = 0;
    let entryADX: number | null = null;
    let entryFastMA = 0;
    let entrySlowMA = 0;
    
    // Start from backtest start index
    for (let i = Math.max(backtestStartIdx, combo.slow); i < candles.length; i++) {
      const candle = candles[i];
      const prevFast = fastMA[i - 1];
      const currFast = fastMA[i];
      const prevSlow = slowMA[i - 1];
      const currSlow = slowMA[i];
      const atr = atr14[i];
      const adx = adx14[i];
      
      if (isNaN(prevFast) || isNaN(currFast) || isNaN(prevSlow) || isNaN(currSlow) || isNaN(atr)) {
        continue;
      }
      
      // Record equity
      equityCurve.push({ timestamp: candle.timestamp, equity });
      
      if (!inPosition) {
        // Check for entry signals
        const bullishCross = prevFast <= prevSlow && currFast > currSlow;
        const bearishCross = prevFast >= prevSlow && currFast < currSlow;
        
        const hasLongSignal = bullishCross && (config.direction === 'long' || config.direction === 'both');
        const hasShortSignal = bearishCross && (config.direction === 'short' || config.direction === 'both');
        
        // Check if signal exists but might be blocked
        if (hasLongSignal || hasShortSignal) {
          const signalDir: 'LONG' | 'SHORT' = hasLongSignal ? 'LONG' : 'SHORT';
          const signalADX = variantConfig.useADX ? adx : null;
          
          // Calculate hypothetical SL/TP for this signal
          const hypoSlDistance = atr * variantConfig.slMultiplier;
          const hypoTpDistance = hypoSlDistance * variantConfig.tpMultiplier;
          let hypoSL: number, hypoTP: number;
          if (signalDir === 'LONG') {
            hypoSL = candle.close - hypoSlDistance;
            hypoTP = candle.close + hypoTpDistance;
          } else {
            hypoSL = candle.close + hypoSlDistance;
            hypoTP = candle.close - hypoTpDistance;
          }
          
          // Check ADX filter
          let blockedByADX = false;
          if (variantConfig.useADX && !isNaN(adx) && adx < variantConfig.adxThreshold) {
            blockedByADX = true;
          }
          
          if (blockedByADX) {
            // Log blocked trade with what-if simulation
            const whatIf = this.simulateBlockedTrade(
              candles, i, signalDir, candle.close, hypoSL, hypoTP,
              fastMA, slowMA, variantConfig, config, totalCostPerSide
            );
            
            tradeId++;
            trades.push({
              id: tradeId,
              entryTime: new Date(candle.timestamp).toISOString(),
              exitTime: whatIf.exitTime,
              direction: signalDir,
              entryPrice: candle.close,
              exitPrice: whatIf.exitPrice,
              exitReason: whatIf.exitReason,
              grossPnlPercent: whatIf.grossPnl,
              feesPercent: feePct * 2,
              slippagePercent: slippagePct * 2,
              netPnlPercent: whatIf.netPnl,
              // ATR & SL/TP data
              entryATR: atr,
              slPrice: hypoSL,
              tpPrice: hypoTP,
              slDistance: hypoSlDistance,
              tpDistance: hypoTpDistance,
              exitDistanceToSL: 0,
              exitDistanceToTP: 0,
              // ADX filter data
              entryADX: signalADX,
              adxThreshold: variantConfig.adxThreshold,
              adxPassed: false,
              // MA state at entry
              entryFastMA: currFast,
              entrySlowMA: currSlow,
              // Filter audit (blocked trade)
              wasBlocked: true,
              blockReason: 'ADX_WEAK',
              // What-if analysis
              hypotheticalEntry: candle.close,
              hypotheticalExit: whatIf.exitPrice,
              hypotheticalExitTime: whatIf.exitTime,
              hypotheticalExitReason: whatIf.exitReason,
              hypotheticalPnl: whatIf.netPnl,
              filterDecisionCorrect: whatIf.netPnl < 0,
              savedLoss: whatIf.netPnl < 0 ? Math.abs(whatIf.netPnl) : undefined
            });
            // Do not enter position - trade was blocked
          } else {
            // Trade is allowed - enter position
            inPosition = true;
            positionDir = signalDir;
            entryPrice = candle.close;
            entryTime = new Date(candle.timestamp).toISOString();
            entryIdx = i;
            
            // Store entry indicators
            entryATR = atr;
            entryADX = variantConfig.useADX ? adx : null;
            entryFastMA = currFast;
            entrySlowMA = currSlow;
            
            // Calculate SL and TP based on ATR
            slDistance = atr * variantConfig.slMultiplier;
            tpDistance = slDistance * variantConfig.tpMultiplier;
            
            if (positionDir === 'LONG') {
              stopLoss = entryPrice - slDistance;
              takeProfit = entryPrice + tpDistance;
            } else {
              stopLoss = entryPrice + slDistance;
              takeProfit = entryPrice - tpDistance;
            }
          }
        }
      } else {
        // Check for exit conditions
        let exitPrice = 0;
        let exitReason: 'TP' | 'SL' | 'MA_Cross' | 'End_Of_Data' = 'End_Of_Data';
        let shouldExit = false;
        
        // Check SL/TP hits within this candle
        if (positionDir === 'LONG') {
          if (candle.low <= stopLoss) {
            exitPrice = stopLoss;
            exitReason = 'SL';
            shouldExit = true;
          } else if (candle.high >= takeProfit) {
            exitPrice = takeProfit;
            exitReason = 'TP';
            shouldExit = true;
          }
        } else {
          if (candle.high >= stopLoss) {
            exitPrice = stopLoss;
            exitReason = 'SL';
            shouldExit = true;
          } else if (candle.low <= takeProfit) {
            exitPrice = takeProfit;
            exitReason = 'TP';
            shouldExit = true;
          }
        }
        
        // Check MA cross exit (only if OCO_Plus_MA mode and no SL/TP hit)
        if (!shouldExit && variantConfig.exitMode === 'OCO_Plus_MA') {
          const bullishCross = prevFast <= prevSlow && currFast > currSlow;
          const bearishCross = prevFast >= prevSlow && currFast < currSlow;
          
          if ((positionDir === 'LONG' && bearishCross) || (positionDir === 'SHORT' && bullishCross)) {
            exitPrice = candle.close;
            exitReason = 'MA_Cross';
            shouldExit = true;
          }
        }
        
        // End of data exit
        if (!shouldExit && i === candles.length - 1) {
          exitPrice = candle.close;
          exitReason = 'End_Of_Data';
          shouldExit = true;
        }
        
        if (shouldExit) {
          // Calculate P&L
          const grossPnl = positionDir === 'LONG'
            ? ((exitPrice - entryPrice) / entryPrice) * 100
            : ((entryPrice - exitPrice) / entryPrice) * 100;
          
          const totalFees = totalCostPerSide * 2; // Entry + exit
          const netPnl = grossPnl - totalFees;
          
          // Calculate exit distances (positive = good for the trade)
          const exitDistanceToSL = positionDir === 'LONG'
            ? exitPrice - stopLoss   // Positive = exited above SL
            : stopLoss - exitPrice;  // Positive = exited below SL (short)
          const exitDistanceToTP = positionDir === 'LONG'
            ? takeProfit - exitPrice  // Positive = didn't reach TP
            : exitPrice - takeProfit; // Positive = didn't reach TP (short)
          
          tradeId++;
          trades.push({
            id: tradeId,
            entryTime,
            exitTime: new Date(candle.timestamp).toISOString(),
            direction: positionDir,
            entryPrice,
            exitPrice,
            exitReason,
            grossPnlPercent: grossPnl,
            feesPercent: feePct * 2,
            slippagePercent: slippagePct * 2,
            netPnlPercent: netPnl,
            // ATR & SL/TP data
            entryATR,
            slPrice: stopLoss,
            tpPrice: takeProfit,
            slDistance,
            tpDistance,
            exitDistanceToSL,
            exitDistanceToTP,
            // ADX filter data
            entryADX,
            adxThreshold: variantConfig.adxThreshold,
            adxPassed: !variantConfig.useADX || (entryADX !== null && entryADX >= variantConfig.adxThreshold),
            // MA state at entry
            entryFastMA,
            entrySlowMA,
            // Filter audit (this was a taken trade, not blocked)
            wasBlocked: false,
            blockReason: null
          });
          
          // Update equity
          equity *= (1 + netPnl / 100);
          
          inPosition = false;
        }
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // MARK-TO-MARKET: Include open position P&L in equity calculation
    // This ensures ROI reflects current portfolio value, not just closed trades
    // ═══════════════════════════════════════════════════════════════════════════
    if (inPosition && entryPrice > 0) {
      const lastClose = candles[candles.length - 1].close;
      
      // Calculate unrealized P&L based on position direction
      let openPositionPnl = 0;
      if (positionDir === 'LONG') {
        openPositionPnl = ((lastClose - entryPrice) / entryPrice) * 100;
      } else if (positionDir === 'SHORT') {
        openPositionPnl = ((entryPrice - lastClose) / entryPrice) * 100;
      }
      
      // Subtract estimated exit cost (we'll need to pay fees when closing)
      const unrealizedPnl = openPositionPnl - totalCostPerSide;
      
      // Apply mark-to-market P&L to equity
      equity *= (1 + unrealizedPnl / 100);
    }
    
    // Calculate metrics
    const totalTrades = trades.length;
    const wins = trades.filter(t => t.netPnlPercent > 0).length;
    const winRate = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;
    const netRoi = equity - 100;
    
    // Max drawdown
    let peak = 100;
    let maxDD = 0;
    let runningEquity = 100;
    for (const trade of trades) {
      runningEquity *= (1 + trade.netPnlPercent / 100);
      if (runningEquity > peak) peak = runningEquity;
      const dd = ((peak - runningEquity) / peak) * 100;
      if (dd > maxDD) maxDD = dd;
    }
    
    // Profit factor
    const grossProfit = trades.filter(t => t.netPnlPercent > 0).reduce((sum, t) => sum + t.netPnlPercent, 0);
    const grossLoss = Math.abs(trades.filter(t => t.netPnlPercent < 0).reduce((sum, t) => sum + t.netPnlPercent, 0));
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;
    
    // Sharpe ratio (simplified)
    const returns = trades.map(t => t.netPnlPercent);
    const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
    const stdDev = returns.length > 1
      ? Math.sqrt(returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / (returns.length - 1))
      : 0;
    const sharpeRatio = stdDev > 0 ? (avgReturn / stdDev) * Math.sqrt(252) : 0;
    
    // Trades per day
    const tradesPerDay = config.backtestDays > 0 ? totalTrades / config.backtestDays : 0;
    
    // Apply gates
    const gateResult = this.applyGates(tradesPerDay, trades, config.overtradingThreshold, config.backtestDays);
    
    return {
      variantId,
      useADX: variantConfig.useADX,
      slMultiplier: variantConfig.slMultiplier,
      tpMultiplier: variantConfig.tpMultiplier,
      exitMode: variantConfig.exitMode,
      netRoi,
      trades: totalTrades,
      winRate,
      maxDrawdown: maxDD,
      profitFactor,
      sharpeRatio,
      tradesPerDay,
      gateResult,
      passedAllGates: gateResult.overtradingPassed && gateResult.stabilityPassed,
      tradeLog: trades,
      equityCurve
    };
  }

  /**
   * Apply hard gates: Overtrading + Stability
   */
  private applyGates(
    tradesPerDay: number,
    trades: TradeRecord[] | any[],
    overtradingThreshold: number,
    backtestDays: number
  ): GateResult {
    // Overtrading gate
    const overtradingPassed = tradesPerDay <= overtradingThreshold;
    
    // Stability gate: split into 3 sub-periods
    let stabilityPassed = true;
    let stabilityRatio = 1;
    const subPeriodRois: number[] = [];
    
    if (trades.length >= 3) {
      const third = Math.floor(trades.length / 3);
      const periods = [
        trades.slice(0, third),
        trades.slice(third, third * 2),
        trades.slice(third * 2)
      ];
      
      for (const periodTrades of periods) {
        const periodRoi = periodTrades.reduce((sum: number, t: any) => {
          const pnl = t.netPnlPercent !== undefined ? t.netPnlPercent : t.netPnl || 0;
          return sum + pnl;
        }, 0);
        subPeriodRois.push(periodRoi);
      }
      
      const minRoi = Math.min(...subPeriodRois);
      const maxRoi = Math.max(...subPeriodRois);
      
      // Handle edge cases
      if (maxRoi > 0 && minRoi >= 0) {
        stabilityRatio = minRoi / maxRoi;
      } else if (maxRoi <= 0 && minRoi < 0) {
        // Both negative - check if losses are consistent
        stabilityRatio = Math.abs(maxRoi) > 0 ? Math.abs(minRoi) / Math.abs(maxRoi) : 0;
      } else {
        // Mixed - one positive, one negative
        stabilityRatio = 0;
      }
      
      stabilityPassed = stabilityRatio >= 0.3;
    } else {
      // Not enough trades for stability check - pass by default
      stabilityPassed = true;
      stabilityRatio = 1;
    }
    
    return {
      overtradingPassed,
      tradesPerDay,
      stabilityPassed,
      stabilityRatio,
      subPeriodRois
    };
  }

  /**
   * Calculate ATR (Average True Range)
   */
  private calculateATR(candles: SniperCandle[], period: number): number[] {
    const atr: number[] = new Array(candles.length).fill(NaN);
    const tr: number[] = [];
    
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;
      
      const trueRange = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      tr.push(trueRange);
      
      if (tr.length >= period) {
        const sum = tr.slice(-period).reduce((a, b) => a + b, 0);
        atr[i] = sum / period;
      }
    }
    
    return atr;
  }

  /**
   * Calculate ADX (Average Directional Index)
   */
  private calculateADX(candles: SniperCandle[], period: number): number[] {
    const adx: number[] = new Array(candles.length).fill(NaN);
    
    if (candles.length < period * 2) return adx;
    
    const plusDM: number[] = [];
    const minusDM: number[] = [];
    const tr: number[] = [];
    
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevHigh = candles[i - 1].high;
      const prevLow = candles[i - 1].low;
      const prevClose = candles[i - 1].close;
      
      // True Range
      const trueRange = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      tr.push(trueRange);
      
      // Directional Movement
      const upMove = high - prevHigh;
      const downMove = prevLow - low;
      
      plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
      minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
      
      if (tr.length >= period) {
        const atr = tr.slice(-period).reduce((a, b) => a + b, 0) / period;
        const smoothedPlusDM = plusDM.slice(-period).reduce((a, b) => a + b, 0) / period;
        const smoothedMinusDM = minusDM.slice(-period).reduce((a, b) => a + b, 0) / period;
        
        const plusDI = atr > 0 ? (smoothedPlusDM / atr) * 100 : 0;
        const minusDI = atr > 0 ? (smoothedMinusDM / atr) * 100 : 0;
        
        const dx = (plusDI + minusDI) > 0
          ? (Math.abs(plusDI - minusDI) / (plusDI + minusDI)) * 100
          : 0;
        
        // Simple ADX approximation (should use smoothed DX)
        adx[i] = dx;
      }
    }
    
    return adx;
  }

  /**
   * Simulate what would have happened if a blocked trade was taken
   */
  private simulateBlockedTrade(
    candles: SniperCandle[],
    entryIdx: number,
    direction: 'LONG' | 'SHORT',
    entryPrice: number,
    stopLoss: number,
    takeProfit: number,
    fastMA: number[],
    slowMA: number[],
    variantConfig: VariantConfig,
    config: Phase2Config,
    totalCostPerSide: number
  ): {
    exitPrice: number;
    exitTime: string;
    exitReason: 'TP' | 'SL' | 'MA_Cross' | 'End_Of_Data';
    grossPnl: number;
    netPnl: number;
  } {
    // Walk forward from entry to find exit
    for (let i = entryIdx + 1; i < candles.length; i++) {
      const candle = candles[i];
      const prevFast = fastMA[i - 1];
      const currFast = fastMA[i];
      const prevSlow = slowMA[i - 1];
      const currSlow = slowMA[i];
      
      // Check SL/TP hits
      if (direction === 'LONG') {
        if (candle.low <= stopLoss) {
          const grossPnl = ((stopLoss - entryPrice) / entryPrice) * 100;
          return {
            exitPrice: stopLoss,
            exitTime: new Date(candle.timestamp).toISOString(),
            exitReason: 'SL',
            grossPnl,
            netPnl: grossPnl - (totalCostPerSide * 2)
          };
        }
        if (candle.high >= takeProfit) {
          const grossPnl = ((takeProfit - entryPrice) / entryPrice) * 100;
          return {
            exitPrice: takeProfit,
            exitTime: new Date(candle.timestamp).toISOString(),
            exitReason: 'TP',
            grossPnl,
            netPnl: grossPnl - (totalCostPerSide * 2)
          };
        }
      } else {
        if (candle.high >= stopLoss) {
          const grossPnl = ((entryPrice - stopLoss) / entryPrice) * 100;
          return {
            exitPrice: stopLoss,
            exitTime: new Date(candle.timestamp).toISOString(),
            exitReason: 'SL',
            grossPnl,
            netPnl: grossPnl - (totalCostPerSide * 2)
          };
        }
        if (candle.low <= takeProfit) {
          const grossPnl = ((entryPrice - takeProfit) / entryPrice) * 100;
          return {
            exitPrice: takeProfit,
            exitTime: new Date(candle.timestamp).toISOString(),
            exitReason: 'TP',
            grossPnl,
            netPnl: grossPnl - (totalCostPerSide * 2)
          };
        }
      }
      
      // Check MA cross exit (if OCO_Plus_MA mode)
      if (variantConfig.exitMode === 'OCO_Plus_MA' && !isNaN(prevFast) && !isNaN(currFast)) {
        const bullishCross = prevFast <= prevSlow && currFast > currSlow;
        const bearishCross = prevFast >= prevSlow && currFast < currSlow;
        
        if ((direction === 'LONG' && bearishCross) || (direction === 'SHORT' && bullishCross)) {
          const exitPrice = candle.close;
          const grossPnl = direction === 'LONG'
            ? ((exitPrice - entryPrice) / entryPrice) * 100
            : ((entryPrice - exitPrice) / entryPrice) * 100;
          return {
            exitPrice,
            exitTime: new Date(candle.timestamp).toISOString(),
            exitReason: 'MA_Cross',
            grossPnl,
            netPnl: grossPnl - (totalCostPerSide * 2)
          };
        }
      }
    }
    
    // End of data
    const lastCandle = candles[candles.length - 1];
    const exitPrice = lastCandle.close;
    const grossPnl = direction === 'LONG'
      ? ((exitPrice - entryPrice) / entryPrice) * 100
      : ((entryPrice - exitPrice) / entryPrice) * 100;
    return {
      exitPrice,
      exitTime: new Date(lastCandle.timestamp).toISOString(),
      exitReason: 'End_Of_Data',
      grossPnl,
      netPnl: grossPnl - (totalCostPerSide * 2)
    };
  }
}
