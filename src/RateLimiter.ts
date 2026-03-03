import PQueue from 'p-queue';
import { EventEmitter } from 'events';
import { LogLevel } from './types';
import { Logger } from './utils/Logger';

interface RateLimitRule {
  interval: number; // in milliseconds
  limit: number; // max requests per interval
}

interface ApiKeyQueue {
  queue: PQueue;
  requestCount: Map<string, number>; // interval -> count
  lastReset: Map<string, number>; // interval -> timestamp
}

export class RateLimiter extends EventEmitter {
  private apiKeyQueues: Map<string, ApiKeyQueue> = new Map();
  private logger: Logger;
  private rules: Map<string, RateLimitRule[]> = new Map();
  
  // Default rate limits for different exchanges
  private readonly defaultLimits = {
    binance: [
      { interval: 1000, limit: 10 }, // 10 requests per second
      { interval: 60000, limit: 1200 } // 1200 requests per minute
    ],
    bybit: [
      { interval: 1000, limit: 10 }, // 10 requests per second
      { interval: 60000, limit: 120 } // 120 requests per minute
    ],
    kucoinfutures: [
      { interval: 1000, limit: 30 }, // 30 requests per second
      { interval: 60000, limit: 100 } // 100 requests per minute
    ]
  };

  constructor() {
    super();
    this.logger = Logger.getInstance();
  }

  /**
   * Initialize rate limiter for a specific API key
   */
  public initializeApiKey(
    apiKey: string, 
    exchange: 'binance' | 'bybit' | 'kucoinfutures',
    customRules?: RateLimitRule[]
  ): void {
    if (this.apiKeyQueues.has(apiKey)) {
      this.logger.log(LogLevel.WARN, `Rate limiter already initialized for API key: ${this.maskApiKey(apiKey)}`);
      return;
    }

    // Use custom rules or default exchange limits
    const rules = customRules || this.defaultLimits[exchange];
    this.rules.set(apiKey, rules);

    // Create a priority queue for this API key
    const queue = new PQueue({
      concurrency: 1, // Process one request at a time
      interval: 100, // Check every 100ms
      intervalCap: 1 // Allow 1 request per interval
    });

    const apiKeyQueue: ApiKeyQueue = {
      queue,
      requestCount: new Map(),
      lastReset: new Map()
    };

    // Initialize counters for each rule
    rules.forEach(rule => {
      const key = `${rule.interval}`;
      apiKeyQueue.requestCount.set(key, 0);
      apiKeyQueue.lastReset.set(key, Date.now());
    });

    this.apiKeyQueues.set(apiKey, apiKeyQueue);
    this.logger.log(LogLevel.INFO, `Rate limiter initialized for ${exchange} API key: ${this.maskApiKey(apiKey)}`);
  }

  /**
   * Execute a request with rate limiting
   */
  public async executeRequest<T>(
    apiKey: string,
    requestFn: () => Promise<T>,
    priority: number = 0
  ): Promise<T> {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    
    if (!apiKeyQueue) {
      throw new Error(`Rate limiter not initialized for API key: ${this.maskApiKey(apiKey)}`);
    }

    return apiKeyQueue.queue.add(
      async () => {
        await this.checkRateLimits(apiKey);
        
        try {
          const result = await requestFn();
          this.incrementCounters(apiKey);
          return result;
        } catch (error: any) {
          // Handle rate limit errors
          if (this.isRateLimitError(error)) {
            await this.handleRateLimitError(apiKey, error);
            // Retry the request
            return this.executeRequest(apiKey, requestFn, priority);
          }
          throw error;
        }
      },
      { priority }
    ) as Promise<T>;
  }

  /**
   * Check if we can make a request without exceeding rate limits
   */
  private async checkRateLimits(apiKey: string): Promise<void> {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    const rules = this.rules.get(apiKey);
    
    if (!apiKeyQueue || !rules) {
      throw new Error(`Configuration missing for API key: ${this.maskApiKey(apiKey)}`);
    }

    for (const rule of rules) {
      const key = `${rule.interval}`;
      const now = Date.now();
      const lastReset = apiKeyQueue.lastReset.get(key) || 0;
      const timeSinceReset = now - lastReset;

      // Reset counter if interval has passed
      if (timeSinceReset >= rule.interval) {
        apiKeyQueue.requestCount.set(key, 0);
        apiKeyQueue.lastReset.set(key, now);
      }

      const currentCount = apiKeyQueue.requestCount.get(key) || 0;
      
      // If we're at the limit, wait until the interval resets
      if (currentCount >= rule.limit) {
        const waitTime = rule.interval - timeSinceReset;
        
        this.logger.log(
          LogLevel.DEBUG, 
          `Rate limit reached for ${this.maskApiKey(apiKey)}. Waiting ${waitTime}ms`
        );
        
        await this.delay(waitTime);
        
        // Reset after waiting
        apiKeyQueue.requestCount.set(key, 0);
        apiKeyQueue.lastReset.set(key, Date.now());
      }
    }
  }

  /**
   * Increment request counters after successful request
   */
  private incrementCounters(apiKey: string): void {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    const rules = this.rules.get(apiKey);
    
    if (!apiKeyQueue || !rules) return;

    rules.forEach(rule => {
      const key = `${rule.interval}`;
      const current = apiKeyQueue.requestCount.get(key) || 0;
      apiKeyQueue.requestCount.set(key, current + 1);
    });
  }

  /**
   * Handle rate limit errors from exchange
   */
  private async handleRateLimitError(apiKey: string, error: any): Promise<void> {
    const retryAfter = this.extractRetryAfter(error);
    const waitTime = retryAfter || 60000; // Default to 1 minute

    this.logger.log(
      LogLevel.WARN, 
      `Rate limit error for ${this.maskApiKey(apiKey)}. Waiting ${waitTime}ms before retry`
    );
    
    this.emit('rateLimitHit', { apiKey: this.maskApiKey(apiKey), waitTime });
    
    await this.delay(waitTime);
    
    // Reset all counters after rate limit error
    this.resetCounters(apiKey);
  }

  /**
   * Reset all counters for an API key
   */
  private resetCounters(apiKey: string): void {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    const rules = this.rules.get(apiKey);
    
    if (!apiKeyQueue || !rules) return;

    rules.forEach(rule => {
      const key = `${rule.interval}`;
      apiKeyQueue.requestCount.set(key, 0);
      apiKeyQueue.lastReset.set(key, Date.now());
    });
  }

  /**
   * Check if error is a rate limit error
   */
  private isRateLimitError(error: any): boolean {
    if (!error) return false;
    
    const message = error.message?.toLowerCase() || '';
    const statusCode = error.statusCode || error.status;
    
    return (
      statusCode === 429 ||
      message.includes('rate limit') ||
      message.includes('too many requests') ||
      message.includes('exceeded the request rate')
    );
  }

  /**
   * Extract retry-after time from error
   */
  private extractRetryAfter(error: any): number | null {
    // Check headers
    if (error.headers?.['retry-after']) {
      const retryAfter = parseInt(error.headers['retry-after']);
      return isNaN(retryAfter) ? null : retryAfter * 1000;
    }
    
    // Check error message for wait time
    const match = error.message?.match(/(\d+)\s*(second|minute|ms)/i);
    if (match) {
      const value = parseInt(match[1]);
      const unit = match[2].toLowerCase();
      
      if (unit.includes('minute')) return value * 60000;
      if (unit.includes('second')) return value * 1000;
      return value; // Assume milliseconds
    }
    
    return null;
  }

  /**
   * Get current queue status for an API key
   */
  public getQueueStatus(apiKey: string): {
    pending: number;
    size: number;
    counters: Record<string, number>;
  } | null {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    
    if (!apiKeyQueue) return null;

    const counters: Record<string, number> = {};
    apiKeyQueue.requestCount.forEach((count, interval) => {
      counters[`interval_${interval}ms`] = count;
    });

    return {
      pending: apiKeyQueue.queue.pending,
      size: apiKeyQueue.queue.size,
      counters
    };
  }

  /**
   * Clear queue for an API key
   */
  public clearQueue(apiKey: string): void {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    
    if (apiKeyQueue) {
      apiKeyQueue.queue.clear();
      this.resetCounters(apiKey);
      this.logger.log(LogLevel.INFO, `Queue cleared for API key: ${this.maskApiKey(apiKey)}`);
    }
  }

  /**
   * Remove an API key from rate limiter
   */
  public removeApiKey(apiKey: string): void {
    const apiKeyQueue = this.apiKeyQueues.get(apiKey);
    
    if (apiKeyQueue) {
      apiKeyQueue.queue.clear();
      this.apiKeyQueues.delete(apiKey);
      this.rules.delete(apiKey);
      this.logger.log(LogLevel.INFO, `Rate limiter removed for API key: ${this.maskApiKey(apiKey)}`);
    }
  }

  /**
   * Execute with retry (alias for executeRequest for backward compatibility)
   */
  public async executeWithRetry<T>(
    apiKey: string,
    fn: () => Promise<T>,
    retries: number = 3
  ): Promise<T> {
    return this.executeRequest(apiKey, fn, retries);
  }

  /**
   * Mask API key for logging
   */
  private maskApiKey(apiKey: string): string {
    if (!apiKey || apiKey.length < 8) return '***';
    return `${apiKey.slice(0, 4)}...${apiKey.slice(-4)}`;
  }

  /**
   * Delay helper
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
