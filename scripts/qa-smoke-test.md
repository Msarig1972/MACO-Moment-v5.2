# QA Smoke Test Recipe

**Duration:** 2 hours  
**Purpose:** Verify PulseHunter harness Prompt 1-3 implementation with real data

---

## Prerequisites

1. **Environment Variables** (create `.env` file or set in shell):
```bash
# PulseHunter Configuration
PH_RUNNER_COUNT=2                    # Low count to test contention
PH_RUNNER_MAX_GAP_PCT=0.5            # 0.5% max price gap
PH_EXIT_INTENT_PERSIST_THRESHOLD=3   # 3 checkpoints to confirm exit
PH_HARD_SL_PCT=-5                    # -5% hard stop loss
PH_HARD_TP_PCT=10                    # +10% hard take profit
PH_PAPER_FEE_BPS=4                   # 4 bps (0.04%) fees
PH_PAPER_SLIPPAGE_BPS=0              # 0 bps slippage (optional)
PH_DEFAULT_LEVERAGE=3                # 3x leverage

# Binance API (required)
BINANCE_API_KEY=your_api_key
BINANCE_API_SECRET=your_api_secret
```

2. **Database:**
   - Ensure `data/main.db` exists with schema migrated
   - Run `npm run migrate` if needed

---

## Step 1: Clean Slate (Optional)

If you want to start fresh:

```bash
# Backup existing DB
cp data/main.db data/main.db.backup

# Clear PulseHunter tables
sqlite3 data/main.db "DELETE FROM ph_decision_packets;"
sqlite3 data/main.db "DELETE FROM ph_paper_trades;"
sqlite3 data/main.db "DELETE FROM watch_state WHERE strategyMode = 'pulsehunter';"
sqlite3 data/main.db "DELETE FROM attention_events;"
```

---

## Step 2: Run PulseHunter Harness (2 hours)

```bash
# Terminal 1: Start harness
npm run ph:harness:run

# The harness will:
# - Scan top gainers every 5 minutes
# - Evaluate PH signals every 15 minutes (checkpoint)
# - Execute paper trades with runner pool
# - Persist all packets to DB

# Let it run for 2 hours (8 checkpoints = 120 minutes)
```

**What to expect:**
- Console logs showing:
  - `[PulseHunterScanner] Found X top gainers`
  - `[PH-V2] Processing checkpoint...`
  - `[PHRunnerPool] Entry taken/queued/rejected`
  - `[PHPaperExecution] Trade opened/closed`

---

## Step 3: Run QA Verification Scripts

After 2 hours, stop the harness (Ctrl+C) and run:

```bash
# QA Check 1: Checkpoint Truthfulness
npx tsx scripts/qa-checkpoint-truthfulness.ts

# QA Check 2: Candle Fallback Usage
npx tsx scripts/qa-candle-fallback.ts

# QA Check 3: V1.2 Packet Completeness
npx tsx scripts/qa-packet-completeness.ts

# QA Check 4: Exit-Intent Gating
npx tsx scripts/qa-exit-intent-gating.ts

# QA Check 5: Paper Execution Accounting
npx tsx scripts/qa-paper-execution.ts

# QA Check 6: Runner Pool Behavior
npx tsx scripts/qa-runner-pool.ts

# QA Check 7: Export Integrity (after export)
npm run ph:harness:export
npx tsx scripts/qa-export-integrity.ts
```

---

## Step 4: Export and Review

```bash
# Export to CSV
npm run ph:harness:export

# Check exports/ folder
ls -lh exports/$(date +%Y-%m-%d)/

# Expected files:
# - packets.csv
# - packets.ndjson
# - trades.csv
# - daily_summary.csv
# - reason_breakdown.csv
# - data_recovery_usage.csv
```

---

## Expected Outcomes

### ✅ Success Criteria

1. **Checkpoint Truthfulness:**
   - Zero duplicates for (soldierId, symbol, checkpointTs)
   - Unique constraint enforced in DB

2. **Candle Fallback:**
   - `dataQualityFlags` populated when recovery used
   - All candles fetched via CandleFallbackService

3. **Packet Completeness:**
   - All packets have htf.ha4hForming.color/flip
   - All packets have d1.regime, heatScore, effectiveK
   - All packets have decision, reasonCodes, decisionNoteShort

4. **Exit-Intent Gating:**
   - EXIT_INTENT → persists → confirmed → EXIT
   - No instant exits (except hard stops)

5. **Paper Execution:**
   - Manual P&L calculations match stored values
   - Fees correctly applied

6. **Runner Pool:**
   - With PH_RUNNER_COUNT=2, see queued/rejected signals
   - Open positions have assigned runnerId

7. **Export Integrity:**
   - All 6 CSV files present
   - DB counts match CSV row counts

---

## Troubleshooting

### No packets generated
- Check scanner is finding gainers: look for `[PulseHunterScanner] Found X top gainers`
- Check watch_state table: `sqlite3 data/main.db "SELECT * FROM watch_state WHERE strategyMode = 'pulsehunter';"`
- Verify API keys are valid

### Symbol normalization errors
- Look for `binanceusdm does not have market symbol X//Y:Z`
- Bug fix should prevent this - report if it occurs

### No data recovery flags
- Normal if exchange API is stable
- Can force by disabling network briefly

---

## Quick Validation Query

```bash
sqlite3 data/main.db <<EOF
.mode column
.headers on

-- Show packet summary
SELECT 
  COUNT(*) as total_packets,
  COUNT(DISTINCT soldierId) as soldiers,
  MIN(checkpointTs) as first_checkpoint,
  MAX(checkpointTs) as last_checkpoint
FROM ph_decision_packets;

-- Show trade summary  
SELECT 
  COUNT(*) as total_trades,
  SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) as open,
  SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) as closed,
  AVG(realizedPnlPct) as avg_pnl_pct
FROM ph_paper_trades;
EOF
```

---

## Notes

- **2 hours = 8 checkpoints** (15-minute intervals)
- Minimum viable test: **4 checkpoints = 1 hour**
- For exit-intent testing: Need at least one position to form and close
- For runner pool contention: Need simultaneous ENTER signals (more likely with PH_RUNNER_COUNT=1)

---

**End of Smoke Test Recipe**
