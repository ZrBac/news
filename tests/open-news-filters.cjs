module.exports = async function openNewsFilters(page) {
  const button = page.locator("#outing-filter-toggle");
  if (await button.isVisible() && await button.getAttribute("aria-expanded") === "false")
    await button.click();
};
