/**
 * SoldierDetailsPage.tsx
 * Unified soldier details page that works for both Confluence and MACO strategies
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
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
  Filter,
  Repeat,
  XOctagon,
  Trash2,
  TestTube2,
  Clock,
  Zap,
  Lock,
  TrendingDown,
  BarChart3,
  X,
  Play,
  Pause,
  StopCircle
} from 'lucide-react';
import { ConfluenceStrategyConfig } from '../components/strategy-config/ConfluenceStrategyConfig';
import { MACOStrategyConfig } from '../components/strategy-config/MACOStrategyConfig';
import { PulseHunterSignalLog } from '../components/PulseHunterSignalLog';

type StrategyType = 'ma' | 'confluence' | 'trend-hunter' | 'pulsehunter';

interface BaseSoldier {
  id: string;
  name: string | null;
  symbol: string;
  accountId: string;
  mode: 'live' | 'paper';
  status: 'active' | 'paused' | 'stopped' | 'exit_only' | 'ready';
  strategyType: StrategyType;
  direction: 'long' | 'short' | 'both';
  capital: number;
  leverage: number;
  timeframe: string;
  marketType: string;
  position: 'flat' | 'long' | 'short';
  entryPrice: number | null;
  entryTime: number | null;
  equity: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  createdAt?: number | string;
  startedAt?: number;
  initialCapital?: number;
  champion?: any;
  confluenceState?: any;
  backtestReference?: {
    backtestDays?: number;
    backtestNetRoi?: number;
    backtestWinRate?: number;
    testedSymbol?: string;
    optimizedAt?: string;
  };
}

interface TradeRecord {
  id: number;
  source: 'live' | 'paper';
  symbol: string;
  entryTime: number;
  exitTime: number;
  direction: 'long' | 'short';
  entryPrice: number;
  exitPrice: number;
  fees: number;
  netPnl: number;
  netPnlPercent: number;
  reinvestPercent: number;
  exitReason: string;
}

interface SignalRecord {
  timestamp: number;
  status: 'live' | 'backfilled';
  strategy: string;
  close: number;
  position: 'flat' | 'long' | 'short';
  signal: string;
  data?: any;
}

interface PerformanceData {
  currentEquity: number;
  startingCapital: number;
  livePnl: number;
  livePnlPercent: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgWinPercent: number;
  avgLossPercent: number;
  roi: number;
  equityCurve: { timestamp: number; equity: number }[];
}

interface ConfluenceBacktestHistoryEntry {
  id: number;
  soldierId: string;
  trigger: string;
  status: string;
  startedAt: number;
  completedAt: number | null;
  attempts: number;
  oldSettings: any | null;
  newSettings: any | null;
  metrics: any | null;
  error: string | null;
}

interface ConfluenceConfig {
  smoothingLength: number;
  ltfTimeframe: string;
  mtfTimeframe: string;
  htfTimeframe: string;
  checkInterval: string;
  atrPeriod: number;
  slMultiplier: number;
  tpMultiplier: number;
  useMacdFilter: boolean;
  requireAllTfAgree: boolean;
  maxTradeDuration: number;
  slType: string;
  tpType: string;
}

interface MACOConfig {
  fastMA: number;
  slowMA: number;
  maType: string;
  timeframe: string;
  slType: string;
  slPercent: number;
  tpType: string;
  tpPercent: number;
  useAdxFilter: boolean;
  adxThreshold: number;
  adxPeriod: number;
  exitMode: string;
}

const STRATEGY_LABELS: Record<StrategyType, string> = {
  'ma': 'MACO (Moving Average Crossover)',
  'confluence': 'Confluence HA Strategy',
  'trend-hunter': 'Trend Hunter (DBB-HA)',
  'pulsehunter': 'PulseHunter (Multi-TF Decision Engine)'
};

const STRATEGY_COLORS: Record<StrategyType, string> = {
  'ma': 'emerald',
  'confluence': 'cyan',
  'trend-hunter': 'amber',
  'pulsehunter': 'purple'
};

const STRATEGY_ICONS: Record<StrategyType, string> = {
  'ma': '📈',
  'confluence': '🌊',
  'trend-hunter': '🎯',
  'pulsehunter': '⚡'
};

const POSITION_EMOJIS: Record<string, string> = {
  long: '📈',
  short: '📉',
  'scalp-long': '⚡',
};

function SoldierDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Data states
  const [soldier, setSoldier] = useState<BaseSoldier | null>(null);
  const initialLoadDone = useRef(false);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [performance, setPerformance] = useState<PerformanceData | null>(null);

  // Config states
  const [confluenceConfig, setConfluenceConfig] = useState<ConfluenceConfig>({
    smoothingLength: 5,
    ltfTimeframe: '5m',
    mtfTimeframe: '1h',
    htfTimeframe: '4h',
    checkInterval: '15m',
    atrPeriod: 14,
    slMultiplier: 1.5,
    tpMultiplier: 3.0,
    useMacdFilter: false,
    requireAllTfAgree: true,
    maxTradeDuration: 72,
    slType: 'atr1x',
    tpType: 'none'
  });

  const [macoConfig, setMacoConfig] = useState<MACOConfig>({
    fastMA: 7,
    slowMA: 21,
    maType: 'EMA',
    timeframe: '1h',
    slType: 'fixed',
    slPercent: 2,
    tpType: 'rr_ratio',
    tpPercent: 4,
    useAdxFilter: false,
    adxThreshold: 25,
    adxPeriod: 14,
    exitMode: 'hybrid'
  });

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Reassign tab state
  const [reassignSymbol, setReassignSymbol] = useState('');
  const [reassigning, setReassigning] = useState(false);
  const [showReassignConfirm, setShowReassignConfirm] = useState(false);
  const [symbols, setSymbols] = useState<string[]>([]);
  const [loadingSymbols, setLoadingSymbols] = useState(false);

  const [now, setNow] = useState(Date.now());

  // Strategy switching state
  const [showStrategySwitchModal, setShowStrategySwitchModal] = useState(false);
  const [targetStrategy, setTargetStrategy] = useState<StrategyType>('ma');
  const [switching, setSwitching] = useState(false);

  // Signal log filter
  const [signalFilter, setSignalFilter] = useState<'all' | 'actions' | 'entries' | 'exits'>('all');

  // Enhanced dashboard state
  const [showPanicConfirm, setShowPanicConfirm] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [panicExiting, setPanicExiting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [retesting, setRetesting] = useState(false);
  const [retestMode, setRetestMode] = useState<'quick' | 'full' | 'none'>('none');
  const [reassignMode, setReassignMode] = useState<'close_first' | 'wait_exit' | 'force'>('close_first');
  const [liveSignalData, setLiveSignalData] = useState<any>(null);
  const [lastOptimization, setLastOptimization] = useState<string | null>(null);
  const [settingsChanged, setSettingsChanged] = useState(false);
  const [profitLocked, setProfitLocked] = useState(0);

  const [reassignPolling, setReassignPolling] = useState(false);

  const [autoOptimizeEnabled, setAutoOptimizeEnabled] = useState(false);
  const [autoOptimizeBacktestDays, setAutoOptimizeBacktestDays] = useState(2);
  const [optimizationFrequency, setOptimizationFrequency] = useState<'never' | 'after_trade' | 'every_8h' | 'whichever_first'>('never');

  const [backtestHistory, setBacktestHistory] = useState<ConfluenceBacktestHistoryEntry[]>([]);
  const [loadingBacktests, setLoadingBacktests] = useState(false);
  const [backtestsError, setBacktestsError] = useState<string | null>(null);
  const [triggeringBacktest, setTriggeringBacktest] = useState(false);

  // Strategy History (permanent audit trail)
  const [strategyHistory, setStrategyHistory] = useState<any[]>([]);
  const [loadingStrategyHistory, setLoadingStrategyHistory] = useState(false);
  const [strategyHistoryError, setStrategyHistoryError] = useState<string | null>(null);
  const [selectedHistoryEntry, setSelectedHistoryEntry] = useState<any | null>(null);
  const [showComparisonModal, setShowComparisonModal] = useState(false);

  // Toast notifications
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' | 'warning' | 'error' } | null>(null);
  const showToast = useCallback((message: string, type: 'success' | 'info' | 'warning' | 'error' = 'info') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 5000);
  }, []);

  // Determine strategy-aware API endpoint
  const getApiBase = useCallback(() => {
    if (!soldier) return `/api/soldiers/${id}`;
    switch (soldier.strategyType) {
      case 'confluence':
        return `/api/soldiers/confluence/${id}`;
      case 'trend-hunter':
        return `/api/soldiers/trend-hunter/${id}`;
      default:
        return `/api/soldiers/${id}`;
    }
  }, [id, soldier]);

  // Fetch soldier details
  const fetchSoldierDetails = useCallback(async () => {
    if (!id) return;

    try {
      if (!initialLoadDone.current) setLoading(true);
      
      // Try unified endpoint first, fallback to specific endpoints
      let res = await fetch(`/api/soldiers/${id}/unified`);
      
      if (!res.ok) {
        // Try Confluence endpoint
        res = await fetch(`/api/soldiers/confluence/${id}`);
        if (!res.ok) {
          // Try MACO endpoint
          res = await fetch(`/api/soldiers/${id}/details`);
        }
      }

      if (!res.ok) {
        throw new Error('Failed to fetch soldier details');
      }

      const data = await res.json();
      setSoldier(data.soldier);
      setPerformance(data.performance || null);

      if (data.soldier && data.soldier.strategyType === 'confluence') {
        setAutoOptimizeEnabled(Boolean((data.soldier as any).autoOptimize));
        setAutoOptimizeBacktestDays(Number((data.soldier as any).autoOptimizeBacktestDays ?? 2));
        setOptimizationFrequency(((data.soldier as any).optimizationFrequency || 'never') as any);
      }

      // Initialize config based on strategy type
      if (data.soldier) {
        const s = data.soldier;
        if (s.strategyType === 'confluence' && s.confluenceState) {
          setConfluenceConfig({
            smoothingLength: s.confluenceState.smoothingLength || 5,
            ltfTimeframe: s.confluenceState.ltfTimeframe || '5m',
            mtfTimeframe: s.confluenceState.mtfTimeframe || '1h',
            htfTimeframe: s.confluenceState.htfTimeframe || '4h',
            checkInterval: s.confluenceState.checkInterval || '15m',
            atrPeriod: s.confluenceState.atrPeriod || 14,
            slMultiplier: s.confluenceState.slMultiplier || 1.5,
            tpMultiplier: s.confluenceState.tpMultiplier || 3.0,
            useMacdFilter: s.confluenceState.useMacdFilter || false,
            requireAllTfAgree: s.confluenceState.requireAllTfAgree ?? true,
            maxTradeDuration: s.confluenceState.maxTradeDuration || 72,
            slType: s.confluenceState.slType || 'atr1x',
            tpType: s.confluenceState.tpType || 'none'
          });
        } else if (s.strategyType === 'ma' && s.champion) {
          setMacoConfig({
            fastMA: s.champion.fast || 7,
            slowMA: s.champion.slow || 21,
            maType: s.champion.maType || 'EMA',
            timeframe: s.champion.timeframe || '1h',
            slType: s.champion.slType || 'fixed',
            slPercent: s.champion.slPercent || 2,
            tpType: s.champion.tpType || 'rr_ratio',
            tpPercent: s.champion.tpPercent || 4,
            useAdxFilter: s.champion.adxFilter === 'on',
            adxThreshold: s.champion.adxThreshold || 25,
            adxPeriod: s.champion.adxPeriod || 14,
            exitMode: s.champion.exitMode || 'hybrid'
          });
        }
      }

      setError(null);
      initialLoadDone.current = true;
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  // Fetch trades
  const fetchTrades = useCallback(async () => {
    if (!id || !soldier) return;
    try {
      const base = getApiBase();
      const res = await fetch(`${base}/trades`);
      if (res.ok) {
        const data = await res.json();
        setTrades(data.trades || []);
      }
    } catch (err) {
      console.error('Failed to fetch trades:', err);
    }
  }, [id, soldier, getApiBase]);

  // Fetch signals
  const fetchSignals = useCallback(async () => {
    if (!id || !soldier) return;
    try {
      const base = getApiBase();
      
      // PulseHunter uses DecisionPackets API
      if (soldier.strategyType === 'pulsehunter') {
        const res = await fetch(`http://localhost:9000/api/soldiers/${id}/ph-packets?limit=100`);
        if (res.ok) {
          const data = await res.json();
          setSignals(data.packets || []);
        }
      } else {
        const res = await fetch(`${base}/signals`);
        if (res.ok) {
          const data = await res.json();
          setSignals(data.signals || []);
        }
      }
    } catch (err) {
      console.error('Failed to fetch signals:', err);
    }
  }, [id, soldier, getApiBase]);

  // Fetch symbols for reassign
  const fetchSymbols = useCallback(async () => {
    if (!soldier) return;
    setLoadingSymbols(true);
    try {
      let endpoint = '/api/symbols/futures';
      if (soldier.marketType === 'Futures COIN-M') {
        endpoint = '/api/symbols/futures?type=coin';
      } else if (soldier.marketType === 'Spot USDT') {
        endpoint = '/api/symbols/spot?quote=USDT';
      } else if (soldier.marketType === 'Spot USDC') {
        endpoint = '/api/symbols/spot?quote=USDC';
      }

      const res = await fetch(endpoint);
      if (res.ok) {
        const data = await res.json();
        setSymbols(data.symbols || []);
      }
    } catch (err) {
      console.error('Failed to fetch symbols:', err);
    } finally {
      setLoadingSymbols(false);
    }
  }, [soldier]);

  const fetchBacktests = useCallback(async () => {
    if (!id || !soldier || soldier.strategyType !== 'confluence') return;
    setLoadingBacktests(true);
    setBacktestsError(null);
    try {
      const res = await fetch(`/api/soldiers/confluence/${id}/backtests?limit=50`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to fetch backtest history');
      }
      const data = await res.json();
      setBacktestHistory(data.history || []);
    } catch (err: any) {
      setBacktestsError(err.message);
    } finally {
      setLoadingBacktests(false);
    }
  }, [id, soldier]);

  const triggerManualBacktest = async () => {
    if (!id || !soldier || soldier.strategyType !== 'confluence') return;
    setTriggeringBacktest(true);
    showToast('🔄 Starting manual re-optimization...', 'info');
    try {
      const res = await fetch(`/api/soldiers/confluence/${id}/backtest`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to trigger backtest');
      }
      await fetchSoldierDetails();
      await fetchBacktests();
      const prevCount = strategyHistory.length;
      await fetchStrategyHistory();
      showToast('✅ Re-optimization triggered successfully', 'success');
    } catch (err: any) {
      setBacktestsError(err.message);
      showToast(`❌ Backtest failed: ${err.message}`, 'error');
    } finally {
      setTriggeringBacktest(false);
    }
  };

  const fetchStrategyHistory = useCallback(async () => {
    if (!id || !soldier || soldier.strategyType !== 'confluence') return;
    setLoadingStrategyHistory(true);
    setStrategyHistoryError(null);
    try {
      const res = await fetch(`/api/soldiers/${id}/strategy-history?limit=100`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to fetch strategy history');
      }
      const data = await res.json();
      setStrategyHistory(data.history || []);
    } catch (err: any) {
      setStrategyHistoryError(err.message);
    } finally {
      setLoadingStrategyHistory(false);
    }
  }, [id, soldier]);

  useEffect(() => {
    fetchSoldierDetails();
  }, [fetchSoldierDetails]);

  // Auto-poll soldier details every 2s so Quick Settings panel reflects deployments instantly
  useEffect(() => {
    const interval = setInterval(() => {
      if (id) fetchSoldierDetails();
    }, 2000);
    return () => clearInterval(interval);
  }, [id, fetchSoldierDetails]);

  // Debug logging for strategyType verification
  useEffect(() => {
    if (soldier) {
      console.log('[SoldierDetailsPage] Soldier data received:', soldier);
      console.log('[SoldierDetailsPage] Strategy type detected:', soldier.strategyType);
      console.log('[SoldierDetailsPage] Confluence state:', soldier.confluenceState);
    }
  }, [soldier]);

  useEffect(() => {
    if (activeTab === 'tradelog') fetchTrades();
    if (activeTab === 'signallog') fetchSignals();
    if (activeTab === 'reassign') fetchSymbols();
    if (activeTab === 'backtests') {
      fetchBacktests();
      fetchStrategyHistory();
    }
  }, [activeTab, fetchTrades, fetchSignals, fetchSymbols, fetchBacktests, fetchStrategyHistory]);

  useEffect(() => {
    if (!soldier) return;
    const hasPending = Boolean((soldier as any).pendingReassign) || Boolean((soldier as any).confluenceState?.reassignStatusText);
    if (!hasPending) {
      if (reassignPolling) setReassignPolling(false);
      return;
    }
    if (!reassignPolling) setReassignPolling(true);

    const interval = setInterval(() => {
      fetchSoldierDetails();
    }, 4000);

    return () => {
      clearInterval(interval);
      setReassignPolling(false);
    };
  }, [soldier, fetchSoldierDetails, reassignPolling]);

  // Save configuration
  const saveConfig = async () => {
    if (!id || !soldier) return;
    setSaving(true);
    setSaveError(null);

    try {
      const base = getApiBase();
      const configData = soldier.strategyType === 'confluence'
        ? {
            ...confluenceConfig,
            autoOptimize: autoOptimizeEnabled,
            autoOptimizeBacktestDays,
            optimizationFrequency
          }
        : macoConfig;

      const res = await fetch(`${base}/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(configData)
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to save configuration');
      }

      await fetchSoldierDetails();
    } catch (err: any) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  };

  // Strategy switching
  const switchStrategy = async () => {
    if (!id || !soldier) return;
    
    if (soldier.position !== 'flat') {
      setSaveError('Cannot switch strategy while position is open. Close position first.');
      return;
    }

    setSwitching(true);
    setSaveError(null);

    try {
      const res = await fetch(`/api/soldiers/${id}/change-strategy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetStrategy })
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to switch strategy');
      }

      setShowStrategySwitchModal(false);
      await fetchSoldierDetails();
    } catch (err: any) {
      setSaveError(err.message);
    } finally {
      setSwitching(false);
    }
  };

  // Reassign soldier
  const reassignSoldier = async () => {
    if (!id || !reassignSymbol) return;
    setReassigning(true);

    try {
      const base = getApiBase();
      const res = await fetch(`${base}/reassign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newSymbol: reassignSymbol,
          reassignMode: reassignMode === 'wait_exit' ? 'wait_exit' : 'force_close',
          retestMode
        })
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to reassign soldier');
      }

      setShowReassignConfirm(false);
      setReassignSymbol('');
      await fetchSoldierDetails();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setReassigning(false);
    }
  };

  // Panic exit - immediately close all positions
  const panicExit = async () => {
    if (!id || !soldier) return;
    setPanicExiting(true);

    try {
      const res = await fetch(`/api/soldiers/${id}/panic-exit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to execute panic exit');
      }

      setShowPanicConfirm(false);
      await fetchSoldierDetails();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setPanicExiting(false);
    }
  };

  // Delete soldier
  const deleteSoldier = async () => {
    if (!id) return;
    setDeleting(true);

    try {
      const base = getApiBase();
      const res = await fetch(base, {
        method: 'DELETE'
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to delete soldier');
      }

      setShowDeleteConfirm(false);
      navigate('/');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setDeleting(false);
    }
  };

  // Retest strategy with current settings
  const retestStrategy = async (mode: 'quick' | 'full') => {
    if (!id || !soldier) return;
    setRetesting(true);
    setRetestMode(mode);

    try {
      const res = await fetch(`/api/soldiers/${id}/retest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          mode, 
          symbol: soldier.symbol,
          backtestDays: mode === 'quick' ? 7 : 30
        })
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to start retest');
      }

      const data = await res.json();
      setLastOptimization(new Date().toISOString());
      setSettingsChanged(false);
      await fetchSoldierDetails();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setRetesting(false);
      setRetestMode('none');
    }
  };

  // Pause/Resume soldier
  const toggleSoldierStatus = async () => {
    if (!id || !soldier) return;

    try {
      const action = soldier.status === 'active' ? 'pause' : 'resume';
      const res = await fetch(`/api/soldiers/${id}/${action}`, {
        method: 'POST'
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || `Failed to ${action} soldier`);
      }

      await fetchSoldierDetails();
    } catch (err: any) {
      setError(err.message);
    }
  };

  // Export trades to CSV
  const exportTradesCSV = () => {
    if (trades.length === 0) return;

    const headers = ['ID', 'Source', 'Symbol', 'Entry Time', 'Exit Time', 'Direction', 'Entry Price', 'Exit Price', 'Fees', 'Net P&L', 'Net P&L %', 'Reinvest %', 'Exit Reason'];
    const rows = trades.map(t => [
      t.id,
      t.source,
      t.symbol,
      t.entryTime ? new Date(t.entryTime).toISOString() : '',
      t.exitTime ? new Date(t.exitTime).toISOString() : '',
      t.direction || '',
      (t.entryPrice ?? 0).toFixed(6),
      (t.exitPrice ?? 0).toFixed(6),
      (t.fees ?? 0).toFixed(4),
      (t.netPnl ?? 0).toFixed(2),
      (t.netPnlPercent ?? 0).toFixed(2),
      (t.reinvestPercent ?? 0).toFixed(2),
      t.exitReason || ''
    ]);

    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${soldier?.strategyType}-trades-${soldier?.symbol}-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Filter signals
  const filteredSignals = signals.filter(s => {
    if (signalFilter === 'all') return true;
    if (signalFilter === 'actions') return s.signal !== 'none';
    if (signalFilter === 'entries') return s.signal.includes('entry');
    if (signalFilter === 'exits') return s.signal.includes('exit');
    return true;
  });

  const tabs = [
    { id: 'overview', label: 'Overview', icon: Activity },
    { id: 'configure', label: 'Configure', icon: Settings },
    { id: 'performance', label: 'Performance', icon: TrendingUp },
    { id: 'tradelog', label: 'Trade Log', icon: FileText },
    { id: 'signallog', label: 'Signal Log', icon: History },
    { id: 'reassign', label: 'Reassign', icon: RefreshCw },
    ...(soldier?.strategyType === 'confluence' ? [{ id: 'backtests', label: 'Backtests', icon: BarChart3 }] : [])
  ];

  const formatTime = (ts: number | null) => {
    if (!ts) return '-';
    return new Date(ts).toLocaleString();
  };

  const formatPrice = (price: number | null) => {
    if (price === null) return '-';
    return price.toFixed(soldier?.symbol?.includes('BTC') ? 2 : 4);
  };

  const strategyColor = soldier ? STRATEGY_COLORS[soldier.strategyType] || 'emerald' : 'emerald';

  if (loading) {
    return (
      <div className="min-h-screen bg-neutral-950 flex items-center justify-center">
        <div className="text-neutral-400">Loading soldier details...</div>
      </div>
    );
  }

  if (error || !soldier) {
    return (
      <div className="min-h-screen bg-neutral-950 p-8">
        <div className="max-w-7xl mx-auto">
          <button
            onClick={() => navigate(-1)}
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
    );
  }

  const pnl = (soldier.equity || soldier.capital) - (soldier.initialCapital || soldier.capital);
  const pnlPercent = soldier.initialCapital ? ((pnl / soldier.initialCapital) * 100) : 0;

  const confluenceAuto = soldier.strategyType === 'confluence' ? soldier.confluenceState?.autoBacktest : null;
  const nextBacktestAt = confluenceAuto?.nextScheduledAt ? Number(confluenceAuto.nextScheduledAt) : null;
  const msUntilNext = nextBacktestAt ? Math.max(0, nextBacktestAt - now) : null;
  const formatCountdown = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="min-h-screen bg-neutral-950">
      {/* Toast Notification */}
      {toast && (
        <div className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-lg shadow-lg transition-all animate-pulse ${
          toast.type === 'success' ? 'bg-emerald-500/90 text-white' :
          toast.type === 'error' ? 'bg-red-500/90 text-white' :
          toast.type === 'warning' ? 'bg-yellow-500/90 text-black' :
          'bg-blue-500/90 text-white'
        }`}>
          {toast.message}
        </div>
      )}

      {/* Header */}
      <header className="border-b border-neutral-800 bg-neutral-900/50 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <button
                onClick={() => navigate(-1)}
                className="flex items-center gap-2 text-neutral-400 hover:text-neutral-200"
              >
                <ArrowLeft size={16} />
                Back
              </button>
              <div className="flex items-center gap-3">
                <Shield className={
                  soldier.status === 'active' ? `text-${strategyColor}-400` :
                  soldier.status === 'paused' ? 'text-yellow-400' :
                  soldier.status === 'exit_only' ? 'text-orange-400' :
                  'text-neutral-400'
                } size={20} />
                <div>
                  <h1 className="text-xl font-semibold flex items-center gap-2">
                    <span>{STRATEGY_ICONS[soldier.strategyType]}</span>
                    {soldier.name || `${soldier.strategyType.toUpperCase()} ${soldier.symbol}`}
                  </h1>
                  <div className="flex items-center gap-4 text-sm text-neutral-400">
                    <span>{soldier.symbol}</span>
                    <span className={`px-2 py-0.5 rounded text-xs bg-${strategyColor}-500/20 text-${strategyColor}-400`}>
                      {STRATEGY_LABELS[soldier.strategyType]}
                    </span>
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
            <div className="flex items-center gap-4">
              <div className="text-right">
                <div className="text-xs text-neutral-500">Capital</div>
                <div className="text-lg font-semibold">${soldier.capital?.toFixed(2)}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-neutral-500">Equity</div>
                <div className="text-lg font-semibold">${soldier.equity?.toFixed(2)}</div>
              </div>
              <div className="text-right">
                <div className="text-xs text-neutral-500">P&L</div>
                <div className={`text-lg font-semibold ${pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {pnl >= 0 ? '+' : ''}{pnlPercent.toFixed(2)}%
                </div>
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

              {/* Control Buttons */}
              <div className="flex items-center gap-2 ml-4 pl-4 border-l border-neutral-700">
                {/* Pause/Resume */}
                <button
                  onClick={toggleSoldierStatus}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg transition-colors ${
                    soldier.status === 'active' 
                      ? 'bg-yellow-500/20 hover:bg-yellow-500/30 text-yellow-400' 
                      : 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400'
                  }`}
                  title={soldier.status === 'active' ? 'Pause Soldier' : 'Resume Soldier'}
                >
                  {soldier.status === 'active' ? <Pause size={14} /> : <Play size={14} />}
                  {soldier.status === 'active' ? 'Pause' : 'Resume'}
                </button>

                {/* Retest */}
                <button
                  onClick={() => retestStrategy('quick')}
                  disabled={retesting}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 rounded-lg transition-colors disabled:opacity-50"
                  title="Run Quick Retest (7 days)"
                >
                  <TestTube2 size={14} />
                  {retesting ? 'Testing...' : 'Retest'}
                </button>

                {/* Panic Exit */}
                {soldier.position !== 'flat' && (
                  <button
                    onClick={() => setShowPanicConfirm(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-red-500/20 hover:bg-red-500/30 text-red-400 rounded-lg transition-colors"
                    title="Immediately close all positions"
                  >
                    <XOctagon size={14} />
                    Panic Exit
                  </button>
                )}

                {/* Delete */}
                <button
                  onClick={() => setShowDeleteConfirm(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-neutral-700 hover:bg-neutral-600 text-neutral-300 rounded-lg transition-colors"
                  title="Delete Soldier"
                >
                  <Trash2 size={14} />
                </button>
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
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors border-b-2 ${
                    activeTab === tab.id
                      ? `border-${strategyColor}-500 text-${strategyColor}-400`
                      : 'border-transparent text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  <Icon size={16} />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <main className="max-w-7xl mx-auto px-4 py-6">
        {/* Overview Tab */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* Performance Metrics Dashboard */}
            <div className="grid grid-cols-5 gap-4">
              <div className="bg-neutral-900 rounded-lg p-4 border border-neutral-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Live P&L</span>
                  <DollarSign size={14} className="text-neutral-600" />
                </div>
                <div className={`text-2xl font-bold ${pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}
                </div>
                <div className={`text-sm ${pnl >= 0 ? 'text-emerald-400/70' : 'text-rose-400/70'}`}>
                  {pnl >= 0 ? '+' : ''}{pnlPercent.toFixed(2)}%
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4 border border-neutral-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Equity</span>
                  <BarChart3 size={14} className="text-neutral-600" />
                </div>
                <div className="text-2xl font-bold text-white">${soldier.equity?.toFixed(2)}</div>
                <div className="text-sm text-neutral-500">Starting: ${(soldier.initialCapital || soldier.capital)?.toFixed(2)}</div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4 border border-neutral-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Locked Profit</span>
                  <Lock size={14} className="text-neutral-600" />
                </div>
                <div className="text-2xl font-bold text-amber-400">${(soldier as any).profitLocked?.toFixed(2) || '0.00'}</div>
                <div className="text-sm text-neutral-500">Protected earnings</div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4 border border-neutral-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Live ROI</span>
                  <TrendingUp size={14} className="text-neutral-600" />
                </div>
                <div className={`text-2xl font-bold ${pnlPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {pnlPercent >= 0 ? '+' : ''}{pnlPercent.toFixed(2)}%
                </div>
                <div className="text-sm text-neutral-500">{soldier.totalTrades} trades</div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4 border border-neutral-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Win Rate</span>
                  <Target size={14} className="text-neutral-600" />
                </div>
                <div className="text-2xl font-bold text-white">
                  {soldier.totalTrades > 0 ? ((soldier.winningTrades / soldier.totalTrades) * 100).toFixed(1) : '0.0'}%
                </div>
                <div className="text-sm text-neutral-500">{soldier.winningTrades}W / {soldier.losingTrades}L</div>
              </div>
            </div>

            {/* Strategy Configuration Summary - Confluence Specific */}
            {soldier.strategyType === 'confluence' && soldier.confluenceState && (
              <div className="bg-cyan-500/10 border border-cyan-500/30 rounded-lg p-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold flex items-center gap-2">
                    <span>🌊</span>
                    Current Strategy Summary
                  </h3>
                  {settingsChanged && (
                    <span className="px-2 py-1 bg-yellow-500/20 text-yellow-400 text-xs rounded flex items-center gap-1">
                      <AlertCircle size={12} />
                      Settings modified since last optimization
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-6 gap-4">
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">HA Smoothing</div>
                    <div className="text-lg font-semibold text-cyan-400">
                      {soldier.confluenceState.haSmoothingMethod || 'EMA'} ({soldier.confluenceState.smoothingLength || 5})
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Timeframes</div>
                    <div className="flex gap-1">
                      {soldier.confluenceState.tfCombination ? (
                        <span className="px-1.5 py-0.5 bg-cyan-500/20 text-cyan-400 text-xs rounded">{soldier.confluenceState.tfCombination}</span>
                      ) : (
                        <>
                          {soldier.confluenceState.ltfTimeframe && <span className="px-1.5 py-0.5 bg-cyan-500/20 text-cyan-400 text-xs rounded">{soldier.confluenceState.ltfTimeframe}</span>}
                          {soldier.confluenceState.mtfTimeframe && <span className="px-1.5 py-0.5 bg-cyan-500/20 text-cyan-400 text-xs rounded">{soldier.confluenceState.mtfTimeframe}</span>}
                          {soldier.confluenceState.htfTimeframe && <span className="px-1.5 py-0.5 bg-cyan-500/20 text-cyan-400 text-xs rounded">{soldier.confluenceState.htfTimeframe}</span>}
                        </>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">MACD Filter</div>
                    <div className={`text-lg font-semibold ${soldier.confluenceState.useMacdFilter ? 'text-emerald-400' : 'text-neutral-500'}`}>
                      {soldier.confluenceState.useMacdFilter ? 'Enabled' : 'Disabled'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Stop Loss</div>
                    <div className="text-lg font-semibold text-rose-400">
                      {soldier.confluenceState.slType === 'atr1x' ? 'ATR 1x'
                        : soldier.confluenceState.slType === 'atr2x' ? 'ATR 2x'
                        : soldier.confluenceState.slType === 'atr3x' ? 'ATR 3x'
                        : soldier.confluenceState.slType === 'none' ? 'None' : 'ATR 2x'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Take Profit</div>
                    <div className="text-lg font-semibold text-emerald-400">
                      {soldier.confluenceState.tpType?.startsWith('atr') || ['2x', '3x', '4x', '5x'].includes(soldier.confluenceState.tpType)
                        ? `${soldier.confluenceState.tpType} (${soldier.confluenceState.tpMultiplier || 3}x)` 
                        : soldier.confluenceState.tpType === 'none' ? 'None (Signal Exit)' : `${soldier.confluenceState.tpPercent || 5}% Fixed`}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Check Interval</div>
                    <div className="text-lg font-semibold text-white">
                      {soldier.confluenceState.checkInterval || soldier.confluenceState.ltfTimeframe || '3m'}
                    </div>
                  </div>
                </div>

                {/* Timeframe Status Indicators */}
                <div className="mt-4 pt-4 border-t border-cyan-500/20">
                  <div className="flex items-center justify-between">
                    <div className="flex gap-6">
                      {[
                        soldier.confluenceState.ltfTimeframe && { label: 'LTF', tf: soldier.confluenceState.ltfTimeframe, trend: soldier.confluenceState.tf1h?.trend },
                        soldier.confluenceState.mtfTimeframe && { label: 'MTF', tf: soldier.confluenceState.mtfTimeframe, trend: soldier.confluenceState.tf4h?.trend },
                        soldier.confluenceState.htfTimeframe && { label: 'HTF', tf: soldier.confluenceState.htfTimeframe, trend: soldier.confluenceState.tf1d?.trend }
                      ].filter(Boolean).map(item => (
                        <div key={item.label} className="flex items-center gap-2">
                          <span className="text-sm text-neutral-400">{item.label} ({item.tf}):</span>
                          <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                            item.trend === 'up' ? 'bg-emerald-500/20 text-emerald-400' :
                            item.trend === 'down' ? 'bg-rose-500/20 text-rose-400' :
                            'bg-neutral-700 text-neutral-400'
                          }`}>
                            {item.trend === 'up' ? '🟢 BULLISH' : item.trend === 'down' ? '🔴 BEARISH' : '⚪ N/A'}
                          </span>
                        </div>
                      ))}
                    </div>
                    {lastOptimization && (
                      <div className="text-xs text-neutral-500 flex items-center gap-1">
                        <Clock size={12} />
                        Last optimized: {new Date(lastOptimization).toLocaleString()}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* MACO Strategy Summary */}
            {soldier.strategyType === 'ma' && soldier.champion && (
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-6">
                <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                  <span>📈</span>
                  Current Strategy Summary
                </h3>
                <div className="grid grid-cols-6 gap-4">
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">MA Combo</div>
                    <div className="text-lg font-semibold text-emerald-400">
                      {soldier.champion.maType} {soldier.champion.fast}/{soldier.champion.slow}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Timeframe</div>
                    <div className="text-lg font-semibold text-white">{soldier.champion.timeframe || soldier.timeframe}</div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">ADX Filter</div>
                    <div className={`text-lg font-semibold ${soldier.champion.adxFilter === 'on' ? 'text-emerald-400' : 'text-neutral-500'}`}>
                      {soldier.champion.adxFilter === 'on' ? `On (>${soldier.champion.adxThreshold})` : 'Off'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Stop Loss</div>
                    <div className="text-lg font-semibold text-rose-400">
                      {soldier.champion.slPercent}%
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Take Profit</div>
                    <div className="text-lg font-semibold text-emerald-400">
                      {soldier.champion.tpPercent}%
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-neutral-500 mb-1">Exit Mode</div>
                    <div className="text-lg font-semibold text-white">{soldier.champion.exitMode || 'OCO'}</div>
                  </div>
                </div>
              </div>
            )}

            {/* Backtest Reference / Optimization Info */}
            {soldier.backtestReference && (
              <div className="bg-purple-500/10 border border-purple-500/30 rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="text-2xl">📊</div>
                    <div>
                      <h4 className="text-sm font-medium text-white">Last Optimization</h4>
                      <div className="text-xs text-neutral-400">
                        {soldier.backtestReference.optimizedAt 
                          ? new Date(soldier.backtestReference.optimizedAt).toLocaleString()
                          : soldier.createdAt 
                            ? new Date(soldier.createdAt).toLocaleString()
                            : 'Unknown'}
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-4">
                    {soldier.backtestReference.testedSymbol && (
                      <div className="text-center">
                        <div className="text-xs text-neutral-500">Tested On</div>
                        <div className="text-sm font-medium text-cyan-400">{soldier.backtestReference.testedSymbol}</div>
                      </div>
                    )}
                    {soldier.backtestReference.backtestDays && (
                      <div className="text-center">
                        <div className="text-xs text-neutral-500">Period</div>
                        <div className="text-sm font-medium text-white">{soldier.backtestReference.backtestDays}d</div>
                      </div>
                    )}
                    {soldier.backtestReference.backtestNetRoi != null && (
                      <div className="text-center">
                        <div className="text-xs text-neutral-500">Expected ROI</div>
                        <div className={`text-sm font-medium ${soldier.backtestReference.backtestNetRoi >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {soldier.backtestReference.backtestNetRoi >= 0 ? '+' : ''}{soldier.backtestReference.backtestNetRoi.toFixed(2)}%
                        </div>
                      </div>
                    )}
                    {soldier.backtestReference.backtestWinRate != null && (
                      <div className="text-center">
                        <div className="text-xs text-neutral-500">Expected WR</div>
                        <div className="text-sm font-medium text-white">{soldier.backtestReference.backtestWinRate.toFixed(1)}%</div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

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
                <div className="text-xs text-neutral-500 mb-1">Total Trades</div>
                <div className="text-xl font-semibold text-white">{soldier.totalTrades || 0}</div>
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
                  </>
                )}
              </div>
            </div>

            {soldier.strategyType === 'confluence' && (
              <div className="bg-neutral-900 rounded-lg p-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold">Autonomous Backtest</h3>
                  <button
                    onClick={triggerManualBacktest}
                    disabled={triggeringBacktest || !autoOptimizeEnabled || Boolean(confluenceAuto?.inProgress)}
                    className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-500 disabled:bg-neutral-700 disabled:text-neutral-400 text-white rounded-lg transition-colors"
                  >
                    <Zap size={16} />
                    {triggeringBacktest ? 'Starting...' : 'Run Now'}
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-4">
                  <div className="bg-neutral-800 rounded-lg p-4">
                    <div className="text-xs text-neutral-500 mb-1">Enabled</div>
                    <div className={`text-xl font-semibold ${autoOptimizeEnabled ? 'text-emerald-400' : 'text-neutral-400'}`}>
                      {autoOptimizeEnabled ? 'ON' : 'OFF'}
                    </div>
                  </div>
                  <div className="bg-neutral-800 rounded-lg p-4">
                    <div className="text-xs text-neutral-500 mb-1">In Progress</div>
                    <div className={`text-xl font-semibold ${confluenceAuto?.inProgress ? 'text-yellow-400' : 'text-neutral-400'}`}>
                      {confluenceAuto?.inProgress ? 'YES' : 'NO'}
                    </div>
                  </div>
                  <div className="bg-neutral-800 rounded-lg p-4">
                    <div className="text-xs text-neutral-500 mb-1">Next Backtest</div>
                    <div className="text-xl font-semibold text-white font-mono">
                      {msUntilNext != null ? formatCountdown(msUntilNext) : '--:--:--'}
                    </div>
                  </div>
                  <div className="bg-neutral-800 rounded-lg p-4">
                    <div className="text-xs text-neutral-500 mb-1">Settings Updated</div>
                    <div className="text-sm text-neutral-300">
                      {confluenceAuto?.lastSettingsAppliedAt ? new Date(confluenceAuto.lastSettingsAppliedAt).toLocaleString() : '-'}
                    </div>
                  </div>
                </div>

                {Boolean(confluenceAuto?.pendingApply) && (
                  <div className="mt-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg p-3 text-yellow-300 text-sm">
                    New settings are ready, but will apply after the current position closes.
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Configure Tab */}
        {activeTab === 'configure' && (
          <div className="space-y-6">
            {/* Strategy Switch Button */}
            <div className="bg-neutral-900 rounded-lg p-4 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-medium text-white">Change Strategy</h4>
                <p className="text-xs text-neutral-500 mt-1">
                  Switch this soldier to a different trading strategy
                </p>
              </div>
              <button
                onClick={() => setShowStrategySwitchModal(true)}
                className="flex items-center gap-2 px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
              >
                <Repeat size={16} />
                Change Strategy
              </button>
            </div>

            {/* Strategy-specific Configuration */}
            {soldier.strategyType === 'confluence' && (
              <>
                <div className="bg-neutral-900 rounded-lg p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold">Autonomous Backtest Settings</h3>
                    <button
                      onClick={saveConfig}
                      disabled={saving}
                      className="px-4 py-2 bg-purple-600 hover:bg-purple-500 disabled:bg-neutral-700 text-white rounded-lg transition-colors"
                    >
                      {saving ? 'Saving...' : 'Save'}
                    </button>
                  </div>

                  {saveError && (
                    <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-red-400 text-sm mb-4">
                      {saveError}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-4">
                    <div>
                      <label className="text-xs text-neutral-400 block mb-1">Enable Auto Backtest</label>
                      <select
                        value={autoOptimizeEnabled ? 'on' : 'off'}
                        onChange={(e) => setAutoOptimizeEnabled(e.target.value === 'on')}
                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                      >
                        <option value="off">Off</option>
                        <option value="on">On</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-xs text-neutral-400 block mb-1">Backtest Window</label>
                      <select
                        value={autoOptimizeBacktestDays}
                        onChange={(e) => setAutoOptimizeBacktestDays(Number(e.target.value))}
                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                      >
                        <option value={1}>1 Day</option>
                        <option value={2}>2 Days</option>
                        <option value={7}>7 Days</option>
                        <option value={14}>14 Days</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-xs text-neutral-400 block mb-1">Optimization Frequency</label>
                      <select
                        value={optimizationFrequency}
                        onChange={(e) => setOptimizationFrequency(e.target.value as any)}
                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                      >
                        <option value="never">Never</option>
                        <option value="after_trade">After Each Trade</option>
                        <option value="every_8h">Every 8 Hours</option>
                        <option value="whichever_first">After each trade OR every 8 hours (whichever comes first)</option>
                      </select>
                    </div>
                  </div>
                </div>

                <ConfluenceStrategyConfig
                  config={confluenceConfig}
                  onChange={setConfluenceConfig}
                  onSave={saveConfig}
                  saving={saving}
                  saveError={saveError}
                />
              </>
            )}

            {soldier.strategyType === 'ma' && (
              <MACOStrategyConfig
                config={macoConfig}
                onChange={setMacoConfig}
                onSave={saveConfig}
                saving={saving}
                saveError={saveError}
              />
            )}

            {soldier.strategyType === 'trend-hunter' && (
              <div className="bg-neutral-900 rounded-lg p-6">
                <h3 className="text-lg font-semibold mb-4">Trend Hunter Configuration</h3>
                <p className="text-neutral-400">
                  Trend Hunter configuration is managed via the dedicated Trend Hunter page.
                </p>
                <button
                  onClick={() => navigate(`/trend-hunter/soldiers/${soldier.id}`)}
                  className="mt-4 px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg transition-colors"
                >
                  Open Trend Hunter Config
                </button>
              </div>
            )}
          </div>
        )}

        {/* Performance Tab */}
        {activeTab === 'performance' && (
          <div className="space-y-6">
            {/* Key Metrics */}
            <div className="grid grid-cols-4 gap-4">
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">ROI</span>
                  <DollarSign size={14} className="text-neutral-600" />
                </div>
                <div className={`text-xl font-semibold ${pnlPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {pnlPercent >= 0 ? '+' : ''}{pnlPercent.toFixed(2)}%
                </div>
                <div className={`text-sm ${pnl >= 0 ? 'text-emerald-400/70' : 'text-rose-400/70'}`}>
                  ${pnl.toFixed(2)}
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Win Rate</span>
                  <Target size={14} className="text-neutral-600" />
                </div>
                <div className="text-xl font-semibold text-white">
                  {performance?.winRate?.toFixed(1) || '0.0'}%
                </div>
                <div className="text-sm text-neutral-500">
                  {soldier.winningTrades || 0}W / {soldier.losingTrades || 0}L
                </div>
              </div>
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-neutral-500">Max Drawdown</span>
                  <TrendingUp size={14} className="text-neutral-600" />
                </div>
                <div className="text-xl font-semibold text-rose-400">
                  -{performance?.maxDrawdown?.toFixed(2) || '0.00'}%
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
                    const curve = performance.equityCurve;
                    const step = Math.max(1, Math.floor(curve.length / 150));
                    const sampled = curve.filter((_, i) => i % step === 0);
                    const min = Math.min(...sampled.map(p => p.equity));
                    const max = Math.max(...sampled.map(p => p.equity));
                    const range = max - min || 1;
                    return sampled.map((point, i) => {
                      const height = ((point.equity - min) / range) * 100;
                      const isGreen = point.equity >= (performance.startingCapital || soldier.capital);
                      return (
                        <div
                          key={i}
                          className={`flex-1 min-w-[2px] ${isGreen ? 'bg-emerald-500' : 'bg-rose-500'}`}
                          style={{ height: `${Math.max(2, height)}%` }}
                          title={`$${point.equity.toFixed(2)}`}
                        />
                      );
                    });
                  })()}
                </div>
              </div>
            )}

            {/* Trade Stats */}
            <div className="grid grid-cols-3 gap-4">
              <div className="bg-neutral-900 rounded-lg p-4">
                <div className="text-xs text-neutral-500 mb-1">Total Trades</div>
                <div className="text-xl font-semibold text-white">{soldier.totalTrades || 0}</div>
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

            {/* Summary Stats */}
            {trades.length > 0 && (
              <div className="grid grid-cols-4 gap-4 mb-4 text-sm">
                <div className="bg-neutral-800/50 rounded-lg p-3">
                  <div className="text-neutral-400 text-xs">Starting Capital</div>
                  <div className="text-white font-medium">${soldier.initialCapital?.toFixed(2) || (soldier.capital ?? 0).toFixed(2)}</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3">
                  <div className="text-neutral-400 text-xs">Final Balance</div>
                  <div className="text-white font-medium">${(soldier.equity ?? 0).toFixed(2)}</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3">
                  <div className="text-neutral-400 text-xs">Win/Loss</div>
                  <div className="text-white font-medium">{soldier.winningTrades}W / {soldier.losingTrades || (soldier.totalTrades - soldier.winningTrades)}L</div>
                </div>
                <div className="bg-neutral-800/50 rounded-lg p-3">
                  <div className="text-neutral-400 text-xs">Max Drawdown</div>
                  <div className="text-rose-400 font-medium">{performance?.maxDrawdown?.toFixed(2) || '0.00'}%</div>
                </div>
              </div>
            )}

            {trades.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-neutral-800">
                    <tr className="text-neutral-400">
                      <th className="text-left p-1.5">#</th>
                      <th className="text-left p-1.5">Dir</th>
                      <th className="text-left p-1.5">Entry Time (ISO)</th>
                      <th className="text-left p-1.5">Exit Time (ISO)</th>
                      <th className="text-right p-1.5">Entry Price</th>
                      <th className="text-right p-1.5">Exit Price</th>
                      <th className="text-right p-1.5">Fees %</th>
                      <th className="text-right p-1.5">Gross %</th>
                      <th className="text-right p-1.5">Net P&L %</th>
                      <th className="text-right p-1.5">Balance</th>
                      <th className="text-left p-1.5">Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map((trade, idx) => {
                      // Calculate running balance
                      const ep = trade.entryPrice ?? 0;
                      const xp = trade.exitPrice ?? 0;
                      const grossPnl = ep ? (trade.direction === 'long' 
                        ? ((xp - ep) / ep) * 100
                        : ((ep - xp) / ep) * 100) : 0;
                      const feesPercent = trade.fees || 0.07; // Default 0.07% if not provided
                      
                      return (
                        <tr key={trade.id} className={`border-t border-neutral-700 hover:bg-neutral-700/30 ${
                          trade.netPnlPercent >= 0 ? '' : 'bg-red-900/10'
                        }`}>
                          <td className="p-1.5 text-neutral-400">{trade.id}</td>
                          <td className={`p-1.5 font-medium ${trade.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {(trade.direction || 'flat').toUpperCase()}
                          </td>
                          <td className="p-1.5 text-neutral-300 font-mono">{trade.entryTime ? new Date(trade.entryTime).toISOString().replace('T', ' ').slice(0, 19) : '—'}</td>
                          <td className="p-1.5 text-neutral-300 font-mono">{trade.exitTime ? new Date(trade.exitTime).toISOString().replace('T', ' ').slice(0, 19) : '—'}</td>
                          <td className="p-1.5 text-right text-white font-mono">{ep ? ep.toFixed(2) : '—'}</td>
                          <td className="p-1.5 text-right text-white font-mono">{xp ? xp.toFixed(2) : '—'}</td>
                          <td className="p-1.5 text-right text-orange-400">{feesPercent.toFixed(2)}%</td>
                          <td className={`p-1.5 text-right ${grossPnl >= 0 ? 'text-neutral-300' : 'text-neutral-400'}`}>
                            {grossPnl >= 0 ? '+' : ''}{grossPnl.toFixed(2)}%
                          </td>
                          <td className={`p-1.5 text-right font-medium ${(trade.netPnlPercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {(trade.netPnlPercent ?? 0) >= 0 ? '+' : ''}{(trade.netPnlPercent ?? 0).toFixed(2)}%
                          </td>
                          <td className="p-1.5 text-right text-cyan-400 font-mono">
                            ${((trade as any).balanceAfter || ((soldier.initialCapital || soldier.capital || 0) * (1 + trades.slice(0, idx + 1).reduce((sum, t) => sum + (t.netPnlPercent ?? 0) / 100, 0))) || 0).toFixed(2)}
                          </td>
                          <td className="p-1.5 text-neutral-400">{trade.exitReason}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-neutral-500 text-center py-12">No trades recorded yet</div>
            )}
          </div>
        )}

        {/* Signal Log Tab - Enhanced for Confluence */}
        {activeTab === 'signallog' && (
          <div className="bg-neutral-900 rounded-lg p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Signal Log {soldier.strategyType === 'confluence' ? '(Decision Points)' : ''}</h3>
              <div className="flex items-center gap-2">
                {soldier.strategyType === 'confluence' && (
                  <button
                    onClick={async () => {
                      if (confirm('Clear all signal logs and rebuild with fresh data?')) {
                        try {
                          await fetch(`/api/soldiers/confluence/${soldier.id}/signals`, { method: 'DELETE' });
                          setSignals([]);
                          alert('Signal logs cleared. New entries will populate on next check interval.');
                        } catch (e) {
                          alert('Failed to clear signal logs');
                        }
                      }
                    }}
                    className="px-3 py-1 text-xs rounded-lg bg-red-900/30 text-red-400 hover:bg-red-900/50 transition-colors"
                  >
                    🗑️ Clear & Rebuild
                  </button>
                )}
                <Filter size={14} className="text-neutral-500" />
                {['all', 'actions', 'entries', 'exits'].map(f => (
                  <button
                    key={f}
                    onClick={() => setSignalFilter(f as any)}
                    className={`px-3 py-1 text-xs rounded-lg transition-colors ${
                      signalFilter === f
                        ? `bg-${strategyColor}-600 text-white`
                        : 'bg-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {f.charAt(0).toUpperCase() + f.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {/* PulseHunter Signal Log Table */}
            {soldier.strategyType === 'pulsehunter' && filteredSignals.length > 0 ? (
              <PulseHunterSignalLog packets={filteredSignals} />
            ) : soldier.strategyType === 'pulsehunter' ? (
              <div className="text-neutral-500 text-center py-12">No decision packets recorded yet</div>
            ) : null}

            {/* Confluence-specific Signal Log Table - Matching Backtest Details Format */}
            {soldier.strategyType === 'confluence' && filteredSignals.length > 0 ? (
              <div className="flex-1 flex flex-col border border-neutral-700 rounded-lg">
                <div className="flex-1 overflow-auto" style={{ maxHeight: '600px' }}>
                  <table className="text-xs min-w-max">
                    <thead className="sticky top-0 bg-neutral-800 z-10">
                      <tr className="text-neutral-400 text-[9px]">
                        <th className="p-1.5 border-b border-neutral-700 text-left whitespace-nowrap sticky left-0 bg-neutral-800 z-20">Timestamp</th>
                        <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">Pos</th>
                        <th className="p-1.5 border-b border-neutral-700 text-left whitespace-nowrap">LTF OHLCV</th>
                        {/* 1h Group */}
                        <th className="p-1.5 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">1h Prog</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-blue-900/20 text-left whitespace-nowrap">1h OHLC</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">1h HA</th>
                        {/* 4h Group */}
                        <th className="p-1.5 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">4h Prog</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-purple-900/20 text-left whitespace-nowrap">4h OHLC</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">4h HA</th>
                        {/* 1d Group */}
                        <th className="p-1.5 border-b border-neutral-700 bg-orange-900/20 whitespace-nowrap">1d Prog</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-orange-900/20 text-left whitespace-nowrap">1d OHLC</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-orange-900/20 whitespace-nowrap">1d HA</th>
                        {/* MACD columns */}
                        <th className="p-1.5 border-b border-neutral-700 bg-cyan-900/30 whitespace-nowrap">MACD?</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-blue-900/30 whitespace-nowrap">1h Hist</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-purple-900/30 whitespace-nowrap">4h Hist</th>
                        <th className="p-1.5 border-b border-neutral-700 bg-orange-900/30 whitespace-nowrap">1d Hist</th>
                        {/* Config */}
                        <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">HA S</th>
                        <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">SL Type</th>
                        <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">SL Val</th>
                        <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">TP Type</th>
                        <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">TP Val</th>
                        <th className="p-1.5 border-b border-neutral-700 text-left whitespace-nowrap">Decision</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredSignals.slice(-200).map((sig, i) => {
                        const d = sig.data || {};
                        const useMacd = d.useMacdFilter || soldier.confluenceState?.useMacdFilter;
                        
                        // Format helpers
                        const fmt = (v: number | null | undefined, decimals = 4) => {
                          if (v === null || v === undefined || isNaN(v)) return '–';
                          return v.toFixed(decimals);
                        };
                        const fmtVol = (v: number | undefined) => {
                          if (!v || isNaN(v)) return '–';
                          if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
                          if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
                          if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
                          return v.toFixed(0);
                        };
                        const fmtOhlc = (ohlc: any) => {
                          if (!ohlc) return '–';
                          return `${fmt(ohlc.open)}/${fmt(ohlc.high)}/${fmt(ohlc.low)}/${fmt(ohlc.close)}`;
                        };
                        
                        // Determine decision styling
                        const decision = d.decision || sig.signal || 'HOLD';
                        const isEntry = decision.toLowerCase().includes('entry') || decision.toLowerCase().includes('enter');
                        const isExit = decision.toLowerCase().includes('exit');
                        
                        return (
                          <tr key={i} className={`border-t border-neutral-700/50 hover:bg-neutral-700/30 ${
                            isEntry ? 'bg-emerald-900/20' : isExit ? 'bg-red-900/20' : ''
                          }`}>
                            {/* Timestamp */}
                            <td className="p-1.5 font-mono text-[9px] whitespace-nowrap sticky left-0 bg-neutral-900/95 z-10">
                              {new Date(sig.timestamp).toISOString().replace('T', ' ').slice(0, 19)}
                            </td>
                            {/* Position */}
                            <td className="p-1.5 text-center">
                              <span className={`px-1 py-0.5 rounded text-[8px] ${
                                sig.position === 'long' ? 'bg-emerald-900/50 text-emerald-400' :
                                sig.position === 'short' ? 'bg-red-900/50 text-red-400' :
                                'bg-neutral-800 text-neutral-500'
                              }`}>{(sig.position || 'FLAT').toUpperCase()}</span>
                            </td>
                            {/* LTF OHLCV */}
                            <td className="p-1.5 font-mono text-[8px] whitespace-nowrap">
                              {d.ltfOhlcv ? (
                                <span title={`O=${fmt(d.ltfOhlcv.open,6)} H=${fmt(d.ltfOhlcv.high,6)} L=${fmt(d.ltfOhlcv.low,6)} C=${fmt(d.ltfOhlcv.close,6)} V=${fmtVol(d.ltfOhlcv.volume)}`}>
                                  {fmt(d.ltfOhlcv.open)}/{fmt(d.ltfOhlcv.high)}/{fmt(d.ltfOhlcv.low)}/{fmt(d.ltfOhlcv.close)}/{fmtVol(d.ltfOhlcv.volume)}
                                </span>
                              ) : '–'}
                            </td>
                            {/* 1h Group */}
                            <td className="p-1.5 text-center text-[8px] bg-blue-900/10">{d.progress1h || '–'}</td>
                            <td className="p-1.5 font-mono text-[8px] whitespace-nowrap bg-blue-900/10">{fmtOhlc(d.ohlc1h)}</td>
                            <td className="p-1.5 text-center text-[9px] bg-blue-900/10">
                              {d.ha1h ? (
                                <span title={`O:${fmt(d.ha1h.open)} C:${fmt(d.ha1h.close)}`} className="cursor-help">
                                  {fmt(d.ha1h.open)}/{fmt(d.ha1h.close)}/{d.ha1h.color}
                                </span>
                              ) : '–'}
                            </td>
                            {/* 4h Group */}
                            <td className="p-1.5 text-center text-[8px] bg-purple-900/10">{d.progress4h || '–'}</td>
                            <td className="p-1.5 font-mono text-[8px] whitespace-nowrap bg-purple-900/10">{fmtOhlc(d.ohlc4h)}</td>
                            <td className="p-1.5 text-center text-[9px] bg-purple-900/10">
                              {d.ha4h ? (
                                <span title={`O:${fmt(d.ha4h.open)} C:${fmt(d.ha4h.close)}`} className="cursor-help">
                                  {fmt(d.ha4h.open)}/{fmt(d.ha4h.close)}/{d.ha4h.color}
                                </span>
                              ) : '–'}
                            </td>
                            {/* 1d Group */}
                            <td className="p-1.5 text-center text-[8px] bg-orange-900/10">{d.progress1d || '–'}</td>
                            <td className="p-1.5 font-mono text-[8px] whitespace-nowrap bg-orange-900/10">{fmtOhlc(d.ohlc1d)}</td>
                            <td className="p-1.5 text-center text-[9px] bg-orange-900/10">
                              {d.ha1d ? (
                                <span title={`O:${fmt(d.ha1d.open)} C:${fmt(d.ha1d.close)}`} className="cursor-help">
                                  {fmt(d.ha1d.open)}/{fmt(d.ha1d.close)}/{d.ha1d.color}
                                </span>
                              ) : '–'}
                            </td>
                            {/* MACD enabled indicator */}
                            <td className="p-1.5 text-center bg-cyan-900/10 text-[10px]">{useMacd ? '✓' : '✗'}</td>
                            {/* Histogram columns */}
                            <td className="p-1.5 text-center text-[9px] bg-blue-900/15">
                              {d.macd1h ? <span title={`Histogram: ${fmt(d.macd1h.value, 6)}`}>{fmt(d.macd1h.value)}/{d.macd1h.direction}</span> : '–'}
                            </td>
                            <td className="p-1.5 text-center text-[9px] bg-purple-900/15">
                              {d.macd4h ? <span title={`Histogram: ${fmt(d.macd4h.value, 6)}`}>{fmt(d.macd4h.value)}/{d.macd4h.direction}</span> : '–'}
                            </td>
                            <td className="p-1.5 text-center text-[9px] bg-orange-900/15">
                              {d.macd1d ? <span title={`Histogram: ${fmt(d.macd1d.value, 6)}`}>{fmt(d.macd1d.value)}/{d.macd1d.direction}</span> : '–'}
                            </td>
                            {/* Config */}
                            <td className="p-1.5 text-center text-[9px]">{d.haSmoothing || soldier.confluenceState?.smoothingLength || '–'}</td>
                            <td className="p-1.5 text-center text-[8px]">{d.slType || '–'}</td>
                            <td className="p-1.5 text-center text-[8px]">{sig.position !== 'flat' && d.slValue ? fmt(d.slValue) : '–'}</td>
                            <td className="p-1.5 text-center text-[8px]">{d.tpType || '–'}</td>
                            <td className="p-1.5 text-center text-[8px]">{sig.position !== 'flat' && d.tpValue ? fmt(d.tpValue) : '–'}</td>
                            {/* Decision */}
                            <td className="p-1.5">
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-medium whitespace-nowrap ${
                                isEntry ? 'bg-emerald-600 text-white' :
                                isExit ? 'bg-amber-600 text-white' :
                                decision === 'HOLD' ? 'bg-neutral-700 text-neutral-300' :
                                'text-neutral-500'
                              }`} title={`${d.decisionReason || ''}${d.entryFillPrice && d.entryFillPrice !== sig.signalPrice ? `\nFill: ${d.entryFillPrice.toFixed(4)} (signal: ${sig.signalPrice?.toFixed(4) || sig.candleClose?.toFixed(4) || '?'})` : ''}`}>{decision}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : filteredSignals.length > 0 ? (
              /* Standard Signal Log for MACO soldiers */
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-neutral-800 text-neutral-500 text-xs">
                      <th className="text-left py-2 px-2">Time</th>
                      <th className="text-left py-2 px-2">Status</th>
                      <th className="text-left py-2 px-2">Strategy</th>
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
                        <td className={`py-2 px-2 text-${strategyColor}-400 text-xs`}>
                          {STRATEGY_LABELS[soldier.strategyType]?.split(' ')[0]}
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-white">{sig.close?.toFixed(4) || '–'}</td>
                        <td className="py-2 px-2">
                          <span className={
                            sig.position === 'long' ? 'text-emerald-400' :
                            sig.position === 'short' ? 'text-rose-400' :
                            'text-neutral-400'
                          }>
                            {sig.position?.toUpperCase() || 'FLAT'}
                          </span>
                        </td>
                        <td className="py-2 px-2">
                          {sig.signal && sig.signal !== 'none' && (
                            <span className={`px-2 py-0.5 rounded text-xs ${
                              sig.signal.includes('entry') ? 'bg-emerald-500/20 text-emerald-400' : 'bg-orange-500/20 text-orange-400'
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

        {/* Reassign Tab - Enhanced */}
        {activeTab === 'reassign' && (
          <div className="space-y-6">
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Reassign Soldier</h3>
              <p className="text-neutral-400 mb-6">
                Reassign this soldier to trade a different coin with optional strategy retest.
              </p>

              {((soldier as any).confluenceState?.reassignStatusText || (soldier as any).pendingReassign) && (
                <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-4 mb-6">
                  <div className="flex items-center gap-2 text-blue-400">
                    <Clock size={18} />
                    <span className="font-medium">Reassignment Status</span>
                    {reassignPolling && (
                      <span className="text-xs text-blue-300/80">(auto-updating)</span>
                    )}
                  </div>
                  <p className="text-blue-300/90 text-sm mt-1">
                    {(soldier as any).confluenceState?.reassignStatusText || 'Processing reassignment...'}
                  </p>
                  {(soldier as any).pendingReassign?.stage && (
                    <p className="text-blue-300/60 text-xs mt-2 font-mono">
                      stage={(soldier as any).pendingReassign.stage}
                    </p>
                  )}
                </div>
              )}

              {soldier.position !== 'flat' && (
                <div className="bg-orange-500/10 border border-orange-500/30 rounded-lg p-4 mb-6">
                  <div className="flex items-center gap-2 text-orange-400">
                    <AlertCircle size={18} />
                    <span className="font-medium">Active Position Warning</span>
                  </div>
                  <p className="text-orange-400/80 text-sm mt-1">
                    This soldier currently has a {soldier.position.toUpperCase()} position open at {formatPrice(soldier.entryPrice)}.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-6">
                {/* Symbol Selection */}
                <div>
                  <label className="block text-sm text-neutral-400 mb-2">New Symbol</label>
                  <select
                    value={reassignSymbol}
                    onChange={(e) => setReassignSymbol(e.target.value)}
                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
                    disabled={loadingSymbols}
                  >
                    <option value="">Select new symbol...</option>
                    {symbols.filter(s => s !== soldier.symbol).map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>

                {/* Retest Options */}
                <div>
                  <label className="block text-sm text-neutral-400 mb-2">Retest Option</label>
                  <div className="space-y-2">
                    <label className="flex items-center gap-3 p-3 bg-neutral-800 rounded-lg cursor-pointer hover:bg-neutral-750 border border-transparent has-[:checked]:border-blue-500">
                      <input
                        type="radio"
                        name="retestMode"
                        value="none"
                        checked={retestMode === 'none'}
                        onChange={() => setRetestMode('none')}
                        className="text-blue-500"
                      />
                      <div>
                        <div className="text-white text-sm font-medium">Use Last Settings</div>
                        <div className="text-neutral-500 text-xs">Apply current strategy parameters (instant)</div>
                      </div>
                    </label>
                    <label className="flex items-center gap-3 p-3 bg-neutral-800 rounded-lg cursor-pointer hover:bg-neutral-750 border border-transparent has-[:checked]:border-blue-500">
                      <input
                        type="radio"
                        name="retestMode"
                        value="quick"
                        checked={retestMode === 'quick'}
                        onChange={() => setRetestMode('quick')}
                        className="text-blue-500"
                      />
                      <div>
                        <div className="text-white text-sm font-medium flex items-center gap-2">
                          <Zap size={14} className="text-yellow-400" />
                          Quick Test
                        </div>
                        <div className="text-neutral-500 text-xs">~1,100 combos, 2-3 minutes</div>
                      </div>
                    </label>
                    <label className="flex items-center gap-3 p-3 bg-neutral-800 rounded-lg cursor-pointer hover:bg-neutral-750 border border-transparent has-[:checked]:border-blue-500">
                      <input
                        type="radio"
                        name="retestMode"
                        value="full"
                        checked={retestMode === 'full'}
                        onChange={() => setRetestMode('full')}
                        className="text-blue-500"
                      />
                      <div>
                        <div className="text-white text-sm font-medium flex items-center gap-2">
                          <TestTube2 size={14} className="text-purple-400" />
                          Full Optimization
                        </div>
                        <div className="text-neutral-500 text-xs">~31,500 combos, overnight recommended</div>
                      </div>
                    </label>
                  </div>
                </div>
              </div>

              {/* Position Management */}
              {soldier.position !== 'flat' && (
                <div className="mt-6 pt-6 border-t border-neutral-800">
                  <label className="block text-sm text-neutral-400 mb-2">Position Management</label>
                  <div className="grid grid-cols-3 gap-3">
                    <label className={`flex items-center gap-2 p-3 rounded-lg cursor-pointer border ${
                      reassignMode === 'close_first' ? 'bg-orange-500/10 border-orange-500/50 text-orange-400' : 'bg-neutral-800 border-neutral-700 text-neutral-400'
                    }`}>
                      <input
                        type="radio"
                        name="reassignMode"
                        value="close_first"
                        checked={reassignMode === 'close_first'}
                        onChange={() => setReassignMode('close_first')}
                      />
                      <div>
                        <div className="text-sm font-medium">Close First</div>
                        <div className="text-xs opacity-70">Close position at market</div>
                      </div>
                    </label>
                    <label className={`flex items-center gap-2 p-3 rounded-lg cursor-pointer border ${
                      reassignMode === 'wait_exit' ? 'bg-blue-500/10 border-blue-500/50 text-blue-400' : 'bg-neutral-800 border-neutral-700 text-neutral-400'
                    }`}>
                      <input
                        type="radio"
                        name="reassignMode"
                        value="wait_exit"
                        checked={reassignMode === 'wait_exit'}
                        onChange={() => setReassignMode('wait_exit')}
                      />
                      <div>
                        <div className="text-sm font-medium">Wait for Exit</div>
                        <div className="text-xs opacity-70">Natural exit signal</div>
                      </div>
                    </label>
                    <label className={`flex items-center gap-2 p-3 rounded-lg cursor-pointer border ${
                      reassignMode === 'force' ? 'bg-red-500/10 border-red-500/50 text-red-400' : 'bg-neutral-800 border-neutral-700 text-neutral-400'
                    }`}>
                      <input
                        type="radio"
                        name="reassignMode"
                        value="force"
                        checked={reassignMode === 'force'}
                        onChange={() => setReassignMode('force')}
                      />
                      <div>
                        <div className="text-sm font-medium">Force Close</div>
                        <div className="text-xs opacity-70">Close and retest now</div>
                      </div>
                    </label>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="mt-6 flex items-center gap-4">
                <button
                  onClick={() => setShowReassignConfirm(true)}
                  disabled={!reassignSymbol || reassigning}
                  className={`px-6 py-2.5 bg-${strategyColor}-600 hover:bg-${strategyColor}-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors flex items-center gap-2`}
                >
                  <RefreshCw size={16} />
                  Reassign to {reassignSymbol || '...'}
                </button>
                {retestMode !== 'none' && (
                  <span className="text-sm text-neutral-500">
                    Will run {retestMode === 'quick' ? 'quick' : 'full'} optimization after reassignment
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'backtests' && soldier.strategyType === 'confluence' && (
          <div className="space-y-6">
            {/* Strategy History - Permanent Audit Trail */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-lg font-semibold">Strategy History</h3>
                  <p className="text-sm text-neutral-400">Permanent audit trail of all strategy changes</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => { fetchBacktests(); fetchStrategyHistory(); }}
                    disabled={loadingStrategyHistory || loadingBacktests}
                    className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 disabled:bg-neutral-800 text-white rounded-lg transition-colors"
                  >
                    {loadingStrategyHistory ? 'Refreshing...' : 'Refresh'}
                  </button>
                  <button
                    onClick={triggerManualBacktest}
                    disabled={triggeringBacktest || !autoOptimizeEnabled || Boolean(confluenceAuto?.inProgress)}
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 disabled:bg-neutral-800 disabled:text-neutral-400 text-white rounded-lg transition-colors"
                  >
                    {triggeringBacktest ? 'Starting...' : 'Run Now'}
                  </button>
                </div>
              </div>

              {strategyHistoryError && (
                <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-red-400 text-sm mb-4">
                  {strategyHistoryError}
                </div>
              )}

              <div className="overflow-auto border border-neutral-800 rounded-lg">
                <table className="w-full text-sm">
                  <thead className="bg-neutral-800/50 text-neutral-400">
                    <tr>
                      <th className="text-left px-4 py-3">Time</th>
                      <th className="text-left px-4 py-3">Trigger</th>
                      <th className="text-left px-4 py-3">Risk Score</th>
                      <th className="text-left px-4 py-3">Strategy</th>
                      <th className="text-left px-4 py-3">Deployed</th>
                      <th className="text-left px-4 py-3">Reason</th>
                      <th className="text-left px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800">
                    {loadingStrategyHistory ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-6 text-neutral-400">Loading...</td>
                      </tr>
                    ) : strategyHistory.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-6 text-neutral-400">No strategy history recorded yet.</td>
                      </tr>
                    ) : (
                      strategyHistory.map((h) => {
                        const prevScore = h.previousStrategy?.riskScore;
                        const newScore = h.newStrategy?.riskScore;
                        const scoreChange = prevScore != null && newScore != null ? newScore - prevScore : null;
                        const scoreColor = scoreChange === null ? 'text-neutral-400' : 
                          scoreChange > 0 ? 'text-emerald-400' : 
                          scoreChange < 0 ? 'text-rose-400' : 'text-neutral-300';

                        return (
                          <tr key={h.id} className="hover:bg-neutral-800/30">
                            <td className="px-4 py-3 text-neutral-200 whitespace-nowrap">
                              {new Date(h.timestamp).toLocaleString()}
                            </td>
                            <td className="px-4 py-3">
                              <span className={`px-2 py-1 rounded text-xs font-medium ${
                                h.triggerType === 'every_8h' ? 'bg-blue-500/20 text-blue-400' :
                                h.triggerType === 'after_trade' ? 'bg-purple-500/20 text-purple-400' :
                                h.triggerType === 'manual' ? 'bg-yellow-500/20 text-yellow-400' :
                                h.triggerType === 'reassign' ? 'bg-cyan-500/20 text-cyan-400' :
                                'bg-neutral-500/20 text-neutral-400'
                              }`}>
                                {h.triggerType}
                              </span>
                            </td>
                            <td className={`px-4 py-3 font-mono ${scoreColor}`}>
                              {prevScore != null ? prevScore.toFixed(1) : '-'} → {newScore != null ? newScore.toFixed(1) : '-'}
                              {scoreChange !== null && scoreChange !== 0 && (
                                <span className="ml-1 text-xs">
                                  ({scoreChange > 0 ? '+' : ''}{scoreChange.toFixed(1)})
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-neutral-300 text-xs font-mono">
                              HA{h.newStrategy?.smoothingLength} | {h.newStrategy?.tfCombination} | {h.newStrategy?.slType}
                            </td>
                            <td className="px-4 py-3">
                              {h.status === 'failed' ? (
                                <span className="px-2 py-1 rounded text-xs font-medium bg-red-500/20 text-red-400">FAILED</span>
                              ) : h.deployed ? (
                                <span className="px-2 py-1 rounded text-xs font-medium bg-emerald-500/20 text-emerald-400">✓ YES</span>
                              ) : (
                                <span className="px-2 py-1 rounded text-xs font-medium bg-neutral-500/20 text-neutral-400">NO</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-neutral-400 text-xs max-w-[200px] truncate" title={h.reason}>
                              {h.reason || '-'}
                            </td>
                            <td className="px-4 py-3">
                              <button
                                onClick={() => { setSelectedHistoryEntry(h); setShowComparisonModal(true); }}
                                className="px-2 py-1 bg-neutral-700 hover:bg-neutral-600 text-white text-xs rounded transition-colors"
                              >
                                Compare
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Legacy Backtest History */}
            <div className="bg-neutral-900 rounded-lg p-6">
              <h3 className="text-lg font-semibold mb-4">Backtest Execution Log</h3>
              {backtestsError && (
                <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-red-400 text-sm mb-4">
                  {backtestsError}
                </div>
              )}
              <div className="overflow-auto border border-neutral-800 rounded-lg">
                <table className="w-full text-sm">
                  <thead className="bg-neutral-800/50 text-neutral-400">
                    <tr>
                      <th className="text-left px-4 py-3">Started</th>
                      <th className="text-left px-4 py-3">Trigger</th>
                      <th className="text-left px-4 py-3">Status</th>
                      <th className="text-left px-4 py-3">Attempts</th>
                      <th className="text-left px-4 py-3">Settings</th>
                      <th className="text-left px-4 py-3">Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800">
                    {loadingBacktests ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-neutral-400">Loading...</td>
                      </tr>
                    ) : backtestHistory.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-neutral-400">No backtests recorded.</td>
                      </tr>
                    ) : (
                      backtestHistory.map((h) => {
                        const oldS = h.oldSettings;
                        const newS = h.newSettings;
                        const chosen = newS || oldS;
                        const settingsText = chosen
                          ? `HA${chosen.smoothingLength} | MACD=${chosen.useMacdFilter ? 'ON' : 'OFF'} | TF=${chosen.tfCombination || '-'} | CI=${chosen.checkIntervalTf || '-'}`
                          : '-';

                        return (
                          <tr key={h.id} className="hover:bg-neutral-800/30">
                            <td className="px-4 py-3 text-neutral-200">
                              {new Date(h.startedAt).toLocaleString()}
                            </td>
                            <td className="px-4 py-3 text-neutral-300">{h.trigger}</td>
                            <td className={`px-4 py-3 font-medium ${h.status === 'SUCCESS' ? 'text-emerald-400' : 'text-rose-400'}`}>{h.status}</td>
                            <td className="px-4 py-3 text-neutral-300">{h.attempts}</td>
                            <td className="px-4 py-3 text-neutral-300">{settingsText}</td>
                            <td className="px-4 py-3 text-neutral-400">{h.error || '-'}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Strategy Switch Modal */}
      {showStrategySwitchModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-md w-full">
            <h4 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
              <Repeat size={20} />
              Change Strategy
            </h4>

            <div className="mb-4">
              <div className="text-sm text-neutral-400 mb-2">Current Strategy</div>
              <div className={`text-white font-medium flex items-center gap-2`}>
                <span>{STRATEGY_ICONS[soldier.strategyType]}</span>
                {STRATEGY_LABELS[soldier.strategyType]}
              </div>
            </div>

            <div className="mb-4">
              <div className="text-sm text-neutral-400 mb-2">Target Strategy</div>
              <select
                value={targetStrategy}
                onChange={(e) => setTargetStrategy(e.target.value as StrategyType)}
                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white"
              >
                {(['ma', 'confluence', 'trend-hunter'] as StrategyType[])
                  .filter(s => s !== soldier.strategyType)
                  .map(s => (
                    <option key={s} value={s}>{STRATEGY_ICONS[s]} {STRATEGY_LABELS[s]}</option>
                  ))
                }
              </select>
            </div>

            {soldier.position !== 'flat' && (
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 mb-4">
                <div className="flex items-center gap-2 text-red-400">
                  <AlertCircle size={16} />
                  <span className="text-sm font-medium">Position Open</span>
                </div>
                <p className="text-red-400/80 text-xs mt-1">
                  Existing positions must be closed before switching strategies.
                </p>
              </div>
            )}

            <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-lg p-3 mb-6">
              <p className="text-yellow-400 text-sm">
                ⚠️ Strategy-specific parameters will be reset. Capital, trade history, and performance metrics will be preserved.
              </p>
            </div>

            {saveError && (
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 mb-4 text-red-400 text-sm">
                {saveError}
              </div>
            )}

            <div className="flex justify-end gap-3">
              <button
                onClick={() => {
                  setShowStrategySwitchModal(false);
                  setSaveError(null);
                }}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
                disabled={switching}
              >
                Cancel
              </button>
              <button
                onClick={switchStrategy}
                disabled={switching || soldier.position !== 'flat'}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-neutral-600 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors flex items-center gap-2"
              >
                {switching ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Switching...
                  </>
                ) : (
                  'Switch Strategy'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reassign Confirm Modal */}
      {showReassignConfirm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-md">
            <h4 className="text-lg font-semibold text-white mb-4">Confirm Reassignment</h4>

            {soldier.position !== 'flat' ? (
              <p className="text-neutral-300 mb-6">
                This will <span className="text-orange-400 font-medium">close your current {soldier.position} position</span> at market price and reassign the soldier to <span className={`text-${strategyColor}-400 font-medium`}>{reassignSymbol}</span>.
              </p>
            ) : (
              <p className="text-neutral-300 mb-6">
                The soldier will be reassigned from <span className="text-white font-medium">{soldier.symbol}</span> to <span className={`text-${strategyColor}-400 font-medium`}>{reassignSymbol}</span>.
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
                className={`px-4 py-2 bg-${strategyColor}-600 hover:bg-${strategyColor}-500 text-white font-medium rounded-lg transition-colors flex items-center gap-2`}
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

      {/* Panic Exit Confirmation Modal */}
      {showPanicConfirm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-neutral-900 border border-red-500/50 rounded-xl p-6 max-w-md w-full">
            <h4 className="text-lg font-semibold text-red-400 mb-4 flex items-center gap-2">
              <XOctagon size={20} />
              Panic Exit Confirmation
            </h4>

            <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 mb-4">
              <p className="text-red-400 text-sm">
                This will immediately close all open positions at market price. This action cannot be undone.
              </p>
            </div>

            <div className="mb-4">
              <div className="text-sm text-neutral-400 mb-2">Current Position</div>
              <div className={`text-xl font-bold ${soldier.position === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                {soldier.position?.toUpperCase()} @ {formatPrice(soldier.entryPrice)}
              </div>
            </div>

            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowPanicConfirm(false)}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
                disabled={panicExiting}
              >
                Cancel
              </button>
              <button
                onClick={panicExit}
                disabled={panicExiting}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white font-medium rounded-lg transition-colors flex items-center gap-2"
              >
                {panicExiting ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Closing...
                  </>
                ) : (
                  <>
                    <XOctagon size={16} />
                    Close All Positions
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Soldier Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-md w-full">
            <h4 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
              <Trash2 size={20} className="text-red-400" />
              Delete Soldier
            </h4>

            <p className="text-neutral-300 mb-4">
              Are you sure you want to delete <span className="text-white font-medium">{soldier.name || soldier.symbol}</span>?
            </p>

            {soldier.position !== 'flat' && (
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 mb-4">
                <div className="flex items-center gap-2 text-red-400">
                  <AlertCircle size={16} />
                  <span className="text-sm font-medium">Warning: Active Position</span>
                </div>
                <p className="text-red-400/80 text-xs mt-1">
                  This soldier has an open {soldier.position} position. Deleting will close it at market price.
                </p>
              </div>
            )}

            <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-lg p-3 mb-6">
              <p className="text-yellow-400 text-sm">
                ⚠️ This action is permanent. All trade history and performance data will be lost.
              </p>
            </div>

            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                onClick={deleteSoldier}
                disabled={deleting}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white font-medium rounded-lg transition-colors flex items-center gap-2"
              >
                {deleting ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 size={16} />
                    Delete Soldier
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Strategy Comparison Modal */}
      {showComparisonModal && selectedHistoryEntry && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-4xl w-full max-h-[90vh] overflow-auto">
            <div className="flex items-center justify-between mb-6">
              <h4 className="text-lg font-semibold text-white">Strategy Comparison</h4>
              <button
                onClick={() => { setShowComparisonModal(false); setSelectedHistoryEntry(null); }}
                className="p-2 hover:bg-neutral-800 rounded-lg transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-6 mb-6">
              {/* Previous Strategy */}
              <div className="bg-neutral-800/50 rounded-lg p-4 border border-neutral-700">
                <h5 className="text-sm font-medium text-neutral-400 mb-3">Previous Strategy</h5>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Risk Score</span>
                    <span className="text-white font-mono">{selectedHistoryEntry.previousStrategy?.riskScore?.toFixed(1) || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Smoothing</span>
                    <span className="text-white font-mono">HA{selectedHistoryEntry.previousStrategy?.smoothingLength || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">MACD Filter</span>
                    <span className="text-white">{selectedHistoryEntry.previousStrategy?.useMacdFilter ? 'ON' : 'OFF'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Timeframes</span>
                    <span className="text-white font-mono">{selectedHistoryEntry.previousStrategy?.tfCombination || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Stop Loss</span>
                    <span className="text-white">{selectedHistoryEntry.previousStrategy?.slType || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Take Profit</span>
                    <span className="text-white">{selectedHistoryEntry.previousStrategy?.tpType || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Check Interval</span>
                    <span className="text-white">{selectedHistoryEntry.previousStrategy?.checkIntervalTf || '-'}</span>
                  </div>
                </div>
              </div>

              {/* New Strategy */}
              <div className={`rounded-lg p-4 border ${selectedHistoryEntry.deployed ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-neutral-800/50 border-neutral-700'}`}>
                <h5 className="text-sm font-medium text-neutral-400 mb-3 flex items-center gap-2">
                  New Strategy
                  {selectedHistoryEntry.deployed && <span className="text-emerald-400 text-xs">(DEPLOYED)</span>}
                </h5>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Risk Score</span>
                    <span className={`font-mono ${selectedHistoryEntry.deployed ? 'text-emerald-400' : 'text-white'}`}>
                      {selectedHistoryEntry.newStrategy?.riskScore?.toFixed(1) || '-'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Smoothing</span>
                    <span className="text-white font-mono">HA{selectedHistoryEntry.newStrategy?.smoothingLength || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">MACD Filter</span>
                    <span className="text-white">{selectedHistoryEntry.newStrategy?.useMacdFilter ? 'ON' : 'OFF'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Timeframes</span>
                    <span className="text-white font-mono">{selectedHistoryEntry.newStrategy?.tfCombination || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Stop Loss</span>
                    <span className="text-white">{selectedHistoryEntry.newStrategy?.slType || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Take Profit</span>
                    <span className="text-white">{selectedHistoryEntry.newStrategy?.tpType || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-400">Check Interval</span>
                    <span className="text-white">{selectedHistoryEntry.newStrategy?.checkIntervalTf || '-'}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Top 3 Results */}
            {selectedHistoryEntry.topResults && selectedHistoryEntry.topResults.length > 0 && (
              <div className="mb-6">
                <h5 className="text-sm font-medium text-neutral-400 mb-3">Top Backtest Results</h5>
                <div className="overflow-auto border border-neutral-800 rounded-lg">
                  <table className="w-full text-sm">
                    <thead className="bg-neutral-800/50 text-neutral-400">
                      <tr>
                        <th className="text-left px-3 py-2">Rank</th>
                        <th className="text-left px-3 py-2">Risk Score</th>
                        <th className="text-left px-3 py-2">ROI</th>
                        <th className="text-left px-3 py-2">Win Rate</th>
                        <th className="text-left px-3 py-2">Max DD</th>
                        <th className="text-left px-3 py-2">Strategy</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-800">
                      {selectedHistoryEntry.topResults.map((r: any, i: number) => (
                        <tr key={i} className={i === 0 ? 'bg-emerald-500/5' : ''}>
                          <td className="px-3 py-2 text-neutral-300">#{r.rank || i + 1}</td>
                          <td className="px-3 py-2 text-emerald-400 font-mono">{r.riskScore?.toFixed(1)}</td>
                          <td className="px-3 py-2 text-white">{r.roi}</td>
                          <td className="px-3 py-2 text-white">{r.winRate}</td>
                          <td className="px-3 py-2 text-rose-400">{r.maxDD}</td>
                          <td className="px-3 py-2 text-neutral-300 font-mono text-xs">
                            HA{r.smoothingLength} | {r.tfCombination} | {r.slType}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Decision Info */}
            <div className="bg-neutral-800/50 rounded-lg p-4 border border-neutral-700">
              <div className="grid grid-cols-3 gap-4 text-sm">
                <div>
                  <span className="text-neutral-400">Trigger</span>
                  <div className="text-white mt-1">{selectedHistoryEntry.triggerType}</div>
                </div>
                <div>
                  <span className="text-neutral-400">Status</span>
                  <div className={`mt-1 ${selectedHistoryEntry.status === 'success' ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {selectedHistoryEntry.status.toUpperCase()}
                  </div>
                </div>
                <div>
                  <span className="text-neutral-400">Deployed</span>
                  <div className={`mt-1 ${selectedHistoryEntry.deployed ? 'text-emerald-400' : 'text-neutral-400'}`}>
                    {selectedHistoryEntry.deployed ? 'YES' : 'NO'}
                  </div>
                </div>
              </div>
              {selectedHistoryEntry.reason && (
                <div className="mt-4 pt-4 border-t border-neutral-700">
                  <span className="text-neutral-400 text-sm">Reason</span>
                  <div className="text-white mt-1">{selectedHistoryEntry.reason}</div>
                </div>
              )}
            </div>

            <div className="flex justify-end mt-6">
              <button
                onClick={() => { setShowComparisonModal(false); setSelectedHistoryEntry(null); }}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default SoldierDetailsPage;
