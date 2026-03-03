import React, { useState, useEffect } from 'react'
import { Save, Eye, EyeOff, Plus, Trash2, AlertCircle, Download } from 'lucide-react'

interface Account {
  id: string
  exchange: string
  apiKey: string
  apiSecret: string
  subAccount?: string
  riskProfile: string
  active: boolean
  displayName?: string
}

export function AccountManager() {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({})
  const [editingAccount, setEditingAccount] = useState<Account | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const STORAGE_KEY = 'accountConfig.json'

  const genId = () => {
    const g = (globalThis as any).crypto?.randomUUID?.()
    return g || `acc_${Date.now()}_${Math.floor(Math.random()*1e6)}`
  }

  const loadFromStorage = (): Account[] => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      const arr = Array.isArray(parsed?.accounts) ? parsed.accounts : Array.isArray(parsed) ? parsed : []
      return arr.map((a: any) => ({
        id: a?.id || genId(),
        exchange: a?.exchange ?? '',
        apiKey: a?.apiKey ?? '',
        apiSecret: a?.apiSecret ?? '',
        subAccount: a?.subAccount ?? '',
        riskProfile: a?.riskProfile ?? 'default',
        active: typeof a?.active === 'boolean' ? a.active : true,
        displayName: a?.displayName ?? a?.name ?? a?.id ?? ''
      }))
    } catch {
      return []
    }
  }

  const saveToStorage = (next: Account[]) => {
    const payload = { accounts: next }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload, null, 2))
  }

  const downloadConfig = (current: Account[]) => {
    try {
      const blob = new Blob([JSON.stringify({ accounts: current }, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'accountConfig.json'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('Download failed', e)
    }
  }
  
  // Load accounts on mount - try server config first, then localStorage
  useEffect(() => {
    const loadAccounts = async () => {
      // First try to load from server config
      try {
        const res = await fetch('/api/accounts/config')
        if (res.ok) {
          const data = await res.json()
          const serverAccounts = (data.accounts || []).map((a: any) => ({
            id: a?.id || genId(),
            exchange: a?.exchange ?? '',
            apiKey: a?.apiKey ?? '',
            apiSecret: a?.apiSecret ?? '',
            subAccount: a?.subAccount ?? '',
            riskProfile: a?.riskProfile ?? 'default',
            active: typeof a?.active === 'boolean' ? a.active : true,
            displayName: a?.displayName ?? a?.name ?? a?.id ?? ''
          }))
          
          if (serverAccounts.length > 0) {
            console.log(`[AccountManager] Loaded ${serverAccounts.length} accounts from server config`)
            setAccounts(serverAccounts)
            // Sync to localStorage for consistency
            saveToStorage(serverAccounts)
            return
          }
        }
      } catch (err) {
        console.warn('[AccountManager] Failed to fetch server config, falling back to localStorage:', err)
      }
      
      // Fall back to localStorage
      const localAccounts = loadFromStorage()
      console.log(`[AccountManager] Loaded ${localAccounts.length} accounts from localStorage`)
      setAccounts(localAccounts)
    }
    
    loadAccounts()
  }, [])

  const saveAccount = async (account: Account) => {
    setError('')
    setSuccess('')
    
    // Validate
    if (!account.exchange || !account.apiKey || !account.apiSecret) {
      setError('Exchange, API Key, and API Secret are required')
      return
    }
    
    try {
      const withId: Account = { ...account, id: account.id || genId(), displayName: account.displayName || account.id }
      const idx = accounts.findIndex(a => a.id === withId.id)
      const next = idx === -1
        ? [...accounts, withId]
        : accounts.map(a => (a.id === withId.id ? withId : a))
      setAccounts(next)
      saveToStorage(next)
      setEditingAccount(null)
      setShowAddForm(false)
      setSuccess('Account saved locally. Use "Download Config" to save accountConfig.json')
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      console.error('Account save error:', err)
      setError('Failed to save account locally')
    }
  }

  const deleteAccount = async (accountId: string) => {
    if (!confirm(`Delete account ${accountId}? This cannot be undone.`)) return
    try {
      const next = accounts.filter(a => a.id !== accountId)
      setAccounts(next)
      saveToStorage(next)
      setSuccess(`Account ${accountId} deleted locally`)
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      setError('Failed to delete account locally')
    }
  }

  const toggleSecret = (accountId: string) => {
    setShowSecrets(prev => ({
      ...prev,
      [accountId]: !prev[accountId]
    }))
  }

  const AccountForm = ({ account, onSave, onCancel }: { 
    account: Account | null, 
    onSave: (a: Account) => void,
    onCancel: () => void 
  }) => {
    const [formData, setFormData] = useState<Account>(
      account || {
        id: '',
        exchange: 'binance',
        apiKey: '',
        apiSecret: '',
        subAccount: '',
        riskProfile: 'default',
        active: true,
        displayName: 'New Account'
      }
    )

    return (
      <div className="card p-4 space-y-4">
        <h3 className="text-lg font-semibold">
          {account ? 'Edit Account' : 'Add New Account'}
        </h3>
        
        {/* Account Name (user-friendly) */}
        <div>
          <label className="block text-sm font-medium text-neutral-400 mb-1">
            Account Name
          </label>
          <input
            aria-label="Account Name"
            type="text"
            value={formData.displayName || ''}
            onChange={(e) => setFormData({ ...formData, displayName: e.target.value })}
            placeholder="e.g., MS SPO & FUT"
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
          />
          <div className="text-xs text-neutral-500 mt-1">ID will be generated automatically</div>
        </div>

        {/* Exchange */}
        <div>
          <label className="block text-sm font-medium text-neutral-400 mb-1">
            Exchange
          </label>
          <select
            value={formData.exchange}
            onChange={(e) => setFormData({ ...formData, exchange: e.target.value })}
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
          >
            <option value="binance">Binance</option>
            <option value="bybit">Bybit</option>
            <option value="kucoin">KuCoin</option>
            <option value="okx">OKX</option>
          </select>
        </div>

        {/* API Key */}
        <div>
          <label className="block text-sm font-medium text-neutral-400 mb-1">
            API Key
          </label>
          <input
            type="text"
            value={formData.apiKey}
            onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
            placeholder="Enter your API key"
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none font-mono text-sm"
          />
        </div>

        {/* API Secret */}
        <div>
          <label className="block text-sm font-medium text-neutral-400 mb-1">
            API Secret
          </label>
          <input
            type="password"
            value={formData.apiSecret}
            onChange={(e) => setFormData({ ...formData, apiSecret: e.target.value })}
            placeholder="Enter your API secret"
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none font-mono text-sm"
          />
        </div>

        {/* Sub-Account (Optional) */}
        <div>
          <label className="block text-sm font-medium text-neutral-400 mb-1">
            Sub-Account (Optional)
          </label>
          <input
            type="text"
            value={formData.subAccount}
            onChange={(e) => setFormData({ ...formData, subAccount: e.target.value })}
            placeholder="Optional sub-account name"
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-700 rounded-lg focus:border-emerald-500 focus:outline-none"
          />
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
            <option value="default">Default Conservative</option>
            <option value="moderate">Moderate</option>
            <option value="aggressive">Aggressive</option>
            <option value="custom">Custom</option>
          </select>
        </div>

        {/* Buttons */}
        <div className="flex gap-2">
          <button
            onClick={() => onSave(formData)}
            className="btn btn-primary flex-1"
          >
            <Save size={16} />
            Save Account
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

  // Edit display name button with inline modal
  const EditNameButton = ({ account }: { account: Account }) => {
    const [open, setOpen] = useState(false)
    const [name, setName] = useState(account.displayName || account.id)
    const [saving, setSaving] = useState(false)
    const [err, setErr] = useState('')

    const saveName = async () => {
      setErr('')
      if (!name || name.trim().length === 0) {
        setErr('Please enter a valid name')
        return
      }
      setSaving(true)
      try {
        const next = accounts.map(a => a.id === account.id ? { ...a, displayName: name.trim() } : a)
        setAccounts(next)
        saveToStorage(next)
        setOpen(false)
      } catch (e) {
        setErr('Failed to save name')
      } finally {
        setSaving(false)
      }
    }

    return (
      <>
        <button onClick={() => setOpen(true)} className="btn btn-sm">Edit Name</button>
        {open && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
            <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-4 w-full max-w-sm">
              <h4 className="text-sm font-semibold mb-2">Edit Account Name</h4>
              <input
                aria-label="Edit Account Name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-700 rounded focus:outline-none focus:border-emerald-500"
              />
              {err && <div className="text-xs text-red-400 mt-2">{err}</div>}
              <div className="flex justify-end gap-2 mt-3">
                <button onClick={() => setOpen(false)} className="btn btn-sm">Cancel</button>
                <button onClick={saveName} disabled={saving} className={`btn btn-sm ${saving ? 'opacity-50 cursor-not-allowed' : ''}`}>
                  Save
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Account Management</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAddForm(true)}
            className="btn btn-primary"
          >
            <Plus size={16} />
            Add Account
          </button>
          <button
            onClick={() => downloadConfig(accounts)}
            className="btn"
            title="Download accountConfig.json"
          >
            <Download size={16} />
            Download Config
          </button>
        </div>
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
      {(showAddForm || editingAccount) && (
        <AccountForm
          account={editingAccount}
          onSave={saveAccount}
          onCancel={() => {
            setShowAddForm(false)
            setEditingAccount(null)
          }}
        />
      )}

      {/* Accounts List */}
      <div className="space-y-4">
        {accounts.map(account => (
          <div key={account.id} className="card p-4">
            <div className="flex items-start justify-between">
              <div className="space-y-2 flex-1">
                <div className="flex items-center gap-3">
                  <h3 className="text-lg font-semibold">{account.displayName || account.id}</h3>
                  <span className="text-[11px] text-neutral-500">({account.id})</span>
                  <span className={`px-2 py-1 text-xs rounded-full ${
                    account.active 
                      ? 'bg-emerald-500/20 text-emerald-400' 
                      : 'bg-neutral-500/20 text-neutral-400'
                  }`}>
                    {account.active ? 'Active' : 'Inactive'}
                  </span>
                </div>
                
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="text-neutral-500">Exchange:</span>{' '}
                    <span className="font-medium">{account.exchange || '—'}</span>
                  </div>
                  <div>
                    <span className="text-neutral-500">Risk Profile:</span>{' '}
                    <span className="font-medium">{account.riskProfile || '—'}</span>
                  </div>
                  {account.subAccount && (
                    <div>
                      <span className="text-neutral-500">Sub-Account:</span>{' '}
                      <span className="font-medium">{account.subAccount}</span>
                    </div>
                  )}
                </div>

                <div className="space-y-1 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="text-neutral-500">API Key:</span>
                    <code className="bg-neutral-900 px-2 py-1 rounded">
                      {(account.apiKey ?? '').substring(0, 8)}...{(account.apiKey ?? '').substring(Math.max(0, (account.apiKey ?? '').length - 4))}
                    </code>
                  </div>
                  
                  <div className="flex items-center gap-2">
                    <span className="text-neutral-500">API Secret:</span>
                    <code className="bg-neutral-900 px-2 py-1 rounded">
                      {showSecrets[account.id] 
                        ? (account.apiSecret ?? '')
                        : '••••••••••••••••'}
                    </code>
                    <button
                      onClick={() => toggleSecret(account.id)}
                      className="p-1 hover:bg-neutral-800 rounded"
                    >
                      {showSecrets[account.id] ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex gap-2 ml-4">
                <EditNameButton account={account} />
                <button
                  onClick={() => setEditingAccount(account)}
                  className="btn btn-sm"
                >
                  Edit
                </button>
                <button
                  onClick={() => deleteAccount(account.id)}
                  className="btn btn-sm hover:bg-red-900/20 hover:text-red-400"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          </div>
        ))}
        
        {accounts.length === 0 && !showAddForm && (
          <div className="text-center py-12 text-neutral-500">
            No accounts configured. Click "Add Account" to get started.
          </div>
        )}
      </div>
    </div>
  )
}
