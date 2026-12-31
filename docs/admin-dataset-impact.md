# Dataset impact

In an owner preview session, open Admin, then Dataset impact. This read-only page reverses the flag evidence declarations at build time. It never queries an upstream service or accepts a URL to fetch. A reviewer, a guest or a disabled flag gets no dashboard.

Search for `wbb.ncaa_rapm`, `/v1/wbb/ncaa_rapm`, the published tag `ncaa_wbb_rapm`, a repository like `nfl-raw` or a flag like `bball-poe`. A shared flag may show a different league’s example route. A league filter selects table schema, then feature coverage for inputs without a league schema. Release results include direct declarations and tables with a reviewed tag.

## Coverage and maintenance

* The evidence manifest is authoritative for declared inputs. A table counted once per feature may underpin many variants. Public and retired flags without evidence, optional reads, private feeds and unrecorded transformations can be absent. An empty result warrants a code search.
* `astro/src/admin/datasetSources.json` adds a curated **partial** index of upstream public identifiers. On Dec 31, 2026, 162 of 433 table keys had an upstream reference. The list records public producer pairs and tags, not file versions or complete build ordering. Never include credentials, private paths or customer data here.
* For a new or renamed source, trace the consumer's requested table and columns to its loader or derived calculation, verify the producer's output and the public release tag, then edit the matching schema/table entry. Check both direct and derived consumers. For example, NBA shot quality leaders and modeled shot quality are separate. The modeled season and game results use located shots and dated logs. NFL ESPN plays use `nfl/espn_pbp`.
* Check tag existence with the public sportsdataverse-data release list. Re-run the dataset impact and flag evidence tests, then the owner walkthrough. Revisit stale mappings when the corresponding read changes.
* Before claiming fresh data, verify the released asset and season, ingestion and any derived rebuild, API sample, then cached and uncached displays. This view performs none of those operations.
