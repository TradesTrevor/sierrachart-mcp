import { describe, expect, it } from 'vitest'
import { buildHeaderIndex } from '../src/core/headers.js'
import { lintStudySource } from '../src/core/lint.js'
import { createMockSierraInstall } from './helpers/mock-sierra.js'

describe('header-adaptive ACSIL linter', () => {
  it('catches 2980+ pitfalls based on local headers', () => {
    const mock = createMockSierraInstall({ chartArrayType: 'double', includeHmsTime: false })
    try {
      const idx = buildHeaderIndex(mock.acsSourceDir, '2985')
      const buggy = [
        '#include "sierrachart.h"',
        'SCSFExport scsf_Buggy(SCStudyInterfaceRef sc) {',
        '  int x = std::max(1, 2);',
        '  int t = HMS_TIME(9, 30, 0);',
        '  int t2 = HMSToTime(9, 30, 0);',
        '  sc.FreeDLL = 0;',
        '  n_ACSIL::s_TradeStatistics st;',
        '  sc.GetTradeStatisticsForSymbolV2(3, st);',
        '  int wins = st.TotalWinningTrades;',
        '  if (sc.GetBarHasClosedStatus(sc.ArraySize - 1) == BHCS_BAR_HAS_CLOSED) {}',
        '  float p = sc.Close[0];',
        '  auto* z = dynamic_cast<void*>(nullptr);',
        '  sc.p_GDIFunction = MyDraw;',
        '  tool.Text = "Trend ↑";',
        '}',
      ].join('\n')

      const res = lintStudySource('Buggy.cpp', buggy, idx)
      const rules = new Set(res.findings.map((f) => f.rule))
      expect(rules.has('bare-minmax-macro')).toBe(true)
      expect(rules.has('removed-macro-hms-time')).toBe(true)
      expect(rules.has('unqualified-hms-to-time')).toBe(true)
      expect(rules.has('removed-freedll-member')).toBe(true)
      expect(rules.has('legacy-trade-stats-fields')).toBe(true)
      expect(rules.has('missing-maintain-trade-stats')).toBe(true)
      expect(rules.has('bhcs-closed-on-last-bar')).toBe(true)
      expect(rules.has('float-chart-array-narrowing')).toBe(true)
      expect(rules.has('rtti-banned-by-gr-minus')).toBe(true)
      expect(rules.has('missing-gdi-teardown')).toBe(true)
      expect(rules.has('non-ascii-gdi-text')).toBe(true)
    } finally {
      mock.cleanup()
    }
  })

  it('adapts rules automatically when local headers are older (float arrays + HMS_TIME present)', () => {
    const mock = createMockSierraInstall({ chartArrayType: 'float', includeHmsTime: true })
    try {
      const idx = buildHeaderIndex(mock.acsSourceDir, '2970')
      const older = [
        '#include "sierrachart.h"',
        'SCSFExport scsf_Old(SCStudyInterfaceRef sc) {',
        '  int t = HMS_TIME(9, 30, 0);',
        '  float p = sc.Close[0];',
        '}',
      ].join('\n')
      const res = lintStudySource('Old.cpp', older, idx)
      expect(res.findings.length).toBe(0)
    } finally {
      mock.cleanup()
    }
  })

  it('handles // /* comments, commented-out teardowns, braceless loops, mixed min/max, and negative chart refs accurately', () => {
    const mock = createMockSierraInstall({ chartArrayType: 'double', includeHmsTime: false })
    try {
      const idx = buildHeaderIndex(mock.acsSourceDir, '2985')
      const tricky = [
        '#include "sierrachart.h"',
        '// note /* this is NOT a block comment',
        'const char* s = "/* also not a block comment";',
        'SCSFExport scsf_Tricky(SCStudyInterfaceRef sc) {',
        '  // sc.p_GDIFunction = nullptr;  <-- commented out must NOT suppress teardown check',
        '  sc.p_GDIFunction = DrawFn;',
        '  int a = (std::max)(1, std::min(2, 3));',
        '  for (int i = 0; i < 3; ++i)',
        '    a += i;',
        '  sc.Graphics.SetTextFont(font);',
        '  sc.GetChartBaseData(-1, arr);',
        '  sc.GetChartBaseData(0, arr);',
        '  const float* unrelatedBuf = nullptr;',
        '  // Non-ASCII arrow ↑ inside comment only should NOT warn',
        '}',
      ].join('\n')

      const res = lintStudySource('Tricky.cpp', tricky, idx)
      const rules = new Set(res.findings.map((f) => f.rule))
      expect(rules.has('missing-gdi-teardown')).toBe(true)
      expect(rules.has('bare-minmax-macro')).toBe(true)
      expect(rules.has('invalid-chart-number-ref')).toBe(true)
      expect(res.findings.filter((f) => f.rule === 'invalid-chart-number-ref').map((f) => f.line)).toEqual([12])
      expect(rules.has('gdi-set-font-in-loop')).toBe(false)
      expect(rules.has('float-chart-array-narrowing')).toBe(false)
      expect(rules.has('non-ascii-gdi-text')).toBe(false)
    } finally {
      mock.cleanup()
    }
  })
})
