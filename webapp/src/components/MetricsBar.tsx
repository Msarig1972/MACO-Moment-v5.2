import { useStore } from '../state/store'
import { useEffect } from 'react'

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card p-4">
      <div className="text-neutral-400 text-xs uppercase tracking-wide">{label}</div>
      <div className="text-2xl font-semibold mt-1">{value}</div>
    </div>
  )
}

export function MetricsBar() {
  const store = useStore()
  const metrics = store.getActiveMetrics()

  useEffect(() => {
    if (metrics && typeof metrics !== 'object') {
      console.error('[MetricsBar] Expected metrics to be an object, got:', typeof metrics, metrics)
    }
  }, [metrics])

  // Safe value formatters with extensive null checks
  const formatEquity = () => {
    try {
      if (!metrics || metrics.totalEquity === null || metrics.totalEquity === undefined) {
        return '--'
      }
      const value = Number(metrics.totalEquity)
      if (isNaN(value)) return '--'
      return `$${value.toLocaleString()}`
    } catch (e) {
      console.error('[MetricsBar] Error formatting equity:', e)
      return '--'
    }
  }

  const formatROI = () => {
    try {
      if (!metrics || metrics.roi24h === null || metrics.roi24h === undefined) {
        return '--'
      }
      const value = Number(metrics.roi24h) * 100
      if (isNaN(value)) return '--'
      return `${value.toFixed(2)}%`
    } catch (e) {
      console.error('[MetricsBar] Error formatting ROI:', e)
      return '--'
    }
  }

  const formatWinRate = () => {
    try {
      if (!metrics || metrics.winRate === null || metrics.winRate === undefined) {
        return '--'
      }
      const value = Number(metrics.winRate) * 100
      if (isNaN(value)) return '--'
      return `${value.toFixed(1)}%`
    } catch (e) {
      console.error('[MetricsBar] Error formatting win rate:', e)
      return '--'
    }
  }

  const formatDD = () => {
    try {
      if (!metrics || metrics.ddPercent === null || metrics.ddPercent === undefined) {
        return '--'
      }
      const value = Number(metrics.ddPercent)
      if (isNaN(value)) return '--'
      return `${value.toFixed(2)}%`
    } catch (e) {
      console.error('[MetricsBar] Error formatting DD:', e)
      return '--'
    }
  }

  // Show loading state if no metrics yet
  if (!metrics) {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Stat label="Total Equity" value="Loading..." />
        <Stat label="24h ROI" value="Loading..." />
        <Stat label="Win Rate" value="Loading..." />
        <Stat label="DD%" value="Loading..." />
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
      <Stat label="Total Equity" value={formatEquity()} />
      <Stat label="24h ROI" value={formatROI()} />
      <Stat label="Win Rate" value={formatWinRate()} />
      <Stat label="DD%" value={formatDD()} />
    </div>
  )
}
