const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const base = process.env.NEWS_BASE_URL;

(async () => {
  const browser = await chromium.launch({args:["--no-sandbox"]});
  try {
    const context = await browser.newContext({...devices["iPhone 13"], serviceWorkers:"block"});
    await context.addInitScript(require("./legacy-safari.cjs"));
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const data = await (await page.request.get(base + "/data/latest.json")).json();
    const source = data.sources.find(s => s.category === "general");
    const date = "2026-11-01";
    data.articles = Array.from({length:36}, (_, i) => ({id:"story-"+i, category:"general",
      title:"杭州社区新闻第" + i + "期", excerpt:"本期内容 " + i, sourceId:source.id,
      publishedAt:date+"T04:00:00Z", url:"https://example.com/news/"+i}));
    delete data.archive;
    await context.route("**/data/reader.json*", r => r.fulfill({json:data}));
    await context.route("**/api/outings/**", r => r.fulfill({json:{schema:1,records:[],settings:{}}}));
    await page.goto(base + "/guide/");
    await page.goto(base + "/#all");
    await page.locator("#articles .article").first().waitFor();
    await page.fill("#search", "杭州");
    await require("./open-news-filters.cjs")(page);
    await page.selectOption("#source-filter", source.id);
    await page.click("#date-trigger");
    await page.fill("#date-filter", date);
    await page.locator("#load-more").click();
    const row = page.locator('[data-article-id="story-18"]');
    await row.evaluate(el => {document.documentElement.style.scrollBehavior="auto"; el.scrollIntoView();});
    const offset = await row.evaluate(el => el.getBoundingClientRect().top);
    assert(await page.evaluate(() => scrollY > 500));
    // Activate the header without the automation scrolling the news list back to the top.
    await page.locator('[data-view="local"]').evaluate(el => el.click());
    await page.locator("#outing-recommendations").waitFor();
    await page.locator('[data-outing-mode="tonight"]').click();
    await page.goBack();
    await page.waitForFunction(() => location.hash === "#local" && !document.querySelector("#outing-recommendations").hidden);
    await page.goBack();
    await page.waitForFunction(offset => {
      const row = document.querySelector('[data-article-id="story-18"]');
      return row && Math.abs(row.getBoundingClientRect().top - offset) < 4;
    }, offset);
    assert(!await page.locator("#outing-library-updates").isVisible());
    assert.equal(await page.inputValue("#search"), "杭州");
    assert.equal(await page.inputValue("#source-filter"), source.id);
    assert.equal(await page.inputValue("#date-filter"), date);
    assert.equal(await page.locator("#articles .article").count(),24);
    await page.locator('[data-filter="exchange"]').click();
    await page.locator(".fx-value").waitFor();
    await page.goBack();
    await page.waitForFunction(() => location.hash === "#all" && document.querySelector("#search").value === "杭州");
    await page.goForward();
    await page.waitForFunction(() => location.hash === "#exchange" && !document.querySelector("#exchange-rates").hidden);
    await page.goBack();
    await page.goto(base + "/guide/");
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("#articles .article") && document.querySelector("#date-filter").value === "2026-11-01");
    assert.equal(await page.inputValue("#source-filter"),source.id);
    assert.equal(await page.locator("#articles .article").count(),24);
    assert.deepEqual(errors,[]);
    await context.close();
    console.log("Mobile history preserves filters, loaded articles and reading position across tools, outings and documents.");
  } finally { await browser.close(); }
})().catch(e => {console.error(e); process.exitCode=1;});
