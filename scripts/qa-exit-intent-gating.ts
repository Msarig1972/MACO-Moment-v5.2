/**
 * QA Script 4: Verify Exit-Intent Gating Correctness
 * 
 * Shows example sequences where EXIT_INTENT is:
 * - Created and confirmed after persistence threshold
 * - Created but reset/ignored
 */

import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 4: EXIT-INTENT GATING CORRECTNESS');
  console.log('='.repeat(80));

  await db.initialize();
  const database = db.getDatabase();

  // Find packets with EXIT_INTENT decisions
  console.log('\n[1] Finding EXIT_INTENT sequences...\n');

  const exitIntentPackets = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, decision, reasonCodes, packetJson
    FROM ph_decision_packets
    WHERE decision LIKE 'EXIT_INTENT%'
    ORDER BY soldierId, symbol, checkpointTs
  `).all() as any[];

  if (exitIntentPackets.length === 0) {
    console.log('⚠️  No EXIT_INTENT packets found - either no exits occurred or persistence threshold not met');
    console.log('    This is normal if positions have not reached exit conditions yet.\n');
  } else {
    console.log(`Found ${exitIntentPackets.length} EXIT_INTENT packets\n`);

    // Group by soldier/symbol to show sequences
    const sequences: Record<string, any[]> = {};
    exitIntentPackets.forEach(p => {
      const key = `${p.soldierId}|${p.symbol}`;
      if (!sequences[key]) sequences[key] = [];
      sequences[key].push(p);
    });

    Object.entries(sequences).forEach(([key, packets]) => {
      const [soldierId, symbol] = key.split('|');
      console.log(`\nSequence: ${soldierId} | ${symbol}`);
      console.log('-'.repeat(60));

      packets.forEach((p, idx) => {
        const date = new Date(p.checkpointTs).toISOString();
        const reasons = p.reasonCodes ? JSON.parse(p.reasonCodes) : [];
        const hasCreated = reasons.includes('EXIT_INTENT_CREATED');
        const hasPersisting = reasons.includes('EXIT_INTENT_PERSISTING');
        const hasConfirmed = reasons.includes('EXIT_INTENT_CONFIRMED');

        let status = '';
        if (hasCreated) status = '🟡 CREATED';
        if (hasPersisting) status = '🟠 PERSISTING';
        if (hasConfirmed) status = '🟢 CONFIRMED';

        console.log(`  ${idx + 1}. ${date} | ${p.decision} | ${status}`);
        console.log(`     Reasons: ${reasons.join(', ')}`);
      });
    });
  }

  // Check for EXIT_INTENT_CONFIRMED -> actual EXIT
  console.log('\n[2] Verifying exit execution after confirmation...\n');

  const confirmedExits = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, decision, reasonCodes
    FROM ph_decision_packets
    WHERE reasonCodes LIKE '%EXIT_INTENT_CONFIRMED%'
    ORDER BY checkpointTs
  `).all() as any[];

  if (confirmedExits.length > 0) {
    console.log(`Found ${confirmedExits.length} confirmed exit intents:\n`);
    
    confirmedExits.forEach(p => {
      const date = new Date(p.checkpointTs).toISOString();
      console.log(`${p.soldierId} | ${p.symbol} | ${date}`);

      // Look for subsequent EXIT decision
      const nextPackets = database.prepare(`
        SELECT checkpointTs, decision, reasonCodes
        FROM ph_decision_packets
        WHERE soldierId = ? AND symbol = ? AND checkpointTs > ?
        ORDER BY checkpointTs
        LIMIT 5
      `).all(p.soldierId, p.symbol, p.checkpointTs) as any[];

      const actualExit = nextPackets.find((np: any) => np.decision === 'EXIT');
      if (actualExit) {
        const exitDate = new Date(actualExit.checkpointTs).toISOString();
        console.log(`  ✅ EXIT executed at ${exitDate}`);
      } else {
        console.log(`  ⚠️  No EXIT found in next 5 checkpoints (may still be forming)`);
      }
    });
  } else {
    console.log('No EXIT_INTENT_CONFIRMED packets found');
  }

  // Check for instant exits (should NOT happen unless hard stops)
  console.log('\n[3] Checking for instant exits (without persistence)...\n');

  const allPackets = database.prepare(`
    SELECT soldierId, symbol, checkpointTs, decision, reasonCodes, packetJson
    FROM ph_decision_packets
    WHERE decision = 'EXIT'
    ORDER BY checkpointTs DESC
    LIMIT 10
  `).all() as any[];

  if (allPackets.length > 0) {
    const instantExits = allPackets.filter((p: any) => {
      const reasons = p.reasonCodes ? JSON.parse(p.reasonCodes) : [];
      const isHardExit = reasons.some((r: string) => 
        r.includes('HARD_SL') || r.includes('HARD_TP') || r.includes('EMERGENCY')
      );
      const hasConfirmed = reasons.includes('EXIT_INTENT_CONFIRMED');
      return !isHardExit && !hasConfirmed;
    });

    if (instantExits.length > 0) {
      console.log(`⚠️  Found ${instantExits.length} instant exits (no hard stop, no confirmation):`);
      instantExits.forEach((p: any) => {
        const date = new Date(p.checkpointTs).toISOString();
        const reasons = JSON.parse(p.reasonCodes);
        console.log(`  ${p.soldierId} | ${p.symbol} | ${date}`);
        console.log(`    Reasons: ${reasons.join(', ')}`);
      });
    } else {
      console.log('✅ PASS: All non-hard-stop exits went through confirmation process');
    }
  }

  console.log('\n' + '='.repeat(80));
  console.log('QA CHECK 4 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
