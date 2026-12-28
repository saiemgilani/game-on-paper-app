"""Create local comparison projections from the reviewed NFL archives. No writes to any source."""

import argparse
import hashlib
from pathlib import Path

import polars as pl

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
        raise ContractError("expected the reviewed December 27 NFL archive")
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("player_box", type=Path)
    parser.add_argument("plays", type=Path)
    parser.add_argument("team_box", type=Path)
    parser.add_argument(
        "directory", type=Path, help="New directory for comparison files only"
    )
    args = parser.parse_args()
    lines = read(args.player_box, PLAYER_BOX).filter(pl.col("category") == "passing")
    passing = passing_projection(lines.to_dicts())
    teams = team_projection(
        read(args.plays, PBP, PLAY_FIELDS), read(args.team_box, TEAM_BOX, BOX)
    )
    args.directory.mkdir()
    passing.write_parquet(args.directory / "passing-2013-comparison.parquet")
    teams.write_parquet(args.directory / "epa-2007-comparison.parquet")


if __name__ == "__main__":
    main()
