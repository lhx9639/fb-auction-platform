// FB 連接器純函式自測: node test-fb-connector.js
// 只測 splitFetched / parseBidComments / status，不開瀏覽器、不連 FB。
const assert = require('assert');
const { splitFetched, parseBidComments, status } = require('./fb-connector.js');
const { parsePost } = require('./server.js');

// ---------- 1) 主文無編號樓 -> 一級留言拆樓 + 干擾過濾 + 回覆出價 ----------
const fetchedByComments = {
  finalUrl: 'https://www.facebook.com/groups/test/posts/123',
  author: '賣家阿明',
  mainText: [
    '老卡競標，請在各樓留言底下出價',
    '結標時間：12/29（二）21:30結標',
    '出價增額：每標100元',
  ].join('\n'),
  images: ['main1.jpg', 'main2.jpg', 'main3.jpg'],
  fetchedAt: '2026-12-29T12:00:00.000Z',
  comments: [
    // 干擾：編號規則留言不可成樓
    { author: '賣家阿明', text: '1. 結標時間 21:30，請勿刪留言，違規封鎖', at: '1小時', commentId: 'crule', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    // 真樓層（賣家一級編號留言）
    { author: '賣家阿明', text: '1樓 壞雷伊布\n版本：neo2\n起標100', at: '1小時', commentId: 'c1', depth: 0, parentAuthor: null, parentCommentId: null, images: ['lot1.jpg'] },
    { author: '賣家阿明', text: '2. 咩利羊', at: '1小時', commentId: 'c2', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    { author: '賣家阿明', text: '第3組 大岩蛇 南部島嶼\n直購價 2000', at: '1小時', commentId: 'c3', depth: 0, parentAuthor: null, parentCommentId: null, images: ['lot3.jpg'] },
    // 干擾：抽獎樓 / 卡位 / 閒聊 / 編號卡位
    { author: '賣家阿明', text: '4樓 抽獎樓，推文參加抽獎', at: '1小時', commentId: 'c4', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    { author: '路人甲', text: '卡位', at: '50分鐘', commentId: 'c5', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    { author: '路人乙', text: '推推 老闆大氣', at: '50分鐘', commentId: 'c6', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    { author: '路人丙', text: '5樓 卡位', at: '50分鐘', commentId: 'c7', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    // 賣家同樓更新留言：不換樓、不換 commentId
    { author: '賣家阿明', text: '2樓 目前最高500', at: '40分鐘', commentId: 'c2b', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    // 扁平出價（低於回覆出價，不應成為最高）
    { author: 'Max Wang', text: '2樓 500', at: '35分鐘', commentId: 'b0', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
    // 樓層留言底下回覆純金額出價
    { author: '一笑而過', text: '300', at: '30分鐘', commentId: 'r1', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'c1', images: [] },
    { author: '張睿', text: '450', at: '20分鐘', commentId: 'r2', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'c1', images: [] },
    { author: '何安弦', text: '700', at: '10分鐘', commentId: 'r3', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'c2', images: [] },
    { author: '路人丁', text: '推推', at: '5分鐘', commentId: 'r4', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'c3', images: [] },
  ],
};

const byComments = splitFetched(fetchedByComments, parsePost);
assert.strictEqual(byComments.source, 'comments', '主文無編號樓應改用留言拆樓');
assert.deepStrictEqual(byComments.lots.map(l => l.floor), [1, 2, 3], '應拆 3 樓，規則/抽獎/卡位/閒聊不可成樓，實得 ' + byComments.lots.map(l => l.floor));
assert.strictEqual(byComments.lots[0].title, '壞雷伊布');
assert.strictEqual(byComments.lots[0].thumb, 'lot1.jpg', '1樓 thumb 應為留言圖');
assert.strictEqual(byComments.lots[1].thumb, 'main2.jpg', '2樓無留言圖，thumb 應為主文圖依樓序');
assert.strictEqual(byComments.lots[2].thumb, 'lot3.jpg');
assert.strictEqual(byComments.lots[0].commentId, 'c1');
assert.strictEqual(byComments.lots[1].commentId, 'c2', '同樓更新留言不可換掉原樓 commentId');
assert.strictEqual(byComments.lots[0].startPrice, 100, '起標價應解析');
assert.strictEqual(byComments.lots[2].buyNowPrice, 2000, '直購價應解析');
assert.ok(byComments.closeAt && byComments.closeAt.includes('T21:30'), '留言拆樓仍應保留主文結標時間');
assert.strictEqual(byComments.increment, 100);
// 回覆純金額出價歸樓
assert.strictEqual(byComments.bids[1].price, 450, '1樓最高應為回覆出價 450');
assert.strictEqual(byComments.bids[1].bidder, '張睿');
assert.strictEqual(byComments.bids[1].commentId, 'r2');
assert.strictEqual(byComments.bids[2].price, 700, '2樓最高應為回覆出價 700（高於扁平 500）');
assert.strictEqual(byComments.bids[2].bidder, '何安弦');
assert.ok(!byComments.bids[3], '3樓只有推推留言，不應有出價');
// unmapped：規則留言、抽獎樓、卡位、閒聊、編號卡位、3樓推推回覆 = 6
// （樓層定義留言與已歸樓出價不計）
assert.strictEqual(byComments.unmapped, 6, 'unmapped 應為 6，實得 ' + byComments.unmapped);
console.log('PASS 留言拆樓 3樓（干擾過濾） thumb/commentId 正確，回覆出價 1樓450/2樓700 unmapped6');

// ---------- 2) 主文有編號樓 -> 主文拆樓優先，留言補 thumb/commentId ----------
const fetchedByMain = {
  finalUrl: 'https://www.facebook.com/groups/test/posts/456',
  author: '賣家阿明',
  mainText: [
    '舊背競標',
    '結標時間：12/29（二）23:30結標',
    '出價增額：每標20元',
    '1. 壞雷伊布',
    '版本：neo2',
    '2. 咩利羊',
  ].join('\n'),
  images: ['m1.jpg', 'm2.jpg'],
  fetchedAt: '2026-12-29T12:00:00.000Z',
  comments: [
    { author: '賣家阿明', text: '1樓 壞雷伊布', at: '1小時', commentId: 'mc1', depth: 0, parentAuthor: null, parentCommentId: null, images: ['cl1.jpg'] },
    { author: '一笑而過', text: '200', at: '30分鐘', commentId: 'mr1', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'mc1', images: [] },
    { author: '張睿', text: '2樓 350', at: '20分鐘', commentId: 'mb1', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
  ],
};
const byMain = splitFetched(fetchedByMain, parsePost);
assert.strictEqual(byMain.source, 'main', '主文有編號樓應優先用主文拆樓');
assert.deepStrictEqual(byMain.lots.map(l => l.floor), [1, 2]);
assert.strictEqual(byMain.lots[0].thumb, 'cl1.jpg', '主文拆樓 thumb 應優先留言圖');
assert.strictEqual(byMain.lots[0].commentId, 'mc1', '主文拆樓應補上樓層留言 commentId 供回覆出價');
assert.strictEqual(byMain.lots[1].thumb, 'm2.jpg', '無留言圖時 thumb 用主文圖依樓序');
assert.strictEqual(byMain.bids[1].price, 200, '1樓回覆出價 200');
assert.strictEqual(byMain.bids[2].price, 350, '2樓扁平出價 350');
console.log('PASS 主文拆樓優先，留言補 thumb/commentId，出價歸樓正確');

// ---------- 3) parseBidComments：回覆對應 / 未知樓層 / 同價保留先出價者 / 中文數字 ----------
const replyBids = parseBidComments([
  { author: '甲', text: '1,600', at: '10分鐘', commentId: 'x1', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'c2', images: [] },
  { author: '乙', text: '1600', at: '9分鐘', commentId: 'x2', depth: 1, parentAuthor: '賣家阿明', parentCommentId: 'c2', images: [] },
  { author: '丙', text: '99樓 9999', at: '8分鐘', commentId: 'x3', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
  { author: '丁', text: '888', at: '7分鐘', commentId: 'x4', depth: 1, parentAuthor: '陌生人', parentCommentId: 'unknown', images: [] },
], [{ floor: 1, commentId: 'c1', author: '賣家阿明' }, { floor: 2, commentId: 'c2', author: '賣家阿明' }]);
assert.strictEqual(replyBids.bids[2].price, 1600, '回覆純金額應依 parentCommentId 歸到 2樓');
assert.strictEqual(replyBids.bids[2].bidder, '甲', '同價應保留先出價者');
assert.strictEqual(replyBids.bids[2].at, '10分鐘');
assert.strictEqual(replyBids.bids[2].commentId, 'x1');
assert.ok(!replyBids.bids[99], '給了 lots 時未知樓層出價不可入帳');
assert.strictEqual(replyBids.unmapped, 2, '未知樓層 + 無法對應的回覆應計 unmapped，實得 ' + replyBids.unmapped);

const cnBids = parseBidComments([
  { author: '甲', text: '三樓 800', at: null, commentId: 'y1', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
  { author: '乙', text: '21:30結標喔', at: null, commentId: 'y2', depth: 0, parentAuthor: null, parentCommentId: null, images: [] },
]);
assert.strictEqual(cnBids.bids[3].price, 800, '中文數字樓層出價應解析');
assert.ok(!cnBids.bids[21], '結標時間不可誤讀成出價');
assert.strictEqual(cnBids.unmapped, 1);
console.log('PASS parseBidComments 回覆歸樓/同價保留/未知樓層過濾/中文數字/時間防誤讀');

// ---------- 4) 無樓可拆 + 參數檢查 + status 形狀 ----------
const none = splitFetched({
  finalUrl: null, author: '賣家阿明', mainText: '隨便聊聊', images: [], fetchedAt: null,
  comments: [{ author: '路人', text: '推推', at: null, commentId: 'n1', depth: 0, parentAuthor: null, parentCommentId: null, images: [] }],
}, parsePost);
assert.strictEqual(none.source, 'none');
assert.deepStrictEqual(none.lots, []);
assert.throws(() => splitFetched(fetchedByMain), /parsePostFn/, '缺 parsePostFn 應拋錯，不假裝拆樓');

const st = status();
assert.strictEqual(typeof st.ready, 'boolean');
assert.ok(Array.isArray(st.steps) && st.steps.length, 'status 必須給 steps');
if (!st.ready) assert.ok(st.blocker, '未就緒必須給 blocker');
assert.ok('lastSyncAt' in st && 'lastError' in st && 'offline' in st, 'status 必須含 lastSyncAt/lastError/offline');
assert.strictEqual(typeof st.offline, 'boolean');
console.log('PASS 無樓誠實回 none、缺 parsePostFn 拋錯、status 形狀正確 ready=' + st.ready);
console.log('ALL PASS test-fb-connector');
