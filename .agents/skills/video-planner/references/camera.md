# 运镜与视频提示词规范

编写 AI 视频分镜与提示词时，先分流生成方式，再套“摄影头 + 秒级时间轴”骨架，生成前逐条过一遍 5 条避坑红线。

## 1. 生成方式分流

- **纯文生直出（T2V）**：大景别、空间运动、自然地貌、背影/主观/道具绑定类镜头（如穿门推镜、平行横移、大摇臂拉升、上帝视角、背后尾随、FPV 俯冲、速度斜坡、微距探针）。
- **挂参考图/首帧锁人锁景（I2V / Ref）**：涉及固定主角正脸与服装一致性、双人互动、大角度环绕（360°）、过肩半弧反打、焦点切换、希区柯克变焦的镜头，优先挂参考图或首帧，避免靠纯文生抽卡。

## 2. Prompt 骨架（两段式 + 秒级时间轴）

常规 5–6 秒单镜头按两段组织：

1. **全局摄影头**：`题材与画风 + 焦段镜头（如 16mm/24mm/28mm/35mm/50mm/85mm f/1.4）+ 光线氛围 + 负向防污染约束 + 速度基准（real-time 1x speed）+ 视角消歧（All left/right directions are from the viewer's perspective.）`。
2. **`[Shot 1] Camera timeline` 秒级时间轴**：
   - 开头一句话定性运镜类型与方向约束。
   - `At 0.0 s`：起幅景别、主体位置与初始状态。
   - `From X.X s to Y.Y s`：核心运动轨迹 + 每 1.5–2.0s 给一个明确状态、方位或前景视差锚点。
   - `By 5.6 s / 6.2 s`：落幅景别与定格状态。
   - 尾缀锁死 `Single continuous uncut take.`（锁人镜头补 `zero costume drift`，防跳切补 `zero abrupt jumps`）。

## 3. 五条防翻车红线（写词前必查）

1. **前景遮挡压在 1 秒内**：穿门、柱子擦镜、暗部入画、遮挡转场，起幅遮挡不超过 1/3 画面，明确写 `clears completely within 0.8 seconds, zero blackout`（擦镜换时空写 `strictly under 0.6 seconds`），避免黑屏过长像断片。
2. **城市/夜景/产品禁文字招牌**：不写具体招牌文字，改用无字灯管、玻璃反光与光斑，显式加 `zero text, no signboards, no lettering anywhere`（产品/微距加 `no numbers, no brand logos`）。
3. **大环绕优先单主体，多人必挂参考图**：纯文生双人 360° 易换装串色或来回摆转；单人写死 `strictly unidirectional clockwise 360-degree orbit without ever reversing direction`，并在时间轴标出四方位锚点（如 `1.4s 左侧 → 2.8s 背面 → 4.2s 右侧 → 5.6s 正面`）。
4. **甩镜限同一光区、单向只甩一次**：6 秒内跨两个光区或来回甩易走成硬切；改同一统一光区，写死 `one whip only, never whipping back` + `0.6s continuous motion blur smear`。
5. **侧面平行跟拍放宽街，锁死 90° 侧影**：窄巷易被模型吸成正后追拍；换宽阔街面、公路或柱廊，写死 `strict 90-degree side profile parallel tracking`，并写前景立柱/护栏反向高速掠过制造 `multi-layered parallax`。

## 4. 关键写词技巧

- **视角消歧**：涉及左右方向、进出画、视线移动时，固定声明 `All left/right directions are from the viewer's perspective.`。
- **静止蓄力 + 触发事件**：急推、甩镜、变焦不要 0 秒起动；先 `0.0s–1.6s` 稳住画面，再给画内/画外诱因（声响、落物、转头），随后爆发运动并急刹定格。
- **写物理机制代替抽象术语**：
  - 希区柯克变焦写清 `simultaneous physical dolly-back and optical telephoto zoom-in` + `head and shoulders remain locked at the exact same scale`。
  - 胸挂（SnorriCam）/兵器机位写 `rigidly bolted directly onto...`；顶拍写 `locked 90 degrees straight down`。
- **显式锁定流速**：常速必写 `real-time 1x speed` 防莫名慢放；速度斜坡写明倍率曲线（如 `fast 1.5x -> ultra-slow 0.15x -> fast 1.5x`）与毫秒级触发点。

## 5. 按分镜用途速查

| 用途 | 推荐运镜 | 建议方式 |
|---|---|---|
| 前 3 秒抓眼球开场 | FPV 贴崖俯冲、上帝视角垂直拉升、穿门推镜、第一人称推门 POV、微距探针穿梭 | 纯文生可用 |
| 情绪推进 / 剧情反转 | 慢推（Slow Dolly In）、急推（Crash Dolly In）、希区柯克变焦、前景移后景变焦 | 建议挂参考图 |
| 窒息/压迫感主观 | 胸挂绑定机位（SnorriCam） | 纯文生可用 |
| 省硬切丝滑转场 | 过肩半弧切换（OTS Arc Shift，挂参考图）、单向高速纵甩（Whip Tilt）、<0.6s 擦镜换季/换时空 | 按项区分 |
| 动作高光 | 快慢快速度斜坡（Speed Ramp）、兵器绑定机位、90° 侧面高速平行跟拍、背后紧跟尾随 | 纯文生可用 |
| 史诗/世界观收尾 | 大摇臂升起拉远（Crane Up & Pull Out） | 纯文生可用 |

## 6. 核片与回修判据

写分镜失败判据与核片时重点查四项：**角度是否被吸偏（如侧拍变追拍、环绕弧度不足或回摆）、遮挡黑屏是否超 1 秒、是否出现换脸/串色/乱码文字、单镜是否被模型误切为硬切**。偏离时先按第 3 节红线收紧约束或改挂参考图，再决定拆镜或降级为替代拍法。

## 7. 完整 100 招按需检索库

全部 100 招完整英文参考词与 12 条偏离原因/修正改法归档在 [camera-catalog.md](camera-catalog.md)（共 10 小类：`#01–#100`）。**仅在需要特定运镜完整参考词或对照偏离案例时按 `#编号` 或关键词局部检索，不要整份通读**。
