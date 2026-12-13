// Resolve before the first paint, including on standalone invitation and policy pages.
(() => {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let choice;
    try { choice = localStorage.getItem("tt.appearance"); } catch { /* Storage may be disabled. */ }
    const theme = choice === "light" || choice === "dark" ? choice : dark.matches ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
  };
  apply();
  dark.addEventListener?.("change", apply);
  window.addEventListener("storage", apply);
  window.addEventListener("tt-appearance", apply);
})();
