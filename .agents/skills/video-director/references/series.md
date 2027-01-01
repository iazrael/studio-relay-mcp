# 系列制作规范

## 定稿和声音

先读当期策划。已指定系列的续作查阅同系列上期 `制作/制作记录.md`、`复盘分析.md` 和对应的角色说明。需要固定角色时使用已批准的参考或先定角色卡。写清受众、平台和时长。涉及事实或估算时注明来源和条件。口播先试读，目标时长默认允许偏差 5%，超出时先调整文案或确认新时长。项目目录一律采用两位补零 `$ws/第NN期-标题`（标题不含前导空格），目录结构与约束遵循工作区 `AGENTS.md` 引用的项目目录与工程规范，并在 `$ws/README.md` 索引登记。期目录内禁止放置可执行脚本（`.mjs`/`.js`/`.py`/`.sh`）与临时 `plan-*.json`。

正式配音前读取音色实际选项。按当期要求或系列已确认的音色选用，记录本次选择。试听开头、中段、结尾，核对数字、专名、断句和音色，记录生成号和文件 SHA-256。无法试听标未验，向操作者说明。定稿后用实测时长对齐，换配音须重对齐并复核全部镜头。工程显式写入 target_lufs 和 peak_db，系列起点为 -14 LUFS、-1 dBTP，按平台和用户要求调整。

## 角色和镜头

有固定角色时，以批准的角色卡为准，明确外貌、服装、材质和允许变化的范围。新角色卡记录版本、路径、正侧背视图、表情、服装及允许变化；缺视图时明确哪些角度还未确认。

无固定角色时直接核对场景、主体和画面风格。有固定角色时，当期角色卡对照系列卡通过后，先试一个主角近景。按同会话逐镜接力，逐张核对脸、衣服、道具与构图，再拼联系表审核。会话丢失或漂移时先核对原任务，再用系列卡和当期合格卡重建上下文，先试一镜。不得沿用漂移图。首帧全部验收后再分批生成视频。

每镜写明编号、起止秒、旁白、叙事目的、角色卡（如有）、场景光色、景别、主动作、运镜、前后视线与运动方向、生图提示、视频提示、后期叠字、音效和通过标准。视频以首帧锁定身份和材质，避免中途变脸、增肢或凭空增减道具。提示只描述视觉动作，数字、单位、中文、图标与图表在本地叠加。逐条检查画幅冲突、模板变量和错误文字。

首尾帧全部入库、提交 Flow 前，运行 `python3 -B packages/workbench/tools/release.py frames "$ep/制作/production.json"` 生成原图与首尾帧并排联系表 `keyframes.jpg`，以图像方式核对道具几何朝向、界面图形可读性、顶部跳字区净空与首尾帧空间落点，并运行 `python3 -B packages/workbench/tools/release.py preflight "$ep/制作/project.json"`。发布工具额外依赖 Pillow。检查失败先处理提示，已提交的参数保持原样。每镜复核首中尾帧，转身、快速动作和遮挡处加抽帧，发现问题只返工相关镜头。

## 制作清单

在 `$ep/制作/` 目录创建 `production.json`。`episode` 必须与期目录两位编号对齐。新项目用 `<workspaceId>_epNN`（如 `science_ep04`；重做可追加 `rK`，总长不超 28）。已有项目沿用已落盘的清单与原回执，不重编历史任务号。先只写配音，实测时长在目标 ±5% 内且试听通过后，对齐字幕再补齐其余步骤。下例展示定镜后的结构。每个 shot 在同类工具内唯一，用字母、数字或下划线，最长 28 字符。配音必填 target_seconds。配乐使用 lyria 和 args.prompt。

```json
{
  "episode": "science_ep04",
  "steps": [
    {"tool":"tts","shot":"voice","target_seconds":60,"args":{"text":"替换为定稿口播"}},
    {"tool":"draw","shot":"cast","role":"card","args":{"prompt":"主持人角色卡"}},
    {"tool":"draw","shot":"s01","role":"character","card":"cast","args":{"prompt":"主持人近景"}},
    {"tool":"draw","shot":"s02","role":"scene","refs":["s01"],"args":{"prompt":"同机位改态尾帧"}}
  ],
  "videos": [
    {"shot":"S01","start_frame":"s01","end_frame":"s02","attempt":1}
  ]
}
```

- 生图步骤支持可选 `refs` 数组（最多 4 个前置 `draw` 的 `shot` 名），自动解析为最新 `reference_jobs`；`--continuous` 会对任何被后续 `card` 或 `refs` 依赖的步骤自动停审。
- 存在首尾帧双锁、跨镜共享过渡帧（如 `I02` 兼作上镜 `end_frame` 与下镜 `start_frame`）或静帧锚定动镜首帧（如 `I06` 兼作静帧与下镜 `start_frame`）时，在顶层添加 `videos` 显式映射每条动态镜头的 `shot`、`start_frame`、可选 `end_frame` 和 `attempt`，驱动自动逐镜校验首尾帧指纹并支持补拍 `sync`。

从仓库根目录运行。驱动连接已启动的独立 MCP HTTP 服务，同一 STUDIO_HOME 只允许一个生成服务。审核间隔内需保留临时会话时使用外接常驻 Chrome，角色卡和人物图在 args 中写相同的具名 session。托管浏览器随 MCP 服务停止而关闭，制作 CLI 退出不关闭服务。省略 session 时驱动用每步的请求号作独立会话名，也可显式指定各不相同的会话。跨会话人物镜头自动附上角色卡 reference_jobs。比较两种方式时用同一张卡、相同提示词，记录脸、服装、道具一致性、耗时和重做次数，另行核对试验额度。

```sh
node packages/workbench/tools/production.mjs status "$ep/制作/production.json"
node packages/workbench/tools/production.mjs run "$ep/制作/production.json"
node packages/workbench/tools/production.mjs resume "$ep/制作/production.json" --continuous
node packages/workbench/tools/production.mjs video "$ep/制作/production.json"
node packages/workbench/tools/production.mjs ledger "$ep/制作/production.json" > "$ep/制作/任务台账.md"
```

- status 查询已登记的原号并核对文件，显示 video_id 和本地视频台账校验结果。未登记的步骤不会提交。台账在 jobs/studio/。
- run 按序执行，任一未完成或待审核即停，退出码 3。角色卡和每种新拍法的第一张照此先审；其余互相独立的步骤加 `--continuous` 连续提交，它只在未审核步骤被后续镜头依赖（角色卡或 `refs`）时停下；若某步骤未完成（如上传阻断、未确认或暂停），`--continuous` 自动跳过同一会话（及遇平台限流/条款阻断时的同平台）后续步骤且不写入未尝试 intent，同时允许真正独立的会话继续推进。批次结束后统一核对 MCP 已确认并下载至工程 assets/<request_id>.<ext> 的产物内容，把通过步骤的文件 sha256 写到各自的 approved_sha256。不得在生成核验前预填或自动批准。配音超时长时调整口播或确认新目标，单独检查可用 `python3 -B packages/workbench/tools/videokit.py probe 音频文件 --target-seconds 60`。
- resume 先核实原参数，仅按暂停指令同号恢复一次，或补取已确认的产物。驱动超时保留最后一次任务状态。操作结果未知时核实原号。在已获授权的预算/补拍预留内重做时递增该步骤 attempt 并清除审核值，角色卡换版需同步递增已执行的依赖镜头 attempt 并重审。
- video 在本期预算内执行。将已审核首帧（及尾帧）原文件复制到 `$ep/制作/assets/`，在 `$ep/制作/project.json` 中配置镜头 `id`、`flow.start_frame`（以及可选 `flow.end_frame`）、`flow.request_id` 与 `source`（`assets/视频编号.mp4`）。未使用顶层 `videos` 时，视频编号由对应生图步骤的 `video_attempt` 控制；使用顶层 `videos` 时，由 `videos[].attempt` 控制并允许同一张已审图片跨镜复用为首帧/尾帧。补拍只递增对应 `attempt` / `video_attempt`，原任务确认 complete 或 blocked 后运行 `node packages/workbench/tools/production.mjs sync "$ep/制作/production.json"`，检查列出的编号变更。video 可追加 `--batch-size 1` 先验一种新拍法，退出码 3 表示已分批暂停，复核后原命令续跑；`--cooldown-ms`（非负整数毫秒）控制相邻两次新提交的等待，默认不等待，因为串行生成本身相隔几十秒，驱动另有同平台 20 秒下限，被平台提示异常活动时再传 20000。驱动核对全部首尾帧指纹，按 24、30、60fps 预检后调用 flow-batch，续跑仍用 video。成片渲染统一输出到 `$ep/制作/renders/<preview|final>-N/`。
- ledger 只读驱动台账，输出本期全部原号的状态、创建时间、生成耗时、阶段总耗时（含阻断与未确认前耗时）和按工具的对账表；人工排障与后期耗时未入库，仍须在 `制作/制作记录.md` 单列。驱动运行中也能用，不会改动任务状态。
