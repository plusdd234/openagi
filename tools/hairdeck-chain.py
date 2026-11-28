"""HairDeck 链扩散推理：卡片（控制点 + 宽厚 + 根宽方向） -> 发束链。

输入 JSON：
  {"cards": [{"seq": [[x,y,z,w,t], ...], "nrm": [x,y,z], "shape": 0|1}, ...],
   "options": {"steps": 50, "cfg": 2.0, "seed": 0}}
输出 JSON：
  {"chains": [{"joints": [[x,y,z], ...], "n_joints": n, "stiffness": s, "path": [...]}, ...],
   "timing": {...}, "engine": {"name": "hairdeck-chain", ...}}

运行环境由 vendor/hairdeck-venv 提供（torch CPU 即可），权重与统计文件在
vendor/hairdeck-root；引擎源码在 vendor/hairdeck-src。全部是本地推理，无网络。
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SRC = os.path.join(REPO, 'vendor', 'hairdeck-src')
ROOT = os.environ.get('HAIRDECK_ROOT') or os.path.join(REPO, 'vendor', 'hairdeck-root')
sys.path.insert(0, SRC)
os.environ.setdefault('HAIRDECK_ROOT', ROOT)

import numpy as np  # noqa: E402
import torch  # noqa: E402

from hairdeck import paths  # noqa: E402
from hairdeck.cards.codec import sign_root_normals  # noqa: E402
from hairdeck.cards.vae import load_vae, pad_seqs  # noqa: E402
from hairdeck.sampling.flow import fm_sample  # noqa: E402
from hairdeck.spring.chaindit import NCARD, chain_stats, decode, load_chain_dit, make_tok  # noqa: E402

NMAX = 48  # 链 token 槽位，与训练时的 chains_*_head.npz 一致


def head_frame(face_width):
    """HairDeck 头坐标系：p_head = k * p + b，k = W / 脸宽，b = root_mu - k * 本发型根均值。

    训练数据里的链与卡片都在头坐标系（单位 = 规范脸宽 W ≈ 0.128 m，锚点 O 在头顶）。
    本地只有头发网格，没有脸，所以用 App 的「脸宽」参数估 k，再把自己的根均值对齐到
    训练集的根均值（data/token_stats_head.json），避免整份发型被推到分布外。
    """
    hz = np.load(paths.data('head_frame_train.npz'))
    W = float(hz['W'])
    st = json.load(open(paths.data('token_stats_head.json')))
    return W / max(float(face_width), 1e-6), np.asarray(st['root_mu'], np.float64)


def to_head(seqs, k, b):
    """卡片放到头坐标系：xyz 和宽厚都乘 k，再平移 b（VAE 只吃 root-relative，平移对 latent 无影响）。"""
    out = []
    for s in seqs:
        v = s[:, :5].astype(np.float64).copy()
        v[:, :3] = v[:, :3] * k + b
        v[:, 3:5] *= k
        out.append(v)
    return out


def from_head(chains, k, b):
    """头坐标系的链换回原网格坐标。"""
    for c in chains:
        for key in ('path', 'joints'):
            p = np.asarray(c[key], np.float64)
            c[key] = ((p - b) / k).tolist()
    return chains


def load_cards(data):
    """输入卡片 -> (seqs, nrm, shape)，并按训练规则给根宽方向定符号。"""
    seqs, nrm, shape = [], [], []
    for c in data.get('cards') or []:
        s = np.asarray(c.get('seq'), np.float64)
        if s.ndim != 2 or s.shape[0] < 3 or s.shape[1] < 5:
            continue
        v = np.asarray(c.get('nrm') or [1, 0, 0], np.float64)
        n = float(np.linalg.norm(v))
        seqs.append(s)
        nrm.append(v / n if n > 1e-9 else np.array([1.0, 0.0, 0.0]))
        shape.append(1 if int(c.get('shape') or 0) == 1 else 0)
    if not seqs:
        raise ValueError('没有有效卡片（每张至少 3 个控制点、5 列）')
    roots = np.stack([s[0, :3] for s in seqs])
    nrm, _ = sign_root_normals(np.stack(nrm), roots)
    return seqs, nrm, np.asarray(shape, np.int64)


def pick_cards(seqs, nrm, shape, limit=NCARD):
    """超过 192 张时等距抽样，保持发型整体分布。"""
    n = len(seqs)
    if n <= limit:
        return seqs, nrm, shape
    idx = np.linspace(0, n - 1, limit).round().astype(int)
    idx = np.unique(idx)
    return [seqs[i] for i in idx], nrm[idx], shape[idx]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--in', dest='inp', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--steps', type=int, default=50)
    ap.add_argument('--cfg', type=float, default=2.0)
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--face-width', type=float, default=0.14)
    ap.add_argument('--device', default='cpu')
    a = ap.parse_args()

    t0 = time.time()
    with open(a.inp, 'r', encoding='utf-8') as f:
        payload = json.load(f)
    opt = payload.get('options') or {}
    steps = int(opt.get('steps') or a.steps)
    cfg = float(opt.get('cfg') or a.cfg)
    seed = int(opt.get('seed') or a.seed)

    device = torch.device(a.device)
    model, ra, token_dim = load_chain_dit(paths.ckpt('chain_model', 'model.safetensors'), device)
    stats = chain_stats()
    vae = load_vae(paths.ckpt(ra['vae']), device)
    tok = make_tok(ra['vae'], device)

    seqs, nrm, shape = load_cards(payload)
    seqs, nrm, shape = pick_cards(seqs, nrm, shape)
    k, root_mu = head_frame(payload.get('faceWidth') or a.face_width)
    b = root_mu - k * np.stack([s[0, :3] for s in seqs]).mean(0)
    t1 = time.time()

    X, lens = pad_seqs(to_head(seqs, k, b), vae.L)
    lat = vae.encode_padded(X, lens)
    t2 = time.time()

    B, N = 1, NCARD
    root = np.zeros((B, N, 1, 3), np.float32)
    nrm_pad = np.zeros((B, N, 3), np.float32)
    shape_pad = np.zeros((B, N), np.int64)
    lat_pad = np.zeros((B, N, vae.zdim), np.float32)
    mask = np.zeros((B, N), bool)
    for i in range(len(seqs)):
        root[0, i, 0] = seqs[i][0, :3] * k + b
        nrm_pad[0, i] = nrm[i]
        shape_pad[0, i] = shape[i]
        lat_pad[0, i] = lat[i]
        mask[0, i] = True
    to = lambda x: torch.from_numpy(x).to(device)  # noqa: E731
    ctok = tok.encode(to(root), to(nrm_pad), None, to(shape_pad), to(mask), to(lat_pad))

    g = torch.Generator(device='cpu' if device.type == 'cpu' else device.type).manual_seed(seed)
    with torch.no_grad():
        x = fm_sample(model, model.encode_cond(ctok), NMAX, token_dim, steps, cfg, 1.0, g, 'euler')
    t3 = time.time()

    chains = from_head(decode(x[0].float().cpu().numpy(), stats), k, b)
    out = {
        'chains': chains,
        'engine': {
            'name': 'hairdeck-chain', 'device': str(device), 'steps': steps,
            'cfg': cfg, 'seed': seed, 'cards': len(seqs),
            'headFrame': {'k': round(float(k), 4), 'b': [round(float(v), 4) for v in b]}
        },
        'timing': {
            'load': round(t1 - t0, 3), 'latents': round(t2 - t1, 3),
            'sample': round(t3 - t2, 3), 'total': round(t3 - t0, 3)
        }
    }
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(out, f)
    print(json.dumps({'chains': len(chains), 'timing': out['timing']}, ensure_ascii=False))


if __name__ == '__main__':
    main()
