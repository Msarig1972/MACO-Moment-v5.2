/**
 * BacktestDebugLogger.ts
 * 
 * Provides detailed debug logging and validation for lookahead-free backtests.
 * Helps verify that decisions are made only with data available at decision time.
 */

import { HTFBar, FormingBar } from './HTFBarBuilder';
import { TFIndicatorState } from './IncrementalIndicators';

export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  stats: ValidationStats;
}

export interface ValidationStats {
  totalDecisions: number;
  decisionsWithCompleteData: number;
  decisionsWithPartialHTF: number;
  htfBarsUsedBeforeClose: number;  // Should be 0 for no lookahead
  indicatorLookaheadViolations: number;  // Should be 0
  maxFormingBarPercentUsed: number;
}

export interface DecisionSnapshot {
  timestamp: number;
  timeISO: string;
  ltfCandle: {
    timestamp: number;
    open: number;
    high: number;
    low: number;
    close: number;
  };
  htfState: {
    tf1h: HTFStateSnapshot;
    tf4h: HTFStateSnapshot;
    tf1d: HTFStateSnapshot;
  };
  indicatorState: {
    tf1h: TFIndicatorState;
    tf4h: TFIndicatorState;
    tf1d: TFIndicatorState;
  };
  decision: {
    action: 'NONE' | 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_LONG' | 'EXIT_SHORT';
    reason: string;
  };
  validation: {
    usedClosedBarsOnly: boolean;
    indicatorsFromClosedBars: boolean;
    noFutureDataAccess: boolean;
  };
}

export interface HTFStateSnapshot {
  lastClosedBar: {
    timestamp: number;
    timeISO: string;
    close: number;
    isBeforeDecision: boolean;  // Must be true for no lookahead
  } | null;
  formingBar: {
    startTimestamp: number;
    percentComplete: number;
    currentClose: number;  // This should NOT be used for decisions
  } | null;
  closedBarCount: number;
}

export class BacktestDebugLogger {
  private snapshots: DecisionSnapshot[] = [];
  private maxSnapshots: number;
  private enabled: boolean;
  
  constructor(enabled: boolean = false, maxSnapshots: number = 1000) {
    this.enabled = enabled;
    this.maxSnapshots = maxSnapshots;
  }
  
  /**
   * Log a decision snapshot
   */
  public logDecision(
    decisionTimestamp: number,
    ltfCandle: { timestamp: number; open: number; high: number; low: number; close: number },
    htfState: {
      tf1h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf4h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf1d: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
    },
    indicatorState: {
      tf1h: TFIndicatorState;
      tf4h: TFIndicatorState;
      tf1d: TFIndicatorState;
    },
    decision: { action: 'NONE' | 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_LONG' | 'EXIT_SHORT'; reason: string }
  ): void {
    if (!this.enabled || this.snapshots.length >= this.maxSnapshots) return;
    
    const snapshot: DecisionSnapshot = {
      timestamp: decisionTimestamp,
      timeISO: new Date(decisionTimestamp).toISOString(),
      ltfCandle: {
        timestamp: ltfCandle.timestamp,
        open: ltfCandle.open,
        high: ltfCandle.high,
        low: ltfCandle.low,
        close: ltfCandle.close
      },
      htfState: {
        tf1h: this.createHTFSnapshot(htfState.tf1h, decisionTimestamp),
        tf4h: this.createHTFSnapshot(htfState.tf4h, decisionTimestamp),
        tf1d: this.createHTFSnapshot(htfState.tf1d, decisionTimestamp)
      },
      indicatorState: {
        tf1h: indicatorState.tf1h,
        tf4h: indicatorState.tf4h,
        tf1d: indicatorState.tf1d
      },
      decision,
      validation: {
        usedClosedBarsOnly: this.validateClosedBarsOnly(htfState, decisionTimestamp),
        indicatorsFromClosedBars: this.validateIndicatorsFromClosedBars(indicatorState, htfState),
        noFutureDataAccess: this.validateNoFutureData(htfState, decisionTimestamp)
      }
    };
    
    this.snapshots.push(snapshot);
  }
  
  private createHTFSnapshot(
    state: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number },
    decisionTimestamp: number
  ): HTFStateSnapshot {
    return {
      lastClosedBar: state.lastClosed ? {
        timestamp: state.lastClosed.timestamp,
        timeISO: new Date(state.lastClosed.timestamp).toISOString(),
        close: state.lastClosed.close,
        isBeforeDecision: state.lastClosed.timestamp < decisionTimestamp
      } : null,
      formingBar: state.forming ? {
        startTimestamp: state.forming.startTimestamp,
        percentComplete: state.forming.percentComplete,
        currentClose: state.forming.close
      } : null,
      closedBarCount: state.closedCount
    };
  }
  
  private validateClosedBarsOnly(
    htfState: {
      tf1h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf4h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf1d: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
    },
    decisionTimestamp: number
  ): boolean {
    // Check that all used closed bars are actually closed (timestamp < decision time)
    const tf1hValid = !htfState.tf1h.lastClosed || htfState.tf1h.lastClosed.timestamp < decisionTimestamp;
    const tf4hValid = !htfState.tf4h.lastClosed || htfState.tf4h.lastClosed.timestamp < decisionTimestamp;
    const tf1dValid = !htfState.tf1d.lastClosed || htfState.tf1d.lastClosed.timestamp < decisionTimestamp;
    
    return tf1hValid && tf4hValid && tf1dValid;
  }
  
  private validateIndicatorsFromClosedBars(
    indicatorState: {
      tf1h: TFIndicatorState;
      tf4h: TFIndicatorState;
      tf1d: TFIndicatorState;
    },
    htfState: {
      tf1h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf4h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf1d: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
    }
  ): boolean {
    // Indicators bar count should match closed bar count
    const tf1hMatch = indicatorState.tf1h.barCount === htfState.tf1h.closedCount;
    const tf4hMatch = indicatorState.tf4h.barCount === htfState.tf4h.closedCount;
    const tf1dMatch = indicatorState.tf1d.barCount === htfState.tf1d.closedCount;
    
    return tf1hMatch && tf4hMatch && tf1dMatch;
  }
  
  private validateNoFutureData(
    htfState: {
      tf1h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf4h: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
      tf1d: { lastClosed: HTFBar | null; forming: FormingBar | null; closedCount: number };
    },
    decisionTimestamp: number
  ): boolean {
    // Forming bars should not be used - we only check closed bars
    // The validation is that lastClosed timestamp < decision timestamp
    return this.validateClosedBarsOnly(htfState, decisionTimestamp);
  }
  
  /**
   * Validate all collected snapshots
   */
  public validate(): ValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    
    let decisionsWithCompleteData = 0;
    let decisionsWithPartialHTF = 0;
    let htfBarsUsedBeforeClose = 0;
    let indicatorLookaheadViolations = 0;
    let maxFormingBarPercentUsed = 0;
    
    for (const snapshot of this.snapshots) {
      // Check validation flags
      if (!snapshot.validation.usedClosedBarsOnly) {
        htfBarsUsedBeforeClose++;
        errors.push(`[${snapshot.timeISO}] Used HTF bar that wasn't fully closed`);
      }
      
      if (!snapshot.validation.indicatorsFromClosedBars) {
        indicatorLookaheadViolations++;
        errors.push(`[${snapshot.timeISO}] Indicator state doesn't match closed bar count`);
      }
      
      if (!snapshot.validation.noFutureDataAccess) {
        errors.push(`[${snapshot.timeISO}] Potential future data access detected`);
      }
      
      // Track forming bar usage (should not be used for decisions)
      const forming1h = snapshot.htfState.tf1h.formingBar;
      const forming4h = snapshot.htfState.tf4h.formingBar;
      const forming1d = snapshot.htfState.tf1d.formingBar;
      
      if (forming1h) maxFormingBarPercentUsed = Math.max(maxFormingBarPercentUsed, forming1h.percentComplete);
      if (forming4h) maxFormingBarPercentUsed = Math.max(maxFormingBarPercentUsed, forming4h.percentComplete);
      if (forming1d) maxFormingBarPercentUsed = Math.max(maxFormingBarPercentUsed, forming1d.percentComplete);
      
      // Check if all HTF data is complete
      const hasAll = snapshot.htfState.tf1h.lastClosedBar &&
                     snapshot.htfState.tf4h.lastClosedBar &&
                     snapshot.htfState.tf1d.lastClosedBar;
      
      if (hasAll) {
        decisionsWithCompleteData++;
      } else {
        decisionsWithPartialHTF++;
        if (snapshot.decision.action !== 'NONE') {
          warnings.push(`[${snapshot.timeISO}] Decision made with incomplete HTF data`);
        }
      }
    }
    
    const stats: ValidationStats = {
      totalDecisions: this.snapshots.length,
      decisionsWithCompleteData,
      decisionsWithPartialHTF,
      htfBarsUsedBeforeClose,
      indicatorLookaheadViolations,
      maxFormingBarPercentUsed
    };
    
    const isValid = htfBarsUsedBeforeClose === 0 && indicatorLookaheadViolations === 0;
    
    return {
      isValid,
      errors,
      warnings,
      stats
    };
  }
  
  /**
   * Get summary report
   */
  public getSummaryReport(): string {
    const validation = this.validate();
    
    let report = '=== LOOKAHEAD VALIDATION REPORT ===\n\n';
    
    report += `Status: ${validation.isValid ? '✅ VALID - No lookahead detected' : '❌ INVALID - Lookahead bias found'}\n\n`;
    
    report += '--- Statistics ---\n';
    report += `Total decisions logged: ${validation.stats.totalDecisions}\n`;
    report += `Decisions with complete HTF data: ${validation.stats.decisionsWithCompleteData}\n`;
    report += `Decisions with partial HTF data: ${validation.stats.decisionsWithPartialHTF}\n`;
    report += `HTF bars used before close: ${validation.stats.htfBarsUsedBeforeClose} (should be 0)\n`;
    report += `Indicator lookahead violations: ${validation.stats.indicatorLookaheadViolations} (should be 0)\n`;
    report += `Max forming bar % seen: ${validation.stats.maxFormingBarPercentUsed.toFixed(1)}%\n\n`;
    
    if (validation.errors.length > 0) {
      report += '--- Errors ---\n';
      for (const error of validation.errors.slice(0, 10)) {
        report += `  ${error}\n`;
      }
      if (validation.errors.length > 10) {
        report += `  ... and ${validation.errors.length - 10} more errors\n`;
      }
      report += '\n';
    }
    
    if (validation.warnings.length > 0) {
      report += '--- Warnings ---\n';
      for (const warning of validation.warnings.slice(0, 10)) {
        report += `  ${warning}\n`;
      }
      if (validation.warnings.length > 10) {
        report += `  ... and ${validation.warnings.length - 10} more warnings\n`;
      }
      report += '\n';
    }
    
    return report;
  }
  
  /**
   * Get decision snapshots for a time range
   */
  public getSnapshotsInRange(startTime: number, endTime: number): DecisionSnapshot[] {
    return this.snapshots.filter(s => s.timestamp >= startTime && s.timestamp <= endTime);
  }
  
  /**
   * Get snapshots where decisions were made
   */
  public getDecisionSnapshots(): DecisionSnapshot[] {
    return this.snapshots.filter(s => s.decision.action !== 'NONE');
  }
  
  /**
   * Export snapshots as JSON
   */
  public exportJSON(): string {
    return JSON.stringify({
      validation: this.validate(),
      snapshots: this.snapshots
    }, null, 2);
  }
  
  /**
   * Clear all snapshots
   */
  public clear(): void {
    this.snapshots = [];
  }
  
  /**
   * Enable/disable logging
   */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }
  
  /**
   * Check if logging is enabled
   */
  public isEnabled(): boolean {
    return this.enabled;
  }
}

/**
 * Create a simple validation function for quick checks
 */
export function validateNoLookahead(
  decisionTimestamp: number,
  lastClosed1h: HTFBar | null,
  lastClosed4h: HTFBar | null,
  lastClosed1d: HTFBar | null
): { valid: boolean; reason: string } {
  if (lastClosed1h && lastClosed1h.timestamp >= decisionTimestamp) {
    return { valid: false, reason: `1h bar (${new Date(lastClosed1h.timestamp).toISOString()}) not closed at decision time` };
  }
  if (lastClosed4h && lastClosed4h.timestamp >= decisionTimestamp) {
    return { valid: false, reason: `4h bar (${new Date(lastClosed4h.timestamp).toISOString()}) not closed at decision time` };
  }
  if (lastClosed1d && lastClosed1d.timestamp >= decisionTimestamp) {
    return { valid: false, reason: `1d bar (${new Date(lastClosed1d.timestamp).toISOString()}) not closed at decision time` };
  }
  return { valid: true, reason: 'All HTF bars properly closed before decision' };
}
