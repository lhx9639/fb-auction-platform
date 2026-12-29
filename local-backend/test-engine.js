// engine 自測: node test-engine.js
const assert = require('assert');
const { detectAntiSnipe, effectiveClose, nextBid, decideBid, marketRoute, syncIntervalMs } =
  require('./engine.js');

let n = 0;
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg + '（實得 ' + JSON.stringify(a) + '）'); n++; };
const deep = (a, b, msg) => { assert.deepStrictEqual(a, b, msg + '（實得 ' + JSON.stringify(a) + '）'); n++; };

// 基準：2026-12-29 21:30 結標（台北），增額 100
const CLOSE = '2026-12-29T21:30:00+08:00';
const closeMs = Date.parse(CLOSE);
const at = secBeforeClose => new Date(closeMs - secBeforeClose * 1000).toISOString();
const post = (info, extra) => ({ closeAt: CLOSE, increment: 100, info, ...(extra || {}) });
const lot = (extra) => ({ id: 1, floor: 1, title: '測試卡', status: 'armed', cap: 1000,
  currentPrice: 500, highestBidder: '別人', ...(extra || {}) });

// ---- 1) detectAntiSnipe 三模式 + 作者留言 ----
deep(detectAntiSnipe('21:30準時結標，不延時'), { mode: 'none', minutes: 0, authorClosed: false, authorExtendTo: null }, 'none 硬結標');
deep(detectAntiSnipe('結標21:30，單樓延5分鐘'), { mode: 'single', minutes: 5, authorClosed: false, authorExtendTo: null }, 'single 單樓延5分');
deep(detectAntiSnipe('全圖無限延5分鐘'), { mode: 'global', minutes: 5, authorClosed: false, authorExtendTo: null }, 'global 全圖無限延5分');
eq(detectAntiSnipe('全文連動延5分').mode, 'global', '全文連動 = global');
eq(detectAntiSnipe('延時5分鐘').mode, 'single', '未寫範圍預設 single');
eq(detectAntiSnipe('防尾刀延五分鐘').minutes, 5, '中文數字五分鐘');
eq(detectAntiSnipe('1. 全圖閃耿鬼\n21:30準時結標').mode, 'none', '全圖閃是卡種不是 global');
eq(detectAntiSnipe('單樓延5分', ['結標']).authorClosed, true, '作者留言結標');
eq(detectAntiSnipe('單樓延5分', [{ text: '延21:35' }]).authorExtendTo, '21:35', '作者留言延21:35');
const ext = detectAntiSnipe('單樓延5分', ['延至21:35結標']);
eq(ext.authorExtendTo, '21:35', '延至21:35結標抓延時');
eq(ext.authorClosed, false, '延至…結標不是已結標');
eq(detectAntiSnipe('單樓延5分', ['3樓結標']).authorClosed, false, '單樓結標不套全篇');
eq(detectAntiSnipe('單樓延5分', ['延21:35', '結標']).authorClosed, true, '延時後喊結標 = 已結標');
console.log('PASS detectAntiSnipe 三模式/作者結標/延21:35');

// ---- 2) effectiveClose ----
let eff = effectiveClose(post('準時結標，不延時'), [lot(), lot({ id: 2, floor: 2 })], at(3600));
eq(eff.postClose, new Date(closeMs).toISOString(), 'none 全篇原結標');
eq(eff.lotClose[2], eff.postClose, 'none 每樓同結標');

// single：1樓 21:29 出價 -> 延到 21:34；2樓無出價維持 21:30
eff = effectiveClose(post('單樓延5分鐘'),
  [lot({ lastBidAt: at(60) }), lot({ id: 2, floor: 2 })], at(30));
eq(eff.lotClose[1], new Date(closeMs + 4 * 60000).toISOString(), 'single 該樓最後出價+5分');
eq(eff.lotClose[2], new Date(closeMs).toISOString(), 'single 別樓不跟著延');
eq(eff.postClose, eff.lotClose[1], 'single 全篇 = 最晚樓');
// single：早出價不延（21:00 出價+5分 < 原結標）
eff = effectiveClose(post('單樓延5分鐘'), [lot({ lastBidAt: at(1800) })], at(600));
eq(eff.lotClose[1], new Date(closeMs).toISOString(), 'single 早出價不提前結標');
// global：任一樓 21:29 出價 -> 全圖延到 21:34
eff = effectiveClose(post('全圖無限延5分鐘'),
  [lot(), lot({ id: 2, floor: 2, lastBidAt: at(60) })], at(30));
eq(eff.lotClose[1], new Date(closeMs + 4 * 60000).toISOString(), 'global 任一樓出價全圖延');
eq(eff.postClose, eff.lotClose[2], 'global 全篇同結標');
// 作者延21:35（原結標 21:30）
eff = effectiveClose(post('準時結標', { authorComments: ['延21:35'] }), [lot()], at(600));
eq(eff.postClose, '2026-12-29T13:35:00.000Z', '作者延21:35 台北時間組 ISO');
// 作者已結標
eff = effectiveClose(post('單樓延5分', { authorComments: ['結標'] }), [lot()], at(600));
eq(eff.postClose, at(600), '作者結標後有效結標 = 現在');
console.log('PASS effectiveClose none/single/global/作者延時/作者結標');

// ---- 3) nextBid ----
eq(nextBid({ currentPrice: 500 }, 100), 600, '現價+增額');
eq(nextBid({ currentPrice: null, startPrice: 300 }, 100), 300, '無現價用起標');
eq(nextBid({ currentPrice: null, startPrice: 0 }, 100), 100, '0元起標用增額');
eq(nextBid({ currentPrice: null }, 50), 50, '無現價無起標用增額');
eq(nextBid({ currentPrice: 0 }, 100), 100, '現價0下一口一標');
console.log('PASS nextBid 現價/起標/增額');

// ---- 4) decideBid ----
const decide = (p, l, now, extra) => decideBid({ post: p, lot: l, now, ...(extra || {}) });
const hard = post('準時結標，不延時');
const single = post('單樓延5分鐘');
const global = post('全圖無限延5分鐘');

// 未武裝 / 無頂標 -> wait
eq(decide(hard, lot({ status: 'watch' }), at(5)).action, 'wait', '未武裝 wait');
eq(decide(hard, lot({ cap: null }), at(5)).action, 'wait', '無頂標 wait');
// 自己最高 done / 受保護 blocked
eq(decide(hard, lot({ highestBidder: 'Shin Han' }), at(5)).action, 'done', '自己最高 done');
eq(decide(hard, lot({ highestBidder: '張睿' }), at(5)).action, 'blocked', '張睿最高 blocked');
eq(decide(hard, lot({ highestBidder: '何安弦' }), at(5), { protectedNames: ['張睿', '何安弦'] }).action,
  'blocked', '傳入受保護名單 blocked');
// 已結標 done（含作者留言結標）
eq(decide(hard, lot(), at(-1)).action, 'done', '過結標 done');
eq(decide(post('單樓延5分', { authorComments: ['結標'] }), lot(), at(600)).action, 'done', '作者結標 done');
// none T-6：T-7 wait、T-6 bid、金額=下一口
eq(decide(hard, lot(), at(7)).action, 'wait', 'none T-7 wait');
let d = decide(hard, lot(), at(6));
eq(d.action, 'bid', 'none T-6 bid'); eq(d.amount, 600, 'none T-6 金額下一口');
// 頂標：下一口等於頂標可喊、超過擋
d = decide(hard, lot({ currentPrice: 900, cap: 1000 }), at(5));
eq(d.action, 'bid', '下一口=頂標可喊'); eq(d.amount, 1000, '喊到頂標整');
d = decide(hard, lot({ currentPrice: 1000, cap: 1000 }), at(5));
eq(d.action, 'blocked', '下一口>頂標 blocked'); eq(d.amount, null, 'blocked amount 為 null');
// single/global 最後45秒跟喊：T-46 wait、T-45/T-30 bid
eq(decide(single, lot(), at(46)).action, 'wait', 'single T-46 wait');
d = decide(single, lot(), at(45));
eq(d.action, 'bid', 'single 最後45秒跟喊'); eq(d.amount, 600, 'single 跟喊一標');
eq(decide(global, lot(), at(30)).action, 'bid', 'global 最後45秒跟喊');
// single 被超車45秒內立即跟喊（出價已把結標延後，仍跟）
d = decide(single, lot({ lastBidAt: at(50), outbidAt: at(50) }), at(40));
eq(d.action, 'bid', 'single 被超車45秒內跟喊');
// trigger：現價達1600且<直購1800 -> 立即 bid 直購價（不等時機）
d = decide(hard, lot({ currentPrice: 1600, cap: 1800, triggerPrice: 1600, buyNowPrice: 1800 }), at(3600));
eq(d.action, 'bid', 'trigger 達門檻立即 bid'); eq(d.amount, 1800, 'trigger 喊直購價');
eq(decide(hard, lot({ currentPrice: 1500, cap: 1800, triggerPrice: 1600, buyNowPrice: 1800 }), at(3600)).action,
  'wait', 'trigger 未達門檻 wait');
// trigger 直購超過頂標不直購
eq(decide(hard, lot({ currentPrice: 1600, cap: 1700, triggerPrice: 1600, buyNowPrice: 1800 }), at(3600)).action,
  'wait', '直購>頂標不喊直購');
// trigger 也擋自己/受保護
eq(decide(hard, lot({ currentPrice: 1600, cap: 1800, triggerPrice: 1600, buyNowPrice: 1800, highestBidder: '張睿' }), at(3600)).action,
  'blocked', 'trigger 受保護最高仍 blocked');
console.log('PASS decideBid 武裝/自己/受保護/頂標等於可喊超過擋/T-6/跟喊/trigger');

// ---- 5) marketRoute ----
deep(marketRoute({ title: '日版耿鬼 PSA 10' }), { source: 'SNKRDUNK', reason: '日版以 SNKRDUNK 成交價為主', gradeStrict: true }, '日版 SNK + 鑑定嚴格');
eq(marketRoute({ title: '英文版噴火龍' }).source, 'Collectr', '英文 Collectr');
eq(marketRoute({ title: '絕版舊背皮卡丘' }).source, 'Collectr', '絕版 Collectr');
eq(marketRoute({ title: '日版舊背耿鬼' }).source, 'SNKRDUNK', '日版絕版優先 SNK');
eq(marketRoute({ title: '繁中版夢幻ex' }).source, 'manual', '繁中 manual');
eq(marketRoute({ title: '日版卡合售一組' }).source, 'manual', '合售 manual 不套單卡價');
eq(marketRoute({ title: '耿鬼' }).source, 'manual', '版本不明 manual');
eq(marketRoute({ title: '日版耿鬼' }).gradeStrict, false, '裸卡 gradeStrict false');
console.log('PASS marketRoute SNK/Collectr/manual/gradeStrict');

// ---- 6) syncIntervalMs ----
eq(syncIntervalMs(hard, [lot()], at(600)), 5000, '武裝樓結標前10分 5秒');
eq(syncIntervalMs(hard, [lot()], at(601)), 5 * 60000, '武裝未進10分 5分');
eq(syncIntervalMs(hard, [lot({ status: 'watch', cap: null })], at(60)), 30 * 60000, '無武裝一般30分');
console.log('PASS syncIntervalMs 5秒/5分/30分');

console.log('ALL PASS engine 自測 ' + n + ' 項斷言');
