export interface RiskScoringThresholds {
  volatilityHigh: number; // e.g., 0.05 = 5%
  volatilityLow: number;  // e.g., 0.02 = 2%
  winRatePoor: number;    // e.g., 0.4
  winRateExcellent: number; // e.g., 0.65
  poorWinRateMultiplier: number; // e.g., 0.7
  excellentWinRateMultiplier: number; // e.g., 1.2
  slEnabledBonus: number; // e.g., 1.2 (legacy fallback)
  slDisabledPenalty: number; // e.g., 0.8
  phasePenaltyHighVolatilityHtf1hMultiplier: number; // e.g., 0.6 (40% reduction)
  phasePenaltyMaxDrawdownHighMultiplier: number; // e.g., 0.5 (50% reduction)
  maxDrawdownDanger: number; // e.g., 0.4 = 40%
  maxDrawdownWarn: number; // e.g., 0.3 = 30%
  // Volatility-matched SL scoring thresholds
  slVolatilityMatchExcellent: number; // SL distance >= coinVol * this => excellent match (1.4x)
  slVolatilityMatchGood: number; // SL distance >= coinVol * this => good match (1.2x)
  slVolatilityMatchExcellentBonus: number; // 1.4x for excellent SL-volatility match
  slVolatilityMatchGoodBonus: number; // 1.2x for good SL-volatility match
  slVolatilityMatchPoorPenalty: number; // 0.9x for tight SL on volatile coin
  // Whipsaw penalty thresholds
  whipsawSlHitRateThreshold: number; // e.g., 0.25 = 25% SL hit rate triggers penalty
  whipsawPenaltyMultiplier: number; // e.g., 0.7 = 30% penalty for high SL hit rate
}

export const DEFAULT_RISK_SCORING_THRESHOLDS: RiskScoringThresholds = {
  volatilityHigh: 0.05,
  volatilityLow: 0.02,
  winRatePoor: 0.4,
  winRateExcellent: 0.65,
  poorWinRateMultiplier: 0.7,
  excellentWinRateMultiplier: 1.2,
  slEnabledBonus: 1.2,
  slDisabledPenalty: 0.8,
  phasePenaltyHighVolatilityHtf1hMultiplier: 0.6,
  phasePenaltyMaxDrawdownHighMultiplier: 0.5,
  maxDrawdownDanger: 0.4,
  maxDrawdownWarn: 0.3,
  // Volatility-matched SL scoring: reward SL distance that matches coin volatility
  slVolatilityMatchExcellent: 1.5, // SL distance >= coinVol * 1.5 => excellent (ATR3x on 8% coin)
  slVolatilityMatchGood: 1.0, // SL distance >= coinVol * 1.0 => good (ATR1x on 8% coin)
  slVolatilityMatchExcellentBonus: 1.4, // 40% bonus for excellent SL-volatility match
  slVolatilityMatchGoodBonus: 1.2, // 20% bonus for good SL-volatility match
  slVolatilityMatchPoorPenalty: 0.9, // 10% penalty for tight SL on volatile coin
  // Whipsaw penalty: penalize strategies with high SL hit rates
  whipsawSlHitRateThreshold: 0.25, // 25% SL hit rate triggers penalty
  whipsawPenaltyMultiplier: 0.7 // 30% penalty for high SL hit rate
};
