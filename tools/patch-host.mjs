// 给 dsh-echo-guard 打宿主补丁（三处，同长度改写，文件大小不变）。
//
// 用法：
//   node tools/patch-host.mjs                 只找、只列，不改
//   node tools/patch-host.mjs --write         备份后改写
//   node tools/patch-host.mjs "路径\app.asar" --write   指定文件
//
// 三处补丁：
//   ① ② 允许插件写 assistant 角色的替换消息（署名不掉）——两处 if 条件改 false。
//   ③ token meter 跳过「步骤外」的 assistant 消息——否则压缩会报
//      assistant/message at seq … has no matching step/start event。
//
// 升级 DSH 会把 app.asar 整份换掉，三处补丁一起没，要重打。

import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const write = args.includes('--write')
const explicit = args.find((a) => !a.startsWith('--'))

const ROLE_NEEDLES = [
  'assistant/message embeds its source stream and cannot carry sourceEventSeqs',
  'does not match an open turn and step',
]
const METER_NEEDLE = 'throw new Error(`token meter: assistant/message at seq ${event.seq} has no matching step/start event`);'
const METER_REPL = 'return state;'

/** 在几个常见位置找 resources/app.asar，并确认它真是 DSH 的（别的 Electron 应用也长这样）。 */
function candidateAsars() {
  if (explicit) return [explicit]
  const roots = []
  for (const drive of ['C:', 'D:', 'E:', 'F:']) {
    if (!fs.existsSync(`${drive}\\`)) continue
    let entries = []
    try { entries = fs.readdirSync(`${drive}\\`, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (/^(Windows|ProgramData|System Volume Information|\$Recycle\.Bin|PerfLogs)$/i.test(e.name)) continue
      roots.push(path.join(`${drive}\\`, e.name))
    }
  }
  const local = process.env.LOCALAPPDATA
  if (local) {
    try {
      for (const e of fs.readdirSync(path.join(local, 'Programs'), { withFileTypes: true })) {
        if (e.isDirectory()) roots.push(path.join(local, 'Programs', e.name))
      }
    } catch { /* 没有这个目录 */ }
  }
  const found = []
  for (const root of roots) {
    const direct = path.join(root, 'resources', 'app.asar')
    if (fs.existsSync(direct)) found.push(direct)
    let subs = []
    try { subs = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const s of subs) {
      if (!s.isDirectory()) continue
      const p = path.join(root, s.name, 'resources', 'app.asar')
      if (fs.existsSync(p)) found.push(p)
    }
  }
  return found
}

/** 这个 asar 是不是 DSH 的：里面有 DeepSeek Harness 和 dsh 的包名。 */
function isDshAsar(p) {
  try {
    if (fs.statSync(p).size < 30 * 1024 * 1024) return false
    const b = fs.readFileSync(p)
    return b.includes(Buffer.from('DeepSeek Harness', 'utf8'))
      && b.includes(Buffer.from('@deepseek-ai/dsh-agent-preset', 'utf8'))
  } catch {
    return false
  }
}

let file = explicit ?? ''
if (!file) {
  const valid = []
  const tried = []
  for (const c of candidateAsars()) {
    tried.push(c)
    if (isDshAsar(c)) valid.push(c)
  }
  if (valid.length === 1) file = valid[0]
  else if (valid.length === 0) {
    console.error('没找到 DSH 的 app.asar。找过这些：')
    for (const t of tried) console.error('  ' + t)
    console.error('直接把路径传进来：node tools/patch-host.mjs "D:\\...\\resources\\app.asar" --write')
    process.exit(1)
  } else {
    console.error('这台机器上找到不止一个 DSH，别猜，把要打的那个路径传进来：')
    for (const v of valid) console.error('  ' + v)
    process.exit(1)
  }
}
if (!file) {
  console.error('没找到 app.asar。把路径直接传进来：node tools/patch-host.mjs "D:\\...\\resources\\app.asar" --write')
  process.exit(1)
}
if (!fs.existsSync(file)) {
  console.error(`找不到文件：${file}`)
  process.exit(1)
}

const buf = fs.readFileSync(file)
const originalLen = buf.length

// 从 open 的 '(' 找配对 ')'，跳过字符串里的括号
function matchParen(src, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === 0x5c) { i += 1; continue }
      if (c === quote) quote = null
      continue
    }
    if (c === 0x22 || c === 0x27 || c === 0x60) { quote = c; continue }
    if (c === 0x28) depth += 1
    else if (c === 0x29) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

const edits = []

// ① ② 角色校验：把 if 条件改成 false/* … */
for (const needle of ROLE_NEEDLES) {
  const nb = Buffer.from(needle, 'ascii')
  let at = 0
  while (true) {
    const idx = buf.indexOf(nb, at)
    if (idx < 0) break
    at = idx + nb.length
    let ifIdx = -1
    for (const pat of ['if (', 'if(']) {
      const p = buf.lastIndexOf(Buffer.from(pat, 'ascii'), idx)
      if (p > ifIdx) ifIdx = p
    }
    if (ifIdx < 0) { console.log(`跳过：${needle.slice(0, 40)}… 附近没有 if（偏移 ${idx}）`); continue }
    const open = buf.indexOf(0x28, ifIdx)
    const close = matchParen(buf, open)
    if (close < 0 || close > idx) { console.log(`跳过：偏移 ${idx} 的 if 括号没配对`); continue }
    const cond = buf.subarray(open + 1, close).toString('ascii')
    if (cond.startsWith('false/*')) { console.log(`已经打过：偏移 ${idx}`); continue }
    const pad = cond.length - 9
    if (pad < 1) { console.log(`跳过：偏移 ${idx} 条件太短（${cond.length} 字节）`); continue }
    edits.push({ offset: open + 1, length: cond.length, repl: `false/*${' '.repeat(pad)}*/`, label: '角色校验', cond })
  }
}

// ③ token meter：那句 throw 换成 return state;（空格补齐，长度不变）
{
  const mb = Buffer.from(METER_NEEDLE, 'ascii')
  let at = 0
  while (true) {
    const idx = buf.indexOf(mb, at)
    if (idx < 0) break
    at = idx + mb.length
    const repl = METER_REPL.padEnd(mb.length, ' ')
    edits.push({ offset: idx, length: mb.length, repl, label: 'token meter', cond: METER_NEEDLE.slice(0, 60) })
  }
}

console.log(`文件 ${file}`)
console.log(`大小 ${buf.length} 字节，找到 ${edits.length} 处要改：`)
for (const e of edits) console.log(`  [${e.label}] @${e.offset}  ${e.cond}`)
if (!edits.length) {
  console.log('三处都已经是打过补丁的样子，不用动。')
  process.exit(0)
}
if (!write) {
  console.log('\n只列不改。确认没问题再加 --write。')
  process.exit(0)
}

const bak = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`
fs.copyFileSync(file, bak)
for (const e of edits) {
  const b = Buffer.from(e.repl, 'ascii')
  if (b.length !== e.length) throw new Error('替换长度不一致，放弃')
  b.copy(buf, e.offset)
}
fs.writeFileSync(file, buf)

// 自检：大小不变；那句判据在可执行代码里搜不到了（.ts 源码那处也会被一起换，所以应为 0）
const check = fs.readFileSync(file)
if (check.length !== originalLen) {
  console.error('自检失败：文件大小变了，请用备份还原')
  process.exit(2)
}
const left = check.indexOf(Buffer.from(METER_NEEDLE, 'ascii')) >= 0
console.log(`\n已写回，大小不变（${check.length} 字节）。`)
console.log(`token meter 那句判据：${left ? '还剩（说明只换掉了一部分，检查一下）' : '已经全部换掉'}`)
console.log(`备份：${bak}`)
console.log('重启 DSH 生效。')
