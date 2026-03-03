# PulseHunter V1 Verification Guide

## Status: ✅ Backend Complete

### Create Soldier (Port 9000)
```bash
curl -X POST http://localhost:9000/api/soldiers/pulsehunter/create \
  -H "Content-Type: application/json" \
  -d '{"symbol":"BTCUSDT","profileId":"volatile","capital":1000,"mode":"paper"}'
```

### Fetch Decision Packets
```bash
curl http://localhost:9000/api/soldiers/{soldierId}/ph-packets?limit=10
```

### Verify Warmup SKIP
Test with insufficient candles - should emit SKIP with reasonCodes: ["WARMUP_INSUFFICIENT"]

### Verify Trade Linkage
Check tradeLog entries have traceId matching DecisionPackets

## Features Implemented
- Full evaluator (warmup, regime, bias, pulse)
- Paper execution with traceId
- Emergency + soft exits
- Database persistence

## Next: UI Signal Log + Trade Log tabs
