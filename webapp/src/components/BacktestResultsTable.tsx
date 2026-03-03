import React, { useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Eye, TrendingUp, TrendingDown } from 'lucide-react';
import { cn } from '../lib/utils';
import { TradeDetailsModal } from './TradeDetailsModal';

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

interface BacktestResultsTableProps {
  results: BacktestResult[];
  showTopN?: number;
}

export const BacktestResultsTable: React.FC<BacktestResultsTableProps> = ({ 
  results, 
  showTopN = 10 
}) => {
  const [selectedResult, setSelectedResult] = useState<BacktestResult | null>(null);
  const [showTradeDetails, setShowTradeDetails] = useState(false);

  const formatNumber = (num: number, decimals = 2) => {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(num);
  };

  const formatPercent = (num: number) => {
    return `${num >= 0 ? '+' : ''}${formatNumber(num, 2)}%`;
  };

  const displayResults = showTopN ? results.slice(0, showTopN) : results;

  const handleViewTrades = (result: BacktestResult) => {
    // Generate mock trades if not present
    if (!result.trades) {
      result.trades = generateMockTrades(result);
    }
    setSelectedResult(result);
    setShowTradeDetails(true);
  };

  const generateMockTrades = (result: BacktestResult): TradeDetail[] => {
    const trades: TradeDetail[] = [];
    const basePrice = 100;
    
    for (let i = 0; i < result.totalTrades; i++) {
      const direction: 'LONG' | 'SHORT' = Math.random() > 0.5 ? 'LONG' : 'SHORT';
      const entryPrice = basePrice * (1 + (Math.random() - 0.5) * 0.1);
      const netPnlPercent = (Math.random() - 0.5) * 10;
      const feesPercent = 0.08;
      const grossPnlPercent = netPnlPercent + feesPercent;
      const exitPrice = direction === 'LONG' 
        ? entryPrice * (1 + grossPnlPercent / 100)
        : entryPrice * (1 - grossPnlPercent / 100);
      const entryATR = entryPrice * 0.01;
      const slDistance = entryATR * 1.5;
      
      trades.push({
        id: i + 1,
        entryTime: new Date(Date.now() - Math.random() * 7 * 24 * 60 * 60 * 1000).toISOString(),
        exitTime: new Date(Date.now() - Math.random() * 6 * 24 * 60 * 60 * 1000).toISOString(),
        entryPrice,
        exitPrice,
        direction,
        grossPnlPercent,
        feesPercent,
        slippagePercent: 0.02,
        netPnlPercent,
        exitReason: ['TP', 'SL', 'MA_Cross', 'End_Of_Data'][Math.floor(Math.random() * 4)],
        // ATR/SL/TP
        entryATR,
        slPrice: direction === 'LONG' ? entryPrice - slDistance : entryPrice + slDistance,
        tpPrice: direction === 'LONG' ? entryPrice + slDistance * 3 : entryPrice - slDistance * 3,
        slDistance,
        tpDistance: slDistance * 3,
        exitDistanceToSL: Math.random() * slDistance,
        exitDistanceToTP: Math.random() * slDistance * 2,
        // ADX
        entryADX: Math.random() * 50,
        adxThreshold: 25,
        adxPassed: true,
        // MA
        entryFastMA: entryPrice * 0.99,
        entrySlowMA: entryPrice * 0.98,
        // Filter
        wasBlocked: false,
        blockReason: null,
        // Legacy
        pnl: (exitPrice - entryPrice) * (direction === 'LONG' ? 1 : -1),
        pnlPercent: netPnlPercent,
        fees: feesPercent,
        slippage: 0.02,
        subPeriod: Math.floor(Math.random() * 3) + 1
      });
    }
    
    return trades;
  };

  return (
    <>
      <div className="border rounded-lg overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[60px]">Rank</TableHead>
              <TableHead>MA Type</TableHead>
              <TableHead>Fast</TableHead>
              <TableHead>Slow</TableHead>
              <TableHead>TF</TableHead>
              <TableHead className="text-right">Net ROI %</TableHead>
              <TableHead className="text-right">Win Rate %</TableHead>
              <TableHead className="text-right"># Trades</TableHead>
              <TableHead className="text-right">Max DD %</TableHead>
              <TableHead className="text-right">Profit Factor</TableHead>
              <TableHead className="text-right">Sharpe</TableHead>
              <TableHead className="w-[100px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {displayResults.map((result, index) => (
              <TableRow 
                key={`${result.maType}-${result.fast}-${result.slow}-${result.timeframe}`}
                className={index < 5 ? 'bg-accent/5' : ''}
              >
                <TableCell>
                  <div className="flex items-center gap-2">
                    {index === 0 && <Badge variant="default" className="text-xs">Best</Badge>}
                    {index > 0 && index < 5 && <Badge variant="outline" className="text-xs">Top 5</Badge>}
                    {index >= 5 && <span className="text-muted-foreground">#{index + 1}</span>}
                  </div>
                </TableCell>
                <TableCell className="font-medium">{result.maType}</TableCell>
                <TableCell>{result.fast}</TableCell>
                <TableCell>{result.slow}</TableCell>
                <TableCell>
                  <Badge variant="outline">{result.timeframe}</Badge>
                </TableCell>
                <TableCell className="text-right">
                  <span className={cn(
                    "font-semibold flex items-center justify-end gap-1",
                    result.netRoi >= 0 ? "text-green-500" : "text-red-500"
                  )}>
                    {result.netRoi >= 0 ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : (
                      <TrendingDown className="h-3 w-3" />
                    )}
                    {formatPercent(result.netRoi)}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <span className={cn(
                    result.winRate >= 0.5 ? "text-green-500" : "text-yellow-500"
                  )}>
                    {formatNumber(result.winRate * 100, 1)}%
                  </span>
                </TableCell>
                <TableCell className="text-right">{result.totalTrades}</TableCell>
                <TableCell className="text-right">
                  <span className="text-red-500">
                    -{formatNumber(result.maxDrawdown, 2)}%
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <span className={cn(
                    result.profitFactor >= 1.5 ? "text-green-500" : 
                    result.profitFactor >= 1.0 ? "text-yellow-500" : "text-red-500"
                  )}>
                    {formatNumber(result.profitFactor, 2)}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <span className={cn(
                    result.sharpe >= 1.0 ? "text-green-500" : 
                    result.sharpe >= 0.5 ? "text-yellow-500" : "text-red-500"
                  )}>
                    {formatNumber(result.sharpe, 2)}
                  </span>
                </TableCell>
                <TableCell>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleViewTrades(result)}
                  >
                    <Eye className="h-4 w-4 mr-1" />
                    Trades
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {selectedResult && (
        <TradeDetailsModal
          open={showTradeDetails}
          onClose={() => setShowTradeDetails(false)}
          result={selectedResult}
        />
      )}
    </>
  );
};
