export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; url: string; detail?: 'low' | 'high' }

export type Role = 'system' | 'user' | 'assistant' | 'tool'

export interface ToolCall {
  id: string
  name: string
  /** JSON-encoded arguments, exactly as the model produced them. */
  arguments: string
}

export interface Message {
  role: Role
  content: string | ContentPart[]
  name?: string
  tool_calls?: ToolCall[]
  tool_call_id?: string
  /** Whether the turn counts toward the training loss. Written as `weight` by formats that support it. */
  train?: boolean
}

export type InstanceKind = 'chat' | 'instruction' | 'preference' | 'completion'

export interface InstanceIR {
  kind: InstanceKind
  system?: string
  messages?: Message[]
  preference?: { prompt: Message[]; chosen: Message; rejected: Message }
  meta?: Record<string, unknown>
}

export interface DocumentIR {
  kind: 'corpus'
  text: string
  lang?: string
  source?: string
  url?: string
  meta?: Record<string, unknown>
}

export type IRRecord = InstanceIR | DocumentIR
export type IRKind = IRRecord['kind']

export function isInstance(record: IRRecord): record is InstanceIR {
  return record.kind !== 'corpus'
}

export function isDocument(record: IRRecord): record is DocumentIR {
  return record.kind === 'corpus'
}

export function contentToText(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content
  return content.map((part) => (part.type === 'text' ? part.text : `[image: ${part.url}]`)).join('\n')
}

/** True when a message carries something a text-only format cannot hold: parts, tool calls or a tool reply. */
export function hasRichContent(messages: Message[]): boolean {
  return messages.some(
    (message) => Array.isArray(message.content) || (message.tool_calls?.length ?? 0) > 0 || message.tool_call_id != null,
  )
}
