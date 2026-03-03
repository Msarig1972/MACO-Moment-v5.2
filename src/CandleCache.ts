import { createClient, RedisClientType } from 'redis';
import fs from 'fs-extra';
import path from 'path';
import crypto from 'crypto';
import { OHLCV, CandleData, CacheConfig } from './types';
import { Logger } from './utils/Logger';

export class CandleCache {
  private redisClient?: RedisClientType;
  private cacheConfig: CacheConfig;
  private logger: Logger;
  private diskCachePath: string;
  private readonly DEFAULT_TTL_HOURS = 24;
  
  constructor(config: CacheConfig) {
    this.cacheConfig = config;
    this.logger = Logger.getInstance();
    this.diskCachePath = config.diskPath || path.join(process.cwd(), 'cache', 'candles');
    
    // Ensure disk cache directory exists
    fs.ensureDirSync(this.diskCachePath);
  }

  /**
   * Initialize cache connection
   */
  public async initialize(): Promise<void> {
    if (this.cacheConfig.type === 'redis' && this.cacheConfig.redisUrl) {
      try {
        await this.connectRedis();
        this.logger.info('Redis cache initialized successfully');
      } catch (error) {
        this.logger.warn('Failed to connect to Redis, falling back to disk cache', { error });
        this.cacheConfig.type = 'disk';
      }
    }
    
    if (this.cacheConfig.type === 'disk') {
      this.logger.info(`Disk cache initialized at: ${this.diskCachePath}`);
      // Clean up expired cache files on startup
      await this.cleanExpiredDiskCache();
    }
    
    // ready
  }

  /**
   * Connect to Redis
   */
  private async connectRedis(): Promise<void> {
    this.redisClient = createClient({
      url: this.cacheConfig.redisUrl,
      socket: {
        connectTimeout: 5000,
        reconnectStrategy: (retries) => {
          if (retries > 3) {
            this.logger.error('Max Redis reconnection attempts reached');
            return new Error('Max reconnection attempts');
          }
          return Math.min(retries * 100, 3000);
        }
      }
    });

    this.redisClient.on('error', (error) => {
      this.logger.error('Redis client error', error);
    });

    this.redisClient.on('connect', () => {
      this.logger.info('Redis client connected');
    });

    await this.redisClient.connect();
  }

  /**
   * Get cached candles
   */
  public async get(
    exchange: string,
    symbol: string,
    timeframe: string,
    startTime?: number,
    endTime?: number
  ): Promise<OHLCV[] | null> {
    const cacheKey = this.generateCacheKey(exchange, symbol, timeframe);
    
    try {
      let cachedData: CandleData | null = null;
      
      if (this.cacheConfig.type === 'redis' && this.redisClient?.isOpen) {
        cachedData = await this.getFromRedis(cacheKey);
      } else {
        cachedData = await this.getFromDisk(cacheKey);
      }
      
      if (!cachedData) {
        return null;
      }
      
      // Check if cache is expired
      const ttlMs = (this.cacheConfig.ttlHours || this.DEFAULT_TTL_HOURS) * 3600000;
      if (Date.now() - cachedData.lastUpdate > ttlMs) {
        this.logger.debug(`Cache expired for ${cacheKey}`);
        await this.delete(exchange, symbol, timeframe);
        return null;
      }
      
      // Filter candles by time range if specified
      let candles = cachedData.candles;
      if (startTime) {
        candles = candles.filter(c => c.timestamp >= startTime);
      }
      if (endTime) {
        candles = candles.filter(c => c.timestamp <= endTime);
      }
      
      this.logger.debug(`Cache hit for ${cacheKey}, returning ${candles.length} candles`);
      return candles;
      
    } catch (error) {
      this.logger.error(`Error getting cache for ${cacheKey}`, error as Error);
      return null;
    }
  }

  /**
   * Set cached candles
   */
  public async set(
    exchange: string,
    symbol: string,
    timeframe: string,
    candles: OHLCV[]
  ): Promise<void> {
    const cacheKey = this.generateCacheKey(exchange, symbol, timeframe);
    
    // Get existing cache to merge with new candles
    const existingCandles = await this.get(exchange, symbol, timeframe) || [];
    
    // Merge and deduplicate candles
    const mergedCandles = this.mergeAndDeduplicateCandles(existingCandles, candles);
    
    const cacheData: CandleData = {
      symbol,
      timeframe,
      candles: mergedCandles,
      lastUpdate: Date.now()
    };
    
    try {
      if (this.cacheConfig.type === 'redis' && this.redisClient?.isOpen) {
        await this.setToRedis(cacheKey, cacheData);
      } else {
        await this.setToDisk(cacheKey, cacheData);
      }
      
      this.logger.debug(`Cached ${mergedCandles.length} candles for ${cacheKey}`);
    } catch (error) {
      this.logger.error(`Error setting cache for ${cacheKey}`, error as Error);
    }
  }

  /**
   * Update cached candles with new data
   */
  public async update(
    exchange: string,
    symbol: string,
    timeframe: string,
    newCandles: OHLCV[]
  ): Promise<void> {
    const existing = await this.get(exchange, symbol, timeframe) || [];
    const merged = this.mergeAndDeduplicateCandles(existing, newCandles);
    
    // Only update if we have new data
    if (merged.length > existing.length) {
      await this.set(exchange, symbol, timeframe, merged);
    }
  }

  /**
   * Delete cached candles
   */
  public async delete(
    exchange: string,
    symbol: string,
    timeframe: string
  ): Promise<void> {
    const cacheKey = this.generateCacheKey(exchange, symbol, timeframe);
    
    try {
      if (this.cacheConfig.type === 'redis' && this.redisClient?.isOpen) {
        await this.redisClient.del(cacheKey);
      } else {
        const filePath = this.getCacheFilePath(cacheKey);
        await fs.remove(filePath);
      }
      
      this.logger.debug(`Deleted cache for ${cacheKey}`);
    } catch (error) {
      this.logger.error(`Error deleting cache for ${cacheKey}`, error as Error);
    }
  }

  /**
   * Clear all cache
   */
  public async clearAll(): Promise<void> {
    try {
      if (this.cacheConfig.type === 'redis' && this.redisClient?.isOpen) {
        await this.redisClient.flushAll();
        this.logger.info('Cleared all Redis cache');
      } else {
        await fs.emptyDir(this.diskCachePath);
        this.logger.info('Cleared all disk cache');
      }
    } catch (error) {
      this.logger.error('Error clearing cache', error as Error);
    }
  }

  /**
   * Get cache statistics
   */
  public async getStats(): Promise<{
    type: string;
    totalKeys: number;
    sizeBytes?: number;
  }> {
    if (this.cacheConfig.type === 'redis' && this.redisClient?.isOpen) {
      const info = await this.redisClient.dbSize();
      return {
        type: 'redis',
        totalKeys: info
      };
    } else {
      const files = await fs.readdir(this.diskCachePath);
      let totalSize = 0;
      
      for (const file of files) {
        const stats = await fs.stat(path.join(this.diskCachePath, file));
        totalSize += stats.size;
      }
      
      return {
        type: 'disk',
        totalKeys: files.length,
        sizeBytes: totalSize
      };
    }
  }

  /**
   * Generate cache key
   */
  private generateCacheKey(exchange: string, symbol: string, timeframe: string): string {
    return `candles:${exchange}:${symbol}:${timeframe}`;
  }

  /**
   * Get cache file path for disk storage
   */
  private getCacheFilePath(cacheKey: string): string {
    // Create a safe filename from cache key
    const hash = crypto.createHash('md5').update(cacheKey).digest('hex');
    return path.join(this.diskCachePath, `${hash}.json`);
  }

  /**
   * Get from Redis cache
   */
  private async getFromRedis(cacheKey: string): Promise<CandleData | null> {
    if (!this.redisClient?.isOpen) return null;
    
    const data = await this.redisClient.get(cacheKey);
    if (!data) return null;
    
    try {
      return JSON.parse(data) as CandleData;
    } catch (error) {
      this.logger.error(`Error parsing Redis cache for ${cacheKey}`, error as Error);
      return null;
    }
  }

  /**
   * Set to Redis cache
   */
  private async setToRedis(cacheKey: string, data: CandleData): Promise<void> {
    if (!this.redisClient?.isOpen) return;
    
    const ttlSeconds = (this.cacheConfig.ttlHours || this.DEFAULT_TTL_HOURS) * 3600;
    await this.redisClient.setEx(
      cacheKey,
      ttlSeconds,
      JSON.stringify(data)
    );
  }

  /**
   * Get from disk cache
   */
  private async getFromDisk(cacheKey: string): Promise<CandleData | null> {
    const filePath = this.getCacheFilePath(cacheKey);
    
    if (!await fs.pathExists(filePath)) {
      return null;
    }
    
    try {
      const data = await fs.readJson(filePath) as CandleData;
      return data;
    } catch (error) {
      this.logger.error(`Error reading disk cache for ${cacheKey}`, error as Error);
      return null;
    }
  }

  /**
   * Set to disk cache
   */
  private async setToDisk(cacheKey: string, data: CandleData): Promise<void> {
    const filePath = this.getCacheFilePath(cacheKey);
    
    try {
      await fs.writeJson(filePath, data, { spaces: 0 });
      
      // Also write a metadata file for easier management
      const metaPath = `${filePath}.meta`;
      await fs.writeJson(metaPath, {
        key: cacheKey,
        lastUpdate: data.lastUpdate,
        expiresAt: data.lastUpdate + (this.cacheConfig.ttlHours || this.DEFAULT_TTL_HOURS) * 3600000,
        candleCount: data.candles.length
      });
    } catch (error) {
      this.logger.error(`Error writing disk cache for ${cacheKey}`, error as Error);
    }
  }

  /**
   * Merge and deduplicate candles
   */
  private mergeAndDeduplicateCandles(existing: OHLCV[], newCandles: OHLCV[]): OHLCV[] {
    const candleMap = new Map<number, OHLCV>();
    
    // Add existing candles
    existing.forEach(candle => {
      candleMap.set(candle.timestamp, candle);
    });
    
    // Add/update with new candles
    newCandles.forEach(candle => {
      candleMap.set(candle.timestamp, candle);
    });
    
    // Sort by timestamp and return
    return Array.from(candleMap.values()).sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Clean expired disk cache files
   */
  private async cleanExpiredDiskCache(): Promise<void> {
    try {
      const files = await fs.readdir(this.diskCachePath);
      let cleanedCount = 0;
      
      for (const file of files) {
        if (file.endsWith('.meta')) {
          const metaPath = path.join(this.diskCachePath, file);
          try {
            const meta = await fs.readJson(metaPath);
            if (meta.expiresAt < Date.now()) {
              // Remove both meta and data files
              await fs.remove(metaPath);
              await fs.remove(metaPath.replace('.meta', ''));
              cleanedCount++;
            }
          } catch (error) {
            // Ignore corrupted meta files
          }
        }
      }
      
      if (cleanedCount > 0) {
        this.logger.info(`Cleaned ${cleanedCount} expired cache files`);
      }
    } catch (error) {
      this.logger.error('Error cleaning expired disk cache', error as Error);
    }
  }

  /**
   * Close connections
   */
  public async close(): Promise<void> {
    if (this.redisClient?.isOpen) {
      await this.redisClient.quit();
      this.logger.info('Redis connection closed');
    }
    // closed
  }
}
