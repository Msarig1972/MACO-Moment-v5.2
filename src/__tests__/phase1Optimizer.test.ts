import { CandleCache } from '../CandleCache';
import { Phase1Optimizer } from '../backtest/Phase1Optimizer';
import { Timeframe } from '../types';

class FakeScanner {
  async scan() {
    return {
      topGainers: [
        {
          symbol: 'TEST/USDT',
          exchange: 'test',
          volume24h: 10_000_000,
          priceNow: 0,
          price24hAgo: 0,
          gain24h: 0.1,
          timestamp: Date.now()
        }
      ],
      totalScanned: 1,
      timestamp: Date.now(),
      executionTimeMs: 1
    } as any;
  }
}

describe('Phase1Optimizer', () => {
  const timeframe: Timeframe = '5m';
  const tfMs = 5 * 60 * 1000;
  let cache: CandleCache;

  beforeAll(async () => {
    cache = new CandleCache({ type: 'disk', ttlHours: 24 });
    await cache.initialize();

    // Build 60 bars with up -> down -> up to create cross/exit events
    const start = Date.now() - 60 * tfMs;
    const candles = [] as any[];
    let price = 100;
    for (let i = 0; i < 60; i++) {
      if (i < 20) price += 0.5;        // rising
      else if (i < 40) price -= 0.6;   // falling
      else price += 0.7;               // rising
      const ts = start + i * tfMs;
      candles.push({
        timestamp: ts,
        open: price,
        high: price * 1.002,
        low: price * 0.998,
        close: price,
        volume: 100000
      });
    }
    await cache.set('test', 'TEST/USDT', timeframe, candles);
  });

  afterAll(async () => {
    await cache.close();
  });

  it('runs optimization and returns top combos per symbol', async () => {
    const scanner = new FakeScanner() as any;
    const optimizer = new Phase1Optimizer(cache, scanner);

    const windowBars = 40; // 40 * 5m = 200m
    const result = await optimizer.optimize({
      topN: 1,
      minVolume24h: 0,
      excludeStablecoins: true,
      exchanges: ['test'],
      timeframes: ['5m'],
      windows: [{ label: 'TEST', durationMs: windowBars * tfMs }],
      maTypes: ['SMA'],
      feeModel: { feeBps: 10, slippageBps: 5 },
      fastPeriods: [3],
      slowPeriods: [5]
    });

    expect(result['TEST/USDT']).toBeDefined();
    expect(result['TEST/USDT'].length).toBeGreaterThan(0);
    expect(result['TEST/USDT'][0].trades).toBeGreaterThanOrEqual(1);
  });
});
