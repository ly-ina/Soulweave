import sqlite3, numpy as np, json
db = sqlite3.connect(r"C:\Users\Lenovo\.dsh\soulweave\soul-memory.db")
ids = np.load("tmp/vec_ids.npy", allow_pickle=True).tolist()
idx = np.load("tmp/vec_top_idx.npy"); vals = np.load("tmp/vec_top_val.npy")
text = dict(db.execute("select id, text from summary").fetchall())
pairs = {}
for i in range(len(ids)):
    for jj in range(idx.shape[1]):
        j = int(idx[i, jj]); v = float(vals[i, jj])
        if not (0.82 <= v <= 0.985): continue
        a, b = (i, j) if i < j else (j, i)
        if text[ids[a]] == text[ids[b]]: continue
        pairs[(a,b)] = max(pairs.get((a,b), 0), v)
out = [{"a": ids[a], "b": ids[b], "cos": round(v,4), "ta": text[ids[a]], "tb": text[ids[b]]}
       for (a,b),v in sorted(pairs.items(), key=lambda x:-x[1])]
json.dump(out, open("tmp/fact-candidates.json","w",encoding="utf-8"), ensure_ascii=False)
print("candidates", len(out))
