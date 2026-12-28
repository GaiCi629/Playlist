const wait = ms => new Promise(r => setTimeout(r, ms));
const clean = x => String(x ?? '').slice(0, 400);
const re = /^[A-Za-z0-9]{22}$/;
export function playlistId(s) {
  s = String(s ?? '').trim();
  if (re.test(s)) return s;
  if (s.startsWith('spotify:playlist:') && re.test(s.slice(17))) return s.slice(17);
  try {
    const u = new URL(s);
    if (u.hostname === 'open.spotify.com' && u.protocol === 'https:') {
      const p = u.pathname.split('/').filter(Boolean);
      const i = p.indexOf('playlist');
      if (i >= 0 && re.test(p[i+1])) return p[i+1];
    }
  } catch {}
  throw Error('请输入完整 Spotify 歌单链接（open.spotify.com/playlist/...），或 22 位歌单 ID。');
}
export function normalize(items) {
  const tracks=[], issues=[], seen=new Set();
  for (const [i,row] of items.entries()) {
    const t=row?.item ?? row?.track;
    let why='';
    if (!t) why='曲目已下架或无法读取';
    else if (row.is_local || t.is_local) why='本地文件';
    else if (t.type !== 'track' || !re.test(t.id ?? '') || t.uri !== 'spotify:track:'+t.id) why='不是可收藏的 Spotify 曲目';
    else if (t.is_playable === false || t.restrictions?.reason) why='当前地区或账号不可播放';
    else if (seen.has(t.id)) why='重复歌曲（保留原列表首次出现）';
    if (why) { issues.push({position:i+1,name:clean(t?.name || '未知歌曲'),why}); continue; }
    seen.add(t.id);
    tracks.push({id:t.id,uri:t.uri,position:i+1,name:clean(t.name),artist:clean((t.artists??[]).map(a=>a.name).join(', ')),saved:false});
  }
  return {tracks,issues};
}
export async function readPlaylist(api,id) {
  const entries=[]; const metadata=await api('/playlists/'+id+'?fields=name,snapshot_id');
  for(let offset=0;;) {
    const p=await api('/playlists/'+id+'/items?limit=100&offset='+offset);
    if (!Array.isArray(p.items)) throw Error('歌单数据格式异常');
    entries.push(...p.items);
    offset+=p.items.length;
    if (!p.next) { if (Number.isFinite(p.total)&&offset!==p.total) throw Error('歌单分页数量不一致，请重新扫描。'); break; }
    if (!p.items.length || offset>100000) throw Error('分页异常，已停止读取。');
  }
  const after=await api('/playlists/'+id+'?fields=snapshot_id');
  if (metadata.snapshot_id && after.snapshot_id && metadata.snapshot_id!==after.snapshot_id) throw Error('读取过程中歌单被修改，请重新扫描。');
  const out=normalize(entries);
  for (let i=0;i<out.tracks.length;i+=40) {
    const chunk=out.tracks.slice(i,i+40);
    const saved=await api('/me/library/contains?'+new URLSearchParams({uris:chunk.map(t=>t.uri).join(',')}));
    if (!Array.isArray(saved)||saved.length!==chunk.length||saved.some(v=>typeof v!=='boolean')) throw Error('收藏状态返回异常。');
    chunk.forEach((t,j)=>t.saved=saved[j]);
  }
  return {playlistId:id,snapshot:metadata.snapshot_id||null,name:clean(metadata.name || '未命名歌单'),total:entries.length,...out};
}
export async function verifyPrefix(api, expected) {
  const result=[];
  for(let offset=0;offset<expected.length;offset+=50) {
    const p=await api('/me/tracks?limit='+Math.min(50,expected.length-offset)+'&offset='+offset);
    if (!Array.isArray(p.items)) throw Error('收藏列表返回异常。');
    result.push(...p.items);
  }
  for(let i=0;i<expected.length;i++) {
    const item=result[i];
    if (item?.track?.id!==expected[i]) return {ok:false,index:i+1,reason:'最新收藏的歌曲顺序不一致'};
    const time=Date.parse(item.added_at);
    if (!Number.isFinite(time)) return {ok:false,index:i+1,reason:'缺少收藏时间'};
    if(i>0 && !(Date.parse(result[i-1].added_at)>time)) return {ok:false,index:i+1,reason:'收藏时间未严格递减'};
  }
  return {ok:true,count:expected.length};
}
function libraryPath(t) {return '/me/library?'+new URLSearchParams({uris:t.uri});}
export async function runJob(job, api, persist, {sleep=wait, stopped=()=>false, update=()=>{}}={}) {
  const reversed=[...job.tracks].reverse();
  if (job.done<0 || job.done>reversed.length) throw Error('续传文件进度损坏');
  const test=Math.min(3,reversed.length);
  while(job.done<reversed.length) {
    if(stopped()) return 'paused';
    const t=reversed[job.done];
    update('正在处理原歌单第 '+t.position+' 首：'+t.name);
    // Persist intent before any remote mutation. Repeat DELETE safely on interrupted remove.
    if(job.phase==='ready') { job.phase=t.saved?'remove':'save'; persist(job); }
    if(job.phase==='remove') {
      await api(libraryPath(t),'DELETE');
      job.phase='save'; persist(job);
    }
    if(job.phase==='save') {
      await api(libraryPath(t),'PUT');
      job.done++; job.phase='ready'; job.lastSavedAt=Date.now(); persist(job);
    }
    // API timestamps have second precision. Use a >1-second gap, including after resume.
    if(job.done===test && !job.testPassed) {
      let check;
      for(let n=0;n<3;n++){
        await sleep(1300);
        check=await verifyPrefix(api,reversed.slice(0,job.done).reverse().map(t=>t.id));
        if(check.ok) break;
      }
      if(!check.ok) throw Error('试运行校验失败（第 '+check.index+' 项）：'+check.reason+'。未继续导入，请检查 Spotify。');
      job.testPassed=true; persist(job);
      if(job.done<reversed.length) return 'pilot';
    }
    if(job.done<reversed.length) await sleep(1300);
  }
  if(!job.testPassed && test>0) {
    const check=await verifyPrefix(api,reversed.slice(0,test).reverse().map(t=>t.id));
    if(!check.ok) throw Error('试运行校验失败：'+check.reason);
    job.testPassed=true; persist(job);
  }
  update('正在重新读取喜欢的歌曲，验证全部顺序与时间戳…');
  let result;
  for(let n=0;n<3;n++){
    await sleep(1300);
    result=await verifyPrefix(api,job.tracks.map(t=>t.id));
    if(result.ok) return 'complete';
  }
  throw Error('最终校验失败（第 '+result.index+' 项）：'+result.reason+'。不能确认完整排序，已保留任务。');
}


