import {
  PHDecision,
  PHDecisionPacket,
  PHReasonCode,
  PHRegimeSnapshot,
  PHSupportsSnapshot,
  PHHeatSnapshot,
  PHHtfColor,
  PHHtfFlip,
  PHFatigueTag,
  PHRegime,
  PHBias,
  PH_PROFILES
} from '../PHTypes';
import { PHSoldierState } from '../PHState';
import { validateWarmup } from '../PHWarmupValidator';
import { calculateATR, calculateEMA } from '../PHIndicators';
import { determineBias } from '../PHBias';
import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';

type CandleTuple = [number, number, number, number, number, number];

type HeatInputs = {
  gainerRank: number | null;
  volumeRatio: number;
  attentionEventCount: number;
};

export class PHEvaluatorV12 {
  private readonly STRATEGY_VERSION = 'PH_V1_2_HARNESS';
  private readonly HEAT_POLICY_VERSION = 'heat_v1';
  private readonly CHECKPOINT_INTERVAL_MS = 15 * 60 * 1000;

  evaluate(
    soldierId: string,
    symbol: string,
    state: PHSoldierState,
    candles1d: CandleTuple[],
    candles4h: CandleTuple[],
    candles1h: CandleTuple[],
    candles15m: CandleTuple[],
    heatInputs: HeatInputs
  ): PHDecisionPacket {
    const last = candles15m[candles15m.length - 1];
    const reasonCodes: PHReasonCode[] = [];

    const warmup = validateWarmup(candles1d, candles4h, candles15m);
    const forming4h = this.computeForming4hState(candles15m, state);
    const fatigue = this.compute1hFatigue(candles1h);
    const { regime, regimeClass, regimeReason } = this.classifyD1Regime(candles1d);
    const biasInfo = determineBias(candles4h);

    reasonCodes.push(regimeReason, this.fatigueReason(fatigue.h1.fatigueTag), biasInfo.code);

    const atr = calculateATR(candles15m, 14);
    const atrPct15m = last[4] > 0 ? (atr / last[4]) * 100 : 0;
    const heat = this.computeHeatOverlay(heatInputs, atrPct15m, regime.strictnessK);

    const supports = this.buildSupportsSnapshot(forming4h.flip, biasInfo.bias, fatigue, candles15m, heatInputs, last[4]);
    const signalStrength = this.computeSignalStrength(supports, heat.heatScore);

    let decision: PHDecision = 'HOLD';
    let triggerState: 'long' | 'short' | 'none' = 'none';

    if (forming4h.flip === 'RED_TO_GREEN') triggerState = 'long';
    if (forming4h.flip === 'GREEN_TO_RED') triggerState = 'short';

    if (!warmup.sufficient) {
      reasonCodes.push('WARMUP_INSUFFICIENT');
      decision = 'SKIP';
    } else {
      decision = this.decide(state, triggerState, forming4h.flip, supports, heat.effectiveK, reasonCodes);
    }

    const note = this.buildDecisionNote(decision, supports.countMet, supports.countTotal, heat.effectiveK, forming4h.flip);

    return this.createPacket(
      soldierId,
      symbol,
      state,
      last,
      decision,
      reasonCodes,
      regime,
      regimeClass,
      biasInfo.bias,
      triggerState,
      heat,
      supports,
      forming4h,
      signalStrength,
      note
    );
  }

  private createPacket(
    soldierId: string,
    symbol: string,
    state: PHSoldierState,
    last: CandleTuple,
    decision: PHDecision,
    reasonCodes: PHReasonCode[],
    regime: PHRegimeSnapshot,
    regimeClass: PHRegime,
    bias: PHBias,
    triggerState: 'long' | 'short' | 'none',
    heat: PHHeatSnapshot,
    supports: PHSupportsSnapshot,
    forming4h: {
      blockStartTs: number;
      progressCount: number;
      ohlc: { open: number; high: number; low: number; close: number };
      ha: { open: number; high: number; low: number; close: number };
      color: PHHtfColor;
      flip: PHHtfFlip;
    },
    signalStrength: number,
    decisionNoteShort: string
  ): PHDecisionPacket {
    const profile = PH_PROFILES[state.profileId] || PH_PROFILES.volatile;
    const atr = calculateATR([last], 14);
    const hash = createHash('sha256').update(`${symbol}${last[0]}${last[4]}`).digest('hex').slice(0, 16);
    const checkpointTs = Math.floor((last[0] + this.CHECKPOINT_INTERVAL_MS) / this.CHECKPOINT_INTERVAL_MS) * this.CHECKPOINT_INTERVAL_MS;

    return {
      traceId: uuidv4(),
      timestamp: Date.now(),
      checkpointTs,
      symbol,
      soldierId,
      profileId: state.profileId,
      triggerTF: profile.triggerTF,
      confirmTF: profile.confirmTF,
      regimeTF: profile.regimeTF,
      barTimestamp: last[0],
      candleFingerprint: hash,
      candleClose: last[4],
      features: { atr, atrPercent: last[4] > 0 ? (atr / last[4]) * 100 : 0, volumeScore: last[5], pulseScore: signalStrength, spread: 0 },
      regime,
      regimeClass,
      bias,
      triggerState,
      decision,
      reasonCodes,
      dataQualityFlags: [],
      htf: { ha4hForming: forming4h },
      supports,
      heat,
      signalStrength,
      decisionNoteShort,
      strategyVersion: this.STRATEGY_VERSION,
      configVersion: '1.2.0'
    };
  }

  private decide(
    state: PHSoldierState,
    triggerState: 'long' | 'short' | 'none',
    flip: PHHtfFlip,
    supports: PHSupportsSnapshot,
    effectiveK: number,
    reasonCodes: PHReasonCode[]
  ): PHDecision {
    if (flip === 'RED_TO_GREEN') reasonCodes.push('FORMING_4H_FLIP_BULL');
    if (flip === 'GREEN_TO_RED') reasonCodes.push('FORMING_4H_FLIP_BEAR');

    if (triggerState === 'none') {
      return 'HOLD';
    }

    if (state.position === 'long' && flip === 'GREEN_TO_RED') {
      reasonCodes.push('EXIT_INTENT_SIGNAL');
      return 'EXIT_INTENT_LONG';
    }

    if (state.position === 'short' && flip === 'RED_TO_GREEN') {
      reasonCodes.push('EXIT_INTENT_SIGNAL');
      return 'EXIT_INTENT_SHORT';
    }

    if (state.position !== 'flat') {
      reasonCodes.push('POSITION_GUARD');
      return 'HOLD';
    }

    if (supports.countMet >= effectiveK) {
      reasonCodes.push('SUPPORTS_MET');
      return triggerState === 'long' ? 'ENTER_LONG' : 'ENTER_SHORT';
    }

    reasonCodes.push('SUPPORTS_WEAK');
    return 'SKIP';
  }

  private fatigueReason(tag: PHFatigueTag): PHReasonCode {
    if (tag === 'CLEAN') return 'FATIGUE_CLEAN';
    if (tag === 'DISTRIBUTION') return 'FATIGUE_DISTRIBUTION';
    return 'FATIGUE_MIXED';
  }

  private computeSignalStrength(supports: PHSupportsSnapshot, heatScore: number): number {
    if (supports.countTotal <= 0) return 0;
    const supportScore = (supports.countMet / supports.countTotal) * 100;
    return this.clamp(Math.round(supportScore * 0.7 + heatScore * 0.3), 0, 100);
  }

  private buildDecisionNote(
    decision: PHDecision,
    countMet: number,
    countTotal: number,
    effectiveK: number,
    flip: PHHtfFlip
  ): string {
    const text = `${decision} | flip=${flip} | supports=${countMet}/${countTotal} | K=${effectiveK}`;
    return text.length <= 160 ? text : text.slice(0, 160);
  }

  private classifyD1Regime(candles1d: CandleTuple[]): {
    regime: PHRegimeSnapshot;
    regimeClass: PHRegime;
    regimeReason: PHReasonCode;
  } {
    if (candles1d.length < 25) {
      return {
        regime: { d1Closed: 'NEUTRAL', strictnessK: 4 },
        regimeClass: 'neutral',
        regimeReason: 'REGIME_NEUTRAL'
      };
    }

    const atr = calculateATR(candles1d, 14);
    const close = candles1d[candles1d.length - 1][4] || 1;
    const atrPct = (atr / close) * 100;

    const closes = candles1d.map(c => c[4]);
    const ema7 = calculateEMA(closes, 7);
    const ema21 = calculateEMA(closes, 21);
    const trendDiffPct = (ema7[ema7.length - 1] / (ema21[ema21.length - 1] || 1) - 1) * 100;

    if (atrPct >= 8.5) {
      return {
        regime: { d1Closed: 'CHAOS', strictnessK: 4, inputs: { atrPct, trendDiffPct } },
        regimeClass: 'chaos',
        regimeReason: 'REGIME_CHAOS'
      };
    }

    if (Math.abs(trendDiffPct) >= 1.2 && atrPct >= 2) {
      return {
        regime: { d1Closed: 'TREND', strictnessK: 2, inputs: { atrPct, trendDiffPct } },
        regimeClass: 'trend',
        regimeReason: 'REGIME_TREND_OK'
      };
    }

    if (atrPct < 1.2) {
      return {
        regime: { d1Closed: 'CHOP', strictnessK: 4, inputs: { atrPct, trendDiffPct } },
        regimeClass: 'chop',
        regimeReason: 'REGIME_CHOP'
      };
    }

    return {
      regime: { d1Closed: 'NEUTRAL', strictnessK: 3, inputs: { atrPct, trendDiffPct } },
      regimeClass: 'neutral',
      regimeReason: 'REGIME_NEUTRAL'
    };
  }

  private computeHeatOverlay(heatInputs: HeatInputs, atrPct15m: number, baseK: number): PHHeatSnapshot {
    const rankComponent = heatInputs.gainerRank == null
      ? 0
      : this.clamp((11 - this.clamp(heatInputs.gainerRank, 1, 10)) * 8, 0, 80);
    const volumeComponent = this.clamp(heatInputs.volumeRatio * 8, 0, 20);
    const atrComponent = this.clamp(atrPct15m * 4, 0, 20);
    const attentionComponent = this.clamp(heatInputs.attentionEventCount * 8, 0, 20);
    const heatScore = this.clamp(Math.round(rankComponent + volumeComponent + atrComponent + attentionComponent), 0, 100);

    let heatAdjustment = 0;
    if (heatScore >= 80) {
      heatAdjustment = -1;
    } else if (heatScore <= 30) {
      heatAdjustment = 1;
    }

    return {
      heatScore,
      heatInputs: {
        gainerRank: heatInputs.gainerRank,
        volumeRatio: heatInputs.volumeRatio,
        atrPct15m,
        attentionEventCount: heatInputs.attentionEventCount
      },
      effectiveK: this.clamp(baseK + heatAdjustment, 1, 5),
      policyVersion: this.HEAT_POLICY_VERSION
    };
  }

  private computeForming4hState(candles15m: CandleTuple[], state: PHSoldierState): {
    blockStartTs: number;
    progressCount: number;
    ohlc: { open: number; high: number; low: number; close: number };
    ha: { open: number; high: number; low: number; close: number };
    color: PHHtfColor;
    flip: PHHtfFlip;
  } {
    const last = candles15m[candles15m.length - 1];
    const blockStartTs = Math.floor(last[0] / (4 * 60 * 60 * 1000)) * (4 * 60 * 60 * 1000);
    const inBlock = candles15m.filter(c => c[0] >= blockStartTs).slice(0, 16);

    const o = inBlock[0]?.[1] ?? last[1];
    const h = Math.max(...inBlock.map(c => c[2]));
    const l = Math.min(...inBlock.map(c => c[3]));
    const c = inBlock[inBlock.length - 1]?.[4] ?? last[4];

    const closed4h = this.aggregateClosed4hFrom15m(candles15m, blockStartTs);
    const closedHa = this.computeHaSeries(closed4h);
    const prevClosedHa = closedHa[closedHa.length - 1] || { open: o, high: h, low: l, close: c };

    const haClose = (o + h + l + c) / 4;
    const haOpen = (prevClosedHa.open + prevClosedHa.close) / 2;
    const haHigh = Math.max(h, haOpen, haClose);
    const haLow = Math.min(l, haOpen, haClose);

    const color = this.haColor(haOpen, haClose);
    const lastColor = state.last4hColor || 'DOJI';
    let flip: PHHtfFlip = 'NONE';
    if (lastColor === 'RED' && color === 'GREEN') flip = 'RED_TO_GREEN';
    if (lastColor === 'GREEN' && color === 'RED') flip = 'GREEN_TO_RED';

    return {
      blockStartTs,
      progressCount: inBlock.length,
      ohlc: { open: o, high: h, low: l, close: c },
      ha: { open: haOpen, high: haHigh, low: haLow, close: haClose },
      color,
      flip
    };
  }

  private aggregateClosed4hFrom15m(candles15m: CandleTuple[], currentBlockStartTs: number): CandleTuple[] {
    const groups = new Map<number, CandleTuple[]>();
    for (const candle of candles15m) {
      const blockStartTs = Math.floor(candle[0] / (4 * 60 * 60 * 1000)) * (4 * 60 * 60 * 1000);
      if (blockStartTs >= currentBlockStartTs) continue;
      const list = groups.get(blockStartTs) || [];
      list.push(candle);
      groups.set(blockStartTs, list);
    }

    return Array.from(groups.entries())
      .filter(([, list]) => list.length >= 16)
      .sort((a, b) => a[0] - b[0])
      .map(([blockStartTs, list]) => {
        const bars = list.slice(-16);
        const o = bars[0][1];
        const h = Math.max(...bars.map(b => b[2]));
        const l = Math.min(...bars.map(b => b[3]));
        const c = bars[bars.length - 1][4];
        const v = bars.reduce((sum, b) => sum + b[5], 0);
        return [blockStartTs, o, h, l, c, v] as CandleTuple;
      });
  }

  private compute1hFatigue(candles1h: CandleTuple[]): PHSupportsSnapshot {
    const recent = candles1h.slice(-6);
    if (recent.length === 0) {
      return {
        countMet: 0,
        countTotal: 0,
        flags: {},
        h1: {
          fatigueTag: 'MIXED',
          details: { mixedCount: 0, wickRejects: 0, bodyShrinkPct: 0, oneSidedCount: 0 }
        }
      };
    }

    const colors = recent.map(c => this.haColor(c[1], c[4]));
    let mixedCount = 0;
    let oneSidedCount = 0;
    let wickRejects = 0;

    for (let i = 1; i < recent.length; i++) {
      if (colors[i] !== colors[i - 1]) mixedCount += 1;
    }

    for (const c of recent) {
      const body = Math.abs(c[4] - c[1]);
      const range = Math.max(c[2] - c[3], 1e-9);
      const upperWick = c[2] - Math.max(c[1], c[4]);
      if (body / range > 0.5) oneSidedCount += 1;
      if (upperWick / range > 0.4) wickRejects += 1;
    }

    const earlyBody = Math.abs(recent[0][4] - recent[0][1]);
    const lateBody = Math.abs(recent[recent.length - 1][4] - recent[recent.length - 1][1]);
    const bodyShrinkPct = earlyBody > 0 ? ((earlyBody - lateBody) / earlyBody) * 100 : 0;

    let fatigueTag: PHFatigueTag = 'MIXED';
    if (mixedCount <= 1 && oneSidedCount >= 4 && bodyShrinkPct < 20) {
      fatigueTag = 'CLEAN';
    } else if (mixedCount >= 3 && wickRejects >= 2 && bodyShrinkPct >= 20) {
      fatigueTag = 'DISTRIBUTION';
    }

    return {
      countMet: 0,
      countTotal: 0,
      flags: {},
      h1: {
        fatigueTag,
        details: {
          mixedCount,
          wickRejects,
          bodyShrinkPct: Math.round(bodyShrinkPct * 100) / 100,
          oneSidedCount
        }
      }
    };
  }

  private buildSupportsSnapshot(
    flip: PHHtfFlip,
    bias: PHBias,
    fatigue: PHSupportsSnapshot,
    candles15m: CandleTuple[],
    heatInputs: HeatInputs,
    currentPrice: number
  ): PHSupportsSnapshot {
    const last3 = candles15m.slice(-3);
    const microUp = last3.length >= 2 && last3[last3.length - 1][4] > last3[0][1];
    const microDown = last3.length >= 2 && last3[last3.length - 1][4] < last3[0][1];

    const atr = calculateATR(candles15m, 14);
    const atrPct15m = currentPrice > 0 ? (atr / currentPrice) * 100 : 0;

    const biasAlignedLong = flip === 'RED_TO_GREEN' && bias === 'bullish';
    const biasAlignedShort = flip === 'GREEN_TO_RED' && bias === 'bearish';
    const fatigueFriendly = fatigue.h1.fatigueTag !== 'DISTRIBUTION';
    const microConfirm = (flip === 'RED_TO_GREEN' && microUp) || (flip === 'GREEN_TO_RED' && microDown);
    const heatSupport = (heatInputs.gainerRank ?? 99) <= 10;
    const atrSupport = atrPct15m >= 0.2;

    const flags: Record<string, boolean> = {
      biasAligned: biasAlignedLong || biasAlignedShort,
      fatigueFriendly,
      microConfirm,
      heatSupport,
      atrSupport
    };

    const countTotal = Object.keys(flags).length;
    const countMet = Object.values(flags).filter(Boolean).length;

    return {
      countMet,
      countTotal,
      flags,
      h1: fatigue.h1
    };
  }

  private computeHaSeries(candles: CandleTuple[]): Array<{ open: number; high: number; low: number; close: number }> {
    const series: Array<{ open: number; high: number; low: number; close: number }> = [];
    for (const candle of candles) {
      const [, o, h, l, c] = candle;
      const haClose = (o + h + l + c) / 4;
      const prev = series[series.length - 1];
      const haOpen = prev ? (prev.open + prev.close) / 2 : (o + c) / 2;
      const haHigh = Math.max(h, haOpen, haClose);
      const haLow = Math.min(l, haOpen, haClose);
      series.push({ open: haOpen, high: haHigh, low: haLow, close: haClose });
    }
    return series;
  }

  private haColor(open: number, close: number): PHHtfColor {
    const diffPct = Math.abs((close - open) / (open || 1)) * 100;
    if (diffPct < 0.03) return 'DOJI';
    return close >= open ? 'GREEN' : 'RED';
  }

  private clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
  }
}
