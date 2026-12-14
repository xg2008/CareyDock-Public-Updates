import {isIP} from 'node:net'
import {platform,required,ensure,httpUrl,output,platforms} from '../common.mjs'
export const checklist=[
  '抖音、小红书、视频号、公众号、B站用规则模式，国内域名直连，绝不开全局海外代理。',
  '用日常 Edge、Chrome 或手机 App 人工上传发布，绝不用 Playwright/CDP 脚本代点发布。',
  'AI 生成视频轻度重编码或加字幕、BGM，按平台规则勾选「AI 辅助创作」，各平台微调封面和前 3 秒。',
  '错峰发布，避开整点批处理，发布后 30 分钟内亲自回复评论、真实互动。'
]
export async function preflight(){
  const overseasAdvice='海外平台请另行核对实际发布设备的网络和平台规则。'
  const unknown={ok:false,ipInfo:'',isChinaMainland:false,domesticAdvice:'未能识别出口，请手动确认国内域名直连或稍后重试。',overseasAdvice,checklist}
  try{
    const res=await fetch(process.env.PREFLIGHT_URL||'https://myip.ipip.net',{signal:AbortSignal.timeout(5000)})
    if(!res.ok)return unknown
    const match=(await res.text()).trim().match(/^(?:当前\s*)?(?:IP\s*[:：]\s*)?([\da-f:.]+)\s+(?:来自于?|归属地)\s*[:：]?\s*(.+)$/i)
    if(!match||!isIP(match[1])||!match[2].trim())return unknown
    const location=match[2].trim().replace(/\s+/g,' ')
    const isChinaMainland=location.includes('中国')&&!/香港|澳门|澳門|台湾|台灣|臺灣/.test(location)
    const domesticAdvice=isChinaMainland?'检测到中国大陆出口，请确认发布端也走国内直连。':'检测到非大陆出口，请先检查代理规则和国内直连设置。'
    return {ok:true,ipInfo:match[1]+' · '+location,isChinaMainland,domesticAdvice,overseasAdvice,checklist}
  }catch{return unknown}
}
export const creators={
  xiaohongshu:{小红书:'https://creator.xiaohongshu.com/'},
  douyin_shipinhao:{抖音:'https://creator.douyin.com/',视频号:'https://channels.weixin.qq.com/platform'},
  wechat:{公众号:'https://mp.weixin.qq.com/'},
  bilibili:{B站:'https://member.bilibili.com/platform/home'},
  x_youtube:{X:'https://x.com/compose/post',YouTube:'https://studio.youtube.com/'}
}
export const states=['draft','ready','in_platform_draft','published']
export function transition(d,b){
  const status=b.status??d.status
  ensure(states.includes(status)&&(status===d.status||states.indexOf(status)===states.indexOf(d.status)+1),'请按顺序推进发布状态')
  const schedule=b.schedule??d.schedule
  ensure(!schedule||/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(schedule)&&Number.isFinite(Date.parse(schedule)),'排期时间无效')
  if(status==='published'&&d.status!==status)ensure(b.confirmed===true,'请本人确认已在平台发布')
  const url=b.url?httpUrl(b.url):d.url
  ensure(!url||status==='published','发布后才能填写链接')
  return {status,schedule,url}
}
export function packet(d){
  ensure(d.status!=='published','已发布稿件无需再次入箱')
  return output('draft-packet-'+d.id+'.json',{
    id:d.id,version:d.version,platform:d.platform,creators:creators[d.platform],schedule:d.schedule,
    title:d.title,body:d.body,cover:d.cover,prompt:d.prompt,demo:!!d.demo,
    autoSubmit:false,requireHumanConfirm:true,action:'prepare_draft_only',
    instructions:'仅辅助填入草稿，保存前人工复核。禁止自动发布、定时发送或回复。'
  })
}
export const intents=['提问求教程','高意向咨询','吐槽争议','好评互动']
export function interaction(b,profile){
  const message=required(b.message,4000), kind=b.kind==='私信'?'私信':'评论'
  const intent=b.intent||(/咨询|价格|报价|购买|合作|付费|多少钱|怎么接/.test(message)?intents[1]:
    /不行|差评|没用|垃圾|骗人|翻车|太贵|不准|不对|报错|槽/.test(message)?intents[2]:
    /求|怎么|如何|教程|[?？]|能否|推荐/.test(message)?intents[0]:intents[3])
  ensure(intents.includes(intent))
  const context='「'+message.slice(0,22)+'」'
  const variants=[
    ['建议先用一小段素材测试，写清输入、输出样例和限制，再对照样例修改。你卡在哪一步？','可以呀，你用手机还是电脑？我按你的设备讲步骤。','我会把常见问题整理成分步教程，欢迎关注后续更新。'],
    ['请先说明使用人数、交付形式和时间要求，我再按范围拆解方案和成本。','谢谢信任！你现在最想节省哪一步的时间？','可以通过站内私信发一份脱敏需求，我再逐项确认。'],
    ['感谢指出问题。方便补充版本、输入类型和实际结果吗？我会按相同条件复核。','确实挺影响体验，愿意说说具体在哪一步出问题了吗？','欢迎站内私信发脱敏截图，核实后我会在原帖补充说明。'],
    ['感谢反馈，建议保留这次有效的输入和输出，方便下一次对照复用。','谢谢你！哪一步对你帮助最大？',profile.cta||'欢迎关注，后续会继续分享实操案例。']
  ][intents.indexOf(intent)]
  variants[0]='关于'+context+'，'+variants[0]
  return {platform:platform(b.platform),kind,message,intent,replies:JSON.stringify(variants)}
}
export function topicFrom(i){
  return {platform:i.platform,title:'读者问答｜'+i.message.slice(0,60),notes:i.message,evidence:platforms[i.platform]+' · '+i.kind+' #'+i.id+' · '+i.intent,format:'图文'}
}
