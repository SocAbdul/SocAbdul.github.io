
(() => {
  let theme = null;
  try { theme = localStorage.getItem("markdrop-theme"); } catch {}
  if (theme !== "dark" && theme !== "light") theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
})();
