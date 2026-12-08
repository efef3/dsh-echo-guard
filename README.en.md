# dsh-echo-guard

[![npm](https://img.shields.io/npm/v/dsh-echo-guard)](https://www.npmjs.com/package/dsh-echo-guard)
[![license](https://img.shields.io/npm/l/dsh-echo-guard)](./LICENSE)
[![dsh.so risk](https://cdn.dsh.so/badge/dsh-echo-guard-efef3.svg)](https://www.dsh.so/artifact/dsh-echo-guard-efef3/?ref=badge)
[![dsh.so install · dsh 0.2.3-alpha.2](https://cdn.dsh.so/badge/install/dsh-echo-guard-efef3@0.2.3-alpha.2.svg)](https://www.dsh.so/artifact/dsh-echo-guard-efef3/?ref=badge-install)

A DeepSeek Harness (DSH) plugin that removes filler-word flooding from the **model-visible reasoning history** — and leaves everything else verbatim.

![before / after](docs/compare.png)

The same reasoning step, before and after: red marks what was removed. Her own words, judgements and the final answer are untouched.

> **Works without touching the host.** By default it only strips filler words: replacements are written back as a user message, fully functional, at the cost that the model may read the stripped reasoning as something the user said. Keeping the authorship (the words are gone, but they are still the assistant's) needs a host patch — see the Authorship section.

## 30-second start

```bash
npm i dsh-echo-guard
```

It works right away. By default replacements are written as user messages; stripping, dedupe and the draft cap all work.

**To keep authorship** (the words are gone, but they stay the assistant's), on Windows double-click `tools\一键打补丁.cmd` in the plugin folder: it finds DSH, applies the three patches and asks you to restart. On macOS / Linux run `node tools/patch-host.mjs --write`.

Without the patch it still works — the model just reads the stripped reasoning as something you said. Without the patch it falls back automatically instead of failing.

## Measure before you enable (0.6.4)

You can see how much it would touch in *your* history before installing:

```bash
node tools/audit.mjs "C:\Users\you\.dsh\sessions\...\session.v4.jsonl.zstd"
```

It prints how many reasoning steps were audited, how many would be hit (and the percentage), the average kept characters, and before/after excerpts for the heaviest hits. **Read-only; it changes no files.**

On one real session (8,313 auditable reasoning steps, a conversation running for over a month):

- would hit **1,389 steps (16.7%)**
- average kept **94.2%** — only a few characters per step
- 224 steps below 90% kept, 5 below 70% (worth a look)

Tune the rules for a dry run with `--fillers 好,嗯 --min 好=3,嗯=3 --sentence 用 --standalone GOOD --draft 2 --samples 10 --json`.
## What it treats

In long sessions, reasoning degrades into stamping: one closing word after every sentence — «好。» «好。» «好。» … until the reasoning holds nothing else and the actual reply never gets written.

That is not the model getting worse. It is **over-confirmation under pressure**: the model revises a sentence, confirms the revision, the confirmation spawns another action, and so on. And the history is full of those samples, so the next turn copies them.

Worse, DSH sends historical `reasoning` blocks back upstream, so the loop is not confined to that one step: it stays in context and replays every step, every turn.

**Where it shows up most**: a pile of closing words in one reasoning block is mostly a long-session, heavy-revision pattern. Chat agents hit it first (an emotional night can reach 150 occurrences per 1,000 characters); long-running coding agents get it too, at lower density — one measured coding agent showed 0.7 per 1,000 characters across 12,000 reasoning steps, with 2.5% of steps at five or more. So it is not chat-only; chat just reaches the threshold first.

## What it does

When filler words appear ≥ N times (default 5) in one reasoning block:

1. **Only standalone occurrences are removed** — «好。», «好，»; occurrences inside words («好像», «刚好») stay;
2. **everything else is kept verbatim**;
3. a **one-line receipt** is left in the visible history (configurable — including empty or zero-width).

The event log is never modified, so "what the model remembers" and "what the log says" can both be true.

0.6.0 adds two more features, both off by default and independent of the above:

- **Report-only scan for leaked plans** (`leakReport`): the model occasionally writes its "list a few candidates, then pick one" scratchpad into the reply the user reads, typically as prose English inside a Chinese body (`Hmm — …`, `Maybe simpler:`). When enabled, each turn scans new reply bodies and appends one report line per hit (time, seq, first 200 chars). **It changes nothing.**
- **Rewrite one message by seq** (`oneShotFile`): after reading the report you write a small JSON naming the seq and the one line to keep; on the next step the plugin replaces that body, keeps the reasoning, keeps authorship, and renames the request file to `.done`. It only writes `assistant` — if the host declines, nothing is written at all.
## What it does not do

- **It does not act by default on anything scattered.** Dedupe, the hard stop, whole-line GOOD and the draft cap are on by default since 0.6.4, but each fires only on a clear pattern (same sentence ≥5, ≥25, a lone GOOD line, more than two draft lines). Turn any of them off with enabled: false or an empty array. The only default-off feature is the leaked-plan scan (report only).
- **It does not hide whole blocks.** Dedupe (optional, off by default) only drops repeated sentences and keeps the first occurrence; the rest of the reasoning stays as written. Hiding whole steps is thinking-guard's approach in [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit), not this plugin's.
- **It does not clean leaked plans automatically.** When the plan leaks into the reply body it only reports; deciding which line to keep needs a human, and an automatic cut would get it wrong.
- **It does not touch compaction summaries.** A summary is edited text, not raw reasoning, and these rules barely match it. Cleaning summary leftovers is a different tool's job (see the session-detox comparison above).
- **It does not save money.** Removing a handful of characters barely changes token count (90–97% remains). Its value is stopping the history from teaching the model to keep looping.

## Install

From npm:

```bash
pnpm add dsh-echo-guard
```

Or install it from the DSH plugin manager: the spec `dsh-echo-guard` takes the latest, `dsh-echo-guard@^0.5.0` pins it. That goes through **npm**; it is not the same as being listed in DSH-MARKET, which needs a separate PR to `awesome-dsh-plugin`.

For local development use `link:`: add a `link:` dependency to the profile's `package.json` and include it in `dsh.profile.bundles`.

Configure via `cordis.patch.yml`. **Start with `dryRun: true`** for a day.

### If you are going to patch the host, copy it first

Do not try the patch on the installation you are using. Copy the DSH install directory (or at least the whole profile), patch the copy, start it, run one turn; only touch the real one after that works.

And more importantly: **don't let the agent you are chatting with do it itself.** It would be patching the host it is currently running on. If the patch goes wrong, it cannot even run the turn that would roll it back — you are on your own.

(This is learned the hard way: both failures came from editing something that was still running — once replacing a live step, once writing message fields in the wrong place. Either one leaves the session unreadable.)

## Fillers

```yaml
fillers: ["好", "嗯", "OK", "let me go"]   # two Chinese, two English — default since 0.2.1
```

- **Counting** includes occurrences inside words (`好` inside `好像`, `OK` inside `Okay`).
- **Deletion** only removes standalone ones: preceded by a non-word char, followed by punctuation/space/EOL.
- CJK uses character boundaries, Latin uses alphanumeric boundaries; multi-word phrases are removed whole.
- Drop a word from `fillers` to stop treating it as filler.

**Three exemptions (since 0.5.0; the third arrived in 0.5.7):**

- **Anything inside 「…」 is never deleted.** That is candidate wording — the model drafting how to say something (`「嗯。」`, `用「好」不好`), not a closing tic. Removing it edits the sentence under consideration. Measured: 138 such candidates in one long session, previously wiped whole.
- **`嗯，` followed by content is kept.** It is an opening beat, not an empty repeat (`嗯，这句好。`). `嗯。嗯。嗯。` is still deleted.
- **`嗯`／`好` alone after an em dash is removed together with the dash.** The whole segment goes, trailing punctuation included: `「尾巴的事我记着」——嗯。` → `「尾巴的事我记着」`. Deleting only the character leaves a dangling `——` and cuts the line. Text inside 「…」 is untouched.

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

The receipt lists the detail: `清掉 3 个字：好×2、嗯×1（seq …）。原文还在会话日志里。` — **click that row to expand** the reasoning as rewritten (up to the first 2000 characters; anything beyond is reported as a remaining count).

Three boundaries: only the **most recent pure-reasoning step**; never a tool-call step; and **never the turn that is currently running** — replacing a message that is still streaming would orphan its tool result and break the transcript.

**Pressing it while the model is still thinking is refused on purpose.** The reply is "this step is still running, wait for it to land". It isn't half-finished — doing it then swaps out a live tool call, and when the result comes back it has no matching call, which breaks the whole session beyond repair. Wait for the turn to end; it takes a second.

### Sentence mode (0.5.1)

Some characters are not particles but a **closing marker wearing a different coat**: the model ends a
block of reasoning with a lone `用。` ("use that one"). It carries no filler word, but it is the same act
as `好。`. Do not put it in `fillers` — `用` is a verb, and that would also hit `不用想` or `用这个方法`.

```yaml
sentenceFillers: ["用"]
```

The test is **it forms a sentence by itself**: preceded by a sentence end / newline / start, followed by
a sentence end or the end of the text. So `这样就可以。用。` becomes `这样就可以。`, while the draft marker
`用：「…」`, `不用想` and `用这个方法` are left alone. This mode ignores counts — one occurrence is
enough.

## Receipt

- `receipt: "\u200B\u200B\u200B"` — **default since 0.4.1**; invisible but greppable by code point, and it sits flush against the text (no blank line);
- `receipt: "⟪已整理⟫"` — visible, on its own line;
- `receipt: ""` — nothing. **Not recommended**: an invisible edit is a forged history; the reader eventually assumes the text was always there.

The default moved to zero-width because a visible marker inside the reasoning reads as noise. When you need to check, `tools/check-receipt.mjs` counts the code points.

## Dedupe and a hard stop (0.5.4, off by default)

Stripping fixes "it keeps growing". What keeps a model stuck is that **the next turn reads the loop it just wrote**. 0.5.4 adds two optional stages, both off by default.

**Dedupe** (`dedupe.enabled`): if one sentence appears ≥5 times inside a block, keep the first occurrence and drop the rest; every other character stays as written. No whole-step hiding, no note, no touching of tool calls — the main difference from the earlier "fold".

```
before: 好，先看这句。那就这样。那就这样。那就这样。那就这样。那就这样。那就这样。正文继续。
after:  好，先看这句。那就这样。正文继续。
```

Only **turns that already ended** are judged. Steps with tool calls are deduped too — the call blocks and their results are kept intact, so pairing is unaffected.

**Hard stop** (`stop.enabled`): while the model is still streaming, once one sentence reaches 25 occurrences or 20% of the reply, call `agent.cancel` and end the turn. It uses the host's cancel with `keepInbox`; without it queued messages get dropped too (measured).

Both thresholds live in the config. They are off by default because they rewrite history.

The criteria here are an independent implementation; the idea was inspired by [walksls/dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit), no code was copied.

The host interface used by the hard stop (`agent.cancel` needs `keepInbox`, otherwise queued messages get cleared too; the shape of the stream frames) was verified against that project's implementation.

## Running it next to thinking-guard (reread this since 0.5.4)

Before 0.5.4 the split was simple: this one handled reasoning-only steps, that one handled repeated-sentence folding. **That is no longer true** — this plugin now handles steps that carry tool calls as well (only on turns that already ended), and the other one touches the same step, so both look at the same block.

They can coexist, but only with these rules:

1. **Enable the repeat handling on one side only.** This plugin's dedupe (`dedupe.enabled`) and thinking-guard's folding (`foldSessions`) both deal with "the same sentence written over and over". With both on they race for the same message: each checks `stillOnSurface` before writing, but both decide inside the same pre-step, so the second write may hit a node the first one already replaced — the write fails, or you get a duplicate. **One side only.**
2. **Stripping collides too.** Same guard, same caveat. Prefer one side: this plugin keeps `replaceRole: assistant`, while upstream `thinking-guard` writes `user` — steps it folds or strips read back to the model as "the user said it".
3. **Receipts do not stack**: both default to zero-width, so you will not see two visible lines. If you make one visible, do not change the other.
4. **Which plugin wrote it**: message id prefixes `echo-guard-` / `echo-guard-dedupe-` / `thinking-guard-`.

In one line: **the features overlap now; do not expect them to divide the work — pick one as the primary and switch the other's matching feature off.

## How this differs from session-detox (added in 0.6.0)

Someone else in the DSH ecosystem solves a neighbouring problem: [`dsh-session-detox`](https://www.npmjs.com/package/dsh-session-detox). You can install both; they treat different symptoms.

| | echo-guard (this) | session-detox |
|---|---|---|
| What it removes | closing fillers that stand alone (好 / 嗯 / 用 / GOOD); everything else is kept verbatim | very short one-verb-per-line fragments, including leftovers inside compaction summaries |
| How | rewrites the **visible history** at runtime: appends a replacement, never touches the log | cuts the **session file** offline: backup → clean → read back and verify → overwrite → drop the projection cache |
| Authorship | written back as `assistant` (needs the host patch); without the patch it falls back to `user` | unchanged by construction — it edits the message she wrote |
| When | every turn, so the pattern is never read back | once things have piled up; there is also an opt-in mid-stream cut-off |
| Blast radius | one extra replacement message; the original stays | rewrites the whole file; a bad write loses the session |

If you run both, avoid having them touch the same message on the same day: this one edits the surface, that one edits the file, and after it cuts the file (and drops the projection cache) the seqs this plugin holds may no longer match. Safe order: run session-detox once → restart DSH → then leave the per-turn stripping on here.

In one line: **it cleans the backlog that already went bad; this one keeps the next turn from copying it again.****

## Measured on 1000+ real reasoning blocks

- occurrences per block: median 1, P90 = 4, P99 = 12, ≥5 in only 7%;
- position: first 10% holds 2%, **last 20% holds 40%** — a closing move, not an opening habit;
- the worst collapses were all above ~200k tokens; compaction removed them instantly. **Context amplifies, it does not cause.**

Hence the threshold of 5, aimed at the "one per sentence" drift.


## Authorship: replacements are recorded as "the user said it" (fixable since 0.3.0)

Stock DSH only lets a plugin write replacement messages as `user`. So a reasoning block with characters stripped turns into a **user turn** in the history — on the next request the model reads it as something *you* said, not as its own thinking.

This can't be worked around inside the plugin: both checks live in the host, and writing `assistant` is rejected outright (`assistant/message … lacks an identified message`, `does not match an open turn and step`).

### With a host patch

Loosen those two checks and the plugin can write replacements as `assistant`: the characters are gone, the speaker is still the same. This repo ships `tools/patch-host.mjs`, which does a **same-length** binary edit — the file size and every offset stay identical.

```bash
# List only; the script locates DSH's app.asar by itself.
node tools/patch-host.mjs

# Write once the list looks right. It backs up to app.asar.bak-<timestamp> first.
node tools/patch-host.mjs --write
```

On Windows, if you would rather not open a terminal, double-click `tools\一键打补丁.cmd`; it runs the same second step and asks you to restart.

It patches three things:

| Patch | What it does |
| --- | --- |
| assistant role checks (two `if` conditions) | lets the plugin write `assistant` messages, so authorship survives |
| the token-meter `throw` | makes metering skip messages written outside a step; otherwise compaction fails with `has no matching step/start` |

- If it finds no DSH, or more than one install, it **exits and lists the paths** so you can name the right one: `node tools/patch-host.mjs "D:\...\resources\app.asar" --write`.
- Restart DSH, then set `replaceRole: "assistant"` in the config.
- Verify: run it again without `--write`; it should say the three patches are already in place.
- **A DSH update restores the original app.asar** and all three patches are gone. The symptom is an error when the plugin writes, with the history untouched — the session is not damaged, stripping just stops. Re-apply after upgrading.
- To roll back, copy `app.asar.bak-<timestamp>` back.

```yaml
replaceRole: "assistant"   # default "user"; only with the host patch
```

### Without the patch

The default is `replaceRole: "user"`: the plugin works anywhere, with the authorship caveat above. If that's a dealbreaker, don't install it — or use `/strip-last` manually and read the result yourself.

## Which layer this changes (a trade-off)

Comparable plugins — the ones that fold repeated reasoning, or cut a loop mid-stream — stay in the plugin layer and use the host's own APIs. To keep authorship, this one goes into the host's `app.asar`: two role checks, the token-meter line, same-length rewrite.

What that buys is exactly one thing: a stripped reasoning block is still signed as the assistant's own, not as something the user said. Without it a plugin can only write the replacement as `user`, and the model reads it as user speech on the next turn.

**Why it has to be this spot**: the other four routes were tried first.

1. Rewrite history but keep the author — the host only accepts `user` role for replacements; `assistant` is refused.
2. Rewrite the request — the outgoing object is frozen; assigning throws `TypeError`.
3. Rewrite generation — the incremental object is frozen too, same wall.
4. Patch the host but loosen only one check — after authorship, there is a second one: an `assistant` message must belong to an open turn, so replacing older history is still refused.

All four dead ends led here: loosen both, same-length edit.

The costs are stated up front:

- **It follows the DSH version.** An upgrade restores the original `app.asar` and the patch must be re-applied; the `if` shapes may change too. The script stops and asks for a path when it finds no DSH or several installs; run it again without `--write` to confirm all three patches are in place.
- **From the outside, editing a packaged file looks like the same move malware makes.** The only thing separating the two is open source + a reproducible script + a rollback path. So the exact lines are written down here rather than hidden.
- It still works without the patch — the authorship just changes (`replaceRole: "user"`).

In one line: this is our trade-off, not a claim that we are cleverer.

## 0.4.0: three small things

**1. Fall back when the host refuses.**
A DSH upgrade restores the stock `app.asar` and the patch is gone. Previously that write simply failed; now the first rejection switches to writing `user`, keeps the deletion, logs one line, and stops retrying `assistant`. Authorship reverts to "the user said it", but the feature still works.

**2. Skip steps another plugin already replaced.**
A replaced step is no longer in `surface`. The plugin checks before writing; if it's gone, it moves on, so two plugins can't fight over the same span.

**3. The zero-width receipt can be checked.**
```bash
node tools/check-receipt.mjs "<session file>"
```
Counts whether the code points are still at the start of replacement messages. If they are, the tokenizer hasn't eaten them. No need to run it every time — once in a while is enough.

## If compaction fails with `has no matching step/start`

Before 0.5.8, replacement messages were written outside a step. DSH's token meter rejects that while replaying the whole log for compaction, raising `assistant/message at seq … has no matching step/start event`.

0.5.8 no longer produces such entries, but **entries already in the log cannot be repaired here**: either apply the host patch (so metering skips them) or continue in a new session. No text was lost — only compaction is blocked.

## When the plan leaks into the reply body: report only, you decide

Occasionally the model writes its "list a few candidates, then pick one" scratchpad into the **reply body** — the message the user actually reads. The giveaway is prose English inside a Chinese body:

```
哪句不要，是别熬夜，还是别回来跟我说

Hmm — that's a question, fine occasionally.

Maybe simpler: 行，那就都不提了，你去弄。行，那这两句我都收回，你自己看着办
```

The plugin does not change these by itself; it **scans and reports** (`leakReport`, off by default):

```yaml
        leakReport:
          enabled: true
          reportFile: "C:\\Users\\<you>\\.dsh\\leak-report.md"
          sessions: []        # empty = every session
```

Each new step scans assistant bodies it has not seen yet; a hit appends one line to the report: timestamp, seq, turn, why it matched (draft marker or English prose), and the first 200 characters. **Not a single character is changed.**

To clean one up, read the report, decide which line was actually meant, and hand the plugin a request file via `oneShotFile`:

```json
{
  "sessionId": "session-…",
  "items": [ { "seq": 17561, "text": "看就看，别回头拿我跟人比" } ]
}
```

On the next step the body of that message is replaced with the text you gave; the reasoning is kept as it was, authorship stays hers, and the request file is renamed `.done` so it never runs twice.

Two guards: it only writes `assistant` — if the host declines (no patch) nothing is written at all, never a silent downgrade to "the user said it"; and it only touches a message still on the visible surface.

Why not automatic: choosing what to keep needs judgement (usually the last line, sometimes the first), and a wrong cut is worse than a report.
## Three read-only commands and a patch check (0.6.1)

Three read-only commands inside DSH:

- `/echo-guard-status` — is the host patch in place, which role do rewrites use, are stats and the leak scan on.
- `/echo-guard-stats` — last 7 days: steps rewritten, characters removed, which filler is most common (needs `statsFile`).
- `/echo-guard-leaks` — the 20 most recent leaked-plan entries (needs `leakReport`).

**Patch check.** A DSH upgrade replaces `app.asar` wholesale, which wipes all three patches, and the plugin would quietly fall back to "the user said it". Since 0.6.1 it checks once at startup (read-only, no writes) and reports into the log and `/echo-guard-status`; if a patch is missing it says so, instead of waiting for the first failed write.

It also runs standalone, without starting DSH:

```bash
node tools/check-host.mjs                       # find the current DSH
node tools/check-host.mjs "D:\...\app.asar"     # or point at the file
node tools/check-host.mjs --json                # machine-readable
```

One check reads the whole 200MB `app.asar`, so the result is cached (`~/.dsh/echo-guard-host.json`) and reused while size and mtime are unchanged.
## Changelog

| Version | What changed | Why |
|---|---|---|
| 0.1.0 | First release: strip filler bursts, keep everything else verbatim | — |
| 0.2.0 | Per-word thresholds; manual "strip last turn" plus a request-file entry | 「好」 and 「嗯」 differ a lot in density; one shared threshold misfires |
| 0.3.0 | Configurable `replaceRole`; ships the host patch so replacements can be written as `assistant` | As `user`, the model reads stripped reasoning as something the user said |
| 0.3.1 | With the assistant role, reasoning and spoken text go into separate blocks | Otherwise the UI reads the whole scratchpad out as the reply |
| 0.4.0 | Fall back to `user` when `assistant` is refused, and stop retrying; check the step is still on the surface before writing | DSH upgrades overwrite the patch; another plugin may already have replaced the step |
| 0.4.1 | Default receipt is zero-width and flush against the text | A visible receipt left an empty line above the reasoning |
| 0.5.0 | Two exemptions (quoted 「…」 is never deleted; `嗯，` + content is kept); one-line startup self-check | Quotes hold candidate wording she is still weighing |
| 0.5.1 | Sentence mode `sentenceFillers` | 「用。」 has to be judged as a whole line |
| 0.5.2 | Optional dedupe and hard stop, both off | Room for looping and mid-stream interruption without changing defaults |
| 0.5.3 | Steps with tool calls are handled — settled turns only, replaced together with their results | Half a pair leaves "a result with no call", which the host rejects |
| 0.5.4 | Folding became dedupe: keep the first occurrence, hide nothing | Hiding the whole block was too aggressive |
| 0.5.5 | Re-ship `lib/core.mjs`, `tools/`, `LICENSE` | 0.5.2–0.5.4 tarballs were missing files and failed to load |
| 0.5.6 | The receipt lists how many of each filler were removed; the command card expands to the rewritten reasoning | "removed 3 characters" says nothing about correctness |
| 0.5.7 | 嗯/好 standing alone after an em dash go together with the dash and its punctuation | Deleting only the character left a dangling dash and broke the sentence |
| 0.5.8 | Writes are queued and land once the step is open | Writing outside a step made DSH's token meter fail compaction with `has no matching step/start` |
| 0.5.9 | English words follow the Chinese rules (standalone `GOOD`, `good.` after a dash, case-insensitive); the draft-line cap keeps the newest two | English thinking produced whole-line `GOOD`; `用：` lines kept copying themselves |
| 0.5.10 | Host patch merged into one command: find `app.asar`, apply all three edits, self-check | Hand-editing offsets was error-prone |
| 0.5.11 | README corrected (stale "11 conditions") | It no longer matched the script |
| 0.5.12 | Post-pass: drop lines that are only fillers or only punctuation; stop stripping empty 「」 that was already in the text | A 333-sample audit found residues like 「嗯」 and 「。」 |
| 0.5.13 | `tools\一键打补丁.cmd` for Windows double-click; "30-second start" section | Fewer people need a terminal |
| 0.6.0 | Report-only scan for leaked plans; rewrite one body by seq; only downgrade `assistant` when the role is refused; single-message rewrites pass one source seq | Plans do leak into reply bodies (34 of 9327 in one old session); the last two are bugs found in the field |
| 0.6.1 | Three read-only commands (status / stats / leaks), the patch-check tool and startup check, removal stats | Upgrades wipe the patch with nobody noticing; what was removed was only in a debug log |
| 0.6.2 | After a hard stop, the next turn's first step cleans the repeated lines out of that message (`stop.cleanup`) | The stop only ends the turn; the loop text stays in history |
| 0.6.3 | A line-initial 「嗯，」 repeated three or more times is no longer exempt: the opener goes, the content stays | Every line starting with 「嗯，」 is a verbal tic, not a conversational opener |
| 0.6.4 | Dedupe / hard stop / whole-line GOOD on by default; `tools/audit.mjs` to measure first; write failures counted; skip the scan when the surface is unchanged; `peerDependencies` declares dsh ≥0.2; English word rule tightened to whole-line and line-end only | Installing should do something; users should be able to measure on their own history; the audit's first two samples caught `— good, consistent with note` being deleted |
| 0.6.5 | Fix: `cordis.patch.yml` still had `dedupe.enabled: false` / `stop.enabled: false`, overriding the new code defaults; now true | Found right after 0.6.4 went out, and a published version cannot be re-published |
## Version and testing

**Version 0.6.5.** (0.1.0 → 0.2.0: per-word thresholds; manual `/strip-last` and request-file entry. 0.2.0 → 0.2.1: `OK` and `let me go` added to the default filler list. 0.2.1 → 0.3.0: configurable `replaceRole`; with the host patch, replacements can be written back as `assistant`, so authorship is preserved. Ships `tools/patch-host.mjs`. 0.3.0 → 0.3.1: with the assistant role, the stripped reasoning goes into a `reasoning` block and the spoken text into a `text` block. 0.3.1 → 0.4.0: fall back to `user` when the host rejects an `assistant` write; skip a step another plugin already replaced; ship `tools/check-receipt.mjs`. 0.4.0 → 0.4.1: the default receipt is zero-width and sits flush against the text. 0.4.1 → 0.4.2: README gains the "next to thinking-guard" and "notes for plugin authors" sections, and states that upstream `thinking-guard` still writes `user`. 0.4.2 → 0.4.3: notes that pressing the manual pass while a turn is running is refused, and why. 0.4.3 → 0.5.0: two exemptions (quoted 「…」 is never deleted; `嗯，` followed by content is kept) and a one-line startup self-check in the log. 0.5.0 → 0.5.1: sentence mode `sentenceFillers` (chars that are a closing marker on their own, e.g. 「用。」). 0.5.1 → 0.5.2: optional dedupe and hard stop, both off by default. 0.5.3: steps with tool calls are handled too — settled turns only, replaced together with their tool results. 0.5.4: folding became dedupe — a sentence repeated ≥5 times keeps only its first occurrence; nothing is hidden. 0.5.5: the package ships `lib/core.mjs`, `tools/`, and `LICENSE` again — 0.5.2–0.5.4 tarballs were missing them, which made the plugin fail to load. 0.5.6: the receipt lists how many of each filler were removed, and the command card expands to show the rewritten reasoning. 0.5.7: 嗯/好 standing alone after an em dash are removed together with the dash and the trailing punctuation (`「尾巴的事我记着」——嗯。` → `「尾巴的事我记着」`), instead of leaving a dangling dash. 0.5.8: writes are queued and land only after the step has started — writing an assistant message outside a step made DSH token meter fail compaction with has no matching step/start; the manual pass therefore takes effect on the next step. Historical entries left by older versions cannot be repaired here: use the host patch or a new session. 0.5.9: English filler words follow the same rules as the Chinese ones (a standalone GOOD or a dash-led good., case-insensitive; good point inside a phrase is left alone), and draft lines are capped — both 用： and USE: count, keeping only the last two. 0.5.10: the host patch ships as one command — it locates app.asar, applies all three edits (two for authorship, one for token meter) and self-checks; it stops and asks for a path when no DSH or several installs are found. 0.5.11: README cleanup — the stale "11 conditions" and "refuses to write when the count does not match" wording now matches the 0.5.10 script. 0.5.12: a final cleanup pass after deletion — a line left holding only a filler char (好/嗯/用) or only punctuation is dropped instead of surviving as a fragment ("嗯", "。"); empty 「」 that was already in the text is no longer removed. 0.5.13: ships `tools\一键打补丁.cmd`, a double-click host patcher for Windows (finds DSH, applies the three edits, asks you to restart); README gains a 30-second start. 0.6.0: adds a report-only scan for plans leaking into the reply body (`leakReport`, off by default, writes nothing but a report) and a request-file entry for rewriting one body by seq (`oneShotFile`; assistant-only, reasoning untouched, cleanup you decide); an `assistant` write rejected for a malformed request no longer disables assistant writes for the rest of the process; single-message rewrites pass exactly one source seq (the host rejects duplicates). 0.6.5: fixes two `enabled: false` entries in `cordis.patch.yml` that were overriding the new code defaults.)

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

**Both installed, same step: not exercised.** Since 0.5.4 both sides can touch the same step (stripping and dedupe each have their own criteria), so the old "each handles its own steps" split is gone. The pre-write check (is this step still on the surface) catches most of it, but both plugins decide inside the same pre-step, so there is a window: by the time the second one writes, the first may have already replaced it. The result is either a failed write or a duplicate replacement.

So: enable the matching feature on one side only. If you do run both, look for `跳过（已被替换）` in the log — that means they collided.

## Host-patch safety (for security scanners and reviewers)

`tools/patch-host.mjs` and `tools\一键打补丁.cmd` rewrite DSH's installed `app.asar`. The boundaries:

- **User-initiated only.** The plugin itself (`lib/`) never calls the patcher at runtime and never touches the host on its own. Without running it, the plugin still works — replacements are just written as user messages.
- **List by default.** A plain run only reports what it would change; writing requires `--write` (or double-clicking the `.cmd`).
- **Backup first.** It copies `app.asar` to `app.asar.bak-<timestamp>` before writing; rollback is copying that back.
- **Same-length edits only.** Two `if` conditions and one `throw … return state;`. File size and every offset stay identical; nothing is added, removed or reordered.
- **Stops when unsure.** If no DSH install is found, or several are found, the script exits and lists the paths instead of guessing.
- **Only two optional writes, both off by default.** A debug log is written (`fs.appendFileSync`) only when `debugFile` is configured; the request-file bridge listens and writes `.result.json` (`fs.writeFileSync`) only when `manual.requestFile` is configured. With neither set, the plugin writes no files at all, and any path it writes to comes from the user's own config.
- **No network, no credentials.** It reads local files and writes that one `app.asar`; there are no requests, no keys, and it does not read user data.

If a scanner flags "modifies another program's installation file", these are the facts for the review.

## Limitations

- DSH only; built on `session.append` + `surfaceOp`.
- Steps with tool calls are skipped by design.
- Tokenizers may swallow invisible characters — measure before using a zero-width receipt.

## Notes for anyone writing a similar plugin

Four things learned the hard way:

1. **Never test a history-rewriting entry point on the session you're working in.** If the turn is still running and a tool result hasn't come back, replacing that step orphans the call and the whole history is broken.
2. **An `assistant` replacement must carry `message.id` inside `data.message`.** Put it on `data.id` instead and nothing complains at the time, but the session refuses to load on the next open.
3. **Fill in `turn`, `step`, `stream`, and `usage`.** The host only checks shapes, and rejects when one is missing.
4. **Verify after writing.** Not by reading the log, not by looking at the UI — decompress the session file and check the message fields.

## Test

```bash
npm test
```

## Credits

Host API usage was learned from [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit) by walksls (MIT) — same problem, same API. The code here is rewritten and keeps only the strip behaviour.

## License

MIT.
