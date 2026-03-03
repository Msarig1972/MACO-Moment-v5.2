# 🎖️ Soldier Deployment Guide - MACO Moment v5.2

## ✅ **New User-Controlled Deployment System**

MACO Moment v5.2 now implements **explicit user-controlled Soldier deployment**. Soldiers are NEVER auto-created or auto-traded until you explicitly deploy and start them.

## 🔒 **Core Principle**

**Soldiers must be explicitly:**
1. **Deployed** - Creates soldiers for an account (status: `ready`)
2. **Started** - Begins trading for individual soldiers (status: `idle` → `active`)
3. **Controlled** - Pause, resume, or stop at any time

## 📋 **Complete Workflow**

### Step 1: Run Optimization First
Before deploying soldiers, ensure the system has identified top gainers:
1. Navigate to **Soldier Ops** page
2. Click **"Re-Optimize Now"** in the Strategy Configuration Panel
3. Wait for optimization to complete (3-5 minutes)
4. Top gainers will be ready for soldier assignment

### Step 2: Configure Strategy
1. In the **Strategy Configuration Panel**:
   - Select **"Configure For Account"** → Choose your account
   - Set **Top N Scan** (e.g., 5-10 coins)
   - Choose **Timeframes** (3m, 5m, 15m)
   - Set **Market Type** (Spot/Futures)
   - Configure **Leverage** (1x-50x for Futures)
   - Set **Risk Controls** (SL/TP multipliers)
   - **New TP Options**: 2x, 3x, 4x, **5x**, **8x** of SL distance

### Step 3: Configure Soldier Capital
1. Choose **Allocation Mode**:
   - **Uniform**: Same capital for all soldiers
   - **Custom Templates**: Individual settings per soldier

2. For **Uniform Allocation**:
   - **Number of Soldiers**: 1-20 (use Add/Remove buttons)
   - **Initial Capital**: Min $5U per soldier
   - **Goal Target**: Profit target (e.g., $100)
   - **Reinvest %**: 0%, 25%, 50%, 75%, 100%

### Step 4: Deploy Soldiers
1. **Deploy Button appears** when an account is selected
2. Review deployment summary:
   ```
   Deploy 5 soldiers with $10U each for Binance-Main
   ```
3. Click **"Deploy Soldiers"**
4. Wait for confirmation: "✓ Deployed 5 soldiers successfully!"
5. Soldiers appear with **"READY"** status (blue badge)

### Step 5: Start Trading
**Option A - Start Individual Soldiers:**
1. Each soldier card shows **"Start Trading"** button
2. Click to begin trading for that soldier
3. Status changes: `READY` → `IDLE` (waiting for signal) → `ACTIVE` (in trade)

**Option B - Start All Ready Soldiers:**
1. Use global **"Start All Ready Soldiers"** button (coming soon)
2. All soldiers in `READY` status begin trading simultaneously

## 📊 **Soldier States**

| Status | Color | Description | Available Actions |
|--------|-------|-------------|-------------------|
| **READY** | 🔵 Blue | Deployed but not trading | Start Trading |
| **IDLE** | ⚪ Gray | Trading enabled, waiting for signal | Pause, Stop |
| **ACTIVE** | 🟢 Green | Currently in a position | Pause, Stop |
| **PAUSED** | 🟡 Yellow | Temporarily suspended | Resume, Stop |
| **STOPPED** | 🔴 Red | Permanently halted | None (redeploy needed) |

## 💰 **Capital Isolation**

Each soldier operates with **strict capital isolation**:
- **Allocated Capital**: Only uses assigned $U amount
- **Position Size**: Capital × Leverage
- **No Cross-Funding**: Soldiers never share capital
- **Account Equity**: Protected from individual soldier losses
- **Risk per Soldier**: Limited to initial capital

### Example:
```
Account Balance: $1,000
Deployed: 5 soldiers × $10 each = $50 allocated
Available: $950 remains untouched
Max Risk: $50 total (if all soldiers lose 100%)
```

## 🔄 **Dynamic Soldier Management**

### Adding More Soldiers
1. In Strategy Config Panel → Soldier Capital
2. Click **"Add Soldier"** button
3. Increases count immediately
4. Click **"Deploy Soldiers"** again
5. New soldiers added to existing squad

### Removing Soldiers
1. Use **"Remove Soldier"** button (min 1)
2. Reduces count for next deployment
3. Existing soldiers continue trading
4. Stop individual soldiers manually if needed

## 🛡️ **Safety Features**

- **No Auto-Trading**: Soldiers never start without explicit user action
- **Min Capital Check**: Enforces $5 minimum per soldier
- **State Persistence**: Soldiers survive restarts (saved to disk)
- **Graceful Recovery**: Active soldiers reset to "Ready" on restart
- **Clear Visual States**: Color-coded badges show exact status

## 📁 **Configuration Files**

Soldier deployments are saved per account:
```
config/
  ├── strategyConfig.json           # Global strategy settings
  ├── Binance-Main_strategyConfig.json  # Account-specific settings
  ├── Binance-Main_soldiers.json    # Deployed soldiers for account
  └── accountConfig.json             # Account credentials
```

## 🎯 **Best Practices**

### For Testing
1. Start with **1-2 soldiers**
2. Use **Paper Mode** initially
3. Set **low capital** ($5-10)
4. Monitor first trades closely
5. Scale up gradually

### For Production
1. Deploy **5-10 soldiers** for diversification
2. Use **$10-50** per soldier based on account size
3. Set **conservative leverage** (3x-6x)
4. Enable **all risk controls**
5. Monitor daily performance

### Risk Management
- **Never deploy all capital** at once
- Keep **50%+ in reserve** for opportunities
- Use **wider SL** (1.5x-2x ATR) in volatile markets
- Consider **5x or 8x TP** for trending markets
- **Stop soldiers** during major news events

## 📈 **Performance Tracking**

Each soldier card displays:
- **Entry Time**: How long in position
- **P&L**: Real-time profit/loss
- **Capital**: Current allocated amount
- **Goal Progress**: $X / $100 target
- **Champion**: Active strategy being used

## 🚫 **Common Mistakes to Avoid**

1. **Deploying without optimization** - No top gainers assigned
2. **Over-allocating capital** - Use max 10% per soldier
3. **High leverage on first deploy** - Start conservative
4. **Not monitoring initial trades** - Watch first 24h closely
5. **Deploying during high volatility** - Wait for stable conditions

## ⚙️ **Troubleshooting**

### Soldiers Not Trading After Start
- Check optimization ran recently
- Verify account has API permissions
- Ensure market is open (crypto 24/7)
- Check for valid entry signals

### Deploy Button Missing
- Select a specific account (not "All Accounts")
- Ensure account is active and configured
- Check Strategy Config Panel is expanded

### Soldiers Show "Ready" After Restart
- This is intentional for safety
- Manually start soldiers again
- Prevents unexpected trades on restart

## 🔧 **API Endpoints**

For advanced users or automation:

```javascript
// Deploy soldiers
POST /api/soldiers/deploy
{
  accountId: "Binance-Main",
  count: 5,
  capitalU: 10,
  goalU: 100,
  leverage: 6
}

// Start individual soldier
POST /api/soldiers/:id/start

// Stop individual soldier  
POST /api/soldiers/:id/stop

// Start all ready soldiers
POST /api/soldiers/start-all
{
  accountId: "Binance-Main" // optional
}

// Pause/Resume all
POST /api/soldiers/pause-all
```

## ✅ **Quick Start Checklist**

- [ ] Account configured with valid API keys
- [ ] Strategy settings configured
- [ ] Optimization run (top gainers identified)
- [ ] Capital allocation decided
- [ ] Risk parameters set
- [ ] Deploy soldiers clicked
- [ ] Soldiers show "READY" status
- [ ] Start Trading clicked
- [ ] Monitor first positions
- [ ] Adjust based on performance

## 🎮 **You're In Control!**

With the new deployment system, you have **complete control** over:
- **When** soldiers are created
- **How many** soldiers to deploy
- **How much** capital each gets
- **When** they start trading
- **Which** soldiers are active

No surprises. No auto-trading. Full transparency.

---

**Ready to Deploy Your Trading Army!** 🎖️🚀📈
