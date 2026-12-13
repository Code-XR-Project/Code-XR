# Learned failure prediction

Epic #1033 (stories #1035-#1038), night of 12 December 2026. A small language
model, fine-tuned on a project's own Git history, predicts **which files will
need a bug fix next**. This page is the design, the experiment that decides
whether it is worth it, and how the product uses it. The experiment report
written for the TFM chapter (same numbers, longer discussion) is in the project
files, `night-12dic/failure-prediction/REPORT.md`.

Code Forecast (#618, #626, [README.md](README.md)) already answers the same
question with logistic regression and boosted stumps over process metrics.
Here the question is whether a model that *reads* a file's history as text
(its path, its activity and its recent commit subjects) can do better, on the
same back-test.

## The task

- **Unit**: a file at the end of a window of commits.
- **Target**: whether a bug-fix commit touches the file in the **next 100
  commits** (the short horizon of #626). A fix commit is the v2 rule: subject
  keywords (*fix, bug, hotfix, regression, crash, broken, repair*) or a revert.
  Whether the file changes at all is a secondary target.
- **Ranking, not classification**: a developer reads the top of the list, so
  the metrics are AUC, average precision (AP), precision@10 and recall@10.

## Data and split (no leakage)

The 13 repositories of the #626 evaluation, pinned at the same commits: 8
evaluation repositories (excalidraw, axios, fastify, flask, requests, gin,
gson, commons-lang) and 5 development ones (Code-XR, jsoup, cobra, httpx,
ripgrep), at most the newest 5,000 non-merge commits each.

1. The product's miner (`mineForecastHistory`, windows of 100 commits) builds
   the samples, so the labels, the renames, the bulk-commit rule and the folds
   are the product's.
2. `exportFailureSamples` (`core/forecast/forecastSamples.ts`) writes one
   record per file per window boundary: the 20 v2 features, both labels, and
   the subjects of the last 8 commits that touched the file **up to the
   boundary**. A unit test cuts the history after a later window and checks
   that every record's history and features are unchanged (#1035).
3. Back-test folds are the product's: the last 3 windows that have a next
   window (`t = K-4 .. K-2`). Metrics are computed per fold, averaged per
   repository, then over the 8 evaluation repositories (macro mean).
4. **Training regimes.**
   - *Rolling* (the product): fold `t` trains on windows `0..t-1`, per project.
   - *Frozen*: one fit on the windows before the first fold scores all three
     folds. The fine-tuned model is trained this way (one run on CPU), so the
     TypeScript models are also scored frozen, for a like-for-like comparison.
   - *Pooled*: one model trained on the pre-fold windows of **all 13
     projects** (at most 700 samples per project: fix positives first, then
     changed files, then the rest). No test window of any project is seen.

The text the language model reads, for one file (`to_text` in
`backend/src/failure_prediction/samples.py`; the repository name is left out
so the model cannot memorise a project):

```
source file: src/flask/app.py
lifetime: 412 commits by 87 authors, 61 bug fixes, created 3021 commits ago, last changed 4 commits ago, 1960 lines
recently: 3 commits in the last window, 9 in the last three (311 lines churned, 2 fixes, 5 authors), 4 co-changing files active, 12 sibling changes
latest commits:
- Fix teardown being called twice on errors (4 commits ago)
- ...
```

## Models

| Id | Model | Trained |
|---|---|---|
| `ts:naive` | the product's naive baseline: fixes in the last 3 windows (then changes) | none |
| `ts:logistic-v1`, `ts:blend-v2` | the product's models (#618, #626) | per project, rolling and frozen |
| `pooled:logistic-features`, `pooled:gbdt-features` | logistic regression / histogram gradient boosting on the 20 features | pooled |
| `pooled:tfidf-text` | TF-IDF (words and bigrams) of the text, logistic regression | pooled |
| `pooled:tfidf-text+features` | the same plus the standardised features | pooled |
| `pooled:lm-embeddings` | frozen SmolLM2-135M-Instruct, mean-pooled last hidden state, logistic regression | pooled |
| `pooled:lm-embeddings+features` | the same embeddings plus the 20 features | pooled |
| `pooled:lm-lora` | **SmolLM2-135M-Instruct fine-tuned with LoRA** (rank 16 on every attention and MLP projection, plus a 2-logit head: fix and change, last-token pooling), 1 epoch, batch 16, lr 3e-4, `pos_weight` = sqrt(neg/pos) | pooled |
| `pooled:lm-lora+features` | **hybrid**: the same LoRA encoder, mean-pooled and layer-normalised, concatenated with the standardised features before the head (head lr 3e-3) | pooled |
| `fusion:lm-lora+v2-*` | mean of the z-scored LoRA logit and the v2 score within each fold (nothing fitted on test) | - |

The ablations separate three questions: does **text** help (TF-IDF vs
features), does a **pretrained language model** help over bag-of-words
(embeddings and LoRA vs TF-IDF), and does **pooling** projects help
(pooled logistic vs the per-project logistic).

The base model is SmolLM2-135M-Instruct (Apache-2.0, 135M parameters). It was
the largest model that fine-tunes in about an hour on the 4 CPU cores and
16 GB the experiment had; Hugging Face was not reachable from that machine, so
its weights came from the `ai/smollm2:135m-safetensors` OCI artifact of Docker
Hub (the same files, checked by SHA-256). Weights and adapters are never
committed.

## Reproduce

```bash
npm run compile-tests
node apps/vscode-extension/test/runners/run-failure-prediction-export.cjs --out /tmp/fp-data
python -m pip install -r backend/requirements-ml.txt scikit-learn scipy matplotlib   # + --extra-index-url https://download.pytorch.org/whl/cpu on Linux
cd backend/src
python -m failure_prediction.experiment --data /tmp/fp-data --work /tmp/fp-work --base <SmolLM2 folder> --stage all
python -m failure_prediction.report --results /tmp/fp-work/results.json --out ../../docs/forecast/failure-prediction-eval
```

`--stage` runs one step (`lm-train`, `lm-predict`, `embed`, `report`); each
caches its output in `--work`. The export takes about a minute; fine-tuning
about 80 minutes, inference 25 and the embeddings 30 on 4 cores.

**Protocol check.** Re-scoring the exported TypeScript models in Python gives
exactly the published #626 short-horizon means (fix: naive 0.63 / 0.280 /
0.804, v2 0.68 / 0.302 / 0.839, P@10 / R@10 / AUC), so the Python metrics and
folds are the product's.

## Results

Bug fix in the next 100 commits, mean of the 8 evaluation repositories
(full tables, per repository and per fold, and the paired tests:
[failure-prediction-eval/results.md](failure-prediction-eval/results.md)):

| Model | AUC | AP | P@10 | R@10 |
|---|---|---|---|---|
| Naive (recent fixes) | 0.804 | 0.521 | 0.633 | 0.280 |
| v2, the product (rolling) | 0.839 | 0.556 | 0.675 | 0.302 |
| Logistic on the features (pooled) | 0.831 | 0.554 | 0.646 | 0.286 |
| TF-IDF text | 0.772 | 0.383 | 0.417 | 0.161 |
| TF-IDF text + features | 0.842 | 0.556 | 0.667 | 0.296 |
| Frozen LM embeddings | 0.783 | 0.442 | 0.533 | 0.210 |
| **LoRA, text only** | 0.765 | 0.366 | 0.433 | 0.181 |
| **LoRA + features (hybrid)** | 0.843 | 0.552 | 0.658 | 0.294 |

- **The text-only fine-tuned model loses** to v2 on 22 of 24 repository-folds
  (AUC -0.074, AP -0.190, p < 0.001), is below the naive baseline on AP and
  P@10, and ties a bag-of-words model of the same text.
- **The hybrid ties v2** (AUC +0.004, AP -0.004, 12/12 wins, p = 0.66) and
  TF-IDF + features. On the secondary target (any change) it is the best mean
  (AUC 0.818, AP 0.730) and beats TF-IDF + features (p = 0.015), but not v2.
- Averaging the text-only model with v2 does not improve v2.

The language model adds nothing measurable once the process features are
present, and on its own it does not recover them from the text that states
them. The product therefore trains the hybrid (on average it matches
the forecast it sits beside) and the panel says so whenever a
project's own back-test ranks it below the naive baseline.

## In the product (#1037, #1038)

**Train it.** *Code-XR: Train Failure Predictor on This Project* (VS Code
command palette; the IDE has the same action). It asks first, then:

1. creates a separate Python environment under the host's storage
   (`failure-predictor/venv`) with `backend/requirements-ml.txt` (torch,
   transformers, peft, safetensors; CPU torch on Linux), once;
2. downloads SmolLM2-135M-Instruct into `failure-predictor/models/`, once,
   checking each file's SHA-256 (Docker Hub, else Hugging Face), unless the
   setting `codeXR.forecast.failurePredictor.baseModelPath` names a local copy;
3. mines the repository with the shared exporter and writes the job under
   `failure-predictor/projects/<repository hash>/`;
4. runs `python -m failure_prediction.project` with the hybrid model
   (`--model lora` for the text-only one): back-test (fine-tune on the
   windows before the project's last 3, score them), then fine-tune on every
   labelled window (at most 1,200 file-windows, positives first), then score
   the present; the probabilities are calibrated on the back-test (Platt).
   *Train only* skips the back-test.

Nothing leaves the machine apart from the two one-time downloads. It runs on
the CPU; on Code-XR (1,148 commits, 1,414 files) the whole job, back-test included,
took 39 minutes on 4 cores.

**See it.** The forecast reads the repository's `failure-predictions.json`
every time it runs and joins it (`mergeFailurePredictions`): each file gains
`learned { pFix, pChange, rankFix, rankChange }` and the dataset a `learned`
block (model, back-test, commits since training, its top 10). The forecast's
own probabilities, ranks and weather do not change. In the scene, the panel's
**Fine-tuned** button lists the learned model's top 10 with its back-test
beside the naive baseline, and the hover card adds a *Fine-tuned* row.

**One interface for consumers.** `learnedRiskFor(dataset, path)`
(`core/forecast/forecastLearned.ts`) returns `{ pFix, pChange, source }`:
the learned model's numbers when it scored the file, else the forecast's.
City weather (#988) and the MCP risk tools read risk through it, so a file's
learned risk has one definition.

## Threats to validity

The full discussion is in the report; in short:

- **Labels** come from commit subjects (fix keywords and reverts), a noisy
  proxy for defects; the noise affects every model alike, so the comparisons
  are more reliable than the absolute values.
- **One configuration per model, no hyper-parameter search**, and one base
  model size (135M), the largest that fine-tunes on CPU in about an hour.
  Larger models might read numbers better; the conclusion is about CPU-scale
  models, the ones a developer tool can run locally.
- **Pooled training** for the language models (one fine-tune per project and
  fold was not affordable); the TypeScript models are also scored frozen so
  the comparison is like-for-like.
- **24 repository-folds** are not independent (three per repository) and no
  multiple-comparison correction is applied; wins/ties/losses are reported
  beside every p-value.
- **13 popular open-source repositories, 6 languages**; industrial or very
  young projects may behave differently (Code-XR, the youngest, is the hardest
  for every model).
