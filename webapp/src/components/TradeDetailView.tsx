import { useEffect, useMemo } from 'react'
import { useStore } from '../state/store'
import { ArrowLeft, TrendingUp, TrendingDown, DollarSign } from 'lucide-react'
import { downloadCSV, toCSV } from '../lib/csv'

export function TradeDetailView() {
  const selectedBacktest = useStore(s => s.getSelectedBacktest())
  const setSelectedBacktest = useStore(s => s.setSelectedBacktest)

  // Get backtest ID from URL hash
  useEffect(() => {
    const hash = window.location.hash
    const match = hash.match(/trades\/(.+)/)
    if (match) {
      setSelectedBacktest(match[1])
    }
  }, [setSelectedBacktest])

  const trades = useMemo(() => {
    if (!selectedBacktest?.trades) return []
    return selectedBacktest.trades
  }, [selectedBacktest])

  const handleBack = () => {
    window.close()
  }

  const handleExport = () => {
    if (!trades.length) return
    const csv = toCSV(trades)
    const filename = `backtest-${selectedBacktest?.symbol}-trades-${new Date().toISOString().slice(0, 10)}.csv`
    downloadCSV(filename, csv)
  }

  if (!selectedBacktest) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-neutral-500">No backtest selected</div>
      </div>
    )
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 backdrop-blur supports-[backdrop-filter]:bg-neutral-950/60 border-b border-neutral-800">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={handleBack} className="btn btn-sm">
              <ArrowLeft size={16} />
            </button>
            <div>
              <div className="text-lg font-semibold">
                {selectedBacktest.symbol} Trade Details
              </div>
              <div className="text-xs text-neutral-400">
                {selectedBacktest.maType} {selectedBacktest.timeframe} ({selectedBacktest.fastPeriod}/{selectedBacktest.slowPeriod})
              </div>
            </div>
          </div>
          <button onClick={handleExport} className="btn">
            Export CSV
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6">
        {/* Summary Stats */}
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 mb-6">
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Total Trades</div>
            <div className="text-2xl font-bold">{trades.length}</div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Win Rate</div>
            <div className="text-2xl font-bold">{selectedBacktest.winRate.toFixed(1)}%</div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">ROI</div>
            <div className={`text-2xl font-bold ${selectedBacktest.roi >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
              {selectedBacktest.roi >= 0 ? '+' : ''}{selectedBacktest.roi.toFixed(2)}%
            </div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Max Drawdown</div>
            <div className="text-2xl font-bold text-red-400">{selectedBacktest.drawdown.toFixed(1)}%</div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Profit Factor</div>
            <div className="text-2xl font-bold">{selectedBacktest.profitFactor.toFixed(2)}</div>
          </div>
        </div>

        {/* Trades Table */}
        <div className="card overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-neutral-900 sticky top-0">
              <tr className="text-left">
                <th className="px-3 py-2 font-semibold text-neutral-300">#</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Direction</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Entry Time</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Exit Time</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Entry Price</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Exit Price</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Fees</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">P&L ($)</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">P&L (%)</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Exit Reason</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade, idx) => (
                <tr key={trade.id} className="border-t border-neutral-800 hover:bg-neutral-900/50">
                  <td className="px-3 py-2 text-neutral-500">{idx + 1}</td>
                  <td className="px-3 py-2">
                    <div className={`flex items-center gap-1 ${
                      trade.direction === 'long' ? 'text-emerald-400' : 'text-red-400'
                    }`}>
                      {trade.direction === 'long' ? (
                        <TrendingUp size={14} />
                      ) : (
                        <TrendingDown size={14} />
                      )}
                      {trade.direction.toUpperCase()}
                    </div>
                  </td>
                  <td className="px-3 py-2">{new Date(trade.entryTime).toLocaleString()}</td>
                  <td className="px-3 py-2">
                    {trade.exitTime ? new Date(trade.exitTime).toLocaleString() : '--'}
                  </td>
                  <td className="px-3 py-2">${trade.entryPrice.toFixed(2)}</td>
                  <td className="px-3 py-2">
                    {trade.exitPrice ? `$${trade.exitPrice.toFixed(2)}` : '--'}
                  </td>
                  <td className="px-3 py-2">
                    {trade.fees ? (
                      <div className="flex items-center gap-1 text-neutral-400">
                        <DollarSign size={12} />
                        {trade.fees.toFixed(2)}
                      </div>
                    ) : '--'}
                  </td>
                  <td className={`px-3 py-2 font-medium ${
                    trade.pnlCurrency >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}>
                    {trade.pnlCurrency >= 0 ? '+' : ''}{trade.pnlCurrency.toFixed(2)}
                  </td>
                  <td className={`px-3 py-2 ${
                    trade.pnlPercent >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}>
                    {trade.pnlPercent >= 0 ? '+' : ''}{trade.pnlPercent.toFixed(2)}%
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {trade.exitReason || '--'}
                  </td>
                </tr>
              ))}
              {trades.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-3 py-6 text-center text-neutral-500">
                    No trades available for this backtest
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  )
}
