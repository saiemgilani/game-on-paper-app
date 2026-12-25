"""sportsdataverse-py's warnings reach the container log (ACC-2026-0458).

Each case runs in a fresh interpreter that imports the real app: pytest puts its own handlers on the
root logger, which would hide a dropped line or a doubled one.
"""

import os
import subprocess
import sys
from pathlib import Path


def _stderr(code: str) -> str:
    run = subprocess.run(
        [sys.executable, "-c", f"import app, logging\n{code}"],
        cwd=Path(__file__).parents[1],
        env={**os.environ, "PYTHON_HTTP_TOKEN": "test"},
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert run.returncode == 0, run.stderr
    return run.stderr


def test_library_warnings_print_once_and_scrubbed():
    err = _stderr(
        "import sportsdataverse.dl_utils as d\n"
        "d.logger.warning('HTTP 403 from %s; trying %s', 'site.api.espn.com', 'site.web.api.espn.com')\n"
        "d.logger.warning('failed http://user:hunter2secret@proxy.example:8080/x?apiKey=abcdef1234567890abcdef')\n"
        "d.logger.info('quiet detail')\n"
        "from library_logs import show_library_warnings\n"
        "show_library_warnings()\n"  # a second call must not double the lines below
        "logging.getLogger('sportsdataverse.nba.nba_live').error('live feed failed')\n"
        "logging.getLogger('root').warning('own line')\n"
        "logging.getLogger('root').info('own detail')\n"
    )
    assert err.count("WARNING sdv.dl_utils: HTTP 403 from site.api.espn.com; trying site.web.api.espn.com\n") == 1
    assert err.count("HTTP 403 from") == 1
    assert err.count("ERROR sportsdataverse.nba.nba_live: live feed failed\n") == 1
    assert "hunter2secret" not in err and "abcdef1234567890abcdef" not in err
    assert "failed http://" in err
    # the app's own lines are what they were: warnings once, nothing below
    assert err.count("own line\n") == 1
    assert "detail" not in err
