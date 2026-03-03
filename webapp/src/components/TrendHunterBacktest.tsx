import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'

interface BacktestResult {
  symbol: string
  ltfTimeframe: string
  htfTimeframe: string
  backtestDays: number
  backtestStartTime: string
  backtestEndTime: string
  capital: number
  leverage: number
  direction: string
  boxLookback: number
  hardSlPercent: number
  netRoi: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  maxDrawdown: number
  profitFactor: number
  avgTradePercent: number
  avgWinPercent: number
  avgLossPercent: number
  tradesPerDay: number
  tradeLog: any[]
  equityCurve: { timestamp: number; equity: number }[]
  executionTimeMs: number
}

interface Account {
  id: string
  name: string
  exchange: string
  active: boolean
}

export function TrendHunterBacktest() {
  const navigate = useNavigate()
  
  // Form state
  const [symbol, setSymbol] = useState('BTCUSDT')
  const [marketType, setMarketType] = useState('Futures USD-M')
  const [ltfTimeframe, setLtfTimeframe] = useState('3m')
  const [htfTimeframe, setHtfTimeframe] = useState('1h')
  const [capital, setCapital] = useState(1000)
  const [leverage, setLeverage] = useState(10)
  const [direction, setDirection] = useState<'long' | 'short' | 'both'>('both')
  const [boxLookback, setBoxLookback] = useState(4)
  const [hardSlPercent, setHardSlPercent] = useState(2.0)
  const [backtestDays, setBacktestDays] = useState(7)
  
  // Symbol list
  const [symbols, setSymbols] = useState<string[]>([])
  const [loadingSymbols, setLoadingSymbols] = useState(false)
  
  // Accounts for deployment
  const [accounts, setAccounts] = useState<Account[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState('')
  
  // Backtest state
  const [backtesting, setBacktesting] = useState(false)
  const [backtestResult, setBacktestResult] = useState<BacktestResult | null>(null)
  const [backtestError, setBacktestError] = useState<string | null>(null)
  
  // Deploy state
  const [deploying, setDeploying] = useState(false)
  const [deployError, setDeployError] = useState<string | null>(null)

  // Fetch symbols based on market type
  const fetchSymbols = useCallback(async (mktType: string) => {
    setLoadingSymbols(true)
    try {
      let endpoint = '/api/symbols/futures'
      if (mktType === 'Futures COIN-M') {
        endpoint = '/api/symbols/futures?type=coin'
      } else if (mktType === 'Spot USDT') {
        endpoint = '/api/symbols/spot?quote=USDT'
      } else if (mktType === 'Spot USDC') {
        endpoint = '/api/symbols/spot?quote=USDC'
      }
      
      const res = await fetch(endpoint)
      if (res.ok) {
        const data = await res.json()
        const symbolList = data.symbols || []
        setSymbols(symbolList)
        
        // Auto-select first symbol if current is not in list
        if (symbolList.length > 0 && !symbolList.includes(symbol)) {
          setSymbol(symbolList[0])
        }
      } else {
        console.error('Failed to fetch symbols')
        setSymbols([])
      }
    } catch (err) {
      console.error('Failed to fetch symbols:', err)
      setSymbols([])
    } finally {
      setLoadingSymbols(false)
    }
  }, [symbol])

  // Fetch accounts for deployment
  const fetchAccounts = useCallback(async () => {
    try {
      const res = await fetch('/api/accounts/config')
      if (!res.ok) return
      const data = await res.json()
      const accountList = (data.accounts || []).map((a: any) => ({
        id: a.id,
        name: a.displayName || a.name || a.id,
        exchange: a.exchange,
        active: a.active !== false
      }))
      const activeAccounts = accountList.filter((a: Account) => a.active)
      setAccounts(activeAccounts)
      if (activeAccounts.length > 0 && !selectedAccountId) {
        setSelectedAccountId(activeAccounts[0].id)
      }
    } catch (err) {
      console.error('Failed to fetch accounts:', err)
    }
  }, [selectedAccountId])

  // Fetch symbols on mount and market type change
  useEffect(() => {
    fetchSymbols(marketType)
  }, [marketType, fetchSymbols])

  // Fetch accounts on mount
  useEffect(() => {
    fetchAccounts()
  }, [fetchAccounts])

  // Run backtest
  const runBacktest = async () => {
    setBacktesting(true)
    setBacktestError(null)
    setBacktestResult(null)

    try {
      const res = await fetch('/api/backtest/trend-hunter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          ltfTimeframe,
          htfTimeframe,
          marketType: marketType.includes('Spot') ? 'spot' : 'futures',
          backtestDays,
          capital,
          leverage,
          direction,
          boxLookback,
          hardSlPercent,
          fees: 0.04,
          slippage: 0.02
        })
      })

      if (!res.ok) {
        const errData = await res.json()
        throw new Error(errData.error || 'Backtest failed')
      }

      const result = await res.json()
      setBacktestResult(result)
    } catch (err: any) {
      setBacktestError(err.message)
    } finally {
      setBacktesting(false)
    }
  }

  // Deploy soldier with tested settings
  const deploySoldier = async () => {
    if (!selectedAccountId) {
      setDeployError('Please select an account')
      return
    }

    setDeploying(true)
    setDeployError(null)

    try {
      const res = await fetch('/api/soldiers/trend-hunter/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `TH ${symbol} ${ltfTimeframe}/${htfTimeframe}`,
          symbol,
          accountId: selectedAccountId,
          mode: 'paper', // Default to paper for safety
          direction,
          capital,
          leverage,
          timeframe: ltfTimeframe,
          marketType,
          reinvestmentRate: 0.5,
          profitGoal: 0,
          trendHunterState: {
            htfTimeframe,
            boxLookback,
            hardSlPercent,
            boxTop: null,
            boxBottom: null,
            haOpen: null,
            haClose: null,
            lastHtfTimestamp: null
          }
        })
      })

      if (!res.ok) {
        const errData = await res.json()
        throw new Error(errData.error || 'Failed to create soldier')
      }

      // Success - navigate to Trend Hunter page
      navigate('/trend-hunter')
    } catch (err: any) {
      setDeployError(err.message)
    } finally {
      setDeploying(false)
    }
  }

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white flex items-center gap-3">
          <span className="text-3xl">📊</span>
          Trend Hunter Backtest
        </h1>
        <p className="text-neutral-400 mt-2">
          Test the DBB-HA strategy before deploying a soldier
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Configuration Panel */}
        <div className="lg:col-span-1 bg-neutral-900 border border-neutral-800 rounded-xl p-6">
          <h2 className="text-lg font-semibold text-white mb-6">Configuration</h2>
          
          <div className="space-y-4">
            {/* Market Type */}
            <div>
              <label className="block text-sm text-neutral-400 mb-1">Market Type</label>
              <select
                value={marketType}
                onChange={(e) => setMarketType(e.target.value)}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
              >
                <option value="Futures USD-M">Futures USD-M</option>
                <option value="Futures COIN-M">Futures COIN-M</option>
                <option value="Spot USDT">Spot USDT</option>
                <option value="Spot USDC">Spot USDC</option>
              </select>
            </div>

            {/* Symbol */}
            <div>
              <label className="block text-sm text-neutral-400 mb-1">Symbol</label>
              <div className="relative">
                <select
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500 appearance-none"
                  disabled={loadingSymbols}
                >
                  {loadingSymbols ? (
                    <option>Loading...</option>
                  ) : symbols.length === 0 ? (
                    <option value="">No symbols</option>
                  ) : (
                    symbols.map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))
                  )}
                </select>
                {loadingSymbols && (
                  <div className="absolute right-3 top-1/2 -translate-y-1/2">
                    <div className="animate-spin h-4 w-4 border-2 border-sky-500 border-t-transparent rounded-full"></div>
                  </div>
                )}
              </div>
              <p className="text-xs text-neutral-500 mt-1">{symbols.length} symbols available</p>
            </div>

            {/* Timeframes */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm text-neutral-400 mb-1">LTF (Signal)</label>
                <select
                  value={ltfTimeframe}
                  onChange={(e) => setLtfTimeframe(e.target.value)}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="1m">1m</option>
                  <option value="3m">3m</option>
                  <option value="5m">5m</option>
                  <option value="15m">15m</option>
                </select>
              </div>
              <div>
                <label className="block text-sm text-neutral-400 mb-1">HTF (Box)</label>
                <select
                  value={htfTimeframe}
                  onChange={(e) => setHtfTimeframe(e.target.value)}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="15m">15m</option>
                  <option value="30m">30m</option>
                  <option value="1h">1h</option>
                  <option value="4h">4h</option>
                </select>
              </div>
            </div>

            {/* Capital & Leverage */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Capital ($)</label>
                <input
                  type="number"
                  value={capital}
                  onChange={(e) => setCapital(parseFloat(e.target.value) || 1000)}
                  min="100"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Leverage</label>
                <select
                  value={leverage}
                  onChange={(e) => setLeverage(parseInt(e.target.value))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="5">5x</option>
                  <option value="10">10x</option>
                  <option value="20">20x</option>
                  <option value="50">50x</option>
                </select>
              </div>
            </div>

            {/* Direction */}
            <div>
              <label className="block text-sm text-neutral-400 mb-1">Direction</label>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as 'long' | 'short' | 'both')}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
              >
                <option value="both">Both (Long & Short)</option>
                <option value="long">Long Only</option>
                <option value="short">Short Only</option>
              </select>
            </div>

            {/* Strategy Settings */}
            <div className="pt-4 border-t border-neutral-700">
              <h3 className="text-sm font-medium text-amber-400 mb-3">🎯 DBB-HA Settings</h3>
              
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm text-neutral-400 mb-1">Box Lookback</label>
                  <input
                    type="number"
                    value={boxLookback}
                    onChange={(e) => setBoxLookback(parseInt(e.target.value) || 4)}
                    min="2"
                    max="20"
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-sm text-neutral-400 mb-1">Hard SL %</label>
                  <input
                    type="number"
                    value={hardSlPercent}
                    onChange={(e) => setHardSlPercent(parseFloat(e.target.value) || 2)}
                    min="0.5"
                    max="10"
                    step="0.5"
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>
            </div>

            {/* Backtest Period */}
            <div>
              <label className="block text-sm text-neutral-400 mb-1">Backtest Period</label>
              <select
                value={backtestDays}
                onChange={(e) => setBacktestDays(parseInt(e.target.value))}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
              >
                <option value="3">3 days</option>
                <option value="7">7 days</option>
                <option value="14">14 days</option>
                <option value="30">30 days</option>
              </select>
            </div>

            {/* Run Backtest Button */}
            <button
              onClick={runBacktest}
              disabled={backtesting || !symbol}
              className="w-full mt-4 px-4 py-3 bg-sky-600 hover:bg-sky-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors flex items-center justify-center gap-2"
            >
              {backtesting ? (
                <>
                  <span className="animate-spin h-5 w-5 border-2 border-white border-t-transparent rounded-full"></span>
                  Running Backtest...
                </>
              ) : (
                <>📊 Run Backtest</>
              )}
            </button>
          </div>
        </div>

        {/* Results Panel */}
        <div className="lg:col-span-2 bg-neutral-900 border border-neutral-800 rounded-xl p-6">
          <h2 className="text-lg font-semibold text-white mb-6">Results</h2>

          {/* Initial State */}
          {!backtesting && !backtestResult && !backtestError && (
            <div className="flex flex-col items-center justify-center py-20 text-neutral-500">
              <span className="text-6xl mb-4">📈</span>
              <p>Configure settings and run backtest to see results</p>
            </div>
          )}

          {/* Loading State */}
          {backtesting && (
            <div className="flex flex-col items-center justify-center py-20">
              <div className="animate-spin h-12 w-12 border-4 border-sky-500 border-t-transparent rounded-full mb-4"></div>
              <p className="text-neutral-400">Running backtest...</p>
              <p className="text-neutral-500 text-sm mt-2">Fetching candles and simulating strategy</p>
            </div>
          )}

          {/* Error State */}
          {backtestError && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 text-red-400">
              <p className="font-medium">Backtest Failed</p>
              <p className="text-sm mt-1">{backtestError}</p>
            </div>
          )}

          {/* Results */}
          {backtestResult && !backtesting && (
            <div className="space-y-6">
              {/* Config Summary */}
              <div className="bg-neutral-800/50 rounded-lg p-4">
                <div className="text-sm text-neutral-400 mb-2">Configuration</div>
                <div className="flex flex-wrap gap-3 text-sm">
                  <span className="px-2 py-1 bg-neutral-700 rounded">{backtestResult.symbol}</span>
                  <span className="px-2 py-1 bg-neutral-700 rounded">LTF: {backtestResult.ltfTimeframe}</span>
                  <span className="px-2 py-1 bg-neutral-700 rounded">HTF: {backtestResult.htfTimeframe}</span>
                  <span className="px-2 py-1 bg-neutral-700 rounded">{backtestResult.backtestDays}D</span>
                  <span className="px-2 py-1 bg-neutral-700 rounded">${backtestResult.capital} @ {backtestResult.leverage}x</span>
                  <span className="px-2 py-1 bg-neutral-700 rounded">Direction: {backtestResult.direction}</span>
                </div>
              </div>

              {/* Key Metrics */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-neutral-800 rounded-lg p-4 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Net ROI</div>
                  <div className={`text-2xl font-bold ${backtestResult.netRoi >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {backtestResult.netRoi >= 0 ? '+' : ''}{backtestResult.netRoi.toFixed(2)}%
                  </div>
                </div>
                <div className="bg-neutral-800 rounded-lg p-4 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Win Rate</div>
                  <div className="text-2xl font-bold text-white">
                    {backtestResult.winRate.toFixed(1)}%
                  </div>
                </div>
                <div className="bg-neutral-800 rounded-lg p-4 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Max Drawdown</div>
                  <div className="text-2xl font-bold text-rose-400">
                    -{backtestResult.maxDrawdown.toFixed(2)}%
                  </div>
                </div>
                <div className="bg-neutral-800 rounded-lg p-4 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Profit Factor</div>
                  <div className="text-2xl font-bold text-white">
                    {backtestResult.profitFactor === Infinity ? '∞' : backtestResult.profitFactor.toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Trade Stats */}
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Total Trades</div>
                  <div className="text-lg font-semibold text-white">{backtestResult.totalTrades}</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Wins</div>
                  <div className="text-lg font-semibold text-emerald-400">{backtestResult.winningTrades}</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Losses</div>
                  <div className="text-lg font-semibold text-rose-400">{backtestResult.losingTrades}</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Avg Win</div>
                  <div className="text-lg font-semibold text-emerald-400">+{backtestResult.avgWinPercent.toFixed(2)}%</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                  <div className="text-neutral-500 text-xs mb-1">Avg Loss</div>
                  <div className="text-lg font-semibold text-rose-400">-{backtestResult.avgLossPercent.toFixed(2)}%</div>
                </div>
              </div>

              {/* Equity Curve */}
              {backtestResult.equityCurve.length > 0 && (
                <div className="bg-neutral-800/50 rounded-lg p-4">
                  <div className="text-sm text-neutral-400 mb-3">Equity Curve</div>
                  <div className="h-48 flex items-end gap-px">
                    {(() => {
                      const curve = backtestResult.equityCurve;
                      const step = Math.max(1, Math.floor(curve.length / 100));
                      const sampled = curve.filter((_, i) => i % step === 0);
                      const min = Math.min(...sampled.map(p => p.equity));
                      const max = Math.max(...sampled.map(p => p.equity));
                      const range = max - min || 1;
                      return sampled.map((point, i) => {
                        const height = ((point.equity - min) / range) * 100;
                        const isGreen = point.equity >= backtestResult.capital;
                        return (
                          <div
                            key={i}
                            className={`flex-1 min-w-[2px] ${isGreen ? 'bg-emerald-500' : 'bg-rose-500'}`}
                            style={{ height: `${Math.max(2, height)}%` }}
                            title={`$${point.equity.toFixed(2)}`}
                          />
                        );
                      });
                    })()}
                  </div>
                  <div className="flex justify-between text-xs text-neutral-500 mt-2">
                    <span>{new Date(backtestResult.equityCurve[0]?.timestamp).toLocaleDateString()}</span>
                    <span>{new Date(backtestResult.equityCurve[backtestResult.equityCurve.length - 1]?.timestamp).toLocaleDateString()}</span>
                  </div>
                </div>
              )}

              {/* Trade Log */}
              {backtestResult.tradeLog.length > 0 && (
                <div className="bg-neutral-800/50 rounded-lg p-4">
                  <div className="text-sm text-neutral-400 mb-3">Trade Log (Last 20)</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-neutral-500 text-xs border-b border-neutral-700">
                          <th className="text-left py-2 px-2">#</th>
                          <th className="text-left py-2 px-2">Dir</th>
                          <th className="text-left py-2 px-2">Entry</th>
                          <th className="text-left py-2 px-2">Exit</th>
                          <th className="text-left py-2 px-2">Reason</th>
                          <th className="text-right py-2 px-2">Net P&L</th>
                        </tr>
                      </thead>
                      <tbody>
                        {backtestResult.tradeLog.slice(-20).map((trade: any) => (
                          <tr key={trade.id} className="border-b border-neutral-800 hover:bg-neutral-800/50">
                            <td className="py-2 px-2 text-neutral-400">{trade.id}</td>
                            <td className={`py-2 px-2 ${trade.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {trade.direction.toUpperCase()}
                            </td>
                            <td className="py-2 px-2 text-neutral-300 font-mono text-xs">
                              {trade.entryPrice.toFixed(4)}
                            </td>
                            <td className="py-2 px-2 text-neutral-300 font-mono text-xs">
                              {trade.exitPrice.toFixed(4)}
                            </td>
                            <td className="py-2 px-2 text-neutral-400 text-xs">
                              {trade.exitReason}
                            </td>
                            <td className={`py-2 px-2 text-right font-mono ${trade.netPnlPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {trade.netPnlPercent >= 0 ? '+' : ''}{trade.netPnlPercent.toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Execution Info */}
              <div className="text-xs text-neutral-500 text-center">
                Backtest completed in {backtestResult.executionTimeMs}ms | 
                Period: {new Date(backtestResult.backtestStartTime).toLocaleDateString()} - {new Date(backtestResult.backtestEndTime).toLocaleDateString()}
              </div>

              {/* Deploy Section */}
              <div className="mt-6 pt-6 border-t border-neutral-700">
                <h3 className="text-lg font-semibold text-white mb-4">Deploy Soldier</h3>
                
                <div className="flex items-end gap-4">
                  <div className="flex-1">
                    <label className="block text-sm text-neutral-400 mb-1">Account</label>
                    <select
                      value={selectedAccountId}
                      onChange={(e) => setSelectedAccountId(e.target.value)}
                      className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                    >
                      <option value="">Select account...</option>
                      {accounts.map(acc => (
                        <option key={acc.id} value={acc.id}>{acc.name} ({acc.exchange})</option>
                      ))}
                    </select>
                    {accounts.length === 0 && (
                      <p className="text-xs text-amber-400 mt-1">No active accounts. Configure an account first.</p>
                    )}
                  </div>
                  
                  <button
                    onClick={deploySoldier}
                    disabled={deploying || !selectedAccountId}
                    className="px-6 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors flex items-center gap-2"
                  >
                    {deploying ? (
                      <>
                        <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                        Deploying...
                      </>
                    ) : (
                      <>🚀 Deploy Soldier</>
                    )}
                  </button>
                </div>

                {deployError && (
                  <p className="text-red-400 text-sm mt-2">{deployError}</p>
                )}

                <p className="text-xs text-neutral-500 mt-3">
                  Soldier will be created in Paper mode with the tested configuration.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
