import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import {platformLinks} from './guest-platforms.mjs'
import {dirs, dbPath, write, required,platform} from './common.mjs'

for(const folder of Object.values(dirs)) fs.mkdirSync(folder,{recursive:true})
export const db = new DatabaseSync(dbPath)
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
const schemas={
  guest_audits:`day TEXT NOT NULL,createdAt TEXT NOT NULL,summaryJson TEXT NOT NULL,adviceMarkdown TEXT NOT NULL,exportPath TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'run'`,
  guest_snapshots:`platform TEXT NOT NULL,url TEXT NOT NULL,status TEXT NOT NULL,followers INTEGER,postsCount INTEGER,
    likesTotal INTEGER,latestTitle TEXT,latestDate TEXT,note TEXT,day TEXT NOT NULL,extraJson TEXT`,
  intel_items:'platform TEXT,title TEXT,source TEXT,url TEXT,views INTEGER,engagement INTEGER,notes TEXT,date TEXT',
  benchmark_channels:'platform TEXT,name TEXT,views TEXT,engagement TEXT',
  audience_voices:'platform TEXT,kind TEXT,message TEXT,count INTEGER',
  topics:'title TEXT,notes TEXT,evidence TEXT,format TEXT,platform TEXT,folder TEXT UNIQUE,created TEXT',
  content_drafts:`topicId INTEGER REFERENCES topics(id) ON DELETE CASCADE,platform TEXT,title TEXT,body TEXT,cover TEXT,prompt TEXT,
    status TEXT DEFAULT 'draft',schedule TEXT DEFAULT '',url TEXT DEFAULT '',version INTEGER DEFAULT 1,UNIQUE(topicId,platform)`,
  interactions:'platform TEXT,kind TEXT,message TEXT,intent TEXT,replies TEXT,replied INTEGER DEFAULT 0,topicId INTEGER',
  metrics:'platform TEXT,topic TEXT,title TEXT,date TEXT,format TEXT,views INTEGER,likes INTEGER,saves INTEGER,comments INTEGER,follows INTEGER'
}
db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)')
for(const [table,cols] of Object.entries(schemas)){
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, demo INTEGER NOT NULL,${cols});
    CREATE INDEX IF NOT EXISTS idx_${table} ON ${table}(demo,id)`)
}
// Upgrade existing workspaces in place. Empty values keep legacy drafts unchanged.
tx(()=>{
  for(const [table,fields] of [['topics',['slug']],['content_drafts',['subtitle','author','tags']]]){
    const columns=db.prepare(`PRAGMA table_info(${table})`).all()
    for(const name of fields)if(!columns.some(c=>c.name===name))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`)
  }
})
db.exec(`CREATE INDEX IF NOT EXISTS idx_guest_history ON guest_snapshots(demo,platform,url,id);
  CREATE INDEX IF NOT EXISTS idx_guest_days ON guest_audits(demo,day,kind)`)
export function setting(key,value){
  if(value!==undefined) db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,JSON.stringify(value))
  const row=db.prepare('SELECT value FROM settings WHERE key=?').get(key)
  return row&&JSON.parse(row.value)
}
export function profile(input){
  const file='docs/account-profile.json'
  // A new data root must never inherit another workspace's saved account.
  const defaults={
    name:'数字创意研究所',position:'AI 效率与数字创意实战',audience:'独立创作者和小团队运营者',
    keywords:'AI 效率, 数字创意, 内容创作',tone:'像同事演示实操一样清晰，给出可以复现的步骤，说明局限',
    benchmarks:'少数派、影视飓风、数字生活实验室',cta:'欢迎在评论里留下你的使用场景，下一期一起拆解。',preferred:'xiaohongshu'
  }
  const current=path.join(dirs.docs,'account-profile.json')
  const raw=input??(fs.existsSync(current)?JSON.parse(fs.readFileSync(current,'utf8')):defaults)
  const data=Object.fromEntries(Object.keys(defaults).map(k=>[k,String(raw[k]??defaults[k]).trim().slice(0,4000)]))
  data.platformLinks=platformLinks(raw.platformLinks)
  required(data.name);platform(data.preferred)
  if(input||!raw.platformLinks||!fs.existsSync(current))write(file,data)
  setting('profile',data)
  return data
}
export function tx(fn){
  if(db.isTransaction)return fn()
  db.exec('BEGIN IMMEDIATE')
  try{const r=fn();db.exec('COMMIT');return r}
  catch(e){db.exec('ROLLBACK');throw e}
}
// SQL identifiers only come from internal schema and explicit field lists.
export function scope(demo){
  const all=t=>db.prepare(`SELECT * FROM ${t} WHERE demo=? ORDER BY id DESC`).all(demo)
  const get=(t,id)=>db.prepare(`SELECT * FROM ${t} WHERE demo=? AND id=?`).get(demo,Number(id))
  function add(t,obj){
    const fields=Object.keys(obj)
    const id=db.prepare(`INSERT INTO ${t}(demo,${fields}) VALUES (?,${fields.map(()=>'?')})`).run(demo,...Object.values(obj)).lastInsertRowid
    return get(t,id)
  }
  function update(t,id,obj){
    db.prepare(`UPDATE ${t} SET ${Object.keys(obj).map(k=>k+'=?')} WHERE id=? AND demo=?`).run(...Object.values(obj),Number(id),demo)
    return get(t,id)
  }
  return {demo,get,all,add,update}
}
export function clearDemo(){
  tx(()=>{
    for(const table of Object.keys(schemas))db.exec('DELETE FROM '+table+' WHERE demo=1')
    setting('cleared',true)
  })
  // Keep exported/user-edited files recoverable.
  for(const name of fs.readdirSync(dirs.content)){
    if(!/^\d{4}-\d\d-\d\d_demo-.+-\d+$/.test(name))continue
    const source=path.join(dirs.content,name)
    if(fs.lstatSync(source).isDirectory()){
      const archive=path.join(dirs.data,'demo-archive')
      fs.mkdirSync(archive,{recursive:true})
      fs.renameSync(source,path.join(archive,name+'-'+Date.now()))
    }
  }
}
