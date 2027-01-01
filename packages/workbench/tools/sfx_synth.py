"""Deterministic 48kHz 16-bit stereo studio SFX synthesizer for VideoKit.

Generates clean, copyright-free procedural sound effects for 3D clay/Pixar
science explainers without external downloads or non-deterministic noise.
"""
import argparse
import hashlib
import json
from pathlib import Path
import wave
import numpy as np

SAMPLE_RATE = 48000

SFX_CATALOG = {
    'pop': '圆润气泡跳字音（pop_text / 胶囊弹出，0.14s）',
    'ding': '清脆钟琴提示音（开场注意力锚点 / 数值亮起，0.46s）',
    'whoosh': '柔和空气转场掠过音（镜头切换 / 快速滑行，0.38s）',
    'stop': '干脆低频急刹顿音（“先打住”转折急停锚点，0.18s）',
    'bounce': 'Q弹黏土起跳落地音（角色跳跃 / 弹性碰撞，0.26s）',
    'water': '清澈水波微泡涟漪音（水缸旋转 / 液体类比，0.65s）',
    'wind': '高空柔和急流风声（万米急流 / 逆风阻力，1.10s）',
    'tick': '木质清脆倒计时敲击音（悬念计时 / 节拍点，0.08s）',
    'reveal': '明亮马林巴纯五度揭晓音（核心真相揭晓，0.56s）',
    'click': '轻巧界面点按音（手机屏幕点击 / 开关，0.06s）',
}
SFX_PRESETS = frozenset(SFX_CATALOG)


def _seeded_noise(seed, n):
    rng = np.random.default_rng(seed)
    return rng.standard_normal(n)


def _moving_avg(sig, win):
    if win <= 1:
        return sig
    kernel = np.ones(win, dtype=np.float64) / win
    return np.convolve(sig, kernel, mode='same')


def _stereo_pan(mono, pan=0.0, width_ms=0.35):
    # Subtle Haas stereo width + constant-power pan (-1..1)
    angle = (pan + 1.0) * (np.pi / 4.0)
    left = mono * np.cos(angle)
    right = mono * np.sin(angle)
    shift = max(1, round(SAMPLE_RATE * width_ms / 1000.0))
    if len(right) > shift * 2:
        right = np.concatenate([np.zeros(shift), right[:-shift]])
    return np.stack([left, right], axis=1)


def synthesize_pcm(preset):
    if preset not in SFX_PRESETS:
        raise ValueError(f'未知音效预设 {preset!r}，可选：{sorted(SFX_PRESETS)}')

    sr = SAMPLE_RATE
    if preset == 'pop':
        dur = 0.14
        t = np.linspace(0, dur, round(sr * dur), endpoint=False)
        f = 340.0 + 780.0 * np.power(t / dur, 0.72)
        phase = 2.0 * np.pi * np.cumsum(f) / sr
        env = np.sin(np.pi * np.minimum(1.0, t / 0.012)) ** 0.5 * np.exp(-t * 26.0)
        env = np.where(t < 0.012, (t / 0.012), 1.0) * np.exp(-t * 22.0)
        sig = (0.78 * np.sin(phase) + 0.22 * np.sin(2.0 * phase)) * env
        st = _stereo_pan(sig, pan=0.0)

    elif preset == 'ding':
        dur = 0.46
        t = np.linspace(0, dur, round(sr * dur), endpoint=False)
        attack = np.minimum(1.0, t / 0.004)
        sig = attack * (
            0.58 * np.sin(2 * np.pi * 1174.66 * t) * np.exp(-t * 8.5)
            + 0.28 * np.sin(2 * np.pi * 2349.32 * t) * np.exp(-t * 14.0)
            + 0.14 * np.sin(2 * np.pi * 3523.98 * t) * np.exp(-t * 22.0)
        )
        st = _stereo_pan(sig, pan=0.08)

    elif preset == 'whoosh':
        dur = 0.38
        n = round(sr * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        raw = _seeded_noise(103, n)
        low = _moving_avg(raw, 42)
        band = _moving_avg(raw - low, 8)
        env = np.sin(np.pi * (t / dur)) ** 1.6
        sweep = np.sin(2 * np.pi * (160 + 260 * np.sin(np.pi * t / dur)) * t)
        sig = (band * 2.4 + 0.18 * sweep) * env
        # Gentle left-to-right stereo sweep
        pan_curve = np.linspace(-0.35, 0.35, n)
        ang = (pan_curve + 1.0) * (np.pi / 4.0)
        st = np.stack([sig * np.cos(ang), sig * np.sin(ang)], axis=1)

    elif preset == 'stop':
        dur = 0.18
        n = round(sr * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        f = 240.0 * np.exp(-t * 16.0) + 52.0
        phase = 2.0 * np.pi * np.cumsum(f) / sr
        click = _moving_avg(_seeded_noise(204, n), 5) * np.exp(-t * 95.0)
        env = np.minimum(1.0, t / 0.003) * np.exp(-t * 24.0)
        sig = 0.82 * np.sin(phase) * env + 0.35 * click
        st = _stereo_pan(sig, pan=0.0, width_ms=0.15)

    elif preset == 'bounce':
        dur = 0.26
        t = np.linspace(0, dur, round(sr * dur), endpoint=False)
        f = 190.0 + 360.0 * np.sin(np.pi * np.minimum(1.0, t / 0.16)) ** 1.2
        phase = 2.0 * np.pi * np.cumsum(f) / sr
        env = np.minimum(1.0, t / 0.006) * np.exp(-t * 13.0)
        sig = (0.75 * np.sin(phase) + 0.25 * np.sin(1.5 * phase)) * env
        st = _stereo_pan(sig, pan=-0.06)

    elif preset == 'water':
        dur = 0.65
        n = round(sr * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        sig = np.zeros(n, dtype=np.float64)
        drops = [(0.02, 520, 920, 0.55), (0.17, 440, 780, 0.48), (0.34, 610, 1080, 0.42), (0.48, 490, 830, 0.32)]
        for t0, f0, f1, amp in drops:
            mask = t >= t0
            dt = np.maximum(0.0, t - t0)
            f = f0 + (f1 - f0) * np.minimum(1.0, dt / 0.09)
            ph = 2.0 * np.pi * np.cumsum(f * mask) / sr
            e = mask * np.minimum(1.0, dt / 0.006) * np.exp(-dt * 22.0)
            sig += amp * np.sin(ph) * e
        swirl = _moving_avg(_seeded_noise(309, n), 60) * np.sin(np.pi * t / dur) * 0.35
        st = _stereo_pan(sig + swirl, pan=0.05)

    elif preset == 'wind':
        dur = 1.10
        n = round(sr * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        raw = _seeded_noise(411, n)
        smooth = _moving_avg(raw, 55) - _moving_avg(raw, 220)
        mod = 0.72 + 0.28 * np.sin(2 * np.pi * 2.2 * t)
        env = np.sin(np.pi * (t / dur)) ** 1.15
        sig = smooth * 3.2 * mod * env
        st = _stereo_pan(sig, pan=0.0, width_ms=0.6)

    elif preset == 'tick':
        dur = 0.08
        n = round(sr * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        env = np.minimum(1.0, t / 0.0015) * np.exp(-t * 75.0)
        wood = (0.68 * np.sin(2 * np.pi * 920 * t) + 0.32 * np.sin(2 * np.pi * 1480 * t)) * env
        st = _stereo_pan(wood, pan=0.0, width_ms=0.12)

    elif preset == 'reveal':
        dur = 0.56
        t = np.linspace(0, dur, round(sr * dur), endpoint=False)
        # Two crisp marimba-like fifths: C6 (1046.5 Hz) -> G6 (1567.98 Hz) at 0.09s
        n1 = np.minimum(1.0, t / 0.004) * np.exp(-t * 10.5) * (
            0.72 * np.sin(2 * np.pi * 1046.50 * t) + 0.28 * np.sin(2 * np.pi * 2093.00 * t)
        )
        dt = np.maximum(0.0, t - 0.09)
        m2 = (t >= 0.09).astype(np.float64)
        n2 = m2 * np.minimum(1.0, dt / 0.004) * np.exp(-dt * 9.0) * (
            0.74 * np.sin(2 * np.pi * 1567.98 * dt) + 0.26 * np.sin(2 * np.pi * 3135.96 * dt)
        )
        st = _stereo_pan(0.55 * n1 + 0.65 * n2, pan=0.06)

    else:  # click
        dur = 0.06
        n = round(sr * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        env = np.minimum(1.0, t / 0.001) * np.exp(-t * 110.0)
        sig = (0.65 * np.sin(2 * np.pi * 1650 * t) + 0.35 * np.sin(2 * np.pi * 2900 * t)) * env
        st = _stereo_pan(sig, pan=-0.04, width_ms=0.1)

    peak = float(np.max(np.abs(st))) or 1.0
    normed = np.clip(st / peak * 0.85, -0.98, 0.98)
    return (normed * 32767.0).round().astype('<i2')


def write_sfx_wav(preset, path):
    path = Path(path)
    pcm = synthesize_pcm(preset)
    raw = pcm.tobytes()
    with wave.open(str(path), 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(raw)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return dict(preset=preset, path=str(path), duration=round(len(pcm) / SAMPLE_RATE, 4), sha256=digest)


def export_library(out_dir):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    items = []
    for name in sorted(SFX_PRESETS):
        wav_path = out_dir / f'{name}.wav'
        meta = write_sfx_wav(name, wav_path)
        items.append(dict(
            preset=name,
            file=f'{name}.wav',
            duration=meta['duration'],
            sha256=meta['sha256'],
            description=SFX_CATALOG[name],
        ))
    manifest = dict(sample_rate=SAMPLE_RATE, channels=2, presets=items)
    (out_dir / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    lines = [
        '# 常驻拟音库（确定性合成预设）',
        '',
        '本目录音频由 `python3 -B packages/workbench/tools/sfx_synth.py export projects/音效库` 确定性生成（48kHz 16-bit 双声道 WAV）。',
        '在 `制作/project.json` 中可直接通过 `sfx: [{"at": 0.4, "preset": "pop", "gain_db": -12}]` 声明调用，无需手工拷贝音频文件；也可将自定义音效放入 `制作/assets/` 并用 `source` 引用。',
        '',
        '| 预设名 (`preset`) | 时长 (s) | SHA-256 前 12 位 | 适用场景 |',
        '| --- | ---: | :---: | --- |',
    ]
    for it in items:
        lines.append(f"| `{it['preset']}` | `{it['duration']:.2f}` | `{it['sha256'][:12]}` | {it['description']} |")
    (out_dir / 'README.md').write_text('\n'.join(lines) + '\n', encoding='utf8')
    return manifest


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest='command', required=True)
    exp = sub.add_parser('export')
    exp.add_argument('output', type=Path)
    args = cli.parse_args()
    manifest = export_library(args.output)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
