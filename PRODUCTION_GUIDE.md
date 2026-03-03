# 🚀 MACO Moment v5.2 - Production System Guide

## ✅ System Fully Configured for Autonomous Trading

Your MACO Moment v5.2 system is now fully production-ready with:
- **Hourly Optimization**: Automatically runs every hour
- **Real-time WebSocket**: Live price updates via Binance streams
- **Soldier Deployment**: Automatic deployment with champion combos
- **Smart Cache Cleanup**: Daily cleanup of unused cache files
- **UI Integration**: Real-time updates to React dashboard

## 📦 Install Dependencies First

Before running, install all dependencies:

```bash
# Backend dependencies
npm install

# Frontend dependencies
cd webapp
npm install
cd ..
```

## 🎯 Quick Start - Production Mode

### Terminal 1: Start Production Server
```bash
npm run production
```

This single command will:
1. ✅ Verify your configuration
2. ✅ Warm up the candle cache
3. ✅ Start the production server with:
   - Hourly optimization
   - WebSocket connections
   - Live trading
   - Cache management

### Terminal 2: Start Frontend (New Terminal)
```bash
cd webapp
npm run dev
```

Then open: **http://localhost:5173**

## 📊 What Happens on Startup

### First 5 Seconds
- Server initializes all components
- Loads your Binance API credentials
- Connects to Binance API
- Initializes cache system

### After 5 Seconds
- **Initial Optimization Runs**
  - Scans for Top 5 gainers
  - Runs backtest on each
  - Deploys up to 3 soldiers
  - Updates UI with initial state

### Every Hour
- **Automatic Re-optimization**
  - Finds new top gainers
  - Updates soldier strategies
  - Redeploys if needed

### Every Minute
- **Live Price Updates**
  - Fetches latest prices
  - Updates soldier P&L
  - Broadcasts to UI

### Every 24 Hours (3 AM)
- **Smart Cache Cleanup**
  - Removes old cache files
  - Keeps active trading pairs
  - Maintains 10GB limit

## 🎮 UI Features

### Dashboard View
- **Metrics Bar**: Total equity, ROI, win rate, drawdown
- **Soldiers Grid**: Active positions with live P&L
- **Real-time Updates**: WebSocket connection for instant updates

### Soldier Operations View
- **Active Soldiers**: Currently trading positions
- **Idle Soldiers**: Waiting for signals
- **Paused Soldiers**: Manually paused positions

## 🔧 Configuration

### Current Settings (strategyConfig.json.json)
```json
{
  "topNScan": 5,           // Top 5 gainers
  "soldiers": {
    "count": 3,             // Max 3 concurrent positions
    "initialCapitalU": 10,  // $10 per soldier
    "goalTarget": 100,      // Target $100 profit
    "reinvestPercent": 100  // Reinvest all profits
  },
  "timeframes": ["3m", "5m", "15m"],
  "leverage": 6
}
```

### API Credentials (accountConfig.json.json)
Your Binance API credentials are already configured and will be loaded automatically.

## 📡 API Endpoints

The production server exposes these endpoints:

- **GET** `/health` - System health check
- **GET** `/api/soldiers` - Current soldiers state
- **GET** `/api/metrics` - Trading metrics
- **POST** `/api/optimize` - Force optimization run
- **GET** `/api/cache/stats` - Cache statistics

## 🔍 Monitoring

### Check System Status
```bash
curl http://localhost:9000/health
```

### View Active Soldiers
```bash
curl http://localhost:9000/api/soldiers
```

### Force Optimization
```bash
curl -X POST http://localhost:9000/api/optimize
```

## 📝 Logs

The system logs important events:
- **Optimization Results**: When new champions are found
- **Soldier Deployments**: When positions are opened
- **Trade Executions**: Entry and exit prices
- **Cache Operations**: Cleanup and storage stats
- **WebSocket Events**: Connection status

Watch logs in the terminal running the production server.

## ⚠️ Important Notes

### Rate Limits
- System respects Binance rate limits automatically
- Throttles requests to prevent bans

### Risk Management
- Each soldier limited to $10 initial capital
- Maximum 3 concurrent positions
- Leverage set to 6x

### Cache Management
- Automatically maintains under 10GB
- Keeps only active trading pairs
- Daily cleanup at 3 AM

## 🚨 Troubleshooting

### If UI shows "No active soldiers"
- Wait 1-2 minutes for first optimization
- Check backend logs for errors
- Verify Binance API credentials

### If optimization fails
- Check internet connection
- Verify Binance API is accessible
- Look for rate limit errors in logs

### If WebSocket disconnects
- Will auto-reconnect (5 attempts)
- Check firewall settings
- Verify port 9000 is accessible

## 🎉 Success Indicators

You'll know the system is working when:
1. ✅ Backend shows: "MACO Moment Production Server running on port 9000"
2. ✅ Logs show: "Running initial optimization..."
3. ✅ Logs show: "Deployed X new soldiers"
4. ✅ UI shows soldiers with live P&L updates
5. ✅ Metrics update every minute

## 💡 Pro Tips

1. **Monitor First Hour**: Watch the first optimization cycle
2. **Check Soldiers**: Verify they're entering/exiting trades
3. **Track Metrics**: Monitor win rate and drawdown
4. **Review Logs**: Check for any warnings or errors

## 🛑 Stopping the System

To gracefully shutdown:
1. Press `Ctrl+C` in the backend terminal
2. Press `Ctrl+C` in the frontend terminal
3. System saves state automatically

## 🔄 Restarting

To restart after shutdown:
```bash
# Backend
npm run production

# Frontend (new terminal)
cd webapp && npm run dev
```

---

**Your system is ready for autonomous trading!** 🚀

The production server will:
- Run optimizations every hour
- Deploy soldiers automatically
- Update prices in real-time
- Clean cache daily
- Show everything in the UI

Just run `npm run production` and watch it trade!
