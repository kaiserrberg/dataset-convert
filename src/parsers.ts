import type { ContentPart, IRRecord, Message, Role, ToolCall } from './ir.js'
import type { FormatId } from './formats.js'

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value)
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function firstPresent<T>(...values: T[]): T | undefined {
  return values.find((value) => value != null && value !== '')
}

const ROLE_ALIASES: Record<string, Role> = {
  human: 'user', user: 'user', prompter: 'user', client: 'user',
  gpt: 'assistant', chatgpt: 'assistant', assistant: 'assistant', bard: 'assistant', bing: 'assistant', model: 'assistant', bot: 'assistant',
  system: 'system',
  tool: 'tool', observation: 'tool', function: 'tool', function_call: 'tool', tool_call: 'tool',
}

function parseRole(raw: unknown): Role {
  return ROLE_ALIASES[asString(raw).toLowerCase().trim()] ?? 'user'
}

function parseContent(value: unknown): string | ContentPart[] {
  if (!Array.isArray(value)) return asString(value)
  const parts: ContentPart[] = []
  for (const raw of value) {
    const part = asObject(raw)
    const type = asString(part.type)
    if (type === 'text' || typeof part.text === 'string') {
      parts.push({ type: 'text', text: asString(part.text) })
    } else if (type === 'image_url' || type === 'image') {
      const image = asObject(part.image_url)
      const imagePart: ContentPart = { type: 'image', url: asString(firstPresent(image.url, part.url, part.image)) }
      const detail = asString(image.detail)
      if (detail === 'low' || detail === 'high') imagePart.detail = detail
      parts.push(imagePart)
    }
  }
  return parts.length ? parts : ''
}

function parseToolCalls(value: unknown): ToolCall[] | undefined {
  const list = asArray(value)
  if (!list.length) return undefined
  return list.map((raw, index) => {
    const call = asObject(raw)
    const fn = asObject(call.function)
    const args = fn.arguments ?? call.arguments
    return {
      id: asString(firstPresent(call.id, `call_${index}`)),
      name: asString(firstPresent(fn.name, call.name)),
      arguments: typeof args === 'string' ? args : args != null ? JSON.stringify(args) : '',
    }
  })
}

function parseMessage(value: unknown): Message {
  const raw = asObject(value)
  const message: Message = {
    role: parseRole(firstPresent(raw.role, raw.from)),
    content: parseContent(firstPresent(raw.content, raw.value, raw.text)),
  }
  if (raw.name != null) message.name = asString(raw.name)
  const toolCalls = parseToolCalls(raw.tool_calls)
  if (toolCalls) message.tool_calls = toolCalls
  if (raw.tool_call_id != null) message.tool_call_id = asString(raw.tool_call_id)
  if (typeof raw.weight === 'number') message.train = raw.weight > 0
  if (typeof raw.train === 'boolean') message.train = raw.train
  return message
}

/** A leading system turn becomes the record's `system` field. */
function liftSystem(turns: Message[], system?: string): { system?: string; messages: Message[] } {
  const [head, ...rest] = turns
  if (system == null && head?.role === 'system' && typeof head.content === 'string') {
    return { system: head.content, messages: rest }
  }
  return { system, messages: turns }
}

function makeChat(turns: Message[], system?: string, meta?: unknown): IRRecord {
  const lifted = liftSystem(turns, system)
  const record: IRRecord = { kind: 'chat', messages: lifted.messages }
  if (lifted.system != null) record.system = lifted.system
  if (meta != null) record.meta = asObject(meta)
  return record
}

function parseConversational(value: unknown): IRRecord {
  const raw = asObject(value)
  const turns = asArray(firstPresent(raw.conversations, raw.conversation, raw.messages, raw.items, raw.dialog)).map(parseMessage)
  return makeChat(turns, typeof raw.system === 'string' ? raw.system : undefined, raw.meta)
}

function parseAlpaca(value: unknown): IRRecord {
  const raw = asObject(value)
  const instruction = asString(firstPresent(raw.instruction, raw.prompt))
  const input = asString(raw.input)
  const record: IRRecord = {
    kind: 'instruction',
    messages: [
      { role: 'user', content: input ? `${instruction}\n\n${input}` : instruction },
      { role: 'assistant', content: asString(firstPresent(raw.output, raw.response, raw.completion)), train: true },
    ],
  }
  if (typeof raw.system === 'string' && raw.system) record.system = raw.system
  return record
}

function parsePreferenceAnswer(value: unknown): Message {
  if (Array.isArray(value)) return value.map(parseMessage).at(-1) ?? { role: 'assistant', content: '' }
  if (value && typeof value === 'object') return parseMessage(value)
  return { role: 'assistant', content: asString(value), train: true }
}

function parseDpo(value: unknown): IRRecord {
  const raw = asObject(value)
  const promptRaw = firstPresent(raw.prompt, raw.question, raw.input)
  const prompt = Array.isArray(promptRaw) ? promptRaw.map(parseMessage) : [{ role: 'user' as const, content: asString(promptRaw) }]
  const record: IRRecord = {
    kind: 'preference',
    preference: { prompt, chosen: parsePreferenceAnswer(raw.chosen), rejected: parsePreferenceAnswer(raw.rejected) },
  }
  if (typeof raw.system === 'string' && raw.system) record.system = raw.system
  return record
}

function parseCompletion(value: unknown): IRRecord {
  const raw = asObject(value)
  return {
    kind: 'completion',
    messages: [
      { role: 'user', content: asString(firstPresent(raw.prompt, raw.input)) },
      { role: 'assistant', content: asString(firstPresent(raw.completion, raw.output, raw.response)), train: true },
    ],
  }
}

function parseOpenAI(value: unknown): IRRecord {
  const raw = asObject(value)
  return makeChat(asArray(firstPresent(raw.messages, raw.conversations)).map(parseMessage))
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : asString(asObject(value).text)
}

const CHATML_TURN = /<\|im_start\|>\s*(\w+)\s*\n([\s\S]*?)<\|im_end\|>/g

function parseChatmlText(value: unknown): IRRecord {
  const turns: Message[] = []
  for (const match of textOf(value).matchAll(CHATML_TURN)) {
    turns.push({ role: parseRole(match[1]), content: (match[2] ?? '').trim() })
  }
  return makeChat(turns)
}

const VICUNA_LABEL = /^(SYSTEM|USER|ASSISTANT|HUMAN|GPT|TOOL):\s*/i

function parseVicunaText(value: unknown): IRRecord {
  const turns: { role: Role; lines: string[] }[] = []
  for (const line of textOf(value).split('\n')) {
    const label = line.match(VICUNA_LABEL)
    if (label) turns.push({ role: parseRole(label[1]), lines: [line.slice(label[0].length)] })
    else turns.at(-1)?.lines.push(line)
  }
  return makeChat(turns.map((turn) => ({ role: turn.role, content: turn.lines.join('\n').trimEnd() })))
}

function parseJsonlDocs(value: unknown): IRRecord {
  const raw = asObject(value)
  const record: IRRecord = { kind: 'corpus', text: asString(firstPresent(raw.text, raw.content, raw.body, raw.raw)) }
  if (typeof raw.lang === 'string') record.lang = raw.lang
  if (typeof raw.source === 'string') record.source = raw.source
  if (typeof raw.url === 'string') record.url = raw.url
  if (raw.meta != null) record.meta = asObject(raw.meta)
  return record
}

function parseTxt(value: unknown): IRRecord {
  return { kind: 'corpus', text: textOf(value) }
}

export const PARSERS: Record<FormatId, (value: unknown) => IRRecord> = {
  'sharegpt': parseConversational,
  'hf-conversations': parseConversational,
  'openai-messages': parseOpenAI,
  'alpaca': parseAlpaca,
  'dpo': parseDpo,
  'completion': parseCompletion,
  'vicuna': parseVicunaText,
  'chatml-text': parseChatmlText,
  'jsonl-docs': parseJsonlDocs,
  'txt': parseTxt,
}

/** Formats whose lines are raw text rather than JSON. */
export const RAW_LINE_FORMATS: ReadonlySet<FormatId> = new Set<FormatId>(['txt'])
