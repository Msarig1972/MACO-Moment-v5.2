import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Badge } from './ui/badge';
import { ScrollArea } from './ui/scroll-area';
// Icons removed - using text indicators instead
import { cn } from '../lib/utils';

interface TradeDetail {
  // Core trade data
  id: number;
  entryTime: string;
  exitTime: string;
  entryPrice: number;
  exitPrice: number;
  direction: 'LONG' | 'SHORT' | 'long' | 'short';
  exitReason: string;
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  
  // Legacy fields for backward compatibility
  pnl?: number;
  pnlPercent?: number;
  fees?: number;
  slippage?: number;
  subPeriod?: number;
  
  // ATR & SL/TP data
  entryATR?: number;
  slPrice?: number;
  tpPrice?: number;
  slDistance?: number;
  tpDistance?: number;
  exitDistanceToSL?: number;
  exitDistanceToTP?: number;
  
  // ADX filter data
  entryADX?: number | null;
  adxThreshold?: number;
  adxPassed?: boolean;
  
  // MA state at entry
  entryFastMA?: number;
  entrySlowMA?: number;
  
  // Filter audit fields
  wasBlocked?: boolean;
  blockReason?: 'ADX_WEAK' | null;
  
  // What-if analysis (for blocked trades only)
  hypotheticalEntry?: number;
  hypotheticalExit?: number;
  hypotheticalExitTime?: string;
  hypotheticalExitReason?: string;
  hypotheticalPnl?: number;
  filterDecisionCorrect?: boolean;
  savedLoss?: number;
}

interface BacktestResult {
  maType: string;
  fast: number;
  slow: number;
  timeframe: string;
  netRoi: number;
  winRate: number;
  totalTrades: number;
  maxDrawdown: number;
  profitFactor: number;
  sharpe: number;
  trades?: TradeDetail[];
}

interface TradeDetailsModalProps {
  open: boolean;
  onClose: () => void;
  result: BacktestResult;
}

export const TradeDetailsModal: React.FC<TradeDetailsModalProps> = ({
  open,
  onClose,
  result
}) => {
  const formatNumber = (num: number, decimals = 2) => {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(num);
  };

  const formatCurrency = (num: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD'
    }).format(num);
  };

  const formatDateTime = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const trades = result.trades || [];
  const getPnl = (t: TradeDetail) => t.netPnlPercent ?? t.pnlPercent ?? 0;
  const winningTrades = trades.filter(t => getPnl(t) > 0);
  const losingTrades = trades.filter(t => getPnl(t) < 0);
  const blockedTrades = trades.filter(t => t.wasBlocked === true);

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-6xl max-h-[80vh]">
        <DialogHeader>
          <DialogTitle>
            Trade Details - {result.maType} {result.fast}/{result.slow} @ {result.timeframe}
          </DialogTitle>
          <DialogDescription>
            <div className="flex gap-6 mt-2">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Total Trades:</span>
                <span className="font-semibold">{result.totalTrades}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Win Rate:</span>
                <span className={cn(
                  "font-semibold",
                  result.winRate >= 0.5 ? "text-green-500" : "text-red-500"
                )}>
                  {formatNumber(result.winRate * 100, 1)}%
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Net ROI:</span>
                <span className={cn(
                  "font-semibold",
                  result.netRoi >= 0 ? "text-green-500" : "text-red-500"
                )}>
                  {result.netRoi >= 0 ? '+' : ''}{formatNumber(result.netRoi, 2)}%
                </span>
              </div>
            </div>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Summary Stats */}
          <div className="grid grid-cols-4 gap-4">
            <div className="p-3 border rounded-lg bg-green-500/10">
              <div className="text-sm text-muted-foreground">Winning Trades</div>
              <div className="text-2xl font-bold text-green-500">{winningTrades.length}</div>
              <div className="text-sm">
                Avg Win: {formatNumber(
                  winningTrades.reduce((sum, t) => sum + getPnl(t), 0) / winningTrades.length || 0,
                  2
                )}%
              </div>
            </div>
            <div className="p-3 border rounded-lg bg-red-500/10">
              <div className="text-sm text-muted-foreground">Losing Trades</div>
              <div className="text-2xl font-bold text-red-500">{losingTrades.length}</div>
              <div className="text-sm">
                Avg Loss: {formatNumber(
                  losingTrades.reduce((sum, t) => sum + getPnl(t), 0) / losingTrades.length || 0,
                  2
                )}%
              </div>
            </div>
            <div className="p-3 border rounded-lg bg-yellow-500/10">
              <div className="text-sm text-muted-foreground">Blocked by ADX</div>
              <div className="text-2xl font-bold text-yellow-500">{blockedTrades.length}</div>
              <div className="text-sm">
                Saved Loss: {formatNumber(
                  blockedTrades.reduce((sum, t) => sum + (t.savedLoss || 0), 0),
                  2
                )}%
              </div>
            </div>
            <div className="p-3 border rounded-lg">
              <div className="text-sm text-muted-foreground">Profit Factor</div>
              <div className="text-2xl font-bold">{formatNumber(result.profitFactor, 2)}</div>
              <div className="text-sm">
                Sharpe: {formatNumber(result.sharpe, 2)}
              </div>
            </div>
          </div>

          {/* Trade List */}
          <div className="border rounded-lg">
            <ScrollArea className="h-[400px]">
              <Table>
                <TableHeader>
                  <TableRow className="text-xs">
                    {/* Section A: Trade Basics */}
                    <TableHead>#</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Dir</TableHead>
                    <TableHead>Entry Time</TableHead>
                    <TableHead className="text-right">Entry $</TableHead>
                    <TableHead className="text-right">Exit $</TableHead>
                    <TableHead className="text-right">Net P&L</TableHead>
                    <TableHead>Exit</TableHead>
                    {/* Section B: ATR & SL/TP */}
                    <TableHead className="text-right">ATR</TableHead>
                    <TableHead className="text-right">SL $</TableHead>
                    <TableHead className="text-right">TP $</TableHead>
                    <TableHead className="text-right">Exit→SL</TableHead>
                    <TableHead className="text-right">Exit→TP</TableHead>
                    {/* Section C: ADX Filter */}
                    <TableHead className="text-right">ADX</TableHead>
                    <TableHead>ADX?</TableHead>
                    <TableHead>Blocked?</TableHead>
                    <TableHead>Reason</TableHead>
                    {/* Section D: What-If */}
                    <TableHead className="text-right">Hypo P&L</TableHead>
                    <TableHead>Saved?</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {trades.map((trade, index) => {
                    const pnl = getPnl(trade);
                    const isBlocked = trade.wasBlocked === true;
                    const dir = trade.direction.toUpperCase();
                    const isLong = dir === 'LONG';
                    return (
                    <TableRow key={index} className={cn("text-xs", isBlocked && "bg-yellow-500/10")}>
                      {/* # */}
                      <TableCell className="font-mono">{trade.id ?? index + 1}</TableCell>
                      {/* Status */}
                      <TableCell>
                        {isBlocked ? (
                          <Badge variant="outline" className="text-yellow-500 border-yellow-500 text-xs">BLOCKED</Badge>
                        ) : (
                          <Badge variant="outline" className="text-green-500 border-green-500 text-xs">TAKEN</Badge>
                        )}
                      </TableCell>
                      {/* Direction */}
                      <TableCell>
                        <Badge variant={isLong ? 'default' : 'secondary'} className="text-xs">{dir}</Badge>
                      </TableCell>
                      {/* Entry Time */}
                      <TableCell className="whitespace-nowrap">{formatDateTime(trade.entryTime)}</TableCell>
                      {/* Entry Price */}
                      <TableCell className="text-right font-mono">{formatCurrency(trade.entryPrice)}</TableCell>
                      {/* Exit Price */}
                      <TableCell className="text-right font-mono">{formatCurrency(trade.exitPrice)}</TableCell>
                      {/* Net P&L */}
                      <TableCell className="text-right">
                        <span className={cn("font-semibold", pnl >= 0 ? "text-green-500" : "text-red-500")}>
                          {pnl >= 0 ? '+' : ''}{formatNumber(pnl, 2)}%
                        </span>
                      </TableCell>
                      {/* Exit Reason */}
                      <TableCell>
                        <Badge variant={
                          trade.exitReason === 'TP' ? 'default' :
                          trade.exitReason === 'SL' ? 'destructive' : 'outline'
                        } className="text-xs">{trade.exitReason}</Badge>
                      </TableCell>
                      {/* Entry ATR */}
                      <TableCell className="text-right font-mono">
                        {trade.entryATR != null ? formatCurrency(trade.entryATR) : '-'}
                      </TableCell>
                      {/* SL Price */}
                      <TableCell className="text-right font-mono text-red-400">
                        {trade.slPrice != null ? formatCurrency(trade.slPrice) : '-'}
                      </TableCell>
                      {/* TP Price */}
                      <TableCell className="text-right font-mono text-green-400">
                        {trade.tpPrice != null ? formatCurrency(trade.tpPrice) : '-'}
                      </TableCell>
                      {/* Exit → SL distance */}
                      <TableCell className="text-right font-mono">
                        {trade.exitDistanceToSL != null ? (
                          <span className={trade.exitDistanceToSL >= 0 ? "text-green-400" : "text-red-400"}>
                            {trade.exitDistanceToSL >= 0 ? '+' : ''}{formatCurrency(trade.exitDistanceToSL)}
                          </span>
                        ) : '-'}
                      </TableCell>
                      {/* Exit → TP distance */}
                      <TableCell className="text-right font-mono">
                        {trade.exitDistanceToTP != null ? (
                          <span className={trade.exitDistanceToTP <= 0 ? "text-green-400" : "text-yellow-400"}>
                            {trade.exitDistanceToTP >= 0 ? '+' : ''}{formatCurrency(trade.exitDistanceToTP)}
                          </span>
                        ) : '-'}
                      </TableCell>
                      {/* ADX Value */}
                      <TableCell className="text-right font-mono">
                        {trade.entryADX != null ? formatNumber(trade.entryADX, 1) : 'N/A'}
                      </TableCell>
                      {/* ADX Pass? */}
                      <TableCell>
                        {trade.adxPassed === true ? (
                          <Badge className="bg-green-600 text-xs">✅ Yes</Badge>
                        ) : trade.adxPassed === false ? (
                          <Badge variant="destructive" className="text-xs">❌ No</Badge>
                        ) : '-'}
                      </TableCell>
                      {/* Blocked? */}
                      <TableCell>
                        {isBlocked ? (
                          <Badge variant="outline" className="text-yellow-500 border-yellow-500 text-xs">✅ Yes</Badge>
                        ) : (
                          <Badge variant="outline" className="text-gray-400 text-xs">❌ No</Badge>
                        )}
                      </TableCell>
                      {/* Block Reason */}
                      <TableCell className="text-xs">
                        {isBlocked && trade.blockReason ? (
                          <span className="text-yellow-500">{trade.blockReason}</span>
                        ) : '-'}
                      </TableCell>
                      {/* Hypothetical P&L */}
                      <TableCell className="text-right font-mono">
                        {isBlocked && trade.hypotheticalPnl != null ? (
                          <span className={cn("font-semibold", trade.hypotheticalPnl >= 0 ? "text-green-500" : "text-red-500")}>
                            {trade.hypotheticalPnl >= 0 ? '+' : ''}{formatNumber(trade.hypotheticalPnl, 2)}%
                          </span>
                        ) : '-'}
                      </TableCell>
                      {/* Saved Loss? */}
                      <TableCell className="text-center">
                        {isBlocked && trade.filterDecisionCorrect ? (
                          <span className="text-xl">💰</span>
                        ) : isBlocked && trade.hypotheticalPnl != null && trade.hypotheticalPnl > 0 ? (
                          <span className="text-red-400 text-xs">Missed</span>
                        ) : '-'}
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </ScrollArea>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
