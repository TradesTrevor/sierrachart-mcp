---
name: acsil-dev
description: Build, review, and debug Sierra Chart ACSIL C++ studies using the user's exact local Sierra Chart headers, 600+ official studies, header-adaptive linter, and local MSVC compile checker via sierrachart-mcp.
---

# Sierra Chart ACSIL Development (`sierrachart-mcp`)

Use this skill whenever writing, editing, reviewing, or debugging Sierra Chart ACSIL C++ studies (`scsf_*`, `sierrachart.h`, `.scid`, `.Cht`).

## Mandatory Workflow

1. **Check the user's exact local build first:** Call `doctor` (or read `sierra://env`) to confirm Sierra Chart App Version, `SC_DLL_VERSION`, and `t_ChartArrayDataType` (`double` on 2980+).
2. **Never guess ACSIL signatures or struct fields:** Before calling any `sc.*` method, struct, enum, or macro, call `lookup_acsil`.
3. **Follow official Sierra idioms:** Call `search_sierra_source` and `read_sierra_source` to inspect how Sierra's own `Studies*.cpp` and example files implement GDI, Market Profile/TPO, order entry, or cross-chart APIs.
4. **Always lint and compile-check before finishing:** Run `lint_study` and `compile_check_study` (`mode: "syntax"`) on the modified `.cpp` file and resolve every error and warning.

## High-Value ACSIL 2980+ Rules

- Wrap `(std::max)(a, b)` and `(std::min)(a, b)` in parentheses (`scstructures.h` pulls in `<windows.h>` min/max macros).
- Use `SCDateTime::HMSToTime(h, m, s)` instead of the removed `HMS_TIME` macro.
- Use `double` / `t_ChartArrayDataType` for prices and `sc.PriceValueToTicks(p)` for integer tick keys.
- When calling `GetTradeStatisticsForSymbolV2`, set `sc.MaintainTradeStatisticsAndTradesData = 1;` in `sc.SetDefaults` and use `n_ACSIL::s_TradeStatistics` fields (`TotalFlatToFlatTrades`, `WinningTrades`, `LosingTrades`).
- Always clear `sc.p_GDIFunction = nullptr;` and `delete` any `SetPersistentPointer` heap state on `sc.LastCallToFunction` / `sc.HideStudy`.
- Use pure ASCII inside `s_UseTool::Text` and GDI `DrawTextAt` strings.
- Never use `dynamic_cast` or `typeid` (Sierra compiles with `/GR-`).

## Core Tools

- `doctor` (`sierrachart-mcp doctor`): Inspect the local Sierra Chart installation(s), App vs SC_DLL_VERSION, t_ChartArrayDataType, header index health, MSVC Build Tools availability, and enabled capabilities.
- `lookup_acsil` (`sierrachart-mcp lookup <query>`): Look up exact declarations, overloads, struct members, enums, typedefs, and macros from the user's local Sierra Chart ACS_Source headers.
- `search_sierra_source` (`sierrachart-mcp search <query>`): Search across the user's local Sierra Chart headers, 600+ official built-in Studies*.cpp, and example C++ files for real ACSIL idioms and API usage.
- `read_sierra_source` (`sierrachart-mcp read`): Read a bounded slice (<= 200 lines / ~5.6 KB) of a local Sierra Chart header, official study by scsf_ name, or user study file inside allowed roots.
- `lint_study` (`sierrachart-mcp lint <file>`): Run 16 header-adaptive static checks against a Sierra Chart ACSIL C++ study file (bare std::max, removed HMS_TIME/FreeDLL, unqualified HMSToTime, legacy V2 trade stats, GDI teardown/DPI/ASCII, double array narrowing, /GR- RTTI, BHCS bug, persistent pointer leaks).
- `compile_check_study` (`sierrachart-mcp check <file>`): Compile-check a Sierra Chart ACSIL C++ study using local MSVC cl.exe (/std:c++17 /EHa /GR- /I ACS_Source) in safe syntax-only (/Zs, default) or temp object (/c) mode without touching locked Data\*_64.dll files.
- `inspect_scid` (`sierrachart-mcp scid [path]`): Inspect a Sierra Chart .scid intraday data file in O(1) time (record count, first/last timestamp, OHLCV, bloat/staleness warnings) or scan the Sierra Data directory for large/stale .scid files.
- `inspect_chartbook` (`sierrachart-mcp chartbook <file>`): Read-only heuristic inspection of a Sierra Chart .Cht chartbook (decompressed with 32 MB zip-bomb cap) listing detected custom DLLs, scsf_ functions, and symbol strings. Never modifies chartbooks.
- `diff_acsil_version` (`sierrachart-mcp diff [snapshot]`): Compare the current local Sierra Chart header snapshot against a prior local snapshot captured before a Sierra update, showing added, removed, and changed ACSIL declarations.
