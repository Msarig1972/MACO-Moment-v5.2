import { useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { filterTrades, type TradeFilter } from '../lib/tradeFilter'
import { downloadCSV, toCSV } from '../lib/csv'
import { AccountFilter } from './AccountFilter'

export function TradeHistory() {
  const selectedAccountId = useStore(s => s.selectedAccountId)
  const trades = useStore(s => s.getTradesForSelectedAccount())

  const [symbol, setSymbol] = useState('')
  const [direction, setDirection] = useState<'all' | 'long' | 'short'>('all')
  const [status, setStatus] = useState<'all' | 'open' | 'closed'>('all')
  const [start, setStart] = useState<string>('')
  const [end, setEnd] = useState<string>('')
  const [pnlMin, setPnlMin] = useState<string>('')
  const [pnlMax, setPnlMax] = useState<string>('')

  const filter: TradeFilter = useMemo(() => ({
    accountId: selectedAccountId,
    symbol: symbol || undefined,
    direction,
    status,
    start: start ? new Date(start).getTime() : undefined,
    end: end ? new Date(end).getTime() : undefined,
    pnlMin: pnlMin !== '' ? Number(pnlMin) : undefined,
    pnlMax: pnlMax !== '' ? Number(pnlMax) : undefined,
  }), [selectedAccountId, symbol, direction, status, start, end, pnlMin, pnlMax])

  const rows = useMemo(() => {
  // Ensure trades is an array — if it's an object, extract values or default to []
  let tradesArray = trades;
  if (trades && typeof trades === 'object' && !Array.isArray(trades)) {
    // If trades is an object like { "accountId": [...] }, flatten it
    tradesArray = Object.values(trades).flat();
  } else if (!Array.isArray(trades)) {
    tradesArray = [];
  }

  const list = filterTrades(tradesArray, filter);
  return [...list].sort((a, b) => b.entryTime - a.entryTime);
}, [trades, filter]);

  const onExport = () => {
    const csv = toCSV(rows)
    const dt = new Date().toISOString().replace(/[:.]/g, '-')
    downloadCSV(`trades-${dt}.csv`, csv)
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 backdrop-blur supports-[backdrop-filter]:bg-neutral-950/60 border-b border-neutral-800">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="text-lg font-semibold">Trade History</div>
          <div className="flex items-center gap-3">
            <AccountFilter />
            <button className="btn" onClick={onExport}>Export CSV</button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6 space-y-4">
        {/* Filters */}
        <div className="card p-4 grid gap-3 md:grid-cols-6">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-neutral-400">Coin</label>
            <input className="input" placeholder="e.g., BTC" value={symbol} onChange={(e: any) => setSymbol(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-neutral-400">Direction</label>
            <select className="input" value={direction} onChange={(e: any) => setDirection(e.target.value as any)}>
              <option value="all">All</option>
              <option value="long">Long</option>
              <option value="short">Short</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-neutral-400">Status</label>
            <select className="input" value={status} onChange={(e: any) => setStatus(e.target.value as any)}>
              <option value="all">All</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-neutral-400">Start</label>
            <input type="datetime-local" className="input" value={start} onChange={(e: any) => setStart(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-neutral-400">End</label>
            <input type="datetime-local" className="input" value={end} onChange={(e: any) => setEnd(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-neutral-400">PnL $ Min</label>
              <input type="number" className="input" value={pnlMin} onChange={(e: any) => setPnlMin(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs text-neutral-400">PnL $ Max</label>
              <input type="number" className="input" value={pnlMax} onChange={(e: any) => setPnlMax(e.target.value)} />
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="card overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-neutral-900 sticky top-0">
              <tr className="text-left">
                <Th>AccountID</Th>
                <Th>Coin</Th>
                <Th>Direction</Th>
                <Th>Entry Time</Th>
                <Th>Exit Time</Th>
                <Th>P&amp;L ($)</Th>
                <Th>P&amp;L (%)</Th>
                <Th>Status</Th>
                <Th>Exit Reason</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t: any) => (
                <tr key={t.id} className="border-t border-neutral-800 hover:bg-neutral-900/50">
                  <Td>{t.accountId}</Td>
                  <Td>{t.symbol}</Td>
                  <Td className={t.direction === 'long' ? 'text-emerald-400' : 'text-red-400'}>{t.direction.toUpperCase()}</Td>
                  <Td>{new Date(t.entryTime).toLocaleString()}</Td>
                  <Td>{t.exitTime ? new Date(t.exitTime).toLocaleString() : '-'}</Td>
                  <Td className={t.pnlCurrency >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                    {t.pnlCurrency >= 0 ? '+' : ''}{t.pnlCurrency.toFixed(2)}
                  </Td>
                  <Td className={t.pnlPercent >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                    {t.pnlPercent >= 0 ? '+' : ''}{t.pnlPercent.toFixed(2)}%
                  </Td>
                  <Td>{t.status.toUpperCase()}</Td>
                  <Td>{t.exitReason || '-'}</Td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <Td colSpan={9} className="text-center text-neutral-500 py-6">No trades match the filters</Td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2 font-semibold text-neutral-300">{children}</th>
}
function Td({ children, colSpan, className = '' }: { children: React.ReactNode; colSpan?: number; className?: string }) {
  return <td className={`px-3 py-2 align-middle ${className}`} colSpan={colSpan}>{children}</td>
}
