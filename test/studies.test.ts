import { describe, expect, it } from 'vitest'
import { buildStudyIndex, readSierraSource, searchSierraSource } from '../src/core/studies.js'
import { createMockSierraInstall } from './helpers/mock-sierra.js'

describe('study indexing, search, and bounded source reading', () => {
  it('skips #if 0 blocks and handles braces inside string literals', () => {
    const mock = createMockSierraInstall()
    try {
      const idx = buildStudyIndex(mock.acsSourceDir)
      expect(idx.studies.map((s) => s.name)).toEqual(['scsf_SampleMovingAvg'])
      expect(idx.studies[0]?.graphName).toBe('Sample Moving Avg')
      expect(idx.studies[0]?.startLine).toBe(9)
      expect(idx.studies[0]?.endLine).toBe(19)

      const search = searchSierraSource(mock.acsSourceDir, idx, 'GetStudyProfileInformation')
      expect(search.codeHits.some((h) => h.file === 'Studies.cpp' && h.studyName === 'scsf_SampleMovingAvg')).toBe(true)

      const read = readSierraSource(mock.acsSourceDir, [], idx, { studyName: 'scsf_SampleMovingAvg' })
      expect(read.file).toBe('Studies.cpp')
      expect(read.content).toContain('Sample Moving Avg')
      expect(read.hasMore).toBe(false)
    } finally {
      mock.cleanup()
    }
  })
})
