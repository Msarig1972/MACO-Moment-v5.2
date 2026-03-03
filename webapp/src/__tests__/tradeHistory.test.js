import { describe, it, expect } from 'vitest';
import { filterTrades } from '../lib/tradeFilter';
import { toCSV } from '../lib/csv';
const base = {
    accountId: 'acc-1',
    symbol: 'BTC/USDT',
    direction: 'long',
    entryTime: Date.UTC(2025, 0, 1, 0, 0, 0),
    entryPrice: 50000,
    pnlCurrency: 0,
    pnlPercent: 0,
    status: 'open',
};
const sample = [
    { id: 't1', ...base },
    { id: 't2', ...base, accountId: 'acc-2', symbol: 'ETH/USDT', direction: 'short', pnlCurrency: 200, pnlPercent: 1.5 },
    { id: 't3', ...base, symbol: 'SOL/USDT', entryTime: Date.UTC(2025, 0, 2, 0, 0, 0), pnlCurrency: -50, pnlPercent: -0.2, status: 'closed', exitTime: Date.UTC(2025, 0, 2, 1, 0, 0), exitPrice: 110 },
];
describe('Trade filtering', () => {
    it('filters by account', () => {
        const f = { accountId: 'acc-1' };
        const out = filterTrades(sample, f);
        expect(out.map(t => t.id)).toEqual(['t1', 't3']);
    });
    it('filters by symbol substring', () => {
        const out = filterTrades(sample, { symbol: 'eth' });
        expect(out.map(t => t.id)).toEqual(['t2']);
    });
    it('filters by date range', () => {
        const out = filterTrades(sample, { start: Date.UTC(2025, 0, 2) });
        expect(out.map(t => t.id)).toEqual(['t3']);
    });
    it('filters by direction', () => {
        const out = filterTrades(sample, { direction: 'short' });
        expect(out.map(t => t.id)).toEqual(['t2']);
    });
    it('filters by PnL currency min/max', () => {
        expect(filterTrades(sample, { pnlMin: 100 }).map(t => t.id)).toEqual(['t2']);
        expect(filterTrades(sample, { pnlMax: -1 }).map(t => t.id)).toEqual(['t3']);
    });
    it('filters by status', () => {
        expect(filterTrades(sample, { status: 'closed' }).map(t => t.id)).toEqual(['t3']);
        expect(filterTrades(sample, { status: 'open' }).map(t => t.id)).toEqual(['t1', 't2']);
    });
});
describe('CSV export', () => {
    it('produces a CSV with expected headers and values', () => {
        const csv = toCSV(sample);
        const lines = csv.split('\n');
        // header
        expect(lines[0]).toContain('AccountID');
        expect(lines[0]).toContain('Coin');
        expect(lines[0]).toContain('PnL %');
        // rows count
        expect(lines.length).toBe(sample.length + 1);
        // simple cell assertions
        expect(lines[1]).toContain('BTC/USDT');
        expect(lines[2]).toContain('ETH/USDT');
        expect(lines[3]).toContain('SOL/USDT');
    });
});
