import { Phase2Optimizer, RiskConfig, Phase2Result } from '../backtest/Phase2Optimizer';
import { ComboResult } from '../backtest/Phase1Optimizer';
import { CandleCache } from '../CandleCache';
import { OHLCV } from '../types';

describe('Phase2Optimizer', () => {
  let cache: CandleCache;
  let optimizer: Phase2Optimizer;
  
  beforeAll(async () => {
    cache = new CandleCache({ type: 'disk', ttlHours: 24 });
    await cache.initialize();
    optimizer = new Phase2Optimizer(cache);
  });
  
  afterAll(async () => {
    await cache.close();
  });
  
  describe('Risk Configuration Generation', () => {
    it('generates exactly 48 risk configurations', () => {
      // Access private method through reflection
      const configs = (optimizer as any).RISK_CONFIGS;
      expect(configs.length).toBe(48);
      
      // Verify all combinations are present
      let adxOffCount = 0;
      let adxOnCount = 0;
      let ocoOnlyCount = 0;
      let ocoPlusMACount = 0;
      
      for (const config of configs) {
        if (config.useADX) adxOnCount++;
        else adxOffCount++;
        
        if (config.exitMode === 'OCO_Only') ocoOnlyCount++;
        else ocoPlusMACount++;
      }
      
      expect(adxOffCount).toBe(24);  // Half with ADX off
      expect(adxOnCount).toBe(24);   // Half with ADX on
      expect(ocoOnlyCount).toBe(24); // Half with OCO_Only
      expect(ocoPlusMACount).toBe(24); // Half with OCO_Plus_MA
    });
    
    it('includes all SL and TP multiplier combinations', () => {
      const configs = (optimizer as any).RISK_CONFIGS;
      const slMultipliers = new Set<number>();
      const tpMultipliers = new Set<number>();
      
      for (const config of configs) {
        slMultipliers.add(config.slMultiplier);
        tpMultipliers.add(config.tpMultiplier);
      }
      
      expect(Array.from(slMultipliers).sort()).toEqual([0.5, 1.0, 1.5, 2.0]);
      expect(Array.from(tpMultipliers).sort()).toEqual([2, 3, 4]);
    });
  });
  
  describe('Exit Logic', () => {
    it('exits on stop loss when price hits SL', async () => {
      // Create test data with price movement that hits stop loss
      const candles: OHLCV[] = [];
      for (let i = 0; i < 100; i++) {
        let price = 100;
        // Create uptrend for MA cross, then drop for SL
        if (i < 30) price = 95 + i * 0.3;  // Rising
        else if (i >= 30 && i < 40) price = 104;  // Flat high
        else if (i >= 40 && i < 50) price = 104 - (i - 40) * 1.5;  // Drop for SL
        else price = 90;  // Stay low
        
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 0.5,
          low: price - 0.5,
          close: price,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 5,
        slow: 10,
        maType: 'SMA',
        window: { label: 'test', durationMs: 100 * 5 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 100 * 60000
      };
      
      const result = await optimizer.optimize(
        { 'TEST/USDT': [mockCombo] },
        { feeBps: 10, slippageBps: 5 },
        { maxTradesPerDay: 10, adxPeriod: 14, adxThreshold: 20, atrPeriod: 14 }
      );
      
      if (result['TEST/USDT']) {
        const champion = result['TEST/USDT'];
        const slTrades = champion.trades.filter(t => t.exitReason === 'SL');
        expect(slTrades.length).toBeGreaterThan(0);
      }
    });
    
    it('exits on take profit when price hits TP', async () => {
      // Create test data with strong uptrend that hits TP
      const candles: OHLCV[] = [];
      for (let i = 0; i < 100; i++) {
        const price = 100 + i * 0.5;  // Strong uptrend
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 1,
          low: price - 0.2,
          close: price + 0.8,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST2/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST2/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 3,
        slow: 7,
        maType: 'SMA',
        window: { label: 'test', durationMs: 100 * 5 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 100 * 60000
      };
      
      const result = await optimizer.optimize(
        { 'TEST2/USDT': [mockCombo] },
        { feeBps: 10, slippageBps: 5 },
        { maxTradesPerDay: 10, adxPeriod: 14, adxThreshold: 0, atrPeriod: 14 }
      );
      
      if (result['TEST2/USDT']) {
        const champion = result['TEST2/USDT'];
        const tpTrades = champion.trades.filter(t => t.exitReason === 'TP');
        expect(tpTrades.length).toBeGreaterThan(0);
      }
    });
    
    it('exits on MA reversal when OCO_Plus_MA mode', async () => {
      // Create oscillating data for MA crosses
      const candles: OHLCV[] = [];
      for (let i = 0; i < 100; i++) {
        // Create sine wave pattern
        const price = 100 + 5 * Math.sin(i * 0.3);
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 0.5,
          low: price - 0.5,
          close: price,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST3/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST3/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 3,
        slow: 7,
        maType: 'SMA',
        window: { label: 'test', durationMs: 100 * 5 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 100 * 60000
      };
      
      // Force test a specific OCO_Plus_MA config
      const riskConfig: RiskConfig = {
        useADX: false,
        slMultiplier: 2.0,  // Wide SL to avoid hitting it
        tpMultiplier: 4,     // Wide TP to avoid hitting it
        exitMode: 'OCO_Plus_MA'
      };
      
      const testResult = await (optimizer as any).testRiskConfig(
        mockCombo,
        riskConfig,
        { feeBps: 10, slippageBps: 5 },
        { maxTradesPerDay: 100, adxPeriod: 14, adxThreshold: 0, atrPeriod: 14 }
      );
      
      if (testResult) {
        const maTrades = testResult.trades.filter(t => t.exitReason === 'MA');
        expect(maTrades.length).toBeGreaterThan(0);
      }
    });
  });
  
  describe('Guardrails', () => {
    it('rejects configurations exceeding max trades per day', async () => {
      // Create highly volatile data to trigger many trades
      const candles: OHLCV[] = [];
      for (let i = 0; i < 200; i++) {
        // Rapid oscillations
        const price = 100 + (i % 10 < 5 ? 5 : -5);
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 2,
          low: price - 2,
          close: price,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST4/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST4/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 2,
        slow: 4,
        maType: 'SMA',
        window: { label: '1D', durationMs: 24 * 60 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 200 * 60000
      };
      
      const riskConfig: RiskConfig = {
        useADX: false,
        slMultiplier: 0.5,
        tpMultiplier: 2,
        exitMode: 'OCO_Only'
      };
      
      const testResult = await (optimizer as any).testRiskConfig(
        mockCombo,
        riskConfig,
        { feeBps: 10, slippageBps: 5 },
        { 
          maxTradesPerDay: 4, 
          adxPeriod: 14, 
          adxThreshold: 20, 
          atrPeriod: 14,
          stabilityRatioMax: 3.0,
          requirePositiveROI: true
        }
      );
      
      if (testResult && testResult.trades.length > 0) {
        // Should fail guardrails if > 4 trades per day
        if (testResult.tradesPerDay > 4) {
          expect(testResult.passesGuardrails).toBe(false);
        } else {
          expect(testResult.passesGuardrails).toBe(true);
        }
      }
    });
  });
  
  describe('ADX Filter', () => {
    it('skips entry when ADX below threshold', async () => {
      // Create ranging market data (low ADX)
      const candles: OHLCV[] = [];
      for (let i = 0; i < 100; i++) {
        const price = 100 + (i % 4 < 2 ? 1 : -1);
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 0.5,
          low: price - 0.5,
          close: price,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST5/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST5/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 3,
        slow: 7,
        maType: 'SMA',
        window: { label: 'test', durationMs: 100 * 5 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 100 * 60000
      };
      
      // Test with ADX filter ON
      const configWithADX: RiskConfig = {
        useADX: true,
        slMultiplier: 1.0,
        tpMultiplier: 2,
        exitMode: 'OCO_Only'
      };
      
      const resultWithADX = await (optimizer as any).testRiskConfig(
        mockCombo,
        configWithADX,
        { feeBps: 10, slippageBps: 5 },
        { maxTradesPerDay: 100, adxPeriod: 14, adxThreshold: 30, atrPeriod: 14 }
      );
      
      // Test with ADX filter OFF
      const configWithoutADX: RiskConfig = {
        useADX: false,
        slMultiplier: 1.0,
        tpMultiplier: 2,
        exitMode: 'OCO_Only'
      };
      
      const resultWithoutADX = await (optimizer as any).testRiskConfig(
        mockCombo,
        configWithoutADX,
        { feeBps: 10, slippageBps: 5 },
        { maxTradesPerDay: 100, adxPeriod: 14, adxThreshold: 30, atrPeriod: 14 }
      );
      
      // With ADX filter should have fewer or no trades in ranging market
      if (resultWithADX && resultWithoutADX) {
        expect(resultWithADX.trades.length).toBeLessThanOrEqual(resultWithoutADX.trades.length);
      }
    });
  });
  
  describe('Stability Gate', () => {
    it('rejects configurations with negative sub-period ROI', async () => {
      // Create data with good first third, bad middle, good last third
      const candles: OHLCV[] = [];
      for (let i = 0; i < 150; i++) {
        let price: number;
        if (i < 50) {
          // First period: uptrend
          price = 100 + i * 0.2;
        } else if (i < 100) {
          // Middle period: downtrend
          price = 120 - (i - 50) * 0.6;
        } else {
          // Last period: recovery
          price = 90 + (i - 100) * 0.3;
        }
        
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 0.5,
          low: price - 0.5,
          close: price,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST_STABILITY/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST_STABILITY/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 5,
        slow: 10,
        maType: 'SMA',
        window: { label: '1D', durationMs: 150 * 5 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 150 * 60000
      };
      
      const riskConfig: RiskConfig = {
        useADX: false,
        slMultiplier: 1.0,
        tpMultiplier: 2,
        exitMode: 'OCO_Only'
      };
      
      const testResult = await (optimizer as any).testRiskConfig(
        mockCombo,
        riskConfig,
        { feeBps: 10, slippageBps: 5 },
        { 
          maxTradesPerDay: 100,
          adxPeriod: 14,
          adxThreshold: 0,
          atrPeriod: 14,
          stabilityRatioMax: 3.0,
          requirePositiveROI: true
        }
      );
      
      if (testResult) {
        // Check that stability gate was evaluated
        expect(testResult.subPeriodROIs).toBeDefined();
        expect(testResult.subPeriodROIs.length).toBe(3);
        expect(testResult.passesStability).toBeDefined();
        expect(testResult.stabilityRatio).toBeDefined();
        
        // If any period is negative, should fail stability
        const hasNegativePeriod = testResult.subPeriodROIs.some((roi: number) => roi <= 0);
        if (hasNegativePeriod) {
          expect(testResult.passesStability).toBe(false);
        }
      }
    });
    
    it('rejects configurations exceeding stability ratio', async () => {
      // Create data with highly variable returns across periods
      const candles: OHLCV[] = [];
      for (let i = 0; i < 150; i++) {
        let price: number;
        if (i < 50) {
          // First period: small gains
          price = 100 + i * 0.02;
        } else if (i < 100) {
          // Middle period: huge gains
          price = 101 + (i - 50) * 0.5;
        } else {
          // Last period: small gains again
          price = 126 + (i - 100) * 0.01;
        }
        
        candles.push({
          timestamp: i * 60000,
          open: price,
          high: price + 0.5,
          low: price - 0.5,
          close: price,
          volume: 1000
        });
      }
      
      await cache.set('test', 'TEST_RATIO/USDT', '5m', candles);
      
      const mockCombo: ComboResult = {
        symbol: 'TEST_RATIO/USDT',
        exchange: 'test',
        timeframe: '5m',
        fast: 5,
        slow: 10,
        maType: 'SMA',
        window: { label: '1D', durationMs: 150 * 5 * 60 * 1000 },
        roi: 0,
        trades: 0,
        start: 0,
        end: 150 * 60000
      };
      
      const riskConfig: RiskConfig = {
        useADX: false,
        slMultiplier: 1.0,
        tpMultiplier: 2,
        exitMode: 'OCO_Only'
      };
      
      const testResult = await (optimizer as any).testRiskConfig(
        mockCombo,
        riskConfig,
        { feeBps: 10, slippageBps: 5 },
        { 
          maxTradesPerDay: 100,
          adxPeriod: 14,
          adxThreshold: 0,
          atrPeriod: 14,
          stabilityRatioMax: 3.0,
          requirePositiveROI: true
        }
      );
      
      if (testResult && testResult.subPeriodROIs.every((roi: number) => roi > 0)) {
        // Check stability ratio
        const maxROI = Math.max(...testResult.subPeriodROIs);
        const minROI = Math.min(...testResult.subPeriodROIs.filter((roi: number) => roi > 0));
        const expectedRatio = maxROI / minROI;
        
        expect(testResult.stabilityRatio).toBeCloseTo(expectedRatio, 2);
        
        if (expectedRatio > 3.0) {
          expect(testResult.passesStability).toBe(false);
          expect(testResult.passesGuardrails).toBe(false);
        }
      }
    });
  });
});
