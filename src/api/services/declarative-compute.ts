/** Finite, trusted operations, NOT a JavaScript evaluator or regex sandbox. */
export const MAX_COMPUTE_INPUT_CHARS = 12_000;
export const MAX_COMPUTE_OUTPUT_CHARS = 4_000;

export type ComputeResult = { ok: boolean; result: string; logs: string[]; error?: string; durationMs: number };
export type RegexPreset = "rfc_slug" | "handle" | "digits";

const PRESET_PATTERNS: Record<RegexPreset, string[]> = {
  rfc_slug: ["^[a-z0-9]+(?:-[a-z0-9]+)*$", "^[a-z0-9]+(-[a-z0-9]+)*$"],
  handle: ["^[A-Za-z][A-Za-z0-9_-]{2,31}$", "^[a-zA-Z][a-zA-Z0-9_-]{2,31}$"],
  digits: ["^\\d+$", "^[0-9]+$"],
};

/** An audited finite set of literal regexes. No pattern supplied by an LLM is compiled. */
export function testRegexPreset(preset: RegexPreset, sample: string, insensitive = false): boolean {
  // JS `$` also matches before a trailing newline. These presets mean the
  // complete identifier, so line terminators must be explicitly rejected.
  if (/[\r\n\u2028\u2029]/.test(sample)) return false;
  if (preset === "rfc_slug") return insensitive
    ? /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(sample)
    : /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(sample);
  if (preset === "handle") return /^[A-Za-z][A-Za-z0-9_-]{2,31}$/.test(sample);
  return /^[0-9]+$/.test(sample);
}

export function approvedRegexPattern(pattern: string): RegexPreset | null {
  for (const [preset, patterns] of Object.entries(PRESET_PATTERNS)) if (patterns.includes(pattern)) return preset as RegexPreset;
  return null;
}

/** Retains the existing utility tool's input shape but fails closed for arbitrary regexes. */
export function boundedRegexTest(args: Record<string, unknown>): Record<string, unknown> {
  if (typeof args.pattern !== "string" || args.pattern.length > 300) return { ok: false, error: "A supported pattern is required." };
  const flags = args.flags ?? "";
  if (typeof flags !== "string" || !/^(?:i|u|iu|ui)?$/.test(flags)) return { ok: false, error: "Only i and u flags are supported for audited full-string patterns." };
  if (!Array.isArray(args.samples) || args.samples.length > 10 || args.samples.some(s => typeof s !== "string" || s.length > 500)) return { ok: false, error: "Supply at most 10 strings of at most 500 characters." };

  const insensitive = flags.includes("i");
  const preset = approvedRegexPattern(args.pattern);
  if (preset) {
    return {
      ok: true,
      pattern: args.pattern,
      flags,
      engine: "audited-literal-presets",
      results: args.samples.map((input: string) => {
        const matched = testRegexPreset(preset, input, insensitive);
        return { input, matched, match: matched ? input : null, index: matched ? 0 : null, groups: preset === "rfc_slug" && args.pattern === PRESET_PATTERNS.rfc_slug[1] && matched ? [input.includes("-") ? `-${input.split("-").at(-1)}` : undefined] : [], namedGroups: null };
      }),
    };
  }

  // Exact anchored alphanumeric literals (e.g. "^fit$") need zero regex compilation and run in O(n).
  const exactLiteral = /^\^([A-Za-z0-9 _-]+)\$$/.exec(args.pattern);
  if (exactLiteral) {
    const target = insensitive ? exactLiteral[1]!.toLowerCase() : exactLiteral[1]!;
    return {
      ok: true,
      pattern: args.pattern,
      flags,
      engine: "exact-anchored-literal",
      results: args.samples.map((input: string) => {
        const matched = !/[\r\n\u2028\u2029]/.test(input) && (insensitive ? input.toLowerCase() === target : input === target);
        return { input, matched, match: matched ? input : null, index: matched ? 0 : null, groups: [], namedGroups: null };
      }),
    };
  }

  return { ok: false, error: "Arbitrary regex execution is disabled: no verified linear-time regex engine is installed. Supported audited patterns only.", supportedPatterns: PRESET_PATTERNS };
}

function finite(value: unknown, name: string, max = 1e12): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > max) throw new Error(`${name} must be a finite number within ±${max}.`);
  return value;
}

function integer(value: unknown, name: string, max = 100_000_000): number {
  const n = finite(value, name, max);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer.`);
  return n;
}

export function executeDeclarativeCompute(raw: unknown): ComputeResult {
  const started = Date.now();
  const fail = (error: string): ComputeResult => ({ ok: false, result: "", logs: [], error, durationMs: Date.now() - started });
  let input: Record<string, unknown>;
  try {
    const json = typeof raw === "string" ? raw : JSON.stringify(raw);
    if (!json || json.length > MAX_COMPUTE_INPUT_CHARS) return fail(`Input must be JSON within ${MAX_COMPUTE_INPUT_CHARS} characters.`);
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("Input must be a JSON object naming a supported op, never executable code.");
    input = parsed as Record<string, unknown>;
  } catch {
    return fail("JavaScript execution is disabled. Supply a JSON object with op: word_count, arithmetic, fee_table or regex_suite.");
  }
  try {
    let result: unknown;
    switch (input.op) {
      case "word_count": {
        if (typeof input.text !== "string" || input.text.length > 10_000) throw new Error("text must be a string within 10000 characters.");
        result = { words: input.text.trim() ? input.text.trim().split(/\s+/u).length : 0, characters: [...input.text].length, convention: "whitespace-delimited words" };
        break;
      }
      case "arithmetic": {
        if (!Array.isArray(input.values) || input.values.length < 1 || input.values.length > 50) throw new Error("values must contain 1–50 finite numbers.");
        const values = input.values.map((v, i) => finite(v, `values[${i}]`));
        let value: number;
        switch (input.operator) {
          case "add": value = values.reduce((a, b) => a + b, 0); break;
          case "subtract": value = values.slice(1).reduce((a, b) => a - b, values[0]); break;
          case "multiply": value = values.reduce((a, b) => a * b, 1); break;
          case "divide":
            if (values.slice(1).some(v => v === 0)) throw new Error("Division by zero is refused.");
            value = values.slice(1).reduce((a, b) => a / b, values[0]); break;
          case "min": value = Math.min(...values); break;
          case "max": value = Math.max(...values); break;
          default: throw new Error("operator must be add, subtract, multiply, divide, min or max.");
        }
        if (!Number.isFinite(value)) throw new Error("The result is not a finite number.");
        result = { operator: input.operator, values, value, precision: "IEEE-754 binary64; not an exact-money ledger operation" };
        break;
      }
      case "fee_table": {
        if (!Array.isArray(input.amountsCents) || input.amountsCents.length < 1 || input.amountsCents.length > 12) throw new Error("amountsCents must contain 1–12 integer values.");
        const percentBps = integer(input.percentBps, "percentBps", 10000);
        const fixedCents = integer(input.fixedCents, "fixedCents");
        const amounts = input.amountsCents.map((v, i) => integer(v, `amountsCents[${i}]`));
        result = { assumptions: { percentBps, fixedCents, rounding: "nearest-cent; halves rounded up", source: "caller-supplied fee assumptions, NOT verified current processor pricing" }, rows: amounts.map(grossCents => {
          const feeCents = Math.floor((grossCents * percentBps + 5000) / 10000) + fixedCents;
          return { grossCents, feeCents, netCents: grossCents - feeCents, effectiveFeePct: grossCents > 0 ? Math.round(feeCents * 10000 / grossCents) / 100 : null };
        }) };
        break;
      }
      case "regex_suite": {
        if (input.preset !== "rfc_slug" && input.preset !== "handle" && input.preset !== "digits") throw new Error("preset must be rfc_slug, handle or digits. Arbitrary regex execution is disabled.");
        if (!Array.isArray(input.samples) || input.samples.length > 10 || input.samples.some(s => typeof s !== "string" || s.length > 500)) throw new Error("Supply at most 10 strings within 500 characters each.");
        result = { preset: input.preset, pattern: PRESET_PATTERNS[input.preset][0], engine: "audited-literal-presets", samples: input.samples.map((text: string) => ({ text, matched: testRegexPreset(input.preset as RegexPreset, text) })) };
        break;
      }
      default: return fail("Unknown op. Available: word_count, arithmetic, fee_table, regex_suite. JavaScript and arbitrary regex execution are disabled.");
    }
    const encoded = JSON.stringify(result);
    if (encoded.length > MAX_COMPUTE_OUTPUT_CHARS) return fail("Output exceeds the evidence size limit; reduce the number or length of samples.");
    return { ok: true, result: encoded, logs: [], durationMs: Date.now() - started };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Invalid declarative compute input.");
  }
}
