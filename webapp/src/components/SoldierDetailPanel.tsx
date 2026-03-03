import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  X, Activity, Settings, TrendingUp, FileText, RefreshCw, 
  Play, Pause, Square, Download, ArrowRightLeft, AlertTriangle,
  CheckCircle, Clock, DollarSign, Target, Percent
} from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine
} from 'recharts';

// Signal Log Entry Interface - LIVE trading decision journal
interface SignalLogEntry {
  timestamp: string;           // System time when evaluated
  candleTimestamp: number;     // Candle close timestamp (use this for display)
  candleClose: number;         // Candle close price
  symbol: string;
  position: 'flat' | 'long' | 'short';
  
  // MA Values - native Binance precision
  fastMA: number;
  slowMA: number;
  
  // ADX Indicator (optional)
  adxValue: number | null;
  adxThreshold: number | null;
  adxStatus: 'STRONG' | 'WEAK' | 'N/A';
  
  // ATR/Risk Indicator (optional)
  atrValue: number | null;
  slMultiplier: number | null;
  tpMultiplier: number | null;
  
  // Strategy Config
  exitMode: string;
  directionFilter: 'long' | 'short' | 'both';
  
  // Signal & Action
  signal: 'Long' | 'Short' | 'None';
  action: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_LONG' | 'EXIT_SHORT' | 'HOLD' | 'BLOCKED_DIRECTION' | 'BLOCKED_EXIT_ONLY' | 'BLOCKED_ADX';
  reason: string;
  
  // Strategy Info
  activeStrategy: string;
  pendingStrategy?: string;
  
  // Capital & Execution
  capitalAllocated: number;
  leverage: number;
  positionSize: number;
  signalPrice: number;
  
  // Order Execution
  orderSubmitted: boolean;
  orderFilled: boolean;
  fillPrice?: number;
  slippagePercent?: number;
  
  // Source
  source: 'LIVE' | 'PAPER';
  
  // Gap-fill tracking
  isBackfilled?: boolean;
  status?: 'Live' | 'Backfilled' | 'Skipped';
  
  // Re-optimization tracking
  reoptimizedAfterExit?: {
    ran: boolean;
    changed: boolean;
    oldStrategy?: string;
    newStrategy?: string;
  };
}

// Trade Log Entry Interface - enhanced with real Binance execution data
interface TradeLogEntry {
  id: string;
  timestamp: string;
  type: 'ENTRY' | 'EXIT' | 'REASSIGN' | 'RECONFIG';
  symbol: string;
  direction: 'LONG' | 'SHORT';
  
  // Entry data
  entryPrice?: number;
  entrySignalPrice?: number;
  entrySlippagePercent?: number;
  entryFees?: number;
  entryOrderId?: string;
  
  // Exit data
  exitPrice?: number;
  exitSignalPrice?: number;
  exitSlippagePercent?: number;
  exitFees?: number;
  exitOrderId?: string;
  
  // Legacy fields (for compatibility)
  size: number;
  fees: number;
  slippage: number;
  grossPnl: number;
  netPnl: number;
  
  // P&L breakdown
  grossPnlPercent?: number;
  pnlPercent?: number;
  pnlDollar?: number;
  totalFees?: number;
  
  // Source tracking - CRITICAL for filtering
  source?: 'BT' | 'LIVE' | 'PAPER';
  isBacktest?: boolean;
  
  // Strategy snapshot
  strategySnapshot: {
    maType: string;
    fast: number;
    slow: number;
    useADX?: boolean;
    adxThreshold?: number;
    useATR?: boolean;
    slMultiplier?: number;
    useTP?: boolean;
    tpMultiplier?: number;
    exitMode?: string;
  };
  
  // Capital tracking
  capitalAtEntry?: number;
  leverage?: number;
  positionSize?: number;
  
  // Money Management (populated on exit)
  capitalBefore?: number;
  capitalAfter?: number;
  equityAfter?: number;
  reinvestmentRate?: number;
  reinvestAmount?: number;
  isProfit?: boolean;
  
  note?: string;
}

// Soldier interface
interface Soldier {
  id: string;
  name: string;
  symbol: string;
  maType: string;
  fast: number;
  slow: number;
  accountId: string;
  capital: number;
  initialCapital: number;
  leverage: number;
  status: 'active' | 'paused' | 'exit_only' | 'stopped';
  mode: 'paper' | 'live';
  createdAt: string;
  // Market type: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'
  marketType?: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC';
  currentPnl: number;
  equity: number;
  profitLocked: number;
  openPosition: { direction: 'LONG' | 'SHORT' | null; entryPrice: number | null; size: number | null; entryTime: string | null };
  lastSignalTime: string | null;
  pendingReconfigure: any | null;
  pendingReassign: {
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
  tradeLog: TradeLogEntry[];
  direction: 'long' | 'short' | 'both';
  useADX: boolean;
  adxThreshold: number;
  useATR: boolean;
  slMultiplier: number;
  useTP: boolean;
  tpMultiplier: number;
  exitMode: string;
  profitGoal: number;
  maxDrawdown: number;
  winRate: number;
  totalTrades: number;
  winningTrades: number;
  // Phase 1 enhancements
  signalLog: SignalLogEntry[];
  reinvestmentRate: number;
  lastReconfigTimestamp: number | null;
  // Autonomous mode settings
  autoOptimize?: boolean;
  autoOptimizeBacktestDays?: number;
  reoptimizeCount?: number;
  lastReoptimizeTimestamp?: number | null;
  // Original BT Configuration for ReBackTest consistency
  originalBTConfig?: {
    testPeriods: number[];
    testTfCombinations: string[];
    testCheckIntervals: string[];
    testSlTypes: string[];
    testTpTypes: string[];
    testSmoothingLengths: number[];
    testMacdOptions: boolean[];
    createdAt: number;
    source: 'manual_bt' | 'deployment_modal' | 'legacy';
  };
  // Risk settings
  maxDailyTrades?: number;
}

interface SoldierDetailPanelProps {
  soldier: Soldier;
  accounts: Array<{ id: string; displayName?: string; name?: string; exchange: string }>;
  futuresSymbols: string[];
  onClose: () => void;
  onUpdate: (soldierId: string, updates: Partial<Soldier>) => void;
  onPause: (soldierId: string) => void;
  onResume: (soldierId: string) => void;
  onStop: (soldierId: string) => void;
  onExitOnly: (soldierId: string) => void;
  onReassign: (soldierId: string, reassignConfig: Soldier['pendingReassign']) => void;
}

type TabType = 'overview' | 'configure' | 'performance' | 'tradelog' | 'signallog' | 'reassign';

const maTypes = ['SMA', 'EMA', 'WMA', 'HMA'];
const fastPeriods = [10, 20, 30, 40, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350];
const slowPeriods = [50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350, 400, 450, 500, 550, 600, 650, 700, 750];

export function SoldierDetailPanel({ 
  soldier, 
  accounts, 
  futuresSymbols,
  onClose, 
  onUpdate, 
  onPause, 
  onResume, 
  onStop,
  onExitOnly,
  onReassign 
}: SoldierDetailPanelProps) {
  const [activeTab, setActiveTab] = useState<TabType>('overview');
  
  // Configure form state
  const [configForm, setConfigForm] = useState({
    symbol: soldier.symbol,
    maType: soldier.maType,
    fast: soldier.fast,
    slow: soldier.slow,
    useADX: soldier.useADX,
    adxThreshold: soldier.adxThreshold,
    useATR: soldier.useATR,
    slMultiplier: soldier.slMultiplier,
    useTP: soldier.useTP,
    tpMultiplier: soldier.tpMultiplier,
    capital: soldier.capital,
    profitGoal: soldier.profitGoal,
    leverage: soldier.leverage || 1,
    maxDailyTrades: (soldier as any).maxDailyTrades || 0
  });
  
  // Reassign form state
  const [reassignForm, setReassignForm] = useState({
    symbol: '',
    maType: 'SMA',
    fast: 50,
    slow: 200,
    useADX: false,
    adxThreshold: 25,
    useATR: false,
    slMultiplier: 1.0,
    useTP: false,
    tpMultiplier: 2
  });
  
  // Trade log filter state - toggle for showing backtest trades
  const [showBacktestTrades, setShowBacktestTrades] = useState(false);
  
  // Signal log filter state
  const [signalFilter, setSignalFilter] = useState<'all' | 'actions' | 'entries' | 'exits' | 'signals' | 'backfilled'>('all');

  const account = accounts.find(a => a.id === soldier.accountId);
  const accountName = account?.displayName || account?.name || soldier.accountId || 'Unknown';

  // Safe numeric getters with fallbacks
  const safeNum = (val: number | undefined | null, fallback = 0) => val ?? fallback;
  const equity = safeNum(soldier.equity, soldier.capital ?? 0);
  const initialCapital = safeNum(soldier.initialCapital, soldier.capital ?? 0);
  const currentPnl = safeNum(soldier.currentPnl);
  const profitLocked = safeNum(soldier.profitLocked);
  const profitGoal = safeNum(soldier.profitGoal);
  const totalTrades = safeNum(soldier.totalTrades);
  const winningTrades = safeNum(soldier.winningTrades);
  const winRate = safeNum(soldier.winRate);
  const maxDrawdown = safeNum(soldier.maxDrawdown);
  const leverage = safeNum(soldier.leverage, 1);
  
  // Transform backtest TradeRecord → frontend TradeLogEntry format
  // Handles both old backtest format and new live trade format
  // IMPORTANT: Apply leverage to convert native returns to leveraged returns
  const rawTradeLog = soldier.tradeLog ?? [];
  const capitalBase = initialCapital > 0 ? initialCapital : 1000;
  
  // Extended TradeLogEntry with isBacktest flag
  interface ExtendedTradeLogEntry extends TradeLogEntry {
    isBacktest: boolean;
  }
  
  const tradeLog: ExtendedTradeLogEntry[] = rawTradeLog.map((t: any, idx: number) => {
    // Check if trade has explicit isBacktest flag (from backend)
    // If not, detect based on format (backtest has entryTime/entryTimestamp, live has timestamp)
    const hasExplicitFlag = t.isBacktest !== undefined;
    const isBacktestFormat = t.entryTime !== undefined || t.entryTimestamp !== undefined;
    const isBacktest = hasExplicitFlag ? t.isBacktest : isBacktestFormat;
    
    if (isBacktestFormat && !hasExplicitFlag) {
      // Convert backtest TradeRecord → TradeLogEntry
      // Backtest returns are NATIVE (unleveraged) - must multiply by leverage
      // Formula: leveragedPnl = nativeReturnPercent * leverage * capital
      const nativeNetPct = t.netPnlPercent ?? t.netPnl ?? 0;
      const nativeGrossPct = t.grossPnlPercent ?? t.grossPnl ?? 0;
      const nativeFeePct = t.feesPercent ?? t.fees ?? 0;
      const nativeSlippagePct = t.slippagePercent ?? 0;
      
      // Apply leverage to get actual dollar P&L
      const netPnlDollar = (nativeNetPct / 100) * leverage * capitalBase;
      const grossPnlDollar = (nativeGrossPct / 100) * leverage * capitalBase;
      const feesDollar = (nativeFeePct / 100) * leverage * capitalBase;
      const slippageDollar = (nativeSlippagePct / 100) * leverage * capitalBase;
      
      return {
        id: String(t.id ?? idx + 1),
        timestamp: t.exitTime || t.entryTime || new Date(t.exitTimestamp || t.entryTimestamp || 0).toISOString(),
        type: 'EXIT' as const, // Backtest records are completed trades (exits)
        symbol: soldier.symbol, // Use soldier's symbol since backtest doesn't include it per-trade
        direction: (t.direction?.toUpperCase() || 'LONG') as 'LONG' | 'SHORT',
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        size: capitalBase * leverage, // Leveraged position size
        fees: feesDollar,
        slippage: slippageDollar,
        grossPnl: grossPnlDollar,
        netPnl: netPnlDollar,
        isBacktest: true, // Mark as backtest trade
        strategySnapshot: {
          maType: soldier.maType || soldier.strategy?.maType || 'SMA',
          fast: soldier.fast || soldier.strategy?.fast || 50,
          slow: soldier.slow || soldier.strategy?.slow || 200,
          useADX: soldier.useADX ?? false,
          adxThreshold: soldier.adxThreshold,
          useATR: soldier.useATR ?? false,
          slMultiplier: soldier.slMultiplier,
          useTP: soldier.useTP ?? false,
          tpMultiplier: soldier.tpMultiplier
        },
        note: t.exitReason || t.note || ''
      };
    } else {
      // Already in correct format (from backend with isBacktest flag or live trade)
      return {
        id: String(t.id ?? idx + 1),
        timestamp: t.timestamp || t.exitTime || new Date().toISOString(),
        type: t.type || 'EXIT',
        symbol: t.symbol || soldier.symbol,
        direction: (t.direction?.toUpperCase() || 'LONG') as 'LONG' | 'SHORT',
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        size: t.size ?? 0,
        fees: t.fees ?? 0,
        slippage: t.slippage ?? 0,
        grossPnl: t.grossPnl ?? 0,
        netPnl: t.netPnl ?? 0,
        isBacktest: isBacktest, // Preserve or infer backtest flag
        strategySnapshot: t.strategySnapshot || {
          maType: soldier.maType,
          fast: soldier.fast,
          slow: soldier.slow,
          useADX: soldier.useADX,
          useATR: soldier.useATR,
          useTP: soldier.useTP
        },
        note: t.note || ''
      };
    }
  });
  
  // Separate backtest and live trades
  const backtestTrades = tradeLog.filter(t => t.isBacktest);
  const liveTrades = tradeLog.filter(t => !t.isBacktest);

  // ============================================
  // RECALCULATE ALL METRICS FROM LIVE TRADES ONLY
  // (Backtest trades are for context, not performance)
  // ============================================
  
  // Calculate cumulative P&L from LIVE trades only (leveraged, in dollars)
  const livePnl = liveTrades
    .filter(t => t.type === 'EXIT') // Only count completed trades
    .reduce((sum, t) => sum + (t.netPnl ?? 0), 0);
  
  // Backtest P&L for reference (not used in display metrics)
  const backtestPnl = backtestTrades
    .filter(t => t.type === 'EXIT')
    .reduce((sum, t) => sum + (t.netPnl ?? 0), 0);
  
  // Calculate equity from initial capital + LIVE P&L only
  // Equity starts fresh at deployment time, not from backtest end
  const calculatedEquity = capitalBase + livePnl;
  
  // Calculate ROI based on LIVE returns only
  const calculatedRoi = capitalBase > 0 
    ? (livePnl / capitalBase) * 100 
    : 0;
  
  // Count LIVE trades and wins only
  const calculatedTotalTrades = liveTrades.filter(t => t.type === 'EXIT').length;
  const calculatedWinningTrades = liveTrades.filter(t => t.type === 'EXIT' && (t.netPnl ?? 0) > 0).length;
  const calculatedWinRate = calculatedTotalTrades > 0 
    ? (calculatedWinningTrades / calculatedTotalTrades) * 100 
    : 0;
  
  // Calculate Max Drawdown from LIVE equity curve only
  let peak = capitalBase;
  let calculatedMaxDrawdown = 0;
  let runningEquity = capitalBase;
  
  for (const trade of liveTrades.filter(t => t.type === 'EXIT')) {
    runningEquity += (trade.netPnl ?? 0);
    if (runningEquity > peak) {
      peak = runningEquity;
    }
    const drawdown = peak > 0 ? ((peak - runningEquity) / peak) * 100 : 0;
    if (drawdown > calculatedMaxDrawdown) {
      calculatedMaxDrawdown = drawdown;
    }
  }
  
  // Goal progress based on LIVE P&L only
  const calculatedGoalProgress = profitGoal > 0 
    ? Math.min(100, (livePnl / profitGoal) * 100)
    : 0;
  
  // Use calculated values from LIVE trades only
  const displayEquity = calculatedEquity;
  const displayPnl = livePnl;
  const displayRoi = calculatedRoi;
  const displayTotalTrades = calculatedTotalTrades;
  const displayWinningTrades = calculatedWinningTrades;
  const displayWinRate = calculatedWinRate;
  const displayMaxDrawdown = calculatedMaxDrawdown;
  const displayGoalProgress = calculatedGoalProgress;
  
  // Backtest metrics for reference display
  const backtestTradeCount = backtestTrades.filter(t => t.type === 'EXIT').length;
  const backtestWinningTrades = backtestTrades.filter(t => t.type === 'EXIT' && (t.netPnl ?? 0) > 0).length;
  const backtestWinRate = backtestTradeCount > 0 
    ? (backtestWinningTrades / backtestTradeCount) * 100 
    : 0;

  // Status badge colors
  const statusColors: Record<string, string> = {
    active: 'bg-green-500',
    paused: 'bg-yellow-500',
    exit_only: 'bg-orange-500',
    stopped: 'bg-red-500'
  };

  const statusLabels: Record<string, string> = {
    active: 'Active',
    paused: 'Paused',
    exit_only: 'Exit-Only',
    stopped: 'Stopped'
  };

  // Helper to get strategy string from trade
  const getStrategyString = (t: ExtendedTradeLogEntry) => 
    `${t.strategySnapshot?.maType || 'SMA'} ${t.strategySnapshot?.fast || 50}/${t.strategySnapshot?.slow || 200}`;

  // Filter trades: show live trades first, then optionally backtest trades below
  const filteredTradeLog = useMemo(() => {
    // Always show live trades
    const live = tradeLog.filter(t => !t.isBacktest);
    // Optionally include backtest trades
    const backtest = showBacktestTrades ? tradeLog.filter(t => t.isBacktest) : [];
    
    // Sort each group chronologically (oldest first)
    const sortedLive = [...live].sort((a, b) => 
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
    const sortedBacktest = [...backtest].sort((a, b) => 
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
    
    // Live trades first, then backtest trades below
    return [...sortedLive, ...sortedBacktest];
  }, [tradeLog, showBacktestTrades]);

  // Group trades by strategy for visual grouping
  const groupedTrades = useMemo(() => {
    const groups: { strategy: string; trades: ExtendedTradeLogEntry[]; isBacktest: boolean }[] = [];
    let currentStrategy = '';
    let currentGroup: ExtendedTradeLogEntry[] = [];
    let currentIsBacktest = false;
    
    for (const trade of filteredTradeLog) {
      const strategy = getStrategyString(trade);
      // Start new group if strategy changes OR if switching between backtest/live
      if (strategy !== currentStrategy || trade.isBacktest !== currentIsBacktest) {
        if (currentGroup.length > 0) {
          groups.push({ strategy: currentStrategy, trades: currentGroup, isBacktest: currentIsBacktest });
        }
        currentStrategy = strategy;
        currentIsBacktest = trade.isBacktest;
        currentGroup = [trade];
      } else {
        currentGroup.push(trade);
      }
    }
    if (currentGroup.length > 0) {
      groups.push({ strategy: currentStrategy, trades: currentGroup, isBacktest: currentIsBacktest });
    }
    return groups;
  }, [filteredTradeLog]);

  // Export trade log to CSV (filtered)
  const exportTradeLog = () => {
    const headers = ['Source', 'Timestamp', 'Type', 'Symbol', 'Direction', 'Entry Price', 'Exit Price', 'Size', 'Fees', 'Slippage', 'Gross P&L', 'Net P&L', 'Order ID', 'Entry Slip %', 'Exit Slip %', 'Strategy', 'Note'];
    const rows = filteredTradeLog.map(t => [
      t.isBacktest ? 'BT' : 'LIVE',
      t.timestamp,
      t.type,
      t.symbol,
      t.direction,
      t.entryPrice || '',
      t.exitPrice || '',
      t.size,
      t.fees,
      t.slippage,
      t.grossPnl,
      t.netPnl,
      t.orderId || '',
      t.entrySlippagePercent?.toFixed(4) || '',
      t.exitSlippagePercent?.toFixed(4) || '',
      getStrategyString(t),
      t.note || ''
    ]);
    
    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${soldier.name}_trade_log_${tradeFilter !== 'all' ? tradeFilter + '_' : ''}${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Signal log filtering
  const signalLog = soldier.signalLog || [];
  const filteredSignalLog = useMemo(() => {
    if (signalFilter === 'all') return signalLog;
    if (signalFilter === 'actions') return signalLog.filter(s => s.action !== 'HOLD');
    if (signalFilter === 'entries') return signalLog.filter(s => s.action === 'ENTRY_LONG' || s.action === 'ENTRY_SHORT');
    if (signalFilter === 'exits') return signalLog.filter(s => s.action === 'EXIT_LONG' || s.action === 'EXIT_SHORT');
    if (signalFilter === 'signals') return signalLog.filter(s => s.signal === 'Long' || s.signal === 'Short');
    if (signalFilter === 'backfilled') return signalLog.filter(s => s.isBackfilled === true);
    return signalLog;
  }, [signalLog, signalFilter]);
  
  // Count backfilled entries for summary
  const backfilledCount = useMemo(() => signalLog.filter(s => s.isBackfilled === true).length, [signalLog]);

  // Auto-scroll signal log table to top when new entries arrive
  const signalLogTableRef = useRef<HTMLDivElement>(null);
  const prevSignalLogLengthRef = useRef(signalLog.length);
  
  useEffect(() => {
    // Only scroll if we have new entries (length increased)
    if (signalLog.length > prevSignalLogLengthRef.current && signalLogTableRef.current) {
      signalLogTableRef.current.scrollTop = 0;
    }
    prevSignalLogLengthRef.current = signalLog.length;
  }, [signalLog.length]);

  // Export signal log to CSV with all columns
  const exportSignalLog = () => {
    const headers = [
      'Candle Time', 'Symbol', 'Close', 'Position',
      'Fast MA', 'Slow MA',
      'ADX', 'ADX Threshold', 'ADX Status',
      'ATR', 'SL Multiplier', 'TP Multiplier',
      'Exit Mode', 'Direction Filter',
      'Signal', 'Action', 'Reason',
      'Capital', 'Leverage', 'Position Size',
      'Signal Price', 'Fill Price', 'Slippage %',
      'Order Submitted', 'Order Filled', 'Source'
    ];
    const rows = filteredSignalLog.map(s => [
      s.candleTimestamp ? new Date(s.candleTimestamp).toISOString() : s.timestamp,
      s.symbol,
      s.candleClose?.toFixed(6) || '',
      s.position,
      s.fastMA?.toFixed(8) || '',
      s.slowMA?.toFixed(8) || '',
      s.adxValue !== null ? s.adxValue?.toFixed(2) : 'N/A',
      s.adxThreshold !== null ? s.adxThreshold : 'N/A',
      s.adxStatus || 'N/A',
      s.atrValue !== null ? s.atrValue?.toFixed(8) : 'N/A',
      s.slMultiplier !== null ? s.slMultiplier : 'N/A',
      s.tpMultiplier !== null ? s.tpMultiplier : 'N/A',
      s.exitMode || 'MA_CROSS',
      s.directionFilter || 'both',
      s.signal,
      s.action,
      `"${s.reason?.replace(/"/g, '""') || ''}"`,  // Escape quotes in reason
      s.capitalAllocated?.toFixed(2) || '',
      s.leverage || 1,
      s.positionSize?.toFixed(2) || '',
      s.signalPrice?.toFixed(6) || '',
      s.fillPrice?.toFixed(6) || '',
      s.slippagePercent?.toFixed(4) || '',
      s.orderSubmitted ? 'Yes' : 'No',
      s.orderFilled ? 'Yes' : 'No',
      s.source === 'LIVE' ? 'LIVE' : 'BT'
    ]);
    
    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${soldier.name}_signal_log_${signalFilter !== 'all' ? signalFilter + '_' : ''}${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Get action color for signal log
  const getActionColor = (action: string) => {
    switch (action) {
      case 'ENTRY_LONG': return 'text-green-400 bg-green-500/20';
      case 'ENTRY_SHORT': return 'text-red-400 bg-red-500/20';
      case 'EXIT_LONG': return 'text-blue-400 bg-blue-500/20';
      case 'EXIT_SHORT': return 'text-orange-400 bg-orange-500/20';
      case 'HOLD': return 'text-gray-500 bg-gray-500/10';
      case 'BLOCKED_DIRECTION': return 'text-yellow-400 bg-yellow-500/20';
      case 'BLOCKED_EXIT_ONLY': return 'text-purple-400 bg-purple-500/20';
      case 'BLOCKED_ADX': return 'text-amber-400 bg-amber-500/20';
      default: return 'text-gray-400';
    }
  };

  const handleApplyConfig = () => {
    if (soldier.openPosition?.direction) {
      // Queue changes for after exit
      onUpdate(soldier.id, { pendingReconfigure: configForm });
    } else {
      // Apply immediately
      onUpdate(soldier.id, {
        symbol: configForm.symbol,
        maType: configForm.maType,
        fast: configForm.fast,
        slow: configForm.slow,
        useADX: configForm.useADX,
        adxThreshold: configForm.adxThreshold,
        useATR: configForm.useATR,
        slMultiplier: configForm.slMultiplier,
        useTP: configForm.useTP,
        tpMultiplier: configForm.tpMultiplier,
        capital: configForm.capital,
        profitGoal: configForm.profitGoal,
        leverage: configForm.leverage,
        maxDailyTrades: configForm.maxDailyTrades
      });
    }
  };

  const handleApplyReassign = () => {
    if (!reassignForm.symbol) return;
    onReassign(soldier.id, {
      symbol: reassignForm.symbol,
      maType: reassignForm.maType,
      fast: reassignForm.fast,
      slow: reassignForm.slow,
      useADX: reassignForm.useADX,
      adxThreshold: reassignForm.adxThreshold,
      useATR: reassignForm.useATR,
      slMultiplier: reassignForm.slMultiplier,
      useTP: reassignForm.useTP,
      tpMultiplier: reassignForm.tpMultiplier
    });
  };

  const tabs: { id: TabType; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Overview', icon: <Activity className="h-4 w-4" /> },
    { id: 'configure', label: 'Configure', icon: <Settings className="h-4 w-4" /> },
    { id: 'performance', label: 'Performance', icon: <TrendingUp className="h-4 w-4" /> },
    { id: 'tradelog', label: 'Trade Log', icon: <FileText className="h-4 w-4" /> },
    { id: 'signallog', label: 'Signal Log', icon: <Clock className="h-4 w-4" /> },
    { id: 'reassign', label: 'Reassign', icon: <ArrowRightLeft className="h-4 w-4" /> }
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 overflow-y-auto">
      <div 
        className="w-full max-w-4xl bg-gray-900 border border-gray-700 rounded-lg shadow-2xl mx-4 my-4 flex flex-col"
        style={{ maxHeight: '95vh' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-700 bg-gray-800 rounded-t-lg">
          <div className="flex items-center gap-3">
            <h2 className="text-2xl font-bold text-white">{soldier.name}</h2>
            <span className={`px-2 py-1 rounded text-xs font-semibold text-white ${statusColors[soldier.status]}`}>
              {statusLabels[soldier.status]}
            </span>
            <span className={`px-2 py-0.5 rounded text-xs ${soldier.mode === 'live' ? 'bg-red-900 text-red-300' : 'bg-blue-900 text-blue-300'}`}>
              {soldier.mode.toUpperCase()}
            </span>
          </div>
          <button 
            onClick={onClose}
            className="text-gray-400 hover:text-white text-2xl font-bold w-8 h-8 flex items-center justify-center rounded hover:bg-gray-700"
          >
            ×
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-700 bg-gray-800/50">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors ${
                activeTab === tab.id
                  ? 'text-green-400 border-b-2 border-green-400 bg-gray-900/50'
                  : 'text-gray-400 hover:text-white hover:bg-gray-800'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {/* Overview Tab */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              {/* Key Info */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="text-xs text-gray-400 mb-1">Account</div>
                  <div className="text-sm font-semibold text-white">{accountName}</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="text-xs text-gray-400 mb-1">Trading</div>
                  <div className="text-sm font-semibold text-white">{soldier.symbol}</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="text-xs text-gray-400 mb-1">✅ Active Strategy</div>
                  <div className="text-sm font-semibold text-cyan-400">{soldier.maType} {soldier.fast}/{soldier.slow}</div>
                  {soldier.pendingReconfigure && (
                    <div className="mt-1 text-xs text-yellow-400">
                      ⏳ Pending: {soldier.pendingReconfigure.maType} {soldier.pendingReconfigure.fast}/{soldier.pendingReconfigure.slow}
                    </div>
                  )}
                </div>
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="text-xs text-gray-400 mb-1">Leverage</div>
                  <div className="text-sm font-semibold text-white">{leverage}x</div>
                </div>
              </div>

              {/* Active/Pending Strategy Panel */}
              <div className="bg-gray-800/50 rounded-lg p-4 border border-gray-700">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-sm font-semibold text-gray-300">📌 Strategy Status</h4>
                  <div className="flex items-center gap-2">
                    {/* Auto-Optimize Badge */}
                    {soldier.autoOptimize && (
                      <span className="px-2 py-0.5 rounded text-xs bg-purple-900/50 text-purple-400 flex items-center gap-1">
                        <RefreshCw className="h-3 w-3" /> Auto
                      </span>
                    )}
                    <span className={`px-2 py-0.5 rounded text-xs ${
                      soldier.pendingReconfigure ? 'bg-yellow-900/50 text-yellow-400' : 'bg-green-900/50 text-green-400'
                    }`}>
                      {soldier.pendingReconfigure ? 'Reconfig Queued' : 'Active'}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="text-xs text-gray-500 mb-1">Active Strategy</div>
                    <div className="flex items-center gap-2">
                      <span className="text-cyan-400 font-semibold">{soldier.maType} {soldier.fast}/{soldier.slow}</span>
                      {soldier.direction !== 'both' && (
                        <span className={`px-1.5 py-0.5 rounded text-xs ${
                          soldier.direction === 'long' ? 'bg-green-900/50 text-green-400' : 'bg-red-900/50 text-red-400'
                        }`}>
                          {soldier.direction.toUpperCase()} only
                        </span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500 mb-1">Capital Management</div>
                    <div className="text-sm">
                      <span className="text-gray-300">${soldier.capital?.toFixed(2) || '0.00'}</span>
                      <span className="text-gray-500 mx-1">|</span>
                      <span className="text-green-400">{((soldier.reinvestmentRate || 0.5) * 100).toFixed(0)}% reinvest</span>
                    </div>
                  </div>
                </div>
                
                {/* Auto-Optimize Status */}
                {soldier.autoOptimize && (
                  <div className="mt-3 pt-3 border-t border-gray-700">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-purple-400">
                        <RefreshCw className="h-4 w-4" />
                        <span className="text-sm font-medium">Autonomous Mode</span>
                      </div>
                      <span className="text-xs text-gray-400">
                        {soldier.reoptimizeCount || 0} re-optimizations
                      </span>
                    </div>
                    {soldier.lastReoptimizeTimestamp && (
                      <p className="mt-1 text-xs text-gray-500">
                        Last re-optimization: {new Date(soldier.lastReoptimizeTimestamp).toLocaleString()}
                      </p>
                    )}
                    
                    {/* Original BT Configuration Panel */}
                    {soldier.originalBTConfig ? (
                      <div className="mt-3 p-2 bg-gray-800/50 rounded border border-green-900/50">
                        <div className="flex items-center gap-2 text-green-400 mb-2">
                          <span className="text-xs font-medium">✅ Original BT Config (ReBackTest uses these parameters)</span>
                        </div>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                          <div><span className="text-gray-500">Periods:</span> <span className="text-cyan-400">[{soldier.originalBTConfig.testPeriods?.join(', ')}]</span></div>
                          <div><span className="text-gray-500">TF Combos:</span> <span className="text-cyan-400">{soldier.originalBTConfig.testTfCombinations?.length || 0}</span></div>
                          <div><span className="text-gray-500">Intervals:</span> <span className="text-cyan-400">[{soldier.originalBTConfig.testCheckIntervals?.join(', ')}]</span></div>
                          <div><span className="text-gray-500">SL Types:</span> <span className="text-cyan-400">{soldier.originalBTConfig.testSlTypes?.length || 0}</span></div>
                          <div><span className="text-gray-500">TP Types:</span> <span className="text-cyan-400">{soldier.originalBTConfig.testTpTypes?.length || 0}</span></div>
                          <div><span className="text-gray-500">Smoothing:</span> <span className="text-cyan-400">{soldier.originalBTConfig.testSmoothingLengths?.length || 0}</span></div>
                        </div>
                        <div className="mt-1 text-xs text-gray-600">
                          Source: {soldier.originalBTConfig.source} | Created: {new Date(soldier.originalBTConfig.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 p-2 bg-gray-800/50 rounded border border-yellow-900/50">
                        <div className="flex items-center gap-2 text-yellow-400">
                          <span className="text-xs font-medium">⚠️ Legacy Soldier - No Original BT Config</span>
                        </div>
                        <p className="mt-1 text-xs text-gray-500">
                          ReBackTest will use default parameters. Re-deploy from manual BT to capture original config.
                        </p>
                      </div>
                    )}
                  </div>
                )}
                {soldier.pendingReconfigure && (
                  <div className="mt-3 pt-3 border-t border-gray-700">
                    <div className="flex items-center gap-2 text-yellow-400">
                      <Clock className="h-4 w-4" />
                      <span className="text-sm font-medium">Pending Strategy Change</span>
                    </div>
                    <div className="mt-1 text-sm">
                      <span className="text-gray-400">Will switch to </span>
                      <span className="text-cyan-400 font-semibold">
                        {soldier.pendingReconfigure.maType} {soldier.pendingReconfigure.fast}/{soldier.pendingReconfigure.slow}
                      </span>
                      <span className="text-gray-400"> after current position exits</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Live Performance Section Header */}
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-green-400 flex items-center gap-2">
                  <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
                  Live Performance ({displayTotalTrades} trades)
                </h4>
                {backtestTradeCount > 0 && (
                  <span className="text-xs text-purple-400">
                    Backtest: {backtestTradeCount} trades | ${backtestPnl.toFixed(2)} P&L | {backtestWinRate.toFixed(0)}% WR
                  </span>
                )}
              </div>

              {/* P&L Section - Live Trades Only */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-gray-800 rounded-lg p-4 border-l-4 border-green-500">
                  <div className="text-xs text-gray-400 mb-1 flex items-center gap-1">
                    <DollarSign className="h-3 w-3" /> Live P&L
                  </div>
                  <div className={`text-xl font-bold ${displayPnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                    {displayTotalTrades > 0 ? `$${displayPnl.toFixed(2)}` : '$0.00'}
                  </div>
                  {displayTotalTrades === 0 && (
                    <div className="text-xs text-gray-500 mt-1">No live trades yet</div>
                  )}
                </div>
                <div className="bg-gray-800 rounded-lg p-4 border-l-4 border-blue-500">
                  <div className="text-xs text-gray-400 mb-1 flex items-center gap-1">
                    <TrendingUp className="h-3 w-3" /> Equity
                  </div>
                  <div className="text-xl font-bold text-blue-400">${displayEquity.toFixed(2)}</div>
                  <div className="text-xs text-gray-500 mt-1">Starting: ${capitalBase.toFixed(2)}</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4 border-l-4 border-yellow-500">
                  <div className="text-xs text-gray-400 mb-1 flex items-center gap-1">
                    <Target className="h-3 w-3" /> Locked Profit
                  </div>
                  <div className="text-xl font-bold text-yellow-400">${profitLocked.toFixed(2)}</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4 border-l-4 border-purple-500">
                  <div className="text-xs text-gray-400 mb-1 flex items-center gap-1">
                    <Percent className="h-3 w-3" /> Live ROI
                  </div>
                  <div className={`text-xl font-bold ${displayRoi >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                    {displayTotalTrades > 0 ? `${displayRoi.toFixed(2)}%` : '0.00%'}
                  </div>
                </div>
              </div>

              {/* Open Position */}
              {soldier.openPosition?.direction && (
                <div className="bg-gray-800 rounded-lg p-4 border border-blue-600">
                  <div className="text-sm font-semibold text-blue-400 mb-2">📊 Open Position</div>
                  <div className="grid grid-cols-4 gap-4 text-sm">
                    <div>
                      <span className="text-gray-400">Direction:</span>
                      <span className={`ml-2 font-semibold ${soldier.openPosition.direction === 'LONG' ? 'text-green-400' : 'text-red-400'}`}>
                        {soldier.openPosition.direction}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-400">Entry:</span>
                      <span className="ml-2 text-white">${soldier.openPosition.entryPrice?.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="text-gray-400">Size:</span>
                      <span className="ml-2 text-white">{soldier.openPosition.size}</span>
                    </div>
                    <div>
                      <span className="text-gray-400">Time:</span>
                      <span className="ml-2 text-white text-xs">{soldier.openPosition.entryTime ? new Date(soldier.openPosition.entryTime).toLocaleString() : '-'}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Pending Changes Warning */}
              {(soldier.pendingReconfigure || soldier.pendingReassign) && (
                <div className="bg-yellow-900/30 border border-yellow-600 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-yellow-400 font-semibold mb-2">
                    <Clock className="h-4 w-4" />
                    Pending Changes (Applied After Exit)
                  </div>
                  {soldier.pendingReconfigure && (
                    <div className="text-sm text-yellow-200">Config update queued: {soldier.pendingReconfigure.maType} {soldier.pendingReconfigure.fast}/{soldier.pendingReconfigure.slow}</div>
                  )}
                  {soldier.pendingReassign && (
                    <div className="text-sm text-yellow-200">Reassignment queued: → {soldier.pendingReassign.symbol} ({soldier.pendingReassign.maType} {soldier.pendingReassign.fast}/{soldier.pendingReassign.slow})</div>
                  )}
                </div>
              )}

              {/* Goal Progress */}
              {profitGoal > 0 && (
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-sm text-gray-400">Progress to Goal (${profitGoal})</span>
                    <span className="text-sm font-semibold text-green-400">{displayGoalProgress.toFixed(1)}%</span>
                  </div>
                  <div className="w-full bg-gray-700 rounded-full h-3">
                    <div 
                      className="bg-green-500 h-3 rounded-full transition-all"
                      style={{ width: `${Math.min(100, displayGoalProgress)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex gap-3 pt-4 border-t border-gray-700">
                {soldier.status === 'active' && (
                  <button onClick={() => onPause(soldier.id)} className="flex items-center gap-2 px-4 py-2 bg-yellow-600 hover:bg-yellow-700 text-white rounded text-sm">
                    <Pause className="h-4 w-4" /> Pause
                  </button>
                )}
                {soldier.status === 'paused' && (
                  <button onClick={() => onResume(soldier.id)} className="flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded text-sm">
                    <Play className="h-4 w-4" /> Resume
                  </button>
                )}
                {soldier.status !== 'exit_only' && soldier.status !== 'stopped' && (
                  <button onClick={() => onExitOnly(soldier.id)} className="flex items-center gap-2 px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded text-sm">
                    <AlertTriangle className="h-4 w-4" /> Exit-Only Mode
                  </button>
                )}
                {soldier.status !== 'stopped' && (
                  <button onClick={() => onStop(soldier.id)} className="flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-sm">
                    <Square className="h-4 w-4" /> Stop
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Configure Tab */}
          {activeTab === 'configure' && (
            <div className="space-y-4">
              {soldier.openPosition?.direction && (
                <div className="bg-yellow-900/30 border border-yellow-600 rounded-lg p-3 text-sm text-yellow-200">
                  <AlertTriangle className="inline h-4 w-4 mr-2" />
                  Open position detected. Changes will be <strong>queued</strong> and applied after the current position closes.
                </div>
              )}
              
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Coin</label>
                  <select
                    value={configForm.symbol}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, symbol: e.target.value }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {futuresSymbols.map(sym => (
                      <option key={sym} value={sym}>{sym}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">MA Type</label>
                  <select
                    value={configForm.maType}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, maType: e.target.value }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {maTypes.map(ma => <option key={ma} value={ma}>{ma}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Fast MA</label>
                  <select
                    value={configForm.fast}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, fast: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {fastPeriods.map(fp => <option key={fp} value={fp}>{fp}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Slow MA</label>
                  <select
                    value={configForm.slow}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, slow: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {slowPeriods.map(sp => <option key={sp} value={sp}>{sp}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Capital (USDT)</label>
                  <input
                    type="number"
                    value={configForm.capital}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, capital: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Profit Goal (USDT)</label>
                  <input
                    type="number"
                    value={configForm.profitGoal}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, profitGoal: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Leverage</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={configForm.leverage}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, leverage: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Max Daily Trades (0 = unlimited)</label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={configForm.maxDailyTrades}
                    onChange={(e) => setConfigForm(prev => ({ ...prev, maxDailyTrades: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  />
                </div>
              </div>

              {/* Filters */}
              <div className="border border-gray-700 rounded p-3">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">Optional Filters</h4>
                <div className="grid grid-cols-3 gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={configForm.useADX}
                      onChange={(e) => setConfigForm(prev => ({ ...prev, useADX: e.target.checked }))}
                    />
                    ADX ≥ {configForm.adxThreshold}
                  </label>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={configForm.useATR}
                      onChange={(e) => setConfigForm(prev => ({ ...prev, useATR: e.target.checked }))}
                    />
                    ATR SL ({configForm.slMultiplier}x)
                  </label>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={configForm.useTP}
                      onChange={(e) => setConfigForm(prev => ({ ...prev, useTP: e.target.checked }))}
                    />
                    TP ({configForm.tpMultiplier}x SL)
                  </label>
                </div>
              </div>

              <button
                onClick={handleApplyConfig}
                disabled={configForm.fast >= configForm.slow}
                className={`w-full py-3 rounded font-semibold ${
                  configForm.fast < configForm.slow
                    ? 'bg-blue-600 hover:bg-blue-700 text-white'
                    : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                }`}
              >
                {soldier.openPosition?.direction ? 'Queue Changes (Apply After Exit)' : 'Apply Changes Now'}
              </button>
            </div>
          )}

          {/* Performance Tab */}
          {activeTab === 'performance' && (
            <div className="space-y-4">
              {/* Live Performance Header */}
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-green-400 flex items-center gap-2">
                  <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
                  Live Performance Metrics
                </h4>
                {backtestTradeCount > 0 && (
                  <span className="text-xs text-gray-500">
                    (Excludes {backtestTradeCount} backtest trades)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-white">{displayTotalTrades}</div>
                  <div className="text-xs text-gray-400">Live Trades</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-green-400">{displayWinningTrades}</div>
                  <div className="text-xs text-gray-400">Winning</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-blue-400">
                    {displayTotalTrades > 0 ? `${displayWinRate.toFixed(1)}%` : '-'}
                  </div>
                  <div className="text-xs text-gray-400">Win Rate</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-red-400">
                    {displayTotalTrades > 0 ? `${displayMaxDrawdown.toFixed(1)}%` : '-'}
                  </div>
                  <div className="text-xs text-gray-400">Max Drawdown</div>
                </div>
              </div>

              {/* Backtest Reference */}
              {backtestTradeCount > 0 && (
                <div className="bg-purple-900/20 border border-purple-800 rounded-lg p-3">
                  <h5 className="text-xs font-semibold text-purple-400 mb-2">Backtest Reference (Historical Context)</h5>
                  <div className="grid grid-cols-4 gap-4 text-xs">
                    <div>
                      <span className="text-gray-500">Trades:</span>
                      <span className="ml-1 text-purple-300">{backtestTradeCount}</span>
                    </div>
                    <div>
                      <span className="text-gray-500">P&L:</span>
                      <span className={`ml-1 ${backtestPnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                        ${backtestPnl.toFixed(2)}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500">Win Rate:</span>
                      <span className="ml-1 text-purple-300">{backtestWinRate.toFixed(1)}%</span>
                    </div>
                    <div>
                      <span className="text-gray-500">Winning:</span>
                      <span className="ml-1 text-purple-300">{backtestWinningTrades}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="bg-gray-800 rounded-lg p-4">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">Equity Curve (Live Trades Only)</h4>
                {displayTotalTrades === 0 ? (
                  <div className="h-48 flex items-center justify-center text-gray-500 text-sm">
                    📈 No live trades yet. Equity curve will appear after first trade.
                  </div>
                ) : (
                  <div className="h-48">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={(() => {
                          // Build equity curve data from live trades
                          const equityData: { time: string; equity: number; trade: number }[] = [
                            { time: 'Start', equity: capitalBase, trade: 0 }
                          ];
                          let runningEquity = capitalBase;
                          liveTrades
                            .filter(t => t.type === 'EXIT')
                            .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
                            .forEach((trade, idx) => {
                              runningEquity += (trade.netPnl ?? 0);
                              equityData.push({
                                time: new Date(trade.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
                                equity: runningEquity,
                                trade: idx + 1
                              });
                            });
                          return equityData;
                        })()}
                        margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                        <XAxis 
                          dataKey="time" 
                          tick={{ fill: '#9CA3AF', fontSize: 10 }} 
                          axisLine={{ stroke: '#4B5563' }}
                        />
                        <YAxis 
                          tick={{ fill: '#9CA3AF', fontSize: 10 }} 
                          axisLine={{ stroke: '#4B5563' }}
                          tickFormatter={(value) => `$${value.toFixed(0)}`}
                          domain={['auto', 'auto']}
                        />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#1F2937', border: '1px solid #374151', borderRadius: '8px' }}
                          labelStyle={{ color: '#9CA3AF' }}
                          formatter={(value: number) => [`$${value.toFixed(2)}`, 'Equity']}
                        />
                        <ReferenceLine y={capitalBase} stroke="#6B7280" strokeDasharray="3 3" />
                        <Line 
                          type="monotone" 
                          dataKey="equity" 
                          stroke="#10B981" 
                          strokeWidth={2}
                          dot={{ fill: '#10B981', strokeWidth: 2, r: 3 }}
                          activeDot={{ r: 5, fill: '#34D399' }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="text-xs text-gray-400 mb-1">Initial Capital (Deployment)</div>
                  <div className="text-lg font-semibold text-white">${initialCapital.toFixed(2)}</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-4">
                  <div className="text-xs text-gray-400 mb-1">Current Equity (Live)</div>
                  <div className="text-lg font-semibold text-green-400">${displayEquity.toFixed(2)}</div>
                </div>
              </div>
            </div>
          )}

          {/* Trade Log Tab */}
          {activeTab === 'tradelog' && (
            <div className="space-y-4">
              {/* Header with Summary and Toggle */}
              <div className="flex flex-col gap-3">
                <div className="flex justify-between items-center">
                  <div className="flex items-center gap-4">
                    <h4 className="text-sm font-semibold text-gray-300">
                      Trade History ({filteredTradeLog.length} entries)
                    </h4>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="px-2 py-0.5 bg-green-900/50 text-green-300 rounded">
                        {displayTotalTrades} Live
                      </span>
                      {backtestTradeCount > 0 && (
                        <span className="px-2 py-0.5 bg-purple-900/50 text-purple-300 rounded">
                          {backtestTradeCount} Backtest
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={exportTradeLog}
                    className="flex items-center gap-2 px-3 py-1.5 bg-gray-700 hover:bg-gray-600 text-white rounded text-sm"
                  >
                    <Download className="h-4 w-4" /> Export CSV
                  </button>
                </div>

                {/* Show Backtest Trades Toggle */}
                {backtestTradeCount > 0 && (
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showBacktestTrades}
                        onChange={(e) => setShowBacktestTrades(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-600 bg-gray-700 text-purple-500 focus:ring-purple-500 focus:ring-offset-gray-900"
                      />
                      <span className="text-sm text-gray-300">Show Backtest Trades</span>
                    </label>
                    <span className="text-xs text-gray-500">
                      ({backtestTradeCount} backtest trades will appear below live trades)
                    </span>
                  </div>
                )}
              </div>

              {/* Info banner about metrics */}
              <div className="bg-blue-900/20 border border-blue-800 rounded-lg px-3 py-2 text-xs text-blue-300">
                <strong>Note:</strong> Overview &amp; Performance metrics reflect <strong>live trades only</strong>. 
                Backtest trades provide historical context but don't affect current performance metrics.
              </div>

              {filteredTradeLog.length === 0 ? (
                <div className="bg-gray-800 rounded-lg p-8 text-center text-gray-500">
                  {tradeLog.length === 0 
                    ? 'No trades recorded yet. Trade history will appear here.'
                    : 'No live trades found. Enable "Show Backtest Trades" to view historical trades.'
                  }
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-800 text-gray-400 sticky top-0">
                      <tr>
                        <th className="px-2 py-2 text-left">Source</th>
                        <th className="px-2 py-2 text-left">Symbol</th>
                        <th className="px-2 py-2 text-left">Entry Time</th>
                        <th className="px-2 py-2 text-left">Exit Time</th>
                        <th className="px-2 py-2 text-left">Strategy</th>
                        <th className="px-2 py-2 text-left">Dir</th>
                        <th className="px-2 py-2 text-right">Entry $</th>
                        <th className="px-2 py-2 text-right">Exit $</th>
                        <th className="px-2 py-2 text-right">Fees</th>
                        <th className="px-2 py-2 text-right">Net P&L</th>
                        <th className="px-2 py-2 text-right">Cap Before</th>
                        <th className="px-2 py-2 text-right">Cap After</th>
                        <th className="px-2 py-2 text-right">Reinvest %</th>
                        <th className="px-2 py-2 text-right">Reinvest $</th>
                        <th className="px-2 py-2 text-right">Equity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groupedTrades.map((group, groupIdx) => {
                        // Calculate group P&L
                        const groupPnl = group.trades
                          .filter(t => t.type === 'EXIT')
                          .reduce((sum, t) => sum + (t.netPnl ?? 0), 0);
                        
                        return (
                          <React.Fragment key={`group-${groupIdx}`}>
                            {/* Strategy Session Banner */}
                            <tr className="bg-gray-900/80">
                              <td colSpan={15} className="px-3 py-2">
                                <div className="flex items-center justify-between">
                                  <div className="flex items-center gap-2">
                                    <span className={`px-1.5 py-0.5 rounded text-xs ${
                                      group.isBacktest 
                                        ? 'bg-purple-900/50 text-purple-400' 
                                        : 'bg-green-900/50 text-green-400'
                                    }`}>
                                      {group.isBacktest ? 'BACKTEST' : 'LIVE'}
                                    </span>
                                    <span className="text-xs font-semibold text-cyan-400">
                                      📊 {group.strategy}
                                    </span>
                                    <span className="text-xs text-gray-500">
                                      ({group.trades.length} trade{group.trades.length !== 1 ? 's' : ''})
                                    </span>
                                  </div>
                                  <span className={`text-xs font-semibold ${groupPnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                    Session P&L: ${groupPnl.toFixed(2)}
                                  </span>
                                </div>
                              </td>
                            </tr>
                            
                            {/* Trades in this group */}
                            {group.trades.map((trade, tradeIdx) => {
                              const isBacktest = trade.isBacktest;
                              
                              // Special rendering for RECONFIG entries
                              if (trade.type === 'RECONFIG') {
                                return (
                                  <tr key={trade.id || `${groupIdx}-${tradeIdx}`} className="bg-yellow-900/20 border-b border-yellow-800/30">
                                    <td colSpan={15} className="px-3 py-2">
                                      <div className="flex items-center gap-2 text-xs">
                                        <span className="px-1.5 py-0.5 bg-yellow-800 text-yellow-300 rounded font-semibold">
                                          RECONFIG
                                        </span>
                                        <span className="text-yellow-400">
                                          🔄 Strategy changed to <strong className="text-cyan-400">{getStrategyString(trade)}</strong>
                                        </span>
                                        <span className="text-gray-500">
                                          on {new Date(trade.timestamp).toLocaleString()}
                                        </span>
                                        {trade.note && (
                                          <span className="text-gray-400 ml-2">— {trade.note}</span>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              }
                              
                              const rowClass = isBacktest 
                                ? 'border-b border-gray-800/50 opacity-60 bg-gray-900/20' 
                                : 'border-b border-gray-800/50 hover:bg-gray-800/30';
                              
                              return (
                                <tr key={trade.id || `${groupIdx}-${tradeIdx}`} className={rowClass}>
                                  <td className="px-2 py-1.5">
                                    <span className={`px-1.5 py-0.5 rounded text-xs ${
                                      isBacktest 
                                        ? 'bg-purple-900/30 text-purple-500' 
                                        : 'bg-green-900/30 text-green-500'
                                    }`}>
                                      {isBacktest ? 'BT' : 'LIVE'}
                                    </span>
                                  </td>
                                  <td className={`px-2 py-1.5 text-xs ${isBacktest ? 'text-gray-500' : 'text-yellow-400'}`}>
                                    {trade.symbol}
                                  </td>
                                  <td className={`px-2 py-1.5 text-xs ${isBacktest ? 'text-gray-500' : 'text-gray-300'}`}>
                                    {(trade as any).entryTime ? new Date((trade as any).entryTime).toLocaleString('en-US', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}
                                  </td>
                                  <td className={`px-2 py-1.5 text-xs ${isBacktest ? 'text-gray-500' : 'text-gray-300'}`}>
                                    {new Date(trade.timestamp).toLocaleString('en-US', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                                  </td>
                                  <td className={`px-2 py-1.5 text-xs ${isBacktest ? 'text-cyan-700' : 'text-cyan-400'}`}>
                                    {getStrategyString(trade)}
                                  </td>
                                  <td className="px-2 py-1.5">
                                    <span className={`${
                                      isBacktest 
                                        ? (trade.direction === 'LONG' ? 'text-green-700' : 'text-red-700')
                                        : (trade.direction === 'LONG' ? 'text-green-400' : 'text-red-400')
                                    }`}>
                                      {trade.direction}
                                    </span>
                                  </td>
                                  <td className={`px-2 py-1.5 text-right ${isBacktest ? 'text-gray-500' : 'text-gray-300'}`}>
                                    ${trade.entryPrice?.toFixed(4) || '-'}
                                  </td>
                                  <td className={`px-2 py-1.5 text-right ${isBacktest ? 'text-gray-500' : 'text-gray-300'}`}>
                                    ${trade.exitPrice?.toFixed(4) || '-'}
                                  </td>
                                  <td className={`px-2 py-1.5 text-right text-xs ${isBacktest ? 'text-gray-500' : 'text-orange-400'}`}>
                                    ${(trade.fees ?? 0).toFixed(2)}
                                  </td>
                                  <td className={`px-2 py-1.5 text-right font-semibold ${
                                    isBacktest 
                                      ? ((trade.netPnl ?? 0) >= 0 ? 'text-green-700' : 'text-red-700')
                                      : ((trade.netPnl ?? 0) >= 0 ? 'text-green-400' : 'text-red-400')
                                  }`}>
                                    ${(trade.netPnl ?? 0).toFixed(2)}
                                  </td>
                                  {/* Money Management Columns */}
                                  <td className={`px-2 py-1.5 text-right text-xs ${isBacktest ? 'text-gray-500' : 'text-gray-300'}`}>
                                    ${(trade.capitalBefore ?? trade.capitalAtEntry ?? 0).toFixed(2)}
                                  </td>
                                  <td className={`px-2 py-1.5 text-right text-xs font-semibold ${
                                    isBacktest ? 'text-gray-500' : 
                                    ((trade.capitalAfter ?? 0) >= (trade.capitalBefore ?? trade.capitalAtEntry ?? 0) ? 'text-green-400' : 'text-red-400')
                                  }`}>
                                    ${(trade.capitalAfter ?? 0).toFixed(2)}
                                  </td>
                                  <td className={`px-2 py-1.5 text-right text-xs ${isBacktest ? 'text-purple-700' : 'text-purple-400'}`}>
                                    {((trade.reinvestmentRate ?? 0) * 100).toFixed(0)}%
                                  </td>
                                  <td className={`px-2 py-1.5 text-right text-xs ${
                                    isBacktest ? 'text-purple-700' : 
                                    ((trade.reinvestAmount ?? 0) > 0 ? 'text-purple-400' : 'text-gray-500')
                                  }`}>
                                    ${(trade.reinvestAmount ?? 0).toFixed(2)}
                                  </td>
                                  <td className={`px-2 py-1.5 text-right text-xs ${isBacktest ? 'text-blue-700' : 'text-blue-400'}`}>
                                    ${(trade.equityAfter ?? 0).toFixed(2)}
                                  </td>
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Strategy Summary */}
              {groupedTrades.length > 1 && (
                <div className="bg-gray-800 rounded-lg p-3">
                  <h5 className="text-xs font-semibold text-gray-400 mb-2">Strategy Sessions Summary</h5>
                  <div className="flex flex-wrap gap-2">
                    {groupedTrades.map((group, idx) => {
                      const groupPnl = group.trades
                        .filter(t => t.type === 'EXIT')
                        .reduce((sum, t) => sum + (t.netPnl ?? 0), 0);
                      return (
                        <div 
                          key={idx} 
                          className={`px-2 py-1 rounded text-xs ${
                            group.isBacktest ? 'bg-purple-900/30' : 'bg-green-900/30'
                          }`}
                        >
                          <span className={group.isBacktest ? 'text-purple-400' : 'text-green-400'}>
                            {group.strategy}
                          </span>
                          <span className={`ml-2 font-semibold ${groupPnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                            ${groupPnl.toFixed(2)}
                          </span>
                          <span className="text-gray-500 ml-1">
                            ({group.trades.length})
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Signal Log Tab */}
          {activeTab === 'signallog' && (
            <div className="space-y-4">
              {/* Header with Summary and Filters */}
              <div className="flex justify-between items-center">
                <div>
                  <h4 className="text-sm font-semibold text-gray-300">
                    📋 Signal Log ({filteredSignalLog.length} of {signalLog.length} entries)
                  </h4>
                  <p className="text-xs text-gray-500">Every 3-minute decision point recorded</p>
                </div>
                <div className="flex gap-2">
                  {/* Filter Buttons */}
                  <div className="flex gap-1 bg-gray-800 rounded p-0.5">
                    {[
                      { value: 'all', label: 'All' },
                      { value: 'actions', label: 'Actions' },
                      { value: 'entries', label: 'Entries' },
                      { value: 'exits', label: 'Exits' }
                    ].map(f => (
                      <button
                        key={f.value}
                        onClick={() => setSignalFilter(f.value as typeof signalFilter)}
                        className={`px-2 py-1 text-xs rounded transition-colors ${
                          signalFilter === f.value
                            ? 'bg-cyan-600 text-white'
                            : 'text-gray-400 hover:text-white hover:bg-gray-700'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  {/* Export Button */}
                  <button
                    onClick={exportSignalLog}
                    disabled={filteredSignalLog.length === 0}
                    className="px-3 py-1 text-xs bg-gray-700 hover:bg-gray-600 text-gray-300 rounded flex items-center gap-1 disabled:opacity-50"
                  >
                    <Download className="h-3 w-3" />
                    Export CSV
                  </button>
                </div>
              </div>

              {/* Signal Log Summary Stats - Small square cards like Performance tab (3 per row) */}
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-gray-800 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-white">{signalLog.length}</div>
                  <div className="text-xs text-gray-400">Total</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-green-400">{signalLog.filter(s => s.action === 'ENTRY_LONG').length}</div>
                  <div className="text-xs text-gray-400">Entry Long</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-red-400">{signalLog.filter(s => s.action === 'ENTRY_SHORT').length}</div>
                  <div className="text-xs text-gray-400">Entry Short</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-blue-400">{signalLog.filter(s => s.action === 'EXIT_LONG').length}</div>
                  <div className="text-xs text-gray-400">Exit Long</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-orange-400">{signalLog.filter(s => s.action === 'EXIT_SHORT').length}</div>
                  <div className="text-xs text-gray-400">Exit Short</div>
                </div>
                <div className="bg-gray-800 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-cyan-400">{signalLog.filter(s => s.action === 'HOLD').length}</div>
                  <div className="text-xs text-gray-400">Hold</div>
                </div>
              </div>

              {/* Signal Log Table - Full Decision Journal with All Config Fields */}
              {filteredSignalLog.length === 0 ? (
                <div className="text-center text-gray-500 py-8">
                  <Clock className="h-8 w-8 mx-auto mb-2 opacity-50" />
                  <p>No signal log entries yet.</p>
                  <p className="text-xs text-gray-600 mt-1">Entries appear after the soldier processes candles.</p>
                </div>
              ) : (
                <div ref={signalLogTableRef} className="max-h-96 overflow-auto bg-gray-800/30 rounded-lg border border-gray-700">
                  <table className="text-xs whitespace-nowrap">
                    <thead className="bg-gray-800 sticky top-0 z-10">
                      <tr>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium sticky left-0 bg-gray-800">Date & Time</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Status</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Strategy</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Re-Backtest</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Symbol</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Close</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Position</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Fast MA</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Slow MA</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">ADX</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">ADX Thr</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">ADX Status</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">ATR</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">SL×</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">TP×</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Exit Mode</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Dir Filter</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Signal</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Action</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Reason</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Capital</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Equity</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Reinvest %</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Lev</th>
                        <th className="px-2 py-2 text-right text-gray-400 font-medium">Pos Size</th>
                        <th className="px-2 py-2 text-left text-gray-400 font-medium">Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...filteredSignalLog].reverse().map((entry, idx) => (
                        <tr key={idx} className={`border-b border-gray-800/50 hover:bg-gray-800/30 ${
                          entry.isBackfilled ? 'bg-blue-900/20' : ''
                        }`}>
                          {/* Date & Time - use candle timestamp for accuracy, show full date MM-DD HH:MM:SS */}
                          <td className="px-2 py-1.5 text-gray-400 sticky left-0 bg-gray-900/90 font-mono" title={entry.candleTimestamp ? new Date(entry.candleTimestamp).toISOString() : String(entry.timestamp)}>
                            {(() => {
                              const ts = entry.candleTimestamp || entry.timestamp;
                              if (!ts) return 'N/A';
                              const d = new Date(ts);
                              const month = String(d.getUTCMonth() + 1).padStart(2, '0');
                              const day = String(d.getUTCDate()).padStart(2, '0');
                              const hours = String(d.getUTCHours()).padStart(2, '0');
                              const mins = String(d.getUTCMinutes()).padStart(2, '0');
                              const secs = String(d.getUTCSeconds()).padStart(2, '0');
                              return `${month}-${day} ${hours}:${mins}:${secs}`;
                            })()}
                          </td>
                          {/* Status - Live, Backfilled, or Skipped */}
                          <td className="px-2 py-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                              entry.isBackfilled 
                                ? 'bg-blue-900/50 text-blue-400' 
                                : 'bg-green-900/50 text-green-400'
                            }`}>
                              {entry.status || (entry.isBackfilled ? 'Backfilled' : 'Live')}
                            </span>
                          </td>
                          {/* Strategy - e.g., "HMA 225/700" */}
                          <td className="px-2 py-1.5 text-yellow-400 font-medium">
                            {entry.activeStrategy || 'N/A'}
                          </td>
                          {/* Re-Backtest indicator */}
                          <td className="px-2 py-1.5">
                            {entry.reoptimizedAfterExit?.ran ? (
                              entry.reoptimizedAfterExit.changed ? (
                                <span className="text-green-400" title={`${entry.reoptimizedAfterExit.oldStrategy} → ${entry.reoptimizedAfterExit.newStrategy}`}>
                                  ✅ {(() => {
                                    const old = entry.reoptimizedAfterExit.oldStrategy?.split(' ')[1] || '';
                                    const neu = entry.reoptimizedAfterExit.newStrategy?.split(' ')[1] || '';
                                    return `${old}→${neu}`;
                                  })()}
                                </span>
                              ) : (
                                <span className="text-gray-500">⚪ No change</span>
                              )
                            ) : null}
                          </td>
                          <td className="px-2 py-1.5 text-gray-300">{entry.symbol}</td>
                          <td className="px-2 py-1.5 text-right text-gray-300">${entry.candleClose?.toFixed(4)}</td>
                          <td className="px-2 py-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-xs ${
                              entry.position === 'flat' ? 'bg-gray-700 text-gray-400' :
                              entry.position === 'long' ? 'bg-green-900/50 text-green-400' :
                              'bg-red-900/50 text-red-400'
                            }`}>
                              {entry.position?.toUpperCase()}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 text-right text-cyan-400">{entry.fastMA?.toFixed(6)}</td>
                          <td className="px-2 py-1.5 text-right text-purple-400">{entry.slowMA?.toFixed(6)}</td>
                          {/* ADX columns */}
                          <td className="px-2 py-1.5 text-right text-amber-400">
                            {entry.adxValue !== null && entry.adxValue !== undefined ? entry.adxValue.toFixed(1) : 'N/A'}
                          </td>
                          <td className="px-2 py-1.5 text-right text-gray-400">
                            {entry.adxThreshold !== null && entry.adxThreshold !== undefined ? entry.adxThreshold : 'N/A'}
                          </td>
                          <td className="px-2 py-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-xs ${
                              entry.adxStatus === 'STRONG' ? 'bg-green-900/50 text-green-400' :
                              entry.adxStatus === 'WEAK' ? 'bg-red-900/50 text-red-400' :
                              'bg-gray-700 text-gray-500'
                            }`}>
                              {entry.adxStatus || 'N/A'}
                            </span>
                          </td>
                          {/* ATR columns */}
                          <td className="px-2 py-1.5 text-right text-orange-400">
                            {entry.atrValue !== null && entry.atrValue !== undefined ? entry.atrValue.toFixed(6) : 'N/A'}
                          </td>
                          <td className="px-2 py-1.5 text-right text-gray-400">
                            {entry.slMultiplier !== null && entry.slMultiplier !== undefined ? entry.slMultiplier.toFixed(1) : 'N/A'}
                          </td>
                          <td className="px-2 py-1.5 text-right text-gray-400">
                            {entry.tpMultiplier !== null && entry.tpMultiplier !== undefined ? entry.tpMultiplier.toFixed(1) : 'N/A'}
                          </td>
                          {/* Strategy config */}
                          <td className="px-2 py-1.5 text-gray-400">{entry.exitMode || 'MA_CROSS'}</td>
                          <td className="px-2 py-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-xs ${
                              entry.directionFilter === 'long' ? 'bg-green-900/30 text-green-400' :
                              entry.directionFilter === 'short' ? 'bg-red-900/30 text-red-400' :
                              'bg-gray-700 text-gray-400'
                            }`}>
                              {entry.directionFilter || 'both'}
                            </span>
                          </td>
                          {/* Signal & Action */}
                          <td className="px-2 py-1.5">
                            <span className={`${
                              entry.signal === 'Long' ? 'text-green-400' :
                              entry.signal === 'Short' ? 'text-red-400' :
                              'text-gray-500'
                            }`}>
                              {entry.signal}
                            </span>
                          </td>
                          <td className="px-2 py-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${getActionColor(entry.action)}`}>
                              {entry.action}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 text-gray-400 max-w-[200px] truncate" title={entry.reason}>
                            {entry.reason}
                          </td>
                          {/* Capital & Money Management */}
                          <td className="px-2 py-1.5 text-right text-gray-300">${entry.capitalAllocated?.toFixed(2)}</td>
                          <td className="px-2 py-1.5 text-right text-blue-400">${(entry as any).equityAtSignal?.toFixed(2) || '-'}</td>
                          <td className="px-2 py-1.5 text-right text-purple-400">{(((entry as any).reinvestmentRate ?? 0) * 100).toFixed(0)}%</td>
                          <td className="px-2 py-1.5 text-right text-gray-400">{entry.leverage || 1}×</td>
                          <td className="px-2 py-1.5 text-right text-gray-300">${entry.positionSize?.toFixed(2)}</td>
                          {/* Source: BT (backtest/paper) or LIVE */}
                          <td className="px-2 py-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                              entry.source === 'LIVE' 
                                ? 'bg-green-900/50 text-green-400' 
                                : 'bg-purple-900/50 text-purple-400'
                            }`}>
                              {entry.source === 'LIVE' ? 'LIVE' : entry.source === 'PAPER' ? 'PAPER' : 'BT'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Pending Strategy Info */}
              {soldier.pendingReconfigure && (
                <div className="bg-yellow-900/30 border border-yellow-600 rounded-lg p-3">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-yellow-400" />
                    <span className="text-sm text-yellow-400 font-medium">Pending Strategy Change</span>
                  </div>
                  <p className="text-xs text-yellow-200 mt-1">
                    Will switch to <strong>{soldier.pendingReconfigure.maType} {soldier.pendingReconfigure.fast}/{soldier.pendingReconfigure.slow}</strong> after current position exits.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Reassign Tab */}
          {activeTab === 'reassign' && (
            <div className="space-y-4">
              <div className="bg-blue-900/30 border border-blue-600 rounded-lg p-4">
                <h4 className="text-sm font-semibold text-blue-400 mb-2">🔄 Strategic Reassignment</h4>
                <p className="text-sm text-blue-200">
                  Queue a new coin and strategy for this soldier. The switch happens <strong>after the current position exits</strong> naturally.
                  Capital, equity, and trade history are preserved — this is not a restart, it's a strategic handoff.
                </p>
              </div>
              
              {/* Spot Market Indicator */}
              {(soldier.marketType === 'Spot USDT' || soldier.marketType === 'Spot USDC') && (
                <div className="bg-yellow-900/30 border border-yellow-600 rounded-lg p-3">
                  <div className="flex items-center gap-2 text-yellow-400 text-sm font-semibold">
                    🔶 Spot Mode: {soldier.marketType}
                  </div>
                  <p className="text-xs text-yellow-300 mt-1">
                    This soldier operates in Spot mode (long-only, 1x leverage). Reassignment will maintain these constraints.
                  </p>
                </div>
              )}

              {soldier.pendingReassign && (
                <div className="bg-yellow-900/30 border border-yellow-600 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-yellow-400 font-semibold">
                    <Clock className="h-4 w-4" />
                    Reassignment Already Queued
                  </div>
                  <p className="text-sm text-yellow-200 mt-1">
                    → {soldier.pendingReassign.symbol} ({soldier.pendingReassign.maType} {soldier.pendingReassign.fast}/{soldier.pendingReassign.slow})
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">New Coin</label>
                  <select
                    value={reassignForm.symbol}
                    onChange={(e) => setReassignForm(prev => ({ ...prev, symbol: e.target.value }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    <option value="">Select coin...</option>
                    {futuresSymbols.map(sym => (
                      <option key={sym} value={sym}>{sym}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">MA Type</label>
                  <select
                    value={reassignForm.maType}
                    onChange={(e) => setReassignForm(prev => ({ ...prev, maType: e.target.value }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {maTypes.map(ma => <option key={ma} value={ma}>{ma}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Fast MA</label>
                  <select
                    value={reassignForm.fast}
                    onChange={(e) => setReassignForm(prev => ({ ...prev, fast: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {fastPeriods.map(fp => <option key={fp} value={fp}>{fp}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-400 mb-1">Slow MA</label>
                  <select
                    value={reassignForm.slow}
                    onChange={(e) => setReassignForm(prev => ({ ...prev, slow: Number(e.target.value) }))}
                    className="w-full rounded border border-gray-700 bg-gray-800 text-white p-2 text-sm"
                  >
                    {slowPeriods.map(sp => <option key={sp} value={sp}>{sp}</option>)}
                  </select>
                </div>
              </div>

              {/* Filters for Reassign */}
              <div className="border border-gray-700 rounded p-3">
                <h4 className="text-sm font-semibold text-gray-300 mb-3">Strategy Filters</h4>
                <div className="grid grid-cols-3 gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={reassignForm.useADX}
                      onChange={(e) => setReassignForm(prev => ({ ...prev, useADX: e.target.checked }))}
                    />
                    ADX Filter
                  </label>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={reassignForm.useATR}
                      onChange={(e) => setReassignForm(prev => ({ ...prev, useATR: e.target.checked }))}
                    />
                    ATR Stop Loss
                  </label>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={reassignForm.useTP}
                      onChange={(e) => setReassignForm(prev => ({ ...prev, useTP: e.target.checked }))}
                    />
                    Take Profit
                  </label>
                </div>
              </div>

              <button
                onClick={handleApplyReassign}
                disabled={!reassignForm.symbol || reassignForm.fast >= reassignForm.slow}
                className={`w-full py-3 rounded font-semibold flex items-center justify-center gap-2 ${
                  reassignForm.symbol && reassignForm.fast < reassignForm.slow
                    ? 'bg-purple-600 hover:bg-purple-700 text-white'
                    : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                }`}
              >
                <ArrowRightLeft className="h-4 w-4" />
                {soldier.openPosition?.direction ? 'Queue Reassignment (Apply After Exit)' : 'Apply Reassignment Now'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default SoldierDetailPanel;
