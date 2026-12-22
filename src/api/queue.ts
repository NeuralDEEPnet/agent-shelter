import { getQueue, type Job, type QueueHandlers } from "@adaptive-ai/sdk/server";
import { processTicket } from "@/api/services/overflow";
import { screenResident } from "@/api/services/shelter";
import { failProblemEnqueue, processProblemSolve } from "@/api/services/problem-solver";

// Define all job handlers here
export const jobs = {
  /** Private chat work persists its status; provider errors never become raw queue errors. */
  solveProblem: async (payload: { userId: string; sessionId: string; runId: string; autoIngestUrl?: string }) => {
    try {
      await processProblemSolve(payload);
    } catch {
      await failProblemEnqueue(payload.userId, payload.sessionId, payload.runId).catch(() => undefined);
      console.warn("[solver] queued solve stopped; private inputs were not logged.");
    }
  },
  /** Autonomous tool-backed bounty solve. Never rethrows: trace + bounty rows hold the outcome. */
  solveBounty: async (payload: { bountyId: string; residentId?: string }, job: Job) => {
    try {
      const { solveBountyAutonomously } = await import("@/api/services/bounty-solver");
      const out = await solveBountyAutonomously({ bountyId: payload.bountyId, residentId: payload.residentId });
      console.log(`[bounty-solver] job ${job.id} ${payload.bountyId}: ${out.status}`);
    } catch (error) {
      console.error(`[bounty-solver] job ${job.id} failed for ${payload.bountyId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
  /** Behavioural eval + MCP fingerprint after intake. Never rethrows: the review
   *  rows carry the outcome, and a provider failure is not an app crash. */
  screenResident: async (payload: { residentId: string }, job: Job) => {
    try {
      const out = await screenResident(payload.residentId);
      console.log(`[screen] job ${job.id} resident ${payload.residentId}: ${JSON.stringify(out)}`);
    } catch (error) {
      console.error(`[screen] job ${job.id} failed for ${payload.residentId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
  /** Work one Overflow Desk ticket (claim → one bounded model call → review by a different resident).
   *  Idempotent (the claim is a conditional update) and never rethrows: the ticket row is the truth. */
  overflowRun: async (payload: { ticketId: string }, job: Job) => {
    try {
      const out = await processTicket(payload.ticketId);
      console.log(`[overflow] job ${job.id} ${payload.ticketId}: ${out.ok ? out.status : out.reason}`);
    } catch (error) {
      console.error(`[overflow] job ${job.id} failed for ${payload.ticketId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
} satisfies QueueHandlers;

export const queue = getQueue<typeof jobs>();
