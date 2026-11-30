/**
 * dashboard.js — GOBARDHAN Dashboard Logic
 * Dual-Mode Architecture:
 *   - MODE 1 (PRIMARY): Wi-Fi + Firebase Realtime Database
 *   - MODE 2 (BACKUP):  High-Speed USB Web Serial (115200 Baud)
 */

import * as connMgr from './connectionManager.js';
import { initChart, pushDataPoint, destroyChart } from './charts.js';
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

// Deduplicated history store keyed by recordId
const _historyMap = new Map();
let _historySort = 'newest';
let _historyDateFilter = '';
let _historyLoading = false;
let _historyError = null;
let _oldestLoadedTs = null;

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
};

// ---- Build the dashboard HTML (preserving original UI design & structure) ----
export function renderDashboard(container, onLogout) {
  _historyMap.clear();
  _oldestLoadedTs = null;
  _historyError = null;
  _historyLoading = true;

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

        <div class="sidebar__section-label">Hardware Link</div>
        <button class="sidebar__nav-item" data-section="connection">
          ${icons.connect} Cloud &amp; USB Link
        </button>
      </nav>

      <div class="sidebar__footer">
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
        <button class="topbar-hamburger" id="topbar-hamburger">${icons.menu}</button>
        <div class="topbar-title">
          <h1>GOBARDHAN CONTROL CENTER</h1>
          <p id="topbar-subtitle">Continuous Real-Time Biogas Monitoring (Wi-Fi + Firebase Cloud Primary)</p>
        </div>
        <span class="topbar-time" id="topbar-clock">--:--:--</span>
      </header>

      <!-- Main Content -->
      <main class="dashboard-main" id="dashboard-main">

        <!-- ESP32 Connection Panel -->
        <section id="section-connection">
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

            <div class="connection-form" style="display:flex; flex-direction:column; gap:12px;">
              <div style="display:flex; gap:10px; flex-wrap:wrap;">
                <button class="btn-connect" id="btn-connect-firebase" style="flex:1; min-width:220px; padding:14px 20px; font-size:0.95rem; font-weight:700; letter-spacing:0.4px; justify-content:center;">
                  ${icons.activity} USE FIREBASE CLOUD (PRIMARY)
                </button>
                <button class="btn-connect" id="btn-connect-port" style="flex:1; min-width:220px; padding:14px 20px; font-size:0.95rem; font-weight:700; letter-spacing:0.4px; justify-content:center; background:var(--clr-gray-700);">
                  ${icons.connect} CONNECT ESP32 (USB BACKUP)
                </button>
                <button class="btn-danger hidden" id="btn-disconnect" style="padding:12px 20px;">
                  ${icons.power} DISCONNECT USB PORT
                </button>
              </div>
            </div>

            <!-- Helpful Tips for Dual Mode Operation -->
            <div style="margin-top:14px; padding:12px 16px; background:rgba(22, 163, 74, 0.08); border-left:4px solid #16a34a; border-radius:6px; font-size:0.85rem; line-height:1.5; color:var(--clr-gray-700);">
              <strong style="color:#166534; display:block; margin-bottom:4px;">⚡ Dual-Mode Connectivity Guide:</strong>
              <ul style="margin:4px 0 0 18px; padding:0;">
                <li><strong>Primary (Wi-Fi + Firebase):</strong> ESP32 automatically uploads sensor telemetry and executes commands over Firebase Realtime Database without USB cables.</li>
                <li><strong>Backup (USB Serial):</strong> If Wi-Fi/Firebase is unavailable, click <em>CONNECT ESP32 (USB BACKUP)</em> in Chrome/Edge (close Arduino IDE Serial Monitor first).</li>
                <li><strong>Exclusive Transport:</strong> The Connection Manager prevents conflicting simultaneous streams and duplicate dashboard updates.</li>
              </ul>
            </div>

            <div class="connection-info-grid" id="conn-info-grid" style="margin-top:14px;">
              <div class="connection-info-item">
                <label>Active Mode</label>
                <span id="ci-mode">Wi-Fi + Firebase Cloud</span>
              </div>
              <div class="connection-info-item">
                <label>Wi-Fi Status</label>
                <span id="ci-wifi">Checking…</span>
              </div>
              <div class="connection-info-item">
                <label>Firebase Status</label>
                <span id="ci-firebase">Connecting…</span>
              </div>
              <div class="connection-info-item">
                <label>ESP32 Status</label>
                <span id="ci-esp32">ESP32 Offline</span>
              </div>
              <div class="connection-info-item">
                <label>USB Status</label>
                <span id="ci-usb">USB Disconnected</span>
              </div>
              <div class="connection-info-item">
                <label>Data Stream</label>
                <span id="ci-status">Waiting for data…</span>
              </div>
              <div class="connection-info-item">
                <label>Command Status</label>
                <span id="ci-cmd-status">Idle</span>
              </div>
              <div class="connection-info-item">
                <label>Last Packet</label>
                <span id="ci-last-update">—</span>
              </div>
              <div class="connection-info-item">
                <label>Packets Received</label>
                <span id="ci-packet-count">0</span>
              </div>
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
        <section class="summary-bar" id="section-summary">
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
        <section class="alert-section" id="alert-section">
          <!-- Dynamic alerts rendered here -->
        </section>

        <!-- Sensor Grid -->
        <div class="section-title">
          ${icons.activity}
          Live Sensor Readings
          <span class="data-age" id="data-age-label" style="margin-left:auto;">Waiting for connection</span>
        </div>
        <section class="sensor-grid" id="section-sensors">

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
        <div class="section-title" style="margin-top:var(--space-2)">
          ${icons.wrench} Actuator Controls
        </div>
        <section class="controls-grid" id="section-controls">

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
        <div class="section-title">
          ${icons.chart} Live Telemetry History
        </div>
        <section class="charts-section" id="section-history">
          <div class="charts-header">
            <div>
              <div style="font-size:0.875rem;font-weight:700;color:var(--clr-gray-700)">Sensor Trends</div>
              <div style="font-size:0.75rem;color:var(--clr-gray-400)">Real-time continuous readings from Firebase Cloud or USB Serial</div>
            </div>
            <div class="charts-legend">
              <div class="legend-item"><span class="legend-dot" style="background:#166534"></span>Slurry Temp</div>
              <div class="legend-item"><span class="legend-dot" style="background:#16a34a"></span>Outside Temp</div>
              <div class="legend-item"><span class="legend-dot" style="background:#0369a1"></span>Pressure÷10</div>
              <div class="legend-item"><span class="legend-dot" style="background:#d97706"></span>Methane÷100</div>
              <div class="legend-item"><span class="legend-dot" style="background:#4ade80"></span>Level %</div>
            </div>
          </div>
          <div class="chart-wrapper">
            <canvas id="live-chart"></canvas>
          </div>

          <!-- Historical Readings Table -->
          <div class="history-table-section">
            <div class="history-toolbar">
              <div class="history-toolbar__title">Historical Readings Log</div>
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
  `;

  _wireEvents(onLogout);
  _startClock();
  _initChart();

  // Subscribe to Connection Manager
  _unsubs.push(connMgr.onStateChange(_onStateChange));
  _unsubs.push(connMgr.onTelemetry(_handleNewPacket));
  _unsubs.push(connMgr.onHistory(_handleHistoryRecord));
  _unsubs.push(connMgr.onCommandProgress(_handleCommandProgress));

  // Start Connection Manager (Primary: Wi-Fi + Firebase)
  connMgr.start().then(() => {
    _historyLoading = false;
    _renderHistoryTable();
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
  if (canvas) {
    initChart(canvas);
  }
}

// ---- Event wiring ----
function _wireEvents(onLogout) {
  document.getElementById('topbar-hamburger')?.addEventListener('click', _toggleSidebar);
  document.getElementById('sidebar-overlay')?.addEventListener('click', _closeSidebar);

  document.querySelectorAll('[data-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-section]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      _closeSidebar();
      const target = document.getElementById(`section-${btn.dataset.section}`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  document.getElementById('btn-logout')?.addEventListener('click', () => {
    cleanupDashboard();
    destroyChart();
    onLogout();
  });

  // Primary Mode: Firebase Cloud
  document.getElementById('btn-connect-firebase')?.addEventListener('click', _doConnectFirebase);

  // Backup Mode: USB Serial
  document.getElementById('btn-connect-port')?.addEventListener('click', _doConnectPort);
  document.getElementById('btn-disconnect')?.addEventListener('click', _doDisconnectPort);
  document.getElementById('btn-retry')?.addEventListener('click', _doRetryConnection);

  // Drum height config
  document.getElementById('drum-height-input')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isNaN(v) && v > 0) {
      drumHeight = v;
      if (sensorData) _updateUI(sensorData, false);
      _renderHistoryTable();
    }
  });

  // Upload interval config
  document.getElementById('upload-interval-select')?.addEventListener('change', async (e) => {
    const ms = Number(e.target.value);
    try {
      await connMgr.updateUploadInterval(ms);
      showToast(`Upload interval set to ${ms / 1000}s`, 'success');
    } catch (err) {
      showToast(`Could not update upload interval: ${err.message}`, 'error');
    }
  });

  // History sorting & filtering
  document.getElementById('history-sort-select')?.addEventListener('change', (e) => {
    _historySort = e.target.value;
    _renderHistoryTable();
  });
  document.getElementById('btn-history-filter')?.addEventListener('click', _applyHistoryDateFilter);
  document.getElementById('btn-history-reset')?.addEventListener('click', _resetHistoryFilter);
  document.getElementById('btn-load-older')?.addEventListener('click', _loadOlderHistory);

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
  if (res.ok) {
    showToast('Switched to Wi-Fi + Firebase Cloud (Primary).', 'success');
  } else {
    showToast(res.error || 'Firebase connection failed.', 'error', 5000);
  }
  _renderHistoryTable();
}

async function _doConnectPort() {
  const btnConnect = document.getElementById('btn-connect-port');
  if (btnConnect) btnConnect.disabled = true;
  try {
    const success = await connMgr.connectUsbBackup();
    if (success) {
      showToast('ESP32 connected via USB Serial (Backup Mode)!', 'success');
    } else {
      showToast('Could not open Serial Port. Close Arduino Monitor & retry.', 'error');
    }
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
  if (st.activeMode === 'serial') {
    await _doConnectPort();
  } else {
    await _doConnectFirebase();
  }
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

  // Connection Grid Fields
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
    if (st.wifiConnected === true) {
      ciWifi.textContent = st.wifiRssi !== null ? `Wi-Fi Connected (${st.wifiRssi} dBm)` : 'Wi-Fi Connected';
    } else if (st.wifiConnected === false) {
      ciWifi.textContent = 'Wi-Fi Disconnected';
    } else {
      ciWifi.textContent = st.activeMode === 'serial' ? 'USB Mode Active' : 'Awaiting ESP32';
    }
  }

  if (ciFirebase) {
    if (st.firebaseAuth === 'unconfigured') ciFirebase.textContent = 'Not Configured';
    else if (st.firebaseAuth === 'failed') ciFirebase.textContent = 'Firebase Authentication Failed';
    else if (st.firebaseAuth === 'authenticating') ciFirebase.textContent = 'Authenticating…';
    else if (st.firebaseConnected) ciFirebase.textContent = 'Firebase Connected';
    else ciFirebase.textContent = st.activeMode === 'serial' ? 'Paused (USB Active)' : 'Firebase Disconnected';
  }

  if (ciEsp32) {
    ciEsp32.textContent = st.esp32Online ? 'ESP32 Online' : 'ESP32 Offline';
  }

  if (ciUsb) {
    ciUsb.textContent = st.usbConnected ? 'USB Connected' : 'USB Disconnected';
  }

  if (ciStatus) {
    if (st.uploadStatus === 'uploading') ciStatus.textContent = 'Data Uploading';
    else if (st.uploadStatus === 'success') ciStatus.textContent = 'Data Upload Successful';
    else if (st.uploadStatus === 'error') ciStatus.textContent = 'Upload Error';
    else ciStatus.textContent = st.esp32Online ? 'Listening for Telemetry' : 'Idle';
  }

  if (ciCmd) {
    const map = {
      idle: 'Idle',
      pending: 'Command Pending',
      received: 'Command Received',
      executing: 'Command Executing',
      executed: 'Command Executed',
      failed: 'Command Failed',
    };
    ciCmd.textContent = map[st.commandStatus] || 'Idle';
  }

  if (ciLast) {
    ciLast.textContent = st.lastDataTime ? formatTime(new Date(st.lastDataTime)) : '—';
  }
  if (ciCount) {
    ciCount.textContent = String(st.packetCount || 0);
  }
  if (intervalSelect && st.uploadIntervalMs) {
    const val = String(st.uploadIntervalMs);
    if ([...intervalSelect.options].some((o) => o.value === val)) {
      intervalSelect.value = val;
    }
  }

  // USB button visibility
  if (st.usbConnected) {
    btnConnectUsb?.classList.add('hidden');
    btnDisconnectUsb?.classList.remove('hidden');
  } else {
    btnConnectUsb?.classList.remove('hidden');
    btnDisconnectUsb?.classList.add('hidden');
  }

  // Top-level Status Badge, Sidebar & Summary
  if (st.activeMode === 'serial' && st.usbConnected) {
    if (badge) {
      badge.className = 'connection-status-badge connected';
      badge.innerHTML = `${icons.connect} USB CONNECTED (BACKUP)`;
    }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connected"></span><span>ONLINE (USB)</span>`;
    if (sideIp) sideIp.textContent = 'USB SERIAL (115200)';
    if (topSubtitle) topSubtitle.textContent = 'Continuous Real-Time Biogas Monitoring (USB Serial Backup Mode)';
    if (sumStatus) { sumStatus.textContent = 'ONLINE'; sumStatus.className = 'summary-card__value green'; }
    if (sumStatusSub) sumStatusSub.textContent = 'USB Serial (115200)';
  } else if (st.activeMode === 'firebase' && st.firebaseConnected && st.esp32Online) {
    if (badge) {
      badge.className = 'connection-status-badge connected';
      badge.innerHTML = `${icons.activity} FIREBASE + ESP32 ONLINE`;
    }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connected"></span><span>ONLINE (CLOUD)</span>`;
    if (sideIp) sideIp.textContent = st.wifiRssi !== null ? `WIFI (${st.wifiRssi} dBm)` : 'WIFI + FIREBASE';
    if (topSubtitle) topSubtitle.textContent = 'Continuous Real-Time Biogas Monitoring (Wi-Fi + Firebase Cloud Primary)';
    if (sumStatus) { sumStatus.textContent = 'ONLINE'; sumStatus.className = 'summary-card__value green'; }
    if (sumStatusSub) sumStatusSub.textContent = 'Wi-Fi + Firebase Cloud';
  } else if (st.activeMode === 'firebase' && st.firebaseConnected && !st.esp32Online) {
    if (badge) {
      badge.className = 'connection-status-badge connecting';
      badge.innerHTML = `FIREBASE CONNECTED · ESP32 OFFLINE`;
    }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connecting"></span><span>ESP32 OFFLINE</span>`;
    if (sideIp) sideIp.textContent = 'FIREBASE READY';
    if (sumStatus) { sumStatus.textContent = 'OFFLINE'; sumStatus.className = 'summary-card__value red'; }
    if (sumStatusSub) sumStatusSub.textContent = 'Firebase connected • ESP32 offline';
  } else if (st.firebaseAuth === 'authenticating') {
    if (badge) {
      badge.className = 'connection-status-badge connecting';
      badge.innerHTML = `<span class="loading-spinner"></span> CONNECTING FIREBASE…`;
    }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot connecting"></span><span>CONNECTING</span>`;
    if (sumStatus) { sumStatus.textContent = 'CONNECTING'; sumStatus.className = 'summary-card__value yellow'; }
    if (sumStatusSub) sumStatusSub.textContent = 'Authenticating with Firebase…';
  } else {
    if (badge) {
      badge.className = 'connection-status-badge disconnected';
      badge.innerHTML = st.firebaseAuth === 'failed' ? 'AUTH FAILED' : 'DISCONNECTED';
    }
    if (sideStatus) sideStatus.innerHTML = `<span class="status-dot disconnected"></span><span>DISCONNECTED</span>`;
    if (sideIp) sideIp.textContent = st.activeMode === 'firebase' ? 'FIREBASE OFFLINE' : 'DISCONNECTED';
    if (sumStatus) { sumStatus.textContent = 'OFFLINE'; sumStatus.className = 'summary-card__value red'; }
    if (sumStatusSub) sumStatusSub.textContent = st.lastError || 'Disconnected';
  }

  // Error panel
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
}

function _handleHistoryRecord(packet) {
  if (!packet || !packet.timestamp) return;
  const key = packet.recordId || String(packet.timestamp);
  if (_historyMap.has(key)) return;

  _historyMap.set(key, packet);
  if (_oldestLoadedTs === null || packet.timestamp < _oldestLoadedTs) {
    _oldestLoadedTs = packet.timestamp;
  }

  const fill = calcFillPercent(packet.distance, drumHeight);
  pushDataPoint(packet, fill);
  _historyLoading = false;
  _renderHistoryTable();
}

function _handleCommandProgress(info) {
  if (info.stage === 'executed' && info.actuators) {
    _syncControlState('stirrer', Boolean(info.actuators.stirrer));
    _syncControlState('grinder', Boolean(info.actuators.grinder));
    _syncValveState(Boolean(info.actuators.outlet));
  }
}

// ---- History Table Rendering, Sorting, Filtering & Pagination ----
function _renderHistoryTable() {
  const tbody = document.getElementById('history-table-body');
  if (!tbody) return;

  if (_historyLoading && _historyMap.size === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="history-empty">Loading historical readings…</td></tr>`;
    return;
  }

  if (_historyError && _historyMap.size === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="history-empty">${_escapeHtml(_historyError)}</td></tr>`;
    return;
  }

  let rows = Array.from(_historyMap.values());

  if (_historyDateFilter) {
    rows = rows.filter((r) => {
      const d = new Date(r.timestamp);
      const localYmd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return localYmd === _historyDateFilter;
    });
  }

  if (_historySort === 'oldest') {
    rows.sort((a, b) => a.timestamp - b.timestamp);
  } else if (_historySort === 'methane_desc') {
    rows.sort((a, b) => b.methane - a.methane);
  } else if (_historySort === 'slurry_desc') {
    rows.sort((a, b) => calcFillPercent(b.distance, drumHeight) - calcFillPercent(a.distance, drumHeight));
  } else {
    rows.sort((a, b) => b.timestamp - a.timestamp);
  }

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="history-empty">No historical readings found. Connect ESP32 via Wi-Fi + Firebase or USB Serial.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.slice(0, 100).map((r) => {
    const fill = calcFillPercent(r.distance, drumHeight);
    const srcLabel = r.source === 'serial' ? 'USB' : 'Firebase';
    return `
      <tr>
        <td class="mono">${formatDateTime(new Date(r.timestamp))}</td>
        <td>${fmt(fill)}%</td>
        <td>${fmt(r.distance)} cm</td>
        <td>${fmt(r.methane, 0)} ADC</td>
        <td>${fmt(r.pressure)} hPa</td>
        <td>${fmt(r.slurryTemp)} °C</td>
        <td>${fmt(r.outsideTemp)} °C</td>
        <td>${fmt(r.humidity, 0)}%</td>
        <td><span class="source-pill ${r.source === 'serial' ? 'usb' : 'cloud'}">${srcLabel}</span></td>
      </tr>
    `;
  }).join('');
}

async function _applyHistoryDateFilter() {
  const input = document.getElementById('history-date-filter');
  const val = input?.value || '';
  _historyDateFilter = val;
  if (!val) {
    _renderHistoryTable();
    return;
  }

  const startTs = new Date(`${val}T00:00:00`).getTime();
  const endTs = new Date(`${val}T23:59:59.999`).getTime();
  if (connMgr.getState().activeMode === 'firebase') {
    try {
      const records = await connMgr.loadHistoryPage({ startTs, endTs, limit: 100 });
      records.forEach((rec) => {
        const key = rec.recordId || String(rec.timestamp);
        if (!_historyMap.has(key)) _historyMap.set(key, rec);
      });
    } catch (err) {
      showToast(`History filter error: ${err.message}`, 'error');
    }
  }
  _renderHistoryTable();
}

function _resetHistoryFilter() {
  _historyDateFilter = '';
  const input = document.getElementById('history-date-filter');
  if (input) input.value = '';
  _renderHistoryTable();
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
        if (_oldestLoadedTs === null || rec.timestamp < _oldestLoadedTs) {
          _oldestLoadedTs = rec.timestamp;
        }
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
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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
  if (fillBar) {
    fillBar.style.width = `${fill}%`;
    fillBar.className = `fill-progress__fill ${_fillClass(fill)}`;
  }
  if (tankFill) {
    tankFill.style.height = `${fill}%`;
    tankFill.className = `tank-fill ${_fillClass(fill)}`;
  }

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

  if (pushChart) {
    pushDataPoint(data, fill);
  }
}

function _fillClass(pct) {
  if (pct >= 90) return 'danger';
  if (pct >= 70) return 'warning';
  return '';
}

function _setCardStatus(cardId, statusClass) {
  const card = document.getElementById(cardId);
  if (!card) return;
  card.className = card.className
    .replace(/status-(normal|warning|danger)/g, '')
    .trim() + ` status-${statusClass}`;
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

// ---- Control Action Handlers (Only show SUCCESS after ESP32 confirms execution!) ----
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
