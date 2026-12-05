# dsh-echo-guard

[![npm](https://img.shields.io/npm/v/dsh-echo-guard)](https://www.npmjs.com/package/dsh-echo-guard)
[![license](https://img.shields.io/npm/l/dsh-echo-guard)](./LICENSE)

一个 DeepSeek Harness（DSH）插件：把「收束词灌水」从**模型可见的思考历史**里删掉，其余一个字不动。

## 它治什么

长对话跑久了，模型的思考里会出现一种退化：每句话后面盖个章——「好。」「好。」「好。」……

整段思考最后只剩那个字，正文反而没发出来。

这不是模型变笨，是**高压下的过度确认**：它每改一版就自我确认一次，确认动作又生出新动作，越确认越多。而历史里全是这种样本，下一轮它照着学。

更麻烦的是：DSH 会把历史里的 `reasoning` 块回传给上游，所以这段复读不只是"这一步废了"——它留在上下文里，之后每一步、每一轮都带着它重放。

## 它做什么

一段思考里，收束词累计 ≥ N 次（默认 5）时：

1. **只删单独成句的那几个**——「好。」「好，」；词里的（「好像」「刚好」「挺好」）留着；
2. **其余原文照录**，一个字不改；
3. 在可见历史里留**一行回执**（可配，也可以设成零宽字符或留空）。

事件流一个字不动。所以「模型记得什么」和「日志里写的是什么」可以同时对。

## 它不做什么

- **不折叠**整段复读。那是 [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit) 里 thinking-guard 的活，两个插件可以同时装：本插件只处理**没有工具调用的纯思考步**，带工具调用的整步留给它，互不抢同一段改写。
- **不省钱**。删几个字，token 几乎不变（实测剩下 90%~97%）。它的价值是"不再拿这些当示范教模型"，不是省 token。

## 装法

从 npm 装：

```bash
pnpm add dsh-echo-guard
```

在 DSH 的插件管理器里装也行，spec 写 `dsh-echo-guard@^0.2.0`。

本地改代码时用 `link:`：在 profile 的 `package.json` 里加一条 `link:` 依赖，并把它加进 `dsh.profile.bundles`。

配置见 `cordis.patch.yml`。

**第一次建议 `dryRun: true`**，跑一天看日志里命中多少、删掉多少，再决定阈值。

## 词表

```yaml
fillers: ["好", "嗯", "OK", "let me go"]   # 中英各两个，0.2.1 起的默认
```

规则：

- **计数**算全部：`好` 会数进「好像」，`OK` 会数进 `Okay`。
- **删除**只删单独成句的：前面不是词、后面是标点/空白/行尾。
- 中文按汉字边界判，英文按字母数字边界判；多词短语（`let me go`）整句删。
- 不想要哪个词，从 `fillers` 里删掉就行——计数和删除都只认名单里的。

### 每个词各算各的（0.2.0）

```yaml
fillers: ["好", "嗯", "OK", "let me go"]
fillerMinCounts:
  "好": 5
  "嗯": 3
  "OK": 5
  "let me go": 3
burstMinCount: 5      # 没单独配的词用这个
```

各算各的，**不互相凑数**：「好 4 个 + 嗯 2 个」不算命中，因为两边都没到自己的线。
命中哪个只删哪个——嗯够 3 但好只有 2，就只删嗯，好一个不动。

为什么不合计：合起来算会让两个词互相掩护，各自其实都没到线也会被清。

## 手动清上一轮（0.2.0）

自动那条要攒够次数。有时候不用等：想现在就清掉上一条，用 `/strip-last`。

- 在 DSH 里打字 `/strip-last` 就清当前这个框的上一轮；
- 别的进程（比如手机上的门）可以写一个请求文件，插件读它、清完把结果写回 `.result.json`：

```yaml
manual:
  enabled: true
  requestFile: "C:\\Users\\you\\.dsh\\strip-last.json"   # 不填 = 只留斜杠命令
```

三条边界：

- 只看**最近的那一条纯思考步**，不是整个历史；
- 带工具调用的步不碰（那是整步替换的活，不归这个插件）；
- **正在跑的那一轮不碰**——消息还在流上时换掉，工具结果回来会找不到调用，历史就坏了。

## 回执

删完会在那条历史里留一行。三种配法：

- `receipt: "⟪已整理⟫"` —— 默认，看得见；
- `receipt: ""` —— 完全不留。**不建议**：看不见的改动等于篡改历史，使用者某天翻回去会以为字本来就在；
- `receipt: "\u200B\u200B\u200B"` —— 看不见，但按码点查得到。

## 实测数据（1000+ 条真实思考）

- 那个词的出现次数：中位数 1，P90 = 4，P99 = 12，≥5 次的只占 7%。
- 位置：开头 10% 只占 2%，**最后 20% 占 40%**——是收束动作，不是起笔习惯。
- 崩得最狠的那几条都在 20 万 token 以上；压缩之后立刻消失。**上下文是放大器，不是原因。**

所以阈值定在 5，专抓「一句一个」的分散型；整段复读交给折叠和急停阀。


## 署名：替换消息写成了“用户说的”（0.3.0 起可改）

原版 DSH 只允许插件把替换消息写成 `user`。于是删过字的思考，在历史里变成一条**用户发言**——模型下一轮读上下文，会把这句当成你说的，而不是它自己说的。

这不是插件能绕过去的：两道校验在宿主里，写 `assistant` 会被直接拒（`assistant/message … lacks an identified message`、`does not match an open turn and step`）。

### 打了补丁之后

宿主松开那两处校验，插件就能把替换消息写成 `assistant`：字删了，说话的人还是原来那个。仓库里带 `tools/patch-host.mjs`，做的是**同长度**二进制改写——只动 `if` 条件，文件大小和所有偏移都不变。

```bash
# 先只列，别写。正常应该找到 11 处。
node tools/patch-host.mjs "C:\Program Files\DeepSeek Harness\resources\app.asar"

# 确认数目对得上再写。写之前自动备份成 app.asar.orig-<时间戳>。
node tools/patch-host.mjs "C:\Program Files\DeepSeek Harness\resources\app.asar" --write
```

要放开的就两句话，一共 11 个条件：

| 校验 | 处数 |
| --- | --- |
| `assistant/message embeds its source stream and cannot carry sourceEventSeqs` | 5 |
| `does not match an open turn and step` | 6 |

- 找到的数目对不上就**别写**：说明 DSH 版本变了，`if` 的形状可能也变了，照错的位置改会把宿主改坏。
- 改完重启 DSH，再把配置里的 `replaceRole` 改成 `"assistant"`。
- **升级 DSH 会把 app.asar 换回原版**，补丁就没了。表现是插件写 assistant 时报错、历史一个字不动——不会把会话弄坏，只是删字停摆。升级完重打一次。
- 要退：把 `app.asar.orig-<时间戳>` 复制回去。

```yaml
replaceRole: "assistant"   # 默认 "user"；打了宿主补丁才用这个
```

### 不打补丁的时候

默认 `replaceRole: "user"`，在别的机器上照常能用，代价就是上面说的署名问题。接受不了就别装；或者只用 `/strip-last` 手动清，清完自己看一眼。

## 我们动到哪一层（取舍）

同类插件——折叠整段复读的、看到循环就打断的——都停在插件层，用宿主给的接口。这套为了保住署名，改到了宿主的 `app.asar`：两处校验、11 个 `if` 条件、同长度改写。

换来的只有一件事：删过字的思考还署本人名，不会变成“用户说的”。不动这一层，插件只能把替换消息写成 `user`，模型下一轮会把它当成用户发言。

代价写在明处：

- **跟版本走**。DSH 升级会把 `app.asar` 换回原版，补丁得重打；版本一换，`if` 的形状也可能变，`tools/patch-host.mjs` 找不到或数目对不上时不会写。
- **从外面看，改打包文件这个动作跟恶意软件是同一种手法**，只能靠“开源 + 脚本可复现 + 能回退”来区分。所以改的是哪几行，README 里写清楚，不藏。
- 不打补丁也能用，只是署名会变（`replaceRole: "user"`）。

一句话：这是我们的取舍，不是我们更厉害。

## 版本与验证

**版本 0.3.1。**（0.1.0 → 0.2.0：每个词各算各的门槛；新增手动清上一轮 `/strip-last` 和请求文件入口。0.2.0 → 0.2.1：默认词表加上 `OK`、`let me go`。0.2.1 → 0.3.0：`replaceRole` 可配，配合宿主补丁能把替换消息写回 `assistant`，署名不再变；附 `tools/patch-host.mjs`。0.3.0 → 0.3.1：写 `assistant` 时把「删过字的思考」和「说出口的话」分成两块（`reasoning` / `text`），界面不再把思考当正文念出来。）

在以下环境实测通过（2026-12-05）：

- DSH 0.2.2-rc.5（Windows）
- Node 24.22.1
- 验证方式：先 `dryRun: true` 跑一轮，日志里命中 5 段思考；再关掉 dryRun 重跑，5 段全部真改写。
- 逐条核对过：
  - 替换消息的 id 形如 `echo-guard-<seq>`，来源 `plugin:echo-guard`，正文以回执开头；
  - 原始 `assistant/message` 事件仍在事件流里，一个字没动；
  - 命中的 5 段全是「纯思考 + 正文」、零工具调用——带工具调用的步按设计跳过；
  - 另一个会话的文件没有被写过（`onlySessions` 生效）。
- 单测：`node --test test/core.test.mjs`，16 个用例全过。

**未验证**：两个插件同时命中同一步的交叉场景。设计上不重叠（带工具调用的步本插件直接跳过），但确实没实测到。

## 限制

- 只对 DSH 有效，用的宿主接口是 `session.append` + `surfaceOp`。
- 只处理没有工具调用的步（带工具调用的整步替换会跟 thinking-guard 打架）。
- 分词器可能吞掉不可见字符，用零宽回执前先实测。

## 测试

```bash
npm test
```

`lib/core.mjs` 是纯函数、不依赖宿主，单测覆盖中英文、词内/独立、标点清理。

## 来源

宿主接口的用法参考过 [dsh-degeneration-kit](https://github.com/walksls/dsh-degeneration-kit)（作者 walksls，MIT）——同一个问题、同一套 API。代码是重写的，只保留了「删字」这一件事。

## 许可

MIT。
