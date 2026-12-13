"""Offline checks and publication artwork for vertical VideoKit projects."""
import argparse
from fractions import Fraction
import json
from pathlib import Path
import re
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont, ImageOps
from videokit import (FF, PRESETS, WATERMARK_CONFIG, number, probe, require, save, sha256_file, shot_timing, subtitles,
                      validate, watermark_identity, watermark_plan)


def preflight(p, edit=None):
    require('target_lufs' in p, '发布工程缺少 target_lufs')
    number(p['target_lufs'], -35, -10)
    require(p['shots'], '缺少镜头')
    if edit is None and (p.get('captions') or p.get('overlays')):
        with tempfile.TemporaryDirectory() as d:
            subtitles(p, Path(d))
    for index, shot in enumerate(p['shots']):
        flow = shot.get('flow', {})
        if edit:
            shot_timing(shot, PRESETS[edit['preset']][1], edit['inputs'][index]['video'])
        elif 'duration_seconds' in flow:
            for _, fps in PRESETS.values():
                shot_timing(shot, fps, number(flow['duration_seconds'], 3, 15))
        prompt = flow.get('prompt', '')
        require(not re.search(r'[\U0001F000-\U0001FAFF\u2600-\u27bf]|\{\{|\$\{|\[[^]]*icon\]', prompt, re.I),
                f"{shot['id']} 含图标或占位符，请改为动作描述或后期叠加")


LANDSCAPE_PLATFORMS = {'bilibili', 'wechat_mp', 'wechat-mp', 'mp'}


def check_copy(file, require_landscape=False):
    text = file.read_text(encoding='utf8')
    match = re.search(r'^封面图[：:]\s*`?([^/`\s]+?\.(?:jpg|jpeg|png))`?(?=。|，|,|；|;|（|\(|\s|$)', text, re.M | re.I)
    require(match and (file.parent/match[1]).is_file(), '封面文件不存在或引用格式错误')
    with Image.open(file.parent/match[1]) as cover:
        require(cover.width >= 1080 and cover.width*16 == cover.height*9, '封面须至少 1080×1920 且为 9:16')
        cover.verify()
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
    require(re.search(r'(?m)(?:^|\s)#[^#\s]+', text), '缺少话题标签')
    require(not re.search(r'待填写|\{\{|\[.*?Icon\]', text, re.I), '文案含占位符')
    return dict(cover=match[1], landscape_cover=landscape[1] if landscape else None)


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
    with Image.open(args.image) as source:
        prepared = ImageOps.exif_transpose(source).convert('RGB')
        if wide:
            require(prepared.width > prepared.height, '横屏封面底图须为横图（宽大于高），请单独生成 16:9 底图')
        image = ImageOps.fit(prepared, size)
    draw = ImageDraw.Draw(image)
    max_size, span, limit, step = (130, 1180, 1240, 148) if wide else (135, 925, 970, 153)
    for i, line in enumerate(args.lines):
        font = ImageFont.truetype(str(args.font), min(max_size, span//len(line)))
        require(draw.textlength(line, font=font) <= limit, '标题过宽')
        draw.text((size[0]//2, y+i*step), line, font=font, anchor='mm', stroke_width=9,
                  stroke_fill='#102340', fill='#ffde47' if i else 'white')
    args.out.mkdir(parents=True)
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


RECORDS = {
    '制作记录.md': ['制作时间线', '任务编号与产物', '异常与恢复验证', '生产与排障耗时', '额度与资源消耗',
                '技术与逐镜验收', '播放与试听', '事实核查', '平台裁切与水印', '待办与风险'],
    '复盘分析.md': ['已核实根因', '重复问题', '改进措施', '遗留问题', '下期验证项'],
}


def records(root, create=False):
    result = {}
    for name, headings in RECORDS.items():
        file = root/name
        if create:
            if not file.exists():
                with file.open('x', encoding='utf8') as stream:
                    stream.write('# '+file.stem+'\n'+''.join(f'\n## {title}\n\n待填写\n' for title in headings))
            continue
        require(file.is_file(), '缺少 '+name)
        parts = re.split(r'^## +(.+)$', file.read_text(encoding='utf8'), flags=re.M)
        sections = dict(zip(parts[1::2], parts[2::2]))
        for title in headings:
            body = sections.get(title, '').strip()
            require(body and not re.search(r'待填写|\{\{|^[-—.\s]*$', body), f'{name} 缺少内容「{title}」')
        result[name] = sha256_file(file)
    return result


def check_watermarks(render, config):
    if config is None:
        config = WATERMARK_CONFIG
        if not config.exists() and not any((render/name).exists() for name in ('watermark-preview', 'watermarks')):
            return {}
    preview, final = render/'watermark-preview', render/'watermarks'
    require(config.is_file(), '缺少平台配置')
    require((preview/'seed.txt').is_file() and (final/'seed.txt').is_file(), '缺少水印预览或正式导出种子')
    seed = int((preview/'seed.txt').read_text())
    require(int((final/'seed.txt').read_text()) == seed, '水印预览和正式导出种子不一致')
    source, info, _, plans, aliases = watermark_plan(argparse.Namespace(
        path=render/'film.mp4', config=config, all=True, seed=seed))
    identity = watermark_identity(source, config, seed, plans, aliases)
    files = {}
    for folder, ext in [(preview, 'jpg'), (final, 'mp4')]:
        receipt = json.loads((folder/'watermarks.json').read_text(encoding='utf8'))
        require(all(receipt.get(k) == v for k, v in identity.items()), '水印母版、配置、种子或品牌图变化')
        for platform, (_, _, _, script) in plans.items():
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
                require(digest != identity['master'] and all(actual[k] == info[k] for k in ('width', 'height', 'fps'))
                        and all(actual[k] and abs(actual[k]-info[k]) <= .1 for k in ('video', 'audio')),
                        '平台文件与母版规格不符 '+file.name)
            files[str(file.relative_to(render))] = digest
    return dict(seed=seed, platforms={key: f'watermarks/{aliases.get(key, key)}.mp4' for key in [*plans, *aliases]},
                files=files)


def audit(args):
    edit = json.loads((args.render/'edit.json').read_text(encoding='utf8'))
    p = edit['project']
    preflight(p, edit)
    covers = check_copy(args.copy, require_landscape=getattr(args, 'require_landscape', False))
    root = args.render.resolve().parent
    files = [s['source'] for s in p['shots']] + [p[k] for k in ('voiceover', 'bgm') if k in p]
    for name, record in zip(files, edit['inputs'], strict=True):
        path = (root/name).resolve()
        require(path.is_relative_to(root) and path.is_file(), '素材路径无效 '+name)
        require(sha256_file(path) == record['sha256'], '素材变化 '+name)
    film = args.render/'film.mp4'
    receipt = args.render/'report.json'
    original = json.loads(receipt.read_text(encoding='utf8')) if receipt.is_file() else {}
    require(isinstance(original, dict), 'report.json 必须是对象')
    if 'sha256' in original:
        require(isinstance(original['sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', original['sha256']),
                'report.json 成片指纹格式无效')
    project = args.project_root or root.parent
    documents = records(project)
    marks = check_watermarks(args.render, args.config)
    if any(k.lower() in LANDSCAPE_PLATFORMS for k in marks.get('platforms', {})):
        require(covers and covers.get('landscape_cover'), '平台配置含横屏封面平台，发布文案缺少横屏封面')
    with tempfile.TemporaryDirectory() as d:
        layout = subtitles(p, Path(d))
        for name in ('film.ass', 'film.srt'):
            require((Path(d)/name).read_bytes() == (args.render/name).read_bytes(),
                    '成片字幕与当前安全排版不一致，请重新渲染 '+name)
    args.out.mkdir()
    report = validate(film, args.out, p['shots'])
    matched = verify_render(edit, original, report)
    require(not report['review'] and abs(report['video']-p['shots'][-1]['end']) <= .1, '请复核技术报告')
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
            sheet.save(args.out/f'角色审查-{i//6+1}.jpg', quality=94)
    manifest = dict(
        master=str(film.resolve()), sha256=report['sha256'], matched=matched,
        edit=sha256_file(args.render/'edit.json'), copy=sha256_file(args.copy), card=sha256_file(args.card),
        records=documents, watermarks=marks, captions=[dict(layer=layer, start=start, end=end, bounds=box)
                                                    for layer, start, end, _, _, box in layout],
        manual_review='请核对制作记录中的播放、试听、事实及平台裁切结果')
    if covers and covers.get('landscape_cover'):
        manifest['landscape_cover'] = sha256_file(args.copy.parent/covers['landscape_cover'])
    save(args.out/'交付清单.json', manifest)
    if matched:
        print('技术检查通过。角色、动作、事实、音色与裁切仍需人工复核。')
    else:
        print('基础技术检查通过；旧渲染缺少成片指纹，未验证文件身份。仍需人工复核。')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(required=True, dest='action')
    commands.add_parser('records').add_argument('root', type=Path)
    commands.add_parser('preflight').add_argument('project', type=Path)
    copy_cmd = commands.add_parser('copy')
    copy_cmd.add_argument('copy', type=Path)
    copy_cmd.add_argument('--require-landscape', action='store_true')
    art = commands.add_parser('cover')
    for key in ('image', 'font', 'out'):
        art.add_argument(key, type=Path)
    art.add_argument('lines', nargs='+')
    art.add_argument('--ratio', choices=('9:16', '16:9'), default='9:16')
    art.add_argument('--y', type=int, default=None)
    check = commands.add_parser('audit')
    check.add_argument('--project-root', type=Path)
    check.add_argument('--config', type=Path)
    check.add_argument('--require-landscape', action='store_true')
    for key in ('render', 'copy', 'card', 'out'):
        check.add_argument(key, type=Path)
    args = cli.parse_args()
    try:
        if args.action == 'records':
            records(args.root, create=True)
        elif args.action == 'preflight':
            preflight(json.loads(args.project.read_text(encoding='utf8')))
        elif args.action == 'copy':
            check_copy(args.copy, require_landscape=args.require_landscape)
        elif args.action == 'cover':
            cover(args)
        else:
            audit(args)
    except (OSError, KeyError, TypeError, ValueError, subprocess.CalledProcessError) as error:
        cli.error(str(error))
