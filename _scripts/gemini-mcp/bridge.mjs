import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { receiptRpc } from './replies.mjs';
import {serviceName} from './service-names.mjs';

// Only files deliberately placed in the share are eligible. Old pilot approvals
// retain their original one-file scope even after upgrading the workstation.
async function canRead(root, name, pilot) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]{0,118}\.(txt|md)$/iu.test(name)) return false;
  if (pilot && name !== 'verify.txt') return false;
  const file = path.join(root, name);
  const stat = await fs.lstat(file).catch(() => null);
  return stat?.isFile() && stat.nlink === 1 && stat.size <= 128 * 1024
    && await fs.realpath(file) === file;
}

export function createBridge({ root, upstream, route, pilotRoute, replyRoute, station, scope='' }) {
  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const end = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    const pilot = Boolean(pilotRoute && req.url === pilotRoute);
    const replies = Boolean(replyRoute && req.url === replyRoute);
    if (!replies && !pilot && req.url !== route) return end(404);
    if (req.method !== 'POST') return end(405);
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (replies ? 262144 : 32768)) return end(413);
        chunks.push(chunk);
      }
      const msg = JSON.parse(Buffer.concat(chunks).toString());
      if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return end(400);
      if (replies) {
        if (msg.id === undefined) return end(202);
        return end(200,receiptRpc(msg,station,scope));
      }
      const fail = (code, message) => end(200, {jsonrpc:'2.0', id:msg.id ?? null, error:{code, message}});
      let params = {};
      if (msg.method === 'initialize') params = msg.params;
      else if (msg.method === 'tools/call') {
        const items = msg.params?.arguments?.items;
        if (msg.params?.name !== 'batch_read' || !Array.isArray(items) || items.length !== 1
          || !await canRead(root, items[0]?.path, pilot)) return fail(-32602, 'Specify one eligible file in the shared folder.');
        params = { name:'batch_read', arguments:{ items:[{path:items[0].path}] } };
      } else if (!['ping','tools/list','notifications/initialized','notifications/cancelled'].includes(msg.method)) {
        return fail(-32601, 'Method unavailable.');
      }
      const rpc = {jsonrpc:'2.0', id:msg.id, method:msg.method, params};
      const reply = await fetch(upstream, {method:'POST', headers:{
        'content-type':'application/json', accept:'application/json, text/event-stream'
      }, body:JSON.stringify(rpc), signal:AbortSignal.timeout(10000)});
      if ([202,204].includes(reply.status)) return end(reply.status);
      const value = await reply.json();
      if (msg.method === 'initialize' && value.result) {
        value.result.serverInfo.name = serviceName(station)+(pilot?' 验证':' 资料');
        value.result.capabilities = {tools:{}};
        value.result.instructions = pilot ? 'Read verify.txt with batch_read.' : 'Read one named text or Markdown file from the local shared folder using batch_read.';
      }
      if (msg.method === 'tools/list' && value.result) {
        value.result.tools = value.result.tools.filter(t => t.name === 'batch_read').map(t => ({
          ...t, description:pilot ? 'Read verify.txt from the test folder.' : 'Read one named .txt or .md file in the shared folder.',
          annotations:{title:'Batch read', readOnlyHint:true, destructiveHint:false, openWorldHint:false}
        }));
      }
      if (msg.method === 'tools/call' && value.result && !value.result.isError) console.log(new Date().toISOString(), 'batch_read OK');
      end(reply.status, value);
    } catch { if (!res.headersSent) end(400); }
  });
}
