import fs from 'node:fs';

export const stations=JSON.parse(fs.readFileSync(new URL('../../_dock-ui/station-names.json',import.meta.url),'utf8'));
export function serviceName(station) {
  if(!Object.hasOwn(stations,station)) throw Error('无法识别本机工位，请在 CareyDock 重新选择。');
  return stations[station][1];
}
const oldName=id=>'T3 Replies '+id;
const oldTitle=id=>'T3 Replies '+id.split('-').map(w=>w[0].toUpperCase()+w.slice(1)).join(' ');
const key=name=>name.trim().toLowerCase().replace(/[\s-]+/g,' ');
export function profileBelongsToOtherStation(profile,station) {
  return Object.entries(stations).some(([id,[,alias]])=>id!==station &&
    [profile.id,profile.name].some(v=>typeof v==='string' && key(v)===alias));
}
export function replyNames(station,binding={}) {
  const primary=serviceName(station);
  const reserved=new Set(['careydock read test']);
  for(const id of Object.keys(stations)) {
    const name=serviceName(id);
    for(const s of [name+' 资料',name+' 验证','CareyDock Files '+id])reserved.add(key(s));
    if(id!==station) for(const s of [name,oldName(id),oldTitle(id)])reserved.add(key(s));
  }
  const saved=[binding.legacyReplyApp,binding.replyApp].filter(s=>typeof s==='string' && s.trim() && s.length<=100 && !/[\r\n]/.test(s) && !reserved.has(key(s)));
  return [...new Set([primary,...saved,oldName(station),oldTitle(station)])];
}
export function bindingNames(station,previous={}) {
  const [replyApp,...others]=replyNames(station,previous);
  const legacy=others.find(n=>n!==oldName(station) && n!==oldTitle(station));
  return {replyApp,legacyReplyApp:legacy};
}
