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

  it('catches v0.2.0 silent runtime hazards, scopes SCString per function, and respects // sclint-disable', () => {
    const mock = createMockSierraInstall({ chartArrayType: 'double', includeHmsTime: false })
    try {
      const idx = buildHeaderIndex(mock.acsSourceDir, '2985')
      const hazardous = [
        '#include "sierrachart.h"',
        'void HelperWithScString() {',
        '  SCString Etf = "QQQ";',
        '}',
        'void HelperWithConstChar(const char* Etf) {',
        '  SCString out;',
        '  out.Format("ETF=%s", Etf);',
        '}',
        'SCSFExport scsf_Hazards(SCStudyInterfaceRef sc) {',
        '  if (sc.SetDefaults) {',
        '    sc.AutoLoop = 1;',
        '    sc.UpdateAlways = 1;',
        '    sc.AddMessageToLog("Defaults initialized", 0);',
        '    return;',
        '  }',
        '  static int sharedCounter = 0;',
        '  double nextClose = sc.BaseData[SC_LAST][sc.Index + 1];',
        '  double prevClose = sc.Close[sc.Index - 3];',
        '  SCString sym = sc.Symbol;',
        '  SCString msg;',
        '  msg.Format("SYM=%s", sym);',
        '  SCGraphData gd;',
        '  sc.GetChartBaseData(1, gd);',
        '  sc.SetAlert(1, "boom");',
        '  // sclint-disable-next-line future-bar-lookahead -- intentional peak check',
        '  double suppressed = sc.Open[sc.Index + 2];',
        '  double suppressed2 = sc.High[sc.Index + 3]; // sclint-disable -- reason',
        '}',
      ].join('\n')

      const res = lintStudySource('Hazards.cpp', hazardous, idx)
      const rules = new Set(res.findings.map((f) => f.rule))
      expect(rules.has('unthrottled-update-always')).toBe(true)
      expect(rules.has('mutable-static-state')).toBe(true)
      expect(rules.has('future-bar-lookahead')).toBe(true)
      expect(rules.has('unguarded-negative-index')).toBe(true)
      expect(rules.has('scstring-variadic-format')).toBe(true)
      expect(rules.has('alert-or-log-without-recalc-guard')).toBe(true)
      // Cross-function SCString Etf must NOT falsely flag const char* Etf on line 7
      expect(res.findings.filter((f) => f.rule === 'scstring-variadic-format').map((f) => f.line)).toEqual([21])
      // SetDefaults AddMessageToLog on line 13 must NOT trigger alert-or-log-without-recalc-guard
      expect(res.findings.filter((f) => f.rule === 'alert-or-log-without-recalc-guard').map((f) => f.line)).toEqual([24])
      // Verify lines 26 and 27 were suppressed by sclint-disable-next-line and sclint-disable -- reason
      expect(res.findings.filter((f) => f.rule === 'future-bar-lookahead').map((f) => f.line)).toEqual([17])
    } finally {
      mock.cleanup()
    }
  })
})
