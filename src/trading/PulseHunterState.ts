/**
 * PulseHunterState - Configuration and state for PulseHunter soldiers
 * 
 * Phase 2A: Dry-run signal generation with EMA pullback strategy
 * - Long-only by default
 * - EMA20 trend filter
 * - Pullback confirmation (N consecutive red candles)
 * - Green candle breakout for entry
 */

export interface PulseHunterConfig {
  // Strategy parameters
  timeframe: string;           // Default: '15m'
  emaPeriod: number;           // Default: 20
  pullbackBars: number;        // Default: 2 (minimum red candles for pullback)
  
  // Risk management (dry-run only in Phase 2A)
  tpMultiplier: number;        // Take profit R multiple (default: 2.0)
  maxBarsInTrade: number;      // Max holding period in bars (default: 20)
  
  // Claiming
  claimCooldownMs: number;     // Cooldown before claiming new symbol (default: 300000 = 5min)
  maxClaimAge: number;         // Max age of claim before release (default: 3600000 = 1hr)
}

export interface PulseHunterState {
  // Current claim
  claimedSymbol: string | null;
  claimTimestamp: number | null;
  
  // Trading state (dry-run)
  position: 'flat' | 'long';
  entryPrice: number | null;
  entryTimestamp: number | null;
  entryBarIndex: number | null;  // Track bars in trade
  stopLoss: number | null;       // EMA20 level
  takeProfit: number | null;     // Entry + (Entry - SL) * tpMultiplier
  
  // Signal tracking
  lastSignalTimestamp: number | null;
  lastProcessedCandleTimestamp: number | null;
  
  // Performance tracking
  totalSignals: number;
  
  // Klines efficiency tracking
  totalOhlcvCalls: number;       // Total fetchOHLCV calls made
  lastCycleOhlcvCalls: number;   // Calls in last cycle
}

export const DEFAULT_PULSEHUNTER_CONFIG: PulseHunterConfig = {
  timeframe: '15m',
  emaPeriod: 20,
  pullbackBars: 2,
  tpMultiplier: 2.0,
  maxBarsInTrade: 20,
  claimCooldownMs: 300000,  // 5 minutes
  maxClaimAge: 3600000,     // 1 hour
};

export const DEFAULT_PULSEHUNTER_STATE: PulseHunterState = {
  claimedSymbol: null,
  claimTimestamp: null,
  position: 'flat',
  entryPrice: null,
  entryTimestamp: null,
  entryBarIndex: null,
  stopLoss: null,
  takeProfit: null,
  lastSignalTimestamp: null,
  lastProcessedCandleTimestamp: null,
  totalSignals: 0,
  totalOhlcvCalls: 0,
  lastCycleOhlcvCalls: 0,
};
