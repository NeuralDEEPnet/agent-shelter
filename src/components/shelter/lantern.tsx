import { cn } from "@/lib/utils";

export function Lantern({ className, lit = true }: { className?: string; lit?: boolean }) {
  return (
    <svg viewBox="0 0 32 40" className={cn("h-8 w-auto", className)} aria-hidden="true" shapeRendering="crispEdges">
      <path d="M14 0H18V4H22V8H26V12H30V28H26V32H22V36H18V40H14V36H10V32H6V28H2V12H6V8H10V4H14ZM14 6V10H10V14H6V26H10V30H14V34H18V30H22V26H26V14H22V10H18V6Z" fill="currentColor" />
      <path d="M14 12H18V28H14ZM10 16H22V20H10Z" className={lit ? "fill-[var(--glow)]" : "fill-muted"} />
    </svg>
  );
}
