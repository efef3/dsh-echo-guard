// 让 dsh-echo-guard 的替换消息能保持 assistant 署名。
// 做法：同长度改写宿主 app.asar 里两处 if 条件，改成 false/*…*/。
// 用法：
//   node tools/patch-host.mjs "C:\...\resources\app.asar"          只列，不写
//   node tools/patch-host.mjs "C:\...\resources\app.asar" --write  备份后改写
//
// 注意：这是二进制的“同长度”改写，文件和包里所有偏移都不变。
// 升级 DSH 会把 app.asar 换回原版，补丁就没了，要重打。

import fs from 'node:fs'
import path from 'node:path'

const NEEDLES = [
  'assistant/message embeds its source stream and cannot carry sourceEventSeqs',
  'does not match an open turn and step',
]

const file = process.argv[2]
const write = process.argv.includes('--write')
if (!file) {
  console.error('用法：node tools/patch-host.mjs <app.asar> [--write]')
  process.exit(1)
}
if (!fs.existsSync(file)) {
  console.error(`找不到文件：${file}`)
  process.exit(1)
}

const buf = fs.readFileSync(file)
const originalLen = buf.length

// 从 open 处的 '(' 找到配对的 ')'，跳过字符串里的括号
function matchParen(src, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === 0x5c) { i++; continue } // 反斜杠转义
      if (c === quote) quote = null
      continue
    }
    if (c === 0x22 || c === 0x27 || c === 0x60) { quote = c; continue }
    if (c === 0x28) depth++
    else if (c === 0x29) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

const edits = []
for (const needle of NEEDLES) {
  const nb = Buffer.from(needle, 'ascii')
  let at = 0
  while (true) {
    const idx = buf.indexOf(nb, at)
    if (idx < 0) break
    at = idx + nb.length
    // 往回找最近的 'if ('
    let ifIdx = -1
    for (const pat of ['if (', 'if(']) {
      const p = buf.lastIndexOf(Buffer.from(pat, 'ascii'), idx)
      if (p > ifIdx) ifIdx = p
    }
    if (ifIdx < 0) { console.log(`跳过：${needle.slice(0, 40)}… 附近没有 if（偏移 ${idx}）`); continue }
    const open = buf.indexOf(0x28, ifIdx)
    const close = matchParen(buf, open)
    if (close < 0 || close > idx) { console.log(`跳过：偏移 ${idx} 的 if 括号没配对上`); continue }
    const cond = buf.subarray(open + 1, close).toString('ascii')
    if (cond.startsWith('false/*')) { console.log(`已打过：偏移 ${idx}`); continue }
    const pad = cond.length - 9
    if (pad < 1) { console.log(`跳过：偏移 ${idx} 条件太短（${cond.length} 字节）`); continue }
    const repl = `false/*${' '.repeat(pad)}*/`
    edits.push({ offset: open + 1, length: cond.length, repl, cond, idx, needle })
  }
}

console.log(`文件 ${file}`)
console.log(`大小 ${originalLen} 字节；找到 ${edits.length} 处待改`)
for (const e of edits) {
  console.log(`  @${e.offset}  ${e.cond.slice(0, 70)}${e.cond.length > 70 ? '…' : ''}`)
}
if (!edits.length) { console.log('没有要改的——原版可能已经不是这个样子了，方法得重看。'); process.exit(0) }
if (!write) { console.log('\n只列不改。确认没问题再加 --write。'); process.exit(0) }

const bak = `${file}.orig-${Date.now()}`
fs.copyFileSync(file, bak)
for (const e of edits) {
  const b = Buffer.from(e.repl, 'ascii')
  if (b.length !== e.length) throw new Error('长度不一致，放弃')
  b.copy(buf, e.offset)
}
fs.writeFileSync(file, buf)

// 自检：文件大小没变；两句话再也搜不到（都被藏在改过的 if 里不需要了？不，字符串还在，搜的是条件是否已 false）
const check = fs.readFileSync(file)
if (check.length !== originalLen) { console.error('自检失败：文件大小变了'); process.exit(2) }
let left = 0
for (const needle of NEEDLES) {
  let at2 = 0
  const nb = Buffer.from(needle, 'ascii')
  while (true) {
    const idx = check.indexOf(nb, at2)
    if (idx < 0) break
    at2 = idx + nb.length
    left++
  }
}
console.log(`已写回，大小不变（${check.length} 字节）。原文里这句话还有 ${left} 处字符串（正常，字符串没删，改的是条件）。`)
console.log(`备份：${path.relative(process.cwd(), bak)}`)
