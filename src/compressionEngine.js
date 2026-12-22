/**
 * compressionEngine.js — GOBARdhan Smart Telemetry Compression & Storage Engine
 *
 * Compresses steady-state / redundant ESP32 readings without losing emergency spikes:
 *  - Emergency records (methane >= 1500 ADC, rapid methane jump >= 150,
 *    high/low pressure alert, or slurry >= 85%) are ALWAYS preserved at full resolution.
 *  - Steady readings within tight tolerances (e.g., 1054..1056) or up to maxGroupSize (5)
 *    are merged into a single compact archive entry (~135 bytes vs ~1,100 bytes raw).
 */

import { THRESHOLDS, calcFillPercent } from './utils.js';

export const DEFAULT_COMPRESSION_OPTS = {
  maxGroupSize: 5,
  maxSpanMs: 60000, // Merge steady readings within 60s window
  tolerances: {
    distance: 0.6,    // cm
    methane: 12,      // ADC (handles e.g. 1054..1056 fluctuations)
    pressure: 0.6,    // hPa
    outsideTemp: 0.4, // °C
    humidity: 1.5,    // %
    slurryTemp: 0.4,  // °C
  },
  emergencyMethaneMin: THRESHOLDS.methane.warning, // 1500 ADC
  emergencyMethaneSpike: 150,
};

/**
 * Determine whether a reading represents an emergency or rapid change
 * that must be stored at full resolution (never merged).
 */
export function isEmergencyReading(record, prevRecord = null, drumHeight = 80, opts = DEFAULT_COMPRESSION_OPTS) {
  if (!record) return false;
  const methane = Number(record.methane) || 0;
  const pressure = Number(record.pressure) || 1013.25;
  const distance = Number(record.distance) || 0;
  const fill = calcFillPercent(distance, drumHeight);

  if (methane >= opts.emergencyMethaneMin) return true;
  if (pressure < THRESHOLDS.pressure.low || pressure > THRESHOLDS.pressure.high) return true;
  if (fill >= THRESHOLDS.slurry.high) return true;

  if (prevRecord) {
    const prevMethane = Number(prevRecord.methane) || 0;
    if (Math.abs(methane - prevMethane) >= opts.emergencyMethaneSpike) {
      return true;
    }
  }
  return false;
}

/**
 * Check if candidate reading is within steady-state tolerance of the current bucket anchor.
 */
export function isWithinTolerance(anchor, candidate, opts = DEFAULT_COMPRESSION_OPTS) {
  const tol = opts.tolerances;
  if (Boolean(anchor.stirrer) !== Boolean(candidate.stirrer)) return false;
  if (Boolean(anchor.grinder) !== Boolean(candidate.grinder)) return false;
  if (Boolean(anchor.outlet) !== Boolean(candidate.outlet)) return false;

  if (Math.abs((Number(anchor.distance) || 0) - (Number(candidate.distance) || 0)) > tol.distance) return false;
  if (Math.abs((Number(anchor.methane) || 0) - (Number(candidate.methane) || 0)) > tol.methane) return false;
  if (Math.abs((Number(anchor.pressure) || 0) - (Number(candidate.pressure) || 0)) > tol.pressure) return false;
  if (Math.abs((Number(anchor.outsideTemp) || 0) - (Number(candidate.outsideTemp) || 0)) > tol.outsideTemp) return false;
  if (Math.abs((Number(anchor.humidity) || 0) - (Number(candidate.humidity) || 0)) > tol.humidity) return false;
  if (Math.abs((Number(anchor.slurryTemp) || 0) - (Number(candidate.slurryTemp) || 0)) > tol.slurryTemp) return false;

  return true;
}

/**
 * Compress a chronologically sorted array of normalized telemetry records
 * into compact archive entries ready for Firebase RTDB (`sensors/archive/<day>/<t>`).
 *
 * Compact schema:
 *   t   : start timestamp (epoch ms)
 *   te  : end timestamp (epoch ms)
 *   n   : merged reading count (1..maxGroupSize)
 *   d   : avg distance (cm)
 *   m   : avg methane (ADC)
 *   mMin / mMax : min/max methane in bucket
 *   p   : avg pressure (hPa)
 *   ot  : avg outsideTemp (°C)
 *   h   : avg humidity (%)
 *   st  : avg slurryTemp (°C)
 *   s,g,o : stirrer, grinder, outlet (0 or 1)
 *   em  : emergency flag (1 if emergency, 0 otherwise)
 */
export function compressReadings(records = [], opts = DEFAULT_COMPRESSION_OPTS) {
  if (!Array.isArray(records) || records.length === 0) return [];

  const sorted = [...records]
    .filter((r) => r && Number.isFinite(Number(r.timestamp)))
    .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));

  if (sorted.length === 0) return [];

  const mergedOpts = {
    ...DEFAULT_COMPRESSION_OPTS,
    ...opts,
    tolerances: { ...DEFAULT_COMPRESSION_OPTS.tolerances, ...(opts?.tolerances || {}) },
  };

  const out = [];
  let bucket = null;

  const flushBucket = () => {
    if (!bucket || bucket.items.length === 0) return;
    const items = bucket.items;
    const n = items.length;
    const avg = (key, dec = 1) => {
      const sum = items.reduce((acc, it) => acc + (Number(it[key]) || 0), 0);
      return Number((sum / n).toFixed(dec));
    };
    const mVals = items.map((it) => Math.round(Number(it.methane) || 0));
    const first = items[0];
    const last = items[n - 1];

    out.push({
      t: Number(first.timestamp),
      te: Number(last.timestamp),
      n,
      d: avg('distance', 1),
      m: Math.round(avg('methane', 0)),
      mMin: Math.min(...mVals),
      mMax: Math.max(...mVals),
      p: avg('pressure', 1),
      ot: avg('outsideTemp', 1),
      h: Math.round(avg('humidity', 0)),
      st: avg('slurryTemp', 1),
      s: first.stirrer ? 1 : 0,
      g: first.grinder ? 1 : 0,
      o: first.outlet ? 1 : 0,
      em: bucket.emergency ? 1 : 0,
    });
    bucket = null;
  };

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = i > 0 ? sorted[i - 1] : null;
    const emergency = isEmergencyReading(cur, prev, 80, mergedOpts);

    if (emergency) {
      flushBucket();
      bucket = { anchor: cur, items: [cur], emergency: true };
      flushBucket();
      continue;
    }

    if (!bucket) {
      bucket = { anchor: cur, items: [cur], emergency: false };
      continue;
    }

    const spanOk = (Number(cur.timestamp) - Number(bucket.anchor.timestamp)) <= mergedOpts.maxSpanMs;
    const sizeOk = bucket.items.length < mergedOpts.maxGroupSize;
    if (spanOk && sizeOk && isWithinTolerance(bucket.anchor, cur, mergedOpts)) {
      bucket.items.push(cur);
    } else {
      flushBucket();
      bucket = { anchor: cur, items: [cur], emergency: false };
    }
  }

  flushBucket();
  return out;
}

/**
 * Expand a compact archive entry back into the normalized dashboard telemetry shape.
 */
export function expandArchiveRecord(entry, recordId = null) {
  if (!entry || typeof entry !== 'object') return null;
  const ts = Number(entry.t ?? entry.timestamp);
  if (!Number.isFinite(ts)) return null;

  return {
    recordId: recordId || `arch_${ts}`,
    timestamp: ts,
    endTimestamp: Number(entry.te ?? ts),
    mergedCount: Number(entry.n ?? 1),
    emergency: Boolean(entry.em),
    distance: Number(entry.d ?? entry.distance ?? 0),
    methane: Number(entry.m ?? entry.methane ?? 0),
    methaneMin: entry.mMin !== undefined ? Number(entry.mMin) : undefined,
    methaneMax: entry.mMax !== undefined ? Number(entry.mMax) : undefined,
    pressure: Number(entry.p ?? entry.pressure ?? 1013.25),
    outsideTemp: Number(entry.ot ?? entry.outsideTemp ?? 0),
    humidity: Number(entry.h ?? entry.humidity ?? 0),
    slurryTemp: Number(entry.st ?? entry.slurryTemp ?? 0),
    stirrer: Boolean(entry.s ?? entry.stirrer),
    grinder: Boolean(entry.g ?? entry.grinder),
    outlet: Boolean(entry.o ?? entry.outlet),
    source: 'archive',
  };
}

/**
 * Downsample / group records into clean display buckets (e.g. 5s, 10s, 1h, 1d)
 * without mutating stored data. Emergency points are kept visible in their bucket.
 */
export function resampleReadings(records = [], bucketMs = 0) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const sorted = [...records].sort((a, b) => a.timestamp - b.timestamp);
  if (!bucketMs || bucketMs <= 0) return sorted;

  const groups = new Map();
  for (const r of sorted) {
    const bucketKey = Math.floor(r.timestamp / bucketMs) * bucketMs;
    if (!groups.has(bucketKey)) {
      groups.set(bucketKey, []);
    }
    groups.get(bucketKey).push(r);
  }

  const result = [];
  for (const [bucketTs, items] of groups.entries()) {
    const count = items.reduce((acc, it) => acc + (Number(it.mergedCount) || 1), 0);
    const avg = (k, dec = 1) => {
      const sum = items.reduce((acc, it) => acc + (Number(it[k]) || 0), 0);
      return Number((sum / items.length).toFixed(dec));
    };
    const anyEmergency = items.some((it) => it.emergency);
    const last = items[items.length - 1];

    result.push({
      recordId: `bucket_${bucketTs}`,
      timestamp: bucketTs,
      endTimestamp: last.endTimestamp || last.timestamp,
      mergedCount: count,
      emergency: anyEmergency,
      distance: avg('distance', 1),
      methane: Math.round(avg('methane', 0)),
      pressure: avg('pressure', 1),
      outsideTemp: avg('outsideTemp', 1),
      humidity: Math.round(avg('humidity', 0)),
      slurryTemp: avg('slurryTemp', 1),
      stirrer: Boolean(last.stirrer),
      grinder: Boolean(last.grinder),
      outlet: Boolean(last.outlet),
      source: items.some((i) => i.source === 'archive') ? 'archive' : (last.source || 'firebase'),
    });
  }
  return result;
}

/**
 * Format local YYYY-MM-DD key from epoch ms (used for archive day partitioning).
 */
export function getDayKey(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Enumerate YYYY-MM-DD day keys covering [startTs, endTs] inclusive.
 */
export function getDayKeysInRange(startTs, endTs) {
  const keys = [];
  const start = new Date(startTs);
  start.setHours(0, 0, 0, 0);
  const end = new Date(endTs);
  end.setHours(0, 0, 0, 0);

  const cur = new Date(start);
  let guard = 0;
  while (cur.getTime() <= end.getTime() && guard < 366) {
    keys.push(getDayKey(cur.getTime()));
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return keys;
}

/**
 * Estimate UTF-8 JSON byte size of an object (matches Firebase RTDB storage accounting closely).
 */
export function estimateJsonBytes(value) {
  try {
    const str = JSON.stringify(value ?? null);
    return new TextEncoder().encode(str).length;
  } catch {
    return 0;
  }
}

export function formatBytes(bytes = 0) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(3)} GB`;
}

/**
 * Compute storage percentage & savings summary against a user-selected quota (default 2 GB).
 */
export function computeStorageStats({
  rawBytes = 0,
  archiveBytes = 0,
  otherBytes = 0,
  quotaBytes = 2 * 1024 * 1024 * 1024,
  rawCount = 0,
  archiveRecordCount = 0,
  originalReadingsInArchive = 0,
} = {}) {
  const totalBytes = Math.max(0, rawBytes + archiveBytes + otherBytes);
  const safeQuota = Math.max(1024 * 1024, Number(quotaBytes) || (2 * 1024 * 1024 * 1024));
  const percentUsed = Math.min(100, (totalBytes / safeQuota) * 100);

  // Estimate how much raw storage the archived readings would have taken (~1100 B each)
  const estimatedUncompressedArchiveBytes = originalReadingsInArchive * 1100;
  const savedBytes = Math.max(0, estimatedUncompressedArchiveBytes - archiveBytes);
  const savingsPct = estimatedUncompressedArchiveBytes > 0
    ? Math.max(0, Math.round((savedBytes / estimatedUncompressedArchiveBytes) * 100))
    : 0;

  return {
    rawBytes,
    archiveBytes,
    otherBytes,
    totalBytes,
    quotaBytes: safeQuota,
    percentUsed,
    rawCount,
    archiveRecordCount,
    originalReadingsInArchive,
    savedBytes,
    savingsPct,
    status: percentUsed >= 90 ? 'danger' : (percentUsed >= 75 ? 'warning' : 'normal'),
  };
}
