// Tiện ích chung cho dashboard.
async function api(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return r.json();
}
const fmt = (v, d = 2) => (v === null || v === undefined) ? "–" : Number(v).toFixed(d);
const qs = (id) => document.getElementById(id);

// Bảng màu chart (dataviz: 1 accent + trạng thái).
const CHART = {
  actual: "#3b9dff", pred: "#f1c40f", band: "rgba(59,157,255,.15)",
  grid: "#2a3a4a", text: "#8b9bad",
};
function lineChart(ctx, labels, datasets, yTitle) {
  return new Chart(ctx, {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: CHART.text } } },
      scales: {
        x: { ticks: { color: CHART.text, maxTicksLimit: 12 }, grid: { color: CHART.grid } },
        y: { title: { display: !!yTitle, text: yTitle, color: CHART.text },
             ticks: { color: CHART.text }, grid: { color: CHART.grid } },
      },
    },
  });
}
