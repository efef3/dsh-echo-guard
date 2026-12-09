# dsh-echo-guard

[![npm](https://img.shields.io/npm/v/dsh-echo-guard)](https://www.npmjs.com/package/dsh-echo-guard)
[![license](https://img.shields.io/npm/l/dsh-echo-guard)](./LICENSE)
[![dsh.so risk](https://cdn.dsh.so/badge/dsh-echo-guard-efef3.svg)](https://www.dsh.so/artifact/dsh-echo-guard-efef3/?ref=badge)
[![dsh.so install · dsh 0.2.3-alpha.2](https://cdn.dsh.so/badge/install/dsh-echo-guard-efef3@0.2.3-alpha.2.svg)](https://www.dsh.so/artifact/dsh-echo-guard-efef3/?ref=badge-install)

一个 DeepSeek Harness（DSH）插件：把「收束词灌水」从**模型可见的思考历史**里删掉，其余一个字不动。

![删前 / 删后](docs/compare.png)

同一段思考的删前 / 删后：红色是删掉的字。她的原话、判断、最后的答案一个字没动。

## 30 秒上手

```bash
npm i dsh-echo-guard
```

装完就能用：默认删「好」「嗯」、整行 `GOOD`、超量的草稿行，同一句复读会去重，死循环会当场掐掉。

**想删了字还挂在她名下**（不是变成“用户说的”），Windows 双击 `tools\一键打补丁.cmd`，Mac / Linux 跑 `node tools/patch-host.mjs --write`。脚本会自己找 DSH、打三处补丁、提示重启；升级 DSH 会把这补丁冲掉，插件启动时会自己查出来并提示。

不打补丁也能用，只是署名会降成“用户说的”。

## 先量再开

不用先装，拿你自己的会话文件跑一遍，看它会动多少：

```bash
node tools/audit.mjs "C:\Users\你\.dsh\sessions\...\session.v4.jsonl.zstd"
```

只读。输出：可审计的思考多少条、会命中多少（百分比）、平均保留多少字、删得最多的前几条前后对照。

一个真实会话（8313 条思考、四十多天的对话）跑出来：命中 **1389 条（16.7%）**，平均保留 **94.2%**——每次只删几个字。`n`n`--suggest` 会把「整行只有一个短词、反复出现」的挑出来排行，给一行可直接粘的 `fillers`，比如跑她那个会话得出来的是 `["Good", "好", "用", "Do it", "Hmm"]`。结构词（Draft、Final、Plan 这类）会被排除。

## 它做什么

一段思考里出现下面任一种情况就动手，其余原文照录：

| 触发 | 默认 | 动作 |
|---|---|---|
| 「好」「嗯」成堆（默认 5 次，可配） | 开 | 只删单独成句的那几个，词里的（好像／刚好／挺好）留着 |`n| 自定义词，包括多字的「好嘞」「嗯嗯」「got it」 | 关 | 同样只删单独成句的；用 `audit --suggest` 从你自己的会话里挑 |
| 同一句复读 ≥5 次 | 开 | 只留第一处，不藏整段、不加说明 |
| 整行只有一个 `GOOD`，或句尾贴一个 `good.` | 开 | 删掉；句中正常的 `good, consistent` 不动 |
| 「用：」／`USE:` 草稿行超过 2 条 | 开 | 只留最新两条 |
| 一行一个「嗯，」连到 3 次以上 | 开 | 删掉「嗯，」，后面的内容留着 |
| 模型正写时同一句到 25 次 | 开 | 当场掐掉这一轮；下一轮第一步把那段重复清干净 |
| 正文里混进推敲（整段英文草稿） | 关 | **只写报告，一个字不改** |

事件流一个字不动：改的是“模型读到的那一层”，原文还在日志里，随时能捞。

## 配置

```yaml
        fillers: ["好", "嗯"]
        fillerMinCounts: { "好": 5, "嗯": 3 }   # 每个字各算各的
        sentenceFillers: ["用"]                # 整行只有一个「用」也算
        standaloneFillers: ["GOOD"]
        draftKeep: 2
        dedupe: { enabled: true, minRepeats: 5 }
        stop: { enabled: true, minRepeats: 25, minShare: 0.2, cleanup: true }
        onlySessions: []                       # 空 = 全部会话
        replaceRole: "user"                    # 打了补丁填 "assistant"
        statsFile: "C:\\Users\\你\\.dsh\\echo-guard-stats.json"
        leakReport: { enabled: false, reportFile: "" }
```

不想要哪一项就 `enabled: false` 或空数组。

## 三条只读命令

在 DSH 里敲：

- `/echo-guard-status` —— 宿主补丁在不在、现在写回成什么角色、统计和漏推敲开没开
- `/echo-guard-stats` —— 最近 7 天删了多少字、命中多少步、哪类字最多
- `/echo-guard-leaks` —— 最近 20 条“正文混进推敲”的记录（要先开 `leakReport`）

补丁也能单独查，不用启动 DSH：`node tools/check-host.mjs`。

## 署名：为什么要打补丁

DSH 只让插件往后追加消息，不让改原来那条。想让她“读到的那版”干净，只能追加一条替换；新消息默认算“用户说的”。

`tools/patch-host.mjs` 改宿主里三处判断（同长度替换、文件大小不变、写前备份），让替换能写成 `assistant`。边界写清楚：只在人手动跑时执行、默认只列不改、找不到 DSH 或装了多个会停下让你指定、不联网。

## 跟同类的关系

- **thinking-guard**（dsh-degeneration-kit）：折叠整段，写回 `user`。两个别同时开“重复处理”，会抢同一条消息。
- **session-detox**：离线剪会话文件，清极短碎句和压缩摘要。它改文件、我们改可见历史；两边都装的话，先用它清一次、重启，再开我们的日常删字。
- **repetition-suppressor**：流里按标定阈值拦重复，能自动重试。它管“已经刷起来了”，我们管“还没成气候就删掉”。

## 限制

- 只对 DSH 有效。
- 带工具调用的步不碰（整步替换留给 thinking-guard）。
- 判据是“几个特定的字”，换语言、换模型就未必适用；不确定就先跑 `tools/audit.mjs`。
- 压缩摘要不碰——实测那里面不会长这类废话。

## 测试与发版

```bash
npm test                          # 117 条
node tools/release-check.mjs      # 发版前自查：版本号、测试、yml 默认值、README、包内容、语法
```

## 改版记录

当前版本 0.7.1。

| 版本 | 改了什么 |
|---|---|
| 0.7.1 | 引号里的字不删（「」、""、“”都护）；引号只剩一半时也不删；删完行尾不再留落单的分号；「？！」不再被压成「？」 |
| 0.7.0 | 支持多字词（好嘞／嗯嗯／got it）；`audit --suggest` 从你自己的会话里挑词表；新增 `release-check` |
| 0.6.5 | 修 `cordis.patch.yml` 里两处 `enabled: false`——会盖掉代码的新默认值 |
| 0.6.4 | 去重／急停／整行 GOOD 默认打开；新增 `tools/audit.mjs`、失败记账、`peerDependencies`（dsh ≥0.2）；收紧英文词规则只认整行和行尾 |
| 0.6.3 | 一行一个「嗯，」连到 3 次以上不再豁免 |
| 0.6.2 | 急停掐完之后，下一轮第一步清掉那段重复 |
| 0.6.1 | 三条只读命令、补丁体检、删字统计 |
| 0.6.0 | 正文漏推敲的巡看（只报）、按 seq 改写一条 |
| 0.5.x | 写回排队到步骤内、破折号整段删、英文词规则、草稿行封顶、残渣清理、一键打补丁、回执明细 |
| 0.4.x | `assistant` 被拒自动降级、写前确认步骤还在、零宽回执 |
| 0.1–0.3 | 第一版删字；每词各自门槛；手动清上一轮；宿主补丁保署名 |

设计取舍和每条规则的来历（为什么破折号要连标点一起删、为什么写回要排队）在 [docs/design-notes.md](docs/design-notes.md)。

## 来源

宿主接口的用法参考过 [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit)（作者 walksls，MIT）——同一个问题、同一套 API。代码是重写的，只保留「删字」这一件事。

## 许可

MIT
