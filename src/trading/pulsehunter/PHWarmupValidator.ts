export interface WarmupResult {
  sufficient: boolean;
  details: {
    tf1d: { available: number; required: number; sufficient: boolean };
    tf4h: { available: number; required: number; sufficient: boolean };
    tfLtf: { available: number; required: number; sufficient: boolean };
  };
}

export function validateWarmup(candles1d: any[], candles4h: any[], candlesLtf: any[]): WarmupResult {
  const minRequiredBars = 60;
  const req1d = minRequiredBars;
  const req4h = minRequiredBars;
  const reqLtf = minRequiredBars;
  
  const details = {
    tf1d: { available: candles1d.length, required: req1d, sufficient: candles1d.length >= req1d },
    tf4h: { available: candles4h.length, required: req4h, sufficient: candles4h.length >= req4h },
    tfLtf: { available: candlesLtf.length, required: reqLtf, sufficient: candlesLtf.length >= reqLtf }
  };
  
  return {
    sufficient: details.tf1d.sufficient && details.tf4h.sufficient && details.tfLtf.sufficient,
    details
  };
}
