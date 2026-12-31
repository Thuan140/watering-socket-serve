# 🌱 Watering Socket Server Gateway

Hệ thống WebSocket & HTTP Gateway nhẹ làm cầu nối thời gian thực 2 chiều giữa **Mobile App** và **Hardware (ESP32)**, kèm hẹn giờ tưới tự động 24/7 và lưu trữ bền vững qua Upstash Redis.

```text
Mobile App <---(WebSocket)---> SOCKET SERVER GATEWAY <---(WebSocket)---> Hardware (ESP32)
                                        |
                                        v
                              Upstash Redis (REST API)
```

---

## 🌟 Tính Năng Chính

- **Relay 2 chiều tức thì**: Chuyển tiếp lệnh từ Mobile App tới ESP32 và broadcast trạng thái van/tiến trình/OTA ngược lại App.
- **Chế độ Nhóm duy nhất (`groups`)**: Luôn kích hoạt `start_profile_groups`, tự động đồng bộ `get_profile` khi ESP32 kết nối và tự chuyển ngầm `change_mode: "groups"` nếu bo mạch đang ở `relays`.
- **Hẹn giờ tự động 24/7 & Xác nhận ACK (UTC+7)**:
  - Đúng giờ hẹn, gửi `start_profile_groups` và chờ ACK trong **15 giây** (tự đồng bộ 1 lần nếu gặp `MODE_MISMATCH`).
  - **Không chạy bù muộn**: nếu ESP32 ngoại tuyến, bận OTA, đang chạy, trả lỗi phần cứng hoặc quá 15s không ACK → gửi **Expo Push Notification** báo rõ lý do để người dùng tự quyết định.
- **Lưu trữ bền vững**: Lưu `start_times` (hỗ trợ cả `[]`), `locked_valves` và `push_tokens` lên **Upstash Redis REST API** (không cần cài thêm package); tự động fallback về thư mục `data/*.json` khi chạy local.
- **HTTP Health Check (`/health`)**: Trả về trạng thái kết nối ESP32/Mobile, lịch hẹn, phiên bản firmware và `storage_backend` (`"upstash"` hoặc `"file"`).

---

## 🚀 Cài Đặt & Chạy Server (Local)

```bash
cd socket-server
npm install
npm start       # Hoặc: npm run dev (tự động reload khi sửa code)
```

*Mặc định chạy tại cổng `81` (`ws://0.0.0.0:81`), kiểm tra sức khỏe tại `http://localhost:81/health`.*

---

## 🔌 Cấu Hình Kết Nối Thiết Bị

- **Bo mạch ESP32**: `ws://<IP_SERVER>:81?role=hardware` (Local) hoặc `wss://<DOMAIN>?role=hardware` (Cloud).
- **Mobile App**: `ws://<IP_SERVER>:81` (Local) hoặc `wss://<DOMAIN>` (Cloud).

---

## ☁️ Deploy Lên Cloud (Render + Upstash + cron-job.org)

1. **Render Web Service:**
   - **Start Command:** `node server.js`
   - **Health Check Path:** `/health`
   - **Environment Variables:**
     - `UPSTASH_REDIS_REST_URL`: REST URL từ Upstash Redis (`watering-db`, region Singapore `ap-southeast-1`)
     - `UPSTASH_REDIS_REST_TOKEN`: REST Token tương ứng
2. **Kiểm tra sau deploy:** Mở `https://watering-socket-serve.onrender.com/health` xác nhận `"storage_backend": "upstash"`.
3. **Giữ Render Free thức 24/7:** Tạo lịch cron trên `cron-job.org` gọi `GET https://watering-socket-serve.onrender.com/health` mỗi **10 phút** (`*/10 * * * *`).
