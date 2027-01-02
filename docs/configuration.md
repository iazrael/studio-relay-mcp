# 高级配置与维护

> 基准：3b0e591 / 2027-01-01

第一次使用请从 [README 的 TTS 快速开始](../README.md#快速开始先生成一句语音) 走一遍。这里是配置其他模型、排查任务和维护项目的说明。

## macOS 手动登录

运行 `npm run setup -w @studio-relay/mcp` 后，在普通模式的独立 Chrome 中进入 AI Studio 并手动登录。登录后退出这个独立实例，再运行网页检查、Inspector 或 MCP。三者会复用 `.studio/chrome-manual` 中的会话。登录过期时，先结束检查或 MCP，再运行 `npm run setup -w @studio-relay/mcp` 登录。尚未运行新版登录流程的工作区继续使用原来的 `.studio/chrome`。

## 使用现有的独立 Chrome

如果使用外接常驻 Chrome，可在 `studio.json` 中设置 `"chromeEndpoint": "http://127.0.0.1:9223"`，然后用仓库脚本启动项目专用调试窗口（固定使用 `.studio/chrome-<port>` 目录，并启用 `--use-mock-keychain --password-store=basic` 避免 macOS 钥匙串弹窗阻塞网络）：

```bash
npm run chrome
# 首次登录可直接附带目标网址：
npm run chrome -- https://aistudio.google.com/
```

首次启动在窗口中手动登录一次 Google（AI Studio / Flow 共用会话），后续重启直接复用 `.studio/chrome-<port>` 里的登录态，无需反复登录。

MCP 为每个会话打开并复用专用标签。使用外部 Chrome 时，已经提交过的标签会保留，MCP 重连后可以找回原标签。重连不会重新提交任务。移除 `chromeEndpoint` 可切回项目自带的独立 Chrome。

连续校准多个工具时，可以让这个独立 Chrome 保持打开。每次检查只关闭自己打开的标签。

## 连续跑任务，最后关一次 Chrome

- 同一个 MCP 进程会复用独立 Chrome；每轮任务结束不会退出 Chrome。由项目启动的 Chrome 随 MCP 退出而关闭。
- MCP 是独立常驻服务，客户端退出不停止它。使用独立 Chrome + `chromeEndpoint` 时，MCP 服务退出会断开连接，独立 Chrome 本身仍保持打开，不需要反复登录。
- 所有任务结束后，在仍连接 Chrome 的 MCP 实例里调用 `browser_close({})`。它不退出 MCP、不删除登录配置或任务数据；下一轮会按需启动或连接 Chrome。还在排队、生成、下载时会拒绝关闭。
- 对于 `chromeEndpoint`，只有确认连接的是**项目专用 Chrome 实例**，才调用 `browser_close({ "close_external": true })`。它会关闭该实例的所有窗口，不能指向日常浏览器。如果 MCP 已退出或没有连接，可以直接在那扇独立 Chrome 中退出。遇到 `uncertain` 先核对网页再关，不要重发。

## 校准对话和生图

1. 运行 `STUDIO_INSPECT=1 npm run setup -w @studio-relay/mcp`，用独立 Chrome 打开 AI Studio；分别打开选定的 Gemini 对话模型和 **Nano Banana 3** 的新任务界面。按实际页面填写 `newUrl`。Neon 入口为 `https://aistudio.google.com/prompts/new_chat?model=gemini-4-neon`，对应 `"modelId": "gemini-4-neon"`。Nano Banana 3 入口为 `https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3`。对话默认使用 Neon；单次调用的 `model` 优先于 `studio.json` 的 `modelId`。
2. 在两个界面各手动完成一轮测试，使用 Inspector 的 **Pick Locator** 或 Chrome 开发者工具标记下列控件。配置值接受 Playwright 定位字符串（如 `button[aria-label="Run"]` 或 `role=button[name="Run"]`），**不是**一整段 `page.getByRole(...)` 代码。
3. 确认选择器再把对应 `calibrated` 改为 `true`。先用 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- discuss` 或 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- draw` 检查入口、模型、上传入口及选项绑定摘要，不会点击生成；再试一条不带任何个人数据的短提示。遇到 Google 登录、验证、配额或界面变化就停，不绕过。

升级后，已存在的 `lyria.newUrl` 中旧的 `model=lyria-3-clip-preview` 会在运行时改用 `lyria-3.5`，不会改写你的配置文件。若要固定 30 秒短片模型，在 `studio.json` 的 `lyria` 段设置 `"modelId": "lyria-3-clip-preview"`，也可仅在本次调用传 `"model": "lyria-3-clip-preview"`。模型不匹配就停止，不会静默回退。Lyria 3.5 的生成等待默认至少 8 分钟，可用 `lyria.timeoutMs` 单独覆盖，下载超时不变。

已有 `studio.json` 时，从 `studio.example.json` 复制 `tts` 与 `lyria` 两段。分别启用 `calibrated`，运行 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- tts` 和 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- lyria`，再重启 MCP。要暂停某项新生成，将对应的 `calibrated` 调回 `false` 并重启。已有任务仍可用 `job_status` 查询。

| 字段 | 指定什么 |
|---|---|
| `model` | 唯一显示**当前已选**模型名称的元素，不能指向菜单候选项。默认读文字；如果真实模型 ID 在属性里，填可选的 `modelAttribute`。 |
| `opener` | 音频页第一次打开空白编辑器的控件。以 `studio.example.json` 中的语音和音乐入口为准。 |
| `prompt`, `run` | 唯一的编辑框和执行按钮。 |
| `users`, `results` | 每轮一个可见的用户提示正文节点和一个结果容器；不能选中旧任务列表、助手思考过程或附件文字。 |
| `done`, `output`, `busy` | `done` 是**本条结果内部、完成后才出现**的唯一元素，不能用加载中就出现的容器；`output` 是文本正文（对话可选）；`busy` 是页面级生成状态（推荐）。 |
| `thinking`, `thinkingLevel` | `thinking` 是思考等级控件；校准后默认 High，可用配置 `thinkingLevel` 或调用参数 `thinking_level` 覆盖（`low` / `medium` / `high` / `xhigh`）。未校准时不改网页默认；显式指定但无法核验时不提交。 |
| `sessionPath`, `temporaryChat` | `sessionPath` 是已保存对话的独立路径正则，必须有 `^` 和 `$`。启用 `temporaryChat` 后，出现 Google Drive 保存提示时选择临时聊天。若回复完成后仍停在新建入口，返回 `resumable:false`；有合格独立地址时仍可续聊。 |
| `download` | 本条音频结果内可触发 Chrome 下载的按钮。下载前会等待本轮播放器就绪。 |
| `imageViewer` | 生图查看器的 `image`、`dialog`、`download` 和 `close`。依次放大图片、下载并等待文件写入，再关闭查看器。标准 Nano Banana 入口有默认定位。 |
| `submitMethod` | `shortcut` 或 `button`。默认分步移动鼠标并点击 Run 或 Generate。指定 `shortcut` 时仍在编辑器内使用快捷键。 |
| `fileInput` 或 `uploadButton`, `attachments` | 参考图上传入口（直接文件框或点击后的原生选择器任选其一），以及逐个显示完整文件名的元素。可用 `attachmentsBusy` 标记仍在上传的附件，通过 `attachmentRemove` 校准删除按钮，供提交前失败时清理本轮附件。页面若用多级菜单或不显示文件名，该配置需要额外适配，不建议放宽校验。 |
| `blocker` | 登录弹层、验证、限额或错误通知的可见控件，可写多个 CSS 选择器。 |
| `accessBlocker`, `quotaBlocker`, `resultError` | 可选定位，分别用于账号权限提示、配额提示、本轮回复内的错误。 |

## 模型和思考等级

对各模型的附加控件（如音色、画幅和系统指令），见 [网页选项与校准](web-options.md)。

- 对话例子：`{"request_id":"plan-01","session":"game-art","prompt":"做一份分镜","model":"gemini-4-neon","thinking_level":"medium"}`。也可选 `gemini-4-carbon`（账号须有权限）；续聊请沿用原模型，要切换模型请使用新会话名。
- 音乐例子：`{"request_id":"music-clip-01","prompt":"轻柔的 30 秒钢琴配乐","model":"lyria-3-clip-preview"}`。省略 `model` 则默认 `lyria-3.5`（除非本地配置显式固定了其他模型）。
- 生图和语音也接受可选 `model`，但当前分别只封装了 `gemini-nano-banana-3` 和 `gemini-3.8-flash-tts`。以 MCP 工具的参数枚举为准。
- 写入新任务后不要复用该 `request_id` 来改模型、思考等级或提示词。

## 工具和任务状态

四个生成工具都支持同一会话接续。每轮使用新的 `request_id`，续用原 `session`。生图、语音和音乐可以省略 `session`，按工具及模型使用各自的默认会话。显式会话名可以隔离项目，切换模型时使用新的会话名。

- `discuss` 和 `draw` 在原对话中发送后续提示词。有保存地址时，`resumable:true` 表示可以从该地址恢复。临时对话返回 `resumable:false`，同一标签仍打开时可以接续。
- `tts` 和 `lyria` 在同一个编辑器标签页上生成下一段音频。编辑器每轮使用本次的文案或音乐提示词。原标签关闭后请使用新会话名。
- 重启后的历史排队任务为 `paused`，仅查询、检查网页或补取其他产物不会启动它们。`resume_action: submit_same_request` 表示尚未提交，用相同工具、原编号和原参数继续；`job_retry_download` 表示只补下载。接续同一会话时按原顺序恢复。`uncertain` 不适用此规则，不能自动重发。
- AI Studio 当前轮明确显示 `Permission denied`，且能核对原任务、原页、唯一重跑按钮并确认尚无产物时，最多点击一次 `Rerun this turn`，可能额外消耗额度。仅有 HTTP 拒绝、配额限制、超时、断连或任务重启均不触发重跑。需要校准本轮的 `resultError` 和产物定位。
- `discuss` 会在完成控件出现后等待正文稳定再返回。站点若长时间暂停流式输出，仍须核对原页。
- `job_status` 用原 `request_id` 查进度。完成时返回本地路径、格式和大小。状态为 `uncertain` 且带 `download_retryable:true` 时，用 `job_retry_download` 和原编号只补下载。
- 新下载的 Flow 产物另带 SHA-256。文件丢失或损坏时用原编号调用 `flow_download`：先核对本地结构和指纹，只下载已确认的同一产物；旧路径被占用时保留原文件，返回带 `.recovered-` 的新路径。没有既存摘要的旧任务只能做结构和大小检查；有摘要的任务若网页返回不同字节会停止。
  真站补下载的手工验收见 [Flow 补下载验收清单](flow-recovery-checklist.md)。
- `blocked` 表示未发送生成操作。修正原因后可以用新编号提交。`uncertain` 表示提交结果不明，或结果已出现但本地文件未确认。请保留原标签，避免重复提交。同一会话有待处理任务时会暂停接续。

### 从角色卡继续生成分镜

先用 `draw` 生成角色卡，等 `job_status` 返回 `complete` 后，再发后一条。可以在同一对话继续使用角色设定，也可以通过 `reference_jobs` 显式带上已完成图片。来自 `.studio/inputs` 的文件仍使用 `references`。

```json
{"request_id":"cast-01","session":"science-short","prompt":"生成阿科和脂肪君的竖屏角色卡","options":{"aspect_ratio":"9:16"}}
```

```json
{"request_id":"shot-01","session":"science-short","prompt":"保持角色外形，画出跑步机上的开场分镜","reference_jobs":["cast-01"],"options":{"aspect_ratio":"9:16"}}
```

下载等待分为浏览器下载事件（最多 25 秒）和文件传输（默认 90 秒，可配置 `downloadTimeoutMs`）。外部 Chrome 下载时临时把文件定向到本轮任务目录，完成后恢复浏览器的默认下载行为。请使用专用的调试窗口，避免在同一实例并行进行其他下载。

服务只排一个网页动作，同一数据目录仅能开一个实例。关闭 MCP 客户端不会停止服务；停止 MCP 服务进程须独立操作；异常强杀后若留下 `.studio/server.lock`，确认其中的 PID 已退出再删除锁文件，**不要删除 `relay.sqlite`**。数据库会在本地保留提示词及输出；只给可信 MCP 客户端使用。网页模型输出是不受信内容，不要当成工具指令执行。

## 从早期版本升级

当前任务和会话写入 `.studio/relay.sqlite`，不迁移旧 `jobs.sqlite`。旧库和媒体不会被删除或覆盖。Chrome 登录沿用原配置目录。升级前先完成旧任务；若任务状态为 `uncertain`，在网页核对，不要改编号重发。MCP 仅支持 `2026-07-28` 本机 Streamable HTTP，不接受旧的 `initialize` 握手。

### 从旧组合服务或 stdio 实例迁移

1. 先核实在途任务；有未确认的任务保留原编号。关闭旧 MCP 客户端的 stdio 服务配置，并停止它曾启动的生成服务，确认该实例已经退出、旧任务库锁已释放。不要为了启动新服务直接删除锁文件或任务库，也不需搬迁原有 `.studio/` 与 `studio.json`。
2. 在仓库根目录更新代码与依赖（`npm ci`），运行 `npm run build -w @studio-relay/workbench` 生成前端静态应用，使用 `pm2 show studio-relay-workbench` 检查旧工作台记录。如旧记录仍指向已删除的 `tools/workbench.mjs` 或旧组合入口，确认只删除这个项目的旧记录，例如 `pm2 delete studio-relay-workbench`；若另有已确认属于本项目的旧 MCP 进程，同样先停止并删除旧记录。不要操作其他应用。
3. 从仓库根目录重新读取新配置，而不是仅重启旧 PM2 进程：

   ```bash
   pm2 startOrReload ecosystem.config.cjs --update-env
   ```

   核对 `pm2 show studio-relay-mcp` 与 `pm2 show studio-relay-workbench`：运行入口分别为 `packages/mcp/src/server.mjs` 和 `packages/workbench/backend/workbench.mjs`。不使用 PM2 时，在两个终端分别执行 `npm start -w @studio-relay/mcp` 和 `npm start -w @studio-relay/workbench`，直接使用新入口即可。
4. 将所有 MCP 客户端从旧 stdio command/args 改成 Streamable HTTP：默认 URL 为 `http://127.0.0.1:6889/mcp`，请求头为 `Authorization: Bearer <本机令牌>`，协议版本 2026-07-28。工作台仍在 `http://127.0.0.1:6888/`。未设置 `STUDIO_MCP_TOKEN` 时，MCP 会创建或读取 `~/.config/studio-relay/mcp.token`；令牌文件须为当前用户所有的普通文件，权限必须为 0600，不能是符号链接。自定义环境令牌须为 32–256 个 ASCII 字母数字、下划线或连字符，且两服务与客户端完全一致。令牌不应写入公开配置、日志或网页；切勿将 MCP 端口转发公网。
5. 先以工具发现、原任务查询或工作台的任务中心核对连接与历史状态；不需要重新生成历史任务、重置数据库或重新登录 Chrome。确认两进程正常后再按需要执行 `pm2 save`。迁移完成后，普通的 `pm2 restart` 才用于重启已经登记为新入口的服务。


## 工作台前后端工程

前端工程 `packages/workbench/frontend/` 使用 React、TypeScript 与 Vite，后端工程 `packages/workbench/backend/` 使用 Fastify。根目录 `npm ci` 后执行 `npm run build -w @studio-relay/workbench` 构建前端；启动 `npm start -w @studio-relay/workbench`，生产由同一个本地服务托管应用与 API，原端口 6888 不变。无需新服务或数据库，原工作区内容不迁移。切换工作区与切页复用 SPA，账号登录/退出仍由后端控制。单独检查前端 `npm run typecheck -w @studio-relay/workbench-frontend`，独立开发 `npm run dev -w @studio-relay/workbench-frontend`（Vite 监听并重建 dist），另起终端启动本地后端，打开 6888 端口并刷新。开发也使用真实后端提供的登录与工作区配置，不另开绕过鉴权的开发入口。

## 复验

```bash
npm test -w @studio-relay/mcp                         # 模拟浏览器
npm exec -w @studio-relay/mcp -- playwright install chromium
npm run test:browser -w @studio-relay/mcp             # 真 Chromium + 模拟网页
npm test -w @studio-relay/workbench                   # 独立工作台测试
npm run test:integration                             # 双进程协议验收
```

端到端用例由官方 MCP 客户端经本机 HTTP 发起；另有独立的本地队列回归。默认使用模拟浏览器适配器；第二种需要 Chromium。真实账号可用两个持久对话测试隔离，用不含隐私的参考图核对 Banana 3 上传和原图下载，再用短朗读稿和短音乐提示核对音频。MCP 检查 WAV 的数据块与采样对齐，以及 MP3 的连续完整帧。结构校验不等于实际解码，也不能证明音频时长符合提示词；真机验收请打开音频试听或解码。断开 MCP 后，以原编号检查结果复用。

## 视频工作区

工作台默认从仓库根目录的 `workspaces`（可为指向外接盘集合目录的软链，且已排斥入库）发现所有工作区，也可用 `STUDIO_WORKBENCH_WORKSPACES_ROOT` 显式覆盖。完整配置、迁移命令和验收步骤见[工作区规范](规范/工作区.md#首次部署与科普区转换)。

## 工作台账号登录（可选）

在 **工作台服务器进程** 的启动环境中设置一个 JSON 对象（示例密码请替换为独立强密码）：

```sh
export STUDIO_WORKBENCH_USERS='{"alice":"replace-with-strong-password-A","bob":"replace-with-strong-password-B"}'
pm2 restart studio-relay-workbench --update-env
# 不使用 PM2 时：npm start -w @studio-relay/workbench
```

- 一个账号一个密码，支持多个账号；没有注册、角色、工作区级授权或用户数据库。所有登录用户共享已配置的工作区，读写限制继续遵循 `STUDIO_WORKBENCH_WRITE`。未设置变量保持现有本机/局域网/Tailnet访问约束；空值、非法 JSON 或弱于 8 字符的密码拒绝启动。
- 首次访问先登录，成功后返回原页面。会话通过 HttpOnly Cookie 保持，最长 7 天，重启工作台或退出登录失效；其他浏览器的会话不受退出影响。首页工作区选择面板中可退出。更改账号密码后重启即可，不影响项目文件或 MCP。
- 密码只在服务端环境中配置，不写入项目、源码、网页或日志；保护环境配置和 PM2 进程清单。环境变量不是加密存储。不要在共享终端历史或仓库中留下真实密码。
- 登录不改变网络白名单。当前服务使用 HTTP，仅在可信本机/局域网或已有 Tailscale 加密通道内使用；不要把它直接转发到公网或不可信 Wi-Fi。公网 HTTPS 部署不在本功能范围内。

## 本机工作台与 PM2

在仓库根目录运行 `pm2 startOrReload ecosystem.config.cjs --update-env`，启动或重新加载两个独立服务。旧版本先按上文迁移。打开工作台 <http://127.0.0.1:6888/>。MCP 只监听本机 `http://127.0.0.1:6889/mcp`；工作台通过 `STUDIO_MCP_URL` 连接。未设置环境令牌时，MCP 首次启动创建（或读取已有）权限 600 的 `~/.config/studio-relay/mcp.token`，工作台只读此文件。也可安全地在两个服务进程环境中设置相同 `STUDIO_MCP_TOKEN`。不公开 MCP 端口或令牌；工作台的 LAN 选项不改变 MCP 监听范围。

分别用 `pm2 show`、`pm2 restart`、`pm2 stop` 和 `pm2 delete` 管理 `studio-relay-workbench` 或 `studio-relay-mcp`，避免同时运行另一生成队列。脱离 PM2 可分别运行 `npm start -w @studio-relay/mcp`、`npm start -w @studio-relay/workbench`。核对其他进程后再运行 `pm2 save`。

工作台每次启动按字段读取 `~/.config/studio-relay/cloudcli.env`，缺少字段再用进程环境。默认只在本机提供只读服务，关闭真实 AI。文件须归当前用户所有、权限 600、非符号链接、最大 8 KiB。文件不存在时使用环境变量，文件权限不安全或读取出错时退回本机只读并关闭 AI。

旧版 PM2 进程可能保留之前的环境变量。要关闭功能，请显式设为下方的关闭值，删除字段会恢复使用环境变量。

按需在文件里设置下列字段，保留原有密钥。修改后运行 `pm2 restart studio-relay-workbench`。

- `STUDIO_WORKBENCH_WRITE=1` 开启草稿写入，设为 `0` 关闭。
- `STUDIO_WORKBENCH_LAN=<工作台私网IPv4>` 额外监听本机指定的私网 IPv4，留空关闭。仅在可信局域网启用。未配置下述账号时，同网段设备无需登录；HTTP 不加密。
- `STUDIO_WORKBENCH_CLOUDCLI=1` 开启真实 AI 建议，设为 `0` 关闭。

### CloudCLI 接入检查

本机用户的 `~/.config/studio-relay/cloudcli.env` 中填写 `CLOUDCLI_API_KEY=` 右侧的值。文件权限为 600。不要把 key 放进网页、仓库、PM2 配置或命令行。使用工作台专用 key，不复用开发派工凭证。

确认本机 3030 端口由受信任的 CloudCLI 管理后，运行 `node packages/workbench/backend/workbench-cloudcli-check.mjs` 可核对 key、权限和模型目录。检查不派发任务。更换 key 后重启工作台，已建立的连接会缓存旧 key。

开启真实 AI 后，从首页选期，点「AI 助手」，选择镜头，填写意图，查看发送内容并勾选确认，点「发送给 GLM」才会消耗模型额度。模型固定为 zcode / GLM-5.3-Flash / max。CloudCLI 以工作台仓库为工作目录，使用 bypassPermissions，可直接读写文件、执行命令。工作台的草稿只读设置仅限制工作台保存接口。只读时可比较和复制建议。

重启前先核对在途任务，重启不会取消已发出的 CloudCLI 任务。模拟演示入口独立，仍使用假上游。
