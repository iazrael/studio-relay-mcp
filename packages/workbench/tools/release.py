"""Offline checks, directory layout enforcement, and publication artwork for vertical VideoKit projects."""
import argparse
from fractions import Fraction
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont, ImageOps
from videokit import (FF, PRESETS, empty_project, watermark_config, is_image, number, probe, require, save, sha256_file, shot_timing,
                      still_timing, subtitles, validate, validate_bgm_drops, validate_sfx_list, watermark_plan)

from workspace import EPISODE_DIR_RE, episode_workspace
ALLOWED_ROOT_ENTRIES = {'策划', '策划稿.md', '复盘分析.md', '制作', '发布', '归档'}
FORBIDDEN_SCRIPT_EXTS = {'.mjs', '.js', '.py', '.sh'}
LOOSE_RENDER_RE = re.compile(r'^(?:preview|final|check)-\d+$')
MASTER_FILES = ('film.mp4', 'film.ass', 'film.srt')
LANDSCAPE_PLATFORMS = {'bilibili', 'youtube', 'wechat_mp', 'wechat-mp', 'mp'}

RECORDS = {
    '制作/制作记录.md': ['制作时间线', '任务编号与产物', '异常与恢复验证', '生产与排障耗时', '额度与资源消耗',
                   '技术与逐镜验收', '播放与试听', '事实核查', '平台裁切与水印', '待办与风险'],
    '复盘分析.md': ['已核实根因', '重复问题', '改进措施', '遗留问题', '下期验证项'],
}

PUBLISH_RECORD_PATH = '发布/发布记录.md'
PUBLISH_RECORD_TEMPLATE = """# 发布记录

按 video-publisher 技能规范维护。发布前写计划行，发布后当场补结果行；指纹为成片 `shasum -a 256` 前 8 位。

| 时间 | 平台 | 账号 | 成片 | 指纹前8位 | 标题 | 声明 | 封面 | 结果 | 遗留人工项 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
"""


SHA256_RE = re.compile(r'^[0-9a-f]{64}$')


def _rel(path, base):
    return path.resolve().relative_to(base.resolve()).as_posix()


def _unexpected_review(flags, shots, duration):
    if not flags:
        return []
    # Merge declared static intervals (image stills + explicit hold_end tails).
    declared = []
    for shot in shots:
        if is_image(shot.get('source', '')):
            declared.append((float(shot['start']), float(shot['end'])))
        elif shot.get('hold_end'):
            end = float(shot['end'])
            declared.append((max(float(shot['start']), end - float(shot['hold_end'])), end))
    declared.sort()
    merged = []
    for a, b in declared:
        if merged and a <= merged[-1][1] + 0.15:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))

    def covered(a, b):
        return any(lo - 0.15 <= a and b <= hi + 0.15 for lo, hi in merged)

    unexpected, pending_freeze = [], None
    for item in flags:
        m_start = re.search(r'freeze_start:\s*([0-9.]+)', item)
        if m_start:
            if pending_freeze is not None and not covered(pending_freeze[0], duration):
                unexpected.append(pending_freeze[1])
            pending_freeze = (float(m_start[1]), item)
            continue
        m_end = re.search(r'freeze_end:\s*([0-9.]+)', item)
        if m_end:
            if pending_freeze is not None:
                if not covered(pending_freeze[0], float(m_end[1])):
                    unexpected.append(pending_freeze[1])
                pending_freeze = None
            else:
                unexpected.append(item)
            continue
        unexpected.append(item)
    if pending_freeze is not None and not covered(pending_freeze[0], duration):
        unexpected.append(pending_freeze[1])
    return unexpected


def preflight(p, edit=None):
    require('target_lufs' in p, '发布工程缺少 target_lufs')
    number(p['target_lufs'], -35, -10)
    require(p['shots'], '缺少镜头')
    if 'sfx' in p or 'bgm_drops' in p:
        require('end' in p['shots'][-1], '配置 sfx 或 bgm_drops 时镜头需包含结束时间 end')
        duration_end = float(p['shots'][-1]['end'])
        if 'sfx' in p:
            validate_sfx_list(p['sfx'], duration_end)
        if 'bgm_drops' in p:
            validate_bgm_drops(p['bgm_drops'], duration_end)
    if edit is None and (p.get('captions') or p.get('overlays')):
        with tempfile.TemporaryDirectory() as d:
            subtitles(p, Path(d))
    primary_inputs = [item for item in edit['inputs'] if item.get('role') != 'end_source' and 'track' not in item] if edit else []
    for index, shot in enumerate(p['shots']):
        flow = shot.get('flow', {})
        if is_image(shot.get('source', '')):
            fps_list = [PRESETS[edit['preset']][1]] if edit else [fps for _, fps in PRESETS.values()]
            for fps in fps_list:
                still_timing(shot, fps)
        elif edit:
            shot_timing(shot, PRESETS[edit['preset']][1], primary_inputs[index]['video'])
        elif 'duration_seconds' in flow:
            for _, fps in PRESETS.values():
                shot_timing(shot, fps, number(flow['duration_seconds'], 3, 15))
        prompt = flow.get('prompt', '')
        require(not re.search(r'[\U0001F000-\U0001FAFF\u2600-\u27bf]|\{\{|\$\{|\[[^]]*icon\]', prompt, re.I),
                f"{shot['id']} 含图标或占位符，请改为动作描述或后期叠加")


def check_copy(file, require_landscape=False, platforms=None):
    plat_set = {str(x).strip().lower() for x in (platforms or ()) if str(x).strip()}
    if plat_set & LANDSCAPE_PLATFORMS:
        require_landscape = True
    text = file.read_text(encoding='utf8')
    match = re.search(r'^封面图[：:]\s*`?([^/`\s]+?\.(?:jpg|jpeg|png))`?(?=。|，|,|；|;|（|\(|\s|$)', text, re.M | re.I)
    require(match and (file.parent/match[1]).is_file(), '封面文件不存在或引用格式错误')
    with Image.open(file.parent/match[1]) as cover_im:
        require(cover_im.width >= 1080 and cover_im.width*16 == cover_im.height*9, '封面须至少 1080×1920 且为 9:16')
        cover_im.verify()
    has_landscape = re.search(r'^横屏封面[：:]', text, re.M)
    landscape = re.search(r'^横屏封面[：:]\s*`?([^/`\s]+?\.(?:jpg|jpeg|png))`?(?=。|，|,|；|;|（|\(|\s|$)', text, re.M | re.I)
    if has_landscape or require_landscape:
        require(landscape and (file.parent/landscape[1]).is_file(), '横屏封面文件不存在或引用格式错误')
        with Image.open(file.parent/landscape[1]) as wide:
            require(wide.width >= 1920 and wide.width*9 == wide.height*16, '横屏封面须至少 1920×1080 且为 16:9')
            wide.verify()
    sections = re.split(r'^## +(.+)$', text, flags=re.M)
    fields = dict(zip(sections[1::2], sections[2::2]))
    for key in ('标题', '视频介绍', '置顶评论'):
        require(fields.get(key, fields.get('正文', '') if key == '视频介绍' else '').strip(), '缺少'+key)
    if '封面大字' in fields and fields['封面大字'].strip():
        clines = [ln.strip() for ln in fields['封面大字'].strip().splitlines() if ln.strip()]
        require(1 <= len(clines) <= 2 and all(len(ln) <= 12 for ln in clines),
                '封面大字需一至两行，且每行不超过 12 字')
    tags = re.findall(r'(?m)(?:^|\s)#([^#\s]+)', text)
    require(bool(tags), '缺少话题标签')
    if 'xiaohongshu' in plat_set:
        title_lines = [ln.strip() for ln in fields['标题'].strip().splitlines() if ln.strip()]
        main_title = title_lines[0] if title_lines else ''
        require(1 <= len(main_title) <= 20, f'小红书标题须不超过 20 字（当前 {len(main_title)} 字）：{main_title}')
        tag_scope = fields.get('话题标签', text)
        xhs_tags = re.findall(r'(?m)(?:^|\s)#([^#\s]+)', tag_scope) or tags
        require(len(xhs_tags) <= 10, f'小红书话题标签不得超过 10 个（当前 {len(xhs_tags)} 个）')
    require(not re.search(r'待填写|\{\{|\[.*?Icon\]', text, re.I), '文案含占位符')
    return dict(cover=match[1], landscape_cover=landscape[1] if landscape else None)


COVER_FONT_CANDIDATES = (
    Path('/System/Library/Fonts/STHeiti Medium.ttc'),
    Path('/System/Library/Fonts/Hiragino Sans GB.ttc'),
    Path('/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'),
    Path('/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc'),
)


def resolve_cover_font(font_arg):
    if str(font_arg).lower() == 'auto':
        for candidate in COVER_FONT_CANDIDATES:
            if candidate.is_file():
                return candidate
        raise ValueError('未找到默认中文字体，请显式传入字体路径')
    return font_arg


def cover(args):
    require(1 <= len(args.lines) <= 2 and all(s.strip() and len(s) <= 12 for s in args.lines), '标题需一至两行，每行最多十二字')
    ratio = getattr(args, 'ratio', '9:16')
    require(ratio in ('9:16', '16:9'), '画幅仅支持 9:16 或 16:9')
    wide = ratio == '16:9'
    size = (1920, 1080) if wide else (1080, 1920)
    max_y = 820 if wide else 1660
    y_arg = getattr(args, 'y', None)
    y = (200 if wide else 540) if y_arg is None else y_arg
    require(100 <= y <= max_y, f'--y 须在 100..{max_y} 之间')
    font_path = resolve_cover_font(args.font)
    with Image.open(args.image) as source:
        prepared = ImageOps.exif_transpose(source).convert('RGB')
        if wide:
            require(prepared.width > prepared.height, '横屏封面底图须为横图（宽大于高），请单独生成 16:9 底图')
        image = ImageOps.fit(prepared, size)
    draw = ImageDraw.Draw(image)
    max_size, span, limit, step = (130, 1180, 1240, 148) if wide else (135, 925, 970, 153)
    for i, line in enumerate(args.lines):
        font = ImageFont.truetype(str(font_path), min(max_size, span//len(line)))
        require(draw.textlength(line, font=font) <= limit, '标题过宽')
        draw.text((size[0]//2, y+i*step), line, font=font, anchor='mm', stroke_width=9,
                  stroke_fill='#102340', fill='#ffde47' if i else 'white')
    args.out.mkdir(parents=True, exist_ok=bool(getattr(args, 'force', False)))
    if wide:
        image.save(args.out/'封面-横屏.jpg', quality=96)
        image.resize((480, 270), Image.Resampling.LANCZOS).save(args.out/'缩略图-横屏.jpg', quality=92)
        ImageOps.fit(image, (1440, 1080)).save(args.out/'裁切-4x3.jpg', quality=92)
    else:
        image.save(args.out/'封面.jpg', quality=96)
        image.resize((270, 480), Image.Resampling.LANCZOS).save(args.out/'缩略图.jpg', quality=92)
        for height in (1080, 1440):
            ImageOps.fit(image, (1080, height)).save(args.out/f'裁切-{height}.jpg', quality=92)


def verify_render(edit, original, report):
    width, fps = PRESETS[edit['preset']]
    require((report['width'], report['height']) == (width, width*16//9) and
            Fraction(report['fps']) == fps, '成片尺寸或帧率与渲染预设不符')
    expected_hash = original.get('sha256')
    if expected_hash is not None:
        require(report['sha256'] == expected_hash, '成片与渲染时的指纹不一致')
    return expected_hash is not None


def records(root, create=False):
    result = {}
    for rel_path, headings in RECORDS.items():
        file = root/rel_path
        if create:
            file.parent.mkdir(parents=True, exist_ok=True)
            if not file.exists():
                with file.open('x', encoding='utf8') as stream:
                    stream.write('# '+file.stem+'\n'+''.join(f'\n## {title}\n\n待填写\n' for title in headings))
            continue
        require(file.is_file(), '缺少 '+rel_path)
        parts = re.split(r'^## +(.+)$', file.read_text(encoding='utf8'), flags=re.M)
        sections = dict(zip(parts[1::2], parts[2::2]))
        for title in headings:
            body = sections.get(title, '').strip()
            require(body and not re.search(r'待填写|\{\{|^[-—.\s]*$', body), f'{rel_path} 缺少内容「{title}」')
        result[rel_path] = sha256_file(file)
    return result


def init_episode(episode):
    episode = episode.resolve()
    require(bool(EPISODE_DIR_RE.match(episode.name)), '期目录名须符合「第NN期-标题」（两位补零且无前导空格）')
    _, ws = episode_workspace(episode)
    number = EPISODE_DIR_RE.match(episode.name)[1]
    if ws and any(p != episode and p.is_dir() and (m := EPISODE_DIR_RE.match(p.name)) and int(m[1]) == int(number)
                  for p in episode.parent.iterdir()):
        raise ValueError('工作区已有相同期号，不创建重复原号')
    # A planning-only directory may be promoted; never replace historical files or attach new IDs to old jobs.
    work = episode/'制作'
    fresh = ws and not work.exists()
    project = empty_project(episode) if fresh else None
    if not (episode/'策划稿.md').is_file():
        prompts = episode/'策划'/'提示词'
        require(prompts.resolve().is_relative_to(episode), '策划/提示词 不得指向期目录外')
        prompts.mkdir(parents=True, exist_ok=True)
    for sub in ('制作/assets', '制作/renders', '发布/封面素材'):
        (episode/sub).mkdir(parents=True, exist_ok=True)
    if fresh:
        save(work/'production.json', dict(episode=f"{ws['id']}_ep{number}", steps=[]))
        save(work/'project.json', project)
    records(episode, create=True)
    pub_log = episode/PUBLISH_RECORD_PATH
    if not pub_log.exists():
        pub_log.write_text(PUBLISH_RECORD_TEMPLATE, encoding='utf8')
    return episode


def stage_master(episode, render):
    episode = episode.resolve()
    render = render.resolve()
    renders_root = (episode/'制作'/'renders').resolve()
    require(render.is_dir() and render.is_relative_to(renders_root) and render != renders_root,
            'render 必须位于 期目录/制作/renders/ 子目录下')
    require((render/'edit.json').is_file(), '渲染目录缺少 edit.json')
    for name in MASTER_FILES:
        require((render/name).is_file(), '渲染目录缺少 '+name)
    pub_dir = episode/'发布'
    master_dir = pub_dir/'母版'
    existing = [p for p in master_dir.iterdir() if p.name != '.DS_Store'] if master_dir.is_dir() else []
    require(not master_dir.exists() or (master_dir.is_dir() and not existing),
            '发布/母版 已存在内容，更新母版前请先将旧母版移入 归档/')
    pub_dir.mkdir(parents=True, exist_ok=True)
    staging = pub_dir/f'.母版.staging.{os.getpid()}'
    require(not staging.exists(), '存在未清理的母版暂存目录，请手动检查后重试')
    try:
        staging.mkdir()
        digests = {}
        for name in MASTER_FILES:
            dst = staging/name
            shutil.copy2(render/name, dst)
            digests[name] = sha256_file(dst)
        meta = dict(source_render=_rel(render, episode), files=digests)
        save(staging/'source.json', meta)
        if master_dir.exists():
            shutil.rmtree(master_dir)
        staging.rename(master_dir)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return meta


def check_watermarks(master, preview_dir, videos_dir, config, base=None):
    if config is None:
        config = watermark_config(master)
        if config is None and not any(d.exists() for d in (preview_dir, videos_dir)):
            return {}
    require(config is not None and config.is_file(), '缺少本期工作区平台配置；也可指定 --config')
    require((preview_dir/'seed.txt').is_file() and (videos_dir/'seed.txt').is_file(), '缺少水印预览或正式导出种子')
    seed = int((preview_dir/'seed.txt').read_text())
    require(int((videos_dir/'seed.txt').read_text()) == seed, '水印预览和正式导出种子不一致')
    source = master.resolve()
    info = probe(source)
    master_hash = sha256_file(source)
    config_hash = sha256_file(config)
    profiles = json.loads(config.read_text(encoding='utf8'))
    require(isinstance(profiles, dict) and profiles, '水印配置需要平台对象')
    preview_receipt = json.loads((preview_dir/'watermarks.json').read_text(encoding='utf8'))
    videos_receipt = json.loads((videos_dir/'watermarks.json').read_text(encoding='utf8'))
    require(isinstance(preview_receipt, dict) and isinstance(videos_receipt, dict), 'watermarks.json 必须是对象')
    preview_seeds = preview_receipt.get('platform_seeds', {})
    videos_seeds = videos_receipt.get('platform_seeds', {})
    require(isinstance(preview_seeds, dict) and isinstance(videos_seeds, dict), 'platform_seeds 必须是对象')
    require(preview_seeds == videos_seeds, '预览与正式导出的增量平台种子不一致')
    for folder, receipt in ((preview_dir, preview_receipt), (videos_dir, videos_receipt)):
        require(receipt.get('master') == master_hash and receipt.get('config') == config_hash
                and receipt.get('seed') == seed, '水印母版、配置、种子或品牌图变化')
        for platform, p_seed in preview_seeds.items():
            seed_file = folder/f'seed-{platform}.txt'
            require(seed_file.is_file(), f'缺少增量平台种子文件 {seed_file.name}')
            require(int(seed_file.read_text()) == p_seed, f'平台 {platform} 种子文件与回执不一致')

    # Verify all configured platforms using either top-level seed (--all batch) or per-platform merged seed.
    batch_platforms = [p for p in profiles if p not in preview_seeds]
    expected_plans = {}
    expected_aliases = {}
    if batch_platforms:
        _, _, _, all_plans, all_aliases = watermark_plan(argparse.Namespace(
            path=source, config=config, all=True, platforms=batch_platforms, seed=seed))
        expected_plans.update(all_plans)
        expected_aliases.update(all_aliases)
    for p, p_seed in preview_seeds.items():
        require(p in profiles, f'增量平台 {p} 不在当前水印配置中')
        _, _, _, single_plans, _ = watermark_plan(argparse.Namespace(
            path=source, config=config, all=False, platform=p, seed=p_seed))
        expected_plans[p] = single_plans[p]

    expected_logos = {key: sha256_file(logo) for key, (logo, *_) in expected_plans.items() if logo}
    base_dir = base.resolve() if base is not None else videos_dir.resolve().parent
    files = {}
    for folder, receipt, ext in ((preview_dir, preview_receipt, 'jpg'), (videos_dir, videos_receipt, 'mp4')):
        require(receipt.get('aliases', {}) == expected_aliases and receipt.get('logos', {}) == expected_logos,
                '水印母版、配置、种子或品牌图变化')
        receipt_files = receipt.get('files', {})
        require(isinstance(receipt_files, dict) and set(receipt_files) == {f'{p}.{ext}' for p in expected_plans},
                '水印产物列表与当前平台配置不一致')
        for platform, (_, _, _, script) in expected_plans.items():
            require((folder/f'{platform}.ass').read_text(encoding='utf8') == script, '水印轨迹有变化')
            file = folder/f'{platform}.{ext}'
            require(file.is_file() and file.stat().st_size, '缺少水印产物 '+file.name)
            digest = sha256_file(file)
            require(receipt['files'].get(file.name) == digest, '水印产物指纹不符 '+file.name)
            if ext == 'jpg':
                with Image.open(file) as image:
                    image.verify()
            else:
                actual = probe(file)
                require(digest != master_hash and all(actual[k] == info[k] for k in ('width', 'height', 'fps'))
                        and all(actual[k] and abs(actual[k]-info[k]) <= .1 for k in ('video', 'audio')),
                        '平台文件与母版规格不符 '+file.name)
            files[_rel(file, base_dir)] = digest
    platforms = {key: _rel(videos_dir/f'{expected_aliases.get(key, key)}.mp4', base_dir)
                 for key in [*expected_plans, *expected_aliases]}
    result = dict(seed=seed, platforms=platforms, files=files)
    if preview_seeds:
        result['platform_seeds'] = preview_seeds
    return result



def frames_contact_sheet(target, out_dir=None):
    import numpy as np
    target = Path(target).resolve()
    if target.is_dir():
        if (target / '制作' / 'production.json').is_file():
            plan_path = target / '制作' / 'production.json'
        else:
            plan_path = target / 'production.json'
    else:
        plan_path = target
    require(plan_path.is_file(), f'找不到制作清单 {plan_path}')
    work_dir = plan_path.parent
    plan = json.loads(plan_path.read_text(encoding='utf8'))
    require(isinstance(plan, dict) and isinstance(plan.get('episode'), str) and isinstance(plan.get('steps'), list),
            'production.json 结构无效')
    episode_id = plan['episode']
    assets_dir = work_dir / 'assets'
    ledger_dir = work_dir / 'jobs' / 'studio'

    if out_dir is None:
        out_dir = work_dir / 'renders' / 'frames-check'
    else:
        out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    draws = {}
    draw_records = []
    warnings = []
    for step in plan['steps']:
        if not isinstance(step, dict) or step.get('tool') != 'draw':
            continue
        shot = step['shot']
        attempt = int(step.get('attempt', 1))
        req_id = f'{episode_id}-draw-{shot}-a{attempt:02d}'
        cand_file = None
        require(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}', req_id), '制作清单中的图片编号无效')
        if assets_dir.is_dir():
            require(not assets_dir.is_symlink(), '素材目录不能是软链接')
            matches = sorted(p for p in assets_dir.glob(req_id + '.*')
                             if p.suffix.lower() in {'.png', '.webp', '.jpg', '.jpeg'})
            require(len(matches) <= 1 and not any(p.is_symlink() for p in matches), '同号图片不唯一或为软链接')
            cand_file = matches[0] if matches else None
        ledger_path = ledger_dir / f'{req_id}.json'
        ledger_sha = None
        if ledger_path.is_file():
            ledger_sha = json.loads(ledger_path.read_text(encoding='utf8')).get('sha256')
        approved_sha = step.get('approved_sha256')

        if cand_file is None or not cand_file.is_file():
            rec = dict(shot=shot, request_id=req_id, role=step.get('role', 'scene'), status='missing')
            warnings.append(f'{req_id} 缺少本地图片文件')
            draws[shot] = (rec, None)
            draw_records.append(rec)
            continue

        actual_sha = sha256_file(cand_file)
        if ledger_sha and actual_sha != ledger_sha:
            raise ValueError(f'{req_id} 本地文件与台账哈希不一致')
        with Image.open(cand_file) as im:
            rgb = ImageOps.exif_transpose(im).convert('RGB')
            w, h = rgb.size
        is_9_16 = abs((w / h) - (9 / 16)) < 0.015
        is_16_9 = abs((w / h) - (16 / 9)) < 0.015
        if not (is_9_16 or is_16_9):
            warnings.append(f'{req_id} 比例非常规 ({w}x{h})')

        top_clutter = None
        if is_9_16:
            fit = np.array(ImageOps.fit(rgb, (270, 480)), dtype=np.float32)
            # y=150..310 in 1920 -> y=37..78 in 480; central x=80..1000 -> x=20..250
            band = fit[37:78, 20:250]
            gx = np.abs(np.diff(band, axis=1)).mean()
            gy = np.abs(np.diff(band, axis=0)).mean()
            top_clutter = round(float((gx + gy) / 2.0), 2)
            if top_clutter > 18.0:
                warnings.append(f'{shot} ({req_id}) 顶部叠字安全带纹理较密 (clutter={top_clutter})，请核对叠字可读性')

        rec = dict(
            shot=shot,
            request_id=req_id,
            role=step.get('role', 'scene'),
            path=str(cand_file),
            width=w,
            height=h,
            aspect='16:9' if is_16_9 else ('9:16' if is_9_16 else f'{w}:{h}'),
            sha256=actual_sha,
            approved=bool(approved_sha and approved_sha == actual_sha),
            top_clutter=top_clutter,
        )
        draws[shot] = (rec, cand_file)
        draw_records.append(rec)

    video_pairs = []
    used_in_videos = set()
    for v in (plan.get('videos') or []):
        v_shot = v['shot']
        sf = v['start_frame']
        ef = v.get('end_frame')
        require(sf in draws, f'视频 {v_shot} 引用未知首帧 {sf}')
        used_in_videos.add(sf)
        s_rec, s_file = draws[sf]
        e_rec, e_file = (draws[ef] if ef in draws else (None, None)) if ef else (None, None)
        if ef:
            require(ef in draws, f'视频 {v_shot} 引用未知尾帧 {ef}')
            used_in_videos.add(ef)
        pair_delta = None
        if s_file and e_file:
            if (s_rec['width'], s_rec['height']) != (e_rec['width'], e_rec['height']):
                raise ValueError(f"{v_shot} 首尾帧尺寸不一致：{sf}={s_rec['width']}x{s_rec['height']} vs {ef}={e_rec['width']}x{e_rec['height']}")
            with Image.open(s_file) as sa, Image.open(e_file) as ea:
                a1 = np.array(ImageOps.fit(ImageOps.exif_transpose(sa).convert('RGB'), (180, 320)), dtype=np.float32)
                a2 = np.array(ImageOps.fit(ImageOps.exif_transpose(ea).convert('RGB'), (180, 320)), dtype=np.float32)
            pair_delta = round(float(np.abs(a1 - a2).mean()), 2)
            if pair_delta < 1.2:
                warnings.append(f'{v_shot} 首尾帧 ({sf} -> {ef}) 画面几乎无差异 (delta={pair_delta})')
        video_pairs.append(dict(
            shot=v_shot,
            mode='dual_lock' if ef else 'single_start',
            start_frame=sf,
            end_frame=ef,
            pair_delta=pair_delta,
        ))

    # Build visual contact sheet tiles (each tile 520x460: left/center preview + top safe-zone guide + caption)
    tiles = []
    font_path = None
    try:
        font_path = resolve_cover_font('auto')
    except ValueError:
        pass
    f_lbl = ImageFont.truetype(str(font_path), 20) if font_path else ImageFont.load_default()
    f_sub = ImageFont.truetype(str(font_path), 16) if font_path else ImageFont.load_default()

    def _thumb_vertical(img_path, tag):
        box_w, box_h = 216, 384
        canvas = Image.new('RGB', (box_w, box_h), (24, 34, 52))
        if img_path and Path(img_path).is_file():
            with Image.open(img_path) as im:
                rgb = ImageOps.exif_transpose(im).convert('RGB')
            if rgb.width > rgb.height:
                fitted = ImageOps.contain(rgb, (box_w, box_h))
                canvas.paste(fitted, ((box_w - fitted.width) // 2, (box_h - fitted.height) // 2))
            else:
                canvas = ImageOps.fit(rgb, (box_w, box_h))
                d = ImageDraw.Draw(canvas)
                # Top pop_text guide band y=150..310 -> 30..62 in 384px height
                d.rectangle((14, 30, box_w - 14, 62), outline=(255, 216, 68), width=1)
        d = ImageDraw.Draw(canvas)
        d.rectangle((0, box_h - 24, box_w, box_h), fill=(12, 20, 34))
        d.text((8, box_h - 21), tag, font=f_sub, fill=(235, 242, 252))
        return canvas

    # First: cards & standalone draws not already shown in video_pairs
    for rec, fpath in draws.values():
        if rec['shot'] in used_in_videos and rec.get('role') != 'card':
            continue
        tile = Image.new('RGB', (520, 456), (15, 24, 40))
        td = ImageDraw.Draw(tile)
        th = _thumb_vertical(fpath, f"{rec['shot']} ({rec['aspect']})")
        tile.paste(th, ((520 - th.width) // 2, 14))
        status_tag = 'APPROVED' if rec.get('approved') else rec.get('status', 'PENDING').upper()
        td.text((18, 408), f"[{rec['role']}] {rec['shot']} · {status_tag}", font=f_lbl, fill=(255, 224, 82))
        clut = f"top_clutter={rec['top_clutter']}" if rec.get('top_clutter') is not None else rec.get('aspect', '')
        td.text((18, 432), f"{rec['request_id']}  {clut}", font=f_sub, fill=(186, 204, 228))
        tiles.append(tile)

    # Next: every video shot (single start or start -> end side-by-side)
    for vp in video_pairs:
        tile = Image.new('RGB', (520, 456), (15, 24, 40))
        td = ImageDraw.Draw(tile)
        _, sf_path = draws[vp['start_frame']]
        if vp['end_frame']:
            _, ef_path = draws[vp['end_frame']]
            t1 = _thumb_vertical(sf_path, f"START: {vp['start_frame']}")
            t2 = _thumb_vertical(ef_path, f"END: {vp['end_frame']}")
            tile.paste(t1, (28, 14))
            tile.paste(t2, (276, 14))
            td.text((254, 196), '→', font=f_lbl, fill=(255, 218, 68))
            hdr = f"{vp['shot']} · 双锁 ({vp['start_frame']} → {vp['end_frame']})"
            sub = f"pair_delta={vp['pair_delta']}  (黄框=顶部跳字净空带)"
        else:
            t1 = _thumb_vertical(sf_path, f"START: {vp['start_frame']}")
            tile.paste(t1, ((520 - t1.width) // 2, 14))
            hdr = f"{vp['shot']} · 单首帧 ({vp['start_frame']})"
            s_clut = draws[vp['start_frame']][0].get('top_clutter')
            sub = f"top_clutter={s_clut}  (黄框=顶部跳字净空带)"
        td.text((18, 408), hdr, font=f_lbl, fill=(110, 222, 255) if vp['end_frame'] else (245, 248, 255))
        td.text((18, 432), sub, font=f_sub, fill=(186, 204, 228))
        tiles.append(tile)

    cols = 2 if len(tiles) > 1 else 1
    rows_n = max(1, (len(tiles) + cols - 1) // cols)
    sheet = Image.new('RGB', (cols * 520 + (cols + 1) * 16, rows_n * 456 + (rows_n + 1) * 16), (9, 15, 26))
    for idx, tile in enumerate(tiles):
        r_i, c_i = divmod(idx, cols)
        sheet.paste(tile, (16 + c_i * (520 + 16), 16 + r_i * (456 + 16)))
    sheet_path = out_dir / 'keyframes.jpg'
    sheet.save(sheet_path, quality=93)

    report = dict(
        episode=episode_id,
        contact_sheet=str(sheet_path),
        draws=draw_records,
        videos=video_pairs,
        warnings=warnings,
    )
    json_path = out_dir / 'keyframes.json'
    json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    return report


def audit(args):
    episode = args.episode.resolve()
    work = (episode/'制作').resolve()
    pub = episode/'发布'
    master_dir = pub/'母版'
    out = pub/'验收'
    require(not out.exists(), '发布/验收 已存在，重新验收前请先移入 归档/')
    source_meta_path = master_dir/'source.json'
    require(source_meta_path.is_file(), '缺少 发布/母版/source.json，请先运行 release.py stage')
    source_meta = json.loads(source_meta_path.read_text(encoding='utf8'))
    render = args.render.resolve() if getattr(args, 'render', None) else (episode/source_meta['source_render']).resolve()
    renders_root = (work/'renders').resolve()
    require(render.is_dir() and render.is_relative_to(renders_root) and render != renders_root,
            'render 必须位于 制作/renders/ 子目录下')
    require(_rel(render, episode) == source_meta.get('source_render'), '指定的 render 与 发布/母版/source.json 不一致')
    for name in MASTER_FILES:
        src, dst = render/name, master_dir/name
        require(src.is_file() and dst.is_file(), '缺少母版或渲染文件 '+name)
        digest = sha256_file(dst)
        require(digest == sha256_file(src) and digest == source_meta.get('files', {}).get(name),
                f'发布/母版/{name} 与源渲染或 source.json 指纹不一致')

    edit = json.loads((render/'edit.json').read_text(encoding='utf8'))
    p = edit['project']
    preflight(p, edit)
    copy_path = pub/'发布文案.md'
    covers = check_copy(copy_path, require_landscape=getattr(args, 'require_landscape', False))
    files = ([src for s in p['shots'] for src in ([s['source'], s['end_source']] if 'end_source' in s else [s['source']])]
             + [ov['source'] for ov in p.get('overlays', []) if 'source' in ov]
             + [p[k] for k in ('voiceover', 'bgm') if k in p]
             + [clip['source'] for clip in p.get('audio_clips', [])]
             + [item['source'] for item in p.get('sfx', []) if 'source' in item])
    for name, record in zip(files, edit['inputs'], strict=True):
        path = (work/name).resolve()
        require(path.is_relative_to(work) and path.is_file(), '素材路径无效 '+name)
        require(sha256_file(path) == record['sha256'], '素材变化 '+name)

    film = master_dir/'film.mp4'
    receipt = render/'report.json'
    original = json.loads(receipt.read_text(encoding='utf8')) if receipt.is_file() else {}
    require(isinstance(original, dict), 'report.json 必须是对象')
    if 'sha256' in original:
        require(isinstance(original['sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', original['sha256']),
                'report.json 成片指纹格式无效')
    documents = records(episode)
    marks = check_watermarks(film, pub/'平台版'/'preview', pub/'平台版'/'videos',
                             getattr(args, 'config', None), base=episode)
    wm_platforms = list(marks.get('platforms', {}).keys())
    if any(k.lower() in LANDSCAPE_PLATFORMS for k in wm_platforms):
        require(covers and covers.get('landscape_cover'), '平台配置含横屏封面平台，发布文案缺少横屏封面')
    if any(k.lower() == 'xiaohongshu' for k in wm_platforms) and copy_path.is_file():
        check_copy(copy_path, require_landscape=bool(covers and covers.get('landscape_cover')),
                   platforms=wm_platforms)
    with tempfile.TemporaryDirectory() as d:
        layout = subtitles(p, Path(d))
        for name in ('film.ass', 'film.srt'):
            require((Path(d)/name).read_bytes() == (master_dir/name).read_bytes(),
                    '成片字幕与当前安全排版不一致，请重新渲染 '+name)

    out.mkdir(parents=True)
    report = validate(film, out, p['shots'])
    matched = verify_render(edit, original, report)
    unexpected = _unexpected_review(report['review'], p['shots'], float(p['shots'][-1]['end']))
    require(not unexpected and abs(report['video']-p['shots'][-1]['end']) <= .1, '请复核技术报告')
    require(abs(float(report['loudness'])-p['target_lufs']) <= 1 and
            float(report['peak']) <= p.get('peak_db', -1.5)+.1, '响度或峰值超出容差')
    with Image.open(args.card) as source:
        card = ImageOps.contain(source.convert('RGB'), (180, 320))
    for i, shot in enumerate(p['shots']):
        if i % 6 == 0:
            sheet = Image.new('RGB', (720, 340*min(6, len(p['shots'])-i)), '#112039')
        y = i % 6 * 340
        sheet.paste(card, (0, y))
        ImageDraw.Draw(sheet).text((6, y+322), f"{i+1:02}   {shot['start']} - {shot['end']} s")
        start, end = shot['start'], shot['end']
        for col, t in enumerate((start+.05, (start+end)/2, end-.05), 1):
            data = subprocess.check_output([FF, '-v', 'error', '-ss', str(t), '-i', film,
                                            '-frames:v', '1', '-vf', 'scale=180:320', '-pix_fmt', 'rgb24',
                                            '-f', 'rawvideo', '-'])
            sheet.paste(Image.frombytes('RGB', (180, 320), data), (180*col, y))
        if i % 6 == 5 or i == len(p['shots'])-1:
            sheet.save(out/f'角色审查-{i//6+1}.jpg', quality=94)

    cover_path = copy_path.parent/covers['cover']
    manifest = dict(
        episode=episode.name,
        master=_rel(film, episode),
        source_render=_rel(render, episode),
        sha256=report['sha256'],
        matched=matched,
        edit=sha256_file(render/'edit.json'),
        copy=sha256_file(copy_path),
        copy_path=_rel(copy_path, episode),
        cover=sha256_file(cover_path),
        cover_path=_rel(cover_path, episode),
        card=sha256_file(args.card),
        records=documents,
        watermarks=marks,
        captions=[dict(layer=layer, start=start, end=end, bounds=box)
                  for layer, start, end, _, _, box in layout],
        manual_review='请核对 制作/制作记录.md 中的播放、试听、事实及平台裁切结果')
    if covers and covers.get('landscape_cover'):
        wide_path = copy_path.parent/covers['landscape_cover']
        manifest['landscape_cover'] = sha256_file(wide_path)
        manifest['landscape_cover_path'] = _rel(wide_path, episode)
    save(out/'交付清单.json', manifest)
    if matched:
        print('技术检查通过。角色、动作、事实、音色与裁切仍需人工复核。')
    else:
        print('基础技术检查通过；旧渲染缺少成片指纹，未验证文件身份。仍需人工复核。')


def _check_rel_file(episode, rel_path, expected_sha, label, errors, drift_bucket=None):
    if not isinstance(rel_path, str) or not rel_path.strip() or Path(rel_path).is_absolute():
        errors.append(f'{label} 须为非空相对路径：{rel_path!r}')
        return
    target = (episode/rel_path).resolve()
    if not target.is_relative_to(episode) or not target.is_file():
        errors.append(f'{label} 缺失或越界：{rel_path}')
        return
    if not isinstance(expected_sha, str) or not SHA256_RE.fullmatch(expected_sha):
        errors.append(f'{label} 缺少有效 SHA-256 指纹：{rel_path}')
        return
    if sha256_file(target) != expected_sha:
        bucket = errors if drift_bucket is None else drift_bucket
        bucket.append(f'{label} 指纹不匹配：{rel_path}')


def doctor(episode, stage='auto'):
    episode = episode.resolve()
    errors, warnings = [], []
    if not episode.is_dir():
        return dict(episode=episode.name, stage=stage, ok=False, errors=['期目录不存在'], warnings=[])
    match = EPISODE_DIR_RE.match(episode.name)
    ep_num = match[1] if match else None
    if not match:
        errors.append(f'期目录名不符合「第NN期-标题」（两位补零）：{episode.name}')

    entries = sorted(p.name for p in episode.iterdir() if p.name != '.DS_Store')
    extra = [name for name in entries if name not in ALLOWED_ROOT_ENTRIES]
    if extra:
        errors.append('期根存在规范外条目：' + '、'.join(extra))
    legacy = (episode/'策划稿.md').is_file()
    plan = (episode/'策划'/'策划案.md').is_file()
    if legacy and plan:
        errors.append('策划入口重复，请归档旧版 策划稿.md')
    elif not (legacy or plan):
        errors.append('缺少 策划/策划案.md 或旧版 策划稿.md')

    if stage == 'auto':
        if (episode/'发布'/'验收'/'交付清单.json').is_file():
            stage = 'ready'
        elif (episode/'制作').exists() or (episode/'发布').exists():
            stage = 'producing'
        else:
            stage = 'draft'

    archive_dir = episode/'归档'
    for path in sorted(episode.rglob('*')):
        if path.name == '.DS_Store':
            continue
        rel_str = path.relative_to(episode).as_posix()
        if archive_dir.exists() and (path == archive_dir or archive_dir in path.parents):
            continue
        if path.is_symlink() and not path.resolve().is_relative_to(episode):
            errors.append('禁止指向期目录外的软链接：' + rel_str)
            continue
        if path.is_file():
            if path.suffix.lower() in FORBIDDEN_SCRIPT_EXTS:
                errors.append('禁止在期目录放置可执行脚本：' + rel_str)
            elif re.fullmatch(r'plan-.*\.json', path.name):
                errors.append('禁止在期目录放置临时计划文件：' + rel_str)

    work = (episode/'制作').resolve()
    pub = (episode/'发布').resolve()
    prod_file = work/'production.json'
    if prod_file.is_file() and ep_num:
        try:
            prod = json.loads(prod_file.read_text(encoding='utf8'))
            if not isinstance(prod, dict):
                errors.append('制作/production.json 必须是 JSON 对象')
            else:
                ep_id = prod.get('episode', '')
                _, ws = episode_workspace(episode)
                prefix = rf"(?:{re.escape(ws['id'])}_)?" if ws else ''
                if not isinstance(ep_id, str) or not re.fullmatch(rf'{prefix}ep{re.escape(ep_num)}(?:r\d+)?', ep_id):
                    warnings.append(f'制作/production.json 的 episode={ep_id!r} 与期号 ep{ep_num} 不一致')
        except (OSError, ValueError, TypeError) as exc:
            errors.append(f'无法解析 制作/production.json：{exc}')

    if stage in ('producing', 'ready'):
        if not work.is_dir():
            errors.append('缺少 制作/ 目录')
        else:
            for item in ('project.json', 'assets', 'renders'):
                if not (work/item).exists():
                    errors.append('缺少 制作/' + item)
            if not (work/'制作记录.md').is_file():
                warnings.append('缺少 制作/制作记录.md')
            for child in sorted(work.iterdir()):
                if child.is_dir() and LOOSE_RENDER_RE.match(child.name):
                    errors.append(f'渲染目录应移入 制作/renders/：制作/{child.name}')
        if not pub.is_dir():
            warnings.append('缺少 发布/ 目录')

    if stage == 'ready':
        required_ready = ('复盘分析.md', '制作/制作记录.md', '发布/发布文案.md',
                          '发布/母版/film.mp4', '发布/母版/film.ass', '发布/母版/film.srt',
                          '发布/母版/source.json', '发布/验收/交付清单.json')
        for rel in required_ready:
            if not (episode/rel).is_file():
                errors.append('缺少必需交付文件：' + rel)

        manifest = None
        manifest_path = pub/'验收'/'交付清单.json'
        if manifest_path.is_file():
            try:
                parsed = json.loads(manifest_path.read_text(encoding='utf8'))
                if not isinstance(parsed, dict):
                    errors.append('发布/验收/交付清单.json 必须是 JSON 对象')
                else:
                    manifest = parsed
                    _check_rel_file(episode, manifest.get('master'), manifest.get('sha256'), '母版', errors)
                    _check_rel_file(episode, manifest.get('copy_path'), manifest.get('copy'), '发布文案', errors)
                    _check_rel_file(episode, manifest.get('cover_path'), manifest.get('cover'), '竖屏封面', errors)
                    if 'landscape_cover_path' in manifest or 'landscape_cover' in manifest:
                        _check_rel_file(episode, manifest.get('landscape_cover_path'),
                                        manifest.get('landscape_cover'), '横屏封面', errors)
                    rec_map = manifest.get('records')
                    if not isinstance(rec_map, dict) or not rec_map:
                        errors.append('交付清单.json 缺少有效的 records 映射')
                    else:
                        # Records may be appended with post-publish retrospectives; drift is warned, missing is an error.
                        for rel, digest in rec_map.items():
                            _check_rel_file(episode, rel, digest, f'过程记录({rel})', errors, drift_bucket=warnings)
                    wm = manifest.get('watermarks', {})
                    if not isinstance(wm, dict):
                        errors.append('交付清单.json 的 watermarks 字段格式无效')
                    else:
                        wm_files = wm.get('files', {})
                        if not isinstance(wm_files, dict):
                            errors.append('交付清单.json 的 watermarks.files 字段格式无效')
                        else:
                            for rel, digest in wm_files.items():
                                _check_rel_file(episode, rel, digest, f'平台版({rel})', errors)
            except (OSError, ValueError, TypeError, AttributeError) as exc:
                errors.append(f'无法解析 发布/验收/交付清单.json：{exc}')

        source_meta = pub/'母版'/'source.json'
        if source_meta.is_file():
            try:
                meta = json.loads(source_meta.read_text(encoding='utf8'))
                if not isinstance(meta, dict):
                    errors.append('发布/母版/source.json 必须是 JSON 对象')
                else:
                    src_rel = meta.get('source_render')
                    renders_root = (work/'renders').resolve()
                    if not isinstance(src_rel, str) or not src_rel.strip() or Path(src_rel).is_absolute():
                        errors.append(f'source.json 的 source_render 须为非空相对路径：{src_rel!r}')
                    else:
                        src_dir = (episode/src_rel).resolve()
                        if not src_dir.is_dir() or not src_dir.is_relative_to(renders_root) or src_dir == renders_root:
                            errors.append(f'母版来源渲染目录无效或越界：{src_rel}')
                    meta_files = meta.get('files')
                    if not isinstance(meta_files, dict) or set(meta_files) != set(MASTER_FILES):
                        errors.append('source.json 的 files 必须精确包含 film.mp4、film.ass、film.srt')
                    else:
                        for name in MASTER_FILES:
                            _check_rel_file(episode, f'发布/母版/{name}', meta_files[name], f'母版({name})', errors)
                        if manifest is not None:
                            if manifest.get('source_render') != src_rel:
                                errors.append('交付清单.json 与 source.json 的 source_render 不一致')
                            if manifest.get('sha256') != meta_files.get('film.mp4'):
                                errors.append('交付清单.json 与 source.json 的母版指纹不一致')
            except (OSError, ValueError, TypeError, AttributeError) as exc:
                errors.append(f'无法解析 发布/母版/source.json：{exc}')

    if stage in ('producing', 'ready') and (work/'project.json').is_file() and (work/'production.json').is_file():
        try:
            pj = json.loads((work/'project.json').read_text(encoding='utf8'))
            shots_l = pj.get('shots') if isinstance(pj, dict) else None
            if isinstance(shots_l, list) and shots_l:
                miss_p = [str(s.get('id', '?')) for s in shots_l if isinstance(s, dict)
                          and not (isinstance(s.get('flow'), dict) and str(s['flow'].get('prompt', '')).strip())
                          and not str(s.get('prompt', '')).strip()]
                miss_n = [str(s.get('id', '?')) for s in shots_l if isinstance(s, dict)
                          and not str(s.get('narration', '')).strip()]
                if miss_p:
                    warnings.append('工作台分镜缺少提示词（可运行 production.mjs sync-meta 自动同步）：' + ', '.join(miss_p))
                if miss_n:
                    warnings.append('工作台分镜缺少逐镜口播 narration（可运行 production.mjs sync-meta 自动同步）：' + ', '.join(miss_n))
        except Exception:
            pass

    return dict(episode=episode.name, stage=stage, ok=not errors, errors=errors, warnings=warnings)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(required=True, dest='action')
    commands.add_parser('init').add_argument('episode', type=Path)
    commands.add_parser('records').add_argument('root', type=Path)
    commands.add_parser('preflight').add_argument('project', type=Path)
    stage_cmd = commands.add_parser('stage')
    stage_cmd.add_argument('episode', type=Path)
    stage_cmd.add_argument('render', type=Path)
    frames_cmd = commands.add_parser('frames')
    frames_cmd.add_argument('target', type=Path)
    frames_cmd.add_argument('--out', type=Path, default=None)
    copy_cmd = commands.add_parser('copy')
    copy_cmd.add_argument('copy', type=Path)
    copy_cmd.add_argument('--require-landscape', action='store_true')
    copy_cmd.add_argument('--platforms', default='', help='逗号分隔的目标平台键名，如 xiaohongshu,bilibili,wechat')
    art = commands.add_parser('cover')
    for key in ('image', 'font', 'out'):
        art.add_argument(key, type=Path)
    art.add_argument('lines', nargs='+')
    art.add_argument('--ratio', choices=('9:16', '16:9'), default='9:16')
    art.add_argument('--y', type=int, default=None)
    art.add_argument('--force', action='store_true')
    check = commands.add_parser('audit')
    check.add_argument('episode', type=Path)
    check.add_argument('--card', type=Path, required=True)
    check.add_argument('--render', type=Path)
    check.add_argument('--config', type=Path)
    check.add_argument('--require-landscape', action='store_true')
    doc = commands.add_parser('doctor')
    doc.add_argument('episode', type=Path)
    doc.add_argument('--stage', choices=('auto', 'draft', 'producing', 'ready'), default='auto')
    args = cli.parse_args()
    try:
        if args.action == 'init':
            init_episode(args.episode)
        elif args.action == 'records':
            records(args.root, create=True)
        elif args.action == 'preflight':
            preflight(json.loads(args.project.read_text(encoding='utf8')))
        elif args.action == 'stage':
            print(json.dumps(stage_master(args.episode, args.render), ensure_ascii=False, indent=2))
        elif args.action == 'frames':
            print(json.dumps(frames_contact_sheet(args.target, args.out), ensure_ascii=False, indent=2))
        elif args.action == 'copy':
            plats = [x.strip() for x in args.platforms.split(',') if x.strip()]
            check_copy(args.copy, require_landscape=args.require_landscape, platforms=plats)
        elif args.action == 'cover':
            cover(args)
        elif args.action == 'doctor':
            result = doctor(args.episode, stage=args.stage)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            if not result['ok']:
                raise SystemExit(1)
        else:
            audit(args)
    except (OSError, KeyError, TypeError, ValueError, subprocess.CalledProcessError) as error:
        cli.error(str(error))
