import {hasSession, privJson} from '../../_lib/me.js';

const reply = (error,status=400) => privJson({error},status);
const fields = 'id,title,category,tags,visibility,created,updated,version';
const decode = row => ({...row,tags:JSON.parse(row.tags)});

export async function onRequest({request,env}) {
  const url = new URL(request.url);
  const q = url.searchParams;
  const write = request.method !== 'GET';
  const mine = write || q.has('mine');
  if (mine && !await hasSession(request,env)) return reply('请使用私人页口令登录',401);
  if (write && (request.headers.get('Origin') !== url.origin ||
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')) return reply('请求来源无效',403);
  const db=env.DB;
  await db.prepare(`CREATE TABLE IF NOT EXISTS blog_posts (
    id TEXT PRIMARY KEY,title TEXT NOT NULL,category TEXT NOT NULL,tags TEXT NOT NULL,
    body TEXT NOT NULL,visibility TEXT NOT NULL DEFAULT 'private',
    created TEXT NOT NULL,updated TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1
  )`).run();
  if (!write) {
    const filter = mine ? '1=1' : "visibility='public'";
    if(q.has('id')){
      const row=await db.prepare('SELECT '+fields+',body FROM blog_posts WHERE id=? AND '+filter).bind(q.get('id')).first();
      return row ? privJson(decode(row)) : reply('文章不存在或未公开',404);
    }
    const limit=q.has('recent')?5:20;
    const cols=q.has('recent')?'id,title,created,tags':fields+',body';
    const {results}=await db.prepare('SELECT '+cols+' FROM blog_posts WHERE '+filter+
      ' ORDER BY '+(mine?'updated':'created')+' DESC,id LIMIT ? OFFSET ?')
      .bind(limit,Math.max(0,parseInt(q.get('offset'),10)||0)).all();
    return privJson({posts:results.map(decode),more:results.length===limit});
  }
  if(!['POST','PUT','DELETE'].includes(request.method)) return reply('不支持此操作',405);
  const data=await request.json().catch(()=>null);
  if(!data || typeof data!=='object') return reply('格式错误');
  const {id,version,visibility,category,title,tags,body}=data;
  const fresh=request.method==='POST';
  if(!fresh && (typeof id!=='string'||!Number.isInteger(version))) return reply('缺少文章版本');
  const conflict=()=>reply('文章已被修改或删除，请复制当前内容再刷新。',409);
  if(request.method==='DELETE'){
    const res=await db.prepare('DELETE FROM blog_posts WHERE id=? AND version=?').bind(id,version).run();
    return res.meta.changes ? privJson({ok:true}) : conflict();
  }
  if(!['public','private'].includes(visibility) || typeof title!=='string'|| !title.trim() || title.length>150 ||
    typeof category!=='string'||category.length>40 || !Array.isArray(tags)||tags.length>15 ||
    tags.some(t=>typeof t!=='string'||!t.trim()||t.length>32) ||
    typeof body!=='string'||!body.trim()||new TextEncoder().encode(body).length>204800)
    return reply('请填写标题和正文。正文最多 200 KB，关键词最多 15 个，每个不超过 32 字。');
  const now=new Date().toISOString();
  const values=[title.trim(),category.trim()||'未分类',JSON.stringify([...new Set(tags.map(t=>t.trim()))]),body,visibility,now];
  const row=fresh
    ? await db.prepare('INSERT INTO blog_posts(title,category,tags,body,visibility,updated,id,created) VALUES(?,?,?,?,?,?,?,?) RETURNING '+fields+',body').bind(...values,crypto.randomUUID(),now).first()
    : await db.prepare('UPDATE blog_posts SET title=?,category=?,tags=?,body=?,visibility=?,updated=?,version=version+1 WHERE id=? AND version=? RETURNING '+fields+',body').bind(...values,id,version).first();
  return row ? privJson(decode(row)) : conflict();
}
