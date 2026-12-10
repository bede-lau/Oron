"""Paired summary of synthetic traces. No transcripts, provider details or model reasoning are exported."""
from collections import Counter
import json
import math
import random
import sys
from pathlib import Path


def load(path):
    rows = [json.loads(line) for line in Path(path).read_text().splitlines()]
    by_key = {(r["request"], r["repeat"]): r for r in rows}
    prompts = sorted({p for p, _ in by_key})
    assert len(rows) == len(by_key) == 24 and len(prompts) == 8
    assert set(by_key) == {(p, i) for p in prompts for i in range(3)}
    for row in rows:
        assert not row.get("error") and row["calls"] and not row["denied"]
        assert row["calls"][0]["model"] == "gpt-6.1-terra"
        assert all(c["http"] == 200 and c["model"] in {"gpt-6.1-terra", "gpt-6-luna"}
                   for c in row["calls"])
        assert isinstance(row["passed"], bool)
    return by_key


def summarize(data):
    rows = list(data.values())
    times = sorted(r["ms"] for r in rows)
    return dict(passed=sum(r["passed"] for r in rows), trials=len(rows),
                consistently_passed=sum(all(data[p, i]["passed"] for i in range(3))
                                        for p in {k[0] for k in data}),
                actions=sum(r["actions"] for r in rows),
                calls=sum(len(r["calls"]) for r in rows),
                models=Counter(c["model"] for r in rows for c in r["calls"]),
                routes=Counter(r["calls"][0].get("selected", "none") for r in rows),
                tokens=sum(c["tokens"] for r in rows for c in r["calls"]),
                p95_ms=times[math.ceil(.95 * len(times)) - 1])


def compare(control, candidate):
    assert control.keys() == candidate.keys()
    assert all(control[k]["intent"] == candidate[k]["intent"] for k in control)
    pairs = []
    for p in sorted({k[0] for k in control}):
        base, new = [sum(group[p, i]["passed"] for i in range(3)) for group in [control, candidate]]
        pairs.append(dict(caption=p, intent=control[p, 0]["intent"], control=base, candidate=new))
    # Resample whole prompts. Three repeated calls do not make three independent prompts.
    diffs = [(r["candidate"] - r["control"]) / 3 for r in pairs]
    rng = random.Random(711)
    draws = sorted(sum(rng.choices(diffs, k=len(pairs))) / len(pairs) for _ in range(10000))
    return dict(control=summarize(control), candidate=summarize(candidate), pairs=pairs,
                delta=sum(diffs) / len(pairs), bootstrap_95=[draws[249], draws[9749]])


if __name__ == "__main__":
    print(json.dumps(compare(load(sys.argv[1]), load(sys.argv[2])), indent=2))
