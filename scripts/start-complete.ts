// @ts-nocheck
/**
 * Complete startup script for MACO Moment v5.2
 * This ensures proper warmup, optimization, and soldier deployment
 */

import { ConfigManager } from '../src/config/ConfigManager';
import { CandleCache } from '../src/CandleCache';
import { RateLimiter } from '../src/RateLimiter';
import { ExchangeManager } from '../src/ExchangeManager';
import { MomentumScanner } from '../src/scanner/MomentumScanner';
import { TradingSystem } from '../src/trading/TradingSystem';
import { Logger } from '../src/utils/Logger';
import { Timeframe } from '../src/types';
import path from 'path';
import fs from 'fs-extra';

const STABLECOINS = [
  'USDT', 'USDC', 'BUSD', 'DAI', 'TUSD', 'USDP', 'USDD', 'GUSD', 'FRAX', 'LUSD', 'USTC', 'FDUSD', 'PYUSD'
];

async function getTopSymbolsByVolume(manager: ExchangeManager, topN: number): Promise<string[]> {
  const logger = Logger.getInstance();
  
  try {
    logger.info('Fetching 24h tickers from Binance...');
    const tickers = await manager.fetch24hTickers();
    
    const entries = Object.entries(tickers)
      .filter(([symbol]) => symbol.endsWith('/USDT'))
      .filter(([symbol]) => {
        const base = symbol.split('/')[0];
        return !STABLECOINS.includes(base);
      })
      .map(([symbol, t]: any) => ({ 
        symbol, 
        vol: parseFloat(t.quoteVolume || 0) 
      }));

    const sorted = entries
      .sort((a, b) => b.vol - a.vol)
      .slice(0, topN)
      .map(e => e.symbol);
      
    logger.info(`Top ${topN} symbols by volume: ${sorted.join(', ')}`);
    return sorted;
  } catch (error) {
    logger.error('Error fetching top symbols', error as Error);
    return [];
  }
}

async function warmupCandles(
  manager: ExchangeManager, 
  cache: CandleCache, 
  symbols: string[], 
  timeframes: Timeframe[]
): Promise<void> {
  const logger = Logger.getInstance();
  let successCount = 0;
  let failCount = 0;
  
  for (const tf of timeframes) {
    logger.info(`Warming up ${tf} candles for ${symbols.length} symbols...`);
    
    for (const symbol of symbols) {
      try {
        // Fetch 1000 candles
        const candles = await manager.fetchOHLCV(symbol, tf, undefined, 1000);
        
        if (candles && candles.length > 0) {
          logger.info(`✓ Warmed ${symbol} ${tf}: ${candles.length} candles`);
          successCount++;
        } else {
          logger.warn(`⚠ No candles for ${symbol} ${tf}`);
          failCount++;
        }
        
        // Small delay to respect rate limits
        await new Promise(resolve => setTimeout(resolve, 100));
        
      } catch (e: any) {
        logger.error(`✗ Failed ${symbol} ${tf}: ${e?.message || e}`);
        failCount++;
      }
    }
  }
  
  logger.info(`Warmup complete: ${successCount} successful, ${failCount} failed`);
}

async function runOptimization(scanner: MomentumScanner): Promise<void> {
  const logger = Logger.getInstance();
  
  logger.info('Starting optimization scan...');
  
  try {
    const result = await scanner.scan({
      topN: 5,
      minVolume24h: 1000000, // $1M minimum volume
      excludeStablecoins: true,
      exchanges: ['binance'],
      cacheResults: true,
      cacheTtlMinutes: 60
    });
    
    logger.info(`Optimization complete: Found ${result.topGainers.length} gainers`);
    
    if (result.topGainers.length > 0) {
      logger.info('Top 3 gainers:');
      result.topGainers.slice(0, 3).forEach((g, i) => {
        logger.info(`  ${i+1}. ${g.symbol}: +${(g.gain24h * 100).toFixed(2)}% (Vol: $${(g.volume24h / 1000000).toFixed(1)}M)`);
      });
    }
    
    return result;
  } catch (error) {
    logger.error('Optimization failed', error as Error);
    throw error;
  }
}

async function main(): Promise<void> {
  const logger = Logger.getInstance();
  
  logger.info('='.repeat(60));
  logger.info('MACO Moment v5.2 - Complete Startup');
  logger.info('='.repeat(60));
  
  try {
    // Step 1: Initialize configuration
    logger.info('\n📁 Step 1: Loading configuration...');
    const configManager = ConfigManager.getInstance();
    
    // Load configs from the correct paths
    const projectRoot = path.resolve(__dirname, '..');
    const accountPath = path.join(projectRoot, 'config', 'accountConfig.json.json');
    const strategyPath = path.join(projectRoot, 'config', 'strategyConfig.json.json');
    
    if (!fs.existsSync(accountPath)) {
      logger.error(`Account config not found at: ${accountPath}`);
      process.exit(1);
    }
    
    if (!fs.existsSync(strategyPath)) {
      logger.error(`Strategy config not found at: ${strategyPath}`);
      process.exit(1);
    }
    
    const accountConfig = await configManager.loadAccountConfig(accountPath);
    const strategyConfig = await configManager.loadStrategyConfig(strategyPath);
    
    logger.info('✓ Configuration loaded successfully');
    
    // Step 2: Initialize cache
    logger.info('\n💾 Step 2: Initializing cache...');
    const cacheConfig = configManager.getCacheConfig();
    const cache = new CandleCache(cacheConfig);
    await cache.initialize();
    logger.info('✓ Cache initialized');
    
    // Step 3: Initialize rate limiter
    logger.info('\n⏱️ Step 3: Setting up rate limiter...');
    const rateLimiter = new RateLimiter();
    logger.info('✓ Rate limiter ready');
    
    // Step 4: Connect to Binance
    logger.info('\n🔗 Step 4: Connecting to Binance...');
    const binanceConfig = configManager.getExchangeConfig('binance');
    
    if (!binanceConfig) {
      logger.error('Binance configuration not found!');
      logger.error('Please check config/accountConfig.json.json has valid Binance API credentials');
      process.exit(1);
    }
    
    const exchangeManager = new ExchangeManager(binanceConfig, rateLimiter, cache);
    
    // Load markets first
    logger.info('Loading Binance markets...');
    await exchangeManager.getMarkets();
    logger.info('✓ Connected to Binance successfully');
    
    // Step 5: Get top symbols and warm up candles
    logger.info('\n📊 Step 5: Warming up candle cache...');
    
    // Always get at least 10 symbols for warmup
    const topN = Math.max(10, strategyConfig?.topNScan || 5);
    const timeframes: Timeframe[] = strategyConfig?.timeframes || ['3m', '5m', '15m'];
    
    logger.info(`Fetching top ${topN} USDT pairs by 24h volume...`);
    const symbols = await getTopSymbolsByVolume(exchangeManager, topN);
    
    if (symbols.length === 0) {
      logger.error('No symbols found! Please check:');
      logger.error('1. Binance API credentials are valid');
      logger.error('2. Network connection is working');
      logger.error('3. Binance API is accessible');
      await exchangeManager.close();
      process.exit(1);
    }
    
    logger.info(`Found ${symbols.length} symbols to warm up`);
    await warmupCandles(exchangeManager, cache, symbols, timeframes);
    
    // Step 6: Run initial optimization
    logger.info('\n🔬 Step 6: Running initial optimization...');
    
    const exchangeConfigs = new Map();
    exchangeConfigs.set('binance', binanceConfig);
    
    const scanner = new MomentumScanner(exchangeConfigs, cache, rateLimiter);
    await scanner.initialize();
    
    const scanResult = await runOptimization(scanner);
    
    // Step 7: Show cache statistics
    logger.info('\n📈 Step 7: Cache statistics...');
    const stats = await cache.getStats();
    logger.info(`Cache type: ${stats.type}`);
    logger.info(`Total keys cached: ${stats.totalKeys}`);
    if (stats.sizeBytes) {
      logger.info(`Cache size: ${(stats.sizeBytes / 1024 / 1024).toFixed(2)} MB`);
    }
    
    // Step 8: Initialize Trading System (optional - uncomment if needed)
    /*
    logger.info('\n🤖 Step 8: Initializing Trading System...');
    const tradingConfig = {
      exchanges: exchangeConfigs,
      capital: {
        initialCapital: 100,
        maxRiskPerTrade: 0.02,
        maxDrawdown: 0.20
      },
      strategy: strategyConfig
    };
    
    const tradingSystem = new TradingSystem(tradingConfig);
    await tradingSystem.initialize();
    logger.info('✓ Trading system initialized');
    */
    
    // Cleanup
    logger.info('\n🧹 Cleaning up...');
    await scanner.close();
    await exchangeManager.close();
    await cache.close();
    
    logger.info('\n' + '='.repeat(60));
    logger.info('✅ STARTUP COMPLETE - System is ready!');
    logger.info('='.repeat(60));
    
    logger.info('\nNext steps:');
    logger.info('1. Run backend: npm run dev');
    logger.info('2. Run frontend: cd webapp && npm run dev');
    logger.info('3. Open browser: http://localhost:5173');
    
  } catch (error) {
    logger.error('Startup failed!', error as Error);
    process.exit(1);
  }
}

// Run the complete startup
main().catch(err => {
  const logger = Logger.getInstance();
  logger.error('Fatal error during startup', err as Error);
  process.exit(1);
});
