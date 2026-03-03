import React, { useState, useEffect } from 'react'
import { Save, Plus, Trash2, Copy, AlertCircle, TrendingUp, Shield, Zap } from 'lucide-react'

interface SoldierTemplate {
  id: string
  name: string
  initialCapitalU: number
  goalTarget: number
  reinvestPercent: number
  leverage: number
  marketType: 'futures' | 'spot'
  direction: 'both' | 'long' | 'short'
  riskProfile: string
  stopLoss: number
  takeProfit: number
}

export function SoldierTemplateManager() {
  const [templates, setTemplates] = useState<SoldierTemplate[]>([])
  const [editingTemplate, setEditingTemplate] = useState<SoldierTemplate | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    loadTemplates()
  }, [])

  const loadTemplates = async () => {
    try {
      const response = await fetch('/api/soldier-templates')
      if (response.ok) {
        const data = await response.json()
        setTemplates(data.templates || [])
      }
    } catch (err) {
      console.error('Failed to load templates:', err)
    }
  }

  const saveTemplate = async (template: SoldierTemplate) => {
    setError('')
    setSuccess('')
    
    if (!template.name) {
      setError('Template name is required')
      return
    }
    
    try {
      const response = await fetch('/api/soldier-templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(template)
      })
      
      if (response.ok) {
        setSuccess(`Template "${template.name}" saved successfully`)
        await loadTemplates()
        setEditingTemplate(null)
        setShowAddForm(false)
        setTimeout(() => setSuccess(''), 3000)
      } else {
        const data = await response.json()
        setError(data.error || 'Failed to save template')
      }
    } catch (err) {
      setError('Failed to save template: ' + (err as Error).message)
    }
  }

  const deleteTemplate = async (templateId: string, templateName: string) => {
    if (!confirm(`Delete template "${templateName}"? This cannot be undone.`)) return
    
    try {
      const response = await fetch(`/api/soldier-templates/${templateId}`, {
        method: 'DELETE'
      })
      
      if (response.ok) {
        await loadTemplates()
        setSuccess(`Template "${templateName}" deleted`)
        setTimeout(() => setSuccess(''), 3000)
      }
    } catch (err) {
      setError('Failed to delete template')
    }
  }

  const duplicateTemplate = (template: SoldierTemplate) => {
    const newTemplate: SoldierTemplate = {
      ...template,
      id: `template-${Date.now()}`,
      name: `${template.name} (Copy)`
    }
    setEditingTemplate(newTemplate)
    setShowAddForm(false)
  }

  const getRiskIcon = (profile: string) => {
    switch (profile) {
      case 'conservative': return <Shield className="text-blue-400" size={16} />
      case 'moderate': return <TrendingUp className="text-yellow-400" size={16} />
      case 'aggressive': return <Zap className="text-red-400" size={16} />
      default: return <Shield className="text-neutral-400" size={16} />
    }
  }

  const TemplateForm = ({ 
    template, 
    onSave, 
    onCancel 
  }: { 
    template: SoldierTemplate | null, 
    onSave: (t: SoldierTemplate) => void,
    onCancel: () => void 
  }) => {
    const [formData, setFormData] = useState<SoldierTemplate>(
      template || {
        id: `template-${Date.now()}`,
        name: '',
        initialCapitalU: 10,
        goalTarget: 100,
        reinvestPercent: 50,
        leverage: 3,
        marketType: 'futures',
        direction: 'both',
        riskProfile: 'conservative',
        stopLoss: 2,
        takeProfit: 5
      }
    )

    return (
      <div className="card p-6 space-y-4">
        <h3 className="text-lg font-semibold">
          {template?.id.startsWith('template-') && !templates.find(t => t.id === template.id) 
            ? 'Add New Template' 
            : 'Edit Template'}
        </h3>
        
        <div className="grid grid-cols-2 gap-4">
          {/* Template Name */}
          <div className="col-span-2">
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Template Name
            </label>
            <input
              type="text"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              placeholder="e.g., Aggressive Growth Strategy"
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Initial Capital */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Initial Capital ($U)
            </label>
            <input
              type="number"
              value={formData.initialCapitalU}
              onChange={(e) => setFormData({ ...formData, initialCapitalU: Number(e.target.value) })}
              min="1"
              step="1"
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Goal Target */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Goal Target ($U)
            </label>
            <input
              type="number"
              value={formData.goalTarget}
              onChange={(e) => setFormData({ ...formData, goalTarget: Number(e.target.value) })}
              min="1"
              step="10"
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Reinvest Percent */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Reinvest % (0-100)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="range"
                value={formData.reinvestPercent}
                onChange={(e) => setFormData({ ...formData, reinvestPercent: Number(e.target.value) })}
                min="0"
                max="100"
                step="10"
                className="flex-1"
              />
              <span className="text-sm font-mono w-12">{formData.reinvestPercent}%</span>
            </div>
          </div>

          {/* Leverage */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Leverage (1x-50x)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="range"
                value={formData.leverage}
                onChange={(e) => setFormData({ ...formData, leverage: Number(e.target.value) })}
                min="1"
                max="50"
                step="1"
                className="flex-1"
              />
              <span className="text-sm font-mono w-12">{formData.leverage}x</span>
            </div>
          </div>

          {/* Market Type */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Market Type
            </label>
            <select
              value={formData.marketType}
              onChange={(e) => setFormData({ ...formData, marketType: e.target.value as 'futures' | 'spot' })}
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            >
              <option value="futures">Futures</option>
              <option value="spot">Spot</option>
            </select>
          </div>

          {/* Direction */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Trading Direction
            </label>
            <select
              value={formData.direction}
              onChange={(e) => setFormData({ ...formData, direction: e.target.value as 'both' | 'long' | 'short' })}
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            >
              <option value="both">Both (Long & Short)</option>
              <option value="long">Long Only</option>
              <option value="short">Short Only</option>
            </select>
          </div>

          {/* Risk Profile */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Risk Profile
            </label>
            <select
              value={formData.riskProfile}
              onChange={(e) => setFormData({ ...formData, riskProfile: e.target.value })}
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            >
              <option value="conservative">Conservative</option>
              <option value="moderate">Moderate</option>
              <option value="aggressive">Aggressive</option>
            </select>
          </div>

          {/* Stop Loss */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Stop Loss %
            </label>
            <input
              type="number"
              value={formData.stopLoss}
              onChange={(e) => setFormData({ ...formData, stopLoss: Number(e.target.value) })}
              min="0.5"
              max="20"
              step="0.5"
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Take Profit */}
          <div>
            <label className="block text-sm font-medium text-neutral-400 mb-1">
              Take Profit %
            </label>
            <input
              type="number"
              value={formData.takeProfit}
              onChange={(e) => setFormData({ ...formData, takeProfit: Number(e.target.value) })}
              min="1"
              max="50"
              step="1"
              className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Preview */}
        <div className="p-3 bg-neutral-900 rounded-lg">
          <div className="text-xs text-neutral-500 mb-2">Template Preview</div>
          <div className="text-sm space-y-1">
            <div>Capital: ${formData.initialCapitalU} → ${formData.goalTarget}</div>
            <div>Leverage: {formData.leverage}x | Reinvest: {formData.reinvestPercent}%</div>
            <div>SL: {formData.stopLoss}% | TP: {formData.takeProfit}%</div>
          </div>
        </div>

        {/* Buttons */}
        <div className="flex gap-2">
          <button
            onClick={() => onSave(formData)}
            className="btn btn-primary flex-1"
          >
            <Save size={16} />
            Save Template
          </button>
          <button
            onClick={onCancel}
            className="btn flex-1"
          >
            Cancel
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Soldier Templates</h2>
        <button
          onClick={() => setShowAddForm(true)}
          className="btn btn-primary"
        >
          <Plus size={16} />
          Create Template
        </button>
      </div>

      {/* Alerts */}
      {error && (
        <div className="flex items-center gap-2 p-3 bg-red-900/20 border border-red-500/20 rounded-lg text-red-400">
          <AlertCircle size={16} />
          {error}
        </div>
      )}
      
      {success && (
        <div className="flex items-center gap-2 p-3 bg-emerald-900/20 border border-emerald-500/20 rounded-lg text-emerald-400">
          <AlertCircle size={16} />
          {success}
        </div>
      )}

      {/* Add/Edit Form */}
      {(showAddForm || editingTemplate) && (
        <TemplateForm
          template={editingTemplate}
          onSave={saveTemplate}
          onCancel={() => {
            setShowAddForm(false)
            setEditingTemplate(null)
          }}
        />
      )}

      {/* Templates Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {templates.map(template => (
          <div key={template.id} className="card p-4 hover:border-neutral-600 transition-colors">
            <div className="flex items-start justify-between mb-3">
              <div>
                <h3 className="font-semibold">{template.name}</h3>
                <div className="flex items-center gap-2 mt-1">
                  {getRiskIcon(template.riskProfile)}
                  <span className="text-xs text-neutral-500">
                    {template.riskProfile}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2 text-sm mb-4">
              <div className="flex justify-between">
                <span className="text-neutral-500">Capital:</span>
                <span>${template.initialCapitalU} → ${template.goalTarget}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-500">Leverage:</span>
                <span className="font-mono">{template.leverage}x</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-500">Reinvest:</span>
                <span className="font-mono">{template.reinvestPercent}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-500">Market:</span>
                <span>{template.marketType} / {template.direction}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-500">Risk:</span>
                <span>SL: {template.stopLoss}% / TP: {template.takeProfit}%</span>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => setEditingTemplate(template)}
                className="btn btn-sm flex-1"
              >
                Edit
              </button>
              <button
                onClick={() => duplicateTemplate(template)}
                className="btn btn-sm"
              >
                <Copy size={14} />
              </button>
              <button
                onClick={() => deleteTemplate(template.id, template.name)}
                className="btn btn-sm hover:bg-red-900/20 hover:text-red-400"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
        
        {templates.length === 0 && !showAddForm && (
          <div className="col-span-full text-center py-12 text-neutral-500">
            No templates created yet. Click "Create Template" to get started.
          </div>
        )}
      </div>
    </div>
  )
}
