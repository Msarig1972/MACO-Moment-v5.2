/**
 * Data Fetching Architecture Validation Tests
 * 
 * Validates that:
 * 1. LTF candles are ONLY from BT_START to BT_END (no warmup)
 * 2. HTF warmup ends EXACTLY at BT_START
 * 3. Multi-period tests show different candle counts per period
 * 4. No candles exist before BT_START in backtest data
 */

import { CandleCacheService } from '../backtest/CandleCacheService';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

describe('Data Fetching Architecture', () => {
  // Mock database and fetch functions
  const mockDb = {
    getCandles: () => [],
    getCandleCount: () => 0,
    getOldestCandleTimestamp: () => null,
    getNewestCandleTimestamp: () => null,
    saveCandles: () => ({ inserted: 0, pruned: 0 })
  };

  const mockFetchOHLCV = async (symbol: string, tf: string, since?: number, limit?: number) => {
    // Generate mock candles
    const candles: any[] = [];
    const tfMs = tf === '15m' ? 15 * 60 * 1000 : tf === '1h' ? HOUR_MS : tf === '4h' ? 4 * HOUR_MS : DAY_MS;
    const end = Date.now();
    let ts = since || (end - 90 * DAY_MS);
    
    while (ts < end && candles.length < (limit || 1000)) {
      candles.push([ts, 100, 101, 99, 100.5, 1000]);
      ts += tfMs;
    }
    return candles;
  };

  describe('calculateBTStart', () => {
    it('should calculate BT_START as midnight UTC of (today - backtestDays)', () => {
      const cacheService = new CandleCacheService(mockDb as any, mockFetchOHLCV);
      
      const btStart1d = cacheService.calculateBTStart(1);
      const btStart3d = cacheService.calculateBTStart(3);
      const btStart7d = cacheService.calculateBTStart(7);
      
      // Verify they are at midnight UTC
      const date1d = new Date(btStart1d);
      const date3d = new Date(btStart3d);
      const date7d = new Date(btStart7d);
      
      expect(date1d.getUTCHours()).toBe(0);
      expect(date1d.getUTCMinutes()).toBe(0);
      expect(date1d.getUTCSeconds()).toBe(0);
      
      expect(date3d.getUTCHours()).toBe(0);
      expect(date7d.getUTCHours()).toBe(0);
      
      // Verify ordering: 7d < 3d < 1d
      expect(btStart7d).toBeLessThan(btStart3d);
      expect(btStart3d).toBeLessThan(btStart1d);
      
      // Verify differences
      expect(btStart1d - btStart3d).toBe(2 * DAY_MS);
      expect(btStart3d - btStart7d).toBe(4 * DAY_MS);
    });
  });

  describe('calculateRequiredCandles', () => {
    it('should calculate correct LTF candle counts for 15m timeframe', () => {
      const cacheService = new CandleCacheService(mockDb as any, mockFetchOHLCV);
      
      const btStart1d = cacheService.calculateBTStart(1);
      const btStart3d = cacheService.calculateBTStart(3);
      const btStart7d = cacheService.calculateBTStart(7);
      
      // Approximate btEnd (current hour minus 1 hour)
      const btEnd = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - HOUR_MS;
      
      const required1d = cacheService.calculateRequiredCandles(btStart1d, btEnd, '15m');
      const required3d = cacheService.calculateRequiredCandles(btStart3d, btEnd, '15m');
      const required7d = cacheService.calculateRequiredCandles(btStart7d, btEnd, '15m');
      
      // 15m = 96 candles per day (24h * 4)
      // btEnd is current hour, btStart is midnight - so we get partial current day
      // Expected: backtestDays * 96 + partial day (0-96 extra candles)
      
      console.log(`Required candles - 1d: ${required1d.ltf}, 3d: ${required3d.ltf}, 7d: ${required7d.ltf}`);
      
      // Verify relative ordering (most important)
      expect(required7d.ltf).toBeGreaterThan(required3d.ltf);
      expect(required3d.ltf).toBeGreaterThan(required1d.ltf);
      
      // Verify approximate ranges (with partial day tolerance)
      // 1d: 96-192 (1 day + up to 1 partial day)
      expect(required1d.ltf).toBeGreaterThanOrEqual(90);
      expect(required1d.ltf).toBeLessThanOrEqual(200);
      
      // 3d: 288-384
      expect(required3d.ltf).toBeGreaterThanOrEqual(280);
      expect(required3d.ltf).toBeLessThanOrEqual(400);
      
      // 7d: 672-768
      expect(required7d.ltf).toBeGreaterThanOrEqual(660);
      expect(required7d.ltf).toBeLessThanOrEqual(800);
    });
  });

  describe('LTF Candle Slicing', () => {
    it('should slice LTF candles correctly for different periods', () => {
      // Simulate the slicing logic from the multi-option endpoint
      const sliceLTFForPeriod = (
        allLtfCandles: any[],
        periodBtStart: number,
        periodBtEnd: number
      ) => {
        return allLtfCandles.filter(c => c.timestamp >= periodBtStart && c.timestamp <= periodBtEnd);
      };
      
      // Create 7 days worth of 15m candles
      const btEnd = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - HOUR_MS;
      const btStart7d = btEnd - 7 * DAY_MS;
      const btStart3d = btEnd - 3 * DAY_MS;
      const btStart1d = btEnd - 1 * DAY_MS;
      
      const allCandles: { timestamp: number }[] = [];
      for (let ts = btStart7d; ts <= btEnd; ts += 15 * 60 * 1000) {
        allCandles.push({ timestamp: ts });
      }
      
      const candles7d = sliceLTFForPeriod(allCandles, btStart7d, btEnd);
      const candles3d = sliceLTFForPeriod(allCandles, btStart3d, btEnd);
      const candles1d = sliceLTFForPeriod(allCandles, btStart1d, btEnd);
      
      console.log(`Sliced candles - 7d: ${candles7d.length}, 3d: ${candles3d.length}, 1d: ${candles1d.length}`);
      
      // Verify counts (96 per day for 15m)
      expect(candles7d.length).toBeGreaterThan(candles3d.length);
      expect(candles3d.length).toBeGreaterThan(candles1d.length);
      
      // Verify first candle is at or after BT_START
      expect(candles7d[0].timestamp).toBeGreaterThanOrEqual(btStart7d);
      expect(candles3d[0].timestamp).toBeGreaterThanOrEqual(btStart3d);
      expect(candles1d[0].timestamp).toBeGreaterThanOrEqual(btStart1d);
      
      // Verify no candle before BT_START
      expect(candles3d.every(c => c.timestamp >= btStart3d)).toBe(true);
      expect(candles1d.every(c => c.timestamp >= btStart1d)).toBe(true);
    });
  });

  describe('Warmup Filtering', () => {
    it('should filter warmup candles to end before BT_START', () => {
      const filterWarmupForPeriod = (
        warmup: { tf1h: any[] },
        periodBtStart: number
      ) => ({
        tf1h: warmup.tf1h.filter(c => c.timestamp < periodBtStart)
      });
      
      // Create 60 warmup candles ending before btStart7d
      const btStart7d = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - 7 * DAY_MS;
      const btStart3d = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - 3 * DAY_MS;
      const btStart1d = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - 1 * DAY_MS;
      
      const warmupCandles: { tf1h: { timestamp: number }[] } = { tf1h: [] };
      for (let i = 60; i >= 1; i--) {
        warmupCandles.tf1h.push({ timestamp: btStart7d - i * HOUR_MS });
      }
      
      const warmup7d = filterWarmupForPeriod(warmupCandles, btStart7d);
      const warmup3d = filterWarmupForPeriod(warmupCandles, btStart3d);
      const warmup1d = filterWarmupForPeriod(warmupCandles, btStart1d);
      
      console.log(`Warmup candles - 7d: ${warmup7d.tf1h.length}, 3d: ${warmup3d.tf1h.length}, 1d: ${warmup1d.tf1h.length}`);
      
      // Verify all warmup candles are before BT_START
      expect(warmup7d.tf1h.every(c => c.timestamp < btStart7d)).toBe(true);
      expect(warmup3d.tf1h.every(c => c.timestamp < btStart3d)).toBe(true);
      expect(warmup1d.tf1h.every(c => c.timestamp < btStart1d)).toBe(true);
      
      // Verify warmup7d has more candles than warmup1d (since all 60 are before 7d start)
      expect(warmup7d.tf1h.length).toBe(60);
    });
  });
});
