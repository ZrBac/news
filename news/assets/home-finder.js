(() => {
  "use strict";
  const H = window.HomeBook,
    $ = (s) => document.querySelector(s);
  const FEED = $('meta[name="home-candidates-feed"]')?.content || '/data/home-candidates.json';
  const DATA_CACHE = "news-home-candidates-data-v1";
  const CACHE = "zrbac-home-candidates-v1";
  const watch = window.HomeWatchlist || JSON.parse($("#home-watchlist").textContent);
  const matches = new WeakMap();
  function community(c) {
    if (!matches.has(c)) matches.set(c, H.watchCommunity(c, watch.communities));
    return matches.get(c);
  }
  const target = (c) => H.watchTarget(c, community(c));
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const number = (v) => Math.round(v * 10) / 10;
  const date = (v) =>
    v && Number.isFinite(Date.parse(v))
      ? new Date(v).toLocaleString("zh-CN", {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
          timeZone: "Asia/Shanghai",
        })
      : "时间未知";
  const url = (value) => {
    try {
      const u = new URL(value);
      return u.protocol === "https:" && !u.username && !u.password
        ? u.href
        : "";
    } catch {
      return "";
    }
  };
  let feed = {items: [], sources: [], coverage: ""},
    limit = 12,
    renderedBudget,
    lastBudget = watch.defaultBudget,
    origin = "",
    loading = false;
  const profile = () => ({
    budgetMax: Number($("#candidate-budget").value) || lastBudget,
  });
  const unavailable = (c) =>
    c.missing ||
    c.mixedUse ||
    /售罄|待售|停售/.test(c.status + (c.crossCheck?.status || "")) ||
    /地块$/.test(c.name);
  function amount(c) {
    if (c.total > 0) return c.total;
    if (c.unitPrice > 0 && c.areas?.length)
      return number((c.unitPrice * c.areas[0]) / 10000);
    return null;
  }
  function category(c, p) {
    if (unavailable(c)) return "other";
    const total = amount(c);
    if (total == null) return "verify";
    return p.budgetMax == null || total <= p.budgetMax ? "budget" : "other";
  }
  function price(c) {
    if (c.total)
      return {
        main: `${number(c.total)} 万${c.priceBasis === "project" ? "起 / 参考" : ""}`,
        note:
          c.priceBasis === "plan" ? "平台户型参考总价 · 具体房号待核实" : c.priceBasis === "listing"
            ? "该套挂牌总价 · 未核实成交与在售"
            : "平台楼盘总价参考 · 具体房号待核实",
      };
    if (c.unitPrice && c.areas?.length)
      return {
        main: `约 ${number((c.unitPrice * c.areas[0]) / 10000)} 万起`,
        note: `按均价 × 最小展示面积估算 · 不是单套报价`,
      };
    return {
      main: c.unitPrice ? `${number(c.unitPrice)} 元/㎡` : "价格待核实",
      note: "平台参考均价 · 缺少对应户型总价",
    };
  }
  function area(c) {
    return c.areas?.length
      ? c.areas[0] === c.areas[1]
        ? `${c.areas[0]}㎡`
        : `${c.areas[0]}–${c.areas[1]}㎡`
      : "面积待核实";
  }
  function history(c) {
    const rows = (c.history || [])
      .slice(-3)
      .reverse()
      .map((event) => {
        const values = Object.entries(event.changes || {})
          .map(([key, change]) => {
            const labels = {
              total: [c.priceBasis === "listing" ? "挂牌总价" : "总价参考", "万"],
              unitPrice: ["均价", "元/㎡"],
              status: ["销售标记", ""],
              opening: ["开盘信息", ""],
              delivery: ["交付信息", ""],
            };
            const def = labels[key];
            return def
              ? `${def[0]}：${change.from ?? "未提供"}${change.from == null ? "" : def[1]} → ${change.to ?? "未提供"}${change.to == null ? "" : def[1]}`
              : "";
          })
          .filter(Boolean)
          .join("；");
        return `<li>${esc(date(event.at))} · ${esc(values)}</li>`;
      });
    return rows.length
      ? `<details class="candidate-history"><summary>${c.history.length} 次来源信息变化</summary><ul>${rows.join("")}</ul></details>`
      : `<p class="home-muted candidate-observed">从 ${esc(date(c.firstSeen))} 开始观察</p>`;
  }
  function references(links) {
    return links.map((link, i) => url(link) ?
      `<a href="${esc(url(link))}" target="_blank" rel="noopener noreferrer">资料${links.length > 1 ? i+1 : ""} ↗</a>` : "").join("　");
  }
  function samples(c) {
    if (!c.samples.length) return '<p class="home-muted">尚无可对照的历史成交样本。</p>';
    return `<details class="watch-samples"><summary>历史成交线索 · ${c.samples.length} 条</summary>
      <p class="home-muted">来源为公开平台或早期资料，未核验合同。列表页可能变动，请按日期与面积核对。</p>
      <ul>${c.samples.map(s => `<li><strong>${esc(s.date)} · ${esc(s.area)}㎡ · ${s.total == null ? "金额未披露" : esc(s.total)+" 万"}</strong>
        <br>${esc([s.layout,s.detail,s.other,s.prior ? "早期资料" : ""].filter(Boolean).join(" · "))}　${references(s.links)}</li>`).join("")}</ul></details>`;
  }
  function listingTrend(c) {
    const main = trendRows(feed.targetTrends?.[c.id], "目标户型 · 房天下", true);
    const secondary = trendRows(feed.iwTargetTrends?.[c.id], "目标户型 · 我爱我家", true);
    const broad = trendRows(feed.watchTrends?.[c.id], "同面积段 · 房天下", false);
    const empty = broad && !main && !secondary ? '<p class="home-muted">近 30 天暂无目标户型样本。</p>' : "";
    return empty + main + secondary + broad;
  }
  function trendRows(rows, label, targeted) {
    if (!Array.isArray(rows)) return "";
    const cutoff = new Date(Date.now() + 8 * 3600000 - 29 * 86400000).toISOString().slice(0,10);
    const days = rows.filter(row => Array.isArray(row) && row[0] >= cutoff &&
      Array.isArray(row[1]) && row[1].length && row[1].every(Number.isFinite) &&
      Number.isInteger(row[2]) && Number.isInteger(row[3]));
    if (!days.length) return "";
    function median(prices) {
      const sorted = prices.slice().sort((a,b) => a-b), mid = Math.floor(sorted.length/2);
      return number((sorted[mid] + sorted[sorted.length-1-mid])/2);
    }
    const prices = days.flatMap(d => d[1]);
    const added = days.reduce((sum,d) => sum+d[2],0), drops = days.reduce((sum,d) => sum+d[3],0);
    const latest = days[days.length-1], diff = number(median(latest[1])-median(days[0][1]));
    const movement = days.length > 1 ? `首末两次挂牌中位数${diff > 0 ? "增加 "+diff+" 万" : diff < 0 ? "减少 "+(-diff)+" 万" : "持平"}` : "仅有一天样本，暂不比较涨跌";
    return `<details class="watch-trend" data-series="${label}"><summary>${label} · 近 30 天挂牌中位数 ${median(prices)} 万 · 已记录 ${days.length} 天<br>新收录 ${added} 套 · 降价 ${drops} 次</summary>
      <p>${movement}。最近采样 ${esc(latest[0])}。</p>
      <p class="home-muted">${targeted ? "按关注面积、房间数和已知楼栋、卫数条件筛选。未披露的资料仍需核实。" : "仅按采集面积段统计，含其他户型和楼栋。"}不限预算。同一套每天计一次，降价按套按日计。仅列有有效样本的日期，样本变化也会影响中位数。</p>
      <ul>${[...days].reverse().map(([day,values,added,drops]) => `<li>${esc(day.slice(5))} · ${values.length} 套 · 中位 ${median(values)} 万 · 新增 ${added} · 降价 ${drops}</li>`).join("")}</ul></details>`;
  }
  function profileCard(c) {
    return `<div class="watch-community">
      ${listingTrend(c)}
      <p>${esc(c.note)}</p>
      <details class="watch-params"><summary>楼栋与小区参数</summary>
        <dl>${[["总高参考",c.height],["建成 / 交付",c.built],["容积率",c.density],["绿化率",c.green],["车位 / 户",c.parking]].map(([key,value]) =>
          `<dt>${key}</dt><dd>${esc(value)}</dd>`).join("")}</dl>
        <p class="home-muted">${esc(watch.updatedAt)} 整理 · ${esc(watch.referenceNotice)}</p>
        ${references(c.links)}
      </details>
      ${samples(c)}
    </div>`;
  }
  const prefsKey = "home-filters-v2", comparisons = new Set();
  const filters = ["community","scope","kind","area","region","rooms","confirmed"];
  const choice = id => $("#candidate-" + id);
  let saved = {}, restoreRegion = "", budgetTimer, renderedScope;
  try { saved = JSON.parse(localStorage.getItem(prefsKey)) || {}; } catch {}
  function remember() {
    const values = {budget:lastBudget, listed:choice("listed").checked};
    for (const key of filters) values[key] = choice(key).value;
    try { localStorage.setItem(prefsKey, JSON.stringify(values)); } catch {}
  }
  const confirmed = c => !!H.buildingFloors(c) && /[2-9]卫/.test(c.layout);
  function reason(c) {
    if (c.stale || aged(c) || unavailable(c)) return "";
    if (H.recentChange(c)?.rank === 0) return "近 7 天降价";
    if (goals.has(c.id) && c.total <= goals.get(c.id)) return "已到本机目标价";
    const latest = H.comparable(c, community(c))[0];
    if (latest && c.total <= latest.total) return "挂牌不高于相近户型最近样本 · "+latest.date+" · "+latest.total+" 万";
    if (confirmed(c) && !latest) return "总高和卫数符合，暂无相近成交价";
    return "";
  }
  const unit = c => c.total && c.areas[0] ? Math.round(c.total*10000/c.areas[0]).toLocaleString("zh-CN") + " 元/㎡" : "待核";
  const floor = c => [c.floorBand,H.buildingFloors(c) ? "共"+H.buildingFloors(c)+"层" : "总高待核"].filter(Boolean).join(" / ");
  const sampleText = c => H.comparable(c,community(c)).slice(0,2).map(s=>s.date+" · "+s.area+"㎡ · "+s.total+" 万").join("；") || "暂无同房间数、面积相差 2㎡ 内的样本";
  const targetKey = "news-home-goals-v1", goals = new Map();
  try {
    const stored = JSON.parse(localStorage.getItem(targetKey));
    if (Array.isArray(stored)) for (const [id,price] of stored) {
      if (typeof id === "string" && Number.isFinite(price) && price>0 && price<=100000) goals.set(id,price);
    }
  } catch {}
  function goalLabel(c) {
    if (!goals.has(c.id)) return "未填写";
    const price = goals.get(c.id), delta = number(c.total-price);
    return price+" 万 · "+(delta>0 ? "挂牌高 "+delta+" 万" : delta<0 ? "挂牌低 "+(-delta)+" 万" : "与挂牌相同");
  }
  $("#home-discover").addEventListener("change", e => {
    const id = e.target.dataset.goal;
    if (!id) return;
    const item = feed.items.find(c=>c.id===id);
    if (!item) return;
    const status = e.target.closest("label").nextElementSibling;
    if (!e.target.validity.valid) { status.textContent="请输入有效金额"; return; }
    if (!e.target.value) goals.delete(id);
    else goals.set(id,e.target.valueAsNumber);
    try {
      localStorage.setItem(targetKey,JSON.stringify([...goals]));
      status.textContent = goalLabel(item);
    } catch { status.textContent = "仅在本次打开时保留"; }
    updateCompare();
  });
  function updateCompare() {
    const box = choice("compare"), rows = feed.items.filter(c => comparisons.has(c.id));
    for (const id of comparisons) if (!rows.some(c=>c.id===id)) comparisons.delete(id);
    for (const button of document.querySelectorAll("[data-compare]")) {
      const chosen = comparisons.has(button.dataset.compare);
      button.setAttribute("aria-pressed", String(chosen));
      button.disabled = !chosen && rows.length >= 3;
      button.textContent = chosen ? "移出对比" : "加入对比";
    }
    box.hidden = !rows.length;
    if (!rows.length) { box.innerHTML = ""; return; }
    const cells = [["小区",c=>community(c)?.name || c.name],["挂牌",c=>c.total+" 万"+(c.stale?"（旧）":"")],
      ["单价",unit],["面积",area],["户型",c=>c.layout],["楼层",floor],["装修",c=>c.fitment || "待核"],
      ["首次挂牌记录",c=>H.priceTrace(c).start+" 万"],["我的目标",goalLabel],["相近成交线索",sampleText],["收录时间",c=>date(c.firstSeen)]];
    const open = box.querySelector("details[open]") ? " open" : "";
    box.innerHTML = `<details${open}><summary>房源对比 · ${rows.length}/3</summary><div class="compare-scroll"><table><tbody>${cells.map(([k,fn])=>
      `<tr><th scope="row">${k}</th>${rows.map(c=>`<td>${esc(fn(c))}</td>`).join("")}</tr>`).join("")}
      <tr><th>操作</th>${rows.map(c=>`<td><a target="_blank" rel="noopener noreferrer" href="${esc(url(c.url))}">原文 ↗</a> <button class="text-button" data-remove="${esc(c.id)}">移除</button></td>`).join("")}</tr></tbody></table></div></details>`;
  }
  $("#home-discover").addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    const id = b.dataset.compare || b.dataset.remove;
    if (id) {
      if (comparisons.has(id)) comparisons.delete(id);
      else if (comparisons.size < 3) comparisons.add(id);
      updateCompare();
    }
    if (b.dataset.focus) {
      if (b.dataset.focus === "new") {
        clearTimeout(budgetTimer);
        choice("community").value = "all";
        choice("scope").value = "all";
        choice("kind").value = "new";
        for (const field of ["area","region","rooms","confirmed"]) choice(field).value = "";
        choice("kind").dispatchEvent(new Event("change"));
        return;
      }
      choice("community").value = b.dataset.focus;
      choice("community").dispatchEvent(new Event("change"));
    }
  });
  if ($("#housing-market-panel")) $("#open-market").onclick = e => {
    e.preventDefault();
    const market = $("#housing-market-panel");
    market.open = true;
    market.scrollIntoView({block:"start"});
  };
  function trace(c) {
    const t = H.priceTrace(c);
    if (!t) return "";
    const delta = t.drop ? ` · 累计${t.drop > 0 ? "降" : "涨"} ${Math.abs(t.drop)} 万` : "";
    return `<p class="home-muted">首次收录 ${esc(t.start)} 万${delta} · 已观察 ${t.days} 天</p>`;
  }
  const inScope = (c, focus) => focus === "watched" || c.id === focus ||
      (["priority","worth"].includes(focus) && c.tier === "primary") || (focus === "comparison" && c.tier === "comparison");
  const excluded = watch.otherProjects.filter(c => c.status === "明确排除");
  function heightLabel(floors) {
    if (!floors) return "总高待核";
    const first = floors[0], last = floors[floors.length - 1];
    const values = floors.length > 2 && last - first === floors.length - 1 ? first + "–" + last : floors.join("、");
    return "目标楼高 " + values + " 层";
  }
  function sourceState(source) {
    const pages = source.pages || [];
    if (source.ok && pages.every(p=>p.checkedAt===source.checkedAt)) return "检查 " + date(source.checkedAt);
    const isBackup = source.id.startsWith("iw-");
    const label = source.ok ? "已补齐" : source.partial ? "部分更新" : "未更新";
    const errors = {HostRestricted:"同站拒绝访问或限流，已暂停", RecoveryPaused:"本轮补查时间已到，保留上次记录", ConnectionError:"连接中断或同站暂停", HostSkipped:"同站连续连接失败，已跳过", TimeoutError:"超时", URLError:"连接失败", ValueError:"页面未通过校验", HTTPError:"访问失败"};
    const details = pages.map((page,index) => {
      const name = isBackup ? (index ? page.project || "户型页" : "列表") : "第"+(index+1)+"页";
      const refusal = {401:"需要登录",403:"拒绝访问",429:"访问限流"}[page.httpStatus];
      const error = refusal || errors[page.errorType] || "未读取";
      return name + " " + (page.ok ? date(page.checkedAt) : error + (page.httpStatus ? "（" + page.httpStatus + "）" : ""));
    });
    return [label, ...details, !source.ok && source.checkedAt && "上次完整检查 " + date(source.checkedAt)].filter(Boolean).join(" · ");
  }
  const aged = c => Date.now() - Date.parse(c.checkedAt) > 3 * 86400000;
  const trackedKey = "news-tracked-homes-v1", visitKey = "news-homes-last-read-v1";
  let lastVisit = 0;
  const tracked = new Map();
  try {
    lastVisit = Number(localStorage.getItem(visitKey)) || 0;
    for (const [id,name] of JSON.parse(localStorage.getItem(trackedKey) || "[]")) {
      if (typeof id === "string" && typeof name === "string") tracked.set(id, name);
    }
  } catch {}
  function drawTracked() {
    const box = $("#tracked-homes");
    box.hidden = !tracked.size;
    box.querySelector("summary").textContent = "关注的房源 · " + tracked.size + " 套";
    const byId = new Map(feed.items.map(row => [row.id,row]));
    box.querySelector("ul").innerHTML = [...tracked].map(([id, name]) => {
      const row = byId.get(id);
      const trace = row && H.priceTrace(row);
      const note = !row ? "已超出记录保留期" : row.missing ? "本次列表未找到" :
        row.stale || aged(row) ? "上次记录" : H.recentChange(row)?.label || "本轮已核实";
      const price = trace ? ` · ${esc(row.total)} 万 · ${trace.drop ? "较首录" + (trace.drop>0 ? "降" : "涨") + Math.abs(trace.drop) + " 万" : "与首录相同"}` : "";
      return `<li><div>${row ? `<a href="${esc(url(row.url))}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>` : esc(name)}${price}
        <div class="home-muted">${esc(note)} ${row ? esc(date(row.checkedAt)) : ""}</div>${row?.history?.length ? history(row) : ""}</div>
        <button class="text-button" data-track="${esc(id)}">取消关注</button></li>`;
    }).join("");
    for (const button of document.querySelectorAll(".candidate-card [data-track]")) {
      const active = tracked.has(button.dataset.track);
      button.setAttribute("aria-pressed", String(active));
      button.textContent = active ? "已关注" : "关注";
    }
  }
  $("#home-discover").addEventListener("click", event => {
    const id = event.target.closest("[data-track]")?.dataset.track;
    if (!id) return;
    const row = feed.items.find(c => c.id === id);
    if (tracked.has(id)) tracked.delete(id);
    else if (row) tracked.set(id, row.name + " · " + area(row));
    try { localStorage.setItem(trackedKey, JSON.stringify([...tracked])); }
    catch { $("#candidate-message").textContent = "本机存储不可用，本次关注仅在当前页面有效。"; }
    drawTracked();
  });
  function render() {
    const sourceById = new Map(feed.sources.map(s => [s.id, s]));
    const p = profile(),
      scope = $("#candidate-scope").value,
      kind = $("#candidate-kind").value,
      district = $("#candidate-area").value,
      focus = $("#candidate-community").value;
    renderedBudget = p.budgetMax;
    renderedScope = scope;
    const budgetInput = $("#candidate-budget");
    const unrestricted = scope === "all" || scope === "verify";
    if (budgetInput.valueAsNumber > 0) lastBudget = budgetInput.valueAsNumber;
    if (unrestricted) budgetInput.value = "";
    else if (!budgetInput.value) budgetInput.value = lastBudget;
    budgetInput.placeholder = unrestricted ? "不限" : String(watch.defaultBudget);
    const regionSelect = $("#candidate-region"),
      selectedRegion = restoreRegion || regionSelect.value;
    if (feed.updatedAt) restoreRegion = "";
    const regions = [
      ...new Set(
        feed.items
          .filter((c) => !district || c.district === district)
          .map((c) => c.region)
          .filter(Boolean),
      ),
    ].sort((a, b) => a.localeCompare(b, "zh-CN"));
    regionSelect.innerHTML =
      '<option value="">全部板块</option>' +
      regions
        .map((r) => `<option value="${esc(r)}">${esc(r)}</option>`)
        .join("");
    regionSelect.value = regions.includes(selectedRegion) ? selectedRegion : "";
    const region = regionSelect.value;
    const watched = watch.communities.filter(c => inScope(c, focus) && (!district || c.district === district));
    const rooms = choice("rooms").value, known = choice("confirmed").value;
    const all = feed.items.filter(c => {
      if ((kind && c.kind !== kind) || (district && c.district !== district) || (region && c.region !== region)) return false;
      if (rooms && !c.layout.startsWith(rooms+"室") && !(c.kind === "new" &&
          new RegExp("["+rooms+(rooms==="3" ? "三" : "四")+"](室|居)").test(c.layout))) return false;
      if (known && (!confirmed(c) || H.buildingFloors(c) > 19)) return false;
      if (focus === "worth" && (!c.total || !reason(c))) return false;
      if (focus === "all") return !excluded.some(project => c.name.includes(project.name));
      const group = community(c);
      return group && watched.includes(group) && H.watchTarget(c, group);
    });
    const newView = kind === "new";
    const filtered = all.filter(c => scope === "all" ? (focus === "all" && !newView) || !c.missing : category(c, p) === scope);
    const byKey = new Map(), items = [], duplicates = new Map();
    for (const c of filtered) {
      const key = H.listingKey(c), first = byKey.get(key);
      if (first) {
        duplicates.get(first.id).push(c);
      } else {
        items.push(c); byKey.set(key,c); duplicates.set(c.id,[]);
      }
    }
    const rank = c => (unavailable(c) || c.stale ? 1000 : 0) + (aged(c) ? 500 : 0) +
      (target(c) ? H.recentChange(c)?.rank === 0 ? 0 : H.recentChange(c)?.rank === 1 ? 1 : confirmed(c) ? 2 : 3 : community(c) ? 10 : c.kind === "new" ? 100 : 110);
    items.sort((a,b) => rank(a) - rank(b) || (amount(a) || Infinity) - (amount(b) || Infinity));
    const groups = new Map(), groupFor = new Map();
    function addGroup(key, group, name) {
      if (!groups.has(key)) groups.set(key, {key, name: group?.name || name, watch: group,
        order: group ? watch.communities.indexOf(group) : watch.communities.length, rows: []});
      return groups.get(key);
    }
    $("#candidate-listed-label").hidden = focus === "all" || !!region || kind === "new";
    if (focus !== "worth" && !$("#candidate-listed-label").hidden && !$("#candidate-listed").checked)
      for (const group of watched) addGroup(group.id, group);
    for (const c of items) {
      const group = community(c);
      const key = group?.id || JSON.stringify([c.kind, c.district, c.name, c.kind === "new" ? c.source : ""]);
      addGroup(key, group, c.name).rows.push(c);
      groupFor.set(c.id, key);
    }
    const ordered = [...groups.values()].sort((a,b) => a.order - b.order);
    for (const b of document.querySelectorAll("#home-views button")) b.setAttribute("aria-pressed",String((newView ? "new" : focus) === b.dataset.focus));
    $("#candidate-requirements").textContent = newView ?
      "110㎡起 · 至少三室 · 楼盘均价和户型总价分开显示" : focus === "worth" ?
      "主选中近 7 天降价、达到目标价、挂牌不高于最近相近样本，或无样本但总高和卫数符合的房源" :
      "110㎡起 · 至少三室 · 目标两卫及以上 · 总高 19 层以内";
    const changes = new Map(items.map(c => [c.id, !unavailable(c) && !aged(c) && H.recentChange(c)]));
    const recent = items.filter(c => changes.get(c.id)).sort((a, b) =>
      changes.get(a.id).rank - changes.get(b.id).rank ||
      Date.parse(changes.get(b.id).at) - Date.parse(changes.get(a.id).at));
    const matches = ordered.filter(g => g.rows.length).length;
    $("#candidate-summary").textContent = focus === "all" ?
      `当前 ${items.length} 条线索 · ${matches} 个小区或楼盘` :
      `${watched.length} 个关注小区 · ${matches} 个有结果 · ${items.length} 条挂牌线索`;
    const relevantSources = new Set(all.map(c => c.source));
    const providers = c => ["resale-watch-", "resale-iw-", "resale-xf-"]
      .map(prefix => sourceById.get(prefix + c?.id)).filter(Boolean);
    const covered = watched.filter(c => (!region || c.region === region || all.some(r => community(r) === c)) &&
      providers(c).some(s => !s.id.startsWith("resale-xf-")));
    const unchecked = covered.filter(c => !providers(c).some(s => s.ok && !s.id.startsWith("resale-xf-")));
    for (const c of covered) for (const source of providers(c)) relevantSources.add(source.id);
    const incomplete = feed.sources.filter(s => {
      if (s.ok) return false;
      if (relevantSources.has(s.id)) return true;
      if (focus !== "all") return false;
      const project = /^(new-|iw-|yunyao-)/.test(s.id);
      if (kind && (newView !== project)) return false;
      return !district || !project || !/^(new-|iw-)/.test(s.id) || s.name.includes(district);
    });
    const previousCount = items.filter(c => !c.missing && (c.stale || aged(c))).length;
    const current = items.filter(c => !c.stale && !c.missing && !aged(c));
    const lastGood = (current.length ? current : items.filter(c=>!c.missing))
      .map(c=>c.checkedAt).filter(Boolean).sort((a,b) => Date.parse(a)-Date.parse(b)).pop();
    const onlyPrevious = previousCount > 0 && !current.length;
    const label = onlyPrevious ? "上次记录 " + date(lastGood) : "房源检查 " + date(lastGood || feed.updatedAt);
    const detailsBox = $("#candidate-issues");
    const today = time => Math.floor((time + 8 * 3600000) / 86400000);
    const when = today(Date.parse(feed.updatedAt)) === today(Date.now()) ? "今日" : "本次";
    let note = "";
    if (onlyPrevious) note = incomplete.length ? when + "未能更新，暂显示上次房源" : "当前筛选仅有上次记录";
    else if (unchecked.length) note = unchecked.length + " 个小区的常规列表未更新";
    else if (incomplete.length && !covered.length) note = incomplete.length === 1 && incomplete[0].partial ?
      incomplete[0].name + "部分更新" : (newView ? "部分新房列表未更新" : "部分列表未更新");
    else if (previousCount) note = "含 " + previousCount + " 条上次记录";
    if (feed.updatedAt) choice("message").textContent = origin +
      [$("#housing-listings") ? "" : label, note].filter(Boolean).join(" · ");
    if (detailsBox) {
      const notes = [];
      if (covered.length && incomplete.length) {
        notes.push(`${covered.length} 个小区中，${covered.length - unchecked.length} 个已核对至少一个常规列表`);
      }
      const skipped = incomplete.filter(s => s.pages?.some(p => p.errorType === "HostSkipped")).length;
      const denied = incomplete.filter(s => s.pages?.some(p => p.errorType === "HostRestricted")).length;
      const paused = incomplete.filter(s => s.pages?.some(p => p.errorType === "RecoveryPaused")).length;
      const partial = incomplete.filter(s => s.partial).length;
      const reasons = [partial && partial+" 个部分更新", skipped && skipped+" 个因同站连续连接失败跳过",
        denied && denied+" 个因同站限制访问暂停", paused && paused+" 个因补查时间已到暂缓"].filter(Boolean);
      if (incomplete.length) notes.push(incomplete.length + " 个列表未完整更新" +
        (reasons.length ? "，其中" + reasons.join("，") : ""));
      if (onlyPrevious) notes.push("最近核实于 " + date(lastGood) + "，近 7 天变化暂不统计");
      if (filtered.length > items.length) notes.push("已折叠 " + (filtered.length-items.length) + " 条疑似重复挂牌");
      detailsBox.hidden = !notes.length || !feed.updatedAt;
      detailsBox.querySelector("summary").textContent = covered.length && !unchecked.length && incomplete.length ?
        "部分平台未更新 · 查看详情" : "更新详情";
      const platforms = new Map();
      for (const s of incomplete) {
        const platform = s.name.split(" · ")[0], page = s.pages?.find(p => !p.ok);
        const reason = page?.httpStatus ? "HTTP " + page.httpStatus :
          ({URLError:"连接失败",TimeoutError:"连接超时",ValueError:"页面校验失败",HTTPError:"访问失败"})[page?.errorType];
        if (!platforms.has(platform)) platforms.set(platform, new Set());
        if (reason) platforms.get(platform).add(reason);
      }
      for (const [name, errors] of platforms) if (errors.size) notes.push(name + " · " + [...errors].join("、"));
      detailsBox.querySelector("div").innerHTML = notes.map(note => "<p>" + esc(note) + "</p>").join("");
    }
    const listings = $("#housing-listings");
    if (listings && feed.updatedAt) {
      listings.dataset.checkedLabel = label;
      if (location.hash.startsWith("#housing")) $("#result-count").textContent = listings.dataset.checkedLabel;
    }
    const list = $("#candidate-list");
    const open = new Set([...list.querySelectorAll("[data-group][open]")].map(el => el.dataset.group));
    const expanded = new Set([...list.querySelectorAll(".watch-community details[open]")]
      .map(el => el.closest("[data-group]").dataset.group + ":" + (el.dataset.series || el.className)));
    const details = new Set([...list.querySelectorAll(".candidate-details[open]")].map(el => el.closest("article").dataset.candidate));
    function card(c) {
      const change = changes.get(c.id);
      const q = price(c),
        scopeLabel =
          c.stale ? "上次记录" :
          unrestricted && !unavailable(c) && amount(c) ? (c.kind === "resale" ? "平台挂牌" : "参考报价") :
          category(c, p) === "budget"
            ? c.priceBasis === "listing"
              ? "挂牌在预算内"
              : "参考金额在预算内"
            : category(c, p) === "verify"
              ? "总价待核实"
              : "暂不优先";
      const group = community(c), preferred = target(c), height = H.buildingFloors(c);
      const caution = [
        preferred && !height ? "楼栋总高待核" : "",
        preferred && group.garden && !/洋房/.test(c.title || "") ? "需确认洋房及组团" : "",
        preferred && group.id === "xixiyueju" && c.name.includes("西溪悦城") ? "需确认属于悦区" : "",
        c.mixedUse ? "混合物业类型，住宅产权需核实" : "",
        c.crossCheck?.status?.includes("售罄")
          ? "另一来源标记住宅售罄"
          : "",
        c.source?.startsWith("resale-xf-") ? "仅采集小区页前 5 条展示挂牌，不计入小区趋势" : "",
        c.missing ? "本次列表未再出现，不能据此判断已售" : "",
        aged(c) ? "超过 3 天未核实 · " + date(c.checkedAt) : c.stale ? "来源未更新，上次记录于 " + date(c.checkedAt) : "",
        !/\d+卫/.test(c.layout) ? "卫生间数量未披露，需确认是否两卫" : "",
        /(?:^|\D)[01]卫/.test(c.layout) ? "来源标为不足两卫，不符合重点户型要求" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const affordable =
        !c.total && !c.areas?.length && c.unitPrice && p.budgetMax
          ? `按此均价，${p.budgetMax} 万约对应 ${number((p.budgetMax * 10000) / c.unitPrice)}㎡，有无该面积房源待核实。`
          : "";
      const map = `https://uri.amap.com/search?keyword=${encodeURIComponent("杭州 " + c.name)}&city=杭州&view=map`;
      const matchNote = group && focus === "all" ? `<p class="candidate-focus">${preferred ? "关注户型 · " + esc(group.label) : "同小区其他房源"}</p>` : "";
      const extra = duplicates.get(c.id) || [];
      const similar = extra.length ? `<details class="candidate-details"><summary>疑似重复 · 另 ${extra.length} 条</summary>${extra.map(x =>
        `<p><a href="${esc(url(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.name)} ↗</a> · ${esc(date(x.checkedAt))}</p>`).join("")}</details>` : "";
      const goal = c.priceBasis==="listing" && c.total && !unavailable(c) ?
        `<label class="home-goal">我的目标价（万元，仅本机）<input type="number" min="0.1" max="100000" step="0.1" inputmode="decimal" data-goal="${esc(c.id)}" value="${esc(goals.get(c.id) || "")}"></label><span class="home-muted" role="status">${esc(goalLabel(c))}</span>` : "";
      const tools = c.priceBasis === "listing" && c.total && !unavailable(c) ?
        `<div class="home-card-top"><span class="home-muted">${esc(unit(c))}</span><button class="text-button" data-track="${esc(c.id)}" aria-pressed="${tracked.has(c.id)}">${tracked.has(c.id) ? "已关注" : "关注"}</button><button class="text-button" data-compare="${esc(c.id)}">加入对比</button></div>` : "";
      return `<article class="candidate-card" tabindex="-1" data-candidate="${esc(c.id)}"><div class="home-card-top"><span class="home-tag">${c.kind === "new" ? "新房" : "二手房"}</span><span class="home-tag ${category(c, p) === "budget" ? "active" : ""}">${esc(change?.label || scopeLabel)}</span></div><h3>${esc(preferred ? group.name : c.name)}</h3><p class="home-muted">${esc([c.source?.startsWith("resale-xf-") ? "幸福里展示" : c.source?.startsWith("resale-iw-") ? "我爱我家" : c.kind === "resale" ? "房天下" : "", c.district, c.region, area(c), height ? floor(c) : "",c.fitment, c.layout.replace(/\s*—.*$/, "")].filter(Boolean).join(" · "))}</p>${matchNote}${focus==="worth" ? `<p class="candidate-focus">${esc(reason(c))}</p>` : ""}<p class="home-price">${esc(q.main)}</p>${tools}<p class="home-quote">${esc(q.note)}</p>${trace(c)}${similar}${caution ? `<p class="home-caution">${esc(caution)}</p>` : ""}<details class="candidate-details unit-info"><summary>房源详情</summary>${c.title ? `<p class="candidate-note">${esc(c.title)}</p>` : ""}${c.unitPrice && c.total ? `<p class="home-quote">参考均价 ${esc(c.unitPrice)} 元/㎡</p>` : ""}${affordable ? `<p class="candidate-note">${esc(affordable)}</p>` : ""}<p class="candidate-note">${esc(c.address || "详细位置请查看来源与地图")}<br>通勤待核实 · ${esc(c.status)}</p>${history(c)}${goal}<div class="candidate-bottom"><div><a href="${esc(url(c.url))}" target="_blank" rel="noopener noreferrer">查看房源 ↗</a> <a href="${esc(map)}" target="_blank" rel="noopener noreferrer">地图 ↗</a></div></div><p class="candidate-observed home-muted">该条检查于 ${esc(date(c.checkedAt))}</p></details></article>`;
    }
    const empty = '<div class="home-empty"><h3>暂无符合筛选的线索</h3><p>可调整上限、查看全部房源或取消“只看有结果的小区”。</p></div>';
    const cards = new Map(items.map(x=>[x.id,x]));
    function populate(group, opening = false) {
      if ((!opening && !group.open) || !group.querySelector("[data-pending]")) return;
      for (const el of group.querySelectorAll("[data-pending]")) el.outerHTML = card(cards.get(el.dataset.candidate));
      updateCompare();
    }
    list.innerHTML = ordered.slice(0, limit).map(group => {
      const {rows, watch: info} = group;
      const activeRows = rows.filter(c => !unavailable(c) && !c.stale && !aged(c));
      const staleRows = rows.filter(c => (c.stale || aged(c)) && !unavailable(c));
      const observations = activeRows.length ? activeRows : staleRows;
      const totals = observations.filter(c => c.priceBasis === "listing" && c.total > 0).map(c => c.total);
      const low = Math.min(...totals), high = Math.max(...totals);
      const sources = providers(info).filter(s => !s.id.startsWith("resale-xf-"));
      const plans = observations.filter(c=>c.priceBasis==="plan" && c.total>0).map(c=>c.total);
      const lower = Math.min(...plans), upper = Math.max(...plans);
      const planLabel = plans.length ? `户型参考 ${number(lower)}${lower===upper ? "" : "–"+number(upper)} 万` : "";
      const range = totals.length ? `挂牌 ${number(low)}${low === high ? "" : "–" + number(high)} 万` :
        rows[0]?.kind === "new" ? planLabel || (rows[0].priceBasis==="plan" ? "户型价格待核" : "楼盘参考报价见详情") : "挂牌信息待核实";
      const count = rows.length ? `${!activeRows.length && staleRows.length ? "上次记录 · " : ""}${observations.length || rows.length} ${rows[0].kind === "new" ? "条楼盘线索" : "套"} · ${range}` :
        sources.length && !sources.some(s => s.ok) ? "本次未能更新" : !feed.updatedAt ? "暂未读取挂牌" :
        scope === "budget" && all.some(c => community(c) === info && !unavailable(c) && amount(c) > p.budgetMax) ?
        "暂无上限内挂牌" : "暂无匹配挂牌";
      const showProfile = info && focus !== "all";
      const sampleTotals = showProfile ? observations.flatMap(c=>H.comparable(c, info).map(s=>s.total)) : [];
      const minSample = Math.min(...sampleTotals), maxSample = Math.max(...sampleTotals);
      const similarRange = sampleTotals.length ? `<span>相近户型历史成交线索 ${minSample}${maxSample===minSample?"":"–"+maxSample} 万</span>` : "";
      const title = showProfile && info.order ? `<small>${String(info.order).padStart(2,"0")}</small> ` : "";
      const projectTag = rows[0]?.kind === "new" ? `<span>${esc([rows[0].district,rows[0].region,sourceById.get(rows[0].source)?.name?.split(" · ")[0]].filter(Boolean).join(" · "))}</span>` : "";
      const spec = showProfile ? `<span>${esc(info.district)} · ${esc(info.label)} · ${heightLabel(info.floors)}</span>` : "";
      return `<details class="candidate-group" data-group="${esc(group.key)}"${open.has(group.key) || focus === info?.id ? " open" : ""}>
        <summary>${title}<strong>${esc(group.name)}</strong>${projectTag}${spec}<span class="${totals.length && activeRows.length ? "has-listing" : ""}">${esc(count)}</span>${similarRange}</summary>
        ${showProfile ? profileCard(info) : ""}
        ${rows.length ? `<div class="home-candidates">${rows.map(c=>`<article class="candidate-card" data-pending data-candidate="${esc(c.id)}"></article>`).join("")}</div>` : ""}
      </details>`;
    }).join("") || empty;
    for (const el of list.querySelectorAll("[data-group]")) {
      el.querySelector("summary").onclick = () => { if (!el.open) populate(el,true); };
      el.ontoggle = () => populate(el);
      populate(el);
    }
    updateCompare();
    for (const el of list.querySelectorAll(".watch-community details"))
      if (expanded.has(el.closest("[data-group]").dataset.group + ":" + (el.dataset.series || el.className))) el.open = true;
    for (const el of list.querySelectorAll(".candidate-details"))
      if (details.has(el.closest("article").dataset.candidate)) el.open = true;
    drawTracked();
    const updates = $("#candidate-changes"), moreOpen = !!updates.querySelector("details.weekly[open]");
    const deltaOpen = !!updates.querySelector("details.since-visit[open]");
    const changeRow = c => `<li><button class="text-button" data-change-id="${esc(c.id)}">${esc(groups.get(groupFor.get(c.id)).name)} · ${esc(area(c))} · ${esc(changes.get(c.id).label)}</button><small>${esc(date(changes.get(c.id).at))}</small></li>`;
    const delta = items.filter(c => !unavailable(c) && !aged(c)).map(c => [c, H.changesSince(c, lastVisit)]).filter(([,labels]) => labels.length);
    const counts = ["新收录","降价","重新出现"].map(key => [key, delta.filter(([,labels]) => labels.includes(key)).length])
      .filter(([,count]) => count).map(([key,count]) => key+" "+count).join(" · ");
    updates.hidden = !recent.length && !delta.length;
    updates.innerHTML = '<h3>近 7 天变化</h3>' + (recent.length ?
      `<ul>${recent.slice(0, 3).map(changeRow).join("")}</ul>${recent.length > 3 ? `<details class="weekly"${moreOpen ? " open" : ""}><summary>其余 ${recent.length - 3} 条变化</summary><ul>${recent.slice(3).map(changeRow).join("")}</ul></details>` : ""}` :
      '<p class="home-muted">当前筛选下暂无新收录或挂牌变化。</p>');
    if (!recent.length) updates.innerHTML = "";
    if (delta.length) updates.insertAdjacentHTML("afterbegin", `<details class="since-visit"${deltaOpen ? " open" : ""}><summary>上次查看后 · ${counts}</summary>
      <p class="home-muted">按当前筛选统计。重新出现表示来源恢复展示该编号，实际在售情况需核实。</p>
      <ul>${delta.map(([c,labels]) => `<li><button class="text-button" data-change-id="${esc(c.id)}">${esc(c.name)} · ${esc(area(c))} · ${labels.join("、")}</button></li>`).join("")}</ul></details>`);
    updates.onclick = event => {
      const id = event.target.closest("[data-change-id]")?.dataset.changeId;
      if (!id) return;
      const index = ordered.findIndex(group => group.key === groupFor.get(id));
      if (index >= limit) { limit = index + 1; render(); }
      const container = [...list.querySelectorAll("[data-group]")].find(el => el.dataset.group === groupFor.get(id));
      if (!container) return;
      container.open = true;
      populate(container);
      const unit = [...list.querySelectorAll("[data-candidate]")].find(el => el.dataset.candidate === id);
      if (!unit) return;
      unit.closest("[data-group]").open = true;
      unit.querySelector(".unit-info").open = true;
      unit.focus({preventScroll: true});
      unit.scrollIntoView({block: "center"});
    };
    $("#candidate-more").hidden = ordered.length <= limit;
    if (ordered.length > limit) $("#candidate-more").textContent = `再看 ${Math.min(12, ordered.length - limit)} 个小区或楼盘`;
    $("#candidate-coverage").textContent =
      feed.coverage + " 每天 09:12 检查，时间为北京时间。";
    $("#candidate-sources").innerHTML = feed.sources
      .slice().sort((a,b)=>Number(a.ok)-Number(b.ok))
      .map(
        (s) =>
          `<p><a href="${esc(url(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.name)} ↗</a> · ${esc(sourceState(s))}</p>`,
      )
      .join("");
  }
  function accept(value) {
    if (
      value?.schema !== 1 ||
      !Array.isArray(value.items) ||
      !Array.isArray(value.sources) ||
      value.items.length > 1000
    )
      throw new Error("房源数据格式暂不可用");
    if (
      !value.items.every(
        (c) =>
          c &&
          typeof c.name === "string" &&
          typeof c.id === "string" &&
          ["new", "resale"].includes(c.kind) &&
          url(c.url),
      )
    )
      throw new Error("房源数据格式暂不可用");
    // Apply the same requirements to old local caches and the public static feed.
    feed = { ...value, items: value.items.filter(H.candidateFits) };
    render();
  }
  async function load() {
    if (loading) return;
    loading = true;
    $("#candidate-refresh").disabled = true;
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(FEED, {
        cache: "no-store",
        signal: controller.signal,
        credentials: "omit",
      });
      if (!response.ok) throw new Error();
      origin = "";
      accept(await response.json());
      const checked = Date.parse(feed.updatedAt);
      if (checked > lastVisit && checked <= Date.now() && feed.items.some(c => !c.missing && !c.stale)) {
        const recordVisit = () => {
          if (document.hidden || $("#home-discover").closest("[hidden]")) return;
          try {
            const previous = Number(localStorage.getItem(visitKey)) || 0;
            if (checked > previous) localStorage.setItem(visitKey, String(checked));
          } catch {}
          document.removeEventListener("visibilitychange", recordVisit);
          window.removeEventListener("hashchange", onTab);
        };
        const onTab = () => requestAnimationFrame(recordVisit);
        document.addEventListener("visibilitychange", recordVisit);
        window.addEventListener("hashchange", onTab);
        recordVisit();
      }
      const raw = JSON.stringify(feed);
      try {
        await (await caches.open(DATA_CACHE)).put(FEED, new Response(raw, { headers: { "Content-Type": "application/json" } }));
        localStorage.removeItem(CACHE);
      } catch {
        try { localStorage.setItem(CACHE, raw); } catch {}
      }
    } catch {
      origin = "连接暂不可用，显示上次结果 · ";
      if (feed.updatedAt) render();
      else
        $("#candidate-message").textContent =
          "暂时无法读取房源，请联网后点“重新读取最新结果”。";
    } finally {
      clearTimeout(timeout);
      loading = false;
      $("#candidate-refresh").disabled = false;
    }
  }
  for (const id of [
    "candidate-listed",
    "candidate-rooms",
    "candidate-confirmed",
    "candidate-community",
    "candidate-budget",
    "candidate-scope",
    "candidate-kind",
    "candidate-area",
    "candidate-region",
  ])
    $("#" + id).addEventListener("change", () => {
      clearTimeout(budgetTimer);
      restoreRegion = "";
      if (id === "candidate-budget" && !$("#candidate-budget").value) $("#candidate-scope").value = "all";
      else if (id === "candidate-budget" && renderedBudget === profile().budgetMax && choice("scope").value === renderedScope) return;
      if (id === "candidate-community") {
        $("#candidate-area").value = "";
        $("#candidate-region").value = "";
        $("#candidate-kind").value = "";
        $("#candidate-listed").checked = false;
        const chosen = $("#candidate-community").value;
        $("#candidate-scope").value = chosen === "comparison" || watch.communities.find((c) => c.id === chosen)?.tier === "comparison" ? "all" : "budget";
      }
      if (id === "candidate-kind" && $("#candidate-kind").value === "new") $("#candidate-community").value = "all";
      if (id === "candidate-area") {
        $("#candidate-region").value = "";
        if ($("#candidate-area").value === "上城") $("#candidate-community").value = "all";
      }
      limit = 12;
      render();
      remember();
    });
  $("#candidate-budget").addEventListener("input", () => {
    clearTimeout(budgetTimer);
    if ($("#candidate-budget").valueAsNumber > 0) {
      $("#candidate-scope").value = "budget";
      limit = 12;
      budgetTimer = setTimeout(() => {render(); remember();}, 160);
    }
  });
  $("#candidate-more").addEventListener("click", () => {
    limit += 12;
    render();
  });
  $("#candidate-refresh").addEventListener("click", load);
  const selector = $("#candidate-community");
  for (const [tier, label] of [["primary","主选"],["comparison","补充"]]) {
    const options = watch.communities.filter(c => c.tier === tier);
    selector.insertAdjacentHTML("beforeend", `<optgroup label="${label} · ${options.length} 个小区">${options.map(c =>
      `<option value="${esc(c.id)}">${c.order ? c.order+" · " : ""}${esc(c.name)}</option>`).join("")}</optgroup>`);
  }
  function restore(config) {
    for (const id of filters) {
      const el = choice(id);
      el.selectedIndex = 0;
      if ([...el.options].some(o=>o.value===config[id])) el.value = config[id];
    }
    restoreRegion = config.region || "";
    choice("listed").checked = !!config.listed;
    lastBudget = config.budget > 0 && config.budget <= 100000 ? Number(config.budget) : watch.defaultBudget;
    choice("budget").value = lastBudget;
  }
  restore(saved);
  $("#reset-homes").onclick = () => { clearTimeout(budgetTimer); restore({}); render(); remember(); };
  $("#candidate-watch-reference").innerHTML =
    `<p class="home-muted">${esc(watch.updatedAt)} 整理 · 以下项目不单独采集。</p>` +
    watch.otherProjects.map(c => `<div class="watch-community"><h3>${esc(c.name)}</h3>
      <p class="home-muted">${esc([c.status,c.district,c.label,c.height].filter(x => x !== "—").join(" · "))}　${references(c.links)}</p>
      ${c.samples.length ? samples(c) : ""}</div>`).join("");
  window.addEventListener("online", load);
  if (!$("#housing-listings")) {
    $("#close-dialog").addEventListener("click", () => $("#info-dialog").close());
    const themeLabel = () => $("#theme-toggle").setAttribute("aria-label",
      document.documentElement.dataset.theme === "dark" ? "切换浅色模式" : "切换深色模式");
    themeLabel();
    $("#theme-toggle").addEventListener("click", () => {
      const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = theme;
      $('meta[name="theme-color"]').content = theme === "dark" ? "#181818" : "#ffffff";
      themeLabel();
      try { localStorage.setItem("zrbac-news-theme", theme); } catch {}
    });
  }
  // Retired shared links must not leave their private fragment visible in this public reader.
  if (/^#sync=/.test(location.hash)) window.history.replaceState(null, "", location.pathname + location.search);
  render();
  window.homeCandidatesReady = (async () => {
    try {
      const cached = localStorage.getItem(CACHE);
      if (cached) {
        origin = "上次结果 · ";
        accept(JSON.parse(cached));
      }
    } catch {}
    if (!feed.updatedAt) {
      try {
        const response = await (await caches.open(DATA_CACHE)).match(FEED);
        if (response?.ok) {
          origin = "上次结果 · ";
          accept(await response.json());
        }
      } catch {}
    }
    if (navigator.onLine !== false) await load();
    else if (feed.updatedAt) { origin = "离线，显示上次结果 · "; render(); }
    else $("#candidate-message").textContent = "尚未保存房源，请联网打开一次。";
  })();
})();
