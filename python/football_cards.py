"""HTTP validation and rendering for both football share-card routes."""

import logging
from datetime import datetime as dt, timezone as tz

from flask import Response, jsonify, request

import share_card


def card_response(league: str, game_id: int, *, summary_for, logo_fetch, body_max: int):
    """The game's 1200x630 share card (share_card.py) as a PNG.

    The Worker names the state it read from ESPN (`pre|live|final`) and the
    variant (`full|spoilerfree`); a pregame card may carry GOP's projection
    (`proj_margin`, home-relative points, and `proj_wp`, the home side's win
    probability). A played game's POST body carries what the page already processed
    (`plays`, `paperIndex`): the Worker takes it from the page's cached `/process`,
    so a card costs drawing and never a second play-by-play run. The PNG's caching is the
    Worker's: this route draws every call, and keeps only a final game's ESPN header (_card_summary).
    """
    state, variant = request.args.get("state"), request.args.get("variant", "full")
    if state not in share_card.STATES or variant not in share_card.VARIANTS:
        return jsonify(
            {
                "status": "bad",
                "message": "state is pre|live|final, variant full|spoilerfree",
            }
        ), 400
    projection = None
    try:
        if request.args.get("proj_margin") is not None:
            wp = request.args.get("proj_wp")
            projection = {
                "margin": float(request.args["proj_margin"]),
                "homeWinProb": float(wp) if wp is not None else None,
            }
    except ValueError:
        return jsonify(
            {"status": "bad", "message": "proj_margin / proj_wp must be numbers"}
        ), 400

    page = request.get_json(silent=True) if request.method == "POST" else None
    if request.method == "POST" and (
        request.content_length is None
        or request.content_length > body_max
        or not isinstance(page, dict)
        or not (
            isinstance(page.get("plays", []), list)
            and all(isinstance(p, dict) for p in page.get("plays", []))
            and isinstance(page.get("paperIndex", {}), dict)
        )
    ):
        return jsonify({"status": "bad", "message": "body is {plays: [..], paperIndex: {..}}"}), 400

    summary = summary_for(league, game_id, final=state == "final")
    if summary is None:
        return jsonify({"status": "bad", "message": "unknown game"}), 404
    # The Worker read the state from its own ESPN fetch. Across a transition (or a
    # stale copy) the two can disagree, and a live game drawn as final would be
    # cached for a year: refuse, and the Worker serves an uncached error instead.
    status = (summary["header"]["competitions"][0].get("status") or {}).get("type") or {}
    actual = "final" if status.get("completed") is True else ("live" if status.get("state") == "in" else "pre")
    if actual != state:
        return jsonify({"status": "bad", "message": f"ESPN says {actual}, not {state}"}), 409

    card = {
        "header": summary["header"],  # shared by every render of a final game: render must not change it
        "gameInfo": summary.get("gameInfo"),
        "projection": projection,
        # the Worker resolves each side's art (astro utils/shareTags.ts cardLogoUrl)
        "logos": {side: request.args.get(f"{side}_logo") for side in ("home", "away")},
    }
    # the page's own processed plays; a card without them draws without the chart
    for key in ("plays", "paperIndex"):
        if state != "pre" and page and page.get(key):
            card[key] = page[key]
    try:
        png = share_card.render(card, league, state, variant, logo_fetch, dt.now(tz.utc))
    except Exception as e:  # not a 401: require_auth_token answers that for any raise
        logging.getLogger("root").error(f"card: render failed for {league} {game_id}: {e!r}")
        return jsonify({"status": "bad", "message": "card render failed"}), 500
    return Response(png, mimetype="image/png")
