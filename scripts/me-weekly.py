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
import argparse, datetime as dt, json, os, re, ssl, sys, urllib.request
from copy import deepcopy
from base64 import urlsafe_b64decode
from functools import cache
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


_nav = {}
def nav(code):
    """天天基金的净值历史：[(日期, 单位净值), ...]，按日期升序。"""
    if code not in _nav:
        _, raw = http(f'https://fund.eastmoney.com/pingzhongdata/{code}.js', headers={'Referer': 'https://fund.eastmoney.com/'})
        m = re.search(r'Data_netWorthTrend\s*=\s*(\[.*?\]);', raw.decode('utf-8', 'ignore'), re.S)
        if not m:
            raise RuntimeError(f'{code}: 拿不到净值')
        _nav[code] = sorted((dt.datetime.fromtimestamp(x['x'] / 1000, TZ).strftime('%Y-%m-%d'), float(x['y'])) for x in json.loads(m.group(1)) if float(x['y']) > 0)
        if not _nav[code]:
            raise RuntimeError('没有可用基金净值')
    return _nav[code]


def on(series, day):
    best = None
    for d, v in series:
        if d <= day:
            best = (d, v)
        else:
            break
    return best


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
            if h.get('navDate', '') > price[-1][0]:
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
            if h.get('navDate', '') > d:
                continue
            h['amount'] = r2(h['units'] * v)
            h['navDate'] = d
            proxy_return = month_return(h)
        elif proxy.get('type') == 'ndx×usdcny':
            ndx, fx = series['ndx']['points'], series['usdcny']['points']
            anchor_date = proxy['date']
            d = ndx[-1][0]
            if d < anchor_date or d < h.get('navDate', ''):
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
    today = dt.datetime.now(TZ).date().isoformat()
    data['asOf'] = max(data['asOf'], today)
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--in', dest='inp')
    ap.add_argument('--out')
    ap.add_argument('--quiet', action='store_true', help='只输出任务状态，不输出持仓、产品、金额或异常详情')
    a = ap.parse_args()
    try:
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
    if a.inp:
        with open(a.inp, encoding='utf-8') as f:
            data = json.load(f)
    else:
        _, raw = http(SITE + '/api/me/data', headers=auth())
        pack = json.loads(raw)
        data, snapshot_id = pack['data'], pack.get('id')
        if not data or not snapshot_id:
            raise RuntimeError('没有可重估的私人快照')
    baseline = {k: v for k, v in data.items() if k != 'source'}
    # 比较深拷贝，重估会原位更新账户和持仓。
    baseline = deepcopy(baseline)
    before = {k: r2(sum(h['amount'] for h in data['holdings'] if h['account'] == k) + v.get('cash', 0)) for k, v in data['accounts'].items()}
    with open(os.path.join(ROOT, 'src/data/markets.json'), encoding='utf-8') as f:
        markets = json.load(f)
    totals, total, notes = revalue(data, markets)
    for k in totals:
        chg = totals[k] / before[k] - 1 if before[k] else 0
        if abs(chg) > 0.15:
            raise RuntimeError('账户变动超过 15%，保留上一份快照，等待复核')
        if not a.quiet:
            print(f"{data['accounts'][k]['name']}：{before[k]:,.2f} → {totals[k]:,.2f}（{chg:+.2%}）")
    if not a.quiet:
        for n in notes:
            print(' ·', n)
        print(f"截至 {data['asOf']}，两个账户合计 {total:,.2f}")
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
        if live['asOf'] != data['asOf'] or live['holdings'] != data['holdings'] or live['accounts'] != data['accounts']:
            raise RuntimeError('线上快照读回不一致')
    elif not (observed.get('id') and observed['id'] > uploaded['id']):
        raise RuntimeError('线上快照未读回')
    print('私人估值更新成功。' if a.quiet else f"已上传 {data['asOf']} 快照。")


if __name__ == '__main__':
    main()
