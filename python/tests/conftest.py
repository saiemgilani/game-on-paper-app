import io

import polars as pl
import pytest


@pytest.fixture(scope="session")
def processed():
    """`processed(league)`: the real `/process` payload of the committed final game.

    Run the offline pipeline at most once per league per session."""
    from tests.test_usage_box_route import process_capture

    cache = {}

    def get(league):
        if league not in cache:
            cache[league] = process_capture(league, lambda *a, **k: None)
        return cache[league]

    return get


@pytest.fixture(autouse=True)
def _no_data_api(monkeypatch):
    """The basketball route reads the league's shot cells from the Data API (shot_cells.py): never in tests.
    No key is set (so no read is tried), and a read that gets as far as the HTTP call fails the test at
    teardown (league_shot_cells swallows the error by design). A test that wants cells seeds shot_cells._cache."""
    import shot_cells

    reached = []
    monkeypatch.delenv("SDV_AUTH_TOKEN", raising=False)
    monkeypatch.setattr(shot_cells, "_get", lambda url, token: reached.append(url) or {})
    monkeypatch.setattr(shot_cells, "_cache", {})
    yield
    assert reached == [], f"a test reached the Data API: {reached}"


@pytest.fixture(scope="session", autouse=True)
def _no_air_yards_download():
    """An NFL final reads its season's published plays (nfl_air_yards.py): never in tests, whose games then keep ESPN's
    completions. Session scope, since some games are processed in session and module fixtures. test_nfl_air_yards.py
    serves a real extract instead."""
    import nfl_air_yards

    empty = io.BytesIO()
    pl.DataFrame(schema={**nfl_air_yards._SCHEMA, "air_yards_source": pl.String}).write_parquet(empty)
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(nfl_air_yards, "_get", lambda url: empty.getvalue())
        patch.setattr(nfl_air_yards, "_cache", {})
        yield
