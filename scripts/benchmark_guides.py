"""Compare first resident suggestions on the same within-guide candidates."""
import json
import sys
from discovery_benchmark import semantic

rows = json.load(sys.stdin)
groups = sorted({row["group"] for row in rows})
assert len(groups) == 5 and len(rows) == 20
docs = list(dict.fromkeys(doc["text"] for row in rows for doc in row["docs"]))
scores = semantic([row["query"] for row in rows], docs)
for row, values in zip(rows, scores, strict=True):
    index = dict(zip(docs, values, strict=True))
    row["semantic"] = max(row["docs"], key=lambda d: index[d["text"]])["path"]
    row["fallback"] = row["baseline"] or row["semantic"]
for group in [*groups, "Overall"]:
    subset = [r for r in rows if group == "Overall" or r["group"] == group]
    print(group, len(subset), {key: sum(r[key] == r["target"] for r in subset)
                              for key in ["baseline", "semantic", "fallback"]},
          "abstentions", sum(r["baseline"] is None for r in subset))
