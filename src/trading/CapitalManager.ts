export interface CapitalConfig {
  initialCapital: number;
  reinvestPercent: number;
  goalTarget?: number;
}

export class CapitalManager {
  private capital: number;
  private reinvestPercent: number;
  private goalTarget?: number;
  private withdrawnProfit: number = 0;

  constructor(config: CapitalConfig) {
    this.capital = config.initialCapital;
    this.reinvestPercent = Math.min(Math.max(config.reinvestPercent, 0), 1);
    this.goalTarget = config.goalTarget;
  }

  public getCapital(): number {
    return this.capital;
  }

  public getGoal(): number | undefined {
    return this.goalTarget;
  }

  public getWithdrawnProfit(): number {
    return this.withdrawnProfit;
  }

  public setReinvestPercent(p: number): void {
    this.reinvestPercent = Math.min(Math.max(p, 0), 1);
  }

  public applyPnL(pnlCurrency: number): void {
    if (pnlCurrency > 0) {
      const reinvestAmount = pnlCurrency * this.reinvestPercent;
      const withdrawn = pnlCurrency - reinvestAmount;
      this.capital += reinvestAmount;
      this.withdrawnProfit += withdrawn;
    } else {
      this.capital += pnlCurrency;
      if (this.capital < 0) this.capital = 0;
    }
  }

  public hasReachedGoal(): boolean {
    if (this.goalTarget == null) return false;
    return this.capital >= this.goalTarget;
  }
}
