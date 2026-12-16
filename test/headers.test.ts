import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { enrichMsvcDiagnostics } from '../src/core/compile.js'
import { buildHeaderIndex, lookupAcsil, lookupAcsilBatch } from '../src/core/headers.js'
import { diffAcsilVersion, saveSnapshotIfNew } from '../src/core/snapshots.js'
import { createMockSierraInstall } from './helpers/mock-sierra.js'

describe('header indexing, lookup, and version diffing', () => {
  it('parses multi-line fn_ptrs, structs, enums, deprecated tags, and double chart type', () => {
    const mock = createMockSierraInstall()
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-cache-'))
    try {
      const idx = buildHeaderIndex(mock.acsSourceDir, '2985', cacheDir)
      expect(idx.appVersion).toBe('2985')
      expect(idx.scDllVersion).toBe('2969')
      expect(idx.chartArrayDataType).toBe('double')
      expect(idx.selfCheck.degraded).toBe(false)

      const prof = lookupAcsil(idx, 'GetStudyProfileInformation')
      expect(prof.matches[0]?.kind).toBe('fn_ptr')
      expect(prof.matches[0]?.signature).toContain('s_StudyProfileInformation&')

      const stats = lookupAcsil(idx, 's_TradeStatistics')
      expect(stats.matches[0]?.kind).toBe('struct')
      const memberNames = stats.matches[0]?.members?.map((m) => m.name) ?? []
      expect(memberNames).toContain('TotalFlatToFlatTrades')
      expect(memberNames).not.toContain('TotalWinningTrades')

      const dep = lookupAcsil(idx, 'GetTradeStatisticsLegacy')
      expect(dep.matches[0]?.deprecated).toBe('Use GetTradeStatisticsForSymbolV2')

      // Normalizes `sc.` prefix automatically
      const prefixed = lookupAcsil(idx, 'sc.GetStudyProfileInformation')
      expect(prefixed.matches[0]?.name).toBe('GetStudyProfileInformation')

      // Batch lookup resolves multiple symbols in one call
      const batch = lookupAcsilBatch(idx, ['GetStudyProfileInformation', 's_TradeStatistics', 'HMSToTime'])
      expect(Object.keys(batch.results)).toEqual(['GetStudyProfileInformation', 's_TradeStatistics', 'HMSToTime'])
      expect(batch.results['s_TradeStatistics']?.matches[0]?.kind).toBe('struct')

      // Diagnostic enrichment attaches instant local header suggestions
      const enriched = enrichMsvcDiagnostics(
        [
          { file: 's.cpp', line: 10, severity: 'error', code: 'C3861', message: "'HMSToTime': identifier not found" },
          {
            file: 's.cpp',
            line: 12,
            severity: 'error',
            code: 'C2039',
            message: "'TotalFlatToFlat': is not a member of 'n_ACSIL::s_TradeStatistics'",
          },
        ],
        idx
      )
      expect(enriched[0]?.suggestion).toContain('SCDateTime::HMSToTime')
      expect(enriched[1]?.suggestion).toContain('TotalFlatToFlatTrades')
    } finally {
      mock.cleanup()
      fs.rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('handles #if 0 containing nested #ifdef and #else without leaking dead code or crashing on constructor', () => {
    const mock = createMockSierraInstall()
    try {
      fs.appendFileSync(
        path.join(mock.acsSourceDir, 'sierrachart.h'),
        [
          '#if 0',
          '#ifdef FOO',
          '#define DEAD_MACRO_A 1',
          '#endif',
          '#define DEAD_MACRO_B 2',
          '#else',
          '#define LIVE_AFTER_ELSE 42',
          '#endif',
          'struct ProtoCheck {',
          '  int constructor;',
          '};',
        ].join('\n') + '\n',
        'utf8'
      )
      const idx = buildHeaderIndex(mock.acsSourceDir, '2985')
      expect(idx.defines['DEAD_MACRO_A']).toBeUndefined()
      expect(idx.defines['DEAD_MACRO_B']).toBeUndefined()
      expect(idx.defines['LIVE_AFTER_ELSE']?.value).toBe('42')
      expect(idx.symbols['constructor']?.[0]?.kind).toBe('field')
    } finally {
      mock.cleanup()
    }
  })

  it('diffs local header snapshots across simulated Sierra Chart upgrades', () => {
    const oldMock = createMockSierraInstall({
      appVersion: '2975',
      scDllVersion: '2960',
      chartArrayType: 'float',
      includeHmsTime: true,
    })
    const newMock = createMockSierraInstall({
      appVersion: '2985',
      scDllVersion: '2969',
      chartArrayType: 'double',
      includeHmsTime: false,
    })
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-snap-'))
    try {
      const oldIdx = buildHeaderIndex(oldMock.acsSourceDir, '2975', cacheDir)
      saveSnapshotIfNew(oldIdx, cacheDir)

      const newIdx = buildHeaderIndex(newMock.acsSourceDir, '2985', cacheDir)
      const diffRes = diffAcsilVersion(newIdx, cacheDir)
      expect(diffRes.ok).toBe(true)
      if (diffRes.ok) {
        expect(diffRes.diff.chartArrayDataTypeChanged).toBe(true)
        expect(diffRes.diff.removed.some((r) => r.symbol === 'HMS_TIME')).toBe(true)
        expect(diffRes.diff.changed.some((c) => c.symbol === 't_ChartArrayDataType')).toBe(true)
      }
    } finally {
      oldMock.cleanup()
      newMock.cleanup()
      fs.rmSync(cacheDir, { recursive: true, force: true })
    }
  })
})
