"""`POST /cfb/playoff/projection` and the 2026 CFP rules it applies on top of sdv-py's sims."""

import base64
import gzip
import importlib
import itertools
import json
import math
import pathlib

import numpy as np
import polars as pl
import pytest
from sportsdataverse.cfb import cfb_playoff_seeds, model_vars

import playoff_projection as pp

MODEL = pp.Model(scale=48.4590, hfa=2.7110, sd=17.1697)


def rows_for(order, conf=None, champs=()):
    """`select_field` rows for teams listed best first."""
    conf = conf or {}
    return {t: (-i, conf.get(t, "SEC"), t in champs) for i, t in enumerate(order)}


def test_p4_champions_are_in_and_one_ranked_outside_12_takes_the_last_seed():
    order = [f"t{i}" for i in range(1, 31)]
    conf = {
        "t1": "SEC",
        "t2": "Big Ten",
        "t3": "ACC",
        "t20": "Big 12",
        "t25": "Sun Belt",
    }
    seeds, last_out, auto = pp.select_field(
        rows_for(order, conf, champs={"t1", "t2", "t3", "t20", "t25"})
    )
    assert len(seeds) == 12
    assert auto == {"t1", "t2", "t3", "t20", "t25"}
    # straight seeding inside the top 12, then the automatic qualifiers ranked below it
    assert seeds == [
        "t1",
        "t2",
        "t3",
        "t4",
        "t5",
        "t6",
        "t7",
        "t8",
        "t9",
        "t10",
        "t20",
        "t25",
    ]
    assert last_out == ["t11", "t12", "t13", "t14"]


def test_only_the_highest_ranked_g6_team_gets_the_fifth_bid_champion_or_not():
    order = [f"t{i}" for i in range(1, 31)]
    conf = {
        "t1": "SEC",
        "t2": "Big Ten",
        "t3": "ACC",
        "t4": "Big 12",
        "t15": "Mountain West",
        "t16": "Sun Belt",
    }
    # t15 lost its title game; t16 won its own
    seeds, _, auto = pp.select_field(
        rows_for(order, conf, champs={"t1", "t2", "t3", "t4", "t16"})
    )
    assert "t15" in seeds and "t16" not in seeds
    assert auto == {"t1", "t2", "t3", "t4", "t15"}


def test_notre_dame_is_automatic_only_inside_the_top_12():
    nd = pp.NOTRE_DAME
    inside = ["a", "b", nd] + [f"t{i}" for i in range(30)]
    _, _, auto = pp.select_field(rows_for(inside, {nd: None}))
    assert nd in auto
    outside = [f"t{i}" for i in range(12)] + [nd] + [f"u{i}" for i in range(10)]
    seeds, last_out, auto = pp.select_field(rows_for(outside, {nd: None}))
    assert nd not in auto and nd not in seeds and last_out[0] == nd


def test_a_conference_champion_outside_p4_and_g6_is_not_automatic():
    order = [f"t{i}" for i in range(30)]
    _, _, auto = pp.select_field(rows_for(order, {"t20": None}, champs={"t20"}))
    assert auto == set()


def test_the_bracket_is_fixed_and_the_exact_odds_add_up():
    ratings = {f"s{i}": 0.30 - 0.02 * i for i in range(1, 13)}
    reach = pp._bracket_probs(list(ratings), ratings, MODEL)
    for rnd, teams in (
        ("quarterfinal", 8),
        ("semifinal", 4),
        ("final", 2),
        ("champion", 1),
    ):
        assert sum(r[rnd] for r in reach.values()) == pytest.approx(teams)
    # a bye seed is in the quarterfinal; 1 and 8/9 share a quarterfinal, so 1 never meets 4 before the semifinal
    assert reach[1]["quarterfinal"] == 1.0 and reach[5]["quarterfinal"] < 1.0


def test_the_simulated_bracket_matches_the_exact_odds():
    ratings = {f"s{i}": 0.30 - 0.02 * i for i in range(1, 13)}
    exact = pp._bracket_probs(list(ratings), ratings, MODEL)
    n = 40000
    seeds = np.array([list(ratings)] * n, dtype=object)
    r = np.array([list(ratings.values())] * n)
    champ = pp._sim_bracket(seeds, r, MODEL, np.random.default_rng(1))
    sim = np.bincount(champ, minlength=12) / n
    for s in range(1, 13):
        assert sim[s - 1] == pytest.approx(exact[s]["champion"], abs=0.01)


def test_the_24_team_bracket_pairs_adds_up_and_matches_its_simulation():
    first, byes, later, campus = pp.BRACKETS[24]
    assert first == ((9, 24), (10, 23), (11, 22), (12, 21), (13, 20), (14, 19), (15, 18), (16, 17))
    assert [(bye, first[i]) for bye, i in byes] == [(s, (17 - s, 16 + s)) for s in range(1, 9)]
    assert (len(later), campus) == (3, 2)
    ratings = {f"s{i}": 0.30 - 0.01 * i for i in range(1, 25)}
    exact = pp._bracket_probs(list(ratings), ratings, MODEL)
    for rnd, teams in (("second", 16), ("quarterfinal", 8), ("semifinal", 4), ("final", 2), ("champion", 1)):
        assert sum(r[rnd] for r in exact.values()) == pytest.approx(teams)
    assert [s for s in exact if exact[s]["second"] == 1.0] == list(range(1, 9))
    # the second round is on campus: seed 1's chance there is each opponent's with the home edge
    want = sum(exact[o]["second"] * MODEL.win_prob(ratings["s1"], ratings[f"s{o}"], False) for o in (16, 17))
    assert exact[1]["quarterfinal"] == pytest.approx(want)
    n = 40000
    champ = pp._sim_bracket(
        np.array([list(ratings)] * n, dtype=object), np.array([list(ratings.values())] * n), MODEL, np.random.default_rng(1)
    )
    sim = np.bincount(champ, minlength=24) / n
    for s in range(1, 25):
        assert sim[s - 1] == pytest.approx(exact[s]["champion"], abs=0.01)


def test_the_2027_field_has_24_teams_and_no_notre_dame_bid():
    nd = pp.NOTRE_DAME
    order = [f"t{i}" for i in range(1, 24)] + [nd] + [f"u{i}" for i in range(10)]
    conf = {nd: None, "u3": "ACC", "u5": "Sun Belt"}
    seeds, last_out, auto = pp.select_field(rows_for(order, conf, champs={"u3"}), 2027)
    assert len(seeds) == 24 and seeds[22:] == ["u3", "u5"] and auto == {"u3", "u5"}
    assert last_out[:2] == ["t23", nd]


def _league():
    """Five 4-team conferences, a round robin in each (half of it played), one ND game."""
    confs = ["SEC", "Big Ten", "ACC", "Big 12", "Sun Belt"]
    teams, games, tid = [], [], itertools.count(100)
    for c in confs:
        ids = [next(tid) for _ in range(4)]
        teams += [
            {
                "team_id": i,
                "pos_team": f"T{i}",
                "conference": c,
                "net_adj_epa": 0.3 - 0.003 * (i - 100),
            }
            for i in ids
        ]
        for k, (h, a) in enumerate(itertools.combinations(ids, 2)):
            done = k < 3
            games.append(
                {
                    "week": k + 1,
                    "season_type": "regular",
                    "completed": done,
                    "neutral_site": False,
                    "home_id": h,
                    "away_id": a,
                    "home_points": 28 if done else None,
                    "away_points": 21 if done else None,
                }
            )
    teams.append(
        {
            "team_id": 87,
            "pos_team": "Notre Dame",
            "conference": "FBS Independents",
            "net_adj_epa": 0.25,
        }
    )
    games.append(
        {
            "week": 6,
            "season_type": "regular",
            "completed": False,
            "neutral_site": True,
            "home_id": 87,
            "away_id": 999,
            "home_points": None,
            "away_points": None,
        }
    )  # an FCS opponent
    return {
        "season": 2026,
        "sims": 100,
        "seed": 3,
        "model": {"scale": 48.4590, "hfa": 2.7110, "sd": 17.1697},
        "teams": teams,
        "games": games,
    }


def test_project_on_a_small_league():
    out = pp.project(_league())
    assert out["sims"] == 100
    assert [f["seed"] for f in out["field"]] == list(range(1, 13))
    by_id = {t["team_id"]: t for t in out["teams"]}
    assert "999" not in by_id  # FCS teams are opponents, never rows
    assert sum(t["playoff"] for t in out["teams"]) == pytest.approx(12)
    assert sum(t["champion"] for t in out["teams"]) == pytest.approx(1)
    for c in ("SEC", "Big Ten", "ACC", "Big 12", "Sun Belt"):
        assert sum(
            t["conf_title"] for t in out["teams"] if t["conference"] == c
        ) == pytest.approx(1)
    # Notre Dame's one game left is against FCS on a neutral field: win-out is that game's exact odds
    nd = by_id["87"]
    assert nd["record"] == [0, 0]
    floor = min(t["net_adj_epa"] for t in _league()["teams"]) - pp.FCS_RATING_GAP
    assert nd["win_out"] == pytest.approx(
        0.5 * (1 + math.erf(MODEL.margin(0.25, floor, True) / MODEL.sd / math.sqrt(2)))
    )
    # the first team played three home wins; its record counts them
    assert by_id["100"]["record"] == [3, 0]


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as mod

    importlib.reload(mod)
    return mod.app.test_client()


def auth(tok="secret"):
    return {"Authorization": "Bearer " + base64.b64encode(tok.encode()).decode()}


def test_the_route_is_authenticated_and_rejects_a_bad_payload(client):
    assert client.post("/cfb/playoff/projection", json=_league()).status_code == 401
    assert (
        client.post(
            "/cfb/playoff/projection", json={"season": 2026}, headers=auth()
        ).status_code
        == 400
    )


def test_the_route_answers_the_projection(client):
    res = client.post("/cfb/playoff/projection", json=_league(), headers=auth())
    assert res.status_code == 200
    body = res.get_json()
    assert len(body["field"]) == 12 and len(body["last_out"]) <= 4


def test_seed_1_meets_seed_4_in_the_semifinal_and_seed_2_only_in_the_final():
    even = {f"s{i}": 0.1 for i in range(1, 13)}
    strong4 = dict(even, s4=2.0)
    base = pp._bracket_probs(list(even), even, MODEL)
    rigged = pp._bracket_probs(list(strong4), strong4, MODEL)
    assert rigged[1]["semifinal"] == pytest.approx(base[1]["semifinal"])
    assert rigged[1]["final"] < 0.01
    assert rigged[2]["final"] == pytest.approx(base[2]["final"])


def test_a_simulated_game_is_won_at_the_model_s_odds():
    # a near-even game, where a margin that rounds to 0 matters: it must go by its sign,
    # not to the favourite, or the favourite wins more often than win_prob says
    import polars as pl

    ratings = {"a": 0.005, "b": 0.0}
    n = 100_000  # ~0.16 pt SE; the favourite bias this guards is ~1.2 pt
    games = pl.DataFrame(
        {
            "week": [1] * n,
            "home_team": ["a"] * n,
            "away_team": ["b"] * n,
            "result": [None] * n,
            "neutral": [1] * n,
        },
        schema={"week": pl.Int64, "home_team": pl.Utf8, "away_team": pl.Utf8, "result": pl.Float64, "neutral": pl.Int64},
    )
    out = pp._compute_results(ratings, MODEL)(None, games, 1, rng=np.random.default_rng(7))
    res = out["games"]["result"]
    assert (res == 0).sum() == 0
    assert abs((res > 0).mean() - MODEL.win_prob(0.005, 0.0, True)) < 0.006


# --- the committee's field: its ranking, if the season ended today ---------------------------
def _team(t, conf, rating=0.0, losses=0):
    return {"team_id": t, "conference": conf, "rating": rating, "record": [8 - losses, losses]}


def test_committee_rows_follow_the_ranking_and_crown_each_conference_s_highest_ranked():
    teams = [_team("a", "SEC", 0.1), _team("b", "SEC", 0.3), _team("c", "Big Ten"),
             _team("d", "Sun Belt", 0.2), _team("e", "Sun Belt", 0.25, losses=2)]
    rows = pp.committee_rows(["b", "a", "c"], teams)
    # ranked teams outrank every unranked one, in the committee's order
    assert sorted(rows, key=lambda t: -rows[t][0])[:3] == ["b", "a", "c"]
    assert rows["b"][2] and not rows["a"][2] and rows["c"][2]
    # no Sun Belt team is ranked: the stand-in (rating - penalty x losses) picks its champion
    assert rows["d"][2] and not rows["e"][2]
    assert rows["d"][0] < rows["c"][0]
    # a played title game crowns its winner, ranked or not, over the highest-ranked team
    rows = pp.committee_rows(["b", "a", "c"], teams, title_winners=["a", "e"])
    assert rows["a"][2] and not rows["b"][2] and rows["e"][2] and not rows["d"][2]


FIXTURE_2026_1206 = "playoff_projection_2026_1206.json.gz"


def _real_2026_after_title_games():
    """The real inputs on 2026-12-06: every conference title game played (Data API schedule
    with its notes, team summaries) and the committee's 2026-12-01 ranking, which ranks no
    team of the other six conferences."""
    path = pathlib.Path(__file__).parent / "fixtures" / FIXTURE_2026_1206
    return json.loads(gzip.decompress(path.read_bytes()))


def test_played_title_games_decide_the_champions_in_both_fields():
    out = pp.project({**_real_2026_after_title_games(), "sims": 100, "seed": 1})
    by_id = {t["team_id"]: t for t in out["teams"]}
    # each conference's title game winner, not a re-simulated title game
    champs = {"61", "154", "84", "254", "55", "290", "68", "167", "2649", "2636"}
    assert {t for t, r in by_id.items() if r["conf_title"] == 1.0} == champs
    # Liberty lost the Conference USA title game to Jacksonville State
    assert by_id["2335"]["conf_title"] == 0.0
    g6 = {t for t, r in by_id.items() if r["conference"] in pp.G6}
    for field in (out["field"], out["committee"]["field"]):
        auto = {f["team_id"] for f in field if f["auto"]}
        # the four P4 title game winners (not Miami, ranked above Wake Forest; not Iowa, above Indiana)
        assert {"61", "154", "84", "254"} <= auto and not {"2390", "2294"} & auto
        assert len(auto & g6) == 1
    # the committee ranks no team of the other six conferences: the bid goes to the best stand-in among
    # them, Liberty, though it lost its title game
    assert not g6 & set(out["committee"]["ranking"])
    stand_in = {t: by_id[t]["rating"] - pp.LOSS_PENALTY * by_id[t]["record"][1] for t in g6}
    g6_bid = {f["team_id"] for f in out["committee"]["field"] if f["auto"]} & g6
    assert g6_bid == {max(stand_in, key=stand_in.__getitem__)} == {"2335"}


def test_project_adds_the_committee_field_only_when_given_a_ranking():
    league = _league()
    assert pp.project(league)["committee"] is None
    order = [str(t["team_id"]) for t in league["teams"]][::-1]
    out = pp.project({**league, "committee": [*order, 999, "unknown"]})
    c = out["committee"]
    assert c["ranking"] == order  # the FCS opponent and an unknown id are dropped
    assert [f["seed"] for f in c["field"]] == list(range(1, 13))
    assert sum(f["reach"]["champion"] for f in c["field"]) == pytest.approx(1)
    # the same rules as the projection's own field, on the committee's order
    field, last_out, auto = pp.select_field(pp.committee_rows(order, out["teams"]))
    assert [f["team_id"] for f in c["field"]] == field
    assert c["last_out"] == last_out
    assert {f["team_id"] for f in c["field"] if f["auto"]} == auto


def test_project_prices_the_announced_seeds_only_when_given_twelve_known_teams():
    league = _league()
    assert pp.project(league)["official"] is None
    ids = [str(t["team_id"]) for t in league["teams"]]
    seeds = ids[7:19]
    out = pp.project({**league, "seeds": seeds})
    f = out["official"]["field"]
    # the committee's order is the field as given, never re-selected by the rules
    assert [s["team_id"] for s in f] == seeds
    assert [s["seed"] for s in f] == list(range(1, 13))
    assert sum(s["reach"]["champion"] for s in f) == pytest.approx(1)
    # priced exactly as the projection's own field is: given that field as the seeds, the odds are its odds
    own = pp.project(league)["field"]
    again = pp.project({**league, "seeds": [s["team_id"] for s in own]})["official"]["field"]
    assert len(again) == len(own) == 12
    for a, b in zip(again, own):
        assert a["team_id"] == b["team_id"]
        assert a["reach"] == pytest.approx(b["reach"])
    # no AQ marks: the feed carries none, and the sims' champions are not the real ones
    assert not any(s["auto"] for s in again)
    # eleven seeds, a repeat, or an unknown team is no bracket
    for bad in (seeds[:11], [*seeds[:11], seeds[0]], [*seeds[:11], "unknown"]):
        assert pp.project({**league, "seeds": bad})["official"] is None


# --- project_once: one simulation per payload per worker ---------------------------------------
@pytest.fixture
def counted_project(monkeypatch):
    import threading as _t
    calls, gate = [], _t.Event()

    def fake(payload):
        calls.append(payload["n"])
        gate.wait(5)
        return {"answer": payload["n"]}

    monkeypatch.setattr(pp, "project", fake)
    monkeypatch.setattr(pp, "_memo", type(pp._memo)())
    monkeypatch.setattr(pp, "_running", {})
    return calls, gate


def test_concurrent_identical_payloads_share_one_run_and_repeats_hit_the_memo(counted_project):
    import threading as _t
    calls, gate = counted_project
    out = []
    threads = [_t.Thread(target=lambda: out.append(pp.project_once({"n": 1}))) for _ in range(4)]
    for t in threads:
        t.start()
    gate.set()
    for t in threads:
        t.join(5)
    assert calls == [1] and out == [{"answer": 1}] * 4
    assert pp.project_once({"n": 1}) == {"answer": 1} and calls == [1]
    assert pp.project_once({"n": 2}) == {"answer": 2} and calls == [1, 2]


def test_waiters_share_the_owner_s_failure_instead_of_each_retrying(monkeypatch):
    import threading as _t
    monkeypatch.setattr(pp, "_memo", type(pp._memo)())
    monkeypatch.setattr(pp, "_running", {})
    calls, gate = [], _t.Event()

    def failing(payload):
        calls.append(1)
        gate.wait(5)
        raise ValueError("bad payload")

    monkeypatch.setattr(pp, "project", failing)
    errors = []

    def call():
        try:
            pp.project_once({"n": 4})
        except ValueError as e:
            errors.append(e)

    threads = [_t.Thread(target=call) for _ in range(4)]
    for t in threads:
        t.start()
    while not pp._running:
        pass
    import time as _time
    _time.sleep(0.3)  # every caller is waiting on the owner before it fails
    gate.set()
    for t in threads:
        t.join(5)
    assert calls == [1] and len(errors) == 4


def test_a_failed_run_is_not_memoized_and_the_next_call_retries(monkeypatch):
    monkeypatch.setattr(pp, "_memo", type(pp._memo)())
    monkeypatch.setattr(pp, "_running", {})
    attempts = []

    def flaky(payload):
        attempts.append(1)
        if len(attempts) == 1:
            raise ValueError("bad payload")
        return {"ok": True}

    monkeypatch.setattr(pp, "project", flaky)
    with pytest.raises(ValueError):
        pp.project_once({"n": 3})
    assert pp._running == {}
    assert pp.project_once({"n": 3}) == {"ok": True}


def _real_season_as_2027():
    """The real 2026 inputs relabelled 2027, without the power conferences' title games."""
    payload = _real_2026_after_title_games()
    conf = {str(t["team_id"]): t["conference"] for t in payload["teams"]}
    games = [
        g for g in payload["games"]
        if not ("championship" in (g.get("notes") or "").lower() and conf.get(str(g["home_id"])) in pp.P4)
    ]
    assert len(payload["games"]) - len(games) == 4
    return {**payload, "season": 2027, "games": games, "sims": 100, "seed": 1}


def test_a_real_season_projects_24_teams_under_the_2027_rules():
    payload = _real_season_as_2027()
    ids = [str(t["team_id"]) for t in payload["teams"]][:24]
    out = pp.project({**payload, "seeds": ids})
    for field in (out["field"], out["committee"]["field"], out["official"]["field"]):
        assert [f["seed"] for f in field] == list(range(1, 25))
        assert sum(f["reach"]["champion"] for f in field) == pytest.approx(1)
        assert set(field[0]["reach"]) == set(pp.ROUNDS)
    assert [f["team_id"] for f in out["official"]["field"]] == ids
    assert pp.project({**payload, "seeds": ids[:12]})["official"] is None
    assert sum(t["playoff"] for t in out["teams"]) == pytest.approx(24)
    assert sum(t["bye"] for t in out["teams"]) == pytest.approx(8)
    assert sum(t["champion"] for t in out["teams"]) == pytest.approx(1)
    for field in (out["field"], out["committee"]["field"]):
        assert sum(f["auto"] for f in field) == 5
        assert not any(f["auto"] for f in field if f["team_id"] == pp.NOTRE_DAME)


@pytest.mark.skipif(not hasattr(model_vars, "CFB_CFP_24_TEAMS_FROM"), reason="needs sportsdataverse-py's 2027 rules")
def test_the_2027_power_champions_come_from_the_standings():
    out = pp.project(_real_season_as_2027())
    champs = {t["team_id"] for t in out["teams"] if t["conference"] in pp.P4 and t["conf_title"] == 1.0}
    assert len(champs) == 4  # the regular season is over, so every simulated season has the same four
    assert champs <= {f["team_id"] for f in out["committee"]["field"] if f["auto"]}


def test_the_committee_field_is_sdv_py_s_2026_field():
    payload = _real_2026_after_title_games()
    out = pp.project({**payload, "sims": 100, "seed": 1})
    winners = [t["team_id"] for t in out["teams"] if t["conf_title"] == 1.0]
    rows = pp.committee_rows(out["committee"]["ranking"], out["teams"], winners)
    order = sorted(rows, key=lambda t: -rows[t][0])
    standings = pl.DataFrame(
        {
            "sim": 1,
            "team": order,
            "conference": [rows[t][1] for t in order],
            "conf_champ": [rows[t][2] for t in order],
            **{c: [0.0] * len(order) for c in ("win_pct", "sov", "sos", "pd")},
        }
    )
    ranks = pl.DataFrame({"team": order, "rank": range(1, len(order) + 1)})
    ours = [f["team_id"] for f in out["committee"]["field"]]
    for season, same in ((2026, True), (2025, False)):
        theirs = cfb_playoff_seeds(standings, rankings=ranks, season=season).drop_nulls("seed").sort("seed")
        assert (theirs["team"].to_list() == ours) is same
