---
name: video-publisher
description: 把已验收成片发布到多平台（小红书、B站、视频号、抖音等，经 social-auto-upload 的 sau CLI）。覆盖发布必保项——无水印母版确认、平台水印生成与目检、封面图检查、标题字数、原创声明、话题标签——以及发布执行、日志核验和发布过程记录。用户要求发布/上传/多渠道分发视频，或问水印、封面、原创声明怎么处理时触发。制作、剪辑、审片不触发（用 video-director）。
---

# 多平台视频发布

只做"验收通过 → 平台上线"这一段。目录布局遵循[项目目录与工程规范](../../../projects/工程规范.md)。**本技能只读写 `$ep/发布/`，绝不进入 `$ep/制作/`。** 输入是 `$ep/发布/` 中的已验收交付包（`母版/`、`平台版/`、`封面*.jpg`、`发布文案.md`、`验收/交付清单.json`），输出是各平台已发布内容 + `$ep/发布/发布记录.md`。制作和验收不在本技能范围内，缺验收产物时先停下发回制作流程。

## 环境

发布工具是姊妹仓库，不在本项目代码里：

- 工具根目录 `/Users/azrael/workspaces/social-auto-upload`，CLI 用 `.venv/bin/sau`（Python 3.12 venv，已装 patchright Chromium）。
- 账号会话文件在工具根目录 `cookies/`，本地别名映射：小红书 `guantouyu` = 罐头鱼（小红书号 95086413442）。B站、视频号、抖音等尚未登录，首次使用先 `login`。
- 发布属对外不可逆操作：首次发布或用户未明确授权该期发布时，先列发布内容（平台、标题、封面、声明方式）等确认。用户当次明确授权后按本技能执行。

## 发布前必保项

每期每平台逐项过，任何一项没过不得执行发布命令。示例变量 `$ep` 为期目录的绝对路径（在仓库根目录执行 `ep="$(realpath projects/第01期-示例标题)"`），避免切换工作目录后相对路径失效。

### 1. 交付清单与母版确认

先运行体检并核对 `$ep/发布/验收/交付清单.json`，确认无水印母版 `$ep/发布/母版/film.mp4` 存在且指纹与清单一致（若属历史未出清单的期目，须明确向用户说明并核实母版身份）。抽帧目检确认无水印、字幕正常：

```sh
python3 -B packages/workbench/tools/release.py doctor "$ep" --stage ready
ffmpeg -y -v error -ss 10 -i "$ep/发布/母版/film.mp4" -frames:v 1 /tmp/master-check.png
```

### 2. 平台水印（有水印需求时必须生成，不得直接发母版）

配置在 `projects/watermarks.json`（不入 Git，示例见 [projects/watermarks.example.json](../../../projects/watermarks.example.json)），平台键需 ASCII 小写。

- **已有验收平台版**：优先直接使用 `$ep/发布/验收/交付清单.json` 中 `watermarks.platforms.<platform>` 指向的 `$ep/发布/平台版/videos/<file>.mp4`，并核对其 SHA-256 与清单一致。
- **后续新增平台补导**：当 `projects/watermarks.json` 新增了验收时未包含的平台（如后补 `xiaohongshu`、`douyin`），基于同一份已锁定的 `$ep/发布/母版/film.mp4`（同级自带 `film.ass` 自动避让字幕）使用 `--merge` 增量补导到 `$ep/发布/平台版/`，**严禁在期根另建 `小红书-1/`、`双平台-1/` 等散装目录**：

```sh
# 已有发布/平台版/ 时用 --merge 增量补导（若尚无任何平台版则去掉 --merge 并用 --seed "$(cat .../seed.txt)"）
python3 -B packages/workbench/tools/videokit.py watermark "$ep/发布/母版/film.mp4" "$ep/发布/平台版/preview" --platform xiaohongshu --preview --merge
# 目视核对预览拼图：logo 固定层清晰、移动 ID 半透明且逐帧换位、不遮字幕和主体
python3 -B packages/workbench/tools/videokit.py watermark "$ep/发布/母版/film.mp4" "$ep/发布/平台版/videos" --platform xiaohongshu --seed "$(cat "$ep/发布/平台版/preview/seed-xiaohongshu.txt")" --merge
```

正式版复核：ffprobe 规格（分辨率/帧率/时长）与母版一致，抽帧确认水印在。移动层 ID 按平台账号名填（如小红书 `@罐头鱼`），不是沿用其他平台的 ID。

### 3. 封面

竖屏平台（小红书/抖音/快手）用 `$ep/发布/封面.jpg`；B站、公众号视频等横屏封面平台用 `$ep/发布/封面-横屏.jpg`（16:9 底图、4:3 安全区，详见 video-director 技能的 `release.md`）。`--thumbnail` 传图。注意：小红书上传器设置封面可能超时失败并**静默回退视频首帧**——发布日志出现 `封面设置失败` 的 WARNING 时必须告知用户，封面不可接受的平台删帖修复后重发。

### 4. 文案（从 `$ep/发布/发布文案.md` 转换）

- 标题：按平台字数上限改写，**不得依赖工具截断**（小红书上限 20 字，上传器 `title[:20]` 静默截断，超长会变成病句）。
- 正文：平台是纯文本，去掉 Markdown 加粗等符号；换行保留。
- 话题：`--tags` 传，逗号分隔、不带 `#`，小红书最多 10 个；按对应系列规范补齐常驻标签（如 `projects/反常识科普.md` 规定必带 `一分钟学知识,反常识科普`）。
- 置顶评论工具发不了，列入发布后人工项。

### 5. 原创声明

自研内容一律加 `--original`（声明原创）。不加则按上传器默认走「来源转载」声明（来源为空）——这是默认行为，别漏加。首次用 `--original` 时看发布日志：出现 `原创内容已声明` 为成功；出现 `设置内容类型声明失败` 说明平台选项文案变了（当前按 `声明原创/原创内容/原创声明/原创` 容错匹配，未实测），跳过声明继续发布，需人工在 App 补声明或修正匹配文案。

## 发布执行

登录与会话先行检查，失效先 `login`（`--headed` 弹浏览器扫码，二维码约 5 分钟有效，超时重跑）：

```sh
cd /Users/azrael/workspaces/social-auto-upload
.venv/bin/sau xiaohongshu check --account guantouyu
.venv/bin/sau xiaohongshu login --account guantouyu --headed
```

发布命令模板（确保 `$ep` 为绝对路径；放后台跑，上传 60MB 约 1–2 分钟）：

```sh
ep="$(realpath projects/第01期-示例标题)"
(cd /Users/azrael/workspaces/social-auto-upload && \
  .venv/bin/sau xiaohongshu upload-video --account guantouyu \
    --file "$ep/发布/平台版/videos/xiaohongshu.mp4" \
    --title "≤20字标题" --desc "正文" \
    --tags "标签1,标签2" \
    --thumbnail "$ep/发布/封面.jpg" \
    --original)
```

核验发布日志四件事：`上传前检查通过`、无 `封面设置失败`、`原创内容已声明`（或确认声明方式）、`视频发布成功`。平台侧最终可见性由用户在 App 确认。定时发布用 `--schedule`（支持平台：抖音、B站、小红书、快手、视频号、大鱼号、知乎、Facebook Page）。

## 发布过程记录

每期在 `$ep/发布/发布记录.md` 维护过程日志（与 `$ep/制作/制作记录.md` 分别归属发布/制作根目录，用于回归优化流程、技能与工具）。发布前写计划行，发布后当场补结果行，成片列写**相对期目录的相对路径**，格式：

```markdown
# 发布记录

| 时间 | 平台 | 账号 | 成片 | 指纹前8位 | 标题 | 声明 | 封面 | 结果 | 遗留人工项 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-13 12:42 | xiaohongshu | guantouyu | 发布/平台版/videos/xiaohongshu.mp4 | d4635ada | 本期标题 | 原创 | 发布/封面.jpg | 成功 | 置顶评论 |
```

成片指纹用 `shasum -a 256 "$file"` 前 8 位，保证记录能对上具体文件。失败也记：错误原文、日志位置、已核实原因。排障细节按 video-director 制作记录的排障惯例写。

## 已知坑

- cookie 过期：`check` 返回 invalid 就重新 `login`，别反复试上传。
- 上传中别关浏览器窗口（headless 除外）。
- 各平台登录方式不同：小红书/抖音/快手/视频号浏览器扫码；B站建议用户在真实终端跑 login 扫二维码（终端显示不全时打开工具目录下 `qrcode.png`）。
- 新增平台前查 `projects/watermarks.json` 是否已有该平台键，没有先加配置再做 `--merge` 预览与导出。
