// Pre-existing device credentials for browser tests with a mocked sync service.
module.exports = (token = "test-verified-outing-device-" + "a".repeat(20)) => {
  document.addEventListener("readystatechange", () => {
    const endpoint = document.querySelector('meta[name="news-refresh-endpoint"]')?.content;
    if (endpoint) localStorage.setItem("news-outing-device-v1:" + endpoint, token);
  }, {once:true});
};
