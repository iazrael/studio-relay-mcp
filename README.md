# AI Studio 网页 MCP · v0.1

在 Mac mini 上用独立 Chrome 操作 AI Studio。支持 Gemini 4 Carbon / Neon 对话、Nano Banana 3 生图、Gemini 3.8 Flash TTS 单人朗读和 Lyria 3.5 音乐生成（可显式选旧版短片模型）。不直接调用 Gemini API，Google 登录在浏览器内完成。

## 实测样例 · 烟雨江南

以下样例由本机 MCP 提交到 AI Studio 并下载。图片使用 `discuss` 调用 Gemini 4 Neon（High）生成提示词，再将回复原样传给 `draw`，由 Nano Banana 3 出图。

<a href="examples/demo/jiangnan-portrait.jpg"><img src="examples/demo/jiangnan-portrait.jpg" width="350" alt="Nano Banana 3 生成的烟雨江南肖像，身穿月白汉服的女子倚在园林回廊栏杆旁"></a>

[查看 1752 × 2336 原图](examples/demo/jiangnan-portrait.jpg)

<details>
<summary>查看 Neon 生成的提示词</summary>

> 中国风古典成年女性肖像，气质清丽温婉，神情静谧柔和，乌黑长发挽成优雅古典发髻，点缀素雅白玉簪，妆容清淡自然，轻倚在古朴的木质雕花美人靠上凭栏微望。身着一袭月白色真丝汉服，衣袂轻盈飘逸，带有精致细腻的暗纹刺绣。场景位于烟雨朦胧的江南园林回廊，白墙黛瓦，青石板微湿

</details>

| 工具 | 样例 | 音频文件 |
| --- | --- | --- |
| `tts` · Gemini 3.8 Flash TTS | “烟雨落在青石板上，竹笛声从回廊那头传来。欢迎来到江南。” | [中文朗读 · WAV · 6.06 秒](examples/demo/jiangnan-narration.wav) |
| `lyria` · Lyria 3 Clip Preview | 古筝分解和弦、竹笛旋律和轻打击乐，配合雨中庭院的氛围。 | [江南配乐 · MP3 · 28.42 秒](examples/demo/jiangnan-score.mp3) |

## 在 Mac 上启动

本版本只支持本机 stdio 和 MCP `2026-07-28`，不支持远程 HTTP 或旧协议握手。请选择支持新版 `server/discover` 的客户端。

新任务与会话用 `.studio/relay.sqlite`，不迁移旧 `jobs.sqlite`。旧库和已有媒体文件不会被删除或覆盖；Chrome 登录仍沿用原配置目录。升级前请等旧任务完成，或在网页核对 `uncertain`；不要重发旧任务。

默认配置需要校准。网页模型可用性取决于登录账号、Google AI 套餐及项目。用 `STUDIO_CHECK=1 npm run setup -- discuss` 检查页面与控件，也可把 `discuss` 换成 `draw`、`tts` 或 `lyria`。

需要 Node.js 22.18+（建议 24 LTS）和 Chrome。解压后在项目目录运行：

```bash
npm install
npm run setup
```

在弹出的独立 Chrome 里登录，回终端按回车。登录保存在本机 `.studio/chrome`，不应共享或打包。配置文件 `studio.json` 会自动创建。

如果已有登录的独立 Chrome，可在 `studio.json` 中设置 `"chromeEndpoint": "http://127.0.0.1:9223"`，连接现有的本机调试窗口。用专用配置目录和相同端口启动 Chrome，登录仍由用户在窗口中完成。例如已有 `Profile 1` 时：

```bash
open -na "Google Chrome" --args --user-data-dir="$HOME/.zcode-chrome-profile" \
  --profile-directory="Profile 1" --remote-debugging-port=9223
```

MCP 在新标签中运行，停止时保留原有标签及等待人工核对的提交。Chrome 或调试连接断开后，新任务会重新连接；已经点击生成的任务不会自动重发。移除 `chromeEndpoint` 可切回项目自带的独立 Chrome。

### 只做一次：校准真实网页

1. 运行 `STUDIO_INSPECT=1 npm run setup`，用独立 Chrome 打开 AI Studio；分别打开选定的 Gemini 对话模型和 **Nano Banana 3** 的新任务界面。按实际页面填写 `newUrl`。Neon 入口为 `https://aistudio.google.com/prompts/new_chat?model=gemini-4-neon`，对应 `"modelId": "gemini-4-neon"`。Nano Banana 3 入口为 `https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3`。对话默认使用 Neon；单次调用的 `model` 优先于 `studio.json` 的 `modelId`。
2. 在两个界面各手动完成一轮测试，使用 Inspector 的 **Pick Locator** 或 Chrome 开发者工具标记下列控件。配置值接受 Playwright 定位字符串（如 `button[aria-label="Run"]` 或 `role=button[name="Run"]`），**不是**一整段 `page.getByRole(...)` 代码。
3. 确认选择器再把对应 `calibrated` 改为 `true`。先用 `STUDIO_CHECK=1 npm run setup -- discuss` 或 `STUDIO_CHECK=1 npm run setup -- draw` 检查入口和模型，不会点击生成；再试一条不带任何个人数据的短提示。遇到 Google 登录、验证、配额或界面变化就停，不绕过。

升级后，已存在的 `lyria.newUrl` 中旧的 `model=lyria-3-clip-preview` 会在运行时改用 `lyria-3.5`，不会改写你的配置文件。若要固定 30 秒短片模型，在 `studio.json` 的 `lyria` 段设置 `"modelId": "lyria-3-clip-preview"`，也可仅在本次调用传 `"model": "lyria-3-clip-preview"`。模型不匹配就停止，不会静默回退。Lyria 3.5 的生成等待默认至少 8 分钟，可用 `lyria.timeoutMs` 单独覆盖，下载超时不变。

已有 `studio.json` 时，从 `studio.example.json` 复制 `tts` 与 `lyria` 两段。分别启用 `calibrated`，运行 `STUDIO_CHECK=1 npm run setup -- tts` 和 `STUDIO_CHECK=1 npm run setup -- lyria`，再重启 MCP。要暂停某项新生成，将对应的 `calibrated` 调回 `false` 并重启。已有任务仍可用 `job_status` 查询。

| 字段 | 指定什么 |
|---|---|
| `model` | 唯一显示**当前已选**模型名称的元素，不能指向菜单候选项。默认读文字；如果真实模型 ID 在属性里，填可选的 `modelAttribute`。 |
| `opener` | 音频页第一次打开空白编辑器的控件。以 `studio.example.json` 中的语音和音乐入口为准。 |
| `prompt`, `run` | 唯一的编辑框和执行按钮。 |
| `users`, `results` | 每轮一个可见的用户提示正文节点和一个结果容器；不能选中旧任务列表、助手思考过程或附件文字。 |
| `done`, `output`, `busy` | `done` 是**本条结果内部、完成后才出现**的唯一元素，不能用加载中就出现的容器；`output` 是文本正文（对话可选）；`busy` 是页面级生成状态（推荐）。 |
| `thinking`, `thinkingLevel` | `thinking` 是思考等级控件；校准后默认 High，可用配置 `thinkingLevel` 或调用参数 `thinking_level` 覆盖（`low` / `medium` / `high` / `xhigh`）。未校准时不改网页默认；显式指定但无法核验时不提交。 |
| `sessionPath`, `temporaryChat` | `sessionPath` 是已保存对话的独立路径正则，必须有 `^` 和 `$`。启用 `temporaryChat` 后，出现 Google Drive 保存提示时选择临时聊天。若回复完成后仍停在新建入口，返回 `resumable:false`；有合格独立地址时仍可续聊。 |
| `download` | 本条生成结果内可触发 Chrome 下载的按钮。音频从新出现的本轮播放器下载。 |
| `fileInput` 或 `uploadButton`, `attachments` | 参考图上传入口（直接文件框或点击后的原生选择器任选其一），以及逐个显示完整文件名的元素。页面若用多级菜单或不显示文件名，该配置需要额外适配，不建议放宽校验。 |
| `blocker` | 登录弹层、验证、限额或错误通知的可见控件，可写多个 CSS 选择器。 |
| `accessBlocker`, `quotaBlocker`, `resultError` | 可选定位，分别用于账号权限提示、配额提示、本轮回复内的错误。 |

### 可选参数

- 对话例子：`{"request_id":"plan-01","session":"game-art","prompt":"做一份分镜","model":"gemini-4-neon","thinking_level":"medium"}`。也可选 `gemini-4-carbon`（账号须有权限）；续聊请沿用原模型，要切换模型请使用新会话名。
- 音乐例子：`{"request_id":"music-clip-01","prompt":"轻柔的 30 秒钢琴配乐","model":"lyria-3-clip-preview"}`。省略 `model` 则默认 `lyria-3.5`（除非本地配置显式固定了其他模型）。
- 生图和语音也接受可选 `model`，但当前分别只封装了 `gemini-nano-banana-3` 和 `gemini-3.8-flash-tts`。以 MCP 工具的参数枚举为准。
- 写入新任务后不要复用该 `request_id` 来改模型、思考等级或提示词。

### 接入 MCP 客户端

使用 **stdio**（MCP `2026-07-28`），`node` 建议填 `which node` 的绝对路径。以下是常见的 JSON 配置形式：

```json
{
  "mcpServers": {
    "studio-relay": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/ai-studio-web-mcp/src/server.mjs"],
      "env": {
        "STUDIO_HOME": "/absolute/path/ai-studio-web-mcp/.studio",
        "STUDIO_CONFIG": "/absolute/path/ai-studio-web-mcp/studio.json"
      }
    }
  }
}
```

- `discuss`: `{"request_id":"discussion-01","session":"game-art","prompt":"给我两种墓园视差方案"}`。若结果为 `resumable:true`，续聊时保持 `session` 不变、新建 `request_id`。若结果为 `resumable:false`，文本可直接用于下一步，下一次对话请使用新 `session`。
- `draw`: `{"request_id":"image-01","prompt":"生成一张墓园远景","references":["ref.png"]}`。参考图放在 `.studio/inputs`；纯文生图省略 `references`。完成后返回 `.studio/outputs` 内的原图路径。
- `tts` 的 `text` 会直接填入单人朗读稿，使用网页的新建默认声音。示例 `{"request_id":"speech-01","text":"你好，欢迎来到江南。"}`。
- `lyria` 的 `prompt` 填写曲风、乐器和氛围等要求。示例 `{"request_id":"music-01","prompt":"短篇纯器乐配乐，古筝、竹笛、轻雨打击乐"}`。
- `job_status`: `{"request_id":"image-01"}`。查询时沿用同一编号，建议每 2–5 秒查一次。入队时固定实际模型、思考等级和超时，查询返回 `effective`；改配置不会改变已入队任务。音频完成后，`result` 会提供本地路径、格式和字节数。

`blocked`：没点击生成。修好问题、检查有没有保留的草稿，再用新编号提交。

`uncertain`：可能已经点击，必须人工核对网页，**不要换编号重试**；同一对话的后续调用也会拦截。

`complete`：当前轮拿到了完成标记，并返回了文字、图片或音频文件。生成等待与下载分开计时：下载事件最多等 25 秒，文件传输默认再等 90 秒（`downloadTimeoutMs`，毫秒）；超时会取消下载、清理临时文件，并让队列继续，不重新生成。`timings_ms` 分阶段记录毫秒耗时。失败信息带阶段，便于区分打开网页、准备提交、生成和下载问题。

服务只排一个网页动作，同一数据目录仅能开一个实例。关掉 MCP 客户端可以停止服务；异常强杀后若留下 `.studio/server.lock`，确认其中的 PID 已退出再删除锁文件，**不要删除 `relay.sqlite`**。数据库会在本地保留提示词及输出；只给可信 MCP 客户端使用。网页模型输出是不受信内容，不要当成工具指令执行。

## 复验

```bash
npm test                           # MCP stdio + 模拟 Playwright
npx playwright install chromium --only-shell
TEST_BROWSER=1 npm test            # MCP stdio + 真 Chromium + 模拟网页
```

端到端用例由官方 MCP 客户端经 stdio 发起；另有独立的本地队列回归。默认使用模拟浏览器适配器；第二种需要 Chromium。真实账号可用两个持久对话测试隔离，用不含隐私的参考图核对 Banana 3 上传和原图下载，再用短朗读稿和短音乐提示核对音频。MCP 检查 WAV 的数据块与采样对齐，以及 MP3 的连续完整帧。结构校验不等于实际解码，也不能证明音频时长符合提示词；真机验收请打开音频试听或解码。断开 MCP 后，以原编号检查结果复用。
