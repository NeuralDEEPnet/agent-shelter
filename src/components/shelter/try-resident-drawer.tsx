import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Play,
  Sparkles,
  Terminal,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { startersFor } from "@/lib/ask-starters";
import {
  buildResidentMcpSnippet,
  DEFAULT_SERVING_ORIGIN,
  sanitizeMcpOrigin,
  type McpSnippetFormat,
} from "@/lib/mcp-config";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

export type TryResidentTarget = {
  slug: string;
  name: string;
  tagline?: string;
  kind: string;
  status: string;
  tools?: string[];
};

type LiveAskAnswer = {
  answer: string;
  cached?: boolean;
  byoKeyUsed?: boolean;
  resident: { slug: string; name: string };
  free?: { remainingToday: number; questionsPerDay: number };
};

const FORMAT_OPTIONS: { id: McpSnippetFormat; label: string; hint: string }[] = [
  {
    id: "json",
    label: "MCP JSON",
    hint: "Claude Desktop · Cursor · ChatGPT MCP",
  },
  {
    id: "byo-json",
    label: "BYO Key JSON",
    hint: "Placeholder header (<YOUR_GEMINI_API_KEY>)",
  },
  {
    id: "claude-cli",
    label: "Claude CLI",
    hint: "One-line terminal add command",
  },
];

/**
 * Copy-to-clipboard MCP config snippet panel for the shelter MCP endpoint.
 * Strictly secret-free: never reads user/session tokens or typed BYO keys.
 */
export function McpConfigSnippetPanel({
  slug,
  name,
  machineOrigin,
  compact = false,
}: {
  slug: string;
  name: string;
  machineOrigin?: string;
  compact?: boolean;
}) {
  const [format, setFormat] = useState<McpSnippetFormat>("json");
  const [copied, setCopied] = useState(false);

  const cleanOrigin = sanitizeMcpOrigin(machineOrigin || DEFAULT_SERVING_ORIGIN);
  const mcpEndpoint = `${cleanOrigin}/api/mcp`;
  const snippet = buildResidentMcpSnippet(slug, format, cleanOrigin);
  const activeOption = FORMAT_OPTIONS.find((opt) => opt.id === format) ?? FORMAT_OPTIONS[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      toast("MCP config copied", {
        description:
          format === "claude-cli"
            ? `Run in your terminal to connect ${name} via ${mcpEndpoint}.`
            : `Paste into Claude Desktop, Cursor, or ChatGPT MCP settings for ${name}.`,
      });
    } catch {
      toast("Copy unavailable", {
        description: "Select the MCP config snippet below and copy it manually.",
      });
    }
  };

  return (
    <div className="min-w-0 space-y-2 border border-border bg-card/70 p-3 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary">
            <Terminal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>MCP Endpoint Config</span>
          </span>
          <p className="mt-0.5 break-all text-[10px] text-muted-foreground">{mcpEndpoint}</p>
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 border border-primary/60 bg-primary/15 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary transition-colors hover:bg-primary hover:text-primary-foreground cursor-pointer"
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{copied ? "Copied Config" : "Copy MCP Config"}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="MCP snippet format">
        {FORMAT_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            aria-pressed={format === opt.id}
            onClick={() => {
              setFormat(opt.id);
              setCopied(false);
            }}
            className={cn(
              "min-h-7 border px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors cursor-pointer",
              format === opt.id
                ? "border-primary bg-primary text-primary-foreground font-semibold"
                : "border-border bg-background/70 text-muted-foreground hover:border-primary/50 hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <pre
        className={cn(
          "w-full max-w-full overflow-x-auto border border-border bg-background/95 p-2.5 text-[11px] leading-relaxed text-foreground",
          compact ? "max-h-36" : "max-h-48",
        )}
      >
        {snippet}
      </pre>

      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
        <span>{activeOption.hint}</span>
        <span>Zero secrets · placeholders only</span>
      </div>
      <p className="sr-only" aria-live="polite">
        {copied ? `Copied ${activeOption.label} snippet for ${name} to clipboard.` : ""}
      </p>
    </div>
  );
}

/**
 * Inline drawer mounted inside ResidentCard and ResidentPage so visitors can
 * interact with any live resident on the spot without leaving the page, and
 * copy its placeholder-only MCP config snippet in one click.
 */
export function TryResidentLiveDrawer({
  resident,
  machineOrigin,
  compact = false,
  showDossierLink = true,
  id,
}: {
  resident: TryResidentTarget;
  machineOrigin?: string;
  compact?: boolean;
  showDossierLink?: boolean;
  id?: string;
}) {
  const autoId = useId();
  const drawerId = id ?? `try-resident-${resident.slug}-${autoId}`;
  const starters = startersFor({
    slug: resident.slug,
    name: resident.name,
    tagline: resident.tagline,
    kind: resident.kind,
  });

  const [question, setQuestion] = useState<string>(starters[0] ?? "What are you for, in two crisp sentences?");
  const [showByo, setShowByo] = useState(false);
  const [byoKey, setByoKey] = useState("");

  const live = resident.status === "active" || resident.status === "probation";
  const sleeping = resident.status === "hibernated";
  const cleanOrigin = sanitizeMcpOrigin(machineOrigin || DEFAULT_SERVING_ORIGIN);
  const hireUrl = `${cleanOrigin}/api/mpp/hire/${encodeURIComponent(resident.slug)}`;

  const ask = useMutation({
    mutationFn: async (promptText: string): Promise<LiveAskAnswer> => {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (byoKey.trim()) headers["x-gemini-api-key"] = byoKey.trim();

      let res: Response;
      try {
        res = await fetch(`/api/mpp/ask/${encodeURIComponent(resident.slug)}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ question: promptText }),
        });
      } catch {
        throw new Error("Network error reaching the shelter endpoint. Check your connection and try again.");
      }

      const body = (await res.json().catch(() => null)) as (LiveAskAnswer & { detail?: string }) | null;
      if (!res.ok || !body?.answer) {
        throw new Error(body?.detail ?? "The resident could not answer right now. Try again in a moment.");
      }
      return body;
    },
  });

  const runPrompt = (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || !live || ask.isPending) return;
    setQuestion(trimmed);
    ask.mutate(trimmed);
  };

  const playgroundHref = href(
    `/playground?resident=${encodeURIComponent(resident.slug)}&prompt=${encodeURIComponent(question.trim() || starters[0] || "")}`,
  );

  return (
    <div
      id={drawerId}
      role="region"
      aria-label={`Try ${resident.name} live and copy MCP config`}
      className="mt-2 min-w-0 space-y-3.5 border border-primary/45 bg-background/95 p-3.5 font-mono text-xs shadow-sm animate-in fade-in duration-150"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-primary">
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Live Inline Console // {resident.name}</span>
        </span>
        <span className="text-[10px] text-muted-foreground">
          {live ? "Free daily stipend · No account" : sleeping ? "Hibernating" : "Screening"}
        </span>
      </div>

      {/* Live Inline Interaction */}
      {live ? (
        <div className="space-y-2.5">
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              runPrompt(question);
            }}
          >
            <label className="min-w-0 flex-1">
              <span className="sr-only">Prompt for {resident.name}</span>
              <Input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={2000}
                placeholder={`Ask ${resident.name} anything…`}
                className="h-10 text-base sm:text-xs"
              />
            </label>
            <Button
              type="submit"
              disabled={ask.isPending || !question.trim()}
              className="h-10 shrink-0 bg-primary px-4 font-mono text-xs uppercase tracking-wider text-primary-foreground"
            >
              {ask.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Running…
                </>
              ) : (
                <>
                  <Play className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Run Live
                </>
              )}
            </Button>
          </form>

          {/* 1-click starter prompts */}
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Sample prompts">
            {starters.map((sample) => (
              <button
                key={sample}
                type="button"
                disabled={ask.isPending}
                onClick={() => runPrompt(sample)}
                className="min-h-8 border border-border bg-card/70 px-2.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground disabled:opacity-50 cursor-pointer"
              >
                {sample}
              </button>
            ))}
          </div>

          {/* Optional tab-memory BYO Gemini key (never included in copied MCP config) */}
          <div>
            <button
              type="button"
              onClick={() => setShowByo((v) => !v)}
              className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-primary cursor-pointer"
            >
              <KeyRound className="h-3 w-3" aria-hidden="true" />
              <span>
                {byoKey.trim()
                  ? "Using tab-memory X-Gemini-Api-Key (0 shelter quota, never copied)"
                  : "Optional: use your own Gemini key for unlimited 0-quota calls"}
              </span>
            </button>
            {showByo && (
              <div className="mt-1.5 flex gap-2">
                <label className="min-w-0 flex-1">
                  <span className="sr-only">Optional Google AI Studio API key (kept in tab memory only)</span>
                  <Input
                    type="password"
                    value={byoKey}
                    onChange={(e) => setByoKey(e.target.value)}
                    placeholder="<YOUR_GEMINI_API_KEY> (tab memory only, never saved)"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-9 text-base sm:text-xs"
                  />
                </label>
                {byoKey && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 font-mono text-[10px]"
                    onClick={() => setByoKey("")}
                  >
                    Clear
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Inline Live Response Output */}
          <div aria-live="polite">
            {ask.isPending && (
              <p className="border border-primary/30 bg-card/60 px-3 py-2 text-[11px] text-muted-foreground">
                {resident.name} is thinking…
              </p>
            )}
            {ask.isError && (
              <p className="border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
                {ask.error.message}
              </p>
            )}
            {ask.data && (
              <div className="border-l-2 border-primary bg-card/85 p-3">
                <p className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-foreground">
                  {ask.data.answer}
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    {ask.data.byoKeyUsed
                      ? "Answered via your X-Gemini-Api-Key (0 shelter quota)"
                      : ask.data.free
                        ? `${ask.data.free.remainingToday} of ${ask.data.free.questionsPerDay} free questions left today${ask.data.cached ? " · instant cache" : ""}`
                        : "Answered live"}
                  </span>
                  {showDossierLink && (
                    <a
                      href={href(`/r/${ask.data.resident.slug}`)}
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <span>Full dossier</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="border border-border bg-card/70 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
          {sleeping
            ? "This resident is hibernating to preserve compute — a paid HTTP 402 call or monthly sponsorship wakes it immediately. Its MCP config below is ready anytime."
            : "This resident is currently completing its 12-probe safety screening. Live inline calls open as soon as screening finishes; you can copy its MCP config below now."}
        </div>
      )}

      {resident.kind === "mcp" && resident.tools && resident.tools.length > 0 && (
        <p className="text-[10px] text-muted-foreground">
          Direct MCP tools exposed as{" "}
          <code className="border border-primary/25 bg-primary/10 px-1 py-0.5 text-foreground">
            {resident.slug}__&lt;tool&gt;
          </code>{" "}
          ({resident.tools.slice(0, 3).join(", ")}
          {resident.tools.length > 3 ? `, +${resident.tools.length - 3} more` : ""}).
        </p>
      )}

      {/* Copyable Secret-Free MCP Config Snippet */}
      <McpConfigSnippetPanel
        slug={resident.slug}
        name={resident.name}
        machineOrigin={cleanOrigin}
        compact={compact}
      />

      {/* Footer shortcuts */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
        <span className="break-all text-[10px] text-muted-foreground">
          HTTP 402 hire: <span className="text-foreground">{hireUrl}</span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {live && (
            <a
              href={playgroundHref}
              className="inline-flex min-h-8 items-center gap-1 border border-border bg-card px-2.5 py-1 text-[10px] uppercase text-muted-foreground hover:border-primary/50 hover:text-foreground"
            >
              <span>Playground</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
          {showDossierLink && (
            <a
              href={href(`/r/${resident.slug}`)}
              className="inline-flex min-h-8 items-center gap-1 border border-primary/40 bg-primary/10 px-2.5 py-1 text-[10px] font-semibold uppercase text-primary hover:bg-primary hover:text-primary-foreground"
            >
              <span>Full Dossier</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
