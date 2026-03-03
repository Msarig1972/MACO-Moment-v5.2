import { useState, useEffect, useMemo, useRef } from 'react';
import { 
  X, 
  Rocket, 
  AlertTriangle, 
  CheckCircle, 
  User,
  Settings,
  Filter,
  DollarSign,
  Zap,
  RefreshCw
} from 'lucide-react';

interface Account {
  id: string;
  name: string;
  accountId: string;
  type?: 'paper' | 'live';
  balance?: number;
  isConnected?: boolean;
}

interface BacktestConfig {
  symbol: string;
  smoothingLength: number;
  haSmoothingMethod?: string;
  tfCombination: string;
  slType: string;
  tpType: string;
  atrPeriod: number;
  atrSlMultiplier: number;
  atrTpMultiplier: number;
  backtestDays: number;
  checkInterval: string;
  direction: 'long' | 'short' | 'both';
  capital: number;
  leverage: number;
  marketType: string;
  netRoi?: number;
  winRate?: number;
  totalTrades?: number;
  maxDrawdown?: number;
  profitFactor?: number;
  useMacdFilter?: boolean;
  // Original BT parameter space for ReBackTest consistency
  testPeriods?: number[];
  testTfCombinations?: string[];
  testCheckIntervals?: string[];
  testSlTypes?: string[];
  testTpTypes?: string[];
  testSmoothingLengths?: number[];
  testMacdOptions?: boolean[];
  // Recent backtest entry signals for early entry detection
  recentBacktestEntries?: Array<{
    timestamp: number;
    price: number;
    direction: 'long' | 'short';
    tfCombination: string;
    smoothingLength: number;
    useMacd: boolean;
    netPnlPercent?: number;
    exitReason?: string;
  }>;
}

interface ConfluenceSoldierDeploymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDeploy: (config: any) => Promise<void>;
  backtestConfig: BacktestConfig;
  accounts: Account[];
  rank?: number;
}

type HASmoothingMethod = 'EMA';  // Only EMA is implemented for HA smoothing
type ReinvestmentOption = 100 | 50 | 25 | 0;

export function ConfluenceSoldierDeploymentModal({
  isOpen,
  onClose,
  onDeploy,
  backtestConfig,
  accounts,
  rank = 1
}: ConfluenceSoldierDeploymentModalProps) {
  // Form state
  const [soldierName, setSoldierName] = useState('');
  const [selectedAccount, setSelectedAccount] = useState('');
  const [mode, setMode] = useState<'paper' | 'live'>('paper');
  const [showLiveWarning, setShowLiveWarning] = useState(false);
  
  // Core settings
  const [symbol, setSymbol] = useState(backtestConfig.symbol);
  const [marketType, setMarketType] = useState(backtestConfig.marketType || 'Futures USD-M');
  const [direction, setDirection] = useState<'long' | 'short' | 'both'>(backtestConfig.direction);
  const [ltfTimeframe, setLtfTimeframe] = useState<string>('None');
  const [mtfTimeframe, setMtfTimeframe] = useState<string>('None');
  const [htfTimeframe, setHtfTimeframe] = useState<string>('1d');
  const [checkInterval, setCheckInterval] = useState(backtestConfig.checkInterval || '3m');
  
  // Confluence strategy settings - HA uses EMA smoothing only (see IncrementalIndicators.ts)
  const [haSmoothingMethod, setHaSmoothingMethod] = useState<HASmoothingMethod>('EMA');
  const [smoothingLength, setSmoothingLength] = useState(backtestConfig.smoothingLength);
  const [atrPeriod, setAtrPeriod] = useState(backtestConfig.atrPeriod || 14);
  const [slMultiplier, setSlMultiplier] = useState(backtestConfig.atrSlMultiplier || 1.5);
  const [tpMultiplier, setTpMultiplier] = useState(backtestConfig.atrTpMultiplier || 3.0);
  const [enableMacdFilter, setEnableMacdFilter] = useState(backtestConfig.useMacdFilter || false);
  
  // Confluence Filters
  const [enableConfluenceConfirmation, setEnableConfluenceConfirmation] = useState(true);
  const [maxTradeDurationHours, setMaxTradeDurationHours] = useState(0);
  
  // Account & Risk
  const [capital, setCapital] = useState(backtestConfig.capital || 1000);
  const [leverage, setLeverage] = useState(backtestConfig.leverage || 10);
  const [reinvestmentPercent, setReinvestmentPercent] = useState<ReinvestmentOption>(50);
  const [profitGoal, setProfitGoal] = useState(200);
  
  // Autonomous mode
  const [enableAutoOptimization, setEnableAutoOptimization] = useState(false);
  const [optimizationFrequency, setOptimizationFrequency] = useState<'after_trade' | 'every_8h' | 'whichever_first' | 'never'>('never');
  
  // Re-optimization parameter settings (what to test during auto re-backtest)
  // DEFAULT: false = use original BT config exactly (no expansion)
  const [reoptTestAllSlTypes, setReoptTestAllSlTypes] = useState(false);
  const [reoptTestAllTpTypes, setReoptTestAllTpTypes] = useState(false);
  const [reoptTestAllIntervals, setReoptTestAllIntervals] = useState(false);
  const [reoptTestAllSmoothing, setReoptTestAllSmoothing] = useState(false);
  const [reoptTestAllMacd, setReoptTestAllMacd] = useState(false);
  const [reoptTestAllTfCombos, setReoptTestAllTfCombos] = useState(false);
  
  // UI state
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [symbols, setSymbols] = useState<string[]>([]);
  const [loadingSymbols, setLoadingSymbols] = useState(false);

  // Track the last synced config fingerprint to avoid re-render storms
  // (backtestConfig is an inline object, so its reference changes every parent render)
  const lastSyncedFingerprint = useRef<string>('');

  // CRITICAL: Sync ALL state with backtestConfig when it ACTUALLY changes
  // Compare by value (fingerprint) instead of by reference to prevent infinite re-render loops
  useEffect(() => {
    const fingerprint = JSON.stringify({
      s: backtestConfig.symbol,
      sm: backtestConfig.smoothingLength,
      tf: backtestConfig.tfCombination,
      ci: backtestConfig.checkInterval,
      sl: backtestConfig.slType,
      tp: backtestConfig.tpType,
      macd: backtestConfig.useMacdFilter,
      d: backtestConfig.direction,
      c: backtestConfig.capital,
      l: backtestConfig.leverage,
      mt: backtestConfig.marketType
    });
    
    if (fingerprint === lastSyncedFingerprint.current) return;
    lastSyncedFingerprint.current = fingerprint;
    
    // Reset symbol and market settings
    setSymbol(backtestConfig.symbol);
    setMarketType(backtestConfig.marketType || 'Futures USD-M');
    setDirection(backtestConfig.direction);
    
    // Reset strategy settings from backtest
    setSmoothingLength(backtestConfig.smoothingLength);
    setEnableMacdFilter(backtestConfig.useMacdFilter || false);
    setAtrPeriod(backtestConfig.atrPeriod || 14);
    setSlMultiplier(backtestConfig.atrSlMultiplier || 1.5);
    setTpMultiplier(backtestConfig.atrTpMultiplier || 3.0);
    
    // Reset check interval from backtest
    setCheckInterval(backtestConfig.checkInterval || '3m');
    
    // Reset capital and leverage
    setCapital(backtestConfig.capital || 1000);
    setLeverage(backtestConfig.leverage || 10);
    
    // Parse timeframes from tfCombination by VALUE (1h=LTF, 4h=MTF, 1d=HTF)
    if (backtestConfig.tfCombination) {
      const parts = backtestConfig.tfCombination.split('+');
      setLtfTimeframe(parts.includes('1h') ? '1h' : 'None');
      setMtfTimeframe(parts.includes('4h') ? '4h' : 'None');
      setHtfTimeframe(parts.includes('1d') ? '1d' : 'None');
    }
    
    // Reset soldier name to regenerate with new settings
    setSoldierName('');
    
    console.log('[DeployModal] Synced state from backtestConfig:', {
      smoothingLength: backtestConfig.smoothingLength,
      tfCombination: backtestConfig.tfCombination,
      checkInterval: backtestConfig.checkInterval,
      slType: backtestConfig.slType,
      tpType: backtestConfig.tpType,
      useMacdFilter: backtestConfig.useMacdFilter
    });
  }, [backtestConfig]);

  // Set default account
  useEffect(() => {
    if (accounts.length > 0 && !selectedAccount) {
      setSelectedAccount(accounts[0].id);
    }
  }, [accounts, selectedAccount]);

  // Fetch symbols
  useEffect(() => {
    const fetchSymbols = async () => {
      setLoadingSymbols(true);
      try {
        let endpoint = '/api/symbols/futures';
        if (marketType === 'Spot') {
          endpoint = '/api/symbols/spot?quote=USDT';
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
    };
    if (isOpen) fetchSymbols();
  }, [isOpen, marketType]);

  // Generate soldier name following format: [Account Initials]_[Market]_[Leverage]_[Direction]_[Date]_[Sequence]_[Mode]
  const generateSoldierName = useMemo(() => {
    const account = accounts.find(a => a.id === selectedAccount);
    const accountInitials = account?.name?.split(' ').map(w => w[0]).join('').toUpperCase() || 'XX';
    const market = marketType === 'Futures USD-M' ? 'FUT' : 'SPT';
    const lev = `${leverage}X`;
    const dir = direction === 'long' ? 'LO' : direction === 'short' ? 'SH' : 'BO';
    const date = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '');
    // Use a per-day incrementing sequence to avoid collisions when deploying multiple soldiers
    // (rank is combo-rank, not a unique deployment sequence).
    const modeStr = mode === 'live' ? 'LV' : 'PP';
    const seqKey = `confluenceDeploySeq_${accountInitials}_${market}_${lev}_${dir}_${date}_${modeStr}`;
    let seqNum = 1;
    try {
      const current = Number(localStorage.getItem(seqKey) || '0');
      seqNum = Number.isFinite(current) && current >= 1 ? current + 1 : 1;
      // keep within 2 digits
      if (seqNum > 99) seqNum = 1;
      localStorage.setItem(seqKey, String(seqNum));
    } catch {
      // ignore storage errors and fall back to a time-based value
      seqNum = (new Date().getSeconds() % 99) + 1;
    }
    const seq = String(seqNum).padStart(2, '0');
    
    return `${accountInitials}_${market}_${lev}_${dir}_${date}_${seq}_${modeStr}`;
  }, [selectedAccount, accounts, marketType, leverage, direction, mode]);

  // Auto-generate name
  const handleAutoGenerateName = () => {
    setSoldierName(generateSoldierName);
  };

  // Initialize name on open
  useEffect(() => {
    if (isOpen && !soldierName) {
      setSoldierName(generateSoldierName);
    }
  }, [isOpen, generateSoldierName, soldierName]);

  // Validate form
  const validate = (): boolean => {
    const errors: string[] = [];
    
    // Name validation
    const namePattern = /^[A-Z]{2,}_[A-Z]{3}_\d+X_[A-Z]{2}_\d{6}_\d{2}_[A-Z]{2}$/;
    if (!soldierName) {
      errors.push('Soldier name is required');
    } else if (!namePattern.test(soldierName)) {
      errors.push('Soldier name must follow format: XX_XXX_XXX_XX_XXXXXX_XX_XX');
    }
    
    // Account validation
    if (!selectedAccount) {
      errors.push('Account is required - please select a trading account');
    }
    
    // Timeframe validation - at least one TF must be selected
    if (ltfTimeframe === 'None' && mtfTimeframe === 'None' && htfTimeframe === 'None') {
      errors.push('At least one timeframe (LTF, MTF, or HTF) must be selected');
    }
    
    // Capital validation - Binance allows as low as ~$5
    if (capital < (mode === 'paper' ? 1 : 5)) {
      errors.push(`Minimum capital is ${mode === 'paper' ? '$1' : '$5'}`);
    }
    
    // Leverage validation
    if (marketType === 'Spot' && leverage > 1) {
      errors.push('Spot trading does not support leverage');
    }
    
    // Strategy settings validation
    if (smoothingLength < 1 || smoothingLength > 100) {
      errors.push('Smoothing length must be between 1 and 100');
    }
    
    if (atrPeriod < 1) {
      errors.push('ATR period must be at least 1');
    }
    
    setValidationErrors(errors);
    if (errors.length > 0) {
      console.warn('[DeployModal] Validation failed:', errors);
    }
    return errors.length === 0;
  };

  // Handle deploy
  const handleDeploy = async () => {
    console.log('[DeployModal] handleDeploy called:', { soldierName, selectedAccount, mode, showLiveWarning, htfTimeframe, capital });
    if (!validate()) return;
    
    if (mode === 'live' && !showLiveWarning) {
      setShowLiveWarning(true);
      return;
    }
    
    setDeploying(true);
    setError(null);
    
    try {
      // CRITICAL: Use backtestConfig values directly for backtest-derived settings
      // to ensure the deployed soldier matches the backtest exactly
      const deployConfig = {
        name: soldierName,
        symbol,
        accountId: selectedAccount,
        mode,
        direction,
        marketType,
        capital,
        leverage: marketType === 'Spot' ? 1 : leverage,
        reinvestmentRate: reinvestmentPercent / 100,
        profitGoal,
        
        // Timeframes - use 'None' as null for backend
        ltfTimeframe: ltfTimeframe === 'None' ? null : ltfTimeframe,
        mtfTimeframe: mtfTimeframe === 'None' ? null : mtfTimeframe,
        htfTimeframe: htfTimeframe === 'None' ? null : htfTimeframe,
        // CRITICAL: Use backtestConfig.checkInterval directly, not state
        checkInterval: backtestConfig.checkInterval || checkInterval || '3m',
        
        // Confluence strategy settings - CRITICAL: Use backtestConfig values directly
        smoothingLength: backtestConfig.smoothingLength ?? smoothingLength,
        haSmoothingMethod,
        atrPeriod,
        slType: backtestConfig.slType,
        tpType: backtestConfig.tpType,
        slMultiplier,
        tpMultiplier,
        // Store tfCombination from backtest for display
        tfCombination: backtestConfig.tfCombination,
        
        // MACD Filter - CRITICAL: Use backtestConfig value directly
        enableMacdFilter: backtestConfig.useMacdFilter ?? enableMacdFilter,
        
        // Trade Filters
        enableConfluenceConfirmation,
        maxTradeDurationHours: maxTradeDurationHours > 0 ? maxTradeDurationHours : null,
        
        // Autonomous
        autoOptimize: enableAutoOptimization,
        optimizationFrequency,
        
        // Re-optimization parameters (what to test during auto re-backtest)
        reoptimizeConfig: enableAutoOptimization ? {
          testSlTypes: reoptTestAllSlTypes ? ['atr1x', 'atr2x', 'atr3x', 'none'] : ['atr2x'],
          testTpTypes: reoptTestAllTpTypes ? ['none', '2x', '3x', '4x', '5x'] : ['none'],
          testCheckIntervals: reoptTestAllIntervals ? ['3m', '15m', '1h'] : ['1h'],
          testSmoothingLengths: reoptTestAllSmoothing ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [backtestConfig.smoothingLength],
          testMacdOptions: reoptTestAllMacd ? [true, false] : [backtestConfig.useMacdFilter ?? false],
          testTfCombinations: reoptTestAllTfCombos ? ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'] : [backtestConfig.tfCombination]
        } : undefined,
        
        // Backtest reference
        backtestDays: backtestConfig.backtestDays,
        backtestNetRoi: backtestConfig.netRoi,
        backtestWinRate: backtestConfig.winRate,
        backtestMaxDrawdown: backtestConfig.maxDrawdown,
        backtestProfitFactor: backtestConfig.profitFactor,
        
        // Original BT Configuration - stores EXACT parameters from manual backtest for ReBackTest consistency
        originalBTConfig: {
          testPeriods: backtestConfig.testPeriods || [backtestConfig.backtestDays],
          testTfCombinations: backtestConfig.testTfCombinations || [backtestConfig.tfCombination],
          testCheckIntervals: backtestConfig.testCheckIntervals || [backtestConfig.checkInterval],
          testSlTypes: backtestConfig.testSlTypes || [backtestConfig.slType],
          testTpTypes: backtestConfig.testTpTypes || [backtestConfig.tpType],
          testSmoothingLengths: backtestConfig.testSmoothingLengths || [backtestConfig.smoothingLength],
          testMacdOptions: backtestConfig.testMacdOptions || [backtestConfig.useMacdFilter ?? false],
          createdAt: Date.now(),
          source: 'manual_bt' as const
        },
        // Recent backtest entry signals for early entry detection (bypass Trend Start Guard)
        recentBacktestEntries: backtestConfig.recentBacktestEntries || []
      };
      
      console.log('[DeployModal] Deploying with config:', {
        smoothingLength: deployConfig.smoothingLength,
        checkInterval: deployConfig.checkInterval,
        tfCombination: deployConfig.tfCombination,
        enableMacdFilter: deployConfig.enableMacdFilter,
        'backtestConfig.smoothingLength': backtestConfig.smoothingLength,
        'backtestConfig.checkInterval': backtestConfig.checkInterval
      });
      
      await onDeploy(deployConfig);
      
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to deploy soldier');
    } finally {
      setDeploying(false);
      setShowLiveWarning(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div 
        className="bg-neutral-900 border border-neutral-700 rounded-xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="border-b border-neutral-800 px-6 py-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <span className="text-2xl">🎖️</span>
            <div>
              <h2 className="text-lg font-semibold text-white">Deploy Confluence Soldier</h2>
              <div className="flex items-center gap-2 text-sm text-neutral-400">
                <span>{symbol}</span>
                <span>•</span>
                <span className={`${(backtestConfig.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  ROI: {(backtestConfig.netRoi ?? 0).toFixed(2)}%
                </span>
                <span>•</span>
                <span>Rank #{rank}</span>
              </div>
            </div>
          </div>
          <button onClick={onClose} className="text-neutral-400 hover:text-white p-1">
            <X size={24} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* CRITICAL WARNING: No SL with leverage */}
          {backtestConfig.slType === 'none' && leverage >= 2 && (
            <div className="bg-red-600/20 border-2 border-red-500 rounded-lg p-4 animate-pulse">
              <div className="flex items-start gap-3">
                <AlertTriangle className="text-red-500 shrink-0 mt-0.5" size={24} />
                <div>
                  <p className="text-red-400 font-bold text-lg">⚠️ EXTREME RISK: NO STOP LOSS</p>
                  <p className="text-red-300 text-sm mt-1">
                    You are deploying with <strong className="text-red-400">{leverage}x leverage</strong> and <strong className="text-red-400">NO STOP LOSS</strong>.
                  </p>
                  <p className="text-red-300 text-sm mt-1">
                    This configuration can result in <strong className="text-red-400">TOTAL LIQUIDATION</strong> during volatile market moves.
                    A 35% price drop (common in crypto) would cause a {(35 * leverage).toFixed(0)}% loss, potentially wiping out your entire capital.
                  </p>
                  <p className="text-yellow-400 text-sm mt-2 font-medium">
                    🛡️ Recommendation: Go back and select a strategy with SL (Fixed %, ATR 1x, 2x, or 3x).
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Validation Errors */}
          {validationErrors.length > 0 && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4">
              <div className="flex items-start gap-2">
                <AlertTriangle className="text-red-400 shrink-0 mt-0.5" size={18} />
                <div>
                  <p className="text-red-400 font-medium">Please fix the following errors:</p>
                  <ul className="text-red-300 text-sm mt-1 list-disc list-inside">
                    {validationErrors.map((err, i) => <li key={i}>{err}</li>)}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* Section 1: Soldier Identity */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-4">
              <User size={18} className="text-blue-400" />
              <h3 className="text-white font-medium">Soldier Identity</h3>
              <span className="text-xs text-red-400">*Required</span>
            </div>
            
            <div className="flex gap-3">
              <div className="flex-1">
                <label className="text-xs text-neutral-400 block mb-1">Soldier Name</label>
                <input
                  type="text"
                  value={soldierName}
                  onChange={(e) => setSoldierName(e.target.value.toUpperCase())}
                  placeholder="e.g., MR_FUT_10X_LO_260122_01_PP"
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm font-mono"
                />
                <p className="text-[10px] text-neutral-500 mt-1">
                  Format: [Account]_[Market]_[Leverage]_[Direction]_[Date]_[Seq]_[Mode]
                </p>
              </div>
              <div className="flex items-end">
                <button
                  onClick={handleAutoGenerateName}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm flex items-center gap-2"
                >
                  <RefreshCw size={14} />
                  Auto-Generate
                </button>
              </div>
            </div>
          </div>

          {/* Section 2: Core Settings */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-4">
              <Settings size={18} className="text-purple-400" />
              <h3 className="text-white font-medium">Core Settings</h3>
            </div>
            
            <div className="grid grid-cols-4 gap-4">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Coin</label>
                <select
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  disabled={loadingSymbols}
                >
                  <option value={symbol}>{symbol}</option>
                  {symbols.filter(s => s !== symbol).map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Market Type</label>
                <select
                  value={marketType}
                  onChange={(e) => setMarketType(e.target.value)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                >
                  <option value="Futures USD-M">Futures USD-M</option>
                  <option value="Spot">Spot</option>
                </select>
              </div>
              
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Direction</label>
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as any)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                >
                  <option value="long">Long Only</option>
                  <option value="short">Short Only</option>
                  <option value="both">Both</option>
                </select>
              </div>
              
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Check Interval</label>
                <select
                  value={checkInterval}
                  onChange={(e) => setCheckInterval(e.target.value)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  title="How often to check for trading signals"
                >
                  <option value="3m">3m</option>
                  <option value="15m">15m</option>
                  <option value="1h">1h</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4 mt-4">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">LTF (Signal)</label>
                <select
                  value={ltfTimeframe}
                  onChange={(e) => setLtfTimeframe(e.target.value)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  title="Low timeframe for entry signals. Select 'None' to skip."
                >
                  <option value="None">None</option>
                  <option value="1h">1h</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-neutral-400 block mb-1">MTF (Confirm)</label>
                <select
                  value={mtfTimeframe}
                  onChange={(e) => setMtfTimeframe(e.target.value)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  title="Mid timeframe for trend confirmation. Select 'None' to skip."
                >
                  <option value="None">None</option>
                  <option value="4h">4h</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-neutral-400 block mb-1">HTF (Trend)</label>
                <select
                  value={htfTimeframe}
                  onChange={(e) => setHtfTimeframe(e.target.value)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  title="High timeframe for overall trend direction"
                >
                  <option value="None">None</option>
                  <option value="1d">1d</option>
                </select>
              </div>
            </div>
          </div>

          {/* Section 3: Confluence Strategy Settings */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-4">
              <Zap size={18} className="text-amber-400" />
              <h3 className="text-white font-medium">Confluence Strategy Settings</h3>
              <span className="text-xs text-red-400">*Required</span>
            </div>
            
            {/* HA Config */}
            <div className="mb-4">
              <h4 className="text-sm text-neutral-300 mb-2">Heikin-Ashi Configuration</h4>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">HA Smoothing Method</label>
                  <div 
                    className="w-full bg-neutral-700/50 border border-neutral-600 rounded-lg px-3 py-2 text-neutral-300 text-sm cursor-not-allowed"
                    title="Only EMA smoothing is implemented for Heikin-Ashi calculation"
                  >
                    EMA (Fixed)
                  </div>
                  <p className="text-xs text-neutral-500 mt-1">Uses EMA smoothing as defined in IncrementalIndicators</p>
                </div>
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Smoothing Length</label>
                  <input
                    type="number"
                    value={smoothingLength}
                    onChange={(e) => setSmoothingLength(parseInt(e.target.value) || 10)}
                    min={1}
                    max={100}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  />
                </div>
              </div>
            </div>
            
            {/* ATR Settings */}
            <div className="mb-4">
              <h4 className="text-sm text-neutral-300 mb-2">ATR Settings</h4>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">ATR Period</label>
                  <input
                    type="number"
                    value={atrPeriod}
                    onChange={(e) => setAtrPeriod(parseInt(e.target.value) || 14)}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">SL Multiplier</label>
                  <input
                    type="number"
                    value={slMultiplier}
                    onChange={(e) => setSlMultiplier(parseFloat(e.target.value) || 1.5)}
                    step={0.1}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">TP Multiplier</label>
                  <input
                    type="number"
                    value={tpMultiplier}
                    onChange={(e) => setTpMultiplier(parseFloat(e.target.value) || 3.0)}
                    step={0.1}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                  />
                </div>
              </div>
            </div>
            
            {/* MACD Histogram Filter */}
            <div className="border-t border-neutral-700 pt-4">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="enableMacdFilter"
                  checked={enableMacdFilter}
                  onChange={(e) => setEnableMacdFilter(e.target.checked)}
                  className="w-4 h-4 rounded bg-neutral-700 border-neutral-600"
                />
                <div>
                  <label htmlFor="enableMacdFilter" className="text-sm text-neutral-300 cursor-pointer">Enable MACD Histogram Filter</label>
                  <p className="text-xs text-neutral-500">When enabled, requires MACD histogram confirmation before entry (fixed: 12, 26, 9)</p>
                </div>
              </div>
            </div>
          </div>

          {/* Section 4: Trade Filters */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-4">
              <Filter size={18} className="text-cyan-400" />
              <h3 className="text-white font-medium">Trade Filters</h3>
            </div>
            
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="enableConfluence"
                  checked={enableConfluenceConfirmation}
                  onChange={(e) => setEnableConfluenceConfirmation(e.target.checked)}
                  className="w-4 h-4 rounded bg-neutral-700 border-neutral-600"
                  title="When checked, all active timeframes must confirm the trend direction before entry"
                />
                <div>
                  <label htmlFor="enableConfluence" className="text-sm text-neutral-300 cursor-pointer">Require All Timeframes to Agree</label>
                  <p className="text-xs text-neutral-500">All active timeframes (LTF, MTF, HTF) must confirm trend direction before entering a trade</p>
                </div>
              </div>
              
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm text-neutral-300">Max Trade Duration</label>
                  <p className="text-xs text-neutral-500">Auto-exits position after specified hours (0 = no limit)</p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={maxTradeDurationHours}
                    onChange={(e) => setMaxTradeDurationHours(parseInt(e.target.value) || 0)}
                    placeholder="0"
                    min={0}
                    title="Auto-exits position after specified hours (0 = no limit)"
                    className="w-20 bg-neutral-700 border border-neutral-600 rounded px-2 py-1 text-white text-sm text-center"
                  />
                  <span className="text-xs text-neutral-400">hours</span>
                </div>
              </div>
            </div>
          </div>

          {/* Section 5: Account & Risk */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-4">
              <DollarSign size={18} className="text-emerald-400" />
              <h3 className="text-white font-medium">Account & Risk</h3>
            </div>
            
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Account <span className="text-red-400">*</span></label>
                <select
                  value={selectedAccount}
                  onChange={(e) => setSelectedAccount(e.target.value)}
                  className={`w-full bg-neutral-700 border rounded-lg px-3 py-2 text-white text-sm ${
                    !selectedAccount ? 'border-red-500' : 'border-neutral-600'
                  }`}
                  title="Select trading account"
                >
                  <option value="">Select account...</option>
                  {accounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} {a.type ? `(${a.type === 'paper' ? '📝 Paper' : '💰 Live'})` : ''} {a.balance ? `$${a.balance.toFixed(2)}` : ''} {a.isConnected === false ? '⚠️' : ''}
                    </option>
                  ))}
                </select>
                {!selectedAccount && (
                  <p className="text-xs text-red-400 mt-1">Account is required</p>
                )}
              </div>
              
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Capital (USDT)</label>
                <input
                  type="number"
                  value={capital}
                  onChange={(e) => setCapital(parseFloat(e.target.value) || 1000)}
                  min={mode === 'paper' ? 1 : 5}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                />
              </div>
            </div>
            
            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Leverage</label>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={1}
                    max={marketType === 'Spot' ? 1 : 10}
                    value={leverage}
                    onChange={(e) => setLeverage(parseInt(e.target.value))}
                    disabled={marketType === 'Spot'}
                    className="flex-1"
                  />
                  <span className="text-white font-medium w-12 text-center">{leverage}x</span>
                </div>
              </div>
              
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Reinvestment %</label>
                <select
                  value={reinvestmentPercent}
                  onChange={(e) => setReinvestmentPercent(parseInt(e.target.value) as ReinvestmentOption)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                >
                  <option value={100}>100% (Full Compound)</option>
                  <option value={50}>50%</option>
                  <option value={25}>25%</option>
                  <option value={0}>0% (No Reinvest)</option>
                </select>
              </div>
              
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Profit Goal (USDT)</label>
                <input
                  type="number"
                  value={profitGoal}
                  onChange={(e) => setProfitGoal(parseFloat(e.target.value) || 0)}
                  min={0}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white text-sm"
                />
              </div>
            </div>
          </div>

          {/* Section 6: Execution Mode */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <h3 className="text-white font-medium mb-4">Execution Mode</h3>
            
            <div className="flex gap-4">
              <button
                onClick={() => { setMode('paper'); setShowLiveWarning(false); }}
                className={`flex-1 py-4 rounded-lg border-2 transition-all ${
                  mode === 'paper'
                    ? 'bg-blue-600/20 border-blue-500 text-blue-400'
                    : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:border-neutral-600'
                }`}
              >
                <div className="text-center">
                  <span className="text-2xl">📝</span>
                  <div className="font-medium mt-1">Paper Trading</div>
                  <div className="text-xs mt-1 opacity-70">Simulated trades, no real orders</div>
                </div>
              </button>
              
              <button
                onClick={() => setMode('live')}
                className={`flex-1 py-4 rounded-lg border-2 transition-all ${
                  mode === 'live'
                    ? 'bg-red-600/20 border-red-500 text-red-400'
                    : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:border-neutral-600'
                }`}
              >
                <div className="text-center">
                  <div className="flex items-center justify-center gap-2">
                    <span className="text-2xl">💰</span>
                    <AlertTriangle size={16} className="text-red-400" />
                  </div>
                  <div className="font-medium mt-1">Live Trading</div>
                  <div className="text-xs mt-1 opacity-70">Real orders with real money</div>
                </div>
              </button>
            </div>

            {mode === 'live' && (
              <div className="mt-4 bg-red-500/10 border border-red-500/30 rounded-lg p-4 flex items-start gap-3">
                <AlertTriangle className="text-red-400 shrink-0 mt-0.5" size={20} />
                <div className="text-red-300 text-sm">
                  <strong className="text-red-400">⚠️ Warning:</strong> Live mode will execute REAL trades with REAL money. 
                  Proceed with caution. Ensure you have tested thoroughly with paper trading first.
                </div>
              </div>
            )}
          </div>

          {/* Section 7: Autonomous Mode */}
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-4">
              <RefreshCw size={18} className="text-orange-400" />
              <h3 className="text-white font-medium">Autonomous Mode</h3>
              <span className="text-xs text-neutral-400">(Optional)</span>
            </div>
            
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="enableAutoOpt"
                  checked={enableAutoOptimization}
                  onChange={(e) => setEnableAutoOptimization(e.target.checked)}
                  className="w-4 h-4 rounded bg-neutral-700 border-neutral-600"
                />
                <div>
                  <label htmlFor="enableAutoOpt" className="text-sm text-neutral-300">Enable Auto-Optimization</label>
                  <p className="text-xs text-neutral-500">Re-optimize strategy automatically based on market conditions</p>
                </div>
              </div>
              
              {enableAutoOptimization && (
                <div className="ml-7 space-y-4">
                  <div>
                    <label className="text-xs text-neutral-400 block mb-1">Optimization Frequency</label>
                    <select
                      value={optimizationFrequency}
                      onChange={(e) => setOptimizationFrequency(e.target.value as any)}
                      className="w-48 bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-white text-sm"
                    >
                      <option value="after_trade">After each trade</option>
                      <option value="every_8h">Every 8 hours</option>
                      <option value="whichever_first">After each trade OR every 8 hours (whichever comes first)</option>
                      <option value="never">Never</option>
                    </select>
                  </div>
                  
                  {/* Original Backtest Configuration - EXACT parameters from Manual BT */}
                  <div className="border-t border-neutral-700 pt-3">
                    <label className="text-xs text-neutral-400 block mb-2">📋 Original Backtest Configuration (ReBackTest will use these EXACT parameters)</label>
                    <div className="bg-neutral-800/50 rounded-lg p-3 text-xs space-y-1">
                      <div className="flex justify-between">
                        <span className="text-neutral-500">TF Combinations:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testTfCombinations || [backtestConfig.tfCombination]).join(', ')}]</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">Check Intervals:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testCheckIntervals || [backtestConfig.checkInterval]).join(', ')}]</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">SL Types:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testSlTypes || [backtestConfig.slType]).join(', ')}]</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">TP Types:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testTpTypes || [backtestConfig.tpType]).join(', ')}]</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">Smoothing:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testSmoothingLengths || [backtestConfig.smoothingLength]).join(', ')}]</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">MACD Options:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testMacdOptions || [backtestConfig.useMacdFilter]).map(v => v ? 'ON' : 'OFF').join(', ')}]</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">Test Periods:</span>
                        <span className="text-cyan-400 font-mono">[{(backtestConfig.testPeriods || [backtestConfig.backtestDays]).join(', ')}] days</span>
                      </div>
                    </div>
                  </div>
                  
                  {/* Re-optimization Parameters - expand beyond original config */}
                  <div className="border-t border-neutral-700 pt-3">
                    <label className="text-xs text-neutral-400 block mb-2">🔄 Expand Re-optimization Beyond Original Config (optional)</label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reoptTestAllSlTypes}
                          onChange={(e) => setReoptTestAllSlTypes(e.target.checked)}
                          className="w-3 h-3 rounded bg-neutral-700 border-neutral-600"
                        />
                        Expand SL Types ({reoptTestAllSlTypes ? '5' : (backtestConfig.testSlTypes || [backtestConfig.slType]).length})
                      </label>
                      <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reoptTestAllTpTypes}
                          onChange={(e) => setReoptTestAllTpTypes(e.target.checked)}
                          className="w-3 h-3 rounded bg-neutral-700 border-neutral-600"
                        />
                        Expand TP Types ({reoptTestAllTpTypes ? '5' : (backtestConfig.testTpTypes || [backtestConfig.tpType]).length})
                      </label>
                      <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reoptTestAllIntervals}
                          onChange={(e) => setReoptTestAllIntervals(e.target.checked)}
                          className="w-3 h-3 rounded bg-neutral-700 border-neutral-600"
                        />
                        Expand Intervals ({reoptTestAllIntervals ? '3' : (backtestConfig.testCheckIntervals || [backtestConfig.checkInterval]).length})
                      </label>
                      <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reoptTestAllSmoothing}
                          onChange={(e) => setReoptTestAllSmoothing(e.target.checked)}
                          className="w-3 h-3 rounded bg-neutral-700 border-neutral-600"
                        />
                        Expand Smoothing ({reoptTestAllSmoothing ? '1-10' : (backtestConfig.testSmoothingLengths || [backtestConfig.smoothingLength]).join(',')})
                      </label>
                      <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reoptTestAllMacd}
                          onChange={(e) => setReoptTestAllMacd(e.target.checked)}
                          className="w-3 h-3 rounded bg-neutral-700 border-neutral-600"
                        />
                        Expand MACD ({reoptTestAllMacd ? 'ON/OFF' : (backtestConfig.testMacdOptions || [backtestConfig.useMacdFilter]).map(v => v ? 'ON' : 'OFF').join('/')})
                      </label>
                      <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reoptTestAllTfCombos}
                          onChange={(e) => setReoptTestAllTfCombos(e.target.checked)}
                          className="w-3 h-3 rounded bg-neutral-700 border-neutral-600"
                        />
                        Expand TF Combos ({reoptTestAllTfCombos ? '7' : (backtestConfig.testTfCombinations || [backtestConfig.tfCombination]).length})
                      </label>
                    </div>
                    <p className="text-xs text-neutral-500 mt-2">
                      ~{(reoptTestAllSmoothing ? 10 : (backtestConfig.testSmoothingLengths || [backtestConfig.smoothingLength]).length) * 
                        (reoptTestAllMacd ? 2 : (backtestConfig.testMacdOptions || [backtestConfig.useMacdFilter]).length) * 
                        (reoptTestAllTfCombos ? 7 : (backtestConfig.testTfCombinations || [backtestConfig.tfCombination]).length) * 
                        (reoptTestAllSlTypes ? 5 : (backtestConfig.testSlTypes || [backtestConfig.slType]).length) * 
                        (reoptTestAllTpTypes ? 5 : (backtestConfig.testTpTypes || [backtestConfig.tpType]).length) * 
                        (reoptTestAllIntervals ? 3 : (backtestConfig.testCheckIntervals || [backtestConfig.checkInterval]).length)} combinations per re-backtest
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-neutral-800 px-6 py-4 flex items-center justify-between shrink-0 bg-neutral-900">
          <div className="text-sm text-neutral-400">
            {backtestConfig.totalTrades && (
              <span>Backtest: {backtestConfig.totalTrades} trades | {(backtestConfig.winRate ?? 0).toFixed(1)}% win rate</span>
            )}
          </div>
          
          <div className="flex items-center gap-3">
            {/* Validation errors near deploy button so user can see them */}
            {validationErrors.length > 0 && (
              <div className="text-red-400 text-xs mr-2 max-w-[300px]">
                {validationErrors.map((err, i) => <div key={i}>⚠ {err}</div>)}
              </div>
            )}
            <button
              onClick={onClose}
              className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg"
            >
              Cancel
            </button>
            
            {showLiveWarning ? (
              <button
                onClick={handleDeploy}
                disabled={deploying}
                className="px-6 py-2 bg-red-600 hover:bg-red-500 disabled:bg-neutral-600 text-white font-medium rounded-lg flex items-center gap-2"
              >
                {deploying ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Deploying...
                  </>
                ) : (
                  <>
                    <AlertTriangle size={16} />
                    Confirm Live Deploy
                  </>
                )}
              </button>
            ) : (
              <button
                onClick={handleDeploy}
                disabled={deploying}
                className={`px-6 py-2 font-medium rounded-lg flex items-center gap-2 ${
                  mode === 'live' 
                    ? 'bg-red-600 hover:bg-red-500 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                } disabled:bg-neutral-600`}
              >
                {deploying ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Deploying...
                  </>
                ) : (
                  <>
                    <Rocket size={16} />
                    Deploy Soldier
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Error Display */}
        {error && (
          <div className="absolute bottom-20 left-6 right-6 bg-red-500/90 text-white rounded-lg p-3 flex items-center gap-2">
            <AlertTriangle size={16} />
            <span>{error}</span>
            <button onClick={() => setError(null)} className="ml-auto">×</button>
          </div>
        )}
      </div>
    </div>
  );
}
