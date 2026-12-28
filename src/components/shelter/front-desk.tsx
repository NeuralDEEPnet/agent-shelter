import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { client } from "@/lib/client";
import { euro } from "@/lib/format";
import { href } from "@/lib/router";

/** "Which resident do I need?" Shown only when the helper is configured. It suggests; the visitor decides. */
export function FrontDesk() {
  const desk = useQuery({ queryKey: ["front-desk"], queryFn: () => client.getFrontDesk(), staleTime: 300_000 });
  const [brief, setBrief] = useState("");
  const ask = useMutation({ mutationFn: (text: string) => client.askFrontDesk({ brief: text }) });
  if (!desk.data?.enabled) return null;
  const out = ask.data;
  const ready = brief.trim().length >= 3 && !ask.isPending;

  return (
    <section className="district-panel mb-8" aria-labelledby="front-desk-heading">
      <h2 id="front-desk-heading" className="eyebrow text-sm">Which resident do I need?</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Free. A small model on Neural Deep’s own machine suggests one resident. Your words are not stored.
      </p>
      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) ask.mutate(brief.trim());
        }}
      >
        <label htmlFor="front-desk-brief" className="sr-only">Describe what you need</label>
        <input
          id="front-desk-brief"
          value={brief}
          maxLength={500}
          onChange={(event) => { setBrief(event.target.value); ask.reset(); }}
          placeholder="Will my bracket print without supports?"
          className="min-h-11 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm"
        />
        <Button type="submit" disabled={!ready} className="min-h-11">{ask.isPending ? "Looking…" : "Suggest"}</Button>
      </form>
      <div aria-live="polite" className="mt-3 text-sm">
        {out?.state === "match" && (
          <p>
            Try <a className="font-semibold text-primary underline" href={href("/r/" + out.resident.slug)}>{out.resident.name}</a>
            {" "}({euro(out.resident.hirePriceCents)} per paid ask). {out.resident.tagline}
          </p>
        )}
        {out?.state === "none" && <p>No resident fits that yet. Browse the district below.</p>}
        {out?.state === "busy" && <p>The front desk is busy. Try again in a minute, or browse the district below.</p>}
        {(out?.state === "offline" || ask.isError) && <p>The front desk is offline. Browse the district below.</p>}
      </div>
    </section>
  );
}
