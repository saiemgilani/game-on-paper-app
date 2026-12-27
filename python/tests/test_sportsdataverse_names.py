"""The names the app takes from sportsdataverse-py and does without when they are missing.

Each import below falls back to None (or an empty registry) so that a rename upstream cannot stop the app from
starting. The feature behind it then goes away without an error, so this test fails instead: the deploy runs it on the
newest sportsdataverse-py before it publishes (scripts/test-processor-image.sh). A new fallback import gets a row.
"""

import importlib

import pytest


@pytest.mark.parametrize(
    ("module", "name"),
    [
        ("app", "_game_roster_entries"),
        ("app", "_SOURCE_ORDER"),
        ("app", "_dispatch_game"),
        ("app", "_ALL_SOURCES_FAILED"),
        ("app", "_BB_SOURCE_ORDER"),
        ("app", "_bb_dispatch_game"),
        ("espn_proxy", "_espn_twin_order"),
        ("game_story", "cfb_game_story"),
        ("game_story", "nfl_game_story"),
        ("game_story", "nba_game_story"),
        ("play_text_cpoe", "nfl_play_text_cpoe"),
        ("qa", "_validate_game"),
    ],
)
def test_the_installed_sportsdataverse_has_it(module, name, monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")  # app.py will not import without one
    assert getattr(importlib.import_module(module), name), f"{module}.{name} fell back: sportsdataverse-py no longer has it"
