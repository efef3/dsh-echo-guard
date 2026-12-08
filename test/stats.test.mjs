// 0.6.1：删字统计。只记数，不记内容。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { readStats, recordStats, summarize, formatStats } from '../lib/stats.mjs'

const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'eg-stats-'))
  return { file: join(dir, 'stats.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('空文件：读出空统计，不抛', () => {
  const s = readStats('')
  assert.equal(s.total.steps, 0)
  assert.deepEqual(s.words, {})
})

test('坏文件：当空的重来', () => {
  const { file, cleanup } = tmp()
  writeFileSync(file, '{ not json', 'utf8')
  const s = readStats(file)
  assert.equal(s.total.steps, 0)
  cleanup()
})

test('记一次：步数、字数、按词明细都对', () => {
  const { file, cleanup } = tmp()
  recordStats(file, { chars: 5, words: { 好: 3, 嗯: 2 } })
  recordStats(file, { chars: 4, words: { 好: 4 } })
  const s = readStats(file)
  assert.equal(s.total.steps, 2)
  assert.equal(s.total.chars, 9)
  assert.equal(s.words['好'], 7)
  assert.equal(s.words['嗯'], 2)
  cleanup()
})

test('最近 7 天汇总：只算这几天，且给出最常删的', () => {
  const { file, cleanup } = tmp()
  const stats = {
    since: '2026-12-01',
    total: { steps: 10, chars: 100 },
    words: { 好: 9 },
    days: {
      [new Date().toISOString().slice(0, 10)]: { steps: 2, chars: 30, words: { 好: 6, 嗯: 1 } },
    },
  }
  writeFileSync(file, JSON.stringify(stats), 'utf8')
  const s = summarize(readStats(file), 7)
  assert.equal(s.steps, 2)
  assert.equal(s.chars, 30)
  assert.deepEqual(s.top[0], ['好', 6])
  const text = formatStats(readStats(file), 7)
  assert.match(text, /改写 2 步/)
  assert.match(text, /累计/)
  cleanup()
})

test('没配 statsFile：返回空话，不写文件', () => {
  assert.equal(recordStats('', { chars: 1 }), null)
  assert.match(formatStats(null), /没配/)
})
