import { playlistId, readPlaylist, runJob, verifyPrefix } from './core.mjs';
import { readReversePlaylist, makeReverseJob, runReverseJob, isReverseJob, validReverseJob, reverseProgressTotal } from './reverse.mjs';
const $=id=>document.getElementById(id);
const REDIRECT=new URL('./',location.href).href;
const NS='liked-order-mobile-v1:'+new URL(REDIRECT).pathname+':';
const JOB=NS+'job', CLIENT=NS+'client', AUTH=NS+'auth', RATE=NS+'rate';
const SCOPES='user-library-read user-library-modify playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public';
const clean=x=>String(x??'').slice(0,500);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const b64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const random=n=>b64(crypto.getRandomValues(new Uint8Array(n)));
const signal=()=>typeof AbortSignal.timeout==='function'?AbortSignal.timeout(30000):undefined;
let tokens=null,user=null,job=null,plan=null,report=null,busy=false,pause=false,broken=false,retryUntil=0,state='idle',status='等待连接',error='',scanKey='',mode='likes';
const isReversePlan=p=>p?.kind==='reverse'||isReverseJob(p);
const selectedReverse=()=> $('reverseInplace').checked?'inplace':'copy';
function validLikesJob(j){return j.version===1&&j.owner&&Array.isArray(j.tracks)&&Array.isArray(j.issues)&&Number.isInteger(j.done)&&j.done>=0&&j.done<=j.tracks.length&&['ready','remove','save'].includes(j.phase)&&j.tracks.every(t=>/^[A-Za-z0-9]{22}$/.test(t.id)&&t.uri==='spotify:track:'+t.id);}
try {
 $('client').value=localStorage.getItem(CLIENT)||'';
 retryUntil=Number(localStorage.getItem(RATE))||0;
 const raw=localStorage.getItem(JOB);
 if(raw){
   job=JSON.parse(raw);
   if(!validLikesJob(job)&&!validReverseJob(job))throw Error('invalid checkpoint');
   mode=isReverseJob(job)?'reverse':'likes';state='paused';status='发现未完成任务，重新授权原账号后可以继续。';retryUntil=Math.max(retryUntil,Number(job.retryUntil)||0);
 }
}catch{job=null;broken=true;error='无法安全读取断点文件。请检查浏览器存储，不会覆盖未知任务。';}
function persist(j){localStorage.setItem(JOB,JSON.stringify(j));}
function rateUntil(n){retryUntil=n;localStorage.setItem(RATE,String(n));if(job){job.retryUntil=n;persist(job);}}
function clearCheckpoint(){localStorage.removeItem(JOB);}
async function tokenRequest(params){
 let r;
 try{r=await fetch('https://accounts.spotify.com/api/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params),signal:signal()});}catch{throw Error('无法连接 Spotify 授权服务，请检查网络。');}
 if(!r.ok)throw Error('Spotify 授权失败（HTTP '+r.status+'）。检查 Client ID、HTTPS 回调及账号授权。');
 const d=await r.json();if(!d.access_token)throw Error('没有获得访问令牌。');
 tokens={access:d.access_token,refresh:d.refresh_token||tokens?.refresh,expires:Date.now()+Number(d.expires_in)*1000,client:params.client_id};
}
async function access(){
 if(!tokens)throw Error('请先连接 Spotify。');
 if(Date.now()>tokens.expires-60000){if(!tokens.refresh)throw Error('授权已过期，请重新连接。');await tokenRequest({grant_type:'refresh_token',refresh_token:tokens.refresh,client_id:tokens.client});}
 return tokens.access;
}
async function api(path,method='GET',payload){
 const nonIdempotent=payload!==undefined&&method!=='GET';
 for(let tries=0,refreshed=false;;){
   if(retryUntil>Date.now()&&path!=='/me')throw Error('Spotify 配额尚未恢复，请等到界面所示时间。');
   const token=await access();
   let res;
   try{res=await fetch('https://api.spotify.com/v1'+path,{method,headers:{Authorization:'Bearer '+token,...(payload!==undefined?{'Content-Type':'application/json'}:{})},...(payload!==undefined?{body:JSON.stringify(payload)}:{}),signal:signal()});}
   catch(e){
     if(nonIdempotent)throw Error('网络中断，修改结果尚无法确认。断点已保留，继续时先核对实际歌单，避免重复写入。');
     if(++tries>3)throw Error('网络请求失败，已停止。请检查网络并继续任务。');await wait(1000*tries);continue;
   }
   if(res.status===401&&!refreshed&&tokens?.refresh){refreshed=true;tokens.expires=0;await access();continue;}
   if(res.status===429){
     const raw=res.headers.get('retry-after'), seconds=Number(raw);const ms=raw!==null&&Number.isFinite(seconds)&&seconds>=0?Math.max(2000,Math.ceil(seconds*1000)):60000;
     rateUntil(Date.now()+ms);status='Spotify 请求限流，等待 '+Math.ceil(ms/1000)+' 秒…';render();
     if(ms>60000||pause||++tries>4)throw Error('达到 Spotify 请求限制，进度已保存。限制结束后再继续。');
     await wait(ms+500);rateUntil(0);continue;
   }
   if(res.status>=500){if(nonIdempotent)throw Error('Spotify 服务暂时异常，修改结果需核对。已保留断点，不会盲目重试。');if(++tries<=3){await wait(1000*tries);continue;}}
   if(!res.ok)throw Error('Spotify 返回 HTTP '+res.status+'。'+(res.status===403?'检查账号权限、API 应用资格及歌单归属。':res.status===401?'请重新授权。':'请求未成功，未跳过任何条目。'));
   const body=await res.text();return body?JSON.parse(body):null;
 }
}
function hide(id,yes){$(id).hidden=yes;}
function txt(id,v){$(id).textContent=v??'';}
function trackList(el,tracks){
 el.replaceChildren();
 for(const t of tracks){
   const row=document.createElement('div');row.className='track';
   const idx=document.createElement('span');idx.className='idx';idx.textContent='#'+t.position;
   const info=document.createElement('div');info.className='info';
   const a=document.createElement(t.id?'a':'span');a.className='name';a.textContent=t.name||'未知条目';
   if(t.id){a.href='https://open.spotify.com/'+(t.type==='episode'?'episode':'track')+'/'+t.id;a.target='_blank';a.rel='noopener noreferrer';}
   const artist=document.createElement('small');artist.textContent=t.artist;info.append(a,artist);row.append(idx,info);
   if(t.saved){const sp=document.createElement('span');sp.className='saved';sp.textContent='已收藏';row.append(sp);}
   el.append(row);
 }
}
function setMode(next){
 if(busy||job)return;
 if(mode!==next){mode=next;plan=null;report=null;scanKey='';error='';state='idle';status=user?'请输入歌单链接。':'等待连接';}
 render();
}
function render(){
 const p=job||plan,blocked=retryUntil>Date.now(),running=busy&&state==='running',connected=!!user,reverse=isReversePlan(p);
 $('modeLikes').checked=mode==='likes';$('modeReverse').checked=mode==='reverse';
 $('modeLikes').disabled=busy||!!job;$('modeReverse').disabled=busy||!!job;
 hide('globalError',!error);txt('globalError',error);
 txt('account',connected?'已连接 · '+user.name:'未连接');$('account').classList.toggle('connected',connected);
 $('connect').disabled=busy||!$('terms').checked;hide('disconnect',!connected&&!job);
 $('disconnect').disabled=busy;$('scan').disabled=!connected||busy||!!job||broken||blocked;
 txt('scanHint',mode==='reverse'?'扫描只读取，比较原顺序和反转后的顺序，不会修改歌单。':'扫描只读取，不改变收藏。支持分页读取 1400+ 首。');
 txt('jobTitle',state==='complete'?'任务完成':p?p.name:'等待任务');txt('status',status);
 const total=job?(isReverseJob(job)?reverseProgressTotal(job):job.tracks.length):p?(reverse&&selectedReverse()==='inplace'?Math.max(0,p.tracks.length-1):p.tracks.length):(report?.workTotal??report?.done??0);
 const done=job?.done??report?.done??0;
 const pc=total?Math.round(done/total*1000)/10:state==='complete'?100:0;
 txt('count',done+' / '+total);txt('percent',pc+'%');$('bar').style.width=pc+'%';$('bar').parentElement.setAttribute('aria-valuenow',pc);
 txt('progressHint',job?.kind==='reverse-inplace'?'已完成移动次数 / 总移动次数':job?.kind==='reverse-copy'?'已添加条目 / 总条目':reverse?'倒序任务会根据选择的方式显示进度。':'已完成收藏 / 可导入歌曲');
 hide('rate',!blocked);if(blocked)txt('rate','Spotify 限制尚未结束，预计可继续时间：'+new Date(retryUntil).toLocaleString());
 hide('pending',!job||job.phase==='ready');
 if(job&&job.phase!=='ready')txt('pending',isReverseJob(job)?'上一次歌单修改的结果可能尚未确认。恢复时会先核对真实顺序，避免重复操作。':'存在一首未完成的收藏操作，请保留断点并继续恢复。');
 hide('pause',!running);hide('resume',!job||busy);$('resume').disabled=!user||job?.owner!==user.id||blocked||broken;
 hide('pilot',state!=='pilot');hide('completed',state!=='complete');
 if(report){
   if(report.kind==='reverse-copy')txt('completedText','已新建私人倒序歌单，并核验全部 '+report.total+' 个条目，原歌单没有被修改。');
   else if(report.kind==='reverse-inplace')txt('completedText','原歌单 '+report.total+' 个条目已完整倒序，并通过顺序校验。');
   else txt('completedText','已核验 '+report.done+' 首时间戳与顺序。原歌单 '+report.total+' 项，跳过 '+report.skipped+' 项。请在 Spotify 中按添加日期从新到旧排序。');
   hide('resultLink',!report.targetId);if(report.targetId)$('resultLink').href='https://open.spotify.com/playlist/'+report.targetId;
 }else hide('resultLink',true);
 hide('preview',!p);
 if(p){
   const key=p.kind+':'+p.playlistId+':'+p.name+':'+p.snapshot+':'+p.total;
   const canCopy=reverse&&p.tracks.length>0&&!p.issues.length;
   const canInplace=reverse&&p.tracks.length>0&&!!user?.spotifyId&&p.ownerId===user.spotifyId;
   if(scanKey!==key){
     scanKey=key;$('confirm').checked=false;$('allowIssues').checked=false;
     if(reverse){
       $('reverseInplace').checked=p.kind==='reverse-inplace'||(!canCopy&&canInplace);
       $('reverseCopy').checked=!$('reverseInplace').checked;
       txt('firstHeading','原歌单开头（原位置）');txt('lastHeading','倒序后开头（原位置）');
       trackList($('first'),p.tracks.slice(0,4));trackList($('last'),[...p.tracks].reverse().slice(0,4));
     }else{
       txt('firstHeading','原歌单开头');txt('lastHeading','原歌单末尾（从这里开始导入）');
       trackList($('first'),p.tracks.slice(0,4));trackList($('last'),p.tracks.slice(-4));
     }
     $('issues').replaceChildren();for(const item of p.issues){const d=document.createElement('div');d.textContent='#'+item.position+' '+item.name+' — '+item.why;$('issues').append(d);}
   }
   txt('playlistName',p.name);txt('total',p.total);hide('issueBlock',!p.issues.length);
   txt('issueIntro',reverse?p.issues.length+' 个条目不能完整复制。拥有该歌单时仍可尝试原地倒序（按位置移动）。':'有 '+p.issues.length+' 项无法原样迁移。');
   hide('reverseOptions',!reverse);
   hide('confirmation',!!job||state!=='preview');
   if(reverse){
     const repeated=p.tracks.filter(t=>t.uri).length-new Set(p.tracks.map(t=>t.uri).filter(Boolean)).size;
     txt('eligible',p.tracks.filter(t=>t.copyable).length);txt('eligibleLabel','可复制条目');txt('existing',repeated);txt('existingLabel','重复条目（保留）');
     $('reverseCopy').disabled=!canCopy||busy||!!job;$('reverseInplace').disabled=!canInplace||busy||!!job;
     const method=selectedReverse();
     txt('reverseHint',!canInplace?'原地修改仅适用于你自己拥有的歌单。':!canCopy?'此歌单包含不可复制条目，只能尝试原地移动。':'你可以选择任一方式。副本通常更快。');
     hide('issuesCheck',true);
     txt('confirmNotice',method==='inplace'?'将直接改变原歌单顺序。不会删除歌曲，但可能因限流分多次完成；请勿同时手动修改该歌单。清除任务不会还原已经完成的移动。':'创建新的私人倒序歌单，保留原歌单不变。请勿同时修改新创建的副本。');
     txt('confirmText',method==='inplace'?'我确认要直接反转原歌单，并了解原来的排列顺序会改变。':'我确认创建一份完整倒序副本，不修改原歌单。');
     txt('start',method==='inplace'?'反转原歌单':'创建倒序副本');
     $('start').disabled=busy||blocked||!p.tracks.length||!$('confirm').checked||(method==='copy'?!canCopy:!canInplace);
   }else{
     txt('eligible',p.tracks.length);txt('eligibleLabel','可导入歌曲');txt('existing',p.tracks.filter(t=>t.saved).length);txt('existingLabel','需重新收藏');
     hide('issuesCheck',!p.issues.length);
     txt('confirmNotice','将从最后一首逐个收藏；已收藏的目标歌曲会先取消再重新收藏，添加日期会更新。原歌单和无关歌曲不改动。迁移时请勿自行增删收藏。');
     txt('confirmText','我确认以上影响，并同意先迁移末尾最多 3 首进行时间戳试运行。');txt('start','开始试运行');
     $('start').disabled=busy||blocked||!p.tracks.length||!$('confirm').checked||(p.issues.length>0&&!$('allowIssues').checked);
   }
 }else scanKey='';
}
function fail(e){error=clean(e?.message||e);render();}
function assertUser(){if(!user||!tokens)throw Error('请先连接 Spotify。');}
async function connect(){
 if(busy)return;error='';
 const client=$('client').value.trim();if(!/^[a-fA-F0-9]{32}$/.test(client))throw Error('请填写 32 位 Client ID，不要填写 Client Secret。');
 if(!$('terms').checked)throw Error('请先确认使用条款。');
 if(location.protocol!=='https:'&&location.hostname!=='127.0.0.1')throw Error('请通过正式 HTTPS 网站访问。');
 localStorage.setItem(CLIENT,client);
 const verifier=random(48),stateValue=random(24);
 const challenge=b64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));
 sessionStorage.setItem(AUTH,JSON.stringify({client,verifier,state:stateValue,created:Date.now(),redirect:REDIRECT,mode}));
 const q=new URLSearchParams({client_id:client,response_type:'code',redirect_uri:REDIRECT,scope:SCOPES,state:stateValue,code_challenge_method:'S256',code_challenge:challenge,show_dialog:'true'});
 location.assign('https://accounts.spotify.com/authorize?'+q);
}
async function finishAuth(){
 const params=new URLSearchParams(location.search);
 if(!params.has('code')&&!params.has('error'))return;
 const code=params.get('code'),given=params.get('state'),denied=params.get('error');
 history.replaceState({},'',location.pathname);
 const raw=sessionStorage.getItem(AUTH);sessionStorage.removeItem(AUTH);
 if(denied)throw Error('Spotify 授权未完成：'+clean(denied));
 if(!raw)throw Error('授权会话已丢失。请在同一浏览器标签页重新连接。');
 const a=JSON.parse(raw);
 if(!a.state||given!==a.state||Date.now()-a.created>600000||a.redirect!==REDIRECT||!code)throw Error('授权状态校验失败，请重新连接。');
 if(!job)mode=a.mode==='reverse'?'reverse':'likes';
 busy=true;status='正在验证 Spotify 账号…';render();
 try{
  await tokenRequest({grant_type:'authorization_code',code,redirect_uri:REDIRECT,client_id:a.client,code_verifier:a.verifier});
  const me=await api('/me');if(!me?.account_id&&!me?.id)throw Error('无法核验账号身份。');
  user={id:me.account_id||me.id,spotifyId:me.id??null,name:clean(me.display_name||me.id)};error='';plan=null;
  status=job?'账号已连接，可在原账号下继续任务。':'账号已连接，请输入歌单链接。';state=job?'paused':'idle';
 }catch(e){tokens=null;user=null;throw e;}finally{busy=false;render();}
}
async function scan(){
 assertUser();if(busy||job||broken)throw Error('已有任务或正在操作。');
 const id=playlistId($('link').value);
 busy=true;state='scanning';status=mode==='reverse'?'正在读取歌单每个条目及顺序…':'正在扫描全部歌曲及收藏状态…';error='';plan=null;report=null;render();
 try{plan=mode==='reverse'?await readReversePlaylist(api,id):await readPlaylist(api,id);state='preview';status='扫描完成，请核对后开始。';}
 catch(e){state='idle';status='扫描失败。';throw e;}finally{busy=false;render();}
}
async function transfer(){
 busy=true;pause=document.hidden;state='running';status='开始处理…';error='';render();
 try{
  if(job.lastSavedAt)await wait(Math.max(0,1300-(Date.now()-job.lastSavedAt)));
  const opts={stopped:()=>pause,update:x=>{status=x;render();}};
  const reverse=isReverseJob(job);
  const result=await (reverse?runReverseJob(job,api,persist,opts):runJob(job,api,persist,opts));
  if(result==='complete'){
    report={kind:job.kind||'likes',done:job.done,workTotal:reverse?reverseProgressTotal(job):job.tracks.length,total:job.total,skipped:reverse?0:job.issues.length,targetId:reverse?(job.targetId||job.playlistId):null};
    clearCheckpoint();job=null;plan=null;state='complete';
    status=reverse?'完成！已通过最终歌单顺序核验。':'完成！全部可导入曲目的顺序与时间戳均通过校验。';
  }else{
    state=result;status=result==='pilot'?'试运行通过，确认后继续导入剩余歌曲。':'已安全暂停，之后可以从断点继续。';
  }
 }catch(e){state='paused';status='已停止，断点已保留，未跳过失败条目。';error=clean(e.message);}
 finally{busy=false;render();}
}
async function start(){
 assertUser();if(busy||!plan||job||!plan.tracks.length||!$('confirm').checked)throw Error('请先扫描并确认操作影响。');
 if(document.hidden)throw Error('请保持页面位于前台。');
 if(retryUntil>Date.now())throw Error('请等待限流恢复。');
 const reverse=plan.kind==='reverse';
 if(!reverse&&plan.issues.length&&!$('allowIssues').checked)throw Error('存在无法原样导入的项目，需要明确确认。');
 busy=true;render();
 try{
  const latest=await api('/playlists/'+plan.playlistId+'?fields=snapshot_id');
  if(plan.snapshot&&latest.snapshot_id!==plan.snapshot)throw Error('扫描后歌单被修改，请重新扫描。');
  job=reverse?makeReverseJob(plan,selectedReverse(),user,random(9)):{...plan,owner:user.id,version:1,done:0,phase:'ready',testPassed:false,lastSavedAt:0,retryUntil:0};
  try{persist(job);}catch(e){job=null;throw Error('浏览器无法保存断点，未开始任何歌单修改。');}
 }finally{busy=false;render();}
 await transfer();
}
async function resume(){
 assertUser();if(busy||!job||job.owner!==user.id)throw Error('请登录创建任务的同一账号。');
 if(retryUntil>Date.now())throw Error('请等待限流恢复。');
 if(document.hidden)throw Error('请保持页面位于前台。');
 if(!isReverseJob(job)&&!job.testPassed&&job.done>=Math.min(3,job.tracks.length)){
  busy=true;try{const check=await verifyPrefix(api,[...job.tracks].reverse().slice(0,job.done).reverse().map(t=>t.id));if(!check.ok)throw Error('试运行仍未通过：'+check.reason);job.testPassed=true;persist(job);}finally{busy=false;render();}
 }
 await transfer();
}
async function exclusive(fn){
 if(navigator.locks?.request){
  await navigator.locks.request(NS+'task',{ifAvailable:true},async lock=>{if(!lock)throw Error('另一个标签页正在执行任务，请使用原标签页。');await fn();});
 }else await fn();
}
function disconnect(){
 if(busy)return;
 const warning=isReverseJob(job)?'清除断点不会撤销已移动的歌曲，也不会删除已创建的副本。确定断开？':job?'断开会清除断点。若有歌曲尚未重新收藏，请先继续任务。确定断开？':'确定断开账号并清除本地任务？';
 if(!confirm(warning))return;
 clearCheckpoint();localStorage.removeItem(RATE);sessionStorage.removeItem(AUTH);
 job=null;plan=null;report=null;user=null;tokens=null;retryUntil=0;broken=false;error='';state='idle';status='已断开并清除浏览器任务数据。';render();
}
function action(fn){return async()=>{try{error='';render();await fn();}catch(e){fail(e);}};}
$('modeLikes').onchange=()=>setMode('likes');$('modeReverse').onchange=()=>setMode('reverse');
$('connect').onclick=action(connect);$('scan').onclick=action(scan);
$('start').onclick=action(()=>exclusive(start));$('resume').onclick=action(()=>exclusive(resume));$('disconnect').onclick=action(disconnect);
$('pause').onclick=()=>{pause=true;status='等待当前请求处理完毕后暂停…';render();};
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText(REDIRECT);txt('copy','已复制');}catch{fail(Error('请手动复制回调地址。'));}};
function changeReverse(){$('confirm').checked=false;render();}
$('reverseCopy').onchange=changeReverse;$('reverseInplace').onchange=changeReverse;
for(const id of ['confirm','allowIssues','terms'])$(id).onchange=render;
document.addEventListener('visibilitychange',()=>{if(document.hidden&&busy&&state==='running'){pause=true;status='页面切到后台，正在安全暂停。';render();}});
window.addEventListener('pagehide',()=>{if(busy&&state==='running')pause=true;});
window.addEventListener('storage',e=>{if(e.key===JOB&&busy&&state==='running'){pause=true;status='另一标签页已更改断点，正在暂停。';render();}});
txt('redirect',REDIRECT);render();setInterval(render,1600);finishAuth().catch(fail);
