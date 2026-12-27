const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const base = process.env.NEWS_BASE_URL || "http://127.0.0.1:8769";
const path = require("node:path");
const book = require(path.resolve(process.env.NEWS_TEST_SITE || "_site", "guide/book.json"));

(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    for (const width of [320, 390, 768, 1440]) {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      await context.addInitScript(require("./legacy-safari.cjs"));
      await context.addInitScript(() =>
        Object.defineProperty(navigator, "standalone", { value: true }),
      );
      const page = await context.newPage(),
        errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(base + "/guide/");
      await page.locator(".guide-entry").first().waitFor();
      await page.evaluate(() => window.guideInitialLoad);
      await page.locator("#theme-toggle").click();
      assert.equal(await page.locator("#theme-toggle").getAttribute("aria-label"), "切换浅色模式");
      await page.locator("#theme-toggle").click();
      assert.equal(await page.locator("#theme-toggle").getAttribute("aria-label"), "切换深色模式");
      assert.equal(await page.locator(".guide-entry").count(), 12);
      assert(
        (await page.locator("#guide-edition").innerText()).includes(String(book.entries.length)),
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.locator("#guide-chapter").selectOption("15");
      assert(
        (await page.locator(".entry-meta").first().innerText()).includes(
          "第 15 章",
        ),
      );
      await page.locator("#chapter-intro summary").click();
      const intro = page.locator('#chapter-intro[open] > div[data-chapter="15"][data-loaded="true"]');
      await intro.waitFor({state: "visible"});
      const expectedIntro = book.chapters.find(chapter => chapter.id === 15).intro;
      assert((await intro.innerText()).includes(expectedIntro.slice(0, 16).trim()));
      await page.locator(".guide-entry details summary").first().click();
      await page.waitForFunction(() =>
        document.querySelector(".entry-body").textContent.includes("备注："),
      );
      const body = await page.locator(".entry-body").first().innerText();
      assert(
        body.includes("成本：") &&
          body.includes("来源：") &&
          body.includes("备注："),
      );
      assert.equal(
        await page.locator('.entry-body a[href^="javascript:"]').count(),
        0,
      );
      await page.locator(".entry-save").first().click();
      await page.locator('[data-mode="saved"]').click();
      await page.locator('[data-mode="saved"][aria-current="page"]').waitFor();
      assert.equal(await page.locator(".guide-entry").count(), 1);
      await page.reload();
      await page.evaluate(() => window.guideInitialLoad);
      await page.locator('.entry-save[aria-pressed="true"]').waitFor();
      await page.locator('[data-mode="read"]').click();
      await page.locator('[data-mode="read"][aria-current="page"]').waitFor();
      await page.locator("#guide-chapter").selectOption("");
      // A made-up token stays absent even when upstream adds new chapter text.
      await page.locator("#guide-query").fill("guideunmatchedc729c718f629");
      await page.waitForFunction(() => document.querySelectorAll(".guide-entry").length === 0);
      assert.equal(await page.locator(".guide-entry").count(), 0);
      await page.locator("#guide-query").fill("租房押金");
      await page.locator(".guide-entry").first().waitFor();
      assert((await page.locator(".guide-entry").count()) > 0);
      assert.equal(
        await page
          .locator("#guide-ask, #question-panel, [data-mode=ask]")
          .count(),
        0,
      );
      await page.locator("#offline-status.ready").waitFor({ timeout: 30000 });
      assert.equal(
        await page.locator("#offline-status").innerText(),
        "已准备好，可离线阅读",
      );
      await context.setOffline(true);
      await page.goto(base + "/guide/index.html#saved");
      await page.locator('.entry-save[aria-pressed="true"]').waitFor();
      assert.equal(await page.locator(".guide-entry").count(), 1);
      await page.locator('[data-mode="read"]').click();
      await page.locator('[data-mode="read"][aria-current="page"]').waitFor();
      await page.locator("#guide-chapter").selectOption(String(book.chapters[book.chapters.length - 1].id));
      await page.locator(".guide-entry details summary").first().click();
      await page.waitForFunction(() =>
        document.querySelector(".entry-body").textContent.includes("备注："),
      );
      await page.goto(base + "/");
      assert(await page.locator('a.guide-link[href="/guide/"]').isVisible());
      await page.locator('a.guide-link[href="/guide/"]').click();
      await page.locator(".guide-entry").first().waitFor();
      const resume = page.locator("#guide-continue");
      await resume.waitFor();
      const target = await resume.getAttribute("href");
      assert.match(target, /^#entry\/\d+-\d+$/);
      await resume.click();
      const entry = page.locator('#guide-results > .guide-entry:only-child[data-entry="' + target.slice(7) + '"]');
      await entry.locator('details[open] .entry-body[data-loaded="true"]').waitFor();
      assert.equal(new URL(page.url()).hash, target);
      assert.match(await entry.locator(".entry-body").innerText(), /备注：/);
      assert.deepEqual(errors, []);
      await context.close();
      console.log(
        `Guide entry, reading, favorites and offline chapters: ${width}px passed`,
      );
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
