// Include public titles in the first response, even when client scripts are unavailable.
const escape = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;')
  .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

export async function feed({request,env,next},kind) {
  const page=await next();
  if(page.status!==200 || !env.DB) return page;
  const headers=new Headers(page.headers);
  for(const h of ['etag','content-length','content-encoding','last-modified']) headers.delete(h);
  headers.set('Cache-Control','private, no-store');
  let html=await page.text();
  try {
    const {results}=await env.DB.prepare(
      "SELECT id,title,created FROM blog_posts WHERE visibility='public' ORDER BY created DESC,id LIMIT ?"
    ).bind(kind==='home'?5:kind==='rss'?20:100).all();
    const rows=results.map(p=>{
      const href='/blog/read/?id='+encodeURIComponent(p.id);
      const title=escape(p.title);
      if(kind==='rss') {
        const url=escape(new URL(href,request.url).href);
        return '<item><title>'+title+'</title><link>'+url+'</link><guid>'+url+'</guid><pubDate>'+new Date(p.created).toUTCString()+'</pubDate></item>';
      }
      const date=new Date(Date.parse(p.created)+28800000).toISOString().slice(0,10);
      return '<a data-online class="post-row" href="'+escape(href)+'"><span class="t">'+title+'</span><time class="d" datetime="'+date+'">'+date+'</time></a>';
    }).join('');
    if(kind==='rss') html=html.replace(/<item>|<\/channel>/,tag=>rows+tag);
    else html=html.replace(kind==='home'?/<div id="latest-posts"[^>]*>/ : /<div id="archive"[^>]*>/,tag=>tag+rows);
  } catch { console.warn('Public feed unavailable, serving static content'); }
  return new Response(html,{headers});
}
