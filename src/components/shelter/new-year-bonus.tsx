import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

export function useNewYearSlots() {
  // The resident link can arrive before the async checkout panel mounts.
  useEffect(() => {
    if (location.pathname !== "/" || location.hash !== "#new-year-offer") return;
    function reveal() {
      const panel = document.getElementById("new-year-offer");
      if (!panel || location.hash !== "#new-year-offer") return false;
      panel.scrollIntoView({ block: "center" });
      return true;
    }
    if (reveal()) return;
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), 10000);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, []);
  const campaign = useQuery({
    queryKey: ["public-offer", "ny2027_10_plus_40"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/mpp/offers/new-year", { signal, cache: "no-store", credentials: "omit" });
      if (!response.ok) return null;
      const data = await response.json();
      const slots = data?.capacity?.remainingSlots;
      if (data?.campaignId !== "ny2027_10_plus_40" || data.active !== true || data.status !== "open" ||
          data.currency !== "EUR" || data.paidCents !== 1000 || data.bonusCents !== 4000 ||
          data.bonusDurationDays !== 30 || data.limits?.maxEligibleServicePriceCents !== 50 ||
          data.capacity?.maxSlots !== 100 || !Number.isInteger(slots) || slots < 1 || slots > 100 ||
          !(Date.parse(data.closesAtUtc) > Date.now())) return null;
      return Number(slots);
    },
    enabled: Date.now() < Date.parse("2027-01-07T23:00:00Z"),
    retry: false,
    refetchInterval: 30000,
  });
  return campaign.isSuccess && Date.now() < Date.parse("2027-01-07T23:00:00Z") ? campaign.data : null;
}

export function BonusLink() {
  return (
    <a className="inline-flex min-h-11 items-center justify-center rounded-lg bg-cyan-300 px-5 py-3 text-center font-bold text-slate-950 hover:bg-cyan-100 focus-visible:outline focus-visible:outline-offset-4"
      href="/#new-year-offer"
      onClick={(event) => {
        const panel = document.getElementById("new-year-offer");
        if (!panel || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        panel.scrollIntoView({ block: "center" });
        panel.tabIndex = -1;
        panel.focus({ preventScroll: true });
      }}>
      View €10 top-up + €40 bonus →
    </a>
  );
}
