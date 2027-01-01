# Google Flow
> 基准：641ad53 / 2026-12-12

Flow 与 AI Studio 共用 StudioRelay 的独立 Chrome、持久任务编号和串行队列，但网页操作分开。仅使用 Flow 可见界面，不调用 Google 私有接口、不读取 Cookie、不处理验证挑战。遇到权限、验证码、配额或界面不符就停。请用一个空白测试项目，验证时不要同时在另一标签生成。

- [Google：生成视频](https://support.google.com/flow/answer/16353334)
- [Google：模型/能力](https://support.google.com/flow/answer/16352836)
- [Google：Scenebuilder 裁剪](https://support.google.com/flow/answer/16935718)

## 登录与校准

1. 暂停 MCP。运行 `npm run setup -w @studio-relay/mcp -- https://flow.google.com/`，在独立窗口中正常登录；若已经配置 `chromeEndpoint`，在对应的专用窗口操作。手工建一个独立测试项目。
2. 在仓库中可使用 `STUDIO_INSPECT=1 npm run setup -w @studio-relay/mcp -- 'https://flow.google.com/project/你的项目ID'`（也支持同项目下的 `/scene/场景ID`）检查页面。把 `studio.example.json` 中的 `flow_video`、`flow_trim` 段落（`ui: "google-flow"`）复制进现有 `studio.json`，填入实际 `projectUrl` 后将 `calibrated` 设为 `true`。
3. 校准后运行 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- flow_video` 与 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- flow_trim`。只读检查只确认页面结构，不生成、不耗额度、不改场景。
4. 真站生成会消耗一次额度。生成时可传 `start_frame` 与可选 `end_frame`（位于 `.studio/inputs/` 下的图片文件名，用于首帧或首尾帧锁定），提交前会关闭 Flow Agent 并核对模型、画幅、时长、分辨率与 `x1` 输出数，只提交一次；生成后进入 `/edit/…` 核对提示词归属并走 `Download media → Original size` 下载校验 MP4。
5. 裁剪时传原片 `clip_id` 与源片相对秒数 `start_seconds` / `end_seconds`，工具会在同项目下新建场景副本（`/scene/…`）操作，仅在播放器读回时间码精确命中目标帧时分割并删除区间外片段，点击 `Done` 保存后重开副本核对剩余时长，再下载场景 MP4，保留原片和原场景。

## 连续生图

`flow_image` 默认复用已校准的原生 `flow_video` 项目。可运行 `STUDIO_CHECK=1 npm run setup -w @studio-relay/mcp -- flow_image` 检查入口。先在 Flow 的 Characters 中准备角色。Google 的[生图帮助](https://support.google.com/flow/answer/16729550)介绍了网页上的 @ 引用。工具通过素材选择器添加角色，调用时填准确名称，省略 @。只生成场景时可省略角色。

第一次调用 `flow_image` 建立人物和场景。

```json
{"request_id":"rain-01","character":"小雨","aspect_ratio":"9:16","prompt":"小雨穿黄色雨衣站在青石桥边，手持透明伞。水彩，薄雾，清晨。"}
```

用 `job_status` 确认上一步为 `complete` 后，再次调用 `flow_image`。工具继承角色名，并从同一项目选取上一步的图片作为参考。

```json
{"request_id":"rain-02","previous_request_id":"rain-01","aspect_ratio":"9:16","prompt":"沿用参考图中小雨的脸、黄色雨衣、透明伞和水彩色调。她走到桥中央，回头看向岸边。"}
```

- 同时只在这个项目生成一张。保持上一张图在可见列表中。找不到素材、角色重名或读回不一致时停止。角色按名称匹配，同名重建可能改变身份。逐张审图后再续作。
- 图片成功后从 `result.path` 取文件。若未核对新图提示词，先在网页核对，勿换编号重发。核对成功但下载失败时，按下面的原号补下载流程处理。

## 补下载已确认的图片或裁剪副本

仅当 `job_status` 为 `uncertain` 且 `download_retryable: true` 时，用 `job_retry_download` 和原 `request_id` 补下载；再次查询同一编号。不重新生成、不创建新场景、不重新裁剪。`flow_reconcile` 仍用于视频核对。

- 图片：在原项目保留唯一可见的原图片。核对提示词后、清理临时草稿前保存原项目和素材 ID 的任务凭证。首次下载失败时尚无文件哈希，补取依赖该项目的 `data-media-id` 不被复用，不用会过期的缩略图链接作证明。无法确信素材 ID 不变时请手工核对。补取不重填编辑器，也不会仅凭相同提示词挑图。
- 裁剪：场景 ID 固定，不代表剪辑内容不变。仅当网页显示**每次编辑都会变化、同一版重新打开后保持不变**的唯一版本号，才把它的可见文本定位字符串设为 `flow_trim.sceneRevision`。勿使用场景名、时长、保存成功提示或粗略时间。未校准时首次下载照常进行，但不能自动补取。补取会重开副本，核对原项目、场景、版本、标题、帧率、片段数和目标时长，不操作原场景。
- 旧任务无证据、证据不一致或下载菜单不唯一时停止，手工核对网页。补取流程需在你的账号实测。

## 原生视频示例

```json
{"request_id":"flow-video-01","model":"Veo 3.1 - Lite","aspect_ratio":"9:16","duration_seconds":8,"resolution":"720p","start_frame":"01_hook.png","track_result":true,"prompt":"镜头快速推进……"}
```

生成完成后把 `result.clip_id` 传给同项目的 `flow_trim`。两个工具都通过 `job_status` 返回本地 MP4 路径。恢复与批处理见[制作手册](需求/视频制作.md)。

## 自定义选择器绑定

以下仅适用于未使用 `ui: "google-flow"` 的配置。原生模式无需配置这些选择器。

### 生成器绑定

`projectUrl` 必须是精确的 Flow 项目地址，遇到重定向或跳到其他项目即停止。`ready` 标识已进入目标编辑器；`blocker` 定位任何可见的登录、验证、拒绝或配额界面；`prompt`、`run` 必须是唯一的提示词及生成控件。

`options` 按 [网页选项与校准](web-options.md) 配置：
必须配置 `mode`（Video）、`model`、`aspect_ratio`、`duration`、`outputs`（1）。可选 `resolution`。没有绑定的参数会拒绝，不会暗中切换模型或用默认值替代显式请求。使用实际选项标签；例如实测页面显示 “10 seconds” 而不是 “10” 时，配置 `"labels":{"duration":{"10":"10 seconds"}}`。这些选择器须能读取实际选中值，而非弹出菜单的候选。

`results` 必须覆盖项目已加载的结果卡片，`resultIdAttribute` 必须是卡片稳定且唯一的 ID 属性；不支持只按列表序号识别或有虚拟滚动导致旧卡片突然出现的选择器。卡片内的 `receipt` 要能读取完整提示词，`done` 仅在此卡片可下载时匹配，`download` 是能实际触发浏览器 MP4 下载的动作。若站点必须通过多步菜单下载，当前绑定不支持。`pending` 是项目内正在生成的标识，`resultError` 是可见的生成错误。旧结果或其他提示词的新卡片不会被当成当前任务产物。

### 裁剪绑定

`openScene` 必须打开已有指定场景，不能新建场景或切换到其他项目；`scene` 应唯一限定到那个场景。`clips` 是场景的片段元素，`clipIdAttribute` 是**场景内片段 ID**，不一定等于生成结果的素材 ID。起止是相对于源片的秒数，不是时间线绝对秒数。

`start`、`end` 支持数字输入或能用方向键移动的秒数滑块；自定义 ARIA 滑块还要校准 `trimStep`、确认 `aria-valuenow/min/max` 用的是秒。只有拖动手柄、不能可靠读回或无法验证到指定秒数的页面不支持。不要为它猜坐标。`savedStart`、`savedEnd` 必须来自已保存状态，不能绑定到还没保存的输入框。如有 Save 用 `trimCommit: "draft"`；确认网页即时持久化才用 `"immediate"`，首次修改前会标记任务已提交。遇到中断时可能只保存一端，先核对再决定手工处理。

```json
{"request_id":"flow-trim-01","clip_id":"实际场景片段ID","start_seconds":1.5,"end_seconds":8.0}
```

这条工具只裁一段，不续写视频、不重排合成、不导出整条场景。没有可确认的时间线值就保持未启用。任务若为 `uncertain`，先查原任务及网页，不换 ID 自动重试。

## 回归

```sh
node --test test/flow-unit.test.mjs
# 安装仓库依赖且有 Chromium 时，加跑浏览器 fixture；它不会访问 Google
FLOW_BROWSER_TEST=1 node --test test/flow-browser.test.mjs
# 或 FLOW_TEST_CHROMIUM=/path/to/chromium node --test test/flow-browser.test.mjs
```

模拟页面验证不是实站验收。
