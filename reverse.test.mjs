import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readReversePlaylist, makeReverseJob, runReverseJob, reverseProgressTotal } from './reverse.mjs';
const id=n=>String(n).padStart(22,'0');
const row=(n,serial=n,kind='track')=>({item:{id:id(n),uri:'spotify:'+kind+':'+id(n),type:kind,name:'Synthetic '+n,artists:[{name:'Test'}]},added_at:'position-'+serial,added_by:{id:'mock-owner'}});
const local={item:{type:'track',uri:'spotify:local:mock:mock:mock:1',name:'Local',is_local:true},is_local:true,added_at:'local'};
const missing={item:null,added_at:'missing'};
const user={id:'account-1',spotifyId:'mock-owner'};
const nowait=async()=>{};
const opRef='example_ref_1';
const keys=rows=>rows.map(x=>[x.item?.uri??null,x.added_at??null]);
function mock(rows,owner=user.spotifyId){
 const source=id(9999);let rev=0,created=0;
 const lists=new Map([[source,{id:source,name:'Original',snapshot_id:'v0',owner:{id:owner},public:false,description:'',rows:structuredClone(rows)}]]);
 const ops=[],records=new Map();for(const x of rows)if(x.item?.uri)records.set(x.item.uri,x.item);
 let loseMethod=null,loseType=null;let written=0;
 const touch=p=>p.snapshot_id='v'+(++rev);
 const api=async(s,method='GET',body)=>{
   const u=new URL('https://mock.test'+s),pathname=u.pathname;
   if(pathname==='/me/playlists'){
     if(method==='POST'){
       const newId=id(10000+(++created));const p={id:newId,...body,owner:{id:user.spotifyId},rows:[],snapshot_id:'v'+(++rev)};lists.set(newId,p);ops.push({method,type:'create',body});
       if(loseMethod==='POST'&&loseType==='create'){loseMethod=null;throw Error('lost create response');}
       return {id:p.id,snapshot_id:p.snapshot_id};
     }
     const entries=[...lists.values()].map(({rows,...p})=>p),off=Number(u.searchParams.get('offset'))||0,lim=Number(u.searchParams.get('limit'))||50;
     return {items:entries.slice(off,off+lim),next:off+lim<entries.length?'next':null,total:entries.length};
   }
   const m=pathname.match(/^\/playlists\/([A-Za-z0-9]{22})(\/items)?$/);assert.ok(m,'known synthetic endpoint');
   const p=lists.get(m[1]);assert.ok(p,'known playlist');
   if(!m[2]){const {rows,...meta}=p;return structuredClone(meta);}
   if(method==='GET'){
     const off=Number(u.searchParams.get('offset')),lim=Number(u.searchParams.get('limit'));
     return {items:structuredClone(p.rows.slice(off,off+lim)),total:p.rows.length,next:off+lim<p.rows.length?'next':null};
   }
   if(method==='PUT'){
     assert.equal(body.snapshot_id,p.snapshot_id);
     const items=p.rows.splice(body.range_start,body.range_length);
     const index=body.insert_before>body.range_start?body.insert_before-body.range_length:body.insert_before;
     p.rows.splice(index,0,...items);touch(p);ops.push({method,type:'reorder',body,id:p.id});written++;
     if(loseMethod==='PUT'){loseMethod=null;throw Error('lost reorder response');}
     return {snapshot_id:p.snapshot_id};
   }
   if(method==='POST'){
     assert.ok(body.uris.length<=100);for(const uri of body.uris)p.rows.push({item:structuredClone(records.get(uri)),added_at:'new-'+(++written),added_by:{id:user.spotifyId}});
     touch(p);ops.push({method,type:'add',body,id:p.id});
     if(loseMethod==='POST'&&loseType==='add'){loseMethod=null;throw Error('lost add response');}
     return {snapshot_id:p.snapshot_id};
   }
   throw Error('unexpected synthetic mutation');
 };
 return {api,source,lists,ops,setLose(m,t){loseMethod=m;loseType=t;},change(id){const p=lists.get(id);p.rows.splice(0,1);touch(p);}};
}
const make=async(m,mode)=>makeReverseJob(await readReversePlaylist(m.api,m.source),mode,user,opRef);

test('倒序读取重复歌曲、节目、本地文件和下架条目，不静默去重',async()=>{
 const m=mock([row(1),row(2),row(1,3),row(3,4,'episode'),local,missing]);
 const plan=await readReversePlaylist(m.api,m.source);
 assert.equal(plan.total,6);assert.equal(plan.tracks[0].uri,plan.tracks[2].uri);
 assert.equal(plan.issues.length,2);assert.throws(()=>makeReverseJob(plan,'copy',user,opRef),/无法完整复制/);
 assert.equal(makeReverseJob(plan,'inplace',user,opRef).tracks.length,6);
});
test('1400条倒序副本只需14批，顺序、重复曲目及节目完整保留',async()=>{
 const rows=Array.from({length:1400},(_,i)=>row(i===1399?1:i+1,i,i===100?'episode':'track'));
 const m=mock(rows),j=await make(m,'copy');
 assert.equal(await runReverseJob(j,m.api,()=>{},{sleep:nowait}),'complete');
 assert.equal(j.done,1400);assert.equal(m.ops.filter(x=>x.type==='add').length,14);
 assert.equal(m.ops.filter(x=>x.type==='create').length,1);
 assert.equal(m.lists.get(j.targetId).public,false);
 assert.deepEqual(m.lists.get(j.targetId).rows.map(x=>x.item.uri),[...rows].reverse().map(x=>x.item.uri));
 assert.deepEqual(keys(m.lists.get(m.source).rows),keys(rows));
});
test('原地倒序保留全部位置和元数据，包括重复条目、本地音乐',async()=>{
 const rows=[row(1,1),row(2,2),row(1,3),local,missing,row(5,5)];
 const m=mock(rows),j=await make(m,'inplace');
 assert.equal(await runReverseJob(j,m.api,()=>{},{sleep:nowait}),'complete');
 assert.equal(j.done,5);assert.equal(reverseProgressTotal(j),5);
 assert.deepEqual(keys(m.lists.get(m.source).rows),keys([...rows].reverse()));
 assert.ok(m.ops.every(x=>x.type==='reorder'));
});
test('原地修改只允许歌单所有者，避免误修改他人歌单',async()=>{
 const m=mock([row(1),row(2)],'other-owner');
 assert.throws(()=>makeReverseJob({kind:'reverse',tracks:[row(1)],ownerId:'other-owner'},'inplace',user,opRef),/自己拥有/);
 const plan=await readReversePlaylist(m.api,m.source);
 assert.doesNotThrow(()=>makeReverseJob(plan,'copy',user,opRef));
});
test('原地移动响应丢失：读取实际状态后继续，不重复移动',async()=>{
 const rows=[row(1),row(2),row(3),row(4),row(5)];const m=mock(rows),j=await make(m,'inplace');
 let checkpoint;const persist=x=>checkpoint=structuredClone(x);
 m.setLose('PUT');await assert.rejects(()=>runReverseJob(j,m.api,persist,{sleep:nowait}),/lost reorder/);
 assert.equal(checkpoint.phase,'moving');assert.equal(checkpoint.done,0);
 assert.equal(await runReverseJob(checkpoint,m.api,persist,{sleep:nowait}),'complete');
 assert.equal(m.ops.filter(x=>x.type==='reorder').length,4);
 assert.deepEqual(keys(m.lists.get(m.source).rows),keys([...rows].reverse()));
});
test('添加副本响应丢失：比较实际前缀，不会重复加入100首',async()=>{
 const rows=Array.from({length:205},(_,i)=>row(i+1));const m=mock(rows),j=await make(m,'copy');
 let checkpoint;const save=x=>checkpoint=structuredClone(x);
 m.setLose('POST','add');await assert.rejects(()=>runReverseJob(j,m.api,save,{sleep:nowait}),/lost add/);
 assert.equal(checkpoint.phase,'adding');assert.equal(checkpoint.done,0);
 assert.equal(await runReverseJob(checkpoint,m.api,save,{sleep:nowait}),'complete');
 assert.equal(m.ops.filter(x=>x.type==='add').length,3);
 assert.deepEqual(m.lists.get(checkpoint.targetId).rows.map(x=>x.item.uri),[...rows].reverse().map(x=>x.item.uri));
});
test('创建副本响应丢失：通过任务编号找回唯一副本',async()=>{
 const m=mock([row(1),row(2)]),j=await make(m,'copy');let checkpoint;const save=x=>checkpoint=structuredClone(x);
 m.setLose('POST','create');await assert.rejects(()=>runReverseJob(j,m.api,save,{sleep:nowait}),/lost create/);
 assert.equal(checkpoint.phase,'creating');assert.equal(checkpoint.targetId,null);
 assert.equal(await runReverseJob(checkpoint,m.api,save,{sleep:nowait}),'complete');
 assert.equal(m.ops.filter(x=>x.type==='create').length,1);
});
test('检测到暂停期间的外部编辑立即停止，不再继续修改',async()=>{
 const m=mock([row(1),row(2),row(3),row(4)]),j=await make(m,'inplace');
 assert.equal(await runReverseJob(j,m.api,()=>{},{sleep:nowait,stopped:()=>j.done>=1}),'paused');
 const prior=m.ops.length;m.change(m.source);
 await assert.rejects(()=>runReverseJob(j,m.api,()=>{},{sleep:nowait}),/顺序与断点不一致/);
 assert.equal(m.ops.length,prior);
});
