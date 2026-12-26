"""Fit what a point of a team's rating is worth in wins, so /nba/teams/trade can say how many games a new roster would win.

A team's rating is the one /nba/teams/tonight shows (teamRating in astro/src/utils/teamTonight.ts, repeated here): its ten busiest players' daily net
ratings weighted by their minutes a game, nobody over 38, a player without a rating at UNRATED. It is read against the average of the 30 teams that
day. The one number fitted is `win_per_point`, the share of its remaining games a team wins for each point over that average:

  share = 0.5 + win_per_point * (rating - the 30 teams' average)

Split: `win_per_point` is fitted on 2015 to 2021 and scored on 2022 to 2026, on every weekly rating date with at least PLAYED games behind it and LEFT
to go. The file is written only if, on the held-out seasons, the typical miss on the wins left beats calling every team average by more than two standard
errors (clustered by team season) and a line through the results has a slope within 0.2 of 1. A first look at both halves used a close variant of this
rating (every player of the last three weeks, no 38-minute cap), so the held-out seasons were not unseen.

Moving players is the second check, with nothing fitted: in each season's busiest two weeks for moves (2015 to 2026), each team's rating is worked out with
the players it had before and the ones it had after, both at the ratings and minutes from before. The gate: a point of that change goes with a real point
of net rating, within two standard errors of 1 and more than two from 0, and the new roster's rating is closer to the rest of the season than the old one's.

Run (from python/): uv run python tools/fit_team_wins.py [--cache DIR]
Writes ../astro/src/static/team-wins-model.json, which the site reads (src/utils/tradeBuilder.ts).
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

import numpy as np
import polars as pl

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
LOGS = ("nba_stats_player_game_logs", "player_game_logs_{y}.parquet")
RATINGS = ("nba_current_impact", "nba_current_impact_{y}.parquet")
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/team-wins-model.json"
TRAIN, HOLDOUT = range(2015, 2022), range(2022, 2027)
ROTATION, GAME_MINUTES, MOST, MIN_GAMES, FEWEST, UNRATED = 10, 240, 38, 3, 7, -2.0
PLAYED, LEFT = 15, 20
MOVES = dt.timedelta(days=14)


def read(cache: Path, source: tuple[str, str], y: int, inputs: dict[str, dict]) -> pl.DataFrame:
    tag, name = source[0], source[1].format(y=y)
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            path.write_bytes(r.read())
    body = path.read_bytes()
    inputs[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    return pl.read_parquet(path)


def team_rating(players: list[tuple[int, float, float]]) -> float | None:
    """teamRating in astro/src/utils/teamTonight.ts: (id, minutes a game, net) -> the team's net rating."""
    rotation = sorted(players, key=lambda p: (-p[1], p[0]))[:ROTATION]
    if len(rotation) < FEWEST:
        return None
    given, left = [0.0] * len(rotation), float(GAME_MINUTES)
    while left > 1e-6:
        open_ = [p[1] if given[i] < MOST - 1e-9 else 0.0 for i, p in enumerate(rotation)]
        total = sum(open_)
        if total <= 0:
            break
        given = [min(MOST, g + left * o / total) for g, o in zip(given, open_)]
        left = GAME_MINUTES - sum(given)
    return sum(p[2] * g for p, g in zip(rotation, given)) / (GAME_MINUTES / 5)


class Season:
    def __init__(self, cache: Path, y: int, inputs: dict[str, dict]):
        c = pl.col
        self.logs = (read(cache, LOGS, y, inputs).filter(c("season_type").str.to_lowercase().str.contains("regular"))
                     .with_columns(day=c("game_date").str.slice(0, 10).str.to_date()).sort("day"))
        self.ratings = read(cache, RATINGS, y, inputs)
        self.dates = self.ratings["as_of"].unique().sort().to_list()
        games = self.logs.group_by("team_id", "game_id", "day").agg(c("pts").sum(), c("wl").first(), poss=(c("fga") + 0.44 * c("fta") - c("oreb") + c("tov")).sum())
        other = games.select("game_id", opp=c("team_id"), opp_pts=c("pts"), opp_poss=c("poss"))
        self.games = games.join(other, on="game_id").filter(c("team_id") != c("opp")).with_columns(margin=c("pts") - c("opp_pts"), poss=(c("poss") + c("opp_poss")) / 2)

    def net(self, day: dt.date) -> dict[int, float]:
        now = self.ratings.filter(pl.col("as_of") == day)
        # centeredRatings in astro/src/utils/lineupBuilder.ts: each side against its own possession-weighted average
        net = np.zeros(now.height)
        for value, weight in (("o_current_impact", "off_poss"), ("d_current_impact", "def_poss")):
            v, w = now[value].to_numpy(), now[weight].to_numpy().astype(float)
            net += v - (float((v * w).sum() / w.sum()) if w.sum() else 0.0)
        return dict(zip(now["player_id"].to_list(), net.tolist()))

    def minutes(self, day: dt.date) -> list[tuple[int, int, float]]:
        """(player, the team of the latest game before `day`, minutes a game this season) for MIN_GAMES games or more."""
        c = pl.col
        rows = self.logs.filter(c("day") < day).group_by("player_id").agg(c("team_id").last(), minutes=c("min").mean(), gp=pl.len()).filter((c("gp") >= MIN_GAMES) & (c("minutes") > 0))
        return list(rows.select("player_id", "team_id", "minutes").iter_rows())

    def record(self, team: int, start: dt.date | None, end: dt.date | None) -> tuple[int, float, float]:
        """Games from `start` up to `end`, wins, and points per 100 possessions better than the other side."""
        day = pl.col("day")
        g = self.games.filter((pl.col("team_id") == team) & (day >= (start or dt.date.min)) & (day < (end or dt.date.max)))
        return g.height, float((g["wl"] == "W").sum()), (100 * float(g["margin"].sum()) / float(g["poss"].sum()) if g.height else 0.0)


def rate(rows: list[tuple[int, int, float]], net: dict[int, float]) -> dict[int, float]:
    teams: dict[int, list[tuple[int, float, float]]] = {}
    for player, team, minutes in rows:
        teams.setdefault(team, []).append((player, minutes, net.get(player, UNRATED)))
    return {t: r for t, ps in teams.items() if (r := team_rating(ps)) is not None}


def forecasts(s: Season, y: int) -> list[dict]:
    out = []
    for day in s.dates:
        ratings = rate(s.minutes(day), s.net(day))
        if len(ratings) < 30:
            continue
        average = sum(ratings.values()) / len(ratings)
        for team, r in ratings.items():
            played, left = s.record(team, None, day), s.record(team, day, None)
            if played[0] >= PLAYED and left[0] >= LEFT:
                out.append({"season": y, "team": team, "gap": r - average, "average": average, "share": left[1] / left[0], "net": left[2], "so_far": played[1] / played[0]})
    return out


def moves(s: Season, y: int) -> list[dict]:
    """Each team's rating before the season's busiest two weeks of moves, with its old players and with its new ones."""
    c = pl.col
    first = s.logs.with_columns(was=c("team_id").shift(1).over("player_id")).filter(c("was").is_not_null() & (c("was") != c("team_id"))).group_by("day").len().sort("day")
    end = first.rolling("day", period="14d").agg(c("len").sum()).sort("len", "day", descending=[True, False])["day"][0]
    day = max(d for d in s.dates if d <= end - MOVES)
    net, before = s.net(day), s.minutes(day)
    after = dict(s.logs.filter(c("day") > end).group_by("player_id").agg(c("team_id").first()).iter_rows())
    old, new = rate(before, net), rate([(p, after.get(p, t), m) for p, t, m in before], net)
    moved = {t for p, was, _ in before if (now := after.get(p, was)) != was for t in (was, now)}
    out = []
    for t in sorted(moved & old.keys() & new.keys()):
        games, wins, points = s.record(t, end + dt.timedelta(days=1), None)
        out.append({"season": y, "old": old[t], "new": new[t], "average": sum(old.values()) / len(old), "after": points, "share": wins / games})
    return out


def clustered(value: np.ndarray, groups: list) -> tuple[float, float]:
    mean = float(value.mean())
    sums: dict = {}
    for v, g in zip(value - mean, groups):
        sums[g] = sums.get(g, 0.0) + v
    return mean, float(np.sqrt(sum(v * v for v in sums.values())) / len(value))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".team_wins_cache")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    rows, moved = [], []
    for y in [*TRAIN, *HOLDOUT]:
        s = Season(args.cache, y, inputs)
        rows += forecasts(s, y)
        moved += moves(s, y)
    d = pl.DataFrame(rows)
    train, held = d.filter(pl.col("season") < HOLDOUT[0]), d.filter(pl.col("season") >= HOLDOUT[0])
    gap, share = train["gap"].to_numpy(), train["share"].to_numpy()
    b = round(float((gap * (share - 0.5)).sum() / (gap * gap).sum()), 4)
    x, y_ = held["gap"].to_numpy(), held["share"].to_numpy()
    groups = list(zip(held["season"], held["team"]))
    ours, even = np.abs(y_ - 0.5 - b * x), np.abs(y_ - 0.5)
    gain, slope = clustered(82 * (ours - even), groups), float(np.polyfit(b * x, y_, 1)[0])
    m = pl.DataFrame(moved)
    old, new, after = (m["old"] - m["average"]).to_numpy(), (m["new"] - m["average"]).to_numpy(), m["after"].to_numpy()
    design = np.c_[np.ones(m.height), old, new - old]

    def per_point(result: np.ndarray) -> tuple[float, float]:
        """What goes with a point of change, for teams that started level, and its standard error."""
        beta = np.linalg.lstsq(design, result, rcond=None)[0]
        left = result - design @ beta
        return float(beta[2]), float(np.sqrt(np.diag(left @ left / (m.height - 3) * np.linalg.inv(design.T @ design)))[2])

    (point, se), wins = per_point(after), per_point(m["share"].to_numpy())
    miss_old, miss_new = float(np.abs(after - old).mean()), float(np.abs(after - new).mean())
    out = {"script": "python/tools/fit_team_wins.py", "train": [TRAIN[0], TRAIN[-1]], "holdout": [HOLDOUT[0], HOLDOUT[-1]], "win_per_point": b,
           "record": {"team_seasons": len(set(groups)), "forecasts": held.height, "miss": round(82 * float(ours.mean()), 2), "miss_average_team": round(82 * float(even.mean()), 2),
                      "miss_record_so_far": round(82 * float(np.abs(y_ - held["so_far"].to_numpy()).mean()), 2), "gain": [round(v, 2) for v in gain], "slope": round(slope, 3)},
           "moves": {"seasons": [TRAIN[0], HOLDOUT[-1]], "teams": m.height, "per_point": [round(point, 2), round(se, 2)], "win_per_point": [round(v, 4) for v in wins], "miss_old_roster": round(miss_old, 2), "miss_new_roster": round(miss_new, 2)},
           "inputs": inputs}
    print({k: v for k, v in out.items() if k != "inputs"}, "30 teams' average", round(float(d["average"].to_numpy().mean()), 2))
    if not (gain[0] + 2 * gain[1] < 0 and abs(slope - 1) < 0.2 and abs(point - 1) < 2 * se and point > 2 * se and miss_new < miss_old):
        print("MISSED A GATE; nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
