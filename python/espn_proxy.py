"""ESPN fetch relay for the Astro worker.

ESPN's CDN (Akamai) intermittently denies Cloudflare Workers' shared egress IPs
with a 403 "Access Denied" -- in episodes of 7-10 minutes, one refresh after
another -- while the same URLs from this host succeed every time. The worker
tries ESPN directly and, on a 403, asks this endpoint to fetch on its behalf.

Only https URLs on ESPN hosts are relayed (no open proxy); auth is the same
base64 bearer token as the rest of the API.

ESPN also denies this host's IP on site.api.espn.com while site.web.api.espn.com
(the same Site API on another edge) answers. So a 403 from either is retried once
on the other, and the twin's answer is relayed only when it is a 2xx; otherwise the
first answer is relayed as it was. The pairing and the SDV_PY_ESPN_TWIN=0
off-switch come from sportsdataverse.dl_utils, as in its download().

Redirects are followed by hand, each target checked against the same allow-list,
so an ESPN redirect can never send this host to anything else (SSRF). ESPN
answers an unknown game id with a 302 to http://cdn.espn.com/<league>/scoreboard:
an ESPN host over http is fetched over https instead, never in cleartext.
"""

import base64
import hmac
import logging
import os
from urllib.parse import urljoin, urlparse, urlunparse

import requests
from flask import Blueprint, Response, jsonify, request

try:  # private to sportsdataverse-py, which the image tracks at main: a rename must not stop the app
    from sportsdataverse.dl_utils import _espn_twin_order
except ImportError:  # no twin then: a 403 is relayed as it was before the swap
    _espn_twin_order = None

bp = Blueprint("espn_proxy", __name__)
log = logging.getLogger("root")

ESPN_HOSTS = frozenset(
    {
        "cdn.espn.com",
        "site.api.espn.com",
        "site.web.api.espn.com",
        "sports.core.api.espn.com",
    }
)
ESPN_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/26.5.2 Safari/605.1.15"
)
TIMEOUT_S = 15
MAX_REDIRECTS = 5  # ESPN's own chains are one hop; requests' default is 30


def espn_url_allowed(url: str) -> bool:
    try:  # a malformed IPv6 netloc ("https://[::1/x") or port raises here: refused, not a 500
        p = urlparse(url)
        host, port = (p.hostname or "").lower(), p.port
    except ValueError:
        return False
    # https on its own port only: the allow-list names hosts, not every service on them
    return p.scheme == "https" and host in ESPN_HOSTS and port in (None, 443)


def _redirect_target(url: str, location: str) -> str:
    """Where a redirect from `url` points, as an allowed URL; raises InvalidURL (upstream's fault: 503) otherwise."""
    try:
        p = urlparse(urljoin(url, location))
        if p.scheme.lower() == "http" and p.port is None:  # ESPN's not-found 302 is cleartext: ask over https
            p = p._replace(scheme="https")
        nxt = urlunparse(p)
    except ValueError:  # a malformed IPv6 Location or port
        raise requests.exceptions.InvalidURL(f"unparseable redirect: {location[:200]}") from None
    if not espn_url_allowed(nxt):
        raise requests.exceptions.InvalidURL(f"redirect to a URL off the allow-list: {nxt[:200]}")
    return nxt


def _get(url: str):
    """GET an allowed URL, following up to MAX_REDIRECTS redirects, each re-checked against the allow-list."""
    for _ in range(MAX_REDIRECTS + 1):
        r = requests.get(url, headers={"User-Agent": ESPN_UA}, timeout=TIMEOUT_S, allow_redirects=False)
        location = r.headers.get("Location") if 300 <= r.status_code < 400 else None
        if not location:
            return r
        url = _redirect_target(url, location)
    raise requests.TooManyRedirects(f"more than {MAX_REDIRECTS} redirects")


def _authorized() -> bool:
    expected = os.getenv("PYTHON_HTTP_TOKEN")
    bearer = request.headers.get("Authorization", "")
    parts = bearer.split()
    if not expected or len(parts) != 2:
        return False
    try:
        # constant time, as app.require_auth_token and gop_routes._authed compare
        return hmac.compare_digest(base64.b64decode(parts[1]).decode("ascii"), expected)
    except Exception:
        return False


def _twin_of(url: str) -> str | None:
    """The other Site API host's URL, or None (no twin, an explicit port, or the switch off).

    Only the twin URL is taken from sdv-py, not its 30-minute "403'd host first" order: the
    relay always fetches the caller's own URL first.
    """
    if _espn_twin_order is None:
        return None
    try:
        pair = _espn_twin_order(url)
    except ValueError:  # an unparseable port: no twin, the fetch itself answers 400
        return None
    return next((u for u in pair if u and u != url), None)


@bp.get("/espn/proxy")
def espn_proxy():
    if not _authorized():
        return jsonify({"status": "bad", "message": "Access denied"}), 401
    url = request.args.get("url", "")
    if not espn_url_allowed(url):
        return jsonify({"status": "bad", "message": "url not allowed"}), 400
    try:  # the caller's own URL: an unparseable port is their error, not retryable
        requests.Request("GET", url).prepare()
    except requests.exceptions.InvalidURL:
        return jsonify({"status": "bad", "message": "invalid url"}), 400
    try:
        r = _get(url)
    except requests.RequestException as e:  # an InvalidURL here came from a redirect: upstream's fault
        log.error(f"espn proxy: {url} failed: {e}")
        # 503 + Retry-After, not 502: nginx would swap a 502's body for its own "backend unavailable" 503
        resp = jsonify({"status": "bad", "message": "upstream fetch failed"})
        resp.headers["Retry-After"] = "5"
        return resp, 503
    twin = _twin_of(url) if r.status_code == 403 else None
    if twin and espn_url_allowed(twin):
        log.warning(f"espn proxy: 403 from {url}; trying {twin}")
        try:
            alt = _get(twin)
        except requests.RequestException as e:
            log.warning(f"espn proxy: {twin} failed: {e}")
            alt = None
        if alt is not None and 200 <= alt.status_code < 300:
            r, url = alt, twin
    log.info(f"espn proxy: {r.status_code} {url}")
    return Response(
        r.content,
        status=r.status_code,
        content_type=r.headers.get("Content-Type", "application/json"),
        headers={"X-Espn-Proxy": "1"},
    )
