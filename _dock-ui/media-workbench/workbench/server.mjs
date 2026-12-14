import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {base,day,platforms,keys,prefixes,output,ensure,required,platform} from './common.mjs'
import {db,scope,tx,setting,profile,clearDemo} from './db.mjs'
import * as radar from './services/radar.mjs'
import {enter,saveDraft,richText,refine,contentAsset,importArticle} from './services/repurpose.mjs'
import * as pub from './services/publish.mjs'
import * as analytics from './services/analytics.mjs'
import * as guest from './services/guest-audit.mjs'
import {seed} from './seed.mjs'
seed(profile())
const port=Number(process.env.PORT??4388)
const row=(s,table,id)=>{
  const item=s.get(table,id)
  ensure(item,'记录不存在',404)
  return item
}
async function api(req,name,s,b){
  const method=req.method
  const key=method+' '+name
  const p=setting('profile')
  if(key==='GET health')return {ok:true,app:'MediaDock',day:day()}
  if(key==='GET publish/preflight')return pub.preflight()
  if(key==='GET state'){
    const metrics=s.all('metrics')
    return {demo:!!s.demo,cleared:!!setting('cleared'),day:day(),platforms,profile:p,creators:pub.creators,states:pub.states,checklist:pub.checklist,
      formats:radar.formats,kinds:radar.kinds,intents:pub.intents,intel:s.all('intel_items'),topics:s.all('topics'),drafts:s.all('content_drafts'),
      benchmarks:radar.benchmarks(s),voices:s.all('audience_voices'),interactions:s.all('interactions'),metrics,analytics:analytics.report(metrics)}
  }
  if(key==='PUT profile')return profile({...p,...b})
  if(key==='POST clear-demo'){ensure(b.confirmed===true);clearDemo();return {ok:true}}
  if(s.demo&&setting('cleared'))ensure(false,'演示数据已清空，请切换真实空间',409)
  if(key==='GET guest-audit/latest')return guest.latest(s)
  if(key==='POST guest-audit/run')return guest.run(s,p,b.autoDaily===true)
  if(key==='POST guest-audit/snapshot')return guest.snapshot(s,p,b)
  if(key==='POST collect')return radar.collect(s,b)
  if(key==='POST intel/import'){
    ensure(Array.isArray(b.items)&&b.items.length>0&&b.items.length<=500)
    const items=b.items.map(x=>radar.intel({...x,platform:platform(x.platform)}))
    return tx(()=>{radar.snapshot(s,'manual',items);return items.map(x=>s.add('intel_items',x))})
  }
  if(key==='POST intel'){
    const data=radar.intel({...b,platform:platform(b.platform),source:'手动'})
    radar.snapshot(s,prefixes[keys.indexOf(data.platform)],[data])
    return s.add('intel_items',data)
  }
  if(key==='POST benchmarks')return s.add('benchmark_channels',radar.benchmark(b))
  if(key==='POST voices')return s.add('audience_voices',radar.voice(b))
  if(method==='POST'&&/^monid\/(estimate|balance|run|result)$/.test(name))return radar.monid(name.split('/')[1],b,req.headers.authorization)
  if(key==='GET topics')return s.all('topics')
  if(key==='POST topics/distill')return radar.distill(s,p,b.query)
  if(key==='POST topics/export'||key==='POST topics/prompt'){
    const list=s.all('topics').filter(t=>!b.ids||b.ids.includes(t.id))
    ensure(list.length,'暂无选题')
    return name.endsWith('export')?output('topics-'+Date.now()+'.md',list.map(radar.topicMD).join('\n\n')):output('gemini-topics-'+Date.now()+'.md',radar.deepPrompt(list,p))
  }
  if(key==='POST repurpose/import-article')return importArticle(s,b)
  if(key==='POST workshop')return tx(()=>{
    const t=b.topicId?row(s,'topics',b.topicId):s.add('topics',{title:required(b.title),notes:String(b.notes||'').slice(0,20000),
      platform:platform(b.platform||p.preferred),format:radar.formats.includes(b.format)?b.format:'图文',evidence:'自建选题 · '+day(),created:day()})
    return enter(s,t,p,b)
  })
  const [,id,action]=name.match(/^(?:drafts|interactions|metrics)\/(\d+)(?:\/(\w+))?$/)||[]
  if(name.startsWith('drafts/')&&id){
    const d=row(s,'content_drafts',id)
    if(method==='PATCH'&&!action)return saveDraft(s,id,b,p,pub.transition)
    if(method==='POST'&&action==='packet')return pub.packet(d)
    if(method==='POST'&&action==='rich')return {html:richText(required(b.body??d.body,200000),{assetDir:row(s,'topics',d.topicId).folder})}
    if(method==='POST'&&action==='prompt')return {text:refine({...d,title:b.title??d.title,body:b.body??d.body},p,row(s,'topics',d.topicId))}
  }
  if(key==='POST interactions'){
    const list=b.items||[b];ensure(Array.isArray(list)&&list.length)
    return tx(()=>list.map(item=>s.add('interactions',pub.interaction(item,p))))
  }
  if(name.startsWith('interactions/')&&id){
    const i=row(s,'interactions',id)
    if(method==='POST'&&action==='topic')return tx(()=>{
      if(i.topicId)return row(s,'topics',i.topicId)
      const t=s.add('topics',{...pub.topicFrom(i),created:day()});s.update('interactions',id,{topicId:t.id});return t
    })
    if(method==='PATCH'&&!action){
      const replies=b.regenerate?JSON.parse(pub.interaction(i,p).replies):b.replies??JSON.parse(i.replies)
      ensure(Array.isArray(replies)&&replies.length===3)
      return s.update('interactions',id,{replied:Number(!!(b.replied??i.replied)),replies:JSON.stringify(replies.map(x=>required(x,8000)))})
    }
  }
  if(name.startsWith('metrics/')&&id&&!action){
    const m=row(s,'metrics',id)
    if(method==='GET')return m
    if(method==='DELETE'){
      db.prepare('DELETE FROM metrics WHERE id=? AND demo=?').run(Number(id),s.demo)
      return {ok:true}
    }
  }
  if(method==='GET'&&['metrics','intel','benchmarks','voices','interactions','drafts'].includes(name))
    return s.all(({intel:'intel_items',benchmarks:'benchmark_channels',voices:'audience_voices',drafts:'content_drafts'})[name]||name)
  if(key==='POST metrics')return s.add('metrics',analytics.metric(b))
  if(method==='PUT'&&name.startsWith('metrics/')&&id&&!action){
    row(s,'metrics',id);return s.update('metrics',id,analytics.metric(b))
  }
  if(key==='POST metrics/import')return tx(()=>analytics.parseCSV(b.csv).map(r=>s.add('metrics',r)))
  if(key==='POST metrics/export')return analytics.csv(s.all('metrics'))
  if(key==='GET analytics')return analytics.report(s.all('metrics'))
  if(key==='POST weekly')return analytics.weekly(s.all('metrics'))
  ensure(false,'接口不存在',404)
}
async function payload(req){
  if(['GET','DELETE'].includes(req.method))return {}
  ensure(req.headers['content-type']?.split(';')[0]==='application/json','请使用 JSON',415)
  const chunks=[];let n=0
  for await(const chunk of req){n+=chunk.length;ensure(n<=4000000,'请求过大',413);chunks.push(chunk)}
  let body
  try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{ensure(false,'JSON 格式错误')}
  ensure(body&&typeof body==='object'&&!Array.isArray(body))
  return body
}
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json; charset=utf-8')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* t3: t3code:; form-action 'self'")
  try{
    const {host,origin}=req.headers
    const proxy=req.headers['x-mediadock-proxy']==='1'
    const local=port=>['127.0.0.1:'+port,'localhost:'+port]
    const hub=local(Number(process.env.CAREYDOCK_PORT||4399))
    ensure(req.socket.remoteAddress==='127.0.0.1'&&
      (local(server.address().port).includes(host)||proxy&&hub.includes(host)),'仅限本机',403)
    ensure(origin===undefined||origin==='http://'+host||proxy&&hub.some(h=>origin==='http://'+h),'来源无效',403)
    const url=new URL(req.url,'http://'+host)
    let route=url.pathname
    if(proxy&&route.startsWith('/media/'))route=route.slice('/media'.length)
    if(route==='/api/content-asset'&&req.method==='GET'){
      const {type,stream}=contentAsset(url.searchParams)
      res.setHeader('Content-Type',type)
      res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'")
      res.setHeader('Cross-Origin-Resource-Policy','same-origin')
      res.on('close',()=>stream.destroy())
      return stream.on('error',()=>res.destroy()).pipe(res)
    }
    if(route.startsWith('/api/')){
      const s=scope(req.headers['x-space']==='live'||setting('cleared')?0:1)
      const result=await api(req,route.slice(5),s,await payload(req))
      return res.end(JSON.stringify(result))
    }
    const asset=route==='/'?'index.html':route.slice(1)
    const type=mime[path.extname(asset)]
    ensure(req.method==='GET'&&type&&/^[a-z0-9-]+\.[a-z]+$/.test(asset),'资源不存在',404)
    const file=path.join(base,'workbench/public',asset)
    ensure(fs.existsSync(file),'资源不存在',404)
    res.setHeader('Content-Type',type+'; charset=utf-8')
    res.end(fs.readFileSync(file))
  }catch(e){
    res.statusCode=e.status||500
    res.end(JSON.stringify({error:e.status?e.message:e.name==='TimeoutError'?'上游请求超时':'处理失败，请检查网络、文件权限和输入'}))
  }
})
server.on('error',err=>{console.error('服务启动失败',err.message);db.close();process.exitCode=1})
server.listen(port,'127.0.0.1',()=>console.log('MediaDock http://127.0.0.1:'+server.address().port))
function close(){server.close(()=>{db.close()})}
process.once('SIGTERM',close)
process.once('SIGINT',close)
process.on('message',m=>{if(m==='close')server.close(()=>{db.close();process.disconnect()})})
