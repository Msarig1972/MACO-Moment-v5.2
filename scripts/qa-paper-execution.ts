/**
 * QA Script 5: Verify Paper Execution Accounting
 * 
 * For 2-3 sample closed trades, show:
 * - entryFillPrice, exitFillPrice, qty, feesTotal
 * - realizedPnlUsd / realizedPnlPct
 * - Manual recomputation check
 */

import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 5: PAPER EXECUTION ACCOUNTING');
  console.log('='.repeat(80));

  await db.initialize();
  const database = db.getDatabase();

  // Get closed trades
  console.log('\n[1] Finding closed paper trades...\n');

  const closedTrades = database.prepare(`
    SELECT *
    FROM ph_paper_trades
    WHERE status = 'closed'
    ORDER BY exitTimestamp DESC
    LIMIT 3
  `).all() as any[];

  if (closedTrades.length === 0) {
    console.log('⚠️  No closed trades found in ph_paper_trades table');
    console.log('    Either no positions have closed yet, or table does not exist.\n');
    return;
  }

  console.log(`Found ${closedTrades.length} closed trades for verification:\n`);

  closedTrades.forEach((trade: any, idx: number) => {
    console.log(`\n${'='.repeat(70)}`);
    console.log(`TRADE ${idx + 1}: ${trade.soldierId} | ${trade.symbol}`);
    console.log('='.repeat(70));

    // Entry details
    console.log('\n[Entry]');
    console.log(`  Direction:        ${trade.direction}`);
    console.log(`  Entry Price:      ${trade.entryPrice}`);
    console.log(`  Entry Time:       ${new Date(trade.entryTimestamp).toISOString()}`);
    console.log(`  Quantity:         ${trade.qty}`);
    console.log(`  Notional:         ${trade.notionalUsd} USD`);
    console.log(`  Leverage:         ${trade.leverage}x`);
    console.log(`  Entry Fee:        ${trade.entryFee} USD (${trade.entryFeeBps} bps)`);

    // Exit details
    console.log('\n[Exit]');
    console.log(`  Exit Price:       ${trade.exitPrice}`);
    console.log(`  Exit Time:        ${new Date(trade.exitTimestamp).toISOString()}`);
    console.log(`  Exit Reason:      ${trade.exitReason}`);
    console.log(`  Exit Fee:         ${trade.exitFee} USD (${trade.exitFeeBps} bps)`);
    console.log(`  Total Fees:       ${trade.feesTotal} USD`);

    // P&L
    console.log('\n[P&L]');
    console.log(`  Gross P&L:        ${trade.grossPnlUsd} USD (${trade.grossPnlPct}%)`);
    console.log(`  Net P&L:          ${trade.realizedPnlUsd} USD (${trade.realizedPnlPct}%)`);
    console.log(`  Peak P&L:         ${trade.peakPnlPct}%`);
    console.log(`  Trough P&L:       ${trade.troughPnlPct}%`);

    // Manual verification
    console.log('\n[Manual Verification]');
    
    const entryPrice = parseFloat(trade.entryPrice);
    const exitPrice = parseFloat(trade.exitPrice);
    const qty = parseFloat(trade.qty);
    const notional = parseFloat(trade.notionalUsd);
    const feesTotal = parseFloat(trade.feesTotal);
    const leverage = parseFloat(trade.leverage);

    // Calculate gross P&L
    let grossPnlUsd = 0;
    if (trade.direction === 'long') {
      grossPnlUsd = (exitPrice - entryPrice) * qty;
    } else {
      grossPnlUsd = (entryPrice - exitPrice) * qty;
    }

    // Calculate gross P&L %
    const grossPnlPct = (grossPnlUsd / notional) * 100 * leverage;

    // Calculate net P&L
    const netPnlUsd = grossPnlUsd - feesTotal;
    const netPnlPct = (netPnlUsd / notional) * 100 * leverage;

    console.log(`  Calculated gross P&L: ${grossPnlUsd.toFixed(4)} USD (${grossPnlPct.toFixed(2)}%)`);
    console.log(`  Stored gross P&L:     ${trade.grossPnlUsd} USD (${trade.grossPnlPct}%)`);
    console.log(`  Match: ${Math.abs(grossPnlUsd - parseFloat(trade.grossPnlUsd)) < 0.01 ? '✅ YES' : '❌ NO'}`);

    console.log(`\n  Calculated net P&L:   ${netPnlUsd.toFixed(4)} USD (${netPnlPct.toFixed(2)}%)`);
    console.log(`  Stored net P&L:       ${trade.realizedPnlUsd} USD (${trade.realizedPnlPct}%)`);
    console.log(`  Match: ${Math.abs(netPnlUsd - parseFloat(trade.realizedPnlUsd)) < 0.01 ? '✅ YES' : '❌ NO'}`);
  });

  // Summary stats
  console.log('\n\n' + '='.repeat(70));
  console.log('SUMMARY STATISTICS');
  console.log('='.repeat(70));

  const stats = database.prepare(`
    SELECT 
      COUNT(*) as totalTrades,
      SUM(CASE WHEN realizedPnlPct > 0 THEN 1 ELSE 0 END) as winners,
      SUM(CASE WHEN realizedPnlPct < 0 THEN 1 ELSE 0 END) as losers,
      AVG(realizedPnlPct) as avgPnlPct,
      SUM(realizedPnlUsd) as totalPnlUsd,
      AVG(feesTotal) as avgFees
    FROM ph_paper_trades
    WHERE status = 'closed'
  `).get() as any;

  console.log(`\nTotal closed trades: ${stats.totalTrades}`);
  console.log(`Winners:             ${stats.winners} (${((stats.winners / stats.totalTrades) * 100).toFixed(1)}%)`);
  console.log(`Losers:              ${stats.losers} (${((stats.losers / stats.totalTrades) * 100).toFixed(1)}%)`);
  console.log(`Avg P&L %:           ${stats.avgPnlPct}%`);
  console.log(`Total P&L:           ${stats.totalPnlUsd} USD`);
  console.log(`Avg Fees/Trade:      ${stats.avgFees} USD`);

  console.log('\n' + '='.repeat(80));
  console.log('QA CHECK 5 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
