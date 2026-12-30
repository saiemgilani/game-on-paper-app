"""CFB playoff projection: sportsdataverse-py season sims + the season's CFP rules.

sportsdataverse-py's ``cfb_simulations`` plays out the rest of the regular season and
the conference title games (its cfbseedR tiebreakers pick each title game not yet on the
schedule; a scheduled one is played as given, a finished one decides its champion). This module
replaces two pieces:

* selection, by the committee's ranking or this module's stand-in for it. In 2026 the four P4
  champions are in, plus the highest-ranked team of the other six conferences (champion or
  not), plus Notre Dame when it ranks in the top 12; the rest are at-large. An automatic
  qualifier ranked outside the top 12 takes the lowest seeds.
  From 2027 the field is 24 teams: the same automatic qualifiers without Notre Dame's bid, and the
  power conferences play no title game (sportsdataverse-py takes their champion from the standings).
  The CFP has not said where a qualifier ranked below 24th is seeded; the 12-team rule is kept.
  https://www.ncaa.com/news/football/article/2026-11-10/college-football-playoff-expand-24-teams-2027-28-season
  https://www.ncaa.com/news/football/article/2026-08-11/how-college-football-playoff-works-schedule-selections-rankings-byes-and-more
* the bracket: sdv-py reseeds every round. The CFP bracket is fixed (1 v 8/9, 2 v 7/10,
  3 v 6/11, 4 v 5/12; no reseeding), with first-round games at the higher seed. The 24-team one
  has eight byes and a second round, 1 v 16/17 to 8 v 9/24, also at the higher seed.

Every game, simulated or projected, is priced by GOP's fitted pregame model on the team
summaries' net_adj_epa, so a matchup here reads the same as on the game page. Ratings
stay fixed through a simulated season.
"""

import hashlib
import json
import math
import threading
from collections import OrderedDict
from typing import NamedTuple, TypedDict

import numpy as np
import polars as pl
from sportsdataverse.cfb.cfb_simulations import cfb_simulations


class TeamProjection(TypedDict):
    """Team metadata and the simulation columns used to seed the field."""

    team_id: str
    name: str
    conference: str
    rating: float
    record: list[int]
    win_out: float
    wins: float
    losses: float
    conf_title: float
    playoff: float
    bye: float
    avg_seed: float | None
    champion: float


P4 = ("ACC", "Big Ten", "Big 12", "SEC")
G6 = (
    "American Athletic",
    "Conference USA",
    "Mid-American",
    "Mountain West",
    "Pac-12",
    "Sun Belt",
)
NOTRE_DAME = "87"
FIELD = 12
FIELD_24_FROM = 2027  # 24 teams, no Notre Dame bid
LAST_OUT = 4
# ponytail: committee stand-in = rating minus a fixed price per loss. 0.08 net_adj_epa is
# about 3.9 points of margin: a one-loss team outranks an equal two-loss team, and a
# four-loss team needs a much better rating to get in. Fit it to past CFP rankings if the
# committee's order ever matters beyond who's in.
LOSS_PENALTY = 0.08
# FCS opponents have no net_adj_epa; price them below every FBS team.
FCS_RATING_GAP = 0.15
SIMS = 1000  # ~10 s on one core; the tiebreakers dominate (sdv-py cfb_standings runs twice)
SIMS_MAX = 10000
# first round: (higher seed, lower seed); quarterfinals: the bye seed and the first-round
# game it meets; semifinals: the quarterfinals that meet
FIRST_ROUND = ((5, 12), (6, 11), (7, 10), (8, 9))
QUARTERS = ((1, 3), (2, 2), (3, 1), (4, 0))  # (bye seed, index into FIRST_ROUND)
SEMIS = ((0, 3), (1, 2))  # indexes into QUARTERS


class Bracket(NamedTuple):
    """A fixed bracket: its opening games, the bye seed each winner meets, and the later pairings."""

    first: tuple  # (higher seed, lower seed)
    byes: tuple  # (bye seed, index into first)
    later: tuple  # per later round, the pairs of games (indexes into the round before) that meet
    campus: int  # rounds at the better seed's home


BRACKETS = {
    12: Bracket(FIRST_ROUND, QUARTERS, (SEMIS, ((0, 1),)), 1),
    24: Bracket(
        tuple((s, 33 - s) for s in range(9, 17)),
        tuple((s, 8 - s) for s in range(1, 9)),
        (((0, 7), (1, 6), (2, 5), (3, 4)), ((0, 3), (1, 2)), ((0, 1),)),
        2,
    ),
}
ROUNDS = ("second", "quarterfinal", "semifinal", "final", "champion")


def field_size(season):
    """Teams in that season's playoff."""
    return 24 if season >= FIELD_24_FROM else FIELD


def _norm_cdf(x):
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


class Model:
    """GOP's pregame model: margin = scale * (home - away) + hfa off neutral sites."""

    def __init__(self, scale, hfa, sd):
        self.scale, self.hfa, self.sd = float(scale), float(hfa), float(sd)

    def margin(self, home, away, neutral):
        return self.scale * (home - away) + (0.0 if neutral else self.hfa)

    def win_prob(self, home, away, neutral):
        return _norm_cdf(self.margin(home, away, neutral) / self.sd)


def _compute_results(ratings, model):
    """An sdv-py ``compute_results`` that prices each game with GOP's model."""
    rating_frame = pl.DataFrame({"team": list(ratings), "_r": list(ratings.values())})

    def compute(teams, games, week_num, *, rng, **_):
        g = (
            games.join(
                rating_frame.rename({"team": "home_team", "_r": "_rh"}),
                on="home_team",
                how="left",
            )
            .join(
                rating_frame.rename({"team": "away_team", "_r": "_ra"}),
                on="away_team",
                how="left",
            )
            .with_columns(
                (
                    model.scale * (pl.col("_rh") - pl.col("_ra"))
                    + pl.when(pl.col("neutral") == 0).then(model.hfa).otherwise(0.0)
                ).alias("_m")
            )
        )
        draw = g["_m"].to_numpy() + rng.normal(0.0, model.sd, g.height)
        # no ties: a margin that rounds to 0 goes by its sign, so P(home win) = win_prob
        draw = np.where(np.round(draw) == 0, np.where(draw >= 0, 1.0, -1.0), np.round(draw))
        g = g.with_columns(
            pl.when((pl.col("week") == week_num) & pl.col("result").is_null())
            .then(pl.Series("_s", draw, dtype=pl.Float64))
            .otherwise(pl.col("result"))
            .alias("result")
        )
        return {"teams": teams, "games": g.select(games.columns)}

    return compute


def _inputs(payload):
    """Engine frames + ratings from the request (Data API schedule + team summaries)."""
    fbs = {
        str(t["team_id"]): t
        for t in payload["teams"]
        if t.get("net_adj_epa") is not None
    }
    floor = min(t["net_adj_epa"] for t in fbs.values()) - FCS_RATING_GAP
    rows, fcs = [], set()
    for g in payload["games"]:
        if g.get("season_type", "regular") != "regular":
            continue
        home, away = str(g["home_id"]), str(g["away_id"])
        fcs.update(t for t in (home, away) if t not in fbs)
        # a conference title game, as sdv-py's cfb_games_from_schedule tags it: the engine
        # builds none for its conference, and a finished one crowns its winner in every sim
        title = (
            "championship" in (g.get("notes") or "").lower()
            and home in fbs
            and away in fbs
            and fbs[home]["conference"] == fbs[away]["conference"]
        )
        done = (
            bool(g.get("completed"))
            and g.get("home_points") is not None
            and g.get("away_points") is not None
        )
        rows.append(
            {
                "season": int(payload["season"]),
                "week": int(g["week"]),
                "game_type": "CONF_CHAMP" if title else "REG",
                "home_team": home,
                "away_team": away,
                "result": float(g["home_points"] - g["away_points"]) if done else None,
                "neutral": 1 if g.get("neutral_site") else 0,
            }
        )
    games = pl.DataFrame(
        rows,
        schema={
            "season": pl.Int64,
            "week": pl.Int64,
            "game_type": pl.Utf8,
            "home_team": pl.Utf8,
            "away_team": pl.Utf8,
            "result": pl.Float64,
            "neutral": pl.Int64,
        },
    )
    # FCS teams carry no conference, so the engine never builds them a title game
    teams = pl.DataFrame(
        {
            "team": list(fbs) + sorted(fcs),
            "conference": [
                t["conference"] if t["conference"] != "FBS Independents" else None
                for t in fbs.values()
            ]
            + [None] * len(fcs),
        },
        schema={"team": pl.Utf8, "conference": pl.Utf8},
    )
    ratings = {k: float(t["net_adj_epa"]) for k, t in fbs.items()} | {
        k: floor for k in fcs
    }
    return games, teams, ratings, fbs


def select_field(rows, season=2026):
    """The season's field from one simulated (or real) outcome, by its rules (2026's or 2027's).

    ``rows``: ``{team: (score, conference, conf_champ)}`` for FBS teams, ``score`` being the
    committee stand-in (higher is better). Returns ``(seeds, last_out, auto)``: team ids, seed 1 first; ``auto`` the automatic qualifiers.
    """
    size = field_size(season)
    order = sorted(rows, key=lambda t: -rows[t][0])
    rank = {t: i + 1 for i, t in enumerate(order)}
    auto = [t for t in order if rows[t][2] and rows[t][1] in P4]
    g6 = [t for t in order if rows[t][1] in G6]  # champion or not, from 2026
    auto += g6[:1]
    if season < FIELD_24_FROM and NOTRE_DAME in rank and rank[NOTRE_DAME] <= size:
        auto.append(NOTRE_DAME)
    rest = [t for t in order if t not in auto]
    at_large = rest[: size - len(auto)]
    field = sorted(
        auto + at_large, key=lambda t: (t in auto and rank[t] > size, rank[t])
    )
    return field, rest[size - len(auto) : size - len(auto) + LAST_OUT], set(auto)


def committee_rows(ranking, teams_out, title_winners=()):
    """``select_field`` rows from the committee's ranking, as if the season ended today.

    ``ranking``: team ids, the committee's No. 1 first. Its order is the score. A conference
    whose title game has been played has its winner (``title_winners``) as champion; until
    then its highest-ranked team stands in (the CFP's own "if the season ended today"
    convention). Unranked teams sort below every ranked one, by the page's stand-in (rating
    minus the loss penalty on today's record), which only matters when the committee ranks
    no team from the other six conferences.
    """
    pos = {t: i for i, t in enumerate(ranking)}
    score = {
        r["team_id"]: (
            len(ranking) - pos[r["team_id"]] + 100.0
            if r["team_id"] in pos
            else r["rating"] - LOSS_PENALTY * r["record"][1]
        )
        for r in teams_out
    }
    conf = {r["team_id"]: r["conference"] for r in teams_out}
    decided = {conf[t]: t for t in title_winners if t in conf}
    best = {}
    for t, v in score.items():
        if conf[t] in P4 + G6 and v > score.get(best.get(conf[t]), float("-inf")):
            best[conf[t]] = t
    champs = set((best | decided).values())
    return {t: (score[t], conf[t], t in champs) for t in score}


def _field_out(field, auto, reach):
    return [
        {"seed": i, "team_id": t, "auto": t in auto, "reach": reach[i]}
        for i, t in enumerate(field, start=1)
    ]


def _bracket_probs(seeds, ratings, model):
    """Per-team round probabilities through a fixed bracket, exactly (no sampling)."""
    bracket = BRACKETS[len(seeds)]
    rounds = ROUNDS[-(len(bracket.later) + 2) :]
    r = {s: ratings[t] for s, t in enumerate(seeds, start=1)}

    def p(a, b, home):
        return model.win_prob(r[a], r[b], neutral=not home)

    reach = {s: {rounds[0]: 1.0 if s <= len(bracket.byes) else 0.0} for s in r}
    for hi, lo in bracket.first:
        reach[hi][rounds[0]] = p(hi, lo, True)
        reach[lo][rounds[0]] = 1.0 - reach[hi][rounds[0]]

    def advance(groups, src, dst, campus):
        # on campus the better seed is at home, whichever side of the pairing it came from
        def beats(s, o):
            return p(s, o, True) if s < o else 1.0 - p(o, s, True)

        for a, b in groups:
            for side, other in ((a, b), (b, a)):
                for s in side:
                    reach[s][dst] = reach[s][src] * sum(
                        reach[o][src] * (beats(s, o) if campus else p(s, o, False)) for o in other
                    )

    games = [((bye,), bracket.first[i]) for bye, i in bracket.byes]
    for k, (src, dst) in enumerate(zip(rounds, rounds[1:])):
        advance(games, src, dst, campus=k + 2 <= bracket.campus)
        if k < len(bracket.later):
            sides = [a + b for a, b in games]
            games = [(sides[a], sides[b]) for a, b in bracket.later[k]]
    return reach


def _sim_bracket(seed_matrix, ratings_matrix, model, rng):
    """Play the fixed bracket for every sim at once; returns the champion's seed index per sim."""
    n, size = seed_matrix.shape
    bracket = BRACKETS[size]

    def play(a, b, home):
        # a, b: column indexes per sim (0-based seed positions)
        ra, rb = ratings_matrix[np.arange(n), a], ratings_matrix[np.arange(n), b]
        m = model.scale * (ra - rb) + (model.hfa if home else 0.0)
        win = rng.normal(m, model.sd) > 0
        return np.where(win, a, b)

    # a bye seed is better than every seed that opens, so it is the home side of an on-campus second round
    fr = [play(np.full(n, hi - 1), np.full(n, lo - 1), True) for hi, lo in bracket.first]
    alive = [play(np.full(n, bye - 1), fr[i], bracket.campus > 1) for bye, i in bracket.byes]
    for pairs in bracket.later:
        alive = [play(alive[a], alive[b], False) for a, b in pairs]
    return alive[0]


def project(payload):
    model = Model(**payload["model"])
    season = int(payload["season"])
    size = field_size(season)
    byes = len(BRACKETS[size].byes)
    sims = max(100, min(int(payload.get("sims") or SIMS), SIMS_MAX))
    games, teams, ratings, fbs = _inputs(payload)
    # the bracket's own stream: cfb_simulations seeds default_rng(seed) itself, and sharing it
    # would replay the season's first draws in the bracket
    rng = np.random.default_rng(np.random.SeedSequence(int(payload.get("seed", 0))).spawn(1)[0])
    out = cfb_simulations(
        games,
        teams,
        _compute_results(ratings, model),
        simulations=sims,
        sim_include="CONF",
        seed=int(payload.get("seed", 0)),
    )
    st = (
        out["standings"]
        .filter(pl.col("team").is_in(list(fbs)))
        .select(
            "sim",
            "team",
            "conference",
            "wins",
            "losses",
            pl.col("conf_champ").fill_null(False),
        )
        .with_columns(
            (
                pl.col("team").replace_strict(ratings, return_dtype=pl.Float64)
                - LOSS_PENALTY * pl.col("losses")
            ).alias("score")
        )
    )

    # each sim's field, seeded
    seeds = np.empty((sims, size), dtype=object)
    for i, ((sim,), part) in enumerate(st.partition_by("sim", as_dict=True).items()):
        rows = {
            t: (s, c, ch)
            for t, s, c, ch in part.select(
                "team", "score", "conference", "conf_champ"
            ).iter_rows()
        }
        seeds[i] = select_field(rows, season)[0]
    ratings_matrix = np.vectorize(ratings.get)(seeds).astype(float)
    champ = seeds[np.arange(sims), _sim_bracket(seeds, ratings_matrix, model, rng)]

    seed_frame = pl.DataFrame(
        {
            "team": seeds.ravel().astype(str),
            "seed": np.tile(np.arange(1, size + 1), sims),
        }
    )
    per_team = st.group_by("team").agg(
        pl.col("wins").mean().alias("wins"),
        pl.col("losses").mean().alias("losses"),
        pl.col("conf_champ").cast(pl.Float64).mean().alias("conf_title"),
    )
    seeded = seed_frame.group_by("team").agg(
        (pl.len() / sims).alias("playoff"),
        ((pl.col("seed") <= byes).sum() / sims).alias("bye"),
        pl.col("seed").mean().alias("avg_seed"),
    )
    champs = (
        pl.DataFrame({"team": champ.astype(str)})
        .group_by("team")
        .agg((pl.len() / sims).alias("champion"))
    )

    # win-out and current record are exact from the schedule
    played = games.filter(pl.col("result").is_not_null())
    left = games.filter(pl.col("result").is_null())
    record, win_out = {t: [0, 0] for t in fbs}, {t: 1.0 for t in fbs}
    for h, a, res in played.select("home_team", "away_team", "result").iter_rows():
        for t, won in ((h, res > 0), (a, res < 0)):
            if t in record:
                record[t][0 if won else 1] += 1
    for h, a, neu in left.select("home_team", "away_team", "neutral").iter_rows():
        ph = model.win_prob(ratings[h], ratings[a], bool(neu))
        if h in win_out:
            win_out[h] *= ph
        if a in win_out:
            win_out[a] *= 1.0 - ph

    table = (
        per_team.join(seeded, on="team", how="left")
        .join(champs, on="team", how="left")
        .with_columns(pl.col("playoff", "bye", "champion").fill_null(0.0))
        .sort(["playoff", "conf_title", "wins"], descending=True)
    )
    teams_out: list[TeamProjection] = [
        {
            "team_id": t,
            "name": fbs[t]["pos_team"],
            "conference": fbs[t]["conference"],
            "rating": ratings[t],
            "record": record[t],
            "win_out": win_out[t],
            "wins": row["wins"],
            "losses": row["losses"],
            "conf_title": row["conf_title"],
            "playoff": row["playoff"],
            "bye": row["bye"],
            "avg_seed": row["avg_seed"],
            "champion": row["champion"],
        }
        for row in table.iter_rows(named=True)
        for t in [row["team"]]
    ]

    # the projected field: the same rules on the average season, each conference's
    # champion being its likeliest one
    likeliest = {}
    for row in teams_out:
        c = row["conference"]
        if c in P4 + G6 and row["conf_title"] > likeliest.get(c, (None, -1.0))[1]:
            likeliest[c] = (row["team_id"], row["conf_title"])
    champs_proj = {t for t, _ in likeliest.values()}
    rows = {
        r["team_id"]: (
            r["rating"] - LOSS_PENALTY * r["losses"],
            r["conference"],
            r["team_id"] in champs_proj,
        )
        for r in teams_out
    }
    field, last_out, auto = select_field(rows, season)
    reach = _bracket_probs(field, ratings, model)

    # the committee's field, if the season ended today: its ranking (FBS ids only) through
    # the same rules, priced by the same model
    committee = None
    ranking = [str(t) for t in payload.get("committee") or [] if str(t) in fbs]
    if ranking:
        title_winners = [
            h if res > 0 else a
            for h, a, res in games.filter(
                (pl.col("game_type") == "CONF_CHAMP") & (pl.col("result") != 0)
            )
            .select("home_team", "away_team", "result")
            .iter_rows()
        ]
        if size > FIELD:  # no power title games: a champion every simulated season agrees on has won its league
            title_winners += [t["team_id"] for t in teams_out if t["conference"] in P4 and t["conf_title"] == 1.0]
        c_field, c_last_out, c_auto = select_field(
            committee_rows(ranking, teams_out, title_winners), season
        )
        committee = {
            "ranking": ranking,
            "field": _field_out(c_field, c_auto, _bracket_probs(c_field, ratings, model)),
            "last_out": c_last_out,
        }
    # the committee's announced bracket, once out (the site reads ESPN's "CFP Seedings"): those
    # teams in seed order, priced by the same model. No AQ marks: the feed carries none, and the sims'
    # conference champions are not the real ones (they replay every title game)
    official = None
    seeds = [str(t) for t in payload.get("seeds") or []]
    if len(seeds) == size and len(set(seeds)) == size and all(t in fbs for t in seeds):
        official = {"field": _field_out(seeds, set(), _bracket_probs(seeds, ratings, model))}
    return {
        "season": season,
        "sims": sims,
        "loss_penalty": LOSS_PENALTY,
        "field": _field_out(field, auto, reach),
        "last_out": last_out,
        "teams": teams_out,
        "committee": committee,
        "official": official,
    }


# --- one simulation per payload per worker -----------------------------------------------------
# The site caches the answer in KV, but a new ingest or committee ranking changes its key, and the
# cold renders that follow all miss together. Concurrent identical payloads share one run here (its
# answer or its error), and the last few answers are reused, so a burst costs at most one simulation
# per worker process, even when that one fails.
_MEMO_SIZE = 4
# the site gives up after 60 s (astro/src/resources/playoff.ts PROJECTION_TIMEOUT_MS): a waiter
# never outlives its caller
PROJECT_WAIT_S = 60
_memo_lock = threading.Lock()
_memo = OrderedDict()
_running = {}


class _Flight:
    def __init__(self):
        self.done = threading.Event()
        self.result = None
        self.error = None


def project_once(payload):
    """``project`` with per-worker single-flight and a small memo of recent answers."""
    key = hashlib.sha256(
        json.dumps(payload, sort_keys=True, default=str).encode()
    ).hexdigest()
    with _memo_lock:
        if key in _memo:
            _memo.move_to_end(key)
            return _memo[key]
        flight = _running.get(key)
        owner = flight is None
        if owner:
            flight = _running[key] = _Flight()
    if not owner:
        if not flight.done.wait(PROJECT_WAIT_S):
            raise TimeoutError("the identical projection in flight is still running")
        if flight.error is not None:
            raise flight.error
        return flight.result
    try:
        flight.result = project(payload)
        with _memo_lock:
            _memo[key] = flight.result
            while len(_memo) > _MEMO_SIZE:
                _memo.popitem(last=False)
        return flight.result
    except Exception as e:  # shared with every waiter, never retried by each of them
        flight.error = e
        raise
    finally:
        with _memo_lock:
            _running.pop(key, None)
        flight.done.set()
