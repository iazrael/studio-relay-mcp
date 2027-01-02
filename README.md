# StudioRelay

让 AI 助手通过本机 Chrome 使用 Google AI Studio 和 Google Flow，生成文字、图片、语音、音乐和视频。StudioRelay 操作网页，不直接调用 Gemini API，也不需要 Gemini API Key。

**适合谁：** 想在 Mac 上把 AI Studio 和 Flow 的网页能力接进 MCP 客户端的开发者。这是独立项目，与 Google 无关；目前只做本地使用。

## 实测样例：烟雨江南

这套图和音频由 StudioRelay 通过 AI Studio 网页生成并下载。用 Gemini 4 Neon（High）写图像提示词，再交给 Nano Banana 3 出图。

<a href="examples/demo/jiangnan-portrait.jpg"><img src="examples/demo/jiangnan-portrait.jpg" width="350" alt="AI 生成的烟雨江南肖像：月白汉服女子倚在园林回廊栏杆旁"></a>

- [原图 · 1752 × 2336](examples/demo/jiangnan-portrait.jpg)
- [中文朗读 · WAV · 6.06 秒](examples/demo/jiangnan-narration.wav)，Gemini 3.8 Flash TTS
- [江南配乐 · MP3 · 28.42 秒](examples/demo/jiangnan-score.mp3)，由早期的 **Lyria 3 Clip Preview** 生成；当前默认 **Lyria 3.5**，此样例不作为 3.5 的实测证据。

## 支持的工具

| 工具 | 默认模型 | 产物 |
| --- | --- | --- |
| `discuss` | Gemini 4 Neon，可显式选 Carbon | 对话文字，可指定思考等级 |
| `draw` | Nano Banana 3 | 图片，可附参考图 |
| `flow_image` | Nano Banana 3 | Flow 生图，可引用已有角色和上一张成功图 |
| `flow_video` | 调用时指定 | 视频 MP4，可传首帧 |
| `flow_trim` | Scenebuilder | 在新场景裁剪并下载 MP4 |
| `flow_preflight`、`flow_list_assets`、`flow_get_asset` | 不调用模型 | 检查页面、列出可见视频、查看详情 |
| `flow_reconcile`、`flow_download` | 不调用模型 | 核对或补下载原视频任务 |
| `tts` | Gemini 3.8 Flash TTS | 单人朗读音频 |
| `lyria` | Lyria 3.5，可显式选 Lyria 3 Clip Preview | 音乐文件 |
| `job_status` | 不调用模型 | 查询进度、文字或本地文件路径 |
| `job_retry_download` | 不调用模型 | 用原编号补取已确认的网页产物 |
| `studio_reconcile` | 不调用模型 | 核对未确认的原页，按指纹认领图像或音频并补下载 |
| `browser_tabs` | 不调用模型 | 查看槽位、占用任务及保护原因 |
| `list_options` | 不调用模型 | 查看本机为该网页校准的可选参数 |
| `browser_release_draw` | 不调用模型 | 用末次 request_id 核验并关闭非活动的已完成生图页，临时会话关闭后无法恢复 |
| `browser_close` | 不调用模型 | 全部任务结束后关闭独立 Chrome |

## 仓库与运行方式

| 独立服务 | 所有权 | 启动（在仓库根目录） |
| --- | --- | --- |
| MCP | `packages/mcp/`：生成工具、浏览器驱动、任务队列及恢复 | `npm start -w @studio-relay/mcp` |
| 制作工作台 | `packages/workbench/`：Web、HTTP 后端、项目和媒体制作工具 | `npm start -w @studio-relay/workbench` |

两服务分别运行：MCP 默认监听 `127.0.0.1:6889/mcp`，工作台默认 `127.0.0.1:6888`。工作台只用 MCP 协议请求上游生成；MCP 不导入工作台。MCP 停止时仍可浏览、编辑本地工程。不要再使用旧 stdio 或组合启动入口。PM2 可统一管理两个独立进程：`pm2 startOrReload ecosystem.config.cjs --update-env`。从旧版升级时须先停止旧 stdio 实例并重新加载 PM2 配置，更新客户端 URL 与令牌，详见[升级步骤](docs/configuration.md#从早期版本升级)。

一个视频主题对应一个文件工作区；已有科普工程可在原路径登记，无需搬动各期。见[工作区规范与转换指南](docs/规范/工作区.md)。

分别运行 `npm test -w @studio-relay/mcp` 和 `npm test -w @studio-relay/workbench`；跨进程验收用 `npm run test:integration`。详见[测试分层](docs/规范/测试分层.md)和[拆包设计](docs/设计/制作工作台与MCP分包.md)。

## 快速开始：先生成一句语音

**准备：** 已验证的系统是 **macOS + Google Chrome**。需要 **Node.js 22.18+**（推荐 24 LTS）、能登录 Google AI Studio 的账号，以及支持 **MCP `2026-07-28`（`server/discover`）** 的 Streamable HTTP 客户端。仅支持旧握手的客户端连不上。

### 1. 安装并登录

```bash
git clone https://github.com/iazrael/studio-relay-mcp.git
cd studio-relay-mcp
npm ci
npm run setup -w @studio-relay/mcp
```

在弹出的独立 Chrome 中手动登录 Google AI Studio。看到工作台后，从 Chrome 菜单退出这个独立实例，再运行下一步。macOS 上首次登录在普通 Chrome 窗口中完成，后续检查和 MCP 会复用专用配置目录里的登录会话。`setup` 会创建 `studio.json`，工具仍需逐个校准启用。

### 2. 启用并检查 TTS

在 `studio.json` 的 `tts` 段将 `"calibrated": false` 改成 `true`，其他字段先不动。然后运行：

```bash
STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- tts
```

这一步只检查模型和网页控件，不提交生成。若检查失败，先确认账号看到的是同一个模型和编辑器，再按 [高级配置](docs/configuration.md) 校准；不要跳过检查。对话、生图和音乐可以稍后再启用。

### 3. 接入客户端并验收

先启动 MCP：

```bash
npm start -w @studio-relay/mcp
```

客户端选择 Streamable HTTP，URL 填 `http://127.0.0.1:6889/mcp`，请求头填 `Authorization: Bearer <本机令牌>`。不设置环境令牌时，MCP 首次启动以 0600 权限创建 `~/.config/studio-relay/mcp.token`（已有安全文件则继续使用）；也可通过 `STUDIO_MCP_TOKEN` 安全地为两个服务及客户端配置同一令牌。不得将令牌放进仓库、截图或公开日志。工作台默认读取本机令牌，并使用上述地址，无需启动嵌入式 MCP。

让客户端调用 **`tts`**：`{"request_id":"hello-tts-01","text":"你好，欢迎来到江南。"}`。然后用 **`job_status`** 查询 `{"request_id":"hello-tts-01"}`。看到 `complete` 后，打开 `result.path` 返回的本地音频试听。这才算第一次跑通。

连续任务沿用原 `session`，每轮提交新的 `request_id`。生图、语音和音乐也可省略 `session`，使用当前工具和模型的默认会话。任务结束后不会自动关 Chrome。最后可调用 `browser_close({})`；如需跨 MCP 客户端退出继续保留窗口，见下方高级配置。

同一 MCP 进程内，AI Studio 和 Flow 各自按生成提交时间计时。同平台两次生成提交至少间隔 20 秒，网页重跑也计入。生成耗时已超过 20 秒时无需再等。补下载和裁剪不计入间隔，仍按队列顺序执行。重启后重新计时。

## 分镜制作与续跑

按[系列制作规范](.agents/skills/video-director/references/series.md)准备 `production.json`。从仓库根目录运行 `node packages/workbench/tools/production.mjs status 工程/production.json` 查看台账。首次执行用 `run`，审核通过后用 `resume`，首帧全部通过后用 `video` 启动 Flow 批次。生成会消耗平台额度。

`draw`、`tts` 或 `lyria` 返回 `uncertain` 时先查 `job_status`。已确认产物用 `job_retry_download`。缺少产物凭证时，可用 `studio_reconcile({request_id})` 核对提交时的原标签页。人工确认画面或音频属于本单后，再调用 `studio_reconcile({request_id, fingerprint})` 带回刚才的指纹。它会重新核验并排队补下载。旧任务缺少提交记录、原页已关闭或归属有疑问时停止。下载成功后仍需单独检查会话是否可接续。

## Google Flow

原生 Flow 已在真站完成视频生成和副本裁剪。先按 [Flow 配置](docs/flow.md) 登录并绑定项目。生成视频时可开启 `track_result`，遇到 `uncertain` 用原编号调用 `flow_reconcile`。恢复路径通过了模拟页回归。

制作连续分镜时，先用 `flow_image` 选择项目中的角色，再传 `previous_request_id` 续图。生图已在真站检查到提交前，角色选择和生成后下载仍待真站验收。分镜示例见 [Flow 使用说明](docs/flow.md#连续生图)。从脚本或已有素材续剪可使用仓库技能 `$video-director`，见[制作手册](docs/需求/视频制作.md)和[文档索引](docs/README.md)。

## 使用边界

- **不走 API 不等于免费或不限额。** 模型能否使用取决于账号、套餐或项目；网页改版也可能需要重新校准。
- 只使用专用 Chrome 配置。不要分享或提交 `.studio/`、登录资料或私有配置。提示词和参考图会送到所选的 Google 网站，不是离线生成。
- 如果任务返回 `uncertain`，生成按钮可能已经点过。先用原编号查询并检查网页。若 `download_retryable:true`，用 `job_retry_download` 补下载。**不要换编号重发**。

可按任务指定音色、画幅、分辨率、透明背景或对话设置，参见 [网页选项与校准](docs/web-options.md)。更多内容见 [高级配置、模型参数、任务状态与测试](docs/configuration.md)。遇到问题可 [提 Issue](https://github.com/iazrael/studio-relay-mcp/issues)，附 macOS、Chrome、MCP 客户端版本及失败阶段；不要贴 Cookie、登录资料或私密输入。

## 许可证

源代码和文档采用 [MIT 许可证](LICENSE)。

### 家庭局域网访问独立工作台

在本机私有文件 `~/.config/studio-relay/cloudcli.env`（权限 600）中设置 `STUDIO_WORKBENCH_LAN=<工作台私网IPv4>`，将占位符连同尖括号换成工作台电脑的私网 IPv4。首次或更新工作台时先运行 `npm ci` 和 `npm run build -w @studio-relay/workbench`，再使用 `pm2 startOrReload ecosystem.config.cjs --update-env` 或启动 `npm start -w @studio-relay/workbench`。同网段设备即可打开 `http://<工作台私网IPv4>:6888/`。

HTTP 没有加密；部署时可配置工作台账号登录，未配置时同网段允许的设备可以查看素材和使用已开启的功能。只在可信网络开启，不做公网端口转发。关闭时将 `STUDIO_WORKBENCH_LAN=` 留空并重启。写入和 AI 开关见[本机工作台与 PM2](docs/configuration.md#本机工作台与-pm2)。
