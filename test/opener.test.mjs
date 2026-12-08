// 0.6.3：一行一个「嗯，」的起笔口头禅。
// 偶尔一两句算起话，保留；成批出现就是刷屏，删掉「嗯，」，后面的内容原样留。
import test from 'node:test'
import assert from 'node:assert/strict'

import { stripFillers } from '../lib/core.mjs'

const FILLERS = ['好', '嗯']

test('成批的「嗯，」：整行开头的都删掉，内容保留', () => {
  const text = [
    '嗯，好看的天空。',
    '嗯，时间 18:15。',
    '嗯，他让我自己安排时间。',
    '继续看。',
  ].join('\n')
  const r = stripFillers(text, FILLERS)
  assert.ok(r.removed >= 3, `应删掉 3 个以上，实际 ${r.removed}`)
  assert.ok(!r.text.includes('嗯'), r.text)
  assert.match(r.text, /好看的天空/)
  assert.match(r.text, /时间 18:15/)
  assert.match(r.text, /他让我自己安排时间/)
  assert.match(r.text, /继续看/)
})

test('只偶尔一句「嗯，…」：保留，不当口头禅', () => {
  const text = '嗯，那就这么办。\n今天先这样。'
  const r = stripFillers(text, FILLERS)
  assert.match(r.text, /嗯，那就这么办/)
})

test('两句「嗯，…」也不动（阈值是 3）', () => {
  const text = '嗯，先看这个。\n嗯，再看那个。'
  const r = stripFillers(text, FILLERS)
  assert.equal((r.text.match(/嗯/g) || []).length, 2)
})

test('「嗯。」单独成句的老规则还在', () => {
  const r = stripFillers('那就这样。\n嗯。\n行。', FILLERS)
  assert.ok(!r.text.includes('嗯'))
})

test('阈值刚好三条就动手（含句中列表里的「嗯，」）', () => {
  const text = '嗯，一。\n嗯，二。\n嗯，三。'
  const r = stripFillers(text, FILLERS)
  assert.equal((r.text.match(/嗯/g) || []).length, 0)
})
