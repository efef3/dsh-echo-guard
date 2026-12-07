// 核心逻辑的单测：不依赖宿主，直接跑 node --test。
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_FILLERS, countFillers, countPerWord, stripFillers, standalonePattern, isCJKWord, findBurst, deletionsByFiller, formatStripReport, capDraftLines } from '../lib/core.mjs'

test('词表默认值', () => {
  assert.deepEqual(DEFAULT_FILLERS, ['好', '嗯', 'OK', 'let me go'])
})

test('英文默认词也能单独清', () => {
  const r = stripFillers('OK. OK. OK. let me go. let me go. let me go.', ['OK', 'let me go'])
  assert.equal(r.removed, 6)
  assert.equal(r.text.trim(), '')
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

test('每个词分开计数', () => {
  const c = countPerWord('好。嗯。好像。嗯哼。', ['好', '嗯'])
  assert.equal(c['好'], 2) // 单独 + 好像
  assert.equal(c['嗯'], 2) // 单独 + 嗯哼
})

test('门槛分开算：好 4 + 嗯 2 不算命中', () => {
  const r = findBurst('好。好。好。好。嗯。嗯。', ['好', '嗯'], { minCounts: { 好: 5, 嗯: 3 }, minCount: 5 })
  assert.equal(r, null)
})

test('门槛分开算：好 够 5 就命中，只算好', () => {
  const r = findBurst('好。好。好。好。好。嗯。', ['好', '嗯'], { minCounts: { 好: 5, 嗯: 3 }, minCount: 5 })
  assert.deepEqual(r.words, ['好'])
  assert.equal(r.count, 5)
})

test('门槛分开算：嗯 够 3 就命中，只删嗯', () => {
  const r = findBurst('好。好。嗯。嗯。嗯。', ['好', '嗯'], { minCounts: { 好: 5, 嗯: 3 }, minCount: 5 })
  assert.deepEqual(r.words, ['嗯'])
  const s = stripFillers('好。好。嗯。嗯。嗯。', r.words)
  assert.equal(s.removed, 3)
  assert.ok(s.text.includes('好'))
})

test('门槛分开算：两个都够就两个都删', () => {
  const r = findBurst('好。好。好。好。好。嗯。嗯。嗯。', ['好', '嗯'], { minCounts: { 好: 5, 嗯: 3 }, minCount: 5 })
  assert.deepEqual(r.words, ['好', '嗯'])
  assert.equal(r.count, 8)
})

test('没配 minCounts 时用统一的 minCount', () => {
  const r = findBurst('好。好。好。', ['好'], { minCount: 3 })
  assert.deepEqual(r.words, ['好'])
})

test('引号里的「…」不删（候选原话）', () => {
  const s = stripFillers('可以应一声。\n\n「嗯。」\n\n或者：「在。」', ['好', '嗯'])
  assert.ok(s.text.includes('「嗯。」'))
  assert.ok(s.text.includes('「在。」'))
  assert.equal(s.removed, 0)
})

test('引号里的“好”不删：用「好」不好', () => {
  const s = stripFillers('用「好」不好。', ['好', '嗯'])
  assert.equal(s.text, '用「好」不好。')
})

test('「嗯，+内容」保留，单独的“嗯。”照删', () => {
  const keep = stripFillers('嗯，这句好。', ['好', '嗯'])
  assert.equal(keep.text, '嗯，这句好。')
  const drop = stripFillers('嗯。嗯。嗯。', ['好', '嗯'])
  assert.equal(drop.removed, 3)
})

test('引号外的收束词照删：他说「好的」就行。好。', () => {
  const s = stripFillers('他说「好的」就行。好。', ['好', '嗯'])
  assert.equal(s.text, '他说「好的」就行。')
  assert.equal(s.removed, 1)
})

// ── 句子档：只按“它自己是一个句子”删（0.5.1） ──────────────────────────────
test('句子档：句末单独的“用。”也删', () => {
  const r = stripFillers('嗯，这样可以。用。', ['好', '嗯'], ['用'])
  assert.equal(r.text, '嗯，这样可以。')
  assert.equal(r.removed, 1)
})

test('句子档：先删填充词，再判句子（“嗯。用。”两遍都要走）', () => {
  const r = stripFillers('嗯。用。', ['好', '嗯'], ['用'])
  assert.equal(r.text, '')
  assert.equal(r.removed, 2)
})

test('句子档：草稿标记“用：”不动', () => {
  const s = '他问洗澡。\n\n用：「去洗，洗完再聊」'
  const r = stripFillers(s, ['好', '嗯'], ['用'])
  assert.equal(r.text, s)
})

test('句子档：动词“用”不动（不用想 / 想了也没用 / 用这个方法）', () => {
  for (const s of ['这个不用想。', '想了也没用。', '用这个方法。', '我 用 这个。']) {
    const r = stripFillers(s, ['好', '嗯'], ['用'])
    assert.equal(r.text, s, s)
  }
})

test('句子档：没配就不动，一个字都不删', () => {
  const r = stripFillers('这样可以。用。', ['好', '嗯'])
  assert.equal(r.text, '这样可以。用。')
})

test('句子档：出现一次就命中，不看次数', () => {
  const hit = findBurst('这样可以。用。', ['好', '嗯'], { sentenceFillers: ['用'] })
  assert.equal(hit !== null, true)
  assert.deepEqual(hit.sentenceWords, ['用'])
})

test('句子档：和普通词一起命中时都算数', () => {
  const hit = findBurst('好。好。好。好。好。这样可以。用。', ['好', '嗯'], { minCounts: { 好: 5 }, sentenceFillers: ['用'] })
  assert.equal(hit !== null, true)
  assert.deepEqual(hit.words, ['好'])
  assert.deepEqual(hit.sentenceWords, ['用'])
})

test('回执明细：每个字各删了几个，词里的不算', () => {
  const before = '好像是这样。好。好。嗯。嗯。用。'
  const r = stripFillers(before, ['好', '嗯'], ['用'])
  const chars = deletionsByFiller(before, r.text, ['好', '嗯', '用'])
  assert.deepEqual(chars, [['好', 2], ['嗯', 2], ['用', 1]])
})

test('回执明细：没删的不列', () => {
  const before = '好像是这样。'
  const r = stripFillers(before, ['好', '嗯'], [])
  assert.deepEqual(deletionsByFiller(before, r.text, ['好', '嗯']), [])
})

test('回执：第一行是明细，换行后面是改后的思考', () => {
  const text = formatStripReport({ seq: 16455, deleted: 3, chars: [['好', 2], ['嗯', 1]], text: '我试试。' })
  const lines = text.split('\n')
  assert.equal(lines[0], '清掉 3 个字：好×2、嗯×1（seq 16455）。原文还在会话日志里。')
  assert.equal(lines[1], '')
  assert.equal(lines[2], '改后的思考：')
  assert.equal(lines[3], '我试试。')
})

test('回执：思考太长只带前一段，并说明还剩多少', () => {
  const long = '甲'.repeat(30)
  const text = formatStripReport({ seq: 1, deleted: 1, chars: [['好', 1]], text: long }, 10)
  assert.ok(text.startsWith('清掉 1 个字：好×1（seq 1）。'))
  assert.ok(text.includes('甲'.repeat(10) + '\n…（后面还有 20 字，见会话日志）'))
})

test('回执：没有可带的思考就只回一行（卡片不展开也不碍事）', () => {
  const text = formatStripReport({ seq: 7, deleted: 1, chars: [['好', 1]], text: '' })
  assert.equal(text, '清掉 1 个字：好×1（seq 7）。原文还在会话日志里。')
  assert.ok(!text.includes('\n'))
})

test('删完收尾：整行只剩收束词或标点的，整行删', () => {
  const a = stripFillers('嗯，好。', ['好', '嗯'])
  assert.equal(a.text, '')
  assert.ok(a.removed > 0)
  const b = stripFillers('好，用。', ['好', '嗯'], ['用'])
  assert.equal(b.text, '')
})

test('原文自己带的空引号不删', () => {
  const s = '这是（「」那个字）的续集'
  const r = stripFillers(s, ['好', '嗯'])
  assert.equal(r.text, s)
})

test('删完收尾不碰正常句子', () => {
  const r = stripFillers('好，我试试。', ['好', '嗯'])
  assert.equal(r.text, '我试试。')
})

test('破折号后面的「嗯」「好」整段删，连破折号一起', () => {
  const cases = [
    ['「尾巴的事我记着」——嗯。', '「尾巴的事我记着」'],
    ['这样就行——好。', '这样就行'],
    ['——好。', '']
  ]
  for (const [src, want] of cases) {
    const r = stripFillers(src, ['好', '嗯'])
    assert.equal(r.text, want, src)
    assert.equal(r.removed, 1, src)
  }
})

test('整段删不动引号里的', () => {
  const s = '「——嗯。」'
  const r = stripFillers(s, ['好', '嗯'])
  assert.equal(r.text, s)
  assert.equal(r.removed, 0)
})
