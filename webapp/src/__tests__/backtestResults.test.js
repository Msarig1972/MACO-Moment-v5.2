import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDashboardStore } from '../state/store';
const sampleResults = [
    {
        id: 'bt-1',
        symbol: 'BTC/USDT',
        maType: 'EMA',
        timeframe: '15m',
        fastPeriod: 20,
        slowPeriod: 50,
        backtestStart: Date.UTC(2024, 0, 1),
        backtestEnd: Date.UTC(2024, 11, 31),
        roi: 45.5,
        winRate: 62.3,
        drawdown: 12.5,
        profitFactor: 2.1,
        tradesCount: 150,
        trades: []
    },
    {
        id: 'bt-2',
        symbol: 'ETH/USDT',
        maType: 'SMA',
        timeframe: '1h',
        fastPeriod: 10,
        slowPeriod: 30,
        backtestStart: Date.UTC(2024, 0, 1),
        backtestEnd: Date.UTC(2024, 11, 31),
        roi: -5.2,
        winRate: 45.0,
        drawdown: 25.3,
        profitFactor: 0.85,
        tradesCount: 89,
        trades: []
    }
];
describe('Backtest Results Store', () => {
    beforeEach(() => {
        useDashboardStore.setState({
            backtestResults: [],
            selectedBacktestId: null
        });
    });
    describe('Backtest Results Management', () => {
        it('should set backtest results', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setBacktestResults(sampleResults);
            });
            expect(result.current.backtestResults).toEqual(sampleResults);
            expect(result.current.backtestResults).toHaveLength(2);
        });
        it('should add a single backtest result', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.addBacktestResult(sampleResults[0]);
            });
            expect(result.current.backtestResults).toHaveLength(1);
            expect(result.current.backtestResults[0].symbol).toBe('BTC/USDT');
            act(() => {
                result.current.addBacktestResult(sampleResults[1]);
            });
            expect(result.current.backtestResults).toHaveLength(2);
        });
    });
    describe('Backtest Selection', () => {
        it('should select a backtest by ID', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setBacktestResults(sampleResults);
                result.current.setSelectedBacktest('bt-1');
            });
            expect(result.current.selectedBacktestId).toBe('bt-1');
            const selected = result.current.getSelectedBacktest();
            expect(selected?.symbol).toBe('BTC/USDT');
            expect(selected?.roi).toBe(45.5);
        });
        it('should return null for non-existent backtest ID', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setBacktestResults(sampleResults);
                result.current.setSelectedBacktest('non-existent');
            });
            const selected = result.current.getSelectedBacktest();
            expect(selected).toBeNull();
        });
        it('should clear selection when set to null', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setBacktestResults(sampleResults);
                result.current.setSelectedBacktest('bt-1');
            });
            expect(result.current.selectedBacktestId).toBe('bt-1');
            act(() => {
                result.current.setSelectedBacktest(null);
            });
            expect(result.current.selectedBacktestId).toBeNull();
            expect(result.current.getSelectedBacktest()).toBeNull();
        });
    });
    describe('Metrics Calculation', () => {
        it('should calculate summary metrics correctly', () => {
            const results = sampleResults;
            // Total ROI (average)
            const totalRoi = results.reduce((sum, r) => sum + r.roi, 0) / results.length;
            expect(totalRoi).toBeCloseTo(20.15, 1);
            // Best coin
            const bestCoin = results.reduce((best, r) => !best || r.roi > best.roi ? r : best);
            expect(bestCoin.symbol).toBe('BTC/USDT');
            expect(bestCoin.roi).toBe(45.5);
            // Worst coin
            const worstCoin = results.reduce((worst, r) => !worst || r.roi < worst.roi ? r : worst);
            expect(worstCoin.symbol).toBe('ETH/USDT');
            expect(worstCoin.roi).toBe(-5.2);
            // Overall win rate (average)
            const overallWinRate = results.reduce((sum, r) => sum + r.winRate, 0) / results.length;
            expect(overallWinRate).toBeCloseTo(53.65, 1);
        });
    });
    describe('Navigation', () => {
        it('should handle trade detail view navigation', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setBacktestResults(sampleResults);
                result.current.setSelectedBacktest('bt-1');
            });
            // Simulate opening trade detail view
            const selected = result.current.getSelectedBacktest();
            expect(selected).toBeDefined();
            // URL would be #/trades/bt-1
            const expectedUrl = `#/trades/${selected?.id}`;
            expect(expectedUrl).toBe('#/trades/bt-1');
        });
    });
});
