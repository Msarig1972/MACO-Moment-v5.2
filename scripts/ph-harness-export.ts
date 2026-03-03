// @ts-nocheck
/* eslint-disable no-console */

import path from 'path';
import fs from 'fs-extra';
import { db } from '../src/database/Database';

const SOLDIER_ID_PREFIX = process.env.PH_EXPORT_SOLDIER_PREFIX || 'PH_HARNESS_';

function escapeCsv(value: any): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (text.includes(',') || text.includes('"') || text.includes('\n')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(headers: string[], rows: Array<Record<string, any>>): string {
  const headerLine = headers.join(',');
  const body = rows.map(row => headers.map(h => escapeCsv(row[h])).join(',')).join('\n');
  return body ? `${headerLine}\n${body}\n` : `${headerLine}\n`;
}

function resolveExportDate(): { date: string; startTs: number; endTs: number } {
  const date = process.env.PH_EXPORT_DATE || new Date().toISOString().slice(0, 10);
  const startTs = Date.parse(`${date}T00:00:00.000Z`);
  const endTs = startTs + 24 * 60 * 60 * 1000;
  return { date, startTs, endTs };
}

async function main(): Promise<void> {
  await db.initialize();
  const rawDb = db.getDatabase();

  const { date, startTs, endTs } = resolveExportDate();
  const outDir = path.join(process.cwd(), 'exports', date);
  await fs.ensureDir(outDir);

  const packetRows = rawDb.prepare(`
    SELECT packetJson
    FROM ph_decision_packets
    WHERE soldierId LIKE ?
      AND COALESCE(checkpointTs, timestamp) >= ?
      AND COALESCE(checkpointTs, timestamp) < ?
    ORDER BY COALESCE(checkpointTs, timestamp) ASC, timestamp ASC
  `).all(`${SOLDIER_ID_PREFIX}%`, startTs, endTs) as Array<{ packetJson: string }>;

  const packetRecords = packetRows.map((row) => {
    const p = JSON.parse(row.packetJson || '{}');
    const regime = p.regime || {};
    const forming4h = p.htf?.ha4hForming || {};
    const supports = p.supports || {};
    const heat = p.heat || {};
    const heatInputs = heat.heatInputs || {};
    const supportFlags = supports.flags
      ? Object.entries(supports.flags)
          .filter(([, value]) => Boolean(value))
          .map(([name]) => name)
          .join('|')
      : '';

    return {
      checkpointTs: p.checkpointTs ?? '',
      timestamp: p.timestamp ?? '',
      traceId: p.traceId ?? '',
      soldierId: p.soldierId ?? '',
      symbol: p.symbol ?? '',
      decision: p.decision ?? '',
      strategyVersion: p.strategyVersion ?? '',
      configVersion: p.configVersion ?? '',
      reasonCodes: (p.reasonCodes || []).join('|'),
      dataQualityFlags: (p.dataQualityFlags || []).join('|'),
      regimeClass: p.regimeClass ?? '',
      d1Closed: regime.d1Closed ?? '',
      strictnessK: regime.strictnessK ?? '',
      effectiveK: heat.effectiveK ?? '',
      heatScore: heat.heatScore ?? '',
      bias: p.bias ?? '',
      forming4hColor: forming4h.color ?? '',
      forming4hFlip: forming4h.flip ?? '',
      supportsMet: supports.countMet ?? '',
      supportsTotal: supports.countTotal ?? '',
      supportFlags,
      fatigueTag: supports.h1?.fatigueTag ?? '',
      gainerRank: heatInputs.gainerRank ?? '',
      volumeRatio: heatInputs.volumeRatio ?? '',
      attentionEventCount: heatInputs.attentionEventCount ?? '',
      candleClose: p.candleClose ?? '',
      executionTaken: p.execution?.taken ?? '',
      executionQueued: p.execution?.queued ?? '',
      executionRunnerId: p.execution?.runnerId ?? '',
      executionQueueDepth: p.execution?.queueDepth ?? ''
    };
  });

  const packetsCsv = toCsv(
    [
      'checkpointTs',
      'timestamp',
      'traceId',
      'soldierId',
      'symbol',
      'decision',
      'strategyVersion',
      'configVersion',
      'reasonCodes',
      'dataQualityFlags',
      'regimeClass',
      'd1Closed',
      'strictnessK',
      'effectiveK',
      'heatScore',
      'bias',
      'forming4hColor',
      'forming4hFlip',
      'supportsMet',
      'supportsTotal',
      'supportFlags',
      'fatigueTag',
      'gainerRank',
      'volumeRatio',
      'attentionEventCount',
      'candleClose',
      'executionTaken',
      'executionQueued',
      'executionRunnerId',
      'executionQueueDepth'
    ],
    packetRecords
  );

  await fs.writeFile(path.join(outDir, 'packets.csv'), packetsCsv, 'utf8');

  const packetsNdjson = packetRows
    .map((row) => row.packetJson || '{}')
    .join('\n');
  await fs.writeFile(path.join(outDir, 'packets.ndjson'), packetsNdjson ? `${packetsNdjson}\n` : '', 'utf8');

  const tradeRows = rawDb.prepare(`
    SELECT soldierId, source, direction, entryTime, entryTimestamp, entryPrice,
           exitTime, exitTimestamp, exitPrice, pnlPercent, pnlDollar, status, logJson
    FROM trade_logs
    WHERE soldierId LIKE ?
      AND source = 'PAPER'
      AND (
        (entryTimestamp IS NOT NULL AND entryTimestamp >= ? AND entryTimestamp < ?)
        OR
        (exitTimestamp IS NOT NULL AND exitTimestamp >= ? AND exitTimestamp < ?)
      )
    ORDER BY COALESCE(exitTimestamp, entryTimestamp) ASC
  `).all(`${SOLDIER_ID_PREFIX}%`, startTs, endTs, startTs, endTs) as any[];

  const tradeRecords = tradeRows.map((row: any) => {
    const log = row.logJson ? JSON.parse(row.logJson) : {};
    return {
      soldierId: row.soldierId ?? '',
      source: row.source ?? 'PAPER',
      direction: row.direction ?? log.direction ?? '',
      entryTime: row.entryTime ?? log.entryTime ?? '',
      entryTimestamp: row.entryTimestamp ?? log.entryTimestamp ?? '',
      entryPrice: row.entryPrice ?? log.entryPrice ?? '',
      exitTime: row.exitTime ?? log.exitTime ?? '',
      exitTimestamp: row.exitTimestamp ?? log.exitTimestamp ?? '',
      exitPrice: row.exitPrice ?? log.exitPrice ?? '',
      pnlPercent: row.pnlPercent ?? log.pnlPercent ?? '',
      pnlDollar: row.pnlDollar ?? log.pnlDollar ?? '',
      status: row.status ?? log.status ?? ''
    };
  });

  const tradesCsv = toCsv(
    [
      'soldierId',
      'source',
      'direction',
      'entryTime',
      'entryTimestamp',
      'entryPrice',
      'exitTime',
      'exitTimestamp',
      'exitPrice',
      'pnlPercent',
      'pnlDollar',
      'status'
    ],
    tradeRecords
  );

  await fs.writeFile(path.join(outDir, 'trades.csv'), tradesCsv, 'utf8');

  const closedTrades = tradeRows.filter((t: any) => t.exitTimestamp);
  const totalTrades = closedTrades.length;
  const winningTrades = closedTrades.filter((t: any) => (t.pnlPercent || 0) > 0).length;
  const losingTrades = closedTrades.filter((t: any) => (t.pnlPercent || 0) <= 0).length;
  const totalPnl = closedTrades.reduce((sum: number, t: any) => sum + (Number(t.pnlPercent) || 0), 0);
  const avgPnl = totalTrades > 0 ? totalPnl / totalTrades : 0;
  const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;

  const dailySummary = [{
    date,
    totalPackets: packetRecords.length,
    totalTrades,
    winningTrades,
    losingTrades,
    winRate: winRate.toFixed(2),
    totalPnlPct: totalPnl.toFixed(2),
    avgPnlPct: avgPnl.toFixed(2)
  }];

  const dailySummaryCsv = toCsv(
    ['date', 'totalPackets', 'totalTrades', 'winningTrades', 'losingTrades', 'winRate', 'totalPnlPct', 'avgPnlPct'],
    dailySummary
  );
  await fs.writeFile(path.join(outDir, 'daily_summary.csv'), dailySummaryCsv, 'utf8');

  const reasonCounts = new Map<string, number>();
  packetRecords.forEach((p: any) => {
    const codes = String(p.reasonCodes || '').split('|').filter(Boolean);
    codes.forEach((code: string) => {
      reasonCounts.set(code, (reasonCounts.get(code) || 0) + 1);
    });
  });

  const reasonBreakdown = Array.from(reasonCounts.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

  const reasonBreakdownCsv = toCsv(['reason', 'count'], reasonBreakdown);
  await fs.writeFile(path.join(outDir, 'reason_breakdown.csv'), reasonBreakdownCsv, 'utf8');

  const dataQualityFlags = new Map<string, number>();
  packetRecords.forEach((p: any) => {
    const flags = String(p.dataQualityFlags || '').split('|').filter(Boolean);
    flags.forEach((flag: string) => {
      dataQualityFlags.set(flag, (dataQualityFlags.get(flag) || 0) + 1);
    });
  });

  const dataRecoveryUsage = Array.from(dataQualityFlags.entries())
    .map(([flag, count]) => ({ flag, count }))
    .sort((a, b) => b.count - a.count);

  const dataRecoveryUsageCsv = toCsv(['flag', 'count'], dataRecoveryUsage);
  await fs.writeFile(path.join(outDir, 'data_recovery_usage.csv'), dataRecoveryUsageCsv, 'utf8');

  console.log(`[PH-EXPORT] Exported to ${outDir}:`);
  console.log(`  - packets.csv (${packetRecords.length} packets)`);
  console.log(`  - packets.ndjson (raw packet dump)`);
  console.log(`  - trades.csv (${tradeRecords.length} trades)`);
  console.log(`  - daily_summary.csv`);
  console.log(`  - reason_breakdown.csv (${reasonBreakdown.length} codes)`);
  console.log(`  - data_recovery_usage.csv (${dataRecoveryUsage.length} flags)`);
}

main().catch((err: any) => {
  console.error('[PH-EXPORT] Fatal error:', err?.message || err);
  process.exit(1);
});
