import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Copy, Loader2, MessageSquare, Plus, Send } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { showNotices } from "@/hooks/use-notices";
import { client } from "@/lib/client";
import { href } from "@/lib/router";
import type { SolverMessage } from "@/lib/solver-contract";
import { detectedGitHubTask, safePublicSource, solverIsPending, solverSessionStorageKey } from "@/lib/solver-ui";
import { cn } from "@/lib/utils";

const EXAMPLES = [
  { title: "Check the numbers", prompt: "Compare the cost of 100 payments of €0.50 with one €50 prepaid top-up. Use an example fee of 1.5% + €0.25 per card payment. Show your calculations and assumptions." },
  { title: "Review a public task", prompt: "Review this public GitHub issue or pull request: [paste URL]. Explain the problem, propose a fix and list what still needs testing. Do not post anything externally." },
  { title: "Make a useful plan", prompt: "Help me turn a rough product idea into a concrete one-week build plan. Ask me for the constraints that matter before making assumptions." },
];

function readSavedId(key: string | null): string | undefined {
  if (!key) return;
  try {
    const id = localStorage.getItem(key);
    return id && /^[A-Za-z0-9_-]{8,160}$/.test(id) ? id : undefined;
  } catch { return; }
}

function saveId(key: string | null, id?: string) {
  if (!key) return;
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch { /* Server persistence still works when browser storage is unavailable. */ }
}

export function SolverChat({ signedIn, userId, onSignIn, onAnswered }: {
  signedIn: boolean;
  userId: string | null | undefined;
  onSignIn: () => void;
  onAnswered?: () => void;
}) {
  const qc = useQueryClient();
  const storageKey = solverSessionStorageKey(userId);
  const [sessionId, setSessionId] = useState(() => readSavedId(storageKey));
  const [draft, setDraft] = useState("");
  const [issue, setIssue] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const queryKey = ["solver-session", userId ?? "current", sessionId];
  const sessionQ = useQuery({
    queryKey,
    queryFn: () => client.getSolverSession({ sessionId }),
    enabled: signedIn && Boolean(sessionId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (q) => q.state.data?.ok && solverIsPending(q.state.data.data.status) ? 2_000 : false,
  });
  const session = signedIn && sessionQ.data?.ok ? sessionQ.data.data : null;
  const pending = solverIsPending(session?.status);
  const solve = useMutation({
    mutationFn: (message: string) => client.solveShelterProblem({ sessionId, message }),
    onSuccess: (result) => {
      showNotices(result.notices);
      if (!result.ok) {
        setIssue(result.notices.map((n) => n.message).join(" ") || "The task was not queued. Your draft is still here.");
        return;
      }
      const value = result.data;
      // Only an opaque id is stored locally; all messages and traces stay server-side.
      saveId(storageKey, value.sessionId);
      qc.setQueryData(["solver-session", userId ?? "current", value.sessionId], result);
      setSessionId(value.sessionId);
      setDraft("");
      setIssue(null);
      void qc.invalidateQueries({ queryKey: ["solver-session", userId ?? "current", value.sessionId] });
      onAnswered?.();
    },
    onError: () => setIssue("The shelter could not confirm this request. Your draft is still here. Refresh the conversation before retrying, so you don't queue it twice."),
  });
  const busy = solve.isPending || pending;
  const detected = detectedGitHubTask(draft);
  const messages = session?.messages ?? [];

  function newConversation() {
    if (busy) return;
    qc.removeQueries({ queryKey: ["solver-session", userId ?? "current"] });
    saveId(storageKey);
    setSessionId(undefined);
    setIssue(null);
    input.current?.focus();
  }

  return (
    <section id="solve" className="min-w-0 border border-primary/65 bg-card/60" aria-labelledby="solve-heading" data-testid="solver-chat">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-primary/40 px-4 py-2">
        <h2 id="solve-heading" className="inline-flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider"><span className="h-2 w-2 bg-primary" aria-hidden="true" />01 / Solve</h2>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Private workspace</span>
          {sessionId && <button type="button" disabled={busy} onClick={newConversation} className="inline-flex min-h-11 items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"><Plus className="h-3.5 w-3.5" aria-hidden="true" />New chat</button>}
        </div>
      </div>
      <div className="p-4 sm:p-6">
        {!messages.length && !sessionQ.isFetching && (
          <div className="py-5 sm:py-8">
            <MessageSquare className="mb-4 h-7 w-7 text-primary" strokeWidth={1.5} aria-hidden="true" />
            <h3 className="display text-2xl font-semibold uppercase tracking-wide sm:text-3xl">Drop a problem.</h3>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground">Research, calculations, a public GitHub task, or a practical plan. Get an answer with the evidence available — and a clear view of what still needs checking.</p>
          </div>
        )}
        {sessionQ.isFetching && !messages.length && <p role="status" className="flex items-center gap-2 py-5 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />Loading your saved conversation…</p>}
        <ol className="space-y-5" aria-label="Conversation">
          {messages.map((message) => <ChatMessage key={message.id} message={message} />)}
        </ol>
        {session?.sourceImport && (
          <p className="mt-4 border-l-2 border-primary/50 pl-3 text-xs leading-relaxed text-muted-foreground"><strong className="text-foreground">{session.sourceImport.imported ? "Public GitHub task imported. " : "GitHub source detected. "}</strong>{session.sourceImport.detail}</p>
        )}
        {(busy || session?.status === "failed") && (
          <p className="mt-4 flex items-start gap-2 border border-border px-3 py-3 text-sm" role="status">
            {busy && <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />}
            <span>{solve.isPending ? "Sending your task…" : session?.status === "queued" ? "Task queued. This conversation will update when work starts." : session?.status === "running" ? "Working on your task. Only completed tool evidence will appear below the answer." : session?.failure || "This task could not be completed. The conversation is saved; you can revise the request."}</span>
          </p>
        )}
        {(issue || sessionQ.isError || (sessionQ.data && !sessionQ.data.ok)) && (
          <div role="alert" className="mt-4 border border-amber-600/50 bg-amber-500/5 p-3 text-sm">
            <p>{issue || (sessionQ.data && !sessionQ.data.ok ? sessionQ.data.notices.map((n) => n.message).join(" ") : "The saved conversation could not be refreshed. Nothing has been discarded.")}</p>
            {sessionId && <Button type="button" variant="outline" className="mt-2 min-h-11 rounded-none" onClick={() => void sessionQ.refetch()}>Refresh conversation</Button>}
            {!busy && <Button type="button" variant="ghost" className="mt-2 min-h-11 rounded-none" onClick={newConversation}>Start a new conversation</Button>}
          </div>
        )}
        <form className="mt-5" onSubmit={(event) => {
          event.preventDefault();
          if (!signedIn) { onSignIn(); return; }
          if (!busy && draft.trim() && draft.trim().length <= 2_000) solve.mutate(draft.trim());
        }}>
          <label htmlFor="shelter-problem" className="sr-only">Your problem or follow-up</label>
          <Textarea id="shelter-problem" ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={2_000} placeholder={messages.length ? "Ask a follow-up…" : "What do you want to solve?"} className="min-h-28 resize-y rounded-none border-primary/50 bg-background text-base md:text-base" disabled={busy} aria-describedby="solver-scope" />
          {detected && <p className="mt-2 break-all font-mono text-[11px] text-primary">GitHub task detected · read-only review, no automatic posting</p>}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p id="solver-scope" className="max-w-md text-[11px] leading-relaxed text-muted-foreground">{signedIn ? "Saved to your account. Don't paste passwords or API keys. Nothing is published or purchased here." : "Sign in to solve and save your conversation. Exploring residents and examples is free."}</p>
            <Button type="submit" disabled={busy || (signedIn && !draft.trim())} className="min-h-11 rounded-none px-5 font-mono text-xs uppercase tracking-wide">{busy ? "Working…" : signedIn ? "Solve" : "Sign in to solve"}<Send className="ml-2 h-3.5 w-3.5" aria-hidden="true" /></Button>
          </div>
        </form>
        {!messages.length && (
          <div className="mt-5 flex flex-wrap gap-2" aria-label="Starter problems">
            {EXAMPLES.map((example) => <button key={example.title} type="button" className="min-h-11 border border-primary/25 px-3 py-2 text-left font-mono text-[11px] hover:border-primary hover:bg-primary/5 disabled:opacity-50" disabled={busy} onClick={() => { setDraft(example.prompt); input.current?.focus(); }}>{example.title}<ArrowUpRight className="ml-2 inline h-3 w-3 text-primary" aria-hidden="true" /></button>)}
          </div>
        )}
        {messages.some((message) => message.role === "assistant") && <p className="mt-5 border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">Need repeat calls or a specialist? <a className="text-primary underline" href={href("/me")}>Open your Micro-Wallet</a>, <a className="text-primary underline" href={href("/market")}>browse ready-made work</a>, or <a className="text-primary underline" href={href("/bounties#propose-heading")}>fund a bounded bounty</a>. Each paid action has its own price and confirmation.</p>}
      </div>
    </section>
  );
}

function ChatMessage({ message }: { message: SolverMessage }) {
  const [copied, setCopied] = useState(false);
  const [copyFallback, setCopyFallback] = useState(false);
  const assistant = message.role === "assistant";
  return (
    <li className={cn("min-w-0 border-l-2 pl-3 sm:pl-4", assistant ? "border-primary/65" : "border-border")}>
      <div className="mb-2 flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground"><span>{assistant ? "Shelter · AI-generated answer" : "You"}</span>{assistant && <button type="button" className="inline-flex min-h-11 items-center gap-1 px-2 text-xs hover:text-primary" onClick={async () => { try { await navigator.clipboard.writeText(message.content); setCopied(true); } catch { setCopyFallback(true); } }}>{copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}{copied ? "Copied" : "Copy"}</button>}</div>
      {/* Plain text intentionally: model/source HTML and code never execute. */}
      <div className="whitespace-pre-wrap break-words font-mono text-sm leading-7 [overflow-wrap:anywhere]">{message.content}</div>
      {copyFallback && <label className="mt-2 block text-xs text-muted-foreground">Clipboard unavailable — select and copy this answer<Textarea readOnly value={message.content} onFocus={(event) => event.currentTarget.select()} className="mt-2 min-h-24 rounded-none text-base md:text-base" /></label>}
      {assistant && (Boolean(message.trace?.length) || Boolean(message.citations?.length)) && (
        <details className="mt-3 border border-primary/25 p-3">
          <summary className="min-h-6 cursor-pointer font-mono text-xs text-primary">Evidence &amp; sources · {message.trace?.filter((step) => step.ok).length ?? 0} completed tool step(s)</summary>
          {Boolean(message.trace?.length) && <ol className="mt-3 space-y-2 text-xs">{message.trace!.map((step, index) => <li key={`${index}-${step.kind}`} className="flex items-start gap-2"><span className={cn("mt-1 h-1.5 w-1.5 shrink-0", step.ok ? "bg-primary" : "bg-amber-500")} aria-hidden="true" /><span><strong>{step.label}</strong> · {step.ok ? "completed" : "unavailable"}<span className="mt-1 block break-words text-muted-foreground">{step.summary}</span></span></li>)}</ol>}
          {Boolean(message.citations?.length) && <ul className="mt-3 space-y-2 text-xs">{message.citations!.map((source, index) => { const url = safePublicSource(source.url); return url ? <li key={`${index}-${url}`}><a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">{source.title || url} ↗</a></li> : null; })}</ul>}
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">A completed tool call is not proof that every claim is correct. Review the result and any stated limitations before relying on it.</p>
        </details>
      )}
    </li>
  );
}
