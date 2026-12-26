/**
 * dashboard.js — GOBARDHAN Dashboard Logic
 * Dual-Mode Architecture:
 *   - MODE 1 (PRIMARY): Wi-Fi + Firebase Realtime Database
 *   - MODE 2 (BACKUP):  High-Speed USB Web Serial (115200 Baud)
 * Role-Aware Features:
 *   - Permanent Admin: Requests Corner, Users Corner (View/Edit/Reset/Delete), Analytics (per-user & global), Profile & Theme
 *   - Users: Sensors, Controls, Live History, Personal Analytics, Profile & Theme
 */

import * as connMgr from './connectionManager.js';
import * as fbService from './firebaseService.js';
import * as auth from './auth.js';
import {
  initChart,
  pushDataPoint,
  setChartMode,
  computeAnalytics,
  summarizeRecordsByDate,
  renderAnalyticsCharts,
  resizeCharts,
  destroyChart,
} from './charts.js';
import {
  resampleReadings,
  formatBytes,
} from './compressionEngine.js';
import {
  detectDeviceLocation,
  searchCityLocation,
  fetchWeatherBundle,
  compareThermalSensors,
  buildMonthCalendarMatrix,
  weatherCodeLabel,
} from './weatherService.js';
import {
  rowsToCsv,
  buildAllSensorTable,
  buildSingleSensorTable,
  buildWeatherHistoryTable,
  buildComparisonAndGasEstimateTable,
  buildUsersTable,
  sanitizeUsersForExport,
  downloadBlobFile,
} from './exportService.js';
import masterInoCode from '../esp32/gobardhan_esp32.ino?raw';
import stepperInoCode from '../esp32/gobardhan_stepper_esp32.ino?raw';
import {
  calcFillPercent, methanStatus, methaneAdcDisplay, filterUltrasonicReading, pressureStatus, slurryStatus,
  tempStatus, tempDiffStatus, estimateGasProductionHours, verifyOutletPin,
  fmt, formatTime, formatDateTime, timeSince,
} from './utils.js';
import { showToast } from './main.js';

// ---- State ----
let drumHeight = 80; // cm — configurable
let sensorData = null;
let clockTimer = null;
let _unsubs = [];
let _lastStableDistance = null;
let _ultrasonicGlitchCount = 0;

// Deduplicated history store keyed by recordId
const _historyMap = new Map();
let _historySort = 'newest';
let _historyDateFilter = '';
let _historyLoading = false;
let _historyError = null;
let _oldestLoadedTs = null;
let _historyWindow = 'live';
let _historyResolution = 0;
let _historyWindowRecords = [];
let _historyHourTarget = '';
let _storageQuotaBytes = Number(localStorage.getItem('gb_storage_quota_bytes')) || (2 * 1024 * 1024 * 1024);
let _autoCompressEnabled = localStorage.getItem('gb_auto_compress') !== 'false';
let _autoCompressBusy = false;
let _lastAutoCompressMs = 0;
let _analyticsWindow = 'month';
let _analyticsTableMode = 'slots';
let _analyticsRecordsCache = [];
let _analyticsCalDate = new Date();
let _analyticsSelectedDay = '';

// Weather, Location & Animated Climate Calendar state
let _weatherLoc = null;
let _weatherBundle = null;
let _weatherLoading = false;
let _weatherError = '';
let _weatherMonths = 6;
let _weatherMapType = 'h'; // 'h' = Google Hybrid Satellite+Roads, 'k' = Satellite, 'm' = Road Map
let _weatherCalDate = new Date();
let _weatherSelectedDay = '';

// Admin & Analytics caches
let _cachedUsers = [];
let _cachedRequests = [];
let _activeModalUser = null;

// ---- Icons (inline SVG strings from Lucide) ----
const icons = {
  flame: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15.362 5.214A8.252 8.252 0 0 1 12 21 8.25 8.25 0 0 1 6.038 7.047 8.287 8.287 0 0 0 9 9.601a8.983 8.983 0 0 1 3.361-6.867 8.21 8.21 0 0 0 3 2.48Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M12 18a3.75 3.75 0 0 0 .495-7.468 5.99 5.99 0 0 0-1.925 3.547 5.975 5.975 0 0 1-2.133-1.001A3.75 3.75 0 0 0 12 18Z"/></svg>`,
  gauge: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v1.5m0 15V21m8.485-8.485h-1.5M4.515 12.515H3m14.39-5.39-1.06 1.06M6.671 17.329l-1.06 1.06M17.33 17.33l-1.061-1.06M7.732 6.671 6.671 7.732M12 8.25a3.75 3.75 0 1 1 0 7.5 3.75 3.75 0 0 1 0-7.5Z"/></svg>`,
  thermometer: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15 3.75V13.5a3 3 0 1 1-6 0V3.75m0 0a3 3 0 1 1 6 0M9 3.75h6"/></svg>`,
  droplets: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253"/></svg>`,
  waves: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3.75 9.776c.112-.017.227-.026.344-.026h15.812c.117 0 .232.009.344.026m-16.5 0a2.25 2.25 0 0 0-1.883 2.542l.857 6a2.25 2.25 0 0 0 2.227 1.932H19.05a2.25 2.25 0 0 0 2.227-1.932l.857-6a2.25 2.25 0 0 0-1.883-2.542m-16.5 0V6A2.25 2.25 0 0 1 6 3.75h3.879a1.5 1.5 0 0 1 1.06.44l2.122 2.12a1.5 1.5 0 0 0 1.06.44H18A2.25 2.25 0 0 1 20.25 9v.776"/></svg>`,
  wrench: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M11.42 15.17 17.25 21A2.652 2.652 0 0 0 21 17.25l-5.877-5.877M11.42 15.17l2.496-3.03c.317-.384.74-.626 1.208-.766M11.42 15.17l-4.655 5.653a2.548 2.548 0 1 1-3.586-3.586l5.654-4.654m5.17-2.498 4.223-4.224a.75.75 0 0 0-1.06-1.06l-4.223 4.223m0 0-3.164.668-.668 3.164 3.832-3.832Z"/></svg>`,
  cpu: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M8.25 3v1.5M4.5 8.25H3m18 0h-1.5M4.5 12H3m18 0h-1.5m-15 3.75H3m18 0h-1.5M8.25 19.5V21M12 3v1.5m0 15V21m3.75-18v1.5m0 15V21M3 3l3.75 3.75M21 3l-3.75 3.75M3 21l3.75-3.75M21 21l-3.75-3.75"/></svg>`,
  activity: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3 12h3l3-9 4 18 3-9h5"/></svg>`,
  power: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M5.636 5.636a9 9 0 1 0 12.728 0M12 3v9"/></svg>`,
  alert: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"/></svg>`,
  connect: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244"/></svg>`,
  chart: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z"/></svg>`,
  menu: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"/></svg>`,
  logout: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15M12 9l-3 3m0 0 3 3m-3-3h12.75"/></svg>`,
  valve: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/></svg>`,
  refresh: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>`,
  users: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z"/></svg>`,
  inbox: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z"/></svg>`,
  user: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z"/></svg>`,
  palette: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M4.098 19.902a3.75 3.75 0 0 0 5.304 0l6.401-6.402M6.75 21A3.75 3.75 0 0 1 3 17.25V4.125C3 3.504 3.504 3 4.125 3h5.25c.621 0 1.125.504 1.125 1.125v4.072M6.75 21a3.75 3.75 0 0 0 3.75-3.75V8.197M6.75 21h13.125c.621 0 1.125-.504 1.125-1.125v-5.25c0-.621-.504-1.125-1.125-1.125h-4.072M10.5 8.197l2.88-2.88c.438-.439 1.15-.439 1.59 0l3.712 3.713c.44.44.44 1.152 0 1.59l-2.879 2.88M6.75 17.25h.008v.008H6.75v-.008Z"/></svg>`,
  bar: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M7.5 14.25v2.25m3-4.5v4.5m3-6.75v6.75m3-9v9M6 20.25h12A2.25 2.25 0 0 0 20.25 18V6A2.25 2.25 0 0 0 18 3.75H6A2.25 2.25 0 0 0 3.75 6v12A2.25 2.25 0 0 0 6 20.25Z"/></svg>`,
  code: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5"/></svg>`,
  sun: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"/></svg>`,
  mapPin: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15 10.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1 1 15 0Z"/></svg>`,
  calendar: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5"/></svg>`,
  download: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3"/></svg>`,
};

// ---- Theme Helper ----
function _getCurrentTheme() {
  return document.documentElement.getAttribute('data-theme') || localStorage.getItem('gobardhan_theme') || 'light';
}

function _applyTheme(theme) {
  const valid = ['light', 'dark', 'forest'].includes(theme) ? theme : 'light';
  document.documentElement.setAttribute('data-theme', valid);
  localStorage.setItem('gobardhan_theme', valid);
  document.querySelectorAll('.theme-option-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === valid);
  });
  const topBtn = document.getElementById('btn-theme-cycle');
  if (topBtn) {
    const labelMap = { light: 'Light', dark: 'Dark', forest: 'Forest' };
    topBtn.innerHTML = `${icons.palette} <span>${labelMap[valid]}</span>`;
  }
}

// ---- Build the dashboard HTML ----
export function renderDashboard(container, onLogout) {
  _historyMap.clear();
  _historyWindowRecords = [];
  _historyWindow = 'live';
  _historyResolution = 0;
  _oldestLoadedTs = null;
  _historyError = null;
  _historyLoading = true;
  _lastStableDistance = null;
  _ultrasonicGlitchCount = 0;
  _analyticsRecordsCache = [];
  _analyticsSelectedDay = '';
  _analyticsCalDate = new Date();

  const session = auth.getSession() || {
    username: auth.ADMIN_USERNAME,
    name: auth.ADMIN_NAME,
    email: auth.ADMIN_EMAIL,
    regNo: 'GUIDE-ECE',
    role: 'admin',
    permanent: true,
  };
  const adminMode = session.role === 'admin';

  container.innerHTML = `
    <!-- Sidebar -->
    <aside class="sidebar" id="gb-sidebar">
      <div class="sidebar__header">
        <div class="sidebar__logo-icon">${icons.flame}</div>
        <div class="sidebar__logo-text">
          <span class="logo__name">GOBARDHAN</span>
          <span class="logo__tagline">Biogas Monitoring</span>
        </div>
      </div>

      <nav class="sidebar__nav">
        <div class="sidebar__section-label">Overview</div>
        <button class="sidebar__nav-item active" data-section="overview">
          ${icons.activity} Overview
        </button>
        <button class="sidebar__nav-item" data-section="sensors">
          ${icons.gauge} Sensors
        </button>
        <button class="sidebar__nav-item" data-section="controls">
          ${icons.wrench} Controls
        </button>
        <button class="sidebar__nav-item" data-section="history">
          ${icons.chart} Live History
        </button>
        <button class="sidebar__nav-item" data-section="analytics">
          ${icons.bar} Analytics
        </button>
        <button class="sidebar__nav-item" data-section="weather">
          ${icons.sun} Weather &amp; Climate
        </button>
        <button class="sidebar__nav-item" data-section="export">
          ${icons.download} Export Center
        </button>

        <div class="sidebar__section-label">Hardware Link</div>
        <button class="sidebar__nav-item" data-section="connection">
          ${icons.connect} Cloud &amp; USB Link
        </button>

        ${adminMode ? `
        <div class="sidebar__section-label">Admin Management</div>
        <button class="sidebar__nav-item" data-section="requests">
          ${icons.inbox} Requests Corner
          <span class="nav-badge hidden" id="req-badge-count">0</span>
        </button>
        <button class="sidebar__nav-item" data-section="users">
          ${icons.users} Users Corner
        </button>
        ` : ''}

        <div class="sidebar__section-label">Account</div>
        <button class="sidebar__nav-item" data-section="profile">
          ${icons.user} Profile &amp; Theme
        </button>
      </nav>

      <div class="sidebar__footer">
        <div class="sidebar__user-chip">
          <div class="sidebar__user-name" id="sidebar-user-name">${_escapeHtml(session.name)}</div>
          <div class="sidebar__user-meta">
            <span>@${_escapeHtml(session.username)}</span>
            <span class="role-pill ${adminMode ? 'admin' : 'user'}">${adminMode ? 'ADMIN' : 'USER'}</span>
          </div>
        </div>
        <div class="sidebar__connection">
          <div class="sidebar__connection-label">Connection Status</div>
          <div class="connection-status" id="sidebar-status">
            <span class="status-dot connecting"></span>
            <span>INITIALIZING</span>
          </div>
          <div class="sidebar__ip" id="sidebar-ip">WIFI + FIREBASE</div>
        </div>
        <button class="btn-logout" id="btn-logout">
          ${icons.logout} LOGOUT
        </button>
      </div>
    </aside>

    <!-- Mobile overlay -->
    <div class="sidebar-overlay" id="sidebar-overlay"></div>

    <!-- Dashboard Content -->
    <div class="dashboard-content">
      <!-- Top Bar -->
      <header class="dashboard-topbar">
        <button class="topbar-hamburger" id="topbar-hamburger" aria-label="Open menu">${icons.menu}</button>
        <div class="topbar-title">
          <h1>GOBARDHAN CONTROL CENTER</h1>
          <p id="topbar-subtitle">Continuous Real-Time Biogas Monitoring (Wi-Fi + Firebase Cloud Primary)</p>
        </div>
        <button class="btn-theme-cycle" id="btn-code-viewer" title="View ESP32 Firmware Code">${icons.code} <span>Code</span></button>
        <button class="btn-theme-cycle" id="btn-theme-cycle" title="Switch Theme">${icons.palette} <span>Light</span></button>
        <span class="topbar-time" id="topbar-clock">--:--:--</span>
      </header>

      <!-- Main Content -->
      <main class="dashboard-main" id="dashboard-main">

        <!-- ESP32 Connection Panel -->
        <section id="section-connection" data-views="connection">
          <div class="connection-panel">
            <div class="connection-panel__header">
              <div>
                <div class="connection-panel__title">ESP32 Dual-Mode Connection (Firebase Cloud Primary · USB Serial Backup)</div>
                <div class="connection-panel__desc">Primary: Wi-Fi + Firebase Realtime Database · Backup: Direct USB Web Serial at 115200 baud</div>
              </div>
              <span class="connection-status-badge connecting" id="conn-badge">
                <span class="loading-spinner" id="conn-spinner"></span>
                CONNECTING…
              </span>
            </div>

            <div class="connection-form">
              <div class="connection-btn-row">
                <button class="btn-connect" id="btn-connect-firebase">
                  ${icons.activity} USE FIREBASE CLOUD (PRIMARY)
                </button>
                <button class="btn-connect btn-connect--usb" id="btn-connect-port">
                  ${icons.connect} CONNECT ESP32 (USB BACKUP)
                </button>
                <button class="btn-danger hidden" id="btn-disconnect">
                  ${icons.power} DISCONNECT USB PORT
                </button>
              </div>
            </div>

            <div class="dual-mode-tips">
              <strong class="dual-mode-tips__title">⚡ Dual-Mode Connectivity Guide:</strong>
              <ul>
                <li><strong>Primary (Wi-Fi + Firebase):</strong> ESP32 automatically uploads sensor telemetry and executes commands over Firebase Realtime Database without USB cables.</li>
                <li><strong>Backup (USB Serial):</strong> If Wi-Fi/Firebase is unavailable, click <em>CONNECT ESP32 (USB BACKUP)</em> in Chrome/Edge (close Arduino IDE Serial Monitor first).</li>
                <li><strong>Exclusive Transport:</strong> The Connection Manager prevents conflicting simultaneous streams and duplicate dashboard updates.</li>
              </ul>
            </div>

            <div class="connection-info-grid" id="conn-info-grid">
              <div class="connection-info-item"><label>Active Mode</label><span id="ci-mode">Wi-Fi + Firebase Cloud</span></div>
              <div class="connection-info-item"><label>Wi-Fi Status</label><span id="ci-wifi">Checking…</span></div>
              <div class="connection-info-item"><label>Firebase Status</label><span id="ci-firebase">Connecting…</span></div>
              <div class="connection-info-item"><label>ESP32 Status</label><span id="ci-esp32">ESP32 Offline</span></div>
              <div class="connection-info-item"><label>USB Status</label><span id="ci-usb">USB Disconnected</span></div>
              <div class="connection-info-item"><label>Data Stream</label><span id="ci-status">Waiting for data…</span></div>
              <div class="connection-info-item"><label>Command Status</label><span id="ci-cmd-status">Idle</span></div>
              <div class="connection-info-item"><label>Last Packet</label><span id="ci-last-update">—</span></div>
              <div class="connection-info-item"><label>Packets Received</label><span id="ci-packet-count">0</span></div>
            </div>

            <div class="connection-error hidden" id="conn-error">
              <div class="connection-error__title" id="conn-error-title">⚠ Connection Error</div>
              <p id="conn-error-msg" style="font-size:0.8125rem; color:var(--clr-danger); margin-bottom:6px;"></p>
              <button class="btn-retry" id="btn-retry" style="margin-top:6px;">
                ${icons.refresh} RETRY CONNECTION
              </button>
            </div>
          </div>
        </section>

        <!-- Summary Bar -->
        <section class="summary-bar" id="section-summary" data-views="overview">
          <div class="summary-card">
            <div class="summary-card__label">ESP32 Status</div>
            <div class="summary-card__value red" id="sum-status">OFFLINE</div>
            <div class="summary-card__sub" id="sum-status-sub">Awaiting connection</div>
          </div>
          <div class="summary-card">
            <div class="summary-card__label">Slurry Level</div>
            <div class="summary-card__value" id="sum-level">—</div>
            <div class="summary-card__sub" id="sum-level-sub">—</div>
          </div>
          <div class="summary-card">
            <div class="summary-card__label">Methane</div>
            <div class="summary-card__value" id="sum-methane">—</div>
            <div class="summary-card__sub">MQ-4 Raw ADC</div>
          </div>
          <div class="summary-card">
            <div class="summary-card__label">Pressure</div>
            <div class="summary-card__value" id="sum-pressure">—</div>
            <div class="summary-card__sub">hPa</div>
          </div>
        </section>

        <!-- Overview: Compact Location & Local Weather Comparison Strip -->
        <section class="overview-weather-strip" id="overview-weather-strip" data-views="overview">
          <div class="owx-left">
            <span class="owx-pin">${icons.mapPin}</span>
            <div>
              <div class="owx-title">
                <strong id="ov-wx-city">Detecting device location…</strong>
                <span class="role-pill user" id="ov-wx-source">GPS / IP</span>
              </div>
              <div class="owx-sub" id="ov-wx-summary">Fetching local weather to compare against DHT11 &amp; DS18B20 slurry sensors…</div>
            </div>
          </div>
          <div class="owx-metrics" id="ov-wx-deltas">
            <div class="owx-chip"><span>Ambient Weather</span><strong id="ov-wx-temp">—</strong></div>
            <div class="owx-chip"><span>Slurry vs Weather</span><strong id="ov-wx-slurry-diff">—</strong></div>
          </div>
          <div class="owx-actions">
            <button class="btn-history btn-history--ghost" id="btn-ov-enable-gps">${icons.mapPin} Allow GPS</button>
            <button class="btn-history" id="btn-ov-open-weather">${icons.sun} Weather &amp; Climate</button>
          </div>
        </section>

        <!-- Alert Section -->
        <section class="alert-section" id="alert-section" data-views="overview sensors"></section>

        <!-- Sensor Grid -->
        <div class="section-title" data-views="overview sensors">
          ${icons.activity}
          Live Sensor Readings
          <span class="data-age" id="data-age-label" style="margin-left:auto;">Waiting for connection</span>
        </div>
        <section class="sensor-grid" id="section-sensors" data-views="overview sensors">

          <!-- Slurry Level (wide) -->
          <div class="sensor-card sensor-card--slurry status-normal" id="card-slurry">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.waves}</div>
              <span class="sensor-card__status-badge normal" id="slurry-badge">NORMAL</span>
            </div>
            <div class="sensor-card__title">Slurry Tank Level</div>
            <div class="slurry-visual">
              <div class="tank-container">
                <div class="tank-body">
                  <div class="tank-fill" id="tank-fill"></div>
                </div>
              </div>
              <div class="slurry-stats">
                <div class="slurry-stat">
                  <div class="slurry-stat__label">Fill Level</div>
                  <div>
                    <span class="slurry-stat__value" id="slurry-pct">--</span>
                    <span class="slurry-stat__unit">%</span>
                  </div>
                </div>
                <div class="slurry-stat">
                  <div class="slurry-stat__label">Distance</div>
                  <div>
                    <span class="slurry-stat__value" id="slurry-dist">--</span>
                    <span class="slurry-stat__unit">cm</span>
                  </div>
                </div>
              </div>
            </div>
            <div class="fill-progress">
              <div class="fill-progress__label">
                <span>0%</span>
                <span id="fill-pct-label">--</span>
                <span>100%</span>
              </div>
              <div class="fill-progress__bar">
                <div class="fill-progress__fill" id="fill-bar"></div>
              </div>
            </div>
            <div class="drum-config">
              <label for="drum-height-input">Drum Height:</label>
              <input type="number" id="drum-height-input" value="80" min="10" max="500" />
              <span>cm</span>
            </div>
            <div class="sensor-card__source" id="slurry-sensor-source">HC-SR04 Ultrasonic (Trig: 5, Echo: 18)</div>
          </div>

          <!-- Methane Card -->
          <div class="sensor-card status-normal" id="card-methane">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.flame}</div>
              <span class="sensor-card__status-badge normal" id="methane-badge">BASELINE ADC</span>
            </div>
            <div class="sensor-card__title">Methane Level (Raw 12-bit ADC)</div>
            <div>
              <span class="sensor-card__value" id="methane-val">--</span>
              <span class="sensor-card__unit" id="methane-unit">ADC</span>
            </div>
            <div class="temp-diff-breakdown">
              <span>ADC Max: <strong id="methane-raw-adc">-- / 4095</strong></span>
              <span>Pin Voltage: <strong id="methane-pin-volts">-- V</strong></span>
            </div>
            <div class="sensor-card__note" id="methane-adc-note">Uncalibrated MQ-4 raw ESP32 value (0–4095 = 0–3.30V)</div>
            <div class="sensor-card__source">MQ-4 Gas Sensor (Analog Pin 34)</div>
          </div>

          <!-- Pressure Card -->
          <div class="sensor-card status-normal" id="card-pressure">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.gauge}</div>
              <span class="sensor-card__status-badge normal" id="pressure-badge">NORMAL</span>
            </div>
            <div class="sensor-card__title">Drum Pressure</div>
            <div>
              <span class="sensor-card__value" id="pressure-val">--</span>
              <span class="sensor-card__unit">hPa</span>
            </div>
            <div class="sensor-card__source">BMP180 Sensor (I2C SDA:21, SCL:22)</div>
          </div>

          <!-- Gas Production Estimate Card -->
          <div class="sensor-card status-normal" id="card-gas-estimate">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.cpu}</div>
              <span class="sensor-card__status-badge normal" id="gas-estimate-badge">STABLE</span>
            </div>
            <div class="sensor-card__title">Gas Production Estimate</div>
            <div class="production-estimate">
              <span class="sensor-card__value" id="gas-estimate-val">--</span>
              <span class="sensor-card__unit">hrs</span>
            </div>
            <div class="production-detail" id="gas-estimate-detail">Waiting for sensor data…</div>
            <div class="sensor-card__source">Algorithm: Temp + Pressure + Methane</div>
          </div>

          <!-- Slurry Temp Card -->
          <div class="sensor-card status-normal" id="card-slurry-temp">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.thermometer}</div>
              <span class="sensor-card__status-badge normal" id="slurry-temp-badge">NORMAL</span>
            </div>
            <div class="sensor-card__title">Slurry Temperature</div>
            <div>
              <span class="sensor-card__value" id="slurry-temp-val">--</span>
              <span class="sensor-card__unit">°C</span>
            </div>
            <div class="sensor-card__source">DS18B20 Waterproof Probe (Pin 4)</div>
          </div>

          <!-- Atmosphere Card (combined) -->
          <div class="sensor-card sensor-card--climate" id="card-climate">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.droplets}</div>
              <span class="sensor-card__status-badge normal" id="climate-badge">NORMAL</span>
            </div>
            <div class="sensor-card__title">Atmospheric Conditions</div>
            <div class="climate-row">
              <div class="climate-item">
                <div class="climate-item__label">Outside Temp</div>
                <div>
                  <span class="climate-item__value" id="outside-temp-val">--</span>
                  <span class="climate-item__unit">°C</span>
                </div>
              </div>
              <div class="climate-item">
                <div class="climate-item__label">Humidity</div>
                <div>
                  <span class="climate-item__value" id="humidity-val">--</span>
                  <span class="climate-item__unit">%</span>
                </div>
              </div>
            </div>
            <div class="sensor-card__source">DHT11 Temp &amp; Humidity (Pin 19)</div>
          </div>

          <!-- Temperature Difference Card (Inner DS18B20 vs Outer DHT11) -->
          <div class="sensor-card status-normal" id="card-temp-diff">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.thermometer}</div>
              <span class="sensor-card__status-badge normal" id="temp-diff-badge">BALANCED</span>
            </div>
            <div class="sensor-card__title">Inner vs Outer Temp Difference</div>
            <div>
              <span class="sensor-card__value" id="temp-diff-val">--</span>
              <span class="sensor-card__unit">°C (ΔT)</span>
            </div>
            <div class="temp-diff-breakdown">
              <span>Inner (DS18B20): <strong id="temp-diff-inner">-- °C</strong></span>
              <span>Outer (DHT11): <strong id="temp-diff-outer">-- °C</strong></span>
            </div>
            <div class="sensor-card__source" id="temp-diff-note">ΔT = Inner Slurry − Outer Ambient</div>
          </div>

        </section>

        <!-- Controls (Preserved 3 Control Buttons) -->
        <div class="section-title" style="margin-top:var(--space-2)" data-views="overview controls">
          ${icons.wrench} Actuator Controls
        </div>
        <section class="controls-grid" id="section-controls" data-views="overview controls">
          <!-- Stirrer -->
          <div class="control-card">
            <div class="control-card__header">
              <div class="control-card__icon" id="stirrer-icon">${icons.wrench}</div>
              <div>
                <div class="control-card__name">Stirrer / Mixer (Stepper)</div>
                <div class="control-card__desc">Triggers Secondary Stepper ESP32 via GPIO 25/26 to mix digestion slurry.</div>
              </div>
            </div>
            <div class="control-card__state">
              <span class="status-dot disconnected" id="stirrer-dot"></span>
              <span id="stirrer-state">STOPPED</span>
            </div>
            <button class="btn-control btn-control--on" id="btn-stirrer">
              ${icons.power} TURN ON STIRRER
            </button>
          </div>

          <!-- Grinder -->
          <div class="control-card">
            <div class="control-card__header">
              <div class="control-card__icon" id="grinder-icon">${icons.wrench}</div>
              <div>
                <div class="control-card__name">Input Waste Grinder</div>
                <div class="control-card__desc">Engages the high-power input shredder relay (GPIO 15) for vegetable feed.</div>
              </div>
            </div>
            <div class="control-card__state">
              <span class="status-dot disconnected" id="grinder-dot"></span>
              <span id="grinder-state">STOPPED</span>
            </div>
            <button class="btn-control btn-control--on" id="btn-grinder">
              ${icons.power} TURN ON GRINDER
            </button>
          </div>

          <!-- Outlet Gate Valve -->
          <div class="control-card">
            <div class="control-card__header">
              <div class="control-card__icon" id="valve-icon">${icons.valve}</div>
              <div>
                <div class="control-card__name">Outlet Gate Valve</div>
                <div class="control-card__desc">Controls the digested slurry discharge relay (GPIO 23). Safety confirmation required.</div>
              </div>
            </div>
            <div class="valve-indicator">
              <div class="valve-pipe"><div class="valve-flow" id="valve-flow"></div></div>
              <span class="valve-label closed" id="valve-state-label">CLOSED</span>
            </div>
            <button class="btn-control btn-control--open" id="btn-outlet">
              ${icons.valve} OPEN OUTLET
            </button>
          </div>
        </section>

        <!-- Live History Chart + Historical Data Table -->
        <div class="section-title" data-views="overview history">
          ${icons.chart} Live Telemetry &amp; Permanent History
        </div>
        <section class="charts-section" id="section-history" data-views="overview history">
          <div class="charts-header">
            <div>
              <div class="panel-subtitle">Sensor Trends &amp; Time Explorer</div>
              <div class="panel-caption" id="history-window-status">Live Stream (Last 30 readings) • Emergency spikes &amp; permanent archive enabled</div>
            </div>
            <div class="charts-legend">
              <div class="legend-item"><span class="legend-dot" style="background:#166534"></span>Slurry Temp</div>
              <div class="legend-item"><span class="legend-dot" style="background:#16a34a"></span>Outside Temp</div>
              <div class="legend-item"><span class="legend-dot" style="background:#0369a1"></span>Pressure÷10</div>
              <div class="legend-item"><span class="legend-dot" style="background:#d97706"></span>Methane÷100</div>
              <div class="legend-item"><span class="legend-dot" style="background:#4ade80"></span>Level %</div>
            </div>
          </div>

          <!-- Permanent Time-Window Preset Bar -->
          <div class="window-presets-bar" id="history-window-bar">
            <div class="window-presets-group" role="group" aria-label="History Time Window">
              <button class="btn-window active" data-window="live">Live (Last 30)</button>
              <button class="btn-window" data-window="20m">20 Min</button>
              <button class="btn-window" data-window="40m">40 Min</button>
              <button class="btn-window" data-window="hour">Hour-Wise</button>
              <button class="btn-window" data-window="day">Day-Wise</button>
              <button class="btn-window" data-window="week">Week-Wise</button>
              <button class="btn-window" data-window="month">Month-Wise</button>
            </div>
            <div class="window-presets-tools">
              <input type="datetime-local" id="history-hour-picker" class="history-input hidden" aria-label="Select Hour Window" />
              <label class="history-control-label">
                Step:
                <select id="history-res-select" class="history-select">
                  <option value="0" selected>Auto / All (2s–5s)</option>
                  <option value="5000">5s Avg</option>
                  <option value="10000">10s Avg</option>
                  <option value="60000">1 Min Avg</option>
                  <option value="3600000">Hourly Avg</option>
                  <option value="86400000">Daily Avg</option>
                </select>
              </label>
              <button class="btn-history btn-history--ghost" id="btn-export-csv">Export CSV</button>
            </div>
          </div>

          <div class="chart-wrapper">
            <canvas id="live-chart"></canvas>
          </div>

          <!-- Historical Readings Table -->
          <div class="history-table-section">
            <div class="history-toolbar">
              <div class="history-toolbar__title">Historical Readings Log <span class="history-count-pill" id="history-count-pill">0 rows</span></div>
              <div class="history-toolbar__controls">
                <label class="history-control-label">
                  Upload Interval:
                  <select id="upload-interval-select" class="history-select">
                    <option value="2000">2s</option>
                    <option value="5000" selected>5s</option>
                    <option value="10000">10s</option>
                    <option value="30000">30s</option>
                    <option value="60000">60s</option>
                  </select>
                </label>
                <label class="history-control-label">
                  Sort:
                  <select id="history-sort-select" class="history-select">
                    <option value="newest">Newest First</option>
                    <option value="oldest">Oldest First</option>
                    <option value="methane_desc">Highest Methane</option>
                    <option value="slurry_desc">Highest Slurry %</option>
                  </select>
                </label>
                <input type="date" id="history-date-filter" class="history-input" aria-label="Filter by date" />
                <button class="btn-history" id="btn-history-filter">Filter</button>
                <button class="btn-history btn-history--ghost" id="btn-history-reset">Reset</button>
                <button class="btn-history" id="btn-load-older">Load Older</button>
              </div>
            </div>
            <div class="history-table-wrap">
              <table class="history-table" id="history-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Slurry %</th>
                    <th>Distance</th>
                    <th>Methane</th>
                    <th>Pressure</th>
                    <th>Slurry Temp</th>
                    <th>Outside Temp</th>
                    <th>Humidity</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody id="history-table-body">
                  <tr><td colspan="9" class="history-empty">Loading historical readings…</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- Firebase Storage Quota & Smart Compression Panel -->
          <div class="storage-card" id="storage-quota-card">
            <div class="storage-card__header">
              <div>
                <div class="panel-subtitle">Firebase Storage Quota &amp; Smart Compression</div>
                <div class="panel-caption">Steady-state readings are merged 5→1 automatically while Emergency methane/pressure spikes stay at full 2s resolution.</div>
              </div>
              <div class="storage-card__actions">
                <label class="history-control-label">
                  Space Limit:
                  <select id="storage-quota-select" class="history-select">
                    <option value="104857600">100 MB (Mini)</option>
                    <option value="524288000">500 MB</option>
                    <option value="1073741824">1 GB</option>
                    <option value="2147483648" selected>2 GB (Project Limit)</option>
                    <option value="5368709120">5 GB (Spark Max)</option>
                  </select>
                </label>
                <label class="storage-autocompress-label">
                  <input type="checkbox" id="toggle-auto-compress" ${_autoCompressEnabled ? 'checked' : ''} />
                  Auto-Compress
                </label>
                <button class="btn-history" id="btn-compress-now">Compress &amp; Archive</button>
                <button class="btn-history btn-history--ghost" id="btn-refresh-storage">${icons.refresh} Check</button>
              </div>
            </div>
            <div class="storage-progress-row">
              <div class="storage-bar">
                <div class="storage-bar__fill" id="storage-bar-fill" style="width: 0%;"></div>
              </div>
              <div class="storage-pct-label mono" id="storage-pct-label">0.00% used</div>
            </div>
            <div class="storage-metrics-grid">
              <div class="storage-metric">
                <span>Total RTDB Used</span>
                <strong id="st-total-used">—</strong>
              </div>
              <div class="storage-metric">
                <span>Live Raw Buffer</span>
                <strong id="st-raw-info">—</strong>
              </div>
              <div class="storage-metric">
                <span>Permanent Archive</span>
                <strong id="st-archive-info">—</strong>
              </div>
              <div class="storage-metric">
                <span>Compression Savings</span>
                <strong id="st-savings-info">—</strong>
              </div>
            </div>
          </div>
        </section>

        <!-- Day & Time Analytics Section (Shared Hardware Data + Big Calendar) -->
        <div class="section-title" data-views="analytics">
          ${icons.bar} Shared Hardware Analytics &amp; Calendar
        </div>
        <section class="panel-card" id="section-analytics" data-views="analytics">
          <div class="panel-card__header">
            <div>
              <div class="panel-subtitle">Unified Device Analytics &amp; Calendar Explorer</div>
              <div class="panel-caption" id="analytics-scope-desc">
                Shared Hardware Telemetry (esp32_01) — Live &amp; permanent data visible identically across all user and admin logins.
              </div>
            </div>
            <div class="analytics-controls">
              <label class="history-control-label">
                Time Window:
                <select id="analytics-window-select" class="history-select">
                  <option value="all">Cached / Recent</option>
                  <option value="20m">Last 20 Min</option>
                  <option value="40m">Last 40 Min</option>
                  <option value="day">Past 24 Hours (Day)</option>
                  <option value="week">Past 7 Days (Week)</option>
                  <option value="month" selected>Past 30 Days (Month)</option>
                </select>
              </label>
              <button class="btn-history" id="btn-refresh-analytics">${icons.refresh} Refresh</button>
            </div>
          </div>

          <!-- Small Weather Average Summary inside Analytics -->
          <div class="an-weather-strip" id="an-weather-strip">
            <div class="an-wx-badge">${icons.sun} <span>Local Weather Context:</span> <strong id="an-wx-loc">Detecting…</strong></div>
            <div class="an-wx-stats">
              <span>1M Weekly Avg: <strong id="an-wx-1m">—</strong></span>
              <span>6M Climate Avg: <strong id="an-wx-6m">—</strong></span>
              <span>Thermal Outlook: <strong id="an-wx-verdict">—</strong></span>
            </div>
          </div>

          <div class="analytics-kpi-grid">
            <div class="analytics-kpi">
              <span class="analytics-kpi__label">Readings Analyzed</span>
              <strong class="analytics-kpi__value" id="an-total">0</strong>
            </div>
            <div class="analytics-kpi">
              <span class="analytics-kpi__label">Avg Methane (ADC)</span>
              <strong class="analytics-kpi__value" id="an-methane">—</strong>
            </div>
            <div class="analytics-kpi">
              <span class="analytics-kpi__label">Avg Slurry Fill</span>
              <strong class="analytics-kpi__value" id="an-slurry">—</strong>
            </div>
            <div class="analytics-kpi">
              <span class="analytics-kpi__label">Avg Slurry Temp</span>
              <strong class="analytics-kpi__value" id="an-temp">—</strong>
            </div>
          </div>

          <!-- Big Monthly Sensor Calendar + Side/Below Day Inspector -->
          <div class="analytics-calendar-panel">
            <div class="cal-header">
              <div>
                <div class="analytics-chart-title">${icons.calendar} Daily Hardware Telemetry Calendar (Click any date)</div>
                <div class="panel-caption">Shows recorded hardware activity per day across the month — click a date to inspect full day sensor averages.</div>
              </div>
              <div class="cal-nav-controls">
                <button class="btn-history btn-history--ghost" id="btn-an-cal-prev">&larr; Prev</button>
                <strong class="cal-month-title" id="an-cal-title">—</strong>
                <button class="btn-history btn-history--ghost" id="btn-an-cal-next">Next &rarr;</button>
                <button class="btn-history" id="btn-an-cal-today">Today</button>
              </div>
            </div>

            <div class="analytics-calendar-layout">
              <div class="big-calendar-wrap">
                <div class="cal-weekdays">
                  <span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>
                </div>
                <div class="big-calendar-grid" id="an-calendar-grid"></div>
              </div>

              <aside class="cal-day-inspector" id="an-day-inspector">
                <div class="cal-inspector__empty">Select a date on the calendar to inspect recorded hardware data for that day.</div>
              </aside>
            </div>
          </div>

          <div class="analytics-charts-grid">
            <div class="analytics-chart-card">
              <div class="analytics-chart-title">Time-of-Day Averages (Bar Chart)</div>
              <div class="analytics-chart-box"><canvas id="analytics-bar-chart"></canvas></div>
            </div>
            <div class="analytics-chart-card">
              <div class="analytics-chart-title">Methane Level Distribution (Pie Chart)</div>
              <div class="analytics-chart-box"><canvas id="analytics-pie-chart"></canvas></div>
            </div>
          </div>

          <div class="analytics-table-header">
            <div class="analytics-chart-title">Aggregated Breakdown</div>
            <div class="analytics-table-tabs">
              <button class="btn-window active" id="btn-an-tab-slots">Day &amp; Time Slots</button>
              <button class="btn-window" id="btn-an-tab-hourly">Hour-by-Hour Averages</button>
            </div>
          </div>

          <div class="history-table-wrap" style="margin-top:var(--space-2);">
            <table class="history-table">
              <thead>
                <tr id="analytics-table-head-row">
                  <th>Date</th>
                  <th>Time Slot</th>
                  <th>Samples</th>
                  <th>Avg Methane</th>
                  <th>Avg Slurry %</th>
                  <th>Avg Pressure</th>
                  <th>Avg Slurry Temp</th>
                </tr>
              </thead>
              <tbody id="analytics-day-tbody">
                <tr><td colspan="7" class="history-empty">No analytics data yet.</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Dedicated Weather & Climate Intelligence Section -->
        <div class="section-title" data-views="weather">
          ${icons.sun} Weather, Location &amp; Thermal Comparison
        </div>
        <section class="weather-view-stack" id="section-weather" data-views="weather">

          <!-- Location & Climate Controls Card -->
          <div class="panel-card">
            <div class="panel-card__header">
              <div>
                <div class="panel-subtitle">${icons.mapPin} Device Location &amp; 6-Month Meteorological Access</div>
                <div class="panel-caption" id="wx-location-caption">Detecting exact device GPS / network coordinates and climate history…</div>
              </div>
              <div class="wx-toolbar-actions">
                <button class="btn-history" id="btn-wx-gps">${icons.mapPin} Detect Exact GPS</button>
                <div class="wx-city-search">
                  <input type="text" id="wx-city-input" class="history-input" placeholder="Search city (e.g. Madurai)" aria-label="Search city" />
                  <button class="btn-history btn-history--ghost" id="btn-wx-city-go">Set City</button>
                </div>
                <label class="history-control-label">
                  History:
                  <select id="wx-months-select" class="history-select">
                    <option value="1">Past 1 Month</option>
                    <option value="3">Past 3 Months</option>
                    <option value="6" selected>Past 6 Months</option>
                  </select>
                </label>
                <button class="btn-history btn-history--ghost" id="btn-wx-refresh">${icons.refresh} Refresh</button>
              </div>
            </div>

            <!-- 3-Way Sensor vs Local Weather Comparison -->
            <div class="wx-compare-grid">
              <div class="wx-compare-card">
                <span class="wx-card-tag">Local Weather (Open-Meteo)</span>
                <strong class="wx-big-val" id="wx-local-temp">-- °C</strong>
                <div class="wx-sub-row">Humidity: <strong id="wx-local-hum">--%</strong> • <span id="wx-local-cond">—</span></div>
                <div class="wx-meta-row" id="wx-local-coords">Lat: —, Lon: —</div>
              </div>

              <div class="wx-compare-card">
                <span class="wx-card-tag">Product DHT11 (Outside Probe)</span>
                <strong class="wx-big-val" id="wx-dht-temp">-- °C</strong>
                <div class="wx-sub-row">Humidity: <strong id="wx-dht-hum">--%</strong></div>
                <div class="wx-delta-row">Δ vs Local Weather: <strong id="wx-diff-dht-wx">—</strong></div>
              </div>

              <div class="wx-compare-card">
                <span class="wx-card-tag">Product DS18B20 (Slurry Core)</span>
                <strong class="wx-big-val" id="wx-slurry-temp">-- °C</strong>
                <div class="wx-sub-row">Target Digester Range: <strong>30°C – 40°C</strong></div>
                <div class="wx-delta-row">Δ Slurry vs DHT11: <strong id="wx-diff-slurry-dht">—</strong> • vs Weather: <strong id="wx-diff-slurry-wx">—</strong></div>
              </div>
            </div>

            <!-- Threshold Adjustment & Error/Drift Recommendations -->
            <div class="wx-advisor-box" id="wx-advisor-box">
              <div class="wx-advisor-header">
                <strong>Thermal Threshold &amp; Deviation Advisor</strong>
                <span class="sensor-card__status-badge normal" id="wx-compare-status">INITIALIZING</span>
              </div>
              <ul class="wx-recommendations-list" id="wx-recommendations-list">
                <li>Waiting for local weather and ESP32 sensor readings…</li>
              </ul>
            </div>

            <!-- Live Exact Location Google Maps Satellite / Road View -->
            <div class="wx-map-card" id="wx-map-card">
              <div class="wx-map-toolbar">
                <div class="wx-map-title">
                  ${icons.mapPin}
                  <span id="wx-map-label">Exact Site Map (Satellite View)</span>
                </div>
                <div class="wx-map-controls">
                  <button type="button" class="btn-window active" data-map-type="h">Satellite + Roads</button>
                  <button type="button" class="btn-window" data-map-type="k">Pure Satellite</button>
                  <button type="button" class="btn-window" data-map-type="m">Road Map</button>
                  <a id="wx-map-ext-link" href="https://maps.google.com" target="_blank" rel="noopener noreferrer" class="btn-history btn-history--ghost">Open Maps &nearr;</a>
                </div>
              </div>
              <div class="wx-map-frame-wrap" id="wx-map-frame-wrap">
                <div class="wx-map-placeholder">Allow location access or select a city to load live Google Maps Satellite view of your digester site.</div>
              </div>
            </div>
          </div>

          <!-- Soil Type, Climate Regime & Final Slurry Conclusion Card -->
          <div class="panel-card" id="wx-conclusion-card">
            <div class="panel-card__header">
              <div>
                <div class="panel-subtitle">Regional Climate, Soil Thermal Profile &amp; Final Slurry Conclusion</div>
                <div class="panel-caption">Computed from up to 6 months of local meteorological, soil thermal (0–7 cm), and humidity averages.</div>
              </div>
              <span class="sensor-card__status-badge normal" id="wx-verdict-badge">EVALUATING…</span>
            </div>

            <div class="wx-profile-grid">
              <div class="storage-metric">
                <span>Climate Regime</span>
                <strong id="wx-profile-zone">—</strong>
              </div>
              <div class="storage-metric">
                <span>Estimated Soil / Ground Profile</span>
                <strong id="wx-profile-soil">—</strong>
              </div>
              <div class="storage-metric">
                <span>6M Climate Averages</span>
                <strong id="wx-profile-6m">—</strong>
              </div>
              <div class="storage-metric">
                <span>Suitability Score</span>
                <strong id="wx-profile-score">—</strong>
              </div>
            </div>

            <div class="wx-conclusion-summary">
              <strong id="wx-conclusion-verdict">Calculating climate viability…</strong>
              <ul class="wx-recommendations-list" id="wx-conclusion-steps">
                <li>Loading 6-month climate history…</li>
              </ul>
            </div>
          </div>

          <!-- Animated Climate Calendar (Clickable up to 6 Months) -->
          <div class="panel-card">
            <div class="cal-header">
              <div>
                <div class="panel-subtitle">${icons.calendar} Interactive Animated Climate &amp; Slurry Calendar</div>
                <div class="panel-caption">Click any date across the past 6 months to view animated daily weather, soil warmth, and recorded ESP32 slurry metrics.</div>
              </div>
              <div class="cal-nav-controls">
                <button class="btn-history btn-history--ghost" id="btn-wx-cal-prev">&larr; Prev</button>
                <strong class="cal-month-title" id="wx-cal-title">—</strong>
                <button class="btn-history btn-history--ghost" id="btn-wx-cal-next">Next &rarr;</button>
              </div>
            </div>

            <div class="analytics-calendar-layout">
              <div class="big-calendar-wrap">
                <div class="cal-weekdays">
                  <span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>
                </div>
                <div class="big-calendar-grid wx-calendar-grid" id="wx-calendar-grid"></div>
              </div>

              <aside class="cal-day-inspector" id="wx-day-inspector">
                <div class="cal-inspector__empty">Click any date on the climate calendar to inspect daily weather, soil profile, and digester correlation.</div>
              </aside>
            </div>
          </div>

          <!-- Weekly Climate Averages Table -->
          <div class="panel-card">
            <div class="panel-card__header">
              <div>
                <div class="panel-subtitle">Weekly Climate &amp; Digester Suitability Averages</div>
                <div class="panel-caption">Week-by-week historical temperature, humidity, rainfall, and digester rating over the selected window.</div>
              </div>
            </div>
            <div class="history-table-wrap">
              <table class="history-table">
                <thead>
                  <tr>
                    <th>Week Window</th>
                    <th>Avg Temp</th>
                    <th>Min / Max</th>
                    <th>Avg Humidity</th>
                    <th>Rainfall</th>
                    <th>Soil Temp</th>
                    <th>Digester Rating</th>
                  </tr>
                </thead>
                <tbody id="wx-weekly-tbody">
                  <tr><td colspan="7" class="history-empty">Loading weekly climate data…</td></tr>
                </tbody>
              </table>
            </div>
          </div>

        </section>

        <!-- Dedicated Export Center Section (All Users + Admin Full System Backup) -->
        <div class="section-title" data-views="export">
          ${icons.download} Data Export &amp; Reports Center
        </div>
        <section class="export-view-stack" id="section-export" data-views="export">
          <div class="panel-card">
            <div class="panel-card__header">
              <div>
                <div class="panel-subtitle">${icons.download} Categorized Data Downloads</div>
                <div class="panel-caption">
                  Download sensor telemetry from start-to-now, single-sensor streams, custom date ranges, 6-month weather &amp; location datasets, or combined gas estimation reports.
                </div>
              </div>
              <span class="role-pill ${adminMode ? 'admin' : 'user'}">${adminMode ? 'ADMIN FULL ACCESS' : 'USER EXPORT ACCESS'}</span>
            </div>

            <div class="export-cards-grid">

              <!-- Card 1: All Sensor Readings (Start-to-Now / Window) -->
              <div class="export-card">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.activity}</div>
                  <div>
                    <strong>All Sensor Readings</strong>
                    <span>Complete multi-sensor log from start to now</span>
                  </div>
                </div>
                <label class="export-field-label">
                  Time Scope:
                  <select id="exp-all-scope" class="history-select">
                    <option value="all" selected>Start to Now (Full Permanent Archive + Live)</option>
                    <option value="month">Past 30 Days</option>
                    <option value="week">Past 7 Days</option>
                    <option value="day">Past 24 Hours</option>
                  </select>
                </label>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-all-csv">${icons.download} CSV</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-all-json">${icons.download} JSON</button>
                </div>
              </div>

              <!-- Card 2: Single Sensor Stream Only -->
              <div class="export-card">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.gauge}</div>
                  <div>
                    <strong>Single Sensor Only</strong>
                    <span>Export one specific hardware sensor stream alone</span>
                  </div>
                </div>
                <div class="export-fields-stack">
                  <label class="export-field-label">
                    Sensor:
                    <select id="exp-single-sensor" class="history-select">
                      <option value="methane">Methane Gas (MQ-4 ADC)</option>
                      <option value="slurry">Slurry Level &amp; Distance (HC-SR04)</option>
                      <option value="pressure">Drum Pressure (BMP180 hPa)</option>
                      <option value="slurry_temp">Slurry Core Temp (DS18B20 °C)</option>
                      <option value="outside_climate">Outside Temp &amp; Humidity (DHT11)</option>
                    </select>
                  </label>
                  <label class="export-field-label">
                    Range:
                    <select id="exp-single-scope" class="history-select">
                      <option value="all" selected>Start to Now</option>
                      <option value="month">Past 30 Days</option>
                      <option value="week">Past 7 Days</option>
                    </select>
                  </label>
                </div>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-single-csv">${icons.download} CSV</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-single-json">${icons.download} JSON</button>
                </div>
              </div>

              <!-- Card 3: Custom Date-Range (From -> To) -->
              <div class="export-card">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.calendar}</div>
                  <div>
                    <strong>Custom Date-to-Date Export</strong>
                    <span>Filter telemetry between any Start &amp; End calendar dates</span>
                  </div>
                </div>
                <div class="export-date-pair">
                  <label class="export-field-label">
                    From:
                    <input type="date" id="exp-date-from" class="history-input" />
                  </label>
                  <label class="export-field-label">
                    To:
                    <input type="date" id="exp-date-to" class="history-input" />
                  </label>
                </div>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-range-csv">${icons.download} CSV</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-range-json">${icons.download} JSON</button>
                </div>
              </div>

              <!-- Card 4: Weather, Climate & GPS Location Dataset -->
              <div class="export-card">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.sun}</div>
                  <div>
                    <strong>Weather, Climate &amp; Location</strong>
                    <span>GPS site info, 6-month daily weather &amp; soil profile</span>
                  </div>
                </div>
                <div class="export-card__meta" id="exp-wx-meta">Location &amp; 6-month weather ready</div>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-wx-csv">${icons.download} Weather CSV</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-wx-json">${icons.download} Full Climate JSON</button>
                </div>
              </div>

              <!-- Card 5: Thermal Comparison & Estimated Biogas Output -->
              <div class="export-card">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.flame}</div>
                  <div>
                    <strong>Comparison &amp; Gas Estimate</strong>
                    <span>Weather vs DHT11 vs DS18B20 deltas + estimated biogas hours</span>
                  </div>
                </div>
                <label class="export-field-label">
                  Period:
                  <select id="exp-cmp-scope" class="history-select">
                    <option value="all" selected>Start to Now</option>
                    <option value="month">Past 30 Days</option>
                    <option value="week">Past 7 Days</option>
                  </select>
                </label>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-cmp-csv">${icons.download} Report CSV</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-cmp-json">${icons.download} Report JSON</button>
                </div>
              </div>

              ${adminMode ? `
              <!-- Card 6 (Admin Only): Users Directory & Requests -->
              <div class="export-card export-card--admin">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.users}</div>
                  <div>
                    <strong>Users &amp; Registration Log <span class="role-pill admin">ADMIN</span></strong>
                    <span>Registered user count, emails, register IDs, registration dates &amp; requests</span>
                  </div>
                </div>
                <div class="export-card__meta" id="exp-admin-users-meta">Includes approved users &amp; pending sign-up requests</div>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-users-csv">${icons.download} Users CSV</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-users-json">${icons.download} Users + Requests JSON</button>
                </div>
              </div>

              <!-- Card 7 (Admin Only): Complete Overall System Backup -->
              <div class="export-card export-card--admin">
                <div class="export-card__head">
                  <div class="export-card__icon">${icons.cpu}</div>
                  <div>
                    <strong>Overall Complete System Export <span class="role-pill admin">ADMIN</span></strong>
                    <span>Everything: full RTDB device tree, all sensors, weather, gas estimates &amp; users</span>
                  </div>
                </div>
                <div class="export-card__meta">Complete start-to-now snapshot of the entire GOBARdhan platform</div>
                <div class="export-card__actions">
                  <button type="button" class="btn-history" id="btn-exp-system-json">${icons.download} Full System JSON</button>
                  <button type="button" class="btn-history btn-history--ghost" id="btn-exp-system-csv">${icons.download} Master CSV</button>
                </div>
              </div>
              ` : ''}

            </div>
          </div>
        </section>

        ${adminMode ? `
        <!-- Admin: Requests Corner -->
        <div class="section-title" data-views="requests">
          ${icons.inbox} Requests Corner (Admin)
        </div>
        <section class="panel-card" id="section-requests" data-views="requests">
          <div class="panel-card__header">
            <div>
              <div class="panel-subtitle">Pending Access Requests</div>
              <div class="panel-caption">Approve or decline new user sign-up requests before they can access the dashboard.</div>
            </div>
            <button class="btn-history" id="btn-refresh-requests">${icons.refresh} Refresh</button>
          </div>
          <div class="history-table-wrap">
            <table class="history-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Register No</th>
                  <th>Username (Permanent)</th>
                  <th>Email (Permanent)</th>
                  <th>Requested</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="requests-tbody">
                <tr><td colspan="6" class="history-empty">Loading pending requests…</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Admin: Users Corner -->
        <div class="section-title" data-views="users">
          ${icons.users} Users Corner (Admin)
        </div>
        <section class="panel-card" id="section-users" data-views="users">
          <div class="panel-card__header">
            <div>
              <div class="panel-subtitle">Registered Users &amp; Permanent Admin</div>
              <div class="panel-caption">View details, edit editable profile info, reset passwords, or remove non-permanent users.</div>
            </div>
            <button class="btn-history" id="btn-refresh-users">${icons.refresh} Refresh</button>
          </div>
          <div class="history-table-wrap">
            <table class="history-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Register No</th>
                  <th>Username</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="users-tbody">
                <tr><td colspan="6" class="history-empty">Loading users…</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        ` : ''}

        <!-- Profile & Theme Switcher (Both Admin & Users) -->
        <div class="section-title" data-views="profile">
          ${icons.user} Profile &amp; Appearance
        </div>
        <section class="profile-grid" id="section-profile" data-views="profile">
          <div class="panel-card">
            <div class="panel-subtitle">My Profile Details</div>
            <div class="panel-caption" style="margin-bottom:var(--space-4);">Username and Email ID are permanent and cannot be modified.</div>
            <form id="profile-details-form">
              <div class="form-row-2">
                <div class="form-group">
                  <label class="form-label" for="prof-username">Username (Permanent)</label>
                  <input type="text" id="prof-username" class="form-input form-input--locked" value="${_escapeHtml(session.username)}" readonly />
                </div>
                <div class="form-group">
                  <label class="form-label" for="prof-email">Email ID (Permanent)</label>
                  <input type="email" id="prof-email" class="form-input form-input--locked" value="${_escapeHtml(session.email)}" readonly />
                </div>
              </div>
              <div class="form-row-2">
                <div class="form-group">
                  <label class="form-label" for="prof-name">Full Name</label>
                  <input type="text" id="prof-name" class="form-input" value="${_escapeHtml(session.name)}" required />
                </div>
                <div class="form-group">
                  <label class="form-label" for="prof-regno">Register Number</label>
                  <input type="text" id="prof-regno" class="form-input" value="${_escapeHtml(session.regNo || '')}" required />
                </div>
              </div>
              <button type="submit" class="btn-history" id="btn-save-profile">Save Profile Changes</button>
            </form>
          </div>

          <div class="panel-card">
            <div class="panel-subtitle">Change Password &amp; Theme</div>
            <div class="panel-caption" style="margin-bottom:var(--space-4);">Update your login password or customize dashboard colors.</div>
            <form id="profile-password-form">
              <div class="form-group">
                <label class="form-label" for="prof-cur-pwd">Current Password</label>
                <input type="password" id="prof-cur-pwd" class="form-input" placeholder="Enter current password" required />
              </div>
              <div class="form-row-2">
                <div class="form-group">
                  <label class="form-label" for="prof-new-pwd">New Password</label>
                  <input type="password" id="prof-new-pwd" class="form-input" placeholder="Min 6 chars" required />
                </div>
                <div class="form-group">
                  <label class="form-label" for="prof-conf-pwd">Confirm Password</label>
                  <input type="password" id="prof-conf-pwd" class="form-input" placeholder="Re-enter password" required />
                </div>
              </div>
              <button type="submit" class="btn-history" id="btn-change-password">Update Password</button>
            </form>

            <div class="theme-picker">
              <div class="form-label" style="margin-bottom:var(--space-2);">Dashboard Theme</div>
              <div class="theme-options">
                <button type="button" class="theme-option-btn" data-theme-choice="light">☀ Light</button>
                <button type="button" class="theme-option-btn" data-theme-choice="dark">🌙 Dark</button>
                <button type="button" class="theme-option-btn" data-theme-choice="forest">🌿 Forest</button>
              </div>
            </div>
          </div>
        </section>

      </main>
    </div>

    <!-- Toast container -->
    <div class="toast-container" id="toast-container"></div>

    <!-- Confirmation Modal (for valve: 4-digit secret PIN + final confirm on Open) -->
    <div class="modal-overlay hidden" id="confirm-modal">
      <div class="modal-card confirm-modal-card">
        <div class="confirm-modal-body">
          <div class="confirm-modal-icon">${icons.alert}</div>
          <div class="confirm-modal-title" id="confirm-title">Are you sure?</div>
          <div class="confirm-modal-desc" id="confirm-desc">This will operate the outlet gate valve.</div>
          <div class="confirm-pin-group hidden" id="confirm-pin-group">
            <label class="form-label" for="confirm-pin-input">4-Digit Secret Passcode</label>
            <input
              type="password"
              id="confirm-pin-input"
              class="form-input confirm-pin-input"
              inputmode="numeric"
              pattern="[0-9]{4}"
              maxlength="4"
              autocomplete="off"
              placeholder="••••"
            />
            <div class="confirm-pin-error hidden" id="confirm-pin-error">Incorrect 4-digit passcode. Access denied.</div>
          </div>
          <div class="confirm-modal-actions">
            <button class="btn-cancel" id="confirm-cancel">CANCEL</button>
            <button class="btn-confirm" id="confirm-ok">CONFIRM</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Admin User View / Edit Card Modal -->
    <div class="modal-overlay hidden" id="user-detail-modal">
      <div class="modal-card modal-card--auth" role="dialog" aria-modal="true" aria-label="User Details">
        <div class="modal-header" style="padding:var(--space-5) var(--space-6);">
          <div class="modal-header__title" id="udm-title">User Details</div>
          <div class="modal-header__sub" id="udm-subtitle">View &amp; manage user profile</div>
        </div>
        <div class="modal-body" style="padding:var(--space-6);">
          <div id="udm-view-mode">
            <div class="user-card-grid">
              <div><label>Full Name</label><span id="udm-v-name">—</span></div>
              <div><label>Register No</label><span id="udm-v-regno">—</span></div>
              <div><label>Username (Permanent)</label><span id="udm-v-username" class="mono">—</span></div>
              <div><label>Email (Permanent)</label><span id="udm-v-email" class="mono">—</span></div>
              <div><label>Role</label><span id="udm-v-role">—</span></div>
              <div><label>Created</label><span id="udm-v-created">—</span></div>
            </div>
            <div class="confirm-modal-actions" style="margin-top:var(--space-5);">
              <button type="button" class="btn-cancel" id="udm-close-btn">Close</button>
              <button type="button" class="btn-history" id="udm-enter-edit-btn">Edit User Details</button>
            </div>
          </div>

          <form id="udm-edit-form" class="hidden">
            <div class="form-group">
              <label class="form-label">Username (Permanent)</label>
              <input type="text" id="udm-e-username" class="form-input form-input--locked" readonly />
            </div>
            <div class="form-group">
              <label class="form-label">Email (Permanent)</label>
              <input type="text" id="udm-e-email" class="form-input form-input--locked" readonly />
            </div>
            <div class="form-group">
              <label class="form-label" for="udm-e-name">Full Name</label>
              <input type="text" id="udm-e-name" class="form-input" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="udm-e-regno">Register Number</label>
              <input type="text" id="udm-e-regno" class="form-input" required />
            </div>
            <div class="confirm-modal-actions">
              <button type="button" class="btn-cancel" id="udm-cancel-edit-btn">Back</button>
              <button type="submit" class="btn-history" id="udm-save-btn">Save Details</button>
            </div>
          </form>
        </div>
      </div>
    </div>

    <!-- Admin Reset Password Modal -->
    <div class="modal-overlay hidden" id="reset-pwd-modal">
      <div class="modal-card confirm-modal-card" role="dialog" aria-modal="true" aria-label="Reset Password">
        <div class="modal-header" style="padding:var(--space-5);">
          <div class="modal-header__title">Reset Password</div>
          <div class="modal-header__sub" id="rpm-subtitle">Set a new password</div>
        </div>
        <div class="modal-body" style="padding:var(--space-6);">
          <form id="rpm-form">
            <div class="form-group">
              <label class="form-label" for="rpm-new-pwd">New Password (min 6 chars)</label>
              <input type="password" id="rpm-new-pwd" class="form-input" required />
            </div>
            <div class="confirm-modal-actions">
              <button type="button" class="btn-cancel" id="rpm-cancel">Cancel</button>
              <button type="submit" class="btn-history">Reset Password</button>
            </div>
          </form>
        </div>
      </div>
    </div>

    <!-- ESP32 Firmware Code Viewer Modal -->
    <div class="modal-overlay hidden" id="code-viewer-modal">
      <div class="modal-card modal-card--code" role="dialog" aria-modal="true" aria-label="ESP32 Firmware Code">
        <div class="modal-header code-modal-header">
          <div>
            <div class="modal-header__title">ESP32 Firmware Backup</div>
            <div class="modal-header__sub" id="cv-file-meta">esp32/gobardhan_esp32.ino</div>
          </div>
          <button type="button" class="code-modal-close" id="cv-close-btn" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" style="padding:var(--space-5);">
          <div class="code-viewer-toolbar">
            <div class="auth-tabs code-tabs">
              <button type="button" class="auth-tab active" id="cv-tab-master">gobardhan_esp32.ino (Master)</button>
              <button type="button" class="auth-tab" id="cv-tab-stepper">gobardhan_stepper_esp32.ino (Stepper)</button>
            </div>
            <div class="code-viewer-actions">
              <button type="button" class="btn-history" id="cv-copy-btn">Copy Code</button>
              <button type="button" class="btn-history btn-history--ghost" id="cv-download-btn">Download .ino</button>
            </div>
          </div>
          <pre class="code-viewer-pre"><code id="cv-code-content"></code></pre>
        </div>
      </div>
    </div>
  `;

  _applyTheme(_getCurrentTheme());
  _wireEvents(onLogout);
  _startClock();
  _initChart();
  _showPage('overview');

  _unsubs.push(connMgr.onStateChange(_onStateChange));
  _unsubs.push(connMgr.onTelemetry(_handleNewPacket));
  _unsubs.push(connMgr.onHistory(_handleHistoryRecord));
  _unsubs.push(connMgr.onCommandProgress(_handleCommandProgress));

  connMgr.start().then(async () => {
    _historyLoading = false;
    _renderHistoryTable();
    const qSel = document.getElementById('storage-quota-select');
    if (qSel && [...qSel.options].some((o) => Number(o.value) === _storageQuotaBytes)) {
      qSel.value = String(_storageQuotaBytes);
    }
    if (adminMode) {
      await auth.ensureAdminSeeded();
      await Promise.all([_loadAdminRequests(), _loadAdminUsers()]);
    }
    await Promise.all([_refreshAnalytics(), _refreshStorageCard(), _initWeatherModule()]);
  }).catch((err) => {
    _historyLoading = false;
    _historyError = err?.message || 'Unable to start connection manager';
    _renderHistoryTable();
  });
}

// ---- Clock & Watchdog ----
function _startClock() {
  const elClock = document.getElementById('topbar-clock');
  const tick = () => {
    if (elClock) elClock.textContent = formatTime();

    const st = connMgr.getState();
    const ageLabel = document.getElementById('data-age-label');
    if (ageLabel) {
      if (!st.lastDataTime) {
        ageLabel.textContent = st.esp32Online ? 'Connected (Awaiting packet)' : 'Waiting for connection';
        ageLabel.className = 'data-age';
      } else {
        const ageSec = Math.floor((Date.now() - st.lastDataTime) / 1000);
        ageLabel.textContent = ageSec <= 3 ? 'Live (Just now)' : `Updated ${ageSec}s ago`;
        ageLabel.className = ageSec > 60 ? 'data-age very-stale' : (ageSec > 20 ? 'data-age stale' : 'data-age');
      }
    }

    const sumSub = document.getElementById('sum-status-sub');
    if (sumSub && st.esp32Online && st.lastDataTime) {
      const modeText = st.activeMode === 'serial' ? 'USB Serial' : 'Wi-Fi + Firebase';
      sumSub.textContent = `${modeText} • ${timeSince(st.lastDataTime)}`;
    }
  };
  tick();
  clockTimer = setInterval(tick, 1000);
}

// ---- Chart init ----
function _initChart() {
  const canvas = document.getElementById('live-chart');
  if (canvas) initChart(canvas);
}

// ---- Page / Slide Navigation ----
function _showPage(pageName) {
  const page = pageName || 'overview';

  document.querySelectorAll('[data-section]').forEach((b) => {
    b.classList.toggle('active', b.dataset.section === page);
  });

  document.querySelectorAll('#dashboard-main > [data-views]').forEach((el) => {
    const allowed = (el.dataset.views || '').split(/\s+/);
    el.classList.toggle('page-hidden', !allowed.includes(page));
  });

  window.scrollTo({ top: 0, behavior: 'auto' });

  if (page === 'overview' || page === 'history') {
    resizeCharts();
    if (page === 'history') _refreshStorageCard();
  } else if (page === 'analytics') {
    _refreshAnalytics();
    resizeCharts();
  } else if (page === 'weather') {
    _renderWeatherSection();
  } else if (page === 'export') {
    _initExportSectionDefaults();
  } else if (page === 'requests' && auth.isAdmin()) {
    _loadAdminRequests();
  } else if (page === 'users' && auth.isAdmin()) {
    _loadAdminUsers();
  }
}

// ---- Event wiring ----
function _wireEvents(onLogout) {
  document.getElementById('topbar-hamburger')?.addEventListener('click', _toggleSidebar);
  document.getElementById('sidebar-overlay')?.addEventListener('click', _closeSidebar);

  document.querySelectorAll('[data-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      _closeSidebar();
      _showPage(btn.dataset.section);
    });
  });

  // ESP32 Firmware Code Viewer
  let _activeCodeFile = 'master';
  const _renderCodeTab = (which) => {
    _activeCodeFile = which;
    const isMaster = which === 'master';
    const content = isMaster ? masterInoCode : stepperInoCode;
    const filePath = isMaster ? 'esp32/gobardhan_esp32.ino' : 'esp32/gobardhan_stepper_esp32.ino';
    const lines = content.split(/\r?\n/).length;

    document.getElementById('cv-tab-master')?.classList.toggle('active', isMaster);
    document.getElementById('cv-tab-stepper')?.classList.toggle('active', !isMaster);
    const metaEl = document.getElementById('cv-file-meta');
    if (metaEl) metaEl.textContent = `${filePath} • ${lines} lines`;
    const codeEl = document.getElementById('cv-code-content');
    if (codeEl) codeEl.textContent = content;
  };

  document.getElementById('btn-code-viewer')?.addEventListener('click', () => {
    _renderCodeTab(_activeCodeFile);
    document.getElementById('code-viewer-modal')?.classList.remove('hidden');
  });
  document.getElementById('cv-tab-master')?.addEventListener('click', () => _renderCodeTab('master'));
  document.getElementById('cv-tab-stepper')?.addEventListener('click', () => _renderCodeTab('stepper'));
  document.getElementById('cv-close-btn')?.addEventListener('click', () => {
    document.getElementById('code-viewer-modal')?.classList.add('hidden');
  });
  document.getElementById('code-viewer-modal')?.addEventListener('click', (e) => {
    if (e.target === document.getElementById('code-viewer-modal')) {
      document.getElementById('code-viewer-modal')?.classList.add('hidden');
    }
  });
  document.getElementById('cv-copy-btn')?.addEventListener('click', async () => {
    const isMaster = _activeCodeFile === 'master';
    const content = isMaster ? masterInoCode : stepperInoCode;
    const fileName = isMaster ? 'gobardhan_esp32.ino' : 'gobardhan_stepper_esp32.ino';
    try {
      await navigator.clipboard.writeText(content);
      showToast(`Copied ${fileName} to clipboard!`, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = content;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(`Copied ${fileName} to clipboard!`, 'success');
    }
  });
  document.getElementById('cv-download-btn')?.addEventListener('click', () => {
    const isMaster = _activeCodeFile === 'master';
    const content = isMaster ? masterInoCode : stepperInoCode;
    const fileName = isMaster ? 'gobardhan_esp32.ino' : 'gobardhan_stepper_esp32.ino';
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  // Theme switcher (topbar cycle + profile buttons)
  document.getElementById('btn-theme-cycle')?.addEventListener('click', () => {
    const order = ['light', 'dark', 'forest'];
    const next = order[(order.indexOf(_getCurrentTheme()) + 1) % order.length];
    _applyTheme(next);
  });
  document.querySelectorAll('.theme-option-btn').forEach((btn) => {
    btn.addEventListener('click', () => _applyTheme(btn.dataset.themeChoice));
  });

  document.getElementById('btn-logout')?.addEventListener('click', () => {
    cleanupDashboard();
    destroyChart();
    onLogout();
  });

  document.getElementById('btn-connect-firebase')?.addEventListener('click', _doConnectFirebase);
  document.getElementById('btn-connect-port')?.addEventListener('click', _doConnectPort);
  document.getElementById('btn-disconnect')?.addEventListener('click', _doDisconnectPort);
  document.getElementById('btn-retry')?.addEventListener('click', _doRetryConnection);

  document.getElementById('drum-height-input')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isNaN(v) && v > 0) {
      drumHeight = v;
      if (sensorData) _updateUI(sensorData, false);
      _renderHistoryTable();
      _refreshAnalytics();
    }
  });

  document.getElementById('upload-interval-select')?.addEventListener('change', async (e) => {
    const ms = Number(e.target.value);
    try {
      await connMgr.updateUploadInterval(ms);
      showToast(`Upload interval set to ${ms / 1000}s`, 'success');
    } catch (err) {
      showToast(`Could not update upload interval: ${err.message}`, 'error');
    }
  });

  document.getElementById('history-sort-select')?.addEventListener('change', (e) => {
    _historySort = e.target.value;
    _renderHistoryTable();
  });
  document.getElementById('btn-history-filter')?.addEventListener('click', _applyHistoryDateFilter);
  document.getElementById('btn-history-reset')?.addEventListener('click', _resetHistoryFilter);
  document.getElementById('btn-load-older')?.addEventListener('click', _loadOlderHistory);

  // Permanent History Time-Window, Resolution, Export & Storage Quota controls
  document.querySelectorAll('#history-window-bar .btn-window[data-window]').forEach((btn) => {
    btn.addEventListener('click', () => _loadHistoryWindow(btn.dataset.window));
  });
  document.getElementById('history-hour-picker')?.addEventListener('change', (e) => {
    _historyHourTarget = e.target.value;
    if (_historyWindow === 'hour') _loadHistoryWindow('hour');
  });
  document.getElementById('history-res-select')?.addEventListener('change', (e) => {
    _historyResolution = Number(e.target.value) || 0;
    _applyHistoryResolutionAndRender();
  });
  document.getElementById('btn-export-csv')?.addEventListener('click', _exportHistoryCsv);
  document.getElementById('storage-quota-select')?.addEventListener('change', async (e) => {
    const bytes = Number(e.target.value);
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    _storageQuotaBytes = bytes;
    localStorage.setItem('gb_storage_quota_bytes', String(bytes));
    try {
      await fbService.saveStorageQuotaConfig(bytes);
      showToast(`Storage quota limit set to ${formatBytes(bytes)}.`, 'success');
    } catch (_) {
      showToast(`Local quota limit set to ${formatBytes(bytes)}.`, 'warning');
    }
    _refreshStorageCard();
  });
  document.getElementById('toggle-auto-compress')?.addEventListener('change', (e) => {
    _autoCompressEnabled = Boolean(e.target.checked);
    localStorage.setItem('gb_auto_compress', _autoCompressEnabled ? 'true' : 'false');
    showToast(_autoCompressEnabled ? 'Auto-compression enabled (>60 raw records).' : 'Auto-compression paused.', 'success');
  });
  document.getElementById('btn-compress-now')?.addEventListener('click', _runManualCompression);
  document.getElementById('btn-refresh-storage')?.addEventListener('click', _refreshStorageCard);

  // Analytics controls
  document.getElementById('analytics-window-select')?.addEventListener('change', (e) => {
    _analyticsWindow = e.target.value;
    _refreshAnalytics();
  });
  document.getElementById('btn-an-tab-slots')?.addEventListener('click', () => {
    _analyticsTableMode = 'slots';
    document.getElementById('btn-an-tab-slots')?.classList.add('active');
    document.getElementById('btn-an-tab-hourly')?.classList.remove('active');
    _refreshAnalytics();
  });
  document.getElementById('btn-an-tab-hourly')?.addEventListener('click', () => {
    _analyticsTableMode = 'hourly';
    document.getElementById('btn-an-tab-hourly')?.classList.add('active');
    document.getElementById('btn-an-tab-slots')?.classList.remove('active');
    _refreshAnalytics();
  });
  document.getElementById('btn-refresh-analytics')?.addEventListener('click', _refreshAnalytics);
  document.getElementById('btn-an-cal-prev')?.addEventListener('click', () => _shiftAnalyticsCalMonth(-1));
  document.getElementById('btn-an-cal-next')?.addEventListener('click', () => _shiftAnalyticsCalMonth(1));
  document.getElementById('btn-an-cal-today')?.addEventListener('click', () => {
    _analyticsCalDate = new Date();
    _analyticsSelectedDay = _todayYmd();
    _renderAnalyticsCalendar();
  });

  // Overview Location & Weather Strip + Dedicated Weather & Climate Section controls
  document.getElementById('btn-ov-open-weather')?.addEventListener('click', () => _showPage('weather'));
  document.getElementById('btn-ov-enable-gps')?.addEventListener('click', () => _refreshLocationAndWeather({ forceGpsPrompt: true }));
  document.getElementById('btn-wx-gps')?.addEventListener('click', () => _refreshLocationAndWeather({ forceGpsPrompt: true }));
  document.getElementById('btn-wx-refresh')?.addEventListener('click', () => _refreshLocationAndWeather({ forceGpsPrompt: false }));
  document.getElementById('btn-wx-city-go')?.addEventListener('click', _handleManualCitySearch);
  document.getElementById('wx-city-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      _handleManualCitySearch();
    }
  });
  document.getElementById('wx-months-select')?.addEventListener('change', (e) => {
    _weatherMonths = Number(e.target.value) || 6;
    _reloadWeatherBundleOnly();
  });
  document.getElementById('btn-wx-cal-prev')?.addEventListener('click', () => _shiftWeatherCalMonth(-1));
  document.getElementById('btn-wx-cal-next')?.addEventListener('click', () => _shiftWeatherCalMonth(1));
  document.querySelectorAll('#wx-map-card [data-map-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      _weatherMapType = btn.dataset.mapType || 'h';
      document.querySelectorAll('#wx-map-card [data-map-type]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mapType === _weatherMapType);
      });
      _renderWeatherMap();
    });
  });

  // Export Center handlers
  document.getElementById('btn-exp-all-csv')?.addEventListener('click', () => _exportAllSensors('csv'));
  document.getElementById('btn-exp-all-json')?.addEventListener('click', () => _exportAllSensors('json'));
  document.getElementById('btn-exp-single-csv')?.addEventListener('click', () => _exportSingleSensor('csv'));
  document.getElementById('btn-exp-single-json')?.addEventListener('click', () => _exportSingleSensor('json'));
  document.getElementById('btn-exp-range-csv')?.addEventListener('click', () => _exportDateRange('csv'));
  document.getElementById('btn-exp-range-json')?.addEventListener('click', () => _exportDateRange('json'));
  document.getElementById('btn-exp-wx-csv')?.addEventListener('click', () => _exportWeatherData('csv'));
  document.getElementById('btn-exp-wx-json')?.addEventListener('click', () => _exportWeatherData('json'));
  document.getElementById('btn-exp-cmp-csv')?.addEventListener('click', () => _exportComparisonGas('csv'));
  document.getElementById('btn-exp-cmp-json')?.addEventListener('click', () => _exportComparisonGas('json'));
  document.getElementById('btn-exp-users-csv')?.addEventListener('click', () => _exportAdminUsers('csv'));
  document.getElementById('btn-exp-users-json')?.addEventListener('click', () => _exportAdminUsers('json'));
  document.getElementById('btn-exp-system-json')?.addEventListener('click', () => _exportFullSystem('json'));
  document.getElementById('btn-exp-system-csv')?.addEventListener('click', () => _exportFullSystem('csv'));

  // Admin Requests & Users controls
  document.getElementById('btn-refresh-requests')?.addEventListener('click', _loadAdminRequests);
  document.getElementById('btn-refresh-users')?.addEventListener('click', _loadAdminUsers);

  // User Detail Modal
  document.getElementById('udm-close-btn')?.addEventListener('click', _closeUserDetailModal);
  document.getElementById('udm-enter-edit-btn')?.addEventListener('click', () => {
    document.getElementById('udm-view-mode')?.classList.add('hidden');
    document.getElementById('udm-edit-form')?.classList.remove('hidden');
  });
  document.getElementById('udm-cancel-edit-btn')?.addEventListener('click', () => {
    document.getElementById('udm-edit-form')?.classList.add('hidden');
    document.getElementById('udm-view-mode')?.classList.remove('hidden');
  });
  document.getElementById('udm-edit-form')?.addEventListener('submit', _saveAdminUserEdit);
  document.getElementById('user-detail-modal')?.addEventListener('click', (e) => {
    if (e.target === document.getElementById('user-detail-modal')) _closeUserDetailModal();
  });

  // Reset Password Modal
  document.getElementById('rpm-cancel')?.addEventListener('click', () => {
    document.getElementById('reset-pwd-modal')?.classList.add('hidden');
  });
  document.getElementById('rpm-form')?.addEventListener('submit', _submitAdminPasswordReset);

  // Profile Forms
  document.getElementById('profile-details-form')?.addEventListener('submit', _saveOwnProfile);
  document.getElementById('profile-password-form')?.addEventListener('submit', _changeOwnPassword);

  // Three existing Actuator Control Buttons
  document.getElementById('btn-stirrer')?.addEventListener('click', _handleStirrer);
  document.getElementById('btn-grinder')?.addEventListener('click', _handleGrinder);
  document.getElementById('btn-outlet')?.addEventListener('click', _handleOutletRequest);

  // Confirm modal
  document.getElementById('confirm-cancel')?.addEventListener('click', _closeConfirm);
  document.getElementById('confirm-modal')?.addEventListener('click', (e) => {
    if (e.target === document.getElementById('confirm-modal')) _closeConfirm();
  });
}

// ---- Sidebar ----
function _toggleSidebar() {
  document.getElementById('gb-sidebar')?.classList.toggle('open');
  document.getElementById('sidebar-overlay')?.classList.toggle('active');
}
function _closeSidebar() {
  document.getElementById('gb-sidebar')?.classList.remove('open');
  document.getElementById('sidebar-overlay')?.classList.remove('active');
}

// ---- Connection Mode Handlers ----
async function _doConnectFirebase() {
  _historyLoading = true;
  _renderHistoryTable();
  const res = await connMgr.connectFirebasePrimary();
  _historyLoading = false;
  if (res.ok) showToast('Switched to Wi-Fi + Firebase Cloud (Primary).', 'success');
  else showToast(res.error || 'Firebase connection failed.', 'error', 5000);
  _renderHistoryTable();
}

async function _doConnectPort() {
  const btnConnect = document.getElementById('btn-connect-port');
  if (btnConnect) btnConnect.disabled = true;
  try {
    const success = await connMgr.connectUsbBackup();
    if (success) showToast('ESP32 connected via USB Serial (Backup Mode)!', 'success');
    else showToast('Could not open Serial Port. Close Arduino Monitor & retry.', 'error');
  } catch (err) {
    showToast(err.message || 'Web Serial connection failed.', 'error', 5000);
  } finally {
    if (btnConnect) btnConnect.disabled = false;
  }
}

async function _doDisconnectPort() {
  await connMgr.disconnectUsbBackup();
  showToast('USB Serial disconnected.', 'warning');
}

async function _doRetryConnection() {
  const st = connMgr.getState();
  if (st.activeMode === 'serial') await _doConnectPort();
  else await _doConnectFirebase();
}

// ---- Connection State Rendering ----
function _onStateChange(st) {
  const badge = document.getElementById('conn-badge');
  const sideStatus = document.getElementById('sidebar-status');
  const sideIp = document.getElementById('sidebar-ip');
  const sumStatus = document.getElementById('sum-status');
  const sumStatusSub = document.getElementById('sum-status-sub');
  const topSubtitle = document.getElementById('topbar-subtitle');
  const btnConnectUsb = document.getElementById('btn-connect-port');
  const btnDisconnectUsb = document.getElementById('btn-disconnect');

  const ciMode = document.getElementById('ci-mode');
  const ciWifi = document.getElementById('ci-wifi');
  const ciFirebase = document.getElementById('ci-firebase');
  const ciEsp32 = document.getElementById('ci-esp32');
  const ciUsb = document.getElementById('ci-usb');
  const ciStatus = document.getElementById('ci-status');
  const ciCmd = document.getElementById('ci-cmd-status');
  const ciLast = document.getElementById('ci-last-update');
  const ciCount = document.getElementById('ci-packet-count');
  const intervalSelect = document.getElementById('upload-interval-select');

  if (ciMode) {
    ciMode.textContent = st.activeMode === 'firebase'
      ? 'Wi-Fi + Firebase Cloud (Primary)'
      : st.activeMode === 'serial'
        ? 'USB Serial (Backup 115200)'
        : 'Disconnected';
  }
  if (ciWifi) {
    if (st.wifiConnected === true) ciWifi.textContent = st.wifiRssi !== null ? `Wi-Fi Connected (${st.wifiRssi} dBm)` : 'Wi-Fi Connected';
    else if (st.wifiConnected === false) ciWifi.textContent = 'Wi-Fi Disconnected';
    else ciWifi.textContent = st.activeMode === 'serial' ? 'USB Mode Active' : 'Awaiting ESP32';
  }
  if (ciFirebase) {
    if (st.firebaseAuth === 'unconfigured') ciFirebase.textContent = 'Not Configured';
    else if (st.firebaseAuth === 'failed') ciFirebase.textContent = 'Firebase Authentication Failed';
    else if (st.firebaseAuth === 'authenticating') ciFirebase.textContent = 'Authenticating…';
    else if (st.firebaseConnected) ciFirebase.textContent = 'Firebase Connected';
    else ciFirebase.textContent = st.activeMode === 'serial' ? 'Paused (USB Active)' : 'Firebase Disconnected';
  }
  if (ciEsp32) ciEsp32.textContent = st.esp32Online ? 'ESP32 Online' : 'ESP32 Offline';
  if (ciUsb) ciUsb.textContent = st.usbConnected ? 'USB Connected' : 'USB Disconnected';
  if (ciStatus) {
    if (st.uploadStatus === 'uploading') ciStatus.textContent = 'Data Uploading';
    else if (st.uploadStatus === 'success') ciStatus.textContent = 'Data Upload Successful';
    else if (st.uploadStatus === 'error') ciStatus.textContent = 'Upload Error';
    else ciStatus.textContent = st.esp32Online ? 'Listening for Telemetry' : 'Idle';
  }
  if (ciCmd) {
    const map = {
      idle: 'Idle', pending: 'Command Pending', received: 'Command Received',
      executing: 'Command Executing', executed: 'Command Executed', failed: 'Command Failed',
    };
    ciCmd.textContent = map[st.commandStatus] || 'Idle';
  }
  if (ciLast) ciLast.textContent = st.lastDataTime ? formatTime(new Date(st.lastDataTime)) : '—';
  if (ciCount) ciCount.textContent = String(st.packetCount || 0);
  if (intervalSelect && st.uploadIntervalMs) {
    const val = String(st.uploadIntervalMs);
    if ([...intervalSelect.options].some((o) => o.value === val)) intervalSelect.value = val;
  }

  if (st.usbConnected) {
    btnConnectUsb?.classList.add('hidden');
    btnDisconnectUsb?.classList.remove('hidden');
  } else {
    btnConnectUsb?.classList.remove('hidden');
    btnDisconnectUsb?.classList.add('hidden');
  }

  if (st.activeMode === 'serial' && st.usbConnected) {
    if (badge) { badge.className = 'connection-status-badge connected'; badge.innerHTML = `${icons.connect} USB CONNECTED (BACKUP)`; }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connected"></span><span>ONLINE (USB)</span>`;
    if (sideIp) sideIp.textContent = 'USB SERIAL (115200)';
    if (topSubtitle) topSubtitle.textContent = 'Continuous Real-Time Biogas Monitoring (USB Serial Backup Mode)';
    if (sumStatus) { sumStatus.textContent = 'ONLINE'; sumStatus.className = 'summary-card__value green'; }
    if (sumStatusSub) sumStatusSub.textContent = 'USB Serial (115200)';
  } else if (st.activeMode === 'firebase' && st.firebaseConnected && st.esp32Online) {
    if (badge) { badge.className = 'connection-status-badge connected'; badge.innerHTML = `${icons.activity} FIREBASE + ESP32 ONLINE`; }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connected"></span><span>ONLINE (CLOUD)</span>`;
    if (sideIp) sideIp.textContent = st.wifiRssi !== null ? `WIFI (${st.wifiRssi} dBm)` : 'WIFI + FIREBASE';
    if (topSubtitle) topSubtitle.textContent = 'Continuous Real-Time Biogas Monitoring (Wi-Fi + Firebase Cloud Primary)';
    if (sumStatus) { sumStatus.textContent = 'ONLINE'; sumStatus.className = 'summary-card__value green'; }
    if (sumStatusSub) sumStatusSub.textContent = 'Wi-Fi + Firebase Cloud';
  } else if (st.activeMode === 'firebase' && st.firebaseConnected && !st.esp32Online) {
    if (badge) { badge.className = 'connection-status-badge connecting'; badge.innerHTML = `FIREBASE CONNECTED · ESP32 OFFLINE`; }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connecting"></span><span>ESP32 OFFLINE</span>`;
    if (sideIp) sideIp.textContent = 'FIREBASE READY';
    if (sumStatus) { sumStatus.textContent = 'OFFLINE'; sumStatus.className = 'summary-card__value red'; }
    if (sumStatusSub) sumStatusSub.textContent = 'Firebase connected • ESP32 offline';
  } else if (st.firebaseAuth === 'authenticating') {
    if (badge) { badge.className = 'connection-status-badge connecting'; badge.innerHTML = `<span class="loading-spinner"></span> CONNECTING FIREBASE…`; }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connecting"></span><span>CONNECTING</span>`;
    if (sumStatus) { sumStatus.textContent = 'CONNECTING'; sumStatus.className = 'summary-card__value yellow'; }
    if (sumStatusSub) sumStatusSub.textContent = 'Authenticating with Firebase…';
  } else {
    if (badge) { badge.className = 'connection-status-badge disconnected'; badge.innerHTML = st.firebaseAuth === 'failed' ? 'AUTH FAILED' : 'DISCONNECTED'; }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot disconnected"></span><span>DISCONNECTED</span>`;
    if (sideIp) sideIp.textContent = st.activeMode === 'firebase' ? 'FIREBASE OFFLINE' : 'DISCONNECTED';
    if (sumStatus) { sumStatus.textContent = 'OFFLINE'; sumStatus.className = 'summary-card__value red'; }
    if (sumStatusSub) sumStatusSub.textContent = st.lastError || 'Disconnected';
  }

  const errBox = document.getElementById('conn-error');
  const errMsg = document.getElementById('conn-error-msg');
  if (st.lastError && errBox && errMsg) {
    errMsg.textContent = st.lastError;
    errBox.classList.remove('hidden');
  } else if (errBox) {
    errBox.classList.add('hidden');
  }
}

// ---- Event-Driven Telemetry Handler ----
function _handleNewPacket(data) {
  sensorData = data;
  _updateUI(data, true);
  _renderOverviewWeatherStrip();
  _renderWeatherThermalComparison();
}

function _handleHistoryRecord(packet) {
  if (!packet || !packet.timestamp) return;
  const key = packet.recordId || String(packet.timestamp);
  if (_historyMap.has(key)) return;

  _historyMap.set(key, packet);
  if (_oldestLoadedTs === null || packet.timestamp < _oldestLoadedTs) {
    _oldestLoadedTs = packet.timestamp;
  }

  if (_historyWindow === 'live') {
    const fill = calcFillPercent(packet.distance, drumHeight);
    pushDataPoint(packet, fill);
    _historyLoading = false;
    _renderHistoryTable();
  }

  // Automatic background archival when raw buffer grows beyond 60 readings
  if (
    _autoCompressEnabled &&
    !_autoCompressBusy &&
    _historyMap.size >= 60 &&
    Date.now() - _lastAutoCompressMs > 60000 &&
    connMgr.getState().firebaseConnected
  ) {
    _autoCompressBusy = true;
    _lastAutoCompressMs = Date.now();
    fbService.compressAndArchiveRawHistory({ keepLatestCount: 30, pruneRaw: true })
      .then((res) => {
        if (res.prunedCount > 0) {
          _trimLocalHistoryMap(30);
          _refreshStorageCard();
        }
      })
      .catch(() => {})
      .finally(() => { _autoCompressBusy = false; });
  }
}

function _trimLocalHistoryMap(keepLatestCount = 30) {
  if (_historyMap.size <= keepLatestCount) return;
  const sorted = Array.from(_historyMap.values()).sort((a, b) => b.timestamp - a.timestamp);
  const keep = sorted.slice(0, keepLatestCount);
  _historyMap.clear();
  for (const r of keep) {
    _historyMap.set(r.recordId || String(r.timestamp), r);
  }
}

function _handleCommandProgress(info) {
  if (info.stage === 'executed' && info.actuators) {
    _syncControlState('stirrer', Boolean(info.actuators.stirrer));
    _syncControlState('grinder', Boolean(info.actuators.grinder));
    _syncValveState(Boolean(info.actuators.outlet));
  }
}

function _resolveWindowBounds(winName, hourInputVal = '') {
  const now = Date.now();
  switch (winName) {
    case '20m': return { startTs: now - 20 * 60 * 1000, endTs: now, label: 'Last 20 Minutes' };
    case '40m': return { startTs: now - 40 * 60 * 1000, endTs: now, label: 'Last 40 Minutes' };
    case 'hour': {
      if (hourInputVal) {
        const s = new Date(hourInputVal).getTime();
        if (Number.isFinite(s)) return { startTs: s, endTs: s + 3600 * 1000, label: `Hour of ${hourInputVal.replace('T', ' ')}` };
      }
      return { startTs: now - 3600 * 1000, endTs: now, label: 'Last 1 Hour (Hour-Wise)' };
    }
    case 'day': return { startTs: now - 24 * 3600 * 1000, endTs: now, label: 'Past 24 Hours (Day-Wise)' };
    case 'week': return { startTs: now - 7 * 24 * 3600 * 1000, endTs: now, label: 'Past 7 Days (Week-Wise)' };
    case 'month': return { startTs: now - 30 * 24 * 3600 * 1000, endTs: now, label: 'Past 30 Days (Month-Wise)' };
    default: return { startTs: 0, endTs: now, label: 'All Cached Readings' };
  }
}

// ---- Analytics Logic (Shared Hardware Data + Big Calendar) ----
function _todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function _refreshAnalytics() {
  const winSel = document.getElementById('analytics-window-select')?.value || _analyticsWindow || 'month';
  _analyticsWindow = winSel;
  let records = [];

  try {
    const bounds = _resolveWindowBounds(winSel);
    if (fbService.isFirebaseReady()) {
      records = winSel !== 'all'
        ? await fbService.fetchRangeHistory({ startTs: bounds.startTs, endTs: bounds.endTs, limit: 6000 })
        : await fbService.fetchHistoryPage({ limit: 500 });
    }
    if (records.length === 0 && _historyMap.size > 0) {
      records = Array.from(_historyMap.values());
      if (winSel !== 'all') {
        records = records.filter((r) => r.timestamp >= bounds.startTs && r.timestamp <= bounds.endTs);
      }
    }
  } catch (err) {
    showToast(`Analytics error: ${fbService.formatFirebaseError(err)}`, 'error');
  }

  _analyticsRecordsCache = records;
  const stats = computeAnalytics(records, drumHeight);
  const elTotal = document.getElementById('an-total');
  const elMeth = document.getElementById('an-methane');
  const elSlurry = document.getElementById('an-slurry');
  const elTemp = document.getElementById('an-temp');

  if (elTotal) elTotal.textContent = String(stats.total);
  if (elMeth) elMeth.textContent = stats.total ? `${stats.avgMethane} ADC` : '—';
  if (elSlurry) elSlurry.textContent = stats.total ? `${stats.avgSlurry}%` : '—';
  if (elTemp) elTemp.textContent = stats.total ? `${stats.avgSlurryTemp}°C` : '—';

  renderAnalyticsCharts(
    document.getElementById('analytics-bar-chart'),
    document.getElementById('analytics-pie-chart'),
    stats
  );

  _renderAnalyticsWeatherContext();
  _renderAnalyticsCalendar();

  const headRow = document.getElementById('analytics-table-head-row');
  const tbody = document.getElementById('analytics-day-tbody');
  if (headRow) {
    headRow.innerHTML = _analyticsTableMode === 'hourly'
      ? `<th>Hour Window</th><th>Samples</th><th>Avg Methane</th><th>Avg Slurry %</th><th>Avg Pressure</th><th>Avg Slurry Temp</th><th>Peak Methane</th>`
      : `<th>Date</th><th>Time Slot</th><th>Samples</th><th>Avg Methane</th><th>Avg Slurry %</th><th>Avg Pressure</th><th>Avg Slurry Temp</th>`;
  }
  if (tbody) {
    if (_analyticsTableMode === 'hourly') {
      const hRows = stats.hourlyRows || [];
      if (hRows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="history-empty">No hourly readings found in this time window.</td></tr>`;
      } else {
        tbody.innerHTML = hRows.map((row) => `
          <tr>
            <td class="mono">${_escapeHtml(row.hourKey || row.hour)}</td>
            <td>${row.count}</td>
            <td>${row.avgMethane} ADC</td>
            <td>${row.avgSlurry}%</td>
            <td>${row.avgPressure} hPa</td>
            <td>${row.avgTemp} °C</td>
            <td>${row.peakMethane ?? row.avgMethane} ADC</td>
          </tr>
        `).join('');
      }
    } else if (stats.daySlotRows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="history-empty">No recorded readings yet. Connect ESP32 to start recording.</td></tr>`;
    } else {
      tbody.innerHTML = stats.daySlotRows.map((row) => `
        <tr>
          <td class="mono">${_escapeHtml(row.day)}</td>
          <td>${_escapeHtml(row.slot)}</td>
          <td>${row.count}</td>
          <td>${row.avgMethane} ADC</td>
          <td>${row.avgSlurry}%</td>
          <td>${row.avgPressure} hPa</td>
          <td>${row.avgTemp} °C</td>
        </tr>
      `).join('');
    }
  }
}

function _shiftAnalyticsCalMonth(delta) {
  _analyticsCalDate = new Date(_analyticsCalDate.getFullYear(), _analyticsCalDate.getMonth() + delta, 1);
  _renderAnalyticsCalendar(true);
}

async function _selectAnalyticsDay(dateKey) {
  _analyticsSelectedDay = dateKey;
  // Fetch exact date from permanent archive if cache does not already include it
  const cachedByDay = summarizeRecordsByDate(_analyticsRecordsCache, drumHeight);
  if (!cachedByDay.has(dateKey) && fbService.isFirebaseReady()) {
    try {
      const startTs = new Date(`${dateKey}T00:00:00`).getTime();
      const endTs = new Date(`${dateKey}T23:59:59.999`).getTime();
      const dayRecords = await fbService.fetchRangeHistory({ startTs, endTs, limit: 2000 });
      if (dayRecords.length > 0) {
        const merged = new Map(_analyticsRecordsCache.map((r) => [r.timestamp, r]));
        dayRecords.forEach((r) => merged.set(r.timestamp, r));
        _analyticsRecordsCache = Array.from(merged.values());
      }
    } catch (_) {}
  }
  _renderAnalyticsCalendar(false);
}

function _renderAnalyticsCalendar(animateGrid = false) {
  const grid = document.getElementById('an-calendar-grid');
  const titleEl = document.getElementById('an-cal-title');
  const inspector = document.getElementById('an-day-inspector');
  if (!grid || !titleEl || !inspector) return;

  const year = _analyticsCalDate.getFullYear();
  const month = _analyticsCalDate.getMonth();
  titleEl.textContent = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  const byDay = summarizeRecordsByDate(_analyticsRecordsCache, drumHeight);
  const cells = buildMonthCalendarMatrix(year, month);
  const todayKey = _todayYmd();
  if (!_analyticsSelectedDay) {
    _analyticsSelectedDay = byDay.has(todayKey) ? todayKey : (Array.from(byDay.keys()).sort().pop() || todayKey);
  }

  if (animateGrid) {
    grid.classList.remove('cal-animate-in');
    void grid.offsetWidth;
    grid.classList.add('cal-animate-in');
  }

  grid.innerHTML = cells.map((c) => {
    const info = byDay.get(c.dateKey);
    const isSel = c.dateKey === _analyticsSelectedDay;
    const isToday = c.dateKey === todayKey;
    const hasData = Boolean(info);
    const heatCls = hasData ? (info.avgMethane >= 1500 ? 'heat-high' : 'heat-ok') : '';
    return `
      <button type="button"
        class="cal-cell ${c.isCurrentMonth ? '' : 'cal-cell--muted'} ${hasData ? 'has-data' : ''} ${heatCls} ${isSel ? 'selected' : ''} ${isToday ? 'today' : ''}"
        data-cal-date="${c.dateKey}">
        <div class="cal-cell__top">
          <span class="cal-cell__num">${c.dayNum}</span>
          ${info?.emergencyCount ? `<span class="cal-cell__em" title="${info.emergencyCount} emergency spike(s)">!</span>` : ''}
        </div>
        ${hasData
          ? `<div class="cal-cell__meta"><span>${info.count} pts</span><strong>${info.avgMethane}</strong></div>`
          : `<div class="cal-cell__empty">—</div>`}
      </button>
    `;
  }).join('');

  grid.querySelectorAll('.cal-cell[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => _selectAnalyticsDay(btn.dataset.calDate));
  });

  // Render Day Inspector side/below panel
  const sel = byDay.get(_analyticsSelectedDay);
  if (!sel) {
    inspector.innerHTML = `
      <div class="cal-inspector__card day-detail-pop">
        <div class="cal-inspector__header">
          <strong>${_escapeHtml(_analyticsSelectedDay)}</strong>
          <span class="role-pill user">NO READINGS</span>
        </div>
        <p class="cal-inspector__note">No ESP32 readings recorded on this date yet. Keep ESP32 online to log permanently to Firebase.</p>
      </div>
    `;
    return;
  }

  inspector.innerHTML = `
    <div class="cal-inspector__card day-detail-pop">
      <div class="cal-inspector__header">
        <div>
          <strong>${_escapeHtml(sel.dateKey)}</strong>
          <div class="panel-caption">${sel.count} readings (${sel.sampleRows} stored rows)</div>
        </div>
        <span class="role-pill admin">${sel.emergencyCount > 0 ? `${sel.emergencyCount} ALERT` : 'RECORDED'}</span>
      </div>
      <div class="cal-inspector__kpis">
        <div><span>Avg Methane</span><strong>${sel.avgMethane} ADC</strong></div>
        <div><span>Peak Methane</span><strong>${sel.peakMethane} ADC</strong></div>
        <div><span>Avg Slurry %</span><strong>${sel.avgSlurry}%</strong></div>
        <div><span>Slurry Temp</span><strong>${sel.avgSlurryTemp} °C</strong></div>
        <div><span>DHT11 Temp</span><strong>${sel.avgOutsideTemp} °C</strong></div>
        <div><span>Pressure</span><strong>${sel.avgPressure} hPa</strong></div>
      </div>
      <div class="cal-inspector__sub">Latest Readings on ${_escapeHtml(sel.dateKey)}</div>
      <div class="cal-inspector__list">
        ${sel.records.slice(0, 8).map((r) => `
          <div class="cal-inspector__row">
            <span class="mono">${formatTime(new Date(r.timestamp))}</span>
            <span>${Math.round(r.methane)} ADC</span>
            <span>${fmt(r.slurryTemp)}°C</span>
            <span>${fmt(calcFillPercent(r.distance, drumHeight))}%</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

// ---- Weather, Geolocation & Animated Climate Calendar ----
async function _initWeatherModule() {
  await _refreshLocationAndWeather({ preferCached: true, forceGpsPrompt: false });
}

async function _refreshLocationAndWeather({ preferCached = false, forceGpsPrompt = false } = {}) {
  _weatherLoading = true;
  _weatherError = '';
  _renderOverviewWeatherStrip();
  try {
    _weatherLoc = await detectDeviceLocation({ preferCached, forceGpsPrompt });
    _weatherBundle = await fetchWeatherBundle(_weatherLoc.lat, _weatherLoc.lon, _weatherMonths);
    if (_weatherBundle?.current?.todayKey) {
      const tk = _weatherBundle.current.todayKey;
      const [y, m] = tk.split('-').map(Number);
      _weatherCalDate = new Date(y, m - 1, 1);
      _weatherSelectedDay = tk;
    }
  } catch (err) {
    _weatherError = err?.message || 'Unable to fetch weather/location data.';
  } finally {
    _weatherLoading = false;
    _renderOverviewWeatherStrip();
    _renderAnalyticsWeatherContext();
    _renderWeatherSection();
  }
}

async function _reloadWeatherBundleOnly() {
  if (!_weatherLoc) {
    return _refreshLocationAndWeather({ preferCached: true });
  }
  _weatherLoading = true;
  try {
    _weatherBundle = await fetchWeatherBundle(_weatherLoc.lat, _weatherLoc.lon, _weatherMonths);
  } catch (err) {
    showToast(`Weather refresh failed: ${err.message}`, 'error');
  } finally {
    _weatherLoading = false;
    _renderAnalyticsWeatherContext();
    _renderWeatherSection();
  }
}

async function _handleManualCitySearch() {
  const input = document.getElementById('wx-city-input');
  const q = input?.value?.trim();
  if (!q) return;
  try {
    _weatherLoc = await searchCityLocation(q);
    _weatherBundle = await fetchWeatherBundle(_weatherLoc.lat, _weatherLoc.lon, _weatherMonths);
    if (_weatherBundle?.current?.todayKey) {
      const tk = _weatherBundle.current.todayKey;
      const [y, m] = tk.split('-').map(Number);
      _weatherCalDate = new Date(y, m - 1, 1);
      _weatherSelectedDay = tk;
    }
    showToast(`Weather location set to ${_weatherLoc.label}`, 'success');
    _renderOverviewWeatherStrip();
    _renderAnalyticsWeatherContext();
    _renderWeatherSection();
  } catch (err) {
    showToast(err.message || 'City search failed.', 'error');
  }
}

function _renderOverviewWeatherStrip() {
  const cityEl = document.getElementById('ov-wx-city');
  const srcEl = document.getElementById('ov-wx-source');
  const sumEl = document.getElementById('ov-wx-summary');
  const tempEl = document.getElementById('ov-wx-temp');
  const diffEl = document.getElementById('ov-wx-slurry-diff');
  if (!cityEl) return;

  if (_weatherLoading && !_weatherBundle) {
    cityEl.textContent = 'Detecting location & local climate…';
    return;
  }
  if (_weatherError && !_weatherLoc) {
    cityEl.textContent = 'Location permission needed';
    if (sumEl) sumEl.textContent = _weatherError;
    return;
  }

  const loc = _weatherLoc;
  const cur = _weatherBundle?.current;
  const cmp = compareThermalSensors({ localWeather: cur, sensorData });

  if (loc) {
    cityEl.textContent = loc.label;
    if (srcEl) {
      srcEl.textContent = loc.source === 'gps' ? 'EXACT GPS' : (loc.source === 'manual' ? 'MANUAL CITY' : 'IP LOCATION');
    }
  }
  if (cur && cur.tempC !== null) {
    if (tempEl) tempEl.textContent = `${cur.tempC}°C · ${cur.humidity ?? '--'}%`;
    if (sumEl) sumEl.textContent = `${cur.condition} • 6M Avg: ${_weatherBundle?.profile?.avgTemp6M ?? '--'}°C (${_weatherBundle?.profile?.verdict || ''})`;
  }
  if (diffEl) {
    if (cmp.slurryVsWeatherDiff !== null) {
      diffEl.textContent = `${cmp.slurryVsWeatherDiff > 0 ? '+' : ''}${cmp.slurryVsWeatherDiff}°C (${cmp.slurryT}°C core)`;
    } else if (cmp.dhtVsWeatherTempDiff !== null) {
      diffEl.textContent = `DHT11 Δ ${cmp.dhtVsWeatherTempDiff > 0 ? '+' : ''}${cmp.dhtVsWeatherTempDiff}°C`;
    } else {
      diffEl.textContent = 'Connect ESP32';
    }
  }
}

function _renderAnalyticsWeatherContext() {
  const locEl = document.getElementById('an-wx-loc');
  const m1El = document.getElementById('an-wx-1m');
  const m6El = document.getElementById('an-wx-6m');
  const vEl = document.getElementById('an-wx-verdict');
  if (!locEl) return;

  if (!_weatherLoc || !_weatherBundle) {
    locEl.textContent = _weatherError || 'Detecting location…';
    return;
  }
  locEl.textContent = _weatherLoc.label;
  const m1 = _weatherBundle.monthlySummary;
  const m6 = _weatherBundle.sixMonthSummary;
  if (m1El) m1El.textContent = m1?.avgTemp !== null ? `${m1.avgTemp}°C • ${m1.avgHumidity ?? '--'}% RH` : '—';
  if (m6El) m6El.textContent = m6?.avgTemp !== null ? `${m6.avgTemp}°C • ${m6.totalPrecipMm ?? 0} mm rain` : '—';
  if (vEl) vEl.textContent = `${_weatherBundle.profile?.efficiencyScore ?? '--'}% (${_weatherBundle.profile?.verdict || '—'})`;
}

function _renderWeatherThermalComparison() {
  const cur = _weatherBundle?.current || null;
  const cmp = compareThermalSensors({ localWeather: cur, sensorData });

  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setTxt('wx-local-temp', cmp.localT !== null ? `${cmp.localT} °C` : '-- °C');
  setTxt('wx-local-hum', cmp.localH !== null ? `${cmp.localH}%` : '--%');
  setTxt('wx-local-cond', cur?.condition || '—');
  setTxt('wx-local-coords', _weatherLoc ? `Lat: ${_weatherLoc.lat}, Lon: ${_weatherLoc.lon} (${_weatherLoc.source.toUpperCase()})` : 'Lat: —, Lon: —');

  setTxt('wx-dht-temp', cmp.dhtT !== null ? `${cmp.dhtT} °C` : '-- °C');
  setTxt('wx-dht-hum', cmp.dhtH !== null ? `${cmp.dhtH}%` : '--%');
  setTxt('wx-diff-dht-wx', cmp.dhtVsWeatherTempDiff !== null
    ? `${cmp.dhtVsWeatherTempDiff > 0 ? '+' : ''}${cmp.dhtVsWeatherTempDiff}°C${cmp.dhtVsWeatherHumDiff !== null ? ` / ${cmp.dhtVsWeatherHumDiff > 0 ? '+' : ''}${cmp.dhtVsWeatherHumDiff}% RH` : ''}`
    : 'Awaiting ESP32');

  setTxt('wx-slurry-temp', cmp.slurryT !== null ? `${cmp.slurryT} °C` : '-- °C');
  setTxt('wx-diff-slurry-dht', cmp.slurryVsDhtDiff !== null ? `${cmp.slurryVsDhtDiff > 0 ? '+' : ''}${cmp.slurryVsDhtDiff}°C` : '—');
  setTxt('wx-diff-slurry-wx', cmp.slurryVsWeatherDiff !== null ? `${cmp.slurryVsWeatherDiff > 0 ? '+' : ''}${cmp.slurryVsWeatherDiff}°C` : '—');

  const stBadge = document.getElementById('wx-compare-status');
  if (stBadge) {
    stBadge.textContent = cmp.statusLabel;
    stBadge.className = `sensor-card__status-badge ${cmp.statusCls}`;
  }
  const recList = document.getElementById('wx-recommendations-list');
  if (recList) {
    recList.innerHTML = cmp.recommendations.length
      ? cmp.recommendations.map((t) => `<li>${_escapeHtml(t)}</li>`).join('')
      : `<li>Connect ESP32 sensors to compare DHT11 &amp; DS18B20 against local weather thresholds.</li>`;
  }
}

function _renderWeatherMap() {
  const wrap = document.getElementById('wx-map-frame-wrap');
  const labelEl = document.getElementById('wx-map-label');
  const extLink = document.getElementById('wx-map-ext-link');
  if (!wrap) return;

  if (!_weatherLoc || !Number.isFinite(_weatherLoc.lat) || !Number.isFinite(_weatherLoc.lon)) {
    wrap.innerHTML = `<div class="wx-map-placeholder">Detect GPS or enter a city above to render the exact Satellite &amp; Road map view.</div>`;
    return;
  }

  const { lat, lon, label, accuracyM, source } = _weatherLoc;
  if (labelEl) {
    const accTxt = accuracyM ? ` (±${accuracyM}m)` : '';
    labelEl.textContent = `${label} — ${lat}, ${lon}${accTxt} [${source.toUpperCase()}]`;
  }
  if (extLink) {
    extLink.href = `https://www.google.com/maps/@${lat},${lon},17z/data=!3m1!1e3`;
  }

  const srcUrl = `https://maps.google.com/maps?q=${encodeURIComponent(`${lat},${lon}`)}&t=${encodeURIComponent(_weatherMapType)}&z=16&ie=UTF8&iwloc=&output=embed`;
  const existing = wrap.querySelector('iframe');
  if (existing && existing.getAttribute('src') === srcUrl) return;

  wrap.innerHTML = `<iframe class="wx-map-iframe" title="GOBARdhan Digester Site Satellite Map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="${srcUrl}"></iframe>`;
}

function _renderWeatherSection() {
  _renderWeatherThermalComparison();
  _renderWeatherMap();

  const capEl = document.getElementById('wx-location-caption');
  if (capEl && _weatherLoc) {
    capEl.textContent = `${_weatherLoc.label} (${_weatherLoc.lat}, ${_weatherLoc.lon}) • Source: ${_weatherLoc.source.toUpperCase()} • Showing past ${_weatherMonths} month(s)`;
  } else if (capEl && _weatherError) {
    capEl.textContent = _weatherError;
  }

  const prof = _weatherBundle?.profile;
  if (prof) {
    const vBadge = document.getElementById('wx-verdict-badge');
    if (vBadge) {
      vBadge.textContent = `${prof.efficiencyScore}% SUITABILITY`;
      vBadge.className = `sensor-card__status-badge ${prof.verdictLevel}`;
    }
    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('wx-profile-zone', prof.climateZone);
    setTxt('wx-profile-soil', prof.soilThermalType);
    setTxt('wx-profile-6m', `${prof.avgTemp6M ?? '--'}°C avg • ${prof.avgHumidity6M ?? '--'}% RH • ${prof.totalPrecip6M ?? 0} mm rain${prof.avgSoilTemp6M !== null ? ` • Soil ${prof.avgSoilTemp6M}°C` : ''}`);
    setTxt('wx-profile-score', `${prof.efficiencyScore}/100`);
    setTxt('wx-conclusion-verdict', prof.verdict);
    const stepsEl = document.getElementById('wx-conclusion-steps');
    if (stepsEl) {
      stepsEl.innerHTML = prof.actionSteps.map((s) => `<li>${_escapeHtml(s)}</li>`).join('');
    }
  }

  // Weekly Climate Table
  const wBody = document.getElementById('wx-weekly-tbody');
  if (wBody && _weatherBundle?.weekly) {
    const weeks = _weatherBundle.weekly;
    if (weeks.length === 0) {
      wBody.innerHTML = `<tr><td colspan="7" class="history-empty">No weekly weather data loaded.</td></tr>`;
    } else {
      wBody.innerHTML = weeks.map((w) => `
        <tr>
          <td class="mono">${_escapeHtml(w.weekLabel)}</td>
          <td><strong>${w.avgTemp} °C</strong></td>
          <td class="mono">${w.minTemp}° / ${w.maxTemp}°</td>
          <td>${w.avgHumidity !== null ? `${w.avgHumidity}%` : '—'}</td>
          <td>${w.totalPrecipMm} mm</td>
          <td>${w.avgSoilTemp !== null ? `${w.avgSoilTemp} °C` : '—'}</td>
          <td><span class="sensor-card__status-badge ${w.ratingCls}">${_escapeHtml(w.rating)}</span></td>
        </tr>
      `).join('');
    }
  }

  _renderWeatherCalendar(true);
}

function _shiftWeatherCalMonth(delta) {
  _weatherCalDate = new Date(_weatherCalDate.getFullYear(), _weatherCalDate.getMonth() + delta, 1);
  _renderWeatherCalendar(true);
}

function _renderWeatherCalendar(animateGrid = false) {
  const grid = document.getElementById('wx-calendar-grid');
  const titleEl = document.getElementById('wx-cal-title');
  const inspector = document.getElementById('wx-day-inspector');
  if (!grid || !titleEl || !inspector) return;

  const year = _weatherCalDate.getFullYear();
  const month = _weatherCalDate.getMonth();
  titleEl.textContent = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  const wxByDate = new Map((_weatherBundle?.daily || []).map((d) => [d.date, d]));
  const hwSource = _analyticsRecordsCache.length ? _analyticsRecordsCache : Array.from(_historyMap.values());
  const hwByDate = summarizeRecordsByDate(hwSource, drumHeight);

  if (animateGrid) {
    grid.classList.remove('cal-animate-in');
    void grid.offsetWidth;
    grid.classList.add('cal-animate-in');
  }

  const cells = buildMonthCalendarMatrix(year, month);
  grid.innerHTML = cells.map((c) => {
    const w = wxByDate.get(c.dateKey);
    const hw = hwByDate.get(c.dateKey);
    const isSel = c.dateKey === _weatherSelectedDay;
    const warmCls = w ? (w.tempMean >= 30 ? 'wx-warm' : (w.tempMean < 21 ? 'wx-cool' : 'wx-mild')) : '';
    return `
      <button type="button"
        class="cal-cell wx-cal-cell ${c.isCurrentMonth ? '' : 'cal-cell--muted'} ${w ? 'has-data' : ''} ${warmCls} ${isSel ? 'selected' : ''}"
        data-wx-date="${c.dateKey}">
        <div class="cal-cell__top">
          <span class="cal-cell__num">${c.dayNum}</span>
          ${hw ? `<span class="cal-cell__hw-dot" title="ESP32 readings recorded on this date"></span>` : ''}
        </div>
        ${w
          ? `<div class="cal-cell__meta"><span>${w.tempMin}°/${w.tempMax}°</span><strong>${w.tempMean}°C</strong></div>`
          : `<div class="cal-cell__empty">—</div>`}
      </button>
    `;
  }).join('');

  grid.querySelectorAll('.cal-cell[data-wx-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      _weatherSelectedDay = btn.dataset.wxDate;
      _renderWeatherCalendar(false);
    });
  });

  const wSel = wxByDate.get(_weatherSelectedDay);
  const hwSel = hwByDate.get(_weatherSelectedDay);
  if (!wSel) {
    inspector.innerHTML = `
      <div class="cal-inspector__card day-detail-pop">
        <div class="cal-inspector__header">
          <strong>${_escapeHtml(_weatherSelectedDay || 'Select a Day')}</strong>
          <span class="role-pill user">OUT OF WINDOW</span>
        </div>
        <p class="cal-inspector__note">This calendar date is outside the loaded ${_weatherMonths}-month historical weather window. Switch to Past 6 Months or navigate months to inspect loaded dates.</p>
      </div>
    `;
    return;
  }

  const cmpDelta = (hwSel && wSel) ? +(hwSel.avgOutsideTemp - wSel.tempMean).toFixed(1) : null;
  const slurrySuitability = wSel.tempMean >= 27 ? 'Optimal Ambient Warmth' : (wSel.tempMean >= 21 ? 'Moderate — Night Insulation Advised' : 'Cold Day — Slurry Heating/Insulation Needed');

  inspector.innerHTML = `
    <div class="cal-inspector__card day-detail-pop">
      <div class="cal-inspector__header">
        <div>
          <strong>${_escapeHtml(wSel.date)}</strong>
          <div class="panel-caption">${_escapeHtml(wSel.condition)} • ${_escapeHtml(slurrySuitability)}</div>
        </div>
        <span class="role-pill admin">${wSel.tempMean} °C AVG</span>
      </div>
      <div class="cal-inspector__kpis">
        <div><span>Min / Max Temp</span><strong>${wSel.tempMin}° / ${wSel.tempMax}°C</strong></div>
        <div><span>Humidity</span><strong>${wSel.humidity !== null ? `${wSel.humidity}%` : '—'}</strong></div>
        <div><span>Rainfall</span><strong>${wSel.precipMm} mm</strong></div>
        <div><span>Soil Temp (0-7cm)</span><strong>${wSel.soilTempC !== null ? `${wSel.soilTempC} °C` : 'Est. ~' + wSel.tempMean + '°C'}</strong></div>
      </div>
      ${hwSel ? `
        <div class="cal-inspector__sub">ESP32 Readings Recorded This Day (${hwSel.count} pts)</div>
        <div class="cal-inspector__kpis">
          <div><span>DS18B20 Slurry Avg</span><strong>${hwSel.avgSlurryTemp} °C</strong></div>
          <div><span>DHT11 Outside Avg</span><strong>${hwSel.avgOutsideTemp} °C</strong></div>
          <div><span>DHT11 vs Weather Δ</span><strong>${cmpDelta !== null ? `${cmpDelta > 0 ? '+' : ''}${cmpDelta}°C` : '—'}</strong></div>
          <div><span>Avg Methane</span><strong>${hwSel.avgMethane} ADC</strong></div>
        </div>
      ` : `<div class="cal-inspector__note" style="margin-top:10px;">No ESP32 telemetry recorded in archive on this date — weather suitability analysis shown above.</div>`}
    </div>
  `;
}

// ---- Export Center Logic ----
function _initExportSectionDefaults() {
  const fromEl = document.getElementById('exp-date-from');
  const toEl = document.getElementById('exp-date-to');
  if (toEl && !toEl.value) {
    toEl.value = _todayYmd();
  }
  if (fromEl && !fromEl.value) {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    fromEl.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const wxMeta = document.getElementById('exp-wx-meta');
  if (wxMeta) {
    if (_weatherLoc && _weatherBundle?.daily?.length) {
      wxMeta.textContent = `${_weatherLoc.label} • ${_weatherBundle.daily.length} day(s) cached`;
    } else {
      wxMeta.textContent = 'Will auto-detect location & weather if not loaded yet';
    }
  }
  const uMeta = document.getElementById('exp-admin-users-meta');
  if (uMeta && _cachedUsers.length > 0) {
    uMeta.textContent = `${_cachedUsers.length} registered user(s), ${_cachedRequests.length} pending request(s)`;
  }
}

async function _loadTelemetryForExportScope(scope = 'all', customBounds = null) {
  let records = [];
  if (customBounds) {
    if (fbService.isFirebaseReady()) {
      records = await fbService.fetchRangeHistory({
        startTs: customBounds.startTs,
        endTs: customBounds.endTs,
        limit: 10000,
      });
    } else {
      records = Array.from(_historyMap.values()).filter(
        (r) => r.timestamp >= customBounds.startTs && r.timestamp <= customBounds.endTs
      );
    }
  } else if (scope === 'all') {
    if (fbService.isFirebaseReady()) {
      records = await fbService.fetchAllPermanentHistory();
    } else {
      records = Array.from(_historyMap.values());
    }
  } else {
    const bounds = _resolveWindowBounds(scope);
    if (fbService.isFirebaseReady()) {
      records = await fbService.fetchRangeHistory({ startTs: bounds.startTs, endTs: bounds.endTs, limit: 10000 });
    } else {
      records = Array.from(_historyMap.values()).filter(
        (r) => r.timestamp >= bounds.startTs && r.timestamp <= bounds.endTs
      );
    }
  }

  // Merge any in-memory serial/live readings not yet persisted
  if (_historyMap.size > 0 && !customBounds) {
    const byTs = new Map(records.map((r) => [r.timestamp, r]));
    const bounds = scope === 'all' ? null : _resolveWindowBounds(scope);
    for (const r of _historyMap.values()) {
      if (!bounds || (r.timestamp >= bounds.startTs && r.timestamp <= bounds.endTs)) {
        if (!byTs.has(r.timestamp)) byTs.set(r.timestamp, r);
      }
    }
    records = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
  }
  return records;
}

async function _withExportBtnBusy(btnId, fn) {
  const btn = document.getElementById(btnId);
  if (btn) btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    showToast(`Export error: ${err?.message || err}`, 'error', 4500);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function _exportAllSensors(format) {
  const btnId = format === 'json' ? 'btn-exp-all-json' : 'btn-exp-all-csv';
  await _withExportBtnBusy(btnId, async () => {
    const scope = document.getElementById('exp-all-scope')?.value || 'all';
    const records = await _loadTelemetryForExportScope(scope);
    if (!records.length) {
      showToast('No sensor readings available in that range.', 'warning');
      return;
    }
    const stamp = _todayYmd();
    if (format === 'json') {
      downloadBlobFile(
        JSON.stringify({ exportedAt: new Date().toISOString(), scope, totalRows: records.length, records }, null, 2),
        `gobardhan_sensors_${scope}_${stamp}.json`,
        'application/json;charset=utf-8'
      );
    } else {
      const { headers, rows } = buildAllSensorTable(records, drumHeight);
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_sensors_${scope}_${stamp}.csv`);
    }
    showToast(`Exported ${records.length} sensor reading(s) (${format.toUpperCase()}).`, 'success');
  });
}

async function _exportSingleSensor(format) {
  const btnId = format === 'json' ? 'btn-exp-single-json' : 'btn-exp-single-csv';
  await _withExportBtnBusy(btnId, async () => {
    const sensorKey = document.getElementById('exp-single-sensor')?.value || 'methane';
    const scope = document.getElementById('exp-single-scope')?.value || 'all';
    const records = await _loadTelemetryForExportScope(scope);
    if (!records.length) {
      showToast('No readings found for that sensor/range.', 'warning');
      return;
    }
    const { title, headers, rows } = buildSingleSensorTable(records, sensorKey, drumHeight);
    const stamp = _todayYmd();
    if (format === 'json') {
      const objects = rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
      downloadBlobFile(
        JSON.stringify({ exportedAt: new Date().toISOString(), sensor: title, totalRows: rows.length, readings: objects }, null, 2),
        `gobardhan_${sensorKey}_${scope}_${stamp}.json`,
        'application/json;charset=utf-8'
      );
    } else {
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_${sensorKey}_${scope}_${stamp}.csv`);
    }
    showToast(`Downloaded ${title} (${rows.length} rows).`, 'success');
  });
}

async function _exportDateRange(format) {
  const btnId = format === 'json' ? 'btn-exp-range-json' : 'btn-exp-range-csv';
  await _withExportBtnBusy(btnId, async () => {
    const fromVal = document.getElementById('exp-date-from')?.value;
    const toVal = document.getElementById('exp-date-to')?.value;
    if (!fromVal || !toVal) {
      showToast('Select both From and To dates.', 'warning');
      return;
    }
    const startTs = new Date(`${fromVal}T00:00:00`).getTime();
    const endTs = new Date(`${toVal}T23:59:59.999`).getTime();
    if (endTs < startTs) {
      showToast('End date must be on or after Start date.', 'error');
      return;
    }
    const records = await _loadTelemetryForExportScope('custom', { startTs, endTs });
    if (!records.length) {
      showToast(`No readings found between ${fromVal} and ${toVal}.`, 'warning');
      return;
    }
    if (format === 'json') {
      downloadBlobFile(
        JSON.stringify({ exportedAt: new Date().toISOString(), from: fromVal, to: toVal, totalRows: records.length, records }, null, 2),
        `gobardhan_${fromVal}_to_${toVal}.json`,
        'application/json;charset=utf-8'
      );
    } else {
      const { headers, rows } = buildAllSensorTable(records, drumHeight);
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_${fromVal}_to_${toVal}.csv`);
    }
    showToast(`Exported ${records.length} reading(s) from ${fromVal} to ${toVal}.`, 'success');
  });
}

async function _exportWeatherData(format) {
  const btnId = format === 'json' ? 'btn-exp-wx-json' : 'btn-exp-wx-csv';
  await _withExportBtnBusy(btnId, async () => {
    if (!_weatherLoc || !_weatherBundle) {
      await _refreshLocationAndWeather({ preferCached: true, forceGpsPrompt: false });
    }
    if (!_weatherBundle) {
      showToast('Weather data unavailable. Check location access or internet connection.', 'error');
      return;
    }
    const stamp = _todayYmd();
    if (format === 'json') {
      downloadBlobFile(
        JSON.stringify({
          exportedAt: new Date().toISOString(),
          location: _weatherLoc,
          currentWeather: _weatherBundle.current,
          climateAndSoilConclusion: _weatherBundle.profile,
          monthlySummary: _weatherBundle.monthlySummary,
          sixMonthSummary: _weatherBundle.sixMonthSummary,
          weeklyAverages: _weatherBundle.weekly,
          dailyHistory: _weatherBundle.daily,
        }, null, 2),
        `gobardhan_weather_climate_${stamp}.json`,
        'application/json;charset=utf-8'
      );
    } else {
      const { headers, rows } = buildWeatherHistoryTable(_weatherLoc, _weatherBundle);
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_weather_history_${stamp}.csv`);
    }
    showToast('Downloaded location & weather climate dataset.', 'success');
  });
}

async function _exportComparisonGas(format) {
  const btnId = format === 'json' ? 'btn-exp-cmp-json' : 'btn-exp-cmp-csv';
  await _withExportBtnBusy(btnId, async () => {
    if (!_weatherLoc || !_weatherBundle) {
      await _refreshLocationAndWeather({ preferCached: true, forceGpsPrompt: false }).catch(() => {});
    }
    const scope = document.getElementById('exp-cmp-scope')?.value || 'all';
    const records = await _loadTelemetryForExportScope(scope);
    if (!records.length && sensorData) records.push(sensorData);
    if (!records.length) {
      showToast('No sensor readings available for thermal & gas estimate export.', 'warning');
      return;
    }
    const { headers, rows } = buildComparisonAndGasEstimateTable(records, _weatherLoc, _weatherBundle);
    const stamp = _todayYmd();
    if (format === 'json') {
      const objects = rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
      downloadBlobFile(
        JSON.stringify({
          exportedAt: new Date().toISOString(),
          location: _weatherLoc,
          liveComparisonSummary: compareThermalSensors({ localWeather: _weatherBundle?.current, sensorData }),
          totalRows: objects.length,
          entries: objects,
        }, null, 2),
        `gobardhan_comparison_gas_estimate_${stamp}.json`,
        'application/json;charset=utf-8'
      );
    } else {
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_comparison_gas_estimate_${stamp}.csv`);
    }
    showToast(`Exported Thermal Comparison & Gas Estimate (${rows.length} rows).`, 'success');
  });
}

async function _exportAdminUsers(format) {
  if (!auth.isAdmin()) {
    showToast('Admin access required for user directory export.', 'error');
    return;
  }
  const btnId = format === 'json' ? 'btn-exp-users-json' : 'btn-exp-users-csv';
  await _withExportBtnBusy(btnId, async () => {
    const [users, requests] = await Promise.all([
      auth.getAllUsers(),
      auth.getPendingRequests(),
    ]);
    const { headers, rows, safeUsers } = buildUsersTable(users);
    const stamp = _todayYmd();
    if (format === 'json') {
      const safeRequests = requests.map((r) => ({
        requestId: r.requestId,
        name: r.name,
        regNo: r.regNo,
        username: r.username,
        email: r.email,
        requestedAt: r.createdAt ? new Date(r.createdAt).toISOString() : '',
      }));
      downloadBlobFile(
        JSON.stringify({
          exportedAt: new Date().toISOString(),
          totalRegisteredUsers: safeUsers.length,
          totalPendingRequests: safeRequests.length,
          users: safeUsers,
          pendingRequests: safeRequests,
        }, null, 2),
        `gobardhan_users_directory_${stamp}.json`,
        'application/json;charset=utf-8'
      );
    } else {
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_users_${stamp}.csv`);
    }
    showToast(`Exported ${safeUsers.length} registered user(s).`, 'success');
  });
}

async function _exportFullSystem(format) {
  if (!auth.isAdmin()) {
    showToast('Admin access required for full system backup.', 'error');
    return;
  }
  const btnId = format === 'csv' ? 'btn-exp-system-csv' : 'btn-exp-system-json';
  await _withExportBtnBusy(btnId, async () => {
    if (!_weatherLoc || !_weatherBundle) {
      await _refreshLocationAndWeather({ preferCached: true, forceGpsPrompt: false }).catch(() => {});
    }
    const [allReadings, deviceTree, users, requests, storageStats] = await Promise.all([
      _loadTelemetryForExportScope('all'),
      fbService.isFirebaseReady() ? fbService.fetchFullDeviceBackup().catch(() => null) : Promise.resolve(null),
      auth.getAllUsers().catch(() => []),
      auth.getPendingRequests().catch(() => []),
      fbService.isFirebaseReady() ? fbService.computeLiveFirebaseStorageStats(_storageQuotaBytes).catch(() => null) : Promise.resolve(null),
    ]);

    const stamp = _todayYmd();
    if (format === 'csv') {
      const { headers, rows } = buildComparisonAndGasEstimateTable(allReadings, _weatherLoc, _weatherBundle);
      downloadBlobFile(rowsToCsv(headers, rows), `gobardhan_master_system_telemetry_${stamp}.csv`);
      showToast(`Downloaded Master Telemetry CSV (${rows.length} rows).`, 'success');
      return;
    }

    const session = auth.getSession();
    const safeUsers = sanitizeUsersForExport(users);
    const fullBackup = {
      system: 'GOBARdhan Smart IoT Monitoring Platform',
      exportedAt: new Date().toISOString(),
      exportedBy: session ? { username: session.username, email: session.email, role: session.role } : null,
      summary: {
        totalTelemetryRecords: allReadings.length,
        totalRegisteredUsers: safeUsers.length,
        pendingSignupRequests: requests.length,
        weatherHistoryDays: _weatherBundle?.daily?.length || 0,
        location: _weatherLoc?.label || 'Unavailable',
      },
      storageQuotaStats: storageStats,
      usersDirectory: safeUsers,
      pendingRequests: requests.map((r) => ({
        requestId: r.requestId,
        name: r.name,
        regNo: r.regNo,
        username: r.username,
        email: r.email,
        requestedAt: r.createdAt ? new Date(r.createdAt).toISOString() : '',
      })),
      weatherAndLocation: {
        location: _weatherLoc,
        currentWeather: _weatherBundle?.current || null,
        climateAndSoilConclusion: _weatherBundle?.profile || null,
        weeklyAverages: _weatherBundle?.weekly || [],
        dailyHistory: _weatherBundle?.daily || [],
      },
      thermalComparisonAndGasEstimate: buildComparisonAndGasEstimateTable(allReadings, _weatherLoc, _weatherBundle),
      normalizedTelemetryHistory: allReadings,
      rawFirebaseDeviceBackup: deviceTree,
    };

    downloadBlobFile(
      JSON.stringify(fullBackup, null, 2),
      `gobardhan_FULL_SYSTEM_BACKUP_${stamp}.json`,
      'application/json;charset=utf-8'
    );
    showToast('Downloaded complete GOBARdhan System Backup JSON!', 'success', 4500);
  });
}

// ---- Admin: Requests Corner ----
async function _loadAdminRequests() {
  const tbody = document.getElementById('requests-tbody');
  const badge = document.getElementById('req-badge-count');
  if (!tbody) return;

  try {
    _cachedRequests = await auth.getPendingRequests();
    if (badge) {
      badge.textContent = String(_cachedRequests.length);
      badge.classList.toggle('hidden', _cachedRequests.length === 0);
    }

    if (_cachedRequests.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="history-empty">No pending sign-up requests.</td></tr>`;
      return;
    }

    tbody.innerHTML = _cachedRequests.map((r) => `
      <tr>
        <td>${_escapeHtml(r.name)}</td>
        <td class="mono">${_escapeHtml(r.regNo)}</td>
        <td class="mono">${_escapeHtml(r.username)}</td>
        <td class="mono">${_escapeHtml(r.email)}</td>
        <td class="mono">${formatDateTime(new Date(r.createdAt || Date.now()))}</td>
        <td>
          <div class="table-actions">
            <button class="btn-history btn-approve-req" data-req-id="${_escapeHtml(r.requestId)}">Approve</button>
            <button class="btn-history btn-history--danger btn-reject-req" data-req-id="${_escapeHtml(r.requestId)}">Decline</button>
          </div>
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.btn-approve-req').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const created = await auth.approveSignupRequest(btn.dataset.reqId);
          showToast(`Approved @${created.username}!`, 'success');
          await Promise.all([_loadAdminRequests(), _loadAdminUsers()]);
        } catch (err) {
          showToast(`Approve failed: ${err.message}`, 'error');
          btn.disabled = false;
        }
      });
    });

    tbody.querySelectorAll('.btn-reject-req').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await auth.rejectSignupRequest(btn.dataset.reqId);
          showToast('Request declined.', 'warning');
          await _loadAdminRequests();
        } catch (err) {
          showToast(`Decline failed: ${err.message}`, 'error');
          btn.disabled = false;
        }
      });
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="history-empty">${_escapeHtml(fbService.formatFirebaseError(err))}</td></tr>`;
  }
}

// ---- Admin: Users Corner ----
async function _loadAdminUsers() {
  const tbody = document.getElementById('users-tbody');
  if (!tbody) return;

  try {
    _cachedUsers = await auth.getAllUsers();

    if (_cachedUsers.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="history-empty">No registered users yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = _cachedUsers.map((u) => {
      const isPerm = u.username === auth.ADMIN_USERNAME || u.role === 'admin' || u.permanent;
      return `
        <tr>
          <td>${_escapeHtml(u.name || u.username)}</td>
          <td class="mono">${_escapeHtml(u.regNo || '—')}</td>
          <td class="mono">${_escapeHtml(u.username)}</td>
          <td class="mono">${_escapeHtml(u.email)}</td>
          <td><span class="role-pill ${isPerm ? 'admin' : 'user'}">${isPerm ? 'PERMANENT ADMIN' : 'USER'}</span></td>
          <td>
            <div class="table-actions">
              <button class="btn-history btn-history--ghost btn-view-user" data-username="${_escapeHtml(u.username)}">View</button>
              <button class="btn-history btn-reset-user" data-username="${_escapeHtml(u.username)}">Reset Pwd</button>
              ${isPerm ? '' : `<button class="btn-history btn-history--danger btn-del-user" data-username="${_escapeHtml(u.username)}">Delete</button>`}
            </div>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('.btn-view-user').forEach((btn) => {
      btn.addEventListener('click', () => _openUserDetailModal(btn.dataset.username));
    });
    tbody.querySelectorAll('.btn-reset-user').forEach((btn) => {
      btn.addEventListener('click', () => _openResetPwdModal(btn.dataset.username));
    });
    tbody.querySelectorAll('.btn-del-user').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uname = btn.dataset.username;
        if (!window.confirm(`Delete user "@${uname}"? This removes their login access.`)) return;
        try {
          await auth.deleteUser(uname);
          showToast(`Deleted user @${uname}.`, 'warning');
          await _loadAdminUsers();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="history-empty">${_escapeHtml(fbService.formatFirebaseError(err))}</td></tr>`;
  }
}

function _openUserDetailModal(username) {
  const user = _cachedUsers.find((u) => u.username === username);
  if (!user) return;
  _activeModalUser = user;

  document.getElementById('udm-title').textContent = user.name || user.username;
  document.getElementById('udm-subtitle').textContent = `@${user.username} • ${user.role === 'admin' ? 'Permanent Admin' : 'User'}`;
  document.getElementById('udm-v-name').textContent = user.name || '—';
  document.getElementById('udm-v-regno').textContent = user.regNo || '—';
  document.getElementById('udm-v-username').textContent = user.username;
  document.getElementById('udm-v-email').textContent = user.email;
  document.getElementById('udm-v-role').textContent = user.role === 'admin' ? 'Permanent Admin' : 'User';
  document.getElementById('udm-v-created').textContent = user.createdAt ? formatDateTime(new Date(user.createdAt)) : '—';

  document.getElementById('udm-e-username').value = user.username;
  document.getElementById('udm-e-email').value = user.email;
  document.getElementById('udm-e-name').value = user.name || '';
  document.getElementById('udm-e-regno').value = user.regNo || '';

  document.getElementById('udm-view-mode')?.classList.remove('hidden');
  document.getElementById('udm-edit-form')?.classList.add('hidden');
  document.getElementById('user-detail-modal')?.classList.remove('hidden');
}

function _closeUserDetailModal() {
  document.getElementById('user-detail-modal')?.classList.add('hidden');
  _activeModalUser = null;
}

async function _saveAdminUserEdit(e) {
  e.preventDefault();
  if (!_activeModalUser) return;
  const name = document.getElementById('udm-e-name')?.value;
  const regNo = document.getElementById('udm-e-regno')?.value;
  try {
    const updated = await auth.updateUserDetails(_activeModalUser.username, { name, regNo });
    showToast(`Updated details for @${updated.username}.`, 'success');
    _closeUserDetailModal();
    await _loadAdminUsers();
    if (auth.getSession()?.username === updated.username) {
      document.getElementById('sidebar-user-name').textContent = updated.name;
      document.getElementById('prof-name').value = updated.name;
      document.getElementById('prof-regno').value = updated.regNo;
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

let _resetTargetUsername = null;
function _openResetPwdModal(username) {
  _resetTargetUsername = username;
  document.getElementById('rpm-subtitle').textContent = `Resetting password for @${username}`;
  document.getElementById('rpm-new-pwd').value = '';
  document.getElementById('reset-pwd-modal')?.classList.remove('hidden');
}

async function _submitAdminPasswordReset(e) {
  e.preventDefault();
  if (!_resetTargetUsername) return;
  const newPwd = document.getElementById('rpm-new-pwd')?.value;
  try {
    await auth.resetUserPassword(_resetTargetUsername, newPwd);
    showToast(`Password reset for @${_resetTargetUsername}.`, 'success');
    document.getElementById('reset-pwd-modal')?.classList.add('hidden');
    _resetTargetUsername = null;
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ---- Profile Actions ----
async function _saveOwnProfile(e) {
  e.preventDefault();
  const session = auth.getSession();
  if (!session) return;
  const name = document.getElementById('prof-name')?.value;
  const regNo = document.getElementById('prof-regno')?.value;
  const btn = document.getElementById('btn-save-profile');
  if (btn) btn.disabled = true;

  try {
    if (session.role === 'admin') await auth.ensureAdminSeeded();
    const updated = await auth.updateUserDetails(session.username, { name, regNo });
    const sideName = document.getElementById('sidebar-user-name');
    if (sideName) sideName.textContent = updated.name;
    showToast('Profile details updated.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function _changeOwnPassword(e) {
  e.preventDefault();
  const cur = document.getElementById('prof-cur-pwd')?.value;
  const next = document.getElementById('prof-new-pwd')?.value;
  const conf = document.getElementById('prof-conf-pwd')?.value;
  const btn = document.getElementById('btn-change-password');
  if (btn) btn.disabled = true;

  try {
    await auth.changeOwnPassword(cur, next, conf);
    document.getElementById('profile-password-form')?.reset();
    showToast('Password updated successfully.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---- History Table Rendering, Time-Window Explorer, Compression & Storage Meter ----
function _getActiveHistoryRecords() {
  const base = _historyWindow === 'live'
    ? Array.from(_historyMap.values())
    : _historyWindowRecords;
  return _historyResolution > 0 ? resampleReadings(base, _historyResolution) : base;
}

function _applyHistoryResolutionAndRender() {
  const rows = _getActiveHistoryRecords();
  const isLive = _historyWindow === 'live' && _historyResolution === 0;
  const includeDate = _historyWindow === 'week' || _historyWindow === 'month' || _historyWindow === 'custom';
  setChartMode(isLive, isLive ? Array.from(_historyMap.values()).slice(-30) : rows, drumHeight, includeDate);
  _renderHistoryTable();
}

async function _loadHistoryWindow(winName) {
  _historyWindow = winName || 'live';
  document.querySelectorAll('#history-window-bar .btn-window[data-window]').forEach((b) => {
    b.classList.toggle('active', b.dataset.window === _historyWindow);
  });

  const hourPicker = document.getElementById('history-hour-picker');
  if (hourPicker) {
    hourPicker.classList.toggle('hidden', _historyWindow !== 'hour');
    if (_historyWindow === 'hour' && !hourPicker.value) {
      const now = new Date();
      now.setMinutes(0, 0, 0);
      const localIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:00`;
      hourPicker.value = localIso;
      _historyHourTarget = localIso;
    }
  }

  const statusEl = document.getElementById('history-window-status');
  if (_historyWindow === 'live') {
    _historyWindowRecords = [];
    if (statusEl) statusEl.textContent = 'Live Stream (Last 30 readings) • Auto-archived permanently to Firebase';
    _applyHistoryResolutionAndRender();
    return;
  }

  if (!fbService.isFirebaseReady()) {
    showToast('Connect Firebase Cloud to query permanent historical archives.', 'warning');
    return;
  }

  const bounds = _resolveWindowBounds(_historyWindow, _historyHourTarget);
  _historyLoading = true;
  if (statusEl) statusEl.textContent = `Loading ${bounds.label} from permanent archive…`;
  _renderHistoryTable();

  try {
    const fetched = await fbService.fetchRangeHistory({
      startTs: bounds.startTs,
      endTs: bounds.endTs,
      limit: _historyWindow === 'month' ? 6000 : 4000,
    });
    _historyWindowRecords = fetched;
    if (statusEl) {
      statusEl.textContent = `${bounds.label} • ${fetched.length} reading(s) loaded (${_historyResolution > 0 ? `Resampled ${_historyResolution / 1000}s` : 'Full Resolution + Emergency spikes'})`;
    }
  } catch (err) {
    _historyWindowRecords = [];
    if (statusEl) statusEl.textContent = `Error loading ${bounds.label}`;
    showToast(`Archive query failed: ${fbService.formatFirebaseError(err)}`, 'error');
  } finally {
    _historyLoading = false;
    _applyHistoryResolutionAndRender();
  }
}

async function _refreshStorageCard() {
  if (!fbService.isFirebaseReady()) return;
  try {
    const st = await fbService.computeLiveFirebaseStorageStats(_storageQuotaBytes);
    const fillEl = document.getElementById('storage-bar-fill');
    const pctEl = document.getElementById('storage-pct-label');
    const usedEl = document.getElementById('st-total-used');
    const rawEl = document.getElementById('st-raw-info');
    const archEl = document.getElementById('st-archive-info');
    const savEl = document.getElementById('st-savings-info');

    const pct = Math.min(100, Math.max(0, st.percentUsed || 0));
    if (fillEl) {
      fillEl.style.width = `${Math.max(pct, st.totalBytes > 0 ? 1.5 : 0)}%`;
      fillEl.className = `storage-bar__fill ${(st.status === 'danger' || st.status === 'critical') ? 'danger' : (st.status === 'warning' ? 'warning' : '')}`;
    }
    if (pctEl) pctEl.textContent = `${pct.toFixed(4)}% of ${formatBytes(st.quotaBytes)} filled`;
    if (usedEl) usedEl.textContent = `${formatBytes(st.totalBytes)} / ${formatBytes(st.quotaBytes)}`;
    if (rawEl) rawEl.textContent = `${st.rawCount} recs (${formatBytes(st.rawBytes)})`;
    if (archEl) archEl.textContent = `${st.archiveRecordCount} chunks → ${st.originalReadingsInArchive} readings (${formatBytes(st.archiveBytes)})`;
    if (savEl) savEl.textContent = `${st.savingsPct}% saved (${formatBytes(st.savedBytes)})`;
  } catch (err) {
    console.debug('[Storage] Refresh skipped:', err?.message || err);
  }
}

async function _runManualCompression() {
  if (!fbService.isFirebaseReady()) {
    showToast('Connect Firebase Cloud first to compress & archive telemetry.', 'error');
    return;
  }
  const btn = document.getElementById('btn-compress-now');
  if (btn) btn.disabled = true;
  try {
    const res = await fbService.compressAndArchiveRawHistory({ keepLatestCount: 30, pruneRaw: true });
    if (res.archivedInputCount === 0) {
      showToast(`Nothing older than the latest 30 live readings to archive (${res.rawBefore} raw).`, 'success');
    } else {
      _trimLocalHistoryMap(30);
      _renderHistoryTable();
      showToast(
        `Archived ${res.archivedInputCount} readings into ${res.compressedOutputCount} compressed record(s)!`,
        'success',
        4500
      );
    }
    await _refreshStorageCard();
  } catch (err) {
    showToast(`Compression failed: ${fbService.formatFirebaseError(err)}`, 'error', 5000);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function _exportHistoryCsv() {
  const rows = _getActiveHistoryRecords();
  if (!rows.length) {
    showToast('No records available to export in the selected window.', 'warning');
    return;
  }
  const header = ['Timestamp', 'EpochMs', 'SlurryPct', 'DistanceCm', 'MethaneADC', 'PressureHPa', 'SlurryTempC', 'OutsideTempC', 'HumidityPct', 'MergedCount', 'Emergency', 'Source'];
  const lines = [header.join(',')];
  for (const r of rows) {
    const fill = calcFillPercent(r.distance, drumHeight).toFixed(1);
    lines.push([
      `"${formatDateTime(new Date(r.timestamp))}"`,
      r.timestamp,
      fill,
      Number(r.distance ?? 0).toFixed(1),
      Math.round(r.methane ?? 0),
      Number(r.pressure ?? 0).toFixed(1),
      Number(r.slurryTemp ?? 0).toFixed(1),
      Number(r.outsideTemp ?? 0).toFixed(1),
      Math.round(r.humidity ?? 0),
      r.mergedCount || 1,
      r.emergency ? 'YES' : 'NO',
      r.source || 'firebase',
    ].join(','));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `gobardhan_history_${_historyWindow}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${rows.length} rows to CSV.`, 'success');
}

function _renderHistoryTable() {
  const tbody = document.getElementById('history-table-body');
  const countPill = document.getElementById('history-count-pill');
  if (!tbody) return;

  const activeRows = _getActiveHistoryRecords();

  if (_historyLoading && activeRows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="history-empty">Loading historical readings…</td></tr>`;
    if (countPill) countPill.textContent = '0 rows';
    return;
  }
  if (_historyError && activeRows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="history-empty">${_escapeHtml(_historyError)}</td></tr>`;
    if (countPill) countPill.textContent = '0 rows';
    return;
  }

  let rows = [...activeRows];
  if (_historyDateFilter && _historyWindow === 'live') {
    rows = rows.filter((r) => {
      const d = new Date(r.timestamp);
      const localYmd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return localYmd === _historyDateFilter;
    });
  }

  if (_historySort === 'oldest') rows.sort((a, b) => a.timestamp - b.timestamp);
  else if (_historySort === 'methane_desc') rows.sort((a, b) => b.methane - a.methane);
  else if (_historySort === 'slurry_desc') rows.sort((a, b) => calcFillPercent(b.distance, drumHeight) - calcFillPercent(a.distance, drumHeight));
  else rows.sort((a, b) => b.timestamp - a.timestamp);

  if (countPill) countPill.textContent = `${rows.length} row${rows.length === 1 ? '' : 's'}`;

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="history-empty">No historical readings found for this window.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.slice(0, 200).map((r) => {
    const fill = calcFillPercent(r.distance, drumHeight);
    const srcLabel = r.source === 'serial' ? 'USB' : (r.archived ? 'Archive' : 'Firebase');
    const mergedBadge = r.mergedCount > 1 ? ` <span class="badge-merged" title="Compressed ${r.mergedCount} steady readings">×${r.mergedCount}</span>` : '';
    const emBadge = r.emergency ? ` <span class="badge-emergency" title="High-resolution emergency spike preserved">HIGH RES</span>` : '';
    return `
      <tr>
        <td class="mono">${formatDateTime(new Date(r.timestamp))}</td>
        <td>${fmt(fill)}%</td>
        <td>${fmt(r.distance)} cm</td>
        <td>${fmt(r.methane, 0)} ADC${emBadge}</td>
        <td>${fmt(r.pressure)} hPa</td>
        <td>${fmt(r.slurryTemp)} °C</td>
        <td>${fmt(r.outsideTemp)} °C</td>
        <td>${fmt(r.humidity, 0)}%</td>
        <td><span class="source-pill ${r.source === 'serial' ? 'usb' : 'cloud'}">${srcLabel}</span>${mergedBadge}</td>
      </tr>
    `;
  }).join('');
}

async function _applyHistoryDateFilter() {
  const input = document.getElementById('history-date-filter');
  const val = input?.value || '';
  _historyDateFilter = val;
  if (!val) { _loadHistoryWindow('live'); return; }

  const startTs = new Date(`${val}T00:00:00`).getTime();
  const endTs = new Date(`${val}T23:59:59.999`).getTime();
  if (fbService.isFirebaseReady()) {
    _historyWindow = 'custom';
    document.querySelectorAll('#history-window-bar .btn-window[data-window]').forEach((b) => b.classList.remove('active'));
    const statusEl = document.getElementById('history-window-status');
    if (statusEl) statusEl.textContent = `Custom Date (${val}) • Querying permanent archive…`;
    _historyLoading = true;
    _renderHistoryTable();
    try {
      const records = await fbService.fetchRangeHistory({ startTs, endTs, limit: 4000 });
      _historyWindowRecords = records;
      if (statusEl) statusEl.textContent = `Date ${val} • ${records.length} reading(s) loaded`;
    } catch (err) {
      showToast(`History filter error: ${err.message}`, 'error');
    } finally {
      _historyLoading = false;
    }
    _applyHistoryResolutionAndRender();
    return;
  }
  _renderHistoryTable();
}

function _resetHistoryFilter() {
  _historyDateFilter = '';
  _historyResolution = 0;
  const input = document.getElementById('history-date-filter');
  if (input) input.value = '';
  const resSel = document.getElementById('history-res-select');
  if (resSel) resSel.value = '0';
  _loadHistoryWindow('live');
}

async function _loadOlderHistory() {
  if (connMgr.getState().activeMode !== 'firebase') {
    showToast('Older cloud history requires Firebase Cloud mode.', 'warning');
    return;
  }
  const btn = document.getElementById('btn-load-older');
  if (btn) btn.disabled = true;
  try {
    const records = await connMgr.loadHistoryPage({
      endBeforeTs: _oldestLoadedTs || Date.now(),
      limit: 30,
    });
    if (records.length === 0) {
      showToast('No older historical records available.', 'warning');
    } else {
      records.forEach((rec) => {
        const key = rec.recordId || String(rec.timestamp);
        if (!_historyMap.has(key)) _historyMap.set(key, rec);
        if (_oldestLoadedTs === null || rec.timestamp < _oldestLoadedTs) _oldestLoadedTs = rec.timestamp;
      });
      _renderHistoryTable();
      showToast(`Loaded ${records.length} older record(s).`, 'success');
    }
  } catch (err) {
    showToast(`Failed to load older history: ${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function _escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---- Update UI with Sensor Data ----
function _updateUI(data, pushChart = true) {
  const distanceValid = data.readings?.distance?.status ? data.readings.distance.status === 'valid' : true;
  const ultra = filterUltrasonicReading({
    distance: data.distance,
    distanceValid,
    drumHeight,
    lastStableDistance: _lastStableDistance,
    consecutiveSpikes: _ultrasonicGlitchCount,
  });
  _ultrasonicGlitchCount = ultra.nextConsecutiveSpikes;
  if (!ultra.isGlitch) {
    _lastStableDistance = ultra.effectiveDistance;
  }
  const fill = ultra.effectiveFill;

  const methSt = methaneAdcDisplay(data.methane);

  const sumLevel = document.getElementById('sum-level');
  if (sumLevel) sumLevel.textContent = `${fmt(fill)}%`;
  const sumLevelSub = document.getElementById('sum-level-sub');
  if (sumLevelSub) sumLevelSub.textContent = ultra.isGlitch ? 'Echo Stabilized' : slurryStatus(fill).label;

  const sumMethane = document.getElementById('sum-methane');
  if (sumMethane) sumMethane.textContent = fmt(data.methane, 0);

  const sumPressure = document.getElementById('sum-pressure');
  if (sumPressure) sumPressure.textContent = fmt(data.pressure);

  const slurrySt = slurryStatus(fill);
  _setCardStatus('card-slurry', ultra.isGlitch ? 'warning' : slurrySt.cls);
  _setBadge('slurry-badge', ultra.isGlitch ? 'ECHO GLITCH' : slurrySt.label, ultra.isGlitch ? 'warning' : slurrySt.cls);
  document.getElementById('slurry-pct').textContent = fmt(fill);
  document.getElementById('slurry-dist').textContent = fmt(ultra.effectiveDistance);
  document.getElementById('fill-pct-label').textContent = `${fmt(fill)}%`;
  const slurrySrcEl = document.getElementById('slurry-sensor-source');
  if (slurrySrcEl) {
    slurrySrcEl.textContent = ultra.isGlitch
      ? `HC-SR04 Glitch: ${ultra.reason}`
      : 'HC-SR04 Ultrasonic (Trig: 5, Echo: 18)';
  }

  const fillBar = document.getElementById('fill-bar');
  const tankFill = document.getElementById('tank-fill');
  if (fillBar) { fillBar.style.width = `${fill}%`; fillBar.className = `fill-progress__fill ${_fillClass(fill)}`; }
  if (tankFill) { tankFill.style.height = `${fill}%`; tankFill.className = `tank-fill ${_fillClass(fill)}`; }

  _setCardStatus('card-methane', methSt.cls);
  _setBadge('methane-badge', methSt.label, methSt.cls);
  document.getElementById('methane-val').textContent = fmt(data.methane, 0);
  const methRawEl = document.getElementById('methane-raw-adc');
  if (methRawEl) methRawEl.textContent = `${fmt(data.methane, 0)} / 4095`;
  const methVoltsEl = document.getElementById('methane-pin-volts');
  if (methVoltsEl) methVoltsEl.textContent = methSt.saturated ? '>= 3.30 V' : `${methSt.pinVolts.toFixed(2)} V`;
  const methNoteEl = document.getElementById('methane-adc-note');
  if (methNoteEl) methNoteEl.textContent = methSt.note;

  const preSt = pressureStatus(data.pressure);
  _setCardStatus('card-pressure', preSt.cls);
  _setBadge('pressure-badge', preSt.label, preSt.cls);
  document.getElementById('pressure-val').textContent = fmt(data.pressure);

  const gasEstimate = estimateGasProductionHours({
    methane: data.methane,
    pressure: data.pressure,
    slurryTemp: data.slurryTemp,
    outsideTemp: data.outsideTemp,
  });
  _setCardStatus('card-gas-estimate', gasEstimate.status);
  _setBadge('gas-estimate-badge', gasEstimate.label, gasEstimate.status);
  document.getElementById('gas-estimate-val').textContent = `${gasEstimate.hours}`;
  document.getElementById('gas-estimate-detail').textContent = `${gasEstimate.score}% efficiency • ${gasEstimate.detail}`;

  const slTempSt = tempStatus(data.slurryTemp);
  _setCardStatus('card-slurry-temp', slTempSt.cls);
  _setBadge('slurry-temp-badge', slTempSt.label, slTempSt.cls);
  document.getElementById('slurry-temp-val').textContent = fmt(data.slurryTemp);

  const tempSt = tempStatus(data.outsideTemp);
  _setCardStatus('card-climate', tempSt.cls);
  _setBadge('climate-badge', tempSt.label, tempSt.cls);
  document.getElementById('outside-temp-val').textContent = fmt(data.outsideTemp);
  document.getElementById('humidity-val').textContent = fmt(data.humidity, 0);

  const tdSt = tempDiffStatus(data.slurryTemp, data.outsideTemp);
  _setCardStatus('card-temp-diff', tdSt.cls);
  _setBadge('temp-diff-badge', tdSt.label, tdSt.cls);
  const tdValEl = document.getElementById('temp-diff-val');
  if (tdValEl) tdValEl.textContent = tdSt.formatted;
  const tdInEl = document.getElementById('temp-diff-inner');
  if (tdInEl) tdInEl.textContent = `${fmt(data.slurryTemp)} °C`;
  const tdOutEl = document.getElementById('temp-diff-outer');
  if (tdOutEl) tdOutEl.textContent = `${fmt(data.outsideTemp)} °C`;
  const tdNoteEl = document.getElementById('temp-diff-note');
  if (tdNoteEl) tdNoteEl.textContent = tdSt.note;

  _syncControlState('stirrer', data.stirrer);
  _syncControlState('grinder', data.grinder);
  _syncValveState(data.outlet);

  _updateAlerts(data, fill, ultra.isGlitch);

  if (pushChart) pushDataPoint(data, fill);
}

function _fillClass(pct) {
  if (pct >= 90) return 'danger';
  if (pct >= 70) return 'warning';
  return '';
}

function _setCardStatus(cardId, statusClass) {
  const card = document.getElementById(cardId);
  if (!card) return;
  card.className = card.className.replace(/status-(normal|warning|danger)/g, '').trim() + ` status-${statusClass}`;
}

function _setBadge(badgeId, label, cls) {
  const badge = document.getElementById(badgeId);
  if (!badge) return;
  badge.textContent = label;
  badge.className = `sensor-card__status-badge ${cls}`;
}

// ---- Control State Synchronization ----
function _syncControlState(type, running) {
  const dot = document.getElementById(`${type}-dot`);
  const state = document.getElementById(`${type}-state`);
  const btn = document.getElementById(`btn-${type}`);
  const icon = document.getElementById(`${type}-icon`);

  if (dot) dot.className = `status-dot ${running ? 'connected' : 'disconnected'}`;
  if (state) state.textContent = running ? 'RUNNING' : 'STOPPED';
  if (icon) icon.className = `control-card__icon ${running ? 'running' : ''}`;

  if (btn) {
    if (running) {
      btn.className = 'btn-control btn-control--off';
      btn.innerHTML = `${icons.power} TURN OFF ${type.toUpperCase()}`;
      btn.dataset.running = '1';
    } else {
      btn.className = 'btn-control btn-control--on';
      btn.innerHTML = `${icons.power} TURN ON ${type.toUpperCase()}`;
      btn.dataset.running = '0';
    }
  }
}

function _syncValveState(open) {
  const flow = document.getElementById('valve-flow');
  const label = document.getElementById('valve-state-label');
  const btn = document.getElementById('btn-outlet');
  const icon = document.getElementById('valve-icon');

  if (flow) flow.className = `valve-flow ${open ? 'active' : ''}`;
  if (label) {
    label.textContent = open ? 'OPEN' : 'CLOSED';
    label.className = `valve-label ${open ? 'open' : 'closed'}`;
  }
  if (icon) icon.className = `control-card__icon ${open ? 'valve-open' : ''}`;

  if (btn) {
    if (open) {
      btn.className = 'btn-control btn-control--close';
      btn.innerHTML = `${icons.valve} CLOSE OUTLET`;
      btn.dataset.open = '1';
    } else {
      btn.className = 'btn-control btn-control--open';
      btn.innerHTML = `${icons.valve} OPEN OUTLET`;
      btn.dataset.open = '0';
    }
  }
}

// ---- Control Action Handlers ----
async function _handleStirrer() {
  if (!connMgr.isAnyTransportConnected()) {
    showToast('Connect Firebase Cloud or USB Serial first.', 'error');
    return;
  }
  const btn = document.getElementById('btn-stirrer');
  const running = btn?.dataset.running === '1';
  const cmd = running ? 'stirrerOff' : 'stirrerOn';

  btn.disabled = true;
  showToast(`Sending ${cmd}… awaiting ESP32 confirmation`, 'warning', 2500);
  try {
    await connMgr.sendActuatorCommand(cmd);
    _syncControlState('stirrer', !running);
    showToast(!running ? 'Stirrer started (ESP32 confirmed).' : 'Stirrer stopped (ESP32 confirmed).', 'success');
  } catch (e) {
    showToast(e.message || 'Stirrer command failed.', 'error', 4500);
  } finally {
    btn.disabled = false;
  }
}

async function _handleGrinder() {
  if (!connMgr.isAnyTransportConnected()) {
    showToast('Connect Firebase Cloud or USB Serial first.', 'error');
    return;
  }
  const btn = document.getElementById('btn-grinder');
  const running = btn?.dataset.running === '1';
  const cmd = running ? 'grinderOff' : 'grinderOn';

  btn.disabled = true;
  showToast(`Sending ${cmd}… awaiting ESP32 confirmation`, 'warning', 2500);
  try {
    await connMgr.sendActuatorCommand(cmd);
    _syncControlState('grinder', !running);
    showToast(!running ? 'Grinder started (ESP32 confirmed).' : 'Grinder stopped (ESP32 confirmed).', 'success');
  } catch (e) {
    showToast(e.message || 'Grinder command failed.', 'error', 4500);
  } finally {
    btn.disabled = false;
  }
}

let _pendingValveAction = null;
let _valveGateStage = 'final';

function _handleOutletRequest() {
  if (!connMgr.isAnyTransportConnected()) {
    showToast('Connect Firebase Cloud or USB Serial first.', 'error');
    return;
  }
  const btn = document.getElementById('btn-outlet');
  const open = btn?.dataset.open === '1';

  const modal = document.getElementById('confirm-modal');
  const titleEl = document.getElementById('confirm-title');
  const descEl = document.getElementById('confirm-desc');
  const pinGroup = document.getElementById('confirm-pin-group');
  const pinInput = document.getElementById('confirm-pin-input');
  const pinErr = document.getElementById('confirm-pin-error');
  const confirmBtn = document.getElementById('confirm-ok');

  if (open) {
    // Closing remains a fast single confirmation for safety
    _pendingValveAction = 'close';
    _valveGateStage = 'final';
    if (pinGroup) pinGroup.classList.add('hidden');
    if (pinErr) pinErr.classList.add('hidden');
    if (titleEl) titleEl.textContent = 'Close Outlet Valve?';
    if (descEl) descEl.textContent = 'This will close the outlet gate valve (GPIO 23 relay OFF). Slurry flow will stop.';
    if (confirmBtn) confirmBtn.textContent = 'CONFIRM CLOSE';
    modal?.classList.remove('hidden');
    confirmBtn.onclick = _doValveAction;
    return;
  }

  // Opening requires 3-step verification: Click -> 4-Digit Passcode -> Final Confirm
  _pendingValveAction = 'open';
  _valveGateStage = 'pin';
  if (pinGroup) pinGroup.classList.remove('hidden');
  if (pinErr) pinErr.classList.add('hidden');
  if (pinInput) pinInput.value = '';
  if (titleEl) titleEl.textContent = 'Security Check (Step 1/2) — Enter Passcode';
  if (descEl) descEl.textContent = 'Enter the secret 4-digit passcode to unlock the gas/slurry outlet valve.';
  if (confirmBtn) confirmBtn.textContent = 'VERIFY PASSCODE';

  modal?.classList.remove('hidden');
  setTimeout(() => pinInput?.focus(), 40);

  if (pinInput) {
    pinInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmBtn?.click();
      }
    };
  }

  confirmBtn.onclick = async () => {
    if (_valveGateStage === 'pin') {
      const entered = pinInput?.value || '';
      const valid = await verifyOutletPin(entered);
      if (!valid) {
        if (pinErr) {
          pinErr.classList.remove('hidden');
        }
        if (pinInput) {
          pinInput.value = '';
          pinInput.focus();
        }
        return;
      }

      // Advance to Step 2/2 Final Confirmation (never triggers outlet yet!)
      _valveGateStage = 'final';
      if (pinGroup) pinGroup.classList.add('hidden');
      if (pinErr) pinErr.classList.add('hidden');
      if (titleEl) titleEl.textContent = 'Passcode Verified (Step 2/2) — Confirm Open?';
      if (descEl) descEl.textContent = 'Final Confirmation: Are you sure you want to OPEN the outlet valve (GPIO 23 relay ON)?';
      if (confirmBtn) confirmBtn.textContent = 'CONFIRM OPEN OUTLET';
      return;
    }

    await _doValveAction();
  };
}

async function _doValveAction() {
  const action = _pendingValveAction;
  _closeConfirm();
  if (!action) return;

  const btn = document.getElementById('btn-outlet');
  const cmd = action === 'open' ? 'outletOpen' : 'outletClose';
  btn.disabled = true;
  showToast(`Sending ${cmd}… awaiting ESP32 confirmation`, 'warning', 2500);

  try {
    await connMgr.sendActuatorCommand(cmd);
    _syncValveState(action === 'open');
    showToast(
      action === 'open' ? 'Outlet valve OPENED (ESP32 confirmed).' : 'Outlet valve CLOSED (ESP32 confirmed).',
      'success'
    );
  } catch (e) {
    showToast(e.message || 'Valve command failed.', 'error', 4500);
  } finally {
    btn.disabled = false;
    _pendingValveAction = null;
  }
}

function _closeConfirm() {
  document.getElementById('confirm-modal')?.classList.add('hidden');
  document.getElementById('confirm-pin-group')?.classList.add('hidden');
  document.getElementById('confirm-pin-error')?.classList.add('hidden');
  const pinInput = document.getElementById('confirm-pin-input');
  if (pinInput) pinInput.value = '';
  _valveGateStage = 'final';
}

// ---- Safety Alerts ----
function _updateAlerts(data, fill, slurryGlitch = false) {
  const section = document.getElementById('alert-section');
  if (!section) return;
  const alerts = [];

  if ((Number(data.methane) || 0) >= 4090) {
    alerts.push({
      type: 'warning',
      title: 'ℹ MQ-4 AT ESP32 HARDWARE LIMIT (4095 ADC = 3.30V)',
      desc: 'ESP32 12-bit ADC cannot exceed 4095 even if 5V MQ-4 voltage rises higher. Use BMP180 Drum Pressure to monitor continued gas buildup until a resistor divider is wired.',
    });
  }

  const preSt = pressureStatus(data.pressure);
  if (preSt.cls === 'danger') alerts.push({ type: 'danger', title: '⚠ HIGH DRUM PRESSURE', desc: 'Drum pressure is above safe threshold. Check relief valve.' });
  if (preSt.cls === 'warning' && data.pressure < 950) alerts.push({ type: 'warning', title: '⚠ LOW PRESSURE', desc: 'Pressure reading is unusually low.' });

  if (!slurryGlitch) {
    const slurrySt = slurryStatus(fill);
    if (slurrySt.cls === 'warning') alerts.push({ type: 'warning', title: '⚠ SLURRY LEVEL HIGH', desc: `Tank is at ${fmt(fill)}%. Approaching maximum capacity.` });
    if (slurrySt.cls === 'danger') alerts.push({ type: 'danger', title: '⚠ TANK NEAR FULL / FULL', desc: `Slurry is at ${fmt(fill)}%. Drain via outlet valve.` });
  } else {
    alerts.push({
      type: 'warning',
      title: 'ℹ ULTRASONIC SENSOR INTERFERENCE (0% / 100% SPIKES)',
      desc: 'HC-SR04 returned condensation/foam echo noise inside the closed digester. Holding last stable slurry estimate.',
    });
  }

  section.innerHTML = alerts.map((a) => `
    <div class="alert-banner ${a.type}">
      <div class="alert-banner__icon">${icons.alert}</div>
      <div>
        <div class="alert-banner__title">${a.title}</div>
        <div class="alert-banner__desc">${a.desc}</div>
      </div>
    </div>
  `).join('');
}

// ---- Cleanup on logout ----
export function cleanupDashboard() {
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  _unsubs.forEach((u) => { try { u(); } catch (_) {} });
  _unsubs = [];
  connMgr.stop();
}
