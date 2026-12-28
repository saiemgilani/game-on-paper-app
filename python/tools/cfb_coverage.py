"""Read-only release checks for CFB play rankings and historical story coverage.

From python/ with SDV_AUTH_TOKEN, run python -m tools.cfb_coverage.
Use --inspect-fbs to check the source of every missing FBS story (up to
300 gaps, two reads each). The default samples five per season plus controls.
Live reads are diagnostic until matched against a frozen CFB_COVERAGE_SHA256.
The live slice is independent of a replay. Never infer a complete season
from three matching plays or zero missing values from an unavailable query.
"""

import argparse
import hashlib
import json
import math
import os
from collections.abc import Callable
from time import monotonic
from typing import Any

import polars as pl
import requests

from tools.cfb_play_controls import GAMES, play_control
from tools.cfb_shootouts import COLUMNS
from tools.nfl_usage import ContractError, Row, ServingHTTPError, api, timestamp

LIMIT = 10_000
MAX_FBS_GAPS = 300
FULL_AUDIT_SECONDS = 15 * 60
SEASONS = (*range(2007, 2014), 2024, 2025)
# Do not let a missing final fall out of the denominator while checking restored feeds.
FEED_CONTROLS = {2025: (401754622, 401778314)}
# Replayed 5,408 real plays from 49 games that stopped before the fourth
# quarter with cfb_game_story (4baa610a9cb). Seven reached the final.
# Recheck changed captures before removing a control after a feed repair.
STORY_CONTROLS = {
    2007: (
        272440038, 272442572, 272580009, 272580012, 272580024, 272580265, 272580276,
        272650167, 272722393, 272860127, 272862117, 273142655, 273202117, 273210059,
        273210164, 273210166, 273212229, 273352440,
    ),
    2008: (
        282432305, 282432572, 282852229, 283060098, 283270195, 283272509,
    ),
    2009: (
        292480062, 292482572, 292620070, 292900218, 293040278,
    ),
    2010: (
        302450005, 302540202, 302680062, 302750235, 302890021, 303240005, 303242572,
    ),
    2011: (
        312460130, 312530189, 312532567, 312600239, 313160238,
    ),
    2012: (
        322520052, 322660326, 322870008, 323012711, 323292638,
    ),
    2013: (
        333332117,
    ),
    2024: (
        401628324, 401628333, 401634301,
    ),
}
WHOLE = {
    282432305, 283272509, 312460130, 312600239, 322520052, 322870008, 401628324,
    401628333,  # full-length preview control
}
PARTIAL = {game for games in STORY_CONTROLS.values() for game in games} - WHOLE
CONTROLS = dict.fromkeys(PARTIAL, True) | dict.fromkeys(WHOLE, False)


# Captured period counts help distinguish a truncated summary from a legitimate
# early final. The markers alone cannot establish where the recorded play ends.
THROUGH_TWO = {
    272580009, 272580012, 272580024, 272580265, 272580276, 272722393, 272862117,
    273142655, 273202117, 283060098, 283270195, 293040278, 302890021, 312532567,
    313160238, 323012711, 333332117,
}


def matches_control(game: int, story: Row) -> bool:
    periods = 5 if game == 401628333 else 2 if game in THROUGH_TWO else 3
    partial = CONTROLS[game]
    return (story.get("pbp_partial") is partial and story.get("periods_agree") is (not partial)
            and type(story.get("n_periods")) is int and story["n_periods"] == periods
            and story.get("overtime") is (periods > 4))


def rows(path: str) -> list[Row]:
    page = api(f"cfb/{path}&limit={LIMIT}")
    data = page["data"]
    if not isinstance(data, list) or len(data) >= LIMIT or page["next"] is not None or page["count"] != len(data):
        raise ContractError("unbounded or incomplete response")
    return data


def index(data: list[Row], key: str) -> dict[int, Row]:
    result = {}
    for row in data:
        value = row[key]
        if not str(value).isdecimal() or int(value) <= 0 or int(value) in result:
            raise ContractError("invalid or repeated identity")
        result[int(value)] = row
    return result


def finite(value: Any) -> bool:
    return type(value) in (float, int) and math.isfinite(value)


RANK_COLUMNS = ["season", "game_id", "id", "wpa", "EPA", "wp_before", "wp_after",
                "homeTeamId", "awayTeamId", "start.pos_team.id", "home_wp_before", "home_wp_after"]


def valid_wpa(row: Row) -> bool:
    # The right magnitude from the wrong team's perspective can reverse
    # the ranking while both probabilities and their delta still agree.
    home, away, offense = row["homeTeamId"], row["awayTeamId"], row["start.pos_team.id"]
    if not all(type(team) is int and team > 0 for team in (home, away, offense)):
        return False
    if home == away or offense not in (home, away):
        return False
    for phase in ("before", "after"):
        wp, home_wp = row[f"wp_{phase}"], row[f"home_wp_{phase}"]
        if not all(finite(value) and 0 <= value <= 1 for value in (wp, home_wp)):
            return False
        if abs((wp if offense == home else 1 - wp) - home_wp) > 1e-6:
            return False
    return finite(row["wpa"]) and abs(row["wp_after"] - row["wp_before"] - row["wpa"]) <= 1e-6


def ranking(season: int, game: int, play: int, read: Callable = rows) -> Row:
    path = f"pbp?season={season}&select=" + ",".join(RANK_COLUMNS)
    (target,) = read(f"{path}&game_id={game}&id={play}")
    if int(target["id"]) != play or target["game_id"] != game or target["season"] != season:
        raise ContractError("target mismatch")
    if not valid_wpa(target) or not finite(target["EPA"]):
        raise ContractError("invalid target")
    report: Row = {"season": season, "game": game, "play": play, "passed": True}
    # Each metric has a different threshold. The same play can appear in
    # either tail or be scored for only one metric. Require one coherent row.
    observed: dict[int, Row] = {}
    returned: dict[str, set[int]] = {}
    for metric in ("wpa", "EPA"):
        value = target[metric]
        # Bracket the scored query. A backfill can precede the revision marker.
        missing_path = f"{path}&{metric}__isnull=true"
        missing = index(read(missing_path), "id")
        lower = index(read(f"{path}&{metric}__lt={value}"), "id")
        if missing != index(read(missing_path), "id"):
            raise ContractError("missing plays changed during rank check")
        if any(r["season"] != season or not finite(r[metric]) or r[metric] >= value for r in lower.values()):
            raise ContractError("invalid comparison row")
        if metric == "wpa" and any(not valid_wpa(r) for r in lower.values()):
            raise ContractError("invalid WPA comparison delta")
        if any(r["season"] != season or r[metric] is not None for r in missing.values()):
            raise ContractError("invalid missing-value response")
        if play in lower or play in missing or lower.keys() & missing.keys():
            raise ContractError("inconsistent reads")
        returned[metric] = set(lower) | set(missing)
        for key, row in (lower | missing).items():
            if type(row["game_id"]) is not int or row["game_id"] <= 0:
                raise ContractError("invalid game in ranking")
            if observed.setdefault(key, row) != row:
                raise ContractError("WPA and EPA queries disagree on a play")
        lowest = min(lower, key=lambda k: (lower[k][metric], k), default=play)
        leader = lower.get(lowest, target)
        report[metric] = {
            "value": value, "rank_among_scored": len(lower) + 1,
            "lowest_play": lowest, "lowest_game": leader["game_id"], "lowest_value": leader[metric],
            # Fingerprint the scored comparison set independently of page
            # order, so equal counts cannot conceal a substituted play.
            "lower_sha256": read_digest([{"game": row["game_id"], "play": key, metric: row[metric]}
                                         for key, row in lower.items()]),
            # The rank can only worsen if every missing metric is filled
            # and the scored plays are otherwise unchanged.
            "worst_rank_if_missing_lower": len(lower) + 1 + len(missing),
            "lower_controls": [{"game": r["game_id"], "play": key, "value": r[metric]}
                               for key, r in sorted(lower.items()) if r["game_id"] in GAMES],
            "missing_plays": [{"game": r["game_id"], "play": key,
                               "missing_fields": [col for col in ("wp_before", "wp_after", "wpa", "EPA")
                                                  if not finite(r[col])]} for key, r in sorted(missing.items())],
            "missing_sha256": read_digest(list(missing.values())),
            "missing": len(missing), "affected_games": sorted({r["game_id"] for r in missing.values()}),
        }
        if missing:
            report["passed"] = False
    # If a play was returned for one metric, we also know whether it
    # qualifies for the other. Detect a dropped row even on a stable feed.
    for metric, keys in returned.items():
        for key, row in observed.items():
            if key not in keys and (not finite(row[metric]) or row[metric] < target[metric]):
                raise ContractError("comparison query omitted a known play")
    return report


def story_source(game: int, final: Row | None, story: Row | None, plays: list[Row]) -> Row:
    """Locate a conflict without reassigning sides or pricing a score-only feed."""
    index(plays, "id")
    if any(play["game_id"] != game for play in plays):
        raise ContractError("unexpected story source game")
    teams = {(play["homeTeamId"], play["awayTeamId"]) for play in plays}
    schedule = (final["home_id"], final["away_id"]) if final is not None else None
    summary = (story["home_team_id"], story["away_team_id"]) if story is not None else None
    if not plays:
        source = "no plays"
    elif teams == {(None, None)}:
        source = "missing play identities"
    elif schedule is None:
        source = "no completed schedule entry"
    elif teams == {schedule}:
        source = "plays match schedule"
    elif teams == {summary} and summary == schedule[::-1]:
        source = "plays and story reverse schedule"
    else:
        source = "ambiguous play identities"
    return {"game": game, "schedule": schedule, "story": summary, "finding": source, "plays": len(plays),
            "priced_epa": sum(finite(p["EPA"]) for p in plays), "priced_wpa": sum(finite(p["wpa"]) for p in plays),
            "priced_both": sum(finite(p["EPA"]) and finite(p["wpa"]) for p in plays)}


def period_fields(data: dict[int, Row]) -> Row:
    """Separate an unprojected field from an invalid value or a missing story."""
    fields = ("pbp_partial", "periods_agree", "n_periods", "overtime")
    absent = {field: 0 for field in fields}
    invalid = {field: 0 for field in fields}
    for story in data.values():
        for field in fields:
            if field not in story:
                absent[field] += 1
                continue
            value = story[field]
            if field == "n_periods":
                # The reader permits an explicitly unknown count outside the pinned controls.
                if value is not None and (type(value) is not int or value < 1):
                    invalid[field] += 1
            elif type(value) is not bool:
                invalid[field] += 1
    return {"rows": len(data), "absent": absent, "invalid": invalid,
            "passed": bool(data) and not any(absent.values()) and not any(invalid.values())}


def control_repairs(expected: set[int], finals: dict[int, Row], data: dict[int, Row],
                    conflicts: set[int]) -> dict[str, list[int]]:
    """Group failed pinned games by the first comparison an owner should make."""
    repairs: dict[str, list[int]] = {}
    for game in sorted(expected):
        if game not in finals:
            action = "check-final"
        elif game not in data:
            action = "check-source-and-summary"
        elif game in conflicts:
            action = "check-teams-and-scores"
        elif any(key not in data[game] for key in ("pbp_partial", "periods_agree", "n_periods", "overtime")):
            action = "check-served-schema"
        elif not matches_control(game, data[game]):
            action = "check-period-values"
        else:
            continue
        repairs.setdefault(action, []).append(game)
    return repairs


def story_repairs(gaps: list[int], samples: list[Row]) -> dict[str, list[int]]:
    """Partition every missing FBS story by the next read or rebuild to review."""
    by_game = {row["game"]: row for row in samples}
    groups: dict[str, list[int]] = {"inspect_feed": [], "review_summary": [], "verify_source": []}
    for game in gaps:
        sample = by_game.get(game)
        if sample is None:
            groups["inspect_feed"].append(game)
        elif sample["finding"] == "plays match schedule" and sample["priced_both"]:
            groups["review_summary"].append(game)
        else:
            groups["verify_source"].append(game)
    return groups


def stories(season: int, read: Callable = rows, *, remaining_gaps: int | None = None) -> Row:
    schedule = index(read(f"schedule?season={season}&select=game_id,completed,home_id,away_id,home_points,away_points,fbs_participant"), "game_id")
    finals = {k: v for k, v in schedule.items() if v["completed"] is True}
    data = index(read(f"game_story_summary?season={season}"), "game_id")
    if not finals:
        raise ContractError("empty season")
    fields = period_fields(data)
    unknown_partial = fields["absent"]["pbp_partial"] + fields["invalid"]["pbp_partial"]
    partial = [k for k, v in data.items() if v.get("pbp_partial") is True]
    expected_ids = set(STORY_CONTROLS.get(season, ()))
    # A captured control can still have matching teams when its final
    # status is lost. Report that failure under missing_control_finals.
    # A venue reversal can preserve both teams' scores but fail the game's
    # header check. Distinguish it from a scoring error for the data owner.
    team_conflicts = sorted(k for k in data if k not in schedule or (k not in finals and k not in expected_ids) or any(
        data[k][side + "_team_id"] != schedule[k][side + "_id"] for side in ("home", "away")
    ))
    conflicts = []
    for k in sorted(data.keys() & finals.keys()):
        final, story = finals[k], data[k]
        reversed_sides = (story["home_team_id"], story["away_team_id"]) == (final["away_id"], final["home_id"])
        expected = [final["home_points"], final["away_points"]]
        if reversed_sides:
            expected.reverse()
        scores = [story["home_score"], story["away_score"]]
        if not all(map(finite, scores)) or scores != expected:
            conflicts.append(k)
    # Check the captured season even if a restored table and its schedule
    # both lost a control game. Keep previously checked unexpected IDs too.
    misplaced = sorted((CONTROLS.keys() & schedule.keys()) - expected_ids)
    failures = sorted(k for k in expected_ids.union(misplaced) if not matches_control(k, data.get(k, {})))
    absent = sorted(finals.keys() - data.keys())
    gaps = len(absent)
    # The schedule includes lower divisions. FBS participation is a triage cohort,
    # not a producer eligibility rule, and must never shrink the release denominator.
    fbs = {game for game, final in finals.items() if final.get("fbs_participant") is True}
    unknown = {game for game, final in finals.items() if type(final.get("fbs_participant")) is not bool}
    fbs_gaps = sorted(fbs - data.keys())
    missing_finals = sorted(expected_ids.union(FEED_CONTROLS.get(season, ())) - finals.keys())
    controls_ok = fields["passed"] and not team_conflicts and not conflicts and not failures and not missing_finals and not misplaced
    # Bound the extra requests even if a whole season has been re-keyed.
    samples = []
    # Always inspect the known missing feeds, even when the story has returned.
    feeds = set(FEED_CONTROLS.get(season, ()))
    # A pinned missing story with priced plays needs a different producer
    # repair from a missing feed. Check every such final, even if it sorts
    # beyond the ordinary FBS sample or the schedule omits its FBS flag.
    pinned_gaps = expected_ids.intersection(absent)
    conflicted = sorted(finals.keys() & set(team_conflicts))[:5]
    candidates = sorted(set(fbs_gaps).difference(feeds, pinned_gaps))
    if remaining_gaps is not None and len(fbs_gaps) > remaining_gaps:
        raise ContractError("full FBS inspection exceeds the gap limit")
    selected = feeds.union(pinned_gaps, conflicted, candidates if remaining_gaps is not None else candidates[:5])
    for game in sorted(selected):
        try:
            plays = read(f"pbp?season={season}&game_id={game}&select=game_id,id,homeTeamId,awayTeamId,EPA,wpa")
        except (ServingHTTPError, requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError) as error:
            samples.append({"game": game, "finding": "source unavailable", "error": type(error).__name__})
            controls_ok = False
            continue
        sample = story_source(game, finals.get(game), data.get(game), plays)
        if game in feeds and (
            game not in data or sample["finding"] != "plays match schedule"
            or not sample["priced_both"]
        ):
            controls_ok = False
        samples.append(sample)
    return {"season": season, "finals": len(finals), "without_story": gaps,
            "control_repairs": control_repairs(expected_ids, finals, data, set(team_conflicts + conflicts)),
            "fbs_story_repairs": story_repairs(fbs_gaps, samples),
            "missing_story_sample": absent[:10], "missing_control_finals": missing_finals,
            "fbs_participant": {"finals": len(fbs), "without_story": len(fbs_gaps),
                                "missing_story_sample": fbs_gaps[:10], "unknown_finals": len(unknown),
                                "unsampled_gaps": len(set(fbs_gaps) - {s["game"] for s in samples}),
                                "unknown_without_story": len(unknown - data.keys())},
            "period_fields": fields, "missing_control_stories": [game for game in failures if game not in data],
            "partial_status_unknown": unknown_partial, "partial": len(partial) if data and not unknown_partial else None,
            "team_conflicts": team_conflicts, "source_samples": samples,
            "score_conflicts": conflicts, "failed_controls": failures,
            "misplaced_controls": misplaced, "controls": sorted(CONTROLS.keys() & schedule.keys()), "controls_passed": controls_ok,
            "passed": controls_ok and gaps == 0}


def control_path(game: int) -> str:
    cols = ",".join("period.number" if name == "period" else name for name in COLUMNS)
    return f"pbp?season=2026&game_id={game}&select={cols}"


def control_plays(game: int, read: Callable = rows) -> list[Row]:
    plays = read(control_path(game))
    # The serving API serializes play IDs as strings. Validate before conversion.
    for identity, play in index(plays, "id").items():
        play["id"] = identity
        play["period"] = play.pop("period.number")
    return plays


def live_control(game: int, read: Callable = rows) -> Row:
    return play_control(game, pl.DataFrame(control_plays(game, read), infer_schema_length=None))


def revisions() -> dict[str, str]:
    datasets = api("meta")["datasets"]
    stamps = {name: datasets[name] for name in ("cfb.pbp", "cfb.schedule", "cfb.game_story_summary")}
    if not all(timestamp(value) for value in stamps.values()):
        raise ContractError("missing publication time")
    return stamps


def read_digest(data: list[Row]) -> str:
    # API page order has no meaning. Keep every field and duplicate in the digest.
    serialized = sorted(json.dumps(row, sort_keys=True, allow_nan=False) for row in data)
    return hashlib.sha256("\n".join(serialized).encode()).hexdigest()


def control_inventory(read: Callable) -> Row:
    # The API only accepts one game_id equality. Four two-column reads
    # cover the captured IDs across all seasons, including unprobed years.
    # rows() rejects truncated responses, including any page at LIMIT.
    expected = {game: year for source in (STORY_CONTROLS, FEED_CONTROLS)
                for year, games in source.items() for game in games}
    observed: dict[int, list[int]] = {game: [] for game in expected}
    for low, high in ((272440038, 293040278), (302450005, 333332117),
                      (401628324, 401634301), (401754622, 401778314)):
        for row in read(f"schedule?game_id__gte={low}&game_id__lte={high}&select=season,game_id"):
            game, year = row["game_id"], row["season"]
            if type(game) is not int or not low <= game <= high or type(year) is not int:
                raise ContractError("invalid schedule control range")
            if game in expected:
                observed[game].append(year)
    conflicts = [{"game": game, "expected": expected[game], "observed": sorted(years)}
                 for game, years in observed.items() if years != [expected[game]]]
    return {"schedule_controls": len(expected), "season_conflicts": conflicts, "passed": not conflicts}


def probe(expected: str | None = None, *, inspect_fbs: bool = False) -> list[Row]:
    # /meta may be cached. Hash the exact rows we consume, before normalizing
    # IDs, and bind every query to an independently verified frozen cut.
    deadline = monotonic() + FULL_AUDIT_SECONDS if inspect_fbs else None

    def check_budget() -> None:
        if deadline is not None and monotonic() >= deadline:
            raise ContractError("incomplete FBS inspection: time budget exhausted")

    before = revisions()
    pages: dict[str, str] = {}

    def read(path: str) -> list[Row]:
        check_budget()
        result = rows(path)
        check_budget()
        digest = read_digest(result)
        if pages.setdefault(path, digest) != digest:
            raise ContractError("serving data changed during coverage check")
        return result

    ranking_report = ranking(2026, 401874295, 401874295199, read)
    controls = [live_control(game, read) for game in GAMES]
    result = [ranking_report]
    remaining = MAX_FBS_GAPS if inspect_fbs else None
    for year in SEASONS:
        report = stories(year, read, remaining_gaps=remaining)
        result.append(report)
        if remaining is not None:
            remaining -= report["fbs_participant"]["without_story"]
    result.extend(controls)
    result.append(control_inventory(read))
    # Recheck each distinct successful query once, including story, source,
    # schedule and inventory reads discovered during the scan. The frozen
    # path list bounds traffic even when the first pass repeated a query.
    for path in list(pages):
        read(path)
    check_budget()
    if revisions() != before:
        raise ContractError("feed changed during coverage check")
    check_budget()
    # A failed supplemental request leaves the conflict intact. Keep its
    # diagnostics, but never certify or offer a digest of an incomplete cut.
    if any("error" in sample for row in result for sample in row.get("source_samples", [])):
        return [dict(row, revisions=before, cut_sha256=None, snapshot_matched=False) for row in result]
    digest = hashlib.sha256(json.dumps(pages, sort_keys=True).encode()).hexdigest()
    if expected is not None and digest != expected:
        raise ContractError("content differs from frozen coverage cut")
    return [dict(row, revisions=before, cut_sha256=digest, snapshot_matched=expected is not None) for row in result]


def main(*, inspect_fbs: bool = False) -> int:
    try:
        reports = probe(os.environ.get("CFB_COVERAGE_SHA256"), inspect_fbs=inspect_fbs)
    except (ValueError, KeyError, TypeError, OSError, pl.exceptions.PolarsError) as error:
        print(json.dumps({"error": str(error) if isinstance(error, ContractError) else type(error).__name__,
                          "passed": False}))
        return 1
    controls: set[int] = set()
    for result in reports:
        controls.update(result.get("controls", []))
        print(json.dumps(result))
    if controls != CONTROLS.keys():
        print(json.dumps({"missing_controls": sorted(CONTROLS.keys() - controls)}))
        return 1
    return int(not all(row["passed"] is True and row["snapshot_matched"] for row in reports))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inspect-fbs", action="store_true", help="inspect every missing FBS story source")
    raise SystemExit(main(inspect_fbs=parser.parse_args().inspect_fbs))
