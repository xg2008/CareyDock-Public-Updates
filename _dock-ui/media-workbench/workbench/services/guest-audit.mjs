import {day,ensure,integer,platforms,required,write} from '../common.mjs'
import {db,setting,tx} from '../db.mjs'
import {labels} from '../guest-platforms.mjs'
import {report} from './analytics.mjs'
import {inspect} from './guest-fetch.mjs'

const configured=p=>Object.entries(p.platformLinks).filter(([,link])=>link)
const pending=new Map()
const counts=['followers','postsCount','likesTotal']
const group={douyin:'douyin_shipinhao',shipinhao:'douyin_shipinhao',youtube:'x_youtube',x:'x_youtube'}
const packaging={
  xiaohongshu:'封面并排放操作前后对比，标题写明适用人群和具体成果。',
  douyin:'封面只保留一个结果，前 3 秒先演示效果，再倒回关键步骤。',
  shipinhao:'用一句真实场景做标题，封面标清受益人，结尾留一张可转发的步骤图。',
  wechat:'标题用读者原话提出问题，摘要先给答案，首图展示最终效果。',
  bilibili:'标题前置工具名与任务，封面放成品对照，按操作步骤加章节。',
  x:'首帖用一句话说出结论，配一张结果图，后续串帖逐步拆解。',
  youtube:'标题前半句放搜索词，缩略图展示结果，开头先展示一次完整操作。'
}
function frequent(rows,key){
  const questions=new Map()
  for(const r of rows){
    if(r.platform!==key||!(/提问|咨询/.test(r.intent)||/[?？]/.test(r.message)))continue
    const q=r.message.replace(/\s+/g,' ').trim().slice(0,90)
    questions.set(q,(questions.get(q)||0)+1)
  }
  return [...questions].sort((a,b)=>b[1]-a[1])[0]
}
function advice(r,p,metrics,interactions){
  const key=group[r.platform]||r.platform
  const m=metrics.find(x=>x.platform===key)
  const q=frequent(interactions,key)
  const topic=p.position||p.keywords||p.name
  const age=r.daysSincePost
  const cadence=r.lastKnownDate?'上次确认发布距今 '+age+' 天，请核对是否有新作品，再安排今天的更新。'
    :age===0?'今天已有更新，复查评论并准备明天的素材。'
    :age!=null?'距上次发布 '+age+' 天，今天优先发布一条短答，再准备明天的选题。'
    :'没有最近发布日期，请核对今天是否已发布，尚未更新就先做一条短答。'
  const focus=q?'围绕「'+topic+'」回答「'+q[0]+'」（出现 '+q[1]+' 次），演示一个完整案例。'
    :'面向'+(p.audience||'目标读者')+'，拆解「'+topic+'」中一个常见失误和修正步骤。'
  const baseline=platforms[key]+(group[r.platform]?'合并统计':'')+' · '
  const compare=m.count?'曝光中位数 '+m.median+'，收藏点赞比 '+(m.ratio?.toFixed(2)??'暂无')+'。'
    :'暂无单篇指标，发布后补录曝光、点赞和收藏。'
  const action=m.ratio>=1?'把高收藏内容整理成清单，置顶评论征集下一个应用场景。'
    :q?'置顶简短答案，邀请提问者反馈卡在哪一步。':'在结尾给出两个场景，请观众留言选择下一期。'
  return ['日更 · '+cadence,'选题 · '+focus,'标题与封面 · '+packaging[r.platform],
    '互动转化 · '+baseline+compare+(r.followersDelta<0?'检查近期作品与主页定位是否一致。':'')+action]
}
const delta=x=>x==null?'':('（'+(x>0?'+':'')+x+'）')
const inline=x=>String(x).replace(/\s+/g,' ').replace(/[\\\x60*_<>[\]#!|]/g,'\\$&')
function markdown(p,rows,today){
  return '# '+inline(p.name)+' · 今日专项运营建议 · '+today+'\n\n'+rows.map(r=>[
    '## '+labels[r.platform],
    '粉丝 '+(r.followers??'—')+delta(r.followersDelta)+' · 作品 '+(r.postsCount??'—')+delta(r.postsDelta)+' · 获赞 '+(r.likesTotal??'—'),
    (r.lastKnownDate?'上次确认发布 ':'最近发布 ')+(r.latestDate||'待核实')+' '+inline(r.latestTitle||''),
    inline(r.note||''),
    r.advice.map(x=>'- '+inline(x)).join('\n')
  ].filter(Boolean).join('\n\n')).join('\n\n')+'\n'
}
function audited(s,today){
  return !!db.prepare("SELECT 1 FROM guest_audits WHERE demo=? AND day=? AND kind='run' LIMIT 1").get(s.demo,today)
}
export function latest(s){
  const row=db.prepare('SELECT * FROM guest_audits WHERE demo=? ORDER BY id DESC LIMIT 1').get(s.demo)
  const history=db.prepare('SELECT id,day,createdAt,kind,exportPath FROM guest_audits WHERE demo=? ORDER BY id DESC LIMIT 30').all(s.demo)
  let latest=null
  if(row){
    const {summaryJson,...audit}=row
    latest={...audit,summary:JSON.parse(summaryJson)}
  }
  return {latest,history,auditedToday:audited(s,day())}
}
const where=' FROM guest_snapshots WHERE demo=? AND platform=? AND url=?'
function last(s,platform,url){
  const row=db.prepare('SELECT *'+where+' ORDER BY id DESC LIMIT 1').get(s.demo,platform,url)
  if(!row)return null
  const {extraJson,...snapshot}=row
  return {...snapshot,...JSON.parse(extraJson||'{}')}
}
function compare(s,r,today){
  // Skip restricted visits with no data instead of treating them as zero.
  const change=field=>{
    if(r[field]==null)return null
    const old=db.prepare('SELECT '+field+' AS value'+where+' AND id<? AND '+field+' IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get(s.demo,r.platform,r.url,r.id)
    return old?r[field]-old.value:null
  }
  const lastKnownDate=!r.latestDate&&db.prepare("SELECT latestDate"+where+" AND latestDate<>'' ORDER BY id DESC LIMIT 1")
    .get(s.demo,r.platform,r.url)?.latestDate
  const latestDate=r.latestDate||lastKnownDate||''
  return {...r,latestDate,lastKnownDate:!!lastKnownDate,followersDelta:change('followers'),postsDelta:change('postsCount'),
    daysSincePost:latestDate?(Date.parse(today)-Date.parse(latestDate))/86400000:null}
}
function save(s,p,visits,kind){
  return tx(()=>{
    const today=day()
    const metrics=report(s.all('metrics')).platforms
    const interactions=s.all('interactions')
    const summary=configured(p).map(([platform,url])=>{
      const prior=last(s,platform,url)
      let r=prior?.day===today?prior:null
      const visit=visits[platform]
      if(visit){
        const keep=r?.status==='manual'
        const {status,note,followers,postsCount,likesTotal,latestTitle,latestDate,...extra}=visit
        const old=keep?r:{}
        const manual=keep&&status==='need_manual_snapshot'
        s.add('guest_snapshots',{platform,url,day:today,status:manual?'manual':status,
          note:manual?'保留今日手动快照。'+note:note||'',followers:followers??old.followers??null,
          postsCount:postsCount??old.postsCount??null,likesTotal:likesTotal??old.likesTotal??null,
          latestTitle:latestTitle??old.latestTitle??'',latestDate:latestDate??old.latestDate??'',
          extraJson:JSON.stringify(extra)})
        r=last(s,platform,url)
      }
      const item=compare(s,r||{platform,url,status:'pending',note:'今日尚未巡检'},today)
      return {...item,advice:advice(item,p,metrics,interactions)}
    })
    const adviceMarkdown=markdown(p,summary,today)
    const exportPath='exports/'+(s.demo?'demo/':'')+'guest-audit-'+today+'.md'
    s.add('guest_audits',{day:today,createdAt:new Date().toISOString(),kind,summaryJson:JSON.stringify(summary),adviceMarkdown,exportPath})
    write(exportPath,adviceMarkdown)
    return latest(s)
  })
}
export async function run(s,p,autoDaily=false){
  const entries=configured(p)
  if(autoDaily&&(!entries.length||audited(s,day())))return latest(s)
  ensure(entries.length,'请先填写主页链接')
  if(pending.has(s.demo))return pending.get(s.demo)
  const task=Promise.all(entries.map(async([k,url])=>[k,await inspect(k,url)])).then(pairs=>{
    const current=setting('profile')
    ensure(!s.demo||!setting('cleared'),'演示空间已清空',409)
    ensure(JSON.stringify(p.platformLinks)===JSON.stringify(current.platformLinks),'主页已变更，请重新巡检',409)
    return save(s,current,Object.fromEntries(pairs),'run')
  })
  pending.set(s.demo,task)
  try{return await task}finally{pending.delete(s.demo)}
}
export function snapshot(s,p,b){
  const key=b.platform
  ensure(typeof key==='string'&&Object.hasOwn(labels,key)&&p.platformLinks[key],'请选择已配置的平台')
  ensure(!pending.has(s.demo),'正在巡检，请稍后补充',409)
  const url=p.platformLinks[key]
  const prior=last(s,key,url)
  const old=prior?.day===day()?prior:{}
  const visit={status:'manual',note:'已手动补充今日公开数据'}
  for(const key of ['pageTitle','description','channelId','recentPosts']){
    if(old[key]!=null)visit[key]=old[key]
  }
  let filled=false
  for(const k of counts){
    if(b[k]!=null&&b[k]!==''){visit[k]=integer(b[k]);filled=true}
    else visit[k]=old[k]??null
  }
  ensure(filled||b.latestDate||b.latestTitle,'请至少补充一项公开数据')
  if(b.latestDate){
    const d=required(b.latestDate,10)
    ensure(/^\d{4}-\d\d-\d\d$/.test(d)&&d<=day()&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().startsWith(d),'发布日期无效')
    visit.latestDate=d
  }else visit.latestDate=old.latestDate||''
  visit.latestTitle=b.latestTitle?required(b.latestTitle,500):old.latestTitle||''
  return save(s,p,{[key]:visit},'snapshot')
}
