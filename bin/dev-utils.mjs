#!/usr/bin/env node
// Single entry point: `dev-utils <tool> [args...]` runs the matching package's own CLI.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// entry: path inside packages/<tool>; sub: the tool's CLI expects its own name as the first argument;
// python: run with Python 3 instead of Node; build: run "npm run build" first.
const tools = {
  "repodoctor": {"entry":"bin/repodoctor.js","about":"Inspect repositories for stack, runtime versions, Windows script hazards, missing env keys, and canonical commands, plus local toolchain health"},
  "portmap": {"entry":"bin/portmap.js","about":"Map listening TCP ports to local repo workspaces, allocate collision-free ports, and terminate listeners"},
  "envroute": {"entry":"bin/envroute.js","about":"Evaluate a sanitized environment variable presence snapshot across Windows, WSL, and Compose"},
  "envstash": {"entry":"bin/envstash.js","about":"Zero-dependency AES-256-GCM encrypted local .env and .dev.vars profile vault for ephemeral git worktrees"},
  "sqlpeek": {"entry":"bin/sqlpeek.js","about":"Strict read-only SQLite CLI inspector and localhost web studio powered by Node 24 node:sqlite"},
  "planflare": {"entry":"dist/cli.js","build":true,"about":"Offline PostgreSQL EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) flamegraph, hotspot detector, and before/after plan diff CLI (zero runtime dependencies)"},
  "q9s": {"entry":"dist/cli.js","build":true,"about":"k9s for background job queues: terminal dashboard and safe DLQ inspector for BullMQ, River, and pg-boss"},
  "cfdoctor": {"entry":"bin/cfdoctor.js","about":"Zero-dependency Cloudflare Workers and Pages configuration preflight auditor"},
  "treesweep": {"entry":"bin/treesweep.js","about":"Scan and safely clean stale project caches, worktrees, and merged repositories"},
  "config-origin": {"entry":"cli.mjs","sub":true,"about":"Walk explicitly ordered configuration layers and report winning value and source only for the requested key; mask sensitive values"},
  "folder-portability-check": {"entry":"cli.mjs","sub":true,"about":"Flag case-insensitive, Unicode normalization, Windows reserved names and trailing-dot collisions without changing files"},
  "command-preview": {"entry":"cli.mjs","sub":true,"about":"Analyze a documented safe subset of literal arguments and simple globs with caller-supplied candidates"},
  "paste-preview": {"entry":"cli.mjs","sub":true,"about":"Mask selected literals and supported token shapes, optionally collapse exact adjacent repeated lines, and return UTF-8 before/after sizes"},
  "safe-sample": {"entry":"cli.mjs","sub":true,"about":"Produce a small deterministic JSON sample with synthetic values for marked fields and preserve declared foreign key relationships"},
  "fixture-shrink": {"entry":"cli.mjs","sub":true,"about":"Keep the smallest supported row set that preserves an explicit equality assertion, required IDs and their parent chain"},
  "table-change-card": {"entry":"cli.mjs","sub":true,"about":"Handle ordinary quoted CSV and compare rows by unique key with added, removed, changed and duplicate evidence"},
  "spreadsheet-export-check": {"entry":"cli.mjs","sub":true,"about":"Check expected fixed-width IDs, dates, decimal locale, and unexpected formula-looking values without evaluating cells"},
  "delivery-manifest": {"entry":"cli.mjs","sub":true,"about":"Compare deterministic relative-path digest catalogs and report changed, missing and extra files"},
  "attachment-check": {"entry":"cli.mjs","sub":true,"about":"Compare file metadata with explicit requirements and list actionable counts, names, sizes and extension discrepancies"},
  "timeline-align": {"entry":"cli.mjs","sub":true,"about":"Sort explicit offset-bearing timestamps with signed known clock corrections and list ambiguous local dates separately"},
  "restore-sample": {"entry":"cli.mjs","sub":true,"about":"Choose repeatable sample indices and verify actual supplied restore digests; report fraction tested"},
  "lock-lane-diff": {"entry":"cli.mjs","sub":true,"about":"Compare resolved dependency inventories for the same runtime and platform"},
  "checkout-bytes": {"entry":"cli.mjs","sub":true,"about":"Compare pinned blob and checkout bytes while accounting for recorded Git text attributes"},
  "oci-platform-proof": {"entry":"cli.mjs","sub":true,"about":"Cross-check requested OCI architecture with descriptor, config, and exported artifact evidence"},
  "oci-annotation-scope": {"entry":"cli.mjs","sub":true,"about":"Verify supplied annotations at each OCI scope and match the selected manifest digest"},
  "pty-reflow-check": {"entry":"cli.mjs","sub":true,"about":"Compare captured terminal widths and reflow while preserving observations about new bytes"},
  "config-output-contract": {"entry":"cli.mjs","sub":true,"about":"Check captured CLI JSON shape, field order, and default or override provenance"},
  "metric-window-check": {"entry":"cli.mjs","sub":true,"about":"Compare instrumented timing boundaries with a reported metric using explicit units"},
  "semconv-mapping-check": {"entry":"cli.mjs","sub":true,"about":"Compare captured operation mappings with a pinned, supplied semantic-convention table"},
  "instrumentor-toggle-check": {"entry":"cli.mjs","sub":true,"about":"Check recorded enable, disable, and discovery behavior across instrumentation startup scenarios"},
  "informer-readiness-check": {"entry":"cli.mjs","sub":true,"about":"Compare recorded informer registration, sync, readiness, and timeout events"},
  "workflow-claim-oracle": {"entry":"cli.mjs","sub":true,"about":"Use Replaybound and captured claims to check versions, retries, and workflow completion"},
  "workflow-stub-fixtures": {"entry":"cli.mjs","sub":true,"about":"Generate synthetic adapter fixtures and check duplicate effects in a bounded replay"},
  "workflow-graph-diff": {"entry":"cli.mjs","sub":true,"about":"Compare sanitized workflow node identities, routes, and behavior-relevant ordering"},
  "replaybound": {"entry":"bin/replaybound.js","about":"Compare recorded lifecycle fixture events and effects with a reference model"},
  "argv-roundtrip": {"entry":"cli.mjs","sub":true,"about":"Compare expected and captured argument arrays across stages and locate the first change"},
  "control-recipe-diff": {"entry":"cli.mjs","sub":true,"about":"Compare two supplied experiment plans against their explicit allowed differences"},
  "submit-envelope-check": {"entry":"cli.mjs","sub":true,"about":"Measure rendered arguments, environment and request size against supplied submission limits"},
};

function usage() {
  const width = Math.max(...Object.keys(tools).map((name) => name.length));
  console.log('Usage: dev-utils <tool> [args...]\n       dev-utils <tool> --help\n\nTools:');
  for (const [name, tool] of Object.entries(tools)) console.log(`  ${name.padEnd(width)}  ${tool.about}`);
}

const [name, ...args] = process.argv.slice(2);
if (!name || name === '--help' || name === '-h' || name === '--list') {
  usage();
  process.exit(name ? 0 : 1);
}

const tool = tools[name];
if (!tool) {
  console.error(`Unknown tool: ${name}\n`);
  usage();
  process.exit(1);
}

const packageDir = join(root, 'packages', name);
const entry = join(packageDir, tool.entry);
if (!existsSync(entry)) {
  console.error(tool.build
    ? `${name} is not built yet. Run "npm run build" in ${root} first.`
    : `Missing entry point: ${entry}`);
  process.exit(1);
}

const command = tool.python ? (process.platform === 'win32' ? 'python' : 'python3') : process.execPath;
// A bare --help goes to the CLI without the tool name, because those CLIs print usage only at the top level.
const helpOnly = args.length === 1 && (args[0] === '--help' || args[0] === '-h');
const result = spawnSync(command, [entry, ...(tool.sub && !helpOnly ? [name] : []), ...args], {
  cwd: process.cwd(),
  stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
