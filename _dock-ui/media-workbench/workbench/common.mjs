import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'

export const base=fileURLToPath(new URL('../',import.meta.url))
export const dataRoot=path.resolve(process.env.MEDIADOCK_DATA_ROOT||process.env.MEDIA_ROOT||base)
export const root=dataRoot
// When the Hub supplies a root, inherited legacy overrides must not split its data.
const legacy=process.env.MEDIADOCK_DATA_ROOT?{}:process.env
export const dbPath=path.resolve(legacy.DB_PATH||path.join(dataRoot,'data/studio.db'))
export const dirs={
  content:path.resolve(legacy.CONTENT_DIR||path.join(root,'content')),
  exports:path.resolve(legacy.EXPORTS_DIR||path.join(root,'exports')),
  data:path.dirname(dbPath),
  docs:legacy.DB_PATH?path.join(path.dirname(dbPath),'docs'):path.join(dataRoot,'docs')
}
export const platforms={
  xiaohongshu:'小红书',douyin_shipinhao:'抖音·视频号',wechat:'微信公众号',bilibili:'B站',x_youtube:'X·YouTube'
}
export const keys=Object.keys(platforms)
export const prefixes=['xhs','dy','wx','bili','x']
export const day=(ago=0)=>new Date(Date.now()+28800000-ago*86400000).toISOString().slice(0,10)
export function ensure(ok,message='请求参数无效',status=400){
  if(!ok) throw Object.assign(new Error(message),{status})
}
export function required(v,max=500){
  ensure(typeof v==='string'&&v.trim()&&v.length<=max,'请填写有效文本，最多 '+max+' 字')
  return v.trim()
}
export function integer(x){
  const n=Number(x)
  ensure((typeof x==='number'||typeof x==='string'&&x.trim())&&Number.isSafeInteger(n)&&n>=0,'请输入非负整数')
  return n
}
export function platform(p){ensure(keys.includes(p),'请选择平台');return p}
export function httpUrl(s){
  ensure(URL.canParse(s)&&/^https?:\/\//i.test(s)&&!new URL(s).username&&!new URL(s).password,'链接需为 http(s) 网址')
  return new URL(s).href
}
export function write(file,data){
  const [dir,...parts]=file.split('/')
  const full=path.join(dirs[dir]||path.join(root,dir),...parts)
  fs.mkdirSync(path.dirname(full),{recursive:true})
  const temp=full+'.'+randomUUID()+'.tmp'
  fs.writeFileSync(temp,typeof data==='string'?data:JSON.stringify(data,null,2),'utf8')
  fs.renameSync(temp,full)
  return file.replaceAll('\\','/')
}
export function output(name,data){
  return {file:write('exports/'+name,data),text:typeof data==='string'?data:JSON.stringify(data,null,2)}
}
export function stats(numbers){
  const a=[...numbers].sort((a,b)=>a-b), n=a.length
  return {median:n?(a[(n-1)>>1]+a[n>>1])/2:0,max:a.at(-1)||0}
}
