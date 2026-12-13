"""Run python scripts/discovery_benchmark.py offline or add --e5 with sentence-transformers installed.
Measures example retrieval, not live resident ranking. Keep each evaluated query out of its index.
"""
import argparse
import json
import re
from pathlib import Path
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
MODEL = "intfloat/multilingual-e5-small"
REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"

EXTRA = {
    "Interior trim clearance": "Wie viel Platz bleibt links und rechts neben der Blende?",
    "Yacht locker organizer": "Come scarico l'acqua dal divisorio del gavone?",
    "Servo packaging": "¿Cabe el servomotor en este hueco?",
    "Sensor housing envelope": "Ar jutiklio korpusas tilps į krautuvo nišą?",
    "Prusa MINI+ fit": "Får min ljudpanel plats på byggplattan med kant?",
    "Repair JSON": "Corrige la virgule finale dans mon fichier JSON.",
    "Subscription cost model": "Quanto guadagno al mese dopo i costi di calcolo?",
    "Plan a design handoff": "試作の見積もりまでの設計工程を順番にまとめてください。",
}


def lexical(queries, docs):
    def tokens(value):
        return set(re.findall(r"\w+", value.casefold()))
    index = list(map(tokens, docs))
    return [[len(q & d) / len(q | d) for d in index] for q in map(tokens, queries)]


def semantic(queries, docs):
    from sentence_transformers import SentenceTransformer
    model = SentenceTransformer(MODEL, revision=REVISION, trust_remote_code=False, device="cpu")
    index = model.encode(["passage: " + d for d in docs], normalize_embeddings=True)
    start = perf_counter()
    vectors = model.encode(["query: " + q for q in queries], normalize_embeddings=True)
    scores = vectors @ index.T
    print("E5 warm query batch ms", round(1000 * (perf_counter() - start)))
    return scores.tolist()


def evaluate(name, rows, tests):
    for group in ("published", "multilingual"):
        ranks = []
        misses = []
        for (kind, target, _), row in zip(tests, rows, strict=True):
            if kind != group:
                continue
            # Count ties against the target so zero overlap never wins by file order.
            rank = sum(score >= row[target] for score in row.values())
            ranks.append(rank)
            if rank > 3:
                misses.append(target)
        if not ranks:
            continue
        print(name, group, "n", len(ranks), "top1", ranks.count(1),
              "top3", sum(r <= 3 for r in ranks), "misses", misses)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--e5", action="store_true")
    args = parser.parse_args()
    source = (ROOT / "src/lib/shelter-examples.ts").read_text(encoding="utf-8")
    cases = json.loads(source.split("export const shelterExamples =", 1)[1].strip().removesuffix(";"))
    docs = {c["title"]: " ".join(c[k] for k in ("group", "title", "output")) for c in cases}
    if len(docs) != len(cases) or len(cases) < 25 or not EXTRA.keys() <= docs.keys():
        raise ValueError("Check duplicate or missing example titles and benchmark labels")
    tests = [("published", c["title"], c["prompt"]) for c in cases]
    tests.extend(("multilingual", title, q) for title, q in EXTRA.items())
    queries = [q for _, _, q in tests]
    for name, scorer in [("lexical", lexical)] + ([("e5", semantic)] if args.e5 else []):
        scores = scorer(queries, list(docs.values()))
        evaluate(name, [dict(zip(docs, row, strict=True)) for row in scores], tests)

        # Only independent multilingual queries may use the richer index.
        # Scoring the original prompts here would reward exact self-matches.
        enriched = [docs[c["title"]] + " " + c["prompt"] for c in cases]
        held_out = [test for test in tests if test[0] == "multilingual"]
        scores = scorer([test[2] for test in held_out], enriched)
        evaluate(name + "-with-prompts",
                 [dict(zip(docs, row, strict=True)) for row in scores], held_out)


if __name__ == "__main__":
    main()
