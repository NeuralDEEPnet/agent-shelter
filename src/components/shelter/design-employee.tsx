import { useCallback, useEffect, useRef, useState } from "react";
import { askEmployee, employees, type Employee, type EmployeeId } from "@/lib/design-assignment";
import { clearProject, handoffDraft, readProject, saveProject, type Draft, type Project } from "@/lib/workforce-project";
import { AccountProjectControls } from "@/components/shelter/account-project-controls";

const button = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-50";
const field = "mt-2 block w-full rounded-lg border border-border bg-background p-3 text-base";

export function DesignEmployee({ liveSlugs, freeEnabled }: { liveSlugs: string[]; freeEnabled: boolean }) {
  const [selected, setSelected] = useState<EmployeeId>("design");
  const [handoffs, setHandoffs] = useState<Partial<Record<EmployeeId, string>>>({});
  const [saved, setSaved] = useState<EmployeeId[]>([]);
  const [states, setStates] = useState<Partial<Record<EmployeeId, string>>>({});
  const updateState = useCallback((id: EmployeeId, state: string) => {
    setStates(previous => previous[id] === state ? previous : { ...previous, [id]: state });
  }, []);
  const refreshSaved = useCallback(() => {
    try { setSaved(employees.filter(role => readProject(window.localStorage, role.id)).map(role => role.id)); }
    catch { setSaved([]); }
  }, []);
  useEffect(() => { refreshSaved(); }, [refreshSaved]);
  function prepareHandoff(to: EmployeeId, text: string) {
    setHandoffs(previous => ({ ...previous, [to]: text }));
    setSelected(to);
  }
  function updateHandoff(id: EmployeeId, text: string) {
    setHandoffs(previous => ({ ...previous, [id]: text }));
  }
  return (
    <section aria-labelledby="team-heading" className="mb-9 rounded-2xl border border-primary/30 bg-card p-5 sm:p-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="team-heading" className="scroll-mt-24 text-3xl font-semibold">Hire your first AI employee.</h2>
        <span className="text-sm text-muted-foreground">{employees.filter(role => liveSlugs.includes(role.slug)).length} of 7 residents listed live</span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">Give them a task. Review the work. Build your team. Free trials use Shelter's daily question allowance.</p>
      <p className="mt-3 text-sm">Your permanent workforce lives in AiBeing. <a className="text-primary underline underline-offset-4" href="https://aibeing.me/#/work" target="_blank" rel="noopener noreferrer">Manage your AI employees in AiBeing</a>. Shelter is where you discover and try specialists.</p>
      <div role="group" aria-label="Choose an AI employee" className="my-5 grid grid-cols-2 gap-2 md:grid-cols-4">
        {employees.map(role => {
          const ready = freeEnabled && liveSlugs.includes(role.slug);
          return <button key={role.id} type="button" aria-pressed={selected === role.id} onClick={() => setSelected(role.id)}
            className={"min-h-24 rounded-xl border p-3 text-left hover:border-primary focus-visible:ring-2 " + (selected === role.id ? "border-primary bg-primary/10" : "border-border bg-background")}>
            <span className="block text-xs text-muted-foreground">{role.name}</span>
            <strong className="block leading-tight">{role.title}</strong>
            <span className="mt-1 block text-xs">{ready ? "Try free" : "Trial unavailable"}</span>
            {saved.includes(role.id) && <span className="mt-1 block text-xs text-primary">Saved project</span>}
            {states[role.id] && <span className="mt-1 block text-xs text-muted-foreground">{states[role.id]}</span>}
          </button>;
        })}
      </div>
      {employees.map(role => (
        <div key={role.id} hidden={selected !== role.id}>
          <EmployeeAssignment role={role} available={freeEnabled && liveSlugs.includes(role.slug)} saved={saved.includes(role.id)} refreshSaved={refreshSaved} updateState={updateState} handoff={handoffs[role.id] ?? ""} editHandoff={text => updateHandoff(role.id, text)} prepareHandoff={prepareHandoff} />
        </div>
      ))}
    </section>
  );
}

function EmployeeAssignment({ role, available, saved, refreshSaved, updateState, handoff, editHandoff, prepareHandoff }: {
  role: Employee; available: boolean; saved: boolean; refreshSaved: () => void;
  updateState: (id: EmployeeId, state: string) => void;
  handoff: string; editHandoff: (text: string) => void; prepareHandoff: (id: EmployeeId, text: string) => void;
}) {
  const [brief, setBrief] = useState("");
  const [changes, setChanges] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState<EmployeeId | "">("");
  const [busy, setBusy] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    updateState(role.id, busy ? "Working" : accepted ? "Accepted" : draft ? "Review" : brief.trim() ? "Draft" : "");
  }, [role.id, busy, accepted, draft, brief, updateState]);
  const project: Project = { brief, changes, draft, accepted };
  function save() {
    try { saveProject(window.localStorage, role.id, project); refreshSaved(); setNotice("Saved on this device. Restore it when you return."); }
    catch { setNotice("Could not save on this device. Copy your work instead."); }
  }
  const applyRestored = useCallback((previous: Project) => {
    setBrief(previous.brief); setChanges(previous.changes); setDraft(previous.draft); setAccepted(previous.accepted);
  }, []);
  const closeAccountProject = useCallback(() => {
    pending.current?.abort();
    setBrief("");setDraft(null);setChanges("");setAccepted(false);setNotice("Account project closed on sign-out. Restore it after signing in.");
  }, []);
  function restore() {
    try {
      const previous = readProject(window.localStorage, role.id);
      if (!previous) { setNotice("No valid saved project on this device."); refreshSaved(); return; }
      applyRestored(previous);
      setNotice("Saved project restored.");
    } catch { setNotice("Could not restore the saved project."); }
  }
  function clearSaved() {
    try { clearProject(window.localStorage, role.id); refreshSaved(); setNotice("Saved copy removed. Your open draft is still here."); }
    catch { setNotice("Could not remove the saved copy."); }
  }

  async function submit() {
    if (!available || pending.current || accountBusy || accepted || !brief.trim() || (draft && !changes.trim())) return;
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
      <div className="mt-4 rounded-lg border border-border p-3">
        <p className="text-sm">Continue later on this device. Saving stores the brief and latest result in this browser without encryption. Use non-confidential work and avoid shared devices. Saved work is separate from the account wallet.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy || accountBusy || !brief.trim()} onClick={save}>{saved ? "Replace saved project" : "Save on this device"}</button>
          <button type="button" className={button} disabled={busy || accountBusy || !saved || !!brief || !!draft} onClick={restore}>Restore saved project</button>
          {saved && <button type="button" className={button} disabled={busy || accountBusy} onClick={clearSaved}>Remove saved copy</button>}
          {!!brief && saved && <button type="button" className={button} disabled={busy || accountBusy} onClick={() => {setBrief(""); setDraft(null); setChanges(""); setAccepted(false); setNotice("Open draft cleared. Restore the saved copy if needed.");}}>Clear open draft</button>}
        </div>
      </div>
      <AccountProjectControls role={role.id} project={project} busy={busy} onRestore={applyRestored} onBusyChange={setAccountBusy} onAccountExit={closeAccountProject} />
      {handoff && <div className="mt-4 rounded-lg border border-primary/30 p-3">
        <label className="text-sm font-semibold">Handoff draft · edit before assigning
          <textarea className={field} rows={5} value={handoff} onChange={event => editHandoff(event.target.value)} />
        </label>
        <p className="text-xs text-muted-foreground">{handoff.length}/1000 characters. Shorten long results to the relevant constraints. No work is submitted automatically.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy || accountBusy || !!brief || !!draft || !handoff.trim() || handoff.length > 1000}
            onClick={() => { setBrief(handoff); editHandoff(""); setNotice("Brief ready. Review it before sending."); }}>Use as assignment</button>
          <button type="button" className={button} onClick={() => editHandoff("")}>Discard handoff</button>
        </div>
        {!!brief && <p className="text-xs mt-1">Finish or clear your open assignment before using a handoff.</p>}
      </div>}
      <div className="mt-5 grid gap-6 lg:grid-cols-2">
        <div>
          <label className="font-semibold">Your assignment
            <textarea className={field} rows={4} maxLength={1000} value={brief} readOnly={busy || accountBusy || !!draft}
              placeholder={role.example} onChange={e => { setBrief(e.target.value); setNotice(""); }} />
          </label>
          {!draft && <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className={button} disabled={busy || accountBusy || !!brief} onClick={() => setBrief(role.example)}>Try an example</button>
            <button type="button" className={button + " bg-primary text-primary-foreground"} disabled={busy || accountBusy || !available || !brief.trim()} onClick={submit}>Send to {role.name}</button>
          </div>}
          {draft && !accepted && <>
            <label className="mt-4 block text-sm font-semibold">What should change?
              <textarea className={field} rows={3} maxLength={400} value={changes} disabled={busy || accountBusy}
                placeholder="Include all constraints to keep. Each pass uses the original brief and these notes only."
                onChange={e => setChanges(e.target.value)} />
            </label>
            <button type="button" className={button + " mt-3"} disabled={busy || accountBusy || !available || !changes.trim()} onClick={submit}>Request a fresh pass</button>
          </>}
          {!available && <p className="mt-3 text-sm text-muted-foreground">Trial unavailable right now.</p>}
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            <a className="text-primary underline underline-offset-4" href={"/r/" + role.slug}>Profile and paid hire →</a>
            <a className="text-primary underline underline-offset-4" href="/market">Browse services →</a>
          </div>
          <p role="status" className="mt-3 text-sm text-primary">{notice}</p>
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold">{draft ? (accepted ? "Accepted" : "Review") + " · Version " + draft.version : "How to review the result"}</h3>
          <p className="my-2 text-sm text-muted-foreground">{role.review}</p>
          {draft && <>
            <div className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-background p-4 text-sm leading-6 [overflow-wrap:anywhere]">{draft.answer}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              {!accepted && <button type="button" className={button + " bg-primary text-primary-foreground"} disabled={busy || accountBusy || !!changes.trim()}
                onClick={() => { setAccepted(true); setNotice("Accepted. Save the project or hand it to another employee."); }}>Accept this version</button>}
              <button type="button" className={button} disabled={busy || accountBusy} onClick={async () => {
                try {
                  await navigator.clipboard.writeText([role.name + " · " + role.title + " · Version " + draft.version, brief, draft.changes, draft.answer].filter(Boolean).join("\n\n"));
                  setNotice("Brief and result copied.");
                } catch { setNotice("Select the text and copy it manually."); }
              }}>Copy brief and result</button>
              <button type="button" className={button} disabled={busy || accountBusy} onClick={() => {
                setDraft(null); setAccepted(false); setChanges(""); setNotice("");
              }}>Discard result and edit brief</button>
            </div>
          </>}
          {accepted && (role.id === "design" || role.id === "cmf" || role.id === "cad" || role.id === "print") && <div className="mt-4 rounded-lg border border-border p-3">
            <p className="text-sm">Continue the accepted brief in the design studio. Copy it first, then open the app to create a visual or model. Review the app's own pricing before generating.</p>
            <div className="mt-2 flex flex-wrap gap-3 text-sm">
              {(role.id === "design" || role.id === "cmf") && <a className="text-primary underline" href="https://www.sketchmonkey.design/?utm_source=agent_shelter&utm_medium=referral&utm_campaign=employee_workforce" target="_blank" rel="noopener noreferrer">Open SketchMonkey →</a>}
              <a className="text-primary underline" href="https://www.3dj.app/?utm_source=agent_shelter&utm_medium=referral&utm_campaign=employee_workforce" target="_blank" rel="noopener noreferrer">Open 3D DJ →</a>
            </div>
          </div>}
          {accepted && draft && <div className="mt-4 rounded-lg border border-border p-3">
            <label className="block text-sm font-semibold">Prepare the next employee's brief
              <select className={field} value={handoffTarget} onChange={event => setHandoffTarget(event.target.value as EmployeeId | "")}>
                <option value="">Choose a specialist</option>
                {employees.filter(next => next.id !== role.id).map(next => <option key={next.id} value={next.id}>{next.title} · {next.name}</option>)}
              </select>
            </label>
            <button type="button" className={button + " mt-2"} disabled={!handoffTarget || busy || accountBusy}
              onClick={() => { if (handoffTarget) prepareHandoff(handoffTarget, handoffDraft(role.id, handoffTarget, project)); }}>Prepare handoff</button>
            <p className="mt-2 text-xs text-muted-foreground">Replaces any unsubmitted handoff for that role. The receiving employee's existing assignment is preserved and you review the new brief before sending.</p>
          </div>}
          <p className="mt-3 text-xs text-muted-foreground">Save or copy the latest result before requesting another pass. Unsaved work stays in this tab.</p>
        </div>
      </div>
    </section>
  );
}
