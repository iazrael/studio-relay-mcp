"""Resolve a production CLI input against its own episode, never the launch directory."""
import json
import re
from pathlib import Path

EPISODE_DIR_RE = re.compile(r'^第([0-9]{2,})期-\S')


def episode_workspace(path):
    """Return (episode directory, workspace manifest) or (None, None) for standalone CLI."""
    path = Path(path).absolute()
    ep = next((p for p in (path, *path.parents) if EPISODE_DIR_RE.match(p.name)), None)
    if ep is None:
        return None, None
    manifest = ep.parent / 'workspace.json'
    if not manifest.exists() and not manifest.is_symlink():
        return None, None
    if manifest.is_symlink() or not manifest.is_file() or ep.is_symlink() or not path.resolve().is_relative_to(ep.resolve()):
        raise ValueError('工作区路径不安全')
    data = json.loads(manifest.read_text(encoding='utf8'))
    if not isinstance(data, dict) or type(data.get('schemaVersion')) is not int or data['schemaVersion'] != 1 or not isinstance(data.get('id'), str) or not re.fullmatch(r'[a-z][a-z0-9_]{0,19}', data['id']):
        raise ValueError('workspace.json 版本或 id 无效')
    return ep, data


def watermark_config(source):
    ep, data = episode_workspace(source)
    if not data or 'watermarkConfig' not in data:
        return None
    rel = data['watermarkConfig']
    if not isinstance(rel, str) or not rel or Path(rel).is_absolute() or '..' in Path(rel).parts or '\\' in rel:
        raise ValueError('watermarkConfig 必须是工作区内的相对路径')
    root = ep.parent.resolve()
    cfg = root / rel
    if cfg.resolve() != cfg or not cfg.is_file():
        raise ValueError('watermarkConfig 文件缺失或不是工作区内的普通文件')
    return cfg
