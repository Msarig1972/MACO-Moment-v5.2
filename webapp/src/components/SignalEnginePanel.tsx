import React, { useState, useEffect } from 'react'
import { Activity, RefreshCw, TrendingUp, Clock, AlertCircle, CheckCircle } from 'lucide-react'

interface SignalEngineStatus {
  isOptimizing: boolean
  isMonitoring: boolean
  lastOptimization: number
  champions: number
  topGainers: string[]
  activeSoldiers: string[]
  signalCount: number
}

export function SignalEnginePanel() {
  const [status, setStatus] = useState<SignalEngineStatus | null>(null)
  const [isReOptimizing, setIsReOptimizing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // Initial fetch and polling every 5 seconds
    let mounted = true
    const poll = async () => {
      if (!mounted) return
      await fetchEngineStatus()
    }
    // immediate
    poll()
    // interval
    const id = setInterval(poll, 5000)
    return () => {
      mounted = false
      clearInterval(id)
    }
  }, [])

  const fetchEngineStatus = async () => {
    try {
      const response = await fetch('/api/signal-engine/status')
      if (response.ok) {
        const data = await response.json()
        setStatus(data)
        setError(null)
        // Turn off local spinner once backend reports not optimizing
        if (isReOptimizing && data && data.isOptimizing === false) {
          setIsReOptimizing(false)
        }
      } else {
        setError('Failed to fetch engine status')
      }
    } catch (err) {
      setError('Network error')
    }
  }

  const handleReOptimize = async () => {
    setIsReOptimizing(true)
    setError(null)
    
    try {
      const response = await fetch('/api/signal-engine/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })
      
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Optimization failed')
      }
      
      // Status will be updated via WebSocket
    } catch (err: any) {
      setError(err.message || 'Failed to start optimization')
      setIsReOptimizing(false)
    }
  }

  const formatTimeAgo = (timestamp: number) => {
    if (!timestamp) return 'Never'
    const seconds = Math.floor((Date.now() - timestamp) / 1000)
    if (seconds < 60) return `${seconds}s ago`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    return `${Math.floor(hours / 24)}d ago`
  }

  return (
    <div className="bg-gray-800 rounded-lg p-6 border border-gray-700">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Activity className="w-5 h-5 text-blue-400" />
          <h2 className="text-lg font-semibold text-gray-100">Signal Engine</h2>
        </div>
        
        <button
          onClick={handleReOptimize}
          disabled={isReOptimizing || status?.isOptimizing}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <RefreshCw className={`w-4 h-4 ${isReOptimizing ? 'animate-spin' : ''}`} />
          {isReOptimizing ? 'Optimizing...' : 'Re-Optimize Now'}
        </button>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-900/20 border border-red-700 rounded-lg flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-400 mt-0.5" />
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {status ? (
        <div className="space-y-4">
          {/* Status Row */}
          <div className="grid grid-cols-3 gap-4">
            <div className="bg-gray-700/50 rounded-lg p-3">
              <div className="flex items-center gap-2 mb-1">
                <Clock className="w-4 h-4 text-gray-400" />
                <p className="text-xs text-gray-400">Last Optimization</p>
              </div>
              <p className="text-sm font-medium text-gray-100">
                {formatTimeAgo(status.lastOptimization)}
              </p>
            </div>
            
            <div className="bg-gray-700/50 rounded-lg p-3">
              <div className="flex items-center gap-2 mb-1">
                <TrendingUp className="w-4 h-4 text-gray-400" />
                <p className="text-xs text-gray-400">Champions</p>
              </div>
              <p className="text-sm font-medium text-gray-100">
                {status.champions} / {status.topGainers.length}
              </p>
            </div>
            
            <div className="bg-gray-700/50 rounded-lg p-3">
              <div className="flex items-center gap-2 mb-1">
                <Activity className="w-4 h-4 text-gray-400" />
                <p className="text-xs text-gray-400">Signals Emitted</p>
              </div>
              <p className="text-sm font-medium text-gray-100">{status.signalCount}</p>
            </div>
          </div>

          {/* Top Gainers */}
          {status.topGainers.length > 0 && (
            <div className="bg-gray-700/50 rounded-lg p-3">
              <p className="text-xs text-gray-400 mb-2">Monitoring Top {status.topGainers.length} Coins</p>
              <div className="flex flex-wrap gap-2">
                {status.topGainers.map(coin => {
                  const hasChampion = status.champions > 0 // Simplified check
                  const isActive = status.activeSoldiers.includes(coin)
                  
                  return (
                    <div
                      key={coin}
                      className={`
                        px-3 py-1 rounded-full text-xs font-medium flex items-center gap-1
                        ${isActive 
                          ? 'bg-green-900/30 text-green-400 border border-green-700' 
                          : hasChampion
                            ? 'bg-blue-900/30 text-blue-400 border border-blue-700'
                            : 'bg-gray-700 text-gray-400 border border-gray-600'
                        }
                      `}
                    >
                      {coin.replace('/USDT', '')}
                      {isActive && <CheckCircle className="w-3 h-3" />}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Engine Status */}
          <div className="flex items-center justify-between pt-2 border-t border-gray-700">
            <div className="flex items-center gap-2">
              <div className={`w-2 h-2 rounded-full ${
                status.isMonitoring ? 'bg-green-400' : 'bg-gray-400'
              } animate-pulse`} />
              <p className="text-xs text-gray-400">
                {status.isMonitoring ? 'Engine Active' : 'Engine Stopped'}
              </p>
            </div>
            
            {status.activeSoldiers.length > 0 && (
              <p className="text-xs text-gray-500">
                {status.activeSoldiers.length} coin{status.activeSoldiers.length > 1 ? 's' : ''} occupied
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-center py-8">
          <div className="text-center">
            <Activity className="w-8 h-8 text-gray-600 mx-auto mb-2" />
            <p className="text-sm text-gray-500">Loading engine status...</p>
          </div>
        </div>
      )}
    </div>
  )
}
