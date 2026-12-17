import { useEffect, useRef, useState } from "react";
import { employeeFor, type EmployeeId } from "../../lib/design-assignment";
import { acceptTeam, BRIEF_LIMIT, clearTeam, HANDOFF_LIMIT, loadTeam, newTeamProject, nextHandoff, remainingTeamRoles, runTeam, saveTeam, teamDossier, teamStages } from "../../lib/project-team";

const button = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary = button + " bg-primary text-primary-foreground";
const field = "mt-2 block w-full rounded-lg border border-border bg-background p-3 text-base";

export function ProjectTeam({liveSlugs,freeEnabled}:{liveSlugs:string[];freeEnabled:boolean}) {
  const [project,setProject] = useState(newTeamProject);
  const [active,setActive] = useState<EmployeeId|null>(null);
  const [busy,setBusy] = useState(false);
  const [saved,setSaved] = useState(false);
  const [notice,setNotice] = useState("");
  const pending = useRef<AbortController|null>(null);
  useEffect(()=>{
    try { setSaved(!!loadTeam(window.localStorage)); } catch { setNotice("Browser storage unavailable. Copy your work instead."); }
    return ()=>pending.current?.abort();
  },[]);

  const completed = project.results.length === teamStages.length;
  const remaining = remainingTeamRoles(project);
  const ready = freeEnabled && remaining.every(slug=>liveSlugs.includes(slug));
  const handoff = nextHandoff(project);
  const canRun = ready && !!project.brief.trim() && !completed && (!project.results.length || (handoff.trim() && handoff.length<=HANDOFF_LIMIT));

  async function start() {
    if (pending.current || !canRun) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("The team is working. Keep this page open or pause after a stage.");
    try {
      const outcome = await runTeam(project,liveSlugs,controller.signal,(next,role)=>{
        setProject(next); setActive(role);
      });
      setProject(outcome.project);
      setNotice(outcome.message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not start the team.");
    } finally { pending.current=null;setActive(null);setBusy(false); }
  }
  function save() {
    try {saveTeam(window.localStorage,project);setSaved(true);setNotice("Saved on this device. Restore it when you return.");}
    catch {setNotice("Could not save this project. Copy your dossier instead.");}
  }
  function restore() {
    try {
      const previous=loadTeam(window.localStorage);
      if(!previous){setSaved(false);setNotice("No valid saved team project.");return;}
      setProject(previous);setNotice("Saved team project restored.");
    } catch {setNotice("Could not restore this project.");}
  }
  async function copy() {
    try {await navigator.clipboard.writeText(teamDossier(project));setNotice("Project dossier copied.");}
    catch {setNotice("Could not copy. Select the brief and results manually.");}
  }

  return <section aria-labelledby="project-team-heading" className="mb-9 rounded-2xl border border-primary/30 bg-card p-5 sm:p-8">
    <h2 id="project-team-heading" className="text-2xl font-semibold">Start a project with an AI team</h2>
    <p className="mt-2 text-sm text-muted-foreground">Four specialists turn one product brief into a design concept, CAD specification, independent print review and delivery plan.</p>
    <ol className="my-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Project stages">
      {teamStages.map((stage,i)=>{
        const employee=employeeFor(stage.role);
        const status=project.results.length>i?"Draft ready":active===stage.role?"Working":!liveSlugs.includes(employee.slug)?"Unavailable":"Waiting";
        return <li key={stage.role} className="min-w-0 rounded-lg border border-border bg-background p-3">
          <a className="text-xs text-primary underline" href={"/r/"+employee.slug}>{employee.name}</a>
          <div className="font-semibold">{stage.title}</div>
          <div className="mt-1 text-xs text-muted-foreground">{status}</div>
        </li>;
      })}
    </ol>
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0">
        <label className="block font-semibold">Product brief
          <textarea className={field} rows={4} maxLength={BRIEF_LIMIT} readOnly={busy||project.results.length>0} value={project.brief}
            onChange={event=>setProject(newTeamProject(event.target.value))}
            placeholder="Describe the product, required dimensions, material and prototype constraints." />
        </label>
        <p className="mt-1 text-xs text-muted-foreground">{project.brief.length}/{BRIEF_LIMIT} characters. Use non-confidential information only.</p>
        {!completed && <>
          {project.results.length>0 && !busy && <>
            <label className="mt-4 block text-sm font-semibold">Next handoff · review and edit before resuming
              <textarea rows={5} value={handoff} className={field} maxLength={8000} onChange={event=>setProject({...project,handoff:event.target.value})} />
            </label>
            <p className="mt-1 text-xs text-muted-foreground">{handoff.length}/{HANDOFF_LIMIT} characters. The original result is preserved.</p>
          </>}
          <p className="mt-4 text-sm text-muted-foreground">Runs up to {remaining.length} sequential free questions. Results pass automatically; long handoffs pause for your edit. No wallet charge or paid fallback. Free quota may stop progress.</p>
          {!ready && <p className="mt-2 text-sm">The full remaining team is not available for free questions right now.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {!project.brief && <button className={button} type="button" disabled={busy} onClick={()=>setProject(newTeamProject(employeeFor("design").example))}>Use an example</button>}
            <button type="button" className={primary} onClick={start} disabled={busy||!canRun}>{project.results.length?"Resume team":"Run team · free"}</button>
            {busy && <button type="button" className={button} onClick={()=>{pending.current?.abort();setNotice("Pausing…");}}>Pause</button>}
          </div>
        </>}
        <div className="mt-5 border-t border-border pt-4">
          <p className="text-xs text-muted-foreground">Save explicitly in this browser without encryption. Avoid shared devices. The coordinated team does not yet sync to your Shelter account.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy||!project.brief.trim()} onClick={save}>{saved?"Replace saved copy":"Save on this device"}</button>
            <button type="button" className={button} disabled={busy||!saved||!!project.brief} onClick={restore}>Restore saved copy</button>
            {saved && <button type="button" className={button} disabled={busy} onClick={()=>{try {clearTeam(window.localStorage);setSaved(false);setNotice("Saved copy removed. Open project preserved.");}catch{setNotice("Could not remove saved copy.");}}}>Remove saved copy</button>}
            <button type="button" className={button} disabled={busy||!project.brief} onClick={()=>{setProject(newTeamProject());setNotice("Open project cleared. Any saved copy remains.");}}>Clear open project</button>
          </div>
        </div>
        <p role="status" className="mt-3 text-sm text-primary">{notice}</p>
      </div>
      <div className="min-w-0">
        <h3 className="font-semibold">Project dossier · {project.results.length}/4 drafts</h3>
        <p className="mt-1 text-sm text-muted-foreground">Text planning only. No CAD file, physical test or manufacturing approval is produced.</p>
        <div className="mt-3 space-y-3">
          {project.results.map((result,i)=><details key={result.role} className="rounded-lg border border-border bg-background p-3">
            <summary className="cursor-pointer font-semibold">{teamStages[i].title} · {employeeFor(result.role).name}</summary>
            {result.input!==null && <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">Handoff used: {result.input}</p>}
            <p className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">{result.answer}</p>
          </details>)}
        </div>
        {project.results.length>0 && <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy} onClick={copy}>Copy dossier</button>
          {completed && !project.accepted && <button type="button" className={primary} disabled={busy} onClick={()=>{setProject(acceptTeam(project));setNotice("Planning dossier accepted. Verify risks before fabrication.");}}>Accept planning dossier</button>}
          {project.accepted && <span className="self-center text-sm font-semibold">Planning dossier accepted</span>}
        </div>}
        {completed && <div className="mt-4 flex flex-wrap gap-3 text-sm">
          <a className="text-primary underline" href="https://www.sketchmonkey.design/?utm_source=agent_shelter&utm_medium=referral&utm_campaign=team_project" target="_blank" rel="noopener noreferrer">Develop visuals in SketchMonkey</a>
          <a className="text-primary underline" href="https://www.3dj.app/?utm_source=agent_shelter&utm_medium=referral&utm_campaign=team_project" target="_blank" rel="noopener noreferrer">Model in 3D DJ</a>
        </div>}
      </div>
    </div>
  </section>;
}
