/**
 * Example API Client for MACO Moment v5.2
 * Demonstrates how to interact with the exchange abstraction layer
 */

const axios = require('axios');
const io = require('socket.io-client');

// Server configuration - MUST USE PORT 9000
const SERVER_URL = 'http://localhost:9000';
const WS_URL = 'ws://localhost:9000';

class MACOClient {
  constructor() {
    this.api = axios.create({
      baseURL: SERVER_URL,
      timeout: 30000
    });
    
    this.socket = null;
  }

  /**
   * Check server health
   */
  async checkHealth() {
    try {
      const response = await this.api.get('/health');
      console.log('Server Health:', response.data);
      return response.data;
    } catch (error) {
      console.error('Health check failed:', error.message);
      throw error;
    }
  }

  /**
   * Get exchange status
   */
  async getExchanges() {
    try {
      const response = await this.api.get('/api/exchanges');
      console.log('Exchanges:', response.data);
      return response.data;
    } catch (error) {
      console.error('Failed to get exchanges:', error.message);
      throw error;
    }
  }

  /**
   * Fetch OHLCV data
   */
  async fetchOHLCV(exchange, symbol, timeframe, since, limit = 500) {
    try {
      const response = await this.api.post('/api/ohlcv', {
        exchange,
        symbol,
        timeframe,
        since,
        limit
      });
      
      console.log(`Fetched ${response.data.candles.length} candles for ${symbol}`);
      return response.data.candles;
    } catch (error) {
      console.error('Failed to fetch OHLCV:', error.message);
      throw error;
    }
  }

  /**
   * Fetch 24h tickers
   */
  async fetch24hTickers(exchange) {
    try {
      const response = await this.api.get(`/api/tickers/${exchange}`);
      const tickers = response.data.tickers;
      
      // Find top gainers
      const sorted = Object.entries(tickers)
        .map(([symbol, data]) => ({
          symbol,
          changePercent: data.percentage
        }))
        .filter(t => t.changePercent)
        .sort((a, b) => b.changePercent - a.changePercent);
      
      console.log('Top 5 Gainers:');
      sorted.slice(0, 5).forEach((t, i) => {
        console.log(`${i + 1}. ${t.symbol}: +${t.changePercent.toFixed(2)}%`);
      });
      
      return tickers;
    } catch (error) {
      console.error('Failed to fetch tickers:', error.message);
      throw error;
    }
  }

  /**
   * Get cache statistics
   */
  async getCacheStats() {
    try {
      const response = await this.api.get('/api/cache/stats');
      console.log('Cache Stats:', response.data);
      return response.data;
    } catch (error) {
      console.error('Failed to get cache stats:', error.message);
      throw error;
    }
  }

  /**
   * Place OCO order
   */
  async placeOCOOrder(params) {
    try {
      const response = await this.api.post('/api/order/oco', params);
      console.log('OCO Order placed:', response.data);
      return response.data;
    } catch (error) {
      console.error('Failed to place OCO order:', error.message);
      throw error;
    }
  }

  /**
   * Connect to WebSocket for real-time data
   */
  connectWebSocket() {
    this.socket = io(WS_URL);
    
    this.socket.on('connect', () => {
      console.log('WebSocket connected');
    });
    
    this.socket.on('disconnect', () => {
      console.log('WebSocket disconnected');
    });
    
    this.socket.on('market-update', (data) => {
      console.log('Market Update:', data);
    });
    
    return this.socket;
  }

  /**
   * Subscribe to exchange channel
   */
  subscribe(exchange, channel) {
    if (!this.socket) {
      throw new Error('WebSocket not connected');
    }
    
    this.socket.emit('subscribe', { exchange, channel });
    console.log(`Subscribed to ${exchange}:${channel}`);
  }

  /**
   * Disconnect WebSocket
   */
  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  }
}

// Example usage
async function main() {
  const client = new MACOClient();
  
  try {
    console.log('\n=== MACO Moment v5.2 API Client Example ===\n');
    
    // 1. Check server health
    console.log('1. Checking server health...');
    await client.checkHealth();
    
    // 2. Get exchange status
    console.log('\n2. Getting exchange status...');
    await client.getExchanges();
    
    // 3. Fetch OHLCV data (example with BTC/USDT)
    console.log('\n3. Fetching BTC/USDT 5m candles...');
    const since = Date.now() - (24 * 60 * 60 * 1000); // 24 hours ago
    const candles = await client.fetchOHLCV('binance', 'BTC/USDT', '5m', since, 100);
    
    // 4. Get 24h tickers and top gainers
    console.log('\n4. Fetching 24h tickers...');
    await client.fetch24hTickers('binance');
    
    // 5. Check cache statistics
    console.log('\n5. Getting cache statistics...');
    await client.getCacheStats();
    
    // 6. Connect to WebSocket for real-time updates
    console.log('\n6. Connecting to WebSocket...');
    client.connectWebSocket();
    client.subscribe('binance', 'realtime');
    
    // Keep connection alive for 10 seconds to see updates
    console.log('\nListening for real-time updates for 10 seconds...');
    setTimeout(() => {
      client.disconnect();
      console.log('\nExample completed successfully!');
      process.exit(0);
    }, 10000);
    
  } catch (error) {
    console.error('\nError in example:', error.message);
    client.disconnect();
    process.exit(1);
  }
}

// Run the example
if (require.main === module) {
  main();
}

module.exports = MACOClient;
