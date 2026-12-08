// 宿主补丁体检（0.6.1）：只看，不改。
//
// 三处补丁由 tools/patch-host.mjs 打；DSH 一升级，app.asar 整份被换掉，
// 三处一起没，插件会悄悄退回“用户说的”。这个模块只负责回答一句话：
// 现在这三处还在不在。
//
// 用法：
//   - CLI：tools/check-host.mjs
//   - 插件启动时调一次，结果写进启动自检和 /echo-guard-status
//
// 读 200MB 的 asar 每次都要一两秒，所以结果带 (路径, 大小, mtime) 缓存到一个小 JSON，
// 文件没变就直接用缓存。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** 角色校验那两处的特征串：它们前面那个 if 条件被改成了 false/* … */
export const ROLE_NEEDLES = [
  'assistant/message embeds its source stream and cannot carry sourceEventSeqs',
  'does not match an open turn and step',
]

/** token meter 那句判据：打补丁后这句不再存在。 */
export const METER_NEEDLE = 'throw new Error(`token meter: assistant/message at seq ${event.seq} has no matching step/start event`);'

/** 打补丁后写进去的样子（后面用空格补齐到同样长度）。 */
export const METER_REPL = 'return state;'

/** 从 open 的 '(' 找配对 ')'，跳过字符串里的括号（跟 patch-host.mjs 同一套）。 */
export function matchParen(src, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < src.length; i += 1) {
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

/**
 * 在一份 asar 内容里查三处补丁的状态。
 * @param {Buffer} buf
 * @returns {{ok:boolean, items:Array<{label:string, patched:boolean, offset:number|null}>, note:string}}
 */
export function inspectPatchState(buf) {
  const items = []
  for (const needle of ROLE_NEEDLES) {
    const nb = Buffer.from(needle, 'ascii')
    let at = 0
    let seen = 0
    let patchedCount = 0
    while (true) {
      const idx = buf.indexOf(nb, at)
      if (idx < 0) break
      at = idx + nb.length
      seen += 1
      let ifIdx = -1
      for (const pat of ['if (', 'if(']) {
        const p = buf.lastIndexOf(Buffer.from(pat, 'ascii'), idx)
        if (p > ifIdx) ifIdx = p
      }
      if (ifIdx < 0) continue
      const open = buf.indexOf(0x28, ifIdx)
      const close = matchParen(buf, open)
      if (close < 0 || close > idx) continue
      const cond = buf.subarray(open + 1, close).toString('ascii')
      if (cond.startsWith('false/*')) patchedCount += 1
    }
    items.push({
      label: `角色校验：${needle.slice(0, 28)}…`,
      patched: seen > 0 && patchedCount === seen,
      offset: seen === 0 ? null : null,
    })
  }
  const mb = Buffer.from(METER_NEEDLE, 'ascii')
  const meterLeft = buf.indexOf(mb) >= 0
  items.push({
    label: 'token meter：步骤外消息跳过',
    patched: !meterLeft,
    offset: null,
  })
  const ok = items.every((i) => i.patched)
  return { ok, items, note: ok ? '三处都在' : '有补丁没了' }
}

/** 猜当前这个 DSH 的 app.asar 在哪（插件在宿主进程里跑时最准）。 */
export function guessAsar() {
  const out = []
  try {
    if (process.resourcesPath) out.push(path.join(process.resourcesPath, 'app.asar'))
  } catch { /* 非 Electron */ }
  try {
    out.push(path.join(path.dirname(process.execPath), 'resources', 'app.asar'))
  } catch { /* 取不到 execPath */ }
  return [...new Set(out)]
}

/** 这个 asar 是不是 DSH 的（别的 Electron 应用也长这样）。 */
export function isDshAsar(file) {
  try {
    if (fs.statSync(file).size < 30 * 1024 * 1024) return false
    const b = fs.readFileSync(file)
    return b.includes(Buffer.from('DeepSeek Harness', 'utf8'))
      && b.includes(Buffer.from('@deepseek-ai/dsh-agent-preset', 'utf8'))
  } catch {
    return false
  }
}

/** 缓存文件默认位置。 */
export function defaultCacheFile() {
  try {
    return path.join(os.homedir(), '.dsh', 'echo-guard-host.json')
  } catch {
    return ''
  }
}

/**
 * 查一处 asar 的补丁状态，带缓存。
 * @param {string} file
 * @param {{cacheFile?:string, force?:boolean}} [opts]
 * @returns {{file:string, ok:boolean, items:Array, cached:boolean, error?:string}}
 */
export function checkAsar(file, opts = {}) {
  const cacheFile = opts.cacheFile === undefined ? defaultCacheFile() : opts.cacheFile
  let stat = null
  try {
    stat = fs.statSync(file)
  } catch (error) {
    return { file, ok: false, items: [], cached: false, error: `读不到：${String(error)}` }
  }
  if (cacheFile && opts.force !== true) {
    try {
      const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8').replace(/^\uFEFF/, ''))
      if (raw?.file === file && raw?.size === stat.size && raw?.mtimeMs === stat.mtimeMs && Array.isArray(raw.items)) {
        return { file, ok: raw.ok === true, items: raw.items, cached: true }
      }
    } catch { /* 没缓存或坏了，照常扫 */ }
  }
  let buf = null
  try {
    buf = fs.readFileSync(file)
  } catch (error) {
    return { file, ok: false, items: [], cached: false, error: `读失败：${String(error)}` }
  }
  const r = inspectPatchState(buf)
  if (cacheFile) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
      fs.writeFileSync(cacheFile, JSON.stringify({
        file,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ok: r.ok,
        items: r.items,
        at: new Date().toISOString(),
      }), 'utf8')
    } catch { /* 缓存写不进去不影响结果 */ }
  }
  return { file, ok: r.ok, items: r.items, cached: false }
}

/**
 * 找当前 DSH 的 asar 并检查。找不到就返回 {found:false}，不抛。
 * @returns {{found:boolean, file?:string, ok?:boolean, items?:Array, cached?:boolean, error?:string, candidates?:string[]}}
 */
export function checkCurrentHost(opts = {}) {
  const candidates = opts.file ? [opts.file] : guessAsar()
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    const r = checkAsar(file, opts)
    return { found: true, ...r }
  }
  return { found: false, candidates }
}

/** 一句话结论，给日志和命令用。 */
export function describeHost(result) {
  if (!result?.found) return '没找到 DSH 的 app.asar，补丁状态未知（署名可能是“用户说的”）'
  if (result.error) return `补丁状态读不出来：${result.error}`
  if (result.ok) return `补丁在（三处都在）${result.cached ? '，用的是缓存' : ''}`
  const missing = result.items.filter((i) => !i.patched).map((i) => i.label)
  return `补丁没了：${missing.join('；')}——署名会变成“用户说的”。双击 tools\\一键打补丁.cmd 重打，然后重启 DSH`
}
