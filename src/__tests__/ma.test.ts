import { sma, ema, wma, hma, movingAverage } from '../backtest/MA';

describe('Moving Averages', () => {
  const data = [1,2,3,4,5,6,7,8,9,10];

  it('computes SMA correctly', () => {
    const out = sma(data, 5);
    // SMA(5) last should be average of 6..10 = 8
    expect(out[out.length - 1]).toBeCloseTo(8, 10);
  });

  it('computes EMA with seeding', () => {
    const out = ema(data, 5);
    // EMA should be defined from index 4 onwards
    expect(out[3]).toBeNaN();
    expect(out[4]).not.toBeNaN();
    // EMA should be between last value and SMA
    const smaLast = sma(data, 5)[9];
    expect(out[9]).toBeGreaterThanOrEqual(smaLast * 0.9);
    expect(out[9]).toBeLessThanOrEqual(10);
  });

  it('computes WMA correctly on simple ramp', () => {
    const out = wma(data, 3);
    // For ramp, WMA(3) should be close to last value - small offset
    expect(out[9]).toBeCloseTo(9.6666667, 5);
  });

  it('computes HMA returns finite values after warmup', () => {
    const out = hma(data, 6);
    expect(out.filter(Number.isFinite).length).toBeGreaterThan(0);
  });

  it('movingAverage dispatch works', () => {
    expect(movingAverage('SMA', data, 5)[9]).toBeCloseTo(8, 8);
    expect(movingAverage('EMA', data, 5)[9]).toBeLessThan(10);
  });
});
