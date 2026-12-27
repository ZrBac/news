window.NewsBrief = function (articles, context) {
  "use strict";
  const {state, dayOf, trendScore, sourceFor} = context;
  const titleKey = a => a.title.replace(/ - [^-]+$/, "").replace(/[\s\p{P}]/gu, "").toLowerCase();
  const eventKey = a => a.briefEvent || window.NewsEditorial?.metadata(a)?.eventId;
  const today = dayOf(Date.now());
  const yesterday = dayOf(Date.now() - 86400000);
  const past = state.date === today ? (state.data.briefArticles || []).filter(a => dayOf(a.publishedAt) === yesterday) : [];
  const headlines = new Set(past.map(titleKey));
  const events = new Set(past.map(eventKey).filter(Boolean));
  const eventSummary = a => {
    const summary = window.NewsEditorial?.metadata(a)?.summary;
    return summary && eventKey(a) ? JSON.stringify([eventKey(a), summary]) : null;
  };
  const knownSummaries = new Set(past.map(eventSummary).filter(Boolean));
  const repeated = new Set(articles.filter(a => (headlines.has(titleKey(a)) ||
    (events.has(eventKey(a)) && knownSummaries.has(eventSummary(a)))) &&
    dayOf(a.publishedAt) === today && a.briefPriority !== 3 && !trendScore(a)).map(a => a.id));
  const repeats = a => repeated.has(a.id);
  const promotion = /限时抢购|低至[0-9一二三四五六七八九]+折|领券立减|点击抢购|招商加盟|品牌软文|优惠码|企业供稿|推广合作/;
  const campaign = /品牌发布会圆满|携手共创|重磅招商|荣耀斩获|助力企业转型|品牌焕新|引领行业新|获评年度|实力登榜|限时特惠|值得买|直降\d+元|京东到手价/;
  articles = articles.filter(a => a.briefPriority === 3 || !(promotion.test(a.title) || campaign.test(a.title)));
  const rank = (article) => {
    const meta = window.NewsEditorial?.metadata(article);
    if (article.briefPriority === 3) return 3;
    if (article.briefPriority === 0) return 0;
    if (meta?.isBackground === true) return -1;
    return Number.isInteger(meta?.priority) && meta.priority >= 0 && meta.priority <= 3 ? meta.priority : 1;
  };
  // Group after ranking so a lower-priority follow-up cannot hide the main
  // announcement when it becomes the newest report of the same event.
  articles = [...articles].sort((a, b) => Number(repeats(a)) - Number(repeats(b)) || rank(b) - rank(a) || trendScore(b) - trendScore(a) ||
    Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  if (window.NewsEditorial)
    articles = window.NewsEditorial.group(articles, titleKey);
  const seen = new Set();
  articles = articles.filter((a) => {
    const title = titleKey(a);
    if (seen.has(title)) return false;
    seen.add(title);
    return true;
  });
  const fresh = articles.filter(a => !repeats(a));
  if (fresh.filter(a => rank(a) > 0).length >= 10) articles = fresh;
  // Reserve a few leading places for major events, even when several belong
  // to one category. Fill the rest with a broad reading selection.
  const selected = articles.filter((a) => rank(a) >= 3).slice(0, 3);
  const selectedIds = new Set(selected.map((a) => a.id));
  const represented = new Set(selected.map((a) => a.category));
  // Up to five distinct hot events, at most two per category. These are
  // already grouped above; multiple reports never consume separate places.
  let hotCount = selected.filter(a => trendScore(a) >= 16).length;
  const hotCategories = {};
  for (const article of selected.filter(a => trendScore(a) >= 16))
    hotCategories[article.category] = (hotCategories[article.category] || 0) + 1;
  const publisher = article => {
    // Count a direct feed and a hot-list reprint by the same publisher together.
    const label = article.title.match(/ - ([^-]{2,30})$/)?.[1];
    const name = /^(?:hot-discovery|google-|gnews-)/.test(article.sourceId) && label
      ? label : sourceFor?.(article)?.name || article.sourceId;
    return String(name).replace(/ · 热榜补充$/, "").replace(/\s+/g,"").toLowerCase();
  };
  const hotSources = Object.create(null);
  for (const article of selected)
    hotSources[publisher(article)] = (hotSources[publisher(article)] || 0) + 1;
  for (const article of [...articles].sort((a, b) => trendScore(b) - trendScore(a) || rank(b) - rank(a))) {
    if (hotCount >= 5) break;
    if (selectedIds.has(article.id) || rank(article) < 1 || trendScore(article) < 16 ||
        (hotCategories[article.category] || 0) >= 2 || (hotSources[publisher(article)] || 0) >= 2) continue;
    selected.push(article);
    selectedIds.add(article.id);
    represented.add(article.category);
    hotCount++;
    hotCategories[article.category] = (hotCategories[article.category] || 0) + 1;
    hotSources[publisher(article)] = (hotSources[publisher(article)] || 0) + 1;
  }
  const enough = articles.filter(a=>rank(a)>0).length >= 10;
  const queues = [
    "general",
    "finance",
    "livelihood",
    "tech",
    "ai",
    "models",
    "entertainment",
    "gaming",
    "sports",
    "housing",
  ]
    .sort((a, b) => Number(represented.has(a)) - Number(represented.has(b)))
    .map((category) => articles.filter((a) => a.category === category && !selectedIds.has(a.id) && (!enough || rank(a)>0)))
    .filter((queue) => queue.length);
  // If more than ten categories have news, rotate the starting category by
  // calendar date so the last section is not permanently left out.
  if (queues.length > 10) {
    const offset =
      Math.floor(
        Date.parse((state.date || dayOf(Date.now())) + "T00:00:00Z") /
          86400000,
      ) % queues.length;
    queues.push(...queues.splice(0, offset));
  }
  // Heat breaks ties within a category; category rotation and public notices
  // still determine the mix. This is not a reproduction of any platform rank.
  while (selected.length < 10 && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (!q.length || selected.length >= 10) continue;
      const best = q.findIndex(a => (hotSources[publisher(a)] || 0) < 2);
      if (best < 0 && queues.some(rows => rows.some(a => (hotSources[publisher(a)] || 0) < 2))) continue;
      const [article] = q.splice(best < 0 ? 0 : best, 1);
      selected.push(article);
      hotSources[publisher(article)] = (hotSources[publisher(article)] || 0) + 1;
    }
  }
  return selected.map(a => events.has(eventKey(a)) && !headlines.has(titleKey(a)) && !knownSummaries.has(eventSummary(a)) && dayOf(a.publishedAt) === today
    ? {...a, followUp:true} : a);
};
