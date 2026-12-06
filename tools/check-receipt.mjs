// 核一次：替换消息开头那三个零宽字符还在不在（分词器吃掉的话就查不到）。
// 只读会话文件，不写任何东西。
// 用法：node tools/check-receipt.mjs <session.v4.jsonl.zstd> [--expect 3]
import fs from 'node:fs'
import zlib from 'node:zlib'

const file = process.argv[2]
if (!file) {
  console.error('用法：node tools/check-receipt.mjs <session.v4.jsonl.zstd> [--expect 3]')
  process.exit(1)
}
const expectIdx = process.argv.indexOf('--expect')
const expect = expectIdx > 0 ? Number(process.argv[expectIdx + 1]) || 3 : 3
const MARK = '\u200B'

const raw = fs.readFileSync(file)
let text
try {
  text = zlib.zstdDecompressSync(raw).toString('utf8')
} catch (error) {
  console.error(`解不开这个会话文件：${String(error.message)}`)
  process.exit(2)
}

const lines = text.split('\n').filter((l) => l.trim() !== '')
let replacements = 0
let withMark = 0
let shortMark = 0
const samples = []

for (const line of lines) {
  let ev
  try { ev = JSON.parse(line) } catch { continue }
  if (ev.type !== 'assistant/message') continue
  const id = String(ev.data?.message?.id || '')
  if (!/^(thinking-guard-rewrite|echo-guard)/.test(id)) continue
  replacements += 1
  const content = Array.isArray(ev.data?.message?.content) ? ev.data.message.content : []
  const first = content[0]?.text || content.find((b) => typeof b?.text === 'string')?.text || ''
  let n = 0
  while (first[n] === MARK) n += 1
  if (n >= expect) withMark += 1
  else { shortMark += 1; if (samples.length < 5) samples.push({ seq: ev.seq, id, found: n }) }
}

console.log(`文件：${file}`)
console.log(`替换消息：${replacements} 条`)
console.log(`开头有 ${expect} 个零宽字符：${withMark} 条`)
console.log(`不够 ${expect} 个：${shortMark} 条`)
for (const s of samples) console.log(`  seq ${s.seq} ${s.id} 实际 ${s.found} 个`)
console.log(shortMark === 0
  ? '结论：零宽回执照旧进得了历史，不用改。'
  : '结论：有回执被吃掉的迹象，得换可见标记或者换个位置放。')
