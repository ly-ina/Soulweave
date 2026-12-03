#!/usr/bin/env python3
# Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
"""
scripts/build-distill.py —— 从 bge 教师向量蒸馏一个可离线查询的小模型。

做什么：
  1. 读 summary 文本，切 char-bigram（CJK 连续段切 2 字，拉丁/数字/路径整体保留）；
  2. 构建 TF-IDF 稀疏矩阵（min_df=2）；
  3. 读 summary_vec 里 bge-small-zh-v1.5 的 512 维教师向量；
  4. PCA 到 --dim，Ridge(alpha) 学 TF-IDF -> 教师空间；
  5. 落盘成 Node 可直接读的二进制包（vocab / idf / W / doc-vecs / doc-ids / meta）。

产物只用于 benchmark / 可选轻量包，不接默认召回。
依赖：numpy, scipy, scikit-learn。
"""
import argparse
import json
import math
import os
import re
import sqlite3
import time

import numpy as np
from scipy.sparse import coo_matrix
from sklearn.decomposition import PCA
from sklearn.linear_model import Ridge

TEACHER_MODEL = 'Xenova/bge-small-zh-v1.5'
TOKEN_RE = re.compile(r'[\u4e00-\u9fff]+|[a-z0-9_./:-]+')
CJK_RE = re.compile(r'[\u4e00-\u9fff]')


def grams(text: str):
    s = re.sub(r'\s+', '', (text or '').lower())
    out = []
    for run in TOKEN_RE.findall(s):
        if CJK_RE.match(run):
            out.extend(run[i:i + 2] for i in range(len(run) - 1))
        else:
            out.append(run)
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--db', default='C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
    p.add_argument('--out', default='E:/dsh_work/models/soulweave-distill-256')
    p.add_argument('--dim', type=int, default=256)
    p.add_argument('--alpha', type=float, default=0.5)
    p.add_argument('--min-df', type=int, default=2)
    p.add_argument('--max-df-ratio', type=float, default=0.5)
    a = p.parse_args()
    t0 = time.time()

    db = sqlite3.connect(a.db)
    db.row_factory = sqlite3.Row
    rows = db.execute(
        "SELECT id,text FROM summary WHERE layer='search' AND text<>'' ORDER BY id"
    ).fetchall()
    ids = [r['id'] for r in rows]
    docs = [grams(r['text']) for r in rows]
    n = len(ids)

    dfcnt = {}
    for gs in docs:
        for g in set(gs):
            dfcnt[g] = dfcnt.get(g, 0) + 1
    max_df = max(1, int(n * a.max_df_ratio))
    vocab = sorted(g for g, d in dfcnt.items() if a.min_df <= d <= max_df)
    col = {g: j for j, g in enumerate(vocab)}
    if not vocab:
        raise SystemExit('empty vocab: check --min-df / --max-df-ratio')

    rr, cc, vv = [], [], []
    for i, gs in enumerate(docs):
        tf = {}
        for g in gs:
            if g in col:
                tf[g] = tf.get(g, 0) + 1
        for g, f in tf.items():
            idf = math.log((1 + n) / (1 + dfcnt[g])) + 1
            rr.append(i)
            cc.append(col[g])
            vv.append((1 + math.log(f)) * idf)
    A = coo_matrix((vv, (rr, cc)), shape=(n, len(vocab))).tocsr()
    norms = np.sqrt(A.multiply(A).sum(axis=1)).A1
    norms[norms == 0] = 1
    An = A.multiply(1 / norms[:, None]).tocsr()

    vec = {}
    for r in db.execute(
        "SELECT summary_id,vec FROM summary_vec WHERE model=?", (TEACHER_MODEL,)
    ):
        v = np.frombuffer(r['vec'], dtype=np.float32)
        if v.size == 512:
            vec[r['summary_id']] = v.astype(np.float64)
    keep = [i for i, sid in enumerate(ids) if sid in vec]
    if len(keep) < 100:
        raise SystemExit(f'too few teacher vectors: {len(keep)}')
    Ak = An[keep]
    tids = [ids[i] for i in keep]
    E = np.vstack([vec[ids[i]] for i in keep])
    E /= np.maximum(np.linalg.norm(E, axis=1)[:, None], 1e-9)
    print(f'docs={n} vocab={len(vocab)} teacher={len(keep)} ({time.time() - t0:.1f}s)', flush=True)

    pca = PCA(n_components=a.dim, random_state=0).fit(E) if a.dim < E.shape[1] else None
    T = pca.transform(E) if pca else E
    T /= np.maximum(np.linalg.norm(T, axis=1)[:, None], 1e-9)
    model = Ridge(alpha=a.alpha, fit_intercept=False, solver='lsqr', max_iter=300, tol=1e-4)
    model.fit(Ak, T)
    W = model.coef_.T.astype(np.float32)
    D = Ak @ W
    D /= np.maximum(np.linalg.norm(D, axis=1)[:, None], 1e-9)
    print(f'fit done ({time.time() - t0:.1f}s) W={W.shape}', flush=True)

    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, 'vocab.json'), 'w', encoding='utf-8') as f:
        json.dump(vocab, f, ensure_ascii=False)
    with open(os.path.join(a.out, 'doc-ids.json'), 'w', encoding='utf-8') as f:
        json.dump(tids, f, ensure_ascii=False)
    np.asarray([math.log((1 + n) / (1 + dfcnt[g])) + 1 for g in vocab], dtype=np.float32).tofile(
        os.path.join(a.out, 'idf.bin'))
    W.tofile(os.path.join(a.out, 'W.bin'))
    D.astype(np.float32).tofile(os.path.join(a.out, 'doc-vecs.bin'))
    meta = {
        'format': 'soulweave-distill-v1',
        'createdAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'teacher': TEACHER_MODEL,
        'dim': int(a.dim),
        'alpha': a.alpha,
        'minDf': a.min_df,
        'maxDfRatio': a.max_df_ratio,
        'docs': n,
        'vocab': len(vocab),
        'teacherDocs': len(keep),
        'tokenizer': 'char-bigram-cjk/v1',
        'score': 'tfidf->W, cosine',
        'W_shape': list(W.shape),
        'doc_vecs_shape': list(D.shape),
    }
    with open(os.path.join(a.out, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    total = sum(os.path.getsize(os.path.join(a.out, x)) for x in os.listdir(a.out))
    print(f'-> {a.out} ({total / 1024 / 1024:.1f} MiB, {time.time() - t0:.1f}s)')


if __name__ == '__main__':
    main()
