import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playlistId,normalize,readPlaylist,runJob,verifyPrefix } from './core.mjs';
const id=n=>String(n).padStart(22,'0');
const row=n=>({item:{type:'track',id:id(n),uri:'spotify:track:'+id(n),name:'Mock '+n,artists:[{name:'Test'}]}});
const makeJob=(items)=>({...normalize(items),done:0,phase:'ready',testPassed:false,lastSavedAt:0});
const noWait=async()=>{};
test('Spotify 歌单链接解析',()=>{
 assert.equal(playlistId('https://open.spotify.com/playlist/'+id(8)+'?si=test'),id(8));
 assert.equal(playlistId('spotify:playlist:'+id(8)),id(8));
 assert.throws(()=>playlistId('https://example.com/playlist/'+id(8)));
});
test('1400 首全量分页 + 40 条收藏检查',async()=>{
 const rows=Array.from({length:1400},(_,i)=>row(i+1));
 let pages=0,checks=0;
 const plan=await readPlaylist(async path=>{
   if(path.includes('/items?')) {
     const off=Number(new URL('https://mock.test'+path).searchParams.get('offset'));pages++;
     return {items:rows.slice(off,off+100),next:off+100<rows.length?'next':null,total:rows.length};
   }
   if(path.includes('/contains?')){checks++;return new URL('https://mock.test'+path).searchParams.get('uris').split(',').map(u=>u.endsWith(id(123)));}
   return {name:'Mock playlist',snapshot_id:'abc'};
 },id(42));
 assert.equal(pages,14);assert.equal(checks,35);assert.equal(plan.total,1400);assert.equal(plan.tracks.length,1400);assert.equal(plan.tracks[122].saved,true);assert.equal(plan.tracks.at(-1).id,id(1400));
});
test('保留第一次出现，拒绝本地文件和不存在的音乐',()=>{
 const out=normalize([row(1),row(2),row(1),{...row(3),is_local:true},{item:null}]);
 assert.deepEqual(out.tracks.map(t=>t.position),[1,2]);assert.equal(out.issues.length,3);
});
function mock(saved=[]) {
 let seconds=1000;const order=[], ops=[];
 for(const n of saved)order.push({track:{id:id(n)},added_at:new Date(++seconds*1000).toISOString()});
 return {order,ops,api:async(path,method)=>{
   if(path.startsWith('/me/tracks?')){
      const q=new URL('https://test'+path).searchParams,off=Number(q.get('offset')),lim=Number(q.get('limit'));
      return {items:order.slice(off,off+lim)};
   }
   const u=new URL('https://test'+path).searchParams.get('uris').slice(14);
   ops.push([method,u]);const i=order.findIndex(t=>t.track.id===u);
   if(method==='DELETE'&&i>=0)order.splice(i,1);
   if(method==='PUT'&&i<0)order.unshift({track:{id:u},added_at:new Date(++seconds*1000).toISOString()});
 }};
}
test('1400首真实算法：倒序逐首，试运行后继续，重复收藏不影响其他歌',async()=>{
 const job=makeJob(Array.from({length:1400},(_,i)=>row(i+1))), m=mock([1400,222,9999]);
 job.tracks[1399].saved=true;job.tracks[221].saved=true;
 let last;
 const persist=j=>{last=structuredClone(j)};
 assert.equal(await runJob(job,m.api,persist,{sleep:noWait}),'pilot');
 assert.equal(last.done,3);assert.equal(last.testPassed,true);
 assert.equal(await runJob(job,m.api,persist,{sleep:noWait}),'complete');
 assert.equal(m.ops.filter(x=>x[0]==='PUT').length,1400);
 assert.deepEqual(m.ops.filter(x=>x[0]==='PUT').map(x=>x[1]),Array.from({length:1400},(_,i)=>id(1400-i)));
 assert.deepEqual(m.order.map(x=>x.track.id),[...Array.from({length:1400},(_,i)=>id(i+1)),id(9999)]);
});
test('取消收藏后网络中断，断点恢复先补回该歌',async()=>{
 const job=makeJob([row(1),row(2),row(3),row(4)]);job.tracks[3].saved=true;
 const m=mock([4,99]);let committed;const persist=j=>{committed=structuredClone(j)};
 let fail=true;
 const api=async(p,method)=>{
   if(method==='PUT'&&fail){fail=false;throw Error('mock offline');}
   return m.api(p,method);
 };
 await assert.rejects(()=>runJob(job,api,persist,{sleep:noWait}),/mock offline/);
 assert.equal(committed.phase,'save');assert.equal(committed.done,0);
 assert.equal(await runJob(committed,api,persist,{sleep:noWait}),'pilot');
 assert.equal(await runJob(committed,api,persist,{sleep:noWait}),'complete');
 assert.deepEqual(m.order.map(x=>x.track.id),[id(1),id(2),id(3),id(4),id(99)]);
});
test('相同时间戳或歌曲顺序错乱必须举报失败',async()=>{
 const same='2026-12-27T00:00:00Z';
 assert.equal((await verifyPrefix(async()=>({items:[{track:{id:id(1)},added_at:same},{track:{id:id(2)},added_at:same}]}),[id(1),id(2)])).ok,false);
 assert.equal((await verifyPrefix(async()=>({items:[{track:{id:id(2)},added_at:same}]}),[id(1)])).ok,false);
});


