# 制作工作台与 MCP 独立服务

基线：main 0c5f521；初版分包 ba72a10。最终目标是两个可独立启动、停止和测试的服务，不保留旧组合入口、跨包源码导入和共享数据库读写。原工程素材、草稿、生成编号、台账与 Chrome 会话保留。

| 服务 | 职责与持久化 |
|---|---|
| MCP | 使用标准 MCP 协议；单一常驻执行队列、校准、Chrome/Flow、唯一 .studio SQLite 所有者、输入暂存与下载产物。 |
| 工作台 | HTTP 前后端、项目/素材、分镜、审批、收录、时间轴与本地媒体编辑/发布；通过 SDK 客户端调用 MCP。 |
| 仓库根 | npm workspace 与 PM2、测试调度，禁止业务实现及兼容入口。 |

## 启动与安全

MCP 默认仅监听 `http://127.0.0.1:6889/mcp`，环境变量 STUDIO_MCP_PORT 控制端口。使用 SDK 2.5 原生 `createMcpHandler`，仅接受 2026-07-28 现代协议。另一个独立工作台 HTTP 服务仍监听原来的 6888（按原工作台配置）。工作台后端用官方 `StreamableHTTPClientTransport` 访问 STUDIO_MCP_URL，默认上述本机地址。前端不接触 MCP token。

本机凭据来自 STUDIO_MCP_TOKEN（32–256 个 ASCII 字母数字、下划线或连字符），或 MCP 首次启动以 0600 创建的 ~/.config/studio-relay/mcp.token；工作台仅读取，不创建。本机请求要求准确 Host、Bearer token、无浏览器 Origin；不允许跨域、代理到公网或另起队列。文件和请求严格限额。已有生成工具仍按原号、原参数校验；发现、计划预览与状态查询不启动 Chrome 或恢复旧任务。独立进程启动时仅恢复旧库状态，把待提交/待补下载任务挂起。原有锁仍由 MCP 独占，客户端断开不终止正在运行的服务；SIGTERM 关闭 HTTP 再释放本地队列。

## 跨服务协议

原 MCP 工具不改变语义。新增最小领域工具（非 SQLite、任意文件访问或业务源码导入）：

- `job_list({state?,class?,q?,limit?,offset?})`：任务过滤分页、分类计数，meta.source 为 MCP。
- `job_detail({request_id})`：原号未登记 → job:null；服务不可用/协议失败 → 错误，绝不能视为未登记。提供规范化原 args、原 plan、状态、恢复指引、可执行 action、槽位、完成产物摘要（filename，不暴露真实绝对路径，浏览器凭证只保留已确认产物指纹）及 timings_ms。工作台项目台账仍保存原 input/plan，包括既有指纹。
- `job_revision({})`：实例与只读数据版本、可用状态、暂停平台，工作台 SSE 根据此读模型刷新。
- `generation_prepare({tool,args})`：服务器用原工具输入 schema 解析、规范化并进行校准参数核对，返回 plan/plan_sha256、规范化 args 与 model；不写任务、不生成。确认后 `generation_submit({tool,args,plan_sha256})` 同步核对计划哈希后调用原队列。request_id 不影响执行计划；旧计划改动不自动提交。
- `job_action({request_id,action,fingerprint?})`：原号、恢复类型与实时状态的校验，支持原核对和补下载，不重复生成；二次核对失败保留 RECONCILE_CHANGED。
- `browser_tabs` 继续提供 MCP 的槽位和旧任务核对信息。
- `artifact_stage({sha256,format,total_bytes,offset,data,name?})`：仅 png/jpg/webp 参考图；单块≤1 MiB，单文件≤20 MiB。默认 sha256+扩展名；CLI 可提供与原任务一致的可信 basename，禁止覆盖名称已存在但内容不同的文件。顺序写入私有临时文件，相同块重放须一致；完整长度及 SHA-256 核验后原子发布。未完成文件不成为生成可用输入，上次有效块后闲置15分钟即过期；过期需从0重新上传（未过期可从原块继续），下次上传检查回收容量。停止/再次持锁启动清理临时上传，不动已确认文件。
- `job_artifact_read({request_id,sha256,offset})`：仅已完成任务所确认的本地产物，完整哈希匹配才可分块读取；单块≤1 MiB、总量≤80 MiB。回传 filename、format、bytes、sha256、offset、base64 data、eof。不得传文件路径。新生图/音频均保存真实下载SHA；历史无下载SHA的音频仅以原长度和格式校验、现算指纹并显式标注 legacy_fingerprint（不代表旧原始下载证明）。确认产物缺失且原保存SHA吻合时返回 ARTIFACT_MISSING，允许显式按原号补下载；其他错误不作为补下载依据。工作台逐块验证、整体指纹并本地完整解码后写入工程。
- `job_media({request_id?,sizes})`：返回任务输入/确认产物的角色、bytes、sha256，工作台按自身工程文件指纹建立关联，不读取 MCP 的输入/输出目录。
- 所有工具错误为 isError + structuredContent.error；关键核对错误携带 code。MCP 原任务未登记与通信不明严格区分。

生成阶段始终先保存项目 intent，然后通过原编号提交。断线可能发生在服务接受请求后：不自动新建编号、不自动重发、不把断线视为可作废；重新连通后查原号并核对参数、原计划、产物。恢复语义、指纹与生成确认边界不变。

## 测试及维护

两包各自拥有生产依赖及测试；工作台使用自己控制的 MCP 测试端作为替身，不借助真实服务源码/SQLite。MCP 使用自身 mock browser 测试校准、提交、页面、恢复、下载和安全传输。两进程黑盒测试通过 SDK 与 HTTP 证明真实边界、唯一 owner、断线/重启、素材指纹和导出。全量测试入口保留；纯 UI 变更不要求运行 Flow 浏览器。协议与共享工具变更均需跨服务验收。无真实 Google 生成，不自动重启生产服务。
