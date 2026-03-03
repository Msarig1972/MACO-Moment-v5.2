import { useState, useEffect } from 'react'
import { X, Save, AlertCircle } from 'lucide-react'
import { Soldier } from '../state/store'

interface TemplateEditorProps {
  soldier: Soldier
  isOpen: boolean
  onClose: () => void
  onSave: (updates: { capitalU: number; goalU: number; reinvestPercent: number }) => void
}

export function TemplateEditor({ soldier, isOpen, onClose, onSave }: TemplateEditorProps) {
  // Guard against undefined values with defaults
  const safeCapitalU = soldier?.capitalU ?? soldier?.capital ?? 100;
  const safeGoalU = soldier?.goalU ?? 1000;
  const safeReinvestPercent = soldier?.reinvestPercent ?? 100;
  
  const [capitalU, setCapitalU] = useState(String(safeCapitalU))
  const [goalU, setGoalU] = useState(String(safeGoalU))
  const [reinvestPercent, setReinvestPercent] = useState(String(safeReinvestPercent))
  const [errors, setErrors] = useState<{ capital?: string; goal?: string; reinvest?: string }>({})
  
  // Reset values when modal opens
  useEffect(() => {
    if (isOpen && soldier) {
      const capital = soldier.capitalU ?? soldier.capital ?? 100;
      const goal = soldier.goalU ?? 1000;
      const reinvest = soldier.reinvestPercent ?? 100;
      setCapitalU(String(capital))
      setGoalU(String(goal))
      setReinvestPercent(String(reinvest))
      setErrors({})
    }
  }, [isOpen, soldier])
  
  const validate = () => {
    const newErrors: typeof errors = {}
    const capital = parseFloat(capitalU)
    const goal = parseFloat(goalU)
    const reinvest = parseFloat(reinvestPercent)
    
    // Capital validation
    if (isNaN(capital) || capital < 1) {
      newErrors.capital = 'Initial capital must be at least $1'
    } else if (capital > 10000) {
      newErrors.capital = 'Initial capital cannot exceed $10,000'
    }
    
    // Goal validation
    if (isNaN(goal) || goal <= capital) {
      newErrors.goal = 'Goal must be greater than initial capital'
    } else if (goal > 100000) {
      newErrors.goal = 'Goal cannot exceed $100,000'
    }
    
    // Reinvest validation
    if (isNaN(reinvest) || reinvest < 0 || reinvest > 100) {
      newErrors.reinvest = 'Reinvest % must be between 0 and 100'
    }
    
    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }
  
  const handleSave = () => {
    if (validate()) {
      onSave({
        capitalU: parseFloat(capitalU),
        goalU: parseFloat(goalU),
        reinvestPercent: parseFloat(reinvestPercent)
      })
      onClose()
    }
  }
  
  if (!isOpen || !soldier) return null
  
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-neutral-900 rounded-lg p-6 w-full max-w-md">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h3 className="text-lg font-semibold">Edit Capital Template</h3>
            <p className="text-sm text-neutral-400 mt-1">
              Soldier {soldier.id || 'Unknown'} - {soldier.symbol || 'Unknown'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1 hover:bg-neutral-800 rounded transition-colors"
          >
            <X size={20} />
          </button>
        </div>
        
        {/* Form Fields */}
        <div className="space-y-4">
          {/* Initial Capital */}
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">
              Initial Capital ($U)
            </label>
            <input
              type="number"
              value={capitalU}
              onChange={(e) => setCapitalU(e.target.value)}
              onBlur={() => validate()}
              min="1"
              max="10000"
              step="0.01"
              className={`w-full px-3 py-2 bg-neutral-800 border rounded-lg text-neutral-200 focus:outline-none focus:ring-2 ${
                errors.capital 
                  ? 'border-red-500 focus:ring-red-500' 
                  : 'border-neutral-700 focus:ring-sky-500'
              }`}
            />
            {errors.capital && (
              <div className="mt-1 text-xs text-red-400 flex items-center gap-1">
                <AlertCircle size={12} /> {errors.capital}
              </div>
            )}
            <div className="mt-1 text-xs text-neutral-500">
              Starting capital for this soldier (min: $1, max: $10,000)
            </div>
          </div>
          
          {/* Goal Target */}
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">
              Goal Target ($U)
            </label>
            <input
              type="number"
              value={goalU}
              onChange={(e) => setGoalU(e.target.value)}
              onBlur={() => validate()}
              min="1"
              max="100000"
              step="0.01"
              className={`w-full px-3 py-2 bg-neutral-800 border rounded-lg text-neutral-200 focus:outline-none focus:ring-2 ${
                errors.goal 
                  ? 'border-red-500 focus:ring-red-500' 
                  : 'border-neutral-700 focus:ring-sky-500'
              }`}
            />
            {errors.goal && (
              <div className="mt-1 text-xs text-red-400 flex items-center gap-1">
                <AlertCircle size={12} /> {errors.goal}
              </div>
            )}
            <div className="mt-1 text-xs text-neutral-500">
              Profit target before stopping (must be {'>'} capital)
            </div>
          </div>
          
          {/* Reinvest Percentage */}
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">
              Reinvest Percentage (%)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={reinvestPercent}
                onChange={(e) => setReinvestPercent(e.target.value)}
                onBlur={() => validate()}
                min="0"
                max="100"
                step="1"
                className={`flex-1 px-3 py-2 bg-neutral-800 border rounded-lg text-neutral-200 focus:outline-none focus:ring-2 ${
                  errors.reinvest 
                    ? 'border-red-500 focus:ring-red-500' 
                    : 'border-neutral-700 focus:ring-sky-500'
                }`}
              />
              <span className="text-neutral-400">%</span>
            </div>
            {errors.reinvest && (
              <div className="mt-1 text-xs text-red-400 flex items-center gap-1">
                <AlertCircle size={12} /> {errors.reinvest}
              </div>
            )}
            <div className="mt-1 text-xs text-neutral-500">
              Percentage of profits to reinvest (0% = take all profit, 100% = compound)
            </div>
          </div>
        </div>
        
        {/* Quick Presets */}
        <div className="mt-6">
          <div className="text-xs text-neutral-400 mb-2">Quick Presets</div>
          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={() => {
                setCapitalU('10')
                setGoalU('100')
                setReinvestPercent('100')
              }}
              className="px-2 py-1 text-xs bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
            >
              $10 → $100
            </button>
            <button
              onClick={() => {
                setCapitalU('50')
                setGoalU('500')
                setReinvestPercent('50')
              }}
              className="px-2 py-1 text-xs bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
            >
              $50 → $500
            </button>
            <button
              onClick={() => {
                setCapitalU('100')
                setGoalU('1000')
                setReinvestPercent('100')
              }}
              className="px-2 py-1 text-xs bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
            >
              $100 → $1K
            </button>
          </div>
        </div>
        
        {/* Current vs New Comparison */}
        <div className="mt-6 p-3 bg-neutral-800/50 rounded">
          <div className="text-xs text-neutral-400 mb-2">Changes Preview</div>
          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-neutral-500">Capital:</span>
              <span>
                ${soldier.capitalU.toFixed(2)} → ${parseFloat(capitalU || '0').toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-500">Goal:</span>
              <span>
                ${(soldier.goalU || 100).toFixed(2)} → ${parseFloat(goalU || '0').toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-500">Reinvest:</span>
              <span>
                {soldier.reinvestPercent || 100}% → {parseFloat(reinvestPercent || '0')}%
              </span>
            </div>
          </div>
        </div>
        
        {/* Actions */}
        <div className="flex gap-3 mt-6">
          <button
            onClick={onClose}
            className="flex-1 px-4 py-2 text-sm bg-neutral-800 hover:bg-neutral-700 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={Object.keys(errors).length > 0}
            className="flex-1 px-4 py-2 text-sm bg-sky-500 hover:bg-sky-600 disabled:bg-neutral-700 disabled:text-neutral-500 rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            <Save size={16} />
            Save Changes
          </button>
        </div>
      </div>
    </div>
  )
}
