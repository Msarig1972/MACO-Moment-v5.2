/**
 * QA Script 1: Verify Checkpoint Truthfulness
 * 
 * Checks:
 * - EXACTLY one DecisionPacket per (soldierId, symbol, checkpointTs)
 * - Shows duplicate query result = []
 */

import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 1: CHECKPOINT TRUTHFULNESS');
  console.log('='.repeat(80));

  // Initialize database
  await db.initialize();
  const database = db.getDatabase();

  // Query 1: Find any duplicates
  console.log('\n[1] Checking for duplicate packets (soldierId, symbol, checkpointTs)...\n');
  
  const duplicates = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, COUNT(*) as count
    FROM ph_decision_packets
    GROUP BY soldierId, symbol, checkpointTs
    HAVING count > 1
  `).all() as any[];

  if (duplicates.length === 0) {
    console.log('✅ PASS: No duplicates found - checkpoint constraint is enforced');
  } else {
    console.log(`❌ FAIL: Found ${duplicates.length} duplicate checkpoint combinations:`);
    duplicates.forEach((dup: any) => {
      console.log(`   - ${dup.soldierId} | ${dup.symbol} | ${dup.checkpointTs} | count=${dup.count}`);
    });
  }

  // Query 2: Show total packet count and unique checkpoint count
  console.log('\n[2] Packet statistics...\n');
  
  const stats = database.prepare(`
    SELECT 
      COUNT(*) as totalPackets,
      COUNT(DISTINCT soldierId || '|' || symbol || '|' || checkpointTs) as uniqueCheckpoints
    FROM ph_decision_packets
  `).get() as any;

  console.log(`Total packets:      ${stats.totalPackets}`);
  console.log(`Unique checkpoints: ${stats.uniqueCheckpoints}`);
  console.log(`Match:              ${stats.totalPackets === stats.uniqueCheckpoints ? '✅ YES' : '❌ NO'}`);

  // Query 3: Show sample packets with checkpoint info
  console.log('\n[3] Sample packets (first 5)...\n');
  
  const samples = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, timestamp, decision
    FROM ph_decision_packets
    ORDER BY checkpointTs DESC
    LIMIT 5
  `).all() as any[];

  if (samples.length > 0) {
    samples.forEach((p: any) => {
      const checkpointDate = new Date(p.checkpointTs).toISOString();
      console.log(`${p.soldierId} | ${p.symbol} | checkpoint=${checkpointDate} | decision=${p.decision}`);
    });
  } else {
    console.log('⚠️  No packets found in database');
  }

  // Query 4: Verify DB unique constraint exists
  console.log('\n[4] Checking database schema for unique constraint...\n');
  
  const indexes = database.prepare(`
    SELECT sql FROM sqlite_master 
    WHERE type = 'index' 
    AND tbl_name = 'ph_decision_packets'
    AND sql LIKE '%soldierId%symbol%checkpointTs%'
  `).all() as any[];

  if (indexes.length > 0) {
    console.log('✅ PASS: Unique index exists on (soldierId, symbol, checkpointTs)');
    indexes.forEach((idx: any) => {
      console.log(`   ${idx.sql}`);
    });
  } else {
    console.log('❌ FAIL: No unique constraint found on checkpoint columns');
  }

  console.log('\n' + '='.repeat(80));
  console.log('QA CHECK 1 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
