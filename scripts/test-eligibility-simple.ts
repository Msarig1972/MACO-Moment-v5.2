/**
 * Simple test to verify eligibility check implementation
 */

import { db } from '../src/database/Database';

async function main() {
  await db.initialize();
  const database = db.getDatabase();

  console.log('PulseHunter Eligibility Check - Implementation Verification');
  console.log('='.repeat(80));
  console.log('');

  // Query recent packets
  const recentPackets = database.prepare(`
    SELECT 
      soldierId,
      symbol,
      decision,
      reasonCodes,
      packetJson,
      datetime(checkpointTs / 1000, 'unixepoch') as checkpointTime
    FROM ph_decision_packets
    ORDER BY checkpointTs DESC
    LIMIT 10
  `).all() as any[];

  console.log(`Total recent packets: ${recentPackets.length}`);
  console.log('');

  if (recentPackets.length === 0) {
    console.log('⚠️  No packets found - run harness first to generate test data');
    console.log('   npx tsx scripts/qa-mini-smoke.ts');
    return;
  }

  // Analyze packets for eligibility features
  let eligibilitySkipCount = 0;
  let youngListingCount = 0;
  let hasAvailableBars = 0;

  console.log('Sample Packets:');
  console.log('-'.repeat(80));

  recentPackets.forEach((p, idx) => {
    const packet = JSON.parse(p.packetJson);
    
    console.log(`\n[${idx + 1}] ${p.symbol} @ ${p.checkpointTime}`);
    console.log(`    Decision: ${p.decision}`);
    
    const reasons = p.reasonCodes.split(',').map((r: string) => r.trim());
    console.log(`    Reasons:  ${reasons.join(', ')}`);
    
    // Check for new eligibility reason codes
    const hasInsufficientHistory = reasons.some((r: string) => 
      r.startsWith('INSUFFICIENT_') && r.endsWith('_HISTORY')
    );
    const hasYoungListing = reasons.includes('YOUNG_LISTING');
    
    if (hasInsufficientHistory) {
      eligibilitySkipCount++;
      console.log(`    🔍 Eligibility skip detected`);
    }
    
    if (hasYoungListing) {
      youngListingCount++;
      console.log(`    🆕 Young listing flag present`);
    }

    // Check for availableBars metadata
    if (packet.availableBars) {
      hasAvailableBars++;
      const bars = packet.availableBars;
      console.log(`    📊 Bars: 15m=${bars['15m']} 1h=${bars['1h']} 4h=${bars['4h']} 1d=${bars['1d']}`);
    }

    // Show decisionNoteShort from packet
    if (packet.decisionNoteShort) {
      console.log(`    Note: ${packet.decisionNoteShort}`);
    }
  });

  console.log('');
  console.log('='.repeat(80));
  console.log('Summary:');
  console.log(`  Eligibility skips:  ${eligibilitySkipCount} / ${recentPackets.length}`);
  console.log(`  Young listing tags: ${youngListingCount} / ${recentPackets.length}`);
  console.log(`  With availableBars: ${hasAvailableBars} / ${recentPackets.length}`);
  console.log('');

  // Reason code breakdown
  console.log('Reason Code Frequency (last 100 packets):');
  console.log('-'.repeat(80));

  const allPackets = database.prepare(`
    SELECT reasonCodes
    FROM ph_decision_packets
    ORDER BY checkpointTs DESC
    LIMIT 100
  `).all() as any[];

  const reasonCounts: Record<string, number> = {};

  allPackets.forEach((row: any) => {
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
    .slice(0, 20);

  sortedReasons.forEach(([reason, count]) => {
    const bar = '█'.repeat(Math.min(40, Math.ceil(count)));
    const isNew = reason.startsWith('INSUFFICIENT_') || 
                  reason === 'YOUNG_LISTING' || 
                  reason === 'INVALID_SYMBOL_FORMAT';
    const marker = isNew ? '🆕' : '  ';
    console.log(`${marker} ${reason.padEnd(35)} ${String(count).padStart(3)} ${bar}`);
  });

  console.log('');
  console.log('✅ Verification complete!');
  console.log('');
  
  // Check if new reason codes are being used
  const hasNewReasons = Object.keys(reasonCounts).some(r => 
    r.startsWith('INSUFFICIENT_') || r === 'YOUNG_LISTING'
  );
  
  if (hasNewReasons) {
    console.log('✅ New eligibility reason codes detected in recent packets');
  } else {
    console.log('⚠️  No new eligibility reason codes found - may need longer run or young listings');
  }
}

main().catch(console.error);
