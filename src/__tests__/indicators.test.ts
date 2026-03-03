import { atr, adx } from '../backtest/Indicators';
import { OHLCV } from '../types';

describe('Technical Indicators', () => {
  describe('ATR (Average True Range)', () => {
    it('calculates ATR correctly for simple data', () => {
      const candles: OHLCV[] = [
        { timestamp: 1, open: 100, high: 105, low: 95, close: 102, volume: 1000 },
        { timestamp: 2, open: 102, high: 108, low: 100, close: 106, volume: 1000 },
        { timestamp: 3, open: 106, high: 110, low: 104, close: 108, volume: 1000 },
        { timestamp: 4, open: 108, high: 112, low: 106, close: 110, volume: 1000 },
        { timestamp: 5, open: 110, high: 115, low: 108, close: 114, volume: 1000 },
        { timestamp: 6, open: 114, high: 118, low: 112, close: 116, volume: 1000 },
        { timestamp: 7, open: 116, high: 120, low: 114, close: 118, volume: 1000 },
      ];
      
      const atrValues = atr(candles, 3);
      
      // First 2 values should be NaN (period not reached)
      expect(isNaN(atrValues[0])).toBe(true);
      expect(isNaN(atrValues[1])).toBe(true);
      
      // ATR should be defined from index 2 (period - 1)
      expect(isNaN(atrValues[2])).toBe(false);
      expect(atrValues[2]).toBeGreaterThan(0);
      
      // ATR should smooth over time
      expect(atrValues[atrValues.length - 1]).toBeGreaterThan(0);
    });
    
    it('handles gaps correctly', () => {
      const candles: OHLCV[] = [
        { timestamp: 1, open: 100, high: 105, low: 95, close: 100, volume: 1000 },
        { timestamp: 2, open: 110, high: 115, low: 108, close: 112, volume: 1000 }, // Gap up
        { timestamp: 3, open: 112, high: 114, low: 110, close: 111, volume: 1000 },
      ];
      
      const atrValues = atr(candles, 2);
      
      // ATR should capture the gap
      expect(atrValues[1]).toBeGreaterThan(5); // Should include gap in TR
    });
  });
  
  describe('ADX (Average Directional Index)', () => {
    it('calculates ADX for trending market', () => {
      // Create uptrending data
      const candles: OHLCV[] = [];
      for (let i = 0; i < 30; i++) {
        const base = 100 + i * 2;
        candles.push({
          timestamp: i,
          open: base,
          high: base + 3,
          low: base - 1,
          close: base + 2,
          volume: 1000
        });
      }
      
      const adxValues = adx(candles, 14);
      
      // ADX should be NaN initially (warm-up period)
      expect(isNaN(adxValues[0])).toBe(true);
      
      // ADX should be defined after warm-up
      const lastAdx = adxValues[adxValues.length - 1];
      expect(isNaN(lastAdx)).toBe(false);
      
      // Strong trend should have ADX > 25
      expect(lastAdx).toBeGreaterThan(25);
    });
    
    it('calculates low ADX for ranging market', () => {
      // Create ranging data
      const candles: OHLCV[] = [];
      for (let i = 0; i < 30; i++) {
        const base = 100 + (i % 2 === 0 ? 2 : -2);
        candles.push({
          timestamp: i,
          open: base,
          high: base + 1,
          low: base - 1,
          close: base,
          volume: 1000
        });
      }
      
      const adxValues = adx(candles, 14);
      const lastAdx = adxValues[adxValues.length - 1];
      
      // Ranging market should have low ADX
      if (!isNaN(lastAdx)) {
        expect(lastAdx).toBeLessThan(25);
      }
    });
    
    it('returns correct array length', () => {
      const candles: OHLCV[] = Array(50).fill(null).map((_, i) => ({
        timestamp: i,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 1000
      }));
      
      const adxValues = adx(candles, 14);
      expect(adxValues.length).toBe(candles.length);
    });
  });
});
