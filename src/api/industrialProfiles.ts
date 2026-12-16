import { z } from "zod";

export const profiles = {
  automotive: {
    group: "Transport design",
    name: "Automotive design",
    envelope: "Vehicle mounting recess",
    review: "Check access, fasteners and cabin temperature separately.",
  },
  marine: {
    group: "Transport design",
    name: "Marine design",
    envelope: "Deck or cabin installation bay",
    review: "Review drainage, corrosion and sealing separately.",
  },
  industrial: {
    group: "Industrial design",
    name: "Industrial design",
    envelope: "Product housing cavity",
    review: "Review tolerances and assembly sequence separately.",
  },
  robotics: {
    group: "Robotics design",
    name: "Robotics design",
    envelope: "Static actuator or sensor bay",
    review: "Static only. Review swept volume and cable travel separately.",
  },
  forklift: {
    group: "Warehouse automation",
    name: "Forklift automation",
    envelope: "Sensor enclosure mounting bay",
    review:
      "Review visibility, moving equipment clearance and functional safety separately.",
  },
};
export const profile = z.enum(profilesKeys());
function profilesKeys() {
  return Object.keys(profiles) as (keyof typeof profiles)[];
}
const dimension = z.number().positive().max(100000);
const box = z.tuple([dimension, dimension, dimension]);
const margin = z.number().nonnegative().max(100000);
export const fitInput = z
  .object({
    partMm: box,
    printerMm: box,
    profile: profile.optional(),
    bayMm: box.optional(),
    marginPerSideMm: z.tuple([margin, margin, margin]).optional(),
  })
  .strict()
  .refine((v) => !v.marginPerSideMm || !!v.bayMm);
export function fitReport(data: z.infer<typeof fitInput>, requestKey: string) {
  const key = data.profile ?? "industrial";
  const clearanceMm = data.printerMm.map((n, i) => n - data.partMm[i]);
  const bayClearanceMm = data.bayMm?.map(
    (bay, i) => {
      const part = data.partMm[i];
      const allowance = 2 * (data.marginPerSideMm?.[i] ?? 0);
      const gap = bay - part - allowance;
      // Cancel subtraction noise at the boundary, preserving real undersize.
      const roundoff = Number.EPSILON * Math.max(bay, part, allowance);
      return allowance > 0 && Math.abs(gap) <= roundoff ? 0 : gap;
    },
  );
  const printerFits = clearanceMm.every((n) => n >= 0);
  const bayFits = bayClearanceMm?.every((n) => n >= 0);
  return {
    scope: "fixed_orientation_bounds_only",
    profile: key,
    ...profiles[key],
    clearanceMm,
    printerFits,
    bayClearanceMm,
    bayFits,
    fits: printerFits && bayFits !== false,
    requestKey,
    testOnly: true,
  };
}

// These are the dimensions before the CAD kernel adds the shell.
export const enclosureInput = z
  .object({
    profile,
    coreMm: z.tuple([
      z.number().min(30).max(300),
      z.number().min(30).max(300),
      z.number().min(12).max(200),
    ]),
    printerMm: box,
    bayMm: box.optional(),
    marginPerSideMm: z.tuple([margin, margin, margin]).optional(),
    preset: z.enum(["ren", "maya", "kai", "nova", "zola"]).optional(),
  })
  .strict()
  .refine((v) => !v.marginPerSideMm || !!v.bayMm);
