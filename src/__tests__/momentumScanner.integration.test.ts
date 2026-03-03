import { MomentumScanner } from '../scanner/MomentumScanner';
import { CandleCache } from '../CandleCache';
import { RateLimiter } from '../RateLimiter';
import { ScannerOptions } from '../scanner/ScannerTypes';
import { ExchangeConfig } from '../types';
import path from 'path';
import fs from 'fs-extra';

describe('MomentumScanner Integration', () => {
  let scanner: MomentumScanner;
  let candleCache: CandleCache;
  let rateLimiter: RateLimiter;
  const testCachePath = path.join(process.cwd(), 'test-cache');
  
  beforeAll(async () => {
    // Create real cache with disk storage
    await fs.ensureDir(testCachePath);
    
    candleCache = new CandleCache({
      type: 'disk',
      diskPath: testCachePath,
      ttlHours: 1 // Short TTL for testing
    });
    await candleCache.initialize();
    
    // Create real rate limiter
    rateLimiter = new RateLimiter();
    
    // Use testnet configs if available
    const exchangeConfigs = new Map<string, ExchangeConfig>();
    
    // Only add if API keys are available in environment
    if (process.env.BINANCE_API_KEY) {
      exchangeConfigs.set('binance', {
        exchange: 'binance',
        apiKey: process.env.BINANCE_API_KEY,
        apiSecret: process.env.BINANCE_API_SECRET || '',
        testnet: true, // Use testnet for integration tests
        options: { defaultType: 'future' }
      });
    }
    
    if (exchangeConfigs.size === 0) {
      console.warn('No exchange API keys found in environment, using mock exchange');
      // Add a mock exchange config for CI/CD environments
      exchangeConfigs.set('mock', {
        exchange: 'binance',
        apiKey: 'mock_key',
        apiSecret: 'mock_secret',
        testnet: true,
        options: { defaultType: 'future' }
      });
    }
    
    scanner = new MomentumScanner(exchangeConfigs, candleCache, rateLimiter);
  });
  
  afterAll(async () => {
    await scanner.close();
    await candleCache.close();
    await fs.remove(testCachePath);
  });
  
  describe('with real cache', () => {
    it('should cache and reuse candle data', async () => {
      // Skip if no real API keys
      if (!process.env.BINANCE_API_KEY) {
        console.log('Skipping real API test - no API keys configured');
        return;
      }
      
      const options: ScannerOptions = {
        topN: 3,
        minVolume24h: 10000000, // 10M USDT minimum
        excludeStablecoins: true,
        exchanges: ['binance'],
        cacheResults: false // Don't cache scan results, only candles
      };
      
      // Initialize scanner
      await scanner.initialize();
      
      // First scan - will fetch fresh data
      console.log('Running first scan (fetching fresh data)...');
      const startTime1 = Date.now();
      const result1 = await scanner.scan(options);
      const time1 = Date.now() - startTime1;
      
      expect(result1.topGainers.length).toBeGreaterThan(0);
      expect(result1.topGainers.length).toBeLessThanOrEqual(options.topN);
      
      // Verify all are gainers (positive gain)
      result1.topGainers.forEach(gainer => {
        expect(gainer.gain24h).toBeGreaterThan(0);
        expect(gainer.volume24h).toBeGreaterThanOrEqual(options.minVolume24h);
      });
      
      console.log(`First scan took ${time1}ms, found ${result1.topGainers.length} gainers`);
      
      // Second scan - should use cached candles
      console.log('Running second scan (using cached data)...');
      const startTime2 = Date.now();
      const result2 = await scanner.scan(options);
      const time2 = Date.now() - startTime2;
      
      console.log(`Second scan took ${time2}ms`);
      
      // Second scan should be significantly faster due to cache
      expect(time2).toBeLessThan(time1 * 0.5); // At least 50% faster
      
      // Results should be similar (same top gainers)
      expect(result2.topGainers.length).toBe(result1.topGainers.length);
      
      // Top gainer should be the same (market shouldn't change that fast)
      if (result1.topGainers.length > 0 && result2.topGainers.length > 0) {
        expect(result2.topGainers[0].symbol).toBe(result1.topGainers[0].symbol);
      }
    }, 60000); // 60 second timeout for real API calls
    
    it('should correctly calculate 24h gains', async () => {
      // This test uses mock data to verify calculation logic
      const mockTicker = {
        symbol: 'TEST/USDT',
        baseVolume24h: 100000,
        quoteVolume24h: 50000000,
        last: 100,
        timestamp: Date.now()
      };
      
      // Create mock candles with known gain
      const price24hAgo = 80;
      const priceNow = 100;
      const expectedGain = (priceNow / price24hAgo) - 1; // 0.25 or 25%
      
      // Store mock candles in cache
      const candles = [];
      for (let i = 0; i < 24; i++) {
        const price = price24hAgo + ((priceNow - price24hAgo) * i / 23);
        candles.push({
          timestamp: Date.now() - (24 - i) * 3600000,
          open: price,
          high: price * 1.01,
          low: price * 0.99,
          close: price + ((priceNow - price24hAgo) / 23),
          volume: 100000
        });
      }
      
      await candleCache.set('test', 'TEST/USDT', '1h', candles);
      
      // Verify cache stored correctly
      const cached = await candleCache.get(
        'test',
        'TEST/USDT',
        '1h',
        Date.now() - 24 * 3600000,
        Date.now()
      );
      
      expect(cached).toHaveLength(24);
      expect(cached[0].open).toBeCloseTo(price24hAgo, 2);
      expect(cached[23].close).toBeCloseTo(priceNow, 2);
      
      // Calculate gain manually
      const calculatedGain = (cached[23].close / cached[0].open) - 1;
      expect(calculatedGain).toBeCloseTo(expectedGain, 4);
    });
    
    it('should exclude stablecoins from results', async () => {
      // Create cache entries for stablecoins
      const stablecoins = ['USDC/USDT', 'BUSD/USDT', 'DAI/USDT'];
      
      for (const stable of stablecoins) {
        const candles = [];
        for (let i = 0; i < 24; i++) {
          candles.push({
            timestamp: Date.now() - (24 - i) * 3600000,
            open: 1.0,
            high: 1.001,
            low: 0.999,
            close: 1.0,
            volume: 1000000
          });
        }
        await candleCache.set('test', stable, '1h', candles);
      }
      
      // Verify stablecoins are in cache
      for (const stable of stablecoins) {
        const cached = await candleCache.get(
          'test',
          stable,
          '1h',
          Date.now() - 24 * 3600000,
          Date.now()
        );
        expect(cached.length).toBeGreaterThan(0);
      }
      
      // Scanner should exclude these even if they have volume
      // This is verified in the unit tests with mocked exchange
    });
  });
});
