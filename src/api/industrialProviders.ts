import { z } from "zod";
import { createMcpClient } from "./services/mcpClient";
import { publicHttpsFetch } from "./services/public-https";
import { enclosureInput, fitReport, profiles } from "./industrialProfiles";

const code = `const w=Param.number("Width",80,{min:30,max:300,unit:"mm"});
const d=Param.number("Depth",55,{min:30,max:300,unit:"mm"});
const h=Param.number("Height",28,{min:12,max:200,unit:"mm"});
return roundedRect(w,d,5).extrude(h).shell(2.4);`;
const endpoints = {
  cad: "https://3dj-neuraldeepnet.on.adaptive.ai/api/mcp",
  brief: "https://sketchmonkey-neuraldeepnet.on.adaptive.ai/api/mcp",
};
type Operation = keyof typeof endpoints;
export type Provider = (
  operation: Operation,
  args: Record<string, unknown>,
) => Promise<unknown>;

export function configuredProvider(): Provider | undefined {
  if (process.env.INDUSTRIAL_ENABLE_PROVIDERS !== "true") return;
  return async (operation, args) => {
    const endpoint = endpoints[operation];
    const token =
      operation === "cad"
        ? process.env.INDUSTRIAL_3DJ_TOKEN
        : process.env.INDUSTRIAL_SKETCH_TOKEN;
    const client = createMcpClient(endpoint, {
      fetch: async (url, init) => {
        if (url !== endpoint) throw Error("Unexpected provider");
        const headers = new Headers(init.headers);
        if (token) headers.set("authorization", "Bearer " + token);
        return publicHttpsFetch(url, { ...init, headers });
      },
    });
    await client.initialize();
    return client.callStructured(
      operation === "cad" ? "cad_validate_script" : "enhance_prompt",
      args,
    );
  };
}
const length = z.number().positive().max(1000);
const build = z.object({
  valid: z.literal(true),
  syntaxValid: z.literal(true),
  buildValidation: z.object({
    state: z.literal("passed"),
    printCheckSummary: z.object({ closed: z.literal(true), minWallMm: length }),
  }),
  measuredGeometry: z.object({
    bodyCount: z.literal(1),
    sizeMm: z.tuple([length, length, length]),
    volumeMm3: z.number().positive(),
    effectiveParams: z.object({ Width: length, Depth: length, Height: length }),
  }),
});
const brief = z.object({ enhancedPrompt: z.string().trim().min(1).max(6000) });
export async function enclosureJob(
  data: z.infer<typeof enclosureInput>,
  requestKey: string,
  provider: Provider,
) {
  const {
    coreMm: [Width, Depth, Height],
    profile,
    preset,
    printerMm,
    bayMm,
    marginPerSideMm,
  } = data;
  const parameters = { Width, Depth, Height };
  const result = build.parse(
    await provider("cad", { code, parameters, preview: false }),
  );
  const { sizeMm, volumeMm3, effectiveParams } = result.measuredGeometry;
  if (
    effectiveParams.Width !== Width ||
    effectiveParams.Depth !== Depth ||
    effectiveParams.Height !== Height
  )
    throw Error("Wrong CAD parameters");
  const fit = fitReport(
    { partMm: sizeMm, profile, printerMm, bayMm, marginPerSideMm },
    requestKey,
  );
  const prompt =
    profiles[profile].name +
    " study of an open-top electronics enclosure, " +
    sizeMm.join(" x ") +
    " mm, radiused corners, understated white PETG and a fine perimeter accent.";
  // Never forward customer instructions, machine credentials or CAD code to the creative provider.
  const enhancedPrompt = preset
    ? brief.parse(await provider("brief", { prompt, preset })).enhancedPrompt
    : undefined;
  return {
    ...fit,
    cad: {
      provider: "3DJ",
      code,
      parameters,
      sizeMm,
      volumeMm3,
      minWallMm: result.buildValidation.printCheckSummary.minWallMm,
      closed: true,
    },
    designBrief: enhancedPrompt
      ? { provider: "SketchMonkey", preset, enhancedPrompt }
      : undefined,
  };
}
