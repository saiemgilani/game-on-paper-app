import base64

import pytest
from flask import Flask

import espn_proxy


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    app = Flask(__name__)
    app.register_blueprint(espn_proxy.bp)
    return app.test_client()


def auth(tok="secret"):
    return {"Authorization": "Bearer " + base64.b64encode(tok.encode()).decode()}


def test_allowlist():
    assert espn_proxy.espn_url_allowed(
        "https://cdn.espn.com/core/college-football/scoreboard?xhr=1"
    )
    assert espn_proxy.espn_url_allowed("https://site.web.api.espn.com/apis/site/v2/x")
    assert espn_proxy.espn_url_allowed(
        "https://sports.core.api.espn.com/v2/sports/football/leagues/college-football/teams/333/"
    )
    assert not espn_proxy.espn_url_allowed("http://cdn.espn.com/x")  # not https
    assert not espn_proxy.espn_url_allowed(
        "https://evil.com/cdn.espn.com"
    )  # host, not path
    assert not espn_proxy.espn_url_allowed("https://cdn.espn.com.evil.com/x")
    assert not espn_proxy.espn_url_allowed("http://sports.core.api.espn.com/x")
    assert not espn_proxy.espn_url_allowed(
        "https://sports.core.api.espn.com.evil.com/x"
    )
    assert not espn_proxy.espn_url_allowed("")


def test_requires_token(client):
    assert client.get("/espn/proxy?url=https://cdn.espn.com/x").status_code == 401
    assert (
        client.get(
            "/espn/proxy?url=https://cdn.espn.com/x", headers=auth("wrong")
        ).status_code
        == 401
    )


def test_rejects_non_espn(client):
    assert (
        client.get("/espn/proxy?url=https://example.com/", headers=auth()).status_code
        == 400
    )


def test_relays_body_status_and_content_type(client, monkeypatch):
    class R:
        status_code = 403
        content = b"<HTML>Access Denied"
        headers = {"Content-Type": "text/html"}

    seen = {}

    def fake_get(url, headers, timeout, allow_redirects):
        assert allow_redirects is False  # redirects are followed by hand (_get)
        seen["url"], seen["ua"] = url, headers["User-Agent"]
        return R()

    monkeypatch.setattr(espn_proxy.requests, "get", fake_get)
    r = client.get(
        "/espn/proxy?url=https%3A%2F%2Fcdn.espn.com%2Fcore%2Fscoreboard%3Fxhr%3D1",
        headers=auth(),
    )
    assert r.status_code == 403 and r.data == b"<HTML>Access Denied"
    assert (
        r.headers["X-Espn-Proxy"] == "1"
        and seen["url"] == "https://cdn.espn.com/core/scoreboard?xhr=1"
    )
    assert seen["ua"].startswith("Mozilla/5.0 (Macintosh")


@pytest.mark.parametrize("league,team_id", [("college-football", "333"), ("nfl", "2")])
def test_relays_team_information(client, monkeypatch, league, team_id):
    url = (
        f"https://sports.core.api.espn.com/v2/sports/football/leagues/{league}"
        f"/teams/{team_id}/?lang=en&region=us"
    )
    body = f'{{"id":"{team_id}","displayName":"Test Team"}}'.encode()

    class R:
        status_code = 200
        content = body

        def __init__(self):
            self.headers = {"Content-Type": "application/json"}

    def fake_get(request_url, headers, timeout, allow_redirects):
        assert request_url == url
        assert headers["User-Agent"] == espn_proxy.ESPN_UA
        assert 0 < timeout <= espn_proxy.RELAY_BUDGET_S
        return R()

    monkeypatch.setattr(espn_proxy.requests, "get", fake_get)
    response = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert response.status_code == 200
    assert response.data == body
    assert response.json["id"] == team_id
    assert response.headers["X-Espn-Proxy"] == "1"


# --- site.api <-> site.web.api twin swap on a 403 ---------------------------------------------

SITE_API = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=401910078"
SITE_WEB = "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=401910078"


class Resp:
    def __init__(self, status, content, ctype="application/json", location=None):
        self.status_code, self.content, self.headers = (
            status,
            content,
            {"Content-Type": ctype},
        )
        if location is not None:
            self.headers["Location"] = location


@pytest.fixture
def espn(monkeypatch):
    """Route requests.get by URL to canned answers; record every URL fetched."""
    from sportsdataverse import dl_utils

    monkeypatch.delenv("SDV_PY_ESPN_TWIN", raising=False)
    monkeypatch.setattr(
        dl_utils, "_espn_403_until", {}
    )  # no 403 memory from other tests
    answers, seen = {}, []

    def fake_get(url, headers, timeout, allow_redirects):
        assert allow_redirects is False
        seen.append(url)
        a = answers[url]
        if isinstance(a, Exception):
            raise a
        return a

    monkeypatch.setattr(espn_proxy.requests, "get", fake_get)
    return answers, seen


@pytest.mark.parametrize("asked,twin", [(SITE_API, SITE_WEB), (SITE_WEB, SITE_API)])
def test_a_403_is_tried_once_on_the_twin_and_its_200_relayed(client, espn, asked, twin):
    answers, seen = espn
    answers[asked] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[twin] = Resp(200, b'{"header":{}}')
    r = client.get("/espn/proxy", query_string={"url": asked}, headers=auth())
    assert r.status_code == 200 and r.data == b'{"header":{}}'
    assert r.headers["X-Espn-Proxy"] == "1"
    assert seen == [asked, twin]


@pytest.mark.parametrize(
    "twin_answer",
    [Resp(403, b"twin denied", "text/html"), Resp(404, b"{}"), Resp(503, b"{}")],
)
def test_a_twin_that_does_not_answer_2xx_leaves_the_original_403(
    client, espn, twin_answer
):
    answers, seen = espn
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = twin_answer
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and r.data == b"<HTML>Access Denied"
    assert r.headers["Content-Type"].startswith("text/html")
    assert seen == [SITE_API, SITE_WEB]


def test_a_twin_that_fails_to_connect_leaves_the_original_403(client, espn):
    answers, seen = espn
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = espn_proxy.requests.ConnectionError("reset")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and r.data == b"<HTML>Access Denied"
    assert seen == [SITE_API, SITE_WEB]


def test_a_fetch_that_fails_to_connect_is_a_503_with_retry_after(client, espn):
    # 503, not 502: nginx would swap a 502's body for its own "backend unavailable" 503
    answers, seen = espn
    answers[SITE_API] = espn_proxy.requests.ConnectionError("reset")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 503 and r.headers["Retry-After"] == "5"
    assert r.get_json() == {"status": "bad", "message": "upstream fetch failed"}
    assert seen == [SITE_API]


def test_an_invalid_url_from_a_redirect_is_a_retryable_503_not_a_400(client, espn):
    # the caller's URL is valid; an InvalidURL raised while following ESPN's redirect is upstream's fault
    answers, seen = espn
    answers[SITE_API] = espn_proxy.requests.exceptions.InvalidURL("redirect to :99999")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 503 and r.headers["Retry-After"] == "5"
    assert r.get_json() == {"status": "bad", "message": "upstream fetch failed"}


@pytest.mark.parametrize("port", ["abc", "99999"])
def test_an_unparseable_port_is_a_400_not_a_retryable_503(client, port):
    # refused by the allow-list itself (only the https port is allowed), before any connection
    url = f"https://site.api.espn.com:{port}/apis/site/v2/x"
    r = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert r.status_code == 400 and "Retry-After" not in r.headers
    assert r.get_json() == {"status": "bad", "message": "url not allowed"}


@pytest.mark.parametrize("status", [200, 404, 429, 500, 503])
def test_a_non_403_is_relayed_without_a_swap(client, espn, status):
    answers, seen = espn
    answers[SITE_API] = Resp(status, b"{}")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == status and seen == [SITE_API]


def test_a_403_from_a_host_with_no_twin_is_relayed_as_is(client, espn):
    answers, seen = espn
    url = "https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/teams/2/"
    answers[url] = Resp(403, b"denied", "text/html")
    r = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert r.status_code == 403 and seen == [url]


def test_the_swap_is_off_with_the_sdv_py_switch(client, espn, monkeypatch):
    answers, seen = espn
    monkeypatch.setenv("SDV_PY_ESPN_TWIN", "0")
    answers[SITE_API] = Resp(403, b"denied", "text/html")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and seen == [SITE_API]


@pytest.mark.parametrize(
    "url",
    [
        "https://site.api.espn.com.evil.com/apis/site/v2/x",
        "http://site.api.espn.com/apis/site/v2/x",
    ],
)
def test_the_allow_list_still_refuses_before_any_fetch(client, espn, url):
    answers, seen = espn
    r = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert r.status_code == 400 and seen == []


def test_a_twin_outside_the_allow_list_is_never_fetched(client, espn, monkeypatch):
    answers, seen = espn
    monkeypatch.setattr(
        espn_proxy, "_espn_twin_order", lambda u: (u, "https://evil.example/x")
    )
    answers[SITE_API] = Resp(403, b"denied", "text/html")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and seen == [SITE_API]


def test_the_callers_url_is_fetched_first_even_after_a_remembered_403(client, espn):
    import time

    from sportsdataverse import dl_utils

    answers, seen = espn
    dl_utils._espn_403_until["site.api.espn.com"] = (
        time.monotonic() + 600
    )  # download() saw a 403
    answers[SITE_API] = Resp(200, b'{"header":{}}')
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 200 and seen == [SITE_API]


def test_a_403_after_a_remembered_403_still_swaps_to_the_twin(client, espn):
    # production's usual state: download() in the same worker already swapped away from site.api
    import time

    from sportsdataverse import dl_utils

    answers, seen = espn
    dl_utils._espn_403_until["site.api.espn.com"] = time.monotonic() + 600
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = Resp(200, b'{"header":{}}')
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 200 and seen == [SITE_API, SITE_WEB]


def test_without_the_sdv_py_helper_a_403_is_relayed_as_is(client, espn, monkeypatch):
    answers, seen = espn
    monkeypatch.setattr(
        espn_proxy, "_espn_twin_order", None
    )  # the ImportError fallback
    answers[SITE_API] = Resp(403, b"denied", "text/html")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and seen == [SITE_API]


@pytest.mark.parametrize("port", ["abc", "99999"])
def test_an_unparseable_port_is_refused_before_any_fetch(client, espn, port):
    # checked before fetching, so it never reaches ESPN or the twin swap
    answers, seen = espn
    url = f"https://site.api.espn.com:{port}/apis/site/v2/x"
    answers[url] = Resp(403, b"denied", "text/html")
    r = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert r.status_code == 400 and seen == []


def test_token_compared_in_constant_time(client, monkeypatch):
    # lane G12: the relay compares its bearer token as require_auth_token does
    import hmac
    seen = []
    real = hmac.compare_digest
    monkeypatch.setattr(espn_proxy.hmac, "compare_digest", lambda a, b: seen.append((a, b)) or real(a, b))
    assert client.get("/espn/proxy?url=https://example.com/x", headers=auth("wrong")).status_code == 401
    assert seen == [("wrong", "secret")]


# --- redirects: each hop re-checked against the allow-list (NM-0120) --------------------------

CDN = "https://cdn.espn.com/core/college-football/playbyplay?gameId=1&xhr=1"


@pytest.mark.parametrize(
    "location",
    [
        "https://evil.example/steal",
        "https://cdn.espn.com.evil.example/x",
        "https://169.254.169.254/latest/meta-data/",
        "https://[::1]/x",
        "https://[::1/x",  # malformed IPv6: refused, not a 500
        "ftp://cdn.espn.com/x",
        "http://cdn.espn.com:8080/x",  # an upgrade keeps no other port
        "https://cdn.espn.com:22/x",
        "https://cdn.espn.com:99999/x",
    ],
)
def test_a_redirect_off_the_allow_list_is_never_followed(client, espn, location):
    answers, seen = espn
    answers[CDN] = Resp(302, b"", location=location)
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 503 and r.headers["Retry-After"] == "5"
    assert r.get_json() == {"status": "bad", "message": "upstream fetch failed"}
    assert seen == [CDN]


def test_espns_cleartext_not_found_redirect_is_fetched_over_https(client, espn):
    # what cdn.espn.com really answers for an unknown game id (checked 2026-12-07)
    answers, seen = espn
    answers[CDN] = Resp(302, b"", location="http://cdn.espn.com/college-football/scoreboard")
    answers["https://cdn.espn.com/college-football/scoreboard"] = Resp(200, b"<html>", "text/html")
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 200 and r.data == b"<html>"
    assert seen == [CDN, "https://cdn.espn.com/college-football/scoreboard"]


def test_a_relative_redirect_on_an_allowed_host_is_followed(client, espn):
    answers, seen = espn
    answers[CDN] = Resp(301, b"", location="/core/moved")
    answers["https://cdn.espn.com/core/moved"] = Resp(200, b"{}")
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 200 and seen == [CDN, "https://cdn.espn.com/core/moved"]


@pytest.mark.parametrize("status", [300, 304, 305])
def test_a_3xx_requests_would_not_follow_is_relayed_as_is(client, espn, status):
    answers, seen = espn
    answers[CDN] = Resp(status, b"", location="https://cdn.espn.com/core/moved")
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == status and seen == [CDN]


def test_a_redirect_loop_stops_at_the_cap(client, espn):
    answers, seen = espn
    answers[CDN] = Resp(302, b"", location=CDN)
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 503
    assert len(seen) == espn_proxy.MAX_REDIRECTS + 1


def test_a_twin_redirect_off_the_allow_list_leaves_the_original_403(client, espn):
    answers, seen = espn
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = Resp(302, b"", location="https://evil.example/x")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and seen == [SITE_API, SITE_WEB]


@pytest.mark.parametrize(
    "url", ["https://[::1/x", "https://[cdn.espn.com]/x", "https://[::1]/x", "https://[fe80::1%25eth0]/x"]
)
def test_a_malformed_or_ipv6_url_is_a_400_not_a_500(client, espn, url):
    _, seen = espn
    assert not espn_proxy.espn_url_allowed(url)
    r = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert r.status_code == 400 and seen == []


def test_an_uppercase_cleartext_redirect_is_upgraded_too(client, espn):
    answers, seen = espn
    answers[CDN] = Resp(302, b"", location="HTTP://cdn.espn.com/nfl/scoreboard")
    answers["https://cdn.espn.com/nfl/scoreboard"] = Resp(200, b"<html>", "text/html")
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 200 and seen[-1] == "https://cdn.espn.com/nfl/scoreboard"


def test_only_the_https_port_is_allowed():
    assert espn_proxy.espn_url_allowed("https://cdn.espn.com:443/x")
    assert not espn_proxy.espn_url_allowed("https://cdn.espn.com:8443/x")



# --- security round 1: validate the URL requests sends, not urlparse's reading of it -----------


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.com\\@site.api.espn.com/",  # urlparse: ESPN; urllib3: evil.com
        "https://evil.com:443\\@site.api.espn.com/",
        "https://user@cdn.espn.com/x",  # credentials are never sent on
        "\x00https://site.api.espn.com/",
    ],
)
def test_a_parser_differential_is_refused_before_any_fetch(client, espn, url):
    _, seen = espn
    r = client.get("/espn/proxy", query_string={"url": url}, headers=auth())
    assert r.status_code == 400 and seen == []


def test_a_backslash_redirect_is_never_followed(client, espn):
    answers, seen = espn
    answers[CDN] = Resp(302, b"", location="https://evil.com\\@site.api.espn.com/")
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 503 and seen == [CDN]


@pytest.mark.parametrize(
    "location", ["https://[::1/x", "https://site.api.espn.com:abc/", "https://site.api.espn.com:99999/"]
)
def test_a_malformed_location_from_real_requests_is_a_503_not_a_500(client, monkeypatch, location):
    # requests parses Location while building r._next, even with allow_redirects=False
    sent = []

    def send(self, req, **kw):
        sent.append(req.url)
        resp = espn_proxy.requests.Response()
        resp.status_code, resp.url, resp.request, resp._content = 302, req.url, req, b""
        resp.headers["Location"] = location
        return resp

    from requests.adapters import HTTPAdapter

    monkeypatch.setattr(HTTPAdapter, "send", send)
    r = client.get("/espn/proxy", query_string={"url": CDN}, headers=auth())
    assert r.status_code == 503 and r.headers["Retry-After"] == "5"
    assert sent == [CDN]


# --- one budget for the whole relay, under the Worker's 10 s window ----------------------------


@pytest.fixture
def clock(monkeypatch):
    """A fake time.monotonic that each fetch advances by `step[0]` seconds; records each hop's timeout."""
    now, step, timeouts = [100.0], [0.0], []
    monkeypatch.setattr(espn_proxy.time, "monotonic", lambda: now[0])
    return now, step, timeouts


def _timed(espn, clock, monkeypatch):
    answers, seen = espn
    now, step, timeouts = clock
    inner = espn_proxy.requests.get

    def fake_get(url, headers, timeout, allow_redirects):
        timeouts.append(timeout)
        now[0] += step[0]
        return inner(url, headers=headers, timeout=timeout, allow_redirects=allow_redirects)

    monkeypatch.setattr(espn_proxy.requests, "get", fake_get)
    return answers, seen


def test_redirect_hops_share_one_budget_and_a_spent_budget_is_a_503(client, espn, clock, monkeypatch):
    answers, seen = _timed(espn, clock, monkeypatch)
    now, step, timeouts = clock
    step[0] = 4.0
    hops = [f"https://cdn.espn.com/core/x{i}" for i in range(4)]
    for here, nxt in zip(hops, hops[1:]):
        answers[here] = Resp(302, b"", location=nxt)
    r = client.get("/espn/proxy", query_string={"url": hops[0]}, headers=auth())
    assert timeouts == [9.0, 5.0, 1.0]  # each hop gets what is left of the 9 s
    assert r.status_code == 503 and r.headers["Retry-After"] == "5"
    assert seen == hops[:3]  # the fourth hop is never fetched


def test_the_twin_gets_only_what_is_left(client, espn, clock, monkeypatch):
    answers, seen = _timed(espn, clock, monkeypatch)
    now, step, timeouts = clock
    step[0] = 7.0
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = Resp(200, b'{"header":{}}')
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert timeouts == [9.0, 2.0]
    assert r.status_code == 200 and seen == [SITE_API, SITE_WEB]


def test_no_twin_once_the_budget_is_spent(client, espn, clock, monkeypatch):
    answers, seen = _timed(espn, clock, monkeypatch)
    now, step, timeouts = clock
    step[0] = 9.5
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = Resp(200, b'{"header":{}}')
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and r.data == b"<HTML>Access Denied"  # the original answer, relayed in time
    assert seen == [SITE_API]


def test_the_relays_own_errors_never_carry_the_espn_marker(client, espn):
    """astro relayESPN treats an answer without X-Espn-Proxy as the relay's own refusal and keeps ESPN's 403."""
    answers, _ = espn
    answers[SITE_API] = espn_proxy.requests.ConnectionError("reset")
    own = [
        client.get("/espn/proxy", query_string={"url": SITE_API}),  # 401
        client.get("/espn/proxy", query_string={"url": "https://evil.example/x"}, headers=auth()),  # 400
        client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth()),  # 503
    ]
    assert [r.status_code for r in own] == [401, 400, 503]
    assert all("X-Espn-Proxy" not in r.headers for r in own)


def test_a_read_timeout_is_a_503_and_a_timed_out_twin_keeps_the_403(client, espn):
    answers, seen = espn
    answers[SITE_API] = espn_proxy.requests.ReadTimeout("stalled")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 503 and r.headers["Retry-After"] == "5"
    answers[SITE_API] = Resp(403, b"<HTML>Access Denied", "text/html")
    answers[SITE_WEB] = espn_proxy.requests.ReadTimeout("stalled")
    r = client.get("/espn/proxy", query_string={"url": SITE_API}, headers=auth())
    assert r.status_code == 403 and r.headers["X-Espn-Proxy"] == "1"
