// Sets language and direction before the first paint, so Arabic never flashes left-to-right.
// (External file because the Content-Security-Policy forbids inline scripts.)
(function () {
  var saved = null;
  try { saved = localStorage.getItem("walashy.locale"); } catch (e) {}
  // Saudi market: Arabic unless the browser is set to English.
  var lang = saved || ((navigator.language || "ar").toLowerCase().indexOf("en") === 0 ? "en" : "ar");
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
})();
