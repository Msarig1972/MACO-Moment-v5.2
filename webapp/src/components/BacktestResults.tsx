import { useMemo } from 'react';
import { useStore } from '../state/store';
import { Eye, TrendingUp, TrendingDown, Activity } from 'lucide-react';

export function BacktestResults() {
  const rawBacktestResults = useStore(s => s.backtestResults);
  const backtestResults = useMemo(() => {
    // If it's already an array, use it
    if (Array.isArray(rawBacktestResults)) {
      return rawBacktestResults;
    }
    // If it's an object like { "accountId": [...] }, flatten it
    if (rawBacktestResults && typeof rawBacktestResults === 'object') {
      return Object.values(rawBacktestResults).flat();
    }
    // If it's null/undefined/invalid, return empty array
    return [];
  }, [rawBacktestResults]);

  // 🔑 Essential: define setSelectedBacktest from the store
  const setSelectedBacktest = useStore(s => s.setSelectedBacktest);

  // Calculate summary stats (defensively)
  const summary = useMemo(() => {
    // Filter out null/undefined results and ensure they have 'roi'
    const validResults = backtestResults.filter(r => r && typeof r.roi === 'number');

    if (validResults.length === 0) {
      return { totalRoi: 0, bestCoin: null, worstCoin: null, overallWinRate: 0 };
    }

    const totalRoi = validResults.reduce((sum, r) => sum + r.roi, 0) / validResults.length;
    const bestCoin = validResults.reduce((best, r) => 
      !best || r.roi > best.roi ? r : best
    );
    const worstCoin = validResults.reduce((worst, r) => 
      !worst || r.roi < worst.roi ? r : worst
    );
    const overallWinRate = validResults.reduce((sum, r) => 
      sum + (typeof r.winRate === 'number' ? r.winRate : 0), 0
    ) / validResults.length;

    return { totalRoi, bestCoin, worstCoin, overallWinRate };
  }, [backtestResults]);

  const handleViewTrades = (id: string) => {
    setSelectedBacktest(id);
    // Open in new tab
    window.open(`#/trades/${id}`, '_blank');
  };

  const formatPeriod = (start: number, end: number) => {
    const startDate = new Date(start).toLocaleDateString();
    const endDate = new Date(end).toLocaleDateString();
    return `${startDate} - ${endDate}`;
  };

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 backdrop-blur supports-[backdrop-filter]:bg-neutral-950/60 border-b border-neutral-800">
        <div className="max-w-7xl mx-auto px-4 py-3">
          <div className="text-lg font-semibold">Backtest Results</div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        {/* Summary Stats */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Total ROI</div>
            <div className={`text-2xl font-bold ${summary.totalRoi >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
              {summary.totalRoi >= 0 ? '+' : ''}{summary.totalRoi.toFixed(2)}%
            </div>
          </div>
          
          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Best Coin</div>
            {summary.bestCoin ? (
              <div>
                <div className="text-lg font-semibold">{summary.bestCoin.symbol}</div>
                <div className="text-sm text-emerald-400">+{summary.bestCoin.roi.toFixed(2)}%</div>
              </div>
            ) : (
              <div className="text-neutral-500">--</div>
            )}
          </div>

          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Worst Coin</div>
            {summary.worstCoin ? (
              <div>
                <div className="text-lg font-semibold">{summary.worstCoin.symbol}</div>
                <div className="text-sm text-red-400">{summary.worstCoin.roi.toFixed(2)}%</div>
              </div>
            ) : (
              <div className="text-neutral-500">--</div>
            )}
          </div>

          <div className="card p-4">
            <div className="text-xs text-neutral-400 mb-1">Overall Win Rate</div>
            <div className="text-2xl font-bold">
              {summary.overallWinRate.toFixed(1)}%
            </div>
          </div>
        </div>

        {/* Results Table */}
        <div className="card overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-neutral-900 sticky top-0">
              <tr className="text-left">
                <th className="px-3 py-2 font-semibold text-neutral-300">Coin</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">MA Type</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Timeframe</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Fast/Slow</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Backtest Period</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">ROI %</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Win Rate %</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">DD %</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Profit Factor</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Trades</th>
                <th className="px-3 py-2 font-semibold text-neutral-300">Actions</th>
              </tr>
            </thead>
            <tbody>
              {backtestResults.map((result) => {
                // Skip invalid results in the table too
                if (!result) return null;

                // Safely extract values with fallbacks
                const roi = typeof result.roi === 'number' ? result.roi : 0;
                const winRate = typeof result.winRate === 'number' ? result.winRate : 0;
                const drawdown = typeof result.drawdown === 'number' ? result.drawdown : 0;
                const profitFactor = typeof result.profitFactor === 'number' ? result.profitFactor : 0;
                const tradesCount = typeof result.tradesCount === 'number' ? result.tradesCount : 0;

                return (
                  <tr key={result.id || Math.random()} className="border-t border-neutral-800 hover:bg-neutral-900/50">
                    <td className="px-3 py-2 font-medium">{result.symbol || '--'}</td>
                    <td className="px-3 py-2">{result.maType || '--'}</td>
                    <td className="px-3 py-2">{result.timeframe || '--'}</td>
                    <td className="px-3 py-2">
                      {typeof result.fastPeriod === 'number' && typeof result.slowPeriod === 'number'
                        ? `${result.fastPeriod}/${result.slowPeriod}`
                        : '--'}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {result.backtestStart && result.backtestEnd
                        ? formatPeriod(result.backtestStart, result.backtestEnd)
                        : '--'}
                    </td>
                    <td className={`px-3 py-2 font-medium ${roi >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {roi >= 0 ? '+' : ''}{roi.toFixed(2)}%
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1">
                        {winRate >= 50 ? (
                          <TrendingUp size={14} className="text-emerald-400" />
                        ) : (
                          <TrendingDown size={14} className="text-red-400" />
                        )}
                        {winRate.toFixed(1)}%
                      </div>
                    </td>
                    <td className={`px-3 py-2 ${drawdown > 20 ? 'text-red-400' : ''}`}>
                      {drawdown.toFixed(1)}%
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1">
                        <Activity size={14} className="text-neutral-500" />
                        {profitFactor.toFixed(2)}
                      </div>
                    </td>
                    <td className="px-3 py-2">{tradesCount}</td>
                    <td className="px-3 py-2">
                      {result.id && (
                        <button
                          onClick={() => handleViewTrades(result.id)}
                          className="btn btn-sm flex items-center gap-1"
                        >
                          <Eye size={14} />
                          View Trades
                        </button>
                      )}
                    </td>
                  </tr>
                );
              }).filter(Boolean)} {/* Remove null entries */}

              {backtestResults.length === 0 || backtestResults.every(r => !r) ? (
                <tr>
                  <td colSpan={11} className="px-3 py-6 text-center text-neutral-500">
                    No backtest results available. Run a backtest to see results here.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
}