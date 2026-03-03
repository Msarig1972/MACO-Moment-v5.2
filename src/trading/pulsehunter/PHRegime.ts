import { PHRegime, PHReasonCode } from './PHTypes';
import { calculateATR } from './PHIndicators';

export function classifyRegime(candles1d: any[]): { regime: PHRegime; code: PHReasonCode } {
  const atr = calculateATR(candles1d, 14);
  const close = candles1d[candles1d.length - 1][4];
  const atrPct = (atr / close) * 100;
  
  if (atrPct > 8) return { regime: 'chaos', code: 'REGIME_CHAOS' };
  if (atrPct < 2) return { regime: 'flat', code: 'REGIME_FLAT' };
  return { regime: 'trend', code: 'REGIME_TREND_OK' };
}
