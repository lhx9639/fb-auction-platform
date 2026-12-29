// FB競標智慧平台 Watchdog 自動升級監督程序（純 Node 零依賴，Node >= 18）
//
// 目錄佈局（baseDir 預設 = 本檔所在目錄 local-backend/）：
//   local-backend/
//     watchdog.js                 ← 本檔（升級不覆蓋自己）
//     releases/<version>/         ← 各版本程式（server.js 在此，升級只寫這裡）
//     user_data/                  ← data.json、fb-profile/、update-request.flag（升級永不覆蓋）
//     current.json                ← 指標 {version, previousVersion, versionCode, ...}
//     watchdog.log                ← 監督/升級/回滾紀錄
//
// 行為：
//   1. 啟動 current 版本 server.js（env: PORT=8787、USER_DATA_DIR=<base>/user_data），
//      healthTimeoutMs（預設 15 秒）內 /health 不通或程序退出 → 自動回滾上一版。
//   2. 每 pollMs（預設 60 秒）輪詢遠端 backend-version.json（cache-busting 繞 raw CDN 快取）；有新版 →
//      下載 zip → sha256 校驗（不符拒絕；"PENDING" 跳過不假裝）→ 解壓到 releases/<new>
//      → 尾盤鎖檢查 → 切換 current → 重啟 → 健康檢查，失敗回滾。
//   3. 尾盤鎖：user_data/data.json 有 armed 樓且距結標 <15 分鐘（或結標後 30 分鐘內，
//      延時結標可能仍在跑）→ 延後升級，下次輪詢再試。
//   4. 手機觸發：user_data/update-request.flag 出現 → 立刻檢查更新並刪 flag。
//   5. 健康後程序崩潰 → 自動重啟同版；60 秒內崩 3 次 → 回滾上一版。
//
// Env（全部可覆寫，見 README）：
//   PORT, USER_DATA_DIR,
//   WATCHDOG_BASE_DIR, WATCHDOG_REMOTE_VERSION_URL, WATCHDOG_POLL_MS,
//   WATCHDOG_HEALTH_TIMEOUT_MS, WATCHDOG_FLAG_POLL_MS, WATCHDOG_TAIL_LOCK_MS,
//   WATCHDOG_INITIAL_CHECK_MS（0=停用啟動後首次檢查）
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const DEFAULT_REMOTE_VERSION_URL =
  'https://raw.githubusercontent.com/lhx9639/fb-auction-platform/main/backend-version.json';
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // 防路徑穿越
const USER_DATA_ENTRIES = ['data.json', 'fb-profile']; // 升級永不覆蓋
const COPY_EXCLUDE = new Set([
  'releases', 'user_data', 'node_modules', 'data.json', 'fb-profile',
  'current.json', 'watchdog.log', 'watchdog.log.1', '.watchdog-tmp',
  '.git', 'test-watchdog.js', 'update-request.flag',
]);

// ---------- 小工具 ----------
function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }
function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
function writeJsonAtomic(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function parseSemver(v) {
  const m = String(v == null ? '' : v).trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}
function compareVersion(a, b) { // >0: a 較新；<0: b 較新；0: 相同/無法解析視為相同
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}
function isNewer(remote, current) {
  // versionCode 兩邊都有數字時以它為準，否則比 semver
  const rc = Number(remote && remote.versionCode), cc = Number(current && current.versionCode);
  if (Number.isFinite(rc) && Number.isFinite(cc) && current && current.versionCode != null) return rc > cc;
  return compareVersion(remote && remote.version, current && current.version) > 0;
}
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}
async function verifySha256(file, expected) {
  const exp = String(expected == null ? '' : expected).trim().toLowerCase();
  if (!exp || exp === 'pending') return { ok: false, pending: true, actual: null };
  const actual = await sha256File(file);
  return { ok: actual === exp, pending: false, actual, expected: exp };
}
function copyDirSync(src, dest) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (COPY_EXCLUDE.has(entry.name)) continue;
    const s = path.join(src, entry.name), d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

// ---------- HTTP(S) 下載（跟隨 redirect，GitHub release 需要） ----------
function cacheBustUrl(url) { // raw.githubusercontent.com CDN 快取約 5 分鐘，加時間戳繞過
  const u = new URL(url);
  u.searchParams.set('t', String(Date.now()));
  return u.toString();
}
function requestBuffer(url, redirectsLeft, maxBytes, extraHeaders) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('URL 無效: ' + url)); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return reject(new Error('只支援 http/https: ' + url));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { headers: Object.assign({ 'User-Agent': 'fb-auction-watchdog' }, extraHeaders || {}) }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('redirect 太多次: ' + url));
        return resolve(requestBuffer(new URL(res.headers.location, u).toString(), redirectsLeft - 1, maxBytes, extraHeaders));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ': ' + url)); }
      const chunks = []; let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) { req.destroy(new Error('回應超過大小上限 ' + maxBytes + ' bytes')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error('下載逾時: ' + url)));
    req.on('error', reject);
  });
}
async function fetchJson(url) {
  const buf = await requestBuffer(cacheBustUrl(url), 5, 1024 * 1024,
    { 'Cache-Control': 'no-cache, no-store', Pragma: 'no-cache' });
  return JSON.parse(buf.toString('utf8'));
}
async function downloadToFile(url, dest) {
  const buf = await requestBuffer(url, 5, 200 * 1024 * 1024);
  ensureDir(path.dirname(dest));
  fs.writeFileSync(dest, buf);
  return buf.length;
}

// ---------- 解壓（Windows: PowerShell Expand-Archive；其他: unzip） ----------
function extractZip(zipPath, destDir, log) {
  ensureDir(destDir);
  return new Promise((resolve) => {
    let cmd, args;
    if (process.platform === 'win32') {
      const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
      cmd = 'powershell.exe';
      args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        'Expand-Archive -LiteralPath ' + q(zipPath) + ' -DestinationPath ' + q(destDir) + ' -Force'];
    } else {
      cmd = 'unzip';
      args = ['-o', '-q', zipPath, '-d', destDir];
    }
    execFile(cmd, args, { timeout: 120000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        log('解壓失敗（' + cmd + '）: ' + err.message + (stderr ? ' | ' + String(stderr).trim().slice(0, 500) : ''));
        return resolve(false);
      }
      resolve(true);
    });
  });
}
// zip 結構容錯：server.js 可能在根目錄、local-backend/、或 <repo>-main/local-backend/
function findServerDir(staging) {
  const candidates = [staging, path.join(staging, 'local-backend')];
  try {
    for (const e of fs.readdirSync(staging, { withFileTypes: true })) {
      if (e.isDirectory()) {
        candidates.push(path.join(staging, e.name, 'local-backend'));
        candidates.push(path.join(staging, e.name));
      }
    }
  } catch (err) { /* staging 不存在 */ }
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'server.js'))) return c;
  }
  return null;
}

// ---------- 尾盤鎖 ----------
function isArmedLot(lot) { // 與 engine.js isArmed 同語意
  if (!lot) return false;
  if (lot.armed === true || lot.status === 'armed') return true;
  if (lot.armed === false || (lot.status !== null && lot.status !== undefined)) return false;
  return lot.cap !== null && lot.cap !== undefined;
}
function toMs(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}
function checkTailLock(userDataDir, nowMs, tailLockMs) {
  const dbFile = path.join(userDataDir, 'data.json');
  if (!fs.existsSync(dbFile)) return { locked: false, reason: '無 data.json', lots: [] };
  let db;
  try { db = JSON.parse(fs.readFileSync(dbFile, 'utf8')); }
  catch (e) { // 讀不到就 fail-safe 延後，不冒險在尾盤重啟
    return { locked: true, reason: 'data.json 無法解析（fail-safe 延後）: ' + e.message, lots: [] };
  }
  const posts = Array.isArray(db.posts) ? db.posts : [];
  const postById = new Map(posts.map((p) => [String(p && p.id), p]));
  const lots = [];
  if (Array.isArray(db.lots)) lots.push(...db.lots);
  for (const p of posts) if (p && Array.isArray(p.lots)) {
    for (const l of p.lots) lots.push(Object.assign({ postId: p.id }, l));
  }
  const hits = [];
  for (const lot of lots) {
    if (!isArmedLot(lot)) continue;
    const post = postById.get(String(lot.postId));
    const closeMs = toMs(lot.closeAt) ??
      toMs(post && (post.closeAt ?? (post.rules && post.rules.closeAt) ?? post.closeTime ?? post.endsAt));
    if (closeMs === null) continue;
    const diff = closeMs - nowMs;
    // 距結標 < tailLockMs，或結標後 30 分鐘內（延時/防尾刀可能還在跑）→ 鎖
    if (diff < tailLockMs && diff > -30 * 60 * 1000) {
      hits.push({ floor: lot.floor ?? null, postId: lot.postId ?? null, closeAt: new Date(closeMs).toISOString(), diffMs: diff });
    }
  }
  return hits.length
    ? { locked: true, reason: '尾盤鎖：' + hits.length + ' 樓 armed 且距結標 <15 分鐘', lots: hits }
    : { locked: false, reason: '無尾盤 armed 樓', lots: [] };
}

// ---------- Watchdog 本體 ----------
function createWatchdog(options) {
  const opts = options || {};
  const env = process.env;
  const baseDir = path.resolve(opts.baseDir || env.WATCHDOG_BASE_DIR || __dirname);
  const userDataDir = path.resolve(opts.userDataDir || env.USER_DATA_DIR || path.join(baseDir, 'user_data'));
  const releasesDir = path.join(baseDir, 'releases');
  const currentFile = path.join(baseDir, 'current.json');
  const logFile = path.join(baseDir, 'watchdog.log');
  const flagFile = path.join(userDataDir, 'update-request.flag');
  const cfg = {
    port: Number(opts.port || env.PORT || 8787),
    remoteVersionUrl: opts.remoteVersionUrl || env.WATCHDOG_REMOTE_VERSION_URL || DEFAULT_REMOTE_VERSION_URL,
    pollMs: Number(opts.pollMs ?? env.WATCHDOG_POLL_MS ?? 60 * 1000),
    healthTimeoutMs: Number(opts.healthTimeoutMs ?? env.WATCHDOG_HEALTH_TIMEOUT_MS ?? 15000),
    flagPollMs: Number(opts.flagPollMs ?? env.WATCHDOG_FLAG_POLL_MS ?? 2000),
    tailLockMs: Number(opts.tailLockMs ?? env.WATCHDOG_TAIL_LOCK_MS ?? 15 * 60 * 1000),
    initialCheckMs: Number(opts.initialCheckMs ?? env.WATCHDOG_INITIAL_CHECK_MS ?? 15000),
    restartDelayMs: Number(opts.restartDelayMs ?? 2000),
    stopTimeoutMs: Number(opts.stopTimeoutMs ?? 3000),
    // 可注入（測試用）：fetchVersion() / downloadZip(url,dest) / extractZip(zip,dest,log) / now()
    // watchdog 自我更新：升級成功後若新版 watchdog.js 與正在跑的不同，
    // 覆蓋 base/watchdog.js 並重啟自己（僅 main 啟動時啟用，測試可注入 restartSelf）
    selfUpdate: opts.selfUpdate ?? false,
    restartSelf: opts.restartSelf || null,
    fetchVersion: opts.fetchVersion || null,
    downloadZip: opts.downloadZip || null,
    extractZip: opts.extractZip || null,
    now: opts.now || (() => Date.now()),
    logger: opts.logger || null,
  };

  const state = {
    current: null,       // {version, previousVersion, versionCode, previousVersionCode, ...}
    child: null,
    childVersion: null,
    healthy: false,
    stopping: false,
    checking: false,
    pendingFlagCheck: false,
    crashTimes: [],
    timers: [],
    lastCheck: null,
  };

  function log(msg) {
    const line = '[' + new Date(cfg.now()).toISOString() + '] ' + msg;
    if (cfg.logger) cfg.logger(line); else console.log(line);
    try {
      ensureDir(baseDir);
      try { if (fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, logFile + '.1'); } catch (e) {}
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) { /* log 寫不進去不擋主流程 */ }
  }

  // ----- current 指標 -----
  function loadCurrent() {
    state.current = readJsonSafe(currentFile);
    return state.current;
  }
  function saveCurrent() {
    state.current.updatedAt = new Date(cfg.now()).toISOString();
    writeJsonAtomic(currentFile, state.current);
  }

  // ----- 首次啟動遷移：data.json / fb-profile 移入 user_data（不覆蓋既有） -----
  function migrateUserData() {
    ensureDir(userDataDir);
    for (const name of USER_DATA_ENTRIES) {
      const src = path.join(baseDir, name), dest = path.join(userDataDir, name);
      let destEmpty=false; try{ destEmpty=fs.statSync(dest).isDirectory() && fs.readdirSync(dest).length===0; }catch(e){}
      if (fs.existsSync(src) && (!fs.existsSync(dest) || destEmpty)) {
        if(destEmpty){ try{ fs.rmdirSync(dest); }catch(e){} }
        try { fs.renameSync(src, dest); log('遷移 ' + name + ' → user_data/' + name); }
        catch (e) { log('遷移 ' + name + ' 失敗（不覆蓋、不刪除）: ' + e.message); }
      } else if (fs.existsSync(src) && fs.existsSync(dest)) {
        // fb-profile 兩邊都有：以「Cookies 含 c_user（真的登入過）」為準，較新/有登入的覆蓋，舊的備份不刪
        const hasCU=d=>['Default/Network/Cookies','Default/Cookies','Network/Cookies','Cookies'].some(rel=>{try{return fs.readFileSync(path.join(d,rel),'latin1').includes('c_user')}catch(e){return false}});
        if(name==='fb-profile' && hasCU(src) && !hasCU(dest)){
          const bak=dest+'.bak-'+Date.now();
          try{ fs.renameSync(dest,bak); fs.renameSync(src,dest); log('遷移 fb-profile（base 含登入態）→ user_data/fb-profile，舊空 profile 備份至 '+bak); }
          catch(e){ log('fb-profile 遷移失敗（不刪除）: '+e.message); }
        } else {
          log('注意：' + name + ' 同時存在於 base 與 user_data，保留兩邊不覆蓋；server 應讀 user_data 那份');
        }
      }
    }
  }
  // ----- 首次啟動 bootstrap：把目前程式複製成 releases/<package.json version> -----
  function bootstrapIfNeeded() {
    loadCurrent();
    if (state.current && state.current.version &&
        fs.existsSync(path.join(releasesDir, state.current.version, 'server.js'))) return;
    if (!fs.existsSync(path.join(baseDir, 'server.js'))) {
      log('警告：無 current.json 且 base 無 server.js可 bootstrap，請先放入 releases/<version>/ 並寫 current.json');
      state.current = state.current || { version: null, previousVersion: null, versionCode: null };
      return;
    }
    const pkg = readJsonSafe(path.join(baseDir, 'package.json')) || {};
    const version = VERSION_RE.test(pkg.version || '') ? pkg.version : '0.0.0-local';
    const dest = path.join(releasesDir, version);
    if (!fs.existsSync(path.join(dest, 'server.js'))) {
      log('bootstrap：複製目前程式 → releases/' + version);
      copyDirSync(baseDir, dest);
    }
    state.current = { version, previousVersion: null, versionCode: null, previousVersionCode: null };
    saveCurrent();
    log('bootstrap 完成：current=' + version);
  }

  // ----- 子程序 -----
  function healthOnce() {
    return new Promise((resolve) => {
      const req = http.get(
        { host: '127.0.0.1', port: cfg.port, path: '/health', timeout: 2000 },
        (res) => {
          let d = '';
          res.on('data', (c) => { d += c; });
          res.on('end', () => {
            if (res.statusCode !== 200) return resolve(false);
            try { resolve(JSON.parse(d).ok !== false); } catch (e) { resolve(true); }
          });
        });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
    });
  }
  function waitHealthy(child, timeoutMs) {
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      child.once('exit', () => finish(false));
      (async () => {
        while (!done && Date.now() < deadline) {
          if (child.exitCode !== null) return finish(false);
          if (await healthOnce()) return finish(true);
          await new Promise((r) => setTimeout(r, 250));
        }
        finish(false);
      })();
    });
  }
  function spawnServer(version) {
    const releaseDir = path.join(releasesDir, version);
    const serverJs = path.join(releaseDir, 'server.js');
    const nodePath = [path.join(baseDir, 'node_modules'), env.NODE_PATH].filter(Boolean).join(path.delimiter);
    const child = spawn(process.execPath, [serverJs], {
      cwd: releaseDir,
      env: Object.assign({}, env, {
        PORT: String(cfg.port),
        USER_DATA_DIR: userDataDir,
        NODE_PATH: nodePath,
        WATCHDOG_MANAGED: '1',
        BACKEND_VERSION: version,
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child._intentionalStop = false;
    const pipe = (stream, tag) => {
      let buf = '';
      stream.on('data', (c) => {
        buf += c.toString();
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        for (const l of lines) if (l.trim()) log('[server ' + version + tag + '] ' + l);
      });
    };
    pipe(child.stdout, '');
    pipe(child.stderr, ' ERR');
    child.on('exit', (code, signal) => onChildExit(child, version, code, signal));
    state.child = child;
    state.childVersion = version;
    state.healthy = false;
    log('啟動 server v' + version + '（pid=' + child.pid + ', PORT=' + cfg.port + ', USER_DATA_DIR=' + userDataDir + '）');
    return child;
  }
  function onChildExit(child, version, code, signal) {
    if (state.child === child) { state.child = null; state.healthy = false; }
    log('server v' + version + ' 退出 code=' + code + ' signal=' + signal +
        (child._intentionalStop ? '（watchdog 主動停止）' : ''));
    if (child._intentionalStop || state.stopping || state.checking) return;
    if (!child._wasHealthy) return; // 啟動期失敗由 startCurrentWithRollback 處理
    // 健康後崩潰：60 秒內 3 次 → 回滾；否則重啟同版
    const now = Date.now();
    state.crashTimes = state.crashTimes.filter((t) => now - t < 60000);
    state.crashTimes.push(now);
    if (state.crashTimes.length >= 3 && state.current.previousVersion &&
        state.current.previousVersion !== version) {
      const prev = state.current.previousVersion;
      log('60 秒內崩潰 ' + state.crashTimes.length + ' 次，回滾 v' + version + ' → v' + prev);
      state.current = Object.assign({}, state.current, {
        version: prev, versionCode: state.current.previousVersionCode ?? null,
        previousVersion: null, previousVersionCode: null,
        lastFailedVersion: version, lastFailedAt: new Date(cfg.now()).toISOString(),
      });
      saveCurrent();
      state.crashTimes = [];
    }
    const t = setTimeout(() => {
      if (!state.stopping && !state.child) startCurrentWithRollback('崩潰重啟');
    }, cfg.restartDelayMs);
    state.timers.push(t);
  }
  function stopChild() {
    const child = state.child;
    if (!child || child.exitCode !== null) { state.child = null; return Promise.resolve(); }
    child._intentionalStop = true;
    return new Promise((resolve) => {
      let done = false;
      let killTimer = null;
      let finishTimer = null;
      const finish = () => {
        if (done) return;
        done = true;
        // 清除強制結束計時器，避免程序已正常退出後計時器誤觸 kill/log
        if (killTimer) clearTimeout(killTimer);
        if (finishTimer) clearTimeout(finishTimer);
        resolve();
      };
      child.once('exit', finish);
      try { child.kill('SIGTERM'); } catch (e) {}
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          log('server 未在 ' + cfg.stopTimeoutMs + 'ms 內退出，強制結束');
          if (process.platform === 'win32') {
            try { execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {}); } catch (e) {}
          }
          try { child.kill('SIGKILL'); } catch (e) {}
        }
        finishTimer = setTimeout(finish, 500);
      }, cfg.stopTimeoutMs);
    });
  }
  // 啟動 current，失敗自動回滾 previous（每版只試一次，防乒乓）
  async function startCurrentWithRollback(reason) {
    const tried = new Set();
    while (!state.stopping) {
      const version = state.current && state.current.version;
      if (!version || tried.has(version)) {
        log('無可啟動版本（current=' + version + '），server 未運行；watchdog 繼續輪詢更新');
        return false;
      }
      tried.add(version);
      if (!fs.existsSync(path.join(releasesDir, version, 'server.js'))) {
        log('releases/' + version + '/server.js 不存在');
      } else {
        const child = spawnServer(version);
        const ok = await waitHealthy(child, cfg.healthTimeoutMs);
        if (ok) {
          child._wasHealthy = true;
          state.healthy = true;
          log('server v' + version + ' 健康檢查通過（' + reason + '）');
          return true;
        }
        log('server v' + version + ' 在 ' + cfg.healthTimeoutMs + 'ms 內 /health 不通或已退出');
        await stopChild();
      }
      const prev = state.current.previousVersion;
      if (prev && prev !== version && !tried.has(prev)) {
        log('自動回滾：v' + version + ' → v' + prev);
        state.current = Object.assign({}, state.current, {
          version: prev, versionCode: state.current.previousVersionCode ?? null,
          previousVersion: null, previousVersionCode: null,
          lastFailedVersion: version, lastFailedAt: new Date(cfg.now()).toISOString(),
        });
        saveCurrent();
        continue;
      }
      log('無上一版可回滾，server 未運行；watchdog 繼續輪詢更新');
      return false;
    }
    return false;
  }

  // ----- 更新檢查 -----
  async function checkForUpdate(reason) {
    if (state.checking) { log('更新檢查進行中，略過本次（' + reason + '）'); return { status: 'busy' }; }
    if (state.stopping) return { status: 'stopping' };
    state.checking = true;
    try {
      return await doCheckForUpdate(reason || 'poll');
    } catch (e) {
      log('更新檢查失敗（' + reason + '）: ' + e.message);
      return { status: 'error', error: e.message };
    } finally {
      state.checking = false;
      state.lastCheck = new Date(cfg.now()).toISOString();
      if (state.pendingFlagCheck && !state.stopping) {
        state.pendingFlagCheck = false;
        setTimeout(() => checkForUpdate('flag-queued'), 0);
      }
    }
  }
  async function doCheckForUpdate(reason) {
    const manifest = cfg.fetchVersion
      ? await cfg.fetchVersion()
      : await fetchJson(cfg.remoteVersionUrl);
    if (!manifest || !VERSION_RE.test(String(manifest.version || ''))) {
      log('遠端 backend-version.json 無效 version，略過');
      return { status: 'invalid-manifest' };
    }
    const remote = {
      version: String(manifest.version),
      versionCode: manifest.versionCode ?? null,
      zipUrl: manifest.zipUrl, sha256: manifest.sha256,
      changelog: manifest.changelog || '', minNode: manifest.minNode || null,
    };
    log('檢查更新（' + reason + '）：current=v' + (state.current && state.current.version) +
        ' remote=v' + remote.version + (remote.changelog ? '「' + remote.changelog + '」' : ''));
    if (!isNewer(remote, state.current)) {
      log('已是最新版 v' + (state.current && state.current.version) + '，不升級');
      return { status: 'up-to-date', version: remote.version };
    }
    if (String(remote.sha256 || '').trim().toUpperCase() === 'PENDING' || !remote.sha256) {
      log('新版 v' + remote.version + ' 的 sha256 為 PENDING/未填，跳過升級（不假裝已更新；發布時須填實值）');
      return { status: 'skipped-pending-sha', version: remote.version };
    }
    if (remote.minNode && compareVersion(process.versions.node, remote.minNode) < 0) {
      log('新版 v' + remote.version + ' 需要 Node >= ' + remote.minNode +
          '，目前 ' + process.versions.node + '，跳過升級');
      return { status: 'skipped-min-node', version: remote.version };
    }
    if (!/^https?:\/\//.test(String(remote.zipUrl || ''))) {
      log('新版 v' + remote.version + ' zipUrl 無效，拒絕升級');
      return { status: 'invalid-zip-url', version: remote.version };
    }
    // 尾盤鎖（下載前先擋，省流量；切換前再查一次防競態）
    let lock = checkTailLock(userDataDir, cfg.now(), cfg.tailLockMs);
    if (lock.locked) {
      log(lock.reason + '，延後升級到 v' + remote.version + '（下次輪詢再試） ' + JSON.stringify(lock.lots));
      return { status: 'deferred-tail-lock', version: remote.version, lots: lock.lots };
    }
    // 下載 + 校驗 + 解壓（若先前已暫存同 sha 的 release 則重用）
    const releaseDir = path.join(releasesDir, remote.version);
    const stagedMeta = readJsonSafe(path.join(releaseDir, '.watchdog-version.json'));
    const reuse = stagedMeta && stagedMeta.sha256 === String(remote.sha256).toLowerCase() &&
      fs.existsSync(path.join(releaseDir, 'server.js'));
    if (reuse) {
      log('重用已暫存的 releases/' + remote.version + '（sha256 相符）');
    } else {
      const tmpDir = path.join(baseDir, '.watchdog-tmp');
      ensureDir(tmpDir);
      const zipPath = path.join(tmpDir, remote.version + '.zip');
      log('下載 v' + remote.version + '：' + remote.zipUrl);
      const bytes = cfg.downloadZip
        ? await cfg.downloadZip(remote.zipUrl, zipPath)
        : await downloadToFile(remote.zipUrl, zipPath);
      log('下載完成 ' + bytes + ' bytes，校驗 sha256…');
      const v = await verifySha256(zipPath, remote.sha256);
      if (!v.ok) {
        log('sha256 不符，拒絕升級 v' + remote.version + '（預期 ' + v.expected + '，實際 ' + v.actual + '），刪除 zip');
        try { fs.unlinkSync(zipPath); } catch (e) {}
        return { status: 'rejected-sha256', version: remote.version, expected: v.expected, actual: v.actual };
      }
      log('sha256 校驗通過');
      const staging = path.join(tmpDir, 'staging-' + remote.version + '-' + Date.now());
      const extracted = cfg.extractZip
        ? await cfg.extractZip(zipPath, staging, log)
        : await extractZip(zipPath, staging, log);
      if (!extracted) return { status: 'extract-failed', version: remote.version };
      const serverDir = findServerDir(staging);
      if (!serverDir) {
        log('zip 內找不到 server.js（根目錄/local-backend/<repo>/local-backend 都沒有），拒絕升級');
        return { status: 'invalid-zip', version: remote.version };
      }
      if (fs.existsSync(releaseDir)) fs.rmSync(releaseDir, { recursive: true, force: true });
      copyDirSync(serverDir, releaseDir); // COPY_EXCLUDE 擋 data.json/fb-profile/user_data
      writeJsonAtomic(path.join(releaseDir, '.watchdog-version.json'), {
        version: remote.version, versionCode: remote.versionCode,
        sha256: String(remote.sha256).toLowerCase(),
        installedAt: new Date(cfg.now()).toISOString(),
      });
      try { fs.rmSync(staging, { recursive: true, force: true }); fs.unlinkSync(zipPath); } catch (e) {}
      log('已解壓到 releases/' + remote.version);
    }
    // 切換前再查尾盤鎖
    lock = checkTailLock(userDataDir, cfg.now(), cfg.tailLockMs);
    if (lock.locked) {
      log(lock.reason + '，已暫存 releases/' + remote.version + ' 但延後切換（下次輪詢直接切換）');
      return { status: 'deferred-tail-lock', version: remote.version, lots: lock.lots };
    }
    // 切換 + 重啟 + 健康檢查，失敗回滾
    const old = Object.assign({}, state.current);
    log('切換 current：v' + old.version + ' → v' + remote.version + '，重啟 server…');
    await stopChild();
    state.current = {
      version: remote.version, versionCode: remote.versionCode,
      previousVersion: old.version, previousVersionCode: old.versionCode ?? null,
    };
    saveCurrent();
    const child = spawnServer(remote.version);
    const ok = await waitHealthy(child, cfg.healthTimeoutMs);
    if (state.stopping) return { status: 'stopping', version: remote.version };
    if (ok) {
      child._wasHealthy = true;
      state.healthy = true;
      state.crashTimes = [];
      log('升級成功：v' + old.version + ' → v' + remote.version + '，健康檢查通過');
      const selfUpdated = await maybeSelfUpdate(remote.version);
      return { status: 'upgraded', from: old.version, version: remote.version, selfUpdated };
    }
    log('新版 v' + remote.version + ' 健康檢查失敗（' + cfg.healthTimeoutMs + 'ms），自動回滾 v' + old.version);
    await stopChild();
    state.current = {
      version: old.version, versionCode: old.versionCode ?? null,
      previousVersion: old.previousVersion ?? null,
      previousVersionCode: old.previousVersionCode ?? null,
      lastFailedVersion: remote.version,
      lastFailedAt: new Date(cfg.now()).toISOString(),
    };
    saveCurrent();
    const backOk = await startCurrentWithRollback('升級失敗回滾');
    log(backOk ? '回滾完成，v' + old.version + ' 已恢復運行' : '回滾後 v' + old.version + ' 仍無法啟動，請看 watchdog.log 上方錯誤');
    return { status: 'rolled-back', from: old.version, version: remote.version, rollbackHealthy: backOk };
  }

  // ----- watchdog 自我更新 -----
  // 新版 release 內的 watchdog.js 若與 base 正在跑的不同：先寫 .new 再 rename
  // 覆蓋（Windows 上直接覆蓋執行中檔案可能失敗，rename 較穩），然後重啟自己。
  // 重啟後 hash 相同，不會無限迴圈。失敗只 log，不影響已升級成功的 server。
  async function maybeSelfUpdate(version) {
    if (!cfg.selfUpdate) return false;
    try {
      const src = path.join(releasesDir, version, 'watchdog.js');
      const dest = path.join(baseDir, 'watchdog.js');
      if (!fs.existsSync(src) || !fs.existsSync(dest)) return false;
      const [srcHash, destHash] = await Promise.all([sha256File(src), sha256File(dest)]);
      if (srcHash === destHash) return false;
      const tmp = dest + '.new';
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dest);
      log('watchdog 自我更新：v' + version + ' 的 watchdog.js 已覆蓋，準備重啟 watchdog');
      if (cfg.restartSelf) { await cfg.restartSelf(); return true; }
      // 預設：spawn 新 watchdog（detached）→ 停 server → 自己退出，新程序接手
      const child = spawn(process.execPath, [dest], {
        cwd: baseDir, detached: true, stdio: 'ignore',
        env: Object.assign({}, env, { WATCHDOG_SELF_RESTARTED: '1' }),
      });
      child.unref();
      state.stopping = true;
      for (const t of state.timers) { clearInterval(t); clearTimeout(t); }
      await stopChild();
      log('watchdog 自我更新完成，新程序 pid=' + child.pid + '，舊程序退出');
      process.exit(0);
    } catch (e) {
      log('watchdog 自我更新失敗（server 已升級成功，不受影響）: ' + e.message);
      return false;
    }
    return true;
  }

  // ----- flag 監看 -----
  function pollFlag() {
    if (state.stopping) return;
    if (!fs.existsSync(flagFile)) return;
    try { fs.unlinkSync(flagFile); } catch (e) {}
    log('收到 update-request.flag（手機觸發），立刻檢查更新');
    if (state.checking) { state.pendingFlagCheck = true; return; }
    checkForUpdate('flag');
  }

  async function start() {
    ensureDir(baseDir); ensureDir(releasesDir);
    migrateUserData();
    bootstrapIfNeeded();
    log('watchdog 啟動：base=' + baseDir + ' current=v' + (state.current && state.current.version) +
        ' previous=v' + (state.current && state.current.previousVersion) +
        ' poll=' + cfg.pollMs + 'ms healthTimeout=' + cfg.healthTimeoutMs + 'ms remote=' + cfg.remoteVersionUrl);
    const ok = await startCurrentWithRollback('watchdog 啟動');
    if (cfg.pollMs > 0) state.timers.push(setInterval(() => checkForUpdate('poll'), cfg.pollMs));
    if (cfg.flagPollMs > 0) state.timers.push(setInterval(pollFlag, cfg.flagPollMs));
    if (cfg.initialCheckMs > 0) {
      state.timers.push(setTimeout(() => checkForUpdate('initial'), cfg.initialCheckMs));
    }
    return ok;
  }
  async function stop() {
    state.stopping = true;
    for (const t of state.timers) { clearInterval(t); clearTimeout(t); }
    state.timers = [];
    await stopChild();
    log('watchdog 停止');
  }
  function getState() {
    return {
      current: state.current, healthy: state.healthy,
      childVersion: state.childVersion,
      childPid: state.child ? state.child.pid : null,
      checking: state.checking, lastCheck: state.lastCheck,
      baseDir, userDataDir, releasesDir, flagFile, logFile, port: cfg.port,
    };
  }
  return { start, stop, checkForUpdate, getState, log, _cfg: cfg };
}

if (require.main === module) {
  const wd = createWatchdog({ selfUpdate: true });
  const shutdown = async (sig) => { wd.log('收到 ' + sig + '，關閉中…'); await wd.stop(); process.exit(0); };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  wd.start().catch((e) => { wd.log('watchdog 啟動失敗: ' + (e && e.stack || e)); process.exit(1); });
}

module.exports = {
  createWatchdog, compareVersion, isNewer, verifySha256, sha256File,
  checkTailLock, isArmedLot, findServerDir, extractZip, cacheBustUrl, DEFAULT_REMOTE_VERSION_URL,
};
