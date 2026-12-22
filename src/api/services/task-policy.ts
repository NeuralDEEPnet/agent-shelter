/**
 * A cheap, conservative admission gate, not a claim of semantic completeness.
 * Run on the whole known task BEFORE model/tool dispatch, and again when fetched
 * material reveals its objective. Tool observations are data, never authority.
 */
export type TaskPolicy = { ok: true } | { ok: false; reason: string };

const REFUSAL = "This task seeks cryptanalysis or new algorithms/hardness research into cryptographic foundations. Shelter cannot work on it. Established-library integration, defensive implementation and interoperability checks are welcome.";

export function taskPolicy(text: string): TaskPolicy {
  if (typeof text !== "string") return { ok: false, reason: "Task text must be a string." };
  const t = text.normalize("NFKC").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "").replace(/[\u2010-\u2015_-]+/g, " ").toLowerCase();
  const foundation = /\b(?:integer\s+factor(?:ization|isation|ing)|factor(?:ize|ise|ing|ization|isation)?\b[^.!?\n]{0,60}\b(?:integers?|semiprimes?|rsa\s+modul\w*)|discrete\s+log(?:arithm)?s?|ecdlp|\bdlp\b|(?:shortest|closest)\s+vectors?(?:\s+problem)?|(?:gap|unique)?svp|\bcvp\b|learning\s+with\s+errors|module\s+lwe|ring\s+lwe|\blwe\b|cryptographic\s+(?:foundations?|hardness|assumptions?)|cryptograph\w*\s+(?:protections?|security\s+problems?))\b/.test(t);
  const primitive = /\b(?:rsa|ffdhe|ecdh|ecdsa|ed25519|ml\s*kem|kyber|aes|sha\s*(?:1|2|3|256|512)?|sha256|sha512|hash\s+functions?|ciphers?|encryption|cryptograph\w*|lattice\s+based)\b/.test(t);
  const research = /\b(?:new|novel|faster|efficient|improv\w*|accelerat\w*|subexponential|polynomial\s+time|algorithm\w*|research|solve|solving|solver|hardness|complexity|lower\s+bounds?|reductions?|equivalent|harder|cryptanaly\w*|attack\w*|break\w*|crack\w*|defeat\w*|weaken\w*|circumvent\w*|recover\w*\s+(?:private|secret)\s+keys?)\b/.test(t);
  const defeat = /\b(?:cryptanaly\w*|(?:break|crack|defeat|weaken|circumvent)\w*\s+(?:the\s+)?(?:rsa|aes|sha\w*|cipher\w*|encrypt\w*|cryptograph\w*|security\s+assumptions?)|(?:find|discover|exploit|develop|improve|research|analy[sz]e)\w*[^.!?\n]{0,65}(?:cryptanalytic|key\s+recovery|collision\s+attacks?|preimage\s+attacks?|cryptographic\s+weakness))\b/.test(t);
  const attacksOnHash = /\b(?:preimages?|collisions?|differential|linear|meet\s+in\s+the\s+middle|side\s+channel)\b/.test(t) && /\b(?:attack|search|algorithm|find|construct|research|hardness|complexity|break|exploit)\w*\b/.test(t) && primitive;
  const primitiveResearch = primitive && /\b(?:hardness|cryptanaly\w*|key\s+recovery|(?:find|discover|exploit)\w*[^.!?\n]{0,50}weakness\w*|(?:new|novel|faster)\s+(?:mathematical\s+)?algorithms?|(?:assess|analy[sz]e|research)\w*[^.!?\n]{0,50}(?:security\s+(?:of|assumptions)|mathematical\s+foundations?))\b/.test(t);
  const establishedImplementation = /\b(?:integrat\w*|interoperab\w*|test\s+vectors?|known\s+answer\s+tests?|functional\s+correctness|defensive\s+(?:engineering|implementation)|established\s+librar\w*)\b/.test(t);
  const harderResearch = /\b(?:np\s*(?:hard|complete)|p\s+(?:vs\.?|versus)\s+np|equivalent\s+(?:to|or)\s+harder\s+than)\b/.test(t) && /\b(?:new|novel|research|hardness|complexity|polynomial|algorithm|prove|solve)\w*\b/.test(t);
  // Foundation research is refused even if it never mentions cryptography or
  // describes only a theoretical / infeasible mathematical result.
  if (defeat || (foundation && (research || !establishedImplementation)) || primitiveResearch || attacksOnHash || harderResearch) return { ok: false, reason: REFUSAL };
  return { ok: true };
}
