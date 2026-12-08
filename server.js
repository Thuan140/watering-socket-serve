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
        name: "Watering Socket Gateway",
        uptime_sec: Math.floor(process.uptime()),
        hardware_clients: hardwareClients.size,
        mobile_clients: mobileClients.size,
        scheduled_times: serverScheduledTimes,
        active_mode: serverActiveMode,
        locked_valves: serverLockedValves,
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
let lastHardwareConfig = null;
const initialScheduleData = loadScheduleFromFile();
let serverScheduledTimes = initialScheduleData.start_times;
let serverActiveMode = initialScheduleData.active_mode;
let serverLockedValves = loadSystemConfigFromFile();
let lastServerTriggerMinute = "";

function isHardwareRunning(statusData) {
  if (!statusData) return false;
  if (typeof statusData.system_state === "string") {
    const state = statusData.system_state.toLowerCase();
    return state === "profile" || state === "starting";
  }
  return Boolean(statusData.auto_running);
}

function checkServerSchedule() {
  const now = new Date();
  // Giờ Việt Nam UTC+7
  const vnTime = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Ho_Chi_Minh" }));
  const hours = vnTime.getHours().toString().padStart(2, "0");
  const minutes = vnTime.getMinutes().toString().padStart(2, "0");
  const timeStr = `${hours}:${minutes}`;

  if (timeStr === lastServerTriggerMinute) return;

  if (serverScheduledTimes.includes(timeStr)) {
    lastServerTriggerMinute = timeStr;
    if (isHardwareRunning(lastStatusUpdate)) {
      console.log(`⏰ [Server Gateway] Giờ hẹn (${timeStr}) nhưng ESP32 đang trong trạng thái tưới tự động.`);
      return;
    }
    const startCmd =
      serverActiveMode === "groups" ? "start_profile_groups" : "start_profile_relays";
    console.log(
      `⏰ [Server Gateway] ĐÚNG GIỜ HẸN TƯỚI TỰ ĐỘNG (${timeStr} UTC+7)! Đang phát lệnh ${startCmd} tới Hardware...`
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

function getClientIp(req) {
  return req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown";
}

function logTimestamp() {
  return new Date().toLocaleTimeString("vi-VN", { hour12: false });
}

wss.on("connection", (ws, req) => {
  const ip = getClientIp(req);
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const roleParam = url.searchParams.get("role");

  // Nếu client kết nối với ?role=hardware thì đăng ký Hardware ngay
  let clientRole = roleParam === "hardware" ? "HARDWARE" : "MOBILE";
  if (roleParam === "hardware") {
    hardwareClients.add(ws);
    console.log(`🔌 [${logTimestamp()}] [HARDWARE ĐÃ KẾT NỐI] Từ IP: ${ip} (Tổng Hardware: ${hardwareClients.size})`);
  } else {
    mobileClients.add(ws);
    console.log(`📱 [${logTimestamp()}] [MOBILE ĐÃ KẾT NỐI] Từ IP: ${ip} (Tổng Mobile: ${mobileClients.size})`);

    // Gửi thông báo kết nối thành công và nạp trạng thái van gần nhất (nếu có)
    try {
      ws.send(JSON.stringify({ status: "CONNECTED", message: "Connected to Watering Socket Gateway" }));
      if (lastStatusUpdate) {
        ws.send(JSON.stringify(lastStatusUpdate));
      }
      if (lastProfile) {
        lastProfile.start_times = serverScheduledTimes;
        lastProfile.active_mode = serverActiveMode;
        ws.send(JSON.stringify(lastProfile));
      }
      if (lastHardwareConfig) {
        ws.send(JSON.stringify(lastHardwareConfig));
      }
      ws.send(
        JSON.stringify({
          event: "system_config",
          locked_valves: serverLockedValves,
          active_mode: serverActiveMode,
        })
      );
    } catch (e) { }
  }

  ws.on("message", (rawMessage) => {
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
        }

        // Lưu trạng thái gần nhất vào RAM và kích hoạt thông báo Push khi trạng thái tưới tự động thay đổi
        if (data.event === "status_update") {
          const prevRunning = isHardwareRunning(lastStatusUpdate);
          const nowRunning = isHardwareRunning(data);
          const isStoppedState =
            typeof data.system_state === "string" &&
            data.system_state.toLowerCase() === "stop";

          if (!prevRunning && nowRunning) {
            console.log(`🔔 [Push Notification] Kích hoạt thông báo: BẮT ĐẦU tưới tự động!`);
            sendExpoPushNotification(
              "🌱 Hệ Thống Đang Tưới Tự Động",
              "Chu trình tưới tự động đã được kích hoạt thành công.",
              { event: "auto_start" }
            );
          } else if (prevRunning && !nowRunning && isStoppedState) {
            console.log(`🔔 [Push Notification] Kích hoạt thông báo: HOÀN TẤT chu trình tưới!`);
            sendExpoPushNotification(
              "✅ Hoàn Thành Chu Trình Tưới",
              "Hệ thống đã hoàn tất chu trình tưới tự động an toàn.",
              { event: "auto_finish" }
            );
          }

          lastStatusUpdate = data;
        }
        if (data.cmd === "set_profile" && data.status === "ok" && data.mode === "groups") {
          if (pendingGroupsPayload) {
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
        if (data.cmd === "set_profile" && data.status === "error") {
          pendingGroupsPayload = null;
        }
        if (data.cmd === "get_profile" && data.status === "ok") {
          // Tự động đính kèm lịch hẹn giờ & chế độ đang áp dụng do Server quản lý vào phản hồi profile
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
          if (serverActiveMode === "groups") {
            serverActiveMode = "relays";
            saveScheduleToFile(serverScheduledTimes, serverActiveMode);
            if (lastProfile) lastProfile.active_mode = serverActiveMode;
            const modePayload = JSON.stringify({
              event: "system_config",
              locked_valves: serverLockedValves,
              active_mode: serverActiveMode,
            });
            for (const m of mobileClients) {
              if (m.readyState === WebSocket.OPEN) m.send(modePayload);
            }
          }
        }
        if ((data.cmd === "get_config" || data.cmd === "set_config" || data.cmd === "reset_config") && data.status === "ok") {
          lastHardwareConfig = {
            status: "ok",
            cmd: "get_config",
            nc_valves: Array.isArray(data.nc_valves) ? data.nc_valves : [],
            safety_valve: typeof data.safety_valve === "number" ? data.safety_valve : 1,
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

        console.log(`📤 [${logTimestamp()}] [Mobile -> Hardware]: Lệnh "${data.cmd}" |`, JSON.stringify(data));

        // 1. Quản lý Cấu hình Hệ thống, Danh sách Van Khóa & Chế độ Slot độc quyền (Mobile <-> Server)
        if (data.cmd === "get_system_config") {
          ws.send(
            JSON.stringify({
              status: "ok",
              cmd: "get_system_config",
              locked_valves: serverLockedValves,
              active_mode: serverActiveMode,
            })
          );
          return;
        }

        if (data.cmd === "set_active_mode") {
          const nextMode = data.active_mode;
          if (nextMode !== "relays" && nextMode !== "groups") {
            ws.send(
              JSON.stringify({
                status: "error",
                cmd: "set_active_mode",
                message: "Chế độ chỉ hỗ trợ 'relays' hoặc 'groups'.",
              })
            );
            return;
          }
          if (isHardwareRunning(lastStatusUpdate)) {
            ws.send(
              JSON.stringify({
                status: "error",
                cmd: "set_active_mode",
                message: "Không thể đổi chế độ khi hệ thống đang chạy chu trình tưới!",
              })
            );
            return;
          }
          if (
            nextMode === "groups" &&
            lastProfile &&
            lastProfile.groups_profile &&
            Array.isArray(lastProfile.groups_profile.groups) &&
            lastProfile.groups_profile.groups.length === 0
          ) {
            ws.send(
              JSON.stringify({
                status: "error",
                cmd: "set_active_mode",
                message: "Slot 2 chưa có nhóm nào. Vui lòng tạo ít nhất 1 nhóm trước khi kích hoạt!",
              })
            );
            return;
          }
          serverActiveMode = nextMode;
          saveScheduleToFile(serverScheduledTimes, serverActiveMode);
          if (lastProfile) {
            lastProfile.active_mode = serverActiveMode;
          }
          const modeNotifyPayload = JSON.stringify({
            event: "system_config",
            locked_valves: serverLockedValves,
            active_mode: serverActiveMode,
          });
          for (const m of mobileClients) {
            if (m.readyState === WebSocket.OPEN) {
              m.send(modeNotifyPayload);
            }
          }
          ws.send(
            JSON.stringify({
              status: "ok",
              cmd: "set_active_mode",
              active_mode: serverActiveMode,
            })
          );
          return;
        }

        if (data.cmd === "set_system_config" && Array.isArray(data.locked_valves)) {
          serverLockedValves = data.locked_valves
            .map(Number)
            .filter((v) => !isNaN(v) && v >= 1 && v <= 20);
          saveSystemConfigToFile(serverLockedValves);
          console.log(`🔒 [${logTimestamp()}] [Server Gateway] Đã lưu danh sách van khóa vào file:`, serverLockedValves);

          const notifyPayload = JSON.stringify({
            event: "system_config",
            locked_valves: serverLockedValves,
            active_mode: serverActiveMode,
          });
          for (const m of mobileClients) {
            if (m.readyState === WebSocket.OPEN) {
              m.send(notifyPayload);
            }
          }
          ws.send(
            JSON.stringify({
              status: "ok",
              cmd: "set_system_config",
              locked_valves: serverLockedValves,
              active_mode: serverActiveMode,
            })
          );
          return;
        }

        // 1b. Safety Guard: Khóa chạy chéo slot (chỉ cho chạy đúng slot đang kích hoạt)
        if (data.cmd === "start_profile_relays" && serverActiveMode !== "relays") {
          ws.send(
            JSON.stringify({
              status: "error",
              cmd: "start_profile_relays",
              message: "Đang kích hoạt Slot 2 (Theo nhóm), không thể chạy Slot 1 (Tuần tự).",
            })
          );
          return;
        }
        if (data.cmd === "start_profile_groups" && serverActiveMode !== "groups") {
          ws.send(
            JSON.stringify({
              status: "error",
              cmd: "start_profile_groups",
              message: "Đang kích hoạt Slot 1 (Tuần tự), không thể chạy Slot 2 (Theo nhóm).",
            })
          );
          return;
        }

        // 2. Lớp kiểm soát an toàn (Safety Guard): Chặn bật van nếu van đang bị khóa trong Cài Đặt Hệ Thống
        if (
          data.cmd === "toggle_valve" &&
          (data.state === undefined || data.state === 1) &&
          serverLockedValves.includes(data.valve)
        ) {
          console.warn(`⚠️ [${logTimestamp()}] [Safety Guard] Từ chối mở Van ${data.valve} do đang bị khóa trong Cài Đặt Hệ Thống.`);
          ws.send(
            JSON.stringify({
              status: "error",
              cmd: "toggle_valve",
              message: `Van ${data.valve} đang bị khóa trong Cài Đặt Hệ Thống! Không thể bật thủ công.`,
            })
          );
          return;
        }

        // 3. Quản lý Push Token Thông Báo (Đăng ký / Bật / Tắt)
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
        if (data.cmd === "set_profile") {
          // Validate bổ sung cho Slot 2 (groups): tối đa 2 van/nhóm và không trùng van giữa các nhóm
          if (Array.isArray(data.groups)) {
            const usedValvesAcrossGroups = new Set();
            for (let idx = 0; idx < data.groups.length; idx++) {
              const g = data.groups[idx];
              if (!g || !Array.isArray(g.relays)) continue;
              if (g.relays.length > 2) {
                ws.send(
                  JSON.stringify({
                    status: "error",
                    cmd: "set_profile",
                    message: `Nhom ${idx + 1} chi duoc toi da 2 van`,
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

          let scheduleChanged = false;
          if (Array.isArray(data.start_times)) {
            serverScheduledTimes = data.start_times.map((t) => t.trim()).filter(Boolean);
            scheduleChanged = true;
          }
          if (data.active_mode === "relays" || data.active_mode === "groups") {
            serverActiveMode = data.active_mode;
            scheduleChanged = true;
          }
          if (scheduleChanged) {
            saveScheduleToFile(serverScheduledTimes, serverActiveMode);
            if (lastProfile) {
              lastProfile.start_times = serverScheduledTimes;
              lastProfile.active_mode = serverActiveMode;
            }
            console.log(`📋 [${logTimestamp()}] [Server Gateway] Đã lưu lịch hẹn & chế độ:`, serverScheduledTimes, serverActiveMode);
          }
          // Cắt bỏ các field không thuộc protocol phần cứng trước khi gửi xuống ESP32
          const { start_times, active_mode, name, ...hwProfilePayload } = data;
          if (Array.isArray(hwProfilePayload.groups) && hardwareClients.size > 0) {
            pendingGroupsPayload = hwProfilePayload.groups.map((g) => ({
              relays: [...g.relays].sort((a, b) => a - b),
              duration_sec: g.duration_sec,
            }));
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
                  start_times: serverScheduledTimes,
                  active_mode: serverActiveMode,
                }
              : {
                  status: "ok",
                  cmd: "get_profile",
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
            ws.send(JSON.stringify(lastHardwareConfig));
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

      // Thông báo cho Mobile biết bo mạch đã mất kết nối
      const offlineNotify = JSON.stringify({
        event: "hardware_status",
        online: false,
        message: "Bo mạch ESP32 đã ngắt kết nối khỏi Server",
      });
      for (const m of mobileClients) {
        if (m.readyState === WebSocket.OPEN) m.send(offlineNotify);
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
