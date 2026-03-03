# Forensic Trade Integrity Inspector — Full Validation Blueprint

**Status:** DRAFT — Awaiting Product Owner Review & Approval  
**Author:** Cascade (AI Pair Programmer)  
**Date:** 2026-02-13  
**Version:** 1.0  

> **NO CODE SHALL BE WRITTEN UNTIL THIS SPEC IS APPROVED.**

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Motivating Evidence](#2-motivating-evidence)
3. [Architecture Overview](#3-architecture-overview)
4. [Validation Area 1 — Candle Continuity](#4-validation-area-1--candle-continuity)
5. [Validation Area 2 — Signal Log Calculations](#5-validation-area-2--signal-log-calculations)
6. [Validation Area 3 — Trade P&L Integrity](#6-validation-area-3--trade-pl-integrity)
7. [Validation Area 4 — Price & Slippage](#7-validation-area-4--price--slippage)
8. [Validation Area 5 — Data Provenance](#8-validation-area-5--data-provenance)
9. [Validation Area 6 — Anomaly Detection](#9-validation-area-6--anomaly-detection)
10. [Output Format & Storage](#10-output-format--storage)
11. [Alerting Mechanism](#11-alerting-mechanism)
12. [Open Questions](#12-open-questions)
13. [Constraints & Non-Functional Requirements](#13-constraints--non-functional-requirements)

---

## 1. Executive Summary

The Forensic Trade Integrity Inspector is a **read-only, asynchronous auditor** that validates three layers of the MACO Moment v5.2 system:

- **Data Integrity** — Are all required candles present and continuous?
- **Signal Integrity** — Were HA, MACD, and confluence calculated correctly from raw candles?
- **Trade Integrity** — Were P&L, leverage, and fees computed accurately?

It operates against existing SQLite tables (`candles`, `signal_logs`, `trade_logs`, `soldiers`) and uses the same math functions already in the codebase (`calculateSmoothedHA`, `calculateMACD`, `ema`) to ensure parity.

All findings are written to a new `inspector_findings` table, surfaced in a new dashboard tab, and optionally pushed via Telegram for critical issues.

---

## 2. Motivating Evidence

| Symptom | Symbol | Details |
|---------|--------|---------|
| **ROI 10× too large** | SIRENUSDT | Signal log: short entry 0.1229 → exit 0.1253. Expected loss ≈ −6%. Recorded: −59.71% |
| **Missing candles** | AAVE | Gap recovery claims success, but candle continuity check shows holes in 15m stream |
| **Inconsistent HA/MACD** | Various | Signal log `haOpen`/`haClose` values don't match recalculation from stored candles |
| **Unexplained confluence** | Various | Green/red state in signal log contradicts raw price action |

These are **silent integrity failures** — invisible without automated, deep validation.

---

## 3. Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                 Forensic Trade Integrity Inspector           │
│                    (Read-Only, Async, Non-Intrusive)        │
├──────────┬──────────┬──────────┬──────────┬─────────────────┤
│ Candle   │ Signal   │ Trade    │ Price &  │ Anomaly         │
│ Contin.  │ Log Calc │ P&L      │ Slippage │ Detection       │
│ Validator│ Validator│ Validator│ Validator│ Engine          │
└────┬─────┴────┬─────┴────┬─────┴────┬─────┴────┬────────────┘
     │          │          │          │          │
     ▼          ▼          ▼          ▼          ▼
┌─────────────────────────────────────────────────────────────┐
│                    Data Sources (Read-Only)                  │
│  candles | signal_logs | trade_logs | soldiers | configs    │
└─────────────────────────────────────────────────────────────┘
     │
     ▼
┌─────────────────────────────────────────────────────────────┐
│              inspector_findings (New Table)                  │
│              + Dashboard Tab + Telegram Alerts              │
└─────────────────────────────────────────────────────────────┘
```

**Execution model:** The Inspector runs as a background task (not blocking the main trading loop). It can be triggered:
- **On-demand** via API endpoint (`POST /api/inspector/run`)
- **Scheduled** after each trade exit (async, queued)
- **Periodic** every N hours (configurable, default 8h)

---

## 4. Validation Area 1 — Candle Continuity

### Purpose
Ensure no gaps exist in the check-interval candle stream, that all HTF candles are fully reconstructable from the base timeframe, and that warm-up bars are sufficient for indicator calculation.

### Checks

| # | Check | What Is Validated | Ground-Truth Source | How "True" Value Is Calculated | Tolerance | Severity |
|---|-------|-------------------|---------------------|-------------------------------|-----------|----------|
| 1.1 | **Check-Interval Gap Detection** | No missing candles in the check-interval stream (3m / 15m / 1h) for each active soldier | `candles` table filtered by `symbol`, `timeframe`, sorted by `timestamp` ASC | Expected timestamps = generate sequence from `MIN(timestamp)` to `MAX(timestamp)` with step = timeframe_ms. Any expected timestamp not found in DB = gap. | **Zero gaps allowed** during active soldier lifetime (from `soldiers.createdAt` to now) | **CRITICAL** |
| 1.2 | **HTF Candle Reconstructability** | 1h, 4h, 1d bars can be fully reconstructed from the base-TF candles | `candles` table for the base TF; compare against `candles` table for the HTF | For each HTF bar at timestamp `T`: collect all base-TF candles where `T ≤ candle.timestamp < T + htf_ms`. Reconstructed bar: `open` = first candle's open, `high` = max(highs), `low` = min(lows), `close` = last candle's close. Compare against stored HTF bar. | OHLC must match within **±0.01%** of the HTF stored values. Missing base-TF candles within an HTF window = `INCOMPLETE_HTF_BAR`. | **CRITICAL** if any base candles missing; **WARNING** if OHLC drift > 0.01% |
| 1.3 | **Warm-Up Sufficiency** | Enough candles exist before the first trade for indicators to be valid | `candles` table; `soldiers.confluenceState.smoothingLength`, MACD params (12/26/9 default) | Minimum required candles per TF: `max(smoothingLength, macdSlow + macdSignal)` = typically `max(10, 26+9) = 35`. Count candles before soldier's first signal log entry. | Must have ≥ required warm-up bars per TF. Fewer = invalid indicator state at first signal. | **CRITICAL** |
| 1.4 | **Timestamp Alignment** | Candle timestamps are properly aligned to their timeframe boundaries | `candles` table | For each candle: `timestamp % timeframe_ms === 0`. E.g., a 15m candle must have timestamp divisible by 900000. | **Exact alignment required** | **WARNING** |
| 1.5 | **Duplicate Detection** | No duplicate candles for same symbol + timeframe + timestamp | `candles` table | `SELECT symbol, timeframe, timestamp, COUNT(*) FROM candles GROUP BY symbol, timeframe, timestamp HAVING COUNT(*) > 1` | **Zero duplicates** | **WARNING** |

---

## 5. Validation Area 2 — Signal Log Calculations

### Purpose
Verify that the HA (smoothed), MACD histogram/direction, and confluence state (green/red) stored in each signal log entry match values recalculated from raw candles using the same functions.

### Data Flow Being Validated

```
candles (raw OHLCV per TF)
  → calculateSmoothedHA(candles, smoothingLength)  [SmoothedHA.ts]
    → haOpen, haClose, isGreen (haClose > haOpen), isRed (haClose < haOpen)
  → calculateMACD(closes, fast=12, slow=26, signal=9)  [MACD.ts]
    → histogram, isRising (hist > prevHist), isDeclining (hist < prevHist)
  → Confluence state: ALL TFs green → LONG entry signal; ANY TF red → EXIT
```

### Checks

| # | Check | What Is Validated | Ground-Truth Source | How "True" Value Is Calculated | Tolerance | Severity |
|---|-------|-------------------|---------------------|-------------------------------|-----------|----------|
| 2.1 | **HA Open/Close Accuracy** | `signal_logs.logJson.data.ha1h.open`, `.close` (and 4h, 1d) match recalculated values | `candles` table for each TF; `soldiers.confluenceState.smoothingLength` | Fetch all candles for the TF up to and including the signal's `candleTimestamp`. Run `calculateSmoothedHA(candles, smoothingLength)`. Extract `haOpen[last]` and `haClose[last]`. Compare against signal log values. | **±0.1%** relative to recalculated value. Beyond this = `HA_CALC_ERROR`. | **CRITICAL** |
| 2.2 | **HA Color (Green/Red)** | `signal_logs.logJson.data.ha1h.color` matches `haClose > haOpen` from recalculation | Same as 2.1 | Recalculate HA. If `haClose > haOpen` → green, else red. Compare to stored color emoji (🟢/🔴). | **Exact match required** | **CRITICAL** |
| 2.3 | **MACD Histogram Value** | `signal_logs.logJson.data.macd1h.value` (and 4h, 1d) matches recalculated histogram | `candles` table for each TF; MACD params from `soldiers.confluenceState` (default 12/26/9) | Fetch closes for the TF. Run `calculateMACD(closes, macdFast, macdSlow, macdSignal)`. Extract `histogram[last]`. Compare. | **±0.5%** relative or **±0.0001** absolute (whichever is larger). Beyond = `MACD_CALC_ERROR`. | **WARNING** |
| 2.4 | **MACD Direction** | `signal_logs.logJson.data.macd1h.direction` (↗️/↘️/➡️) matches recalculated rising/declining | Same as 2.3 | `histogram[last] > histogram[last-1]` → rising (↗️); `<` → declining (↘️); else flat (➡️). | **Exact match required** | **CRITICAL** |
| 2.5 | **Confluence State Consistency** | The logged `action` (ENTER_LONG, EXIT_SHORT, HOLD, etc.) is consistent with the TF states logged in the same entry | `signal_logs.logJson` (self-consistent check) | Reconstruct decision from logged TF states: if all TFs green + (MACD rising if filter on) → valid LONG entry; if any TF red → valid LONG exit. Compare to logged `action`. | **Exact match** | **CRITICAL** |
| 2.6 | **Smoothing Length Consistency** | The `haSmoothing` value in signal log matches the soldier's configured `smoothingLength` at that time | `signal_logs.logJson.data.haSmoothing` vs. `soldier_strategy_history` for the active strategy at that timestamp | Look up the strategy history entry active at signal timestamp. Compare `smoothingLength`. | **Exact match** | **WARNING** |

### Reuse of Existing Functions

The Inspector **MUST** use the following existing functions to ensure calculation parity:

| Function | Location | Purpose |
|----------|----------|---------|
| `calculateSmoothedHA(candles, smoothingLength)` | `src/backtest/SmoothedHA.ts` | HA Open/Close/High/Low |
| `calculateMACD(closes, fast, slow, signal)` | `src/backtest/MACD.ts` | MACD Line, Signal, Histogram |
| `ema(values, period)` | `src/backtest/MA.ts` | Used internally by both above |

---

## 6. Validation Area 3 — Trade P&L Integrity

### Purpose
Verify that gross/net ROI, leverage application, and fee deduction in `trade_logs` match expected values computed from signal log entry/exit prices.

### P&L Formula (from `SoldierMonitor.ts` lines 4427–4447)

```
positionSize       = capital × leverage
estimatedFees      = positionSize × 0.0004          (per side, 0.04% taker)
totalFees          = entryFees + exitFees

grossPnlPercent    = ((exitFill - entryFill) / entryFill) × 100      [LONG]
                   = ((entryFill - exitFill) / entryFill) × 100      [SHORT]
grossPnlPercent   *= leverage                                         [Futures only; Spot = ×1]

feePercent         = (totalFees / capital) × 100

pnlPercent (NET)   = grossPnlPercent - feePercent
pnlDollar          = capital × (pnlPercent / 100)
```

### Checks

| # | Check | What Is Validated | Ground-Truth Source | How "True" Value Is Calculated | Tolerance | Severity |
|---|-------|-------------------|---------------------|-------------------------------|-----------|----------|
| 3.1 | **Gross P&L Accuracy** | `trade_logs.logJson.grossPnlPercent` matches formula | `trade_logs.entryPrice`, `trade_logs.exitPrice`, `trade_logs.direction`, `soldiers.leverage` | Apply formula above using stored `entryPrice`, `exitPrice`, `direction`, and `leverage`. | **±0.05%** absolute | **CRITICAL** |
| 3.2 | **Leverage Application** | Gross P&L is correctly multiplied by leverage | `trade_logs.logJson.grossPnlPercent`, `soldiers.leverage`, `soldiers.marketType` | If `marketType` = 'Spot USDT' or 'Spot USDC' → effective leverage = 1. Else leverage from soldier config. `grossPnl_unleveraged × effectiveLeverage` must equal stored `grossPnlPercent`. | **±0.01%** | **CRITICAL** |
| 3.3 | **Fee Calculation** | `trade_logs.logJson.totalFees` matches expected fee formula | `trade_logs.logJson.positionSize`, `soldiers.capital` | `expectedFees = positionSize × 0.0004 × 2` (entry + exit). `feePercent = (expectedFees / capital) × 100`. Must match stored values. | **±0.01%** | **WARNING** |
| 3.4 | **Net P&L = Gross − Fees** | `trade_logs.logJson.pnlPercent` = `grossPnlPercent` − `feePercent` | All from `trade_logs.logJson` | `storedNetPnl` must equal `storedGrossPnl - computedFeePercent` | **±0.05%** | **CRITICAL** |
| 3.5 | **Dollar P&L Consistency** | `trade_logs.logJson.pnlDollar` = `capital × (pnlPercent / 100)` | `trade_logs.logJson.capitalAtEntry`, `trade_logs.logJson.pnlPercent` | `expectedPnlDollar = capitalAtEntry × (pnlPercent / 100)` | **±$0.01** or **±0.1%** (whichever is larger) | **CRITICAL** |
| 3.6 | **Equity Continuity** | Each trade's `equityAfter` = previous trade's `equityAfter` + current `pnlDollar` | Sequential `trade_logs` for a soldier, ordered by `entryTimestamp` | For trade N: `expectedEquityAfter = trade[N-1].equityAfter + trade[N].pnlDollar`. For trade 1: `expectedEquityAfter = soldiers.initialCapital + trade[1].pnlDollar`. | **±$0.01** | **CRITICAL** |
| 3.7 | **Win/Loss Counter** | `soldiers.winningTrades` matches count of trades with `pnlPercent > 0` | `trade_logs` for soldier | `SELECT COUNT(*) FROM trade_logs WHERE soldierId = ? AND pnlPercent > 0` | **Exact match** | **WARNING** |
| 3.8 | **ROI Magnitude Sanity** | No single trade ROI exceeds physically plausible bounds | `trade_logs.pnlPercent`, `soldiers.leverage` | Max plausible single-trade ROI: `leverage × 100%` (full liquidation). Any `|pnlPercent| > leverage × 50%` gets flagged. | `|pnlPercent|` ≤ `leverage × 50%` | **CRITICAL** — This is the SIRENUSDT-class bug detector |

---

## 7. Validation Area 4 — Price & Slippage

### Purpose
Verify entry/exit fill prices match signal log prices within acceptable slippage bounds, and that slippage simulation is realistic.

### Checks

| # | Check | What Is Validated | Ground-Truth Source | How "True" Value Is Calculated | Tolerance | Severity |
|---|-------|-------------------|---------------------|-------------------------------|-----------|----------|
| 4.1 | **Entry Price vs Signal Price** | `trade_logs.logJson.entryPrice` ≈ `trade_logs.logJson.entrySignalPrice` | `trade_logs.logJson` | `slippage = |entryPrice - entrySignalPrice| / entrySignalPrice × 100` | **≤ 1.5%** slippage. Paper mode: **≤ 0.05%** (simulated range is 0.01–0.05%). | **CRITICAL** if > 1.5%; **WARNING** if > 0.5% |
| 4.2 | **Exit Price vs Signal Price** | `trade_logs.logJson.exitPrice` ≈ `trade_logs.logJson.exitSignalPrice` | `trade_logs.logJson` | Same formula as 4.1 for exit side | **≤ 1.5%** | **CRITICAL** if > 1.5%; **WARNING** if > 0.5% |
| 4.3 | **Slippage Direction** | Paper slippage is unfavorable (entry: worse fill; exit: worse fill) | `trade_logs.logJson` | Long entry: `fillPrice ≥ signalPrice` (paid more). Long exit: `fillPrice ≤ signalPrice` (received less). Short: inverse. | **Correct direction required** | **WARNING** |
| 4.4 | **Fill Price vs Candle Range** | Fill price falls within the OHLC range of the entry/exit candle | `trade_logs.logJson.entryPrice` + `candles` table at `entryCandleTimestamp` | Fetch candle at timestamp. Verify `candle.low ≤ fillPrice ≤ candle.high`. | **Must be within candle range** | **CRITICAL** |
| 4.5 | **SL/TP Fill Price** | When exit reason is `HARD_SL` or `TAKE_PROFIT`, exit price matches the SL/TP level | `trade_logs.logJson.exitPrice`, `signal_logs.logJson.data.slValue` / `tpValue` | For SL exit: `exitPrice ≈ slValue`. For TP exit: `exitPrice ≈ tpValue`. | **±0.5%** of the SL/TP price | **WARNING** |

---

## 8. Validation Area 5 — Data Provenance

### Purpose
Establish a full audit trail: which candles → which indicators → which signal → which trade. Every trade must be traceable back to its originating data.

### Checks

| # | Check | What Is Validated | Ground-Truth Source | How "True" Value Is Calculated | Tolerance | Severity |
|---|-------|-------------------|---------------------|-------------------------------|-----------|----------|
| 5.1 | **Trade → Signal Link** | Every closed trade has a corresponding signal log entry at its `entryCandleTimestamp` | `trade_logs.logJson.entryCandleTimestamp` → `signal_logs.candleTimestamp` WHERE `soldierId` matches | `SELECT 1 FROM signal_logs WHERE soldierId = ? AND candleTimestamp = ?` | **Must exist** (1:1 mapping) | **CRITICAL** |
| 5.2 | **Signal → Candle Link** | Every signal log entry has corresponding candle(s) in the `candles` table at its timestamp | `signal_logs.candleTimestamp` → `candles.timestamp` for soldier's TFs | For each TF in the soldier's `tfCombination`: verify a candle exists at or before the signal timestamp (aligned to TF boundary). | **Must exist** for check-interval TF. **Should exist** for each HTF. | **CRITICAL** for check-interval; **WARNING** for HTF |
| 5.3 | **Candle → Indicator Chain** | The indicator values in a signal log are reproducible from the candle chain | Candles preceding signal timestamp + indicator functions | Fetch candles → run `calculateSmoothedHA` + `calculateMACD` → compare output to signal log values. (This overlaps with Area 2 but is expressed as a lineage assertion.) | Same as Area 2 tolerances | **CRITICAL** |
| 5.4 | **Strategy Config at Trade Time** | The strategy settings active when a trade was opened match the trade's `strategySnapshot` | `soldier_strategy_history` table, `trade_logs.logJson.strategySnapshot` | Find the strategy history entry active at `trade.entryTimestamp`. Compare key fields. | **Exact match** for: `maType`, `fast`, `slow`, `smoothingLength`, `useMacdFilter` | **WARNING** |
| 5.5 | **Exit Signal Exists** | Every closed trade has a signal log entry at or near its `exitCandleTimestamp` with an EXIT action | `trade_logs` → `signal_logs` | `SELECT 1 FROM signal_logs WHERE soldierId = ? AND candleTimestamp = ? AND action LIKE 'EXIT%'` | Must exist within ±1 candle interval of exit timestamp | **WARNING** |

---

## 9. Validation Area 6 — Anomaly Detection

### Purpose
Detect statistical outliers and symbol-specific anomalies that indicate systemic bugs (like the SIRENUSDT 10× ROI issue).

### Checks

| # | Check | What Is Validated | Ground-Truth Source | How "True" Value Is Calculated | Tolerance | Severity |
|---|-------|-------------------|---------------------|-------------------------------|-----------|----------|
| 6.1 | **ROI Outlier Detection** | Flag trades where ROI deviates >3σ from the per-soldier mean | `trade_logs.pnlPercent` per soldier | Calculate mean and stddev of all closed trades for the soldier. Flag any trade where `|pnlPercent - mean| > 3 × stddev`. | Beyond 3σ = outlier | **CRITICAL** |
| 6.2 | **Cross-Symbol Peer Comparison** | Flag symbols where average ROI or loss magnitude is >3× the fleet average | `trade_logs` grouped by symbol | For each symbol: `avgRoi = AVG(pnlPercent)`. Fleet average: `AVG(avgRoi)`. Flag if `|symbolAvgRoi| > 3 × fleetAvgRoi`. | Beyond 3× fleet average | **WARNING** |
| 6.3 | **Excessive Consecutive Losses** | Flag if a soldier has >5 consecutive losses (possible stuck/buggy state) | `trade_logs` ordered by `entryTimestamp` | Walk trade sequence. Count consecutive `pnlPercent < 0`. If count > 5 → flag. | >5 consecutive | **WARNING** |
| 6.4 | **Ghost Trades** | Trades that exist in `trade_logs` but have no corresponding soldier | `trade_logs.soldierId` → `soldiers.id` | `SELECT * FROM trade_logs WHERE soldierId NOT IN (SELECT id FROM soldiers) AND soldierId IS NOT NULL` | **Zero ghost trades** (excluding `NULL` soldierId from deleted soldiers) | **WARNING** |
| 6.5 | **Orphaned Signals** | Signal log entries for soldiers that no longer exist | `signal_logs.soldierId` → `soldiers.id` | `SELECT DISTINCT soldierId FROM signal_logs WHERE soldierId NOT IN (SELECT id FROM soldiers)` | **Zero orphans** (cascade delete should prevent) | **WARNING** |
| 6.6 | **Fee Anomaly** | Fees that are disproportionate to position size | `trade_logs.logJson.totalFees`, `trade_logs.logJson.positionSize` | `feeRatio = totalFees / positionSize`. Expected: ~0.0008 (0.04% × 2 sides). Flag if `feeRatio > 0.005` (5×). | feeRatio ≤ 0.005 | **WARNING** |
| 6.7 | **Leverage Mismatch** | Trade uses different leverage than configured | `trade_logs.logJson.leverage` vs. `soldiers.leverage` | Compare at time of trade. Account for any profile changes. | **Exact match** | **CRITICAL** |

---

## 10. Output Format & Storage

### 10.1 New Database Table: `inspector_findings`

```sql
CREATE TABLE IF NOT EXISTS inspector_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  
  -- Context
  runId TEXT NOT NULL,                    -- UUID grouping all findings from one run
  timestamp TEXT NOT NULL,                -- ISO 8601 when finding was created
  
  -- Target
  soldierId TEXT,                         -- NULL for system-wide findings
  symbol TEXT,                            -- Symbol involved
  tradeId INTEGER,                        -- trade_logs.tradeId (if applicable)
  signalLogId INTEGER,                    -- signal_logs.id (if applicable)
  candleTimestamp INTEGER,                -- Candle timestamp involved (if applicable)
  
  -- Finding
  area TEXT NOT NULL,                     -- 'CANDLE', 'SIGNAL', 'TRADE', 'PRICE', 'PROVENANCE', 'ANOMALY'
  checkId TEXT NOT NULL,                  -- e.g., '1.1', '3.8', '6.1'
  issueType TEXT NOT NULL,                -- e.g., 'MISSING_CANDLE', 'ROI_MISMATCH', 'HA_CALC_ERROR'
  severity TEXT NOT NULL CHECK(severity IN ('CRITICAL', 'WARNING')),
  
  -- Evidence
  expectedValue TEXT,                     -- Stringified expected value
  actualValue TEXT,                       -- Stringified actual value
  discrepancyPercent REAL,                -- Percentage difference (NULL if not numeric)
  evidence TEXT NOT NULL,                 -- JSON blob with full context / root cause evidence
  
  -- Status
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE')),
  resolvedAt TEXT,
  resolvedBy TEXT,
  notes TEXT,
  
  createdAt TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Indexes for fast lookups
CREATE INDEX IF NOT EXISTS idx_findings_runId ON inspector_findings(runId);
CREATE INDEX IF NOT EXISTS idx_findings_soldierId ON inspector_findings(soldierId);
CREATE INDEX IF NOT EXISTS idx_findings_symbol ON inspector_findings(symbol);
CREATE INDEX IF NOT EXISTS idx_findings_severity ON inspector_findings(severity);
CREATE INDEX IF NOT EXISTS idx_findings_issueType ON inspector_findings(issueType);
CREATE INDEX IF NOT EXISTS idx_findings_status ON inspector_findings(status);
```

### 10.2 Inspector Run Summary Table

```sql
CREATE TABLE IF NOT EXISTS inspector_runs (
  id TEXT PRIMARY KEY,                    -- UUID
  startedAt TEXT NOT NULL,
  completedAt TEXT,
  trigger TEXT NOT NULL,                  -- 'manual', 'scheduled', 'post_trade'
  soldiersInspected INTEGER NOT NULL DEFAULT 0,
  tradesInspected INTEGER NOT NULL DEFAULT 0,
  signalsInspected INTEGER NOT NULL DEFAULT 0,
  candlesInspected INTEGER NOT NULL DEFAULT 0,
  findingsTotal INTEGER NOT NULL DEFAULT 0,
  findingsCritical INTEGER NOT NULL DEFAULT 0,
  findingsWarning INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  error TEXT,
  durationMs INTEGER
);
```

### 10.3 Example Finding (JSON representation)

```json
{
  "id": 1,
  "runId": "insp_20260212_140000_abc123",
  "timestamp": "2026-02-12T14:00:00Z",
  "soldierId": "26_39_PP",
  "symbol": "SIRENUSDT",
  "tradeId": 5,
  "signalLogId": null,
  "candleTimestamp": null,
  "area": "TRADE",
  "checkId": "3.8",
  "issueType": "ROI_MAGNITUDE_EXCEEDED",
  "severity": "CRITICAL",
  "expectedValue": "-6.02",
  "actualValue": "-59.71",
  "discrepancyPercent": 892.0,
  "evidence": {
    "description": "Trade ROI magnitude (59.71%) exceeds max plausible bound (leverage × 50% = 15%)",
    "entryPrice": 0.1229,
    "exitPrice": 0.1253,
    "direction": "short",
    "leverage": 3,
    "capital": 100,
    "expectedGrossPnl": -1.95,
    "expectedGrossPnlLeveraged": -5.85,
    "expectedFeeImpact": -0.17,
    "expectedNetPnl": -6.02,
    "recordedNetPnl": -59.71,
    "discrepancyFactor": 9.92,
    "rootCause": "Suspected: leverage applied multiple times, or capital/positionSize mismatch in P&L formula"
  },
  "status": "OPEN",
  "createdAt": "2026-02-13T05:00:00Z"
}
```

### 10.4 Example: Missing Candle Finding

```json
{
  "id": 2,
  "runId": "insp_20260212_140000_abc123",
  "timestamp": "2026-02-12T14:00:00Z",
  "soldierId": "aave_soldier_01",
  "symbol": "AAVEUSDT",
  "tradeId": null,
  "signalLogId": null,
  "candleTimestamp": 1707746400000,
  "area": "CANDLE",
  "checkId": "1.1",
  "issueType": "MISSING_CANDLE",
  "severity": "CRITICAL",
  "expectedValue": "Candle at 2026-02-12T13:30:00Z",
  "actualValue": "null",
  "discrepancyPercent": null,
  "evidence": {
    "description": "Missing 15m candle at 13:30 UTC in check-interval stream",
    "timeframe": "15m",
    "previousCandle": "2026-02-12T13:15:00Z",
    "nextCandle": "2026-02-12T13:45:00Z",
    "gapDurationMs": 1800000,
    "gapCandleCount": 1,
    "impactedSignals": ["sig_12345", "sig_12346"],
    "gapRecoveryRan": true,
    "gapRecoveryResult": "COMPLETED (claimed success but candle still missing)"
  },
  "status": "OPEN",
  "createdAt": "2026-02-13T05:00:00Z"
}
```

### 10.5 Example: HA Calculation Error

```json
{
  "id": 3,
  "runId": "insp_20260212_140000_abc123",
  "timestamp": "2026-02-12T14:00:00Z",
  "soldierId": "26_39_PP",
  "symbol": "SIRENUSDT",
  "tradeId": null,
  "signalLogId": 8842,
  "candleTimestamp": 1707746400000,
  "area": "SIGNAL",
  "checkId": "2.1",
  "issueType": "HA_CALC_ERROR",
  "severity": "CRITICAL",
  "expectedValue": "{ haOpen: 0.1231, haClose: 0.1228 }",
  "actualValue": "{ haOpen: 0.1245, haClose: 0.1240 }",
  "discrepancyPercent": 1.14,
  "evidence": {
    "description": "Recalculated HA values from raw candles differ from signal log by >0.1%",
    "timeframe": "1h",
    "smoothingLength": 5,
    "candlesUsedForRecalculation": 35,
    "recalculatedHaOpen": 0.1231,
    "recalculatedHaClose": 0.1228,
    "storedHaOpen": 0.1245,
    "storedHaClose": 0.1240,
    "possibleCause": "Missing or altered candles in warm-up window; or indicator state carried from previous session differs"
  },
  "status": "OPEN",
  "createdAt": "2026-02-13T05:00:00Z"
}
```

---

## 11. Alerting Mechanism

### 11.1 Dashboard Tab: "Inspector"

A new tab in the webapp dashboard showing:

| Section | Content |
|---------|---------|
| **Run History** | Table of `inspector_runs` — timestamp, trigger, soldiers inspected, findings count (critical/warning), duration, status |
| **Active Findings** | Filterable table of `inspector_findings` where `status = 'OPEN'`. Columns: timestamp, symbol, soldier, issue type, severity, expected vs actual, evidence summary. Click to expand full evidence JSON. |
| **Summary Cards** | Total open critical, total open warnings, last run timestamp, next scheduled run |
| **Per-Soldier Health** | Green/yellow/red badge per soldier. Green = 0 open findings. Yellow = warnings only. Red = any critical. |

### 11.2 Telegram Alerts (for CRITICAL findings)

When a **CRITICAL** finding is created:

```
🚨 MACO INTEGRITY ALERT 🚨

Symbol: SIRENUSDT
Soldier: 26_39_PP
Issue: ROI_MAGNITUDE_EXCEEDED (Check 3.8)
Expected: -6.02%  |  Actual: -59.71%
Discrepancy: 9.92×

Evidence: Trade ROI 10× larger than expected from 
entry/exit prices. Suspected leverage or fee bug.

Run: insp_20260212_140000_abc123
Time: 2026-02-12 14:00 UTC
```

Configuration:
- Telegram bot token + chat ID stored in `accountConfig.json` (existing pattern)
- Only **CRITICAL** findings trigger Telegram (configurable)
- Rate-limited to max 10 alerts per run to avoid spam

### 11.3 Daily Summary Report

A scheduled summary (default: 08:00 UTC daily) posted to Telegram:

```
📊 MACO Integrity Daily Summary — 2026-02-12

✅ Soldiers Inspected: 12
✅ Trades Inspected: 47
✅ Signals Inspected: 1,204

🔴 Critical Findings: 3 (2 new)
🟡 Warnings: 8 (1 new)

Top Issues:
1. SIRENUSDT — ROI_MAGNITUDE_EXCEEDED (Trade #5)
2. AAVEUSDT — MISSING_CANDLE (15m @ 13:30)
3. SIRENUSDT — HA_CALC_ERROR (1h signal #8842)

Next run: 2026-02-12 22:00 UTC
```

### 11.4 API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/inspector/run` | Trigger a full inspection run. Optional body: `{ soldierId?: string }` to inspect single soldier. |
| `GET` | `/api/inspector/runs` | List recent runs with summary stats. Query params: `limit`, `offset`. |
| `GET` | `/api/inspector/findings` | List findings. Query params: `runId`, `soldierId`, `symbol`, `severity`, `status`, `area`, `limit`, `offset`. |
| `PATCH` | `/api/inspector/findings/:id` | Update finding status. Body: `{ status: 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE', notes?: string }` |
| `GET` | `/api/inspector/health` | Per-soldier health summary (green/yellow/red). |

---

## 12. Open Questions

These must be resolved before implementation begins:

| # | Question | Context | Impact |
|---|----------|---------|--------|
| **Q1** | **Is the "true" HA close stored in `signal_logs.logJson.data.ha1h.close`, or must it always be recalculated from raw candles?** | In live trading, the HA is computed from an incremental `HTFBarBuilder` state (forming bars), which may differ from a full recalculation from all closed candles. | Determines whether a mismatch between stored and recalculated HA is a "real bug" or an expected divergence from incremental vs. batch calculation. **Recommendation:** Recalculated from candles is ground truth; stored value is "as-used". Flag discrepancies but include a `calculationMode` field noting incremental vs. batch. |
| **Q2** | **Should the Inspector validate backtest trades (`source = 'BT'`) or only live/paper trades (`source = 'LIVE' | 'PAPER'`)?** | Backtest trades use a different P&L formula path (in `ConfluenceBacktestEngine.ts`) with `totalCostPct = (feesPct + slippagePct) × 2`. | If yes, need separate validation rules for BT trades. **Recommendation:** Phase 1 = LIVE + PAPER only. Phase 2 = BT. |
| **Q3** | **What is the desired inspection frequency?** | Options: after every trade exit, every 8h, daily, or manual-only. | Affects DB write volume and CPU load. **Recommendation:** Every 8h scheduled + on-demand via API. Post-trade inspection optional (configurable per soldier). |
| **Q4** | **Should the Inspector have write access to `inspector_findings` only, or should it also be able to mark trades/signals as "audited"?** | Adding an `audited` flag to existing tables would require schema changes. | **Recommendation:** Read-only on existing tables. Write only to `inspector_findings` and `inspector_runs`. |
| **Q5** | **For candle continuity (Check 1.1), should we validate against exchange-fetched candles, or only locally stored candles?** | Fetching from exchange provides true ground truth but requires API calls. Local-only is faster but can't detect "candles we never fetched". | **Recommendation:** Phase 1 = local only. Phase 2 = optional exchange verification for flagged gaps. |
| **Q6** | **Telegram alerting: reuse existing bot, or create a dedicated Inspector bot?** | Existing Telegram integration may exist in account config. | Need to confirm if Telegram credentials already exist in `accountConfig.json`. |

---

## 13. Constraints & Non-Functional Requirements

| Constraint | Description |
|------------|-------------|
| **Read-Only** | Inspector MUST NOT modify `candles`, `signal_logs`, `trade_logs`, or `soldiers` tables. Writes only to `inspector_findings` and `inspector_runs`. |
| **Asynchronous** | Inspector runs in a background async context. It MUST NOT block the main trading loop, candle processing, or signal evaluation. |
| **Non-Intrusive** | No changes to existing trading, signal, or backtest code paths. Inspector is a separate module that reads existing data. |
| **Parity** | All math validations MUST use the exact same functions used in production (`calculateSmoothedHA`, `calculateMACD`, `ema`). No reimplementation. |
| **Idempotent** | Running the Inspector twice on the same data produces the same findings (deduplication by `checkId + soldierId + tradeId/signalLogId + candleTimestamp`). |
| **Performance** | Full fleet inspection should complete in < 60 seconds for up to 50 soldiers with 5,000 signal log entries each. Individual soldier inspection < 5 seconds. |
| **Evidence-Based** | Every finding MUST include machine-readable evidence (JSON) with enough context to diagnose the root cause without manual DB queries. |
| **Actionable** | No vague warnings. Every finding specifies: what's wrong, what was expected, what was found, and a hypothesis for root cause. |

---

## Appendix A: Issue Type Catalog

| Issue Type | Area | Severity | Description |
|------------|------|----------|-------------|
| `MISSING_CANDLE` | CANDLE | CRITICAL | Gap in check-interval candle stream |
| `INCOMPLETE_HTF_BAR` | CANDLE | CRITICAL | HTF bar missing base-TF candles |
| `INSUFFICIENT_WARMUP` | CANDLE | CRITICAL | Not enough candles before first signal for valid indicators |
| `MISALIGNED_TIMESTAMP` | CANDLE | WARNING | Candle timestamp not aligned to TF boundary |
| `DUPLICATE_CANDLE` | CANDLE | WARNING | Multiple candles for same symbol+TF+timestamp |
| `HA_CALC_ERROR` | SIGNAL | CRITICAL | Smoothed HA open/close differs from recalculation |
| `HA_COLOR_MISMATCH` | SIGNAL | CRITICAL | Stored green/red doesn't match recalculated direction |
| `MACD_CALC_ERROR` | SIGNAL | WARNING | MACD histogram value differs from recalculation |
| `MACD_DIRECTION_MISMATCH` | SIGNAL | CRITICAL | Stored rising/declining doesn't match recalculation |
| `CONFLUENCE_STATE_INVALID` | SIGNAL | CRITICAL | Logged action contradicts logged TF states |
| `SMOOTHING_LENGTH_MISMATCH` | SIGNAL | WARNING | Signal log smoothing ≠ soldier config at that time |
| `ROI_MISMATCH` | TRADE | CRITICAL | Net P&L doesn't match formula from entry/exit prices |
| `ROI_MAGNITUDE_EXCEEDED` | TRADE | CRITICAL | Single trade ROI exceeds plausible bounds |
| `LEVERAGE_MISAPPLIED` | TRADE | CRITICAL | Gross P&L ÷ leverage ≠ raw price change |
| `FEE_CALC_ERROR` | TRADE | WARNING | Fees don't match 0.04% × 2 × positionSize |
| `NET_PNL_FORMULA_ERROR` | TRADE | CRITICAL | netPnl ≠ grossPnl − fees |
| `DOLLAR_PNL_MISMATCH` | TRADE | CRITICAL | Dollar P&L ≠ capital × (percent / 100) |
| `EQUITY_DISCONTINUITY` | TRADE | CRITICAL | Equity after trade ≠ previous equity + P&L |
| `WIN_COUNT_MISMATCH` | TRADE | WARNING | Soldier winningTrades ≠ actual positive trades |
| `EXCESSIVE_SLIPPAGE` | PRICE | CRITICAL | Fill price deviates >1.5% from signal price |
| `WRONG_SLIPPAGE_DIRECTION` | PRICE | WARNING | Paper slippage favors trader instead of penalizing |
| `FILL_OUTSIDE_CANDLE` | PRICE | CRITICAL | Fill price outside candle OHLC range |
| `SL_TP_FILL_MISMATCH` | PRICE | WARNING | SL/TP exit price doesn't match configured level |
| `MISSING_ENTRY_SIGNAL` | PROVENANCE | CRITICAL | Trade has no matching signal log at entry timestamp |
| `MISSING_CANDLE_FOR_SIGNAL` | PROVENANCE | CRITICAL | Signal log has no matching candle |
| `STRATEGY_CONFIG_MISMATCH` | PROVENANCE | WARNING | Trade's strategy snapshot ≠ active config at that time |
| `MISSING_EXIT_SIGNAL` | PROVENANCE | WARNING | Closed trade has no EXIT signal log entry |
| `ROI_OUTLIER` | ANOMALY | CRITICAL | Trade ROI > 3σ from soldier mean |
| `SYMBOL_PEER_OUTLIER` | ANOMALY | WARNING | Symbol average ROI > 3× fleet average |
| `CONSECUTIVE_LOSSES` | ANOMALY | WARNING | >5 consecutive losing trades |
| `GHOST_TRADE` | ANOMALY | WARNING | Trade references non-existent soldier |
| `ORPHANED_SIGNAL` | ANOMALY | WARNING | Signal log for deleted soldier |
| `FEE_ANOMALY` | ANOMALY | WARNING | Fee ratio > 5× expected |
| `LEVERAGE_MISMATCH` | ANOMALY | CRITICAL | Trade leverage ≠ soldier configured leverage |

---

**END OF SPECIFICATION**

*This document must be reviewed and approved by the Product Owner before any implementation begins.*
