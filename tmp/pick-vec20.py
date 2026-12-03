import sqlite3, numpy as np, json
db = sqlite3.connect(r"C:\Users\Lenovo\.dsh\soulweave\soul-memory.db")
ids = np.load("tmp/vec_ids.npy", allow_pickle=True).tolist()
idx = np.load("tmp/vec_top_idx.npy"); vals = np.load("tmp/vec_top_val.npy")
text = dict(db.execute("select id, text from summary").fetchall())
# build unique pairs in [0.85, 0.98], exclude identical text
pairs = {}
for i in range(len(ids)):
    for jj in range(idx.shape[1]):
        j = int(idx[i, jj]); v = float(vals[i, jj])
        if not (0.85 <= v <= 0.98): continue
        a, b = (i, j) if i < j else (j, i)
        pairs[(a,b)] = max(pairs.get((a,b), 0), v)
cand = [(a,b,v) for (a,b),v in pairs.items() if text[ids[a]] != text[ids[b]]]
print("candidate pairs (unique, non-identical, cos .85-.98):", len(cand))
rng = np.random.default_rng(20261130)
sel = rng.choice(len(cand), size=20, replace=False)
out = [{"cos": round(cand[int(i)][2],4), "a": text[ids[cand[int(i)][0]]], "b": text[ids[cand[int(i)][1]]]} for i in sel]
json.dump(out, open("tmp/fact-cand-vec20.json","w",encoding="utf-8"), ensure_ascii=False, indent=2)
print("saved tmp/fact-cand-vec20.json")
