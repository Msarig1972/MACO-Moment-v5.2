/**
 * QA Script 3: Verify V1.2 Packet Completeness
 * 
 * Checks packets include:
 * - forming 4H HA fields (color/flip)
 * - 1H fatigue tag
 * - 1D regime + strictnessK
 * - heatScore + effectiveK
 * - decision + reasonCodes + decisionNoteShort
 */

import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 3: V1.2 PACKET COMPLETENESS');
  console.log('='.repeat(80));

  await db.initialize();
  const database = db.getDatabase();

  // Get sample packets
  const samples = database.prepare(`
    SELECT packetJson
    FROM ph_decision_packets
    ORDER BY checkpointTs DESC
    LIMIT 10
  `).all() as any[];

  if (samples.length === 0) {
    console.log('\n❌ FAIL: No packets found in database\n');
    return;
  }

  console.log(`\nAnalyzing ${samples.length} recent packets...\n`);

  const fieldChecks = {
    'htf.ha4hForming.color': 0,
    'htf.ha4hForming.flip': 0,
    'ltf.fatigueTag': 0,
    'd1.regime': 0,
    'd1.strictnessK': 0,
    'heatScore': 0,
    'effectiveK': 0,
    'decision': 0,
    'reasonCodes': 0,
    'decisionNoteShort': 0
  };

  const missingFields: Record<string, string[]> = {};

  samples.forEach((row: any, idx: number) => {
    try {
      const packet = JSON.parse(row.packetJson);
      const missing: string[] = [];

      // Check HTF fields
      if (packet.htf?.ha4hForming?.color) fieldChecks['htf.ha4hForming.color']++;
      else missing.push('htf.ha4hForming.color');

      if (packet.htf?.ha4hForming?.flip !== undefined) fieldChecks['htf.ha4hForming.flip']++;
      else missing.push('htf.ha4hForming.flip');

      // Check LTF fatigue
      if (packet.ltf?.fatigueTag) fieldChecks['ltf.fatigueTag']++;
      else missing.push('ltf.fatigueTag');

      // Check D1 regime
      if (packet.d1?.regime) fieldChecks['d1.regime']++;
      else missing.push('d1.regime');

      if (packet.d1?.strictnessK !== undefined) fieldChecks['d1.strictnessK']++;
      else missing.push('d1.strictnessK');

      // Check heat/K
      if (packet.heatScore !== undefined) fieldChecks['heatScore']++;
      else missing.push('heatScore');

      if (packet.effectiveK !== undefined) fieldChecks['effectiveK']++;
      else missing.push('effectiveK');

      // Check decision fields
      if (packet.decision) fieldChecks['decision']++;
      else missing.push('decision');

      if (Array.isArray(packet.reasonCodes)) fieldChecks['reasonCodes']++;
      else missing.push('reasonCodes');

      if (packet.decisionNoteShort) fieldChecks['decisionNoteShort']++;
      else missing.push('decisionNoteShort');

      if (missing.length > 0) {
        missingFields[`Packet ${idx + 1}`] = missing;
      }
    } catch (e) {
      console.log(`⚠️  WARNING: Could not parse packet ${idx + 1}`);
    }
  });

  // Print results
  console.log('[Field Coverage]\n');
  Object.entries(fieldChecks).forEach(([field, count]) => {
    const pct = ((count / samples.length) * 100).toFixed(0);
    const status = count === samples.length ? '✅' : '⚠️ ';
    console.log(`${status} ${field.padEnd(30)} ${count}/${samples.length} (${pct}%)`);
  });

  // Print missing fields
  if (Object.keys(missingFields).length > 0) {
    console.log('\n[Missing Fields by Packet]\n');
    Object.entries(missingFields).forEach(([packetId, fields]) => {
      console.log(`${packetId}:`);
      fields.forEach(field => console.log(`  - ${field}`));
    });
  } else {
    console.log('\n✅ All packets are complete!');
  }

  // Show one full example packet
  console.log('\n[Example Packet Structure]\n');
  try {
    const examplePacket = JSON.parse(samples[0].packetJson);
    console.log(JSON.stringify(examplePacket, null, 2));
  } catch (e) {
    console.log('Could not parse example packet');
  }

  console.log('\n' + '='.repeat(80));
  console.log('QA CHECK 3 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
