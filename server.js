require("dotenv").config();
const http = require("http");
const { WebSocketServer, WebSocket } = require("ws");

const fs = require("fs");
const path = require("path");

const PORT = parseInt(process.env.PORT || "81", 10);
const GATEWAY_NAME = process.env.GATEWAY_NAME || "Watering Socket Gateway";

// File lưu trữ lịch hẹn tưới & cấu hình hệ thống bền vững trên Server
const DATA_DIR = path.join(__dirname, "data");
const SCHEDULE_FILE = path.join(DATA_DIR, "schedule.json");
const SYSTEM_CONFIG_FILE = path.join(DATA_DIR, "system_config.json");
const PUSH_TOKENS_FILE = path.join(DATA_DIR, "push_tokens.json");

function loadScheduleFromFile() {
  try {
    if (fs.existsSync(SCHEDULE_FILE)) {
      const content = fs.readFileSync(SCHEDULE_FILE, "utf-8");
      const parsed = JSON.parse(content);
      const startTimes = Array.isArray(parsed.start_times)
        ? parsed.start_times
        : ["06:00", "17:00"];
      const activeMode =
        parsed.active_mode === "groups" || parsed.active_mode === "relays"
          ? parsed.active_mode
          : "relays";
      console.log(
        `📋 [Server Gateway] Đã nạp lịch hẹn từ file:`,
        startTimes,
        "| active_mode:",
        activeMode
      );
      return { start_times: startTimes, active_mode: activeMode };
    }
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi nạp schedule.json:", e.message);
  }
  return { start_times: ["06:00", "17:00"], active_mode: "relays" };
}

function saveScheduleToFile(times, activeMode = "relays") {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(
      SCHEDULE_FILE,
      JSON.stringify(
        {
          start_times: times,
          active_mode: activeMode,
          updated_at: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf-8"
    );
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
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(
      SYSTEM_CONFIG_FILE,
      JSON.stringify({ locked_valves: lockedValves, updated_at: new Date().toISOString() }, null, 2),
      "utf-8"
    );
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
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(
      PUSH_TOKENS_FILE,
      JSON.stringify({ tokens: tokens, updated_at: new Date().toISOString() }, null, 2),
      "utf-8"
    );
  } catch (e) {
    console.error("⚠️ [Server Gateway] Lỗi khi ghi file push_tokens.json:", e.message);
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
let serverActiveMode = initialScheduleData.active_mode;
let serverLockedValves = loadSystemConfigFromFile();
let lastServerTriggerKey = "";
let lastKnownRunningState = false;
let manualStopRequested = false;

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
    lastServerTriggerKey = triggerKey;
    if (hardwareClients.size === 0) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng chưa có bo mạch ESP32 nào kết nối.`);
      return;
    }
    if (isHardwareOtaBusy(lastStatusUpdate)) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng ESP32 đang cập nhật Firmware OTA, bỏ qua.`);
      return;
    }
    if (isHardwareRunning(lastStatusUpdate)) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng ESP32 đang trong trạng thái tưới tự động.`);
      return;
    }
    const effectiveMode =
      lastStatusUpdate &&
      (lastStatusUpdate.mode === "groups" || lastStatusUpdate.mode === "relays")
        ? lastStatusUpdate.mode
        : serverActiveMode;
    const startCmd =
      effectiveMode === "groups" ? "start_profile_groups" : "start_profile_relays";
    console.log(
      `⏰ [Server Gateway] ĐÚNG GIỜ HẸN TƯỚI TỰ ĐỘNG (${triggerKey} UTC+7)! Đang phát lệnh ${startCmd} tới Hardware...`
    );
    const autoPayload = JSON.stringify({ cmd: startCmd });
    for (const hw of hardwareClients) {
      if (hw.readyState === WebSocket.OPEN) {
        hw.send(autoPayload);
      }
    }
  }
}

setInterval(checkServerSchedule, 10000);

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
        }

        // Lưu trạng thái gần nhất vào RAM và kích hoạt thông báo Push khi trạng thái tưới tự động thay đổi
        if (data.event === "status_update") {
          const prevRunning = lastKnownRunningState;
          const nowRunning = isHardwareRunning(data);
          const isStoppedState =
            typeof data.system_state === "string" &&
            data.system_state.toLowerCase() === "stop";

          if (!prevRunning && nowRunning) {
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

          // Đồng bộ Single Source of Truth từ ESP32: mode, locked_valves, safety_valves, fw_version, ota_state
          if (data.mode === "relays" || data.mode === "groups") {
            if (serverActiveMode !== data.mode) {
              serverActiveMode = data.mode;
              saveScheduleToFile(serverScheduledTimes, serverActiveMode);
              if (lastProfile) {
                lastProfile.mode = serverActiveMode;
                lastProfile.active_mode = serverActiveMode;
              }
            }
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
          if (data.mode === "relays" || data.mode === "groups") {
            serverActiveMode = data.mode;
            saveScheduleToFile(serverScheduledTimes, serverActiveMode);
            if (lastProfile) {
              lastProfile.mode = serverActiveMode;
              lastProfile.active_mode = serverActiveMode;
            }
          }
          if (Array.isArray(data.safety_valves) && data.safety_valves.length > 0) {
            lastSafetyValves = normalizeValveArray(data.safety_valves);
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
            saveScheduleToFile(serverScheduledTimes, serverActiveMode);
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
          // Đồng bộ mode từ ESP32 (nếu có) và đính kèm lịch hẹn giờ do Server quản lý
          if (data.mode === "relays" || data.mode === "groups") {
            if (serverActiveMode !== data.mode) {
              serverActiveMode = data.mode;
              saveScheduleToFile(serverScheduledTimes, serverActiveMode);
            }
          } else {
            data.mode = serverActiveMode;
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

server.listen(PORT, "0.0.0.0", () => {
  console.log(`\n=============================================================`);
  console.log(`🌱 WATERING SYSTEM - BIDIRECTIONAL SOCKET SERVER GATEWAY`);
  console.log(`=============================================================`);
  console.log(`🚀 WebSocket & HTTP Server đang lắng nghe tại: ws://0.0.0.0:${PORT}`);
  console.log(`🔗 Health Check URL:                        http://localhost:${PORT}/health`);
  console.log(`📋 Sơ đồ kết nối:`);
  console.log(`   📱 Mobile App  <---(ws://IP:${PORT})---> SOCKET SERVER <---(ws://IP:${PORT})---> 🔌 Hardware ESP32`);
  console.log(`=============================================================\n`);
});
