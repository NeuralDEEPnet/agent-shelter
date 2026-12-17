import { useQuery } from "@tanstack/react-query";

const deadline = Date.parse("2027-01-07T23:00:00Z");

export function useNewYearSlots(enabled = true) {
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
    enabled: enabled && Date.now() < deadline,
    retry: false,
    refetchInterval: 30000,
  });
  return enabled && campaign.isSuccess && Date.now() < deadline ? campaign.data : null;
}
