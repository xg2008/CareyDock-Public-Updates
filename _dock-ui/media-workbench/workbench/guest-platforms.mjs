import {ensure,httpUrl} from './common.mjs'

export const labels={xiaohongshu:'小红书',douyin:'抖音',shipinhao:'视频号',wechat:'微信公众号',bilibili:'B站',x:'X',youtube:'YouTube'}
const hosts={
  xiaohongshu:['xiaohongshu.com','www.xiaohongshu.com','xhslink.com'],
  douyin:['douyin.com','www.douyin.com','v.douyin.com','m.douyin.com'],
  shipinhao:['channels.weixin.qq.com','weixin.qq.com','mp.weixin.qq.com'],
  wechat:['mp.weixin.qq.com','weixin.qq.com'],
  bilibili:['space.bilibili.com'],
  x:['x.com','www.x.com','twitter.com','www.twitter.com'],
  youtube:['youtube.com','www.youtube.com','m.youtube.com']
}
export function linkFor(platform,value){
  ensure(Object.hasOwn(labels,platform)&&typeof value==='string'&&value.length<=2048,'主页配置无效')
  const link=value.trim()
  if(!link)return ''
  if(platform==='shipinhao'&&!/[:/\\]/.test(link)&&link.length<=100)return link
  const url=new URL(httpUrl(link))
  const valid=hosts[platform].includes(url.hostname)&&!url.port&&
    ![...url.searchParams.keys()].some(k=>/^(access_token|token|authorization|cookie|sessionid|password|pass_ticket|authkey)$/i.test(k))
  ensure(valid,'请填写'+labels[platform]+'的公开主页或分享链接，不要包含登录凭据')
  if(platform==='bilibili')ensure(/^\/\d+(?:\/|$)/.test(url.pathname),'请使用 space.bilibili.com/数字ID')
  if(platform==='x')ensure(/^\/[a-z0-9_]{1,15}\/?$/i.test(url.pathname),'请使用 x.com/用户名')
  if(platform==='youtube')ensure(/^\/(?:@[^/]+|channel\/UC[\w-]+)(?:\/|$)/.test(url.pathname),'请使用 YouTube 的 /@用户名 或 /channel/UC… 链接')
  return link
}
export function platformLinks(input={}){
  ensure(input&&typeof input==='object'&&!Array.isArray(input),'请填写平台主页')
  return Object.fromEntries(Object.keys(labels).map(k=>[k,linkFor(k,input[k]??'')]))
}
