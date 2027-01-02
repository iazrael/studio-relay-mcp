"""Local video projects. Use a new directory per render to keep earlier edits."""
import argparse
import difflib
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import tempfile
import unicodedata


if __package__:
    from .workspace import episode_workspace, watermark_config
else:
    from workspace import episode_workspace, watermark_config
FULL = Path('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')
FF = os.getenv('FFMPEG', str(FULL) if FULL.exists() else 'ffmpeg')
PRESETS = {'preview': (720, 24), 'standard': (1080, 30), 'enhanced': (1080, 60)}
IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp'}
LOCAL_FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,png_pipe,jpeg_pipe,webp_pipe,image2,mp3,wav,aac,flac,ogg'

def _overlay_cards_mod():
    if __package__:
        from . import overlay_cards as mod
    else:
        import overlay_cards as mod
    return mod


def card_layout_bounds(overlay, duration):
    return _overlay_cards_mod().card_layout_bounds(overlay, duration)


def _sfx_synth_mod():
    if __package__:
        from . import sfx_synth as mod
    else:
        import sfx_synth as mod
    return mod


def local_input(path):
    # Workbench accepts uploaded local media, never media playlists or URL
    # references masquerading as a supported extension. Legacy CLI keeps its
    # established input behavior. mov external references default off.
    opts = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', LOCAL_FORMATS] if os.getenv('STUDIO_RENDER_PHASES') == '1' else []
    return [*opts, '-i', path]



def is_image(path):
    return Path(path).suffix.lower() in IMAGE_EXTS


def run(*args, cwd=None):
    return subprocess.run(args, cwd=cwd, text=True, stdout=subprocess.PIPE, check=True).stdout


def probe(path, *, capture_error=False):
    args = ['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', *local_input(path)]
    raw = subprocess.run(args, text=True, capture_output=True, check=True).stdout if capture_error else run(*args)
    info = json.loads(raw)
    v = next((s for s in info['streams'] if s['codec_type'] == 'video' and not s['disposition']['attached_pic']), {})
    audio = next((s for s in info['streams'] if s['codec_type'] == 'audio'), {})
    fmt_dur = float(info['format']['duration']) if 'duration' in info.get('format', {}) else None
    vid_dur = float(v['duration']) if 'duration' in v else fmt_dur
    aud_dur = float(audio['duration']) if 'duration' in audio else fmt_dur
    return dict(duration=fmt_dur, video=vid_dur if v else None,
                audio=aud_dur if audio else None,
                width=v.get('width'), height=v.get('height'), fps=v.get('avg_frame_rate'),
                frames=int(v['nb_frames']) if str(v.get('nb_frames','')).isdigit() else None)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def save(path, data):
    with path.open('x', encoding='utf8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2, allow_nan=False)


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open('rb') as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def number(value, low, high):
    require(type(value) in (int, float) and low <= value <= high, f'数值超出范围 {low}..{high}，收到 {value!r}')
    return value


def clean(s):
    return ''.join(c for c in unicodedata.normalize('NFKC', s).lower() if c.isalnum())


def align(script, words, duration, lead_in=0.0):
    # Blank lines delimit shots. Keep editorial spelling even when ASR is wrong.
    lead_in = number(lead_in, 0, 0.5)
    groups = [s.splitlines() for s in re.split(r'\n\s*\n', script.strip())]
    lines = [line.strip() for group in groups for line in group]
    require(lines and all(map(clean, lines)), '每条字幕需要可对齐的正文')
    spoken, times, ends = [], [], []
    word_spans = []
    for segment in words['segments']:
        for word in segment['words']:
            chars = clean(word['word'])
            t = number(word['start'], 0, duration + .1)
            w_end = number(word['end'], t, duration + .25) if 'end' in word and word['end'] is not None else None
            require(not times or t >= times[-1], '识别时间倒序')
            if chars:
                word_spans.append((t, w_end))
            spoken.extend(chars)
            times.extend([t] * len(chars))
            ends.extend([w_end] * len(chars))
    target = ''.join(map(clean, lines))
    matcher = difflib.SequenceMatcher(None, target, ''.join(spoken), autojunk=False)
    require(matcher.ratio() >= .65, '原稿和识别结果差异过大，请核实配音')
    blocks = matcher.get_matching_blocks()
    mapping = {a+i: times[b+i] for a, b, n in blocks for i in range(n)}
    end_mapping = {a+i: ends[b+i] for a, b, n in blocks for i in range(n) if ends[b+i] is not None}
    pos, captions, shots = 0, [], []
    caption_utt_ends = []
    shot_first_cap = []
    for index, group in enumerate(groups):
        for j, line in enumerate(group):
            end = pos + len(clean(line))
            anchor = next((k for k in range(pos, end) if k in mapping), None)
            require(anchor is not None, '找不到对应台词 '+line)
            last_anchor = next((k for k in range(end - 1, pos - 1, -1) if k in end_mapping), None)
            t = mapping[anchor] if captions else 0
            require(t < duration and (not captions or t > captions[-1]['start']), '时间重叠，请合并短句 '+line)
            if j == 0:
                shot_narration = '\n'.join(ln.strip() for ln in group if ln.strip())
                shots.append(dict(id=f'shot-{index+1:02}', source=f'assets/shot-{index+1:02}.mp4', start=t, narration=shot_narration))
                shot_first_cap.append(len(captions))
            captions.append(dict(start=t, text=line.strip(), review=anchor != pos))
            caption_utt_ends.append(end_mapping.get(last_anchor) if last_anchor is not None else None)
            pos = end
    for seq in (shots, captions):
        for i, item in enumerate(seq):
            item['end'] = seq[i+1]['start'] if i+1 < len(seq) else duration

    # Detect abnormal >= 1.2s silent gaps when word-end timestamps exist
    pause_warnings = []
    for idx in range(len(captions) - 1):
        u_end = caption_utt_ends[idx]
        nxt_start = captions[idx + 1]['start']
        if u_end is not None and nxt_start - u_end >= 1.2:
            pause_warnings.append(dict(
                after_caption=idx,
                text=captions[idx]['text'],
                start=round(u_end, 3),
                end=round(nxt_start, 3),
                gap=round(nxt_start - u_end, 3),
            ))
    for w_idx in range(len(word_spans) - 1):
        _, w_end = word_spans[w_idx]
        nxt_w_start, _ = word_spans[w_idx + 1]
        if w_end is not None and nxt_w_start - w_end >= 1.2:
            if not any(abs(p['start'] - w_end) < 0.05 for p in pause_warnings):
                pause_warnings.append(dict(
                    after_word=w_idx,
                    start=round(w_end, 3),
                    end=round(nxt_w_start, 3),
                    gap=round(nxt_w_start - w_end, 3),
                ))

    # Optional J-cut visual lead-in across natural inter-shot breathing pauses
    if lead_in > 0:
        for s_idx in range(1, len(shots)):
            first_cap_idx = shot_first_cap[s_idx]
            prev_end = caption_utt_ends[first_cap_idx - 1]
            cur_start = shots[s_idx]['start']
            if prev_end is not None and cur_start - prev_end >= 0.20:
                gap = cur_start - prev_end
                shift = min(lead_in, gap * 0.5)
                new_cut = round(cur_start - shift, 3)
                if new_cut > shots[s_idx - 1]['start'] + 0.20:
                    shots[s_idx]['start'] = new_cut
                    shots[s_idx - 1]['end'] = new_cut
        for c_idx in range(len(captions) - 1):
            u_end = caption_utt_ends[c_idx]
            nxt_start = captions[c_idx + 1]['start']
            if u_end is not None and nxt_start - u_end >= 0.32:
                captions[c_idx]['end'] = round(max(captions[c_idx]['start'] + 0.20, min(nxt_start, u_end + 0.12)), 3)

    out = dict(shots=shots, captions=captions, narration_text='\n'.join(lines), match=round(matcher.ratio(), 3))
    if pause_warnings:
        out['pause_warnings'] = pause_warnings
    return out


def validate_bgm_drops(drops, duration):
    require(isinstance(drops, list) and len(drops) <= 64, 'bgm_drops 过多或格式无效')
    checked = []
    prev_end = 0.0
    for idx, d in enumerate(drops):
        require(isinstance(d, dict) and set(d) <= {'start', 'end', 'gain_db', 'fade'},
                f'bgm_drops[{idx}] 包含无效字段')
        require('start' in d and 'end' in d, f'bgm_drops[{idx}] 缺少 start 或 end')
        s = float(number(d['start'], 0, duration))
        e = float(number(d['end'], s + 0.04, duration))
        require(s >= prev_end - 1e-6, f'bgm_drops[{idx}] 时间倒序或与上一段重叠')
        g_db = float(number(d.get('gain_db', -48), -100, 0))
        max_fade = max(0.005, (e - s) / 2.0)
        fade = float(number(d.get('fade', min(0.04, max_fade)), 0.005, min(1.0, max_fade)))
        checked.append(dict(start=s, end=e, gain_db=g_db, fade=fade))
        prev_end = e
    return checked


def validate_sfx_list(sfx_list, duration):
    require(isinstance(sfx_list, list) and len(sfx_list) <= 128, 'sfx 数量过多或格式无效')
    presets = _sfx_synth_mod().SFX_PRESETS if any(isinstance(x, dict) and 'preset' in x for x in sfx_list) else frozenset()
    checked = []
    for idx, item in enumerate(sfx_list):
        require(isinstance(item, dict) and set(item) <= {'at', 'preset', 'source', 'gain_db', 'duration', 'fade_in', 'fade_out'},
                f'sfx[{idx}] 包含无效字段')
        require(('preset' in item) ^ ('source' in item), f'sfx[{idx}] 须且仅能指定 preset 或 source 之一')
        require('at' in item, f'sfx[{idx}] 缺少时间点 at')
        at = float(number(item['at'], 0, max(0.0, duration - 0.02)))
        gain_db = float(number(item.get('gain_db', -12), -60, 12))
        max_dur = float(number(item['duration'], 0.02, duration - at)) if 'duration' in item else None
        fade_in = float(number(item.get('fade_in', 0), 0, 5.0))
        fade_out = float(number(item.get('fade_out', 0), 0, 5.0))
        if 'preset' in item:
            p_name = item['preset']
            require(isinstance(p_name, str) and p_name in presets, f'sfx[{idx}] 未知音效预设 {p_name!r}')
            checked.append(dict(at=at, preset=p_name, gain_db=gain_db, duration=max_dur, fade_in=fade_in, fade_out=fade_out))
        else:
            src = item['source']
            require(isinstance(src, str) and src.strip() and not Path(src).is_absolute(), f'sfx[{idx}].source 须为非空相对路径')
            checked.append(dict(at=at, source=src.strip(), gain_db=gain_db, duration=max_dur, fade_in=fade_in, fade_out=fade_out))
    return checked


def stamp(t, srt=False):
    unit = 1000 if srt else 100
    secs, frac = divmod(round(t*unit), unit)
    hours, secs = divmod(secs, 3600)
    minutes, secs = divmod(secs, 60)
    return f'{hours:02}:{minutes:02}:{secs:02},{frac:03}' if srt else f'{hours}:{minutes:02}:{secs:02}.{frac:02}'


def caption_bounds(header, events):
    # Render each event in isolation. Alpha includes the stroke, shadow and keyword size.
    if not events:
        return []
    with tempfile.TemporaryDirectory() as folder:
        script = [header]
        for i, (y, text) in enumerate(events):
            script.append(f'Dialogue: 0,{stamp(i)},{stamp(i+1)},Main,,0,0,0,,'
                          + rf'{{\pos(540,{y})}}' + text)
        (Path(folder)/'measure.ass').write_text('\n'.join(script)+'\n', encoding='utf8')
        proc = subprocess.run([FF, '-nostats', '-f', 'lavfi', '-i',
                               f'color=black@0:s=1080x1920:r=1:d={len(events)},format=rgba',
                               '-vf', 'ass=measure.ass:alpha=1,alphaextract,bbox=min_val=1',
                               '-f', 'null', '-'], cwd=folder, stderr=subprocess.PIPE, text=True, check=True)
    boxes = [tuple(map(int, b)) for b in re.findall(r'x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)', proc.stderr)]
    require(len(boxes) == len(events), '未能逐条测量字幕，请核对字体和文字')
    return boxes


def layout_captions(header, entries, keys, size, prefix=''):
    def style(text):
        if prefix:
            return prefix + text
        if not keys:
            return text
        return re.sub('|'.join(map(re.escape, keys)), lambda m: r'{\c&H36E7FF&\fs'+str(round(size*1.2))+'}'+m[0]+r'{\r}', text)

    def safe(box):
        left, right, top, bottom = box
        return left >= 80 and right < 1000 and top > 0 and bottom < 1919

    pending = entries
    result = []
    while pending:
        events = [(y or 1615, style(text)) for layer, t, end, y, text in pending]
        overflow = []
        for entry, (_, styled), box in zip(pending, events, caption_bounds(header, events)):
            if safe(box):
                result.append((*entry[:-1], styled, box))
            else:
                overflow.append(entry)
        pending = []
        options = []
        for layer, t, end, y, text in overflow:
            cuts = []
            for i in range(1, len(text)):
                left, right = text[:i], text[i:]
                if not left.strip() or not right.strip() or right[0] in '，、。！？：；）】”.,!?;:%' or left[-1] in '（【“':
                    continue
                if re.search('[A-Za-z0-9]$', left) and re.match('[A-Za-z0-9]', right):
                    continue
                if any(m.start() < i < m.end() for key in keys for m in re.finditer(re.escape(key), text)):
                    continue
                pause = left[-1] in '，、。！？：；,!?; ' or right.startswith(('"', '“')) and left.count('"') % 2 == 0
                score = abs(len(text)-2*i) - (9 if pause else 0)
                if left.endswith('的'):
                    score -= 5
                if left.endswith(('和', '在', '把', '让', '了')) or right.startswith(('的', '了', '是')):
                    score += 4
                cuts.append((score, i))
            cuts.sort()
            options.append([(i, style(text[:i].rstrip())+r'\N'+style(text[i:].lstrip())) for _, i in cuts])
        candidates = [(entry[3] or 1615, styled) for entry, choices in zip(overflow, options) for _, styled in choices]
        bounds = iter(caption_bounds(header, candidates))
        for entry, choices in zip(overflow, options):
            layer, t, end, y, text = entry
            valid = [(styled, box) for (_, styled), box in zip(choices, bounds) if safe(box)]
            if valid:
                result.append((*entry[:-1], *valid[0]))
                continue
            # Preserve original SRT timing. Split only the on-screen caption, never a static overlay.
            split = next((i for i, _ in choices if min(i, len(text)-i)*(end-t)/len(text) >= 1), None)
            require(not prefix and not layer and split, f'{t:.2f}s 字幕超过两行或超出安全区，请手动拆分')
            middle = t+(end-t)*split/len(text)
            pending.extend([(layer, t, middle, y, text[:split]), (layer, middle, end, y, text[split:])])
    return sorted(result, key=lambda event: event[:2])


def subtitles(p, out):
    font = p.get('font', 'PingFang SC' if sys.platform == 'darwin' else 'Noto Sans CJK SC')
    require(re.fullmatch(r'[\w .-]{1,80}', font), '字体名称无效')
    size = number(p.get('size', 86), 24, 180)
    keys = sorted(p.get('keywords', []), key=len, reverse=True)
    require(all(isinstance(k, str) and k for k in keys), '关键词不能为空')
    ass = [f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Main,{font},{size},&H00FFFFFF,&H00FFFFFF,&H0017100D,&H70000000,-1,0,0,0,100,100,1,0,1,6,3,2,45,45,305,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"""]
    entries, srt, last = {}, [], 0
    colors = {'white':'FFFFFF', 'cream':'CEF1FF', 'yellow':'6AE7FF'}  # ASS uses BBGGRR
    for layer, items in enumerate([p.get('captions', []), p.get('overlays', [])]):
        for i, item in enumerate(items):
            if layer:
                modes = [k for k in ('text', 'source', 'card') if k in item]
                require(len(modes) == 1, '叠层不能同时指定 text、source 或 card；须且仅能指定其中之一')
                if 'source' in item or 'card' in item:
                    continue
            t = number(item['start'], 0, p['shots'][-1]['end'])
            end = number(item['end'], t+.01, p['shots'][-1]['end'])
            text = item['text']
            require(text.strip() and not re.search(r'[{}\\\r\n]', text), '字幕含无效控制字符')
            if not layer:
                require(t >= last, '字幕重叠或倒序')
                last = end
                srt.append(f'{i+1}\n{stamp(t,True)} --> {stamp(end,True)}\n{text}\n')
            y = item.get('y', 300 if layer else None)
            prefix = ''
            if 'style' in item:
                style = item['style']
                require(not layer and isinstance(style, dict) and set(style) == {'color', 'size'}
                        and style['color'] in colors and type(style['size']) is int and 42 <= style['size'] <= 120,
                        '作者字幕样式无效')
                prefix = r'{\fs'+str(style['size'])+r'\c&H'+colors[style['color']]+'&}'
            entries.setdefault(prefix, []).append((layer, t, end, number(y, 220, 1850) if y is not None else None, text))
    # Split the caption once, then follow the shot-specific baseline without replaying its text.
    positioned = []
    measured = [event for prefix, group in entries.items()
                for event in layout_captions(ass[0], group, keys if not prefix else [], size, prefix)]
    for layer, t, end, fixed, text, _ in sorted(measured, key=lambda e: e[:2]):
        for shot in p['shots']:
            start, stop = max(t, shot['start']), min(end, shot['end'])
            if start >= stop or stamp(start) == stamp(stop):
                continue
            y = fixed or number(shot.get('subtitle_y', 1615), 220, 1850)
            positioned.append((layer, start, stop, y, text))
    boxes = caption_bounds(ass[0], [(e[3], e[4]) for e in positioned])
    layout = []
    for event, box in zip(positioned, boxes):
        layer, start, stop, y, text = event
        x1, x2, y1, y2 = box
        require(x1 >= 80 and x2 < 1000 and y1 > 0 and y2 < 1919, f'{start:.2f}s 字幕超出安全区')
        if layer:
            for _, a, b, _, _, (l, r, top, bottom) in layout:
                if a < stop and start < b and l <= x2 and x1 <= r and top <= y2 and y1 <= bottom:
                    raise ValueError(f'{start:.2f}s 字幕与叠字重叠，请调整位置')
        layout.append((*event, box))
        ass.append(f'Dialogue: {layer},{stamp(start)},{stamp(stop)},Main,,0,0,0,,'
                   +r'{\pos(540,'+str(y)+')}' + text)
    duration_end = p['shots'][-1]['end']
    for item in p.get('overlays', []):
        if 'card' not in item:
            continue
        cinfo = card_layout_bounds(item, duration_end)
        cx1, cx2, cy1, cy2 = cinfo['bounds']
        cstart, cstop = cinfo['start'], cinfo['end']
        for _, a, b, _, _, (l, r, top, bottom) in layout:
            if a < cstop and cstart < b and l <= cx2 and cx1 <= r and top <= cy2 and cy1 <= bottom:
                raise ValueError(f'{cstart:.2f}s 科普卡片与字幕或其他叠层重叠，请调整位置')
        layout.append((1, cstart, cstop, round(cinfo['y']), '[card]', tuple(cinfo['bounds'])))
    (out/'film.ass').write_text('\n'.join(ass)+'\n', encoding='utf8')
    (out/'film.srt').write_text('\n'.join(srt), encoding='utf8')
    return layout


def review_frames(shots, fps):
    starts = [round(shot['start']*fps) for shot in shots]
    lengths = [round(shot['end']*fps)-start for shot, start in zip(shots, starts)]
    require(lengths and min(lengths) > 0, '审片镜头没有可用帧')
    counts = [1]*len(shots)
    for _ in range(min(16, sum(lengths))-len(shots)):
        index = max(range(len(shots)), key=lambda i: lengths[i]/(counts[i]+1))
        counts[index] += 1
    return [dict(id=shot['id'], frame=start+(2*i+1)*length//(2*count))
            for shot, start, length, count in zip(shots, starts, lengths, counts)
            for i in range(count)]


def validate(path, out, shots=None, extra=None):
    info = probe(path)
    require(info['video'] and info['audio'] and abs(info['video']-info['audio']) <= .1, '缺少音视频或时长不一致')
    proc = subprocess.run([FF, '-nostats', '-xerror', '-i', path, '-vf', 'blackdetect=d=0.4,freezedetect=d=2',
                           '-af', 'silencedetect=n=-45dB:d=2,ebur128=peak=true:framelog=verbose',
                           '-f', 'null', '-'], stderr=subprocess.PIPE, text=True)
    require(proc.returncode == 0, proc.stderr[-1200:])
    flags = [s.split('] ')[-1] for s in proc.stderr.splitlines()
             if re.search('black_start|freeze_start|freeze_end|silence_start', s)]
    info.update(review=flags, loudness=re.findall(r'I:\s+(\S+) LUFS', proc.stderr)[-1],
                peak=re.findall(r'Peak:\s+(\S+) dBFS', proc.stderr)[-1])
    if shots is None and path.name == 'film.mp4' and (path.parent/'edit.json').is_file():
        shots = json.loads((path.parent/'edit.json').read_text(encoding='utf8'))['project']['shots']
    if shots:
        samples = review_frames(shots, float(Fraction(info['fps'])))
        info['review_frames'] = samples
        for offset in range(0, len(samples), 16):
            group = samples[offset:offset+16]
            name = f'review-{offset//16+1}.jpg' if offset else 'review.jpg'
            select = '+'.join(f"eq(n,{sample['frame']})" for sample in group)
            # tile pads the final sheet even when requested frames are missing.
            sampled = subprocess.run([FF, '-nostats', '-n', '-i', path, '-vf',
                                      f"select='{select}',scale=200:-2,showinfo,tile=4x4:nb_frames={len(group)}",
                                      '-frames:v', '1', '-update', '1', out/name],
                                     stderr=subprocess.PIPE, text=True, check=True)
            count = len(re.findall(r'Parsed_showinfo_.*?\] n:\s*\d+', sampled.stderr))
            require(count == len(group) and (out/name).is_file(), '审片抽帧不完整 '+name)
    else:
        run(FF, '-v', 'error', '-n', '-i', path, '-vf',
            f"fps={16/info['video']},scale=200:-2,tile=4x4", '-frames:v', '1', '-update', '1', out/'review.jpg')
        require((out/'review.jpg').is_file(), '未生成审片图')
    info['sha256'] = sha256_file(path)
    info.update(extra or {})
    save(out/'report.json', info)
    return info


def check_voice(actual, target):
    number(target, .1, 86400)
    require(actual and abs(actual-target) <= target*.05, f'配音 {actual}s 不符合目标 {target}s ±5%，请调整口播或确认新时长')


def still_timing(shot, fps):
    start = number(shot['start'], 0, 86400)
    end = number(shot['end'], start+.2, 86400)
    frames = round(end*fps)-round(start*fps)
    t = frames/fps
    require('source_in' not in shot and 'source_out' not in shot and 'hold_end' not in shot,
            f"{shot['id']} 图片静帧不支持 source_in、source_out 或 hold_end")
    motion = shot.get('motion')
    z0, z1 = 1.0, 1.0
    if motion is not None:
        require(isinstance(motion, dict) and set(motion) <= {'zoom_start', 'zoom_end'},
                f"{shot['id']} motion 仅支持 zoom_start 与 zoom_end")
        z0 = number(motion.get('zoom_start', 1.0), 1.0, 2.0)
        z1 = number(motion.get('zoom_end', 1.0), 1.0, 2.0)
    dissolve_at, dissolve_duration = None, None
    if 'end_source' in shot:
        end_source = shot['end_source']
        require(isinstance(end_source, str) and is_image(end_source), f"{shot['id']} end_source 须为图片路径")
        dissolve_duration = number(shot.get('dissolve_duration', min(0.5, t/2)), 0.05, max(0.05, t-.05))
        dissolve_at = number(shot.get('dissolve_at', max(0.0, (t-dissolve_duration)/2)),
                             0.0, max(0.0, t-dissolve_duration))
    else:
        require('dissolve_at' not in shot and 'dissolve_duration' not in shot,
                f"{shot['id']} 未设置 end_source，不能配置 dissolve_at 或 dissolve_duration")
    return frames, t, z0, z1, dissolve_at, dissolve_duration


def shot_timing(shot, fps, duration):
    start = number(shot['start'], 0, 86400)
    end = number(shot['end'], start+.2, 86400)
    frames = round(end*fps)-round(start*fps)
    require('end_source' not in shot and 'dissolve_at' not in shot and 'dissolve_duration' not in shot and 'motion' not in shot,
            f"{shot['id']} 视频镜头不支持静帧叠化或 motion 参数")
    hold_end = number(shot.get('hold_end', 0), 0, 86400)
    hold_frames = round(hold_end*fps)
    play_frames = frames - hold_frames
    require(play_frames >= max(1, round(.2*fps)), f"{shot['id']} 尾帧定格过长，动态区间至少需 0.2 秒")
    a = number(shot.get('source_in', 0), 0, duration)
    # Frame-quantised intermediates land a few milliseconds short of their nominal length.
    # An out point within three output frames of the end reads to the tail; the last frame is cloned.
    out = shot.get('source_out', duration)
    if type(out) in (int, float) and out > duration:
        require(out <= duration+3/fps, f"{shot['id']} 源出点 {out:g} 超过源长 {duration:.3f} 秒，最多可用 {duration:.3f} 秒")
        out = duration
    b = number(out, a+.01, duration)
    rate = (b-a)/(play_frames/fps)
    require(.5 <= rate <= 2, f"{shot['id']} 在 {fps}fps 下变速超过两倍 ({rate:.4f}x)，请拆镜或补充素材")
    return a, b, frames, rate


def _still_filter(in_idx, width, height, frames, fps, z0, z1):
    base = (f'[{in_idx}:v]scale={width*2}:{height*2}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,'
            f'pad={width*2}:{height*2}:(ow-iw)/2:(oh-ih)/2,setsar=1')
    denom = max(frames-1, 1)
    zoom = f'{z0:.6f}+({z1-z0:.6f})*on/{denom}' if z0 != z1 else f'{z0:.6f}'
    return (f"{base},zoompan=z='{zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':"
            f"d={frames}:s={width}x{height}:fps={fps},setpts=PTS-STARTPTS")


def render(file, out, preset, interpolate, asset_root=None):
    p = json.loads(file.read_text(encoding='utf8'))
    preset = preset or p.get('exportPreset', 'standard')
    require(preset in PRESETS, '未知导出规格')
    directory = asset_root.resolve(strict=True) if asset_root else file.resolve().parent
    def asset(name):
        path = (directory/name).resolve(strict=True)
        require(path.is_relative_to(directory) and path.is_file(), '素材超出工程目录')
        return path

    shots = p['shots']
    require(shots and len({s['id'] for s in shots}) == len(shots), '镜头 ID 为空或重复')
    width, fps = PRESETS[preset]
    height = width*16//9
    duration = number(shots[-1]['end'], .5, 86400)
    cmd = [FF, '-v', 'error', '-n']
    filters, inputs, prev, problems, trimmed = [], [], 0, [], []
    in_idx = 0
    for i, shot in enumerate(shots):
        require(shot['start'] == prev, '镜头时间轴存在重叠或空隙')
        stop = number(shot['end'], prev+.2, duration)
        prev = stop
        source = asset(shot['source'])
        info = probe(source)
        if is_image(source):
            require(info['width'] and info['height'], '静帧图片无法解码')
            inputs.append(dict(id=shot['id'], source=shot['source'], sha256=sha256_file(source), **info))
            try:
                frames, t, z0, z1, dissolve_at, dissolve_duration = still_timing(shot, fps)
            except ValueError as error:
                where = shot['source'] if str(error).startswith(shot['id']) else f'{shot["id"]}（{shot["source"]}）'
                problems.append(f'{where}：{error}')
                continue
            idx_a = in_idx
            in_idx += 1
            cmd += local_input(source)
            if 'end_source' in shot:
                end_src = asset(shot['end_source'])
                end_info = probe(end_src)
                require(end_info['width'] and end_info['height'], '叠化尾图无法解码')
                inputs.append(dict(id=shot['id'], role='end_source', source=shot['end_source'],
                                   sha256=sha256_file(end_src), **end_info))
                idx_b = in_idx
                in_idx += 1
                cmd += local_input(end_src)
                filters.append(_still_filter(idx_a, width, height, frames, fps, z0, z1) + f',format=rgba[va{i}]')
                filters.append(_still_filter(idx_b, width, height, frames, fps, z0, z1)
                               + f',format=rgba,fade=t=in:st={dissolve_at:.4f}:d={dissolve_duration:.4f}:alpha=1[vb{i}]')
                filters.append(f'[va{i}][vb{i}]overlay=shortest=1:format=auto,trim=end_frame={frames},format=yuv420p[v{i}]')
            else:
                filters.append(_still_filter(idx_a, width, height, frames, fps, z0, z1)
                               + f',trim=end_frame={frames},format=yuv420p[v{i}]')
            filters.append(f'anullsrc=r=48000:cl=stereo,aformat=channel_layouts=stereo,atrim=duration={t}[a{i}]')
            continue
        require(info['video'], '镜头缺少视频')
        inputs.append(dict(id=shot['id'], source=shot['source'], sha256=sha256_file(source), **info))
        # Report every unusable cut at once instead of stopping at the first one on each retry.
        try:
            # Workbench slices use the same source clock as the interactive preview.
            # Unretimed short clips hold their last frame; never stretch audio to fill.
            if 'workbench_window' in shot:
                w = shot['workbench_window']
                whole = number(w['whole'], .2, 86400)
                lo = number(w['in'], 0, whole)
                hi = number(w['out'], lo+.199999, whole)
                base_in = number(shot.get('source_in', 0), 0, info['video'])
                base_out = min(number(shot.get('source_out', info['video']), base_in+.01, info['video']+3/fps), info['video'])
                held = number(shot.get('hold_end', 0), 0, whole-.199999)
                authored = any(k in shot for k in ('source_in','source_out','hold_end'))
                rate = (base_out-base_in)/(whole-held) if authored else 1
                a = base_in + lo*rate
                b = min(base_out,base_in+hi*rate)
                if b <= a+.01:
                    raise ValueError(shot['id']+' 完全落在尾帧定格内，请保留至少 0.2 秒动态素材')
                hold = max(0, hi-lo-(b-a)/rate)
                shot = dict(shot,source_in=a,source_out=b,hold_end=hold)
            a, b, frames, rate = shot_timing(shot, fps, info['video'])
        except ValueError as error:
            where = shot['source'] if str(error).startswith(shot['id']) else f'{shot["id"]}（{shot["source"]}）'
            problems.append(f'{where}：{error}')
            continue
        if b != shot.get('source_out', b):
            trimmed.append(dict(id=shot['id'], source_out=shot['source_out'], used=b))
        t = frames/fps
        hold_end = float(shot.get('hold_end', 0))
        play_t = (frames - round(hold_end*fps)) / fps
        idx = in_idx
        in_idx += 1
        cmd += local_input(source)
        motion = f'minterpolate=fps={fps},' if interpolate else ''
        pad_dur = hold_end + 0.5
        filters.append(f'[{idx}:v]trim=start={a}:end={b},settb=AVTB,setpts=(PTS-STARTPTS)/{rate},'
                       f'{motion}fps={fps},tpad=stop_mode=clone:stop_duration={pad_dur:.3f},trim=end_frame={frames},'
                       f'scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,'
                       f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v{i}]')
        sound = (f'[{idx}:a]atrim=start={a}:end={b},asetpts=PTS-STARTPTS,aresample=48000,atempo={rate},'
                 if info['audio'] else 'anullsrc=r=48000:cl=stereo,')
        fade_out_st = max(0.0, play_t - .12)
        filters.append(sound+f'aformat=channel_layouts=stereo,apad,atrim=duration={t},afade=in:d=0.06,afade=out:st={fade_out_st:.3f}:d=0.1[a{i}]')
    require(not problems, '以下镜头取段无效，请一次修正后重试：\n'+'\n'.join(problems))
    n = len(shots)
    filters.append(''.join(f'[v{i}][a{i}]' for i in range(n))+f'concat=n={n}:v=1:a=1[v][fx]')
    video_label = 'v'
    visual_overlays = [item for item in p.get('overlays', []) if 'source' in item or 'card' in item]
    rendered_cards = []
    rendered_sfx = []
    sfx_items = validate_sfx_list(p.get('sfx', []), duration) if 'sfx' in p else []
    bgm_drops = validate_bgm_drops(p.get('bgm_drops', []), duration) if 'bgm_drops' in p else []
    needs_stage = any('card' in item for item in visual_overlays) or any('preset' in item for item in sfx_items)
    card_stage = Path(tempfile.mkdtemp(prefix='.cards-', dir=out)) if needs_stage else None
    try:
        if visual_overlays:
            filters.append(f'[{video_label}]settb=1/{fps},setpts=N[vbase]')
            video_label = 'vbase'
        for k, ov in enumerate(visual_overlays):
            modes = [m for m in ('text', 'source', 'card') if m in ov]
            require(len(modes) == 1, '叠层不能同时指定 text、source 或 card；须且仅能指定其中之一')
            card_anim_hold = 0.0
            if 'card' in ov:
                cinfo = card_layout_bounds(ov, duration)
                ov_start, ov_end = cinfo['start'], cinfo['end']
                ov_dur = ov_end - ov_start
                target_w = max(2, round(cinfo['ref_w'] * width / 1080))
                x_expr = str(round(cinfo['img_x1'] * width / 1080))
                y_expr = str(round(cinfo['img_y1'] * height / 1920))
                fade_in = number(cinfo['fade_in'], 0, ov_dur)
                fade_out = number(cinfo['fade_out'], 0, ov_dur)
                if cinfo.get('animated'):
                    ov_src = card_stage / f'card-{k:02d}-{cinfo["digest"]}.mov'
                    ameta = _overlay_cards_mod().write_animated_card_mov(ov, cinfo, ov_src, fps, FF)
                    card_anim_hold = max(0.0, ov_dur - ameta['anim_seconds']) + 0.25
                    is_img = False
                else:
                    ov_src = card_stage / f'card-{k:02d}-{cinfo["digest"]}.png'
                    cinfo['img'].save(ov_src, format='PNG')
                    is_img = True
                rendered_cards.append(dict(index=k, kind=ov['card']['kind'], start=ov_start, end=ov_end,
                                           animated=bool(cinfo.get('animated')),
                                           bounds=cinfo['bounds'], digest=cinfo['digest']))
            else:
                ov_start = number(ov['start'], 0, duration)
                ov_end = number(ov['end'], ov_start + .01, duration)
                ov_dur = ov_end - ov_start
                ov_src = asset(ov['source'])
                ov_info = probe(ov_src)
                require(ov_info['width'] and ov_info['height'], '叠层素材无法解码')
                inputs.append(dict(overlay=ov['source'], start=ov_start, end=ov_end,
                                   sha256=sha256_file(ov_src), **ov_info))
                ref_w = number(ov.get('width', ov_info['width']), 16, 1080)
                target_w = max(2, round(ref_w * width / 1080))
                ref_x = number(ov.get('x', 540), 0, 1080)
                ref_y = number(ov.get('y', 220), 0, 1920)
                x_expr = f'{round(ref_x * width / 1080)}-w/2'
                y_expr = str(round(ref_y * height / 1920))
                fade_in = number(ov.get('fade_in', 0), 0, ov_dur)
                fade_out = number(ov.get('fade_out', 0), 0, ov_dur)
                is_img = is_image(ov_src)
            ov_idx = in_idx
            in_idx += 1
            if is_img:
                cmd += ['-loop', '1', '-t', f'{ov_dur:.4f}', *local_input(ov_src)]
                chain = f'[{ov_idx}:v]fps={fps},scale={target_w}:-1:flags=lanczos,format=rgba'
            elif card_anim_hold > 0:
                cmd += local_input(ov_src)
                chain = (f'[{ov_idx}:v]fps={fps},tpad=stop_mode=clone:stop_duration={card_anim_hold:.4f},'
                         f'trim=duration={ov_dur:.4f},setpts=PTS-STARTPTS,scale={target_w}:-1:flags=lanczos,format=rgba')
            else:
                cmd += local_input(ov_src)
                chain = f'[{ov_idx}:v]trim=duration={ov_dur:.4f},setpts=PTS-STARTPTS,fps={fps},scale={target_w}:-1:flags=lanczos,format=rgba'
            if fade_in > 0:
                chain += f',fade=t=in:st=0:d={fade_in:.4f}:alpha=1'
            if fade_out > 0:
                chain += f',fade=t=out:st={max(0.0, ov_dur - fade_out):.4f}:d={fade_out:.4f}:alpha=1'
            chain += f',setpts=PTS+{ov_start:.4f}/TB[ov{k}]'
            filters.append(chain)
            next_label = f'vov{k}'
            filters.append(
                f'[{video_label}][ov{k}]overlay=x={x_expr}:y={y_expr}:eof_action=pass:format=auto'
                f":enable='between(t,{ov_start:.4f},{ov_end:.4f})'[{next_label}]"
            )
            video_label = next_label
        features = run(FF, '-hide_banner', '-filters')
        require(' ass ' in features, '需要带 libass 的 FFmpeg，可设置 FFMPEG 指向完整版本')
        subtitles(p, out)
        # Each shot/media overlay already targets the preset fps. A second fps
        # filter treats concat's terminal PTS as EOF and loses the final frame.
        target_frames = round(duration*fps)
        filters.append(f'[{video_label}]ass=film.ass,fade=out:st={duration-.4}:d=0.4[out]')
        effects = number(p.get('effects_db', -17), -100, 12)
        filters.append(f'[fx]volume={effects}dB[effects]')
        labels = '[effects]'
        for name in ('voiceover', 'bgm'):
            if name not in p:
                continue
            path = asset(p[name])
            audio = probe(path)['audio']
            inputs.append(dict(track=name, sha256=sha256_file(path), duration=audio))
            delay = number(p.get(name+'_start', 0), 0, duration)
            require(audio and (name != 'voiceover' or delay+audio <= duration+.02), '缺少音频或会截断旁白')
            trim = f",atrim=duration={number(p['bgm_limit'], .01, 86400)}" if name == 'bgm' and 'bgm_limit' in p else ''
            shift = f',adelay={round(delay*48000)}S:all=1' if delay else ''
            cmd += local_input(path)
            gain = number(p.get(name+'_db', -18 if name == 'bgm' else 0), -100, 12)
            drops_chain = ''
            if name == 'bgm' and bgm_drops:
                for d in bgm_drops:
                    s, e, g_db, fd = d['start'], d['end'], d['gain_db'], d['fade']
                    r = 0.0 if g_db <= -95 else (10.0 ** (g_db / 20.0))
                    expr = (
                        f"if(between(t,{s:.4f},{s+fd:.4f}),1-({1-r:.6f})*(t-{s:.4f})/{fd:.4f},"
                        f"if(between(t,{s+fd:.4f},{e-fd:.4f}),{r:.6f},"
                        f"if(between(t,{e-fd:.4f},{e:.4f}),{r:.6f}+({1-r:.6f})*(t-{e-fd:.4f})/{fd:.4f},1)))"
                    )
                    drops_chain += f",volume='{expr}':eval=frame"
            fade = f',afade=out:st={max(0,duration-1.5)}:d={min(1.5,duration)}' if name == 'bgm' else ''
            filters.append(f'[{in_idx}:a]{trim.lstrip(",")}{"," if trim else ""}aresample=48000,aformat=channel_layouts=stereo{shift},volume={gain}dB{drops_chain}{fade}[{name}]')
            labels += f'[{name}]'
            in_idx += 1
        # Additional author tracks: one independent media window per clip. Trim before
        # applying fades, and delay after fading, so envelopes use local clip time.
        audio_clips = p.get('audio_clips', [])
        require(isinstance(audio_clips, list) and len(audio_clips) <= 64, '音频片段过多或无效')
        for i, clip in enumerate(audio_clips):
            path = asset(clip['source'])
            require(clip['role'] in ('voice','bgm','sfx'), '音频角色无效')
            seconds = probe(path)['audio']
            require(seconds and seconds > 0, '素材缺少音频流')
            start = number(clip['start'], 0, duration)
            a = number(clip['source_in'], 0, seconds)
            b = number(clip['source_out'], a, seconds+.001)
            length = round(b-a, 6)
            require(length >= .01 and start+length <= duration+.000001, '音频源窗或画面放置超界')
            gain = number(clip['gain_db'], -60, 0)
            fade_in = number(clip['fade_in'], 0, length)
            fade_out = number(clip['fade_out'], 0, length)
            require(fade_in+fade_out <= length+.000001, '淡入淡出长度超过音频片段')
            chain = [f'[{in_idx}:a:0]aresample=48000', 'asetpts=PTS-STARTPTS', 'aformat=channel_layouts=stereo',
                     f'atrim=start_sample={round(a*48000)}:end_sample={round(b*48000)}', 'asetpts=PTS-STARTPTS', f'volume={gain}dB']
            if fade_in:
                chain.append(f'afade=t=in:ss=0:ns={max(1,round(fade_in*48000))}')
            if fade_out:
                chain.append(f'afade=t=out:ss={round((length-fade_out)*48000)}:ns={max(1,round(fade_out*48000))}')
            if start:
                chain.append(f'adelay={round(start*48000)}S:all=1')
            label = f'[authored{i}]'
            filters.append(','.join(chain)+label)
            cmd += local_input(path)
            inputs.append(dict(track=clip['role'], clip_id=clip['id'], source=clip['source'], sha256=sha256_file(path), duration=seconds))
            labels += label
            in_idx += 1
        synth_cache = {}
        for m, sfx in enumerate(sfx_items):
            at = sfx['at']
            remain = max(0.02, duration - at)
            if 'preset' in sfx:
                p_name = sfx['preset']
                if p_name not in synth_cache:
                    wav_p = card_stage / f'sfx-{p_name}.wav'
                    synth_cache[p_name] = _sfx_synth_mod().write_sfx_wav(p_name, wav_p)
                smeta = synth_cache[p_name]
                sfx_path = Path(smeta['path'])
                raw_dur = smeta['duration']
                rendered_sfx.append(dict(index=m, preset=p_name, at=at, gain_db=sfx['gain_db'], sha256=smeta['sha256']))
            else:
                sfx_path = asset(sfx['source'])
                raw_dur = probe(sfx_path)['audio']
                require(raw_dur and raw_dur > 0, f"音效素材缺少音频流：{sfx['source']}")
                inputs.append(dict(track='sfx', source=sfx['source'], at=at, sha256=sha256_file(sfx_path), duration=raw_dur))
            play_len = min(raw_dur, remain, sfx['duration'] if sfx['duration'] is not None else remain)
            require(play_len >= 0.02, f'sfx[{m}] 可播放时长过短')
            fi = min(sfx['fade_in'], play_len * 0.5)
            fo = min(sfx['fade_out'], play_len - fi)
            schain = [
                f'[{in_idx}:a:0]aresample=48000',
                'asetpts=PTS-STARTPTS',
                'aformat=channel_layouts=stereo',
                f'atrim=duration={play_len:.4f}',
                'asetpts=PTS-STARTPTS',
                f"volume={sfx['gain_db']}dB",
            ]
            if fi > 0:
                schain.append(f'afade=t=in:st=0:d={fi:.4f}')
            if fo > 0:
                schain.append(f'afade=t=out:st={max(0.0, play_len - fo):.4f}:d={fo:.4f}')
            if at > 0:
                schain.append(f'adelay={round(at * 48000)}S:all=1')
            slabel = f'[sfx{m}]'
            filters.append(','.join(schain) + slabel)
            cmd += local_input(sfx_path)
            labels += slabel
            in_idx += 1
        normalize = ''
        if 'target_lufs' in p:
            target = number(p['target_lufs'], -35, -10)
            peak = number(p.get('peak_db', -1.5), -9, 0)
            normalize = f'loudnorm=I={target}:TP={peak}:LRA=11,aresample=48000,'
        filters.append(labels+f'amix=inputs={labels.count("[")}:normalize=0,{normalize}alimiter=limit=0.88:level=0:latency=1,atrim=end={duration},asetpts=PTS-STARTPTS[a]')
        edit_record = dict(project=p, inputs=inputs, preset=preset, interpolate=interpolate)
        if rendered_cards:
            edit_record['cards'] = rendered_cards
        if rendered_sfx:
            edit_record['sfx'] = rendered_sfx
        if bgm_drops:
            edit_record['bgm_drops'] = bgm_drops
        save(out/'edit.json', edit_record)
        run(*cmd, '-filter_complex', ';'.join(filters), '-map', '[out]', '-map', '[a]',
            '-frames:v', str(target_frames),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '224k', '-movflags', '+faststart', 'film.mp4', cwd=out)
    finally:
        if card_stage is not None and card_stage.exists():
            import shutil as _shutil
            _shutil.rmtree(card_stage, ignore_errors=True)
    if os.getenv('STUDIO_RENDER_PHASES') == '1':
        print('STUDIO_RENDER_PHASE validating', file=sys.stderr, flush=True)
    result = validate(out/'film.mp4', out, shots, dict(source_out_trimmed=trimmed) if trimmed else None)
    require(abs(result['video']-duration) <= .1, '渲染时长偏差过大')
    require(result['frames'] == target_frames, f'渲染帧数错误：预期 {target_frames}，实得 {result["frames"]}')
    return result


DEFAULT_STYLE = dict(size=86, bgm_db=-18, effects_db=-17)
STYLES = {
    'science': DEFAULT_STYLE.copy(),
    'travel': dict(size=72, bgm_db=-14, effects_db=-9),
    'tutorial': dict(size=80, bgm_db=-22, effects_db=-24),
}


def render_playback(file, out, asset_root):
    """Ephemeral monitor proxy. Video/audio alone use the timeline frame clock;
    subtitles remain an editable browser overlay. No export-only effects."""
    p = json.loads(file.read_text(encoding='utf8'))
    directory = asset_root.resolve(strict=True)
    def asset(name):
        path = (directory/name).resolve(strict=True)
        require(path.is_relative_to(directory) and path.is_file(), '素材超出工程目录')
        return path
    width, height, fps = 360, 640, 24
    frames = p['frames']
    require(p['fps'] == fps and 1 <= frames <= 900*fps, '预览时长无效')
    duration = frames/fps
    import concurrent.futures
    import shutil
    segment_dir = out/'segments'
    segment_dir.mkdir()
    # Bounded per-cut decoders: never keep 30x 1080p/4K inputs resident
    # in the final mixer. Encode one low-resolution clip, then stream-copy.
    warnings = set()
    def render_segment(item):
        i, shot = item
        path = segment_dir/f'{i:04d}.mp4'
        count = shot['end'] - shot['start']
        require(count > 0, '预览片段无可播放帧')
        command = [FF, '-nostdin', '-v', 'error', '-n', '-filter_threads', '2']
        if shot.get('blank'):
            command += ['-f','lavfi','-i',f'color=c=black:s={width}x{height}:r={fps}']
            prefix = 'null'
        else:
            src = asset(shot['source'])
            info = probe(src, capture_error=True)
            require(info['width'] and info['height'] and info['width']*info['height']<=60_000_000, '预览素材尺寸过大')
            command += ['-threads','2',*local_input(src)]
            info_video = info['video']
            if is_image(src):
                prefix = f'setpts=PTS-STARTPTS,fps={fps},tpad=stop_mode=clone:stop_duration={count/fps}'
            else:
                require(info_video and info_video > 0, '视频无法解码')
                whole = shot['whole']
                a = max(0, shot.get('source_in', 0))
                b = min(info_video, shot.get('source_out', info_video))
                require(a < b, '视频取段超界')
                authored = any(k in shot for k in ('source_in','source_out','hold_end'))
                rate = (b-a)/max(.2,whole-shot.get('hold_end',0)) if authored else 1
                rate = rate if .25 <= rate <= 4 else 1
                # Respect the selected source window on tail holds and postroll.
                b = min(b, a + shot['endOffset']*rate)
                require(a < b, '预览取段无效')
                source_fps = float(Fraction(info['fps'])) if info['fps'] and info['fps']!='0/0' else 24
                lo = min(a + shot['offset']*rate, max(a, b-max(.05,1/max(source_fps,.01))))
                hi = min(b, lo + count/fps*rate)
                require(lo < hi, '预览取段无效')
                prefix = (f'trim=start={lo}:end={hi},settb=AVTB,setpts=(PTS-STARTPTS)/{rate},'
                          f'fps={fps},tpad=stop_mode=clone:stop_duration={count/fps}')
        vf = prefix+f',trim=end_frame={count},scale={width}:{height}:force_original_aspect_ratio=decrease:' \
                    f'force_divisible_by=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p'
        subprocess.run([*command, '-xerror', '-an', '-vf', vf, '-frames:v',str(count),'-c:v','libx264','-preset','ultrafast',
            '-threads','2','-crf','25','-maxrate','1000k','-bufsize','2000k','-g',str(fps*2),
            '-pix_fmt','yuv420p','-video_track_timescale','24000','-fs',str(128*1024*1024),path],
            text=True,capture_output=True,check=True)
        return path
    def tolerant_segment(item):
        try:
            return render_segment(item)
        except subprocess.CalledProcessError as e:
            invalid_media = e.returncode==1 and re.search(
                r'invalid data found when processing input|moov atom not found|error while decoding stream|invalid png signature|invalid nal unit|end of file',
                e.stderr or '', re.I)
            if not invalid_media or re.search(r'no space left|permission denied|cannot allocate memory|input/output error', e.stderr or '', re.I) or item[1].get('blank'):
                raise
            warnings.add('decode-picture')
            (segment_dir/f'{item[0]:04d}.mp4').unlink(missing_ok=True)
            return render_segment((item[0],dict(item[1],blank=True)))
    try:
        # Process at most two clips at a time; stop submitting new clips on
        # the first error. All subprocesses inherit the owned job process group.
        segment_files=[]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            for start in range(0,len(p['shots']),2):
                batch=list(enumerate(p['shots'][start:start+2],start))
                segment_files.extend(pool.map(tolerant_segment,batch))
                require(sum(path.stat().st_size for path in segment_files)<=128*1024*1024, '预览文件超过上限')
        manifest=out/'segments.txt'
        manifest.write_text(''.join(f"file 'segments/{path.name}'\nduration {(shot['end']-shot['start'])/fps:.9f}\n" for path,shot in zip(segment_files,p['shots'])),encoding='ascii')
        cmd=[FF,'-nostdin','-v','error','-n','-filter_complex_threads','2','-f','concat','-safe','1',
             '-protocol_whitelist','file,pipe','-i',manifest]
        filters,index=[],1
        filters.append(f'anullsrc=r=48000:cl=stereo,atrim=duration={duration}[silence]')
        labels = '[silence]'
        for i, clip in enumerate(p['audio']):
            src = asset(clip['source'])
            cmd += ['-threads','2',*local_input(src)]
            length = clip['sourceOut']-clip['sourceIn']
            chain = [f'[{index}:a:0]aresample=48000', 'asetpts=PTS-STARTPTS', 'aformat=channel_layouts=stereo',
                     f'atrim=start_sample={round(clip["sourceIn"]*48000)}:end_sample={round(clip["sourceOut"]*48000)}',
                     'asetpts=PTS-STARTPTS', f'volume={clip["gainDb"]}dB']
            if clip['fadeIn']:
                chain.append(f'afade=t=in:ss=0:ns={max(1,round(clip["fadeIn"]*48000))}')
            if clip['fadeOut']:
                chain.append(f'afade=t=out:ss={round((length-clip["fadeOut"])*48000)}:ns={max(1,round(clip["fadeOut"]*48000))}')
            if clip['start']:
                chain.append(f'adelay={round(clip["start"]*48000)}S:all=1')
            filters.append(','.join(chain)+f'[a{i}]')
            labels += f'[a{i}]'
            index += 1
        filters.append(labels+f'amix=inputs={labels.count("[")}:normalize=0,alimiter=limit=0.98:level=0:latency=1,atrim=end={duration},asetpts=PTS-STARTPTS[a]')
        run(*cmd,'-filter_complex',';'.join(filters),'-map','0:v:0','-map','[a]',
            '-c:v','copy','-c:a','aac','-b:a','96k','-fs',str(128*1024*1024),'-movflags','+faststart','film.mp4',cwd=out)
    finally:
        shutil.rmtree(segment_dir, ignore_errors=True)
        (out/'segments.txt').unlink(missing_ok=True)
    save(out/'warnings.json',sorted(warnings))
    info = probe(out/'film.mp4')
    require(info['width']==width and info['height']==height and info['frames']==frames
            and info['video'] and info['audio'] and abs(info['video']-info['audio'])<=.1
            and abs(info['video']-duration)<=.1, '预览音视频时长或规格错误')
    return info


def moving_watermark(label, opacity, bottom, duration, seed):
    rng = random.Random(seed)
    margin = max(220, len(label)*27)
    spread = min(.04, opacity/2, 1-opacity)

    def point():
        return (rng.randint(margin, 1080-margin), rng.randint(400, bottom),
                255*(1-rng.uniform(opacity-spread, opacity+spread)))

    # Join quadratic Bézier arcs at midpoints. Convex interpolation keeps the
    # entire curve inside the safe rectangle, including short final segments.
    start, control = point(), point()
    tick, stop = 0, round(duration*100)
    x, y, alpha = map(round, start)
    while tick < stop:
        target = point()
        end = tuple((a+b)/2 for a, b in zip(control, target))
        interval = rng.randint(300, 900)
        origin = tick
        while tick < min(origin+interval, stop):
            next_tick = min(tick+10, origin+interval, stop)
            t = (next_tick-origin)/interval
            t = t*t*(3-2*t)
            nx, ny, na = (round((1-t)**2*a+2*(1-t)*t*b+t*t*c)
                          for a, b, c in zip(start, control, end))
            yield (f'Dialogue: 0,{stamp(tick/100)},{stamp(next_tick/100)},Mark,,0,0,0,,'
                   + rf'{{\fs48\move({x},{y},{nx},{ny})\alpha&H{alpha:02X}&\t(\alpha&H{na:02X}&)}}{label}')
            tick, x, y, alpha = next_tick, nx, ny, na
        start, control = end, target


def watermark_plan(args):
    source = args.path.resolve()
    episode, _ = episode_workspace(args.path)
    local_root = episode.parent.resolve() if episode and args.config.resolve().is_relative_to(episode.parent.resolve()) else None
    info = probe(source)
    require(info['video'] and info['width']*16 == info['height']*9, '需要 9:16 竖屏母版')
    profiles = json.loads(args.config.read_text(encoding='utf8'))
    require(isinstance(profiles, dict) and profiles, '水印配置需要平台对象')
    require(args.all or args.platform in profiles, '未配置该平台')
    seed = args.seed if args.seed is not None else int.from_bytes(os.urandom(8), 'big')
    duration = info['video']
    # VideoKit captions use bottom-centred ASS positions in 1080x1920 coordinates.
    ass = source.with_suffix('.ass')
    bottom = 1360
    if ass.exists():
        content = ass.read_text(encoding='utf8')
        positions = re.findall(r'Dialogue: 0,.*?\\pos\(540,([\d.]+)\)', content)
        if positions:
            margin = 220
            if r'\N' in content:
                style = re.search(r'Style: Main,[^,]+,([\d.]+),', content)
                margin = max(margin, int(float(style[1])*2.4)+64 if style else 300)
            bottom = min(bottom, int(min(map(float, positions)))-margin)
    plans = {}
    owners, aliases = {}, {}
    selected = getattr(args, 'platforms', None)
    for platform in (selected if selected is not None else (profiles if args.all else [args.platform])):
        p = profiles[platform]
        require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_-]*', platform) and isinstance(p, dict), '平台名或配置无效')
        require(set(p) <= {'name', 'id', 'logo', 'logo_position', 'brand_opacity', 'moving_opacity'}, '未知水印字段')
        brand = number(p.get('brand_opacity', .55), 0, 1)
        moving = number(p.get('moving_opacity', .16), 0, 1)
        position = p.get('logo_position', 'top-right')
        require(position in ('top-right', 'top-left', 'bottom-right', 'bottom-left'),
                f'{platform}.logo_position 仅支持 top-right、top-left、bottom-right、bottom-left')
        logo = None
        if brand and 'logo' in p:
            require(isinstance(p['logo'], str), 'logo 需为 PNG 路径')
            logo = (args.config.parent/p['logo']).resolve()
            require(not local_root or logo.is_relative_to(local_root), '水印品牌图超出本工作区')
            require(logo.is_file() and logo.suffix.lower() == '.png', f'需要 PNG 品牌图 {logo}')
        require(brand or moving, '至少启用一层水印')
        require(not moving or bottom >= 480, '字幕位置过高，移动区域不足')
        font = 'PingFang SC' if sys.platform == 'darwin' else 'Noto Sans CJK SC'
        lines = [f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Mark,{font},40,&H00FFFFFF,&H00FFFFFF,&H00132234,&H00132234,-1,0,0,0,100,100,1,0,1,1.4,0,5,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"""]
        for field, opacity in [('name', brand), ('id', moving)]:
            if not opacity or (field == 'name' and logo):
                continue
            label = p.get(field)
            require(isinstance(label, str) and label.strip() and len(label) <= 12 and
                    not re.search(r'[{}\\\x00-\x1f]', label), f'{platform}.{field} 需为 1–12 个有效字符')
            alpha = rf'\alpha&H{round(255*(1-opacity)):02X}&'
            if field == 'name':
                lines.append(f'Dialogue: 1,{stamp(0)},{stamp(duration)},Mark,,0,0,0,,'
                             + rf'{{\an7\pos(48,160){alpha}}}{label}')
                continue
            lines.extend(moving_watermark(label, opacity, bottom, duration, seed))
        script = '\n'.join(lines)+'\n'
        # A shared moving ID is not enough: stationary text, logo and opacity can differ.
        if moving:
            key = (logo, position if logo else None, brand if logo else None, script)
            owner = owners.setdefault(key, platform)
            if owner != platform:
                aliases[platform] = owner
                print(f'{platform} 与 {owner} 的水印完全一致，共用 {owner} 输出', file=sys.stderr)
                continue
        plans[platform] = logo, position, brand, script

    return source, info, seed, plans, aliases


def watermark_identity(source, config, seed, plans, aliases):
    return dict(master=sha256_file(source), config=sha256_file(config), seed=seed, aliases=aliases,
                logos={key: sha256_file(logo) for key, (logo, *_) in plans.items() if logo})


def watermark(args):
    merge = getattr(args, 'merge', False)
    require(not merge or (args.output is not None and not args.all), '--merge 须配合指定输出目录与单平台 --platform 使用')
    source, info, seed, plans, aliases = watermark_plan(args)
    duration = info['video']
    receipt = watermark_identity(source, args.config, seed, plans, aliases)
    receipt['files'] = {}
    ext = 'jpg' if args.preview else 'mp4'
    prior = None
    if merge:
        out = args.output
        prior_file = out/'watermarks.json'
        require(out.is_dir() and prior_file.is_file(), '--merge 目标目录须已存在且包含 watermarks.json')
        prior = json.loads(prior_file.read_text(encoding='utf8'))
        require(prior.get('master') == receipt['master'], '合并水印失败：母版指纹与已有水印不一致')
        existing_exts = {Path(name).suffix.lstrip('.') for name in prior.get('files', {})}
        require(not existing_exts or existing_exts == {ext}, '合并水印失败：预览与正式目录不能混用')
        for platform in (*plans, *aliases):
            require(f'{platform}.{ext}' not in prior.get('files', {}) and platform not in prior.get('aliases', {}),
                    f'平台 {platform} 已存在，不能静默覆盖')
    elif args.output:
        out = args.output
        out.mkdir(parents=True)
    else:
        out = Path(tempfile.mkdtemp(prefix='watermarked-', dir=source.parent))
    if merge:
        created = []
        try:
            for platform in plans:
                sf = out/f'seed-{platform}.txt'
                sf.write_text(f'{seed}\n', encoding='utf8')
                created.append(sf)
            for platform, (logo, position, brand, script) in plans.items():
                ass_file = out/f'{platform}.ass'
                out_file = out/f'{platform}.{ext}'
                require(not out_file.exists(), f'输出文件已存在，不能静默覆盖：{out_file.name}')
                ass_file.write_text(script, encoding='utf8')
                created.append(ass_file)
                created.append(out_file)
                cmd = [FF, '-v', 'error', '-n', '-i', source]
                graph = f'[0:V:0]ass={platform}.ass'
                if logo:
                    cmd += ['-i', logo]
                    width = round(info['width']*.30)
                    x = 'W*0.04' if position.endswith('left') else 'W-w-W*0.04'
                    y = 'H*0.012' if position.startswith('top') else 'H-h-H*0.012'
                    graph = (f'[1:v]scale={width}:-1:flags=lanczos,format=rgba,colorchannelmixer=aa={brand}[logo];'
                             + graph + f'[video];[video][logo]overlay={x}:{y}')
                if args.preview:
                    graph += f',fps={4/duration},scale=540:-2,tile=2x2'
                cmd += ['-filter_complex', graph+'[out]', '-map', '[out]']
                if args.preview:
                    cmd += ['-frames:v', '1', '-update', '1', f'{platform}.jpg']
                else:
                    cmd += ['-map', '0:a?', '-c:a', 'copy', '-c:v', 'libx264',
                            '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
                            f'{platform}.mp4']
                run(*cmd, cwd=out)
                receipt['files'][cmd[-1]] = sha256_file(out_file)
                print(out_file)
        except Exception:
            for path in reversed(created):
                path.unlink(missing_ok=True)
            raise
        merged = dict(prior)
        merged['config'] = receipt['config']
        merged['logos'] = {**prior.get('logos', {}), **receipt['logos']}
        merged['aliases'] = {**prior.get('aliases', {}), **receipt['aliases']}
        merged['files'] = {**prior.get('files', {}), **receipt['files']}
        platform_seeds = dict(prior.get('platform_seeds', {}))
        for platform in plans:
            platform_seeds[platform] = seed
        merged['platform_seeds'] = platform_seeds
        tmp = out/f'watermarks.json.{os.getpid()}'
        save(tmp, merged)
        tmp.replace(out/'watermarks.json')
        return
    (out/'seed.txt').write_text(f'{seed}\n', encoding='utf8')
    for platform, (logo, position, brand, script) in plans.items():
        (out/f'{platform}.ass').write_text(script, encoding='utf8')
        cmd = [FF, '-v', 'error', '-n', '-i', source]
        graph = f'[0:V:0]ass={platform}.ass'
        if logo:
            cmd += ['-i', logo]
            width = round(info['width']*.30)
            x = 'W*0.04' if position.endswith('left') else 'W-w-W*0.04'
            y = 'H*0.012' if position.startswith('top') else 'H-h-H*0.012'
            graph = (f'[1:v]scale={width}:-1:flags=lanczos,format=rgba,colorchannelmixer=aa={brand}[logo];'
                     + graph + f'[video];[video][logo]overlay={x}:{y}')
        if args.preview:
            graph += f',fps={4/duration},scale=540:-2,tile=2x2'
        cmd += ['-filter_complex', graph+'[out]', '-map', '[out]']
        if args.preview:
            cmd += ['-frames:v', '1', '-update', '1', f'{platform}.jpg']
        else:
            cmd += ['-map', '0:a?', '-c:a', 'copy', '-c:v', 'libx264',
                    '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
                    f'{platform}.mp4']
        run(*cmd, cwd=out)
        receipt['files'][cmd[-1]] = sha256_file(out/cmd[-1])
        print(out/cmd[-1])
    save(out/'watermarks.json', receipt)


def empty_project(path, style=None):
    _, ws = episode_workspace(path)
    defaults = ws.get('defaults', {}) if ws else {}
    style = style or defaults.get('style', 'science')
    preset = defaults.get('exportPreset', 'standard')
    require(style in STYLES and preset in ('standard', 'enhanced'), '工作区默认风格或导出规格无效')
    return dict(shots=[], captions=[], overlays=[], keywords=[], **STYLES[style], **({'exportPreset': preset} if ws else {}))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest='command', required=True)
    for name in ('init', 'align', 'probe', 'render', 'validate', 'playback'):
        sub = commands.add_parser(name)
        sub.add_argument('path', type=Path)
        if name in ('validate', 'render', 'align','playback'):
            sub.add_argument('output', type=Path)
        if name == 'probe':
            sub.add_argument('--target-seconds', type=float)
        if name == 'init':
            sub.add_argument('--style', choices=STYLES)
        if name == 'render':
            sub.add_argument('--preset', choices=PRESETS)
            sub.add_argument('--asset-root', type=Path, help='只从此目录读取已保存快照中的相对素材路径')
            sub.add_argument('--interpolate', action='store_true')
        if name == 'playback':
            sub.add_argument('--asset-root', type=Path, required=True)
        if name == 'align':
            sub.add_argument('--words', type=Path, required=True)
            sub.add_argument('--voice', type=Path, required=True)
            sub.add_argument('--lead-in', type=float, default=0.0, help='换镜气口画面先导秒数（J-cut，0..0.5）')
    sub = commands.add_parser('watermark')
    sub.add_argument('path', type=Path)
    sub.add_argument('output', type=Path, nargs='?')
    sub.add_argument('--config', type=Path, help='覆盖本期工作区的水印配置')
    sub.add_argument('--seed', type=int, help='复用输出目录 seed.txt 或 seed-<platform>.txt 中的随机种子')
    sub.add_argument('--preview', action='store_true')
    sub.add_argument('--merge', action='store_true', help='向已有平台版目录增量追加单个新平台')
    platforms = sub.add_mutually_exclusive_group(required=True)
    platforms.add_argument('--platform')
    platforms.add_argument('--all', action='store_true')
    args = cli.parse_args()
    if args.command == 'watermark':
        args.config = args.config or watermark_config(args.path)
        if args.config is None:
            cli.error('本期工作区未配置水印，请指定 --config')
        return watermark(args)
    if args.command == 'init':
        project = empty_project(args.path, args.style)
        args.path.mkdir(parents=True)
        (args.path/'assets').mkdir()
        save(args.path/'project.json', project)
    elif args.command == 'probe':
        info = probe(args.path)
        if args.target_seconds is not None:
            check_voice(info['audio'], args.target_seconds)
        print(json.dumps(info))
    elif args.command == 'align':
        result = align(args.path.read_text(encoding='utf8'), json.loads(args.words.read_text(encoding='utf8')), probe(args.voice)['audio'], lead_in=args.lead_in)
        save(args.output, result)
    else:
        args.output.mkdir(parents=True)
        try:
            info = (validate(args.path, args.output) if args.command == 'validate' else
                    render_playback(args.path, args.output, args.asset_root) if args.command == 'playback' else
                    render(args.path, args.output, args.preset, args.interpolate, args.asset_root))
        except Exception:
            # An empty folder would only block the retry under the same name.
            if not any(args.output.iterdir()):
                args.output.rmdir()
            raise
        print(json.dumps(info, ensure_ascii=False))


if __name__ == '__main__':
    main()
