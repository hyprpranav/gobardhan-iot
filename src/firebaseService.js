/**
 * firebaseService.js — GOBARdhan Official Firebase Web SDK Integration
 *
 * Uses Firebase JS Modular SDK (firebase/app, firebase/auth, firebase/database)
 * for real-time telemetry listeners, historical queries, authentication,
 * and bidirectional actuator commands.
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import {
  getDatabase,
  ref,
  onValue,
  onChildAdded,
  query,
  orderByChild,
  limitToLast,
  startAt,
  endAt,
  endBefore,
  get,
  set,
  update,
  remove,
} from 'firebase/database';
import {
  FIREBASE_CONFIG,
  DEVICE_ID,
  validateFirebaseConfig,
  getDevicePaths,
  getUserPaths,
} from './firebaseConfig.js';

const VALID_COMMANDS = new Set([
  'stirrerOn',
  'stirrerOff',
  'grinderOn',
  'grinderOff',
  'outletOpen',
  'outletClose',
]);

let _app = null;
let _auth = null;
let _db = null;
let _user = null;
let _listenersActive = false;
let _unsubs = [];
const _seenHistoryKeys = new Set();

const _callbacks = {
  onAuthChange: new Set(),
  onFirebaseConnected: new Set(),
  onDeviceStatus: new Set(),
  onLatestSensor: new Set(),
  onHistoryRecord: new Set(),
  onSystemInfo: new Set(),
  onConfigChange: new Set(),
  onCommandUpdate: new Set(),
  onError: new Set(),
};

function _emit(setName, ...args) {
  _callbacks[setName].forEach((fn) => {
    try { fn(...args); } catch (e) { console.error('[FirebaseService] Listener error:', e); }
  });
}

export function subscribe(event, fn) {
  if (_callbacks[event] && typeof fn === 'function') {
    _callbacks[event].add(fn);
    return () => _callbacks[event].delete(fn);
  }
  return () => {};
}

/**
 * Format Firebase errors into clear, actionable user-facing messages.
 */
export function formatFirebaseError(err) {
  const code = err?.code || '';
  const msg = err?.message || String(err || 'Unknown Firebase error');

  if (code.includes('api-key-not-valid') || code.includes('invalid-api-key')) {
    return 'Invalid Firebase API Key. Check src/firebaseConfig.js or .env.';
  }
  if (code.includes('operation-not-allowed') || code.includes('admin-restricted-operation')) {
    return 'Anonymous Authentication is not enabled in Firebase Console (Authentication → Sign-in method).';
  }
  if (code.includes('network-request-failed')) {
    return 'Network error while contacting Firebase. Check internet connection.';
  }
  if (msg.toLowerCase().includes('permission_denied') || msg.toLowerCase().includes('permission denied')) {
    return 'Firebase Permission Denied. Verify Authentication is signed in and database.rules.json is deployed.';
  }
  if (msg.toLowerCase().includes('firebase url') || msg.toLowerCase().includes('database url')) {
    return 'Invalid Firebase Realtime Database URL. Check databaseURL in src/firebaseConfig.js.';
  }
  return msg;
}

/**
 * Normalize structured Firebase sensor payload into dashboard sensor format.
 */
export function normalizeTelemetryPacket(raw, recordId = null) {
  if (!raw || typeof raw !== 'object') return null;

  const r = raw.readings || raw;
  const pickNum = (field, legacyField, fallback) => {
    const obj = r[field];
    const candidate = (obj && typeof obj === 'object' && obj.sensor_value !== undefined)
      ? obj.sensor_value
      : (raw[legacyField] !== undefined ? raw[legacyField] : obj);
    const num = parseFloat(candidate);
    return Number.isFinite(num) ? num : fallback;
  };

  const actuators = raw.actuators || {};
  const timestamp = Number(raw.timestamp) || Date.now();

  return {
    recordId: recordId || String(timestamp),
    deviceId: raw.device_id || DEVICE_ID,
    timestamp,
    distance: pickNum('distance', 'distance', 0),
    methane: pickNum('methane', 'methane', 0),
    pressure: pickNum('pressure', 'pressure', 1013.25),
    outsideTemp: pickNum('outside_temp', 'outsideTemp', 0),
    humidity: pickNum('humidity', 'humidity', 0),
    slurryTemp: pickNum('slurry_temp', 'slurryTemp', 0),
    stirrer: Boolean(actuators.stirrer ?? raw.stirrer),
    grinder: Boolean(actuators.grinder ?? raw.grinder),
    outlet: Boolean(actuators.outlet ?? raw.outlet),
    readings: raw.readings || null,
    source: 'firebase',
  };
}

/**
 * Initialize Firebase App, Auth, and Realtime Database.
 * Safe to call multiple times; never throws uncaught exceptions.
 */
export async function initFirebase() {
  const validation = validateFirebaseConfig(FIREBASE_CONFIG);
  if (!validation.valid) {
    const errMsg = validation.errors.join(' ');
    _emit('onAuthChange', { status: 'unconfigured', error: errMsg });
    return { ok: false, code: 'CONFIG_INVALID', error: errMsg };
  }

  try {
    _app = getApps().length > 0 ? getApp() : initializeApp(FIREBASE_CONFIG);
    _auth = getAuth(_app);
    _db = getDatabase(_app);

    _emit('onAuthChange', { status: 'authenticating', error: null });

    // Track auth state changes (including token refresh)
    const unsubAuth = onAuthStateChanged(_auth, (user) => {
      _user = user;
      if (user) {
        _emit('onAuthChange', {
          status: 'authenticated',
          uid: user.uid,
          isAnonymous: user.isAnonymous,
          error: null,
        });
      }
    });
    _unsubs.push(unsubAuth);

    if (!_auth.currentUser) {
      const cred = await signInAnonymously(_auth);
      _user = cred.user;
    } else {
      _user = _auth.currentUser;
    }

    _emit('onAuthChange', {
      status: 'authenticated',
      uid: _user?.uid,
      isAnonymous: _user?.isAnonymous ?? true,
      error: null,
    });

    return { ok: true, uid: _user?.uid };
  } catch (err) {
    const friendly = formatFirebaseError(err);
    console.error('[FirebaseService] Init/Auth error:', err);
    _emit('onAuthChange', { status: 'failed', error: friendly });
    _emit('onError', friendly);
    return { ok: false, code: err?.code || 'AUTH_FAILED', error: friendly };
  }
}

/**
 * Attach real-time Firebase RTDB listeners (idempotent — avoids duplicates).
 */
export function attachListeners(initialHistoryLimit = 30) {
  if (!_db) return false;
  if (_listenersActive) {
    // Already attached; do not register duplicate listeners
    return true;
  }

  const paths = getDevicePaths(DEVICE_ID);
  _listenersActive = true;

  // 1. Firebase socket connectivity (.info/connected)
  const connRef = ref(_db, '.info/connected');
  _unsubs.push(onValue(connRef, (snap) => {
    _emit('onFirebaseConnected', Boolean(snap.val()));
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  // 2. Device status (online/offline, last_seen, wifi_rssi)
  const statusRef = ref(_db, paths.status);
  _unsubs.push(onValue(statusRef, (snap) => {
    if (snap.exists()) {
      _emit('onDeviceStatus', snap.val());
    } else {
      _emit('onDeviceStatus', null);
    }
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  // 3. Latest sensor reading (real-time push from ESP32)
  const latestRef = ref(_db, paths.sensorsLatest);
  _unsubs.push(onValue(latestRef, (snap) => {
    if (!snap.exists()) return;
    const packet = normalizeTelemetryPacket(snap.val(), 'latest');
    if (packet) {
      _emit('onLatestSensor', packet);
    }
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  // 4. Historical records (bounded initial load + live child additions, deduplicated)
  const historyQuery = query(
    ref(_db, paths.sensorsHistory),
    orderByChild('timestamp'),
    limitToLast(initialHistoryLimit)
  );
  _unsubs.push(onChildAdded(historyQuery, (snap) => {
    const key = snap.key;
    if (!key || _seenHistoryKeys.has(key)) return;
    _seenHistoryKeys.add(key);
    const packet = normalizeTelemetryPacket(snap.val(), key);
    if (packet) {
      _emit('onHistoryRecord', packet);
    }
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  // 5. System metadata (firmware version, uptime, last_error)
  const sysRef = ref(_db, paths.system);
  _unsubs.push(onValue(sysRef, (snap) => {
    if (snap.exists()) _emit('onSystemInfo', snap.val());
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  // 6. Device configuration (upload_interval)
  const cfgRef = ref(_db, paths.configuration);
  _unsubs.push(onValue(cfgRef, (snap) => {
    if (snap.exists()) _emit('onConfigChange', snap.val());
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  // 7. Command lifecycle listeners (acknowledged + executed)
  const ackRef = query(ref(_db, paths.commandsAcknowledged), limitToLast(20));
  _unsubs.push(onChildAdded(ackRef, (snap) => {
    if (snap.exists()) {
      _emit('onCommandUpdate', { stage: 'acknowledged', ...snap.val() });
    }
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  const execRef = query(ref(_db, paths.commandsExecuted), orderByChild('executed_at'), limitToLast(20));
  _unsubs.push(onChildAdded(execRef, (snap) => {
    if (snap.exists()) {
      _emit('onCommandUpdate', { stage: 'executed', ...snap.val() });
    }
  }, (err) => {
    _emit('onError', formatFirebaseError(err));
  }));

  return true;
}

/**
 * Unsubscribe all active RTDB & auth listeners cleanly.
 */
export function detachListeners() {
  _unsubs.forEach((unsub) => {
    try {
      if (typeof unsub === 'function') unsub();
    } catch (e) {
      console.debug('[FirebaseService] Unsubscribe warning:', e);
    }
  });
  _unsubs = [];
  _listenersActive = false;
  _seenHistoryKeys.clear();
}

export function areListenersAttached() {
  return _listenersActive;
}

export function isFirebaseReady() {
  return Boolean(_app && _auth?.currentUser && _db);
}

/**
 * Send a hardware actuator command to Firebase and await ESP32 confirmation.
 * Status progresses: pending -> received -> executing -> success | failed.
 *
 * @param {string} commandName
 * @param {{ onProgress?: (info: object) => void, timeoutMs?: number }} options
 * @returns {Promise<{ ok: boolean, command_id: string, status: string, message?: string, actuators?: object }>}
 */
export async function sendCommand(commandName, { onProgress, timeoutMs = 15000 } = {}) {
  if (!VALID_COMMANDS.has(commandName)) {
    throw new Error(`Unsupported command: ${commandName}`);
  }
  if (!_db || !_auth?.currentUser) {
    throw new Error('Firebase is not authenticated/connected.');
  }

  const paths = getDevicePaths(DEVICE_ID);
  const commandId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    command_id: commandId,
    device_id: DEVICE_ID,
    command: commandName,
    status: 'pending',
    created_at: Date.now(),
  };

  const pendingCmdRef = ref(_db, `${paths.commandsPending}/${commandId}`);
  const ackCmdRef = ref(_db, `${paths.commandsAcknowledged}/${commandId}`);
  const execCmdRef = ref(_db, `${paths.commandsExecuted}/${commandId}`);

  await set(pendingCmdRef, payload);
  onProgress?.({ command_id: commandId, command: commandName, status: 'pending' });

  return new Promise((resolve, reject) => {
    let settled = false;
    const localUnsubs = [];

    const cleanup = () => {
      clearTimeout(timer);
      localUnsubs.forEach((u) => { try { u(); } catch (_) {} });
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`ESP32 did not confirm "${commandName}" within ${Math.round(timeoutMs / 1000)}s (device may be offline).`));
    }, timeoutMs);

    localUnsubs.push(onValue(pendingCmdRef, (snap) => {
      if (settled || !snap.exists()) return;
      const val = snap.val();
      if (val?.status) {
        onProgress?.({ command_id: commandId, command: commandName, status: val.status });
      }
    }));

    localUnsubs.push(onValue(ackCmdRef, (snap) => {
      if (settled || !snap.exists()) return;
      const val = snap.val();
      if (val?.status) {
        onProgress?.({ command_id: commandId, command: commandName, status: val.status });
      }
    }));

    localUnsubs.push(onValue(execCmdRef, (snap) => {
      if (settled || !snap.exists()) return;
      const val = snap.val();
      if (val?.status === 'success' || val?.status === 'failed') {
        settled = true;
        cleanup();
        onProgress?.({
          command_id: commandId,
          command: commandName,
          status: val.status,
          message: val.message,
          actuators: val.actuators,
        });
        if (val.status === 'success') {
          resolve({
            ok: true,
            command_id: commandId,
            status: 'success',
            message: val.message || `${commandName} executed`,
            actuators: val.actuators,
          });
        } else {
          reject(new Error(val.message || `ESP32 reported failure executing ${commandName}`));
        }
      }
    }, (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(formatFirebaseError(err)));
    }));
  });
}

/**
 * Fetch paginated or date-range historical records from Firebase RTDB.
 */
export async function fetchHistoryPage({ endBeforeTs = null, startTs = null, endTs = null, limit = 30 } = {}) {
  if (!_db || !_auth?.currentUser) {
    throw new Error('Firebase is not connected.');
  }

  const historyRef = ref(_db, getDevicePaths(DEVICE_ID).sensorsHistory);
  let q;

  if (startTs !== null && endTs !== null) {
    q = query(historyRef, orderByChild('timestamp'), startAt(startTs), endAt(endTs), limitToLast(limit));
  } else if (endBeforeTs !== null) {
    q = query(historyRef, orderByChild('timestamp'), endBefore(endBeforeTs), limitToLast(limit));
  } else {
    q = query(historyRef, orderByChild('timestamp'), limitToLast(limit));
  }

  const snap = await get(q);
  if (!snap.exists()) return [];

  const records = [];
  snap.forEach((child) => {
    const packet = normalizeTelemetryPacket(child.val(), child.key);
    if (packet) {
      _seenHistoryKeys.add(child.key);
      records.push(packet);
    }
  });

  records.sort((a, b) => b.timestamp - a.timestamp);
  return records;
}

/**
 * Update device upload interval in Firebase configuration.
 */
export async function setUploadInterval(intervalMs) {
  if (!_db || !_auth?.currentUser) {
    throw new Error('Firebase is not connected.');
  }
  const ms = Math.max(1500, Math.min(300000, Math.round(Number(intervalMs))));
  if (!Number.isFinite(ms)) throw new Error('Invalid upload interval');
  await set(ref(_db, getDevicePaths(DEVICE_ID).uploadInterval), ms);
  return ms;
}

/**
 * Ensure Firebase App + Anonymous Auth are ready before user/admin RTDB calls.
 */
export async function ensureFirebaseReady() {
  if (_db && _auth?.currentUser) return true;
  const res = await initFirebase();
  if (!res.ok) {
    throw new Error(res.error || 'Unable to connect to Firebase.');
  }
  return true;
}

// ---- Users, Sign-up Requests & Per-User Logs ----

export async function getUserRecord(username) {
  await ensureFirebaseReady();
  const snap = await get(ref(_db, getUserPaths().user(username)));
  return snap.exists() ? snap.val() : null;
}

export async function listUsers() {
  await ensureFirebaseReady();
  const snap = await get(ref(_db, getUserPaths().users));
  if (!snap.exists()) return [];
  const list = [];
  snap.forEach((child) => {
    list.push(child.val());
  });
  return list;
}

export async function saveUserRecord(username, userData) {
  await ensureFirebaseReady();
  await set(ref(_db, getUserPaths().user(username)), userData);
  return userData;
}

export async function patchUserRecord(username, partial) {
  await ensureFirebaseReady();
  await update(ref(_db, getUserPaths().user(username)), partial);
}

export async function removeUserRecord(username) {
  if (username === 'sheikdavood' || username === 'admin') {
    throw new Error('Permanent admin account cannot be deleted.');
  }
  await ensureFirebaseReady();
  await remove(ref(_db, getUserPaths().user(username)));
}

export async function listSignupRequests() {
  await ensureFirebaseReady();
  const snap = await get(ref(_db, getUserPaths().signupRequests));
  if (!snap.exists()) return [];
  const list = [];
  snap.forEach((child) => {
    list.push(child.val());
  });
  list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return list;
}

export async function saveSignupRequest(requestData) {
  await ensureFirebaseReady();
  await set(ref(_db, getUserPaths().signupRequest(requestData.requestId)), requestData);
  return requestData;
}

export async function removeSignupRequest(requestId) {
  await ensureFirebaseReady();
  await remove(ref(_db, getUserPaths().signupRequest(requestId)));
}

/**
 * Mirror a live telemetry packet into a specific user's personal log in Firebase RTDB
 * so multi-user analytics and admin per-user audit work cleanly without modifying ESP32 hardware.
 */
export async function appendUserTelemetryLog(username, packet) {
  if (!username || !packet) return;
  await ensureFirebaseReady();
  const ts = Number(packet.timestamp) || Date.now();
  const record = {
    timestamp: ts,
    distance: Number(packet.distance) || 0,
    methane: Number(packet.methane) || 0,
    pressure: Number(packet.pressure) || 1013.25,
    outsideTemp: Number(packet.outsideTemp) || 0,
    humidity: Number(packet.humidity) || 0,
    slurryTemp: Number(packet.slurryTemp) || 0,
    stirrer: Boolean(packet.stirrer),
    grinder: Boolean(packet.grinder),
    outlet: Boolean(packet.outlet),
    source: packet.source || 'firebase',
  };
  await set(ref(_db, getUserPaths().userLogRecord(username, String(ts))), record);
}

export async function fetchUserTelemetryLogs(username, limit = 250) {
  if (!username) return [];
  await ensureFirebaseReady();
  const q = query(
    ref(_db, getUserPaths().userLogs(username)),
    orderByChild('timestamp'),
    limitToLast(limit)
  );
  const snap = await get(q);
  if (!snap.exists()) return [];
  const rows = [];
  snap.forEach((child) => {
    const val = child.val();
    if (val && val.timestamp) rows.push(val);
  });
  rows.sort((a, b) => a.timestamp - b.timestamp);
  return rows;
}
