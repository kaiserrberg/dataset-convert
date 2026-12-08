#!/usr/bin/env node
import { createReadStream, createWriteStream } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { ALL_FORMATS, type ConvertOpts, type FormatId, isFormatId, ReportBuilder } from './formats.js'
import { convertStream, detectFormat, parseSourceText, serializeTargetLine } from './convert.js'

const USAGE = `Usage: dataset-convert <input> --to <format> [options]

Options:
  --to <format>             target format (required)
  --from <format>           source format; detected from the first record when omitted
  -o, --out <file>          output file; stdout when omitted
  --on-unsupported <mode>   tool calls and images the target cannot hold: stringify | drop | error (default: stringify)
  --system <mode>           system prompt in targets without a system slot: prepend | drop (default: prepend)
  --formats                 list formats and exit

Use "-" as <input> to read stdin.`

const SAMPLE_BYTES = 64 * 1024

async function readSample(path: string): Promise<string> {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(SAMPLE_BYTES)
    const { bytesRead } = await file.read(buffer, 0, SAMPLE_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await file.close()
  }
}

function fail(message: string): never {
  process.stderr.write(`dataset-convert: ${message}\n`)
  process.exit(1)
}

function readFormat(value: string | undefined, flag: string): FormatId | undefined {
  if (value === undefined) return undefined
  if (!isFormatId(value)) fail(`unknown ${flag} format "${value}"; run with --formats`)
  return value
}

async function* readStdinLines(): AsyncIterable<string> {
  yield* createInterface({ input: process.stdin, crlfDelay: Infinity })
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'to': { type: 'string' },
      'from': { type: 'string' },
      'out': { type: 'string', short: 'o' },
      'on-unsupported': { type: 'string' },
      'system': { type: 'string' },
      'formats': { type: 'boolean' },
      'help': { type: 'boolean', short: 'h' },
    },
  })

  if (values.formats) {
    for (const format of ALL_FORMATS) process.stdout.write(`${format.id.padEnd(18)} ${format.label} (${format.kinds.join(', ')})\n`)
    return
  }
  const input = positionals[0]
  if (values.help || !input) {
    process.stdout.write(`${USAGE}\n`)
    return
  }

  const target = readFormat(values.to, '--to') ?? fail('--to is required')
  const onUnsupported = values['on-unsupported']
  if (onUnsupported && !['stringify', 'drop', 'error'].includes(onUnsupported)) fail(`--on-unsupported must be stringify, drop or error`)
  if (values.system && !['prepend', 'drop'].includes(values.system)) fail('--system must be prepend or drop')
  const opts: ConvertOpts = {
    onUnsupported: onUnsupported as ConvertOpts['onUnsupported'],
    system: values.system as ConvertOpts['system'],
  }

  const isStdin = input === '-'
  const sample = isStdin ? '' : await readSample(input)
  const source = readFormat(values.from, '--from') ?? (isStdin ? fail('--from is required when reading stdin') : detectFormat(sample))
  if (!source) fail('could not detect the source format; pass --from')

  const out = values.out ? createWriteStream(values.out) : process.stdout
  const report = new ReportBuilder()
  const write = (line: string): void => { out.write(`${line}\n`) }

  if (!isStdin && sample.trimStart().startsWith('[')) {
    for (const record of parseSourceText(source, await readFile(input, 'utf8'))) write(serializeTargetLine(target, record, opts, report))
  } else {
    const lines = isStdin ? readStdinLines() : createInterface({ input: createReadStream(input), crlfDelay: Infinity })
    for await (const line of convertStream(lines, source, target, opts, report)) write(line)
  }
  if (out !== process.stdout) await new Promise<void>((resolve) => out.end(resolve))

  const result = report.build()
  const warnings = result.warnings.map((warning) => `${warning.code} ×${warning.count}`).join(', ')
  process.stderr.write(`${source} → ${target}: ${result.records} records${warnings ? `; ${warnings}` : ''}${result.isLossy ? ' (lossy)' : ''}\n`)
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
