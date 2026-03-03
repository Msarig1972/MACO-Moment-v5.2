import { renderHook, act } from '@testing-library/react';
import { useDashboardStore } from '../state/store';
describe('SoldierOps State Management', () => {
    beforeEach(() => {
        // Reset store before each test
        useDashboardStore.setState({
            accounts: [],
            selectedAccountId: 'all',
            metrics: {},
            soldiers: {},
            trades: [],
            paused: false,
            paperMode: false
        });
    });
    describe('Soldier Filtering', () => {
        it('should filter soldiers by account', () => {
            const { result } = renderHook(() => useDashboardStore());
            // Setup test data
            act(() => {
                result.current.setAccounts([
                    { id: 'acc-1', name: 'Account 1' },
                    { id: 'acc-2', name: 'Account 2' }
                ]);
                result.current.setSoldiers('acc-1', [
                    {
                        id: 'soldier-1',
                        accountId: 'acc-1',
                        symbol: 'BTC/USDT',
                        pnl: 100,
                        capitalU: 1000,
                        champion: 'EMA 20/50',
                        status: 'active'
                    }
                ]);
                result.current.setSoldiers('acc-2', [
                    {
                        id: 'soldier-2',
                        accountId: 'acc-2',
                        symbol: 'ETH/USDT',
                        pnl: -50,
                        capitalU: 500,
                        champion: 'SMA 10/30',
                        status: 'idle'
                    }
                ]);
            });
            // Test filtering for all accounts
            expect(result.current.getFilteredSoldiers()).toHaveLength(2);
            // Test filtering for specific account
            act(() => {
                result.current.setSelectedAccount('acc-1');
            });
            const acc1Soldiers = result.current.getFilteredSoldiers();
            expect(acc1Soldiers).toHaveLength(1);
            expect(acc1Soldiers[0].symbol).toBe('BTC/USDT');
            // Switch to acc-2
            act(() => {
                result.current.setSelectedAccount('acc-2');
            });
            const acc2Soldiers = result.current.getFilteredSoldiers();
            expect(acc2Soldiers).toHaveLength(1);
            expect(acc2Soldiers[0].symbol).toBe('ETH/USDT');
        });
        it('should return empty array for non-existent account', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setSelectedAccount('non-existent');
            });
            expect(result.current.getFilteredSoldiers()).toEqual([]);
        });
    });
    describe('Soldier Updates', () => {
        it('should update individual soldier properties', () => {
            const { result } = renderHook(() => useDashboardStore());
            // Setup initial soldier
            act(() => {
                result.current.setSoldiers('acc-1', [
                    {
                        id: 'soldier-1',
                        accountId: 'acc-1',
                        symbol: 'BTC/USDT',
                        direction: 'long',
                        entryTime: Date.now(),
                        pnl: 0,
                        capitalU: 1000,
                        champion: 'EMA 20/50',
                        status: 'active'
                    }
                ]);
            });
            // Update soldier
            act(() => {
                result.current.updateSoldier('soldier-1', {
                    pnl: 150,
                    pnlPercent: 15,
                    status: 'paused'
                });
            });
            const soldiers = result.current.getFilteredSoldiers();
            expect(soldiers[0].pnl).toBe(150);
            expect(soldiers[0].pnlPercent).toBe(15);
            expect(soldiers[0].status).toBe('paused');
        });
        it('should handle updates for soldiers in different accounts', () => {
            const { result } = renderHook(() => useDashboardStore());
            // Setup soldiers in multiple accounts
            act(() => {
                result.current.setSoldiers('acc-1', [
                    { id: 's1', accountId: 'acc-1', symbol: 'BTC/USDT', pnl: 0, capitalU: 1000, champion: 'EMA', status: 'active' }
                ]);
                result.current.setSoldiers('acc-2', [
                    { id: 's2', accountId: 'acc-2', symbol: 'ETH/USDT', pnl: 0, capitalU: 500, champion: 'SMA', status: 'active' }
                ]);
            });
            // Update soldier in acc-2
            act(() => {
                result.current.updateSoldier('s2', { pnl: 200 });
            });
            // Verify update only affected the correct soldier
            act(() => {
                result.current.setSelectedAccount('acc-1');
            });
            expect(result.current.getFilteredSoldiers()[0].pnl).toBe(0);
            act(() => {
                result.current.setSelectedAccount('acc-2');
            });
            expect(result.current.getFilteredSoldiers()[0].pnl).toBe(200);
        });
    });
    describe('Status Grouping', () => {
        it('should correctly group soldiers by status', () => {
            const { result } = renderHook(() => useDashboardStore());
            act(() => {
                result.current.setSoldiers('acc-1', [
                    { id: 's1', accountId: 'acc-1', symbol: 'BTC/USDT', pnl: 0, capitalU: 1000, champion: 'EMA', status: 'active' },
                    { id: 's2', accountId: 'acc-1', symbol: 'ETH/USDT', pnl: 0, capitalU: 500, champion: 'SMA', status: 'idle' },
                    { id: 's3', accountId: 'acc-1', symbol: 'SOL/USDT', pnl: 0, capitalU: 250, champion: 'HMA', status: 'paused' },
                    { id: 's4', accountId: 'acc-1', symbol: 'ADA/USDT', pnl: 0, capitalU: 100, champion: 'WMA', status: 'active' }
                ]);
            });
            const soldiers = result.current.getFilteredSoldiers();
            const activeSoldiers = soldiers.filter(s => s.status === 'active');
            const idleSoldiers = soldiers.filter(s => s.status === 'idle');
            const pausedSoldiers = soldiers.filter(s => s.status === 'paused');
            expect(activeSoldiers).toHaveLength(2);
            expect(idleSoldiers).toHaveLength(1);
            expect(pausedSoldiers).toHaveLength(1);
        });
    });
    describe('Real-time Updates via WebSocket', () => {
        it('should handle soldier updates from WebSocket messages', () => {
            const { result } = renderHook(() => useDashboardStore());
            // Simulate WebSocket message for new soldiers
            act(() => {
                result.current.setSoldiers('acc-1', [
                    {
                        id: 'soldier-1',
                        accountId: 'acc-1',
                        symbol: 'BTC/USDT',
                        direction: 'long',
                        entryTime: Date.now() - 3600000, // 1 hour ago
                        entryPrice: 50000,
                        currentPrice: 51000,
                        pnl: 1000,
                        pnlPercent: 2,
                        capitalU: 51000,
                        goalU: 100000,
                        champion: 'HMA 75/500, 3m, OCO+MA',
                        status: 'active'
                    }
                ]);
            });
            const soldiers = result.current.getFilteredSoldiers();
            expect(soldiers).toHaveLength(1);
            expect(soldiers[0].pnl).toBe(1000);
            expect(soldiers[0].pnlPercent).toBe(2);
            // Simulate price update
            act(() => {
                result.current.updateSoldier('soldier-1', {
                    currentPrice: 52000,
                    pnl: 2000,
                    pnlPercent: 4,
                    capitalU: 52000
                });
            });
            const updatedSoldiers = result.current.getFilteredSoldiers();
            expect(updatedSoldiers[0].pnl).toBe(2000);
            expect(updatedSoldiers[0].pnlPercent).toBe(4);
            expect(updatedSoldiers[0].capitalU).toBe(52000);
        });
        it('should handle soldier status changes', () => {
            const { result } = renderHook(() => useDashboardStore());
            // Setup active soldier
            act(() => {
                result.current.setSoldiers('acc-1', [
                    {
                        id: 'soldier-1',
                        accountId: 'acc-1',
                        symbol: 'BTC/USDT',
                        pnl: 100,
                        capitalU: 1000,
                        champion: 'EMA',
                        status: 'active'
                    }
                ]);
            });
            // Pause soldier
            act(() => {
                result.current.updateSoldier('soldier-1', { status: 'paused' });
            });
            expect(result.current.getFilteredSoldiers()[0].status).toBe('paused');
            // Resume soldier
            act(() => {
                result.current.updateSoldier('soldier-1', { status: 'active' });
            });
            expect(result.current.getFilteredSoldiers()[0].status).toBe('active');
            // Stop soldier (becomes idle)
            act(() => {
                result.current.updateSoldier('soldier-1', {
                    status: 'idle',
                    direction: undefined,
                    entryTime: undefined,
                    entryPrice: undefined,
                    currentPrice: undefined,
                    pnl: 0,
                    pnlPercent: undefined
                });
            });
            const idleSoldier = result.current.getFilteredSoldiers()[0];
            expect(idleSoldier.status).toBe('idle');
            expect(idleSoldier.direction).toBeUndefined();
            expect(idleSoldier.pnl).toBe(0);
        });
    });
});
