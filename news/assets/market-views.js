window.NewsMarketViews = function (context) {
  "use strict";
  const { $, $$, state, escape, safeUrl, dayOf, formatTime, articleCard } = context;
  function housingIssue(status) {
    const labels = {
      rate_limited: "来源暂时限流",
      access_restricted: "来源限制公开访问",
      connection_failed: "部分来源连接失败",
      not_public: "公开页面未提供完整数值",
      unrecognized_report: "尚未提取到明确统计数据",
    };
    const reasons = [
      ...new Set(
        (status?.issues || []).map((code) => labels[code]).filter(Boolean),
      ),
    ];
    return reasons.length ? reasons.join("；") : "本轮部分数据未能核实";
  }
  function housingMarket(data) {
    const market = data.market || {};
    const note = (kind, r) => {
      const status = (data.marketSources || []).find((s) => s.kind === kind);
      const stale =
        Date.now() - Date.parse(r.periodEnd + "T00:00:00+08:00") >
        (kind === "cric" ? 45 : 60) * 86400000;
      return `<p class="price-period">统计期 ${escape(r.periodStart)} 至 ${escape(r.periodEnd)}</p>
        <p class="price-published">${escape(r.scope)}${r.publishedAt ? ` · 发布于 ${escape(r.publishedAt)}` : ""}</p>
        <a href="${escape(safeUrl(r.url))}" target="_blank" rel="noopener noreferrer">${escape(r.source)} ↗</a>
        ${stale ? '<p class="price-status">统计期较早，等待来源发布可核实的新数据。</p>' : ""}
        ${status && status.status !== "ok" ? `<p class="price-status">${escape(housingIssue(status))}，保留已核实数据和原统计期。</p>` : ""}`;
    };
    const valid = (r) =>
      r && safeUrl(r.url) && /^\d{4}-\d{2}-\d{2}$/.test(r.periodEnd);
    const change = (index) => {
      const value = Math.round((index - 100) * 10) / 10;
      return value === 0
        ? "持平"
        : `${value > 0 ? "上涨" : "下降"} ${Math.abs(value).toFixed(1)}%`;
    };
    let html = "";
    const official = market.official;
    if (
      valid(official) &&
      Array.isArray(official.values) &&
      official.values.length === 2
    ) {
      const values = official.values.filter(
        (v) =>
          ["new", "resale"].includes(v.kind) &&
          Number.isFinite(v.momIndex) &&
          Number.isFinite(v.yoyIndex),
      );
      if (values.length === 2)
        html += `<section class="housing-market official-prices"><h2>官方房价走势</h2>
        <p class="price-intro">国家统计局的价格指数变化，用于观察涨跌，不是每平方米成交价格。</p>
        <div class="official-grid">${values.map((v) => `<div><h3>${v.kind === "new" ? "新房" : "二手房"}</h3><p>环比 <strong>${change(v.momIndex)}</strong></p><p>同比 <strong>${change(v.yoyIndex)}</strong></p></div>`).join("")}</div>
        ${note("official", official)}</section>`;
    }
    const districts = market.districts;
    if (
      valid(districts) &&
      Array.isArray(districts.rows) &&
      districts.rows.length
    ) {
      const rows = districts.rows.filter((r) =>
        [r.count, r.area, r.amount].every(Number.isFinite),
      );
      const priority = row => /^西湖/.test(row.name) ? 0 : /^余杭/.test(row.name) ? 1 : 2;
      rows.sort((a,b) => priority(a) - priority(b));
      html += `<section class="housing-market district-prices"><h2>各区新房成交</h2>
        <p class="price-intro">按来源公布的成交套数、面积和金额展示，统计范围为所列十区。</p>
        <table class="housing-table"><thead><tr><th scope="col">区域</th><th scope="col">套数</th><th scope="col">面积<small>万㎡</small></th><th scope="col">金额<small>亿元</small></th></tr></thead><tbody>${rows.map((r) => `<tr${priority(r)<2 ? ' class="focus-district"' : ""}><th scope="row">${escape(r.name)}</th><td>${escape(r.count.toLocaleString("zh-CN"))}</td><td>${r.area.toFixed(2)}</td><td>${r.amount.toFixed(2)}</td></tr>`).join("")}</tbody></table>
        ${note("districts", districts)}</section>`;
    }
    const cric = market.cric;
    if (valid(cric) && Number.isFinite(cric.price) && cric.price > 0)
      html += `<section class="housing-market cric-prices"><h2>克而瑞新房成交均价</h2>
      <p class="market-price">${escape(cric.price.toLocaleString("zh-CN"))}<small>元/㎡</small></p>
      <p class="price-intro">独立来源的月度统计。与上方周报的统计周期、范围不同，请分别查看。</p>${note("cric", cric)}</section>`;
    return html;
  }
  let reverse = false;
  let exchangePoints = [];
  let exchangeCurrency = "USD";
  let exchangeAmount = "";
  let exchangeRate = null;
  const exchangeNames = { USD: "美元", JPY: "日元", THB: "泰铢" };
  function updateExchangeConversion() {
    const input = $("#fx-amount"),
      output = $("#fx-converted");
    if (!input || !output) return;
    const result = window.NewsExchange.convertAmount(
      exchangeAmount,
      exchangeRate, reverse,
    );
    const invalid = exchangeAmount.trim() !== "" && result === null;
    input.setAttribute("aria-invalid", String(invalid));
    $("#fx-amount-error").textContent = invalid
      ? "请输入非负金额，最多9位整数、2位小数。"
      : "";
    output.textContent =
      result === null
        ? "—"
        : `约 ${result.replace(/\B(?=(\d{3})+\.)/g, ",")} ${reverse ? exchangeNames[exchangeCurrency] : "元"}`;
  }
  function bindTarget(info) {
    const key = "news-fx-target-v1-" + exchangeCurrency;
    const field = $("#fx-target"), result = $("#fx-target-result");
    try { field.value = localStorage.getItem(key) || ""; } catch {}
    function update(save) {
      const value = field.value.trim();
      const invalid = !!value && (!/^(?:\d{1,4}(?:\.\d{1,6})?|\.\d{1,6})$/.test(value) || Number(value) <= 0);
      const verified = info.verified && !info.stale;
      const reached = !!value && !invalid && verified && Number(info.latest.rate.toFixed(6)) <= Number(value);
      field.setAttribute("aria-invalid", String(invalid));
      result.classList.toggle("target-met", reached);
      result.textContent = invalid ? "请输入正数，最多 4 位整数、6 位小数。"
        : !value ? "低于或等于目标时高亮，仅保存在本机。"
        : !verified ? "报价待更新，暂停目标提醒。"
        : reached ? "已达到目标汇率" : "尚未达到目标汇率";
      if (!invalid && save) {
        try {
          if (value) localStorage.setItem(key, value);
          else localStorage.removeItem(key);
        } catch { result.textContent += " 本机无法保存。"; }
      }
    }
    field.oninput = () => update(true);
    $("#fx-clear-target").onclick = () => { field.value = ""; update(true); field.focus(); };
    update(false);
  }
  function renderExchangeRates() {
    const panel = $("#exchange-rates");
    const active = state.view === "exchange";
    panel.hidden = !active;
    $("#news-content").classList.toggle("exchange-view", active);
    if (!active) return;
    const name = exchangeNames[exchangeCurrency];
    const allRates = state.data.exchangeRates || {};
    const data =
      exchangeCurrency === "USD"
        ? allRates
        : allRates.currencies?.[exchangeCurrency];
    const tabs = `<div class="fx-currencies" role="group" aria-label="选择汇率币种">${Object.entries(
      exchangeNames,
    )
      .map(
        ([code, label]) =>
          `<button data-fx-currency="${code}" aria-pressed="${code === exchangeCurrency}">${label} <span>${code}</span></button>`,
      )
      .join("")}</div>`;
    const info = window.NewsExchange.analyze(data, dayOf(Date.now()));
    exchangeRate = info ? info.latest.rate : null;
    if (!info) {
      panel.innerHTML = `${tabs}<p class="view-note">${name}兑人民币数据暂未获取成功，后续更新会自动重试。</p>`;
      exchangePoints = [];
      return;
    }
    exchangePoints = info.points;
    const rateText = (rate) => rate.toFixed(6);
    let graph = '<p class="price-published">近30天暂无可展示的报价。</p>';
    if (info.points.length) {
      const rates = info.points.map((p) => p.rate);
      const min = Math.min(...rates),
        max = Math.max(...rates);
      const pad = Math.max((max - min) * 0.12, min * 0.0001, 0.000001);
      const bottom = min - pad,
        top = max + pad;
      const start = Date.parse(info.periodStart),
        end = Date.parse(info.periodEnd);
      const coords = info.points.map((p) => [
        58 + ((Date.parse(p.date) - start) / Math.max(1, end - start)) * 560,
        18 + ((top - p.rate) / (top - bottom)) * 150,
      ]);
      graph = `<svg class="fx-chart" viewBox="0 0 640 210" role="img" aria-labelledby="fx-chart-title fx-chart-desc"><title id="fx-chart-title">${name}兑人民币近30天参考汇率走势</title><desc id="fx-chart-desc">1${name}折合人民币。最低${rateText(min)}，最高${rateText(max)}。可使用下方滑块或每日记录查看具体日期。</desc>
        ${[0, 1, 2]
          .map((i) => {
            const y = 18 + i * 75;
            return `<line x1="58" x2="618" y1="${y}" y2="${y}" class="fx-grid"/><text x="50" y="${y + 4}" text-anchor="end">${(top - ((top - bottom) * i) / 2).toFixed(4)}</text>`;
          })
          .join("")}
        <polyline points="${coords.map((p) => p.map((v) => v.toFixed(2)).join(",")).join(" ")}" class="fx-line"/>
        ${coords.map(([x, y], i) => `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="4" data-fx-point="${i}" class="fx-point${i === coords.length - 1 ? " selected" : ""}"/>`).join("")}
        <text x="58" y="196">${escape(info.periodStart.slice(5))}</text><text x="618" y="196" text-anchor="end">${escape(info.periodEnd.slice(5))}</text></svg>
        <p id="fx-readout" class="fx-readout" aria-live="polite">${escape(info.points[info.points.length - 1].date)} · 1 ${name} = ${rateText(info.points[info.points.length - 1].rate)} 人民币</p>
        ${info.points.length > 1 ? `<label class="fx-slider-label" for="fx-day">滑动查看日期</label><input id="fx-day" type="range" min="0" max="${info.points.length - 1}" value="${info.points.length - 1}" step="1" aria-describedby="fx-readout"/>` : ""}`;
    }
    const alert = info.low
      ? `<p class="fx-alert" role="status">${info.tied ? "并列" : "达到"}近30天最低</p>`
      : "";
    const status = !info.verified
      ? "本轮获取失败，显示上次数据，暂停最低提醒。"
      : info.stale
        ? "报价日期较早，暂停最低提醒，等待来源更新。"
        : !info.complete
          ? "历史数据不足，暂不判断30天最低。"
          : info.low
            ? "按最新已公布的参考汇率比较。"
            : "最新参考汇率尚未达到近30天最低。";
    panel.innerHTML = `${tabs}<section class="fx-summary${info.low ? " is-low" : ""}"><div class="fx-heading"><h2>${name} <span>${exchangeCurrency} / CNY</span></h2>${alert}</div>
      <p class="fx-unit">1 ${name}兑人民币</p><p class="fx-value">${rateText(info.latest.rate)} <small>元</small></p>
      <p class="price-published">报价日期 ${escape(info.latest.date)} · 每日参考汇率</p><p class="fx-status">${status}</p>
      ${info.complete ? `<p class="price-published">30天区间最低 ${rateText(info.min)} · 最高 ${rateText(info.max)} · 均值 ${rateText(info.mean)}${info.percentile === null ? "" : `<br>近 30 天分位 · ${info.percentile}%（越低越便宜）`}<br> ${escape(info.windowStart)} 至 ${escape(info.windowEnd)} · ${info.samples} 个报价日</p>` : ""}</section>
      <div class="fx-target">
        <label for="fx-target">目标汇率 · 1 ${name}兑人民币</label>
        <div><input id="fx-target" type="text" inputmode="decimal" autocomplete="off" placeholder="选填" aria-describedby="fx-target-result"/>
        <button id="fx-clear-target" type="button" class="text-button">清除</button></div>
        <p class="price-published" id="fx-target-result" role="status"></p>
      </div>
      <section class="fx-converter" aria-labelledby="fx-converter-title">
        <h2 id="fx-converter-title">金额换算</h2>
        <button class="text-button" type="button" id="fx-reverse">${reverse ? "改为" + name + "换人民币" : "改为人民币换" + name}</button>
        <div class="fx-converter-fields">
          <div><label for="fx-amount">${reverse ? "人民币金额（CNY）" : name+"金额（"+exchangeCurrency+"）"}</label>
            <input id="fx-amount" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="输入金额" value="${escape(exchangeAmount)}" aria-describedby="fx-amount-error fx-conversion-note"/>
          </div>
          <div><label for="fx-converted">折合${reverse ? name+"（"+exchangeCurrency+"）" : "人民币（CNY）"}</label>
            <output id="fx-converted" for="fx-amount" aria-live="polite">—</output>
          </div>
        </div>
        <p id="fx-amount-error" class="fx-amount-error" aria-live="polite"></p>
        <p id="fx-conversion-note" class="price-published">按${escape(info.latest.date)}参考汇率换算，实际兑换以银行或支付平台为准。</p>
      </section>
      <section class="fx-history"><h2>近一个月走势</h2><p class="price-published">${escape(info.periodStart)} 至 ${escape(info.periodEnd)} · 最近30个自然日</p>${graph}</section>
      <details class="fx-records"><summary>每日记录（${info.points.length} 个报价日）</summary><table class="housing-table"><thead><tr><th scope="col">日期</th><th scope="col">1${name}兑人民币</th></tr></thead><tbody>${[
        ...info.points,
      ]
        .reverse()
        .map(
          (p) =>
            `<tr><th scope="row">${escape(p.date)}</th><td>${rateText(p.rate)}</td></tr>`,
        )
        .join("")}</tbody></table></details>
      <div class="fx-notes"><p>来源：<a href="${escape(safeUrl(data.sourceUrl))}" target="_blank" rel="noopener noreferrer">欧洲央行（ECB）参考汇率 ↗</a>。由同日人民币兑欧元报价除以${name}兑欧元报价换算；不是银行现汇买入价或卖出价。</p>
      <p>随网站自动检查更新，来源通常在欧洲工作日每日发布一次。周末及休市日不新增报价，图表只连接已公布的数据点。</p>
      <p>分位按此前报价日中汇率低于本次的比例计算，报价相同不计入低于。提醒比较截至最新报价日期的30个自然日（含当天），达到或并列最低均高亮；按六位小数比较，历史不足、获取失败或报价超过4天时暂停提醒。</p>
      ${data.checkedAt ? `<p>最近检查 ${escape(formatTime(data.checkedAt))}（北京时间）；检查时间不代表新报价。</p>` : ""}</div>`;
    bindTarget(info);
    updateExchangeConversion();
  }
  function housingNews() {
    const articles = Array.isArray(state.data.housingArticles)
      ? state.data.housingArticles
      : [...state.data.articles, ...(state.data.briefArticles || [])].filter(
          (a) => a.category === "housing",
        );
    const news = articles
      .slice(0, state.housingLimit)
      .map(articleCard)
      .join("");
    return `<section class="housing-news" id="housing-news" aria-labelledby="housing-news-title">
      <h2 id="housing-news-title" tabindex="-1">楼盘与房市动态</h2>
      <p class="price-intro">开盘、预售、报名登记、交付与房市报道，按发布时间更新。点击标题查看原文和楼盘详情。</p>
      ${news || '<p class="price-intro">暂未收录近期报道，可通过上方入口查询楼盘。</p>'}
      ${articles.length > state.housingLimit ? '<button class="housing-more" type="button" data-housing-more>查看更多动态</button>' : ""}
      <p class="price-published">展示近30天最新${articles.length}条报道；楼盘报价的口径以原文为准。</p></section>`;
  }
  function renderHousingPrices() {
    const panel = $("#housing-prices");
    const active = state.view === "housing" && $("#housing-market-panel").open;
    panel.hidden = !active;
    if (!active) {
      panel.innerHTML = "";
      return;
    }
    const data = state.data.housingPrices || {};
    const records = (Array.isArray(data.records) ? data.records : [])
      .filter(
        (r) =>
          r &&
          ["new", "resale"].includes(r.kind) &&
          Number.isFinite(r.price) &&
          r.price > 0 &&
          safeUrl(r.url) &&
          /^\d{4}-\d{2}-\d{2}$/.test(r.periodStart) &&
          /^\d{4}-\d{2}-\d{2}$/.test(r.periodEnd),
      )
      .sort(
        (a, b) =>
          b.periodEnd.localeCompare(a.periodEnd) ||
          String(b.publishedAt).localeCompare(String(a.publishedAt)),
      );
    const cards = ["new", "resale"]
      .map((kind) => {
        const record = records.find((r) => r.kind === kind);
        const label = kind === "new" ? "新房" : "二手房";
        if (!record)
          return `<section class="price-card"><h2>${label}</h2><p>暂未收录可核实的成交价格。</p></section>`;
        const status = (data.sources || []).find((s) => s.kind === kind);
        const stale =
          Date.now() - Date.parse(record.periodEnd + "T00:00:00+08:00") >
          (kind === "new" ? 14 : 45) * 86400000;
        const backup =
          kind === "new" &&
          new URL(record.url).hostname === "www.haofangdp.com" &&
          status?.usingFallback;
        const fold = Date.now() - Date.parse(record.periodEnd+"T23:59:59+08:00") > 45 * 86400000;
        return `<section class="price-card"><h2>${label}<span>${kind === "new" ? escape(record.periodEnd.slice(5).replace("-", "/")) + " 当周" : escape(record.periodEnd.slice(0, 7).replace("-", " 年 ")) + " 月"}${escape(record.metric)}${stale ? " · 历史参考" : ""}</span></h2>
        ${fold ? "<details><summary>展开历史数据</summary>" : ""}<p class="price-value">${escape(record.price.toLocaleString("zh-CN"))}<small>元/㎡</small></p>
        <p class="price-period">统计期 ${escape(record.periodStart)} 至 ${escape(record.periodEnd)}</p>
        <p>${escape(record.scope)}</p>
        <a href="${escape(safeUrl(record.url))}" target="_blank" rel="noopener noreferrer">${escape(record.source)} ↗</a>
        <p class="price-published">发布于 ${escape(record.publishedAt)}</p>
        ${stale ? `<p class="price-status">统计期已超过 ${kind === "new" ? 14 : 45} 天，请留意原站后续发布。</p>` : ""}
        ${backup ? '<p class="price-status">中指云本轮暂未能核实，补充展示克而瑞公开周报，口径以原文为准。</p>' : status && status.status !== "ok" ? `<p class="price-status">${escape(housingIssue(status))}，保留已收录价格。</p>` : ""}${fold ? "</details>" : ""}</section>`;
      })
      .join("");
    panel.innerHTML = `<p class="price-intro">新房成交均价按周、二手房及其他月度统计按月发布。随网站自动检查，没有新数据时保留上次结果。</p>
      ${data.checkedAt ? `<p class="price-published housing-checked">最近检查 ${escape(formatTime(data.checkedAt))}（北京时间）；数据日期以各项统计期为准。</p>` : ""}
      <div class="housing-links" aria-label="楼盘信息查询">
        <button type="button" class="text-button" data-housing-jump>楼盘动态 ↓</button>
        <a href="https://wap.5i5j.com/hz/loupan/" target="_blank" rel="noopener noreferrer">我爱我家新房 ↗</a>
        <a href="https://zzhz.zjol.com.cn/yaohao/" target="_blank" rel="noopener noreferrer">登记查询 ↗</a>
        <a href="https://hz.newhouse.fang.com/house/s/" target="_blank" rel="noopener noreferrer">房天下新房 ↗</a>
      </div>
      <div class="price-grid">${cards}</div>
      <p class="price-explanation">这里展示已公开的成交、网签统计；暂未接入全市实时逐套成交库。不同周期和成交房源构成的均价不能直接比较。</p>${housingMarket(data)}${housingNews()}`;
  }

  document.addEventListener("input", (e) => {
    if (e.target.id === "fx-amount") {
      exchangeAmount = e.target.value;
      updateExchangeConversion();
      return;
    }
    if (e.target.id !== "fx-day") return;
    const index = Number(e.target.value),
      point = exchangePoints[index];
    if (!point) return;
    $("#fx-readout").textContent =
      `${point.date} · 1 ${exchangeNames[exchangeCurrency]} = ${point.rate.toFixed(6)} 人民币`;
    $$("[data-fx-point]").forEach((el) =>
      el.classList.toggle("selected", Number(el.dataset.fxPoint) === index),
    );
  });
  document.addEventListener("click", (e) => {
    if (e.target.closest("#fx-reverse")) {
      reverse = !reverse;
      renderExchangeRates();
      $("#fx-reverse")?.focus({preventScroll:true});
      return;
    }
    const currency = e.target.closest("[data-fx-currency]");
    if (
      currency &&
      Object.prototype.hasOwnProperty.call(
        exchangeNames,
        currency.dataset.fxCurrency,
      )
    ) {
      exchangeCurrency = currency.dataset.fxCurrency;
      renderExchangeRates();
      return;
    }
  });
  return { renderHousingPrices, renderExchangeRates };
};
