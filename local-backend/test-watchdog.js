// Watchdog 測試：模擬升級 + 壞版回滾 + sha256 拒絕 + 尾盤鎖延後 + PENDING 跳過 + flag 觸發
// 用法: node test-watchdog.js   （全程本機暫存目錄 + 本機 HTTP 供應 manifest/zip，零依賴）
// healthTimeoutMs 注入縮短為 4000ms（正式預設 15000ms），驗證回滾在時限內完成。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { createWatchdog } = require('./watchdog');

const HEALTH_TIMEOUT_MS = 4000;
let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; console.log('  PASS ' + label); }
  else { failed++; console.log('  FAIL ' + label); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (await fn()) return true; await sleep(150); }
  console.log('  waitFor 逾時: ' + label);
  return false;
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}
function getJson(port, p) {
  return new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: p, timeout: 2000 }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve(null); } });
    }).on('error', () => resolve(null));
  });
}

// ---------- 最小 ZIP 寫入器（stored 無壓縮，跨平台免裝 zip 工具） ----------
const CRC_TABLE = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZip(entries) { // [{name, content(string|Buffer)}]
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 檔名
    lh.writeUInt16LE(0, 8);      // stored
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------- 假 server ----------
function goodServer(version) {
  return [
    "const http=require('http');",
    "const PORT=process.env.PORT||8787;",
    "http.createServer((req,res)=>{",
    "  if(req.url==='/health'){res.writeHead(200,{'Content-Type':'application/json'});",
    "    return res.end(JSON.stringify({ok:true,version:'" + version + "',userDataDir:process.env.USER_DATA_DIR||null}));}",
    "  res.writeHead(404);res.end('{}');",
    "}).listen(PORT,'127.0.0.1',()=>console.log('fake server v" + version + " on '+PORT));",
  ].join('\n');
}
const BAD_SERVER = "console.error('bad version: boom on startup');process.exit(1);\n";
function releaseZip(version, serverCode, extraEntries) {
  // 模擬 GitHub main.zip 結構：<repo>-main/local-backend/server.js
  return makeZip([
    { name: 'fb-auction-platform-main/local-backend/server.js', content: serverCode },
    { name: 'fb-auction-platform-main/local-backend/package.json', content: JSON.stringify({ version }) },
    ...(extraEntries || []),
  ]);
}

async function main() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-test-'));
  const userDataDir = path.join(baseDir, 'user_data');
  fs.mkdirSync(path.join(baseDir, 'releases', '1.0.0'), { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, 'releases', '1.0.0', 'server.js'), goodServer('1.0.0'));
  const originalData = { posts: [], lots: [], marker: 'DO-NOT-OVERWRITE' };
  fs.writeFileSync(path.join(userDataDir, 'data.json'), JSON.stringify(originalData));
  fs.writeFileSync(path.join(baseDir, 'current.json'),
    JSON.stringify({ version: '1.0.0', versionCode: 1, previousVersion: null }));

  // 本機供應 manifest / zip（可變，模擬 GitHub raw + release 資產）
  let manifest = null, zipBuf = null;
  const supply = http.createServer((req, res) => {
    if (req.url.startsWith('/backend-version.json')) { // 含 cache-busting ?t=
      if (!/[?&]t=\d+/.test(req.url)) { res.writeHead(400); return res.end('missing cache-bust'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(manifest));
    }
    if (req.url === '/pkg.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      return res.end(zipBuf);
    }
    res.writeHead(404); res.end();
  });
  const supplyPort = await freePort();
  await new Promise((r) => supply.listen(supplyPort, '127.0.0.1', r));
  const port = await freePort();
  const setRemote = (version, versionCode, zip, shaOverride) => {
    zipBuf = zip;
    manifest = {
      version, versionCode,
      zipUrl: 'http://127.0.0.1:' + supplyPort + '/pkg.zip',
      sha256: shaOverride || sha256(zip),
      changelog: 'test v' + version, minNode: '18.0.0',
    };
  };

  const logs = [];
  const wd = createWatchdog({
    baseDir, port,
    remoteVersionUrl: 'http://127.0.0.1:' + supplyPort + '/backend-version.json',
    healthTimeoutMs: HEALTH_TIMEOUT_MS, // 注入縮短（正式 15000）
    pollMs: 60000, initialCheckMs: 0, flagPollMs: 100, restartDelayMs: 200,
    logger: (line) => { logs.push(line); console.log(line); },
  });
  const currentVersion = () => JSON.parse(fs.readFileSync(path.join(baseDir, 'current.json'), 'utf8')).version;
  const healthVersion = async () => { const h = await getJson(port, '/health'); return h && h.version; };

  try {
    console.log('== 1) 啟動 current v1.0.0 ==');
    assert(await wd.start() === true, 'watchdog 啟動且 v1.0.0 健康');
    assert(await healthVersion() === '1.0.0', '/health 回 v1.0.0');
    const h1 = await getJson(port, '/health');
    assert(h1.userDataDir === userDataDir, 'child env USER_DATA_DIR 指向 user_data');

    console.log('== 2) flag 觸發升級 v1.0.0 → v2.0.0（zip 內含惡意 data.json 不得覆蓋 user_data） ==');
    setRemote('2.0.0', 2, releaseZip('2.0.0', goodServer('2.0.0'), [
      { name: 'fb-auction-platform-main/local-backend/data.json', content: '{"marker":"EVIL-OVERWRITE"}' },
    ]));
    fs.writeFileSync(path.join(userDataDir, 'update-request.flag'), 'phone');
    assert(await waitFor(async () => !wd.getState().checking && currentVersion() === '2.0.0' && await healthVersion() === '2.0.0', 10000, 'flag 升級'),
      'flag 出現後自動升級到 v2.0.0 且健康');
    assert(!fs.existsSync(path.join(userDataDir, 'update-request.flag')), 'flag 已刪除');
    assert(JSON.parse(fs.readFileSync(path.join(userDataDir, 'data.json'), 'utf8')).marker === 'DO-NOT-OVERWRITE',
      'user_data/data.json 未被 zip 覆蓋');

    console.log('== 3) 壞版 v3.0.0（啟動即退出）→ 自動回滾 v2.0.0 ==');
    setRemote('3.0.0', 3, releaseZip('3.0.0', BAD_SERVER));
    const t0 = Date.now();
    const r3 = await wd.checkForUpdate('test-bad');
    const elapsed = Date.now() - t0;
    assert(r3.status === 'rolled-back' && r3.rollbackHealthy === true,
      '壞版升級回報 rolled-back 且回滾版健康（status=' + r3.status + '）');
    assert(elapsed < HEALTH_TIMEOUT_MS + 5000, '回滾在時限內完成（' + elapsed + 'ms，healthTimeoutMs=' + HEALTH_TIMEOUT_MS + '）');
    assert(currentVersion() === '2.0.0', 'current.json 已回滾 v2.0.0');
    assert(await healthVersion() === '2.0.0', '/health 回 v2.0.0（服務恢復）');
    const cur3 = JSON.parse(fs.readFileSync(path.join(baseDir, 'current.json'), 'utf8'));
    assert(cur3.lastFailedVersion === '3.0.0', 'current.json 記錄 lastFailedVersion=3.0.0');

    console.log('== 4) sha256 不符 → 拒絕升級 ==');
    setRemote('4.0.0', 4, releaseZip('4.0.0', goodServer('4.0.0')), '0'.repeat(64));
    const r4 = await wd.checkForUpdate('test-sha');
    assert(r4.status === 'rejected-sha256', 'sha256 不符回報 rejected-sha256');
    assert(currentVersion() === '2.0.0' && await healthVersion() === '2.0.0', '仍運行 v2.0.0');
    assert(!fs.existsSync(path.join(baseDir, 'releases', '4.0.0')), '未建立 releases/4.0.0');

    console.log('== 5) 尾盤鎖：armed 樓距結標 5 分鐘 → 延後；解除後升級成功 ==');
    const closeSoon = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    fs.writeFileSync(path.join(userDataDir, 'data.json'), JSON.stringify({
      posts: [{ id: 1, closeAt: closeSoon }],
      lots: [{ id: 2, postId: 1, floor: 1, status: 'armed', cap: 1000 }],
    }));
    setRemote('5.0.0', 5, releaseZip('5.0.0', goodServer('5.0.0')));
    const r5 = await wd.checkForUpdate('test-tail-lock');
    assert(r5.status === 'deferred-tail-lock', '尾盤鎖延後升級（status=' + r5.status + '）');
    assert(currentVersion() === '2.0.0' && await healthVersion() === '2.0.0', '尾盤期間仍運行 v2.0.0 不重啟');
    fs.writeFileSync(path.join(userDataDir, 'data.json'), JSON.stringify({
      posts: [{ id: 1, closeAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString() }],
      lots: [{ id: 2, postId: 1, floor: 1, status: 'watch', cap: null }],
    }));
    const r5b = await wd.checkForUpdate('test-tail-lock-cleared');
    assert(r5b.status === 'upgraded' && currentVersion() === '5.0.0' && await healthVersion() === '5.0.0',
      '尾盤解除後升級 v5.0.0 成功');

    console.log('== 6) sha256=PENDING → 跳過不假裝 ==');
    setRemote('6.0.0', 6, releaseZip('6.0.0', goodServer('6.0.0')), 'PENDING');
    const r6 = await wd.checkForUpdate('test-pending');
    assert(r6.status === 'skipped-pending-sha' && currentVersion() === '5.0.0',
      'PENDING 跳過升級，仍 v5.0.0');

    console.log('== 7) watchdog.log 證據 ==');
    const logText = fs.readFileSync(path.join(baseDir, 'watchdog.log'), 'utf8');
    for (const kw of ['升級成功', '自動回滾', 'sha256 不符', '尾盤鎖', 'PENDING', 'update-request.flag']) {
      assert(logText.includes(kw), 'watchdog.log 含「' + kw + '」');
    }
  } finally {
    await wd.stop();
    supply.close();
  }

  console.log('\n結果：' + passed + ' passed, ' + failed + ' failed（暫存目錄 ' + baseDir + '）');
  if (failed === 0) fs.rmSync(baseDir, { recursive: true, force: true });
  else console.log('保留暫存目錄供除錯: ' + baseDir);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('TEST CRASH', e); process.exit(1); });
