import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateGasProductionHours,
  methaneAdcDisplay,
  filterUltrasonicReading,
  tempDiffStatus,
  verifyOutletPin,
} from './utils.js';

test('estimateGasProductionHours returns a healthy runtime in stable conditions', () => {
  const result = estimateGasProductionHours({
    methane: 1500,
    pressure: 1020,
    slurryTemp: 36,
    outsideTemp: 28,
  });

  assert.equal(typeof result.hours, 'number');
  assert.ok(result.hours > 30 && result.hours < 80);
  assert.match(result.label, /STABLE|GOOD|RECOMMENDED/);
});

test('estimateGasProductionHours reduces runtime in poor operating conditions', () => {
  const result = estimateGasProductionHours({
    methane: 250,
    pressure: 850,
    slurryTemp: 12,
    outsideTemp: 18,
  });

  assert.ok(result.hours < 20);
  assert.match(result.label, /LOW|POOR|CRITICAL/);
});

test('methaneAdcDisplay computes pin voltage and 4095 hardware limit honestly', () => {
  const baseline = methaneAdcDisplay(450);
  assert.equal(baseline.cls, 'normal');
  assert.equal(baseline.label, 'BASELINE ADC');
  assert.equal(baseline.saturated, false);

  const highBuildUp = methaneAdcDisplay(3150);
  assert.equal(highBuildUp.cls, 'normal');
  assert.equal(highBuildUp.label, 'HIGH GAS (RAW ADC)');
  assert.equal(highBuildUp.pinVolts, 2.54);

  const saturated = methaneAdcDisplay(4095);
  assert.equal(saturated.label, '3.3V ADC CEILING');
  assert.equal(saturated.pinVolts, 3.3);
  assert.equal(saturated.saturated, true);
});

test('filterUltrasonicReading holds last stable level on 0% / 100% condensation spikes', () => {
  const splash = filterUltrasonicReading({
    distance: 0.4,
    distanceValid: true,
    drumHeight: 80,
    lastStableDistance: 36,
    consecutiveSpikes: 0,
  });
  assert.equal(splash.isGlitch, true);
  assert.equal(splash.effectiveDistance, 36);
  assert.equal(splash.effectiveFill, 55);

  const lostEcho = filterUltrasonicReading({
    distance: 150,
    distanceValid: true,
    drumHeight: 80,
    lastStableDistance: 36,
    consecutiveSpikes: 1,
  });
  assert.equal(lostEcho.isGlitch, true);
  assert.equal(lostEcho.effectiveFill, 55);
});

test('tempDiffStatus computes exact Inner DS18B20 vs Outer DHT11 temperature difference', () => {
  const warm = tempDiffStatus(34.5, 29.2);
  assert.equal(warm.diff, 5.3);
  assert.equal(warm.formatted, '+5.3');
  assert.equal(warm.label, 'INNER WARMER');

  const cool = tempDiffStatus(26.0, 30.0);
  assert.equal(cool.diff, -4.0);
  assert.equal(cool.formatted, '-4.0');
  assert.equal(cool.label, 'OUTER WARMER');
});

test('verifyOutletPin validates the secret 4-digit passcode and rejects others', async () => {
  assert.equal(await verifyOutletPin('2025'), true);
  assert.equal(await verifyOutletPin('0000'), false);
  assert.equal(await verifyOutletPin('202'), false);
  assert.equal(await verifyOutletPin('abcd'), false);
});
