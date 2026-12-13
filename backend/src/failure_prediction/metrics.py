"""Ranking metrics, identical to the product's back-test (forecastMetrics.ts).

Ties are broken by path, so the same scores always rank the same way; the
AUC is the Mann-Whitney statistic with tied scores sharing their mean rank.
Average precision is added here (the product does not show it).
"""
from __future__ import annotations

TOP_K = 10


def rank(items: list[tuple[str, float, int]]) -> list[tuple[str, float, int]]:
    return sorted(items, key=lambda item: (-item[1], item[0]))


def precision_at(items, k: int = TOP_K) -> float:
    top = rank(items)[:k]
    return sum(item[2] for item in top) / len(top) if top else 0.0


def recall_at(items, k: int = TOP_K) -> float:
    positives = sum(item[2] for item in items)
    if not positives:
        return 0.0
    return sum(item[2] for item in rank(items)[:k]) / positives


def auc(items) -> float | None:
    positives = sum(item[2] for item in items)
    negatives = len(items) - positives
    if not positives or not negatives:
        return None
    ordered = sorted(items, key=lambda item: item[1])
    rank_sum = 0.0
    i = 0
    while i < len(ordered):
        j = i
        while j + 1 < len(ordered) and ordered[j + 1][1] == ordered[i][1]:
            j += 1
        mean_rank = (i + j) / 2 + 1
        rank_sum += mean_rank * sum(1 for k in range(i, j + 1) if ordered[k][2])
        i = j + 1
    return (rank_sum - positives * (positives + 1) / 2) / (positives * negatives)


def average_precision(items) -> float | None:
    positives = sum(item[2] for item in items)
    if not positives:
        return None
    hits = 0
    total = 0.0
    for index, item in enumerate(rank(items), start=1):
        if item[2]:
            hits += 1
            total += hits / index
    return total / positives


def all_metrics(items) -> dict:
    return {
        'p10': precision_at(items),
        'r10': recall_at(items),
        'auc': auc(items),
        'ap': average_precision(items),
        'n': len(items),
        'positives': sum(item[2] for item in items),
    }
