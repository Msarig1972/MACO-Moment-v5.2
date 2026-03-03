/**
 * Test PulseHunter eligibility check with young listing scenario
 */

import { db } from '../src/database/Database';
import { PHSoldierProcessor } from '../src/trading/pulsehunter/PHSoldierProcessor';
import ccxt from 'ccxt';

async function main() {
  await db.initialize();
  const database = db.getDatabase();

  console.log('Testing PulseHunter Eligibility Check');
  console.log('='.repeat(80));
  console.log('');

  // Create test soldier for a hypothetical young listing
  const testSoldier = {
    id: 'PH_TEST_YOUNG_LISTING',
    symbol: 'NEWCOIN',
    strategyType: 'pulsehunter',
    status: 'active',
    mode: 'paper',
    profileId: 'volatile',
    capital: 1000,
    equity: 1000,
    position: 'flat',
    phState: null
  };

  // Use existing soldier if available
  const existingSoldiers = database.prepare(`
    SELECT id, symbol, strategyType, status, mode
    FROM soldiers
    WHERE strategyType = 'pulsehunter' AND status = 'active'
    LIMIT 1
  `).all() as any[];

  if (existingSoldiers.length > 0) {
    console.log(`Using existing soldier: ${existingSoldiers[0].id} (${existingSoldiers[0].symbol})`);
    console.log('');
    
    // Initialize exchanges
    const futuresExchange = new ccxt.binanceusdm({
      apiKey: process.env.BINANCE_API_KEY || '',
      secret: process.env.BINANCE_API_SECRET || '',
      enableRateLimit: true,
      options: { defaultType: 'future' }
    });

    const spotExchange = new ccxt.binance({
      apiKey: process.env.BINANCE_API_KEY || '',
      secret: process.env.BINANCE_API_SECRET || '',
      enableRateLimit: true
    });

    const processor = new PHSoldierProcessor();
    
    console.log('Processing soldier with eligibility check...');
    console.log('Min bar requirements:');
    console.log(`  15m: ${process.env.PH_MIN_BARS_15M || 100}`);
    console.log(`  1h:  ${process.env.PH_MIN_BARS_1H || 50}`);
    console.log(`  4h:  ${process.env.PH_MIN_BARS_4H || 30}`);
    console.log(`  1d:  ${process.env.PH_MIN_BARS_1D || 20}`);
    console.log('');

    try {
      await processor.process(existingSoldiers[0], futuresExchange, db, {
        spotExchangeClient: spotExchange,
        marketType: 'Futures USD-M'
      });

      console.log('✅ Processing completed without errors');
      console.log('');
    } catch (error: any) {
      console.error('❌ Processing failed:', error.message);
      console.log('');
    }
  } else {
    console.log('⚠️  No active PulseHunter soldiers found');
    console.log('   Create a soldier first or use existing QA soldiers');
    console.log('');
  }

  // Check recent decision packets for eligibility failures
  console.log('Recent Decision Packets (last 5):');
  console.log('-'.repeat(80));

  const recentPackets = database.prepare(`
    SELECT 
      soldierId,
      symbol,
      decision,
      reasonCodes,
      decisionNoteShort,
      packetJson,
      datetime(checkpointTs / 1000, 'unixepoch') as checkpointTime
    FROM ph_decision_packets
    ORDER BY checkpointTs DESC
    LIMIT 5
  `).all() as any[];

  if (recentPackets.length === 0) {
    console.log('No packets found');
  } else {
    recentPackets.forEach((p, idx) => {
      console.log(`\n[${idx + 1}] ${p.symbol} @ ${p.checkpointTime}`);
      console.log(`    Decision: ${p.decision}`);
      console.log(`    Reasons:  ${p.reasonCodes}`);
      console.log(`    Note:     ${p.decisionNoteShort}`);

      // Parse packetJson to show availableBars if present
      try {
        const packet = JSON.parse(p.packetJson);
        if (packet.availableBars) {
          console.log(`    Bars:     15m=${packet.availableBars['15m']} 1h=${packet.availableBars['1h']} 4h=${packet.availableBars['4h']} 1d=${packet.availableBars['1d']}`);
        }
      } catch (e) {
        // Skip
      }
    });
  }

  console.log('');
  console.log('='.repeat(80));

  // Show reason code breakdown
  console.log('\nReason Code Breakdown (last 100 packets):');
  console.log('-'.repeat(80));

  const reasonBreakdown = database.prepare(`
    SELECT reasonCodes, COUNT(*) as count
    FROM ph_decision_packets
    ORDER BY checkpointTs DESC
    LIMIT 100
  `).all() as any[];

  const reasonCounts: Record<string, number> = {};

  reasonBreakdown.forEach((row: any) => {
    const reasons = row.reasonCodes.split(',');
    reasons.forEach((r: string) => {
      const trimmed = r.trim();
      if (trimmed) {
        reasonCounts[trimmed] = (reasonCounts[trimmed] || 0) + 1;
      }
    });
  });

  const sortedReasons = Object.entries(reasonCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);

  sortedReasons.forEach(([reason, count]) => {
    const bar = '█'.repeat(Math.min(50, Math.ceil(count / 2)));
    console.log(`${reason.padEnd(35)} ${String(count).padStart(3)} ${bar}`);
  });

  console.log('');
  console.log('Test complete!');
}

main().catch(console.error);
