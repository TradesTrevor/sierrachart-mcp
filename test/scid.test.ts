import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectChartbook, inspectScidFile, scanScidDirectory } from '../src/core/scid.js'
import { createMockSierraInstall } from './helpers/mock-sierra.js'

describe('SCID and Chartbook inspectors', () => {
  it('reads .scid header, first/last records in O(1), and O(log N) binary-searched time slices', () => {
    const mock = createMockSierraInstall()
    try {
      const res = inspectScidFile(path.join(mock.dataDir, 'ESH26-CME.scid'), [mock.dataDir], {
        startTime: '2026-12-15T14:00:00Z',
        endTime: '2026-12-15T16:00:00Z',
        aggregateMinutes: 5,
      })
      expect(res.recordCount).toBe(2)
      expect(res.firstRecord?.timestampUtc).toBe('2026-12-10T14:30:00.000Z')
      expect(res.lastRecord?.timestampUtc).toBe('2026-12-15T15:00:00.000Z')
      expect(res.lastRecord?.close).toBeCloseTo(6012.25, 2)
      expect(res.slice?.recordsScanned).toBe(1)
      expect(res.slice?.barCount).toBe(1)
      expect(res.slice?.totalVolume).toBe(920)
      expect(res.slice?.vwap).toBeCloseTo(6012.25, 2)

      const scan = scanScidDirectory(mock.dataDir)
      expect(scan.totalFiles).toBe(1)
      expect(scan.largestFiles[0]?.file).toBe('ESH26-CME.scid')

      // Naive timestamp without Z or explicit offset must be rejected
      expect(() =>
        inspectScidFile(path.join(mock.dataDir, 'ESH26-CME.scid'), [mock.dataDir], {
          startTime: '2026-12-15T14:00:00',
        })
      ).toThrow(/UTC|offset/i)

      // SymbolSettings real-time-multiplier (e.g. 0.01 for Rithmic CME futures) scales OHLC and VWAP transparently
      const symDir = path.join(mock.rootDir, 'SymbolSettings')
      fs.mkdirSync(symDir, { recursive: true })
      fs.writeFileSync(
        path.join(symDir, 'SymbolSettings.rithmic_v2.trading.xml'),
        '<symbol-settings><settings><symbol>ES?##-CME</symbol><real-time-multiplier>0.01</real-time-multiplier></settings></symbol-settings>',
        'utf8'
      )
      const scaled = inspectScidFile(
        path.join(mock.dataDir, 'ESH26-CME.scid'),
        [mock.dataDir],
        { startTime: '2026-12-15T14:00:00Z', endTime: '2026-12-15T16:00:00Z', aggregateMinutes: 5 },
        mock.rootDir
      )
      expect(scaled.priceMultiplier).toBe(0.01)
      expect(scaled.lastRecord?.close).toBeCloseTo(60.1225, 4)
      expect(scaled.slice?.vwap).toBeCloseTo(60.1225, 4)
      expect(scaled.slice?.sessionHigh).toBeCloseTo(60.15, 2)
    } finally {
      mock.cleanup()
    }
  })

  it('heuristically inspects ZLib-compressed .Cht files and cross-checks stale/missing DLLs', () => {
    const mock = createMockSierraInstall()
    try {
      // Create a stale DLL older than its matching .cpp source
      const dllPath = path.join(mock.dataDir, 'CustomStudies_64.dll')
      const cppPath = path.join(mock.acsSourceDir, 'CustomStudies.cpp')
      fs.writeFileSync(dllPath, 'dll', 'utf8')
      fs.writeFileSync(cppPath, '// newer source\n', 'utf8')
      const past = new Date(Date.now() - 60000)
      fs.utimesSync(dllPath, past, past)

      const res = inspectChartbook(path.join(mock.dataDir, 'TestBook.Cht'), [mock.dataDir], {
        dataDir: mock.dataDir,
        acsSourceDir: mock.acsSourceDir,
      })
      expect(res.confidence).toBe('heuristic')
      expect(res.compressed).toBe(true)
      expect(res.detectedCustomDlls).toContain('CustomStudies_64.dll')
      expect(res.detectedStudyFunctions).toContain('scsf_SampleMovingAvg')
      expect(res.detectedSymbols).toContain('ESH26-CME')
      expect(res.dependencyHealth?.staleDllCount).toBe(1)
      expect(res.dependencyHealth?.missingDllCount).toBe(0)
      expect(res.dependencyHealth?.scidFiles[0]?.existsInDataDir).toBe(true)
      expect(res.cannot_guarantee.length).toBeGreaterThanOrEqual(3)

      // Test real Sierra TLV `<DllStem>.scsf_<FuncName>` + trailing `S\xC3\x00\x00` + dotted `.scid` + missing DLL detection
      const tlvStr = Buffer.from('MissingPack.scsf_AlphaWave', 'latin1')
      const lenPrefix = Buffer.alloc(4)
      lenPrefix.writeUInt32LE(tlvStr.length, 0)
      const nextTag = Buffer.from([0x53, 0xc3, 0x00, 0x00]) // 'S' followed by 0xC3 0x00 0x00
      const scidRef = Buffer.from('C:\\SierraChart\\Data\\ESH7.CME.scid', 'latin1')
      const rawCht = Buffer.concat([lenPrefix, tlvStr, nextTag, Buffer.from('\0'), scidRef, nextTag])
      const cht2 = path.join(mock.dataDir, 'RealFormat.Cht')
      fs.writeFileSync(cht2, rawCht)
      const res2 = inspectChartbook(cht2, [mock.dataDir], {
        dataDir: mock.dataDir,
        acsSourceDir: mock.acsSourceDir,
      })
      expect(res2.detectedStudyFunctions).toEqual(['scsf_AlphaWave'])
      expect(res2.detectedCustomDlls).toEqual(['MissingPack_64.dll'])
      expect(res2.detectedChartNames).toContain('ESH7.CME.scid')
      expect(res2.dependencyHealth?.missingDllCount).toBe(1)
      expect(res2.dependencyHealth?.missingScidCount).toBe(1)
    } finally {
      mock.cleanup()
    }
  })
})
