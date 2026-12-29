# python/tests/test_nba_process_parity.py
"""Compare the full NBA process response with the captured baseline, excluding the additive regulation_periods and excitement keys.

The baseline is from 81dbaf1e. Only prior.home_team_spread was refreshed from
06d88c0c, using the same ESPN capture and the locked SportsDataverse dependency.
The historical WP values predate the clock model. Recompute only those two fields
from the frozen inputs and independent coefficients, retaining exact dictionary equality.
"""

import base64
import gzip
import importlib
import json
import math
import pathlib

import numpy as np
from scipy.special import expit

FIX = pathlib.Path(__file__).parent / "fixtures"
SUMMARY = FIX / "nba_summary_401585607.json.gz"
SNAP = FIX / "nba_process_401585607.payload.json"
ADDED_IN_PR0 = {"regulation_periods", "excitement", "splits", "expected", "gameStory"}  # excitement: BB-G29, splits: BB-G32, expected: BB-G33 (test_game_expected_payload), gameStory: game-story (test_game_story)


class _Resp:
    def __init__(self, payload):
        self._p = payload

    def json(self):
        return self._p


def _body(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as app_mod

    importlib.reload(app_mod)
    from sportsdataverse.nba import nba_pbp

    summary = json.loads(gzip.open(SUMMARY, "rt", encoding="utf-8").read())
    monkeypatch.setattr(
        nba_pbp, "download", lambda url, **kw: _Resp(json.loads(json.dumps(summary)))
    )
    monkeypatch.setattr(app_mod.TEL, "push", lambda *a, **k: None)
    monkeypatch.setattr(app_mod.TEL, "log_error", lambda *a, **k: None)
    monkeypatch.setattr(app_mod, "_emit_dq", lambda *a, **k: None)
    auth = {"Authorization": "Bearer " + base64.b64encode(b"secret").decode()}
    r = app_mod.app.test_client().get("/nba/401585607/process", headers=auth)
    assert r.status_code == 200
    return r.get_json()


def _clock_baseline():
    """SDV #2222, NBA 401585607. Keep coefficients independent of the installed SDK.

    Different BLAS kernels change the last bit of some probabilities. Evaluate
    the reference locally so even the downstream deltas can be compared exactly.
    """
    baseline = json.loads(SNAP.read_text(encoding="utf-8"))
    plays = baseline["plays"]
    assert len(plays) == 450 and plays[-1]["type_text"] == "End Game"
    prior = baseline["prior"]["home_win_prob"]
    log_odds = math.log(prior / (1 - prior))
    seconds = np.array([p["start_game_seconds_remaining"] for p in plays])
    margin = np.array([p["home_score"] - p["away_score"] for p in plays])
    lead = margin / np.sqrt(seconds + 1)
    fraction = seconds / 2880
    prior_fraction = np.maximum(seconds, 60) / 2880
    terms = np.column_stack((
        lead, lead * np.sqrt(fraction), lead * fraction,
        log_odds * np.sqrt(prior_fraction), log_odds * prior_fraction,
    ))
    weights = np.array([
        3.52336358006018, 6.321879018714001, -7.042551827547288,
        2.169056118856894, -0.9885754594584841,
    ])
    probabilities = expit(terms @ weights)
    probabilities[-1] = 1.0  # Orlando won at home
    previous = prior
    for play, probability in zip(plays, probabilities.tolist(), strict=True):
        play["home_win_prob"] = probability
        play["wp_delta"] = probability - previous
        previous = probability
    return baseline


def test_nba_process_payload_is_unchanged(monkeypatch):
    body = _body(monkeypatch)
    # BB-G35 added one per-play key, the assister of a made shot (athlete_id_2); everything else is the snapshot's
    # and it is the assister: on every made field goal, set exactly when the text credits an assist
    makes = [p for p in body["plays"] if p.get("scoring_play") and (p.get("score_value") or 0) >= 2]
    assert makes and all((p.get("athlete_id_2") is not None) == ("assist" in p["text"].lower()) for p in makes)
    body["plays"] = [{k: v for k, v in p.items() if k != "athlete_id_2"} for p in body["plays"]]
    kept = {k: v for k, v in body.items() if k not in ADDED_IN_PR0}
    assert SNAP.exists(), "PR 0 snapshot missing; never regenerate"
    assert kept == _clock_baseline()
