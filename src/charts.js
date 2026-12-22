/**
 * charts.js — GOBARDHAN Live History & Analytics Charts
 * Uses Chart.js for live sensor trends (last 30 points) + Day/Time Analytics (Bar & Pie).
 */

import { fmt, calcFillPercent, methanStatus } from './utils.js';

const MAX_POINTS = 30;
const MAX_WINDOW_POINTS = 240;

let chart = null;
let analyticsBarChart = null;
let analyticsPieChart = null;
let liveMode = true;
const labels = [];
const seenTimestamps = new Set();

// Datasets keyed by name
const datasets = {
  slurryTemp:  { label: 'Slurry Temp (°C)',   data: [], color: '#166534' },
  outsideTemp: { label: 'Outside Temp (°C)',  data: [], color: '#16a34a' },
  pressure:    { label: 'Pressure (hPa÷10)',  data: [], color: '#0369a1' },
  methane:     { label: 'Methane (÷100)',      data: [], color: '#d97706' },
  slurryLevel: { label: 'Slurry Level (%)',    data: [], color: '#4ade80' },
};

/**
 * Initialize the live Chart.js line chart
 */
export function initChart(canvasEl) {
  if (!canvasEl || typeof Chart === 'undefined') return;

  chart = new Chart(canvasEl, {
    type: 'line',
    data: {
      labels,
      datasets: Object.values(datasets).map((ds) => ({
        label:           ds.label,
        data:            ds.data,
        borderColor:     ds.color,
        backgroundColor: ds.color + '18',
        borderWidth:     2,
        pointRadius:     2,
        pointHoverRadius: 4,
        tension:         0.4,
        fill:            false,
      })),
    },
    options: {
      responsive:          true,
      maintainAspectRatio: false,
      animation:           { duration: 400 },
      interaction:         { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1f2937',
          titleFont:       { size: 11, weight: '600' },
          bodyFont:        { size: 11 },
          padding:         10,
          cornerRadius:    8,
        },
      },
      scales: {
        x: {
          grid:  { color: 'rgba(156, 163, 175, 0.16)' },
          ticks: { color: '#9ca3af', font: { size: 10 }, maxTicksLimit: 8 },
        },
        y: {
          grid:  { color: 'rgba(156, 163, 175, 0.16)' },
          ticks: { color: '#9ca3af', font: { size: 10 } },
        },
      },
    },
  });
}

/**
 * Push a new data point into the chart history (deduplicated by timestamp)
 */
export function pushDataPoint(sensorData, slurryLevelPct) {
  if (!chart || !sensorData || !liveMode) return;

  const ts = Number(sensorData.timestamp) || Date.now();
  if (seenTimestamps.has(ts)) return;
  seenTimestamps.add(ts);

  const time = new Date(ts).toLocaleTimeString('en-IN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  labels.push(time);
  if (labels.length > MAX_POINTS) labels.shift();

  _push('slurryTemp',  sensorData.slurryTemp);
  _push('outsideTemp', sensorData.outsideTemp);
  _push('pressure',    sensorData.pressure / 10);
  _push('methane',     sensorData.methane / 100);
  _push('slurryLevel', slurryLevelPct);

  chart.update('none');
}

/**
 * Switch live-chart between Live (Last 30) mode and a Historical Time-Window dataset.
 */
export function setChartMode(isLive, records = [], drumHeight = 80, includeDate = false) {
  liveMode = Boolean(isLive);
  if (!chart) return;

  labels.length = 0;
  seenTimestamps.clear();
  Object.values(datasets).forEach((ds) => (ds.data.length = 0));

  const sorted = [...(records || [])]
    .filter((r) => r && Number.isFinite(Number(r.timestamp)))
    .sort((a, b) => a.timestamp - b.timestamp);

  const slice = isLive ? sorted.slice(-MAX_POINTS) : sorted.slice(-MAX_WINDOW_POINTS);
  for (const r of slice) {
    const ts = Number(r.timestamp);
    seenTimestamps.add(ts);
    const d = new Date(ts);
    const timeStr = d.toLocaleTimeString('en-IN', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const labelStr = includeDate
      ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${timeStr.slice(0, 5)}`
      : timeStr;

    labels.push(labelStr);
    datasets.slurryTemp.data.push(+fmt(r.slurryTemp, 2, 0));
    datasets.outsideTemp.data.push(+fmt(r.outsideTemp, 2, 0));
    datasets.pressure.data.push(+fmt((Number(r.pressure) || 1013.25) / 10, 2, 0));
    datasets.methane.data.push(+fmt((Number(r.methane) || 0) / 100, 2, 0));
    datasets.slurryLevel.data.push(+fmt(calcFillPercent(Number(r.distance) || 0, drumHeight), 2, 0));
  }

  chart.update('none');
}

function _push(key, value) {
  const ds = datasets[key];
  if (!ds) return;
  ds.data.push(+fmt(value, 2, 0));
  if (ds.data.length > MAX_POINTS) ds.data.shift();
}

/**
 * Compute Day + Time-of-Day averages & distribution for Analytics.
 */
export function computeAnalytics(records = [], drumHeight = 80) {
  if (!records || records.length === 0) {
    return {
      total: 0,
      avgMethane: 0,
      avgSlurry: 0,
      avgSlurryTemp: 0,
      avgPressure: 0,
      slotAverages: [],
      daySlotRows: [],
      hourlyRows: [],
      distribution: { LOW: 0, NORMAL: 0, HIGH: 0, DANGER: 0 },
    };
  }

  const slotOrder = ['Morning (05-12)', 'Afternoon (12-17)', 'Evening (17-21)', 'Night (21-05)'];
  const getSlot = (hour) => {
    if (hour >= 5 && hour < 12) return slotOrder[0];
    if (hour >= 12 && hour < 17) return slotOrder[1];
    if (hour >= 17 && hour < 21) return slotOrder[2];
    return slotOrder[3];
  };

  const slotAcc = new Map();
  slotOrder.forEach((s) => slotAcc.set(s, { slot: s, count: 0, methane: 0, slurry: 0, temp: 0, pressure: 0 }));

  const daySlotAcc = new Map();
  const hourAcc = new Map();
  const distribution = { LOW: 0, NORMAL: 0, HIGH: 0, DANGER: 0 };

  let sumMethane = 0;
  let sumSlurry = 0;
  let sumTemp = 0;
  let sumPressure = 0;

  for (const r of records) {
    const ts = Number(r.timestamp) || Date.now();
    const d = new Date(ts);
    const dayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const hourNum = d.getHours();
    const hourKey = `${dayStr} ${String(hourNum).padStart(2, '0')}:00`;
    const slot = getSlot(hourNum);

    const methane = Number(r.methane) || 0;
    const slurry = calcFillPercent(Number(r.distance) || 0, drumHeight);
    const temp = Number(r.slurryTemp) || 0;
    const pressure = Number(r.pressure) || 1013.25;

    sumMethane += methane;
    sumSlurry += slurry;
    sumTemp += temp;
    sumPressure += pressure;

    const st = methanStatus(methane).label;
    distribution[st] = (distribution[st] || 0) + 1;

    const sEntry = slotAcc.get(slot);
    sEntry.count += 1;
    sEntry.methane += methane;
    sEntry.slurry += slurry;
    sEntry.temp += temp;
    sEntry.pressure += pressure;

    const dsKey = `${dayStr}|${slot}`;
    if (!daySlotAcc.has(dsKey)) {
      daySlotAcc.set(dsKey, { day: dayStr, slot, count: 0, methane: 0, slurry: 0, temp: 0, pressure: 0 });
    }
    const dsEntry = daySlotAcc.get(dsKey);
    dsEntry.count += 1;
    dsEntry.methane += methane;
    dsEntry.slurry += slurry;
    dsEntry.temp += temp;
    dsEntry.pressure += pressure;

    if (!hourAcc.has(hourKey)) {
      hourAcc.set(hourKey, { hourKey, count: 0, methane: 0, slurry: 0, temp: 0, pressure: 0, peakMethane: 0 });
    }
    const hEntry = hourAcc.get(hourKey);
    hEntry.count += 1;
    hEntry.methane += methane;
    hEntry.slurry += slurry;
    hEntry.temp += temp;
    hEntry.pressure += pressure;
    if (methane > hEntry.peakMethane) hEntry.peakMethane = Math.round(methane);
  }

  const n = records.length;
  const slotAverages = slotOrder.map((s) => {
    const e = slotAcc.get(s);
    return {
      slot: s,
      count: e.count,
      avgMethane: e.count ? +(e.methane / e.count).toFixed(1) : 0,
      avgSlurry: e.count ? +(e.slurry / e.count).toFixed(1) : 0,
      avgTemp: e.count ? +(e.temp / e.count).toFixed(1) : 0,
      avgPressure: e.count ? +(e.pressure / e.count).toFixed(1) : 0,
    };
  });

  const daySlotRows = Array.from(daySlotAcc.values())
    .map((e) => ({
      day: e.day,
      slot: e.slot,
      count: e.count,
      avgMethane: +(e.methane / e.count).toFixed(1),
      avgSlurry: +(e.slurry / e.count).toFixed(1),
      avgTemp: +(e.temp / e.count).toFixed(1),
      avgPressure: +(e.pressure / e.count).toFixed(1),
    }))
    .sort((a, b) => b.day.localeCompare(a.day));

  const hourlyRows = Array.from(hourAcc.values())
    .map((e) => ({
      hour: e.hourKey,
      hourKey: e.hourKey,
      count: e.count,
      avgMethane: +(e.methane / e.count).toFixed(1),
      avgSlurry: +(e.slurry / e.count).toFixed(1),
      avgTemp: +(e.temp / e.count).toFixed(1),
      avgPressure: +(e.pressure / e.count).toFixed(1),
      peakMethane: e.peakMethane,
    }))
    .sort((a, b) => b.hourKey.localeCompare(a.hourKey));

  return {
    total: n,
    avgMethane: +(sumMethane / n).toFixed(1),
    avgSlurry: +(sumSlurry / n).toFixed(1),
    avgSlurryTemp: +(sumTemp / n).toFixed(1),
    avgPressure: +(sumPressure / n).toFixed(1),
    slotAverages,
    daySlotRows,
    hourlyRows,
    distribution,
  };
}

/**
 * Summarize shared hardware readings per local YYYY-MM-DD date for the Analytics Big Calendar.
 */
export function summarizeRecordsByDate(records = [], drumHeight = 80) {
  const byDate = new Map();
  for (const r of records) {
    if (!r || !r.timestamp) continue;
    const d = new Date(r.timestamp);
    const dayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!byDate.has(dayStr)) {
      byDate.set(dayStr, {
        dateKey: dayStr,
        records: [],
        count: 0,
        sumMethane: 0,
        peakMethane: 0,
        sumSlurry: 0,
        sumTemp: 0,
        sumOutsideTemp: 0,
        sumHumidity: 0,
        sumPressure: 0,
        emergencyCount: 0,
      });
    }
    const entry = byDate.get(dayStr);
    const m = Number(r.methane) || 0;
    const fill = calcFillPercent(Number(r.distance) || 0, drumHeight);
    entry.records.push(r);
    entry.count += Number(r.mergedCount) || 1;
    entry.sumMethane += m;
    if (m > entry.peakMethane) entry.peakMethane = Math.round(m);
    entry.sumSlurry += fill;
    entry.sumTemp += Number(r.slurryTemp) || 0;
    entry.sumOutsideTemp += Number(r.outsideTemp) || 0;
    entry.sumHumidity += Number(r.humidity) || 0;
    entry.sumPressure += Number(r.pressure) || 0;
    if (r.emergency) entry.emergencyCount += 1;
  }

  const out = new Map();
  for (const [k, e] of byDate.entries()) {
    const n = e.records.length || 1;
    out.set(k, {
      dateKey: k,
      records: e.records.sort((a, b) => b.timestamp - a.timestamp),
      sampleRows: n,
      count: e.count,
      avgMethane: Math.round(e.sumMethane / n),
      peakMethane: e.peakMethane,
      avgSlurry: +(e.sumSlurry / n).toFixed(1),
      avgSlurryTemp: +(e.sumTemp / n).toFixed(1),
      avgOutsideTemp: +(e.sumOutsideTemp / n).toFixed(1),
      avgHumidity: Math.round(e.sumHumidity / n),
      avgPressure: +(e.sumPressure / n).toFixed(1),
      emergencyCount: e.emergencyCount,
    });
  }
  return out;
}

/**
 * Render Day/Time Bar Chart and Status Distribution Pie Chart.
 */
export function renderAnalyticsCharts(barCanvas, pieCanvas, analytics) {
  if (typeof Chart === 'undefined') return;

  if (analyticsBarChart) {
    analyticsBarChart.destroy();
    analyticsBarChart = null;
  }
  if (analyticsPieChart) {
    analyticsPieChart.destroy();
    analyticsPieChart = null;
  }

  const tickColor = '#9ca3af';
  const gridColor = 'rgba(156, 163, 175, 0.18)';

  if (barCanvas) {
    analyticsBarChart = new Chart(barCanvas, {
      type: 'bar',
      data: {
        labels: analytics.slotAverages.map((s) => s.slot.split(' ')[0]),
        datasets: [
          {
            label: 'Avg Methane (÷10)',
            data: analytics.slotAverages.map((s) => +(s.avgMethane / 10).toFixed(1)),
            backgroundColor: 'rgba(217, 119, 6, 0.78)',
            borderRadius: 6,
          },
          {
            label: 'Avg Slurry (%)',
            data: analytics.slotAverages.map((s) => s.avgSlurry),
            backgroundColor: 'rgba(22, 163, 74, 0.78)',
            borderRadius: 6,
          },
          {
            label: 'Avg Temp (°C)',
            data: analytics.slotAverages.map((s) => s.avgTemp),
            backgroundColor: 'rgba(3, 105, 161, 0.78)',
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: tickColor, font: { size: 11 } } },
        },
        scales: {
          x: { grid: { color: gridColor }, ticks: { color: tickColor } },
          y: { grid: { color: gridColor }, ticks: { color: tickColor }, beginAtZero: true },
        },
      },
    });
  }

  if (pieCanvas) {
    const d = analytics.distribution;
    analyticsPieChart = new Chart(pieCanvas, {
      type: 'doughnut',
      data: {
        labels: ['Low Methane', 'Normal', 'High (Warning)', 'Danger'],
        datasets: [
          {
            data: [d.LOW || 0, d.NORMAL || 0, d.HIGH || 0, d.DANGER || 0],
            backgroundColor: ['#4ade80', '#16a34a', '#d97706', '#dc2626'],
            borderWidth: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: tickColor, font: { size: 11 } } },
        },
      },
    });
  }
}

/**
 * Resize all active Chart.js instances (needed when switching hidden page views)
 */
export function resizeCharts() {
  if (typeof requestAnimationFrame === 'undefined') return;
  requestAnimationFrame(() => {
    try { chart?.resize(); } catch (_) {}
    try { analyticsBarChart?.resize(); } catch (_) {}
    try { analyticsPieChart?.resize(); } catch (_) {}
  });
}

/**
 * Destroy all charts (called on logout/unmount)
 */
export function destroyChart() {
  if (chart) {
    chart.destroy();
    chart = null;
  }
  if (analyticsBarChart) {
    analyticsBarChart.destroy();
    analyticsBarChart = null;
  }
  if (analyticsPieChart) {
    analyticsPieChart.destroy();
    analyticsPieChart = null;
  }
  labels.length = 0;
  seenTimestamps.clear();
  liveMode = true;
  Object.values(datasets).forEach((ds) => (ds.data.length = 0));
}
