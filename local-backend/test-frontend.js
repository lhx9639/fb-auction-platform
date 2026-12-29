// 回歸測試：前端 script 語法必須可解析（v0.4.0 lotCard 市價模板多一個 ) 導致整頁卡「連線中」）
const fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
const m = html.match(/<script>([\s\S]*)<\/script>/);
if (!m) { console.error('FAIL 找不到 script'); process.exit(1); }
new vm.Script(m[1]); // 語法錯誤會直接 throw
for (const need of ['render();load();', 'AbortController', "fetch('/api/status'"]) {
  if (!html.includes(need)) { console.error('FAIL 缺少 ' + need); process.exit(1); }
}
console.log('PASS 前端 script 語法 OK + 先渲染骨架 + 8 秒逾時');
