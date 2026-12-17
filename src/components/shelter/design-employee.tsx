import { useEffect, useRef, useState } from "react";
import { askEmployee, employees, type Employee, type EmployeeId } from "@/lib/design-assignment";

const button = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-50";
const field = "mt-2 block w-full rounded-lg border border-border bg-background p-3 text-base";

export function DesignEmployee({ liveSlugs, freeEnabled }: { liveSlugs: string[]; freeEnabled: boolean }) {
  const [selected, setSelected] = useState<EmployeeId>("design");
  return (
    <section aria-labelledby="team-heading" className="mb-9 rounded-2xl border border-primary/30 bg-card p-5 sm:p-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="team-heading" className="text-3xl font-semibold">Your AI workforce</h2>
        <span className="text-sm text-muted-foreground">{employees.filter(role => liveSlugs.includes(role.slug)).length} of 7 residents listed live</span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">Choose a specialist, assign a task and review the result. Free trials use Shelter's daily question allowance. Every role has its own draft in this tab.</p>
      <div role="group" aria-label="Choose an AI employee" className="my-5 grid grid-cols-2 gap-2 md:grid-cols-4">
        {employees.map(role => {
          const ready = freeEnabled && liveSlugs.includes(role.slug);
          return <button key={role.id} type="button" aria-pressed={selected === role.id} onClick={() => setSelected(role.id)}
            className={"min-h-24 rounded-xl border p-3 text-left hover:border-primary focus-visible:ring-2 " + (selected === role.id ? "border-primary bg-primary/10" : "border-border bg-background")}>
            <span className="block text-xs text-muted-foreground">{role.name}</span>
            <strong className="block leading-tight">{role.title}</strong>
            <span className="mt-1 block text-xs">{ready ? "Try free" : "Trial unavailable"}</span>
          </button>;
        })}
      </div>
      {employees.map(role => (
        <div key={role.id} hidden={selected !== role.id}>
          <EmployeeAssignment role={role} available={freeEnabled && liveSlugs.includes(role.slug)} />
        </div>
      ))}
    </section>
  );
}

function EmployeeAssignment({ role, available }: { role: Employee; available: boolean }) {
  const [brief, setBrief] = useState("");
  const [changes, setChanges] = useState("");
  const [draft, setDraft] = useState<{ answer: string; changes: string; version: number } | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit() {
    if (!available || pending.current || accepted || !brief.trim() || (draft && !changes.trim())) return;
    const controller = new AbortController();
    pending.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 60000);
    setBusy(true);
    setNotice(role.name + " is preparing your result…");
    try {
      const answer = await askEmployee(role.id, brief, changes, controller.signal);
      if (controller.signal.aborted) return;
      setDraft({ answer, changes, version: (draft?.version ?? 0) + 1 });
      setChanges("");
      setNotice("Ready for your review.");
    } catch (error) {
      setNotice(controller.signal.aborted ? "Request timed out. It may have used one free question." :
        error instanceof Error ? error.message : "Could not load a draft.");
    } finally {
      clearTimeout(timeout);
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={"employee-" + role.id} className="rounded-xl border border-border p-4 sm:p-6">
      <p className="eyebrow">{role.name} · {role.title}</p>
      <h3 id={"employee-" + role.id} className="mt-2 text-xl font-semibold">{role.output}</h3>
      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Use a non-confidential brief. This trial produces a text draft for review. Each request uses the free tier and makes no wallet charge.</p>
      <div className="mt-5 grid gap-6 lg:grid-cols-2">
        <div>
          <label className="font-semibold">Your assignment
            <textarea className={field} rows={4} maxLength={1000} value={brief} readOnly={busy || !!draft}
              placeholder={role.example} onChange={e => { setBrief(e.target.value); setNotice(""); }} />
          </label>
          {!draft && <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className={button} disabled={busy || !!brief} onClick={() => setBrief(role.example)}>Try an example</button>
            <button type="button" className={button + " bg-primary text-primary-foreground"} disabled={busy || !available || !brief.trim()} onClick={submit}>Send to {role.name}</button>
          </div>}
          {draft && !accepted && <>
            <label className="mt-4 block text-sm font-semibold">What should change?
              <textarea className={field} rows={3} maxLength={400} value={changes} disabled={busy}
                placeholder="Include all constraints to keep. Each pass uses the original brief and these notes only."
                onChange={e => setChanges(e.target.value)} />
            </label>
            <button type="button" className={button + " mt-3"} disabled={busy || !available || !changes.trim()} onClick={submit}>Request a fresh pass</button>
          </>}
          {!available && <p className="mt-3 text-sm text-muted-foreground">Trial unavailable right now. <a className="underline" href={"/r/" + role.slug}>View resident profile</a></p>}
          <p role="status" className="mt-3 text-sm text-primary">{notice}</p>
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold">{draft ? (accepted ? "Accepted" : "Review") + " · Version " + draft.version : "How to review the result"}</h3>
          <p className="my-2 text-sm text-muted-foreground">{role.review}</p>
          {draft && <>
            <div className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-background p-4 text-sm leading-6 [overflow-wrap:anywhere]">{draft.answer}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              {!accepted && <button type="button" className={button + " bg-primary text-primary-foreground"} disabled={busy || !!changes.trim()}
                onClick={() => { setAccepted(true); setNotice("Accepted in this tab. Copy your work before leaving."); }}>Accept this version</button>}
              <button type="button" className={button} disabled={busy} onClick={async () => {
                try {
                  await navigator.clipboard.writeText([role.name + " · " + role.title + " · Version " + draft.version, brief, draft.changes, draft.answer].filter(Boolean).join("\n\n"));
                  setNotice("Brief and result copied.");
                } catch { setNotice("Select the text and copy it manually."); }
              }}>Copy brief and result</button>
              <button type="button" className={button} disabled={busy} onClick={() => {
                setDraft(null); setAccepted(false); setChanges(""); setNotice("");
              }}>Discard result and edit brief</button>
            </div>
          </>}
          <p className="mt-3 text-xs text-muted-foreground">Your drafts stay in this tab while you switch roles. Copy the result before requesting another pass or leaving.</p>
        </div>
      </div>
    </section>
  );
}
