"""Declarative 3-tier overlay cards for vertical 1080x1920 science/explainer videos.

Renders supersampled 2x RGBA PNG cards (2160x3840 density) so VideoKit can
composite crisp rounded badges, stat comparison cards, and lightweight corner
notes without sharing the bottom narration subtitle style.
"""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
from PIL import Image, ImageDraw, ImageFilter, ImageFont

SCALE = 2
REF_W, REF_H = 1080, 1920
CARD_KINDS = {'stat_compare', 'badge', 'corner_note'}
THEMES = {'light', 'dark'}
ACCENTS = {'warm', 'cool', 'mint', 'neutral'}
ALIGNS = {'center', 'left', 'right'}

PALETTES = {
    'light': {
        'bg': (255, 252, 246, 232),
        'border': (24, 42, 66, 26),
        'shadow': (14, 26, 44, 34),
        'text': (24, 39, 58, 255),
        'sub': (82, 99, 120, 238),
        'note': (98, 114, 134, 224),
        'divider': (24, 42, 66, 24),
        'corner_bg': (255, 252, 246, 178),
        'corner_text': (42, 58, 78, 216),
        'accents': {
            'warm': ((217, 107, 27, 255), (255, 238, 218, 235)),
            'cool': ((27, 118, 198, 255), (224, 241, 255, 235)),
            'mint': ((19, 138, 108, 255), (221, 247, 238, 235)),
            'neutral': ((45, 62, 84, 255), (236, 241, 247, 235)),
        },
    },
    'dark': {
        'bg': (13, 27, 50, 206),
        'border': (210, 230, 255, 56),
        'shadow': (4, 10, 22, 76),
        'text': (248, 251, 255, 255),
        'sub': (184, 203, 228, 240),
        'note': (160, 182, 210, 225),
        'divider': (210, 230, 255, 38),
        'corner_bg': (13, 27, 50, 158),
        'corner_text': (224, 236, 252, 216),
        'accents': {
            'warm': ((255, 184, 77, 255), (255, 174, 66, 44)),
            'cool': ((108, 208, 255, 255), (96, 198, 255, 44)),
            'mint': ((98, 232, 188, 255), (88, 222, 178, 44)),
            'neutral': ((226, 236, 248, 255), (210, 225, 245, 34)),
        },
    },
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
        # PingFang.ttc indices: 3 = SC Regular, 7 = SC Medium, 11 = SC Semibold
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


def _measure(draw, text, font):
    if not text:
        return 0, 0
    box = draw.textbbox((0, 0), text, font=font)
    return box[2] - box[0], box[3] - box[1]


def _draw_segments(draw, x, cy, text, font, base_fill, highlights, accent_fill):
    if not highlights:
        draw.text((x, cy), text, font=font, fill=base_fill, anchor='lm')
        return
    keys = [k for k in highlights if isinstance(k, str) and k]
    if not keys:
        draw.text((x, cy), text, font=font, fill=base_fill, anchor='lm')
        return
    pattern = re.compile('(' + '|'.join(sorted((re.escape(k) for k in keys), key=len, reverse=True)) + ')')
    cursor = x
    for part in pattern.split(text):
        if not part:
            continue
        color = accent_fill if part in keys else base_fill
        draw.text((cursor, cy), part, font=font, fill=color, anchor='lm')
        cursor += draw.textlength(part, font=font)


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
    default_y = 186 if kind == 'corner_note' else 218
    x = ov.get('x', default_x)
    y = ov.get('y', default_y)
    _require(type(x) in (int, float) and 24 <= x <= 1056, f'card x 超出范围：{x!r}')
    _require(type(y) in (int, float) and 90 <= y <= 1780, f'card y 超出范围：{y!r}')

    if kind == 'corner_note':
        _require(set(card) <= {'kind', 'theme', 'accent', 'text'}, 'corner_note 包含未知字段')
        _clean_text(card.get('text'), 'corner_note.text', max_len=26)
    elif kind == 'badge':
        _require(set(card) <= {'kind', 'theme', 'accent', 'title', 'subtitle', 'highlights'}, 'badge 包含未知字段')
        _clean_text(card.get('title'), 'badge.title', max_len=34)
        if 'subtitle' in card and card['subtitle'] is not None:
            _clean_text(card['subtitle'], 'badge.subtitle', max_len=40)
        hl = card.get('highlights', [])
        _require(isinstance(hl, list) and all(isinstance(k, str) and k.strip() for k in hl), 'badge.highlights 须为非空字符串列表')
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
    return dict(start=float(start), end=float(end), x=float(x), y=float(y), align=align,
                fade_in=float(ov.get('fade_in', 0.18)), fade_out=float(ov.get('fade_out', 0.16)))


def render_card_image(card):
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

    if kind == 'badge':
        title = card['title'].strip()
        subtitle = (card.get('subtitle') or '').strip()
        highlights = card.get('highlights') or []
        max_inner_w = 900 * SCALE
        pad_x = 30 * SCALE
        dot_r = 6 * SCALE
        gap = 14 * SCALE
        title_px = 36 * SCALE
        while title_px > 26 * SCALE:
            f_title = _font('bold', title_px)
            if pad_x * 2 + dot_r * 2 + gap + probe.textlength(title, font=f_title) <= max_inner_w:
                break
            title_px -= 2 * SCALE
        f_title = _font('bold', title_px)
        tw = probe.textlength(title, font=f_title)
        f_sub = _font('regular', 25 * SCALE)
        sw = probe.textlength(subtitle, font=f_sub) if subtitle else 0

        title_row_w = dot_r * 2 + gap + tw
        content_w = max(title_row_w, sw)
        inner_w = round(content_w + pad_x * 2)
        if subtitle:
            pad_y = 18 * SCALE
            row_gap = 10 * SCALE
            inner_h = round(pad_y * 2 + title_px + row_gap + 25 * SCALE + 6 * SCALE)
            radius = 28 * SCALE
        else:
            pad_y = 16 * SCALE
            inner_h = round(pad_y * 2 + title_px + 4 * SCALE)
            radius = inner_h // 2

        surf, pad = _card_surface(inner_w, inner_h, radius, pal['bg'], pal['border'], pal['shadow'])
        d = ImageDraw.Draw(surf)
        if subtitle:
            y_title = pad + pad_y + title_px // 2 + 1 * SCALE
            y_sub = y_title + title_px // 2 + 10 * SCALE + (25 * SCALE) // 2
            row_x = pad + (inner_w - title_row_w) / 2
            cx_dot = row_x + dot_r
            d.ellipse((cx_dot - dot_r, y_title - dot_r, cx_dot + dot_r, y_title + dot_r), fill=accent_fg)
            _draw_segments(d, cx_dot + dot_r + gap, y_title, title, f_title, pal['text'], highlights, accent_fg)
            d.text((pad + inner_w / 2, y_sub), subtitle, font=f_sub, fill=pal['sub'], anchor='mm')
        else:
            cy = pad + inner_h // 2
            row_x = pad + (inner_w - title_row_w) / 2
            cx_dot = row_x + dot_r
            d.ellipse((cx_dot - dot_r, cy - dot_r, cx_dot + dot_r, cy + dot_r), fill=accent_fg)
            _draw_segments(d, cx_dot + dot_r + gap, cy, title, f_title, pal['text'], highlights, accent_fg)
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
    # Align refers to the visible card box (excluding soft shadow padding)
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
        **meta,
    )
