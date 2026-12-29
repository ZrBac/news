const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const base = process.env.NEWS_BASE_URL || "http://127.0.0.1:8765";
(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ ...devices["iPhone 13"] });
    await context.addInitScript(require("./legacy-safari.cjs"));
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const now = new Date().toISOString();
    const row = (id, name, area, total, layout = "3室2厅") => ({id, name, kind: "resale", district: "西湖", region: "三墩",
      areas: [area,area], layout, total, priceBasis: "listing", source: "test", url: "https://m.fang.com/esf/hz/3_123.html",
      checkedAt: now, firstSeen: now, history: [], status: "平台挂牌"});
    const packet = {schema:1,updatedAt:now,coverage:"测试范围",sources:[{id:"test",name:"测试来源",url:"https://m.fang.com/",ok:true,checkedAt:now}],items:[
      row("q-other","金地自在城求学里",119.2,310),
      row("q","金地自在城求学里",124.84,330),
      row("q-second","金地自在城·求学里",124.84,320),
      {...row("lu","金地自在城鹭影轩",121.1,335),stale:true},
      row("zi","紫璋台公寓",125.58,320,"4室2厅2卫"),
      row("dong","紫郡东苑",139.9,350),
      row("dong2","协安紫郡东苑",139.15,330),
      row("dong-other","紫郡东苑",120,310),
      {...row("bao","宝嘉誉府",120.34,325,"4室2厅3卫"),title:"中楼层 共19层"},
      {...row("bao-too-high","宝嘉誉府",120.34,300,"4室2厅3卫"),title:"总高26层"},
      row("bao-layout","宝嘉誉府",120.34,305,"3室2厅2卫"),
      row("excluded","合景映月台",119,305),
      row("big","岚荷芸府",123.98,425,"4室2厅2卫"),
      row("zi-large","建发金辉紫璋台",139.74,380,"4室2厅"),
      row("comparison","中海西溪华府",116.53,458),
      row("old-small","万科融信西雅图",108,300),
      row("west","协安紫郡",139.9,350),
    ]};
    packet.items.find(c=>c.id==="dong2").history = [{at:now,changes:{total:{from:340,to:330}}}];
    packet.items.find(c=>c.id==="west").title="紫郡西苑大三房";
    packet.sources.push({id:"new-xihu",name:"其他新房来源",url:"https://hz.newhouse.fang.com/",ok:false});
    packet.watchTrends = {zijundongyuan: [[now.slice(0,10), [330,350], 2, 1]]};
    packet.targetTrends = {zijundongyuan:[[now.slice(0,10), [330], 1, 1]]};
    packet.iwTargetTrends = {zijundongyuan:[[now.slice(0,10), [355], 1, 0]]};
    await page.route("**/data/home-candidates.json", r=>r.fulfill({json:packet}));
    await page.goto(base+"/homes/");
    await page.evaluate(()=>window.homeCandidatesReady);
    assert.equal(await page.inputValue("#candidate-community"),"priority");
    assert.equal(await page.inputValue("#candidate-budget"),"400");
    assert.match(await page.locator("#candidate-summary").innerText(),/23 个关注小区.*3 个有结果.*4 条挂牌/);
    assert.doesNotMatch(await page.locator("#candidate-message").innerText(),/来源未更新|部分更新/);
    assert.deepEqual(await page.locator(".candidate-card").evaluateAll(cards=>cards.map(c=>c.dataset.candidate)),["dong2","dong","bao","lu"]);
    const groups = page.locator(".candidate-group"), first = groups.first();
    assert.equal(await groups.count(),12);
    assert.equal(await page.locator(".candidate-card:visible").count(),0);
    assert.match(await first.locator(":scope > summary").innerText(),/2 套 · 挂牌 330–350 万/);
    assert.match(await page.locator("#candidate-changes button").first().innerText(),/紫郡东苑.*挂牌降 10 万/);
    await page.locator("#candidate-changes [data-change-id=dong2]").click();
    assert(await page.locator("[data-candidate=dong2] .candidate-details").evaluate(el=>el.open));
    assert.equal(await page.locator(".candidate-card:visible").count(),2);
    assert.match(await page.locator('[data-candidate="dong2"] .home-price').innerText(), /330/);
    assert.match(await page.locator('[data-candidate="dong2"]').innerText(), /总高待核.*卫生间数量未披露/);
    const track = page.locator('.candidate-card [data-track="dong2"]');
    await track.click();
    assert.equal(await track.getAttribute("aria-pressed"), "true");
    await page.locator('#tracked-homes > summary').click();
    assert.match(await page.locator('#tracked-homes').innerText(), /降 10 万/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('news-tracked-homes-v1'))[0][0]), 'dong2');
    await page.locator('#tracked-homes [data-track]').click();
    assert(await page.locator('#tracked-homes').isHidden());
    const goal = page.locator('[data-goal="dong2"]');
    await goal.fill("310");
    await goal.press("Tab");
    await page.locator('[data-compare="dong2"]').click();
    await page.locator('[data-compare="dong"]').click();
    await page.locator('#candidate-compare summary').click();
    assert.match(await page.locator("#candidate-compare table").innerText(), /310 万 · 挂牌高 20 万/);
    await page.locator('[data-remove="dong2"]').click();
    await page.locator('[data-remove="dong"]').click();
    assert(await page.locator("#candidate-compare").isHidden());
    const trends = await first.locator(".watch-trend summary").allInnerTexts();
    assert.match(trends[0], /目标户型 · 房天下.*中位数 330 万/);
    assert.match(trends[1], /目标户型 · 我爱我家.*中位数 355 万/);
    assert.match(trends[2], /同面积段.*中位数 340 万.*记录 1 天/);
    await first.locator(".watch-trend summary").last().click();
    assert.match(await first.locator(".watch-trend").last().innerText(), /新收录 2 套 · 降价 1 次/);
    await first.locator(".watch-params summary").click();
    assert.match(await first.locator(".watch-params").innerText(),/2016年首次集中交付/);
    await first.locator(".watch-samples summary").click();
    assert.match(await first.locator(".watch-samples").innerText(),/139.15㎡ · 373 万/);
    assert.doesNotMatch(await first.locator(".watch-samples").innerText(),/392 万/);
    await page.locator("#candidate-more").click();
    assert.equal(await groups.count(),23);
    await page.locator("#candidate-listed").check();
    assert.equal(await groups.count(),3);
    await page.locator("#candidate-listed").uncheck();
    await page.locator(".home-watch-reference > summary").click();
    assert.match(await page.locator("#candidate-watch-reference").innerText(), /金地自在城求学里/);
    assert.match(await page.locator("#candidate-watch-reference").innerText(), /建发金辉紫璋台/);
    assert.equal(await page.locator("#candidate-watch-reference .watch-community").count(),16);
    await page.selectOption("#candidate-community","xixixiaohai");
    await first.locator(".watch-samples summary").click();
    assert.match(await first.locator(".watch-samples").innerText(), /金额未披露/);
    assert.doesNotMatch(await first.locator(".watch-samples").innerText(), /· 0 万/);
    await page.selectOption("#candidate-community","lanheyunfu");
    assert.match(await page.locator(".candidate-group > summary").innerText(), /暂无上限内挂牌/);
    await page.fill("#candidate-budget", "450");
    await page.waitForFunction(() => document.querySelectorAll(".candidate-card").length === 1);
    assert.equal(await page.locator(".candidate-card").count(),1);
    await page.fill("#candidate-budget", "400");
    await page.selectOption("#candidate-community","comparison");
    assert.equal(await page.inputValue("#candidate-scope"),"all");
    assert.equal(await page.locator(".candidate-card").count(),1);
    assert.equal(await page.inputValue("#candidate-budget"),"");
    await groups.filter({has:page.locator(".candidate-card")}).locator(":scope > summary").click();
    assert.match(await page.locator(".candidate-card").innerText(), /458/);
    await page.selectOption("#candidate-community","luyingxuan");
    assert.equal(await page.locator(".candidate-card").count(),1);
    assert.match(await page.locator(".candidate-card h3").innerText(), /鹭影轩/);
    assert.match(await page.locator(".candidate-group > summary").innerText(), /上次记录.*335 万/);
    assert.match(await page.locator(".candidate-card").innerText(), /来源未更新，上次记录于/);
    assert.equal(await page.locator("#candidate-changes button").count(),0);
    await page.selectOption("#candidate-community","all");
    assert.match(await page.locator("#candidate-message").innerText(),/部分列表未更新/);
    assert.match(await page.locator("#candidate-issues").textContent(), /1 个列表未完整更新/);
    assert.equal(await page.locator('[data-candidate="old-small"],[data-candidate="excluded"]').count(),0);
    assert.equal(await page.locator('[data-candidate="dong-other"]').count(),1);
    await page.selectOption("#candidate-community","priority");
    for(const width of [320,390,768,1440]) {
      await page.setViewportSize({width,height:844});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"no overflow at "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator(".home-watch-reference > summary").click();
    await page.screenshot({path:"/tmp/home-watch-mobile.png",fullPage:true});
    // One interruption can affect 30 lists for just 23 communities.
    const check = await browser.newPage({...devices["iPhone 13"], serviceWorkers:"block"});
    const ids = await page.evaluate(() => (window.HomeWatchlist || JSON.parse(document.querySelector("#home-watchlist").textContent))
      .communities.filter(g=>g.tier==="primary").map(g=>g.id));
    const previous = new Date(Date.now()-86400000).toISOString();
    const failed = (id,name,errorType) => ({id,name,ok:false,url:"https://m.fang.com/",checkedAt:previous,
      pages:[{ok:false,errorType}]});
    const report = {schema:1,updatedAt:now,coverage:"范围",sources:[
      ...ids.map((id,i)=>failed("resale-watch-"+id, "房天下 · "+id, i < 4 ? "URLError" : "HostSkipped")),
      ...ids.slice(0,7).map(id=>failed("resale-iw-"+id,"我爱我家 · "+id,"HTTPError"))],
      items:[{...row("last","紫郡东苑",139,350),stale:true,checkedAt:previous,source:"resale-watch-zijundongyuan"}]};
    await check.route("**/data/home-candidates.json",r=>r.fulfill({json:report}));
    await check.goto(base+"/homes/");
    await check.evaluate(()=>window.homeCandidatesReady);
    const headline = check.locator("#candidate-message"), issues = check.locator("#candidate-issues");
    assert.match(await headline.innerText(), /今日未能更新，暂显示上次房源/);
    assert.doesNotMatch(await headline.innerText(),/30 个|19 个|近 7 天/);
    assert.equal(await issues.locator("div").isVisible(),false);
    await issues.locator("summary").click();
    assert.match(await issues.innerText(), /23 个小区中，0 个/);
    assert.match(await issues.innerText(), /30 个列表未完整更新，.*19 个因同站连续连接失败跳过/);
    assert.match(await issues.innerText(), /近 7 天变化暂不统计/);
    assert.equal(await check.locator("#candidate-changes").isVisible(),false);
    for(const s of report.sources.slice(0,23)) Object.assign(s,{ok:true,checkedAt:now,pages:[]});
    Object.assign(report.items[0],{stale:false,checkedAt:now});
    await check.evaluate(()=>document.querySelector("#candidate-refresh").click());
    await check.waitForFunction(()=>document.querySelector("#candidate-issues").textContent.includes("23 个已核对"));
    assert.doesNotMatch(await headline.innerText(),/未能更新|未更新|上次房源/);
    assert.match(await issues.innerText(),/7 个列表未完整更新/);
    assert.match(await issues.innerText(),/部分平台未更新/);
    await check.close();
    await page.evaluate(()=>navigator.serviceWorker.ready);
    await page.waitForFunction(()=>document.querySelector("#offline-status").dataset.state==="ready");
    await page.unroute("**/data/home-candidates.json");
    await context.setOffline(true);
    await page.reload({waitUntil:"domcontentloaded"});
    await page.evaluate(()=>window.homeCandidatesReady);
    assert.equal(await page.locator(".candidate-card").count(),4);
    await first.locator(":scope > summary").click();
    await first.locator(".watch-samples summary").click();
    assert.match(await first.locator(".watch-samples").innerText(),/139.15㎡ · 373 万/);
    assert.deepEqual(errors,[]);
    console.log("PASS: focused communities, target-area ordering, separate reference prices, comparison listings above budget, old small-flat exclusion, mobile and offline.");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
