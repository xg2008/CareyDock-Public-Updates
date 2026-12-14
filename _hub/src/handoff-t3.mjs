import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const prefix = 'orchestration_v2_projection_';
const require = createRequire(import.meta.url);

function readDatabase(userdata, read) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(userdata, 'statev2.sqlite'), {readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN');
    return read(db);
  } finally {
    db.close();
  }
}

export function projects(userdata) {
  return readDatabase(userdata, db => db.prepare(
    'SELECT p.project_id AS id, p.title, p.workspace_root AS root, count(t.thread_id) AS threads ' +
    'FROM projection_projects p LEFT JOIN '+prefix+'threads t ON p.project_id=t.project_id AND t.deleted_at IS NULL ' +
    'WHERE p.deleted_at IS NULL GROUP BY p.project_id ORDER BY p.updated_at DESC'
  ).all());
}

export function conversations(userdata) {
  return readDatabase(userdata, db => db.prepare(`
    SELECT t.thread_id AS id, t.project_id AS projectId, t.title, t.updated_at AS updated,
           coalesce(nullif(json_extract(t.payload_json,'$.worktreePath'),''),p.workspace_root) AS root
    FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL
    ORDER BY t.updated_at DESC, t.thread_id
  `).all());
}

export function busy(userdata) {
  return readDatabase(userdata, db => !!db.prepare(
    "SELECT 1 FROM "+prefix+"runs WHERE status IN ('running','queued','pending','starting','waiting') LIMIT 1"
  ).get());
}

export function transcript(userdata, projectId, threadId=null) {
  const result = readDatabase(userdata, db => {
    const threads = db.prepare('SELECT thread_id, title, payload_json FROM '+prefix+
      'threads WHERE project_id=? AND deleted_at IS NULL AND (? IS NULL OR thread_id=?) '+
      'ORDER BY updated_at DESC, thread_id').all(projectId,threadId,threadId);
    if (threadId!==null && threads.length!==1) throw Error('对话已变更，请重新选择。');
    const messages = db.prepare('SELECT payload_json FROM '+prefix+'messages WHERE thread_id=? ORDER BY created_at,rowid');
    const items = db.prepare('SELECT payload_json,inline_work_output FROM '+prefix+'turn_items WHERE thread_id=? ORDER BY rowid');
    const plans = db.prepare('SELECT payload_json FROM '+prefix+'plans WHERE thread_id=? ORDER BY rowid');
    return threads.map(row => ({
      thread:JSON.parse(row.payload_json),
      messages:messages.all(row.thread_id).map(m=>JSON.parse(m.payload_json)),
      plans:plans.all(row.thread_id).map(p=>JSON.parse(p.payload_json)),
      activity:items.all(row.thread_id).map(item=>({...JSON.parse(item.payload_json),inlineOutput:item.inline_work_output}))
    }));
  });

  const dir = path.join(userdata,'attachments');
  const names = new Map();
  const attachments = new Map();
  const markdown = [];
  const worktrees = new Set();
  let count = 0;
  for (const {thread,messages} of result) {
    if (thread.worktreePath) worktrees.add(thread.worktreePath);
    markdown.push('## '+thread.title, '');
    for (const message of messages) {
      count++;
      markdown.push('### '+message.role+' · '+message.createdAt, '', message.text || '', '');
      for (const attachment of message.attachments || []) {
        if (!names.size) {
          for (const file of readdirSync(dir,{withFileTypes:true})) {
            if (file.isFile()) names.set(path.parse(file.name).name,file.name);
          }
        }
        const name = names.get(attachment.id);
        if (!name) throw Error('缺少消息附件，已停止交接：'+attachment.name);
        const file = path.join(dir,name);
        if (attachment.sizeBytes != null && statSync(file).size !== attachment.sizeBytes) {
          throw Error('附件大小已变化：'+name);
        }
        attachments.set(name,file);
        markdown.push('[附件](./attachments/'+encodeURIComponent(name)+')','');
      }
    }
  }
  return {json:JSON.stringify(result),markdown:markdown.join('\n'),attachments,worktrees,
    title:threadId===null ? null : result[0].thread.title,threads:result.length,messages:count};
}
