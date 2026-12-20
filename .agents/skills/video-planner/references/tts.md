# Gemini TTS

依据 [Google 语音生成指南](https://ai.google.dev/gemini-api/docs/speech-generation) 的语音风格控制章节。先确认型号和调用界面。本仓库网页工具的 `tts.text` 与 `options.voice` 见 `src/server.mjs` 和本机校准项。

- 以台词稿为准，一段对应一个镜号或连续镜组。单独写人物、场景、说话对象、语速、句间关系、重音与读音。无声画面不写入文本。
- Gemini 3.8 的 text 按逐字稿处理。API 的持续风格用 `speech_metadata.style`；本仓库网页工具已校准 `options.style` 时，将精简后的持续风格与表演指令（Audio Profile + Director's Notes）传入 `options.style`，正文仅放纯逐字稿或支持的尖括号停顿标签（如 `<short pause>`）；未校准风格字段时仅传正文和可用音色。不要把 `Audio Profile:`、`Scene:`、`Director's Notes:` 等标题拼进朗读文本。标签未试过时先靠分句和后期留白，同时备好纯文本保底版。
- 交付一份可提交的 text。与纯台词逐句比对，任何读音替换都注明映射。试听数字、断句、漏词和额外发声。先用实测词时间定剪辑点，再调整依赖它的镜头。
