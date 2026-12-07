import test from 'node:test'
import assert from 'node:assert/strict'
import { stripFillers, capDraftLines } from '../lib/core.mjs'

test('英文词按中文规矩删：破折号整段、单独成句、不分大小写', () => {
  const cases = [
    ['— good.', ''],
    ['good.', ''],
    ['Good.', ''],
    ['GOOD!', ''],
    ['行。good', '行。']
  ]
  for (const [src, want] of cases) {
    const r = stripFillers(src, [], [], ['GOOD'])
    assert.equal(r.text, want, src)
  }
})

test('英文词在词组里不动', () => {
  for (const s of ['good point, but no.', 'Good idea, but no.', 'a good day']) {
    const r = stripFillers(s, [], [], ['GOOD'])
    assert.equal(r.text, s, s)
  }
})

test('草稿行封顶：中英标记都认，只留最后两条', () => {
  const text = 'USE: one\n用：「二」\nUSE: three\ngood stuff\nuse: four\n用：「五」'
  const r = capDraftLines(text, 2)
  assert.equal(r.removed, 3)
  assert.equal(r.text, 'good stuff\nuse: four\n用：「五」')
})

test('草稿行不超过两条就不动', () => {
  const text = '用：「一」\n用：「二」'
  assert.deepEqual(capDraftLines(text, 2), { text, removed: 0 })
})
