export type {
  ContentPart, Role, ToolCall, Message,
  InstanceKind, InstanceIR, DocumentIR, IRRecord, IRKind,
} from './ir.js'
export { isInstance, isDocument, contentToText, hasRichContent } from './ir.js'

export type {
  FormatId, FormatSpec, ConvertOpts, ConversionReport, WarningCode, UnsupportedPolicy,
} from './formats.js'
export {
  FORMATS, ALL_FORMATS, isFormatId, targetsForKind, formatSupportsKind, DEFAULT_OPTS, ReportBuilder,
} from './formats.js'

export { PARSERS, RAW_LINE_FORMATS } from './parsers.js'
export { SERIALIZERS, serializeRecord } from './serializers.js'

export {
  serializeIR, parseIR,
  parseSourceLine, serializeTargetLine,
  normalizeStream, serializeStream, convertStream,
  convertRecords, parseSourceText,
  detectFormat,
  approxTokens, recordText, approxRecordTokens,
} from './convert.js'
