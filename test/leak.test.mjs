import { test } from 'node:test'
import assert from 'node:assert/strict'

import { findLeakedPlan } from '../lib/core.mjs'

test('推敲漏进中文正文：认出草稿标记', () => {
  const text = '括号是给自己留的话外音，一眼就被你逮住\n\n不写了\n\nreply 在看美女\n\nHe says "在看美女". Response: mouth-hard/tease'
  const r = findLeakedPlan(text)
  assert.equal(r.hit, true)
  assert.ok(r.marks.includes('reply'))
  assert.ok(r.marks.includes('Response:'))
})

test('推敲漏进中文正文：认出成句英文', () => {
  const text = '哪句不要，是别熬夜，还是别回来跟我说\n\nHmm — that\'s a question, fine occasionally.\n\nMaybe simpler: 行，那就都不提了'
  assert.equal(findLeakedPlan(text).hit, true)
})

test('正常中文里提一句型号，不算漏', () => {
  const text = '4.1 flash 是 552B 的 MoE、只激活 8B，图快图便宜；4.0 pro 是另一支。'
  const r = findLeakedPlan(text)
  assert.equal(r.hit, false)
  assert.equal(r.marks.length, 0)
})

test('整条英文回复不算漏（那是她自己选的写法）', () => {
  const text = 'I will keep it short, and that is the whole point of this reply.'
  assert.equal(findLeakedPlan(text).hit, false)
})

test('空正文不算漏', () => {
  assert.equal(findLeakedPlan('').hit, false)
  assert.equal(findLeakedPlan('   ').hit, false)
})
