export function toCSV(trades) {
    const header = [
        'AccountID',
        'Coin',
        'Direction',
        'Entry Time',
        'Exit Time',
        'Entry Price',
        'Exit Price',
        'PnL $',
        'PnL %',
        'Status',
        'Exit Reason'
    ];
    const rows = trades.map(t => [
        t.accountId,
        t.symbol,
        t.direction,
        new Date(t.entryTime).toISOString(),
        t.exitTime ? new Date(t.exitTime).toISOString() : '',
        t.entryPrice,
        t.exitPrice ?? '',
        t.pnlCurrency,
        t.pnlPercent,
        t.status,
        t.exitReason ?? ''
    ]);
    return [header, ...rows]
        .map(r => r.map(v => formatCell(v)).join(','))
        .join('\n');
}
function formatCell(v) {
    if (v === null || v === undefined)
        return '';
    const s = String(v);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}
export function downloadCSV(filename, csv) {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}
