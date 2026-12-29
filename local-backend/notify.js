// 推播：Telegram / Discord，設定存 user_data/notify.json（不進 repo）
// 格式: {"telegram":{"botToken":"...","chatId":"..."},"discord":{"webhookUrl":"https://discord.com/api/webhooks/..."}}
// 4類事件: outbid 被超車 / bid 已出價 / result 結標得失 / alert 斷線熔斷告警
const fs=require('fs'),path=require('path'),https=require('https');
function loadConfig(userDataDir){
  try{return JSON.parse(fs.readFileSync(path.join(userDataDir,'notify.json'),'utf8'))}catch(e){return{}}}
function postJson(url,obj){return new Promise((resolve)=>{
  try{const u=new URL(url);const data=JSON.stringify(obj);
    const req=https.request({hostname:u.hostname,path:u.pathname+u.search,method:'POST',
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)},timeout:8000},
      res=>{res.resume();resolve({ok:res.statusCode<300,status:res.statusCode})});
    req.on('error',e=>resolve({ok:false,error:e.message}));
    req.on('timeout',()=>{req.destroy();resolve({ok:false,error:'timeout'})});
    req.end(data);
  }catch(e){resolve({ok:false,error:e.message})}});}
const ICONS={outbid:'⚠️',bid:'🎯',result:'🏁',alert:'🚨'};
async function notify(userDataDir,type,title,body,postFn=postJson){
  const cfg=loadConfig(userDataDir);const text=`${ICONS[type]||'🔔'} ${title}\n${body}`;
  const results=[];
  if(cfg.telegram&&cfg.telegram.botToken&&cfg.telegram.chatId)
    results.push({channel:'telegram',...(await postFn(
      `https://api.telegram.org/bot${cfg.telegram.botToken}/sendMessage`,
      {chat_id:cfg.telegram.chatId,text}))});
  if(cfg.discord&&cfg.discord.webhookUrl)
    results.push({channel:'discord',...(await postFn(cfg.discord.webhookUrl,{content:text}))});
  if(!results.length)return{ok:false,configured:false,reason:'未設定推播（user_data/notify.json）',results};
  return{ok:results.some(r=>r.ok),configured:true,results};
}
module.exports={notify,loadConfig,postJson,ICONS};
