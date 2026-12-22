"""Basketball share cards. The Worker sends the page data and owns response caching.

The processor reads only team art through the same restricted fetcher as football.
"""

from collections.abc import Callable, Collection
from datetime import datetime, timezone
from functools import partial
import logging
import re
from typing import Any, TypeGuard

from flask import Flask, Response, jsonify, request
from flask.typing import ResponseReturnValue, RouteCallable

import share_card


def _game_body(body: object) -> TypeGuard[dict[str, Any]]:
    if not isinstance(body, dict):
        return False
    plays = body.get("plays", [])
    return (
        all(isinstance(body.get(side), dict) for side in ("home", "away"))
        and isinstance(plays, list)
        and all(isinstance(p, list) and len(p) == 3 for p in plays)
    )


def _series_body(body: object) -> TypeGuard[dict[str, Any]]:
    if not isinstance(body, dict) or not all(isinstance(body.get(s), dict) for s in ("a", "b")):
        return False
    games = body.get("games", [])
    return isinstance(games, list) and len(games) <= 7 and all(isinstance(g, dict) for g in games)


def _stats_body(body: object) -> TypeGuard[dict[str, Any]]:
    if not isinstance(body, dict) or not isinstance(body.get("title"), str) or not isinstance(body.get("team"), dict):
        return False
    tiles = body.get("tiles", [])
    return isinstance(tiles, list) and len(tiles) <= 4 and all(
        isinstance(t, dict) and isinstance(t.get("value"), str) and isinstance(t.get("label"), str) for t in tiles
    )


def _error(message: str, status: int = 400) -> tuple[Response, int]:
    return jsonify({"status": "bad", "message": message}), status


def _png(label: str, draw: Callable[[], bytes]) -> ResponseReturnValue:
    # Keep failures inside the authenticated view so they retain the card route's 500 response.
    try:
        png = draw()
    except Exception as exc:
        logging.getLogger("root").error("card: render failed for %s: %r", label, exc)
        return _error("card render failed", 500)
    return Response(png, mimetype="image/png")


def register_basketball_cards(
    app: Flask,
    leagues: Collection[str],
    *,
    require_auth_token: Callable[[RouteCallable], RouteCallable],
    logo_fetch: Callable[[str], bytes | None],
    body_max: int,
) -> None:
    """Register the existing endpoint names without importing the Flask application."""

    def body() -> object:
        if request.content_length is None or request.content_length > body_max:
            return None
        return request.get_json(silent=True)

    def game(league: str, game_id: int) -> ResponseReturnValue:
        state = request.args.get("state")
        if state not in ("live", "final"):
            return _error("state is live|final")
        variant = request.args.get("variant", "full")
        if variant not in share_card.VARIANTS:
            return _error("variant is full|spoilerfree")
        data = body()
        if not _game_body(data):
            return _error("body is {home: {..}, away: {..}, plays: [[period, wp, secs], ..]}")
        return _png(
            f"{league} {game_id}",
            lambda: share_card.render_basketball(data, league, state, logo_fetch, datetime.now(timezone.utc), variant=variant),
        )

    def series(league: str, series_id: str) -> ResponseReturnValue:
        if not re.fullmatch(r"\d{4}-\d{1,9}-\d{1,9}", series_id):
            return _error("a series id is {season}-{team id}-{team id}", 404)
        variant = request.args.get("variant", "full")
        if variant not in share_card.VARIANTS:
            return _error("variant is full|spoilerfree")
        data = body()
        if not _series_body(data):
            return _error("body is {a: {..}, b: {..}, games: [{label, a, b, winner}, ..]}")
        return _png(
            f"{league} series {series_id}",
            lambda: share_card.render_basketball_series(data, league, variant, logo_fetch),
        )

    def stats(league: str, kind: str, subject_id: int) -> ResponseReturnValue:
        data = body()
        if not _stats_body(data):
            return _error("body is {title, team: {..}, tiles: [{value, label, rank}, ..]}")
        return _png(
            f"{league} {kind} {subject_id}",
            lambda: share_card.render_basketball_stats(data, league, logo_fetch),
        )

    for league in leagues:
        app.add_url_rule(
            f"/{league}/<int(min=100000,max=999999999999):game_id>/card.png",
            endpoint=f"card_{league}",
            view_func=require_auth_token(partial(game, league)),
            methods=["POST"],
        )
    for league in ("nba", "wnba"):
        app.add_url_rule(
            f"/{league}/series/<series_id>/card.png",
            endpoint=f"series_card_{league}",
            view_func=require_auth_token(partial(series, league)),
            methods=["POST"],
        )
    for league in leagues:
        app.add_url_rule(
            f"/{league}/<any(players,team):kind>/<int(min=1,max=999999999999):subject_id>/card.png",
            endpoint=f"stats_card_{league}",
            view_func=require_auth_token(partial(stats, league)),
            methods=["POST"],
        )
