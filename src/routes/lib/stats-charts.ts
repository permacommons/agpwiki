import { escapeHtml } from '../../render.js';

const WIDTH = 720;
const HEIGHT = 220;
const PAD = { top: 12, right: 12, bottom: 28, left: 48 };
const PLOT_W = WIDTH - PAD.left - PAD.right;
const PLOT_H = HEIGHT - PAD.top - PAD.bottom;

/** A round upper bound and step for the value axis. */
export const niceScale = (max: number, ticks = 4) => {
  if (max <= 0) return { top: ticks, step: 1 };
  const rough = max / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(m => m * magnitude).find(candidate => candidate >= rough) ?? 10 * magnitude;
  return { top: Math.ceil(max / step) * step, step };
};

const y = (value: number, top: number) => PAD.top + PLOT_H - (value / top) * PLOT_H;

const renderAxes = (days: string[], top: number, step: number, formatDay: (day: string) => string, formatNumber: (n: number) => string) => {
  const grid: string[] = [];
  for (let value = 0; value <= top; value += step) {
    const yy = y(value, top).toFixed(1);
    grid.push(
      `<line class="stats-chart-grid" x1="${PAD.left}" x2="${WIDTH - PAD.right}" y1="${yy}" y2="${yy}"/>`,
      `<text class="stats-chart-label" x="${PAD.left - 6}" y="${yy}" text-anchor="end" dominant-baseline="middle">${escapeHtml(
        formatNumber(value)
      )}</text>`
    );
  }
  const every = Math.max(1, Math.ceil(days.length / 6));
  const slot = PLOT_W / days.length;
  days.forEach((day, index) => {
    if (index % every !== 0 && index !== days.length - 1) return;
    if (index === days.length - 1 && index % every !== 0 && index % every < every / 2) return;
    const x = (PAD.left + slot * (index + 0.5)).toFixed(1);
    grid.push(
      `<text class="stats-chart-label" x="${x}" y="${HEIGHT - 8}" text-anchor="middle">${escapeHtml(formatDay(day))}</text>`
    );
  });
  return grid.join('');
};

const renderDataTable = (
  tableLabel: string,
  dayLabel: string,
  headers: string[],
  days: string[],
  columns: number[][],
  formatDay: (day: string) => string,
  formatNumber: (n: number) => string
) => `<details class="stats-chart-table"><summary>${escapeHtml(tableLabel)}</summary>
<table class="stats-table"><thead><tr><th scope="col">${escapeHtml(dayLabel)}</th>${headers
  .map(header => `<th scope="col" class="stats-number">${escapeHtml(header)}</th>`)
  .join('')}</tr></thead><tbody>${days
  .map(
    (day, index) =>
      `<tr><td>${escapeHtml(formatDay(day))}</td>${columns
        .map(column => `<td class="stats-number">${escapeHtml(formatNumber(column[index] ?? 0))}</td>`)
        .join('')}</tr>`
  )
  .join('')}</tbody></table></details>`;

interface ChartBase {
  label: string;
  days: string[];
  formatDay: (day: string) => string;
  formatNumber: (n: number) => string;
  tableLabel: string;
  dayLabel: string;
}

/** Daily counts as bars, with the numbers in a table underneath. */
export const renderBarChart = ({ label, days, values, viewsLabel, ...base }: ChartBase & { values: number[]; viewsLabel: string }) => {
  const { top, step } = niceScale(Math.max(0, ...values));
  const slot = PLOT_W / Math.max(1, days.length);
  const barWidth = Math.max(1, slot * 0.72);
  const bars = values
    .map((value, index) => {
      const x = PAD.left + slot * index + (slot - barWidth) / 2;
      const yy = y(value, top);
      return `<rect class="stats-chart-bar" x="${x.toFixed(1)}" y="${yy.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${(
        PAD.top + PLOT_H - yy
      ).toFixed(1)}"><title>${escapeHtml(`${base.formatDay(days[index])}: ${base.formatNumber(value)}`)}</title></rect>`;
    })
    .join('');
  return `<figure class="stats-chart">
<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeHtml(label)}">${renderAxes(
    days,
    top,
    step,
    base.formatDay,
    base.formatNumber
  )}${bars}</svg>
${renderDataTable(base.tableLabel, base.dayLabel, [viewsLabel], days, [values], base.formatDay, base.formatNumber)}
</figure>`;
};

/** Daily counts of a few series as lines, with a legend and the numbers in a table. */
export const renderLineChart = ({
  label,
  days,
  series,
  ...base
}: ChartBase & { series: Array<{ name: string; className: string; values: number[] }> }) => {
  const { top, step } = niceScale(Math.max(0, ...series.flatMap(entry => entry.values)));
  const slot = PLOT_W / Math.max(1, days.length);
  const lines = series
    .map(entry => {
      const points = entry.values
        .map((value, index) => `${(PAD.left + slot * (index + 0.5)).toFixed(1)},${y(value, top).toFixed(1)}`)
        .join(' ');
      return `<polyline class="stats-chart-line ${escapeHtml(entry.className)}" points="${points}"><title>${escapeHtml(
        entry.name
      )}</title></polyline>`;
    })
    .join('');
  const legend = `<ul class="stats-chart-legend">${series
    .map(entry => `<li><span class="stats-chart-swatch ${escapeHtml(entry.className)}" aria-hidden="true"></span>${escapeHtml(entry.name)}</li>`)
    .join('')}</ul>`;
  return `<figure class="stats-chart">
${legend}
<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeHtml(label)}">${renderAxes(
    days,
    top,
    step,
    base.formatDay,
    base.formatNumber
  )}${lines}</svg>
${renderDataTable(
  base.tableLabel,
  base.dayLabel,
  series.map(entry => entry.name),
  days,
  series.map(entry => entry.values),
  base.formatDay,
  base.formatNumber
)}
</figure>`;
};
