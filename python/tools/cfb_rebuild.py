"""Check local CFB rebuild controls before publishing any data."""

import argparse
import hashlib
import io
import json
from pathlib import Path

import polars as pl

from tools import cfb_coverage as coverage
from tools.cfb_coverage import CONTROLS, index, matches_control, read_digest
from tools.cfb_play_controls import GAMES, play_control
from tools.cfb_shootouts import COLUMNS
from tools.football_extremes import extremes
from tools.nfl_usage import ContractError, Row

SCHEDULE = ["game_id", "completed", "home_id", "away_id", "home_points", "away_points"]
SUMMARY = [
    "game_id", "pbp_partial", "home_team_id", "away_team_id", "home_score", "away_score",
    "winner_team_id", "loser_team_id", "margin", "decided", "periods_agree", "n_periods", "overtime",
]
PERIODS = ["game_id", "period", "period_label", "is_overtime", "home_pts", "away_pts", "home_cum", "away_cum"]
# Bind to the independent 50-game capture, including the Q2 scoring correction
# in 282852229. Reconcile changed upstream inputs before updating either digest.
SCHEDULE_SHA256 = "793651e6d0a3fe6e6fb7f36d05c11b7502ac9d483b1891e2f8351850b4bfee81"
PERIODS_SHA256 = "f6ecca949ae57f9642390426b280a735a3e974462c28a06f33c1d40f796fe0e8"
# Frozen Dec 23 espn_cfb_pbp asset. Verify the full roster and bytes before
# changing this pin, independently of any candidate replay.
SEASON_SHA256 = "507102a78273e7a9cdd7c4d77f680538882b1eefec2046890468a1dcc029b6de"
# December 27 adds 1,824 plays in eleven games. Keep the original
# December 23 repair baseline independently pinned.
EXTENDED_SHA256 = "7bb8b1d31ae417c9cbff7ab7a06916c10cc9b00596b457392bd401a02715f71b"


def story_controls(schedule: list[Row], summary: list[Row], periods: list[Row]) -> Row:
    finals = index(schedule, "game_id")
    stories = index(summary, "game_id")
    expected = CONTROLS.keys()
    if finals.keys() != expected or stories.keys() != expected:
        raise ContractError("expected exactly the 50 schedule and story controls")
    failed = []
    for game in CONTROLS:
        final, story = finals[game], stories[game]
        if not matches_control(game, story) or not story_final_matches(game, final, story):
            failed.append(game)
    schedule_ok = read_digest(schedule) == SCHEDULE_SHA256
    periods_ok = read_digest(periods) == PERIODS_SHA256
    return {"stories": len(stories), "failed_controls": sorted(failed), "periods": len(periods),
            "schedule_matched": schedule_ok, "periods_matched": periods_ok,
            "passed": not failed and schedule_ok and periods_ok}


def story_final_matches(game: int, final: Row, story: Row) -> bool:
    # Partial feeds stop before the actual final. Never compare a summary's
    # winner with the score at the last available play in those games.
    return (final.get("completed") is True and final.get("game_id") == story.get("game_id") == game
            and final.get("home_id") != final.get("away_id")
            and all(_side_matches(side, final, story) for side in ("home", "away"))
            and _result_matches(final, story))


def _result_matches(final: Row, story: Row) -> bool:
    margin = final["home_points"] - final["away_points"]
    winner, loser = ("home", "away") if margin > 0 else ("away", "home")
    return (margin != 0 and story.get("decided") is True
            and all(type(story.get(k)) is int for k in ("margin", "winner_team_id", "loser_team_id"))
            and story["margin"] == abs(margin)
            and story["winner_team_id"] == final[f"{winner}_id"]
            and story["loser_team_id"] == final[f"{loser}_id"])


def _side_matches(side: str, final: Row, story: Row) -> bool:
    team, points = final.get(f"{side}_id"), final.get(f"{side}_points")
    return (type(team) is int and team > 0 and type(story.get(f"{side}_team_id")) is int
            and team == story[f"{side}_team_id"]
            and type(points) is int and points >= 0 and type(story.get(f"{side}_score")) is int
            and points == story[f"{side}_score"])


def _conditional(survey: Row, baseline: list[Row], corrected: pl.DataFrame) -> Row:
    """Only the ranks outside these three games come from current serving data."""
    result = {}
    for field in ("wpa", "EPA"):
        metric = survey[field]
        value = metric["value"]
        missing = sorted((r["game_id"], r["id"]) for r in baseline if r[field] is None)
        observed = [(r["game"], r["play"]) for r in metric["missing_plays"] if r["game"] in GAMES]
        if missing != sorted(observed):
            raise ContractError(f"unaccounted missing {field} values in replay games")
        removed = sorted((r["game_id"], r["id"], r[field]) for r in baseline
                         if r[field] is not None and r[field] < value)
        if removed != sorted((r["game"], r["play"], r["value"]) for r in metric["lower_controls"]):
            raise ContractError(f"inconsistent {field} control ranking")
        added = corrected.filter(pl.col(field) < value).height
        remaining = metric["missing"] - len(missing)
        conditional = metric["rank_among_scored"] - len(removed) + added
        result[field] = {"remaining_missing": remaining, "observed": metric["rank_among_scored"], "removed_below": len(removed),
                         "added_below": added, "restored": len(missing), "conditional": conditional,
                         "worst_rank_if_missing_lower": conditional + remaining}
    return result


def _query_pin(path: Path, sha256: str) -> str:
    """Derive all eight expected response digests from an independent release."""
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != sha256:
        raise ContractError("current season differs from the expected release digest")
    source = pl.read_parquet(raw, columns=COLUMNS).with_columns(pl.col("id").cast(pl.String))
    if source["season"].null_count() or not (source["season"] == 2026).all():
        raise ContractError("expected a 2026 serving release")
    cols = coverage.RANK_COLUMNS
    base = "pbp?season=2026&select=" + ",".join(cols)
    target = source.filter((pl.col("game_id") == 401874295) & (pl.col("id") == "401874295199")).select(cols)
    if target.height != 1:
        raise ContractError("target missing or duplicated in serving release")
    pages = {base + "&game_id=401874295&id=401874295199": read_digest(target.to_dicts())}
    for field in ("wpa", "EPA"):
        limit = target[field].item()
        missing = source.filter(pl.col(field).is_null()).select(cols)
        lower = source.filter(pl.col(field) < limit).select(cols)
        pages[f"{base}&{field}__isnull=true"] = read_digest(missing.to_dicts())
        pages[f"{base}&{field}__lt={limit}"] = read_digest(lower.to_dicts())
    for game in GAMES:
        frame = source.filter(pl.col("game_id") == game).rename({"period": "period.number"})
        pages[coverage.control_path(game)] = read_digest(frame.to_dicts())
    return hashlib.sha256(json.dumps(pages, sort_keys=True).encode()).hexdigest()


def _served(season: pl.DataFrame, corrected: pl.DataFrame, expected: str) -> Row:
    """Hold the frozen substitutions fixed while the rest of the season moves."""
    before = coverage.revisions()
    pages: dict[str, str] = {}

    def read(path: str) -> list[Row]:
        try:
            data = coverage.rows(path)
            digest = read_digest(data)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise ContractError(f"failed serving query {path} ({type(exc).__name__})") from exc
        if pages.setdefault(path, digest) != digest:
            raise ContractError("serving data changed during replay")
        return data

    survey = coverage.ranking(2026, 401874295, 401874295199, read)
    baseline = season.filter(pl.col("game_id").is_in(GAMES)).to_dicts()
    live = [r for game in GAMES for r in coverage.control_plays(game, read)]
    if (any(isinstance(v, bool) for row in live for v in row.values())
            or index(live, "id") != index(baseline, "id")):
        raise ContractError("serving controls differ from the frozen baseline")
    # Check the target, both tails and every control again. The metadata can
    # lag a backfill, so the release timestamp alone is insufficient.
    for path in list(pages):
        read(path)
    if coverage.revisions() != before:
        raise ContractError("serving revision changed during replay")
    digest = hashlib.sha256(json.dumps(pages, sort_keys=True).encode()).hexdigest()
    if digest != expected:
        raise ContractError("serving queries differ from the independently pinned release")
    return {"revisions": before, "plays_checked": len(live), "query_sha256": digest,
            "rankings": _conditional(survey, baseline, corrected)}


def scenario(raw: bytes, corrected: pl.DataFrame, *, served: tuple[str, str] | None = None) -> Row:
    """Accept only the reviewed season, including every play outside the controls."""
    if hashlib.sha256(raw).hexdigest() != SEASON_SHA256:
        raise ContractError("season differs from the frozen 2026 baseline")
    season = pl.read_parquet(raw, columns=COLUMNS)
    rankings = _rankings(season, corrected)
    if served:
        pin = _query_pin(Path(served[0]), served[1])
        result = _served(season, corrected, pin)
        rankings["served_scenario"] = dict(result, release_sha256=served[1])
    return rankings


def _target(season: pl.DataFrame) -> int:
    target = 401874295199
    focus = season.filter(pl.col("id") == target)
    if focus.height != 1 or focus["game_id"].item() != 401874295 or focus["start.pos_team.id"].item() != 84:
        raise ContractError("expected Indiana's interception in the 2026 cut")
    return target


def _rankings(season: pl.DataFrame, corrected: pl.DataFrame) -> Row:
    """Rank the three checked controls in memory. Never write a partial rebuild as a season."""
    if set(corrected["game_id"]) != set(GAMES):
        raise ContractError("the ranking scenario needs all three game controls")
    mask = pl.col("game_id").is_in(GAMES)
    # The original has six nulls and the wrong scores. Require the same retained
    # plays and offense, while allowing changes in labels, probabilities and EPA.
    keys = ["game_id", "game_play_number", "id", "period", "homeTeamId", "awayTeamId", "start.pos_team.id"]
    old = season.filter(mask).select(keys).sort(keys)
    if not old.equals(corrected.select(keys).sort(keys)):
        raise ContractError("replay changed play order, identities or possession")
    if season["season"].null_count() or not (season["season"] == 2026).all() or season["game_id"].null_count():
        raise ContractError("invalid season for the 2026 replay")
    target = _target(season)
    replay = pl.concat([season.filter(~mask), corrected], how="vertical_relaxed")
    rankings = extremes(replay, target)
    # The target is outside the three changed games. Report the denominator
    # change explicitly when a missing value enters the competition.
    for field in ("wpa", "EPA"):
        scored = season[field].drop_nulls()
        if not scored.is_finite().all():
            raise ContractError(f"non-finite baseline {field}")
        rankings[field]["baseline_missing"] = season.height - len(scored)
        rankings[field]["baseline_rank_among_scored"] = 1 + (scored < rankings[field]["target"]).sum()
    # Distinguish restored values from reranking caused by previously priced
    # plays. Only compare controls after exact identity and possession checks.
    previous = season.filter(mask).sort(keys)
    current = corrected.sort(keys)
    changes = []
    for left, right in zip(previous.to_dicts(), current.to_dicts(), strict=True):
        changed = {name: [left[name], right[name]] for name in ("homeScore", "awayScore", "type.text", "wpa", "EPA")
                   if left[name] != right[name]}
        if changed:
            changes.append({"game": left["game_id"], "play": left["id"], "changes": changed})
    # Attribute movement at the exact, unrounded competition threshold.
    # A newly priced row can change the denominator without changing rank.
    for field in ("wpa", "EPA"):
        metric = rankings[field]
        threshold = metric["target"]
        crossed: list[Row] = []
        for change in changes:
            if field not in change["changes"]:
                continue
            before, after = change["changes"][field]
            delta = int(after < threshold) - int(before is not None and before < threshold)
            if delta:
                crossed.append({"game": change["game"], "play": change["play"], "rank_delta": delta})
        if metric["rank"] != metric["baseline_rank_among_scored"] + sum(r["rank_delta"] for r in crossed):
            raise ContractError(f"unexplained {field} ranking change")
        metric["rank_crossings"] = crossed
    rankings["control_changes"] = changes
    return rankings


def _require_unchanged(reference: pl.DataFrame, candidate: pl.DataFrame, reason: str) -> None:
    """Show the first divergent identity or field without dumping a season."""
    keys = ["game_id", "id"]
    left, right = (frame.select(COLUMNS).sort(keys) for frame in (reference, candidate))
    if left.equals(right):
        return
    # Anti-joins require identical key dtypes. Non-key numeric widths can
    # still be compared by value, but e.g. string EPA cannot.
    incompatible = [
        name for name, dtype in left.schema.items()
        if dtype != right[name].dtype
        and (name in keys or not (dtype.is_numeric() and right[name].dtype.is_numeric()))
    ]
    if incompatible:
        raise ContractError(f"{reason}: incompatible column types in {incompatible}")
    for before, after in ((left, right), (right, left)):
        difference = before.select(keys).join(after.select(keys), on=keys, how="anti")
        if difference.height:
            action = "missing" if before is left else "unexpected"
            raise ContractError(f"{reason}: {action} game/play {difference.sort(keys).row(0)}")
    if left.height != right.height:
        raise ContractError(f"{reason}: inconsistent play multiplicity")
    changed = left.select(pl.any_horizontal([left[k].ne_missing(right[k]) for k in COLUMNS])).to_series()
    if not changed.any():
        raise ContractError(f"{reason}: inconsistent column types")
    first = changed.arg_true()[0]
    fields = [k for k in COLUMNS if left[k][first] != right[k][first]]
    raise ContractError(f"{reason}: game/play {left.select(keys).row(first)} differs in {fields}")


def _verify_repair(raw: bytes, digest: str, baseline: pl.DataFrame, corrected: pl.DataFrame) -> Row:
    """Require the proposed season itself to contain the entire replay, with no substitutions."""
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ContractError("repair differs from the expected release digest")
    release = pl.read_parquet(raw, columns=COLUMNS)
    if release["season"].null_count() or not (release["season"] == 2026).all():
        raise ContractError("expected a 2026 repair")
    keys = ["game_id", "id"]
    if release.select(keys).is_duplicated().any():
        raise ContractError("duplicate game/play in proposed repair")
    # A new game can move the target rank without touching a frozen play.
    # Reject repeated order numbers or changing teams even on those additions.
    order = release["game_play_number"]
    if (not order.dtype.is_integer() or order.null_count() or (order <= 0).any()
            or release.select("game_id", "game_play_number").is_duplicated().any()):
        raise ContractError("invalid game play order in proposed repair")
    if release.select("game_id", "homeTeamId", "awayTeamId").n_unique() != release["game_id"].n_unique():
        raise ContractError("team identity changes in proposed repair")
    # The retention join precedes _require_unchanged. A re-encoded ID must
    # report the offending column here, not leak a Polars join error.
    incompatible = [key for key in keys if baseline[key].dtype != release[key].dtype]
    if incompatible:
        raise ContractError(f"repair differs from frozen play identity types: {incompatible}")
    missing = baseline.select(keys).join(release.select(keys), on=keys, how="anti")
    if missing.height:
        raise ContractError(f"repair lost {missing.height} frozen plays, first game/play {missing.sort(keys).row(0)}")
    actual = release.filter(pl.col("game_id").is_in(GAMES))
    _require_unchanged(corrected, actual, "repair does not match all replay controls")
    retained = baseline.filter(~pl.col("game_id").is_in(GAMES)).select(COLUMNS)
    unchanged = release.join(retained.select(["game_id"]).unique(), on="game_id", how="semi")
    _require_unchanged(retained, unchanged, "repair changed a frozen game outside the replay controls")
    added = release.join(baseline.select("game_id").unique(), on="game_id", how="anti")
    # Both frozen ESPN cuts encode the game ID at the start of the play
    # ID. A copied play under a new game passes a composite-key anti-join
    # and can count the same loss twice. Keep the full integer precision.
    game_prefix = pl.col("game_id").cast(pl.String)
    play_id = pl.col("id").cast(pl.String)
    # These 2026 game IDs have nine digits. A truncated ID would
    # otherwise also match the prefix of a retained game's play.
    misplaced = added.filter(
        ~game_prefix.str.contains(r"^[1-9][0-9]{8}$") | ~play_id.str.starts_with(game_prefix) | (play_id == game_prefix)
    )
    if misplaced.height:
        raise ContractError(f"added play ID does not belong to game/play {misplaced.select(keys).sort(keys).row(0)}")
    # Additions have no frozen scoreboard to compare against. A lost
    # score on either side still leaves a perfectly rankable WPA or EPA.
    for field in ("homeScore", "awayScore"):
        if added.height and not added[field].dtype.is_integer():
            raise ContractError(f"added plays require integer {field}")
        invalid = added.filter(pl.col(field).is_null() | (pl.col(field) < 0))
        if invalid.height:
            raise ContractError(f"added play has invalid {field} at game/play {invalid.select(keys).sort(keys).row(0)}")
    # Report the last available snap, never infer a final from a partial feed.
    # A decisive end probability cannot award a regulation loss to the leader.
    last = (added.sort("game_id", "game_play_number").group_by("game_id", maintain_order=True).last()
            .select("game_id", "game_play_number", "period", "homeTeamId", "awayTeamId",
                    "homeScore", "awayScore", "home_wp_after"))
    conflict = last.filter(
        (pl.col("period") >= 4) & pl.col("home_wp_after").is_in([0.0, 1.0])
        & ((pl.col("homeScore") == pl.col("awayScore"))
           | ((pl.col("homeScore") > pl.col("awayScore")) != (pl.col("home_wp_after") == 1.0)))
    )
    if conflict.height:
        raise ContractError(f"added score contradicts terminal WP for game {conflict['game_id'][0]}")
    rankings = extremes(release, _target(release))
    crossings = {field: added.filter(pl.col(field) < rankings[field]["target"])
                 .select("game_id", "id", field).sort([field, "game_id", "id"]).to_dicts()
                 for field in ("wpa", "EPA")}
    # Recount on the frozen schedule independently of any new games.
    for field, plays in crossings.items():
        metric = rankings[field]
        rank = 1 + sum((frame[field] < metric["target"]).sum() for frame in (unchanged, actual))
        if rank + len(plays) != metric["rank"]:
            raise ContractError(f"unexplained {field} movement in proposed repair")
        metric["rank_without_additions"] = rank
        # Supply the two neighboring plays for spot checks on a new release.
        # Count ties before formatting. Neither neighbor is a shared rank.
        ordered = release.select("game_id", "id", field).sort([field, "game_id", "id"])
        tied = (ordered[field] == metric["target"]).sum()
        start = metric["rank"] - 1
        metric["tied_plays"] = tied
        metric["nearest_worse"] = ordered.row(start - 1, named=True) if start else None
        metric["nearest_better"] = ordered.row(start + tied, named=True) if start + tied < ordered.height else None
    return {"repair_sha256": digest, "matched_plays": actual.height,
            "additional_plays": release.height - baseline.height,
            "additional_scoreboards": last.to_dicts(),
            "additional_games": added["game_id"].n_unique(), "additional_losses_above_target": crossings,
            "release_rankings": rankings, "passed": True}


def schedule_parity(plays: pl.DataFrame, raw: bytes, digest: str) -> Row:
    """Check every last scoreboard against a separately captured ESPN final."""
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ContractError("schedule digest mismatch")
    fields = ["game_id", "season", "home_id", "away_id", "home_score", "away_score"]
    schedule = pl.read_parquet(raw, columns=[*fields, "status"])
    if (not schedule.height or schedule["game_id"].is_duplicated().any()
            or any(not schedule[key].dtype.is_integer() or schedule[key].null_count() for key in fields)
            or schedule.filter(pl.col("season").ne_missing(2026) | pl.col("status").ne_missing("STATUS_FINAL")).height):
        raise ContractError("expected unique completed 2026 schedule rows")
    if schedule.filter((pl.col("home_id") == pl.col("away_id"))
                       | (pl.min_horizontal("game_id", "home_id", "away_id") <= 0)
                       | (pl.min_horizontal("home_score", "away_score") < 0)).height:
        raise ContractError("invalid final teams or scores")
    required = ("game_id", "season", "game_play_number", "period", "homeTeamId", "awayTeamId", "homeScore", "awayScore")
    if any(k not in plays or not plays[k].dtype.is_integer() or plays[k].null_count() for k in required):
        raise ContractError("expected complete integer play identities and scoreboards")
    if plays.filter(pl.col("season") != 2026).height:
        raise ContractError("wrong play season")
    if ((plays["game_play_number"] <= 0).any()
            or plays.select("game_id", "game_play_number").is_duplicated().any()):
        raise ContractError("ambiguous game play order")
    # All 948 captures cover all four quarters. Nine include earlier-period
    # rows at the tail, so inspect the whole feed separately from its score.
    quarters = pl.col("period").filter(pl.col("period").is_in([1, 2, 3, 4])).n_unique()
    short = plays.group_by("game_id").agg(quarters).filter(pl.col("period") != 4)
    if short.height:
        raise ContractError(f"game {short['game_id'][0]} missing regulation quarter")
    # A correct final row cannot vouch for the other snaps' team assignments.
    teams = plays.group_by("game_id").agg(pl.col("homeTeamId", "awayTeamId").n_unique())
    if teams.filter((pl.col("homeTeamId") != 1) | (pl.col("awayTeamId") != 1)).height:
        raise ContractError("inconsistent team identity within game")
    finals = schedule.select("game_id", *fields[2:])
    last = (plays.sort("game_play_number").group_by("game_id").last()
            .select("game_id", "homeTeamId", "awayTeamId", "homeScore", "awayScore"))
    expected = {game: score for game, *score in finals.iter_rows()}
    actual = {game: score for game, *score in last.iter_rows()}
    for game in sorted(expected.keys() | actual.keys()):
        if expected.get(game) != actual.get(game):
            raise ContractError(f"game {game} schedule {expected.get(game)} differs from plays {actual.get(game)}")
    # This check certifies final scores only. The pinned projection also
    # contains impossible earlier scores. Localize those for the producer
    # without treating a matching final as approval of the scoring path.
    negative = (plays.filter(pl.min_horizontal("homeScore", "awayScore") < 0)
                .group_by("game_id").agg(pl.len().alias("plays"), pl.col("game_play_number").min().alias("first_play"))
                .sort("game_id").to_dicts())
    return {"schedule_sha256": digest, "matched_finals": len(expected), "passed": True,
            "negative_running_scores": negative}


def rehearse(original: pl.DataFrame, extended: pl.DataFrame, replay: pl.DataFrame) -> Row:
    """Exercise both retention checks in memory without claiming a producer release."""
    projected = pl.concat([extended.filter(~pl.col("game_id").is_in(GAMES)), replay], how="vertical_relaxed")
    stream = io.BytesIO()
    projected.write_parquet(stream)
    raw = stream.getvalue()
    digest = hashlib.sha256(raw).hexdigest()
    checks = [_verify_repair(raw, digest, baseline, replay) for baseline in (original, extended)]
    return {"scenario_only": True, "projection_rows": projected.height,
            "additional_scoreboards": checks[0]["additional_scoreboards"],
            "additional_games": checks[0]["additional_games"],
            "additional_losses_above_target": checks[0]["additional_losses_above_target"],
            "additional_plays": [check["additional_plays"] for check in checks],
            "rankings": checks[0]["release_rankings"], "passed": True}


def candidate(path: Path, season_file: Path | None = None, *, served: tuple[str, str] | None = None,
              verify_repair: tuple[str, str] | None = None, extended_season: Path | None = None,
              repair_schedule: tuple[str, str] | None = None) -> list[Row]:
    if repair_schedule and not verify_repair:
        raise ContractError("--repair-schedule requires --verify-repair")
    if served and season_file is None:
        raise ContractError("--served requires --season-file")
    if verify_repair and season_file is None:
        raise ContractError("--verify-repair requires --season-file")
    plays = {game: pl.read_parquet(path / f"{game}.parquet", columns=COLUMNS) for game in GAMES}
    reports = [play_control(game, frame) for game, frame in plays.items()]
    reports.append(story_controls(
        pl.read_parquet(path / "schedule.parquet", columns=SCHEDULE).to_dicts(),
        pl.read_parquet(path / "story-summary.parquet", columns=SUMMARY).to_dicts(),
        pl.read_parquet(path / "story-periods.parquet", columns=PERIODS).to_dicts(),
    ))
    if not (season_file or extended_season) or not all(row["passed"] for row in reports):
        return reports
    replay = pl.concat(list(plays.values()), how="vertical_relaxed")
    expanded = None
    if extended_season is not None:
        current = extended_season.read_bytes()
        if hashlib.sha256(current).hexdigest() != EXTENDED_SHA256:
            raise ContractError("expected the December 27 season release")
        expanded = pl.read_parquet(current, columns=COLUMNS)
        del current
        reports.append({"scenario_only": True, "season_sha256": EXTENDED_SHA256,
                        "rankings": _rankings(expanded, replay), "passed": True})
    if season_file is not None:
        raw = season_file.read_bytes()
        result = scenario(raw, replay, served=served)
        reports.append({"scenario_only": True, "season_sha256": SEASON_SHA256,
                        "rankings": result, "passed": True})
        if expanded is None and verify_repair is None:
            return reports
        baseline = pl.read_parquet(raw, columns=COLUMNS)
        if expanded is not None:
            reports.append(rehearse(baseline, expanded, replay))
        if verify_repair:
            source, digest = verify_repair
            proposed = Path(source).read_bytes()
            for reference, sha in ((baseline, SEASON_SHA256), (expanded, EXTENDED_SHA256)):
                if reference is not None:
                    reports.append({"baseline_sha256": sha, **_verify_repair(proposed, digest, reference, replay)})
            if repair_schedule:
                filename, pin = repair_schedule
                reports.append(schedule_parity(pl.read_parquet(proposed, columns=COLUMNS), Path(filename).read_bytes(), pin))
    return reports


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory of captured replay controls")
    parser.add_argument("--extended-season", type=Path, metavar="PARQUET",
                        help="Replay the December 27 cut and also protect its extra games during --verify-repair")
    parser.add_argument("--season-file", type=Path, help="2026 baseline Parquet for an in-memory ranking scenario")
    parser.add_argument("--served", nargs=2, metavar=("CURRENT_PARQUET", "SHA256"),
                        help="Also compare the pinned replay to today's read-only SDV rankings (requires --season-file)")
    parser.add_argument("--verify-repair", nargs=2, metavar=("REPAIRED_PARQUET", "SHA256"),
                        help="Check the full repaired season offline against the replay (requires --season-file)")
    parser.add_argument("--repair-schedule", nargs=2, metavar=("ESPN_SCHEDULE_PARQUET", "SHA256"),
                        help="Require all games, teams and final scores to match --verify-repair")
    args = parser.parse_args()
    try:
        pin = (args.served[0], args.served[1]) if args.served else None
        repair = (args.verify_repair[0], args.verify_repair[1]) if args.verify_repair else None
        schedule = (args.repair_schedule[0], args.repair_schedule[1]) if args.repair_schedule else None
        reports = candidate(args.directory, args.season_file, served=pin, verify_repair=repair,
                            extended_season=args.extended_season, repair_schedule=schedule)
    except ContractError as exc:
        parser.error(str(exc))
    except (ValueError, KeyError, TypeError, OSError, pl.exceptions.PolarsError) as exc:
        parser.error(str(exc))
    print(json.dumps(reports))
    return int(not all(report["passed"] is True for report in reports))


if __name__ == "__main__":
    raise SystemExit(main())
