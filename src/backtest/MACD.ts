/**
 * MACD (Moving Average Convergence Divergence) Indicator
 * 
 * Calculates MACD Line, Signal Line, and Histogram.
 * Used by the Confluence strategy as an optional trend filter.
 */

import { ema } from './MA';

export interface MACDResult {
  macdLine: number[];
  signalLine: number[];
  histogram: number[];
}

export interface MACDValues {
  macdLine: number;
  signalLine: number;
  histogram: number;
  isRising: boolean;      // histogram > previous histogram
  isDeclining: boolean;   // histogram < previous histogram
}

/**
 * Calculate MACD indicator values
 * 
 * Formula:
 * - MACD Line = EMA(fast) - EMA(slow)
 * - Signal Line = EMA(MACD Line, signal period)
 * - Histogram = MACD Line - Signal Line
 * 
 * @param values - Array of close prices
 * @param fast - Fast EMA period (default 12)
 * @param slow - Slow EMA period (default 26)
 * @param signal - Signal EMA period (default 9)
 * @returns MACDResult with arrays of values
 */
export function calculateMACD(values: number[], fast: number = 12, slow: number = 26, signal: number = 9): MACDResult {
  if (values.length === 0) {
    return { macdLine: [], signalLine: [], histogram: [] };
  }

  // Calculate EMAs
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);

  // MACD Line = EMA(fast) - EMA(slow)
  const macdLine: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (isNaN(emaFast[i]) || isNaN(emaSlow[i])) {
      macdLine.push(NaN);
    } else {
      macdLine.push(emaFast[i] - emaSlow[i]);
    }
  }

  // Signal Line = EMA(MACD Line, signal period)
  // Replace NaN with 0 for EMA calculation, then restore NaN positions
  const validMacd = macdLine.map(v => isNaN(v) ? 0 : v);
  const signalLineRaw = ema(validMacd, signal);
  
  // Restore NaN for positions where MACD was NaN
  const signalLine: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (isNaN(macdLine[i])) {
      signalLine.push(NaN);
    } else {
      signalLine.push(signalLineRaw[i]);
    }
  }

  // Histogram = MACD Line - Signal Line
  const histogram: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (isNaN(macdLine[i]) || isNaN(signalLine[i])) {
      histogram.push(NaN);
    } else {
      histogram.push(macdLine[i] - signalLine[i]);
    }
  }

  return { macdLine, signalLine, histogram };
}

/**
 * Get the latest MACD values including rising/declining status
 * Uses the LAST value (forming/live candle) compared to previous closed
 * 
 * @param closes - Array of close prices (last one is forming candle)
 * @param fast - Fast EMA period
 * @param slow - Slow EMA period
 * @param signal - Signal EMA period
 * @returns MACDValues or null if insufficient data
 */
export function getLatestMACD(
  closes: number[],
  fast: number = 12,
  slow: number = 26,
  signal: number = 9
): MACDValues | null {
  // Need enough data for slow EMA + signal EMA warmup
  const minRequired = slow + signal;
  if (closes.length < minRequired) {
    return null;
  }

  const macd = calculateMACD(closes, fast, slow, signal);
  const lastIdx = closes.length - 1;
  const prevIdx = closes.length - 2;

  const currentHist = macd.histogram[lastIdx];
  const prevHist = macd.histogram[prevIdx];

  if (isNaN(currentHist) || isNaN(prevHist)) {
    return null;
  }

  return {
    macdLine: macd.macdLine[lastIdx],
    signalLine: macd.signalLine[lastIdx],
    histogram: currentHist,
    isRising: currentHist > prevHist,
    isDeclining: currentHist < prevHist
  };
}

/**
 * Get the previous CLOSED MACD histogram value
 * Used for comparison with current live histogram
 * 
 * @param closes - Array of close prices
 * @param fast - Fast EMA period
 * @param slow - Slow EMA period
 * @param signal - Signal EMA period
 * @returns Previous closed histogram value or null
 */
export function getPreviousClosedHistogram(
  closes: number[],
  fast: number = 12,
  slow: number = 26,
  signal: number = 9
): number | null {
  const minRequired = slow + signal + 1;
  if (closes.length < minRequired) {
    return null;
  }

  const macd = calculateMACD(closes, fast, slow, signal);
  const prevIdx = closes.length - 2;

  const prevHist = macd.histogram[prevIdx];
  return isNaN(prevHist) ? null : prevHist;
}

/**
 * Check if MACD histogram is rising (for entry filter)
 * Compares current live histogram to previous closed histogram
 * 
 * @param closes - Array of close prices
 * @param fast - Fast EMA period
 * @param slow - Slow EMA period
 * @param signal - Signal EMA period
 * @returns true if histogram is rising, false otherwise
 */
export function isMACDHistogramRising(
  closes: number[],
  fast: number = 12,
  slow: number = 26,
  signal: number = 9
): boolean {
  const macdValues = getLatestMACD(closes, fast, slow, signal);
  return macdValues?.isRising ?? false;
}

/**
 * Check if MACD histogram is declining (for exit filter)
 * Compares current live histogram to previous closed histogram
 * 
 * @param closes - Array of close prices
 * @param fast - Fast EMA period
 * @param slow - Slow EMA period
 * @param signal - Signal EMA period
 * @returns true if histogram is declining, false otherwise
 */
export function isMACDHistogramDeclining(
  closes: number[],
  fast: number = 12,
  slow: number = 26,
  signal: number = 9
): boolean {
  const macdValues = getLatestMACD(closes, fast, slow, signal);
  return macdValues?.isDeclining ?? false;
}
