import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectChartbook, inspectScidFile, scanScidDirectory } from '../src/core/scid.js'
import { createMockSierraInstall } from './helpers/mock-sierra.js'

describe('SCID and Chartbook inspectors', () => {
  it('reads .scid header and first/last records in O(1)', () => {
    const mock = createMockSierraInstall()
    try {
      const res = inspectScidFile(path.join(mock.dataDir, 'ESH26-CME.scid'), [mock.dataDir])
      expect(res.recordCount).toBe(2)
      expect(res.firstRecord?.timestampUtc).toBe('2026-12-10T14:30:00.000Z')
      expect(res.lastRecord?.timestampUtc).toBe('2026-12-15T15:00:00.000Z')
      expect(res.lastRecord?.close).toBeCloseTo(6012.25, 2)

      const scan = scanScidDirectory(mock.dataDir)
      expect(scan.totalFiles).toBe(1)
      expect(scan.largestFiles[0]?.file).toBe('ESH26-CME.scid')
    } finally {
      mock.cleanup()
    }
  })

  it('heuristically inspects ZLib-compressed .Cht files with explicit disclaimers', () => {
    const mock = createMockSierraInstall()
    try {
      const res = inspectChartbook(path.join(mock.dataDir, 'TestBook.Cht'), [mock.dataDir])
      expect(res.confidence).toBe('heuristic')
      expect(res.compressed).toBe(true)
      expect(res.detectedCustomDlls).toContain('CustomStudies_64.dll')
      expect(res.detectedStudyFunctions).toContain('scsf_SampleMovingAvg')
      expect(res.detectedSymbols).toContain('ESH26-CME')
      expect(res.cannot_guarantee.length).toBeGreaterThanOrEqual(3)
    } finally {
      mock.cleanup()
    }
  })
})
