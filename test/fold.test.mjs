import test from 'node:test'
import assert from 'node:assert/strict'
import { sentences, normalize, findRepeat, foldBody, foldBodyWithCalls, planFoldSpan, describeCall, describeResult, dedupeRepeats, FOLD_DEFAULTS } from '../lib/fold.mjs'
import { createWatcher, STOP_DEFAULTS } from '../lib/stop.mjs'

test('切句：按句末标点和换行，逗号不切', () => {
  assert.deepEqual(sentences('好，先看。再看一眼！\n第三句？'), ['好，先看。', '再看一眼！', '第三句？'])
})

test('归一化：标点和空白不影响“是不是同一句”', () => {
  assert.equal(normalize('好。'), normalize('好 ！'))
  assert.notEqual(normalize('好。'), normalize('好的。'))
})

test('折叠：同一句重复够次数才命中', () => {
  const text = '好。'.repeat(5) + '然后开始说正事，这一段是正文，写得长一点凑够八十个字。'.repeat(3)
  const hit = findRepeat(text)
  assert.notEqual(hit, null)
  assert.equal(hit.count, 5)
})

test('折叠：重复 4 次不命中（默认门槛 5）', () => {
  const text = '好。'.repeat(4) + '正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文。'
  assert.equal(findRepeat(text), null)
})

test('折叠：整段太短不命中', () => {
  assert.equal(findRepeat('好。好。好。好。好。'), null)
})

test('折叠：句句不同时不命中', () => {
  const text = '甲。乙。丙。丁。戊。己。庚。辛。'.repeat(4)
  assert.equal(findRepeat(text), null)
})

test('折叠：可以调门槛', () => {
  const text = '好。'.repeat(3) + '正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文正文。'
  assert.notEqual(findRepeat(text, { minRepeats: 3, minChars: 20 }), null)
})

test('折叠说明：带上次数和占比，不点名谁说的', () => {
  const body = foldBody({ unit: '好', sample: '好。', count: 7, share: 0.5 }, '⟪xx⟫')
  assert.ok(body.startsWith('⟪xx⟫'))
  assert.ok(body.includes('7 次'))
  assert.ok(body.includes('50%'))
})

test('急停：攒不够字数不动', () => {
  const w = createWatcher({ minChars: 400 })
  for (let i = 0; i < 10; i += 1) assert.equal(w.push('好。'), null)
})

test('急停：同一句刷够次数就返回命中，且只报一次', () => {
  const w = createWatcher({ minRepeats: 5, minShare: 0.2, minChars: 20, checkEvery: 1 })
  let hit = null
  for (let i = 0; i < 20 && hit === null; i += 1) hit = w.push('做。')
  assert.notEqual(hit, null)
  assert.equal(w.push('做。'), null, '命中以后不再重复报')
  assert.equal(w.fired, true)
})

test('急停：reset 之后重新开始', () => {
  const w = createWatcher({ minRepeats: 3, minShare: 0.2, minChars: 5, checkEvery: 1 })
  w.push('甲。'); w.push('甲。'); w.push('甲。')
  assert.equal(w.fired, true)
  w.reset()
  assert.equal(w.fired, false)
  assert.equal(w.size(), 0)
})

test('默认值：折叠和急停都不会误触', () => {
  assert.equal(FOLD_DEFAULTS.minRepeats, 5)
  assert.equal(STOP_DEFAULTS.minRepeats, 25)
})


test('跨节点：纯思考步只换自己', () => {
  const entries = [{ seq: 10, type: 'assistant/message' }, { seq: 11, type: 'user/message' }]
  const plan = planFoldSpan(entries, 10, 0)
  assert.deepEqual(plan, { ok: true, span: [10] })
})

test('跨节点：带 2 个工具调用就把它后面 2 条结果一起换', () => {
  const entries = [
    { seq: 10, type: 'assistant/message' },
    { seq: 11, type: 'tool/result' },
    { seq: 12, type: 'tool/result' },
    { seq: 13, type: 'assistant/message' },
  ]
  const plan = planFoldSpan(entries, 10, 2)
  assert.deepEqual(plan, { ok: true, span: [10, 11, 12] })
})

test('跨节点：结果没回来齐就不换', () => {
  const entries = [{ seq: 10, type: 'assistant/message' }, { seq: 11, type: 'tool/result' }]
  const plan = planFoldSpan(entries, 10, 2)
  assert.equal(plan.ok, false)
  assert.equal(plan.have, 1)
  assert.equal(plan.need, 2)
})

test('跨节点：不在 surface 里就不换', () => {
  assert.equal(planFoldSpan([{ seq: 1, type: 'assistant/message' }], 99, 0).ok, false)
})

test('工具调用压成一行，参数太长会截断', () => {
  const line = describeCall({ name: 'bash', arguments: JSON.stringify({ command: 'x'.repeat(200) }) }, 20)
  assert.ok(line.startsWith('bash '))
  assert.ok(line.length <= 30)
  assert.ok(line.endsWith('…'))
})

test('工具结果压成一行，空结果有占位', () => {
  assert.equal(describeResult(''), '（空）')
  assert.equal(describeResult('a\n b'), 'a b')
  assert.ok(describeResult('y'.repeat(50), 10).endsWith('…'))
})

test('带工具调用的折叠说明：有次数、有占比、有每次调用', () => {
  const hit = { unit: '做', sample: '做。', count: 9, share: 0.6 }
  const body = foldBodyWithCalls(hit, [{ name: 'bash', arguments: '{"command":"ls"}' }, { name: 'read', arguments: '{"path":"a"}' }], ['ok', 'file body'], '⟪r⟫')
  assert.ok(body.startsWith('⟪r⟫'))
  assert.ok(body.includes('9 次'))
  assert.ok(body.includes('60%'))
  assert.ok(body.includes('工具调用：'))
  assert.ok(body.includes('1. bash'))
  assert.ok(body.includes('2. read'))
})

test('去重：重复的句子只留第一处，其余原样', () => {
  const src = '好，先看这句。那就这样。那就这样。那就这样。那就这样。那就这样。那就这样。正文继续。'
  const r = dedupeRepeats(src, { minRepeats: 5 })
  assert.equal(r.text, '好，先看这句。那就这样。正文继续。')
  assert.equal(r.removed, 5)
})

test('去重：不够次数不动', () => {
  const src = '那就这样。那就这样。那就这样。正文。'
  const r = dedupeRepeats(src, { minRepeats: 5 })
  assert.equal(r.text, src)
  assert.equal(r.removed, 0)
})

test('去重：每句都不一样就不动', () => {
  const src = '甲。乙。丙。丁。戊。己。'
  assert.equal(dedupeRepeats(src, { minRepeats: 2 }).removed, 0)
})

test('去重：两句话各重复五次，各留一处', () => {
  const src = '甲。甲。甲。甲。甲。乙。乙。乙。乙。乙。'
  const r = dedupeRepeats(src, { minRepeats: 5 })
  assert.equal(r.text, '甲。乙。')
  assert.equal(r.removed, 8)
})

test('去重：换行保留，不会把段落并成一行', () => {
  const src = '甲。\n\n甲。\n\n甲。\n\n甲。\n\n甲。\n\n收尾。'
  const r = dedupeRepeats(src, { minRepeats: 5 })
  assert.ok(r.text.includes('\n'))
  assert.equal(r.removed, 4)
})
