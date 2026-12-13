"""Offline checks and publication artwork for vertical VideoKit projects."""
import argparse
from fractions import Fraction
import json
from pathlib import Path
import re
import subprocess

from PIL import Image, ImageDraw, ImageFont, ImageOps
from videokit import FF, PRESETS, number, require, sha256_file, shot_timing, validate


def preflight(p, edit=None):
    require('target_lufs' in p, '发布工程缺少 target_lufs')
    number(p['target_lufs'], -35, -10)
    require(p['shots'], '缺少镜头')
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


def check_copy(file):
    text = file.read_text(encoding='utf8')
    match = re.search(r'^封面图[：:]\s*`?([^/`\s]+?\.(?:jpg|jpeg|png))`?(?=。|\s|$)', text, re.M | re.I)
    require(match and (file.parent/match[1]).is_file(), '封面文件不存在或引用格式错误')
    with Image.open(file.parent/match[1]) as cover:
        require(cover.width >= 1080 and cover.width*16 == cover.height*9, '封面须至少 1080×1920 且为 9:16')
        cover.verify()
    sections = re.split(r'^## +(.+)$', text, flags=re.M)
    fields = dict(zip(sections[1::2], sections[2::2]))
    for key in ('标题', '视频介绍', '置顶评论'):
        require(fields.get(key, fields.get('正文', '') if key == '视频介绍' else '').strip(), '缺少'+key)
    require(re.search(r'(?m)(?:^|\s)#[^#\s]+', text), '缺少话题标签')
    require(not re.search(r'待填写|\{\{|\[.*?Icon\]', text, re.I), '文案含占位符')


def cover(args):
    require(1 <= len(args.lines) <= 2 and all(s.strip() and len(s) <= 12 for s in args.lines), '标题需一至两行，每行最多十二字')
    with Image.open(args.image) as source:
        image = ImageOps.fit(ImageOps.exif_transpose(source).convert('RGB'), (1080, 1920))
    draw = ImageDraw.Draw(image)
    for i, line in enumerate(args.lines):
        font = ImageFont.truetype(str(args.font), min(135, 925//len(line)))
        require(draw.textlength(line, font=font) <= 970, '标题过宽')
        draw.text((540, args.y+i*153), line, font=font, anchor='mm', stroke_width=9,
                  stroke_fill='#102340', fill='#ffde47' if i else 'white')
    args.out.mkdir()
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


def audit(args):
    edit = json.loads((args.render/'edit.json').read_text(encoding='utf8'))
    p = edit['project']
    preflight(p, edit)
    check_copy(args.copy)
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
    args.out.mkdir()
    report = validate(film, args.out)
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
    if matched:
        print('技术检查通过。角色、动作、事实、音色与裁切仍需人工复核。')
    else:
        print('基础技术检查通过；旧渲染缺少成片指纹，未验证文件身份。仍需人工复核。')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(required=True, dest='action')
    commands.add_parser('preflight').add_argument('project', type=Path)
    commands.add_parser('copy').add_argument('copy', type=Path)
    art = commands.add_parser('cover')
    for key in ('image', 'font', 'out'):
        art.add_argument(key, type=Path)
    art.add_argument('lines', nargs='+')
    art.add_argument('--y', type=int, choices=range(100, 1661), metavar='100..1660', default=540)
    check = commands.add_parser('audit')
    for key in ('render', 'copy', 'card', 'out'):
        check.add_argument(key, type=Path)
    args = cli.parse_args()
    try:
        if args.action == 'preflight':
            preflight(json.loads(args.project.read_text(encoding='utf8')))
        elif args.action == 'copy':
            check_copy(args.copy)
        elif args.action == 'cover':
            cover(args)
        else:
            audit(args)
    except (OSError, KeyError, TypeError, ValueError, subprocess.CalledProcessError) as error:
        cli.error(str(error))
