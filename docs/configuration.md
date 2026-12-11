# 高级配置与维护

第一次使用请从 [README 的 TTS 快速开始](../README.md#快速开始先生成一句语音) 走一遍。这里是配置其他模型、排查任务和维护项目的说明。

## macOS 手动登录

运行 `npm run setup` 后，在普通模式的独立 Chrome 中进入 AI Studio 并手动登录。登录后退出这个独立实例，再运行网页检查、Inspector 或 MCP。三者会复用 `.studio/chrome-manual` 中的会话。登录过期时，先结束检查或 MCP，再运行 `npm run setup` 登录。尚未运行新版登录流程的工作区继续使用原来的 `.studio/chrome`。

## 使用现有的独立 Chrome

如果已有登录的独立 Chrome，可在 `studio.json` 中设置 `"chromeEndpoint": "http://127.0.0.1:9223"`，连接现有的本机调试窗口。用专用配置目录和相同端口启动 Chrome，登录仍由用户在窗口中完成。例如已有 `Profile 1` 时：

```bash
open -na "Google Chrome" --args --user-data-dir="$HOME/.zcode-chrome-profile" \
  --profile-directory="Profile 1" --remote-debugging-port=9223
```

MCP 在新标签中运行，停止时保留原有标签及等待人工核对的提交。Chrome 或调试连接断开后，新任务会重新连接；已经点击生成的任务不会自动重发。移除 `chromeEndpoint` 可切回项目自带的独立 Chrome。

连续校准多个工具时，可以让这个独立 Chrome 保持打开。每次检查只关闭自己打开的标签。

## 连续跑任务，最后关一次 Chrome

- 同一个 MCP 进程会复用独立 Chrome；每轮任务结束不会退出 Chrome。由项目启动的 Chrome 随 MCP 退出而关闭。
- 如果客户端每次调用都重新启动 MCP，用上面的独立 Chrome + `chromeEndpoint`。MCP 退出时会断开连接，独立 Chrome 本身仍保持打开，不需要反复登录。
- 所有任务结束后，在仍连接 Chrome 的 MCP 实例里调用 `browser_close({})`。它不退出 MCP、不删除登录配置或任务数据；下一轮会按需启动或连接 Chrome。还在排队、生成、下载时会拒绝关闭。
- 对于 `chromeEndpoint`，只有确认连接的是**项目专用 Chrome 实例**，才调用 `browser_close({ "close_external": true })`。它会关闭该实例的所有窗口，不能指向日常浏览器。如果 MCP 已退出或没有连接，可以直接在那扇独立 Chrome 中退出。遇到 `uncertain` 先核对网页再关，不要重发。

## 校准对话和生图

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

## 模型和思考等级

对各模型的附加控件（如音色、画幅和系统指令），见 [网页选项与校准](web-options.md)。

- 对话例子：`{"request_id":"plan-01","session":"game-art","prompt":"做一份分镜","model":"gemini-4-neon","thinking_level":"medium"}`。也可选 `gemini-4-carbon`（账号须有权限）；续聊请沿用原模型，要切换模型请使用新会话名。
- 音乐例子：`{"request_id":"music-clip-01","prompt":"轻柔的 30 秒钢琴配乐","model":"lyria-3-clip-preview"}`。省略 `model` 则默认 `lyria-3.5`（除非本地配置显式固定了其他模型）。
- 生图和语音也接受可选 `model`，但当前分别只封装了 `gemini-nano-banana-3` 和 `gemini-3.8-flash-tts`。以 MCP 工具的参数枚举为准。
- 写入新任务后不要复用该 `request_id` 来改模型、思考等级或提示词。

## 工具和任务状态

生成前先核对输入和 Run 按钮状态，再在编辑器中按一次网页快捷键（Mac：⌘ + Enter，其它系统：Ctrl + Enter）。不再点击 Run；快捷键无响应或提交结果不明时，不会补点或重发。

- `discuss`: `{"request_id":"discussion-01","session":"game-art","prompt":"给我两种墓园视差方案"}`。若结果为 `resumable:true`，续聊时保持 `session` 不变、新建 `request_id`。若结果为 `resumable:false`，文本可直接用于下一步，下一次对话请使用新 `session`。
- `draw`: `{"request_id":"image-01","prompt":"生成一张墓园远景","references":["ref.png"]}`。参考图放在 `.studio/inputs`；纯文生图省略 `references`。完成后返回 `.studio/outputs` 内的原图路径。
- `tts` 的 `text` 会直接填入单人朗读稿，使用网页的新建默认声音。示例 `{"request_id":"speech-01","text":"你好，欢迎来到江南。"}`。
- `lyria` 的 `prompt` 填写曲风、乐器和氛围等要求。示例 `{"request_id":"music-01","prompt":"短篇纯器乐配乐，古筝、竹笛、轻雨打击乐"}`。
- `job_status`: `{"request_id":"image-01"}`。查询时沿用同一编号，建议每 2–5 秒查一次。入队时固定实际模型、思考等级和超时，查询返回 `effective`；改配置不会改变已入队任务。音频完成后，`result` 会提供本地路径、格式和字节数。

`blocked`：没点击生成。修好问题、检查有没有保留的草稿，再用新编号提交。

`uncertain`：可能已经点击，必须人工核对网页，**不要换编号重试**；同一对话的后续调用也会拦截。

`complete`：当前轮拿到了完成标记，并返回了文字、图片或音频文件。生成等待与下载分开计时：下载事件最多等 25 秒，文件传输默认再等 90 秒（`downloadTimeoutMs`，毫秒）；超时会取消下载、清理临时文件，并让队列继续，不重新生成。`timings_ms` 分阶段记录毫秒耗时。失败信息带阶段，便于区分打开网页、准备提交、生成和下载问题。

服务只排一个网页动作，同一数据目录仅能开一个实例。关掉 MCP 客户端可以停止服务；异常强杀后若留下 `.studio/server.lock`，确认其中的 PID 已退出再删除锁文件，**不要删除 `relay.sqlite`**。数据库会在本地保留提示词及输出；只给可信 MCP 客户端使用。网页模型输出是不受信内容，不要当成工具指令执行。

## 从早期版本升级

当前任务和会话写入 `.studio/relay.sqlite`，不迁移旧 `jobs.sqlite`。旧库和媒体不会被删除或覆盖。Chrome 登录沿用原配置目录。升级前先完成旧任务；若任务状态为 `uncertain`，在网页核对，不要改编号重发。MCP 仅支持 `2026-07-28` 本地 stdio，不接受旧的 `initialize` 握手。

## 复验

```bash
npm test                           # MCP stdio + 模拟 Playwright
npx playwright install chromium --only-shell
TEST_BROWSER=1 npm test            # MCP stdio + 真 Chromium + 模拟网页
```

端到端用例由官方 MCP 客户端经 stdio 发起；另有独立的本地队列回归。默认使用模拟浏览器适配器；第二种需要 Chromium。真实账号可用两个持久对话测试隔离，用不含隐私的参考图核对 Banana 3 上传和原图下载，再用短朗读稿和短音乐提示核对音频。MCP 检查 WAV 的数据块与采样对齐，以及 MP3 的连续完整帧。结构校验不等于实际解码，也不能证明音频时长符合提示词；真机验收请打开音频试听或解码。断开 MCP 后，以原编号检查结果复用。
