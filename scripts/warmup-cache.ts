// @ts-nocheck
import { ConfigManager } from '../src/config/ConfigManager';
import { CandleCache } from '../src/CandleCache';
import { RateLimiter } from '../src/RateLimiter';
import { ExchangeManager } from '../src/ExchangeManager';
import { Timeframe } from '../src/types';
import { Logger } from '../src/utils/Logger';
import path from 'path';
import fs from 'fs-extra';

const STABLECOINS = [
  'USDT', 'USDC', 'BUSD', 'DAI', 'TUSD', 'USDP', 'USDD', 'GUSD', 'FRAX', 'LUSD', 'USTC', 'FDUSD', 'PYUSD'
];

async function getTopSymbolsByVolume(manager: ExchangeManager, topN: number): Promise<string[]> {
  const tickers = await manager.fetch24hTickers();
  const entries = Object.entries(tickers)
    .filter(([symbol]) => symbol.endsWith('/USDT'))
    .filter(([symbol]) => {
      const base = symbol.split('/')[0];
      return !STABLECOINS.includes(base);
    })
    .map(([symbol, t]: any) => ({ symbol, vol: t.quoteVolume || 0 }));

  return entries
    .sort((a, b) => b.vol - a.vol)
    .slice(0, topN)
    .map(e => e.symbol);
}

async function warmup(): Promise<void> {
  const logger = Logger.getInstance();
  const configManager = ConfigManager.getInstance();

  // Resolve config directory relative to this script
  const projectRoot = path.resolve(__dirname, '..');
  const configDir = path.join(projectRoot, 'config');

  const resolveConfigFile = (baseName: string): string | null => {
    const candidates = [
      path.join(configDir, baseName),
      path.join(configDir, `${baseName}.json`),
      path.join(process.cwd(), 'config', baseName),
      path.join(process.cwd(), 'config', `${baseName}.json`),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  };

  const accountPath = resolveConfigFile('accountConfig.json');
  const strategyPath = resolveConfigFile('strategyConfig.json');

  if (!accountPath) {
    logger.error(`Account config file not found. Looked in: ${configDir} and ${path.join(process.cwd(), 'config')}`);
    return;
  }
  if (!strategyPath) {
    logger.error(`Strategy config file not found. Looked in: ${configDir} and ${path.join(process.cwd(), 'config')}`);
    return;
  }

  // Load configs explicitly using resolved paths
  await configManager.loadAccountConfig(accountPath);
  const strategyConfig = await configManager.loadStrategyConfig(strategyPath);

  const cacheConfig = configManager.getCacheConfig();
  const cache = new CandleCache(cacheConfig);
  await cache.initialize();

  const rateLimiter = new RateLimiter();
  const binanceConfig = configManager.getExchangeConfig('binance');
  if (!binanceConfig) {
    logger.error('Binance configuration not found. Set BINANCE_API_KEY and BINANCE_API_SECRET in environment.');
    return;
  }

  const manager = new ExchangeManager(binanceConfig, rateLimiter, cache);
  await manager.getMarkets();

  // Determine Top N and timeframes from strategyConfig
  // Always fetch at least 10 for better warmup coverage
  const configTopN = strategyConfig?.scanner?.topN ?? strategyConfig?.topNScan ?? 5;
  const topN: number = Math.max(10, configTopN); // Ensure we fetch at least 10
  const timeframes: Timeframe[] = (strategyConfig?.timeframes as Timeframe[]) || ['3m', '5m', '15m'];

  logger.info(`Fetching Top ${topN} USDT pairs for warmup...`);
  const symbols = await getTopSymbolsByVolume(manager, topN);
  
  if (symbols.length === 0) {
    logger.error('No symbols found! Check Binance API connection and credentials.');
    return;
  }
  
  logger.info(`Found ${symbols.length} symbols to warm up: ${symbols.slice(0, 5).join(', ')}...`);

  for (const tf of timeframes) {
    for (const symbol of symbols) {
      try {
        await manager.fetchOHLCV(symbol, tf, undefined, 1000);
        logger.info(`Warmed ${symbol} ${tf}`);
      } catch (e: any) {
        logger.warn(`Failed warming ${symbol} ${tf}: ${e?.message || e}`);
      }
    }
  }

  const stats = await cache.getStats();
  logger.info(`Cache type: ${stats.type}, total keys: ${stats.totalKeys}${stats.sizeBytes ? `, sizeBytes: ${stats.sizeBytes}` : ''}`);

  await manager.close();
  await cache.close();
}

warmup().catch(err => {
  const logger = Logger.getInstance();
  logger.error('Warmup failed', err as Error);
  process.exit(1);
});
