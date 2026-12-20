# 网页选项

`discuss`、`draw`、`tts`、`lyria` 都接受可选的 `options` 对象。参数名来自本机 `studio.json` 的已校准控件；不是 Gemini API 参数，也不能由客户端传入 CSS、执行 JavaScript 或指定点击步骤。

## 调用

先调用 `list_options`，例如 `{"tool":"tts"}`。它列出当前模型在配置里声明的键、值类型和默认值，不启动 Chrome，也不声称知道登录账号可见的选项。为空表示还没有为该页面配置可选控件。

匹配你实际绑定的键后再传参：

| 工具 | 调用示例 |
| --- | --- |
| `tts` | `{"request_id":"speech-02","text":"烟雨落在青石板上。","options":{"voice":"Lumi"}}` |
| `draw` | `{"request_id":"sprite-02","prompt":"一枚独立的铜制图标","options":{"aspect_ratio":"1:1","resolution":"2K","background":"Transparent","output_format":"PNG"}}` |
| `discuss` | `{"request_id":"chat-02","session":"new-plan","prompt":"提出两个备选方案","options":{"system_instructions":"只写结论和理由","google_search":false}}` |

音色库的 `Language`、`Gender`、`Pitch` 和 `Use case` 可能只是找音色的筛选器，并不等于生成参数。当前优先支持选中音色并读回名称；只有网页明确存在对应的生成控件，才把该值作为生成设置绑定。

## 一次校准

下面是布局示例，不保证每个账号的 AI Studio 都使用这些可访问名称。用实际页面和 Playwright Inspector 确定控件；不要把示例定位当作已验收的真实网页配置。

在 `studio.json` 对应工具下加 `options`：

```json
{
  "options": {
    "aspect_ratio": {
      "type": "select",
      "control": "role=combobox[name=\"Aspect ratio\"]",
      "default": "Auto"
    },
    "background": {
      "type": "select",
      "control": "role=combobox[name=\"Background\"]",
      "default": "Auto"
    }
  }
}
```

- `select`：原生下拉按显示名称选择；自定义下拉按可见名称精确匹配 `option`。若页面未用该角色，可设置 `choice` 指向**选项名称节点**。使用 `menu` 可以把搜索范围限制在目标菜单。
- `picker`：多一步打开选择面板，必须提供 `read` 读取当前值。可配 `search` 填音色名、`menu` 限定弹层、`choice` 定位每个音色的名称节点。重名时不代选，也不会点试听或新建音色。
- `toggle`：读真实复选状态或 `aria-checked` / `aria-pressed`，再决定是否点击；只接受布尔值。
- `text` / `number`：填写可编辑控件。若需打开编辑面板，可配 `open`、保存 `commit`（或按键 `commitKey`，支持 `Enter`/`Escape`/`Tab`）、安全退出 `dismiss`（或按键 `dismissKey`）。外层有显示当前值时配置 `read`；没有常驻读回时，`dismiss` / `dismissKey` 用于读回后关面板。也可用已知属性（如 `title`、`data-value`）配置 `readAttribute`。
- `models` 限制该绑定适用的模型 ID；`default` 会每任务显式设回，适合那些网页自己记住上次值的控件。**没传且没配默认值的设置不修改**，仍以该网页当前状态为准。对联网搜索等状态，建议明确设置 `false` 默认值。固定默认值也会在任务入队时记录。
- 改了配置后重启 MCP；`list_options` 确认映射已加载。用一条不含隐私的简单请求做首次验收。没有校准、选项不存在或有歧义、读回不匹配时，任务不会点击生成。

## 透明背景的特殊验收

`draw` 的 `background: "Transparent"` 是网页原生设置，不会偷换成提示词或生成后抠图。当前要求产物是 **PNG**，并检查解码后同时有透明区域和非透明内容。建议同时选择网页的 PNG 输出；如果网页忽略透明设置或交付不透明文件，任务不会返回成功产物。这个检查不替代人工检查透明区域是否正好是你要的背景。
