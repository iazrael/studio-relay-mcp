# 100 个 AI 运镜提示词检索库（实测全集）

> 来源：`@servasyy_ai` 飞书公开文档《100 个 AI 运镜提示词完整版（H3 实测）》（`https://wcn8cliso7ii.feishu.cn/wiki/BL57waNEFibw5HkmlAacfwH2n6g`）。
> 用法：本文件为按编号局部检索的字典，日常策划先看 [camera.md](camera.md)，仅在需要特定运镜完整英文参考词或 12 条偏离修正案例时按 `#编号` 检索，不要整份通读。

全部 100 条提示词均来自本地开源视频模型实际跑完的原始提示词，没有一条凭空编造。 实测结果：88 / 100 完全通过，12 / 100 如实标注「部分偏离」并逐条附修正改法。按文末 5 条避坑规矩调整后，后 90 招通过率从初版 50% 提升到 92.2%。

## 使用说明

1. ✍️ 纯文生视频可用（81 招）：保留了实际跑通的完整英文主体、场景与运镜原文，复制后就能出同款运镜；想拍自己的题材，只改「主体与场景」两行即可，下面的运镜时间线原文不要删。

2. 📷 建议挂参考图（19 招）：依赖角色或固定场景参考图锁外观（18 招原片挂参考图测试 + #24 战斗环绕）。已把专用角色定义和参考图标记替换成 [你的主角]、[你的角色B]、[你的场景] 通用占位，使用时上传你的主角/场景参考图并替换占位即可。

3. ⚠️ 部分偏离（12 招）：不藏拙、不删改，保留实际跑过的提示词原文，并在每条下方附上「偏离原因 + 修正改法」。

## 速查目录（三大类 · 10 小类）

- 第一大类：基础运镜（40 招｜35/40 通过）：推拉 #01–#10（10/10）｜摇移 #11–#20（8/10）｜环绕 #21–#30（8/10）｜升降 #31–#40（9/10）
- 第二大类：动感实战（30 招｜26/30 通过）：跟拍 #41–#50（8/10）｜甩镜/转场 #51–#60（8/10）｜光学变焦 #61–#70（10/10）
- 第三大类：高概念炫技（30 招｜27/30 通过）：主观视角 #71–#80（10/10）｜无人机航拍 #81–#90（9/10）｜特种/特效 #91–#100（8/10）
- 文末附录：5 条避坑规矩（通过率 50% → 92.2% 的核心改法）
---

## 第一大类：基础运镜（40 招｜实测 35/40 通过）

电影感的基本功底盘：推拉、摇移、环绕、升降四大类，覆盖 80% 日常剧情、人物出场、空间交代和情绪起落。

### 1. 推拉（#01–#10）（实测 10/10 通过）

#### #01 慢推（Slow Dolly In）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：全景平滑缓推至主角中近景，场景与角色零漂移

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A steady, uninterrupted slow dolly-in shot gliding smoothly forward toward [你的主角] standing motionless in [你的场景] to heighten quiet emotional tension.

Live-action dramatic cinema photography, 50mm cinema lens, natural film grain, warm late-afternoon slant sunlight, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: smooth continuous slow dolly-in straight toward [你的主角]. At 0.0 s, [你的主角] stands centered in a medium full shot in [你的场景], hands folded serenely at her waist. From 0.3 s to 5.5 s, the camera glides steadily and smoothly forward along a straight dolly track at uniform unhurried pace, gradually tightening from medium full shot through medium shot (2.5 s) into an intimate chest-up close-up (5.5 s). Her gaze stays calm and unwavering, eyes subtly narrowing in quiet realization at 4.0 s while sunlit wall shadows soften behind her. Single continuous uncut take, zero abrupt jumps.
```

#### #02 急推（Crash Dolly In）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：前2秒稳住全景随后爆发式急推至主角眼部惊愕特写，节奏到位

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A sudden explosive crash dolly-in shot rushing rapidly from a wide establishing framing straight into a dramatic tight close-up of [你的主角]'s startled eyes.

Dramatic cinema thriller photography, crisp 35mm film grain, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: brief calm hold then rapid high-speed crash dolly-in. From 0.0 s to 1.6 s, the camera holds a wide medium shot of [你的主角] standing alone in the center of [你的场景] looking slightly downward in thought. At 1.7 s, a sudden off-screen wooden crack snaps his head up in shock; from 1.8 s to 3.2 s, the camera rockets straight forward at high speed along a linear track straight toward his face with brisk peripheral motion parallax, braking sharply at 3.3 s into a razor-sharp tight close-up on his widened eyes and tense jaw. From 3.3 s to 5.6 s, the camera holds tight with subtle handheld urgency as his eyes dart slightly left. Single continuous uncut take.
```

#### #03 缓拉（Slow Dolly Out）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：沿雨后木栈道平稳缓拉，人物逐渐缩小融入暮色雾湖

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary traveler in a dark charcoal wool coat standing motionless on an empty rain-wet wooden pier facing away toward misty dark mountains.
<Subject 2> is a tranquil misty mountain lake at twilight with smooth dark water, wooden pier planks, and pale blue mist rolling across distant hills.

【运镜与画面提示词（实测原文）】
A serene, uninterrupted slow dolly-out shot steadily retreating backward along the wooden pier away from <Subject 1> to evoke quiet solitude across <Subject 2>.

Contemplative cinema photography, 35mm natural film grain, soft cool blue twilight, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous slow dolly-out shot. At 0.0 s, the camera begins at a medium close rear shot just behind <Subject 1>'s shoulders on the wet wooden pier of <Subject 2>. From 0.4 s to 6.2 s, the camera glides smoothly and steadily backward down the center of the wooden planks at an unhurried, melancholic pace. As the distance opens, the symmetrical weathered pier timbers extend forward in perspective while vast still water and low drifting twilight mist gradually swallow more of the frame, leaving <Subject 1> small and isolated at the far end of the pier by 6.2 s. Single continuous uncut take.
```

#### #04 揭示拉镜（Reveal Pull-Back）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：从主角A近景稳步拉出完整古院全景，亮出画右角色B，人物零漂移

```text
【通用替换说明】
- [你的主角A]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的角色B]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A continuous smooth reveal pull-back camera shot starting on a tight close-up of [你的主角A] and steadily pulling far backward to reveal the full wide space of [你的场景] and [你的角色B] standing across from him.

Live-action dramatic cinema photography, natural film grain, warm low-angle evening sunlight casting crisp diagonal shadows, real-time 1x natural speed. All left/right directions are from the viewer's perspective.
[Shot 1] The camera begins at 0.0 s on a tight chest-up medium close-up of [你的主角A] standing at screen left facing right, his expression solemn and still. From 0.5 s to 5.5 s, the camera executes a smooth, uninterrupted, long dolly pull-back straight away from [你的主角A] along a dolly track at steady speed. At 2.0 s, the widening frame reveals the wooden bench and sunlit plaster wall behind him. By 3.8 s, [你的角色B] enters from screen right, standing calmly beneath the shadowed corridor pillar facing [你的主角A]. By 5.5 s, the camera settles into a grand wide establishing shot showing the entire wide space of [你的场景], with both figures small in the wide open space. Single continuous uncut take, clean natural image with clean borders.
```

#### #05 穿门推镜（Pass-Through Push）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：顺滑穿过石拱月亮门进入竹林庭院，全程零黑屏遮挡

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a traditional Chinese circular stone moon-gate doorway opening into a lush sunlit bamboo garden.
<Subject 2> is a quiet stone tea pavilion surrounded by swaying emerald bamboo stalks and dappled golden morning sunlight.

【运镜与画面提示词（实测原文）】
A fluid continuous pass-through forward push shot gliding cleanly through the open circular moon-gate of <Subject 1> directly into the sunlit bamboo pavilion garden of <Subject 2>.

Smooth steadicam cinema photography, 28mm wide cinema lens, bright dappled golden morning light, zero text or signage anywhere, real-time 1x speed.
[Shot 1] Continuous forward pass-through push shot with zero prolonged dark occlusion. At 0.0 s, the camera starts on a sunlit stone corridor looking straight through the wide open circular archway of <Subject 1>, with the bright sunlit bamboo garden already clearly visible through the opening. From 0.3 s to 6.2 s, the camera glides steadily forward in a straight line; between 1.6 s and 2.3 s (under 0.7 seconds), the curved stone arch edges sweep cleanly past the extreme left and right borders of the lens without ever blocking the center frame dark. From 2.4 s to 6.2 s, the camera continues gliding smoothly down the stepping-stone path deep into <Subject 2>, revealing swaying emerald bamboo leaves, floating morning dust motes, and the tranquil tea pavilion ahead. Single continuous uncut take.
```

#### #06 滑轨微推（Slider Push）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：桌面微距滑轨掠过前景白瓷杯推向冒热气的手冲壶，视差细腻

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an artisanal matte black ceramic pour-over coffee kettle and ribbed glass carafe resting on a warm walnut wood table with rising delicate white steam.
<Subject 2> is a sunlit minimalist wooden studio table with a foreground porcelain cup and warm window blinds casting soft light stripes.

【运镜与画面提示词（实测原文）】
A silky short-travel motorized slider push shot gliding smoothly forward past a foreground ceramic cup toward the steaming pour-over carafe of <Subject 1> on <Subject 2>.

High-end commercial tabletop cinema photography, 85mm prime lens shallow depth of field, rich golden morning backlight, clean unbranded surfaces with zero text or logos anywhere, real-time 1x speed.
[Shot 1] Continuous short precision slider push-in. At 0.0 s, the camera sits at tabletop eye level with a softly blurred empty porcelain cup in the lower-left foreground edge and <Subject 1> crisp in mid-frame. From 0.2 s to 6.2 s, the camera slides steadily forward along a short horizontal-forward table slider, creating subtle creamy foreground parallax as the porcelain cup edge drifts gently outward to screen left while <Subject 1> grows smoothly larger and more tactile. Delicate backlit steam curls upward from the amber coffee carafe against warm blurred wood tones. Single continuous uncut take.
```

#### #07 贴地低推（Low-Angle Floor Push）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：贴地沿雨湿石阶仰推向武士压迫感强（微瑕：4.9s远景寺檐出现小红旗）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a towering lone samurai warrior in weathered dark iron armor standing rigidly atop wide rain-wet stone temple steps.
<Subject 2> is a monumental ancient wooden temple stairway with giant weathered red lacquer pillars and drifting mist under a stormy dusk sky.

【运镜与画面提示词（实测原文）】
An imposing ultra-low floor-skimming push shot gliding inches above the wet stone steps straight toward and tilted upward at <Subject 1> in <Subject 2>.

Epic widescreen cinema photography, 24mm wide-angle lens positioned 15 centimeters above wet stone floor pitched upward 20 degrees, moody blue-grey dusk with warm temple lanterns, clean architecture with no text or banners, real-time 1x speed.
[Shot 1] Continuous ultra-low floor push shot. From 0.0 s to 6.2 s, the camera skims inches above the wet glistening stone flagstones, gliding steadily forward toward the monumental staircase of <Subject 2> while looking sharply upward. The massive wooden columns and curving eaves loom larger and more imposing overhead as the camera closes steadily on <Subject 1> standing immobile at the top of the steps, his dark cloak stirring gently in the evening wind. Wet stone texture rushes smoothly past the bottom edge of frame while <Subject 1> grows heroic and dominant in center frame. Single continuous uncut take.
```

#### #08 呼吸微推（Subtle Breathing Push）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：对主角三分之四侧脸克制微推，眼神与情绪变化自然，零漂移

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
An intimate close-up portrait shot with an organic subtle handheld micro-push and gentle camera float on [你的主角] in [你的场景], eliminating static stiffness.

Intimate observational cinema portrait, 85mm shallow depth of field, natural documentary handheld operator poise, warm golden side light, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: very subtle organic handheld forward micro-push with natural micro-float. From 0.0 s to 5.6 s, the camera holds an intimate shoulder-up close-up of [你的主角] standing in [你的场景], angled three-quarters toward screen right. Throughout the shot, the handheld camera drifts imperceptibly forward by a few inches with gentle, natural human balance sway so the frame feels alive rather than frozen on a tripod. At 2.4 s, [你的主角] blinks slowly and lowers his chin slightly in quiet contemplation, his eyes catching warm late-afternoon light while the background glows softly out of focus. Single continuous uncut take.
```

#### #09 背影前推（Push Behind Subject）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：紧贴披风探险者背影穿过暗门拱洞，顺势掠过肩头揭示金色石柱大厅

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a hooded explorer in a weathered olive canvas coat walking steadily forward through tall dark ancient stone ruins.
<Subject 2> is a cavernous sunlit ancient stone sanctuary hall with towering moss-covered columns and dramatic golden sunbeams cutting through dust.

【运镜与画面提示词（实测原文）】
A steady immersive forward push shot moving close behind <Subject 1>'s shoulders as he walks forward into the vast sunlit stone hall of <Subject 2>.

Immersive adventure cinema photography, 32mm cinema lens, volumetric golden light shafts, crisp dust motes, clean ancient stone with zero text or inscriptions, real-time 1x speed.
[Shot 1] Continuous push-behind-subject shot. At 0.0 s, the camera sits tightly behind <Subject 1>'s head and shoulders as he steps through a sunlit archway into <Subject 2>. From 0.2 s to 6.2 s, the camera pushes steadily forward matching his calm stride just two feet behind his upper back, then gently eases slightly higher over his right shoulder from 3.5 s to 6.2 s so the immense cathedral-like interior, monumental ruined columns, and diagonal golden shafts of sunlight open dramatically ahead of him. Single continuous uncut take.
```

#### #10 双人收紧推镜（Two-Shot Tighten Push）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：双人对称站位直线缓推收紧至双人对视近景，零跳轴零换脸

```text
【通用替换说明】
- [你的主角A（画面左侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的角色B（画面右侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A steady two-shot tighten push-in gliding straight toward the center space between [你的主角A（画面左侧）] and [你的角色B（画面右侧）] standing face-to-face in [你的场景], compressing psychological tension while keeping both inside frame.

Classic dramatic two-shot cinema photography, 50mm lens, crisp late-afternoon diagonal shadows, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: smooth continuous straight dolly push-in keeping both figures framed in tense symmetry. At 0.0 s, a balanced wide-medium two-shot frames [你的主角A（画面左侧）] at screen left facing right and [你的角色B（画面右侧）] at screen right facing left across [你的场景]. From 0.3 s to 5.5 s, the camera glides steadily straight forward down the exact center line between them, gradually tightening into an intense tight chest-up two-shot by 5.5 s so their facing profiles fill the left and right edges of the frame. Both maintain steady silent eye contact without breaking axis or looking at the camera. Single continuous uncut take.
```

### 2. 摇移（#11–#20）（实测 8/10 通过）

#### #11 水平横摇（Horizontal Pan）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：三脚架定轴平稳右摇，由松林河谷自然过渡至草甸奔马与雪峰

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a vast golden autumn grassland valley with a winding silver river, grazing wild horses, and snow-capped distant mountains under warm late-afternoon sunlight.

【运镜与画面提示词（实测原文）】
A smooth tripod-mounted horizontal pan sweeping evenly from left to right across the panoramic autumn valley and river of <Subject 1>.

Panoramic cinema landscape photography, 50mm cinema lens on locked fluid-head tripod, crisp golden-hour lighting, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous steady horizontal pan right from a stationary tripod position. At 0.0 s, the camera faces the sunlit western pine ridge and golden meadow on the left side of <Subject 1>. From 0.4 s to 6.0 s, the camera pans smoothly and evenly horizontally from left to right across a wide 120-degree vista at uniform fluid-head speed: sweeping across the gleaming winding silver river at 2.2 s, past a small herd of dark horses grazing in tall amber grass at 4.0 s, and settling cleanly on towering sunlit snow-capped alpine peaks at 6.0 s. Horizon stays dead-level throughout. Single continuous uncut take.
```

#### #12 垂直上摇揭示（Tilt Up Reveal）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由古塔基座平稳垂直仰摇，逐层揭示五重塔身与晨光塔刹

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a majestic five-story ancient wooden Buddhist pagoda standing tall in a misty pine mountain courtyard at sunrise.
<Subject 2> is a dew-covered stone terrace leading up to the pagoda base with golden dawn mist rising around curving tiled eaves.

【运镜与画面提示词（实测原文）】
A stately continuous vertical tilt-up reveal starting on the stone steps of <Subject 2> and tilting steadily upward along all five tiers of <Subject 1> to its golden spire against the dawn sky.

Architectural cinema photography, 28mm wide-angle lens on locked fluid-head tripod, warm golden dawn light cutting through valley mist, clean architecture with no text plaques or signboards, real-time 1x speed.
[Shot 1] Continuous smooth vertical tilt-up shot. At 0.0 s, the camera points downward at the weathered stone courtyard terrace and heavy carved wooden base pillars of <Subject 1>. From 0.4 s to 6.0 s, the tripod head tilts smoothly and continuously upward in one fluid vertical arc: ascending past the first and second shadowed timber tiers at 2.0 s, revealing intricate upturned eaves and hanging bronze bells catching morning sunlight at 3.8 s, and arriving cleanly at 5.8 s on the gleaming golden spire piercing soft pink-and-gold dawn clouds overhead. Single continuous uncut take.
```

#### #13 垂直下摇（Tilt Down）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由侦探面容流畅垂直下摇，精准定格在雨地鹅卵石上的铜怀表

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a stoic detective in a damp grey wool overcoat standing motionless beneath a warm streetlamp on a quiet rain-slicked stone bridge.
<Subject 2> is an antique brass pocket watch lying open in a rain puddle beside his black leather boots.

【运镜与画面提示词（实测原文）】
A deliberate vertical tilt-down reveal starting on <Subject 1>'s solemn rain-lit face and tilting steadily downward along his coat to reveal the open brass pocket watch of <Subject 2> in the puddle at his feet.

Noir mystery cinema photography, 50mm lens, warm amber lamp light contrasting with cool rainy night stone, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous steady vertical tilt-down shot. From 0.0 s to 1.4 s, the camera holds a calm medium close-up of <Subject 1> looking steadily downward in light drizzle. From 1.5 s to 5.4 s, the camera tilts smoothly straight downward along the wet wool folds of his coat, past his clenched hand at his side (3.0 s), down his dark trouser legs and black leather boots (4.4 s), coming to rest cleanly at 5.5 s on a sharp close framing of the gleaming open antique brass pocket watch of <Subject 2> half-submerged in a shimmering puddle as raindrops ripple across its glass. Single continuous uncut take.
```

#### #14 平行横移（Lateral Truck）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：严格90度正侧面平行横移跟拍黄风衣女子走过石柱廊，前景立柱视差清晰、零文字招牌

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a young woman in a bright mustard yellow trench coat walking briskly in strict 90-degree side profile from screen left to screen right.
<Subject 2> is a wide sunlit European colonnade walkway with repeating pale limestone arches, warm afternoon shadows, and potted olive trees, with zero text and no signboards.

【运镜与画面提示词（实测原文）】
A crisp parallel lateral truck-right shot gliding smoothly along a straight dolly track beside <Subject 1> walking in strict side profile across the wide sunlit colonnade of <Subject 2>.

Crisp European cinema photography, 50mm prime lens on long parallel dolly track, warm golden sunlight casting architectural rhythms, clean stone colonnade with no text, no signboards, no letters anywhere, real-time 1x speed.
[Shot 1] Continuous parallel lateral truck-right shot. From 0.0 s to 6.2 s, <Subject 1> walks briskly from screen left to screen right in strict 90-degree side profile view across the wide open colonnade of <Subject 2>. The camera glides laterally to the right at exact matching speed at medium-wide distance perpendicular to the stone facade, keeping <Subject 1> locked in the center of the frame while repeating sunlit limestone columns, deep archways, and foreground potted olive trees stream rapidly from right to left in rich multi-layered parallax. Single continuous uncut take.
```

#### #15 前景遮挡横移（Parallax Truck Reveal）｜⚠️ 部分偏离｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：横移揭秘准确，但初版测试开头前景木柱遮黑约2秒（按红线压缩遮挡至1秒内可修）

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景（含前景遮挡立柱）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A smooth horizontal lateral truck-right camera movement gliding past a close foreground dark wooden pillar to create strong parallax and reveal [你的主角] standing calmly in [你的场景（含前景遮挡立柱）].

Live-action dramatic cinema photography, shallow depth of field, warm late-afternoon sunlight, real-time 1x natural speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: lateral truck right from behind a close out-of-focus dark wooden pillar into a clean medium shot of [你的主角]. At 0.0 s, a thick out-of-focus dark wooden corridor column occupies the left two-thirds of the foreground frame. From 0.3 s to 4.8 s, the camera glides steadily horizontally to the right on a smooth dolly track, causing the dark foreground pillar to sweep briskly across the frame from right to left with strong spatial parallax. At 1.8 s, [你的主角] is gradually unveiled standing in [你的场景（含前景遮挡立柱）], hands folded gracefully in front of her waist, looking calmly toward screen left. From 3.2 s to 5.5 s, a second foreground pillar edge passes softly at screen left as the camera completes its smooth lateral slide, settling into a balanced medium shot of [你的主角] with clear headroom and crisp sunlit diagonal wall shadows behind her. Single continuous uncut take.
```

- 🔧 偏离原因：开头前景木柱遮挡发黑约 2 秒（超 1 秒红线），虽然后半段横移揭示准确，但开头显得黑屏偏长。
- 🔧 修正改法：把起幅构图改为前景柱缘仅占画面 1/3，并明确写「foreground pillar clears completely within 0.0–0.8 seconds, zero blackout」（同类穿门/擦镜镜头实测有效）。
#### #16 弧形横移（Arc Slide）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：玉炉青烟质感好，但水平弧度偏小（仅微移约15-20度，未达60度弧形滑轨幅度）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a sculpted dark jade dragon incense burner resting on a carved rosewood pedestal with a thin ribbon of white sandalwood smoke curling straight upward.
<Subject 2> is a serene dimly lit wooden study hall with warm lattice window light beams and soft background shelves.

【运镜与画面提示词（实测原文）】
A graceful curved horizontal arc-slide shot gliding along a smooth 60-degree semicircular track around <Subject 1> in <Subject 2> to reveal its three-dimensional sculptural relief.

Luxury museum cinema photography, 85mm prime lens, dramatic warm rim lighting highlighting polished jade texture, clean wooden background with zero text or labels, real-time 1x speed.
[Shot 1] Continuous curved horizontal arc-slide shot. At 0.0 s, the camera frames <Subject 1> from a front-left three-quarter angle against sunlit wooden latticework. From 0.2 s to 6.2 s, the camera glides smoothly along a curved horizontal dolly arc from left to right around the pedestal, rotating the viewing angle smoothly by 60 degrees to a front-right three-quarter view while keeping <Subject 1> dead-center in frame. Specular highlights flow smoothly across the sculpted jade curves as the background sunbeams and blurred wooden shelves rotate gently behind the curling incense smoke. Single continuous uncut take.
```

- 🔧 偏离原因：主体质感很稳，但水平弧线位移偏小（约 15°–20°），没拉开 60° 弧形滑轨应有的透视变化。
- 🔧 修正改法：加大弧线半径并在提示词中显式写明「wide 90-degree curved arc track around [主体], background landmarks sweep completely across the frame」。
#### #17 对角斜移（Diagonal Track）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：沿海岸天台对角斜前平滑逼近银色复古跑车四分之三车头，背景海面同步旋转

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a vintage silver sports coupe parked at an angle on a sunlit concrete rooftop overlooking coastal cliffs.
<Subject 2> is a bright open architectural rooftop deck with clean low concrete parapets, azure ocean horizon, and golden afternoon clouds.

【运镜与画面提示词（实测原文）】
A sleek diagonal tracking shot gliding simultaneously forward and sideways across the rooftop deck of <Subject 2> to sweep diagonally toward the sculpted front fender of <Subject 1>.

Automotive commercial cinema photography, 35mm anamorphic lens, crisp golden coastal sunlight, clean minimalist surfaces with no text, no license plate letters, no signboards, real-time 1x speed.
[Shot 1] Continuous smooth diagonal tracking shot. At 0.0 s, the camera begins wide on the far right rear corner of the rooftop deck with <Subject 1> gleaming in mid-left distance against the bright blue sea. From 0.2 s to 6.2 s, the camera glides along a straight 45-degree diagonal track moving simultaneously forward and to the left, sweeping smoothly past the concrete parapet and closing toward the silver coupe's front three-quarter profile so its metallic reflections shift dynamically across the hood while the ocean horizon rotates gently behind it. Single continuous uncut take.
```

#### #18 反向错位横移（Counter-Move Truck）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：红大衣女子逆向穿行黑衣人群，镜头右移形成强烈反向错位视差，无文字杂物

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a woman in a vivid crimson wool coat walking briskly from screen right to screen left in strict 90-degree side profile across a wide sunlit square.
<Subject 2> is an expansive stone civic plaza filled with blurred commuters in dark charcoal coats and clean sunlit stone facades with zero text or signs.

【运镜与画面提示词（实测原文）】
A kinetic counter-move lateral truck shot gliding smoothly from left to right while <Subject 1> walks purposefully in the opposite direction from right to left across <Subject 2>.

Stylish urban cinema photography, 50mm lens, crisp afternoon side light, clean stone architecture with no text, no signboards, no characters anywhere, real-time 1x speed.
[Shot 1] Continuous counter-move lateral truck shot. From 0.0 s to 6.2 s, the camera glides briskly and smoothly to the right on a straight parallel dolly track perpendicular to the wide plaza facade. Meanwhile, <Subject 1> in her vivid crimson coat walks purposefully from screen right to screen left in strict side profile, crossing smoothly past the lens at high relative speed between 1.8 s and 4.4 s while the camera subtly pans slightly left to keep her framed as she passes through the flow of muted dark-coated passersby, creating vibrant kinetic cross-motion parallax. Single continuous uncut take.
```

#### #19 低位仰摇（Low-Angle Tilt Up）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由港口巨型机甲铁足贴地仰摇直达发光双眸，体量感与压迫感出色

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a towering weathered steel bipedal mecha robot standing motionless in a misty coastal shipyard dock.
<Subject 2> is a rain-slicked concrete drydock with towering steel gantry trusses and swirling low morning fog.

【运镜与画面提示词（实测原文）】
A dramatic ultra-low upward tilt shot positioned near the wet dock floor tilting steeply upward from the massive iron feet of <Subject 1> all the way up to its glowing visor head against foggy morning skies.

Sci-fi blockbuster cinema photography, 24mm wide-angle lens resting 30 centimeters off wet concrete, atmospheric silver morning fog and cool rim lighting, clean industrial steel with zero text, no numbers, no markings or signs anywhere, real-time 1x speed.
[Shot 1] Continuous low-angle monumental tilt-up shot. At 0.0 s, the ultra-low camera faces the colossal mud-streaked steel feet and hydraulic ankles of <Subject 1> standing in shallow puddles on the concrete dock. From 0.4 s to 6.0 s, the camera tilts steadily and smoothly upward in a steep dramatic arc: climbing past towering armored knee joints at 2.0 s, sweeping up the broad shadowed chest plates draped in drifting mist at 3.8 s, and locking at 5.8 s onto the towering mecha head high above as its twin amber visor optics flicker steadily on against the overcast sky. Single continuous uncut take.
```

#### #20 视线引导摇镜（Eyeline Lead Pan）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：角色A转头向右望去，镜头顺视线横摇穿过庭院精准落到门口角色B，动机自然零漂移

```text
【通用替换说明】
- [你的主角A（画面左侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的角色B（画面右侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
An eyeline-motivated smooth horizontal pan starting on [你的主角A（画面左侧）] turning her gaze sharply toward screen right, then panning smoothly across [你的场景] along her sightline to reveal [你的角色B（画面右侧）] standing quietly by the wooden pillar.

Classic Chinese narrative cinema photography, 50mm lens, warm late-afternoon slant sunlight, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: motivated eyeline lead pan right. From 0.0 s to 1.8 s, the camera frames [你的主角A（画面左侧）] in a calm medium close-up at screen left facing forward; at 1.4 s she hears quiet footsteps off-screen right and deliberately turns her head and eyes sharply toward screen right. Motivated immediately by her glance, from 2.0 s to 4.2 s the camera pans smoothly and steadily to the right across the sunlit diagonal-shadow plaster wall of [你的场景], gliding off [你的主角A（画面左侧）] and landing cleanly at 4.3 s on [你的角色B（画面右侧）] standing respectfully beside the wooden corridor pillar facing left toward her, holding steady through 5.6 s. Single continuous uncut take.
```

### 3. 环绕（#21–#30）（实测 8/10 通过）

#### #21 360° 全景环绕（Full 360° Orbit）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：单主体锁定单向完整360度环绕（正-侧-背-侧-正），服装发型全程零漂移零回摆

```text
【通用替换说明】
- [你的主角（单主体居中）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A smooth unidirectional 360-degree orbital camera shot revolving continuously in one single clockwise circle around solo [你的主角（单主体居中）] standing motionless in the center of [你的场景].

Cinema steadicam orbital shot, 35mm prime lens, warm golden late-afternoon sunlight, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: strictly unidirectional clockwise 360-degree continuous orbit around solo [你的主角（单主体居中）] without ever reversing direction. At 0.0 s, the camera begins directly in front of [你的主角（单主体居中）] standing calm and poised in the center of [你的场景]. From 0.2 s to 5.6 s, the camera orbits smoothly, steadily, and continuously in one single unbroken clockwise circle around her at constant medium-wide radius: passing her left profile with sunlit white wall at 1.4 s, gliding completely behind her back showing the back of their head and background at 2.8 s, sweeping past her right profile with lush green foliage at 4.2 s, and completing the full 360-degree loop back to her serene front view by 5.6 s. Solo subject locked in exact center frame with zero costume drift. Single continuous uncut take.
```

#### #22 180° 半环绕（180° Half-Arc）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：由主角正背影单向平稳半环绕180度揭示正脸，身份与庭院背景完全一致

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A clean unidirectional 180-degree half-arc orbital shot revolving smoothly from behind [你的主角]'s back around his side to directly face him in [你的场景].

Classic dramatic cinema steadicam photography, 50mm lens, warm late-afternoon slant light, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: continuous unidirectional 180-degree half-arc orbit without reversing. At 0.0 s, the camera starts directly behind [你的主角]'s shoulders looking past the back of their head toward the bright background of [你的场景]. From 0.3 s to 5.4 s, the camera glides smoothly along a steady 180-degree semicircle around his right side at medium distance: reaching his crisp side profile at 2.7 s as background light shifts from sunlit wall to deep corridor pillars, and arriving cleanly at 5.4 s directly in front of [你的主角] revealing his solemn, resolute expression bathed in golden rim light. Single continuous uncut take.
```

#### #23 45° 微弧摇移（Subtle 45° Arc）｜⚠️ 部分偏离｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：人物和光影极稳，但实际环绕弧度偏小（背景廊柱位移约10-15度，未达45度视角变化）

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A refined subtle 45-degree micro-arc dolly movement gliding gently around seated [你的主角] in [你的场景] to keep a quiet dramatic shot fluid while maintaining screen axis.

Refined dramatic cinema photography, 85mm shallow depth of field, warm golden afternoon light, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: gentle 45-degree curved dolly arc left-to-right. At 0.0 s, [你的主角] sits poised on the wooden bench in a medium close-up viewed from a slight front-left angle, looking thoughtfully off-frame right. From 0.3 s to 5.5 s, the camera glides very smoothly along a shallow 45-degree curve to the right at constant distance, subtly shifting the blurred wooden columns and diagonal sunlit shadows behind her to create rich three-dimensional depth while never crossing her eyeline axis. Single continuous uncut take.
```

- 🔧 偏离原因：人物与光影非常稳，但实际环绕弧度只有约 10°–15°，接近微动而非 45° 视角切换。
- 🔧 修正改法：明确写出背景参照物（柱子/窗户/背景建筑）在画幅内横向位移至少半屏，防止模型为了锁人把微弧压成静态。
#### #24 高速战斗360°环绕（High-Speed 360° Combat Orbit）｜⚠️ 部分偏离｜📷 建议挂参考图或改单主体

- 实测表现：初版双人纯文生打斗后半段衣物串色/双剑漂移，且仅90-180度摆转

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a fierce Chinese swordsman in a rain-soaked black sleeveless martial arts robe wielding a straight steel dao blade.
<Subject 2> is a rival warrior in weathered crimson-and-iron armor wielding twin curved sabers.
<Subject 3> is an ancient rain-drenched stone temple courtyard at night lit by flickering warm fire braziers and cool blue moonlight.

【运镜与画面提示词（实测原文）】
A continuous high-speed 360-degree combat orbit camera shot revolving tightly around <Subject 1> and <Subject 2> clashing steel blades in the rain-soaked courtyard of <Subject 3>, with zero dialogue.

High-octane Hong Kong wuxia action cinematography, crisp wet stone reflections, rain streaks backlit by warm firelight, zero lag, real-time 1x combat speed.
[Shot 1] Continuous single-take 360-degree high-speed orbit shot around the center of the duel. At 0.0 s, <Subject 1> lunges forward from screen left and slashes downward, <Subject 2> raises twin sabers in an X-guard to block with a bright burst of orange steel sparks and exploding rainwater spray. From 0.5 s to 6.2 s, the camera orbits 360 degrees rapidly and continuously around the two locked fighters at medium-wide distance, revolving smoothly past the glowing fire braziers, stone columns, and dark temple archway in the background. At 2.0 s, rhythm instantly doubles as <Subject 1> spins low to sweep with his blade while <Subject 2> leaps back and counters with a cross-slash, clashing blades twice in mid-rotation with flying sparks and whipping wet sleeves. At 4.2 s, as the camera completes the back half of the full 360-degree circle, <Subject 1> deflects both sabers wide and drives a heavy palm-assisted blade thrust that forces <Subject 2> skidding backward across wet flagstones, sending up sheets of water spray. By 6.2 s, the camera completes a full 360-degree revolution back to its starting orientation as both warriors hold low combat stances panting in the pouring rain.
```

- 🔧 偏离原因：纯文生双人高速打斗在后半段出现衣物串色与兵器漂移，且机位只做了约 90°–180° 摆转。
- 🔧 修正改法：改单主体或挂参考图锁死人物造型与场景；6 秒单镜内改写「strictly unidirectional 180-degree half-arc orbit without reversing」（参考 #21/#22 实测 100% 稳定）。
#### #25 上升螺旋环绕（Ascending Spiral Orbit）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：围绕沙漠紫袍旅人同步爬升与顺时针旋转，由平视拉升为大沙丘俯拍

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a lone desert nomad in a flowing indigo robe standing tall atop a razor-sharp golden sand dune crest at sunset.
<Subject 2> is an endless sweeping Sahara desert sea of wind-sculpted golden dunes glowing amber and crimson under a low sun.

【运镜与画面提示词（实测原文）】
A majestic unidirectional ascending spiral orbit shot revolving continuously clockwise around solo <Subject 1> while simultaneously climbing higher into the sky to reveal the vast dunes of <Subject 2>.

Epic widescreen cinema aerial photography, 35mm anamorphic lens, rich warm golden-hour rim light, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous unidirectional ascending spiral orbit shot. At 0.0 s, the camera begins at eye-level medium shot orbiting clockwise around solo <Subject 1> standing motionless atop the sharp dune crest, indigo robe fluttering in desert wind. From 0.3 s to 6.2 s, the camera revolves smoothly in a continuous 180-degree-plus clockwise spiral while steadily ascending higher and pulling wider in one seamless corkscrew motion, never reversing direction. As altitude rises, the low golden sun sweeps behind the ridge and sweeping S-curves of shadowed desert dunes unfold endlessly across <Subject 2> below. Single continuous uncut take.
```

#### #26 下降螺旋环绕（Descending Helix Orbit）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由圆形石剧场正顶垂直旋转俯冲，丝滑过渡至中心小提琴手平视中近景

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary violinist in a white linen shirt standing in the exact center of a sunlit circular stone amphitheater.
<Subject 2> is an ancient white limestone outdoor amphitheater ringed by dark cypress trees under crisp Mediterranean afternoon light.

【运镜与画面提示词（实测原文）】
A fluid unidirectional descending helix orbit shot spiraling downward from high above the stone tiers of <Subject 2> smoothly toward solo <Subject 1> at center stage.

Graceful cinema aerial-to-gimbal photography, 35mm lens, crisp natural Mediterranean sunlight, clean ancient stone with no text or banners, real-time 1x speed.
[Shot 1] Continuous unidirectional descending helix orbit shot. At 0.0 s, the camera begins high above the rim of <Subject 2> looking steeply down at the concentric stone rings with solo <Subject 1> tiny in the exact center. From 0.2 s to 6.2 s, the camera glides downward in one unbroken counter-clockwise descending spiral, smoothly losing altitude and tightening radius without ever reversing direction: sweeping past curved limestone seating tiers at 2.5 s, gliding past sunlit arches at 4.2 s, and settling gracefully at 6.0 s into an intimate eye-level medium shot of <Subject 1> bowing his violin in golden sunlight. Single continuous uncut take.
```

#### #27 低机位英雄环绕（Low-Angle Hero Orbit）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：悬崖铁甲骑士单向低机位环绕约270度，蓝披风迎风逆光翻飞，盔甲零漂移

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solo medieval knight in gleaming brushed steel plate armor and a weathered deep navy cape standing heroically atop a rocky cliff overlooking stormy clouds.
<Subject 2> is a dramatic windswept basalt cliff edge surrounded by swirling low silver storm clouds and shafts of cool sunlight.

【运镜与画面提示词（实测原文）】
An iconic low-angle hero orbit shot positioned near knee height tilted upward, revolving smoothly in one unbroken arc around solo <Subject 1> on <Subject 2>.

Epic heroic fantasy cinema photography, 28mm wide cinema lens pitched steeply upward from knee height, dramatic overcast silver sky with golden sun-breaks, zero text or heraldic words, real-time 1x speed.
[Shot 1] Continuous unidirectional low-angle hero orbit shot. At 0.0 s, the low camera looks upward at solo <Subject 1> standing firm with both hands resting on the pommel of his planted steel sword while his deep navy cape snaps boldly in the gale. From 0.2 s to 6.2 s, the camera orbits smoothly clockwise in a steady 180-degree unbroken low-angle arc around his towering silhouette, never reversing direction, sweeping past billowing dark clouds, dramatic shafts of sky light, and sunlit metallic reflections gliding cleanly across his chest plate and helmet. Single continuous uncut take.
```

#### #28 人物逆转环绕（Counter-Rotating Orbit）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：白纱舞者中心自转与混凝土圆形大厅镜头反向环绕清晰同步，光柱扫移流畅

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solo contemporary dancer in a crisp flowing white silk tunic spinning steadily counter-clockwise in the center of a dark circular hall.
<Subject 2> is a dramatic circular minimalist concrete rotunda lit by a ring of tall narrow vertical windows pouring shafts of pale daylight.

【运镜与画面提示词（实测原文）】
A hypnotic counter-rotating orbital shot where the camera revolves steadily clockwise around solo <Subject 1> while she spins gracefully in the opposite counter-clockwise direction inside <Subject 2>.

Art-house cinema choreography photography, 35mm prime lens, crisp high-contrast architectural daylight beams, clean concrete walls with zero text or markings, real-time 1x speed.
[Shot 1] Continuous counter-rotating orbit shot. From 0.0 s to 6.2 s, solo <Subject 1> spins smoothly counter-clockwise on the spot in center frame, her white silk tunic flaring gracefully outward. Simultaneously, the camera orbits continuously clockwise in the opposite direction at brisk steady speed around her, causing the repeating vertical daylight beams and concrete pillars of <Subject 2> to whip past in dizzying opposite rotational momentum while <Subject 1> stays sharp and locked in the exact center of frame with zero costume drift. Single continuous uncut take.
```

#### #29 慢速情绪环绕（Slow Emotional Orbit）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：黄昏逆光下绕主角缓弧移至侧脸轮廓，屋檐位移清晰，情绪与人物极稳

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A tender, ultra-slow emotional quarter-arc orbit gliding delicately around [你的主角] in [你的场景], giving generous space for quiet stillness and micro-expression.

Poetic dramatic cinema photography, 85mm prime lens shallow depth of field, warm amber late-sunset rim light, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: ultra-slow steady emotional orbit from front-right toward front-left. At 0.0 s, [你的主角] stands motionless in a tight medium close-up gazing quietly down and off-frame in melancholy reflection. From 0.2 s to 5.6 s, the camera floats imperceptibly slowly along a smooth gentle 75-degree arc around her front side, gliding warm golden rim light smoothly across her cheek and embroidered collar while she softly lowers her eyelids at 3.2 s and lifts her gaze gently toward the sunset light at 4.6 s. Single continuous uncut take.
```

#### #30 过肩半弧切换（OTS Arc Shift）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：一镜到底由角色A过肩顺滑半弧摇切至角色B过肩反打，双角色零换脸零硬切

```text
【通用替换说明】
- [你的主角A（画面左侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的角色B（画面右侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A fluid over-the-shoulder arc-shift shot starting behind [你的主角A（画面左侧）]'s shoulder facing [你的角色B（画面右侧）], then arcing smoothly around in one unbroken move to end behind [你的角色B（画面右侧）]'s shoulder facing [你的主角A（画面左侧）].

Masterful one-take dramatic cinema staging, 50mm lens, warm late-afternoon slant sunlight, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: continuous over-the-shoulder arc shift from A to B. At 0.0 s, the camera frames an over-the-shoulder shot past [你的主角A（画面左侧）]'s shoulder at lower-left, focused cleanly on [你的角色B（画面右侧）] facing him across [你的场景]. From 0.8 s to 4.8 s, the camera glides smoothly along a continuous semicircular horizontal arc around their right side—passing a crisp balanced two-shot profile at 2.8 s—and settles cleanly at 4.9 s into the reverse over-the-shoulder framing past [你的角色B（画面右侧）]'s shoulder at lower-right, now focused cleanly on [你的主角A（画面左侧）]'s solemn face through 5.6 s. Both figures remain calm and stationary with zero costume drift. Single continuous uncut take.
```

### 4. 升降（#31–#40）（实测 9/10 通过）

#### #31 垂直升起（Pedestal Up）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：茶室机位垂直整体抬升，从底层青瓷罐平滑升高至顶层琥珀药瓶与木梁吊灯

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a towering floor-to-ceiling traditional wooden apothecary cabinet wall filled with hundreds of neatly aligned ceramic tea jars and warm amber glass bottles.
<Subject 2> is a serene wooden artisan tea room lit by warm morning sunbeams streaming through paper lattice windows.

【运镜与画面提示词（实测原文）】
A pure vertical pedestal-up shot rising straight upward with zero pitch tilt along the towering wooden tea cabinet wall of <Subject 1> inside <Subject 2>.

Precision architectural cinema photography, 50mm prime lens mounted on vertical hydraulic pedestal column keeping camera sensor strictly horizontal (zero upward tilt), warm golden morning light, completely clean unlabelled jars with zero text or characters anywhere, real-time 1x speed.
[Shot 1] Continuous pure vertical pedestal-up rise. At 0.0 s, the level camera begins low beside a polished oak worktable with a ceramic teapot and lower wooden drawers of <Subject 1>. From 0.3 s to 6.0 s, the entire camera body elevates straight vertically upward at smooth uniform hydraulic speed without tilting up or down: ascending past middle wooden shelves of hand-thrown celadon jars at 2.4 s, gliding cleanly past upper shelves of sun-lit amber glass vessels and drifting golden dust motes at 4.4 s, and stopping steadily near the carved timber ceiling beams by 6.0 s. Vertical cabinet lines remain perfectly parallel throughout. Single continuous uncut take.
```

#### #32 垂直降落（Pedestal Down）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：由烛台书桌垂直降落揭示桌底橘猫的方向准确，但过桌沿暗部遮挡约1.5秒（2.4s-3.7s偏黑，超1秒上限）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an ornate antique oak writing desk holding a brass candleholder and folded wax-sealed letter.
<Subject 2> is a fluffy ginger tabby cat curled peacefully asleep on a woven wool rug directly underneath the wooden desk.

【运镜与画面提示词（实测原文）】
A smooth pure vertical pedestal-down shot descending straight downward with zero tilt from the tabletop of <Subject 1> down below the desk to reveal the sleeping cat of <Subject 2>.

Warm cinematic interior photography, 40mm prime lens on smooth vertical pedestal keeping camera strictly level (zero pitch tilt), cozy late-afternoon golden window light, clean surfaces with zero text or writing, real-time 1x speed.
[Shot 1] Continuous pure vertical pedestal-down descent. At 0.0 s, the level camera sits at tabletop height framing the glowing brass candleholder and carved edge of <Subject 1>. From 0.4 s to 5.6 s, the entire camera descends smoothly straight downward vertically—passing cleanly past the wooden desk apron between 1.8 s and 2.4 s (under 0.6 seconds without blocking the frame dark)—to emerge steadily underneath the desk between the carved oak legs, coming to rest cleanly at floor level by 5.6 s framing <Subject 2> curled peacefully in a warm sunbeam on the woven rug. Single continuous uncut take.
```

- 🔧 偏离原因：垂直降落揭示桌底目标的方向准确，但经过厚木桌沿时的暗部遮挡约 1.5 秒（2.4s–3.7s 偏黑），超过 1 秒红线。
- 🔧 修正改法：换薄桌沿或玻璃桌面，并在提示词写明「passes the table edge briskly in under 0.6 seconds with zero dark frame」。
#### #33 大摇臂升起拉远（Crane Up & Pull Out）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由古塔孤人近景丝滑升拉至云海群山史诗大远景

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary swordsman in a flowing crimson cloak standing motionless at the edge of a weathered stone cliff pavilion.
<Subject 2> is a dramatic alpine mountain ridge at sunrise, with ancient pine trees clinging to dark cliffs and a vast sea of golden-lit rolling clouds stretching across distant jagged peaks.

【运镜与画面提示词（实测原文）】
A majestic continuous crane-up and pull-out shot starting at eye level behind <Subject 1> and soaring high upward and backward to reveal the immense cliff pavilion and sea of sunrise clouds of <Subject 2>.

Epic widescreen cinema photography, 35mm anamorphic lens, crisp golden sunrise rim lighting, rolling valley mist, real-time 1x natural speed.
[Shot 1] Continuous single-take rising crane pull-out shot. At 0.0 s, the camera begins at eye-level medium shot just behind <Subject 1> standing at the stone balustrade of the cliff pavilion, his crimson cloak fluttering briskly in the morning mountain wind. From 0.4 s to 6.2 s, the camera smoothly and dramatically ascends vertically on a massive jib crane while pulling steadily backward and pitching gently downward to keep <Subject 1> anchored in the lower frame. At 2.2 s, the curved tiled roof of the ancient pavilion enters the foreground as the sheer vertical cliff drop opens up beneath him. At 4.2 s, the camera clears the tall gnarled pine branches, ascending high into the open mountain air as <Subject 1> shrinks into a tiny crimson dot on the precipice. By 6.2 s, the camera reaches a breathtaking high aerial vantage revealing endless jagged peaks piercing a glowing sea of sunrise clouds.
```

#### #34 大摇臂俯冲落点（Crane Down to Subject）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：高空树影大道摇臂流畅俯冲穿过喷泉广场，精准落于露天咖啡桌双人平视视角

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a woman in a bright crimson scarf sitting alone at a small round wrought-iron outdoor café table beside a stone fountain.
<Subject 2> is a picturesque sunlit European cobblestone courtyard plaza surrounded by terracotta rooftops, green plane trees, and warm afternoon light.

【运镜与画面提示词（实测原文）】
A sweeping crane-down-to-subject shot descending smoothly from high above the sunlit rooftops of <Subject 2> down past tree canopies to land gently at eye level on <Subject 1>.

Grand feature-film opening crane photography, 32mm cinema lens, rich warm golden afternoon sun, clean historic plaza with no text, no signboards, no café lettering anywhere, real-time 1x speed.
[Shot 1] Continuous sweeping crane-down landing shot. At 0.0 s, the camera starts high above the terracotta rooftops and sun-dappled plane tree canopy overlooking the bustling sunlit plaza of <Subject 2>. From 0.2 s to 6.0 s, the giant crane sweeps fluidly downward and forward in a single graceful descending arc: dipping past fluttering green leaves at 2.0 s, gliding down over the sparkling stone fountain plaza at 3.8 s, and landing smoothly at eye-level medium shot by 5.8 s right across the small table from <Subject 1> in her crimson scarf as she quietly lifts a porcelain teacup in the golden light. Single continuous uncut take.
```

#### #35 上帝视角垂直拉升（God's-Eye Top-Down Pull-Up）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：正顶垂拍红衣女子垂直极速拉升，完整揭示放射状冰裂纹与整座雪岸冰湖

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a lone woman in a crimson silk cloak lying peacefully with eyes closed in the exact center of a vast frozen turquoise lake cracked with geometric white ice patterns.
<Subject 2> is an expansive snow-rimmed frozen alpine lake showing intricate symmetrical frost fractures radiating outward.

【运镜与画面提示词（实测原文）】
A breathtaking strict 90-degree top-down God's-eye pull-up shot starting tight above <Subject 1> and ascending straight vertically skyward to reveal the vast geometric ice tapestry of <Subject 2>.

High-concept cinema overhead photography, camera pointed strictly 90 degrees straight down toward the ground throughout, crisp winter overcast daylight, zero text or markings, real-time 1x speed.
[Shot 1] Continuous strict 90-degree vertical top-down pull-up shot. At 0.0 s, the downward-facing camera starts close above <Subject 1> lying motionless in her vivid crimson cloak on crystal-clear etched blue ice. From 0.3 s to 6.2 s, the camera ascends straight vertically skyward at accelerating smooth speed while keeping the lens locked 90 degrees straight down: revealing radiating white ice fissures at 2.5 s, shrinking <Subject 1> into a striking scarlet jewel at center frame by 4.5 s, and opening by 6.2 s into a mesmerizing high-altitude abstract geometric tapestry of the entire frozen lake. Single continuous uncut take.
```

#### #36 顶拍垂直俯冲（Top-Down Drop-In）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由红枫秋院正顶垂直俯冲，精准定格于中庭围棋盘落子特写

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an ancient carved wooden Go board resting on a square dark stone pavilion courtyard table with black and white jade stones arranged in mid-game.
<Subject 2> is a symmetrical sunlit wooden courtyard garden viewed from strictly 90 degrees straight overhead.

【运镜与画面提示词（实测原文）】
A dramatic vertical 90-degree top-down drop-in shot plunging swiftly straight downward from high above <Subject 2> to lock sharply onto the Go board of <Subject 1>.

Graphic symmetry cinema photography, camera locked strictly 90 degrees straight downward, crisp autumn afternoon light, clean traditional surfaces with zero text or characters, real-time 1x speed.
[Shot 1] Continuous strict 90-degree vertical top-down drop-in shot. At 0.0 s, the camera starts high above <Subject 2> framing the square courtyard, dark tiled roof perimeter, and red autumn maple leaves with the small table centered below. From 0.3 s to 5.4 s, the camera plunges smoothly and rapidly straight downward along the vertical center axis without tilting: shooting cleanly past sunlit maple tips at 2.2 s, zooming rapidly toward the stone courtyard table at 4.0 s, and braking cleanly at 5.5 s into a razor-sharp close overhead shot of <Subject 1> just as a hand enters from frame bottom to click a single black jade stone firmly onto the board. Single continuous uncut take.
```

#### #37 越障大摇臂（Crane Over Obstacle）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：平稳越过黛瓦高墙，无黑屏遮挡，顺滑揭示灯笼水巷与拱桥夜景

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a tall weathered grey brick Chinese courtyard wall topped with dark clay tiles.
<Subject 2> is a hidden glowing lantern-lit festival garden courtyard beyond the wall filled with warm golden paper lanterns hanging over a tranquil koi pond.

【运镜与画面提示词（实测原文）】
A magical crane-over-obstacle shot rising smoothly up a quiet cobblestone lane, cresting cleanly over the tiled wall of <Subject 1>, and sweeping down to reveal the radiant lantern garden of <Subject 2>.

Enchanting cinema crane photography, 32mm cinema lens, twilight blue hour outside contrasting with warm glowing amber garden inside, clean unlettered silk lanterns with zero text or characters anywhere, real-time 1x speed.
[Shot 1] Continuous crane-over-obstacle reveal shot. At 0.0 s, the camera begins at eye level in a quiet twilight lane facing the weathered grey brick wall of <Subject 1> with warm golden glow spilling over its top edge. From 0.3 s to 6.2 s, the crane rises smoothly upward and forward: cresting cleanly over the dark clay roof tiles at 2.4 s (zero black occlusion) to unveil the entire breathtaking hidden courtyard of <Subject 2> glowing with dozens of soft warm amber lanterns reflected in a still koi pond and arched stone bridge as the crane glides forward over the garden through 6.2 s. Single continuous uncut take.
```

#### #38 斜向大摇臂回拉（Diagonal Jib Sweep）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由舞台大提琴手斜向上后方大摇臂回拉，揭示空旷金色歌剧院与水晶吊灯

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solo cellist in a dark velvet suit playing passionately beside a single grand golden chandelier in a vast sunlit historic opera hall.
<Subject 2> is an ornate vaulted wooden concert hall with sweeping gilded balconies and dramatic beams of late-afternoon light.

【运镜与画面提示词（实测原文）】
A grand diagonal jib-sweep pull-back starting near <Subject 1> and sweeping upward and diagonally back-right across the soaring golden balconies of <Subject 2>.

Sumptuous widescreen concert-film jib photography, 28mm anamorphic lens, rich warm golden sunbeams and chandelier bokeh, clean architecture with no text or stage signs, real-time 1x speed.
[Shot 1] Continuous sweeping diagonal jib pull-back shot. At 0.0 s, the camera starts low and close to screen left beside <Subject 1> drawing his bow deeply across the cello strings in golden rim light. From 0.3 s to 6.2 s, a massive jib crane sweeps smoothly upward, backward, and to the right in one grand rising diagonal arc: passing beneath the glowing crystal chandelier at 2.6 s and soaring smoothly up toward the ornate gilded upper balcony tiers by 6.0 s, revealing the full majestic architectural scale of <Subject 2> while <Subject 1> glows small on the wooden stage below. Single continuous uncut take.
```

#### #39 贴地升起揭示地平线（Ground-to-Horizon Crane Rise）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：贴草地起伏坡面平滑抬升越过山脊，顺势揭示逆光海崖城堡与地平线

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a windswept highland meadow of tall golden wild grass cresting a dramatic cliff ridge.
<Subject 2> is a sprawling ancient fortified stone citadel perched on coastal cliffs overlooking a shimmering golden sunrise ocean horizon.

【运镜与画面提示词（实测原文）】
An awe-inspiring ground-to-horizon crane rise starting inches inside the swaying grass of <Subject 1> and elevating smoothly above the ridge to reveal the sunlit coastal citadel and ocean of <Subject 2>.

Grand epic adventure cinema photography, 35mm anamorphic lens, sparkling golden sunrise backlight, clean landscape with zero text or banners, real-time 1x speed.
[Shot 1] Continuous ground-to-horizon vertical crane rise. At 0.0 s, the camera starts low inside sunlit swaying golden wild grass on the ridge slope of <Subject 1> with bright morning sky above. From 0.3 s to 6.2 s, the camera rises steadily and smoothly upward on a tall crane: clearing the swaying grass tips by 1.2 s (zero dark occlusion) to reveal the sweeping cliff edge drop-off at 2.6 s, and rising steadily higher to unveil the full breathtaking panorama of the ancient stone citadel of <Subject 2> standing proudly against the glowing golden ocean horizon by 6.0 s. Single continuous uncut take.
```

#### #40 回旋大摇臂落特写（Sweeping Jib into Close-Up）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：由庭院高空屋檐俯冲回旋，丝滑落定主角平视特写，人物零漂移

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A sweeping descending jib arc starting high across the courtyard of [你的场景] and curving smoothly down and inward to land softly on an intimate close-up of [你的主角]'s calm eyes.

Cinematic dramatic crane photography, 40mm cinema lens, warm golden late-afternoon sunlight, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: graceful sweeping descending jib arc landing in close-up. At 0.0 s, the camera begins elevated high above screen left overlooking the wide expanse of [你的场景], with [你的主角] standing calmly below in medium-wide frame. From 0.3 s to 5.2 s, the jib crane sweeps gracefully downward and curves forward-right in one unbroken smooth arc: gliding down to medium height at 2.6 s and landing smoothly at 5.2 s into a crisp eye-level close-up of [你的主角]'s serene face bathed in warm afternoon sunlight, holding steady through 5.6 s. Single continuous uncut take.
```

## 第二大类：动感实战（30 招｜实测 26/30 通过）

让视频动起来的实战镜头：跟拍、甩镜与无缝转场、光学变焦（其中光学变焦 10/10 全部通过，整库最稳）。

### 5. 跟拍（#41–#50）（实测 8/10 通过）

#### #41 背后紧跟尾随（Trailing Follow Shot）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：紧贴拳手背影穿过幽暗通道直入强光拳击赛场，经典尾随入场动势

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a determined boxer in a dark grey hooded sweatshirt walking briskly away from camera down a dimly lit concrete arena tunnel toward blinding bright stadium lights ahead.
<Subject 2> is a dramatic sports arena concrete tunnel lit by overhead industrial strip lights leading out into a glowing misty stadium opening.

【运镜与画面提示词（实测原文）】
An immersive trailing follow shot moving tightly behind <Subject 1>'s back at exact matching walking pace down the concrete tunnel of <Subject 2> toward the blazing arena exit.

Gritty sports drama steadicam photography, 28mm wide cinema lens, dramatic contrast between moody overhead tunnel lights and blazing white backlit exit, completely clean concrete walls with no text, no signboards, no logos anywhere, real-time 1x speed.
[Shot 1] Continuous trailing follow shot directly behind subject. From 0.0 s to 6.2 s, the camera glides steadily three feet directly behind <Subject 1>'s shoulders at exact matching stride speed as he rolls his shoulders and walks briskly down the center of <Subject 2>. Overhead fluorescent strip lights stream steadily backward over the top of frame while the blinding warm stadium light at the tunnel mouth grows steadily brighter and wider ahead of him. Single continuous uncut take.
```

#### #42 正面倒退领拍（Leading Backward Track）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：正面平稳倒退领拍主角沿廊柱缓行，背景廊柱连续后退，面部零漂移

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景（带重复立柱/长廊纵深）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A crisp leading backward tracking shot gliding smoothly backward in front of [你的主角] as she walks steadily forward down the sunlit corridor of [你的场景（带重复立柱/长廊纵深）].

Classic dramatic steadicam photography, 35mm cinema lens, warm late-afternoon slant sunlight, real-time 1x natural walking speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: smooth leading backward tracking shot keeping [你的主角] at constant medium-shot framing. From 0.0 s to 5.6 s, [你的主角] walks steadily forward straight along the depth-rich walkway of [你的场景（带重复立柱/长廊纵深）] with calm, authoritative bearing and softly swaying clothing. The camera glides smoothly backward directly ahead of her at exact matching walking velocity, maintaining consistent chest-to-waist framing while repeating dark wooden pillars and golden sunlit floor patches glide steadily away behind her shoulders. Single continuous uncut take.
```

#### #43 侧面同步横跟（Parallel Side Tracking）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：严格90度正侧面高速同步横跟公路车手，海岸护栏与山崖连贯掠过，未偏成追拍

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a sleek road cyclist in a matte black cycling kit riding at high speed in strict 90-degree side profile from screen left to screen right.
<Subject 2> is a wide open coastal mountain highway bordered by white concrete guardrails, golden cliff grass, and sparkling blue ocean stretching across the background.

【运镜与画面提示词（实测原文）】
A crisp high-speed parallel side tracking shot matching <Subject 1> at strict 90-degree side profile moving screen left to screen right along the open coastal highway of <Subject 2>.

Dynamic sports cinema tracking shot, 50mm lens on smooth camera car driving strictly parallel beside the cyclist, crisp golden afternoon light, clean highway with zero text, no road signs, no billboards anywhere, real-time 1x speed.
[Shot 1] Continuous strict 90-degree parallel side tracking shot. From 0.0 s to 6.2 s, <Subject 1> pedals powerfully from screen left to screen right in strict 90-degree side profile view across the wide open coastal highway of <Subject 2>. The camera moves laterally right at exact matching high speed keeping the cyclist and spinning wheels locked in exact center frame, while the foreground guardrail posts, asphalt stripes, sunlit cliff bushes, and glistening blue sea blur briskly from right to left in dramatic multi-layer horizontal parallax. Single continuous uncut take.
```

#### #44 低机位脚步跟拍（Low-Angle Footstep Track）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：贴地平行紧跟黑布武靴踩过雨后银杏湿石板，步伐清晰节奏稳

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a pair of weathered black leather martial arts boots and the lower hem of a dark indigo cloak striding purposefully across wet flagstones.
<Subject 2> is a rain-slicked ancient stone courtyard path covered with scattered golden ginkgo leaves and glowing amber lantern reflections in shallow puddles.

【运镜与画面提示词（实测原文）】
An atmospheric ultra-low ground-skimming footstep tracking shot moving inches above the wet stone path beside <Subject 1>'s striding boots through puddles and autumn leaves of <Subject 2>.

Atmospheric wuxia cinema close-tracking photography, 50mm lens skimming 10 centimeters above wet flagstones, warm golden lantern reflections in cool rain puddles, zero text or signs, real-time 1x walking speed.
[Shot 1] Continuous ultra-low ground-level footstep tracking shot. From 0.0 s to 6.2 s, the low camera glides smoothly laterally to the right just inches off the wet cobblestones, strictly tracking <Subject 1>'s black leather boots in side profile from left to right. Each heavy deliberate footfall splashes tiny arcs of glowing amber puddle water and stirs fallen yellow ginkgo leaves as the damp dark cloak hem sweeps cleanly past the lens in rhythmic tension. Single continuous uncut take.
```

#### #45 肩扛手持跟拍（Handheld Shoulder-Rig Follow）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：自然肩扛跟拍摄影师穿行露天果蔬集市，纪实呼吸感强、无乱码招牌

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a field photojournalist in an olive utility jacket carrying a vintage film camera striding urgently through a bustling sunlit outdoor stone market lane.
<Subject 2> is an authentic sunlit Mediterranean stone market walkway lined with colorful fruit stalls, woven baskets, and unlabelled linen canopies.

【运镜与画面提示词（实测原文）】
An authentic documentary shoulder-rig handheld follow shot keeping pace just behind and beside <Subject 1> as he weaves naturally through <Subject 2> with organic footstep bounce and half-beat operator corrections.

Authentic cinema-verite documentary photography, 35mm handheld shoulder-mounted camera with natural human step-rhythm micro-sway and slight reactive pan-lag, natural warm daylight, completely clean unlabelled stalls with no text, no price tags, no signboards anywhere, real-time 1x speed.
[Shot 1] Continuous organic shoulder-rig handheld follow shot. From 0.0 s to 6.2 s, an invisible documentary camera operator follows closely behind <Subject 1>'s right shoulder at natural walking pace through the sunlit outdoor market of <Subject 2>. Every stride carries subtle physical step weight and genuine slight half-beat framing correction as <Subject 1> sidesteps a wooden citrus cart at 2.4 s and glances sharply left down a sunlit archway at 4.4 s, pulling the handheld lens smoothly with his momentum. Single continuous uncut take.
```

#### #46 低机位奔跑冲刺跟拍（Low-Angle Sprint Pursuit Track）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：初版测试窄巷吸成正后追拍未保侧面平行（按红线换宽街立面写清90°侧影可修）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an athletic parkour runner in a dark tactical rain jacket, cargo pants, and dark running shoes sprinting at full speed.
<Subject 2> is a narrow rain-slicked neon-lit Asian alleyway at night with glowing cyan and magenta shop signs, puddles reflecting neon light, wooden crates, and steel pipes.

【运镜与画面提示词（实测原文）】
A fast low-angle parallel tracking shot racing inches above the wet pavement alongside <Subject 1> as he sprints and vaults over obstacles down the neon alley of <Subject 2>.

Dynamic urban action cinematography, ultra-low 24mm wide-angle gimbal camera skimming 30 centimeters above wet asphalt, vibrant cyan and magenta puddle reflections, real-time 1x sprint speed.
[Shot 1] Continuous high-speed low-angle side tracking shot. At 0.0 s, the camera races forward parallel to <Subject 1> just inches off the rain-soaked cobblestones as his boots smash through glowing puddles, throwing bright arcs of water droplets toward the lens. From 0.5 s to 6.2 s, the camera maintains relentless matching sprint speed slightly ahead and to the side of <Subject 1>, looking slightly upward so dark alley walls and neon signs streak rapidly backward across the upper frame. At 2.2 s, <Subject 1> plants his right palm firmly onto a wet wooden crate, executing a clean one-handed parkour speed-vault straight over it without breaking stride as the low camera glides underneath the vault trajectory. At 4.0 s, he lands hard on both feet in a splash of neon-lit water, ducks smoothly under a low hanging steam pipe, and accelerates further into the misty alley corridor with rhythmic heavy footfalls.
```

- 🔧 偏离原因：放在窄巷里跑侧面冲刺跟拍，模型很容易被纵深透视吸偏成正后方追拍，丢失正侧面构图。
- 🔧 修正改法：换成宽街、海岸公路或开阔墙面，并在提示词显式声明「strict 90-degree side profile parallel tracking, never drifting behind the runner」（参考 #14/#43 实测完全稳住）。
#### #47 穿梭人群跟拍（Crowd-Weave Tracking）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：紧跟蓝夹克跑者逆穿雨伞通勤人群，前景人影快速掠过无长时遮挡

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a courier in a bright cobalt blue rain jacket weaving agilely forward through a dense crowd of dark-umbrella pedestrians.
<Subject 2> is a wide rain-slicked dusk city boulevard filled with dozens of commuters holding charcoal and clear umbrellas under warm glowing streetlamps.

【运镜与画面提示词（实测原文）】
An agile crowd-weave tracking shot gliding closely behind <Subject 1> as he darts left and right through dense umbrella-carrying commuters along <Subject 2>.

Kinetic urban thriller gimbal photography, 28mm wide cinema lens, rainy dusk reflections, clean city facades with zero text, no shop signs, no neon lettering anywhere, real-time 1x speed.
[Shot 1] Continuous crowd-weave tracking shot. From 0.0 s to 6.2 s, the camera threads nimbly through the dense pedestrian flow of <Subject 2>, staying locked four feet behind <Subject 1>'s vivid cobalt blue jacket. As <Subject 1> pivots sharply left around two dark umbrellas at 1.8 s and slices briskly right between passing shoulders at 3.8 s, out-of-focus umbrellas and raincoats whip briefly across the extreme foreground edges (each under 0.3 seconds, never blocking frame dark) creating intense kinetic depth and chase urgency. Single continuous uncut take.
```

#### #48 载具并排行驶跟拍（Vehicle Car-to-Car Tracking）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：黄昏戈壁公路低机位并排跟拍红色跑车飞驰，车轮动感与背景山岩视差自然

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a sleek matte crimson sports car speeding in strict 90-degree side profile from screen left to screen right with spinning dark alloy wheels.
<Subject 2> is a wide open desert salt-flat highway at golden sunset with smooth dark asphalt, distant red rock mesas, and amber sky.

【运镜与画面提示词（实测原文）】
A high-octane car-to-car parallel tracking shot running low beside the flank of <Subject 1> speeding left-to-right across the open desert highway of <Subject 2>.

High-budget automotive commercial tracking photography, 35mm anamorphic lens mounted low on Russian-arm tracking vehicle running strictly parallel to the sports car, crisp golden sunset rim light, zero text, no road signs, no logos anywhere, real-time 1x high-speed motion.
[Shot 1] Continuous high-speed car-to-car side tracking shot. From 0.0 s to 6.2 s, <Subject 1> rockets from screen left to screen right in strict 90-degree side profile along the wide open desert highway of <Subject 2>. The low tracking camera holds rock-steady parallel pace beside the crimson doors while the wheels spin into crisp circular blur, asphalt lane lines streak into blazing horizontal streaks below, and distant sunset-lit mesas glide steadily backward across the glowing horizon as golden reflections flow across the car's sculpted flank. Single continuous uncut take.
```

#### #49 过肩行进对话跟拍（Over-the-Shoulder Walk-and-Talk）｜⚠️ 部分偏离｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：双角色过肩构图稳、零换脸，但2.2s后人物基本站定交谈，缺少持续行进中的纵深跟拍位移

```text
【通用替换说明】
- [你的主角A（前景过肩）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的角色B（画面右侧并行）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景（带纵深长廊/街道）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A classic steadicam over-the-shoulder walk-and-talk tracking shot gliding smoothly beside and slightly behind [你的主角A（前景过肩）]'s left shoulder as he and [你的角色B（画面右侧并行）] stride side-by-side down the depth-rich walkway of [你的场景（带纵深长廊/街道）].

Fluid prestige drama steadicam walk-and-talk photography, 35mm cinema lens, warm golden late-afternoon slant light, real-time 1x walking speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: smooth over-the-shoulder walking tracking shot. From 0.0 s to 5.6 s, [你的主角A（前景过肩）] (screen left) and [你的角色B（画面右侧并行）] (screen right) walk side-by-side at brisk purposeful pace forward down the depth-rich walkway of [你的场景（带纵深长廊/街道）]. The steadicam glides smoothly forward just past [你的主角A（前景过肩）]'s left shoulder in soft foreground, framing [你的角色B（画面右侧并行）]'s three-quarter profile cleanly as she glances calmly toward him and nods subtly at 3.0 s while repeating sunlit wooden pillars and warm floor shadows stream past behind them. Silent composed expressions with zero speech. Single continuous uncut take.
```

- 🔧 偏离原因：双人过肩构图与人物一致性极稳，但 2.2 秒后两人基本停步交谈，缺少持续行走的纵深跟拍感。
- 🔧 修正改法：删掉对话停顿类描写，改写为「both walk briskly forward without stopping from 0.0 s to 5.6 s as repeating background columns stream continuously backward」。
#### #50 斯坦尼康丝滑微跟（Steadicam Glide Follow）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：斯坦尼康悬浮丝滑跟拍绿裙背影穿行阳光大理石展厅，裙摆与光线流畅

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a woman in a flowing emerald silk evening gown walking gracefully through a grand sunlit marble palace gallery.
<Subject 2> is an opulent sunlit white marble museum gallery with towering arched windows, tall polished columns, and golden reflections across the floor.

【运镜与画面提示词（实测原文）】
A weightless ultra-smooth Steadicam glide follow shot floating effortlessly behind and sweeping gently around <Subject 1> as she moves across the grand sunlit gallery of <Subject 2>.

Ultra-smooth floating Steadicam cinema photography, 28mm cinema lens, completely vibration-free weightless glide, luminous warm daylight, clean classical architecture with zero text or placards, real-time 1x speed.
[Shot 1] Continuous weightless Steadicam glide follow shot. From 0.0 s to 6.2 s, <Subject 1> glides calmly forward down the grand marble gallery of <Subject 2>, turning gracefully through a sunlit arched doorway at 3.2 s into an adjoining atrium. The camera floats effortlessly behind her with zero vertical bobbing or jitter, arcing fluidly from behind her left side to a smooth side-trailing angle as bright window reflections glide like liquid gold across the marble floor. Single continuous uncut take.
```

### 6. 甩镜 / 转场（#51–#60）（实测 8/10 通过）

#### #51 高速横甩揭示（Whip Pan Reveal）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：初版测试6秒跨双光区往返两甩走成硬切感（按红线改单光区单向甩一次可修）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a vigilant swordsman in dark indigo robes holding a sheathed katana inside a dimly lit ruined wooden shrine.
<Subject 2> is a masked assassin in black stealth gear armed with a gleaming short blade leaping through a broken wooden doorway.
<Subject 3> is an atmospheric ruined wooden shrine interior lit by a flickering floor bonfire and shafts of cold moonlight through shattered lattices.

【运镜与画面提示词（实测原文）】
A kinetic whip-pan reveal shot starting on <Subject 1> reacting to a sudden noise, whipping violently across the shrine with intense horizontal motion blur to lock onto <Subject 2> charging through the doorway of <Subject 3>.

Kinetic action thriller cinematography, 35mm film texture, dramatic firelight contrast, crisp optical motion blur during whip pan, real-time 1x speed.
[Shot 1] Single continuous whip-pan shot. At 0.0 s to 1.8 s, the camera holds a tense medium close-up on <Subject 1> beside the crackling fire inside <Subject 3>; at 1.2 s a sharp wooden crack echoes off-screen right, causing <Subject 1>'s eyes and head to snap sharply toward screen right as his thumb clicks the sword guard open. From 1.9 s to 2.4 s, the camera executes an explosive high-speed horizontal whip pan to the right, smearing the ruined wooden walls and glowing embers into horizontal streaks of motion blur. At 2.5 s, the whip pan brakes abruptly and locks sharply onto the broken wooden doorway across the room just as <Subject 2> bursts through the threshold in mid-air lunge, slashing downward with a gleaming short blade. From 2.6 s to 6.2 s, the camera rapidly whips back left from 4.0 s to 4.4 s to catch <Subject 1> already mid-draw, steel blades colliding in a shower of bright sparks beside the bonfire.
```

- 🔧 偏离原因：6 秒内跨亮暗两个光区来回横甩两次，模型容易把第二甩生成生硬切镜感。
- 🔧 修正改法：限定在同一光区单向甩一次，并明确写「single unidirectional whip pan with 0.6 s continuous horizontal motion blur smear, never whipping back」（参考 #52 单向纵甩实测无缝）。
#### #52 高速纵甩（Whip Tilt）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：单光区单向高速上甩（3.7s清晰纵向动感模糊），由仰望男子丝滑甩至屋顶弓手无硬切

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a vigilant scout in a dark brown leather coat standing on a sunlit ancient courtyard stone floor looking abruptly upward.
<Subject 2> is a lone hooded archer in grey cloak crouching high on the sunlit curved tiled roof ridge directly above the same courtyard.

【运镜与画面提示词（实测原文）】
A single unidirectional high-speed vertical whip-tilt shot inside one unified sunlit courtyard starting on <Subject 1> snapping his eyes upward, whipping violently straight up with vertical motion blur to lock sharply onto <Subject 2> on the rooftop above.

Kinetic action cinema photography, 35mm cinema lens, single unified bright late-afternoon sunlight across both courtyard and roofline, crisp optical vertical motion blur during whip tilt, clean traditional architecture with zero text or signs, real-time 1x speed.
[Shot 1] Single continuous unidirectional upward whip-tilt shot (one whip only, never whipping back down). From 0.0 s to 2.0 s, the camera holds a tense medium shot on <Subject 1> standing in the sunlit stone courtyard; at 1.6 s a single loose roof tile clatters down beside him and his head snaps sharply straight upward. From 2.1 s to 2.7 s (0.6 seconds), the camera executes ONE explosive continuous high-speed vertical whip-tilt straight upward along the sunlit timber facade, smearing wooden beams and eaves into crisp vertical motion-blur streaks. At 2.8 s, the whip brakes crisply and locks onto <Subject 2> crouching on the bright sunlit roof ridge drawing a wooden bow taut, holding steady through 6.2 s. Single continuous uncut take.
```

#### #53 遮挡擦镜转场（Wipe / Object Pass Transition）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：绿色电车高速擦镜遮挡不足1秒，同街景由金秋瞬间无缝转场为大雪冬日

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a vintage sunlit tramway street with warm golden autumn trees and stone buildings.
<Subject 2> is a sleek dark green vintage tram car gliding swiftly right-to-left close across the foreground lens for half a second to seamlessly wipe-reveal a crisp snowy winter scene of the exact same street.

【运镜与画面提示词（实测原文）】
A seamless object-pass wipe transition where the close foreground dark green tram of <Subject 2> sweeps briskly across the lens for 0.5 seconds, magically transforming the sunlit autumn boulevard of <Subject 1> into a snowfall winter boulevard.

Clever cinema magic-transition photography, 35mm lens on locked lateral track, clean historic street architecture with zero text, no destination boards, no shop signs anywhere, real-time 1x speed.
[Shot 1] Continuous single-take object-pass wipe transition (foreground wipe strictly under 0.6 seconds). From 0.0 s to 2.5 s, the camera glides gently rightward along the sunlit golden-autumn stone boulevard of <Subject 1> lined with amber trees and fallen yellow leaves. From 2.6 s to 3.1 s (strictly 0.5 seconds), the close out-of-focus dark green flank of <Subject 2> sweeps rapidly across the entire frame from right to left like a clean vertical wiper blade. As its trailing edge clears the lens at 3.2 s, the exact same stone street and trees are seamlessly transformed into a serene winter wonderland blanketed in fresh white snow with soft snowflakes drifting down through 6.2 s. Single continuous uncut take.
```

#### #54 穿框无缝转场（Frame-Through Transition）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：平滑穿过敞开木窗与飘动白纱，无缝飞出窗外衔接海崖海鸥全景

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a tall open wooden window frame in a cozy warmly lit coastal cottage looking straight out onto a dramatic turquoise ocean bay.
<Subject 2> is a wide sunlit cliffside turquoise ocean bay with white sea spray and soaring white seabirds.

【运镜与画面提示词（实测原文）】
A fluid frame-through push transition gliding cleanly straight out through the open wooden window frame of <Subject 1> directly into soaring flight over the turquoise coastal bay of <Subject 2>.

Seamless commercial cinema transition photography, 24mm wide lens, warm sunlit room opening into crisp dazzling coastal daylight, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous frame-through forward push shot (zero dark occlusion). At 0.0 s, the camera starts inside the bright cottage room looking straight through the wide-open window of <Subject 1>, with the sunlit ocean bay already vivid inside the window frame and sheer white curtains fluttering gently on both edges. From 0.3 s to 6.2 s, the camera accelerates smoothly straight forward; between 2.2 s and 2.7 s (0.5 seconds), the wooden window jambs sweep cleanly past the extreme frame edges without darkening the screen, emerging directly into exhilarating open-air forward flight high over the shimmering turquoise ocean bay of <Subject 2> as two white seabirds glide past. Single continuous uncut take.
```

#### #55 穿玻璃推进（Through-Glass Push）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由雨夜街头直穿挂满水珠的玻璃橱窗，顺滑进入暖光面包房近景

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a large crystal-clear rain-beaded storefront glass window of a warm cozy artisan bakery at dusk.
<Subject 2> is a smiling baker in a clean white apron dusting flour over warm golden sourdough loaves under glowing pendant lamps inside.

【运镜与画面提示词（实测原文）】
A magical continuous through-glass forward push gliding smoothly through the rain-beaded window of <Subject 1> directly into the warm golden interior around <Subject 2>.

Warm cinematic commercial photography, 35mm cinema lens, cool rainy blue dusk outside transitioning cleanly into rich golden indoor tungsten glow, completely clean glass and interior with zero text, no window lettering, no signboards anywhere, real-time 1x speed.
[Shot 1] Continuous through-glass forward push shot (zero dark occlusion). At 0.0 s, the camera starts outside on the rainy twilight sidewalk looking straight through the clear rain-streaked glass of <Subject 1> at <Subject 2> glowing warmly inside. From 0.3 s to 6.2 s, the camera glides steadily straight forward toward the glass; between 2.4 s and 2.8 s (0.4 seconds), the backlit raindrops and faint glass specular glints sweep softly out of focus across the lens as the camera passes seamlessly through the transparent glass plane into the crisp, warm, rain-free interior, gliding smoothly up to a rich medium shot of <Subject 2> lifting a steaming golden sourdough loaf from the wooden counter by 6.0 s. Single continuous uncut take.
```

#### #56 旋转翻滚转场（Barrel Roll Transition）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：沿未来感白色光廊前推并连续完成360度滚筒翻转（3.7s完全倒置后回正），极为丝滑

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a futuristic minimalist white architectural skybridge corridor lined with glowing pale cyan vertical light ribs.
<Subject 2> is a lone figure in a sleek dark tailored coat walking calmly down the exact center of the symmetrical luminous skybridge.

【运镜与画面提示词（实测原文）】
A hypnotic continuous forward-tracking barrel-roll shot rotating smoothly 360 degrees around the central optical lens axis while gliding straight down <Subject 1> toward <Subject 2>.

Sleek sci-fi cinema photography, 24mm ultra-wide lens mounted on motorized 360-degree roll head, crisp clean reflective white floor and luminous cyan strips, zero text, no symbols, no signage anywhere, real-time 1x speed.
[Shot 1] Continuous 360-degree optical barrel-roll push shot. At 0.0 s, the camera glides straight forward down the symmetrical center of <Subject 1> with upright floor below and <Subject 2> centered ahead. From 0.6 s to 5.4 s, while pushing steadily forward, the camera rolls smoothly and continuously 360 degrees clockwise around its center lens axis—passing 90 degrees sideways at 1.8 s, completely upside-down inverted ceiling-as-floor at 3.0 s, 270 degrees at 4.2 s, and rolling smoothly back to dead-level upright at 5.5 s—keeping <Subject 2> locked in the exact rotational center as the entire luminous architecture spins around the frame. Single continuous uncut take.
```

#### #57 动作顺势匹配切（Match-on-Action Move）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：单人白衣舞棍动作连贯无穿帮，但机位基本停在原地广角，未做出贴身顺势甩跟/匹配动势

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a lone martial artist in a crisp white linen kung-fu tunic and black sash practicing a sweeping spinning staff strike in a sunlit courtyard.
<Subject 2> is a bright sunlit traditional stone courtyard surrounded by bamboo stalks and fallen dry leaves.

【运镜与画面提示词（实测原文）】
A kinetic action-matched camera sweep riding the exact rotational momentum of solo <Subject 1>'s forceful wooden staff swing across <Subject 2>.

Crisp Hong Kong martial arts action cinema photography, 35mm cinema lens, bright natural sunlight, high-shutter clarity on swirling dust and leaves, zero text or banners, real-time 1x crisp action speed.
[Shot 1] Continuous action-matched camera momentum shot. At 0.0 s to 1.8 s, <Subject 1> plants his stance in medium shot and coils back to his left; at 1.9 s he explodes into a blazing horizontal spinning strike sweeping his single wooden staff powerfully from screen left to screen right. At the exact millisecond of the strike, the camera whips smoothly in sync with the staff's arc—pushing inward and gliding briskly right on the exact momentum of the spinning weapon—catching swirling golden leaves lifted by the wind of the strike at 3.5 s and snapping crisply to a rock-solid heroic low stance hold at 5.2 s as <Subject 1> plants the staff butt hard onto the stone floor. Single continuous uncut take.
```

- 🔧 偏离原因：单人动作连贯无穿帮，但机位停在原地广角观察，没有贴身顺着动作势能甩跟。
- 🔧 修正改法：去掉广角全景词，改用「tight 50mm dynamic camera following the weapon/body arc closely into a matching kinetic push-in」。
#### #58 暗部遮挡入画（Dark-Foreground Reveal）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：暗木书架遮挡压在1秒内迅速右移出画，顺滑揭示日光复式古典图书馆与绿罩台灯

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is the vertical edge of a shadowed dark timber doorpost occupying only the left side of the opening frame for under 0.7 seconds.
<Subject 2> is a breathtaking golden sunlit grand library hall with towering mahogany bookshelves, brass reading lamps, and diagonal sunbeams.

【运镜与画面提示词（实测原文）】
A crisp cinema dark-foreground reveal gliding swiftly right off the shadowed doorpost of <Subject 1> within the first 0.7 seconds to unveil the glowing sunlit grand library of <Subject 2>.

Classic prestige cinema reveal photography, 32mm cinema lens, dramatic contrast from shadowed door edge into glowing sunlit timber interior, clean book spines with zero readable text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous lateral dark-foreground reveal (strictly keeping foreground occlusion under 0.7 seconds). At 0.0 s, the shadowed dark wooden doorframe of <Subject 1> fills only the left half of frame while warm golden light already glows clearly on the right half. From 0.0 s to 0.7 s, the camera glides briskly to the right on a smooth dolly track so the dark edge clears completely off screen left by 0.7 s—never holding a full black screen. From 0.8 s to 6.2 s, the camera continues its graceful lateral glide across the majestic sunlit library of <Subject 2>, revealing towering arched wooden galleries, glowing green-glass brass desk lamps, and shimmering diagonal shafts of sunlit dust. Single continuous uncut take.
```

#### #59 疾速推入黑场（Crash-In Blackout）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：沿暮色石桥加速直推向黑衣背影，末秒顺滑推入纯黑剪影完成收尾黑场转场

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary figure in a heavy matte black wool trench coat standing facing away from camera at the end of a mist-filled twilight stone bridge.
<Subject 2> is an atmospheric historic stone bridge lit by warm distant amber streetlamps glowing through cool evening mist.

【运镜与画面提示词（实测原文）】
A purposeful accelerating push-in shot gliding down the misty bridge of <Subject 2> and accelerating cleanly into the back of <Subject 1>'s black wool coat in the final half-second for a natural chapter blackout.

Moody thriller chapter-ending cinema photography, 35mm cinema lens, atmospheric blue-hour mist and warm lamp glow, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous accelerating push-in to clean final-half-second blackout (blackout strictly under 0.6 seconds at end). From 0.0 s to 4.2 s, the camera glides steadily forward along the misty stone bridge of <Subject 2> toward <Subject 1> standing motionless ahead in silhouette. From 4.3 s to 5.6 s, the camera accelerates smoothly and decisively straight toward the center of his dark matte wool shoulders, closing tightly until the dark fabric sweeps smoothly over the entire lens at 5.7 s, ending cleanly in pure matte black from 5.7 s to 6.2 s (0.5 seconds). Single continuous uncut take.
```

#### #60 360° 甩镜回正（Whip-Orbit Snap）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：竹林白衣女侠单向高速甩环360度并回正拔剑展势，绿竹动感模糊强烈且服装零漂移

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solo female swordswoman in a vivid white-and-navy martial arts robe holding a single sheathed katana in a sunlit bamboo forest clearing.
<Subject 2> is a sunlit emerald bamboo forest clearing with golden sun shafts filtering evenly through tall green stalks.

【运镜与画面提示词（实测原文）】
A stylish high-velocity unidirectional whip-orbit snap shot revolving rapidly in one smooth blurred half-circle around solo <Subject 1> inside <Subject 2>, snapping razor-sharp to a dead stop at the exact instant she draws her steel blade.

Stylized wuxia action cinema photography, 35mm cinema lens, unified crisp afternoon sunlight across the entire clearing, clean optical motion blur during the rapid whip-arc, zero text or signs, real-time 1x speed.
[Shot 1] Continuous unidirectional whip-orbit snap shot (single unified light zone, single directional whip-arc). From 0.0 s to 1.8 s, solo <Subject 1> stands calm and centered in medium shot inside the sunlit bamboo clearing, left thumb resting on her single sword guard. From 1.9 s to 2.6 s (0.7 seconds), the camera explodes into ONE rapid clockwise orbital whip-arc sweeping 180 degrees around her, smearing the vertical green bamboo stalks into crisp directional motion streaks. At 2.7 s, the camera snaps to a rock-solid dead stop facing her front-on at the exact instant she flashes her steel katana free in a brilliant horizontal silver glint, holding her fierce poised blade stance crystal-sharp through 6.2 s as sunlit bamboo leaves drift gently past. Single continuous uncut take.
```

### 7. 光学变焦（#61–#70）（实测 10/10 通过）

#### #61 希区柯克变焦（Dolly Zoom (Vertigo Effect)）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：主角头肩占比居中锁死、身后对称红柱灯笼长廊剧烈拉伸变形，教科书级眩晕效果

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- 场景建议：a long, narrow, symmetrical dimly lit corridor lined with repeating pillars and hanging warm lanterns stretching deep into the background（可换成你的纵深长廊场景）

【运镜与画面提示词（实测原文）】
A classic optical Dolly Zoom (Vertigo effect) shot keeping [你的主角] at identical size in the center of the frame while the long symmetrical corridor of a long, narrow, symmetrical dimly lit corridor lined with repeating pillars and hanging warm lanterns stretching deep into the background（可换成你的纵深长廊场景） stretches and warps dramatically behind her.

Classic psychological thriller cinema photography, sharp optical perspective distortion, warm lantern pools along a deep vanishing-point hallway, real-time 1x natural speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: continuous Dolly Zoom (simultaneous physical dolly-back and optical telephoto zoom-in) centered on [你的主角]. At 0.0 s, [你的主角] stands frozen in the center of the long corridor of a long, narrow, symmetrical dimly lit corridor lined with repeating pillars and hanging warm lanterns stretching deep into the background（可换成你的纵深长廊场景） in a medium close-up, looking ahead with widening startled eyes. From 0.4 s to 5.4 s, the camera physically dollies steadily backward while simultaneously zooming optically inward at the exact matching rate: [你的主角]'s head and shoulders remain locked at the exact same scale and position in the center of the frame, while the repeating red columns, wooden beams, and glowing lanterns of a long, narrow, symmetrical dimly lit corridor lined with repeating pillars and hanging warm lanterns stretching deep into the background（可换成你的纵深长廊场景） behind her visibly compress, rush forward, and loom dramatically closer in disorienting vertigo perspective. Her chest rises slightly in a quiet sharp intake of breath as the hallway geometry shifts around her stationary figure. Single continuous uncut take.
```

#### #62 急推变焦（Crash Zoom / Snap Zoom）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：前3.3s稳住中景随后瞬间急推变焦至主角双眸大特写，干脆利落零漂移

```text
【通用替换说明】
- [你的主角]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A classic retro Shaw-Brothers optical crash-zoom shot snapping instantaneously from a full wide establishing framing straight into an extreme close-up of [你的主角]'s intense narrowed eyes.

Classic retro cinema zoom-lens photography, locked tripod camera position using pure optical zoom ring snap (no physical dolly move), crisp natural film grain, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: locked wide shot followed by one lightning-fast optical snap zoom-in. From 0.0 s to 1.8 s, the tripod camera holds a crisp wide shot of [你的主角] standing alone in [你的场景]. At 1.9 s, [你的主角]'s brow furrows sharply; from 2.0 s to 2.5 s (0.5 seconds), the lens executes an instantaneous rapid optical crash zoom straight from wide 24mm to tight 200mm telephoto, snapping directly onto an intense extreme close-up of his narrowed eyes and furrowed brow with shallow telephoto background blur, holding rock-steady in dramatic silence through 5.6 s. Single continuous uncut take.
```

#### #63 缓慢光学拉远（Slow Optical Zoom Out）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由窗边下棋男子近景平稳光学拉远，逐步展现空荡木质长厅的孤寂纵深

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary chess player in a dark tweed jacket sitting motionless beside a tall rain-streaked window in an empty vintage wood-paneled café.
<Subject 2> is a quiet 1970s European wood-paneled hall with rows of empty marble-top tables and soft overcast afternoon window light.

【运镜与画面提示词（实测原文）】
A stately, coolly detached 1970s slow optical zoom-out shot from a locked tripod position, smoothly widening the focal length from a tight shot of <Subject 1> out to reveal the vast empty symmetry of <Subject 2>.

Classic 1970s Kubrick/auteur cinema zoom photography, locked tripod position using pure optical zoom-out (zero physical camera movement, pure field-of-view widening), rich 35mm film grain, clean interior with zero text or wall signs, real-time 1x speed.
[Shot 1] Continuous steady slow optical zoom-out from a completely stationary tripod. At 0.0 s, the telephoto lens begins tightly framed on <Subject 1>'s profile resting his chin thoughtfully over a wooden chessboard beside the rainy window. From 0.3 s to 6.2 s, the zoom ring glides imperceptibly slowly wider from telephoto to wide-angle with zero physical parallax shift, steadily pulling the entire frame outward to reveal row after row of empty dark wood chairs and pale marble tables stretching across <Subject 2>, leaving <Subject 1> coolly isolated in quiet geometric stillness by 6.2 s. Single continuous uncut take.
```

#### #64 前景移后景变焦（Rack Focus (Fore-to-Back)）｜✅ 实测通过｜📷 建议挂参考图（图生视频 / 参考图锁人物与场景）

- 实测表现：焦点由前景清晰青玉佩丝滑移至后景后景主角，景深虚化过渡教科书级

```text
【通用替换说明】
- [你的前景道具（如挂饰/杯子/花枝）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的主角（后景右侧）]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观
- [你的场景]：替换为你自己的人物/场景描述，并上传对应参考图锁定外观

【运镜与画面提示词（实测原文）】
A crisp cinematic foreground-to-background rack focus shifting shallow focus smoothly from the sharp foreground object of [你的前景道具（如挂饰/杯子/花枝）] back to reveal [你的主角（后景右侧）] watching quietly in [你的场景].

Masterful shallow-depth-of-field cinema photography, 85mm f/1.4 prime lens on locked tripod, warm golden late-afternoon sunlight, real-time 1x speed. All left/right directions are from the viewer's perspective.
[Shot 1] Camera timeline: locked camera with one crisp deliberate optical rack focus from foreground to background. From 0.0 s to 2.0 s, razor-sharp focus locks tightly on the foreground object of [你的前景道具（如挂饰/杯子/花枝）] swaying slightly in close screen-left foreground, while [你的主角（后景右侧）] standing across the background on screen right is rendered in dreamy creamy bokeh blur. From 2.1 s to 3.4 s, the focus ring pulls smoothly and decisively rearward: [你的前景道具（如挂饰/杯子/花枝）] melts softly into foreground bokeh while [你的主角（后景右侧）]'s poised face and calm watchful eyes snap into razor-sharp focus, holding cleanly through 5.6 s. Single continuous uncut take.
```

#### #65 后景移前景变焦（Rack Focus (Back-to-Fore)）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：焦点由后景斟茶双手顺滑拉回前景石盘短剑，前后景焦外虚实分明

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a calm nobleman in a dark charcoal silk robe pouring hot tea at a sunlit wooden table in the mid-background on screen left.
<Subject 2> is the gleaming silver tip of an unsheathed steel dagger resting quietly on a dark lacquer tray in the extreme close right foreground.

【运镜与画面提示词（实测原文）】
A suspenseful background-to-foreground rack focus shifting shallow focus sharply from peaceful <Subject 1> pouring tea in the background straight forward onto the gleaming steel dagger blade of <Subject 2> in close foreground.

Suspenseful thriller cinema photography, 85mm f/1.4 shallow depth of field on locked tripod, dramatic warm sunlit window beam catching cold steel edge, clean surfaces with zero text or markings, real-time 1x speed.
[Shot 1] Locked camera with one decisive optical rack focus from background to close foreground. From 0.0 s to 2.4 s, focus holds razor-sharp on <Subject 1> serenely pouring steaming amber tea into a porcelain cup in the mid-background left, while <Subject 2> in the extreme lower-right foreground sits as a soft dark blurred silhouette. From 2.5 s to 3.7 s, the focus pulls crisply and swiftly forward: <Subject 1> dissolves into soft warm background bokeh while the razor-sharp gleaming steel dagger edge and carved hilt of <Subject 2> snap instantaneously into piercing metallic focus catching a bright glint of light, holding ominous stillness through 6.2 s. Single continuous uncut take.
```

#### #66 荷兰斜角推进（Dutch Angle Tilt Push）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：25度倾斜地平线稳定锁死，沿青绿荧光隧道压迫感前推逼近黑衣人

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an uneasy man in a rumpled dark wool coat standing tense and motionless in the center of a long concrete subterranean hallway.
<Subject 2> is an eerie empty underground brutalist concrete corridor lit by cold flickering pale green-white ceiling lamps with diagonal wet floor reflections.

【运镜与画面提示词（实测原文）】
An unsettling Dutch-angle push-in shot with the horizon tilted dramatically 22 degrees sideways while gliding relentlessly forward down <Subject 2> toward <Subject 1>.

Psychological thriller cinema photography, 24mm wide lens locked at a dramatic 22-degree canted Dutch-angle horizon tilt, moody cold teal-and-amber shadows, completely clean bare concrete walls with no text, no numbers, no exit signs anywhere, real-time 1x speed.
[Shot 1] Continuous Dutch-angle forward push-in shot. From 0.0 s to 6.2 s, the entire frame stays sharply tilted 22 degrees clockwise so the walls, ceiling lights, and corridor floor slant steeply across the screen in disorienting imbalance. The camera glides steadily and relentlessly forward along the tilted axis toward <Subject 1>, tightening from wide full-body shot at 0.0 s to an oppressive uneasy medium close-up at 6.0 s while overhead lights subtly hum and flicker, amplifying claustrophobic paranoia. Single continuous uncut take.
```

#### #67 超广角贴脸推（Wide-Angle Close Push）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：超广角畸变贴脸持续推进至海崖喘息跑者眉眼，张力与镜头畸变精准到位

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an exhausted marathon runner in a sweat-dampened dark athletic singlet standing panting on a dramatic overcast coastal cliffside.
<Subject 2> is a sweeping windblown stormy ocean cliff horizon stretching dramatically behind him with fast-moving dramatic clouds.

【运镜与画面提示词（实测原文）】
An intense 16mm ultra-wide-angle close push-in gliding dramatically right up close to <Subject 1>'s face so exaggerated wide-angle perspective bends the stormy horizon of <Subject 2> behind him.

Stylized dramatic sports cinema photography, 16mm ultra-wide-angle cinema prime lens creating bold close-up perspective curvature, crisp overcast stormy daylight, clean athletic wear with zero logos or text anywhere, real-time 1x speed.
[Shot 1] Continuous ultra-wide 16mm close push-in shot. At 0.0 s, the ultra-wide camera begins at chest-up medium shot of <Subject 1> staring intently ahead with wind whipping his damp hair against the vast curving coastal cliffs of <Subject 2>. From 0.3 s to 5.8 s, the 16mm lens glides smoothly and aggressively straight forward right up to inches from his face, exaggerating facial presence and pushing the dramatic stormy sky and ocean cliffs far back in striking wide-angle spatial compression while his intense eyes lock ahead in raw resolve. Single continuous uncut take.
```

#### #68 长焦压缩横移（Telephoto Compression Track）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：超长焦巨大满月贴近剪影人物平行横移，前景松树剪影视差明显，空间压缩感极强

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary traveler in a dark charcoal overcoat walking calmly in strict 90-degree side profile from screen left to screen right along an elevated stone ridge walkway.
<Subject 2> is an enormous luminous golden full moon hanging low directly behind him over distant dark silhouetted pine ridges.

【运镜与画面提示词（实测原文）】
A breathtaking 200mm telephoto compression lateral track gliding smoothly beside <Subject 1> in side profile so the colossal golden full moon of <Subject 2> appears magically huge and pressed close behind his silhouette.

Poetic widescreen cinema photography, 200mm long telephoto lens creating extreme spatial depth compression and shallow background bokeh, rich amber moonrise glow against deep twilight indigo sky, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous 200mm telephoto compression lateral tracking shot. From 0.0 s to 6.2 s, <Subject 1> walks calmly from screen left to screen right in strict 90-degree side profile across the elevated stone path. Filmed from far away through a 200mm telephoto lens gliding steadily rightward in sync with his pace, the colossal glowing golden moon of <Subject 2> looms impossibly large right behind his shoulders, while soft dark foreground pine branches drift occasionally across the bottom corner and distant silhouetted mountain ridges slide smoothly across the luminous lunar disc. Single continuous uncut take.
```

#### #69 微距极近推镜（Macro Extreme Push-In）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：极微距持续推进竹叶露珠直至折射晨光填满画面，焦平面平滑无闪烁

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a single glistening crystal-clear morning dewdrop balanced delicately on the emerald tip of a fresh green bamboo leaf.
<Subject 2> is a softly glowing sunlit morning bamboo grove rendered in luminous golden-green circular bokeh.

【运镜与画面提示词（实测原文）】
A razor-sharp extreme macro push-in gliding millimeters closer toward the glistening dewdrop of <Subject 1> until the sunlit emerald forest of <Subject 2> refracts upside-down inside the water bead.

Ultra-high-resolution nature commercial macro photography, 100mm macro cinema lens at razor-thin depth of field, warm golden sunrise backlight, crystal-clear specular refraction, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous extreme macro forward push-in. At 0.0 s, the macro lens frames the delicate green tip of the bamboo leaf holding the shimmering dewdrop of <Subject 1> against glowing golden-green sunrise bokeh. From 0.2 s to 6.0 s, the motorized macro rail pushes smoothly and steadily millimeter-by-millimeter straight toward the crystal water sphere, revealing microscopic leaf veins, prismatic golden light glints, and the inverted sunlit forest refracted inside the trembling drop as it swells slightly toward the bottom tip without falling. Single continuous uncut take.
```

#### #70 失焦渐清入画（Defocus-to-Sharp Reveal）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由全屏梦幻虚焦光斑丝滑合焦至樱花丛中人物清晰笑颜，过渡自然

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a young woman in a pale ivory linen dress standing in a blooming sunlit cherry blossom orchard looking gently toward camera with a serene smile.
<Subject 2> is a luminous spring cherry blossom grove glowing with golden afternoon backlight and softly drifting pink petals.

【运镜与画面提示词（实测原文）】
A dreamy defocus-to-sharp optical focus reveal starting on shimmering abstract golden-pink bokeh circles and smoothly racking into razor-sharp focus on <Subject 1>'s radiant eyes amidst <Subject 2>.

Romantic spring cinema photography, 85mm f/1.2 vintage cinema prime lens on locked tripod, luminous golden backlit bokeh circles, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous defocus-to-sharp focus pull reveal. From 0.0 s to 1.4 s, the entire frame begins completely out of focus as an ethereal painterly wash of glowing warm golden and soft pink circular bokeh orbs drifting gently in spring light (bright and luminous, zero black screen). From 1.5 s to 4.2 s, the focus ring smoothly and continuously racks into crisp clarity: soft glowing silhouettes coalesce into drifting cherry petals and finally snap into razor-sharp focus at 4.3 s on <Subject 1>'s bright warm eyes and gentle smile bathed in golden rim light, holding peacefully through 6.2 s as petals float past. Single continuous uncut take.
```

## 第三大类：高概念炫技（30 招｜实测 27/30 通过）

前 3 秒留人和短视频刷屏王牌：主观视角（10/10 全部通过）、无人机航拍、特种与特效运镜。

### 8. 主观视角（#71–#80）（实测 10/10 通过）

#### #71 第一人称走路主观（First-Person Walking POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：第一人称走近木栅栏、单手推开柴门（遮挡不足1秒）顺步踏入苔藓禅院石径

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a first-person human-eye-level walking perspective pushing open a weathered wooden garden gate and stepping into a sunlit Kyoto moss temple garden.
<Subject 2> is a serene lush green moss garden with stepping stones, red maple branches, stone lanterns, and a tranquil timber veranda.

【运镜与画面提示词（实测原文）】
An authentic first-person walking POV shot with natural eye-level step bob as a hand pushes open the wooden gate of <Subject 1> and walks forward along the stepping stones of <Subject 2>.

Authentic immersive first-person POV cinema photography, 24mm human-eye-level lens with organic gentle walking footstep bounce, crisp dappled morning sunlight, clean garden with zero text or wooden signs anywhere, real-time 1x walking speed.
[Shot 1] Continuous first-person walking POV shot. At 0.0 s, the viewer's own right hand enters lower-right frame and smoothly pushes open a slatted rustic wooden gate (zero dark occlusion, sunlit moss garden already visible through the wide slats). From 1.2 s to 6.2 s, the camera steps forward through the open gateway with authentic subtle human footstep cadence, looking gently left toward a mossy stone lantern at 3.0 s and back ahead along curved wet stepping stones winding beneath glowing red maple leaves toward the quiet wooden veranda. Single continuous uncut take.
```

#### #72 第一人称冲刺主观（First-Person Sprint POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：第一人称高速穿林冲刺，双臂摆动与跨越倒木动态自然，速度感极强

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an urgent first-person sprinting runner perspective bolting rapidly through a dense misty pine forest at dawn.
<Subject 2> is a rugged pine-needle forest trail lined with mossy boulders, fallen birch logs, low fern fronds, and shafts of cool silver morning mist.

【运镜与画面提示词（实测原文）】
A visceral first-person sprint POV rushing at breakneck speed down the misty forest trail of <Subject 2> with intense rhythmic stride bounce, dodging mossy trunks and leaping a fallen log.

Visceral handheld first-person action cinema photography, 20mm ultra-wide POV lens with energetic running vertical bounce and dynamic roll turns, cool misty blue-green forest dawn light, zero text or signs, real-time 1x sprint speed.
[Shot 1] Continuous visceral first-person sprinting POV shot. From 0.0 s to 6.2 s, the eye-level camera bolts furiously forward down the narrow mossy trail of <Subject 2> with rapid energetic step bounce and frantic momentum. At 1.8 s, the runner swerves sharply right past a towering mossy pine trunk as fern fronds whip past the lower corners; at 3.4 s, the camera surges upward and arcs cleanly over a thick fallen birch log with brief airborne lift before landing hard at 4.0 s and accelerating even faster through swirling morning mist toward a bright sunlit forest clearing ahead. Single continuous uncut take.
```

#### #73 胸挂绑定机位（SnorriCam (Chest-Rig Lock)）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：胸挂死锁慌张人物面部，背景街道剧烈晃动旋转，沉浸窒息感极强

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a panicked young woman in a weathered beige trench coat with windblown dark hair running desperately through a crowded night street.
<Subject 2> is a bustling neon-lit downtown street at night filled with blurred passersby, glowing storefront signs, headlights, and wet asphalt.

【运镜与画面提示词（实测原文）】
A classic SnorriCam chest-mounted camera shot rigidly locked to <Subject 1>'s torso so her face stays centered and fixed in frame while the neon night street of <Subject 2> violently swings and rushes past behind her.

Gritty handheld thriller cinematography, 24mm wide-angle SnorriCam rig bolted directly to the actor's chest pointing back at her face, vibrant bokeh neon lights, real-time 1x speed.
[Shot 1] Continuous SnorriCam chest-rig tracking shot. From 0.0 s to 6.2 s, the camera is physically rigged to <Subject 1>'s chest facing her head and shoulders in tight medium close-up: her torso and head remain rigidly centered in the exact middle of the frame while her coat collar bounces slightly with each running stride. Every step and frantic shoulder twist causes the entire background of <Subject 2>—glowing red and cyan shop signs, rushing pedestrians, and car headlights—to pitch, roll, and whip rapidly backward around her stationary center silhouette. At 2.2 s, she glances frantically over her left shoulder while continuing to sprint forward, neon reflections sweeping across her flushed face. At 4.4 s, she weaves sharply through two blurred bystanders as the horizon tilts steeply with her turning torso, creating an intense claustrophobic rush.
```

#### #74 低头手部操作主观（Hands-Down POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：俯拍第一人称双手揭盖、紫砂壶注水与举杯动作连贯自然，手指无畸变

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a pair of skilled artisan hands seen from directly above in first-person looking-down POV pouring hot water from a clay kyusu teapot into a handmade celadon teacup.
<Subject 2> is a warm sunlit dark cedar tea tray arranged with unlabelled ceramic tea caddy, bamboo whisk, and rising delicate white steam.

【运镜与画面提示词（实测原文）】
A tactile first-person hands-down POV looking straight down at the artisan hands of <Subject 1> gracefully lifting the clay teapot and pouring steaming golden tea into the celadon cup on <Subject 2>.

Soothing tactile first-person craft cinema photography, 35mm lens angled steeply downward from the tea master's exact eye position, warm golden morning window side light, clean artisanal surfaces with zero text or characters anywhere, real-time 1x speed.
[Shot 1] Continuous first-person hands-down POV shot. At 0.0 s, looking straight down from eye position over the warm cedar tray of <Subject 2>, the right hand rests gently on the clay teapot handle while the left steadies its lid. From 0.8 s to 4.4 s, the hands lift the dark clay pot smoothly and pour a steady shimmering arc of golden-amber tea into the handmade celadon cup below as delicate white steam ribbons curl upward toward the lens. At 4.8 s, the right hand sets the teapot softly back onto the cedar tray while the left hand lifts the warm steaming teacup toward the viewer through 6.2 s. Single continuous uncut take.
```

#### #75 兵器/道具绑定机位（Weapon-Mounted Camera）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：机位死锁剑锋跟随武者挥剑凌空180度翻转再回正立剑，世界随刃旋转极炸裂

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a gleaming forged steel katana blade with a camera rigidly bolted onto the flat of the steel pointing straight back toward the determined solo swordsman gripping the hilt.
<Subject 2> is a misty sunlit bamboo courtyard where severed green bamboo stalks and golden leaves fly across the bright background.

【运镜与画面提示词（实测原文）】
A breathtaking weapon-mounted camera shot rigidly locked onto the steel sword blade of <Subject 1> so the steel stays fixed in lower frame while the swordsman and sunlit courtyard of <Subject 2> whip wildly around each decisive slash.

Ultra-kinetic action cinema prop-rig photography, 18mm ultra-wide lens rigidly bolted directly onto the moving sword blade looking back down the blade edge at the wielder, crisp bright afternoon sunlight, zero text or signs, real-time 1x speed.
[Shot 1] Continuous weapon-mounted prop-rig shot. From 0.0 s to 6.2 s, the gleaming forged steel blade of <Subject 1> stays welded rigidly in the lower foreground pointing back toward the solo dark-robed swordsman's fierce focused face and gripping hands. At 1.4 s, he raises the blade high overhead—tilting the entire sunlit sky and bamboo canopy dramatically upside-down behind him—then at 2.2 s slashes powerfully diagonally downward in a blistering sweeping arc that whips the sunlit courtyard and exploding golden leaves across the frame at furious velocity before snapping cleanly to a rock-solid low guard stance at 4.8 s with steel ringing sharp in sunlight. Single continuous uncut take.
```

#### #76 车轮贴地附着机位（Wheel-Mount Low Rig）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：吸盘机位死贴跑车前轮与地面，暮色盘山公路黄线高速向后飞掠

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is the gleaming gloss-black front fender and rapidly spinning dark alloy wheel of a sports car seen from a camera rigidly bolted low onto the side rocker panel inches above the road.
<Subject 2> is a sweeping rain-glistening twilight mountain tunnel and canyon road with warm amber overhead light bars reflecting across wet dark asphalt.

【运镜与画面提示词（实测原文）】
An exhilarating low wheel-mounted car-rig shot bolted inches off the wet asphalt beside the spinning front tire of <Subject 1>, streaking rapidly down the glowing twilight canyon road of <Subject 2>.

Adrenaline automotive cinema rig photography, 20mm ultra-wide lens hard-mounted to the lower door sill 15 centimeters off asphalt, vibrant amber-and-blue twilight reflections, completely clean car body and road with zero text, no license plates, no road signs anywhere, real-time 1x high-speed driving.
[Shot 1] Continuous hard-mounted wheel-level car-rig shot. From 0.0 s to 6.2 s, the sculpted gloss-black fender and spinning front tire of <Subject 1> stay rigidly anchored on the right third of frame with slight authentic suspension compression vibration. Inches below, the rain-slicked dark asphalt and white painted lane edge rocket backward at blistering speed throwing fine mist spray, while the vehicle carves smoothly into a sweeping banked mountain curve at 3.0 s as warm golden tunnel lights streak across the wet lacquer fender in liquid reflections. Single continuous uncut take.
```

#### #77 门缝/门洞窥视视角（Peephole / Doorway POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：透过深暗门缝缓慢推开偷窥暖光书房内翻箱人物，窥视压迫感与构图准确

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a slightly ajar dark carved wooden door leaving a clear bright vertical gap down the center half of the frame.
<Subject 2> is a warmly sunlit study room visible through the doorway gap where a lone figure in a dark navy coat unlocks a brass strongbox on a wooden table.

【运镜与画面提示词（实测原文）】
A suspenseful doorway-gap voyeuristic POV shot peeking silently from a shadowed hallway through the ajar wooden door of <Subject 1> into the brightly lit room of <Subject 2>.

Hitchcockian thriller framing photography, 50mm lens with subtle handheld watcher breathing poise, stark chiaroscuro contrast between dark foreground doorway framing edges and bright warm sunlit room center (center always bright and clearly visible from 0.0 s, zero full-screen black), zero text or labels anywhere, real-time 1x speed.
[Shot 1] Continuous suspenseful ajar-doorway POV shot. From 0.0 s to 6.2 s, the shadowed edge of the wooden door and jamb of <Subject 1> frame the outer left and right thirds of the screen while the bright sunlit study of <Subject 2> shines clearly down the wide open center gap from frame one. As the unseen observer subtly leans an inch closer between 1.5 s and 4.5 s, the bright view widens slightly to catch the figure in the navy coat unlatching a gleaming brass strongbox, lifting out a wrapped silk bundle, and suddenly pausing at 5.2 s to glance sharply toward the doorway crack. Single continuous uncut take.
```

#### #78 仰卧抬头主观视角（Ground-Up Awakening POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由仰望红杉林梢旋转抬头起身，平滑落至丁达尔晨光林间小径平视视角

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a first-person awakening perspective starting flat on the forest floor looking straight up at towering sunlit redwood treetops and slowly swaying upright to a standing horizon.
<Subject 2> is a majestic golden-lit redwood forest clearing with towering ancient trunks, drifting pollen motes, and lush green ferns.

【运镜与画面提示词（实测原文）】
An immersive ground-up awakening POV starting supine on the mossy floor staring straight up at the golden tree canopy of <Subject 2>, then groggily pushing up and tilting smoothly down to level eye-height horizon.

Immersive cinematic first-person POV photography, 24mm wide lens with organic unsteady human recovery motion, warm radiant morning sunbeams piercing tall redwoods, zero text or signs, real-time 1x speed.
[Shot 1] Continuous ground-up awakening POV shot (bright sunlit sky visible from 0.0 s, zero black screen). From 0.0 s to 1.4 s, the camera lies flat on its back looking straight upward at towering swaying golden-lit redwood crowns and sparkling floating pollen against bright morning sky. From 1.5 s to 4.4 s, the perspective tilts slightly sideways with groggy effort as a hand briefly steadies against a mossy fern edge in lower-right corner, pushing unsteadily upward while the camera pitches smoothly downward from sky to horizontal eye-level. By 5.0 s to 6.2 s, the horizon settles level revealing the breathtaking sunlit redwood forest path stretching ahead. Single continuous uncut take.
```

#### #79 翻越障碍跑酷主观（Parkour Vault POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：第一人称屋顶助跑、双手撑矮墙腾空俯瞰巷道并稳落对面天台，临场感拉满

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an adrenaline first-person parkour runner perspective sprinting across a sunlit Mediterranean stone rooftop, planting both hands firmly on a low whitewashed parapet wall, and vaulting cleanly across onto the adjacent sunlit terrace.
<Subject 2> is a vibrant cascade of sunlit whitewashed Mediterranean coastal rooftops overlooking deep sparkling blue sea under clear afternoon sky.

【运镜与画面提示词（实测原文）】
An exhilarating first-person parkour vault POV charging across sunlit rooftop tiles, pitching briefly down as hands slap the stone parapet of <Subject 1>, and soaring across the gap onto the neighboring roof of <Subject 2>.

Dynamic action-cam first-person parkour cinema photography, 18mm ultra-wide lens at human eye height, crisp bright sunlit Mediterranean coast, completely clean stone rooftops with zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous exhilarating first-person parkour vault POV shot. From 0.0 s to 1.8 s, the wide eye-level camera sprints rapidly forward across sunlit flat rooftop stones toward a waist-high whitewashed parapet overlooking a narrow sunlit gap. At 2.0 s, the camera dips smoothly forward as both athletic hands enter lower frame and slap firmly onto the sunlit stone ledge; from 2.2 s to 3.4 s, the view vaults smoothly upward and airborne over the wall with brief thrilling downward glimpse of the sunlit gap and sparkling blue sea beyond. At 3.6 s, the camera lands with an energetic springy shock-absorb onto the next stone rooftop and keeps sprinting cleanly forward through 6.2 s. Single continuous uncut take.
```

#### #80 驾驶舱第一视角（Cockpit / Dashboard POV）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：驾驶舱方向盘仪表盘稳锁前景，高速穿过霓虹光环隧道冲入夜空高速路

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is the sleek dark leather steering wheel and minimalist glowing amber-lit dashboard silhouette of a classic grand-touring coupe seen from the driver's exact eye-level POV.
<Subject 2> is a dramatic rain-slicked futuristic glass-and-concrete coastal expressway tunnel at night illuminated by rhythmic repeating overhead cyan and amber light arches.

【运镜与画面提示词（实测原文）】
An immersive driver's-seat cockpit POV looking straight past the leather steering wheel of <Subject 1> through the rain-beaded windshield as glowing light arches of <Subject 2> streak rapidly overhead.

Sleek night-driving neo-noir cinema photography, 24mm wide lens from driver's eye level inside the cabin, crisp wet windshield light flares, completely clean tunnel walls and minimalist dashboard with zero text, no numbers, no road signs, no letters anywhere, real-time 1x speed.
[Shot 1] Continuous driver's cockpit first-person POV shot. From 0.0 s to 6.2 s, the driver's dark gloved hands grip the leather steering wheel of <Subject 1> smoothly in the lower foreground while the vehicle rockets forward through the sweeping wet tunnel of <Subject 2>. Repeating overhead cyan and warm amber geometric light bars accelerate relentlessly toward and over the top of the windshield, casting shifting neon streaks across the hood and steering wheel as the driver gently steers right into a glowing curving tunnel exit at 4.4 s revealing shimmering night city lights across dark water ahead. Single continuous uncut take.
```

### 9. 无人机航拍（#81–#90）（实测 9/10 通过）

#### #81 FPV穿越机高速俯冲（FPV High-Speed Cliff Dive）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：贴雪崖绝壁倾斜极速俯冲直落绿谷，FPV速度感与空间纵深顶级

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a dramatic snow-dusted alpine mountain ridge dropping vertically down a jagged black granite cliff face toward a turquoise glacial lake and dark evergreen pine forest far below in crisp morning sunlight.

【运镜与画面提示词（实测原文）】
An exhilarating first-person FPV racing drone shot skimming over the snowy ridge of <Subject 1>, pitching sharply nose-down into a near-vertical high-speed cliff dive, and pulling out low over the turquoise glacial lake.

Authentic wide-angle FPV action drone cinematography, crisp 16mm ultra-wide lens perspective, bright golden-hour alpine sunlight, sparkling windblown snow powder, real-time 1x high-speed flight.
[Shot 1] Continuous single-take first-person FPV drone dive. At 0.0 s to 1.4 s, the FPV camera skims rapidly inches above a razor-sharp snowy mountain ridge of <Subject 1>, kicking up fine sunlit snow mist as the horizon banks smoothly 20 degrees right. At 1.5 s, the drone crests the precipice edge and pitches steeply 80 degrees nose-down into an exhilarating near-vertical mountain dive straight down the towering jagged granite cliff wall. From 1.8 s to 4.4 s, rugged rock ledges, snow patches, and wisps of morning cloud rocket upward past the frame at breathtaking speed while the drone executes a subtle fluid bank roll down the sheer cliff face. At 4.6 s, the camera smoothly pulls up out of the dive, leveling off fast just meters above snow-laden pine treetops and skimming out over the shimmering turquoise glacial lake by 6.2 s.
```

#### #82 FPV 穿建筑缝隙疾飞（FPV Gap Threading）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：FPV高速迫近古罗马石砌高架桥，精准穿过狭长石拱门冲向翡翠河谷

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a colossal ancient Roman limestone aqueduct spanning a sunlit green cypress valley with repeating tall narrow stone archways.
<Subject 2> is a bright golden-hour river gorge with shimmering turquoise water winding far beneath the sunlit stone arches.

【运镜与画面提示词（实测原文）】
An exhilarating FPV racing drone gap-threading shot banking dynamically sideways to dart straight through a narrow tall stone arch of <Subject 1> and sweeping out over the sunlit gorge of <Subject 2>.

Authentic agile FPV cinewhoop aerial cinema photography, 16mm ultra-wide lens, vivid crisp golden-hour Mediterranean light, clean ancient stone with zero text or signs anywhere, real-time 1x fast flight.
[Shot 1] Continuous agile FPV gap-threading flight shot (zero dark occlusion). From 0.0 s to 2.0 s, the FPV camera races fast toward the towering sunlit stone arches of <Subject 1>, banking smoothly 35 degrees left to line up cleanly with a tall narrow central arch glowing with bright valley light beyond. From 2.2 s to 3.0 s, the drone darts cleanly at blistering speed straight through the narrow sunlit stone opening as weathered limestone walls whip past the extreme left and right edges, then rolls fluidly right out the far side into wide open golden air, swooping gracefully down along the glittering turquoise river canyon of <Subject 2> through 6.2 s. Single continuous uncut take.
```

#### #83 无人机贴地掠飞（Low-Altitude Skim Flyover）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：晨霞雪山与镜面湖光影极美，但贴水面高速掠飞的前进位移太弱，观感接近缓慢微推

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a mirror-calm turquoise highland alpine lake glowing pink and gold at sunrise with drifting low morning mist ribbons.
<Subject 2> is a majestic wall of snow-capped sunlit mountain peaks reflected sharply across the glassy water surface.

【运镜与画面提示词（实测原文）】
A silky high-speed low-altitude drone skim flying mere feet above the mirror-like sunrise surface of <Subject 1>, gliding rapidly straight toward the glowing reflected peaks of <Subject 2>.

Breathtaking nature aerial cinema photography, 24mm wide gimbal lens gliding smoothly 50 centimeters above glassy water, crisp pink-and-gold sunrise reflections, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous ultra-low altitude water-skim flyover shot. From 0.0 s to 6.2 s, the stabilized aerial camera glides smoothly and swiftly mere feet above the mirror-still surface of <Subject 1>, slicing cleanly through thin translucent ribbons of glowing dawn mist. Tiny surface ripples and golden sky reflections rush rapidly beneath the bottom edge of frame while the towering sunlit alpine peaks of <Subject 2> rise steadily closer and grander straight ahead with completely level horizon. Single continuous uncut take.
```

- 🔧 偏离原因：湖面与远山光影很美，但纯空旷水面缺少近景参照物，前进速度显得偏慢，观感接近缓慢微推。
- 🔧 修正改法：在贴水前景加入低空掠过的芦苇、浮木、礁石或水花飞溅作为强流速参照，明确写「foreground reeds and water ripples blur rapidly past bottom frame」。
#### #84 无人机大拉升全景揭秘（Drone Pull-Back & Ascend Reveal）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由绿崖红袍骑士近景丝滑倒拉爬升，震撼揭秘双瀑布海崖与日落大洋全景

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a lone horseback rider in a dark crimson cloak riding slowly across a sweeping emerald volcanic highland plateau.
<Subject 2> is an awe-inspiring Icelandic black-sand coastline where emerald mossy lava cliffs meet roaring white Atlantic surf and towering waterfalls.

【运镜与画面提示词（实测原文）】
A grand epic drone pull-back and ascend reveal starting close on <Subject 1> and flying rapidly backward and skyward to shrink the rider against the colossal volcanic coastline of <Subject 2>.

Epic widescreen documentary aerial photography, 28mm cinema aerial lens, dramatic silver-gold breaking northern sunbeams, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous drone backward pull-out and rapid climb reveal. At 0.0 s, the camera frames a crisp medium aerial shot of <Subject 1> riding steadily across the mossy green highland trail. From 0.3 s to 6.2 s, the drone flies smoothly and swiftly backward while climbing dramatically higher into the open northern sky: by 2.5 s the sheer cliff edge and cascading silver waterfall drop away beside the trail; by 4.5 s the rider shrinks to a tiny crimson speck; by 6.2 s the breathtaking monumental scale of the entire volcanic headland, black-sand bay, and white crashing ocean surf of <Subject 2> fills the widescreen frame. Single continuous uncut take.
```

#### #85 无人机环绕地标航拍（Drone Landmark Orbit）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：高空航拍平稳环绕海岬白石灯塔约70度，浪花拍岸与山体旋转透视自然

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary historic whitewashed stone lighthouse tower perched dramatically atop a jagged basalt sea stack jutting out of deep blue ocean.
<Subject 2> is a sweeping sunlit Atlantic coastline with foamy white waves encircling the rocky islet under warm golden late-afternoon light.

【运镜与画面提示词（实测原文）】
A stately high-altitude unidirectional drone landmark orbit revolving smoothly clockwise at large constant radius around the solo stone lighthouse of <Subject 1> amidst the crashing sea of <Subject 2>.

Majestic cinema aerial photography, 35mm stabilized drone gimbal, crisp golden late-afternoon sunbeams casting dramatic relief shadows across rock and white stone, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous unidirectional large-radius drone landmark orbit (single clockwise direction, never reversing). From 0.0 s to 6.2 s, the aerial camera orbits smoothly clockwise at steady speed around solo <Subject 1> locked cleanly in center frame. Over 6 seconds the camera sweeps cleanly through a 140-degree scenic arc around the basalt islet—transitioning smoothly from sunlit seaward cliff face through shadowed rock overhang to glowing golden backlit ocean horizon—while swirling white ocean foam rings the dark rocks continuously below. Single continuous uncut take.
```

#### #86 高空 90° 顶拍平移（Top-Down 90° Drone Glide）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：严格90度垂直顶拍航拍顺S弯红枫盘山公路平滑推进，白车轨迹清晰

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a dramatic winding dark-asphalt mountain hairpin road cutting cleanly through a dense forest of fiery crimson, burnt orange, and golden yellow autumn maple trees.
<Subject 2> is a single tiny crisp white coupe gliding steadily along the curving mountain road.

【运镜与画面提示词（实测原文）】
A hypnotic strict 90-degree top-down aerial drone glide tracking smoothly straight forward high above the winding autumn forest road of <Subject 1> and the tiny white car of <Subject 2>.

Minimalist graphic aerial cinema photography, camera pointed strictly 90 degrees straight down toward Earth throughout, crisp overcast autumn color saturation, clean asphalt road with zero text or painted letters, real-time 1x speed.
[Shot 1] Continuous strict 90-degree vertical top-down aerial glide. From 0.0 s to 6.2 s, the high-altitude drone glides effortlessly forward with lens locked 90 degrees straight down over the fiery crimson-and-gold forest tapestry of <Subject 1>. Directly beneath, the sleek black ribbon of the winding mountain road curves gracefully across the frame as the tiny white silhouette of <Subject 2> glides smoothly around a crisp S-bend, creating mesmerizing abstract graphic cinema symmetry. Single continuous uncut take.
```

#### #87 无人机高速追车航拍（Drone High-Speed Car Chase）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：倾斜侧倾FPV高速追拍银色跑车漂移过雪山发卡弯，镜头压弯动感逼真

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a sleek metallic silver sports coupe carving rapidly around sweeping sunlit alpine pass hairpins with faint wisps of tire dust.
<Subject 2> is a dramatic high-altitude Swiss alpine mountain pass highway winding along steep snow-streaked granite cliffs under crisp late-afternoon sun.

【运镜与画面提示词（实测原文）】
A thrilling low-altitude high-speed chase drone shot swooping dynamically behind and swinging wide around the outer apex of <Subject 1> carving hard along the alpine pass of <Subject 2>.

Dynamic high-speed FPV/cinema chase drone photography, 24mm wide lens banked dynamically with the car's cornering inertia, crisp golden alpine sunlight, zero text, no road signs, no billboards anywhere, real-time 1x fast action.
[Shot 1] Continuous high-speed aerial car-chase tracking shot. At 0.0 s, the low chase drone swoops fast just 15 feet above and behind <Subject 1> as it rockets toward a sharp sweeping right-hand cliffside hairpin on <Subject 2>. From 1.5 s to 4.2 s, as the silver coupe carves tightly into the turn, the drone whips smoothly out wide to the left outer arc in a fluid banking drift keeping the speeding car dead-center while sheer alpine cliffs drop away beneath, then dives back tightly behind its tail as it blasts straight down the sunlit mountain straightaway through 6.2 s. Single continuous uncut take.
```

#### #88 无人机穿云破雾揭示（Drone Cloud-Break Reveal）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：穿越金色晨雾云海，丝滑破雾揭秘绝壁孤峰古亭与连绵喀斯特云海

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a bright sunlit billowing white mountain cloud layer clearing rapidly within the first 0.8 seconds as the drone pierces forward.
<Subject 2> is a breathtaking radiant golden-hour fantasy citadel of ancient Chinese cliffside pavilions perched atop towering misty jade mountain spires bathed in warm sunlight.

【运镜与画面提示词（实测原文）】
A magical drone cloud-break reveal piercing swiftly out of bright white mist of <Subject 1> in under 0.8 seconds to unveil the dazzling sunlit cliffside mountain pavilions of <Subject 2>.

Epic xianxia fantasy aerial cinema photography, 28mm wide aerial lens, luminous bright white sunlit cloud mist (never dark or black) opening into radiant golden sunset peaks, zero text or signs anywhere, real-time 1x speed.
[Shot 1] Continuous drone cloud-break forward flight reveal (bright white cloud veil clears strictly within 0.8 seconds). From 0.0 s to 0.8 s, the aerial camera glides rapidly forward through glowing bright white sunlit mist wisps of <Subject 1> with warm golden peak silhouettes already emerging clearly through the haze. At 0.9 s, the camera bursts completely clear into dazzling open golden mountain sky, soaring majestically forward across swirling valley clouds toward the towering emerald spires and ancient cliffside pavilions of <Subject 2> gleaming like gold in the setting sun through 6.2 s. Single continuous uncut take.
```

#### #89 FPV 倒飞后拉（FPV Reverse Fly-Out）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由雪峰山脊欢呼登山者面前极速倒飞后撤，瞬息拉开千仞雪山大峡谷

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary mountaineer in a bright orange alpine parka standing triumphant with raised arms atop a razor-thin snowy summit.
<Subject 2> is a dramatic jagged Himalayan-style snowy mountain ridge flanked by sheer white glacial faces under dazzling crisp blue sky.

【运镜与画面提示词（实测原文）】
A thrilling high-speed FPV reverse fly-out starting face-to-face with <Subject 1> and rocketing rapidly straight backward down and away from the snowy summit crest of <Subject 2>.

Exhilarating FPV alpine aerial cinema photography, 16mm ultra-wide lens flying rapidly backward while staying aimed dead-center on the summit climber, blazing crisp sunlight on sparkling snow, zero text or flags with letters, real-time 1x fast flight.
[Shot 1] Continuous high-speed FPV backward fly-out shot. At 0.0 s, the wide FPV camera hovers close just ten feet in front of <Subject 1> standing triumphant in his bright orange parka on the sharp sunlit snow summit. From 0.3 s to 6.2 s, the FPV drone accelerates swiftly backward and slightly banking down along the steep icy slope, whipping past sparkling foreground snow ridges and windblown ice crystals while keeping <Subject 1> locked in center frame as he rapidly recedes into a tiny vivid orange dot crowning the monumental jagged snow peak of <Subject 2>. Single continuous uncut take.
```

#### #90 贴崖越峰揭示地平线（Cliff-Crest Horizon Reveal）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：紧贴翠绿山脊急速爬升越过峰顶，顺势豁然展开海湾日出金色地平线

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a steep rugged dark-green volcanic mountain slope carpeted in mossy rock rising sharply toward a sunlit sky ridge.
<Subject 2> is a breathtaking hidden expanse of glowing golden-amber sunset ocean and a dramatic crescent archipelago stretching to the far horizon beyond the ridge.

【运镜与画面提示词（实测原文）】
A soaring aerial cliff-crest horizon reveal skimming tightly upward along the mossy slope of <Subject 1> and bursting smoothly over the sharp summit crest to unveil the vast golden sunset sea of <Subject 2>.

Monumental nature epic aerial cinema photography, 24mm wide stabilized aerial lens, warm radiant golden-hour sunset spill over dark shadowed mossy rock, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous cliff-crest horizon reveal shot. From 0.0 s to 2.2 s, the aerial camera skims fast and low straight up the steep shadowed mossy volcanic hillside of <Subject 1>, with glowing golden sky beckoning just above the sharp ridge line. At 2.4 s, the camera crests cleanly over the razor-sharp summit edge—instantly unveiling the sheer cliff drop and the dazzling endless golden sunset ocean and crescent volcanic islands of <Subject 2> stretching across the vast shimmering horizon as the drone sails effortlessly out into open sunset sky through 6.2 s. Single continuous uncut take.
```

### 10. 特种 / 特效（#91–#100）（实测 8/10 通过）

#### #91 子弹时间凝滞环绕（Bullet-Time Frozen Orbit）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：180度环绕与悬空雨滴极佳，但初版测试背景霓虹招牌现乱码字（按红线加禁字招牌词可修）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an agile warrior in a long dark trench coat suspended mid-air in a dramatic leaping twist above a rain-slicked skyscraper rooftop.
<Subject 2> is a storm-swept futuristic neon city rooftop at night filled with suspended raindrops, floating shattered glass shards catching cyan and amber reflections, and distant glowing skyscrapers.

【运镜与画面提示词（实测原文）】
A stylized bullet-time frozen-moment 180-degree orbital camera shot smoothly revolving around <Subject 1> suspended nearly motionless in mid-air amidst frozen raindrops and hovering glass shards on the neon rooftop of <Subject 2>.

Sci-fi neo-noir cinema cinematography, crisp high-shutter specular highlights on water droplets and glass fragments, rich cyan and warm amber neon reflections, smooth steady orbital camera glide.
[Shot 1] Continuous bullet-time orbital camera shot. At 0.0 s, <Subject 1> is caught mid-leap three feet above the wet rooftop of <Subject 2>, coat tails flared outward in mid-air, surrounded by hundreds of crystalline raindrops and glittering shards of shattered glass hanging nearly completely frozen in space with only ultra-slow micro-drift. From 0.2 s to 6.0 s, the camera glides smoothly and rapidly in a wide 180-degree horizontal arc around <Subject 1>'s suspended airborne body, weaving effortlessly past foreground frozen glass fragments and suspended water beads that shift parallax vividly across the lens. The distant glowing neon skyline rotates steadily behind the airborne figure as cool blue rim light traces the coat edges and glinting glass facets. At 5.5 s to 6.2 s, time subtly begins to resume as the raindrops gently start falling downward again.
```

- 🔧 偏离原因：180° 凝滞环绕与悬空雨滴效果惊艳，但背景都市霓虹招牌出现了乱码字。
- 🔧 修正改法：删掉所有招牌/看板词，改写为无字彩色霓虹灯管、反光玻璃幕墙与雨滴光斑，并在提示词显式加上「zero text, no signboards, no lettering anywhere」。
#### #92 速度斜坡快慢变速（Speed Ramp (Fast-Slow-Fast)）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：助跑起脚快速切入凌空踹碎悬吊陶罐的超慢凝滞（水花陶片悬空），落地再恢复常速

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solo athletic martial artist in a crisp dark slate athletic tunic leaping into a powerful spinning high kick shattering a suspended ceramic water jar in a sunlit stone courtyard.
<Subject 2> is a sunlit minimalist dark stone courtyard backlit by warm golden afternoon rays that illuminate exploding crystalline water droplets and clay shards.

【运镜与画面提示词（实测原文）】
A dramatic fast-slow-fast speed-ramp shot rushing rapidly inward as solo <Subject 1> launches his kick, snapping into ultra-slow-motion mid-impact to hang glowing water droplets in sunlight, then blasting back to full speed on landing.

High-impact commercial sports-action cinematography, 35mm high-speed Phantom-style camera executing dramatic optical speed ramp (fast 1.5x -> ultra-slow 0.15x -> fast 1.5x), crisp golden backlight, zero text or logos anywhere.
[Shot 1] Continuous single-take speed-ramp shot. From 0.0 s to 1.6 s at brisk fast speed, the camera rushes dynamically forward as solo <Subject 1> springs explosively into a spinning jump kick toward a hanging terracotta water jar. At 1.7 s—the exact millisecond his heel strikes the jar—time slams dramatically into silky ultra-slow-motion from 1.7 s to 4.5 s while the camera glides smoothly around the impact: hundreds of sparkling backlit water droplets and terracotta shards blossom outward suspended in golden air. At 4.6 s, time snaps abruptly back to crisp fast speed as the water splashes down across the stone floor and <Subject 1> lands smoothly in a balanced low crouch by 6.2 s. Single continuous uncut take.
```

#### #93 探针微缩无缝穿梭（Probe-Lens Micro Pass-Through）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：微距探针镜头无缝穿入机械腕表裸露擒纵齿轮与红宝石轴承内部，金属质感绝佳

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an intricate gleaming gold-and-steel mechanical watch movement exposed open on a dark velvet horologist's bench, with rotating tiny brass gears, ruby jewels, and oscillating balance wheel.
<Subject 2> is a sparkling faceted crystal prism and warm golden studio spotlights creating luxury reflections.

【运镜与画面提示词（实测原文）】
A dazzling commercial macro probe-lens pass-through gliding smoothly right through a tiny gleaming brass gear arch of <Subject 1> across shimmering jeweled watch bridges in <Subject 2>.

Ultra-luxury commercial cinematography, Laowa-style 24mm macro probe lens gliding millimeters above precision mechanical horology, dramatic warm gold and cool steel rim highlights, completely unbranded gears with zero text, no numbers, no brand logos anywhere, real-time 1x speed.
[Shot 1] Continuous macro probe-lens micro fly-through shot (zero dark occlusion). At 0.0 s, the slender probe lens glides smoothly inches over shimmering brushed steel bridges and spinning brass teeth of <Subject 1>. From 0.4 s to 6.2 s, the lens pushes steadily forward along a razor-smooth miniature path, threading cleanly underneath a gleaming golden arched balance cock at 2.4 s while tiny precision gears turn rhythmically millimeters from both sides of the glass, emerging cleanly at 4.2 s toward the jewel-encrusted glowing central escapement beating crisply in warm golden light. Single continuous uncut take.
```

#### #94 倒放回溯推镜（Reverse-Time Pull-Back）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：碎裂红酒杯与溅落红酒时间倒流凌空聚合复原为完好高脚杯，效果惊艳

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a delicate clear crystal wine glass initially shattered in sparkling shards and splashing red crimson droplets across a sunlit white marble tabletop.
<Subject 2> is a minimalist sunlit white marble table in front of tall bright linen-draped windows.

【运镜与画面提示词（实测原文）】
A mesmerizing reverse-time pull-back shot gliding smoothly backward as shattered crystal shards and suspended crimson droplets of <Subject 1> lift backward off <Subject 2> and magically reassemble into a whole upright wine glass.

Surreal high-concept VFX commercial photography, 50mm macro cinema lens, luminous crisp daylight reflections on flying glass and ruby liquid, completely clean surfaces with zero text or labels, smooth reverse-physics motion.
[Shot 1] Continuous reverse-time pull-back shot. At 0.0 s, the close camera begins low over shattered sparkling glass fragments and splashes of deep crimson liquid scattered across the sunlit white marble of <Subject 2>. From 0.4 s to 5.4 s, as the camera glides smoothly backward and gently upward, time flows visibly in reverse: hundreds of glittering ruby droplets lift off the marble back into mid-air arcs while sparkling crystal glass shards fly cleanly together in mid-air, snapping seamlessly back into a completely intact, upright, crystal-clear wine glass brimming smoothly with calm crimson wine by 5.6 s, holding gleaming still through 6.2 s. Single continuous uncut take.
```

#### #95 水下漂浮推进（Underwater Floating Glide）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：水下失重漂浮平滑滑移，光柱、气泡与珊瑚礁层次梦幻（实为柔和后漂）

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a serene freediver in a flowing pale white silk gown drifting weightlessly suspended beneath crystal-clear turquoise ocean water.
<Subject 2> is a sunlit tropical coral reef canyon underwater pierced by shimmering dancing sunbeams (caustics) and tiny rising silver air bubbles.

【运镜与画面提示词（实测原文）】
A dreamy weightless underwater floating glide drifting gently forward with soft buoyant sway toward suspended <Subject 1> bathed in dancing sunlit rays of <Subject 2>.

Poetic underwater cinema photography, 28mm wide dome-port underwater housing with gentle weightless oceanic buoyancy drift, radiant dancing turquoise sunbeams and golden caustic light patterns, zero text or watermarks, real-time 1x dreamy underwater motion.
[Shot 1] Continuous weightless underwater floating glide. From 0.0 s to 6.2 s, the submerged camera floats gently forward with silky zero-gravity oceanic drift through sparkling turquoise water pierced by moving cathedral-like shafts of sunlight. Ahead in center frame, <Subject 1> drifts serenely weightless in flowing translucent white silk that ripples gracefully like liquid clouds while delicate streams of silver bubbles rise softly past the lens toward the shimmering liquid mirror surface above. Single continuous uncut take.
```

#### #96 镜面反射入画退出（Mirror-Reflection Pan Out）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：由雨夜石板水洼倒影平稳上摇翻出实景长裙女子，倒影与实景无缝衔接

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a calm woman in a dark emerald velvet coat standing beside a rain-still cobblestone puddle reflecting her crisp inverted silhouette and warm amber streetlamp glow.
<Subject 2> is a quiet misty historic stone alley at dusk bathed in warm golden streetlamp light and cool wet cobblestones.

【运镜与画面提示词（实测原文）】
A poetic reflection-to-reality tilt-and-pan reveal starting tightly on the crisp inverted reflection of <Subject 1> inside the rain puddle, then smoothly tilting upward off the water to reveal the real <Subject 1> standing in <Subject 2>.

Art-house mystery cinema photography, 50mm prime lens, crisp wet mirror puddle reflection contrasting warm amber lamp light against cool evening stone, completely clean stone walls with zero text, no signboards, no characters anywhere, real-time 1x speed.
[Shot 1] Continuous reflection-to-reality upward reveal shot. From 0.0 s to 2.0 s, the camera points downward filling the frame with a crystal-clear inverted mirror reflection inside a still rain puddle showing <Subject 1> in her emerald coat and glowing golden dusk windows; at 1.6 s a single gentle raindrop ripples across the mirrored image. From 2.2 s to 5.4 s, the camera glides smoothly upward and tilts gently up off the rippling puddle surface, revealing her black boots on wet cobblestones and ascending smoothly to frame the real upright <Subject 1> standing serenely in the glowing misty dusk alley of <Subject 2> through 6.2 s. Single continuous uncut take.
```

#### #97 剪影逆光缓慢横移（Backlit Silhouette Glide）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：夕阳芦苇荡斗笠剑客纯黑剪影缓慢平行横移，逆光金辉与披风摆动极富诗意

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a solitary wandering swordsman wearing a wide woven bamboo straw hat and flowing dark cloak walking calmly in strict 90-degree side profile from screen left to screen right as a crisp black silhouette.
<Subject 2> is a blazing golden-amber sunset lake shore with shimmering liquid gold water reflections and tall dark marsh reeds.

【运镜与画面提示词（实测原文）】
A poetic backlit silhouette lateral glide moving slowly parallel beside <Subject 1> walking in razor-sharp black profile from left to right against the blazing golden sunset lake of <Subject 2>.

Iconic wuxia cinema silhouette photography, 85mm telephoto lens, intense golden sunset backlight casting razor-sharp dark ink-wash silhouette with shimmering rim-lit cloak edges and floating golden dust motes, zero text or watermarks, real-time 1x speed.
[Shot 1] Continuous slow backlit silhouette lateral tracking glide. From 0.0 s to 6.2 s, <Subject 1> walks slowly and serenely from screen left to screen right in strict 90-degree side profile along the lakeside embankment. The camera glides smoothly rightward in exact slow parallel tracking as dark foreground marsh reeds drift delicately past the bottom frame, framing the sharp ink-black silhouette of his bamboo hat and fluttering cloak cleanly against the blazing molten-gold sunset disk and shimmering amber water of <Subject 2>. Single continuous uncut take.
```

#### #98 伪一镜到底多空间穿梭（Simulated One-Take Corridor Flow）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：一镜连贯穿过阳光花房、木质画廊长廊并直出法式落地门步入露天阳台

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a sweeping continuous one-take camera journey gliding seamlessly through three sunlit connected rooms of a grand classical wooden manor house.
<Subject 2> is a sunlit conservatory gallery flowing through an open wooden archway into a warm grand hallway and out onto a bright garden terrace.

【运镜与画面提示词（实测原文）】
A virtuosic continuous one-take multi-space camera flow gliding smoothly from a sunlit botanical conservatory through an open timber archway into a grand wooden hall and straight out toward a luminous sunlit garden terrace.

Virtuosic Chivo/Mendes-style one-take steadicam cinema photography, 24mm wide lens, luminous unified warm late-afternoon sunlight streaming through every room (zero dark occlusion at doorways), completely clean interior with zero text or paintings with words, real-time 1x speed.
[Shot 1] Continuous uninterrupted one-take multi-room camera flow. At 0.0 s, the camera glides smoothly forward between sunlit potted palms and wrought-iron glass walls of the conservatory. At 2.0 s, it curves gracefully right and sails cleanly through a wide bright open oak archway (zero dark block) into a polished sunlit timber foyer with a sweeping wooden staircase; at 4.2 s, it arcs gently left through wide-open French garden doors directly out onto a radiant golden flower terrace overlooking sunlit rolling hills by 6.2 s. Single continuous uncut take.
```

#### #99 低帧抽格情绪跟拍（Step-Printed Stutter Track）｜⚠️ 部分偏离｜✍️ 纯文生视频直出可用

- 实测表现：王家卫式冷暖光雨夜情绪跟拍氛围极佳，但0-1.2s背景绿色店招偶现模糊乱码字且抽格拖影偏轻

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is a melancholic young man in a dark rain-dampened trench coat walking briskly forward through a dreamy rainy night arcade.
<Subject 2> is a moody 1990s Hong Kong inspired rainy night pedestrian arcade glowing strictly with pure abstract emerald-green, ruby-red, and amber light tubes and wet glass reflections, with zero text or signboards.

【运镜与画面提示词（实测原文）】
A haunting Wong-Kar-Wai style step-printed slow-shutter tracking shot gliding close beside <Subject 1> so passing commuters and glowing emerald-and-amber light tubes of <Subject 2> smear into poetic painterly motion trails.

Poetic 1990s art-house slow-shutter step-printed cinema photography, 35mm film grain, lush emerald-green and warm amber color palette, dreamy long-exposure light streaking on moving passersby, strictly clean architecture with no text, no signboards, no neon letters, no characters anywhere in frame.
[Shot 1] Continuous poetic slow-shutter step-printed tracking shot. From 0.0 s to 6.2 s, the intimate handheld camera glides steadily backward right in front of <Subject 1> walking pensively through the rainy arcade of <Subject 2>. Stylized slow-shutter drag turns passing blurred commuters and abstract glowing emerald and warm amber light reflections into lush painterly luminous streaks trailing across the frame, while <Subject 1>'s melancholy expression stays poignantly anchored in center frame amidst the intoxicating urban solitude. Single continuous uncut take.
```

- 🔧 偏离原因：雨夜冷暖光氛围极佳，但 0–1.2s 背景绿色店招偶现模糊乱码字，且低帧抽格的拖影感偏轻。
- 🔧 修正改法：将街景店招替换为纯色灯管、雨伞与车灯散景并加「zero text, no shop signs」，同时强化抽格描述为「heavy 6fps step-printed shutter drag with vivid trailing light streaks」。
#### #100 超高速微观粒子穿行（Hyper-Speed VFX Fly-Through）｜✅ 实测通过｜✍️ 纯文生视频直出可用

- 实测表现：超高速冲入蓝金螺旋光粒星云涡流直抵耀眼光核，视觉冲击力强

```text
【主体与场景（实测原设，可直接跑或换成你的主体/场景）】
<Subject 1> is an awe-inspiring cosmic nebula tunnel composed of millions of shimmering golden, sapphire-blue, and crystalline luminous energy particles suspended in deep space.
<Subject 2> is a radiant swirling starlight core glowing brilliantly at the distant center of the luminous particle stream.

【运镜与画面提示词（实测原文）】
A jaw-dropping hyper-speed VFX fly-through accelerating like a beam of light straight through swirling ribbons of crystalline golden and sapphire light particles of <Subject 1> toward the radiant starlight core of <Subject 2>.

High-concept sci-fi title-sequence VFX cinema photography, 18mm ultra-wide virtual camera, razor-sharp luminous depth bokeh, rich deep cobalt, sapphire, and molten-gold light palette, purely organic light particles with zero text, no numbers, no UI graphics anywhere.
[Shot 1] Continuous accelerating hyper-speed VFX fly-through shot. At 0.0 s, the camera glides smoothly into a vast swirling cloud of shimmering golden and sapphire light particles suspended in deep luminous space. From 0.4 s to 5.4 s, the camera accelerates exponentially straight forward along a subtle banking spiral path: glowing dust filaments and sparkling bokeh orbs stretch into breathtaking radial light streaks whipping past all four edges of frame at warp velocity as the radiant golden-white core of <Subject 2> blooms dazzlingly larger straight ahead, culminating in a luminous golden starlight crescendo by 6.2 s. Single continuous uncut take.
```

---

## 附录：5 条实测避坑红线（通过率 50% → 92.2% 的核心改法）

初版测前 10 招时只过了 5 招（50%），把翻车原因拆成下面 5 条硬规则写进提示词后，后面 90 招直接干到 83/90（92.2%）。不管你用哪款 AI 视频模型，写运镜词前照这 5 条核一遍，废片率能掉一大半：

  - 翻车教训：#15 前景遮挡横移 开头柱子挡黑 2 秒、#32 垂直降落 过桌沿暗影 1.5 秒，观众会以为黑屏卡死了。
  - 正确写法：起幅只留遮挡物占画面 1/3，并明确写 clears completely within 0.8 seconds, zero blackout（实测 #05 穿门推镜、#53 擦镜转场、#58 暗部遮挡入画 全部丝滑过关）。
  - 翻车教训：#91 子弹时间、#99 雨夜抽格跟拍 只要背景出现招牌看板，极易冒出模糊乱码字破坏电影感。
  - 正确写法：用彩色无字灯管、玻璃反光、路灯散景替代霓虹招牌，并显式加上 zero text, no signboards, no lettering anywhere。
  - 翻车教训：#24 双人战斗 360° 环绕 纯文生跑大弧度时，双角色容易衣物串色、武器漂移，且机位来回摆转不完整。
  - 正确写法：单主体居中 + strictly unidirectional clockwise 360-degree orbit without reversing；只要涉及固定人物或双人互动，务必挂参考图锁定外观（实测 #21/#22/#27/#30 全稳）。
  - 翻车教训：#51 高速横甩 6 秒内跨亮暗两个光区来回甩两次，模型容易偷懒生成生硬切镜。
  - 正确写法：同一光区内单向高速甩一次，写出 single unidirectional whip pan/tilt with 0.6s continuous motion blur smear（实测 #52 纵甩 一镜丝滑无硬切）。
  - 翻车教训：#46 低机位奔跑冲刺 放在窄巷里，模型会被强纵深透视吸成正后方追拍，失去横跟视差。
  - 正确写法：换成海岸公路、宽阔柱廊或开阔墙面，显式写 strict 90-degree side profile parallel tracking, never drifting behind the subject（实测 #14/#18/#43/#48/#68 全部严格保住正侧面）。
