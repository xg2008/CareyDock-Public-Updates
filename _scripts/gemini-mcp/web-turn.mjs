import { setTimeout as delay } from 'node:timers/promises';
import {withMode,webMode} from './work-mode.mjs';

const page = 'https://gemini.google.com/app?hl=en';
const belongs = url => {
  try {const parsed=new URL(url); return parsed.origin==='https://gemini.google.com' && /^\/(?:u\/\d+\/)?app(?:\/|$)/.test(parsed.pathname);}
  catch {return false;}
};
const editor = '[contenteditable=true][role=textbox]';

// Runs in the Gemini tab. Read the active avatar, never addresses from chats or the account list.
function inspectAvatar(expected) {
  const missing={state:'unreadable'};
  if(location.origin!=='https://gemini.google.com') return missing;
  const addresses=new Set();
  const accountLabel=/^\s*(?:Google\s*(?:Account|账号|帐号|账户|帳戶|帳號)|Compte Google|Cuenta de Google|Google-Konto)(?=[:：\s(（]|$)/i;
  const mailbox=/[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
  for(const el of document.querySelectorAll('a[href],button[aria-label],button[title],[role="button"][aria-label],[role="button"][title],#gb iframe[title],header iframe[title],[role="banner"] iframe[title]')) {
    if(el.closest('user-query,model-response,message-content,article,[contenteditable="true"],[role="menu"],[role="listbox"],[role="dialog"]')) continue;
    if(!el.getClientRects().length || (el.checkVisibility && !el.checkVisibility({visibilityProperty:true,opacityProperty:true}))) continue;
    const labels=[el.getAttribute('aria-label') || '',el.getAttribute('title') || ''];
    let avatarLink=false;
    if(el.tagName==='A') {
      try {
        const url=new URL(el.href);
        avatarLink=url.origin==='https://accounts.google.com' && /^\/SignOutOptions\/?$/i.test(url.pathname);
      } catch {}
    }
    const header=el.closest('#gb,header,[role="banner"],bard-header,top-bar-actions');
    const chrome=header || !el.closest('main,[role="main"],article,aside,nav');
    if(!avatarLink && !(chrome && labels.some(s=>accountLabel.test(s)))) continue;
    const image=el.querySelector('img[alt]');
    if(image) labels.push(image.getAttribute('alt') || '');
    for(const label of labels) {
      for(const address of label.match(mailbox) || []) addresses.add(address.toLowerCase());
    }
  }
  if(addresses.size!==1) return missing;
  const [actual]=addresses;
  if(actual===expected) return {state:'match'};
  const [name,domain]=actual.split('@');
  return {state:'different',hint:name.slice(0,2)+'…@'+domain};
}

async function verifyAvatar(evaluate, account, signal, checkEditor=false) {
  const expected=account.trim().toLowerCase();
  const [name,domain]=expected.split('@');
  const hint=name.slice(0,2)+'…@'+domain;
  const avatar='('+inspectAvatar.toString()+')('+JSON.stringify(expected)+')';
  const expression=checkEditor
    ? `(()=>{const el=document.querySelector('${editor}');return el ? {...${avatar},empty:el.innerText.trim()===''} : {state:'loading'}})()`
    : avatar;
  const deadline=Date.now()+30000;
  let attempts=0;
  while(Date.now()<deadline) {
    signal.throwIfAborted();
    const result=await evaluate(expression);
    if(result?.state==='match') return result.empty;
    if(result?.state==='different') throw Error('Gemini 头像邮箱为 '+result.hint+'，本工位绑定为 '+hint+'。请点右上角头像核对完整邮箱，并在 CareyDock「编辑绑定」中核对浏览器配置。');
    if(result?.state!=='loading' && ++attempts>=8)break;
    await delay(attempts ? 500 : 160,undefined,{signal});
  }
  if(!attempts)throw Error('Gemini 输入框尚未就绪，请查看右侧标签。');
  throw Error('未读到 Gemini 当前头像的唯一邮箱。请点右上角头像，与 CareyDock「编辑绑定」中的邮箱（'+hint+'）核对，收起账号菜单后重试。');
}

function matchesPage(url, previous) {
  if (!belongs(url)) return false;
  const pathname=new URL(url).pathname.replace(/\/$/,'');
  return previous ? pathname===new URL(previous.url).pathname.replace(/\/$/,'') : /\/app$/.test(pathname);
}

const conversationUrl = url => belongs(url) && /^\/(?:u\/\d+\/)?app\/[\w-]+\/?$/.test(new URL(url).pathname);

export async function openTaskTab(tool, profile, previous, signal, fresh=false, snapshot) {
  const status=snapshot ?? await tool('preview_status',{});
  if (status.available===false && !status.profiles?.length) throw Error('T3 浏览器尚未就绪，请在该工位的桌面 T3 打开右侧浏览器后重试。');
  if (!status.profiles?.some(p=>p.id===profile)) throw Error('当前工位未找到绑定的浏览器配置。');
  const matches=(status.tabs || []).filter(t=>t.tabId && t.profileId===profile && matchesPage(t.url,previous));
  const usable=matches.filter(t=>t.owner!=='human' && (t.ownedByCaller===true || t.owner==='unclaimed'));
  let tab=!fresh && (usable.find(t=>t.tabId===previous?.tabId) || (usable.length===1 ? usable[0] : null));
  if(previous && matches.length && !tab) throw Error('原 Gemini 标签页正在被使用或未交还控制。请在 T3 结束手动控制后重试。');
  let opened;
  try {
    if(tab) {
      try {
        if(tab.visible && tab.ownedByCaller) {
          opened=status.tabId===tab.tabId ? status : await tool('preview_status',{tabId:tab.tabId});
        } else {
          opened=await tool('preview_open',{tabId:tab.tabId,open:true});
        }
        if(!opened.tabId && tab.visible && tab.ownedByCaller) tab=null;
      }
      catch(error){if(error.kind!=='tab-gone')throw error;tab=null;}
    }
    if(!tab) {
      // Opening with a URL waits for all resources. Navigate the verified new tab asynchronously.
      opened=await tool('preview_open',{profileId:profile,reuseExistingTab:false,open:true});
      const tabId=opened.tabId;
      if(!tabId)throw Error('未取得新标签页。');
      if(!opened.tabs?.some(t=>t.tabId===tabId && t.profileId))opened=await tool('preview_status',{tabId});
      const created=opened.tabs?.find(t=>t.tabId===tabId);
      if(opened.tabId!==tabId || created?.profileId!==profile || created.owner==='human' || opened.control?.owner==='human' || opened.dialog) {
        throw Error('无法确认新标签页的工位或控制权。');
      }
      opened=await tool('preview_navigate',{tabId,url:previous?.url || page,readiness:'none'});
      if(opened.tabId!==tabId)throw Error('目标标签页已变化。');
    }
  } catch(error) {
    throw Error((tab?'显示已有 Gemini 标签页失败。':'用绑定的浏览器配置新建 Gemini 标签页失败。')+error.message);
  }
  if (!opened.tabId || (tab && opened.tabId!==tab.tabId)) throw Error('T3 未返回目标标签页，请打开该工位的右侧浏览器后重试。');
  const id=opened.tabId;
  const deadline=Date.now()+30000;
  while(Date.now()<deadline && !opened.dialog && !opened.loadError) {
    const current=opened.tabs?.find(t=>t.tabId===id);
    const url=opened.url || current?.url;
    if(current?.profileId && (matchesPage(url,previous) || (url && url!=='about:blank' && !opened.loading && !belongs(url))))break;
    if(current?.owner==='human' || opened.control?.owner==='human')break;
    await delay(160,undefined,{signal});
    opened=await tool('preview_status',{tabId:id});
    if(opened.tabId!==id) throw Error('T3 标签页已关闭，请重新打开本工位的右侧浏览器。');
  }
  const row=opened.tabs?.find(t=>t.tabId===id);
  if (!row || row.profileId!==profile) throw Error('T3 未确认标签页属于本工位绑定的浏览器配置。');
  if (opened.dialog || opened.control?.owner==='human' || row.owner==='human') throw Error('请先处理 T3 浏览器中的弹窗，或结束手动控制后重试。');
  if (opened.loadError) throw Error('Gemini 页面加载失败，请检查该工位访问 Gemini 的网络。');
  if (!matchesPage(opened.url || row.url,previous)) {
    throw Error('目标 Gemini 页面尚未打开。请在该工位的专用浏览器配置中登录 Gemini，再重试。');
  }
  return {tabId:opened.tabId,url:opened.url || row.url};
}

// Evaluated in the bound Gemini tab. Ignore sidebar entries, chat content and consent dialogs.
function selectTaskMode(alreadyClicked) {
  const visible=el=>el.getClientRects().length>0 && (!el.checkVisibility || el.checkVisibility({visibilityProperty:true,opacityProperty:true}));
  if([...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog]')].some(visible)) return 'dialog';
  const labels=/^(?:tasks?(?: mode)?|switch to task(?: mode)?|任务(?:模式)?|任務(?:模式)?|切[换換]到(?:任务|任務)(?:模式)?)$/i;
  const controls=[...document.querySelectorAll('button,[role=button],[role=tab],[role=radio],input[type=radio]')].filter(el=>{
    if(!visible(el) || el.closest('nav,aside,[role=navigation],user-query,model-response,[contenteditable=true]'))return false;
    return [el.getAttribute('aria-label'),el.getAttribute('title'),el.innerText,el.labels?.[0]?.innerText].some(name=>labels.test(name?.trim() || ''));
  });
  if(controls.length!==1)return controls.length?'ambiguous':'missing';
  const el=controls[0];
  const states=['aria-selected','aria-checked','aria-pressed'].map(key=>el.getAttribute(key));
  if(states.includes('true') || el.checked===true)return 'ready';
  if(el.disabled || el.getAttribute('aria-disabled')==='true')return 'disabled';
  if(!alreadyClicked){el.click();return 'clicked';}
  return states.includes('false') || el.type==='radio' ? 'pending' : 'ready';
}

function pickReplyApp(names) {
  const key=s=>s.trim().replace(/^@/,'').replace(/[-\s]+/g,' ').toLowerCase();
  const options=[...document.querySelectorAll('[role=menuitem],[role=option]')].filter(el=>el.getClientRects().length && el.getAttribute('aria-disabled')!=='true');
  for (const name of names) {
    const hits=options.filter(el=>[el.getAttribute('aria-label') || '',(el.innerText || '').trim().split('\n')[0]].some(s=>key(s)===key(name)));
    if(hits.length>1) return 'ambiguous';
    if(hits.length===1){hits[0].click();return 'picked';}
  }
  return 'missing';
}

async function mentionReplyApp({evaluate,act,app,aliases,signal,preferredQuery}) {
  const names=[app,...aliases];
  const choose='('+pickReplyApp.toString()+')('+JSON.stringify(names)+')';
  const queries=[...new Set(['@','@'+app,...aliases.map(n=>/^T3 Replies /i.test(n)?'@T3':'@'+n)])];
  if(queries.includes(preferredQuery)) queries.unshift(...queries.splice(queries.indexOf(preferredQuery),1));
  let typed='';
  const draft=()=>evaluate(`document.querySelector('${editor}')?.innerText.trim()`);
  for(const query of queries) {
    signal.throwIfAborted();
    if(typed && await draft()!==typed)throw Error('Gemini 草稿已变化，请核对后重试。');
    await act('type',{selector:editor,text:query,clear:Boolean(typed)});
    typed=query;
    const deadline=Date.now()+(query==='@' ? 550 : 3000);
    do {
      signal.throwIfAborted();
      const result=await evaluate(choose);
      if(result==='picked')return query;
      if(result==='ambiguous')throw Error('Gemini 中有多个同名连接，请核对 '+app+' 后重试。');
      await delay(120,undefined,{signal});
    } while(Date.now()<deadline);
  }
  // Only remove the exact search text generated by this attempt; leave any human draft alone.
  await evaluate(`(()=>{const el=document.querySelector('${editor}');if(el?.innerText.trim()!==${JSON.stringify(typed)} || el.querySelector('[contenteditable=false]'))return false;el.focus();const r=document.createRange();r.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(r);return document.execCommand('delete')})()`);
  throw Error('Gemini 未列出本机回传连接。请在 CareyDock 点「连接 Google」，使用名称 '+app+' 授权后重试。');
}

// A homepage persisted before Enter is a delivery attempt, not a conversation permalink.
async function recoverTab(tool, profile, previous, lastReceipt, account, signal) {
  if(!previous.tabId || !/^[a-f0-9]{48}$/.test(lastReceipt || '')) return null;
  const status=await tool('preview_status',{});
  const row=status.tabs?.find(t=>t.tabId===previous.tabId && t.profileId===profile && belongs(t.url));
  if(!row || row.owner==='human' || !(row.ownedByCaller || row.owner==='unclaimed')) return null;
  let tab;
  try {tab=await openTaskTab(tool,profile,{tabId:row.tabId,url:row.url},signal,false,status);}
  catch(error) {
    signal.throwIfAborted();
    const now=await tool('preview_status',{});
    if(!now.tabs?.some(t=>t.tabId===row.tabId && t.profileId===profile)) return null;
    throw error;
  }
  if(tab.tabId!==row.tabId) return null;
  const evaluate=async expression=>(await tool('preview_evaluate',{tabId:tab.tabId,expression})).value;
  await verifyAvatar(evaluate,account,signal);
  const url=await evaluate(`[...document.querySelectorAll('user-query')].some(e=>e.textContent.includes(${JSON.stringify(lastReceipt)})) ? location.href : null`);
  return (conversationUrl(url) || matchesPage(url,null)) ? {...tab,url} : null;
}

export async function sendWebTurn({tool, profile, account, app, aliases=[], previous, lastReceipt, restoredHistory, text, receipt, persist, signal}) {
  const pending=previous && !conversationUrl(previous.url);
  let tab=pending ? await recoverTab(tool,profile,previous,lastReceipt,account,signal) : null;
  const restart=pending && !tab;
  if(!tab) tab=await openTaskTab(tool,profile,restart ? null : previous,signal,Boolean(restart));
  let tabId=tab.tabId;
  const evaluate=async expression=>(await tool('preview_evaluate',{tabId,expression})).value;
  const act=(action,extra)=>tool('preview_act',{tabId,action,...extra});
  async function until(check, message) {
    const start=Date.now();
    while(Date.now()-start<30000) {
      signal.throwIfAborted();
      const value=await check();
      if(value) return value;
      await delay(120,undefined,{signal});
    }
    throw Error(message);
  }
  let empty=await verifyAvatar(evaluate,account,signal,true);
  if (!previous || restart) {
    if (!empty) {
      if(restart) throw Error('Gemini 新标签页中已有草稿，已保留。');
      tab=await openTaskTab(tool,profile,null,signal,true);
      tabId=tab.tabId;
      if (!await verifyAvatar(evaluate,account,signal,true)) throw Error('Gemini 新标签页中已有草稿，已保留。');
    }
    let clicked=false;
    await until(async()=>{
      const state=await evaluate('('+selectTaskMode.toString()+')('+clicked+')');
      if(state==='dialog') throw Error('请在右侧 Gemini 查看并处理弹窗，然后回 T3 重试。');
      if(state==='disabled') throw Error('Gemini 的「任务」入口当前不可用。请在右侧查看网页提示。');
      if(state==='clicked')clicked=true;
      return state==='ready';
    },'未能确认 Gemini 已进入任务模式。请在右侧 Gemini 首页查看输入框旁的「任务 / Task」，如有首次使用提示，请按网页提示完成后重试。');
    empty=await verifyAvatar(evaluate,account,signal,true);
  }
  if(!empty) throw Error('Gemini 输入框中已有草稿，已保留。');
  const replyQuery=await mentionReplyApp({evaluate,act,app,aliases,signal,preferredQuery:previous?.replyQuery});
  const suffix='\n\n请把本轮完整答复（保留代码块和换行）用该应用的 save_reply 工具保存到我的本机 T3，receipt 为 '+receipt+'。';
  const history=restart ? restoredHistory?.() : '';
  const taskText=!previous || restart ? withMode(text,webMode) : text;
  await act('type',{selector:editor,text:' '+(history || '')+taskText+suffix});
  const ready=await evaluate(`document.querySelector('${editor}')?.innerText.includes(${JSON.stringify(receipt)}) && (${inspectAvatar.toString()})(${JSON.stringify(account.trim().toLowerCase())}).state==='match'`);
  if(ready!==true) throw Error('未确认输入完整或当前账号已变化，已停止本轮发送。');
  signal.throwIfAborted();
  const session={tabId,url:tab.url,replyQuery};
  persist(session,true); // Record the attempt before sending. A timeout must never duplicate a human turn.
  await act('press',{key:'Enter'});
  if(conversationUrl(tab.url))return session;
  // The MCP receipt can arrive before the SPA changes its URL. Let the caller wait for it.
  let current;
  try {current=await evaluate('location.href');} catch(error) {signal.throwIfAborted();}
  if(conversationUrl(current)) {
    session.url=current;
    persist(session,true);
  }
  return session;
}
