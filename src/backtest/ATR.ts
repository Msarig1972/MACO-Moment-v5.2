/**
 * ATR (Average True Range) Technical Indicator
 * Used for volatility-based stop loss calculations
 */

import { OHLCV } from '../types';

/**
 * Calculate True Range for a single candle
 */
function trueRange(current: OHLCV, previous: OHLCV | null): number {
  const highLow = current.high - current.low;
  const highClose = previous ? Math.abs(current.high - previous.close) : 0;
  const lowClose = previous ? Math.abs(current.low - previous.close) : 0;
  
  return Math.max(highLow, highClose, lowClose);
}

/**
 * Calculate ATR (Average True Range)
 * @param candles - OHLCV candles
 * @param period - ATR period (typically 14)
 * @returns Array of ATR values aligned with candles
 */
export function calculateATR(candles: OHLCV[], period: number = 14): number[] {
  const atr: number[] = new Array(candles.length).fill(NaN);
  
  if (candles.length < period) {
    return atr;
  }
  
  // Calculate initial ATR using SMA of first 'period' true ranges
  let sum = 0;
  for (let i = 0; i < period; i++) {
    const tr = trueRange(candles[i], i > 0 ? candles[i - 1] : null);
    sum += tr;
  }
  atr[period - 1] = sum / period;
  
  // Calculate subsequent ATR values using EMA-like smoothing
  for (let i = period; i < candles.length; i++) {
    const tr = trueRange(candles[i], candles[i - 1]);
    atr[i] = ((atr[i - 1] * (period - 1)) + tr) / period;
  }
  
  return atr;
}

/**
 * Get ATR value at specific index with safety checks
 */
export function getATRValue(atr: number[], index: number): number {
  if (index < 0 || index >= atr.length) {
    return NaN;
  }
  return atr[index];
}

/**
 * Calculate ATR-based stop loss price
 * @param entryPrice - Entry price of the trade
 * @param atrValue - Current ATR value
 * @param multiplier - ATR multiplier (e.g., 1.5)
 * @param isLong - True for long positions, false for short
 */
export function calculateATRStopLoss(
  entryPrice: number,
  atrValue: number,
  multiplier: number,
  isLong: boolean
): number {
  const atrDistance = atrValue * multiplier;
  return isLong ? entryPrice - atrDistance : entryPrice + atrDistance;
}

/**
 * Calculate ATR-based take profit price
 * @param entryPrice - Entry price of the trade
 * @param stopLoss - Stop loss price
 * @param tpMultiplier - Take profit multiplier (e.g., 2 for 2:1 RR)
 * @param isLong - True for long positions, false for short
 */
export function calculateATRTakeProfit(
  entryPrice: number,
  stopLoss: number,
  tpMultiplier: number,
  isLong: boolean
): number {
  const slDistance = Math.abs(entryPrice - stopLoss);
  const tpDistance = slDistance * tpMultiplier;
  return isLong ? entryPrice + tpDistance : entryPrice - tpDistance;
}
