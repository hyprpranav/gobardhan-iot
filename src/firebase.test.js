import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIREBASE_CONFIG,
  validateFirebaseConfig,
  getDevicePaths,
  isPlaceholderValue,
} from './firebaseConfig.js';
import { normalizeTelemetryPacket, formatFirebaseError } from './firebaseService.js';

test('FIREBASE_CONFIG validates cleanly and placeholder detector rejects template strings', () => {
  const res = validateFirebaseConfig(FIREBASE_CONFIG);
  assert.equal(res.valid, true);
  assert.equal(isPlaceholderValue('YOUR_FIREBASE_API_KEY'), true);

  const placeholderRes = validateFirebaseConfig({
    apiKey: 'YOUR_FIREBASE_API_KEY',
    authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
    projectId: 'YOUR_PROJECT_ID',
    databaseURL: 'https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com',
    appId: 'YOUR_FIREBASE_APP_ID',
  });
  assert.equal(placeholderRes.valid, false);
  assert.ok(placeholderRes.missing.includes('apiKey'));
  assert.ok(placeholderRes.missing.includes('databaseURL'));
});

test('validateFirebaseConfig accepts valid Firebase project credentials and rejects bad URLs', () => {
  const validCfg = {
    apiKey: 'AIzaSyTestKey1234567890',
    authDomain: 'gobardhan-iot-test.firebaseapp.com',
    projectId: 'gobardhan-iot-test',
    databaseURL: 'https://gobardhan-iot-test-default-rtdb.firebaseio.com',
    appId: '1:1234567890:web:abcdef123456',
  };
  assert.deepEqual(validateFirebaseConfig(validCfg).valid, true);

  const badUrlCfg = { ...validCfg, databaseURL: 'http://example.com' };
  const badRes = validateFirebaseConfig(badUrlCfg);
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some((e) => e.includes('databaseURL')));
});

test('getDevicePaths produces canonical paths aligned with ESP32 firmware', () => {
  const paths = getDevicePaths('esp32_01');
  assert.equal(paths.status, 'GOBARdhan/devices/esp32_01/status');
  assert.equal(paths.sensorsLatest, 'GOBARdhan/devices/esp32_01/sensors/latest');
  assert.equal(paths.sensorsHistory, 'GOBARdhan/devices/esp32_01/sensors/history');
  assert.equal(paths.commandsPending, 'GOBARdhan/devices/esp32_01/commands/pending');
  assert.equal(paths.commandsAcknowledged, 'GOBARdhan/devices/esp32_01/commands/acknowledged');
  assert.equal(paths.commandsExecuted, 'GOBARdhan/devices/esp32_01/commands/executed');
  assert.equal(paths.uploadInterval, 'GOBARdhan/devices/esp32_01/configuration/upload_interval');
});

test('normalizeTelemetryPacket extracts structured Firebase readings and actuator states', () => {
  const ts = 1764470000000;
  const structured = {
    timestamp: ts,
    device_id: 'esp32_01',
    actuators: { stirrer: true, grinder: false, outlet: true },
    readings: {
      distance: { sensor_name: 'HC-SR04', sensor_value: 42.5, unit: 'cm', timestamp: ts, device_id: 'esp32_01', status: 'valid' },
      methane: { sensor_name: 'MQ-4', sensor_value: 1120, unit: 'ADC', timestamp: ts, device_id: 'esp32_01', status: 'valid' },
      pressure: { sensor_name: 'BMP180', sensor_value: 1012.4, unit: 'hPa', timestamp: ts, device_id: 'esp32_01', status: 'valid' },
      outside_temp: { sensor_name: 'DHT11', sensor_value: 29.5, unit: 'C', timestamp: ts, device_id: 'esp32_01', status: 'valid' },
      humidity: { sensor_name: 'DHT11', sensor_value: 58, unit: '%', timestamp: ts, device_id: 'esp32_01', status: 'valid' },
      slurry_temp: { sensor_name: 'DS18B20', sensor_value: 35.2, unit: 'C', timestamp: ts, device_id: 'esp32_01', status: 'valid' },
    },
  };

  const normalized = normalizeTelemetryPacket(structured, String(ts));
  assert.equal(normalized.distance, 42.5);
  assert.equal(normalized.methane, 1120);
  assert.equal(normalized.pressure, 1012.4);
  assert.equal(normalized.outsideTemp, 29.5);
  assert.equal(normalized.humidity, 58);
  assert.equal(normalized.slurryTemp, 35.2);
  assert.equal(normalized.stirrer, true);
  assert.equal(normalized.grinder, false);
  assert.equal(normalized.outlet, true);
  assert.equal(normalized.timestamp, ts);
  assert.equal(normalized.source, 'firebase');
});

test('formatFirebaseError maps common auth and permission errors clearly', () => {
  assert.match(formatFirebaseError({ code: 'auth/invalid-api-key' }), /API Key/i);
  assert.match(formatFirebaseError({ code: 'auth/operation-not-allowed' }), /Anonymous Authentication/i);
  assert.match(formatFirebaseError({ message: 'PERMISSION_DENIED: Permission denied' }), /Permission Denied/i);
});
