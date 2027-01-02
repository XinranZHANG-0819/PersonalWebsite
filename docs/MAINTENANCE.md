# xinran.wiki 维护交接

交接日期为 2026-12-29。交接基线为 [812c6e7](https://github.com/XinranZHANG-0819/PersonalWebsite/commit/812c6e72af2170107fb326b1f09619819e710cf3)。以下时间均为北京时间，历史例子不代表当前行情。

## 首次接手

1. 打开 [仓库](https://github.com/XinranZHANG-0819/PersonalWebsite)，核对当前分支、未提交修改和远端最新提交。生产分支 `claude/nifty-einstein-12pt6v` 同时出现在工作流、签名认证和写作配置里。改分支前须逐处核对。
2. 在 [Actions](https://github.com/XinranZHANG-0819/PersonalWebsite/actions) 看最近一次真实定时运行。核对最近交易日、各数据尾日和消费这些数据的部署。只读检查即可，无需修改站点或账户。
3. 优先检查下文的跨年事项。在独立工作目录跑测试，缺少私人权限时报告未验证项。日常开发用 Node 22 和 Python 3.12。

```bash
git status --short --branch
git log -5 --oneline
npm ci
python3 tests/test_csi_pb.py
node --test tests/*.test.mjs
npm run build
npm run dev
```

Astro 开发服务用于前端预览。它不会自动提供生产 Pages Functions、身份校验或 D1。只在隔离副本使用生成示例行情的命令。

## 优先事项与已知边界

- **2026 年末**核对最后交易日五个逻辑账户、次年首个交易日执行顺序和 `theory-year.json` 年末记录。用真实权重决定是否触发，不能沿用研究文章的历史预测。
- **2027-04-01 前**复核 BTC 减半窗口与美股休市日。当前 `scripts/theory-update.mjs` 到该日会停止续算，休市表只覆盖至 2027 年 3 月。同步检查 `src/scripts/strategy.mjs` 的提示、BTC 价格与汇率接入、交易成本及窗口两端的测试。保留停算保护直到输入和规则验证完成。
- **全指 PB 漏日**会阻止分位连续推进。现有行情快照只支持对应交易日。若全部采集都错过且行情已切日，没有通用的历史自动重建能力。见下方恢复步骤。
- 创业板旧历史包含月末采样，新增档案有日值。不要把稀疏历史称为完整日频。核对 `medianRanks` 的六个日历年窗口与月末信号，不能套用全指的固定笔数。
- 基金穿透估算有披露日期。更新 `src/scripts/me-allocation.mjs` 时核对来源与剩余资产归类，避免重复计入或把受限持仓当作可自由卖出。

## 网站与代码

| 位置 | 维护入口 |
|---|---|
| [首页](https://xinran.wiki/) 与 [博客](https://xinran.wiki/blog/) | Astro，`src/pages/index.astro`、`src/pages/blog/`、`src/layouts/`、`src/styles/`。保持植屿 IsleCraft 的现有风格。 |
| 研究文章 | `src/content/blog/<id>.md` 管日期、标题、标签、摘要。匹配的 `src/reports/<id>.html` 经 `src/pages/blog/[id].astro` 读取并在 Shadow DOM 中展示。改正文要查 HTML。 |
| [个人资产](https://xinran.wiki/me/) | `src/pages/me/index.astro`、`src/scripts/me.ts`。行情在 `/me/#market`，`/portfolio/` 跳转至此。已移除 `/markets/`、独立罗盘及首页大盘信息。 |
| 收益、持仓与策略 | `src/scripts/daily-ledger.mjs`、`daily-window.mjs`、`me-allocation.mjs`、`strategy.mjs`。实盘资金流与公开理论组合分开。 |
| 私人账户 | `functions/api/me/`、`functions/_lib/me.js`、Cloudflare D1。GitHub Actions 用 OIDC。核对工作流身份和权限，不能关闭认证排错。 |
| 写作与批注 | `functions/api/admin/blog.js`、`functions/api/annotations.js`、`functions/api/admin/`。发布、管理、读者批注权限分开。 |

研究文章已有 `asset-allocation`、`timing-rules`、`ai-industry-cycle`。新增 HTML 先检查脚本、嵌入资源及隐私，保留原文、图表和可横滑表格。AI 文章已恢复原配色，保留 6G 与本轮应用商业化关联较弱的修订。不要直接用早期源文件覆盖线上修改。

## 自动运行与部署

| 工作流 | 触发与作用 |
|---|---|
| `.github/workflows/csi-pb.yml` | 周一至周五 17:17、22:37 归档。已有日期复用，第二轮用于补采。相关代码 push 触发的是 verify 测试，collect 跳过属正常。 |
| `.github/workflows/update-data.yml` | 每天 06:00 计划运行，按前一日截止和各市场日历抓取、计算、提交。GitHub 可能延迟，以日志实际时间为准。 |
| `.github/workflows/update-me.yml` | 上述行情任务成功后独立执行 `scripts/me-weekly.py --quiet`，每天更新私人估值。重跑会实际写入。 |
| `.github/workflows/deploy.yml` | 生产分支 push、行情成功后或手动触发。检出分支最新版本，构建 dist，直传 Cloudflare Pages，再核验线上日期和路由。 |

行情失败也可能通过 always 步骤提交部分文件，下游部署和估值可能跳过。普通 push 成功不代表私人估值已运行。查看 Actions 的 step、warning、实际数据提交与线上日期。若改动仅涉及文章，勿为验证而运行私账写入。

## 全指 PB 采集和恢复

1. `scripts/csi_pb.py` 通过 AKShare 获取中证全指名单，分批取腾讯行情的总市值和个股 PB。按 **Σ总市值 / Σ(总市值 ÷ 个股 PB)** 计算，保留负净资产。检查重复、缺股、交易日期、收盘时间、数值异常和指数点位；不能用个股 PB 算术平均。
2. `scripts/csi-pb-closes.json` 保存公开汇总。早晨 `scripts/fetch_cn.py` 更新指数收盘，`scripts/research_feed.py` 校验后顺序续算。000985 无理杏仁在线依赖。其他指标有独立数据源，看到理杏仁报错先看代码和指数。
3. `src/data/pb-window.json` 的 wide 保存 1,458 个交易日，分位等于含当日窗口中小于等于当日 PB 的数量除以 1,458。`src/data/strategy-ranks.json` 的 wide 是分位序列。两者尾日一致，日期严格递增，且能对上 `markets.json` 的 sh000985。
4. 漏日先查两轮 collect 和早晨任务。仍能取到同日收盘时可手动运行归档。已经切日则寻找可验证的当日历史记录，核对指数代码、日期、口径和点位。只有经核验的原值可按日期补入 `scripts/close-input.json` 的 wide，记录来源并从首个缺口顺序回放。不能以次日、前值、指数涨跌或插值代填。已写错历史时从错误前的成对窗口与分位重放，单改末行无效。
5. 2026-12-28 的历史补录为 4,805.08 点、PB 1.520、分位 19.89%。12-29 的自算归档为 5,210 只、4,825.99 点、PB 1.522，回放分位 20.58%。该日外部参考为 1.524，自算有舍入和来源差异，临近阈值应复核。例子只用于回归。

只读检查，在仓库根目录运行。允许收盘归档领先早晨页面，境内外市场分别对日。

```bash
python3 - <<'PY'
import json
from pathlib import Path
def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))
book = read('scripts/csi-pb-closes.json')
w = read('src/data/pb-window.json')['wide']
s = read('src/data/strategy-ranks.json')
m = read('src/data/markets.json')['series']
print('archive', max(book), 'PB', w[-1])
for key in ('wide', 'leguCloses', 'temp'):
    print(key, s[key][-1])
for key in ('sh000985', 'sz399006', 'spyTR', 'qqqTR'):
    print(key, m[key]['points'][-1][0])
print('theory', read('src/data/theory.json')[-1][0])
assert len(w) == len(dict(w)) == 1458 and w == sorted(w)
assert w[-1][0] == s['wide'][-1][0]
assert abs(sum(v <= w[-1][1] for _, v in w)*100/1458 - s['wide'][-1][1]) <= .0051
PY
```

## 策略和页面验收

以下为站长已确定的规则。维护时保留状态机，测试用边界值和整段信号序列。页面只给建议，不自动下单。

- V4.1（2026-12-30）研究报告主组合按 A 股、债券、美股、黄金、BTC 配置 35/35/25/0/5（黄金目标 0%），理论组合曲线按 **沪深300（17.5%）与双创50（17.5%）各半**（不含财通 001480、无金）；无币对照方案 35/40/25/0/0。
- **个人资产页 `/me/` 实盘规则（2027-01-01 固化）**：
  - **页面顺序与时间选项**：板块顺序为「收益走势 → 本周交易建议 → 大盘行情 → 大类资产 → 持仓基金」（顶部目录同步）；收益走势与大盘行情均支持「今年来（YTD）」且保持「近一周」默认，大类资产与持仓基金在「近一月」后新增「今年来」列。
  - **A 股与低波红利**：大类资产与交易建议均将 A 股合并为单一分类（目标 35%）；个人实盘目标按 **中证低波红利 8.75%（长期持有、不择时）+ 沪深300 8.75% + 双创50 8.75% + 财通 001480 8.75%** 折算（`personalTarget`），中债底仓按 1∶1∶1 对应三项择时标的。
  - **5% 偏离阈值、现金守恒与锁定期**：交易建议距建议仓位 5% 以内写 `—`（不调整），≥5% 给出具体「买入/卖出 xx 元」；个人养老金持有期锁定 FOF（017386/017317/017381 等）不建议卖出，可卖不足 5% 时写 `—`；全部买入合计严格 ≤ 账户可用现金 + 建议卖出回款（`planTrades`，风险资产优先、债券作蓄水池）。
  - **现金归类与年度再平衡**：基金/FOF 内部穿透现金全部归入债券（含 `scripts/attribution.mjs`），现金栏仅统计账户真实可用现金；年度再平衡直接对照实盘大类持仓与**当前有效目标仓位**（非固定比例），同样排除锁定期份额并遵守资金守恒。
  - **手动记账与历史归因**：`/me/` 顶部工具栏提供「新增记账」（走 `POST /api/me/data` + `if-match` + 防重 `entryId`）；手动记账推进 `asOf` 后，页面保留最近一次有效 `schema=6` 归因（`attribution.date <= asOf`）并合并新流水，次日 06:00 由 `update-me.yml` 自动重算。
- 宽基周五收盘看 000985 六年加权 PB 分位，财通月末看 399006 创业板指中位 PB 分位。均配前一交易日好买温度，收盘确认，下一交易日执行。好买取自 `scripts/howbuy.py`，创业板核对乐咕日值和样本范围。周六、月初、年初随早晨任务显示相应建议；日线变化不等于发出交易指令。
- 低位分位 ≤20%、≤10%、≤5% 分别半仓、满仓、150%。分位 ≤20% 且温度 ≤0℃ 才到 200%。借入只来自对应中债底仓，无中途还债，持有至高位卖点。分位 ≥70% 且温度 ≥70℃ 减至半仓，之后任一回落至 70 以下则清仓。分位 ≥70% 且温度 ≥90℃ 清仓。清仓后锁定到分位 ≤20%。执行优先级及已持仓时的处理见 `signal`、`replay`，缺关键输入不推测持仓。
- 美股按完整月末美元含息 12 个月收益比较 SPY、QQQ。均非正停泊中债，否则空仓买强者；持有时另一方领先严格超过 5 个百分点，或当前转负而对方为正才切换。图上只展示纳斯达克100不影响后台两条收益序列。BTC 按减半前 12 个月至后 18 个月的窗口。债券底仓不择时，黄金目标 0% 不纳入模型。
- 空仓资金转中债新综合，逻辑归属仍在原子账户。借出本金不重复计债息。仅年末检查逻辑权重，任一绝对偏离 ≥10 个百分点才整体重置。日度估值不能变成每日再平衡。
- `scripts/theory_prices.py` 和 `scripts/theory-update.mjs` 负责 V4.1 理论净值（沪深300/双创50各半、去金、取消 35% 还债）。看日志中的 Daily model stopped、缺价、汇率、节假日、交易信号以及 `theory.json` 尾日。工作流允许该步失败后继续。禁止截断净值历史来消除报错。
- 收益走势、回撤、年度均核对实盘、沪深300基准和理论组合。合计盈亏除以净投入与分段时间加权收益可能异号。回归检查申购、赎回、分红、起算日、年末和近七个自然日。不要直接把净入金当收益。
- 交易建议保持交易标的、跟踪指标、建议、现有→建议仓位、买入策略、卖出策略与再平衡行。验收 375、820、1440 像素和深浅色，检查标题下正文宽度、图表解码、表格首列和横滑，避免整页横向溢出。

## 变更与回退

提交前检查 `git diff --stat`、`git diff --check` 和暂存区，只提交本次改动。部署后核对线上页面与 GitHub 日志，保留运行链接。若需撤销代码，用针对性 revert 并保留后续数据提交。私账写入不会随 Git 回滚，先查备份、版本和影响范围，未核实前不要覆盖 D1。

交接基线可参考 [PB 离线测试](https://github.com/XinranZHANG-0819/PersonalWebsite/actions/runs/52498267958)、[实际行情重跑](https://github.com/XinranZHANG-0819/PersonalWebsite/actions/runs/52446596852) 与 [私人估值](https://github.com/XinranZHANG-0819/PersonalWebsite/actions/runs/52496461512)。离线测试成功不代表未来定时触发或外部接口可用。
