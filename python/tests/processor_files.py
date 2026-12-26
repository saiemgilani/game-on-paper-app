"""Which sportsdataverse-py files a real final's ``/process`` runs: ``python -m tests.processor_files football``.

A process of its own per sport, so no function answers from another test's cache. Prints a JSON list of paths inside
the package. Used by test_processor_version.py.
"""

import gzip
import json
import sys
from pathlib import Path
from types import SimpleNamespace

from processor_version import SDV, SPORTS
from tests.test_usage_box_route import GAMES, PROCESSORS, _auth
from tools.box_goldens import BASKETBALL

FIXTURES = Path(__file__).parent / "fixtures"
_TOOL = 3  # a sys.monitoring slot no profiler or debugger claims


def _offline(app_mod, league: str) -> int:
    """Point the league's fetch at its saved ESPN answer; returns the game id."""
    if league in GAMES:
        app_mod._PROCESSORS[league] = PROCESSORS[league]
        return GAMES[league]
    module = sys.modules[f"sportsdataverse.{league}.{league}_pbp"]
    saved = gzip.decompress((FIXTURES / f"{league}_summary_{BASKETBALL[league]}.json.gz").read_bytes())
    setattr(module, "download", lambda *a, **k: SimpleNamespace(json=lambda: json.loads(saved)))
    return BASKETBALL[league]


def files_run(sport: str) -> list[str]:
    import app as app_mod
    import nfl_air_yards

    setattr(nfl_air_yards, "_get", lambda url: (FIXTURES / "nfl_air_yards_2026.parquet").read_bytes())
    app_mod.TEL.push = lambda *a, **k: None
    client = app_mod.app.test_client()
    ran: set[str] = set()
    monitoring = sys.monitoring

    def started(code, _offset):
        ran.add(code.co_filename)
        return monitoring.DISABLE

    monitoring.use_tool_id(_TOOL, "processor_files")
    monitoring.register_callback(_TOOL, monitoring.events.PY_START, started)
    monitoring.set_events(_TOOL, monitoring.events.PY_START)
    for league in SPORTS[sport]:
        answer = client.get(f"/{league}/{_offline(app_mod, league)}/process", headers=_auth())
        assert answer.status_code == 200, f"{league}: {answer.get_data(as_text=True)[:300]}"
    monitoring.set_events(_TOOL, 0)
    paths = (Path(name) for name in ran)
    return sorted(p.relative_to(SDV).as_posix() for p in paths if p.is_absolute() and p.is_relative_to(SDV))


if __name__ == "__main__":
    print(json.dumps(files_run(sys.argv[1])))
