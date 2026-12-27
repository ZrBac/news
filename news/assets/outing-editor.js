/* Shared, precomputed editorial results. No API requests or credentials here. */
(function () {
  "use strict";
  const validDate = (value) =>
    typeof value === "string" && Number.isFinite(Date.parse(value));
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  function url(value) {
    try {
      const u = new URL(value);
      return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
    } catch (_) { return ""; }
  }
  function dayOf(value) {
    return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);
  }
  function forecast(trip, pick) {
    const region = trip.weather && trip.weather.regions && trip.weather.regions[pick.region];
    return region && Array.isArray(region.days) ? region.days.find((d) => d.date === pick.day) : null;
  }
  const weatherNames = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴", 45: "雾", 48: "雾",
    51: "小雨", 53: "小雨", 55: "小雨", 56: "冻雨", 57: "冻雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪", 80: "阵雨", 81: "阵雨", 82: "强阵雨",
    85: "阵雪", 86: "阵雪", 95: "雷雨", 96: "雷雨", 99: "雷雨",
  };
  const types = { hiking: "爬山", cycling: "骑行", camping: "露营", rainy: "雨天备选",
    market: "市集节庆", culture: "展览演出", outdoor: "户外周边" };
  function profileMarkup(profileOpen) {
    const profile = window.OutingProfile?.snapshot() || {settings:{},records:[]};
    const focused = document.activeElement, form = focused?.closest('[data-outing-settings]');
    const field = focused?.name, caret = typeof focused?.selectionStart==='number'?[focused.selectionStart,focused.selectionEnd]:null;
    const settings = form ? {startArea:form.elements.startArea.value,people:form.elements.people.value,transport:form.elements.transport.value} : profile.settings || {};
    if(form && field) Promise.resolve().then(()=>{const input=document.querySelector(`[data-outing-settings] [name="${field}"]`);input?.focus({preventScroll:true});if(input&&caret)input.setSelectionRange(...caret);});
    return `<details class="outing-profile"${profileOpen?' open':''}><summary>偏好设置</summary>
      <form data-outing-settings><label>出发地<input name="startArea" maxlength="50" value="${esc(settings.startArea||'')}" placeholder="例如：杭州五常"></label><label>人数<input name="people" type="number" min="1" max="10" required value="${esc(settings.people??2)}"></label><label>出行方式<select name="transport"><option value="car"${settings.transport!=='transit'?' selected':''}>自驾</option><option value="transit"${settings.transport==='transit'?' selected':''}>公共交通</option></select></label><button class="text-button" type="submit">保存偏好</button></form></details>`;
  }
  let recordsRender;
  function renderRecords(data,state,formatTime) {
    recordsRender=[data,state,formatTime];
    const root=document.querySelector('#outing-records');if(!root)return;
    root.hidden=state.view!=='local';if(root.hidden)return;
    const target=document.querySelector(state.outingMode==='tonight'?'#outing-now':'#outing-recommendations');
    if(target.nextElementSibling!==root)target.after(root);
    const open=new Set([...root.querySelectorAll('details[open]')].map(d=>d.className));
    const file=root.querySelector('[data-tonight-file]');
    const profile=window.OutingProfile.snapshot(), records=profile.records;
    const journal=window.TonightJournal?.snapshot()||[];
    function list(status,label) {
      const selected=records.filter(r=>r.status===status);
      return `<details class="record-${status}"${open.has('record-'+status)?' open':''}><summary>${label} · ${selected.length}</summary>
        <ul class="outing-records">${selected.map(r=>{
          const place=r.id.startsWith('place:') && window.OutingLibrary.places().find(p=>'place:'+p.id===r.id);
          const href=url(r.url || place?.links?.find(l=>!l.url.includes('uri.amap.com'))?.url);
          return `<li><div>${r.id.startsWith('event:tonight-')?`<button class="text-button" data-tonight-open="${esc(r.id)}">${esc(r.title)}</button>`:place?`<button class="text-button" data-trip-place="${esc(place.id)}">${esc(r.title)}</button>`:href?`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(r.title)} ↗</a>`:`<span>${esc(r.title)}</span>`}
            ${r.area||r.day?`<p class="trip-note">${esc([r.day,r.area].filter(Boolean).join(' · '))}</p>`:''}</div>
            <div class="trip-links">${status==='want'?`<button class="text-button" data-record-visited="${esc(r.id)}">记为去过</button>`:''}<button class="text-button" data-outing-remove="${esc(r.id)}">撤销</button></div></li>`;
        }).join('')}</ul>${selected.length?'':'<p class="trip-note">在推荐或地点卡片上标记后，会出现在这里。</p>'}</details>`;
    }
    root.innerHTML=`<details class="our-outings"${open.has('our-outings')?' open':''}><summary id="outing-records-trigger">我们的记录 <span class="trip-note">${records.length + journal.length} 条</span></summary>
      <p class="trip-note" role="status">${esc(window.OutingProfile.status())}</p>
      ${list('want','想去 / 喜欢')}${list('visited','去过')}
      ${window.NewsTonight?.journalMarkup(open.has('tonight-journal'),formatTime)||''}
      ${profileMarkup(open.has('outing-profile'))}${list('dismiss','不感兴趣')}
      <p id="record-operation-status" class="trip-note" role="status"></p></details>`;
    if(file)root.querySelector('[data-tonight-file]')?.replaceWith(file);
  }
  const fresh = (value, hours, now = Date.now()) => validDate(value) &&
    now - Date.parse(value) >= -300000 && now - Date.parse(value) <= hours * 3600000;
  function bookingEligible(p, now) {
    const appointment = p.needsBooking ?? (p.type === "rainy" && !/书店|图书馆/.test(p.name) &&
      /预约|报名|订场|开课|体验课|工坊|工作坊|球场|木工|陶艺|手作|手工课/.test(p.name + " " + (p.details || "")));
    if (p.discovery || !appointment) return true;
    const proof = p.openingEvidence;
    return !!proof && !!url(proof.url) && fresh(proof.checkedAt, 7 * 24, now) &&
      (proof.booking === true || fresh(proof.publishedOn + "T00:00:00+08:00", 30 * 24, now));
  }
  function campingEligible(p, now) {
    if (p.type !== "camping" && !/露营|营地|野营/.test(p.name || "")) return true;
    const proof = p.campingAccess;
    return !!(proof?.parking && proof.stove && url(proof.url) &&
      fresh(proof.checkedAt, 7 * 24, now) && fresh(proof.publishedAt, 30 * 24, now) &&
      proof.start <= p.day && p.day <= proof.end);
  }
  function sessionAvailable(p, now) {
    return !p.sessionTime || typeof p.sessionTime === "string" && Date.parse(p.day + "T" + p.sessionTime.padStart(5, "0") + ":00+08:00") + 60000 > now;
  }
  function clockSignature(data) {
    const now = Date.now(), trip = data.editorial?.trip;
    const rows = (Array.isArray(trip?.picks) ? trip.picks : []).concat(Array.isArray(trip?.alternatives) ? trip.alternatives : []);
    return JSON.stringify([dayOf(new Date(now).toISOString()), fresh(trip?.weather?.updatedAt,24,now),
      fresh(trip?.weather?.updatedAt,48,now), rows.filter(p => p && typeof p === 'object')
        .map(p => [sessionAvailable(p, now), window.OutingLibrary.newlyAdded(p, now), campingEligible(p, now), bookingEligible(p, now), p.discovery ? fresh(p.verifiedAt,48,now) : !p.dynamic || fresh(p.verifiedAt,7*24,now)])]);
  }
  function decisionLine(p, w, cost, booking, map, stale) {
    const weather = `${stale ? "上次预报 " : ""}${weatherNames[w.code] || "预报"} ${Math.round(w.low)}–${Math.round(w.high)}℃`;
    // Keep source qualifiers (e.g. "部分免费" or "需提前预约"). Never infer
    // a price, available seat or driving time from a district name.
    const short = value => value?.replace(/^(?:费用|参与方式|预约方式|票价)[：:]\s*/, "").split(/[；;。\n]/)[0];
    const price = short(cost), signup = short(booking);
    const facts = [weather];
    if (price && price.length <= 14) facts.push(price);
    else if (cost) facts.push("费用见详情");
    if (signup && signup.length <= 14) facts.push(signup);
    else if (booking || p.bookingUrl || p.needsBooking) facts.push("预约见详情");
    return `<p class="trip-note">${esc(facts.join(" · "))}${map ? ` · <a href="${esc(map)}" target="_blank" rel="noopener noreferrer">查车程 ↗</a>` : ""}</p>`;
  }

  let onlyNew = false, rotationKey = "", previousOrder = [];
  let lastRender, clockState, visiblePicks = new Map();
  function render(data, state, formatTime, rotate = false) {
    lastRender = [data, state, formatTime];
    clockState = clockSignature(data);
    const panel = document.querySelector("#outing-recommendations");
    if (!panel) return;
    const expanded = new Set(Array.from(panel.querySelectorAll(".trip-details[open]"),
      (details) => details.closest("li").dataset.tripKey));
    const moreOpen = !rotate && panel.querySelector("[data-trip-more]")?.getAttribute("aria-expanded") === "true";
    panel.hidden = true;
    delete panel.dataset.awaitingEdition;
    panel.innerHTML = "";
    if (state.view !== "local" || state.outingMode === "tonight") return;
    const trip = data.editorial && data.editorial.trip;
    const now = Date.now(), today = dayOf(new Date(now).toISOString());
    const [start, end] = window.NewsEditorial.weekendDays(today);
    const shortDate = date => date.slice(5).replace("-", "/");
    const heading = `<div class="trip-heading"><h2>本周可选</h2><span>${shortDate(start)}—${shortDate(end)}</span></div>`;
    const unavailable = reason => {
      const action = navigator.onLine ? "可在下方「调整推荐」里重新找一批。" : "联网后可查看更新，离线时可浏览「自己找地方」。";
      panel.hidden = false;
      panel.dataset.awaitingEdition = "true";
      panel.innerHTML = heading + `<p class="trip-note">${esc(reason)}${action}</p>`;
      if (!rotate) window.OutingProfile?.sync(false);
    };
    if (trip?.weekendStart !== start || trip.weekendEnd !== end || !validDate(trip.updatedAt) || !Array.isArray(trip.picks)) {
      const previousEnd = trip?.weekendEnd;
      const previous = /^\d{4}-\d{2}-\d{2}$/.test(previousEnd) && previousEnd < today ? `上期推荐已于 ${shortDate(previousEnd)} 结束。` : "";
      return unavailable(previous + "还未读到本周末的推荐。");
    }
    // Stale forecasts can be read offline with their timestamp, for at most 48h.
    // After that only the existing place references and dated source stories remain.
    if (!validDate(trip.weather?.updatedAt)) return unavailable("本周末的天气预报暂缺。");
    if (!fresh(trip.weather.updatedAt,48,now))
      return unavailable(`本周末的天气预报需要更新，上次获取于 ${formatTime(trip.weather.updatedAt)}。`);
    const stale = now - Date.parse(trip.weather.updatedAt) > 24 * 3600000 || trip.status !== "ok";
    const candidates = trip.picks.concat(trip.alternatives || []).filter((p) => {
      if (!p || typeof p !== "object") return false;
      const weather = forecast(trip, p);
      if (/演唱会|音乐会|协奏曲欣赏|滑板/.test(p.name)) return false;
      if (!p.discovery && /剧院|剧场|话剧|音乐剧/.test(p.name)) return false;
      if (p.discovery && (p.performance || /话剧|舞台剧|音乐剧|脱口秀|即兴喜剧|相声专场|戏剧演出|舞剧/.test(p.name)) &&
          (!p.sessionTime || !(url(p.bookingUrl) || p.facts?.some(f => f.kind === "booking")))) return false;
      return typeof p.name === "string" && typeof p.reason === "string" && p.day >= today && sessionAvailable(p, now) &&
        p.day >= trip.weekendStart && p.day <= trip.weekendEnd && weather &&
        [weather.low, weather.high, weather.rainProbability, weather.rainMm, weather.windKmh, weather.code].every(Number.isFinite) &&
        ((p.setting === "indoor" || (!p.setting && p.type === "rainy")) || (weather.code < 51 && weather.rainProbability < 60 && weather.rainMm < 3 && weather.windKmh < 30) ||
        (p.weatherMode === "rain-break" && p.settingEvidence && [0,1,2,3,51,53,61,80].includes(weather.code) && weather.rainMm < 3 && weather.windKmh < 30)) &&
        (!p.discovery || fresh(p.verifiedAt,48,now)) &&
        (!p.dynamic || fresh(p.verifiedAt,7*24,now)) && campingEligible(p, now) && bookingEligible(p, now) &&
        Array.isArray(p.sources) && p.sources.some(s => url(s.url)) &&
        !window.OutingLibrary.excluded.test(p.name) && !window.OutingProfile?.excludes(p);
    });
    const confirmed = p => Boolean(p.area && p.start && p.end && p.setting && p.setting !== "unknown");
    const profile = window.OutingProfile?.snapshot() || { settings: {}, records: [] };
    const wanted = new Set(profile.records.filter(r => r.status === "want").map(r => r.id));
    const kind = p => p.kind || (/手作|手工|拼豆|陶艺|缝纫/.test(p.name) ? "手作" :
      /书店|图书馆/.test(p.name) ? "阅读" : /剧院|剧场|话剧/.test(p.name) ? "戏剧" : p.type);
    const isNew = p => p.discovery || window.OutingLibrary.newlyAdded(p, now);
    const unique = [...new Map(candidates.map(p => [p.id, p])).values()];
    const freshPicks = unique.filter(isNew);
    const canFilter = freshPicks.length > 0 && freshPicks.length < unique.length;
    const rows = onlyNew && canFilter ? freshPicks : unique;
    const key = JSON.stringify([trip.updatedAt, today, onlyNew, rows.map(p => [p.id, wanted.has(p.id)])]);
    if (key !== rotationKey) previousOrder = [];
    rotationKey = key;
    rows.sort((a,b) => Number(b.day === today) - Number(a.day === today) ||
      Number(wanted.has(b.id)) - Number(wanted.has(a.id)) ||
      Number(!!b.discovery) - Number(!!a.discovery) || Number(confirmed(b)) - Number(confirmed(a)));
    // Keep unseen options ahead of the last three. Recheck the actual pool
    // (including dates, weather and shared feedback) on every local rotation.
    if (previousOrder.length) {
      const order = rotate ? previousOrder.slice(3).concat(previousOrder.slice(0,3)) : previousOrder;
      rows.sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id));
    }
    const suggestions = [], used = new Set(), groups = new Set();
    const group = p => p.type === "rainy" ? kind(p) : p.type || kind(p);
    while (rows.length) {
      if (!(suggestions.length % 3)) { used.clear(); groups.clear(); }
      const choices = rotate && suggestions.length < 3 ? rows.filter(p => !previousOrder.slice(0,3).includes(p.id)) : [];
      const pool = choices.length ? choices : rows;
      const pick = pool.find(p => !groups.has(group(p)) && !used.has(kind(p))) ||
        pool.find(p => !used.has(kind(p))) || pool[0];
      suggestions.push(pick);
      used.add(kind(pick)); groups.add(group(pick));
      rows.splice(rows.indexOf(pick), 1);
    }
    previousOrder = suggestions.map(p => p.id);
    suggestions.length = Math.min(12, suggestions.length);
    visiblePicks = new Map(candidates.map(p => [p.id, p]));
    panel.hidden = false;
    const updated = esc(formatTime(trip.updatedAt));
    const statuses = { visited: "去过", want: "想去", dismiss: "不感兴趣" };
    const cards = (items) => items.map((p, index) => {
      const primary=p.discovery === true;
      const w = forecast(trip, p), region = trip.weather.regions[p.region];
      const links = (Array.isArray(p.sources) ? p.sources : []).filter(s => url(s.url)).slice(0, 2);
      const facts = Array.isArray(p.facts) ? p.facts : [];
      const cost = facts.find(f => f.kind === "cost")?.text;
      const booking = facts.find(f => f.kind === "booking")?.text;
      const record = profile.records.find(r => r.id === p.id);
      const key = JSON.stringify([p.id || p.name, p.day]);
      const reference = p.placeId && /^[a-z0-9-]+$/.test(p.placeId)
        ? `<button class="text-button" data-trip-place="${esc(p.placeId)}">路线与条件</button>` : "";
      const newsLinks = (Array.isArray(p.news) ? p.news : []).filter(n => url(n.url) && validDate(n.publishedAt)).slice(0, 1);
      const description = (primary ? [p.summary, p.novelty, p.details] : [p.details, p.summary, p.news?.[0]?.title])
        .find(text => typeof text === "string" && text.trim() && !/^(?:周[六日]|当天|当日)?降水概率/.test(text));
      const lead = description || (primary ? "具体场次见主办方公告。" : "开放时间与路线见地点资料。");
      const destination = primary ? p.area : p.name;
      const map = url(p.mapUrl) || (destination ? "https://uri.amap.com/search?city=杭州&keyword=" + encodeURIComponent(destination) : "");
      return `<li data-trip-key="${esc(key)}" data-outing-id="${esc(p.id)}"${index >= 3 ? ` data-trip-extra${moreOpen ? "" : " hidden"}` : ""}>
        <p class="trip-kind">${primary?"限时活动":window.OutingLibrary.newlyAdded(p, now)?"新收录":"常设去处"} · ${esc({indoor:"室内",outdoor:"室外",mixed:"含室外区域",unknown:"场地待确认"}[p.setting] || "场地待确认")}${p.weatherMode === "rain-break" ? " · 雨停可去" : ""}</p>
        <h3>${esc(p.name)}</h3><p class="trip-reason">${esc(lead.slice(0,110))}</p>
        <p class="trip-location">${p.day === today ? "今天 · " : ""}${esc(p.day.slice(5).replace('-','/'))}${p.sessionTime ? " " + esc(p.sessionTime) : ""}${p.area && p.name.includes(p.area) ? "" : " · "+esc(p.area || region.name)}</p>
        ${decisionLine(p, w, cost, booking, map, stale)}
        <div class="trip-actions"><details class="trip-details"${expanded.has(key) ? " open" : ""}><summary>详情</summary>
          <p class="trip-weather">${esc(region.name)} · ${esc(p.day.slice(5))} ${esc(weatherNames[w.code] || "天气预报")} ${esc(Math.round(w.low))}—${esc(Math.round(w.high))}℃ · 降水概率 ${esc(w.rainProbability)}%</p>
          <p class="trip-note">预报获取于 ${esc(formatTime(trip.weather.updatedAt))}</p>
          ${p.selection !== "rules" && p.reason !== lead ? `<p><strong>为什么推荐：</strong>${esc(p.reason)}</p>` : ""}

          ${primary && p.settingEvidence ? `<p><strong>场地依据：</strong>${esc(p.settingEvidence)}</p>` : ""}
          ${primary ? `<p><strong>活动日期：</strong>${esc(p.start)}—${esc(p.end)}</p>${p.area ? "" : "<p>详细地点待确认</p>"}
          <p><strong>费用：</strong>${esc(cost || "来源未公布，需确认两人总价")}${cost ? "（原文口径，两人总价以报名页为准）" : ""}</p>
          <p><strong>预约：</strong>${esc(booking || "是否需预约及余位待确认")}</p>` : `<p class="trip-note">常设地点 · 周末开放与余位待确认。${validDate(p.addedAt) ? " 收录于 " + esc(formatTime(p.addedAt)) + "。" : ""}</p>`}
          ${newsLinks.map(n => `<p class="trip-news"><a href="${esc(url(n.url))}" target="_blank" rel="noopener noreferrer">${esc(n.title)} ↗</a><span>报道 ${esc(formatTime(n.publishedAt))}</span></p>`).join("")}
          <div class="trip-links">${reference}${p.bookingUrl && url(p.bookingUrl) ? `<a href="${esc(url(p.bookingUrl))}" target="_blank" rel="noopener noreferrer">预约入口 ↗</a>` : ""}${links.map(l => `<a href="${esc(url(l.url))}" target="_blank" rel="noopener noreferrer">${esc(l.label || "来源原文")} ↗</a>`).join("")}</div>
          ${p.campingAccess ? `<p class="trip-note">${esc(p.campingAccess.parking)} ${esc(p.campingAccess.stove)} <a href="${esc(url(p.campingAccess.url))}" target="_blank" rel="noopener noreferrer">营地安排 ↗</a></p>` : ""}
          ${p.needsBooking && url(p.openingEvidence?.url) ? `<p><a href="${esc(url(p.openingEvidence.url))}" target="_blank" rel="noopener noreferrer">查看预约依据 ↗</a></p>` : ""}
          ${p.verifiedAt ? `<p class="trip-note">来源核对 ${esc(formatTime(p.verifiedAt))}；开放、费用与余位以主办方最新公告为准。</p>` : ""}
          <div class="trip-feedback">${Object.entries(statuses).filter(([value])=>value!=='want').map(([value,label]) => `<button class="text-button" data-outing-feedback="${value}" aria-pressed="${record?.status === value}">${label}</button>`).join("")}</div>
        </details>
        <button class="text-button trip-want" data-outing-feedback="want" aria-pressed="${record?.status==='want'}">${record?.status==='want'?'已想去':'想去'}</button></div>
      </li>`;
    }).join("");
    panel.innerHTML = `${heading}
      <p class="trip-note">${suggestions.length} 个选择 · ${suggestions.filter(p=>p.discovery).length} 个限时活动 · ${updated} 核对${stale?' · 本轮暂未更新完成':''}</p>
      <div class="trip-switch">${suggestions.length > 3 ? '<button class="text-button" data-trip-rotate>换个方向</button>' : ""}
      ${canFilter ? `<button class="text-button" data-trip-new aria-pressed="${onlyNew}">${onlyNew ? "看全部选择" : "只看限时和新收录"}</button>` : ""}</div>
      ${suggestions.length?`<ul class="trip-list trip-discoveries">${cards(suggestions)}</ul>`:'<p class="trip-empty">暂未核实到符合建议、日期和天气条件的安排，可以调整建议或自己找地方。</p>'}
      ${suggestions.length>3?`<button class="text-button" data-trip-more aria-expanded="${moreOpen}">${moreOpen?'收起':`再看 ${suggestions.length-3} 个选择`}</button>`:''}`;
    if (!rotate) window.OutingProfile?.sync(false);
  }
  document.addEventListener("submit", event => {
    if (event.target.matches("[data-outing-settings]")) {
      event.preventDefault(); const f = new FormData(event.target);
      window.OutingProfile?.update({action:"settings",startArea:f.get("startArea").trim(),people:Number(f.get("people")),transport:f.get("transport")});
    }
  });

  document.addEventListener("click", (event) => {
    const feedback = event.target.closest("[data-outing-feedback]");
    if (feedback) {
      const pick = visiblePicks.get(feedback.closest("[data-outing-id]").dataset.outingId);
      if (pick) window.OutingProfile?.mark(pick, feedback.dataset.outingFeedback);
      return;
    }
    const visited = event.target.closest('[data-record-visited]');
    if(visited) {const r=window.OutingProfile.snapshot().records.find(r=>r.id===visited.dataset.recordVisited);if(r)window.OutingProfile.mark({...r,name:r.title},'visited');return;}
    const remove = event.target.closest("[data-outing-remove]");
    if (remove) { window.OutingProfile?.update({action:"remove",id:remove.dataset.outingRemove}); return; }
    if (event.target.closest("[data-trip-rotate]") && lastRender) {
      render(...lastRender, true);
      document.querySelector("[data-trip-rotate]")?.focus({preventScroll:true});
      return;
    }
    if (event.target.closest("[data-trip-new]") && lastRender) {
      onlyNew = !onlyNew;
      render(...lastRender);
      document.querySelector("[data-trip-new]")?.focus({preventScroll:true});
      return;
    }
    const more = event.target.closest("[data-trip-more]");
    if (more) {
      const expanded = more.getAttribute("aria-expanded") === "true";
      const extra = Array.from(document.querySelectorAll("[data-trip-extra]"));
      extra.forEach((row) => { row.hidden = expanded; });
      more.setAttribute("aria-expanded", String(!expanded));
      more.textContent = expanded ? `再看 ${extra.length} 个选择` : "收起";
      return;
    }
  });
  window.addEventListener('tonight-journal-change',()=>{if(recordsRender)renderRecords(...recordsRender);});
  function refreshForTime() {
    if (!document.hidden && lastRender && !document.querySelector('#outing-recommendations')?.hidden &&
        clockState !== clockSignature(lastRender[0])) render(...lastRender);
  }
  document.addEventListener('visibilitychange',refreshForTime);
  window.addEventListener('pageshow',refreshForTime);
  setInterval(refreshForTime,60000);
  Object.assign(window.NewsEditorial, {render, profileMarkup, renderRecords});
})();
