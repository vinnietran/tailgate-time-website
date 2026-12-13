export default function AppearanceButton() {
  const update = (value: string) => {
    try {
      localStorage.setItem("tt.appearance", value);
      window.dispatchEvent(new Event("tt-appearance"));
    } catch {
      document.documentElement.dataset.theme = value === "system"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
        : value;
    }
  };
  let preference = "system";
  try { preference = localStorage.getItem("tt.appearance") ?? preference; } catch { /* Private browsing */ }
  return (
    <label className="appearance" title="Appearance">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <g className="day"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></g>
        <path className="night" d="M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z" />
      </svg>
      <select aria-label="Appearance" defaultValue={preference} onChange={event => update(event.target.value)}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
