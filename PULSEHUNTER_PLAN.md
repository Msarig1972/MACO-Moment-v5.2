# PulseHunter Soldier System - Implementation Plan

## COMPLETED
✅ PHTypes.ts - DecisionPacket schema, enums, reason codes
✅ PHState.ts - Soldier state definitions
✅ Database schema extension (ph_decision_packets, ph_events tables)

## NEXT STEPS (Prioritized MVP)
1. PHEvaluator.ts - Decision engine (regime+bias+pulse)
2. PHScheduler.ts - Run evals on candle close
3. PHExecutor.ts - Paper execution + trade logging
4. Database methods for DecisionPackets
5. SoldierMonitor integration
6. API endpoints (reuse Confluence patterns)
7. UI components (reuse SoldierCard, SoldierDetailsPage tabs)

## KEY DESIGN
- Backend = source of truth (DecisionPackets stored)
- UI renders packets, never recomputes
- Tiered logging: Active=FULL, Radar=EVENTS
- Profiles: volatile(15m) vs majors(1H)
- Two-layer exits: emergency stop + soft invalidation
