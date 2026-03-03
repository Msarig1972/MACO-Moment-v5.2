import { ExchangeManager } from '../ExchangeManager';
import { CandleCache } from '../CandleCache';
import { Logger } from '../utils/Logger';
import { RateLimiter } from '../RateLimiter';
import { MarketTicker, GainerData, ScannerResult, ScannerOptions } from './ScannerTypes';
import { ExchangeConfig, OHLCV } from '../types';

export class MomentumScanner {
  private logger = Logger.getInstance();
  private exchangeManagers: Map<string, ExchangeManager> = new Map();
  private candleCache: CandleCache;
  private rateLimiter: RateLimiter;
  private lastScanResult?: ScannerResult;
  private lastScanTime: number = 0;
  
  // Stablecoin list to exclude
  private readonly STABLECOINS = [
    'USDT', 'USDC', 'BUSD', 'DAI', 'TUSD', 'USDP', 'USDD', 
    'GUSD', 'FRAX', 'LUSD', 'USTC', 'FDUSD', 'PYUSD'
  ];
  
  constructor(
    exchangeConfigs: Map<string, ExchangeConfig>,
    candleCache: CandleCache,
    rateLimiter: RateLimiter
  ) {
    this.candleCache = candleCache;
    this.rateLimiter = rateLimiter;
    
    // Initialize exchange managers
    for (const [name, config] of exchangeConfigs) {
      const manager = new ExchangeManager(config, rateLimiter, candleCache);
      this.exchangeManagers.set(name, manager);
    }
  }
  
  /**
   * Initialize all exchange connections
   */
  public async initialize(): Promise<void> {
    this.logger.info('Initializing momentum scanner...');
    
    for (const [name, manager] of this.exchangeManagers) {
      try {
        await manager.initialize();
        this.logger.info(`Exchange ${name} initialized for scanning`);
      } catch (error: any) {
        this.logger.error(`Failed to initialize ${name} for scanning`, error);
      }
    }
  }
  
  /**
   * Scan for top gainers across all configured exchanges
   */
  public async scan(options: ScannerOptions): Promise<ScannerResult> {
    const startTime = Date.now();
    
    // Check if we have a recent cached result
    if (options.cacheResults && this.lastScanResult) {
      const cacheAge = (Date.now() - this.lastScanTime) / 60000; // minutes
      if (cacheAge < (options.cacheTtlMinutes || 5)) {
        this.logger.info('Returning cached scanner result');
        return this.lastScanResult;
      }
    }
    
    this.logger.info(`Starting momentum scan for top ${options.topN} gainers`);
    
    // Step 1: Fetch top 500 coins by volume from each exchange
    const volumeData = await this.fetchTopVolumeCoins(options);
    this.logger.info(`Fetched ${volumeData.length} coins by volume`);
    
    // Step 2 & 3: Calculate 24h gains for each coin
    const gainersData = await this.calculate24hGains(volumeData, options);
    
    // Step 4: Sort by gain and return top N (gainers only)
    const topGainers = gainersData
      .filter(g => g.gain24h > 0) // Only gainers, no losers
      .sort((a, b) => b.gain24h - a.gain24h)
      .slice(0, options.topN);
    
    const result: ScannerResult = {
      topGainers,
      totalScanned: volumeData.length,
      timestamp: Date.now(),
      executionTimeMs: Date.now() - startTime
    };
    
    // Cache the result
    if (options.cacheResults) {
      this.lastScanResult = result;
      this.lastScanTime = Date.now();
    }
    
    this.logger.info(`Scan complete: ${topGainers.length} gainers found in ${result.executionTimeMs}ms`);
    
    return result;
  }
  
  /**
   * Fetch top 500 coins by 24h volume
   */
  private async fetchTopVolumeCoins(options: ScannerOptions): Promise<MarketTicker[]> {
    const allTickers: MarketTicker[] = [];
    
    for (const exchangeName of options.exchanges) {
      const manager = this.exchangeManagers.get(exchangeName);
      if (!manager) continue;
      
      try {
        // Fetch 24h tickers from exchange
        const tickers = await manager.fetch24hTickers();
        
        for (const [symbol, tickerRaw] of Object.entries(tickers)) {
          const ticker = tickerRaw as any;
          // Skip non-USDT pairs
          if (!symbol.endsWith('/USDT')) continue;
          
          // Skip stablecoins if configured
          if (options.excludeStablecoins) {
            const base = symbol.split('/')[0];
            if (this.STABLECOINS.includes(base)) continue;
          }
          
          // Skip low volume
          const volume24h = ticker.quoteVolume || 0;
          if (volume24h < options.minVolume24h) continue;
          
          allTickers.push({
            symbol,
            baseVolume24h: ticker.baseVolume || 0,
            quoteVolume24h: volume24h,
            last: ticker.last || 0,
            timestamp: ticker.timestamp || Date.now()
          });
        }
      } catch (error: any) {
        this.logger.error(`Failed to fetch tickers from ${exchangeName}`, error);
      }
    }
    
    // Sort by volume and take top 500
    return allTickers
      .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h)
      .slice(0, 500);
  }
  
  /**
   * Calculate 24h gains using real OHLCV data
   */
  private async calculate24hGains(
    tickers: MarketTicker[], 
    options: ScannerOptions
  ): Promise<GainerData[]> {
    const gains: GainerData[] = [];
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    
    // Process in batches to avoid overwhelming the API
    const batchSize = 10;
    for (let i = 0; i < tickers.length; i += batchSize) {
      const batch = tickers.slice(i, i + batchSize);
      
      await Promise.all(batch.map(async (ticker) => {
        try {
          // Find which exchange has this symbol
          let exchangeName = '';
          let manager: ExchangeManager | undefined;
          
          for (const [name, mgr] of this.exchangeManagers) {
            // Check if this exchange has this symbol
            const markets = await mgr.getMarkets();
            if (markets[ticker.symbol]) {
              exchangeName = name;
              manager = mgr;
              break;
            }
          }
          
          if (!manager) {
            this.logger.debug(`Symbol ${ticker.symbol} not found on any exchange`);
            return;
          }
          
          // Fetch 24h of 1h candles (24 candles)
          const candles = await this.fetchCandlesWithCache(
            manager,
            ticker.symbol,
            '1h',
            24
          );
          
          if (!candles || candles.length < 24) {
            this.logger.debug(`Insufficient candle data for ${ticker.symbol}`);
            return;
          }
          
          // Get price now (latest candle close) and 24h ago (first candle open)
          const priceNow = candles[candles.length - 1].close;
          const price24hAgo = candles[0].open;
          
          // Calculate 24h gain
          const gain24h = (priceNow / price24hAgo) - 1;
          
          gains.push({
            symbol: ticker.symbol,
            exchange: exchangeName,
            volume24h: ticker.quoteVolume24h,
            priceNow,
            price24hAgo,
            gain24h,
            timestamp: now
          });
          
        } catch (error: any) {
          this.logger.debug(`Failed to calculate gain for ${ticker.symbol}:`, error.message);
        }
      }));
      
      // Small delay between batches to respect rate limits
      if (i + batchSize < tickers.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    
    return gains;
  }
  
  /**
   * Fetch candles with cache support
   */
  private async fetchCandlesWithCache(
    manager: ExchangeManager,
    symbol: string,
    timeframe: string,
    limit: number
  ): Promise<OHLCV[]> {
    const cacheKey = `${manager.getExchangeName()}_${symbol}_${timeframe}`;
    
    // Try to get from cache first
    const cached = await this.candleCache.get(
      manager.getExchangeName(),
      symbol,
      timeframe,
      Date.now() - limit * 60 * 60 * 1000, // Start time
      Date.now() // End time
    );
    
    if (cached && cached.length >= limit) {
      this.logger.debug(`Using cached candles for ${symbol}`);
      return cached;
    }
    
    // Fetch from exchange via REST (not WebSocket)
    this.logger.debug(`Fetching fresh candles for ${symbol}`);
    const raw = await manager.fetchOHLCV(symbol, timeframe as any, undefined, limit);
    const candles: OHLCV[] = (raw || []).map((c: any) => ({
      timestamp: c[0],
      open: c[1],
      high: c[2],
      low: c[3],
      close: c[4],
      volume: c[5]
    }));
    
    // Cache the result
    if (candles && candles.length > 0) {
      await this.candleCache.set(
        manager.getExchangeName(),
        symbol,
        timeframe,
        candles
      );
    }
    
    return candles;
  }
  
  /**
   * Get last scan result
   */
  public getLastScanResult(): ScannerResult | undefined {
    return this.lastScanResult;
  }
  
  /**
   * Close all connections
   */
  public async close(): Promise<void> {
    for (const manager of this.exchangeManagers.values()) {
      await manager.close();
    }
  }
}
