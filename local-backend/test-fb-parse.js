// FB 連接器留言解析自測: node test-fb-parse.js
const assert=require('assert');
const {parseBidComments,status}=require('./fb-connector.js');

const r=parseBidComments([
  {author:'一笑而過',text:'3樓 1200'},
  {author:'張睿',text:'3樓 1600'},
  {author:'Max Wang',text:'11. 700'},
  {author:'路人',text:'推推 老闆大氣'},
  {author:'何安弦',text:'樓3 $1,500'},
]);
assert.strictEqual(r.bids[3].price,1600,'3樓最高應1600');
assert.strictEqual(r.bids[3].bidder,'張睿');
assert.strictEqual(r.bids[11].price,700);
assert.strictEqual(r.unmapped,1,'無樓層標記留言應計 unmapped');

const st=status();
assert.strictEqual(typeof st.ready,'boolean');
if(!st.ready)assert.ok(st.blocker&&st.steps.length,'未就緒須給 BLOCKER 與步驟，不假裝可用');
console.log('PASS 留言解析 3樓1600/11樓700 unmapped1；連接器狀態 ready='+st.ready+(st.ready?'':' blocker='+st.blocker));
