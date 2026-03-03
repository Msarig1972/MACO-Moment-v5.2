# 🚀 MACO Moment v5.2 - Multi-Account Production System

## ✅ Complete Multi-Account & Soldier Configuration System

Your MACO Moment v5.2 now includes:
- **Multi-Account Support**: Add unlimited trading accounts
- **Soldier Templates**: Create reusable trading strategies
- **Correct Momentum Scan**: Accurate 24h % change calculation
- **Smart Deployment**: Automatic soldier deployment per account
- **Live UI Management**: Full control from the dashboard

## 📦 Installation & Setup

### Step 1: Install All Dependencies
```bash
# Install backend dependencies
npm install

# Install frontend dependencies
cd webapp
npm install
cd ..
```

### Step 2: Start the Production System
```bash
# Run the complete system with all features
npm run production
```

### Step 3: Start the Frontend
Open a new terminal:
```bash
cd webapp
npm run dev
```

### Step 4: Open the Dashboard
Navigate to: **http://localhost:5173**

## 🎯 Quick Start Guide

### 1️⃣ Add Your First Account

1. Click **"Accounts"** in the navigation
2. Click **"Add Account"**
3. Fill in:
   - **Account ID**: `Binance-Main` (or any name)
   - **Exchange**: Select `Binance`
   - **API Key**: Your Binance API key
   - **API Secret**: Your Binance API secret
   - **Risk Profile**: Select `Default Conservative`
4. Click **"Save Account"**

### 2️⃣ Create a Soldier Template

1. Click **"Templates"** in the navigation
2. Click **"Create Template"**
3. Configure:
   - **Name**: `Conservative Scalper`
   - **Initial Capital**: $10
   - **Goal Target**: $100
   - **Reinvest %**: 50% (slide to adjust)
   - **Leverage**: 3x (slide to adjust)
   - **Market Type**: Futures
   - **Direction**: Both
   - **Stop Loss**: 2%
   - **Take Profit**: 5%
4. Click **"Save Template"**

### 3️⃣ Deploy Your First Soldier

**Automatic Deployment:**
- System automatically deploys soldiers every hour
- Scans for Top 5 gainers
- Deploys up to 3 soldiers per account

**Manual Deployment:**
1. Click **"Soldier Ops"**
2. Click **"Deploy New Soldier"**
3. Select Account & Template
4. Click **"Deploy"**

## 📊 Understanding the System

### How It Works

1. **Every Hour:**
   - Scans all USDT pairs on Binance
   - Calculates CORRECT 24h % change: `(Current / Open24h - 1) * 100`
   - Finds Top 5 gainers by percentage
   - Logs: `[info] Top 5 gainers: [SOL/USDT (+24%), BTC/USDT (+18%), ...]`

2. **Soldier Deployment:**
   - For each active account
   - Uses account's risk profile to select template
   - Deploys soldiers for top gainers
   - Maximum 3 soldiers per account

3. **Live Trading:**
   - Monitors MA crossovers (EMA 20/50)
   - Enters positions on bullish crossover
   - Exits on bearish crossover
   - Updates P&L in real-time

## 🎮 UI Features

### Accounts Page
- **Add Account**: Configure new trading accounts
- **Edit Account**: Update API credentials
- **Delete Account**: Remove accounts (stops all soldiers)
- **View Details**: See API key (masked) and settings

### Templates Page
- **Create Template**: Design trading strategies
- **Edit Template**: Modify existing templates
- **Duplicate Template**: Copy and modify
- **Delete Template**: Remove unused templates

### Dashboard
- **Per-Account Metrics**: Total equity, ROI, win rate
- **Aggregate View**: Combined performance
- **Live Updates**: Real-time via WebSocket

### Soldier Ops
- **Active Soldiers**: Currently trading positions
- **Idle Soldiers**: Waiting for signals
- **Manual Controls**: Pause/Resume/Stop soldiers
- **P&L Display**: Live profit/loss tracking

## 🔧 Configuration Files

### Account Configuration (`config/accountConfig.json.json`)
```json
[
  {
    "id": "Binance-Primary",
    "exchange": "binance",
    "apiKey": "your-api-key",
    "apiSecret": "your-api-secret",
    "subAccount": "",
    "riskProfile": "default",
    "active": true
  }
]
```

### Soldier Templates (`config/soldierTemplates.json`)
```json
[
  {
    "id": "template-default",
    "name": "Default Conservative",
    "initialCapitalU": 10,
    "goalTarget": 100,
    "reinvestPercent": 50,
    "leverage": 3,
    "marketType": "futures",
    "direction": "both",
    "riskProfile": "conservative",
    "stopLoss": 2,
    "takeProfit": 5
  }
]
```

### Strategy Configuration (`config/strategyConfig.json.json`)
```json
{
  "topNScan": 5,  // Top 5 gainers
  "timeframes": ["3m", "5m", "15m"],
  "leverage": 6
}
```

## 📈 Momentum Scan Details

### Correct 24h % Calculation
```javascript
// CORRECT implementation in server.ts
const current = ticker.last || ticker.close;
const open24h = ticker.open;
const changePercent24h = ((current / open24h) - 1) * 100;
```

### Example Output
```
[info] Scanning for top 5 gainers...
[info] Top 5 gainers: [SOL/USDT (+24.35%), PEPE/USDT (+18.72%), DOGE/USDT (+15.21%), BTC/USDT (+12.45%), ETH/USDT (+9.83%)]
[info] Deployed soldier sol_Binance-Primary_1234567890_0 for SOL/USDT (Binance-Primary)
```

## 🚨 Important Features

### Multi-Account Benefits
- **Isolated Risk**: Each account has separate capital
- **Custom Templates**: Different strategies per account
- **Parallel Trading**: Multiple accounts trade simultaneously
- **Account-Level Metrics**: Track performance separately

### Smart Cache Management
- **10GB Limit**: Automatic size management
- **Top N Priority**: Keeps data for top gainers
- **Active Trade Priority**: Preserves data for open positions
- **Daily Cleanup**: Runs at 3 AM automatically

### Risk Management
- **Per-Account Limits**: Max 3 soldiers per account
- **Template-Based**: Consistent risk parameters
- **Stop Loss/Take Profit**: Configurable per template
- **Leverage Control**: Set in template (1x-50x)

## 📊 API Endpoints

### Account Management
- `GET /api/accounts` - List all accounts
- `POST /api/accounts` - Add new account
- `DELETE /api/accounts/:id` - Remove account

### Template Management
- `GET /api/soldier-templates` - List templates
- `POST /api/soldier-templates` - Save template
- `DELETE /api/soldier-templates/:id` - Delete template

### Soldier Operations
- `POST /api/soldiers/deploy` - Deploy new soldier
- `GET /api/soldiers` - Get all soldiers
- `GET /api/top-gainers` - View current top gainers

## 🔍 Monitoring & Logs

### Key Log Messages
```
✅ Multi-Account Production Server running on port 9000
📈 Accounts: 2 configured
🎯 Templates: 3 available
[info] Top 5 gainers: [SOL/USDT (+24%), ...]
Deployed 3 soldiers for account Binance-Primary
```

### Health Check
```bash
curl http://localhost:9000/health
```

### View Top Gainers
```bash
curl http://localhost:9000/api/top-gainers
```

## ⚡ Performance Tips

1. **Start Small**: Begin with 1 account and conservative template
2. **Monitor First Hour**: Watch the first optimization cycle
3. **Check Logs**: Verify top gainers calculation is correct
4. **Gradual Scaling**: Add accounts after testing
5. **Template Testing**: Test templates in paper mode first

## 🛑 Troubleshooting

### No Soldiers Deploying
- Check account is marked as `active: true`
- Verify API credentials are correct
- Ensure templates exist
- Wait for hourly optimization

### Wrong Gainers Selected
- Check logs show correct percentages
- Verify calculation: `(current/open24h - 1) * 100`
- Ensure minimum volume filter ($1M)

### UI Not Updating
- Check WebSocket connection
- Verify backend is running on port 9000
- Check browser console for errors

## 🎉 Success Checklist

✅ **Accounts Page** shows your trading accounts  
✅ **Templates Page** has at least one template  
✅ **Logs show**: `[info] Top 5 gainers: [...]` with percentages  
✅ **Soldiers deploy** automatically after optimization  
✅ **Dashboard shows** live P&L updates  
✅ **Soldier Ops** displays active positions  

## 💡 Pro Configuration

### Aggressive Template Example
```json
{
  "name": "Aggressive Momentum",
  "initialCapitalU": 50,
  "goalTarget": 1000,
  "reinvestPercent": 100,
  "leverage": 20,
  "marketType": "futures",
  "direction": "long",
  "stopLoss": 5,
  "takeProfit": 20
}
```

### Conservative Template Example
```json
{
  "name": "Safe Scalper",
  "initialCapitalU": 5,
  "goalTarget": 25,
  "reinvestPercent": 30,
  "leverage": 2,
  "marketType": "spot",
  "direction": "long",
  "stopLoss": 1,
  "takeProfit": 2
}
```

## 🚀 Ready to Trade!

Your system is now:
- **Multi-Account Ready**: Add unlimited accounts
- **Template-Based**: Consistent strategy execution
- **Correctly Calculating**: Accurate 24h % changes
- **Fully Autonomous**: Hourly optimization and deployment
- **UI-Managed**: Complete control from dashboard

**Start Command:**
```bash
# Terminal 1
npm run production

# Terminal 2
cd webapp && npm run dev
```

**Then visit:** http://localhost:5173

---

**Happy Trading with MACO Moment v5.2!** 🎯📈🚀
