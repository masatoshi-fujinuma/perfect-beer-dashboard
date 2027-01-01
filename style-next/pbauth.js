// 全ダッシュボード共通のログイン部品（本番）
// 本番では supabase-js の signInWithOAuth({provider:'custom:line'}) に置き換える。セッションは同じオリジンの全ページで共有する。
(function(){
const KEY="pb-auth", SHARED="pb-shared-device", STORE="pb-store";
const ls={get(k){try{return localStorage.getItem(k)}catch(e){return null}},set(k,v){try{localStorage.setItem(k,v)}catch(e){}},del(k){try{localStorage.removeItem(k)}catch(e){}}};
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let ctx=null, bc=null; try{bc=new BroadcastChannel("pb-auth");}catch(e){}
// 本物のLINE（Supabase Auth）を使うときは config.js で PB_CONFIG を設定する。設定がなければ検証用の模擬モード
const CFG=window.PB_CONFIG||null, REAL=!!(CFG&&CFG.supabaseUrl&&CFG.anonKey), API=REAL?CFG.supabaseUrl.replace(/\/$/,""):"";
let sb=null, realSession=null;
if(REAL){
  sb=window.supabase.createClient(CFG.supabaseUrl,CFG.anonKey,{auth:{flowType:"pkce",persistSession:true,detectSessionInUrl:true,autoRefreshToken:true,storageKey:"pb-auth-sb"}});
  sb.auth.onAuthStateChange((ev,s)=>{ realSession=s; });
}
async function ready(){ if(REAL){ const {data}=await sb.auth.getSession(); realSession=data.session; } }

function session(){
  if(REAL) return realSession?{access_token:realSession.access_token,line_name:(realSession.user&&realSession.user.user_metadata&&realSession.user.user_metadata.name)||""}:null;
  try{return JSON.parse(ls.get(KEY)||"null")}catch(e){return null}}
function saveSession(s){ls.set(KEY,JSON.stringify(s));}
// ログイン後の戻り先（#access_token=...）を受け取る
function takeRedirect(){
  if(!location.hash.includes("access_token=")) return;
  const h=new URLSearchParams(location.hash.slice(1));
  saveSession({access_token:h.get("access_token"),refresh_token:h.get("refresh_token"),exp:Date.now()+(+h.get("expires_in")||3600)*1000,line_name:h.get("line_name")||""});
  history.replaceState(null,"",location.pathname+location.search);
  if(bc) bc.postMessage({type:"login"});
}
function login(opts){
  const u0=new URL((opts&&opts.returnTo)||location.pathname+location.search,location.href), back=u0.pathname+u0.search;
  if(REAL){ return sb.auth.signInWithOAuth({provider:"custom:line",options:{redirectTo:new URL(back,location.href).href,queryParams:isShared()?{disable_auto_login:"true"}:undefined}}); }
  const q=new URLSearchParams({provider:"custom:line",redirect_to:back});
  if(isShared()) q.set("disable_auto_login","1");
  location.href="/auth/v1/authorize?"+q;
}
async function refresh(){
  if(REAL){ const {data,error}=await sb.auth.refreshSession(); realSession=data&&data.session; return !error&&!!realSession; }
  const s=session(); if(!s) return false;
  const r=await fetch("/auth/v1/token",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({refresh_token:s.refresh_token})});
  if(!r.ok){ls.del(KEY);return false;} const j=await r.json(); saveSession(Object.assign(s,{access_token:j.access_token,refresh_token:j.refresh_token,exp:Date.now()+j.expires_in*1000})); return true;
}
// 本部管理者の「スタッフ目線で見る」：読むだけの関数以外は送らない
const VIEW_READ=new Set(["my_status","my_context","home_summary","month_status","owner_stores","person_roster","ranking_official","store_counts","store_partial_all","store_partial_score","submission_status","my_account_request","my_registration","request_store_list"]);
async function api(path,opt){
  opt=opt||{}; let s=session();
  if(!REAL&&s&&s.exp<Date.now()+30000) { await refresh(); s=session(); }
  const h=Object.assign({"content-type":"application/json"},opt.headers||{}); if(s) h.authorization="Bearer "+s.access_token;
  if(REAL){ h.apikey=CFG.anonKey; if(opt.method&&opt.method!=="GET") h.prefer=[h.prefer,"return=representation"].filter(Boolean).join(","); }
  if(ctx&&ctx.viewAs&&opt.method&&opt.method!=="GET"){ const fn=(path.match(/^\/rest\/v1\/rpc\/([a-z_0-9]+)/)||[])[1]; if(!fn||!VIEW_READ.has(fn)){ alert("表示確認モード中は保存できません（見るだけです）"); throw Object.assign(new Error("view_only"),{status:0}); } }
  path=API+path;
  let r=await fetch(path,Object.assign({},opt,{headers:h}));
  if(r.status===401&&s&&await refresh()){ h.authorization="Bearer "+session().access_token; r=await fetch(path,Object.assign({},opt,{headers:h})); }
  const txt=await r.text(); let body=null; try{body=txt?JSON.parse(txt):null}catch(e){body=txt}
  if(!r.ok) throw Object.assign(new Error((body&&body.message)||("HTTP "+r.status)),{status:r.status,body});
  return body;
}
const rpc=(fn,args)=>api("/rest/v1/rpc/"+fn,{method:"POST",body:JSON.stringify(args||{})});
// 名前は「ニックネーム（フルネーム）」で表示する（フルネームは本部が登録した本名）
const label=(nick,full)=>{nick=nick||""; full=(full||"").trim(); return full&&full.replace(/\s/g,"")!==nick.replace(/\s/g,"")?nick+"（"+full+"）":nick;};
const select=async(t,q)=>{ const r=await api("/rest/v1/"+t+(q?"?"+q:"")); if(t==="staff"&&Array.isArray(r)) r.forEach(x=>{ if("display_name" in x&&"full_name" in x){ x.nickname=x.display_name; x.display_name=label(x.display_name,x.full_name); } }); return r; };
const insert=(t,row,upsert)=>api("/rest/v1/"+t,{method:"POST",body:JSON.stringify(row),headers:upsert?{prefer:"resolution=merge-duplicates"}:{}});
// 共通ログアウト：この端末のセッションを無効にし、開いている他のページ・タブもログアウトさせる
async function logout(scope){
  const s=session();
  if(REAL){ try{await sb.auth.signOut({scope:scope||"local"});}catch(e){} realSession=null; }
  else if(s){ try{await fetch("/auth/v1/logout?scope="+(scope||"local"),{method:"POST",headers:{authorization:"Bearer "+s.access_token}});}catch(e){} }
  ls.del(KEY); sessionStorage.clear(); ctx=null; ls.set("pb-logout",String(Date.now())); if(bc) bc.postMessage({type:"logout"});
}
function onLoggedOutElsewhere(){ ctx=null; document.body.innerHTML=`<div class="wrap"><div class="gate"><img class="bear" src="img/roll.png" alt=""><div class="big">ログアウトしました</div><p>別のページでログアウトしたため、このページも閉じました。</p><button class="btn line" onclick="PB.login()">LINEでログイン</button></div></div>`; }
window.addEventListener("storage",e=>{ if(e.key==="pb-logout"||(e.key===KEY&&!e.newValue)) onLoggedOutElsewhere(); });
if(bc) bc.onmessage=e=>{ if(e.data&&e.data.type==="logout") onLoggedOutElsewhere(); };

// 共有端末（店舗のiPadなど）：一定時間操作がなければロックし、次の人はLINEで選び直す
function isShared(){return false;} ls.del(SHARED); // 2026-12-30：共有端末モードは廃止（全員が自分のLINEでログイン）
function setShared(on){ if(on) ls.set(SHARED,"1"); else ls.del(SHARED); }
let idleT=null; const IDLE=(+new URLSearchParams(location.search).get("idle")||300)*1000;
function lockNow(reason){
  logout("local").then(()=>{
    document.body.innerHTML=`<div class="lock"><div class="gate"><img class="bear" src="img/roll.png" alt=""><div class="big">ロックしました</div><p>${esc(reason||"しばらく操作がなかったため、前の人の情報を消してロックしました。")}</p><button class="btn line" id="relogin">LINEでログイン（利用者を選ぶ）</button></div></div>`;
    document.getElementById("relogin").onclick=()=>login({returnTo:location.pathname});
  });
}
function armIdle(){ if(!isShared()) return; clearTimeout(idleT); idleT=setTimeout(()=>lockNow(),IDLE); }
["click","keydown","touchstart","scroll"].forEach(ev=>addEventListener(ev,armIdle,{passive:true}));

// 画面に入る前のチェック：未ログイン→ログイン画面、未登録・承認待ち・退職→社内情報を読まずに案内だけ出す
async function require(){
  if(REAL) await ready(); else takeRedirect();
  if(!session()){ location.replace("login.html?return="+encodeURIComponent(location.pathname+location.search)); return null; }
  let status; try{ status=await rpc("my_status"); }catch(e){ status="anonymous"; }
  if(status==="anonymous"){ ls.del(KEY); location.replace("login.html?return="+encodeURIComponent(location.pathname)); return null; }
  if(status==="unregistered"&&invite.get()){ try{ await rpc("claim_invite",{p_token:invite.get(),p_line_name:(session()||{}).line_name||""}); }catch(e){} invite.del(); try{ status=await rpc("my_status"); }catch(e){} } // 招待を受けたあと別タブで戻った場合もここで紐づける
  if(status!=="active"){ gate(status); return null; }
  const rows=await rpc("my_context");
  ctx={status,staff_id:rows[0]&&rows[0].staff_id,name:rows[0]&&rows[0].display_name,roles:rows.map(r=>({store_id:r.store_id,store_name:r.store_name,is_fc:r.is_fc,role:r.role})),line_name:(session()||{}).line_name||""};
  const q=new URLSearchParams(location.search); if(q.has("as")){ if(q.get("as")) sessionStorage.setItem("pb-as",q.get("as")); else sessionStorage.removeItem("pb-as"); }
  const asCode=sessionStorage.getItem("pb-as");
  if(asCode&&ctx.roles.some(r=>r.store_id===null&&r.role==="admin")){
    const st=(await select("staff",`select=id,staff_code,display_name,full_name,status&staff_code=eq.${encodeURIComponent(asCode)}`))[0];
    if(st){ const today=new Date().toLocaleDateString("sv-SE"), stores=await select("stores","select=id,name,is_fc"), mem=(await select("memberships",`select=*&staff_id=eq.${st.id}`)).filter(m=>m.valid_from<=today&&(!m.valid_to||m.valid_to>=today));
      ctx={status:"active",staff_id:st.id,name:(st.full_name&&st.display_name.includes(st.full_name))?st.display_name:label(st.display_name,st.full_name),roles:mem.map(m=>{const x=stores.find(y=>y.id===m.store_id)||{}; return {store_id:m.store_id,store_name:x.name||null,is_fc:!!x.is_fc,role:m.role};}),line_name:"",viewAs:{code:st.staff_code,by:ctx.name}};
    } else sessionStorage.removeItem("pb-as");
  }
  armIdle(); return ctx;
}
function gate(status){
  const msg={unregistered:["このLINEアカウントは登録されていません","招待リンクを受け取っている場合は、そのリンクから開き直してください。社内の情報は表示されません。"],
    pending:["承認待ちです","本部管理者が所属を確認すると使えるようになります。社内の情報はまだ表示されません。"],
    retired:["このアカウントは利用できません","退職・停止の手続きが済んでいます。必要な場合は本部に連絡してください。"]}[status]||["利用できません",""];
  document.body.innerHTML=`<div class="wrap"><div class="gate" data-gate="${esc(status)}"><img class="bear" src="img/roll.png" alt=""><div class="big">${esc(msg[0])}</div><p>${esc(msg[1])}</p><button class="btn ghost" id="gl">ログアウト</button></div></div>`;
  document.getElementById("gl").onclick=async()=>{await logout();location.href="login.html";};
  if(status==="unregistered") requestForm();
  if(status==="pending") registrationForm();
}
const POS_JA={part:"アルバイト",employee:"社員",store_lead:"店舗責任者",hq:"本部"};
// 招待を使った人：承認待ちのあいだに所属と役職を申告してもらう（承認のときに本部が確認して決める）
async function registrationForm(){
  const box=document.querySelector("[data-gate]"); if(!box) return;
  let me=null, stores=[]; try{ me=await rpc("my_registration"); stores=await rpc("request_store_list"); }catch(e){ return; }
  if(!me) return;
  const el=document.createElement("div"); el.className="reqform"; box.insertBefore(el,document.getElementById("gl"));
  const draw=(edit)=>{ const done=me.declared_position&&!edit;
    if(done){ const sn=(stores.find(x=>x.id===me.declared_store)||{}).name||"未選択"; el.innerHTML=`<div class="note">申告ずみ：<b>${esc(me.name)}</b>・${esc(sn)}・${POS_JA[me.declared_position]}</div><button class="btn ghost" type="button" id="rgEdit">申告を直す</button>`; document.getElementById("rgEdit").onclick=()=>draw(true); return; }
    const cur=me.declared_store||(me.stores||[])[0]||"";
    const opt=[["直営",stores.filter(s=>!s.is_fc)],["FC",stores.filter(s=>s.is_fc)]].map(([g,ss])=>ss.length?`<optgroup label="${g}">${ss.map(s=>`<option value="${esc(s.id)}"${s.id===cur?" selected":""}>${esc(s.name)}</option>`).join("")}</optgroup>`:"").join("");
    el.innerHTML=`<p class="note">承認をスムーズにするため、所属と役職を教えてください。</p><div class="note">名前：<b>${esc(me.name)}</b></div>
      <label>所属（働いている店舗）<select id="rgStore"><option value="">選んでください</option>${opt}</select></label>
      <label>役職<select id="rgPos"><option value="">選んでください</option>${Object.entries(POS_JA).map(([k,v])=>`<option value="${k}"${k===me.declared_position?" selected":""}>${v}</option>`).join("")}</select></label>
      <button class="btn" id="rgSend" type="button">送信する</button><p class="note" id="rgMsg" aria-live="polite"></p>`;
    document.getElementById("rgSend").onclick=async()=>{ const st=document.getElementById("rgStore").value, ps=document.getElementById("rgPos").value, msg=document.getElementById("rgMsg");
      if(!st||!ps){ msg.textContent="所属と役職を選んでください"; return; }
      try{ const r=await rpc("set_my_registration",{p_store:st,p_position:ps}); if(r==="ok"){ me.declared_store=st; me.declared_position=ps; draw(false); } else msg.textContent="送信できませんでした："+r; }catch(e){ msg.textContent="送信できませんでした："+e.message; } }; };
  draw(false);
}
// 招待がない人の新規アカウント申請（本部管理者が承認するまで社内情報は見えない）
async function requestForm(){
  const box=document.querySelector("[data-gate]"); if(!box) return;
  let mine=null, stores=[]; try{ mine=await rpc("my_account_request"); stores=await rpc("request_store_list"); }catch(e){}
  const el=document.createElement("div"); el.className="reqform"; box.insertBefore(el,document.getElementById("gl"));
  if(mine&&mine.status==="pending"){ box.querySelector(".big").textContent="アカウント申請中です"; box.querySelector("p").textContent="本部が確認すると使えるようになります。しばらくお待ちください。";
    el.innerHTML=`<div class="note">申請内容：${esc(mine.nickname)}・${esc(mine.store||"")}（${new Date(mine.at).toLocaleDateString("ja-JP")}）</div>`; return; }
  const opt=[["直営",stores.filter(s=>!s.is_fc)],["FC",stores.filter(s=>s.is_fc)]].map(([g,ss])=>ss.length?`<optgroup label="${g}">${ss.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</optgroup>`:"").join("");
  el.innerHTML=`${mine&&mine.status==="rejected"?`<div class="note err">前回の申請は見送りになりました${mine.reason?"："+esc(mine.reason):""}。内容を確かめて、もう一度申請できます。</div>`:""}
    <p class="note">招待リンクがない方は、ここから新規アカウントを申請できます。本部が確認して承認すると使えるようになります。</p>
    <label>ニックネーム（お店での呼び名）<input id="rqNick" maxlength="30" placeholder="例：あっちゃん" autocomplete="nickname"></label>
    <label>フルネーム（本名）<input id="rqFull" maxlength="60" placeholder="例：北野敦大" autocomplete="name"></label>
    <label>働いている店舗<select id="rqStore"><option value="">選んでください</option>${opt}</select></label>
    <label>役職<select id="rqPos"><option value="">選んでください</option>${Object.entries(POS_JA).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select></label>
    <label>ひとこと（任意）<input id="rqNote" maxlength="300" placeholder="例：12月から勤務しています"></label>
    <button class="btn" id="rqSend" type="button">アカウントを申請する</button><p class="note" id="rqMsg" aria-live="polite"></p>`;
  document.getElementById("rqSend").onclick=async()=>{ const v=id=>document.getElementById(id).value.trim(), msg=document.getElementById("rqMsg");
    if(!v("rqNick")||!v("rqFull")||!v("rqStore")||!v("rqPos")){ msg.textContent="ニックネーム・フルネーム・店舗・役職を入力してください"; return; }
    try{ const r=await rpc("request_account_v2",{p_nickname:v("rqNick"),p_full_name:v("rqFull"),p_store:v("rqStore"),p_position:v("rqPos"),p_note:v("rqNote"),p_line_name:(session()||{}).line_name||""});
      if(r==="requested"||r==="already_requested"){ location.reload(); return; }
      msg.textContent={already_linked:"このLINEアカウントはすでに登録されています。",not_line:"LINEでログインしてから申請してください。",bad_store:"店舗を選び直してください。",name_required:"名前を入力してください。"}[r]||("申請できませんでした："+r);
    }catch(e){ msg.textContent="申請できませんでした："+e.message; } };
}
// 招待トークン（7日だけ保存）
const invite={get(){ try{ const v=JSON.parse(ls.get("pb-invite")||"null"); if(v&&v.t&&Date.now()-v.at<7*864e5) return v.t; }catch(e){} return new URLSearchParams(location.search).get("invite")||null; },
  set(t){ ls.set("pb-invite",JSON.stringify({t,at:Date.now()})); }, del(){ ls.del("pb-invite"); try{sessionStorage.removeItem("pb-invite")}catch(e){} }};
// 役割の判定
const ROLE_JA={staff:"スタッフ",manager:"店舗責任者",owner:"FCオーナー",owner_proxy:"店長業務代行",mg:"本部長",admin:"本部管理者",wage_approver:"時給承認"};
function rolesAt(store){ return ctx?ctx.roles.filter(r=>r.store_id===store||(r.store_id===null&&["mg","admin"].includes(r.role))).map(r=>r.role):[]; }
const can=(store,list)=>rolesAt(store).some(r=>list.includes(r));
const isGlobal=role=>!!(ctx&&ctx.roles.some(r=>r.store_id===null&&r.role===role));
// 切り替えられる店舗（自分に役割がある店舗だけ。本部MG・管理者は全店）
function myStores(all){ if(!ctx) return []; if(isGlobal("mg")||isGlobal("admin")) return all; const ids=[...new Set(ctx.roles.filter(r=>r.store_id).map(r=>r.store_id))]; return all.filter(s=>ids.includes(s.id)); }
function curStore(list){ const v=sessionStorage.getItem(STORE); if(list.find(s=>s.id===v)) return v;
  const main=ctx&&ctx.roles.find(r=>r.store_id&&["manager","owner_proxy","owner"].includes(r.role)&&list.some(s=>s.id===r.store_id)); // 兼務者は店長などの店舗を最初に開く
  return main?main.store_id:(list[0]&&list[0].id)||""; }
function setStore(id){ sessionStorage.setItem(STORE,id); }
// 共通ヘッダー
const TITLE={"index.html":"PERFECT BEER STYLE","checklist.html":"店舗評価","person.html":"個人評価","evals.html":"評価の記録・時給","staffing.html":"配置","manual.html":"マニュアル","admin.html":"管理"};
function header(active){
  const nav=[["index.html","トップ"],["checklist.html","店舗評価"],["person.html","個人評価"],["staffing.html","配置"],["manual.html","マニュアル"]].concat(isGlobal("admin")?[["admin.html","管理"]]:[]);
  const roleTxt=[...new Set(ctx.roles.map(r=>(r.store_name?r.store_name+"・":"全社・")+ROLE_JA[r.role]))].join("／");
  return `${ctx.viewAs?`<div class="viewas"><b>${esc(ctx.name)}</b>さんの画面を表示しています（見るだけ・保存はできません）<button type="button" id="pbViewEnd">表示確認を終わる</button></div>`:""}<div class="stagebar">検証用ページ（style-next）：表示の確認用です。ここで押した〇×も本番のデータに保存されます</div>
  ${active==="index.html"?`<header class="top hero"><div class="bubbles" aria-hidden="true">${Array.from({length:14},(_,i)=>`<i style="--x:${(i*37)%100}%;--d:${4+(i*7)%6}s;--s:${6+(i*5)%14}px;--w:${(i*13)%9}s"></i>`).join("")}</div><div class="sun" aria-hidden="true"><img src="img/sun.png" alt=""></div><button class="tip" id="pbTip" type="button" aria-live="polite" title="タップで次のひとこと">今日も最高の1杯を！</button><p class="kicker">OUR MISSION</p><h1 class="mission-big">最高のビール体験で、<br>人生をもっと<span class="mark">豊かに。</span></h1><p class="mission-sub">全国どこへ行っても、最高のビール体験ができる環境を作る。</p></header>`
  :`<header class="top"><div class="sun" aria-hidden="true"><img src="img/sun.png" alt=""></div><h1><span class="hash">#</span>${esc(TITLE[active]||"PERFECT BEER STYLE")}</h1><p class="mission">最高のビール体験で、人生をもっと豊かに。</p><p class="lede">もう1杯飲みたくなるビール × また明日も来たいと思える接客</p></header>`}
  <div class="bar"><span class="me" data-me><span class="av">${esc((ctx.name||"?").slice(0,1))}</span>${esc(ctx.name)}<small>${esc(roleTxt)}</small></span>
    <nav class="links">${nav.map(([h,l])=>`<a href="${h}"${h===active?' aria-current="page"':""}>${l}</a>`).join("")}</nav>
    ${isShared()?`<button class="chip" id="pbSwitch">利用者を切り替える</button>`:""}<button class="chip" id="pbLogout">ログアウト</button></div>`;
}
function wireHeader(){
  const lo=document.getElementById("pbLogout"); if(lo) lo.onclick=async()=>{await logout();location.href="login.html";};
  const ve=document.getElementById("pbViewEnd"); if(ve) ve.onclick=()=>{ sessionStorage.removeItem("pb-as"); location.href="admin.html"; };
  const sw=document.getElementById("pbSwitch"); if(sw) sw.onclick=()=>lockNow("利用者を切り替えます。前の人の情報は消しました。");
}
window.PB={POS_JA,invite,label,REAL,ready,session,login,logout,api,rpc,select,insert,require,header,wireHeader,can,rolesAt,isGlobal,myStores,curStore,setStore,isShared,setShared,esc,ROLE_JA,get ctx(){return ctx;}};
})();
