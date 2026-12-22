import test from 'node:test';
import assert from 'node:assert/strict';
import {
  csvCell,
  rowsToCsv,
  buildAllSensorTable,
  buildSingleSensorTable,
  buildWeatherHistoryTable,
  buildComparisonAndGasEstimateTable,
  sanitizeUsersForExport,
  buildUsersTable,
} from './exportService.js';

const sampleReadings = [
  {
    timestamp: 1735689600000,
    distance: 32.0,
    methane: 1240,
    pressure: 1012.5,
    slurryTemp: 33.4,
    outsideTemp: 29.5,
    humidity: 62,
    stirrer: true,
    grinder: false,
    outlet: false,
    mergedCount: 3,
    emergency: false,
    source: 'archive',
  },
];

test('csvCell and rowsToCsv escape commas and quotes safely', () => {
  assert.equal(csvCell('Karur, TN'), '"Karur, TN"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  const csv = rowsToCsv(['City', 'Temp'], [['Karur, TN', 32]]);
  assert.equal(csv, 'City,Temp\n"Karur, TN",32');
});

test('buildAllSensorTable & buildSingleSensorTable project expected columns', () => {
  const all = buildAllSensorTable(sampleReadings, 80);
  assert.equal(all.rows.length, 1);
  assert.equal(all.headers[0], 'DateTime');
  assert.equal(all.rows[0][3], '60.0'); // (80-32)/80*100

  const methaneOnly = buildSingleSensorTable(sampleReadings, 'methane', 80);
  assert.deepEqual(methaneOnly.headers, ['DateTime', 'EpochMs', 'Methane_ADC', 'Status', 'MergedCount', 'Emergency', 'Source']);
  assert.equal(methaneOnly.rows[0][2], 1240);
});

test('buildWeatherHistoryTable and buildComparisonAndGasEstimateTable correlate weather & gas runtime', () => {
  const loc = { label: 'Karur, Tamil Nadu, India', lat: 11.0567, lon: 78.0483 };
  const bundle = {
    current: { tempC: 30.0, humidity: 60, condition: 'Clear Sky' },
    daily: [
      { date: '2025-01-01', tempMean: 29.0, tempMin: 24, tempMax: 34, humidity: 65, precipMm: 2.1, soilTempC: 28.2, condition: 'Mainly Clear' },
    ],
  };

  const wx = buildWeatherHistoryTable(loc, bundle);
  assert.equal(wx.rows.length, 1);
  assert.equal(wx.rows[0][1], 'Karur, Tamil Nadu, India');

  const cmp = buildComparisonAndGasEstimateTable(sampleReadings, loc, bundle);
  assert.equal(cmp.rows.length, 1);
  assert.equal(cmp.rows[0][4], 29.0);
  assert.equal(cmp.rows[0][10], '0.5'); // 29.5 - 29.0
  assert.ok(cmp.rows[0][15] > 0); // EstGasRuntime_Hours
});

test('sanitizeUsersForExport strips passwordHash and preserves registration metadata', () => {
  const users = [
    {
      name: 'Dr. K. Sheikdavood',
      regNo: 'GUIDE-ECE',
      username: 'sheikdavood',
      email: 'sheikdavood@gmail.com',
      role: 'admin',
      permanent: true,
      passwordHash: 'secret_hash_should_never_leak',
      createdAt: 1735689600000,
    },
  ];
  const { safeUsers, rows } = buildUsersTable(users);
  assert.equal(safeUsers.length, 1);
  assert.equal('passwordHash' in safeUsers[0], false);
  assert.equal(rows[0][2], 'sheikdavood');
  assert.equal(rows[0][5], 'YES');
});
