#!/usr/bin/env node
// 发布前自检（0.6.5 之后加）：一条命令把踩过的坑查一遍，全过才发。
//
//   node tools/release-check.mjs            全查（会跑测试，慢一点）
//   node tools/release-check.mjs --quick    跳过测试和打包
//   node tools/release-check.mjs --json     给脚本看
//
// 查的是这几件：
//   1 版本号比 npm 上最新的大
//   2 全套测试过
//   3 cordis.patch.yml 的默认值没跟代码打架（0.6.4 的坑）
//   4 README 的版本号和改版记录跟 package.json 一致
//   5 README 里引用的相对路径文件都在（比如 docs/compare.png）
//   6 npm 包里该有的文件都在（0.5.2–0.5.4 的坑）
//   7 所有 .mjs 语法过得去

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const quick = args.includes('--quick')
const jsonOut = args.includes('--json')

const results = []
const add = (name, ok, detail = '') => results.push({ name, ok, detail })
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '')

let pkg
try {
  pkg = JSON.parse(read('package.json'))
  add('package.json 能读', true, `${pkg.name}@${pkg.version}`)
} catch (error) {
  add('package.json 能读', false, String(error))
}

// 1 版本号
if (pkg) {
  try {
    const latest = execFileSync('npm', ['view', pkg.name, 'version'], { cwd: ROOT, encoding: 'utf8', shell: true }).trim()
    const newer = (a, b) => {
      const pa = String(a).split(/[.-]/).map((x) => Number(x) || 0)
      const pb = String(b).split(/[.-]/).map((x) => Number(x) || 0)
      for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0)
        if (d !== 0) return d > 0
      }
      return false
    }
    add('版本号比 npm 上的新', newer(pkg.version, latest), `本地 ${pkg.version} / npm ${latest}`)
  } catch (error) {
    add('版本号比 npm 上的新', false, `查不到 npm 上的版本：${String(error).slice(0, 120)}`)
  }
}

// 2 测试
if (pkg && !quick) {
  const script = String(pkg.scripts?.test ?? '')
  const list = script.replace(/^node\s+--test\s+/, '').split(/\s+/).filter(Boolean)
  const missing = list.filter((f) => !fs.existsSync(path.join(ROOT, f)))
  if (missing.length > 0) {
    add('测试文件都在', false, `缺：${missing.join(', ')}`)
  } else {
    add('测试文件都在', true, `${list.length} 个文件`)
    try {
      const out = execFileSync(process.execPath, ['--test', ...list], { cwd: ROOT, encoding: 'utf8' })
      const pass = /# pass (\d+)/.exec(out)?.[1] ?? /ℹ pass (\d+)/.exec(out)?.[1] ?? '?'
      add('全套测试通过', true, `${pass} 条`)
    } catch (error) {
      const out = String(error.stdout ?? '') + String(error.stderr ?? '')
      const fail = /ℹ fail (\d+)/.exec(out)?.[1] ?? '?'
      add('全套测试通过', false, `失败 ${fail} 条`)
    }
  }
}

// 3 yml 默认值 vs 代码默认值
try {
  const code = read('lib/index.mjs')
  const yml = read('cordis.patch.yml')
  const ymlBlock = (key) => {
    const m = new RegExp(`^\\s{2,}${key}:\\s*$([\\s\\S]*?)(?=^\\s{2,}\\w|\\Z)`, 'm').exec(yml) ?? new RegExp(`^\\s*${key}:\\s*$([\\s\\S]*?)(?=^\\s*\\w|\\Z)`, 'm').exec(yml)
    return m ? m[1] : ''
  }
  const ymlEnabled = (key) => {
    const m = /enabled:\s*(true|false)/.exec(ymlBlock(key)) ?? /enabled:\s*(true|false)/.exec(yml)
    return m ? m[1] === 'true' : null
  }
  const codeDedupeOn = /enabled:\s*!\(config\.dedupe\?\.enabled === false/.test(code)
  const codeStopOn = /enabled:\s*config\.stop\?\.enabled !== false/.test(code)
  const yDedupe = ymlEnabled('dedupe')
  const yStop = ymlEnabled('stop')
  const conflicts = []
  if (codeDedupeOn && yDedupe === false) conflicts.push('dedupe 代码默认开、yml 写 false')
  if (codeStopOn && yStop === false) conflicts.push('stop 代码默认开、yml 写 false')
  add('yml 没跟代码默认值打架', conflicts.length === 0, conflicts.join('；') || `dedupe=${yDedupe} stop=${yStop}`)
} catch (error) {
  add('yml 没跟代码默认值打架', false, String(error).slice(0, 120))
}

// 4 README 版本号和改版记录
if (pkg) {
  for (const [label, file, verWord, rowRe] of [
    ['中文 README', 'README.md', '版本', /^\|\s*VERSION\s*\|/m],
    ['英文 README', 'README.en.md', 'Version', /^\|\s*VERSION\s*\|/m],
  ]) {
    try {
      const text = read(file)
      const hasVer = new RegExp(`${verWord}\\s*${pkg.version.replace(/\./g, '\\.')}`).test(text)
      const hasRow = new RegExp(rowRe.source.replace('VERSION', pkg.version.replace(/\./g, '\\.')), 'm').test(text)
      add(`${label}：版本号和改版记录`, hasVer && hasRow, `${hasVer ? '版本号✓' : '版本号✗'} ${hasRow ? '改版记录✓' : '改版记录✗'}`)
    } catch (error) {
      add(`${label}：版本号和改版记录`, false, String(error).slice(0, 120))
    }
  }
}

// 5 README 引用的本地文件
if (pkg) {
  for (const file of ['README.md', 'README.en.md']) {
    try {
      const text = read(file)
      const refs = [...text.matchAll(/\]\(([^)]+)\)/g)]
        .map((m) => m[1])
        .filter((u) => !/^(https?:|#|mailto:)/.test(u))
        .map((u) => u.split('#')[0])
        .filter(Boolean)
      const missing = [...new Set(refs)].filter((u) => !fs.existsSync(path.join(ROOT, u)))
      add(`${file} 引用的文件都在`, missing.length === 0, missing.length ? `缺：${missing.join(', ')}` : `${new Set(refs).size} 个引用`)
    } catch (error) {
      add(`${file} 引用的文件都在`, false, String(error).slice(0, 120))
    }
  }
}

// 6 npm 包里该有的文件
if (pkg && !quick) {
  try {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', shell: true })
    const data = JSON.parse(out.slice(out.indexOf('[')))
    const files = (data[0]?.files ?? []).map((f) => f.path)
    const need = ['package.json', 'README.md', 'README.en.md', 'cordis.patch.yml', 'lib/index.mjs', 'lib/core.mjs']
    const missing = need.filter((f) => !files.includes(f))
    add('npm 包里该有的文件都在', missing.length === 0, missing.length ? `缺：${missing.join(', ')}` : `${files.length} 个文件`)
  } catch (error) {
    add('npm 包里该有的文件都在', false, String(error).slice(0, 120))
  }
}

// 7 语法
try {
  const files = []
  for (const dir of ['lib', 'tools', 'test']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      if (name.endsWith('.mjs')) files.push(path.join(dir, name))
    }
  }
  const bad = []
  for (const f of files) {
    try {
      execFileSync(process.execPath, ['--check', path.join(ROOT, f)], { cwd: ROOT })
    } catch {
      bad.push(f)
    }
  }
  add('所有 .mjs 语法没问题', bad.length === 0, bad.length ? `有问题：${bad.join(', ')}` : `${files.length} 个文件`)
} catch (error) {
  add('所有 .mjs 语法没问题', false, String(error).slice(0, 120))
}

const failed = results.filter((r) => !r.ok)

if (jsonOut) {
  console.log(JSON.stringify({ version: pkg?.version, results, ok: failed.length === 0 }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

console.log(`发布前自检 · ${pkg ? pkg.name + '@' + pkg.version : '读不到 package.json'}`)
console.log('')
for (const r of results) {
  console.log(`${r.ok ? '✔' : '✘'} ${r.name}${r.detail ? '  —  ' + r.detail : ''}`)
}
console.log('')
if (failed.length === 0) {
  console.log('全过，可以发。')
  process.exit(0)
}
console.log(`${failed.length} 项没过，先修再发：`)
for (const r of failed) console.log(`  · ${r.name} — ${r.detail}`)
process.exit(1)
