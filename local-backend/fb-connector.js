// FB 連接器（真連接器）— 筆電瀏覽器登入態自動拆樓/同步現價/代標出價
// 原則：FB 登入由 Shin 本人在開啟的瀏覽器視窗親自操作；本程式不收集、不儲存、不經手密碼。
// 登入態統一存在 user_data/fb-profile/（已 gitignore，勿上傳/勿分享）；舊 fb-profile/ 自動遷移。
// 依賴選配：playwright-core + 筆電已安裝的 Chrome（channel:'chrome'），核心後端零依賴不受影響。
// 瀏覽器操作全部走單例 persistent context + 串列佇列：同一時間只開一個頁面做一件事，
// 避免多個同步/出價同時操作同一登入態互相干擾（同一場競標只准一個執行路徑）。
const fs = require('fs');
const path = require('path');

function cookieFilesIn(d){const out=[];for(const rel of ['Default/Network/Cookies','Default/Cookies','Network/Cookies','Cookies']){try{const st=fs.statSync(path.join(d,rel));if(st.size>0){let hasCUser=false;try{hasCUser=fs.readFileSync(path.join(d,rel),'latin1').includes('c_user')}catch(e){}out.push({rel,size:st.size,mtimeMs:st.mtimeMs,hasCUser})}}catch(e){}}return out}
function profileHasCUser(d){return cookieFilesIn(d).some(c=>c.hasCUser)}
function profileCandidates(){
  const list=[];
  const add=d=>{if(d){const r=path.resolve(d);if(!list.includes(r))list.push(r)}};
  add(process.env.FB_PROFILE_DIR);
  if(process.env.FB_PROFILE_DIR)add(path.resolve(process.env.FB_PROFILE_DIR,'..','..','fb-profile'));
  if(process.env.USER_DATA_DIR)add(path.join(path.dirname(path.resolve(process.env.USER_DATA_DIR)),'fb-profile'));
  if(process.env.USER_DATA_DIR)add(path.join(path.resolve(process.env.USER_DATA_DIR),'fb-profile'));
  add(path.join(__dirname,'user_data','fb-profile'));
  add(path.resolve(__dirname,'..','user_data','fb-profile'));
  add(path.resolve(__dirname,'..','..','user_data','fb-profile'));
  add(path.join(__dirname,'fb-profile'));
  add(path.resolve(__dirname,'..','..','fb-profile'));
  return list;
}
// 選「真的有 Cookies 且最新」的 profile，避免 login 與 watchdog 在不同資料夾各存一份時讀到空的那份
function resolveProfile(){
  const cands=profileCandidates();
  let best=null;
  for(const d of cands){const cf=cookieFilesIn(d);if(!cf.length)continue;const mt=Math.max(...cf.map(x=>x.mtimeMs));const cu=cf.some(c=>c.hasCUser)?1:0;if(!best||cu>best.cu||(cu===best.cu&&mt>best.mt))best={dir:d,mt,cu}}
  return best?best.dir:cands[0];
}
const PROFILE = resolveProfile();
function profileDiag(){
  return {profileDir:PROFILE,exists:(()=>{try{return fs.readdirSync(PROFILE).length>0}catch(e){return false}})(),
    cookies:cookieFilesIn(PROFILE),
    candidates:profileCandidates().map(d=>({dir:d,cookies:cookieFilesIn(d)}))};
}
// 自動遷移：舊版 login 存 <base>/fb-profile，後端讀 user_data/fb-profile。
// 候選舊路徑：本檔同層 fb-profile、以及 releases/<v> 執行時 base 層 ../../fb-profile。
function dirNonEmpty(d){ try{ return fs.readdirSync(d).length>0; }catch(e){ return false; } }
function migrateLegacyProfile(){
  try{
    const candidates=profileCandidates().filter(d=>d!==PROFILE);
    for(const legacy of candidates){
      if(path.resolve(legacy)===PROFILE || !dirNonEmpty(legacy)) continue;
      if(dirNonEmpty(PROFILE)){
        // 兩邊都有：舊路徑較新（剛登入完）才換，舊的備份不刪；新路徑較新則保留
        const mt=d=>{let m=0;for(const f of ['','Default','Default/Cookies','Default/Network/Cookies']){try{m=Math.max(m,fs.statSync(path.join(d,f)).mtimeMs)}catch(e){}}return m};
        if(profileHasCUser(PROFILE) && !profileHasCUser(legacy)) continue;
        if(profileHasCUser(PROFILE)===profileHasCUser(legacy) && mt(legacy)<=mt(PROFILE)) continue;
        const bak=PROFILE+'.bak-'+Date.now();
        try{ fs.renameSync(PROFILE,bak); console.log('[fb-connector] 舊登入態備份至 '+bak); }catch(e){ continue; }
      }
      fs.mkdirSync(path.dirname(PROFILE),{recursive:true});
      try{ if(fs.existsSync(PROFILE)) fs.rmdirSync(PROFILE); }catch(e){}
      try{ fs.renameSync(legacy,PROFILE); }
      catch(e){ fs.cpSync(legacy,PROFILE,{recursive:true}); fs.rmSync(legacy,{recursive:true,force:true}); }
      console.log('[fb-connector] 登入態已自動遷移 '+legacy+' -> '+PROFILE);
      break;
    }
  }catch(e){ console.log('[fb-connector] 登入態遷移失敗（不刪除舊資料）: '+e.message); }
}
migrateLegacyProfile();

// ---------------------------------------------------------------- 狀態
const state = {
  lastSyncAt: null,        // 最後一次成功同步/出價的 ISO 時間
  lastError: null,         // 最後一次失敗訊息（成功後清除）
  lastErrorAt: null,
  failureStreakStart: null,// 連續失敗起點（offline 判定用）
  knownBlocker: null,      // 已偵測到的登入失效/驗證阻擋訊息
};

function recordSuccess() {
  state.lastSyncAt = new Date().toISOString();
  state.lastError = null;
  state.lastErrorAt = null;
  state.failureStreakStart = null;
  state.knownBlocker = null;
}
function recordFailure(err) {
  const now = new Date().toISOString();
  state.lastError = err && err.message ? err.message : String(err);
  state.lastErrorAt = now;
  if (!state.failureStreakStart) state.failureStreakStart = now;
  if (err && err.blocker && /登入|驗證|checkpoint|鎖定/i.test(state.lastError)) {
    state.knownBlocker = state.lastError;
  }
}
function resetState() {
  state.lastSyncAt = null;
  state.lastError = null;
  state.lastErrorAt = null;
  state.failureStreakStart = null;
  state.knownBlocker = null;
}

let pwCache = null;
let pwTried = false;
function loadPlaywright() {
  if (pwTried) return pwCache;
  pwTried = true;
  try { pwCache = require('playwright-core'); } catch (e) {
    try { pwCache = require('playwright'); } catch (e2) { pwCache = null; }
  }
  return pwCache;
}
function profileExists() {
  try { return fs.readdirSync(PROFILE).length > 0; } catch (e) { return false; }
}
function loginSteps() {
  return [
    '筆電在 local-backend 執行 npm install（安裝選配依賴 playwright-core）',
    '雙擊 login_fb.bat，瀏覽器開啟後由 Shin 本人登入 FB（程式不經手密碼）',
    '登入完成後關閉瀏覽器視窗，回到平台按「同步現價」',
  ];
}
function status(nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const pw = !!loadPlaywright();
  const profile = profileExists();
  const ready = pw && profile && !state.knownBlocker;
  let blocker = null;
  if (!pw) blocker = '尚未安裝 playwright-core';
  else if (!profile) blocker = '尚未建立 FB 登入態（fb-profile 不存在或為空）';
  else if (state.knownBlocker) blocker = state.knownBlocker;
  const lastSyncMs = state.lastSyncAt ? Date.parse(state.lastSyncAt) : null;
  const streakMs = state.failureStreakStart ? Date.parse(state.failureStreakStart) : null;
  // offline：同步連續失敗超過 60 秒（或最後成功已超過 60 秒且其後有失敗）
  const offline = !!(
    (streakMs && now - streakMs > 60000) ||
    (lastSyncMs && state.lastErrorAt && Date.parse(state.lastErrorAt) > lastSyncMs && now - lastSyncMs > 60000)
  );
  return {
    ready,
    blocker,
    steps: ready
      ? ['POST /api/fb/sync {postId} 同步現價', 'fetchPost(url) 擷取貼文 / placeBid(post, lot, amount) 出價']
      : loginSteps(),
    playwrightInstalled: pw,
    profileExists: profile,
    profileDir: PROFILE,
    profileDiag: profileDiag(),
    lastSyncAt: state.lastSyncAt,
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt,
    offline,
    stale: !!(lastSyncMs && now - lastSyncMs > 60000),
    queueLength: pending,
  };
}
function makeBlocker(message, code) {
  const e = new Error('BLOCKER: ' + message);
  e.blocker = true;
  e.code = code || 'FB_BLOCKER';
  e.steps = loginSteps();
  return e;
}

// ---------------------------------------------------------------- 純函式：編號正規化
// emoji/全形編號正規化：1️⃣->1、1️⃣2️⃣->12、①->1、❶->1、１->1
function normalizeNumbers(s) {
  return String(s == null ? '' : s)
    .replace(/([0-9])️?⃣/g, '$1')
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[①-⑳]/g, c => String(c.charCodeAt(0) - 0x2460 + 1))
    .replace(/[❶-❿]/g, c => String(c.charCodeAt(0) - 0x2776 + 1))
    .replace(/[⓵-⓾]/g, c => String(c.charCodeAt(0) - 0x24F5 + 1));
}
const CN_DIGIT = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
function cnToNum(s) {
  if (s.indexOf('十') >= 0) {
    const parts = s.split('十');
    const tens = parts[0] ? (CN_DIGIT[parts[0]] || 0) : 1;
    const ones = parts[1] ? (CN_DIGIT[parts[1]] || 0) : 0;
    return tens * 10 + ones;
  }
  return CN_DIGIT[s] || null;
}
// 中文數字樓層正規化：三樓->3樓、第二十一樓->第21樓、第三組->第3組
function normalizeFloorText(s) {
  return normalizeNumbers(s)
    .replace(/([一二三四五六七八九十]{1,3})\s*樓/g, (m, cn) => {
      const n = cnToNum(cn);
      return n ? n + '樓' : m;
    })
    .replace(/第([一二三四五六七八九十]{1,3})\s*組/g, (m, cn) => {
      const n = cnToNum(cn);
      return n ? '第' + n + '組' : m;
    });
}

// 解析一行開頭的樓層標記：1. / 1、/ 1樓 / 第1組 / 編號1 / (1) / 【1】/ #1 / 樓1 / emoji 編號
// 回傳 {floor, title, restLines} 或 null。純數字開頭無標記（年份/金額行）不算樓。
function floorMarker(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  const rawFirst = lines[0];
  const emojiMark = /^[0-9]️?⃣|^[①-⑳❶-❿⓵-⓾]/.test(rawFirst);
  const line = normalizeFloorText(rawFirst.replace(/^[^\p{L}\p{N}【\[(（#]+/u, ''));
  let m = null;
  let unit = null;
  if ((m = line.match(/^(?:樓層|編號|第)\s*(\d{1,3})\s*(樓|組|號)?\s*[.、．:：\-—]?\s*(.*)$/))) {
    unit = m[2] || null;
  } else if ((m = line.match(/^樓\s*(\d{1,3})\s*[.、．:：\-—]?\s*(.*)$/))) {
    m = [m[0], m[1], '樓', m[2]];
    unit = '樓';
  } else if ((m = line.match(/^(\d{1,3})\s*(樓|組|號)\s*[.、．:：\-—]?\s*(.*)$/))) {
    unit = m[2];
    if (unit === '組') return null; // 「2組」多半是數量說明，需「第2組」才是樓
  } else if ((m = line.match(/^(?:【|\[|\(|（|#)\s*(\d{1,3})\s*(?:】|\]|\)|）)?\s*[.、．:：\-—]?\s*(.*)$/))) {
    m = [m[0], m[1], null, m[2]];
  } else if ((m = line.match(/^(\d{1,3})\s*[.、．:：)）]\s*(.*)$/))) {
    m = [m[0], m[1], null, m[2]];
  } else if (emojiMark && (m = line.match(/^(\d{1,3})\s+(.*)$/))) {
    m = [m[0], m[1], null, m[2]];
  } else {
    return null;
  }
  const floor = parseInt(m[1], 10);
  if (!floor || floor < 1 || floor > 200) return null;
  if (/^\d{4}\b/.test(line)) return null; // 年份行不是樓
  return { floor, title: (m[3] || '').trim(), restLines: lines.slice(1), unit };
}

function isBidLikeTitle(title) {
  return /^\$?\s*\d[\d,]*\s*(元|塊)?\s*[!！。]?\s*$/.test(String(title || '').trim());
}
// 干擾樓過濾：規則/公告/卡位/抽獎/閒聊不自成一樓
function isInterference(text, title) {
  const t = String(title || '').trim();
  const first = String(text || '').split(/\r?\n/)[0] || '';
  if (/抽獎|推文抽|分享抽|留言抽|參加抽/.test(first)) return true;
  if (/卡位|佔位|占位|留位/.test(t) || /^(卡位|佔位|占位|留位)/.test(first.trim())) return true;
  if (/^(推+|幫推|讚|加油|路過|簽到|卡|\+1|來了|支持|好卡|漂亮|坐等|圍觀)[!！~。\s]*$/.test(t)) return true;
  if (/^(規則|公告|說明|注意事項|競標規則|交易規則|抽獎活動)/.test(t)) return true;
  if (/結標|增額|匯款|運費|注意事項|請勿|禁止|棄標|得標後|交易方式|出價規則|競標規則|防尾刀|出貨方式|郵寄|面交/.test(t)) return true;
  return false;
}
function parsePriceFields(lot, text) {
  const s = String(text || '');
  const start = s.match(/起標(?:價|金額)?\s*[:：]?\s*\$?\s*([\d,]+)/);
  if (start) lot.startPrice = parseInt(start[1].replace(/,/g, ''), 10);
  const buy = s.match(/直購(?:價)?\s*[:：]?\s*\$?\s*([\d,]+)/);
  if (buy) lot.buyNowPrice = parseInt(buy[1].replace(/,/g, ''), 10);
  return lot;
}

// ---------------------------------------------------------------- 純函式：留言出價解析
function normalizeLots(lots) {
  if (!lots) return null;
  const out = [];
  if (Array.isArray(lots)) {
    for (const l of lots) {
      if (typeof l === 'number') out.push({ floor: l });
      else if (l && typeof l === 'object') {
        const floor = l.floor != null ? l.floor : (l.num != null ? l.num : l.lotFloor);
        if (floor != null) {
          out.push({
            floor: Number(floor),
            commentId: l.commentId || l.sourceCommentId || l.fbCommentId || null,
            author: l.author || null,
          });
        }
      }
    }
  } else if (typeof lots === 'object') {
    for (const k of Object.keys(lots)) {
      const v = lots[k] || {};
      out.push({ floor: Number(k), commentId: v.commentId || null, author: v.author || null });
    }
  }
  return out.length ? out : null;
}

const AMOUNT = '(\\d{1,3}(?:,\\d{3})+|\\d{2,7})';
// 留言 -> 各樓最高價。支援兩種出價型態：
//  (a) 扁平留言「3樓 1600」「11. 700」「樓3 $1,500」「三樓 800」
//  (b) 樓層留言底下的回覆純金額「1600」（靠 parentCommentId 對應樓層留言，
//      或 parentAuthor 唯一對應一樓時對應）
// lots 可選：給了就只認這些樓（未知樓層計 unmapped），不給則接受任何樓層（舊介面相容）。
// 樓層定義留言本身（賣家編號樓）不算出價、也不計 unmapped；其餘無法歸樓的留言計 unmapped。
function parseBidComments(comments, lots) {
  const list = comments || [];
  const lotsNorm = normalizeLots(lots);
  const knownFloors = lotsNorm ? new Set(lotsNorm.map(l => l.floor)) : null;
  const idToFloor = new Map();
  const authorToFloors = new Map();
  const noteAuthor = (author, floor) => {
    if (!author) return;
    if (!authorToFloors.has(author)) authorToFloors.set(author, new Set());
    authorToFloors.get(author).add(floor);
  };
  if (lotsNorm) {
    for (const l of lotsNorm) {
      if (l.commentId) idToFloor.set(String(l.commentId), l.floor);
      noteAuthor(l.author, l.floor);
    }
  }
  const depths = list.map(c => (typeof c.depth === 'number' ? c.depth : null)).filter(d => d !== null);
  const minDepth = depths.length ? Math.min.apply(null, depths) : 0;
  // 從一級編號留言推導 commentId -> 樓層（樓層定義留言）
  for (const c of list) {
    const depth = typeof c.depth === 'number' ? c.depth : minDepth;
    if (depth !== minDepth) continue;
    const marker = floorMarker(c.text);
    if (!marker || isBidLikeTitle(marker.title) || isInterference(c.text, marker.title)) continue;
    if (c.commentId && !idToFloor.has(String(c.commentId))) idToFloor.set(String(c.commentId), marker.floor);
    noteAuthor(c.author, marker.floor);
  }

  const bids = {};
  let unmapped = 0;
  const record = (floor, price, c) => {
    if (!floor || floor < 1 || floor > 200 || !price || price <= 0) return false;
    if (knownFloors && !knownFloors.has(floor)) return false;
    if (!bids[floor] || price > bids[floor].price) {
      bids[floor] = {
        price,
        bidder: c.author || '待核對',
        at: c.at || null,
        commentId: c.commentId || null,
        raw: c.text,
      };
    }
    return true;
  };

  const flatRes = [
    new RegExp('(?:^|[\\s，,;；/])(?:第\\s*)?(\\d{1,3})\\s*(?:樓|號)\\s*(?:出價)?\\s*[:：]?\\s*\\$?\\s*' + AMOUNT + '(?!\\d)', 'g'),
    new RegExp('(?:^|[\\s，,;；/])樓\\s*(\\d{1,3})\\s*(?:出價)?\\s*[:：]?\\s*\\$?\\s*' + AMOUNT + '(?!\\d)', 'g'),
    new RegExp('(?:^|[\\s，,;；/])(\\d{1,3})\\s*([.、:：])\\s*\\$?\\s*' + AMOUNT + '(?!\\d)', 'g'),
  ];

  for (const c of list) {
    const text = normalizeFloorText(String(c.text || ''));
    const depth = typeof c.depth === 'number' ? c.depth : minDepth;
    // 樓層定義留言本身不是出價（避免「1. 1998拉普拉斯」被誤讀成 1樓出價1998）
    const marker = floorMarker(c.text);
    if (c.commentId && idToFloor.has(String(c.commentId)) && marker && !isBidLikeTitle(marker.title)) {
      continue;
    }
    if (marker && depth === minDepth && /^(19|20)\d{2}\D/.test(marker.title)) continue;
    if (marker && depth === minDepth && /^\d+\//.test(marker.title)) continue;
    // (a) 扁平出價：一則留言可含多樓出價，全部解析
    const candidates = [];
    flatRes.forEach((re, idx) => {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        let floor, price;
        if (idx === 2) {
          floor = parseInt(m[1], 10);
          price = parseInt(m[3].replace(/,/g, ''), 10);
          // 「21:30結標」是時間不是出價
          if (m[2] === ':' || m[2] === '：') {
            if (floor <= 23 && price < 100) continue;
          }
        } else {
          floor = parseInt(m[1], 10);
          price = parseInt(m[2].replace(/,/g, ''), 10);
        }
        if (!candidates.some(x => x.floor === floor && x.price === price)) {
          candidates.push({ floor, price });
        }
      }
    });
    if (candidates.length) {
      let mapped = false;
      for (const cand of candidates) {
        if (record(cand.floor, cand.price, c)) mapped = true;
      }
      if (!mapped) unmapped++;
      continue;
    }
    // (b) 回覆純金額
    const pure = text.trim().match(new RegExp('^\\$?\\s*' + AMOUNT + '\\s*(?:元|塊)?\\s*[!！。]?\\s*$'));
    if (pure) {
      const price = parseInt(pure[1].replace(/,/g, ''), 10);
      let floor = null;
      if (c.parentCommentId && idToFloor.has(String(c.parentCommentId))) {
        floor = idToFloor.get(String(c.parentCommentId));
      } else if (c.parentAuthor && authorToFloors.has(c.parentAuthor) && authorToFloors.get(c.parentAuthor).size === 1) {
        floor = Array.from(authorToFloors.get(c.parentAuthor))[0];
      } else if (knownFloors && knownFloors.size === 1) {
        floor = Array.from(knownFloors)[0];
      }
      if (floor && record(floor, price, c)) continue;
      unmapped++;
      continue;
    }
    unmapped++;
  }
  return { bids, unmapped };
}

// ---------------------------------------------------------------- 純函式：拆樓
// 從一級留言拆樓：優先賣家（fetched.author）的編號留言；賣家沒有編號樓時
// 才用其他人的編號留言。出價型留言（3樓 1600）與規則/卡位/抽獎/閒聊一律過濾。
function extractCommentLots(fetched) {
  const comments = fetched.comments || [];
  const mainImages = fetched.images || [];
  const depths = comments.map(c => (typeof c.depth === 'number' ? c.depth : null)).filter(d => d !== null);
  const minDepth = depths.length ? Math.min.apply(null, depths) : 0;
  const candidates = [];
  for (const c of comments) {
    const depth = typeof c.depth === 'number' ? c.depth : minDepth;
    if (depth !== minDepth) continue;
    const marker = floorMarker(c.text);
    if (!marker) continue;
    if (isBidLikeTitle(marker.title)) continue; // 出價留言不是樓
    if (isInterference(c.text, marker.title)) continue;
    const images = c.images || [];
    if (!marker.title && !marker.restLines.length && !images.length) continue;
    candidates.push({ comment: c, marker });
  }
  const seller = fetched.author || null;
  const sellerCands = seller ? candidates.filter(x => x.comment.author === seller) : [];
  const pool = sellerCands.length ? sellerCands : candidates;

  const byFloor = new Map();
  for (const x of pool) {
    const c = x.comment;
    const marker = x.marker;
    const images = c.images || [];
    let title = marker.title;
    let descLines = marker.restLines.slice();
    if (!title && descLines.length && !isInterference(descLines[0], descLines[0])) {
      title = descLines.shift();
    }
    if (!title) title = marker.floor + '樓';
    const existing = byFloor.get(marker.floor);
    if (!existing) {
      const lot = {
        floor: marker.floor,
        title,
        description: descLines.join('\n'),
        thumb: images[0] || mainImages[marker.floor - 1] || mainImages[0] || null,
        images: images.slice(),
        commentId: c.commentId || null,
        author: c.author || null,
        source: 'comment',
      };
      parsePriceFields(lot, c.text);
      byFloor.set(marker.floor, lot);
    } else {
      // 同樓重複留言（如賣家補圖/更新）：保留第一則的 commentId（回覆出價要對準原樓），
      // 只補圖與說明，不換樓。
      if (!existing.thumb && images[0]) existing.thumb = images[0];
      if (images.length && !existing.images.length) existing.images = images.slice();
      const extra = [title].concat(descLines).join('\n').trim();
      if (extra && existing.description.indexOf(extra) < 0 && existing.title !== title) {
        existing.description = (existing.description ? existing.description + '\n' : '') + extra;
      }
      parsePriceFields(existing, c.text);
    }
  }
  return Array.from(byFloor.values()).sort((a, b) => a.floor - b.floor);
}

// fetched（fetchPost 回傳）-> 拆樓結果。
// 先用主文 parsePostFn 拆樓；主文無編號樓時改用一級留言拆樓。
// 每樓帶 thumb（留言圖優先，其次主文圖依樓序/首圖）與 commentId（供回覆出價對準）。
// 回傳保留 parsePostFn 的 title/info/rules/closeAt/increment 等欄位，另加
// source('main'|'comments'|'none')、lots、bids、unmapped 與 fetched 的來源欄位。
function splitFetched(fetched, parsePostFn) {
  if (!fetched || typeof fetched !== 'object') throw new TypeError('splitFetched: fetched 必須是 fetchPost 回傳物件');
  if (typeof parsePostFn !== 'function') throw new TypeError('splitFetched: 需要 parsePostFn（如 server.js 的 parsePost）');
  const comments = fetched.comments || [];
  const mainImages = fetched.images || [];
  const parsed = parsePostFn(fetched.mainText || '') || {};
  const commentLots = extractCommentLots(fetched);
  const commentLotByFloor = new Map(commentLots.map(l => [l.floor, l]));

  let lots;
  let source;
  if (parsed.lots && parsed.lots.length) {
    source = 'main';
    lots = parsed.lots.map(l => {
      const cl = commentLotByFloor.get(l.floor);
      const lot = Object.assign({}, l, {
        thumb: (cl && cl.thumb) || mainImages[l.floor - 1] || mainImages[0] || null,
        images: (cl && cl.images && cl.images.length) ? cl.images.slice() : [],
        commentId: (cl && cl.commentId) || l.commentId || null,
        author: (cl && cl.author) || fetched.author || null,
        source: 'main',
      });
      if (!lot.images.length && lot.thumb) lot.images = [lot.thumb];
      return lot;
    });
  } else if (commentLots.length) {
    source = 'comments';
    lots = commentLots;
  } else {
    source = 'none';
    lots = [];
  }
  lots.sort((a, b) => a.floor - b.floor);
  const bidResult = parseBidComments(comments, lots.length ? lots : null);
  return Object.assign({}, parsed, {
    title: parsed.title || '競標文',
    info: parsed.info || '',
    rules: parsed.rules || null,
    closeAt: parsed.closeAt || (parsed.rules && parsed.rules.closeAt) || null,
    increment: parsed.increment != null ? parsed.increment : (parsed.rules && parsed.rules.increment) || null,
    extensionMinutes: parsed.extensionMinutes != null
      ? parsed.extensionMinutes
      : (parsed.rules && parsed.rules.extensionMinutes != null ? parsed.rules.extensionMinutes : null),
    lots,
    source,
    bids: bidResult.bids,
    unmapped: bidResult.unmapped,
    finalUrl: fetched.finalUrl || null,
    author: fetched.author || null,
    mainText: fetched.mainText || '',
    images: mainImages,
    comments,
    fetchedAt: fetched.fetchedAt || null,
  });
}

// ---------------------------------------------------------------- 瀏覽器：單例 + 串列佇列
let pending = 0;
let queue = Promise.resolve();
function enqueue(fn) {
  pending++;
  const run = queue.then(fn, fn);
  queue = run.then(() => { pending--; }, () => { pending--; });
  return run;
}

let context = null;
let contextHeadless = null;
let contextPromise = null;
let pageRef = null;

async function launchContext(headless) {
  const pw = loadPlaywright();
  if (!pw) throw makeBlocker('尚未安裝 playwright-core，請先在 local-backend 執行 npm install');
  const baseOpts = {
    headless,
    // 有頭登入：viewport:null + 最大化，避免 reCAPTCHA iframe 裁切/點擊座標錯位；
    // 無頭同步維持固定 viewport 保證 DOM 佈局穩定。
    viewport: headless ? { width: 1280, height: 900 } : null,
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    // 移除自動化特徵：不加 no-sandbox 旗標（Windows 會跳「不受支援的命令列標籤」
    // 且被 Meta 風控），ignore --enable-automation 避免 navigator.webdriver 暴露。
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--disable-dev-shm-usage',
      ...(headless ? [] : ['--start-maximized']),
    ],
  };
  const attempts = [];
  if (process.env.FB_CHROME_PATH || process.env.CHROME_PATH) {
    attempts.push(Object.assign({}, baseOpts, { executablePath: process.env.FB_CHROME_PATH || process.env.CHROME_PATH }));
  }
  attempts.push(Object.assign({}, baseOpts, { channel: 'chrome' }));
  attempts.push(baseOpts);
  let lastErr = null;
  for (const opts of attempts) {
    try {
      const ctx = await pw.chromium.launchPersistentContext(PROFILE, opts);
      return ctx;
    } catch (e) {
      lastErr = e;
    }
  }
  const e = makeBlocker(
    '無法開啟 Chrome（' + (lastErr && lastErr.message ? lastErr.message.split('\n')[0] : '未知錯誤') +
    '）。請確認筆電已安裝 Chrome，且沒有另一個登入視窗/程式正占用 fb-profile'
  );
  throw e;
}

// 單例 persistent context：已開啟就重用；login 需要有頭時才關掉重開。
async function getContext(headless, forceMode) {
  if (context && forceMode && contextHeadless !== headless) {
    await context.close().catch(() => {});
    context = null;
    pageRef = null;
    contextPromise = null;
  }
  if (context) return context;
  if (!contextPromise) {
    contextPromise = launchContext(headless).then(ctx => {
      context = ctx;
      contextHeadless = headless;
      ctx.on('close', () => {
        if (context === ctx) {
          context = null;
          contextHeadless = null;
          pageRef = null;
          contextPromise = null;
        }
      });
      return ctx;
    }).catch(err => {
      contextPromise = null;
      throw err;
    });
  }
  return contextPromise;
}
async function getPage(ctx) {
  if (pageRef && !pageRef.isClosed()) return pageRef;
  const pages = ctx.pages().filter(p => !p.isClosed());
  pageRef = pages[0] || await ctx.newPage();
  return pageRef;
}
function defaultHeadless() {
  return !/^(0|false|no)$/i.test(process.env.FB_HEADLESS || '');
}
function ensureReady() {
  if (!loadPlaywright()) throw makeBlocker('尚未安裝 playwright-core，請先在 local-backend 執行 npm install');
  if (!profileExists()) throw makeBlocker('尚未建立 FB 登入態（fb-profile 不存在或為空），請先由 Shin 本人登入');
}

// 連結正規化：m.facebook.com / fb.com -> www.facebook.com，清掉追蹤參數。
// /share/p/ 等短連結不改路徑，靠瀏覽器導航還原最終網址。
function cleanUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (e) {
    const err = new Error('連結格式不正確：' + raw);
    err.code = 'FB_INVALID_URL';
    throw err;
  }
  if (!/(^|\.)facebook\.com$/.test(u.hostname) && !/(^|\.)fb\.com$/.test(u.hostname)) {
    const err = new Error('不是 Facebook 連結：' + raw);
    err.code = 'FB_INVALID_URL';
    throw err;
  }
  u.protocol = 'https:';
  u.hostname = 'www.facebook.com';
  ['__cft__', '__tn__', 'fbclid', 'mibextid', 'refsrc', 'ref', 'notif_id', 'notif_t', 'rdid', 'share_url']
    .forEach(k => u.searchParams.delete(k));
  return u.toString();
}

// ---------------------------------------------------------------- 頁面內擷取（自包含函式，Playwright 序列化執行）
// 原子擷取：一次 evaluate 同時拿主文與全部留言，避免捲動/展開中途狀態不一致。
function extractPageSnapshotInPage() {
  function txt(el) { return el ? (el.innerText || el.textContent || '').trim() : ''; }
  function linesOf(el) {
    return txt(el).split('\n').map(s => s.trim()).filter(Boolean);
  }
  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }
  function ownElements(rootEl, selector) {
    return Array.from(rootEl.querySelectorAll(selector)).filter(el => {
      const art = el.closest('div[role="article"]');
      return !art || art === rootEl;
    });
  }
  function parseIds(el) {
    let commentId = null;
    let parentCommentId = null;
    const links = ownElements(el, 'a[href]');
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const reply = href.match(/reply_comment_id=(\d+)/);
      const comment = href.match(/comment_id=(\d+)/);
      if (reply) {
        commentId = reply[1];
        if (comment) parentCommentId = comment[1];
        break;
      }
      if (comment && !commentId) commentId = comment[1];
    }
    if (!commentId) {
      const dataId = el.getAttribute('data-commentid') || el.getAttribute('data-ft');
      if (dataId && /^\d+$/.test(dataId)) commentId = dataId;
    }
    return { commentId, parentCommentId };
  }
  function imagesOf(el) {
    const out = [];
    const seen = new Set();
    for (const img of ownElements(el, 'img')) {
      const src = img.currentSrc || img.src || '';
      if (!src || seen.has(src)) continue;
      const alt = img.getAttribute('alt') || '';
      if (/大頭貼|profile picture|個人檔案相片/i.test(alt)) continue;
      if (/static\.xx\.fbcdn\.net\/rsrc/.test(src)) continue; // emoji/圖示
      const w = img.clientWidth || img.naturalWidth || 0;
      const h = img.clientHeight || img.naturalHeight || 0;
      if (w && w < 60 && h && h < 60) continue; // 頭像/小圖示
      if (/[sp]\d{2,3}x\d{2,3}/.test(src) && w && w < 80) continue;
      seen.add(src);
      out.push(src);
    }
    return out;
  }
  function authorOf(el) {
    const label = el.getAttribute('aria-label') || '';
    let m = label.match(/作者[：:]\s*(.+)$/);
    if (m) return m[1].trim();
    m = label.match(/comment by\s+(.+)$/i) || label.match(/reply by\s+(.+)$/i);
    if (m) return m[1].trim();
    const strong = ownElements(el, 'strong, h2 a, h3 a, h4 a, a[role="link"] span')[0];
    if (strong && txt(strong)) return txt(strong).split('\n')[0].trim();
    const lines = linesOf(el);
    return lines.length ? lines[0] : null;
  }
  function timeOf(el) {
    const timeEl = ownElements(el, 'time[datetime]')[0];
    if (timeEl) return timeEl.getAttribute('datetime');
    const abbr = ownElements(el, 'abbr[title]')[0];
    if (abbr) return abbr.getAttribute('title');
    for (const a of ownElements(el, 'a[href]')) {
      const t = txt(a);
      if (/^(\d+\s*(分鐘|小時|天|週|年)|剛剛|\d{1,2}月\d{1,2}日|\d+[mhdw]|just now)$/i.test(t)) return t;
      const label = a.getAttribute('aria-label') || '';
      if (/\d{4}年|\d{1,2}月\d{1,2}日/.test(label)) return label;
    }
    return null;
  }
  const ACTION = /^(讚|回覆|分享|Like|Reply|Share|已編輯|Edited|作者|頭號粉絲|新成員|管理員|版主|Admin|Moderator|查看更多|See more|查看翻譯|See translation)$/;
  const TIME_LINE = /^(\d+\s*(分鐘|小時|天|週|年)|剛剛|\d{1,2}月\d{1,2}日.*|\d+[mhdw]|just now)$/i;
  function commentTextOf(el, author) {
    let blocks = ownElements(el, 'div[dir="auto"], span[dir="auto"]')
      .map(txt).filter(Boolean);
    blocks = Array.from(new Set(blocks));
    let lines = [];
    for (const b of blocks) lines = lines.concat(b.split('\n').map(s => s.trim()).filter(Boolean));
    if (!lines.length) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('div[role="article"]').forEach(n => n.remove());
      lines = (clone.innerText || clone.textContent || '').split('\n').map(s => s.trim()).filter(Boolean);
    }
    let authorSkipped = false;
    const kept = [];
    for (const line of lines) {
      if (author && line === author && !authorSkipped) { authorSkipped = true; continue; }
      if (ACTION.test(line)) continue;
      if (TIME_LINE.test(line)) continue;
      if (/^(查看|顯示).*(則回覆|回覆)$/.test(line)) continue;
      if (/^View \d+ repl/i.test(line) || /^See replies$/i.test(line)) continue;
      kept.push(line);
    }
    return kept.join('\n').trim();
  }

  const dialog = document.querySelector('div[role="dialog"]');
  const main = document.querySelector('div[role="main"]');
  let root = document.body;
  if (dialog && dialog.querySelector('div[role="article"]')) root = dialog;
  else if (main) root = main;

  const articles = Array.from(root.querySelectorAll('div[role="article"]'));
  function ancestorArticles(el) {
    const out = [];
    let cur = el.parentElement;
    while (cur) {
      if (cur.matches && cur.matches('div[role="article"]')) out.push(cur);
      cur = cur.parentElement;
    }
    return out;
  }
  function isCommentArticle(el) {
    const label = el.getAttribute('aria-label') || '';
    if (/留言|回覆|comment|reply/i.test(label)) return true;
    if (ancestorArticles(el).length) return true;
    return !!parseIds(el).commentId;
  }
  const commentEls = articles.filter(isCommentArticle);
  const postEl = articles.find(el => !isCommentArticle(el)) || articles[0] || root;

  // 主文作者與內文
  let author = null;
  const headStrong = postEl.querySelector('h2 strong, h3 strong, h4 strong, h2 a, h3 a, h4 a');
  if (headStrong) author = txt(headStrong).split('\n')[0].trim() || null;
  if (!author) author = authorOf(postEl);
  let mainText = '';
  const messageEls = Array.from(postEl.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"]'))
    .filter(el => {
      const art = el.closest('div[role="article"]');
      return !art || art === postEl;
    });
  if (messageEls.length) {
    mainText = Array.from(new Set(messageEls.map(txt).filter(Boolean))).join('\n');
  } else {
    const blocks = ownElements(postEl, 'div[dir="auto"], span[dir="auto"]').map(txt).filter(Boolean);
    const kept = [];
    for (const b of Array.from(new Set(blocks))) {
      for (const line of b.split('\n').map(s => s.trim()).filter(Boolean)) {
        if (author && line === author) continue;
        if (ACTION.test(line) || TIME_LINE.test(line)) continue;
        if (/^(讚|留言|分享|Like|Comment|Share)$/.test(line)) continue;
        kept.push(line);
      }
    }
    mainText = kept.join('\n').trim();
  }
  mainText = mainText.replace(/\n?查看更多\s*$/g, '').replace(/\n?See more\s*$/gi, '').trim();
  const images = postEl === root ? [] : imagesOf(postEl);

  // 留言
  const comments = [];
  const seen = new Set();
  const elInfo = new Map();
  for (const el of commentEls) {
    const ancestors = ancestorArticles(el).filter(isCommentArticle);
    const parentEl = ancestors[0] || null;
    const ids = parseIds(el);
    const cAuthor = authorOf(el);
    const info = {
      author: cAuthor,
      text: commentTextOf(el, cAuthor),
      at: timeOf(el),
      commentId: ids.commentId,
      depth: ancestors.length,
      parentAuthor: null,
      parentCommentId: ids.parentCommentId,
      images: imagesOf(el),
      parentEl,
    };
    elInfo.set(el, info);
    comments.push(info);
  }
  for (const info of comments) {
    if (info.parentEl && elInfo.has(info.parentEl)) {
      const parent = elInfo.get(info.parentEl);
      info.parentAuthor = parent.author;
      if (!info.parentCommentId) info.parentCommentId = parent.commentId;
    }
    delete info.parentEl;
  }
  // m.facebook 舊版 fallback
  if (!comments.length) {
    const legacy = Array.from(root.querySelectorAll('[data-sigil="comment"]'));
    for (const el of legacy) {
      const lines = linesOf(el);
      if (lines.length < 1) continue;
      const ids = parseIds(el);
      comments.push({
        author: lines[0] || null,
        text: lines.slice(1).join('\n').trim(),
        at: timeOf(el),
        commentId: ids.commentId,
        depth: 0,
        parentAuthor: null,
        parentCommentId: ids.parentCommentId,
        images: imagesOf(el),
      });
    }
  }
  const deduped = [];
  for (const c of comments) {
    const key = c.commentId || [c.author, c.text, c.at, c.depth].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    if (!c.text && !c.images.length) continue;
    deduped.push(c);
  }
  return {
    mainText,
    author,
    comments: deduped,
    images,
    url: location.href,
    title: document.title,
  };
}

// 展開更多留言/回覆/查看更多，並捲動載入。回傳本輪點擊數與留言數。
function expandOnceInPage() {
  const dialog = document.querySelector('div[role="dialog"]');
  const main = document.querySelector('div[role="main"]');
  const root = (dialog && dialog.querySelector('div[role="article"]')) ? dialog : (main || document.body);
  const patterns = [
    /查看更多留言|顯示先前留言|查看先前留言|更多留言|View more comments|See previous comments|View previous comments/i,
    /查看\s*\d*\s*則回覆|顯示\s*\d*\s*則回覆|查看回覆|顯示回覆|View\s+\d+\s+repl|View replies|See replies/i,
    /顯示更多留言|See more comments/i,
  ];
  let clicked = 0;
  const candidates = Array.from(root.querySelectorAll('a, button, div[role="button"], span[role="button"]'));
  for (const el of candidates) {
    if (clicked >= 25) break;
    const t = (el.innerText || el.textContent || '').trim();
    if (!t || t.length > 50) continue;
    if (el.closest('header, nav, div[role="banner"], div[role="navigation"]')) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    let hit = patterns.some(re => re.test(t));
    if (!hit && /^(查看更多|See more)$/i.test(t) && el.closest('div[role="article"]')) hit = true;
    if (!hit) continue;
    try { el.click(); clicked++; } catch (e) { /* 繼續下一個 */ }
  }
  window.scrollBy(0, Math.floor(window.innerHeight * 0.9));
  if (dialog) dialog.scrollTop = dialog.scrollHeight;
  const commentCount = root.querySelectorAll('div[role="article"]').length;
  return { clicked, commentCount };
}

// 依文字點按鈕/選單項（留言排序切換用）
function clickByTextInPage(texts) {
  const els = Array.from(document.querySelectorAll('button, a, div[role="button"], div[role="menuitem"], span[role="button"]'));
  for (const el of els) {
    const t = (el.innerText || el.textContent || '').trim();
    if (!t || t.length > 80) continue;
    if (el.closest('header, nav, div[role="banner"], div[role="navigation"]')) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (texts.some(x => t === x || t.indexOf(x) >= 0)) {
      try { el.click(); return t; } catch (e) { return null; }
    }
  }
  return null;
}

function loginSignalsInPage() {
  const pass = document.querySelector('input[type="password"], input[name="pass"]');
  const passVisible = !!pass && pass.getBoundingClientRect().width > 0;
  const bodyText = (document.body && document.body.innerText || '').slice(0, 4000);
  const checkpoint = /checkpoint/i.test(location.href) ||
    /帳號已被鎖定|帳號已遭停用|account has been locked/i.test(bodyText) ||
    /身份驗證|確認你的身分|confirm your identity/i.test(document.title + ' ' + bodyText.slice(0, 500));
  return {
    passVisible,
    checkpoint,
    title: document.title,
    url: location.href,
  };
}

// 找該樓留言的「回覆」按鈕並標記 data-fb-connector-target="reply"
function findReplyButtonInPage(arg) {
  const articles = Array.from(document.querySelectorAll('div[role="article"]'));
  function ownId(el) {
    const links = Array.from(el.querySelectorAll('a[href]')).filter(a => a.closest('div[role="article"]') === el);
    let id = null;
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const reply = href.match(/reply_comment_id=(\d+)/);
      const comment = href.match(/comment_id=(\d+)/);
      if (reply) return reply[1];
      if (comment && !id) id = comment[1];
    }
    return id;
  }
  function depthOf(el) {
    let d = 0;
    let cur = el.parentElement;
    while (cur) {
      if (cur.matches && cur.matches('div[role="article"]')) d++;
      cur = cur.parentElement;
    }
    return d;
  }
  function floorOf(el) {
    const lines = (el.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
    for (let i = 0; i < Math.min(lines.length, 4); i++) {
      const m = lines[i].match(/^(?:第\s*)?(\d{1,3})\s*(?:樓|組|號|[.、:：])/);
      if (m) return parseInt(m[1], 10);
    }
    return null;
  }
  let best = null;
  for (const el of articles) {
    const label = el.getAttribute('aria-label') || '';
    const isComment = /留言|回覆|comment|reply/i.test(label) || depthOf(el) > 0 || !!ownId(el);
    if (!isComment) continue;
    let score = 0;
    const id = ownId(el);
    if (arg.commentId && id && String(id) === String(arg.commentId)) score += 100;
    if (arg.floor && floorOf(el) === arg.floor) score += 50;
    if (arg.author && label.indexOf(arg.author) >= 0) score += 20;
    if (depthOf(el) === 0) score += 10;
    if (el.querySelector('img')) score += 5;
    if (score < 50) continue;
    if (!best || score > best.score) best = { el, score, id };
  }
  if (!best) return { found: false };
  const buttons = Array.from(best.el.querySelectorAll('a, button, div[role="button"], span[role="button"]'))
    .filter(b => b.closest('div[role="article"]') === best.el);
  for (const b of buttons) {
    const t = (b.innerText || b.textContent || '').trim();
    const label = b.getAttribute('aria-label') || '';
    if (t === '回覆' || /^Reply$/i.test(t) || /回覆|reply/i.test(label)) {
      document.querySelectorAll('[data-fb-connector-target]').forEach(n => n.removeAttribute('data-fb-connector-target'));
      document.querySelectorAll('[data-fb-connector-lot]').forEach(n => n.removeAttribute('data-fb-connector-lot'));
      best.el.setAttribute('data-fb-connector-lot', '1');
      b.setAttribute('data-fb-connector-target', 'reply');
      b.scrollIntoView({ block: 'center' });
      return { found: true, commentId: best.id, score: best.score };
    }
  }
  return { found: false, commentId: best.id, reason: '找到樓層留言但找不到回覆按鈕' };
}

// 找留言/回覆輸入框並標記 data-fb-connector-target="textbox"
function findTextboxInPage(arg) {
  const boxes = Array.from(document.querySelectorAll('[role="textbox"][contenteditable="true"], div[contenteditable="true"]'));
  const lotEl = document.querySelector('[data-fb-connector-lot="1"]');
  let best = null;
  for (const box of boxes) {
    const rect = box.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const label = (box.getAttribute('aria-label') || '') + ' ' + (box.getAttribute('data-placeholder') || '') + ' ' + (box.getAttribute('placeholder') || '');
    const isReply = /回覆|reply/i.test(label);
    const isComment = /留言|comment|寫下/i.test(label);
    let score = 0;
    if (arg.preferReply) {
      if (isReply) score += 50;
      if (lotEl && (lotEl.contains(box) || (lotEl.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING))) score += 30;
    } else {
      if (isComment && !isReply) score += 50;
      if (isReply) score -= 50;
    }
    if (document.activeElement === box) score += 20;
    if (score <= 0 && boxes.length > 1) continue;
    if (!best || score > best.score) best = { box, score, label: label.trim(), isReply };
  }
  if (!best) return { found: false };
  document.querySelectorAll('[data-fb-connector-target="textbox"]').forEach(n => n.removeAttribute('data-fb-connector-target'));
  best.box.setAttribute('data-fb-connector-target', 'textbox');
  best.box.scrollIntoView({ block: 'center' });
  return { found: true, label: best.label, isReply: best.isReply, text: (best.box.innerText || '').trim() };
}

// 找輸入框附近的送出按鈕並標記 data-fb-connector-target="send"
function findSendButtonInPage() {
  const box = document.querySelector('[data-fb-connector-target="textbox"]');
  if (!box) return { found: false };
  let scope = box;
  for (let i = 0; i < 8 && scope; i++) {
    const buttons = Array.from(scope.querySelectorAll('button, div[role="button"], a'));
    for (const b of buttons) {
      const label = (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
      const t = (b.innerText || b.textContent || '').trim();
      if (/^(留言|送出|發佈|發表|Post|Comment|Send)$/i.test(label) || /^(送出|發佈|Post|Send)$/i.test(t)) {
        const rect = b.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        b.setAttribute('data-fb-connector-target', 'send');
        return { found: true, label: label || t };
      }
    }
    scope = scope.parentElement;
  }
  return { found: false };
}

// ---------------------------------------------------------------- 瀏覽器操作（皆在佇列內執行）
async function checkLogin(page, ctx) {
  let hasSession = false;
  try {
    const cookies = await ctx.cookies();
    hasSession = cookies.some(c => c.name === 'c_user');
  } catch (e) { /* cookie 讀取失敗時改看頁面訊號 */ }
  let signals = { passVisible: false, checkpoint: false, url: page.url() };
  try { signals = await page.evaluate(loginSignalsInPage); } catch (e) { /* 頁面可能正在導航 */ }
  const url = signals.url || page.url();
  if (signals.checkpoint || /checkpoint|two_step_verification/.test(url)) {
    throw makeBlocker('FB 要求身份驗證/帳號檢查，請執行 start-fb-login.bat 由 Shin 本人完成驗證後再試', 'FB_CHECKPOINT');
  }
  const loginPage = /\/login(\.php)?(\?|$|\/)/.test(url) || signals.passVisible;
  // 寬鬆判定：有 c_user 就信任登入態（passVisible 可能是頁面殘留欄位誤判）；
  // 無 c_user 但頁面已是貼文內容（非登入頁）也放行擷取，不因 cookie 讀取異常誤擋。
  if (loginPage && !hasSession) {
    throw makeBlocker('FB 登入態失效，請重新執行 login_fb.bat 由 Shin 本人登入（診斷 profile='+PROFILE+' url='+url+' hasSession='+hasSession+' passVisible='+signals.passVisible+'）', 'FB_LOGIN_EXPIRED');
  }
  if (!hasSession) console.log('[fb-connector] 警告：未讀到 c_user cookie，但頁面非登入頁，放行擷取 url='+url);
}

async function expandComments(page, options) {
  const opts = options || {};
  const maxRounds = opts.maxExpandRounds || 40;
  const deadline = Date.now() + (opts.expandTimeoutMs || 60000);
  // 留言排序切「所有留言」（其次「由新到舊」），避免「最相關」藏起出價留言；失敗不擋擷取
  try {
    const sortClicked = await page.evaluate(clickByTextInPage, ['最相關', 'Most relevant']);
    if (sortClicked) {
      await page.waitForTimeout(700);
      const chosen = await page.evaluate(clickByTextInPage, ['所有留言', 'All comments', '由新到舊', 'Newest']);
      if (chosen) await page.waitForTimeout(1500);
      else await page.keyboard.press('Escape').catch(() => {});
    }
  } catch (e) { /* 排序切換 best-effort */ }

  let stableRounds = 0;
  let lastCount = -1;
  for (let round = 0; round < maxRounds && Date.now() < deadline; round++) {
    let result;
    try {
      result = await page.evaluate(expandOnceInPage);
    } catch (e) {
      break;
    }
    if (result.commentCount === lastCount && result.clicked === 0) stableRounds++;
    else stableRounds = 0;
    lastCount = result.commentCount;
    if (stableRounds >= 2) break;
    await page.waitForTimeout(result.clicked ? 1100 : 700);
  }
}

// 開貼文並原子擷取（佇列內部用，不自行 enqueue，避免死鎖）
async function openPostLocked(url, options) {
  const opts = options || {};
  ensureReady();
  const ctx = await getContext(defaultHeadless(), false);
  const page = await getPage(ctx);
  const target = cleanUrl(url);
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs || 45000 });
  // /share/p/ 等短連結會再導航到最終貼文網址，等它穩定
  await page.waitForTimeout(1800);
  if (/\/share\//.test(page.url())) {
    await page.waitForURL(u => !/\/share\//.test(u.toString()), { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1200);
  }
  await checkLogin(page, ctx);
  await expandComments(page, opts);
  const snapshot = await page.evaluate(extractPageSnapshotInPage);
  await checkLogin(page, ctx);
  if (!snapshot.mainText && !snapshot.comments.length) {
    const e = new Error('擷取不到貼文內容（主文與留言皆空）：連結可能失效、社團未加入或無權限，請確認連結後再試');
    e.code = 'FB_FETCH_EMPTY';
    e.blocker = true;
    e.steps = ['確認貼文連結正確且 Shin 帳號看得到該社團/貼文', '重新同步一次'];
    throw e;
  }
  return {
    finalUrl: cleanUrl(page.url()),
    mainText: snapshot.mainText || '',
    author: snapshot.author || null,
    comments: snapshot.comments || [],
    images: snapshot.images || [],
    fetchedAt: new Date().toISOString(),
  };
}

// fetchPost(url, options?) -> {finalUrl, mainText, author, comments, images, fetchedAt}
// comments: [{author, text, at, commentId, depth, parentAuthor, parentCommentId, images[]}]
// depth 0 = 一級留言，1 = 回覆。登入失效拋 blocker error（err.blocker=true, err.steps）。
function fetchPost(url, options) {
  return enqueue(async () => {
    try {
      const fetched = await openPostLocked(url, options);
      recordSuccess();
      return fetched;
    } catch (e) {
      recordFailure(e);
      throw e;
    }
  });
}

// syncPost(post, options?) — 相容舊介面：post 至少要有 url，可帶 lots 限定樓層。
// 回傳 {bids, comments:留言數, unmapped, finalUrl, fetchedAt, mainText, author, images, commentList}
function syncPost(post, options) {
  return enqueue(async () => {
    try {
      if (!post || !post.url) throw new Error('syncPost: post.url 不可為空');
      const fetched = await openPostLocked(post.url, options);
      const result = parseBidComments(fetched.comments, post.lots || null);
      recordSuccess();
      return {
        bids: result.bids,
        comments: fetched.comments.length,
        unmapped: result.unmapped,
        finalUrl: fetched.finalUrl,
        fetchedAt: fetched.fetchedAt,
        mainText: fetched.mainText,
        author: fetched.author,
        images: fetched.images,
        commentList: fetched.comments,
      };
    } catch (e) {
      recordFailure(e);
      throw e;
    }
  });
}

// Shin 本人登入：開啟有頭瀏覽器到 FB，等他登入後自行關閉視窗。程式不經手密碼。
function login() {
  return enqueue(async () => {
    try {
      if (!loadPlaywright()) throw makeBlocker('尚未安裝 playwright-core，請先在 local-backend 執行 npm install');
      const ctx = await getContext(false, true);
      const page = await getPage(ctx);
      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
      console.log('瀏覽器已開啟：請 Shin 本人登入 FB，登入完成後直接關閉瀏覽器視窗即可。');
      let announced = false;
      const timer = setInterval(async () => {
        try {
          const cookies = await ctx.cookies();
          if (!announced && cookies.some(c => c.name === 'c_user')) {
            announced = true;
            console.log('已偵測到登入態，可關閉瀏覽器視窗。');
          }
        } catch (e) { /* 視窗關閉中 */ }
      }, 2000);
      await new Promise(resolve => ctx.on('close', resolve));
      clearInterval(timer);
      state.knownBlocker = null;
      console.log('登入視窗已關閉，登入態存於 user_data/fb-profile/（本機專用，勿上傳）。');
      return status();
    } catch (e) {
      recordFailure(e);
      throw e;
    }
  });
}

function findVerifiedBid(before, after, amount, floor, lotCommentId, via) {
  const beforeIds = new Set(before.map(c => c.commentId).filter(Boolean).map(String));
  const amountText = String(amount);
  const matches = c => {
    const t = normalizeFloorText(String(c.text || '')).trim().replace(/,/g, '');
    if (t === amountText || t === amountText + '元') return true;
    const flat = t.match(new RegExp('^(?:第\\s*)?(\\d{1,3})\\s*(?:樓|號)\\s*[:：]?\\s*\\$?\\s*(\\d{2,7})\\s*(?:元)?$'));
    return !!(flat && parseInt(flat[1], 10) === floor && parseInt(flat[2], 10) === amount);
  };
  const beforeMatches = before.filter(matches).length;
  const afterMatches = after.filter(matches);
  for (const c of afterMatches) {
    if (c.commentId && beforeIds.has(String(c.commentId))) continue;
    if (via === 'reply' && lotCommentId && c.parentCommentId && String(c.parentCommentId) !== String(lotCommentId)) continue;
    return c;
  }
  // commentId 擷取不到時，以「金額留言數增加」為驗證
  if (afterMatches.length > beforeMatches) return afterMatches[afterMatches.length - 1];
  return null;
}

// placeBid(post, lot, amount, options?) — 真出價：導航貼文、找該樓回覆框
// （找不到樓層留言時用主留言框）、輸入純金額送出、回讀驗證留言真的出現。
// 找不到輸入框/未登入/驗證不到一律誠實拋錯，絕不假裝成功。
// 成功回傳 {ok:true, floor, amount, via:'reply'|'main', comment, finalUrl, placedAt}
function placeBid(post, lot, amount, options) {
  return enqueue(async () => {
    try {
      const url = typeof post === 'string' ? post : post && post.url;
      if (!url) throw new Error('placeBid: post.url 不可為空');
      const floor = lot && (lot.floor != null ? lot.floor : lot.num);
      if (!floor) throw new Error('placeBid: lot.floor 不可為空');
      const amt = Number(amount);
      if (!Number.isInteger(amt) || amt <= 0) throw new Error('placeBid: amount 必須是正整數，實得 ' + amount);

      const before = await openPostLocked(url, options);
      const ctx = await getContext(defaultHeadless(), false);
      const page = await getPage(ctx);

      // 1) 找該樓回覆框，找不到才退主留言框
      let via = 'main';
      let lotCommentId = (lot && lot.commentId) || null;
      const replyBtn = await page.evaluate(findReplyButtonInPage, {
        commentId: lotCommentId,
        floor: Number(floor),
        author: (lot && lot.author) || before.author || null,
      }).catch(() => ({ found: false }));
      let textbox = { found: false };
      if (replyBtn.found) {
        if (replyBtn.commentId) lotCommentId = replyBtn.commentId;
        await page.locator('[data-fb-connector-target="reply"]').first().click({ timeout: 5000 });
        await page.waitForTimeout(900);
        textbox = await page.evaluate(findTextboxInPage, { preferReply: true }).catch(() => ({ found: false }));
        if (textbox.found) via = 'reply';
      }
      if (!textbox.found) {
        textbox = await page.evaluate(findTextboxInPage, { preferReply: false }).catch(() => ({ found: false }));
        via = textbox.found && textbox.isReply ? 'reply' : 'main';
      }
      if (!textbox.found) {
        const e = new Error('找不到' + floor + '樓回覆框，也找不到主留言框，未送出任何出價');
        e.code = 'FB_BID_BOX_NOT_FOUND';
        e.blocker = true;
        e.steps = ['確認貼文留言功能未被關閉', '在瀏覽器手動打開貼文確認看得到留言框後再試'];
        throw e;
      }

      // 2) 輸入純金額，送出前先驗證框內文字正確
      const box = page.locator('[data-fb-connector-target="textbox"]').first();
      await box.click({ timeout: 5000 });
      const existing = (await box.innerText().catch(() => '')).trim();
      if (existing) {
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Backspace');
      }
      await page.keyboard.type(String(amt), { delay: 40 });
      await page.waitForTimeout(300);
      const typed = (await box.innerText().catch(() => '')).trim().replace(/,/g, '');
      if (typed !== String(amt)) {
        const e = new Error('輸入框文字與出價金額不符（框內「' + typed + '」≠ ' + amt + '），已中止未送出');
        e.code = 'FB_BID_INPUT_MISMATCH';
        throw e;
      }

      // 3) 送出（Enter 為主，框內文字還在才找送出按鈕）
      await page.keyboard.press('Enter');
      await page.waitForTimeout(1800);
      let remaining = (await box.innerText().catch(() => '')).trim();
      if (remaining.replace(/,/g, '') === String(amt)) {
        const sendBtn = await page.evaluate(findSendButtonInPage).catch(() => ({ found: false }));
        if (sendBtn.found) {
          await page.locator('[data-fb-connector-target="send"]').first().click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(1800);
        }
      }

      // 4) 回讀驗證：留言真的出現才算成功
      let verified = null;
      const deadline = Date.now() + 15000;
      let round = 0;
      while (!verified && Date.now() < deadline) {
        if (round === 3) {
          await page.evaluate(expandOnceInPage).catch(() => {});
          await page.waitForTimeout(1000);
        }
        const snapshot = await page.evaluate(extractPageSnapshotInPage).catch(() => null);
        if (snapshot) {
          verified = findVerifiedBid(before.comments, snapshot.comments, amt, Number(floor), lotCommentId, via);
        }
        if (!verified) await page.waitForTimeout(1500);
        round++;
      }
      if (!verified) {
        const e = new Error(
          '出價 ' + amt + ' 已送出但回讀驗證不到留言出現，不宣稱成功。' +
          '請先手動確認貼文留言是否已出現，確認沒有再重試，避免重複出價'
        );
        e.code = 'FB_BID_UNVERIFIED';
        throw e;
      }
      recordSuccess();
      return {
        ok: true,
        floor: Number(floor),
        amount: amt,
        via,
        comment: verified,
        finalUrl: cleanUrl(page.url()),
        placedAt: new Date().toISOString(),
      };
    } catch (e) {
      recordFailure(e);
      throw e;
    }
  });
}

// 關閉單例瀏覽器（server 結束/手動維護用）
function close() {
  return enqueue(async () => {
    if (context) await context.close().catch(() => {});
    context = null;
    contextHeadless = null;
    pageRef = null;
    contextPromise = null;
  });
}

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'login') {
    login().catch(e => { console.error(e.message); process.exit(1); });
  } else if (cmd === 'fetch') {
    const url = process.argv[3];
    if (!url) { console.error('用法: node fb-connector.js fetch <FB貼文連結>'); process.exit(1); }
    fetchPost(url)
      .then(r => { console.log(JSON.stringify(r, null, 2)); return close(); })
      .catch(e => { console.error(e.message); if (e.steps) console.error(e.steps.join('\n')); process.exit(1); });
  } else {
    console.log(JSON.stringify(status(), null, 2));
  }
}

module.exports = {
  status,
  login,
  fetchPost,
  splitFetched,
  parseBidComments,
  placeBid,
  syncPost,
  close,
  _internals: { recordSuccess, recordFailure, resetState, normalizeNumbers, normalizeFloorText, floorMarker, cleanUrl },
};
