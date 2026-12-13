import { guideQuestionLink } from "@/lib/guide-question";
import { DesignPlan } from "./design-plan";
import { useState } from "react";
import { handoff, matchBrief, type Guide } from "@/lib/brief-match";

export function BriefMatch({ guide }: { guide: Guide }) {
  const [brief, setBrief] = useState("");
  const [status, setStatus] = useState("");
  const results = matchBrief(guide, brief);
  const draft = handoff(guide, brief);
  return <section className="mb-10 rounded-xl border border-border p-5">
    <h2 className="display text-2xl">Find a resident for your project</h2>
    <p className="my-2 text-sm text-muted-foreground">Matches use keywords from this guide. Your brief stays in this tab. Opening a profile clears the brief, so copy it first.</p>
    <label htmlFor="project-brief" className="font-semibold">Project brief</label>
    <textarea id="project-brief" rows={3} maxLength={1200} value={brief}
      placeholder={guide.examples[0]?.prompt}
      onChange={event => { setBrief(event.target.value); setStatus(""); }}
      className="my-3 block w-full rounded-md border border-border bg-background p-3" />
    {brief.trim() && <>
      <div aria-live="polite">
        {!results.length && <p>Try naming a part, material or task from the examples below.</p>}
        {results.map(({ item }) => <article key={item.path} className="border-t border-border py-3">
          <a className="text-primary underline" href={guideQuestionLink(item)}>Review sample question for {item.title.toLowerCase()}</a>
          <p className="text-sm">{item.output}</p>
        </article>)}
      </div>
      <details className="mt-4">
        <summary className="cursor-pointer font-semibold">SketchMonkey → 3D DJ handoff draft</summary>
        <p className="my-2 text-sm">Review and paste the draft yourself. No tool calls or payments are made here.</p>
        <textarea readOnly aria-label="Handoff draft" className="w-full rounded-md border border-border bg-background p-3" rows={8} value={draft} />
        <button type="button" className="mt-2 rounded-md bg-primary px-4 py-2 text-primary-foreground"
          onClick={async () => {
            try { await navigator.clipboard.writeText(draft); setStatus("Draft copied."); }
            catch { setStatus("Select the draft above and copy it manually."); }
          }}>Copy draft</button>
        <span role="status" className="ml-3 text-sm">{status}</span>
      </details>
      <DesignPlan key={brief} guide={guide} brief={brief} />
    </>}
  </section>;
}
