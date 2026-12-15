# How the application feedback works

The site sends a single written answer to the authenticated LSReborn API after the author pauses for 800 ms. The response is advisory. No answer is sent to a search engine, model API or public dataset. When the player submits a written form, the API recomputes the report from the validated answers and stores it alongside the application. The staff view reads that snapshot. A missing report on an older record is not a zero score.

## Matching text

The source index covers the LSReborn rulebook and three public RP rulebooks. [Vega City](https://www.vegacity.in/rules), [CMG](https://www.cmgstudios.net/rules.html) and [KFCRP](https://www.kfcrp.com/guides/server-rules.html) were indexed on 15 December 2026. The Horizon request failed certificate validation and its content was excluded. The offline index contains SHA-256 prefixes for consecutive eight-word phrases, grouped by source. It does not store the external pages verbatim.

The percentage represents the fraction of normalized answer words covered by at least one exact eight-word match. Overlapping phrases and multiple sources count once in the total. Individual source counts may overlap. Quotations, definitions and shared conventions can all match. Text elsewhere on the web, unindexed sources, other applicants and paraphrases are outside this check. Zero overlap does not prove originality. Do not call a match plagiarism without reviewing the words and the context.

## AI-style score

The included English model uses common unigrams and bigrams, TF-IDF weights and logistic regression. It was trained on the [GoHumanize Open Humanizer Dataset](https://huggingface.co/datasets/gohumanize/gohumanize-open-humanizer-dataset), by GoHumanize, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), at revision cc066df21227f5fdb73b513c330181f946ce82ef. This project transformed the paired AI rewrites and source prose into classifier weights. Training used 5,258 texts. On the source dataset’s separate 508 texts the Python model marked 11 out of 254 human passages as AI-like and missed 15 of 254 synthetic passages at the midpoint. Those results say nothing definitive about real LSReborn applicants. The production implementation also abstains on short, repetitive or unfamiliar samples. It does not reliably evaluate Hinglish, translated prose or modern chat models.

The 0–100 score measures similarity to the training examples. It does not estimate a percentage of generated words or prove who wrote them. Avoid thresholds for acceptance, rejection or penalties. Ask a player to explain one decision in their own scene. Retain an appeals channel. [Research on false positives and limitations](https://link.springer.com/article/10.1007/s43681-026-01376-w) explains why a score alone cannot decide a case.

## Reproducing the assets

Node loads the two small JSON files directly. No model vendor, paid key or Python runtime is needed on Render. Optional rebuilding requires Python, requests, beautifulsoup4 and scikit-learn. From the repository root run the commands below in a separate development environment. The training script caches public data under .local. Check the index’s source list before publishing a refresh. Version changes should update the report version.

```powershell
python Backend/originality/train.py
python Backend/originality/index_sources.py
node --test Backend/test/incident.test.js
```
