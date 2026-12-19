export async function api(query='',method='GET',data,endpoint='/api/me/posts'){
  const r=await fetch(endpoint+query,{method,cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const value=await r.json().catch(()=>null);
  if(!r.ok||!value) throw Object.assign(new Error(value?.error||'加载失败，请稍后重试'),{status:r.status});
  return value;
}
export async function list(mine=false){
  const rows=[];
  for(let offset=0;;offset+=20){
    const page=await api('?'+(mine?'mine=1&':'')+'offset='+offset);
    rows.push(...page.posts);
    if(!page.more) return rows;
  }
}
export const dateOf=p=>new Date(Date.parse(p.created)+28800000).toISOString().slice(0,10);
export const link=p=>'/blog/read/?id='+encodeURIComponent(p.id);
export function el(tag,cls='',text=''){
  const node=document.createElement(tag);
  node.className=cls;node.textContent=text;
  return node;
}
export function postLink(p){
  const a=el('a','post-row');
  a.href=p.href||link(p);
  const date=p.date||dateOf(p);
  const time=el('time','d',date);time.dateTime=date;
  a.append(el('span','t',p.title),time);
  return a;
}

// Refresh an open archive after publishing in another tab or returning from the editor.
export function watchPosts(refresh) {
  let pending=false,again=false;
  async function sync(){
    if(pending){again=true;return}
    pending=true;
    try{await refresh()}finally{
      pending=false;
      if(again){again=false;sync()}
    }
  }
  window.addEventListener('storage',e=>{if(e.key==='posts-changed')sync()});
  window.addEventListener('pageshow',e=>{if(e.persisted)sync()});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
  sync();
}
