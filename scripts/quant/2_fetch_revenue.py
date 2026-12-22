# 台股月營收：公開資訊觀測站每月彙總表，抓不到時改用 FinMind 逐檔下載
import subprocess, sys, site, importlib
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "numpy", "--break-system-packages"], check=False)
sys.path.append(site.getusersitepackages()); importlib.invalidate_caches()
import urllib.request, urllib.parse, urllib.error, os, gzip, time, json, re, datetime as dt
import numpy as np
os.makedirs("samples", exist_ok=True)
T0 = time.time()
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"
def log(*a): print("[%5.0fs]" % (time.time() - T0), *a, flush=True)
def get(url, tries=3, wait=5, timeout=90):
    err = ""
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"}), timeout=timeout) as r:
                b = r.read()
                if r.headers.get("Content-Encoding") == "gzip": b = gzip.decompress(b)
                return b
        except urllib.error.HTTPError as e:
            err = "HTTP %d" % e.code
            if e.code == 402: return b"LIMIT"
            if e.code == 404: break
        except Exception as e: err = str(e)
        time.sleep(wait * (k + 1))
    return ("ERR " + err).encode()
# 先跑完 1_fetch_prices.py：取「曾進入當月成交值前 100 名」的所有代號
_m = json.load(gzip.open("samples/tw_meta.json.gz", "rt", encoding="utf8"))
CODES = sorted({c for v in _m["uni"].values() for c in v[:100]})
S = set(CODES)
# ---- 月營收 ----
rev = {}
def parse(html):
    n = 0
    for m in re.finditer(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
        td = [re.sub(r"<[^>]+>|&nbsp;|\s", "", x) for x in re.findall(r"<td[^>]*>(.*?)</td>", m.group(1), re.S | re.I)]
        if len(td) >= 7 and re.fullmatch(r"\d{4}", td[0]):
            try: v = int(td[2].replace(",", ""))
            except ValueError: continue
            if td[0] in S: rev.setdefault(td[0], {})[ym] = v
            n += 1
    return n
fail = 0
y0, y1 = 2008, 2026
for y in range(y0, y1 + 1):
    for mth in range(1, 13):
        ym = "%d-%02d" % (y, mth)
        if ym > "2026-11": break
        roc = y - 1911
        urls = ["t21sc03_%d_%d_0.html" % (roc, mth), "t21sc03_%d_%d_1.html" % (roc, mth)] if roc >= 102 else ["t21sc03_%d_%d.html" % (roc, mth)]
        tot = 0
        for k, u in enumerate(urls):
            b = b"ERR"
            for host in ("https://mopsov.twse.com.tw", "https://mops.twse.com.tw"):
                b = get("%s/nas/t21/sii/%s" % (host, u), tries=2)
                if not b.startswith(b"ERR"): break
            if b.startswith(b"ERR"): log("rev fail", ym, u, b[:60]); fail += 1; continue
            tot += parse(b.decode("big5hkscs", "replace"))
            time.sleep(1.2)
        if mth == 1 or tot < 300: log("rev", ym, tot)
        if fail > 12 and not rev: break
    if fail > 12 and not rev: break
log("mops rev codes", len(rev))
FM = "https://api.finmindtrade.com/api/v4/data?dataset=%s&data_id=%s&start_date=%s"
last = [0.0]
def fm(ds, code, start):
    while True:
        w = 12.3 - (time.time() - last[0])
        if w > 0: time.sleep(w)
        last[0] = time.time()
        b = get(FM % (ds, code, start), tries=3, wait=10)
        if b == b"LIMIT": log("limit, sleep"); time.sleep(600); continue
        try: return json.loads(b).get("data") or []
        except Exception: log("fm bad", ds, code, b[:80]); return []
src = "mops"
if len(rev) < len(CODES) * 0.5:
    src = "finmind"
    for c in CODES:
        for r in fm("TaiwanStockMonthRevenue", c, "2008-01-01"):
            rev.setdefault(c, {})["%d-%02d" % (r["revenue_year"], r["revenue_month"])] = int(r["revenue"] / 1000)
    log("finmind rev", len(rev))
json.dump({"src": src, "rev": rev}, gzip.open("samples/tw_rev.json.gz", "wt"), separators=(",", ":"))
# 對照用：FinMind 的月營收三檔
chk = {c: fm("TaiwanStockMonthRevenue", c, "2024-01-01") for c in ("2330", "2603", "3661")}
json.dump(chk, open("samples/rev_check.json", "w"))
log("done")
