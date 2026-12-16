import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectCrashDumps, inspectTradeActivityLogs, parseTradeActivityBuffer } from '../src/core/logs.js'

function tlv(tag: number, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(8)
  hdr.writeUInt32LE(tag, 0)
  hdr.writeUInt32LE(payload.length, 4)
  return Buffer.concat([hdr, payload])
}

function u64(val: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(val, 0)
  return b
}

function i64(val: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigInt64LE(val, 0)
  return b
}

function u32(val: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(val, 0)
  return b
}

function f64(val: number): Buffer {
  const b = Buffer.alloc(8)
  b.writeDoubleLE(val, 0)
  return b
}

describe('binary TradeActivityLogs and CrashReports MDMP inspectors', () => {
  it('decodes version 2 TradeActivity TLV records and redacts account IDs everywhere by default', () => {
    const scEpochMs = Date.UTC(1899, 11, 30, 0, 0, 0)
    const tsMicros = BigInt(Date.parse('2026-12-15T15:00:00Z') - scEpochMs) * 1000n
    const secretAcct = 'PROP.LIVE.999888'

    const buf = Buffer.concat([
      tlv(1, u64(2n)),
      // Record 1: Order update (activityType=1) carrying tag 113 must NOT increment fillCount
      tlv(100, i64(-1n)),
      tlv(101, u32(1)),
      tlv(102, i64(tsMicros)),
      tlv(103, Buffer.from('MESZ6.CME', 'utf8')),
      tlv(104, Buffer.from(`Order Update for ${secretAcct.toLowerCase()}`, 'utf8')),
      tlv(105, i64(71936n)),
      tlv(113, f64(601025)),
      tlv(199, Buffer.alloc(0)),
      // Record 2: Actual execution fill (activityType=2)
      tlv(100, i64(-1n)),
      tlv(101, u32(2)),
      tlv(102, i64(tsMicros)),
      tlv(103, Buffer.from('MESZ6.CME', 'utf8')),
      tlv(104, Buffer.from(`Order Filled for ${secretAcct}`, 'utf8')),
      tlv(105, i64(71936n)),
      tlv(107, Buffer.from('Limit', 'utf8')),
      tlv(108, f64(2)),
      tlv(109, Buffer.from([1])),
      tlv(110, f64(601025)),
      tlv(113, f64(601025)),
      tlv(114, f64(2)),
      tlv(118, Buffer.from(secretAcct, 'utf8')),
      tlv(119, i64(71935n)),
      tlv(125, f64(2)),
      tlv(199, Buffer.alloc(0)),
    ])

    const parsed = parseTradeActivityBuffer(buf)
    expect(parsed.formatVersion).toBe(2)
    expect(parsed.accountsRedacted).toBe(true)
    expect(parsed.totalRecordsInFile).toBe(2)
    // Only activityType === 2 counts as a fill
    expect(parsed.fillCount).toBe(1)
    expect(parsed.records[1]?.symbol).toBe('MESZ6.CME')
    expect(parsed.records[1]?.internalOrderId).toBe('71936')
    expect(parsed.records[1]?.parentOrderId).toBe('71935')
    expect(parsed.records[1]?.buySell).toBe('Buy')
    expect(parsed.records[1]?.tradeAccount).toBe('[REDACTED]')
    // Cross-record & case-insensitive note redaction (Record 1 had no tag 118 and lowercase account)
    expect(parsed.records[0]?.note).not.toContain(secretAcct.toLowerCase())
    expect(parsed.records[0]?.note).toContain('[REDACTED]')
    expect(parsed.records[1]?.note).not.toContain(secretAcct)

    // Test real Sierra _UTC.<dotted-account>.data filename redaction, SymbolSettings price multiplier, strict date validation, and accountAlias
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-ta-'))
    const taDir = path.join(tmp, 'TradeActivityLogs')
    const symDir = path.join(tmp, 'SymbolSettings')
    fs.mkdirSync(taDir)
    fs.mkdirSync(symDir)
    fs.writeFileSync(path.join(taDir, `TradeActivityLog_2026-12-15_UTC.${secretAcct}.data`), buf)
    fs.writeFileSync(path.join(taDir, 'TradeActivityLog_2026-12-15_UTC.None.data'), Buffer.concat([tlv(1, u64(2n))]))
    fs.writeFileSync(
      path.join(symDir, 'SymbolSettings.rithmic_v2.trading.xml'),
      '<symbol-settings><settings><symbol>MES?#.CME</symbol><real-time-multiplier>0.01</real-time-multiplier></settings></symbol-settings>',
      'utf8'
    )
    try {
      const res = inspectTradeActivityLogs({ sierraRootDir: tmp, date: '2026-12-15', symbol: 'MES' })
      expect(res.file).toBe('TradeActivityLog_2026-12-15_UTC.[REDACTED].data')
      expect(res.priceMultipliers['MESZ6.CME']).toBe(0.01)
      expect(res.records[1]?.fillPrice).toBeCloseTo(6010.25, 2)
      expect(res.availableAccountsForDate?.map((a) => a.alias)).toEqual(['acct#1', 'none'])
      // Strict YYYY-MM-DD validation blocks filename substring probing
      expect(() => inspectTradeActivityLogs({ sierraRootDir: tmp, date: 'PROP.LIVE' })).toThrow(/YYYY-MM-DD/)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }

    // Reject unknown format versions cleanly
    const badVer = Buffer.concat([tlv(1, u64(99n))])
    expect(() => parseTradeActivityBuffer(badVer)).toThrow(/Unsupported TradeActivity/)
  })

  it('parses synthetic MDMP minidump Exception + ModuleList streams and resolves MAP symbol without reading memory', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-dmp-'))
    const crDir = path.join(tmp, 'CrashReports')
    const buildDir = path.join(tmp, 'cache', 'build')
    fs.mkdirSync(crDir, { recursive: true })
    fs.mkdirSync(buildDir, { recursive: true })

    // Build minimal valid MDMP file: Header(32) + Directory(24) + ExceptionStream(168) + ModuleList(4 + 108) + ModuleNameString
    const modPathStr = 'C:\\SierraChart\\Data\\MyCustom_64.dll'
    const modUtf16 = Buffer.from(modPathStr, 'utf16le')
    const excRva = 56
    const modListRva = excRva + 168
    const modNameRva = modListRva + 4 + 108

    const totalLen = modNameRva + 4 + modUtf16.length
    const dmp = Buffer.alloc(totalLen)
    dmp.write('MDMP', 0, 'ascii')
    dmp.writeUInt32LE(2, 8) // NumberOfStreams
    dmp.writeUInt32LE(32, 12) // StreamDirectoryRva

    // Stream 0: ExceptionStream (type 6)
    dmp.writeUInt32LE(6, 32)
    dmp.writeUInt32LE(168, 36)
    dmp.writeUInt32LE(excRva, 40)
    // Stream 1: ModuleListStream (type 4)
    dmp.writeUInt32LE(4, 44)
    dmp.writeUInt32LE(4 + 108, 48)
    dmp.writeUInt32LE(modListRva, 52)

    // ExceptionStream payload: ThreadId=42, ExceptionCode=0xC0000005, Address=0x180001250
    dmp.writeUInt32LE(42, excRva)
    dmp.writeUInt32LE(0xc0000005, excRva + 8)
    dmp.writeBigUInt64LE(0x180001250n, excRva + 24)

    // ModuleList payload: 1 module at Base=0x180000000, Size=0x50000, TimeDateStamp=0x67501234 @ +16, ModuleNameRva @ +20
    dmp.writeUInt32LE(1, modListRva)
    dmp.writeBigUInt64LE(0x180000000n, modListRva + 4)
    dmp.writeUInt32LE(0x50000, modListRva + 4 + 8)
    dmp.writeUInt32LE(0x67501234, modListRva + 4 + 16)
    dmp.writeUInt32LE(modNameRva, modListRva + 4 + 20)

    // Module name MINIDUMP_STRING
    dmp.writeUInt32LE(modUtf16.length, modNameRva)
    modUtf16.copy(dmp, modNameRva + 4)

    fs.writeFileSync(path.join(crDir, 'Crash_2026-12-15.dmp'), dmp)
    fs.writeFileSync(
      path.join(buildDir, 'MyCustom_64.map'),
      [
        ' Timestamp is 67501234 (Sun Dec 15 15:00:00 2026)',
        ' Preferred load address is 0000000180000000',
        ' 0001:00000200       scsf_BadStudy              0000000180001200 f   MyCustom.obj',
      ].join('\n'),
      'utf8'
    )

    try {
      const res = inspectCrashDumps({ sierraRootDir: tmp, cacheDir: path.join(tmp, 'cache') })
      expect(res.memoryStreamsRead).toBe(false)
      expect(res.exceptionName).toBe('STATUS_ACCESS_VIOLATION')
      expect(res.faultingModule?.name).toBe('MyCustom_64.dll')
      expect(res.faultingModule?.likelyCustomStudyDll).toBe(true)
      expect(res.faultingModule?.relativeOffsetHex).toBe('0x1250')
      expect(res.faultingModule?.resolvedMapSymbol).toBe('scsf_BadStudy+0x50')

      // Verify mismatched PE TimeDateStamp refuses to attribute wrong symbol from stale/remote .map
      fs.writeFileSync(
        path.join(buildDir, 'MyCustom_64.map'),
        [
          ' Timestamp is 11111111 (stale build)',
          ' Preferred load address is 0000000180000000',
          ' 0001:00000200       scsf_WrongStudy            0000000180001200 f   MyCustom.obj',
        ].join('\n'),
        'utf8'
      )
      const resMismatch = inspectCrashDumps({ sierraRootDir: tmp, cacheDir: path.join(tmp, 'cache') })
      expect(resMismatch.faultingModule?.resolvedMapSymbol).toBeUndefined()
      expect(resMismatch.faultingModule?.mapTimestampMismatch).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
