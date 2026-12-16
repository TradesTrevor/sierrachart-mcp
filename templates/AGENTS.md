# Sierra Chart ACSIL Agent Instructions

This workspace uses **`sierrachart-mcp`** (MCP server + CLI) to inspect the local Sierra Chart `ACS_Source` headers, official studies, and local MSVC compiler.

## Rules for Sierra Chart C++ Work

1. **Batch-verify every ACSIL symbol locally:** Call `lookup_acsil(queries: "SymA,SymB,...")` (or `sierrachart-mcp lookup --queries SymA,SymB --json`) before using any `sc.*` API, struct member, enum, or macro. Do not rely on memory for Sierra 2980+ APIs.
2. **Inspect official examples:** Use `search_sierra_source` and `read_sierra_source` to match Sierra Chart's exact patterns.
3. **Combined lint + MSVC check before handing back:** On Windows, run `compile_check_study` (or `sierrachart-mcp check <file>` - runs 23-rule lint + MSVC `/Zs` in one call) and confirm zero errors. On Linux/macOS, run `lint_study` (`sierrachart-mcp lint <file>`).
4. **Never touch locked DLLs or edit `.Cht` files:** Compile checks default to syntax-only (`/Zs`). Chartbook inspection is strictly read-only.

## Available Core Tools

- `doctor` (`sierrachart-mcp doctor`): Inspect the local Sierra Chart installation(s), App vs SC_DLL_VERSION, t_ChartArrayDataType, header index health, MSVC Build Tools availability, and enabled capabilities.
- `lookup_acsil` (`sierrachart-mcp lookup <query>`): Look up exact declarations, overloads, struct members, enums, typedefs, and macros from the user's local Sierra Chart ACS_Source headers. Supports single query or comma-separated batch queries (up to 12 symbols in one call).
- `search_sierra_source` (`sierrachart-mcp search <query>`): Search across the user's local Sierra Chart headers, 600+ official built-in Studies*.cpp, and example C++ files for real ACSIL idioms and API usage.
- `read_sierra_source` (`sierrachart-mcp read`): Read a bounded slice (<= 200 lines / ~5.6 KB) of a local Sierra Chart header, official study by scsf_ name, or user study file inside allowed roots.
- `lint_study` (`sierrachart-mcp lint <file>`): Run 23 header-adaptive & silent runtime-hazard checks against a Sierra Chart ACSIL C++ study file (bare std::max, removed HMS_TIME/FreeDLL, unqualified HMSToTime, legacy V2 trade stats, future-bar lookahead, unguarded negative index, mutable static state, SCString variadic Format, unguarded alerts/logs, unthrottled UpdateAlways heavy calls, GDI teardown/DPI/ASCII, double narrowing, /GR- RTTI). Supports // sclint-disable and // sclint-disable-next-line.
- `compile_check_study` (`sierrachart-mcp check [file]`): Compile-check a Sierra Chart ACSIL C++ study (or batch via filePaths) using local MSVC cl.exe (/std:c++17 /EHa /GR- /Zs) with allowlisted disk-cached MSVC env, header-backed error suggestions, and combined 23-rule lint by default without touching locked Data\*_64.dll files.
- `inspect_scid` (`sierrachart-mcp scid [path]`): Inspect a Sierra Chart .scid intraday data file in O(1) time (record count, OHLCV, bloat/staleness) or O(log N) binary-search any UTC timestamp window returning aggregated OHLCV/Delta/VWAP bars, or omit filePath to scan Data\ for large/stale .scid files.
- `inspect_chartbook` (`sierrachart-mcp chartbook <file>`): Read-only heuristic inspection of a Sierra Chart .Cht chartbook (32 MB zip-bomb cap) listing detected custom DLLs, scsf_ functions, symbols, and dependency health (missing/stale DLLs where .cpp is newer than _64.dll, plus large/stale .scid files). Never modifies chartbooks.
- `inspect_logs` (`sierrachart-mcp logs --source <src>`): Read-only binary decoder for Sierra Chart TradeActivityLogs\*.data (order submits, fills, rejects, OCO parent links with account IDs redacted by default and SymbolSettings price scaling) and CrashReports\*.dmp minidumps (exception + faulting module/offset + timestamp-verified .map lookup, never reading process memory).
- `diff_acsil_version` (`sierrachart-mcp diff [snapshot]`): Compare the current local Sierra Chart header snapshot against a prior local snapshot captured before a Sierra update, showing added, removed, and changed ACSIL declarations.
