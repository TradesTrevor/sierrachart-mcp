# Changelog

All notable changes to `sierrachart-mcp` are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-15

### Added
- **Local ACSIL Header & Study Indexers:** Parses all 14 official Sierra Chart headers (`VersionNumber.txt`, `SC_DLL_VERSION`, `t_ChartArrayDataType`, multi-line `SCDLLCALL*` function pointers, structs, enums, typedefs, `DEPRECATED` tags, `#define`s) with SHA-256 cache invalidation, parser self-check (`degraded` flag), and 600+ official `Studies*.cpp` + example file indexing.
- **MCP Stdio Server & JSON CLI:** 9 core read-only tools (`doctor`, `lookup_acsil`, `search_sierra_source`, `read_sierra_source`, `lint_study`, `compile_check_study`, `inspect_scid`, `inspect_chartbook`, `diff_acsil_version`), 2 opt-in tools (`fetch_sierra_doc`, `build_dll`), 3 resources (`sierra://pitfalls`, `sierra://templates`, `sierra://env`), and 3 guided prompts (`new-study`, `debug-compile-error`, `review-study`).
- **16 Header-Adaptive ACSIL Lint Rules:** Catches bare `std::max`/`std::min`, removed `HMS_TIME` and `sc.FreeDLL`, unqualified `HMSToTime`, legacy `s_ACSTradeStatistics` fields on V2 `n_ACSIL::s_TradeStatistics`, missing `MaintainTradeStatisticsAndTradesData = 1`, `GetBarHasClosedStatus(ArraySize - 1)`, GDI teardown/loop/non-ASCII issues, persistent pointer leaks, VAP-vs-TPO confusion, `double` array `float*` narrowing, `/GR-` RTTI errors, literal-0 chart refs, and blocking UI-thread calls.
- **3-Layer Sandboxed Local MSVC Compile Checker:** Discovers Visual Studio / Build Tools via `vswhere.exe`, runs `cl.exe /std:c++17 /EHa /GR- /Zs` with `shell: false`, and verifies opened headers via `/showIncludes` + `/sourceDependencies` (failing closed on missing manifests or timeouts).
- **Universal Agent Onboarding:** `init` (preview-first auto-config for Claude Desktop, Claude Code, Cursor, Windsurf, VS Code Copilot, Codex CLI, and Antigravity), `export-rules` (non-destructive `AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `.cursor/rules/sierrachart.mdc`), `bundle` (web-chat `SIERRA_CONTEXT.md`), and `llms.txt`.
- **Reproducible 45-Study 3-Arm Benchmark Suite:** 15 realistic Sierra Chart 2985 tasks x 3 arms (45 studies total), automated MSVC + linter + Fisher exact test grader (`benchmarks/grade.ts`), and committed run artifacts (`benchmarks/runs/2026-12-15-v2/`).
- **CI & $0/month Release Automation:** Cross-platform CI (`ubuntu-latest`, `windows-latest`, Node 20/22), weekly Sierra Chart `Whats_New.php` watcher, and split least-privilege OIDC Trusted Publishing release workflow.
