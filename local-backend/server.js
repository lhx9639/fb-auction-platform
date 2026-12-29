// FB競標智慧平台 本機後端 v0.2 — 零依賴 Node >=18
// 啟動: node server.js  (PORT 預設 8787, 綁 0.0.0.0 供 Tailscale 連入)
const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||8787, DB=path.join(__dirname,'data.json');
let db={posts:[],lots:[],giveaways:[],audit:[]};
try{db=JSON.parse(fs.readFileSync(DB,'utf8'))}catch(e){}
const save=()=>fs.writeFileSync(DB,JSON.stringify(db,null,2));
const audit=m=>{db.audit.unshift({at:new Date().toISOString(),m});db.audit=db.audit.slice(0,200);save()};
const send=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj))};
const body=req=>new Promise(r=>{let d='';req.on('data',c=>d+=c);req.on('end',()=>{try{r(JSON.parse(d||'{}'))}catch(e){r({})}})});

// ---------- 拆標解析 ----------
// 只認編號樓層（1. 2. 1、 1樓 (1) 等）為樓；規則/亮點/版本/說明行
// 一律併入主文資訊或該樓說明，絕不自成一樓。
const RULE_RE=/(結標|增額|出價|留言|得標|棄標|匯款|運費|郵寄|面交|延時|防尾刀|直購規則|競標規則|注意事項|請勿|禁止|違規|封鎖|起標價?\s*[:：]?\s*\d+\s*元?\s*$)/;
const FLOOR_RE=/^(?:樓層|編號|第)?\s*\(?(\d{1,3})\)?\s*(?:樓)?\s*[.、．:：)）\-—]\s*(.+)$/;
const FLOOR_RE2=/^(\d{1,3})\s*樓\s*[:：]?\s*(.+)$/; // 「3樓 1998 …」無標點

function floorCandidate(line){
  let m=line.match(FLOOR_RE2)||line.match(FLOOR_RE);
  if(!m)return null;
  const num=+m[1],title=m[2].trim();
  if(!title||num<1||num>200)return null;
  if(/^\d{4}\b/.test(line))return null; // 年份行不是樓
  return{num,title};
}

// 規則區也常用 1. 2. 3. 編號；取「最長連續編號串」為樓層區，
// 並對含規則關鍵字的標題扣分，避免把規則誤認成樓。
function pickFloorRun(cands){
  let best=null;
  for(let s=0;s<cands.length;s++){
    if(cands[s].num!==1)continue;
    const run=[cands[s]];let expect=2;
    for(let i=s+1;i<cands.length;i++){
      if(cands[i].num===expect){run.push(cands[i]);expect++;}
      else if(cands[i].num===1)break; // 新的一串開始
    }
    const penalty=run.filter(c=>RULE_RE.test(c.title)).length*2;
    const score=run.length-penalty;
    if(!best||score>best.score||(score===best.score&&run.length>=best.run.length))best={run,score};
  }
  return best?best.run:[];
}

function parseCloseAt(text,now=new Date()){
  // 支援: 2026/12/29 23:30、12/29（二）晚上21:30結標、12月29日 21:30、今晚21:30結標
  const t=text.replace(/\s+/g,' ');
  let m=t.match(/(20\d{2})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?\s*(?:\([^)]*\)|（[^）]*）)?\s*(?:晚上|晚間|下午)?\s*(\d{1,2})[:：](\d{2})/);
  if(!m)m=t.match(/(\d{1,2})[\/月](\d{1,2})日?\s*(?:\([^)]*\)|（[^）]*）)?\s*(?:晚上|晚間|下午)?\s*(\d{1,2})[:：](\d{2})/)&&[null,now.getFullYear(),...t.match(/(\d{1,2})[\/月](\d{1,2})日?\s*(?:\([^)]*\)|（[^）]*）)?\s*(?:晚上|晚間|下午)?\s*(\d{1,2})[:：](\d{2})/).slice(1)];
  if(!m){const n=t.match(/(?:今晚|今天|今夜)[^0-9]{0,6}(\d{1,2})[:：](\d{2})/);
    if(n)m=[null,now.getFullYear(),now.getMonth()+1,now.getDate(),n[1],n[2]];}
  if(!m)return null;
  const[,y,mo,d,h,mi]=m.map(Number);
  if(h>23||mi>59||mo<1||mo>12||d<1||d>31)return null;
  const p=n=>String(n).padStart(2,'0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+08:00`;
}

function parseIncrement(text){
  const pats=[/增額[^0-9]{0,12}(\d+)\s*元?/,/每標\s*(\d+)\s*(?:元|倍數)/,/一標\s*(\d+)\s*元?/,/加價[^0-9]{0,8}(\d+)\s*元?/];
  for(const p of pats){const m=text.match(p);if(m)return +m[1];}
  return null;
}

function parseExtension(text){
  if(/準時結標|不延時|無延時|不延長/.test(text))return 0;
  const m=text.match(/(?:延時|延長|防尾刀)[^0-9]{0,10}(\d+)\s*分鐘/);
  return m?+m[1]:null;
}

function parsePost(text){
  const lines=String(text||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const cands=[];
  lines.forEach((line,i)=>{const c=floorCandidate(line);if(c)cands.push({...c,line:i});});
  const run=pickFloorRun(cands);
  const floorLine=new Map(run.map(c=>[c.line,c]));
  const info=[],lots=[];let cur=null;
  lines.forEach((line,i)=>{
    const f=floorLine.get(i);
    if(f){cur={floor:f.num,title:f.title,description:''};lots.push(cur);return;}
    if(!cur||RULE_RE.test(line))info.push(line);           // 主文/規則資訊
    else cur.description+=(cur.description?'\n':'')+line; // 併入該樓說明（版本/卡況等）
  });
  lots.forEach(l=>{
    const all=l.title+'\n'+l.description;
    const s=all.match(/起標(?:價)?\s*[:：]?\s*(\d+)/); if(s)l.startPrice=+s[1];
    const b=all.match(/直購(?:價)?\s*[:：]?\s*(\d+)/); if(b)l.buyNowPrice=+b[1];
  });
  const titleLine=lines.find(l=>!floorCandidate(l)&&l.length<=60);
  return{title:titleLine||'競標文',info:info.join('\n'),lots,
    closeAt:parseCloseAt(text),increment:parseIncrement(text),extensionMinutes:parseExtension(text)};
}

// ---------- HTTP ----------
let seq=Date.now();
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://x');
 if(u.pathname==='/'||u.pathname==='/index.html'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(__dirname,'public','index.html')))}
 if(u.pathname==='/health')return send(res,200,{ok:true,service:'FB競標智慧平台',version:'0.2.0',time:new Date().toISOString()});
 if(u.pathname==='/api/status')return send(res,200,{posts:db.posts,lots:db.lots,giveaways:db.giveaways,audit:db.audit.slice(0,30),serverTime:new Date().toISOString()});
 if(req.method==='POST'&&u.pathname==='/api/split'){ // 拆標: 只認編號樓層
   const b=await body(req); if(!b.url||/facebook\.com|fb\.com/.test(b.url)===false)return send(res,400,{error:'請貼 FB 競標文連結'});
   const parsed=parsePost(b.text||'');
   if(!parsed.lots.length)return send(res,400,{error:'未找到編號樓層（1. 2. 3. …），請貼上完整競標文內文'});
   // 同連結重拆: 先清舊文舊樓，避免重複累積
   const old=db.posts.filter(p=>p.url===b.url).map(p=>p.id);
   if(old.length){db.posts=db.posts.filter(p=>!old.includes(p.id));db.lots=db.lots.filter(l=>!old.includes(l.postId));}
   const post={id:++seq,url:b.url,title:b.title||parsed.title,info:parsed.info,
     closeAt:b.closeAt||parsed.closeAt,increment:b.increment||parsed.increment||100,
     extensionMinutes:parsed.extensionMinutes,createdAt:new Date().toISOString()};
   db.posts.unshift(post);
   parsed.lots.slice().reverse().forEach(l=>db.lots.unshift({id:++seq,postId:post.id,floor:l.floor,title:l.title,
     description:l.description,startPrice:l.startPrice??null,buyNowPrice:l.buyNowPrice??null,
     currentPrice:null,highestBidder:null,cap:null,triggerPrice:null,status:'watch',updatedAt:null}));
   audit('拆標 '+post.title+' '+parsed.lots.length+'樓 結標='+(post.closeAt||'未解析')+' 增額='+post.increment);save();
   return send(res,200,{ok:true,post,floors:parsed.lots.length});}
 if(req.method==='POST'&&u.pathname==='/api/lot'){const b=await body(req);const lot=db.lots.find(l=>l.id==b.id);if(!lot)return send(res,404,{error:'lot not found'});
   ['cap','triggerPrice','currentPrice','highestBidder','status','title'].forEach(k=>{if(b[k]!==undefined)lot[k]=b[k]});
   lot.updatedAt=new Date().toISOString();audit('更新樓層 '+lot.floor+' 頂標='+(lot.cap??'—'));save();return send(res,200,{ok:true,lot});}
 if(req.method==='POST'&&u.pathname==='/api/giveaway'){const b=await body(req);const g={id:++seq,url:b.url,title:b.title||'推文抽獎',status:'pending'};db.giveaways.unshift(g);save();return send(res,200,{ok:true,g});}
 if(req.method==='POST'&&u.pathname==='/api/sync'){ // 同步: 本機版無 FB 執行器, 誠實回報需手動更新現價
   return send(res,200,{ok:false,reason:'本機版尚未串 FB 執行器：請手動更新現價/最高者，勿假裝即時同步'});}
 send(res,404,{error:'not found'});
});
if(require.main===module)server.listen(PORT,'0.0.0.0',()=>console.log('FB競標智慧平台 http://0.0.0.0:'+PORT+'  (Tailscale: http://<筆電Tailscale-IP>:'+PORT+')'));
module.exports={parsePost,parseCloseAt,parseIncrement,parseExtension};
