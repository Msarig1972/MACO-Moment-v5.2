# Central Signal Engine Implementation

## Overview
The Central Signal Engine is a new module that runs global optimization once per cycle for all Top N coins, monitors live signals, and emits trade signals respecting exclusivity and cooldown rules.

## Architecture

### Core Components

#### 1. SignalEngine Module (`src/trading/SignalEngine.ts`)
- **Purpose**: Central coordinator for optimization and signal generation
- **Key Features**:
  - Runs Phase 1 + Phase 2 optimization once per coin (not per soldier)
  - Stores champions in coin-indexed map
  - Monitors live MA crossovers for all Top N coins
  - Emits signals with exclusivity checking
  - Respects 4-hour cooldown (bypassed for reversals)

#### 2. SignalEnginePanel UI (`webapp/src/components/SignalEnginePanel.tsx`)
- **Purpose**: Visual control and monitoring interface
- **Features**:
  - Shows last optimization time
  - Displays active coins and champion count
  - "Re-Optimize Now" button for manual trigger
  - Real-time signal display
  - WebSocket integration for live updates

#### 3. Server Integration (`src/server.ts`)
- **API Endpoints**:
  - `GET /api/signal-engine/status` - Get current engine status
  - `POST /api/signal-engine/optimize` - Trigger manual optimization
- **Event Handling**:
  - Listens for signals from engine
  - Routes signals to FIFO soldier assignment
  - Broadcasts updates to UI via WebSocket

## Configuration

The Signal Engine reads all settings from `strategyConfig.json`:

```typescript
interface SignalEngineConfig {
  topN: number;                    // Number of top gainers to monitor
  timeframes: string[];            // e.g., ['5m', '15m']
  periods: {
    fast: number[];               // e.g., [5, 10, 20]
    slow: number[];               // e.g., [20, 50, 100]
  };
  maTypes: string[];              // e.g., ['EMA', 'SMA']
  riskControls: {
    slMultiplier: number;         // Stop loss multiplier (e.g., 2.0)
    tpMultiplier: number;         // Take profit multiplier (e.g., 3.0)
    exitMode: 'OCO_Only' | 'OCO_Plus_MA';
    useADX: boolean;              // ADX filter enabled
    adxThreshold: number;         // ADX threshold (e.g., 25)
  };
  marketType: 'futures' | 'spot';
  leverage: number;
  backtestPeriod: string;         // e.g., '7D'
  minVolume24h: number;           // Minimum volume filter
}
```

## Signal Flow

```
1. Optimization Phase (runs every hour or manually)
   ├─ Scan for Top N gainers
   ├─ For each coin:
   │   ├─ Run Phase 1: Find best MA combo
   │   ├─ Run Phase 2: Add risk controls
   │   └─ Store champion if passes stability gate (45% win rate, 10+ trades)
   └─ Update champions map

2. Monitoring Phase (runs every minute)
   ├─ For each Top N coin:
   │   ├─ Skip if soldier active on coin (exclusivity)
   │   ├─ Skip if within 4h cooldown (unless reversal)
   │   ├─ Fetch live candles
   │   ├─ Calculate MAs using champion settings
   │   ├─ Check for crossover
   │   ├─ Apply ADX filter if enabled
   │   └─ Emit signal if all conditions met
   └─ Continue monitoring

3. Signal Processing (FIFO assignment)
   ├─ Signal received by server
   ├─ Check exclusivity
   ├─ Find oldest idle soldier
   ├─ Assign coin to soldier
   ├─ Load champion configuration
   └─ Enter position
```

## Signal Format

```typescript
interface TradeSignal {
  coin: string;                    // e.g., "SOL/USDT"
  direction: 'long' | 'short';
  price: number;
  timestamp: number;
  champion: {
    maType: string;
    fast: number;
    slow: number;
    timeframe: string;
    slMult: number;
    tpMult: number;
    exitMode: 'OCO_Only' | 'OCO_Plus_MA';
    adxEnabled: boolean;
  };
  indicators: {
    fastMA: number;
    slowMA: number;
    atr: number;
    adx?: number;
  };
  isReversal: boolean;
}
```

## Guardrails

### 1. Exclusivity
- Only 1 soldier per coin at any time
- Enforced by checking `activeSoldiers` set before emitting signals

### 2. Cooldown
- 4-hour cooldown between trades on same coin
- Tracked via `lastSignalTime` map
- Bypassed for reversal signals

### 3. Stability Gate
- Champions must have:
  - Win rate >= 45%
  - Total trades >= 10
- Failed champions are discarded

### 4. Thread Safety
- Only one optimization runs at a time (`isOptimizing` flag)
- Signals processed sequentially

## UI Integration

### Adding to SoldierOps Component

```tsx
import { SignalEnginePanel } from './SignalEnginePanel'

// In render:
<div className="space-y-4">
  <StrategyConfigPanel />
  <SignalEnginePanel />  {/* Add below config panel */}
  <SoldierOpsCard />
</div>
```

### WebSocket Events

The Signal Engine broadcasts these events:

- `signal-engine-update` - Status updates
- `optimizationComplete` - After optimization finishes
- `signal` - New trade signal emitted

## API Usage

### Get Status
```javascript
fetch('/api/signal-engine/status')
  .then(res => res.json())
  .then(status => {
    console.log('Champions:', status.champions)
    console.log('Top Gainers:', status.topGainers)
    console.log('Signal Count:', status.signalCount)
  })
```

### Trigger Optimization
```javascript
fetch('/api/signal-engine/optimize', { 
  method: 'POST' 
})
  .then(res => res.json())
  .then(data => {
    console.log('Optimization started')
  })
```

## Benefits

1. **Efficiency**: One optimization per coin (not per soldier)
2. **Scalability**: Monitors all Top N simultaneously  
3. **Fairness**: FIFO assignment ensures equal opportunity
4. **Safety**: Exclusivity prevents conflicts
5. **Performance**: Champions cached and reused
6. **Flexibility**: Respects all config settings

## Future Enhancements

1. **Champion Persistence**: Save champions to disk for faster startup
2. **Performance Metrics**: Track signal accuracy and profitability
3. **Multi-Exchange**: Support signals from multiple exchanges
4. **Advanced Filters**: Volume surge, momentum indicators
5. **Risk Management**: Position sizing based on Kelly criterion

## Troubleshooting

### Engine Not Starting
- Check if TradingSystem initialized
- Verify exchange connections
- Check logs for initialization errors

### No Signals Generated
- Verify champions exist (run optimization)
- Check if coins have active soldiers
- Verify cooldown periods
- Check ADX filter settings

### Optimization Failing
- Check exchange API limits
- Verify candle data availability
- Check Phase 1/2 optimizer errors
- Ensure sufficient historical data

## Status Indicators

- 🟢 **Engine Active**: Monitoring for signals
- 🔄 **Optimizing**: Running backtest optimization
- 📡 **Signal Emitted**: New trade signal generated
- ⏸️ **Engine Stopped**: Not monitoring

## Dependencies

- Phase1Optimizer: MA combo discovery
- Phase2Optimizer: Risk parameter optimization
- MomentumScannerV2: Top gainer identification
- CandleCache: Historical data storage
- ExchangeManager: Live data feeds
