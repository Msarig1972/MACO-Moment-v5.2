/**
 * ADX (Average Directional Index) Technical Indicator
 * Used for trend strength filtering in trading strategies
 */

import { OHLCV } from '../types';

/**
 * Calculate Directional Movement (DM) values
 */
function calculateDM(current: OHLCV, previous: OHLCV): { plusDM: number; minusDM: number } {
  const upMove = current.high - previous.high;
  const downMove = previous.low - current.low;
  
  const plusDM = upMove > downMove && upMove > 0 ? upMove : 0;
  const minusDM = downMove > upMove && downMove > 0 ? downMove : 0;
  
  return { plusDM, minusDM };
}

/**
 * Calculate smoothed values using Wilder's smoothing (similar to EMA)
 */
function wilderSmooth(values: number[], period: number): number[] {
  const smoothed: number[] = new Array(values.length).fill(NaN);
  
  // Initial value is SMA
  let sum = 0;
  for (let i = 0; i < period && i < values.length; i++) {
    sum += values[i];
  }
  if (period <= values.length) {
    smoothed[period - 1] = sum / period;
  }
  
  // Subsequent values use Wilder's smoothing
  for (let i = period; i < values.length; i++) {
    smoothed[i] = (smoothed[i - 1] * (period - 1) + values[i]) / period;
  }
  
  return smoothed;
}

/**
 * Calculate ADX (Average Directional Index)
 * @param candles - OHLCV candles
 * @param period - ADX period (typically 14)
 * @returns Object containing ADX, +DI, and -DI arrays
 */
export function calculateADX(
  candles: OHLCV[], 
  period: number = 14
): { adx: number[]; plusDI: number[]; minusDI: number[] } {
  const length = candles.length;
  const adx: number[] = new Array(length).fill(NaN);
  const plusDI: number[] = new Array(length).fill(NaN);
  const minusDI: number[] = new Array(length).fill(NaN);
  
  if (length < period * 2) {
    return { adx, plusDI, minusDI };
  }
  
  // Calculate TR, +DM, -DM for each candle
  const tr: number[] = [];
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  
  for (let i = 1; i < length; i++) {
    const current = candles[i];
    const previous = candles[i - 1];
    
    // True Range
    const highLow = current.high - current.low;
    const highClose = Math.abs(current.high - previous.close);
    const lowClose = Math.abs(current.low - previous.close);
    tr.push(Math.max(highLow, highClose, lowClose));
    
    // Directional Movement
    const dm = calculateDM(current, previous);
    plusDM.push(dm.plusDM);
    minusDM.push(dm.minusDM);
  }
  
  // Smooth TR, +DM, -DM using Wilder's method
  const smoothedTR = wilderSmooth(tr, period);
  const smoothedPlusDM = wilderSmooth(plusDM, period);
  const smoothedMinusDM = wilderSmooth(minusDM, period);
  
  // Calculate +DI and -DI
  const dx: number[] = [];
  
  for (let i = 0; i < smoothedTR.length; i++) {
    if (!isNaN(smoothedTR[i]) && smoothedTR[i] > 0) {
      const pdi = (smoothedPlusDM[i] / smoothedTR[i]) * 100;
      const mdi = (smoothedMinusDM[i] / smoothedTR[i]) * 100;
      
      plusDI[i + 1] = pdi; // Offset by 1 due to initial calculation
      minusDI[i + 1] = mdi;
      
      // Calculate DX
      const diSum = pdi + mdi;
      if (diSum > 0) {
        dx.push(Math.abs(pdi - mdi) / diSum * 100);
      } else {
        dx.push(0);
      }
    }
  }
  
  // Smooth DX to get ADX
  const smoothedDX = wilderSmooth(dx, period);
  
  // Copy smoothed DX values to ADX array with proper offset
  for (let i = 0; i < smoothedDX.length; i++) {
    if (!isNaN(smoothedDX[i])) {
      adx[i + period + 1] = smoothedDX[i];
    }
  }
  
  return { adx, plusDI, minusDI };
}

/**
 * Check if ADX indicates strong trend
 * @param adxValue - Current ADX value
 * @param threshold - Minimum ADX for strong trend (typically 20-25)
 */
export function isStrongTrend(adxValue: number, threshold: number = 20): boolean {
  return !isNaN(adxValue) && adxValue > threshold;
}

/**
 * Get ADX value at specific index with safety checks
 */
export function getADXValue(adx: number[], index: number): number {
  if (index < 0 || index >= adx.length) {
    return NaN;
  }
  return adx[index];
}

/**
 * Determine trend direction based on DI values
 * @returns 1 for bullish, -1 for bearish, 0 for unclear
 */
export function getTrendDirection(plusDI: number, minusDI: number): number {
  if (isNaN(plusDI) || isNaN(minusDI)) {
    return 0;
  }
  
  if (plusDI > minusDI) {
    return 1; // Bullish
  } else if (minusDI > plusDI) {
    return -1; // Bearish
  }
  
  return 0; // Unclear
}
