# MACO Moment v5.2 - Complete Startup Guide

## ✅ System Configuration Complete

Your Binance API credentials have been configured in `config/accountConfig.json.json`:
- API Key: 06eBCwpFZjqL4CJ5sZbpknb6RRzEqCrkoU8I9XXzt96DYJotOCG0MVM5TYUyHjtl
- API Secret: [configured]

## 🚀 Quick Start (Recommended)

### Step 1: Complete System Check & Warmup
```bash
npm run start:complete
```
This will:
- ✓ Load your Binance credentials from config files
- ✓ Connect to Binance Spot API
- ✓ Fetch Top 10 USDT pairs by volume
- ✓ Download 1000 candles for each pair (3m, 5m, 15m)
- ✓ Run initial optimization
- ✓ Show system status

Wait for "✅ STARTUP COMPLETE - System is ready!" message.

### Step 2: Start Backend Server
```bash
npm run dev
```
The backend will:
- Start on port 9000
- Load cached candles
- Initialize exchange connections
- Begin optimization cycles
- Deploy soldiers automatically

### Step 3: Start Frontend UI
Open a new terminal:
```bash
cd webapp
npm run dev
```
Then open: http://localhost:5173

## 📊 What You'll See

### In the Terminal (Backend):
```
🚀 MACO Moment v5.2 server running on port 9000
📊 Health check: http://localhost:9000/health
🔌 WebSocket: ws://localhost:9000
Loaded Binance config from accountConfig.json.json
```

### In the Browser (Frontend):
- **Dashboard**: Shows total equity, ROI, win rate
- **Soldiers Grid**: Displays active trading soldiers
- **Loading State**: "Waiting for first optimization..." (first 1-2 minutes)
- **Live Data**: Updates in real-time via WebSocket

## 🔧 Troubleshooting

### If warmup fails:
```bash
# Run warmup separately
npm run warmup
```

### If backend crashes:
```bash
# Check logs
cat logs/error.log

# Restart with verbose logging
LOG_LEVEL=debug npm run dev
```

### If UI shows no data:
1. Check backend is running (port 9000)
2. Check browser console for errors (F12)
3. Wait 2-3 minutes for first optimization to complete

## 📝 Configuration

### Strategy Settings (`config/strategyConfig.json.json`):
- `topNScan`: 5 (Top 5 gainers for trading)
- `soldiers.count`: 3 (Number of concurrent positions)
- `timeframes`: ["3m", "5m", "15m"]
- `leverage`: 6x

### Risk Controls:
- Initial capital per soldier: $10 USDT
- Goal target: $100 USDT
- Max drawdown: 20%

## 🔄 Daily Operation

1. **Morning Startup**:
   ```bash
   npm run start:complete  # Warm cache
   npm run dev            # Start backend
   ```

2. **Monitor Performance**:
   - Check dashboard at http://localhost:5173
   - Watch for soldier deployments
   - Monitor win rate and drawdown

3. **Evening Shutdown**:
   - Press Ctrl+C in backend terminal
   - System saves state automatically

## ⚠️ Important Notes

- **API Rate Limits**: System respects Binance rate limits automatically
- **Cache TTL**: Candles cached for 24 hours
- **Optimization**: Runs every hour automatically
- **Paper Trading**: Currently in LIVE mode (real money)

## 📞 Support Commands

```bash
# Check system status
curl http://localhost:9000/health

# View cache stats
curl http://localhost:9000/api/cache/stats

# Check exchanges
curl http://localhost:9000/api/exchanges

# View accounts
curl http://localhost:9000/api/accounts
```

## ✅ Ready to Trade!

Your system is fully configured and ready. Run `npm run start:complete` to verify everything works, then start the backend and frontend as described above.

Good luck with your trading! 🚀
