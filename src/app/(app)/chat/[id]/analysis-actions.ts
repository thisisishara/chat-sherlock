"use server";

import { requireApprovedUser } from "@/server/auth/session";
import { estimate, getAnalysisStatus, startAnalysis, type AnalysisStatus, type Estimate } from "@/server/data/analysis";
import type { Depth } from "@/server/analysis/pipeline";

const UUID = /^[0-9a-f-]{36}$/;

export type AnalysisView = { status: AnalysisStatus; estimate: Estimate };

export async function getAnalysisView(conversationId: string): Promise<AnalysisView> {
  const user = await requireApprovedUser();
  if (!UUID.test(conversationId)) throw new Error("Bad request");
  const [status, est] = await Promise.all([getAnalysisStatus(user.id, conversationId), estimate(user.id, conversationId)]);
  return { status, estimate: est };
}

/** Called only after the user confirmed that this chat's text will be sent to the provider. */
export async function runAnalysisAction(conversationId: string, depth: Depth): Promise<{ error?: string }> {
  const user = await requireApprovedUser();
  if (!UUID.test(conversationId) || (depth !== "index" && depth !== "full")) return { error: "Bad request" };
  try {
    await startAnalysis(user, conversationId, depth);
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not start the analysis" };
  }
}
