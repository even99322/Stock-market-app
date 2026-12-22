# 研究用歷史資料：TW 當時成交值前段班（證交所逐日全市場行情）、US 當時 S&P 500 成分股；Yahoo 還原日線
import subprocess, sys
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "numpy", "--break-system-packages"], check=False)
import site, importlib; sys.path.append(site.getusersitepackages()); importlib.invalidate_caches()
import urllib.request, urllib.parse, urllib.error, os, gzip, time, json, io, re, csv, datetime as dt, threading, queue
import numpy as np
os.makedirs("samples", exist_ok=True)
T0 = time.time()
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"
def log(*a): print("[%5.0fs]" % (time.time() - T0), *a, flush=True)
def get(url, hdr=None, tries=3, wait=4, timeout=60):
    err = ""
    for k in range(tries):
        try:
            h = {"User-Agent": UA, "Accept": "*/*"}; h.update(hdr or {})
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=timeout) as r:
                b = r.read()
                if r.headers.get("Content-Encoding") == "gzip": b = gzip.decompress(b)
                return b
        except urllib.error.HTTPError as e:
            err = "HTTP %d" % e.code
            if e.code in (404, 400): break
        except Exception as e:
            err = str(e)
        time.sleep(wait * (k + 1))
    return None if not err else ("ERR " + err).encode()
bad = lambda b: b is None or b[:4] == b"ERR "
P1 = 1230768000  # 2009-01-01
P2 = int(time.time())
def yahoo(sym):
    u = "https://query1.finance.yahoo.com/v8/finance/chart/%s?period1=%d&period2=%d&interval=1d&events=div%%2Csplits&includePrePost=false" % (urllib.parse.quote(sym), P1, P2)
    b = get(u)
    if bad(b): return None, (b or b"").decode()[:60]
    try:
        r = json.loads(b)["chart"]["result"][0]
        ts = r.get("timestamp") or []
        if not ts: return None, "no ts"
        q = r["indicators"]["quote"][0]; adj = (r["indicators"].get("adjclose") or [{}])[0].get("adjclose") or q["close"]
        off = r["meta"].get("gmtoffset", 0)
        d = [dt.datetime.fromtimestamp(t + off, dt.timezone.utc).strftime("%Y-%m-%d") for t in ts]
        return dict(d=d, o=q["open"], h=q["high"], l=q["low"], c=q["close"], a=adj, v=q["volume"], name=r["meta"].get("longName") or r["meta"].get("shortName"),
                    ev=r.get("events") or {}, cur=r["meta"].get("currency"), first=r["meta"].get("firstTradeDate")), ""
    except Exception as e:
        return None, str(e)[:80]
def fetch_many(syms, nthread=6):
    out, errs, q = {}, {}, queue.Queue()
    for s in syms: q.put(s)
    def w():
        while True:
            try: s = q.get_nowait()
            except queue.Empty: return
            r, e = yahoo(s)
            if r: out[s] = r
            else: errs[s] = e
            time.sleep(0.15)
    th = [threading.Thread(target=w) for _ in range(nthread)]
    [t.start() for t in th]; [t.join() for t in th]
    return out, errs
def pack(data, cal, path, extra):
    idx = {d: i for i, d in enumerate(cal)}
    syms = sorted(data)
    A = {k: np.full((len(syms), len(cal)), np.nan, np.float32) for k in "ohlcav"}
    for si, s in enumerate(syms):
        r = data[s]
        for j, d in enumerate(r["d"]):
            i = idx.get(d)
            if i is None: continue
            for k in "ohlcav":
                x = r[k][j]
                if x is not None: A[k][si, i] = x
    np.savez_compressed(path, syms=np.array(syms), dates=np.array(cal), **A, **extra)
    log("wrote", path, len(syms), len(cal), os.path.getsize(path) // 1024, "KB")

# ---------- 台股 ----------
tw, _ = yahoo("^TWII")
cal = tw["d"]
log("TWII", len(cal), cal[0], cal[-1])
def twse_json(url):
    b = get(url, {"Referer": "https://www.twse.com.tw/"}, tries=3, wait=8)
    if bad(b): return None
    try: return json.loads(b)
    except Exception: return None
def num(x):
    try: return float(str(x).replace(",", ""))
    except Exception: return None
months = sorted(set(d[:7] for d in cal if d >= "2009-10"))
liq, names, val = {}, {}, {}
fails = 0
for mi, m in enumerate(months):
    md = [d for d in cal if d[:7] == m]
    picks = [md[len(md) // 4], md[(len(md) * 3) // 4]] if len(md) >= 8 else md[-1:]
    for d in picks:
        j = twse_json("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=%s&type=ALLBUT0999&response=json" % d.replace("-", ""))
        ok = False
        for t in (j or {}).get("tables", []) or []:
            f = t.get("fields") or []
            if "證券代號" in f and "成交金額" in f:
                a, b_, n_, c_ = f.index("證券代號"), f.index("成交金額"), f.index("證券名稱"), f.index("收盤價")
                for r in t["data"]:
                    code = r[a].strip()
                    if re.fullmatch(r"[1-9]\d{3}", code) and not code.startswith("91"):
                        liq.setdefault(d, {})[code] = (num(r[b_]) or 0, num(r[c_]))
                        names[code] = r[n_].strip()
                ok = True
        if not ok:
            fails += 1; log("twse fail", d, (j or {}).get("stat"))
            if fails > 25 and not liq: break
        time.sleep(3.3)
    # 月底本益比、殖利率、股價淨值比
    d = md[-1]
    j = twse_json("https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=%s&selectType=ALL&response=json" % d.replace("-", ""))
    if j and j.get("data"):
        f = j["fields"]
        ip = [i for i, x in enumerate(f) if "本益比" in x]; iy = [i for i, x in enumerate(f) if "殖利率" in x]; ib = [i for i, x in enumerate(f) if "淨值比" in x]
        val[d] = {r[0].strip(): (num(r[ip[0]]), num(r[iy[0]]), num(r[ib[0]])) for r in j["data"] if re.fullmatch(r"[1-9]\d{3}", r[0].strip())}
    time.sleep(3.3)
    if mi % 12 == 0: log("twse", m, len(liq), "days", len(val), "val", len(names), "names")
    if fails > 25 and not liq: break
json.dump({"liq": {d: {c: [round(v[0] / 1e6, 1), v[1]] for c, v in x.items() if v[0] > 0} for d, x in liq.items()}, "names": names, "val": val},
          gzip.open("samples/tw_pit.json.gz", "wt", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
log("tw_pit", os.path.getsize("samples/tw_pit.json.gz") // 1024, "KB")
# 每月底依過去 3 個月抽樣日的平均成交值排名，取前 100 名，聯集
days = sorted(liq); uni = {}
for m in months:
    ds = [d for d in days if d[:7] <= m][-6:]
    if not ds: continue
    s = {}
    for d in ds:
        for c, (v, _) in liq[d].items(): s[c] = s.get(c, 0) + v / len(ds)
    uni[m] = [c for c, _ in sorted(s.items(), key=lambda x: -x[1])[:100]]
union = sorted(set(c for u in uni.values() for c in u))
log("TW union top100", len(union))
data, errs = fetch_many([c + ".TW" for c in union] + ["0050.TW", "0056.TW", "^TWII"])
# 已轉上櫃或代號變更者再試 .TWO
retry = [s[:-3] + ".TWO" for s in errs if s.endswith(".TW")]
d2, e2 = fetch_many(retry)
data.update(d2)
log("TW ok", len(data), "err", {k: v for k, v in list(errs.items())[:80]}, "TWO ok", list(d2))
evs = {s: r["ev"] for s, r in data.items() if r["ev"]}
json.dump({"uni": uni, "errs": errs, "names": names, "ev": evs, "yn": {s: r["name"] for s, r in data.items()}}, gzip.open("samples/tw_meta.json.gz", "wt", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
pack(data, cal, "samples/tw_px.npz", {})

# ---------- 美股 ----------
try:
    lst = json.loads(get("https://api.github.com/repos/fja05680/sp500/contents/"))
    fn = [x for x in lst if x["name"].lower().endswith(".csv") and "historical components" in x["name"].lower()]
    log("sp500 files", [x["name"] for x in fn])
    raw = get(fn[-1]["download_url"]).decode("utf8")
    rows = list(csv.reader(io.StringIO(raw)))[1:]
    mem = sorted((r[0], r[1].split(",")) for r in rows if r and r[0] >= "2008")
    log("sp500 rows", len(mem), mem[0][0], mem[-1][0])
except Exception as e:
    mem = []; log("sp500 fail", e)
wiki = get("https://en.wikipedia.org/wiki/List_of_S%26P_500_companies")
cur = re.findall(r'<td><a[^>]*class="external text"[^>]*>([A-Z.]{1,6})</a>', (wiki or b"").decode("utf8", "replace"))
log("wiki current", len(cur))
REN = {"FB": "META", "BRK.B": "BRK-B", "BF.B": "BF-B", "ANTM": "ELV", "PCLN": "BKNG", "HCP": "DOC", "PEAK": "DOC", "WLTW": "WTW", "CTL": "LUMN", "SYMC": "GEN", "NLOK": "GEN", "VIAC": "PARA", "CBS": "PARA", "UTX": "RTX",
       "BBT": "TFC", "KORS": "CPRI", "COH": "TPR", "HRS": "LHX", "LLL": "LHX", "DWDP": "DD", "GPS": "GAP", "FLT": "CPAY", "RE": "EG", "PKI": "RVTY", "ABC": "COR", "DISCA": "WBD", "ADS": "BFH", "MYL": "VTRS", "WLP": "ELV",
       "JEC": "J", "HFC": "DINO", "TMK": "GL", "LUK": "JEF", "CERN": "ORCL_X", "FISV": "FI", "CDAY": "DAY", "SQ": "XYZ", "MMC": "MRSH"}
fix = lambda t: REN.get(t.strip(), t.strip().replace(".", "-"))
us_syms = sorted(set(fix(t) for _, ts in mem for t in ts) | set(fix(t) for t in cur))
spy, _ = yahoo("SPY"); calu = spy["d"]
log("US candidates", len(us_syms))
dus, eus = fetch_many(us_syms, 8)
log("US ok", len(dus), "err", len(eus), list(eus.items())[:60])
# 每月底：當時成分股中，過去 63 日平均成交額排名前 120
idx = {d: i for i, d in enumerate(calu)}
dv = {}
for s, r in dus.items():
    x = np.full(len(calu), np.nan)
    for d, c, v in zip(r["d"], r["c"], r["v"]):
        i = idx.get(d)
        if i is not None and c and v: x[i] = c * v
    dv[s] = x
def members(d):
    m = None
    for a, ts in mem:
        if a <= d: m = ts
        else: break
    return set(fix(t) for t in (m or cur))
uu, miss = {}, {}
me = [max(d for d in calu if d[:7] == m) for m in sorted(set(d[:7] for d in calu if d >= "2009-10"))]
for d in me:
    i = idx[d]; ms = members(d); s = {}
    for t in ms:
        if t in dv:
            w = dv[t][max(0, i - 62):i + 1]
            if np.isfinite(w).sum() >= 40: s[t] = float(np.nanmean(w))
    miss[d[:7]] = sorted(t for t in ms if t not in dv)
    uu[d[:7]] = [t for t, _ in sorted(s.items(), key=lambda x: -x[1])[:120]]
keep = set(t for u in uu.values() for t in u)
log("US union top120", len(keep), "missing last/first", len(miss[me[0][:7]]), len(miss[me[-1][:7]]))
more, _ = fetch_many(["SPY", "QQQ", "^GSPC", "RSP"])
sel = {s: dus[s] for s in keep}; sel.update(more)
json.dump({"uni": uu, "miss": miss, "errs": eus, "yn": {s: r["name"] for s, r in sel.items()}}, gzip.open("samples/us_meta.json.gz", "wt"), separators=(",", ":"))
pack(sel, calu, "samples/us_px.npz", {})
# 原始 JSON 樣本（介面測試用）
for s in ["2330.TW", "2603.TW", "NVDA"]:
    b = get("https://query1.finance.yahoo.com/v8/finance/chart/%s?range=10y&interval=1d&events=div%%2Csplits&includePrePost=false" % s)
    gzip.open("samples/raw_%s.json.gz" % s.replace(".", "_"), "wb").write(b or b"")
log("done")
