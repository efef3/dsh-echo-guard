// 0.7.0：多字词（好嘞 / 嗯嗯 / got it）跟单字走同一套「单独成句才删」的规则。
import test from 'node:test'
import assert from 'node:assert/strict'

import { stripFillers } from '../lib/core.mjs'

test('多字中文词：整行只有它时才删', () => {
  const r = stripFillers('好嘞。\n好嘞。\n好嘞。', ['好嘞'])
  assert.equal(r.removed, 3)
  assert.equal(r.text, '')
})

test('多字中文词在句子里不动（后面还接着内容）', () => {
  const r = stripFillers('好嘞，那就这么办。', ['好嘞'])
  // 「好嘞，」是起话，删掉后面内容还在
  assert.match(r.text, /那就这么办/)
})

test('词里的字不误删：填「好」不碰「好的」「好像」', () => {
  const r = stripFillers('好的。\n好像是这样。', ['好'])
  assert.equal(r.removed, 0)
  assert.equal(r.text, '好的。\n好像是这样。')
})

test('英文短语：整行只有它时删掉', () => {
  const r = stripFillers('got it\n\ngot it\n\ngot it', [], [], ['got it'])
  assert.equal(r.removed, 3)
})

test('英文短语在句子里不动', () => {
  const r = stripFillers('Then got it done and logged.', [], [], ['got it'])
  assert.equal(r.removed, 0)
})

test('删完只剩多字词的那一行整行清掉', () => {
  const r = stripFillers('先看这个。\n好嘞。\n再看那个。', ['好嘞'])
  assert.match(r.text, /先看这个/)
  assert.match(r.text, /再看那个/)
  assert.ok(!r.text.includes('好嘞'))
})
