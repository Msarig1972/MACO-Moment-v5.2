import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { 
  CheckCircle,
  XCircle,
  Settings,
  PlayCircle,
  Database,
  BarChart3,
  Target,
  RefreshCw,
  Play,
  Pause,
  Square,
  AlertTriangle,
  ArrowRightLeft,
  Trash2
} from 'lucide-react';
import { SoldierDetailPanel } from './SoldierDetailPanel';

interface CandleStatus {
  symbol: string;
  timeframes: {
    [key: string]: {
      count: number;
      sufficient: boolean;
      minRequired: number;
    };
  };
}

export const SignalEngineDashboard: React.FC = () => {
  // State Management - Sniper Mode
  const [futuresSymbols, setFuturesSymbols] = useState<string[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('');
  const [isLoadingSymbols, setIsLoadingSymbols] = useState(false);
  
  // Configuration State
  const [marketType, setMarketType] = useState<'futures' | 'spot' | 'usdc'>('futures');
  const [selectedTimeframes, setSelectedTimeframes] = useState<string[]>(['3m']);
  const [selectedMATypes, setSelectedMATypes] = useState<string[]>(['SMA', 'EMA', 'WMA', 'HMA']);
  const [selectedFastPeriods, setSelectedFastPeriods] = useState<number[]>([10, 20, 50]);
  const [selectedSlowPeriods, setSelectedSlowPeriods] = useState<number[]>([50, 100, 200]);
  const [direction, setDirection] = useState<'long' | 'short' | 'both'>('both');
  const [leverage, setLeverage] = useState(6);
  const [fees, setFees] = useState(0.1);
  const [slippage, setSlippage] = useState(0.05);
  const [backtestDays, setBacktestDays] = useState<number>(2);
  const [maxTradesPerDay, setMaxTradesPerDay] = useState<number>(6);
  
  // Candle Status & Data
  const [candleStatus, setCandleStatus] = useState<CandleStatus[]>([]);
  const [isVerifyingCandles, setIsVerifyingCandles] = useState(false);
  const [candleData, setCandleData] = useState<{
    symbol: string;
    timeframe: string;
    candles: Array<{
      id: number;
      timestamp: number;
      date: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    }>;
    required: number;
    fetched: number;
    status: string;
  } | null>(null);
  
  // Backtest State
  const [isBacktesting, setIsBacktesting] = useState(false);
  const [backtestProgress, setBacktestProgress] = useState(0);
  const [backtestResults, setBacktestResults] = useState<Record<string, any[]>>({});
  
  // Sniper Phase 1 Results
  const [sniperResults, setSniperResults] = useState<{
    symbol: string;
    timeframe: string;
    backtestDays: number;
    backtestStartTime: string;
    backtestEndTime: string;
    totalCombos: number;
    executionTimeMs: number;
    phase1Top50: Array<{
      rank: number;
      maType: string;
      fast: number;
      slow: number;
      netRoi: number;
      trades: number;
      winRate: number;
      maxDrawdown: number;
      profitFactor: number;
      sharpeRatio: number;
      tradesPerDay: number;
      tradeLog: any[];
    }>;
    maTypeStats?: Array<{
      type: string;
      testedCombos: number;
      bestRoi: number;
      bestCombo: string;
      inTop50: number;
    }>;
    // Final state for soldier continuity
    topComboFinalState?: {
      lastCandleTimestamp: number;
      lastCandleClose: number;
      lastFastMA: number;
      lastSlowMA: number;
      prevFastMA: number;
      prevSlowMA: number;
      position: 'flat' | 'long' | 'short';
      entryPrice: number | null;
      entryTime: number | null;
      equity: number;
      initialCapital: number;
      profitLocked: number;
      totalTrades: number;
      winningTrades: number;
      tradeLog: any[];
    };
  } | null>(null);
  
  // Phase 2 Sniper State
  const [isRunningPhase2, setIsRunningPhase2] = useState(false);
  const [phase2Progress, setPhase2Progress] = useState(0);
  const [phase2Results, setPhase2Results] = useState<{
    symbol: string;
    timeframe: string;
    backtestDays: number;
    phase2Champions: Array<{
      phase1Rank: number;
      maType: string;
      fast: number;
      slow: number;
      originalRoi: number;
      isOriginal: boolean;
      passedGates: boolean;
      selectedVariant: {
        variantId: number;
        useADX: boolean;
        slMultiplier: number;
        tpMultiplier: number;
        exitMode: string;
        netRoi: number;
        trades: number;
        winRate: number;
        maxDrawdown: number;
        profitFactor: number;
        sharpeRatio: number;
        tradesPerDay: number;
        gateResult: {
          overtradingPassed: boolean;
          tradesPerDay: number;
          stabilityPassed: boolean;
          stabilityRatio: number;
          subPeriodRois: number[];
        };
        passedAllGates: boolean;
        tradeLog: any[];
        equityCurve: any[];
      } | null;
    }>;
    allVariants?: Array<{
      phase1Rank: number;
      maType: string;
      fast: number;
      slow: number;
      originalRoi: number;
      variantId: number;
      useADX: boolean;
      adxThreshold: number;
      slMultiplier: number;
      tpMultiplier: number;
      exitMode: string;
      netRoi: number;
      trades: number;
      winRate: number;
      maxDrawdown: number;
      profitFactor: number;
      sharpeRatio: number;
      tradesPerDay: number;
      gateResult: {
        overtradingPassed: boolean;
        tradesPerDay: number;
        stabilityPassed: boolean;
        stabilityRatio: number;
        subPeriodRois: number[];
      };
      passedAllGates: boolean;
      tradeLog: any[];
      equityCurve: any[];
    }>;
    executionTimeMs: number;
  } | null>(null);
  const [championResults, setChampionResults] = useState<Record<string, any>>({});
  const [phase2Candidates, setPhase2Candidates] = useState<any[]>([]);
  const [phase2Page, setPhase2Page] = useState<{ total: number; limit: number; offset: number } | null>(null);
  const [riskScoreSortDesc, setRiskScoreSortDesc] = useState(true);
  const [accounts, setAccounts] = useState<Array<{ id: string; displayName?: string; name?: string; exchange: string }>>([]);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [deployTarget, setDeployTarget] = useState<{ symbol: string; champion: any } | null>(null);
  const [deployForm, setDeployForm] = useState<{ accountId: string; capital: number; leverage: number; goal: number; lockAfterGoal: boolean }>({ accountId: '', capital: 10000, leverage: 10, goal: 50000, lockAfterGoal: true });
  const [toast, setToast] = useState<string>('');
  
  // Manual Sniper Deploy Modal State
  const [manualDeployOpen, setManualDeployOpen] = useState(false);
  const [manualDeployForm, setManualDeployForm] = useState({
    // Soldier Identity (REQUIRED)
    name: '',
    // Core Settings
    symbol: '',
    // Market Type: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'
    marketType: 'Futures USD-M' as 'Futures USD-M' | 'Spot USDT' | 'Spot USDC',
    direction: 'both' as 'long' | 'short' | 'both',
    // MA Strategy (single select for manual deploy)
    maType: 'SMA' as 'SMA' | 'EMA' | 'WMA' | 'HMA',
    fast: 50,
    slow: 200,
    // Filters (optional)
    useADX: false,
    adxThreshold: 25,
    useATR: false,
    slMultiplier: 1.0,
    useTP: false,
    tpMultiplier: 2,
    exitMode: 'OCO_Plus_MA' as 'OCO_Only' | 'OCO_Plus_MA',
    // Account & Risk
    accountId: '',
    capital: 1000,
    leverage: 6,
    reinvestPct: 100,
    profitGoalValue: 200,
    profitGoalUnit: 'USDT' as 'USDT' | '%',
    // Execution Mode
    mode: 'live' as 'paper' | 'live',
    // AUTONOMOUS MODE: Auto-optimization settings
    autoOptimize: false,
    autoOptimizeBacktestDays: 2
  });
  
  // Helper: Check if current market type is Spot (long-only, no leverage)
  const isSpotMarket = manualDeployForm.marketType === 'Spot USDT' || manualDeployForm.marketType === 'Spot USDC';
  const [isDeployingSoldier, setIsDeployingSoldier] = useState(false);
  
  // Trade Log Entry Interface
  interface TradeLogEntry {
    id: string;
    timestamp: string;
    type: 'ENTRY' | 'EXIT' | 'REASSIGN';
    symbol: string;
    direction: 'LONG' | 'SHORT';
    entryPrice?: number;
    exitPrice?: number;
    size: number;
    fees: number;
    slippage: number;
    grossPnl: number;
    netPnl: number;
    strategySnapshot: {
      maType: string;
      fast: number;
      slow: number;
      useADX: boolean;
      adxThreshold?: number;
      useATR: boolean;
      slMultiplier?: number;
      useTP: boolean;
      tpMultiplier?: number;
    };
    note?: string; // e.g., "Reassigned from BTCUSDT → ETHUSDT"
  }

  // Signal Log Entry Interface - LIVE trading decision journal
  interface SignalLogEntry {
    timestamp: string;
    candleTimestamp: number;
    candleClose: number;
    symbol: string;
    position: 'flat' | 'long' | 'short';
    fastMA: number;
    slowMA: number;
    adxValue: number | null;
    adxThreshold: number | null;
    adxStatus: 'STRONG' | 'WEAK' | 'N/A';
    atrValue: number | null;
    slMultiplier: number | null;
    tpMultiplier: number | null;
    exitMode: string;
    directionFilter: 'long' | 'short' | 'both';
    signal: 'Long' | 'Short' | 'None';
    action: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_LONG' | 'EXIT_SHORT' | 'HOLD' | 'BLOCKED_DIRECTION' | 'BLOCKED_EXIT_ONLY' | 'BLOCKED_ADX';
    reason: string;
    activeStrategy: string;
    pendingStrategy?: string;
    capitalAllocated: number;
    leverage: number;
    positionSize: number;
    signalPrice: number;
    orderSubmitted: boolean;
    orderFilled: boolean;
    fillPrice?: number;
    slippagePercent?: number;
    source: 'LIVE' | 'PAPER';
  }

  // Deployed Soldiers State
  const [deployedSoldiers, setDeployedSoldiers] = useState<Array<{
    id: string;
    name: string; // Custom soldier name (required)
    symbol: string;
    maType: string;
    fast: number;
    slow: number;
    accountId: string;
    capital: number;
    initialCapital: number; // Original capital at deployment
    leverage: number;
    status: 'active' | 'paused' | 'exit_only' | 'stopped';
    mode: 'paper' | 'live';
    createdAt: string;
    currentPnl: number;
    equity: number;
    profitLocked: number;
    openPosition: { direction: 'LONG' | 'SHORT' | null; entryPrice: number | null; size: number | null; entryTime: string | null };
    lastSignalTime: string | null;
    pendingReconfigure: any | null; // Pending config change after exit
    pendingReassign: { // Queued coin/strategy change
      symbol: string;
      maType: string;
      fast: number;
      slow: number;
      useADX: boolean;
      adxThreshold: number;
      useATR: boolean;
      slMultiplier: number;
      useTP: boolean;
      tpMultiplier: number;
    } | null;
    strategy: any;
    tradeLog: TradeLogEntry[]; // Full trade history
    direction: 'long' | 'short' | 'both';
    useADX: boolean;
    adxThreshold: number;
    useATR: boolean;
    slMultiplier: number;
    useTP: boolean;
    tpMultiplier: number;
    exitMode: string;
    profitGoal: number;
    maxDrawdown: number; // Track max drawdown
    winRate: number; // Track win rate
    totalTrades: number;
    winningTrades: number;
    // Signal Log & Phase 1 enhancements
    signalLog: SignalLogEntry[];
    reinvestmentRate: number;
    lastReconfigTimestamp: number | null;
  }>>([]);

  // Soldier Detail Panel State
  const [selectedSoldier, setSelectedSoldier] = useState<string | null>(null);
  const [soldierDetailTab, setSoldierDetailTab] = useState<'overview' | 'configure' | 'performance' | 'tradelog' | 'reassign'>('overview');
  const [reconfigureModalOpen, setReconfigureModalOpen] = useState(false);
  const [reconfigureSoldier, setReconfigureSoldier] = useState<any | null>(null);
  const [reconfigureForm, setReconfigureForm] = useState<any>(null);
  
  // Delete Soldier Confirmation
  const [soldierToDelete, setSoldierToDelete] = useState<{ id: string; name: string; hasPosition: boolean } | null>(null);
  
  // Paper Trading Mode
  const [paperTradingMode, setPaperTradingMode] = useState(true);
  // Local tabs state (replaces shadcn Tabs)
  const [activeTab, setActiveTab] = useState<'market' | 'timeframes' | 'ma' | 'risk'>('market');

  // Available options
  const timeframes = ['3m', '5m', '15m', '30m', '1h', '4h'];
  const backtestDayOptions = [1, 2, 3, 7, 14, 21, 30];
  const maTypes = ['SMA', 'EMA', 'WMA', 'HMA'];
  const fastPeriods = [10, 20, 30, 40, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350];
  const slowPeriods = [50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350, 400, 450, 500, 550, 600, 650, 700, 750];

  // WebSocket ref for real-time signal log updates
  const socketRef = useRef<Socket | null>(null);

  // WebSocket connection for real-time signal log updates
  useEffect(() => {
    // Connect to the backend WebSocket server
    // Use relative path to go through Vite proxy, or direct connection in production
    const wsUrl = import.meta.env.DEV 
      ? window.location.origin  // In dev, Vite proxy handles /socket.io
      : window.location.origin.replace(':5173', ':9000');
    
    const socket = io(wsUrl, {
      transports: ['polling', 'websocket'],  // Start with polling, upgrade to websocket
      path: '/socket.io'
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      console.log('[WebSocket] Connected for real-time signal log updates');
    });

    // Listen for signal log updates
    socket.on('soldierSignalLogUpdate', (data: { soldierId: string; newEntry: SignalLogEntry }) => {
      console.log(`[WebSocket] Signal log update for ${data.soldierId.slice(-8)}:`, data.newEntry.action);
      
      // Update the soldier's signal log in state
      setDeployedSoldiers(prev => prev.map(soldier => {
        if (soldier.id === data.soldierId) {
          const updatedSignalLog = [...soldier.signalLog, data.newEntry];
          // Enforce rolling buffer limit (5000 entries max)
          const trimmedLog = updatedSignalLog.length > 5000 
            ? updatedSignalLog.slice(-5000) 
            : updatedSignalLog;
          return { ...soldier, signalLog: trimmedLog };
        }
        return soldier;
      }));
    });

    // Listen for autonomous re-optimization events
    socket.on('soldierReoptimized', (data: {
      soldierId: string;
      symbol: string;
      oldStrategy: string;
      newStrategy: string;
      isSameStrategy: boolean;
      roi: number;
      combosEvaluated: number;
      executionTimeMs: number;
      reoptimizeCount: number;
      strategyConfig: any;
    }) => {
      console.log(`🔄 [WebSocket] Soldier re-optimized: ${data.soldierId.slice(-8)} | ${data.oldStrategy} → ${data.newStrategy}`);
      
      // Update the soldier's strategy in state
      setDeployedSoldiers(prev => prev.map(soldier => {
        if (soldier.id === data.soldierId) {
          return {
            ...soldier,
            // Update strategy fields
            maType: data.strategyConfig.maType,
            fast: data.strategyConfig.fast,
            slow: data.strategyConfig.slow,
            useADX: data.strategyConfig.useADX,
            adxThreshold: data.strategyConfig.adxThreshold,
            useATR: data.strategyConfig.useATR,
            slMultiplier: data.strategyConfig.slMultiplier,
            useTP: data.strategyConfig.useTP,
            tpMultiplier: data.strategyConfig.tpMultiplier,
            exitMode: data.strategyConfig.exitMode,
            strategy: data.strategyConfig,
            // Update re-optimization tracking
            reoptimizeCount: data.reoptimizeCount,
            lastReoptimizeTimestamp: Date.now()
          };
        }
        return soldier;
      }));
      
      // Show toast notification
      setToast(`🔄 ${data.symbol} re-optimized: ${data.newStrategy} (ROI: ${data.roi.toFixed(2)}%)`);
      setTimeout(() => setToast(''), 5000);
    });

    socket.on('disconnect', () => {
      console.log('[WebSocket] Disconnected');
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  // "All" toggle helpers
  const toggleAllMATypes = () => {
    if (selectedMATypes.length === maTypes.length) {
      setSelectedMATypes([]);
    } else {
      setSelectedMATypes([...maTypes]);
    }
  };

  const toggleAllFastPeriods = () => {
    if (selectedFastPeriods.length === fastPeriods.length) {
      setSelectedFastPeriods([]);
    } else {
      setSelectedFastPeriods([...fastPeriods]);
    }
  };

  const toggleAllSlowPeriods = () => {
    if (selectedSlowPeriods.length === slowPeriods.length) {
      setSelectedSlowPeriods([]);
    } else {
      setSelectedSlowPeriods([...slowPeriods]);
    }
  };

  // Derived UI helpers (memoized and declared before any usage)
  const validPairCount = useMemo(() => {
    return selectedFastPeriods.reduce(
      (acc, f) => acc + selectedSlowPeriods.filter(s => f < s).length,
      0
    );
  }, [selectedFastPeriods, selectedSlowPeriods]);

  const combosCount = useMemo(() => {
    return validPairCount * selectedMATypes.length * selectedTimeframes.length;
  }, [validPairCount, selectedMATypes, selectedTimeframes]);

  const hasInvalidMASelection = useMemo(() => {
    return selectedFastPeriods.some(f => selectedSlowPeriods.some(s => f >= s));
  }, [selectedFastPeriods, selectedSlowPeriods]);

  const isDeployValid = useMemo(() => {
    if (!deployModalOpen) return false;
    const lev = Number(deployForm.leverage);
    return (
      deployForm.accountId &&
      deployForm.capital > 0 &&
      lev >= 1 && lev <= 50
    );
  }, [deployModalOpen, deployForm]);

  // Generate suggested soldier name based on account and existing soldiers
  const suggestSoldierName = useCallback((accountId: string) => {
    const account = accounts.find(a => a.id === accountId);
    const accountName = (account?.displayName || account?.name || 'SOL')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .toUpperCase()
      .substring(0, 15);
    
    // Count existing soldiers for this account
    const existingCount = deployedSoldiers.filter(s => s.accountId === accountId).length;
    const nextNum = existingCount + 1;
    
    return `${accountName}_SOL${nextNum}`;
  }, [accounts, deployedSoldiers]);

  // Manual Soldier Deploy Validation (no modal dependency)
  const isManualDeployValid = useMemo(() => {
    const f = manualDeployForm;
    
    // Individual validation checks for detailed debugging
    const checks = {
      nameValid: !!f.name && f.name.trim().length > 0,
      symbolValid: !!f.symbol && f.symbol.length > 0,
      maTypeValid: !!f.maType,
      fastValid: f.fast > 0,
      slowValid: f.slow > 0,
      fastLessThanSlow: f.fast < f.slow,
      accountValid: !!f.accountId && f.accountId.length > 0 && f.accountId !== '0' && f.accountId !== 'undefined',
      capitalValid: f.capital > 0,
      leverageValid: f.leverage >= 1 && f.leverage <= 50,
      profitGoalValid: f.profitGoalValue > 0
    };
    
    const valid = Object.values(checks).every(Boolean);
    
    // Debug log for validation issues - always log when modal is open
    if (manualDeployOpen) {
      console.log('[Deploy Validation] Checking form validity...');
      console.log('[Deploy Validation] accountId value:', JSON.stringify(f.accountId), 'type:', typeof f.accountId);
      console.log('[Deploy Validation] Available accounts:', accounts.length, accounts.map(a => ({ id: a.id, name: a.displayName })));
      
      const failedChecks = Object.entries(checks)
        .filter(([_, passed]) => !passed)
        .map(([name]) => name);
      
      if (failedChecks.length > 0) {
        console.log('[Deploy Validation] ❌ Failed checks:', failedChecks.join(', '));
        console.log('[Deploy Validation] Form values:', {
          symbol: f.symbol,
          maType: f.maType,
          fast: f.fast,
          slow: f.slow,
          accountId: f.accountId,
          capital: f.capital,
          leverage: f.leverage,
          profitGoalValue: f.profitGoalValue
        });
      } else {
        console.log('[Deploy Validation] ✅ All checks passed - Deploy button should be enabled');
      }
      
      console.log('[Deploy Validation] isValid:', valid);
    }
    
    return valid;
  }, [manualDeployForm, manualDeployOpen, accounts]);

  // Reload accounts from localStorage (call this when modal opens)
  const reloadAccountsFromStorage = useCallback(() => {
    const STORAGE_KEY = 'accountConfig.json';
    try {
      const localData = localStorage.getItem(STORAGE_KEY);
      if (localData) {
        const parsed = JSON.parse(localData);
        const localAccounts = Array.isArray(parsed?.accounts) ? parsed.accounts : Array.isArray(parsed) ? parsed : [];
        
        const validAccounts = localAccounts.filter((acc: any) => {
          const hasId = acc.id && acc.id !== '0' && acc.id !== 0;
          const hasExchange = !!acc.exchange;
          return hasId && hasExchange;
        });
        
        if (validAccounts.length > 0) {
          console.log('[Accounts] Reloaded from localStorage:', validAccounts.length, 'accounts');
          setAccounts(validAccounts);
          return validAccounts;
        }
      }
    } catch (e) {
      console.warn('[Accounts] Failed to reload from localStorage:', e);
    }
    return accounts;
  }, [accounts]);

  // Open Manual Deploy Modal
  const openManualDeploy = useCallback(() => {
    // Reload accounts from localStorage in case user added one in Accounts tab
    const currentAccounts = reloadAccountsFromStorage();
    
    // Auto-select account if only one exists
    const autoAccountId = currentAccounts.length === 1 ? currentAccounts[0].id : '';
    
    // Suggest a name based on account
    const suggestedName = autoAccountId ? suggestSoldierName(autoAccountId) : '';
    
    setManualDeployForm(prev => ({
      ...prev,
      name: prev.name || suggestedName, // Suggest name if not already set
      symbol: selectedSymbol || futuresSymbols[0] || '',
      leverage: leverage,
      direction: direction,
      accountId: prev.accountId || autoAccountId, // Auto-select if not already set
    }));
    setManualDeployOpen(true);
    
    // Log accounts status when modal opens
    console.log(`[Deploy Modal] Opening with ${currentAccounts.length} accounts available:`, 
      currentAccounts.map((a: any) => ({ id: a.id, name: a.displayName || a.name || a.id }))
    );
    if (currentAccounts.length === 0) {
      console.error('[Deploy Modal] ❌ NO ACCOUNTS CONFIGURED! Add accounts via Accounts tab');
    } else if (currentAccounts.length === 1) {
      console.log(`[Deploy Modal] Auto-selecting single account: ${currentAccounts[0].displayName || currentAccounts[0].id}`);
      console.log(`[Deploy Modal] Suggested soldier name: ${suggestedName}`);
    }
  }, [selectedSymbol, futuresSymbols, leverage, direction, reloadAccountsFromStorage, suggestSoldierName]);

  // Transform backtest TradeRecord to frontend TradeLogEntry format
  // IMPORTANT: Backtest returns are NATIVE (unleveraged) - must multiply by leverage
  const transformBacktestTradeLog = (rawTrades: any[], symbol: string, capital: number, leverage: number, strategy: any) => {
    if (!rawTrades || rawTrades.length === 0) return [];
    
    const effectiveLeverage = leverage > 0 ? leverage : 1;
    
    return rawTrades.map((t: any, idx: number) => {
      // Calculate dollar P&L from percentage with leverage
      // Formula: leveragedPnl = nativeReturnPercent * leverage * capital
      const capitalBase = capital > 0 ? capital : 1000;
      const nativeNetPct = t.netPnlPercent ?? t.netPnl ?? 0;
      const nativeGrossPct = t.grossPnlPercent ?? t.grossPnl ?? 0;
      const nativeFeePct = t.feesPercent ?? t.fees ?? 0;
      const nativeSlippagePct = t.slippagePercent ?? 0;
      
      // Apply leverage to get actual dollar P&L
      const netPnlDollar = (nativeNetPct / 100) * effectiveLeverage * capitalBase;
      const grossPnlDollar = (nativeGrossPct / 100) * effectiveLeverage * capitalBase;
      const feesDollar = (nativeFeePct / 100) * effectiveLeverage * capitalBase;
      const slippageDollar = (nativeSlippagePct / 100) * effectiveLeverage * capitalBase;
      
      // Safely create timestamp
      let timestamp: string;
      if (t.exitTime && typeof t.exitTime === 'string') {
        timestamp = t.exitTime;
      } else if (t.entryTime && typeof t.entryTime === 'string') {
        timestamp = t.entryTime;
      } else if (t.exitTimestamp || t.entryTimestamp) {
        try {
          timestamp = new Date(t.exitTimestamp || t.entryTimestamp).toISOString();
        } catch {
          timestamp = new Date().toISOString();
        }
      } else {
        timestamp = new Date().toISOString();
      }
      
      return {
        id: String(t.id ?? idx + 1),
        timestamp,
        type: 'EXIT' as const,
        symbol: symbol,
        direction: (t.direction?.toUpperCase() || 'LONG') as 'LONG' | 'SHORT',
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        size: capitalBase * effectiveLeverage, // Leveraged position size
        fees: feesDollar,
        slippage: slippageDollar,
        grossPnl: grossPnlDollar,
        netPnl: netPnlDollar,
        strategySnapshot: {
          maType: strategy?.maType || 'SMA',
          fast: strategy?.fast || 50,
          slow: strategy?.slow || 200,
          useADX: strategy?.useADX ?? false,
          adxThreshold: strategy?.adxThreshold,
          useATR: strategy?.useATR ?? false,
          slMultiplier: strategy?.slMultiplier,
          useTP: strategy?.useTP ?? false,
          tpMultiplier: strategy?.tpMultiplier
        },
        note: t.exitReason || t.note || ''
      };
    });
  };

  // Deploy Manual Soldier
  const deployManualSoldier = useCallback(async () => {
    if (!isManualDeployValid) return;
    
    setIsDeployingSoldier(true);
    try {
      const f = manualDeployForm;
      
      // Reinvestment Logic Validation
      if (f.reinvestPct > 0) {
        console.log(`💰 [Reinvestment] Reinvestment enabled at ${f.reinvestPct}%`);
        console.log(`💰 [Reinvestment] Will apply ${f.reinvestPct}% of NET P&L (after fees) to increase position size`);
        console.log(`💰 [Reinvestment] Initial capital: $${f.capital} | Profit goal: ${f.profitGoalValue} ${f.profitGoalUnit}`);
        
        if (f.reinvestPct === 100) {
          console.warn('⚠️ [Reinvestment] Full compound mode (100%) - equity will grow/shrink with each trade');
        }
        
        // Validate profit goal makes sense with reinvestment
        if (f.profitGoalUnit === 'USDT' && f.profitGoalValue <= f.capital * (f.reinvestPct / 100)) {
          console.warn(`⚠️ [Reinvestment] Profit goal ($${f.profitGoalValue}) may be reached quickly with ${f.reinvestPct}% reinvestment`);
        }
      } else {
        console.log('💰 [Reinvestment] Fixed capital mode (0% reinvestment) - position size stays constant');
      }
      
      // Check if we can pass backtest trade log for this strategy
      // Searches Phase 2 results first, then Phase 1 results
      let backtestFinalState = null;
      
      // First, try to find matching strategy in Phase 2 results
      if (phase2Results && phase2Results.symbol === f.symbol) {
        // Search in allVariants (all tested Phase 2 combinations)
        const matchingVariant = phase2Results.allVariants?.find(v =>
          v.maType === f.maType &&
          v.fast === f.fast &&
          v.slow === f.slow &&
          v.useADX === f.useADX &&
          v.slMultiplier === (f.useATR ? f.slMultiplier : null) &&
          v.tpMultiplier === (f.useTP ? f.tpMultiplier : null)
        );
        
        if (matchingVariant && matchingVariant.tradeLog?.length > 0) {
          backtestFinalState = {
            tradeLog: matchingVariant.tradeLog,
            totalTrades: matchingVariant.trades,
            winningTrades: Math.round(matchingVariant.trades * (matchingVariant.winRate / 100)),
            equity: 1 + (matchingVariant.netRoi / 100),
            position: 'flat' as const,
            entryPrice: null,
            entryTime: null,
            isBacktest: true
          };
          console.log('🔗 [State Continuity] Found Phase 2 variant match:', {
            strategy: `${matchingVariant.maType} ${matchingVariant.fast}/${matchingVariant.slow}`,
            trades: matchingVariant.trades,
            roi: matchingVariant.netRoi.toFixed(2) + '%'
          });
        } else {
          // Try Phase 2 champions (selected best variants)
          const matchingChampion = phase2Results.phase2Champions?.find(c =>
            c.maType === f.maType &&
            c.fast === f.fast &&
            c.slow === f.slow &&
            c.selectedVariant
          );
          
          if (matchingChampion?.selectedVariant?.tradeLog?.length > 0) {
            const v = matchingChampion.selectedVariant;
            backtestFinalState = {
              tradeLog: v.tradeLog,
              totalTrades: v.trades,
              winningTrades: Math.round(v.trades * (v.winRate / 100)),
              equity: 1 + (v.netRoi / 100),
              position: 'flat' as const,
              entryPrice: null,
              entryTime: null,
              isBacktest: true
            };
            console.log('🔗 [State Continuity] Found Phase 2 champion match:', {
              strategy: `${matchingChampion.maType} ${matchingChampion.fast}/${matchingChampion.slow}`,
              trades: v.trades,
              roi: v.netRoi.toFixed(2) + '%'
            });
          }
        }
      }
      
      // Fall back to Phase 1 results if no Phase 2 match
      if (!backtestFinalState && sniperResults && sniperResults.symbol === f.symbol) {
        const matchingPhase1 = sniperResults.phase1Top50?.find(p =>
          p.maType === f.maType &&
          p.fast === f.fast &&
          p.slow === f.slow
        );
        
        if (matchingPhase1 && matchingPhase1.tradeLog?.length > 0) {
          backtestFinalState = {
            tradeLog: matchingPhase1.tradeLog,
            totalTrades: matchingPhase1.trades,
            winningTrades: Math.round(matchingPhase1.trades * (matchingPhase1.winRate / 100)),
            equity: 1 + (matchingPhase1.netRoi / 100),
            position: 'flat' as const,
            entryPrice: null,
            entryTime: null,
            isBacktest: true
          };
          console.log('🔗 [State Continuity] Found Phase 1 match:', {
            strategy: `${matchingPhase1.maType} ${matchingPhase1.fast}/${matchingPhase1.slow}`,
            trades: matchingPhase1.trades,
            roi: matchingPhase1.netRoi.toFixed(2) + '%'
          });
        }
        
        // Also check topComboFinalState for the #1 combo (has full state)
        if (!backtestFinalState && sniperResults.topComboFinalState) {
          const topCombo = sniperResults.phase1Top50[0];
          if (topCombo && topCombo.maType === f.maType && topCombo.fast === f.fast && topCombo.slow === f.slow) {
            backtestFinalState = sniperResults.topComboFinalState;
            const lastCandleStr = backtestFinalState.lastCandleTimestamp 
              ? new Date(backtestFinalState.lastCandleTimestamp).toISOString() 
              : 'N/A';
            console.log('🔗 [State Continuity] Using top combo full state:', {
              lastCandle: lastCandleStr,
              position: backtestFinalState.position,
              trades: backtestFinalState.totalTrades
            });
          }
        }
      }
      
      if (!backtestFinalState) {
        console.log('⚠️ [State Continuity] No backtest match found - soldier will start fresh');
      }
      
      // Enforce Spot market constraints: leverage=1, direction=long only
      const isSpotDeploy = f.marketType === 'Spot USDT' || f.marketType === 'Spot USDC';
      const effectiveLeverage = isSpotDeploy ? 1 : f.leverage;
      const effectiveDirection = isSpotDeploy ? 'long' : f.direction;
      
      const soldierConfig = {
        name: f.name.trim(),
        symbol: f.symbol,
        marketType: f.marketType, // 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'
        timeframe: '3m',
        direction: effectiveDirection,
        strategy: {
          maType: f.maType,
          fast: f.fast,
          slow: f.slow,
          useADX: f.useADX,
          adxThreshold: f.useADX ? f.adxThreshold : null,
          useATR: f.useATR,
          slMultiplier: f.useATR ? f.slMultiplier : null,
          useTP: f.useTP,
          tpMultiplier: f.useTP ? f.tpMultiplier : null,
          exitMode: (f.useATR || f.useTP) ? f.exitMode : 'MA_Cross'
        },
        accountId: f.accountId,
        capital: f.capital,
        leverage: effectiveLeverage,
        reinvestmentRate: f.reinvestPct / 100,  // Convert % to decimal (100 → 1.0)
        profitGoal: { value: f.profitGoalValue, unit: f.profitGoalUnit },
        mode: f.mode,
        // AUTONOMOUS MODE: Auto-optimization settings
        autoOptimize: f.autoOptimize,
        autoOptimizeBacktestDays: f.autoOptimizeBacktestDays,
        // Pass backtest final state for soldier continuity
        backtestFinalState
      };
      
      if (isSpotDeploy) {
        console.log(`🔶 [SPOT] Deploying ${f.marketType} soldier: leverage=1, direction=long only`);
      }

      console.log('🚀 Deploying Manual Soldier:', soldierConfig);
      
      const res = await fetch('/api/soldiers/manual-deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(soldierConfig)
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(errorText);
      }

      const result = await res.json();
      
      // Add to deployed soldiers list with all fields
      // Hydrate from backtest state if available
      const bfs = backtestFinalState;
      const newSoldier = {
        id: result.soldierId,
        name: f.name.trim(), // Custom soldier name
        symbol: f.symbol,
        maType: f.maType,
        fast: f.fast,
        slow: f.slow,
        accountId: f.accountId,
        capital: f.capital,
        initialCapital: f.capital, // Track original capital
        leverage: f.leverage,
        status: 'active' as const,
        mode: f.mode,
        createdAt: new Date().toISOString(),
        // Hydrate from backtest state if available
        currentPnl: bfs?.equity && bfs?.initialCapital ? (bfs.equity - bfs.initialCapital) * f.capital : 0,
        equity: bfs?.equity ? bfs.equity * f.capital : f.capital,
        profitLocked: bfs?.profitLocked ? bfs.profitLocked * f.capital : 0,
        openPosition: bfs && bfs.position !== 'flat' ? { 
          direction: (bfs.position === 'long' ? 'LONG' : 'SHORT') as 'LONG' | 'SHORT' | null, 
          entryPrice: bfs.entryPrice, 
          size: null, 
          entryTime: bfs.entryTime ? new Date(bfs.entryTime).toISOString() : null 
        } : { direction: null as 'LONG' | 'SHORT' | null, entryPrice: null, size: null, entryTime: null },
        lastSignalTime: bfs?.lastCandleTimestamp ? new Date(bfs.lastCandleTimestamp).toISOString() : null,
        lastProcessedCandleTimestamp: bfs?.lastCandleTimestamp || null,
        pendingReconfigure: null,
        pendingReassign: null, // No pending reassignment
        strategy: soldierConfig.strategy,
        // Transform backtest trade log to frontend format (with correct $ values, timestamps, leverage)
        tradeLog: bfs?.tradeLog 
          ? transformBacktestTradeLog(bfs.tradeLog, f.symbol, f.capital, f.leverage, soldierConfig.strategy)
          : [],
        direction: f.direction,
        useADX: f.useADX,
        adxThreshold: f.adxThreshold,
        useATR: f.useATR,
        slMultiplier: f.slMultiplier,
        useTP: f.useTP,
        tpMultiplier: f.tpMultiplier,
        exitMode: f.exitMode,
        profitGoal: f.profitGoalValue,
        maxDrawdown: 0,
        winRate: bfs && bfs.totalTrades > 0 ? (bfs.winningTrades / bfs.totalTrades) * 100 : 0,
        totalTrades: bfs?.totalTrades || 0,
        winningTrades: bfs?.winningTrades || 0,
        // Signal Log & Phase 1 enhancements
        signalLog: [],
        reinvestmentRate: f.reinvestPct / 100,  // Use actual value from form
        lastReconfigTimestamp: null,
        // AUTONOMOUS MODE: Auto-optimization settings
        autoOptimize: f.autoOptimize,
        autoOptimizeBacktestDays: f.autoOptimizeBacktestDays,
        reoptimizeCount: 0,
        lastReoptimizeTimestamp: null
      };
      setDeployedSoldiers(prev => [...prev, newSoldier]);
      
      // Reset name for next deployment
      setManualDeployForm(prev => ({ ...prev, name: '' }));
      setManualDeployOpen(false);
      setToast(`✅ ${f.name} deployed: ${f.symbol} ${f.maType} ${f.fast}/${f.slow} (${f.mode})`);
      setTimeout(() => setToast(''), 5000);
      console.log('✅ Soldier deployed:', f.name, result);
    } catch (error: any) {
      console.error('❌ Deploy failed:', error);
      setToast(`❌ Deploy failed: ${error.message}`);
      setTimeout(() => setToast(''), 5000);
    } finally {
      setIsDeployingSoldier(false);
    }
  }, [isManualDeployValid, manualDeployForm]);

  const openDeployFor = useCallback((symbol: string, champion: any) => {
    setDeployTarget({ symbol, champion });
    setDeployForm(prev => ({ ...prev, leverage, capital: 10000, goal: 50000, lockAfterGoal: true }));
    setDeployModalOpen(true);
  }, [leverage]);

  // Soldier Lifecycle: Pause
  const pauseSoldier = useCallback(async (soldierId: string) => {
    setDeployedSoldiers(prev => prev.map(s => 
      s.id === soldierId ? { ...s, status: 'paused' as const } : s
    ));
    setToast(`⏸️ Soldier paused: ${soldierId}`);
    setTimeout(() => setToast(''), 3000);
    // TODO: Call backend to persist pause state
  }, []);

  // Soldier Lifecycle: Resume
  const resumeSoldier = useCallback(async (soldierId: string) => {
    setDeployedSoldiers(prev => prev.map(s => 
      s.id === soldierId ? { ...s, status: 'active' as const } : s
    ));
    setToast(`▶️ Soldier resumed: ${soldierId}`);
    setTimeout(() => setToast(''), 3000);
  }, []);

  // Soldier Lifecycle: Stop (permanently)
  const stopSoldier = useCallback(async (soldierId: string) => {
    setDeployedSoldiers(prev => prev.map(s => 
      s.id === soldierId ? { ...s, status: 'stopped' as const } : s
    ));
    setToast(`🛑 Soldier stopped: ${soldierId}`);
    setTimeout(() => setToast(''), 3000);
  }, []);

  // Soldier Lifecycle: Request Delete (shows confirmation)
  const requestDeleteSoldier = useCallback((soldier: any) => {
    setSoldierToDelete({
      id: soldier.id,
      name: soldier.name || `Soldier ${soldier.id.slice(0, 8)}`,
      hasPosition: !!soldier.openPosition?.direction
    });
  }, []);

  // Soldier Lifecycle: Confirm Delete
  const confirmDeleteSoldier = useCallback(async () => {
    if (!soldierToDelete) return;
    
    const { id, name } = soldierToDelete;
    
    try {
      // Stop soldier first if running
      const soldier = deployedSoldiers.find(s => s.id === id);
      if (soldier && soldier.status !== 'stopped') {
        console.log(`[Delete] Stopping soldier ${id} before deletion`);
      }
      
      // Remove from localStorage via backend
      const res = await fetch(`/api/soldiers/${id}`, {
        method: 'DELETE'
      });
      
      if (!res.ok) {
        // If backend delete fails, still remove from UI (might be a test soldier)
        console.warn(`[Delete] Backend delete failed for ${id}, removing from UI only`);
      }
      
      // Remove from UI state
      setDeployedSoldiers(prev => prev.filter(s => s.id !== id));
      
      // Clear selected soldier if it was deleted
      if (selectedSoldier === id) {
        setSelectedSoldier(null);
      }
      
      setToast(`🗑️ Soldier deleted: ${name}`);
      setTimeout(() => setToast(''), 3000);
      console.log(`[Delete] Soldier ${id} (${name}) deleted successfully`);
    } catch (error) {
      console.error('[Delete] Error:', error);
      // Still remove from UI even if backend fails
      setDeployedSoldiers(prev => prev.filter(s => s.id !== id));
      setToast(`🗑️ Soldier removed from UI: ${name}`);
      setTimeout(() => setToast(''), 3000);
    } finally {
      setSoldierToDelete(null);
    }
  }, [soldierToDelete, deployedSoldiers, selectedSoldier]);

  // Soldier Lifecycle: CloseOperationOnly (exit-only mode)
  // Does NOT close position immediately - waits for strategy exit signal
  const closeOperationOnly = useCallback(async (soldierId: string) => {
    setDeployedSoldiers(prev => prev.map(s => 
      s.id === soldierId ? { ...s, status: 'exit_only' as const } : s
    ));
    setToast(`🎯 Soldier set to Exit-Only: Will close on next exit signal, then stop trading this coin`);
    setTimeout(() => setToast(''), 5000);
    // TODO: Call backend to set exit-only mode
  }, []);

  // Soldier Lifecycle: Open Reconfigure Modal
  const openReconfigure = useCallback((soldier: any) => {
    setReconfigureSoldier(soldier);
    setReconfigureForm({
      symbol: soldier.symbol,
      maType: soldier.maType,
      fast: soldier.fast,
      slow: soldier.slow,
      direction: soldier.strategy?.direction || 'both',
      useADX: soldier.strategy?.useADX || false,
      adxThreshold: soldier.strategy?.adxThreshold || 25,
      useATR: soldier.strategy?.useATR || false,
      slMultiplier: soldier.strategy?.slMultiplier || 1.0,
      useTP: soldier.strategy?.useTP || false,
      tpMultiplier: soldier.strategy?.tpMultiplier || 2,
      exitMode: soldier.strategy?.exitMode || 'OCO_Plus_MA',
      capital: soldier.capital,
      leverage: soldier.leverage,
      reinvestPct: soldier.strategy?.reinvestPct || 100,
      profitGoalValue: soldier.strategy?.profitGoal?.value || 200,
      profitGoalUnit: soldier.strategy?.profitGoal?.unit || 'USDT'
    });
    setReconfigureModalOpen(true);
  }, []);

  // Soldier Lifecycle: Apply Reconfigure
  // Changes take effect ONLY after current position exits
  const applyReconfigure = useCallback(async () => {
    if (!reconfigureSoldier || !reconfigureForm) return;
    
    const newConfig = {
      symbol: reconfigureForm.symbol,
      maType: reconfigureForm.maType,
      fast: reconfigureForm.fast,
      slow: reconfigureForm.slow,
      strategy: {
        maType: reconfigureForm.maType,
        fast: reconfigureForm.fast,
        slow: reconfigureForm.slow,
        useADX: reconfigureForm.useADX,
        adxThreshold: reconfigureForm.adxThreshold,
        useATR: reconfigureForm.useATR,
        slMultiplier: reconfigureForm.slMultiplier,
        useTP: reconfigureForm.useTP,
        tpMultiplier: reconfigureForm.tpMultiplier,
        exitMode: reconfigureForm.exitMode,
        direction: reconfigureForm.direction
      },
      capital: reconfigureForm.capital,
      leverage: reconfigureForm.leverage
    };

    // If soldier has open position, set as pending reconfigure
    const soldier = deployedSoldiers.find(s => s.id === reconfigureSoldier.id);
    if (soldier?.openPosition?.direction) {
      // Has open position - schedule reconfigure after exit
      setDeployedSoldiers(prev => prev.map(s => 
        s.id === reconfigureSoldier.id 
          ? { ...s, pendingReconfigure: newConfig, status: 'exit_only' as const }
          : s
      ));
      setToast(`📋 Reconfigure scheduled: Will apply after current position closes`);
    } else {
      // No open position - apply immediately
      setDeployedSoldiers(prev => prev.map(s => 
        s.id === reconfigureSoldier.id 
          ? { 
              ...s, 
              ...newConfig,
              pendingReconfigure: null 
            }
          : s
      ));
      setToast(`✅ Soldier reconfigured: ${newConfig.symbol} ${newConfig.maType} ${newConfig.fast}/${newConfig.slow}`);
    }
    
    setReconfigureModalOpen(false);
    setTimeout(() => setToast(''), 5000);
  }, [reconfigureSoldier, reconfigureForm, deployedSoldiers]);

  // Update soldier (from detail panel)
  const updateSoldier = useCallback((soldierId: string, updates: Partial<typeof deployedSoldiers[0]>) => {
    const soldier = deployedSoldiers.find(s => s.id === soldierId);
    
    // Check if this is a strategy reconfiguration (not just queued, but immediate)
    const isStrategyChange = !updates.pendingReconfigure && (
      updates.maType !== undefined || 
      updates.fast !== undefined || 
      updates.slow !== undefined ||
      updates.symbol !== undefined
    );
    
    // Create RECONFIG log entry if strategy changed
    let reconfigLogEntry = null;
    if (isStrategyChange && soldier) {
      const newStrategy = {
        maType: updates.maType ?? soldier.maType,
        fast: updates.fast ?? soldier.fast,
        slow: updates.slow ?? soldier.slow,
        useADX: updates.useADX ?? soldier.useADX,
        adxThreshold: updates.adxThreshold ?? soldier.adxThreshold,
        useATR: updates.useATR ?? soldier.useATR,
        slMultiplier: updates.slMultiplier ?? soldier.slMultiplier,
        useTP: updates.useTP ?? soldier.useTP,
        tpMultiplier: updates.tpMultiplier ?? soldier.tpMultiplier
      };
      
      reconfigLogEntry = {
        id: `reconfig_${Date.now()}`,
        timestamp: new Date().toISOString(),
        type: 'RECONFIG' as const,
        symbol: updates.symbol ?? soldier.symbol,
        direction: 'LONG' as const, // placeholder
        size: 0,
        fees: 0,
        slippage: 0,
        grossPnl: 0,
        netPnl: 0,
        isBacktest: false,
        strategySnapshot: newStrategy,
        note: `Changed from ${soldier.maType} ${soldier.fast}/${soldier.slow} → ${newStrategy.maType} ${newStrategy.fast}/${newStrategy.slow}`
      };
    }
    
    setDeployedSoldiers(prev => prev.map(s => {
      if (s.id !== soldierId) return s;
      const updated = { ...s, ...updates };
      // Add reconfig entry to trade log if applicable
      if (reconfigLogEntry) {
        updated.tradeLog = [...(s.tradeLog || []), reconfigLogEntry];
      }
      return updated;
    }));
    
    if (updates.pendingReconfigure) {
      setToast(`📋 ${soldier?.name || soldierId}: Config changes queued for after exit`);
    } else if (isStrategyChange) {
      setToast(`🔄 ${soldier?.name || soldierId}: Strategy reconfigured`);
    } else {
      setToast(`✅ ${soldier?.name || soldierId}: Updated successfully`);
    }
    setTimeout(() => setToast(''), 4000);
  }, [deployedSoldiers]);

  // Reassign soldier (queue new coin/strategy for after exit) - WITH AUTO-BACKTEST
  const reassignSoldier = useCallback(async (soldierId: string, reassignConfig: typeof deployedSoldiers[0]['pendingReassign']) => {
    const soldier = deployedSoldiers.find(s => s.id === soldierId);
    if (!soldier || !reassignConfig) return;
    
    // Step 1: Run Phase 1+2 backtest on new coin to find optimal strategy
    setToast(`🔍 ${soldier.name}: Running backtest on ${reassignConfig.symbol}...`);
    
    try {
      // Phase 1: Find best MA combo
      const phase1Res = await fetch('/api/backtest/phase1-sniper', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: reassignConfig.symbol,
          timeframe: '3m',
          marketType: 'futures',
          backtestDays: (soldier as any).autoOptimizeBacktestDays || 2,
          maTypes: ['SMA', 'EMA'],
          fastPeriods: [10, 20, 30, 50, 75, 100, 150, 200],
          slowPeriods: [50, 75, 100, 150, 200, 250, 300, 400, 500],
          fees: 0.04,
          slippage: 0.02,
          direction: 'both'
        })
      });
      
      let optimizedConfig = { ...reassignConfig };
      
      if (phase1Res.ok) {
        const phase1Data = await phase1Res.json();
        const topResult = phase1Data.results?.[0];
        
        if (topResult) {
          // Phase 2: Optimize risk settings
          const phase2Res = await fetch('/api/backtest/phase2', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              symbol: reassignConfig.symbol,
              phase1Results: [topResult],
              backtestDays: (soldier as any).autoOptimizeBacktestDays || 2,
              maxTradesPerDay: 6,
              stabilityThreshold: 0.3
            })
          });
          
          if (phase2Res.ok) {
            const phase2Data = await phase2Res.json();
            const champion = phase2Data.champions?.[0];
            
            if (champion && champion.deployable) {
              // Use champion's optimized settings
              optimizedConfig = {
                symbol: reassignConfig.symbol,
                maType: champion.maType || topResult.maType,
                fast: champion.fast || topResult.fast,
                slow: champion.slow || topResult.slow,
                useADX: champion.useADX ?? reassignConfig.useADX,
                adxThreshold: champion.adxThreshold ?? reassignConfig.adxThreshold,
                useATR: champion.useATR ?? reassignConfig.useATR,
                slMultiplier: champion.slMultiplier ?? reassignConfig.slMultiplier,
                useTP: champion.useTP ?? reassignConfig.useTP,
                tpMultiplier: champion.tpMultiplier ?? reassignConfig.tpMultiplier
              };
              setToast(`✅ Backtest complete: ${optimizedConfig.maType} ${optimizedConfig.fast}/${optimizedConfig.slow} (ROI: ${(champion.roi || topResult.roi || 0).toFixed(1)}%)`);
            } else {
              // Phase 2 didn't find deployable champion, use Phase 1 result
              optimizedConfig = {
                ...reassignConfig,
                maType: topResult.maType,
                fast: topResult.fast,
                slow: topResult.slow
              };
              setToast(`⚠️ Using Phase 1 result: ${optimizedConfig.maType} ${optimizedConfig.fast}/${optimizedConfig.slow}`);
            }
          } else {
            // Phase 2 failed, use Phase 1 result
            optimizedConfig = {
              ...reassignConfig,
              maType: topResult.maType,
              fast: topResult.fast,
              slow: topResult.slow
            };
          }
        }
      } else {
        // Phase 1 failed, use user-provided config
        console.warn('Phase 1 backtest failed, using user-provided config');
        setToast(`⚠️ Backtest failed, using manual settings`);
      }
      
      // Step 2: Apply reassignment with optimized config
      if (soldier.openPosition?.direction) {
        // Has open position - queue reassignment with optimized settings
        setDeployedSoldiers(prev => prev.map(s => 
          s.id === soldierId ? { ...s, pendingReassign: optimizedConfig, status: 'exit_only' as const } : s
        ));
        setToast(`🔄 ${soldier.name}: Reassignment to ${optimizedConfig.symbol} queued (${optimizedConfig.maType} ${optimizedConfig.fast}/${optimizedConfig.slow})`);
      } else {
        // No open position - apply immediately with optimized settings
        const reassignLogEntry = {
          id: `reassign_${Date.now()}`,
          timestamp: new Date().toISOString(),
          type: 'REASSIGN' as const,
          symbol: optimizedConfig.symbol,
          direction: 'LONG' as const,
          size: 0,
          fees: 0,
          slippage: 0,
          grossPnl: 0,
          netPnl: 0,
          isBacktest: false,
          strategySnapshot: {
            maType: optimizedConfig.maType,
            fast: optimizedConfig.fast,
            slow: optimizedConfig.slow,
            useADX: optimizedConfig.useADX,
            adxThreshold: optimizedConfig.adxThreshold,
            useATR: optimizedConfig.useATR,
            slMultiplier: optimizedConfig.slMultiplier,
            useTP: optimizedConfig.useTP,
            tpMultiplier: optimizedConfig.tpMultiplier
          },
          note: `Switched from ${soldier.symbol} → ${optimizedConfig.symbol} (auto-optimized)`
        };
        
        setDeployedSoldiers(prev => prev.map(s => 
          s.id === soldierId ? { 
            ...s, 
            symbol: optimizedConfig.symbol,
            maType: optimizedConfig.maType,
            fast: optimizedConfig.fast,
            slow: optimizedConfig.slow,
            useADX: optimizedConfig.useADX,
            adxThreshold: optimizedConfig.adxThreshold,
            useATR: optimizedConfig.useATR,
            slMultiplier: optimizedConfig.slMultiplier,
            useTP: optimizedConfig.useTP,
            tpMultiplier: optimizedConfig.tpMultiplier,
            pendingReassign: null,
            tradeLog: [...s.tradeLog, reassignLogEntry]
          } : s
        ));
        setToast(`✅ ${soldier.name}: Reassigned to ${optimizedConfig.symbol} (${optimizedConfig.maType} ${optimizedConfig.fast}/${optimizedConfig.slow})`);
      }
    } catch (error) {
      console.error('Reassignment backtest error:', error);
      setToast(`❌ Backtest failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    
    setTimeout(() => setToast(''), 8000);
  }, [deployedSoldiers]);

  // Load deployed soldiers from backend on mount
  useEffect(() => {
    const loadSoldiers = async () => {
      try {
        const res = await fetch('/api/soldiers/list');
        if (res.ok) {
          const data = await res.json();
          if (data.soldiers && Array.isArray(data.soldiers)) {
            setDeployedSoldiers(data.soldiers);
          }
        }
      } catch (e) {
        console.log('No soldiers loaded (endpoint may not exist yet)');
      }
    };
    loadSoldiers();
  }, []);

  useEffect(() => {
    const fetchAccounts = async () => {
      try {
        console.log('[Accounts] Loading accounts...');
        
        // First try localStorage (where AccountManager saves accounts)
        const STORAGE_KEY = 'accountConfig.json';
        let accountList: any[] = [];
        
        try {
          const localData = localStorage.getItem(STORAGE_KEY);
          if (localData) {
            const parsed = JSON.parse(localData);
            const localAccounts = Array.isArray(parsed?.accounts) ? parsed.accounts : Array.isArray(parsed) ? parsed : [];
            console.log('[Accounts] Found in localStorage:', localAccounts.length, 'accounts');
            accountList = localAccounts;
          }
        } catch (e) {
          console.warn('[Accounts] Failed to parse localStorage:', e);
        }
        
        // If no localStorage accounts, try API (use /config endpoint for proper fields)
        if (accountList.length === 0) {
          console.log('[Accounts] No localStorage accounts, fetching from /api/accounts/config...');
          const res = await fetch('/api/accounts/config');
          if (res.ok) {
            const data = await res.json();
            console.log('[Accounts] API response:', JSON.stringify(data, null, 2));
            accountList = data.accounts || [];
          } else {
            console.error('[Accounts] API fetch failed:', res.status, res.statusText);
          }
        }
        
        // Validate each account has required fields
        const validAccounts = accountList.filter((acc: any) => {
          const hasId = acc.id && acc.id !== '0' && acc.id !== 0;
          const hasExchange = !!acc.exchange;
          if (!hasId || !hasExchange) {
            console.warn('[Accounts] Invalid account skipped:', acc);
          }
          return hasId && hasExchange;
        });
        
        console.log(`[Accounts] ✅ Loaded ${validAccounts.length} valid accounts:`);
        validAccounts.forEach((acc: any) => {
          console.log(`  - ${acc.displayName || acc.name || acc.id} (id: "${acc.id}", exchange: ${acc.exchange})`);
        });
        
        setAccounts(validAccounts);
        
        if (validAccounts.length === 0) {
          console.warn('[Accounts] ⚠️ No valid accounts found!');
          console.warn('[Accounts] Add accounts via the Accounts tab or config/accountConfig.json');
        }
      } catch (err) {
        console.error('[Accounts] Error loading accounts:', err);
      }
    };
    fetchAccounts();
    
    // Also listen for localStorage changes (when user adds account in Accounts tab)
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'accountConfig.json') {
        console.log('[Accounts] localStorage changed, reloading accounts...');
        fetchAccounts();
      }
    };
    window.addEventListener('storage', handleStorageChange);
    
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  // Fetch Symbols based on Market Type (Futures, Spot USDT, Spot USDC)
  const fetchSymbols = useCallback(async () => {
    setIsLoadingSymbols(true);
    try {
      let endpoint = '/api/symbols/futures';
      let marketLabel = 'Binance USD-M Futures';
      
      // Determine endpoint based on marketType
      if (marketType === 'spot') {
        endpoint = '/api/symbols/spot?quote=USDT';
        marketLabel = 'Binance Spot USDT';
      } else if (marketType === 'usdc') {
        endpoint = '/api/symbols/spot?quote=USDC';
        marketLabel = 'Binance Spot USDC';
      }
      
      const response = await fetch(endpoint);
      
      if (response.ok) {
        const data = await response.json();
        const symbols = data.symbols || [];
        setFuturesSymbols(symbols);
        console.log(`📊 Fetched ${symbols.length} ${marketLabel} symbols`);
        
        // Auto-select first symbol if none selected or current symbol not in new list
        if (symbols.length > 0 && (!selectedSymbol || !symbols.includes(selectedSymbol))) {
          setSelectedSymbol(symbols[0]);
        }
      } else {
        console.error(`Failed to fetch ${marketLabel} symbols:`, await response.text());
        setFuturesSymbols([]);
      }
    } catch (error) {
      console.error('Failed to fetch symbols:', error);
      setFuturesSymbols([]);
    } finally {
      setIsLoadingSymbols(false);
    }
  }, [marketType, selectedSymbol]);

  // Verify Candle Data - Fetch live candles from Binance Kline API
  const verifyCandles = useCallback(async () => {
    if (!selectedSymbol) {
      setCandleStatus([]);
      setCandleData(null);
      return;
    }

    setIsVerifyingCandles(true);
    setCandleData(null);
    
    try {
      // Get max slow period from selected periods
      const maxSlowPeriod = Math.max(...selectedSlowPeriods, 750);
      
      // ====== DIAGNOSTIC: Log what we're sending to API ======
      const payload = {
        symbol: selectedSymbol,
        timeframe: selectedTimeframes[0] || '3m',
        marketType,
        backtestDays,
        maxSlowPeriod
      };
      console.log('\n========== FRONTEND REQUEST DIAGNOSTIC ==========');
      console.log('📤 SENDING TO API:');
      console.log(`   symbol: ${payload.symbol}`);
      console.log(`   timeframe: ${payload.timeframe}`);
      console.log(`   marketType: ${payload.marketType}`);
      console.log(`   backtestDays: ${payload.backtestDays}`);
      console.log(`   maxSlowPeriod: ${payload.maxSlowPeriod}`);
      console.log(`   Full payload: ${JSON.stringify(payload)}`);
      console.log('=================================================\n');
      
      const response = await fetch('/api/candles/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (response.ok) {
        const data = await response.json();
        
        // ====== DIAGNOSTIC: Log what we received from API ======
        console.log('\n========== FRONTEND CANDLE DIAGNOSTIC ==========');
        console.log('📥 API RESPONSE RECEIVED:');
        console.log(`   Symbol: ${data.symbol}`);
        console.log(`   Timeframe: ${data.timeframe}`);
        console.log(`   Required: ${data.required}`);
        console.log(`   Fetched: ${data.fetched}`);
        console.log(`   Status: ${data.status}`);
        console.log(`   Candles array length: ${data.candles?.length}`);
        if (data.candles && data.candles.length > 0) {
          console.log(`   FIRST candle: ID=${data.candles[0].id}, Date=${data.candles[0].date}`);
          console.log(`   LAST candle: ID=${data.candles[data.candles.length-1].id}, Date=${data.candles[data.candles.length-1].date}`);
        }
        console.log('=================================================\n');
        
        // Store full candle data
        setCandleData(data);
        
        // Also update legacy status format for backwards compatibility
        setCandleStatus([{
          symbol: data.symbol,
          timeframes: {
            [data.timeframe]: {
              count: data.fetched,
              sufficient: data.status === 'sufficient',
              minRequired: data.required
            }
          }
        }]);
        
        console.log(
          `📊 Candle verification: ${data.fetched}/${data.required} (${data.status})`
        );
      } else {
        console.error('Candle verification failed:', await response.text());
        setCandleStatus([]);
        setCandleData(null);
      }
    } catch (error) {
      console.error('Failed to verify candles:', error);
      setCandleStatus([]);
      setCandleData(null);
    } finally {
      setIsVerifyingCandles(false);
    }
  }, [selectedSymbol, selectedTimeframes, marketType, backtestDays, selectedSlowPeriods]);

  // Run Phase 1 Backtest (Sniper Mode) - Single symbol with exact time anchor
  const runPhase1Backtest = useCallback(async () => {
    if (!selectedSymbol) {
      console.warn('No symbol selected. Please select a coin first.');
      return;
    }

    // Filter valid MA combinations (fast < slow)
    const validFastPeriods = selectedFastPeriods.filter(fast => 
      selectedSlowPeriods.some(slow => fast < slow)
    );
    const validSlowPeriods = selectedSlowPeriods.filter(slow =>
      selectedFastPeriods.some(fast => fast < slow)
    );

    if (validFastPeriods.length === 0 || validSlowPeriods.length === 0) {
      console.error('No valid MA combinations (Fast must be < Slow)');
      return;
    }

    setIsBacktesting(true);
    setBacktestProgress(10);
    setSniperResults(null);
    
    try {
      console.log('🎯 Starting Sniper Phase 1 Backtest:', {
        symbol: selectedSymbol,
        timeframe: selectedTimeframes[0] || '3m',
        maTypes: selectedMATypes,
        fastPeriods: validFastPeriods,
        slowPeriods: validSlowPeriods,
        backtestDays,
        fees,
        slippage,
        direction
      });

      setBacktestProgress(20);

      // Don't send candle data - backend will fetch it (avoids payload size issues)
      // The backend has more efficient candle fetching with proper pagination
      const requestBody = {
        symbol: selectedSymbol,
        timeframe: selectedTimeframes[0] || '3m',
        marketType,
        backtestDays,
        maTypes: selectedMATypes,
        fastPeriods: validFastPeriods,
        slowPeriods: validSlowPeriods,
        fees,
        slippage,
        direction,
        candles: [] // Let backend fetch candles - avoids PayloadTooLargeError
      };
      
      console.log('📊 [DEBUG] Request body:', requestBody);

      // Call the Sniper Phase 1 API
      const response = await fetch('/api/backtest/phase1-sniper', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
      });

      setBacktestProgress(70);

      console.log('📊 [DEBUG] Response status:', response.status, response.statusText);
      
      if (!response.ok) {
        const errorText = await response.text();
        console.error('Sniper backtest API failed:', errorText);
        throw new Error(`Backtest failed: ${errorText}`);
      }

      const responseText = await response.text();
      console.log('📊 [DEBUG] Response text length:', responseText.length);
      
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        console.error('❌ [DEBUG] Failed to parse JSON:', parseError);
        console.error('❌ [DEBUG] Raw response:', responseText.substring(0, 500));
        throw parseError;
      }
      
      console.log('📊 [DEBUG] Raw backtest response:', data);
      console.log('📊 [DEBUG] phase1Top50 count:', data?.phase1Top50?.length);
      
      setBacktestProgress(90);

      // Store sniper results
      setSniperResults(data);
      console.log('📊 [DEBUG] setSniperResults called with:', data?.symbol, data?.totalCombos, 'combos');
      
      // Log summary and show toast
      if (data.phase1Top50 && data.phase1Top50.length > 0) {
        const best = data.phase1Top50[0];
        console.log(
          `✅ Sniper Backtest Complete: ${data.totalCombos} combos tested in ${data.executionTimeMs}ms\n` +
          `🏆 Best: ${best.maType} ${best.fast}/${best.slow} → ROI: ${best.netRoi.toFixed(2)}%, ` +
          `Win Rate: ${best.winRate.toFixed(1)}%, Trades: ${best.trades}`
        );
        setToast(`✅ Backtest complete: ${data.totalCombos} combos tested, Best ROI: ${best.netRoi.toFixed(2)}%`);
        setTimeout(() => setToast(''), 5000);
      } else {
        console.warn('⚠️ Backtest returned 0 results');
        setToast('⚠️ Backtest returned no results');
        setTimeout(() => setToast(''), 5000);
      }
      
      setBacktestProgress(100);
      
    } catch (error) {
      console.error('❌ Sniper backtest failed:', error);
      setSniperResults(null);
    } finally {
      setIsBacktesting(false);
    }
  }, [
    selectedSymbol, 
    selectedMATypes, 
    selectedFastPeriods, 
    selectedSlowPeriods, 
    selectedTimeframes,
    backtestDays,
    fees,
    slippage,
    marketType,
    direction
  ]);

  // View Details - Opens trade log in new tab
  const viewTradeDetails = useCallback((combo: any) => {
    const tradeRows = (combo.tradeLog || []).map((t: any) => 
      `<tr>
        <td>${t.id}</td>
        <td class="${t.direction}">${t.direction.toUpperCase()}</td>
        <td>${t.entryTime}</td>
        <td>${t.entryPrice.toFixed(6)}</td>
        <td>${t.exitTime}</td>
        <td>${t.exitPrice.toFixed(6)}</td>
        <td class="${t.grossPnlPercent >= 0 ? 'profit' : 'loss'}">${t.grossPnlPercent.toFixed(4)}%</td>
        <td>${t.feesPercent.toFixed(4)}%</td>
        <td class="${t.netPnlPercent >= 0 ? 'profit' : 'loss'}">${t.netPnlPercent.toFixed(4)}%</td>
        <td>${t.exitReason}</td>
      </tr>`
    ).join('');

    const detailsHtml = `<!DOCTYPE html>
<html>
<head>
  <title>Trade Details - ${combo.maType} ${combo.fast}/${combo.slow}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #1a1a2e; color: #eee; padding: 20px; }
    h1 { color: #00d4ff; }
    .summary { background: #16213e; padding: 15px; border-radius: 8px; margin-bottom: 20px; }
    .summary-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px; }
    .metric { text-align: center; }
    .metric-value { font-size: 24px; font-weight: bold; color: #00d4ff; }
    .metric-label { font-size: 12px; color: #888; }
    table { width: 100%; border-collapse: collapse; margin-top: 20px; }
    th, td { padding: 10px; text-align: left; border-bottom: 1px solid #333; }
    th { background: #16213e; color: #00d4ff; position: sticky; top: 0; }
    tr:hover { background: #16213e; }
    .profit { color: #00ff88; }
    .loss { color: #ff4444; }
    .long { color: #00d4ff; }
    .short { color: #ff8800; }
  </style>
</head>
<body>
  <h1>Trade Details: ${combo.maType} ${combo.fast}/${combo.slow}</h1>
  
  <div class="summary">
    <div class="summary-grid">
      <div class="metric">
        <div class="metric-value ${combo.netRoi >= 0 ? 'profit' : 'loss'}">${combo.netRoi.toFixed(2)}%</div>
        <div class="metric-label">Net ROI</div>
      </div>
      <div class="metric">
        <div class="metric-value">${combo.trades}</div>
        <div class="metric-label">Total Trades</div>
      </div>
      <div class="metric">
        <div class="metric-value">${combo.winRate.toFixed(1)}%</div>
        <div class="metric-label">Win Rate</div>
      </div>
      <div class="metric">
        <div class="metric-value">${combo.maxDrawdown.toFixed(2)}%</div>
        <div class="metric-label">Max Drawdown</div>
      </div>
      <div class="metric">
        <div class="metric-value">${combo.profitFactor.toFixed(2)}</div>
        <div class="metric-label">Profit Factor</div>
      </div>
      <div class="metric">
        <div class="metric-value">${combo.sharpeRatio.toFixed(2)}</div>
        <div class="metric-label">Sharpe Ratio</div>
      </div>
      <div class="metric">
        <div class="metric-value">${combo.tradesPerDay.toFixed(2)}</div>
        <div class="metric-label">Trades/Day</div>
      </div>
    </div>
  </div>

  <h2>Trade Log (${combo.tradeLog?.length || 0} trades)</h2>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Direction</th>
        <th>Entry Time</th>
        <th>Entry Price</th>
        <th>Exit Time</th>
        <th>Exit Price</th>
        <th>Gross P&L</th>
        <th>Fees</th>
        <th>Net P&L</th>
        <th>Exit Reason</th>
      </tr>
    </thead>
    <tbody>${tradeRows}</tbody>
  </table>
</body>
</html>`;
    
    const blob = new Blob([detailsHtml], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  }, []);

  // Run Phase 2 Risk Refinement
  const runPhase2Optimization = useCallback(async () => {
    if (Object.keys(backtestResults).length === 0) {
      console.warn('No Phase 1 results available. Please run Phase 1 first.');
      return;
    }

    setIsRunningPhase2(true);
    setPhase2Progress(10);

    try {
      console.log('🚀 Starting Phase 2 risk refinement...');
      
      setPhase2Progress(30);

      // Call Phase 2 API
      const response = await fetch('/api/backtest/phase2?limit=25&offset=0', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phase1Results: backtestResults,
          maxTradesPerDay,
          backtestDays,
          stabilityThreshold: 0.3,
          fees,
          slippage
        })
      });

      setPhase2Progress(70);

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Phase 2 API failed:', errorText);
        throw new Error(`Phase 2 failed: ${errorText}`);
      }

      const data = await response.json();
      setPhase2Progress(90);

      const champions = data.champions || {};
      const candidates = data.candidates || [];
      const page = data.page || null;
      
      // Log champion summary
      for (const [symbol, champion] of Object.entries(champions) as [string, any][]) {
        console.log(
          `🏆 ${symbol} Champion: ${champion.combo.maType} ${champion.combo.fast}/${champion.combo.slow} @ ${champion.combo.timeframe}\n` +
          `   Risk Config: SL=${champion.riskConfig.slMultiplier}x ATR, TP=${champion.riskConfig.tpMultiplier}x SL, ${champion.riskConfig.exitMode}\n` +
          `   ROI: ${champion.netRoi.toFixed(2)}%, Win Rate: ${(champion.winRate * 100).toFixed(1)}%\n` +
          `   Guards: Overtrading=${champion.passesOvertrading ? '✅' : '❌'} (${champion.tradesPerDay.toFixed(1)} TPD), ` +
          `Stability=${champion.passesStability ? '✅' : '❌'} (${champion.stabilityRatio.toFixed(2)})`
        );
      }

      setChampionResults(champions);
      setPhase2Candidates(candidates);
      setPhase2Page(page);
      setPhase2Progress(100);
      
      console.log('✅ Phase 2 optimization complete');
    } catch (error) {
      console.error('❌ Phase 2 failed:', error);
      setChampionResults({});
      setPhase2Candidates([]);
      setPhase2Page(null);
    } finally {
      setIsRunningPhase2(false);
    }
  }, [backtestResults, maxTradesPerDay, backtestDays, fees, slippage]);

  const sortedPhase2Candidates = useMemo(() => {
    const items = Array.isArray(phase2Candidates) ? [...phase2Candidates] : [];
    items.sort((a, b) => {
      const av = a?.riskScore?.finalScore ?? 0;
      const bv = b?.riskScore?.finalScore ?? 0;
      return riskScoreSortDesc ? (bv - av) : (av - bv);
    });
    return items;
  }, [phase2Candidates, riskScoreSortDesc]);

  // Run Phase 2 Sniper - Risk & Performance Refinement
  const runPhase2Sniper = useCallback(async () => {
    if (!sniperResults || sniperResults.phase1Top50.length === 0) {
      console.warn('No Phase 1 Sniper results available. Please run Phase 1 first.');
      setToast('⚠️ Run Phase 1 first');
      setTimeout(() => setToast(''), 3000);
      return;
    }

    setIsRunningPhase2(true);
    setPhase2Progress(10);
    setPhase2Results(null);

    try {
      console.log('🚀 Starting Phase 2 Sniper refinement for top 5 combos...');
      
      // Get top 5 from Phase 1 results
      const phase1Top5 = sniperResults.phase1Top50.slice(0, 5);
      
      console.log('📊 Top 5 combos for Phase 2:', phase1Top5.map(c => 
        `${c.maType} ${c.fast}/${c.slow} (${c.netRoi.toFixed(2)}%)`
      ));

      setPhase2Progress(20);

      // Call Phase 2 Sniper API - backend will fetch candles
      const response = await fetch('/api/backtest/phase2-sniper', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: sniperResults.symbol, // Use symbol from Phase 1 results
          timeframe: sniperResults.timeframe || selectedTimeframes[0] || '3m',
          marketType,
          backtestDays,
          fees,
          slippage,
          overtradingThreshold: maxTradesPerDay,
          direction,
          phase1Top5,
          candles: [] // Let backend fetch candles (avoids payload size issues)
        })
      });

      setPhase2Progress(70);

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Phase 2 Sniper API failed:', errorText);
        throw new Error(`Phase 2 failed: ${errorText}`);
      }

      const data = await response.json();
      setPhase2Progress(90);

      // Log champion summary
      console.log(`✅ Phase 2 complete in ${data.executionTimeMs}ms`);
      for (const champion of data.phase2Champions) {
        const v = champion.selectedVariant;
        if (v) {
          const filtersUsed = champion.isOriginal 
            ? 'None (Original)' 
            : `ADX=${v.useADX}, SL=${v.slMultiplier}x, TP=${v.tpMultiplier}x, ${v.exitMode}`;
          console.log(
            `🏆 Phase 1 Rank #${champion.phase1Rank}: ${champion.maType} ${champion.fast}/${champion.slow}\n` +
            `   Filters: ${filtersUsed}\n` +
            `   ROI: ${v.netRoi.toFixed(2)}% (original: ${champion.originalRoi.toFixed(2)}%)\n` +
            `   Gates: ${champion.passedGates ? '✅ PASSED' : '❌ FAILED'}`
          );
        }
      }

      setPhase2Results(data);
      setPhase2Progress(100);
      
      // Show success toast
      const passedCount = data.phase2Champions.filter((c: any) => c.passedGates).length;
      setToast(`✅ Phase 2 complete: ${passedCount}/${data.phase2Champions.length} combos passed gates`);
      setTimeout(() => setToast(''), 5000);
      
    } catch (error: any) {
      console.error('❌ Phase 2 Sniper failed:', error);
      setPhase2Results(null);
      setToast(`❌ Phase 2 failed: ${error.message || 'Unknown error'}`);
      setTimeout(() => setToast(''), 5000);
    } finally {
      setIsRunningPhase2(false);
    }
  }, [sniperResults, selectedTimeframes, marketType, backtestDays, fees, slippage, maxTradesPerDay, direction]);

  // View Phase 2 Champion Details
  const viewPhase2Details = useCallback((champion: any) => {
    const v = champion.selectedVariant;
    if (!v) return;

    const filtersUsed = champion.isOriginal 
      ? 'None (Original MA Crossover)' 
      : `ADX Filter: ${v.useADX ? 'ON (>=25)' : 'OFF'}, SL: ${v.slMultiplier}x ATR, TP: ${v.tpMultiplier}x SL, Exit: ${v.exitMode}`;

    // Build enhanced trade rows with ATR/ADX/SL/TP transparency (ASCII-safe)
    const fmt = (val: any, d = 4) => (val == null || isNaN(val)) ? '-' : Number(val).toFixed(d);
    const tradeRows = (v.tradeLog || []).map((t: any) => {
      const blocked = t.wasBlocked === true;
      const adxIcon = t.adxPassed === true ? 'Y' : t.adxPassed === false ? 'N' : '-';
      const hypo = blocked && t.hypotheticalPnl != null ? `${fmt(t.hypotheticalPnl,2)}%` : '-';
      const saved = blocked && t.hypotheticalPnl < 0 ? 'SAVED' : (blocked && t.hypotheticalPnl > 0 ? 'MISSED' : '-');
      return `<tr class="${blocked ? 'blocked-row' : ''}">
        <td>${t.id}</td><td class="${blocked ? 'blocked' : 'taken'}">${blocked ? 'BLOCKED' : 'TAKEN'}</td>
        <td class="${t.direction === 'LONG' ? 'long' : 'short'}">${t.direction || '-'}</td>
        <td>${t.entryTime || '-'}</td><td>${fmt(t.entryPrice)}</td><td>${fmt(t.exitPrice)}</td>
        <td class="${(t.netPnlPercent||0) >= 0 ? 'positive' : 'negative'}">${fmt(t.netPnlPercent,2)}%</td>
        <td>${t.exitReason || '-'}</td><td>${fmt(t.entryATR,6)}</td>
        <td>${fmt(t.slPrice)}</td><td>${fmt(t.tpPrice)}</td>
        <td>${fmt(t.exitDistanceToSL,2)}%</td><td>${fmt(t.exitDistanceToTP,2)}%</td>
        <td>${fmt(t.entryADX,1)}</td><td>${adxIcon}</td>
        <td class="${blocked ? 'blocked' : ''}">${blocked ? 'Yes' : 'No'}</td>
        <td>${t.blockReason || '-'}</td><td>${hypo}</td><td class="${blocked && t.hypotheticalPnl < 0 ? 'saved' : ''}">${saved}</td>
      </tr>`;
    }).join('');

    const detailsHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
  <title>Phase 2 Champion Details - ${champion.maType} ${champion.fast}/${champion.slow}</title>
  <style>
    body { font-family: Arial, sans-serif; background: #1a1a2e; color: #eee; padding: 20px; }
    h1 { color: #4ade80; }
    h2 { color: #60a5fa; margin-top: 30px; }
    .summary { background: #16213e; padding: 15px; border-radius: 8px; margin-bottom: 20px; }
    .summary-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px; }
    .metric { text-align: center; }
    .metric-value { font-size: 1.5rem; font-weight: bold; color: #4ade80; }
    .metric-label { font-size: 0.75rem; color: #888; }
    .filters { background: #0f3460; padding: 10px; border-radius: 5px; margin-bottom: 15px; }
    .gates { background: #1e3a5f; padding: 10px; border-radius: 5px; margin-bottom: 15px; }
    .gate-pass { color: #4ade80; }
    .gate-fail { color: #f87171; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 0.85rem; }
    th, td { padding: 8px; text-align: left; border-bottom: 1px solid #333; }
    th { background: #0f3460; }
    .positive { color: #4ade80; }
    .negative { color: #f87171; }
    .long { color: #4ade80; }
    .short { color: #f87171; }
    .blocked-row { background: rgba(234, 179, 8, 0.15); }
    .blocked { color: #fbbf24; }
    .taken { color: #4ade80; }
    .saved { color: #22c55e; font-weight: bold; }
    .missed { color: #f87171; }
    table { font-size: 0.75rem; }
    th { white-space: nowrap; }
  </style>
</head>
<body>
  <h1>Phase 2 Champion: ${champion.maType} ${champion.fast}/${champion.slow}</h1>
  
  <div class="filters">
    <strong>Filters Applied:</strong> ${filtersUsed}
  </div>

  <div class="gates">
    <strong>Gate Validation:</strong><br/>
    - Overtrading Gate: <span class="${v.gateResult?.overtradingPassed ? 'gate-pass' : 'gate-fail'}">${v.gateResult?.overtradingPassed ? '[PASS]' : '[FAIL]'}</span> (${v.tradesPerDay?.toFixed(2)} trades/day, threshold: ${maxTradesPerDay})<br/>
    - Stability Gate: <span class="${v.gateResult?.stabilityPassed ? 'gate-pass' : 'gate-fail'}">${v.gateResult?.stabilityPassed ? '[PASS]' : '[FAIL]'}</span> (ratio: ${v.gateResult?.stabilityRatio?.toFixed(2) || 'N/A'}, sub-periods: ${v.gateResult?.subPeriodRois?.map((r: number) => r.toFixed(2) + '%').join(', ') || 'N/A'})
  </div>
  
  <div class="summary">
    <h2>Performance Metrics</h2>
    <div class="summary-grid">
      <div class="metric">
        <div class="metric-value" style="color: ${v.netRoi >= 0 ? '#4ade80' : '#f87171'}">${v.netRoi?.toFixed(2)}%</div>
        <div class="metric-label">Net ROI</div>
      </div>
      <div class="metric">
        <div class="metric-value">${v.trades}</div>
        <div class="metric-label">Total Trades</div>
      </div>
      <div class="metric">
        <div class="metric-value">${v.winRate?.toFixed(1)}%</div>
        <div class="metric-label">Win Rate</div>
      </div>
      <div class="metric">
        <div class="metric-value">${v.maxDrawdown?.toFixed(2)}%</div>
        <div class="metric-label">Max Drawdown</div>
      </div>
      <div class="metric">
        <div class="metric-value">${v.profitFactor?.toFixed(2)}</div>
        <div class="metric-label">Profit Factor</div>
      </div>
      <div class="metric">
        <div class="metric-value">${v.sharpeRatio?.toFixed(2)}</div>
        <div class="metric-label">Sharpe Ratio</div>
      </div>
      <div class="metric">
        <div class="metric-value">${v.tradesPerDay?.toFixed(2)}</div>
        <div class="metric-label">Trades/Day</div>
      </div>
      <div class="metric">
        <div class="metric-value">${champion.originalRoi?.toFixed(2)}%</div>
        <div class="metric-label">Original ROI</div>
      </div>
    </div>
  </div>

  <h2>Trade Log (${v.tradeLog?.length || 0} trades)</h2>
  <div style="overflow-x: auto;">
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Status</th>
        <th>Dir</th>
        <th>Entry Time</th>
        <th>Entry $</th>
        <th>Exit $</th>
        <th>Net P&L</th>
        <th>Exit Reason</th>
        <th>ATR</th>
        <th>SL $</th>
        <th>TP $</th>
        <th>Exit-SL</th>
        <th>Exit-TP</th>
        <th>ADX</th>
        <th>ADX OK</th>
        <th>Blocked?</th>
        <th>Block Reason</th>
        <th>Hypo P&L</th>
        <th>Saved?</th>
      </tr>
    </thead>
    <tbody>${tradeRows}</tbody>
  </table>
  </div>

  <h2>Debug Info</h2>
  <div style="background: #0a0a1a; padding: 10px; border-radius: 5px; font-family: monospace; font-size: 0.7rem; overflow-x: auto; white-space: pre-wrap; word-break: break-all;">
    <strong>Variant Config:</strong> useADX=${v.useADX}, adxThreshold=${v.adxThreshold || 25}, slMultiplier=${v.slMultiplier}, tpMultiplier=${v.tpMultiplier}, exitMode=${v.exitMode}
    <br/><strong>Trade Count:</strong> ${v.tradeLog?.length || 0} | <strong>Blocked:</strong> ${(v.tradeLog || []).filter((t: any) => t.wasBlocked).length}
    <br/><strong>Sample Trade (first):</strong> ${JSON.stringify(v.tradeLog?.[0] || {}, null, 0).substring(0, 500)}
  </div>
</body>
</html>`;
    
    // Use TextEncoder to properly encode UTF-8
    const encoder = new TextEncoder();
    const utf8Bytes = encoder.encode(detailsHtml);
    const blob = new Blob([utf8Bytes], { type: 'text/html; charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  }, [maxTradesPerDay]);

  // Fetch futures symbols on mount and when marketType changes
  useEffect(() => {
    fetchSymbols();
  }, [fetchSymbols]);

  // Verify candles when symbol changes
  useEffect(() => {
    if (selectedSymbol) {
      verifyCandles();
    }
  }, [selectedSymbol, verifyCandles, selectedTimeframes]);

  // Mount diagnostics and safety
  useEffect(() => {
    console.log('Mounted SignalEngineDashboard');
    let mounted = true;
    // Guard async setters in initial flows
    (async () => {
      try {
        // No-op: placeholder to demonstrate mount lifecycle; real work happens in existing effects
      } catch (e) {
        console.error('SignalEngineDashboard init error:', e);
      }
    })();
    return () => {
      mounted = false;
      console.log('Unmounted SignalEngineDashboard');
    };
  }, []);

  // ESC key handler for closing modals
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Close in order of priority (most recent/topmost first)
        if (soldierToDelete) {
          setSoldierToDelete(null);
        } else if (selectedSoldier) {
          setSelectedSoldier(null);
        } else if (manualDeployOpen) {
          setManualDeployOpen(false);
        } else if (deployModalOpen) {
          setDeployModalOpen(false);
        } else if (reconfigureModalOpen) {
          setReconfigureModalOpen(false);
        }
      }
    };
    
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [selectedSoldier, manualDeployOpen, deployModalOpen, reconfigureModalOpen, soldierToDelete]);

  const formatNumber = (num: number, decimals = 2) => {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(num);
  };

  const formatCurrency = (num: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      notation: num >= 1e9 ? 'compact' : 'standard',
      maximumFractionDigits: num >= 1e9 ? 1 : 0
    }).format(num);
  };

  // Derived UI helpers

  return (
    <div className="flex flex-col gap-6 p-6 max-w-7xl mx-auto bg-black text-white">
      {/* Header */}
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Target className="h-8 w-8 text-blue-500" />
            Sniper Mode
          </h1>
          <p className="text-gray-300">Manual single-symbol backtesting & deployment</p>
        </div>
        <div className="flex items-center gap-3">
          {selectedSymbol && (
            <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-semibold bg-blue-600 text-white">
              {selectedSymbol}
            </span>
          )}
          {deployedSoldiers.length > 0 && (
            <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-semibold bg-green-700 text-white">
              {deployedSoldiers.filter(s => s.status === 'active').length} Active Soldiers
            </span>
          )}
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
              paperTradingMode ? 'bg-gray-100 text-gray-800' : 'bg-red-100 text-red-800'
            }`}
          >
            {paperTradingMode ? 'Paper Trading' : 'Live Trading'}
          </span>
        </div>
      </div>

      {/* Configuration */}
      <div className="bg-gray-800 text-white rounded-lg border border-gray-700 p-4 shadow-sm">
        <div className="mb-3">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Settings className="h-5 w-5" />
            Configuration
          </h2>
        </div>
        <div>
          {/* Tabs header */}
          <div className="grid grid-cols-4 w-full border-b border-gray-700 mb-4">
            {(['market','timeframes','ma','risk'] as const).map(tab => (
              <button
                key={tab}
                className={`px-3 py-2 text-sm font-medium rounded-t ${activeTab === tab ? 'border-b-2 border-blue-500 text-blue-400' : 'text-gray-400 hover:text-white hover:bg-gray-700'}`}
                onClick={() => setActiveTab(tab)}
              >
                {tab === 'market' && 'Market'}
                {tab === 'timeframes' && 'Timeframes'}
                {tab === 'ma' && 'MA Settings'}
                {tab === 'risk' && 'Risk'}
              </button>
            ))}
          </div>

          {/* Market tab */}
          {activeTab === 'market' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-300">Market Type</label>
                  <select
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                    value={marketType}
                    onChange={(e) => setMarketType(e.target.value as 'futures'|'spot'|'usdc')}
                  >
                    <option value="futures">Futures</option>
                    <option value="spot">Spot USDT</option>
                    <option value="usdc">Spot USDC</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300">Select Coin</label>
                  <div className="flex gap-2 mt-1">
                    <select
                      className="flex-1 rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                      value={selectedSymbol}
                      onChange={(e) => setSelectedSymbol(e.target.value)}
                      disabled={isLoadingSymbols}
                    >
                      {isLoadingSymbols ? (
                        <option value="">Loading symbols...</option>
                      ) : futuresSymbols.length === 0 ? (
                        <option value="">No symbols available</option>
                      ) : (
                        futuresSymbols.map(sym => (
                          <option key={sym} value={sym}>{sym}</option>
                        ))
                      )}
                    </select>
                    <button
                      onClick={fetchSymbols}
                      disabled={isLoadingSymbols}
                      className="px-3 py-2 text-sm font-medium rounded bg-gray-700 text-white hover:bg-gray-600 disabled:opacity-50"
                      title="Refresh symbols list"
                    >
                      <RefreshCw className={`h-4 w-4 ${isLoadingSymbols ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                  <p className="mt-1 text-xs text-gray-400">
                    💡 Select a {marketType === 'spot' ? 'Spot USDT' : marketType === 'usdc' ? 'Spot USDC' : 'Futures USD-M'} symbol — {futuresSymbols.length} symbols available
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Timeframes tab */}
          {activeTab === 'timeframes' && (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300">Timeframes</label>
                <div className="flex flex-wrap gap-3 mt-2">
                  {timeframes.map(tf => {
                    const checked = selectedTimeframes.includes(tf);
                    return (
                      <label key={tf} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedTimeframes([...selectedTimeframes, tf]);
                            else setSelectedTimeframes(selectedTimeframes.filter(t => t !== tf));
                          }}
                        />
                        {tf}
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="mt-2">
                <label className="block text-sm font-medium text-gray-300 mb-2">Backtest Period</label>
                <div className="flex flex-wrap gap-2">
                  {backtestDayOptions.map(d => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setBacktestDays(d)}
                      className={`px-2.5 py-1 rounded text-sm border ${backtestDays === d ? 'bg-blue-600 text-white border-blue-600' : 'bg-gray-900 text-gray-300 border-gray-700 hover:bg-gray-700'}`}
                    >
                      {d}D
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* MA tab */}
          {activeTab === 'ma' && (
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-sm font-medium text-gray-300">MA Types</label>
                  <button
                    type="button"
                    onClick={toggleAllMATypes}
                    className={`px-2 py-0.5 text-xs rounded ${selectedMATypes.length === maTypes.length ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'}`}
                  >
                    {selectedMATypes.length === maTypes.length ? 'Clear All' : 'All'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-3 mt-2">
                  {maTypes.map(ma => {
                    const checked = selectedMATypes.includes(ma);
                    return (
                      <label key={ma} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedMATypes([...selectedMATypes, ma]);
                            else setSelectedMATypes(selectedMATypes.filter(m => m !== ma));
                          }}
                        />
                        {ma}
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-sm font-medium text-gray-300">Fast MAs</label>
                    <button
                      type="button"
                      onClick={toggleAllFastPeriods}
                      className={`px-2 py-0.5 text-xs rounded ${selectedFastPeriods.length === fastPeriods.length ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'}`}
                    >
                      {selectedFastPeriods.length === fastPeriods.length ? 'Clear All' : 'All'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-3 mt-2">
                    {fastPeriods.map(fp => {
                      const checked = selectedFastPeriods.includes(fp);
                      return (
                        <label key={fp} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedFastPeriods([...selectedFastPeriods, fp]);
                              else setSelectedFastPeriods(selectedFastPeriods.filter(f => f !== fp));
                            }}
                          />
                          {fp}
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-sm font-medium text-gray-300">Slow MAs</label>
                    <button
                      type="button"
                      onClick={toggleAllSlowPeriods}
                      className={`px-2 py-0.5 text-xs rounded ${selectedSlowPeriods.length === slowPeriods.length ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'}`}
                    >
                      {selectedSlowPeriods.length === slowPeriods.length ? 'Clear All' : 'All'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-3 mt-2">
                    {slowPeriods.map(sp => {
                      const checked = selectedSlowPeriods.includes(sp);
                      return (
                        <label key={sp} className={`flex items-center gap-2 text-sm`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedSlowPeriods([...selectedSlowPeriods, sp]);
                              else setSelectedSlowPeriods(selectedSlowPeriods.filter(s => s !== sp));
                            }}
                          />
                          {sp}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
              {hasInvalidMASelection && (
                <div className="mt-3 text-sm text-yellow-300">
                  Invalid: Fast MA must be &lt; Slow MA. Some selected pairs will be ignored.
                </div>
              )}
              <div className="mt-2 text-sm text-gray-300">
                Testing {combosCount} combos
              </div>
            </div>
          )}

          {/* Risk tab */}
          {activeTab === 'risk' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-300">Direction</label>
                  <select
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as 'long'|'short'|'both')}
                  >
                    <option value="long">Long Only</option>
                    <option value="short">Short Only</option>
                    <option value="both">Both</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300">Leverage</label>
                  <div className="flex items-center gap-3 mt-1">
                    <input
                      type="range"
                      min={1}
                      max={50}
                      value={leverage}
                      onChange={(e) => setLeverage(Number(e.target.value))}
                      className="w-full accent-blue-500"
                    />
                    <span className="w-12 text-sm text-right">{leverage}x</span>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-300">Fees (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={fees}
                    onChange={(e) => setFees(Number(e.target.value))}
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300">Slippage (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={slippage}
                    onChange={(e) => setSlippage(Number(e.target.value))}
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                  />
                </div>
              </div>
              <div className="text-sm text-gray-300">
                Total estimated cost per trade = Fees + Slippage
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                <div>
                  <label className="block text-sm font-medium text-gray-300">Max Trades/Day</label>
                  <input
                    type="number"
                    min={1}
                    value={maxTradesPerDay}
                    onChange={(e) => setMaxTradesPerDay(Number(e.target.value))}
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Candle Verification */}
      <div className="bg-gray-800 text-white rounded-lg border border-gray-700 p-4 shadow-sm">
        <div className="mb-3 flex justify-between items-center">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Database className="h-5 w-5" />
            Candle Verification
            {selectedSymbol && (
              <span className="text-sm font-normal text-gray-400">— {selectedSymbol} @ {selectedTimeframes[0] || '3m'}</span>
            )}
          </h2>
          <div className="flex items-center gap-3">
            {candleData && (
              <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${
                candleData.status === 'sufficient' 
                  ? 'bg-green-900 text-green-300' 
                  : 'bg-yellow-900 text-yellow-300'
              }`}>
                {candleData.status === 'sufficient' ? '✅' : '⚠️'} {candleData.fetched}/{candleData.required}
              </span>
            )}
            <button
              onClick={verifyCandles}
              disabled={isVerifyingCandles || !selectedSymbol}
              className="px-3 py-1.5 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 mr-2 inline ${isVerifyingCandles ? 'animate-spin' : ''}`} />
              {isVerifyingCandles ? 'Fetching...' : 'Fetch Candles'}
            </button>
          </div>
        </div>
        <div>
          {!selectedSymbol ? (
            <div className="text-gray-400 text-sm p-3 border border-gray-700 rounded bg-gray-900">
              Select a coin to fetch candle data from Binance.
            </div>
          ) : isVerifyingCandles ? (
            <div className="text-gray-400 text-sm p-3 border border-gray-700 rounded bg-gray-900 flex items-center gap-2">
              <RefreshCw className="h-4 w-4 animate-spin" />
              Fetching candles from Binance Kline API... This may take a moment for large requests.
            </div>
          ) : !candleData ? (
            <div className="text-gray-400 text-sm p-3 border border-gray-700 rounded bg-gray-900">
              Click "Fetch Candles" to retrieve live data from Binance USD-M Futures.
            </div>
          ) : (
            <div className="border border-gray-700 rounded bg-gray-900">
              {/* Summary */}
              <div className="p-3 border-b border-gray-700 flex justify-between items-center text-sm">
                <div>
                  <span className="font-semibold">{candleData.symbol}</span>
                  <span className="text-gray-400 ml-2">@ {candleData.timeframe}</span>
                </div>
                <div className="text-gray-400">
                  Backtest: {candleData.fetched - (candleData.required - Math.ceil((backtestDays * 24 * 60) / (selectedTimeframes[0] === '3m' ? 3 : 5)))} | 
                  Warmup: {Math.ceil(750 * 1.25)} | 
                  Total: {candleData.fetched}
                </div>
              </div>
              
              {/* Scrollable Table */}
              <div className="overflow-auto max-h-96">
                <table className="min-w-full text-xs text-gray-100">
                  <thead className="bg-gray-800 sticky top-0">
                    <tr>
                      <th className="px-2 py-2 text-left font-semibold">#</th>
                      <th className="px-2 py-2 text-left font-semibold">Timestamp</th>
                      <th className="px-2 py-2 text-left font-semibold">Date (UTC)</th>
                      <th className="px-2 py-2 text-right font-semibold">Open</th>
                      <th className="px-2 py-2 text-right font-semibold">High</th>
                      <th className="px-2 py-2 text-right font-semibold">Low</th>
                      <th className="px-2 py-2 text-right font-semibold">Close</th>
                      <th className="px-2 py-2 text-right font-semibold">Volume</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...candleData.candles].reverse().map((candle, idx) => (
                      <tr key={candle.id} className={`border-t border-gray-800 ${idx % 2 === 0 ? 'bg-gray-900' : 'bg-gray-850'}`}>
                        <td className="px-2 py-1 text-gray-400">{candle.id}</td>
                        <td className="px-2 py-1 text-gray-400 font-mono text-xs">{candle.timestamp}</td>
                        <td className="px-2 py-1 text-gray-300 font-mono text-xs">{candle.date}</td>
                        <td className="px-2 py-1 text-right">{candle.open.toFixed(6)}</td>
                        <td className="px-2 py-1 text-right text-green-400">{candle.high.toFixed(6)}</td>
                        <td className="px-2 py-1 text-right text-red-400">{candle.low.toFixed(6)}</td>
                        <td className={`px-2 py-1 text-right font-semibold ${candle.close >= candle.open ? 'text-green-400' : 'text-red-400'}`}>
                          {candle.close.toFixed(6)}
                        </td>
                        <td className="px-2 py-1 text-right text-gray-400">{candle.volume.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              
              {/* Footer */}
              <div className="p-2 border-t border-gray-700 text-xs text-gray-400 flex justify-between">
                <span>Showing {candleData.candles.length} candles (newest → oldest)</span>
                <span>Source: Binance USD-M Futures Kline API</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Backtest Section */}
      <div className="bg-gray-800 text-white rounded-lg border border-gray-700 p-4 shadow-sm">
        <div className="mb-3 flex justify-between items-center">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <BarChart3 className="h-5 w-5" />
            Phase 1 Backtest
            {selectedSymbol && (
              <span className="text-sm font-normal text-gray-400">— {selectedSymbol}</span>
            )}
          </h2>
          <button
            onClick={runPhase1Backtest}
            disabled={isBacktesting || !selectedSymbol}
            className="px-3 py-1.5 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <PlayCircle className="h-4 w-4 mr-2 inline" />
            {isBacktesting ? 'Running...' : `Run Sniper Backtest${selectedSymbol ? ` (${selectedSymbol})` : ''}`}
          </button>
        </div>
        {!selectedSymbol && (
          <div className="mb-4 p-3 bg-yellow-900/30 border border-yellow-700 rounded text-yellow-300 text-sm">
            ⚠️ Please select a coin from the Market tab to run a backtest.
          </div>
        )}
        <div>
          {isBacktesting && (
            <div className="mb-4 w-full bg-gray-700 rounded-full h-2">
              <div
                className="bg-blue-500 h-2 rounded-full"
                style={{ width: `${backtestProgress}%` }}
              />
            </div>
          )}

          {/* Sniper Results - Top 50 Table */}
          {(() => { console.log('🔍 [RENDER DEBUG] sniperResults:', sniperResults?.symbol, 'top50 count:', sniperResults?.phase1Top50?.length); return null; })()}
          {sniperResults && sniperResults.phase1Top50.length > 0 && (
            <div className="mb-6">
              {/* Summary Header */}
              <div className="mb-3 p-3 bg-gray-900 border border-gray-700 rounded">
                <div className="flex justify-between items-center mb-2">
                  <h3 className="font-semibold text-lg">{sniperResults.symbol} - Phase 1 Results</h3>
                  <span className="text-xs text-gray-400">
                    {sniperResults.totalCombos} combos tested in {sniperResults.executionTimeMs}ms
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-4 text-sm">
                  <div>
                    <span className="text-gray-400">Backtest Period:</span>
                    <span className="ml-2 font-mono">{sniperResults.backtestDays}D</span>
                  </div>
                  <div>
                    <span className="text-gray-400">Start:</span>
                    <span className="ml-2 font-mono text-xs">{sniperResults.backtestStartTime}</span>
                  </div>
                  <div>
                    <span className="text-gray-400">End:</span>
                    <span className="ml-2 font-mono text-xs">{sniperResults.backtestEndTime}</span>
                  </div>
                  <div>
                    <span className="text-gray-400">Timeframe:</span>
                    <span className="ml-2">{sniperResults.timeframe}</span>
                  </div>
                </div>
              </div>

              {/* MA Type Performance Comparison */}
              {sniperResults.maTypeStats && sniperResults.maTypeStats.length > 0 && (
                <div className="mb-3 p-3 bg-gray-900 border border-gray-700 rounded">
                  <h4 className="font-semibold mb-2 text-sm">📊 MA Type Performance Comparison</h4>
                  <div className="grid grid-cols-4 gap-2 text-xs">
                    {sniperResults.maTypeStats.map(stat => (
                      <div key={stat.type} className="bg-gray-800 p-2 rounded">
                        <div className="font-bold text-center text-blue-400">{stat.type}</div>
                        <div className="text-center">
                          <span className={`font-semibold ${stat.bestRoi >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                            {stat.bestRoi.toFixed(2)}%
                          </span>
                          <span className="text-gray-500 ml-1">best</span>
                        </div>
                        <div className="text-center text-gray-400">
                          {stat.bestCombo} combo
                        </div>
                        <div className="text-center">
                          <span className="text-yellow-400">{stat.inTop50}</span>
                          <span className="text-gray-500"> in Top 50</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Top 50 Results Table */}
              <div className="overflow-x-auto border border-gray-700 rounded bg-gray-900 max-h-96 overflow-y-auto">
                <table className="min-w-full text-sm text-gray-100">
                  <thead className="bg-gray-800 sticky top-0">
                    <tr>
                      <th className="px-2 py-2 text-center">#</th>
                      <th className="px-2 py-2 text-left">MA Type</th>
                      <th className="px-2 py-2 text-center">Fast / Slow</th>
                      <th className="px-2 py-2 text-right">Net ROI %</th>
                      <th className="px-2 py-2 text-right">Trades</th>
                      <th className="px-2 py-2 text-right">Win Rate %</th>
                      <th className="px-2 py-2 text-right">Max DD %</th>
                      <th className="px-2 py-2 text-right">Profit Factor</th>
                      <th className="px-2 py-2 text-right">Sharpe</th>
                      <th className="px-2 py-2 text-right">Trades/Day</th>
                      <th className="px-2 py-2 text-center">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sniperResults.phase1Top50.map((combo, idx) => (
                      <tr key={idx} className={`border-t border-gray-700 ${idx < 5 ? 'bg-green-900/20' : ''}`}>
                        <td className="px-2 py-2 text-center font-bold">{combo.rank}</td>
                        <td className="px-2 py-2">{combo.maType}</td>
                        <td className="px-2 py-2 text-center font-mono">{combo.fast} / {combo.slow}</td>
                        <td className={`px-2 py-2 text-right font-semibold ${combo.netRoi >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {combo.netRoi.toFixed(2)}%
                        </td>
                        <td className="px-2 py-2 text-right">{combo.trades}</td>
                        <td className="px-2 py-2 text-right">{combo.winRate.toFixed(1)}%</td>
                        <td className="px-2 py-2 text-right text-red-400">-{combo.maxDrawdown.toFixed(2)}%</td>
                        <td className="px-2 py-2 text-right">{combo.profitFactor.toFixed(2)}</td>
                        <td className="px-2 py-2 text-right">{combo.sharpeRatio.toFixed(2)}</td>
                        <td className="px-2 py-2 text-right">{combo.tradesPerDay.toFixed(2)}</td>
                        <td className="px-2 py-2 text-center">
                          <button
                            onClick={() => viewTradeDetails(combo)}
                            className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 rounded"
                          >
                            View
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              
              {/* Top 5 highlight */}
              <div className="mt-2 text-xs text-gray-400">
                Top 5 combos (highlighted) will proceed to Phase 2 risk refinement
              </div>
            </div>
          )}

          {sniperResults && sniperResults.phase1Top50.length > 0 && (
            <>
              <div className="mt-4">
                <button 
                  onClick={runPhase2Sniper}
                  disabled={isRunningPhase2}
                  className="w-full px-6 py-2.5 text-sm font-semibold rounded-lg bg-gradient-to-r from-purple-600 to-purple-700 text-white hover:from-purple-700 hover:to-purple-800 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg"
                >
                  {isRunningPhase2 ? `Running Phase 2... ${phase2Progress}%` : '🚀 Run Phase 2 Risk Refinement (Top 5)'}
                </button>
              </div>
              {isRunningPhase2 && (
                <div className="mt-2 w-full bg-gray-700 rounded-full h-2">
                  <div className="bg-purple-500 h-2 rounded-full transition-all" style={{ width: `${phase2Progress}%` }} />
                </div>
              )}
              <p className="mt-2 text-xs text-gray-400">
                Tests 48 variants per combo (ADX filter × SL × TP × Exit Mode) + applies overtrading & stability gates.
              </p>
            </>
          )}
        </div>
      </div>

      {/* Phase 2 All Variants Section - Full Transparency */}
      {phase2Results && (phase2Results.allVariants?.length || phase2Results.phase2Champions.length > 0) && (
        <div className="bg-gray-800 text-white rounded-lg border border-purple-700 p-4 shadow-sm">
          <div className="mb-3">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              📊 Phase 2 Results — All {phase2Results.allVariants?.length || phase2Results.phase2Champions.length} Variants (Ranked by ROI)
            </h2>
            <p className="text-xs text-gray-400 mt-1">
              5 base combos × 49 variants each (48 filtered + 1 original) • Sorted by Net ROI descending • Click "View" for full trade details
            </p>
          </div>
          
          <div className="overflow-x-auto border border-gray-700 rounded bg-gray-900 max-h-[600px] overflow-y-auto">
            <table className="min-w-full text-sm text-gray-100">
              <thead className="bg-gray-800 sticky top-0 z-10">
                <tr>
                  <th className="px-2 py-2 text-center">Rank</th>
                  <th className="px-2 py-2 text-center">P1#</th>
                  <th className="px-2 py-2 text-left">MA Type</th>
                  <th className="px-2 py-2 text-center">Fast/Slow</th>
                  <th className="px-2 py-2 text-center">ADX</th>
                  <th className="px-2 py-2 text-center">SL×</th>
                  <th className="px-2 py-2 text-center">TP×</th>
                  <th className="px-2 py-2 text-center">Exit</th>
                  <th className="px-2 py-2 text-right">Net ROI %</th>
                  <th className="px-2 py-2 text-right">Win%</th>
                  <th className="px-2 py-2 text-right">Max DD</th>
                  <th className="px-2 py-2 text-right">Trades</th>
                  <th className="px-2 py-2 text-center">Gates</th>
                  <th className="px-2 py-2 text-center">View</th>
                </tr>
              </thead>
              <tbody>
                {(phase2Results.allVariants || phase2Results.phase2Champions.map((c, i) => ({
                  ...c.selectedVariant,
                  phase1Rank: c.phase1Rank,
                  maType: c.maType,
                  fast: c.fast,
                  slow: c.slow,
                  originalRoi: c.originalRoi
                }))).map((variant: any, idx: number) => {
                  if (!variant) return null;
                  const isOriginal = variant.variantId === 0 || variant.slMultiplier === 0;
                  const roiDelta = variant.netRoi - variant.originalRoi;
                  
                  return (
                    <tr 
                      key={`${variant.phase1Rank}-${variant.variantId}-${idx}`} 
                      className={`border-t border-gray-700 hover:bg-gray-700/50 ${
                        variant.passedAllGates ? 'bg-green-900/5' : 'bg-red-900/5'
                      } ${isOriginal ? 'bg-blue-900/10' : ''}`}
                    >
                      <td className="px-2 py-1.5 text-center font-bold text-purple-400">#{idx + 1}</td>
                      <td className="px-2 py-1.5 text-center text-gray-400">#{variant.phase1Rank}</td>
                      <td className="px-2 py-1.5">{variant.maType}</td>
                      <td className="px-2 py-1.5 text-center font-mono text-xs">{variant.fast}/{variant.slow}</td>
                      <td className={`px-2 py-1.5 text-center text-xs ${variant.useADX ? 'text-cyan-400' : 'text-gray-500'}`}>
                        {isOriginal ? '-' : (variant.useADX ? 'ON' : 'OFF')}
                      </td>
                      <td className="px-2 py-1.5 text-center text-xs">
                        {isOriginal ? '-' : `${variant.slMultiplier}x`}
                      </td>
                      <td className="px-2 py-1.5 text-center text-xs">
                        {isOriginal ? '-' : `${variant.tpMultiplier}x`}
                      </td>
                      <td className="px-2 py-1.5 text-center text-xs">
                        {isOriginal ? 'MA' : (variant.exitMode === 'OCO_Only' ? 'OCO' : 'OCO+MA')}
                      </td>
                      <td className={`px-2 py-1.5 text-right font-semibold ${variant.netRoi >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                        {variant.netRoi.toFixed(2)}%
                        {!isOriginal && (
                          <span className={`ml-1 text-xs ${roiDelta >= 0 ? 'text-green-300' : 'text-red-300'}`}>
                            ({roiDelta >= 0 ? '+' : ''}{roiDelta.toFixed(2)})
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right text-xs">{variant.winRate.toFixed(1)}%</td>
                      <td className="px-2 py-1.5 text-right text-xs text-red-400">-{variant.maxDrawdown.toFixed(2)}%</td>
                      <td className="px-2 py-1.5 text-right text-xs">{variant.trades}</td>
                      <td className="px-2 py-1.5 text-center">
                        <span className={`text-xs ${variant.passedAllGates ? 'text-green-400' : 'text-red-400'}`}>
                          {variant.passedAllGates ? 'PASS' : 'FAIL'}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-center">
                        <button
                          onClick={() => viewPhase2Details({
                            phase1Rank: variant.phase1Rank,
                            maType: variant.maType,
                            fast: variant.fast,
                            slow: variant.slow,
                            originalRoi: variant.originalRoi,
                            isOriginal: isOriginal,
                            passedGates: variant.passedAllGates,
                            selectedVariant: variant
                          })}
                          className="px-2 py-0.5 text-xs bg-purple-700 hover:bg-purple-600 rounded"
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          
          {/* Legend */}
          <div className="mt-3 p-2 bg-gray-900 rounded text-xs text-gray-400 flex flex-wrap gap-4">
            <span><strong>Gates:</strong> OT = Overtrading (≤{maxTradesPerDay}/day), Stab = Stability (min/max ROI ≥30%)</span>
            <span><strong>ADX:</strong> ON = ADX≥25 filter active</span>
            <span><strong>SL×/TP×:</strong> ATR multipliers for Stop-Loss/Take-Profit</span>
            <span><strong>Exit:</strong> OCO = SL/TP only, OCO+MA = SL/TP + MA crossover</span>
          </div>

          {/* Deploy Soldier Button */}
          <div className="mt-4">
            <button 
              onClick={openManualDeploy}
              className="w-full px-6 py-3 text-base font-bold rounded-lg bg-gradient-to-r from-green-600 to-emerald-600 text-white hover:from-green-700 hover:to-emerald-700 transition-all shadow-lg flex items-center justify-center gap-2"
            >
              <PlayCircle className="h-5 w-5" />
              Deploy Soldier
            </button>
          </div>
        </div>
      )}

      {/* Soldier Operations Panel */}
      {deployedSoldiers.length > 0 && (
        <div className="bg-gray-800 text-white rounded-lg border border-green-700 p-4 shadow-sm">
          <div className="mb-3">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              🎖️ Soldier Operations ({deployedSoldiers.length} deployed)
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {deployedSoldiers.map(soldier => {
              const account = accounts.find(a => a.id === soldier.accountId);
              const accountName = account?.displayName || account?.name || soldier.accountId;
              
              return (
                <div 
                  key={soldier.id} 
                  className={`border-2 rounded-lg overflow-hidden cursor-pointer hover:shadow-lg transition-all ${
                    soldier.status === 'active' ? 'border-green-500 bg-gradient-to-br from-green-900/30 to-gray-900' :
                    soldier.status === 'exit_only' ? 'border-yellow-500 bg-gradient-to-br from-yellow-900/30 to-gray-900' :
                    soldier.status === 'paused' ? 'border-gray-500 bg-gradient-to-br from-gray-800/50 to-gray-900' :
                    'border-red-500 bg-gradient-to-br from-red-900/30 to-gray-900'
                  }`}
                  onClick={() => setSelectedSoldier(soldier.id)}
                >
                  {/* Soldier Header - Name Prominently */}
                  <div className="p-3 border-b border-gray-700">
                    <div className="flex justify-between items-start">
                      <div className="flex-1 min-w-0">
                        <div className="font-bold text-xl text-white truncate" title={soldier.name || soldier.id}>
                          {soldier.name || `Soldier ${soldier.id.slice(0, 8)}`}
                        </div>
                        <div className="text-sm text-gray-400 flex items-center gap-2 mt-0.5">
                          <span className="font-medium text-blue-400">{soldier.symbol}</span>
                          <span className="text-gray-600">|</span>
                          <span>{soldier.maType} {soldier.fast}/{soldier.slow}</span>
                          <span className="text-gray-600">|</span>
                          <span className={soldier.mode === 'live' ? 'text-red-400' : 'text-gray-500'}>
                            {soldier.mode === 'live' ? '🔴 Live' : '📝 Paper'}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 ml-2">
                        <span className={`px-2 py-1 rounded text-xs font-bold ${
                          soldier.status === 'active' ? 'bg-green-500 text-white' :
                          soldier.status === 'exit_only' ? 'bg-yellow-500 text-black' :
                          soldier.status === 'paused' ? 'bg-gray-500 text-white' :
                          'bg-red-500 text-white'
                        }`}>
                          {soldier.status === 'exit_only' ? 'EXIT-ONLY' : soldier.status.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* KPIs Row */}
                  <div className="grid grid-cols-4 gap-1 p-2 bg-gray-900/50">
                    <div className="text-center p-1.5">
                      <div className={`text-lg font-bold ${(soldier.currentPnl ?? 0) >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                        ${(soldier.currentPnl ?? 0).toFixed(0)}
                      </div>
                      <div className="text-[10px] text-gray-500 uppercase">P&L</div>
                    </div>
                    <div className="text-center p-1.5">
                      <div className="text-lg font-bold text-blue-400">${(soldier.equity ?? soldier.capital ?? 0).toFixed(0)}</div>
                      <div className="text-[10px] text-gray-500 uppercase">Equity</div>
                    </div>
                    <div className="text-center p-1.5">
                      <div className="text-lg font-bold text-purple-400">${(soldier.profitLocked ?? 0).toFixed(0)}</div>
                      <div className="text-[10px] text-gray-500 uppercase">Locked</div>
                    </div>
                    <div className="text-center p-1.5">
                      <div className="text-lg font-bold text-yellow-400">{soldier.leverage ?? 1}x</div>
                      <div className="text-[10px] text-gray-500 uppercase">Lev</div>
                    </div>
                  </div>

                  {/* Open Position Indicator */}
                  {soldier.openPosition?.direction && (
                    <div className={`px-3 py-1.5 text-xs flex items-center justify-between ${
                      soldier.openPosition.direction === 'LONG' ? 'bg-green-900/60 text-green-300' : 'bg-red-900/60 text-red-300'
                    }`}>
                      <span className="font-bold">{soldier.openPosition.direction} Position</span>
                      <span>@ ${soldier.openPosition.entryPrice?.toFixed(2)}</span>
                    </div>
                  )}

                  {/* Pending Changes */}
                  {(soldier.pendingReconfigure || soldier.pendingReassign) && (
                    <div className="px-3 py-1.5 bg-blue-900/40 text-xs text-blue-300 flex items-center gap-1">
                      <ArrowRightLeft className="h-3 w-3" />
                      <span>
                        {soldier.pendingReassign 
                          ? `→ ${soldier.pendingReassign.symbol} after exit`
                          : `Config update pending`}
                      </span>
                    </div>
                  )}

                  {/* Quick Actions */}
                  <div className="flex border-t border-gray-700 divide-x divide-gray-700">
                    <button
                      onClick={(e) => { e.stopPropagation(); setSelectedSoldier(soldier.id); }}
                      className="flex-1 px-2 py-2 text-xs bg-gray-800 hover:bg-gray-700 text-blue-400 flex items-center justify-center gap-1"
                    >
                      <Settings className="h-3 w-3" /> Details
                    </button>
                    {soldier.status === 'active' && (
                      <button
                        onClick={(e) => { e.stopPropagation(); pauseSoldier(soldier.id); }}
                        className="flex-1 px-2 py-2 text-xs bg-gray-800 hover:bg-gray-700 text-yellow-400 flex items-center justify-center gap-1"
                      >
                        <Pause className="h-3 w-3" /> Pause
                      </button>
                    )}
                    {soldier.status === 'paused' && (
                      <button
                        onClick={(e) => { e.stopPropagation(); resumeSoldier(soldier.id); }}
                        className="flex-1 px-2 py-2 text-xs bg-gray-800 hover:bg-gray-700 text-green-400 flex items-center justify-center gap-1"
                      >
                        <Play className="h-3 w-3" /> Resume
                      </button>
                    )}
                    {soldier.status !== 'exit_only' && soldier.status !== 'stopped' && (
                      <button
                        onClick={(e) => { e.stopPropagation(); closeOperationOnly(soldier.id); }}
                        className="flex-1 px-2 py-2 text-xs bg-gray-800 hover:bg-gray-700 text-orange-400 flex items-center justify-center gap-1"
                        title="Exit current position, then stop"
                      >
                        <AlertTriangle className="h-3 w-3" /> Exit
                      </button>
                    )}
                    {soldier.status !== 'stopped' && (
                      <button
                        onClick={(e) => { e.stopPropagation(); stopSoldier(soldier.id); }}
                        className="flex-1 px-2 py-2 text-xs bg-gray-800 hover:bg-red-900 text-red-400 flex items-center justify-center gap-1"
                      >
                        <Square className="h-3 w-3" /> Stop
                      </button>
                    )}
                    <button
                      onClick={(e) => { e.stopPropagation(); requestDeleteSoldier(soldier); }}
                      className="px-2 py-2 text-xs bg-gray-800 hover:bg-red-900/50 text-gray-500 hover:text-red-400 flex items-center justify-center"
                      title="Delete soldier"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Phase 2 Results Section */}
      {(sortedPhase2Candidates.length > 0 || Object.keys(championResults).length > 0) && (
        <div className="bg-gray-800 text-white rounded-lg border border-gray-700 p-4 shadow-sm">
          <div className="mb-3">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              🏆 Phase 2 Results (Risk Optimized)
            </h2>
          </div>
          <div>
            <div className="sticky top-0 z-20">
              {(() => {
                const first = sortedPhase2Candidates[0] || (Object.values(championResults)[0] as any);
                if (!first?.marketHeader) return null;
                return (
                  <div className="mb-4 p-3 bg-gray-900 rounded border border-gray-700">
                    <div className="text-sm font-semibold">{first.marketHeader}</div>
                    {first.marketRecommendation && (
                      <div className="text-xs text-gray-300 mt-1">{first.marketRecommendation}</div>
                    )}
                  </div>
                );
              })()}

              {phase2Page && (
                <div className="mb-3 text-xs text-gray-300">
                  Showing {sortedPhase2Candidates.length} of {phase2Page.total} results
                </div>
              )}
            </div>

            {isRunningPhase2 && (
              <div className="mb-4 w-full bg-gray-700 rounded-full h-2">
                <div
                  className="bg-green-500 h-2 rounded-full"
                  style={{ width: `${phase2Progress}%` }}
                />
              </div>
            )}

            <div className="overflow-x-auto overflow-y-auto" style={{ maxHeight: '520px' }}>
              <table className="min-w-full text-sm text-gray-100">
                <thead className="bg-gray-900 text-gray-200">
                  <tr>
                    <th className="px-3 py-2 text-left">Symbol</th>
                    <th className="px-3 py-2 text-left">MA Combo</th>
                    <th className="px-3 py-2 text-left">Risk Settings</th>
                    <th className="px-3 py-2 text-right">ROI %</th>
                    <th className="px-3 py-2 text-right">Win Rate</th>
                    <th
                      className="px-3 py-2 text-right cursor-pointer select-none"
                      onClick={() => setRiskScoreSortDesc(v => !v)}
                      title="Toggle sort"
                    >
                      Risk Score {riskScoreSortDesc ? '↓' : '↑'}
                    </th>
                    <th className="px-3 py-2 text-right">Max DD</th>
                    <th className="px-3 py-2 text-center">Regime Match</th>
                    <th className="px-3 py-2 text-right">Trades</th>
                    <th className="px-3 py-2 text-center">Overtrading</th>
                    <th className="px-3 py-2 text-center">Stability</th>
                    <th className="px-3 py-2 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedPhase2Candidates.map((row: any, idx: number) => (
                    <tr
                      key={`${row.symbol}-${row.combo?.maType}-${row.combo?.fast}-${row.combo?.slow}-${row.riskConfig?.slMultiplier}-${row.riskConfig?.tpMultiplier}-${row.riskConfig?.exitMode}-${row.riskConfig?.useADX}`}
                      className={`border-t border-gray-700 ${idx === 0 ? 'bg-gray-700/30' : ''}`}
                      style={idx === 0 ? { boxShadow: 'inset 0 0 0 1px rgba(34,197,94,0.35)' } : undefined}
                    >
                      <td className="px-3 py-2 font-semibold">{row.symbol}</td>
                      <td className="px-3 py-2">
                        {row.combo.maType} {row.combo.fast}/{row.combo.slow} @ {row.combo.timeframe}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        SL={row.riskConfig.slMultiplier}x, TP={row.riskConfig.tpMultiplier}x
                        {row.riskConfig.useADX && ' +ADX'}
                        <br />
                        {row.riskConfig.exitMode}
                      </td>
                      <td className={`px-3 py-2 text-right font-semibold ${row.netRoi >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                        {formatNumber(row.netRoi, 2)}%
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className={
                          row.winRate < 0.4 ? 'text-red-300'
                          : row.winRate > 0.65 ? 'text-green-300'
                          : 'text-gray-200'
                        }>
                          {formatNumber(row.winRate * 100, 1)}%
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className={row.riskScore?.finalScore >= 0 ? 'text-green-300' : 'text-red-300'}>
                          {formatNumber(row.riskScore?.finalScore ?? 0, 4)}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {(() => {
                          const dd = (row.riskScore?.maxDrawdown ?? 0) * 100;
                          const cls = dd > 30 ? 'text-red-300 font-semibold' : dd > 20 ? 'text-yellow-300' : 'text-gray-200';
                          return <span className={cls}>-{formatNumber(dd, 1)}%</span>;
                        })()}
                      </td>
                      <td className="px-3 py-2 text-center">
                        {(() => {
                          const fit = row.riskScore?.regimeFit;
                          if (fit === 'good') return <span className="text-green-300">✅ Good fit</span>;
                          if (fit === 'poor') return <span className="text-yellow-300">⚠️ Poor fit</span>;
                          return <span className="text-gray-300">—</span>;
                        })()}
                      </td>
                      <td className="px-3 py-2 text-right">{row.totalTrades}</td>
                      <td className="px-3 py-2 text-center">
                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium ${
                          row.passesOvertrading ? 'bg-green-900 text-green-300' : 'bg-red-900 text-red-300'
                        }`}>
                          {row.passesOvertrading ? '✅' : '❌'} {row.tradesPerDay.toFixed(1)}/day
                        </span>
                      </td>
                      <td className="px-3 py-2 text-center">
                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium ${
                          row.passesStability ? 'bg-green-900 text-green-300' : 'bg-red-900 text-red-300'
                        }`}>
                          {row.passesStability ? '✅' : '❌'} {(row.stabilityRatio * 100).toFixed(0)}%
                        </span>
                      </td>
                      <td className="px-3 py-2 text-center">
                        <button
                          onClick={() => openDeployFor(row.symbol, row)}
                          className="px-2.5 py-1 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700"
                        >
                          Deploy
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {Object.keys(championResults).length > 0 && (
              <div className="mt-4 p-3 bg-gray-900 rounded text-sm text-gray-300">
                <p className="font-semibold mb-2">Notes:</p>
                <ul className="space-y-1 text-xs">
                  <li>• <strong>Risk Score:</strong> Combines ROI, win rate, SL protection, regime fit, and max drawdown into a single ranking score.</li>
                  <li>• <strong>Overtrading / Stability:</strong> Shown as risk flags for transparency (not hard blocks).</li>
                  <li>• <strong>Max DD warning:</strong> Highlights strategies with drawdown above 30%.</li>
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Deploy Modal */}
      {deployModalOpen && deployTarget && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 overflow-y-auto"
          onClick={(e) => { if (e.target === e.currentTarget) setDeployModalOpen(false); }}
        >
          <div 
            className="w-full max-w-lg bg-gray-800 border border-gray-700 rounded-lg shadow-lg mx-4 my-4 flex flex-col" 
            style={{ maxHeight: '90vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
              <h3 className="text-lg font-semibold">
                Deploy: {deployTarget.symbol} — {deployTarget.champion.combo.maType} {deployTarget.champion.combo.fast}/{deployTarget.champion.combo.slow}
              </h3>
              <button 
                onClick={() => setDeployModalOpen(false)} 
                className="text-gray-300 hover:text-white text-2xl font-bold w-8 h-8 flex items-center justify-center rounded hover:bg-gray-700 transition-colors"
                title="Close (Esc)"
              >
                ×
              </button>
            </div>
            {/* Scrollable Content */}
            <div className="overflow-y-auto p-4 flex-1 space-y-3">
              <div>
                <label className="block text-sm text-gray-300">Account</label>
                <select
                  className={`mt-1 block w-full rounded border bg-gray-900 text-white p-2 text-sm ${
                    !deployForm.accountId ? 'border-yellow-600' : 'border-gray-700'
                  }`}
                  value={deployForm.accountId}
                  onChange={(e) => setDeployForm(prev => ({ ...prev, accountId: e.target.value }))}
                >
                  <option value="">Select account...</option>
                  {accounts.length === 0 ? (
                    <option value="" disabled>No accounts configured</option>
                  ) : (
                    accounts.map(acc => (
                      <option key={acc.id} value={acc.id}>{acc.displayName || acc.name || acc.id} ({acc.exchange})</option>
                    ))
                  )}
                </select>
                {accounts.length === 0 && (
                  <p className="mt-1 text-xs text-yellow-400">
                    ⚠️ No accounts found. Add accounts in config/accountConfig.json
                  </p>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm text-gray-300">Initial Trading Capital (USD)</label>
                  <input
                    type="number"
                    min={1}
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                    value={deployForm.capital}
                    onChange={(e) => setDeployForm(prev => ({ ...prev, capital: Number(e.target.value) }))}
                  />
                </div>
                <div>
                  <label className="block text-sm text-gray-300">Leverage</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                    value={deployForm.leverage}
                    onChange={(e) => setDeployForm(prev => ({ ...prev, leverage: Number(e.target.value) }))}
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm text-gray-300">Stop Reinvesting After Reaching ($):</label>
                <input
                  type="number"
                  min={0}
                  className="mt-1 block w-full rounded border border-gray-700 bg-gray-900 text-white p-2 text-sm"
                  value={deployForm.goal}
                  onChange={(e) => setDeployForm(prev => ({ ...prev, goal: Number(e.target.value) }))}
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={deployForm.lockAfterGoal}
                  onChange={(e) => setDeployForm(prev => ({ ...prev, lockAfterGoal: e.target.checked }))}
                />
                After goal is reached, trade only with the goal amount (lock profits)
              </label>
              <div className="text-xs text-gray-400 border border-gray-700 rounded p-2 bg-gray-900">
                <div className="font-semibold mb-1">Champion Preview</div>
                <div>
                  {deployTarget.champion.combo.maType} {deployTarget.champion.combo.fast}/{deployTarget.champion.combo.slow} @ {deployTarget.champion.combo.timeframe} · SL {deployTarget.champion.riskConfig.slMultiplier}x ATR · TP {deployTarget.champion.riskConfig.tpMultiplier}x SL · {deployTarget.champion.riskConfig.exitMode}{deployTarget.champion.riskConfig.useADX ? ' + ADX' : ''}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setDeployModalOpen(false)}
                  className="px-3 py-1.5 text-sm rounded bg-gray-700 text-white hover:bg-gray-600"
                >
                  Cancel
                </button>
                <button
                  disabled={!isDeployValid}
                  onClick={async () => {
                    if (!deployTarget) return;
                    try {
                      const res = await fetch('/api/soldiers/deploy', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          accountId: deployForm.accountId,
                          symbol: deployTarget.symbol,
                          timeframe: deployTarget.champion.combo.timeframe,
                          champion: deployTarget.champion,
                          capitalU: deployForm.capital,
                          goalU: deployForm.goal,
                          leverage: deployForm.leverage,
                          lockAfterGoal: deployForm.lockAfterGoal,
                          feeBps: Math.round(fees * 100),
                          slippageBps: Math.round(slippage * 100)
                        })
                      });
                      if (!res.ok) {
                        const t = await res.text();
                        throw new Error(t);
                      }
                      setDeployModalOpen(false);
                      setToast(`Soldier created for ${deployTarget.symbol} on ${accounts.find(a => a.id === deployForm.accountId)?.displayName || deployForm.accountId}`);
                      setTimeout(() => setToast(''), 4000);
                    } catch (e) {
                      setToast('Failed to create soldier');
                      setTimeout(() => setToast(''), 4000);
                    }
                  }}
                  className={`px-3 py-1.5 text-sm rounded ${isDeployValid ? 'bg-blue-600 hover:bg-blue-700 text-white' : 'bg-gray-600 text-gray-300 cursor-not-allowed'}`}
                >
                  Create Soldier
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Sniper Soldier Deployment Modal */}
      {manualDeployOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 overflow-y-auto"
          onClick={(e) => { if (e.target === e.currentTarget) setManualDeployOpen(false); }}
        >
          <div 
            className="w-full max-w-2xl bg-gray-800 border border-green-700 rounded-lg shadow-lg mx-4 my-4 flex flex-col" 
            style={{ maxHeight: '90vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Header - Always Visible */}
            <div className="flex items-center justify-between p-4 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
              <h3 className="text-xl font-bold text-green-400 flex items-center gap-2">
                <PlayCircle className="h-6 w-6" />
                Deploy Sniper Soldier
              </h3>
              <button 
                onClick={() => setManualDeployOpen(false)} 
                className="text-gray-300 hover:text-white text-2xl font-bold w-8 h-8 flex items-center justify-center rounded hover:bg-gray-700 transition-colors"
                title="Close (Esc)"
              >
                ×
              </button>
            </div>

            {/* Scrollable Content */}
            <div className="overflow-y-auto p-5 space-y-5 flex-1">
              {/* Soldier Identity - REQUIRED */}
              <div className="border-2 border-green-600 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-green-400 mb-3 flex items-center gap-2">
                  🏷️ Soldier Identity <span className="text-red-400 text-xs">(Required)</span>
                </h4>
                <div>
                  <label className="block text-xs font-medium text-gray-400">Soldier Name</label>
                  <input
                    type="text"
                    value={manualDeployForm.name}
                    onChange={(e) => setManualDeployForm(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g., MS_FUT_SOL1 or ETH Top Gainer v2"
                    className={`mt-1 block w-full rounded border bg-gray-800 text-white p-2 text-sm font-semibold ${
                      !manualDeployForm.name.trim() ? 'border-red-500' : 'border-green-600'
                    }`}
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    This name persists through coin reassignments. Identity = Name + Account.
                  </p>
                  {!manualDeployForm.name.trim() && (
                    <p className="mt-1 text-xs text-red-400">⚠️ Soldier name is required</p>
                  )}
                  {manualDeployForm.accountId && !manualDeployForm.name.trim() && (
                    <button
                      type="button"
                      onClick={() => setManualDeployForm(prev => ({ ...prev, name: suggestSoldierName(prev.accountId) }))}
                      className="mt-2 px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 text-green-400 rounded"
                    >
                      💡 Suggest: {suggestSoldierName(manualDeployForm.accountId)}
                    </button>
                  )}
                </div>
              </div>

              {/* Section 1: Core Settings */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">1. Core Settings</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Coin</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={manualDeployForm.symbol}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, symbol: e.target.value }))}
                    >
                      {futuresSymbols.length === 0 ? (
                        <option value="">Loading symbols...</option>
                      ) : (
                        futuresSymbols.map(sym => (
                          <option key={sym} value={sym}>{sym}</option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Market Type</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={manualDeployForm.marketType}
                      onChange={(e) => {
                        const newMarketType = e.target.value as 'Futures USD-M' | 'Spot USDT' | 'Spot USDC';
                        const isSpot = newMarketType === 'Spot USDT' || newMarketType === 'Spot USDC';
                        setManualDeployForm(prev => ({
                          ...prev,
                          marketType: newMarketType,
                          // Auto-enforce Spot constraints
                          direction: isSpot ? 'long' : prev.direction,
                          leverage: isSpot ? 1 : prev.leverage
                        }));
                      }}
                    >
                      <option value="Futures USD-M">Futures USD-M</option>
                      <option value="Spot USDT">Spot USDT</option>
                      <option value="Spot USDC">Spot USDC</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Direction</label>
                    <select
                      className={`mt-1 block w-full rounded border p-2 text-sm ${
                        isSpotMarket 
                          ? 'border-yellow-600 bg-yellow-900/20 text-yellow-300 cursor-not-allowed' 
                          : 'border-gray-700 bg-gray-800 text-white'
                      }`}
                      value={isSpotMarket ? 'long' : manualDeployForm.direction}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, direction: e.target.value as 'long' | 'short' | 'both' }))}
                      disabled={isSpotMarket}
                    >
                      <option value="long">Long Only</option>
                      {!isSpotMarket && <option value="short">Short Only</option>}
                      {!isSpotMarket && <option value="both">Both</option>}
                    </select>
                    {isSpotMarket && (
                      <p className="mt-1 text-xs text-yellow-400">🔶 Spot mode: Long-only (no shorting)</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Timeframe</label>
                    <input type="text" value="3m" disabled className="mt-1 block w-full rounded border border-gray-600 bg-gray-700 text-gray-400 p-2 text-sm" />
                  </div>
                </div>
              </div>

              {/* Section 2: MA Strategy */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">2. MA Strategy <span className="text-red-400">(Required)</span></h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-400">MA Type</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={manualDeployForm.maType}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, maType: e.target.value as 'SMA' | 'EMA' | 'WMA' | 'HMA' }))}
                    >
                      {maTypes.map(ma => (
                        <option key={ma} value={ma}>{ma}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Fast MA Period</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={manualDeployForm.fast}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, fast: Number(e.target.value) }))}
                    >
                      {fastPeriods.map(fp => (
                        <option key={fp} value={fp}>{fp}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Slow MA Period</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={manualDeployForm.slow}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, slow: Number(e.target.value) }))}
                    >
                      {slowPeriods.map(sp => (
                        <option key={sp} value={sp}>{sp}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {manualDeployForm.fast >= manualDeployForm.slow && (
                  <div className="mt-2 text-xs text-red-400">⚠️ Fast MA must be less than Slow MA</div>
                )}
              </div>

              {/* Section 3: Filters (Optional) */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">3. Filters <span className="text-gray-500">(Optional)</span></h4>
                <div className="space-y-3">
                  {/* ADX Filter */}
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={manualDeployForm.useADX}
                        onChange={(e) => setManualDeployForm(prev => ({ ...prev, useADX: e.target.checked }))}
                      />
                      Use ADX Filter
                    </label>
                    {manualDeployForm.useADX && (
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-gray-400">Threshold:</label>
                        <input
                          type="number"
                          min={10}
                          max={50}
                          value={manualDeployForm.adxThreshold}
                          onChange={(e) => setManualDeployForm(prev => ({ ...prev, adxThreshold: Number(e.target.value) }))}
                          className="w-16 rounded border border-gray-700 bg-gray-800 text-white p-1 text-sm text-center"
                        />
                      </div>
                    )}
                  </div>

                  {/* ATR SL */}
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={manualDeployForm.useATR}
                        onChange={(e) => setManualDeployForm(prev => ({ ...prev, useATR: e.target.checked }))}
                      />
                      Use ATR Stop Loss
                    </label>
                    {manualDeployForm.useATR && (
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-gray-400">SL Multiplier:</label>
                        <select
                          value={manualDeployForm.slMultiplier}
                          onChange={(e) => setManualDeployForm(prev => ({ ...prev, slMultiplier: Number(e.target.value) }))}
                          className="rounded border border-gray-700 bg-gray-800 text-white p-1 text-sm"
                        >
                          <option value={0.5}>0.5x</option>
                          <option value={1.0}>1.0x</option>
                          <option value={1.5}>1.5x</option>
                          <option value={2.0}>2.0x</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {/* TP */}
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={manualDeployForm.useTP}
                        onChange={(e) => setManualDeployForm(prev => ({ ...prev, useTP: e.target.checked }))}
                      />
                      Use Take Profit
                    </label>
                    {manualDeployForm.useTP && (
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-gray-400">TP Multiplier:</label>
                        <select
                          value={manualDeployForm.tpMultiplier}
                          onChange={(e) => setManualDeployForm(prev => ({ ...prev, tpMultiplier: Number(e.target.value) }))}
                          className="rounded border border-gray-700 bg-gray-800 text-white p-1 text-sm"
                        >
                          <option value={2}>2x SL</option>
                          <option value={3}>3x SL</option>
                          <option value={4}>4x SL</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Exit Mode - only show if SL or TP enabled */}
                  {(manualDeployForm.useATR || manualDeployForm.useTP) && (
                    <div className="flex items-center gap-4 pt-2 border-t border-gray-700">
                      <label className="text-xs text-gray-400">Exit Mode:</label>
                      <select
                        value={manualDeployForm.exitMode}
                        onChange={(e) => setManualDeployForm(prev => ({ ...prev, exitMode: e.target.value as 'OCO_Only' | 'OCO_Plus_MA' }))}
                        className="rounded border border-gray-700 bg-gray-800 text-white p-1.5 text-sm"
                      >
                        <option value="OCO_Only">OCO Only (SL/TP exits)</option>
                        <option value="OCO_Plus_MA">OCO + MA Cross (hybrid)</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>

              {/* Section 4: Account & Risk */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">4. Account & Risk</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Account</label>
                    <select
                      className={`mt-1 block w-full rounded border bg-gray-800 text-white p-2 text-sm ${
                        !manualDeployForm.accountId ? 'border-yellow-600' : 'border-gray-700'
                      }`}
                      value={manualDeployForm.accountId}
                      onChange={(e) => {
                        const selectedId = e.target.value;
                        console.log('[Account Selection] Selected account ID:', JSON.stringify(selectedId));
                        const selectedAcc = accounts.find(a => a.id === selectedId);
                        console.log('[Account Selection] Account details:', selectedAcc);
                        setManualDeployForm(prev => ({ ...prev, accountId: selectedId }));
                      }}
                    >
                      <option value="">Select account...</option>
                      {accounts.length === 0 ? (
                        <option value="" disabled>No accounts configured</option>
                      ) : (
                        accounts.map(acc => (
                          <option key={acc.id} value={acc.id}>
                            {acc.displayName || acc.name || acc.id} ({acc.exchange})
                          </option>
                        ))
                      )}
                    </select>
                    {accounts.length === 0 && (
                      <p className="mt-1 text-xs text-yellow-400">
                        ⚠️ No accounts found. Add accounts in config/accountConfig.json
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Capital (USDT)</label>
                    <input
                      type="number"
                      min={1}
                      value={manualDeployForm.capital}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, capital: Number(e.target.value) }))}
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Leverage</label>
                    {isSpotMarket ? (
                      <div className="mt-1">
                        <div className="flex items-center gap-2 p-2 rounded border border-yellow-600 bg-yellow-900/20">
                          <span className="text-yellow-300 font-semibold">1x</span>
                          <span className="text-xs text-yellow-400">(Spot: No leverage)</span>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3 mt-1">
                        <input
                          type="range"
                          min={1}
                          max={50}
                          value={manualDeployForm.leverage}
                          onChange={(e) => setManualDeployForm(prev => ({ ...prev, leverage: Number(e.target.value) }))}
                          className="flex-1 accent-green-500"
                        />
                        <span className="w-12 text-sm text-right">{manualDeployForm.leverage}x</span>
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400">Reinvestment %</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={manualDeployForm.reinvestPct}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, reinvestPct: Number(e.target.value) }))}
                    >
                      <option value={0}>0% (Fixed Capital)</option>
                      <option value={25}>25%</option>
                      <option value={50}>50%</option>
                      <option value={75}>75%</option>
                      <option value={100}>100% (Full Compound)</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-gray-400">Profit Goal</label>
                    <div className="flex gap-2 mt-1">
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={manualDeployForm.profitGoalValue === 0 ? '' : manualDeployForm.profitGoalValue}
                        onChange={(e) => {
                          const val = e.target.value;
                          // Allow empty string or valid numbers
                          if (val === '' || /^\d+$/.test(val)) {
                            setManualDeployForm(prev => ({ ...prev, profitGoalValue: val === '' ? 0 : parseInt(val, 10) }));
                          }
                        }}
                        placeholder="Enter profit goal"
                        className="flex-1 rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      />
                      <select
                        value={manualDeployForm.profitGoalUnit}
                        onChange={(e) => setManualDeployForm(prev => ({ ...prev, profitGoalUnit: e.target.value as 'USDT' | '%' }))}
                        className="rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      >
                        <option value="USDT">USDT</option>
                        <option value="%">% ROI</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Section 5: Execution Mode */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">5. Execution Mode <span className="text-xs text-gray-500 font-normal">(Default: Live)</span></h4>
                <div className="flex gap-4">
                  <label className={`flex-1 flex items-center justify-center gap-2 p-3 rounded-lg border-2 cursor-pointer transition-all ${
                    manualDeployForm.mode === 'paper' 
                      ? 'bg-gray-700 border-gray-400 text-white shadow-md ring-2 ring-gray-400/50' 
                      : 'bg-gray-800 border-gray-700 text-gray-400 hover:bg-gray-750 hover:border-gray-600'
                  }`}>
                    <input
                      type="radio"
                      name="execMode"
                      value="paper"
                      checked={manualDeployForm.mode === 'paper'}
                      onChange={() => setManualDeployForm(prev => ({ ...prev, mode: 'paper' }))}
                      className="sr-only"
                    />
                    <span className="text-xl">📝</span>
                    <span className={manualDeployForm.mode === 'paper' ? 'font-bold' : 'font-medium'}>Paper Trading</span>
                  </label>
                  <label className={`flex-1 flex items-center justify-center gap-2 p-3 rounded-lg border-2 cursor-pointer transition-all ${
                    manualDeployForm.mode === 'live' 
                      ? 'bg-red-900 border-red-500 text-white shadow-md ring-2 ring-red-500/50' 
                      : 'bg-gray-800 border-gray-700 text-gray-400 hover:bg-gray-750 hover:border-gray-600'
                  }`}>
                    <input
                      type="radio"
                      name="execMode"
                      value="live"
                      checked={manualDeployForm.mode === 'live'}
                      onChange={() => setManualDeployForm(prev => ({ ...prev, mode: 'live' }))}
                      className="sr-only"
                    />
                    <span className="text-xl">🔴</span>
                    <span className={manualDeployForm.mode === 'live' ? 'font-bold' : 'font-medium'}>Live Trading</span>
                  </label>
                </div>
                {manualDeployForm.mode === 'live' && (
                  <div className="mt-2 text-xs text-red-400 flex items-center gap-1">
                    ⚠️ Live mode will execute REAL trades with REAL money. Proceed with caution.
                  </div>
                )}
              </div>

              {/* Section 6: Autonomous Mode */}
              <div className="border border-purple-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-purple-400 mb-3 flex items-center gap-2">
                  <RefreshCw className="h-4 w-4" />
                  6. Autonomous Mode <span className="text-xs text-gray-500 font-normal">(Optional)</span>
                </h4>
                <div className="space-y-3">
                  <label className="flex items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={manualDeployForm.autoOptimize}
                      onChange={(e) => setManualDeployForm(prev => ({ ...prev, autoOptimize: e.target.checked }))}
                      className="w-5 h-5 rounded border-gray-600 bg-gray-700 text-purple-500 focus:ring-purple-500"
                    />
                    <div>
                      <span className="text-sm font-medium text-white">Enable Auto-Optimization</span>
                      <p className="text-xs text-gray-400">Re-optimize strategy automatically after every trade exit</p>
                    </div>
                  </label>
                  
                  {manualDeployForm.autoOptimize && (
                    <div className="ml-8 p-3 bg-purple-900/20 border border-purple-700/50 rounded">
                      <div className="flex items-center gap-4">
                        <label className="text-xs text-gray-400">Backtest Window:</label>
                        <select
                          className="rounded border border-purple-700 bg-gray-800 text-white p-1.5 text-sm"
                          value={manualDeployForm.autoOptimizeBacktestDays}
                          onChange={(e) => setManualDeployForm(prev => ({ ...prev, autoOptimizeBacktestDays: Number(e.target.value) }))}
                        >
                          <option value={1}>1 Day</option>
                          <option value={2}>2 Days</option>
                          <option value={3}>3 Days</option>
                          <option value={5}>5 Days</option>
                          <option value={7}>7 Days</option>
                        </select>
                      </div>
                      <div className="mt-2 text-xs text-purple-300 space-y-1">
                        <p>🔄 After each trade exit, a full Phase 1 + Phase 2 backtest runs</p>
                        <p>🏆 The new champion strategy is deployed automatically</p>
                        <p>💰 Capital, equity, and trade history are preserved</p>
                        <p>🚀 No manual intervention required</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Config Preview */}
              <div className="bg-gray-900 border border-gray-700 rounded p-3">
                <div className="text-xs text-gray-400 font-mono">
                  <span className="text-green-400">Strategy:</span> {manualDeployForm.maType} {manualDeployForm.fast}/{manualDeployForm.slow} @ 3m
                  {manualDeployForm.useADX && <span className="text-yellow-400"> + ADX≥{manualDeployForm.adxThreshold}</span>}
                  {manualDeployForm.useATR && <span className="text-blue-400"> + SL={manualDeployForm.slMultiplier}x ATR</span>}
                  {manualDeployForm.useTP && <span className="text-purple-400"> + TP={manualDeployForm.tpMultiplier}x SL</span>}
                  {(manualDeployForm.useATR || manualDeployForm.useTP) && <span className="text-gray-400"> ({manualDeployForm.exitMode})</span>}
                  {manualDeployForm.autoOptimize && <span className="text-purple-400"> | 🔄 AUTO-OPTIMIZE ({manualDeployForm.autoOptimizeBacktestDays}D)</span>}
                </div>
              </div>

              {/* Validation Warning */}
              {!isManualDeployValid && (
                <div className="p-3 bg-yellow-900/50 border border-yellow-600 rounded text-sm text-yellow-200">
                  <strong>⚠️ Cannot deploy:</strong>
                  <ul className="mt-1 ml-4 list-disc text-xs">
                    {!manualDeployForm.name.trim() && <li><strong>Soldier name is required</strong></li>}
                    {!manualDeployForm.symbol && <li>Select a coin</li>}
                    {!manualDeployForm.maType && <li>Select MA Type</li>}
                    {manualDeployForm.fast >= manualDeployForm.slow && <li>Fast MA must be less than Slow MA</li>}
                    {!manualDeployForm.accountId && <li>Select an account {accounts.length === 0 && '(no accounts configured!)'}</li>}
                    {manualDeployForm.capital <= 0 && <li>Capital must be greater than 0</li>}
                    {manualDeployForm.profitGoalValue <= 0 && <li>Profit goal must be greater than 0</li>}
                  </ul>
                </div>
              )}

              {/* Actions */}
              <div className="flex justify-end gap-3 pt-2 border-t border-gray-700 mt-2">
                <button
                  onClick={() => setManualDeployOpen(false)}
                  className="px-4 py-2 text-sm rounded bg-gray-700 text-white hover:bg-gray-600"
                >
                  Cancel
                </button>
                <button
                  disabled={!isManualDeployValid || isDeployingSoldier}
                  onClick={deployManualSoldier}
                  className={`px-6 py-2 text-sm font-semibold rounded flex items-center gap-2 ${
                    isManualDeployValid && !isDeployingSoldier
                      ? 'bg-green-600 hover:bg-green-700 text-white' 
                      : 'bg-gray-600 text-gray-400 cursor-not-allowed'
                  }`}
                >
                  {isDeployingSoldier ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      Deploying...
                    </>
                  ) : (
                    <>
                      <PlayCircle className="h-4 w-4" />
                      Deploy Soldier
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reconfigure Soldier Modal */}
      {reconfigureModalOpen && reconfigureSoldier && reconfigureForm && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 overflow-y-auto"
          onClick={(e) => { if (e.target === e.currentTarget) setReconfigureModalOpen(false); }}
        >
          <div 
            className="w-full max-w-2xl bg-gray-800 border border-blue-700 rounded-lg shadow-lg mx-4 my-4 flex flex-col" 
            style={{ maxHeight: '90vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
              <h3 className="text-xl font-bold text-blue-400 flex items-center gap-2">
                <Settings className="h-6 w-6" />
                Reconfigure Soldier: {reconfigureSoldier.symbol}
              </h3>
              <button 
                onClick={() => setReconfigureModalOpen(false)} 
                className="text-gray-300 hover:text-white text-2xl font-bold w-8 h-8 flex items-center justify-center rounded hover:bg-gray-700 transition-colors"
                title="Close (Esc)"
              >
                ×
              </button>
            </div>
            
            {/* Scrollable Content */}
            <div className="overflow-y-auto p-5 flex-1">

            {reconfigureSoldier.openPosition?.direction && (
              <div className="mb-4 p-3 bg-yellow-900/50 border border-yellow-600 rounded text-sm text-yellow-200">
                ⚠️ This soldier has an open position. Changes will take effect AFTER the current position closes.
              </div>
            )}

            <div className="space-y-4">
              {/* New Coin */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-2">New Coin</h4>
                <select
                  className="block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  value={reconfigureForm.symbol}
                  onChange={(e) => setReconfigureForm((prev: any) => ({ ...prev, symbol: e.target.value }))}
                >
                  {futuresSymbols.map(sym => (
                    <option key={sym} value={sym}>{sym}</option>
                  ))}
                </select>
              </div>

              {/* MA Strategy */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-2">MA Strategy</h4>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-gray-400">MA Type</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={reconfigureForm.maType}
                      onChange={(e) => setReconfigureForm((prev: any) => ({ ...prev, maType: e.target.value }))}
                    >
                      {maTypes.map(ma => (
                        <option key={ma} value={ma}>{ma}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-gray-400">Fast MA</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={reconfigureForm.fast}
                      onChange={(e) => setReconfigureForm((prev: any) => ({ ...prev, fast: Number(e.target.value) }))}
                    >
                      {fastPeriods.map(fp => (
                        <option key={fp} value={fp}>{fp}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-gray-400">Slow MA</label>
                    <select
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                      value={reconfigureForm.slow}
                      onChange={(e) => setReconfigureForm((prev: any) => ({ ...prev, slow: Number(e.target.value) }))}
                    >
                      {slowPeriods.map(sp => (
                        <option key={sp} value={sp}>{sp}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Capital & Leverage */}
              <div className="border border-gray-700 rounded p-3 bg-gray-900">
                <h4 className="text-sm font-semibold text-gray-300 mb-2">Capital & Leverage</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-gray-400">Capital (USDT)</label>
                    <input
                      type="number"
                      min={1}
                      value={reconfigureForm.capital}
                      onChange={(e) => setReconfigureForm((prev: any) => ({ ...prev, capital: Number(e.target.value) }))}
                      className="mt-1 block w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-400">Leverage</label>
                    <div className="flex items-center gap-2 mt-1">
                      <input
                        type="range"
                        min={1}
                        max={50}
                        value={reconfigureForm.leverage}
                        onChange={(e) => setReconfigureForm((prev: any) => ({ ...prev, leverage: Number(e.target.value) }))}
                        className="flex-1 accent-blue-500"
                      />
                      <span className="w-10 text-sm text-right">{reconfigureForm.leverage}x</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex justify-end gap-3 pt-2 border-t border-gray-700 mt-2">
                <button
                  onClick={() => setReconfigureModalOpen(false)}
                  className="px-4 py-2 text-sm rounded bg-gray-700 text-white hover:bg-gray-600"
                >
                  Cancel
                </button>
                <button
                  onClick={applyReconfigure}
                  disabled={reconfigureForm.fast >= reconfigureForm.slow}
                  className={`px-6 py-2 text-sm font-semibold rounded flex items-center gap-2 ${
                    reconfigureForm.fast < reconfigureForm.slow
                      ? 'bg-blue-600 hover:bg-blue-700 text-white' 
                      : 'bg-gray-600 text-gray-400 cursor-not-allowed'
                  }`}
                >
                  <Settings className="h-4 w-4" />
                  {reconfigureSoldier.openPosition?.direction ? 'Schedule Reconfigure' : 'Apply Now'}
                </button>
              </div>
            </div>
            </div>{/* End scrollable content */}
          </div>
        </div>
      )}

      {/* Delete Soldier Confirmation Modal */}
      {soldierToDelete && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
          onClick={(e) => { if (e.target === e.currentTarget) setSoldierToDelete(null); }}
        >
          <div className="w-full max-w-md bg-gray-800 border border-red-700 rounded-lg shadow-lg p-5 mx-4">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-red-900/50 rounded-full">
                <Trash2 className="h-6 w-6 text-red-400" />
              </div>
              <h3 className="text-lg font-semibold text-white">Delete Soldier</h3>
            </div>
            
            <p className="text-gray-300 mb-4">
              Delete soldier <span className="font-bold text-white">"{soldierToDelete.name}"</span>?
            </p>
            
            {soldierToDelete.hasPosition && (
              <div className="bg-yellow-900/40 border border-yellow-700 rounded p-3 mb-4">
                <div className="flex items-center gap-2 text-yellow-400 text-sm">
                  <AlertTriangle className="h-4 w-4" />
                  <span className="font-medium">Warning: Active Position</span>
                </div>
                <p className="text-yellow-300/80 text-sm mt-1">
                  This soldier has an open position. The position will NOT be closed automatically.
                </p>
              </div>
            )}
            
            <p className="text-gray-500 text-sm mb-4">
              This action cannot be undone. The soldier will be removed from all records.
            </p>
            
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setSoldierToDelete(null)}
                className="px-4 py-2 text-sm rounded bg-gray-700 text-white hover:bg-gray-600"
              >
                Cancel
              </button>
              <button
                onClick={confirmDeleteSoldier}
                className="px-4 py-2 text-sm rounded bg-red-600 text-white hover:bg-red-700 flex items-center gap-2"
              >
                <Trash2 className="h-4 w-4" />
                Delete Soldier
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Soldier Detail Panel */}
      {selectedSoldier && (() => {
        const soldier = deployedSoldiers.find(s => s.id === selectedSoldier);
        if (!soldier) return null;
        return (
          <SoldierDetailPanel
            soldier={soldier}
            accounts={accounts}
            futuresSymbols={futuresSymbols}
            onClose={() => setSelectedSoldier(null)}
            onUpdate={updateSoldier}
            onPause={pauseSoldier}
            onResume={resumeSoldier}
            onStop={stopSoldier}
            onExitOnly={closeOperationOnly}
            onReassign={reassignSoldier}
          />
        );
      })()}

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 bg-gray-900 text-white border border-gray-700 rounded px-3 py-2 text-sm shadow">
          {toast}
        </div>
      )}
    </div>
  );
};
