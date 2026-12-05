# dsh-echo-guard

[![npm](https://img.shields.io/npm/v/dsh-echo-guard)](https://www.npmjs.com/package/dsh-echo-guard)
[![license](https://img.shields.io/npm/l/dsh-echo-guard)](./LICENSE)

A DeepSeek Harness (DSH) plugin that removes filler-word flooding from the **model-visible reasoning history** — and leaves everything else verbatim.

## What it treats

In long sessions, reasoning degrades into stamping: one closing word after every sentence — «好。» «好。» «好。» … until the reasoning holds nothing else and the actual reply never gets written.

That is not the model getting worse. It is **over-confirmation under pressure**: the model revises a sentence, confirms the revision, the confirmation spawns another action, and so on. And the history is full of those samples, so the next turn copies them.

Worse, DSH sends historical `reasoning` blocks back upstream, so the loop is not confined to that one step: it stays in context and replays every step, every turn.

## What it does

When filler words appear ≥ N times (default 5) in one reasoning block:

1. **Only standalone occurrences are removed** — «好。», «好，»; occurrences inside words («好像», «刚好») stay;
2. **everything else is kept verbatim**;
3. a **one-line receipt** is left in the visible history (configurable — including empty or zero-width).

The event log is never modified, so "what the model remembers" and "what the log says" can both be true.

## What it does not do

- **It does not fold** whole repeated blocks. That is thinking-guard's job in [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit). The two can run together: this plugin only touches **pure-reasoning steps with no tool calls**, leaving steps with tool calls to the other one, so they never rewrite the same node.
- **It does not save money.** Removing a handful of characters barely changes token count (90–97% remains). Its value is stopping the history from teaching the model to keep looping.

## Install

From npm:

```bash
pnpm add dsh-echo-guard
```

Or install it from the DSH plugin manager with the spec `dsh-echo-guard@^0.2.0`.

For local development use `link:`: add a `link:` dependency to the profile's `package.json` and include it in `dsh.profile.bundles`.

Configure via `cordis.patch.yml`. **Start with `dryRun: true`** for a day.

## Fillers

```yaml
fillers: ["好", "嗯", "OK", "let me go"]   # two Chinese, two English — default since 0.2.1
```

- **Counting** includes occurrences inside words (`好` inside `好像`, `OK` inside `Okay`).
- **Deletion** only removes standalone ones: preceded by a non-word char, followed by punctuation/space/EOL.
- CJK uses character boundaries, Latin uses alphanumeric boundaries; multi-word phrases are removed whole.
- Drop a word from `fillers` to stop treating it as filler.

### Per-word thresholds (0.2.0)

```yaml
fillers: ["好", "嗯", "OK", "let me go"]
fillerMinCounts:
  "好": 5
  "嗯": 3
  "OK": 5
  "let me go": 3
burstMinCount: 5      # fallback for words without their own threshold
```

Each word is counted and judged on its own; they never add up. `好` ×4 + `嗯` ×2 is **not** a hit, because neither reached its line. If only one word crosses, only that word is removed.

## Manual pass: clear the last turn (0.2.0)

The automatic pass waits for the count. `/strip-last` clears the previous turn right now, in the session you type it in. Other processes (a phone UI, a bot) can drop a request file instead; the plugin writes `.result.json` back.

```yaml
manual:
  enabled: true
  requestFile: "C:\\Users\\you\\.dsh\\strip-last.json"   # omit = slash command only
```

Three boundaries: only the **most recent pure-reasoning step**; never a tool-call step; and **never the turn that is currently running** — replacing a message that is still streaming would orphan its tool result and break the transcript.

## Receipt

- `receipt: "⟪已整理⟫"` — visible (default);
- `receipt: ""` — nothing. **Not recommended**: an invisible edit is a forged history; the reader eventually assumes the text was always there;
- `receipt: "\u200B\u200B\u200B"` — invisible but greppable by code point.

## Measured on 1000+ real reasoning blocks

- occurrences per block: median 1, P90 = 4, P99 = 12, ≥5 in only 7%;
- position: first 10% holds 2%, **last 20% holds 40%** — a closing move, not an opening habit;
- the worst collapses were all above ~200k tokens; compaction removed them instantly. **Context amplifies, it does not cause.**

Hence the threshold of 5, aimed at the "one per sentence" drift.


## Version and testing

**Version 0.2.1.** (0.1.0 → 0.2.0: per-word thresholds; manual `/strip-last` and request-file entry. 0.2.0 → 0.2.1: `OK` and `let me go` added to the default filler list.)

Verified on 2026-12-05 with:

- DSH 0.2.2-rc.5 (Windows)
- Node 24.22.1
- Method: `dryRun: true` for one pass → 5 reasoning blocks matched in the log; then `dryRun: false` → all 5 were actually rewritten.
- Checked item by item:
  - replacement messages carry id `echo-guard-<seq>` and source `plugin:echo-guard`, starting with the receipt;
  - the original `assistant/message` events remain in the event stream, untouched;
  - all 5 matches were "reasoning + text" steps with zero tool calls — steps with tool calls are skipped by design;
  - the other session's file was never written (`onlySessions` respected).
- Unit tests: `node --test test/core.test.mjs` — 10 cases pass.

**Not verified**: the case where both this plugin and thinking-guard match the same step. They do not overlap by design (steps with tool calls are skipped here), but that scenario was not exercised.

## Limitations

- DSH only; built on `session.append` + `surfaceOp`.
- Steps with tool calls are skipped by design.
- Tokenizers may swallow invisible characters — measure before using a zero-width receipt.

## Test

```bash
npm test
```

## Credits

Host API usage was learned from [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit) by walksls (MIT) — same problem, same API. The code here is rewritten and keeps only the strip behaviour.

## License

MIT.
