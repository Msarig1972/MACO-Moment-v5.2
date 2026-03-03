# MACO Moment v5.2 - Exchange Abstraction Layer

## 🚀 Overview

MACO Moment v5.2 is a high-performance, ban-resistant cryptocurrency exchange abstraction layer designed for high-frequency trading. It provides:

- **WebSocket-first architecture** with automatic REST fallback
- **Per-API-key rate limiting** to prevent cross-account bans
- **Persistent candle caching** with Redis/disk storage (24-hour TTL)
- **Multi-exchange support** (Binance, Bybit, KuCoin)
- **OCO order support** with native and manual fallback
- **Real-time data streaming** via Socket.IO

## ⚠️ Critical Configuration

**THIS SERVER RUNS ON PORT 9000** (not 3000, as port 3000 is occupied on this VPS)

## 🛠️ Installation

1. **Clone the repository**:
```bash
cd "c:/Users/Administrator/Desktop/MACO Moment v5.2"
```

2. **Install dependencies**:
```bash
npm install
```

3. **Configure environment variables**:
```bash
# Copy the example env file
cp .env.example .env

# Edit .env with your API keys
```

4. **Build the TypeScript project**:
```bash
npm run build
```

## 🔑 Configuration

### Environment Variables (.env)

```env
# Exchange API Keys
BINANCE_API_KEY=your_binance_api_key
BINANCE_API_SECRET=your_binance_api_secret

BYBIT_API_KEY=your_bybit_api_key
BYBIT_API_SECRET=your_bybit_api_secret

KUCOIN_API_KEY=your_kucoin_api_key
KUCOIN_API_SECRET=your_kucoin_api_secret
KUCOIN_PASSWORD=your_kucoin_password

# Server Configuration (DO NOT CHANGE PORT)
PORT=9000
NODE_ENV=production

# Cache Configuration
CACHE_TYPE=disk        # 'redis' or 'disk'
REDIS_URL=redis://localhost:6379
DISK_CACHE_PATH=./cache/candles
CACHE_TTL_HOURS=24

# Logging
LOG_LEVEL=info

# Test Mode
USE_TESTNET=false
```

## 🚀 Running the Server

### Development Mode
```bash
npm run dev
```

### Production Mode
```bash
npm start
```

The server will start on **http://localhost:9000**

## 📡 API Endpoints

### Health Check
```
GET http://localhost:9000/health
```

### Exchange Status
```
GET http://localhost:9000/api/exchanges
```

### Fetch OHLCV Data
```
POST http://localhost:9000/api/ohlcv
Body: {
  "exchange": "binance",
  "symbol": "BTC/USDT",
  "timeframe": "5m",
  "since": 1700000000000,
  "limit": 500
}
```

### Fetch 24h Tickers
```
GET http://localhost:9000/api/tickers/:exchange
```

### Cache Statistics
```
GET http://localhost:9000/api/cache/stats
```

### Place OCO Order
```
POST http://localhost:9000/api/order/oco
Body: {
  "exchange": "binance",
  "symbol": "BTC/USDT",
  "side": "buy",
  "amount": 0.001,
  "price": 35000,
  "stopLoss": 34000,
  "takeProfit": 36000
}
```

## 🔌 WebSocket Connection

Connect to real-time market data:

```javascript
const io = require('socket.io-client');
const socket = io('ws://localhost:9000');

// Subscribe to exchange channel
socket.emit('subscribe', {
  exchange: 'binance',
  channel: 'realtime'
});

// Listen for market updates
socket.on('market-update', (data) => {
  console.log('Market update:', data);
});
```

## 🏗️ Architecture

### Core Components

1. **ExchangeManager.ts**
   - Manages WebSocket and REST connections
   - Handles automatic failover
   - Processes real-time market data

2. **RateLimiter.ts**
   - Per-API-key request queuing
   - Automatic rate limit detection
   - Exponential backoff on errors

3. **CandleCache.ts**
   - Redis primary storage (if available)
   - Disk fallback with JSON files
   - 24-hour TTL with automatic cleanup

## 🛡️ Ban Prevention Features

- **Per-API-key rate limiting**: Each API key has its own request queue
- **Smart caching**: Reduces API calls by >90%
- **WebSocket priority**: Uses real-time streams instead of polling
- **Automatic throttling**: Detects 429 errors and backs off
- **Request deduplication**: Merges identical requests

## 📊 Monitoring

### Logs
- Error logs: `logs/error.log`
- Combined logs: `logs/combined.log`
- Console output with timestamps and colors

### Rate Limiter Status
Check the queue status for any API key:
```
GET http://localhost:9000/api/exchanges
```

## 🔧 Troubleshooting

### TypeScript Errors
The TypeScript errors shown during development are resolved after running:
```bash
npm install
```

### Port Already in Use
If port 9000 is occupied:
1. Check what's using it: `netstat -ano | findstr :9000`
2. Kill the process or change PORT in .env

### Cache Not Working
1. Check Redis connection (if using Redis)
2. Ensure disk cache directory has write permissions
3. Check logs for cache initialization errors

### WebSocket Disconnections
- The system automatically reconnects with exponential backoff
- Max 5 reconnection attempts before requiring manual intervention
- Check logs for specific WebSocket errors

## 🚨 Important Notes

1. **NEVER expose your API keys** in code or logs
2. **The server MUST run on port 9000** on this VPS
3. **Use testnet mode** for development (`USE_TESTNET=true`)
4. **Monitor rate limits** regularly to avoid bans
5. **Cache is persistent** and survives server restarts

## 📝 Next Steps

This foundation module is ready for the next phases:
- Phase 2: Backtesting Engine & Optimization
- Phase 3: Live Trading Execution (Soldiers)
- Phase 4: React UI Dashboard

## 🤝 Support

For issues or questions about this module, check:
- Error logs in `logs/` directory
- Health endpoint: http://localhost:9000/health
- Rate limiter status in exchange endpoints

---

**Remember: This system prioritizes ban-resistance over speed. All operations are designed to protect your API access.**
