import { CapitalManager } from '../trading/CapitalManager';

describe('CapitalManager', () => {
  it('applies reinvestment for winning trades', () => {
    const cm = new CapitalManager({ initialCapital: 1000, reinvestPercent: 0.5 });
    // +10% PnL on $1000 = +$100
    cm.applyPnL(100);
    // 50 reinvest, 50 withdrawn
    expect(cm.getCapital()).toBeCloseTo(1050, 6);
    expect(cm.getWithdrawnProfit()).toBeCloseTo(50, 6);
  });

  it('fully absorbs losses from capital', () => {
    const cm = new CapitalManager({ initialCapital: 1000, reinvestPercent: 0.5 });
    cm.applyPnL(-120);
    expect(cm.getCapital()).toBeCloseTo(880, 6);
    expect(cm.getWithdrawnProfit()).toBeCloseTo(0, 6);
  });

  it('does not allow negative capital', () => {
    const cm = new CapitalManager({ initialCapital: 50, reinvestPercent: 0.5 });
    cm.applyPnL(-1000);
    expect(cm.getCapital()).toBe(0);
  });

  it('compounds correctly across multiple trades with reinvest', () => {
    const cm = new CapitalManager({ initialCapital: 1000, reinvestPercent: 0.25 });
    // Trade 1: +10% => +$100 => reinvest $25, withdraw $75
    cm.applyPnL(100);
    expect(cm.getCapital()).toBeCloseTo(1025, 6);
    expect(cm.getWithdrawnProfit()).toBeCloseTo(75, 6);

    // Trade 2: -5% of (new capital notionally). We pass currency PnL
    // If a Soldier used 1x leverage position on $1025, -5% => -$51.25
    cm.applyPnL(-51.25);
    expect(cm.getCapital()).toBeCloseTo(973.75, 6);

    // Trade 3: +$200 profit => reinvest 25% ($50)
    cm.applyPnL(200);
    expect(cm.getCapital()).toBeCloseTo(1023.75, 6);
    expect(cm.getWithdrawnProfit()).toBeCloseTo(125, 6);
  });

  it('detects goal target reached', () => {
    const cm = new CapitalManager({ initialCapital: 900, reinvestPercent: 1, goalTarget: 1000 });
    expect(cm.hasReachedGoal()).toBe(false);
    cm.applyPnL(120);
    expect(cm.hasReachedGoal()).toBe(true);
  });
});
