import {
  reEvaluateHuntOffers,
  type DecisionClient,
  type GenerativeClient,
  type ReEvaluateHuntResult,
} from '@product-hunt/core';
import type { Database } from '@product-hunt/db';

export interface ReEvaluateHuntJobPayload {
  huntId: string;
  reRunDecision1?: boolean;
}

export interface ReEvaluateHuntJobDeps {
  db: Database;
  decisionClient?: DecisionClient;
  generativeClient?: GenerativeClient | null;
}

export async function handleReEvaluateHuntJob(
  payload: ReEvaluateHuntJobPayload,
  deps: ReEvaluateHuntJobDeps,
): Promise<ReEvaluateHuntResult> {
  return reEvaluateHuntOffers({
    db: deps.db,
    huntId: payload.huntId,
    decisionClient: deps.decisionClient,
    generativeClient: deps.generativeClient,
    reRunDecision1: payload.reRunDecision1,
  });
}
