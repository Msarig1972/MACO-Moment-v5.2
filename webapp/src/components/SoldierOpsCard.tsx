import { 
  Pause, Play, Square, Settings, TrendingUp, TrendingDown, Clock, 
  DollarSign, Target, PlayCircle, AlertCircle, Trash2, Info, 
  ExternalLink, Calendar, Activity, Shield 
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useWS } from '../ws/WebSocketManager'
import { useStore } from '../state/store'
import { Soldier } from '../state/store'
import { cn } from '../lib/ui'
import { useState } from 'react'
import { TemplateEditor } from './TemplateEditor'

interface Props {
  soldier: Soldier
}

export function SoldierOpsCard({ soldier }: Props) {
  const navigate = useNavigate()
  const { send } = useWS()
  const { accounts, selectedAccountId, updateSoldier, removeSoldier } = useStore()
  const accountName = accounts.find(a => a.id === soldier.accountId)?.name || soldier.accountId
  const [isTemplateEditorOpen, setIsTemplateEditorOpen] = useState(false)
  const [isStarting, setIsStarting] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [showWarning, setShowWarning] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  
  // Helper functions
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
    : null

  const deployedDate = soldier.deployedAt
    ? new Date(soldier.deployedAt).toLocaleDateString()
    : null

  const currentCapital = soldier.capitalU || 0
  const initialCapital = soldier.initialCapitalU || soldier.capitalU || 0
  const capitalChange = currentCapital - initialCapital
  const capitalChangePercent = initialCapital > 0 
    ? ((capitalChange / initialCapital) * 100).toFixed(2)
    : '0.00'

  const validateConfig = (): { valid: boolean; error?: string } => {
    if (!selectedAccountId || selectedAccountId === 'all') {
      return { valid: false, error: 'Please select a specific account' }
    }
    
    if (!soldier.capitalU || soldier.capitalU < 1) {
      return { valid: false, error: `Invalid capital: $${soldier.capitalU}. Must be at least $1` }
    }
    
    if (!soldier.goalU || soldier.goalU <= soldier.capitalU) {
      return { valid: false, error: `Invalid goal: $${soldier.goalU}. Must be greater than capital ($${soldier.capitalU})` }
    }
    
    const reinvest = soldier.reinvestPercent || 100
    if (reinvest < 0 || reinvest > 100) {
      return { valid: false, error: `Invalid reinvest: ${reinvest}%. Must be 0-100%` }
    }
    
    if (soldier.status !== 'ready') {
      return { valid: false, error: `Soldier not ready (current: ${soldier.status})` }
    }
    
    return { valid: true }
  }

  const handleStart = async () => {
    setValidationError(null)
    setShowWarning(false)
    
    const validation = validateConfig()
    if (!validation.valid) {
      setValidationError(validation.error || 'Invalid configuration')
      setTimeout(() => setValidationError(null), 5000)
      return
    }
    
    setShowWarning(true)
    setTimeout(() => setShowWarning(false), 3000)
    
    setIsStarting(true)
    
    try {
      const response = await fetch(`/api/soldiers/${soldier.id}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          capitalU: soldier.capitalU,
          goalU: soldier.goalU,
          reinvestPercent: soldier.reinvestPercent || 100,
          accountId: soldier.accountId,
          symbol: soldier.symbol
        })
      })
      
      if (response.ok) {
        updateSoldier(soldier.id, { status: 'active', startedAt: new Date().toISOString() })
        const championInfo = typeof soldier.champion === 'string' 
          ? soldier.champion 
          : soldier.champion ? `${soldier.champion.maType} ${soldier.champion.timeframe}` : 'Custom'
        console.log(`✅ Soldier ${soldier.id} started trading on ${soldier.symbol} with ${championInfo}`)
      } else {
        const error = await response.text()
        console.error('Failed to start soldier:', error)
        setValidationError(`Failed to start: ${error}`)
        setTimeout(() => setValidationError(null), 5000)
      }
    } catch (error) {
      console.error('Error starting soldier:', error)
      setValidationError('Network error. Check console for details.')
      setTimeout(() => setValidationError(null), 5000)
    } finally {
      setIsStarting(false)
    }
  }

  const handlePause = () => {
    send({ 
      type: 'soldierControl', 
      data: { 
        soldierId: soldier.id, 
        action: soldier.status === 'paused' ? 'resume' : 'pause' 
      } 
    })
  }

  const handleStop = () => {
    if (confirm('Stop this soldier? This will close all positions.')) {
      send({ 
        type: 'soldierControl', 
        data: { 
          soldierId: soldier.id, 
          action: 'stop' 
        } 
      })
    }
  }
  
  const handleEditTemplate = () => {
    setIsTemplateEditorOpen(true)
  }
  
  const handleDelete = async () => {
    if (soldier.status !== 'ready' && soldier.status !== 'paused') {
      setValidationError(`Cannot delete ${soldier.status} soldier. Stop it first.`)
      setTimeout(() => setValidationError(null), 5000)
      return
    }
    
    if (!confirm(`Delete this soldier?\n\nSoldier: ${soldier.id}\nSymbol: ${soldier.symbol}\nStatus: ${soldier.status}\n\nThis action cannot be undone.`)) {
      return
    }
    
    setIsDeleting(true)
    
    try {
      const response = await fetch(`/api/soldiers/${soldier.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' }
      })
      
      let data: any
      const contentType = response.headers.get('content-type')
      
      // Parse response based on content type
      if (contentType && contentType.includes('application/json')) {
        data = await response.json()
      } else {
        // If not JSON, try to get text (might be HTML error page)
        const text = await response.text()
        data = { error: text.slice(0, 200) } // Limit error text length
      }
      
      if (response.ok && data.success) {
        // Success - remove from local state
        removeSoldier(soldier.id)
        send({
          type: 'soldierDeleted',
          data: {
            soldierId: soldier.id,
            accountId: soldier.accountId
          }
        })
        console.log(`🗑️ Soldier ${soldier.id} deleted successfully`)
        
        // Show success message
        const successMsg = data.message || 'Soldier deleted'
        console.log(successMsg)
      } else {
        // Error - show user-friendly message
        const errorMsg = data.error || data.message || 'Unknown error occurred'
        console.error('Failed to delete soldier:', errorMsg)
        
        // Clean error message for user display
        const userMsg = errorMsg.includes('<') 
          ? 'Server error. Please try again.'
          : errorMsg
          
        setValidationError(`Failed to delete: ${userMsg}`)
        setTimeout(() => setValidationError(null), 5000)
      }
    } catch (error: any) {
      console.error('Error deleting soldier:', error)
      
      // Provide user-friendly error message
      const errorMessage = error.message || 'Network error'
      const userMessage = errorMessage.includes('Failed to fetch') 
        ? 'Cannot connect to server. Please check if the backend is running.'
        : errorMessage.includes('NetworkError')
        ? 'Network connection failed. Please check your internet.'
        : `Error: ${errorMessage}`
      
      setValidationError(userMessage)
      setTimeout(() => setValidationError(null), 5000)
    } finally {
      setIsDeleting(false)
    }
  }
  
  const handleSaveTemplate = async (updates: { capitalU: number; goalU: number; reinvestPercent: number }) => {
    try {
      const response = await fetch(`/api/soldiers/${soldier.id}/template`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      })
      
      if (response.ok) {
        console.log(`✅ Updated template for soldier ${soldier.id}`)
        send({ 
          type: 'soldierControl', 
          data: { 
            soldierId: soldier.id, 
            action: 'refresh' 
          } 
        })
      } else {
        console.error('Failed to update template')
      }
    } catch (error) {
      console.error('Error updating template:', error)
    }
  }

  const handleViewDetails = () => {
    // Navigate to unified soldier details page
    navigate(`/soldiers/${soldier.id}`)
  }

  // Extract champion info
  const championSummary = (() => {
    if (!soldier.champion || typeof soldier.champion === 'string') {
      return soldier.champion || 'No champion'
    }
    const c = soldier.champion
    return `${c.maType || 'MA'} ${c.fast}/${c.slow} ${c.timeframe || ''} ${c.exitMode || 'OCO'}`
  })()

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active': return 'text-emerald-400 bg-emerald-500/10'
      case 'ready': return 'text-blue-400 bg-blue-500/10'
      case 'paused': return 'text-yellow-400 bg-yellow-500/10'
      case 'stopped': return 'text-red-400 bg-red-500/10'
      default: return 'text-neutral-400 bg-neutral-800'
    }
  }

  const statusColor = getStatusColor(soldier.status)
  const pnlColor = soldier.pnl > 0 ? 'text-emerald-400' : soldier.pnl < 0 ? 'text-red-400' : 'text-neutral-400'

  return (
    <div className="relative bg-neutral-900 border border-neutral-800 rounded-lg p-4 hover:border-neutral-700 transition-colors">
      {/* Header Row */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Shield className={cn(
            "size-5",
            soldier.status === 'active' ? 'text-emerald-400' :
            soldier.status === 'ready' ? 'text-blue-400' :
            soldier.status === 'paused' ? 'text-yellow-400' :
            'text-neutral-400'
          )} />
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold">{soldier.symbol}</span>
              <span className={cn("px-2 py-0.5 rounded text-xs", statusColor)}>
                {soldier.status.toUpperCase()}
              </span>
            </div>
            <div className="text-xs text-neutral-500 mt-1">
              {accountName} • ID: {soldier.id.slice(0, 8)}
            </div>
          </div>
        </div>
        
        {/* View Details Button */}
        <button
          onClick={handleViewDetails}
          className="flex items-center gap-1 px-3 py-1 text-sm text-blue-400 hover:text-blue-300 hover:bg-blue-500/10 rounded transition-colors"
          title="View full details in new tab"
        >
          <ExternalLink size={14} />
          View Details
        </button>
      </div>

      {/* Time Info Row */}
      <div className="grid grid-cols-3 gap-4 mb-3 text-sm">
        {deployedDate && (
          <div className="flex items-center gap-2">
            <Calendar size={14} className="text-neutral-500" />
            <div>
              <div className="text-xs text-neutral-500">Deployed</div>
              <div>{deployedDate}</div>
            </div>
          </div>
        )}
        
        {soldier.status === 'active' && runningDuration && (
          <div className="flex items-center gap-2">
            <Clock size={14} className="text-neutral-500" />
            <div>
              <div className="text-xs text-neutral-500">Running</div>
              <div>{runningDuration}</div>
            </div>
          </div>
        )}
        
        <div className="flex items-center gap-2">
          <Activity size={14} className="text-neutral-500" />
          <div>
            <div className="text-xs text-neutral-500">Trades</div>
            <div>{soldier.tradesCount || 0}</div>
          </div>
        </div>
      </div>

      {/* Capital & PnL Row */}
      <div className="grid grid-cols-3 gap-4 mb-3 text-sm">
        <div className="flex items-center gap-2">
          <DollarSign size={14} className="text-neutral-500" />
          <div>
            <div className="text-xs text-neutral-500">Current Capital</div>
            <div className="font-semibold">${currentCapital.toFixed(2)}</div>
          </div>
        </div>
        
        <div className="flex items-center gap-2">
          <Target size={14} className="text-neutral-500" />
          <div>
            <div className="text-xs text-neutral-500">Goal</div>
            <div>${soldier.goalU?.toFixed(2) || '100.00'}</div>
          </div>
        </div>
        
        <div className="flex items-center gap-2">
          {capitalChange >= 0 ? (
            <TrendingUp size={14} className="text-emerald-400" />
          ) : (
            <TrendingDown size={14} className="text-red-400" />
          )}
          <div>
            <div className="text-xs text-neutral-500">P&L</div>
            <div className={pnlColor}>
              ${Math.abs(capitalChange).toFixed(2)} ({capitalChangePercent}%)
            </div>
          </div>
        </div>
      </div>

      {/* Champion Summary */}
      <div className="mb-4">
        <div className="text-xs text-neutral-500 mb-1">Champion Strategy</div>
        <div className="text-sm font-mono bg-neutral-800 px-2 py-1 rounded truncate">
          {championSummary}
        </div>
      </div>

      {/* Validation Messages */}
      {soldier.status === 'ready' && (validationError || showWarning) && (
        <div className="mb-3">
          {validationError && (
            <div className="flex items-center gap-2 text-xs text-red-400 p-2 bg-red-500/10 rounded">
              <AlertCircle size={12} />
              {validationError}
            </div>
          )}
          {showWarning && (
            <div className="flex items-center gap-2 text-xs text-yellow-400 p-2 bg-yellow-500/10 rounded">
              <Info size={12} />
              Starting this soldier will use current settings.
            </div>
          )}
        </div>
      )}

      {/* Control Buttons */}
      <div className="flex gap-2">
        {soldier.status === 'ready' ? (
          <button
            onClick={handleStart}
            disabled={isStarting}
            className={cn(
              "px-3 py-1.5 text-sm rounded flex items-center gap-1 transition-all",
              validateConfig().valid
                ? "bg-emerald-500 text-white hover:bg-emerald-600"
                : "bg-neutral-700 text-neutral-300 hover:bg-neutral-600"
            )}
          >
            <PlayCircle size={14} />
            {isStarting ? 'Starting...' : 'Start Trading'}
          </button>
        ) : (
          <button
            onClick={handlePause}
            className="btn btn-sm flex items-center gap-1"
            disabled={soldier.status === 'idle' || soldier.status === 'stopped'}
          >
            {soldier.status === 'paused' ? (
              <><Play size={14} /> Resume</>
            ) : (
              <><Pause size={14} /> Pause</>
            )}
          </button>
        )}
        
        {soldier.status !== 'ready' && soldier.status !== 'stopped' && (
          <button
            onClick={handleStop}
            className="btn btn-sm flex items-center gap-1 text-red-400"
          >
            <Square size={14} /> Stop
          </button>
        )}
        
        <button 
          onClick={handleEditTemplate}
          className="btn btn-sm flex items-center gap-1"
        >
          <Settings size={14} />
          Edit
        </button>
        
        {(soldier.status === 'ready' || soldier.status === 'paused') && (
          <button
            onClick={handleDelete}
            disabled={isDeleting}
            className="ml-auto px-2 py-1 text-sm rounded bg-red-500/10 text-red-400 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1"
          >
            <Trash2 size={14} />
            {isDeleting && 'Deleting...'}
          </button>
        )}
      </div>
      
      {/* Template Editor Modal */}
      <TemplateEditor
        soldier={soldier}
        isOpen={isTemplateEditorOpen}
        onClose={() => setIsTemplateEditorOpen(false)}
        onSave={handleSaveTemplate}
      />
    </div>
  )
}
