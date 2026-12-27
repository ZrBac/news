const { test } = require("node:test");
const assert = require("node:assert/strict");
global.window = {};
require("../news/assets/editorial.js");
require("../news/assets/brief.js");
const dayOf = stamp => new Date(+new Date(stamp) + 8*3600000).toISOString().slice(0,10);
const today = dayOf(Date.now()), yesterday = dayOf(Date.now()-86400000);
const article = (id, fields = {}) => ({id, title:"公告"+id, category:"tech", sourceId:id,
  publishedAt:today+"T10:00:00+08:00", ...fields});
function select(articles, past=[]) {
  return window.NewsBrief(articles, {dayOf, trendScore:()=>0, sourceFor:a=>({name:a.sourceId}),
    state:{date:today,data:{briefArticles:past}}});
}
test("reprints from one outlet cannot crowd out other available publishers", () => {
  const direct = Array.from({length:9}, (_,i)=>article("d"+i,{sourceId:"甲媒体"}));
  const mirror = article("m",{sourceId:"hot-discovery",title:"补充报道 - 甲媒体"});
  const alternatives = Array.from({length:8}, (_,i)=>article("u"+i,{category:"finance"}));
  const result = select([mirror,...direct,...alternatives]);
  assert.equal(result.length,10);
  assert.equal(result.filter(a=>a.category==="tech").length,2);
  assert.equal(select(direct).length,9, "small feeds still get useful choices");
});
test("a changed headline alone cannot revive yesterday's summary", () => {
  const editorial = {eventId:"event-"+"a".repeat(24), summary:"同一份公告和昨日安排一致",updatedAt:today};
  const past = article("old",{editorial,publishedAt:yesterday+"T20:00:00+08:00"});
  const repeat = article("reprint",{editorial});
  const ad = article("ad",{title:"品牌焕新携手共创"});
  const alternatives = Array.from({length:10},(_,i)=>article(String(i)));
  assert(select([ad,repeat,...alternatives],[past]).every(a=>a.id!=="ad" && a.id!=="reprint"));
  const advance = article("new",{editorial:{...editorial,summary:"调整后的时间现已公布"}});
  assert(select([advance],[past])[0].followUp);
  assert.equal(select([{...ad,briefPriority:3}])[0].id, "ad");
});
