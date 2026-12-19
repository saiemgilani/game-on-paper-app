# Maintaining Game on Paper

Start with the [setup guide](../README.md) and the [secrets inventory](secrets.md).
Use the guides below for current behavior. Dated reviews and [implementation plans](superpowers/plans/)
record decisions at a point in time. Their paths and helper names may have changed.

| Task | Start here | Check against |
| --- | --- | --- |
| Change a football game page | [Route loader](../astro/src/routes/game.ts) and [shared renderer](../astro/src/components/routes/GameRoute.astro) | [Design conventions](design-conventions.md) and [rendered table contracts](../astro/test/tableContracts.render.test.ts) |
| Reproduce a live-game issue | [Capture and replay](game-state-fixtures.md) and [processor snapshots](../python/tests/fixtures/live-states/README.md) | [Payload QA](qa-payload.md) and [web fixtures](../astro/test/fixtures/README.md) |
| Change a fitted metric | [Model registry](../CLAUDE.md#model-registry) | [Paper Index oracles](../python/tests/fixtures/README.md) and [game story fixtures](../python/tests/fixtures/game_story/README.md) |
| Review a preview | [Flag resolution](../astro/src/utils/features.ts) and [evidence definitions](../astro/src/utils/flagEvidence.ts) | [Walkthroughs](../astro/scripts/walkthroughs/README.md) and the [PR evidence workflow](../.github/workflows/pr-evidence.yml) |

## Local verification

Run these commands from their respective directories. Use the Node version range in
[package.json](../astro/package.json) and the locked Python environment. On Windows,
the web scripts need Bash on PATH.

| Directory | Install | Verify |
| --- | --- | --- |
| `astro/` | `npm ci` | `npm test`, `npm run astro -- check`, `npm run build` |
| `python/` | `uv sync --locked` | Set `PYTHON_HTTP_TOKEN` to `test` in the test shell and run `uv run pytest -q` |

For a component removal, run `npm test -- componentImports tableContracts` from `astro/`.
The [import check](../astro/test/componentImports.test.ts) looks for relative runtime imports of
Astro and Svelte files in `src/components/` and `src/features/`. It cannot prove that an
importer is reachable from a page. Check for indirect use, such as Markdown layouts or
glob imports, before deleting a file. Keep assertions on the actual rendered output.
