import {day,keys,platforms,platform,required,integer,ensure,output,stats} from '../common.mjs'
import {formats} from './radar.mjs'
export const fields=['topic','platform','title','date','format','views','likes','saves','comments','follows']
const labels=['选题','平台','标题','日期','形态','曝光','点赞','收藏','评论','增粉']
export function metric(b){
  const p=keys.find(k=>platforms[k]===b.platform)||platform(b.platform)
  ensure(formats.includes(b.format),'形态应为图文、短视频、长文或串帖')
  ensure(/^\d{4}-\d\d-\d\d$/.test(b.date)&&Number.isFinite(Date.parse(b.date))&&new Date(b.date).toISOString().startsWith(b.date),'日期无效')
  return {topic:required(b.topic),platform:p,title:required(b.title||b.topic,1000),date:b.date,format:b.format,
    ...Object.fromEntries(fields.slice(5).map(k=>[k,integer(b[k])]))}
}
export function csv(rows){
  const escape=v=>'"'+String(v).replace(/^([=+\-@\t\r])/,"'$1").replaceAll('"','""')+'"'
  return output('metrics-'+Date.now()+'.csv','\uFEFF'+[labels,...rows.map(r=>fields.map(k=>k==='platform'?platforms[r.platform]:r[k]))].map(row=>row.map(escape).join(',')).join('\r\n'))
}
export function parseCSV(text){
  const data=required(text,2000000).replace(/^\uFEFF/,'')+'\n'
  let cell='',row=[],quoted=false
  const rows=[]
  for(let i=0;i<data.length;i++){
    const c=data[i]
    if(c==='"'){
      if(quoted&&data[i+1]==='"'){cell+='"';i++}
      else quoted=!quoted
    }else if(!quoted&&(c===','||c==='\n')){
      row.push(cell.trim());cell=''
      if(c==='\n'){if(row.some(Boolean))rows.push(row);row=[]}
    }else cell+=c
  }
  ensure(!quoted&&rows.length>1,'CSV 为空或引号未关闭')
  const head=rows.shift().map(h=>fields[labels.indexOf(h)]||h)
  ensure(fields.every(f=>head.includes(f)),'请使用导出表头：'+labels.join(','))
  return rows.map((row,i)=>{
    ensure(row.length===head.length,'第 '+(i+2)+' 行列数有误')
    try{return metric(Object.fromEntries(head.map((k,j)=>[k,row[j]])))}catch(e){ensure(false,'第 '+(i+2)+' 行：'+e.message)}
  })
}
function aggregate(rows){
  const sums=Object.fromEntries(fields.slice(5).map(f=>[f,rows.reduce((n,r)=>n+r[f],0)]))
  return {...sums,...stats(rows.map(r=>r.views)),count:rows.length,
    rate:sums.views?(sums.likes+sums.comments+sums.saves)/sums.views:0,
    ratio:sums.likes?sums.saves/sums.likes:null}
}
export function report(rows){
  const week=rows.filter(r=>r.date>=day(6)&&r.date<=day())
  const topics=Array.from(new Set(rows.map(r=>r.topic))).map(topic=>{
    const group=rows.filter(r=>r.topic===topic)
    return {topic,views:keys.map(k=>{const g=group.filter(r=>r.platform===k);return g.length?aggregate(g).views:null})}
  })
  return {totals:aggregate(rows),week:aggregate(week),topics,
    platforms:keys.map(k=>({platform:k,...aggregate(rows.filter(r=>r.platform===k))})),
    trend:Array.from({length:7},(_,i)=>({date:day(6-i),...aggregate(week.filter(r=>r.date===day(6-i)))})),
    formats:formats.map(f=>({name:f,count:rows.filter(r=>r.format===f).length}))}
}
export function weekly(rows){
  const recent=rows.filter(r=>r.date>=day(6)&&r.date<=day())
  const {week:w,platforms:ps,topics}=report(recent)
  const best=recent.sort((a,b)=>b.views-a.views)[0]
  const wins=recent.filter(r=>r.saves>r.likes)
  const md=s=>s.replaceAll('|','｜').replaceAll('\n',' ')
  return output('weekly-'+day()+'-'+Date.now()+'.md',`# 周度运营复盘报告\n\n${day(6)} 至 ${day()}（北京时间，按发布日期）\n
本周 ${w.count} 篇，曝光 ${w.views}，点赞 ${w.likes}，收藏 ${w.saves}，评论 ${w.comments}，增粉 ${w.follows}，互动率 ${(w.rate*100).toFixed(2)}%。

## 平台对照

平台 | 篇数 | 曝光中位数 | 最高 | 互动率 | 藏赞比
---|---:|---:|---:|---:|---:
${ps.map(r=>[platforms[r.platform],r.count,r.median,r.max,(r.rate*100).toFixed(2)+'%',r.ratio?.toFixed(2)??'—'].join(' | ')).join('\n')}

## 同题五端曝光

选题 | ${Object.values(platforms).join(' | ')}
---|---:|---:|---:|---:|---:
${topics.map(t=>[md(t.topic),...t.views.map(x=>x??'—')].join(' | ')).join('\n')}

## 下周行动

${best?'曝光最高的是《'+best.title+'》（'+best.views+'）。保留开场，测试另一种内容形态。':'本周暂无数据，请先登记单篇指标。'}
${wins.length?'收藏高于点赞的内容可拆成清单或系列：'+wins.map(r=>r.title).join('、'):'暂未观察到收藏高于点赞的样本。'}
`)
}
