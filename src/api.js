/**
 * api.js — GOBARDHAN USB Web Serial Communication Layer (Backup Mode)
 * Dedicated Web Serial API Driver — 115200 Baud, Event-Driven, Command Ack Verified
 */

// Internal state
let _port = null;
let _reader = null;
let _isConnected = false;
let _isConnectedRequested = false;
let _lastData = null;
let _lastDataTime = null;
let _packetCount = 0;
let _readLoopPromise = null;

// Callbacks
const _connectionListeners = new Set();
const _dataListeners = new Set();
const _ackListeners = new Set();

export function isWebSerialSupported() {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

/**
 * Register connection state change listener
 * @param {(connected: boolean, error?: string) => void} callback
 */
export function onConnectionChange(callback) {
  if (typeof callback === 'function') {
    _connectionListeners.add(callback);
  }
}

export function offConnectionChange(callback) {
  _connectionListeners.delete(callback);
}

/**
 * Register sensor data packet listener (Event-Driven)
 * @param {(data: object) => void} callback
 */
export function onData(callback) {
  if (typeof callback === 'function') {
    _dataListeners.add(callback);
    if (_lastData) {
      try { callback(_lastData); } catch (e) { console.error(e); }
    }
  }
}

export function offData(callback) {
  _dataListeners.delete(callback);
}

export function onCommandAck(callback) {
  if (typeof callback === 'function') {
    _ackListeners.add(callback);
  }
}

export function offCommandAck(callback) {
  _ackListeners.delete(callback);
}

function _setConnected(state, err = null) {
  if (_isConnected !== state || err) {
    _isConnected = state;
    _connectionListeners.forEach((fn) => {
      try { fn(state, err); } catch (e) { console.error(e); }
    });
  }
}

function _emitData(data) {
  _dataListeners.forEach((fn) => {
    try { fn(data); } catch (e) { console.error(e); }
  });
}

function _emitAck(ack) {
  _ackListeners.forEach((fn) => {
    try { fn(ack); } catch (e) { console.error(e); }
  });
}

export function isConnected() {
  return _isConnected;
}

export function getLastData() {
  return _lastData;
}

export function getLastDataTime() {
  return _lastDataTime;
}

export function getPacketCount() {
  return _packetCount;
}

// Listen for physical hardware detach
if (typeof navigator !== 'undefined' && 'serial' in navigator) {
  navigator.serial.addEventListener('disconnect', (event) => {
    if (event.target === _port) {
      console.warn('[GOBARDHAN] USB Serial Device was physically disconnected.');
      disconnectPort('Device unplugged');
    }
  });
}

/**
 * Connect to ESP32 via Web Serial API
 */
export async function connectPort() {
  if (!isWebSerialSupported()) {
    const msg = 'Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge.';
    _setConnected(false, msg);
    throw new Error(msg);
  }

  if (_port) {
    await disconnectPort('Reconnecting');
  }

  try {
    // Prompt user to select available COM port
    _port = await navigator.serial.requestPort();
    await _port.open({
      baudRate: 115200,
      bufferSize: 8192,
    });

    _isConnectedRequested = true;
    _lastDataTime = Date.now();
    _packetCount = 0;
    _setConnected(true);

    console.log('[GOBARDHAN] Serial port opened at 115200 baud.');
    _readLoopPromise = _runReadLoop();
    return true;
  } catch (err) {
    console.error('[GOBARDHAN] Failed to open Serial Port:', err);
    _port = null;
    _isConnectedRequested = false;
    _setConnected(false, err.message);
    return false;
  }
}

/**
 * Disconnect and release locks
 */
export async function disconnectPort(reason = 'User disconnected') {
  if (!_port && !_isConnected) return;
  console.log('[GOBARDHAN] Disconnecting serial port:', reason);
  _isConnectedRequested = false;

  if (_reader) {
    try {
      await _reader.cancel();
    } catch (_) { /* ignore cancel error */ }
    try {
      _reader.releaseLock();
    } catch (_) { /* ignore lock error */ }
    _reader = null;
  }

  if (_port) {
    try {
      await _port.close();
    } catch (e) {
      console.debug('[GOBARDHAN] Error while closing port:', e);
    }
    _port = null;
  }

  const errMsg = reason && reason !== 'User disconnected' && reason !== 'Switched to Firebase mode' ? reason : null;
  _setConnected(false, errMsg);
  console.log('[GOBARDHAN] Serial port closed.');
}

/**
 * Continuous, error-resilient Serial Read Loop
 */
async function _runReadLoop() {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (_port && _isConnectedRequested) {
    if (!_port.readable) {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }

    try {
      _reader = _port.readable.getReader();
    } catch (lockErr) {
      console.warn('[GOBARDHAN] Could not get readable stream lock:', lockErr);
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }

    try {
      while (_isConnectedRequested) {
        const { value, done } = await _reader.read();
        if (done) break;

        if (value) {
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/[\r\n]+/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;

            const startIdx = line.indexOf('{');
            const endIdx = line.lastIndexOf('}');
            if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
              continue;
            }

            const jsonStr = line.substring(startIdx, endIdx + 1);
            try {
              const parsed = JSON.parse(jsonStr);

              if (parsed.distance !== undefined || parsed.methane !== undefined) {
                const cleanData = _parseSensorData(parsed);
                _lastData = cleanData;
                _lastDataTime = Date.now();
                _packetCount++;
                _setConnected(true);
                _emitData(cleanData);
              } else if (parsed.ok !== undefined) {
                console.log('[GOBARDHAN] ESP32 Serial Ack:', parsed);
                _emitAck(parsed);
              }
            } catch {
              console.debug('[GOBARDHAN] Non-JSON line ignored:', jsonStr.substring(0, 40));
            }
          }
        }
      }
    } catch (readErr) {
      if (_isConnectedRequested) {
        console.warn('[GOBARDHAN] Transient read error (resuming):', readErr.message);
      }
    } finally {
      if (_reader) {
        try { _reader.releaseLock(); } catch (_) {}
        _reader = null;
      }
    }

    if (!_isConnectedRequested) break;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Normalize and sanitize incoming sensor data
 */
function _parseSensorData(raw) {
  const ts = Number(raw.timestamp);
  return {
    recordId: `serial_${Date.now()}`,
    timestamp: Number.isFinite(ts) && ts >= 1700000000000 ? ts : Date.now(),
    distance: _toFloat(raw.distance, 0),
    methane: _toFloat(raw.methane, 0),
    pressure: _toFloat(raw.pressure, 1013.25),
    outsideTemp: _toFloat(raw.outsideTemp, 0),
    humidity: _toFloat(raw.humidity, 0),
    slurryTemp: _toFloat(raw.slurryTemp, 0),
    stirrer: Boolean(raw.stirrer),
    grinder: Boolean(raw.grinder),
    outlet: Boolean(raw.outlet),
    source: 'serial',
  };
}

function _toFloat(val, fallback) {
  const n = parseFloat(val);
  return Number.isNaN(n) ? fallback : n;
}

/**
 * Send command JSON string to ESP32 and wait for serial execution confirmation.
 */
async function _sendSerialCommand(cmdName, timeoutMs = 5000) {
  if (!_port || !_port.writable) {
    throw new Error('Serial port not connected or not writable');
  }

  const commandId = `serial_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const ackPromise = cmdName === 'getData'
    ? Promise.resolve({ ok: true, cmd: cmdName })
    : new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          offCommandAck(handler);
          reject(new Error(`ESP32 did not acknowledge "${cmdName}" over USB Serial.`));
        }, timeoutMs);

        const handler = (ack) => {
          if (settled) return;
          if (ack.cmd === cmdName || ack.command_id === commandId) {
            settled = true;
            clearTimeout(timer);
            offCommandAck(handler);
            if (ack.ok) {
              resolve(ack);
            } else {
              reject(new Error(ack.error || `ESP32 rejected command: ${cmdName}`));
            }
          }
        };
        onCommandAck(handler);
      });

  const writer = _port.writable.getWriter();
  try {
    const payload = JSON.stringify({ cmd: cmdName, command_id: commandId }) + '\n';
    const encoded = new TextEncoder().encode(payload);
    await writer.write(encoded);
    console.log('[GOBARDHAN] Serial Command sent:', cmdName);
  } finally {
    try { writer.releaseLock(); } catch (_) {}
  }

  return ackPromise;
}

// Actuator command wrappers
export async function stirrerOn()   { return _sendSerialCommand('stirrerOn'); }
export async function stirrerOff()  { return _sendSerialCommand('stirrerOff'); }
export async function grinderOn()   { return _sendSerialCommand('grinderOn'); }
export async function grinderOff()  { return _sendSerialCommand('grinderOff'); }
export async function outletOpen()  { return _sendSerialCommand('outletOpen'); }
export async function outletClose() { return _sendSerialCommand('outletClose'); }
export async function requestData() { return _sendSerialCommand('getData'); }
