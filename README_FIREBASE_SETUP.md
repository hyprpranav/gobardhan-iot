# GOBARdhan — Complete Wi-Fi, Firebase Cloud & USB Serial Setup Guide

## 1. Architecture Overview

GOBARdhan operates in a **Dual-Mode Bidirectional Architecture** while preserving the existing UI, sensor pinout, and 3 actuator controls:

- **MODE 1 (Primary): Wi-Fi + Firebase Cloud**
  - `ESP32 → Wi-Fi → Firebase Realtime Database → Website` (real-time listeners, zero polling)
  - `Website → Firebase RTDB (/commands/pending) → ESP32 SSE Stream → Hardware Execution → /commands/executed → Website`
- **MODE 2 (Backup): USB Web Serial (115200 Baud)**
  - `ESP32 → USB Cable → Web Serial API → Website`
  - Used automatically or manually whenever Wi-Fi or Firebase is unavailable.
  - Managed by `src/connectionManager.js` to prevent conflicting simultaneous streams or duplicate chart/table records.

---

## 2. Step-by-Step New Firebase Project Setup

### Step 1: Create a New Firebase Project
1. Go to the [Firebase Console](https://console.firebase.google.com/).
2. Click **Add project** (e.g., `gobardhan-iot-prod`).
3. Disable or enable Google Analytics as preferred, then click **Create project**.

### Step 2: Enable Firebase Authentication
1. In the left sidebar, go to **Build → Authentication** and click **Get started**.
2. Under the **Sign-in method** tab:
   - Enable **Anonymous** (used by the web dashboard after login).
   - Enable **Email/Password** (used by the ESP32 device identity).
3. Go to the **Users** tab and click **Add user** to create the dedicated ESP32 device account:
   - **Email:** `esp32_01@gobardhan.local`
   - **Password:** Choose a strong device password (you will put this in `esp32/secrets.h`).
   > This separates ESP32 telemetry writes from dashboard user command writes in the security rules.

### Step 3: Create & Configure Firebase Realtime Database
1. In the left sidebar, go to **Build → Realtime Database** and click **Create Database**.
2. Choose your closest region (e.g., `asia-southeast1` or `us-central1`).
3. Start in **Locked mode** (recommended).
4. Copy the **Database URL** shown at the top (e.g., `https://your-project-id-default-rtdb.firebaseio.com` or `https://your-project-id-default-rtdb.asia-southeast1.firebasedatabase.app`).
5. Go to the **Rules** tab, paste the full contents of [`database.rules.json`](./database.rules.json), and click **Publish**.

### Step 4: Register a Web App & Obtain Credentials
1. Click the **Gear icon (Project Overview → Project settings)**.
2. Under **Your apps**, click the **Web (`</>`)** icon, name it `GOBARdhan Dashboard`, and click **Register app**.
3. Copy these 5 values from the `firebaseConfig` object:
   - `apiKey`
   - `authDomain`
   - `projectId`
   - `databaseURL`
   - `appId`

---

## 3. Website Configuration

### Option A: Using `.env` (Recommended — keeps credentials out of source files)
1. Copy `.env.example` to `.env` in the project root:
   ```bash
   cp .env.example .env
   ```
2. Fill in your 5 Firebase values in `.env`:
   ```env
   VITE_FIREBASE_API_KEY=your_api_key
   VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=your-project-id
   VITE_FIREBASE_DATABASE_URL=https://your-project-id-default-rtdb.firebaseio.com
   VITE_FIREBASE_APP_ID=1:123456789:web:abcdef
   VITE_GOBARDHAN_DEVICE_ID=esp32_01
   ```
3. Run the app:
   ```bash
   npm install
   npm run dev
   ```

### Option B: Directly in `src/firebaseConfig.js`
Replace the `YOUR_...` fallback strings in `src/firebaseConfig.js` if not using `.env`.

---

## 4. Required Arduino IDE Libraries (ESP32)

Install the following libraries via **Arduino IDE → Tools → Manage Libraries**:

| Library | Recommended Version | Purpose |
|---|---|---|
| **FirebaseClient** (by Mobizt) | `v2.x` (latest, e.g. `2.1.x` / `2.2.x`) | Actively maintained async Firebase RTDB + Auth + SSE stream |
| **ArduinoJson** (by Benoit Blanchon) | `v6.21+` or `v7.x` | Telemetry & command JSON serialization |
| **Adafruit BMP085 Library** | `1.2.x` | BMP180 pressure sensor (I2C SDA=21, SCL=22) |
| **DHT sensor library** (by Adafruit) | `1.4.x` | DHT11 ambient temperature & humidity (Pin 19) |
| **Adafruit Unified Sensor** | `1.1.x` | Required dependency for DHT |
| **OneWire** (by Paul Stoffregen) | `2.3.x` | 1-Wire bus for DS18B20 |
| **DallasTemperature** | `3.9.x`+ | DS18B20 slurry temperature probe (Pin 4) |

**Board Package:** `esp32` by Espressif Systems (v2.0.14+ or v3.x).

---

## 5. ESP32 Wi-Fi & Firebase Configuration (`esp32/secrets.h`)

Open [`esp32/secrets.h`](./esp32/secrets.h) and set:
```cpp
#define WIFI_SSID                "YOUR_WIFI_SSID"
#define WIFI_PASSWORD            "YOUR_WIFI_PASSWORD"
#define FIREBASE_API_KEY         "YOUR_FIREBASE_API_KEY"
#define FIREBASE_DATABASE_URL    "https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com"
#define FIREBASE_DEVICE_EMAIL    "esp32_01@gobardhan.local"
#define FIREBASE_DEVICE_PASSWORD "YOUR_DEVICE_ACCOUNT_PASSWORD"
#define DEVICE_ID                "esp32_01"
```

Then flash [`esp32/gobardhan_esp32.ino`](./esp32/gobardhan_esp32.ino) to the Master ESP32 at **115200 baud**.
*(The Secondary Stepper ESP32 continues running `esp32/gobardhan_stepper_esp32.ino` unchanged.)*

---

## 6. Firebase Realtime Database Structure

```text
GOBARdhan/
  devices/
    esp32_01/
      status/
        connection: "online"
        last_seen: 1764470000000
        wifi_rssi: -58
        wifi_connected: true
      sensors/
        latest/
          timestamp: 1764470000000
          device_id: "esp32_01"
          actuators: { stirrer: false, grinder: false, outlet: false }
          readings:
            distance:     { sensor_name, sensor_value, unit: "cm",  timestamp, device_id, status }
            methane:      { sensor_name, sensor_value, unit: "ADC", timestamp, device_id, status }
            pressure:     { sensor_name, sensor_value, unit: "hPa", timestamp, device_id, status }
            outside_temp: { sensor_name, sensor_value, unit: "C",   timestamp, device_id, status }
            humidity:     { sensor_name, sensor_value, unit: "%",   timestamp, device_id, status }
            slurry_temp:  { sensor_name, sensor_value, unit: "C",   timestamp, device_id, status }
        history/
          <unix_epoch_ms>/
            timestamp, device_id, actuators, readings
      commands/
        pending/<command_id>:      { command_id, device_id, command, status: "pending", created_at }
        acknowledged/<command_id>: { command_id, device_id, command, status: "executing", received_at }
        executed/<command_id>:     { command_id, device_id, command, status: "success"|"failed", executed_at, message, actuators }
      system/
        firmware_version, uptime, last_error, free_heap
      configuration/
        upload_interval: 5000
```

---

## 7. 12-Step Connection & Validation Testing Guide

1. **TEST 1 — ESP32 Wi-Fi Connection:** Open Arduino Serial Monitor at `115200` baud; verify `[BOOT] ESP32 INITIALIZED`, `[WIFI] CONNECTING`, and `[WIFI] CONNECTED`.
2. **TEST 2 — Firebase Authentication:** Verify `[FIREBASE] INITIALIZING` followed by `[FIREBASE] AUTHENTICATED`.
3. **TEST 3 — Sensor Data Upload:** Verify `[SENSOR] READING SUCCESS` and `[UPLOAD] SUCCESS`, and confirm data appears under `GOBARdhan/devices/esp32_01/sensors/latest` and `history` in Firebase Console.
4. **TEST 4 — Real-Time Dashboard:** Open the website, log in (`admin` / `admin123`), and verify sensor cards & chart update automatically without refreshing.
5. **TEST 5 — Historical Data:** Verify rows appear in the **Historical Readings Log** table, sort works, and **Load Older** / date filtering work without duplicate rows.
6. **TEST 6 — Website → ESP32:** Click **Stirrer**, **Grinder**, and **Outlet Valve** (confirming modal); verify ESP32 prints `[COMMAND] RECEIVED` and `[COMMAND] EXECUTED` and activates GPIO 25/26, GPIO 15, and GPIO 23.
7. **TEST 7 — ESP32 → Website:** Verify the dashboard only displays `... confirmed` success toast AFTER `commands/executed/<id>` returns `status: "success"`.
8. **TEST 8 — Wi-Fi Failure:** Turn off the Wi-Fi hotspot/router; verify ESP32 prints `[ERROR] CONNECTION FAILED`, continues `[SENSOR] READING SUCCESS`, and buffers snapshots in RAM (`offlineBuffer`).
9. **TEST 9 — USB Backup:** Close Arduino Serial Monitor, click **CONNECT ESP32 (USB BACKUP)** in Chrome/Edge, select the COM port, and verify live sensor telemetry and all 3 control buttons work over USB.
10. **TEST 10 — Recovery:** Turn Wi-Fi back on; verify ESP32 reconnects automatically, flushes buffered records to `sensors/history/<epochMs>`, and website Primary Mode resumes cleanly.
11. **TEST 11 — Firebase Security:** Verify unauthenticated `curl https://<db-url>/GOBARdhan.json` returns `Permission denied`, and verify website anonymous users cannot overwrite `sensors/history` or `sensors/latest`.
12. **TEST 12 — Duplicate Prevention:** Disconnect/reconnect internet on the dashboard or ESP32; verify commands in `commands/executed` do not re-execute and table/chart rows do not duplicate.

---

## 8. Troubleshooting Guide

- **`Firebase Authentication Failed` / `auth/operation-not-allowed`:** Enable **Anonymous** sign-in under Firebase Console → Authentication → Sign-in method.
- **ESP32 `HTTP 400` during auth:** Verify **Email/Password** provider is enabled AND `esp32_01@gobardhan.local` exists under Authentication → Users with the matching password in `esp32/secrets.h`.
- **`PERMISSION_DENIED` on ESP32 uploads:** Ensure `database.rules.json` is published, `DEVICE_ID` matches the email prefix (`esp32_01@gobardhan.local`), and NTP has synced (rules require `timestamp >= 1700000000000`).
- **ESP32 stays `ESP32 Offline` on website:** Check Serial Monitor for NTP/Wi-Fi/Firebase errors; if ESP32 cannot reach `pool.ntp.org`, verify router DNS/UDP port 123.
- **USB Backup `Could Not Open Port`:** Close Arduino IDE Serial Monitor (Windows locks COM ports to one app) and use Google Chrome or Microsoft Edge.
