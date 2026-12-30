# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "sportsdataverse @ git+https://github.com/sportsdataverse/sportsdataverse-py@16c634e43e8ead5659cb1c95dc8bce5aab60af1d",
# ]
# ///
"""Build astro/src/static/cfb_best_deserving.json: the playoff page's Best x Most Deserving board ('cfb-best-deserving').

For each FBS team, from sportsdataverse-py's `cfb_resume` over every game completed before the as-of day:
- best: `capped_margin_net_fbs`, points per game against an average FBS team on a neutral field (least squares on
  FBS-vs-FBS margins capped at 28);
- deserving: `wins_above_bubble`, wins minus the expected wins of the season's 12th-best FBS team on the same schedule.
Plus the record over the same games. Needs sportsdataverse-py with #1452 (the bubble priced with the games-played
slope) and #1984 (game noise of 15.11 points).

Run from the repo root:  uv run scripts/update_best_deserving.py [--season 2026] [--as-of YYYY-MM-DD] [--espn-fill]
Days are UTC calendar days of `start_date`, the cutoff `cfb_ratings` uses: an 8 pm ET kickoff on Dec 5 is Dec 6.
The default as-of, the day after the last FBS game day that has started, takes every finished game.

Inputs are the `espn_cfb_pbp` / `espn_cfb_schedules` releases. When a release has not caught up (a game that has
finished is still unplayed in the schedule or has no plays), the script stops and names the games. `--espn-fill`
fetches those games from ESPN and processes them with sportsdataverse-py in memory (about 10 s a game), so the board
can be rebuilt between the conference title games and Selection Day without republishing a release.
"""

import argparse
import datetime
import json
from pathlib import Path
from unittest import mock
from zoneinfo import ZoneInfo

import polars as pl
import importlib

cfb_ratings = importlib.import_module("sportsdataverse.cfb.cfb_ratings")
cfb_resume = importlib.import_module("sportsdataverse.cfb.cfb_resume")
cfb_adjusted_epa = importlib.import_module("sportsdataverse.cfb.cfb_adjusted_epa")
from sportsdataverse.cfb.cfb_loaders import load_cfb_pbp, load_cfb_schedule
from sportsdataverse.cfb.cfb_pbp import CFBPlayProcess

OUT = (
    Path(__file__).resolve().parents[1]
    / "astro"
    / "src"
    / "static"
    / "cfb_best_deserving.json"
)
ET = ZoneInfo("America/New_York")


def _day(col: str = "start_date") -> pl.Expr:
    return pl.col(col).cast(pl.Utf8).str.slice(0, 10).str.to_date()


def _fbs_game() -> pl.Expr:
    return (pl.col("home_division") == "fbs") | (pl.col("away_division") == "fbs")


def stale_games(
    sch: pl.DataFrame, pbp: pl.DataFrame, as_of: datetime.date
) -> pl.DataFrame:
    """FBS games that started before `as_of` but the releases miss: not final in the schedule (no score, or caught
    mid-game: `completed` false), no plays, or plays that stop before the fourth quarter (a mid-game pbp copy)."""
    started = sch.filter(_fbs_game() & (_day() < as_of))
    last_q = pbp.group_by(pl.col("game_id").cast(pl.Utf8)).agg(q=pl.col("period").max())
    s = started.with_columns(gid=pl.col("game_id").cast(pl.Utf8)).join(
        last_q, left_on="gid", right_on="game_id", how="left"
    )
    return s.filter(
        pl.col("home_points").is_null()
        | pl.col("away_points").is_null()
        | (pl.col("completed") != True)  # noqa: E712
        | pl.col("q").is_null()
        | (pl.col("q") < 4)
    ).drop("gid", "q")


_VOID = {"STATUS_CANCELED", "STATUS_POSTPONED", "STATUS_FORFEIT", "STATUS_SUSPENDED"}


def espn_game(game_id: int) -> dict:
    """One game from ESPN through sportsdataverse-py (one retry on a network error): `state` final / pending / void;
    a final game also carries its processed `plays`, its `score` by team id and ESPN's `home` team id."""
    for attempt in (1, 2):
        try:
            p = CFBPlayProcess(gameId=int(game_id))
            p.espn_cfb_pbp()
            res = p.run_processing_pipeline()
            break
        except Exception as e:  # noqa: BLE001 - one retry, then the operator re-runs (the script is idempotent)
            if attempt == 2:
                raise
            print(f"  retrying {game_id} after {type(e).__name__}: {e}")
    comp = res["header"]["competitions"][0]
    status = comp["status"]["type"]
    if status.get("name") in _VOID:
        return {"state": "void", "why": status.get("description", status.get("name"))}
    if not status["completed"]:
        return {"state": "pending"}
    # by team id, not ESPN's home/away: a title game can be re-designated after the schedule asset was cut (the 2026
    # Big Ten game: "Indiana at UCLA" in the asset, "UCLA at Indiana" on ESPN)
    return {
        "state": "final",
        "plays": pl.from_dicts(res["plays"], infer_schema_length=None),
        "score": {str(c["team"]["id"]): int(c["score"]) for c in comp["competitors"]},
        "home": next(
            str(c["team"]["id"]) for c in comp["competitors"] if c["homeAway"] == "home"
        ),
    }


def fill(
    sch: pl.DataFrame, pbp: pl.DataFrame, todo: pl.DataFrame
) -> tuple[pl.DataFrame, pl.DataFrame, list, list]:
    """Add each final game in `todo` from ESPN: its plays to `pbp`, its score (and ESPN's home/away) to `sch`.

    Returns `(sch, pbp, not_final, void)`: the games ESPN has not finished or that do not match the schedule's teams,
    and the cancelled / postponed ones."""
    pbp = cfb_ratings._alias_released_pbp(
        pbp
    )  # canonical names on both sides of the concat
    frames, rows, not_final, void = [pbp], [], [], []
    for gid in todo["game_id"].to_list():
        got = espn_game(gid)
        row = todo.filter(pl.col("game_id") == gid).row(0, named=True)
        if got["state"] == "void":  # cancelled / postponed: not a game to wait for
            print(
                f"  skipped {gid}: {row['away_team']} @ {row['home_team']} is {got['why']}"
            )
            void.append(gid)
            continue
        if got["state"] == "pending":
            not_final.append(gid)
            continue
        score, home = got["score"], str(row["home_id"])
        if {home, str(row["away_id"])} != set(score):
            print(
                f"  cannot fill {gid}: ESPN teams {sorted(score)} != schedule {home} / {row['away_id']}"
            )
            not_final.append(gid)
            continue
        # ESPN's home/away wins: its plays carry its home team, and the resume must agree on who was at home
        if got["home"] != home:
            pairs = [
                (c, "away_" + c[5:])
                for c in todo.columns
                if c.startswith("home_") and "away_" + c[5:] in todo.columns
            ]
            row = {**row, **{a: row[b] for h, w in pairs for a, b in ((h, w), (w, h))}}
            print(
                f"  {gid}: ESPN has {row['home_team']} at home; the schedule row follows"
            )
        home, away = str(row["home_id"]), str(row["away_id"])
        row.update(home_points=score[home], away_points=score[away], completed=True)
        frames.append(got["plays"])
        rows.append(row)
        print(
            f"  filled {gid}: {row['away_team']} {score[away]} @ {row['home_team']} {score[home]}, {len(got['plays'])} plays"
        )
    if rows:
        new = pl.DataFrame(rows, schema=todo.schema)
        sch = sch.update(new, on="game_id")
        # a partial release copy of a filled game (say, caught mid-game) gives way to ESPN's final
        filled = [str(r["game_id"]) for r in rows]
        frames[0] = frames[0].filter(~pl.col("game_id").cast(pl.Utf8).is_in(filled))
    frames[1:] = [conform(f, frames[0]) for f in frames[1:]]
    pbp = pl.concat(frames, how="diagonal_relaxed")
    return sch, pbp, not_final, void


def conform(espn: pl.DataFrame, base: pl.DataFrame) -> pl.DataFrame:
    """An ESPN-processed game in the release's vocabulary, so the ratings see the same teams on both sides.

    The processor keeps `pos_team` / `def_pos_team` as team ids; the release carries display names ("Utah Utes"),
    so they are translated through the release's own (pos_team_id -> pos_team) pairs. The ids (`pos_team_id`,
    `home`, ...) come from the same aliases the ratings apply to the release. Nested extras (participants) are
    dropped; any other column whose type family disagrees is reported, since a cast would only null it.
    """
    espn = cfb_ratings._alias_released_pbp(espn)
    name_of = dict(
        base.select(pl.col("pos_team_id").cast(pl.Int64), "pos_team")
        .unique("pos_team_id")
        .iter_rows()
    )
    for col, id_col in (
        ("pos_team", "pos_team_id"),
        ("def_pos_team", "def_pos_team_id"),
    ):
        if (
            col in base.columns
            and base.schema[col] == pl.Utf8
            and espn.schema.get(col, pl.Utf8) != pl.Utf8
        ):
            ids = espn[id_col].cast(pl.Int64)
            missing = sorted(set(ids.drop_nulls().to_list()) - set(name_of))
            assert not missing, f"team ids with no name in the release: {missing}"
            espn = espn.with_columns(
                ids.replace_strict(name_of, default=None, return_dtype=pl.Utf8).alias(
                    col
                )
            )
    keep = [
        c for c in espn.columns if c in base.columns and not espn.schema[c].is_nested()
    ]
    # the columns the ratings read must arrive whole: a cast that nulls one of them would drop plays silently
    rated = [
        c
        for c in (*cfb_adjusted_epa._ADJ_REQUIRED, *cfb_ratings._RELEASED_PBP_ALIASES)
        if c in base.columns
    ]
    missing = [c for c in rated if c not in keep]
    clash = [
        c
        for c in rated
        if c in keep and espn.schema[c].is_numeric() != base.schema[c].is_numeric()
    ]
    assert not missing and not clash, (
        f"ESPN frame cannot feed the ratings: missing {missing}, type clash {clash}"
    )
    out = espn.select([pl.col(c).cast(base.schema[c], strict=False) for c in keep])
    lost = [c for c in rated if out[c].null_count() > espn[c].null_count()]
    assert not lost, f"casting nulled ratings columns: {lost}"
    return out


def build(
    season: int, as_of: datetime.date | None, espn_fill: bool, allow_stale: bool = False
) -> dict:
    sch = load_cfb_schedule(seasons=[season])
    pbp = load_cfb_pbp(seasons=[season])
    started = sch.filter(
        _fbs_game()
        & (
            pl.col("start_date").cast(pl.Utf8)
            < datetime.datetime.now(datetime.UTC).isoformat()
        )
    )
    if started.height == 0:
        raise SystemExit(f"no {season} FBS games have started")
    as_of = as_of or started.select(_day().max()).item() + datetime.timedelta(days=1)

    todo = stale_games(sch, pbp, as_of)
    if todo.height and espn_fill:
        print(f"filling {todo.height} game(s) from ESPN")
        sch, pbp, not_final, void = fill(sch, pbp, todo)
        todo = todo.filter(pl.col("game_id").is_in(not_final))
    else:
        void = []
    if todo.height and not allow_stale:
        names = (
            todo.select(
                pl.format(
                    "{} {} @ {} ({})", "game_id", "away_team", "home_team", "start_date"
                )
            )
            .to_series()
            .to_list()
        )
        raise SystemExit(
            "the releases miss these finished-or-started FBS games (rerun with --espn-fill, or wait):\n  "
            + "\n  ".join(names)
        )

    # cfb_ratings and cfb_resume read the loaders at module scope: hand them the (filled) frames
    with (
        mock.patch.object(cfb_ratings, "load_cfb_pbp", lambda *_a, **_k: pbp),
        mock.patch.object(cfb_ratings, "load_cfb_schedule", lambda *_a, **_k: sch),
        mock.patch.object(cfb_resume, "load_cfb_schedule", lambda *_a, **_k: sch),
    ):
        res = cfb_resume.cfb_resume(season, as_of_date=as_of)
    res = res.filter(
        pl.col("capped_margin_net_fbs").is_finite()
        & pl.col("wins_above_bubble").is_finite()
    )

    done = sch.filter(
        pl.col("home_points").is_not_null()
        & pl.col("away_points").is_not_null()
        & (pl.col("completed") == True)  # noqa: E712
        & (_day() < as_of)
    )
    done = done.with_columns(
        pl.col("home_id").cast(pl.Utf8), pl.col("away_id").cast(pl.Utf8)
    )
    sides = [
        done.select(
            team_id=f"{me}_id", won=pl.col(f"{me}_points") > pl.col(f"{them}_points")
        )
        for me, them in (("home", "away"), ("away", "home"))
    ]
    rec = (
        pl.concat(sides)
        .group_by("team_id")
        .agg(wins=pl.col("won").sum(), losses=(~pl.col("won")).sum())
    )
    assert res.schema["team_id"] == rec.schema["team_id"] == pl.Utf8
    teams = res.join(rec, on="team_id", how="left").sort(
        "wins_above_bubble", descending=True
    )
    # every rated team played: a null record is an id mismatch, not 0-0
    assert teams["wins"].null_count() == 0, teams.filter(pl.col("wins").is_null())[
        "team_id"
    ].to_list()
    last = done.filter(_fbs_game())["start_date"].cast(pl.Utf8).max()
    through = (
        datetime.datetime.fromisoformat(last.replace("Z", "+00:00"))
        .astimezone(ET)
        .date()
    )
    return {
        "season": season,
        "as_of": as_of.isoformat(),
        "through": through.isoformat(),
        # games left out: cancelled / postponed (void), or still missing under --allow-stale
        **(
            {"skipped": [str(g) for g in [*void, *todo["game_id"].to_list()]]}
            if void or todo.height
            else {}
        ),
        "teams": [
            {
                "team_id": r["team_id"],
                "best": round(r["capped_margin_net_fbs"], 2),
                "deserving": round(r["wins_above_bubble"], 2),
                "record": [int(r["wins"]), int(r["losses"])],
            }
            for r in teams.iter_rows(named=True)
        ],
    }


def write(board: dict, out: Path = OUT) -> None:
    # one team per line, so a refresh diffs team by team
    body = ",\n  ".join(json.dumps(r) for r in board["teams"])
    head = {k: v for k, v in board.items() if k != "teams"}
    out.write_text(json.dumps(head)[:-1] + f', "teams": [\n  {body}\n]}}\n')


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", type=int, default=datetime.date.today().year)
    ap.add_argument("--as-of", type=datetime.date.fromisoformat, default=None)
    ap.add_argument(
        "--espn-fill",
        action="store_true",
        help="fetch games the releases miss from ESPN (in memory)",
    )
    ap.add_argument(
        "--allow-stale",
        action="store_true",
        help="write the board even if the releases miss games",
    )
    args = ap.parse_args()
    board = build(args.season, args.as_of, args.espn_fill, args.allow_stale)
    write(board)
    print(
        f"wrote {OUT.name}: {len(board['teams'])} FBS teams, games through {board['through']} ET (as-of {board['as_of']})"
    )


if __name__ == "__main__":
    main()
