import { PHPulseDirection, PHReasonCode } from './PHTypes';

export function detectPulse(candlesLtf: any[]): { direction: PHPulseDirection; score: number; code: PHReasonCode } {
  const last = candlesLtf[candlesLtf.length - 1];
  const prev5 = candlesLtf.slice(-6, -1);
  const avgVol = prev5.reduce((s, c) => s + c[5], 0) / 5;
  const volRatio = last[5] / avgVol;
  const pctChange = ((last[4] - last[1]) / last[1]) * 100;
  
  if (volRatio > 2 && Math.abs(pctChange) > 0.5) {
    const score = volRatio * Math.abs(pctChange);
    return {
      direction: pctChange > 0 ? 'long' : 'short',
      score,
      code: 'PULSE_DETECTED'
    };
  }
  
  return { direction: 'none', score: 0, code: 'PULSE_WEAK' };
}
