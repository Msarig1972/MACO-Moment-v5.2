/**
 * Types for the Momentum Scanner
 */

export interface MarketTicker {
  symbol: string;
  baseVolume24h: number;  // Volume in base currency
  quoteVolume24h: number; // Volume in quote currency (USDT)
  last: number;           // Last price
  timestamp: number;
}

export interface GainerData {
  symbol: string;
  exchange: string;
  volume24h: number;      // 24h volume in USDT
  priceNow: number;       // Current price
  price24hAgo: number;    // Price 24h ago
  gain24h: number;        // 24h % gain (decimal, e.g., 0.15 = 15%)
  timestamp: number;
}

export interface ScannerResult {
  topGainers: GainerData[];
  totalScanned: number;
  timestamp: number;
  executionTimeMs: number;
}

export interface ScannerOptions {
  topN: number;           // Number of top gainers to return
  minVolume24h: number;   // Minimum 24h volume in USDT
  excludeStablecoins: boolean;
  exchanges: string[];    // Exchanges to scan
  cacheResults: boolean;  // Cache scanner results
  cacheTtlMinutes?: number;
}
