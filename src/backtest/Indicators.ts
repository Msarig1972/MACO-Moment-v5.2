import { OHLCV } from '../types';

/**
 * Calculate True Range for ATR calculation
 */
function trueRange(candles: OHLCV[]): number[] {
  const tr: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) {
      tr.push(candles[i].high - candles[i].low);
    } else {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;
      tr.push(Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      ));
    }
  }
  return tr;
}

/**
 * Calculate Average True Range (ATR)
 * @param candles - OHLCV candle data
 * @param period - ATR period (typically 14)
 * @returns Array of ATR values
 */
export function atr(candles: OHLCV[], period: number = 14): number[] {
  const tr = trueRange(candles);
  const atrValues: number[] = new Array(candles.length).fill(NaN);
  
  // Initial ATR is simple average of first N true ranges
  let sum = 0;
  for (let i = 0; i < period && i < tr.length; i++) {
    sum += tr[i];
  }
  if (period <= tr.length) {
    atrValues[period - 1] = sum / period;
  }
  
  // Subsequent ATR uses smoothing
  for (let i = period; i < tr.length; i++) {
    atrValues[i] = ((atrValues[i - 1] * (period - 1)) + tr[i]) / period;
  }
  
  return atrValues;
}

/**
 * Calculate Directional Movement for ADX
 */
function directionalMovement(candles: OHLCV[]): { plusDM: number[], minusDM: number[] } {
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) {
      plusDM.push(0);
      minusDM.push(0);
    } else {
      const upMove = candles[i].high - candles[i - 1].high;
      const downMove = candles[i - 1].low - candles[i].low;
      
      if (upMove > downMove && upMove > 0) {
        plusDM.push(upMove);
      } else {
        plusDM.push(0);
      }
      
      if (downMove > upMove && downMove > 0) {
        minusDM.push(downMove);
      } else {
        minusDM.push(0);
      }
    }
  }
  
  return { plusDM, minusDM };
}

/**
 * Smooth values using Wilder's smoothing (used in ADX)
 */
function wilderSmooth(values: number[], period: number): number[] {
  const smoothed: number[] = new Array(values.length).fill(NaN);
  
  // Initial value is simple average
  let sum = 0;
  for (let i = 0; i < period && i < values.length; i++) {
    sum += values[i];
  }
  if (period <= values.length) {
    smoothed[period - 1] = sum / period;
  }
  
  // Subsequent values use Wilder's smoothing
  for (let i = period; i < values.length; i++) {
    smoothed[i] = ((smoothed[i - 1] * (period - 1)) + values[i]) / period;
  }
  
  return smoothed;
}

/**
 * Calculate Average Directional Index (ADX)
 * @param candles - OHLCV candle data
 * @param period - ADX period (typically 14)
 * @returns Array of ADX values
 */
export function adx(candles: OHLCV[], period: number = 14): number[] {
  const atrValues = atr(candles, period);
  const { plusDM, minusDM } = directionalMovement(candles);
  
  // Smooth the directional movements
  const smoothPlusDM = wilderSmooth(plusDM, period);
  const smoothMinusDM = wilderSmooth(minusDM, period);
  
  // Calculate directional indicators
  const plusDI: number[] = [];
  const minusDI: number[] = [];
  
  for (let i = 0; i < candles.length; i++) {
    if (!isNaN(atrValues[i]) && atrValues[i] !== 0) {
      plusDI.push((smoothPlusDM[i] / atrValues[i]) * 100);
      minusDI.push((smoothMinusDM[i] / atrValues[i]) * 100);
    } else {
      plusDI.push(NaN);
      minusDI.push(NaN);
    }
  }
  
  // Calculate DX
  const dx: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (!isNaN(plusDI[i]) && !isNaN(minusDI[i])) {
      const diSum = plusDI[i] + minusDI[i];
      if (diSum !== 0) {
        dx.push(Math.abs(plusDI[i] - minusDI[i]) / diSum * 100);
      } else {
        dx.push(0);
      }
    } else {
      dx.push(NaN);
    }
  }
  
  // Smooth DX to get ADX
  const adxValues = wilderSmooth(dx, period);
  
  return adxValues;
}

/**
 * Get the last valid (non-NaN) value from an array
 */
export function lastValid(values: number[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    if (!isNaN(values[i])) {
      return values[i];
    }
  }
  return null;
}
