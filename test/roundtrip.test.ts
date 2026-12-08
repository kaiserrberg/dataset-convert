import { describe, expect, test } from 'bun:test'
import {
  PARSERS, convertRecords, detectFormat, parseSourceText,
  serializeIR, parseIR, type IRRecord, type InstanceIR, type Message,
} from '../src/index.js'

describe('detectFormat', () => {
  test('detects each format from a sample line', () => {
    expect(detectFormat('{"conversations":[{"from":"human","value":"hi"}]}')).toBe('sharegpt')
    expect(detectFormat('{"conversations":[{"role":"user","content":"hi"}]}')).toBe('hf-conversations')
    expect(detectFormat('{"messages":[{"role":"user","content":"hi"}]}')).toBe('openai-messages')
    expect(detectFormat('{"instruction":"do x","output":"ok"}')).toBe('alpaca')
    expect(detectFormat('{"prompt":"p","chosen":"a","rejected":"b"}')).toBe('dpo')
    expect(detectFormat('{"prompt":"p","completion":"c"}')).toBe('completion')
    expect(detectFormat('{"text":"a document"}')).toBe('jsonl-docs')
    expect(detectFormat('just raw text, not json')).toBe('txt')
  })
  test('detects a JSON-array source', () => {
    expect(detectFormat('[{"messages":[{"role":"user","content":"hi"}]}]')).toBe('openai-messages')
  })
})

describe('ShareGPT ↔ OpenAI', () => {
  const sharegpt = { conversations: [
    { from: 'system', value: 'You are helpful.' },
    { from: 'human', value: 'Hi' },
    { from: 'gpt', value: 'Hello!' },
  ] }

  test('parses roles + lifts system', () => {
    const ir = PARSERS['sharegpt'](sharegpt) as InstanceIR
    expect(ir.system).toBe('You are helpful.')
    expect(ir.messages).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
    ])
  })

  test('IR → OpenAI messages', () => {
    const ir = PARSERS['sharegpt'](sharegpt)
    const { lines } = convertRecords([ir], 'openai-messages')
    expect(JSON.parse(lines[0]!)).toEqual({ messages: [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
    ] })
  })

  test('ShareGPT round-trips through IR', () => {
    const ir = PARSERS['sharegpt'](sharegpt)
    const { lines } = convertRecords([ir], 'sharegpt')
    const ir2 = PARSERS['sharegpt'](JSON.parse(lines[0]!))
    expect(ir2).toEqual(ir)
  })
})

describe('OpenAI lossless features', () => {
  test('tool_calls + multimodal + weight survive round-trip', () => {
    const oa = { messages: [
      { role: 'user', content: [
        { type: 'text', text: 'what is this?' },
        { type: 'image_url', image_url: { url: 'https://x/y.png', detail: 'high' } },
      ] },
      { role: 'assistant', content: '', weight: 1, tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"cat"}' } },
      ] },
    ] }
    const ir = PARSERS['openai-messages'](oa)
    const { lines, report } = convertRecords([ir], 'openai-messages')
    const back = JSON.parse(lines[0]!)
    expect(back.messages[0].content[1]).toEqual({ type: 'image_url', image_url: { url: 'https://x/y.png', detail: 'high' } })
    expect(back.messages[1].tool_calls[0].function).toEqual({ name: 'lookup', arguments: '{"q":"cat"}' })
    expect(back.messages[1].weight).toBe(1)
    expect(report.isLossy).toBe(false)
  })
})

describe('lossy conversions are reported', () => {
  test('image dropped + tools stringified when going to ShareGPT', () => {
    const ir: IRRecord = { kind: 'chat', messages: [
      { role: 'user', content: [{ type: 'image', url: 'u' }, { type: 'text', text: 'hi' }] },
      { role: 'assistant', content: 'x', tool_calls: [{ id: 'c1', name: 'f', arguments: '{}' }] },
    ] }
    const { report } = convertRecords([ir], 'sharegpt')
    const codes = report.warnings.map((w) => w.code)
    expect(codes).toContain('image_dropped')
    expect(codes).toContain('tool_calls_stringified')
    expect(report.isLossy).toBe(true)
  })
})

describe('Alpaca', () => {
  test('instruction+input → user, output → assistant', () => {
    const ir = PARSERS['alpaca']({ instruction: 'Sum', input: '2,3', output: '5' }) as InstanceIR
    const msgs = ir.messages as Message[]
    expect(msgs[0]).toEqual({ role: 'user', content: 'Sum\n\n2,3' })
    expect(msgs[1]!.content).toBe('5')
  })
  test('chat → Alpaca folds turns', () => {
    const ir: IRRecord = { kind: 'chat', system: 'sys', messages: [
      { role: 'user', content: 'q' }, { role: 'assistant', content: 'a' },
    ] }
    const { lines } = convertRecords([ir], 'alpaca')
    const o = JSON.parse(lines[0]!)
    expect(o.instruction).toBe('sys\n\nq')
    expect(o.output).toBe('a')
  })
})

describe('DPO preference', () => {
  test('parse + serialize', () => {
    const ir = PARSERS['dpo']({ prompt: 'why?', chosen: 'because', rejected: 'idk' }) as InstanceIR
    expect(ir.kind).toBe('preference')
    expect(ir.preference!.chosen.content).toBe('because')
    const { lines } = convertRecords([ir], 'dpo')
    const o = JSON.parse(lines[0]!)
    expect(o.prompt[0]).toEqual({ role: 'user', content: 'why?' })
    expect(o.chosen).toBe('because')
    expect(o.rejected).toBe('idk')
  })
})

describe('completion', () => {
  test('round-trips prompt/completion', () => {
    const ir = PARSERS['completion']({ prompt: 'p', completion: 'c' })
    const { lines } = convertRecords([ir], 'completion')
    expect(JSON.parse(lines[0]!)).toEqual({ prompt: 'p', completion: 'c' })
  })
})

describe('ChatML text', () => {
  test('IR → chatml-text → IR', () => {
    const ir: IRRecord = { kind: 'chat', system: 's', messages: [
      { role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' },
    ] }
    const { lines } = convertRecords([ir], 'chatml-text')
    const text = JSON.parse(lines[0]!).text as string
    expect(text).toContain('<|im_start|>system')
    const ir2 = PARSERS['chatml-text']({ text }) as InstanceIR
    expect(ir2.system).toBe('s')
    expect(ir2.messages).toEqual(ir.messages as Message[])
  })
})

describe('corpus', () => {
  test('jsonl-docs round-trip with metadata', () => {
    const ir = PARSERS['jsonl-docs']({ text: 'doc', lang: 'en', source: 'web' })
    const { lines } = convertRecords([ir], 'jsonl-docs')
    expect(JSON.parse(lines[0]!)).toEqual({ text: 'doc', lang: 'en', source: 'web' })
  })
  test('raw txt parses to corpus', () => {
    const recs = parseSourceText('txt', 'line one\nline two')
    expect(recs).toHaveLength(2)
    expect(recs[0]).toEqual({ kind: 'corpus', text: 'line one' })
  })
})

describe('canonical IR JSONL', () => {
  test('serializeIR/parseIR are inverse', () => {
    const ir: IRRecord = { kind: 'chat', messages: [{ role: 'user', content: 'x' }] }
    expect(parseIR(serializeIR(ir))).toEqual(ir)
    expect(parseIR('   ')).toBeNull()
  })
})

describe('JSON array source', () => {
  test('parseSourceText reads an array of records', () => {
    const recs = parseSourceText('openai-messages', '[{"messages":[{"role":"user","content":"a"}]},{"messages":[{"role":"user","content":"b"}]}]')
    expect(recs).toHaveLength(2)
  })
})

describe('Hugging Face conversations', () => {
  test('written with role/content, not ShareGPT from/value', () => {
    const ir: IRRecord = { kind: 'chat', system: 's', messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }] }
    const { lines } = convertRecords([ir], 'hf-conversations')
    expect(JSON.parse(lines[0]!)).toEqual({ conversations: [
      { role: 'system', content: 's' }, { role: 'user', content: 'q' }, { role: 'assistant', content: 'a' },
    ] })
    expect(detectFormat(lines[0]!)).toBe('hf-conversations')
    expect(PARSERS['hf-conversations'](JSON.parse(lines[0]!))).toEqual(ir)
  })
})

describe('Vicuna text', () => {
  test('tool turns survive a round trip', () => {
    const ir: IRRecord = { kind: 'chat', system: 's', messages: [
      { role: 'user', content: 'q' }, { role: 'tool', content: 'result' }, { role: 'assistant', content: 'a\nline two' },
    ] }
    const { lines } = convertRecords([ir], 'vicuna')
    expect(detectFormat(lines[0]!)).toBe('vicuna')
    expect(PARSERS['vicuna'](JSON.parse(lines[0]!))).toEqual(ir)
  })
})

describe('options', () => {
  const ir: IRRecord = { kind: 'chat', system: 'sys', messages: [
    { role: 'user', content: [{ type: 'text', text: 'q' }, { type: 'image', url: 'u' }] },
    { role: 'assistant', content: 'a', tool_calls: [{ id: 'c', name: 'f', arguments: '{}' }] },
  ] }

  test('system: drop removes the system prompt and marks the result lossy', () => {
    const { lines, report } = convertRecords([ir], 'alpaca', { system: 'drop', onUnsupported: 'drop' })
    const out = JSON.parse(lines[0]!)
    expect(out.instruction).toBe('q')
    expect(out.output).toBe('a')
    expect(report.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['system_dropped', 'image_dropped', 'tool_calls_dropped']))
    expect(report.isLossy).toBe(true)
  })

  test('onUnsupported: error rejects images and tool calls', () => {
    expect(() => convertRecords([ir], 'sharegpt', { onUnsupported: 'error' })).toThrow('images')
  })
})
