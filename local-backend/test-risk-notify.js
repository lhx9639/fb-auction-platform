const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const risk=require('./risk'),{notify}=require('./notify');
// 熔斷
assert.strictEqual(risk.detectJump(100,200,100).breaker,false,'正常加價不熔斷');
assert.strictEqual(risk.detectJump(100,5000,100).breaker,true,'跳49倍熔斷');
assert.strictEqual(risk.detectJump(1000,3500,100).breaker,true,'跳>20標且>3倍熔斷');
assert.strictEqual(risk.detectJump(null,5000,100).breaker,false,'首價不熔斷');
assert.strictEqual(risk.detectJump(5000,100,100).breaker,false,'降價不熔斷');
console.log('PASS 熔斷 正常/異常跳價/首價/降價');
// 防重送持久鎖
const lot={id:7};assert.strictEqual(risk.alreadySent(lot,1600),false);
risk.markSent(lot,1600);assert.strictEqual(risk.alreadySent(lot,1600),true,'同樓同額擋重送');
assert.strictEqual(risk.alreadySent(lot,1700),false,'不同額可送');
const revived=JSON.parse(JSON.stringify(lot));
assert.strictEqual(risk.alreadySent(revived,1600),true,'重啟後鎖仍在');
console.log('PASS 防重送鎖 同額擋/異額放/重啟保留');
// jitter 範圍
for(let i=0;i<200;i++){const j=risk.jitterMs(5000);assert.ok(j>=4000&&j<=6000,'jitter ±20% '+j);
  const f=risk.followJitterMs();assert.ok(f>=0&&f<=2000);}
console.log('PASS jitter 同步±20% 跟喊0~2s');
// 推播 4類事件（mock postFn，不真發）
(async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notify-'));
  let r=await notify(dir,'alert','t','b');assert.strictEqual(r.configured,false,'未設定誠實回報');
  fs.writeFileSync(path.join(dir,'notify.json'),JSON.stringify({
    telegram:{botToken:'TESTTOKEN',chatId:'123'},discord:{webhookUrl:'https://discord.com/api/webhooks/x/y'}}));
  const sent=[];
  const mock=async(url,obj)=>{sent.push({url,obj});return{ok:true,status:200}};
  for(const type of['outbid','bid','result','alert']){
    r=await notify(dir,type,'標題','內容',mock);assert.strictEqual(r.ok,true,type);}
  assert.strictEqual(sent.length,8,'4類×2通道=8');
  assert.ok(sent[0].url.includes('api.telegram.org')&&sent[1].url.includes('discord.com'));
  assert.ok(sent.every(s=>JSON.stringify(s.obj).includes('標題')));
  console.log('PASS 推播 4類事件×Telegram/Discord mock送達，未設定誠實回報');
  console.log('ALL PASS test-risk-notify');
})().catch(e=>{console.error(e);process.exit(1)});
