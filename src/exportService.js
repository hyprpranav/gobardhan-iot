/**
 * exportService.js — GOBARdhan Categorized Data Export & Backup Helpers
 * Supports:
 *   - All-user exports: Full/Window telemetry, Single-Sensor stream, Custom Date Range,
 *     Weather/Climate/Location data, and Thermal Comparison + Gas Production Estimate
 *   - Admin-only exports: Registered Users & Requests Directory, Complete System Backup
 */

import { calcFillPercent, estimateGasProductionHours, methanStatus, pressureStatus, tempStatus, slurryStatus } from './utils.js';

export function csvCell(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function rowsToCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(','));
  }
  return lines.join('\n');
}

function _localDateTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hms = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  return { ymd, hms, iso: d.toISOString(), display: `${ymd} ${hms}` };
}

/**
 * Format complete multi-sensor telemetry records to flat tabular headers + rows.
 */
export function buildAllSensorTable(records = [], drumHeight = 80) {
  const headers = [
    'DateTime',
    'Date',
    'EpochMs',
    'SlurryPct',
    'DistanceCm',
    'MethaneADC',
    'PressureHPa',
    'SlurryTempDS18B20_C',
    'OutsideTempDHT11_C',
    'HumidityDHT11_Pct',
    'Stirrer',
    'Grinder',
    'Outlet',
    'MergedCount',
    'Emergency',
    'Source',
  ];

  const rows = records.map((r) => {
    const dt = _localDateTime(r.timestamp);
    const fill = calcFillPercent(Number(r.distance) || 0, drumHeight);
    return [
      dt.display,
      dt.ymd,
      r.timestamp,
      fill.toFixed(1),
      Number(r.distance ?? 0).toFixed(1),
      Math.round(r.methane ?? 0),
      Number(r.pressure ?? 0).toFixed(1),
      Number(r.slurryTemp ?? 0).toFixed(1),
      Number(r.outsideTemp ?? 0).toFixed(1),
      Math.round(r.humidity ?? 0),
      r.stirrer ? 'ON' : 'OFF',
      r.grinder ? 'ON' : 'OFF',
      r.outlet ? 'OPEN' : 'CLOSED',
      r.mergedCount || 1,
      r.emergency ? 'YES' : 'NO',
      r.source || 'firebase',
    ];
  });

  return { headers, rows };
}

/**
 * Extract ONLY a single chosen sensor stream into headers + rows.
 * Supported sensorKey values:
 *   'methane' | 'slurry' | 'pressure' | 'slurry_temp' | 'outside_climate'
 */
export function buildSingleSensorTable(records = [], sensorKey = 'methane', drumHeight = 80) {
  const metaMap = {
    methane: {
      title: 'Methane Gas (MQ-4)',
      headers: ['DateTime', 'EpochMs', 'Methane_ADC', 'Status', 'MergedCount', 'Emergency', 'Source'],
      mapRow: (r, dt) => {
        const val = Math.round(Number(r.methane) || 0);
        return [dt.display, r.timestamp, val, methanStatus(val).label, r.mergedCount || 1, r.emergency ? 'YES' : 'NO', r.source || 'firebase'];
      },
    },
    slurry: {
      title: 'Slurry Tank Level & Distance (HC-SR04)',
      headers: ['DateTime', 'EpochMs', 'SlurryFill_Pct', 'Distance_Cm', 'Status', 'MergedCount', 'Source'],
      mapRow: (r, dt) => {
        const dist = Number(r.distance ?? 0);
        const fill = calcFillPercent(dist, drumHeight);
        return [dt.display, r.timestamp, fill.toFixed(1), dist.toFixed(1), slurryStatus(fill).label, r.mergedCount || 1, r.source || 'firebase'];
      },
    },
    pressure: {
      title: 'Drum Pressure (BMP180)',
      headers: ['DateTime', 'EpochMs', 'Pressure_hPa', 'Status', 'MergedCount', 'Source'],
      mapRow: (r, dt) => {
        const p = Number(r.pressure ?? 0);
        return [dt.display, r.timestamp, p.toFixed(1), pressureStatus(p).label, r.mergedCount || 1, r.source || 'firebase'];
      },
    },
    slurry_temp: {
      title: 'Slurry Core Temperature (DS18B20)',
      headers: ['DateTime', 'EpochMs', 'SlurryTemp_C', 'Status', 'MergedCount', 'Source'],
      mapRow: (r, dt) => {
        const t = Number(r.slurryTemp ?? 0);
        return [dt.display, r.timestamp, t.toFixed(1), tempStatus(t).label, r.mergedCount || 1, r.source || 'firebase'];
      },
    },
    outside_climate: {
      title: 'Outside Temperature & Humidity (DHT11)',
      headers: ['DateTime', 'EpochMs', 'OutsideTemp_C', 'Humidity_Pct', 'Status', 'MergedCount', 'Source'],
      mapRow: (r, dt) => {
        const t = Number(r.outsideTemp ?? 0);
        const h = Math.round(Number(r.humidity ?? 0));
        return [dt.display, r.timestamp, t.toFixed(1), h, tempStatus(t).label, r.mergedCount || 1, r.source || 'firebase'];
      },
    },
  };

  const cfg = metaMap[sensorKey] || metaMap.methane;
  const rows = records.map((r) => cfg.mapRow(r, _localDateTime(r.timestamp)));
  return { sensorKey, title: cfg.title, headers: cfg.headers, rows };
}

/**
 * Format 6-month weather, climate & location dataset for CSV export.
 */
export function buildWeatherHistoryTable(weatherLoc = null, weatherBundle = null) {
  const headers = [
    'Date',
    'Location',
    'Latitude',
    'Longitude',
    'TempMean_C',
    'TempMin_C',
    'TempMax_C',
    'Humidity_Pct',
    'Precipitation_mm',
    'SoilTemp_0_7cm_C',
    'Condition',
  ];

  const locLabel = weatherLoc?.label || 'Unknown';
  const lat = weatherLoc?.lat ?? '';
  const lon = weatherLoc?.lon ?? '';
  const daily = weatherBundle?.daily || [];

  const rows = daily.map((d) => [
    d.date,
    locLabel,
    lat,
    lon,
    d.tempMean ?? '',
    d.tempMin ?? '',
    d.tempMax ?? '',
    d.humidity ?? '',
    d.precipMm ?? 0,
    d.soilTempC ?? '',
    d.condition || '',
  ]);

  return { headers, rows };
}

/**
 * Build integrated Comparison (Local Weather vs DHT11 vs DS18B20) + Gas Production Estimate table.
 */
export function buildComparisonAndGasEstimateTable(records = [], weatherLoc = null, weatherBundle = null) {
  const headers = [
    'DateTime',
    'Date',
    'Location',
    'WeatherCondition',
    'LocalWeatherTemp_C',
    'LocalWeatherHumidity_Pct',
    'Rainfall_mm',
    'DHT11_OutsideTemp_C',
    'DHT11_Humidity_Pct',
    'DS18B20_SlurryTemp_C',
    'Diff_DHT11_vs_Weather_C',
    'Diff_Slurry_vs_DHT11_C',
    'Diff_Slurry_vs_Weather_C',
    'Methane_ADC',
    'Pressure_hPa',
    'EstGasRuntime_Hours',
    'GasEfficiency_Pct',
    'GasStatus_Label',
  ];

  const wxByDate = new Map((weatherBundle?.daily || []).map((d) => [d.date, d]));
  const currentWx = weatherBundle?.current || null;
  const locLabel = weatherLoc?.label || 'Unknown';

  const rows = records.map((r) => {
    const dt = _localDateTime(r.timestamp);
    const w = wxByDate.get(dt.ymd);
    const localT = w?.tempMean ?? currentWx?.tempC ?? null;
    const localH = w?.humidity ?? currentWx?.humidity ?? null;
    const cond = w?.condition ?? currentWx?.condition ?? '—';
    const rain = w?.precipMm ?? 0;

    const dhtT = Number.isFinite(Number(r.outsideTemp)) ? Number(r.outsideTemp) : null;
    const dhtH = Number.isFinite(Number(r.humidity)) ? Math.round(Number(r.humidity)) : null;
    const slurryT = Number.isFinite(Number(r.slurryTemp)) ? Number(r.slurryTemp) : null;

    const diffDhtWx = (dhtT !== null && localT !== null) ? (dhtT - localT).toFixed(1) : '';
    const diffSlurryDht = (slurryT !== null && dhtT !== null) ? (slurryT - dhtT).toFixed(1) : '';
    const diffSlurryWx = (slurryT !== null && localT !== null) ? (slurryT - localT).toFixed(1) : '';

    const gas = estimateGasProductionHours({
      methane: r.methane,
      pressure: r.pressure,
      slurryTemp: r.slurryTemp,
      outsideTemp: r.outsideTemp,
    });

    return [
      dt.display,
      dt.ymd,
      locLabel,
      cond,
      localT !== null ? localT : '',
      localH !== null ? localH : '',
      rain,
      dhtT !== null ? dhtT.toFixed(1) : '',
      dhtH !== null ? dhtH : '',
      slurryT !== null ? slurryT.toFixed(1) : '',
      diffDhtWx,
      diffSlurryDht,
      diffSlurryWx,
      Math.round(r.methane ?? 0),
      Number(r.pressure ?? 0).toFixed(1),
      gas.hours,
      gas.score,
      gas.label,
    ];
  });

  return { headers, rows };
}

/**
 * Sanitize user objects for Admin export (removes passwordHash while preserving profile & registration timestamps).
 */
export function sanitizeUsersForExport(users = []) {
  return users.map((u) => ({
    name: u.name || u.username || '',
    regNo: u.regNo || '—',
    username: u.username || '',
    email: u.email || '',
    role: u.role === 'admin' ? 'admin' : 'user',
    permanent: Boolean(u.permanent),
    status: u.status || 'approved',
    registeredAt: u.createdAt ? new Date(u.createdAt).toISOString() : '',
    registeredTimestampMs: u.createdAt || null,
    updatedAt: u.updatedAt ? new Date(u.updatedAt).toISOString() : '',
  }));
}

export function buildUsersTable(users = []) {
  const safe = sanitizeUsersForExport(users);
  const headers = ['Name', 'RegisterNo', 'Username', 'Email', 'Role', 'Permanent', 'Status', 'RegisteredAt_ISO'];
  const rows = safe.map((u) => [
    u.name,
    u.regNo,
    u.username,
    u.email,
    u.role,
    u.permanent ? 'YES' : 'NO',
    u.status,
    u.registeredAt,
  ]);
  return { headers, rows, safeUsers: safe };
}

/**
 * Trigger an instant file download in the browser.
 */
export function downloadBlobFile(content, filename, mimeType = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
