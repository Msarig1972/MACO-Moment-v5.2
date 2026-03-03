import { useState, useEffect, useCallback } from 'react'

const API = 'http://localhost:9000'

interface Finding {
  id: number
  runId: string
  timestamp: string
  soldierId: string | null
  symbol: string | null
  tradeId: number | null
  signalLogId: number | null
  candleTimestamp: number | null
  area: string
  checkId: string
  issueType: string
  severity: 'CRITICAL' | 'WARNING'
  expectedValue: string | null
  actualValue: string | null
  discrepancyPercent: number | null
  evidence: any
  status: string
  resolvedAt: string | null
  notes: string | null
  createdAt: string
  groupingKey: string | null
  occurrenceCount: number
  firstSeenAt: string | null
  lastSeenAt: string | null
  sampleSignalLogIds: number[]
}

interface RunSummary {
  id: string
  startedAt: string
  completedAt: string | null
  trigger: string
  soldiersInspected: number
  tradesInspected: number
  signalsInspected: number
  candlesInspected: number
  findingsTotal: number
  findingsCritical: number
  findingsWarning: number
  status: string
  error: string | null
  durationMs: number | null
}

interface HealthEntry {
  soldierId: string
  symbol: string
  status: 'green' | 'yellow' | 'red'
  criticalCount: number
  warningCount: number
}

const AREA_LABELS: Record<string, string> = {
  CANDLE: 'Candle Continuity',
  SIGNAL: 'Signal Integrity',
  TRADE: 'Trade P&L',
  PRICE: 'Price & Slippage',
  PROVENANCE: 'Data Provenance',
  ANOMALY: 'Anomaly Detection',
}

const SEVERITY_COLORS: Record<string, string> = {
  CRITICAL: 'bg-red-500/20 text-red-400 border-red-500/30',
  WARNING: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
}

const STATUS_COLORS: Record<string, string> = {
  OPEN: 'text-red-400',
  ACKNOWLEDGED: 'text-amber-400',
  RESOLVED: 'text-green-400',
  FALSE_POSITIVE: 'text-neutral-500',
}

export function InspectorPanel() {
  const [findings, setFindings] = useState<Finding[]>([])
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [health, setHealth] = useState<HealthEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [runningInspection, setRunningInspection] = useState(false)
  const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null)
  const [activeTab, setActiveTab] = useState<'findings' | 'runs' | 'health'>('findings')
  const [error, setError] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [showClearConfirm, setShowClearConfirm] = useState(false)
  const [collapseDuplicates, setCollapseDuplicates] = useState(true)

  // Filters
  const [filterSeverity, setFilterSeverity] = useState<string>('')
  const [filterArea, setFilterArea] = useState<string>('')
  const [filterStatus, setFilterStatus] = useState<string>('OPEN')
  const [filterSymbol, setFilterSymbol] = useState<string>('')

  const fetchFindings = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (filterSeverity) params.set('severity', filterSeverity)
      if (filterArea) params.set('area', filterArea)
      if (filterStatus) params.set('status', filterStatus)
      if (filterSymbol) params.set('symbol', filterSymbol)
      params.set('limit', '200')
      const res = await fetch(`${API}/api/inspector/findings?${params}`)
      const data = await res.json()
      setFindings(data.findings || [])
    } catch (e: any) {
      console.error('Failed to fetch findings:', e)
    }
  }, [filterSeverity, filterArea, filterStatus, filterSymbol])

  const fetchRuns = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/inspector/runs?limit=20`)
      const data = await res.json()
      setRuns(data.runs || [])
    } catch (e: any) {
      console.error('Failed to fetch runs:', e)
    }
  }, [])

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/inspector/health`)
      const data = await res.json()
      setHealth(data.health || [])
    } catch (e: any) {
      console.error('Failed to fetch health:', e)
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      await Promise.all([fetchFindings(), fetchRuns(), fetchHealth()])
    } catch (e: any) {
      setError(e.message)
    }
    setLoading(false)
  }, [fetchFindings, fetchRuns, fetchHealth])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const runInspection = async () => {
    setRunningInspection(true)
    setError(null)
    try {
      const res = await fetch(`${API}/api/inspector/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const data = await res.json()
      if (data.error) {
        setError(data.error)
      }
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    }
    setRunningInspection(false)
  }

  const clearAllFindings = async () => {
    setClearing(true)
    setError(null)
    try {
      const res = await fetch(`${API}/api/inspector/clear`, { method: 'DELETE' })
      const data = await res.json()
      if (data.error) {
        setError(data.error)
      }
      setShowClearConfirm(false)
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    }
    setClearing(false)
  }

  const updateFindingStatus = async (findingId: number, newStatus: string) => {
    try {
      await fetch(`${API}/api/inspector/findings/${findingId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      })
      await fetchFindings()
      setSelectedFinding(null)
    } catch (e: any) {
      console.error('Failed to update finding:', e)
    }
  }

  const formatTime = (iso: string | null) => {
    if (!iso) return '—'
    try {
      return new Date(iso).toLocaleString()
    } catch { return iso }
  }

  const latestRun = runs[0]
  const totalOccurrences = findings.reduce((sum, f) => sum + (f.occurrenceCount || 1), 0)
  const totalOpen = findings.filter(f => f.status === 'OPEN').length
  const totalCritical = findings.filter(f => f.severity === 'CRITICAL' && f.status === 'OPEN').length
  const totalWarning = findings.filter(f => f.severity === 'WARNING' && f.status === 'OPEN').length

  const displayFindings = collapseDuplicates
    ? [...findings].sort((a, b) => (b.occurrenceCount || 1) - (a.occurrenceCount || 1))
    : findings

  return (
    <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            Forensic Inspector
          </h1>
          <p className="text-neutral-400 text-sm mt-1">
            Automated integrity auditor — Data, Signal & Trade validation
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowClearConfirm(true)}
            disabled={clearing || runningInspection}
            className={`px-4 py-2.5 rounded-lg font-medium text-sm transition-all ${
              clearing
                ? 'bg-neutral-700 text-neutral-400 cursor-wait'
                : 'bg-red-600/20 border border-red-500/40 hover:bg-red-600/30 text-red-400'
            }`}
          >
            {clearing ? 'Clearing...' : 'Clear All Findings'}
          </button>
          <button
            onClick={runInspection}
            disabled={runningInspection}
            className={`px-5 py-2.5 rounded-lg font-medium text-sm transition-all ${
              runningInspection
                ? 'bg-neutral-700 text-neutral-400 cursor-wait'
                : 'bg-sky-600 hover:bg-sky-500 text-white'
            }`}
          >
            {runningInspection ? 'Running...' : 'Run Inspection'}
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-3 rounded-lg text-sm">
          {error}
        </div>
      )}

      {/* Clear Confirmation Modal */}
      {showClearConfirm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowClearConfirm(false)}>
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-md w-full mx-4 shadow-2xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-2">Clear All Inspector Data?</h3>
            <p className="text-neutral-400 text-sm mb-6">
              Are you sure? This will delete all inspection history — all findings and all run records will be permanently removed.
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowClearConfirm(false)}
                className="px-4 py-2 text-sm rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={clearAllFindings}
                disabled={clearing}
                className="px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium transition-colors"
              >
                {clearing ? 'Clearing...' : 'Delete All'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <SummaryCard label="Open Findings" value={totalOpen} color={totalOpen > 0 ? 'text-red-400' : 'text-green-400'} />
        <SummaryCard label="Critical" value={totalCritical} color={totalCritical > 0 ? 'text-red-400' : 'text-neutral-400'} />
        <SummaryCard label="Warnings" value={totalWarning} color={totalWarning > 0 ? 'text-amber-400' : 'text-neutral-400'} />
        <SummaryCard label="Last Run" value={latestRun ? `${latestRun.durationMs || 0}ms` : 'Never'} color="text-neutral-300" />
        <SummaryCard label="Soldiers" value={latestRun?.soldiersInspected ?? 0} color="text-neutral-300" />
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-neutral-800">
        {(['findings', 'runs', 'health'] as const).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === tab
                ? 'text-sky-400 border-b-2 border-sky-400'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {tab === 'findings'
              ? `Findings (${findings.length}${totalOccurrences > findings.length ? ` / ${totalOccurrences} total` : ''})`
              : tab === 'runs' ? 'Run History' : 'Soldier Health'}
          </button>
        ))}
      </div>

      {/* Findings Tab */}
      {activeTab === 'findings' && (
        <div className="space-y-4">
          {/* Filters */}
          <div className="flex flex-wrap gap-3">
            <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
              className="bg-neutral-800 border border-neutral-700 text-neutral-200 text-sm rounded px-3 py-1.5">
              <option value="">All Status</option>
              <option value="OPEN">Open</option>
              <option value="ACKNOWLEDGED">Acknowledged</option>
              <option value="RESOLVED">Resolved</option>
              <option value="FALSE_POSITIVE">False Positive</option>
            </select>
            <select value={filterSeverity} onChange={e => setFilterSeverity(e.target.value)}
              className="bg-neutral-800 border border-neutral-700 text-neutral-200 text-sm rounded px-3 py-1.5">
              <option value="">All Severity</option>
              <option value="CRITICAL">Critical</option>
              <option value="WARNING">Warning</option>
            </select>
            <select value={filterArea} onChange={e => setFilterArea(e.target.value)}
              className="bg-neutral-800 border border-neutral-700 text-neutral-200 text-sm rounded px-3 py-1.5">
              <option value="">All Areas</option>
              {Object.entries(AREA_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Filter by symbol..."
              value={filterSymbol}
              onChange={e => setFilterSymbol(e.target.value.toUpperCase())}
              className="bg-neutral-800 border border-neutral-700 text-neutral-200 text-sm rounded px-3 py-1.5 w-40"
            />
            <button onClick={fetchFindings} className="px-3 py-1.5 text-sm bg-neutral-700 hover:bg-neutral-600 text-neutral-200 rounded">
              Refresh
            </button>
            <button
              onClick={() => setCollapseDuplicates(p => !p)}
              className={`px-3 py-1.5 text-sm rounded transition-colors ${
                collapseDuplicates
                  ? 'bg-sky-600/20 border border-sky-500/40 text-sky-400'
                  : 'bg-neutral-700 text-neutral-400'
              }`}
            >
              {collapseDuplicates ? 'Grouped' : 'Ungrouped'}
            </button>
          </div>

          {/* Findings Table */}
          {findings.length === 0 ? (
            <div className="text-center py-12 text-neutral-500">
              {loading ? 'Loading...' : 'No findings match your filters.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-neutral-500 border-b border-neutral-800">
                    <th className="text-left py-2 px-2 font-medium">Severity</th>
                    <th className="text-left py-2 px-2 font-medium">Area</th>
                    <th className="text-left py-2 px-2 font-medium">Type</th>
                    <th className="text-left py-2 px-2 font-medium">Symbol</th>
                    <th className="text-right py-2 px-2 font-medium">Occurrences</th>
                    <th className="text-left py-2 px-2 font-medium">Expected</th>
                    <th className="text-left py-2 px-2 font-medium">Actual</th>
                    <th className="text-left py-2 px-2 font-medium">Status</th>
                    <th className="text-left py-2 px-2 font-medium">First / Last Seen</th>
                  </tr>
                </thead>
                <tbody>
                  {displayFindings.map(f => (
                    <tr
                      key={f.id}
                      onClick={() => setSelectedFinding(f)}
                      className="border-b border-neutral-800/50 hover:bg-neutral-800/40 cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-2">
                        <span className={`text-xs px-2 py-0.5 rounded border ${SEVERITY_COLORS[f.severity]}`}>
                          {f.severity}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-neutral-300">{AREA_LABELS[f.area] || f.area}</td>
                      <td className="py-2 px-2 font-mono text-neutral-200 text-xs">{f.issueType}</td>
                      <td className="py-2 px-2 text-neutral-300">{f.symbol || '—'}</td>
                      <td className="py-2 px-2 text-right">
                        {(f.occurrenceCount || 1) > 1 ? (
                          <span className="text-xs px-2 py-0.5 rounded bg-purple-500/20 text-purple-400 border border-purple-500/30 font-mono">
                            {f.occurrenceCount}x
                          </span>
                        ) : (
                          <span className="text-xs text-neutral-600">1</span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-green-400 text-xs max-w-[120px] truncate" title={f.expectedValue || ''}>
                        {f.expectedValue || '—'}
                      </td>
                      <td className="py-2 px-2 text-red-400 text-xs max-w-[120px] truncate" title={f.actualValue || ''}>
                        {f.actualValue || '—'}
                      </td>
                      <td className={`py-2 px-2 text-xs font-medium ${STATUS_COLORS[f.status] || 'text-neutral-400'}`}>
                        {f.status}
                      </td>
                      <td className="py-2 px-2 text-neutral-500 text-xs whitespace-nowrap">
                        <div>{formatTime(f.firstSeenAt || f.timestamp)}</div>
                        {f.lastSeenAt && f.lastSeenAt !== f.firstSeenAt && (
                          <div className="text-neutral-600">{formatTime(f.lastSeenAt)}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Runs Tab */}
      {activeTab === 'runs' && (
        <div className="overflow-x-auto">
          {runs.length === 0 ? (
            <div className="text-center py-12 text-neutral-500">No inspection runs yet.</div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-neutral-500 border-b border-neutral-800">
                  <th className="text-left py-2 px-2 font-medium">Run ID</th>
                  <th className="text-left py-2 px-2 font-medium">Trigger</th>
                  <th className="text-left py-2 px-2 font-medium">Status</th>
                  <th className="text-left py-2 px-2 font-medium">Soldiers</th>
                  <th className="text-left py-2 px-2 font-medium">Trades</th>
                  <th className="text-left py-2 px-2 font-medium">Candles</th>
                  <th className="text-right py-2 px-2 font-medium">Critical</th>
                  <th className="text-right py-2 px-2 font-medium">Warning</th>
                  <th className="text-right py-2 px-2 font-medium">Total</th>
                  <th className="text-right py-2 px-2 font-medium">Duration</th>
                  <th className="text-left py-2 px-2 font-medium">Started</th>
                </tr>
              </thead>
              <tbody>
                {runs.map(r => (
                  <tr key={r.id} className="border-b border-neutral-800/50 hover:bg-neutral-800/40">
                    <td className="py-2 px-2 font-mono text-xs text-neutral-400">{r.id.slice(-12)}</td>
                    <td className="py-2 px-2 text-neutral-300 capitalize">{r.trigger}</td>
                    <td className="py-2 px-2">
                      <span className={`text-xs px-2 py-0.5 rounded ${
                        r.status === 'COMPLETED' ? 'bg-green-500/20 text-green-400' :
                        r.status === 'RUNNING' ? 'bg-blue-500/20 text-blue-400' :
                        'bg-red-500/20 text-red-400'
                      }`}>{r.status}</span>
                    </td>
                    <td className="py-2 px-2 text-neutral-300">{r.soldiersInspected}</td>
                    <td className="py-2 px-2 text-neutral-300">{r.tradesInspected}</td>
                    <td className="py-2 px-2 text-neutral-300">{r.candlesInspected}</td>
                    <td className="py-2 px-2 text-right text-red-400 font-medium">{r.findingsCritical}</td>
                    <td className="py-2 px-2 text-right text-amber-400 font-medium">{r.findingsWarning}</td>
                    <td className="py-2 px-2 text-right text-neutral-200 font-medium">{r.findingsTotal}</td>
                    <td className="py-2 px-2 text-right text-neutral-400">{r.durationMs ? `${r.durationMs}ms` : '—'}</td>
                    <td className="py-2 px-2 text-neutral-500 text-xs whitespace-nowrap">{formatTime(r.startedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Health Tab */}
      {activeTab === 'health' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {health.length === 0 ? (
            <div className="col-span-full text-center py-12 text-neutral-500">No soldiers to display.</div>
          ) : (
            health.map(h => (
              <div
                key={h.soldierId}
                className={`rounded-lg border p-4 ${
                  h.status === 'red' ? 'border-red-500/40 bg-red-500/5' :
                  h.status === 'yellow' ? 'border-amber-500/40 bg-amber-500/5' :
                  'border-green-500/40 bg-green-500/5'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="font-medium text-neutral-200">{h.symbol}</span>
                  <span className={`w-3 h-3 rounded-full ${
                    h.status === 'red' ? 'bg-red-500' :
                    h.status === 'yellow' ? 'bg-amber-500' :
                    'bg-green-500'
                  }`} />
                </div>
                <div className="text-xs text-neutral-500 font-mono truncate mb-2">{h.soldierId}</div>
                <div className="flex gap-3 text-xs">
                  <span className="text-red-400">{h.criticalCount} critical</span>
                  <span className="text-amber-400">{h.warningCount} warning</span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Finding Detail Modal */}
      {selectedFinding && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onClick={() => setSelectedFinding(null)}>
          <div
            className="bg-neutral-900 border border-neutral-700 rounded-xl max-w-2xl w-full max-h-[80vh] overflow-y-auto shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="sticky top-0 bg-neutral-900 border-b border-neutral-800 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-white">Finding Detail</h2>
                <span className={`text-xs px-2 py-0.5 rounded border ${SEVERITY_COLORS[selectedFinding.severity]}`}>
                  {selectedFinding.severity}
                </span>
                <span className={`ml-2 text-xs font-medium ${STATUS_COLORS[selectedFinding.status]}`}>
                  {selectedFinding.status}
                </span>
              </div>
              <button onClick={() => setSelectedFinding(null)} className="text-neutral-400 hover:text-white text-xl">&times;</button>
            </div>
            <div className="px-6 py-4 space-y-4">
              <DetailRow label="Issue Type" value={selectedFinding.issueType} mono />
              <DetailRow label="Area" value={`${AREA_LABELS[selectedFinding.area] || selectedFinding.area} (${selectedFinding.checkId})`} />
              <DetailRow label="Symbol" value={selectedFinding.symbol || '—'} />
              <DetailRow label="Soldier ID" value={selectedFinding.soldierId || '—'} mono />
              {selectedFinding.tradeId && <DetailRow label="Trade ID" value={`#${selectedFinding.tradeId}`} />}
              <DetailRow label="Expected" value={selectedFinding.expectedValue || '—'} green />
              <DetailRow label="Actual" value={selectedFinding.actualValue || '—'} red />
              {selectedFinding.discrepancyPercent != null && (
                <DetailRow label="Discrepancy" value={`${selectedFinding.discrepancyPercent.toFixed(4)}%`} />
              )}
              <DetailRow label="Timestamp" value={formatTime(selectedFinding.timestamp)} />
              {(selectedFinding.occurrenceCount || 1) > 1 && (
                <>
                  <DetailRow label="Occurrences" value={`${selectedFinding.occurrenceCount}`} />
                  <DetailRow label="First Seen" value={formatTime(selectedFinding.firstSeenAt || selectedFinding.timestamp)} />
                  <DetailRow label="Last Seen" value={formatTime(selectedFinding.lastSeenAt || selectedFinding.timestamp)} />
                  {selectedFinding.sampleSignalLogIds?.length > 0 && (
                    <DetailRow label="Sample IDs" value={selectedFinding.sampleSignalLogIds.join(', ')} mono />
                  )}
                </>
              )}

              {/* Evidence */}
              <div>
                <div className="text-xs text-neutral-500 mb-1">Evidence</div>
                <pre className="bg-neutral-950 border border-neutral-800 rounded-lg p-3 text-xs text-neutral-300 overflow-x-auto whitespace-pre-wrap">
                  {JSON.stringify(selectedFinding.evidence, null, 2)}
                </pre>
              </div>

              {/* Actions */}
              <div className="flex gap-2 pt-2 border-t border-neutral-800">
                {selectedFinding.status === 'OPEN' && (
                  <>
                    <button
                      onClick={() => updateFindingStatus(selectedFinding.id, 'ACKNOWLEDGED')}
                      className="px-3 py-1.5 text-xs bg-amber-500/20 text-amber-400 rounded hover:bg-amber-500/30"
                    >
                      Acknowledge
                    </button>
                    <button
                      onClick={() => updateFindingStatus(selectedFinding.id, 'RESOLVED')}
                      className="px-3 py-1.5 text-xs bg-green-500/20 text-green-400 rounded hover:bg-green-500/30"
                    >
                      Resolve
                    </button>
                    <button
                      onClick={() => updateFindingStatus(selectedFinding.id, 'FALSE_POSITIVE')}
                      className="px-3 py-1.5 text-xs bg-neutral-500/20 text-neutral-400 rounded hover:bg-neutral-500/30"
                    >
                      False Positive
                    </button>
                  </>
                )}
                {selectedFinding.status === 'ACKNOWLEDGED' && (
                  <button
                    onClick={() => updateFindingStatus(selectedFinding.id, 'RESOLVED')}
                    className="px-3 py-1.5 text-xs bg-green-500/20 text-green-400 rounded hover:bg-green-500/30"
                  >
                    Resolve
                  </button>
                )}
                {(selectedFinding.status === 'RESOLVED' || selectedFinding.status === 'FALSE_POSITIVE') && (
                  <button
                    onClick={() => updateFindingStatus(selectedFinding.id, 'OPEN')}
                    className="px-3 py-1.5 text-xs bg-red-500/20 text-red-400 rounded hover:bg-red-500/30"
                  >
                    Re-open
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SummaryCard({ label, value, color }: { label: string; value: string | number; color: string }) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-lg px-4 py-3">
      <div className="text-xs text-neutral-500 mb-1">{label}</div>
      <div className={`text-xl font-bold ${color}`}>{value}</div>
    </div>
  )
}

function DetailRow({ label, value, mono, green, red }: { label: string; value: string; mono?: boolean; green?: boolean; red?: boolean }) {
  return (
    <div className="flex items-baseline gap-3">
      <div className="text-xs text-neutral-500 w-28 shrink-0">{label}</div>
      <div className={`text-sm break-all ${mono ? 'font-mono' : ''} ${green ? 'text-green-400' : red ? 'text-red-400' : 'text-neutral-200'}`}>
        {value}
      </div>
    </div>
  )
}
