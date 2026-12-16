# sierrachart-mcp

[![CI](https://github.com/TradesTrevor/sierrachart-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/TradesTrevor/sierrachart-mcp/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/sierrachart-mcp.svg)](https://www.npmjs.com/package/sierrachart-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)
[![Zero Telemetry](https://img.shields.io/badge/telemetry-none-success.svg)](SECURITY.md)

Local, version-exact **MCP server, CLI, static linter, and MSVC compile checker** for **Sierra Chart ACSIL C++** development. Built to work across **every AI coding agent** (Claude Code, Claude Desktop, Cursor, Windsurf, VS Code Copilot, Codex CLI, Antigravity, and web chat LLMs) at **$0/month**.

Instead of guessing from stale pre-2980 training data or grepping megabytes of raw C++ headers every session, `sierrachart-mcp` indexes **your exact local `ACS_Source` headers and 600+ official Sierra studies**, runs 23 header-adaptive & silent runtime-hazard checks, verifies C++ syntax with allowlisted disk-cached MSVC + header-backed fix hints, and decodes Sierra's binary `.scid`, `.Cht`, `TradeActivityLogs`, and `CrashReports` files locally.

> **For AI Agents & Crawlers:** See [`llms.txt`](llms.txt) for a concise machine-readable overview, or [`skills/acsil-dev/SKILL.md`](skills/acsil-dev/SKILL.md) for the portable Agent Skill.

---

## Why `sierrachart-mcp` vs. Just Pointing an Agent at `ACS_Source`?

| Dimension | Pointing an Agent at `ACS_Source` | With `sierrachart-mcp` |
|---|---|---|
| **Lookup speed & token cost** | Agent greps/reads multi-MB headers (`sierrachart.h` 4.5k lines, `scstructures.h` 4.1k lines, `Studies*.cpp` 2.1 MB), burning context & turns | **Batched cached lookup** (`lookup_acsil --queries "A,B,C"`) resolves up to 12 exact signatures in 1 call (~536 ms for 8 symbols via CLI; -87% calls & -37% payload in MCP) |
| **Compile checking** | Agent has to locate `vswhere`/`vcvarsall.bat`, get Windows quoting right, and match Sierra's `/GR- /EHa /D _WINDLL` flags every new thread | **One-call `/Zs` syntax check + 23-rule lint** (`compile_check_study`, ~1.48s warm with allowlisted disk-cached MSVC env) + exact header-backed error suggestions |
| **Silent runtime bugs (that still compile)** | `cl.exe /W3` catches **0 / 18 (0% errors, 0% warnings)** on 18 synthetic runtime-bug studies | **23 automatic rules** catch lookahead `[sc.Index + k]`, unguarded `sc.Index - N`, mutable `static` multi-chart state, per-function `SCString` variadic `Format` crashes, unguarded alerts/logs, unthrottled `UpdateAlways` heavy calls, `MaintainTradeStatisticsAndTradesData`, and GDI teardown (**18/18 recall on synthetic seeds, 0 new-rule errors / 7 warnings across 69k lines of official Sierra `ACS_Source`**) |
| **Sierra binary files & logs** | Raw grep cannot read binary `.scid`, `.Cht`, `TradeActivityLogs/*.data`, or `.dmp` crash dumps | **O(log N) `.scid` binary-search slicing** (493 ms on a 4.36 GB file, auto `SymbolSettings` price scaling), **stale/missing DLL `.Cht` audit**, **redacted `TradeActivityLogs` TLV decoding**, and **zero-memory-read `.dmp` crash triage** |
| **Sierra Chart updates** | Agent has no idea what changed between builds | Auto-reindexes by header SHA-256 + **`diff_acsil_version`** shows every added, removed, or changed API |
| **Works across all tools** | Full-shell IDE agents only | Works in **Claude Desktop, Claude Code, Cursor, Windsurf, VS Code Copilot, Codex CLI, Antigravity**, plus **`bundle`** for web chats |

---

## What Happens When Sierra Chart Updates?

1. **Always up to date automatically:** The moment you update Sierra Chart locally, `sierrachart-mcp` detects the new header hash and re-indexes your local `ACS_Source` files, so your AI immediately writes code for the **new** build.
2. **Instant breaking-change diff (`diff_acsil_version`):** One command lists every Sierra method, struct field, typedef (such as `t_ChartArrayDataType`), or macro added, removed, or changed since your prior version.
3. **Catch broken studies in ~1 second:** Run `sierrachart-mcp lint <study.cpp>` and `sierrachart-mcp check <study.cpp>` right after updating Sierra Chart to find broken calls or new narrowing warnings before restarting Sierra or hitting Remote Build failures.
4. **Weekly upstream release alerts:** A free GitHub Actions workflow checks Sierra Chart's `Whats_New.php` every Monday and opens a triage issue whenever a new build ships.

**Recommended 3-command check right after updating Sierra Chart:**

```bash
sierrachart-mcp doctor            # Re-indexes new headers & confirms parser health
sierrachart-mcp diff              # Lists added, removed, or changed ACSIL APIs
sierrachart-mcp check MyStudy.cpp # Runs MSVC + 23-rule runtime lint in one call
```

---

## Reproducible 45-Study 3-Arm Benchmark

<!-- BENCHMARK:RESULTS:START -->
Tested on **Sierra Chart 2985** (`SC_DLL_VERSION 2969`, `t_ChartArrayDataType = double`) with **MSVC 2022 (`cl.exe /std:c++17 /EHa /GR- /W3 /Zs`)** across **15 realistic trader-phrased ACSIL tasks x 3 arms (45 standalone studies)** using **Gemini 4 Neon** in isolated Antigravity sessions (see [`benchmarks/tasks-v2.json`](benchmarks/tasks-v2.json), [`benchmarks/grade.ts`](benchmarks/grade.ts), [`benchmarks/runs/2026-12-15-v2/`](benchmarks/runs/2026-12-15-v2/), and [`benchmarks/results/2026-12-15-v2.md`](benchmarks/results/2026-12-15-v2.md)):

| Metric | Arm A: Baseline (No Headers / Compiler) | Arm B: Raw `ACS_Source` + `cl.exe` (No MCP) | Arm C: With `sierrachart-mcp` |
|---|---:|---:|---:|
| **MSVC Compile Pass Rate** | 9 / 15 (**60%**) | 15 / 15 (**100%**) | 15 / 15 (**100%**) |
| **Zero-Warning Clean Compile (`/W3`)** | 5 / 15 (**33%**) | 15 / 15 (**100%**) | 15 / 15 (**100%**) |
| **Full Pass (Compile + 0 Lint Errors + API Checks)** | 9 / 15 (**60%**) | 15 / 15 (**100%**) | 15 / 15 (**100%**) |
| **Total MSVC Errors / Warnings** | 17 err / 16 warn | **0 / 0** | **0 / 0** |

*Arm A vs. Arm C is statistically significant: two-sided Fisher's exact test `p = 0.0169` (compile pass) and `p = 0.0002` (zero-warning clean compile). Arms B and C iterate with compiler feedback; Arm A is one-shot.*

**Key honest takeaways from all 45 studies:**
- **Vs. Baseline (web chats & unconfigured agents):** 6 of 15 baseline studies failed to compile (`s_ACSTradeStatistics` vs `n_ACSIL::s_TradeStatistics`, unqualified `HMSToTime`, removed `sc.FreeDLL`, hallucinated `DRAWSTYLE_HORIZONTAL_LINE`) and 4 more emitted `C4244` double-to-float truncation warnings. Both local-header arms hit **15/15 (100%)** with zero errors and zero warnings.
- **Vs. Raw `ACS_Source` + `cl.exe` (full-shell power-user agent):** A strong full-shell coding agent manually grepping `ACS_Source` and calling `vcvarsall.bat` + `cl.exe` achieved the same 100% compile quality (and ran slightly faster per study than invoking v0.1.0 CLI as fresh subprocesses). `sierrachart-mcp`'s advantage is bringing that 100% compile/lint workflow with **zero setup** to **every client** (including non-shell hosts like Claude Desktop and web chats via `bundle`), wrapped in a **3-layer compiler sandbox**, plus Sierra version diffs (`diff_acsil_version`), 23-rule header-adaptive & silent runtime-hazard linting, and binary `.scid`/`.Cht`/log/crash inspection.
- All 45 generated `.cpp` files are committed under [`benchmarks/runs/2026-12-15-v2/`](benchmarks/runs/2026-12-15-v2/) so anyone with Sierra Chart + MSVC can reproduce grading locally:

```bash
npx tsx benchmarks/grade.ts benchmarks/runs/2026-12-15-v2 benchmarks/tasks-v2.json
```

### v0.2.0 Runtime-Hazard & Speed Benchmarks

See full methodology and CLI-vs-MCP notes in [`benchmarks/results/2026-12-15-v02.md`](benchmarks/results/2026-12-15-v02.md):

| Benchmark | Before (v0.1.0 / `cl.exe`) | After (v0.2.0) | Result |
|---|---:|---:|---|
| **Silent Runtime-Hazard Recall** (18 synthetic seeded studies, 0 MSVC errors & 0 warnings) | 0 / 18 (`cl.exe /W3`: 0% err, 0% warn) | **18 / 18 (100%)** | Catches silent bugs `cl.exe` never flags |
| **Real-Code Precision Check** (15 clean benchmark studies + 17 official `ACS_Source` files / 69k lines, 6 new rules) | n/a | **0 / 15** clean hits; **0 err / 7 warn** on 69k official lines | Low-noise on real Sierra C++ |
| **8-Symbol ACSIL Lookup (CLI)** | 3,258 ms (8 CLI calls, 23.4 KB) | **536 ms (1 batch CLI call, 14.8 KB)** | **6.08x faster in CLI**, -87% calls, -37% bytes |
| **Compile Check + Lint (1 study, CLI cold -> warm)** | 6,771 ms (2 CLI calls, cold env) | **1,479 ms (1 warm combined call)** | **4.58x faster** (saves 5.29s on cold start) |
| **4.36 GB `.scid` Binary-Search (`--start`) 5m Slice + VWAP** | Not supported | **493 ms** (236k recs -> 25 bars) | O(log N) binary search |
| **Binary `TradeActivityLogs` / `CrashReports` Triage** | Not supported | **502 ms / 440 ms** | Redacted + scaled TLV & header-only MDMP |
<!-- BENCHMARK:RESULTS:END -->

---

## Quick Start

### 1. Install & Configure Your AI Clients

```bash
npm install -g sierrachart-mcp
sierrachart-mcp init            # Preview detected Sierra installs, MSVC, and AI clients
sierrachart-mcp init --yes      # Apply config to all detected clients (or --client cursor,claude-code)
```

`init` automatically:
1. Finds your local Sierra Chart install(s) (`C:\SierraChart`, `D:\SierraChart`, Wine/CrossOver, or `--sierra-dir`).
2. Checks local MSVC Build Tools via `vswhere.exe`.
3. Preserves original `.bak` backups and atomically writes absolute `node` + `dist/cli.js` paths (avoiding Windows `npx.cmd` & PATH failures; uses `claude mcp add` for Claude Code when available).
4. Indexes your local headers and runs a live `doctor` health check.

### 2. Teach Agents in Your Study Repo to Use `sierrachart-mcp`

```bash
sierrachart-mcp export-rules .
```

Non-destructively inserts marked sections into `AGENTS.md` / `CLAUDE.md` (never overwriting your existing rules) and writes `skills/acsil-dev/SKILL.md`, `.claude/skills/acsil-dev/SKILL.md`, and `.cursor/rules/sierrachart.mdc`.

### 3. Supported AI Clients & Non-MCP Workflows

| Client / Workflow | How It Connects |
|---|---|
| **Claude Code** | `sierrachart-mcp init --client claude-code` (uses `claude mcp add -s user`) + `.claude/skills/acsil-dev/SKILL.md` |
| **Claude Desktop** | `sierrachart-mcp init --client claude-desktop` (`claude_desktop_config.json`) |
| **Cursor** | `sierrachart-mcp init --client cursor` (`~/.cursor/mcp.json`) + `.cursor/rules/sierrachart.mdc` |
| **Windsurf** | `sierrachart-mcp init --client windsurf` (`~/.codeium/windsurf/mcp_config.json`) |
| **VS Code Copilot** | `sierrachart-mcp init --client vscode` (`mcp.json` using `"servers"` schema) |
| **Codex CLI** | `sierrachart-mcp init --client codex` (`~/.codex/config.toml`) + `AGENTS.md` |
| **Antigravity** | `sierrachart-mcp init --client antigravity` (`~/.gemini/antigravity/mcp_config.json`) |
| **ChatGPT / Claude.ai / Gemini Web** | `sierrachart-mcp bundle MyStudy.cpp --out SIERRA_CONTEXT.md` (paste exact local declarations + lint findings) |
| **Terminal Scripts & Other Agents** | Any command with `--json` (`sierrachart-mcp lookup`, `lint`, `check`, `scid`, `diff`) |

---

## Tools, Resources & Prompts

<!-- GENERATED:TOOLS:START -->
| MCP Tool | CLI Equivalent | Mode | What It Does |
|---|---|---|---|
| `doctor` | `sierrachart-mcp doctor` | Core (always on) | Inspect the local Sierra Chart installation(s), App vs SC_DLL_VERSION, t_ChartArrayDataType, header index health, MSVC Build Tools availability, and enabled capabilities. |
| `lookup_acsil` | `sierrachart-mcp lookup <query>` | Core (always on) | Look up exact declarations, overloads, struct members, enums, typedefs, and macros from the user's local Sierra Chart ACS_Source headers. Supports single query or comma-separated batch queries (up to 12 symbols in one call). |
| `search_sierra_source` | `sierrachart-mcp search <query>` | Core (always on) | Search across the user's local Sierra Chart headers, 600+ official built-in Studies*.cpp, and example C++ files for real ACSIL idioms and API usage. |
| `read_sierra_source` | `sierrachart-mcp read` | Core (always on) | Read a bounded slice (<= 200 lines / ~5.6 KB) of a local Sierra Chart header, official study by scsf_ name, or user study file inside allowed roots. |
| `lint_study` | `sierrachart-mcp lint <file>` | Core (always on) | Run 23 header-adaptive & silent runtime-hazard checks against a Sierra Chart ACSIL C++ study file (bare std::max, removed HMS_TIME/FreeDLL, unqualified HMSToTime, legacy V2 trade stats, future-bar lookahead, unguarded negative index, mutable static state, SCString variadic Format, unguarded alerts/logs, unthrottled UpdateAlways heavy calls, GDI teardown/DPI/ASCII, double narrowing, /GR- RTTI). Supports // sclint-disable and // sclint-disable-next-line. |
| `compile_check_study` | `sierrachart-mcp check [file]` | Core (always on) | Compile-check a Sierra Chart ACSIL C++ study (or batch via filePaths) using local MSVC cl.exe (/std:c++17 /EHa /GR- /Zs) with allowlisted disk-cached MSVC env, header-backed error suggestions, and combined 23-rule lint by default without touching locked Data\*_64.dll files. |
| `inspect_scid` | `sierrachart-mcp scid [path]` | Core (always on) | Inspect a Sierra Chart .scid intraday data file in O(1) time (record count, OHLCV, bloat/staleness) or O(log N) binary-search any UTC timestamp window returning aggregated OHLCV/Delta/VWAP bars, or omit filePath to scan Data\ for large/stale .scid files. |
| `inspect_chartbook` | `sierrachart-mcp chartbook <file>` | Core (always on) | Read-only heuristic inspection of a Sierra Chart .Cht chartbook (32 MB zip-bomb cap) listing detected custom DLLs, scsf_ functions, symbols, and dependency health (missing/stale DLLs where .cpp is newer than _64.dll, plus large/stale .scid files). Never modifies chartbooks. |
| `inspect_logs` | `sierrachart-mcp logs --source <src>` | Core (always on) | Read-only binary decoder for Sierra Chart TradeActivityLogs\*.data (order submits, fills, rejects, OCO parent links with account IDs redacted by default and SymbolSettings price scaling) and CrashReports\*.dmp minidumps (exception + faulting module/offset + timestamp-verified .map lookup, never reading process memory). |
| `diff_acsil_version` | `sierrachart-mcp diff [snapshot]` | Core (always on) | Compare the current local Sierra Chart header snapshot against a prior local snapshot captured before a Sierra update, showing added, removed, and changed ACSIL declarations. |
| `fetch_sierra_doc` | `sierrachart-mcp doc <slug>` | Opt-in (`allowWebDocs`) | Opt-in: Fetch a specific documentation page from sierrachart.com/index.php?page=doc/<slug> (24h cached, 1 MB cap, no redirects). Enabled only via local config/env. |
| `build_dll` | `sierrachart-mcp build-dll <file>` | Opt-in (`allowBuildDll`) | Opt-in: Compile a study into a 64-bit DLL using local MSVC. Writes to a staging folder by default; writes to Sierra Data\ only when allowDllWrite is also enabled. |

### Resources

| URI | Description |
|---|---|
| `sierra://pitfalls` | High-signal reference of real ACSIL compile/runtime traps (min/max macros, double arrays, V2 trade stats, GDI DPI/teardown, replay safety, TPO vs VAP). |
| `sierra://templates` | Compile-verified starter templates for subgraph studies, teardown-safe GDI HUDs, and account-level guardrails. |
| `sierra://env` | Detected Sierra Chart version, SC_DLL_VERSION, t_ChartArrayDataType, header hash, and MSVC availability. |

### Prompts

| Prompt | Description |
|---|---|
| `new-study` | Guided workflow to design, verify signatures, write, lint, and MSVC compile-check a new Sierra Chart ACSIL C++ study. |
| `debug-compile-error` | Diagnose and fix an ACSIL C++ compile error or Sierra Chart runtime bug using exact local headers and MSVC output. |
| `review-study` | Audit an existing Sierra Chart study for 2980+ double-array safety, Replay lookahead, GDI teardown/DPI bugs, and performance. |
<!-- GENERATED:TOOLS:END -->

---

## Security & Trust Model

Read the full threat model and vulnerability disclosure policy in [`SECURITY.md`](SECURITY.md):

- **Zero telemetry & local-first:** No cloud proxy, no analytics, and zero outbound requests in MCP stdio mode unless you opt into `allowWebDocs`. (Interactive CLI commands perform an optional 24h-cached npm version check; disable via `SIERRACHART_MCP_NO_UPDATE_CHECK=1` or `"noUpdateCheck": true`.)
- **Least-privilege opt-ins:** `fetch_sierra_doc` and `build_dll` are **disabled and hidden** unless explicitly enabled in your local `config.json` or environment variables.
- **3-layer compiler sandbox:** Path containment before and after `realpathSync` (blocking UNC/SMB, ADS, reserved device names, shell metacharacters), `execFile` with `shell: false`, directive pre-scan, `/showIncludes` + `/sourceDependencies` fail-closed verification, and Layer 3 output path filtering.
- **Supply-chain hygiene:** Zero native addons, zero `postinstall` scripts, 1 direct runtime dependency (`@modelcontextprotocol/sdk`), SHA-pinned GitHub Actions, `npm ci --ignore-scripts`, `npm audit --omit=dev --audit-level=high` in CI, and OIDC Trusted Publishing with cryptographic provenance.
- **Safe binary inspection:** O(1) `.scid` seeks and strictly read-only `.Cht` inspection with a 32 MB zlib zip-bomb cap and explicit `confidence: "heuristic"` disclaimers.

---

## Configuration

Optional local config file at `%LOCALAPPDATA%\sierrachart-mcp\config.json` (Windows) or `~/.cache/sierrachart-mcp/config.json` (macOS/Linux):

```json
{
  "sierraDir": "C:\\SierraChart",
  "extraRoots": ["C:\\Users\\You\\projects\\my-studies"],
  "allowWebDocs": false,
  "allowBuildDll": false,
  "allowDllWrite": false,
  "noUpdateCheck": false
}
```

---

## Documentation & Community

- [`llms.txt`](llms.txt) - Compact machine-readable repo index for AI agents
- [`SECURITY.md`](SECURITY.md) - Threat model, sandbox guarantees, and private vulnerability reporting
- [`CONTRIBUTING.md`](CONTRIBUTING.md) - Development workflow, legal hygiene guardrails, and adding lint rules
- [`CHANGELOG.md`](CHANGELOG.md) - Version history

---

## Independent Project & Legal Notice

`sierrachart-mcp` is an independent, community-maintained open-source project under the **MIT License**. It is **not affiliated with, endorsed by, or sponsored by Sierra Chart**.

This repository and npm package ship **zero Sierra Chart headers, source files, binaries, or documentation excerpts**. All ACSIL declarations and official study examples are read strictly at runtime from the user's own lawfully installed copy of Sierra Chart.
