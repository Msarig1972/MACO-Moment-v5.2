import { MomentumScanner } from '../scanner/MomentumScanner';
import { CandleCache } from '../CandleCache';
import { RateLimiter } from '../RateLimiter';
import { ExchangeManager } from '../ExchangeManager';
import { ScannerOptions } from '../scanner/ScannerTypes';

// Mock the dependencies
jest.mock('../ExchangeManager');
jest.mock('../CandleCache');
jest.mock('../RateLimiter');
jest.mock('../utils/Logger');

describe('MomentumScanner', () => {
  let scanner: MomentumScanner;
  let mockCache: jest.Mocked<CandleCache>;
  let mockRateLimiter: jest.Mocked<RateLimiter>;
  let mockExchangeManager: jest.Mocked<ExchangeManager>;
  
  beforeEach(() => {
    // Create mock instances
    mockCache = new CandleCache({ type: 'disk', ttlHours: 24 }) as jest.Mocked<CandleCache>;
    mockRateLimiter = new RateLimiter() as jest.Mocked<RateLimiter>;
    
    // Mock exchange manager
    mockExchangeManager = new ExchangeManager(
      { exchange: 'binance', apiKey: 'test', apiSecret: 'test' } as any,
      mockRateLimiter,
      mockCache
    ) as jest.Mocked<ExchangeManager>;
    
    // Setup mock return values
    mockExchangeManager.initialize = jest.fn().mockResolvedValue(undefined);
    mockExchangeManager.getExchangeName = jest.fn().mockReturnValue('binance');
    
    // Create scanner with mocked exchange
    const exchangeConfigs = new Map([
      ['binance', { exchange: 'binance', apiKey: 'test', apiSecret: 'test' } as any]
    ]);
    
    scanner = new MomentumScanner(exchangeConfigs, mockCache, mockRateLimiter);
  });
  
  describe('scan', () => {
    it('should return top N gainers sorted by 24h gain', async () => {
      const options: ScannerOptions = {
        topN: 5,
        minVolume24h: 100000,
        excludeStablecoins: true,
        exchanges: ['binance'],
        cacheResults: false
      };
      
      // Mock ticker data
      const mockTickers = {
        'BTC/USDT': {
          symbol: 'BTC/USDT',
          last: 50000,
          quoteVolume: 1000000000,
          baseVolume: 20000,
          timestamp: Date.now()
        },
        'ETH/USDT': {
          symbol: 'ETH/USDT',
          last: 3000,
          quoteVolume: 500000000,
          baseVolume: 166666,
          timestamp: Date.now()
        },
        'SOL/USDT': {
          symbol: 'SOL/USDT',
          last: 100,
          quoteVolume: 200000000,
          baseVolume: 2000000,
          timestamp: Date.now()
        },
        'DOGE/USDT': {
          symbol: 'DOGE/USDT',
          last: 0.1,
          quoteVolume: 150000000,
          baseVolume: 1500000000,
          timestamp: Date.now()
        },
        'USDC/USDT': { // Stablecoin - should be excluded
          symbol: 'USDC/USDT',
          last: 1,
          quoteVolume: 2000000000,
          baseVolume: 2000000000,
          timestamp: Date.now()
        }
      };
      
      // Mock candle data for each symbol (24 hourly candles)
      const generateMockCandles = (startPrice: number, gain: number) => {
        const candles = [];
        const priceStep = (startPrice * gain) / 24;
        for (let i = 0; i < 24; i++) {
          const price = startPrice + (priceStep * i);
          candles.push([
            Date.now() - (24 - i) * 3600000, // timestamp
            price,                              // open
            price * 1.01,                      // high
            price * 0.99,                      // low
            price + priceStep,                 // close
            1000000                            // volume
          ]);
        }
        return candles;
      };
      
      // Mock exchange manager methods
      mockExchangeManager.fetch24hTickers = jest.fn().mockResolvedValue(mockTickers);
      mockExchangeManager.getMarkets = jest.fn().mockResolvedValue({
        'BTC/USDT': {},
        'ETH/USDT': {},
        'SOL/USDT': {},
        'DOGE/USDT': {},
        'USDC/USDT': {}
      });
      
      // Mock fetchOHLCV with different gains for each symbol
      mockExchangeManager.fetchOHLCV = jest.fn()
        .mockImplementation((symbol: string) => {
          switch(symbol) {
            case 'BTC/USDT':
              return Promise.resolve(generateMockCandles(45000, 0.11)); // 11% gain
            case 'ETH/USDT':
              return Promise.resolve(generateMockCandles(2500, 0.20)); // 20% gain
            case 'SOL/USDT':
              return Promise.resolve(generateMockCandles(80, 0.25)); // 25% gain
            case 'DOGE/USDT':
              return Promise.resolve(generateMockCandles(0.08, 0.25)); // 25% gain
            default:
              return Promise.resolve([]);
          }
        });
      
      // Mock cache to return empty (force fresh fetch)
      mockCache.get = jest.fn().mockResolvedValue([]);
      mockCache.set = jest.fn().mockResolvedValue(undefined);
      
      // Run scan
      const result = await scanner.scan(options);
      
      // Assertions
      expect(result.topGainers).toHaveLength(4); // 4 gainers (USDC excluded as stablecoin)
      expect(result.topGainers[0].symbol).toBe('SOL/USDT'); // Highest gain
      expect(result.topGainers[0].gain24h).toBeCloseTo(0.25, 2);
      expect(result.topGainers[1].symbol).toBe('DOGE/USDT');
      expect(result.topGainers[2].symbol).toBe('ETH/USDT');
      expect(result.topGainers[3].symbol).toBe('BTC/USDT');
      expect(result.totalScanned).toBeGreaterThan(0);
    });
    
    it('should exclude stablecoins when configured', async () => {
      const options: ScannerOptions = {
        topN: 10,
        minVolume24h: 100000,
        excludeStablecoins: true,
        exchanges: ['binance'],
        cacheResults: false
      };
      
      // Mock tickers including stablecoins
      const mockTickers = {
        'USDC/USDT': {
          symbol: 'USDC/USDT',
          last: 1.0001,
          quoteVolume: 5000000000,
          baseVolume: 5000000000,
          timestamp: Date.now()
        },
        'BUSD/USDT': {
          symbol: 'BUSD/USDT',
          last: 0.9999,
          quoteVolume: 3000000000,
          baseVolume: 3000000000,
          timestamp: Date.now()
        },
        'DAI/USDT': {
          symbol: 'DAI/USDT',
          last: 1.0002,
          quoteVolume: 1000000000,
          baseVolume: 1000000000,
          timestamp: Date.now()
        },
        'BTC/USDT': {
          symbol: 'BTC/USDT',
          last: 50000,
          quoteVolume: 2000000000,
          baseVolume: 40000,
          timestamp: Date.now()
        }
      };
      
      mockExchangeManager.fetch24hTickers = jest.fn().mockResolvedValue(mockTickers);
      mockExchangeManager.getMarkets = jest.fn().mockResolvedValue({
        'BTC/USDT': {}
      });
      mockExchangeManager.fetchOHLCV = jest.fn()
        .mockResolvedValue(generateMockCandles(48000, 0.04));
      
      mockCache.get = jest.fn().mockResolvedValue([]);
      
      const result = await scanner.scan(options);
      
      // Should only include BTC, not stablecoins
      expect(result.topGainers).toHaveLength(1);
      expect(result.topGainers[0].symbol).toBe('BTC/USDT');
      
      // Verify stablecoins were not processed
      expect(mockExchangeManager.fetchOHLCV).toHaveBeenCalledTimes(1);
      expect(mockExchangeManager.fetchOHLCV).toHaveBeenCalledWith('BTC/USDT', '1h', undefined, 24);
    });
    
    it('should filter by minimum volume', async () => {
      const options: ScannerOptions = {
        topN: 10,
        minVolume24h: 500000000, // High minimum volume
        excludeStablecoins: true,
        exchanges: ['binance'],
        cacheResults: false
      };
      
      const mockTickers = {
        'BTC/USDT': {
          symbol: 'BTC/USDT',
          last: 50000,
          quoteVolume: 1000000000, // Above minimum
          baseVolume: 20000,
          timestamp: Date.now()
        },
        'SMALL/USDT': {
          symbol: 'SMALL/USDT',
          last: 0.001,
          quoteVolume: 100000, // Below minimum
          baseVolume: 100000000,
          timestamp: Date.now()
        }
      };
      
      mockExchangeManager.fetch24hTickers = jest.fn().mockResolvedValue(mockTickers);
      mockExchangeManager.getMarkets = jest.fn().mockResolvedValue({
        'BTC/USDT': {}
      });
      mockExchangeManager.fetchOHLCV = jest.fn()
        .mockResolvedValue(generateMockCandles(48000, 0.04));
      
      mockCache.get = jest.fn().mockResolvedValue([]);
      
      const result = await scanner.scan(options);
      
      // Should only include BTC (SMALL filtered by volume)
      expect(result.topGainers).toHaveLength(1);
      expect(result.topGainers[0].symbol).toBe('BTC/USDT');
    });
    
    it('should only return gainers, not losers', async () => {
      const options: ScannerOptions = {
        topN: 10,
        minVolume24h: 100000,
        excludeStablecoins: true,
        exchanges: ['binance'],
        cacheResults: false
      };
      
      const mockTickers = {
        'WIN/USDT': {
          symbol: 'WIN/USDT',
          last: 100,
          quoteVolume: 200000000,
          baseVolume: 2000000,
          timestamp: Date.now()
        },
        'LOSE/USDT': {
          symbol: 'LOSE/USDT',
          last: 50,
          quoteVolume: 150000000,
          baseVolume: 3000000,
          timestamp: Date.now()
        }
      };
      
      mockExchangeManager.fetch24hTickers = jest.fn().mockResolvedValue(mockTickers);
      mockExchangeManager.getMarkets = jest.fn().mockResolvedValue({
        'WIN/USDT': {},
        'LOSE/USDT': {}
      });
      
      // WIN gains 10%, LOSE loses 20%
      mockExchangeManager.fetchOHLCV = jest.fn()
        .mockImplementation((symbol: string) => {
          if (symbol === 'WIN/USDT') {
            return Promise.resolve(generateMockCandles(90.9, 0.10)); // 10% gain
          } else {
            return Promise.resolve(generateMockCandles(62.5, -0.20)); // 20% loss
          }
        });
      
      mockCache.get = jest.fn().mockResolvedValue([]);
      
      const result = await scanner.scan(options);
      
      // Should only include WIN (gainer), not LOSE
      expect(result.topGainers).toHaveLength(1);
      expect(result.topGainers[0].symbol).toBe('WIN/USDT');
      expect(result.topGainers[0].gain24h).toBeGreaterThan(0);
    });
    
    it('should use cached scan results when available', async () => {
      const options: ScannerOptions = {
        topN: 5,
        minVolume24h: 100000,
        excludeStablecoins: true,
        exchanges: ['binance'],
        cacheResults: true,
        cacheTtlMinutes: 5
      };
      
      // First scan
      mockExchangeManager.fetch24hTickers = jest.fn().mockResolvedValue({
        'BTC/USDT': {
          symbol: 'BTC/USDT',
          last: 50000,
          quoteVolume: 1000000000,
          baseVolume: 20000,
          timestamp: Date.now()
        }
      });
      
      mockExchangeManager.getMarkets = jest.fn().mockResolvedValue({ 'BTC/USDT': {} });
      mockExchangeManager.fetchOHLCV = jest.fn()
        .mockResolvedValue(generateMockCandles(48000, 0.04));
      mockCache.get = jest.fn().mockResolvedValue([]);
      
      const firstResult = await scanner.scan(options);
      expect(mockExchangeManager.fetch24hTickers).toHaveBeenCalledTimes(1);
      
      // Second scan (should use cache)
      const secondResult = await scanner.scan(options);
      expect(mockExchangeManager.fetch24hTickers).toHaveBeenCalledTimes(1); // Not called again
      expect(secondResult).toEqual(firstResult);
    });
  });
  
  // Helper function for tests
  function generateMockCandles(startPrice: number, totalGain: number) {
    const candles = [];
    const endPrice = startPrice * (1 + totalGain);
    const priceStep = (endPrice - startPrice) / 24;
    
    for (let i = 0; i < 24; i++) {
      const price = startPrice + (priceStep * i);
      candles.push([
        Date.now() - (24 - i) * 3600000, // timestamp
        price,                             // open
        price * 1.01,                     // high
        price * 0.99,                     // low
        price + priceStep,                // close
        1000000                           // volume
      ]);
    }
    return candles;
  }
});
