# Confluence Strategy - Technical Handover Document

**Version:** 5.2  
**Date:** February 17, 2026  
**Prepared For:** CTO  
**Classification:** Technical Implementation Guide

---

## Executive Summary

The Confluence strategy is a multi-timeframe momentum trading system combining smoothed Heikin Ashi candles with MACD analysis across 1h, 4h, and 1d timeframes. It features autonomous operation with automatic optimization, symbol reassignment, comprehensive auditing, and robust error handling.

**Core Capabilities:**
- Multi-timeframe confluence detection with 7 timeframe combinations
- Automated parameter optimization via grid search backtesting
- Dynamic symbol reassignment with validation
- Performance-based cooldown with progressive re-optimization
- Lookahead-free backtesting and gap recovery
- Comprehensive forensic auditing
- Dual-mode execution (Live/Paper)

---

## Table of Contents

1. [Strategy Architecture](#1-strategy-architecture)
2. [Core Strategy Logic](#2-core-strategy-logic)
3. [Entry and Exit Rules](#3-entry-and-exit-rules)
4. [Database Schema](#4-database-schema)
5. [Market Monitoring](#5-market-monitoring)
6. [Auto-Backtest System](#6-auto-backtest-system)
7. [Reassignment Pipeline](#7-reassignment-pipeline)
8. [Gap Recovery](#8-gap-recovery)
9. [Performance Cooldown](#9-performance-cooldown)
10. [Forensic Inspector](#10-forensic-inspector)
11. [API Endpoints](#11-api-endpoints)
12. [Operational Workflows](#12-operational-workflows)

---

## 1. Strategy Architecture

### System Components

```
SoldierMonitor (Core Engine)
├── Backtest Engine (LAF - Lookahead-Free)
├── Gap Recovery Service
├── Candle Fallback Service (DB + Exchange)
├── HTFBarBuilder (Progressive HTF Synthesis)
├── Incremental Indicators (HA + MACD)
└── Forensic Inspector (Auditing)

Database (SQLite)
├── soldiers (config & state)
├── trade_logs (all trades)
├── signal_logs (all decisions)
├── candles (historical data)
├── confluence_backtest_history
├── soldier_strategy_history
├── inspector_findings
└── inspector_runs
```

### Data Flow

**Every 30 seconds:**
1. Fetch candles via CandleFallbackService (DB first, then exchange)
2. Calculate multi-timeframe indicators
3. Evaluate entry/exit rules
4. Execute trades if signals present
5. Log signals and save state

---

## 2. Core Strategy Logic

### Multi-Timeframe Confluence

**Principle:** All active timeframes must agree on direction before entry.

**Supported Combinations:**
- `1h+4h+1d` - Most conservative, all three agree
- `1h+4h` - Two higher timeframes
- `1h+1d` - Skip 4h
- `4h+1d` - Long-term focus
- `1h`, `4h`, `1d` - Single timeframe modes

**Check Interval:** Independent evaluation frequency (`3m`, `15m`, `1h`)

### Smoothed Heikin Ashi

**Calculation:**
```javascript
// 1. Standard Heikin Ashi
HA_Close = (Open + High + Low + Close) / 4
HA_Open = (Prev_HA_Open + Prev_HA_Close) / 2
HA_High = max(High, HA_Open, HA_Close)
HA_Low = min(Low, HA_Open, HA_Close)

// 2. Apply smoothing (EMA or SMA)
Smoothed_HA_Close = EMA(HA_Close, smoothingLength)
Smoothed_HA_Open = EMA(HA_Open, smoothingLength)
```

**Color:**
- **Green (Bullish):** `Close > Open`
- **Red (Bearish):** `Close < Open`

**Smoothing Length:** 1-10 (default: 5)

### MACD Histogram Filter

**Parameters:** Fast=12, Slow=26, Signal=9

**Calculation:**
```javascript
MACD = EMA(Close, 12) - EMA(Close, 26)
Signal = EMA(MACD, 9)
Histogram = MACD - Signal
```

**Trend:**
- **Rising:** `Histogram > Prev_Histogram`
- **Declining:** `Histogram < Prev_Histogram`

---

## 3. Entry and Exit Rules

### LONG Entry (All must be TRUE)

1. Position is FLAT
2. **HA Confluence:**
   - 1h HA GREEN (if enabled)
   - 4h HA GREEN (if enabled)
   - 1d HA GREEN (if enabled)
3. **MACD Filter (if enabled):**
   - 1h MACD Histogram RISING (if enabled)
   - 4h MACD Histogram RISING (if enabled)
   - 1d MACD Histogram RISING (if enabled)
4. Direction setting allows LONG
5. Not in cooldown/pause
6. Not in reassignment

**Entry Execution:**
```javascript
Entry_Price = Current_Close
Position_Size = (Capital * Leverage) / Entry_Price
Stop_Loss = Entry_Price - (ATR × SL_Multiplier)
Take_Profit = Entry_Price + (SL_Distance × TP_Multiplier)
```

### SHORT Entry

Same as LONG but:
- All HA must be RED
- All MACD must be DECLINING (if filter enabled)

### Exit Priority

1. **Hard SL Hit** - Exit at SL price
   - LONG: Candle LOW touches SL
   - SHORT: Candle HIGH touches SL
2. **Take Profit Hit** - Exit at TP price
   - LONG: Candle HIGH touches TP
   - SHORT: Candle LOW touches TP
3. **HA Reversal** - Exit at close price
   - LONG: Lowest active TF turns RED
   - SHORT: Lowest active TF turns GREEN
4. **MACD Decline** - Exit at close price (if filter enabled)

### SL/TP Configuration

**SL Types:**
- `atr1x`: 1 × ATR(14)
- `atr2x`: 2 × ATR(14)
- `atr3x`: 3 × ATR(14)
- `none`: No hard SL

**TP Types:**
- `none`: No TP
- `2x` to `5x`: Multiples of SL distance

---

## 4. Database Schema

### soldiers Table

**Primary configuration and state storage.**

**Critical Fields:**
```sql
id TEXT PRIMARY KEY              -- e.g., MSFB_FUT_3X_BO_160226_02_PP
symbol TEXT                      -- e.g., ETHUSDT
status TEXT                      -- active/paused/stopped
strategyType TEXT                -- 'confluence'
position TEXT                    -- flat/long/short
capital REAL                     -- Current equity
leverage INTEGER                 -- e.g., 10x
timeframe TEXT                   -- Check interval (3m/15m/1h)
lastProcessedCandleTimestamp INTEGER

-- Confluence state (JSON)
confluenceStateJson TEXT         -- Stores ConfluenceState object

-- Auto-optimization
autoOptimize BOOLEAN
optimizationFrequency TEXT       -- never/after_trade/every_8h/daily
reoptimizeCount INTEGER

-- Performance cooldown
cooldownActive BOOLEAN
cooldownEndTime INTEGER
cooldownReason TEXT
cooldownViolationCount INTEGER

-- Reassignment pipeline
pendingReassignSymbol TEXT
pendingReassignStatus TEXT       -- WAITING_EXIT/BACKTESTING/etc.
pendingReassignBacktestResult TEXT
```

**ConfluenceState Object:**
```typescript
{
  smoothingLength: number;        // 1-10
  useMacdFilter: boolean;
  macdFast: 12, macdSlow: 26, macdSignal: 9;
  tfCombination: string;          // "1h+4h+1d"
  checkInterval: string;          // "3m"
  slType: string;                 // "atr2x"
  tpType: string;                 // "3x"
  tf1h: TFState | undefined;      // Current 1h indicators
  tf4h: TFState | undefined;      // Current 4h indicators
  tf1d: TFState | undefined;      // Current 1d indicators
}
```

### trade_logs Table

**All trade entries and exits.**

```sql
soldierId TEXT NOT NULL
source TEXT                      -- LIVE/PAPER
direction TEXT                   -- long/short
entryTimestamp INTEGER
entryPrice REAL
exitTimestamp INTEGER
exitPrice REAL
exitReason TEXT                  -- HARD_SL/TAKE_PROFIT/HA_REVERSAL/etc.
exitTriggerTf TEXT               -- Which TF triggered exit
grossPnlPercent REAL
netPnlPercent REAL
totalFees REAL
totalSlippage REAL
holdingPeriodMs INTEGER
```

### signal_logs Table

**Every decision point recorded.**

```sql
soldierId TEXT NOT NULL
candleTimestamp INTEGER
position TEXT                    -- Current position
action TEXT                      -- HOLD/ENTRY_LONG/EXIT_LONG/etc.
data TEXT                        -- JSON with full TF states
```

### candles Table

**Historical OHLCV data for backtesting and gap recovery.**

```sql
symbol TEXT NOT NULL
timeframe TEXT NOT NULL          -- 1m/3m/15m/1h/4h/1d
timestamp INTEGER NOT NULL
open, high, low, close, volume REAL

UNIQUE(symbol, timeframe, timestamp)
```

### confluence_backtest_history Table

**Auto-optimization run results.**

```sql
soldierId TEXT NOT NULL
timestamp INTEGER
trigger TEXT                     -- manual/after_trade/scheduled/cooldown_reopt
backtestDays INTEGER
testTfCombinations TEXT          -- JSON arrays
testSmoothingLengths TEXT
testSlTypes TEXT
testTpTypes TEXT
bestComboNetRoi REAL
bestComboConfig TEXT             -- JSON
appliedToSoldier BOOLEAN
topResults TEXT                  -- Top 10 JSON
```

### soldier_strategy_history Table

**Permanent audit trail of strategy changes.**

```sql
soldierId TEXT NOT NULL
changeTimestamp INTEGER
changeReason TEXT                -- auto_backtest/cooldown_reopt/manual_update/reassign
previousConfig TEXT              -- JSON before
newConfig TEXT                   -- JSON after
configDiff TEXT                  -- What changed
backtestNetRoi REAL
```

### inspector_findings Table

**Data integrity issues.**

```sql
inspectorRunId INTEGER
soldierId TEXT
findingType TEXT                 -- error/warning/info
category TEXT                    -- candle_gap/signal_mismatch/pnl_discrepancy
severity TEXT                    -- critical/high/medium/low
message TEXT
details TEXT                     -- JSON
resolved BOOLEAN
```

---

## 5. Market Monitoring

### Main Loop

**Frequency:** Every 30 seconds

**Process:**
1. Fetch all active Confluence soldiers
2. For each soldier:
   - Check for gaps (missed candles)
   - Fetch latest candles
   - Calculate multi-TF indicators
   - Evaluate entry/exit rules
   - Execute trades if signals
   - Log signal
   - Save state
3. Handle cooldown expirations
4. Trigger scheduled backtests

### Candle Fetching Strategy

**Database-First Approach:**

1. **Check SQLite:**
   - Query candles for symbol/timeframe
   - Validate freshness (max age = 2× timeframe)
   - Use if sufficient and fresh

2. **Exchange API:**
   - Retry with backoff (1s, 2s, 4s)
   - Store in database after fetch

3. **Fallback Chain (if exchange fails):**
   - **Confluence Mode:** Return empty (no stale data)
   - **Other modes:** Use stale DB candles
   - **Reconstruction:** Build from lower TF (5m→3m→1m)
   - **Previous candles:** Last successful fetch

4. **Background Retry:**
   - Schedule retry every 30s if fallback used
   - Alert after 3 consecutive failures

**Critical for Confluence:**
- NEVER use stale candles
- Stale candles cause silent stalls
- Empty result triggers pause with error

### Gap Detection

**Triggers:**
- Server startup: Check all soldiers
- Inline: During processing if >2 candles missed

**Detection:**
```javascript
gapMs = currentTime - lastProcessedTimestamp
missingCandles = floor(gapMs / timeframeMs)
```

### Deduplication

```javascript
if (candleTimestamp <= lastProcessedTimestamp) {
  skip // Already processed
} else {
  process()
  lastProcessedTimestamp = candleTimestamp
}
```

---

## 6. Auto-Backtest System

### Triggers

1. **Manual:** API/UI button
2. **After Trade:** If enabled
3. **Scheduled:** Every 8h or daily
4. **Cooldown Re-Opt:** After cooldown exit
5. **Reassignment:** New symbol validation

**Disabled when:**
- autoOptimize = false
- Soldier paused/stopped
- Simulation strategy lock enabled
- In reassignment
- Gap recovery in progress

### Backtest Engine (LAF)

**LAF = Lookahead-Free** - Critical design principle.

**Architecture:**
```
Warmup Phase:
  Native HTF candles (60-90 bars)
  → Seed indicators

Backtest Phase:
  LTF candles (check interval)
  → HTFBarBuilder synthesizes HTF
  → Progressive indicator updates
  → Decisions at each check interval
  → SL/TP on candle high/low
```

**Key Features:**
- No future data leakage
- Accurate SL/TP simulation
- Forming bar logic
- Matches live behavior exactly

### Parameter Grid Search

**Test Parameters:**
```typescript
{
  testPeriods: [7, 14, 30],
  testTfCombinations: ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'],
  testCheckIntervals: ['3m', '15m', '1h'],
  testSmoothingLengths: [1-10],
  testSlTypes: ['atr1x', 'atr2x', 'atr3x', 'none'],
  testTpTypes: ['none', '2x', '3x', '4x', '5x'],
  testMacdOptions: [true, false],
  fees: 0.04%,
  slippage: 0.02%
}
```

**Process:**
1. Generate all combinations (~1000-5000)
2. Run backtest for each
3. Filter by:
   - Min trades: 5
   - Max drawdown: 30%
   - Min win rate: 30%
   - Min profit factor: 1.0
4. Rank by composite score:
   ```
   Score = NetROI×0.4 + WinRate×0.2 + PF×0.2 - DD×0.2
   ```
5. Select best

### Settings Application

**After backtest:**
1. Store results in database
2. Compare with current (require >5% improvement)
3. If better:
   - Update confluenceState
   - Increment reoptimizeCount
   - Create strategy_history entry
4. If not better:
   - Mark appliedToSoldier = false
   - Keep current settings

---

## 7. Reassignment Pipeline

### Purpose

Dynamically change trading symbol while preserving capital.

### State Machine

```
IDLE
 ↓
WAITING_EXIT (close position)
 ↓
FORCE_CLOSING (if timeout)
 ↓
BACKTESTING (validate new symbol)
 ↓
APPLYING_SETTINGS (update config)
 ↓
WAITING_TREND_START (prevent mid-trend entry)
 ↓
READY (complete)

FAILED (error)
```

### Stage Details

**WAITING_EXIT:**
- Store target symbol
- Wait for position to close
- Or force close after timeout

**BACKTESTING:**
- Run full backtest on new symbol
- Validate profitability (min ROI 5%, min trades 5)
- If fail → FAILED
- If pass → Store best settings

**APPLYING_SETTINGS:**
- Update soldier.symbol
- Apply best backtest settings
- Reset position fields
- Fresh lastProcessedTimestamp

**WAITING_TREND_START:**
- Prevent mid-trend entry
- Wait for:
  - Recent HA color flip
  - Price within ±1% of backtest entries
  - Manual bypass
  - 48h timeout

**READY:**
- Clear pending fields
- Enable trading on new symbol

### Retest Modes

- **none:** Use current settings on new symbol
- **symbol:** Optimize TF combo for new symbol
- **full_strategy:** Full grid search

### Safety Checks

**Pre-flight:**
- Must be Confluence strategy
- Not in cooldown/pause
- No existing reassignment
- Valid new symbol

**Validation:**
```typescript
{
  minNetRoi: 5%,
  minTrades: 5,
  maxDrawdown: 30%,
  minWinRate: 30%,
  minProfitFactor: 1.0
}
```

---

## 8. Gap Recovery

### Purpose

Recover missed candles after downtime and replay trades.

### Process

**1. Detect Gaps:**
```javascript
for each timeframe:
  gapMs = now - lastProcessedTimestamp
  missingCandles = floor(gapMs / tfMs)
```

**2. Fetch Missing Candles:**
- For all timeframes (check interval + HTF)
- From exchange with pagination
- Store in database
- Retry on failures

**3. Initialize HTFBarBuilder:**
- Fetch warm-up HTF candles from DB
- Only fully-closed candles
- Seed builder for lookahead-free synthesis

**4. Process Chronologically:**
```javascript
for each check interval candle (oldest first):
  feed to HTFBarBuilder
  get corrected HTF snapshot
  calculate indicators
  evaluate signals
  execute trades
  update state
```

**5. Complete:**
- Save final state
- Resume normal monitoring

### HTFBarBuilder Integration

**Problem:** Native HTF candles during replay contain final values (lookahead bias).

**Solution:** Synthesize HTF progressively from LTF candles.

**Example:**
```
Replay time: 10:15 (3m candle)
1h candle: 10:00-11:00

Native (WRONG): Contains data through 11:00
HTFBarBuilder (CORRECT): Built from 3m candles 10:00-10:15 only
```

### Inline Gap Replay

**Triggered:** When >2 check interval candles missed during live operation.

**Action:**
- Pause normal processing
- Run full gap recovery
- Resume after completion
- Pause soldier if replay fails (safety)

---

## 9. Performance Cooldown

### Purpose

Prevent continued trading after rule violations.

### Violation Rules

**Triggers:**
1. **Consecutive Losses:** 3 losing trades in a row
2. **Drawdown:** Equity drops >15% from peak
3. **Win Rate Drop:** Falls below 25% over last 10 trades
4. **Profit Factor:** Falls below 0.8 over last 10 trades

### Cooldown Phases

**Phase 1: Initial Cooldown**
- Duration: 2 hours
- Action: Pause trading
- Re-optimization: Run backtest with 14 days
- If better settings found: Apply and resume
- If not: Enter Phase 2

**Phase 2: Extended Cooldown**
- Duration: 6 hours
- Action: Pause trading
- Re-optimization: Run backtest with 30 days
- More conservative parameters
- If better: Apply and resume
- If not: Enter Phase 3

**Phase 3: Maximum Cooldown**
- Duration: 24 hours
- Action: Pause trading
- Re-optimization: Full grid search, 60 days
- If better: Apply and resume
- If not: Manual intervention required

### Cooldown State

```typescript
{
  cooldownActive: true,
  cooldownStartTime: timestamp,
  cooldownEndTime: timestamp,
  cooldownReason: "consecutive_losses",
  cooldownViolationCount: 3,
  cooldownPhase: 1
}
```

### Exit Cooldown

**Automatic:**
- Time expires
- Re-optimization completes
- Better settings applied

**Manual:**
- API call to force resume
- Admin override

---

## 10. Forensic Inspector

### Purpose

Audit data integrity and detect anomalies.

### Inspection Categories

**1. Candle Continuity:**
- Check for gaps in candle data
- Validate OHLC relationships
- Detect price anomalies (>50% single candle move)

**2. Signal Correctness:**
- Recalculate indicators from candles
- Compare with logged signal data
- Detect mismatches

**3. Trade P&L Integrity:**
- Verify P&L calculations
- Check fee and slippage accuracy
- Validate equity updates

**4. Price and Slippage:**
- Ensure entry/exit within candle range
- Detect excessive slippage
- Flag impossible fills

**5. Trade State Validation:**
- Check position consistency
- Validate entry/exit sequences
- Detect orphaned positions

### Findings Severity

- **Critical:** Data corruption, P&L errors
- **High:** Signal mismatches, missing trades
- **Medium:** Price anomalies, high slippage
- **Low:** Minor inconsistencies

### Inspector Runs

**Simulation Mode:**
- Runs after each simulation phase
- Tags findings by phase (discovery/locked)
- Included in simulation reports

**Live Mode:**
- Scheduled daily audits
- Real-time anomaly detection
- Alert on critical findings

### Audit Trail

All findings stored in `inspector_findings` table:
```typescript
{
  findingType: "error",
  category: "pnl_discrepancy",
  severity: "critical",
  message: "P&L mismatch: calculated 5.2%, logged 4.8%",
  details: { /* JSON */ },
  resolved: false
}
```

---

## 11. API Endpoints

### Soldier Management

```
POST /api/soldiers/confluence/create
  Body: { symbol, accountId, mode, config... }
  Creates new soldier

GET /api/soldiers/confluence/:id
  Returns soldier details + performance

PUT /api/soldiers/confluence/:id/config
  Body: { autoOptimize, smoothingLength, ... }
  Updates configuration

POST /api/soldiers/confluence/:id/pause
  Pauses trading

POST /api/soldiers/confluence/:id/resume
  Resumes trading

POST /api/soldiers/confluence/:id/exit
  Force exits current position

DELETE /api/soldiers/confluence/:id
  Deletes soldier (if no trades)
```

### Trading Data

```
GET /api/soldiers/confluence/:id/trades
  Returns trade history

GET /api/soldiers/confluence/:id/signals
  Returns signal log

GET /api/soldiers/confluence/:id/backtests
  Query param: limit (default 50)
  Returns backtest history

GET /api/soldiers/:id/strategy-history
  Query param: limit
  Returns strategy change audit trail
```

### Auto-Backtest

```
POST /api/soldiers/confluence/:id/backtest
  Manually trigger re-optimization
  Returns: { success, message, result }
```

### Reassignment

```
POST /api/soldiers/confluence/:id/reassign
  Body: {
    newSymbol: "BTCUSDT",
    reassignMode: "wait_exit" | "force_exit",
    retestMode: "none" | "symbol" | "full_strategy"
  }
  Initiates reassignment pipeline
  Returns: { success, message, currentStatus }
```

### Gap Recovery

```
POST /api/soldiers/confluence/:id/recover-gaps
  Body: { currentTimestamp }
  Manually trigger gap recovery
  Returns: { success, result }
```

---

## 12. Operational Workflows

### Deploying New Soldier

1. **Create Soldier:**
   ```
   POST /api/soldiers/confluence/create
   ```

2. **System Actions:**
   - Assigns unique ID
   - Stores config in database
   - Registers with SoldierMonitor
   - Starts monitoring (30s loop)

3. **First Cycle:**
   - Detects `isNewSoldier = true`
   - Fetches initial candles
   - Waits for indicator warm-up
   - Begins evaluating signals

4. **Auto-Optimization (if enabled):**
   - Runs first backtest after N hours or trades
   - Applies best settings
   - Creates strategy_history entry

### Handling Downtime

**On Server Restart:**

1. **Load Soldiers:**
   - Read all active soldiers from database
   - Restore full state

2. **Gap Detection:**
   - Compare lastProcessedTimestamp with current time
   - Detect all missing candles

3. **Gap Recovery:**
   - Fetch missing candles
   - Process chronologically
   - Execute missed trades
   - Update state

4. **Resume Normal Operation:**
   - Continue 30s monitoring loop

### Monitoring Live Soldier

**Dashboard Displays:**
- Current position and P&L
- Last signal and timestamp
- Auto-optimization status
- Cooldown state
- Reassignment pipeline stage
- Recent trades and performance

**Real-time Updates:**
- WebSocket events on state changes
- Signal log additions
- Trade executions
- Cooldown triggers
- Backtest completions

### Handling Cooldown

**When Triggered:**

1. **System Actions:**
   - Set cooldownActive = true
   - Calculate cooldownEndTime
   - Pause trading
   - Force exit open positions
   - Trigger re-optimization

2. **During Cooldown:**
   - No new entries allowed
   - Monitoring continues
   - Signals logged but not executed

3. **Exit Cooldown:**
   - Re-optimization completes
   - Better settings applied
   - Resume trading
   - Monitor for improvement

4. **If Violations Continue:**
   - Escalate to next phase
   - Longer cooldown
   - More conservative parameters
   - Eventually manual intervention

### Symbol Reassignment

**Initiate:**
```
POST /api/soldiers/confluence/:id/reassign
{ newSymbol: "BTCUSDT", reassignMode: "wait_exit" }
```

**Pipeline Execution:**

1. **WAITING_EXIT:**
   - Monitor position
   - Wait for normal exit or timeout
   - UI shows: "Waiting for position exit..."

2. **BACKTESTING:**
   - Run grid search on BTCUSDT
   - Validate profitability
   - UI shows: "Backtesting new symbol..."

3. **APPLYING_SETTINGS:**
   - Update soldier config
   - Reset state
   - UI shows: "Applying new settings..."

4. **WAITING_TREND_START:**
   - Monitor for trend start
   - UI shows: "Waiting for trend start on BTCUSDT..."

5. **READY:**
   - Begin trading BTCUSDT
   - UI shows: "Reassignment complete"

**Monitoring:**
- Check `pendingReassignStatus` field
- Poll for status updates
- Display progress in UI

### Audit Trail Review

**Strategy Changes:**
```
GET /api/soldiers/:id/strategy-history
```

**Response:**
```json
{
  "history": [
    {
      "changeTimestamp": 1708185600000,
      "changeReason": "auto_backtest",
      "previousConfig": { "smoothingLength": 5, ... },
      "newConfig": { "smoothingLength": 7, ... },
      "configDiff": { "smoothingLength": [5, 7], "slType": ["atr2x", "atr3x"] },
      "backtestNetRoi": 12.5
    }
  ],
  "totalCount": 15
}
```

**Trade History:**
```
GET /api/soldiers/:id/trades
```

**Inspector Findings:**
```
GET /api/inspector/findings?soldierId=XXX
```

---

## Technical Dependencies

### External Libraries

- **ccxt:** Exchange API integration
- **SQLite (better-sqlite3):** Database
- **TypeScript:** Type safety
- **Node.js:** Runtime environment

### Internal Modules

- **HTFBarBuilder:** Progressive HTF synthesis
- **IncrementalIndicators:** HA + MACD calculation
- **CandleFallbackService:** Robust candle fetching
- **GapRecoveryService:** Downtime recovery
- **ForensicInspector:** Data auditing

### Exchange Requirements

- **Binance Futures:** Primary
- **Binance Spot:** Secondary
- API keys with trading permissions
- Rate limits: 1200 req/min

### Database

- **SQLite 3:** File-based, zero-config
- **Location:** `./data/soldiers.db`
- **Indexes:** Optimized for timestamp queries
- **Backup:** File copy, automated daily

---

## Critical Implementation Notes

### Lookahead-Free Guarantee

**Every signal/trade must use only data available at decision time.**

**Enforced by:**
- HTFBarBuilder for progressive synthesis
- Warmup candles separate from backtest period
- Forming bar logic
- Gap recovery chronological processing

### Database-First Candle Strategy

**Always check SQLite before exchange.**

**Benefits:**
- Faster response
- Reduced API calls
- Persistence across restarts
- Enables gap recovery

### Deduplication Critical

**Without dedup:**
- Same candle processed multiple times
- Duplicate signals and trades
- State corruption

**Implementation:**
- Track lastProcessedTimestamp
- Skip if candleTimestamp <= last
- Update after successful processing

### Cooldown Safety

**Prevents runaway losses.**

**Must:**
- Block all entries during cooldown
- Force exit open positions
- Run re-optimization
- Escalate if violations continue

### Reassignment Validation

**Never switch to unprofitable symbol.**

**Validation:**
- Backtest must pass thresholds
- Trend start guard prevents mid-trend entry
- Pipeline can fail safely (FAILED state)

---

## Conclusion

The Confluence strategy is a production-ready autonomous trading system with:

- **Robust entry/exit logic** based on multi-timeframe confluence
- **Automatic adaptation** via grid search optimization
- **Comprehensive safety** through cooldowns and validation
- **Full auditability** with forensic inspection and history
- **Operational resilience** via gap recovery and fallback systems

All code follows the **lookahead-free principle** ensuring backtest results are representative of live performance.

---

**Document Version:** 1.0  
**Last Updated:** February 17, 2026  
**Maintained By:** Development Team
