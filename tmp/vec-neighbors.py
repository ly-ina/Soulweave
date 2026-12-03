import sqlite3, numpy as np, json
db = sqlite3.connect(r"C:\Users\Lenovo\.dsh\soulweave\soul-memory.db")
rows = db.execute("select summary_id, vec from summary_vec").fetchall()
ids = [r[0] for r in rows]
V = np.frombuffer(b"".join(r[1] for r in rows), dtype=np.float32).reshape(len(rows), 512).copy()
V /= np.linalg.norm(V, axis=1, keepdims=True) + 1e-9
print("shape", V.shape)
S = V @ V.T
np.fill_diagonal(S, -1)
# top-5 per row
k = 5
idx = np.argpartition(-S, k, axis=1)[:, :k]
vals = np.take_along_axis(S, idx, axis=1)
print("cos percentiles (top1):", np.percentile(vals[:,0], [10,25,50,75,90,95,99]).round(3))
for th in [0.95,0.9,0.85,0.8,0.75,0.7]:
    print(f"pairs top1 cosine >= {th}:", int((vals[:,0] >= th).sum()))
# unique undirected pairs above thresholds
out = {}
for th in [0.9, 0.85, 0.8]:
    pairs = set()
    for i in range(len(ids)):
        for jj in range(k):
            j = int(idx[i, jj]); v = float(vals[i, jj])
            if v >= th:
                a, b = (i, j) if i < j else (j, i)
                pairs.add((a, b, round(v,4)))
    out[str(th)] = len(pairs)
    print(f"unique pairs >= {th}:", len(pairs))
np.save("tmp/vec_ids.npy", np.array(ids, dtype=object), allow_pickle=True)
np.save("tmp/vec_top_idx.npy", idx)
np.save("tmp/vec_top_val.npy", vals)
print("saved")
