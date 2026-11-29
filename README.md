# dev-utils

General local developer utilities: repo health, ports, environment routing, SQLite peeks, queues, config origins, fixtures and workflow checks. 38 tools behind one command; everything runs locally on Node 24.

```bash
git clone https://github.com/flipcyde101/dev-utils.git
cd dev-utils
npm install
npm run build          # builds planflare, q9s; the other tools need no build
node bin/dev-utils.mjs --list
```

Run any tool as `node bin/dev-utils.mjs <tool> [args]`, or `npm link` once to get a global `dev-utils` command. Each tool also supports `--help`.

## Tools

| Tool | What it does | Try it |
|---|---|---|
| **repodoctor** | Inspect repositories for stack, runtime versions, Windows script hazards, missing env keys, and canonical commands, plus local toolchain health | `dev-utils repodoctor --help` |
| **portmap** | Map listening TCP ports to local repo workspaces, allocate collision-free ports, and terminate listeners | `dev-utils portmap --help` |
| **envroute** | Evaluate a sanitized environment variable presence snapshot across Windows, WSL, and Compose | `dev-utils envroute --input packages/envroute/fixtures/demo.json` |
| **envstash** | Zero-dependency AES-256-GCM encrypted local .env and .dev.vars profile vault for ephemeral git worktrees | `dev-utils envstash --help` |
| **sqlpeek** | Strict read-only SQLite CLI inspector and localhost web studio powered by Node 24 node:sqlite | `dev-utils sqlpeek --help` |
| **planflare** | Offline PostgreSQL EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) flamegraph, hotspot detector, and before/after plan diff CLI (zero runtime dependencies) | `dev-utils planflare --help` |
| **q9s** | k9s for background job queues: terminal dashboard and safe DLQ inspector for BullMQ, River, and pg-boss | `dev-utils q9s --help` |
| **cfdoctor** | Zero-dependency Cloudflare Workers and Pages configuration preflight auditor | `dev-utils cfdoctor --help` |
| **treesweep** | Scan and safely clean stale project caches, worktrees, and merged repositories | `dev-utils treesweep --help` |
| **config-origin** | Walk explicitly ordered configuration layers and report winning value and source only for the requested key; mask sensitive values | `dev-utils config-origin --input packages/config-origin/examples/config-origin.json --json` |
| **folder-portability-check** | Flag case-insensitive, Unicode normalization, Windows reserved names and trailing-dot collisions without changing files | `dev-utils folder-portability-check --input packages/folder-portability-check/examples/folder-portability-check.json --json` |
| **command-preview** | Analyze a documented safe subset of literal arguments and simple globs with caller-supplied candidates | `dev-utils command-preview --input packages/command-preview/examples/command-preview.json --json` |
| **paste-preview** | Mask selected literals and supported token shapes, optionally collapse exact adjacent repeated lines, and return UTF-8 before/after sizes | `dev-utils paste-preview --input packages/paste-preview/examples/paste-preview.json --json` |
| **safe-sample** | Produce a small deterministic JSON sample with synthetic values for marked fields and preserve declared foreign key relationships | `dev-utils safe-sample --input packages/safe-sample/examples/safe-sample.json --json` |
| **fixture-shrink** | Keep the smallest supported row set that preserves an explicit equality assertion, required IDs and their parent chain | `dev-utils fixture-shrink --input packages/fixture-shrink/examples/fixture-shrink.json --json` |
| **table-change-card** | Handle ordinary quoted CSV and compare rows by unique key with added, removed, changed and duplicate evidence | `dev-utils table-change-card --input packages/table-change-card/examples/table-change-card.json --json` |
| **spreadsheet-export-check** | Check expected fixed-width IDs, dates, decimal locale, and unexpected formula-looking values without evaluating cells | `dev-utils spreadsheet-export-check --input packages/spreadsheet-export-check/examples/spreadsheet-export-check.json --json` |
| **delivery-manifest** | Compare deterministic relative-path digest catalogs and report changed, missing and extra files | `dev-utils delivery-manifest --input packages/delivery-manifest/examples/delivery-manifest.json --json` |
| **attachment-check** | Compare file metadata with explicit requirements and list actionable counts, names, sizes and extension discrepancies | `dev-utils attachment-check --input packages/attachment-check/examples/attachment-check.json --json` |
| **timeline-align** | Sort explicit offset-bearing timestamps with signed known clock corrections and list ambiguous local dates separately | `dev-utils timeline-align --input packages/timeline-align/examples/timeline-align.json --json` |
| **restore-sample** | Choose repeatable sample indices and verify actual supplied restore digests; report fraction tested | `dev-utils restore-sample --input packages/restore-sample/examples/restore-sample.json --json` |
| **lock-lane-diff** | Compare resolved dependency inventories for the same runtime and platform | `dev-utils lock-lane-diff packages/lock-lane-diff/examples/lock-lane-diff.json` |
| **checkout-bytes** | Compare pinned blob and checkout bytes while accounting for recorded Git text attributes | `dev-utils checkout-bytes packages/checkout-bytes/examples/checkout-bytes.json` |
| **oci-platform-proof** | Cross-check requested OCI architecture with descriptor, config, and exported artifact evidence | `dev-utils oci-platform-proof packages/oci-platform-proof/examples/oci-platform-proof.json` |
| **oci-annotation-scope** | Verify supplied annotations at each OCI scope and match the selected manifest digest | `dev-utils oci-annotation-scope packages/oci-annotation-scope/examples/oci-annotation-scope.json` |
| **pty-reflow-check** | Compare captured terminal widths and reflow while preserving observations about new bytes | `dev-utils pty-reflow-check packages/pty-reflow-check/examples/pty-reflow-check.json` |
| **config-output-contract** | Check captured CLI JSON shape, field order, and default or override provenance | `dev-utils config-output-contract packages/config-output-contract/examples/config-output-contract.json` |
| **metric-window-check** | Compare instrumented timing boundaries with a reported metric using explicit units | `dev-utils metric-window-check packages/metric-window-check/examples/metric-window-check.json` |
| **semconv-mapping-check** | Compare captured operation mappings with a pinned, supplied semantic-convention table | `dev-utils semconv-mapping-check packages/semconv-mapping-check/examples/semconv-mapping-check.json` |
| **instrumentor-toggle-check** | Check recorded enable, disable, and discovery behavior across instrumentation startup scenarios | `dev-utils instrumentor-toggle-check packages/instrumentor-toggle-check/examples/instrumentor-toggle-check.json` |
| **informer-readiness-check** | Compare recorded informer registration, sync, readiness, and timeout events | `dev-utils informer-readiness-check packages/informer-readiness-check/examples/informer-readiness-check.json` |
| **workflow-claim-oracle** | Use Replaybound and captured claims to check versions, retries, and workflow completion | `dev-utils workflow-claim-oracle packages/workflow-claim-oracle/examples/workflow-claim-oracle.json` |
| **workflow-stub-fixtures** | Generate synthetic adapter fixtures and check duplicate effects in a bounded replay | `dev-utils workflow-stub-fixtures packages/workflow-stub-fixtures/examples/workflow-stub-fixtures.json` |
| **workflow-graph-diff** | Compare sanitized workflow node identities, routes, and behavior-relevant ordering | `dev-utils workflow-graph-diff packages/workflow-graph-diff/examples/workflow-graph-diff.json` |
| **replaybound** | Compare recorded lifecycle fixture events and effects with a reference model | `dev-utils replaybound --input packages/replaybound/fixtures/demo.json` |
| **argv-roundtrip** | Compare expected and captured argument arrays across stages and locate the first change | `dev-utils argv-roundtrip --input packages/argv-roundtrip/examples/argv-roundtrip.json --json` |
| **control-recipe-diff** | Compare two supplied experiment plans against their explicit allowed differences | `dev-utils control-recipe-diff --input packages/control-recipe-diff/examples/control-recipe-diff.json --json` |
| **submit-envelope-check** | Measure rendered arguments, environment and request size against supplied submission limits | `dev-utils submit-envelope-check --input packages/submit-envelope-check/examples/submit-envelope-check.json --json` |

Every command in the "Try it" column was run from the repository root before publishing. Fixture-based tools read a JSON file and usually exit `0` pass, `1` fail, `2` unknown or inconclusive, and `3` or higher for invalid input or internal errors, so they drop into CI.

## Layout and tests

Each tool lives in `packages/<tool>` with its own README and tests. `npm test` runs all of them (316 tests). CI runs the build and tests on Ubuntu and Windows.

The tools were developed in separate repositories, which keep their full history. `SOURCES.json` lists the exact commit each package was imported from.

## License

MIT
