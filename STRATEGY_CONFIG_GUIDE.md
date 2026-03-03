# 🎮 Strategy Configuration Panel Guide - MACO Moment v5.2

## ✅ Complete Strategy Control Panel

Your MACO Moment v5.2 now includes a **comprehensive Strategy Configuration Panel** at the top of the Soldier Ops page that provides complete control over:
- **Strategy parameters** (Top N coins, timeframes, backtest periods)
- **Market settings** (Spot/Futures, leverage, direction)
- **Risk controls** (Stop loss, take profit, exit modes)
- **Capital allocation** (Uniform or custom templates)

## 📍 Location

The Strategy Configuration Panel is located at the **top of the Soldier Ops page**, right below the header and above the soldier cards.

## 🎯 Panel Sections

### 1️⃣ **Strategy Scope**

Controls the core optimization parameters:

- **Top N Scan** (Slider: 1-50)
  - Default: 5
  - Controls how many top gaining coins to analyze
  - Higher values = more opportunities but slower optimization

- **Timeframes** (Checkboxes)
  - Options: 3m, 5m, 15m
  - Default: All checked
  - Each timeframe is tested independently during optimization

- **Backtest Periods** (Checkboxes)
  - Options: 1D, 3D, 7D, 14D, 30D
  - Default: 1D, 3D, 7D checked
  - Longer periods = more historical validation

- **Optimization Frequency** (Dropdown - Disabled)
  - Fixed at "Every 1 Hour"
  - Automatic re-optimization runs hourly

### 2️⃣ **Market & Risk**

Configure trading parameters and risk management:

- **Market Type** (Dropdown)
  - Options: Spot, Futures
  - Default: Futures
  - Note: Spot trading automatically locks direction to "Long Only"

- **Direction** (Dropdown)
  - Options: Long Only, Short Only, Both
  - Default: Both
  - Auto-locked to "Long Only" when Spot is selected

- **Leverage** (Slider: 1x-50x)
  - Default: 6x
  - Only active for Futures trading
  - Disabled for Spot trading

- **Exit Mode** (Checkboxes)
  - Options: OCO Only, OCO + MA Crossover
  - Default: Both checked
  - OCO = One-Cancels-Other (Stop Loss + Take Profit)
  - MA Crossover = Exit on moving average signal reversal

- **ADX Filter** (Checkboxes)
  - Options: Off, On
  - Default: Both checked
  - Tests strategies with and without trend strength filter

- **Risk Multipliers**
  - **Stop Loss (ATR)**: 0.5x, 1.0x, 1.5x, 2.0x
  - **Take Profit (×SL)**: 2x, 3x, 4x
  - Default: All checked
  - Creates multiple risk/reward combinations to test

### 3️⃣ **Soldier Capital**

Manage capital allocation across soldiers:

- **Allocation Mode** (Radio Buttons)
  - **Uniform Allocation**: Same capital for all soldiers
  - **Custom Templates**: Individual settings per soldier

#### Uniform Allocation Settings:
- **Number of Soldiers** (Slider: 1-20)
  - Default: 5
  - How many soldiers to deploy

- **Initial Capital ($U)** (Input)
  - Default: $10
  - Starting capital per soldier

- **Goal Target ($U)** (Input)
  - Default: $100
  - Profit target before soldier "graduates"

- **Reinvest %** (Dropdown)
  - Options: 0%, 25%, 50%, 75%, 100%
  - Default: 100%
  - Percentage of profits to compound

#### Custom Templates:
- Click "Edit Templates" to configure individual soldier settings
- Allows different capital/goal/reinvest per soldier
- Useful for testing various risk levels simultaneously

### 4️⃣ **Global Controls**

Quick actions at the bottom of the panel:

- **Re-Optimize Now** (Button)
  - Triggers immediate optimization cycle
  - Shows "Optimizing..." while running
  - Use when market conditions change significantly

- **Pause All Soldiers** (Button)
  - Instantly pauses all active/idle soldiers
  - Toggles to "Resume All" when soldiers are paused
  - Useful during high volatility or maintenance

- **Paper Mode** (Toggle Switch)
  - Switches between live and paper trading
  - Yellow when enabled (paper mode)
  - Gray when disabled (live trading)

## 🔄 Auto-Save Feature

- **All changes auto-save after 500ms**
- Look for status indicators in top-right:
  - "Saving..." (yellow) - Currently saving
  - "Saved ✓" (green) - Successfully saved
  - "Save Error" (red) - Failed to save

## 💾 Configuration Storage

Settings are saved to:
- Primary: `config/strategyConfig.json`
- Legacy: `config/strategyConfig.json.json` (for backward compatibility)

## 🚀 How to Use

### Quick Start Configuration

1. **For Conservative Trading:**
   ```
   - Top N: 3-5
   - Timeframes: 15m only
   - Backtest: 7D, 14D
   - Market: Spot
   - Direction: Long Only (auto-set)
   - Capital: $5-10 per soldier
   ```

2. **For Aggressive Trading:**
   ```
   - Top N: 10-15
   - Timeframes: 3m, 5m
   - Backtest: 1D, 3D
   - Market: Futures
   - Direction: Both
   - Leverage: 10x-20x
   - Capital: $20-50 per soldier
   ```

3. **For Balanced Approach:**
   ```
   - Top N: 5
   - Timeframes: All (3m, 5m, 15m)
   - Backtest: 1D, 3D, 7D
   - Market: Futures
   - Direction: Both
   - Leverage: 6x
   - Capital: $10 per soldier
   ```

### Step-by-Step Usage

1. **Navigate to Soldier Ops page**
2. **Expand sections** by clicking on headers
3. **Adjust settings** using sliders, checkboxes, and dropdowns
4. **Wait for auto-save** (watch for green "Saved ✓")
5. **Click "Re-Optimize Now"** to apply changes immediately
6. **Monitor soldiers** below the panel for results

## ⚡ Optimization Impact

When you change settings and trigger optimization:

1. **Scanner Phase:**
   - Fetches Top N gainers based on your setting
   - Uses selected timeframes for analysis

2. **Backtest Phase:**
   - Tests all combinations of:
     - Timeframes (3m, 5m, 15m)
     - MA types (SMA, EMA, WMA, HMA)
     - Exit modes (OCO, MA Crossover)
     - ADX filter (on/off)
     - SL/TP multipliers
   - Uses selected backtest periods for validation

3. **Champion Selection:**
   - Best performing configuration per coin becomes "champion"
   - Champions are assigned to soldiers

4. **Soldier Deployment:**
   - Creates soldiers based on capital settings
   - Assigns champions to soldiers
   - Starts monitoring for entry signals

## 🎯 Best Practices

### For Beginners:
- Start with **low Top N** (3-5) to focus on best opportunities
- Use **longer timeframes** (15m) for more stable signals
- Keep **leverage low** (1x-3x) while learning
- Use **Paper Mode** initially

### For Experienced Traders:
- Increase **Top N** (10-20) for more opportunities
- Mix **short and long timeframes** for diverse strategies
- Optimize **leverage** based on risk tolerance
- Use **Custom Templates** for varied capital allocation

### For Market Conditions:

**Trending Markets:**
- Enable **ADX Filter = On only**
- Use **longer backtest periods** (7D, 14D)
- Prefer **MA Crossover exits**

**Ranging Markets:**
- Enable **ADX Filter = Off only**
- Use **shorter backtest periods** (1D, 3D)
- Prefer **OCO exits**

**High Volatility:**
- Reduce **leverage** (1x-3x)
- Use **wider SL multipliers** (1.5x, 2.0x ATR)
- Consider **pausing all soldiers**

## 🔧 Troubleshooting

### Settings Not Saving:
- Check backend is running (`npm run production`)
- Verify network tab shows successful POST to `/api/strategy-config`
- Check console for errors

### Optimization Not Triggering:
- Ensure backend is connected
- Check for "Optimization started" message
- Monitor backend logs for optimization progress

### Soldiers Not Following Settings:
- Click "Re-Optimize Now" after changes
- Wait for optimization to complete (3-5 minutes)
- New soldiers will use updated settings

## 📊 Understanding the Flow

```mermaid
graph TD
    A[Change Settings] --> B[Auto-Save]
    B --> C[Click Re-Optimize]
    C --> D[Scan Top N Gainers]
    D --> E[Backtest All Combinations]
    E --> F[Select Champions]
    F --> G[Deploy/Update Soldiers]
    G --> H[Monitor & Trade]
```

## 🎮 Keyboard Shortcuts

- **Space**: Pause/Resume all soldiers
- **O**: Trigger optimization
- **P**: Toggle paper mode
- **1/2/3**: Toggle section visibility

## 📈 Performance Tips

1. **Fewer is Often Better:**
   - Start with fewer timeframes and periods
   - Quality over quantity for soldiers

2. **Match Market Conditions:**
   - Adjust settings based on current market
   - More conservative in uncertainty

3. **Regular Optimization:**
   - Let hourly optimization run
   - Manual optimize only for major changes

4. **Monitor Results:**
   - Track which settings perform best
   - Adjust based on actual results

## ✅ Configuration Checklist

Before going live:
- [ ] Selected appropriate Top N for your capital
- [ ] Chosen timeframes matching your trading style
- [ ] Set backtest periods for proper validation
- [ ] Configured market type (Spot/Futures)
- [ ] Set comfortable leverage level
- [ ] Defined stop loss/take profit ranges
- [ ] Allocated capital per soldier
- [ ] Tested in Paper Mode first
- [ ] Verified auto-save is working

## 🚀 Ready to Trade!

Your Strategy Configuration Panel is now fully operational. Start with conservative settings, monitor performance, and gradually adjust based on results. The panel gives you complete control over how MACO Moment v5.2 trades on your behalf.

**Remember:** All changes auto-save and can be applied immediately with "Re-Optimize Now"!

---

**Happy Trading with MACO Moment v5.2!** 🎯📈🚀
