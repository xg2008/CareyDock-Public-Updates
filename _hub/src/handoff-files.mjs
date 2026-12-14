import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { projects, transcript } from './handoff-t3.mjs';
import { stations } from '../../_scripts/gemini-mcp/service-names.mjs';
import {
  buildHandoffTargets,
  inspectDriveFilesUploaded,
  isInsideGoogleDrive,
  waitForHandoffCloudUpload
} from './handoff-drive.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const versionPattern = /^[0-9a-f]{64}\.json$/;
const shardPattern = /^[0-9a-f]{2}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const vaultName = 'CareyDock交接';
const skip = /^(?:\.git|\.t3|\.codex|\.ssh|\.gemini|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|gemini-key\.txt|(?:credentials|secrets|auth|config\.local)\.json|id_(?:rsa|ed25519)|.*\.(?:key|pem|p12|pfx)|CareyDock交接)$/i;

function inside(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep);
}

function folder(location) {
  if (typeof location !== 'string' || !path.isAbsolute(location) || !fs.statSync(location,{throwIfNoEntry:false})?.isDirectory()) {
    throw Error('目录不可用，请检查项目、移动硬盘或共享盘：'+location);
  }
  return fs.realpathSync.native(location);
}

function directory(root, name, create = false) {
  const dir = path.join(root, name);
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir);
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !inside(root, fs.realpathSync.native(dir))) {
    throw Error('交接目录无效或包含重定向。');
  }
  return dir;
}

function vaultBase(location, create = false) {
  return directory(folder(location), vaultName, create);
}

function stationDirName(station) {
  return safeName(stations[station][0]);
}

function vault(location, station, create = false) {
  const base = vaultBase(location, create);
  return directory(base, stationDirName(station), create);
}

function readVersion(root, name, station) {
  if (!versionPattern.test(name)) throw Error('版本编号无效');
  const file = path.join(root,name);
  if (!fs.lstatSync(file).isFile()) throw Error('交接清单无效');
  const data = fs.readFileSync(file);
  if (digest(data)+'.json' !== name) throw Error('交接清单校验失败');
  const version = JSON.parse(data);
  if (version.target !== station || version.format !== 1 || !Array.isArray(version.files)) throw Error('交接工位或版本不匹配');
  return version;
}

export function listVersions(location, station) {
  if (!fs.existsSync(path.join(folder(location),vaultName,stationDirName(station)))) return [];
  const root = vault(location,station);
  return fs.readdirSync(root).filter(name => versionPattern.test(name)).map(id => {
    const {title,created,source,threads,messages,includeFiles} = readVersion(root,id,station);
    return {id,title,created,source,threads,messages,includeFiles:includeFiles!==false};
  }).sort((a,b)=>b.created.localeCompare(a.created));
}

function safeName(name) {
  if (!name || name==='.' || name==='..' || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) throw Error('不能跨机还原此文件名：'+name);
  return name;
}

function loadHashCache(userdata) {
  if (!userdata) return {};
  const file = path.join(userdata, 'careydock-handoff-hash-cache.json');
  try {
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function saveHashCache(userdata, cache) {
  if (!userdata) return;
  try {
    const keys = Object.keys(cache);
    const trimmed = keys.length > 200000
      ? Object.fromEntries(keys.slice(keys.length - 200000).map(k => [k, cache[k]]))
      : cache;
    const file = path.join(userdata, 'careydock-handoff-hash-cache.json');
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(trimmed), { flag: 'wx' });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  } catch {}
}

function contentFingerprint(directories, entries) {
  return digest(JSON.stringify([
    directories,
    entries.map(e => [e.name, e.size, e.hash])
  ]));
}

function buildScopeKey(options, includeFiles) {
  return JSON.stringify([options.projectId || '', options.threadId || null, includeFiles]);
}

function matchesScope(version, scopeKey, title, includeFiles) {
  if (version.scopeKey) return version.scopeKey === scopeKey;
  return version.title === title && (version.includeFiles !== false) === includeFiles;
}

function findObjectInPool(base, targetStationDir, hash, size, migrateToShared = true) {
  const shard = hash.slice(0, 2);
  const sharedDir = path.join(base, 'files', shard);
  const sharedFile = path.join(sharedDir, hash);
  try {
    const st = fs.lstatSync(sharedFile);
    if (st.isFile() && st.size === size) {
      return { file: sharedFile, relPath: `files/${shard}/${hash}` };
    }
  } catch {}

  // Check legacy per-station pools (prefer target station first, then any other station)
  const knownDirs = [targetStationDir, ...Object.keys(stations).map(s => stationDirName(s)).filter(d => d !== targetStationDir)];
  for (const sDir of knownDirs) {
    const legacyFile = path.join(base, sDir, 'files', shard, hash);
    try {
      const st = fs.lstatSync(legacyFile);
      if (!st.isFile() || st.size !== size) continue;
      if (migrateToShared) {
        try {
          const sharedObjectsRoot = directory(base, 'files', true);
          const sharedShardDir = directory(sharedObjectsRoot, shard, true);
          const dest = path.join(sharedShardDir, hash);
          if (!fs.existsSync(dest)) fs.renameSync(legacyFile, dest);
          return { file: dest, relPath: `files/${shard}/${hash}` };
        } catch {}
      }
      return { file: legacyFile, relPath: `${sDir}/files/${shard}/${hash}` };
    } catch {}
  }
  return null;
}

function resolveVersionEntriesForCloud(base, stationDir, entries) {
  return entries.map(entry => {
    const found = findObjectInPool(base, stationDir, entry.hash, entry.size, false);
    return {
      ...entry,
      relPath: found ? found.relPath : `files/${entry.hash.slice(0, 2)}/${entry.hash}`
    };
  });
}

function pruneOldVersionsAndOrphans(base, targetRoot, targetStation, keepVersionName, scopeKey, title, includeFiles) {
  let prunedVersions = 0;
  let prunedObjects = 0;
  try {
    // 1. Keep only ONE latest backup manifest per (scopeKey / title) in target station
    for (const fileName of fs.readdirSync(targetRoot)) {
      if (fileName === keepVersionName) continue;
      if (fileName.endsWith('.partial')) {
        try { fs.rmSync(path.join(targetRoot, fileName), { force: true }); } catch {}
        continue;
      }
      if (!versionPattern.test(fileName)) continue;
      try {
        const ver = readVersion(targetRoot, fileName, targetStation);
        if (matchesScope(ver, scopeKey, title, includeFiles)) {
          fs.rmSync(path.join(targetRoot, fileName), { force: true });
          prunedVersions++;
        }
      } catch {}
    }

    // 2. Collect ALL hashes referenced by ANY remaining active manifest across ALL stations
    const referenced = new Set();
    let unreadableManifest = false;
    for (const [stationId] of Object.entries(stations)) {
      const sDir = path.join(base, stationDirName(stationId));
      if (!fs.existsSync(sDir)) continue;
      for (const fileName of fs.readdirSync(sDir)) {
        if (!versionPattern.test(fileName)) continue;
        try {
          const ver = readVersion(sDir, fileName, stationId);
          for (const e of ver.files) referenced.add(e.hash);
        } catch {
          unreadableManifest = true;
        }
      }
    }
    if (unreadableManifest) return { prunedVersions, prunedObjects };

    // 3. Remove unreferenced orphan hash objects & leftover .partial temps in shared & legacy pools
    const poolRoots = [
      path.join(base, 'files'),
      ...Object.keys(stations).map(s => path.join(base, stationDirName(s), 'files'))
    ];
    for (const poolRoot of poolRoots) {
      if (!fs.existsSync(poolRoot)) continue;
      for (const shard of fs.readdirSync(poolRoot)) {
        const shardPath = path.join(poolRoot, shard);
        if (shard.endsWith('.partial')) {
          try { fs.rmSync(shardPath, { force: true }); } catch {}
          continue;
        }
        if (!shardPattern.test(shard)) continue;
        let stat;
        try { stat = fs.lstatSync(shardPath); } catch { continue; }
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        for (const objName of fs.readdirSync(shardPath)) {
          const objPath = path.join(shardPath, objName);
          if (objName.endsWith('.partial') || (hashPattern.test(objName) && !referenced.has(objName))) {
            try {
              fs.rmSync(objPath, { force: true });
              prunedObjects++;
            } catch {}
          }
        }
        try {
          if (fs.readdirSync(shardPath).length === 0) fs.rmdirSync(shardPath);
        } catch {}
      }
    }
  } catch {}
  return { prunedVersions, prunedObjects };
}

function scanProject(options, check) {
  const {userdata,projectId,location} = options;
  const project = projects(userdata).find(p => p.id === projectId);
  if (!project) throw Error('请重新选择 T3 项目。');
  const chat = transcript(userdata,projectId,options.threadId);
  const title = chat.title ? project.title+' · '+chat.title : project.title;
  const includeFiles = options.includeFiles!==false;
  const files = [];
  const directories = [];
  const excluded = [];
  function add(name, file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw Error('文件已变化：'+name);
    files.push({name,file,size:stat.size,mtime:stat.mtimeMs});
  }
  function scan(root, prefix) {
    check();
    directories.push(prefix);
    for (const entry of fs.readdirSync(root,{withFileTypes:true})) {
      const name = prefix + '/' + entry.name;
      if (skip.test(entry.name) || entry.isSymbolicLink()) {
        excluded.push(name);
        continue;
      }
      safeName(entry.name);
      const file = path.join(root,entry.name);
      if (entry.isDirectory()) scan(file,name);
      else if (entry.isFile()) add(name,file);
      else throw Error('无法复制特殊文件：'+name);
    }
  }
  const destination = folder(location);
  const roots = new Set();
  if (includeFiles) {
    if (!options.threadId || !chat.worktrees.size) roots.add(folder(project.root));
    for (const worktree of chat.worktrees) roots.add(folder(worktree));
  }
  let index = 0;
  for (const root of roots) {
    if (inside(root,destination) || inside(root,userdata) || inside(userdata,root) || path.dirname(root)===root) {
      throw Error('请将交接目录放在项目之外，并选择独立的项目文件夹。');
    }
    scan(root, index === 0 ? '项目' : '独立工作区/'+index);
    index++;
  }
  for (const [name,file] of chat.attachments) add('对话/attachments/'+safeName(name),file);
  const note = ['# '+title,'',options.note || '', '',
    includeFiles ? '打开「项目」目录继续工作。' : '本次仅保存对话、工具记录和附件。',
    '完整消息见「对话/历史.md」，工具记录和计划见「对话/记录.json」。',
    '消息附件位于「对话/attachments」。在目标工位使用本机账号和密钥。','',
    '## 跳过的本机配置、Git 元数据和链接',...excluded.map(name=>'- '+name)].join('\n');
  for (const [name,text] of [['对话/历史.md',chat.markdown],['对话/记录.json',chat.json],['交接说明.md',note]]) {
    const data = Buffer.from(text);
    files.push({name,data,size:data.length});
  }
  const signature = digest(JSON.stringify([directories,files.map(f=>[f.name,f.size,f.mtime,f.data && digest(f.data)])]));
  return {files,directories,signature,title,includeFiles,threads:chat.threads,messages:chat.messages,excluded:excluded.length};
}

function transfer(source, output, tick) {
  const hash = createHash('sha256');
  let length = 0;
  const block = Buffer.allocUnsafe(Math.min(2*1024*1024,Math.max(1,source.size)));
  const fd = source.data ? null : fs.openSync(source.file,'r');
  let writer;
  try {
    if (output) writer = fs.openSync(output,'wx');
    while (length < source.size) {
      const count = source.data ? source.data.copy(block,0,length) : fs.readSync(fd,block,0,block.length,null);
      if (!count) throw Error('文件不完整：'+source.name);
      const bytes = block.subarray(0,count);
      hash.update(bytes);
      if (output) {
        let offset=0;
        while (offset<count) {
          const written=fs.writeSync(writer,bytes,offset,count-offset);
          if (!written) throw Error('写入中断，请检查交接盘。');
          offset+=written;
        }
      }
      length+=count;
      tick(count);
    }
    if (fd!==null && fs.fstatSync(fd).size!==source.size) throw Error('文件大小变化：'+source.name);
    if (output) fs.fsyncSync(writer);
    return hash.digest('hex');
  } finally {
    if (fd!==null) fs.closeSync(fd);
    if (writer!==undefined) fs.closeSync(writer);
  }
}

function verify(file, entry, tick) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size!==entry.size || transfer({...entry,file},null,tick)!==entry.hash) {
    throw Error('文件校验失败：'+entry.name);
  }
}

function progress(files, steps, report, check, maxPercent = 99) {
  const total = files.reduce((n,f)=>n+f.size,0)*steps;
  let done=0, last=0;
  return (phase,name) => amount => {
    check();
    done+=amount;
    if (Date.now()-last<180) return;
    last=Date.now();
    report({phase,name,done,total,percent:Math.min(maxPercent,Math.floor(done*maxPercent/Math.max(1,total)))});
  };
}

export function save(options,report,check) {
  const {source,target,location,userdata} = options;
  const {files,directories,signature,...summary} = scanProject(options,check);
  const base = vaultBase(location,true);
  const targetDirName = stationDirName(target);
  const root = directory(base,targetDirName,true);
  const cloudSync = isInsideGoogleDrive(base);
  const step = progress(files, cloudSync ? 2 : 3, report, check, cloudSync ? 84 : 99);
  const sharedObjects = directory(base,'files',true);
  const hashCache = loadHashCache(userdata);
  const scopeKey = buildScopeKey(options, summary.includeFiles);

  // Collect hashes already trusted from existing valid manifests (for fast local reuse)
  const trustedLocalHashes = new Set();
  const existingTargetVersions = [];
  for (const fileName of fs.readdirSync(root)) {
    if (!versionPattern.test(fileName)) continue;
    try {
      const ver = readVersion(root, fileName, target);
      existingTargetVersions.push({ id: fileName, version: ver });
      for (const e of ver.files) trustedLocalHashes.add(e.hash);
    } catch {}
  }

  const entries = [];
  const cloudEntries = [];
  let reused = 0;
  let cacheModified = false;

  for (const file of files) {
    check();
    const {name,size} = file;
    let hash;
    if (!file.data && file.file) {
      const cached = hashCache[file.file];
      if (Array.isArray(cached) && cached[0] === size && cached[1] === file.mtime && hashPattern.test(cached[2])) {
        hash = cached[2];
        step('核对本地增量索引', name)(size);
      } else {
        hash = transfer(file, null, step('计算校验值', name));
        hashCache[file.file] = [size, file.mtime, hash];
        cacheModified = true;
      }
    } else {
      hash = transfer(file, null, step('计算校验值', name));
    }

    const entry = {name,size,hash};
    const existing = findObjectInPool(base, targetDirName, hash, size, true);
    if (existing) {
      if (cloudSync) {
        // NEVER read back existing objects from Google Drive (avoids downloading gigabytes back!)
        step('复用云端已有文件（免重复上传）', name)(size);
      } else if (trustedLocalHashes.has(hash)) {
        step('复用已有文件', name)(size * 2);
      } else {
        step('复用已有文件', name)(size);
        verify(existing.file, entry, step('校验已有文件', name));
      }
      reused++;
      entries.push(entry);
      cloudEntries.push({ ...entry, relPath: existing.relPath });
    } else {
      const shardDir = directory(sharedObjects, hash.slice(0,2), true);
      const dest = path.join(shardDir, hash);
      const temp = dest+'.'+randomUUID()+'.partial';
      try {
        if (transfer(file, temp, step('写入交接盘', name)) !== hash) throw Error('复制期间文件发生变化：'+name);
        if (cloudSync) {
          // Verify written size without re-reading through DriveFS cache; cloud upload check confirms server-side size
          if (fs.lstatSync(temp).size !== size) throw Error('写入大小不一致：'+name);
        } else {
          verify(temp, entry, step('读回校验', name));
        }
        fs.renameSync(temp, dest);
      } finally { fs.rmSync(temp,{force:true}); }
      entries.push(entry);
      cloudEntries.push({ ...entry, relPath: `files/${hash.slice(0,2)}/${hash}` });
    }
  }
  if (cacheModified) saveHashCache(userdata, hashCache);

  report({phase:'核对项目与对话',percent:cloudSync ? 84 : 99,name:''});
  if (scanProject(options,check).signature!==signature) throw Error('保存期间项目或对话有变化。请暂停编辑后重试，已校验的文件可复用。');

  // If latest backup for this exact project/thread + target already has identical content, skip duplicate backup!
  const fp = contentFingerprint(directories, entries);
  const matchingExisting = existingTargetVersions
    .filter(({ version: v }) => matchesScope(v, scopeKey, summary.title, summary.includeFiles))
    .sort((a, b) => (b.version.created || '').localeCompare(a.version.created || ''))
    .find(({ version: v }) => contentFingerprint(v.directories || [], v.files || []) === fp);

  if (matchingExisting) {
    const manifestPath = path.join(root, matchingExisting.id);
    const manifestSize = fs.lstatSync(manifestPath).size;
    let cloudVerified = false;
    if (cloudSync) {
      waitForHandoffCloudUpload(base, targetDirName, matchingExisting.id, manifestSize, cloudEntries, report, check);
      cloudVerified = true;
    }
    const { prunedVersions, prunedObjects } = pruneOldVersionsAndOrphans(base, root, target, matchingExisting.id, scopeKey, summary.title, summary.includeFiles);
    return {
      ...summary, path: location, folder: root, version: matchingExisting.id,
      count: entries.length, reused: entries.length, skippedDuplicate: true,
      prunedVersions, prunedObjects, cloudVerified, signature
    };
  }

  const version = {format:1,created:new Date().toISOString(),source,target,scopeKey,...summary,directories,files:entries};
  const data = Buffer.from(JSON.stringify(version));
  const name = digest(data)+'.json';
  const output = path.join(root,name);
  const temp = output+'.partial';
  try {
    fs.writeFileSync(temp,data,{flag:'wx',flush:true});
    if (digest(fs.readFileSync(temp))+'.json'!==name) throw Error('清单写入校验失败');
    check();
    fs.renameSync(temp,output);
    readVersion(root,name,target);
  } finally { fs.rmSync(temp,{force:true}); }

  let cloudVerified = false;
  if (cloudSync) {
    waitForHandoffCloudUpload(base, targetDirName, name, data.length, cloudEntries, report, check);
    cloudVerified = true;
  }

  // Keep only ONE latest backup for this project/thread + target, and GC orphaned files
  const { prunedVersions, prunedObjects } = pruneOldVersionsAndOrphans(base, root, target, name, scopeKey, summary.title, summary.includeFiles);
  return {
    ...summary, path: location, folder: root, version: name,
    count: entries.length, reused, skippedDuplicate: false,
    prunedVersions, prunedObjects, cloudVerified, signature
  };
}

export function restore(options,report,check) {
  const {source,location,version,output} = options;
  const base = vaultBase(location);
  const sourceDirName = stationDirName(source);
  const root = directory(base, sourceDirName);
  const {files,directories,threads,messages,title} = readVersion(root,version,source);
  const parent = folder(output);
  if (inside(path.join(folder(location),vaultName),parent)) throw Error('请在交接库外选择还原位置。');
  const step = progress(files,2,report,check);
  const dest = path.join(parent,'CareyDock-'+version.slice(0,12));
  if (fs.existsSync(dest)) throw Error('此版本已经还原，请选择其他位置。');
  const temp = fs.mkdtempSync(path.join(parent,'.careydock-'));
  try {
    for (const name of directories) {
      check();
      fs.mkdirSync(path.join(temp,...name.split('/').map(safeName)),{recursive:true});
    }
    for (const {name,size,hash} of files) {
      check();
      if (!hashPattern.test(hash) || !Number.isSafeInteger(size) || size<0) throw Error('文件清单无效');
      const found = findObjectInPool(base, sourceDirName, hash, size, false);
      if (!found || !fs.lstatSync(found.file).isFile()) throw Error('无法还原此文件：'+name);
      const targetPath = path.join(temp,...name.split('/').map(safeName));
      if (!inside(temp,targetPath)) throw Error('无法还原此文件：'+name);
      fs.mkdirSync(path.dirname(targetPath),{recursive:true});
      if (transfer({file:found.file,size,name},targetPath,step('还原文件',name))!==hash) throw Error('交接文件损坏：'+name);
      verify(targetPath,{name,size,hash},step('核对还原文件',name));
    }
    check();
    fs.renameSync(temp,dest);
  } catch (e) {
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:2});
    throw e;
  }
  return {title,threads,messages,path:dest,count:files.length};
}

if (parentPort && workerData?.handoff) {
  const {options,signal} = workerData;
  const check = () => {
    if (Atomics.load(signal,0)) throw Error('已取消');
  };
  const report = data => parentPort.postMessage({progress:data});
  try {
    let result;
    if (options.action==='restore') result=restore(options,report,check);
    else if (options.action==='check') {
      if (options.version) {
        const base = vaultBase(options.location);
        const targetDirName = stationDirName(options.target);
        const root = directory(base, targetDirName);
        const version = readVersion(root,options.version,options.target);
        if (isInsideGoogleDrive(base)) {
          const manifestSize = fs.lstatSync(path.join(root,options.version)).size;
          const cloudEntries = resolveVersionEntriesForCloud(base, targetDirName, version.files);
          const targets = buildHandoffTargets(targetDirName,options.version,manifestSize,cloudEntries);
          const cloud = inspectDriveFilesUploaded(base,targets);
          if (!cloud.verified) {
            throw Error(cloud.error || `Google Drive 仍有 ${cloud.pendingFiles} 个文件未完成云端上传，已阻止关机`);
          }
        }
      }
      result={signature:scanProject(options,check).signature};
    }
    else if (options.action==='list') result=listVersions(options.location,options.source);
    else result=save(options,report,check);
    parentPort.postMessage({result});
  } catch (error) {
    parentPort.postMessage({error:error.code==='ENOSPC'?'空间不足，请更换交接目录。':error.message});
  }
}
