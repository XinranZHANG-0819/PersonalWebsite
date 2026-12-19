import {api,el,list,link,dateOf} from './posts.js';
import {render} from './post-markdown.js';
const $=id=>document.getElementById(id);
let items=[],current=null,dirty=false,busy=false;
const status=text=>$('status').textContent=text;
const discard=()=>!busy&&(!dirty||confirm('放弃未保存的修改？'));
const showPreview=on=>{
  $('edit').hidden=on;
  $('rendered').hidden=!on;
  $('preview').textContent=on?'编辑':'预览';
  $('preview').setAttribute('aria-pressed',String(on));
  if(on){
    $('heading').textContent=$('title').value;
    render($('output'),$('body').value);
  }
};
function refresh(){
  $('count').textContent=$('body').value.length+' 字';
  $('save').textContent=$('visibility').value==='public'?(current?.visibility==='public'?'更新发布':'公开发布'):(current?.visibility==='public'?'转为私密':'私密保存');
  $('delete').hidden=!current;
  $('open').hidden=current?.visibility!=='public';
  if(!$('open').hidden) $('open').href=link(current);
}
function draw(){
  const q=$('find').value.trim().toLowerCase();
  $('entries').replaceChildren();
  $('categories').replaceChildren(...[...new Set(items.map(p=>p.category))].map(t=>new Option(t,t)));
  for(const p of items){
    if(![p.title,p.category,...p.tags,p.body].join(' ').toLowerCase().includes(q)) continue;
    const b=el('button',p.id===current?.id?'active':'',p.title);
    b.append(el('small','',[p.visibility==='public'?'公开':'私密',p.category,dateOf(p)].join(' · ')));
    b.onclick=()=>{if(discard()){select(p);$('workspace').scrollIntoView()}};
    $('entries').append(b);
  }
  if(!$('entries').childElementCount) $('entries').textContent=q?'没有匹配的文章':'保存后，文章会显示在这里。';
}
function select(p){
  current=p;dirty=false;
  for(const key of ['title','category','body']) $(key).value=p?.[key]||'';
  $('keywords').value=p?.tags.join('，')||'';
  $('visibility').value=p?.visibility||'private';
  showPreview(false);refresh();draw();
  status(p?(p.visibility==='public'?'已公开':'仅自己可见'):'Ctrl / ⌘ + S 保存');
}
function error(e){
  if(e.status===401){$('login').hidden=false;$('workspace').hidden=true}
  ( $('login').hidden ? $('status') : $('error') ).textContent=e.message;
}
async function enter(){
  try{
    items=await list(true);
    $('login').hidden=true;$('workspace').hidden=false;
    if(!dirty) select(null);else draw();
  }catch(e){$('login').hidden=false;error(e)}
}
$('login').onsubmit=async e=>{
  e.preventDefault();
  try{
    await api('','POST',{password:$('password').value},'/api/me/login');
    $('password').value='';await enter();
  }catch(e){error(e)}
};
$('leave').onclick=async()=>{
  if(!discard())return;
  try{await api('','DELETE',undefined,'/api/me/login');location.replace('/blog/')}catch(e){error(e)}
};
$('new').onclick=()=>{if(discard()){select(null);$('title').focus()}};
$('preview').onclick=()=>showPreview(!$('edit').hidden);
$('find').oninput=draw;
function changed(){dirty=true;status('尚未保存');refresh()}
$('edit').oninput=changed;
$('visibility').onchange=changed;
for(const b of document.querySelectorAll('[data-wrap]')) b.onclick=()=>{
  const a=$('body'),code=b.dataset.wrap==='CODE';
  const prefix=code?'\n```\n':b.dataset.wrap,suffix=code?'\n```\n':b.dataset.end||'';
  const start=a.selectionStart,selected=a.value.slice(start,a.selectionEnd);
  a.setRangeText(prefix+selected+suffix);
  a.focus();a.setSelectionRange(start+prefix.length,start+prefix.length+selected.length);changed();
};
async function save(remove=false){
  if(busy||$('workspace').hidden)return;
  const visibility=$('visibility').value;
  if(remove?!confirm('永久删除这篇文章？'):visibility==='public'&&current?.visibility!=='public'&&!confirm('公开后，任何访客都可以阅读这篇文章。确认发布？'))return;
  const payload={id:current?.id,version:current?.version,title:$('title').value,category:$('category').value,
    tags:$('keywords').value.split(/[,，、]/).map(t=>t.trim()).filter(Boolean),body:$('body').value,visibility};
  busy=true;$('workspace').inert=true;status('正在保存…');
  try{
    const p=await api('',remove?'DELETE':current?'PUT':'POST',payload);
    items=items.filter(item=>item.id!==current?.id);
    if(!remove)items.unshift(p);
    $('find').value='';select(remove?null:p);
    try {localStorage.setItem('posts-changed',String(Date.now()))} catch {}
    status(remove?'已删除':visibility==='public'?'已公开发布 · 首页显示最近 5 篇':'已保存 · 仅自己可见');
  }catch(e){error(e)}finally{busy=false;$('workspace').inert=false}
}
$('save').onclick=()=>save();
$('delete').onclick=()=>save(true);
window.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();save()}});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=true}});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
enter();
