import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { 
  ArrowLeft, 
  Activity, 
  FileText, 
  TrendingUp, 
  Settings, 
  History,
  DollarSign,
  Clock,
  Target,
  Shield,
  AlertCircle
} from 'lucide-react'
import { ProfitCurveChart } from '../components/ProfitCurveChart'
import { useStore } from '../state/store'
import { cn } from '../lib/ui'

interface SoldierDetailsData {
  soldier: any
  backtestResults: any[]
  liveTrades: any[]
  profitCurve: Array<{
    date: string
    equity: number
    drawdown: number
  }>
  logs: string[]
  config: any
  performance: {
    totalTrades: number
    winRate: number
    avgProfit: number
    maxDrawdown: number
    sharpeRatio: number
    profitFactor: number
    roi: number
    runningDays: number
  }
}

export function SoldierDetails() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { soldiers } = useStore()
  
  const [activeTab, setActiveTab] = useState('overview')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<SoldierDetailsData | null>(null)

  // Find soldier in store
  const soldier = Object.values(soldiers).flat().find(s => s.id === id)

  useEffect(() => {
    if (!id) {
      setError('No soldier ID provided')
      setLoading(false)
      return
    }

    fetchSoldierDetails()
  }, [id])

  const fetchSoldierDetails = async () => {
    try {
      setLoading(true)
      const response = await fetch(`/api/soldiers/${id}/details`)
      
      if (!response.ok) {
        throw new Error(`Failed to fetch soldier details: ${response.statusText}`)
      }

      const details = await response.json()
      setData(details)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load soldier details')
      console.error('Error fetching soldier details:', err)
    } finally {
      setLoading(false)
    }
  }

  const tabs = [
    { id: 'overview', label: 'Overview', icon: Activity },
    { id: 'backtest', label: 'Backtest Results', icon: FileText },
    { id: 'trades', label: 'Live Trades', icon: TrendingUp },
    { id: 'profit', label: 'Profit Curve', icon: TrendingUp },
    { id: 'config', label: 'Configuration', icon: Settings },
    { id: 'logs', label: 'Logs', icon: History }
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
            onClick={() => navigate('/soldiers')}
            className="flex items-center gap-2 text-neutral-400 hover:text-neutral-200 mb-4"
          >
            <ArrowLeft size={16} />
            Back to Soldiers
          </button>
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4 flex items-center gap-3">
            <AlertCircle className="text-red-400" size={20} />
            <div className="text-red-400">{error || 'Soldier not found'}</div>
          </div>
        </div>
      </div>
    )
  }

  const formatDuration = (ms: number) => {
    const days = Math.floor(ms / (1000 * 60 * 60 * 24))
    const hours = Math.floor((ms % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))
    const minutes = Math.floor((ms % (1000 * 60 * 60)) / (1000 * 60))
    
    if (days > 0) return `${days}d ${hours}h`
    if (hours > 0) return `${hours}h ${minutes}m`
    return `${minutes}m`
  }

  const runningDuration = soldier.startedAt 
    ? formatDuration(Date.now() - new Date(soldier.startedAt).getTime())
    : '-'

  return (
    <div className="min-h-screen bg-neutral-950">
      {/* Header */}
      <header className="border-b border-neutral-800 bg-neutral-900/50 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <button
                onClick={() => navigate('/soldiers')}
                className="flex items-center gap-2 text-neutral-400 hover:text-neutral-200"
              >
                <ArrowLeft size={16} />
                Back
              </button>
              <div className="flex items-center gap-3">
                <Shield className={cn(
                  "size-5",
                  soldier.status === 'active' ? 'text-emerald-400' :
                  soldier.status === 'ready' ? 'text-blue-400' :
                  soldier.status === 'paused' ? 'text-yellow-400' :
                  'text-neutral-400'
                )} />
                <div>
                  <h1 className="text-xl font-semibold">Soldier {soldier.id.slice(0, 8)}</h1>
                  <div className="flex items-center gap-4 text-sm text-neutral-400">
                    <span>{soldier.symbol}</span>
                    <span className={cn(
                      "px-2 py-0.5 rounded text-xs",
                      soldier.status === 'active' ? 'bg-emerald-500/20 text-emerald-400' :
                      soldier.status === 'ready' ? 'bg-blue-500/20 text-blue-400' :
                      soldier.status === 'paused' ? 'bg-yellow-500/20 text-yellow-400' :
                      'bg-neutral-800 text-neutral-400'
                    )}>
                      {soldier.status?.toUpperCase()}
                    </span>
                    {soldier.deployedAt && (
                      <span>Deployed: {new Date(soldier.deployedAt).toLocaleDateString()}</span>
                    )}
                    {soldier.status === 'active' && (
                      <span>Running: {runningDuration}</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Quick Stats */}
            <div className="flex items-center gap-6">
              <div className="text-right">
                <div className="text-xs text-neutral-500">Current Capital</div>
                <div className="text-lg font-semibold">${soldier.capitalU?.toFixed(2) || '0.00'}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-neutral-500">Goal</div>
                <div className="text-lg font-semibold">${soldier.goalU?.toFixed(2) || '0.00'}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-neutral-500">P&L</div>
                <div className={cn(
                  "text-lg font-semibold",
                  soldier.pnl > 0 ? 'text-emerald-400' :
                  soldier.pnl < 0 ? 'text-red-400' :
                  'text-neutral-400'
                )}>
                  ${soldier.pnl?.toFixed(2) || '0.00'}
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
                  className={cn(
                    "flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors",
                    "border-b-2",
                    activeTab === tab.id
                      ? "border-blue-500 text-blue-400"
                      : "border-transparent text-neutral-400 hover:text-neutral-200"
                  )}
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
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* Performance Metrics */}
            <div className="grid grid-cols-4 gap-4">
              <MetricCard
                label="Total Trades"
                value={data?.performance?.totalTrades || 0}
                icon={Activity}
              />
              <MetricCard
                label="Win Rate"
                value={`${(data?.performance?.winRate || 0).toFixed(1)}%`}
                icon={Target}
                color={data?.performance?.winRate > 50 ? 'green' : 'red'}
              />
              <MetricCard
                label="ROI"
                value={`${(data?.performance?.roi || 0).toFixed(2)}%`}
                icon={TrendingUp}
                color={data?.performance?.roi > 0 ? 'green' : 'red'}
              />
              <MetricCard
                label="Max Drawdown"
                value={`${(data?.performance?.maxDrawdown || 0).toFixed(2)}%`}
                icon={TrendingUp}
                color="yellow"
              />
            </div>

            {/* Champion Configuration */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Champion Configuration</h3>
              <div className="grid grid-cols-2 gap-4 text-sm">
                {soldier.champion && typeof soldier.champion === 'object' && (
                  <>
                    <div>
                      <span className="text-neutral-500">MA Type:</span>
                      <span className="ml-2">{soldier.champion.maType}</span>
                    </div>
                    <div>
                      <span className="text-neutral-500">Period:</span>
                      <span className="ml-2">{soldier.champion.fast}/{soldier.champion.slow}</span>
                    </div>
                    <div>
                      <span className="text-neutral-500">Timeframe:</span>
                      <span className="ml-2">{soldier.champion.timeframe}</span>
                    </div>
                    <div>
                      <span className="text-neutral-500">Exit Mode:</span>
                      <span className="ml-2">{soldier.champion.exitMode || 'OCO'}</span>
                    </div>
                    <div>
                      <span className="text-neutral-500">Direction:</span>
                      <span className="ml-2">{soldier.champion.direction || 'Both'}</span>
                    </div>
                    <div>
                      <span className="text-neutral-500">ADX Filter:</span>
                      <span className="ml-2">{soldier.champion.adxFilter || 'Off'}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Recent Activity */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Recent Activity</h3>
              <div className="space-y-2 text-sm">
                {data?.logs?.slice(0, 10).map((log, i) => (
                  <div key={i} className="text-neutral-400 font-mono text-xs">
                    {log}
                  </div>
                )) || (
                  <div className="text-neutral-500">No recent activity</div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'backtest' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <h3 className="text-lg font-semibold mb-4">Backtest Results</h3>
            {data?.backtestResults?.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-neutral-800">
                      <th className="px-4 py-2 text-left">Date</th>
                      <th className="px-4 py-2 text-left">Side</th>
                      <th className="px-4 py-2 text-right">Entry</th>
                      <th className="px-4 py-2 text-right">Exit</th>
                      <th className="px-4 py-2 text-right">P&L</th>
                      <th className="px-4 py-2 text-right">ROI %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.backtestResults.map((trade, i) => (
                      <tr key={i} className="border-b border-neutral-800/50">
                        <td className="px-4 py-2">{new Date(trade.timestamp).toLocaleString()}</td>
                        <td className="px-4 py-2">
                          <span className={cn(
                            "px-2 py-0.5 rounded text-xs",
                            trade.side === 'long' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'
                          )}>
                            {trade.side}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right">${trade.entryPrice?.toFixed(4)}</td>
                        <td className="px-4 py-2 text-right">${trade.exitPrice?.toFixed(4)}</td>
                        <td className={cn(
                          "px-4 py-2 text-right",
                          trade.pnl > 0 ? 'text-emerald-400' : 'text-red-400'
                        )}>
                          ${trade.pnl?.toFixed(2)}
                        </td>
                        <td className={cn(
                          "px-4 py-2 text-right",
                          trade.roi > 0 ? 'text-emerald-400' : 'text-red-400'
                        )}>
                          {trade.roi?.toFixed(2)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-neutral-500 text-center py-8">No backtest results available</div>
            )}
          </div>
        )}

        {activeTab === 'trades' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <h3 className="text-lg font-semibold mb-4">Live Trade History</h3>
            {data?.liveTrades?.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-neutral-800">
                      <th className="px-4 py-2 text-left">Date</th>
                      <th className="px-4 py-2 text-left">Symbol</th>
                      <th className="px-4 py-2 text-left">Side</th>
                      <th className="px-4 py-2 text-right">Size</th>
                      <th className="px-4 py-2 text-right">Entry</th>
                      <th className="px-4 py-2 text-right">Exit</th>
                      <th className="px-4 py-2 text-right">P&L</th>
                      <th className="px-4 py-2 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.liveTrades.map((trade, i) => (
                      <tr key={i} className="border-b border-neutral-800/50">
                        <td className="px-4 py-2">{new Date(trade.timestamp).toLocaleString()}</td>
                        <td className="px-4 py-2">{trade.symbol}</td>
                        <td className="px-4 py-2">
                          <span className={cn(
                            "px-2 py-0.5 rounded text-xs",
                            trade.side === 'buy' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'
                          )}>
                            {trade.side}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right">{trade.size}</td>
                        <td className="px-4 py-2 text-right">${trade.entryPrice?.toFixed(4)}</td>
                        <td className="px-4 py-2 text-right">
                          {trade.exitPrice ? `$${trade.exitPrice.toFixed(4)}` : '-'}
                        </td>
                        <td className={cn(
                          "px-4 py-2 text-right",
                          trade.pnl > 0 ? 'text-emerald-400' : trade.pnl < 0 ? 'text-red-400' : 'text-neutral-400'
                        )}>
                          {trade.pnl ? `$${trade.pnl.toFixed(2)}` : '-'}
                        </td>
                        <td className="px-4 py-2">
                          <span className={cn(
                            "px-2 py-0.5 rounded text-xs",
                            trade.status === 'closed' ? 'bg-neutral-700 text-neutral-300' : 'bg-blue-500/20 text-blue-400'
                          )}>
                            {trade.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-neutral-500 text-center py-8">No live trades yet</div>
            )}
          </div>
        )}

        {activeTab === 'profit' && (
          <div className="space-y-6">
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Profit Curve</h3>
              {data?.profitCurve?.length > 0 ? (
                <ProfitCurveChart data={data.profitCurve} />
              ) : (
                <div className="text-neutral-500 text-center py-8">No profit data available</div>
              )}
            </div>
            
            <div className="grid grid-cols-3 gap-4">
              <MetricCard
                label="Sharpe Ratio"
                value={(data?.performance?.sharpeRatio || 0).toFixed(2)}
                icon={TrendingUp}
              />
              <MetricCard
                label="Profit Factor"
                value={(data?.performance?.profitFactor || 0).toFixed(2)}
                icon={DollarSign}
              />
              <MetricCard
                label="Avg Profit/Trade"
                value={`$${(data?.performance?.avgProfit || 0).toFixed(2)}`}
                icon={Target}
                color={data?.performance?.avgProfit > 0 ? 'green' : 'red'}
              />
            </div>
          </div>
        )}

        {activeTab === 'config' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <h3 className="text-lg font-semibold mb-4">Configuration</h3>
            <pre className="text-xs text-neutral-400 overflow-x-auto">
              {JSON.stringify(soldier.champion || {}, null, 2)}
            </pre>
          </div>
        )}

        {activeTab === 'logs' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <h3 className="text-lg font-semibold mb-4">System Logs</h3>
            <div className="space-y-1 font-mono text-xs max-h-96 overflow-y-auto">
              {data?.logs?.map((log, i) => (
                <div key={i} className="text-neutral-400">
                  {log}
                </div>
              )) || (
                <div className="text-neutral-500">No logs available</div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

function MetricCard({ label, value, icon: Icon, color = 'neutral' }: {
  label: string
  value: string | number
  icon: any
  color?: 'green' | 'red' | 'yellow' | 'neutral'
}) {
  const colorClass = {
    green: 'text-emerald-400',
    red: 'text-red-400',
    yellow: 'text-yellow-400',
    neutral: 'text-neutral-400'
  }[color]

  return (
    <div className="bg-neutral-900 rounded-lg p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-neutral-500">{label}</span>
        <Icon size={14} className="text-neutral-600" />
      </div>
      <div className={cn("text-xl font-semibold", colorClass)}>
        {value}
      </div>
    </div>
  )
}
