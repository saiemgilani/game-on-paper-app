"""astro/src/resources/metricRegistry.ts is generated from the sdv-py metric registry (roadmap F13).

It must equal what the installed sportsdataverse renders: the locked one in CI's pytest job, the newest in the
processor image (scripts/test-processor-image.sh, on PRs and before a deploy). So a hand edit, a stale copy after a
lock bump and a metric added upstream all fail here. Regenerate from python/, after
`uv lock --upgrade-package sportsdataverse` when only the image fails:
    uv run python -m sportsdataverse.registry --ts --target gop > ../astro/src/resources/metricRegistry.ts
"""

from pathlib import Path

from sportsdataverse.registry import load_metric_registry, render_ts

GENERATED = (
    Path(__file__).parents[2] / "astro" / "src" / "resources" / "metricRegistry.ts"
)


def test_metric_registry_ts_matches_the_installed_sportsdataverse():
    committed = GENERATED.read_text(encoding="utf-8").replace("\r\n", "\n")
    assert committed == render_ts(load_metric_registry(), target="gop")
