FROM ghcr.io/astral-sh/uv:python3.14-trixie-slim AS pybuilder


RUN apt-get update && \
    apt-get install -y --no-install-recommends gcc g++ git && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /code
# Copy the project into the image
ENV PATH="/code/.venv/bin:$PATH"
COPY pyproject.toml uv.lock ./
COPY tools/processor_pin.py ./
# Local builds use the lock. Deploys supply a single revision resolved upstream.
# The image runs offline pytest checks. Lint and type checks run outside it.
ARG SDV_PY_MAIN_SHA=locked
RUN set -eu; \
    sha="$(python processor_pin.py prepare "$SDV_PY_MAIN_SHA")"; \
    if [ "$sha" != "$(python processor_pin.py locked)" ]; then uv lock; fi; \
    uv sync --locked --all-extras --all-groups --no-install-package ruff --no-install-package ty; \
    .venv/bin/python processor_pin.py verify "$sha"

RUN find /code/.venv -depth -name __pycache__ -type d -exec rm -rf {} + 2>/dev/null || true && \
    find /code/.venv -depth -name tests -type d -exec rm -rf {} + 2>/dev/null || true && \
    find /code/.venv -depth -name "*.pyc" -delete && \
    find /code/.venv -depth -name "*.pyo" -delete

FROM python:3.14-slim
WORKDIR /code

RUN apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/*

COPY --from=pybuilder /code/.venv ./.venv
# the resolved lock: what this image installed, and what tests/test_processor_pin.py checks it against
COPY --from=pybuilder /code/sdv_py_sha.txt /code/uv.lock ./
ENV PATH="/code/.venv/bin:$PATH"
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
# sportsdataverse retries each ESPN request up to 15 x 30s by default. A
# gthread worker's stuck thread is never reaped by gunicorn's timeout
# (gunicorn.conf.py), so a throttled ESPN must fail the request quickly.
ENV SDV_PY_HTTP_TIMEOUT=10
ENV SDV_PY_HTTP_RETRIES=3
# and the total Retry-After sleep per call (sportsdataverse default 180s); read by
# sportsdataverse-py from sportsdataverse-py#1034 on, ignored before it
ENV SDV_PY_HTTP_MAX_WAIT=20
# One polars thread per request. polars sizes its pool to every core, so 8 gunicorn
# workers x 8 polars threads ran 64 busy threads on 8 cores under crawler load
# (2026-11-03): requests passed the 120s timeout, gunicorn killed the workers, and the
# work was redone. Workers already scale with cores (gunicorn.conf.py). Same reasoning
# as sportsdataverse's OMP/BLAS default of 1 (sportsdataverse-py#563).
ENV POLARS_MAX_THREADS=1

# CACHE_GENERATION is part of what processor_version.py hashes
COPY *.py CACHE_GENERATION ./
# the share card's Chivo (share_card.py)
COPY assets ./assets
# the Queries tab's named SQL files (gop_routes.py _query_files)
COPY sql/queries ./sql/queries
CMD ["gunicorn", "app:app"]