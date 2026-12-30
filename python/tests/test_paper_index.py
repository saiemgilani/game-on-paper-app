"""Paper Index: unit + real-game oracle tests.

Each league's oracle fixture holds 12 real holdout games from that league's
holdout seasons (college 2024-2025, NFL 2022-2025; inputs aggregated from the
released play-by-play, expected shares computed by the trainer at full weight
precision). The shipped WEIGHTS are rounded to 4
decimals, so the share tolerance is 5e-4 -- tight enough that a wrong sign, a
dropped margin, or an edited weight fails loudly, loose enough for the
documented rounding.
"""

import hashlib
import json
import pathlib

import numpy as np
import polars as pl
import pytest

import paper_index
from tools.fit_paper_index import (
    GATES,
    PAIRED_RULE,
    fit_logistic_no_intercept,
    fit_logistic_nonneg,
    gate_failures,
    share,
)

_FIX_DIR = pathlib.Path(__file__).parent / "fixtures"
FIXTURES = {
    "cfb": json.loads((_FIX_DIR / "paper_index_oracle.json").read_text()),
    "nfl": json.loads((_FIX_DIR / "paper_index_oracle_nfl.json").read_text()),
}
FIXTURE = FIXTURES["cfb"]
LEAGUES = sorted(FIXTURES)


def _frame():
    # two teams, three drives; team 10 sustains + finishes, team 20 stalls
    return pl.DataFrame(
        {
            "scrimmage_play": [True] * 8,
            "pos_team": [10, 10, 10, 10, 20, 20, 20, 20],
            "EPA": [0.5, 1.5, 0.4, -0.3, 0.8, -0.2, -0.5, -0.1],
            "pos_score_pts": [0, 0, 7, 0, 0, 0, 0, 0],
            "EPA_success": [True, True, True, False, True, False, True, False],
            "EPA_explosive": [False, True, False, False, False, False, False, False],
            "havoc": [False, False, False, False, True, True, False, False],
            "scoring_opp": [False, True, True, False, False, False, False, False],
            "drive.id": ["a", "a", "a", "b", "c", "c", "d", "d"],
            "drive.isScore": [True, True, True, False, False, False, False, False],
            "start.yardsToEndzone": [75, 60, 40, 80, 60, 55, 90, 85],
            "fg_made": [False] * 8,
            "is_pos_team_turnover": [
                False,
                False,
                False,
                True,
                False,
                False,
                False,
                False,
            ],
        },
        strict=False,
    )


def _frame_with_field_goal():
    """_frame() plus a made field goal ending team 10's drive b: the snap at
    the 38 makes b an opportunity drive, the kick is a NON-scrimmage row."""
    base = _frame().with_columns(
        scoring_opp=pl.Series([False, True, True, True, False, False, False, False]),
        **{
            "start.yardsToEndzone": pl.Series([75, 60, 40, 38, 60, 55, 90, 85]),
            "drive.isScore": pl.Series([True, True, True, True, False, False, False, False]),
        },
    )
    fg = pl.DataFrame(
        {
            "scrimmage_play": [False],
            "pos_team": [10],
            "EPA": [None],
            "pos_score_pts": [3],
            "EPA_success": [False],
            "EPA_explosive": [False],
            "havoc": [False],
            "scoring_opp": [True],
            "drive.id": ["b"],
            "drive.isScore": [True],
            "start.yardsToEndzone": [30],
            "fg_made": [True],
            "is_pos_team_turnover": [False],
        },
        strict=False,
    )
    return pl.concat([base, fg.select(base.columns)], how="vertical_relaxed")


def test_team_inputs_aggregation():
    ti = paper_index.team_inputs(_frame(), 10)
    assert ti is not None
    # drive starts: a=75 yte (own 25), b=80 yte (own 20) -> EP from the
    # bundled curve, averaged
    ep = dict(paper_index._ep_table().iter_rows())
    expected_ep = (ep[25] + ep[20]) / 2
    assert abs(ti.pop("explosivenessEpa") - 0.8) < 1e-12  # mean of the 3 successes
    assert ti == {
        "successRate": 0.75,
        "explosiveRate": 0.25,
        "oppConversion": 1.0,  # one opportunity drive (a), it scored
        "ptsPerOpp": 7.0,  # 7 points on 1 opportunity trip
        "avgStartYardsToEndzone": 77.5,
        "avgStartEp": expected_ep,
        "havocAllowedRate": 0.0,
        "turnoversCommitted": 1.0,
    }
    ti20 = paper_index.team_inputs(_frame(), 20)
    assert ti20 is not None
    assert ti20["oppConversion"] == 0.5  # no opportunities -> neutral
    assert ti20["havocAllowedRate"] == 0.5


@pytest.mark.parametrize("league", ["cfb", "nfl"])
def test_no_opportunity_fill_is_the_league_neutral(league):
    # a team with no opportunity trips gets its league's train-season
    # average points per opportunity, not zero-percent finishing
    ti20 = paper_index.team_inputs(_frame(), 20, league)
    assert ti20 is not None
    assert ti20["ptsPerOpp"] == paper_index.LEAGUE_PTS_PER_OPP[league]
    assert ti20["ptsPerOpp"] > 0


def test_field_goal_points_count_per_league():
    """A made field goal is a non-scrimmage row: the NFL fit counts its
    points per opportunity (OPP_POINTS_INCLUDE_FG), the college fit does not,
    and the kick never enters the scrimmage rates on either side."""
    f = _frame_with_field_goal()
    cfb = paper_index.team_inputs(f, 10, "cfb")
    assert cfb is not None
    nfl = paper_index.team_inputs(f, 10, "nfl")
    assert nfl is not None
    assert cfb["oppConversion"] == nfl["oppConversion"] == 1.0  # a and b both scored
    assert cfb["ptsPerOpp"] == 3.5  # 7 points on 2 opportunity drives
    assert nfl["ptsPerOpp"] == 5.0  # 7 + 3
    baseline = paper_index.team_inputs(_frame(), 10)
    assert baseline is not None
    for k in ("successRate", "explosiveRate", "explosivenessEpa", "havocAllowedRate"):
        assert cfb[k] == nfl[k] == baseline[k]
    assert cfb["avgStartYardsToEndzone"] == nfl["avgStartYardsToEndzone"]
    # the NFL feature needs the fg_made column; without it the index fails open
    assert paper_index.team_inputs(_frame().drop("fg_made"), 10, "nfl") is None
    assert paper_index.team_inputs(_frame().drop("fg_made"), 10, "cfb") is not None


def test_compute_share_and_symmetry():
    out = paper_index.compute(_frame(), 10, 20)
    assert out is not None and 0.5 < out["homeShare"] < 1.0
    flipped = paper_index.compute(_frame(), 20, 10)
    assert flipped is not None
    assert abs(out["homeShare"] + flipped["homeShare"] - 1.0) < 1e-12
    assert set(out["margins"]) == set(paper_index.WEIGHTS["cfb"])


def _fitted(league):
    return {k for k, w in paper_index.WEIGHTS[league].items() if w > 0}


def test_margins_are_the_fitted_inputs_only(monkeypatch):
    """A margin the fit pinned to zero carries no weight, so it is not
    reported as a factor; the UI lists what it gets. Neither shipped fit pins
    anything today, so pin one here."""
    for league in LEAGUES:
        result = paper_index.compute(_frame(), 10, 20, league)
        assert result is not None
        assert set(result["margins"]) == _fitted(league)
    pinned = {**paper_index.WEIGHTS["nfl"], "explosive": 0.0}
    monkeypatch.setitem(paper_index.WEIGHTS, "nfl", pinned)
    assert "explosive" not in _fitted("nfl") and len(_fitted("nfl")) == 7
    f = _frame().with_columns(pl.Series("period", [1, 1, 2, 2, 1, 1, 2, 2]))
    out = paper_index.compute(f, 10, 20, league="nfl")
    assert out is not None
    assert set(out["margins"]) == _fitted("nfl")
    assert set(out["impact"]) == set(out["importance"]) == _fitted("nfl")
    for w in out["byPeriod"].values():
        assert set(w["margins"]) == set(w["impact"]) == _fitted("nfl")


@pytest.mark.parametrize("league", LEAGUES)
def test_impact_is_each_margins_log_odds(league):
    """impact[k] = weight * margin on the real oracle games: same keys as
    margins, same sign (every weight is >= 0), and they add up to
    logit(homeShare)."""
    for g in FIXTURES[league]["games"]:
        out = paper_index.share_from_inputs(g["home"], g["away"], league)
        assert set(out["impact"]) == set(out["margins"]) == _fitted(league)
        for k, v in out["impact"].items():
            assert v == paper_index.WEIGHTS[league][k] * out["margins"][k]
            assert np.sign(v) == np.sign(out["margins"][k]), (league, g["gameId"], k)
        share = out["homeShare"]
        # logit is ill-conditioned near 1 (one oracle game sits at 1 - 6e-11)
        assert sum(out["impact"].values()) == pytest.approx(np.log(share / (1 - share)), rel=1e-6)


def test_importance_covers_every_weight_and_ships_with_the_index():
    """IMPORTANCE is the table's row order: one positive number per weighted
    margin, served as-is on the fitted margins only."""
    for league in LEAGUES:
        assert set(paper_index.IMPORTANCE[league]) == set(paper_index.WEIGHTS[league])
        assert all(v > 0 for v in paper_index.IMPORTANCE[league].values())
        out = paper_index.compute(_frame(), 10, 20, league)
        assert out is not None
        assert out["importance"] == {
            k: paper_index.IMPORTANCE[league][k] for k in _fitted(league)
        }


def test_importance_is_the_fits():
    """Where the oracle records the fit's importance (cfb since the 2026-12-14 refit), the shipped
    IMPORTANCE is that printout, pasted with the weights; a stale or mistyped paste fails here."""
    recorded = {lg: FIXTURES[lg]["provenance"].get("importance") for lg in LEAGUES}
    assert recorded["cfb"] is not None
    for league, importance in recorded.items():
        if importance is not None:
            assert paper_index.IMPORTANCE[league] == importance, league


def test_impact_of_an_even_game_is_zero():
    for league in LEAGUES:
        ti = paper_index.team_inputs(_frame(), 10, league)
        assert ti is not None
        out = paper_index.share_from_inputs(ti, ti, league)
        assert out["homeShare"] == 0.5
        assert out["impact"] == {k: 0.0 for k in _fitted(league)}


def test_by_period_windows():
    f = _frame().with_columns(pl.Series("period", [1, 1, 2, 2, 1, 1, 2, 2]))
    out = paper_index.compute(f, 10, 20)
    assert out is not None
    assert set(out["byPeriod"]) == {"q1", "q2"}
    for w in out["byPeriod"].values():
        assert 0.0 < w["homeShare"] < 1.0
        assert set(w["margins"]) == set(paper_index.WEIGHTS["cfb"])
    # a window where one side never snapped is omitted, not fabricated
    f2 = _frame().with_columns(pl.Series("period", [1, 1, 1, 1, 2, 2, 2, 2]))
    out2 = paper_index.compute(f2, 10, 20)
    assert out2 is not None
    assert out2["byPeriod"] == {}


def test_fails_open():
    assert paper_index.compute(pl.DataFrame(), 10, 20) is None
    assert paper_index.compute(pl.DataFrame({"x": [1]}), 10, 20) is None
    assert paper_index.compute(_frame(), 999, 20) is None  # unknown team


@pytest.mark.parametrize("league", LEAGUES)
def test_shipped_weights_match_fixture(league):
    """Never-lower/lineage gate: the committed WEIGHTS must be the trainer's
    output (4-decimal rounding documented in the module). Editing one without
    re-running tools/fit_paper_index.py fails here."""
    fx = FIXTURES[league]
    prov = fx["provenance"]
    assert prov["league"] == league
    for k, v in fx["weights"].items():
        assert abs(paper_index.WEIGHTS[league][k] - v) < 5e-5, (league, k, v)
    assert abs(paper_index.LEAGUE_PTS_PER_OPP[league] - prov["league_pts_per_opp"]) < 5e-5
    assert league in paper_index.FITTED_LEAGUES
    # every weight is positive except a margin the trainer recorded as pinned
    pinned = set(prov["margins_pinned_to_zero"])
    for k, w in paper_index.WEIGHTS[league].items():
        assert w > 0 or (w == 0 and k in pinned), (league, k, w)
    assert len(_fitted(league)) >= 5


#: sha256 of each fixture's canonical JSON (sorted keys, compact separators, so git's line-ending
#: conversion cannot move it). sportsdataverse-py ports these weights and copies these fixtures into
#: tests/fixtures/paper_index/, and its tests/test_paper_index.py ORACLE_SHA256 pins the same values.
#: The season tables (cfb-data / nfl-data deserved wins and luck, the Data API) are built with that
#: port, so a refit here must be ported there and republished: when this fails, update sdv-py's
#: WEIGHTS and fixture copies, move both pins together, then bump the producers' sdv-py pin. A tripwire,
#: not a lock: editing only this pin silences it (sdv-py's WEIGHTS-vs-fixture test then catches a
#: half-done port). Any fit run trips it, even one with unchanged weights, since provenance.fitted_at moves.
ORACLE_SHA256 = {
    "cfb": "eebc9fc29b3f5312f3c1cce43131b3d27583818e206a328d6b5f6ba6217a94a7",
    "nfl": "a13bb9528754d8dac7e8a6698571a8d761fce1548c842c3e899fb93006035c57",
}


@pytest.mark.parametrize("league", LEAGUES)
def test_fixture_is_the_ported_copy(league):
    """A refit rewrites the fixture; this fails until sportsdataverse-py carries the same one (see ORACLE_SHA256)."""
    canonical = json.dumps(FIXTURES[league], sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(canonical).hexdigest() == ORACLE_SHA256[league], (
        f"{league} oracle changed (a refit, or any fit_paper_index.py run: fitted_at moves). Port it to "
        "sportsdataverse-py: WEIGHTS, the fixture copies and its ORACLE_SHA256; move this pin with it; "
        "then bump the cfb-data / nfl-data sdv-py pin and republish."
    )


@pytest.mark.parametrize("league", LEAGUES)
def test_shipped_curve_is_the_fitted_curve(league):
    """The weights were fitted against one field-position curve. The oracle
    stores avgStartEp precomputed, so nothing else would notice an upstream
    refit of the bundled parquet (sdv-py floats on branch=main): the
    installed curve must match the fingerprint the trainer recorded."""
    want = FIXTURES[league]["provenance"]["fp_curve"]
    got = paper_index.ep_curve_fingerprint(league)
    assert got["points"] == want["points"], (league, got["points"], want["points"])
    assert got["sha256"] == want["sha256"], league


@pytest.mark.parametrize("league", LEAGUES)
def test_paired_gate_rejects_partial_or_invalid_holdout_evidence(league):
    prov = FIXTURES[league]["provenance"]
    paired = prov["epa_only_paired"]
    for bad in ({"n": paired["n"] - 1}, {"rule": ""}, {"se": -paired["se"]}, {"mean_delta": float("nan")},
                {"mean_delta": paired["mean_delta"] - 0.001},
                {"ci95": paired["ci95"][::-1]}, {"ci95": [paired["ci95"][0], float("nan")]}):
        assert gate_failures({**prov, "epa_only_paired": {**paired, **bad}}, GATES[league])
    assert gate_failures({**prov, "epa_only_brier": float("nan")}, GATES[league])


@pytest.mark.parametrize("league", LEAGUES)
def test_fixture_metrics_clear_the_gates(league):
    """The never-lower gates and the paired EPA-only rule, re-asserted on the
    committed provenance: a fixture that would not pass the trainer today
    must not sit in the tree."""
    prov = FIXTURES[league]["provenance"]
    gates = GATES[league]
    assert gates is not None, f"{league} ships without pinned gates"
    assert prov["holdout_games"] >= gates["min_holdout"]
    assert prov["holdout_brier"] < gates["brier"]
    assert prov["holdout_resolution"] > gates["resolution"]
    assert prov["holdout_reliability"] < gates["reliability"]
    assert prov["holdout_brier"] <= prov["epa_only_brier"]
    paired = prov["epa_only_paired"]
    assert paired["mean_delta"] + 2 * paired["se"] <= 0, paired
    assert paired["ci95"][1] <= 0, paired  # bootstrap agrees
    assert gate_failures(prov, gates) == []
    # the record is complete enough to reproduce the fit
    for key in ("fitted_at", "sportsdataverse", "pbp_source", "seasons", "calibration",
                "holdout_contamination", "train_seasons", "holdout_seasons"):
        assert key in prov, key
    assert prov["sportsdataverse"]["git_sha"]
    train_first = int(prov["train_seasons"].split("-")[0])
    train_last = int(prov["train_seasons"].split("-")[1])
    assert train_last < min(prov["holdout_seasons"])  # disjoint, holdout after train
    for season, row in prov["seasons"].items():
        assert train_first <= int(season) <= max(prov["holdout_seasons"])
        assert row["games"] <= row["after_filters"] <= row["after_join"] <= row["games_in_pbp"]
        assert row["input"]["bytes"] > 0
    assert sum(r["n"] for r in prov["calibration"]) == prov["holdout_games"]

def test_fit_logistic_nonneg_reenters_a_pinned_margin():
    """KKT re-entry: on a collinear design the one-way active set pins
    columns {0, 3}; the KKT loop lets column 3 back in once its partner is
    gone and ends at {0, 2}, a strictly higher likelihood, with every active
    weight positive and a non-positive gradient on every pinned one.

    The design is built from plain normal draws and a matrix product. It used
    to come from ``rng.multivariate_normal``, which factors the covariance
    through LAPACK: the default SVD, ``eigh`` and ``cholesky`` each give a
    different X from the same seed, so the pinned sets asserted below held on
    one BLAS and not on another (the test was skipped as "nondeterministic").
    The fit itself is deterministic. Seed 108 was picked from 1-4000 for the
    width of its narrowest decision: every coefficient or gradient the active
    set branches on is at least 0.2 from zero and from the runner-up."""
    rng = np.random.default_rng(108)
    n, k = 300, 4
    A = rng.normal(size=(k, k))
    # the same covariance as multivariate_normal(0, A A' + 0.05 I), with no factorization
    X = rng.normal(size=(n, k)) @ A.T + np.sqrt(0.05) * rng.normal(size=(n, k))
    X /= X.std(axis=0)
    beta_true = rng.uniform(-1.5, 2.0, size=k)
    y = (rng.random(n) < 1 / (1 + np.exp(-(X @ beta_true)))).astype(float)

    def one_way(X, y):  # removal only, no re-entry
        active, dropped = list(range(k)), []
        while True:
            b = fit_logistic_no_intercept(X[:, active], y)
            if not (b < 0).any():
                break
            worst = active[int(np.argmin(b))]
            dropped.append(worst)
            active.remove(worst)
        beta = np.zeros(k)
        beta[active] = b
        return beta, sorted(dropped)

    def loglik(beta):
        p = np.clip(share(X, beta), 1e-12, 1 - 1e-12)
        return float(np.sum(y * np.log(p) + (1 - y) * np.log(1 - p)))

    naive_beta, naive_dropped = one_way(X, y)
    beta, dropped = fit_logistic_nonneg(X, y)
    assert naive_dropped == [0, 3]
    assert dropped == [0, 2]  # column 3 re-entered, column 2 left
    assert (beta[[1, 3]] > 0).all() and (beta[[0, 2]] == 0).all()
    grad = X[:, dropped].T @ (y - share(X, beta))
    assert (grad <= 1e-8).all(), grad
    assert loglik(beta) > loglik(naive_beta) + 1.0
    # and a design the unconstrained fit already likes is left alone
    Xp = rng.normal(size=(n, 3))
    yp = (rng.random(n) < 1 / (1 + np.exp(-(Xp @ np.array([1.0, 0.5, 0.8]))))).astype(float)
    b_free = fit_logistic_no_intercept(Xp, yp)
    b_nn, d_nn = fit_logistic_nonneg(Xp, yp)
    assert d_nn == [] and np.allclose(b_free, b_nn)
    # every margin harmful: the constrained optimum is the zero logit, not a crash
    b_zero, d_zero = fit_logistic_nonneg(Xp, 1 - yp)
    assert d_zero == [0, 1, 2] and (b_zero == 0).all()


@pytest.mark.parametrize("league", LEAGUES)
def test_oracle_real_holdout_games(league):
    """The module reproduces the trainer's share for 12 real holdout games."""
    for g in FIXTURES[league]["games"]:
        got = paper_index.share_from_inputs(g["home"], g["away"], league)["homeShare"]
        assert abs(got - g["expectedHomeShare"]) < 5e-4, (
            league,
            g["gameId"],
            got,
            g["expectedHomeShare"],
        )


@pytest.mark.parametrize("league", LEAGUES)
def test_oracle_spans_the_range(league):
    shares = [g["expectedHomeShare"] for g in FIXTURES[league]["games"]]
    assert min(shares) < 0.15 and max(shares) > 0.85


# The release is republished in place, so the oracle above is the record of the rows its fit read
# (cfb: the 2026-12-14 refit on the rev 23 espn_cfb_pbp). The parity fixture is the trainer's scoring
# of TODAY's rows with the SHIPPED constants (fit_paper_index.py --score-shipped): 12 holdout games' inputs and shares, which
# sportsdataverse-py's end-to-end test (released pbp -> inputs -> share) replays.
PARITY = json.loads((_FIX_DIR / "paper_index_parity_cfb.json").read_text())
#: canonical-JSON sha256 (as ORACLE_SHA256); sportsdataverse-py pins the same value for its copy
PARITY_SHA256 = "c147bcbef41c1555b1b9a7c018196fc66b81cbdc814e374b27ae8641d3a6150c"


def test_parity_fixture_scores_with_the_shipped_constants():
    """Every share is the module's on the trainer's inputs, at the shipped weights and neutral:
    a refit (or a re-scoring) that is not regenerated here fails."""
    prov = PARITY["provenance"]
    assert prov["script"] == "python/tools/fit_paper_index.py --score-shipped"
    assert prov["league"] == "cfb"
    assert PARITY["weights"] == paper_index.WEIGHTS["cfb"], (
        "WEIGHTS['cfb'] moved: after a refit, regenerate this fixture with --score-shipped (or retire it), "
        "copy it to sportsdataverse-py, re-capture its rows and gop_compute there, and move both pins"
    )
    assert prov["league_pts_per_opp"] == paper_index.LEAGUE_PTS_PER_OPP["cfb"]
    # scored on the curve the weights were fitted on
    assert prov["fp_curve"] == FIXTURES["cfb"]["provenance"]["fp_curve"]
    games = PARITY["games"]
    assert len(games) == 12
    assert {g["season"] for g in games} <= set(prov["holdout_seasons"])
    assert sum(c["games"] for c in prov["seasons"].values()) == prov["holdout_games"]
    for g in games:
        got = paper_index.share_from_inputs(g["home"], g["away"], "cfb")["homeShare"]
        assert abs(got - g["expectedHomeShare"]) < 1e-9, (g["gameId"], got)
    shares = [g["expectedHomeShare"] for g in games]
    assert min(shares) < 0.15 and max(shares) > 0.85


def test_parity_fixture_clears_the_gates():
    """The recorded scoring clears today's gates -- the league gates and the paired EPA-only
    rule -- so a gate change the fixture no longer meets fails here, and the fill path was
    taken (17 holdout team-games had no opportunity trip). The writer's refuse path is
    test_score_shipped_refuses_when_a_gate_fails."""
    prov = PARITY["provenance"]
    assert prov["gates"] == {"league": GATES["cfb"], "paired_rule": PAIRED_RULE}
    assert gate_failures(prov, GATES["cfb"]) == []
    assert prov["epa_only_paired"]["n"] == prov["holdout_games"]
    assert prov["neutral_filled_team_games"] > 0


def test_score_shipped_refuses_when_a_gate_fails(monkeypatch, tmp_path, capsys):
    """--score-shipped writes nothing when the shipped weights fail a gate: on a panel where
    every margin is 0 (every share 0.5) and EPA alone calls most games, it fails the Brier
    and paired EPA-only gates, returns 1 and leaves no fixture."""
    import tools.fit_paper_index as fpi

    fpi.configure("cfb")
    train_seasons, holdout_seasons = fpi.SPLITS["cfb"]
    rng = np.random.default_rng(0)
    n_train, n_hold = 2000, 1300
    won = rng.integers(0, 2, n_train + n_hold)
    games = pl.DataFrame(
        {
            "season": [train_seasons.start] * n_train + [holdout_seasons[0]] * n_hold,
            "home_won": won,
            "epa_margin": (2.0 * won - 1.0) + rng.normal(0.0, 1.0, n_train + n_hold),
            **{f: np.zeros(n_train + n_hold) for f in fpi.FEATS},
        }
    )
    monkeypatch.setattr(fpi, "build_games", lambda neutral=None: (games, 3.36, {}))
    monkeypatch.setattr(fpi, "parity_check", lambda *a, **k: None)
    monkeypatch.setattr(fpi, "PARITY_PATH", tmp_path / "paper_index_parity_cfb.json")
    assert fpi.score_shipped() == 1
    assert not (tmp_path / "paper_index_parity_cfb.json").exists()
    out = capsys.readouterr().out
    assert "GATE FAILED: Brier regressed" in out
    assert "GATE FAILED: EPA-only not beaten at 2 se" in out


def test_an_nfl_refit_that_clears_the_gates_still_writes_no_fixture(monkeypatch, tmp_path, capsys):
    """The gates alone no longer adopt NFL weights (the five-part test, the trainer's docstring): on a
    panel that passes every gate, main() stops at the hold. Without the hold it goes on to write."""
    import tools.fit_paper_index as fpi

    fpi.configure("nfl")
    rng = np.random.default_rng(0)
    n_train, n_hold = 2000, 1100
    x = np.abs(rng.normal(0.0, 1.0, (n_train + n_hold, 1))) * rng.choice([-1.0, 1.0], (n_train + n_hold, 1))
    feats = 0.6 * x + rng.normal(0.0, 0.6, (n_train + n_hold, len(fpi.FEATS)))
    won = (rng.random(n_train + n_hold) < 1 / (1 + np.exp(-feats.sum(axis=1)))).astype(int)
    games = pl.DataFrame(
        {
            "season": [fpi.TRAIN_SEASONS.start] * n_train + [fpi.HOLDOUT_SEASONS[0]] * n_hold,
            "home_won": won,
            "epa_margin": rng.normal(0.0, 1.0, n_train + n_hold),
            **{f: feats[:, i] for i, f in enumerate(fpi.FEATS)},
        }
    )

    class Passed(Exception):
        pass

    def past_the_gates(*_a, **_k):
        raise Passed

    count = {"games_in_pbp": 0, "after_join": 0, "after_filters": 0, "games": 0, "non_franchise_dropped": 0}
    per_season = {s: dict(count) for s in (*fpi.TRAIN_SEASONS, *fpi.HOLDOUT_SEASONS)}
    monkeypatch.setattr(fpi, "build_games", lambda neutral=None: (games, 3.9, per_season))
    monkeypatch.setattr(fpi, "season_input", lambda season: {"source": "test"})
    # the fit overwrites this module constant; put it back for the other tests
    monkeypatch.setitem(paper_index.LEAGUE_PTS_PER_OPP, "nfl", paper_index.LEAGUE_PTS_PER_OPP["nfl"])
    monkeypatch.setattr(fpi, "parity_check", past_the_gates)
    monkeypatch.setattr(fpi, "FIXTURE_PATH", tmp_path / "paper_index_oracle_nfl.json")
    assert fpi.main() == 1
    failed = [line for line in capsys.readouterr().out.splitlines() if line.startswith("GATE FAILED")]
    assert failed == [f"GATE FAILED: {fpi.ADOPTION_HOLD['nfl']}"]
    assert not (tmp_path / "paper_index_oracle_nfl.json").exists()
    monkeypatch.setattr(fpi, "ADOPTION_HOLD", {})
    with pytest.raises(Passed):
        fpi.main()


@pytest.mark.parametrize(
    "league, types, kept",
    [("nfl", [1, 2, None], [2, 3]), ("cfb", ["regular", "postseason", None], [1, 2, 3])],
)
def test_the_trainer_reads_no_preseason_plays(monkeypatch, tmp_path, league, types, kept):
    """espn_nfl_pbp holds the preseason from 2026 (season_type 1): no fitted or scored row comes
    from it, and the reader hands back only the columns it was asked for."""
    import tools.fit_paper_index as fpi

    monkeypatch.setattr(fpi, "LEAGUE", league)
    monkeypatch.setattr(fpi, "PBP_URL", str(tmp_path / "play_by_play_{season}.parquet"))
    pl.DataFrame({"game_id": [1, 2, 3], "pos_team_id": [12, 7, 26], "season_type": types}).write_parquet(
        tmp_path / "play_by_play_2026.parquet"
    )
    got = fpi._read_pbp(2026, ["game_id", "pos_team_id"])
    assert got["game_id"].to_list() == kept
    assert got.columns == ["game_id", "pos_team_id"]


@pytest.mark.parametrize("kind", ["games", "ext"])
def test_a_change_to_the_reader_drops_the_cached_rows(monkeypatch, kind):
    """Rows cached before the reader left the preseason out can't serve a refit."""
    import tools.fit_paper_index as fpi

    before = fpi._feature_spec(kind)
    monkeypatch.setattr(fpi, "_read_pbp", lambda season, columns: None)
    assert fpi._feature_spec(kind) != before


def test_parity_fixture_is_the_ported_copy():
    canonical = json.dumps(PARITY, sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(canonical).hexdigest() == PARITY_SHA256, (
        "the cfb parity fixture changed: copy it to sportsdataverse-py tests/fixtures/paper_index/, "
        "re-capture the 12 games' rows and gop_compute there, and move both pins together"
    )


def test_each_league_values_field_position_on_its_own_curve():
    cfb = dict(paper_index._ep_table("cfb").iter_rows())
    nfl = dict(paper_index._ep_table("nfl").iter_rows())
    assert set(cfb) == set(nfl) == set(range(1, 100))
    assert nfl[50] != cfb[50]  # two fits, two curves
    assert nfl[99] > nfl[50] > nfl[1]
    # the same plays frame scores a different field-position input per league
    a = paper_index.team_inputs(_frame(), 10, "cfb")
    assert a is not None
    b = paper_index.team_inputs(_frame(), 10, "nfl")
    assert b is not None
    assert a["avgStartYardsToEndzone"] == b["avgStartYardsToEndzone"]
    assert a["avgStartEp"] != b["avgStartEp"]


def test_compute_is_none_for_a_league_without_a_fit():
    # a league with no fit of its own gets no index rather than another
    # league's weights wearing its name
    assert "ufl" not in paper_index.FITTED_LEAGUES
    assert paper_index.compute(_frame(), 10, 20, league="ufl") is None
    assert paper_index.compute(_frame(), 10, 20, league="nfl") is not None
    assert paper_index.compute(_frame(), 10, 20, league="cfb") is not None
    assert paper_index.compute(_frame(), 10, 20) is not None


def test_each_league_shares_differ_on_the_same_plays():
    # two fits, two weight vectors, two league PPO neutrals: the same frame
    # must not produce the college share under the NFL name
    cfb = paper_index.compute(_frame(), 10, 20, league="cfb")
    nfl = paper_index.compute(_frame(), 10, 20, league="nfl")
    assert cfb is not None and nfl is not None
    assert cfb["homeShare"] != nfl["homeShare"]


def test_avg_start_ep_is_null_without_drives():
    assert paper_index.avg_start_ep(pl.DataFrame(), 10) is None
    assert paper_index.avg_start_ep(_frame(), 999) is None  # a team with no snaps in the frame


def test_add_start_ep_stamps_every_row():
    rows = [{"pos_team": 10}, {"pos_team": 999}]
    paper_index.add_start_ep(rows, _frame())
    inputs = paper_index.team_inputs(_frame(), 10)
    assert inputs is not None
    assert rows[0]["avg_start_ep"] == pytest.approx(inputs["avgStartEp"], abs=1e-9)
    assert rows[1]["avg_start_ep"] is None


def test_add_start_ep_keeps_the_package_value():
    # sportsdataverse-py ships avg_start_ep in the drives box (sportsdataverse-py#836);
    # the helper only fills rows that lack it, i.e. on a lock from before that merge
    rows = [{"pos_team": 10, "avg_start_ep": 1.23}, {"pos_team": 10, "avg_start_ep": None}, {"pos_team": 10}]
    paper_index.add_start_ep(rows, _frame())
    assert rows[0]["avg_start_ep"] == 1.23
    assert rows[1]["avg_start_ep"] is None
    assert rows[2]["avg_start_ep"] == pytest.approx(paper_index.avg_start_ep(_frame(), 10), abs=1e-12)


def test_a_window_values_a_carried_over_drive_at_its_real_start():
    # team 10's drive a starts at the 75 in period 1 and is still going in period 2
    # (its period-2 snap is at the 40); drive b is all period 2
    frame = _frame().with_columns(period=pl.Series([1, 1, 2, 2, 1, 1, 2, 2]))
    whole = paper_index.avg_start_ep(frame, 10)
    assert paper_index.avg_start_ep(frame, 10, window=pl.col("period") == 2) == pytest.approx(whole, abs=1e-12)
    naive = paper_index.avg_start_ep(frame.filter(pl.col("period") == 2), 10)
    assert naive != pytest.approx(whole, abs=1e-6)
    only_a = paper_index.avg_start_ep(frame.filter(pl.col("drive.id") == "a"), 10)
    assert paper_index.avg_start_ep(frame, 10, window=pl.col("period") == 1) == pytest.approx(only_a, abs=1e-12)
    assert paper_index.avg_start_ep(frame, 10, window=pl.col("period") == 3) is None
