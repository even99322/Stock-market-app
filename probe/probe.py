import urllib.request, urllib.parse, os, gzip, time, json
os.makedirs("samples", exist_ok=True)
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"
def get(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"}), timeout=60) as r:
            b = r.read()
            if r.headers.get("Content-Encoding") == "gzip": b = gzip.decompress(b)
            return str(r.status) + " " + b.decode("utf-8-sig","replace")
    except urllib.error.HTTPError as e:
        return str(e.code) + " " + e.read().decode("utf8","replace")[:500]
    except Exception as e:
        return "ERR " + str(e)
FM = "https://api.finmindtrade.com/api/v4/data?dataset=%s&start_date=%s%s"
jobs = [
 ("TaiwanStockInstitutionalInvestorsBuySell","2330","2026-11-20"),
 ("TaiwanStockMarginPurchaseShortSale","2330","2026-11-20"),
 ("TaiwanStockShareholding","2330","2026-11-20"),
 ("TaiwanDailyShortSaleBalances","2330","2026-11-20"),
 ("TaiwanStockSecuritiesLending","2330","2026-11-20"),
 ("TaiwanStockDayTrading","2330","2026-11-20"),
 ("TaiwanStockHoldingSharesPer","2330","2026-10-01"),
 ("TaiwanStockTradingDailyReport","2330","2026-12-01"),
 ("TaiwanStockPER","2330","2026-11-20"),
 ("TaiwanStockPrice","2330","2026-11-25"),
 ("TaiwanStockMarketValue","2330","2026-11-20"),
 ("TaiwanStockTotalInstitutionalInvestors","","2026-11-20"),
 ("TaiwanStockTotalMarginPurchaseShortSale","","2026-11-20"),
 ("TaiwanFuturesInstitutionalInvestors","TX","2026-11-20"),
 ("TaiwanOptionInstitutionalInvestors","TXO","2026-11-25"),
 ("TaiwanFuturesOpenInterestLargeTraders","TX","2026-11-25"),
 ("TaiwanOptionOpenInterestLargeTraders","TXO","2026-11-25"),
 ("TaiwanStockTotalReturnIndex","TAIEX","2026-11-20"),
 ("TaiwanVariousIndicators5Seconds","","2026-12-01"),
 ("TaiwanStockInstitutionalInvestorsBuySell","3017","2026-11-20"),
 ("TaiwanStockMarginPurchaseShortSale","3017","2026-11-20"),
 ("TaiwanStockDayTrading","6488","2026-11-20"),
]
out = {}
for ds, did, start in jobs:
    u = FM % (ds, start, ("&data_id="+did) if did else "")
    r = get(u)
    out[ds+":"+did] = r[:6000]
    time.sleep(1.0)
for u in ["https://openapi.taifex.com.tw/v1/PutCallRatio",
          "https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate",
          "https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersGeneralBytheDate",
          "https://openapi.taifex.com.tw/v1/OpenInterestOfLargeTradersFutures",
          "https://openapi.taifex.com.tw/swagger.json",
          "https://openapi.twse.com.tw/v1/fund/BFI82U",
          "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
          "https://openapi.twse.com.tw/v1/exchangeReport/FMTQIK",
          "https://openapi.twse.com.tw/v1/exchangeReport/MI_INDEX",
          "https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=20261201&response=json",
          "https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=20261101&response=json",
          "https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=20261201&selectType=MS&response=json"]:
    out[u] = get(u)[:8000]
    time.sleep(0.8)
json.dump(out, open("samples/chips2.json","w"), ensure_ascii=False)
print("done")
