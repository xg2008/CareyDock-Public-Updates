// Shared by the offline phone preview and the server's clipboard endpoint.
export const escapeHTML=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const imagePattern=/!\[([^\]\n]*)\]\((?:\.\/)?(assets\/[^()\n]+?\.(?:png|jpe?g|gif|webp|svg))\)/gi
function inline(s){
  return escapeHTML(s).replace(/`([^`]+)`|\*\*([^*]+)\*\*/g,(_,code,bold)=>code
    ?`<code style="color:#ad4760;background:#f5f5f7;border-radius:4px;padding:2px 4px;font-size:.92em">${code}</code>`
    :`<strong style="color:#195ba7">${bold}</strong>`)
}
const cells=line=>line.replace(/^\||\|$/g,'').split('|').map(x=>x.trim())
const listItem=/^([-*+]|\d+[.)])\s+(.+)$/
const heading=/^(#{1,3})\s+(.+)$/
const paragraph=text=>`<p style="margin:0 0 1em;line-height:inherit;color:inherit">${inline(text)}</p>`
function tableRow(row,tag){
  return '<tr>'+cells(row).map(cell=>`<${tag} style="border:1px solid #dce5f0;padding:6px;white-space:normal;position:static;overflow-wrap:anywhere;${tag==='th'?'background:#eef5fc':''}">${inline(cell)}</${tag}>`).join('')+'</tr>'
}
function illustrated(line,assetDir,images,gallery){
  let start=0,html=''
  for(const match of line.matchAll(imagePattern)){
    const [,alt,file]=match
    if(/[\\:]|(?:^|\/)\.{1,2}\//.test(file))continue
    const before=line.slice(start,match.index).trim()
    if(before)html+=paragraph(before)
    start=match.index+match[0].length
    const src=assetDir?'./api/content-asset?dir='+encodeURIComponent(assetDir.toWellFormed())+'&file='+file.split('/').map(x=>encodeURIComponent(x.toWellFormed())).join('/'):''
    const caption=escapeHTML(alt)
    const image=src?`<img src="${escapeHTML(src)}" alt="${caption}" style="display:block;width:100%;height:auto;border-radius:12px">`
      :'<span class="missing-image">填写图片目录后预览配图</span>'
    images.push({src,alt})
    if(!gallery)html+=`<figure style="margin:1.4em 0">${image}${alt?`<figcaption style="text-align:center;color:#818792;font-size:13px;line-height:1.6;margin-top:8px">${caption}</figcaption>`:''}</figure>`
  }
  return html+(line.slice(start).trim()?paragraph(line.slice(start).trim()):'')
}
export function renderArticle(markdown,{assetDir='',gallery=false,size=16,title=''}={}){
  const lines=markdown.replace(/\r\n?/g,'\n').split('\n').map(x=>x.trim())
  // Only the workshop's generated header is editorial material.
  if(lines[0]==='## 三个备选标题'&&lines.includes('---'))lines.splice(0,lines.indexOf('---')+1)
  const first=lines.findIndex(Boolean)
  if(title&&lines[first]==='# '+title)lines[first]=''
  const out=[],images=[]
  for(let i=0;i<lines.length;i++){
    const line=lines[i]
    if(!line)continue
    const h=line.match(heading),item=line.match(listItem)
    if(h){
      const level=h[1].length
      out.push(`<h${level} style="font-weight:700;font-size:${[0,1.39,1.22,1.08][level]}em;line-height:1.5;color:#17293e;border-left:4px solid #3478da;padding-left:11px;margin:1.45em 0 .75em">${inline(h[2])}</h${level}>`)
    }else if(/^(-{3,}|\*{3,}|_{3,})$/.test(line)){
      out.push('<hr style="border:0;border-top:1px solid #e2e7ee;margin:1.6em 0">')
    }else if(line.startsWith('>')){
      const quotes=[line]
      while(lines[i+1]?.startsWith('>'))quotes.push(lines[++i])
      out.push(`<blockquote style="margin:1em 0 1.4em;background:#f5f6f8;padding:13px 16px;border-radius:10px;color:#606873;line-height:1.8;font-size:.94em">${quotes.map(x=>inline(x.slice(1).trim())).join('<br>')}</blockquote>`)
    }else if(item){
      const ordered=/^\d/.test(item[1]),tag=ordered?'ol':'ul'
      out.push(`<${tag} style="padding-left:1.5em;margin:0 0 1.25em">`)
      for(;i<lines.length;i++){
        const entry=lines[i].match(listItem)
        if(!entry||/^\d/.test(entry[1])!==ordered)break
        out.push(`<li style="margin:.35em 0">${inline(entry[2])}</li>`)
      }
      i--
      out.push(`</${tag}>`)
    }else if(line.includes('|')&&lines[i+1]?.includes('|')&&cells(lines[i+1]).every(x=>/^:?-{3,}:?$/.test(x))){
      out.push('<table style="border-collapse:collapse;width:100%;table-layout:fixed;font-size:.85em;line-height:1.6;margin:1em 0"><thead>',tableRow(line,'th'),'</thead><tbody>')
      i++
      while(lines[i+1]?.includes('|'))out.push(tableRow(lines[++i],'td'))
      out.push('</tbody></table>')
    }else out.push(illustrated(line,assetDir,images,gallery))
  }
  return {images,html:`<section class="md-prose" style="font-size:${size===18?18:16}px;line-height:1.88;color:#303541;letter-spacing:.45px;overflow-wrap:anywhere">${out.join('')}</section>`}
}
export const richText=(markdown,options)=>renderArticle(markdown,options).html
