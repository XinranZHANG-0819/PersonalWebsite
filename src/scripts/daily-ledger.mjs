const day=d=>Date.parse(d+'T00:00:00Z');
export function dailyLedger(data) {
  const keys = ['invest', 'pension'].filter(k => data.accounts[k]);
  const books = keys.map(k => {
    const book = new Map();
    for (const point of data.accountDaily?.[k] || []) if(point[0]<=data.asOf)book.set(point[0], point);
    const securities = data.holdings.filter((h) => h.account === k).reduce((sum, h) => sum + h.amount, 0);
    book.set(data.asOf, [data.asOf, securities, data.accounts[k].cash || 0]);
    return book;
  });
  const flows = data.flows.filter((f) => keys.includes(f.account)).sort((a, b) => a.date.localeCompare(b.date));
  const starts = keys.map(k => flows.find((f) => f.account === k)?.date);
  const dates = [...new Set(books.flatMap(book => [...book.keys()]))].sort();
  const series = [];
  let previous = '', equity = 0, index = 1, flowIndex = 0;
  for (const date of dates) {
    if (books.some((book, i) => !book.has(date) && !(starts[i] && date < starts[i]))) continue;
    let securities = 0, cash = 0;
    for (const book of books) {
      const mark = book.get(date);
      if (mark) { securities += mark[1]; cash += mark[2]; }
    }
    const value = securities + cash;
    let added = 0, weighted = 0;
    while (flowIndex < flows.length && flows[flowIndex].date <= date) {
      const f = flows[flowIndex++];
      added += f.amount;
      if (previous) {
        weighted += f.amount * (day(date) - day(f.date)) / (day(date) - day(previous));
      }
    }
    // Opening purchases can incur fees before the first closing mark.
    // Subsequent same-day deposits are treated as end-of-day flows.
    const base = equity > 0 ? equity + weighted : added;
    const r = base > 0 ? (value - equity - added) / base : 0;
    index *= 1 + r;
    series.push({date, v: value, cash, r, cum: (index - 1) * 100});
    previous = date;
    equity = value;
  }
  return {keys,flows,series};
}
