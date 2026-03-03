/**
 * QA Script 6: Verify Runner Pool / Queue Behavior
 * 
 * With PH_RUNNER_COUNT low (e.g. 1 or 2), show:
 * - One signal taken, another queued/rejected
 * - queueDepth / runnerId fields in packets.execution
 * - Gap rule behavior
 */

import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 6: RUNNER POOL / QUEUE BEHAVIOR');
  console.log('='.repeat(80));

  await db.initialize();
  const database = db.getDatabase();

  // Check execution fields in packets
  console.log('\n[1] Analyzing execution fields in decision packets...\n');

  const packetsWithExec = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, decision, packetJson
    FROM ph_decision_packets
    WHERE decision LIKE 'ENTER_%'
    ORDER BY checkpointTs DESC
    LIMIT 20
  `).all() as any[];

  if (packetsWithExec.length === 0) {
    console.log('⚠️  No ENTER packets found - no entry signals detected yet\n');
  } else {
    console.log(`Found ${packetsWithExec.length} ENTER packets:\n`);

    let takenCount = 0;
    let queuedCount = 0;
    let rejectedCount = 0;
    let withRunnerIdCount = 0;

    packetsWithExec.forEach((p: any) => {
      try {
        const packet = JSON.parse(p.packetJson);
        const exec = packet.execution || {};

        if (exec.taken) takenCount++;
        if (exec.queued) queuedCount++;
        if (!exec.taken && !exec.queued) rejectedCount++;
        if (exec.runnerId !== null && exec.runnerId !== undefined) withRunnerIdCount++;

        // Show first few with execution details
        if (takenCount + queuedCount + rejectedCount <= 5) {
          const date = new Date(p.checkpointTs).toISOString();
          const status = exec.taken ? '✅ TAKEN' : exec.queued ? '🟡 QUEUED' : '❌ REJECTED';
          console.log(`${p.soldierId} | ${p.symbol} | ${date}`);
          console.log(`  Status: ${status} | RunnerId: ${exec.runnerId ?? 'null'} | QueueDepth: ${exec.queueDepth ?? 0}`);
          if (packet.reasonCodes) {
            const reasons = Array.isArray(packet.reasonCodes) ? packet.reasonCodes : JSON.parse(packet.reasonCodes);
            console.log(`  Reasons: ${reasons.join(', ')}`);
          }
          console.log('');
        }
      } catch (e) {
        // Skip unparseable packets
      }
    });

    console.log('\nExecution Summary:');
    console.log(`  Taken:              ${takenCount}`);
    console.log(`  Queued:             ${queuedCount}`);
    console.log(`  Rejected:           ${rejectedCount}`);
    console.log(`  With Runner ID:     ${withRunnerIdCount}`);

    if (queuedCount > 0 || rejectedCount > 0) {
      console.log('\n✅ PASS: Runner pool contention detected (queued/rejected signals found)');
    } else if (takenCount > 0) {
      console.log('\n⚠️  INFO: All signals taken - runner pool has capacity (or PH_RUNNER_COUNT is high)');
    }
  }

  // Check for gap rule enforcement
  console.log('\n[2] Checking for gap rule enforcement...\n');

  const gapRejects = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, reasonCodes
    FROM ph_decision_packets
    WHERE reasonCodes LIKE '%GAP%'
    ORDER BY checkpointTs DESC
    LIMIT 10
  `).all() as any[];

  if (gapRejects.length > 0) {
    console.log(`Found ${gapRejects.length} packets with GAP-related reason codes:\n`);
    gapRejects.forEach((p: any) => {
      const date = new Date(p.checkpointTs).toISOString();
      const reasons = p.reasonCodes ? JSON.parse(p.reasonCodes) : [];
      console.log(`${p.soldierId} | ${p.symbol} | ${date}`);
      console.log(`  Reasons: ${reasons.join(', ')}\n`);
    });
    console.log('✅ PASS: Gap rule is being enforced');
  } else {
    console.log('ℹ️  INFO: No GAP-related rejections found (all entries met gap requirements)');
  }

  // Check open positions with assigned runners
  console.log('\n[3] Checking open positions with assigned runners...\n');

  const openPositions = database.prepare(`
    SELECT *
    FROM ph_paper_trades
    WHERE status = 'open'
    ORDER BY entryTimestamp DESC
  `).all() as any[];

  if (openPositions.length > 0) {
    console.log(`Found ${openPositions.length} open positions:\n`);
    openPositions.forEach((trade: any) => {
      const entryDate = new Date(trade.entryTimestamp).toISOString();
      console.log(`${trade.soldierId} | ${trade.symbol} | ${trade.direction}`);
      console.log(`  Entry: ${entryDate} @ ${trade.entryPrice}`);
      console.log(`  Current P&L: ${trade.currentPnlPct}%\n`);
    });

    // Check if these soldiers have runnerId in their packets
    const soldierIds = openPositions.map((t: any) => t.soldierId);
    const latestPackets = database.prepare(`
      SELECT soldierId, symbol, packetJson
      FROM ph_decision_packets
      WHERE soldierId IN (${soldierIds.map(() => '?').join(',')})
      ORDER BY checkpointTs DESC
      LIMIT ${soldierIds.length}
    `).all(...soldierIds) as any[];

    console.log('Runner assignments for open positions:');
    latestPackets.forEach((p: any) => {
      try {
        const packet = JSON.parse(p.packetJson);
        const runnerId = packet.execution?.runnerId;
        console.log(`  ${p.soldierId} | ${p.symbol} -> Runner ${runnerId ?? 'NONE'}`);
      } catch (e) {
        // Skip
      }
    });
  } else {
    console.log('No open positions found');
  }

  console.log('\n' + '='.repeat(80));
  console.log('QA CHECK 6 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
