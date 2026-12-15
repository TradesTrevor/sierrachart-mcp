# Contributing to `sierrachart-mcp`

Contributions, bug reports, new header-adaptive lint rules, and benchmark tasks are welcome.

## Non-Negotiable Legal Hygiene Rule

`sierrachart-mcp` is an independent, MIT-licensed community project and is not affiliated with Sierra Chart.

- **Never commit** any Sierra Chart `.h`, `.cpp`, `.scid`, `.Cht`, DLL, or copied documentation text into this repository.
- All unit and integration tests must use **100% synthetic mock fixtures** (see `test/helpers/mock-sierra.ts`).
- `npm run check-pack` runs in CI to enforce that no forbidden extensions or Sierra copyright banners can ever enter the npm tarball.

## Local Development Setup

Requirements: Node.js `>= 20` (and optionally Windows + Sierra Chart + MSVC Build Tools for local `cl.exe` integration tests).

```bash
git clone https://github.com/TradesTrevor/sierrachart-mcp.git
cd sierrachart-mcp
npm ci
npm run check
```

`npm run check` runs all 5 verification gates:
1. `npm run typecheck` (`tsc --noEmit` across `src/`, `scripts/`, `test/`, and `benchmarks/`)
2. `npm run build` (`esbuild` single-file ESM bundle -> `dist/cli.js`)
3. `npm test` (Vitest unit, security, and live MCP stdio protocol suite)
4. `npm run check-docs` (verifies `README.md`, `llms.txt`, `skills/`, `.claude/skills/`, and `templates/` match `src/core/registry.ts` with zero drift)
5. `npm run check-pack` (verifies `npm pack --dry-run` contains only clean MIT files)

## Updating Tools, Schemas, or Docs

`src/core/registry.ts` is the single source of truth for all MCP tools, resources, prompts, and CLI mappings. After modifying tool definitions or descriptions, run:

```bash
npm run generate-docs
npm run check
```

## Adding Header-Adaptive Lint Rules

New rules in `src/core/lint.ts` should:
1. Query `HeaderIndex` facts (e.g., `index.defines`, `index.structs`, `index.chartArrayDataType`) instead of hardcoding Sierra build number tables.
2. Operate on comment-stripped lines (`stripCommentsLine`) so comments and string literals cannot cause false positives or false negatives.
3. Include both positive and negative test cases in `test/lint.test.ts`.
