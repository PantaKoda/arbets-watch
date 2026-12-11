// Runs in <head> before the stylesheet paints anything, so a saved theme shows from the first frame (no flash of the
// default). The CSP allows no inline script, hence a file of its own. It only reads this device's choice and sets two
// attributes on <html>; src/theme.ts takes over once the app runs. Keep the storage key and format in step with it.
(function () {
  var root = document.documentElement;
  var saved = {};
  try {
    saved = JSON.parse(window.localStorage.getItem("arbetswatch.theme") || "{}") || {};
  } catch (e) {
    saved = {};
  }
  var mode = saved.mode === "light" || saved.mode === "dark" ? saved.mode : null;
  if (!mode) {
    mode = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  var name = mode === "dark" ? saved.dark : saved.light;
  if (typeof name !== "string" || !/^[a-z]{1,20}$/.test(name)) {
    name = mode === "dark" ? "night" : "daylight";
  }
  root.setAttribute("data-mode", mode);
  root.setAttribute("data-theme", mode + "-" + name);
})();
