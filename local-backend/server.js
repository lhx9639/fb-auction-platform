// FB競標智慧平台 本機後端 v0.1 — 零依賴 Node >=18
// 啟動: node server.js  (PORT 預設 8787, 綁 0.0.0.0 供 Tailscale 連入)
const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||8787, DB=path.join(__dirname,'data.json');
let db={posts:[],lots:[],giveaways:[],audit:[]};
try{db=JSON.parse(fs.readFileSync(DB,'utf8'))}catch(e){}
const save=()=>fs.writeFileSync(DB,JSON.stringify(db,null,2));
const audit=m=>{db.audit.unshift({at:new Date().toISOString(),m});db.audit=db.audit.slice(0,200);save()};
const send=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj))};
const body=req=>new Promise(r=>{let d='';req.on('data',c=>d+=c);req.on('end',()=>{try{r(JSON.parse(d||'{}'))}catch(e){r({})}})});
let seq=Date.now();
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://x');
 if(u.pathname==='/'||u.pathname==='/index.html'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(__dirname,'public','index.html')))}
 if(u.pathname==='/health')return send(res,200,{ok:true,service:'FB競標智慧平台',version:'0.1.0',time:new Date().toISOString()});
 if(u.pathname==='/api/status')return send(res,200,{posts:db.posts,lots:db.lots,giveaways:db.giveaways,audit:db.audit.slice(0,30),serverTime:new Date().toISOString()});
 if(req.method==='POST'&&u.pathname==='/api/split'){ // 拆標: 貼 FB 連結+內文, 以樓層標記切分
   const b=await body(req); if(!b.url||/facebook\.com|fb\.com/.test(b.url)===false)return send(res,400,{error:'請貼 FB 競標文連結'});
   const post={id:++seq,url:b.url,title:b.title||'競標文',closeAt:b.closeAt||null,increment:b.increment||100,createdAt:new Date().toISOString()};
   db.posts.unshift(post);
   const lines=(b.text||'').split(/\n+/).map(s=>s.trim()).filter(Boolean);
   const floors=lines.length?lines:['（待補樓層：貼上內文後重新拆標）'];
   floors.forEach((t,i)=>db.lots.unshift({id:++seq,postId:post.id,floor:i+1,title:t,currentPrice:null,highestBidder:null,cap:null,triggerPrice:null,status:'watch',updatedAt:null}));
   audit('拆標 '+post.title+' '+floors.length+'樓');save();
   return send(res,200,{ok:true,post,floors:floors.length});}
 if(req.method==='POST'&&u.pathname==='/api/lot'){const b=await body(req);const lot=db.lots.find(l=>l.id==b.id);if(!lot)return send(res,404,{error:'lot not found'});
   ['cap','triggerPrice','currentPrice','highestBidder','status','title'].forEach(k=>{if(b[k]!==undefined)lot[k]=b[k]});
   lot.updatedAt=new Date().toISOString();audit('更新樓層 '+lot.floor+' 頂標='+(lot.cap??'—'));save();return send(res,200,{ok:true,lot});}
 if(req.method==='POST'&&u.pathname==='/api/giveaway'){const b=await body(req);const g={id:++seq,url:b.url,title:b.title||'推文抽獎',status:'pending'};db.giveaways.unshift(g);save();return send(res,200,{ok:true,g});}
 if(req.method==='POST'&&u.pathname==='/api/sync'){ // 同步: 本機版無 FB 執行器, 誠實回報需手動更新現價
   return send(res,200,{ok:false,reason:'本機版尚未串 FB 執行器：請手動更新現價/最高者，勿假裝即時同步'});}
 send(res,404,{error:'not found'});
});
server.listen(PORT,'0.0.0.0',()=>console.log('FB競標智慧平台 http://0.0.0.0:'+PORT+'  (Tailscale: http://<筆電Tailscale-IP>:'+PORT+')'));
