/** Private signed-in chat DTO. Only the opaque session id may be kept client-side. */
export type SolverMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  trace?: { kind: string; label: string; summary: string; ok: boolean; durationMs: number }[];
  citations?: { title: string; url: string }[];
};

export type SolverSessionView = {
  sessionId: string;
  messages: SolverMessage[];
  status: "idle" | "queued" | "running" | "done" | "failed";
  pending: boolean;
  failure?: string;
  sourceImport?: { url: string; imported: boolean; detail: string };
};
