import { Trade } from '../state/store'

export type TradeFilter = {
  accountId?: string | 'all'
  symbol?: string
  start?: number // ms
  end?: number // ms
  direction?: 'long' | 'short' | 'all'
  status?: 'open' | 'closed' | 'all'
  pnlMin?: number // currency
  pnlMax?: number // currency
}

export function filterTrades(trades: any, f: TradeFilter): Trade[] {
  // Handle case where trades is an object like { "accountId": [trade1, trade2] }
  let tradesArray: Trade[] = [];

  if (Array.isArray(trades)) {
    tradesArray = trades;
  } else if (trades && typeof trades === 'object') {
    // Flatten object values (e.g., { "binance-123": [...] } → [...])
    tradesArray = Object.values(trades).flat();
  }
  // If trades is null/undefined/empty, tradesArray remains []

  // Now filter safely
  return tradesArray.filter(t => {
    // Skip null/undefined trades
    if (!t) return false;

    // Ensure required fields exist
    if (typeof t.accountId !== 'string') return false;
    if (typeof t.symbol !== 'string') return false;
    if (typeof t.entryTime !== 'number') return false;

    if (f.accountId && f.accountId !== 'all' && t.accountId !== f.accountId) return false;
    if (f.symbol && !t.symbol.toLowerCase().includes(f.symbol.toLowerCase())) return false;
    if (f.direction && f.direction !== 'all' && t.direction !== f.direction) return false;
    if (f.status && f.status !== 'all' && t.status !== f.status) return false;
    if (f.start && t.entryTime < f.start) return false;
    if (f.end && t.entryTime > f.end) return false;
    if (typeof f.pnlMin === 'number' && typeof t.pnlCurrency === 'number' && t.pnlCurrency < f.pnlMin) return false;
    if (typeof f.pnlMax === 'number' && typeof t.pnlCurrency === 'number' && t.pnlCurrency > f.pnlMax) return false;

    return true;
  });
}