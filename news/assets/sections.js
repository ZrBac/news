/* Load an optional section once per edition, including on a direct deep link. */
(() => {
  "use strict";
  const assets = new Map();
  const preloadHints = new Map();
  const packets = new Map();
  const assetJobs = new Map();
  const active = new WeakMap();
  const stale = new WeakMap();
  const supplemental = {models:"modelReleases", gaming:"gamingArticles", tech:"techAlternates"};
  const keys = {
    ...Object.fromEntries(Object.entries(supplemental).map(([view, key]) => [view, [key]])),
    local: ["weekendArticles", "weekendGuide", "eveningWeather", "placeUpdates", "editorial"],
    tonight: ["eveningWeather", "editorial"], weekend: ["editorial"],
    library: ["weekendArticles", "weekendGuide", "placeUpdates", "editorial", "outingSources"],
    housing: ["housingArticles", "housingPrices", "housingSources"], exchange: ["exchangeRates"]
  };
  function asset(url) {
    if (!assets.has(url)) {
      const css = url.endsWith(".css");
      const el = document.createElement(css ? "link" : "script");
      if (css) { el.rel = "stylesheet"; el.href = url; }
      else { el.async = false; el.src = url; }
      assets.set(url, new Promise((resolve, reject) => {
        el.onload = resolve;
        el.onerror = () => { el.remove(); assets.delete(url); reject(new Error("栏目资源暂未加载")); };
        document.head.append(el);
      }));
    }
    return assets.get(url);
  }
  async function scripts(view) {
    const urls = [...document.querySelectorAll('meta[data-section-asset~="' + view + '"]')].map(meta => meta.content);
    // Fetch the selected section together on high-latency connections. Execute
    // scripts in dependency order so a partial failure remains retryable.
    for (const url of urls.slice(1)) {
      if (assets.has(url) || preloadHints.has(url)) continue;
      const hint = document.createElement("link");
      hint.rel = "preload";
      hint.as = url.endsWith(".css") ? "style" : "script";
      hint.href = url;
      preloadHints.set(url, hint);
      document.head.append(hint);
    }
    for (const url of urls) {
      try { await asset(url); }
      finally { preloadHints.get(url)?.remove(); preloadHints.delete(url); }
    }
    if (navigator.serviceWorker) navigator.serviceWorker.ready.then(reg =>
      reg.active?.postMessage({type:"CACHE_SECTION", section:view})).catch(() => {});
  }
  function assetsFor(view) {
    if (!assetJobs.has(view)) {
      const job = scripts(view).then(() => { assetJobs.set(view, null); },
        error => { assetJobs.delete(view); throw error; });
      assetJobs.set(view, job);
    }
    return assetJobs.get(view);
  }
  function validPath(view, path) {
    return typeof path === "string" && path.startsWith("/data/" + view + ".") &&
      /^\/data\/[a-z]+\.[a-f0-9]{16}\.json$/.test(path);
  }
  async function packet(view, path, request) {
    if (!validPath(view, path))
      throw new Error("栏目地址无效");
    if (!packets.has(path)) {
      const job = (async () => {
        const key = "news-section-data:" + view;
        let saved;
        try { saved = JSON.parse(localStorage.getItem(key)); } catch (_) {}
        if (saved?.path === path && saved.value) return saved;
        if (!navigator.onLine && saved?.value) return saved;
        const value = await request(path, {}, 15000);
        if (!value || typeof value !== "object" || Array.isArray(value) ||
            (supplemental[view] && !Array.isArray(value[supplemental[view]])))
          throw new Error("栏目数据无效");
        try { localStorage.setItem(key, JSON.stringify({path, value})); } catch (_) {}
        return {path, value};
      })();
      packets.set(path, job);
      job.then(result => { if (result.path !== path) packets.delete(path); }, () => packets.delete(path));
    }
    return packets.get(path);
  }
  function prepare(view, data, request) {
    if (!keys[view] || !data) return null;
    if (supplemental[view] && (!data.sections?.[view] || data.toolOnly)) return null;
    let jobs = active.get(data);
    if (!jobs) { jobs = new Map(); active.set(data, jobs); stale.set(data, new Set()); }
    const old = stale.get(data);
    if (navigator.onLine && old.delete(view)) jobs.delete(view);
    if (!jobs.has(view)) {
      const path = data.sections?.[view];
      const job = Promise.all([supplemental[view] ? null : assetsFor(view), path ? packet(view, path, request) : null]).then(([, result]) => {
        const section = result?.value;
        if (result && result.path !== path) old.add(view);
        if (section) for (const key of keys[view]) {
          if (!(key in section)) continue;
          if (key === "editorial") data.editorial = {...data.editorial, ...section.editorial};
          else if (key === "outingSources" && data.toolOnly) data.sources = section[key];
          else data[key] = section[key];
        }
        jobs.set(view, null);
      }).catch(error => { jobs.delete(view); throw error; });
      jobs.set(view, job);
    }
    return jobs.get(view);
  }
  function newsSnapshot(data) {
    if (!data.sections) return data;
    const snapshot = {...data, editorial:{...data.editorial}};
    for (const [view, fields] of Object.entries(keys)) {
      if (!data.sections[view]) continue;
      if (supplemental[view]) {
        // Keep the small list from the initial packet. Full lists already
        // have their own per-section offline store.
        const key = supplemental[view];
        const known = new Set([...data.articles, ...(data.briefArticles || [])].map(a => a.id));
        if (Array.isArray(data[key])) snapshot[key] = data[key].filter(a => known.has(a.id));
        continue;
      }
      for (const field of fields) if (field !== "editorial") delete snapshot[field];
    }
    if (data.sections.local)
      for (const key of ["trip","tonight","tonightHome","placeCatalog","research"]) delete snapshot.editorial[key];
    return snapshot;
  }
  window.NewsSections = {prepare, assetsFor, validPath, newsSnapshot, isStale: (view, data) => stale.get(data)?.has(view)};
})();
