/**
 * 主题预加载：在样式表生效前写入 data-theme，避免刷新闪白。
 * 独立文件以便 CSP 不需要放开 inline script。
 */
(function () {
  try {
    var raw = localStorage.getItem("zonehot.settings.v1");
    var theme = raw ? (JSON.parse(raw).theme || "light") : "light";
    document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
  } catch (error) {
    document.documentElement.dataset.theme = "light";
  }
})();
