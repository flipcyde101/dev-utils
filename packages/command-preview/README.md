# Command Preview

Analyze a documented safe subset of literal arguments and simple globs with caller-supplied candidates. Report unsupported substitutions, pipes and redirections as unknown and never execute the command.

Use Node 24. Run `node cli.mjs command-preview --input examples/command-preview.json --json`.

Input contract `{command,shell,cwd,candidatePaths:[string]}`

Run `node --test` for the package checks.
