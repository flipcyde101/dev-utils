# EnvRoute 0.1

Offline synthetic environment presence routing. Requires Node 24, no dependencies.

Run `node bin/envroute.js --input fixtures/demo.json` or `node --test`.

Input schemaVersion 1 contains a key, Windows presence records, WSL transfers and local records, and Compose candidates. See the demo for the full shape. Only sanitized names and source labels are accepted. Raw value fields and unknown fields are rejected. Files must be valid UTF-8 JSON at most 1 MiB.

Windows matching ignores case. WSL imports require an exact transfer name and w2l or both direction. Linux local names match exactly and override imports, including explicit UNSET. Compose ranks CLI, INTERPOLATED, ENVIRONMENT, ENV_FILE, IMAGE. EMPTY wins; UNKNOWN at the winning rank remains UNKNOWN. Duplicate qualifying ranks are invalid. Steps report the selected source per stage. State is the final Compose presence; missing Compose candidates produce UNSET. No runtime behavior is inspected or inferred.

Exit codes: 0 valid evaluation, 2 usage or invalid input, 1 unexpected runtime failure. Diagnostics are static. Help and version use plain text; evaluations emit one JSON line. Tests use local synthetic fixtures only. No Windows executable or PowerShell release artifact is produced.
