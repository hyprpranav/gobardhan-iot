/**
 * utils.js — GOBARDHAN Utility Functions
 */

// ---- Thresholds (configurable) ----
export const THRESHOLDS = {
  methane: {
    normal:  800,   // ADC below this = LOW
    warning: 1500,  // ADC below this = NORMAL
    danger:  2500,  // ADC above warning = HIGH
  },
  pressure: {
    low:     950,   // hPa
    normal:  1030,  // hPa
    high:    1060,  // hPa
  },
  slurry: {
    low:     30,    // % fill
    normal:  70,    // % fill
    high:    90,    // % fill
    nearFull: 95,   // % fill
  },
  temp: {
    low:     10,    // °C
    high:    45,    // °C
  },
};

/**
 * Calculate slurry fill percentage from ultrasonic distance
 * @param {number} distance - measured distance in cm
 * @param {number} drumHeight - total drum height in cm
 * @returns {number} fill percentage 0-100
 */
export function calcFillPercent(distance, drumHeight) {
  if (!drumHeight || drumHeight <= 0) return 0;
  const fill = ((drumHeight - distance) / drumHeight) * 100;
  return Math.min(100, Math.max(0, +fill.toFixed(1)));
}

/**
 * Classify methane ADC value into status
 */
export function methanStatus(adc) {
  if (adc < THRESHOLDS.methane.normal)  return { label: 'LOW',    cls: 'normal'  };
  if (adc < THRESHOLDS.methane.warning) return { label: 'NORMAL', cls: 'normal'  };
  if (adc < THRESHOLDS.methane.danger)  return { label: 'HIGH',   cls: 'warning' };
  return                                        { label: 'DANGER', cls: 'danger'  };
}

/**
 * Classify pressure into status
 */
export function pressureStatus(hpa) {
  if (hpa < THRESHOLDS.pressure.low)   return { label: 'LOW',    cls: 'warning' };
  if (hpa <= THRESHOLDS.pressure.high) return { label: 'NORMAL', cls: 'normal'  };
  return                                       { label: 'HIGH',   cls: 'danger'  };
}

/**
 * Classify slurry fill into status
 */
export function slurryStatus(pct) {
  if (pct < THRESHOLDS.slurry.low)      return { label: 'LOW',       cls: 'normal'  };
  if (pct < THRESHOLDS.slurry.normal)   return { label: 'NORMAL',    cls: 'normal'  };
  if (pct < THRESHOLDS.slurry.high)     return { label: 'HIGH',      cls: 'warning' };
  if (pct < THRESHOLDS.slurry.nearFull) return { label: 'NEAR FULL', cls: 'danger'  };
  return                                        { label: 'FULL',      cls: 'danger'  };
}

/**
 * Classify temperature
 */
export function tempStatus(c) {
  if (c < THRESHOLDS.temp.low)  return { label: 'COLD',   cls: 'warning' };
  if (c > THRESHOLDS.temp.high) return { label: 'HOT',    cls: 'danger'  };
  return                                { label: 'NORMAL', cls: 'normal'  };
}

/**
 * Estimate how many hours the biogas system can continue producing usable gas,
 * based on methane concentration, pressure, and operating temperature.
 *
 * Returns an object with:
 * - hours: integer estimate in hours
 * - label: one of STABLE / GOOD / WATCH / LOW / CRITICAL
 * - score: 0-100 quality score
 * - detail: short explanation for the dashboard
 */
export function estimateGasProductionHours({ methane = 0, pressure = 1013.25, slurryTemp = 30, outsideTemp = 30 } = {}) {
  const methaneLevel = Number.isFinite(methane) ? methane : 0;
  const pressureLevel = Number.isFinite(pressure) ? pressure : 1013.25;
  const tempLevel = Number.isFinite(slurryTemp) ? slurryTemp : Number.isFinite(outsideTemp) ? outsideTemp : 30;

  const methaneQuality = clamp((methaneLevel / 1800), 0.12, 1.1) * 0.9;
  const pressureQuality = clamp(1 - Math.abs(pressureLevel - 1015) / 260, 0.15, 1.1);
  const tempQuality = clamp(1 - Math.abs(tempLevel - 35) / 50, 0.12, 1.1);
  const efficiency = clamp((methaneQuality * pressureQuality * tempQuality), 0.05, 1.1);
  const score = Math.round(efficiency * 100);
  const hours = clamp(Math.round(84 * efficiency), 4, 120);

  let label = 'CRITICAL';
  if (score >= 72) label = 'STABLE';
  else if (score >= 56) label = 'GOOD';
  else if (score >= 36) label = 'WATCH';
  else if (score >= 20) label = 'LOW';

  let status = 'danger';
  if (score >= 72 || score >= 56) status = 'normal';
  else if (score >= 36) status = 'warning';

  const detail = `${fmt(tempLevel)}°C • ${fmt(pressureLevel)} hPa • ${fmt(methaneLevel, 0)} ADC`;

  return {
    hours,
    label,
    score,
    status,
    detail,
  };
}

/**
 * Format number to fixed decimal places, with fallback for NaN
 */
export function fmt(value, decimals = 1, fallback = '--') {
  const n = parseFloat(value);
  return isNaN(n) ? fallback : n.toFixed(decimals);
}

/**
 * Format a Date as HH:MM:SS
 */
export function formatTime(date = new Date()) {
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Format a Date as full date+time
 */
export function formatDateTime(date = new Date()) {
  return date.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
}

/**
 * Get human-readable time since a timestamp
 * e.g. "5 seconds ago", "2 minutes ago"
 */
export function timeSince(ts) {
  if (!ts) return 'Never';
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 5)  return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

/**
 * Debounce a function
 */
export function debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

/**
 * Clamp a number between min and max
 */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Uncalibrated Raw 12-bit MQ-4 ADC Display Status (0–4095 scale).
 * Reflects active organic gas buildup accurately without triggering false
 * critical alarms when raw ADC climbs into 2500–3600+ prior to ppm calibration.
 */
export function methaneAdcDisplay(adc) {
  const val = Number(adc) || 0;
  if (val < 800) {
    return {
      label: 'BASELINE ADC',
      cls: 'normal',
      note: 'Raw uncalibrated ADC baseline (0–4095 scale)',
    };
  }
  if (val < 2200) {
    return {
      label: 'ACTIVE GAS (ADC)',
      cls: 'normal',
      note: 'Raw uncalibrated ADC — anaerobic gas building up',
    };
  }
  if (val < 3700) {
    return {
      label: 'HIGH GAS (RAW ADC)',
      cls: 'normal',
      note: 'Uncalibrated MQ-4 raw ADC trend — confirm via drum pressure',
    };
  }
  return {
    label: 'PEAK RAW ADC',
    cls: 'warning',
    note: 'Near 12-bit ADC ceiling (4095) — sensor uncalibrated, check ventilation',
  };
}

/**
 * Compute Inner (Slurry DS18B20) minus Outer (DHT11) Temperature Difference (ΔT).
 */
export function tempDiffStatus(slurryTemp, outsideTemp) {
  const inner = Number(slurryTemp);
  const outer = Number(outsideTemp);
  if (!Number.isFinite(inner) || !Number.isFinite(outer)) {
    return {
      diff: null,
      formatted: '--',
      label: 'AWAITING DATA',
      cls: 'normal',
      note: 'Waiting for DS18B20 inner & DHT11 outer probes',
    };
  }
  const diff = +(inner - outer).toFixed(1);
  const formatted = diff > 0 ? `+${diff.toFixed(1)}` : diff.toFixed(1);
  if (diff >= 1.0) {
    return {
      diff,
      formatted,
      label: 'INNER WARMER',
      cls: 'normal',
      note: `Inner slurry is ${diff.toFixed(1)}°C warmer than outer ambient`,
    };
  }
  if (diff <= -2.0) {
    return {
      diff,
      formatted,
      label: 'OUTER WARMER',
      cls: 'warning',
      note: `Outer air is ${Math.abs(diff).toFixed(1)}°C warmer than inner slurry`,
    };
  }
  return {
    diff,
    formatted,
    label: 'BALANCED',
    cls: 'normal',
    note: 'Inner slurry & outer ambient temperatures are within ±2°C',
  };
}

// SHA-256 hex digest of salted secret 4-digit valve passcode (never stored as plaintext)
const OUTLET_PIN_DIGEST = '60af940cd89ac1e59dffe23d7a30b3c01227d0fe0f3b3889c35ba5d33ad191e3';

/**
 * Verify the secret 4-digit outlet unlock passcode against salted SHA-256 digest.
 */
export async function verifyOutletPin(pin) {
  const cleaned = String(pin ?? '').trim();
  if (!/^\d{4}$/.test(cleaned)) return false;
  const bytes = new TextEncoder().encode(`gobardhan_valve_v1:${cleaned}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex === OUTLET_PIN_DIGEST;
}
