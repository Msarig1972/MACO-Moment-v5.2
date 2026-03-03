import { PHSoldierProcessor } from '../trading/pulsehunter/PHSoldierProcessor';

describe('PulseHunter 60-bar eligibility', () => {
  const soldier = { id: 's1', symbol: 'TEST/USDT', profileId: 'volatile' };
  const checkpointTs = 1700000000000;
  const makeCandles = (n: number): any[] => Array.from({ length: n }, (_, i) => [i, 1, 1, 1, 1, 1]);
  const fallbackResults: any[] = Array.from({ length: 4 }, () => ({ candles: [], method: 'primary', attempts: 1 }));

  it('passes at exactly 60 bars', () => {
    const processor = new PHSoldierProcessor();
    const result = (processor as any).checkEligibility(
      soldier,
      checkpointTs,
      makeCandles(60),
      makeCandles(60),
      makeCandles(60),
      makeCandles(60),
      fallbackResults
    );

    expect(result.eligible).toBe(true);
    expect(result.skipPacket).toBeUndefined();
  });

  it('skips with INSUFFICIENT_HISTORY_1D at 59 daily bars', () => {
    const processor = new PHSoldierProcessor();
    const result = (processor as any).checkEligibility(
      soldier,
      checkpointTs,
      makeCandles(60),
      makeCandles(60),
      makeCandles(60),
      makeCandles(59),
      fallbackResults
    );

    expect(result.eligible).toBe(false);
    expect(result.skipPacket.decision).toBe('SKIP');
    expect(result.skipPacket.reasonCodes).toContain('INSUFFICIENT_HISTORY_1D');
    expect(result.skipPacket.decisionNoteShort).toContain('1d=59');
    expect(result.skipPacket.availableBars['1d']).toBe(59);
  });
});
