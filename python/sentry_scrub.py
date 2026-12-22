"""Sentry error monitoring for the Flask API, with PII and secret scrubbing.

Inert until the ``SENTRY_DSN`` env var is set (docker-compose.do.yml, from the GitHub Actions secret): with no DSN
``init_sentry`` imports nothing and returns False. Errors only, no traces. ``data_collection`` stops the SDK from
attaching IPs, cookies, headers, bodies, query strings and frame locals (sentry-sdk 3 replaced ``send_default_pii``
with it); ``scrub_event`` is the second layer, for what leaks in through messages, breadcrumbs and URLs. The rules
mirror the Worker's ``astro/src/utils/sentryScrub.ts`` (itself from sportsdataverse-web #148).
"""

from __future__ import annotations

import os
import re
from typing import Any

FILTERED = "[Filtered]"

# Keys whose value is dropped wholesale, wherever they appear (whole key, or its last dot-separated segment).
_SENSITIVE_KEY = re.compile(
    r"^(?:authorization|proxy-authorization|cookie|cookies|set-cookie|x-api-key|x-gop-key|x-gop-origin|x-gop-client-ip|x-gop-client-net|api[-_]?key|apikey|"
    r"[a-z_-]*token|[a-z_-]*secret|password|passwd|email|e-mail|ip_address|ip|client\.address|x-forwarded-for|"
    r"x-real-ip|forwarded|cf-connecting-ip|true-client-ip|cf-ip[a-z-]+|remote_addr|dsn)$",
    re.I,
)


def _sensitive_key(key: str) -> bool:
    return bool(
        _SENSITIVE_KEY.match(key)
        or ("." in key and _SENSITIVE_KEY.match(key.rsplit(".", 1)[1]))
    )


_MAX_STRING = 10_000
_DELIMS = frozenset("\"'<>,;&?#=/")
_SECRET_RULES: list[tuple[re.Pattern[str], str]] = [
    # credentials in a URL (a Postgres DSN: postgresql://user:pass@host)
    (
        re.compile(
            r"(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}://)[^\s/@:]{1,256}:[^\s/@]{1,256}@",
            re.I,
        ),
        rf"\1{FILTERED}@",
    ),
    # query parameters that carry secrets or identity
    (
        re.compile(
            r"((?:^|[?&#])[\w.-]{0,64}?(?:key|token|secret|password|passwd|code|state|email|signature|sig|session)"
            r"[\w.-]{0,64}=)[^&#\s\"'<>]*",
            re.I,
        ),
        rf"\1{FILTERED}",
    ),
    (
        re.compile(
            r"((?:^|[?&#])(?:t|q|query|search|login|user|username|name|address)=)[^&#\s\"'<>]*",
            re.I,
        ),
        rf"\1{FILTERED}",
    ),
    # credential assignments in free text (a logged "token=abc123", "api_key=...", "db_password=...", 'secret="a b"'):
    # the query-parameter rule above only fires after ^ ? & #. Credential names only, so status_code=, game_id= and
    # cache keys survive. The lookbehind starts a name only at the beginning of a run, so the name run needs no
    # bound and the scan stays linear. A quoted value is filtered whole, up to 256 characters.
    (
        re.compile(
            r"((?<![\w.-])[\w.-]*?(?:token|secret|password|passwd|passphrase|credentials?|signature|api[-_]?key|"
            r"access[-_]?key|private[-_]?key|auth(?:orization)?[-_]?code|oauth[-_]?state|session)"
            r"(?:[-_]?(?:key|hash|id|value))?=)"
            r"(?:\"[^\"\n]{0,256}\"|'[^'\n]{0,256}'|[\"']?[^&#\s\"'<>,;]*)",
            re.I,
        ),
        rf"\1{FILTERED}",
    ),
    # Authorization header values (the Worker sends PYTHON_HTTP_TOKEN as a base64 Bearer)
    (
        re.compile(r"\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}", re.I),
        rf"\1 {FILTERED}",
    ),
    (re.compile(r"(/api/webhooks/\d+/)[\w-]+", re.I), rf"\1{FILTERED}"),
    (re.compile(r"((?:__Host-|__Secure-)?gop_[\w-]*=)[^;\s&\"'<>]+"), rf"\1{FILTERED}"),
    (re.compile(r"(\btok:)[0-9a-f]{16,}", re.I), rf"\1{FILTERED}"),
    (
        re.compile(
            r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}"
        ),
        FILTERED,
    ),
    (re.compile(r"\bsdv_[A-Za-z0-9_-]{32,}"), FILTERED),
    (re.compile(r"\bck_[A-Za-z0-9_-]{24,}"), FILTERED),
    (
        re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})"),
        FILTERED,
    ),
    (re.compile(r"\bre_[A-Za-z0-9_]{20,}"), FILTERED),
    (
        re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
        FILTERED,
    ),
    # IPv4 literals in free text (a logged remote_addr). ponytail: IPv6 is not matched; add if the API logs it.
    (re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\d)"), FILTERED),
    # email addresses, plain or URL-encoded; the lookbehind starts a match only at the beginning of a run
    (
        re.compile(
            r"(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}", re.I
        ),
        FILTERED,
    ),
    # SDV account owner ids (gh:<login>, email:<address>, google:<id>, stripe:<customer>): in a log line, an
    # owner-scoped path (the colon plain or URL-encoded) or a constraint error's detail
    (
        re.compile(r"(?<![\w])(?:gh|email|google|stripe)(?::|%3A)[^\s/?#&\"'<>,;)]+", re.I),
        FILTERED,
    ),
]


def scrub_string(value: str) -> str:
    if len(value) > _MAX_STRING:
        # cut back to the last delimiter so no secret is left half-matched. A backward scan: an anchored
        # `[^...]*$` regex retries from every start and goes quadratic on a long run that ends in a delimiter.
        head = value[:_MAX_STRING]
        cut = len(head)
        while cut and not (head[cut - 1].isspace() or head[cut - 1] in _DELIMS):
            cut -= 1
        value = head[:cut] + "…[truncated]"
    for pattern, repl in _SECRET_RULES:
        value = pattern.sub(repl, value)
    return value


def scrub_value(value: Any, depth: int = 0) -> Any:
    """A scrubbed copy: sensitive keys dropped, every string rewritten."""
    if isinstance(value, str):
        return scrub_string(value)
    if depth > 12:
        return FILTERED
    if isinstance(value, dict):
        return {
            k: FILTERED
            if isinstance(k, str) and _sensitive_key(k)
            else scrub_value(v, depth + 1)
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [scrub_value(v, depth + 1) for v in value]
    return value


def scrub_event(event: dict[str, Any], _hint: Any = None) -> dict[str, Any]:
    """``before_send``: the API never identifies users to Sentry, and sends no cookies, bodies or query strings."""
    out = scrub_value(event)
    out.pop("user", None)
    request = out.get("request")
    if isinstance(request, dict):
        for k in ("cookies", "data", "query_string", "env"):
            request.pop(k, None)
        if isinstance(request.get("url"), str):
            request["url"] = re.sub(r"[?#].*$", "", request["url"], flags=re.S)
    return out


def scrub_breadcrumb(crumb: dict[str, Any], _hint: Any = None) -> dict[str, Any]:
    return scrub_value(crumb)


def sentry_options(dsn: str) -> dict[str, Any]:
    off = {"mode": "off"}
    return {
        "dsn": dsn,
        "environment": os.getenv("SENTRY_ENVIRONMENT") or "production",
        # the deployed commit (deploy.yml writes it beside the DSN)
        "release": os.getenv("SENTRY_RELEASE") or None,
        # sentry-sdk 3 collects most of this by default; `False` for cookies/headers/query would mean "the default"
        # (a denylist), so every key-value category is explicitly {"mode": "off"}.
        "data_collection": {
            "user_info": False,
            "cookies": off,
            "http_headers": {"request": off},
            "http_bodies": [],
            "url_query_params": off,
            "stack_frame_variables": False,
            "database_query_data": False,
            "queues": False,
            "graphql": {"document": False, "variables": False},
            "gen_ai": {"inputs": False, "outputs": False},
            "mcp": {"inputs": False, "outputs": False},
        },
        "before_send": scrub_event,
        "before_breadcrumb": scrub_breadcrumb,
        "traces_sample_rate": None,
        # no per-release session counts either: errors only
        "auto_session_tracking": False,
    }


def init_sentry() -> bool:
    """Start Sentry when SENTRY_DSN is set; a no-op (nothing imported, nothing sent) otherwise."""
    dsn = (os.getenv("SENTRY_DSN") or "").strip()
    if not dsn:
        return False
    import logging

    try:
        import sentry_sdk
        from sentry_sdk.integrations.logging import LoggingIntegration

        # handled errors count too: a logger.error/exception (the auth decorator's route failures) becomes an event.
        # level=None: no log lines as breadcrumbs (the access log carries client IPs).
        sentry_sdk.init(
            **sentry_options(dsn),
            integrations=[LoggingIntegration(level=None, event_level=logging.ERROR)],
        )
        # one Sentry project serves the API and the Worker: this tag tells them apart (the Worker sets runtime=worker)
        sentry_sdk.get_global_scope().set_tag("runtime", "api")
    # fail open: a bad DSN or an SDK error must never take the API down
    except Exception as e:
        logging.getLogger("root").warning(
            f"Sentry disabled, init failed: {type(e).__name__}"
        )
        return False
    return True
