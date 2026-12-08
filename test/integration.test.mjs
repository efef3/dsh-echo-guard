// 0.6.1：整条链子的冒烟测试——插件启动、三条命令、统计落盘。
// 用假 ctx/agent/session，不连真宿主。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { apply, queueRewrite, flushRewrites } from '../lib/index.mjs'
import { readStats } from '../lib/stats.mjs'

function boot(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eg-int-'))
  const commands = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on() {},
    plugin() {},
    effect() {},
    commands: { register: (def) => { commands.set(def.name, def); return def } },
  }
  apply(ctx, {
    enabled: true,
    hostCheck: false,
    manual: { enabled: false },
    debugFile: join(dir, 'debug.log'),
    statsFile: join(dir, 'stats.json'),
    leakReport: { enabled: true, reportFile: join(dir, 'leak.md') },
    ...config,
  })
  return { dir, commands, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('启动就注册三条命令', () => {
  const { commands, cleanup } = boot()
  assert.ok(commands.has('echo-guard-status'))
  assert.ok(commands.has('echo-guard-stats'))
  assert.ok(commands.has('echo-guard-leaks'))
  cleanup()
})

test('状态命令说清补丁/角色/统计三件事', () => {
  const { commands, cleanup } = boot({ replaceRole: 'assistant' })
  const out = commands.get('echo-guard-status').handler()
  assert.equal(out.kind, 'success')
  assert.match(out.text, /写回角色：assistant/)
  assert.match(out.text, /统计文件：/)
  cleanup()
})

test('真写一条，统计文件里就有一步', () => {
  const { commands, dir, cleanup } = boot({ replaceRole: 'assistant' })
  const appended = []
  const event = {
    seq: 7,
    type: 'assistant/message',
    data: { turn: 1, step: 1, message: { id: 'a', role: 'assistant', content: [{ type: 'reasoning', text: '好。' }] } },
  }
  const session = {
    id: 's1',
    surface: { nodes: [7] },
    eventAt: (q) => (q === 7 ? event : undefined),
    deriveEventMessage: (e) => e.data.message,
    append(type, payload, intent) { appended.push({ type, payload, intent }); return 1 },
  }
  queueRewrite(session, {
    kind: 'body',
    id: 'echo-guard-7',
    body: '留个说明',
    seq: 7,
    event,
    role: 'assistant',
    stats: { chars: 2, words: { 好: 1 } },
  })
  assert.equal(flushRewrites({ session }, 2, 1), 1)
  assert.equal(appended.length, 1)
  assert.equal(existsSync(join(dir, 'stats.json')), true)
  const s = readStats(join(dir, 'stats.json'))
  assert.equal(s.total.steps, 1)
  assert.equal(s.total.chars, 2)
  const out = commands.get('echo-guard-stats').handler()
  assert.match(out.text, /改写 1 步/)
  assert.match(out.text, /好×1/)
  cleanup()
})

test('漏推敲命令：没记录时说没记录，有记录时列出来', () => {
  const { commands, dir, cleanup } = boot()
  assert.match(commands.get('echo-guard-leaks').handler().text, /还没有记录/)
  writeFileSync(join(dir, 'leak.md'), '- 2026-12-08 seq 1（第 2 轮）标记：reply\n  正文…\n', 'utf8')
  const out = commands.get('echo-guard-leaks').handler()
  assert.match(out.text, /seq 1/)
  cleanup()
})
