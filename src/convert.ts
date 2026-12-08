import { contentToText, type IRRecord, type Message } from './ir.js'
import { type ConvertOpts, type ConversionReport, type FormatId, ReportBuilder } from './formats.js'
import { PARSERS, RAW_LINE_FORMATS } from './parsers.js'
import { serializeRecord } from './serializers.js'

/** Canonical form: one IR record per JSON line. Lossless, so it is the format to store. */
export function serializeIR(record: IRRecord): string {
  return JSON.stringify(record)
}

export function parseIR(line: string): IRRecord | null {
  const trimmed = line.trim()
  return trimmed ? (JSON.parse(trimmed) as IRRecord) : null
}

export function parseSourceLine(format: FormatId, line: string): IRRecord | null {
  if (RAW_LINE_FORMATS.has(format)) return line ? PARSERS[format](line) : null
  const trimmed = line.trim()
  return trimmed ? PARSERS[format](JSON.parse(trimmed)) : null
}

export function serializeTargetLine(format: FormatId, record: IRRecord, opts: ConvertOpts, report: ReportBuilder): string {
  report.records++
  return serializeRecord(format, record, opts, report)
}

/** Source-format lines in, canonical IR lines out. */
export async function* normalizeStream(lines: AsyncIterable<string>, sourceFormat: FormatId): AsyncIterable<string> {
  for await (const line of lines) {
    const record = parseSourceLine(sourceFormat, line)
    if (record) yield serializeIR(record)
  }
}

/** Canonical IR lines in, target-format lines out. Warnings accumulate in `report`. */
export async function* serializeStream(
  canonicalLines: AsyncIterable<string>,
  target: FormatId,
  opts: ConvertOpts,
  report: ReportBuilder,
): AsyncIterable<string> {
  for await (const line of canonicalLines) {
    const record = parseIR(line)
    if (record) yield serializeTargetLine(target, record, opts, report)
  }
}

/** Source-format lines straight to target-format lines, without an intermediate file. */
export async function* convertStream(
  lines: AsyncIterable<string>,
  sourceFormat: FormatId,
  target: FormatId,
  opts: ConvertOpts,
  report: ReportBuilder,
): AsyncIterable<string> {
  for await (const line of lines) {
    const record = parseSourceLine(sourceFormat, line)
    if (record) yield serializeTargetLine(target, record, opts, report)
  }
}

export function convertRecords(
  records: Iterable<IRRecord>,
  target: FormatId,
  opts: ConvertOpts = {},
): { lines: string[]; report: ConversionReport } {
  const report = new ReportBuilder()
  const lines = [...records].map((record) => serializeTargetLine(target, record, opts, report))
  return { lines, report: report.build() }
}

/** A whole source text — a JSON array or JSONL — as IR records. */
export function parseSourceText(format: FormatId, text: string): IRRecord[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (!RAW_LINE_FORMATS.has(format) && trimmed.startsWith('[')) {
    return (JSON.parse(trimmed) as unknown[]).map((value) => PARSERS[format](value))
  }
  return trimmed.split('\n').flatMap((line) => parseSourceLine(format, line) ?? [])
}

/** Guesses the format from the first record of a sample; `null` when the shape is unknown. */
export function detectFormat(sampleText: string): FormatId | null {
  const sample = sampleText.trim()
  if (!sample) return null
  let probe: unknown
  try {
    probe = sample.startsWith('[') ? (JSON.parse(sample) as unknown[])[0] : JSON.parse(sample.split('\n')[0] ?? '')
  } catch {
    return 'txt'
  }
  if (probe == null || typeof probe !== 'object' || Array.isArray(probe)) return 'jsonl-docs'
  const record = probe as Record<string, unknown>
  if ('chosen' in record && 'rejected' in record) return 'dpo'
  if (Array.isArray(record.messages)) return 'openai-messages'
  if (Array.isArray(record.conversations)) {
    const firstTurn = record.conversations[0]
    return firstTurn && typeof firstTurn === 'object' && 'from' in firstTurn ? 'sharegpt' : 'hf-conversations'
  }
  if ('instruction' in record) return 'alpaca'
  if ('prompt' in record && 'completion' in record) return 'completion'
  if (typeof record.text === 'string') {
    if (record.text.includes('<|im_start|>')) return 'chatml-text'
    if (/^(SYSTEM|USER|ASSISTANT):/m.test(record.text)) return 'vicuna'
    return 'jsonl-docs'
  }
  if ('content' in record) return 'jsonl-docs'
  return null
}

/** Rough token count at about four characters per token. Good for sizing, not for billing. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

function messageText(message: Message): string {
  return contentToText(message.content) + (message.tool_calls?.map((call) => call.name + call.arguments).join('') ?? '')
}

export function recordText(record: IRRecord): string {
  if (record.kind === 'corpus') return record.text
  const parts: string[] = []
  if (record.system) parts.push(record.system)
  for (const message of record.messages ?? []) parts.push(messageText(message))
  if (record.preference) {
    for (const message of record.preference.prompt) parts.push(messageText(message))
    parts.push(messageText(record.preference.chosen), messageText(record.preference.rejected))
  }
  return parts.join('\n')
}

export function approxRecordTokens(record: IRRecord): number {
  return approxTokens(recordText(record))
}
