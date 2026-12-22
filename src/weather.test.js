import test from 'node:test';
import assert from 'node:assert/strict';
import {
  weatherCodeLabel,
  computeMonthWindowSummary,
  computeWeeklyClimateAverages,
  classifySoilAndClimateProfile,
  compareThermalSensors,
  buildMonthCalendarMatrix,
} from './weatherService.js';

function makeDailySample(days = 35, baseTemp = 31) {
  const arr = [];
  const start = new Date(2026, 5, 1);
  for (let i = 0; i < days; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    arr.push({
      date: ymd,
      tempMean: +(baseTemp + (i % 3) * 0.5).toFixed(1),
      tempMin: +(baseTemp - 4).toFixed(1),
      tempMax: +(baseTemp + 5).toFixed(1),
      humidity: 68,
      precipMm: i % 5 === 0 ? 12.4 : 0,
      soilTempC: +(baseTemp - 1).toFixed(1),
    });
  }
  return arr;
}

test('weatherCodeLabel maps WMO codes safely', () => {
  assert.equal(weatherCodeLabel(0), 'Clear Sky');
  assert.equal(weatherCodeLabel(63), 'Moderate Rain');
  assert.equal(weatherCodeLabel(95), 'Thunderstorm');
});

test('computeMonthWindowSummary & computeWeeklyClimateAverages group weeks cleanly', () => {
  const daily = makeDailySample(21, 30);
  const summary = computeMonthWindowSummary(daily, 30);
  assert.equal(summary.days, 21);
  assert.ok(summary.avgTemp >= 30);
  assert.equal(summary.avgHumidity, 68);

  const weeks = computeWeeklyClimateAverages(daily);
  assert.equal(weeks.length, 3);
  assert.equal(weeks[0].days, 7);
  assert.equal(weeks[0].rating, 'Prime Biogas');
});

test('classifySoilAndClimateProfile provides climate/soil conclusion for warm humid regions', () => {
  const daily = makeDailySample(45, 31);
  const profile = classifySoilAndClimateProfile(daily);
  assert.equal(profile.verdictLevel, 'normal');
  assert.ok(profile.efficiencyScore >= 85);
  assert.ok(profile.actionSteps.length >= 1);
});

test('compareThermalSensors detects optimal slurry vs high DHT11 deviation', () => {
  const cmp = compareThermalSensors({
    localWeather: { tempC: 29.0, humidity: 65 },
    sensorData: { outsideTemp: 35.2, humidity: 60, slurryTemp: 34.5 },
  });
  assert.equal(cmp.dhtVsWeatherTempDiff, 6.2);
  assert.equal(cmp.slurryVsWeatherDiff, 5.5);
  assert.equal(cmp.statusLabel, 'OPTIMAL MESOPHILIC ZONE');
  assert.ok(cmp.recommendations.some((r) => r.includes('DHT11 differs')));
});

test('buildMonthCalendarMatrix builds complete 42-cell 6x7 calendar', () => {
  const cells = buildMonthCalendarMatrix(2026, 11); // December 2026
  assert.equal(cells.length, 42);
  const decDays = cells.filter((c) => c.isCurrentMonth);
  assert.equal(decDays.length, 31);
  assert.equal(decDays[0].dateKey, '2026-12-01');
  assert.equal(decDays[30].dateKey, '2026-12-31');
});
