// FB競標智慧平台 決策引擎（純函式、零依賴、CommonJS）
// 只判讀、不執行：出價冪等鎖、同步、讀回驗證一律由呼叫端負責。
//
// 輸入形狀（與 server.js 現有 DB 相容，另接受常見別名）：
//   post: { closeAt, increment, extensionMinutes, info|text, authorComments?,
//           antiSnipe?: {mode,minutes,authorClosed,authorExtendTo} }
//   lot:  { id, floor, title, description, startPrice, buyNowPrice, currentPrice,
//           highestBidder, cap, triggerPrice, status:'armed'|'watch'|...,
//           lastBidAt }   // lastBidAt 為該樓最後一口出價時間（ISO/Date/ms）
//                         // 沒有 lastBidAt 就無法算延時，effectiveClose 退回原結標，
//                         // 不拿 updatedAt 猜（改頂標也會更新 updatedAt，會誤延）。
//
// 規格未明處的定案（呼叫端可用 post.antiSnipe 覆寫判讀）：
//   - 寫了延時但沒寫範圍（例「延時5分鐘」）預設 single：寧可早喊，
//     不要因別樓出價而錯過單樓結標；寫「無限延」且無單樓字樣視為 global。
//   - 寫了延時但沒寫分鐘數，minutes 預設 5（平台 UI 既有選項即延5分）。
//   - authorExtendTo 回 "HH:MM"（作者留言「延21:35」無日期可組 ISO）；
//     effectiveClose 再以結標日（Asia/Taipei）組出完整時間。
//   - decideBid 的 amount 只有 action==='bid' 時有值，其餘一律 null，
//     避免呼叫端誤拿 blocked 的下一口去喊。
//   - trigger 直購不得超過頂標：buyNowPrice > cap 時不直購，退回一般時機判讀。
//   - selfNames 未傳預設 ['Shin','Shin Han']、protectedNames 未傳預設 ['張睿']
//     （紅線：自己最高不重喊、張睿最高不跟搶）；有傳就以傳入為準（含空陣列）。
'use strict';

const MIN = 60 * 1000;

// ---------- 共用小工具 ----------
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : null; }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}
const iso = ms => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

// 全形數字 + 中文數字（延五分鐘/延十分鐘）正規化，只處理「數字+分」語境
function normalizeText(s) {
  let t = String(s || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const cn = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  t = t.replace(/十([一二三四五六七八九])\s*(分鐘|分)/g, (_, d, u) => (10 + cn[d]) + u);
  t = t.replace(/十\s*(分鐘|分)/g, '10$1');
  t = t.replace(/([一二兩三四五六七八九])\s*(分鐘|分)/g, (_, d, u) => cn[d] + u);
  return t;
}

// ---------- 1) detectAntiSnipe ----------
// 作者留言判讀：逐則依序套用，後者覆蓋前者（延時後喊結標 = 已結標）。
function parseAuthorComments(authorComments) {
  let authorClosed = false, authorExtendTo = null;
  const list = Array.isArray(authorComments) ? authorComments : [];
  for (const c of list) {
    const raw = typeof c === 'string' ? c : (c && (c.text || c.message || c.content)) || '';
    const t = normalizeText(raw).trim();
    if (!t) continue;
    if (/結標了嗎|結標嗎|[?？]\s*$/.test(t)) continue;            // 問句不是宣告
    if (/^\s*\d+\s*樓/.test(t) && !/全部|全圖|全文|本篇/.test(t)) continue; // 單樓宣告不套全篇
    // 延21:35 / 延至21:35 / 延長到晚上9:35結標 / 延至9點35分
    const ext = t.match(/(?:延時|延長|延後|延標|延)\s*(?:至|到)?\s*(晚上|晚間|下午)?\s*(\d{1,2})\s*[:：點]\s*(\d{1,2})\s*分?/);
    if (ext) {
      let h = +ext[2]; const mi = +ext[3];
      if (ext[1] && h < 12) h += 12;
      if (h <= 23 && mi <= 59) {
        authorExtendTo = String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
        authorClosed = false;
        continue;
      }
    }
    // 結標 / 已結標 / 結標了 / 全部結標（排除結標時間、結標前、延…結標）
    if (!/結標時間|結標前|延/.test(t) && /(^|[\s，。！!、:：])結標|已結標|結標了|結標囉|全部結標|本篇結標|全圖結標/.test(t)) {
      authorClosed = true;
    }
  }
  return { authorClosed, authorExtendTo };
}

function detectAntiSnipe(text, authorComments) {
  const t = normalizeText(typeof text === 'string' ? text : (text && (text.text || text.info)) || '');
  const { authorClosed, authorExtendTo } = parseAuthorComments(authorComments);

  // 正向延時分鐘數：延5分 / 延時5分鐘 / 防尾刀5分鐘 / 5分鐘延時
  let minutes = null;
  const m1 = t.match(/(?:延時|延長|延後|延標|防尾刀|往後延|自動延|連動延|無限延|延)[^0-9，。\n]{0,8}(\d{1,3})\s*(?:分鐘|分)/);
  const m2 = t.match(/(\d{1,3})\s*(?:分鐘|分)\s*(?:延時|延長|防尾刀)/);
  if (m1) minutes = +m1[1]; else if (m2) minutes = +m2[1];

  const noneExplicit = /準時結標|硬結標|不延時|無延時|不延長|不延標|沒有延時|不防尾刀|無防尾刀|時間到(?:就)?結標/.test(t);
  const hasExtension = minutes !== null ||
    /延時|延長|延後|延標|防尾刀|無限延|連動延/.test(t.replace(/不延時|無延時|不延長|不延標|不防尾刀|無防尾刀/g, ''));

  if (!hasExtension || (noneExplicit && minutes === null)) {
    return { mode: 'none', minutes: 0, authorClosed, authorExtendTo };
  }
  if (minutes === null) minutes = 5; // 有寫延時沒寫分鐘數，預設 5 分（見檔頭定案）

  // 範圍判讀：「全圖閃」是卡種不是全圖延，global 必須與延/防尾刀相鄰出現
  const singleScope = /(單樓|該樓|此樓|該標|個別|各樓|每樓|分別|單獨|獨立)[^。\n]{0,12}(延|防尾刀)|(延|防尾刀)[^。\n]{0,12}(單樓|該樓|個別|各樓)/.test(t);
  const globalScope = /(全圖|全文|全篇|全部樓層|所有樓層|全體|任一樓|任何一樓|任一標|連動|同步延|一起延|共同延)[^。\n]{0,12}(延|防尾刀)|(延|防尾刀)[^。\n]{0,12}(全圖|全文|全篇|全部樓層|連動)/.test(t);
  let mode;
  if (singleScope) mode = 'single';
  else if (globalScope || /無限延/.test(t)) mode = 'global';
  else mode = 'single'; // 未寫範圍預設 single（見檔頭定案）
  return { mode, minutes, authorClosed, authorExtendTo };
}

// 合併 post 上的覆寫欄位與文字判讀，供 effectiveClose/decideBid/syncIntervalMs 共用
function resolveAntiSnipe(post) {
  const p = post || {};
  const detected = detectAntiSnipe(p.text || p.info || '', p.authorComments);
  const over = p.antiSnipe || {};
  let mode = over.mode || p.antiSnipeMode || p.mode || detected.mode;
  let minutes = num(over.minutes ?? p.extensionMinutes ?? p.minutes ?? detected.minutes);
  if (minutes === null) minutes = detected.minutes;
  if (minutes === 0) mode = 'none';
  else if (mode === 'none' && minutes > 0) mode = 'single'; // 只給 extensionMinutes 時的預設範圍
  return {
    mode, minutes,
    authorClosed: over.authorClosed ?? p.authorClosed ?? detected.authorClosed,
    authorExtendTo: over.authorExtendTo ?? p.authorExtendTo ?? detected.authorExtendTo,
    authorClosedAt: over.authorClosedAt ?? p.authorClosedAt ?? null,
  };
}

// ---------- 2) effectiveClose ----------
function postCloseMs(post) {
  const p = post || {};
  return toMs(p.closeAt ?? (p.rules && p.rules.closeAt) ?? p.closeTime ?? p.endsAt);
}
function lotLastBidMs(lot) {
  if (!lot) return null;
  let ms = toMs(lot.lastBidAt ?? lot.highestBidAt ?? lot.lastBidTime ?? lot.bidAt ?? lot.lastBidTimeMs);
  if (Array.isArray(lot.bids)) {
    for (const b of lot.bids) {
      const t = toMs(b && (b.at ?? b.time ?? b.createdAt));
      if (t !== null && (ms === null || t > ms)) ms = t;
    }
  }
  return ms;
}
// authorExtendTo："HH:MM" 以結標日（Asia/Taipei）組時間；完整 ISO 直接解析
function authorExtendMs(extendTo, baseMs, nowMs) {
  if (!extendTo) return null;
  const clock = String(extendTo).match(/^(\d{1,2}):(\d{2})$/);
  if (!clock) return toMs(extendTo);
  const ref = baseMs ?? nowMs;
  if (ref === null || ref === undefined) return null;
  const taipei = new Date(ref + 8 * 60 * MIN); // 以 UTC 欄位讀台北日期
  let ms = Date.UTC(taipei.getUTCFullYear(), taipei.getUTCMonth(), taipei.getUTCDate(),
    +clock[1], +clock[2]) - 8 * 60 * MIN;
  // 跨午夜延時：23:30 結標延至 00:10 視為隔日；其餘早於原結標者不硬湊隔日
  if (baseMs !== null && ms < baseMs && taipei.getUTCHours() >= 22 && +clock[1] <= 2) ms += 24 * 60 * MIN;
  return ms;
}

function effectiveClose(post, lots, now) {
  const list = Array.isArray(lots) ? lots : [];
  const nowMs = toMs(now ?? Date.now());
  const rule = resolveAntiSnipe(post);
  const baseMs = postCloseMs(post);
  const extendMs = authorExtendMs(rule.authorExtendTo, baseMs, nowMs);
  const floorMs = baseMs === null ? extendMs
    : (extendMs !== null && extendMs > baseMs ? extendMs : baseMs); // 作者延時只往後推

  const lotClose = {};
  const keyOf = lot => String(lot.id ?? lot.lotId ?? lot.floor);
  let postMs = floorMs;

  if (rule.authorClosed) {
    postMs = toMs(rule.authorClosedAt) ?? nowMs ?? floorMs;
    for (const lot of list) lotClose[keyOf(lot)] = iso(postMs);
    return { postClose: iso(postMs), lotClose };
  }
  if (rule.mode === 'global') {
    let last = null;
    for (const lot of list) {
      const t = lotLastBidMs(lot);
      if (t !== null && (last === null || t > last)) last = t;
    }
    if (last !== null && floorMs !== null) postMs = Math.max(floorMs, last + rule.minutes * MIN);
    else if (last !== null) postMs = last + rule.minutes * MIN;
    for (const lot of list) lotClose[keyOf(lot)] = iso(postMs);
    return { postClose: iso(postMs), lotClose };
  }
  // none / single：single 每樓以自己最後出價+N 分與原結標取晚者
  for (const lot of list) {
    let ms = floorMs;
    if (rule.mode === 'single') {
      const t = lotLastBidMs(lot);
      if (t !== null) ms = ms === null ? t + rule.minutes * MIN : Math.max(ms, t + rule.minutes * MIN);
    }
    lotClose[keyOf(lot)] = iso(ms);
    if (ms !== null && (postMs === null || ms > postMs)) postMs = ms;
  }
  return { postClose: iso(postMs), lotClose };
}

// ---------- 3) nextBid ----------
function lotIncrement(lot, post, increment) {
  const inc = num(increment ?? (lot && (lot.increment ?? lot.incrementAmount)) ??
    (post && (post.increment ?? (post.rules && post.rules.increment))));
  return inc !== null && inc > 0 ? inc : 100;
}
function lotCurrent(lot) { return num(lot && (lot.currentPrice ?? lot.price ?? lot.highestPrice ?? lot.current)); }
function lotCap(lot) { return num(lot && (lot.cap ?? lot.topPrice ?? lot.maxBid ?? lot.capPrice ?? lot.limit)); }

function nextBid(lot, increment) {
  const inc = lotIncrement(lot, null, increment);
  const current = lotCurrent(lot);
  if (current !== null && current > 0) return current + inc;
  if (current === 0) return inc; // 已有人喊 0 元，下一口一標
  const start = num(lot && (lot.startPrice ?? lot.start ?? lot.openingPrice));
  return start !== null && start > 0 ? start : inc; // 無現價：起標價，0 元起標則一標
}

// ---------- 4) decideBid ----------
function isArmed(lot) {
  if (!lot) return false;
  if (lot.armed === true || lot.status === 'armed') return true;
  if (lot.armed === false || (lot.status !== null && lot.status !== undefined)) return false;
  return lotCap(lot) !== null; // 未標狀態但有頂標，視為已武裝（相容手刻資料）
}
function nameMatch(highest, names) {
  if (!highest) return false;
  const h = String(highest).trim().toLowerCase();
  if (!h) return false;
  return (Array.isArray(names) ? names : [names]).some(n => {
    const s = String(n || '').trim().toLowerCase();
    if (!s) return false;
    if (h === s) return true;
    // Shin vs Shin Han 這類包含關係視為同一人；寧可誤擋不可誤喊
    const [short, long] = s.length <= h.length ? [s, h] : [h, s];
    return short.length >= 2 && long.includes(short);
  });
}

function decideBid(input) {
  const { post, lot, lots, now } = input || {};
  const selfNames = input && input.selfNames !== undefined ? input.selfNames : ['Shin', 'Shin Han'];
  const protectedNames = input && input.protectedNames !== undefined ? input.protectedNames : ['張睿'];
  const nowMs = toMs(now ?? Date.now());
  const wait = reason => ({ action: 'wait', amount: null, reason });
  const blocked = reason => ({ action: 'blocked', amount: null, reason });
  const done = reason => ({ action: 'done', amount: null, reason });
  const bid = (amount, reason) => ({ action: 'bid', amount, reason });

  if (!lot) return wait('無樓層資料');
  if (['won', 'lost', 'closed', 'done'].includes(lot.status)) return done('樓層已結案');

  const rule = resolveAntiSnipe(post);
  if (rule.authorClosed) return done('作者已留言結標');

  const eff = effectiveClose(post, Array.isArray(lots) && lots.length ? lots : [lot], nowMs);
  const closeMs = toMs(eff.lotClose[String(lot.id ?? lot.lotId ?? lot.floor)] ?? eff.postClose);
  if (closeMs !== null && nowMs >= closeMs) return done('已結標');

  const cap = lotCap(lot);
  if (!isArmed(lot) || cap === null) return wait('未武裝或未設頂標');

  const highest = lot.highestBidder ?? lot.leader ?? lot.highestBidderName ?? lot.bidder ?? null;
  if (nameMatch(highest, selfNames)) return done('自己最高，不重喊');
  if (nameMatch(highest, protectedNames)) return blocked('受保護者最高，不跟搶');

  const current = lotCurrent(lot);
  const buyNow = num(lot.buyNowPrice ?? lot.buyNow ?? lot.directPrice);
  const trigger = num(lot.triggerPrice ?? lot.trigger);
  if (buyNow !== null && current !== null && current >= buyNow) return blocked('現價已達直購價');
  // 達觸發門檻且未達直購：立即直購（仍不得超過頂標）
  if (trigger !== null && buyNow !== null && current !== null &&
      current >= trigger && current < buyNow && buyNow <= cap) {
    return bid(buyNow, '達觸發價 ' + trigger + '，直購價喊出');
  }

  const next = nextBid(lot, lotIncrement(lot, post, input && input.increment));
  if (next > cap) return blocked('下一口 ' + next + ' 超過頂標 ' + cap); // 等於頂標可喊

  if (closeMs === null) return wait('結標時間未知，無法判讀出價時機');
  const remainMs = closeMs - nowMs;

  if (rule.mode === 'none') {
    return remainMs <= 6000 ? bid(next, '硬結標 T-6 秒內出價') : wait('尚未到 T-6 秒');
  }
  // single / global：被超車 45 秒內立即跟喊（呼叫端有給 outbidAt/wasHighest 時），
  // 或進入有效結標最後 45 秒時喊出；其餘等待，避免提早喊只會延長戰線。
  const outbidMs = toMs(lot.outbidAt ?? lot.lastOutbidAt);
  const lastBidMs = lotLastBidMs(lot);
  const recentlyOutbid =
    (outbidMs !== null && nowMs - outbidMs >= 0 && nowMs - outbidMs <= 45000) ||
    (lot.wasHighest === true && lastBidMs !== null && nowMs - lastBidMs >= 0 && nowMs - lastBidMs <= 45000);
  if (recentlyOutbid) return bid(next, '被超車 45 秒內跟喊一標');
  return remainMs <= 45000 ? bid(next, '防尾刀最後 45 秒內跟喊一標') : wait('尚未到最後 45 秒');
}

// ---------- 5) marketRoute ----------
function marketRoute(lot) {
  const l = lot || {};
  const text = [l.title, l.description, l.version, l.edition, l.language, l.lang]
    .filter(Boolean).join(' ');
  const langField = String(l.language || l.lang || '').trim().toLowerCase();
  const graded = l.graded === true || l.grade !== undefined && l.grade !== null ||
    !!l.gradingCompany || /\b(PSA|BGS|CGC|SGC|ARS)\s*\d/i.test(text) || /鑑定卡|評級卡/.test(text);
  const gradeStrict = !!graded; // 鑑定卡查價只比同公司同分成交

  const bundle = l.isBundle === true || l.bundle === true ||
    num(l.quantity ?? l.count) > 1 ||
    /合售|合賣|整組|整套|一套|全套|組合包|\d+\s*張組/.test(text);
  if (bundle) return { source: 'manual', reason: '合售/整組不套單卡價，人工估價', gradeStrict };

  const isTC = ['zh-tw', 'zh', 'tc', 'tw', 'traditional chinese'].includes(langField) ||
    /繁中|繁體|中文版|台版|臺灣版|台灣版/.test(text);
  if (isTC) return { source: 'manual', reason: '繁中/台版行情來源稀少，人工查價不亂套', gradeStrict };

  const isJP = ['ja', 'jp', 'japanese'].includes(langField) || /日版|日文版|日本版|日規/.test(text);
  if (isJP) return { source: 'SNKRDUNK', reason: '日版以 SNKRDUNK 成交價為主', gradeStrict };

  const isEN = ['en', 'english'].includes(langField) || /英文版|美版|英文/.test(text);
  const isVintage = /絕版|舊背|vintage/i.test(text);
  if (isEN || isVintage) {
    return { source: 'Collectr', reason: (isEN ? '英文版' : '絕版') + '以 Collectr 為主', gradeStrict };
  }
  return { source: 'manual', reason: '版本不明，不亂套價，人工確認版本後再查', gradeStrict };
}

// ---------- 6) syncIntervalMs ----------
function syncIntervalMs(post, lots, now) {
  const list = Array.isArray(lots) ? lots : [];
  const armed = list.filter(isArmed);
  if (!armed.length) return 30 * MIN; // 一般 30 分
  const nowMs = toMs(now ?? Date.now());
  const eff = effectiveClose(post, list, nowMs);
  for (const lot of armed) {
    const closeMs = toMs(eff.lotClose[String(lot.id ?? lot.lotId ?? lot.floor)] ?? eff.postClose);
    if (closeMs !== null && closeMs - nowMs > 0 && closeMs - nowMs <= 10 * MIN) return 5000;
  }
  return 5 * MIN; // 已武裝但未進結標前 10 分：5 分
}

module.exports = {
  detectAntiSnipe, effectiveClose, nextBid, decideBid, marketRoute, syncIntervalMs,
  resolveAntiSnipe, // 輔助：合併 post 覆寫欄位後的防尾刀規則（UI 顯示用）
};
