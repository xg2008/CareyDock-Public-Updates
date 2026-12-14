import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

const skill=fileURLToPath(new URL('../../_plugins/agy-plugin-careydock/skills/careydock-orchestrator/SKILL.md',import.meta.url));
export const mode='以 CareyDock 模式开始任务。先读 careydock-orchestrator，调用 careydock_control_policy 核对本机分工。可交网页的文字工作优先使用 careydock_dispatch_gemini_web，按原编号收回结果。仅在用户要求和已有授权内执行，账号不符或额度不足时记录断点并暂停，不跨号。换号、新连接、付费、外发、上线和终审需本人确认。后续追问沿用本任务。';
export const webMode='以 CareyDock 模式开始任务。你是当前工位的 Gemini 网页协作端，按本轮分工完成并回传结果。不切换账号，不代替用户授权或终审。';
export const directive='- 仅在已接入 CareyDock 的 T3 客户端中，新任务默认'+mode+' 用户无需输入启动口令。手册路径为 `'+skill+'`。';

// Serialized into T3. Keep these functions self-contained and use only the outbound text.
export function withMode(text,rule,raw=text) {
  if (/^\s*\/|以\s*careydock\s*模式开始任务|(?:不要|不用|禁用|不使用|关闭|跳过|退出)\s*(?:使用|启用|进入)?\s*careydock/i.test(raw)) return text;
  return text+'\n\n'+rule;
}

export function startsTask(message,thread,run,runs,commands) {
  if (message.createdBy!=='user' || message.role!=='user' || message.scheduledTaskId!=null ||
      message.notification || message.delegatedCompletion || thread.delegatedFrom) return false;
  return run.freshContext===true || !runs.some(previous=>
    previous.ordinal<run.ordinal && previous.providerThreadId===run.providerThreadId &&
    previous.status==='completed' && !commands.has(previous.userMessageId));
}

// Upgrade the existing managed block only. Keep other instructions and profiles intact.
export function refreshMode(home=os.homedir()) {
  const providers=path.join(home,'.t3','userdata','providers','antigravity');
  const targets=[path.join(home,'.codex','AGENTS.md'),path.join(home,'.gemini','config','GEMINI.md')];
  if(fs.existsSync(providers)) for(const entry of fs.readdirSync(providers,{withFileTypes:true})) {
    if(entry.isDirectory()) targets.push(path.join(providers,entry.name,'config','GEMINI.md'));
  }
  for(const file of targets) {
    if(!fs.existsSync(file) || !fs.lstatSync(file).isFile()) continue;
    const before=fs.readFileSync(file,'utf8');
    const after=before.replace(/<!-- CAREYDOCK-WORKFLOW-START -->\r?\n[\s\S]*?<!-- CAREYDOCK-WORKFLOW-END -->/,block=>{
      const nl=block.includes('\r\n')?'\r\n':'\n';
      const lines=block.split(nl).filter(line=>!line.startsWith('- 仅在已接入 CareyDock 的 T3 客户端中，新任务默认'));
      lines.splice(-1,0,directive);
      return lines.join(nl);
    });
    if(before===after) continue;
    const tmp=file+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,after,{flag:'wx',mode:0o600});
      if(fs.readFileSync(file,'utf8')!==before) throw Error('规则正在修改，请重试。');
      fs.copyFileSync(file,file+'.careydock-'+randomUUID()+'.bak',fs.constants.COPYFILE_EXCL);
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
  }
}
