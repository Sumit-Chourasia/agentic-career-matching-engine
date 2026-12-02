"""Offline evaluation metrics, and the database URL forms that hosting providers hand out."""

import math

import pytest

from app.core.config import Settings
from scripts.eval_retrieval import ndcg_at_k, percentile, precision_at_k, recall_at_k


def test_precision_and_recall():
    ranked, relevant = [1, 9, 2, 8, 7], {1, 2, 3, 4}
    assert precision_at_k(ranked, relevant, 5) == pytest.approx(0.4)
    assert recall_at_k(ranked, relevant, 5) == pytest.approx(0.5)


def test_precision_counts_missing_results_as_misses():
    assert precision_at_k([1], {1}, 5) == pytest.approx(0.2)


def test_only_the_first_k_count():
    assert precision_at_k([9, 9, 9, 9, 9, 1], {1}, 5) == 0
    assert ndcg_at_k([9, 9, 9, 9, 9, 1], {1}, 5) == 0


def test_ndcg_rewards_early_hits():
    assert ndcg_at_k([1, 2, 9, 9, 9], {1, 2}, 5) == pytest.approx(1.0)
    late = ndcg_at_k([9, 9, 9, 1, 2], {1, 2}, 5)
    expected = (1 / math.log2(5) + 1 / math.log2(6)) / (1 + 1 / math.log2(3))
    assert late == pytest.approx(expected) and late < 1


def test_no_relevant_jobs_gives_zero():
    assert recall_at_k([1], set(), 5) == 0 and ndcg_at_k([1], set(), 5) == 0


def test_percentile_nearest_rank():
    values = [float(v) for v in range(1, 101)]
    assert percentile(values, 50) == 50 and percentile(values, 95) == 95
    assert percentile([7.0], 95) == 7.0


@pytest.mark.parametrize("given", ["postgres://u:p@h:5/d", "postgresql://u:p@h:5/d", "postgresql+psycopg://u:p@h:5/d"])
def test_database_url_always_uses_the_installed_driver(given):
    assert Settings(_env_file=None, database_url=given).database_url == "postgresql+psycopg://u:p@h:5/d"
