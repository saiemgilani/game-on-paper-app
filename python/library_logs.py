"""Send sportsdataverse-py's warnings to the container log.

sportsdataverse-py puts a ``NullHandler`` on its loggers, which is right for a library but also
switches off Python's last-resort output: with no handler of ours, "HTTP 403 from
site.api.espn.com; trying ..." never reached ``docker logs``. The app's own lines go through the
root logger and still print as before, so the handler sits on the library's two roots, not on root.
"""

import logging

from sentry_scrub import scrub_string

LIBRARY_LOGGERS = ("sdv", "sportsdataverse")


class _ScrubbedFormatter(logging.Formatter):
    """A library line can quote a request URL or a traceback: mask credentials in all of it."""

    def format(self, record: logging.LogRecord) -> str:
        return scrub_string(super().format(record))


class _LibraryHandler(logging.StreamHandler):
    """Its own type, so a second call finds it."""


def show_library_warnings() -> None:
    """Print the library's warnings and errors to stderr, once each however often this is called."""
    for name in LIBRARY_LOGGERS:
        logger = logging.getLogger(name)
        if any(isinstance(h, _LibraryHandler) for h in logger.handlers):
            continue
        handler = _LibraryHandler()
        handler.setLevel(logging.WARNING)
        handler.setFormatter(_ScrubbedFormatter("%(levelname)s %(name)s: %(message)s"))
        logger.addHandler(handler)
