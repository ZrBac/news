/* Shared, precomputed editorial results. No API requests or credentials here. */
(function () {
  "use strict";
  const validDate = (value) =>
    typeof value === "string" && Number.isFinite(Date.parse(value));
  function url(value) {
    try {
      const u = new URL(value);
      return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
    } catch (_) { return ""; }
  }
  function metadata(article) {
    const e = article.editorial;
    return e && /^event-[a-f0-9]{24}$/.test(e.eventId) &&
      typeof e.summary === "string" && e.summary.length <= 120 && validDate(e.updatedAt) ? e : null;
  }
  function detail(article) {
    const d = article.newsDetail;
    if (!d || !/^news-details-v[12]$/.test(d.revision) ||
        typeof d.summary !== "string" || d.summary.length < 16 || d.summary.length > 150 ||
        !validDate(d.updatedAt) || !/^[a-f0-9]{24}$/.test(d.inputHash)) return null;
    try {
      const original = new URL(article.originalUrl || article.url);
      if (!["http:", "https:"].includes(original.protocol) || original.username || original.password ||
          (original.port && !["80", "443"].includes(original.port))) return null;
      original.port = "";
      original.protocol = "https:";
      original.hash = "";
      for (const key of [...original.searchParams.keys()])
        if (/^utm_|^(fbclid|gclid)$/i.test(key)) original.searchParams.delete(key);
      return url(d.sourceUrl) === original.href ? d : null;
    } catch (_) { return null; }
  }
  function group(articles, titleKey) {
    const owners = new Map(), topics = new Map(), parents = articles.map((_, i) => i);
    const root = (index) => {
      while (parents[index] !== index) {
        parents[index] = parents[parents[index]];
        index = parents[index];
      }
      return index;
    };
    // A topic shared across publishers also joins separate cached AI groups.
    // Resolve all links before rendering so a bridging report cannot leave
    // two cards for the same event depending on input order.
    articles.forEach((article, index) => {
      const e = metadata(article);
      const key = /^(?:notice-(?:holidays|tax-confirm)-20\d{2}|notice-rail-invoice-20\d{2}-\d{2}-\d{2}|space-return-\d{1,3})$/.test(article.briefEvent || "")
        ? article.briefEvent : article.outingGroup || (e ? e.eventId : titleKey(article));
      const keys = ['group:' + key, 'title:' + titleKey(article)];
      const original = url(article.originalUrl || article.url);
      if (original) {
        const link = new URL(original);
        if (link.hostname !== "news.google.com" && (link.pathname !== "/" || link.search))
          keys.push("original:" + original.split("#")[0]);
      }
      for (const signal of Array.isArray(article.trend) ? article.trend : []) {
        if (!signal || !['baidu', 'weibo', 'thepaper', 'cls-hot'].includes(signal.platform) ||
            !validDate(signal.asOf) || !Number.isInteger(signal.rank) || signal.rank < 1 || signal.rank > 30) continue;
        const identity = /^[a-f0-9]{16}$/.test(signal.topicId || '') ? signal.topicId : signal.rank;
        keys.push(`trend:${signal.platform}:${signal.asOf}:${identity}`);
        if (typeof identity === "string" && validDate(article.publishedAt)) {
          const topic = signal.platform + ":" + identity;
          const at = Date.parse(article.publishedAt);
          const windows = topics.get(topic) || [];
          let span = windows.find(w => Math.max(at, w.end) - Math.min(at, w.start) <= 36 * 3600000);
          if (!span) {
            span = {key: "topic:" + topic + ":" + at, start: at, end: at};
            windows.push(span);
            topics.set(topic, windows);
          }
          span.start = Math.min(at, span.start);
          span.end = Math.max(at, span.end);
          keys.push(span.key);
        }
      }
      for (const identity of keys) {
        if (owners.has(identity)) {
          const a = root(index), b = root(owners.get(identity));
          parents[Math.max(a, b)] = Math.min(a, b);
        } else owners.set(identity, index);
      }
    });
    const groups = new Map();
    articles.forEach((article, index) => {
      const key = root(index);
      if (!groups.has(key)) groups.set(key, {...article, reports: []});
      const item = groups.get(key);
      const seen = new Set([item.id, ...item.reports.map(a => a.id)]);
      for (const report of [article, ...(article.reports || [])]) {
        if (!seen.has(report.id)) {
          item.reports.push(report);
          seen.add(report.id);
        }
      }
    });
    return [...groups.values()];
  }
  function weekendDays(today) {
    const start = new Date(today + "T12:00:00Z");
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) + 5);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
  }
  window.NewsEditorial = {metadata, detail, group, weekendDays};
})();
