/**
 * connectionManager.js — Unified Dual-Mode Connection-State Manager
 *
 * Coordinates:
 *   MODE 1 (PRIMARY): Wi-Fi + Firebase Realtime Database
 *   MODE 2 (BACKUP):  USB Web Serial API (115200 baud)
 *
 * Prevents conflicting simultaneous connections and duplicate telemetry updates.
 */

import * as serialApi from './api.js';
import * as fbService from './firebaseService.js';

const ESP32_OFFLINE_THRESHOLD_MS = 30000; // 30s without heartbeat -> ESP32 Offline

const _state = {
  activeMode: 'none', // 'firebase' | 'serial' | 'none'
  firebaseAuth: 'idle', // 'idle' | 'authenticating' | 'authenticated' | 'failed' | 'unconfigured'
  firebaseConnected: false,
  wifiConnected: null, // null | true | false
  wifiRssi: null,
  esp32Online: false,
  usbConnected: false,
  uploadStatus: 'idle', // 'idle' | 'uploading' | 'success' | 'error'
  commandStatus: 'idle', // 'idle' | 'pending' | 'received' | 'executing' | 'executed' | 'failed'
  lastCommandInfo: null,
  lastError: null,
  lastDataTime: null,
  lastDeviceSeen: null,
  packetCount: 0,
  systemInfo: null,
  uploadIntervalMs: 5000,
};

let _initialized = false;
let _unsubs = [];
let _lastSensorSignature = '';
let _watchdogTimer = null;

const _stateListeners = new Set();
const _telemetryListeners = new Set();
const _historyListeners = new Set();
const _commandListeners = new Set();

function _emitState() {
  const snapshot = getState();
  _stateListeners.forEach((fn) => {
    try { fn(snapshot); } catch (e) { console.error('[ConnectionManager] State listener error:', e); }
  });
}

function _emitTelemetry(packet) {
  const sig = `${packet.source}:${packet.timestamp}:${packet.distance}:${packet.methane}:${packet.stirrer}:${packet.grinder}:${packet.outlet}`;
  if (sig === _lastSensorSignature) return;
  _lastSensorSignature = sig;

  _state.lastDataTime = packet.timestamp || Date.now();
  _state.packetCount += 1;
  _emitState();

  _telemetryListeners.forEach((fn) => {
    try { fn(packet); } catch (e) { console.error('[ConnectionManager] Telemetry listener error:', e); }
  });
}

function _emitHistory(packet) {
  _historyListeners.forEach((fn) => {
    try { fn(packet); } catch (e) { console.error('[ConnectionManager] History listener error:', e); }
  });
}

function _emitCommand(info) {
  _commandListeners.forEach((fn) => {
    try { fn(info); } catch (e) { console.error('[ConnectionManager] Command listener error:', e); }
  });
}

export function getState() {
  return { ..._state };
}

export function onStateChange(fn) {
  if (typeof fn === 'function') {
    _stateListeners.add(fn);
    fn(getState());
    return () => _stateListeners.delete(fn);
  }
  return () => {};
}

export function onTelemetry(fn) {
  if (typeof fn === 'function') {
    _telemetryListeners.add(fn);
    return () => _telemetryListeners.delete(fn);
  }
  return () => {};
}

export function onHistory(fn) {
  if (typeof fn === 'function') {
    _historyListeners.add(fn);
    return () => _historyListeners.delete(fn);
  }
  return () => {};
}

export function onCommandProgress(fn) {
  if (typeof fn === 'function') {
    _commandListeners.add(fn);
    return () => _commandListeners.delete(fn);
  }
  return () => {};
}

function _evaluateEsp32Online() {
  if (_state.activeMode === 'serial') {
    _state.esp32Online = _state.usbConnected;
    return;
  }
  if (_state.activeMode === 'firebase') {
    const seenAt = _state.lastDeviceSeen || _state.lastDataTime;
    const isFresh = seenAt ? (Date.now() - seenAt) < ESP32_OFFLINE_THRESHOLD_MS : false;
    _state.esp32Online = Boolean(_state.firebaseConnected && _state.wifiConnected !== false && isFresh);
    return;
  }
  _state.esp32Online = false;
}

/**
 * Initialize Connection Manager and start Primary Mode (Wi-Fi + Firebase).
 */
export async function start() {
  if (_initialized) return;
  _initialized = true;

  // Bind Firebase service events
  _unsubs.push(fbService.subscribe('onAuthChange', (authInfo) => {
    _state.firebaseAuth = authInfo.status;
    if (authInfo.error) {
      _state.lastError = authInfo.error;
    } else if (authInfo.status === 'authenticated') {
      if (_state.lastError && _state.firebaseConnected) _state.lastError = null;
    }
    _emitState();
  }));

  _unsubs.push(fbService.subscribe('onFirebaseConnected', (connected) => {
    _state.firebaseConnected = connected;
    if (connected) {
      _state.lastError = null;
    }
    _evaluateEsp32Online();
    _emitState();
  }));

  _unsubs.push(fbService.subscribe('onDeviceStatus', (statusObj) => {
    if (!statusObj) {
      _state.wifiConnected = null;
      _state.wifiRssi = null;
      _state.esp32Online = false;
      _emitState();
      return;
    }
    const lastSeen = Number(statusObj.last_seen) || 0;
    _state.lastDeviceSeen = lastSeen || _state.lastDeviceSeen;
    _state.wifiRssi = typeof statusObj.wifi_rssi === 'number' ? statusObj.wifi_rssi : _state.wifiRssi;
    _state.wifiConnected = statusObj.wifi_connected !== undefined
      ? Boolean(statusObj.wifi_connected)
      : (statusObj.connection === 'online');

    _evaluateEsp32Online();
    _emitState();
  }));

  _unsubs.push(fbService.subscribe('onLatestSensor', (packet) => {
    if (_state.activeMode !== 'firebase') return; // Prevent duplicate updates during USB Serial mode
    _state.lastDeviceSeen = Math.max(_state.lastDeviceSeen || 0, packet.timestamp || 0);
    _state.uploadStatus = 'success';
    _state.wifiConnected = true;
    _evaluateEsp32Online();
    _emitTelemetry(packet);
    _emitHistory(packet);
  }));

  _unsubs.push(fbService.subscribe('onHistoryRecord', (packet) => {
    _emitHistory(packet);
  }));

  _unsubs.push(fbService.subscribe('onSystemInfo', (info) => {
    _state.systemInfo = info;
    if (info?.last_error) {
      _state.lastError = `ESP32: ${info.last_error}`;
    }
    _emitState();
  }));

  _unsubs.push(fbService.subscribe('onConfigChange', (cfg) => {
    if (typeof cfg?.upload_interval === 'number') {
      _state.uploadIntervalMs = cfg.upload_interval;
      _emitState();
    }
  }));

  _unsubs.push(fbService.subscribe('onCommandUpdate', (info) => {
    _state.lastCommandInfo = info;
    if (info.status === 'received' || info.status === 'executing') {
      _state.commandStatus = info.status;
    } else if (info.status === 'success') {
      _state.commandStatus = 'executed';
    } else if (info.status === 'failed') {
      _state.commandStatus = 'failed';
    }
    _emitCommand(info);
    _emitState();
  }));

  _unsubs.push(fbService.subscribe('onError', (errMsg) => {
    _state.lastError = errMsg;
    _emitState();
  }));

  // Bind USB Serial Backup events
  const serialConnHandler = (connected, err) => {
    _state.usbConnected = connected;
    if (connected) {
      // Exclusive transport: deactivate Firebase live stream while USB Serial is active
      _state.activeMode = 'serial';
      _state.lastError = null;
      _state.esp32Online = true;
      fbService.detachListeners();
    } else {
      if (err) _state.lastError = err;
      if (_state.activeMode === 'serial') {
        _state.activeMode = 'none';
        _state.esp32Online = false;
      }
    }
    _emitState();
  };
  serialApi.onConnectionChange(serialConnHandler);
  _unsubs.push(() => serialApi.offConnectionChange(serialConnHandler));

  const serialDataHandler = (packet) => {
    if (_state.activeMode !== 'serial') return;
    _state.esp32Online = true;
    _state.uploadStatus = 'success';
    _emitTelemetry(packet);
    _emitHistory(packet);
  };
  serialApi.onData(serialDataHandler);
  _unsubs.push(() => serialApi.offData(serialDataHandler));

  // Periodic watchdog to detect stale ESP32 online state
  _watchdogTimer = setInterval(() => {
    const prevOnline = _state.esp32Online;
    _evaluateEsp32Online();
    if (prevOnline !== _state.esp32Online) {
      _emitState();
    }
  }, 5000);

  // Attempt Primary Mode: Wi-Fi + Firebase
  await connectFirebasePrimary();
}

/**
 * Connect/Switch to Mode 1: Wi-Fi + Firebase Cloud (Primary)
 */
export async function connectFirebasePrimary() {
  if (serialApi.isConnected()) {
    await serialApi.disconnectPort('Switched to Firebase mode');
  }

  _state.activeMode = 'firebase';
  _state.packetCount = 0;
  _lastSensorSignature = '';
  _emitState();

  const res = await fbService.initFirebase();
  if (!res.ok) {
    _state.firebaseConnected = false;
    _state.lastError = res.error;
    _evaluateEsp32Online();
    _emitState();
    return res;
  }

  fbService.attachListeners(30);
  _evaluateEsp32Online();
  _emitState();
  return { ok: true };
}

/**
 * Connect/Switch to Mode 2: USB Serial (Backup)
 */
export async function connectUsbBackup() {
  // Pause Firebase listeners first to avoid dual conflicting updates
  fbService.detachListeners();
  _state.firebaseConnected = false;
  _state.packetCount = 0;
  _lastSensorSignature = '';

  const ok = await serialApi.connectPort();
  if (ok) {
    _state.activeMode = 'serial';
    _state.usbConnected = true;
    _state.esp32Online = true;
    _state.lastError = null;
  } else {
    _state.activeMode = 'none';
    _state.usbConnected = false;
    _state.esp32Online = false;
  }
  _emitState();
  return ok;
}

export async function disconnectUsbBackup() {
  await serialApi.disconnectPort('User disconnected');
  _state.usbConnected = false;
  if (_state.activeMode === 'serial') {
    _state.activeMode = 'none';
    _state.esp32Online = false;
  }
  _emitState();
}

export function isAnyTransportConnected() {
  if (_state.activeMode === 'serial') return _state.usbConnected;
  if (_state.activeMode === 'firebase') return _state.firebaseConnected && _state.firebaseAuth === 'authenticated';
  return false;
}

/**
 * Dispatch an actuator command via the active transport (Firebase Primary or USB Serial Backup).
 * Only resolves when ESP32 confirms actual execution.
 */
export async function sendActuatorCommand(commandName) {
  if (_state.activeMode === 'serial') {
    if (!serialApi.isConnected()) {
      throw new Error('USB Serial port is not connected.');
    }
    _state.commandStatus = 'pending';
    _state.lastCommandInfo = { command: commandName, status: 'pending', timestamp: Date.now() };
    _emitState();

    const fnMap = {
      stirrerOn: serialApi.stirrerOn,
      stirrerOff: serialApi.stirrerOff,
      grinderOn: serialApi.grinderOn,
      grinderOff: serialApi.grinderOff,
      outletOpen: serialApi.outletOpen,
      outletClose: serialApi.outletClose,
    };
    const fn = fnMap[commandName];
    if (!fn) throw new Error(`Unknown command: ${commandName}`);

    try {
      const ack = await fn();
      _state.commandStatus = 'executed';
      _state.lastCommandInfo = {
        command: commandName,
        status: 'success',
        message: `USB Serial confirmed: ${commandName}`,
        timestamp: Date.now(),
      };
      _emitState();
      return ack;
    } catch (err) {
      _state.commandStatus = 'failed';
      _state.lastCommandInfo = {
        command: commandName,
        status: 'failed',
        message: err.message,
        timestamp: Date.now(),
      };
      _emitState();
      throw err;
    }
  }

  if (_state.activeMode === 'firebase') {
    if (!fbService.isFirebaseReady() || !_state.firebaseConnected) {
      throw new Error('Firebase Cloud is not connected. Configure Firebase or switch to USB Serial Backup.');
    }
    if (!_state.esp32Online) {
      throw new Error('ESP32 is currently OFFLINE on Firebase. Wait for device online status or use USB Serial Backup.');
    }

    _state.commandStatus = 'pending';
    _state.lastCommandInfo = { command: commandName, status: 'pending', timestamp: Date.now() };
    _emitState();

    try {
      const result = await fbService.sendCommand(commandName, {
        onProgress: (info) => {
          _state.lastCommandInfo = { ...info, timestamp: Date.now() };
          if (info.status === 'pending' || info.status === 'received' || info.status === 'executing') {
            _state.commandStatus = info.status;
          } else if (info.status === 'success') {
            _state.commandStatus = 'executed';
          } else if (info.status === 'failed') {
            _state.commandStatus = 'failed';
          }
          _emitCommand(info);
          _emitState();
        },
      });
      return result;
    } catch (err) {
      _state.commandStatus = 'failed';
      _state.lastCommandInfo = {
        command: commandName,
        status: 'failed',
        message: err.message,
        timestamp: Date.now(),
      };
      _emitState();
      throw err;
    }
  }

  throw new Error('No active connection. Connect via Firebase Cloud or USB Serial first.');
}

export async function loadHistoryPage(opts) {
  return fbService.fetchHistoryPage(opts);
}

export async function updateUploadInterval(intervalMs) {
  return fbService.setUploadInterval(intervalMs);
}

/**
 * Cleanly shut down all listeners and connections (on logout/unmount).
 */
export function stop() {
  if (_watchdogTimer) {
    clearInterval(_watchdogTimer);
    _watchdogTimer = null;
  }
  _unsubs.forEach((u) => { try { u(); } catch (_) {} });
  _unsubs = [];
  fbService.detachListeners();
  serialApi.disconnectPort('Dashboard closed').catch(() => {});
  _initialized = false;
  _state.activeMode = 'none';
  _state.esp32Online = false;
  _state.usbConnected = false;
  _state.firebaseConnected = false;
  _lastSensorSignature = '';
}
