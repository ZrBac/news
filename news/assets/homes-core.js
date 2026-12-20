/* Shared rules for public home candidates. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HomeBook = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";
  function candidateFits(candidate) {
    const areas = candidate?.areas,
      layout = candidate?.layout;
    if (
      !Array.isArray(areas) ||
      areas.length !== 2 ||
      !areas.every(Number.isFinite) ||
      areas[0] < 110 ||
      areas[1] < areas[0] ||
      typeof layout !== "string"
    )
      return false;
    const numerals = {
      零: 0,
      〇: 0,
      一: 1,
      二: 2,
      两: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
    };
    const text = layout.replace(/[零〇一二两三四五六七八九十]+/g, (n) =>
      String(numerals[n] ?? 0),
    );
    const pattern =
      /(\d+(?:\.\d+)?(?:\s*[-–—~/、至到]\s*\d+(?:\.\d+)?)*)\s*(?:室|居)/g;
    const rooms = [];
    let match;
    while ((match = pattern.exec(text)))
      rooms.push(...match[1].match(/\d+(?:\.\d+)?/g).map(Number));
    return (
      rooms.length > 0 && rooms.every((n) => Number.isInteger(n) && n >= 3)
    );
  }
  const normalize = (value) => String(value || "").replace(/[\s·（）()【】]/g, "");
  function watchCommunity(candidate, communities) {
    if (candidate.kind !== "resale") return null;
    const name = normalize(candidate.name), title = normalize(candidate.title);
    return communities.find((c) => {
      if (candidate.district && c.district !== candidate.district) return false;
      if (c.excludeAliases?.some(alias => name.includes(alias) || title.includes(alias))) return false;
      if (c.aliases.some(alias => name.includes(alias))) return true;
      // A neighbouring project mentioned in an advert isn't a phase match.
      return c.parent && name.includes(c.parent) && c.aliases.some(alias =>
        title.includes(alias) && !/(近|旁|对面|隔壁|毗邻)$/.test(title.split(alias)[0]));
    }) || null;
  }
  function buildingFloors(candidate) {
    // "低楼层" and "住 11 楼" say nothing about the building's total height.
    const match = String(candidate.title || "").match(/(?:总(?:楼高|高|层数|共)|共)\s*[:：]?\s*(\d{1,2})\s*层|(?:低|中|高|\d+)楼?层?\s*[／/]\s*(\d{1,2})\s*层/);
    return Number(match?.[1] || match?.[2]) || null;
  }
  function watchTarget(candidate, community) {
    if (!community || !candidateFits(candidate) || candidate.mixedUse) return null;
    if (/(?:^|\D)[01一]卫/.test(candidate.layout)) return null;
    const text = normalize(candidate.name) + normalize(candidate.title);
    if (/联排|别墅|叠墅|跃层|复式|排屋|商住两用/.test(text)) return null;
    const floors = buildingFloors(candidate);
    // No list-page claim can verify private lift access.
    if (floors && (floors > 19 || (community.floors && !community.floors.includes(floors)))) return null;
    if (community.garden && (/高层/.test(text) || (!floors && !/洋房/.test(text)))) return null;
    const rooms = Number(candidate.layout.match(/(\d+)\s*(?:室|居)/)?.[1]);
    return community.targets.find((t) => candidate.areas[0] >= t.areas[0] &&
      candidate.areas[1] <= t.areas[1] && t.rooms.includes(rooms)) || null;
  }
  function recentChange(candidate, asOf = Date.now()) {
    if (candidate.missing || candidate.stale) return null;
    const recent = value => {
      const time = Date.parse(value);
      return Number.isFinite(time) && time <= asOf && asOf - time < 7 * 86400000;
    };
    const events = (candidate.history || []).filter(e => recent(e.at))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    if (events.length) {
      const priceEvent = events.find(e => e.changes?.total);
      const amount = priceEvent?.changes.total;
      if (candidate.priceBasis === "listing" && Number.isFinite(amount?.from) && Number.isFinite(amount?.to) &&
          amount.to > 0 && amount.to < amount.from && candidate.total === amount.to)
        return {at: priceEvent.at, label: "挂牌降 " + Number((amount.from - amount.to).toFixed(2)) + " 万", rank: 0};
      return {at: events[0].at, label: "来源信息有变化", rank: 2};
    }
    return recent(candidate.firstSeen) ? {at: candidate.firstSeen, label: "新收录", rank: 1} : null;
  }
  return { candidateFits, watchCommunity, watchTarget, buildingFloors, recentChange };
});
