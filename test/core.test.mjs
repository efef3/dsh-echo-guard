// 核心逻辑的单测：不依赖宿主，直接跑 node --test。
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_FILLERS, countFillers, stripFillers, standalonePattern, isCJKWord } from '../lib/core.mjs'

test('词表默认值', () => {
  assert.deepEqual(DEFAULT_FILLERS, ['好', '嗯'])
})

test('CJK 判定', () => {
  assert.equal(isCJKWord('好'), true)
  assert.equal(isCJKWord('嗯'), true)
  assert.equal(isCJKWord('ok'), false)
  assert.equal(isCJKWord('let me go'), false)
})

test('计数算全部：词里的也算', () => {
  const text = '好像是这样。刚好赶上。挺好。'
  assert.equal(countFillers(text, ['好']), 3)
})

test('删除只删单独成句的：中文', () => {
  const text = '好像是这样。刚好赶上。挺好。好。好。好。好。好。'
  const r = stripFillers(text, ['好'])
  assert.equal(r.counted, 8)
  assert.equal(r.removed, 5)
  assert.ok(!r.text.includes('好。好。'))
  assert.ok(r.text.includes('好像'))
  assert.ok(r.text.includes('刚好'))
  assert.ok(r.text.includes('挺好'))
})

test('删除后不留残标点', () => {
  const r = stripFillers('回：好，我试试。', ['好'])
  assert.equal(r.text, '回：我试试。')
})

test('引号里的删完不留空引号', () => {
  const r = stripFillers('她说「好」然后就走了。', ['好'])
  assert.ok(!r.text.includes('「」'))
})

test('英文：单词边界，不误伤别的词', () => {
  const text = 'OK. OK. OK. OK. OK. Okay then.'
  const r = stripFillers(text, ['OK'])
  assert.equal(r.counted, 6) // 5 个 OK + Okay 里的 OK
  assert.equal(r.removed, 5)
  assert.ok(r.text.includes('Okay'))
})

test('英文短语：整句删掉，不动别处', () => {
  const text = 'Let me go. Let me go. Let me go. Let me go. Let me go.'
  const r = stripFillers(text, ['let me go'])
  assert.equal(r.removed, 5)
  assert.equal(r.text.trim(), '')
})

test('不命中的词表不动文本', () => {
  const text = '这句话里没有那些词。'
  const r = stripFillers(text, ['好', '嗯'])
  assert.equal(r.removed, 0)
  assert.equal(r.text, text)
})

test('standalonePattern 只匹配独立的词', () => {
  const re = standalonePattern('好')
  assert.equal(re.test('好。'), true)
  assert.equal(re.test('好像'), false)
})
