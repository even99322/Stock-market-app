# npz → 二進位檔，供 TypeScript 引擎讀取
import numpy as np, json, gzip, sys
src, out, mk = sys.argv[1], sys.argv[2], sys.argv[3]
z = np.load(f"{src}/{mk}_px.npz")
meta = json.load(gzip.open(f"{src}/{mk}_meta.json.gz", "rt", encoding="utf8"))
syms = [str(x) for x in z["syms"]]; dates = [str(x) for x in z["dates"]]
days = np.array([np.datetime64(d).astype("datetime64[D]").astype(int) for d in dates], np.int32)
with open(f"{out}/{mk}.bin", "wb") as f:
    f.write(days.tobytes())
    for k in "ocav": f.write(z[k].astype(np.float32).tobytes())
names = meta.get("names", {})
json.dump({"syms": syms, "n": len(dates), "names": [names.get(s[:4], meta["yn"].get(s) or s) for s in syms], "uni": meta["uni"]}, open(f"{out}/{mk}.json", "w"), ensure_ascii=False)
print(mk, len(syms), len(dates), dates[0], dates[-1])
