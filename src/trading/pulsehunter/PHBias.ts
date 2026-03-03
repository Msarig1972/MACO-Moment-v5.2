import { PHBias, PHReasonCode } from './PHTypes';
import { calculateEMA } from './PHIndicators';

export function determineBias(candles4h: any[]): { bias: PHBias; code: PHReasonCode } {
  const closes = candles4h.map(c => c[4]);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const diff = (ema20[ema20.length - 1] / ema50[ema50.length - 1] - 1) * 100;
  
  if (diff > 1) return { bias: 'bullish', code: 'BIAS_BULLISH' };
  if (diff < -1) return { bias: 'bearish', code: 'BIAS_BEARISH' };
  return { bias: 'neutral', code: 'BIAS_NEUTRAL' };
}
