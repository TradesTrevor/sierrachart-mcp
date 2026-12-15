# Contributor Agent Instructions (`sierrachart-mcp`)

This file is for AI coding agents working **on the `sierrachart-mcp` codebase itself**. (For instructions to drop into your *Sierra Chart study* repo, see `templates/AGENTS.md` or run `sierrachart-mcp export-rules .`. Note: `.claude/skills/acsil-dev/SKILL.md` is the user-facing ACSIL skill shipped in this repository for Sierra Chart study development, not for editing the TypeScript MCP server.)

## Project Layout

- `src/core/registry.ts`: Single source of truth for MCP tools, schemas, resources, prompts, and `PACKAGE_VERSION`.
- `src/core/`: Local indexers (`headers.ts`, `studies.ts`, `snapshots.ts`), linter (`lint.ts`), 3-layer sandboxed MSVC runner (`compile.ts`), binary inspectors (`scid.ts`), path sandbox (`paths.ts`), opt-in docs (`docs.ts`), and guides (`guides.ts`).
- `src/mcp/server.ts`: MCP stdio transport server (always redirects `console.*` to stderr before connecting).
- `src/cli/`: `init.ts`, `bundle.ts`, `export-rules.ts`.
- `scripts/generate-docs.ts`: Regenerates `README.md` tool tables, `llms.txt`, `skills/`, `.claude/skills/`, and `templates/` from `registry.ts`.
- `test/`: Vitest unit, security, and live MCP stdio tests using synthetic fixtures in `test/helpers/mock-sierra.ts`.

## Required Verification Before Any Commit

```bash
npm run generate-docs   # if registry.ts, guides, or export-rules changed
npm run check           # typecheck + build + vitest + check-docs + check-pack
```

## Non-Negotiable Rules

1. Never commit any Sierra Chart copyrighted headers, `.cpp` studies, `.scid`, or `.Cht` files.
2. Keep MCP schemas strictly flat (`type: "object"`, `additionalProperties: false`, no `oneOf`/`anyOf`/`allOf`/`$ref`).
3. Keep `fetch_sierra_doc` and `build_dll` opt-in via local config/env only, never via tool arguments.
4. Preserve all 3 security layers in `src/core/compile.ts` (directive pre-scan, `/showIncludes` + `/sourceDependencies` fail-closed check, Layer 3 output path filter).
