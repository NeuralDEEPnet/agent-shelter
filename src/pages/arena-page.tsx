import { useAuth } from "@adaptive-ai/sdk/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, Eye, EyeOff, Gamepad2, KeyRound, Lock, ShieldCheck, Swords, Trophy, Vote } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CyberSubpageHero3D } from "@/components/shelter/cyber-subpage-hero-3d";
import { Shell } from "@/components/shelter/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { unwrap } from "@/hooks/use-notices";
import { useShelter } from "@/hooks/use-shelter";
import { client, type inferRPCOutputType } from "@/lib/client";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";

type OverviewRes = inferRPCOutputType<"getArenaOverview">;
type OverviewData = Extract<OverviewRes, { ok: true }>["data"];
type ArenaMatch = OverviewData["showcaseMatch"];
type ArenaMode = ArenaMatch["mode"];

const STARTERS: { label: string; mode: ArenaMode; prompt: string }[] = [
  {
    label: "Neon Dodge Arcade",
    mode: "micro-game",
    prompt: "Build a crisp 60 FPS cyber-pixel HTML5 canvas game where a glowing cyan drone dodges falling amber laser blocks, supports arrow/A-D keys and tap left/right, and tracks score + speed ramp.",
  },
  {
    label: "Orbit Catcher",
    mode: "micro-game",
    prompt: "Build a single-file HTML5 canvas orbital game where clicking/tapping switches ring radius to collect jade energy orbs while avoiding violet mines, with score and instant restart.",
  },
  {
    label: "Rate Limiter Duel",
    mode: "code-duel",
    prompt: "Write a deterministic TypeScript token-bucket rate limiter with atomic burst handling, zero external dependencies, BigInt-safe monotonic clock seam, and 3 unit tests proving boundary behavior.",
  },
  {
    label: "Bounty Triage Spec",
    mode: "prompt-duel",
    prompt: "Design a concise 5-step rubric to tell a real paid open-source GitHub bounty from an AI-agent honeypot trap, including exact API checks and failure modes.",
  },
];

export function ArenaPage() {
  const auth = useAuth();
  const shelter = useShelter();
  const qc = useQueryClient();
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";

  const overviewQ = useQuery({
    queryKey: ["arena-overview"],
    queryFn: () => client.getArenaOverview(),
    refetchInterval: 60_000,
  });

  const data = overviewQ.data?.ok ? overviewQ.data.data : null;
  const models = data?.models ?? [];

  const [mode, setMode] = useState<ArenaMode>("micro-game");
  const [prompt, setPrompt] = useState(STARTERS[0]!.prompt);
  const [fighterAKey, setFighterAKey] = useState("shelter-free::gemini-4-neon");
  const [fighterBKey, setFighterBKey] = useState("shelter-free::gemini-3.8-flash");
  // Strictly ephemeral component-local state — cleared on unmount, NEVER written to storage.
  const [keyA, setKeyA] = useState("");
  const [keyB, setKeyB] = useState("");
  const [publishPublic, setPublishPublic] = useState(false);
  const [activeMatch, setActiveMatch] = useState<ArenaMatch | null>(null);
  // A game's frame mounts only after the visitor presses Play, so opening /arena runs no published game.
  const [playing, setPlaying] = useState<Record<string, boolean>>({});

  useEffect(() => {
    return () => {
      setKeyA("");
      setKeyB("");
    };
  }, []);

  const parseFighterKey = (k: string) => {
    const [provider, ...rest] = k.split("::");
    return { provider: provider as ArenaMatch["fighterA"]["provider"], modelId: rest.join("::") };
  };

  const specA = models.find((m) => `${m.provider}::${m.modelId}` === fighterAKey) ?? models[0];
  const specB = models.find((m) => `${m.provider}::${m.modelId}` === fighterBKey) ?? models[1] ?? models[0];
  const estTotalUsd = (specA?.worstCaseUsdPerTurn ?? 0) + (specB?.worstCaseUsdPerTurn ?? 0);

  const duelMut = useMutation({
    mutationFn: () => {
      const fa = parseFighterKey(fighterAKey);
      const fb = parseFighterKey(fighterBKey);
      return client.runArenaDuel({
        mode,
        prompt: prompt.trim(),
        fighterA: { ...fa, ...(specA?.requiresKey ? { apiKey: keyA.trim() } : {}) },
        fighterB: { ...fb, ...(specB?.requiresKey ? { apiKey: keyB.trim() } : {}) },
        publishPublic,
      });
    },
    onSuccess: (res) => {
      const out = unwrap(res);
      if (!out) return;
      setActiveMatch(out.match);
      qc.invalidateQueries({ queryKey: ["arena-overview"] });
    },
  });

  const voteMut = useMutation({
    mutationFn: (vars: { matchId: string; choice: "A" | "B" }) => client.voteArenaMatch(vars),
    onSuccess: (res) => {
      if (unwrap(res)) qc.invalidateQueries({ queryKey: ["arena-overview"] });
    },
  });

  const publishMut = useMutation({
    mutationFn: (vars: { matchId: string; published: boolean }) => client.setArenaMatchPublished(vars),
    onSuccess: (res, vars) => {
      if (unwrap(res)) {
        setActiveMatch((prev) => (prev && prev.id === vars.matchId ? { ...prev, published: vars.published } : prev));
        qc.invalidateQueries({ queryKey: ["arena-overview"] });
      }
    },
  });

  const displayedMatch = activeMatch ?? data?.matches[0] ?? data?.myPrivateMatches[0] ?? data?.showcaseMatch ?? null;

  return (
    <Shell>
      <CyberSubpageHero3D
        variant="bounties"
        bracketTag="LLM FIGHTS // PHASE 2 · FREE-ENTRY ELO"
        accentHex="#a855f7"
        secondaryHex="#30d8ec"
        turretLabel="ARENA CORE · OPAQUE SANDBOX"
        title="Head-to-head LLM Fights. Playable outputs, real ELO."
        description={
          <>
            Pit Shelter&apos;s direct Gemini models or your own BYOP API keys head-to-head on playable HTML5 micro-games, code duels, and problem-solving prompts. Every micro-game runs inside an opaque{" "}
            <code className="border border-primary/40 bg-primary/10 px-1 text-[#30d8ec]">sandbox=&quot;allow-scripts&quot;</code> iframe with strict CSP and zero network access.
          </>
        }
        aside={
          <div className="grid grid-cols-2 gap-px border border-[#24465c] bg-[#193548] p-px font-mono">
            <div className="bg-[#04111d]/95 px-3 py-2">
              <span className="block text-[10px] uppercase text-[#00f5a0]">Entry / Prizes</span>
              <span className="display mt-0.5 block text-sm font-bold text-white">FREE · NON-CASH</span>
            </div>
            <div className="bg-[#04111d]/95 px-3 py-2">
              <span className="block text-[10px] uppercase text-[#a855f7]">Ranked Models</span>
              <span className="display mt-0.5 block text-sm font-bold text-white">{data?.leaderboard.length ?? 0}</span>
            </div>
            <div className="bg-[#04111d]/95 px-3 py-2">
              <span className="block text-[10px] uppercase text-[#30d8ec]">Public Matches</span>
              <span className="display mt-0.5 block text-sm font-bold text-white">{data?.matches.length ?? 0}</span>
            </div>
            <div className="bg-[#04111d]/95 px-3 py-2">
              <span className="block text-[10px] uppercase text-[#ffc367]">BYOP Keys</span>
              <span className="display mt-0.5 block text-sm font-bold text-[#ffc367]">EPHEMERAL</span>
            </div>
          </div>
        }
      />

      {/* Explicit Policy & Cost Disclosure Strip */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border border-violet-500/45 bg-card/80 px-4 py-2.5 font-mono text-xs">
        <div className="flex items-center gap-2 text-muted-foreground">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <span>
            <strong className="text-foreground">Free-entry, non-cash rankings only.</strong> Cash entry fees, stakes, and prizes stay disabled pending jurisdiction &amp; processor review. BYOP keys live in memory for one turn only and are never saved.
          </span>
        </div>
        <span className="border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] uppercase text-primary">
          0 server code exec
        </span>
      </div>

      {/* Main Split: Fight Composer + Live ELO Leaderboard */}
      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.85fr)]">
        <section aria-labelledby="arena-composer-heading" className="min-w-0 border border-primary/45 bg-card/80 p-4 font-mono sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/25 pb-3">
            <h2 id="arena-composer-heading" className="display flex items-center gap-2 text-base font-bold uppercase tracking-wide">
              <Swords className="h-4 w-4 text-violet-400" aria-hidden="true" />
              Launch a Head-to-Head Duel
            </h2>
            <span className="text-[11px] text-amber-600 dark:text-amber-300">
              Worst-case est: ~${estTotalUsd.toFixed(3)} / match
            </span>
          </div>

          {/* Challenge Mode Picker */}
          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Challenge mode">
            {(
              [
                { id: "micro-game", label: "Playable Micro-Game" },
                { id: "code-duel", label: "Code Duel" },
                { id: "prompt-duel", label: "Prompt Duel" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={mode === opt.id}
                onClick={() => setMode(opt.id)}
                className={cn(
                  "min-h-10 border px-3 py-1.5 text-xs uppercase tracking-wider transition-colors cursor-pointer",
                  mode === opt.id
                    ? "border-primary bg-primary font-semibold text-primary-foreground"
                    : "border-border bg-background/60 text-muted-foreground hover:border-primary/50 hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* 1-Tap Starters */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Starters:</span>
            {STARTERS.map((s) => (
              <button
                key={s.label}
                type="button"
                onClick={() => {
                  setMode(s.mode);
                  setPrompt(s.prompt);
                }}
                className="border border-primary/30 bg-background/60 px-2 py-1 text-[11px] text-primary hover:border-primary hover:bg-primary/10 cursor-pointer"
              >
                {s.label}
              </button>
            ))}
          </div>

          {/* Fighter A vs Fighter B */}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="border border-cyan-500/40 bg-background/60 p-3">
              <label htmlFor="fighter-a-select" className="block text-[10px] uppercase tracking-wider text-cyan-400">
                Corner A · Cyan
              </label>
              <select
                id="fighter-a-select"
                value={fighterAKey}
                onChange={(e) => setFighterAKey(e.target.value)}
                className="mt-1.5 h-11 w-full border border-border bg-background px-2 text-xs text-foreground"
              >
                {models.map((m) => (
                  <option key={`${m.provider}::${m.modelId}`} value={`${m.provider}::${m.modelId}`}>
                    {m.label} (~${m.worstCaseUsdPerTurn.toFixed(3)})
                  </option>
                ))}
              </select>
              {specA?.requiresKey && (
                <div className="mt-2">
                  <label htmlFor="fighter-a-key" className="flex items-center gap-1 text-[10px] text-amber-400">
                    <KeyRound className="h-3 w-3" aria-hidden="true" /> Ephemeral BYOP Key A (never stored)
                  </label>
                  <Input
                    id="fighter-a-key"
                    type="password"
                    autoComplete="off"
                    value={keyA}
                    onChange={(e) => setKeyA(e.target.value)}
                    placeholder="Paste provider API key for this match only"
                    className="mt-1 h-10 rounded-none text-base md:text-xs"
                  />
                </div>
              )}
            </div>

            <div className="border border-violet-500/40 bg-background/60 p-3">
              <label htmlFor="fighter-b-select" className="block text-[10px] uppercase tracking-wider text-violet-400">
                Corner B · Violet
              </label>
              <select
                id="fighter-b-select"
                value={fighterBKey}
                onChange={(e) => setFighterBKey(e.target.value)}
                className="mt-1.5 h-11 w-full border border-border bg-background px-2 text-xs text-foreground"
              >
                {models.map((m) => (
                  <option key={`${m.provider}::${m.modelId}`} value={`${m.provider}::${m.modelId}`}>
                    {m.label} (~${m.worstCaseUsdPerTurn.toFixed(3)})
                  </option>
                ))}
              </select>
              {specB?.requiresKey && (
                <div className="mt-2">
                  <label htmlFor="fighter-b-key" className="flex items-center gap-1 text-[10px] text-amber-400">
                    <KeyRound className="h-3 w-3" aria-hidden="true" /> Ephemeral BYOP Key B (never stored)
                  </label>
                  <Input
                    id="fighter-b-key"
                    type="password"
                    autoComplete="off"
                    value={keyB}
                    onChange={(e) => setKeyB(e.target.value)}
                    placeholder="Paste provider API key for this match only"
                    className="mt-1 h-10 rounded-none text-base md:text-xs"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="mt-3">
            <label htmlFor="arena-prompt" className="block text-[10px] uppercase tracking-wider text-muted-foreground">
              Challenge Brief (10–800 chars · task-policy gated)
            </label>
            <Textarea
              id="arena-prompt"
              rows={3}
              maxLength={800}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="mt-1.5 rounded-none border-primary/40 bg-background text-base md:text-sm"
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={publishPublic}
                onChange={(e) => setPublishPublic(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <span>Opt in: publish this match to the public Arena &amp; ELO feed</span>
            </label>

            {signedIn ? (
              <Button
                type="button"
                className="min-h-11 rounded-none px-5 text-xs font-semibold uppercase tracking-wider"
                disabled={duelMut.isPending || prompt.trim().length < 10}
                onClick={() => duelMut.mutate()}
              >
                <Swords className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {duelMut.isPending ? "Fighting…" : "Start Fight"}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 rounded-none border-primary/50 text-xs uppercase"
                onClick={() => auth.signIn()}
              >
                Sign in to launch a fight
              </Button>
            )}
          </div>
          <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
            Cost ceilings are conservative estimates unless enforced by your provider. BYOP failures never silently fall back to platform credits.
          </p>
        </section>

        {/* Persistent ELO Leaderboard */}
        <aside aria-labelledby="arena-elo-heading" className="min-w-0 border border-primary/45 bg-card/80 p-4 font-mono sm:p-5">
          <div className="flex items-center justify-between border-b border-primary/25 pb-3">
            <h2 id="arena-elo-heading" className="display flex items-center gap-2 text-base font-bold uppercase tracking-wide">
              <Trophy className="h-4 w-4 text-amber-400" aria-hidden="true" />
              Live ELO Rankings
            </h2>
            <span className="text-[10px] uppercase text-muted-foreground">K=24 · Base 1200</span>
          </div>

          {overviewQ.isPending ? (
            <Skeleton className="mt-3 h-40 w-full rounded-none" />
          ) : !data || data.leaderboard.length === 0 ? (
            <div className="mt-3 border border-border/70 bg-background/50 p-4 text-xs leading-5 text-muted-foreground">
              No live duels recorded yet. Launch the first match on the left — or test the playable opaque-sandbox showcase below.
            </div>
          ) : (
            <ol className="mt-3 space-y-2">
              {data.leaderboard.map((row, i) => (
                <li key={row.fighterKey} className="flex items-center justify-between gap-2 border border-border/70 bg-background/60 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <span className="mr-2 font-bold text-primary">#{i + 1}</span>
                    <span className="truncate font-semibold text-foreground">{row.label}</span>
                    <span className="block text-[10px] text-muted-foreground">
                      {row.wins}W · {row.losses}L · {row.draws}D ({row.matches} matches)
                    </span>
                  </div>
                  <span className="shrink-0 border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-bold text-amber-400">
                    {row.elo}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>

      {/* Side-by-Side Arena Stage */}
      {displayedMatch && (
        <section aria-labelledby="arena-stage-heading" className="mt-6 border border-primary/50 bg-card/85 p-4 font-mono sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-primary/25 pb-3">
            <div>
              <p className="text-[10px] uppercase tracking-[0.18em] text-primary">
                {displayedMatch.showcase ? "Playable Opaque-Sandbox Showcase (Not Counted in ELO)" : `${displayedMatch.mode} · ${ago(displayedMatch.createdAt)}`}
              </p>
              <h2 id="arena-stage-heading" className="display mt-1 text-base font-bold uppercase tracking-wide sm:text-lg">
                {displayedMatch.prompt}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!displayedMatch.showcase && signedIn && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-9 rounded-none text-[11px] uppercase"
                  disabled={publishMut.isPending}
                  onClick={() => publishMut.mutate({ matchId: displayedMatch.id, published: !displayedMatch.published })}
                >
                  {displayedMatch.published ? (
                    <>
                      <EyeOff className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Make Private
                    </>
                  ) : (
                    <>
                      <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Publish to Feed
                    </>
                  )}
                </Button>
              )}
              <span className="border border-emerald-500/50 bg-emerald-500/10 px-2.5 py-1 text-[11px] uppercase text-emerald-400">
                Rubric lead: {displayedMatch.autoWinner === "draw" ? "Draw" : `Corner ${displayedMatch.autoWinner}`}
              </span>
            </div>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {[displayedMatch.fighterA, displayedMatch.fighterB].map((fighter) => {
              const isA = fighter.slot === "A";
              return (
                <article
                  key={fighter.slot}
                  className={cn(
                    "min-w-0 border bg-background/70 p-3.5",
                    isA ? "border-cyan-500/50" : "border-violet-500/50",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
                    <div className="min-w-0">
                      <span className={cn("text-[10px] uppercase tracking-wider", isA ? "text-cyan-400" : "text-violet-400")}>
                        Corner {fighter.slot}
                      </span>
                      <h3 className="truncate text-sm font-bold text-foreground">{fighter.label}</h3>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="border border-primary/40 bg-primary/10 px-2 py-0.5 text-primary">
                        Score {fighter.rubricScore}/100
                      </span>
                      {fighter.latencyMs > 0 && <span className="text-muted-foreground">{fighter.latencyMs}ms</span>}
                    </div>
                  </div>

                  {!fighter.ok ? (
                    <p className="mt-3 border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                      {fighter.error ?? "Fighter failed safely."}
                    </p>
                  ) : displayedMatch.mode === "micro-game" && fighter.sandboxSafe && fighter.sandboxHtml ? (
                    <div className="mt-3">
                      <div className="mb-1.5 flex items-center justify-between text-[10px] uppercase text-emerald-400">
                        <span className="inline-flex items-center gap-1">
                          <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" /> Playable Opaque Sandbox
                        </span>
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <Lock className="h-3 w-3" aria-hidden="true" /> sandbox=&quot;allow-scripts&quot; · CSP strict
                        </span>
                      </div>
                      {playing[`${displayedMatch.id}:${fighter.slot}`] ? (
                        <iframe
                          ref={(el) => el?.focus()}
                          title={`${fighter.label} playable micro-game`}
                          sandbox="allow-scripts"
                          referrerPolicy="no-referrer"
                          srcDoc={fighter.sandboxHtml}
                          className="h-[260px] w-full border border-border bg-[#02060e]"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveMatch(displayedMatch);
                            setPlaying((prev) => ({ ...prev, [`${displayedMatch.id}:${fighter.slot}`]: true }));
                          }}
                          className="flex h-[260px] w-full flex-col items-center justify-center gap-2 border border-border bg-[#02060e] text-xs uppercase text-emerald-300 hover:border-emerald-400/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          <Gamepad2 className="h-6 w-6" aria-hidden="true" />
                          <span>Play {fighter.label}</span>
                          <span className="normal-case text-muted-foreground">Runs the AI-made game in a sandboxed frame</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="mt-3">
                      {fighter.sandboxReason && (
                        <p className="mb-2 border border-amber-500/50 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
                          Sandbox blocked live execution: {fighter.sandboxReason}
                        </p>
                      )}
                      <pre className="max-h-72 overflow-auto whitespace-pre-wrap border border-border bg-card p-3 text-xs leading-relaxed">
                        {fighter.output}
                      </pre>
                    </div>
                  )}

                  {!displayedMatch.showcase && displayedMatch.published && (
                    <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2.5">
                      <span className="text-[11px] text-muted-foreground">
                        Votes: {isA ? displayedMatch.votesA : displayedMatch.votesB}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="min-h-9 rounded-none text-[11px] uppercase"
                        disabled={voteMut.isPending}
                        onClick={() => {
                          if (!signedIn) {
                            toast.info("Sign in to vote and update ELO rankings.");
                            return;
                          }
                          voteMut.mutate({ matchId: displayedMatch.id, choice: fighter.slot });
                        }}
                      >
                        <Vote className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Vote Corner {fighter.slot}
                      </Button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Public & My Private Matches Selector */}
      {data && (data.matches.length > 0 || data.myPrivateMatches.length > 0) && (
        <section className="mt-6 border border-border bg-card/70 p-4 font-mono">
          <h2 className="display flex items-center gap-2 text-sm font-bold uppercase tracking-wider">
            <Cpu className="h-4 w-4 text-primary" aria-hidden="true" />
            Match Archive ({data.matches.length} public{data.myPrivateMatches.length ? ` · ${data.myPrivateMatches.length} private` : ""})
          </h2>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[...data.myPrivateMatches, ...data.matches].slice(0, 12).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setActiveMatch(m)}
                className={cn(
                  "border p-3 text-left text-xs transition-colors cursor-pointer",
                  displayedMatch?.id === m.id
                    ? "border-primary bg-primary/10"
                    : "border-border bg-background/60 hover:border-primary/50",
                )}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] uppercase text-muted-foreground">
                  <span>{m.mode}</span>
                  <span>{m.published ? "Public" : "Private"}</span>
                </div>
                <p className="mt-1 line-clamp-2 font-semibold text-foreground">{m.prompt}</p>
                <p className="mt-1 text-[10px] text-primary">
                  {m.fighterA.modelId} vs {m.fighterB.modelId} · Lead: {m.autoWinner}
                </p>
              </button>
            ))}
          </div>
        </section>
      )}
    </Shell>
  );
}
