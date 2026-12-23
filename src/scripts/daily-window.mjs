// Preserve every ledger close, including intra-month peaks and troughs.
export function dailyWindow(data,from,to){
  if(!from||!to||to<=from)return [];
  const i=data.findLastIndex(([d])=>d<=from);
  if(i<0||Date.parse(from)-Date.parse(data[i][0])>10*86400000)return [];
  const base=data[i][1], out=[];
  let peak=base;
  for(let j=i;j<data.length&&data[j][0]<=to;j++){
    const [date,nav]=data[j];
    peak=Math.max(peak,nav);
    out.push({date,plot:j===i?from:date,ret:100*(nav/base-1),dd:100*(nav/peak-1)});
  }
  return out.length>=2?out:[];
}
