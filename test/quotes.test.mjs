// 0.7.1：引号里的字不删、破引号不删、删完不留落单的分号。
// 这几条都是拿真实会话审计出来的：技术文本里引用「好」「嗯」这个字的时候，
// 旧规则会把被引用的那个字删掉，剩一个孤零零的引号（`0 " and 0 "`）。
import test from 'node:test'
import assert from 'node:assert/strict'

import { stripFillers } from '../lib/core.mjs'

test('双引号里的字不动，引号保持配对', () => {
  const before = 'The test session has 0 "好" and 0 "嗯" → nothing to strip.'
  const r = stripFillers(before, ['好', '嗯'])
  assert.equal(r.removed, 0)
  assert.equal(r.text, before)
})

test('弯引号里的字不动', () => {
  const before = '她问的是“好”这个字为什么多。'
  const r = stripFillers(before, ['好'])
  assert.equal(r.removed, 0)
  assert.equal(r.text, before)
})

test('引号只有一半（跨行断开）时，挨着引号的那个字也不删', () => {
  const before = '他说"好，那就这样。\n下一行另说。'
  const r = stripFillers(before, ['好'])
  assert.equal(r.removed, 0)
  assert.match(r.text, /"好，那就这样/)
})

test('没引号的成批口头禅照样删', () => {
  const r = stripFillers('好。\n好。\n好。', ['好'])
  assert.equal(r.removed, 3)
  assert.equal(r.text, '')
})

test('「？！」是原文，不被压成「？」', () => {
  const r = stripFillers('标题：肥鱼月经？！肥鱼内分泌系统。\n好。\n好。\n好。', ['好'])
  assert.match(r.text, /月经？！/)
})

test('英文收尾词连分号一起吃掉，行尾不留光秃秃的分号', () => {
  const r = stripFillers('before rotating; good.\nnext line', [], [], ['GOOD'])
  assert.equal(r.removed, 1)
  assert.match(r.text, /^before rotating\n/)
  assert.ok(!r.text.startsWith('before rotating;'))
})

test('句末标点保留：行。good 只删词不删句号', () => {
  const r = stripFillers('行。good\n下一行', [], [], ['GOOD'])
  assert.equal(r.removed, 1)
  assert.match(r.text, /^行。\n/)
})
