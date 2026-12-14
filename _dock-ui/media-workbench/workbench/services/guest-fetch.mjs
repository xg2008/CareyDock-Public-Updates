import {day,ensure} from '../common.mjs'
import {linkFor} from '../guest-platforms.mjs'
import {decode} from './radar.mjs'

const manual=note=>({status:'need_manual_snapshot',note:note+'。请手动补充今日公开数据。'})
const clean=s=>String(s??'').replace(/\s+/g,' ').trim().slice(0,300)
function count(value){
  const m=String(value??'').replaceAll(',','').trim().match(/^(\d+(?:\.\d+)?)\s*([万亿wWkK]?)$/)
  if(!m)return null
  const num=Number(m[1])*({'万':1e4,'亿':1e8,w:1e4,k:1e3}[m[2].toLowerCase()]||1)
  return Number.isSafeInteger(Math.round(num))?Math.round(num):null
}
async function get(url,signal){
  const mock=process.env.GUEST_AUDIT_MOCK_BASE
  const u=new URL(url)
  const target=mock?mock.replace(/\/$/,'')+u.pathname+u.search:u.href
  const res=await fetch(target,{method:'GET',credentials:'omit',redirect:'manual',referrerPolicy:'no-referrer',signal})
  if(!res.ok){
    await res.body?.cancel()
    throw Error('HTTP '+res.status)
  }
  const decoder=new TextDecoder()
  let text='',size=0
  for await(const chunk of res.body){
    size+=chunk.length
    ensure(size<=5000000)
    text+=decoder.decode(chunk,{stream:true})
  }
  return text+decoder.decode()
}
function metadata(html){
  const meta={}
  for(const [tag] of html.matchAll(/<meta\b[^>]{1,8192}>/gi)){
    const attrs={}
    for(const [,k,,v] of tag.matchAll(/\b(property|name|itemprop|content)\s*=\s*(["'])(.*?)\2/gis))attrs[k.toLowerCase()]=v
    const key=attrs.property||attrs.name||attrs.itemprop
    if(key&&attrs.content)meta[key.toLowerCase()]=clean(decode(attrs.content))
  }
  const title=clean(decode(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]))
  const pageTitle=meta['og:title']||title
  const description=meta['og:description']||meta.description||''
  const wall=/请先登录|登录后|扫码登录|登录验证|安全验证|访问验证|验证码|访问受限|风控|captcha|verify you are human|sign in to (?:view|continue)|log in to/i
  const visible=html.slice(0,100000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').slice(0,5000)
  const blocked=wall.test([title,pageTitle,description,visible].join(' '))||/登录|login|sign in/i.test(title)
  return {pageTitle,description,blocked,channelId:meta.channelid,title,metaDescription:meta.description}
}
function domestic(meta){
  const {pageTitle,description}=meta
  const text=[pageTitle,description,meta.title,meta.metaDescription].filter(Boolean).join(' | ')
  // A list such as “123 粉丝 45 作品” uses the same ordering throughout.
  const firstLabel=text.search(/(?:粉丝|作品|投稿|获赞|总点赞)(?:数)?\s*[:：]?\s*\d/)
  const firstCount=text.search(/\d[\d,.]*\s*[万亿wk]?\s*(?:个|篇|条|位)?(?:粉丝|作品|投稿|获赞|总点赞)/i)
  const numberFirst=firstCount>=0&&(firstLabel<0||firstCount<firstLabel)
  function metric(label){
    const number='(\\d+(?:,\\d{3})*(?:\\.\\d+)?\\s*[万亿wWkK]?)'
    const prefix=new RegExp('(?:'+label+')\\s*[:：]?\\s*'+number)
    const suffix=new RegExp(number+'\\s*(?:个|篇|条|位)?(?:'+label+')')
    return count(text.match(numberFirst?suffix:prefix)?.[1]??text.match(numberFirst?prefix:suffix)?.[1])
  }
  const followers=metric('粉丝(?:数)?'),postsCount=metric('作品(?:数)?|投稿(?:数)?'),likesTotal=metric('获赞|总点赞')
  const note=[pageTitle,description].filter(Boolean).join(' · ')
  const result=[followers,postsCount,likesTotal].every(v=>v==null)
    ?manual((note?note+' · ':'')+'访客页面未提供公开数字'):{status:'ok',note}
  return {...result,pageTitle,description,followers,postsCount,likesTotal}
}
async function youtube(url,signal){
  const id=url.pathname.match(/^\/channel\/(UC[\w-]+)/)?.[1]
  const html=await get(url,signal)
  const {blocked,pageTitle,channelId}=metadata(html)
  if(blocked)return manual('频道要求登录或验证，已停止访问')
  const channel=id||channelId||html.match(/"externalId"\s*:\s*"(UC[\w-]+)"/)?.[1]||
    html.match(/(?:\/channel\/|channel_id=|["']channelId["']\s*:\s*["'])(UC[\w-]+)/)?.[1]
  if(!/^UC[\w-]+$/.test(channel||''))return {...manual('无法识别公开频道 ID'),pageTitle}
  const channelInfo={pageTitle,channelId:channel}
  let xml
  try{xml=await get('https://www.youtube.com/feeds/videos.xml?channel_id='+channel,signal)}
  catch{return {...channelInfo,...manual('未能读取频道公开 RSS')}}
  const videos=[]
  for(const [,entry] of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)){
    const time=Date.parse(entry.match(/<published>([^<]+)<\/published>/i)?.[1])
    if(!Number.isFinite(time)||time>Date.now())continue
    const title=clean(decode(entry.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]))
    videos.push({time,title,date:new Date(time+28800000).toISOString().slice(0,10)})
  }
  videos.sort((a,b)=>b.time-a.time)
  if(!videos.length)return {...channelInfo,...manual('公开 RSS 暂无可用视频记录')}
  const recentPosts=videos.filter(v=>v.date>=day(6)).length
  return {status:'ok',...channelInfo,latestTitle:videos[0].title,latestDate:videos[0].date,recentPosts,
    note:[pageTitle,'近 7 天公开 RSS 中有 '+recentPosts+' 次更新'].filter(Boolean).join(' · ')}
}
async function stats(platform,url,signal){
  const id=url.pathname.split('/')[1]
  const bili=platform==='bilibili'
  const endpoint=bili?'https://api.bilibili.com/x/web-interface/card?mid='+id:'https://api.fxtwitter.com/'+id
  const body=JSON.parse(await get(endpoint,signal))
  const data=body.data
  const card=bili?data?.card:body.user
  if(!card||bili&&body.code!=null&&body.code!==0)return manual('访客接口暂未返回公开资料')
  const followers=count(bili?data.follower??card.fans??card.follower:card.followers)
  const postsCount=count(bili?data.archive_count??card.archive_count:card.tweets??card.statuses_count??card.tweet_count)
  const likesTotal=count(bili?data.like_num:card.likes_total??card.likes)
  const description=clean(bili?card.sign:card.description??card.bio)
  const result=[followers,postsCount,likesTotal].every(v=>v==null)?manual('未公开账号数字'):{status:'ok',note:description}
  return {...result,description,followers,postsCount,likesTotal}
}
export async function inspect(platform,link){
  try{
    linkFor(platform,link)
    if(!/^https?:\/\//i.test(link))return manual('只有视频号名称，无法直接访问')
    const url=new URL(link)
    url.protocol='https:'
    const signal=AbortSignal.timeout(8000)
    if(platform==='bilibili'||platform==='x')return await stats(platform,url,signal)
    if(platform==='youtube')return await youtube(url,signal)
    const meta=metadata(await get(url,signal))
    return meta.blocked?manual('页面要求登录或安全验证，已停止访问'):domestic(meta)
  }catch(e){
    if(e.name==='TimeoutError'||e.name==='AbortError')return manual('公开请求超时')
    if(/^HTTP \d+$/.test(e.message))return manual('访客访问受限或页面跳转（'+e.message+'），已停止访问')
    return manual('暂时无法读取公开资料')
  }
}
