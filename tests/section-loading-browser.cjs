const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const base = process.env.NEWS_BASE_URL;

(async () => {
  const browser = await chromium.launch({args:["--no-sandbox"]});
  try {
    const context = await browser.newContext({viewport:{width:390,height:844}});
    const page = await context.newPage();
    const errors = [], requests = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => requests.push(new URL(request.url()).pathname));
    await page.goto(base);
    await page.evaluate(() => window.newsInitialLoad);
    await page.locator("#articles .article").first().waitFor();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert(!requests.some(p => /\/(?:outings-data|housing-form|exchange-core)\.|\/data\/(?:local|housing|exchange)\./.test(p)));
    assert(requests.includes("/data/reader.json"));
    assert(!requests.includes("/data/latest.json"));
    await page.locator('[data-filter="housing"]').click();
    await page.locator("#candidate-community").waitFor();
    await page.evaluate(() => window.homeCandidatesReady);
    assert(!await page.locator(".price-card").first().isVisible());
    assert(await page.locator("#housing-market-panel > summary").isVisible());
    await page.goto(base + "/#exchange");
    await page.locator("#exchange-rates").waitFor();
    await page.goto(base + "/#local");
    await page.locator("#outing-recommendations").waitFor();
    await page.waitForFunction(async () => {
      const names = await caches.keys();
      for (const name of names) {
        const cache = await caches.open(name);
        if ((await Promise.all(["local","housing","exchange"].map(s => cache.match("/__section__/" + s)))).every(Boolean)) return true;
      }
      return false;
    });
    await context.setOffline(true);
    await page.reload();
    await page.locator("#outing-recommendations").waitFor();
    assert(await page.locator("#outing-adjust").isVisible());
    await page.goto(base + "/#exchange");
    await page.locator("#exchange-rates").waitFor();
    assert.match(await page.locator("#exchange-rates").innerText(), /人民币/);
    await page.goto(base + "/#housing");
    await page.locator("#candidate-community").waitFor();
    await page.evaluate(() => window.homeCandidatesReady);
    assert(await page.locator(".candidate-card").count() > 0);
    // A news edition read online can refer to a new section that this phone
    // has never opened. Offline navigation should still find the previous one.
    await page.evaluate(() => {
      const key = "news-section-data:exchange";
      const saved = JSON.parse(localStorage.getItem(key));
      saved.path = "/data/exchange.1111111111111111.json";
      localStorage.setItem(key,JSON.stringify(saved));
    });
    await page.goto(base + "/#exchange");
    await page.reload();
    await page.locator("#exchange-rates").waitFor();
    assert.match(await page.locator("#section-progress").innerText(), /上次打开/);
    assert.deepEqual(errors, []);
    console.log("Section loading passed: news-only first visit, deep links, folded market, offline sections and older saved rates.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
