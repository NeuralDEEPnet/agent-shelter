"""Compare first resident suggestions on the same within-guide candidates."""
import json
import sys
from discovery_benchmark import semantic

rows = json.load(sys.stdin)
groups = sorted({row["group"] for row in rows})
assert len(groups) == 5 and len(rows) == 40
docs = list(dict.fromkeys(doc["text"] for row in rows for doc in row["docs"]))
scores = semantic([row["query"] for row in rows], docs)
for row, values in zip(rows, scores, strict=True):
    index = dict(zip(docs, values, strict=True))
    row["semantic"] = max(row["docs"], key=lambda d: index[d["text"]])["path"]
    row["confidence"] = max(index[d["text"]] for d in row["docs"])
    row["fallback"] = row["baseline"] or row["semantic"]
controls = [r for r in rows if r["target"] is None]
rows = [r for r in rows if r["target"] is not None]
assert len(controls) == len(rows) == 20
for group in [*groups, "Overall"]:
    subset = [r for r in rows if group == "Overall" or r["group"] == group]
    print(group, len(subset), {key: sum(r[key] == r["target"] for r in subset)
                              for key in ["baseline", "semantic", "fallback"]},
          "abstentions", sum(r["baseline"] is None for r in subset))

# Exploratory only. Do not select or ship a threshold from this small sample.
for cutoff in [0, 0.80, 0.84, 0.88, 0.92, 0.96]:
    def suggest(row):
        return row["baseline"] or (row["semantic"] if row["confidence"] >= cutoff else None)
    print("cutoff", cutoff, "correct", sum(suggest(r) == r["target"] for r in rows),
          "unrelated suggestions", sum(bool(suggest(r)) for r in controls), "of", len(controls))
