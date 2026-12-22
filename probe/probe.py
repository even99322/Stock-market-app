# 研究用：台股月營收（公開資訊觀測站彙總表，備援 FinMind）與三大法人每日買賣超（FinMind）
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
CODES = "1101 1102 1201 1216 1227 1301 1303 1304 1308 1309 1312 1314 1319 1325 1326 1337 1402 1409 1440 1464 1476 1477 1503 1504 1513 1514 1515 1519 1524 1536 1560 1590 1598 1605 1609 1707 1708 1710 1711 1717 1718 1722 1723 1727 1734 1736 1752 1760 1762 1789 1795 1802 1905 1909 2002 2006 2009 2014 2023 2027 2030 2031 2038 2049 2059 2101 2103 2105 2106 2107 2108 2201 2204 2206 2207 2228 2231 2301 2303 2308 2312 2313 2316 2317 2323 2324 2327 2328 2329 2330 2337 2338 2340 2344 2345 2347 2349 2351 2352 2353 2354 2356 2357 2359 2360 2363 2365 2367 2368 2371 2374 2375 2376 2377 2379 2382 2383 2385 2387 2388 2390 2392 2393 2395 2399 2401 2402 2404 2405 2406 2408 2409 2412 2417 2421 2426 2436 2439 2449 2450 2451 2454 2455 2457 2458 2464 2465 2468 2474 2476 2478 2481 2485 2486 2489 2492 2497 2498 2505 2520 2542 2547 2601 2603 2605 2606 2607 2609 2610 2612 2614 2615 2617 2618 2634 2636 2637 2642 2645 2727 2731 2748 2801 2834 2881 2882 2883 2884 2885 2886 2887 2890 2891 2892 2903 2912 2915 3005 3006 3008 3013 3014 3016 3017 3019 3022 3023 3025 3026 3029 3034 3035 3036 3037 3041 3042 3043 3044 3045 3046 3049 3057 3059 3060 3062 3090 3149 3167 3189 3231 3338 3376 3406 3413 3437 3443 3450 3481 3504 3515 3530 3532 3533 3545 3563 3576 3583 3592 3596 3622 3645 3653 3661 3665 3669 3673 3702 3704 3706 3708 3711 3714 3715 4119 4133 4137 4142 4164 4426 4576 4583 4739 4755 4763 4904 4915 4916 4919 4927 4934 4935 4938 4943 4958 4960 4961 4967 4968 4976 4977 5222 5243 5258 5269 5284 5285 5388 5469 5471 5608 5706 5871 5876 6116 6117 6120 6139 6153 6176 6191 6196 6197 6205 6206 6209 6213 6214 6215 6230 6235 6239 6257 6269 6271 6278 6282 6285 6409 6414 6415 6438 6442 6443 6446 6451 6456 6472 6477 6504 6505 6515 6526 6531 6533 6550 6552 6558 6592 6669 6672 6706 6719 6756 6757 6770 6781 6789 6805 6869 6919 6937 7765 7769 8016 8021 8028 8033 8039 8046 8104 8110 8112 8114 8150 8163 8210 8213 8215 8222 8261 8341 8374 8422 8429 8454 8464 8478 8996 9904 9907 9910 9914 9919 9938 9945 9958".split()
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
tr = fm("TaiwanStockTotalReturnIndex", "TAIEX", "2009-01-01")
json.dump([[r["date"], r["price"]] for r in tr], open("samples/twii_tr.json", "w"), separators=(",", ":"))
log("tr index", len(tr))
# ---- 三大法人 ----
flows = {}
for n, c in enumerate(CODES):
    d = {}
    for r in fm("TaiwanStockInstitutionalInvestorsBuySell", c, "2012-05-01"):
        x = d.setdefault(r["date"], [0, 0, 0]); net = r["buy"] - r["sell"]
        k = 0 if r["name"].startswith("Foreign") else 1 if r["name"] == "Investment_Trust" else 2
        x[k] += net
    flows[c] = d
    if n % 20 == 0: log("flows", n, c, len(d))
days = sorted(set(k for d in flows.values() for k in d))
ix = {d: i for i, d in enumerate(days)}
A = np.zeros((len(CODES), len(days), 3), np.float32)
for i, c in enumerate(CODES):
    for d, x in flows[c].items(): A[i, ix[d]] = x
np.savez_compressed("samples/tw_flows.npz", codes=np.array(CODES), dates=np.array(days), net=A)
log("done", os.path.getsize("samples/tw_flows.npz") // 1024, "KB")
