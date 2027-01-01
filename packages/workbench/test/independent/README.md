# 工作区 V1：从真实旧版迁移的独立验收

在当前 checkout 和另一份基准 `2e21c4c` checkout 各执行 `npm ci -w @studio-relay/workbench --include-workspace-root=false`。需要 Node 24、可用的 Playwright Chromium、Python 3 和带 libass 的 FFmpeg/ffprobe。可另设 `TEST_CHROMIUM` 为 Chrome 可执行文件、`PYTHON` 和 `FFMPEG` 为对应程序。

从当前仓库根目录运行：

```sh
node packages/workbench/test/independent/workspaces-v1.mjs /path/to/baseline-checkout
```

脚本只向临时目录创建模拟科普及旅行项目，MCP 是离线测试替身，不登录 Google，也不读取个人工程。它用旧版 HTTP 入口真实提交/收录**模拟产物**并导出；在新版登记、搬家，比较旧文件哈希及解码帧；随后检查双区的同名项目、任务、素材、默认值、离线编辑、正式导出、水印和浏览器交互。桌面/移动 Chrome 截图与 `report.json` 留在打印的临时目录。393×852 触屏仿真不是真机 Safari。运行结束可删除本次打印目录的上级临时工作区。
