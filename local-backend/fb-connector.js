// Phase 2 FB 連接器骨架 — 筆電瀏覽器登入態自動拆樓/同步現價
// 原則：FB 登入由 Shin 本人在開啟的瀏覽器視窗親自操作；本程式不收集、不儲存密碼。
// 登入態存在本機 fb-profile/（已 gitignore，勿上傳/勿分享）。
// 依賴選配：playwright-core + 筆電已安裝的 Chrome（channel:'chrome'），核心後端零依賴不受影響。
const fs=require('fs'),path=require('path');
const PROFILE=path.join(__dirname,'fb-profile');

function loadPlaywright(){
  try{return require('playwright-core')}catch(e){return null}
}
function status(){
  const pw=!!loadPlaywright(),profile=fs.existsSync(PROFILE);
  const ready=pw&&profile;
  return{ready,playwrightInstalled:pw,profileExists:profile,
    blocker:ready?null:(!pw?'尚未安裝 playwright-core':'尚未建立 FB 登入態（fb-profile 不存在）'),
    steps:ready?['POST /api/fb/sync {postId} 同步現價']:
      ['筆電在 local-backend 執行 npm install（安裝選配依賴）',
       '雙擊 start-fb-login.bat，瀏覽器開啟後由 Shin 本人登入 FB',
       '登入完成後關閉瀏覽器視窗，回到平台按「同步現價」']};
}

// 純函式：留言 -> 各樓最高價。留言格式需含樓層標記，如「3樓 1600」「3. 1600」「樓3 $1,600」。
// 無樓層標記的留言無法歸樓（FB 留言區為扁平串），直接忽略並計入 unmapped，誠實回報。
function parseBidComments(comments){
  const bids={};let unmapped=0;
  for(const c of comments||[]){
    const text=String(c.text||'').replace(/,/g,'');
    const m=text.match(/(?:^|\s)(?:樓\s*)?(\d{1,3})\s*(?:樓|[.、:：])\s*\$?\s*(\d{2,7})\b/)
           ||text.match(/(\d{1,3})\s*樓[^0-9]{0,6}\$?\s*(\d{2,7})\b/)
           ||text.match(/樓\s*(\d{1,3})[^0-9]{0,6}\$?\s*(\d{2,7})\b/);
    if(!m){unmapped++;continue;}
    const floor=+m[1],price=+m[2];
    if(!bids[floor]||price>bids[floor].price)
      bids[floor]={price,bidder:c.author||'待核對',raw:c.text,at:c.at||null};
  }
  return{bids,unmapped};
}

async function openContext(headless){
  const pw=loadPlaywright();
  if(!pw){const e=new Error('BLOCKER: 尚未安裝 playwright-core');e.blocker=true;e.steps=status().steps;throw e;}
  return pw.chromium.launchPersistentContext(PROFILE,{
    headless,channel:'chrome',viewport:{width:430,height:900},
    args:['--disable-blink-features=AutomationControlled']});
}

// Shin 本人登入：開啟有頭瀏覽器到 FB，等他登入後自行關閉視窗。
async function login(){
  const ctx=await openContext(false);
  const page=ctx.pages()[0]||await ctx.newPage();
  await page.goto('https://m.facebook.com/',{waitUntil:'domcontentloaded'});
  console.log('瀏覽器已開啟：請 Shin 本人登入 FB，登入完成後直接關閉瀏覽器視窗即可。');
  await new Promise(r=>ctx.on('close',r));
  console.log('登入態已存入 fb-profile/（本機專用，勿上傳）。');
}

// 同步單篇競標文留言現價。未登入/被擋時誠實拋 BLOCKER，不假裝同步成功。
async function syncPost(post){
  const st=status();
  if(!st.ready){const e=new Error('BLOCKER: '+st.blocker);e.blocker=true;e.steps=st.steps;throw e;}
  const ctx=await openContext(true);
  try{
    const page=ctx.pages()[0]||await ctx.newPage();
    await page.goto(post.url,{waitUntil:'domcontentloaded',timeout:30000});
    await page.waitForTimeout(2500);
    const loggedOut=await page.evaluate(()=>
      !!document.querySelector('input[name="pass"],input[type="password"]')||/登入|log in/i.test(document.title));
    if(loggedOut){const e=new Error('BLOCKER: FB 登入態失效，請重新執行 start-fb-login.bat 由 Shin 本人登入');
      e.blocker=true;e.steps=status().steps;throw e;}
    // 盡力展開留言（best-effort，選擇器隨 FB 改版可能失效，失效時 comments=0 誠實回報）
    for(let i=0;i<8;i++){
      const more=await page.$('text=/查看更多留言|View more comments|顯示先前留言/');
      if(!more)break;await more.click().catch(()=>{});await page.waitForTimeout(1200);
    }
    const comments=await page.evaluate(()=>{
      const out=[];const seen=new Set();
      document.querySelectorAll('[data-sigil="comment"],div[role="article"]').forEach(el=>{
        const t=(el.innerText||'').trim();if(!t||seen.has(t))return;seen.add(t);
        const lines=t.split('\n').map(s=>s.trim()).filter(Boolean);
        if(lines.length>=2)out.push({author:lines[0],text:lines.slice(1).join(' ')});
      });
      return out;
    });
    const{bids,unmapped}=parseBidComments(comments);
    return{bids,comments:comments.length,unmapped};
  }finally{await ctx.close().catch(()=>{});}
}

if(require.main===module){
  const cmd=process.argv[2];
  if(cmd==='login')login().catch(e=>{console.error(e.message);process.exit(1)});
  else console.log(JSON.stringify(status(),null,2));
}
module.exports={status,parseBidComments,syncPost,login};
