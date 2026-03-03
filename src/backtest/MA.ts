export type MAType = 'SMA' | 'EMA' | 'WMA' | 'HMA';

export function sma(values: number[], period: number): number[] {
  const res: number[] = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) res[i] = sum / period;
  }
  return res;
}

export function ema(values: number[], period: number): number[] {
  const res: number[] = new Array(values.length).fill(NaN);
  if (period <= 1) return values.slice();
  const k = 2 / (period + 1);
  // Seed with SMA of first period
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i] || 0;
  seed /= period;
  res[period - 1] = seed;
  for (let i = period; i < values.length; i++) {
    res[i] = values[i] * k + res[i - 1] * (1 - k);
  }
  return res;
}

export function wma(values: number[], period: number): number[] {
  const res: number[] = new Array(values.length).fill(NaN);
  const denom = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let p = 1; p <= period; p++) {
      sum += values[i - period + p] * p;
    }
    res[i] = sum / denom;
  }
  return res;
}

function sqrtFloor(n: number): number {
  return Math.max(1, Math.floor(Math.sqrt(n)));
}

export function hma(values: number[], period: number): number[] {
  // Hull MA: HMA(n) = WMA(2 * WMA(price, n/2) − WMA(price, n), sqrt(n))
  const half = Math.max(1, Math.floor(period / 2));
  const wmaFull = wma(values, period);
  const wmaHalf = wma(values, half);
  const diff: number[] = new Array(values.length).fill(NaN);
  for (let i = 0; i < values.length; i++) {
    const a = wmaHalf[i];
    const b = wmaFull[i];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    diff[i] = 2 * a - b;
  }
  return wma(diff.map(v => (Number.isNaN(v) ? 0 : v)), sqrtFloor(period));
}

export function movingAverage(type: MAType, values: number[], period: number): number[] {
  switch (type) {
    case 'SMA':
      return sma(values, period);
    case 'EMA':
      return ema(values, period);
    case 'WMA':
      return wma(values, period);
    case 'HMA':
      return hma(values, period);
    default:
      return sma(values, period);
  }
}
