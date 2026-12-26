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
    const page = await context.newPage(),
      errors = [],
      archives = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().includes("/data/archive/")) archives.push(r.url());
    });
    await page.goto(base + "/#exchange");
    await page.locator(".fx-value").waitFor();
    assert.equal(await page.locator("#section-title").innerText(), "汇率");
    assert.equal(await page.title(), "汇率 · 资讯");
    assert.equal(
      await page
        .locator('[data-filter="exchange"]')
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await page.locator("#search").isVisible(), false);
    assert.equal(await page.locator("#articles").isVisible(), false);
    assert.equal(await page.locator("#housing-prices").isVisible(), false);
    assert.match(await page.locator(".fx-notes").innerText(), /30个自然日/);
    const target = page.locator("#fx-target");
    await target.fill("-1");
    assert.equal(await target.getAttribute("aria-invalid"), "true");
    await target.fill("9.123456");
    await page.locator('[data-fx-currency="JPY"]').click();
    assert.equal(await target.inputValue(), "");
    await page.locator('[data-fx-currency="USD"]').click();
    assert.equal(await target.inputValue(), "9.123456");
    await page.locator("#fx-clear-target").click();
    assert.equal(await target.inputValue(), "");
    const amount = page.locator("#fx-amount"),
      converted = page.locator("#fx-converted");
    const checkConversion = async () => {
      const rate = Number(
        (await page.locator(".fx-value").innerText()).split(" ")[0],
      );
      assert.equal(
        (await converted.innerText()).replace(/,/g, ""),
        `约 ${(123.45 * rate).toFixed(2)} 元`,
      );
    };
    assert.equal(await converted.innerText(), "—");
    await amount.fill("-1");
    assert.equal(await amount.getAttribute("aria-invalid"), "true");
    assert.equal(await converted.innerText(), "—");
    await amount.fill("0");
    assert.equal(await converted.innerText(), "约 0.00 元");
    await page.locator("#fx-reverse").click();
    await amount.fill("100");
    assert.match(await converted.innerText(), /美元/);
    await page.locator("#fx-reverse").click();
    await amount.fill("");
    assert.equal(await converted.innerText(), "—");
    assert.equal(await amount.getAttribute("aria-invalid"), "false");
    await amount.fill("123.45");
    await checkConversion();
    for (const [code, name] of [
      ["JPY", "日元"],
      ["THB", "泰铢"],
    ]) {
      await page.locator(`[data-fx-currency="${code}"]`).click();
      assert.equal(await amount.inputValue(), "123.45");
      assert.match(
        await page.locator('label[for="fx-amount"]').innerText(),
        new RegExp(code),
      );
      await checkConversion();
      assert.match(
        await page.locator(".fx-unit").innerText(),
        new RegExp(`1 ${name}`),
      );
      assert.match(
        await page.locator("#fx-readout").innerText(),
        new RegExp(name),
      );
      assert.match(
        await page.locator(".fx-chart title").textContent(),
        new RegExp(name),
      );
      assert(
        Number((await page.locator(".fx-value").innerText()).split(" ")[0]) > 0,
      );
    }
    await page.locator('[data-fx-currency="USD"]').click();
    const before = await page.locator("#fx-readout").innerText();
    await page.locator("#fx-day").fill("0");
    const first = await page.locator("#fx-readout").innerText();
    assert.notEqual(first, before);
    await checkConversion(); // History selection must not change the latest conversion rate.
    assert.equal(await page.locator(".fx-point.selected").count(), 1);
    await page.locator(".fx-records summary").click();
    assert((await page.locator(".fx-records tbody tr").count()) >= 15);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "no overflow at " + width,
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".fx-records summary").click();
    await page.screenshot({ path: "/tmp/exchange-mobile.png", fullPage: true });
    assert.equal(archives.length, 0);
    const prices = await page.locator(".fx-value").innerText();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.locator('[data-filter="housing"]').click();
    await page.locator("#housing-market-panel > summary").click();
    await page.locator(".price-card").first().waitFor();
    await page.evaluate(() => window.homeCandidatesReady);
    await page.locator('[data-filter="exchange"]').click();
    await page.locator(".fx-value").waitFor();
    // News opened online is also available for later offline reading.
    await page.locator('[data-filter="all"]').click();
    await page.locator("#articles .article").first().waitFor();
    await page.locator('[data-filter="exchange"]').click();
    await page.locator(".fx-value").waitFor();
    await context.setOffline(true);
    await page.reload();
    await page.locator(".fx-value").waitFor();
    assert.equal(await page.locator(".fx-value").innerText(), prices);
    await amount.fill("123.45");
    await checkConversion();
    await page.locator("#fx-day").fill("0");
    assert.equal(await page.locator("#fx-readout").innerText(), first);
    for (const code of ["JPY", "THB"]) {
      await page.locator(`[data-fx-currency="${code}"]`).click();
      await checkConversion();
      assert(await page.locator(".fx-chart").isVisible());
      await page.locator("#fx-day").fill("0");
    }
    await page.locator('[data-filter="housing"]').click();
    await page.locator("#housing-market-panel > summary").click();
    await page.locator(".price-card").first().waitFor();
    assert.equal(await page.locator("#exchange-rates").isVisible(), false);
    await page.locator('[data-filter="all"]').click();
    await page.locator(".article").first().waitFor();
    assert(await page.locator("#search").isVisible());
    await page.locator('[data-filter="exchange"]').click();
    await page.locator(".fx-value").waitFor();
    await page.keyboard.press("Control+k");
    assert.equal(await page.locator("#search").evaluate(el => el === document.activeElement), true);
    assert.equal(await page.title(), "最新资讯 · 资讯");
    assert.deepEqual(errors, []);
    await context.close();
    const request = await browser.newContext();
    const response = await request.request.get(base + "/data/latest.json");
    const original = await response.json();
    await request.close();
    const today = new Date().toISOString().slice(0, 10),
      points = [];
    for (let n = 45; n >= 0; n--) {
      const d = new Date(Date.parse(today) - n * 86400000);
      if (![0, 6].includes(d.getUTCDay()))
        points.push({ date: d.toISOString().slice(0, 10), rate: 7 + n / 1000 });
    }
    points.at(-1).rate = 6;
    for (const scenario of [
      "low",
      "tie",
      "higher",
      "failed",
      "short",
      "stale",
    ]) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
      });
      const data = JSON.parse(JSON.stringify(original));
      data.exchangeRates = {
        ...data.exchangeRates,
        status: "ok",
        asOfDate: today,
        points: JSON.parse(JSON.stringify(points)),
      };
      if (scenario === "tie") data.exchangeRates.points.at(-2).rate = 6;
      if (scenario === "higher") data.exchangeRates.points.at(-1).rate = 8;
      if (scenario === "failed") data.exchangeRates.status = "unavailable";
      if (scenario === "short")
        data.exchangeRates.points = data.exchangeRates.points.slice(-3);
      if (scenario === "stale")
        data.exchangeRates.points.forEach(
          (p) =>
            (p.date = new Date(Date.parse(p.date) - 10 * 86400000)
              .toISOString()
              .slice(0, 10)),
        );
      await ctx.route(/\/data\/exchange\.[a-f0-9]{16}\.json$/, r => r.fulfill({json:{exchangeRates:data.exchangeRates}}));
      const tab = await ctx.newPage();
      await tab.goto(base + "/#exchange");
      await tab.locator(".fx-summary").waitFor();
      assert.equal(
        await tab.locator(".fx-summary.is-low").count(),
        ["low", "tie"].includes(scenario) ? 1 : 0,
        scenario,
      );
      await tab.locator("#fx-target").fill("6");
      assert.equal(await tab.locator("#fx-target-result.target-met").count(),
        ["low", "tie", "short"].includes(scenario) ? 1 : 0, scenario);
      if (scenario === "tie")
        assert.match(await tab.locator(".fx-alert").innerText(), /并列/);
      if (scenario === "low")
        await tab.screenshot({
          path: "/tmp/exchange-low-mobile.png",
          fullPage: true,
        });
      await ctx.close();
    }
    console.log(
      "PASS: USD/CNY view, slider, history, four widths, offline, no archives, navigation, low/tie/non-low/failure/insufficient/stale alerts.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
