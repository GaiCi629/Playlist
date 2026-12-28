import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
function element(){
 return {checked:false,disabled:false,hidden:false,value:'',textContent:'',href:'',children:[],style:{},
   parentElement:{setAttribute(){}},classList:{toggle(){}},append(...x){this.children.push(...x);},replaceChildren(...x){this.children=x;}};
}
function storage(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};}
const id=n=>String(n).padStart(22,'0');
const item=n=>({item:{uri:'spotify:track:'+id(n),id:id(n),type:'track',name:'Synthetic '+n,artists:[]},added_at:'original-'+n});
test('手机界面：子路径 OAuth 回调、扫描倒序、确认和创建副本（全模拟）',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8'),nodes=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(x=>[x[1],element()]));
 nodes.modeLikes.checked=true;nodes.reverseCopy.checked=true;
 const doc={hidden:false,getElementById(k){assert.ok(nodes[k], 'unknown element '+k);return nodes[k];},createElement:element,addEventListener(){}};
 const local=storage(),session=storage(),redirect='https://example.test/liked-order/',ns='liked-order-mobile-v1:/liked-order/:';
 session.setItem(ns+'auth',JSON.stringify({client:'a'.repeat(32),verifier:'synthetic-verifier',state:'synthetic-state',created:Date.now(),redirect,mode:'reverse'}));
 const source=id(91),target=id(92);const sourceRows=[item(1),item(2),item(1),item(3)],targetRows=[];
 let created=false,snap='empty',calls=[];
 const old={fetch:globalThis.fetch,setInterval:globalThis.setInterval};
 globalThis.document=doc;globalThis.window={addEventListener(){}};globalThis.localStorage=local;globalThis.sessionStorage=session;globalThis.history={replaceState(){}};
 globalThis.location={href:redirect+'?code=synthetic&state=synthetic-state',search:'?code=synthetic&state=synthetic-state',pathname:'/liked-order/',protocol:'https:',hostname:'example.test',assign(){}};
 globalThis.setInterval=()=>0;
 const response=x=>new Response(JSON.stringify(x),{status:200,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=async(url,options)=>{
   const u=new URL(url),p=u.pathname,m=options?.method||'GET';calls.push([m,p]);
   if(u.hostname==='accounts.spotify.com')return response({access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600});
   if(p==='/v1/me')return response({id:'mock-owner',account_id:'account-x',display_name:'Synthetic'});
   if(p==='/v1/me/playlists'&&m==='POST'){created=true;return response({id:target,snapshot_id:snap});}
   const match=p.match(/^\/v1\/playlists\/([A-Za-z0-9]{22})(\/items)?$/);assert.ok(match,p);
   const src=match[1]===source,rows=src?sourceRows:targetRows;
   if(!match[2])return response({name:src?'Original':'Reversed',snapshot_id:src?'initial':snap,owner:{id:'mock-owner'},public:false});
   if(m==='POST'){assert.ok(created);const body=JSON.parse(options.body);for(const uri of body.uris)rows.push({item:{id:uri.split(':')[2],uri,type:'track',name:'Synthetic'},added_at:'copied'});snap='complete';return response({snapshot_id:snap});}
   return response({items:rows,total:rows.length,next:null});
 };
 try{
  await import('./mobile.mjs');
  for(let i=0;i<20&&nodes.account.textContent.includes('未连接');i++)await delay(10);
  assert.equal(nodes.redirect.textContent,redirect);
  assert.match(nodes.account.textContent,/已连接/);assert.equal(nodes.modeReverse.checked,true);
  nodes.link.value='https://open.spotify.com/playlist/'+source;
  await nodes.scan.onclick();
  assert.equal(nodes.preview.hidden,false);assert.equal(nodes.reverseOptions.hidden,false);assert.equal(nodes.total.textContent,4);
  assert.equal(nodes.reverseInplace.disabled,false);assert.equal(nodes.start.disabled,true);
  nodes.confirm.checked=true;nodes.confirm.onchange();
  assert.equal(nodes.start.disabled,false);
  await nodes.start.onclick();
  assert.equal(nodes.completed.hidden,false);assert.match(nodes.completedText.textContent,/私人倒序歌单/);
  assert.deepEqual(targetRows.map(x=>x.item.uri),[...sourceRows].reverse().map(x=>x.item.uri));
  assert.equal(nodes.resultLink.href,'https://open.spotify.com/playlist/'+target);
  assert.equal(local.getItem(ns+'job'),null);
 }finally{
  globalThis.fetch=old.fetch;globalThis.setInterval=old.setInterval;
  for(const k of ['document','window','localStorage','sessionStorage','history','location'])delete globalThis[k];
 }
});
