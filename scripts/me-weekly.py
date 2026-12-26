#!/usr/bin/env python3
"""私人资产页每日重估：从站点读最新一份数据 → 按最新净值重算各产品市值 → 上传。

脚本本身不含任何个人数据：基金代码、份额、成本都在站点 D1 里（holdings 的 code / units / cost 字段）。
认证：请求头 Authorization: Bearer <ME_UPLOAD_TOKEN>。在 Claude 的云端环境里由网络代理注入，
本地运行时可以设环境变量 ME_UPLOAD_TOKEN。

用法：
  python3 scripts/me-weekly.py            # 读取、重算、上传
  python3 scripts/me-weekly.py --dry-run  # 只打印结果，不上传
  python3 scripts/me-weekly.py --in a.json --out b.json   # 离线：读本地文件、写本地文件

新交易在私人页记账。这个脚本每天按最近可用净值重估并保存当日快照。
"""
import argparse, datetime as dt, json, os, re, ssl, sys, unicodedata, urllib.request
from copy import deepcopy
from base64 import urlsafe_b64decode
from functools import cache
from bisect import bisect_right
from urllib.parse import urlencode, urlparse

SITE = os.environ.get('ME_SITE', 'https://xinran.wiki')
CA = '/root/.ccr/ca-bundle.crt'
CTX = ssl.create_default_context(cafile=CA) if os.path.exists(CA) else ssl.create_default_context()
TZ = dt.timezone(dt.timedelta(hours=8))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def http(url, method='GET', body=None, headers=None):
    h = {'User-Agent': 'Mozilla/5.0 (personal-website valuation update)'}
    h.update(headers or {})
    req = urllib.request.Request(url, data=body, method=method, headers=h)
    with urllib.request.urlopen(req, timeout=40, context=CTX) as r:
        return r.status, r.read()


@cache
def auth():
    request_url = os.environ.get('ACTIONS_ID_TOKEN_REQUEST_URL')
    request_token = os.environ.get('ACTIONS_ID_TOKEN_REQUEST_TOKEN')
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        if SITE != 'https://xinran.wiki' or not request_url or not request_token:
            raise RuntimeError('缺少 GitHub 工作流短期认证')
        separator = '&' if '?' in request_url else '?'
        url = request_url + separator + urlencode({'audience': SITE + '/api/me/data'})
        try:
            _, raw = http(url, headers={'Authorization': 'Bearer ' + request_token})
        except urllib.error.HTTPError as error:
            raise RuntimeError(f'GitHub 身份签发失败（HTTP {error.code}）') from None
        token = json.loads(raw)['value']
        parts = token.split('.')
        claims = json.loads(urlsafe_b64decode(parts[1] + '=' * (-len(parts[1]) % 4)))
        ref = 'refs/heads/claude/nifty-einstein-12pt6v'
        expected = {
            'iss': 'https://token.actions.githubusercontent.com',
            'aud': SITE + '/api/me/data',
            'workflow_ref': 'XinranZHANG-0819/PersonalWebsite/.github/workflows/update-me.yml@' + ref,
            'repository_id': '1405185864',
            'repository_owner_id': '334022149',
            'ref': ref,
            'runner_environment': 'github-hosted',
            'event_name': os.environ.get('GITHUB_EVENT_NAME'),
        }
        mismatch = [name for name, value in expected.items() if claims.get(name) != value]
        if mismatch:
            raise RuntimeError('短期身份与预设范围不符：' + ', '.join(mismatch))
        now = dt.datetime.now(dt.timezone.utc).timestamp()
        if not claims['nbf'] <= now + 30 or not now < claims['exp'] or claims['exp'] - claims['iat'] > 600:
            raise RuntimeError('短期身份与预设范围不符：时间校验')
        return {'Authorization': 'Bearer ' + token}
    return {'Authorization': 'Bearer ' + os.environ.get('ME_UPLOAD_TOKEN', 'injected-by-proxy')}


CLOSE_DAY = (dt.datetime.now(TZ).date() - dt.timedelta(days=1)).isoformat()
_nav = {}
def nav(code):
    """天天基金的净值历史：[(日期, 单位净值), ...]，按日期升序。"""
    if code not in _nav:
        _, raw = http(f'https://fund.eastmoney.com/pingzhongdata/{code}.js', headers={'Referer': 'https://fund.eastmoney.com/'})
        m = re.search(r'Data_netWorthTrend\s*=\s*(\[.*?\]);', raw.decode('utf-8', 'ignore'), re.S)
        if not m:
            raise RuntimeError(f'{code}: 拿不到净值')
        _nav[code] = sorted((dt.datetime.fromtimestamp(x['x'] / 1000, TZ).strftime('%Y-%m-%d'), float(x['y'])) for x in json.loads(m.group(1)) if float(x['y']) > 0)
        _nav[code] = [row for row in _nav[code] if row[0] <= CLOSE_DAY]
        if not _nav[code]:
            raise RuntimeError('没有可用基金净值')
    return _nav[code]


def on(series, day):
    i = bisect_right(series, day, key=lambda point: point[0])
    return series[i - 1] if i else None


def first_on_or_after(series, day):
    for d, v in series:
        if d >= day:
            return (d, v)
    return None


def shift(day, days):
    return (dt.date.fromisoformat(day) - dt.timedelta(days=days)).isoformat()


r2 = lambda v: round(v + 1e-9, 2)


def month_return(h):
    """近 1 月（按你的持仓算）：
    窗口 = 截至日往前 30 天。窗口里新买的份额，从买入那天的成本算起；更早就持有的份额，从窗口开始那天的净值算起。
    买入记录在 h['buys']：[日期, 金额] 或 [日期, 金额, 份额]。持有不满 1 月的产品，结果就等于买入以来的收益率。"""
    end = h.get('navDate')
    if not end:
        return None
    W = shift(end, 30)
    lots = [l for l in h.get('buys', []) if l[0] > W]
    cost_lots = sum(l[1] for l in lots)
    if h.get('code') and h.get('units') is not None:
        s = nav(h['code'])
        u_lots = 0.0
        for l in lots:
            if len(l) > 2:
                u_lots += l[2]
            else:
                p = first_on_or_after(s, l[0])
                if p:
                    u_lots += l[1] / (1 + h.get('fee', 0)) / p[1]
        start_units = max(h['units'] - u_lots, 0)
        w = on(s, W)
        start_val = start_units * w[1] if (start_units > 1e-6 and w) else 0.0
    else:  # QQQon 这类按估算的：窗口里买入的成本占全部成本时，就是买入以来的收益率
        start_val = max(h['amount'] - (h['amount'] - h['cost']) - cost_lots, 0) if cost_lots < h['cost'] - 1 else 0.0
    base = start_val + cost_lots
    return round((h['amount'] - base) / base * 100, 2) if base > 0 else None


def revalue(data, markets):
    notes = []
    for h in data['holdings']:
        proxy = h.get('proxy') or {}
        series = markets['series']
        if (proxy.get('type') == 'btc×usdcny' or h.get('class') == 'btc') and h.get('units') is not None:
            price, fx = series['btc']['points'], series['usdcny']['points']
            if price[-1][0] < h.get('navDate', '') <= CLOSE_DAY:
                continue
            h['navDate'] = price[-1][0]
            fx_now = on(fx, h['navDate'])
            if not fx_now:
                raise RuntimeError('缺少比特币估值汇率')
            h['amount'] = r2(h['units'] * price[-1][1] * fx_now[1])
            older_price, older_fx = on(price, shift(h['navDate'], 30)), on(fx, shift(h['navDate'], 30))
            if older_price and older_fx and all(l[0] <= shift(h['navDate'], 30) for l in h.get('buys', [])):
                proxy_return = round((h['amount'] / (h['units'] * older_price[1] * older_fx[1]) - 1) * 100, 2) if h['units'] else None
            else:
                proxy_return = round((h['amount'] / h['cost'] - 1) * 100, 2) if h.get('cost') else None
        elif h.get('code') and h.get('units') is not None:
            s = nav(h['code'])
            if h.get('pending'):
                p = first_on_or_after(s, h['pending'])
                if p:
                    h['units'] = round(h['cost'] / (1 + h.get('fee', 0)) / p[1], 4)
                    h.pop('pending', None)
                    if h.get('note', '').startswith('确认中'):
                        h.pop('note', None)
                    notes.append(f"{h['name']}：按 {p[0]} 净值 {p[1]} 确认份额 {h['units']}")
                else:
                    notes.append(f"{h['name']}：申购净值还没出，先按成本计")
                    h.update(amount=h['cost'], pnl=0.0, ret=0.0, m1=0.0)
                    continue
            d, v = s[-1]
            if d < h.get('navDate', '') <= CLOSE_DAY:
                continue
            h['amount'] = r2(h['units'] * v)
            h['navDate'] = d
            proxy_return = month_return(h)
        elif proxy.get('type') == 'ndx×usdcny':
            ndx, fx = series['ndx']['points'], series['usdcny']['points']
            anchor_date = proxy['date']
            d = ndx[-1][0]
            if d < anchor_date or d < h.get('navDate', '') <= CLOSE_DAY:
                continue
            fx_now, fx_anchor, index_anchor = on(fx, d), on(fx, anchor_date), on(ndx, anchor_date)
            if not fx_now or not fx_anchor or not index_anchor:
                raise RuntimeError('缺少估值基准')
            h['amount'] = r2(proxy['base'] * ndx[-1][1] / index_anchor[1] * fx_now[1] / fx_anchor[1])
            h['navDate'] = d
            # 保留原始锚点，避免重复运行时分币舍入累积。
            proxy_return = month_return(h)
        else:
            continue
        h['pnl'] = r2(h['amount'] - h['cost'])
        h['ret'] = round(h['pnl'] / h['cost'] * 100, 2) if h['cost'] else None
        h['m1'] = proxy_return

    # 恒等式：各产品收益 + extra = 账户总值 − 计入的资金（flows 之和）。差额记到标了 plug 的那一行（手续费、利息等）
    totals = {}
    for k, a in data['accounts'].items():
        hs = [h for h in data['holdings'] if h['account'] == k]
        total = sum(h['amount'] for h in hs) + a.get('cash', 0)
        flows = sum(f['amount'] for f in data['flows'] if f.get('account') == k)
        plug = [x for x in a.get('extra', []) if x.get('plug')]
        if plug:
            fixed = sum(x['pnl'] for x in a.get('extra', []) if not x.get('plug'))
            plug[0]['pnl'] = r2((total - flows) - sum(h['pnl'] for h in hs) - fixed)
        totals[k] = r2(total)

    dates = [h['navDate'] for h in data['holdings'] if h.get('navDate')]
    today = CLOSE_DAY
    if data['asOf'] > today:
        if not data.get('source','').startswith(data['asOf']+' 自动估值') or any(f.get('date','')>today for f in data['flows']) or any(t.get('date','')>today for a in data['accounts'].values() for t in a.get('trades',[])):
            raise RuntimeError('存在收盘后手工记录，保留原快照')
    data['asOf'] = today
    print('VALUATION_CLOSE',today,'all priced holdings current' if all(h.get('navDate',today)==today for h in data['holdings']) else 'some NAVs have publication lag')
    if dates: print('NAV_COVERAGE',min(dates),max(dates))
    if any(d>today for d in dates): raise RuntimeError('估值日之后的净值')
    month, total = data['asOf'][:7], r2(sum(totals.values()))
    if data['monthly'] and data['monthly'][-1][0] == month:
        data['monthly'][-1][1] = total
    else:
        data['monthly'].append([month, total])
    data['source'] = f'{today} 自动估值'
    if dates:
        data['source'] += f'；最近净值日期 {max(dates)}'
        if min(dates) != max(dates):
            data['source'] += f'，最早 {min(dates)}'
    data['source'] += '；QQQon 与 BTC 按行情和汇率估算'
    return totals, total, notes


def historical_amount(h, date, markets):
    """End-of-day RMB mark using only prices dated on or before the valuation."""
    proxy = h.get('proxy') or {}
    units = h.get('units')
    def quote(key):
        point = on(markets['series'][key]['points'], date)
        return point[1] if point else None
    if markets.get('demo') and (proxy or h.get('class') == 'btc'):
        return None
    if h.get('class') == 'btc' or proxy.get('type') == 'btc×usdcny':
        price, fx = quote('btc'), quote('usdcny')
        return r2(units * price * fx) if units is not None and price and fx else None
    if proxy.get('type') == 'ndx×usdcny':
        anchor = proxy['date']
        if date < anchor:
            return None
        index, fx = quote('ndx'), quote('usdcny')
        i0 = on(markets['series']['ndx']['points'], anchor)
        f0 = on(markets['series']['usdcny']['points'], anchor)
        return r2(proxy['base'] * index / i0[1] * fx / f0[1]) if index and fx and i0 and f0 else None
    if h.get('code') and units is not None:
        prices = nav(h['code'])
        if h.get('pending'):
            confirm = first_on_or_after(prices, h['pending'])
            if not confirm or date < confirm[0]:
                return h['cost']
            units = round(h['cost'] / (1 + h.get('fee', 0)) / confirm[1], 4)
        price = on(prices, date)
        return r2(units * price[1]) if price else None
    return None


def position_key(holdings):
    fields = ('code', 'name', 'units', 'class', 'cost', 'proxy', 'pending')
    return sorted(json.dumps([h.get(k) for k in fields], sort_keys=True) for h in holdings)


def replay_trades(rows, start, end, opening, opening_cash, closing, closing_cash, flows, trades, markets):
    """Replay confirmed orders when every cash and share movement reconciles at both ends."""
    def key(h):
        return (h.get('code'), h.get('name'))
    positions = {key(h): deepcopy(h) for h in opening}
    target = {key(h): h for h in closing}
    if len(positions) != len(opening) or len(target) != len(closing):
        return
    orders = sorted((t for t in reversed(trades) if start < t.get('date', '') <= end and t.get('side') != '入金'),
                    key=lambda t: t['date'])
    if not orders or any(t.get('side') not in ('买入', '卖出') or not t.get('units') or not t.get('code') for t in orders):
        return
    cash = opening_cash
    staged = {}
    day = shift(start, -1)
    while day <= end:
        cash += sum(f['amount'] for f in flows if f['date'] == day)
        for order in (t for t in orders if t['date'] == day):
            k = (order['code'], order['name'])
            if k not in positions:
                positions[k] = {**target.get(k, {'code': k[0], 'name': k[1]}), 'units': 0}
            h = positions[k]
            if h.get('proxy') or h.get('pending') or h.get('units') is None:
                return
            sign = 1 if order['side'] == '买入' else -1
            h['units'] = round(h['units'] + sign * order['units'], 8)
            cash -= sign * float(str(order['amount']).replace(',', ''))
        if any(h.get('units', 0) is not None and h.get('units', 0) < 0 for h in positions.values()) or cash < -0.011:
            return
        values = [historical_amount(h, day, markets) for h in positions.values() if h.get('units') != 0]
        if all(v is not None for v in values):
            staged[day] = [day, r2(sum(values)), r2(cash)]
        day = shift(day, -1)
    if abs(cash - closing_cash) > 0.011:
        return
    for k in set(positions) | set(target):
        if positions.get(k, {}).get('units', 0) != target.get(k, {}).get('units', 0):
            return
        for field in ('proxy', 'pending'):
            if positions.get(k, {}).get(field) != target.get(k, {}).get(field):
                return
    rows.update(staged)


# The old private ledger stores some trades as display rows (name and RMB
# amount); newer rows also contain code and confirmed shares. Normalize both.
class HistoryIssue(ValueError):
    pass


def number(value):
    text = str(value).strip().replace(',', '').replace('，', '').replace('−', '-')
    match = re.fullmatch(r'[¥￥]?\s*([+-]?\d+(?:\.\d+)?)\s*(?:元|份)?', text)
    if not match:
        raise HistoryIssue('amount')
    return float(match[1])


def trade_amount(value):
    # Some source rows list a unit order amount and an explicit order count.
    parts = re.split(r'\s*[×xX]\s*', str(value).strip(), maxsplit=1)
    amount = abs(number(parts[0]))
    if len(parts) == 2:
        count = int(parts[1])
        if count < 1:
            raise HistoryIssue('amount')
        amount *= count
    return amount


def trading_date(value):
    match = re.fullmatch(r'(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?', str(value).strip())
    if not match:
        text = str(value or '').strip()
        if re.fullmatch(r'\d{1,2}[-./月]\d{1,2}日?', text):
            raise HistoryIssue('date-missing-year')
        if re.fullmatch(r'\d{4}[-./年]\d{1,2}月?', text):
            raise HistoryIssue('date-month-only')
        raise HistoryIssue('date-description' if text else 'date-empty')
    return dt.date(*map(int, match.groups())).isoformat()


def norm_name(name):
    return re.sub(r'[\s·（）()\-]', '', name or '').casefold()


@cache
def fund_directory():
    _, raw = http('https://fund.eastmoney.com/js/fundcode_search.js')
    entries = json.loads(raw.decode('utf-8-sig').split('=', 1)[1].strip().rstrip(';'))
    return [(row[0], norm_name(row[2])) for row in entries]


def short_fund_name(name):
    name = norm_name(unicodedata.normalize('NFKC', name or ''))
    return re.sub(r'目标日期|etf(?=联接)|混合型基金中基金|混合|fof|持有期|[一两二三四五六七八九十]+笔$', '', name)


def find_fund(code, name, account):
    short = short_fund_name(name)
    matches = [(k, label) for k, label in fund_directory() if
               min(len(short), len(short_fund_name(label))) >= 5 and short in short_fund_name(label)]
    if re.search(r'[acy]$', short):
        matches = [(k, label) for k, label in matches if label.endswith(short[-1])]
    elif account == 'pension':
        matches = [(k, label) for k, label in matches if label.endswith('y')]
    codes = {k for k, _ in matches}
    return code or (codes.pop() if len(codes) == 1 else None)


def lot_for_order(order, catalogue):
    date, amount = order['date'], trade_amount(order['amount'])
    matches = {}
    for h in catalogue:
        for lot in h.get('buys', []):
            if lot[0] == date and abs(lot[1] - amount) < .011:
                identity = h.get('code') or (h.get('proxy') or {}).get('type')
                if identity:
                    matches[identity] = (h, lot)
    if len(matches) == 1:
        return next(iter(matches.values()))
    return None


def confirmed_date(order, date):
    note = unicodedata.normalize('NFKC', order.get('note') or '')
    match = re.search(r'(?:按|以)\s*((?:20\d{2}[-./年])?\d{1,2}[-./月]\d{1,2}日?)\s*(?:当日)?净值', note)
    if not match:
        return date
    full, partial = dated_parts(match[1])
    if full:
        candidate = full[0]
    elif partial:
        day = dt.date.fromisoformat(date)
        month, number_day = partial[0]
        candidate = dt.date(day.year + (month < day.month and day.month == 12), month, number_day).isoformat()
    else:
        return date
    return max(date, candidate)


def identify(order, catalogue):
    name = norm_name(order.get('name'))
    code = order.get('code')
    if not code:
        match = re.search(r'(?<!\d)\d{6}(?!\d)', (order.get('name') or '') + ' ' + (order.get('note') or ''))
        code = match[0] if match else None
    candidates = [h for h in catalogue if (code and h.get('code') == code) or
                  (not code and name and norm_name(h.get('name')) == name)]
    if candidates:
        candidates = [enrich(h, catalogue) for h in candidates]
        ids = {h.get('code') or (h.get('proxy') or {}).get('type') or h.get('class') for h in candidates}
        if len(ids) != 1:
            raise HistoryIssue('ambiguous-product')
        best = candidates[-1]
        if best.get('code') or best.get('proxy') or best.get('class') == 'btc':
            return best
    if not code and name:
        short = short_fund_name(order.get('name'))
        known = {}
        for holding in catalogue:
            label = short_fund_name(holding.get('name'))
            key = holding.get('code') or (holding.get('proxy') or {}).get('type')
            if key and min(len(label), len(short)) >= 5 and (label in short or short in label):
                known[key] = holding
        if len(known) == 1:
            return next(iter(known.values()))
    if not code and order.get('date') and order.get('side') in BUY_SIDES:
        verified_lot = lot_for_order(order, catalogue)
        if verified_lot:
            return verified_lot[0]
    if not code and name and order.get('account') == 'pension':
        code = find_fund(code, order.get('name'), order['account'])
    if not code and name:
        short = re.sub(r'(已清仓|已赎回|已卖出)$', '', name)
        matches = {k for k, label in fund_directory() if label in (name, short)}
        if not matches and len(short) >= 5:
            matches = {k for k, label in fund_directory() if short in label}
        if len(matches) == 1:
            code = matches.pop()
    if not code:
        raise HistoryIssue('product-code')
    return {'name': order.get('name'), 'code': code}


def enrich(h, catalogue):
    candidates = [x for x in catalogue if x is not h and x.get('account') == h.get('account') and
                  ((h.get('code') and x.get('code') == h['code']) or norm_name(x.get('name')) == norm_name(h.get('name')))]
    ids = {x['code'] for x in candidates if x.get('code')}
    if not h.get('code') and len(ids) == 1:
        h = {**h, 'code': ids.pop()}
    if h.get('fee') is None and candidates:
        fees = {x['fee'] for x in candidates if x.get('fee') is not None}
        if len(fees) == 1:
            h = {**h, 'fee': fees.pop()}
    return h


def dated_parts(text):
    """Extract full dates, compact dates and month/day labels, preserving multiple dates."""
    text = unicodedata.normalize('NFKC', str(text or '')).strip()
    compact = re.fullmatch(r'(20\d{2})(\d{2})(\d{2})', text)
    if compact:
        return [dt.date(*map(int, compact.groups())).isoformat()], []
    full, partial = [], []
    pattern = r'(?<!\d)(?:(20\d{2}|\d{2})\s*[-./年]\s*)?(\d{1,2})\s*[-./月]\s*(\d{1,2})(?!\d)'
    for y, m, d in re.findall(pattern, text):
        try:
            sample = dt.date(int(y) + (2000 if len(y) == 2 else 0) if y else 2000, int(m), int(d))
        except ValueError:
            continue
        if y:
            full.append(sample.isoformat())
        else:
            partial.append((int(m), int(d)))
    return full, partial


def legacy_date(source, flows, catalogue, lifespan):
    value = str(source.get('date') or '').strip()
    try:
        return trading_date(value)
    except HistoryIssue as problem:
        reason = str(problem)
    full, partial = dated_parts(value)
    if len(full) == 1 and not partial and not re.search(r'至|~|～|—|到|起|以来', value):
        return full[0]
    if len(partial) == 1 and not full and not re.search(r'至|~|～|—|到|起|以来', value):
        month, day = partial[0]
        value = f'{month:02}-{day:02}'
        reason = 'date-missing-year'
    # A yearless/month-only display label may be resolved from an actual dated
    # lot, or the linked pre-cash-accounting flow, never from the current year.
    amount = trade_amount(source.get('amount'))
    name = norm_name(source.get('name'))
    candidates = set()
    for h in catalogue:
        if name and norm_name(h.get('name')) == name:
            for lot in h.get('buys', []):
                if abs(number(lot[1]) - amount) < .011:
                    candidates.add(trading_date(lot[0]))
    candidates.update(f['date'] for f in flows if f['date'] < '2026-10-31' and
                      abs(f['amount'] - amount) < .011 and name and name in norm_name(f.get('note')))
    if reason == 'date-missing-year':
        digits = list(map(int, re.findall(r'\d+', value)))
        if not candidates:
            for year in range(int(lifespan[0][:4]), int(lifespan[1][:4]) + 1):
                try:
                    d = dt.date(year, *digits).isoformat()
                except ValueError:
                    continue
                if lifespan[0] <= d <= lifespan[1]:
                    candidates.add(d)
            if len(candidates) == 1:
                return candidates.pop()
        candidates = {d for d in candidates if list(map(int, d.split('-')[1:])) == digits}
    elif reason == 'date-month-only':
        year, month = map(int, re.findall(r'\d+', value))
        candidates = {d for d in candidates if d.startswith(f'{year:04}-{month:02}-')}
    if len(candidates) == 1 and source.get('side') in ('买入','申购','认购','定投'):
        return candidates.pop()
    if reason == 'date-description':
        # Only expose the format class to the job log; actual dates stay private.
        if re.search(r'\d{4}[-./年]\d{1,2}[-./月]\d{1,2}', value):
            reason = 'date-with-qualifier'
        elif re.search(r'\d{1,2}[-./月]\d{1,2}', value):
            reason = 'partial-date-with-qualifier'
        else:
            reason = 'date-not-dated'
    raise HistoryIssue(reason)


BUY_SIDES = ('买入', '定投', '认购', '申购')
CASH_FLOW_SIDES = ('入金', '出金', '存入', '转入资金', '转出资金')


def date_options(value, inception, end):
    full, partial = dated_parts(value)
    dates = set(full)
    for year in range(int(inception[:4]), int(end[:4]) + 1):
        for month, day in partial:
            try:
                dates.add(dt.date(year, month, day).isoformat())
            except ValueError:
                continue
    return {date for date in dates if inception <= date <= end}


def infer_legacy_purchases(source, catalogue, flows, lifespan):
    date_label = str(source.get('date') or '')
    options = date_options(date_label, *lifespan)
    source_name = norm_name(source.get('name'))
    total = trade_amount(source['amount'])
    full, partial = dated_parts(date_label)
    span = len(full) + len(partial) > 1 and re.search(r'至|~|～|—|到', date_label)
    plural = len(full) + len(partial) > 1

    def date_matches(date):
        if options:
            return date in options or (span and min(options) <= date <= max(options))
        month_only = re.fullmatch(r'(20\d{2})[-./年](\d{1,2})月?', date_label)
        return bool(month_only and date.startswith(f'{int(month_only[1]):04}-{int(month_only[2]):02}'))

    # The early ledger records each purchase as an external flow. Match by
    # date, total and product where the flow carries the original fund name.
    product_flows = []
    for flow in flows:
        if flow['date'] >= '2026-10-31' or flow['amount'] <= 0 or not date_matches(flow['date']):
            continue
        description = norm_name(flow.get('note'))
        if source_name and description and (source_name in description or description in source_name):
            product_flows.append((flow['date'], flow['amount'], None))

    candidates = [product_flows]
    for holding in catalogue:
        name = norm_name(holding.get('name'))
        if source_name and name and (name == source_name or (min(len(name), len(source_name)) >= 5 and
                                                            (name in source_name or source_name in name))):
            candidates.append([(date, number(lot[1]), lot[2] if len(lot) > 2 else None)
                               for lot in holding.get('buys', []) if date_matches(date := trading_date(lot[0]))])
    solutions = {}
    for lots in candidates:
        choices = [[lot] for lot in lots if abs(lot[1] - total) < .011]
        if lots and abs(sum(lot[1] for lot in lots) - total) < .011:
            choices.append(lots)
        elif plural and len(lots) > 1:
            # Imported summaries may cover only one set of dated orders.
            cents = round(total * 100)
            sums = {0: [()]}
            for i, lot in enumerate(lots):
                cost = round(lot[1] * 100)
                for amount, paths in list(sums.items()):
                    if 0 < cost <= cents - amount and len(sums.get(amount + cost, [])) < 2:
                        sums[amount + cost] = (sums.get(amount + cost, []) + [path + (i,) for path in paths])[:2]
                if len(sums) > 4096:
                    break
            else:
                for path in sums.get(cents, []):
                    choices.append([lots[i] for i in path])
        for choice in choices:
            ordered = sorted(choice, key=lambda lot: (lot[0], lot[1]))
            key = tuple((date, round(amount, 2)) for date, amount, _ in ordered)
            known = solutions.get(key)
            if known is None or (any(lot[2] is not None for lot in ordered) and all(lot[2] is None for lot in known)):
                solutions[key] = ordered
    if len(solutions) == 1:
        return next(iter(solutions.values()))
    return []


def expand_display_trade(source, catalogue, flows, lifespan, start=None):
    try:
        return [{**source, 'date': legacy_date(source, flows, catalogue, lifespan)}]
    except HistoryIssue as issue:
        issue.record = source
        as_of = lifespan[1]
        days = date_options(source.get('date'), lifespan[0], as_of)
        # Earlier display rows don't block a later interval with its own
        # opening share counts and cash.
        if start and days and max(days) <= start:
            return []
        if source.get('side') in BUY_SIDES:
            lots = infer_legacy_purchases(source, catalogue, flows, lifespan)
            if lots:
                return [{**source, 'date': date, 'amount': amount, 'units': units} for date, amount, units in lots]
        raise


def instrument(h):
    proxy = (h.get('proxy') or {}).get('type')
    if h.get('class') == 'btc' or proxy == 'btc×usdcny':
        return 'btc×usdcny'
    if proxy == 'ndx×usdcny':
        return proxy
    if not h.get('code'):
        try:
            return identify(h, [])['code']
        except HistoryIssue as issue:
            issue.record = h
            raise
    return h['code']


def unit_price(key, date, markets):
    if key in ('btc×usdcny', 'ndx×usdcny'):
        if markets.get('demo'):
            raise HistoryIssue('price')
        series = markets['series']
        price = on(series['btc' if key == 'btc×usdcny' else 'ndx']['points'], date)
        fx = on(series['usdcny']['points'], price[0]) if price else None
        if price and fx:
            return price[1] * fx[1]
    else:
        point = on(nav(key), date)
        if point:
            return point[1]
    raise HistoryIssue('price')


def replay_book(snap, key, catalogue, markets, start=None, prior=None, audit=None):
    """Replay a statement interval. Transactions and cash movements are distinct.
    Reconcile the closing securities/units and cash before using the interval."""
    account = snap['accounts'][key]
    end = snap['asOf']
    closing = [enrich(h, catalogue) for h in snap['holdings'] if h['account'] == key]
    account_flows = [f for f in snap['flows'] if f.get('account') == key and f['date'] <= end]
    flows = [f for f in account_flows if not start or start < f['date']]
    orders = []
    inception = min((f['date'] for f in snap['flows'] if f.get('account') == key), default=end)
    unresolved = []
    sources = []
    for row in reversed(account.get('trades', [])):
        if invalid_order(row) or str(row.get('side') or '').strip() in CASH_FLOW_SIDES:
            continue
        try:
            sources.extend(expand_display_trade(row, catalogue, account_flows, (inception, end), start))
        except HistoryIssue as issue:
            unresolved.append(issue)
    for source in sources:
        date = source['date']
        if date > end or (start and date <= start):
            continue
        side = str(source.get('side') or '').strip()
        if side in ('入金', '出金', '存入', '转入资金', '转出资金'):
            continue
        kinds = {'买入': 'buy', '申购': 'buy', '认购': 'buy', '定投': 'buy', '卖出': 'sell',
                 '赎回': 'sell', '清仓': 'sell', '现金分红': 'cash', '利息': 'cash', '手续费': 'fee',
                 '红利再投': 'reinvest', '红利再投资': 'reinvest'}
        if side not in kinds:
            raise HistoryIssue('trade-type')
        kind = kinds[side]
        try:
            submitted = date
            date = confirmed_date(source, date)
            contextual = {**source, 'date': date, 'account': key}
            product = identify(contextual, catalogue) if kind not in ('cash', 'fee') else None
        except HistoryIssue as issue:
            unresolved.append(issue)
            issue.record = source
            continue
        orders.append(dict(date=date, submitted=submitted, kind=kind, h=product,
                           linked_code=source.get('code'), label=source.get('name'), amount=trade_amount(source['amount']),
                           units=source.get('units'), nav=source.get('nav'), note=source.get('note') or ''))
    # Lots are a second representation of buys. Match each one at most once.
    trade_count = len(orders)
    matched = set()
    for h in closing:
        for lot in h.get('buys', []):
            date = trading_date(lot[0])
            if date > end or (start and date <= start):
                continue
            amount = number(lot[1])
            product = instrument(h)
            matches = [(i, o) for i, o in enumerate(orders) if o['kind'] == 'buy' and o['date'] == date
                       and instrument(o['h']) == product and abs(o['amount'] - amount) < 0.011 and i not in matched]
            if matches:
                i, o = matches[0]
                matched.add(i)
                if o['units'] is None and len(lot) > 2:
                    o['units'] = lot[2]
            elif not any(o['kind'] == 'buy' and (o['date'] == date or o.get('submitted') == date)
                         and instrument(o['h']) == product for o in orders[:trade_count]):
                orders.append(dict(date=date, kind='buy', h=h, amount=amount, units=lot[2] if len(lot) > 2 else None, nav=None))
    opening = min([o['date'] for o in orders] + [f['date'] for f in flows], default=end)
    first = shift(start, -1) if start else opening
    cash = prior['accounts'][key].get('cash', 0) if prior else 0
    units = {}
    def shares(h, date):
        h = enrich(h, catalogue)
        k = instrument(h)
        if k == 'ndx×usdcny':
            proxy = h['proxy']
            return proxy['base'] / unit_price(k, proxy['date'], markets)
        if h.get('pending'):
            mark = first_on_or_after(nav(k), h['pending'])
            if mark and mark[0] <= date:
                return h['cost'] / (1 + h.get('fee', 0)) / mark[1]
            raise HistoryIssue('awaiting-confirmation')
        if h.get('units') is None:
            mark = h.get('navDate') or date
            if mark <= date and h.get('amount') is not None:
                return h['amount'] / unit_price(k, mark, markets)
            raise HistoryIssue('undated-position-value')
        return h['units']
    for h in (prior or {}).get('holdings', []):
        if h['account'] == key:
            h = enrich(h, catalogue)
            k = instrument(h)
            units[k] = units.get(k, 0) + shares(h, start)
    expected = {}
    expected_cost = {}
    for h in closing:
        k = instrument(h)
        expected[k] = expected.get(k, 0) + shares(h, end)
        if h.get('cost') is not None:
            expected_cost[k] = expected_cost.get(k, 0) + h['cost']
    by_day = {}
    purchases, sales = {}, {}
    for order in orders:
        kind = order['kind']
        if kind in ('buy', 'sell', 'reinvest'):
            k = instrument(order['h'])
            order['key'] = k
            groups = sales if kind == 'sell' else purchases
            groups.setdefault(k, []).append(order)
            if kind in ('buy', 'reinvest') and order['units'] is None and not order['nav'] and k not in ('btc×usdcny', 'ndx×usdcny'):
                mark = first_on_or_after(nav(k), order['date'])
                if not mark or mark[0] > end:
                    raise HistoryIssue('execution-nav-date')
                order['date'], order['nav'] = mark
        by_day.setdefault(order['date'], []).append(order)
    for k, items in purchases.items():
        if k not in expected or k in sales:
            continue
        calculated = [o for o in items if o['units'] is None]
        fixed = sum(number(o['units']) for o in items if o['units'] is not None)
        remaining = expected[k] - fixed - units.get(k, 0)
        if not calculated or remaining <= 0:
            continue
        cost_matches = not units.get(k) and k in expected_cost and abs(sum(o['amount'] for o in items) - expected_cost[k]) < .011
        if len(calculated) == 1:
            theoretical = calculated[0]['amount'] / (calculated[0]['nav'] or unit_price(k, calculated[0]['date'], markets))
            if cost_matches or k in ('btc×usdcny', 'ndx×usdcny') or abs(theoretical / remaining - 1) <= .015:
                calculated[0]['units'] = remaining
        else:
            weights = [o['amount'] / (1 + (o['h'].get('fee') or 0)) / (o['nav'] or unit_price(k, o['date'], markets))
                       for o in calculated]
            total = sum(weights)
            if abs(remaining / total - 1) <= (.025 if cost_matches else .005):
                for order, weight in zip(calculated, weights):
                    order['units'] = remaining * weight / total
    for k, items in sales.items():
        if k not in expected and len(items) == 1 and items[0]['units'] is None:
            items[0]['close_position'] = all(o['date'] < items[0]['date'] for o in purchases.get(k, []))
    by_flow = {}
    for f in flows:
        by_flow[f['date']] = by_flow.get(f['date'], 0) + f['amount']
    # Legacy broker fees and savings interest are recorded in a separate
    # cash reconciliation line. Anchor the adjustment to the earliest
    # applicable documented fee or interest transaction.
    net_orders = sum(o['amount'] * (1 if o['kind'] in ('sell', 'cash') else -1)
                     for o in orders if o['kind'] != 'reinvest')
    adjustment = r2(account.get('cash', 0) - cash - sum(by_flow.values()) - net_orders)
    plug = next((x for x in account.get('extra', []) if x.get('plug')), None)
    documented_interest = [o for o in orders if o['kind'] == 'buy' and '利息' in o.get('note', '')]
    if not unresolved and not start and plug and adjustment and abs(adjustment - plug['pnl']) < .011:
        if adjustment < 0:
            fee_dates = [f['date'] for f in flows if '手续费' in (f.get('note') or '')]
            fee_date = fee_dates[0] if len(fee_dates) == 1 else end
            by_flow[fee_date] = by_flow.get(fee_date, 0) + adjustment
        else:
            balances = cash
            for date in sorted(set(by_flow) | set(by_day)):
                balances += by_flow.get(date, 0)
                for order in by_day.get(date, []):
                    kind = order['kind']
                    balances += order['amount'] * (1 if kind in ('sell', 'cash') else 0 if kind == 'reinvest' else -1)
                    if balances < -.02 and '利息' in order.get('note', '') and -balances <= adjustment + .011:
                        interest = r2(-balances)
                        by_flow[date] = by_flow.get(date, 0) + interest
                        adjustment = r2(adjustment - interest)
                        balances += interest
            by_flow[end] = by_flow.get(end, 0) + adjustment
    elif not unresolved and not start and documented_interest and adjustment > 0:
        # With the contribution and the amount of the interest-funded trade
        # on the same day, their difference is the interest actually spent.
        for order in documented_interest:
            submitted = order.get('submitted', order['date'])
            difference = r2(order['amount'] - by_flow.get(submitted, 0))
            if by_flow.get(submitted, 0) > 0 and 0 < difference <= adjustment:
                by_flow[submitted] += difference
                adjustment = r2(adjustment - difference)
    rows = {}
    details = {}
    for ordinal in range(dt.date.fromisoformat(first).toordinal(), dt.date.fromisoformat(end).toordinal() + 1):
        date = dt.date.fromordinal(ordinal).isoformat()
        cash += by_flow.get(date, 0)
        for o in by_day.get(date, []):
            kind, amount = o['kind'], o['amount']
            if kind in ('cash', 'fee'):
                cash += amount if kind == 'cash' else -amount
                continue
            k = o['key']
            sign = -1 if kind == 'sell' else 1
            qty = units.get(k, 0) if o.get('close_position') else o['units']
            if qty is None:
                price = o['nav']
                if not price and k not in ('btc×usdcny', 'ndx×usdcny'):
                    mark = first_on_or_after(nav(k), date)
                    if not mark or mark[0] != date:
                        raise HistoryIssue('execution-nav-date')
                    price = mark[1]
                price = price or unit_price(k, date, markets)
                fee = o['h'].get('fee', 0) if kind == 'buy' else 0
                qty = amount / (1 + fee) / price
            qty = number(qty) if isinstance(qty, str) else qty
            units[k] = units.get(k, 0) + sign * qty
            if units[k] < -0.011:
                raise HistoryIssue('sale-shares')
            if kind != 'reinvest':
                cash -= sign * amount
        if cash < -0.02:
            raise (unresolved[0] if unresolved else HistoryIssue('cash-movement'))
        value = sum(r2(max(0, u) * unit_price(k, date, markets)) for k, u in units.items() if u > 1e-8)
        rows[date] = [date, r2(value), r2(max(0, cash))]
        if audit is not None:
            details[date] = {k: [r2(u * unit_price(k, date, markets)), 0] for k,u in units.items() if u>1e-8}
            for o in by_day.get(date, []):
                if 'key' in o and o['kind'] != 'reinvest':
                    details[date].setdefault(o['key'], [0, 0])[1] += o['amount'] * (-1 if o['kind']=='sell' else 1)
    for k in set(units) | set(expected):
        # Allow at most a few cents of rounding per reconstructed order.
        delta = abs(units.get(k, 0) - expected.get(k, 0))
        if delta > 1e-8 and delta * unit_price(k, end, markets) > max(.02, .02 * len(orders)):
            raise (unresolved[0] if unresolved else HistoryIssue('share-reconciliation'))
    if abs(cash - account.get('cash', 0)) > .02:
        raise (unresolved[0] if unresolved else HistoryIssue('cash-reconciliation'))
    # A skipped buy/sell could round-trip to the same balance. Resolve it
    # from source data before using the rows, even if closing totals match.
    if unresolved:
        raise unresolved[0]
    if audit is not None:
        # Use the settled statement mark at the endpoint, including its FX date.
        for k in expected:
            if k in details[end]:
                details[end][k][0] = r2(sum(h['amount'] for h in closing if instrument(h)==k))
        audit['days'].setdefault(key, {}).update(details)
        for o in orders:
            h = o.get('h') or {}
            audit['trades'].append(dict(date=o['date'], submitted=o.get('submitted') or o['date'], code=o.get('key') or o.get('linked_code'), source='理财' if key=='invest' else '养老金',
                name=h.get('name') or o.get('label') or o.get('key') or ('利息' if o['kind']=='cash' else '手续费'),
                side={'buy':'买入','sell':'卖出','reinvest':'红利再投','fee':'手续费','cash':'分红/利息'}[o['kind']],
                amount=o['amount']))
    return rows

def apply_backfilled_deposits(snapshot, entries):
    """Bring older valuation snapshots forward to the corrected cash ledger."""
    known = {flow.get('entryId') for flow in snapshot['flows']}
    for flow in entries:
        key = flow['account']
        if key not in snapshot['accounts'] or flow['date'] > snapshot['asOf'] or flow['entryId'] in known:
            continue
        account = snapshot['accounts'][key]
        account['cash'] = r2(account.get('cash', 0) + flow['amount'])
        snapshot['flows'].append(flow)
        known.add(flow['entryId'])


def apply_backfilled_btc_purchases(snapshot, entries, markets):
    account = snapshot['accounts'].get('invest')
    if account is None:
        return
    holdings = [h for h in snapshot['holdings'] if h['account'] == 'invest' and h.get('class') == 'btc']
    if len(holdings) != 1:
        return
    holding = holdings[0]
    trades = account.setdefault('trades', [])
    known = {trade.get('entryId') for trade in trades}
    added = [trade for trade in entries if trade['date'] <= snapshot['asOf'] and trade['entryId'] not in known]
    if not added:
        return
    cost = sum(trade['cost'] for trade in added)
    units = sum(trade['units'] for trade in added)
    updated = {**holding, 'units': round(holding['units'] + units, 8)}
    value = historical_amount(updated, snapshot['asOf'], markets)
    if value is None:
        return
    holding.update(units=updated['units'], amount=value, cost=r2(holding['cost'] + cost))
    if account.get('cash') is None:
        account['cash'] = 0
    account['cash'] = r2(account['cash'] - cost)
    trades.extend(added)
    holding.setdefault('buys', []).extend([trade['date'], trade['cost'], trade['units']] for trade in added)


def lot_history(data, key, catalogue, markets):
    """Only reconstruct outstanding lots whose documented cost reconciles."""
    out = {}
    for h in data['holdings']:
        if h['account'] != key:
            continue
        code = instrument(h)
        lots = h.get('buys') or []
        if not lots or abs(sum(l[1] for l in lots)-h['cost']) > .011:
            continue
        pieces = []
        for lot in lots:
            d = trading_date(lot[0])
            if '×' not in code and len(lot)<3:
                mark = first_on_or_after(nav(code), d)
                if not mark:
                    break
                d = mark[0]
            qty = lot[2] if len(lot)>2 else lot[1]/(1+h.get('fee',0))/unit_price(code,d,markets)
            pieces.append((d,lot[1],qty))
        if len(pieces)!=len(lots):
            continue
        estimated = sum(x[2] for x in pieces)
        actual = h.get('units') or h['amount']/unit_price(code,h.get('navDate') or data['asOf'],markets)
        if estimated<=0 or abs(actual/estimated-1)>.025:
            continue
        d = min(x[0] for x in pieces)
        while d<=data['asOf']:
            units = sum(x[2] for x in pieces if x[0]<=d)*actual/estimated
            price = h['amount'] if d==data['asOf'] else r2(units*unit_price(code,d,markets))
            out.setdefault(d,{})[code] = [price,sum(x[1] for x in pieces if x[0]==d)]
            d = shift(d,-1)
    return out


def invalid_order(row):
    return row.get('muted') or row.get('cancelled') or re.search(
        '撤单|撤销|已撤|作废|取消|未成交|失败|cancel|reject',
        ' '.join(str(row.get(k,'')) for k in ('side','status','note','name')), re.I)


def rebuild_history(data, archive, markets, audit):
    entries = [f for f in data['flows'] if f.get('backfilled') and f.get('entryId')]
    btc_entries = [t for t in data['accounts'].get('invest', {}).get('trades', []) if t.get('backfilledBtc')]
    for snapshot in archive:
        apply_backfilled_deposits(snapshot, entries)
        apply_backfilled_btc_purchases(snapshot, btc_entries, markets)
    snapshots = {s['asOf']: s for s in archive}
    snapshots[data['asOf']] = data
    history = data.setdefault('accountDaily', {})
    problems = set()
    diagnostics = {}
    def remember(key, issue):
        problems.add(str(issue))
        record = getattr(issue, 'record', {})
        fields = [str(record.get(k) or '')[:90] for k in ('date', 'name', 'side')]
        line = [str(issue), *fields]
        entries = diagnostics.setdefault(key, [])
        if line not in entries:
            entries.append(line)
    for key in ('invest', 'pension'):
        ordered = [snap for _, snap in sorted(snapshots.items()) if key in snap['accounts']]
        catalogue = [h for snap in ordered for h in snap['holdings'] if h['account'] == key]
        rows = {row[0]: row for row in history.get(key, [])}
        if key in data['accounts']:
            try:
                rows.update(replay_book(data, key, catalogue, markets, audit=audit))
            except HistoryIssue as issue:
                remember(key, issue)
        segmented = {'days': {}, 'trades': []} if key not in audit['days'] else None
        last = None
        for date, snap in sorted(snapshots.items()):
            if key not in snap['accounts']:
                last = None
                continue
            account = snap['accounts'][key]
            cash = account.get('cash', 0)
            holdings = [h for h in snap['holdings'] if h['account'] == key]
            flows = [f for f in snap['flows'] if f.get('account') == key]
            trades = [t for t in account.get('trades', []) if not invalid_order(t)]
            if last:
                start, prev, opening_cash = last
                changes = [t['date'] for t in trades if start < t.get('date', '') <= date]
                changes.extend(lot[0] for h in holdings for lot in h.get('buys', []) if start < lot[0] <= date)
                flows_in_gap = [f for f in flows if start < f['date'] <= date]
                replay_trades(rows, start, date, prev, opening_cash, holdings, cash, flows_in_gap, trades, markets)
                same = position_key(prev) == position_key(holdings)
                cash_matches = abs(opening_cash + sum(f['amount'] for f in flows_in_gap) - cash) < 0.011
                # A changed book without a dated transaction cannot be projected backward.
                stop = min(changes) if changes else date if same and cash_matches else start
                day = shift(start, -1)
                while day < stop:
                    values = [historical_amount(h, day, markets) for h in prev]
                    if all(v is not None for v in values):
                        balance = opening_cash + sum(f['amount'] for f in flows_in_gap if f['date'] <= day)
                        rows[day] = [day, r2(sum(values)), r2(balance)]
                    day = shift(day, -1)
                # After the final dated change, use the closing book when all later
                # changes are accounted for by dated trades, including cash flows.
                if changes and same and cash_matches:
                    day = shift(max(changes), -1)
                    while day < date:
                        values = [historical_amount(h, day, markets) for h in holdings]
                        if all(v is not None for v in values):
                            balance = cash - sum(f['amount'] for f in flows_in_gap if f['date'] > day)
                            rows[day] = [day, r2(sum(values)), r2(balance)]
                        day = shift(day, -1)
            else:
                replay_opening_lots(rows, date, holdings, cash, account, flows, markets)
            prior = snapshots[last[0]] if last else None
            try:
                rows.update(replay_book(snap, key, catalogue, markets, last[0] if last else None, prior, segmented))
            except HistoryIssue as issue:
                remember(key, issue)
            rows[date] = [date, r2(sum(h['amount'] for h in holdings)), cash]
            last = date, holdings, cash
        if segmented is not None:
            days = segmented['days'].get(key,{})
            if days and set(days) == set(rows):
                audit['days'][key] = days
                audit['trades'].extend(segmented['trades'])
            else:
                print('Product history fallback:', ','.join(sorted(problems)))
                audit['fallback'] = True
                audit['days'][key] = lot_history(data, key, catalogue, markets)
        history[key] = [rows[d] for d in sorted(rows) if d <= data['asOf']]
    data['historyDiagnostics'] = diagnostics
    return problems


def replay_opening_lots(rows, end, holdings, cash, account, flows, markets):
    """Use pre-archive lots only if both shares and cash reconcile to the first statement."""
    if not flows or any(t.get('side') not in ('买入', '入金') for t in account.get('trades', [])):
        return
    if any(x.get('pnl') for x in account.get('extra', [])):
        return
    lots = []
    for h in holdings:
        purchases = h.get('buys', [])
        if not purchases or not h.get('code') or h.get('proxy') or h.get('pending') or h.get('units') is None:
            return
        pieces = []
        for lot in purchases:
            if lot[0] > end:
                return
            if len(lot) >= 3 and isinstance(lot[2], (float, int)):
                units = lot[2]
            else:
                trade_price = first_on_or_after(nav(h['code']), lot[0])
                if not trade_price or trade_price[0] != lot[0]:
                    return
                units = round(lot[1] / (1 + h.get('fee', 0)) / trade_price[1], 4)
            pieces.append((lot[0], lot[1], units, h))
        if abs(sum(l[2] for l in pieces) - h['units']) > 0.000001 or abs(sum(l[1] for l in pieces) - h['cost']) > 0.011:
            return
        lots.extend(pieces)
    if abs(sum(f['amount'] for f in flows) - sum(l[1] for l in lots) - cash) > 0.011:
        return
    day = min(f['date'] for f in flows)
    if any(l[0] < day for l in lots):
        return
    rebuilt = {}
    while day < end:
        active = [l for l in lots if l[0] <= day]
        balance = r2(sum(f['amount'] for f in flows if f['date'] <= day) - sum(l[1] for l in active))
        if balance < 0:
            return
        amounts = []
        for h in holdings:
            units = sum(l[2] for l in active if l[3] is h)
            if units:
                amount = historical_amount({**h, 'units': units}, day, markets)
                if amount is None:
                    return
                amounts.append(amount)
        rebuilt[day] = [day, r2(sum(amounts)), balance]
        day = shift(day, -1)
    for d, row in rebuilt.items():
        rows.setdefault(d, row)


def review():
    """Generate a private weekly snapshot independently of NAV availability."""
    import subprocess
    _, raw = http(SITE + '/api/me/data', headers=auth())
    pack = json.loads(raw)
    data = pack['data']
    now = dt.datetime.now(dt.timezone.utc)
    issue = (now.date() - dt.timedelta(days=(now.weekday() - 5) % 7)).isoformat()
    previous = data.get('weeklyReview') or {}
    payload = {key: data[key] for key in ('asOf', 'accounts', 'holdings')}
    result = subprocess.run(['node', 'scripts/weekly-review.mjs'], cwd=ROOT, check=True,
                            input=json.dumps(payload).encode(), capture_output=True, timeout=30)
    report = json.loads(result.stdout)
    if report['issue'] != issue or len(report['items']) != 7:
        raise RuntimeError('周报日期或类别异常')
    if previous.get('schema') == 5 and previous.get('issue') == issue and previous.get('items') == report['items']:
        print('本周行情暂无补充。')
        return
    data['weeklyReview'] = report
    headers = {**auth(), 'content-type': 'application/json', 'if-match': f'"{pack["id"]}"'}
    status, _ = http(SITE + '/api/me/data', 'PUT', json.dumps(data, ensure_ascii=False).encode(), headers)
    _, saved = http(SITE + '/api/me/data', headers=auth())
    if status != 201 or json.loads(saved)['data'].get('weeklyReview') != report:
        raise RuntimeError('周报读回校验失败')
    print('私人周报已生成并读回核验。')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--in', dest='inp')
    ap.add_argument('--out')
    ap.add_argument('--quiet', action='store_true', help='只输出任务状态，不输出持仓、产品、金额或异常详情')
    ap.add_argument('--review', action='store_true')
    a = ap.parse_args()
    try:
        if a.review:
            review()
        else:
            update(a)
    except Exception as error:
        if isinstance(error, RuntimeError) and str(error).startswith(('短期身份与预设范围不符：', 'GitHub 身份签发失败（HTTP ')):
            sys.exit(str(error))
        if not a.quiet:
            raise
        detail = getattr(error, 'code', None)
        host = urlparse(getattr(error, 'url', '') or '').hostname
        phase = '私人页面' if host == 'xinran.wiki' else '公开净值源' if host == 'fund.eastmoney.com' else None
        sys.exit(f'私人估值更新失败（{type(error).__name__}' + (f'，HTTP {detail}' if detail else '') + (f'，{phase}' if phase else '') + '）')


def update(a):
    snapshot_id = None
    archive = []
    if a.inp:
        with open(a.inp, encoding='utf-8') as f:
            data = json.load(f)
    else:
        _, raw = http(SITE + '/api/me/data?history=positions', headers=auth())
        pack = json.loads(raw)
        archive = pack.get('archive', [])
        data, snapshot_id = pack['data'], pack.get('id')
        if not data or not snapshot_id:
            raise RuntimeError('没有可重估的私人快照')
    baseline = {k: v for k, v in data.items() if k != 'source'}
    # 比较深拷贝，重估会原位更新账户和持仓。
    baseline = deepcopy(baseline)
    before = {k: r2(sum(h['amount'] for h in data['holdings'] if h['account'] == k) + v.get('cash', 0)) for k, v in data['accounts'].items()}
    with open(os.path.join(ROOT, 'src/data/markets.json'), encoding='utf-8') as f:
        markets = json.load(f)
    for item in markets['series'].values():
        item['points'] = [p for p in item['points'] if p[0]<=CLOSE_DAY]
    # Only require the most recent completed UTC candle at the market snapshot.
    fetched = dt.datetime.fromisoformat(markets['updatedAt'].replace('Z','+00:00'))
    last_utc = (fetched.astimezone(dt.timezone.utc).date()-dt.timedelta(days=1)).isoformat()
    required = min(CLOSE_DAY,last_utc)
    if (fetched.astimezone(TZ).date()-dt.timedelta(days=1)).isoformat()<CLOSE_DAY:
        raise RuntimeError('行情快照未更新')
    if markets['series']['btc']['points'][-1][0] < required:
        raise RuntimeError('等待完整 BTC 日线')
    archive = [s for s in archive if s['asOf']<=CLOSE_DAY]
    if data['asOf']<=CLOSE_DAY:
        archive.append(deepcopy(data))
    totals, total, notes = revalue(data, markets)
    audit = {'days': {}, 'trades': []}
    problems = rebuild_history(data, archive, markets, audit)
    from attribution import attribute
    data['attribution'] = attribute(data, audit)
    for k in totals:
        rows = data['accountDaily'][k]
        if not rows or rows[-1][0] != data['asOf'] or r2(sum(rows[-1][1:])) != totals[k]:
            raise RuntimeError('末日持仓与账户总值对账失败')
        chg = totals[k] / before[k] - 1 if before[k] else 0
        if abs(chg) > 0.15:
            raise RuntimeError('账户变动超过 15%，保留上一份快照，等待复核')
        if not a.quiet:
            print(f"{data['accounts'][k]['name']}：{before[k]:,.2f} → {totals[k]:,.2f}（{chg:+.2%}）")
    if not a.quiet:
        for n in notes:
            print(' ·', n)
        print(f"截至 {data['asOf']}，两个账户合计 {total:,.2f}")
    complete = True
    for key in totals:
        dates = {r[0] for r in data['accountDaily'][key]}
        starts = [f['date'] for f in data['flows'] if f.get('account') == key]
        starts.extend(trading_date(t['date']) for t in data['accounts'][key].get('trades', []) if not invalid_order(t) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', t.get('date', '')))
        starts.extend(l[0] for h in data['holdings'] if h['account'] == key for l in h.get('buys', []))
        start = min(starts, default=data['asOf'])
        days = (dt.date.fromisoformat(data['asOf']) - dt.date.fromisoformat(start)).days + 1
        if sum(start <= d <= data['asOf'] for d in dates) != days:
            complete = False
    print('FULL_HISTORY_OK' if complete else 'FULL_HISTORY_INCOMPLETE ' + ','.join(sorted(problems)))
    if not complete:
        for key in totals:
            issues = data.get('historyDiagnostics', {}).get(key, [])
            if issues:
                print('Coverage checks for ' + key + ': ' + ','.join(sorted({entry[0] for entry in issues})))
    # Validate private data in the authorized runner. Never log balances or returns.
    import math
    books = [{d: round((v+c)*100) for d,v,c in data['accountDaily'][k]} for k in totals]
    flows = {}
    for f in data['flows']:
        if f.get('account') in totals and f['date'] <= data['asOf']:
            flows[f['date']] = flows.get(f['date'], 0) + round(f['amount']*100)
    dates = sorted(set().union(*books))
    contributions = sum(flows.values())
    income = round(total*100) - contributions
    reported = sum(round(h['pnl']*100) for h in data['holdings'] if h['account'] in totals)
    reported += sum(round(x.get('pnl',0)*100) for k in totals for x in data['accounts'][k].get('extra', []))
    years, index, previous, movement = {}, 1., None, 0
    valid = complete and set(flows).issubset(dates)
    for d in dates:
        value = sum(b.get(d,0) for b in books)
        gain = value - (previous or 0) - flows.get(d,0)
        movement += gain
        base = previous if previous and previous > 0 else flows.get(d,0)
        if base>0:
            if not previous and abs(gain)>2:
                print('LEDGER_OPENING_PNL_INCLUDED')
            factor = 1 + gain / base
            valid &= math.isfinite(factor) and factor > 0
            index *= factor
            years[d[:4]] = years.get(d[:4],1.) * factor
        elif abs(gain) > 2:
            valid = False
        previous = value
    import subprocess
    # Compare the exact browser code against an independent integer-cent ledger.
    js = '''import {dailyLedger} from "./src/scripts/daily-ledger.mjs";
import fs from "node:fs";
import {pageAllocation,keyFor} from './src/scripts/me-allocation.mjs';
const data=JSON.parse(fs.readFileSync(0,'utf8'));
const {series}=dailyLedger(data);
const {classes,total}=pageAllocation(data);
const split=Math.abs(classes.reduce((s,c)=>s+c.amt,0)-total)<.005 &&
  classes.every(c=>Math.abs(c.amt-c.holdings.reduce((s,h)=>s+h.amount,0))<.005);
const weekly=classes.every(c=>c.amt<=0||Number.isFinite(c.w1)) &&
  data.holdings.every(h=>h.amount<=0||Number.isFinite(data.attribution.funds[keyFor(h)]?.w1));
console.log(JSON.stringify([split,weekly,series.map(p=>[p.date,p.v,p.r,p.cum])]));'''
    split_ok, weekly_ok, live_series = json.loads(subprocess.run(['node','--input-type=module','-e',js],
        cwd=ROOT, input=json.dumps(data).encode(), capture_output=True, check=True, timeout=25).stdout)
    running = 1.
    browser_ok = len(live_series)==len(dates)
    for day_row,d in zip(live_series,dates):
        close = sum(b.get(d,0) for b in books)
        running *= (1+day_row[2])
        browser_ok &= day_row[0]==d and abs(day_row[1]*100-close)<.02 and abs(running-1-day_row[3]/100)<1e-8
    checks = {
        'SPLIT': split_ok, 'WEEK': weekly_ok,
        'PAGE': browser_ok and abs(running-index)<1e-7,
        'NAV': previous == round(total*100),
        'FLOWS': abs(income - reported) <= 2 and movement == income,
        'HOLDINGS': all(abs(h['amount']-h['cost']-h['pnl'])<.021 for h in data['holdings'] if h.get('cost') is not None),
        'TWR': valid and abs(math.prod(years.values())-index)<1e-8,
        'ATTRIBUTION': data['attribution'].get('status') == 'OK',
        'BENCHMARK': bool(data['attribution'].get('benchmark')) and data['attribution']['benchmark'][0][0]<=dates[0]
    }
    print("LEDGER_CHECK " + " ".join(k+('=OK' if ok else '=CHECK') for k,ok in checks.items()))
    if not all(checks.values()):
        raise RuntimeError('账户核验未通过')
    if a.out:
        with open(a.out, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
    if a.dry_run or a.inp:
        return
    if any(date == data['asOf'] for date, _ in data.get('daily', [])) and baseline == {k: v for k, v in data.items() if k != 'source'}:
        print('暂无新估值，保留当前快照。')
        return
    st, raw = http(SITE + '/api/me/data', 'PUT', json.dumps(data, ensure_ascii=False).encode(),
                   {**auth(), 'content-type': 'application/json', 'if-match': f'"{snapshot_id}"'})
    uploaded = json.loads(raw)
    if st != 201 or uploaded.get('asOf') != data['asOf']:
        raise RuntimeError('上传结果未得到确认')
    _, raw = http(SITE + '/api/me/data', headers=auth())
    observed = json.loads(raw)
    if observed.get('id') == uploaded.get('id'):
        live = observed['data']
        if live.get('attribution') != data.get('attribution') or live['asOf'] != data['asOf'] or live['holdings'] != data['holdings'] or live['accounts'] != data['accounts'] or live.get('accountDaily') != data['accountDaily']:
            raise RuntimeError('线上快照读回不一致')
    elif not (observed.get('id') and observed['id'] > uploaded['id']):
        raise RuntimeError('线上快照未读回')
    if a.quiet:
        cutoff = shift(data['asOf'], 29)
        complete = all(sum(row[0] >= cutoff for row in data['accountDaily'][k]) == 30 for k in totals)
        print('近30天逐日覆盖完整。' if complete else '近30天存在无法从已有账本核实的日期。')
    print('私人估值更新成功。' if a.quiet else f"已上传 {data['asOf']} 快照。")


if __name__ == '__main__':
    main()
