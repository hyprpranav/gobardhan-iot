import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compressReadings,
  expandArchiveRecord,
  resampleReadings,
  getDayKey,
  getDayKeysInRange,
  formatBytes,
  computeStorageStats,
} from './compressionEngine.js';

function makePacket(offsetMs, overrides = {}) {
  return {
    timestamp: 1735689600000 + offsetMs,
    distance: 40.0,
    methane: 1055,
    pressure: 1013.2,
    outsideTemp: 30.1,
    humidity: 55,
    slurryTemp: 29.6,
    stirrer: false,
    grinder: false,
    outlet: false,
    source: 'firebase',
    ...overrides,
  };
}

test('compressReadings merges 5 steady readings within tolerance into 1 compact record', () => {
  const batch = [
    makePacket(0, { methane: 1054 }),
    makePacket(2000, { methane: 1055 }),
    makePacket(4000, { methane: 1056 }),
    makePacket(6000, { methane: 1055 }),
    makePacket(8000, { methane: 1054 }),
  ];
  const compressed = compressReadings(batch);
  assert.equal(compressed.length, 1);
  assert.equal(compressed[0].n, 5);
  assert.equal(compressed[0].mMin, 1054);
  assert.equal(compressed[0].mMax, 1056);
  assert.equal(compressed[0].em, 0);
});

test('compressReadings splits buckets on actuator state changes', () => {
  const batch = [
    makePacket(0, { stirrer: false }),
    makePacket(2000, { stirrer: false }),
    makePacket(4000, { stirrer: true }),
    makePacket(6000, { stirrer: true }),
  ];
  const compressed = compressReadings(batch);
  assert.equal(compressed.length, 2);
  assert.equal(compressed[0].s, 0);
  assert.equal(compressed[0].n, 2);
  assert.equal(compressed[1].s, 1);
  assert.equal(compressed[1].n, 2);
});

test('compressReadings preserves emergency high-methane and spike readings at full 2s resolution', () => {
  const batch = [
    makePacket(0, { methane: 1054 }),
    makePacket(2000, { methane: 1055 }),
    makePacket(4000, { methane: 1550 }), // Emergency high methane
    makePacket(6000, { methane: 1620 }), // Emergency high methane
    makePacket(8000, { methane: 1055 }),
    makePacket(10000, { methane: 1056 }),
  ];
  const compressed = compressReadings(batch);
  // Preserves initial steady bucket, both high-methane spikes, recovery edge (|1055-1620| >= 150), and post-recovery steady point
  assert.equal(compressed.length, 5);
  assert.equal(compressed[0].n, 2);
  assert.equal(compressed[0].em, 0);
  assert.equal(compressed[1].n, 1);
  assert.equal(compressed[1].em, 1);
  assert.equal(compressed[1].m, 1550);
  assert.equal(compressed[2].n, 1);
  assert.equal(compressed[2].em, 1);
  assert.equal(compressed[2].m, 1620);
  assert.equal(compressed[3].n, 1);
  assert.equal(compressed[3].em, 1);
  assert.equal(compressed[3].m, 1055);
  assert.equal(compressed[4].n, 1);
  assert.equal(compressed[4].em, 0);
});

test('expandArchiveRecord restores dashboard telemetry fields cleanly', () => {
  const compressed = compressReadings([
    makePacket(0, { methane: 1054, grinder: true }),
    makePacket(2000, { methane: 1056, grinder: true }),
  ]);
  const expanded = expandArchiveRecord(compressed[0], '2025-01-01_1735689600000');
  assert.equal(expanded.mergedCount, 2);
  assert.equal(expanded.methane, 1055);
  assert.equal(expanded.grinder, true);
  assert.equal(expanded.source, 'archive');
});

test('resampleReadings aggregates points into requested display bucket size', () => {
  const batch = [
    makePacket(0, { methane: 1000 }),
    makePacket(2000, { methane: 1010 }),
    makePacket(4000, { methane: 1020 }),
    makePacket(10000, { methane: 1040 }),
    makePacket(12000, { methane: 1050 }),
  ];
  const bucketed = resampleReadings(batch, 10000);
  assert.equal(bucketed.length, 2);
  assert.equal(bucketed[0].mergedCount, 3);
  assert.equal(bucketed[0].methane, 1010);
  assert.equal(bucketed[1].mergedCount, 2);
  assert.equal(bucketed[1].methane, 1045);
});

test('getDayKey & getDayKeysInRange cover multi-day ranges accurately', () => {
  const t1 = new Date(2026, 0, 10, 9, 0, 0).getTime();
  const t2 = new Date(2026, 0, 12, 18, 0, 0).getTime();
  assert.equal(getDayKey(t1), '2026-01-10');
  assert.deepEqual(getDayKeysInRange(t1, t2), ['2026-01-10', '2026-01-11', '2026-01-12']);
});

test('computeStorageStats & formatBytes report quota percentage and savings', () => {
  const stats = computeStorageStats({
    rawBytes: 33000,
    archiveBytes: 25000,
    otherBytes: 4000,
    quotaBytes: 2 * 1024 * 1024 * 1024,
    rawCount: 30,
    archiveRecordCount: 200,
    originalReadingsInArchive: 950,
  });
  assert.equal(stats.totalBytes, 62000);
  assert.equal(stats.status, 'normal');
  assert.ok(stats.savingsPct > 90);
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.000 GB');
});
