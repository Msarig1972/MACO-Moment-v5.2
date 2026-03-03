/**
 * PulseHunter Soldier State
 */

import { PHDecisionPacket, PHHtfColor } from './PHTypes';

export interface PHSoldierState {
  profileId: string;
  last4hColor: PHHtfColor | null;
  assignedRunnerId?: string | null;
  openTrade?: any | null;
  exitIntent?: {
    state: 'NONE' | 'CREATED' | 'CONFIRMED' | 'IGNORED';
    createdTs: number | null;
    confirmedTs: number | null;
    gatesMet: string[];
    persistCount: number;
  };
  position: 'flat' | 'long' | 'short';
  entryPrice: number | null;
  entryTime: number | null;
  entryTraceId: string | null;
  emergencyStopPrice: number | null;
  trailingStopPrice: number | null;
  lastCheckpointTs: number | null;
  lastEvaluationTime: number | null;
  lastDecisionPacket: PHDecisionPacket | null;
  cooldownUntil: number | null;
  totalEvaluations: number;
  forensicsMode: boolean;
  forensicsModeUntil: number | null;
}

export const DEFAULT_PH_STATE: PHSoldierState = {
  profileId: 'volatile',
  last4hColor: null,
  assignedRunnerId: null,
  openTrade: null,
  exitIntent: {
    state: 'NONE',
    createdTs: null,
    confirmedTs: null,
    gatesMet: [],
    persistCount: 0
  },
  position: 'flat',
  entryPrice: null,
  entryTime: null,
  entryTraceId: null,
  emergencyStopPrice: null,
  trailingStopPrice: null,
  lastCheckpointTs: null,
  lastEvaluationTime: null,
  lastDecisionPacket: null,
  cooldownUntil: null,
  totalEvaluations: 0,
  forensicsMode: false,
  forensicsModeUntil: null
};
