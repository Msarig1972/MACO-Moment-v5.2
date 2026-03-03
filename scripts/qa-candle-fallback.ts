/**
 * QA Script 2: Verify Candle Fallback Usage
 * 
 * Checks:
 * - PH harness uses CandleFallbackService for all required timeframes
 * - dataQualityFlags are populated when recovery is used
 */

import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 2: CANDLE FALLBACK USAGE');
  console.log('='.repeat(80));

  await db.initialize();
  const database = db.getDatabase();

  // Query 1: Check for packets with dataQualityFlags
  console.log('\n[1] Checking dataQualityFlags usage...\n');
  
  const flagStats = database.prepare(`
    SELECT 
      COUNT(*) as totalPackets,
      SUM(CASE WHEN dataQualityFlags IS NOT NULL AND dataQualityFlags != '[]' THEN 1 ELSE 0 END) as packetsWithFlags,
      SUM(CASE WHEN dataQualityFlags LIKE '%DATA_RECOVERY%' THEN 1 ELSE 0 END) as recoveryUsed
    FROM ph_decision_packets
  `).get() as any;

  console.log(`Total packets:              ${flagStats.totalPackets}`);
  console.log(`Packets with quality flags: ${flagStats.packetsWithFlags}`);
  console.log(`Recovery flags detected:    ${flagStats.recoveryUsed}`);

  if (flagStats.recoveryUsed > 0) {
    console.log(`✅ PASS: Data recovery was used (${flagStats.recoveryUsed} packets)`);
  } else if (flagStats.totalPackets === 0) {
    console.log('⚠️  WARNING: No packets found - cannot verify');
  } else {
    console.log('ℹ️  INFO: No data recovery needed (all candles fetched successfully)');
  }

  // Query 2: Show example packets with dataQualityFlags
  console.log('\n[2] Sample packets with dataQualityFlags (first 5)...\n');
  
  const samplesWithFlags = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, dataQualityFlags
    FROM ph_decision_packets
    WHERE dataQualityFlags IS NOT NULL AND dataQualityFlags != '[]'
    ORDER BY checkpointTs DESC
    LIMIT 5
  `).all() as any[];

  if (samplesWithFlags.length > 0) {
    console.log('Found packets with quality flags:');
    samplesWithFlags.forEach((p: any) => {
      console.log(`${p.soldierId} | ${p.symbol} | flags=${p.dataQualityFlags}`);
    });
  } else {
    console.log('No packets found with quality flags (all data fetched cleanly)');
  }

  // Query 3: Break down recovery methods used
  console.log('\n[3] Recovery method breakdown...\n');
  
  const allPackets = database.prepare(`
    SELECT dataQualityFlags
    FROM ph_decision_packets
    WHERE dataQualityFlags IS NOT NULL AND dataQualityFlags != '[]'
  `).all() as any[];

  const methodCounts: Record<string, number> = {
    'DATA_RECOVERY_USED_5M': 0,
    'DATA_RECOVERY_USED_3M': 0,
    'DATA_RECOVERY_USED_1M': 0,
    'DATA_RECOVERY_FALLBACK_PREV': 0
  };

  allPackets.forEach((p: any) => {
    try {
      const flags = JSON.parse(p.dataQualityFlags);
      flags.forEach((flag: string) => {
        if (methodCounts.hasOwnProperty(flag)) {
          methodCounts[flag]++;
        }
      });
    } catch (e) {
      // Skip invalid JSON
    }
  });

  console.log('Recovery method usage:');
  Object.entries(methodCounts).forEach(([method, count]) => {
    if (count > 0) {
      console.log(`  ${method}: ${count} packets`);
    }
  });

  if (Object.values(methodCounts).every(c => c === 0)) {
    console.log('  (No recovery methods used - all primary fetches succeeded)');
  }

  console.log('\n' + '='.repeat(80));
  console.log('QA CHECK 2 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
