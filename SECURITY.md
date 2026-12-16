# Security Policy

## Security Architecture & Trust Guarantees

`sierrachart-mcp` is designed for traders and C++ developers running on machines with sensitive trading platforms, broker connections, and API keys. Every default is chosen to minimize blast radius:

1. **Zero Telemetry & Local-First Execution**
   - No analytics, no crash reporting, no cloud proxy, and no Sierra Chart data, study source code, or credentials ever leave your machine.
   - In MCP stdio server mode (`sierrachart-mcp serve`), the server makes **zero outbound network requests** unless you explicitly opt into `allowWebDocs`.
   - Interactive human CLI commands run an optional 24h-cached npm registry version check (skipped in CI, `--json`, and MCP serve mode; disable permanently via `"noUpdateCheck": true` in `config.json` or `SIERRACHART_MCP_NO_UPDATE_CHECK=1`).

2. **Least-Privilege Opt-In Capabilities**
   - Network doc fetching (`fetch_sierra_doc`) and DLL compilation (`build_dll`) are **disabled and hidden** from MCP tool listings by default.
   - Capabilities can only be enabled through your local `config.json` or local environment variables (`SIERRACHART_MCP_ALLOW_WEB=1`, `SIERRACHART_MCP_ALLOW_BUILD_DLL=1`, `SIERRACHART_MCP_ALLOW_DLL_WRITE=1`) - never via MCP tool arguments.
   - `fetch_sierra_doc` only allows strictly validated doc slugs (`[A-Za-z0-9_./-]`) on `www.sierrachart.com/index.php?page=doc/`, rejects HTTP redirects (`redirect: 'error'`), enforces a 1 MB response cap and 12s timeout, and labels returned text as untrusted external content.

3. **File & Compiler Sandbox (3-Layer Defense in Depth)**
   - **Path containment:** Every file access enforces `realpathSync` containment inside `ACS_Source` / `Data` / configured `extraRoots`, rejecting UNC/SMB paths (`\\server\...`), device paths (`\\.\...`), NTFS alternate data streams (`:`), Windows reserved device names (`CON`, `NUL`, etc.), and shell metacharacters both before and after symlink resolution.
   - **No command injection & allowlisted MSVC env disk cache:** MSVC toolchain variables are captured once from `vcvarsall.bat` with zero user-supplied input; only an explicit allowlist of VS/Windows SDK toolchain variables (`INCLUDE`, `LIB`, `LIBPATH`, VS/Windows Kits `PATH` entries, `VC*`/`VS*`/`WindowsSdk*`/`UCRT*`) is persisted to the per-user disk cache (schema v2). Arbitrary shell/IDE environment variables and secrets are never written to disk, `CL`/`_CL_`/`LINK`/`_LINK_` are unconditionally stripped, every cached `cl.exe`, `INCLUDE`, `LIB`, and `PATH` directory is re-verified via `realpathSync` inside the `vswhere`-verified VS install root or Windows Kits before reuse, and `cl.exe` is always executed via `execFile` with `shell: false`.
   - **Anti-exfiltration compiler sandbox:**
     - *Layer 1:* Pre-scans C++ directives (joining `\`-newline continuations and stripping comments) to reject `#import`, `#pragma include_alias`, `#pragma comment(lib/linker, ...)`, `__pragma`/`_Pragma`, non-literal/macro `#include`, drive/root/UNC paths, and `..` escapes in both `""` and `<>`.
     - *Layer 2:* Runs `cl.exe` with both `/showIncludes` and `/sourceDependencies`, resolving every opened file via `realpathSync` against allowed source roots and MSVC/Windows SDK `INCLUDE` directories. Fails closed on missing manifests or timeouts, suppresses all compiler output, and deletes any staged DLL on violation.
     - *Layer 3:* Scans all remaining compiler output for any absolute path outside allowed output directories before returning diagnostics.

4. **Safe Binary Inspection & Account Privacy**
   - `.scid` inspection uses fixed O(1) header/tail seeks and O(log N) binary-searched UTC time-window slices capped at 500,000 scanned records.
   - `.Cht` chartbook inspection is strictly read-only with a 32 MB zlib decompression cap (zip-bomb defense) and returns `confidence: "heuristic"` with explicit `cannot_guarantee` caveats.
   - `inspect_logs(source="trade-activity")` stays strictly inside `TradeActivityLogs\`, enforces strict `YYYY-MM-DD` date validation (no filename probing), caps file reads at 32 MB with bounded rolling record memory, redacts account IDs across `tradeAccount`, filenames, and cross-record notes by default, and exposes only redacted aliases (`acct#1..N`).
   - `inspect_logs(source="crash")` stays strictly inside `CrashReports\`, reads **only** `ExceptionStream` (6) and `ModuleListStream` (4) (`memoryStreamsRead: false` - process memory streams are never read), caps module counts at 4,096, and verifies `.map` PE `TimeDateStamp` equality before attributing symbols.

5. **Supply Chain & Build Hygiene**
   - Zero native C++ addons, zero `postinstall` scripts, and 1 direct runtime dependency (`@modelcontextprotocol/sdk`) checked with `npm audit --omit=dev --audit-level=high` in CI.
   - CI runs `npm ci --ignore-scripts`, pins GitHub Actions to full commit SHAs, and publishes npm releases via OIDC Trusted Publishing with cryptographic provenance (`--provenance`) and `SHA256SUMS.txt` release artifacts.

## Reporting a Vulnerability

If you discover a security issue in `sierrachart-mcp`, **please do not open a public GitHub issue with exploit details**.

Instead, use GitHub's private vulnerability reporting on the repository:
- Go to **Security -> Advisories -> Report a vulnerability** at `https://github.com/TradesTrevor/sierrachart-mcp/security/advisories/new`.

Please include reproduction steps, OS/Node/Sierra versions, and impact. We aim to acknowledge reports within 72 hours and release a fix promptly.
