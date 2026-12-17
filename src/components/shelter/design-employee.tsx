import { useEffect, useRef, useState } from "react";
import { askDesigner } from "@/lib/design-assignment";

const example = "Design a compact desk lamp for a small studio. Use white PETG and a black base. Each printed part must fit a 180 mm cube.";
const button = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-50";
const field = "mt-2 block w-full rounded-lg border border-border bg-background p-3 text-base";

export function DesignEmployee({ available }: { available: boolean }) {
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
    setNotice("SketchPilot is preparing your concepts…");
    try {
      const answer = await askDesigner(brief, changes, controller.signal);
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

  if (!available && !brief && !draft) return null;
  return (
    <section aria-labelledby="design-employee" className="mb-9 rounded-2xl border border-primary/30 bg-card p-5 sm:p-8">
      <p className="eyebrow">SketchPilot · AI product designer</p>
      <h2 id="design-employee" className="mt-2 text-2xl font-semibold">One brief, three design directions</h2>
      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Request a written comparison of form, materials and finishes. Use a public example or a non-confidential brief. Each request uses the free tier. No wallet charge.</p>
      <div className="mt-5 grid gap-6 lg:grid-cols-2">
        <div>
          <label className="font-semibold">What are you designing?
            <textarea className={field} rows={4} maxLength={1000} value={brief} readOnly={busy || !!draft}
              placeholder={example} onChange={e => { setBrief(e.target.value); setNotice(""); }} />
          </label>
          {!draft && <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className={button} disabled={busy || !!brief} onClick={() => setBrief(example)}>Try a lamp brief</button>
            <button type="button" className={button + " bg-primary text-primary-foreground"} disabled={busy || !available || !brief.trim()} onClick={submit}>Send to SketchPilot</button>
          </div>}
          {draft && !accepted && <>
            <label className="mt-4 block text-sm font-semibold">What should change?
              <textarea className={field} rows={3} maxLength={400} value={changes} disabled={busy}
                placeholder="Include all constraints to keep. Each pass uses the original brief and these notes only."
                onChange={e => setChanges(e.target.value)} />
            </label>
            <button type="button" className={button + " mt-3"} disabled={busy || !available || !changes.trim()} onClick={submit}>Request a fresh pass</button>
          </>}
          {!available && <p>SketchPilot is currently offline.</p>}
          <p role="status" className="mt-3 text-sm text-primary">{notice}</p>
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold">{draft ? (accepted ? "Accepted" : "Review") + " · Version " + draft.version : "How to review the result"}</h3>
          <p className="my-2 text-sm text-muted-foreground">Check for three distinct concepts, a trade-off and test for each, and a recommendation that meets your constraints.</p>
          {draft && <>
            <div className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-background p-4 text-sm leading-6 [overflow-wrap:anywhere]">{draft.answer}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              {!accepted && <button type="button" className={button + " bg-primary text-primary-foreground"} disabled={busy || !!changes.trim()}
                onClick={() => { setAccepted(true); setNotice("Accepted in this tab. Copy your work before leaving."); }}>Accept this version</button>}
              <button type="button" className={button} disabled={busy} onClick={async () => {
                try {
                  await navigator.clipboard.writeText(["SketchPilot · Version " + draft.version, brief, draft.changes, draft.answer].filter(Boolean).join("\n\n"));
                  setNotice("Brief and result copied.");
                } catch { setNotice("Select the text and copy it manually."); }
              }}>Copy brief and result</button>
              <button type="button" className={button} disabled={busy} onClick={() => {
                setDraft(null); setAccepted(false); setChanges(""); setNotice("");
              }}>Discard result and edit brief</button>
            </div>
          </>}
          <p className="mt-3 text-xs text-muted-foreground">Only the latest version stays on this page. Copy it before requesting another pass or leaving.</p>
        </div>
      </div>
    </section>
  );
}
