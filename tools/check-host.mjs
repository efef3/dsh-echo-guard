#!/usr/bin/env node
// 只读体检：DSH 的 app.asar 里三处补丁还在不在。一个字都不改。
//
// 用法：
//   node tools/check-host.mjs                      自动找当前 DSH
//   node tools/check-host.mjs "D:\...\app.asar"    指定文件
//   node tools/check-host.mjs --scan               找不到时扫盘（慢，默认不扫）
//   node tools/check-host.mjs --json               给机器看
//   node tools/check-host.mjs --no-cache           不用缓存，重新读一遍

import fs from 'node:fs'
import path from 'node:path'

import { checkCurrentHost, checkAsar, isDshAsar, describeHost } from '../lib/host-check.mjs'

const args = process.argv.slice(2)
const json = args.includes('--json')
const noCache = args.includes('--no-cache')
const scan = args.includes('--scan')
const explicit = args.find((a) => !a.startsWith('--'))

function scanDrives() {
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
  return found.filter((p) => isDshAsar(p))
}

let result = explicit
  ? { found: fs.existsSync(explicit), ...checkAsar(explicit, { force: noCache }) }
  : checkCurrentHost({ force: noCache })

// 猜不到就扫一遍常见位置（只看「盘符根」和「根/子目录」，不递归，几秒钟的事）。
if (!result.found && !explicit) {
  const list = scanDrives()
  if (list.length === 1) result = { found: true, ...checkAsar(list[0], { force: noCache }) }
  else if (list.length > 1) {
    console.error('这台机器上找到不止一个 DSH，把要查的那个路径传进来：')
    for (const p of list) console.error('  ' + p)
    process.exit(2)
  }
}

if (json) {
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.found && result.ok ? 0 : result.found ? 1 : 3)
}

if (!result.found) {
  console.log('没找到 DSH 的 app.asar，所以没法判断补丁在不在。')
  console.log('找过这些位置：')
  for (const p of result.candidates ?? []) console.log('  ' + p)
  console.log('把路径直接传进来：node tools/check-host.mjs "D:\\...\\resources\\app.asar"')
  process.exit(3)
}

console.log(`文件：${result.file}`)
for (const it of result.items ?? []) {
  console.log(`  ${it.patched ? '✔' : '✘'} ${it.label}`)
}
console.log('')
console.log(describeHost(result))
process.exit(result.ok ? 0 : 1)
