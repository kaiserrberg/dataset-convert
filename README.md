# dataset-convert

Converts LLM training data between the formats people actually ship it in. Every format is parsed into one intermediate record and written back out from it, so adding a format means one parser and one writer, not a converter for every pair.

Supported formats:

| id | shape | record kinds |
|---|---|---|
| `sharegpt` | `{"conversations":[{"from":"human","value":"…"}]}` | chat, instruction |
| `hf-conversations` | `{"conversations":[{"role":"user","content":"…"}]}` | chat, instruction |
| `openai-messages` | `{"messages":[…]}` with tool calls, images and `weight` | chat, instruction, completion |
| `alpaca` | `{"instruction","input","output"}` | instruction, chat |
| `dpo` | `{"prompt","chosen","rejected"}` | preference |
| `completion` | `{"prompt","completion"}` | completion, chat, instruction |
| `chatml-text` | `{"text":"<\|im_start\|>user\n…<\|im_end\|>"}` | chat, instruction |
| `vicuna` | `{"text":"USER: …\nASSISTANT: …"}` | chat, instruction |
| `jsonl-docs` | `{"text","lang","source","url","meta"}` | corpus |
| `txt` | one document per line | corpus |

Input can be JSONL or a single JSON array.

## CLI

```sh
npx dataset-convert data.jsonl --to openai-messages -o train.jsonl
npx dataset-convert data.json --from alpaca --to sharegpt
cat data.jsonl | npx dataset-convert - --from sharegpt --to chatml-text
```

The source format is detected from the first record when `--from` is omitted. JSONL is streamed line by line, so file size is not a problem. A summary goes to stderr:

```
sharegpt → alpaca: 2 records; system_relocated ×1
```

## Library

```ts
import { PARSERS, convertRecords, detectFormat, parseSourceText } from 'dataset-convert'

const source = detectFormat(text) ?? 'sharegpt'
const records = parseSourceText(source, text)
const { lines, report } = convertRecords(records, 'openai-messages')

if (report.isLossy) console.warn(report.warnings)
```

For large files, `convertStream(lines, from, to, opts, report)` takes any `AsyncIterable<string>` of lines and yields converted lines.

To keep data in its most complete form, store the intermediate records themselves (`serializeIR` / `parseIR`, one JSON object per line) and convert to a training format only when you need it. `normalizeStream` and `serializeStream` cover both directions.

## When a target can't hold something

Not every format can carry tool calls, images or a system prompt. Nothing is lost silently: each conversion returns a report listing what happened, and `isLossy` is set when information was dropped.

| option | values | default |
|---|---|---|
| `onUnsupported` | `stringify` writes tool calls as `name(args)` text; `drop` removes them; `error` throws. Images are dropped, or rejected with `error`. | `stringify` |
| `system` | `prepend` puts the system prompt in front of the instruction or prompt in Alpaca and prompt/completion; `drop` removes it. | `prepend` |

Report codes: `tool_calls_stringified`, `tool_calls_dropped`, `image_dropped`, `system_relocated`, `system_dropped`, `turns_folded` (a multi-turn chat squeezed into a single-turn format).

`openai-messages` is the only format that keeps everything: multimodal content, tool calls and per-turn `weight`.

## Token estimate

`approxRecordTokens(record)` counts about four characters per token. It's fine for sizing a dataset, but not exact enough for billing.

## License

MIT
