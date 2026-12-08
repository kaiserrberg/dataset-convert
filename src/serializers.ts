import { contentToText, type ContentPart, type InstanceIR, type IRRecord, type Message } from './ir.js'
import { type ConvertOpts, DEFAULT_OPTS, type FormatId, formatSupportsKind, type ReportBuilder } from './formats.js'

type Opts = Required<ConvertOpts>
type Serializer = (record: IRRecord, opts: Opts, report: ReportBuilder) => string

function asInstance(record: IRRecord): InstanceIR {
  if (record.kind === 'corpus') throw new Error('a corpus record cannot be written to an instance format')
  return record
}

/** Turns of a record; a preference pair contributes its prompt and the chosen answer. */
function turnsOf(record: InstanceIR): Message[] {
  if (record.messages) return record.messages
  if (record.preference) return [...record.preference.prompt, record.preference.chosen]
  return []
}

function flatten(message: Message, opts: Opts, report: ReportBuilder): string {
  let text = contentToText(Array.isArray(message.content) ? message.content.filter((part) => part.type === 'text') : message.content)
  if (Array.isArray(message.content) && message.content.some((part) => part.type === 'image')) {
    if (opts.onUnsupported === 'error') throw new Error('images cannot be represented in the target format')
    report.warn('image_dropped')
  }
  if (message.tool_calls?.length) {
    if (opts.onUnsupported === 'error') throw new Error('tool calls cannot be represented in the target format')
    if (opts.onUnsupported === 'drop') {
      report.warn('tool_calls_dropped')
    } else {
      const calls = message.tool_calls.map((call) => `${call.name}(${call.arguments})`).join('\n')
      text = text ? `${text}\n${calls}` : calls
      report.warn('tool_calls_stringified')
    }
  }
  return text
}

/** For targets with no system slot: prepend the system prompt to `text` or drop it. */
function foldSystem(record: InstanceIR, text: string, separator: string, opts: Opts, report: ReportBuilder): string {
  if (!record.system) return text
  if (opts.system === 'drop') {
    report.warn('system_dropped')
    return text
  }
  report.warn('system_relocated')
  return text ? `${record.system}${separator}${text}` : record.system
}

function openaiContent(content: string | ContentPart[]): unknown {
  if (typeof content === 'string') return content
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : { type: 'image_url', image_url: part.detail ? { url: part.url, detail: part.detail } : { url: part.url } },
  )
}

const SHAREGPT_SPEAKER: Record<Message['role'], string> = { user: 'human', assistant: 'gpt', system: 'system', tool: 'tool' }

function writeShareGPT(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const conversations: { from: string; value: string }[] = []
  if (instance.system) conversations.push({ from: 'system', value: instance.system })
  for (const message of turnsOf(instance)) {
    conversations.push({ from: SHAREGPT_SPEAKER[message.role], value: flatten(message, opts, report) })
  }
  return JSON.stringify({ conversations })
}

function writeHfConversations(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const conversations: { role: string; content: string }[] = []
  if (instance.system) conversations.push({ role: 'system', content: instance.system })
  for (const message of turnsOf(instance)) {
    conversations.push({ role: message.role, content: flatten(message, opts, report) })
  }
  return JSON.stringify({ conversations })
}

function writeOpenAI(record: IRRecord): string {
  const instance = asInstance(record)
  const messages: Record<string, unknown>[] = []
  if (instance.system) messages.push({ role: 'system', content: instance.system })
  for (const message of turnsOf(instance)) {
    const out: Record<string, unknown> = { role: message.role, content: openaiContent(message.content) }
    if (message.name) out.name = message.name
    if (message.tool_calls?.length) {
      out.tool_calls = message.tool_calls.map((call) => ({
        id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments },
      }))
    }
    if (message.tool_call_id) out.tool_call_id = message.tool_call_id
    if (message.train != null) out.weight = message.train ? 1 : 0
    messages.push(out)
  }
  return JSON.stringify({ messages })
}

function writeAlpaca(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const turns = turnsOf(instance)
  const userTurns = turns.filter((message) => message.role === 'user')
  if (turns.length > 2 || userTurns.length > 1) report.warn('turns_folded')
  const instruction = userTurns.map((message) => flatten(message, opts, report)).join('\n\n')
  const output = turns.filter((message) => message.role === 'assistant').map((message) => flatten(message, opts, report)).join('\n\n')
  return JSON.stringify({ instruction: foldSystem(instance, instruction, '\n\n', opts, report), input: '', output })
}

function writeDpo(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const pair = instance.preference
  if (!pair) {
    report.warn('turns_folded')
    return JSON.stringify({ prompt: turnsOf(instance).map((message) => flatten(message, opts, report)).join('\n'), chosen: '', rejected: '' })
  }
  const prompt: { role: string; content: string }[] = []
  if (instance.system) prompt.push({ role: 'system', content: instance.system })
  for (const message of pair.prompt) prompt.push({ role: message.role, content: flatten(message, opts, report) })
  return JSON.stringify({ prompt, chosen: flatten(pair.chosen, opts, report), rejected: flatten(pair.rejected, opts, report) })
}

function writeCompletion(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const turns = turnsOf(instance)
  if (turns.length > 2) report.warn('turns_folded')
  const prompt = turns.filter((message) => message.role !== 'assistant').map((message) => flatten(message, opts, report)).join('\n')
  const completion = turns.filter((message) => message.role === 'assistant').map((message) => flatten(message, opts, report)).join('\n')
  return JSON.stringify({ prompt: foldSystem(instance, prompt, '\n', opts, report), completion })
}

function writeChatml(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const blocks: string[] = []
  if (instance.system) blocks.push(`<|im_start|>system\n${instance.system}<|im_end|>`)
  for (const message of turnsOf(instance)) blocks.push(`<|im_start|>${message.role}\n${flatten(message, opts, report)}<|im_end|>`)
  return JSON.stringify({ text: blocks.join('\n') })
}

const VICUNA_LABEL: Record<Message['role'], string> = { user: 'USER', assistant: 'ASSISTANT', system: 'SYSTEM', tool: 'TOOL' }

function writeVicuna(record: IRRecord, opts: Opts, report: ReportBuilder): string {
  const instance = asInstance(record)
  const lines: string[] = []
  if (instance.system) lines.push(`SYSTEM: ${instance.system}`)
  for (const message of turnsOf(instance)) lines.push(`${VICUNA_LABEL[message.role]}: ${flatten(message, opts, report)}`)
  return JSON.stringify({ text: lines.join('\n') })
}

function writeJsonlDocs(record: IRRecord): string {
  if (record.kind !== 'corpus') throw new Error('an instance record cannot be written to a corpus format')
  const out: Record<string, unknown> = { text: record.text }
  if (record.lang) out.lang = record.lang
  if (record.source) out.source = record.source
  if (record.url) out.url = record.url
  if (record.meta) out.meta = record.meta
  return JSON.stringify(out)
}

function writeTxt(record: IRRecord): string {
  if (record.kind !== 'corpus') throw new Error('an instance record cannot be written to a corpus format')
  return record.text
}

export const SERIALIZERS: Record<FormatId, Serializer> = {
  'sharegpt': writeShareGPT,
  'hf-conversations': writeHfConversations,
  'openai-messages': writeOpenAI,
  'alpaca': writeAlpaca,
  'dpo': writeDpo,
  'completion': writeCompletion,
  'chatml-text': writeChatml,
  'vicuna': writeVicuna,
  'jsonl-docs': writeJsonlDocs,
  'txt': writeTxt,
}

export function serializeRecord(format: FormatId, record: IRRecord, opts: ConvertOpts, report: ReportBuilder): string {
  if (!formatSupportsKind(format, record.kind)) {
    throw new Error(`format "${format}" cannot represent a "${record.kind}" record`)
  }
  return SERIALIZERS[format](record, { ...DEFAULT_OPTS, ...opts }, report)
}
