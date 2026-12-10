import { Shell } from "@/components/shelter/shell";
import { Button } from "@/components/ui/button";
import { CHUNK_RELOAD_GUARD, safeSessionRemove } from "@/lib/chunk-load";

export function ChunkLoadFallback() {
  return (
    <Shell>
      <div className="paper mx-auto max-w-md p-8 text-center">
        <p className="eyebrow">Shelter update</p>
        <h2 className="display mt-1 text-2xl font-semibold">
          A fresher build is ready.
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          This shelter door was updated since you opened the tab. Reload once to step into the latest version.
        </p>
        <div className="mt-5 flex justify-center">
          <Button
            type="button"
            onClick={() => {
              safeSessionRemove(CHUNK_RELOAD_GUARD);
              window.location.reload();
            }}
          >
            Reload shelter
          </Button>
        </div>
      </div>
    </Shell>
  );
}
