#!/usr/bin/env node
// 先量再开（0.6.4）：拿一个会话文件跑一遍现行规则，看会命中多少、删多少、抽几条对照。
// 只读，不改任何东西。
//
// 用法：
//   node tools/audit.mjs "会话.v4.jsonl.zstd"
//   node tools/audit.mjs "会话.v4.jsonl.zstd" --samples 10
//   node tools/audit.mjs "会话.v4.jsonl.zstd" --json
//
// 可配：--fillers 好,嗯 --min 好=3,嗯=3 --sentence 用 --standalone GOOD --draft 2

import fs from 'node:fs'
import zlib from 'node:zlib'

import { findBurst, stripFillers, capDraftLines } from '../lib/core.mjs'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--'))
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt
}
const json = args.includes('--json')
const samples = Number(flag('samples', '5'))

if (!file) {
  console.error('用法：node tools/audit.mjs "会话文件.v4.jsonl.zstd" [--samples 5] [--json]')
  process.exit(2)
}
if (!fs.existsSync(file)) {
  console.error(`找不到文件：${file}`)
  process.exit(2)
}

const fillers = String(flag('fillers', '好,嗯')).split(',').map((s) => s.trim()).filter(Boolean)
const minPairs = String(flag('min', '好=3,嗯=3')).split(',').map((s) => s.split('=')).filter((p) => p.length === 2)
const minCounts = Object.fromEntries(minPairs.map(([w, n]) => [w.trim(), Number(n)]))
const sentenceFillers = String(flag('sentence', '用')).split(',').map((s) => s.trim()).filter(Boolean)
const standalone = String(flag('standalone', 'GOOD')).split(',').map((s) => s.trim()).filter(Boolean)
const draftKeep = Number(flag('draft', '2'))

function readLines(p) {
  const buf = fs.readFileSync(p)
  let text
  if (/\.zst$|\.zstd$/i.test(p)) text = zlib.zstdDecompressSync(buf).toString('utf8')
  else text = buf.toString('utf8')
  return text.split('\n').filter((l) => l.trim() !== '')
}

const hits = []
let total = 0
let skippedTool = 0
for (const line of readLines(file)) {
  let e
  try { e = JSON.parse(line) } catch { continue }
  if (e.type !== 'assistant/message') continue
  if (e.surfaceOp !== undefined && e.surfaceOp !== 'append') continue
  const content = e.data?.message?.content
  if (!Array.isArray(content)) continue
  if (content.some((b) => b && b.type === 'tool-call')) { skippedTool += 1; continue }
  const idx = content.findIndex((b) => b && b.type === 'reasoning' && typeof b.text === 'string')
  if (idx < 0) continue
  const before = content[idx].text
  if (before.trim() === '') continue
  total += 1

  let after = before
  let reason = ''
  const drafted = capDraftLines(after, draftKeep)
  if (drafted.removed > 0) { after = drafted.text; reason = `草稿行×${drafted.removed}` }
  const word = stripFillers(after, [], [], standalone)
  if (word.removed > 0) { after = word.text; reason = reason ? `${reason} + 整行词×${word.removed}` : `整行词×${word.removed}` }
  const burst = findBurst(after, fillers, { minCount: Math.max(1, Math.min(...Object.values(minCounts))), minCounts, sentenceFillers })
  if (burst) {
    const st = stripFillers(after, burst.words, sentenceFillers)
    if (st.removed > 0) {
      after = st.text
      reason = reason ? `${reason} + 删字×${st.removed}` : `删字×${st.removed}`
    }
  }
  if (after === before) continue
  hits.push({ seq: e.seq, time: e.time, turn: e.data?.turn, reason, before, after, keep: after.length / before.length })
}

const keepAvg = hits.reduce((a, h) => a + h.keep, 0) / (hits.length || 1)
const summary = {
  file,
  audited: total,
  skippedTool,
  hits: hits.length,
  hitRate: total === 0 ? 0 : hits.length / total,
  avgKeep: keepAvg,
  under90: hits.filter((h) => h.keep < 0.9).length,
  under70: hits.filter((h) => h.keep < 0.7).length,
  rules: { draftKeep, fillers, minCounts, sentenceFillers, standalone }
}

if (json) {
  console.log(JSON.stringify({ summary, samples: hits.slice(0, samples) }, null, 2))
  process.exit(0)
}

const pct = (x) => `${(x * 100).toFixed(1)}%`
console.log(`文件：${file}`)
console.log(`可审计的思考：${total} 条（带工具调用的步跳过 ${skippedTool} 条）`)
console.log(`会命中：${hits.length} 条（${pct(summary.hitRate)}）`)
console.log(`平均保留：${pct(keepAvg)}`)
console.log(`保留不到 90% 的：${summary.under90} 条；不到 70% 的：${summary.under70} 条`)
if (hits.length === 0) {
  console.log('\n这个会话上一条都不会动。')
  process.exit(0)
}
console.log(`\n抽样（前 ${Math.min(samples, hits.length)} 条，只看差异附近）：`)
for (const h of hits.slice(0, Math.max(0, samples))) {
  const b = h.before
  const a = h.after
  let i = 0
  while (i < a.length && a[i] === b[i]) i += 1
  const from = Math.max(0, i - 80)
  console.log(`\n— seq ${h.seq} · ${new Date(h.time).toLocaleString('zh-CN', { hour12: false })} · ${h.reason} · 保留 ${pct(h.keep)}`)
  console.log(`  改前：…${b.slice(from, i + 80).replace(/\n/g, ' ⏎ ')}`)
  console.log(`  改后：…${a.slice(from, i + 80).replace(/\n/g, ' ⏎ ')}`)
}
console.log('\n只打印，不改任何文件。')

// ── 词表建议（0.6.6）：整行只有一个短词的那些，按次数排出来 ────────────────
if (args.includes('--suggest')) {
  const words = new Map()
  let blocks = 0
  for (const line of readLines(file)) {
    let e
    try { e = JSON.parse(line) } catch { continue }
    if (e.type !== 'assistant/message') continue
    const content = e.data?.message?.content
    if (!Array.isArray(content)) continue
    const idx = content.findIndex((b) => b && b.type === 'reasoning' && typeof b.text === 'string')
    if (idx < 0) continue
    blocks += 1
    const seen = new Set()
    for (const raw of content[idx].text.split('\n')) {
      const t = raw.trim().replace(/[。．.!！?？,，、;；:：]+$/u, '').trim()
      if (t === '' || t.length > 6) continue
      const isCJK = /^[\u4e00-\u9fff]{1,3}$/u.test(t)
      const isLatin = /^[A-Za-z][A-Za-z']{0,12}(?: [A-Za-z']{1,12}){0,2}$/u.test(t)
      if (!isCJK && !isLatin) continue
      const key = t.toLowerCase()
      const rec = words.get(key) ?? { word: t, count: 0, blocks: 0 }
      rec.count += 1
      if (!seen.has(key)) { seen.add(key); rec.blocks += 1 }
      words.set(key, rec)
    }
  }
  const ranked = [...words.values()].sort((a, b) => b.count - a.count).slice(0, 15)
  console.log('\n## 词表建议：整行只有一个短词的高频项')
  console.log('')
  if (ranked.length === 0) {
    console.log('没找到整行只有一个短词的情况。')
  } else {
    console.log('| 词 | 出现次数 | 涉及多少条思考 |')
    console.log('|---|---|---|')
    for (const r of ranked) console.log(`| ${r.word} | ${r.count} | ${r.blocks} / ${blocks} |`)
    console.log('')
    // 结构标记不是口头禅，别推荐（她那种 Draft/Final/Plan 是流程词）
    const STRUCT = new Set(['draft', 'final', 'plan', 'answer', 'steps', 'short', 'warm', 'note', 'reply', 'say', 'ask', 'output', 'run', 'todo', 'next', '选', '短', '草稿', '正文'])
    const cand = ranked.filter((r) => r.count >= 3 && r.blocks >= 2 && r.blocks / blocks < 0.5 && !STRUCT.has(r.word.toLowerCase()))
    if (cand.length > 0) {
      console.log('看着像口头禅的候选（出现 ≥3 次、分布在多条思考里、又不是每条都有）：')
      console.log(`  fillers: [${cand.map((r) => JSON.stringify(r.word)).join(', ')}]`)
      console.log('挑你要的，别整行照抄——「对」「行」「是」这种有实际意思，删了会改话。')
    }
  }
}

