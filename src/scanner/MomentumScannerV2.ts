import { ExchangeManager } from '../ExchangeManager';
import { CandleCache } from '../CandleCache';
import { Logger } from '../utils/Logger';
import { RateLimiter } from '../RateLimiter';
import { ExchangeConfig, Timeframe, OHLCV } from '../types';

export interface TopGainer {
  symbol: string;
  exchange: string;
  price: number;
  volume24h: number;
  change24h: number;
  changePercent24h: number;
  high24h: number;
  low24h: number;
  open24h: number;
}

export interface ScanOptions {
  topN: number;
  minVolume24h: number;
  excludeStablecoins?: boolean;
  exchanges?: string[];
  marketType?: 'spot' | 'futures' | 'usdc';
}

export interface ScanResult {
  topGainers: TopGainer[];
  totalScanned: number;
  timestamp: number;
  executionTimeMs: number;
}

export class MomentumScannerV2 {
  private logger = Logger.getInstance();
  private exchangeManagers: Map<string, ExchangeManager> = new Map();
  private candleCache: CandleCache;
  private rateLimiter: RateLimiter;
  private lastScanResult?: ScanResult;
  private lastScanTime: number = 0;
  
  // Stablecoin list to exclude
  private readonly STABLECOINS = new Set([
    'USDT', 'USDC', 'BUSD', 'DAI', 'TUSD', 'USDP', 'USDD', 
    'GUSD', 'FRAX', 'LUSD', 'USTC', 'FDUSD', 'PYUSD', 'EUR',
    'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY', 'HKD', 'NZD'
  ]);
  
  constructor(
    exchangeConfigsOrManagers: Map<string, ExchangeConfig | ExchangeManager>,
    candleCache: CandleCache,
    rateLimiter: RateLimiter
  ) {
    this.candleCache = candleCache;
    this.rateLimiter = rateLimiter;
    
    // Initialize exchange managers
    for (const [name, configOrManager] of exchangeConfigsOrManagers) {
      if (configOrManager instanceof ExchangeManager) {
        // Use existing manager directly
        this.exchangeManagers.set(name, configOrManager);
      } else {
        // Create new manager from config
        const manager = new ExchangeManager(configOrManager as ExchangeConfig, rateLimiter, candleCache);
        this.exchangeManagers.set(name, manager);
      }
    }
  }
  
  /**
   * Initialize all exchange connections
   */
  public async initialize(): Promise<void> {
    this.logger.info('Initializing Momentum Scanner V2...');
    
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
   * EFFICIENT SCAN: Use ticker data directly, no candle downloads
   */
  public async scan(options: ScanOptions): Promise<ScanResult> {
    const startTime = Date.now();
    
    this.logger.info(`Starting efficient momentum scan for top ${options.topN} gainers`);
    this.logger.info(`Filters: minVolume=$${options.minVolume24h.toLocaleString()}, USDT pairs only`);
    
    // Step 1: Fetch 24hr tickers (ONE API CALL)
    const allGainers = await this.fetchAndProcessTickers(options);
    
    // Step 2: Sort by 24h percentage change
    allGainers.sort((a, b) => b.changePercent24h - a.changePercent24h);
    
    // Step 3: Take Top N
    const topGainers = allGainers.slice(0, options.topN);
    
    // Step 4: Log the results
    const gainersDisplay = topGainers
      .map(g => `${g.symbol} (+${g.changePercent24h.toFixed(1)}%)`)
      .join(', ');
    
    this.logger.info(`[info] Top ${topGainers.length} gainers: [${gainersDisplay}]`);
    
    const result: ScanResult = {
      topGainers,
      totalScanned: allGainers.length,
      timestamp: Date.now(),
      executionTimeMs: Date.now() - startTime
    };
    
    this.lastScanResult = result;
    this.lastScanTime = Date.now();
    
    this.logger.info(`✅ Scan complete: ${topGainers.length} gainers found from ${allGainers.length} candidates in ${result.executionTimeMs}ms`);
    
    // Step 5: NOW download candles only for the Top N
    if (topGainers.length > 0) {
      await this.downloadCandlesForTopGainers(topGainers);
    }
    
    return result;
  }
  
  /**
   * Fetch tickers and process into TopGainer format
   * Uses Binance /ticker/24hr data directly - no candle downloads!
   */
  private async fetchAndProcessTickers(options: ScanOptions): Promise<TopGainer[]> {
    const gainers: TopGainer[] = [];
    const exchangesToScan = options.exchanges || Array.from(this.exchangeManagers.keys());
    
    for (const exchangeName of exchangesToScan) {
      const manager = this.exchangeManagers.get(exchangeName);
      if (!manager) continue;
      
      try {
        // Fetch ALL tickers in ONE call - includes 24hr change data!
        const tickers = await manager.fetch24hTickers();
        
        for (const [symbol, ticker] of Object.entries(tickers)) {
          // Filter by market type
          if (options.marketType === 'futures') {
            // Futures: only USDT perpetual contracts
            if (!symbol.endsWith('/USDT') && !symbol.endsWith('USDT')) {
              continue;
            }
          } else if (options.marketType === 'usdc') {
            // USDC Spot pairs only
            if (!symbol.endsWith('/USDC') && !symbol.endsWith('USDC')) {
              continue;
            }
          } else {
            // Default spot: USDT pairs only
            if (!symbol.endsWith('/USDT') && !symbol.endsWith('USDT')) {
              continue;
            }
          }
          
          // Filter: Exclude stablecoins
          if (options.excludeStablecoins) {
            const base = symbol.split('/')[0].replace('USDT', '').replace('USDC', '');
            if (this.STABLECOINS.has(base)) {
              continue;
            }
          }
          
          // Filter: Exclude tokens with numbers or suspicious names
          const baseSymbol = symbol.split('/')[0];
          if (/\d/.test(baseSymbol)) {
            continue; // Skip tokens with numbers
          }
          if (baseSymbol.length > 8) {
            continue; // Skip suspiciously long token names
          }
          
          // Cast ticker to any for flexible access
          const tickerData = ticker as any;
          
          // Get volume (prefer quoteVolume which is in USDT)
          const volume24h = tickerData.quoteVolume || tickerData.quote || 0;
          
          // Filter: Minimum volume
          if (volume24h < options.minVolume24h) {
            continue;
          }
          
          // Get current price
          const currentPrice = tickerData.last || tickerData.close || 0;
          if (!currentPrice || currentPrice <= 0) {
            continue;
          }
          
          // Calculate 24h change percentage
          // Method 1: Use percentage if directly available
          let changePercent24h = tickerData.percentage;
          
          // Method 2: Calculate from open price if available
          if (changePercent24h === undefined && tickerData.open) {
            const open24h = tickerData.open;
            if (open24h > 0) {
              changePercent24h = ((currentPrice / open24h) - 1) * 100;
            }
          }
          
          // Method 3: Use change if available
          if (changePercent24h === undefined && tickerData.change !== undefined) {
            const change24h = tickerData.change;
            const open24h = currentPrice - change24h;
            if (open24h > 0) {
              changePercent24h = (change24h / open24h) * 100;
            }
          }
          
          // Skip if we couldn't calculate change
          if (changePercent24h === undefined || isNaN(changePercent24h)) {
            continue;
          }
          
          // Only include gainers (positive change)
          if (changePercent24h <= 0) {
            continue;
          }
          
          gainers.push({
            symbol,
            exchange: exchangeName,
            price: currentPrice,
            volume24h: volume24h,
            change24h: tickerData.change || (currentPrice - (tickerData.open || currentPrice)),
            changePercent24h: changePercent24h,
            high24h: tickerData.high || currentPrice,
            low24h: tickerData.low || currentPrice,
            open24h: tickerData.open || currentPrice
          });
        }
        
        this.logger.info(`Processed ${Object.keys(tickers).length} tickers from ${exchangeName}, found ${gainers.length} qualified gainers`);
        
      } catch (error: any) {
        this.logger.error(`Failed to fetch tickers from ${exchangeName}`, error);
      }
    }
    
    return gainers;
  }
  
  /**
   * Download candles ONLY for the selected Top N gainers
   * This happens AFTER selection to minimize API calls
   */
  private async downloadCandlesForTopGainers(topGainers: TopGainer[]): Promise<void> {
    const timeframes: Timeframe[] = ['3m', '5m', '15m'];
    const candleLimit = 1000; // Download 1000 candles for backtesting
    
    this.logger.info(`Downloading candles for ${topGainers.length} top gainers...`);
    
    for (const gainer of topGainers) {
      const manager = this.exchangeManagers.get(gainer.exchange);
      if (!manager) continue;
      
      for (const timeframe of timeframes) {
        try {
          // Check cache first
          const cached = await this.candleCache.get(
            gainer.exchange,
            gainer.symbol,
            timeframe,
            Date.now() - (candleLimit * this.timeframeToMs(timeframe)),
            Date.now()
          );
          
          if (cached && cached.length >= 100) {
            this.logger.debug(`Using cached candles for ${gainer.symbol} ${timeframe}`);
            continue;
          }
          
          // Download fresh candles
          this.logger.info(`Downloading ${candleLimit} ${timeframe} candles for ${gainer.symbol}...`);
          const candles = await manager.fetchOHLCV(
            gainer.symbol,
            timeframe,
            undefined,
            candleLimit
          );
          
          if (candles && candles.length > 0) {
            await this.candleCache.set(
              gainer.exchange,
              gainer.symbol,
              timeframe,
              candles
            );
            this.logger.debug(`Cached ${candles.length} candles for ${gainer.symbol} ${timeframe}`);
          }
          
          // Small delay to respect rate limits
          await new Promise(resolve => setTimeout(resolve, 100));
          
        } catch (error: any) {
          this.logger.warn(`Failed to download candles for ${gainer.symbol} ${timeframe}: ${error.message}`);
        }
      }
    }
    
    this.logger.info(`✅ Candle download complete for top ${topGainers.length} gainers`);
  }
  
  /**
   * Convert timeframe string to milliseconds
   */
  private timeframeToMs(timeframe: string): number {
    const unit = timeframe.slice(-1);
    const value = parseInt(timeframe.slice(0, -1), 10);
    
    switch (unit) {
      case 'm': return value * 60 * 1000;
      case 'h': return value * 60 * 60 * 1000;
      case 'd': return value * 24 * 60 * 60 * 1000;
      case 'w': return value * 7 * 24 * 60 * 60 * 1000;
      case 'M': return value * 30 * 24 * 60 * 60 * 1000;
      default: return 60 * 1000; // Default 1m
    }
  }
  
  /**
   * Get last scan result
   */
  public getLastScanResult(): ScanResult | undefined {
    return this.lastScanResult;
  }
  
  /**
   * Get specific exchange manager
   */
  public getExchangeManager(exchange: string): ExchangeManager | undefined {
    return this.exchangeManagers.get(exchange);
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
