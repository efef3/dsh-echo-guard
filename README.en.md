# dsh-echo-guard

[![npm](https://img.shields.io/npm/v/dsh-echo-guard)](https://www.npmjs.com/package/dsh-echo-guard)
[![license](https://img.shields.io/npm/l/dsh-echo-guard)](./LICENSE)
[![dsh.so risk](https://cdn.dsh.so/badge/dsh-echo-guard-efef3.svg)](https://www.dsh.so/artifact/dsh-echo-guard-efef3/?ref=badge)
[![dsh.so install · dsh 0.2.3-alpha.2](https://cdn.dsh.so/badge/install/dsh-echo-guard-efef3@0.2.3-alpha.2.svg)](https://www.dsh.so/artifact/dsh-echo-guard-efef3/?ref=badge-install)

A DeepSeek Harness (DSH) plugin that removes filler-word flooding from the **model-visible reasoning history** — and leaves everything else verbatim.

![before / after](docs/compare.png)

The same reasoning step, before and after: red marks what was removed. Her own words, judgements and the final answer are untouched.

## 30-second start

```bash
npm i dsh-echo-guard
```

Works out of the box: strips 「好」「嗯」, whole-line `GOOD`, excess draft lines, dedupes a sentence that repeats, and stops a loop mid-stream.

**To keep authorship** (the stripped text stays attributed to the model rather than becoming "the user said it"), run `tools/patch-host.mjs --write` (or double-click `tools\一键打补丁.cmd` on Windows). It finds DSH, applies three same-length edits, and asks you to restart. A DSH upgrade wipes the patch; the plugin checks for it on startup and tells you.

Without the patch it still works — the replacement just falls back to `user`.

## Measure before you enable

See how much it would touch in *your* history, without installing:

```bash
node tools/audit.mjs "C:\Users\you\.dsh\sessions\...\session.v4.jsonl.zstd"
```

Read-only. Prints how many reasoning steps were audited, how many would be hit, the average kept characters, and before/after excerpts.

On one real session (8,313 steps, a conversation over a month long): **1,389 hits (16.7%)**, average kept **94.2%** — a few characters per step.`n`n`--suggest` ranks whole-line short tokens and prints a ready-to-paste `fillers` list (for that session: `["Good", "好", "用", "Do it", "Hmm"]`); structural markers such as Draft/Final/Plan are filtered out.

## What it does

When any of these fires, it acts; everything else is kept verbatim:

| Trigger | Default | Action |
|---|---|---|
| 「好」「嗯」 piling up (5 by default) | on | delete only the standalone ones; keep them inside words |
| one sentence repeated ≥5 times | on | keep the first occurrence only; hide nothing, add no note |
| a whole line of `GOOD`, or a trailing `good.` | on | delete it; a mid-sentence `good, consistent` stays |
| more than two 「用：」 / `USE:` draft lines | on | keep the newest two |
| a line-initial 「嗯，」 three or more times | on | drop the opener, keep the content |`n| your own words, including multi-character ones (「好嘞」, 「嗯嗯」, `got it`) | off | deleted only when they stand alone; pick them with `audit --suggest` |
| the same sentence 25 times while streaming | on | cancel the turn; the next turn's first step cleans the repeats out |
| a plan/scratchpad leaking into the reply body | off | **report only, not a character changed** |

The event log is never edited: this changes what the model reads, the originals stay on disk.

## Configuration

```yaml
        fillers: ["好", "嗯"]
        fillerMinCounts: { "好": 5, "嗯": 3 }
        sentenceFillers: ["用"]
        standaloneFillers: ["GOOD"]
        draftKeep: 2
        dedupe: { enabled: true, minRepeats: 5 }
        stop: { enabled: true, minRepeats: 25, minShare: 0.2, cleanup: true }
        onlySessions: []
        replaceRole: "user"                    # "assistant" once patched
        statsFile: "C:\\Users\\you\\.dsh\\echo-guard-stats.json"
        leakReport: { enabled: false, reportFile: "" }
```

Turn any of them off with `enabled: false` or an empty array.

## Three read-only commands

- `/echo-guard-status` — is the host patch in place, which role rewrites use, are stats and the leak scan on
- `/echo-guard-stats` — last 7 days: steps rewritten, characters removed, which filler is most common
- `/echo-guard-leaks` — the 20 most recent leaked-plan entries (needs `leakReport`)

The patch can also be checked without starting DSH: `node tools/check-host.mjs`.

## Authorship: why the patch

DSH only lets a plugin append messages, never rewrite one. To change what the model reads, a replacement has to be appended — and that is attributed to "the user" unless the host is patched. `tools/patch-host.mjs` flips three checks in DSH (same-length edits, file size unchanged, backup first). It runs only when you run it, lists before writing, refuses to guess between several DSH installs, and never touches the network.

## How it relates to similar plugins

- **thinking-guard** (dsh-degeneration-kit): folds whole steps and writes them back as `user`. Do not enable both dedupe paths — they race for the same message.
- **session-detox**: cuts short fragments out of the session file offline, compression summaries included. It edits the file; this edits the visible history.
- **repetition-suppressor**: intercepts repetition in the stream with calibrated thresholds and can retry. It handles loops already running; this removes the small stuff before it builds up.

## Limitations

- DSH only.
- Steps with tool calls are left alone (whole-step replacement belongs to thinking-guard).
- The rules target specific words; other languages or models may need different ones — measure with `tools/audit.mjs` first.
- Compaction summaries are not touched (in practice they do not grow this kind of filler).

## Test and release

```bash
npm test                          # 117 tests
node tools/release-check.mjs      # version, tests, yml defaults, README, tarball, syntax
```

## Changelog

Version 0.7.1.

| Version | What changed |
|---|---|
| 0.7.1 | Fillers inside quotes are left alone (「」, "" and “”); a half quote pair also blocks deletion; no dangling semicolon at line end; 「？！」 is no longer collapsed to 「？」 |
| 0.7.0 | Multi-character fillers (好嘞 / 嗯嗯 / got it); `audit --suggest` picks a word list from your own session; `release-check` added |
| 0.6.5 | Fix two `enabled: false` entries in `cordis.patch.yml` that overrode the new defaults |
| 0.6.4 | Dedupe / hard stop / whole-line GOOD on by default; `tools/audit.mjs`; write failures counted; `peerDependencies` (dsh ≥0.2); English word rule tightened to whole-line and line-end |
| 0.6.3 | A line-initial 「嗯，」 repeated three or more times is no longer exempt |
| 0.6.2 | After a hard stop, the next turn cleans the repeated lines out |
| 0.6.1 | Three read-only commands, host patch check, removal stats |
| 0.6.0 | Report-only scan for leaked plans; rewrite one body by seq |
| 0.5.x | Writes queued inside the step, dash removal, English word rules, draft-line cap, residue cleanup, one-click patcher, receipt detail |
| 0.4.x | Fall back when `assistant` is refused; verify the step is still on the surface; zero-width receipt |
| 0.1–0.3 | First release; per-word thresholds; manual strip command; host patch for authorship |

The design rationale behind each rule — why the dash goes with its punctuation, why writes are queued inside the step — is in [docs/design-notes.md](docs/design-notes.md) (Chinese).

## Credits

Host API usage was informed by [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit) (walksls, MIT) — same problem, same API. The code is rewritten and only keeps the "delete the words" part.

## License

MIT
