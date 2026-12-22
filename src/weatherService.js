/**
 * weatherService.js — GOBARdhan Geolocation, Open-Meteo 6-Month Climate,
 * Soil/Slurry Feasibility Analysis & DHT11 / DS18B20 Threshold Comparison.
 */

const STORAGE_LOC_KEY = 'gb_user_location_v1';
const STORAGE_CACHE_KEY = 'gb_weather_cache_v1';

const WMO_LABELS = {
  0: 'Clear Sky',
  1: 'Mainly Clear',
  2: 'Partly Cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Rime Fog',
  51: 'Light Drizzle',
  53: 'Moderate Drizzle',
  55: 'Dense Drizzle',
  61: 'Light Rain',
  63: 'Moderate Rain',
  65: 'Heavy Rain',
  71: 'Light Snow',
  73: 'Moderate Snow',
  75: 'Heavy Snow',
  80: 'Rain Showers',
  81: 'Moderate Showers',
  82: 'Violent Showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm + Hail',
  99: 'Heavy Hailstorm',
};

export function weatherCodeLabel(code) {
  const num = Number(code);
  return WMO_LABELS[num] || (num >= 50 && num < 70 ? 'Rainy' : num >= 80 ? 'Showery' : 'Variable Sky');
}

function _localYmd(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function _fetchJson(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(tid);
  }
}

export function getSavedLocation() {
  try {
    const raw = localStorage.getItem(STORAGE_LOC_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Number.isFinite(parsed?.lat) && Number.isFinite(parsed?.lon)) return parsed;
  } catch (_) {}
  return null;
}

export function saveLocation(loc) {
  try {
    if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon)) {
      localStorage.setItem(STORAGE_LOC_KEY, JSON.stringify({ ...loc, savedAt: Date.now() }));
    }
  } catch (_) {}
}

/**
 * Reverse geocode coordinates into a readable City / Region / Country label.
 */
async function _reverseGeocode(lat, lon) {
  try {
    const data = await _fetchJson(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`,
      5000
    );
    const city = data.city || data.locality || data.principalSubdivision || '';
    const region = data.principalSubdivision || '';
    const country = data.countryName || '';
    const parts = [city, region !== city ? region : '', country].filter(Boolean);
    if (parts.length) return { label: parts.join(', '), city: city || region || 'Local Area', region, country };
  } catch (_) {}
  return { label: `${lat.toFixed(3)}, ${lon.toFixed(3)}`, city: 'GPS Location', region: '', country: '' };
}

/**
 * Detect exact device location using Browser Geolocation API (primary),
 * falling back cleanly to HTTPS IP lookup when GPS permission is denied.
 */
export async function detectDeviceLocation({ preferCached = false, forceGpsPrompt = false } = {}) {
  if (preferCached && !forceGpsPrompt) {
    const cached = getSavedLocation();
    if (cached && (Date.now() - (cached.savedAt || 0) < 30 * 60 * 1000)) {
      return cached;
    }
  }

  // 1. Try Browser GPS / Wi-Fi Geolocation API
  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    try {
      const pos = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 8000,
          maximumAge: forceGpsPrompt ? 0 : 600000,
        });
      });
      const lat = Number(pos.coords.latitude.toFixed(4));
      const lon = Number(pos.coords.longitude.toFixed(4));
      const geo = await _reverseGeocode(lat, lon);
      const loc = {
        lat,
        lon,
        accuracyM: Math.round(pos.coords.accuracy || 0),
        source: 'gps',
        permissionState: 'granted',
        ...geo,
      };
      saveLocation(loc);
      return loc;
    } catch (err) {
      const denied = err?.code === 1;
      if (forceGpsPrompt && denied) {
        // Still fall back below, but tag permission denied
        const ipLoc = await _ipFallbackLocation();
        if (ipLoc) {
          ipLoc.permissionState = 'denied';
          saveLocation(ipLoc);
          return ipLoc;
        }
        throw new Error('Location permission denied in browser settings. Enable location or search a city manually.');
      }
    }
  }

  // 2. Fallback: IP-based approximate location (HTTPS)
  const ipLoc = await _ipFallbackLocation();
  if (ipLoc) {
    saveLocation(ipLoc);
    return ipLoc;
  }

  // 3. Cached or default fallback
  const saved = getSavedLocation();
  if (saved) return saved;
  throw new Error('Could not detect location automatically. Use city search to set your location.');
}

async function _ipFallbackLocation() {
  try {
    const d = await _fetchJson('https://get.geojs.io/v1/ip/geo.json', 5000);
    const lat = Number(d?.latitude);
    const lon = Number(d?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const parts = [d.city, d.region, d.country].filter(Boolean);
      return {
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        label: parts.join(', ') || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        city: d.city || d.region || 'Detected Region',
        region: d.region || '',
        country: d.country || '',
        source: 'ip',
        permissionState: 'fallback',
      };
    }
  } catch (_) {}

  try {
    const d = await _fetchJson('https://ipapi.co/json/', 5000);
    const lat = Number(d?.latitude);
    const lon = Number(d?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const parts = [d.city, d.region, d.country_name].filter(Boolean);
      return {
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        label: parts.join(', ') || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        city: d.city || d.region || 'Detected Region',
        region: d.region || '',
        country: d.country_name || '',
        source: 'ip',
        permissionState: 'fallback',
      };
    }
  } catch (_) {}
  return null;
}

/**
 * Resolve a manually typed city/town name using Open-Meteo Geocoding API.
 */
export async function searchCityLocation(queryText) {
  const q = String(queryText || '').trim();
  if (!q) throw new Error('Enter a city or town name.');
  const data = await _fetchJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`,
    6000
  );
  const hit = data?.results?.[0];
  if (!hit) throw new Error(`City "${q}" not found.`);
  const parts = [hit.name, hit.admin1, hit.country].filter(Boolean);
  const loc = {
    lat: Number(Number(hit.latitude).toFixed(4)),
    lon: Number(Number(hit.longitude).toFixed(4)),
    label: parts.join(', '),
    city: hit.name,
    region: hit.admin1 || '',
    country: hit.country || '',
    source: 'manual',
    permissionState: 'manual',
  };
  saveLocation(loc);
  return loc;
}

/**
 * Fetch live weather + up to 6 months of daily historical weather from Open-Meteo.
 * Merges historical archive + recent forecast past_days so there are no trailing date gaps.
 */
export async function fetchWeatherBundle(lat, lon, months = 6) {
  const safeMonths = Math.min(6, Math.max(1, Number(months) || 6));
  const daysBack = safeMonths * 31;

  // Fetch recent forecast + last 14 days immediately (always works even if clock/archive lags)
  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,surface_pressure,weather_code,wind_speed_10m` +
    `&daily=temperature_2m_max,temperature_2m_min,temperature_2m_mean,relative_humidity_2m_mean,precipitation_sum,weather_code` +
    `&past_days=14&forecast_days=3&timezone=auto`;

  const forecastData = await _fetchJson(forecastUrl, 9000);

  // Determine the latest valid observation date from Open-Meteo's clock (protects against future client clocks)
  const apiNowDate = forecastData?.current?.time
    ? new Date(`${forecastData.current.time.slice(0, 10)}T00:00:00`)
    : new Date();
  const archiveEnd = new Date(apiNowDate);
  archiveEnd.setDate(archiveEnd.getDate() - 2);
  const archiveStart = new Date(apiNowDate);
  archiveStart.setDate(archiveStart.getDate() - daysBack);

  const byDate = new Map();

  // Pull up to 6-month historical archive (including ERA5 soil temperature & moisture where available)
  try {
    const archiveUrl =
      `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}` +
      `&start_date=${_localYmd(archiveStart)}&end_date=${_localYmd(archiveEnd)}` +
      `&daily=temperature_2m_max,temperature_2m_min,temperature_2m_mean,relative_humidity_2m_mean,precipitation_sum,soil_temperature_0_to_7cm_mean,soil_moisture_0_to_7cm_mean,weather_code` +
      `&timezone=auto`;
    const archData = await _fetchJson(archiveUrl, 10000);
    _ingestDailyArrays(archData?.daily, byDate);
  } catch (err) {
    console.debug('[Weather] Archive endpoint fallback to extended forecast:', err?.message || err);
    // Fallback up to 92 days via forecast past_days if archive unavailable
    try {
      const extUrl =
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
        `&daily=temperature_2m_max,temperature_2m_min,temperature_2m_mean,relative_humidity_2m_mean,precipitation_sum,weather_code` +
        `&past_days=${Math.min(92, daysBack)}&forecast_days=1&timezone=auto`;
      const extData = await _fetchJson(extUrl, 9000);
      _ingestDailyArrays(extData?.daily, byDate);
    } catch (_) {}
  }

  // Merge recent forecast days over archive
  _ingestDailyArrays(forecastData?.daily, byDate);

  const todayKey = forecastData?.current?.time ? forecastData.current.time.slice(0, 10) : _localYmd(Date.now());
  const allDaily = Array.from(byDate.values())
    .filter((d) => d.date <= todayKey)
    .sort((a, b) => a.date.localeCompare(b.date));

  const currentRaw = forecastData?.current || {};
  const current = {
    tempC: Number.isFinite(Number(currentRaw.temperature_2m)) ? Number(currentRaw.temperature_2m) : null,
    humidity: Number.isFinite(Number(currentRaw.relative_humidity_2m)) ? Number(currentRaw.relative_humidity_2m) : null,
    pressure: Number.isFinite(Number(currentRaw.surface_pressure)) ? Number(currentRaw.surface_pressure) : null,
    windKmh: Number.isFinite(Number(currentRaw.wind_speed_10m)) ? Number(currentRaw.wind_speed_10m) : null,
    weatherCode: Number(currentRaw.weather_code ?? 0),
    condition: weatherCodeLabel(currentRaw.weather_code),
    time: currentRaw.time || new Date().toISOString(),
    todayKey,
  };

  const bundle = {
    current,
    daily: allDaily,
    weekly: computeWeeklyClimateAverages(allDaily),
    monthlySummary: computeMonthWindowSummary(allDaily, 30),
    sixMonthSummary: computeMonthWindowSummary(allDaily, 186),
    profile: classifySoilAndClimateProfile(allDaily, current),
    fetchedAt: Date.now(),
  };

  try {
    localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify({ lat, lon, months: safeMonths, bundle }));
  } catch (_) {}

  return bundle;
}

function _ingestDailyArrays(daily, byDate) {
  if (!daily || !Array.isArray(daily.time)) return;
  for (let i = 0; i < daily.time.length; i++) {
    const date = daily.time[i];
    if (!date) continue;
    const tMax = daily.temperature_2m_max?.[i];
    const tMin = daily.temperature_2m_min?.[i];
    const tMean = daily.temperature_2m_mean?.[i] ?? (Number.isFinite(tMax) && Number.isFinite(tMin) ? (tMax + tMin) / 2 : null);
    if (!Number.isFinite(tMean)) continue;

    const existing = byDate.get(date) || {};
    byDate.set(date, {
      date,
      tempMean: Number(Number(tMean).toFixed(1)),
      tempMax: Number.isFinite(tMax) ? Number(Number(tMax).toFixed(1)) : Number(Number(tMean).toFixed(1)),
      tempMin: Number.isFinite(tMin) ? Number(Number(tMin).toFixed(1)) : Number(Number(tMean).toFixed(1)),
      humidity: Number.isFinite(daily.relative_humidity_2m_mean?.[i])
        ? Math.round(daily.relative_humidity_2m_mean[i])
        : (existing.humidity ?? null),
      precipMm: Number.isFinite(daily.precipitation_sum?.[i])
        ? Number(Number(daily.precipitation_sum[i]).toFixed(1))
        : (existing.precipMm ?? 0),
      soilTempC: Number.isFinite(daily.soil_temperature_0_to_7cm_mean?.[i])
        ? Number(Number(daily.soil_temperature_0_to_7cm_mean[i]).toFixed(1))
        : (existing.soilTempC ?? null),
      soilMoisture: Number.isFinite(daily.soil_moisture_0_to_7cm_mean?.[i])
        ? Number(Number(daily.soil_moisture_0_to_7cm_mean[i]).toFixed(3))
        : (existing.soilMoisture ?? null),
      weatherCode: Number.isFinite(daily.weather_code?.[i]) ? daily.weather_code[i] : (existing.weatherCode ?? 0),
      condition: weatherCodeLabel(daily.weather_code?.[i] ?? existing.weatherCode ?? 0),
    });
  }
}

/**
 * Compute averages over the trailing `daysCount` days (e.g. 30 for 1M, 186 for 6M).
 */
export function computeMonthWindowSummary(daily = [], daysCount = 30) {
  if (!Array.isArray(daily) || daily.length === 0) {
    return { days: 0, avgTemp: null, minTemp: null, maxTemp: null, avgHumidity: null, totalPrecipMm: 0, avgSoilTemp: null };
  }
  const slice = daily.slice(-daysCount);
  const n = slice.length;
  const avgTemp = +(slice.reduce((s, d) => s + d.tempMean, 0) / n).toFixed(1);
  const minTemp = Math.min(...slice.map((d) => d.tempMin));
  const maxTemp = Math.max(...slice.map((d) => d.tempMax));
  const humItems = slice.filter((d) => Number.isFinite(d.humidity));
  const avgHumidity = humItems.length ? Math.round(humItems.reduce((s, d) => s + d.humidity, 0) / humItems.length) : null;
  const totalPrecipMm = +(slice.reduce((s, d) => s + (d.precipMm || 0), 0)).toFixed(1);
  const soilItems = slice.filter((d) => Number.isFinite(d.soilTempC));
  const avgSoilTemp = soilItems.length ? +(soilItems.reduce((s, d) => s + d.soilTempC, 0) / soilItems.length).toFixed(1) : null;

  return { days: n, avgTemp, minTemp, maxTemp, avgHumidity, totalPrecipMm, avgSoilTemp };
}

/**
 * Group daily historical weather into clean Week-Wise summaries (newest first).
 */
export function computeWeeklyClimateAverages(daily = []) {
  if (!Array.isArray(daily) || daily.length === 0) return [];
  const weeks = [];
  for (let i = 0; i < daily.length; i += 7) {
    const chunk = daily.slice(i, i + 7);
    const n = chunk.length;
    const avgTemp = +(chunk.reduce((s, d) => s + d.tempMean, 0) / n).toFixed(1);
    const minTemp = Math.min(...chunk.map((d) => d.tempMin));
    const maxTemp = Math.max(...chunk.map((d) => d.tempMax));
    const humItems = chunk.filter((d) => Number.isFinite(d.humidity));
    const avgHumidity = humItems.length ? Math.round(humItems.reduce((s, d) => s + d.humidity, 0) / humItems.length) : null;
    const totalPrecipMm = +(chunk.reduce((s, d) => s + (d.precipMm || 0), 0)).toFixed(1);
    const soilItems = chunk.filter((d) => Number.isFinite(d.soilTempC));
    const avgSoilTemp = soilItems.length ? +(soilItems.reduce((s, d) => s + d.soilTempC, 0) / soilItems.length).toFixed(1) : null;

    let rating = 'Optimal';
    let ratingCls = 'normal';
    if (avgTemp < 20 || maxTemp > 44) {
      rating = avgTemp < 20 ? 'Cold / Insulate' : 'Heat Stress';
      ratingCls = 'warning';
    } else if (avgTemp >= 27 && avgTemp <= 38) {
      rating = 'Prime Biogas';
      ratingCls = 'normal';
    } else {
      rating = 'Moderate';
      ratingCls = 'normal';
    }

    weeks.push({
      weekLabel: `${chunk[0].date} → ${chunk[n - 1].date}`,
      startDate: chunk[0].date,
      endDate: chunk[n - 1].date,
      days: n,
      avgTemp,
      minTemp,
      maxTemp,
      avgHumidity,
      totalPrecipMm,
      avgSoilTemp,
      rating,
      ratingCls,
    });
  }
  return weeks.reverse();
}

/**
 * Derive regional climate regime, soil/thermal profile & final GOBARdhan deployment conclusion.
 */
export function classifySoilAndClimateProfile(daily = [], current = null) {
  const sum = computeMonthWindowSummary(daily, 186);
  const avgT = sum.avgTemp ?? current?.tempC ?? 28;
  const avgH = sum.avgHumidity ?? current?.humidity ?? 60;
  const rain = sum.totalPrecipMm ?? 0;

  let climateZone = 'Moderate Temperate Climate';
  let soilThermalType = 'Loamy / Balanced Moisture Soil';
  let verdict = 'SUITABLE FOR GOBARDHAN';
  let verdictLevel = 'normal';
  let efficiencyScore = 78;
  const actionSteps = [];

  if (avgT >= 27 && avgT <= 38 && avgH >= 50) {
    climateZone = rain > 400 ? 'Humid Tropical / High-Yield Monsoon Climate' : 'Warm Tropical / Sub-Tropical Climate';
    soilThermalType = rain > 400
      ? 'Moist Alluvial / Clay-Loam Profile (Strong Nighttime Thermal Retention)'
      : 'Warm Sandy-Loam Profile (Fast Daytime Heating, Moderate Night Cooling)';
    verdict = 'HIGHLY OPTIMAL FOR CONTINUOUS BIOGAS';
    verdictLevel = 'normal';
    efficiencyScore = 92;
    actionSteps.push('Ambient climate naturally supports mesophilic bacteria (30°C–40°C range).');
    actionSteps.push('Minimal external heating required; run stirrer every 4–6 hours to prevent scum crust.');
  } else if (avgT >= 22 && avgT < 27) {
    climateZone = avgH < 45 ? 'Semi-Arid Warm Climate' : 'Mild Sub-Tropical Climate';
    soilThermalType = avgH < 45
      ? 'Dry Sandy / Porous Profile (High Day-Night Temperature Swing)'
      : 'Balanced Loam Profile (Moderate Ground Thermal Buffer)';
    verdict = 'GOOD VIABILITY — INSULATE FOR NIGHTS';
    verdictLevel = 'normal';
    efficiencyScore = 76;
    actionSteps.push('Partial underground burial or foam/straw jacket keeps slurry >= 28°C overnight.');
    actionSteps.push('Monitor DS18B20 slurry probe closely whenever ambient drops below 22°C.');
  } else if (avgT < 22) {
    climateZone = 'Cool / High-Altitude or Winter-Dominant Climate';
    soilThermalType = 'Cold Ground Thermal Sink (Rapid Heat Loss Without Insulation)';
    verdict = 'REQUIRES THERMAL INSULATION / SOLAR PRE-HEATING';
    verdictLevel = 'warning';
    efficiencyScore = 54;
    actionSteps.push('Digester requires insulated jacket, greenhouse dome, or warm feed water mixing.');
    actionSteps.push('Raise target agitation during peak afternoon solar hours.');
  } else {
    climateZone = 'Extreme Hot Arid Climate';
    soilThermalType = 'High-Conductivity Arid Ground (Overheat Peak Risk > 42°C)';
    verdict = 'SUITABLE WITH SHADE & VENTILATION';
    verdictLevel = 'warning';
    efficiencyScore = 71;
    actionSteps.push('Provide overhead shade for ESP32 enclosure and dome to avoid thermophilic shock (> 45°C).');
  }

  return {
    climateZone,
    soilThermalType,
    verdict,
    verdictLevel,
    efficiencyScore,
    avgTemp6M: sum.avgTemp,
    avgHumidity6M: sum.avgHumidity,
    totalPrecip6M: sum.totalPrecipMm,
    avgSoilTemp6M: sum.avgSoilTemp,
    actionSteps,
  };
}

/**
 * Compare Local GPS Weather vs ESP32 DHT11 (Outside Probe) vs DS18B20 (Slurry Core),
 * returning exact temperature/humidity deltas, error warnings, and actionable threshold advice.
 */
export function compareThermalSensors({ localWeather = null, sensorData = null } = {}) {
  const localT = Number.isFinite(Number(localWeather?.tempC)) ? Number(localWeather.tempC) : null;
  const localH = Number.isFinite(Number(localWeather?.humidity)) ? Number(localWeather.humidity) : null;
  const dhtT = Number.isFinite(Number(sensorData?.outsideTemp)) ? Number(sensorData.outsideTemp) : null;
  const dhtH = Number.isFinite(Number(sensorData?.humidity)) ? Number(sensorData.humidity) : null;
  const slurryT = Number.isFinite(Number(sensorData?.slurryTemp)) ? Number(sensorData.slurryTemp) : null;

  const dhtVsWeatherTempDiff = (dhtT !== null && localT !== null) ? +(dhtT - localT).toFixed(1) : null;
  const dhtVsWeatherHumDiff = (dhtH !== null && localH !== null) ? Math.round(dhtH - localH) : null;
  const slurryVsDhtDiff = (slurryT !== null && dhtT !== null) ? +(slurryT - dhtT).toFixed(1) : null;
  const slurryVsWeatherDiff = (slurryT !== null && localT !== null) ? +(slurryT - localT).toFixed(1) : null;

  const recommendations = [];
  let statusLabel = 'AWAITING LIVE SENSORS';
  let statusCls = 'warning';

  if (slurryT !== null && dhtT !== null) {
    if (slurryT >= 30 && slurryT <= 40) {
      statusLabel = 'OPTIMAL MESOPHILIC ZONE';
      statusCls = 'normal';
      recommendations.push(`Slurry core (${slurryT}°C) is inside the ideal 30°C–40°C methanogenic window.`);
    } else if (slurryT < 25) {
      statusLabel = 'LOW SLURRY TEMP — SLOW GAS YIELD';
      statusCls = 'warning';
      recommendations.push(`Slurry core (${slurryT}°C) is ${(30 - slurryT).toFixed(1)}°C below optimal 30°C. Insulate digester or mix warm water with feed.`);
    } else if (slurryT > 43) {
      statusLabel = 'OVERHEAT THRESHOLD WARNING';
      statusCls = 'danger';
      recommendations.push(`Slurry core (${slurryT}°C) exceeds 43°C. Shade the tank and activate gentle stirring.`);
    } else {
      statusLabel = 'STABLE TRANSITION ZONE';
      statusCls = 'normal';
      recommendations.push(`Slurry (${slurryT}°C) is approaching optimal mesophilic rate; keep daily mixing consistent.`);
    }

    if (slurryVsDhtDiff !== null && Math.abs(slurryVsDhtDiff) > 6) {
      recommendations.push(`Large Slurry-vs-DHT11 gap (${slurryVsDhtDiff > 0 ? '+' : ''}${slurryVsDhtDiff}°C): engage Stirrer to equalize stratification inside the drum.`);
    }
  }

  if (dhtVsWeatherTempDiff !== null) {
    if (Math.abs(dhtVsWeatherTempDiff) >= 5) {
      recommendations.push(
        `DHT11 differs from outdoor weather by ${dhtVsWeatherTempDiff > 0 ? '+' : ''}${dhtVsWeatherTempDiff}°C — check enclosure heat buildup, direct sunlight on DHT11, or apply a sensor offset.`
      );
    } else {
      recommendations.push(`DHT11 agrees closely with local weather (${dhtVsWeatherTempDiff > 0 ? '+' : ''}${dhtVsWeatherTempDiff}°C variance).`);
    }
  }

  if (dhtVsWeatherHumDiff !== null && Math.abs(dhtVsWeatherHumDiff) >= 20) {
    recommendations.push(
      `DHT11 humidity differs from ambient weather by ${dhtVsWeatherHumDiff > 0 ? '+' : ''}${dhtVsWeatherHumDiff}% — inspect enclosure moisture/condensation around digester.`
    );
  }

  return {
    localT,
    localH,
    dhtT,
    dhtH,
    slurryT,
    dhtVsWeatherTempDiff,
    dhtVsWeatherHumDiff,
    slurryVsDhtDiff,
    slurryVsWeatherDiff,
    statusLabel,
    statusCls,
    recommendations,
    optimalSlurryRange: '30°C – 40°C (Mesophilic)',
  };
}

/**
 * Build a 6-row x 7-column Monthly Calendar Matrix (Sun..Sat) for interactive calendar grids.
 */
export function buildMonthCalendarMatrix(year, monthIndex) {
  const firstDay = new Date(year, monthIndex, 1);
  const startDow = firstDay.getDay(); // 0=Sun..6=Sat
  const gridStart = new Date(year, monthIndex, 1 - startDow);
  const cells = [];

  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    cells.push({
      dateKey: _localYmd(d),
      dayNum: d.getDate(),
      month: d.getMonth(),
      year: d.getFullYear(),
      isCurrentMonth: d.getMonth() === monthIndex && d.getFullYear() === year,
    });
  }
  return cells;
}
