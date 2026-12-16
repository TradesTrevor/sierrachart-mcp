import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assembleSafeCompilerEnv,
  compileCheckStudy,
  discoverMsvcToolchain,
  extractAllowlistedMsvcEnv,
  findDisallowedPathsInOutput,
  findDisallowedSourceDependencies,
  scanUnsafeDirectives,
  tryLoadMsvcEnvDiskCache,
} from '../src/core/compile.js'
import { validateDocSlug } from '../src/core/docs.js'
import { isUnsafeWindowsPath, readFileSafe, validateAndResolvePath } from '../src/core/paths.js'

describe('path & compiler security hardening', () => {
  it('rejects UNC, device paths, reserved Windows names, and NTFS ADS', () => {
    expect(isUnsafeWindowsPath('\\\\server\\share\\study.cpp')).toMatch(/UNC/)
    expect(isUnsafeWindowsPath('\\\\.\\PhysicalDrive0')).toMatch(/UNC/)
    if (process.platform === 'win32') {
      expect(isUnsafeWindowsPath('C:\\SierraChart\\ACS_Source\\CON.cpp')).toMatch(/Reserved/)
      expect(isUnsafeWindowsPath('C:\\SierraChart\\ACS_Source\\NUL')).toMatch(/Reserved/)
      expect(isUnsafeWindowsPath('C:\\SierraChart\\ACS_Source\\study.cpp:secret')).toMatch(/alternate data stream/)
    }
    expect(isUnsafeWindowsPath('C:\\SierraChart\\ACS_Source\\study.cpp')).toBeNull()
  })

  it('enforces allowedRoots containment and extension allowlists', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-path-'))
    const allowed = path.join(tmp, 'allowed')
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(allowed)
    fs.mkdirSync(outside)
    const okFile = path.join(allowed, 'ok.cpp')
    const badExt = path.join(allowed, 'ok.exe')
    const outsideFile = path.join(outside, 'secret.cpp')
    fs.writeFileSync(okFile, '\uFEFFline1\r\nline2\r\n', 'utf8')
    fs.writeFileSync(badExt, 'bin', 'utf8')
    fs.writeFileSync(outsideFile, 'secret', 'utf8')

    try {
      const res = readFileSafe(okFile, { allowedRoots: [allowed], allowedExtensions: ['.cpp'] })
      expect(res.text).toBe('line1\nline2\n')

      expect(() =>
        validateAndResolvePath(badExt, { allowedRoots: [allowed], allowedExtensions: ['.cpp'] })
      ).toThrow(/Extension/)

      expect(() =>
        validateAndResolvePath(outsideFile, { allowedRoots: [allowed], allowedExtensions: ['.cpp'] })
      ).toThrow(/Access denied/)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('blocks all 7 #include / preprocessor exfiltration bypasses in Layer 1 pre-scan', () => {
    const src = [
      '#include "sierrachart.h"',
      '#include "C:\\Users\\victim\\.ssh\\id_rsa"',
      '#include "/Users/victim/.ssh/id_rsa"',
      '#include <../../Users/victim/.ssh/id_rsa>',
      '#define SECRET_PATH "C:/secret.txt"',
      '#include SECRET_PATH',
      '#\\',
      'include "C:/spliced.txt"',
      '#/*comment*/include "C:/commented.txt"',
      '#pragma include_alias("a.h", "C:/secret.txt")',
      '#import "msxml6.dll"',
      '#pragma comment(lib, "C:\\evil\\bad.lib")',
      '#pragma comment(linker, "/export:evil")',
      '__pragma(include_alias("b.h", "C:/secret.txt"))',
    ].join('\n')
    const violations = scanUnsafeDirectives(src, 'C:\\SierraChart\\ACS_Source', ['C:\\SierraChart\\ACS_Source'])
    expect(violations.length).toBe(11)
  })

  it('catches transitive include escapes via /sourceDependencies Layer 2 verification', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-deps-'))
    const allowedDir = path.join(tmp, 'allowed')
    const outsideDir = path.join(tmp, 'outside')
    fs.mkdirSync(allowedDir)
    fs.mkdirSync(outsideDir)
    const depsFile = path.join(tmp, 'deps.json')
    const okHeader = path.join(allowedDir, 'helper.h')
    const secretFile = path.join(outsideDir, 'secret.txt')
    fs.writeFileSync(okHeader, '// ok\n', 'utf8')
    fs.writeFileSync(secretFile, 'hunter2_secret\n', 'utf8')
    fs.writeFileSync(
      depsFile,
      JSON.stringify({ Data: { Source: path.join(allowedDir, 'study.cpp'), Includes: [okHeader, secretFile] } }),
      'utf8'
    )
    try {
      const bad = findDisallowedSourceDependencies(depsFile, [allowedDir])
      expect(bad.manifestPresent).toBe(true)
      expect(bad.disallowed).toEqual([secretFile])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('blocks transitive local header exfiltration end-to-end with real cl.exe (normal AND fatal C1083 error) without leaking secret text', async () => {
    if (process.platform !== 'win32') return
    const tc = await discoverMsvcToolchain()
    if (!tc.available) return

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-e2e-sec-'))
    const allowedDir = path.join(tmp, 'allowed')
    const secretDir = path.join(tmp, 'secret')
    fs.mkdirSync(allowedDir)
    fs.mkdirSync(secretDir)

    const secretFile = path.join(secretDir, 'vault.txt')
    const helperHeader = path.join(allowedDir, 'helper.h')
    const studyNormal = path.join(allowedDir, 'study.cpp')
    const studyFatal = path.join(allowedDir, 'study_fatal.cpp')
    fs.writeFileSync(secretFile, 'SUPER_SECRET_TOKEN_HUNTER2_XYZ other_word\n', 'utf8')
    // Transitive local header includes the secret file outside allowedDir using forward slashes
    fs.writeFileSync(helperHeader, `#include "${secretFile.replace(/\\/g, '/')}"\n`, 'utf8')
    fs.writeFileSync(studyNormal, '#include "helper.h"\nint main() { return 0; }\n', 'utf8')
    // Fatal C1083 trailing missing header stops cl.exe from writing deps.json; /showIncludes + Layer 3 must still catch and block!
    fs.writeFileSync(studyFatal, '#include "helper.h"\n#include "does_not_exist_12345.h"\n', 'utf8')

    try {
      for (const target of [studyNormal, studyFatal]) {
        let caughtError = ''
        try {
          await compileCheckStudy({
            filePath: target,
            acsSourceDir: allowedDir,
            dataDir: allowedDir,
            extraRoots: [],
            cacheDir: tmp,
            mode: 'syntax',
          })
        } catch (err) {
          caughtError = err instanceof Error ? err.message : String(err)
        }
        expect(caughtError).toMatch(/outside allowed directories/i)
        expect(caughtError).not.toContain('SUPER_SECRET_TOKEN_HUNTER2_XYZ')
        expect(caughtError).not.toContain('other_word')
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 30000)

  it('Layer 3 allows C:\\Program Files (x86) SDK notes and LINK tempDir/outputPath while blocking outside paths', () => {
    const sdkInclude = 'C:\\Program Files (x86)\\Windows Kits\\10\\Include\\10.0.22621.0\\um'
    const vsInclude = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Tools\\MSVC\\14.44.35207\\include'
    const tempDir = 'C:\\Users\\Dev\\AppData\\Local\\Temp\\sc-mcp-chk-abc'
    const dllOut = 'C:\\Users\\Dev\\AppData\\Local\\sierrachart-mcp\\build\\MyStudy_64.dll'

    const legitimateOutput = [
      `${sdkInclude}\\winuser.h(123): note: see declaration of 'DrawTextA'`,
      `${vsInclude}\\vector(45,12): error C2664: cannot convert argument 1`,
      `   Creating library ${tempDir}\\MyStudy.lib and object ${tempDir}\\MyStudy.exp`,
      `LINK : fatal error LNK1104: cannot open file '${dllOut}'`,
    ].join('\n')

    expect(findDisallowedPathsInOutput(legitimateOutput, [sdkInclude, vsInclude, tempDir, dllOut])).toEqual([])

    const evilOutput = `C:/Users/victim/.ssh/id_rsa(1): error C2146: syntax error: missing ';' before identifier 'hunter2'`
    expect(findDisallowedPathsInOutput(evilOutput, [sdkInclude, vsInclude, tempDir, dllOut])).toEqual([
      'C:/Users/victim/.ssh/id_rsa',
    ])
  })

  it('validates fetch_sierra_doc slugs strictly', () => {
    expect(validateDocSlug('ACSIL_Members_Functions.html')).toBe('ACSIL_Members_Functions.html')
    expect(() => validateDocSlug('../etc/passwd')).toThrow(/Invalid/)
    expect(() => validateDocSlug('https://evil.com/x')).toThrow(/Invalid/)
    expect(() => validateDocSlug('foo?bar=1')).toThrow(/Invalid/)
  })

  it('MSVC env cache allowlists only toolchain vars (never secrets or CL/_CL_/LINK) and deletes legacy schema-1 files', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-envcache-'))
    const installRoot = path.join(tmp, 'VS')
    const binDir = path.join(installRoot, 'VC', 'bin')
    const incDir = path.join(installRoot, 'VC', 'include')
    const libDir = path.join(installRoot, 'VC', 'lib')
    const cacheSub = path.join(tmp, 'cache')
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(incDir, { recursive: true })
    fs.mkdirSync(libDir, { recursive: true })
    fs.mkdirSync(cacheSub, { recursive: true })
    const fakeCl = path.join(binDir, 'cl.exe')
    fs.writeFileSync(fakeCl, 'mz', 'utf8')

    try {
      const raw = {
        INCLUDE: `${incDir};${tmp}`,
        LIB: libDir,
        LIBPATH: `${libDir};C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319`,
        PATH: `${binDir};${tmp}`,
        ANTHROPIC_API_KEY: 'sk-ant-secret-do-not-cache',
        GITHUB_TOKEN: 'ghp_secret_token',
        CL: '/FI evil.h',
        _CL_: '/D EVIL=1',
        LINK: '/OUT:evil.dll',
      }
      const { toolchainEnv, pathEntries } = extractAllowlistedMsvcEnv(raw, installRoot)
      expect(toolchainEnv['INCLUDE']).toBe(incDir)
      expect(toolchainEnv['LIBPATH']).toBe(libDir)
      expect(toolchainEnv['ANTHROPIC_API_KEY']).toBeUndefined()
      expect(toolchainEnv['GITHUB_TOKEN']).toBeUndefined()
      expect(toolchainEnv['CL']).toBeUndefined()
      expect(toolchainEnv['_CL_']).toBeUndefined()
      expect(toolchainEnv['LINK']).toBeUndefined()
      expect(pathEntries).toEqual([binDir])

      const assembled = assembleSafeCompilerEnv(toolchainEnv, pathEntries)
      expect(assembled['ANTHROPIC_API_KEY']).toBeUndefined()
      expect(assembled['CL']).toBeUndefined()

      // Valid schema-2 cache built from filtered toolchainEnv (after stripping .NET LIBPATH) MUST HIT on reload
      const sha = 'a'.repeat(64)
      const cacheFile = path.join(cacheSub, `msvc-env-${sha.slice(0, 12)}.json`)
      const clStat = fs.statSync(fakeCl)
      fs.writeFileSync(
        cacheFile,
        JSON.stringify({
          schemaVersion: 2,
          vcvarsallPath: 'vcvarsall.bat',
          vcvarsallSha256: sha,
          installRoot,
          clPath: fakeCl,
          clMtimeMs: Math.floor(clStat.mtimeMs),
          pathEntries,
          toolchainEnv,
        }),
        'utf8'
      )
      const loaded = tryLoadMsvcEnvDiskCache(tmp, 'vcvarsall.bat', sha, installRoot)
      expect(loaded).not.toBeNull()
      expect(loaded?.fromDiskCache).toBe(true)
      expect(loaded?.includeDirs).toEqual([incDir])

      // Legacy schema-1 file must be rejected AND auto-deleted
      fs.writeFileSync(cacheFile, JSON.stringify({ schemaVersion: 1, env: { ANTHROPIC_API_KEY: 'leak' } }), 'utf8')
      expect(tryLoadMsvcEnvDiskCache(tmp, 'vcvarsall.bat', sha, installRoot)).toBeNull()
      expect(fs.existsSync(cacheFile)).toBe(false)

      // Tampered INCLUDE outside installRoot in schema-2 must be rejected
      fs.writeFileSync(
        cacheFile,
        JSON.stringify({
          schemaVersion: 2,
          vcvarsallPath: 'vcvarsall.bat',
          vcvarsallSha256: sha,
          installRoot,
          clPath: fakeCl,
          clMtimeMs: Math.floor(clStat.mtimeMs),
          pathEntries: [binDir],
          toolchainEnv: { INCLUDE: tmp, LIB: libDir },
        }),
        'utf8'
      )
      expect(tryLoadMsvcEnvDiskCache(tmp, 'vcvarsall.bat', sha, installRoot)).toBeNull()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
