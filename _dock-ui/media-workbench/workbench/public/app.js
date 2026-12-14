const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const n=x=>x==null?'—':x.toLocaleString('zh-CN')
const pct=x=>(x*100).toFixed(2)+'%'
const names=['📡 资讯雷达 & 爆款选题','✨ 一鱼多吃内容工坊','🚀 发布排期 & 互动回复','📊 数据分析 & 复盘看板','📱 排版演示']
const colors=['#e43b59','#232f45','#079b64','#1399c7','#8053d7']
const statuses={draft:'草稿',ready:'待发布',in_platform_draft:'平台草稿箱',published:'已发布'}
const tones=['专业干货版','亲切互动版','引导私域版']
const icons={copy:'M9 8h10v12H9z M15 5V3H4v12h2',spark:'M10 3l2.5 7L19 12l-6.5 2L10 21l-2.5-7L1 12l6.5-2z M19 2v6m-3-3h6',chart:'M4 20V4m0 16h17M8 15l4-5 3 2 5-7',radar:'M12 12l8-8M21 10a9 9 0 1 1-7-7M16 10a5 5 0 1 1-6-3',user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',pen:'M3 21l5-1L21 7l-4-4L4 16zM14 6l4 4',down:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'}
const icon=k=>`<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[k]}"/></svg>`
let S,P,K,tab=0,sub=0,focusId,channel,hot,query='',filter='',intent='',kind='',mode=0,replyId,dirty=false,submit,toastTimer,previewTimer,collectInfo='',sessionKey=''
let space=localStorage.getItem('md-space')||'demo'
const btn=(a,label,id='',cls='')=>`<button type="button" data-act="${a}" data-id="${esc(id)}" class="${cls}">${label}</button>`
const row=(a,b='',cls='')=>`<div class="row ${cls}">${a}${b}</div>`
const actions=(...args)=>`<div class="actions">${args.join('')}</div>`
const empty=t=>`<div class="empty">${t}</div>`
const badge=k=>`<span class="badge" style="--c:${colors[K.indexOf(k)]||'#64748b'}">${esc(P[k]||k)}</span>`
const pill=x=>`<span class="pill">${esc(x)}</span>`
const opts=(o,v)=>Object.entries(Array.isArray(o)?Object.fromEntries(o.map(k=>[k,k])):o).map(([k,t])=>`<option value="${esc(k)}" ${k===v?'selected':''}>${esc(t)}</option>`).join('')
const field=(key,label,v='',type='text',extra='required')=>`<label>${label}<input id="${key}" name="${key}" type="${type}" value="${esc(v)}" ${extra}></label>`
const area=(key,label,v='',lines=4,extra='')=>`<label>${label}<textarea id="${key}" name="${key}" rows="${lines}" ${extra}>${esc(v)}</textarea></label>`
const select=(key,label,o,v)=>`<label>${label}<select id="${key}" name="${key}">${opts(o,v)}</select></label>`
const num=(k,l,v=0)=>field(k,l,v,'number','min="0" required')
const grid=(...xs)=>'<div class="formgrid">'+xs.join('')+'</div>'
const table=(head,rows)=>rows.length?`<div class="scroll"><table><thead><tr>${head.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`:empty('这里还没有数据')
function toast(msg){
  clearTimeout(toastTimer)
  const node=$('#toast')
  node.textContent=msg;node.hidden=false
  toastTimer=setTimeout(()=>node.hidden=true,4100)
}
function error(e){
  if($('dialog').open)$('#error').textContent=e.message
  else toast(e.message)
}
async function api(name,b,method=b?'POST':'GET',key=''){
  const r=await fetch('./api/'+name,{method,headers:{'Content-Type':'application/json','X-Space':space,...(key?{Authorization:'Bearer '+key}:{})},body:b?JSON.stringify(b):undefined})
  const result=await r.json()
  if(!r.ok)throw Error(result.error||'请求失败')
  return result
}
async function copy(text){
  await navigator.clipboard.writeText(text)
  toast('已复制到剪贴板')
}
function modal(title,html,fn,action='保存'){
  $('#heading').textContent=title
  $('#modal').innerHTML=html+'<div id="error" role="alert" style="color:#c13349"></div>'+(fn?`<button class="primary">${action}</button>`:'')
  submit=fn
  $('dialog').showModal()
}
$('#modal').onsubmit=async e=>{
  e.preventDefault()
  if(!submit)return
  const b=e.submitter
  try{
    b.disabled=true
    await submit(Object.fromEntries(new FormData(e.target)))
    $('dialog').close()
    await refresh()
  }catch(err){error(err)}finally{b.disabled=false}
}
function shell(){
  $('#stats').innerHTML=[['已采集情报',S.intel.length],['选题库',S.topics.length],['待发草稿',S.drafts.filter(d=>d.status!=='published').length],['近 7 日曝光',S.analytics.week.views]].map(([l,v])=>`<span>${l}<b>${n(v)}</b></span>`).join('')
  $('#account').innerHTML=(S.cleared?pill('正式数据'):btn('space',S.demo?'示例数据 ⇄':'正式数据 ⇄','',S.demo?'demo tiny':'live tiny'))+btn('profile',icon('user')+'账号设置','','tiny')
  $('#nav').innerHTML=names.map((t,i)=>btn('tab',t,i,tab===i?'on':'')).join('')
}
async function refresh(){
  const requested=space
  const state=await api('state')
  if(requested!==space)return
  const changed=!S||S.demo!==state.demo||S.day!==state.day||JSON.stringify(S.profile.platformLinks)!==JSON.stringify(state.profile.platformLinks)
  if(changed){guestVersion++;guest=null;checking=false;guestError=''}
  S=state
  P=S.platforms;K=Object.keys(P)
  if(!K.includes(hot))hot=K[0]
  if(!S.topics.some(t=>t.id===focusId))focusId=S.topics[0]?.id
  draw()
  if(changed&&(!S.demo||tab===3))loadGuest()
}
function draw(){
  clearTimeout(previewTimer)
  shell()
  $('#main').innerHTML=[radar,studio,publishing,analytics,mobileLayout][tab]()
  if(tab===1&&$('#body'))updateBody()
  if(tab===4)mountMobile()
}
const recent=()=>S.topics.slice(0,10)
function radar(){
  const p=S.profile
  return `<div class="layout"><aside class="stack">
  <section class="box profile stack">
    ${row(`<div class="titleline"><div class="avatar">${esc([...p.name][0])}</div><div><small>账号定位</small><h2>${esc(p.name)}</h2></div></div>`,btn('profile','编辑','','link'))}
    <div><b>${esc(p.position)}</b><p class="small">面向 ${esc(p.audience)}</p></div>
    ${actions(...p.keywords.split(/[,，、]/).filter(Boolean).map(pill))}
  </section>
  <section class="box stack">
    ${row('<h2>'+icon('radar')+' 公开情报源</h2>','<span class="pill live">免费采集</span>')}
    <p class="small">科技与 AI 资讯 · Hacker News 热榜</p>
    ${field('query','关键词筛选',query,'search','placeholder="全部资讯，多个词用逗号分隔"')}
    ${btn('collect',icon('down')+'一键抓取免费源','','primary full')}
    <details><summary>自定义 RSS / YouTube / Reddit</summary><div class="fields">${select('sourceType','来源',{rss:'RSS / Atom',youtube:'YouTube',reddit:'Reddit'})}${field('sourceValue','HTTPS 地址 / 频道 ID / 子版名称')}${select('target','归入平台',P,hot)}${btn('custom','采集此来源','','soft')}</div></details>
    ${collectInfo?'<p class="small">'+esc(collectInfo)+'</p>':''}
    <hr>${row('<b>Monid <small>可选接入</small></b>',btn('monid','余额与预估 →','','link'))}
  </section>
  <section class="box stack"><h2>素材录入</h2>${btn('intel','＋ 手动录入爆款','','soft full')}${actions(btn('importIntel','批量导入'),btn('bench','＋ 对标账号'),btn('voice','＋ 评论声音'))}</section>
  </aside>
  <section class="stack">
  ${row('<h1>精选选题 <span class="pill">'+recent().length+' 条</span></h1>',actions(btn('topicsCopy',icon('copy')+'复制 Markdown'),btn('deep','Gemini 深度蒸馏'),btn('distill',icon('spark')+'蒸馏 10 条选题','','primary')))}
  ${recent().length?'<div class="cards">'+recent().map((t,i)=>`<article>
    ${row(actions(badge(t.platform),pill(t.format)),`<span class="num">${String(i+1).padStart(2,'0')}</span>`)}
    <h3>${esc(t.title)}</h3>
    <div class="evidence">${icon('chart')}<span>${esc(t.evidence)}</span></div>
    ${row(btn('copyTopic',icon('copy')+'复制',t.id,'link'),btn('enter','🚀 送入一鱼多吃工坊',t.id,'soft'),'cardfoot')}
  </article>`).join('')+'</div>':empty('先抓取公开资讯或录入爆款，再蒸馏选题。')}
  </section></div>
  <div class="stack spaced" id="heat">${signals()}</div>`
}
function signals(){
  const list=S.intel.filter(r=>r.platform===hot)
  return `<h1>平台热度</h1><div class="heat">${K.map((k,i)=>{
    const rows=S.intel.filter(r=>r.platform===k),values=rows.slice(0,18).reverse().map(r=>r.views||r.engagement)
    return `<button data-act="hot" data-id="${k}" class="${hot===k?'active':''}" style="--c:${colors[i]}">${row(badge(k),'<b>'+rows.length+' 条</b>')}<svg viewBox="0 0 180 48" preserveAspectRatio="none">${values.map((v,j)=>{const h=45*v/Math.max(...values,1);return `<rect x="${j*10}" y="${47-h}" width="7" height="${h}" fill="currentColor" style="color:var(--c)" opacity=".7" rx="2"><title>${n(v)}</title></rect>`}).join('')}</svg></button>`
  }).join('')}</div>
  <section class="box">${row('<h2>'+P[hot]+' · 爆款列表</h2>',btn('intel','＋ 录入爆款'))}
  ${table(['标题','来源','曝光','互动 / 积分','采集日期',''],list.map(x=>[x.url?`<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title)} ↗</a>`:esc(x.title),esc(x.source),n(x.views||null),n(x.engagement),x.date,btn('fromIntel','新建选题',x.id,'link')]))}</section>
  <div class="pair"><section class="box">${row('<h2>对标账号</h2>',btn('bench','＋ 新增','','link'))}${table(['账号','曝光中位','最高','互动中位','最高'],S.benchmarks.filter(x=>x.platform===hot).map(x=>[esc(x.name),n(x.v.median),n(x.v.max),n(x.e.median),n(x.e.max)]))}</section>
  <section class="box">${row('<h2>评论区需求池</h2>',btn('voice','＋ 新增','','link'))}${S.kinds.map(k=>{
    const v=S.voices.filter(x=>x.kind===k&&x.platform===hot)
    return row(actions(pill(k),'<span>'+v.map(x=>esc(x.message)).join(' · ')+'</span>'),'<b>× '+v.reduce((n,x)=>n+x.count,0)+'</b>','spaced')
  }).join('')}</section></div>`
}

const current=()=>S.drafts.find(d=>d.topicId===focusId&&d.platform===channel)
const topic=()=>S.topics.find(t=>t.id===focusId)
function studio(){
  const t=topic()
  const available=K.filter(k=>S.drafts.some(d=>d.topicId===focusId&&d.platform===k))
  if(!available.includes(channel))channel=available.includes(t?.platform)?t.platform:available[0]||t?.platform||K[0]
  const d=current(),locked=d&&['published','in_platform_draft'].includes(d.status)
  const side=`<aside class="box stack">${row('<h2>选题库 · '+S.topics.length+'</h2>',btn('new','＋ 新建选题','','primary'))}
    <div class="list">${S.topics.map(x=>btn('pick',`<small>${x.folder?'已生成':'待创作'} · ${x.created}</small>${esc(x.title)}`,x.id,x.id===focusId?'selected':'')).join('')}</div></aside>`
  const draft=d?`<div class="tabs">${available.map(k=>btn('channel',P[k],k,k===channel?'on':'')).join('')}</div>
    ${row(actions(badge(channel),pill(statuses[d.status]),pill('v'+d.version)),actions(btn('regen','重新生成当前稿'),btn('polish',icon('spark')+'Gemini 精修 Prompt','','soft'),btn('mobile','📱 手机端预览',d.id,'primary')))}
    <div class="fields" id="editor">
    ${field('title','标题',d.title)}
    ${area('cover','封面大字',d.cover,2)}
    <details><summary>封面配图 Prompt</summary>${area('prompt','提示词',d.prompt,4)}${btn('coverCopy','复制提示词','','link')}</details>
    ${area('body','正文 · Markdown',d.body,15)}
    </div>
    ${row('<small id="count"></small>',actions(btn('copyDraft','复制文案',d.id),...(channel==='wechat'?[btn('copyRich','复制微信富文本','','soft'),btn('copyHTML','复制 HTML')]:[])))}
    ${channel==='wechat'?'<h2>公众号排版预览</h2><div id="preview"></div>':''}
    <hr>
    <small>同步位置 · content/${esc(t.folder)}/</small>
    ${row(locked?pill('平台稿件已锁定'):btn('save','保存并同步文件','','primary'),btn('queue',d.status==='draft'?'送入发布排期 →':'查看排期 →','','soft'))}`:t?btn('enter','生成五端初稿',t.id,'primary'):empty('新建选题或从雷达送入选题')
  return `<div class="layout">${side}<section class="box stack">
    ${t?'<h1>'+esc(t.title)+'</h1><details><summary>素材要点与数据依据</summary><p>'+esc(t.evidence)+'</p>'+area('notes','素材要点',t.notes)+btn('replace','按要点重新生成五端',t.id,'soft')+'</details>':''}
    ${draft}</section></div>`
}
function updateBody(){
  const d=current(),text=$('#body').value
  if(['in_platform_draft','published'].includes(d.status))document.querySelectorAll('#editor input,#editor textarea').forEach(el=>el.readOnly=true)
  $('#count').textContent=[...text.replace(/\s/g,'')].length+' 字 · '+(text.match(/#[\p{L}\p{N}_]+/gu)||[]).length+' 个标签'
  clearTimeout(previewTimer)
  if($('#preview'))previewTimer=setTimeout(async()=>{
    try{
      const r=await api('drafts/'+d.id+'/rich',{body:text.trim()?text:'…'})
      if($('#preview')&&current()?.id===d.id&&$('#body').value===text)$('#preview').innerHTML=r.html
    }catch(e){error(e)}
  },240)
}
const draftValues=()=>Object.fromEntries(['title','body','prompt','cover'].map(k=>[k,$('#'+k).value]))
const patchDraft=(d,x)=>api('drafts/'+d.id,{version:d.version,...x},'PATCH')
let mobile,selection,carried
const view={mode:'wechat',size:16,width:390,page:0,landscape:false}
const modes={wechat:'💚 微信公众号',xiaohongshu:'📕 小红书',douyin:'🎵 抖音',zhihu:'🔵 知乎',x_youtube:'𝕏 X（Twitter）'}
function mobileSource(){
  const draft=S.drafts.find(d=>'d'+d.id===selection)
  const subject=S.topics.find(t=>draft?t.id===draft.topicId:'t'+t.id===selection)
  return {draft,subject}
}
function chooseMobile(key){
  selection=key
  carried=null
  const {draft,subject}=mobileSource()
  const rawTarget=draft?.platform||subject?.platform
  const target=rawTarget==='douyin_shipinhao'?'douyin':rawTarget
  view.mode=Object.hasOwn(modes,target)?target:'wechat'
  view.page=0
}
function mobileLayout(){
  const choices={new:'＋ 粘贴新文章'}
  for(const t of S.topics){
    const drafts=S.drafts.filter(d=>d.topicId===t.id)
    if(!drafts.length)choices['t'+t.id]='待创作 · '+t.title
    for(const d of drafts)choices['d'+d.id]=P[d.platform]+' · '+d.title
  }
  if(!Object.hasOwn(choices,selection)){
    const latest=S.drafts.find(d=>/!\[[^\]\n]*\]\((?:\.\/)?assets\//i.test(d.body))
      ||S.drafts.find(d=>d.platform==='wechat'&&d.status==='draft')||S.drafts.find(d=>d.platform==='wechat')||S.drafts[0]
    chooseMobile(latest?'d'+latest.id:'new')
  }
  const {draft,subject}=mobileSource()
  const d={title:subject?.title,body:subject?.notes,...draft,...carried}
  const locked=['published','in_platform_draft'].includes(d.status)
  const segment=(action,items,current)=>`<div class="switches">${Object.entries(items).map(([k,v])=>btn(action,v,k,String(current)===k?'selected':'')).join('')}</div>`
  return `<div class="mobile-layout">
    <section class="box mobile-controls">
      ${row('<h1>手机端排版演示</h1>',btn('blank','＋ 粘贴新文章','','soft'))}
      ${select('source','选题 / 稿件',choices,selection)}
      <div class="mobile-options">
        ${segment('skin',modes,view.mode)}
        <div class="actions">${segment('size',{16:'标准',18:'舒适大字'},view.size)}
          ${segment('width',{390:'iPhone · 390px',430:'Pro Max · 430px'},view.width)}</div>
      </div>
      <fieldset id="mobile-fields" ${locked?'disabled':''}>
        ${field('mTitle','标题',d.title)}
        ${field('mSubtitle','副标题 / 摘要',d.subtitle,'text','')}
        ${grid(field('mAuthor','作者',d.author,'text',`placeholder="${esc(S.profile.name)}"`),field('mTags','标签',d.tags,'text','placeholder="多个标签用逗号分隔"'))}
        ${draft?'':field('mFolder','图片目录 · content/ 下的文件夹名','','text','placeholder="可留空，保存时自动创建"')}
        ${area('mBody','正文 · Markdown',d.body,10,'placeholder="在这里粘贴正文，使用 ![图注](assets/截图.png) 插入配图"')}
      </fieldset>
      ${row('<small id="mobile-count"></small>',draft?pill(statuses[d.status]+' · v'+d.version):'<small>新稿按当前预览平台保存</small>')}
      ${actions(locked?pill('平台稿件已锁定'):btn('mobileSave','💾 保存修改到工作台与 Markdown','','primary'),btn('mobileCopy','📋 复制微信富文本 HTML'))}
      <small>${draft?'content/'+esc(subject.folder)+'/ · ':''}本地配图仅供预览，发布前请上传至平台。</small>
    </section>
    ${mobile.phone}
  </div>`
}
function mobileData(){
  const {subject}=mobileSource()
  return {title:$('#mTitle').value,subtitle:$('#mSubtitle').value,author:$('#mAuthor').value,
    tags:$('#mTags').value,body:$('#mBody').value,folder:subject?.folder||$('#mFolder')?.value.trim()||''}
}
function paintMobile(){
  const data=mobileData(),{subject}=mobileSource()
  const count=mobile.paint($('.phone-screen'),{...data,date:subject?.created||S.day,slug:subject?.slug,account:S.profile.name},view)
  $('#mobile-count').textContent=`${data.body.replace(/\s/g,'').length} 字 · ${count} 张图片${dirty?' · 未保存':''}`
}
function mountMobile(){
  paintMobile()
  const screen=$('.phone-screen')
  let start
  screen.ontouchstart=e=>{start=e.target.closest('.note-gallery')&&e.touches[0]}
  screen.ontouchend=e=>{
    if(!start)return
    const end=e.changedTouches[0],dx=end.clientX-start.clientX
    if(Math.abs(dx)>Math.max(36,Math.abs(end.clientY-start.clientY)))screen.querySelectorAll('.slide-arrow')[dx<0?1:0]?.click()
    start=null
  }
  screen.addEventListener('error',e=>{
    if(e.target.tagName==='IMG')e.target.classList.add('missing-image')
  },true)
}
async function saveMobile(){
  const {draft,subject}=mobileSource(),data=mobileData()
  const fields=$('#mobile-fields')
  fields.disabled=true
  try{
    const saved=draft?await patchDraft(draft,{...carried,...data}):
      (await api('repurpose/import-article',{...data,topicId:subject?.id,platform:view.mode})).draft
    selection='d'+saved.id
    carried=null
    focusId=saved.topicId;channel=saved.platform;dirty=false
    toast('已同步到工作台与 Markdown')
    await refresh()
  }finally{fields.disabled=false}
}
function publishing(){
  return `<section class="stack">${row('<div class="tabs">'+['五端发布排期','评论 / 私信回复'].map((v,i)=>btn('sub',v,i,sub===i?'on':'')).join('')+'</div>',sub?btn('interaction','＋ 录入评论 / 私信','','primary'):pill('仅准备草稿 · 最终发布由本人确认'))}
  ${sub?replies():preflightCard()+schedule()}</section>`
}
function preflightCard(){
  return `<section class="box preflight">
    ${row('<h2>🛡️ 发前防限流自检</h2>',btn('preflight','一键检测当前国内出口 IP','','soft'))}
    <div id="ipResult" role="status">仅检测工作台服务的出口，浏览器或手机可能使用不同线路。</div>
    ${grid(...S.checklist.map(t=>`<label><input type="checkbox"><span>${esc(t)}</span></label>`))}
  </section>`
}
function schedule(){
  const rows=S.drafts.filter(d=>!filter||d.status===filter).sort((a,b)=>(a.schedule||'~').localeCompare(b.schedule||'~'))
  return `${actions(...Object.entries({'':'全部',...statuses}).map(([k,v])=>btn('filter',v+' '+S.drafts.filter(d=>!k||d.status===k).length,k,filter===k?'selected':'')))}
  <div class="cards">${rows.map(d=>{
    const next=S.states[S.states.indexOf(d.status)+1]
    return `<article>${row(actions(badge(d.platform),pill(statuses[d.status])),btn('editDraft','查看原稿 →',d.id,'link'))}
      <h3>${esc(d.title)}</h3>
      ${row('<span class="muted">'+(d.schedule?d.schedule.replace('T',' '):'尚未排期')+'</span>',btn('date',d.status==='published'?'填写发布链接':'设置排期',d.id,'link'))}
      ${d.url?`<a target="_blank" rel="noreferrer" href="${esc(d.url)}">查看已发布作品 ↗</a>`:''}
      ${actions(btn('copyDraft',icon('copy')+'复制文案',d.id),...Object.entries(S.creators[d.platform]).map(([name,href])=>`<a class="btn" target="_blank" rel="noopener noreferrer" href="${href}">${name}后台 ↗</a>`))}
      ${next?row(btn('packet','导出安全草稿包',d.id,'link'),btn('advance',next==='published'?'登记已发布':'标记为'+statuses[next],d.id,'soft'),'cardfoot'):''}
    </article>`}).join('')||empty('暂无此状态的稿件')}</div>`
}
const filtered=()=>S.interactions.filter(i=>(!intent||i.intent===intent)&&(!kind||kind===i.kind))
const reply=()=>filtered().find(i=>i.id===replyId)||filtered()[0]
let variants
function replies(){
  const list=filtered(),i=reply()
  variants=i?JSON.parse(i.replies):[]
  return `${actions(...['',...S.intents].map(x=>btn('intent',x||'全部意图',x,intent===x?'selected':'')),`<select id="kindFilter" aria-label="互动类型">${opts({'':'全部类型',评论:'评论',私信:'私信'},kind)}</select>`)}
  <div class="layout"><aside class="box list">${list.map(x=>btn('reply',`<small>${P[x.platform]} · ${x.kind} · ${x.replied?'已回复':'待回复'}</small>${esc(x.message)}`,x.id,x.id===i.id?'selected':'')).join('')||empty('暂无匹配记录')}</aside>
  ${i?`<section class="box stack">${row(actions(badge(i.platform),pill(i.kind),pill(i.intent)),btn('convert',i.topicId?'查看选题 →':'转为新选题',i.id,'soft'))}
    <h2>${esc(i.message)}</h2>
    <div class="tabs">${tones.map((x,j)=>btn('tone',x,j,j===mode?'on':'')).join('')}</div>
    ${area('answer','回复建议，可编辑',variants[mode],6)}
    ${row(actions(btn('replies','重新生成三档'),btn('saveReply','保存修改')),actions(btn('copyReply','复制回复','','soft'),btn('replied',i.replied?'撤回已回复标记':'标记已回复','','primary')))}
    <p class="small">复制后请在平台内核对并手动发送。标记状态只更新本地记录。</p>
  </section>`:''}</div>`
}
function chart(list,line=false){
  const max=Math.max(1,...list.map(x=>line?x.views:x.max))
  const y=v=>183-148*v/max
  const x=i=>line?56+i*68:88+i*85
  const points=list.map((r,i)=>x(i)+','+y(r.views)).join(' ')
  return `<svg class="chart" viewBox="0 0 500 222" role="img" aria-label="${line?'每日曝光':'平台曝光对比'}">
  ${[0,.25,.5,.75,1].map(a=>`<path d="M52 ${y(max*a)}H480" stroke="#e7ecf4" stroke-dasharray="4 3"/><text x="46" y="${y(max*a)+4}" text-anchor="end">${max>=10000?+(max*a/10000).toFixed(1)+'万':Math.round(max*a)}</text>`).join('')}
  ${line?`<polygon points="56,183 ${points} 464,183" fill="#eaf2ff"/><polyline points="${points}" stroke="#2563eb" fill="none" stroke-width="3"/>`:''}
  ${list.map((r,i)=>`<g><title>${line?r.date+' 曝光 '+n(r.views):P[r.platform]+' 中位 '+n(r.median)+' 最高 '+n(r.max)}</title>
  ${line?`<circle cx="${x(i)}" cy="${y(r.views)}" r="4" fill="#fff" stroke="#2563eb" stroke-width="2"/>`:[r.median,r.max].map((v,j)=>`<rect x="${x(i)-20+j*22}" y="${y(v)}" width="18" height="${183-y(v)}" fill="${j?'#aecaff':'#2563eb'}" rx="4"/>`).join('')}
  <text x="${x(i)}" y="205" text-anchor="middle">${line?r.date.slice(5):P[r.platform]}</text></g>`).join('')}</svg>`
}
const homes={
  xiaohongshu:['小红书','https://www.xiaohongshu.com/user/profile/…'],
  douyin:['抖音','https://www.douyin.com/user/…'],
  shipinhao:['视频号','视频号名称或 https://channels.weixin.qq.com/…'],
  wechat:['微信公众号','公众号主页或 https://mp.weixin.qq.com/s/…'],
  bilibili:['B站','https://space.bilibili.com/123456'],
  x:['X','https://x.com/handle'],
  youtube:['YouTube','https://www.youtube.com/@handle 或 /channel/UC…']
}
const homeKeys=()=>Object.keys(homes).filter(k=>S.profile.platformLinks[k])
function linkFields(p){
  return '<h3 id="homeLinks">我的各平台主页链接</h3><small>仅填公开地址，留空可移除。真实空间每天首次打开时以访客身份巡检，X 通过 api.fxtwitter.com 查询。</small>'+
    Object.entries(homes).map(([k,[label,hint]])=>field('home_'+k,label,p.platformLinks[k],k==='shipinhao'?'text':'url','maxlength="2048" placeholder="'+esc(hint)+'"')).join('')
}
function saveProfile(v){
  const platformLinks={}
  for(const k of Object.keys(homes)){
    platformLinks[k]=v['home_'+k].trim()
    delete v['home_'+k]
  }
  return api('profile',{...v,platformLinks},'PUT')
}

let guest=null,checking=false,guestError='',guestVersion=0
function repaintGuest(){
  if(tab===3&&$('#guest'))$('#guest').innerHTML=guestPanel()
}
async function loadGuest(force=false){
  if(!homeKeys().length||checking||!S.cleared&&S.demo!==(space==='demo'))return
  const version=++guestVersion
  checking=true;guestError='';repaintGuest()
  try{
    let result=force?await api('guest-audit/run',{}):await api('guest-audit/latest')
    if(version!==guestVersion)return
    if(!force&&!S.demo&&!result.auditedToday){
      guest=result;repaintGuest()
      result=await api('guest-audit/run',{autoDaily:true})
    }
    if(version===guestVersion)guest=result
  }catch(e){
    if(version===guestVersion)guestError=e.message
  }finally{
    if(version===guestVersion){checking=false;repaintGuest()}
  }
}
function guestPanel(){
  const keys=homeKeys(),a=guest?.latest
  const title='<h2>👁️ 我的主页 · 每日访客巡检 & 专项建议</h2>'
  if(!keys.length)return row(title,btn('links','填写主页链接 →','','primary'))+
    '<p>添加主页后，每天首次打开真实空间时自动查看公开数据。遇到登录或验证提示会停止访问，可手动补录。</p>'
  const controls=actions(btn('links','编辑主页','','link'),checking?pill('正在读取访客数据…'):btn('audit','🔍 立即访客巡检','','primary'))
  const changes=x=>x==null?'':`<small class="${x>0?'up':x<0?'down':''}">${x>0?'+':''}${n(x)}</small>`
  const suggestions=[]
  const cards=keys.map(k=>{
    const url=S.profile.platformLinks[k],name=homes[k][0]
    const r=a?.summary.find(v=>v.platform===k&&v.url===url)||{}
    const direct=/^https?:\/\//i.test(url)?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${name} ↗</a>`:esc(name+' · '+url)
    const status={ok:'公开可见',manual:'已补录',need_manual_snapshot:'待补录'}[r.status]||'待巡检'
    if(r.advice)suggestions.push(`<details ${!suggestions.length?'open':''}><summary>${name} · ${esc(r.advice[0])}</summary>
      <ul>${r.advice.slice(1).map(t=>'<li>'+esc(t)+'</li>').join('')}</ul></details>`)
    const last=r.latestDate?esc(r.latestDate)+' · '+(r.daysSincePost===0?'当天更新':n(r.daysSincePost)+' 天前'):'日期待补充'
    return `<article>
      ${row('<h3>'+direct+'</h3>','<span class="pill '+(r.status==='need_manual_snapshot'?'demo':r.status==='ok'?'good':'')+'">'+status+'</span>')}
      <div class="guest-numbers">${[['粉丝',r.followers,r.followersDelta],['作品',r.postsCount,r.postsDelta],['获赞',r.likesTotal]].map(([l,x,d])=>
        '<div><small>'+l+'</small><strong>'+n(x)+'</strong>'+changes(d)+'</div>').join('')}</div>
      <div><small>${r.lastKnownDate?'上次确认发布':'最近发布'} · ${last}</small><p>${esc(r.latestTitle)}</p></div>
      ${r.note?'<small>'+esc(r.note)+'</small>':''}
      ${checking?'':btn('snapshot','✏️ 补充今日快照',k,'soft tiny')}
    </article>`
  }).join('')
  const full=suggestions.length===keys.length&&keys.length===a?.summary.length
  const copyButton=full?btn('copyAdvice',icon('copy')+'复制 Markdown','','tiny'):''
  const when=guest?.auditedToday?(full?'今日已巡检':'主页已更改，请重新巡检'):a?'最近记录 '+esc(a.day):'今日尚未巡检'
  const info=(S.demo?'示例空间仅手动巡检':'每日首次打开自动巡检')+' · '+when+' · 增减值与上次有效快照比较，— 表示暂无数据'
  return row(title,controls)+'<small>'+info+'</small>'+
    (guestError?'<p role="alert">'+esc(guestError)+'</p>':'')+
    '<div class="guest-cards">'+cards+'</div>'+
    (suggestions.length?'<div class="guest-advice">'+row('<h3>'+(guest.auditedToday?'今日专项运营建议':'专项运营建议 · '+esc(a.day))+'</h3>',copyButton)+suggestions.join('')+'</div>':'')
}
function snapshotForm(k){
  const metric=(key,label)=>field(key,label,'','number','min="0" step="1" placeholder="未公开可留空"')
  modal(homes[k][0]+' · 补充今日快照','<small>只填主页可见的数据。空白项保留今日已有记录，0 表示确认数值为零。</small>'+
    grid(metric('followers','粉丝数'),metric('postsCount','作品数'),metric('likesTotal','累计获赞'),field('latestDate','最近发布日期','','date',''))+
    field('latestTitle','最近作品标题','','text','maxlength="500"'),async v=>{
      guest=await api('guest-audit/snapshot',{...v,platform:k})
      toast('已补录并更新专项建议')
    },'保存并刷新建议')
}

function analytics(){
  const a=S.analytics,t=a.totals
  const ratio=r=>`<span class="pill ${r.saves>r.likes?'good':''}">${r.likes?(r.saves/r.likes).toFixed(2):'—'}${r.saves>r.likes?' 藏 > 赞':''}</span>`
  return `<section class="stack">
  <section class="box stack" id="guest">${guestPanel()}</section>
  ${row('<h1>数据总览</h1>',actions(btn('csvIn','CSV 导入'),btn('csvOut','导出 CSV'),btn('weekly',icon('down')+'导出周报','','soft'),btn('metric','＋ 录入数据','','primary')))}
  <div class="kpis">${Object.entries({'总曝光 / 阅读':n(t.views),'互动率':pct(t.rate),'收藏点赞比':t.ratio?.toFixed(2)??'—','点赞':n(t.likes),'收藏':n(t.saves),'评论':n(t.comments),'增粉':n(t.follows)}).map(([k,v])=>`<div class="box"><small>${k}</small><strong>${v}</strong></div>`).join('')}</div>
  <div class="pair chartpair"><div class="box">${row('<h2>平台曝光对比</h2>','<small><span class="blue">■ 中位数</span>　<span style="color:#82a5e3">■ 最高值</span></small>')}${chart(a.platforms)}</div><div class="box"><h2>近 7 日发布趋势 · 曝光</h2>${chart(a.trend,true)}</div></div>
  <section class="box"><h2>分平台表现</h2>${table(['平台','篇数','曝光','中位数','最高值','互动率','藏赞比'],a.platforms.map(r=>[badge(r.platform),r.count,n(r.views),n(r.median),n(r.max),pct(r.rate),ratio(r)]))}</section>
  <section class="box"><h2>同一选题 · 五端曝光对照</h2>${table(['选题',...K.map(badge)],a.topics.map(x=>[esc(x.topic),...x.views.map(v=>v&&v===Math.max(...x.views)?'<b class="blue">'+n(v)+'</b>':n(v))]))}</section>
  <section class="box"><h2>单篇明细</h2>${table(['标题','平台','日期','曝光','点赞','收藏','藏赞比','评论','增粉','操作'],S.metrics.map(r=>[esc(r.title),badge(r.platform),r.date,n(r.views),n(r.likes),n(r.saves),ratio(r),n(r.comments),n(r.follows),actions(btn('metric','编辑',r.id,'link'),btn('delete','删除',r.id,'danger tiny'))]))}</section></section>`
}

const pickPlatform=(k=hot)=>select('platform','平台',P,k)
const enterResult=r=>{focusId=r.topic.id;channel=r.topic.platform;tab=1;dirty=false}
function openForm(a,id,d){
  const p=S.profile
  switch(a){
    case 'profile':return modal('账号定位设置',field('name','账号名称',p.name)+field('position','定位',p.position)+field('audience','目标读者',p.audience)+field('keywords','关键词，逗号分隔',p.keywords)+field('benchmarks','对标账号',p.benchmarks,'text','')+area('tone','表达风格',p.tone,2)+area('cta','结尾引导',p.cta,2)+select('preferred','首发偏好',P,p.preferred)+'<small>示例与正式空间共用账号定位。</small>'+linkFields(p),saveProfile)
    case 'intel':return modal('手动录入爆款',pickPlatform()+field('title','标题')+field('url','原文链接（可选）','','url','')+grid(num('views','曝光 / 阅读'),num('engagement','互动'))+area('notes','要点'),async v=>{await api('intel',v);hot=v.platform;toast('已录入平台列表')})
    case 'importIntel':return modal('批量导入爆款',area('items','JSON 数组，每条包含 platform、title，可选 url、views、engagement、notes','',8,'required')+'<small>平台代码：'+K.join('、')+'</small>'+field('upload','或选择本地 JSON 文件','','file','accept=".json"'),v=>api('intel/import',{items:JSON.parse(v.items)}),'导入')
    case 'bench':return modal('新增对标账号',pickPlatform()+field('name','账号名称')+field('views','多篇曝光数，用逗号分隔')+field('engagement','互动数（可选）','','text',''),v=>api('benchmarks',v))
    case 'voice':return modal('记录评论区声音',grid(pickPlatform(),select('kind','需求',S.kinds))+area('message','评论原文','',4,'required')+num('count','出现次数',1),v=>api('voices',v))
    case 'new':case 'fromIntel':{
      const x=S.intel.find(x=>x.id===id)
      return modal('新建选题',field('title','选题标题',x?.title)+area('notes','素材要点，每行一条',[x?.notes,x?.url].filter(Boolean).join('\n'),6)+grid(pickPlatform(x?.platform||p.preferred),select('format','首发载体',S.formats)),async v=>enterResult(await api('workshop',v)),'生成五端初稿')
    }
    case 'date':case 'advance':{
      const status=a==='date'?d.status:S.states[S.states.indexOf(d.status)+1]
      return modal(status==='published'?'登记实际发布':'更新排期','<p>'+esc(d.title)+'</p>'+field('schedule','计划时间',d.schedule,'datetime-local','')+(status==='published'?field('url','实际发布链接',d.url,'url')+'<label class="actions"><input type="checkbox" name="confirmed" required>本人已在创作者后台完成发布</label>':'<small>仅更新本地记录，不会触发平台发布。</small>'),v=>patchDraft(d,{...v,status,confirmed:!!v.confirmed}),'确认记录')
    }
    case 'interaction':return modal('新增互动',grid(pickPlatform(),select('kind','类型',['评论','私信']))+select('intent','意图',{'':'自动识别',...Object.fromEntries(S.intents.map(x=>[x,x]))})+area('message','原文','',5,'required'),async v=>{const [r]=await api('interactions',v);replyId=r.id;intent=kind='';mode=0},'生成三档回复')
    case 'metric':{
      const m=S.metrics.find(x=>x.id===id)||{}
      return modal(id?'编辑单篇数据':'录入单篇数据',field('topic','选题（同名归组）',m.topic,'text','list="topicNames" required')+'<datalist id="topicNames">'+S.topics.map(t=>`<option value="${esc(t.title)}"></option>`).join('')+'</datalist>'+field('title','发布标题',m.title)+grid(pickPlatform(m.platform),select('format','载体',S.formats,m.format),field('date','发布日期',m.date||S.day,'date'),...['views','likes','saves','comments','follows'].map((k,i)=>num(k,['曝光 / 阅读','点赞','收藏','评论','增粉'][i],m[k]))),v=>id?api('metrics/'+id,v,'PUT'):api('metrics',v))
    }
    case 'csvIn':return modal('导入单篇指标',field('upload','UTF-8 CSV 文件','','file','accept=".csv"')+area('csv','或粘贴完整 CSV（追加导入）','选题,平台,标题,日期,形态,曝光,点赞,收藏,评论,增粉\n',8,'required')+'<small>平台与载体请参照导出文件。相同数据会重复累计。</small>',async v=>toast('已导入 '+(await api('metrics/import',{csv:v.csv})).length+' 条'),'导入')
    case 'monid':{
      const key=localStorage.getItem('md-key')||sessionKey
      modal('Monid · 按需接入',field('key','API Key',key,'password','autocomplete="off"')+'<label class="actions"><input type="checkbox" id="remember" '+(localStorage.getItem('md-key')?'checked':'')+'>仅在此浏览器记住 Key</label>'+actions(btn('balance','查询余额'),btn('forget','忘记 Key'))+grid(field('provider','Provider'),field('endpoint','Endpoint'))+area('input','Input · JSON 对象','{}',3)+num('results','预计最多返回条数（用于估算）',1)+'<small>按公开单价估算，条数不是计费上限。执行可能扣费。</small>'+actions(btn('estimate','预估费用','','soft'),btn('run','确认并执行'))+grid(field('runId','异步运行编号','','text',''),btn('result','查运行结果'))+'<pre id="monidOut">请先查询余额或预估费用</pre>')
      quote=null;return
    }
  }
}
let quote
async function monid(a){
  if(a==='forget'){localStorage.removeItem('md-key');$('#key').value=sessionKey='';$('#remember').checked=false;quote=null;return}
  const key=$('#key').value.trim()
  if(!key)throw Error('请填写 Key')
  sessionKey=key
  if($('#remember').checked)localStorage.setItem('md-key',key)
  else localStorage.removeItem('md-key')
  const b=a==='balance'?{}:a==='result'?{runId:$('#runId').value}:{provider:$('#provider').value,endpoint:$('#endpoint').value,input:JSON.parse($('#input').value),results:Number($('#results').value)}
  if(a==='run'){
    if(!quote)throw Error('请先预估费用')
    if(!confirm('预计最多花费 '+quote.estimated+' '+quote.currency+'，实际费用以上游为准。确认执行这一次请求？'))return
    b.confirmed=true;b.token=quote.token;quote=null
  }
  const r=await api('monid/'+a,b,'POST',key)
  if(!$('#monidOut'))return
  if(a==='estimate')quote=r
  if(r.runId)$('#runId').value=r.runId
  $('#monidOut').textContent=a==='estimate'?`免费 ${r.free} 次 · 付费 ${r.paid} 次\n预计最多花费 ${r.estimated} ${r.currency}`:JSON.stringify(r,null,2)
  $('#error').textContent=''
}
async function perform(a,id,raw){
  const d=S.drafts.find(x=>x.id===id)||current()
  if(a==='mobile'||a==='tab'&&id===4)mobile??=await import('./mobile.js')
  if(a==='tab'&&id===4&&tab===4)return
  if(dirty&&['tab','space','pick','channel','new','profile','intent','sub','reply','interaction','convert','editDraft','blank'].includes(a)){
    if(!confirm('还有未保存的修改，确定离开并放弃修改吗？'))return
    dirty=false;carried=null
  }
  if(['balance','estimate','run','result','forget'].includes(a))return monid(a)
  if(['profile','intel','importIntel','bench','voice','new','fromIntel','date','advance','interaction','metric','csvIn','monid'].includes(a))return openForm(a,id,d)
  switch(a){
    case 'close':return $('dialog').close()
    case 'tab':
      if(id===4&&tab===1&&current())chooseMobile('d'+current().id)
      tab=id;if(tab===3)loadGuest();break
    case 'mobile':
      chooseMobile('d'+d.id)
      if(dirty)carried=draftValues()
      tab=4;draw();$('#main').scrollIntoView({block:'start'});return
    case 'blank':chooseMobile('new');break
    case 'skin':case 'size':case 'width':
      if(a==='skin'){view.mode=raw;view.page=0;$('.phone-scroll').scrollTop=0}
      else view[a]=id
      document.querySelectorAll('[data-act="'+a+'"]').forEach(b=>b.classList.toggle('selected',b.dataset.id===raw))
      paintMobile();return
    case 'slide':view.page=id;paintMobile();return
    case 'aspect':view.landscape=!view.landscape;paintMobile();return
    case 'mobileSave':return saveMobile()
    case 'mobileCopy':{
      const data=mobileData()
      const html=mobile.richText(data.body,{assetDir:data.folder,size:view.size})
      if(!window.ClipboardItem||!navigator.clipboard.write)return copy(html)
      await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([html],{type:'text/plain'})})])
      toast('已复制微信富文本及 HTML 源码');return
    }
    case 'links':openForm('profile');$('#home_xiaohongshu').focus();$('#homeLinks').scrollIntoView({block:'start'});return
    case 'audit':return loadGuest(true)
    case 'snapshot':return snapshotForm(raw)
    case 'copyAdvice':return copy(guest.latest.adviceMarkdown)
    case 'space':guestVersion++;checking=false;guest=null;space=S.demo?'live':'demo';localStorage.setItem('md-space',space);channel=focusId=replyId=selection=carried=null;collectInfo='';return refresh()
    case 'hot':hot=raw;$('#heat').innerHTML=signals();return
    case 'collect':case 'custom':{
      const b={query}
      if(a==='custom'){
        const v=$('#sourceValue').value.trim()
        if(!v)throw Error('请填写来源')
        b.sources=[{type:$('#sourceType').value,url:v,channelId:v,subName:v,platform:$('#target').value}]
      }
      const r=await api('collect',b)
      collectInfo=r.map(x=>x.source+' · '+(x.ok?x.count+' 条':x.error)).join(' / ')
      toast('成功 '+r.filter(x=>x.ok).length+' / '+r.length+' 个来源')
      return refresh()
    }
    case 'distill':await api('topics/distill',{query});toast('已生成 10 条选题');return refresh()
    case 'copyTopic':case 'topicsCopy':case 'deep':{
      const r=await api(a==='deep'?'topics/prompt':'topics/export',{ids:id?[id]:recent().map(t=>t.id)})
      await copy(r.text);toast('已复制并导出至 '+r.file);return
    }
    case 'replace':case 'enter':{
      if(a==='replace'&&!confirm('将覆盖本选题全部五份初稿，确认重新生成？'))return
      enterResult(await api('workshop',{topicId:id,...(a==='replace'?{replace:true,notes:$('#notes').value}:{})}))
      return refresh()
    }
    case 'pick':focusId=id;channel=topic().platform;break
    case 'channel':channel=raw;break
    case 'editDraft':focusId=d.topicId;channel=d.platform;tab=1;break
    case 'save':case 'queue':case 'regen':{
      if(a==='regen'&&!confirm('重新生成将替换当前平台的编辑，继续吗？'))return
      if(a!=='queue'||d.status==='draft'||dirty){
        const data=a==='regen'?{regenerate:true}:draftValues()
        if(a==='queue'&&d.status==='draft')data.status='ready'
        await patchDraft(d,data)
      }
      dirty=false
      if(a==='queue'){tab=2;sub=0;filter=d.status==='draft'?'ready':d.status}
      toast('已保存并同步至 content/');return refresh()
    }
    case 'polish':return copy((await api('drafts/'+d.id+'/prompt',draftValues())).text)
    case 'coverCopy':return copy($('#prompt').value)
    case 'copyDraft':return copy(tab===1?$('#title').value+'\n\n'+$('#body').value:d.title+'\n\n'+d.body)
    case 'copyRich':case 'copyHTML':{
      const html=(await api('drafts/'+d.id+'/rich',{body:$('#body').value})).html
      if(a==='copyHTML')return copy(html)
      await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([$('#body').value],{type:'text/plain'})})])
      toast('已复制富文本，可粘贴至公众号编辑器');return
    }
    case 'sub':sub=id;break
    case 'preflight':{
      const bar=$('#ipResult')
      bar.className=''
      bar.textContent='正在检测工作台出口…'
      try{
        const r=await api('publish/preflight')
        bar.className=r.ok&&r.isChinaMainland?'pass':'warn'
        bar.textContent=[r.ipInfo,r.domesticAdvice,r.overseasAdvice].filter(Boolean).join('　')
      }catch{
        bar.className='warn'
        bar.textContent='无法连接工作台，请检查服务后重试。'
      }
      return
    }
    case 'filter':filter=raw;break
    case 'packet':case 'csvOut':case 'weekly':{
      const r=await api(a==='packet'?'drafts/'+id+'/packet':a==='weekly'?'weekly':'metrics/export',{})
      modal('已导出至 '+esc(r.file),'<pre>'+esc(r.text)+'</pre>'+btn('copyExport','复制内容'));return
    }
    case 'copyExport':await copy($('#modal pre').textContent);$('dialog').close();return
    case 'intent':intent=raw;mode=0;break
    case 'reply':replyId=id;mode=0;break
    case 'tone':mode=id;$('#answer').value=variants[mode];document.querySelectorAll('[data-act=tone]').forEach((el,j)=>el.classList.toggle('on',j===id));return
    case 'replies':case 'saveReply':case 'replied':{
      if(a==='replies'&&!confirm('重新生成将覆盖已有的三档回复，继续吗？'))return
      await api('interactions/'+reply().id,{replies:variants,regenerate:a==='replies',...(a==='replied'?{replied:!reply().replied}:{})},'PATCH')
      dirty=false;toast('已更新本地回复');return refresh()
    }
    case 'copyReply':return copy($('#answer').value)
    case 'convert':{
      const t=await api('interactions/'+id+'/topic',{})
      tab=1;focusId=t.id;channel=t.platform;return refresh()
    }
    case 'delete':if(confirm('删除这条指标记录？')){await api('metrics/'+id,undefined,'DELETE');return refresh()}return
  }
  draw()
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button[data-act]')
  if(!b||b.disabled)return
  const {act,id}=b.dataset
  b.disabled=true
  try{await perform(act,Number(id),id)}catch(e){error(e)}finally{b.disabled=false}
})
document.addEventListener('input',e=>{
  const el=e.target
  if(el.id==='query')query=el.value
  if(el.closest('#editor')){dirty=true;if(el.id==='body')updateBody()}
  if(el.closest('#mobile-fields')){dirty=true;paintMobile()}
  if(el.id==='answer'){variants[mode]=el.value;dirty=true}
  if(el.closest('#modal'))quote=null
})
document.addEventListener('change',async e=>{
  const el=e.target
  if(el.id==='source'){
    if(dirty&&!confirm('放弃未保存的稿件修改？')){el.value=selection;return}
    dirty=false;chooseMobile(el.value);draw()
  }
  if(el.id==='kindFilter'){
    if(dirty&&!confirm('放弃未保存的回复修改？')){el.value=kind;return}
    kind=el.value;dirty=false;draw()
  }
  if(el.id==='upload'&&el.files.length)try{document.querySelector('#items,#csv').value=await el.files[0].text()}catch(e){error(e)}
})
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=true}})
refresh().catch(error)
