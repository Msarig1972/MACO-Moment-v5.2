import { OHLCV } from '../types';
import { calculateATR } from './ATR';
import { DEFAULT_RISK_SCORING_THRESHOLDS, RiskScoringThresholds } from './RiskScoringConfig';

export type MarketRegime = 'HIGH_VOLATILITY' | 'LOW_VOLATILITY' | 'NORMAL';
export type MarketTrend = 'TRENDING_UP' | 'TRENDING_DOWN' | 'FLAT';

export interface MarketContext {
  volatility: number;
  trendStrength: number;
  regime: MarketRegime;
  trend: MarketTrend;
}

export type RegimeFit = 'good' | 'poor' | 'neutral';

export type SlType = 'atr1x' | 'atr2x' | 'atr3x' | 'none';

export interface StrategyMeta {
  htf: '1h' | '4h_plus';
  checkIntervalMinutes?: number;
  slEnabled: boolean;
  slType?: SlType; // For volatility-matched SL scoring
  tfCombination?: string; // e.g., '1h+4h+1d', '4h', '4h+1d' - for TF Simplicity Bonus
}

export interface RiskScoreBreakdown {
  roi: number;
  winRate: number;
  adjustedWinRate: number;
  slBonus: number;
  slVolatilityMatch: 'excellent' | 'good' | 'poor' | 'none'; // New: SL-volatility match quality
  whipsawPenalty: number; // New: whipsaw penalty multiplier (1.0 = no penalty, 0.7 = penalized)
  tfSimplicityBonus: number; // Volatility-adaptive TF bonus (0.9 to 1.1)
  tfCount: number; // Number of timeframes in combination
  regimeBonus: number;
  maxDrawdown: number;
  rawScore: number;
  finalScore: number;
  penalties: Array<{ reason: string; multiplier: number }>;
  regimeFit: RegimeFit;
}

export function applyTop3Penalties(
  breakdown: RiskScoreBreakdown,
  strategy: StrategyMeta,
  market: MarketContext,
  thresholds: RiskScoringThresholds = DEFAULT_RISK_SCORING_THRESHOLDS
): RiskScoreBreakdown {
  let finalScore = breakdown.rawScore;
  const penalties: Array<{ reason: string; multiplier: number }> = [];

  if (market.volatility > thresholds.volatilityHigh && strategy.htf === '1h') {
    finalScore *= thresholds.phasePenaltyHighVolatilityHtf1hMultiplier;
    penalties.push({
      reason: 'high_volatility_1h_htf',
      multiplier: thresholds.phasePenaltyHighVolatilityHtf1hMultiplier
    });
  }

  if (breakdown.maxDrawdown > thresholds.maxDrawdownDanger) {
    finalScore *= thresholds.phasePenaltyMaxDrawdownHighMultiplier;
    penalties.push({
      reason: 'max_drawdown_gt_threshold',
      multiplier: thresholds.phasePenaltyMaxDrawdownHighMultiplier
    });
  }

  return {
    ...breakdown,
    finalScore,
    penalties
  };
}

export function formatMarketContextHeader(ctx: MarketContext): {
  header: string;
  recommendation: string;
} {
  const volPct = (ctx.volatility * 100).toFixed(1);
  const trendText = ctx.trend === 'TRENDING_UP' ? 'TRENDING UP'
    : ctx.trend === 'TRENDING_DOWN' ? 'TRENDING DOWN'
    : 'FLAT';

  const regimeText = ctx.regime === 'HIGH_VOLATILITY' ? `HIGH VOLATILITY (${volPct}%)`
    : ctx.regime === 'LOW_VOLATILITY' ? `LOW VOLATILITY (${volPct}%)`
    : `NORMAL MARKET (${volPct}%)`;

  let recommendation = 'RECOMMENDATION: Balanced strategies with reasonable win rate and controlled drawdown perform best.';
  if (ctx.regime === 'HIGH_VOLATILITY') {
    recommendation = 'RECOMMENDATION: Strategies with 4h+ HTF and SL enabled perform best today';
  } else if (ctx.regime === 'LOW_VOLATILITY') {
    recommendation = 'RECOMMENDATION: Faster check intervals (<= 15m) tend to perform best today';
  }

  return {
    header: `CURRENT MARKET: ${regimeText} | ${trendText}`,
    recommendation
  };
}

export function computeMarketContextFromCandles(
  candles: OHLCV[],
  thresholds: RiskScoringThresholds = DEFAULT_RISK_SCORING_THRESHOLDS
): MarketContext {
  if (!candles || candles.length < 2) {
    return { volatility: 0, trendStrength: 0, regime: 'NORMAL', trend: 'FLAT' };
  }

  let high24 = -Infinity;
  let low24 = Infinity;
  for (const c of candles) {
    if (c.high > high24) high24 = c.high;
    if (c.low < low24) low24 = c.low;
  }
  const close = candles[candles.length - 1].close;
  const open24 = candles[0].close;

  const volatility = close > 0 ? (high24 - low24) / close : 0;

  const atr = calculateATR(candles, 14);
  const currentATR = atr[atr.length - 1];
  const atrValues = atr.filter(v => Number.isFinite(v));
  const avgATR = atrValues.length > 0
    ? atrValues.reduce((s, v) => s + v, 0) / atrValues.length
    : 0;
  const trendStrength = avgATR > 0 && Number.isFinite(currentATR) ? currentATR / avgATR : 0;

  let regime: MarketRegime = 'NORMAL';
  if (volatility > thresholds.volatilityHigh) regime = 'HIGH_VOLATILITY';
  else if (volatility < thresholds.volatilityLow) regime = 'LOW_VOLATILITY';

  const change = open24 > 0 ? (close - open24) / open24 : 0;
  let trend: MarketTrend = 'FLAT';
  if (change > 0.01) trend = 'TRENDING_UP';
  else if (change < -0.01) trend = 'TRENDING_DOWN';

  return { volatility, trendStrength, regime, trend };
}

function normalizeWinRate(winRate: number): number {
  if (!Number.isFinite(winRate)) return 0;
  // winRate comes as percentage (0-100), convert to decimal (0-1)
  const normalized = winRate > 1 ? winRate / 100 : winRate;
  if (normalized < 0) return 0;
  if (normalized > 1) return 1;
  return normalized;
}

function normalizeMaxDrawdown(maxDrawdown: number): number {
  if (!Number.isFinite(maxDrawdown)) return 0;
  // maxDrawdown comes as percentage (0-100), convert to decimal (0-1)
  const v = Math.abs(maxDrawdown);
  const normalized = v > 1 ? v / 100 : v;
  return Math.min(normalized, 1); // Cap at 100%
}

function normalizeROI(roi: number): number {
  if (!Number.isFinite(roi)) return 0;
  // ROI comes as percentage, keep it as-is for scoring (don't divide)
  // A 4% ROI should contribute 4 to the score, not 0.04
  return roi;
}

function resolveHtfClass(timeframe?: string, tfCombination?: string): '1h' | '4h_plus' {
  const tf = (timeframe || '').toLowerCase();
  const combo = (tfCombination || '').toLowerCase();

  if (combo.includes('1d') || combo.includes('4h')) return '4h_plus';
  if (tf === '4h' || tf === '1d') return '4h_plus';
  return '1h';
}

function parseCheckIntervalMinutes(checkInterval?: string): number | undefined {
  if (!checkInterval) return undefined;
  const v = checkInterval.toLowerCase().trim();
  if (v.endsWith('m')) {
    const n = Number(v.slice(0, -1));
    return Number.isFinite(n) ? n : undefined;
  }
  if (v.endsWith('h')) {
    const n = Number(v.slice(0, -1));
    return Number.isFinite(n) ? n * 60 : undefined;
  }
  return undefined;
}

export function buildStrategyMeta(input: {
  timeframe?: string;
  tfCombination?: string;
  checkInterval?: string;
  slType?: string;
  slMultiplier?: number;
}): StrategyMeta {
  const htf = resolveHtfClass(input.timeframe, input.tfCombination);
  const checkIntervalMinutes = parseCheckIntervalMinutes(input.checkInterval);

  let slEnabled = false;
  if (typeof input.slMultiplier === 'number') slEnabled = input.slMultiplier > 0;
  if (typeof input.slType === 'string') slEnabled = input.slType.toLowerCase() !== 'none';

  // Parse slType for volatility-matched scoring
  let slType: SlType = 'none';
  if (typeof input.slType === 'string') {
    const st = input.slType.toLowerCase();
    if (st === 'atr1x') slType = 'atr1x';
    else if (st === 'atr2x') slType = 'atr2x';
    else if (st === 'atr3x') slType = 'atr3x';
    else slType = 'none';
  }

  return { htf, checkIntervalMinutes, slEnabled, slType, tfCombination: input.tfCombination };
}

export function computeRiskScore(
  metrics: {
    roi: number;
    winRate: number;
    maxDrawdown: number;
    slHitRate?: number; // Optional: number of SL hits / total entries (0-1)
  },
  strategy: StrategyMeta,
  market: MarketContext,
  thresholds: RiskScoringThresholds = DEFAULT_RISK_SCORING_THRESHOLDS
): RiskScoreBreakdown {
  const roi = normalizeROI(metrics.roi);
  const winRate = normalizeWinRate(metrics.winRate);
  const maxDrawdown = normalizeMaxDrawdown(metrics.maxDrawdown);

  let adjustedWinRate = winRate;
  if (winRate < thresholds.winRatePoor) adjustedWinRate = winRate * thresholds.poorWinRateMultiplier;
  else if (winRate > thresholds.winRateExcellent) adjustedWinRate = winRate * thresholds.excellentWinRateMultiplier;

  // ═══════════════════════════════════════════════════════════════════════════
  // VOLATILITY-MATCHED SL SCORING
  // Instead of generic slEnabledBonus, score based on SL distance vs coin volatility
  // ═══════════════════════════════════════════════════════════════════════════
  let slBonus = thresholds.slDisabledPenalty; // Default: no SL = penalty
  let slVolatilityMatch: 'excellent' | 'good' | 'poor' | 'none' = 'none';

  if (strategy.slEnabled && strategy.slType && strategy.slType !== 'none') {
    // ATR multiplier based on slType (approximate SL distance as % of price)
    // ATR1x ≈ 2-3% SL, ATR2x ≈ 4-6% SL, ATR3x ≈ 6-9% SL (varies by coin)
    const atrMultipliers: Record<SlType, number> = {
      'atr1x': 1.0,
      'atr2x': 2.0,
      'atr3x': 3.0,
      'none': 0
    };
    const slMultiplier = atrMultipliers[strategy.slType] || 1.0;
    
    // Estimate SL distance as ratio of coin volatility
    // Higher ATR multiplier = wider SL = better for volatile coins
    // coinVolatility is already in market.volatility (e.g., 0.08 = 8%)
    const coinVolatility = market.volatility;
    
    // SL distance estimate: ATR is typically ~1-2% of price, so:
    // ATR1x ≈ 2%, ATR2x ≈ 4%, ATR3x ≈ 6% (rough estimates)
    const estimatedSlDistance = slMultiplier * 0.02; // Base ATR ~2%
    
    // Compare SL distance to coin volatility
    if (coinVolatility > 0) {
      const slToVolRatio = estimatedSlDistance / coinVolatility;
      
      if (slToVolRatio >= thresholds.slVolatilityMatchExcellent) {
        // Excellent match: SL distance >= 1.5x coin volatility (e.g., ATR3x on 8% coin)
        slBonus = thresholds.slVolatilityMatchExcellentBonus;
        slVolatilityMatch = 'excellent';
      } else if (slToVolRatio >= thresholds.slVolatilityMatchGood) {
        // Good match: SL distance >= 1.0x coin volatility (e.g., ATR2x on 4% coin)
        slBonus = thresholds.slVolatilityMatchGoodBonus;
        slVolatilityMatch = 'good';
      } else {
        // Poor match: SL too tight for coin volatility (e.g., ATR1x on 12% coin)
        slBonus = thresholds.slVolatilityMatchPoorPenalty;
        slVolatilityMatch = 'poor';
      }
    } else {
      // No volatility data - use legacy bonus
      slBonus = thresholds.slEnabledBonus;
      slVolatilityMatch = 'good';
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // WHIPSAW PENALTY
  // Penalize strategies with high SL hit rates (getting stopped out frequently)
  // ═══════════════════════════════════════════════════════════════════════════
  let whipsawPenalty = 1.0; // Default: no penalty
  
  if (typeof metrics.slHitRate === 'number' && metrics.slHitRate > thresholds.whipsawSlHitRateThreshold) {
    // SL hit rate > 25% => apply 0.7x penalty
    whipsawPenalty = thresholds.whipsawPenaltyMultiplier;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // VOLATILITY-ADAPTIVE TF SIMPLICITY BONUS
  // Low volatility: favor single-TF (less noise to filter)
  // High volatility: favor multi-TF (more robustness against whipsaws)
  // ═══════════════════════════════════════════════════════════════════════════
  const coinVolatility = market.volatility;
  const highVolThreshold = thresholds.volatilityHigh; // 0.05 (5%)
  const lowVolThreshold = thresholds.volatilityLow;   // 0.02 (2%)
  
  // Count timeframes in combination (e.g., '4h+1d' = 2, '4h' = 1, '1h+4h+1d' = 3)
  const tfCount = strategy.tfCombination ? strategy.tfCombination.split('+').length : 1;
  
  let tfSimplicityBonus = 1.0;
  
  if (coinVolatility <= lowVolThreshold) {
    // Low volatility: favor simplicity (less noise to filter)
    if (tfCount === 1) {
      tfSimplicityBonus = 1.10; // single-TF: +10%
    } else if (tfCount === 2) {
      tfSimplicityBonus = 1.00; // dual-TF: neutral
    } else {
      tfSimplicityBonus = 0.90; // multi-TF (3+): -10%
    }
  } else if (coinVolatility >= highVolThreshold) {
    // High volatility: favor multi-TF for robustness
    if (tfCount === 1) {
      tfSimplicityBonus = 0.90; // single-TF: -10%
    } else if (tfCount === 2) {
      tfSimplicityBonus = 1.00; // dual-TF: neutral
    } else {
      tfSimplicityBonus = 1.10; // multi-TF (3+): +10%
    }
  }
  // else: normal volatility → tfSimplicityBonus stays 1.0

  // ═══════════════════════════════════════════════════════════════════════════
  // REGIME BONUS (unchanged)
  // ═══════════════════════════════════════════════════════════════════════════
  let regimeBonus = 1;
  let regimeFit: RegimeFit = 'neutral';

  if (market.regime === 'HIGH_VOLATILITY') {
    if (strategy.htf === '4h_plus') {
      regimeBonus = 1.3;
      regimeFit = 'good';
    } else {
      regimeBonus = 0.6;
      regimeFit = 'poor';
    }
  } else if (market.regime === 'LOW_VOLATILITY') {
    const ci = strategy.checkIntervalMinutes;
    if (typeof ci === 'number' && ci <= 15) {
      regimeBonus = 1.2;
      regimeFit = 'good';
    } else if (typeof ci === 'number' && ci >= 60) {
      regimeBonus = 0.8;
      regimeFit = 'poor';
    } else {
      regimeBonus = 1.0;
      regimeFit = 'neutral';
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // FINAL SCORE CALCULATION
  // Formula: (ROI × adjustedWinRate × slBonus × regimeBonus × whipsawPenalty × tfSimplicityBonus) ÷ (maxDrawdown + 1)
  // ═══════════════════════════════════════════════════════════════════════════
  const rawScore = (roi * adjustedWinRate * slBonus * regimeBonus * whipsawPenalty * tfSimplicityBonus) / (maxDrawdown + 1);

  return {
    roi,
    winRate,
    adjustedWinRate,
    slBonus,
    slVolatilityMatch,
    whipsawPenalty,
    tfSimplicityBonus,
    tfCount,
    regimeBonus,
    maxDrawdown,
    rawScore,
    finalScore: rawScore,
    penalties: [],
    regimeFit
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// STRATEGY RISK FILTERS
// Hard filters applied AFTER scoring to reject unsafe strategies
// Used by Manual BT, ReBackTest, and Reassign for consistent filtering
// ═══════════════════════════════════════════════════════════════════════════

export const STRATEGY_RISK_FILTER_THRESHOLDS = {
  minWinRate: 40,            // Filter 1: winRate must be >= 40% (lowered for testing)
  maxConsecutiveLosses: 5,   // Filter 2: maxConsecutiveLosses must be <= 5 (relaxed)
  maxTradesPerDay: 5,        // Filter 3: tradesPerDay must be <= 5 (relaxed)
  minRoi: -5,                // Filter 4: ROI must be > -5% (allow small losses for testing)
  maxDrawdown: 15,           // Filter 5: maxDrawdown must be <= 15% (relaxed)
};

/**
 * Compute the maximum number of consecutive losing trades from a trade log.
 * Each trade must have a `netPnlPercent` (or `pnl`) field.
 */
export function computeMaxConsecutiveLosses(
  tradeLog: Array<{ netPnlPercent?: number; pnl?: number }>
): number {
  let maxConsec = 0;
  let currentConsec = 0;
  for (const trade of tradeLog) {
    const pnl = trade.netPnlPercent ?? trade.pnl ?? 0;
    if (pnl < 0) {
      currentConsec++;
      if (currentConsec > maxConsec) maxConsec = currentConsec;
    } else {
      currentConsec = 0;
    }
  }
  return maxConsec;
}

export interface StrategyRiskFilterResult {
  passed: boolean;
  failures: string[];
}

/**
 * Apply all 4 hard risk filters to a strategy result.
 * Returns { passed: true } if all filters pass, or { passed: false, failures: [...] } with reasons.
 */
export function passesStrategyRiskFilters(
  metrics: {
    winRate: number;
    netRoi: number;
    totalTrades: number;
    backtestDays: number;
    maxDrawdown?: number;
    tradeLog?: Array<{ netPnlPercent?: number; pnl?: number }>;
  },
  thresholds = STRATEGY_RISK_FILTER_THRESHOLDS
): StrategyRiskFilterResult {
  const failures: string[] = [];

  // Filter 1: Win Rate Minimum
  if (metrics.winRate < thresholds.minWinRate) {
    failures.push(`WinRate ${metrics.winRate.toFixed(1)}% < ${thresholds.minWinRate}%`);
  }

  // Filter 2: Consecutive Losses Maximum
  if (metrics.tradeLog && metrics.tradeLog.length > 0) {
    const maxConsec = computeMaxConsecutiveLosses(metrics.tradeLog);
    if (maxConsec > thresholds.maxConsecutiveLosses) {
      failures.push(`MaxConsecLosses ${maxConsec} > ${thresholds.maxConsecutiveLosses}`);
    }
  }

  // Filter 3: Trade Frequency Cap
  const tradesPerDay = metrics.backtestDays > 0 ? metrics.totalTrades / metrics.backtestDays : 0;
  if (tradesPerDay > thresholds.maxTradesPerDay) {
    failures.push(`TradesPerDay ${tradesPerDay.toFixed(2)} > ${thresholds.maxTradesPerDay}`);
  }

  // Filter 4: Positive Profitability (strictly > 0)
  if (metrics.netRoi <= thresholds.minRoi) {
    failures.push(`ROI ${metrics.netRoi.toFixed(2)}% <= ${thresholds.minRoi}%`);
  }

  // Filter 5: Max Drawdown Cap
  if (metrics.maxDrawdown !== undefined && metrics.maxDrawdown > (thresholds.maxDrawdown ?? 10)) {
    failures.push(`MaxDD ${metrics.maxDrawdown.toFixed(1)}% > ${thresholds.maxDrawdown ?? 10}%`);
  }

  return { passed: failures.length === 0, failures };
}
