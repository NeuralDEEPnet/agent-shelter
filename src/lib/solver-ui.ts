import type { SolverSessionView } from "./solver-contract";

/** Poll only real work states; never infer progress from elapsed time. */
export function solverIsPending(status: SolverSessionView["status"] | undefined): boolean {
  return status === "queued" || status === "running";
}

export function solverSessionStorageKey(userId: string | null | undefined): string | null {
  return userId ? `shelter:solver-session:v1:${encodeURIComponent(userId)}` : null;
}

export function safePublicSource(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function detectedGitHubTask(text: string): string | null {
  return /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/[1-9][0-9]*(?=$|[\s?#)\],.!])/i.exec(text)?.[0] ?? null;
}
