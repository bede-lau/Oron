"""CPU-only, three-action DPO experiment. Reuse the frozen TF-IDF reference."""
import csv
import json
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

from controller import HERE, LABELS, PROMPT

out = Path(sys.argv[1])
train = [json.loads(line) for line in (out / "train.jsonl").read_text().splitlines()]
with (HERE / "attachment-cases.tsv").open() as stream:
    cases = list(csv.DictReader(stream, delimiter="\t"))
captions = [r["prompt"].removeprefix(PROMPT) for r in train]
assert set(c.casefold() for c in captions).isdisjoint(c["request"].casefold() for c in cases)
vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5))
x = vectorizer.fit_transform(captions)
ref = LogisticRegression(C=8, max_iter=500).fit(x, [row["completion"] for row in train])
assert list(ref.classes_) == list(LABELS)
targets = np.array([list(LABELS).index(row["completion"]) for row in train])
# Each training label beats either alternative. These are synthetic preferences.
pos = np.repeat(targets, 2)
neg = np.array([k for y in targets for k in range(3) if k != y])
pairs = x[np.repeat(np.arange(len(train)), 2)]
sign = np.eye(3)[pos] - np.eye(3)[neg]
# pi = softmax(frozen_reference_logits + x @ delta). Pairwise log-ratio
# subtraction cancels the reference and both log normalizers exactly.
def objective(flat):
    delta = flat.reshape(x.shape[1], 3)
    margin = ((pairs @ delta) * sign).sum(axis=1)  # beta = 1
    loss = np.logaddexp(0, -margin).sum() + 0.5 * flat.dot(flat)
    grad = pairs.T @ (-expit(-margin)[:, None] * sign)
    return loss, grad.ravel() + flat

result = minimize(objective, np.zeros(x.shape[1] * 3), jac=True, method="L-BFGS-B")
assert result.success
test = vectorizer.transform([row["request"] for row in cases])
logits = ref.decision_function(test) + test @ result.x.reshape(x.shape[1], 3)
for row, pred in zip(cases, logits.argmax(axis=1)):
    row["prediction"] = LABELS[ref.classes_[pred]]
print("pairs", len(pos), "loss", round(len(pos)*np.log(2), 2), "->", round(result.fun, 2))
for split in ["dev", "test"]:
    rows = [r for r in cases if r["split"] == split]
    print(split, sum(r["prediction"] == r["intent"] for r in rows), "/", len(rows))
(out / "preference.json").write_text(json.dumps(cases, indent=2))
