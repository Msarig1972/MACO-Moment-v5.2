/**
 * PulseHunter Core Types - Backend is source of truth
 */

export type PHDecision =
  | 'HOLD'
  | 'CANDIDATE'
  | 'ENTER_LONG'
  | 'ENTER_SHORT'
  | 'EXIT'
  | 'SKIP'
  | 'EXIT_INTENT_LONG'
  | 'EXIT_INTENT_SHORT';

export type PHReasonCode = 
  | 'REGIME_FLAT' | 'REGIME_CHAOS' | 'REGIME_TREND_OK'
  | 'REGIME_NEUTRAL' | 'REGIME_CHOP'
  | 'BIAS_BULLISH' | 'BIAS_BEARISH' | 'BIAS_NEUTRAL' | 'BIAS_FAIL'
  | 'PULSE_DETECTED' | 'PULSE_OK' | 'PULSE_WEAK' | 'PULSE_OPPOSITE'
  | 'SPREAD_OK' | 'SPREAD_FAIL' | 'VOLUME_OK' | 'VOLUME_LOW'
  | 'WARMUP_INSUFFICIENT' | 'COOLDOWN_ACTIVE' | 'EMERGENCY_STOP'
  | 'INVALIDATION' | 'TRAILING_STOP' | 'BIAS_FLIP' | 'TIME_EXIT'
  | 'FORMING_4H_FLIP_BULL' | 'FORMING_4H_FLIP_BEAR'
  | 'FATIGUE_CLEAN' | 'FATIGUE_MIXED' | 'FATIGUE_DISTRIBUTION'
  | 'SUPPORTS_MET' | 'SUPPORTS_WEAK'
  | 'MICRO_CONFIRM' | 'MICRO_REJECT'
  | 'HEAT_HIGH' | 'HEAT_LOW'
  | 'EXIT_INTENT_SIGNAL' | 'POSITION_GUARD'
  | 'EXIT_GATE_PENDING' | 'EXIT_GATE_CONFIRMED' | 'EXIT_GATE_IGNORED'
  | 'HARD_SL_HIT' | 'HARD_TP_HIT'
  | 'INSUFFICIENT_15M_HISTORY' | 'INSUFFICIENT_1H_HISTORY'
  | 'INSUFFICIENT_4H_HISTORY' | 'INSUFFICIENT_1D_HISTORY'
  | 'INSUFFICIENT_HISTORY_15M' | 'INSUFFICIENT_HISTORY_1H'
  | 'INSUFFICIENT_HISTORY_4H' | 'INSUFFICIENT_HISTORY_1D'
  | 'YOUNG_LISTING' | 'INVALID_SYMBOL_FORMAT' | 'UNSUPPORTED_MARKET'
  | 'EXIT_INTENT_CREATED' | 'EXIT_INTENT_PERSISTING' | 'EXIT_INTENT_CONFIRMED'
  | 'RUNNER_ASSIGNED' | 'ENTRY_QUEUED';

export type PHRegime = 'trend' | 'neutral' | 'chop' | 'flat' | 'chaos';
export type PHBias = 'bullish' | 'bearish' | 'neutral';

export type PHD1ClosedRegime = 'TREND' | 'NEUTRAL' | 'CHOP' | 'CHAOS';
export type PHHtfColor = 'GREEN' | 'RED' | 'DOJI';
export type PHHtfFlip = 'RED_TO_GREEN' | 'GREEN_TO_RED' | 'NONE';
export type PHFatigueTag = 'CLEAN' | 'MIXED' | 'DISTRIBUTION';

export type PHDataQualityFlag =
  | 'DATA_RECOVERY_USED_5M'
  | 'DATA_RECOVERY_USED_3M'
  | 'DATA_RECOVERY_USED_1M'
  | 'DATA_RECOVERY_FALLBACK_PREV';

export interface PHRegimeSnapshot {
  d1Closed: PHD1ClosedRegime;
  strictnessK: number;
  inputs?: Record<string, number>;
}

export interface PHHtfFormingSnapshot {
  blockStartTs: number;
  progressCount: number;
  ohlc: { open: number; high: number; low: number; close: number };
  ha: { open: number; high: number; low: number; close: number };
  color: PHHtfColor;
  flip: PHHtfFlip;
}

export interface PHFatigueDetails {
  mixedCount: number;
  wickRejects: number;
  bodyShrinkPct: number;
  oneSidedCount: number;
}

export interface PHSupportsSnapshot {
  countMet: number;
  countTotal: number;
  flags: Record<string, boolean>;
  h1: {
    fatigueTag: PHFatigueTag;
    details: PHFatigueDetails;
  };
}

export interface PHHeatSnapshot {
  heatScore: number;
  heatInputs: {
    gainerRank: number | null;
    volumeRatio: number;
    atrPct15m: number;
    attentionEventCount: number;
  };
  effectiveK: number;
  policyVersion: string;
}

export interface PHDecisionPacket {
  traceId: string;
  timestamp: number;
  checkpointTs: number;
  symbol: string;
  soldierId: string;
  profileId: string;
  triggerTF: string;
  confirmTF: string;
  regimeTF: string;
  barTimestamp: number;
  candleFingerprint: string;
  candleClose: number;
  features: {
    atr: number;
    atrPercent: number;
    volumeScore: number;
    pulseScore: number;
    spread: number;
  };
  regime: PHRegimeSnapshot;
  regimeClass: PHRegime;
  bias: PHBias;
  triggerState: PHPulseDirection;
  decision: PHDecision;
  reasonCodes: PHReasonCode[];
  dataQualityFlags: PHDataQualityFlag[];
  htf: {
    ha4hForming: PHHtfFormingSnapshot;
  };
  supports: PHSupportsSnapshot;
  heat: PHHeatSnapshot;
  signalStrength: number;
  decisionNoteShort: string;
  exitIntent?: {
    state: 'NONE' | 'CREATED' | 'CONFIRMED' | 'IGNORED';
    createdTs: number | null;
    confirmedTs: number | null;
    gatesMet: string[];
    persistCount: number;
  };
  execution?: {
    taken: boolean;
    skipReason?: string;
    runnerId?: string | null;
    queued?: boolean;
    queueDepth?: number;
  };
  availableBars?: {
    '15m': number;
    '1h': number;
    '4h': number;
    '1d': number;
  };
  strategyVersion: string;
  configVersion: string;
}

export type PHPulseDirection = 'long' | 'short' | 'none';

export interface PHProfile {
  id: string;
  name: string;
  triggerTF: string;
  confirmTF: string;
  regimeTF: string;
  emergencyStopATRMultiple: number;
  trailingStopATRMultiple: number;
  maxTradeDurationHours: number;
}

export const PH_PROFILES: Record<string, PHProfile> = {
  volatile: {
    id: 'volatile',
    name: 'Volatile (15m trigger)',
    triggerTF: '15m',
    confirmTF: '4h',
    regimeTF: '1d',
    emergencyStopATRMultiple: 5,
    trailingStopATRMultiple: 2,
    maxTradeDurationHours: 48
  },
  majors: {
    id: 'majors',
    name: 'Majors Top20 (1H trigger)',
    triggerTF: '1h',
    confirmTF: '4h',
    regimeTF: '1d',
    emergencyStopATRMultiple: 3,
    trailingStopATRMultiple: 1.5,
    maxTradeDurationHours: 72
  }
};
