// 删字统计（0.6.1）：让“它在干活”看得见。
//
// 只记数，不记录内容：每次真改写成功，累加「删了几个字、几条步骤、哪类字最多」。
// 存成一个小 JSON（默认不写；配了 statsFile 才写）。按天分桶，命令里按最近 N 天汇总。
//
// 文件形状：
//   { since, total: {steps, chars}, words: {"好": 12}, days: { "2026-12-09": {steps, chars, words} } }

import fs from 'node:fs'
import path from 'node:path'

const MAX_WORDS = 40

const today = () => new Date().toISOString().slice(0, 10)

/** 读统计文件；坏文件当空的，不抛。 */
export function readStats(file) {
  const empty = { since: today(), total: { steps: 0, chars: 0, failed: 0 }, words: {}, days: {} }
  if (typeof file !== 'string' || file === '') return empty
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!raw || typeof raw !== 'object') return empty
    return {
      since: typeof raw.since === 'string' ? raw.since : today(),
      total: {
        steps: Number.isSafeInteger(raw.total?.steps) ? raw.total.steps : 0,
        chars: Number.isSafeInteger(raw.total?.chars) ? raw.total.chars : 0,
        failed: Number.isSafeInteger(raw.total?.failed) ? raw.total.failed : 0,
      },
      words: raw.words && typeof raw.words === 'object' ? raw.words : {},
      days: raw.days && typeof raw.days === 'object' ? raw.days : {},
    }
  } catch {
    return empty
  }
}

/**
 * 记一次改写。
 * @param {string} file 统计文件路径（空 = 不记）
 * @param {{chars?:number, words?:Record<string,number>}} entry
 * @returns {object|null} 记完的统计（没记返回 null）
 */
export function recordStats(file, entry) {
  if (typeof file !== 'string' || file === '') return null
  const stats = readStats(file)
  const chars = Number.isSafeInteger(entry?.chars) ? entry.chars : 0
  const day = today()
  const bucket = stats.days[day] ?? { steps: 0, chars: 0, words: {} }
  stats.total.steps += 1
  stats.total.chars += chars
  bucket.steps += 1
  bucket.chars += chars
  for (const [w, n] of Object.entries(entry?.words ?? {})) {
    if (typeof w !== 'string' || w === '' || !Number.isSafeInteger(n) || n <= 0) continue
    stats.words[w] = (stats.words[w] ?? 0) + n
    bucket.words[w] = (bucket.words[w] ?? 0) + n
  }
  stats.days[day] = bucket
  // 词表别无限长
  const words = Object.entries(stats.words).sort((a, b) => b[1] - a[1]).slice(0, MAX_WORDS)
  stats.words = Object.fromEntries(words)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(stats), 'utf8')
  } catch {
    return stats
  }
  return stats
}

/**
 * 汇总最近 days 天。
 * @param {object} stats readStats 的返回
 * @param {number} [days]
 */
export function summarize(stats, days = 7) {
  const out = { steps: 0, chars: 0, words: {}, failed: 0 }
  const keep = []
  for (let i = 0; i < days; i += 1) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)
    keep.push(d)
    const b = stats?.days?.[d]
    if (!b) continue
    out.steps += Number.isSafeInteger(b.steps) ? b.steps : 0
    out.chars += Number.isSafeInteger(b.chars) ? b.chars : 0
    out.failed += Number.isSafeInteger(b.failed) ? b.failed : 0
    for (const [w, n] of Object.entries(b.words ?? {})) {
      if (Number.isSafeInteger(n)) out.words[w] = (out.words[w] ?? 0) + n
    }
  }
  out.top = Object.entries(out.words).sort((a, b) => b[1] - a[1]).slice(0, 5)
  return out
}

/**
 * 记一次写回失败（0.6.4）：被宿主拒了、或者写的时候抛了。
 * 只累加计数，不记内容。
 */
export function recordFailure(file) {
  if (typeof file !== 'string' || file === '') return null
  const stats = readStats(file)
  const day = today()
  const bucket = stats.days[day] ?? { steps: 0, chars: 0, words: {}, failed: 0 }
  stats.total.failed = (stats.total.failed ?? 0) + 1
  bucket.failed = (bucket.failed ?? 0) + 1
  stats.days[day] = bucket
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(stats), 'utf8')
  } catch {
    return stats
  }
  return stats
}

/** 给人看的一段话。 */
export function formatStats(stats, days = 7) {
  if (stats === null || stats === undefined) return '没有统计（statsFile 没配）'
  const s = summarize(stats, days)
  const top = s.top.length === 0 ? '还没有' : s.top.map(([w, n]) => `${w}×${n}`).join('、')
  const failLine = s.failed > 0 ? `，写回失败 ${s.failed} 次` : ''
  const totalFail = (stats.total?.failed ?? 0) > 0 ? ` / 失败 ${stats.total.failed} 次` : ''
  return [
    `最近 ${days} 天：改写 ${s.steps} 步，删掉 ${s.chars} 个字${failLine}。`,
    `最常删的：${top}`,
    `累计（自 ${stats.since}）：${stats.total.steps} 步 / ${stats.total.chars} 个字${totalFail}。`,
  ].join('\n')
}
