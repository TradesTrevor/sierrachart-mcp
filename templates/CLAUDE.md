# Sierra Chart ACSIL Agent Instructions

This workspace uses **`sierrachart-mcp`** (MCP server + CLI) to inspect the local Sierra Chart `ACS_Source` headers, official studies, and local MSVC compiler.

## Rules for Sierra Chart C++ Work

1. **Verify every ACSIL symbol locally:** Call `lookup_acsil` (or run `sierrachart-mcp lookup <symbol> --json`) before using any `sc.*` API, struct member, enum, or macro. Do not rely on memory for Sierra 2980+ APIs.
2. **Inspect official examples:** Use `search_sierra_source` and `read_sierra_source` to match Sierra Chart's exact patterns.
3. **Lint + MSVC check before handing back:** Always run `lint_study` and `compile_check_study` (or `sierrachart-mcp lint <file>` + `sierrachart-mcp check <file>`) and confirm zero errors.
4. **Never touch locked DLLs or edit `.Cht` files:** Compile checks default to syntax-only (`/Zs`). Chartbook inspection is strictly read-only.

## Available Core Tools

- `doctor` (`sierrachart-mcp doctor`): Inspect the local Sierra Chart installation(s), App vs SC_DLL_VERSION, t_ChartArrayDataType, header index health, MSVC Build Tools availability, and enabled capabilities.
- `lookup_acsil` (`sierrachart-mcp lookup <query>`): Look up exact declarations, overloads, struct members, enums, typedefs, and macros from the user's local Sierra Chart ACS_Source headers.
- `search_sierra_source` (`sierrachart-mcp search <query>`): Search across the user's local Sierra Chart headers, 600+ official built-in Studies*.cpp, and example C++ files for real ACSIL idioms and API usage.
- `read_sierra_source` (`sierrachart-mcp read`): Read a bounded slice (<= 200 lines / ~5.6 KB) of a local Sierra Chart header, official study by scsf_ name, or user study file inside allowed roots.
- `lint_study` (`sierrachart-mcp lint <file>`): Run 16 header-adaptive static checks against a Sierra Chart ACSIL C++ study file (bare std::max, removed HMS_TIME/FreeDLL, unqualified HMSToTime, legacy V2 trade stats, GDI teardown/DPI/ASCII, double array narrowing, /GR- RTTI, BHCS bug, persistent pointer leaks).
- `compile_check_study` (`sierrachart-mcp check <file>`): Compile-check a Sierra Chart ACSIL C++ study using local MSVC cl.exe (/std:c++17 /EHa /GR- /I ACS_Source) in safe syntax-only (/Zs, default) or temp object (/c) mode without touching locked Data\*_64.dll files.
- `inspect_scid` (`sierrachart-mcp scid [path]`): Inspect a Sierra Chart .scid intraday data file in O(1) time (record count, first/last timestamp, OHLCV, bloat/staleness warnings) or scan the Sierra Data directory for large/stale .scid files.
- `inspect_chartbook` (`sierrachart-mcp chartbook <file>`): Read-only heuristic inspection of a Sierra Chart .Cht chartbook (decompressed with 32 MB zip-bomb cap) listing detected custom DLLs, scsf_ functions, and symbol strings. Never modifies chartbooks.
- `diff_acsil_version` (`sierrachart-mcp diff [snapshot]`): Compare the current local Sierra Chart header snapshot against a prior local snapshot captured before a Sierra update, showing added, removed, and changed ACSIL declarations.
