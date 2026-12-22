import { Suspense, useEffect, useRef, useState } from "react";
import { ArrowRight, RotateCcw, Scan } from "lucide-react";
import { SilentFallbackBoundary } from "@/components/error-boundary";
import { lazyWithChunkRecovery } from "@/lib/chunk-load";
import { deskClipBrief } from "@/lib/desk-clip";

const ClipModel = lazyWithChunkRecovery(
  () => import("./clip-model"),
  () => null,
);

export function DeskClipChallenge({
  teamAvailable, clip, dailyLimit, onPrepare,
}: {
  teamAvailable: boolean;
  clip: { desk: number; cord: number } | null;
  dailyLimit?: number;
  onPrepare: (brief: string) => void;
}) {
  const [desk, setDesk] = useState(String(clip?.desk ?? 28));
  const [cord, setCord] = useState(String(clip?.cord ?? 6));
  const [reset, setReset] = useState(0);
  const [section, setSection] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [stageActive, setStageActive] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof window === "undefined") return;
    let cancelled = false;
    let timer = 0;
    const activate = () => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        if (!cancelled) setStageActive(true);
      }, 60);
    };
    if (typeof IntersectionObserver === "undefined") {
      activate();
      return () => {
        cancelled = true;
        if (timer) window.clearTimeout(timer);
      };
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          io.disconnect();
          activate();
        }
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      io.disconnect();
    };
  }, []);
  const brief = deskClipBrief(Number(desk), Number(cord));
  const d = Number(desk), c = Number(cord);
  const height = 50 + d + c;
  const w = Math.max(34, 2 * c + 16);
  const r = c / 2;
  const y = 10 + c;
  const iso = !section && modelReady;

  return (
    <section id="desk-clip" aria-labelledby="desk-clip-title" className="clip-lab">
      <div className="clip-copy">
        <p className="clip-label"><i />{clip ? "Remix this cable clip" : "Design challenge  /  01"}</p>
        <h2 id="desk-clip-title">Will it fit <span>your desk?</span></h2>
        <p className="clip-sub">
          {teamAvailable
            ? "Forge drafts a clip for two cables. PrintReady reviews the brief for 3D printing."
            : "Size a clip for two cables, then choose agents to draft and review the design."}
        </p>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (brief) onPrepare(brief);
        }}>
          <div className="clip-fields">
            {([
              ["Desk thickness", desk, setDesk, 5, 100],
              ["Cable diameter", cord, setCord, 1, 25],
            ] as const).map(([label, value, setValue, min, max]) => (
              <label key={label}>
                {label}
                <span><input type="number" inputMode="decimal" min={min} max={max} step={0.1} required value={value}
                  onChange={event => setValue(event.target.value)} />mm</span>
              </label>
            ))}
            <button type="submit">Prepare my brief <ArrowRight size={17} aria-hidden="true" /></button>
          </div>
          <p role="status" className="clip-hint">
            {!brief ? "Use a 5–100 mm desk and 1–25 mm cables, with up to one decimal place."
              : dailyLimit != null && dailyLimit < 2
                ? "A full run needs two asks, above the current daily limit."
                : "Review before running. Uses up to two free asks."}
          </p>
        </form>
      </div>
      <div ref={stageRef} className="clip-stage">
        {brief && <>
          <svg aria-hidden="true" viewBox={`-10 0 ${w+28} ${height-23}`} className={iso ? "invisible" : ""}>
            <rect x="-7" y={y} width={w+7} height={d} fill="#153448" stroke="#48718c" strokeWidth=".35"/>
            <path d={`M0 ${y-1.5} H${w} q1.5 0 1.5 1.5 v${d} q0 1.5 -1.5 1.5 H0`} fill="none" stroke="#49e3f3" strokeWidth="3" />
            {[0, 1].map(i => <g key={i} transform={`translate(${w/2 + (i ? 1 : -1)*(r+3)} ${y-r-5})`}>
              <circle r={r+1.5} fill="none" stroke="#49e3f3" strokeWidth="1.8" strokeDasharray={`${(r+1.5)*4.8} 1000`} transform="rotate(-47)"/>
              <circle r={r} fill={i ? "#ff67ab" : "#ffbd54"} />
            </g>)}
            <path d={`M${w+5} ${y} h6 m-3 0 v${d} m-3 0 h6`} stroke="#8ac4d5" strokeWidth=".4"/>
          </svg>
          {stageActive && (
            <div hidden={section} className="absolute inset-0">
              <SilentFallbackBoundary fallback={null} onError={() => setModelReady(false)}>
                <Suspense fallback={null}><ClipModel desk={d} cord={c} reset={reset} onReady={setModelReady} /></Suspense>
              </SilentFallbackBoundary>
            </div>
          )}
        </>}
        <div className="clip-readout"><span>PETG &nbsp; / &nbsp; 02</span><span>{brief ? `${desk} mm · 2 × Ø${cord}` : "Edit size"}</span></div>
        <div className="clip-views">
          <span>{iso && brief ? "Drag to rotate" : "Section view"} · Fit untested</span>
          {modelReady && brief && <div>
            <button type="button" onClick={() => setSection(!section)} aria-label={section ? "Show 3D model" : "Show section view"}><Scan size={16}/>{section ? "3D" : "2D"}</button>
            {iso && <button type="button" aria-label="Reset camera" onClick={() => setReset(n => n+1)}><RotateCcw size={15}/></button>}
          </div>}
        </div>
      </div>
    </section>
  );
}
