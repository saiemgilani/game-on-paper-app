"""The share card (share_card.py) and its route, on the committed real games, offline.

The renderer is driven with the real `/process` payloads (conftest `processed`);
the route with the offline processors of tests/test_usage_box_route.py. Logos come
from a stub returning a 1x1 PNG, so nothing reaches ESPN.
"""

import copy
import gzip
import importlib
import io
import json
import re
import struct
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from sportsdataverse.cfb import CFBPlayProcess

import share_card
from tests.test_usage_box_route import GAMES, PROCESSORS, _OfflineCFB, _auth

FIX = Path(__file__).parent / "fixtures"
# 01:41 UTC on 3 Oct 2026 is 9:41 PM EDT on the 2nd
NOW = datetime(2026, 10, 3, 1, 41, tzinfo=timezone.utc)
SCORE = re.compile(r"\d+ @ .* \d+")
OT = re.compile(r"\b\d*OT\b")


def _png_1x1():
    buf = io.BytesIO()
    Image.new("RGBA", (1, 1), (0, 0, 0, 0)).save(buf, format="PNG")
    return buf.getvalue()


LOGO = _png_1x1()


def _size(png):
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", png[16:24])  # IHDR width, height


def _render(game, state, variant, league="cfb", logo=lambda url: LOGO):
    drawn = []
    png = share_card.render(game, league, state, variant, logo, NOW, drawn)
    assert _size(png) == (1200, 630)
    return png, drawn


def _live(game, n_plays):
    """The real final game cut to its first `n_plays`, with the status ESPN shows mid-game."""
    g = copy.deepcopy(game)
    g["plays"] = g["plays"][:n_plays]
    last = g["plays"][-1]
    comp = g["header"]["competitions"][0]
    comp["status"]["type"].update(
        completed=False, name="STATUS_IN_PROGRESS", state="in"
    )
    comp["status"]["period"] = last["period"]
    comp["status"]["displayClock"] = last["clock"]["displayValue"]
    for c in comp["competitors"]:
        c["score"] = str(
            last["homeScore"] if c["homeAway"] == "home" else last["awayScore"]
        )
        c["winner"] = None
    return g


def _pregame(projection=None):
    with gzip.open(FIX / "cfb_summary_400869270.json.gz", "rt", encoding="utf-8") as fh:
        summary = json.load(fh)
    return {
        "header": summary["header"],
        "gameInfo": summary.get("gameInfo"),
        "projection": projection,
    }


def test_final_card(processed):
    _, drawn = _render(processed("cfb"), "final", "full")
    assert "Central Michigan 30 @ Oklahoma State 27" in drawn
    assert any(s.startswith("Final") for s in drawn)
    assert any(s.startswith("Deserved Win %: ") for s in drawn)
    assert "gameonpaper.com" in drawn


@pytest.mark.parametrize(
    "share, side, pct",
    [(0.997, "home", 99), (0.003, "away", 99), (0.995, "home", 99), (0.625, "home", 63),
     (0.375, "away", 62), (0.5, "home", 50)],
)
def test_final_card_clamps_deserved_win_like_the_page(processed, share, side, pct):
    """The card's Deserved Win % is the page's (PaperIndex.astro clampPct): the home
    share rounded half-up and held to 1..99, so a blowout reads 99% on both, not 100%."""
    game = copy.deepcopy(processed("cfb"))
    game["paperIndex"] = {"homeShare": share}
    abbr = share_card._side(game["header"]["competitions"][0], side)["abbr"]
    _, drawn = _render(game, "final", "full")
    assert [s for s in drawn if s.startswith("Deserved Win %: ")] == [
        f"Deserved Win %: {abbr} {pct}%"
    ]


@pytest.mark.parametrize("league", ["cfb", "nfl"])
def test_live_card_says_when_it_was_drawn(processed, league):
    game = _live(processed(league), 110)
    last = game["plays"][-1]
    _, drawn = _render(game, "live", "full", league)
    assert (
        f"Live / Q{last['period']} {last['clock']['displayValue']} / as of 9:41 PM ET"
        in drawn
    )
    assert not any(s.startswith("Deserved Win") for s in drawn)  # not decided yet


@pytest.mark.parametrize("projection", [None, {"margin": -3.46, "homeWinProb": 0.38}])
def test_pregame_card_from_the_espn_summary(projection):
    _, drawn = _render(_pregame(projection), "pre", "full")
    assert "Central Michigan @ #22 Oklahoma State" in drawn
    assert "Boone Pickens Stadium, Stillwater, OK" in drawn
    assert any(s.endswith("12:00 PM ET / FS1") for s in drawn)
    lines = [s for s in drawn if s.startswith("Projection")]
    assert lines == (["Projection: CMU by 3.5 (62%)"] if projection else [])


@pytest.mark.parametrize("state", ["final", "live"])
def test_spoiler_free_card_draws_no_result(processed, state, monkeypatch):
    # the WP line is the result drawn as a picture: the spoiler-free card never draws it
    def no_chart(*a, **k):
        raise AssertionError("the spoiler-free card drew the WP chart")

    monkeypatch.setattr(share_card._Card, "wp", no_chart)
    for league in ("cfb", "nfl"):
        game = processed(league) if state == "final" else _live(processed(league), 110)
        _, drawn = _render(game, state, "spoilerfree", league)
        for s in drawn:
            assert not SCORE.search(s), s
            assert "Deserved Win" not in s, s
            assert not OT.search(s), s
        assert any("Excitement" in s for s in drawn)
        assert any(s.startswith("Final" if state == "final" else "Live") for s in drawn)
        comp = game["header"]["competitions"][0]
        for c in comp["competitors"]:
            assert any(c["team"]["location"] in s for s in drawn)
        # live: the clock (and so any overtime) stays off the spoiler-free card
        if state == "live":
            assert "Live / as of 9:41 PM ET" in drawn


def test_spoiler_free_hides_overtime(processed):
    game = copy.deepcopy(processed("cfb"))
    game["header"]["competitions"][0]["status"]["type"]["detail"] = "Final/OT"
    live = _live(processed("cfb"), 110)
    live["header"]["competitions"][0]["status"]["period"] = 5
    for g, state in ((game, "final"), (live, "live")):
        _, drawn = _render(g, state, "spoilerfree")
        assert not any(OT.search(s) for s in drawn), drawn
    _, drawn = _render(game, "final", "full")
    assert any(s.startswith("Final/OT") for s in drawn)  # the full card may say it


def test_pregame_has_nothing_to_spoil():
    assert (
        _render(_pregame(), "pre", "spoilerfree")[1]
        == _render(_pregame(), "pre", "full")[1]
    )


def test_without_paper_index(processed):
    game = {k: v for k, v in processed("cfb").items() if k != "paperIndex"}
    _, drawn = _render(game, "final", "full")
    assert not any(s.startswith("Deserved Win") for s in drawn)


def test_missing_logo_prints_the_abbreviation(processed):
    _, drawn = _render(processed("cfb"), "final", "spoilerfree", logo=lambda url: None)
    assert {"CMU", "OKST"} <= set(drawn)


def test_colors_are_the_teams_own(processed):
    game = processed("cfb")
    comp = game["header"]["competitions"][0]
    okst = next(c["team"] for c in comp["competitors"] if c["homeAway"] == "home")
    assert share_card._color(okst) == "#" + okst["color"]
    # a color that would vanish on the white card falls back to the alternate, then ink
    assert (
        share_card._color({"color": "ffffff", "alternateColor": "4c0027"}) == "#4c0027"
    )
    assert (
        share_card._color({"color": "ffffff", "alternateColor": "f0f0f0"})
        == share_card.INK
    )
    # ... and reaches the image: the team labels are drawn in it
    png, _ = _render(game, "final", "full")
    rgb = tuple(int(okst["color"][i : i + 2], 16) for i in (0, 2, 4))
    assert rgb in Image.open(io.BytesIO(png)).convert("RGB").get_flattened_data()
    # no palette of our own: the only literal colors are matplotlib's defaults
    assert not re.search(r"#[0-9a-fA-F]{3,6}\b", Path(share_card.__file__).read_text())


def test_unknown_state_or_variant_raises(processed):
    with pytest.raises(ValueError):
        share_card.render(
            processed("cfb"), "cfb", "halftime", "full", lambda u: None, NOW
        )


# --- the route -----------------------------------------------------------------


class _Unknown(CFBPlayProcess):
    """ESPN has no such game: the fetch raises, as sdv-py's download does on a 404."""

    def espn_cfb_pbp(self, summary=None, **kwargs):
        raise RuntimeError("404 from ESPN")


def _as(state):
    """The offline CFB processor with ESPN's status set to `state` (the plays stay real)."""
    status = {
        "pre": {"state": "pre", "completed": False, "name": "STATUS_SCHEDULED"},
        "live": {"state": "in", "completed": False, "name": "STATUS_IN_PROGRESS"},
        "final": {},
    }[state]

    class Processor(_OfflineCFB):
        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            self._summary["header"]["competitions"][0]["status"]["type"].update(status)

    return (Processor, "espn_cfb_pbp")


class _Opener:
    """Stands in for the API's logo opener: records each URL it would have fetched."""

    def __init__(self):
        self.opened = []

    def open(self, url, timeout=None):
        self.opened.append(url)
        return io.BytesIO(LOGO)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as app_mod

    importlib.reload(app_mod)
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", PROCESSORS["cfb"])
    # the real allowlist runs; only the network behind it is a stub
    monkeypatch.setattr(app_mod, "_LOGO_OPENER", _Opener())
    return app_mod, app_mod.app.test_client()


def _page_plays(processed):
    """What the Worker forwards from the page's cached /process payload: the plays the card reads, and the Paper Index."""
    keep = ("scrimmage_play", "winProbability", "period", "pos_team", "homeScore", "awayScore", "scoringPlay")
    game = processed("cfb")
    return {
        "plays": [{k: p[k] for k in keep if k in p} for p in game["plays"]],
        "paperIndex": {"homeShare": game["paperIndex"]["homeShare"]},
    }


@pytest.fixture
def no_pipeline(monkeypatch, processed):
    """A card render costs drawing only: the play-by-play pipeline (the ~7.5 s of model work) must never run."""
    processed("cfb")  # the real payload is built first, with the pipeline intact

    def boom(self, *a, **k):
        raise AssertionError("the card route ran the play-by-play pipeline")

    monkeypatch.setattr(CFBPlayProcess, "run_processing_pipeline", boom)


@pytest.mark.parametrize("variant", ["full", "spoilerfree"])
@pytest.mark.parametrize("state", ["pre", "live", "final"])
def test_route_every_state_and_variant(client, monkeypatch, no_pipeline, processed, state, variant):
    app_mod, c = client
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", _as(state))
    calls = []
    real = share_card.render

    def spy(game, league, st, va, *a, **k):
        calls.append((st, va, game.get("plays"), game.get("paperIndex")))
        return real(game, league, st, va, *a, **k)

    monkeypatch.setattr(app_mod.share_card, "render", spy)
    page = _page_plays(processed)
    url = f"/cfb/{GAMES['cfb']}/card.png?state={state}&variant={variant}"
    # a pregame card has no plays: the Worker's GET, cacheable at the edge; a played game's POST carries them
    r = c.get(url, headers=_auth()) if state == "pre" else c.post(url, json=page, headers=_auth())
    assert r.status_code == 200, r.get_data(as_text=True)[:300]
    assert r.mimetype == "image/png"
    assert _size(r.get_data()) == (1200, 630)
    # the card drawn is the one asked for, from the plays the page already processed
    assert calls == [
        (state, variant, *((page["plays"], page["paperIndex"]) if state != "pre" else (None, None)))
    ]


def test_route_without_the_page_plays_draws_a_card_without_a_chart(client, monkeypatch, no_pipeline):
    # the page's payload was unavailable: the card still draws (as it did for a game with no plays), and no pipeline runs
    app_mod, c = client
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", _as("live"))
    seen = {}
    real = share_card.render
    monkeypatch.setattr(app_mod.share_card, "render", lambda game, *a, **k: seen.update(game) or real(game, *a, **k))
    assert c.get(f"/cfb/{GAMES['cfb']}/card.png?state=live&variant=full", headers=_auth()).status_code == 200
    assert "plays" not in seen and "paperIndex" not in seen


@pytest.mark.parametrize("body", [{"plays": "x"}, {"plays": [1]}, {"plays": [], "paperIndex": 3}, [1]])
def test_route_rejects_a_malformed_body(client, body):
    _, c = client
    r = c.post(f"/cfb/{GAMES['cfb']}/card.png?state=live&variant=full", json=body, headers=_auth())
    assert r.status_code == 400


@pytest.mark.parametrize("asked", ["pre", "live"])
def test_route_refuses_a_state_espn_disagrees_with(client, asked):
    # the fixture is final: a card drawn as anything else could be cached as that state
    _, c = client
    r = c.get(f"/cfb/{GAMES['cfb']}/card.png?state={asked}&variant=full", headers=_auth())
    assert r.status_code == 409


def test_route_passes_the_projection(client, monkeypatch):
    app_mod, c = client
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", _as("pre"))
    seen = {}
    real = share_card.render
    monkeypatch.setattr(
        app_mod.share_card,
        "render",
        lambda game, *a, **k: seen.update(game) or real(game, *a, **k),
    )
    r = c.get(
        f"/cfb/{GAMES['cfb']}/card.png?state=pre&variant=full&proj_margin=-3.5&proj_wp=0.38",
        headers=_auth(),
    )
    assert r.status_code == 200
    assert seen["projection"] == {"margin": -3.5, "homeWinProb": 0.38}
    assert "plays" not in seen  # pregame never runs the pipeline


@pytest.mark.parametrize(
    "query",
    [
        "state=halftime&variant=full",
        "state=final&variant=blur",
        "variant=full",
        "state=pre&proj_margin=three",
    ],
)
def test_route_rejects_bad_parameters(client, query):
    _, c = client
    assert (
        c.get(f"/cfb/{GAMES['cfb']}/card.png?{query}", headers=_auth()).status_code
        == 400
    )


def test_route_unknown_game_is_404(client, monkeypatch):
    app_mod, c = client
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", (_Unknown, "espn_cfb_pbp"))
    assert (
        c.get("/cfb/1/card.png?state=final&variant=full", headers=_auth()).status_code
        == 404
    )


def test_route_needs_the_token(client):
    _, c = client
    assert (
        c.get(f"/cfb/{GAMES['cfb']}/card.png?state=pre&variant=full").status_code == 401
    )



# --- team art: the Worker picks it, the API fetches only from allowed hosts ---------

UGA = "https://gameonpaper.com/assets/img/ennui-uga.png"
GT = "https://gameonpaper.com/assets/img/gt-old-gold.png"


@pytest.mark.parametrize(
    "url",
    [UGA, "https://a.espncdn.com/i/teamlogos/ncaa/500/197.png", "https://a.espncdn.com/i/teamlogos/nfl/500/30.png"],
)
def test_logo_fetch_allows_the_site_and_espn(client, url):
    app_mod, _ = client
    assert app_mod._logo_fetch(url) == LOGO
    assert app_mod._LOGO_OPENER.opened == [url]


@pytest.mark.parametrize(
    "url",
    [
        "http://a.espncdn.com/i/teamlogos/ncaa/500/197.png",  # not https
        "https://169.254.169.254/latest/meta-data/",  # cloud metadata
        "https://localhost:5000/healthcheck",
        "https://127.0.0.1/x.png",
        "https://gameonpaper.com.evil.example/x.png",  # look-alike host
        "https://evil.example/a.espncdn.com/x.png",
        "https://a.espncdn.com@evil.example/x.png",  # credentials trick: the host is evil.example
        "https://user:pw@gameonpaper.com/x.png",
        "https://gameonpaper.com:8443/x.png",  # another port on an allowed host
        "file:///etc/passwd",
        "not a url",
        None,
    ],
)
def test_logo_fetch_refuses_everything_else(client, url):
    app_mod, _ = client
    assert app_mod._logo_fetch(url) is None
    assert app_mod._LOGO_OPENER.opened == []


def test_logo_fetch_follows_no_redirect():
    # an allowed host that redirects elsewhere must not lead the fetch off the list
    import app as app_mod

    handlers = getattr(app_mod._LOGO_OPENER, "handlers", None)
    assert isinstance(handlers, list)
    assert any(isinstance(h, app_mod._NoRedirect) for h in handlers)
    assert app_mod._NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://evil.example/") is None


def test_route_draws_the_art_the_worker_chose(client, monkeypatch):
    app_mod, c = client
    seen = {}
    real = share_card.render
    monkeypatch.setattr(app_mod.share_card, "render", lambda game, *a, **k: seen.update(game) or real(game, *a, **k))
    r = c.get(
        f"/cfb/{GAMES['cfb']}/card.png",
        query_string={"state": "final", "variant": "full", "home_logo": UGA, "away_logo": GT},
        headers=_auth(),
    )
    assert r.status_code == 200
    assert seen["logos"] == {"home": UGA, "away": GT}
    assert sorted(app_mod._LOGO_OPENER.opened) == sorted([UGA, GT])


def test_route_without_art_draws_espn_logos(client):
    app_mod, c = client
    assert c.get(f"/cfb/{GAMES['cfb']}/card.png?state=final&variant=full", headers=_auth()).status_code == 200
    assert sorted(app_mod._LOGO_OPENER.opened) == [
        "https://a.espncdn.com/i/teamlogos/ncaa/500/197.png",
        "https://a.espncdn.com/i/teamlogos/ncaa/500/2117.png",
    ]


def test_a_refused_logo_prints_the_abbreviation(client, monkeypatch):
    app_mod, c = client
    drawn = []
    real = share_card.render
    monkeypatch.setattr(app_mod.share_card, "render", lambda game, league, st, va, fetch, now: real(game, league, st, va, fetch, now, drawn))
    r = c.get(
        f"/cfb/{GAMES['cfb']}/card.png",
        query_string={
            "state": "final",
            "variant": "full",
            "home_logo": "http://169.254.169.254/x.png",
            "away_logo": "https://evil.example/x.png",
        },
        headers=_auth(),
    )
    assert r.status_code == 200
    assert app_mod._LOGO_OPENER.opened == []
    assert {"OKST", "CMU"} <= set(drawn)


def test_small_art_is_scaled_to_the_logo_box():
    # UGA's own art is 96x96: drawn at native size it would be half the pregame logo box
    buf = io.BytesIO()
    Image.new("RGBA", (96, 96), (200, 0, 0, 255)).save(buf, format="PNG")
    card = share_card._Card(None)
    card.logo({"id": "61", "abbr": "uga", "color": share_card.INK, "logo": "x"}, "cfb", lambda url: buf.getvalue(), 330, 315, 200)
    (image,) = card.fig.images
    pixels = image.get_array()
    assert pixels is not None and pixels.shape[:2] == (200, 200)


# --- the WP line's endpoint ----------------------------------------------------------


def _wp_line(game, completed, elapsed=1.0):
    """The y values the card plots for `game`'s WP line."""
    comp = game["header"]["competitions"][0]
    home, away = share_card._side(comp, "home"), share_card._side(comp, "away")
    card = share_card._Card(None)
    card.wp(game["plays"], home, away, completed, elapsed, 190, 530)
    (ax,) = card.fig.axes
    return list(np.asarray(ax.lines[-1].get_ydata())), home


def test_live_line_ends_after_the_newest_play(processed):
    game = _live(processed("cfb"), 110)
    ys, home = _wp_line(game, completed=False, elapsed=0.6)
    scrimmage = [p for p in game["plays"] if p.get("scrimmage_play")]
    last = scrimmage[-1]
    after = last["winProbability"]["after"]
    assert len(ys) == len(scrimmage) + 1
    assert ys[-1] == pytest.approx(after if str(last["pos_team"]) == home["id"] else 1 - after)


def test_final_line_ends_at_the_result(processed):
    ys, _ = _wp_line(processed("cfb"), completed=True)
    assert ys[-1] == 0.0  # OKST, the home side, lost


def test_wp_line_is_drawn_in_the_team_colors(processed):
    # the page's chart strokes the line in the home color above 50% and the away
    # color below it (resources/chart.ts GradientFillLineController), never in ink
    game = processed("cfb")
    comp = game["header"]["competitions"][0]
    home, away = share_card._side(comp, "home"), share_card._side(comp, "away")
    png, _ = _render(game, "final", "full")
    # the chart band right of the team labels: the line, its fills and the rules
    band = Image.open(io.BytesIO(png)).convert("RGB").crop((200, 200, 1150, 520))
    seen = set(band.get_flattened_data())
    for team in (home, away):
        rgb = tuple(int(team["color"][i : i + 2], 16) for i in (1, 3, 5))
        assert rgb in seen, team["abbr"]
    assert (0, 0, 0) not in seen  # the old ink line
    ys, _ = _wp_line(game, completed=True)
    assert min(ys) < 0.5 < max(ys)  # the game crosses 50%, so both halves are drawn


def test_tied_final_line_ends_at_even(processed):
    # a tied final (NFL): ESPN marks neither side the winner
    game = copy.deepcopy(processed("nfl"))
    for c in game["header"]["competitions"][0]["competitors"]:
        c["score"], c["winner"] = "20", False
    ys, _ = _wp_line(game, completed=True)
    assert ys[-1] == 0.5


class _Counting:
    """Counts the card route's ESPN fetches (the offline processor stands in for ESPN) and the retries it asks for."""

    def __init__(self, processor):
        self.fetches, self.kwargs, base = 0, [], processor[0]
        counter = self

        class Processor(base):
            def espn_cfb_pbp(self, summary=None, **kwargs):
                counter.fetches += 1
                counter.kwargs.append(kwargs)
                return super().espn_cfb_pbp(summary=summary, **kwargs)

        self.processor = (Processor, "espn_cfb_pbp")


def test_renders_of_a_final_game_fetch_espn_once(client, monkeypatch):
    # an image crawler renders one game's card many times: the first render fetches ESPN, the rest reuse it
    app_mod, c = client
    espn = _Counting(_as("final"))
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", espn.processor)
    url = f"/cfb/{GAMES['cfb']}/card.png?state=final&variant="
    pngs = [c.get(url + ("full" if i % 2 else "spoilerfree"), headers=_auth()) for i in range(10)]
    assert [r.status_code for r in pngs] == [200] * 10
    assert espn.fetches == 1
    assert espn.kwargs == [{"retry_statuses": app_mod._CARD_RETRY_STATUSES}]  # a 403 is not retried with backoff
    assert 403 not in app_mod._CARD_RETRY_STATUSES and 503 in app_mod._CARD_RETRY_STATUSES
    # renders do not change the cached header: the last card equals one drawn from a fresh fetch
    app_mod._card_summaries.clear()
    fresh = c.get(url + "full", headers=_auth())
    assert espn.fetches == 2 and fresh.get_data() == pngs[9].get_data()


def test_a_final_game_is_fetched_again_after_the_ttl(client, monkeypatch):
    app_mod, c = client
    espn = _Counting(_as("final"))
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", espn.processor)
    url = f"/cfb/{GAMES['cfb']}/card.png?state=final&variant=full"
    now = [1000.0]
    monkeypatch.setattr(app_mod, "_card_clock", lambda: now[0])
    assert c.get(url, headers=_auth()).status_code == 200
    now[0] += app_mod._CARD_FINAL_TTL_S - 1
    assert c.get(url, headers=_auth()).status_code == 200
    assert espn.fetches == 1
    now[0] += 2
    assert c.get(url, headers=_auth()).status_code == 200
    assert espn.fetches == 2


@pytest.mark.parametrize("state", ["pre", "live"])
def test_a_game_not_yet_final_is_fetched_on_every_render(client, monkeypatch, state):
    app_mod, c = client
    espn = _Counting(_as(state))
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", espn.processor)
    for _ in range(3):
        assert c.get(f"/cfb/{GAMES['cfb']}/card.png?state={state}&variant=full", headers=_auth()).status_code == 200
    assert espn.fetches == 3


def test_a_failed_fetch_is_not_repeated_for_a_minute(client, monkeypatch):
    # ESPN refusing us (a 403) must not become one more refused fetch per crawler render
    app_mod, c = client
    espn = _Counting((_Unknown, "espn_cfb_pbp"))
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", espn.processor)
    now = [1000.0]
    monkeypatch.setattr(app_mod, "_card_clock", lambda: now[0])
    for _ in range(5):
        assert c.get("/cfb/1/card.png?state=final&variant=full", headers=_auth()).status_code == 404
    assert espn.fetches == 1
    now[0] += app_mod._CARD_MISS_TTL_S - 1
    assert c.get("/cfb/1/card.png?state=final&variant=full", headers=_auth()).status_code == 404
    assert espn.fetches == 1
    now[0] += 2
    assert c.get("/cfb/1/card.png?state=final&variant=full", headers=_auth()).status_code == 404
    assert espn.fetches == 2


def test_the_cache_is_bounded(client, monkeypatch):
    app_mod, c = client
    monkeypatch.setattr(app_mod, "_CARD_CACHE_MAX", 3)
    espn = _Counting((_Unknown, "espn_cfb_pbp"))
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", espn.processor)
    for game_id in range(1, 6):
        c.get(f"/cfb/{game_id}/card.png?state=final&variant=full", headers=_auth())
    assert len(app_mod._card_summaries) == 3
    assert set(app_mod._card_summaries) == {("cfb", 3), ("cfb", 4), ("cfb", 5)}


@pytest.mark.parametrize("state", ["pre", "live"])
def test_a_card_not_asked_as_final_keeps_the_usual_retries_and_no_miss(client, monkeypatch, state):
    # a blip on a live game's fetch must not turn into a minute of failed cards
    app_mod, c = client
    espn = _Counting((_Unknown, "espn_cfb_pbp"))
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", espn.processor)
    for _ in range(3):
        assert c.get(f"/cfb/1/card.png?state={state}&variant=full", headers=_auth()).status_code == 404
    assert espn.fetches == 3
    assert espn.kwargs == [{}] * 3
    assert app_mod._card_summaries == {}


def test_espn_taking_back_a_final_is_still_refused(client, monkeypatch):
    # a live card's fresh fetch drops the cached final, so the next final card is checked against ESPN again
    app_mod, c = client
    final, live = _Counting(_as("final")), _Counting(_as("live"))
    final_url = f"/cfb/{GAMES['cfb']}/card.png?state=final&variant=full"
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", final.processor)
    assert c.get(final_url, headers=_auth()).status_code == 200  # cached as final
    monkeypatch.setitem(app_mod._PROCESSORS, "cfb", live.processor)  # ESPN now says the game is live
    assert c.get(final_url, headers=_auth()).status_code == 200  # within the TTL, a final card reads the cache
    assert live.fetches == 0
    page = c.post(f"/cfb/{GAMES['cfb']}/card.png?state=live&variant=full", json={}, headers=_auth())
    assert page.status_code == 200 and live.fetches == 1  # a live card never reads the cache
    assert c.get(final_url, headers=_auth()).status_code == 409  # the final entry went with that fetch
    assert live.fetches == 2
