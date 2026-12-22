# 獨立重算：用 Python 依規則文字重新實作整個回測，和 App 的引擎比對（不共用任何程式碼）
import numpy as np, json, os, sys
WORK = os.environ.get('QUANT_WORK', 'quant-work')
START, END = sys.argv[1], sys.argv[2]
W = json.loads(sys.argv[3]); N, K, BUF, ANCHOR = 50, 10, 0.5, int(sys.argv[4]) if len(sys.argv) > 4 else 10
OUT = sys.argv[5] if len(sys.argv) > 5 else '/tmp/indep.json'
FEE, MINF, TAX, SLIP, LIM, BAND, CAP = 0.001425 * 0.6, 20.0, 0.003, 0.001, 0.1, 0.3, 1e6
z = np.load(WORK + '/samples/tw_px.npz'); meta = json.load(open(WORK + '/data/tw.json'))
S = [str(x) for x in z['syms']]; D = [str(x) for x in z['dates']]
uni = set(c for m in meta['uni'].values() for c in m[:100])
use = [i for i, s in enumerate(S) if s[:4] in uni and s[0] != '^' and not s.startswith('00')]
O, C, A, V = (z[k].astype(np.float64) for k in ('o', 'c', 'a', 'v'))
nT = len(D)
def clean(i):
    rows = []; prev = None
    for t in np.flatnonzero(np.isfinite(C[i]) & (C[i] > 0)):
        c, a = C[i, t], A[i, t] if A[i, t] > 0 else C[i, t]; o = O[i, t] if O[i, t] > 0 else c
        v = V[i, t] if V[i, t] > 0 else 0.0
        idle = v == 0 and prev is not None and abs(c / prev - 1) < 1e-4
        prev = c
        if idle: continue
        rows.append([t, o * a / c, a, c * v])
    j = 1; L = 0.105
    while j + 1 < len(rows):
        x, y, w = rows[j - 1][2], rows[j][2], rows[j + 1][2]
        if abs(y / x - 1) > L and abs(w / y - 1) > L and abs(w / x - 1) <= L: rows.pop(j); j -= 1
        j += 1
        j = max(j, 1)
    f = 1.0; F = [1.0] * len(rows)
    for j in range(len(rows) - 1, 0, -1):
        F[j] = f
        if j >= 5 and abs(rows[j][1] / rows[j - 1][2] - 1) > L and abs(rows[j][2] / rows[j - 1][2] - 1) > L: f *= rows[j][1] / rows[j - 1][2]
    if rows: F[0] = f
    return [(r[0], r[1] * k, r[2] * k, r[3]) for r, k in zip(rows, F)]
data = [clean(i) for i in use]; bench = clean(S.index('0050.TW'))
cnt = np.zeros(nT); alive = np.zeros(nT)
for d in data + [bench]:
    for r in d: cnt[r[0]] += 1
for d in data:
    if d: alive[d[0][0]:d[-1][0] + 1] += 1
cal = [t for t in range(nT) if cnt[t] > 0 and cnt[t] >= max(1, 0.3 * alive[t])]
pos = {t: k for k, t in enumerate(cal)}; T = len(cal); days = [D[t] for t in cal]
M = len(use); op = np.full((M, T), np.nan); cl = np.full((M, T), np.nan); val = np.zeros((M, T)); first = np.full(M, -1); last = np.full(M, -1)
for i, d in enumerate(data):
    for t, o, c, v in d:
        if t not in pos: continue
        k = pos[t]; op[i, k], cl[i, k], val[i, k] = o, c, v
        if first[i] < 0: first[i] = k
        last[i] = k
    if first[i] >= 0:
        for k in range(first[i] + 1, last[i] + 1):
            if not np.isfinite(cl[i, k]): cl[i, k] = cl[i, k - 1]
cum = np.concatenate([np.zeros((M, 1)), np.cumsum(val, axis=1)], axis=1)
def pool(t):
    ok = [i for i in range(M) if first[i] >= 0 and t - first[i] >= 252 and np.isfinite(op[i, max(0, t - 4):t + 1]).any()]
    s = {i: cum[i, t + 1] - cum[i, max(0, t - 125)] for i in ok}
    return sorted([i for i in ok if s[i] > 0], key=lambda i: -s[i])[:N]
import gzip
REV = json.load(gzip.open(WORK + '/samples/tw_rev.json.gz', 'rt'))['rev'] if any(k.startswith('rev') for k in W) else {}
codes = [S[i][:4] for i in use]
def ym(a, k): x = a + k; return '%d-%02d' % (x // 12, x % 12 + 1)
def yoy(i, t, n):
    d = days[t]; e = int(d[:4]) * 12 + int(d[5:7]) - 1 - (1 if int(d[8:]) >= 10 else 2); R = REV.get(codes[i], {})
    if ym(e, 0) not in R: e -= 1
    a = [R.get(ym(e, -k)) for k in range(n)]; b = [R.get(ym(e, -k - 12)) for k in range(n)]
    if any(x is None for x in a + b): return np.nan
    a = [int(x / 1000 + 0.5) for x in a]; b = [int(x / 1000 + 0.5) for x in b]
    return min(3, max(-1, sum(a) / sum(b) - 1)) if sum(b) > 0 else np.nan
def factor(k, i, t):
    c = cl[i]
    if k == 'high': return c[t] / np.nanmax(c[max(0, t - 251):t + 1])
    if k == 'mom6': return c[t] / c[t - 126] - 1
    if k == 'mom': return c[t - 21] / c[t - 252] - 1
    if k == 'week': return c[t] / c[t - 5] - 1
    if k == 'lowvol': r = c[t - 59:t + 1] / c[t - 60:t] - 1; return -np.nanstd(r, ddof=1)
    if k == 'volume': return np.mean(val[i, t - 19:t + 1]) / np.mean(val[i, t - 119:t + 1])
    if k == 'revenue': return yoy(i, t, 3)
    if k == 'revaccel': return yoy(i, t, 3) - yoy(i, t, 12)
def ranks(x):
    x = np.array(x, float); out = np.zeros(len(x)); ok = np.flatnonzero(np.isfinite(x)); v = x[ok]
    for a, q in zip(ok, v): out[a] = ((np.sum(v < q) + (np.sum(v == q) - 1) / 2) / (len(v) - 1)) * 2 - 1
    return out
s0 = next(k for k, d in enumerate(days) if d >= START); e0 = max(k for k, d in enumerate(days) if d <= END)
sig = [t for t in range(1, T) if int(days[t][8:]) >= ANCHOR and not (days[t - 1][:7] == days[t][:7] and int(days[t - 1][8:]) >= ANCHOR)]
sig = [t for t in sig if s0 <= t <= e0]
start = sig[0] + 1; hold = {}; cash = CAP; plan = {}; prev = []
for t in sig:
    m = pool(t); sc = np.zeros(len(m))
    tot = sum(abs(w) for w in W.values())
    for k, w in W.items(): sc += w / tot * ranks([factor(k, i, t) for i in m])
    order = [m[j] for j in sorted(range(len(m)), key=lambda j: (-round(sc[j], 9), j))]; rk = {i: r + 1 for r, i in enumerate(order)}
    keep = sorted([i for i in prev if rk.get(i, 1e9) <= K * (1 + BUF)], key=lambda i: rk[i])[:K]
    for i in order:
        if len(keep) >= K: break
        if i not in keep: keep.append(i)
    prev = keep; plan[t + 1] = keep
eq = []; pending = set(); paid = 0
def px(i, t): return op[i, t] if op[i, t] > 0 else cl[i, t]
def lastpx(i, t): return cl[i, t] if cl[i, t] > 0 else cl[i, last[i]]
def do_sell(i, u, t, base):
    global cash
    p = base * (1 - SLIP); g = u * p; cash += g - max(MINF, g * FEE) - g * TAX; hold[i] -= u
    if hold[i] <= 1e-9: del hold[i]
for t in range(start, e0 + 1):
    for i in list(hold):
        if last[i] < t: do_sell(i, hold[i], t, cl[i, last[i]]); pending.discard(i)
    sellable = lambda i: op[i, t] > 0 and not op[i, t] / cl[i, t - 1] - 1 <= -(LIM - .005)
    buyable = lambda i: op[i, t] > 0 and not op[i, t] / cl[i, t - 1] - 1 >= LIM - .005
    if t in plan:
        want = plan[t]; E = cash + sum(u * px(i, t) for i, u in hold.items())
        pending = set(i for i in hold if i not in want)
    for i in list(pending):
        if i in hold and sellable(i): do_sell(i, hold[i], t, op[i, t]); pending.discard(i)
    if t in plan:
        tgt = E / len(want); need = []
        for i in want:
            now = hold[i] * px(i, t) if i in hold else 0
            if i in hold and now / tgt - 1 > BAND:
                if sellable(i): do_sell(i, min(hold[i], (now - tgt) / px(i, t)), t, op[i, t])
            elif now < tgt and (i not in hold or 1 - now / tgt > BAND) and buyable(i): need.append((i, tgt - now))
        full = lambda a: a + max(MINF, a * FEE)
        if need:
            lo, hi = 0.0, 1.0
            if sum(full(a) for _, a in need) > cash:
                for _ in range(80):
                    md = (lo + hi) / 2
                    if sum(full(a * md) for _, a in need) <= cash: lo = md
                    else: hi = md
                k = lo
            else: k = 1.0
            for i, a in need: g = a * k; cash -= full(g); hold[i] = hold.get(i, 0) + g / (op[i, t] * (1 + SLIP))
    eq.append(cash + sum(u * lastpx(i, t) for i, u in hold.items()))
eq = np.array(eq); r = eq[1:] / eq[:-1] - 1; y = len(r) / 252
json.dump({'start': days[start], 'end': days[e0], 'dates': days[start:e0 + 1], 'equity': eq.tolist(), 'picks': {days[t - 1]: [S[use[i]] for i in v] for t, v in plan.items()}}, open(OUT, 'w'))
print('python', days[start], days[e0], 'CAGR %.4f%%' % (((eq[-1] / eq[0]) ** (1 / y) - 1) * 100), 'Sharpe %.4f' % (r.mean() / r.std(ddof=1) * 252 ** .5), 'MDD %.4f%%' % ((eq / np.maximum.accumulate(eq) - 1).min() * 100), 'final', round(eq[-1], 2))
