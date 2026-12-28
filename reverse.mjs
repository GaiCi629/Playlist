const ID=/^[A-Za-z0-9]{22}$/;
const URI=/^spotify:(track|episode):[A-Za-z0-9]{22}$/;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const str=x=>String(x??'').slice(0,500);
const path=id=>{if(!ID.test(id??''))throw Error('歌单 ID 无效');return '/playlists/'+id;};
const eq=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
const snapshot=async(api,id)=>(await api(path(id)+'?fields=snapshot_id'))?.snapshot_id;
function requireSnapshot(value){if(typeof value!=='string'||!value)throw Error('无法读取歌单版本，已停止修改。');return value;}

// Read every position, including duplicates, local items and unavailable records.
export async function readReversePlaylist(api,id){
  const p=await api(path(id)+'?fields=name,snapshot_id,owner(id),public');
  const originalSnapshot=requireSnapshot(p?.snapshot_id);
  const entries=[];
  for(let offset=0;;){
    const data=await api(path(id)+'/items?limit=100&offset='+offset+'&additional_types=track,episode');
    if(!Array.isArray(data?.items))throw Error('歌单数据格式异常。');
    entries.push(...data.items);offset+=data.items.length;
    if(!data.next){
      if(Number.isFinite(data.total)&&offset!==data.total)throw Error('歌单数量不一致，请刷新后重试。');
      break;
    }
    if(!data.items.length||offset>100000)throw Error('歌单分页异常。');
  }
  if(requireSnapshot(await snapshot(api,id))!==originalSnapshot)throw Error('读取期间歌单已被改动，请重新扫描。');
  const issues=[],tracks=entries.map((row,i)=>{
    const t=row?.item??row?.track;
    const uri=URI.test(t?.uri??'')?t.uri:null;
    const local=!!(row?.is_local||t?.is_local);
    let why='';
    if(!t)why='已下架或不可读取的条目';
    else if(local)why='本地音乐文件，不能创建副本';
    else if(!uri)why='Spotify 不支持复制的条目类型';
    else if(t.is_playable===false||t.restrictions?.reason)why='当前地区或账号无法播放';
    const name=str(t?.name||'无法读取的条目');
    if(why)issues.push({position:i+1,name,why});
    return {
      id:URI.test(t?.uri??'')?t.uri.split(':')[2]:null,
      uri, type:t?.type??null,position:i+1,name,
      artist:str((t?.artists??[]).map(a=>a.name).join(', ')||t?.show?.name||''),
      key:JSON.stringify([t?.uri??null,t?.type??null,local,row?.added_at??null,row?.added_by?.id??null]),
      saved:false,copyable:!why
    };
  });
  return {kind:'reverse',playlistId:id,snapshot:originalSnapshot,name:str(p.name||'未命名歌单'),ownerId:p.owner?.id??null,public:p.public,total:tracks.length,tracks,issues};
}
export const isReverseJob=j=>j?.kind==='reverse-copy'||j?.kind==='reverse-inplace';
export function validReverseJob(j){
  if(!isReverseJob(j)||j.version!==2||!j.owner||!ID.test(j.playlistId??'')||!Array.isArray(j.tracks)||!Array.isArray(j.issues)||j.total!==j.tracks.length||!j.tracks.every(t=>typeof t.key==='string'))return false;
  if(!Number.isInteger(j.done)||j.done<0||j.done>reverseProgressTotal(j))return false;
  if(j.kind==='reverse-inplace')return ['ready','moving'].includes(j.phase)&&typeof j.currentSnapshot==='string';
  return ['ready','creating','adding'].includes(j.phase)&&(!j.targetId||ID.test(j.targetId))&&j.tracks.every(t=>t.copyable&&URI.test(t.uri??''))&&typeof j.ref==='string'&&typeof j.targetDescription==='string';
}
export function reverseProgressTotal(j){return j?.kind==='reverse-inplace'?Math.max(0,j.tracks.length-1):j?.tracks?.length??0;}
export function makeReverseJob(plan,mode,user,ref){
  if(plan?.kind!=='reverse'||!plan.tracks.length||!user?.id)throw Error('请先扫描歌单。');
  if(mode!=='copy'&&mode!=='inplace')throw Error('请选择倒序方式。');
  if(mode==='inplace'&&(!user.spotifyId||plan.ownerId!==user.spotifyId))throw Error('只能原地倒序自己拥有的歌单。');
  if(mode==='copy'&&(plan.issues.length||plan.tracks.some(t=>!t.copyable)))throw Error('当前歌单包含无法完整复制的条目，不能创建原样倒序副本。');
  if(!/^[A-Za-z0-9_-]{6,40}$/.test(ref))throw Error('任务编号无效。');
  return {...plan,kind:mode==='inplace'?'reverse-inplace':'reverse-copy',version:2,owner:user.id,done:0,phase:'ready',retryUntil:0,currentSnapshot:plan.snapshot,targetId:null,targetSnapshot:null,ref,
    targetName:str(plan.name).slice(0,80)+'（倒序）',
    targetDescription:'Reversed with Liked Order · '+ref};
}
export function expectedInPlaceKeys(tracks,moved){
  const n=tracks.length;
  return [...tracks.slice(n-moved).reverse(),...tracks.slice(0,n-moved)].map(t=>t.key);
}
const expectedCopyUris=j=>[...j.tracks].reverse().map(t=>t.uri);
async function syncInplace(j,api,persist){
  const now=requireSnapshot(await snapshot(api,j.playlistId));
  if(j.phase==='ready'&&now===j.currentSnapshot)return;
  const actual=await readReversePlaylist(api,j.playlistId);
  const keys=actual.tracks.map(t=>t.key);
  const before=expectedInPlaceKeys(j.tracks,j.done);
  const after=j.done<reverseProgressTotal(j)?expectedInPlaceKeys(j.tracks,j.done+1):null;
  if(j.phase==='moving'&&after&&eq(keys,after)){j.done++;j.phase='ready';}
  else if(eq(keys,before)){j.phase='ready';}
  else throw Error('原歌单已被其他操作改变，顺序与断点不一致。为保护你的歌单，已停止。');
  j.currentSnapshot=actual.snapshot;persist(j);
}
async function findCreatedCopy(j,api){
  const found=[];
  for(let offset=0;;){
    const p=await api('/me/playlists?limit=50&offset='+offset);
    if(!Array.isArray(p?.items))throw Error('无法查找之前创建的倒序副本。');
    for(const item of p.items){if(item?.name===j.targetName&&item.description===j.targetDescription&&ID.test(item.id??''))found.push(item);}
    offset+=p.items.length;
    if(!p.next)break;
    if(!p.items.length||offset>11000)throw Error('查找副本时分页异常。');
  }
  if(found.length!==1)throw Error('无法唯一确认之前的副本是否已创建。为避免重复创建，请先在 Spotify 中检查副本，再决定是否清除这个任务。');
  return found[0];
}
async function ensureCopy(j,api,persist){
  if(j.targetId)return;
  if(j.phase==='creating'){
    const found=await findCreatedCopy(j,api);
    j.targetId=found.id;j.targetSnapshot=found.snapshot_id||null;j.phase='ready';persist(j);return;
  }
  if(requireSnapshot(await snapshot(api,j.playlistId))!==j.snapshot)throw Error('扫描后原歌单被修改，请重新扫描。');
  j.phase='creating';persist(j);
  // Unlike likes, creating playlists and adding items are non-idempotent. A
  // lost response must be reconciled on resume, never blindly sent again.
  const result=await api('/me/playlists','POST',{name:j.targetName,description:j.targetDescription,public:false});
  if(!ID.test(result?.id??''))throw Error('创建结果不明确，重新继续时会尝试查找刚创建的副本。');
  j.targetId=result.id;j.targetSnapshot=result.snapshot_id||null;j.phase='ready';persist(j);
}
async function syncCopy(j,api,persist){
  const now=requireSnapshot(await snapshot(api,j.targetId));
  if(j.phase==='ready'&&j.targetSnapshot&&now===j.targetSnapshot)return;
  const actual=await readReversePlaylist(api,j.targetId);
  const expected=expectedCopyUris(j);
  const uris=actual.tracks.map(t=>t.uri);
  const before=expected.slice(0,j.done),after=expected.slice(0,Math.min(j.tracks.length,j.done+100));
  if(j.phase==='adding'&&eq(uris,after))j.done=after.length;
  else if(!eq(uris,before))throw Error('倒序副本被其他操作修改，或写入结果不一致。为避免重复歌曲，已停止。');
  j.phase='ready';j.targetSnapshot=actual.snapshot;persist(j);
}
export async function runReverseJob(j,api,persist,{stopped=()=>false,update=()=>{},sleep=wait}={}){
  if(!validReverseJob(j))throw Error('倒序断点格式无效。');
  if(stopped())return 'paused';
  if(j.kind==='reverse-inplace'){
    update('正在核对原歌单版本和断点…');await syncInplace(j,api,persist);
    while(j.done<reverseProgressTotal(j)){
      if(stopped())return 'paused';
      update('正在移动第 '+(j.done+1)+' / '+reverseProgressTotal(j)+' 个条目…');
      if(requireSnapshot(await snapshot(api,j.playlistId))!==j.currentSnapshot)throw Error('原歌单版本已发生变化，请检查是否有其他操作后再恢复。');
      j.phase='moving';persist(j);
      const response=await api(path(j.playlistId)+'/items','PUT',{range_start:j.tracks.length-1,insert_before:j.done,range_length:1,snapshot_id:j.currentSnapshot});
      j.currentSnapshot=requireSnapshot(response?.snapshot_id);j.done++;j.phase='ready';persist(j);
      await sleep(250);
    }
    update('正在检查原歌单完整倒序结果…');
    const actual=await readReversePlaylist(api,j.playlistId);
    if(!eq(actual.tracks.map(t=>t.key),[...j.tracks].reverse().map(t=>t.key)))throw Error('实际顺序与反转目标不一致，无法确认完成。');
    return 'complete';
  }
  update('正在创建或恢复私有倒序副本…');await ensureCopy(j,api,persist);await syncCopy(j,api,persist);
  const uris=expectedCopyUris(j);
  while(j.done<uris.length){
    if(stopped())return 'paused';
    const chunk=uris.slice(j.done,j.done+100);
    update('正在向倒序副本添加第 '+(j.done+1)+' – '+(j.done+chunk.length)+' 首…');
    if(requireSnapshot(await snapshot(api,j.targetId))!==j.targetSnapshot)throw Error('倒序副本版本发生变化，请恢复任务并重新核对。');
    j.phase='adding';persist(j);
    const response=await api(path(j.targetId)+'/items','POST',{uris:chunk});
    j.targetSnapshot=requireSnapshot(response?.snapshot_id);j.done+=chunk.length;j.phase='ready';persist(j);
    await sleep(250);
  }
  update('正在核验倒序副本的全部项目与顺序…');
  const actual=await readReversePlaylist(api,j.targetId);
  if(!eq(actual.tracks.map(t=>t.uri),uris))throw Error('倒序副本核验失败，实际条目可能与原歌单不同。');
  return 'complete';
}

