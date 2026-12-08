import type { IRKind } from './ir.js'

export type FormatId =
  | 'sharegpt'
  | 'openai-messages'
  | 'alpaca'
  | 'dpo'
  | 'completion'
  | 'vicuna'
  | 'chatml-text'
  | 'hf-conversations'
  | 'jsonl-docs'
  | 'txt'

export interface FormatSpec {
  id: FormatId
  label: string
  kinds: IRKind[]
  ext: 'jsonl' | 'txt'
}

const CONVERSATIONAL: IRKind[] = ['chat', 'instruction']

export const FORMATS: Record<FormatId, FormatSpec> = {
  'sharegpt': { id: 'sharegpt', label: 'ShareGPT', kinds: CONVERSATIONAL, ext: 'jsonl' },
  'openai-messages': { id: 'openai-messages', label: 'OpenAI messages', kinds: ['chat', 'instruction', 'completion'], ext: 'jsonl' },
  'alpaca': { id: 'alpaca', label: 'Alpaca', kinds: ['instruction', 'chat'], ext: 'jsonl' },
  'dpo': { id: 'dpo', label: 'DPO / preference', kinds: ['preference'], ext: 'jsonl' },
  'completion': { id: 'completion', label: 'Prompt / completion', kinds: ['completion', 'chat', 'instruction'], ext: 'jsonl' },
  'vicuna': { id: 'vicuna', label: 'Vicuna text', kinds: CONVERSATIONAL, ext: 'jsonl' },
  'chatml-text': { id: 'chatml-text', label: 'ChatML text', kinds: CONVERSATIONAL, ext: 'jsonl' },
  'hf-conversations': { id: 'hf-conversations', label: 'Hugging Face conversations', kinds: CONVERSATIONAL, ext: 'jsonl' },
  'jsonl-docs': { id: 'jsonl-docs', label: 'JSONL documents', kinds: ['corpus'], ext: 'jsonl' },
  'txt': { id: 'txt', label: 'Plain text', kinds: ['corpus'], ext: 'txt' },
}

export const ALL_FORMATS: FormatSpec[] = Object.values(FORMATS)

export function isFormatId(value: string): value is FormatId {
  return value in FORMATS
}

export function targetsForKind(kind: IRKind): FormatSpec[] {
  return ALL_FORMATS.filter((format) => format.kinds.includes(kind))
}

export function formatSupportsKind(format: FormatId, kind: IRKind): boolean {
  return FORMATS[format].kinds.includes(kind)
}

export type UnsupportedPolicy = 'drop' | 'stringify' | 'error'

export interface ConvertOpts {
  /** Tool calls and images in a target that cannot hold them. Images can only be dropped or rejected. */
  onUnsupported?: UnsupportedPolicy
  /** System prompt in a target without a system slot (Alpaca, prompt/completion). */
  system?: 'prepend' | 'drop'
}

export const DEFAULT_OPTS: Required<ConvertOpts> = {
  onUnsupported: 'stringify',
  system: 'prepend',
}

export type WarningCode =
  | 'tool_calls_dropped'
  | 'tool_calls_stringified'
  | 'image_dropped'
  | 'system_relocated'
  | 'system_dropped'
  | 'turns_folded'

export interface ConversionReport {
  records: number
  warnings: { code: WarningCode; count: number }[]
  /** True when any record lost information on the way. */
  isLossy: boolean
}

const LOSSY_CODES = new Set<WarningCode>(['tool_calls_dropped', 'image_dropped', 'system_dropped', 'turns_folded'])

export class ReportBuilder {
  private readonly counts = new Map<WarningCode, number>()
  records = 0

  warn(code: WarningCode, count = 1): void {
    this.counts.set(code, (this.counts.get(code) ?? 0) + count)
  }

  build(): ConversionReport {
    const warnings = [...this.counts.entries()].map(([code, count]) => ({ code, count }))
    return { records: this.records, warnings, isLossy: warnings.some((warning) => LOSSY_CODES.has(warning.code)) }
  }
}
