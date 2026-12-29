// 拆標自測: node test-split.js（#1232 型內文應拆 13 樓）
const assert=require('assert');
const {parsePost}=require('./server.js');

const text=`1997–2001 日版舊背＆★VS 絕版 0元起標
✨亮點：全日版舊背、南部島嶼、VS系列一次收齊
版本說明：neo1 / neo2 / 南部島嶼 / VS
【競標規則】
1. 結標時間：12/29（二）23:30準時結標，不延時
2. 出價增額：每標 20 元或其倍數（請直接留言總金額）
3. 得標後請於24小時內匯款，運費60元
【樓層】
1. 壞雷伊布
版本：neo2
卡況：D
2. 咩利羊
版本：neo1
3. 大岩蛇 南部島嶼
4. 熔岩蟲
5. 壺壺
6. 菊石獸
7. 尾立
8. 電燈怪 LV.31
9. 電燈怪 LV.26
10. 海星星
11. 千針魚
12. VS基本能量4張組
13. 阿筆的凱羅斯 010/141
※請勿刪留言，違規封鎖`;

const r=parsePost(text);
assert.strictEqual(r.lots.length,13,'應拆13樓，實得'+r.lots.length);
assert.deepStrictEqual(r.lots.map(l=>l.floor),[1,2,3,4,5,6,7,8,9,10,11,12,13]);
assert.strictEqual(r.increment,20,'增額應為20');
assert.ok(r.closeAt&&r.closeAt.includes('T23:30'),'結標應為23:30，實得'+r.closeAt);
assert.strictEqual(r.extensionMinutes,0,'準時結標延時應為0');
assert.ok(r.lots[0].description.includes('neo2'),'版本行應併入1樓說明');
assert.ok(r.info.includes('亮點'),'亮點應併入主文資訊');
assert.ok(!r.lots.some(l=>/結標|匯款|亮點/.test(l.title)),'規則/亮點不可成樓');

// 42樓迴歸: 規則/亮點/版本行再多也不成樓
const many=text+'\n'+Array.from({length:29},(_,i)=>'補充說明第'+(i+1)+'行 版本 neo1').join('\n');
assert.strictEqual(parsePost(many).lots.length,13,'補充行不可成樓');

// 無編號樓層 -> 0樓（API 回400，不建假樓）
assert.strictEqual(parsePost('競標文\n隨便一行\n又一行').lots.length,0);
console.log('PASS 拆標13樓 增額20 結標'+r.closeAt+' 主文資訊'+r.info.split('\n').length+'行');
