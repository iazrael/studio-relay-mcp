"""Declarative overlay cards & knowledge capsules for vertical 1080x1920 videos.

Supports four declarative overlay components at 2x supersampled RGBA density:
- stat_compare: 1-row formula pill or 2-column metric comparison card
- badge: rounded frosted knowledge capsule; when `highlights` is specified,
  highlighted punch words automatically jump in size (~1.7x) and accent color
  (Carrier B knowledge-capsule style)
- pop_text: floating dark-stroked mixed-size jump text without a background box
  (Carrier A floating headline style)
- corner_note: lightweight low-contrast corner disclaimer / analogy tag
"""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
import subprocess
from PIL import Image, ImageDraw, ImageFilter, ImageFont

SCALE = 2
REF_W, REF_H = 1080, 1920
CARD_KINDS = {'stat_compare', 'badge', 'pop_text', 'corner_note', 'progress_compare', 'number_roll'}
ANIMATED_CARD_KINDS = frozenset({'progress_compare', 'number_roll'})
THEMES = {'light', 'dark'}
ACCENTS = {'warm', 'cool', 'mint', 'neutral'}
ALIGNS = {'center', 'left', 'right'}

PALETTES = {
    'light': {
        'bg': (255, 252, 246, 236),
        'border': (24, 42, 66, 28),
        'shadow': (14, 26, 44, 38),
        'text': (24, 39, 58, 255),
        'sub': (82, 99, 120, 238),
        'note': (98, 114, 134, 224),
        'divider': (24, 42, 66, 24),
        'corner_bg': (255, 252, 246, 182),
        'corner_text': (42, 58, 78, 218),
        'accents': {
            'warm': ((217, 102, 20, 255), (255, 238, 216, 236)),
            'cool': ((24, 116, 202, 255), (224, 241, 255, 236)),
            'mint': ((16, 138, 106, 255), (221, 247, 238, 236)),
            'neutral': ((45, 62, 84, 255), (236, 241, 247, 236)),
        },
    },
    'dark': {
        'bg': (15, 27, 46, 224),
        'border': (220, 236, 255, 66),
        'shadow': (4, 10, 22, 90),
        'text': (248, 251, 255, 255),
        'sub': (188, 206, 230, 242),
        'note': (164, 186, 214, 228),
        'divider': (210, 230, 255, 40),
        'corner_bg': (15, 27, 46, 168),
        'corner_text': (228, 238, 252, 220),
        'accents': {
            'warm': ((255, 218, 68, 255), (255, 198, 64, 48)),
            'cool': ((104, 216, 255, 255), (96, 204, 255, 48)),
            'mint': ((94, 238, 188, 255), (88, 224, 180, 48)),
            'neutral': ((232, 240, 250, 255), (210, 225, 245, 36)),
        },
    },
}

POP_STROKED_ACCENTS = {
    'warm': (255, 224, 72, 255),
    'cool': (108, 220, 255, 255),
    'mint': (102, 242, 192, 255),
    'neutral': (255, 255, 255, 255),
}


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _clean_text(value, label, max_len=64, allow_empty=False):
    _require(isinstance(value, str), f'{label} 须为字符串')
    s = value.strip()
    if allow_empty and not s:
        return ''
    _require(bool(s) and len(s) <= max_len and not re.search(r'[\r\n\x00-\x1f]', s),
             f'{label} 需为 1..{max_len} 个单行有效字符')
    return s


@lru_cache(maxsize=1)
def _discover_font_files():
    pingfang = None
    assets_v2 = Path('/System/Library/AssetsV2')
    if assets_v2.is_dir():
        found = sorted(assets_v2.rglob('PingFang.ttc'))
        if found:
            pingfang = found[-1]
    hiragino = Path('/System/Library/Fonts/Hiragino Sans GB.ttc')
    stheiti = Path('/System/Library/Fonts/STHeiti Medium.ttc')
    noto_reg = next((p for p in (
        Path('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'),
        Path('/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc'),
    ) if p.is_file()), None)
    noto_bold = next((p for p in (
        Path('/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'),
        Path('/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc'),
    ) if p.is_file()), None)
    return dict(pingfang=pingfang, hiragino=hiragino if hiragino.is_file() else None,
                stheiti=stheiti if stheiti.is_file() else None,
                noto_reg=noto_reg, noto_bold=noto_bold)


@lru_cache(maxsize=64)
def _font(weight, size_px):
    files = _discover_font_files()
    pf = files['pingfang']
    if pf is not None:
        idx = 11 if weight == 'bold' else (7 if weight == 'medium' else 3)
        return ImageFont.truetype(str(pf), size_px, index=idx)
    hg = files['hiragino']
    if hg is not None:
        idx = 2 if weight in ('bold', 'medium') else 0
        return ImageFont.truetype(str(hg), size_px, index=idx)
    if weight in ('bold', 'medium') and files['noto_bold'] is not None:
        return ImageFont.truetype(str(files['noto_bold']), size_px)
    if files['noto_reg'] is not None:
        return ImageFont.truetype(str(files['noto_reg']), size_px)
    if files['stheiti'] is not None:
        return ImageFont.truetype(str(files['stheiti']), size_px)
    return ImageFont.load_default(size_px)


def _normalize_highlights(highlights, default_accent):
    _require(isinstance(highlights, list), 'highlights 须为列表')
    mapping = {}
    for idx, item in enumerate(highlights):
        if isinstance(item, str):
            key = _clean_text(item, f'highlights[{idx}]', max_len=24)
            mapping[key] = default_accent
        elif isinstance(item, dict):
            _require(set(item) <= {'text', 'accent'}, f'highlights[{idx}] 包含未知字段')
            key = _clean_text(item.get('text'), f'highlights[{idx}].text', max_len=24)
            acc = item.get('accent', default_accent)
            _require(acc in ACCENTS, f'highlights[{idx}].accent 无效：{acc!r}')
            mapping[key] = acc
        else:
            raise ValueError(f'highlights[{idx}] 须为字符串或 {{text, accent}} 对象')
    return mapping


def _tokenize_mixed(title, hl_map):
    if not hl_map:
        return [(title, None)]
    keys = sorted(hl_map.keys(), key=len, reverse=True)
    pattern = re.compile('(' + '|'.join(re.escape(k) for k in keys) + ')')
    tokens = []
    for part in pattern.split(title):
        if not part:
            continue
        tokens.append((part, hl_map.get(part)))
    return tokens


def _measure_mixed_tokens(draw, tokens, f_base, f_hi, transition_gap):
    total = 0.0
    prev_is_hi = None
    widths = []
    for part, acc in tokens:
        is_hi = acc is not None
        if prev_is_hi is not None and prev_is_hi != is_hi:
            if not part[0].isspace():
                total += transition_gap
        font = f_hi if is_hi else f_base
        w = draw.textlength(part, font=font)
        widths.append((part, acc, is_hi, w))
        total += w
        prev_is_hi = is_hi
    return total, widths


def _card_surface(inner_w, inner_h, radius, bg, border, shadow_rgba, pad_shadow=18 * SCALE, border_w=max(2, round(1.5 * SCALE))):
    total_w = inner_w + pad_shadow * 2
    total_h = inner_h + pad_shadow * 2
    base = Image.new('RGBA', (total_w, total_h), (0, 0, 0, 0))
    if shadow_rgba[3] > 0:
        sh = Image.new('RGBA', (total_w, total_h), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        off_y = 4 * SCALE
        sd.rounded_rectangle(
            (pad_shadow, pad_shadow + off_y, pad_shadow + inner_w, pad_shadow + inner_h + off_y),
            radius=radius, fill=shadow_rgba
        )
        sh = sh.filter(ImageFilter.GaussianBlur(radius=7 * SCALE))
        base.alpha_composite(sh)
    fg = Image.new('RGBA', (total_w, total_h), (0, 0, 0, 0))
    fd = ImageDraw.Draw(fg)
    fd.rounded_rectangle(
        (pad_shadow, pad_shadow, pad_shadow + inner_w, pad_shadow + inner_h),
        radius=radius, fill=bg, outline=border, width=border_w
    )
    base.alpha_composite(fg)
    return base, pad_shadow



def is_animated_card(card):
    return isinstance(card, dict) and card.get('kind') in ANIMATED_CARD_KINDS


def _parse_value_parts(raw):
    m = re.match(r'^([^0-9+-]*?)([+-]?\d+(?:\.\d+)?)(.*)$', str(raw).strip())
    if not m:
        return None
    prefix, num_str, suffix = m.groups()
    decimals = len(num_str.split('.')[1]) if '.' in num_str else 0
    return prefix, float(num_str), decimals, suffix


def _ease_out_cubic(p):
    p = max(0.0, min(1.0, float(p)))
    return 1.0 - (1.0 - p) ** 3


def validate_card_spec(ov, duration):
    _require(isinstance(ov, dict), '叠层须为对象')
    _require('card' in ov and 'text' not in ov and 'source' not in ov, 'card 叠层不能同时指定 text 或 source')
    allowed_ov = {'start', 'end', 'x', 'y', 'align', 'fade_in', 'fade_out', 'card'}
    extra_ov = set(ov) - allowed_ov
    _require(not extra_ov, 'card 叠层包含未知字段：' + ', '.join(sorted(extra_ov)))
    start = ov.get('start')
    end = ov.get('end')
    _require(type(start) in (int, float) and 0 <= start <= duration, f'card start 超出范围：{start!r}')
    _require(type(end) in (int, float) and start + 0.01 <= end <= duration, f'card end 超出范围：{end!r}')
    card = ov['card']
    _require(isinstance(card, dict), 'card 字段须为对象')
    kind = card.get('kind')
    _require(kind in CARD_KINDS, f'card.kind 仅支持 {sorted(CARD_KINDS)}，收到 {kind!r}')
    theme = card.get('theme', 'light')
    _require(theme in THEMES, f'card.theme 仅支持 light 或 dark，收到 {theme!r}')
    accent = card.get('accent', 'warm')
    _require(accent in ACCENTS, f'card.accent 仅支持 {sorted(ACCENTS)}，收到 {accent!r}')

    default_align = 'left' if kind == 'corner_note' else 'center'
    align = ov.get('align', default_align)
    _require(align in ALIGNS, f'overlay align 仅支持 {sorted(ALIGNS)}')
    default_x = 56 if align == 'left' else (1024 if align == 'right' else 540)
    default_y = 186 if kind == 'corner_note' else 200
    x = ov.get('x', default_x)
    y = ov.get('y', default_y)
    _require(type(x) in (int, float) and 24 <= x <= 1056, f'card x 超出范围：{x!r}')
    _require(type(y) in (int, float) and 90 <= y <= 1780, f'card y 超出范围：{y!r}')

    if kind == 'corner_note':
        _require(set(card) <= {'kind', 'theme', 'accent', 'text'}, 'corner_note 包含未知字段')
        _clean_text(card.get('text'), 'corner_note.text', max_len=26)
    elif kind in ('badge', 'pop_text'):
        _require(set(card) <= {'kind', 'theme', 'accent', 'title', 'subtitle', 'highlights'}, f'{kind} 包含未知字段')
        _clean_text(card.get('title'), f'{kind}.title', max_len=34)
        if 'subtitle' in card and card['subtitle'] is not None:
            _clean_text(card['subtitle'], f'{kind}.subtitle', max_len=42)
        _normalize_highlights(card.get('highlights', []), accent)
    elif kind == 'stat_compare':
        _require(set(card) <= {'kind', 'theme', 'accent', 'items', 'note'}, 'stat_compare 包含未知字段')
        items = card.get('items')
        _require(isinstance(items, list) and 1 <= len(items) <= 2, 'stat_compare.items 须包含 1 至 2 项')
        for idx, item in enumerate(items):
            _require(isinstance(item, dict) and set(item) <= {'label', 'value', 'unit', 'accent'},
                     f'stat_compare.items[{idx}] 字段无效')
            _clean_text(item.get('label'), f'items[{idx}].label', max_len=20)
            _clean_text(item.get('value'), f'items[{idx}].value', max_len=24)
            if 'unit' in item and item['unit'] is not None:
                _clean_text(item['unit'], f'items[{idx}].unit', max_len=14, allow_empty=True)
            item_acc = item.get('accent', accent)
            _require(item_acc in ACCENTS, f'items[{idx}].accent 无效：{item_acc!r}')
        if 'note' in card and card['note'] is not None:
            _clean_text(card['note'], 'stat_compare.note', max_len=38)
    elif kind == 'progress_compare':
        _require(set(card) <= {'kind', 'theme', 'accent', 'items', 'note', 'anim_seconds'},
                 'progress_compare 包含未知字段')
        anim_s = card.get('anim_seconds', 0.85)
        _require(type(anim_s) in (int, float) and 0.15 <= anim_s <= 4.0, 'progress_compare.anim_seconds 需在 0.15..4.0 之间')
        items = card.get('items')
        _require(isinstance(items, list) and 1 <= len(items) <= 2, 'progress_compare.items 须包含 1 至 2 项')
        for idx, item in enumerate(items):
            _require(isinstance(item, dict) and set(item) <= {'label', 'value', 'unit', 'accent', 'ratio', 'numeric_value'},
                     f'progress_compare.items[{idx}] 字段无效')
            _clean_text(item.get('label'), f'items[{idx}].label', max_len=20)
            _clean_text(str(item.get('value', '')), f'items[{idx}].value', max_len=24)
            if 'unit' in item and item['unit'] is not None:
                _clean_text(item['unit'], f'items[{idx}].unit', max_len=14, allow_empty=True)
            if 'ratio' in item and item['ratio'] is not None:
                _require(type(item['ratio']) in (int, float) and 0.05 <= item['ratio'] <= 1.0,
                         f'items[{idx}].ratio 需在 0.05..1.0 之间')
            if 'numeric_value' in item and item['numeric_value'] is not None:
                _require(type(item['numeric_value']) in (int, float) and item['numeric_value'] >= 0,
                         f'items[{idx}].numeric_value 需为非负数')
            item_acc = item.get('accent', accent)
            _require(item_acc in ACCENTS, f'items[{idx}].accent 无效：{item_acc!r}')
        if 'note' in card and card['note'] is not None:
            _clean_text(card['note'], 'progress_compare.note', max_len=38)
    elif kind == 'number_roll':
        _require(set(card) <= {'kind', 'theme', 'accent', 'label', 'from_value', 'value', 'decimals', 'prefix', 'unit', 'note', 'anim_seconds'},
                 'number_roll 包含未知字段')
        _clean_text(card.get('label'), 'number_roll.label', max_len=24)
        _require(type(card.get('value')) in (int, float), 'number_roll.value 须为数值')
        fv = card.get('from_value', 0)
        _require(type(fv) in (int, float), 'number_roll.from_value 须为数值')
        dec = card.get('decimals', 0 if (isinstance(fv, int) and isinstance(card.get('value'), int)) else 1)
        _require(isinstance(dec, int) and 0 <= dec <= 3, 'number_roll.decimals 需为 0..3 的整数')
        if 'prefix' in card and card['prefix'] is not None:
            _clean_text(card['prefix'], 'number_roll.prefix', max_len=10, allow_empty=True)
        if 'unit' in card and card['unit'] is not None:
            _clean_text(card['unit'], 'number_roll.unit', max_len=14, allow_empty=True)
        if 'note' in card and card['note'] is not None:
            _clean_text(card['note'], 'number_roll.note', max_len=38)
        anim_s = card.get('anim_seconds', 0.85)
        _require(type(anim_s) in (int, float) and 0.15 <= anim_s <= 4.0, 'number_roll.anim_seconds 需在 0.15..4.0 之间')
    return dict(start=float(start), end=float(end), x=float(x), y=float(y), align=align,
                fade_in=float(ov.get('fade_in', 0.18)), fade_out=float(ov.get('fade_out', 0.16)))


def render_card_image(card, progress=1.0):
    kind = card['kind']
    theme = card.get('theme', 'light')
    accent_key = card.get('accent', 'warm')
    pal = PALETTES[theme]
    accent_fg, accent_soft = pal['accents'][accent_key]
    probe_img = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
    probe = ImageDraw.Draw(probe_img)

    if kind == 'corner_note':
        txt = card['text'].strip()
        f_txt = _font('medium', 25 * SCALE)
        tw = probe.textlength(txt, font=f_txt)
        dot_r = 5 * SCALE
        pad_x, pad_y = 20 * SCALE, 11 * SCALE
        gap = 11 * SCALE
        inner_w = round(pad_x * 2 + dot_r * 2 + gap + tw)
        inner_h = round(25 * SCALE + pad_y * 2 + 4 * SCALE)
        surf, pad = _card_surface(inner_w, inner_h, inner_h // 2, pal['corner_bg'], pal['border'],
                                  (0, 0, 0, 0), pad_shadow=6 * SCALE, border_w=max(1, SCALE))
        d = ImageDraw.Draw(surf)
        cy = pad + inner_h // 2
        cx_dot = pad + pad_x + dot_r
        d.ellipse((cx_dot - dot_r, cy - dot_r, cx_dot + dot_r, cy + dot_r), fill=accent_fg)
        d.text((cx_dot + dot_r + gap, cy), txt, font=f_txt, fill=pal['corner_text'], anchor='lm')
        return surf, pad

    if kind in ('badge', 'pop_text'):
        title = card['title'].strip()
        subtitle = (card.get('subtitle') or '').strip()
        hl_map = _normalize_highlights(card.get('highlights', []), accent_key)
        tokens = _tokenize_mixed(title, hl_map)
        has_pop = any(acc is not None for _, acc in tokens)
        is_floating = kind == 'pop_text'

        max_inner_w = 900 * SCALE
        pad_x = (16 if is_floating else 32) * SCALE
        trans_gap = (6 if has_pop else 0) * SCALE
        if has_pop:
            hi_ref = 64 if is_floating else 56
            base_ref = 40 if is_floating else 34
        else:
            hi_ref = base_ref = 44 if is_floating else 36

        scale_factor = 1.0
        while scale_factor >= 0.62:
            hi_px = round(hi_ref * SCALE * scale_factor)
            base_px = round(base_ref * SCALE * scale_factor)
            f_hi = _font('bold', hi_px)
            f_base = _font('bold' if (is_floating or not has_pop) else 'medium', base_px)
            row_w, measured = _measure_mixed_tokens(probe, tokens, f_base, f_hi, trans_gap)
            dot_extra = (0 if (has_pop or is_floating) else (12 + 14) * SCALE)
            if pad_x * 2 + dot_extra + row_w <= max_inner_w:
                break
            scale_factor -= 0.06

        sub_px = (26 if is_floating else 24) * SCALE
        f_sub = _font('medium' if is_floating else 'regular', sub_px)
        sw = probe.textlength(subtitle, font=f_sub) if subtitle else 0
        show_dot = not has_pop and not is_floating
        dot_r = 6 * SCALE
        dot_gap = 14 * SCALE
        title_row_w = row_w + ((dot_r * 2 + dot_gap) if show_dot else 0)
        content_w = max(title_row_w, sw)
        inner_w = round(content_w + pad_x * 2)
        line_h = max(hi_px, base_px)

        if subtitle:
            pad_y = (12 if is_floating else 18) * SCALE
            row_gap = 10 * SCALE
            inner_h = round(pad_y * 2 + line_h + row_gap + sub_px + 6 * SCALE)
            radius = 30 * SCALE
        else:
            pad_y = (12 if is_floating else 17) * SCALE
            inner_h = round(pad_y * 2 + line_h + 6 * SCALE)
            radius = inner_h // 2

        if is_floating:
            pad = 16 * SCALE
            total_w, total_h = inner_w + pad * 2, inner_h + pad * 2
            surf = Image.new('RGBA', (total_w, total_h), (0, 0, 0, 0))
            sh = Image.new('RGBA', (total_w, total_h), (0, 0, 0, 0))
            sd = ImageDraw.Draw(sh)
            fg = Image.new('RGBA', (total_w, total_h), (0, 0, 0, 0))
            fd = ImageDraw.Draw(fg)
            stroke_w = 7 * SCALE
            stroke_col = (16, 26, 42, 255)
            y_title = (pad + pad_y + line_h // 2) if subtitle else (pad + inner_h // 2)
            cur_x = pad + (inner_w - title_row_w) / 2
            prev_is_hi = None
            for part, acc, is_hi, w in measured:
                if prev_is_hi is not None and prev_is_hi != is_hi and not part[0].isspace():
                    cur_x += trans_gap
                font = f_hi if is_hi else f_base
                fill = POP_STROKED_ACCENTS[acc] if is_hi else (255, 255, 255, 255)
                sd.text((cur_x, y_title + 4 * SCALE), part, font=font, fill=(6, 12, 24, 150),
                        anchor='lm', stroke_width=stroke_w, stroke_fill=(6, 12, 24, 150))
                fd.text((cur_x, y_title), part, font=font, fill=fill,
                        anchor='lm', stroke_width=stroke_w, stroke_fill=stroke_col)
                cur_x += w
                prev_is_hi = is_hi
            if subtitle:
                y_sub = y_title + line_h // 2 + 10 * SCALE + sub_px // 2
                sd.text((pad + inner_w / 2, y_sub + 3 * SCALE), subtitle, font=f_sub,
                        fill=(6, 12, 24, 140), anchor='mm', stroke_width=5 * SCALE, stroke_fill=(6, 12, 24, 140))
                fd.text((pad + inner_w / 2, y_sub), subtitle, font=f_sub,
                        fill=(238, 244, 252, 255), anchor='mm', stroke_width=5 * SCALE, stroke_fill=stroke_col)
            surf.alpha_composite(sh.filter(ImageFilter.GaussianBlur(radius=4 * SCALE)))
            surf.alpha_composite(fg)
            return surf, pad

        # Carrier B: rounded frosted capsule with size + color pop
        surf, pad = _card_surface(inner_w, inner_h, radius, pal['bg'], pal['border'], pal['shadow'])
        d = ImageDraw.Draw(surf)
        y_title = (pad + pad_y + line_h // 2 + 1 * SCALE) if subtitle else (pad + inner_h // 2)
        cur_x = pad + (inner_w - title_row_w) / 2
        if show_dot:
            cx_dot = cur_x + dot_r
            d.ellipse((cx_dot - dot_r, y_title - dot_r, cx_dot + dot_r, y_title + dot_r), fill=accent_fg)
            cur_x += dot_r * 2 + dot_gap

        prev_is_hi = None
        for part, acc, is_hi, w in measured:
            if prev_is_hi is not None and prev_is_hi != is_hi and not part[0].isspace():
                cur_x += trans_gap
            font = f_hi if is_hi else f_base
            fill = pal['accents'][acc][0] if is_hi else pal['text']
            d.text((cur_x, y_title), part, font=font, fill=fill, anchor='lm')
            cur_x += w
            prev_is_hi = is_hi

        if subtitle:
            y_sub = y_title + line_h // 2 + 10 * SCALE + sub_px // 2
            d.text((pad + inner_w / 2, y_sub), subtitle, font=f_sub, fill=pal['sub'], anchor='mm')
        return surf, pad


    if kind == 'progress_compare':
        eased = _ease_out_cubic(progress)
        items = card['items']
        note = (card.get('note') or '').strip()
        f_lbl = _font('medium', 26 * SCALE)
        f_val = _font('bold', 36 * SCALE)
        f_unit = _font('medium', 23 * SCALE)
        f_note = _font('regular', 22 * SCALE)

        # Resolve target ratios across items
        parsed_nums = []
        for it in items:
            if 'numeric_value' in it and it['numeric_value'] is not None:
                parsed_nums.append(float(it['numeric_value']))
            else:
                parts = _parse_value_parts(it['value'])
                parsed_nums.append(abs(parts[1]) if parts else 1.0)
        max_num = max(parsed_nums) if parsed_nums and max(parsed_nums) > 0 else 1.0
        ratios = []
        for it, num in zip(items, parsed_nums):
            if 'ratio' in it and it['ratio'] is not None:
                ratios.append(float(it['ratio']))
            elif len(items) == 1:
                ratios.append(0.88)
            else:
                ratios.append(max(0.10, min(1.0, num / max_num)))

        pad_x, pad_y = 28 * SCALE, 20 * SCALE
        inner_w = 680 * SCALE
        nw = probe.textlength(note, font=f_note) if note else 0
        inner_w = max(inner_w, round(nw + pad_x * 2))
        track_w = inner_w - pad_x * 2
        track_h = 18 * SCALE
        row_h = 38 * SCALE + 10 * SCALE + track_h
        row_gap = 18 * SCALE
        body_h = len(items) * row_h + (len(items) - 1) * row_gap
        note_block = (16 * SCALE + 22 * SCALE) if note else 0
        inner_h = round(pad_y * 2 + body_h + note_block)
        surf, pad = _card_surface(inner_w, inner_h, 28 * SCALE, pal['bg'], pal['border'], pal['shadow'])
        d = ImageDraw.Draw(surf)

        for idx, (it, target_ratio) in enumerate(zip(items, ratios)):
            it_acc_fg, it_acc_soft = pal['accents'][it.get('accent', accent_key)]
            ry = pad + pad_y + idx * (row_h + row_gap)
            cy_text = ry + 19 * SCALE
            d.text((pad + pad_x, cy_text), it['label'].strip(), font=f_lbl, fill=pal['text'], anchor='lm')

            raw_val = str(it['value']).strip()
            parts = _parse_value_parts(raw_val)
            if parts and eased < 0.999:
                pref, num, dec, suf = parts
                disp_val = f'{pref}{num * eased:.{dec}f}{suf}'
            else:
                disp_val = raw_val
            unit = (it.get('unit') or '').strip()
            uw = probe.textlength(unit, font=f_unit) if unit else 0
            right_x = pad + inner_w - pad_x
            if uw:
                d.text((right_x, cy_text + 2 * SCALE), unit, font=f_unit, fill=pal['sub'], anchor='rm')
                right_x -= (uw + 8 * SCALE)
            d.text((right_x, cy_text), disp_val, font=f_val, fill=it_acc_fg, anchor='rm')

            ty = ry + 38 * SCALE + 10 * SCALE
            tx1, tx2 = pad + pad_x, pad + pad_x + track_w
            d.rounded_rectangle((tx1, ty, tx2, ty + track_h), radius=track_h // 2, fill=it_acc_soft)
            cur_ratio = max(0.03, target_ratio * eased)
            fill_w = max(track_h, round(track_w * cur_ratio))
            d.rounded_rectangle((tx1, ty, min(tx2, tx1 + fill_w), ty + track_h), radius=track_h // 2, fill=it_acc_fg)

        if note:
            sep_y = pad + pad_y + body_h + 7 * SCALE
            d.line((pad + pad_x, sep_y, pad + inner_w - pad_x, sep_y), fill=pal['divider'], width=max(1, SCALE))
            ny = sep_y + 9 * SCALE + (22 * SCALE) // 2
            d.text((pad + inner_w / 2, ny), note, font=f_note, fill=pal['note'], anchor='mm')
        return surf, pad

    if kind == 'number_roll':
        eased = _ease_out_cubic(progress)
        label = card['label'].strip()
        fv = float(card.get('from_value', 0))
        tv = float(card['value'])
        dec = card.get('decimals', 0 if (isinstance(card.get('from_value', 0), int) and isinstance(card['value'], int)) else 1)
        prefix = (card.get('prefix') or '').strip()
        if prefix and not card['prefix'].endswith(' '):
            prefix = card['prefix']
        else:
            prefix = card.get('prefix') or ''
        unit = (card.get('unit') or '').strip()
        note = (card.get('note') or '').strip()

        cur_val = fv + (tv - fv) * eased
        disp_now = f'{prefix}{cur_val:.{dec}f}'
        disp_start = f'{prefix}{fv:.{dec}f}'
        disp_end = f'{prefix}{tv:.{dec}f}'

        f_lbl = _font('medium', 26 * SCALE)
        f_val = _font('bold', 56 * SCALE)
        f_unit = _font('medium', 27 * SCALE)
        f_note = _font('regular', 22 * SCALE)

        max_vw = max(probe.textlength(s, font=f_val) for s in (disp_start, disp_end, disp_now))
        uw = probe.textlength(unit, font=f_unit) if unit else 0
        val_total_w = max_vw + (10 * SCALE + uw if uw else 0)
        lw = probe.textlength(label, font=f_lbl)
        pill_w = round(lw + 32 * SCALE)
        pill_h = 38 * SCALE
        nw = probe.textlength(note, font=f_note) if note else 0

        pad_x, pad_y = 34 * SCALE, 20 * SCALE
        inner_w = round(max(pill_w, val_total_w, nw) + pad_x * 2)
        val_h = 62 * SCALE
        body_h = pill_h + 12 * SCALE + val_h
        note_block = (14 * SCALE + 22 * SCALE) if note else 0
        inner_h = round(pad_y * 2 + body_h + note_block)
        surf, pad = _card_surface(inner_w, inner_h, 30 * SCALE, pal['bg'], pal['border'], pal['shadow'])
        d = ImageDraw.Draw(surf)

        cx = pad + inner_w / 2
        py = pad + pad_y + pill_h // 2
        d.rounded_rectangle((cx - pill_w / 2, py - pill_h // 2, cx + pill_w / 2, py + pill_h // 2),
                            radius=pill_h // 2, fill=accent_soft)
        d.text((cx, py), label, font=f_lbl, fill=accent_fg, anchor='mm')

        vy = pad + pad_y + pill_h + 12 * SCALE + val_h // 2
        now_vw = probe.textlength(disp_now, font=f_val)
        now_total = now_vw + (10 * SCALE + uw if uw else 0)
        vx = cx - now_total / 2
        d.text((vx, vy), disp_now, font=f_val, fill=accent_fg, anchor='lm')
        if uw:
            d.text((vx + now_vw + 10 * SCALE, vy + 6 * SCALE), unit, font=f_unit, fill=pal['sub'], anchor='lm')

        if note:
            sep_y = pad + pad_y + body_h + 6 * SCALE
            d.line((pad + pad_x, sep_y, pad + inner_w - pad_x, sep_y), fill=pal['divider'], width=max(1, SCALE))
            ny = sep_y + 8 * SCALE + (22 * SCALE) // 2
            d.text((cx, ny), note, font=f_note, fill=pal['note'], anchor='mm')
        return surf, pad

    # kind == 'stat_compare'
    items = card['items']
    note = (card.get('note') or '').strip()
    f_note = _font('regular', 23 * SCALE)

    if len(items) == 1:
        it = items[0]
        it_acc_fg, it_acc_soft = pal['accents'][it.get('accent', accent_key)]
        label = it['label'].strip()
        val = it['value'].strip()
        unit = (it.get('unit') or '').strip()

        f_lbl = _font('medium', 27 * SCALE)
        val_px = 42 * SCALE
        f_unit = _font('medium', 26 * SCALE)
        while val_px > 30 * SCALE:
            f_val = _font('bold', val_px)
            total_try = (72 * SCALE + probe.textlength(label, font=f_lbl)
                         + probe.textlength(val, font=f_val)
                         + (probe.textlength(unit, font=f_unit) + 8 * SCALE if unit else 0))
            if total_try <= 910 * SCALE:
                break
            val_px -= 2 * SCALE
        f_val = _font('bold', val_px)
        lw = probe.textlength(label, font=f_lbl)
        vw = probe.textlength(val, font=f_val)
        uw = probe.textlength(unit, font=f_unit) if unit else 0

        tag_pad_x, tag_pad_y = 16 * SCALE, 8 * SCALE
        tag_w = round(lw + tag_pad_x * 2)
        tag_h = round(27 * SCALE + tag_pad_y * 2)
        pad_x = 24 * SCALE
        gap = 18 * SCALE
        row_w = tag_w + gap + vw + (8 * SCALE + uw if uw else 0)
        nw = probe.textlength(note, font=f_note) if note else 0
        inner_w = round(max(row_w, nw) + pad_x * 2)
        top_h = max(tag_h, val_px + 8 * SCALE)
        pad_y = 16 * SCALE
        note_h = (23 * SCALE + 10 * SCALE) if note else 0
        inner_h = round(pad_y * 2 + top_h + note_h)
        radius = 26 * SCALE if note else inner_h // 2

        surf, pad = _card_surface(inner_w, inner_h, radius, pal['bg'], pal['border'], pal['shadow'])
        d = ImageDraw.Draw(surf)
        cy = pad + pad_y + top_h // 2
        cur_x = pad + (inner_w - row_w) / 2
        d.rounded_rectangle((cur_x, cy - tag_h // 2, cur_x + tag_w, cy + tag_h // 2),
                            radius=tag_h // 2, fill=it_acc_soft)
        d.text((cur_x + tag_w / 2, cy), label, font=f_lbl, fill=it_acc_fg, anchor='mm')
        cur_x += tag_w + gap
        d.text((cur_x, cy), val, font=f_val, fill=pal['text'], anchor='lm')
        cur_x += vw
        if uw:
            d.text((cur_x + 8 * SCALE, cy + 3 * SCALE), unit, font=f_unit, fill=pal['sub'], anchor='lm')
        if note:
            ny = pad + pad_y + top_h + 10 * SCALE + (23 * SCALE) // 2
            d.text((pad + inner_w / 2, ny), note, font=f_note, fill=pal['note'], anchor='mm')
        return surf, pad

    # 2-column stat_compare
    f_lbl = _font('medium', 26 * SCALE)
    f_unit = _font('medium', 25 * SCALE)
    val_px = 50 * SCALE
    while val_px > 32 * SCALE:
        f_val = _font('bold', val_px)
        col_ws = []
        for it in items:
            lw = probe.textlength(it['label'].strip(), font=f_lbl)
            vw = probe.textlength(it['value'].strip(), font=f_val)
            uw = probe.textlength((it.get('unit') or '').strip(), font=f_unit)
            val_w = vw + (8 * SCALE + uw if uw else 0)
            col_ws.append(max(lw + 24 * SCALE, val_w))
        if sum(col_ws) + 124 * SCALE <= 916 * SCALE:
            break
        val_px -= 2 * SCALE
    f_val = _font('bold', val_px)

    cols = []
    for it in items:
        label = it['label'].strip()
        val = it['value'].strip()
        unit = (it.get('unit') or '').strip()
        it_acc_fg, it_acc_soft = pal['accents'][it.get('accent', accent_key)]
        lw = probe.textlength(label, font=f_lbl)
        vw = probe.textlength(val, font=f_val)
        uw = probe.textlength(unit, font=f_unit) if unit else 0
        val_w = vw + (8 * SCALE + uw if uw else 0)
        pill_w = round(lw + 26 * SCALE)
        col_w = max(pill_w, round(val_w)) + 20 * SCALE
        cols.append((it, label, val, unit, it_acc_fg, it_acc_soft, pill_w, vw, uw, val_w, col_w))

    col_w = max(c[-1] for c in cols)
    pad_x = 28 * SCALE
    mid_gap = 44 * SCALE
    nw = probe.textlength(note, font=f_note) if note else 0
    inner_w = round(max(col_w * 2 + mid_gap + pad_x * 2, nw + pad_x * 2))
    pill_h = 38 * SCALE
    val_row_h = val_px + 8 * SCALE
    body_h = pill_h + 12 * SCALE + val_row_h
    pad_y = 20 * SCALE
    note_block = (16 * SCALE + 23 * SCALE) if note else 0
    inner_h = round(pad_y * 2 + body_h + note_block)
    radius = 30 * SCALE

    surf, pad = _card_surface(inner_w, inner_h, radius, pal['bg'], pal['border'], pal['shadow'])
    d = ImageDraw.Draw(surf)

    left_center = pad + pad_x + col_w / 2
    right_center = pad + inner_w - pad_x - col_w / 2
    centers = [left_center, right_center]
    div_x = pad + inner_w / 2
    div_top = pad + pad_y + 6 * SCALE
    div_bot = pad + pad_y + body_h - 6 * SCALE
    d.line((div_x, div_top, div_x, div_bot), fill=pal['divider'], width=max(2, SCALE))

    for cx, (_, label, val, unit, it_acc_fg, it_acc_soft, pill_w, vw, uw, val_w, _) in zip(centers, cols):
        py = pad + pad_y + pill_h // 2
        d.rounded_rectangle((cx - pill_w / 2, py - pill_h // 2, cx + pill_w / 2, py + pill_h // 2),
                            radius=pill_h // 2, fill=it_acc_soft)
        d.text((cx, py), label, font=f_lbl, fill=it_acc_fg, anchor='mm')
        vy = pad + pad_y + pill_h + 12 * SCALE + val_row_h // 2
        vx = cx - val_w / 2
        d.text((vx, vy), val, font=f_val, fill=it_acc_fg, anchor='lm')
        if uw:
            d.text((vx + vw + 8 * SCALE, vy + 4 * SCALE), unit, font=f_unit, fill=pal['sub'], anchor='lm')

    if note:
        sep_y = pad + pad_y + body_h + 7 * SCALE
        d.line((pad + pad_x, sep_y, pad + inner_w - pad_x, sep_y), fill=pal['divider'], width=max(1, SCALE))
        ny = sep_y + 9 * SCALE + (23 * SCALE) // 2
        d.text((pad + inner_w / 2, ny), note, font=f_note, fill=pal['note'], anchor='mm')
    return surf, pad


def card_layout_bounds(ov, duration):
    meta = validate_card_spec(ov, duration)
    img, pad = render_card_image(ov['card'])
    ref_w = round(img.width / SCALE)
    ref_h = round(img.height / SCALE)
    pad_ref = round(pad / SCALE)
    align = meta['align']
    vis_w = ref_w - pad_ref * 2
    vis_h = ref_h - pad_ref * 2
    if align == 'left':
        vis_x1 = round(meta['x'])
    elif align == 'right':
        vis_x1 = round(meta['x'] - vis_w)
    else:
        vis_x1 = round(meta['x'] - vis_w / 2)
    vis_y1 = round(meta['y'])
    vis_x2 = vis_x1 + vis_w
    vis_y2 = vis_y1 + vis_h
    _require(vis_x1 >= 36 and vis_x2 <= REF_W - 36 and vis_y1 >= 80 and vis_y2 <= REF_H - 120,
             f"{meta['start']:.2f}s card 超出画面安全区 ({vis_x1}..{vis_x2}, {vis_y1}..{vis_y2})")
    img_x1 = vis_x1 - pad_ref
    img_y1 = vis_y1 - pad_ref
    digest = hashlib.sha256(json.dumps(ov['card'], sort_keys=True, ensure_ascii=False).encode('utf8')).hexdigest()[:16]
    return dict(
        img=img,
        ref_w=ref_w,
        ref_h=ref_h,
        img_x1=img_x1,
        img_y1=img_y1,
        bounds=[vis_x1, vis_x2, vis_y1, vis_y2],
        digest=digest,
        animated=is_animated_card(ov['card']),
        anim_seconds=float(ov['card'].get('anim_seconds', 0.85)) if is_animated_card(ov['card']) else 0.0,
        **meta,
    )


def write_animated_card_mov(ov, cinfo, out_mov_path, preset_fps, ffmpeg_bin):
    ov_dur = cinfo['end'] - cinfo['start']
    anim_sec = min(float(cinfo.get('anim_seconds', 0.85)), max(0.15, ov_dur))
    anim_fps = max(12, min(int(preset_fps), 30))
    n_frames = max(2, round(anim_sec * anim_fps))
    w, h = cinfo['img'].size
    cmd = [
        ffmpeg_bin, '-v', 'error', '-y',
        '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', f'{w}x{h}', '-r', str(anim_fps),
        '-i', '-', '-c:v', 'png', str(out_mov_path),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for idx in range(n_frames):
            p = idx / (n_frames - 1) if n_frames > 1 else 1.0
            frame_img, _ = render_card_image(ov['card'], progress=p)
            if frame_img.size != (w, h):
                frame_img = frame_img.resize((w, h), Image.Resampling.LANCZOS)
            proc.stdin.write(frame_img.tobytes())
        proc.stdin.close()
    except Exception:
        proc.kill()
        raise
    stderr = proc.stderr.read().decode('utf8', errors='replace') if proc.stderr else ''
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f'动态卡片编码失败：{stderr.strip()}')
    return dict(anim_seconds=anim_sec, anim_fps=anim_fps, frames=n_frames)
