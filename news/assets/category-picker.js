window.initNewsCategories = function ($, escape) {
  "use strict";
  let revealedCategory = null;
  let revealedWidth = 0;
  function revealCategory() {
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    const group = $(".filter-categories");
    const selected = group.querySelector(".selected");
    if (selected === revealedCategory && group.clientWidth === revealedWidth)
      return;
    revealedCategory = selected;
    revealedWidth = group.clientWidth;
    if (selected)
      group.scrollLeft = Math.max(
        0,
        selected.offsetLeft - (group.clientWidth - selected.offsetWidth) / 2,
      );
  }
  window.addEventListener("resize", revealCategory);
  function setupCategoryPicker() {
    const group = $(".filter-categories"), toggle = $("#category-more"), picker = $("#category-picker");
    const tabs = [...group.querySelectorAll("[data-filter]")];
    const pinsKey = "news-top-categories-v1";
    let pins = [];
    try {
      const saved = JSON.parse(localStorage.getItem(pinsKey));
      if (Array.isArray(saved)) pins = [...new Set(saved)].filter(k=>tabs.some(t=>t.dataset.filter===k)).slice(0,3);
    } catch {}
    // Keep tabs stable during reading. Reorder only on the next visit or pin change.
    const visitsKey = "news-recent-categories-v1";
    let visits = [];
    try {
      const saved = JSON.parse(localStorage.getItem(visitsKey));
      if (Array.isArray(saved)) visits = saved.slice(-30).filter(k => tabs.some(t => t.dataset.filter === k));
    } catch {}
    group.addEventListener("click", event => {
      const key = event.target.closest("[data-filter]")?.dataset.filter;
      if (!key) return;
      visits = visits.concat(key).slice(-30);
      try { localStorage.setItem(visitsKey, JSON.stringify(visits)); } catch {}
    });
    function draw() {
      const rank = tab => {
        const key = tab.dataset.filter, count = visits.filter(k => k === key).length;
        return pins.includes(key) ? pins.indexOf(key) : count >= 2 ? 34 - count : 34;
      };
      group.append(...[...tabs].sort((a,b)=>rank(a)-rank(b)));
      $("#category-options").innerHTML = tabs.map(tab => {
        const key = tab.dataset.filter, active = pins.includes(key), name = escape(tab.textContent.trim());
        return `<div><button data-pick="${key}">${name}</button><button data-pin="${key}" aria-label="${active?"取消置顶":"置顶"}${name}" aria-pressed="${active}" ${!active && pins.length===3?"disabled":""}>${active?"★":"☆"}</button></div>`;
      }).join("");
      revealedCategory = null;
      group.scrollLeft = 0;
      revealCategory();
    }
    function show(open) {
      picker.hidden = !open;
      toggle.setAttribute("aria-expanded",String(open));
    }
    toggle.onclick = () => show(picker.hidden);
    picker.onclick = event => {
      const {pin,pick} = event.target.dataset;
      if (pin) {
        pins = pins.includes(pin) ? pins.filter(k=>k!==pin) : pins.concat(pin).slice(0,3);
        try { localStorage.setItem(pinsKey,JSON.stringify(pins)); } catch {}
        draw();
        picker.querySelector(`[data-pin="${pin}"]`).focus({preventScroll:true});
      }
      if (pick) {
        show(false);
        const tab = tabs.find(t=>t.dataset.filter===pick);
        tab.click();
        tab.focus({preventScroll:true});
      }
    };
    document.addEventListener("click",e=>{
      if (!picker.hidden && !picker.contains(e.target) && e.target !== toggle && !e.target.dataset.pin) show(false);
    });
    picker.onkeydown = e => { if (e.key === "Escape") {show(false); toggle.focus();} };
    draw();
  }
  setupCategoryPicker();
  return revealCategory;
};
