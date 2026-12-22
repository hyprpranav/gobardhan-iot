/**
 * firebaseConfig.js — Clean Firebase Project Configuration & Validation
 *
 * Replace the placeholder values below with your NEW Firebase project credentials,
 * OR define VITE_FIREBASE_* variables in a local `.env` file (recommended).
 *
 * NEVER commit real credentials or private service-account keys.
 */

const PLACEHOLDER_RE = /^(YOUR_|REPLACE_|<\s*YOUR)/i;

function _env(key, fallback) {
  const val = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key])
    ? String(import.meta.env[key]).trim()
    : '';
  return val || fallback;
}

export const FIREBASE_CONFIG = {
  apiKey: _env('VITE_FIREBASE_API_KEY', 'AIzaSyClHJ3cKGN8gbm3_kwCjDMfEQpykn9lhTE'),
  authDomain: _env('VITE_FIREBASE_AUTH_DOMAIN', 'gobardhan-iot.firebaseapp.com'),
  projectId: _env('VITE_FIREBASE_PROJECT_ID', 'gobardhan-iot'),
  databaseURL: _env('VITE_FIREBASE_DATABASE_URL', 'https://gobardhan-iot-default-rtdb.asia-southeast1.firebasedatabase.app'),
  appId: _env('VITE_FIREBASE_APP_ID', '1:427855862098:web:21dfc18b224bbfbfaf428b'),
};

export const DEVICE_ID = _env('VITE_GOBARDHAN_DEVICE_ID', 'esp32_01');
export const DB_ROOT = 'GOBARdhan';

/**
 * Check whether a configuration value is missing or still a placeholder.
 */
export function isPlaceholderValue(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  return !trimmed || PLACEHOLDER_RE.test(trimmed) || trimmed.includes('YOUR_PROJECT_ID');
}

/**
 * Validate Firebase config before initializing SDK.
 * @returns {{ valid: boolean, missing: string[], errors: string[] }}
 */
export function validateFirebaseConfig(cfg = FIREBASE_CONFIG) {
  const required = ['apiKey', 'authDomain', 'projectId', 'databaseURL', 'appId'];
  const missing = [];
  const errors = [];

  for (const field of required) {
    if (isPlaceholderValue(cfg?.[field])) {
      missing.push(field);
    }
  }

  if (missing.length > 0) {
    errors.push(`Missing or placeholder Firebase config fields: ${missing.join(', ')}`);
  }

  if (cfg?.databaseURL && !isPlaceholderValue(cfg.databaseURL)) {
    try {
      const parsed = new URL(cfg.databaseURL);
      const validHost = parsed.hostname.endsWith('.firebaseio.com')
        || parsed.hostname.endsWith('.firebasedatabase.app');
      if (parsed.protocol !== 'https:' || !validHost) {
        errors.push('databaseURL must be a valid https://*.firebaseio.com or https://*.firebasedatabase.app URL');
      }
    } catch {
      errors.push('databaseURL is not a valid URL');
    }
  }

  return {
    valid: errors.length === 0,
    missing,
    errors,
  };
}

/**
 * Canonical Firebase Realtime Database paths shared between ESP32 firmware and Website.
 */
export function getDevicePaths(deviceId = DEVICE_ID) {
  const base = `${DB_ROOT}/devices/${deviceId}`;
  return {
    base,
    status: `${base}/status`,
    statusConnection: `${base}/status/connection`,
    statusLastSeen: `${base}/status/last_seen`,
    statusWifiRssi: `${base}/status/wifi_rssi`,
    sensorsLatest: `${base}/sensors/latest`,
    sensorsHistory: `${base}/sensors/history`,
    sensorsArchive: `${base}/sensors/archive`,
    storageStats: `${base}/storage_stats`,
    commandsPending: `${base}/commands/pending`,
    commandsAcknowledged: `${base}/commands/acknowledged`,
    commandsExecuted: `${base}/commands/executed`,
    system: `${base}/system`,
    configuration: `${base}/configuration`,
    uploadInterval: `${base}/configuration/upload_interval`,
  };
}

/**
 * Canonical Firebase RTDB paths for users, access requests, and per-user telemetry logs.
 */
export function getUserPaths() {
  return {
    users: `${DB_ROOT}/users`,
    user: (username) => `${DB_ROOT}/users/${username}`,
    signupRequests: `${DB_ROOT}/signup_requests`,
    signupRequest: (requestId) => `${DB_ROOT}/signup_requests/${requestId}`,
    userLogsRoot: `${DB_ROOT}/user_logs`,
    userLogs: (username) => `${DB_ROOT}/user_logs/${username}`,
    userLogRecord: (username, recordId) => `${DB_ROOT}/user_logs/${username}/${recordId}`,
  };
}
