const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../news/assets/homes-core.js");
test("Candidate requirements include 110 square metres but exclude two rooms and unknowns", () => {
  for (const example of require("./fixtures/home-requirements.json"))
    assert.equal(H.candidateFits(example), example.fits, example.label);
});
test("Watch matching separates phases, preferred sizes and room counts", () => {
  const groups = require("../news/home-watchlist.json").communities;
  const item = {kind: "resale", name: "金地自在城·求学里", areas: [124.84,124.84], layout: "3室2厅"};
  const q = H.watchCommunity(item, groups);
  assert.equal(q.id, "qiuxueli");
  assert.equal(H.watchTarget(item,q).order,1);
  assert.equal(H.watchTarget({...item,areas:[119.2,119.2]},q),null);
  assert.equal(H.watchTarget({...item,layout:"3室2厅1卫"},q),null);
  assert.equal(H.watchCommunity({...item,name:"金地自在城境水岸"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"协安紫郡",title:"紫郡西苑大三房"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"紫郡西苑",title:"近紫郡东苑"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"协安紫郡",title:"紫郡东苑大三房"},groups).id,"zijundongyuan");
  assert.equal(H.candidateFits({...item,name:"万科融信西雅图",areas:[108,108]}),false);
});

test("Recent listing changes distinguish asking prices from project references", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const item = {priceBasis:"listing", total:310, firstSeen:"2026-11-28T00:00:00Z",
    history:[{at:"2026-11-29T08:00:00Z", changes:{total:{from:320,to:310}}}]};
  assert.match(H.recentChange(item, now).label, /挂牌降 10 万/);
  const laterStatus = {at:"2026-11-30T01:00:00Z",changes:{status:{from:"上架",to:"在售"}}};
  assert.match(H.recentChange({...item,history:[...item.history,laterStatus]},now).label,/挂牌降 10 万/);
  assert.equal(H.recentChange({...item,priceBasis:"project"}, now).label, "来源信息有变化");
  assert.equal(H.recentChange({...item,total:320}, now).label, "来源信息有变化");
  assert.equal(H.recentChange({...item,history:[]}, now).label, "新收录");
  assert.equal(H.recentChange({...item,stale:true}, now), null);
  assert.equal(H.recentChange(item, now + 8 * 86400000), null);
});
