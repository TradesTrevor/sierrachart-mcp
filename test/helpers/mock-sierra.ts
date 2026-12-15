import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

/**
 * Creates an isolated, 100% synthetic mock Sierra Chart installation in os.tmpdir()
 * for deterministic unit and MCP stdio integration tests (zero copyrighted files).
 */
export function createMockSierraInstall(options?: {
  appVersion?: string
  scDllVersion?: string
  chartArrayType?: 'double' | 'float'
  includeHmsTime?: boolean
}): { rootDir: string; acsSourceDir: string; dataDir: string; cleanup: () => void } {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-mock-'))
  const acsSourceDir = path.join(rootDir, 'ACS_Source')
  const dataDir = path.join(rootDir, 'Data')
  fs.mkdirSync(acsSourceDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })

  const appVersion = options?.appVersion ?? '2985'
  const scDllVersion = options?.scDllVersion ?? '2969'
  const chartArrayType = options?.chartArrayType ?? 'double'

  fs.writeFileSync(path.join(rootDir, 'VersionNumber.txt'), `${appVersion}\n`, 'utf8')

  fs.writeFileSync(
    path.join(acsSourceDir, 'ACSILTypes.h'),
    `#ifndef _ACSILTYPES_H_\n#define _ACSILTYPES_H_\ntypedef ${chartArrayType} t_ChartArrayDataType;\n#endif\n`,
    'utf8'
  )

  fs.writeFileSync(
    path.join(acsSourceDir, 'scdatetime.h'),
    [
      '#ifndef _SCDATETIME_H_',
      '#define _SCDATETIME_H_',
      options?.includeHmsTime ? '#define HMS_TIME(h, m, s) ((h)*3600 + (m)*60 + (s))' : '',
      'class SCDateTime {',
      'public:',
      '  static int HMSToTime(int Hour, int Minute, int Second);',
      '  long long GetSecondsSinceBaseDate() const;',
      '};',
      '#endif',
    ]
      .filter(Boolean)
      .join('\n') + '\n',
    'utf8'
  )

  fs.writeFileSync(
    path.join(acsSourceDir, 'scconstants.h'),
    [
      '#ifndef _SCCONSTANTS_H_',
      '#define _SCCONSTANTS_H_',
      'enum BarHasClosedStatusEnum {',
      '  BHCS_BAR_HAS_NOT_CLOSED = 1,',
      '  BHCS_BAR_HAS_CLOSED = 2',
      '};',
      'namespace n_ACSIL {',
      '  enum TradeStatisticsTypeEnum {',
      '    STATS_TYPE_DAILY_ALL_TRADES = 3',
      '  };',
      '}',
      '#endif',
    ].join('\n') + '\n',
    'utf8'
  )

  fs.writeFileSync(
    path.join(acsSourceDir, 'scstructures.h'),
    [
      '#ifndef _SCSTRUCTURES_H_',
      '#define _SCSTRUCTURES_H_',
      'namespace n_ACSIL {',
      '  struct s_TradeStatistics {',
      '    double ClosedTradesProfitLoss = 0;',
      '    int TotalTrades = 0;',
      '    int TotalFlatToFlatTrades = 0;',
      '    int WinningTrades = 0;',
      '    int LosingTrades = 0;',
      '    double LastTradeProfitLoss = 0;',
      '    SCDateTime LastExitDateTime;',
      '  };',
      '  struct s_StudyProfileInformation {',
      '    unsigned int m_BeginIndex = 0;',
      '    unsigned int m_EndIndex = 0;',
      '    double m_HighestPrice = 0;',
      '    double m_LowestPrice = 0;',
      '    double m_TPOPOCPrice = 0;',
      '  };',
      '}',
      '#endif',
    ].join('\n') + '\n',
    'utf8'
  )

  fs.writeFileSync(
    path.join(acsSourceDir, 'sierrachart.h'),
    [
      '#ifndef _SIERRACHART_H_',
      '#define _SIERRACHART_H_',
      `#define SC_DLL_VERSION ${scDllVersion}`,
      'struct s_sc {',
      '  int ArraySize;',
      '  int MaintainTradeStatisticsAndTradesData;',
      '  int (SCDLLCALL* GetStudyProfileInformation)(',
      '    const int StudyID,',
      '    const int ProfileIndex,',
      '    n_ACSIL::s_StudyProfileInformation& StudyProfileInformation);',
      '  int (SCDLLCALL* GetTradeStatisticsForSymbolV2)(int Type, n_ACSIL::s_TradeStatistics& Stats);',
      '  int (SCDLLCALL* GetBarHasClosedStatus)(int BarIndex);',
      '  DEPRECATED("Use GetTradeStatisticsForSymbolV2")',
      '  int (SCDLLCALL* GetTradeStatisticsLegacy)(int Type);',
      '};',
      '#endif',
    ].join('\n') + '\n',
    'utf8'
  )

  fs.writeFileSync(
    path.join(acsSourceDir, 'Studies.cpp'),
    [
      '#include "sierrachart.h"',
      '',
      '#if 0',
      'SCSFExport scsf_DeadDisabledStudy(SCStudyInterfaceRef sc) {',
      '  if (sc.SetDefaults) { sc.GraphName = "Dead"; }',
      '}',
      '#endif',
      '',
      'SCSFExport scsf_SampleMovingAvg(SCStudyInterfaceRef sc)',
      '{',
      '  if (sc.SetDefaults)',
      '  {',
      '    sc.GraphName = "Sample Moving Avg";',
      '    const char* tricky = "} brace inside string {";',
      '    (void)tricky;',
      '    return;',
      '  }',
      '  sc.GetStudyProfileInformation(1, 0, info);',
      '}',
    ].join('\n') + '\n',
    'utf8'
  )

  // Write a synthetic valid .scid file (56-byte header + 2 x 40-byte records)
  const scidHeader = Buffer.alloc(56)
  scidHeader.write('SCID', 0, 'ascii')
  scidHeader.writeUInt32LE(56, 4)
  scidHeader.writeUInt32LE(40, 8)
  scidHeader.writeUInt16LE(1, 12)

  const scEpochMs = Date.UTC(1899, 11, 30, 0, 0, 0)
  const makeRec = (iso: string, o: number, h: number, l: number, c: number, vol: number) => {
    const b = Buffer.alloc(40)
    const micros = BigInt(Date.parse(iso) - scEpochMs) * 1000n
    b.writeBigInt64LE(micros, 0)
    b.writeFloatLE(o, 8)
    b.writeFloatLE(h, 12)
    b.writeFloatLE(l, 16)
    b.writeFloatLE(c, 20)
    b.writeUInt32LE(12, 24)
    b.writeUInt32LE(vol, 28)
    b.writeUInt32LE(Math.floor(vol / 2), 32)
    b.writeUInt32LE(Math.ceil(vol / 2), 36)
    return b
  }

  const scidBuf = Buffer.concat([
    scidHeader,
    makeRec('2026-12-10T14:30:00Z', 6000.25, 6002.5, 5999.0, 6001.75, 450),
    makeRec('2026-12-15T15:00:00Z', 6010.0, 6015.0, 6008.5, 6012.25, 920),
  ])
  fs.writeFileSync(path.join(dataDir, 'ESH26-CME.scid'), scidBuf)

  // Write a synthetic ZLib-compressed .Cht file
  const chtRaw = Buffer.from(
    'HEADER\0ESH26-CME\0NQH26-CME\0CustomStudies_64.dll\0scsf_SampleMovingAvg\0ESH26-CME.scid\0',
    'latin1'
  )
  const chtBuf = Buffer.concat([Buffer.from('ZLib\0', 'ascii'), zlib.deflateSync(chtRaw)])
  fs.writeFileSync(path.join(dataDir, 'TestBook.Cht'), chtBuf)

  return {
    rootDir,
    acsSourceDir,
    dataDir,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  }
}
