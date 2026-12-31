require("dotenv").config();
const http = require("http");
const { WebSocketServer, WebSocket } = require("ws");

const fs = require("fs");
const path = require("path");

const PORT = parseInt(process.env.PORT || "81", 10);
const GATEWAY_NAME = process.env.GATEWAY_NAME || "Watering Socket Gateway";
const SCHEDULE_ACK_TIMEOUT_MS = parseInt(process.env.SCHEDULE_ACK_TIMEOUT_MS || "15000", 10);
const SCHEDULE_CHECK_INTERVAL_MS = parseInt(process.env.SCHEDULE_CHECK_INTERVAL_MS || "10000", 10);
const UPSTASH_REDIS_REST_URL = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
const UPSTASH_REDIS_REST_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
const HAS_UPSTASH_CONFIG = Boolean(UPSTASH_REDIS_REST_URL && UPSTASH_REDIS_REST_TOKEN);

const REDIS_KEY_SCHEDULE = "watering:schedule";
const REDIS_KEY_SYSTEM_CONFIG = "watering:system_config";
const REDIS_KEY_PUSH_TOKENS = "watering:push_tokens";

let storageBackend = HAS_UPSTASH_CONFIG ? "upstash" : "file";

// File lưu trữ lịch hẹn tưới & cấu hình hệ thống dự phòng cục bộ trên Server
const DATA_DIR = path.join(__dirname, "data");
const SCHEDULE_FILE = path.join(DATA_DIR, "schedule.json");
const SYSTEM_CONFIG_FILE = path.join(DATA_DIR, "system_config.json");
const PUSH_TOKENS_FILE = path.join(DATA_DIR, "push_tokens.json");

async function upstashCommand(commandArray) {
  if (!HAS_UPSTASH_CONFIG) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(UPSTASH_REDIS_REST_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commandArray),
      signal: controller.signal,
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${errText.slice(0, 150)}`);
    }
    const payload = await response.json();
    if (payload && payload.error) {
      throw new Error(String(payload.error));
    }
    return payload ? payload.result : null;
  } finally {
    clearTimeout(timeout);
  }
}

async function upstashGetJson(key) {
  try {
    const raw = await upstashCommand(["GET", key]);
    if (raw === null || raw === undefined || raw === "") return null;
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (e) {
    console.error(`⚠️ [Upstash Redis] Lỗi đọc key "${key}":`, e.message);
    return undefined;
  }
}

function upstashSetJsonAsync(key, value) {
  if (!HAS_UPSTASH_CONFIG) return;
  upstashCommand(["SET", key, JSON.stringify(value)]).catch((e) => {
    console.error(`⚠️ [Upstash Redis] Lỗi ghi key "${key}":`, e.message);
  });
}

function loadScheduleFromFile() {
  try {
    if (fs.existsSync(SCHEDULE_FILE)) {
      const content = fs.readFileSync(SCHEDULE_FILE, "utf-8");
      const parsed = JSON.parse(content);
      const startTimes = Array.isArray(parsed.start_times)
        ? parsed.start_times
        : ["06:00", "17:00"];
      console.log(
        `📋 [Server Gateway] Đã nạp lịch hẹn từ file:`,
        startTimes,
        "| active_mode: groups"
      );
      return { start_times: startTimes, active_mode: "groups" };
    }
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi nạp schedule.json:", e.message);
  }
  return { start_times: ["06:00", "17:00"], active_mode: "groups" };
}

function saveScheduleToFile(times) {
  const payload = {
    start_times: times,
    active_mode: "groups",
    updated_at: new Date().toISOString(),
  };
  upstashSetJsonAsync(REDIS_KEY_SCHEDULE, payload);
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(SCHEDULE_FILE, JSON.stringify(payload, null, 2), "utf-8");
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi ghi file schedule.json:", e.message);
  }
}

function loadSystemConfigFromFile() {
  try {
    if (fs.existsSync(SYSTEM_CONFIG_FILE)) {
      const content = fs.readFileSync(SYSTEM_CONFIG_FILE, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed.locked_valves)) {
        console.log(`🔒 [Server Gateway] Đã nạp danh sách van khóa từ file:`, parsed.locked_valves);
        return parsed.locked_valves;
      }
    }
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi nạp system_config.json:", e.message);
  }
  return [];
}

function saveSystemConfigToFile(lockedValves) {
  const payload = {
    locked_valves: lockedValves,
    updated_at: new Date().toISOString(),
  };
  upstashSetJsonAsync(REDIS_KEY_SYSTEM_CONFIG, payload);
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(SYSTEM_CONFIG_FILE, JSON.stringify(payload, null, 2), "utf-8");
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi ghi file system_config.json:", e.message);
  }
}

function loadPushTokensFromFile() {
  try {
    if (fs.existsSync(PUSH_TOKENS_FILE)) {
      const content = fs.readFileSync(PUSH_TOKENS_FILE, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed.tokens)) {
        console.log(`📲 [Server Gateway] Đã nạp ${parsed.tokens.length} Push Token(s) từ file.`);
        return parsed.tokens;
      }
    }
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi nạp push_tokens.json:", e.message);
  }
  return [];
}

function savePushTokensToFile(tokens) {
  const payload = {
    tokens: tokens,
    updated_at: new Date().toISOString(),
  };
  upstashSetJsonAsync(REDIS_KEY_PUSH_TOKENS, payload);
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(PUSH_TOKENS_FILE, JSON.stringify(payload, null, 2), "utf-8");
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi ghi file push_tokens.json:", e.message);
  }
}

async function initPersistentState() {
  if (!HAS_UPSTASH_CONFIG) {
    storageBackend = "file";
    console.log("💾 [Storage] Chưa cấu hình Upstash Redis -> đang dùng file cục bộ (data/*.json).");
    return;
  }

  console.log("☁️ [Storage] Đang nạp dữ liệu bền vững từ Upstash Redis...");
  const [remoteSchedule, remoteConfig, remoteTokens] = await Promise.all([
    upstashGetJson(REDIS_KEY_SCHEDULE),
    upstashGetJson(REDIS_KEY_SYSTEM_CONFIG),
    upstashGetJson(REDIS_KEY_PUSH_TOKENS),
  ]);

  if (remoteSchedule === undefined && remoteConfig === undefined && remoteTokens === undefined) {
    storageBackend = "file";
    console.warn("⚠️ [Storage] Không kết nối được Upstash Redis lúc khởi động -> tạm fallback về file cục bộ.");
    return;
  }

  storageBackend = "upstash";

  if (remoteSchedule && Array.isArray(remoteSchedule.start_times)) {
    serverScheduledTimes = remoteSchedule.start_times
      .map((t) => (typeof t === "string" ? t.trim() : ""))
      .filter(Boolean);
    console.log("📋 [Upstash Redis] Đã nạp lịch hẹn:", serverScheduledTimes);
  } else if (remoteSchedule === null) {
    upstashSetJsonAsync(REDIS_KEY_SCHEDULE, {
      start_times: serverScheduledTimes,
      active_mode: "groups",
      updated_at: new Date().toISOString(),
    });
    console.log("📋 [Upstash Redis] Khởi tạo lịch hẹn mặc định lần đầu:", serverScheduledTimes);
  }

  if (remoteConfig && Array.isArray(remoteConfig.locked_valves)) {
    serverLockedValves = normalizeValveArray(remoteConfig.locked_valves);
    console.log("🔒 [Upstash Redis] Đã nạp van khóa:", serverLockedValves);
  } else if (remoteConfig === null) {
    upstashSetJsonAsync(REDIS_KEY_SYSTEM_CONFIG, {
      locked_valves: serverLockedValves,
      updated_at: new Date().toISOString(),
    });
  }

  if (remoteTokens && Array.isArray(remoteTokens.tokens)) {
    serverPushTokens = remoteTokens.tokens;
    console.log(`📲 [Upstash Redis] Đã nạp ${serverPushTokens.length} Push Token(s).`);
  } else if (remoteTokens === null && serverPushTokens.length > 0) {
    upstashSetJsonAsync(REDIS_KEY_PUSH_TOKENS, {
      tokens: serverPushTokens,
      updated_at: new Date().toISOString(),
    });
  }
}

let serverPushTokens = loadPushTokensFromFile();

function registerOrUpdatePushToken(token, enabled = true) {
  if (!token || typeof token !== "string" || !token.trim()) return;
  const cleanToken = token.trim();
  const existingIdx = serverPushTokens.findIndex((t) => t.token === cleanToken);
  if (existingIdx >= 0) {
    serverPushTokens[existingIdx].enabled = Boolean(enabled);
    serverPushTokens[existingIdx].updated_at = new Date().toISOString();
  } else {
    serverPushTokens.push({
      token: cleanToken,
      enabled: Boolean(enabled),
      updated_at: new Date().toISOString(),
    });
  }
  savePushTokensToFile(serverPushTokens);
  console.log(`📲 [Server Gateway] Cập nhật Push Token (${cleanToken.slice(0, 20)}...): enabled=${enabled}`);
}

async function sendExpoPushNotification(title, body, data = {}) {
  const activeTokens = serverPushTokens
    .filter((t) => t.enabled !== false && typeof t.token === "string" && t.token.startsWith("ExponentPushToken"))
    .map((t) => t.token);

  if (activeTokens.length === 0) {
    console.log(`📲 [Push Notification] Không có Token thiết bị nào đang kích hoạt nhận thông báo.`);
    return;
  }

  console.log(`🚀 [Push Notification] Đang gửi thông báo tới ${activeTokens.length} thiết bị: "${title}" - "${body}"`);

  const messages = activeTokens.map((to) => ({
    to,
    sound: "default",
    title,
    body,
    data,
    priority: "high",
    channelId: "watering-channel",
  }));

  try {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-encoding": "gzip, deflate",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(messages),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      console.error(`❌ [Push Notification] Expo Push API trả mã lỗi ${response.status}:`, errText.slice(0, 200));
      return;
    }

    const result = await response.json();
    console.log(`✅ [Push Notification] Kết quả gửi:`, JSON.stringify(result));
  } catch (error) {
    console.error(`❌ [Push Notification] Lỗi khi gửi tới Expo Push API:`, error.message);
  }
}

// Khởi tạo HTTP Server (cho phép health check trên Cloud / Render / Railway)
const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        status: "OK",
        name: GATEWAY_NAME,
        uptime_sec: Math.floor(process.uptime()),
        hardware_clients: hardwareClients.size,
        mobile_clients: mobileClients.size,
        scheduled_times: serverScheduledTimes,
        active_mode: serverActiveMode,
        locked_valves: serverLockedValves,
        safety_valves: lastSafetyValves,
        fw_version: lastFwVersion,
        ota_state: lastOtaState,
        storage_backend: storageBackend,
        push_tokens_count: serverPushTokens.filter((t) => t.enabled !== false).length,
        timestamp: new Date().toISOString(),
      })
    );
  } else {
    res.writeHead(404);
    res.end();
  }
});

// Khởi tạo WebSocket Server
const wss = new WebSocketServer({ server });

// Bộ nhớ RAM lưu trữ trạng thái gần nhất (In-Memory Cache + Persistent Schedule & Config)
const hardwareClients = new Set();
const mobileClients = new Set();
let lastStatusUpdate = null;
let lastProfile = null;
let pendingGroupsPayload = null;
let pendingStartTimes = null;
let lastHardwareConfig = null;
let lastOtaStatus = null;
let lastSafetyValves = [1];
let lastFwVersion = "";
let lastOtaState = "idle";
const initialScheduleData = loadScheduleFromFile();
let serverScheduledTimes = initialScheduleData.start_times;
const serverActiveMode = "groups";
let serverLockedValves = loadSystemConfigFromFile();
let lastServerTriggerKey = "";
let lastKnownRunningState = false;
let manualStopRequested = false;
let lastAutoEnsureGroupsAt = 0;
let lastAutoProfileSyncAt = 0;
let pendingScheduleAck = null;

function formatScheduleFailureReason(message) {
  if (!message) return "Thiết bị từ chối lệnh tưới.";
  switch (message) {
    case "PCF1_ERROR":
    case "PCF2_ERROR":
    case "PCF1_ERROR,PCF2_ERROR":
      return "Thiết bị đang gặp lỗi mạch điều khiển van (PCF8575).";
    case "EMPTY_PROFILE":
      return "Chưa cài đặt nhóm tưới nào trên thiết bị.";
    case "OTA_BUSY":
      return "Thiết bị đang cập nhật firmware OTA.";
    case "MODE_MISMATCH":
      return "Thiết bị chưa chuyển sang chế độ tưới nhóm.";
    default:
      return String(message);
  }
}

function clearPendingScheduleAck() {
  if (!pendingScheduleAck) return null;
  const current = pendingScheduleAck;
  if (current.timer) {
    clearTimeout(current.timer);
  }
  pendingScheduleAck = null;
  return current;
}

function requestHardwareProfileSync(hwWs, force = false) {
  if (!hwWs || hwWs.readyState !== WebSocket.OPEN) return;
  if (!force && lastProfile !== null) return;
  const now = Date.now();
  if (!force && now - lastAutoProfileSyncAt < 5000) return;
  lastAutoProfileSyncAt = now;
  try {
    hwWs.send(JSON.stringify({ cmd: "get_profile" }));
    console.log(`🔄 [${logTimestamp()}] [Server Gateway] Tự động đồng bộ get_profile từ ESP32 vừa kết nối...`);
  } catch (e) {}
}

function sendStartProfileGroupsToHardware() {
  const autoPayload = JSON.stringify({ cmd: "start_profile_groups" });
  let sentCount = 0;
  for (const hw of hardwareClients) {
    if (hw.readyState === WebSocket.OPEN) {
      hw.send(autoPayload);
      sentCount += 1;
    }
  }
  return sentCount;
}

function ensureHardwareGroupsMode(force = false) {
  if (hardwareClients.size === 0) return;
  if (isHardwareRunning(lastStatusUpdate) || isHardwareOtaBusy(lastStatusUpdate)) return;
  const now = Date.now();
  if (!force && now - lastAutoEnsureGroupsAt < 10000) return;
  lastAutoEnsureGroupsAt = now;
  const payload = JSON.stringify({ cmd: "change_mode", mode: "groups" });
  console.log(`🔄 [${logTimestamp()}] [Server Gateway] Tự động đồng bộ ESP32 sang chế độ groups...`);
  for (const hw of hardwareClients) {
    if (hw.readyState === WebSocket.OPEN) {
      hw.send(payload);
    }
  }
}

function normalizeValveArray(arr) {
  if (!Array.isArray(arr)) return [];
  return Array.from(
    new Set(arr.map(Number).filter((v) => !isNaN(v) && v >= 1 && v <= 20))
  ).sort((a, b) => a - b);
}

function areArraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isHardwareRunning(statusData) {
  if (!statusData) return false;
  if (typeof statusData.system_state === "string") {
    const state = statusData.system_state.toLowerCase();
    return state === "profile" || state === "starting";
  }
  return Boolean(statusData.auto_running);
}

function isHardwareOtaBusy(statusData) {
  if (lastOtaState === "downloading" || lastOtaState === "done") return true;
  if (!statusData || typeof statusData.ota_state !== "string") return false;
  const st = statusData.ota_state.toLowerCase();
  return st === "downloading" || st === "done";
}

function checkServerSchedule() {
  const now = new Date();
  // Giờ Việt Nam UTC+7
  const vnTime = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Ho_Chi_Minh" }));
  const year = vnTime.getFullYear();
  const month = (vnTime.getMonth() + 1).toString().padStart(2, "0");
  const day = vnTime.getDate().toString().padStart(2, "0");
  const hours = vnTime.getHours().toString().padStart(2, "0");
  const minutes = vnTime.getMinutes().toString().padStart(2, "0");
  const timeStr = `${hours}:${minutes}`;
  const triggerKey = `${year}-${month}-${day} ${timeStr}`;

  if (triggerKey === lastServerTriggerKey) return;

  if (serverScheduledTimes.includes(timeStr)) {
    // Mỗi mốc giờ trong ngày chỉ kích hoạt đúng 1 lần — KHÔNG tự chạy bù muộn
    lastServerTriggerKey = triggerKey;

    if (hardwareClients.size === 0) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng chưa có bo mạch ESP32 nào kết nối.`);
      sendExpoPushNotification(
        `⚠️ Không thể tưới mốc ${timeStr}`,
        "Thiết bị đang ngoại tuyến. Vui lòng kiểm tra nguồn/WiFi và bật tay nếu cần.",
        { event: "schedule_failed", reason: "hardware_offline", time: timeStr }
      );
      return;
    }
    if (isHardwareOtaBusy(lastStatusUpdate)) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng ESP32 đang cập nhật Firmware OTA, bỏ qua.`);
      sendExpoPushNotification(
        `⚠️ Bỏ qua cữ tưới ${timeStr}`,
        "Thiết bị đang cập nhật firmware OTA.",
        { event: "schedule_skipped", reason: "ota_busy", time: timeStr }
      );
      return;
    }
    if (isHardwareRunning(lastStatusUpdate)) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng ESP32 đang trong trạng thái tưới tự động.`);
      sendExpoPushNotification(
        `⚠️ Bỏ qua cữ tưới ${timeStr}`,
        "Hệ thống đang chạy một chu trình tưới khác.",
        { event: "schedule_skipped", reason: "already_running", time: timeStr }
      );
      return;
    }

    clearPendingScheduleAck();
    console.log(
      `⏰ [Server Gateway] ĐÚNG GIỜ HẸN TƯỚI TỰ ĐỘNG (${triggerKey} UTC+7)! Đang phát lệnh start_profile_groups và chờ ACK (${SCHEDULE_ACK_TIMEOUT_MS}ms)...`
    );
    const sentCount = sendStartProfileGroupsToHardware();
    if (sentCount === 0) {
      sendExpoPushNotification(
        `⚠️ Không thể tưới mốc ${timeStr}`,
        "Thiết bị đang ngoại tuyến. Vui lòng kiểm tra nguồn/WiFi và bật tay nếu cần.",
        { event: "schedule_failed", reason: "hardware_offline", time: timeStr }
      );
      return;
    }

    const timer = setTimeout(() => {
      const expired = clearPendingScheduleAck();
      if (!expired) return;
      console.warn(
        `⚠️ [${logTimestamp()}] [Server Gateway] Hết ${SCHEDULE_ACK_TIMEOUT_MS}ms không nhận được ACK cho cữ tưới ${expired.timeStr}.`
      );
      sendExpoPushNotification(
        `⚠️ Không thể tưới mốc ${expired.timeStr}`,
        "Thiết bị không phản hồi lệnh tưới. Vui lòng kiểm tra kết nối và bật tay nếu cần.",
        { event: "schedule_failed", reason: "ack_timeout", time: expired.timeStr }
      );
    }, SCHEDULE_ACK_TIMEOUT_MS);

    pendingScheduleAck = {
      triggerKey,
      timeStr,
      timer,
      modeRetryUsed: false,
      waitingModeChange: false,
    };
  }
}

setInterval(checkServerSchedule, SCHEDULE_CHECK_INTERVAL_MS);

// Heartbeat Ping/Pong định kỳ phát hiện socket chết (ESP32 mất nguồn / rớt WiFi đột ngột)
const HEARTBEAT_INTERVAL_MS = 15000;
setInterval(() => {
  wss.clients.forEach((client) => {
    if (client.isAlive === false) {
      console.log(`💀 [${logTimestamp()}] Ngắt kết nối socket không phản hồi (heartbeat timeout).`);
      return client.terminate();
    }
    client.isAlive = false;
    try {
      client.ping();
    } catch (e) {}
  });
}, HEARTBEAT_INTERVAL_MS);

function getClientIp(req) {
  return req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown";
}

function logTimestamp() {
  return new Date().toLocaleTimeString("vi-VN", { hour12: false });
}

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });

  const ip = getClientIp(req);
  let roleParam = null;
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    roleParam = url.searchParams.get("role");
  } catch (e) {
    console.warn(`⚠️ [${logTimestamp()}] URL/Host không hợp lệ từ IP ${ip}, mặc định role=MOBILE.`);
  }

  // Nếu client kết nối với ?role=hardware thì đăng ký Hardware ngay
  let clientRole = roleParam === "hardware" ? "HARDWARE" : "MOBILE";
  if (roleParam === "hardware") {
    hardwareClients.add(ws);
    console.log(`🔌 [${logTimestamp()}] [HARDWARE ĐÃ KẾT NỐI] Từ IP: ${ip} (Tổng Hardware: ${hardwareClients.size})`);
    const onlineNotify = JSON.stringify({
      event: "hardware_status",
      online: true,
      message: "Bo mạch ESP32 đã kết nối tới Server",
    });
    for (const m of mobileClients) {
      if (m.readyState === WebSocket.OPEN) m.send(onlineNotify);
    }
    requestHardwareProfileSync(ws);
  } else {
    mobileClients.add(ws);
    console.log(`📱 [${logTimestamp()}] [MOBILE ĐÃ KẾT NỐI] Từ IP: ${ip} (Tổng Mobile: ${mobileClients.size})`);

    // Gửi thông báo kết nối thành công và nạp trạng thái van gần nhất (nếu có)
    try {
      ws.send(JSON.stringify({ status: "CONNECTED", message: "Connected to Watering Socket Gateway" }));
      // Chỉ gửi lastStatusUpdate khi ESP32 đang online (tránh gửi trạng thái đếm ngược giả khi ESP32 đã tắt nguồn)
      if (lastStatusUpdate && hardwareClients.size > 0) {
        ws.send(JSON.stringify(lastStatusUpdate));
      }
      if (lastProfile) {
        lastProfile.start_times = serverScheduledTimes;
        lastProfile.mode = serverActiveMode;
        lastProfile.active_mode = serverActiveMode;
        ws.send(JSON.stringify(lastProfile));
      }
      if (lastHardwareConfig) {
        ws.send(
          JSON.stringify(
            hardwareClients.size > 0
              ? lastHardwareConfig
              : { ...lastHardwareConfig, _cached: true }
          )
        );
      }
      if (lastOtaStatus && (lastOtaState === "downloading" || lastOtaState === "done")) {
        ws.send(JSON.stringify(lastOtaStatus));
      }
      ws.send(
        JSON.stringify({
          event: "system_config",
          locked_valves: serverLockedValves,
          active_mode: serverActiveMode,
          safety_valves: lastSafetyValves,
        })
      );
      // Gửi trạng thái online thực tế của ESP32 sau các gói cache để Mobile không nhầm cache cũ là ESP32 đang online
      ws.send(
        JSON.stringify({
          event: "hardware_status",
          online: hardwareClients.size > 0,
        })
      );
    } catch (e) { }
  }

  ws.on("message", (rawMessage) => {
    ws.isAlive = true;
    try {
      const messageStr = rawMessage.toString();
      const data = JSON.parse(messageStr);

      // --- 1. PHÂN BIỆT RÕ RÀNG BẢN TIN PHẦN CỨNG vs LỆNH MOBILE ---
      // Hardware gửi: "event": "status_update" HOẶC kết quả response {"status": "ok", ...} / {"status": "error", "message": "..."}
      const isHardwareResponse =
        data.event !== undefined ||
        data.status !== undefined;

      // Mobile gửi: Lệnh chứa "cmd" và KHÔNG CÓ "status" (ví dụ: {"cmd": "get_profile"}, {"cmd": "set_profile", ...})
      const isMobileCommand = data.cmd !== undefined && data.status === undefined;

      // A. NẾU LÀ PHẢN HỒI / TRẠNG THÁI TỪ PHẦN CỨNG (HARDWARE -> SERVER -> MOBILE)
      if (isHardwareResponse || (clientRole === "HARDWARE" && !isMobileCommand)) {
        if (clientRole !== "HARDWARE") {
          mobileClients.delete(ws);
          hardwareClients.add(ws);
          clientRole = "HARDWARE";
          console.log(`🔌 [${logTimestamp()}] Đã xác định client IP ${ip} là HARDWARE ESP32.`);
          const onlineNotify = JSON.stringify({
            event: "hardware_status",
            online: true,
            message: "Bo mạch ESP32 đã kết nối tới Server",
          });
          for (const m of mobileClients) {
            if (m.readyState === WebSocket.OPEN) m.send(onlineNotify);
          }
          requestHardwareProfileSync(ws);
        }

        // Lưu trạng thái gần nhất vào RAM và kích hoạt thông báo Push khi trạng thái tưới tự động thay đổi
        if (data.event === "status_update") {
          const prevRunning = lastKnownRunningState;
          const nowRunning = isHardwareRunning(data);
          const isStoppedState =
            typeof data.system_state === "string" &&
            data.system_state.toLowerCase() === "stop";

          if (!prevRunning && nowRunning) {
            if (pendingScheduleAck) {
              console.log(`✅ [${logTimestamp()}] [Server Gateway] Đã xác nhận cữ tưới ${pendingScheduleAck.timeStr} qua status_update.`);
              clearPendingScheduleAck();
            }
            manualStopRequested = false;
            console.log(`🔔 [Push Notification] Kích hoạt thông báo: BẮT ĐẦU tưới tự động!`);
            sendExpoPushNotification(
              "🌱 Bắt đầu tưới tự động",
              "Hệ thống đã bắt đầu chu trình tưới.",
              { event: "auto_start" }
            );
          } else if (prevRunning && !nowRunning && isStoppedState) {
            if (manualStopRequested) {
              manualStopRequested = false;
              console.log(`ℹ️ [Push Notification] Chu trình tưới đã dừng thủ công — bỏ qua thông báo hoàn thành.`);
            } else {
              console.log(`🔔 [Push Notification] Kích hoạt thông báo: HOÀN TẤT chu trình tưới!`);
              sendExpoPushNotification(
                "✅ Đã tưới xong",
                "Chu trình tưới tự động đã hoàn tất.",
                { event: "auto_finish" }
              );
            }
          }
          lastKnownRunningState = nowRunning;

          // Đồng bộ Single Source of Truth từ ESP32: locked_valves, safety_valves, fw_version, ota_state
          // Nếu ESP32 vẫn đang ở mode relays và đã có groups_profile thì tự động chuyển sang groups
          if (
            data.mode === "relays" &&
            !nowRunning &&
            !isHardwareOtaBusy(data) &&
            lastProfile &&
            Array.isArray(lastProfile.groups_profile?.groups) &&
            lastProfile.groups_profile.groups.length > 0
          ) {
            ensureHardwareGroupsMode();
          }
          if (Array.isArray(data.locked_valves)) {
            const normalizedLocked = normalizeValveArray(data.locked_valves);
            if (!areArraysEqual(serverLockedValves, normalizedLocked)) {
              serverLockedValves = normalizedLocked;
              saveSystemConfigToFile(serverLockedValves);
              if (lastHardwareConfig) {
                lastHardwareConfig.locked_valves = serverLockedValves;
              }
            }
          }
          if (Array.isArray(data.safety_valves) && data.safety_valves.length > 0) {
            lastSafetyValves = normalizeValveArray(data.safety_valves);
          }
          if (typeof data.fw_version === "string" && data.fw_version) {
            lastFwVersion = data.fw_version;
          }
          if (typeof data.ota_state === "string" && data.ota_state) {
            lastOtaState = data.ota_state;
          }

          lastStatusUpdate = data;
        }

        // Sự kiện tiến trình / kết quả cập nhật Firmware từ xa (ota_status)
        if (data.event === "ota_status") {
          lastOtaStatus = data;
          if (data.state === "downloading" || data.state === "done") {
            lastOtaState = data.state;
          } else if (data.state === "confirmed") {
            lastOtaState = "idle";
            if (typeof data.fw_version === "string" && data.fw_version) {
              lastFwVersion = data.fw_version;
            }
            sendExpoPushNotification(
              "✅ Cập nhật thành công",
              `Thiết bị đã lên phiên bản ${data.fw_version ? `v${data.fw_version}` : "mới"}.`,
              { event: "ota_confirmed", fw_version: data.fw_version || "" }
            );
          } else if (data.state === "rolled_back") {
            lastOtaState = "idle";
            if (typeof data.fw_version === "string" && data.fw_version) {
              lastFwVersion = data.fw_version;
            }
            sendExpoPushNotification(
              "⚠️ Đã quay về bản cũ",
              `Bản mới không ổn định, thiết bị đã tự khôi phục về ${data.fw_version ? `v${data.fw_version}` : "bản cũ"}.`,
              { event: "ota_rolled_back", fw_version: data.fw_version || "" }
            );
          } else if (data.state === "failed") {
            lastOtaState = "idle";
            sendExpoPushNotification(
              "❌ Cập nhật thất bại",
              "Không tải được bản cập nhật. Thiết bị vẫn hoạt động bình thường.",
              { event: "ota_failed", reason: data.reason || "", code: data.code }
            );
          }
          if (lastStatusUpdate) {
            lastStatusUpdate.ota_state = lastOtaState;
          }
        }

        if (data.cmd === "change_mode" && data.status === "ok") {
          if (Array.isArray(data.safety_valves) && data.safety_valves.length > 0) {
            lastSafetyValves = normalizeValveArray(data.safety_valves);
          }
          if (pendingScheduleAck && pendingScheduleAck.waitingModeChange && data.mode === "groups") {
            pendingScheduleAck.waitingModeChange = false;
            console.log(`🔄 [${logTimestamp()}] [Server Gateway] ESP32 đã sang mode groups, gửi lại start_profile_groups cho mốc ${pendingScheduleAck.timeStr}...`);
            sendStartProfileGroupsToHardware();
          }
        }

        if (data.cmd === "change_mode" && data.status === "error") {
          if (pendingScheduleAck && pendingScheduleAck.waitingModeChange) {
            const failed = clearPendingScheduleAck();
            console.warn(`⚠️ [${logTimestamp()}] [Server Gateway] Không thể chuyển sang mode groups cho mốc ${failed.timeStr}: ${data.message}`);
            sendExpoPushNotification(
              `⚠️ Không thể tưới mốc ${failed.timeStr}`,
              formatScheduleFailureReason(data.message),
              { event: "schedule_failed", reason: data.message || "change_mode_error", time: failed.timeStr }
            );
          }
        }

        if (data.cmd === "start_profile_groups" && data.status === "ok") {
          if (pendingScheduleAck) {
            console.log(`✅ [${logTimestamp()}] [Server Gateway] ESP32 đã xác nhận ACK cho cữ tưới ${pendingScheduleAck.timeStr}.`);
            clearPendingScheduleAck();
          }
        }

        if (data.cmd === "start_profile_groups" && data.status === "error") {
          if (pendingScheduleAck) {
            if (data.message === "MODE_MISMATCH" && !pendingScheduleAck.modeRetryUsed) {
              pendingScheduleAck.modeRetryUsed = true;
              pendingScheduleAck.waitingModeChange = true;
              console.log(`🔄 [${logTimestamp()}] [Server Gateway] Mốc ${pendingScheduleAck.timeStr} gặp MODE_MISMATCH -> đồng bộ change_mode groups ngay...`);
              ensureHardwareGroupsMode(true);
            } else {
              const failed = clearPendingScheduleAck();
              console.warn(`⚠️ [${logTimestamp()}] [Server Gateway] Cữ tưới ${failed.timeStr} bị ESP32 từ chối: ${data.message}`);
              sendExpoPushNotification(
                `⚠️ Không thể tưới mốc ${failed.timeStr}`,
                formatScheduleFailureReason(data.message),
                { event: "schedule_failed", reason: data.message || "hardware_error", time: failed.timeStr }
              );
            }
          }
        }

        if ((data.cmd === "lock_valve" || data.cmd === "unlock_valve") && data.status === "ok") {
          if (Array.isArray(data.locked_valves)) {
            serverLockedValves = normalizeValveArray(data.locked_valves);
            saveSystemConfigToFile(serverLockedValves);
            if (lastHardwareConfig) {
              lastHardwareConfig.locked_valves = serverLockedValves;
            }
          }
        }

        if (data.cmd === "set_profile" && data.status === "ok") {
          if (pendingStartTimes !== null) {
            serverScheduledTimes = pendingStartTimes;
            pendingStartTimes = null;
            saveScheduleToFile(serverScheduledTimes);
            if (lastProfile) {
              lastProfile.start_times = serverScheduledTimes;
            }
            console.log(`📋 [${logTimestamp()}] [Server Gateway] Đã xác nhận & lưu lịch hẹn:`, serverScheduledTimes);
          }
          if (data.mode === "groups" && pendingGroupsPayload) {
            if (lastProfile) {
              lastProfile.groups_profile = {
                slot: 2,
                version: typeof data.version === "number" ? data.version : 1,
                group_count: pendingGroupsPayload.length,
                groups: pendingGroupsPayload,
              };
            }
            pendingGroupsPayload = null;
            if (lastStatusUpdate && lastStatusUpdate.mode === "relays") {
              ensureHardwareGroupsMode(true);
            }
          }
        }
        if (
          data.status === "error" &&
          (data.cmd === "stop_profile" ||
            data.cmd === "stop_all" ||
            data.cmd === "open_all")
        ) {
          manualStopRequested = false;
        }
        if (data.cmd === "set_profile" && data.status === "error") {
          pendingGroupsPayload = null;
          pendingStartTimes = null;
        }
        if (data.cmd === "get_profile" && data.status === "ok") {
          // Đính kèm lịch hẹn giờ do Server quản lý và luôn dùng chế độ groups
          if (
            data.mode === "relays" &&
            Array.isArray(data.groups_profile?.groups) &&
            data.groups_profile.groups.length > 0
          ) {
            ensureHardwareGroupsMode();
          }
          data.start_times = serverScheduledTimes;
          data.active_mode = serverActiveMode;
          lastProfile = data;
        }
        if (data.cmd === "reset_profile" && data.status === "ok" && data.groups_version !== undefined) {
          if (lastProfile && lastProfile.groups_profile) {
            lastProfile.groups_profile = {
              slot: 2,
              version: data.groups_version,
              group_count: 0,
              groups: [],
            };
          }
        }
        if ((data.cmd === "get_config" || data.cmd === "set_config" || data.cmd === "reset_config") && data.status === "ok") {
          if (Array.isArray(data.locked_valves)) {
            serverLockedValves = normalizeValveArray(data.locked_valves);
            saveSystemConfigToFile(serverLockedValves);
          }
          lastHardwareConfig = {
            status: "ok",
            cmd: "get_config",
            nc_valves: Array.isArray(data.nc_valves) ? data.nc_valves : [],
            safety_valve: typeof data.safety_valve === "number" ? data.safety_valve : 1,
            locked_valves: serverLockedValves,
          };
        }

        console.log(`📥 [${logTimestamp()}] [Hardware -> Mobile]:`, data.event ? `event: ${data.event}` : (data.cmd ? `cmd: ${data.cmd}` : `status: ${data.status}`));

        const outgoingStr = JSON.stringify(data);

        // Broadcast phản hồi này tới TẤT CẢ client Mobile
        for (const mobileWs of mobileClients) {
          if (mobileWs.readyState === WebSocket.OPEN && mobileWs !== ws) {
            mobileWs.send(outgoingStr);
          }
        }
        return;
      }

      // B. NẾU LÀ LỆNH TỪ MOBILE (MOBILE -> SERVER -> HARDWARE)
      if (isMobileCommand) {
        if (clientRole !== "MOBILE") {
          hardwareClients.delete(ws);
          mobileClients.add(ws);
          clientRole = "MOBILE";
        }

        const safeLogData =
          data.cmd === "ota_update" && data.key
            ? { ...data, key: "********" }
            : data;
        console.log(`📤 [${logTimestamp()}] [Mobile -> Hardware]: Lệnh "${data.cmd}" |`, JSON.stringify(safeLogData));

        // 1. Lấy cache Cấu hình Hệ thống (tương thích ngược & hỗ trợ hiển thị khi ESP32 offline)
        if (data.cmd === "get_system_config") {
          ws.send(
            JSON.stringify({
              status: "ok",
              cmd: "get_system_config",
              locked_valves: serverLockedValves,
              active_mode: serverActiveMode,
              safety_valves: lastSafetyValves,
            })
          );
          return;
        }

        // 2. Quản lý Push Token Thông Báo (Đăng ký / Bật / Tắt)
        if (data.cmd === "register_push_token" && data.token) {
          registerOrUpdatePushToken(data.token, data.enabled ?? true);
          ws.send(JSON.stringify({ status: "ok", cmd: "register_push_token" }));
          return;
        }

        if (data.cmd === "set_notification_setting" && data.token) {
          registerOrUpdatePushToken(data.token, Boolean(data.enabled));
          ws.send(
            JSON.stringify({
              status: "ok",
              cmd: "set_notification_setting",
              enabled: Boolean(data.enabled),
            })
          );
          return;
        }

        let forwardMessageStr = messageStr;

        // Tương thích ngược nếu client cũ gửi set_active_mode → chuyển thành change_mode của ESP32
        if (data.cmd === "set_active_mode") {
          forwardMessageStr = JSON.stringify({
            cmd: "change_mode",
            mode: data.active_mode || data.mode,
          });
        }

        if (data.cmd === "set_profile") {
          // Validate nghiệp vụ cho Slot 2 (groups): Nhóm 1 tối thiểu 2 van, mỗi nhóm 1-5 van, không trùng van giữa các nhóm
          if (Array.isArray(data.groups)) {
            const usedValvesAcrossGroups = new Set();
            for (let idx = 0; idx < data.groups.length; idx++) {
              const g = data.groups[idx];
              if (!g || typeof g !== "object") {
                ws.send(
                  JSON.stringify({
                    status: "error",
                    cmd: "set_profile",
                    message: `Nhom ${idx + 1} sai dinh dang`,
                  })
                );
                return;
              }
              if (!Array.isArray(g.relays) || g.relays.length === 0) {
                ws.send(
                  JSON.stringify({
                    status: "error",
                    cmd: "set_profile",
                    message: `Nhom ${idx + 1}: relays list error`,
                  })
                );
                return;
              }
              if (idx === 0 && g.relays.length < 2) {
                ws.send(
                  JSON.stringify({
                    status: "error",
                    cmd: "set_profile",
                    message: "Nhom 1 (van an toan che do nhom) phai co it nhat 2 van",
                  })
                );
                return;
              }
              if (g.relays.length > 5) {
                ws.send(
                  JSON.stringify({
                    status: "error",
                    cmd: "set_profile",
                    message: `Nhom ${idx + 1} chi duoc toi da 5 van`,
                  })
                );
                return;
              }
              for (const v of g.relays) {
                if (usedValvesAcrossGroups.has(v)) {
                  ws.send(
                    JSON.stringify({
                      status: "error",
                      cmd: "set_profile",
                      message: `Van ${v} da thuoc nhom khac (khong duoc trung van giua cac nhom)`,
                    })
                  );
                  return;
                }
                usedValvesAcrossGroups.add(v);
              }
            }
          }

          if (hardwareClients.size === 0) {
            console.warn(`⚠️ [${logTimestamp()}] Chưa có bo mạch Hardware (ESP32) nào kết nối vào Server.`);
            ws.send(
              JSON.stringify({
                status: "error",
                cmd: data.cmd,
                message: "Thiết bị chưa kết nối mạng. Vui lòng kiểm tra nguồn điện và WiFi của thiết bị.",
              })
            );
            return;
          }

          if (Array.isArray(data.start_times)) {
            pendingStartTimes = data.start_times
              .map((t) => (typeof t === "string" ? t.trim() : ""))
              .filter(Boolean);
          } else {
            pendingStartTimes = null;
          }
          // Cắt bỏ các field không thuộc protocol phần cứng trước khi gửi xuống ESP32
          const { start_times, active_mode, name, ...hwProfilePayload } = data;
          if (Array.isArray(hwProfilePayload.groups)) {
            pendingGroupsPayload = hwProfilePayload.groups.map((g) => ({
              relays: [...g.relays].sort((a, b) => a - b),
              duration_sec: g.duration_sec,
            }));
          } else {
            pendingGroupsPayload = null;
          }
          forwardMessageStr = JSON.stringify(hwProfilePayload);
        }

        if (hardwareClients.size === 0) {
          // Nếu Mobile gọi get_profile khi Hardware chưa kết nối, Server trả dữ liệu cache kèm lịch tưới
          if (data.cmd === "get_profile") {
            console.log(`ℹ️ [${logTimestamp()}] ESP32 chưa kết nối, gửi Profile/Schedule cache từ Server cho Mobile.`);
            const profilePayload = lastProfile
              ? {
                  ...lastProfile,
                  mode: serverActiveMode,
                  start_times: serverScheduledTimes,
                  active_mode: serverActiveMode,
                }
              : {
                  status: "ok",
                  cmd: "get_profile",
                  mode: serverActiveMode,
                  running: false,
                  running_mode: "",
                  active_mode: serverActiveMode,
                  relays_profile: {
                    slot: 1,
                    version: 0,
                    watering_time_sec: 300,
                    valve_count: 0,
                    relays: [],
                    relays_display: "{}",
                    override: {},
                  },
                  groups_profile: {
                    slot: 2,
                    version: 0,
                    group_count: 0,
                    groups: [],
                  },
                  toggle_on: [],
                  start_times: serverScheduledTimes,
                };
            ws.send(JSON.stringify(profilePayload));
            return;
          }

          if (data.cmd === "get_config" && lastHardwareConfig) {
            console.log(`ℹ️ [${logTimestamp()}] ESP32 chưa kết nối, gửi cấu hình NO/NC cache từ Server cho Mobile.`);
            ws.send(
              JSON.stringify({
                ...lastHardwareConfig,
                locked_valves: serverLockedValves,
                _cached: true,
              })
            );
            return;
          }

          console.warn(`⚠️ [${logTimestamp()}] Chưa có bo mạch Hardware (ESP32) nào kết nối vào Server.`);
          ws.send(
            JSON.stringify({
              status: "error",
              cmd: data.cmd,
              message: "Chưa có bo mạch ESP32 nào kết nối tới Socket Server. Vui lòng bật nguồn bo mạch!",
            })
          );
          return;
        }

        // Đánh dấu dừng thủ công để không bắn nhầm thông báo "Hoàn thành chu trình" khi người dùng tự dừng / mở khẩn cấp
        if (
          data.cmd === "stop_profile" ||
          data.cmd === "stop_all" ||
          data.cmd === "open_all"
        ) {
          if (lastKnownRunningState) {
            manualStopRequested = true;
          }
        }

        // Chuyển tiếp lệnh sang cho TẤT CẢ các bo mạch Hardware đang kết nối
        for (const hwWs of hardwareClients) {
          if (hwWs.readyState === WebSocket.OPEN && hwWs !== ws) {
            hwWs.send(forwardMessageStr);
          }
        }
      }
    } catch (err) {
      console.error(`❌ [${logTimestamp()}] Lỗi parse JSON:`, err.message);
    }
  });

  ws.on("close", () => {
    if (clientRole === "HARDWARE") {
      hardwareClients.delete(ws);
      console.log(`🔌 [${logTimestamp()}] [HARDWARE ĐÃ NGẮT] IP: ${ip} (Còn lại: ${hardwareClients.size})`);

      // Thông báo cho Mobile biết bo mạch đã mất kết nối (chỉ khi không còn bo mạch nào kết nối)
      if (hardwareClients.size === 0) {
        if (pendingScheduleAck) {
          const failed = clearPendingScheduleAck();
          console.warn(
            `⚠️ [${logTimestamp()}] [Server Gateway] ESP32 ngắt kết nối khi đang chờ ACK mốc ${failed.timeStr}.`
          );
          sendExpoPushNotification(
            `⚠️ Không thể tưới mốc ${failed.timeStr}`,
            "Thiết bị vừa mất kết nối khi đang gửi lệnh tưới. Vui lòng kiểm tra và bật tay nếu cần.",
            { event: "schedule_failed", reason: "hardware_disconnected", time: failed.timeStr }
          );
        }
        // Nếu đang tải OTA giữa chừng mà ESP32 mất nguồn/mất WiFi -> reset để Mobile không bị kẹt banner "Đang tải"
        // Riêng trạng thái "done" (đang reboot theo quy trình) thì giữ nguyên để chờ mạch lên lại
        if (lastOtaState === "downloading") {
          lastOtaState = "idle";
          lastOtaStatus = null;
        }
        if (lastOtaState !== "done") {
          lastStatusUpdate = null;
        }
        const offlineNotify = JSON.stringify({
          event: "hardware_status",
          online: false,
          message: "Bo mạch ESP32 đã ngắt kết nối khỏi Server",
        });
        for (const m of mobileClients) {
          if (m.readyState === WebSocket.OPEN) m.send(offlineNotify);
        }
      }
    } else {
      mobileClients.delete(ws);
      console.log(`📱 [${logTimestamp()}] [MOBILE ĐÃ NGẮT] IP: ${ip} (Còn lại: ${mobileClients.size})`);
    }
  });

  ws.on("error", (err) => {
    console.error(`⚠️ [${logTimestamp()}] Lỗi WebSocket [${clientRole} - ${ip}]:`, err.message);
  });
});

initPersistentState()
  .catch((err) => {
    console.error("⚠️ [Storage] Lỗi khởi tạo dữ liệu bền vững:", err.message);
  })
  .finally(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`\n=============================================================`);
      console.log(`🌱 WATERING SYSTEM - BIDIRECTIONAL SOCKET SERVER GATEWAY`);
      console.log(`=============================================================`);
      console.log(`🚀 WebSocket & HTTP Server đang lắng nghe tại: ws://0.0.0.0:${PORT}`);
      console.log(`🔗 Health Check URL:                        http://localhost:${PORT}/health`);
      console.log(`💾 Storage Backend:                         ${storageBackend.toUpperCase()}`);
      console.log(`📋 Sơ đồ kết nối:`);
      console.log(`   📱 Mobile App  <---(ws://IP:${PORT})---> SOCKET SERVER <---(ws://IP:${PORT})---> 🔌 Hardware ESP32`);
      console.log(`=============================================================\n`);
    });
  });
