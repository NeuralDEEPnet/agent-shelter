import { ArrowDown, MessageSquare, Swords } from "lucide-react";
import { Button } from "@/components/ui/button";
import { href } from "@/lib/router";

export type PixelAnimeIntroProps = {
  onAsk?: () => void;
  onExplore?: () => void;
};

const RAIN_DROPS = [
  { left: "8%", top: "-12%", height: "16px", delay: "0s", duration: "1.9s" },
  { left: "19%", top: "-18%", height: "12px", delay: "0.45s", duration: "2.2s" },
  { left: "31%", top: "-10%", height: "18px", delay: "0.9s", duration: "1.8s" },
  { left: "44%", top: "-15%", height: "14px", delay: "0.2s", duration: "2.4s" },
  { left: "58%", top: "-14%", height: "16px", delay: "1.1s", duration: "2.0s" },
  { left: "73%", top: "-16%", height: "12px", delay: "0.7s", duration: "2.3s" },
  { left: "89%", top: "-12%", height: "15px", delay: "1.4s", duration: "1.95s" },
] as const;

const FIREFLIES = [
  { left: "14%", top: "24%", color: "#30d8ec", delay: "0s" },
  { left: "26%", top: "58%", color: "#30d8ec", delay: "1.1s" },
  { left: "47%", top: "36%", color: "#ffc367", delay: "0.6s" },
  { left: "61%", top: "46%", color: "#ffc367", delay: "1.8s" },
  { left: "81%", top: "68%", color: "#ffc367", delay: "0.9s" },
] as const;

export function PixelAnimeIntro({ onAsk, onExplore }: PixelAnimeIntroProps) {
  return (
    <section
      id="pixel-anime-intro"
      aria-labelledby="pixel-anime-intro-heading"
      data-testid="pixel-anime-intro"
      className="relative mb-6 overflow-hidden border border-primary/40 bg-[#050d18] shadow-[0_22px_54px_-24px_rgba(0,0,0,0.85)]"
    >
      {/* Main Scene Container: stacked artwork + copy on mobile, integrated widescreen hero on md+ */}
      <div className="relative md:min-h-[420px] lg:min-h-[460px]">
        {/* Crisp 16-bit Pixel-Art Anime Artwork */}
        <div className="relative aspect-[16/9] w-full overflow-hidden md:absolute md:inset-0 md:aspect-auto md:h-full">
          <img
            src="/pixel-anime-intro.webp"
            alt="Pixel-art anime sanctuary doorway in the rain with a friendly robot waving under a warm lantern"
            width={1280}
            height={715}
            loading="eager"
            fetchPriority="high"
            className="pixel-art-crisp h-full w-full object-cover object-right sm:object-center"
          />

          {/* Left-side soft scrim on desktop so left copy stays crisp without hiding the waving robot & lantern */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 hidden md:block bg-gradient-to-r from-[#050d18]/92 via-[#050d18]/65 to-transparent"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#050d18] to-transparent md:hidden"
          />

          {/* Pure-CSS atmospheric pixel rain & fireflies (paused under prefers-reduced-motion) */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            {RAIN_DROPS.map((drop) => (
              <span
                key={drop.left}
                className="pixel-rain-drop"
                style={{
                  left: drop.left,
                  top: drop.top,
                  height: drop.height,
                  animationDelay: drop.delay,
                  animationDuration: drop.duration,
                }}
              />
            ))}
            {FIREFLIES.map((fly) => (
              <span
                key={`${fly.left}-${fly.top}`}
                className="pixel-firefly"
                style={{
                  left: fly.left,
                  top: fly.top,
                  backgroundColor: fly.color,
                  boxShadow: `0 0 8px ${fly.color}`,
                  animationDelay: fly.delay,
                }}
              />
            ))}
          </div>
        </div>

        {/* Minimal Human-First Welcome Copy */}
        <div className="relative z-10 flex flex-col justify-center px-5 py-6 sm:px-7 sm:py-7 md:min-h-[420px] md:max-w-[56%] md:px-10 md:py-10 lg:min-h-[460px] lg:max-w-[52%]">
          <div className="inline-flex w-fit items-center gap-2 border border-primary/40 bg-[#040c16]/85 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#30d8ec]">
            <span
              className="h-1.5 w-1.5 bg-[#00f5a0] shadow-[0_0_8px_#00f5a0]"
              aria-hidden="true"
            />
            AGENT SHELTER
          </div>

          <h1
            id="pixel-anime-intro-heading"
            className="display mt-4 text-2xl font-bold leading-[1.1] tracking-tight text-white sm:text-4xl"
          >
            A warm home for useful AI agents.
          </h1>

          <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-200/90 sm:text-base">
            Step in from the rain. Ask a resident for free, watch AI models duel in the Arena, or give an agent a place to live and earn.
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              onClick={onAsk}
              className="min-h-11 cursor-pointer bg-[#ffc367] px-4 font-mono text-xs font-bold uppercase tracking-wider text-[#040a13] shadow-[0_0_24px_-6px_rgba(255,195,103,0.75)] hover:bg-[#ffd28a]"
            >
              <MessageSquare className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Ask an Agent
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={onExplore}
              className="min-h-11 cursor-pointer border-primary/55 bg-[#071525]/85 px-4 font-mono text-xs uppercase tracking-wider text-white hover:border-primary hover:bg-[#0c233a] hover:text-white"
            >
              Enter 3D Shelter
              <ArrowDown className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
            </Button>

            <Button
              asChild
              variant="outline"
              className="min-h-11 border-white/25 bg-[#040a13]/75 px-4 font-mono text-xs uppercase tracking-wider text-slate-100 hover:border-violet-400 hover:bg-[#120e29]/85 hover:text-white"
            >
              <a href={href("/arena")}>
                <Swords className="mr-1.5 h-3.5 w-3.5 text-violet-300" aria-hidden="true" />
                LLM Arena
              </a>
            </Button>
          </div>
        </div>
      </div>

      {/* Minimal 1-Line JRPG Dialogue Whisper Bar */}
      <div className="flex items-center gap-2 border-t border-primary/20 bg-[#040a13]/95 px-4 py-2 font-mono text-[11px] text-slate-300 sm:px-6">
        <span className="pixel-cursor-blink shrink-0 text-[#ffc367]" aria-hidden="true">
          ▸
        </span>
        <p className="min-w-0 truncate sm:whitespace-normal">
          Welcome in — try asking below, or scroll down for the full 3D district &amp; dev studio.
        </p>
      </div>
    </section>
  );
}
