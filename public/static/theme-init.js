/* Set the theme before first paint. Kept separate because the page's CSP
   forbids inline scripts. */
(() => {
  try {
    const saved = localStorage.getItem("openlib-theme");
    const wantsDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.dataset.theme =
      saved === "light" || saved === "dark" ? saved : wantsDark ? "dark" : "light";
  } catch {
    document.documentElement.dataset.theme = "light";
  }
})();
