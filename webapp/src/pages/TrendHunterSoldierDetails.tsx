import { useState, useEffect, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { 
  ArrowLeft, 
  Activity, 
  FileText, 
  TrendingUp, 
  Settings, 
  History,
  RefreshCw,
  DollarSign,
  Target,
  Shield,
  AlertCircle,
  Download,
  Filter
} from 'lucide-react'

interface TrendHunterState {
  boxTop: number | null
  boxBottom: number | null
  haOpen: number | null
  haClose: number | null
  lastHtfTimestamp: number | null
  htfTimeframe: string
  boxLookback: number
  hardSlPercent: number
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
  entryTime: number | null
  equity: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  reinvestmentRate: number
  profitGoal: number
  createdAt?: number
  startedAt?: number
}

interface TradeRecord {
  id: number
  source: 'live' | 'paper'
  symbol: string
  entryTime: number
  exitTime: number
  direction: 'long' | 'short'
  entryPrice: number
  exitPrice: number
  fees: number
  netPnl: number
  netPnlPercent: number
  reinvestPercent: number
  exitReason: string
}

interface SignalRecord {
  timestamp: number
  status: 'live' | 'backfilled'
  strategy: string
  boxTop: number | null
  boxBottom: number | null
  haOpen: number | null
  close: number
  position: 'flat' | 'long' | 'short'
  signal: 'none' | 'entry_long' | 'entry_short' | 'exit_long' | 'exit_short'
}

interface PerformanceData {
  currentEquity: number
  startingCapital: number
  livePnl: number
  livePnlPercent: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  maxDrawdown: number
  profitFactor: number
  avgWinPercent: number
  avgLossPercent: number
  equityCurve: { timestamp: number; equity: number }[]
}

export function TrendHunterSoldierDetails() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  
  const [activeTab, setActiveTab] = useState('overview')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  
  // Data states
  const [soldier, setSoldier] = useState<TrendHunterSoldier | null>(null)
  const [trades, setTrades] = useState<TradeRecord[]>([])
  const [signals, setSignals] = useState<SignalRecord[]>([])
  const [performance, setPerformance] = useState<PerformanceData | null>(null)
  
  // Configure tab state
  const [configForm, setConfigForm] = useState({
    symbol: '',
    ltfTimeframe: '3m',
    htfTimeframe: '1h',
    capital: 1000,
    leverage: 10,
    direction: 'both' as 'long' | 'short' | 'both',
    boxLookback: 4,
    hardSlPercent: 2.0
  })
  const [symbols, setSymbols] = useState<string[]>([])
  const [loadingSymbols, setLoadingSymbols] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  
  // Reassign tab state
  const [reassignSymbol, setReassignSymbol] = useState('')
  const [reassigning, setReassigning] = useState(false)
  const [showReassignConfirm, setShowReassignConfirm] = useState(false)
  
  // Signal log filter
  const [signalFilter, setSignalFilter] = useState<'all' | 'actions' | 'entries' | 'exits'>('all')

  // Fetch soldier details
  const fetchSoldierDetails = useCallback(async () => {
    if (!id) return
    
    try {
      setLoading(true)
      const res = await fetch(`/api/soldiers/trend-hunter/${id}`)
      if (!res.ok) {
        throw new Error('Failed to fetch soldier details')
      }
      const data = await res.json()
      setSoldier(data.soldier)
      setPerformance(data.performance)
      
      // Initialize config form
      if (data.soldier) {
        setConfigForm({
          symbol: data.soldier.symbol,
          ltfTimeframe: data.soldier.timeframe,
          htfTimeframe: data.soldier.trendHunterState?.htfTimeframe || '1h',
          capital: data.soldier.capital,
          leverage: data.soldier.leverage,
          direction: data.soldier.direction,
          boxLookback: data.soldier.trendHunterState?.boxLookback || 4,
          hardSlPercent: data.soldier.trendHunterState?.hardSlPercent || 2.0
        })
      }
      
      setError(null)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [id])

  // Fetch trades
  const fetchTrades = useCallback(async () => {
    if (!id) return
    try {
      const res = await fetch(`/api/soldiers/trend-hunter/${id}/trades`)
      if (res.ok) {
        const data = await res.json()
        setTrades(data.trades || [])
      }
    } catch (err) {
      console.error('Failed to fetch trades:', err)
    }
  }, [id])

  // Fetch signals
  const fetchSignals = useCallback(async () => {
    if (!id) return
    try {
      const res = await fetch(`/api/soldiers/trend-hunter/${id}/signals`)
      if (res.ok) {
        const data = await res.json()
        setSignals(data.signals || [])
      }
    } catch (err) {
      console.error('Failed to fetch signals:', err)
    }
  }, [id])

  // Fetch symbols
  const fetchSymbols = useCallback(async () => {
    if (!soldier) return
    setLoadingSymbols(true)
    try {
      let endpoint = '/api/symbols/futures'
      if (soldier.marketType === 'Futures COIN-M') {
        endpoint = '/api/symbols/futures?type=coin'
      } else if (soldier.marketType === 'Spot USDT') {
        endpoint = '/api/symbols/spot?quote=USDT'
      } else if (soldier.marketType === 'Spot USDC') {
        endpoint = '/api/symbols/spot?quote=USDC'
      }
      
      const res = await fetch(endpoint)
      if (res.ok) {
        const data = await res.json()
        setSymbols(data.symbols || [])
      }
    } catch (err) {
      console.error('Failed to fetch symbols:', err)
    } finally {
      setLoadingSymbols(false)
    }
  }, [soldier])

  useEffect(() => {
    fetchSoldierDetails()
  }, [fetchSoldierDetails])

  useEffect(() => {
    if (activeTab === 'tradelog') fetchTrades()
    if (activeTab === 'signallog') fetchSignals()
    if (activeTab === 'configure' || activeTab === 'reassign') fetchSymbols()
  }, [activeTab, fetchTrades, fetchSignals, fetchSymbols])

  // Save configuration
  const saveConfig = async () => {
    if (!id) return
    setSaving(true)
    setSaveError(null)
    
    try {
      const res = await fetch(`/api/soldiers/trend-hunter/${id}/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(configForm)
      })
      
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to save configuration')
      }
      
      // Refresh soldier data
      await fetchSoldierDetails()
    } catch (err: any) {
      setSaveError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // Reassign soldier to new coin
  const reassignSoldier = async () => {
    if (!id || !reassignSymbol) return
    setReassigning(true)
    
    try {
      const res = await fetch(`/api/soldiers/trend-hunter/${id}/reassign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newSymbol: reassignSymbol })
      })
      
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to reassign soldier')
      }
      
      setShowReassignConfirm(false)
      setReassignSymbol('')
      await fetchSoldierDetails()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setReassigning(false)
    }
  }

  // Export trades to CSV
  const exportTradesCSV = () => {
    if (trades.length === 0) return
    
    const headers = ['ID', 'Source', 'Symbol', 'Entry Time', 'Exit Time', 'Direction', 'Entry Price', 'Exit Price', 'Fees', 'Net P&L', 'Net P&L %', 'Reinvest %', 'Exit Reason']
    const rows = trades.map(t => [
      t.id,
      t.source,
      t.symbol,
      new Date(t.entryTime).toISOString(),
      new Date(t.exitTime).toISOString(),
      t.direction,
      t.entryPrice.toFixed(6),
      t.exitPrice.toFixed(6),
      t.fees.toFixed(4),
      t.netPnl.toFixed(2),
      t.netPnlPercent.toFixed(2),
      t.reinvestPercent.toFixed(2),
      t.exitReason
    ])
    
    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `trend-hunter-trades-${soldier?.symbol}-${Date.now()}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  // Filter signals
  const filteredSignals = signals.filter(s => {
    if (signalFilter === 'all') return true
    if (signalFilter === 'actions') return s.signal !== 'none'
    if (signalFilter === 'entries') return s.signal.startsWith('entry')
    if (signalFilter === 'exits') return s.signal.startsWith('exit')
    return true
  })

  const tabs = [
    { id: 'overview', label: 'Overview', icon: Activity },
    { id: 'configure', label: 'Configure', icon: Settings },
    { id: 'performance', label: 'Performance', icon: TrendingUp },
    { id: 'tradelog', label: 'Trade Log', icon: FileText },
    { id: 'signallog', label: 'Signal Log', icon: History },
    { id: 'reassign', label: 'Reassign', icon: RefreshCw }
  ]

  if (loading) {
    return (
      <div className="min-h-screen bg-neutral-950 flex items-center justify-center">
        <div className="text-neutral-400">Loading soldier details...</div>
      </div>
    )
  }

  if (error || !soldier) {
    return (
      <div className="min-h-screen bg-neutral-950 p-8">
        <div className="max-w-7xl mx-auto">
          <button
            onClick={() => navigate('/')}
            className="flex items-center gap-2 text-neutral-400 hover:text-neutral-200 mb-4"
          >
            <ArrowLeft size={16} />
            Back
          </button>
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4 flex items-center gap-3">
            <AlertCircle className="text-red-400" size={20} />
            <div className="text-red-400">{error || 'Soldier not found'}</div>
          </div>
        </div>
      </div>
    )
  }

  const formatTime = (ts: number | null) => {
    if (!ts) return '-'
    return new Date(ts).toLocaleString()
  }

  const formatPrice = (price: number | null) => {
    if (price === null) return '-'
    return price.toFixed(soldier.symbol.includes('BTC') ? 2 : 4)
  }

  return (
    <div className="min-h-screen bg-neutral-950">
      {/* Header */}
      <header className="border-b border-neutral-800 bg-neutral-900/50 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <button
                onClick={() => navigate('/')}
                className="flex items-center gap-2 text-neutral-400 hover:text-neutral-200"
              >
                <ArrowLeft size={16} />
                Back
              </button>
              <div className="flex items-center gap-3">
                <Shield className={
                  soldier.status === 'active' ? 'text-emerald-400' :
                  soldier.status === 'paused' ? 'text-yellow-400' :
                  soldier.status === 'exit_only' ? 'text-orange-400' :
                  'text-neutral-400'
                } size={20} />
                <div>
                  <h1 className="text-xl font-semibold flex items-center gap-2">
                    <span className="text-amber-400">🎯</span>
                    {soldier.name || `TH ${soldier.symbol}`}
                  </h1>
                  <div className="flex items-center gap-4 text-sm text-neutral-400">
                    <span>{soldier.symbol}</span>
                    <span className={`px-2 py-0.5 rounded text-xs ${
                      soldier.status === 'active' ? 'bg-emerald-500/20 text-emerald-400' :
                      soldier.status === 'paused' ? 'bg-yellow-500/20 text-yellow-400' :
                      soldier.status === 'exit_only' ? 'bg-orange-500/20 text-orange-400' :
                      'bg-neutral-800 text-neutral-400'
                    }`}>
                      {soldier.status?.toUpperCase()}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-xs ${
                      soldier.mode === 'live' ? 'bg-green-500/20 text-green-400' : 'bg-blue-500/20 text-blue-400'
                    }`}>
                      {soldier.mode?.toUpperCase()}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Quick Stats */}
            <div className="flex items-center gap-6">
              <div className="text-right">
                <div className="text-xs text-neutral-500">Capital</div>
                <div className="text-lg font-semibold">${soldier.capital.toFixed(2)}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-neutral-500">Equity</div>
                <div className="text-lg font-semibold">${soldier.equity.toFixed(2)}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-neutral-500">Position</div>
                <div className={`text-lg font-semibold ${
                  soldier.position === 'long' ? 'text-emerald-400' :
                  soldier.position === 'short' ? 'text-rose-400' :
                  'text-neutral-400'
                }`}>
                  {soldier.position?.toUpperCase() || 'FLAT'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Tabs */}
      <div className="border-b border-neutral-800 bg-neutral-900/30">
        <div className="max-w-7xl mx-auto px-4">
          <div className="flex gap-1">
            {tabs.map(tab => {
              const Icon = tab.icon
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors border-b-2 ${
                    activeTab === tab.id
                      ? 'border-amber-500 text-amber-400'
                      : 'border-transparent text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  <Icon size={16} />
                  {tab.label}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <main className="max-w-7xl mx-auto px-4 py-6">
        {/* Overview Tab */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* Status Cards */}
            <div className="grid grid-cols-4 gap-4">
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Status</div>
                <div className={`text-xl font-semibold ${
                  soldier.status === 'active' ? 'text-emerald-400' :
                  soldier.status === 'paused' ? 'text-yellow-400' :
                  'text-neutral-400'
                }`}>
                  {soldier.status?.toUpperCase()}
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Mode</div>
                <div className={`text-xl font-semibold ${
                  soldier.mode === 'live' ? 'text-green-400' : 'text-blue-400'
                }`}>
                  {soldier.mode?.toUpperCase()}
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Leverage</div>
                <div className="text-xl font-semibold text-white">{soldier.leverage}x</div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Direction</div>
                <div className="text-xl font-semibold text-white">{soldier.direction?.toUpperCase()}</div>
              </div>
            </div>

            {/* Current Position */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Current Position</h3>
              <div className="grid grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Position</div>
                  <div className={`text-2xl font-bold ${
                    soldier.position === 'long' ? 'text-emerald-400' :
                    soldier.position === 'short' ? 'text-rose-400' :
                    'text-neutral-400'
                  }`}>
                    {soldier.position?.toUpperCase() || 'FLAT'}
                  </div>
                </div>
                {soldier.position !== 'flat' && (
                  <>
                    <div>
                      <div className="text-xs text-neutral-500 mb-1">Entry Price</div>
                      <div className="text-xl font-semibold text-white font-mono">
                        {formatPrice(soldier.entryPrice)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-neutral-500 mb-1">Entry Time</div>
                      <div className="text-sm text-neutral-300">
                        {formatTime(soldier.entryTime)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-neutral-500 mb-1">Hard SL ({soldier.trendHunterState?.hardSlPercent}%)</div>
                      <div className="text-xl font-semibold text-rose-400 font-mono">
                        {soldier.entryPrice && formatPrice(
                          soldier.position === 'long'
                            ? soldier.entryPrice * (1 - (soldier.trendHunterState?.hardSlPercent || 2) / 100)
                            : soldier.entryPrice * (1 + (soldier.trendHunterState?.hardSlPercent || 2) / 100)
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Box Levels */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                <span className="text-amber-400">🎯</span>
                DBB-HA Levels
              </h3>
              <div className="grid grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Box Top</div>
                  <div className="text-xl font-semibold text-emerald-400 font-mono">
                    {formatPrice(soldier.trendHunterState?.boxTop)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Box Bottom</div>
                  <div className="text-xl font-semibold text-rose-400 font-mono">
                    {formatPrice(soldier.trendHunterState?.boxBottom)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-neutral-500 mb-1">HA Open (Exit)</div>
                  <div className="text-xl font-semibold text-sky-400 font-mono">
                    {formatPrice(soldier.trendHunterState?.haOpen)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Last HTF Update</div>
                  <div className="text-sm text-neutral-300">
                    {formatTime(soldier.trendHunterState?.lastHtfTimestamp)}
                  </div>
                </div>
              </div>
              <div className="mt-4 pt-4 border-t border-neutral-800 text-sm text-neutral-500">
                <span>HTF: {soldier.trendHunterState?.htfTimeframe || '1h'}</span>
                <span className="mx-2">•</span>
                <span>LTF: {soldier.timeframe}</span>
                <span className="mx-2">•</span>
                <span>Box Lookback: {soldier.trendHunterState?.boxLookback || 4} candles</span>
              </div>
            </div>

            {/* Reinvestment Mode */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Reinvestment Settings</h3>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Mode</div>
                  <div className="text-xl font-semibold text-white">
                    {soldier.reinvestmentRate > 0 ? 'Auto' : 'Manual'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Reinvestment Rate</div>
                  <div className="text-xl font-semibold text-white">
                    {(soldier.reinvestmentRate * 100).toFixed(0)}%
                  </div>
                </div>
                <div>
                  <div className="text-xs text-neutral-500 mb-1">Profit Goal</div>
                  <div className="text-xl font-semibold text-white">
                    {soldier.profitGoal > 0 ? `$${soldier.profitGoal.toFixed(0)}` : 'Unlimited'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Configure Tab */}
        {activeTab === 'configure' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <h3 className="text-lg font-semibold mb-6">Configuration</h3>
            
            {saveError && (
              <div className="bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-3 rounded-lg mb-4">
                {saveError}
              </div>
            )}
            
            <div className="grid grid-cols-2 gap-6">
              {/* Symbol */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Symbol</label>
                <select
                  value={configForm.symbol}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, symbol: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                  disabled={loadingSymbols}
                >
                  {loadingSymbols ? (
                    <option>Loading...</option>
                  ) : (
                    symbols.map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))
                  )}
                </select>
              </div>

              {/* LTF Timeframe */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">LTF (Signal)</label>
                <select
                  value={configForm.ltfTimeframe}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, ltfTimeframe: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                >
                  <option value="1m">1m</option>
                  <option value="3m">3m</option>
                  <option value="5m">5m</option>
                  <option value="15m">15m</option>
                </select>
              </div>

              {/* HTF Timeframe */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">HTF (Box)</label>
                <select
                  value={configForm.htfTimeframe}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, htfTimeframe: e.target.value }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                >
                  <option value="15m">15m</option>
                  <option value="30m">30m</option>
                  <option value="1h">1h</option>
                  <option value="4h">4h</option>
                </select>
              </div>

              {/* Capital */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Capital ($)</label>
                <input
                  type="number"
                  value={configForm.capital}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, capital: parseFloat(e.target.value) || 0 }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                />
              </div>

              {/* Leverage */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Leverage</label>
                <select
                  value={configForm.leverage}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, leverage: parseInt(e.target.value) }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                >
                  <option value="5">5x</option>
                  <option value="10">10x</option>
                  <option value="20">20x</option>
                  <option value="50">50x</option>
                </select>
              </div>

              {/* Direction */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Direction</label>
                <select
                  value={configForm.direction}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, direction: e.target.value as any }))}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                >
                  <option value="both">Both</option>
                  <option value="long">Long Only</option>
                  <option value="short">Short Only</option>
                </select>
              </div>

              {/* Box Lookback */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Box Lookback</label>
                <input
                  type="number"
                  value={configForm.boxLookback}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, boxLookback: parseInt(e.target.value) || 4 }))}
                  min="2"
                  max="20"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                />
              </div>

              {/* Hard SL % */}
              <div>
                <label className="block text-sm text-neutral-400 mb-1">Hard SL %</label>
                <input
                  type="number"
                  value={configForm.hardSlPercent}
                  onChange={(e) => setConfigForm(prev => ({ ...prev, hardSlPercent: parseFloat(e.target.value) || 2 }))}
                  min="0.5"
                  max="10"
                  step="0.5"
                  className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end">
              <button
                onClick={saveConfig}
                disabled={saving}
                className="px-6 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-neutral-600 text-white font-medium rounded-lg transition-colors flex items-center gap-2"
              >
                {saving ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Saving...
                  </>
                ) : (
                  'Apply Changes'
                )}
              </button>
            </div>
          </div>
        )}

        {/* Performance Tab */}
        {activeTab === 'performance' && (
          <div className="space-y-6">
            {/* Key Metrics */}
            <div className="grid grid-cols-4 gap-4">
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Live P&L</span>
                  <DollarSign size={14} className="text-neutral-600" />
                </div>
                <div className={`text-xl font-semibold ${
                  (performance?.livePnlPercent || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {(performance?.livePnlPercent || 0) >= 0 ? '+' : ''}{(performance?.livePnlPercent || 0).toFixed(2)}%
                </div>
                <div className={`text-sm ${
                  (performance?.livePnl || 0) >= 0 ? 'text-emerald-400/70' : 'text-rose-400/70'
                }`}>
                  ${(performance?.livePnl || 0).toFixed(2)}
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Win Rate</span>
                  <Target size={14} className="text-neutral-600" />
                </div>
                <div className="text-xl font-semibold text-white">
                  {(performance?.winRate || 0).toFixed(1)}%
                </div>
                <div className="text-sm text-neutral-500">
                  {performance?.winningTrades || 0}W / {performance?.losingTrades || 0}L
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Max Drawdown</span>
                  <TrendingUp size={14} className="text-neutral-600" />
                </div>
                <div className="text-xl font-semibold text-rose-400">
                  -{(performance?.maxDrawdown || 0).toFixed(2)}%
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Profit Factor</span>
                  <Activity size={14} className="text-neutral-600" />
                </div>
                <div className="text-xl font-semibold text-white">
                  {performance?.profitFactor === Infinity ? '∞' : (performance?.profitFactor || 0).toFixed(2)}
                </div>
              </div>
            </div>

            {/* Equity Curve */}
            {performance?.equityCurve && performance.equityCurve.length > 0 && (
              <div className="bg-neutral-900 rounded-lg p-6">
                <h3 className="text-lg font-semibold mb-4">Equity Curve</h3>
                <div className="h-64 flex items-end gap-px">
                  {(() => {
                    const curve = performance.equityCurve
                    const step = Math.max(1, Math.floor(curve.length / 150))
                    const sampled = curve.filter((_, i) => i % step === 0)
                    const min = Math.min(...sampled.map(p => p.equity))
                    const max = Math.max(...sampled.map(p => p.equity))
                    const range = max - min || 1
                    return sampled.map((point, i) => {
                      const height = ((point.equity - min) / range) * 100
                      const isGreen = point.equity >= (performance.startingCapital || soldier.capital)
                      return (
                        <div
                          key={i}
                          className={`flex-1 min-w-[2px] ${isGreen ? 'bg-emerald-500' : 'bg-rose-500'}`}
                          style={{ height: `${Math.max(2, height)}%` }}
                          title={`$${point.equity.toFixed(2)}`}
                        />
                      )
                    })
                  })()}
                </div>
                <div className="flex justify-between text-xs text-neutral-500 mt-2">
                  <span>{new Date(performance.equityCurve[0]?.timestamp).toLocaleDateString()}</span>
                  <span>{new Date(performance.equityCurve[performance.equityCurve.length - 1]?.timestamp).toLocaleDateString()}</span>
                </div>
              </div>
            )}

            {/* Trade Stats */}
            <div className="grid grid-cols-3 gap-4">
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Total Trades</div>
                <div className="text-xl font-semibold text-white">{performance?.totalTrades || 0}</div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Avg Win</div>
                <div className="text-xl font-semibold text-emerald-400">
                  +{(performance?.avgWinPercent || 0).toFixed(2)}%
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Avg Loss</div>
                <div className="text-xl font-semibold text-rose-400">
                  -{(performance?.avgLossPercent || 0).toFixed(2)}%
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Trade Log Tab */}
        {activeTab === 'tradelog' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Trade Log</h3>
              <button
                onClick={exportTradesCSV}
                disabled={trades.length === 0}
                className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 disabled:bg-neutral-800 disabled:text-neutral-600 text-sm rounded-lg transition-colors"
              >
                <Download size={14} />
                Export CSV
              </button>
            </div>
            
            {trades.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-neutral-800 text-neutral-500 text-xs">
                      <th className="text-left py-2 px-2">#</th>
                      <th className="text-left py-2 px-2">Source</th>
                      <th className="text-left py-2 px-2">Symbol</th>
                      <th className="text-left py-2 px-2">Entry Time</th>
                      <th className="text-left py-2 px-2">Exit Time</th>
                      <th className="text-left py-2 px-2">Dir</th>
                      <th className="text-right py-2 px-2">Entry</th>
                      <th className="text-right py-2 px-2">Exit</th>
                      <th className="text-right py-2 px-2">Fees</th>
                      <th className="text-right py-2 px-2">Net P&L</th>
                      <th className="text-right py-2 px-2">Reinvest</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map(trade => (
                      <tr key={trade.id} className="border-b border-neutral-800/50 hover:bg-neutral-800/30">
                        <td className="py-2 px-2 text-neutral-400">{trade.id}</td>
                        <td className="py-2 px-2">
                          <span className={`px-1.5 py-0.5 rounded text-xs ${
                            trade.source === 'live' ? 'bg-green-500/20 text-green-400' : 'bg-blue-500/20 text-blue-400'
                          }`}>
                            {trade.source}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-white">{trade.symbol}</td>
                        <td className="py-2 px-2 text-neutral-400 text-xs">{new Date(trade.entryTime).toLocaleString()}</td>
                        <td className="py-2 px-2 text-neutral-400 text-xs">{new Date(trade.exitTime).toLocaleString()}</td>
                        <td className="py-2 px-2">
                          <span className={trade.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}>
                            {trade.direction.toUpperCase()}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-neutral-300">{trade.entryPrice.toFixed(4)}</td>
                        <td className="py-2 px-2 text-right font-mono text-neutral-300">{trade.exitPrice.toFixed(4)}</td>
                        <td className="py-2 px-2 text-right text-neutral-500">${trade.fees.toFixed(4)}</td>
                        <td className={`py-2 px-2 text-right font-mono ${trade.netPnlPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {trade.netPnlPercent >= 0 ? '+' : ''}{trade.netPnlPercent.toFixed(2)}%
                        </td>
                        <td className="py-2 px-2 text-right text-neutral-400">{trade.reinvestPercent.toFixed(0)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-neutral-500 text-center py-12">No trades recorded yet</div>
            )}
          </div>
        )}

        {/* Signal Log Tab */}
        {activeTab === 'signallog' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Signal Log</h3>
              <div className="flex items-center gap-2">
                <Filter size={14} className="text-neutral-500" />
                {['all', 'actions', 'entries', 'exits'].map(f => (
                  <button
                    key={f}
                    onClick={() => setSignalFilter(f as any)}
                    className={`px-3 py-1 text-xs rounded-lg transition-colors ${
                      signalFilter === f
                        ? 'bg-amber-600 text-white'
                        : 'bg-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {f.charAt(0).toUpperCase() + f.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            
            {filteredSignals.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-neutral-800 text-neutral-500 text-xs">
                      <th className="text-left py-2 px-2">Time</th>
                      <th className="text-left py-2 px-2">Status</th>
                      <th className="text-left py-2 px-2">Strategy</th>
                      <th className="text-right py-2 px-2">Box Top</th>
                      <th className="text-right py-2 px-2">Box Bottom</th>
                      <th className="text-right py-2 px-2">HA_O</th>
                      <th className="text-right py-2 px-2">Close</th>
                      <th className="text-left py-2 px-2">Position</th>
                      <th className="text-left py-2 px-2">Signal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSignals.slice(-100).map((sig, i) => (
                      <tr key={i} className="border-b border-neutral-800/50 hover:bg-neutral-800/30">
                        <td className="py-2 px-2 text-neutral-400 text-xs">{new Date(sig.timestamp).toLocaleString()}</td>
                        <td className="py-2 px-2">
                          <span className={`px-1.5 py-0.5 rounded text-xs ${
                            sig.status === 'live' ? 'bg-green-500/20 text-green-400' : 'bg-neutral-700 text-neutral-400'
                          }`}>
                            {sig.status}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-amber-400 text-xs">DBB-HA</td>
                        <td className="py-2 px-2 text-right font-mono text-emerald-400/70">{sig.boxTop?.toFixed(4) || '-'}</td>
                        <td className="py-2 px-2 text-right font-mono text-rose-400/70">{sig.boxBottom?.toFixed(4) || '-'}</td>
                        <td className="py-2 px-2 text-right font-mono text-sky-400/70">{sig.haOpen?.toFixed(4) || '-'}</td>
                        <td className="py-2 px-2 text-right font-mono text-white">{sig.close.toFixed(4)}</td>
                        <td className="py-2 px-2">
                          <span className={
                            sig.position === 'long' ? 'text-emerald-400' :
                            sig.position === 'short' ? 'text-rose-400' :
                            'text-neutral-400'
                          }>
                            {sig.position.toUpperCase()}
                          </span>
                        </td>
                        <td className="py-2 px-2">
                          {sig.signal !== 'none' && (
                            <span className={`px-2 py-0.5 rounded text-xs ${
                              sig.signal.startsWith('entry') ? 'bg-emerald-500/20 text-emerald-400' : 'bg-orange-500/20 text-orange-400'
                            }`}>
                              {sig.signal.replace('_', ' ').toUpperCase()}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-neutral-500 text-center py-12">No signals recorded yet</div>
            )}
          </div>
        )}

        {/* Reassign Tab */}
        {activeTab === 'reassign' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <h3 className="text-lg font-semibold mb-4">Reassign Soldier</h3>
            <p className="text-neutral-400 mb-6">
              Reassign this soldier to trade a different coin. If a position is currently open, it will be closed before reassignment.
            </p>

            {soldier.position !== 'flat' && (
              <div className="bg-orange-500/10 border border-orange-500/30 rounded-lg p-4 mb-6">
                <div className="flex items-center gap-2 text-orange-400">
                  <AlertCircle size={18} />
                  <span className="font-medium">Active Position Warning</span>
                </div>
                <p className="text-orange-400/80 text-sm mt-1">
                  This soldier currently has a {soldier.position.toUpperCase()} position open at {formatPrice(soldier.entryPrice)}.
                  Reassigning will close this position at market price.
                </p>
              </div>
            )}

            <div className="max-w-md">
              <label className="block text-sm text-neutral-400 mb-1">New Symbol</label>
              <select
                value={reassignSymbol}
                onChange={(e) => setReassignSymbol(e.target.value)}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white mb-4"
                disabled={loadingSymbols}
              >
                <option value="">Select new symbol...</option>
                {symbols.filter(s => s !== soldier.symbol).map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>

              <button
                onClick={() => setShowReassignConfirm(true)}
                disabled={!reassignSymbol || reassigning}
                className="px-6 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors"
              >
                Reassign to {reassignSymbol || '...'}
              </button>
            </div>

            {/* Confirm Dialog */}
            {showReassignConfirm && (
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
                <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-md">
                  <h4 className="text-lg font-semibold text-white mb-4">Confirm Reassignment</h4>
                  
                  {soldier.position !== 'flat' ? (
                    <p className="text-neutral-300 mb-6">
                      This will <span className="text-orange-400 font-medium">close your current {soldier.position} position</span> at market price and reassign the soldier to <span className="text-amber-400 font-medium">{reassignSymbol}</span>.
                    </p>
                  ) : (
                    <p className="text-neutral-300 mb-6">
                      The soldier will be reassigned from <span className="text-white font-medium">{soldier.symbol}</span> to <span className="text-amber-400 font-medium">{reassignSymbol}</span>.
                    </p>
                  )}

                  <div className="flex justify-end gap-3">
                    <button
                      onClick={() => setShowReassignConfirm(false)}
                      className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
                      disabled={reassigning}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={reassignSoldier}
                      disabled={reassigning}
                      className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded-lg transition-colors flex items-center gap-2"
                    >
                      {reassigning ? (
                        <>
                          <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                          Reassigning...
                        </>
                      ) : (
                        'Confirm Reassign'
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
