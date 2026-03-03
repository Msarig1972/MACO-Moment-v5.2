import { PHDecisionPacket } from './PHTypes';
import { PHSoldierState } from './PHState';
import { PHEvaluatorV12 } from './v12/PHEvaluatorV12';

type CandleTuple = [number, number, number, number, number, number];

type HeatInputs = {
  gainerRank: number | null;
  volumeRatio: number;
  attentionEventCount: number;
};

export class PHEvaluator {
  private readonly evaluatorV12 = new PHEvaluatorV12();

  evaluate(
    soldierId: string,
    symbol: string,
    state: PHSoldierState,
    candles1d: CandleTuple[],
    candles4h: CandleTuple[],
    candles1hOr15m: CandleTuple[],
    maybe15mOrHeat?: CandleTuple[] | HeatInputs,
    maybeHeat?: HeatInputs
  ): PHDecisionPacket {
    let candles1h: CandleTuple[];
    let candles15m: CandleTuple[];
    let heatInputs: HeatInputs;

    if (Array.isArray(maybe15mOrHeat)) {
      candles1h = candles1hOr15m;
      candles15m = maybe15mOrHeat;
      heatInputs = maybeHeat ?? this.defaultHeatInputs();
    } else {
      candles1h = candles1hOr15m;
      candles15m = candles1hOr15m;
      heatInputs = maybe15mOrHeat ?? this.defaultHeatInputs();
    }

    return this.evaluatorV12.evaluate(
      soldierId,
      symbol,
      state,
      candles1d,
      candles4h,
      candles1h,
      candles15m,
      heatInputs
    );
  }

  private defaultHeatInputs(): HeatInputs {
    return {
      gainerRank: null,
      volumeRatio: 1,
      attentionEventCount: 0
    };
  }
}
