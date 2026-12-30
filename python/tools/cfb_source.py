"""Compare local CFB drive credits and six served story frames to pinned SDK controls."""

import argparse
import json
import re
from pathlib import Path

import polars as pl

from tools.cfb_coverage import finite, matches_control, read_digest, revisions, rows
from tools.cfb_rebuild import SCHEDULE, story_final_matches
from tools.nfl_usage import ContractError, Row

# Pinned SDK replay over captured plays, documented in docs/cfb-rebuild-controls.md.
SEASONS = {272580024: 2007, 302450005: 2010, 401628333: 2024}
# The three independently captured scoreboards in cfb_rebuild.json.gz.
# A missing or stale summary cannot corroborate the schedule on its own.
FINAL_SCORES = {272580024: (37, 0), 302450005: (31, 32), 401628333: (34, 27)}
DRIVE_COLUMNS = [
    "game_id",
    "id",
    "game_play_number",
    "drive.id",
    "pos_team_id",
    "homeTeamId",
    "awayTeamId",
    "homeScore",
    "awayScore",
    "period.number",
    "drive_pts",
]
DRIVE_SHA256 = "bbd09983ad0b0108d1f4b77bba691b192224c6ef8a35c0c696ba7d0549c5d8b0"
STORY_SHA256 = {
    272580024: {
        "summary": "a142ae1f563ea3602fd0a6603349fface5e3354b36fbb891eac1e81d9662ecb1",
        "edges": "1f1129277d04b482d11dd5f5984f9f45a31e0928f26a1468ce4ce0970dbbd47b",
        "moment": "3633cbf43fff8be8b466f1c4f162332ff473b22e0d8f153bca4093aa8ed3a8f6",
        "periods": "42e35c7490600185b7995ad1175918ad67d9adbdf33d96657e343362ff726684",
        "runs": "6060f9c368d0e59954d1cef91ce0a380d32eb8c5f875ab897f81c27a5b897813",
        "performers": "42631dd7580b754e7860474ffff6b63e62deaa93a4012a5200e6ff2fffc4c393",
    },
    302450005: {
        "summary": "94d2099c09ace49f1893a0e5faacc09021de65a4d547b4b54230bc2946eac952",
        "edges": "a7b29270d602a72627d7d8fe27e57664852d8f849e115dae508e30bbb550f2f9",
        "moment": "384492a6c61e731f284bedc019b32bcef3ef5e4712711251abd5757553b069d5",
        "periods": "c37b50b6d6c9c7fb5a65fa0b245b3e9fb586366b7e201a250776954aedf3ecc1",
        "runs": "7124a7bfb608be3c56e5a535b6d45425e7cd0384a8bf6c7a88a21e0d8d902e82",
        "performers": "6b0d5d2e80ae77ad73e169a50af003f17ee23674f8defd3a53a3c474feb6c1e0",
    },
    401628333: {
        "summary": "8f74464ad95a5d8f92b0a1ecf7103ebee2bf932b13b6cd30def51f66a95c71c1",
        "edges": "91d245b7cb835e9d234a3a0fbe2c3f6eb60009411c397e70d4ac07dd2abc6959",
        "moment": "f042898b6816a208b0db29a543fdf370624ea45f98b37228e5ca76140d0ceea4",
        "periods": "f5ca234f23abaca3cbad46ea3c4ed2a09fb6be36140c0cf1c3a03e9fc7194ad9",
        "runs": "c0d7975a409febfc323a5f6bb523b58ea0e2469d4557119e13df8ec22f38f3cf",
        "performers": "a7602bcbcc7cae13768021d1ac7c0ab3a23da0675fe72ab4a0de8177f4a2b329",
    },
}


def drive_check(credits: pl.DataFrame) -> Row:
    """Each producer must independently match the same 374 plays, including duplicate counts."""
    projected = credits.select(DRIVE_COLUMNS)
    digest = read_digest(projected.to_dicts())
    return {
        "rows": projected.height,
        "sha256": digest,
        "passed": digest == DRIVE_SHA256,
    }


def story_check(game: int, frames: dict[str, list[Row]]) -> Row:
    mismatches = []
    missing = []
    for name, expected in STORY_SHA256[game].items():
        data = frames.get(name, [])
        if not data and expected != read_digest([]):
            missing.append(name)
            continue
        # Season is added during serving. All SDK fields, including the complete
        # period sequence, edge credits and exact moment play ID, remain bound.
        projected = [{k: v for k, v in row.items() if k != "season"} for row in data]
        if (
            any(row.get("season", SEASONS[game]) != SEASONS[game] for row in data)
            or read_digest(projected) != expected
        ):
            mismatches.append(name)
    return {
        "game_id": game,
        "different_frames": mismatches,
        "missing_frames": missing,
        "passed": not missing and not mismatches,
    }


def drive_differences(raw: pl.DataFrame, season: pl.DataFrame) -> list[Row]:
    """Compare each field without allowing agreement between producers to override either pin."""
    differences = []
    for game in SEASONS:
        left, right = (
            data.filter(pl.col("game_id") == game).sort("id") for data in (raw, season)
        )
        if not left["id"].equals(right["id"]) or left["id"].n_unique() != left.height:
            differences.append({"game_id": game, "different_play_ids": True})
            continue
        counts = {
            key: int(left[key].ne_missing(right[key]).sum()) for key in DRIVE_COLUMNS
        }
        if any(counts.values()):
            differences.append(
                {"game_id": game, "changes": {k: v for k, v in counts.items() if v}}
            )
    return differences


def score_replay(raw: pl.DataFrame, season: pl.DataFrame, summary: Row) -> list[Row]:
    """Explain the 2010 conflict only when ESPN confirms the next scoring play."""
    if not drive_check(season)["passed"]:
        raise ContractError("unexpected season drive export")
    events = {}
    for event in summary["scoringPlays"]:
        play_id = event.get("id")
        if not re.fullmatch(r"[1-9][0-9]{11}", str(play_id)):
            raise ContractError("invalid 2010 scoring play ID")
        events[int(play_id)] = event
    if len(events) != len(summary["scoringPlays"]):
        raise ContractError("duplicate scoring play")
    windows = []
    corrected = season.select(DRIVE_COLUMNS)
    # These three early changes already include the later TD's entire credit.
    # The September FAU scoring summary independently fixes the scoring
    # team, quarter, clock and score after each conversion attempt.
    for field, prior, prior_clock, start, end, team, quarter, clock, score in (
        ("awayScore", 302450005049, "11:59", 302450005052, 302450005068, "2226", 2, "3:36", (14, 12)),
        ("homeScore", 302450005068, "3:36", 302450005077, 302450005078, "5", 2, "0:46", (21, 12)),
        ("homeScore", 302450005079, "0:46", 302450005094, 302450005095, "5", 3, "11:50", (28, 12)),
    ):
        if min((i for i in events if i >= start), default=None) != end:
            raise ContractError("unexpected scoring play")
        # Confirm both endpoints independently. The conversion at 079
        # repeats 078's totals, but is a separate event in the summary.
        if max((i for i in events if i < start), default=None) != prior:
            raise ContractError(f"unexpected scoring play before {start}")
        # All three preceding scores belong to the offense on these
        # specific snaps. The drive export omits the clock.
        anchor = season.filter(pl.col("id") == prior)
        if (
            events[prior]["team"]["id"],
            events[prior]["period"]["number"],
            events[prior]["clock"]["displayValue"],
        ) != (str(anchor["pos_team_id"].item()), anchor["period.number"].item(), prior_clock):
            raise ContractError(f"scoring team or clock differs at {prior}")
        previous = season.filter(pl.col("id") == start - 1)
        if (events[prior]["homeScore"], events[prior]["awayScore"]) != previous.select(
            "homeScore", "awayScore"
        ).row(0):
            raise ContractError(f"scoring total disagrees before {start}")
        before = previous[field].item()
        after = season.filter(pl.col("id") == end)[field].item()
        totals = (
            season.filter(pl.col("id") == end).select("homeScore", "awayScore").row(0)
        )
        event = events[end]
        if (
            event["team"]["id"],
            event["period"]["number"],
            event["clock"]["displayValue"],
        ) != (team, quarter, clock):
            raise ContractError("scoring team or clock differs from school summary")
        if (event["homeScore"], event["awayScore"]) != totals or totals != score:
            raise ContractError("scoring total disagrees")
        # A producer rerun may already agree with the pinned season on
        # some or all of the rows. Explain only the remaining differences.
        window = pl.col("id").is_between(start, end - 1)
        segment = raw.filter(window).sort("id")
        # A partial repair can move the boundary, but the score cannot
        # rise, revert and rise again before the one documented touchdown.
        if (segment[field].diff() < 0).any():
            raise ContractError(f"{field} reverses before scoring play {end}")
        delayed = segment.filter(pl.col(field) == before)["id"].to_list()
        if not delayed:
            continue
        corrected = corrected.with_columns(
            pl.when(pl.col("id").is_in(delayed))
            .then(before)
            .otherwise(pl.col(field))
            .alias(field)
        )
        windows.append(
            {
                "field": field,
                "quarter": quarter,
                "clock": clock,
                "first_early_play": delayed[0],
                "scoring_play": end,
                "before": before,
                "after": after,
                "rows": len(delayed),
            }
        )
    if not corrected.sort("game_id", "id").equals(
        raw.select(DRIVE_COLUMNS).sort("game_id", "id")
    ):
        raise ContractError("unexplained drive differences after scoring replay")
    # The scoring feed also includes a defensive score (108) and conversion
    # attempts at unchanged totals. The starting offense is not the scorer.
    expected = [302450005000 + n for n in (27, 39, 49, 68, 78, 79, 95, 96, 108, 118)]
    if list(events) != expected:
        raise ContractError("unexpected 2010 scoring sequence")
    previous_home = previous_away = 0
    scorer = None
    previous_clock = None
    # Sorted clocks can still be wrong by a second. Check the source stamps
    # against the captured scoring summary, including the defensive touchdown.
    clocks = ("4:58", "0:42", "11:59", "3:36", "0:46", "0:46", "11:50", "11:50", "6:19", "2:28")
    for (play, event), expected_clock in zip(events.items(), clocks, strict=True):
        home, away, quarter, home_id, away_id = season.filter(pl.col("id") == play).select(
            "homeScore", "awayScore", "period.number", "homeTeamId", "awayTeamId"
        ).row(0)
        if home > previous_home:
            scorer = home_id
        elif away > previous_away:
            scorer = away_id
        if (event["homeScore"], event["awayScore"], event["period"]["number"], event["team"]["id"]) != (
            home, away, quarter, str(scorer)
        ):
            raise ContractError(f"2010 scoring sequence disagrees at {play}")
        # The source folds successful PATs into the touchdown score. The
        # repeated total must share the same clock as its touchdown.
        stamp = event["clock"]["displayValue"]
        if not isinstance(stamp, str) or not re.fullmatch(r"(?:[0-9]|1[0-4]):[0-5][0-9]|15:00", stamp):
            raise ContractError(f"invalid scoring clock at {play}")
        minutes, seconds = map(int, stamp.split(":"))
        elapsed = quarter * 900 - (minutes * 60 + seconds)
        repeated = (home, away) == (previous_home, previous_away)
        if previous_clock is not None and (elapsed < previous_clock or (repeated and elapsed != previous_clock)):
            raise ContractError(f"inconsistent scoring clock at {play}")
        if stamp != expected_clock:
            raise ContractError(f"scoring clock differs from captured summary at {play}")
        previous_clock = elapsed
        previous_home, previous_away = home, away
    return windows


# Game, play ID, WPA and EPA from each December 14 season file. The API
# represents long play IDs as strings. Never pass them through a float.
PLAY_SHA256 = {
    272580024: "1afaa05ea00c106da7387e76fc5010f737941e54313097d5a3113f71b1c5d498",
    302450005: "47f9cf291b3ba06d85a166b65add8461a6fd72ae2f2c14ef751c9a7434498b21",
    401628333: "19c8a7142c14285954b305d1befcca46807ca20d17c9f63afb4e5b0224e1809d",
}


# Bind score timing, order and team assignments even on non-moment plays.
CONTEXT_FIELDS = [
    "game_id",
    "id",
    "game_play_number",
    "homeTeamId",
    "awayTeamId",
    "pos_team_id",
    "homeScore",
    "awayScore",
]
MOMENT_FIELDS = {"period": "period.number", "clock": "clock.displayValue", "text": "text"}
CONTEXT_SHA256 = {
    272580024: "d7f01648de7146a976b77ce1b4d40b799cc71f1f97bd6ca4ca0b6a07048c8012",
    302450005: "5ccfc0d443e0dc10a310fee434351e90f423009e241f16c2308f38812fbda80b",
    401628333: "b16bc2a56e34f4713fb77125fa14ba9a5a29f832eca8fd64b3a134f6aa32fce9",
}


def served_check(game: int, frames: dict[str, list[Row]], plays: list[Row]) -> Row:
    report = story_check(game, frames)
    data = [
        {"game_id": p["game_id"], "id": str(p["id"]), "wpa": p["wpa"], "EPA": p["EPA"]}
        for p in plays
    ]
    report["play_revision_matches"] = read_digest(data) == PLAY_SHA256[game]
    context = [
        {k: str(p["id"]) if k == "id" else p.get(k) for k in CONTEXT_FIELDS}
        for p in plays
    ]
    report["play_context_matches"] = read_digest(context) == CONTEXT_SHA256[game]
    # Express the starting offense's WPA from the home perspective, as in the story.
    moments = frames.get("moment", [])
    moment = moments[0] if len(moments) == 1 else {}
    summaries = frames.get("summary", [])
    summary = summaries[0] if len(summaries) == 1 else {}
    report["coverage_matches"] = matches_control(game, summary)
    home, away = summary.get("home_team_id"), summary.get("away_team_id")
    offense = moment.get("team_id")
    # Two missing IDs must never count as a matching offense or side.
    served_id = str(moment["play_id"]) if moment.get("play_id") is not None else None
    matching = [p for p in plays if str(p["id"]) == served_id]
    play = matching[0] if len(matching) == 1 else None
    home_wpa = None
    if (
        play is not None
        and finite(play.get("wpa"))
        and home is not None
        and away is not None
        and home != away
        and offense in (home, away)
        and (play.get("homeTeamId"), play.get("awayTeamId")) == (home, away)
        and play.get("pos_team_id") == offense
        and play.get("game_id") == game
        and play.get("game_play_number") == moment.get("order")
        and play.get("homeScore") == moment.get("home_score")
        and play.get("awayScore") == moment.get("away_score")
    ):
        home_wpa = play["wpa"] if offense == home else -play["wpa"]
    report["moment_matches_play"] = finite(moment.get("wpa")) and home_wpa == moment["wpa"]
    # Keep display mismatches separate from a wrong price or selection.
    report["moment_details_match"] = play is not None and all(
        play.get(column) is not None and play[column] == moment.get(key)
        for key, column in MOMENT_FIELDS.items()
    )
    # A partial feed can end with the eventual loser ahead. Use the
    # result in the summary, checked against the final in verify_refresh.
    winner = summary.get("winner_team_id")
    winner_wpa = None
    if home_wpa is not None and winner in (home, away):
        winner_wpa = home_wpa if winner == home else -home_wpa
    report["moment_matches_winner"] = finite(moment.get("winner_wpa")) and winner_wpa == moment["winner_wpa"]
    # A missing bundle can still have a valid source play. Keep the
    # play IDs lossless in JSON, and never break a tie by response order.
    priced = [p for p in plays if p.get("game_id") == game and finite(p.get("wpa"))]
    peak = max((abs(p["wpa"]) for p in priced), default=None)
    # A stale play can have its price corrected and still be the wrong
    # highlight. Check selection separately from the published number.
    report["moment_is_leader"] = home_wpa is not None and abs(home_wpa) == peak
    report["moment_comparison"] = {
        "served_id": served_id,
        "served_home_wpa": moment.get("wpa"),
        "play_home_wpa": home_wpa,
        "served_winner_wpa": moment.get("winner_wpa"),
        "play_winner_wpa": winner_wpa,
        "largest_abs_wpa": peak,
        "candidate_ids": sorted(str(p["id"]) for p in priced if abs(p["wpa"]) == peak),
    }
    report["passed"] = (
        report["passed"]
        and report["coverage_matches"]
        and report["play_revision_matches"]
        and report["play_context_matches"]
        and report["moment_matches_play"]
        and report["moment_details_match"]
        and report["moment_matches_winner"]
        and report["moment_is_leader"]
    )
    return report


def _expected_moment(game: int, report: Row, plays: list[Row], schedule: list[Row]) -> Row | None:
    """Recover the expected story row even when the served bundle is missing."""
    leaders = report["moment_comparison"]["candidate_ids"]
    if (len(schedule) != 1 or len(leaders) != 1
            or not report["play_revision_matches"] or not report["play_context_matches"]):
        return None
    play = next(p for p in plays if str(p["id"]) == leaders[0])
    final = schedule[0]
    home, away = final.get("home_points"), final.get("away_points")
    if (final.get("completed") is not True or final.get("game_id") != game
            or final.get("home_id") != play["homeTeamId"] or final.get("away_id") != play["awayTeamId"]
            or type(home) is not int or type(away) is not int or (home, away) != FINAL_SCORES[game]):
        return None
    home_wpa = play["wpa"] if play["homeTeamId"] == play["pos_team_id"] else -play["wpa"]
    moment = {
        "game_id": game, "play_id": int(play["id"]), "order": play["game_play_number"],
        "team_id": play["pos_team_id"], "home_score": play["homeScore"], "away_score": play["awayScore"],
        "rule": "max_abs_wpa", "wpa": home_wpa, "winner_wpa": home_wpa if home > away else -home_wpa,
        **{field: play.get(column) for field, column in MOMENT_FIELDS.items()},
    }
    if read_digest([moment]) != STORY_SHA256[game]["moment"]:
        return None
    return dict(moment, play_id=leaders[0])


def verify_refresh() -> list[Row]:
    """Reject a mixed refresh even when summary metadata lags the other tables."""
    before = revisions()
    first: dict[str, str] = {}
    reports = []

    def snapshot(path: str) -> list[Row]:
        data = rows(path)
        first[path] = read_digest(data)
        return data

    for game, season in SEASONS.items():
        frames = {
            name: snapshot(f"game_story_{name}?season={season}&game_id={game}")
            for name in STORY_SHA256[game]
        }
        columns = [*CONTEXT_FIELDS, *MOMENT_FIELDS.values(), "wpa", "EPA"]
        plays = snapshot(f"pbp?season={season}&game_id={game}&select={','.join(columns)}")
        schedule = snapshot(
            f"schedule?season={season}&game_id={game}&select={','.join(SCHEDULE)}"
        )
        report = served_check(game, frames, plays)
        report["schedule_matches"] = (
            len(schedule) == 1
            and len(frames["summary"]) == 1
            and story_final_matches(game, schedule[0], frames["summary"][0])
        )
        # A changed final can preserve the winner and therefore the same
        # winner WPA. Never show a proposed row against a final contradicted
        # by the pinned SDK summary. Missing bundles still get diagnostics.
        pinned_summary = read_digest(frames["summary"]) == STORY_SHA256[game]["summary"]
        report["expected_moment"] = (
            _expected_moment(game, report, plays, schedule)
            if not pinned_summary or report["schedule_matches"] else None
        )
        report["passed"] = report["passed"] and report["schedule_matches"] and report["expected_moment"] is not None
        reports.append(report)
    # Avoid a second pass on known failures. Only a successful snapshot could
    # otherwise be mistaken for evidence that a refresh completed.
    if all(r["passed"] for r in reports):
        for path, digest in first.items():
            if read_digest(rows(path)) != digest:
                raise ContractError(
                    f"CFB story refresh changed during verification: {path}"
                )
        if revisions() != before:
            raise ContractError(
                "CFB story refresh changed during verification: publication metadata"
            )
    return reports


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="mode", required=True)
    drive = commands.add_parser("drives", help="Two control-only Parquet exports")
    drive.add_argument("raw", type=Path)
    drive.add_argument("season", type=Path)
    drive.add_argument(
        "--score-replay",
        type=Path,
        help="Explain early score changes with the 302450005 ESPN summary",
    )
    commands.add_parser(
        "served", help="Check all six game-story tables for each control"
    )
    args = parser.parse_args()
    if args.mode == "drives":
        if args.raw.samefile(args.season):
            parser.error("provide separate raw and season exports")
        raw, season_data = (
            pl.read_parquet(path, columns=DRIVE_COLUMNS)
            for path in (args.raw, args.season)
        )
        reports = [
            {"producer": "raw", **drive_check(raw)},
            {"producer": "season", **drive_check(season_data)},
        ]
        reports[0]["differences_from_season"] = drive_differences(raw, season_data)
        if args.score_replay:
            try:
                reports[0]["early_scores"] = score_replay(
                    raw, season_data, json.loads(args.score_replay.read_bytes())
                )
            except (ContractError, KeyError, ValueError) as exc:
                parser.error(str(exc))
    else:
        try:
            reports = verify_refresh()
        except ContractError as exc:
            parser.error(str(exc))
    print(json.dumps(reports))
    return int(not all(report["passed"] for report in reports))


if __name__ == "__main__":
    raise SystemExit(main())
