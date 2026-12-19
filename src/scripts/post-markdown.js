import {marked} from 'marked';
import DOMPurify from 'dompurify';

export function render(target,body){
  const html=marked.parse(body,{async:false,gfm:true});
  const fragment=DOMPurify.sanitize(html,{
    RETURN_DOM_FRAGMENT:true,
    ALLOWED_TAGS:'p br hr h1 h2 h3 h4 h5 h6 strong em b i del s a img table thead tbody tr th td pre code ol ul li blockquote sup sub details summary'.split(' '),
    ALLOWED_ATTR:['href','src','alt','title','start','align'],
    ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false
  });
  for(const img of fragment.querySelectorAll('img')) img.referrerPolicy='no-referrer';
  target.replaceChildren(fragment);
}
