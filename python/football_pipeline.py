"""Football payload transformations shared by CFB and NFL.

SportsDataverse owns the play models, drive summaries and situational statistics.
This adapter maps those results to Game on Paper's nested JSON, span keys and
optional sections. Keep reusable calculations in the upstream processors.

The caller owns source selection, stage measurement, QA telemetry and HTTP.
Required processing failures propagate. Each optional section fails independently.
"""

import logging
from collections.abc import Callable, Generator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from typing import Any

from sportsdataverse.errors import NoDataError
from sportsdataverse.cfb import cfb_drive_summary as drive_summary
from sportsdataverse.cfb import cfb_situational_stats as situational_stats

import game_story
import nfl_air_yards
import paper_index
import play_text_cpoe
import span_box
from football_records import fill_success, reshape_records
from span_box_columns import SITUATIONAL

# the windows a situational summary is built for
_SPAN_KEYS = ("q1", "q2", "q3", "q4", "h1", "h2", "ot")


def game_drives(processed_game: dict[str, Any]) -> list[dict[str, Any]]:
    """ESPN's drives grouping in game order, each drive exactly once.

    A live ESPN summary lists the drive in ``drives.current`` inside
    ``drives.previous`` as well (DEN @ KC 401872931, 2026-09-14), so appending
    ``current`` to ``previous`` counted that drive twice: an extra drive for
    the team, a 23rd chart row where 22 drives were played, and every average
    (scoring %, yards, plays, time of possession) skewed. The frontend's drives
    table already dedupes by id; the drive summary never did. First occurrence
    wins, which keeps game order.
    """
    grouping = processed_game.get("drives") or {}
    drives = list(grouping.get("previous") or [])
    if grouping.get("current"):
        drives.append(grouping["current"])
    seen, unique = set(), []
    for drive in drives:
        key = drive.get("id") if isinstance(drive, dict) else None
        if key is not None:
            if key in seen:
                continue
            seen.add(key)
        unique.append(drive)
    return unique


def frameless_features(game: Any) -> list[str]:
    """The frame-dependent features a request loses when ``plays_frame`` is absent.

    Span boxes are listed only when span_box's own lookup also comes up empty:
    it falls back to ``plays_json`` when that is still a polars frame, so the
    log must not report a feature skipped that in fact rendered.
    """
    if getattr(game, "plays_frame", None) is not None:
        return []
    skipped = ["drive summary", "situational stats"]
    if span_box._plays_frame(game) is None:
        skipped.append("span boxes")
    skipped.append("paper index")
    return skipped


@dataclass(slots=True)
class FootballGame:
    league: str
    game_id: int
    processor: Any
    payload: dict[str, Any]
    measure: Callable[[str], AbstractContextManager]

    @contextmanager
    def optional(self, section: str) -> Generator[None, None, None]:
        """An incomplete optional section must never turn a usable game into an error."""
        try:
            yield
        except Exception as exc:
            logging.getLogger("root").warning("%s failed for %s: %s", section, self.game_id, exc)

    def normalize(self) -> None:
        game, processed_game = self.processor, self.payload
        # sportsdataverse skips the models for a final with too few (<50) or too many (>500) plays
        # (corrupt_pbp_check) and hands back the feed's plays unmodelled: nothing to page, so the
        # clean 404, not a KeyError in reshape_records (Sentry GAMEONPAPER-3, 2006-16 partial CFB
        # games). Only when the models really were skipped: plays_frame is set on the modelled path
        # alone, and the pipeline drops admin rows, so a modelled final can end under 50 plays.
        # A game with no plays (pregame, or a final ESPN never charted) keeps its 200, as before.
        corrupt = getattr(game, "corrupt_pbp_check", None)  # test doubles lack it
        if (
            processed_game["plays"]
            and corrupt is not None
            and getattr(game, "plays_frame", None) is None
            and corrupt()
        ):
            raise NoDataError(f"{len(processed_game['plays'])} unmodelled plays: pbp too partial to model")

        fill_success(processed_game["plays"])
        reshape_records(processed_game["plays"])

    def fill_air_yards(self) -> None:
        """The NFL's air yards on a final's plays and box, before enrich() cuts the quarter and half boxes."""
        if self.league != "nfl":
            return
        with self.optional("air yards"), self.measure("air_yards"):
            source = nfl_air_yards.apply(self.processor, self.payload, self.game_id)
            if source:
                self.payload["airYardsSource"] = source

    def enrich(self) -> None:
        game, processed_game = self.processor, self.payload
        league, game_id = self.league, self.game_id
        # Every block below reads the processor's enriched polars frame and is
        # fail-open, so a processor that never exposes one (NFLPlayProcess
        # before sportsdataverse-py's plays_frame landed) silently drops them.
        # Say so once per request instead of letting features vanish unlogged.
        skipped = frameless_features(game)
        if skipped:
            logging.getLogger("root").warning(
                f"{league} processor exposed no plays_frame for {game_id}: {', '.join(skipped)} skipped"
            )

        # Whole-game sections precede window enrichment, which consumes the span boxes.
        with self.optional("drive summary"):
            frame = getattr(game, "plays_frame", None)
            drv = game_drives(processed_game)
            if frame is not None and drv:
                with self.measure("drive_summary"):
                    summary = drive_summary.create_drive_summary(
                        drv, frame,
                        frame["homeTeamId"][0], frame["awayTeamId"][0],
                    )
                if summary:
                    processed_game["driveSummary"] = summary

        with self.optional("situational stats"):
            frame = getattr(game, "plays_frame", None)
            if frame is not None:
                hid, aid = frame["homeTeamId"][0], frame["awayTeamId"][0]
                with self.measure("situational"):
                    sit = span_box.build_window(
                        lambda plays: situational_stats.create_situational_stats(plays, hid, aid),
                        span_box.window_frame(game, frame, SITUATIONAL),
                        frame,
                        empty_ok=False,
                    )
                if sit:
                    processed_game["situationalStats"] = sit

        with self.optional("all-span boxes"):
            with self.measure("span_boxes"):
                boxes = span_box.all_span_boxes(game)
            if boxes:
                processed_game["advBoxScoreSpans"] = boxes

        if league == "nfl":
            with self.optional("play-text CPOE"):
                frame = getattr(game, "plays_frame", None)
                if frame is not None:
                    with self.measure("play_text_cpoe"):
                        play_text_cpoe.add_to_game(processed_game, frame)

        # Only CFB publishes the garbage-time margins.
        if league == "cfb":
            with self.optional("non-garbage box"):
                with self.measure("non_garbage"):
                    box = span_box.non_garbage_box(game)
                if box:
                    processed_game["advBoxScoreNonGarbage"] = box

        with self.optional("paper index"):
            frame = getattr(game, "plays_frame", None)
            if frame is not None:
                with self.measure("paper_index"):
                    pidx = paper_index.compute(
                        frame, frame["homeTeamId"][0], frame["awayTeamId"][0], league=league
                    )
                if pidx:
                    processed_game["paperIndex"] = pidx

        with self.optional("game story"):
            competition = ((processed_game.get("header") or {}).get("competitions") or [{}])[0]
            completed = (competition.get("status") or {}).get("type", {}).get("completed") is True
            with self.measure("game_story"):
                story = game_story.football(
                    getattr(game, "plays_frame", None), league, completed, competition=competition
                )
            if story:
                processed_game["gameStory"] = story

        with self.optional("drive-start EP"):
            self._add_start_ep()
        with self.optional("all-span summaries"):
            self._add_window_summaries()

    def _add_start_ep(self) -> None:
        """Fill missing start EP on full drives and each window using the actual drive start."""
        game, processed_game, league = self.processor, self.payload, self.league
        frame = getattr(game, "plays_frame", None)
        if frame is not None:
            paper_index.add_start_ep(
                (processed_game.get("advBoxScore") or {}).get("drives"), frame, league
            )
            for key, box in (processed_game.get("advBoxScoreSpans") or {}).items():
                parsed = span_box.parse_span(key)
                if parsed is not None and isinstance(box, dict):
                    paper_index.add_start_ep(box.get("drives"), frame, league, window=parsed[1])

    def _add_window_summaries(self) -> None:
        """Keep successful windows when a single quarter or half cannot be computed."""
        game, processed_game = self.processor, self.payload
        frame = getattr(game, "plays_frame", None)
        if frame is not None:
            with self.measure("span_summaries"):  # one stage for the whole window loop
                hid, aid = frame["homeTeamId"][0], frame["awayTeamId"][0]
                narrow = span_box.window_frame(game, frame, SITUATIONAL)
                sit_spans = {}
                for key in _SPAN_KEYS:
                    parsed = span_box.parse_span(key)
                    if parsed is None:
                        continue
                    _, expr = parsed
                    try:  # one bad window must not cost the others
                        w = span_box.build_window(
                            lambda plays: situational_stats.create_situational_stats(
                                plays, hid, aid, window_expr=expr
                            ),
                            narrow,
                            frame,
                        )
                        if w:
                            sit_spans[key] = w
                    except Exception as e:
                        logging.getLogger("root").warning(
                            f"span summaries window {key} failed: {e}"
                        )
                if sit_spans:
                    processed_game["situationalStatsSpans"] = sit_spans
