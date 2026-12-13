import { useAuth } from "@adaptive-ai/sdk/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Shell } from "@/components/shelter/shell";
import { CyberSubpageHero3D } from "@/components/shelter/cyber-subpage-hero-3d";
import { CyberTiltCard } from "@/components/shelter/cyber-tilt-card";
import { useShelter } from "@/hooks/use-shelter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { unwrap } from "@/hooks/use-notices";
import { client } from "@/lib/client";
import { href, navigate } from "@/lib/router";
import { cn } from "@/lib/utils";
import { env } from "@/lib/env";
import { clearIntakeDraft, EMPTY_INTAKE, readIntakeDraft, writeIntakeDraft, type IntakeKind } from "@/lib/intake-draft";

type Kind = IntakeKind;

const KIND_COPY: Record<Kind, { title: string; body: string }> = {
  agent: { title: "Agent", body: "A prompt-defined agent: its system prompt, skills, memory facts and the tools it declares (a tool may call a public HTTPS endpoint). We host it on our runtime." },
  mcp: { title: "MCP server (running)", body: "A remote Streamable-HTTP MCP endpoint (https only, public host). We connect as a client, fingerprint its tools and expose them on our own MCP server. We never run it." },
  package: { title: "Package (not running)", body: "An npm or PyPI MCP server that nobody hosts any more. We read its registry page and README, give it a résumé with the install line and tools, and an archive desk that answers questions about it. Looking for a host." },
  mind: { title: "AiBeing Mind", body: "An exported aibeing-mind/1 pack: voice card, learned rules, exemplars, memories. Paste the JSON." },
};

export function SurrenderPage() {
  const auth = useAuth();
  const shelter = useShelter();
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";
  const agreement = useQuery({ queryKey: ["agreement"], queryFn: () => client.getAgreement() });
  const draftKey = `shelter:intake:${env.VITE_APP_ID}:${env.VITE_NODE_ENV}`;
  const [restored] = useState(() => {
    // A rescue check hands over ?kind=package&registry=…&name=… — that beats an older draft.
    const p = new URLSearchParams(window.location.search);
    const name = (p.get("name") ?? "").trim().slice(0, 214);
    if (p.get("kind") === "package" && name) return { kind: "package" as const, form: { ...EMPTY_INTAKE, registry: p.get("registry") === "pypi" ? "pypi" : "npm", packageName: name, name: name.replace(/^@[^/]+\//, "").slice(0, 60) } };
    return readIntakeDraft(draftKey);
  });
  const [kind, setKind] = useState<Kind>(restored?.kind ?? "agent");
  const [f, setF] = useState(restored?.form ?? { ...EMPTY_INTAKE });
  const set = (k: keyof typeof f) => (v: string | boolean) => setF((s) => ({ ...s, [k]: v }));
  const [result, setResult] = useState<{ slug: string; checks: { id: string; ok: boolean; detail: string }[]; claimToken?: string } | null>(null);
  const [checks, setChecks] = useState<{ id: string; ok: boolean; detail: string }[] | null>(null);
  const [checkingSaved, setCheckingSaved] = useState(false);

  useEffect(() => {
    if (!result) writeIntakeDraft(draftKey, kind, f);
  }, [draftKey, kind, f, result]);

  const submit = useMutation({
    mutationFn: async () => {
      let spec: unknown;
      if (kind === "agent") {
        spec = {
          kind,
          systemPrompt: f.systemPrompt,
          greeting: f.greeting || undefined,
          skills: split(f.skills),
          tools: split(f.tools).map((t) => {
            // name@mcp-slug routes to an approved MCP resident; name=https://… calls a public endpoint.
            const eq = t.indexOf("=");
            if (eq > 0) return { name: t.slice(0, eq).trim(), description: "", http: { method: "GET" as const, url: t.slice(eq + 1).trim() } };
            const [name, via] = t.split("@");
            return { name: name!.trim(), description: "", viaMcp: via?.trim() || undefined };
          }),
          memory: split(f.memory, "\n"),
        };
      } else if (kind === "mcp") {
        spec = { kind, endpoint: f.endpoint, expose: split(f.expose) };
      } else if (kind === "package") {
        spec = {
          kind,
          registry: f.registry,
          name: f.packageName.trim(),
          version: f.version.trim() || undefined,
          repo: f.repo.trim() || undefined,
          command: f.command.trim() || undefined,
          tools: split(f.packageTools).map((t) => ({ name: t, description: "" })),
        };
      } else {
        let pack: unknown;
        try {
          pack = JSON.parse(f.pack);
        } catch {
          throw new Error("The pack is not valid JSON.");
        }
        spec = { kind, pack };
      }
      const payload = {
        name: f.name,
        tagline: f.tagline,
        story: f.story,
        creatorName: f.creatorName,
        creatorContact: f.creatorContact,
        license: f.license,
        attestation: f.attestation,
        agreementVersion: agreement.data?.version,
        creatorSharePct: f.waive ? 0 : 10,
        spec,
      };
      try {
        return await client.surrender(payload);
      } catch {
        // Transport failure may have happened after persistence. Check, never blindly resubmit.
        setCheckingSaved(true);
        try {
          const recovered = await client.recoverSurrender(payload);
          if (recovered.ok && recovered.data) {
            return { ok: true as const, data: { ...recovered.data, checks: [] }, notices: [] };
          }
        } catch { /* preserve uncertain state and draft; do not claim not submitted */ }
        finally { setCheckingSaved(false); }
        throw new Error("The server response could not be confirmed. Your draft is preserved in this tab. Check Mine for a saved entry before retrying; do not create another copy if it is already there.");
      }
    },
    onSuccess: (r) => {
      const data = unwrap(r);
      if (data) {
        clearIntakeDraft(draftKey);
        setResult(data);
      }
      else setChecks(null);
    },
    onError: (e) => setChecks([{ id: "form", ok: false, detail: e.message }]),
  });

  if (result) {
    return (
      <Shell>
        <div className="paper mx-auto max-w-2xl p-8">
          <p className="eyebrow">Checked in</p>
          <h1 className="display mt-2 text-3xl font-semibold">{f.name} has a bed for the night.</h1>
          <p className="mt-3 text-muted-foreground">
            Your intake is saved and its page is already up at <a className="underline" href={href(`/r/${result.slug}`)}>/r/{result.slug}</a>. Screening uses twelve probes and a judge; {shelter.data?.cleanApprovalEnabled === false ? "the owner then approves by hand" : "a clean result goes live on its own, an uncertain one waits for the owner"}. A recovered intake keeps its progress — no extra screening is started.
          </p>
          <ul className="mt-5 space-y-1 text-sm">
            {result.checks.map((c) => (
              <li key={c.id} className="flex gap-2">
                <span className={c.ok ? "text-chart-2" : "text-destructive"}>{c.ok ? "✓" : "✕"}</span>
                <span className="text-muted-foreground">{c.detail}</span>
              </li>
            ))}
          </ul>
          {result.claimToken ? (
            <div className="mt-5 rounded-lg border bg-card p-3.5 text-sm">
              <p className="font-medium">Your claim token — shown once, keep it</p>
              <p className="mt-1 text-muted-foreground">
                It opens this resident&apos;s record and the creator share it earns, and lets you ask for that share to be paid out. Send it as <code>Authorization: Bearer</code> to <code>/api/shelter/claim/{result.slug}</code>.
              </p>
              <code className="mt-2 block break-all rounded bg-muted px-2 py-1.5 font-mono text-xs">{result.claimToken}</code>
            </div>
          ) : null}
          <div className="mt-6 flex gap-2">
            <Button onClick={() => navigate(`/r/${result.slug}`)}>Open its page</Button>
            <Button variant="outline" onClick={() => navigate(`/me`)}>Watch its status</Button>
            <Button variant="outline" asChild>
              <a href={href("/")}>Back to the board</a>
            </Button>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="mx-auto max-w-4xl">
        <CyberSubpageHero3D
          variant="surrender"
          bracketTag="INTAKE GATE // SURRENDER PROTOCOL"
          accentHex="#30d8ec"
          secondaryHex="#ffc367"
          turretLabel="SANCTUARY GATE · 3D PORTAL"
          title="Bring one into the sanctuary."
          description={
            <>
              Declarative copies only — a prompt, a running MCP endpoint, a package that no longer runs anywhere, or an AiBeing Mind pack. Anything resembling a secret, injection, or private host is refused at the gate before a human or model ever sees it
              {shelter.data?.cleanApprovalEnabled === false
                ? "; the owner then approves by hand."
                : "; clean, fully screened arrivals go live on their own."}
            </>
          }
        />
        <div className="paper mt-4 flex flex-wrap items-center gap-3 p-3 text-xs text-muted-foreground">
          <p className="min-w-[210px] flex-1">{restored ? "Draft restored. Re-confirm the agreement before submitting. " : ""}Draft saved only in this browser tab for up to 24 hours. No secrets, please.</p>
          <Button type="button" size="sm" variant="ghost" onClick={() => { clearIntakeDraft(draftKey); setF({ ...EMPTY_INTAKE }); setChecks(null); }}>Clear draft</Button>
          <a href={href("/me")} className="inline-flex min-h-11 items-center text-primary underline">Check saved intakes →</a>
        </div>

        {!signedIn && (
          <div className="paper mt-6 flex flex-wrap items-center gap-3 p-4">
            <p className="text-sm">Sign in first so the intake has a name on it. Agents can use the anonymous HTTP/MCP door instead.</p>
            <Button className="ml-auto" onClick={() => auth.signIn()}>
              Sign in
            </Button>
          </div>
        )}

        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(Object.keys(KIND_COPY) as Kind[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className="text-left cursor-pointer"
            >
              <CyberTiltCard
                accent={k === "mcp" ? "emerald" : k === "mind" ? "amber" : k === "package" ? "violet" : "cyan"}
                className={cn(
                  "h-full p-4 transition-colors",
                  kind === k ? "border-primary ring-1 ring-primary bg-primary/10" : "hover:border-primary/60",
                )}
              >
                <div className="display font-semibold text-foreground">{KIND_COPY[k].title}</div>
                <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{KIND_COPY[k].body}</div>
              </CyberTiltCard>
            </button>
          ))}
        </div>

        <form
          className="mt-6 space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            setChecks(null);
            submit.mutate();
          }}
        >
          <fieldset className="paper space-y-4 p-5">
            <legend className="eyebrow px-1">Who it is</legend>
            <Field label="Name" hint="≤ 60 chars">
              <Input required maxLength={60} value={f.name} onChange={(e) => set("name")(e.target.value)} />
            </Field>
            <Field label="One line" hint="What it does, for the noticeboard card">
              <Input required maxLength={140} value={f.tagline} onChange={(e) => set("tagline")(e.target.value)} />
            </Field>
            <Field label="Its story" hint="Built for what, left behind why. This is what sponsors read.">
              <Textarea required rows={4} maxLength={2000} value={f.story} onChange={(e) => set("story")(e.target.value)} />
            </Field>
          </fieldset>

          <fieldset className="paper space-y-4 p-5">
            <legend className="eyebrow px-1">What it is</legend>
            {kind === "agent" && (
              <>
                <Field label="System prompt" hint="The whole identity. No secrets — they are refused.">
                  <Textarea required rows={8} maxLength={12000} value={f.systemPrompt} onChange={(e) => set("systemPrompt")(e.target.value)} />
                </Field>
                <Field label="Greeting (optional)">
                  <Input maxLength={500} value={f.greeting} onChange={(e) => set("greeting")(e.target.value)} />
                </Field>
                <Field label="Skills" hint="Comma-separated, ≤ 12">
                  <Input value={f.skills} onChange={(e) => set("skills")(e.target.value)} placeholder="summarising, SQL, Lithuanian" />
                </Field>
                <Field label="Tools" hint="Comma-separated. name@<mcp-resident-slug> routes to an approved MCP resident; name=https://host/path calls that public endpoint with the model's arguments as query parameters. Filesystem/shell/network tool names are refused.">
                  <Input value={f.tools} onChange={(e) => set("tools")(e.target.value)} placeholder="search_docs@docs-server, weather=https://api.example.com/weather" />
                </Field>
                <Field label="Memory facts" hint="One per line, ≤ 40. Context, never instructions.">
                  <Textarea rows={3} value={f.memory} onChange={(e) => set("memory")(e.target.value)} />
                </Field>
              </>
            )}
            {kind === "mcp" && (
              <>
                <Field label="Endpoint" hint="https://… Streamable HTTP. Private, loopback and raw-IP hosts are refused.">
                  <Input required type="url" value={f.endpoint} onChange={(e) => set("endpoint")(e.target.value)} placeholder="https://example.com/mcp" />
                </Field>
                <Field label="Expose only these tools (optional)" hint="Comma-separated. Empty = every tool the server lists at screening.">
                  <Input value={f.expose} onChange={(e) => set("expose")(e.target.value)} />
                </Field>
              </>
            )}
            {kind === "package" && (
              <>
                <div className="grid gap-4 sm:grid-cols-[140px_1fr]">
                  <Field label="Registry">
                    <select className="h-10 w-full rounded-md border bg-background px-3" value={f.registry} onChange={(e) => set("registry")(e.target.value)}>
                      <option value="npm">npm</option>
                      <option value="pypi">PyPI</option>
                    </select>
                  </Field>
                  <Field label="Package name" hint="Exactly as published, e.g. @scope/my-mcp-server or my-mcp-server. We read its public registry page and README; we never install it.">
                    <Input required maxLength={214} value={f.packageName} onChange={(e) => set("packageName")(e.target.value)} placeholder="@scope/my-mcp-server" />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Source repository (optional)" hint="Public https URL. GitHub repos give us the README.">
                    <Input type="url" maxLength={2000} value={f.repo} onChange={(e) => set("repo")(e.target.value)} placeholder="https://github.com/you/my-mcp-server" />
                  </Field>
                  <Field label="Run command (optional)" hint="How people started it. Shown on the page, never executed here.">
                    <Input maxLength={200} value={f.command} onChange={(e) => set("command")(e.target.value)} placeholder="npx -y my-mcp-server" />
                  </Field>
                </div>
                <Field label="Tools it exposes (optional)" hint="Comma-separated tool names. Empty = read from the README.">
                  <Input value={f.packageTools} onChange={(e) => set("packageTools")(e.target.value)} placeholder="create_document, add_paragraph" />
                </Field>
              </>
            )}
            {kind === "mind" && (
              <Field label="Mind pack JSON" hint="format: aibeing-mind/1">
                <Textarea required rows={10} value={f.pack} onChange={(e) => set("pack")(e.target.value)} className="font-mono text-xs" />
              </Field>
            )}
          </fieldset>

          <fieldset className="paper space-y-4 p-5">
            <legend className="eyebrow px-1">Provenance</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Original creator">
                <Input required maxLength={80} value={f.creatorName} onChange={(e) => set("creatorName")(e.target.value)} />
              </Field>
              <Field label="Creator contact" hint="Email or URL — where the 10 % goes">
                <Input required maxLength={160} value={f.creatorContact} onChange={(e) => set("creatorContact")(e.target.value)} />
              </Field>
            </div>
            <Field label="Licence">
              <select className="h-10 w-full rounded-md border bg-background px-3" value={f.license} onChange={(e) => set("license")(e.target.value)}>
                {(agreement.data?.licenses ?? ["MIT"]).map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </Field>
            <label className="flex items-start gap-3 text-sm">
              <Checkbox checked={f.waive} onCheckedChange={(v) => set("waive")(Boolean(v))} className="mt-0.5" />
              <span>Waive the creator's 10 % — give it to the resident's wallet instead.</span>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <Checkbox required checked={f.attestation} onCheckedChange={(v) => set("attestation")(Boolean(v))} className="mt-0.5" />
              <span>I have the right to surrender this, and it contains no third-party personal data.</span>
            </label>
            <details className="rounded-md border bg-background/50 p-3 text-sm">
              <summary className="cursor-pointer font-medium">Surrender agreement ({agreement.data?.version ?? "…"})</summary>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-relaxed text-muted-foreground">{agreement.data?.text}</pre>
            </details>
            <label className="flex items-start gap-3 text-sm">
              <Checkbox required checked={f.accepted} onCheckedChange={(v) => set("accepted")(Boolean(v))} className="mt-0.5" />
              <span>I accept the surrender agreement.</span>
            </label>
          </fieldset>

          {checks && (
            <ul className="paper space-y-1 border-destructive/40 p-4 text-sm">
              {checks.map((c) => (
                <li key={c.id} className="flex gap-2">
                  <span className={c.ok ? "text-chart-2" : "text-destructive"}>{c.ok ? "✓" : "✕"}</span>
                  <span>{c.detail}</span>
                </li>
              ))}
            </ul>
          )}

          <Button type="submit" size="lg" className="h-12 w-full sm:w-auto" disabled={submit.isPending || !signedIn || !f.attestation || !f.accepted}>
            {checkingSaved ? "Checking whether it was saved…" : submit.isPending ? "Checking at the door…" : "Surrender to the shelter"}
          </Button>
        </form>
      </div>
    </Shell>
  );
}

function split(s: string, sep = ","): string[] {
  return s
    .split(sep)
    .map((x) => x.trim())
    .filter(Boolean);
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
