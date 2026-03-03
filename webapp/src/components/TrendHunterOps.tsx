import { useState, useEffect, useCallback } from 'react'
import { useStore } from '../state/store'
import { TrendHunterSoldierModal } from './TrendHunterSoldierModal'
import { Eye, Pause, Play, LogOut, Trash2, Square } from 'lucide-react'

// Trend Hunter State interface (mirrors backend)
interface TrendHunterState {
  boxTop: number | null
  boxBottom: number | null
  haOpen: number | null
  haClose: number | null
  lastHtfTimestamp: number | null
  htfTimeframe: string
  boxLookback: number
  hardSlPercent: number
  pendingSlOrderId?: string
}

interface TrendHunterSoldier {
  id: string
  name: string | null
  symbol: string
  accountId: string
  mode: 'live' | 'paper'
  status: 'active' | 'paused' | 'stopped' | 'exit_only'
  strategyType: 'trend-hunter'
  trendHunterState: TrendHunterState
  direction: 'long' | 'short' | 'both'
  capital: number
  leverage: number
  timeframe: string
  marketType: string
  position: 'flat' | 'long' | 'short'
  entryPrice: number | null
  equity: number
  totalTrades: number
  winningTrades: number
}

interface Account {
  id: string
  name: string
  exchange: string
  active: boolean
}

// Default form state for creating a new Trend Hunter
const defaultFormState = {
  name: '',
  symbol: 'BTCUSDT',
  accountId: '',
  mode: 'paper' as 'live' | 'paper',
  direction: 'both' as 'long' | 'short' | 'both',
  capital: 1000,
  leverage: 10,
  timeframe: '3m',
  marketType: 'Futures USD-M',
  htfTimeframe: '1h',
  boxLookback: 4,
  hardSlPercent: 2.0,
  reinvestmentRate: 0.5,
  profitGoal: 0  // 0 = no limit, reinvest indefinitely
}

// Backtest result interface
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

export function TrendHunterOps() {
  const [soldiers, setSoldiers] = useState<TrendHunterSoldier[]>([])
  const [selectedSoldierId, setSelectedSoldierId] = useState<string | null>(null)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [symbols, setSymbols] = useState<string[]>([])
  const [loadingSymbols, setLoadingSymbols] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [formState, setFormState] = useState(defaultFormState)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  
  // Backtest state
  const [btSymbol, setBtSymbol] = useState('BTCUSDT')
  const [btMarketType, setBtMarketType] = useState('Futures USD-M')
  const [btLtfTimeframe, setBtLtfTimeframe] = useState('3m')
  const [btHtfTimeframe, setBtHtfTimeframe] = useState('1h')
  const [btCapital, setBtCapital] = useState(1000)
  const [btLeverage, setBtLeverage] = useState(10)
  const [btDirection, setBtDirection] = useState<'long' | 'short' | 'both'>('both')
  const [btBoxLookback, setBtBoxLookback] = useState(4)
  const [btHardSlPercent, setBtHardSlPercent] = useState(2.0)
  const [btBacktestDays, setBtBacktestDays] = useState(7)
  const [btSymbols, setBtSymbols] = useState<string[]>([])
  const [btLoadingSymbols, setBtLoadingSymbols] = useState(false)
  const [backtesting, setBacktesting] = useState(false)
  const [backtestResult, setBacktestResult] = useState<BacktestResult | null>(null)
  const [backtestError, setBacktestError] = useState<string | null>(null)
  const [deploying, setDeploying] = useState(false)
  const [deployError, setDeployError] = useState<string | null>(null)

  // Fetch accounts from config endpoint (has proper fields: id, exchange, displayName, active)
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
      console.log(`[TrendHunter] Loaded ${activeAccounts.length} active accounts`)
      setAccounts(activeAccounts)
      // Set default account if not set
      if (activeAccounts.length > 0 && !formState.accountId) {
        setFormState(prev => ({ ...prev, accountId: activeAccounts[0].id }))
      }
    } catch (err) {
      console.error('Failed to fetch accounts:', err)
    }
  }, [formState.accountId])

  // Fetch symbols based on market type
  const fetchSymbols = useCallback(async (marketType: string) => {
    setLoadingSymbols(true)
    try {
      // Determine endpoint based on market type
      let endpoint = '/api/symbols/futures'
      if (marketType === 'Futures COIN-M') {
        endpoint = '/api/symbols/futures?type=coin'
      } else if (marketType === 'Spot USDT') {
        endpoint = '/api/symbols/spot?quote=USDT'
      } else if (marketType === 'Spot USDC') {
        endpoint = '/api/symbols/spot?quote=USDC'
      }
      
      const res = await fetch(endpoint)
      if (res.ok) {
        const data = await res.json()
        const symbolList = data.symbols || []
        setSymbols(symbolList)
        
        // Auto-select first symbol if current is not in list
        if (symbolList.length > 0 && !symbolList.includes(formState.symbol)) {
          setFormState(prev => ({ ...prev, symbol: symbolList[0] }))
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
  }, [formState.symbol])

  // Fetch Trend Hunter soldiers
  const fetchSoldiers = useCallback(async () => {
    try {
      const res = await fetch('/api/soldiers/list')
      if (!res.ok) throw new Error('Failed to fetch soldiers')
      const data = await res.json()
      
      // API returns { soldiers: [...] } - extract the array
      const allSoldiers = Array.isArray(data) ? data : (data.soldiers || [])
      
      // Filter only trend-hunter soldiers
      const thSoldiers = allSoldiers.filter((s: any) => s.strategyType === 'trend-hunter')
      setSoldiers(thSoldiers)
      setError(null)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchSoldiers()
    fetchAccounts()
    const interval = setInterval(fetchSoldiers, 5000) // Refresh every 5s
    return () => clearInterval(interval)
  }, [fetchSoldiers, fetchAccounts])

  // Fetch symbols when modal opens or market type changes
  useEffect(() => {
    if (showCreateModal) {
      fetchSymbols(formState.marketType)
    }
  }, [showCreateModal, formState.marketType, fetchSymbols])

  // Handle form submission
  const handleCreate = async () => {
    if (!formState.accountId) {
      setCreateError('Please select an account')
      return
    }
    if (!formState.symbol.trim()) {
      setCreateError('Please enter a symbol')
      return
    }

    setCreating(true)
    setCreateError(null)

    try {
      const res = await fetch('/api/soldiers/trend-hunter/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: formState.name.trim() || null,
          symbol: formState.symbol.toUpperCase().trim(),
          accountId: formState.accountId,
          mode: formState.mode,
          direction: formState.direction,
          capital: formState.capital,
          leverage: formState.leverage,
          timeframe: formState.timeframe,
          marketType: formState.marketType,
          reinvestmentRate: formState.reinvestmentRate,
          profitGoal: formState.profitGoal,
          trendHunterState: {
            htfTimeframe: formState.htfTimeframe,
            boxLookback: formState.boxLookback,
            hardSlPercent: formState.hardSlPercent,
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
        throw new Error(errData.error || 'Failed to create Trend Hunter')
      }

      // Success - close modal and refresh
      setShowCreateModal(false)
      setFormState(defaultFormState)
      fetchSoldiers()
    } catch (err: any) {
      setCreateError(err.message)
    } finally {
      setCreating(false)
    }
  }

  // Format price with appropriate decimals
  const formatPrice = (price: number | null, symbol: string) => {
    if (price === null) return '-'
    const decimals = symbol.includes('BTC') ? 2 : symbol.includes('ETH') ? 2 : 4
    return price.toFixed(decimals)
  }

  // Format timestamp
  const formatTime = (ts: number | null) => {
    if (!ts) return '-'
    return new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
  }

  // Calculate win rate
  const getWinRate = (wins: number, total: number) => {
    if (total === 0) return '0%'
    return `${((wins / total) * 100).toFixed(1)}%`
  }

  // Get status badge color
  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active': return 'bg-green-500/20 text-green-400 border-green-500/30'
      case 'paused': return 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30'
      case 'stopped': return 'bg-red-500/20 text-red-400 border-red-500/30'
      case 'exit_only': return 'bg-orange-500/20 text-orange-400 border-orange-500/30'
      default: return 'bg-neutral-500/20 text-neutral-400 border-neutral-500/30'
    }
  }

  // Get position badge color
  const getPositionColor = (position: string) => {
    switch (position) {
      case 'long': return 'bg-emerald-500/20 text-emerald-400'
      case 'short': return 'bg-rose-500/20 text-rose-400'
      default: return 'bg-neutral-500/20 text-neutral-400'
    }
  }

  // Fetch backtest symbols based on market type
  const fetchBtSymbols = useCallback(async (mktType: string) => {
    setBtLoadingSymbols(true)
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
        setBtSymbols(symbolList)
        if (symbolList.length > 0 && !symbolList.includes(btSymbol)) {
          setBtSymbol(symbolList[0])
        }
      } else {
        setBtSymbols([])
      }
    } catch (err) {
      console.error('Failed to fetch backtest symbols:', err)
      setBtSymbols([])
    } finally {
      setBtLoadingSymbols(false)
    }
  }, [btSymbol])

  // Fetch backtest symbols on mount and market type change
  useEffect(() => {
    fetchBtSymbols(btMarketType)
  }, [btMarketType, fetchBtSymbols])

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
          symbol: btSymbol,
          ltfTimeframe: btLtfTimeframe,
          htfTimeframe: btHtfTimeframe,
          marketType: btMarketType.includes('Spot') ? 'spot' : 'futures',
          backtestDays: btBacktestDays,
          capital: btCapital,
          leverage: btLeverage,
          direction: btDirection,
          boxLookback: btBoxLookback,
          hardSlPercent: btHardSlPercent,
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
  const deployBacktestedSoldier = async () => {
    if (accounts.length === 0) {
      setDeployError('No accounts available. Please configure an account first.')
      return
    }

    setDeploying(true)
    setDeployError(null)

    try {
      const res = await fetch('/api/soldiers/trend-hunter/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `TH ${btSymbol} ${btLtfTimeframe}/${btHtfTimeframe}`,
          symbol: btSymbol,
          accountId: accounts[0].id,
          mode: 'paper',
          direction: btDirection,
          capital: btCapital,
          leverage: btLeverage,
          timeframe: btLtfTimeframe,
          marketType: btMarketType,
          reinvestmentRate: 0.5,
          profitGoal: 0,
          trendHunterState: {
            htfTimeframe: btHtfTimeframe,
            boxLookback: btBoxLookback,
            hardSlPercent: btHardSlPercent,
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

      // Success - refresh soldiers list
      fetchSoldiers()
      setBacktestResult(null) // Clear backtest results
    } catch (err: any) {
      setDeployError(err.message)
    } finally {
      setDeploying(false)
    }
  }

  // Action handlers
  const handlePauseResume = async (soldierId: string, currentStatus: string) => {
    setActionLoading(soldierId)
    try {
      const newStatus = currentStatus === 'paused' ? 'active' : 'paused'
      const res = await fetch(`/api/soldiers/${soldierId}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      })
      if (!res.ok) throw new Error('Failed to update status')
      fetchSoldiers()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setActionLoading(null)
    }
  }

  const handleExitPosition = async (soldierId: string) => {
    if (!confirm('Exit the current position at market price?')) return
    setActionLoading(soldierId)
    try {
      const res = await fetch(`/api/soldiers/${soldierId}/exit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })
      if (!res.ok) throw new Error('Failed to exit position')
      fetchSoldiers()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setActionLoading(null)
    }
  }

  const handleStopDelete = async (soldierId: string) => {
    if (!confirm('Stop and DELETE this soldier? This action cannot be undone.')) return
    setActionLoading(soldierId)
    try {
      const res = await fetch(`/api/soldiers/${soldierId}`, {
        method: 'DELETE'
      })
      if (!res.ok) throw new Error('Failed to delete soldier')
      fetchSoldiers()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setActionLoading(null)
    }
  }

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center">
        <div className="animate-spin h-8 w-8 border-2 border-sky-500 border-t-transparent rounded-full"></div>
      </div>
    )
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Trend Hunter</h1>
          <p className="text-neutral-400 text-sm mt-1">
            DBB-HA Strategy: Box Breakout + Heikin Ashi Trailing Stop
          </p>
        </div>
        <button
          onClick={() => setShowCreateModal(true)}
          className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg font-medium transition-colors flex items-center gap-2"
        >
          <span>+ New Hunter</span>
        </button>
      </div>

      {/* Error display */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-3 rounded-lg">
          {error}
        </div>
      )}

      {/* ==================== BACKTEST SECTION ==================== */}
      <div className="bg-neutral-900/50 border border-neutral-800 rounded-xl p-6">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <span>📊</span> Backtest Engine
            </h2>
            <p className="text-neutral-400 text-sm mt-1">
              Test the DBB-HA strategy before deploying a soldier
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Configuration Panel */}
          <div className="lg:col-span-1 bg-neutral-800/50 border border-neutral-700 rounded-xl p-5">
            <h3 className="text-lg font-semibold text-white mb-4">Configuration</h3>
            
            <div className="space-y-4">
              {/* Market Type */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Market Type</label>
                <select
                  value={btMarketType}
                  onChange={(e) => setBtMarketType(e.target.value)}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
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
                    value={btSymbol}
                    onChange={(e) => setBtSymbol(e.target.value)}
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500 appearance-none"
                    disabled={btLoadingSymbols}
                  >
                    {btLoadingSymbols ? (
                      <option>Loading...</option>
                    ) : btSymbols.length === 0 ? (
                      <option value="">No symbols</option>
                    ) : (
                      btSymbols.map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))
                    )}
                  </select>
                  {btLoadingSymbols && (
                    <div className="absolute right-3 top-1/2 -translate-y-1/2">
                      <div className="animate-spin h-4 w-4 border-2 border-sky-500 border-t-transparent rounded-full"></div>
                    </div>
                  )}
                </div>
                <p className="text-xs text-neutral-500 mt-1">{btSymbols.length} symbols available</p>
              </div>

              {/* Timeframes */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm text-neutral-400 mb-1">LTF (Signal)</label>
                  <select
                    value={btLtfTimeframe}
                    onChange={(e) => setBtLtfTimeframe(e.target.value)}
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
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
                    value={btHtfTimeframe}
                    onChange={(e) => setBtHtfTimeframe(e.target.value)}
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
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
                    value={btCapital}
                    onChange={(e) => setBtCapital(parseFloat(e.target.value) || 1000)}
                    min="100"
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-sm text-neutral-400 mb-1">Leverage</label>
                  <select
                    value={btLeverage}
                    onChange={(e) => setBtLeverage(parseInt(e.target.value))}
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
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
                  value={btDirection}
                  onChange={(e) => setBtDirection(e.target.value as 'long' | 'short' | 'both')}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
                >
                  <option value="both">Both (Long & Short)</option>
                  <option value="long">Long Only</option>
                  <option value="short">Short Only</option>
                </select>
              </div>

              {/* Strategy Settings */}
              <div className="pt-3 border-t border-neutral-700">
                <h4 className="text-sm font-medium text-amber-400 mb-3">🎯 DBB-HA Settings</h4>
                
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm text-neutral-400 mb-1">Box Lookback</label>
                    <input
                      type="number"
                      value={btBoxLookback}
                      onChange={(e) => setBtBoxLookback(parseInt(e.target.value) || 4)}
                      min="2"
                      max="20"
                      className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-neutral-400 mb-1">Hard SL %</label>
                    <input
                      type="number"
                      value={btHardSlPercent}
                      onChange={(e) => setBtHardSlPercent(parseFloat(e.target.value) || 2)}
                      min="0.5"
                      max="10"
                      step="0.5"
                      className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
                    />
                  </div>
                </div>
              </div>

              {/* Backtest Period */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Backtest Period</label>
                <select
                  value={btBacktestDays}
                  onChange={(e) => setBtBacktestDays(parseInt(e.target.value))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-sky-500"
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
                disabled={backtesting || !btSymbol}
                className="w-full mt-2 px-4 py-3 bg-sky-600 hover:bg-sky-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors flex items-center justify-center gap-2"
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
          <div className="lg:col-span-2 bg-neutral-800/50 border border-neutral-700 rounded-xl p-5">
            <h3 className="text-lg font-semibold text-white mb-4">Results</h3>

            {/* Initial State */}
            {!backtesting && !backtestResult && !backtestError && (
              <div className="flex flex-col items-center justify-center py-16 text-neutral-500">
                <span className="text-5xl mb-4">📈</span>
                <p>Configure settings and run backtest to see results</p>
              </div>
            )}

            {/* Loading State */}
            {backtesting && (
              <div className="flex flex-col items-center justify-center py-16">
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
              <div className="space-y-4">
                {/* Config Summary */}
                <div className="bg-neutral-800/50 rounded-lg p-3">
                  <div className="flex flex-wrap gap-2 text-sm">
                    <span className="px-2 py-1 bg-neutral-700 rounded">{backtestResult.symbol}</span>
                    <span className="px-2 py-1 bg-neutral-700 rounded">LTF: {backtestResult.ltfTimeframe}</span>
                    <span className="px-2 py-1 bg-neutral-700 rounded">HTF: {backtestResult.htfTimeframe}</span>
                    <span className="px-2 py-1 bg-neutral-700 rounded">{backtestResult.backtestDays}D</span>
                    <span className="px-2 py-1 bg-neutral-700 rounded">${backtestResult.capital} @ {backtestResult.leverage}x</span>
                  </div>
                </div>

                {/* Key Metrics */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="bg-neutral-800 rounded-lg p-3 text-center">
                    <div className="text-neutral-500 text-xs mb-1">Net ROI</div>
                    <div className={`text-xl font-bold ${backtestResult.netRoi >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {backtestResult.netRoi >= 0 ? '+' : ''}{backtestResult.netRoi.toFixed(2)}%
                    </div>
                  </div>
                  <div className="bg-neutral-800 rounded-lg p-3 text-center">
                    <div className="text-neutral-500 text-xs mb-1">Win Rate</div>
                    <div className="text-xl font-bold text-white">
                      {backtestResult.winRate.toFixed(1)}%
                    </div>
                  </div>
                  <div className="bg-neutral-800 rounded-lg p-3 text-center">
                    <div className="text-neutral-500 text-xs mb-1">Max Drawdown</div>
                    <div className="text-xl font-bold text-rose-400">
                      -{backtestResult.maxDrawdown.toFixed(2)}%
                    </div>
                  </div>
                  <div className="bg-neutral-800 rounded-lg p-3 text-center">
                    <div className="text-neutral-500 text-xs mb-1">Profit Factor</div>
                    <div className="text-xl font-bold text-white">
                      {backtestResult.profitFactor === Infinity ? '∞' : backtestResult.profitFactor.toFixed(2)}
                    </div>
                  </div>
                </div>

                {/* Trade Stats */}
                <div className="grid grid-cols-5 gap-2">
                  <div className="bg-neutral-800/50 rounded-lg p-2 text-center">
                    <div className="text-neutral-500 text-xs">Trades</div>
                    <div className="text-sm font-semibold text-white">{backtestResult.totalTrades}</div>
                  </div>
                  <div className="bg-neutral-800/50 rounded-lg p-2 text-center">
                    <div className="text-neutral-500 text-xs">Wins</div>
                    <div className="text-sm font-semibold text-emerald-400">{backtestResult.winningTrades}</div>
                  </div>
                  <div className="bg-neutral-800/50 rounded-lg p-2 text-center">
                    <div className="text-neutral-500 text-xs">Losses</div>
                    <div className="text-sm font-semibold text-rose-400">{backtestResult.losingTrades}</div>
                  </div>
                  <div className="bg-neutral-800/50 rounded-lg p-2 text-center">
                    <div className="text-neutral-500 text-xs">Avg Win</div>
                    <div className="text-sm font-semibold text-emerald-400">+{backtestResult.avgWinPercent.toFixed(2)}%</div>
                  </div>
                  <div className="bg-neutral-800/50 rounded-lg p-2 text-center">
                    <div className="text-neutral-500 text-xs">Avg Loss</div>
                    <div className="text-sm font-semibold text-rose-400">-{backtestResult.avgLossPercent.toFixed(2)}%</div>
                  </div>
                </div>

                {/* Equity Curve */}
                {backtestResult.equityCurve.length > 0 && (
                  <div className="bg-neutral-800/50 rounded-lg p-3">
                    <div className="text-sm text-neutral-400 mb-2">Equity Curve</div>
                    <div className="h-32 flex items-end gap-px">
                      {(() => {
                        const curve = backtestResult.equityCurve;
                        const step = Math.max(1, Math.floor(curve.length / 80));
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
                  </div>
                )}

                {/* Trade Log (Last 10) */}
                {backtestResult.tradeLog.length > 0 && (
                  <div className="bg-neutral-800/50 rounded-lg p-3">
                    <div className="text-sm text-neutral-400 mb-2">Trade Log (Last 10)</div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-neutral-500 border-b border-neutral-700">
                            <th className="text-left py-1 px-2">#</th>
                            <th className="text-left py-1 px-2">Dir</th>
                            <th className="text-left py-1 px-2">Entry</th>
                            <th className="text-left py-1 px-2">Exit</th>
                            <th className="text-left py-1 px-2">Reason</th>
                            <th className="text-right py-1 px-2">P&L</th>
                          </tr>
                        </thead>
                        <tbody>
                          {backtestResult.tradeLog.slice(-10).map((trade: any) => (
                            <tr key={trade.id} className="border-b border-neutral-800">
                              <td className="py-1 px-2 text-neutral-400">{trade.id}</td>
                              <td className={`py-1 px-2 ${trade.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {trade.direction.toUpperCase()}
                              </td>
                              <td className="py-1 px-2 text-neutral-300 font-mono">{trade.entryPrice.toFixed(2)}</td>
                              <td className="py-1 px-2 text-neutral-300 font-mono">{trade.exitPrice.toFixed(2)}</td>
                              <td className="py-1 px-2 text-neutral-400">{trade.exitReason}</td>
                              <td className={`py-1 px-2 text-right font-mono ${trade.netPnlPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {trade.netPnlPercent >= 0 ? '+' : ''}{trade.netPnlPercent.toFixed(2)}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Deploy Section */}
                <div className="pt-4 border-t border-neutral-700">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-medium text-white">Deploy Soldier</h4>
                      <p className="text-xs text-neutral-500 mt-1">
                        Create soldier with tested settings (Paper mode)
                      </p>
                    </div>
                    <button
                      onClick={deployBacktestedSoldier}
                      disabled={deploying || accounts.length === 0}
                      className="px-5 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors flex items-center gap-2"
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
                  {accounts.length === 0 && (
                    <p className="text-amber-400 text-xs mt-2">No accounts available. Configure an account first.</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {/* ==================== END BACKTEST SECTION ==================== */}

      {/* ==================== DEPLOYED SOLDIERS ==================== */}
      {/* Empty state */}
      {soldiers.length === 0 && !error && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-12 text-center">
          <div className="text-6xl mb-4">🎯</div>
          <h3 className="text-xl font-semibold text-white mb-2">No Trend Hunters Yet</h3>
          <p className="text-neutral-400 mb-6">
            Create your first Trend Hunter soldier to start trading with the DBB-HA strategy.
          </p>
          <button
            onClick={() => setShowCreateModal(true)}
            className="px-6 py-3 bg-sky-600 hover:bg-sky-500 text-white rounded-lg font-medium transition-colors"
          >
            Create Trend Hunter
          </button>
        </div>
      )}

      {/* Soldiers Grid */}
      {soldiers.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
          {soldiers.map((soldier) => (
            <div
              key={soldier.id}
              className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 hover:border-neutral-700 transition-colors"
            >
              {/* Header */}
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-gradient-to-br from-amber-500 to-orange-600 rounded-lg flex items-center justify-center text-white font-bold">
                    🎯
                  </div>
                  <div>
                    <h3 className="font-semibold text-white">
                      {soldier.name || soldier.symbol}
                    </h3>
                    <p className="text-xs text-neutral-500">{soldier.symbol}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-1 rounded text-xs font-medium border ${getStatusColor(soldier.status || 'active')}`}>
                    {(soldier.status || 'active').toUpperCase()}
                  </span>
                  <span className={`px-2 py-1 rounded text-xs font-medium ${getPositionColor(soldier.position || 'flat')}`}>
                    {(soldier.position || 'flat').toUpperCase()}
                  </span>
                </div>
              </div>

              {/* Box Levels */}
              <div className="bg-neutral-800/50 rounded-lg p-3 mb-3">
                <div className="text-xs text-neutral-500 mb-2 font-medium">BOX LEVELS (1H)</div>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div>
                    <div className="text-neutral-500 text-xs">Top</div>
                    <div className="text-emerald-400 font-mono">
                      {formatPrice(soldier.trendHunterState?.boxTop, soldier.symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="text-neutral-500 text-xs">Bottom</div>
                    <div className="text-rose-400 font-mono">
                      {formatPrice(soldier.trendHunterState?.boxBottom, soldier.symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="text-neutral-500 text-xs">HA_O</div>
                    <div className="text-amber-400 font-mono">
                      {formatPrice(soldier.trendHunterState?.haOpen, soldier.symbol)}
                    </div>
                  </div>
                </div>
                <div className="mt-2 text-xs text-neutral-600">
                  Last HTF: {formatTime(soldier.trendHunterState?.lastHtfTimestamp)}
                </div>
              </div>

              {/* Position Info (if in position) */}
              {soldier.position !== 'flat' && soldier.entryPrice && (
                <div className="bg-neutral-800/50 rounded-lg p-3 mb-3">
                  <div className="text-xs text-neutral-500 mb-2 font-medium">OPEN POSITION</div>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <div className="text-neutral-500 text-xs">Entry</div>
                      <div className="text-white font-mono">
                        {formatPrice(soldier.entryPrice, soldier.symbol)}
                      </div>
                    </div>
                    <div>
                      <div className="text-neutral-500 text-xs">Hard SL ({soldier.trendHunterState?.hardSlPercent}%)</div>
                      <div className="text-red-400 font-mono">
                        {formatPrice(
                          soldier.position === 'long'
                            ? soldier.entryPrice * (1 - (soldier.trendHunterState?.hardSlPercent || 2) / 100)
                            : soldier.entryPrice * (1 + (soldier.trendHunterState?.hardSlPercent || 2) / 100),
                          soldier.symbol
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Stats */}
              <div className="grid grid-cols-4 gap-2 text-center text-sm">
                <div>
                  <div className="text-neutral-500 text-xs">Capital</div>
                  <div className="text-white font-medium">${(soldier.capital ?? 0).toFixed(0)}</div>
                </div>
                <div>
                  <div className="text-neutral-500 text-xs">Leverage</div>
                  <div className="text-white font-medium">{soldier.leverage ?? 10}x</div>
                </div>
                <div>
                  <div className="text-neutral-500 text-xs">Trades</div>
                  <div className="text-white font-medium">{soldier.totalTrades ?? 0}</div>
                </div>
                <div>
                  <div className="text-neutral-500 text-xs">Win Rate</div>
                  <div className="text-white font-medium">
                    {getWinRate(soldier.winningTrades ?? 0, soldier.totalTrades ?? 0)}
                  </div>
                </div>
              </div>

              {/* Mode & Direction badges */}
              <div className="flex items-center gap-2 mt-3 pt-3 border-t border-neutral-800">
                <span className={`px-2 py-0.5 rounded text-xs ${
                  soldier.mode === 'live' 
                    ? 'bg-green-500/20 text-green-400' 
                    : 'bg-blue-500/20 text-blue-400'
                }`}>
                  {(soldier.mode || 'paper').toUpperCase()}
                </span>
                <span className="px-2 py-0.5 rounded text-xs bg-neutral-700 text-neutral-300">
                  {(soldier.direction || 'both').toUpperCase()}
                </span>
                <span className="px-2 py-0.5 rounded text-xs bg-neutral-700 text-neutral-300">
                  {soldier.timeframe || '3m'}
                </span>
                <span className="px-2 py-0.5 rounded text-xs bg-neutral-700 text-neutral-300">
                  {soldier.marketType || 'Futures'}
                </span>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2 mt-3 pt-3 border-t border-neutral-800">
                <button
                  onClick={() => setSelectedSoldierId(soldier.id)}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium rounded-lg transition-colors"
                  title="View Details"
                >
                  <Eye size={14} />
                  Details
                </button>
                <button
                  onClick={() => handlePauseResume(soldier.id, soldier.status)}
                  disabled={actionLoading === soldier.id}
                  className={`flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium rounded-lg transition-colors ${
                    soldier.status === 'paused'
                      ? 'bg-green-600 hover:bg-green-500 text-white'
                      : 'bg-yellow-600 hover:bg-yellow-500 text-white'
                  }`}
                  title={soldier.status === 'paused' ? 'Resume' : 'Pause'}
                >
                  {actionLoading === soldier.id ? (
                    <span className="animate-spin h-3 w-3 border-2 border-white border-t-transparent rounded-full"></span>
                  ) : soldier.status === 'paused' ? (
                    <Play size={14} />
                  ) : (
                    <Pause size={14} />
                  )}
                </button>
                {soldier.position && soldier.position !== 'flat' && (
                  <button
                    onClick={() => handleExitPosition(soldier.id)}
                    disabled={actionLoading === soldier.id}
                    className="flex items-center justify-center gap-1 px-3 py-2 bg-orange-600 hover:bg-orange-500 text-white text-xs font-medium rounded-lg transition-colors"
                    title="Exit Position"
                  >
                    <LogOut size={14} />
                  </button>
                )}
                <button
                  onClick={() => handleStopDelete(soldier.id)}
                  disabled={actionLoading === soldier.id}
                  className="flex items-center justify-center gap-1 px-3 py-2 bg-red-600 hover:bg-red-500 text-white text-xs font-medium rounded-lg transition-colors"
                  title="Stop & Delete"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Soldier Details Modal */}
      {selectedSoldierId && (
        <TrendHunterSoldierModal
          soldierId={selectedSoldierId}
          onClose={() => setSelectedSoldierId(null)}
          onRefresh={fetchSoldiers}
        />
      )}

      {/* Create Trend Hunter Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-white">Create Trend Hunter Soldier</h2>
              <button
                onClick={() => { setShowCreateModal(false); setCreateError(null); }}
                className="text-neutral-400 hover:text-white text-2xl"
              >
                ×
              </button>
            </div>

            {/* Error display */}
            {createError && (
              <div className="bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-3 rounded-lg mb-4">
                {createError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Name (optional) */}
              <div className="md:col-span-2">
                <label className="block text-sm text-neutral-400 mb-1">Name (optional)</label>
                <input
                  type="text"
                  value={formState.name}
                  onChange={(e) => setFormState(prev => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g., BTC Hunter #1"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white placeholder-neutral-500 focus:outline-none focus:border-sky-500"
                />
              </div>

              {/* Market Type - moved up to control symbol list */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Market Type</label>
                <select
                  value={formState.marketType}
                  onChange={(e) => setFormState(prev => ({ ...prev, marketType: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="Futures USD-M">Futures USD-M</option>
                  <option value="Futures COIN-M">Futures COIN-M</option>
                  <option value="Spot USDT">Spot USDT</option>
                  <option value="Spot USDC">Spot USDC</option>
                </select>
              </div>

              {/* Symbol Dropdown */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Symbol *</label>
                <div className="relative">
                  <select
                    value={formState.symbol}
                    onChange={(e) => setFormState(prev => ({ ...prev, symbol: e.target.value }))}
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500 appearance-none"
                    disabled={loadingSymbols}
                  >
                    {loadingSymbols ? (
                      <option>Loading symbols...</option>
                    ) : symbols.length === 0 ? (
                      <option value="">No symbols available</option>
                    ) : (
                      symbols.map(sym => (
                        <option key={sym} value={sym}>{sym}</option>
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

              {/* Account */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Account *</label>
                <select
                  value={formState.accountId}
                  onChange={(e) => setFormState(prev => ({ ...prev, accountId: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="">Select account...</option>
                  {accounts.map(acc => (
                    <option key={acc.id} value={acc.id}>{acc.name} ({acc.exchange})</option>
                  ))}
                </select>
                {accounts.length === 0 && (
                  <p className="text-xs text-amber-400 mt-1">No active accounts found. Please configure an account first.</p>
                )}
              </div>

              {/* Mode */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Mode</label>
                <select
                  value={formState.mode}
                  onChange={(e) => setFormState(prev => ({ ...prev, mode: e.target.value as 'live' | 'paper' }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="paper">Paper Trading</option>
                  <option value="live">Live Trading</option>
                </select>
              </div>

              {/* Direction */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Direction Filter</label>
                <select
                  value={formState.direction}
                  onChange={(e) => setFormState(prev => ({ ...prev, direction: e.target.value as 'long' | 'short' | 'both' }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="both">Both (Long & Short)</option>
                  <option value="long">Long Only</option>
                  <option value="short">Short Only</option>
                </select>
              </div>

              {/* Capital */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Capital (USDT)</label>
                <input
                  type="number"
                  value={formState.capital}
                  onChange={(e) => setFormState(prev => ({ ...prev, capital: parseFloat(e.target.value) || 0 }))}
                  min="10"
                  step="10"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                />
              </div>

              {/* Leverage */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Leverage</label>
                <select
                  value={formState.leverage}
                  onChange={(e) => setFormState(prev => ({ ...prev, leverage: parseInt(e.target.value) }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  {[1, 2, 3, 5, 10, 15, 20, 25, 50, 75, 100].map(lev => (
                    <option key={lev} value={lev}>{lev}x</option>
                  ))}
                </select>
              </div>

              {/* Reinvestment Rate */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Reinvestment Rate</label>
                <select
                  value={formState.reinvestmentRate}
                  onChange={(e) => setFormState(prev => ({ ...prev, reinvestmentRate: parseFloat(e.target.value) }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="0">0% (Fixed Capital)</option>
                  <option value="0.25">25%</option>
                  <option value="0.5">50%</option>
                  <option value="0.75">75%</option>
                  <option value="1">100% (Full Compound)</option>
                </select>
              </div>

              {/* Reinvestment Target (Profit Goal) */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Reinvestment Target (USDT)</label>
                <input
                  type="number"
                  value={formState.profitGoal}
                  onChange={(e) => setFormState(prev => ({ ...prev, profitGoal: parseFloat(e.target.value) || 0 }))}
                  min="0"
                  step="100"
                  placeholder="0 = No limit"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white placeholder-neutral-500 focus:outline-none focus:border-sky-500"
                />
                <p className="text-xs text-neutral-500 mt-1">
                  Stop reinvesting profits after reaching this equity. 0 = reinvest indefinitely.
                </p>
              </div>

              {/* Strategy Settings Section */}
              <div className="md:col-span-2 mt-4">
                <h3 className="text-lg font-semibold text-amber-400 mb-3 flex items-center gap-2">
                  <span>🎯</span> DBB-HA Strategy Settings
                </h3>
              </div>

              {/* LTF Timeframe */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Signal Timeframe (LTF)</label>
                <select
                  value={formState.timeframe}
                  onChange={(e) => setFormState(prev => ({ ...prev, timeframe: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="1m">1 minute</option>
                  <option value="3m">3 minutes</option>
                  <option value="5m">5 minutes</option>
                  <option value="15m">15 minutes</option>
                </select>
              </div>

              {/* HTF Timeframe */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Box Timeframe (HTF)</label>
                <select
                  value={formState.htfTimeframe}
                  onChange={(e) => setFormState(prev => ({ ...prev, htfTimeframe: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                >
                  <option value="15m">15 minutes</option>
                  <option value="30m">30 minutes</option>
                  <option value="1h">1 hour</option>
                  <option value="4h">4 hours</option>
                </select>
              </div>

              {/* Box Lookback */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Box Lookback (candles)</label>
                <input
                  type="number"
                  value={formState.boxLookback}
                  onChange={(e) => setFormState(prev => ({ ...prev, boxLookback: parseInt(e.target.value) || 4 }))}
                  min="2"
                  max="20"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                />
                <p className="text-xs text-neutral-500 mt-1">Number of HTF candles for Box Top/Bottom</p>
              </div>

              {/* Hard Stop Loss */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Hard Stop Loss (%)</label>
                <input
                  type="number"
                  value={formState.hardSlPercent}
                  onChange={(e) => setFormState(prev => ({ ...prev, hardSlPercent: parseFloat(e.target.value) || 2 }))}
                  min="0.5"
                  max="10"
                  step="0.5"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-sky-500"
                />
                <p className="text-xs text-neutral-500 mt-1">Maximum loss per trade</p>
              </div>
            </div>

            {/* Strategy Summary */}
            <div className="mt-6 p-4 bg-neutral-800/50 rounded-lg border border-neutral-700">
              <h4 className="text-sm font-medium text-neutral-300 mb-2">Strategy Summary</h4>
              <ul className="text-xs text-neutral-400 space-y-1">
                <li>• Box levels calculated from last <span className="text-amber-400">{formState.boxLookback}</span> closed <span className="text-amber-400">{formState.htfTimeframe}</span> candles</li>
                <li>• Entry/exit signals on <span className="text-amber-400">{formState.timeframe}</span> candle close</li>
                <li>• Long entry: Close above Box Top | Short entry: Close below Box Bottom</li>
                <li>• Exit: Close crosses HA_O (Heikin Ashi Open)</li>
                <li>• Hard stop-loss at <span className="text-red-400">{formState.hardSlPercent}%</span> from entry</li>
              </ul>
            </div>

            {/* Action Buttons */}
            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => { setShowCreateModal(false); setCreateError(null); }}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
                disabled={creating}
              >
                Cancel
              </button>
              <button
                onClick={handleCreate}
                disabled={creating || !formState.accountId}
                className="px-6 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white rounded-lg font-medium transition-colors flex items-center gap-2"
              >
                {creating ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Creating...
                  </>
                ) : (
                  <>Create Trend Hunter</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
