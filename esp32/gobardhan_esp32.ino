/*
 * ============================================================
 * GOBARDHAN — Smart Biogas Monitoring & Slurry Management
 * ESP32 Master Firmware v4.0 — Dual-Mode (Wi-Fi + Firebase Primary & USB Serial Backup)
 * ============================================================
 *
 * Preserved Hardware Pinout (Master ESP32):
 *   - HC-SR04 Ultrasonic: Trig=5, Echo=18
 *   - MQ-4 Gas Sensor:    Analog Pin 34 (ADC1)
 *   - BMP180:             I2C SDA=21, SCL=22
 *   - DHT11:              Pin 19
 *   - DS18B20:            Pin 4
 *   - Outlet Valve Relay: Pin 23 (Active-LOW: LOW=OPEN, HIGH=CLOSED)
 *   - Grinder Relay:      Pin 15 (Active-LOW: LOW=ON,   HIGH=OFF)
 *   - Stepper Trigger:    Pin 25 (Mirrored on Pin 26)
 *   - Status Onboard LED: Pin 2
 *
 * Required Arduino IDE Libraries:
 *   1. FirebaseClient by Mobizt (v2.x)
 *   2. ArduinoJson by Benoit Blanchon (v6.21+ or v7.x)
 *   3. Adafruit BMP085 Library
 *   4. DHT sensor library (Adafruit) + Adafruit Unified Sensor
 *   5. OneWire + DallasTemperature
 * ============================================================
 */

#define ENABLE_USER_AUTH
#define ENABLE_DATABASE

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <sys/time.h>
#include <time.h>

#include <FirebaseClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Adafruit_BMP085.h>
#include <DHT.h>
#include <OneWire.h>
#include <DallasTemperature.h>

#if defined(__has_include) && __has_include("secrets.h")
  #include "secrets.h"
#else
  // Built-in configuration when secrets.h is not in the same sketch folder
  #define WIFI_SSID                "ECE_Network_AP"
  #define WIFI_PASSWORD            "ECE_Netlab@77"
  #define FIREBASE_API_KEY         "AIzaSyClHJ3cKGN8gbm3_kwCjDMfEQpykn9lhTE"
  #define FIREBASE_DATABASE_URL    "https://gobardhan-iot-default-rtdb.asia-southeast1.firebasedatabase.app"
  #define FIREBASE_DEVICE_EMAIL    "esp32_01@gobardhan.local"
  #define FIREBASE_DEVICE_PASSWORD "927624BEC066"
  #define DEVICE_ID                "esp32_01"
  #define FIRMWARE_VERSION         "4.0-WIFI-FIREBASE"
#endif

// ============================================================
// Relay Polarity Configuration (Active-LOW)
// ============================================================
#define RELAY_ON                LOW
#define RELAY_OFF               HIGH

// ============================================================
// GPIO Pin Definitions (Preserved from v3.0)
// ============================================================
#define PIN_LED_BUILTIN         2
#define PIN_TRIG                5
#define PIN_ECHO                18
#define PIN_MQ4                 34
#define PIN_DHT                 19
#define DHT_TYPE                DHT11
#define PIN_DS18B20             4
#define PIN_RELAY_OUTLET        23
#define PIN_GRINDER             15
#define PIN_STEPPER_TRIGGER     25
#define PIN_STEPPER_TRIGGER_ALT 26

// ============================================================
// Intervals & Limits
// ============================================================
static const unsigned long SAMPLE_INTERVAL_MS       = 1500;
static const unsigned long WIFI_CONNECT_TIMEOUT_MS  = 12000;
static const unsigned long WIFI_RETRY_INTERVAL_MS   = 15000;
static const unsigned long STREAM_RETRY_INTERVAL_MS = 5000;
static const unsigned long FLUSH_INTERVAL_MS        = 1200;
static const unsigned long CONFIG_POLL_INTERVAL_MS  = 60000;
static const uint64_t      MIN_VALID_EPOCH_MS       = 1700000000000ULL;

unsigned long uploadIntervalMs = 5000;

// ============================================================
// Actuator State
// ============================================================
bool stirrerOn  = false;
bool grinderOn  = false;
bool outletOpen = false;

// ============================================================
// Sensor Objects & Cache
// ============================================================
Adafruit_BMP085   bmp;
DHT               dht(PIN_DHT, DHT_TYPE);
OneWire           oneWire(PIN_DS18B20);
DallasTemperature ds18b20(&oneWire);
bool              bmpInitialized = false;

struct SensorCache {
  float distance         = 0.0f;
  int   methane          = 0;
  float pressure         = 1013.25f;
  float outsideTemp      = 0.0f;
  float humidity         = 0.0f;
  float slurryTemp       = 0.0f;
  bool  distanceValid    = false;
  bool  methaneValid     = false;
  bool  pressureValid    = false;
  bool  outsideTempValid = false;
  bool  humidityValid    = false;
  bool  slurryTempValid  = false;
} cache;

// ============================================================
// Offline Circular Buffer (Bounded RAM Footprint)
// ============================================================
#define OFFLINE_BUFFER_CAPACITY 20

struct TelemetrySnapshot {
  uint64_t timestampMs;
  float    distance;
  int      methane;
  float    pressure;
  float    outsideTemp;
  float    humidity;
  float    slurryTemp;
  bool     distanceValid;
  bool     methaneValid;
  bool     pressureValid;
  bool     outsideTempValid;
  bool     humidityValid;
  bool     slurryTempValid;
  bool     stirrer;
  bool     grinder;
  bool     outlet;
};

TelemetrySnapshot offlineBuffer[OFFLINE_BUFFER_CAPACITY];
int bufferHead  = 0;
int bufferCount = 0;

// ============================================================
// Command Deduplication Cache & Pending Queue
// ============================================================
#define CMD_CACHE_SIZE 16
#define CMD_QUEUE_SIZE 8
String processedCommandIds[CMD_CACHE_SIZE];
int    cmdCacheIdx = 0;

struct PendingCommand {
  String commandId;
  String command;
};
PendingCommand cmdQueue[CMD_QUEUE_SIZE];
int cmdQueueHead  = 0;
int cmdQueueCount = 0;

// ArduinoJson v6 / v7 compatibility helper
#if ARDUINOJSON_VERSION_MAJOR >= 7
  #define JSON_CREATE_OBJ(parent, key) (parent)[key].to<JsonObject>()
#else
  #define JSON_CREATE_OBJ(parent, key) (parent).createNestedObject(key)
#endif

// ============================================================
// Wi-Fi & Firebase Objects (FirebaseClient v2.2.13)
// ============================================================
WiFiClientSecure sslClient;
WiFiClientSecure streamSslClient;

using AsyncClient = AsyncClientClass;
AsyncClient aClient(sslClient);
AsyncClient streamClient(streamSslClient);

UserAuth         userAuth(FIREBASE_API_KEY, FIREBASE_DEVICE_EMAIL, FIREBASE_DEVICE_PASSWORD, 3000);
FirebaseApp      app;
RealtimeDatabase Database;

enum WifiState {
  WIFI_STATE_IDLE,
  WIFI_STATE_CONNECTING,
  WIFI_STATE_CONNECTED,
  WIFI_STATE_BACKOFF
};

WifiState     wifiState            = WIFI_STATE_IDLE;
unsigned long wifiAttemptStartMs   = 0;
unsigned long wifiLastRetryMs      = 0;
bool          ntpConfigured        = false;
bool          firebaseInitialized  = false;
bool          firebaseAuthedLogged = false;
bool          streamStarted        = false;
unsigned long lastStreamAttemptMs  = 0;
unsigned long lastSampleMs         = 0;
unsigned long lastUploadMs         = 0;
unsigned long lastFlushMs          = 0;
unsigned long lastConfigPollMs     = 0;
String        lastErrorMsg         = "";
String        serialInputBuffer    = "";

// ============================================================
// Forward Declarations
// ============================================================
void firebaseResultCallback(AsyncResult &aResult);
void commandStreamCallback(AsyncResult &aResult);
void configResultCallback(AsyncResult &aResult);

// ============================================================
// Helpers: Config Validation & NTP Epoch ms
// ============================================================
bool isPlaceholder(const char* val) {
  if (!val || strlen(val) == 0) return true;
  return strncmp(val, "YOUR_", 5) == 0 || strstr(val, "YOUR_PROJECT_ID") != nullptr;
}

bool isWifiConfigured() {
  return !isPlaceholder(WIFI_SSID) && !isPlaceholder(WIFI_PASSWORD);
}

bool isFirebaseConfigured() {
  return !isPlaceholder(FIREBASE_API_KEY)
      && !isPlaceholder(FIREBASE_DATABASE_URL)
      && !isPlaceholder(FIREBASE_DEVICE_EMAIL)
      && !isPlaceholder(FIREBASE_DEVICE_PASSWORD);
}

uint64_t getUnixEpochMs() {
  struct timeval tv;
  if (gettimeofday(&tv, nullptr) != 0) return 0;
  if (tv.tv_sec < 1700000000L) return 0; // NTP not synced yet
  return ((uint64_t)tv.tv_sec * 1000ULL) + ((uint64_t)tv.tv_usec / 1000ULL);
}

String deviceBasePath() {
  return String("/GOBARdhan/devices/") + DEVICE_ID;
}

// ============================================================
// Actuator Execution (Preserved Hardware Pin Logic)
// ============================================================
void executeStirrer(bool state) {
  stirrerOn = state;
  pinMode(PIN_STEPPER_TRIGGER, OUTPUT);
  pinMode(PIN_STEPPER_TRIGGER_ALT, OUTPUT);
  digitalWrite(PIN_STEPPER_TRIGGER, state ? HIGH : LOW);
  digitalWrite(PIN_STEPPER_TRIGGER_ALT, state ? HIGH : LOW);
  digitalWrite(PIN_LED_BUILTIN, state ? HIGH : LOW);
}

void executeGrinder(bool state) {
  grinderOn = state;
  pinMode(PIN_GRINDER, OUTPUT);
  digitalWrite(PIN_GRINDER, state ? RELAY_ON : RELAY_OFF);
}

void executeOutlet(bool state) {
  outletOpen = state;
  pinMode(PIN_RELAY_OUTLET, OUTPUT);
  digitalWrite(PIN_RELAY_OUTLET, state ? RELAY_ON : RELAY_OFF);
}

bool runHardwareCommand(const String& cmd, String& outMessage) {
  if (cmd == "stirrerOn") {
    executeStirrer(true);
    outMessage = "Stirrer triggered ON (GPIO 25/26 HIGH)";
    return true;
  }
  if (cmd == "stirrerOff") {
    executeStirrer(false);
    outMessage = "Stirrer turned OFF (GPIO 25/26 LOW)";
    return true;
  }
  if (cmd == "grinderOn") {
    executeGrinder(true);
    outMessage = "Grinder relay engaged (GPIO 15)";
    return true;
  }
  if (cmd == "grinderOff") {
    executeGrinder(false);
    outMessage = "Grinder relay disengaged (GPIO 15)";
    return true;
  }
  if (cmd == "outletOpen") {
    executeOutlet(true);
    outMessage = "Outlet gate valve OPENED (GPIO 23)";
    return true;
  }
  if (cmd == "outletClose") {
    executeOutlet(false);
    outMessage = "Outlet gate valve CLOSED (GPIO 23)";
    return true;
  }
  outMessage = String("Unknown command: ") + cmd;
  return false;
}

// ============================================================
// Command Deduplication
// ============================================================
bool wasCommandProcessed(const String& cmdId) {
  if (cmdId.length() == 0) return true;
  for (int i = 0; i < CMD_CACHE_SIZE; i++) {
    if (processedCommandIds[i] == cmdId) return true;
  }
  return false;
}

void markCommandProcessed(const String& cmdId) {
  processedCommandIds[cmdCacheIdx] = cmdId;
  cmdCacheIdx = (cmdCacheIdx + 1) % CMD_CACHE_SIZE;
}

// ============================================================
// Sensor Reading & Validation
// ============================================================
float readUltrasonic() {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);

  long duration = pulseIn(PIN_ECHO, HIGH, 30000);
  if (duration == 0) return -1.0f;
  return (float)(duration * 0.034f / 2.0f);
}

// Multi-sample trimmed average for MQ-4 on ADC1 (GPIO 34) to suppress Wi-Fi TX RF/rail spikes
int readMethaneADC() {
  const int NUM_SAMPLES = 16;
  int samples[NUM_SAMPLES];
  for (int i = 0; i < NUM_SAMPLES; i++) {
    samples[i] = analogRead(PIN_MQ4);
    delayMicroseconds(250);
  }
  // Simple insertion sort to discard 2 lowest and 2 highest outliers
  for (int i = 1; i < NUM_SAMPLES; i++) {
    int key = samples[i];
    int j = i - 1;
    while (j >= 0 && samples[j] > key) {
      samples[j + 1] = samples[j];
      j--;
    }
    samples[j + 1] = key;
  }
  long sum = 0;
  for (int i = 2; i < NUM_SAMPLES - 2; i++) {
    sum += samples[i];
  }
  return (int)(sum / (NUM_SAMPLES - 4));
}

void readAllSensors() {
  bool anyValid = false;

  // 1. HC-SR04 Ultrasonic
  float dist = readUltrasonic();
  if (!isnan(dist) && dist > 0.0f && dist <= 500.0f) {
    cache.distance      = dist;
    cache.distanceValid = true;
    anyValid            = true;
  } else {
    cache.distanceValid = false;
  }

  // 2. MQ-4 Methane (ADC1 GPIO 34, trimmed multi-sample)
  int mq4 = readMethaneADC();
  if (mq4 >= 0 && mq4 <= 4095) {
    cache.methane      = mq4;
    cache.methaneValid = true;
    anyValid           = true;
  } else {
    cache.methaneValid = false;
  }

  // 3. BMP180 Barometric Pressure
  if (bmpInitialized) {
    float pPa = bmp.readPressure();
    float pHpa = pPa / 100.0f;
    if (!isnan(pHpa) && pHpa >= 300.0f && pHpa <= 1200.0f) {
      cache.pressure      = pHpa;
      cache.pressureValid = true;
      anyValid            = true;
    } else {
      cache.pressureValid = false;
    }
  } else {
    cache.pressureValid = false;
  }

  // 4. DHT11 Ambient Temp & Humidity
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (!isnan(t) && t >= -20.0f && t <= 80.0f) {
    cache.outsideTemp      = t;
    cache.outsideTempValid = true;
    anyValid               = true;
  } else {
    cache.outsideTempValid = false;
  }

  if (!isnan(h) && h >= 0.0f && h <= 100.0f) {
    cache.humidity      = h;
    cache.humidityValid = true;
    anyValid            = true;
  } else {
    cache.humidityValid = false;
  }

  // 5. DS18B20 Slurry Temperature (non-blocking conversion)
  float slurryT = ds18b20.getTempCByIndex(0);
  if (!isnan(slurryT) && slurryT != DEVICE_DISCONNECTED_C && slurryT >= -40.0f && slurryT <= 100.0f) {
    cache.slurryTemp      = slurryT;
    cache.slurryTempValid = true;
    anyValid              = true;
  } else {
    cache.slurryTempValid = false;
  }
  ds18b20.requestTemperatures();

  if (anyValid) {
    Serial.println("[SENSOR] READING SUCCESS");
  } else {
    lastErrorMsg = "All sensor reads failed or returned invalid values";
    Serial.println("[ERROR] SENSOR READ FAILED");
  }
}

// ============================================================
// JSON Serialization Helpers
// ============================================================
void sendSerialTelemetry() {
#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument doc;
#else
  StaticJsonDocument<320> doc;
#endif
  uint64_t epochMs = getUnixEpochMs();
  if (epochMs >= MIN_VALID_EPOCH_MS) {
    doc["timestamp"] = epochMs;
  }
  doc["distance"]    = cache.distance;
  doc["methane"]     = cache.methane;
  doc["pressure"]    = cache.pressure;
  doc["outsideTemp"] = cache.outsideTemp;
  doc["humidity"]    = cache.humidity;
  doc["slurryTemp"]  = cache.slurryTemp;
  doc["stirrer"]     = stirrerOn;
  doc["grinder"]     = grinderOn;
  doc["outlet"]      = outletOpen;

  String out;
  serializeJson(doc, out);
  Serial.println(out);
}

TelemetrySnapshot captureSnapshot(uint64_t epochMs) {
  TelemetrySnapshot s;
  s.timestampMs      = epochMs;
  s.distance         = cache.distance;
  s.methane          = cache.methane;
  s.pressure         = cache.pressure;
  s.outsideTemp      = cache.outsideTemp;
  s.humidity         = cache.humidity;
  s.slurryTemp       = cache.slurryTemp;
  s.distanceValid    = cache.distanceValid;
  s.methaneValid     = cache.methaneValid;
  s.pressureValid    = cache.pressureValid;
  s.outsideTempValid = cache.outsideTempValid;
  s.humidityValid    = cache.humidityValid;
  s.slurryTempValid  = cache.slurryTempValid;
  s.stirrer          = stirrerOn;
  s.grinder          = grinderOn;
  s.outlet           = outletOpen;
  return s;
}

void pushOfflineBuffer(const TelemetrySnapshot& snap) {
  int writeIdx = (bufferHead + bufferCount) % OFFLINE_BUFFER_CAPACITY;
  if (bufferCount == OFFLINE_BUFFER_CAPACITY) {
    // Overwrite oldest entry to bound RAM
    bufferHead = (bufferHead + 1) % OFFLINE_BUFFER_CAPACITY;
  } else {
    bufferCount++;
  }
  offlineBuffer[writeIdx] = snap;
}

void addReadingField(JsonObject parent, const char* key, const char* sensorName,
                     float value, const char* unit, uint64_t ts, bool valid) {
  JsonObject obj = JSON_CREATE_OBJ(parent, key);
  obj["sensor_name"]  = sensorName;
  obj["sensor_value"] = value;
  obj["unit"]         = unit;
  obj["timestamp"]    = ts;
  obj["device_id"]    = DEVICE_ID;
  obj["status"]       = valid ? "valid" : "invalid";
}

String buildTelemetryJson(const TelemetrySnapshot& s) {
#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument doc;
#else
  StaticJsonDocument<1536> doc;
#endif
  doc["timestamp"] = s.timestampMs;
  doc["device_id"] = DEVICE_ID;

  JsonObject actuators = JSON_CREATE_OBJ(doc, "actuators");
  actuators["stirrer"] = s.stirrer;
  actuators["grinder"] = s.grinder;
  actuators["outlet"]  = s.outlet;

  JsonObject readings = JSON_CREATE_OBJ(doc, "readings");
  addReadingField(readings, "distance",     "HC-SR04 Ultrasonic Distance", s.distance,    "cm",  s.timestampMs, s.distanceValid);
  addReadingField(readings, "methane",      "MQ-4 Methane Gas",            (float)s.methane, "ADC", s.timestampMs, s.methaneValid);
  addReadingField(readings, "pressure",     "BMP180 Barometric Pressure",  s.pressure,    "hPa", s.timestampMs, s.pressureValid);
  addReadingField(readings, "outside_temp", "DHT11 Ambient Temperature",   s.outsideTemp, "C",   s.timestampMs, s.outsideTempValid);
  addReadingField(readings, "humidity",     "DHT11 Relative Humidity",     s.humidity,    "%",   s.timestampMs, s.humidityValid);
  addReadingField(readings, "slurry_temp",  "DS18B20 Slurry Temperature",  s.slurryTemp,  "C",   s.timestampMs, s.slurryTempValid);

  String out;
  serializeJson(doc, out);
  return out;
}

// ============================================================
// Wi-Fi Management (Non-Blocking)
// ============================================================
void manageWifi() {
  if (!isWifiConfigured()) return;

  wl_status_t st = WiFi.status();
  unsigned long now = millis();

  if (st == WL_CONNECTED) {
    if (wifiState != WIFI_STATE_CONNECTED) {
      wifiState = WIFI_STATE_CONNECTED;
      Serial.println("[WIFI] CONNECTED");
      if (!ntpConfigured) {
        configTime(0, 0, "pool.ntp.org", "time.nist.gov", "time.google.com");
        ntpConfigured = true;
      }
    }
    return;
  }

  if (wifiState == WIFI_STATE_CONNECTED) {
    // Lost connection
    wifiState = WIFI_STATE_BACKOFF;
    wifiLastRetryMs = now;
    streamStarted = false;
    firebaseAuthedLogged = false;
    lastErrorMsg = "Wi-Fi disconnected";
    Serial.println("[ERROR] CONNECTION FAILED (Wi-Fi disconnected)");
    return;
  }

  if (wifiState == WIFI_STATE_IDLE ||
      (wifiState == WIFI_STATE_BACKOFF && (now - wifiLastRetryMs >= WIFI_RETRY_INTERVAL_MS))) {
    Serial.println("[WIFI] CONNECTING");
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    wifiState = WIFI_STATE_CONNECTING;
    wifiAttemptStartMs = now;
    return;
  }

  if (wifiState == WIFI_STATE_CONNECTING) {
    if (st == WL_CONNECT_FAILED || st == WL_NO_SSID_AVAIL ||
        (now - wifiAttemptStartMs >= WIFI_CONNECT_TIMEOUT_MS)) {
      lastErrorMsg = (st == WL_NO_SSID_AVAIL)
        ? "Wi-Fi SSID not found"
        : "Wi-Fi connection failed (check password/signal)";
      Serial.print("[ERROR] CONNECTION FAILED (");
      Serial.print(lastErrorMsg);
      Serial.println(")");
      wifiState = WIFI_STATE_BACKOFF;
      wifiLastRetryMs = now;
    }
  }
}

// ============================================================
// Firebase Initialization, Callbacks & Command Handling
// ============================================================
void initFirebaseIfReady() {
  if (wifiState != WIFI_STATE_CONNECTED) return;
  if (!isFirebaseConfigured()) return;

  if (!firebaseInitialized) {
    Serial.println("[FIREBASE] INITIALIZING");
    sslClient.setInsecure();
    streamSslClient.setInsecure();

    initializeApp(aClient, app, getAuth(userAuth), firebaseResultCallback, "authTask");
    app.getApp<RealtimeDatabase>(Database);
    Database.url(FIREBASE_DATABASE_URL);

    firebaseInitialized = true;
  }

  app.loop();

  if (app.ready()) {
    if (!firebaseAuthedLogged) {
      firebaseAuthedLogged = true;
      lastErrorMsg = "";
      Serial.println("[FIREBASE] AUTHENTICATED");

      // Fetch configured upload interval
      String cfgPath = deviceBasePath() + "/configuration/upload_interval";
      Database.get(aClient, cfgPath.c_str(), configResultCallback, false, "getConfig");
    }

    if (!streamStarted && (millis() - lastStreamAttemptMs >= STREAM_RETRY_INTERVAL_MS)) {
      streamStarted = true;
      lastStreamAttemptMs = millis();
      streamClient.setSSEFilters("get,put,patch,keep-alive,cancel,auth_revoked");
      String pendingPath = deviceBasePath() + "/commands/pending";
      Database.get(streamClient, pendingPath.c_str(), commandStreamCallback, true, "cmdStream");
    }

    if (millis() - lastConfigPollMs >= CONFIG_POLL_INTERVAL_MS) {
      lastConfigPollMs = millis();
      String cfgPath = deviceBasePath() + "/configuration/upload_interval";
      Database.get(aClient, cfgPath.c_str(), configResultCallback, false, "pollConfig");
    }
  }
}

void firebaseResultCallback(AsyncResult &aResult) {
  if (!aResult.isResult()) return;
  if (aResult.isError()) {
    lastErrorMsg = aResult.error().message();
    Serial.print("[ERROR] CONNECTION FAILED (");
    Serial.print(aResult.uid());
    Serial.print(": ");
    Serial.print(lastErrorMsg);
    Serial.println(")");
    return;
  }

  if (aResult.available()) {
    String uid = aResult.uid();
    if (uid == "uploadLatest" || uid == "uploadHistory" || uid == "flushHistory") {
      Serial.println("[UPLOAD] SUCCESS");
    }
  }
}

void configResultCallback(AsyncResult &aResult) {
  if (!aResult.isResult() || aResult.isError() || !aResult.available()) return;
  String payload = aResult.payload();
  long val = payload.toInt();
  if (val >= 1500 && val <= 300000) {
    uploadIntervalMs = (unsigned long)val;
  }
}

void tryQueueCommandObject(JsonObject obj) {
  const char* cmdId  = obj["command_id"] | "";
  const char* devId  = obj["device_id"]  | "";
  const char* cmd    = obj["command"]    | "";
  const char* status = obj["status"]     | "";

  if (strlen(cmdId) == 0 || strlen(cmd) == 0) return;
  if (strcmp(devId, DEVICE_ID) != 0) return;
  if (strcmp(status, "pending") != 0) return;

  String cmdIdStr(cmdId);
  if (wasCommandProcessed(cmdIdStr)) return;
  if (cmdQueueCount >= CMD_QUEUE_SIZE) return;

  markCommandProcessed(cmdIdStr);
  int tail = (cmdQueueHead + cmdQueueCount) % CMD_QUEUE_SIZE;
  cmdQueue[tail].commandId = cmdIdStr;
  cmdQueue[tail].command   = String(cmd);
  cmdQueueCount++;
  Serial.println("[COMMAND] RECEIVED");
}

void commandStreamCallback(AsyncResult &aResult) {
  if (!aResult.isResult()) return;
  if (aResult.isError()) {
    streamStarted = false;
    lastErrorMsg = String("Stream error: ") + aResult.error().message();
    Serial.print("[ERROR] CONNECTION FAILED (");
    Serial.print(lastErrorMsg);
    Serial.println(")");
    return;
  }

  if (!aResult.available()) return;

  RealtimeDatabaseResult &rtdb = aResult.to<RealtimeDatabaseResult>();
  if (!rtdb.isStream()) return;

  String eventType = rtdb.event();
  String dataPath  = rtdb.dataPath();
  String payload   = rtdb.to<String>();

  if (payload.length() == 0 || payload == "null") return;
  if (eventType != "put" && eventType != "patch") return;

#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument doc;
#else
  StaticJsonDocument<1024> doc;
#endif
  DeserializationError err = deserializeJson(doc, payload);
  if (err) return;

  if (dataPath == "/") {
    if (doc.is<JsonObject>()) {
      JsonObject root = doc.as<JsonObject>();
      if (root["command_id"].is<const char*>()) {
        tryQueueCommandObject(root);
      } else {
        for (JsonPair kv : root) {
          if (kv.value().is<JsonObject>()) {
            tryQueueCommandObject(kv.value().as<JsonObject>());
          }
        }
      }
    }
  } else {
    if (doc.is<JsonObject>()) {
      tryQueueCommandObject(doc.as<JsonObject>());
    }
  }
}

void processQueuedFirebaseCommand() {
  if (cmdQueueCount == 0 || !app.ready()) return;

  String cmdId = cmdQueue[cmdQueueHead].commandId;
  String cmd   = cmdQueue[cmdQueueHead].command;
  cmdQueueHead = (cmdQueueHead + 1) % CMD_QUEUE_SIZE;
  cmdQueueCount--;

  uint64_t nowMs = getUnixEpochMs();
  if (nowMs == 0) nowMs = (uint64_t)millis();

  // 1. Acknowledge receipt + executing state
#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument ackDoc;
#else
  StaticJsonDocument<256> ackDoc;
#endif
  ackDoc["command_id"]  = cmdId;
  ackDoc["device_id"]   = DEVICE_ID;
  ackDoc["command"]     = cmd;
  ackDoc["status"]      = "executing";
  ackDoc["received_at"] = nowMs;
  String ackJson;
  serializeJson(ackDoc, ackJson);

  String ackPath = deviceBasePath() + "/commands/acknowledged/" + cmdId;
  Database.set<object_t>(aClient, ackPath.c_str(), object_t(ackJson), firebaseResultCallback, "cmdAck");

  // 2. Execute physical hardware operation
  String execMsg;
  bool ok = runHardwareCommand(cmd, execMsg);
  if (ok) {
    Serial.println("[COMMAND] EXECUTED");
  } else {
    lastErrorMsg = execMsg;
    Serial.print("[ERROR] COMMAND FAILED: ");
    Serial.println(execMsg);
  }

  // 3. Write final execution result & remove from pending
  uint64_t doneMs = getUnixEpochMs();
  if (doneMs == 0) doneMs = (uint64_t)millis();

#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument execDoc;
#else
  StaticJsonDocument<384> execDoc;
#endif
  execDoc["command_id"]  = cmdId;
  execDoc["device_id"]   = DEVICE_ID;
  execDoc["command"]     = cmd;
  execDoc["status"]      = ok ? "success" : "failed";
  execDoc["executed_at"] = doneMs;
  execDoc["message"]     = execMsg;
  JsonObject acts = JSON_CREATE_OBJ(execDoc, "actuators");
  acts["stirrer"] = stirrerOn;
  acts["grinder"] = grinderOn;
  acts["outlet"]  = outletOpen;

  String execJson;
  serializeJson(execDoc, execJson);

  String execPath = deviceBasePath() + "/commands/executed/" + cmdId;
  Database.set<object_t>(aClient, execPath.c_str(), object_t(execJson), firebaseResultCallback, "cmdExec");

  String pendingPath = deviceBasePath() + "/commands/pending/" + cmdId;
  Database.remove(aClient, pendingPath.c_str(), firebaseResultCallback, "cmdCleanup");
}

// ============================================================
// Upload Telemetry & Flush Offline Buffer
// ============================================================
void uploadSnapshotToFirebase(const TelemetrySnapshot& snap, bool updateLatest) {
  String payload = buildTelemetryJson(snap);

  if (updateLatest) {
    String latestPath = deviceBasePath() + "/sensors/latest";
    Database.set<object_t>(aClient, latestPath.c_str(), object_t(payload), firebaseResultCallback, "uploadLatest");
  }

  // Unique timestamp key prevents overwriting or duplicating historical records
  char tsBuf[24];
  snprintf(tsBuf, sizeof(tsBuf), "%llu", (unsigned long long)snap.timestampMs);
  String historyPath = deviceBasePath() + "/sensors/history/" + String(tsBuf);
  Database.set<object_t>(aClient, historyPath.c_str(), object_t(payload), firebaseResultCallback,
                         updateLatest ? "uploadHistory" : "flushHistory");
}

void uploadStatusAndSystem(uint64_t epochMs) {
#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument stDoc;
#else
  StaticJsonDocument<256> stDoc;
#endif
  stDoc["connection"]     = "online";
  stDoc["last_seen"]      = epochMs;
  stDoc["wifi_rssi"]      = WiFi.RSSI();
  stDoc["wifi_connected"] = (WiFi.status() == WL_CONNECTED);

  String stJson;
  serializeJson(stDoc, stJson);
  String stPath = deviceBasePath() + "/status";
  Database.set<object_t>(aClient, stPath.c_str(), object_t(stJson), firebaseResultCallback, "uploadStatus");

#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument sysDoc;
#else
  StaticJsonDocument<256> sysDoc;
#endif
  sysDoc["firmware_version"] = FIRMWARE_VERSION;
  sysDoc["uptime"]           = millis() / 1000UL;
  sysDoc["last_error"]       = lastErrorMsg;
  sysDoc["free_heap"]        = ESP.getFreeHeap();

  String sysJson;
  serializeJson(sysDoc, sysJson);
  String sysPath = deviceBasePath() + "/system";
  Database.set<object_t>(aClient, sysPath.c_str(), object_t(sysJson), firebaseResultCallback, "uploadSystem");
}

void flushOfflineBuffer() {
  if (bufferCount == 0) return;
  if (wifiState != WIFI_STATE_CONNECTED || !app.ready()) return;
  if (millis() - lastFlushMs < FLUSH_INTERVAL_MS) return;

  lastFlushMs = millis();
  TelemetrySnapshot snap = offlineBuffer[bufferHead];
  bufferHead = (bufferHead + 1) % OFFLINE_BUFFER_CAPACITY;
  bufferCount--;

  uploadSnapshotToFirebase(snap, false);
}

// ============================================================
// USB Serial Backup Command Processing
// ============================================================
void processSerialCommand(const String& line) {
  int startIdx = line.indexOf('{');
  int endIdx   = line.lastIndexOf('}');
  if (startIdx == -1 || endIdx == -1 || endIdx <= startIdx) return;

  String jsonStr = line.substring(startIdx, endIdx + 1);
#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument doc;
#else
  StaticJsonDocument<256> doc;
#endif
  if (deserializeJson(doc, jsonStr)) return;

  const char* cmd   = doc["cmd"] | "";
  const char* cmdId = doc["command_id"] | "";

  if (strcmp(cmd, "getData") == 0) {
    sendSerialTelemetry();
    return;
  }

  String msg;
  bool handled = runHardwareCommand(String(cmd), msg);
  if (handled) {
    Serial.println("[COMMAND] EXECUTED");
  }

#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument ack;
#else
  StaticJsonDocument<256> ack;
#endif
  ack["ok"]         = handled;
  ack["cmd"]        = cmd;
  if (strlen(cmdId) > 0) ack["command_id"] = cmdId;
  ack["stirrer"]    = stirrerOn;
  ack["grinder"]    = grinderOn;
  ack["outlet"]     = outletOpen;
  if (!handled) ack["error"] = msg;

  String ackStr;
  serializeJson(ack, ackStr);
  Serial.println(ackStr);
}

// ============================================================
// Setup
// ============================================================
void setup() {
  Serial.begin(115200);
  delay(200);

  // Preserved GPIO Setup
  pinMode(PIN_LED_BUILTIN,         OUTPUT);
  pinMode(PIN_TRIG,                OUTPUT);
  pinMode(PIN_ECHO,                INPUT);
  pinMode(PIN_RELAY_OUTLET,        OUTPUT);
  pinMode(PIN_GRINDER,             OUTPUT);
  pinMode(PIN_STEPPER_TRIGGER,     OUTPUT);
  pinMode(PIN_STEPPER_TRIGGER_ALT, OUTPUT);

  // Safe default states
  digitalWrite(PIN_LED_BUILTIN,         LOW);
  digitalWrite(PIN_RELAY_OUTLET,        RELAY_OFF);
  digitalWrite(PIN_GRINDER,             RELAY_OFF);
  digitalWrite(PIN_STEPPER_TRIGGER,     LOW);
  digitalWrite(PIN_STEPPER_TRIGGER_ALT, LOW);

  // Sensors Initialization
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_MQ4, ADC_11db);
  Wire.begin(21, 22);
  bmpInitialized = bmp.begin();
  dht.begin();
  ds18b20.begin();
  ds18b20.setWaitForConversion(false);
  ds18b20.requestTemperatures();

  readAllSensors();

  Serial.println("[BOOT] ESP32 INITIALIZED");
  Serial.println("{\"system\":\"GOBARDHAN\",\"version\":\"4.0-WIFI-FIREBASE\",\"ready\":true}");
}

// ============================================================
// Main Loop — Non-blocking, Dual-Mode Continuous Execution
// ============================================================
void loop() {
  // 1. Handle USB Serial Backup incoming commands
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      if (serialInputBuffer.length() > 0) {
        processSerialCommand(serialInputBuffer);
        serialInputBuffer = "";
      }
    } else if (serialInputBuffer.length() < 256) {
      serialInputBuffer += c;
    } else {
      serialInputBuffer = "";
    }
  }

  // 2. Non-blocking Wi-Fi & Firebase Lifecycle
  manageWifi();
  initFirebaseIfReady();
  processQueuedFirebaseCommand();
  flushOfflineBuffer();

  unsigned long now = millis();

  // 3. Periodic Sensor Sampling + USB Serial Stream (every 1.5s)
  if (now - lastSampleMs >= SAMPLE_INTERVAL_MS) {
    lastSampleMs = now;
    readAllSensors();
    sendSerialTelemetry();
  }

  // 4. Periodic Firebase Cloud Upload (configurable interval)
  if (now - lastUploadMs >= uploadIntervalMs) {
    lastUploadMs = now;
    uint64_t epochMs = getUnixEpochMs();

    if (epochMs >= MIN_VALID_EPOCH_MS) {
      TelemetrySnapshot snap = captureSnapshot(epochMs);
      if (wifiState == WIFI_STATE_CONNECTED && app.ready()) {
        uploadSnapshotToFirebase(snap, true);
        uploadStatusAndSystem(epochMs);
      } else {
        // Offline buffering when network/Firebase is down
        pushOfflineBuffer(snap);
      }
    }
  }
}
