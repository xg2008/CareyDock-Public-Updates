import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const config = (process.env.CAREYDOCK_DATA_DIR?pathToFileURL(path.join(process.env.CAREYDOCK_DATA_DIR,'config.local.json')):new URL('../../_hub/config.local.json',import.meta.url));
export function stationScope(cfg) {
  if (!cfg) cfg=JSON.parse(fs.readFileSync(config,'utf8').replace(/^\uFEFF/,''));
  if (cfg.geminiBindingScope === undefined) return '';
  if (!/^[a-f0-9]{32}$/.test(cfg.geminiBindingScope)) throw Error('本机工位标识无效，请重新核对配置。');
  return cfg.geminiBindingScope;
}
export function runtimeDir(scope) {
  const base=path.join(process.platform==='win32'?process.env.LOCALAPPDATA:path.join(os.homedir(),'Library/Application Support'),'CareyDock','GeminiMCP');
  return scope ? path.join(base,'stations',scope) : base;
}
