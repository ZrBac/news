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
    assert(!requests.some(p => /\/(?:outings-data|housing-form|exchange-core)\.|\/data\/(?:local|housing|exchange|models|gaming|tech)\./.test(p)));
    assert(requests.includes("/data/reader.json"));
    assert(!requests.includes("/data/latest.json"));
    await page.locator('[data-filter="models"]').click();
    await page.waitForFunction(() => document.querySelector("#section-progress").hidden);
    assert(requests.some(p => p.startsWith("/data/models.")));
    assert(!requests.some(p => /^\/data\/(gaming|tech)\./.test(p)));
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
        if ((await Promise.all(["weekend","housing","exchange"].map(s => cache.match("/__section__/" + s)))).every(Boolean)) return true;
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
    const outingContext = await browser.newContext({serviceWorkers:"block"});
    const outingPage = await outingContext.newPage(), outingReads = [];
    outingPage.on("request", request => outingReads.push(new URL(request.url()).pathname));
    await outingPage.goto(base + "/#tonight");
    await outingPage.locator(".tonight-list h3").first().waitFor();
    assert(outingReads.some(p => p.includes("/data/tonight.")));
    assert(!outingReads.some(p => /reader\.json|\/data\/(?:weekend|local|library)\.|outings-data\./.test(p)));
    await outingPage.locator('#outing-nav a[href="#local"]').click();
    await outingPage.locator("#outing-recommendations h2, #outing-recommendations p").first().waitFor();
    assert(!outingReads.some(p => /\/data\/library\.|outings-data\./.test(p)));
    await outingPage.locator("#outing-library > summary").click();
    await outingPage.waitForFunction(() => window.NewsPlaces && document.querySelector("#outing-library-count").textContent.includes("地点"));
    assert(outingReads.some(p => p.includes("/data/library.")));
    await outingContext.close();
    // One slow dependency must neither serialize the remaining downloads nor
    // expose the listing filters before their event handlers are installed.
    const cold = await browser.newContext({serviceWorkers:"block"});
    const slow = await cold.newPage(), coldReads = [];
    slow.on("request", r => coldReads.push(new URL(r.url()).pathname));
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await slow.route(/\/housing-form\.[a-f0-9]{12}\.js$/, async route => { await gate; await route.continue(); });
    const upcoming = slow.waitForRequest(/\/home-finder\.[a-f0-9]{12}\.js$/, {timeout:10000});
    try {
      await slow.goto(base + "/#housing", {waitUntil:"domcontentloaded"});
      await upcoming;
      assert(!await slow.locator("#housing-market-panel > summary").isVisible());
    } finally { release(); }
    await slow.locator("#candidate-community").waitFor();
    assert(await slow.locator("#candidate-community").evaluate(() => !!window.homeCandidatesReady));
    await slow.evaluate(() => window.homeCandidatesReady);
    assert(coldReads.includes("/data/home-candidates.json"));
    assert(!coldReads.some(p => p === "/data/reader.json" || /\/data\/housing\.[a-f0-9]/.test(p)), "closed market needs only the listings");
    await slow.locator("#housing-market-panel > summary").click();
    await slow.locator(".price-card").first().waitFor();
    assert.equal(coldReads.filter(p => /\/data\/housing\.[a-f0-9]/.test(p)).length,1);
    assert(!coldReads.includes("/data/reader.json"));
    await cold.close();
    const fx = await browser.newContext({serviceWorkers:"block"});
    const fxPage = await fx.newPage(), fxReads = [];
    fxPage.on("request", r => fxReads.push(new URL(r.url()).pathname));
    await fxPage.goto(base + "/#exchange");
    await fxPage.locator(".fx-value").waitFor();
    assert.deepEqual(fxReads.filter(p => p.startsWith("/data/")).sort(),
      ["/data/status.json",fxReads.find(p => /\/data\/exchange\.[a-f0-9]/.test(p))].sort());
    await fxPage.locator("#sources-trigger").click();
    await fxPage.locator("#dialog-content a[href]").first().waitFor();
    assert(fxReads.includes("/data/reader.json"), "source information is available on demand");
    await fx.close();
    console.log("Section loading passed: news-only first visit, deep links, folded market, offline sections and older saved rates.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
