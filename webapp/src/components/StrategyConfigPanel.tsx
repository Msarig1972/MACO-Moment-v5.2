import { useState, useEffect } from 'react'
import { 
  ChevronDown, 
  ChevronRight, 
  Settings, 
  PlayCircle, 
  PauseCircle,
  Info,
  Edit2,
  AlertCircle
} from 'lucide-react'
import { useStore } from '../state/store'

interface StrategyConfig {
  topNScan: number
  soldiers: {
    type: 'uniform' | 'custom'
    count: number
    initialCapitalU: number
    goalTarget: number
    reinvestPercent: number
    templates?: Array<{
      id: string
      capitalU: number
      goalU: number
      reinvestPercent: number
    }>
  }
  timeframes: string[]
  backtestPeriods: string[]
  optimizationFrequency: string
  marketType: 'spot' | 'futures'
  maTypes: string[]  // Added MA Types configuration
  riskControls: {
    leverage: number
    direction: 'long' | 'short' | 'both'
    exitMode: string[]
    adxFilter: string[]
    slMultipliers: number[]
    tpMultipliers: number[]
    feesPercent?: number
    slippagePercent?: number
  }
}

export function StrategyConfigPanel() {
  // Access accounts from global store for per-account configuration
  const store = useStore()
  const { accounts, selectedAccountId, clearReadySoldiers, soldiers } = store
  const [config, setConfig] = useState<StrategyConfig>({
    topNScan: 5,
    soldiers: {
      type: 'custom',
      count: 5,
      initialCapitalU: 10,
      goalTarget: 100,
      reinvestPercent: 100
    },
    timeframes: ['3m', '5m', '15m'],
    backtestPeriods: ['1D', '3D', '7D'],
    optimizationFrequency: '1h',
    marketType: 'futures',
    maTypes: ['SMA', 'EMA', 'WMA', 'HMA'],  // All MA types selected by default
    riskControls: {
      leverage: 6,
      direction: 'both',
      exitMode: ['OCO', 'MA_Crossover'],
      adxFilter: ['off', 'on'],
      slMultipliers: [0.5, 1.0, 1.5, 2.0],
      tpMultipliers: [2, 3, 4],
      feesPercent: 0.1,
      slippagePercent: 0.1
    }
  })
  
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set(['strategy', 'market', 'capital']))
  const [isOptimizing, setIsOptimizing] = useState(false)
  const [isPaused, setIsPaused] = useState(false)
  const [isPaperMode, setIsPaperMode] = useState(false)
  const [showTemplateModal, setShowTemplateModal] = useState(false)
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [isDeploying, setIsDeploying] = useState(false)
  const [deployMessage, setDeployMessage] = useState('')
  
  // Which account this panel is configuring ("all" applies to global config)
  const [configAccountId, setConfigAccountId] = useState<string>('all')
  
  // Initialize config scope from selected account if available
  useEffect(() => {
    if (selectedAccountId && selectedAccountId !== 'all') {
      setConfigAccountId(selectedAccountId)
    }
  }, [selectedAccountId])
  
  // Resolve selected account and validity (used for UI feedback and gating deploy)
  const selectedAccount = accounts.find(a => a.id === configAccountId)
  const isInvalidAccount = configAccountId !== 'all' && !selectedAccount
  
  // Local input state for precise numeric entry and validation
  const [inputs, setInputs] = useState({
    topNScan: '5',
    leverage: '6',
    soldiersCount: '5',
    initialCapitalU: '10',
    goalTarget: '100'
  })
  const [errors, setErrors] = useState<Partial<Record<'topNScan' | 'leverage' | 'soldiersCount' | 'initialCapitalU' | 'goalTarget', string>>>({})

  // Load config from backend on mount
  useEffect(() => {
    loadConfig()
  }, [configAccountId])

  // Auto-save config when changed
  useEffect(() => {
    if (saveStatus === 'idle') {
      const timer = setTimeout(() => saveConfig(), 500)
      return () => clearTimeout(timer)
    }
  }, [config])

  // Sync local inputs when config changes (keeps last valid values aligned)
  useEffect(() => {
    setInputs({
      topNScan: String(config.topNScan),
      leverage: String(config.riskControls.leverage),
      soldiersCount: String(config.soldiers.count),
      initialCapitalU: String(config.soldiers.initialCapitalU),
      goalTarget: String(config.soldiers.goalTarget)
    })
  }, [config.topNScan, config.riskControls.leverage, config.soldiers.count, config.soldiers.initialCapitalU, config.soldiers.goalTarget])

  const setInput = (field: keyof typeof inputs, value: string) => {
    setInputs(prev => ({ ...prev, [field]: value }))
  }

  // Generic commit with validation; reverts to last valid value and shows error when invalid
  const commitNumber = (
    field: 'topNScan' | 'leverage' | 'soldiersCount' | 'initialCapitalU' | 'goalTarget',
    min: number,
    max?: number,
    integer: boolean = true,
    saveNow: boolean = false
  ) => {
    const raw = inputs[field]
    const parsed = integer ? parseInt(raw, 10) : parseFloat(raw)
    const isInvalid = Number.isNaN(parsed) || parsed < min || (typeof max === 'number' && parsed > max)

    if (isInvalid) {
      setErrors(prev => ({ ...prev, [field]: `Value must be between ${min}${max ? ` and ${max}` : ''}` }))
      // Revert the visible input back to last valid from config
      const lastValid = (() => {
        switch (field) {
          case 'topNScan': return config.topNScan
          case 'leverage': return config.riskControls.leverage
          case 'soldiersCount': return config.soldiers.count
          case 'initialCapitalU': return config.soldiers.initialCapitalU
          case 'goalTarget': return config.soldiers.goalTarget
        }
      })()
      setInputs(prev => ({ ...prev, [field]: String(lastValid) }))
      // Auto-clear error after a short delay
      setTimeout(() => setErrors(prev => ({ ...prev, [field]: undefined })), 2000)
      return
    }

    // Valid: update config and optionally save immediately
    if (field === 'topNScan') {
      updateConfig({ topNScan: parsed })
    } else if (field === 'leverage') {
      updateConfig({ riskControls: { ...config.riskControls, leverage: parsed } })
    } else if (field === 'soldiersCount') {
      updateConfig({ soldiers: { ...config.soldiers, count: parsed } })
    } else if (field === 'initialCapitalU') {
      updateConfig({ soldiers: { ...config.soldiers, initialCapitalU: parsed } })
    } else if (field === 'goalTarget') {
      updateConfig({ soldiers: { ...config.soldiers, goalTarget: parsed } })
    }
    setErrors(prev => ({ ...prev, [field]: undefined }))
    if (saveNow) saveConfig()
  }

  // Increase/decrease soldiers count with immediate save
  const adjustSoldierCount = (delta: number) => {
    const current = parseInt(inputs.soldiersCount, 10)
    const base = Number.isNaN(current) ? config.soldiers.count : current
    const next = Math.min(20, Math.max(1, base + delta))
    setInputs(prev => ({ ...prev, soldiersCount: String(next) }))
    updateConfig({ soldiers: { ...config.soldiers, count: next } })
    saveConfig()
  }

  const loadConfig = async () => {
    try {
      const qs = configAccountId ? `?accountId=${encodeURIComponent(configAccountId)}` : ''
      const response = await fetch(`/api/strategy-config${qs}`)
      if (response.ok) {
        const data = await response.json()
        setConfig(prev => ({
          ...prev,
          ...data,
          marketType: data.marketType || 'futures',
          maTypes: data.maTypes || ['SMA', 'EMA', 'WMA', 'HMA'],
          riskControls: {
            ...prev.riskControls,
            ...data.riskControls,
            exitMode: data.riskControls?.exitMode || ['OCO', 'MA_Crossover'],
            adxFilter: data.riskControls?.adxFilter || ['off', 'on'],
            slMultipliers: data.riskControls?.slMultipliers || [0.5, 1.0, 1.5, 2.0],
            tpMultipliers: data.riskControls?.tpMultipliers || [2, 3, 4, 5, 8]
          }
        }))
      }
    } catch (error) {
      console.error('Failed to load strategy config:', error)
    }
  }

  const saveConfig = async () => {
    setSaveStatus('saving')
    try {
      const qs = configAccountId ? `?accountId=${encodeURIComponent(configAccountId)}` : ''
      const response = await fetch(`/api/strategy-config${qs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      })
      if (response.ok) {
        setSaveStatus('saved')
        setTimeout(() => setSaveStatus('idle'), 2000)
      } else {
        setSaveStatus('error')
      }
    } catch (error) {
      console.error('Failed to save strategy config:', error)
      setSaveStatus('error')
    }
  }

  const handleOptimizeNow = async () => {
    // Show confirmation if there are READY soldiers
    const readySoldiers = Object.values(store.soldiers).flat().filter(s => s.status === 'ready')
    if (readySoldiers.length > 0) {
      if (!confirm(`This will clear ${readySoldiers.length} READY soldier(s) and generate new ones based on current configuration.\n\nPreviously deployed soldiers will not be affected.\n\nContinue?`)) {
        return
      }
    }
    
    setIsOptimizing(true)
    
    // Clear all READY soldiers before re-optimizing
    clearReadySoldiers()
    
    try {
      const response = await fetch('/api/optimize', { method: 'POST' })
      if (response.ok) {
        console.log('🎯 Re-optimization triggered with current configuration')
      }
    } catch (error) {
      console.error('Failed to trigger optimization:', error)
    } finally {
      setTimeout(() => setIsOptimizing(false), 3000)
    }
  }

  const handlePauseAll = async () => {
    try {
      const response = await fetch('/api/soldiers/pause-all', { method: 'POST' })
      if (response.ok) {
        setIsPaused(!isPaused)
      }
    } catch (error) {
      console.error('Failed to pause soldiers:', error)
    }
  }

  const toggleSection = (section: string) => {
    setExpandedSections(prev => {
      const next = new Set(prev)
      if (next.has(section)) {
        next.delete(section)
      } else {
        next.add(section)
      }
      return next
    })
  }

  const updateConfig = (updates: Partial<StrategyConfig>) => {
    setConfig(prev => {
      const updated = { ...prev, ...updates }
      
      // Auto-adjust direction when market type changes
      if (updates.marketType === 'spot' && updated.riskControls.direction !== 'long') {
        updated.riskControls = { ...updated.riskControls, direction: 'long' }
      }
      
      return updated
    })
  }

  const Tooltip = ({ text }: { text: string }) => (
    <div className="group relative inline-block ml-1">
      <Info className="w-3 h-3 text-neutral-500 cursor-help" />
      <div className="invisible group-hover:visible absolute z-10 w-64 p-2 mt-1 text-xs text-white bg-neutral-800 rounded shadow-lg">
        {text}
      </div>
    </div>
  )

  return (
    <div className="bg-neutral-900 border-b border-neutral-800">
      <div className="max-w-7xl mx-auto px-4 py-4">
        {/* Configure For Account selector */}
        <div className="mb-4">
          <label className="flex items-center gap-2 text-sm font-medium text-neutral-300 mb-2">
            Configure For Account
            <Tooltip text={`Changes apply to ${(selectedAccount?.name) || 'All Accounts'} only`} />
          </label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pl-0 md:pl-6">
            <select
              aria-label="Configure For Account"
              value={configAccountId}
              onChange={(e) => setConfigAccountId(e.target.value)}
              className={`w-full px-2 py-1 text-xs bg-neutral-800 border rounded text-neutral-200 focus:outline-none ${isInvalidAccount ? 'border-red-600 focus:ring-2 focus:ring-red-500 focus:border-red-500' : 'focus:ring-2 focus:ring-sky-500 focus:border-sky-500'} ${configAccountId !== 'all' ? (isInvalidAccount ? 'border-red-600' : 'border-sky-700') : 'border-neutral-700'}`}
            >
              <option value="all">All Accounts</option>
              {accounts.map(acc => (
                <option key={acc.id} value={acc.id}>{acc.name || acc.id}</option>
              ))}
            </select>
            {isInvalidAccount && (
              <div className="text-xs text-red-400 mt-1 col-span-1 md:col-span-3">
                Account '{configAccountId}' not found. Please select a valid account.
              </div>
            )}
          </div>
        </div>
        {/* Save Status */}
        {saveStatus !== 'idle' && (
          <div className={`absolute top-2 right-4 text-xs px-2 py-1 rounded ${
            saveStatus === 'saving' ? 'bg-yellow-500/20 text-yellow-400' :
            saveStatus === 'saved' ? 'bg-emerald-500/20 text-emerald-400' :
            'bg-red-500/20 text-red-400'
          }`}>
            {saveStatus === 'saving' ? 'Saving...' :
             saveStatus === 'saved' ? 'Saved ✓' : 'Save Error'}
          </div>
        )}

        {/* Strategy Scope Section */}
        <div className="mb-4">
          <button
            onClick={() => toggleSection('strategy')}
            className="flex items-center gap-2 text-sm font-medium text-neutral-300 mb-3 hover:text-white transition-colors"
          >
            {expandedSections.has('strategy') ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            <Settings className="w-4 h-4" />
            Strategy Scope
          </button>
          
          {expandedSections.has('strategy') && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pl-6">
              {/* Top N Scan (replaced slider with number input for precision) */}
              <div>
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Top N Scan
                  <Tooltip text="Number of top gaining coins to scan" />
                </label>
                <div>
                  <input
                    aria-label="Top N Scan"
                    type="number"
                    min={1}
                    max={50}
                    step={1}
                    value={inputs.topNScan}
                    onChange={(e) => setInput('topNScan', e.target.value)}
                    onBlur={() => commitNumber('topNScan', 1, 50, true, false)}
                    onKeyDown={(e) => { if (e.key === 'Enter') commitNumber('topNScan', 1, 50, true, true) }}
                    className={`w-full px-2 py-1 text-xs bg-neutral-800 border rounded text-neutral-300 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 ${errors.topNScan ? 'border-red-500 focus:ring-red-500 focus:border-red-500' : 'border-neutral-700'}`}
                  />
                  {errors.topNScan && (
                    <div className="mt-1 text-[11px] text-red-400">{errors.topNScan}</div>
                  )}
                </div>
              </div>

              {/* Timeframes */}
              <div>
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Timeframes
                  <Tooltip text="Chart timeframes to test" />
                </label>
                <div className="space-y-1">
                  {['3m', '5m', '15m'].map(tf => (
                    <label key={tf} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={config.timeframes.includes(tf)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            updateConfig({ timeframes: [...config.timeframes, tf] })
                          } else {
                            updateConfig({ timeframes: config.timeframes.filter(t => t !== tf) })
                          }
                        }}
                        className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                      />
                      <span className="text-neutral-300">{tf}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Backtest Periods */}
              <div>
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Backtest Periods
                  <Tooltip text="Historical data periods to test" />
                </label>
                <div className="space-y-1">
                  {['1D', '3D', '7D', '14D', '30D'].map(period => (
                    <label key={period} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={config.backtestPeriods.includes(period)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            updateConfig({ backtestPeriods: [...config.backtestPeriods, period] })
                          } else {
                            updateConfig({ backtestPeriods: config.backtestPeriods.filter(p => p !== period) })
                          }
                        }}
                        className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                      />
                      <span className="text-neutral-300">{period}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Optimization Frequency */}
              <div>
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Optimization Frequency
                  <Tooltip text="How often to re-run optimization" />
                </label>
                <select
                  aria-label="Optimization Frequency"
                  value={config.optimizationFrequency}
                  onChange={(e) => { updateConfig({ optimizationFrequency: e.target.value }); saveConfig() }}
                  className="w-full px-2 py-1 text-xs bg-neutral-800 border border-neutral-700 rounded text-neutral-300 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500"
                >
                  <option value="1h">Every 1 Hour</option>
                  <option value="4h">Every 4 Hours</option>
                  <option value="1d">Every 1 Day</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Market & Risk Section */}
        <div className="mb-4">
          <button
            onClick={() => toggleSection('market')}
            className="flex items-center gap-2 text-sm font-medium text-neutral-300 mb-3 hover:text-white transition-colors"
          >
            {expandedSections.has('market') ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            <AlertCircle className="w-4 h-4" />
            Market & Risk
          </button>
          
          {expandedSections.has('market') && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 pl-6">
              {/* Market Type */}
              <div className="col-span-1 xl:col-span-3">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Market Type
                  <Tooltip text="Spot or Futures trading" />
                </label>
                <select
                  value={config.marketType}
                  onChange={(e) => {
                    const val = e.target.value
                    if (val === 'spot-usdc') {
                      // Treat USDC Spot as spot for engine; symbol mapping handled by ExchangeManager
                      updateConfig({ marketType: 'spot' })
                    } else {
                      updateConfig({ marketType: val as 'spot' | 'futures' })
                    }
                  }}
                  className="w-full px-2 py-1 text-xs bg-neutral-800 border border-neutral-700 rounded text-neutral-300"
                >
                  <option value="spot">Spot</option>
                  <option value="spot-usdc">USDC Spot</option>
                  <option value="futures">Futures</option>
                </select>
              </div>

              {/* MA Types */}
              <div className="col-span-1 xl:col-span-3">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  MA Types
                  <Tooltip text="Moving average types to test" />
                </label>
                <div className="space-y-1">
                  {['SMA', 'EMA', 'WMA', 'HMA'].map(maType => (
                    <label key={maType} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={config.maTypes.includes(maType)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            updateConfig({ maTypes: [...config.maTypes, maType] })
                          } else {
                            // Ensure at least one MA type is selected
                            if (config.maTypes.length > 1) {
                              updateConfig({ maTypes: config.maTypes.filter(t => t !== maType) })
                            }
                          }
                        }}
                        className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                      />
                      <span className="text-neutral-300">{maType}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Direction */}
              <div className="col-span-1">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Direction
                  <Tooltip text="Trading direction" />
                </label>
                <select
                  value={config.riskControls.direction}
                  onChange={(e) => updateConfig({ 
                    riskControls: { ...config.riskControls, direction: e.target.value as 'long' | 'short' | 'both' }
                  })}
                  disabled={config.marketType === 'spot'}
                  className="w-full px-2 py-1 text-xs bg-neutral-800 border border-neutral-700 rounded text-neutral-300 disabled:text-neutral-500"
                >
                  <option value="long">Long Only</option>
                  {config.marketType === 'futures' && (
                    <>
                      <option value="short">Short Only</option>
                      <option value="both">Both</option>
                    </>
                  )}
                </select>
              </div>

              {/* Leverage (replaced slider with number input for precision) */}
              <div className="col-span-1">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Leverage (x)
                  <Tooltip text="Position leverage" />
                </label>
                <div>
                  <input
                    aria-label="Leverage"
                    type="number"
                    min={1}
                    max={50}
                    step={1}
                    value={inputs.leverage}
                    onChange={(e) => setInput('leverage', e.target.value)}
                    onBlur={() => commitNumber('leverage', 1, 50, true, false)}
                    onKeyDown={(e) => { if (e.key === 'Enter') commitNumber('leverage', 1, 50, true, true) }}
                    disabled={config.marketType === 'spot'}
                    className={`w-full px-2 py-1 text-xs bg-neutral-800 border rounded text-neutral-300 disabled:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 ${errors.leverage ? 'border-red-500 focus:ring-red-500 focus:border-red-500' : 'border-neutral-700'}`}
                  />
                  {errors.leverage && (
                    <div className="mt-1 text-[11px] text-red-400">{errors.leverage}</div>
                  )}
                </div>
              </div>

              {/* Exit Mode */}
              <div className="col-span-2">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Exit Mode
                  <Tooltip text="Exit strategies" />
                </label>
                <div className="space-y-1">
                  {['OCO', 'MA_Crossover'].map(mode => (
                    <label key={mode} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={config.riskControls.exitMode.includes(mode)}
                        onChange={(e) => {
                          const exitMode = e.target.checked
                            ? [...config.riskControls.exitMode, mode]
                            : config.riskControls.exitMode.filter(m => m !== mode)
                          updateConfig({ 
                            riskControls: { ...config.riskControls, exitMode }
                          })
                        }}
                        className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                      />
                      <span className="text-neutral-300">{mode.replace('_', ' + ')}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* ADX Filter */}
              <div className="col-span-2">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  ADX Filter
                  <Tooltip text="Trend filter" />
                </label>
                <div className="space-y-1">
                  {['off', 'on'].map(filter => (
                    <label key={filter} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={config.riskControls.adxFilter.includes(filter)}
                        onChange={(e) => {
                          const adxFilter = e.target.checked
                            ? [...config.riskControls.adxFilter, filter]
                            : config.riskControls.adxFilter.filter(f => f !== filter)
                          updateConfig({ 
                            riskControls: { ...config.riskControls, adxFilter }
                          })
                        }}
                        className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                      />
                      <span className="text-neutral-300 capitalize">{filter}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Risk Multipliers */}
              <div className="col-span-6">
                <label className="flex items-center text-xs text-neutral-400 mb-2">
                  Risk Multipliers
                  <Tooltip text="SL/TP settings" />
                </label>
                <div className="text-xs space-y-2 p-3 bg-neutral-800/50 border border-neutral-700 rounded-lg">
                  <div className="text-neutral-500">SL (ATR):</div>
                  <div className="flex gap-2 flex-wrap">
                    {[0.5, 1.0, 1.5, 2.0].map(mult => (
                      <label key={mult} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={config.riskControls.slMultipliers.includes(mult)}
                          onChange={(e) => {
                            const slMultipliers = e.target.checked
                              ? [...config.riskControls.slMultipliers, mult]
                              : config.riskControls.slMultipliers.filter(m => m !== mult)
                            updateConfig({ 
                              riskControls: { ...config.riskControls, slMultipliers }
                            })
                          }}
                          className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                        />
                        <span className="text-neutral-300">{mult}x</span>
                      </label>
                    ))}
                  </div>
                  <div className="text-neutral-500 mt-1">TP (×SL):</div>
                  <div className="flex gap-2 flex-wrap">
                    {[2, 3, 4, 5, 8].map(mult => (
                      <label key={mult} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={config.riskControls.tpMultipliers.includes(mult)}
                          onChange={(e) => {
                            const tpMultipliers = e.target.checked
                              ? [...config.riskControls.tpMultipliers, mult]
                              : config.riskControls.tpMultipliers.filter(m => m !== mult)
                            updateConfig({ 
                              riskControls: { ...config.riskControls, tpMultipliers }
                            })
                          }}
                          className="rounded border-neutral-600 bg-neutral-800 text-sky-500"
                        />
                        <span className="text-neutral-300">{mult}x</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Soldier Capital Section */}
        <div className="mb-4">
          <button
            onClick={() => toggleSection('capital')}
            className="flex items-center gap-2 text-sm font-medium text-neutral-300 mb-3 hover:text-white transition-colors"
          >
            {expandedSections.has('capital') ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            <Settings className="w-4 h-4" />
            Soldier Capital
          </button>
          
          {expandedSections.has('capital') && (
            <div className="pl-6">
              {/* Allocation Mode */}
              <div className="flex items-center gap-4 mb-3">
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="radio"
                    value="uniform"
                    checked={config.soldiers.type === 'uniform'}
                    onChange={() => updateConfig({ 
                      soldiers: { ...config.soldiers, type: 'uniform' }
                    })}
                    className="text-sky-500"
                  />
                  <span className="text-neutral-300">Uniform Allocation</span>
                </label>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="radio"
                    value="custom"
                    checked={config.soldiers.type === 'custom'}
                    onChange={() => updateConfig({ 
                      soldiers: { ...config.soldiers, type: 'custom' }
                    })}
                    className="text-sky-500"
                  />
                  <span className="text-neutral-300">Custom Templates</span>
                </label>
              </div>

              {/* Uniform Settings */}
              {config.soldiers.type === 'uniform' && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div>
                    <label className="flex items-center text-xs text-neutral-400 mb-2">
                      Number of Soldiers
                      <Tooltip text="Number of soldiers" />
                    </label>
                    <div>
                      <input
                        aria-label="Number of Soldiers"
                        type="number"
                        min={1}
                        max={20}
                        step={1}
                        value={inputs.soldiersCount}
                        onChange={(e) => setInput('soldiersCount', e.target.value)}
                        onBlur={() => commitNumber('soldiersCount', 1, 20, true, false)}
                        onKeyDown={(e) => { if (e.key === 'Enter') commitNumber('soldiersCount', 1, 20, true, true) }}
                        className={`w-full px-2 py-1 text-xs bg-neutral-800 border rounded text-neutral-300 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 ${errors.soldiersCount ? 'border-red-500 focus:ring-red-500 focus:border-red-500' : 'border-neutral-700'}`}
                      />
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          aria-label="Add Soldier"
                          title="Add Soldier"
                          onClick={() => adjustSoldierCount(1)}
                          className="px-2 py-1 text-xs bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 rounded"
                        >
                          Add Soldier
                        </button>
                        <button
                          aria-label="Remove Soldier"
                          title="Remove Soldier"
                          onClick={() => adjustSoldierCount(-1)}
                          className="px-2 py-1 text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700 rounded"
                        >
                          Remove Soldier
                        </button>
                        <span className="text-[11px] text-neutral-500">Min 1, Max 20</span>
                      </div>
                      {errors.soldiersCount && (
                        <div className="mt-1 text-[11px] text-red-400">{errors.soldiersCount}</div>
                      )}
                    </div>
                  </div>
                  
                  <div>
                    <label className="flex items-center text-xs text-neutral-400 mb-2">
                      Initial Capital ($U)
                      <Tooltip text="Starting capital" />
                    </label>
                    <div>
                      <input
                        aria-label="Initial Capital"
                        type="number"
                        min={1}
                        step={1}
                        value={inputs.initialCapitalU}
                        onChange={(e) => setInput('initialCapitalU', e.target.value)}
                        onBlur={() => commitNumber('initialCapitalU', 1, undefined, true, false)}
                        onKeyDown={(e) => { if (e.key === 'Enter') commitNumber('initialCapitalU', 1, undefined, true, true) }}
                        className={`w-full px-2 py-1 text-xs bg-neutral-800 border rounded text-neutral-300 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 ${errors.initialCapitalU ? 'border-red-500 focus:ring-red-500 focus:border-red-500' : 'border-neutral-700'}`}
                      />
                      {errors.initialCapitalU && (
                        <div className="mt-1 text-[11px] text-red-400">{errors.initialCapitalU}</div>
                      )}
                    </div>
                  </div>
                  
                  <div>
                    <label className="flex items-center text-xs text-neutral-400 mb-2">
                      Goal Target ($U)
                      <Tooltip text="Profit target" />
                    </label>
                    <div>
                      <input
                        aria-label="Goal Target"
                        type="number"
                        min={1}
                        step={1}
                        value={inputs.goalTarget}
                        onChange={(e) => setInput('goalTarget', e.target.value)}
                        onBlur={() => commitNumber('goalTarget', 1, undefined, true, false)}
                        onKeyDown={(e) => { if (e.key === 'Enter') commitNumber('goalTarget', 1, undefined, true, true) }}
                        className={`w-full px-2 py-1 text-xs bg-neutral-800 border rounded text-neutral-300 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 ${errors.goalTarget ? 'border-red-500 focus:ring-red-500 focus:border-red-500' : 'border-neutral-700'}`}
                      />
                      {errors.goalTarget && (
                        <div className="mt-1 text-[11px] text-red-400">{errors.goalTarget}</div>
                      )}
                    </div>
                  </div>
                  
                  <div>
                    <label className="flex items-center text-xs text-neutral-400 mb-2">
                      Reinvest %
                      <Tooltip text="Reinvest percentage" />
                    </label>
                    <select
                      value={config.soldiers.reinvestPercent}
                      onChange={(e) => updateConfig({ 
                        soldiers: { ...config.soldiers, reinvestPercent: parseInt(e.target.value) }
                      })}
                      className="w-full px-2 py-1 text-xs bg-neutral-800 border border-neutral-700 rounded text-neutral-300"
                    >
                      <option value="0">0%</option>
                      <option value="25">25%</option>
                      <option value="50">50%</option>
                      <option value="75">75%</option>
                      <option value="100">100%</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Custom Templates */}
              {config.soldiers.type === 'custom' && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowTemplateModal(true)}
                    className="flex items-center gap-2 px-3 py-1 text-xs bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
                  >
                    <Edit2 className="w-3 h-3" />
                    Edit Templates
                  </button>
                  <span className="text-xs text-neutral-400">
                    Configure individual soldier capital and goals
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Deploy Soldiers Button */}
        {configAccountId && configAccountId !== 'all' && (
          <div className="mb-4 p-4 bg-neutral-800/50 rounded-lg border border-neutral-700">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-medium text-neutral-300 mb-1">Deploy Soldiers for {accounts.find(a => a.id === configAccountId)?.name || configAccountId}</h3>
                <p className="text-xs text-neutral-400">
                  {config.soldiers.type === 'uniform' ? 
                    `Deploy ${config.soldiers.count} soldiers with $${config.soldiers.initialCapitalU}U each` :
                    'Deploy soldiers with custom templates'
                  }
                </p>
              </div>
              <button
                onClick={async () => {
                  setIsDeploying(true)
                  setDeployMessage('')
                  try {
                    const response = await fetch('/api/soldiers/deploy', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        accountId: configAccountId,
                        count: config.soldiers.count,
                        capitalU: config.soldiers.initialCapitalU,
                        goalU: config.soldiers.goalTarget,
                        leverage: config.riskControls.leverage
                      })
                    })
                    const data = await response.json()
                    if (response.ok) {
                      setDeployMessage(`✓ Deployed ${data.soldiers?.length || config.soldiers.count} soldiers successfully!`)
                      setTimeout(() => setDeployMessage(''), 5000)
                    } else {
                      setDeployMessage(`✗ Error: ${data.error || 'Failed to deploy soldiers'}`)
                    }
                  } catch (error) {
                    console.error('Failed to deploy soldiers:', error)
                    setDeployMessage('✗ Failed to deploy soldiers')
                  } finally {
                    setIsDeploying(false)
                  }
                }}
                disabled={isDeploying || isInvalidAccount}
                className={`px-6 py-2 text-sm font-medium rounded transition-colors ${
                  isInvalidAccount
                    ? 'bg-neutral-700 text-neutral-400 cursor-not-allowed'
                    : isDeploying 
                      ? 'bg-yellow-500/20 text-yellow-400 cursor-not-allowed' 
                      : 'bg-emerald-500 text-white hover:bg-emerald-600'
                }`}
              >
                {isDeploying ? 'Deploying...' : 'Deploy Soldiers'}
              </button>
            </div>
            {deployMessage && (
              <div className={`mt-3 text-xs ${deployMessage.startsWith('✓') ? 'text-emerald-400' : 'text-red-400'}`}>
                {deployMessage}
              </div>
            )}
            {isInvalidAccount && (
              <div className="mt-2 text-xs text-red-400">Account '{configAccountId}' not found. Please select a valid account.</div>
            )}
          </div>
        )}

        {/* Global Controls */}
        <div className="flex items-center justify-between border-t border-neutral-800 pt-4">
          <div className="flex items-center gap-3">
            <button
              onClick={handleOptimizeNow}
              disabled={isOptimizing}
              className={`flex items-center gap-2 px-4 py-2 text-sm rounded transition-colors ${
                isOptimizing 
                  ? 'bg-yellow-500/20 text-yellow-400 cursor-not-allowed' 
                  : 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30'
              }`}
            >
              <PlayCircle className="w-4 h-4" />
              {isOptimizing ? 'Optimizing...' : 'Re-Optimize Now'}
            </button>
            
            <button
              onClick={handlePauseAll}
              className={`flex items-center gap-2 px-4 py-2 text-sm rounded transition-colors ${
                isPaused 
                  ? 'bg-yellow-500/20 text-yellow-400' 
                  : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
              }`}
            >
              <PauseCircle className="w-4 h-4" />
              {isPaused ? 'Resume All' : 'Pause All Soldiers'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-400">Paper Mode</span>
            <button
              onClick={() => setIsPaperMode(!isPaperMode)}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                isPaperMode ? 'bg-yellow-500' : 'bg-neutral-700'
              }`}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                isPaperMode ? 'translate-x-6' : 'translate-x-1'
              }`} />
            </button>
          </div>
        </div>

        {/* Template Modal */}
        {showTemplateModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-neutral-900 rounded-lg p-6 max-w-3xl w-full max-h-[80vh] overflow-auto">
              <h3 className="text-lg font-semibold mb-4">Soldier Templates</h3>
              <p className="text-sm text-neutral-400 mb-4">
                Configure individual capital allocation for each soldier template
              </p>
              
              <div className="text-center py-8 text-neutral-500 border border-neutral-800 rounded">
                Template configuration coming soon...
              </div>
              
              <div className="flex justify-end gap-2 mt-4">
                <button
                  onClick={() => setShowTemplateModal(false)}
                  className="px-4 py-2 text-sm bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => setShowTemplateModal(false)}
                  className="px-4 py-2 text-sm bg-sky-500 hover:bg-sky-600 rounded transition-colors"
                >
                  Save Templates
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
