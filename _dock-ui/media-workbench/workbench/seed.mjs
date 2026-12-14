import {keys,day} from './common.mjs'
import {scope,tx,setting} from './db.mjs'
import {enter,sync} from './services/repurpose.mjs'
import {interaction} from './services/publish.mjs'
import {kinds,formats} from './services/radar.mjs'
const samples=[
 ['我把周报交给了 AI，每周省下 3 小时',0,0,'同类笔记收藏 8,642 次，评论区有 126 人求模板','把每天的进度放进表格，保留日期和交付物\n让 AI 按结果、问题、计划三栏归纳\n对照原表逐条核对数字，补上下一步负责人'],
 ['用 3 个 AI 工具，把一张照片做成电影短片',1,1,'同类视频播放 128.6 万，是对标账号中位数的 4.2 倍','用修图工具延展照片边缘\n让图生视频模型做缓慢推进运镜\n剪辑时加入环境音，保留开头原图做对比'],
 ['从零搭建个人知识库，我的 Notion + AI 工作流',2,2,'对标文章阅读 6.8 万，读者高频提问「如何分类」','建立收件箱存放原文和出处\n只让模型提取问题和关键词\n用一条真实问题测试能否搜回原文'],
 ['别再盲写提示词了！实测 5 种 AI 绘图技巧',3,1,'同类教程播放 42.3 万，收藏量是点赞量的 1.6 倍','固定种子和画面比例\n依次改变主体、构图、光线、材质、镜头\n并排展示五种结果，标记变化位置'],
 ['一个人如何把播客拆成一周的社媒内容',4,3,'同类串帖获 3,912 次互动，34 人求完整流程','导出逐字稿和时间码\n选出三个观点分别改写\n回听原音核对上下文'],
 ['给设计师的 AI 配色练习，附色卡',0,0,'同类笔记 5,410 收藏，62 条评论求色卡','从参考照片取三个主色\n用辅助色区分层次\n检查小字对比度'],
 ['手机剪辑也能做出丝滑转场',1,1,'对标作品曝光 36 万，教程提问 84 条','对齐主体位置\n动作中间切镜头\n关闭特效先看节奏'],
 ['小团队怎么用 AI 做选题周会',2,2,'同题文章阅读 4.3 万，互动 1,762 次','汇总上周评论\n按问题分组去重\n每组挑一个可验证假设'],
 ['本地字幕工具横评，谁更懂中文？',3,1,'同类对比视频播放 27.2 万，求推荐 78 次','准备授权语音样本\n比较标点和专有名词\n记录每分钟纠错耗时'],
 ['把 Figma 设计稿变成可复用的组件库',4,3,'相关视频展示 18.6 万，互动 5,913 次','收集重复的卡片\n抽取变量和变体\n换长文案测试布局']
]
export function seed(p){
  if(setting('initialized'))return
  const s=scope(1)
  tx(()=>{
    const topics=[...samples].reverse().map(([title,k,f,evidence,notes])=>s.add('topics',{title,platform:keys[k],format:formats[f],evidence,notes,created:day()})).reverse()
    const names=['小林效率手记','光影实验室','数字生活实验室','像素研究员','Studio Notes']
    const titles=['会议录音转行动清单','从草图到产品海报','零基础剪辑工作流','用 AI 读长报告','如何整理灵感碎片','封面设计的留白技巧','个人网站搭建笔记','我的日报模板','自动生成双语字幕','低成本搭建拍摄角','一条指令整理收件箱','短视频脚本拆解','创作者的素材库','AI 修图前后对比','做一份可以复用的简历']
    keys.forEach((platform,i)=>{
      const med=[56000,306200,22500,128000,42000][i]
      s.add('benchmark_channels',{platform,name:names[i],views:JSON.stringify([med/2,med,med*3,med*2,med/4]),engagement:'[1260,5921,4187,8821,2460]'})
      kinds.forEach((kind,j)=>s.add('audience_voices',{platform,kind,message:['刚入门，从哪一步开始？','生成结果总是不稳定','有没有免费的替代工具？','求一份可编辑的模板'][j],count:[86,34,67,126][j]-i*5}))
      for(let j=0;j<[26,32,18,23,21][i];j++){
        const t=samples[i+(j%2)*5],views=Math.round(med*(0.3+((j*7+i*5+j*j*3)%19)/10))
        s.add('intel_items',{platform,title:j<15?titles[j]+'｜'+['方法拆解','60 秒演示','幕后笔记','上手实测','Workflow'][i]:t[0]+' · '+(j-14),source:names[i],views,engagement:Math.floor(views*.058),url:'',notes:t[4],date:day(j%14)})
      }
      for(let j=0;j<7;j++){
        const t=samples[j],views=Math.floor(med*(.17+((i*3+j*5)%11)*.074))
        s.add('metrics',{topic:t[0],title:t[0],date:day(j),platform,format:formats[[0,1,2,1,3][i]],views,likes:Math.round(views*.036),saves:Math.round(views*(i===0||j===3?.052:.019)),comments:Math.round(views*.005),follows:Math.round(views*.002)})
      }
      s.add('interactions',interaction({platform,kind:i===1?'私信':'评论',message:['周报模板怎么导入？求一份教程！','小团队落地这套流程，如何咨询报价？','分类不准，导入长文就报错。','对照图特别直观，已收藏！','可以出一期完整的剪辑教程吗？'][i]},p))
    })
    for(const [j,t] of topics.slice(0,3).entries()){
      const {drafts}=enter(s,t,p)
      for(const [i,d] of drafts.entries())if(j>0)s.update('content_drafts',d.id,{status:j===2?'published':i<2?'in_platform_draft':'ready',schedule:day(j===2?1:-1)+'T'+(12+i)+':30'})
      sync(s,t.id)
    }
    setting('initialized',true)
  })
}
