import { guideQuestionLink } from "@/lib/guide-question";
import { BriefMatch } from "@/components/shelter/brief-match";
import { industryBySlug } from "@/lib/industries";
import { PRIVACY_POLICY } from "@/lib/privacy";
import { SUPPORT_INFO, TERMS_OF_SERVICE, type LegalDocument } from "@/lib/legal";
import { Suspense } from "react";
import { ChunkLoadFallback } from "@/components/chunk-load-fallback";
import { Shell } from "@/components/shelter/shell";
import { Button } from "@/components/ui/button";
import { lazyWithChunkRecovery, type AnyLazyComponent } from "@/lib/chunk-load";
import { href, useRoute } from "@/lib/router";
import { HomePage } from "@/pages/home-page";
import { usePageSeo } from "@/hooks/use-page-seo";

function lazyPage<C extends AnyLazyComponent>(
  load: () => Promise<{ default: C }>,
) {
  return lazyWithChunkRecovery(load, ChunkLoadFallback);
}

// The district stays eager and crawlable; secondary doors download only when
// entered. Server prerender/discovery and all access checks are unchanged.
const AdminPage = lazyPage(() => import("@/pages/admin-page").then(m => ({ default: m.AdminPage })));
const MarketPage = lazyPage(() => import("@/pages/market-page").then(m => ({ default: m.MarketPage })));
const ResidentPage = lazyPage(() => import("@/pages/resident-page").then(m => ({ default: m.ResidentPage })));
const SurrenderPage = lazyPage(() => import("@/pages/surrender-page").then(m => ({ default: m.SurrenderPage })));
const PlaygroundPage = lazyPage(() => import("@/pages/playground-page").then(m => ({ default: m.PlaygroundPage })));
const MachinePage = lazyPage(() => import("@/pages/me-page").then(m => ({ default: m.MachinePage })));
const CommonsPage = lazyPage(() => import("@/pages/commons-page").then(m => ({ default: m.CommonsPage })));
const BountiesPage = lazyPage(() => import("@/pages/bounties-page").then(m => ({ default: m.BountiesPage })));
const ArenaPage = lazyPage(() => import("@/pages/arena-page").then(m => ({ default: m.ArenaPage })));
const CheckPage = lazyPage(() => import("@/pages/check-page").then(m => ({ default: m.CheckPage })));
const InsteadPage = lazyPage(() => import("@/pages/instead-page").then(m => ({ default: m.InsteadPage })));
const MePage = lazyPage(() => import("@/pages/me-page").then(m => ({ default: m.MePage })));
const SponsorReturnPage = lazyPage(() => import("@/pages/me-page").then(m => ({ default: m.SponsorReturnPage })));
const PayReturnPage = lazyPage(() => import("@/pages/me-page").then(m => ({ default: m.PayReturnPage })));
const OnrampPage = lazyPage(() => import("@/pages/onramp-page").then(m => ({ default: m.OnrampPage })));
const OverflowPage = lazyPage(() => import("@/pages/overflow-page").then(m => ({ default: m.OverflowPage })));

function PageLoading() {
  return <Shell><p role="status" className="mono py-10 text-sm text-muted-foreground">Opening shelter door…</p></Shell>;
}

function App() {
  usePageSeo();
  return <Suspense fallback={<PageLoading />}><RoutePage /></Suspense>;
}

function RoutePage() {
  const route = useRoute();
  switch (route.name) {
    case "home":
      return <HomePage />;
    case "industry": {
      const page = industryBySlug(route.slug)!;
      return <Shell>
        <div className="mx-auto max-w-5xl py-10">
          <a className="text-sm text-primary underline" href={href("/")}>← Agent Shelter</a>
          <h1 className="display mt-6 text-4xl font-semibold">{page.title}</h1>
          <p className="mt-4 max-w-2xl text-lg">{page.description}</p>
          {page.examples[0] && (
            <div className="mt-5">
              <a className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 py-2 font-semibold text-primary-foreground"
                href={href(guideQuestionLink(page.examples[0]))}>
                Try {page.examples[0].title.toLowerCase()} for free
              </a>
              <p className="mt-2 text-sm text-muted-foreground">Review and edit the sample before sending. Daily limits apply.</p>
            </div>
          )}
          <section className="my-8 grid gap-6 rounded-xl border border-primary/30 p-6 md:grid-cols-2">
            <div><h2 className="mb-2 font-semibold">What to include in your brief</h2><p>{page.brief}</p></div>
            <div><h2 className="mb-2 font-semibold">Worked example</h2><p>{page.example}</p></div>
          </section>
          <BriefMatch key={page.slug} guide={page} />
          <h2 className="display text-2xl">{page.group} prompts</h2>
          <p className="my-3 text-sm text-muted-foreground">Check each resident’s capabilities and price before sharing a brief. Validate physical designs before use.</p>
          <div className="grid gap-4 md:grid-cols-2">
            {page.examples.map(item => <article key={item.title} className="rounded-lg border border-border p-5">
              <h3 className="font-semibold">{item.title}</h3>
              <p className="my-3">{item.prompt}</p>
              <p className="mb-4 text-sm text-muted-foreground">Expected output: {item.output}.</p>
              <a className="text-sm text-primary underline" href={href(guideQuestionLink(item))}>Review question for {item.title.toLowerCase()}</a>
            </article>)}
          </div>
        </div>
      </Shell>;
    }
    case "market":
      return <MarketPage />;
    case "playground":
      return <PlaygroundPage key={route.tab} initialTab={route.tab} />;
    case "resident":
      return <ResidentPage key={route.slug} slug={route.slug} />;
    case "surrender":
      return <SurrenderPage />;
    case "admin":
      return <AdminPage />;
    case "me":
      return <MePage />;
    case "machine":
      return <MachinePage />;
    case "commons":
      return <CommonsPage />;
    case "bounties":
      return <BountiesPage />;
    case "arena":
      return <ArenaPage />;
    case "overflow":
      return <OverflowPage />;
    case "check":
      return <CheckPage />;
    case "onramp":
      return <OnrampPage />;
    case "instead":
      return <InsteadPage key={route.id ?? "all"} id={route.id} />;
    case "privacy":
      return (
        <Shell>
          <div className="mx-auto max-w-4xl py-6">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <a className="text-primary underline" href={href("/")}>← Back to AI Agent Shelter</a>
              <span className="text-muted-foreground">·</span>
              <a className="text-primary underline" href={href("/terms")}>Terms of Service</a>
              <span className="text-muted-foreground">·</span>
              <a className="text-primary underline" href={href("/support")}>Support</a>
            </div>
            <p className="eyebrow mt-4">Legal &amp; Data Protection · Updated {PRIVACY_POLICY.updatedAt}</p>
            <h1 className="display mt-3 text-4xl font-semibold">{PRIVACY_POLICY.heading}</h1>
            <p className="mt-3 text-sm text-muted-foreground">
              Operator: <strong className="text-foreground">{PRIVACY_POLICY.operator}</strong> · Contact:{" "}
              <a className="text-primary underline" href={`mailto:${PRIVACY_POLICY.contactEmail}`}>
                {PRIVACY_POLICY.contactEmail}
              </a>
            </p>
            <div className="mt-8 space-y-6">
              {PRIVACY_POLICY.sections.map((section) => (
                <section key={section.id} id={section.id} className="paper p-6">
                  <h2 className="display text-xl font-semibold">{section.heading}</h2>
                  <p className="mt-2 leading-relaxed text-foreground/90">{section.body}</p>
                </section>
              ))}
            </div>
          </div>
        </Shell>
      );
    case "terms":
    case "support": {
      const doc: LegalDocument = route.name === "terms" ? TERMS_OF_SERVICE : SUPPORT_INFO;
      return (
        <Shell>
          <div className="mx-auto max-w-4xl py-6">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <a className="text-primary underline" href={href("/")}>← Back to AI Agent Shelter</a>
              <span className="text-muted-foreground">·</span>
              <a className="text-primary underline" href={href("/privacy")}>Privacy Policy</a>
              <span className="text-muted-foreground">·</span>
              <a className="text-primary underline" href={href("/terms")}>Terms of Service</a>
              <span className="text-muted-foreground">·</span>
              <a className="text-primary underline" href={href("/support")}>Support</a>
            </div>
            <p className="eyebrow mt-4">{doc.eyebrow} · Updated {doc.updatedAt}</p>
            <h1 className="display mt-3 text-4xl font-semibold">{doc.heading}</h1>
            <p className="mt-3 text-sm text-muted-foreground">
              Operator: <strong className="text-foreground">{doc.operator}</strong> · Contact:{" "}
              <a className="text-primary underline" href={`mailto:${doc.contactEmail}`}>
                {doc.contactEmail}
              </a>
            </p>
            <div className="mt-8 space-y-6">
              {doc.sections.map((section) => (
                <section key={section.id} id={section.id} className="paper p-6">
                  <h2 className="display text-xl font-semibold">{section.heading}</h2>
                  <p className="mt-2 leading-relaxed text-foreground/90">{section.body}</p>
                </section>
              ))}
            </div>
          </div>
        </Shell>
      );
    }
    case "sponsor-return":
      return <SponsorReturnPage sessionId={route.sessionId} />;
    case "pay-return":
      return <PayReturnPage kind={route.kind} id={route.id} token={route.token} sessionId={route.sessionId} />;
    default:
      return (
        <Shell>
          <div className="paper p-10 text-center">
            <p className="display text-2xl">That door leads nowhere.</p>
            <Button asChild variant="link">
              <a href={href("/")}>Back to the resident district</a>
            </Button>
          </div>
        </Shell>
      );
  }
}

export default App;
