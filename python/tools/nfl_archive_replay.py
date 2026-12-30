"""Create local comparison projections from the reviewed NFL archives. No writes to any source."""

import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path

import polars as pl

from tools import nfl_exhibition
from tools.cfb_coverage import read_digest
from tools.football_release import BOX, EPA, IDENTITY, PASSING, passing_report
from tools.nfl_usage import ContractError, Row, same

PLAYER_BOX = "973bf474a0232bccc620809bf7b62aed3135b640e3183c09e899b9733fa0e717"
TEAM_BOX = "e9246e30bcf75fe51130fdb2af5854a74a7b50d949f960b1a34c74ba2cad2a97"
PBP = "aed7a2c9c5ec76737543d689fa1a543d79fc1adcde4b264f9394b95471150e6b"
PLAY_FIELDS = [
    "game_id",
    "id",
    "pos_team_id",
    "scrimmage_play",
    "pass",
    "rush",
    "sp",
    "EPA",
    "EPA_sp",
]


def read(path: Path, digest: str, fields: list[str] | None = None) -> pl.DataFrame:
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ContractError("expected the reviewed NFL archive")
    return pl.read_parquet(raw, columns=fields)


def passing_projection(lines: list[Row]) -> pl.DataFrame:
    """Seven ESPN labels end in RTG. Never interpret the seventh value as adjusted QBR."""
    projected = []
    for source in lines:
        row = {k: source[k] for k in IDENTITY + PASSING}
        if row[PASSING[0]] is None:
            for key, i in zip(PASSING, (1, 2, 4, 5, 7), strict=True):
                row[key] = source[f"stat_{i}"]
        completed, attempts = map(int, row[PASSING[0]].split("/"))
        yards, touchdowns, picks = (int(row[k]) for k in PASSING[1:4])
        if not 0 <= completed <= attempts or not attempts:
            raise ContractError("invalid completions or attempts")
        # A display check only. Do not fill a missing published value from the formula.
        terms = (
            5 * completed / attempts - 1.5,
            (yards / attempts - 3) / 4,
            20 * touchdowns / attempts,
            2.375 - 25 * picks / attempts,
        )
        rating = sum(max(0, min(2.375, v)) for v in terms) * 100 / 6
        if row["QBRating"] is not None and abs(rating - float(row["QBRating"])) >= 0.11:
            row["QBRating"] = None
        projected.append(row)
    if not passing_report(projected)["passed"]:
        raise ContractError("passing projection differs from the corrected digest")
    return pl.DataFrame(projected, infer_schema_length=None)


def team_projection(plays: pl.DataFrame, archive: pl.DataFrame) -> pl.DataFrame:
    """Recompute the four displayed sums from one coherent play cut."""
    if plays.select("game_id", "id").is_duplicated().any():
        raise ContractError("duplicate play")
    key = ["game_id", "pos_team_id"]
    totals = (
        plays.filter(pl.col("pos_team_id").is_not_null())
        .group_by(key)
        .agg(
            pl.col("EPA").filter(pl.col("scrimmage_play")).sum().alias(EPA[0]),
            pl.col("EPA")
            .filter(pl.col("scrimmage_play") & pl.col("pass"))
            .sum()
            .alias(EPA[1]),
            pl.col("EPA")
            .filter(pl.col("scrimmage_play") & pl.col("rush"))
            .sum()
            .alias(EPA[2]),
            pl.col("EPA_sp").filter(pl.col("sp")).sum().alias(EPA[3]),
        )
    )
    # Null possession IDs in 270906011 must not become a zero-EPA team.
    actual = totals.with_columns(pl.lit(2007).alias("season")).select(BOX).sort(key)
    expected = archive.select(BOX).sort(key)
    if not actual.select(key).equals(expected.select(key)) or not all(
        same(a, b)
        for arow, brow in zip(actual.iter_rows(), expected.iter_rows(), strict=True)
        for a, b in zip(arow, brow, strict=True)
    ):
        raise ContractError("play credits do not reproduce the archived team boxes")
    return actual


WEEKLY = "17c7c7010cc45105df0c3d3635c43e0436acc4a413e1a6a5bb4ee02b1d50e248"
OPENER = "44b1ae45868d6e86ee41abcebc60c4a2574817a60e2b6f1a84065c18d9f98cfb"
MODEL_2007 = "54df9c2f3e6a3d94f298334ddadc1ba4cb1f400a3c1dd3e531ed4de6234f1fc8"
PASSER_MAP = "e17a24756def6dc6e505ff58177b9e7e28c1c74262c79cd24a031882cca46282"
WEEK_FIELDS = [
    "game_id",
    "player_id",
    "completions",
    "attempts",
    "passing_yards",
    "passing_tds",
    "passing_interceptions",
]
CREDIT_FIELDS = [
    "epa",
    *[
        f"total_{side}_{phase}epa"
        for side in ("home", "away")
        for phase in ("", "pass_", "rush_")
    ],
]
SCORING_FIELDS = ["td_team", "field_goal_result", "extra_point_result"]
OPEN_FIELDS = [
    *SCORING_FIELDS,
    *CREDIT_FIELDS,
    "game_id",
    "play_id",
    "qtr",
    "posteam",
    "total_home_score",
    "total_away_score",
    "touchdown",
    "timeout",
    "play_type",
]


def verify_weekly(
    passing: pl.DataFrame, games: pl.DataFrame, weekly: pl.DataFrame
) -> None:
    """Bind each line to the same passer using matched ESPN and model play IDs."""
    ids = pl.read_csv(Path(__file__).with_name("nfl_2013_passers.csv"))
    if read_digest(ids.to_dicts()) != PASSER_MAP or ids["player_id"].n_unique() != 87:
        raise ContractError("unexpected passer crosswalk")
    mapped = passing.join(games, on="game_id", how="left", validate="m:1").join(
        ids.select("athlete_id", "player_id"),
        on="athlete_id",
        how="left",
        validate="m:1",
    )
    if mapped["player_id"].null_count():
        raise ContractError("passing lines lack a player ID")
    unmapped = mapped.filter(pl.col("nflverse_game_id").is_null())
    if unmapped.height != 6 or set(unmapped["game_id"]) != {340126035}:
        raise ContractError("unexpected unmapped passing lines")
    actual = Counter(
        (game, player, *map(int, attempts.split("/")), int(yards), int(td), int(picks))
        for game, player, attempts, yards, td, picks in mapped.select(
            "nflverse_game_id", "player_id", *PASSING[:4]
        ).iter_rows()
        if game is not None
    )
    expected = Counter(
        weekly.filter(pl.col("attempts") > 0).select(WEEK_FIELDS).iter_rows()
    )
    if actual != expected or actual.total() != 619:
        raise ContractError("passing lines disagree with weekly NFL statistics")


# The independent 178-row opener has a non-monotone corrected touchdown
# ID. Check boundary rows in feed order, never by sorting the IDs.
_QUARTER_ENDS = {824: (1, 7, 0), 1975: (2, 10, 10), 2850: (3, 24, 10), 4127: (4, 41, 10)}
# Touchdown -> (offense, play type, ensuing PAT). Two are defensive scores.
_OPENER_TDS = {
    3525: ("IND", "pass", 658), 950: ("IND", "pass", 981), 2272: ("IND", "run", 2290),
    2506: ("IND", "pass", 2526), 3163: ("IND", "pass", 3183), 3925: ("NO", "pass", 3947),
}
_OPENER_FGS = {458: ("NO", "missed"), 1286: ("NO", "made"), 1833: ("IND", "made"), 2943: ("IND", "made")}


def _check_opener_scores(game: pl.DataFrame) -> None:
    """Reconstruct the opener from credited touchdowns and kick outcomes."""
    scores = {"IND": 0, "NO": 0}
    quarter = 1
    pending = None
    for play in game.iter_rows(named=True):
        pid = play["play_id"]
        if play["qtr"] != quarter:
            raise ContractError(f"opener scoring period disagrees at {pid}")
        if pid in _QUARTER_ENDS:
            if (quarter, scores["IND"], scores["NO"]) != _QUARTER_ENDS[pid] or play["play_type"] is not None:
                raise ContractError(f"opener scoring boundary disagrees at {pid}")
            quarter += 1
        # Two touchdowns in this game are returns by the defense. Do not
        # credit the passing team or change the EPA possession.
        td = play["td_team"]
        fg, pat = play["field_goal_result"], play["extra_point_result"]
        if ((td is not None) != (play["touchdown"] == 1)
                or (fg is not None) != (play["play_type"] == "field_goal")
                or (pat is not None) != (play["play_type"] == "extra_point")
                or fg not in (None, "missed", "made") or pat not in (None, "good")
                or (td is not None and (fg or pat))):
            raise ContractError(f"invalid opener scoring event at {play['play_id']}")
        if pid in _OPENER_TDS:
            offense, kind, _ = _OPENER_TDS[pid]
            if td is None or (play["posteam"], play["play_type"]) != (offense, kind):
                raise ContractError(f"opener scoring possession disagrees at {pid}")
        elif play["touchdown"] != (None if pid == 1 or pid in _QUARTER_ENDS else 0):
            raise ContractError(f"opener scoring flag disagrees at {pid}")
        if (play["posteam"], fg) != _OPENER_FGS.get(pid, (play["posteam"], None)):
            raise ContractError(f"opener scoring kick disagrees at {pid}")
        if (pending is not None or pat is not None) and (pending != (pid, play["posteam"]) or pat != "good"):
            raise ContractError(f"opener scoring conversion disagrees at {pid}")
        pending = (_OPENER_TDS[pid][2], td) if td is not None else None
        if td is not None or fg or pat:
            team = td if td is not None else play["posteam"]
            if team not in scores:
                raise ContractError(f"invalid opener scoring team at {play['play_id']}")
            scores[team] += 6 if td else 3 if fg == "made" else int(pat == "good")
        if (scores["IND"], scores["NO"]) != (play["total_home_score"], play["total_away_score"]):
            raise ContractError(f"opener scoring disagrees at {play['play_id']}")
    if quarter != 5 or pending is not None or not _OPENER_FGS.keys() <= set(game["play_id"]):
        raise ContractError("incomplete opener scoring evidence")


def opener_crosswalk(espn: pl.DataFrame, independent: pl.DataFrame) -> pl.DataFrame:
    """Keep nflverse sequence order, including the corrected first-quarter TD ID. No EPA transfer."""
    game = independent.filter(pl.col("game_id") == "2007_01_NO_IND").select(OPEN_FIELDS)
    if (
        game.height != 178
        or game["play_id"].null_count()
        or game["play_id"].n_unique() != 178
        # nflverse stores integral play IDs in a floating-point column.
        or not game["play_id"].dtype.is_numeric()
        or not game["play_id"].is_finite().all()
        or not (game["play_id"] > 0).all()
        or not (game["play_id"] % 1 == 0).all()
        or game.select("qtr", "total_home_score", "total_away_score").tail(1).row(0)
        != (4, 41, 10)
    ):
        raise ContractError("incomplete independent opener")
    source = espn.filter(pl.col("game_id") == 270906011).select("id")
    # Preserve the four-digit suffix, including the leading zeros.
    if not source["id"].dtype.is_integer() or not source["id"].is_between(
        2709060110000, 2709060119999
    ).fill_null(False).all():
        raise ContractError("unexpected ESPN opener identity")
    ids = [i % 10000 for i in source["id"]]
    # The touchdown sits between the Addai run and the extra point in both feeds.
    if len(ids) != 28 or ids[-4:] != [616, 638, 658, 674]:
        raise ContractError("unexpected ESPN opener sequence")
    ids[-3] = 3525
    # ESPN begins on the first pass after the opening kickoff.
    # All 28 plays are contiguous in the independent log.
    if game.head(3).select("play_id", "play_type").rows() != [
        (1, None), (35, "kickoff"), (57, "pass")
    ]:
        raise ContractError("unexpected opener kickoff sequence")
    mapped = game.slice(2, 28)
    if mapped["play_id"].to_list() != ids:
        raise ContractError("opener play order disagrees")
    # Require the corrected touchdown to remain the first score and retain
    # the conversion and ensuing kickoff, even if all IDs and the final match.
    scoring_sequence = mapped.tail(4).select(
        "play_id", "qtr", "posteam", "play_type", "touchdown", "total_home_score", "total_away_score"
    )
    earlier_score = mapped.head(25).filter(
        pl.any_horizontal(pl.col(field).ne_missing(0) for field in ("total_home_score", "total_away_score", "touchdown"))
    )
    if earlier_score.height or scoring_sequence.rows() != [
        (616, 1, "IND", "run", 0, 0, 0),
        (3525, 1, "IND", "pass", 1, 6, 0),
        (658, 1, "IND", "extra_point", 0, 7, 0),
        (674, 1, "NO", "kickoff", 0, 7, 0),
    ]:
        raise ContractError("opener scoring sequence disagrees")
    keys = mapped.select("play_id").with_columns(source["id"].alias("espn_id"))
    _check_opener_scores(game)
    return game.drop(SCORING_FIELDS).join(
        keys, on="play_id", how="left", validate="1:1", maintain_order="left"
    )


MODEL_FIELDS = [
    "game_id",
    "play_id",
    "qtr",
    "posteam",
    "total_home_score",
    "total_away_score",
    *CREDIT_FIELDS,
    "play_type",
]


def _check_running_credits(game: pl.DataFrame) -> None:
    """Reconcile both teams at every step, before and after filtering timeouts."""
    totals = {"": 0.0, "pass_": 0.0, "rush_": 0.0}
    for row in game.select("play_id", "posteam", "play_type", *CREDIT_FIELDS).iter_rows(
        named=True
    ):
        value = row["epa"]
        if value is not None and value != 0:
            if row["posteam"] not in ("IND", "NO") or not math.isfinite(value):
                raise ContractError("invalid opener team credit")
            signed = value if row["posteam"] == "IND" else -value
            totals[""] += signed
            if row["play_type"] == "pass":
                totals["pass_"] += signed
            elif row["play_type"] == "run":
                totals["rush_"] += signed
        for phase, total in totals.items():
            for side, expected in (("home", total), ("away", -total)):
                observed = row[f"total_{side}_{phase}epa"]
                if observed is None or not math.isclose(
                    observed, expected, rel_tol=0, abs_tol=1e-10
                ):
                    raise ContractError(
                        f"running {side} {phase}EPA disagrees at play {row['play_id']}"
                    )


def model_ledger(opener: pl.DataFrame, model: pl.DataFrame) -> pl.DataFrame:
    """Check the independent model's complete sequence without assigning its EPA to ESPN."""
    # Play 3370 is a pass with a timeout. Dropping every timeout loses a play.
    timeout = (
        (pl.col("timeout") == 1)
        & (pl.col("play_type") == "no_play")
        & pl.col("posteam").is_null()
    )
    # All seven flags matter. A missing flag on the live pass would
    # otherwise leave the retained rows unchanged and pass the comparison.
    flagged = opener.filter(pl.col("timeout") == 1)
    if flagged["play_id"].to_list() != [1413, 1711, 1794, 1903, 3370, 3430, 4088]:
        raise ContractError("unexpected opener timeout sequence")
    dropped = flagged.filter(timeout)
    if (
        dropped.height != 6
        or dropped["epa"].ne_missing(0).any()
        or flagged.filter(pl.col("play_id") == 3370).select("posteam", "play_type").row(0) != ("NO", "pass")
    ):
        raise ContractError("unexpected opener timeout credits")
    # Stand-alone timeouts are absent from the model. Check their
    # placement and scoreboard before the comparison drops them.
    state = ["qtr", "total_home_score", "total_away_score"]
    boundaries = opener.with_columns(
        pl.col("play_id").shift(1).alias("previous"),
        pl.col("play_id").shift(-1).alias("following"),
        pl.all_horizontal(pl.col(k) == pl.col(k).shift(1) for k in state).alias("unchanged"),
    ).filter(timeout)
    if boundaries.select("previous", "following").rows() != [
        (1391, 1430), (1687, 1728), (1772, 1811), (1879, 1920), (3404, 3447), (4064, 4105)
    ] or not boundaries["unchanged"].fill_null(False).all():
        raise ContractError("opener timeout position or scoreboard disagrees")
    retained = opener.filter(~timeout.fill_null(False))
    game = model.filter(pl.col("game_id") == "2007_01_NO_IND")
    fields = ["play_id", "qtr", "total_home_score", "total_away_score"]
    if game.height != 172 or not game.select(fields).equals(retained.select(fields)):
        raise ContractError("opener model sequence disagrees")
    # END QUARTER 2 carries possession only in the model. Neither end marker is priced.
    if game.filter(pl.col("epa").is_null())["play_id"].to_list() != [1975, 4127]:
        raise ContractError("unexpected opener model pricing gaps")
    if game.filter(pl.col("posteam").is_null()).select("play_id", "epa").rows() != [
        (1, 0.0)
    ]:
        raise ContractError("unattributed opener model credit")
    priced = game["epa"].is_not_null()
    if not game["epa"].filter(priced).is_finite().all() or not game["posteam"].filter(
        priced
    ).equals(retained["posteam"].filter(priced)):
        raise ContractError("opener model credits disagree")
    if not game["play_type"].equals(retained["play_type"]):
        raise ContractError("opener play classifications differ")
    _check_running_credits(game)
    _check_running_credits(opener)
    compared = game.with_columns(retained["epa"].alias("nflverse_epa"))
    if not compared["nflverse_epa"].is_null().equals(game["epa"].is_null()):
        raise ContractError("opener pricing coverage differs")
    opposite = (pl.col("nflverse_epa") * pl.col("epa")) < 0
    gap = (pl.col("epa") - pl.col("nflverse_epa")).abs()
    return (
        compared.filter(pl.col("posteam").is_not_null() & pl.col("epa").is_not_null())
        .group_by("posteam")
        .agg(
            pl.len().alias("priced_rows"),
            pl.col("epa").sum().alias("model_epa_sum"),
            pl.col("nflverse_epa").sum().alias("nflverse_epa_sum"),
            opposite.sum().alias("opposite_signs"),
            pl.col("play_id").filter(opposite).alias("opposite_sign_play_ids"),
            pl.col("play_id")
            .sort_by(gap, descending=True)
            .first()
            .alias("largest_gap_play_id"),
            gap.max().alias("largest_abs_gap"),
        )
        .sort("posteam")
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("player_box", type=Path)
    parser.add_argument("plays", type=Path)
    parser.add_argument("team_box", type=Path)
    parser.add_argument(
        "directory", type=Path, help="New directory for comparison files only"
    )
    parser.add_argument(
        "--nflverse", type=Path, nargs=2, metavar=("WEEKLY_2013", "PBP_2007")
    )
    parser.add_argument(
        "--opener-model",
        type=Path,
        help="Independent model_pbp_2007.parquet, requires --nflverse",
    )
    parser.add_argument(
        "--exhibition",
        type=Path,
        nargs=2,
        metavar=("ESPN_PBP_2013", "ESPN_SUMMARY"),
        help="Isolate the 2013 Pro Bowl credit comparison",
    )
    args = parser.parse_args()
    if args.opener_model and not args.nflverse:
        parser.error("--opener-model requires --nflverse")
    lines = read(args.player_box, PLAYER_BOX).filter(pl.col("category") == "passing")
    passing = passing_projection(lines.to_dicts())
    plays = read(args.plays, PBP, PLAY_FIELDS)
    teams = team_projection(plays, read(args.team_box, TEAM_BOX, BOX))
    opener = None
    if args.nflverse:
        weekly, pbp = args.nflverse
        verify_weekly(
            passing,
            lines.select("game_id", "nflverse_game_id").unique(),
            read(weekly, WEEKLY, WEEK_FIELDS),
        )
        opener = opener_crosswalk(plays, read(pbp, OPENER, OPEN_FIELDS))
    ledger = None
    if args.opener_model and opener is not None:
        ledger = model_ledger(opener, read(args.opener_model, MODEL_2007, MODEL_FIELDS))
    exhibition = None
    if args.exhibition:
        source, summary = args.exhibition
        plays_2013 = pl.read_parquet(source, columns=nfl_exhibition.FIELDS)
        exhibition = nfl_exhibition.replay_details(
            plays_2013,
            json.loads(summary.read_bytes()),
            passing,
        )
    args.directory.mkdir()
    if exhibition is not None:
        passers, spots, targets = exhibition
        nfl_exhibition.unnamed_attempts(plays_2013).write_parquet(
            args.directory / "exhibition-2013-unnamed-attempts.parquet"
        )
        targets.write_parquet(args.directory / "exhibition-2013-targets.parquet")
        spots.write_parquet(args.directory / "exhibition-2013-spots.parquet")
        passers.write_parquet(
            args.directory / "exhibition-2013-drive-comparison.parquet"
        )
    if ledger is not None:
        ledger.write_parquet(args.directory / "opener-2007-model-only.parquet")
    if opener is not None:
        opener.drop(CREDIT_FIELDS).write_parquet(
            args.directory / "opener-2007-crosswalk.parquet"
        )
    passing.write_parquet(args.directory / "passing-2013-comparison.parquet")
    teams.write_parquet(args.directory / "epa-2007-comparison.parquet")


if __name__ == "__main__":
    main()
