import {renderArticle,escapeHTML as esc} from './markdown.js'
export {richText} from './markdown.js'

const paths={
  back:'M15 5l-7 7 7 7',more:'M4 12h.4m7.4 0h.4m7.4 0h.4',
  send:'M4 19c1-7 4-10 10-10V5l7 7-7 7v-4c-5 0-7 1-10 4Z',
  reply:'M21 11c0 6-6 9-12 8l-5 2 1-5C0 10 5 3 12 3c5 0 9 3 9 8Z',
  heart:'M12 21 4 13C-3 5 7 0 12 7c5-7 15-2 8 6Z',
  mark:'M6 3h12v18l-6-4-6 4Z',star:'M12 2l3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1Z',
  repost:'M2 9l4-4 4 4M6 5v11q0 3 3 3h5M22 15l-4 4-4-4m4 4V8q0-3-3-3h-5',
  like:'M3 10h4v11H3zM7 11c4-3 5-6 5-9 4 0 3 5 2 7h5q3 0 2 4l-2 7H7'
}
const icon=k=>`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${k==='more'?3:1.65}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
export const phone=`<div class="phone-stage">
  <div class="device"><div class="phone-screen">
    <div class="phone-status"><b>9:41</b><i></i>
      <svg width="71" height="15" viewBox="0 0 71 15"><path d="M1 13V9h3v4zm5 0V7h3v6zm5 0V4h3v9zm5 0V1h3v12zM25 5Q34-3 43 5l-2 2Q34 1 27 7zm3 3q6-5 12 0l-2 2q-4-3-8 0zm3 3q3-3 6 0l-3 3z"/><rect x="48" y="2" width="20" height="11" rx="3" stroke="currentColor" fill="none"/><rect x="50" y="4" width="16" height="7" rx="1.5"/><path d="M70 6v3" stroke="currentColor" stroke-width="2"/></svg>
    </div>
    <div class="phone-nav"></div>
    <div class="phone-scroll" tabindex="0" aria-label="手机正文预览"></div>
    <div class="phone-bar"></div><div class="home-line"></div>
  </div></div></div>`
const bars={
  wechat:[['like','点赞'],['heart','在看'],['star','收藏'],['send','转发']],
  xiaohongshu:[['heart','赞'],['star','收藏'],['reply','评论']],
  douyin:[['heart','赞'],['reply','评'],['star','藏'],['send','转']],
  zhihu:[['star','收藏'],['heart','喜欢'],['reply','评论']],
  x_youtube:[['reply','回复'],['repost','转发'],['heart','点赞'],['mark','书签']]
}
function gallery(images,view){
  if(!images.length)return ''
  const count=images.length
  view.page=Math.min(view.page,count-1)
  const {src,alt}=images[view.page]
  const dots=images.map((_,i)=>`<button type="button" aria-label="第 ${i+1} 张" data-act="slide" data-id="${i}" aria-pressed="${i===view.page}"></button>`).join('')
  const arrow=(inc,label)=>`<button type="button" aria-label="${label}" data-act="slide" data-id="${(view.page+count+inc)%count}" class="slide-arrow">${icon('back')}</button>`
  return `<div class="note-gallery ${view.landscape?'landscape':''}">
    ${src?`<img src="${esc(src)}" alt="${esc(alt)}" draggable="false">`:'填写图片目录后预览配图'}
    <span>${view.page+1}/${count}</span>
    ${count>1?arrow(-1,'上一张')+arrow(1,'下一张'):''}
    <button type="button" data-act="aspect" title="切换横竖比例">${view.landscape?'4:3':'3:4'} ⇄</button>
    </div>${count>1?`<div class="note-dots">${dots}</div>`:''}`
}
// Keep unchanged blocks (especially decoded screenshots) in place on each keystroke.
function reconcile(container,html){
  const template=document.createElement('template')
  template.innerHTML=html
  function patch(node,next){
    if(node.isEqualNode(next))return
    if(node.nodeType!==1||node.tagName!==next.tagName||!node.cloneNode().isEqualNode(next.cloneNode())){
      node.replaceWith(next)
      return
    }
    children(node,next)
  }
  function children(node,next){
    const nodes=[...next.childNodes]
    nodes.forEach((child,i)=>node.childNodes[i]?patch(node.childNodes[i],child):node.append(child))
    while(node.childNodes.length>nodes.length)node.lastChild.remove()
  }
  children(container,template.content)
}
export function phoneContent(data,view){
  const {mode,size}=view
  const note=mode==='xiaohongshu',tweet=mode==='x_youtube',dy=mode==='douyin',zh=mode==='zhihu'
  const author=data.author.trim()||data.account
  const avatar=`<span class="phone-avatar">${esc([...author][0])}</span>`
  const byline=tweet?`<div class="tweet-user">${avatar}<div><b>${esc(author)} <i>✓</i></b><small>@${esc(data.slug||'MediaDock')}</small></div>${icon('more')}</div>`
    :zh?`<div class="zh-user">${avatar}<div><b>${esc(author)}</b><small>${esc(data.account)} · ${data.date}</small></div><span>+ 关注</span></div>`
    :dy?`<div class="dy-author"><b>@${esc(author)}</b><small>· ${data.date}</small></div>`
    :note?'':`<div class="wx-meta">${data.author&&author!==data.account?esc(author):''} <span>${esc(data.account)}</span> ${data.date}</div>`
  const {html,images}=renderArticle(data.body,{assetDir:data.folder,gallery:note||dy,size,title:data.title.trim()})
  const tags=data.tags.split(/[#＃,\s，、]+/).filter(Boolean).map(t=>'#'+esc(t)).join('  ')
  const top=note?`${avatar}<b>${esc(author)}</b><span>关注</span>${icon('send')}`
    :dy?`<b>抖音 · 图文预览</b>${icon('more')}`
    :zh?`<b>知乎专栏</b>${icon('more')}`
    :`<b>${tweet?'帖子':'公众号'}</b>${icon('more')}`
  const bar=bars[mode].map(([k,v])=>`<span>${icon(k)}${v}</span>`).join('')
  const dyRail=dy?`<div class="dy-rail"><div class="dy-av">${avatar}<i>+</i></div>${bars.douyin.map(([k,v])=>`<span>${icon(k)}<small>${v}</small></span>`).join('')}</div>`:''
  const dyVisual=dy?`<div class="dy-hero">${gallery(images,view)||'<div class="note-gallery">暂无封面/配图，可在正文插入图片</div>'}${dyRail}</div>`:''
  const content=(note?gallery(images,view):'')+dyVisual+`<div class="phone-paper">
    ${tweet?byline:''}<div class="phone-title">${esc(data.title)||'未命名文章'}</div>${tweet?'':byline}
    ${data.subtitle?`<div class="phone-summary">${esc(data.subtitle)}</div>`:''}
    ${html}<div class="phone-tags">${tags}</div>${tweet||note?`<small>${data.date}</small>`:''}
  </div>`
  const barHtml=note?`<em>说点什么…</em>${bar}`
    :dy?`<em>善语结善缘，发条弹幕评论…</em>${bar}`
    :zh?`<b class="zh-vote">▲ 赞同 128</b>${bar}`
    :bar
  return {content,nav:icon('back')+top,bar:barHtml,count:images.length}
}
export function paint(screen,data,view){
  const result=phoneContent(data,view)
  screen.className='phone-screen '+view.mode
  screen.parentElement.style.setProperty('--width',view.width+'px')
  screen.style.setProperty('--size',view.size+'px')
  reconcile(screen.querySelector('.phone-nav'),result.nav)
  reconcile(screen.querySelector('.phone-bar'),result.bar)
  reconcile(screen.querySelector('.phone-scroll'),result.content)
  return result.count
}
