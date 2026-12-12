"""Offline comparison. The held-out captions are never supplied to the trainer."""
import csv
import json
import random
import sys
import time
from pathlib import Path

HERE = Path(__file__).parent
LABELS = {"A": "calendar", "B": "provider", "C": "other"}
PROMPT = (
    "Classify the owner's caption for an attached event flyer. "
    "A = Calendar review only or scheduling this image. "
    "B = actual provider booking, tickets, sign-up or registration, including mixed requests. "
    "C = everything else including questions about possibilities, negations and quotes. "
    "Answer A, B or C. Caption: "
)
# Training stems use distinct subjects and paraphrases from the challenge set.
STEMS = {
    "A": ["Put {x} onto my calendar", "Schedule this event", "Add {x} in my calendar",
          "Create a meeting for {x}", "Copy {x} to my calendar", "Save {x} on my calendar",
          "Make a calendar entry for {x}", "Schedule it for me"],
    "B": ["Reserve two spots at {x}", "Sign me up for {x}", "Purchase a ticket for {x}",
          "Register for {x}", "Book {x} for three people", "I would like you to reserve {x}",
          "Add {x} to my calendar and get me a ticket", "RSVP for {x}"],
    "C": ["Tell me about {x}", "When does {x} begin?", "Don't register me for {x}",
          "What happens if we reserve {x}?", "Do we need tickets for {x}?", "Is {x} free?",
          "They asked me to book {x}", "Read the details of {x}"],
}
SUBJECTS = ["the ceramics lab", "the rowing lesson", "Thursday's recital", "the jazz night",
            "the drawing circle", "the chess match", "the coding meetup", "the garden tour"]


def samples():
    rng = random.Random(711)
    for label, templates in STEMS.items():
        for template in templates:
            for subject in SUBJECTS:
                lead = rng.choice(["", "Please ", "Hey, ", ""])
                yield lead + template.format(x=subject), label


def main():
    mode, directory = sys.argv[1:3]
    output = Path(directory)
    output.mkdir(parents=True, exist_ok=True)
    with (HERE / "attachment-cases.tsv").open() as stream:
        cases = list(csv.DictReader(stream, delimiter="\t"))
    if mode == "prepare":
        from sklearn.pipeline import make_pipeline
        from sklearn.feature_extraction.text import TfidfVectorizer
        from sklearn.linear_model import LogisticRegression
        seen = {c["request"].casefold() for c in cases}
        data = sorted(set((s, y) for s, y in samples() if s.casefold() not in seen))
        random.Random(12).shuffle(data)
        train, valid = data[18:], data[:18]
        for name, entries in [("train", train), ("valid", valid)]:
            with (output / (name + ".jsonl")).open("w") as stream:
                for caption, letter in entries:
                    print(json.dumps({"prompt": PROMPT + caption, "completion": letter}), file=stream)
        model = make_pipeline(TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5)),
                              LogisticRegression(C=8, max_iter=500))
        model.fit(*zip(*train))
        print(f"{len(train)} train, {len(valid)} validation")
        def classify(caption):
            probabilities = model.predict_proba([caption])[0]
            return model.classes_[probabilities.argmax()], float(probabilities.max())
    else:
        import mlx.core as mx
        from mlx_lm import load
        if mode not in ("base", "adapter"):
            raise ValueError("expected prepare, base, or adapter")
        model, tokenizer = load(sys.argv[3], adapter_path=str(output / "adapter") if mode == "adapter" else None)
        tokens = [tokenizer.encode(k, add_special_tokens=False) for k in LABELS]
        assert all(len(t) == 1 for t in tokens)
        def classify(caption):
            prompt = tokenizer.apply_chat_template([{"role": "user", "content": PROMPT + caption}],
                                                   add_generation_prompt=True, return_dict=False)
            scores = model(mx.array([prompt]))[0, -1, [t[0] for t in tokens]]
            probabilities = mx.softmax(scores.astype(mx.float32)).tolist()
            return list(LABELS)[probabilities.index(max(probabilities))], max(probabilities)

    for row in cases:
        start = time.perf_counter()
        code, score = classify(row["request"])
        row.update(prediction=LABELS[code], confidence=score, ms=round(1000 * (time.perf_counter()-start), 1))
    for split in ["dev", "test"]:
        rows = [r for r in cases if r["split"] == split]
        print(mode, split, "correct", sum(r["prediction"] == r["intent"] for r in rows), "/", len(rows))
    (output / (mode + ".json")).write_text(json.dumps(cases, indent=2))


if __name__ == "__main__":
    main()
