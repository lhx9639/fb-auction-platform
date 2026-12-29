// 風控：異常跳價熔斷 + 防重送鎖 + jitter（純函式可測）
function detectJump(prevPrice,newPrice,increment){
  if(prevPrice==null||newPrice==null||newPrice<=prevPrice)return{breaker:false};
  const jump=newPrice-prevPrice, inc=increment||100;
  // 熔斷條件：單次跳 >20標增額 且 >3倍現價（防誤讀/灌價/解析錯誤）
  if(jump>inc*20&&newPrice>prevPrice*3)
    return{breaker:true,reason:`異常跳價 ${prevPrice}→${newPrice}（跳${jump}，>${inc*20}且>3倍）已熔斷停喊，請人工確認`};
  if(jump>inc*50)return{breaker:true,reason:`異常跳價 ${prevPrice}→${newPrice}（跳${jump}，>50標）已熔斷停喊，請人工確認`};
  return{breaker:false};
}
function bidKey(lotId,amount){return lotId+':'+amount;}
// 防重送：持久鎖存 db（lot.sentBids[]），重啟不重送同樓同額
function alreadySent(lot,amount){return Array.isArray(lot.sentBids)&&lot.sentBids.includes(bidKey(lot.id,amount));}
function markSent(lot,amount){lot.sentBids=lot.sentBids||[];const k=bidKey(lot.id,amount);
  if(!lot.sentBids.includes(k))lot.sentBids.push(k);lot.sentBids=lot.sentBids.slice(-50);}
// jitter：同步間隔 ±20%、跟喊延遲 0~2秒，避免固定節奏被風控盯上
function jitterMs(base,rand=Math.random){return Math.round(base*(0.8+rand()*0.4));}
function followJitterMs(rand=Math.random){return Math.round(rand()*2000);}
module.exports={detectJump,bidKey,alreadySent,markSent,jitterMs,followJitterMs};
