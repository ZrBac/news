const { chromium, devices } = require(
  process.env.PLAYWRIGHT_MODULE || "playwright",
);
const assert = require("node:assert/strict");
const base = process.env.NEWS_BASE_URL || "http://127.0.0.1:8765";
(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ ...devices["iPhone 13"] });
    await context.addInitScript(require("./legacy-safari.cjs"));
    const page = await context.newPage();
    const errors = [],
      archives = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().includes("/data/archive/")) archives.push(r.url());
    });
    await page.goto(base + "/#housing-market");
    await page.evaluate(() => window.newsInitialLoad);
    await page.locator(".price-card").first().waitFor();
    assert.equal(await page.locator("#section-title").innerText(), "杭州房价");
    assert.equal(
      await page.locator(".filter-tabs [data-filter]").last().innerText(),
      "杭州房价",
    );
    assert.equal(await page.locator(".price-card").count(), 2);
    assert.match(
      await page.locator("#housing-prices").innerText(),
      /按周.*按月/,
    );
    assert.match(
      await page.locator(".housing-checked").innerText(),
      /最近检查.*数据日期以各项统计期为准/,
    );
    assert.equal(await page.locator(".official-grid > div").count(), 2);
    assert.match(
      await page.locator(".official-prices").innerText(),
      /环比.*(?:上涨|下降|持平)/s,
    );
    assert.equal(await page.locator(".housing-table tbody tr").count(), 10);
    assert.match(await page.locator(".cric-prices").innerText(), /元\/㎡/);
    const marketBefore = await page
      .locator(".housing-market")
      .allTextContents();

    assert.equal(await page.locator(".housing-links a").count(), 3);
    const data = await (await page.request.get(base + "/data/latest.json")).json();
    assert(
      data.housingArticles.length > 6 && data.housingArticles.length <= 60,
    );
    assert(data.sources.some((source) => source.id === "hz-housing-daily"));
    assert(
      data.housingArticles.every((article) => article.category === "housing"),
    );
    assert.equal(await page.locator(".housing-news .article").count(), 6);
    assert.deepEqual(
      await page.locator(".housing-news h3").allTextContents(),
      data.housingArticles.slice(0, 6).map((a) => a.title),
    );
    await page.locator("[data-housing-more]").click();
    assert.equal(await page.locator(".housing-news .article").count(), 12);
    const firstPageIds = new Set(data.articles.map((a) => a.id));
    const supplemental = data.housingArticles
      .slice(0, 12)
      .find((a) => !firstPageIds.has(a.id));
    assert(
      supplemental,
      "housing updates are available outside the first 150 stories",
    );
    await page
      .locator(`.housing-news [data-save="${supplemental.id}"]`)
      .click();
    assert(
      await page.evaluate(
        (id) =>
          JSON.parse(localStorage.getItem("zrbac-news-saved-v1")).some(
            (a) => a.id === id,
          ),
        supplemental.id,
      ),
    );
    await page.locator(".saved-link").click();
    assert.equal(await page.locator(".article").count(), 1);
    await page.locator("#saved-navigation a").click();
    await page.locator('[data-filter="housing"]').click();
    assert(await page.locator('#candidate-community').isVisible(), '房源筛选是默认入口');
    assert.equal(await page.locator('#housing-market-panel').getAttribute('open'), null);
    await page.locator('#housing-market-panel > summary').click();
    await page.locator('.housing-news .article').first().waitFor();
    assert.equal(await page.locator(".housing-news .article").count(), 6);

    assert.equal(
      await page.locator(".housing-watchlist, .watch-project").count(),
      0,
    );
    assert.equal(
      await page.locator(".xihu-hotspots, #xihu-heading").count(),
      0,
    );
    assert.equal(
      await page
        .locator(
          ".watch-fact, .xihu-property, .price-samples, .price-links, [data-housing-type]",
        )
        .count(),
      0,
    );
    assert.doesNotMatch(
      await page.locator("#housing-prices").innerText(),
      /西湖区房源动态|约340万元|36,047|25,085|资料核实于|小区成交样本/,
    );
    assert.match(
      await page.locator("#housing-prices").innerText(),
      /统计期.*2026-/,
    );
    assert.match(
      await page.locator("#housing-prices").innerText(),
      /暂未接入全市实时逐套成交库/,
    );
    assert.equal(await page.locator("#articles").isVisible(), false);
    assert.equal(await page.locator("#search").isVisible(), false);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "no overflow at " + width,
      );
    }
    assert.equal(
      archives.length,
      0,
      "price section must not download the news archive",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: "/tmp/housing-prices-mobile.png",
      fullPage: true,
    });
    await page.locator("[data-housing-jump]").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#housing-news-title").getBoundingClientRect()
          .top < innerHeight,
    );
    await page.screenshot({ path: "/tmp/housing-news-mobile.png" });
    const updates = await page.locator(".housing-news h3").allTextContents();
    const prices = await page.locator(".price-value").allTextContents();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.reload();
    await page.locator("#housing-market-panel > summary").click();
    await page.locator(".price-card").first().waitFor();
    assert.deepEqual(
      await page.locator(".price-value").allTextContents(),
      prices,
    );
    assert.equal(await page.locator(".watch-project").count(), 0);
    assert.deepEqual(
      await page.locator(".housing-news h3").allTextContents(),
      updates,
    );
    assert.equal(
      await page.locator(".xihu-hotspots, #xihu-heading").count(),
      0,
    );
    assert.deepEqual(
      await page.locator(".housing-market").allTextContents(),
      marketBefore,
    );
    await page.locator('[data-filter="all"]').click();
    await page.locator(".article").first().waitFor();
    assert(await page.locator("#search").isVisible());
    assert.equal(await page.locator(".article").count(), 12);
    assert.equal(await page.locator("#housing-prices").isVisible(), false);
    await page.locator('[data-filter="housing"]').click();
    await page.locator("#housing-market-panel > summary").click();
    await page.locator(".price-card").first().waitFor();
    assert.deepEqual(errors, []);
    const staleContext = await browser.newContext({ ...devices["iPhone 13"] });
    const stalePage = await staleContext.newPage();
    const fixture = JSON.parse(JSON.stringify(data));
    fixture.housingPrices.checkedAt = new Date().toISOString();
    fixture.housingPrices.records = fixture.housingPrices.records.map(
      (record) =>
        record.kind === "new"
          ? {
              ...record,
              price: 41320,
              periodStart: "2020-01-01",
              periodEnd: "2020-01-07",
              publishedAt: "2020-01-08",
              url: "https://www.haofangdp.com/fjdphz/newslist/reviewconsultation?itemId=12345",
              source: "克而瑞浙江区域·杭州房地产市场周报",
              scope: "杭州新房·克而瑞周报口径",
            }
          : record,
    );
    fixture.housingPrices.sources = [
      { kind: "new", status: "partial", usingFallback: true },
    ];
    fixture.housingPrices.market.cric.periodStart = "2020-01-01";
    fixture.housingPrices.market.cric.periodEnd = "2020-01-31";
    await stalePage.route(/\/data\/housing\.[a-f0-9]{16}\.json$/, (route) =>
      route.fulfill({json: {housingPrices:fixture.housingPrices, housingArticles:fixture.housingArticles}}),
    );
    await stalePage.goto(base + "/#housing-market");
    await stalePage.evaluate(() => window.newsInitialLoad);
    const oldCard = stalePage.locator(".price-card").first();
    assert.equal(await oldCard.locator(".price-value").isVisible(), false);
    await oldCard.locator("summary").click();
    assert.match(await oldCard.innerText(), /41,320/);
    assert.match(await oldCard.innerText(), /统计期已超过 14 天/);
    assert.match(
      await oldCard.innerText(),
      /中指云本轮暂未能核实，补充展示克而瑞公开周报/,
    );
    assert.match(await oldCard.innerText(), /2020-01-07/);
    assert.match(
      await stalePage.locator(".cric-prices").innerText(),
      /统计期较早/,
    );
    await staleContext.close();
    console.log(
      "PASS: transaction prices, update cadence, distinct check/period dates, fallback attribution, stale warnings, project sources, automatic housing news, pagination, supplemental saves, last tab, no archive download, four widths, offline prices/news and navigation.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
