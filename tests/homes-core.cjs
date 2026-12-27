const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../news/assets/homes-core.js");
test("Candidate requirements include 110 square metres but exclude two rooms and unknowns", () => {
  for (const example of require("./fixtures/home-requirements.json"))
    assert.equal(H.candidateFits(example), example.fits, example.label);
});
test("Watch matching separates phases, preferred sizes and room counts", () => {
  const groups = require("../news/home-watchlist.json").communities;
  assert.equal(groups.filter(c => c.tier === "primary").length, 23);
  assert.equal(groups.filter(c => c.tier === "comparison").length, 16);
  const item = {kind: "resale", name: "金地自在城·鹭影轩", areas: [121.1,121.1], layout: "3室2厅"};
  const q = H.watchCommunity(item, groups);
  assert.equal(q.id, "luyingxuan");
  assert.equal(q.order, 3);
  assert(H.watchTarget(item,q));
  assert.equal(H.watchTarget({...item,areas:[119.2,119.2]},q),null);
  assert.equal(H.watchTarget({...item,layout:"3室2厅1卫"},q),null);
  assert.equal(H.watchTarget({...item,title:"低楼层 共26层"},q), null);
  assert.equal(H.watchTarget({...item,title:"总高 17 层"},q), null);
  assert(H.watchTarget({...item,title:"低／18层"},q));
  assert.equal(H.buildingFloors({title:"住 11 楼，视野好"}), null);
  assert.equal(H.watchCommunity({...item,name:"金地自在城求学里",title:"近鹭影轩"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"紫璋台公寓"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"其他楼盘",title:"靠近紫郡东苑"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"协安紫郡",title:"近紫郡东苑"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"金地自在城境水岸"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"协安紫郡",title:"紫郡西苑大三房"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"紫郡西苑",title:"近紫郡东苑"},groups),null);
  assert.equal(H.watchCommunity({...item,name:"协安紫郡",title:"紫郡东苑大三房"},groups).id,"zijundongyuan");
  assert.equal(H.candidateFits({...item,name:"万科融信西雅图",areas:[108,108]}),false);
});

test("Split sizes, low-rise blocks and individual sold examples stay distinct", () => {
  const data = require("../news/home-watchlist.json");
  const groups = data.communities;
  const row = {kind:"resale", name:"融创金成未来海", layout:"4室2厅2卫", areas:[128.55,128.55]};
  const project = H.watchCommunity(row, groups);
  assert(H.watchTarget(row, project));
  assert(H.watchTarget({...row,areas:[138.12,138.12]}, project));
  assert.equal(H.watchTarget({...row,areas:[133,133]}, project), null);
  assert.equal(H.watchTarget({...row,layout:"3室2厅2卫"}, project), null);
  assert.equal(H.watchTarget({...row,title:"复式"}, project), null);
  const garden = H.watchCommunity({...row, name:"绿都云和湖"}, groups);
  assert(H.watchTarget({...row,title:"总高7层"}, garden));
  assert(H.watchTarget({...row,title:"电梯洋房"}, garden));
  assert.equal(H.watchTarget({...row,name:"绿都云和湖"}, garden), null);
  assert.equal(H.watchTarget({...row,title:"共33层 一梯一户"}, garden),null);
  assert.equal(H.watchTarget({...row,title:"普通高层"}, garden),null);
  assert.equal(H.watchCommunity({...row,name:"富力西溪悦居溪区"},groups),null);
  assert.equal(H.watchCommunity({...row,name:"中海紫藤苑",title:"北区"},groups),null);
  assert.equal(H.watchCommunity({...row,name:"翡翠城"},groups),null);
  assert.equal(H.watchCommunity({...row,name:"翡翠城梧桐郡"},groups).id, "feicuicheng4");
  assert.equal(data.otherProjects.length, 16);
  const samples = [...groups,...data.otherProjects].flatMap(c => c.samples);
  assert.equal(samples.length, 43);
  assert.equal(samples.filter(s => s.total === null).length, 2);
  assert.deepEqual(groups[0].samples.map(s => s.total), [373,340]);
  assert(groups.find(c => c.id === "luyingxuan").samples.find(s => s.area === 148.06).other);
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

test("Listing comparisons keep different floors and layouts apart", () => {
  const unit = {kind:"resale",id:"1",layout:"3室2厅2卫",areas:[125,125],name:"小区",orientation:"南",floorBand:"高层",total:300,priceBasis:"listing",firstTotal:325};
  assert.equal(H.listingKey(unit),H.listingKey({...unit,id:"2"}));
  assert.notEqual(H.listingKey(unit),H.listingKey({...unit,floorBand:"低层"}));
  const samples = [ {area:125,total:312,layout:"三房两卫"}, {area:125,total:335,layout:"四房两卫"}, {area:128,total:311,layout:"三房两卫"} ];
  assert.deepEqual(H.comparable(unit,{samples}),[samples[0]]);
  assert.equal(H.priceTrace(unit).drop,25);
});
test("since-visit changes exclude stale records and old prices", () => {
  const after = Date.parse("2026-12-25T12:00:00Z"), now = after + 86400000;
  const at = new Date(now).toISOString();
  const row = {priceBasis:"listing", firstSeen:"2026-12-01", reappearedAt:at,
    history:[{at, changes:{total:{from:350,to:340}}}]};
  assert.deepEqual(H.changesSince(row, after, now), ["重新出现", "降价"]);
  assert.deepEqual(H.changesSince({...row,stale:true}, after, now), []);
  assert.deepEqual(H.changesSince(row, now, now), []);
  assert.deepEqual(H.changesSince(row, 0, now), []);
});
