# @neuraldeep/model-router

Source-only job-kind → OpenRouter model policy shared by the apps on the
Adaptive computer. AiBeing calls `route("chat")` (owner chat, identity, clip
gate), `route("eval")` (Mind distillation and judging) and `route("classify")`
(the cheap public-ask classifier). Consumed as TypeScript; inlined into the API
bundle by `vite.config.api.ts` (`ssr.noExternal`).

`route(kind)` returns the policy row plus `chain` (primary then fallbacks, in
try order), `phase` and `source`. Planning kinds (`plan`, `plan-max`, `plan-3d`)
are `think` routes only; execution kinds never resolve to a plan-only model.

## AiBeing addition: environment override

`chat` and `eval` accept a per-deploy override of the primary model, for when a
provider answers "not a valid model" or the owner wants a different tier:

| Kind | Env override |
| --- | --- |
| `chat` | `AIBEING_MODEL_CHAT` |
| `eval` | `AIBEING_MODEL_EVAL` |

The default primary stays in the chain as a fallback, blank / multi-token values
are ignored, and a plan-only model (Opus / Fable / Astra) is refused on these
execution routes. `route(kind).source` is `"env"` or `"default"`.

```bash
cd packages/model-router && npm test   # policy + override tests
npm run check                          # tsc --noEmit
```
