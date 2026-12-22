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
  renderAnalyticsCharts,
  resizeCharts,
  destroyChart,
} from './charts.js';
import {
  resampleReadings,
  formatBytes,
} from './compressionEngine.js';
import masterInoCode from '../esp32/gobardhan_esp32.ino?raw';
import stepperInoCode from '../esp32/gobardhan_stepper_esp32.ino?raw';
import {
  calcFillPercent, methanStatus, pressureStatus, slurryStatus,
  tempStatus, estimateGasProductionHours, fmt, formatTime, formatDateTime, timeSince,
} from './utils.js';
import { showToast } from './main.js';

// ---- State ----
let drumHeight = 80; // cm — configurable
let sensorData = null;
let clockTimer = null;
let _unsubs = [];
let _lastUserLogWriteMs = 0;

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
let _analyticsWindow = 'all';
let _analyticsTableMode = 'slots';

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
  _lastUserLogWriteMs = 0;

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
            <div class="sensor-card__source">HC-SR04 Ultrasonic (Trig: 5, Echo: 18)</div>
          </div>

          <!-- Methane Card -->
          <div class="sensor-card status-normal" id="card-methane">
            <div class="sensor-card__header">
              <div class="sensor-card__icon">${icons.flame}</div>
              <span class="sensor-card__status-badge normal" id="methane-badge">LOW</span>
            </div>
            <div class="sensor-card__title">Methane Level</div>
            <div>
              <span class="sensor-card__value" id="methane-val">--</span>
              <span class="sensor-card__unit">ADC</span>
            </div>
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

        <!-- Day & Time Analytics Section (Admin & Users) -->
        <div class="section-title" data-views="analytics">
          ${icons.bar} Day &amp; Time Analytics
        </div>
        <section class="panel-card" id="section-analytics" data-views="analytics">
          <div class="panel-card__header">
            <div>
              <div class="panel-subtitle">Calculated Averages &amp; Distribution</div>
              <div class="panel-caption" id="analytics-scope-desc">
                ${adminMode ? 'Inspect global ESP32 history or select any user\'s recorded session data.' : `Viewing recorded analytics for @${_escapeHtml(session.username)}`}
              </div>
            </div>
            <div class="analytics-controls">
              <label class="history-control-label">
                Time Window:
                <select id="analytics-window-select" class="history-select">
                  <option value="all">Cached / Recent</option>
                  <option value="20m">Last 20 Min</option>
                  <option value="40m">Last 40 Min</option>
                  <option value="day" selected>Past 24 Hours (Day)</option>
                  <option value="week">Past 7 Days (Week)</option>
                  <option value="month">Past 30 Days (Month)</option>
                </select>
              </label>
              <label class="history-control-label">
                Data Scope:
                <select id="analytics-user-select" class="history-select">
                  ${adminMode ? `<option value="__global__">Global Device (esp32_01)</option>` : ''}
                  <option value="${_escapeHtml(session.username)}" ${!adminMode ? 'selected' : ''}>My Session (@${_escapeHtml(session.username)})</option>
                  ${!adminMode ? `<option value="__global__">Global Device (esp32_01)</option>` : ''}
                </select>
              </label>
              <button class="btn-history" id="btn-refresh-analytics">${icons.refresh} Refresh</button>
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

    <!-- Confirmation Modal (for valve) -->
    <div class="modal-overlay hidden" id="confirm-modal">
      <div class="modal-card confirm-modal-card">
        <div class="confirm-modal-body">
          <div class="confirm-modal-icon">${icons.alert}</div>
          <div class="confirm-modal-title" id="confirm-title">Are you sure?</div>
          <div class="confirm-modal-desc" id="confirm-desc">This will operate the outlet gate valve.</div>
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
    await Promise.all([_refreshAnalytics(), _refreshStorageCard()]);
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
  document.getElementById('analytics-user-select')?.addEventListener('change', _refreshAnalytics);
  document.getElementById('btn-refresh-analytics')?.addEventListener('click', _refreshAnalytics);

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
  _mirrorTelemetryToActiveUser(data);
}

function _mirrorTelemetryToActiveUser(packet) {
  const session = auth.getSession();
  if (!session?.username) return;
  const now = Date.now();
  if (now - _lastUserLogWriteMs < 4000) return;
  _lastUserLogWriteMs = now;
  fbService.appendUserTelemetryLog(session.username, packet).catch((err) => {
    console.debug('[UserLog] Mirror skipped:', err?.message || err);
  });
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

// ---- Analytics Logic ----
async function _refreshAnalytics() {
  const select = document.getElementById('analytics-user-select');
  const scope = select?.value || '__global__';
  const winSel = document.getElementById('analytics-window-select')?.value || _analyticsWindow || 'all';
  _analyticsWindow = winSel;
  let records = [];

  try {
    const bounds = _resolveWindowBounds(winSel);
    if (scope === '__global__') {
      if (winSel !== 'all' && fbService.isFirebaseReady()) {
        records = await fbService.fetchRangeHistory({ startTs: bounds.startTs, endTs: bounds.endTs, limit: 5000 });
        if (records.length === 0 && _historyMap.size > 0) {
          records = Array.from(_historyMap.values()).filter((r) => r.timestamp >= bounds.startTs && r.timestamp <= bounds.endTs);
        }
      } else if (_historyMap.size > 0) {
        records = Array.from(_historyMap.values());
      } else {
        records = await fbService.fetchHistoryPage({ limit: 150 }).catch(() => []);
      }
    } else {
      records = await fbService.fetchUserTelemetryLogs(scope, 1000);
      if (winSel !== 'all') {
        records = records.filter((r) => r.timestamp >= bounds.startTs && r.timestamp <= bounds.endTs);
      }
    }
  } catch (err) {
    showToast(`Analytics error: ${fbService.formatFirebaseError(err)}`, 'error');
  }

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
            <td class="mono">${_escapeHtml(row.hour)}</td>
            <td>${row.count}</td>
            <td>${row.avgMethane} ADC</td>
            <td>${row.avgSlurry}%</td>
            <td>${row.avgPressure} hPa</td>
            <td>${row.avgTemp} °C</td>
            <td>${row.peakMethane} ADC</td>
          </tr>
        `).join('');
      }
    } else if (stats.daySlotRows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="history-empty">No recorded readings yet for this selection. Connect ESP32 to start recording.</td></tr>`;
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
    _syncAnalyticsUserDropdown();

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

function _syncAnalyticsUserDropdown() {
  const select = document.getElementById('analytics-user-select');
  if (!select || !auth.isAdmin()) return;
  const current = select.value || '__global__';
  const options = [`<option value="__global__">Global Device (esp32_01)</option>`];
  for (const u of _cachedUsers) {
    options.push(`<option value="${_escapeHtml(u.username)}">${_escapeHtml(u.name || u.username)} (@${_escapeHtml(u.username)})</option>`);
  }
  select.innerHTML = options.join('');
  if ([...select.options].some((o) => o.value === current)) {
    select.value = current;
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
  const fill = calcFillPercent(data.distance, drumHeight);

  const sumLevel = document.getElementById('sum-level');
  if (sumLevel) sumLevel.textContent = `${fmt(fill)}%`;
  const sumLevelSub = document.getElementById('sum-level-sub');
  if (sumLevelSub) sumLevelSub.textContent = slurryStatus(fill).label;

  const sumMethane = document.getElementById('sum-methane');
  if (sumMethane) sumMethane.textContent = fmt(data.methane, 0);

  const sumPressure = document.getElementById('sum-pressure');
  if (sumPressure) sumPressure.textContent = fmt(data.pressure);

  const slurrySt = slurryStatus(fill);
  _setCardStatus('card-slurry', slurrySt.cls);
  _setBadge('slurry-badge', slurrySt.label, slurrySt.cls);
  document.getElementById('slurry-pct').textContent = fmt(fill);
  document.getElementById('slurry-dist').textContent = fmt(data.distance);
  document.getElementById('fill-pct-label').textContent = `${fmt(fill)}%`;

  const fillBar = document.getElementById('fill-bar');
  const tankFill = document.getElementById('tank-fill');
  if (fillBar) { fillBar.style.width = `${fill}%`; fillBar.className = `fill-progress__fill ${_fillClass(fill)}`; }
  if (tankFill) { tankFill.style.height = `${fill}%`; tankFill.className = `tank-fill ${_fillClass(fill)}`; }

  const methSt = methanStatus(data.methane);
  _setCardStatus('card-methane', methSt.cls);
  _setBadge('methane-badge', methSt.label, methSt.cls);
  document.getElementById('methane-val').textContent = fmt(data.methane, 0);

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

  _syncControlState('stirrer', data.stirrer);
  _syncControlState('grinder', data.grinder);
  _syncValveState(data.outlet);

  _updateAlerts(data, fill);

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

function _handleOutletRequest() {
  if (!connMgr.isAnyTransportConnected()) {
    showToast('Connect Firebase Cloud or USB Serial first.', 'error');
    return;
  }
  const btn = document.getElementById('btn-outlet');
  const open = btn?.dataset.open === '1';

  const modal = document.getElementById('confirm-modal');
  document.getElementById('confirm-title').textContent = open ? 'Close Outlet Valve?' : 'Open Outlet Valve?';
  document.getElementById('confirm-desc').textContent = open
    ? 'This will close the outlet gate valve (GPIO 23 relay OFF). Slurry flow will stop.'
    : 'This will open the outlet gate valve (GPIO 23 relay ON). Slurry will flow out.';

  const confirmBtn = document.getElementById('confirm-ok');
  confirmBtn.textContent = open ? 'CONFIRM CLOSE' : 'CONFIRM OPEN';

  _pendingValveAction = open ? 'close' : 'open';
  modal?.classList.remove('hidden');
  confirmBtn.onclick = _doValveAction;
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
}

// ---- Safety Alerts ----
function _updateAlerts(data, fill) {
  const section = document.getElementById('alert-section');
  if (!section) return;
  const alerts = [];

  const methSt = methanStatus(data.methane);
  if (methSt.cls === 'warning') alerts.push({ type: 'warning', title: '⚠ HIGH METHANE LEVEL', desc: 'Methane is elevated. Check system ventilation.' });
  if (methSt.cls === 'danger') alerts.push({ type: 'danger', title: '⚠ CRITICAL METHANE', desc: 'Methane level is dangerously high! Ventilate area immediately.' });

  const preSt = pressureStatus(data.pressure);
  if (preSt.cls === 'danger') alerts.push({ type: 'danger', title: '⚠ HIGH DRUM PRESSURE', desc: 'Drum pressure is above safe threshold. Check relief valve.' });
  if (preSt.cls === 'warning' && data.pressure < 950) alerts.push({ type: 'warning', title: '⚠ LOW PRESSURE', desc: 'Pressure reading is unusually low.' });

  const slurrySt = slurryStatus(fill);
  if (slurrySt.cls === 'warning') alerts.push({ type: 'warning', title: '⚠ SLURRY LEVEL HIGH', desc: `Tank is at ${fmt(fill)}%. Approaching maximum capacity.` });
  if (slurrySt.cls === 'danger') alerts.push({ type: 'danger', title: '⚠ TANK NEAR FULL / FULL', desc: `Slurry is at ${fmt(fill)}%. Drain via outlet valve.` });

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
