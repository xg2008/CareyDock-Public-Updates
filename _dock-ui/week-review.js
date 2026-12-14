(()=>{
  const button=document.querySelector('#weekReview');
  if(!button)return;
  const dialog=document.createElement('dialog');
  dialog.id='cdWeek';
  dialog.innerHTML=`<style>
#cdWeek{border:1px solid #8886;border-radius:18px;width:min(1080px,96vw);max-width:96vw;max-height:91vh;background:light-dark(#fcfcfd,#20242b);color:light-dark(#20242b,#eee);padding:0;box-shadow:0 18px 70px #0004;color-scheme:light}
html[data-theme=dark] #cdWeek{color-scheme:dark}
#cdWeek[open]{display:flex;flex-direction:column}
#cdWeek::backdrop{background:#12182888}
#cdWeek :is(header,footer,.toolbar){display:flex;gap:9px;align-items:center;flex-wrap:wrap;padding:12px 18px}
#cdWeek header{border-bottom:1px solid #8884}
#cdWeek b{font-size:17px;margin-right:auto}
#cdWeek small{font-size:12px;line-height:1.6;opacity:.85}
#cdWeek :is(select,input,textarea,button){font:inherit;color:inherit;border-radius:7px;padding:6px;border:1px solid #8886;background:transparent;max-width:100%;min-width:0}
#cdWeek option{background:Canvas;color:CanvasText}
#cdWeek button{cursor:pointer;padding:6px 12px}
#cdWeek [data-save]{background:#166e58;color:white}
#cdWeek .list{padding:0 18px;overflow:auto;min-height:80px}
#cdWeek .task{display:grid;grid-template-columns:54px 115px 120px 1fr 70px 70px 80px;align-items:center;gap:8px;padding:9px 0;border-top:1px solid #8883}
#cdWeek .task:has(input:not(:checked)[type=checkbox]){opacity:.58}
#cdWeek textarea{resize:vertical;min-height:58px;line-height:1.5}
#cdWeek footer{border-top:1px solid #8884}
#cdWeek [role=status]{margin-right:auto;max-width:650px}
#cdWeek summary{cursor:pointer;padding:10px 0}
#cdWeek p{font-size:13px;line-height:1.6;margin:5px 0}
@media(max-width:860px){#cdWeek .task{grid-template-columns:auto 1fr 1fr}#cdWeek textarea{grid-row:3;grid-column:1/-1}#cdWeek .task input[type=number]{grid-column:2/-1}}
</style><header><b>周计划审阅</b><button data-prev>上周</button><strong></strong><button data-next>下周</button><button data-close>关闭</button></header>
<div class="toolbar"><select aria-label="筛选工位"></select><button data-add>＋ 加任务</button><small></small></div>
<div class="list"></div><footer><small role="status"></small><button data-save>保存草稿</button></footer>`;
  document.body.append(dialog);
  const q=s=>dialog.querySelector(s), area=q('.list'), msg=q('[role=status]'), filter=q('.toolbar select');
  let data,monday,dirty=false,busy=false;
  const day=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  function shift(date,n){const d=new Date(date+'T12:00:00');d.setDate(d.getDate()+n);return day(d)}
  async function request(body){
    const res=await fetch('/api/workbench/week-review',{method:'POST',headers:{'Content-Type':'application/json','X-CareyDock-Week':'1'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
    const result=await res.json();if(!res.ok) throw Error(result.error);return result;
  }
  function summary(){
    const included=data.rows.filter(t=>t.include&&(!filter.value||filter.value===t.machineId));
    q('.toolbar small').textContent='草稿选中 '+included.length+' 项，共 '+included.reduce((n,t)=>n+(t.minutes||0),0)+' 分钟。取消勾选可暂缓。';
  }
  function node(tag,text){const el=document.createElement(tag);if(text)el.textContent=text;return el}
  function draw(){
    area.replaceChildren();
    const matches=r=>!filter.value||filter.value===r.machineId;
    const label=id=>data.labels[id]?.[0]||id;
    const current=data.current.filter(matches);
    area.append(node('p','工作台已有 '+current.length+' 项。'+(data.release?'已发布 '+data.release+'，下方可另存调整草稿。':'草稿仅在本机保存。')));
    for(const r of current)area.append(node('p',r.date.slice(5)+' · '+label(r.machineId)+' · '+(r.stars??3)+' 星 · '+r.title));
    const previous=(data.history||[]).filter(matches);
    if(previous.length){
      const details=node('details');details.append(node('summary','查看上周原始记录（'+previous.length+' 条，主控工作站工作台）'));
      for(const r of previous)details.append(node('p',r.date.slice(5)+' · '+label(r.machineId)+' · '+r.status+' · '+r.title));
      area.append(details);
    }
    for(const r of data.rows.filter(matches)){
      const line=node('div');line.className='task';
      function field(tag,key,name,opts){
        const el=node(tag);el.title=name;el.setAttribute('aria-label',name);
        if(opts)for(const [value,text] of opts)el.add(new Option(text,value));
        if(key==='minutes'){el.type='number';el.min=r.waitingReply?0:5;el.max=720;el.disabled=!!r.waitingReply}
        if(key==='include'){el.type='checkbox';el.checked=r.include}
        else el.value=r[key];
        el.oninput=()=>{if(key==='machineId')delete r.channel;r[key]=key==='include'?el.checked:key==='minutes'?el.valueAsNumber:key==='stars'?Number(el.value):el.value;dirty=true;msg.textContent='修改尚未保存';summary()};
        line.append(el);return el;
      }
      const check=field('input','include','纳入草稿');const wrap=node('label');wrap.append(check,' 纳入');line.prepend(wrap);
      field('select','machineId','工位',Object.keys(data.labels).map(k=>[k,label(k)]));
      field('select','date','工作日期',data.dates.map((d,i)=>[d,d.slice(5)+' 周'+'一二三四五六日'[i]]));
      const title=field('textarea','title','任务与交付物');title.maxLength=320;title.placeholder='填写任务及交付物';
      r.stars??=r.priority==='P0'?5:r.priority==='P2'?2:3;
      field('select','stars','项目星级',[5,4,3,2,1].map(k=>[k,k+' 星']));
      field('select','priority','优先级',['P0','P1','P2'].map(k=>[k,k]));
      field('input','minutes','预计分钟数');area.append(line);
    }
    summary();
  }
  const leave=()=>!busy&&(!dirty||confirm('放弃尚未保存的修改？'));
  async function load(date){
    if(!leave())return;
    busy=true;msg.textContent='读取中…';q('[data-save]').disabled=true;area.inert=true;
    try{
      const next=await request({action:'read',monday:date});
      data=next;monday=date;dirty=false;
      q('strong').textContent=monday+' 至 '+data.dates[6].slice(5);
      filter.replaceChildren(new Option('全部电脑',''));
      for(const [id,[name]] of Object.entries(data.labels))filter.add(new Option(name,id));
      draw();area.scrollTop=0;msg.textContent='时长单位为分钟。保存不会派发任务或上传。';
    }catch(e){msg.textContent=e.message}
    finally{busy=false;area.inert=false;q('[data-save]').disabled=!data}
  }
  filter.onchange=()=>{if(!busy&&data)draw()};
  q('[data-add]').onclick=()=>{
    if(!data||busy)return;
    data.rows.push({id:crypto.randomUUID(),machineId:filter.value||'office-a',date:monday,title:'',minutes:60,stars:3,priority:'P1',include:true});
    dirty=true;draw();area.lastChild.querySelector('textarea').focus();msg.textContent='修改尚未保存';
  };
  q('[data-save]').onclick=async()=>{
    if(busy||!data)return;
    busy=true;area.inert=true;
    try{
      const rows=data.rows.filter(r=>r.include||r.title.trim());
      const result=await request({action:'save',monday,rows,revision:data.revision});
      data.revision=result.revision;data.rows=rows;dirty=false;draw();msg.textContent='草稿已保存在本机，尚未发布。';
    }catch(e){msg.textContent=e.message}
    finally{busy=false;area.inert=false}
  };
  q('[data-prev]').onclick=()=>monday&&load(shift(monday,-7));
  q('[data-next]').onclick=()=>monday&&load(shift(monday,7));
  q('[data-close]').onclick=()=>{if(leave())dialog.close()};
  dialog.oncancel=e=>{if(!leave())e.preventDefault()};
  dialog.onclose=()=>{dirty=false};
  button.onclick=()=>{
    const now=new Date(),date=day(now);
    const param=new URLSearchParams(location.search).get('week');
    dialog.showModal();
    load(param&&/^\d{4}-\d\d-\d\d$/.test(param)?param:shift(date,now.getDay()===0?1:1-now.getDay()));
  };
  if(new URLSearchParams(location.search).has('week'))button.click();
})();