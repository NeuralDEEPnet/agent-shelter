import { useState } from "react";
import { euro, prepareDesign, threeDjPromptUrl } from "@/lib/design-plan";
import type { Guide } from "@/lib/brief-match";

function Stage({ name, prompt, url }: { name: string; prompt: string; url: string }) {
  const [message, setMessage] = useState("");
  return <div className="my-4">
    <textarea aria-label={name + " prompt"} readOnly rows={6} value={prompt}
      className="w-full rounded-md border border-border bg-background p-3 text-sm" />
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <button type="button" className="rounded-md bg-primary px-3 py-2 text-primary-foreground" onClick={async () => {
        try { await navigator.clipboard.writeText(prompt); setMessage("Copied."); }
        catch { setMessage("Select the text above to copy it manually."); }
      }}>Copy {name} prompt</button>
      <a href={url} target="_blank" rel="noopener noreferrer" className="underline">Open {name} ↗</a>
      <span role="status">{message}</span>
    </div>
  </div>;
}

export function DesignPlan({ guide, brief }: { guide: Guide; brief: string }) {
  const [selection, select] = useState("");
  const [sketch, setSketch] = useState("");
  const [cad, setCad] = useState("");
  const [approved, approve] = useState(false);
  const { concept, model, total } = prepareDesign(guide, brief, selection, sketch, cad);
  const input = "mt-1 block w-full rounded-md border border-border bg-background p-2";
  return <details className="mt-5 border-t border-border pt-4">
    <summary className="cursor-pointer font-semibold">Plan costs and prepare separate app prompts</summary>
    <p className="my-3 text-sm">Enter your estimates in euros, including fees. Use 0 for a free stage. This planner never sends your brief or places orders. Confirm actual prices in each app.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label>SketchMonkey (€)<input className={input} inputMode="decimal" placeholder="Unknown" value={sketch}
        onChange={e => { setSketch(e.target.value); approve(false); }} /></label>
      <label>3DJ (€)<input className={input} inputMode="decimal" placeholder="Unknown" value={cad}
        onChange={e => { setCad(e.target.value); approve(false); }} /></label>
    </div>
    <p role="status" className="my-3 font-semibold">{total === null ? "Total unknown. Enter two nonnegative amounts with up to two decimals." : "Estimated total " + euro(total)}</p>
    <h3 className="mt-5 font-semibold">1. Explore concepts</h3>
    <Stage name="SketchMonkey" prompt={concept} url="https://sketchmonkey.design/" />
    <label className="font-semibold">2. Record your selected concept and dimensions
      <textarea className={input} rows={3} maxLength={1200} value={selection} placeholder="Describe the selected view, dimensions in mm, material and critical interfaces."
        onChange={e => { select(e.target.value); approve(false); }} />
    </label>
    <label className="my-4 flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={approved} disabled={!model || total === null}
        onChange={e => approve(e.target.checked)} />
      I reviewed the concept and estimated total{total !== null ? " of " + euro(total) : ""}. Prepare the CAD prompt only.
    </label>
    {approved && model && total !== null && <>
      <h3 className="font-semibold">3. Attach your selected views in 3DJ</h3>
      <Stage name="3DJ" prompt={model} url={threeDjPromptUrl(model)} />
    </>}
  </details>;
}
