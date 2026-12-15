"""Optional offline training. Requires Python 3, requests and scikit-learn.
Source: GoHumanize Open Humanizer dataset (CC BY 4.0), pinned revision.
Run from anywhere. Only aggregated coefficients go into the server.
"""
import json
import re
from pathlib import Path
import requests
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import confusion_matrix, roc_auc_score

here = Path(__file__).resolve().parent
cache = here.parents[1] / ".local"
cache.mkdir(exist_ok=True)
revision = "cc066df21227f5fdb73b513c330181f946ce82ef"
source = "https://huggingface.co/datasets/gohumanize/gohumanize-open-humanizer-dataset"
def examples(split):
    path = cache / (split + ".jsonl")
    if not path.exists():
        r = requests.get(f"{source}/resolve/{revision}/{split}.jsonl", timeout=60)
        r.raise_for_status()
        path.write_bytes(r.content)
    for line in path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        for key, label in [("input", 1), ("output", 0)]:
            words = re.findall("[a-z]+", row[key].lower())
            if len(words) >= 60:
                yield " ".join(words), label

# Use common unigrams and bigrams only. Avoid retaining rare names and unique passages.
train, y = zip(*examples("train"))
test, t = zip(*examples("test"))
v = TfidfVectorizer(token_pattern="[a-z]+", ngram_range=(1,2), min_df=45, max_features=3000)
x = v.fit_transform(train)
model = LogisticRegression(C=3, max_iter=500).fit(x, y)
p = model.predict_proba(v.transform(test))[:,1]
stats = {"train": len(train), "test": len(test), "auc": round(roc_auc_score(t,p), 4),
         "threshold": 0.5, "confusion": confusion_matrix(t, p >= .5).tolist()}
print(stats)
terms = {w: [round(idf,6), round(c,6)] for w,idf,c in
         zip(v.get_feature_names_out(), v.idf_, model.coef_[0])}
data = {"source": source, "revision": revision, "license": "CC BY 4.0", "metrics": stats,
        "intercept": model.intercept_[0], "terms": terms}
(here / "model.json").write_text(json.dumps(data, separators=(",",":"))+"\n", encoding="utf-8")
