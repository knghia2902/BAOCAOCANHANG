# Roadmap: Góc Nhỏ Tiện Ích Của Ánh (PDF & OCR Utilities)

## Overview

Implement serverless, client-side PDF document parsing, Optical Character Recognition (OCR), and file formatting conversions directly in the browser using Web Workers. This roadmap goes from installing core dependencies to writing text/table coordinate grouping algorithms, setting up background Tesseract.js threads, building HTML-to-PDF preview streams, and deploying the new utilities tab inside the Vue 3 portfolio app.

## Milestones

- ✅ **v1.0 MVP** — Phases 1-4 (shipped 2026-07-25)
- 🚧 **v1.1 Theo dõi Cân Kho và Container** — Phases 5-7 (in progress)

## Phases

<details>
<summary>✅ v1.0 MVP (Phases 1-4) — SHIPPED 2026-07-25</summary>

- [x] Phase 1: Dependency Setup & Worker Infrastructure (2/2 plans) — completed 2026-05-29
- [x] Phase 2: PDF Parsing & OCR Implementation (3/3 plans) — completed 2026-05-29
- [x] Phase 3: Document Conversion Pipelines (2/2 plans) — completed 2026-05-30
- [x] Phase 4: UI Integration & Formats Dashboard (2/2 plans) — completed 2026-06-01

</details>

### 🚧 v1.1 Theo dõi Cân Kho và Container (In Progress / Planned)

- [x] **Phase 5: Supabase Schema & WeighbridgeOtherService**
  - **Goal**: Create Supabase table `weighbridge_other_tickets` and implement `WeighbridgeOtherService.ts` for Excel import/parsing and Supabase CRUD.
  - **Depends on**: v1.0
  - **Requirements**: IMP-01, IMP-02, DB-01, DB-02
  - **Success Criteria**:
    1. Table schema `weighbridge_other_tickets` created on Supabase.
    2. WeighbridgeOtherService implements Excel parsing and bulk chunk uploading.
    3. Imported records are successfully saved to Supabase without duplicates.
  - **Plans**: 2 plans
    - 05-01: Create Supabase table schema and TypeScript models.
    - 05-02: Implement WeighbridgeOtherService.ts with Excel parsing and Supabase CRUD.

- [x] **Phase 6: UI Dashboard & Sidebar Navigation**
  - **Goal**: Integrate the lookup dashboard into the left sidebar of CargoAllocator.vue and build the core import/table views.
  - **Depends on**: Phase 5
  - **Requirements**: UI-01, UI-02
  - **Success Criteria**:
    1. Navigation item "Lịch sử cân Kho & Container" is added to CargoAllocator.vue left sidebar.
    2. Selecting navigation loads the WeighbridgeOtherManager.vue view component.
    3. UI displays imported records in a clean, paginated table list.
  - **Plans**: 2 plans
    - 06-01: Hook sidebar navigation in CargoAllocator.vue to a new sub-view `'other_tickets'`.
    - 06-02: Build WeighbridgeOtherManager.vue with upload panel and records table.

- [ ] **Phase 7: Advanced Filtering & Excel Export**
  - **Goal**: Finish the lookup dashboard with advanced search filters and Excel export capability.
  - **Depends on**: Phase 6
  - **Requirements**: QRY-01, QRY-02
  - **Success Criteria**:
    1. Records can be filtered by plate number, container number, ticket number, date range, and record type.
    2. Filtered records can be exported and downloaded back as an Excel (.xlsx) file.
  - **Plans**: 2 plans
    - 07-01: Implement search filters in WeighbridgeOtherManager.vue.
    - 07-02: Add Excel export logic to WeighbridgeOtherService.ts and hook up download button.

- [x] **Phase 8: Phân loại tàu Đang làm hàng & Đã xong**
  - **Goal**: Tách riêng tàu Đang làm hàng và Đã xong với giao diện 2 tab tại Báo cáo tổng quan / Sidebar, hỗ trợ chốt trạng thái Đã xong (chuyển sang Read-only) và chỉ cho phép Admin mở lại.
  - **Depends on**: Phase 7
  - **Requirements**: VESSEL-01, VESSEL-02
  - **Success Criteria**:
    1. Tiêu đề báo cáo tổng hợp tàu có nút chuyển trạng thái "Đã xong" và badge hiển thị trực quan.
    2. Khi ở trạng thái "Đã xong", toàn bộ sà lan và phiếu cân thuộc tàu chuyển sang chế độ Chỉ xem (Read-only).
    3. Chỉ tài khoản Admin mới có quyền bấm nút "Mở lại: Đang làm hàng".
    4. Trang Báo cáo tổng quan và Sidebar phân tách rõ ràng thành 2 tab: "Đang làm hàng" và "Đã xong".
  - **Plans**: 2 plans
    - [x] 08-01: Cập nhật cấu trúc dữ liệu Tàu (status) và logic phân quyền Admin / Read-only trong WeighbridgeService.ts.
    - [x] 08-02: Tích hợp 2 tab chuyển đổi ở Báo cáo tổng quan & Sidebar, gắn nút chuyển trạng thái trên tiêu đề tàu trong WeighbridgePrinter.vue.

## Progress

| Phase | Milestone | Plans Complete | Status | Completed |
|-------|-----------|----------------|--------|-----------|
| 1. Setup | v1.0 | 2/2 | Complete | 2026-05-29 |
| 2. Parsing & OCR | v1.0 | 3/3 | Complete | 2026-05-29 |
| 3. Pipelines | v1.0 | 2/2 | Complete | 2026-05-30 |
| 4. UI Dashboard | v1.0 | 2/2 | Complete | 2026-06-01 |
| 5. Schema & Service | v1.1 | 2/2 | Complete | 2026-07-27 |
| 6. UI Integration | v1.1 | 2/2 | Complete | 2026-07-27 |
| 7. Filtering & Export | v1.1 | 0/2 | Not started | - |
| 8. Phân loại tàu | v1.1 | 2/2 | Complete | 2026-09-11 |
| 9. Allocator DB & Recovery | v1.1 | 2/2 | Complete | 2026-09-17 |
| 10. Enterprise Upgrade | v1.1 | 4/4 | Complete | 2026-09-19 |
| 11. Direct Barge Sync | v1.1 | 2/2 | Complete | 2026-09-23 |
| 12. Single Barge Allocator | v1.1 | 2/2 | Complete | 2026-09-23 |
| 13. Sync Barge Profile | v1.1 | 1/1 | Complete | 2026-09-24 |
| 14. Lọc kỳ phí & Trọng tải Excel | v1.1 | 1/1 | Complete | 2026-09-28 |
| 15. Kéo thả sà lan an toàn | v1.2 | 1/1 | Complete    | 2026-10-15 |
| 16. Hợp nhất sà lan & lọc trạng thái | v1.2 | 1/1 | Complete    | 2026-10-18 |
| 17. Phân nhóm sà lan De Heus | v1.2 | 1/1 | Complete    | 2026-10-19 |
| 18. Sao lưu & Khôi phục Google Drive (/admin) | v1.2 | 0/2 | Not started | - |
| 19. Tách sà lan De Heus theo Khóa/Mở | v1.2 | 1/1 | Complete    | 2026-10-21 |
| 20. Quản lý & Báo cáo Tồn Kho 4 Kho Hàng Sáng | v1.2 | 3/3 | Complete | 2026-10-21 |
| 21. Sơ đồ trực quan Kho cảng Nguyên Ngọc | v1.2 | 2/2 | Complete | 2026-10-26 |
| 22. Sơ đồ cây điều hướng & Workspace hợp nhất | v1.2 | 3/3 | Complete    | 2026-11-05 |
| 23. Quyết toán Lô hàng, DNTT & Lưu sà lan | v1.2 | 3/3 | Complete    | 2026-11-11 |
| 24. Tối ưu hóa Tốc độ Truy vấn Web & Hiệu năng (GSD + GitNexus) | v1.2 | 1/2 | In Progress (Wave 1 Complete) | - |
| 25. Chuẩn hóa toàn bộ giao diện theo DESIGN.md | v1.2 | 5/5 | Complete | 2026-11-26 |
| 26. Khởi tạo Tồn đầu Bãi Container Eastwood (Baseline Excel/CSV) | v1.2 | 1/1 | Complete | 2026-11-28 |

### Phase 9: allocator-database-migration-and-recovery

**Goal:** Thiết kế bảng quan hệ riêng `allocator_history_trips` trên Supabase, migrate 16,303 trips lịch sử từ content.settings, khôi phục an toàn 1,657 chuyến bị thiếu (từ 11/09 - 15/09) dựa trên weighbridge_trucks & barges config, và cập nhật CargoAllocator.vue đọc/ghi trực tiếp bảng mới.
**Requirements**: DB-MIGRATE-01, DATA-RECOVER-01, ALLOCATOR-SYNC-01
**Depends on:** Phase 8
**Plans:** 2 plans

Plans:

- [x] 09-01: Tạo bảng Supabase `allocator_history_trips`, script migrate 16,303 trips cũ và script khôi phục 1,657 trips thiếu với kiểm tra đối chiếu (verification check).
- [x] 09-02: Cập nhật `CargoAllocator.vue` và các service liên quan để load/save Tab 3 (Theo dõi) trực tiếp từ bảng Supabase mới, xóa bỏ phụ thuộc vào JSON blob 7MB.

### Phase 10: Enterprise Architecture Upgrade

**Goal:** Tái cấu trúc toàn diện kiến trúc enterprise: bảo mật Supabase Auth & khóa RLS policies, cài đặt Pinia với các domain stores tập trung, module hóa service layer (UserService, PermissionService, WeighbridgeService), phân rã mega-component WeighbridgePrinter thành sub-components (<500 dòng), chuẩn hóa BaseConfirmModal và thiết lập pipeline CI/CD với GitHub Actions.
**Requirements**: SEC-01, SEC-02, STATE-01, STATE-02, SVC-01, SVC-02, COMP-01, COMP-02
**Depends on:** Phase 9
**Plans:** 4 plans

Plans:

- [x] 10-01: Bảo mật và chuyển đổi Supabase Auth (SQL RLS migration, cập nhật AuthService & session JWT).
- [x] 10-02: Cài đặt Pinia và xây dựng các domain store tập trung (useWeighbridgeStore, useAllocatorStore, useAuthStore).
- [x] 10-03: Tách god-service ContentService và tổ chức lại thư mục domain services (auth, cms, weighbridge).
- [x] 10-04: Phân rã mega-component WeighbridgePrinter, tích hợp BaseConfirmModal và thiết lập GitHub Actions CI workflow.

### Phase 11: Direct Barge Sync & Allocator Streamlining

**Goal:** Bỏ tab Phân bổ trong Dữ liệu cân hàng, đồng bộ trực tiếp phiếu cân đã import sang sà lan ở Báo cáo tổng quan theo Mã lệnh (OrderNo), độc lập hành động lưu vào Sổ theo dõi tại Tab 1 (kèm xóa sạch Tab 1 sau khi lưu), loại bỏ các thẻ cấu hình phân bổ thừa, và chuẩn hóa Tab 2 Sổ theo dõi theo form gốc import.
**Requirements**: SYNC-DIRECT-01, SYNC-DIRECT-02, SYNC-DIRECT-03, SYNC-DIRECT-04, SYNC-DIRECT-05
**Depends on:** Phase 10
**Plans:** 2 plans

Plans:

- [x] 11-01: Cập nhật hàm đồng bộ sà lan tại Báo cáo tổng quan (WeighbridgePrinter.vue) để đọc trực tiếp từ phiếu cân import (`allocator_tickets`) theo Mã lệnh (`orderNo`).
- [x] 11-02: Tinh gọn Dữ liệu cân hàng (CargoAllocator.vue): bỏ tab Phân bổ, bỏ thẻ Quy tắc phân bổ & Tải trọng xe, thêm nút Lưu vào Sổ theo dõi tại Tab 1 (kèm dọn dẹp Tab 1 sau khi lưu) và chuẩn hóa form hiển thị/xuất Excel Tab 2 theo form gốc Tab 1.

### Phase 12: Dedicated Single-Barge Allocator Tool

**Goal:** Xây dựng công cụ riêng biệt "Phân bổ" với route `/split` (và alias `/tools/split`), triển khai trọn vẹn luồng 3 tab (1. Phiếu cân, 2. Phân bổ, 3. Sổ theo dõi) theo đúng logic phân bổ cũ, cho phép chọn 1 sà lan đích (mặc định/hỗ trợ NÔNG SẢN_DE HEUS hoặc sà lan bất kỳ), cấu hình giới hạn tải trọng xe & khoảng cách thời gian, tự động tách chuyến, hiển thị bảng Sổ theo dõi sau phân bổ và hỗ trợ xuất Excel.
**Requirements**: SPLIT-01, SPLIT-02, SPLIT-03, SPLIT-04
**Depends on:** Phase 11
**Plans:** 2 plans

Plans:

- [x] 12-01: Khởi tạo View/Component Phân bổ, cấu hình Route `/split` & `/tools/split`, tích hợp Tab 1 (Import phiếu cân nguồn) và Sidebar cấu hình tải trọng xe / khoảng cách thời gian.
- [x] 12-02: Tái hiện thuật toán phân bổ tách tải theo 1 sà lan đích tại Tab 2 (Xem trước & phân bổ) và xây dựng Tab 3 (Sổ theo dõi sau phân bổ kèm xuất Excel chuẩn mẫu).

### Phase 13: Truy xuất và đồng bộ hồ sơ sà lan từ lịch sử

**Goal:** Bổ sung nút "Truy xuất hồ sơ cũ" trong form hồ sơ sà lan (BargeProfileManager.vue), tự động quét tìm bản ghi sà lan có cùng tên gần nhất trong toàn bộ lịch sử các tàu/chuyến, mở hộp thoại xác nhận và nạp toàn bộ thông số kỹ thuật (trọng tải, công suất), bộ 3 giấy tờ (GCN, ĐK, BH), toàn bộ hình ảnh đính kèm và thông tin thuyền bộ sang sà lan mới (giữ nguyên thông tin chuyến hiện tại như số lệnh, hàng hóa, thời gian cập/rời).
**Requirements**: BARGE-SYNC-01, BARGE-SYNC-02
**Depends on:** Phase 12
**Plans:** 1 plan

Plans:

- [x] 13-01: Triển khai nút "Truy xuất hồ sơ cũ", logic tìm kiếm sà lan lịch sử mới nhất theo tên, hộp thoại xác nhận và nạp toàn bộ thông số, giấy tờ, ảnh và thuyền viên vào form.

### Phase 14: Lọc sà lan theo kỳ tính phí cầu bến & Xuất Excel

**Goal:** Nâng cấp bộ lọc thời gian tại Báo cáo tổng quan hệ thống sang chu kỳ tính phí cầu bến chuẩn (26 tháng trước - 25 tháng này), hỗ trợ tùy chọn khoảng ngày linh hoạt, và bổ sung cột Trọng tải sà lan vào file Excel xuất ra.
**Requirements**: WHARFAGE-FILTER-01, EXCEL-TONNAGE-01
**Depends on:** Phase 13
**Plans:** 1 plan

Plans:

- [x] 14-01: Triển khai bộ lọc chu kỳ 26-25, tùy chọn khoảng ngày và bổ sung cột Trọng tải sà lan vào file Excel xuất ra.

### Phase 15: Chuyển sà lan giữa các tàu bằng kéo thả an toàn trong Báo Cáo Tổng Quan

**Goal:** Cho phép chuyển trọn gói sà lan (cùng toàn bộ dữ liệu phiếu cân, số xe, khối lượng và hồ sơ) từ Tàu mẹ A sang Tàu mẹ B trong Báo Cáo Tổng Quan thông qua thao tác Kéo - Thả (Drag & Drop) trực quan kèm Hộp thoại xác nhận an toàn (Confirm Modal chống thả nhầm) và nút bấm chuyển tàu dự phòng trên thiết bị di động.
**Requirements**: MOVE-BARGE-01, MOVE-BARGE-02, MOVE-BARGE-03
**Depends on:** Phase 14
**Plans:** 1/1 plans complete

Plans:

- [x] 15-01: Triển khai API chuyển sà lan (`moveBarge`), tính năng kéo-thả (HTML5 Drag & Drop) trong Sidebar `WeighbridgePrinter.vue`, tích hợp Modal xác nhận chống trượt tay, chặn tàu đã chốt số liệu và nút chuyển tàu dự phòng.

### Phase 16: Hợp nhất sà lan toàn hệ thống và bộ lọc trạng thái tàu tại Báo cáo tổng quan

**Goal:** Hợp nhất toàn bộ dữ liệu sà lan (cả tàu đang làm hàng và tàu đã xong) tại bảng Báo cáo tổng quan để phục vụ tính phí cầu bến không bị chia cắt theo tab của Sidebar; đồng thời bổ sung bộ lọc Trạng thái tàu độc lập [Tất cả tàu | Tàu đang làm hàng | Tàu đã xong] trên thanh công cụ lọc.
**Requirements**: UNIFY-BARGES-01, VESSEL-FILTER-01
**Depends on:** Phase 15
**Plans:** 1 plan

Plans:

- [x] 16-01: Cập nhật allBarges gom toàn bộ sà lan hệ thống, bổ sung dropdown lọc Trạng thái tàu độc lập và cập nhật các thẻ thống kê tổng quan.

### Phase 17: Phân nhóm Sà lan Chưa phân bổ và Đã phân bổ tại Sidebar cho Tàu Nông Sản De Heus

**Goal:** Tổ chức danh sách sà lan thuộc nguồn tàu "NÔNG SẢN DE HEUS" tại Sidebar bên trái của công cụ Phân Bổ Tải Trọng (`/split`) thành 2 tab trạng thái trực quan [⏳ Chưa phân bổ | ✅ Đã phân bổ] kèm số lượng đếm; hiển thị danh sách thẻ sà lan kèm số lệnh và khối lượng; khi bấm chọn sà lan đã phân bổ thì tự động chuyển sang Tab 3 (Sổ theo dõi) để xem kết quả và xuất Excel; tự động chuyển sà lan từ Chưa phân bổ sang Đã phân bổ ngay khi lưu dữ liệu.
**Requirements**: ALLOC-GROUP-01, ALLOC-GROUP-02, ALLOC-GROUP-03
**Depends on:** Phase 12
**Plans:** 1 plan

Plans:

- [x] 17-01: Cập nhật Sidebar `SingleBargeAllocator.vue` với 2 tab trạng thái Chưa phân bổ / Đã phân bổ, danh sách thẻ sà lan chi tiết, tự động chuyển Tab 3 khi chọn sà lan đã phân bổ và tự động cập nhật trạng thái khi lưu Sổ theo dõi.

### Phase 18: Hệ thống Sao lưu & Khôi phục Tự động qua Google Drive tại `/admin`

**Goal:** Xây dựng phân hệ Sao lưu & Khôi phục toàn diện trong `/admin` (`AdminView.vue`): đóng gói toàn bộ cơ sở dữ liệu Supabase và toàn bộ hình ảnh/tài liệu trên Supabase Storage thành file nén `.zip`; tích hợp cầu nối Google Apps Script để tự động sao lưu lên Google Drive theo giờ cài đặt hằng ngày và giới hạn số bản lưu tối đa (`maxBackups`); hỗ trợ khôi phục (Restore) trực tiếp từ danh sách bản lưu trên Google Drive hoặc từ file `.zip` import từ máy tính.
**Requirements**: BACKUP-01, BACKUP-02, BACKUP-03
**Depends on:** Phase 10
**Plans:** 2 plans

Plans:

- [ ] 18-01: Xây dựng `BackupService.ts` (đóng gói/giải nén `.zip` toàn bộ bảng DB + Storage assets, kết nối Google Apps Script Bridge, bộ lập lịch tự động theo giờ & xoay vòng số bản lưu).
- [ ] 18-02: Tích hợp giao diện quản lý Backup & Restore trong `AdminView.vue` (cấu hình giờ chạy, số bản lưu, mã Google Apps Script mẫu, nút Sao lưu ngay, danh sách bản lưu trên Google Drive kèm nút Restore và Import file `.zip`).

### Phase 19: Tách sà lan Nông sản De Heus theo trạng thái Khóa/Mở tại Báo Cáo Tổng Quan

**Goal:** Đối với nguồn tàu liên tục "Nông sản De Heus" (không chấm dứt/chốt tàu như các tàu khác), tự động phân tách danh sách sà lan giữa 2 tab "Đang làm" (chỉ hiển thị sà lan đang mở `locked = false`) và "Đã xong" (hiển thị các sà lan đã chốt/khóa `locked = true`) tại cả Sidebar bên trái lẫn bảng Báo cáo tổng hợp tàu ở giữa màn hình, giúp tiết kiệm diện tích Sidebar và đồng bộ thống kê theo từng trạng thái.
**Requirements**: DEHEUS-SPLIT-01, DEHEUS-SPLIT-02
**Depends on:** Phase 8, Phase 16
**Plans:** 1 plan

Plans:

- [x] 19-01: Cập nhật bộ lọc trạng thái tàu/sà lan (`inProgressVessels`, `doneVessels`, `filteredVesselBarges`, `allBarges`, `toggleBargeLock`) và ẩn nút Chốt số liệu tàu đối với nguồn Nông sản De Heus trong `WeighbridgePrinter.vue`.

### Phase 20: Quản lý & Báo cáo Tồn Kho 4 Kho Hàng Sáng

**Goal:** Xây dựng phân hệ Quản lý & Báo cáo Tồn Kho 4 Kho (`KHO 1`, `KHO 2`, `KHO 3`, `KHO 4`) tự động cộng dồn lịch sử xuyên suốt: hỗ trợ khởi tạo lịch sử từ file Excel Báo cáo Tồn kho đang dùng (`IMPORT`, `EXPORT`, `ĐI THẲNG`, `Data`, `Tồn đầu`), import 1 chạm từ file CSV trạm cân mỗi sáng (tự động quy đổi ngày báo cáo theo ca 6h sáng, tự động phân loại Nhập kho / Xuất kho / Đi thẳng và đẩy luôn chuyến xuất sang Dữ liệu cân hàng & Báo cáo tổng quan), hiển thị bảng tổng hợp `FINAL` kèm nút chụp/copy ảnh gửi Zalo và xuất file Excel đa sheet chuẩn mẫu từng khách hàng.
**Requirements**: INV-01, INV-02, INV-03, INV-04, INV-05
**Depends on:** Phase 11, Phase 19
**Plans:** 3 plans

Plans:

- [x] 20-01: Thiết kế bảng dữ liệu Supabase & `WarehouseInventoryService.ts` (logic cắt ca 6h sáng, phân loại Nhập kho / Xuất kho / Đi thẳng từ CSV, nạp lịch sử từ file Excel mẫu 4 kho, và tự động đẩy chuyến xuất sang `allocator_tickets` / Sà lan).
- [x] 20-02: Xây dựng giao diện Quản lý & Báo cáo Tồn Kho 4 Kho (bảng tổng hợp `FINAL` cộng dồn xuyên suốt theo từng kho & chế độ ghép ngang Kho 1-2-3, chi tiết `IMPORT / EXPORT / ĐI THẲNG`, kèm nút chụp/copy ảnh bảng tổng hợp gửi Zalo).
- [x] 20-03: Triển khai trình xuất file Excel Báo cáo Tồn kho chuẩn mẫu khách hàng (đa sheet `IMPORT`, `EXPORT`, `FINAL`, `ĐI THẲNG / XÁ THẲNG`, `Data` giữ nguyên công thức `SUMIFS`/`SUMIF` và định dạng in ấn).

### Phase 21: Sơ đồ trực quan Kho cảng Nguyên Ngọc (Interactive Warehouse Map)

**Goal:** Xây dựng công cụ theo dõi & chỉnh sửa **Sơ đồ kho cảng Nguyên Ngọc (TVPL)** trực tiếp trong màn hình Báo Cáo Tồn Kho 4 Kho (`/tools/warehouse`): hiển thị mặt bằng 5 phân khu (`BÃI CONT`, `KHO 1`, `KHO 2`, `KHO 3`, `KHO 4`), tự động đồng bộ Tên khách hàng và Khối lượng tồn cuối từ dữ liệu 4 Kho, hỗ trợ vẽ/kéo thả các đỉnh đa giác (polygons) biểu diễn vùng hàng hóa thực tế theo từng ô kho (kèm cơ chế bắt dính vạch ô & cạnh tường), lưu trữ trạng thái lên Supabase, phân quyền Xem / Chỉnh sửa theo vai trò người dùng (`authStore`), và hỗ trợ chụp/copy ảnh sơ đồ nét cao.
**Requirements**: WMAP-01, WMAP-02, WMAP-03
**Depends on:** Phase 20
**Plans:** 2 plans

Plans:

- [x] 21-01: Thiết kế cấu trúc dữ liệu Sơ đồ kho (`WarehouseMapConfig` / đa giác mặc định 4 kho & Bãi Cont), tích hợp đồng bộ lưu/tải trên Supabase trong `WarehouseInventoryService.ts` và liên kết tự động với số Tồn cuối 4 Kho.
- [x] 21-02: Xây dựng component `WarehouseVisualMap.vue` (vẽ SVG 5 phân khu chuẩn mẫu TVPL, trình kéo thả/thêm/xóa đỉnh đa giác có bắt dính theo ô kho, chế độ Xem/Chỉnh sửa theo phân quyền `authStore`, xuất/copy ảnh PNG) và tích hợp vào `WarehouseInventoryManager.vue`.

### Phase 22: Sơ đồ cây điều hướng 2 phân hệ và Không gian làm việc hợp nhất

**Goal:** Thiết kế và xây dựng Không gian làm việc hợp nhất (Unified Workspace) với Sơ đồ cây điều hướng bên trái (Collapsible Sidebar Tree) gồm 2 nhánh lớn [PHÂN HỆ] và [DANH MỤC], có nút thu gọn linh hoạt và cơ chế KeepAlive bảo toàn phiên làm việc. Tách biệt màn hình Tạo nguồn tàu tinh gọn (không chứa dữ liệu cân), xây dựng cổng tiếp nhận 2 file cân nguồn (File 1: Cân xá thẳng xuống sà lan, File 2: Cân nhập kho), phân luồng tự động sang 3 loại Báo cáo (Tồn kho 4 kho, Lô hàng tiến độ tàu, Phân bổ De Heus) & Biên bản sà lan, đồng thời chuẩn hóa khu vực Danh mục nền tảng dùng chung (Xe, Khách hàng, Kho hàng, Hàng hóa).
**Requirements**: WORKSPACE-TREE-01, WORKSPACE-TREE-02, WORKSPACE-TREE-03
**Depends on:** Phase 20, Phase 21
**Plans:** 3/3 plans complete

Plans:

- [x] 22-01: Xây dựng khung giao diện Sơ đồ cây điều hướng (Collapsible Tree Sidebar) với 2 nhánh [PHÂN HỆ] & [DANH MỤC], nút thu gọn mở rộng, và cơ chế KeepAlive giữ nguyên trạng thái làm việc khi chuyển đổi.
- [x] 22-02: Phân tách màn hình "Tạo nguồn tàu" tinh gọn (chỉ quản lý tàu mẹ, hầm hàng, sà lan tiếp nhận - không lẫn dữ liệu cân) và xây dựng cổng tiếp nhận "Dữ liệu cân" cho 2 file (Cân xá thẳng sà lan & Cân nhập kho).
- [x] 22-03: Liên thông dữ liệu tự động từ 2 file cân sang 3 Báo cáo (Tồn kho, Lô hàng, Phân bổ De Heus) & Biên bản sà lan, đồng thời kết nối khu vực Danh mục dùng chung (Xe, Khách hàng, Kho hàng).

### Phase 23: Quyết toán Lô hàng, Đề nghị thanh toán (DNTT) & Bảng kê Lưu sà lan theo Hợp đồng và Biến động giá dầu

**Goal:** Xây dựng phân hệ Quyết toán Lô hàng & Đề nghị thanh toán (Debit Note) tích hợp vào Không gian làm việc hợp nhất (`UnifiedWorkspaceView`): quản lý Ma trận Biểu giá Hợp đồng 7 bậc biến động giá dầu DO Petrolimex (cho cả dịch vụ xếp dỡ cảng biển và cước xe tải đường bộ), giao diện nhập Ngày đến cảng & Ngày rời phao sà lan tự động tính lưu neo theo công thức làm tròn cảng biển (nấc 0.5/1 ngày), công cụ lập DNTT 1 & DNTT 2 chọn dịch vụ gắn số Hợp đồng/Phụ lục tự động áp đơn giá và tính tiền, cùng trình xuất file Excel trọn gói 8 sheet chuẩn mẫu cảng.
**Requirements**: SETTLE-01, SETTLE-02, SETTLE-03, SETTLE-04
**Depends on:** Phase 8, Phase 20, Phase 22
**Plans:** 3 plans

Plans:

- [x] 23-01: Thiết kế cấu trúc dữ liệu Ma trận Biểu giá Hợp đồng 7 bậc giá dầu, dịch vụ tính toán lưu sà lan (`BargeDemurrageService.ts`), và logic bóc tách số liệu cân theo nghiệp vụ (`EXPORT XUẤT KHO`, `WL XUẤT SALAN`, `TRUCK`).
- [x] 23-02: Xây dựng giao diện Quyết toán Lô hàng & Lập Đề nghị thanh toán (`ShipmentSettlementModal.vue` / Tab Quyết toán): bảng kê lưu sà lan cho phép nhập Ngày đến / Ngày rời phao, bộ chọn bậc giá dầu, trình chọn dịch vụ gắn kèm số Hợp đồng/Phụ lục, tính tổng tiền, thuế VAT 8% và dịch số tiền thành chữ song ngữ.
- [x] 23-03: Triển khai trình xuất file Excel Quyết toán lô hàng chuẩn mẫu cảng trọn gói 8 sheet (`DNTT 1`, `DNTT 2`, `Giá dầu`, `BK SALAN`, `EXPORT XUẤT KHO`, `WL XUẤT SALAN`, `LƯU SÀ LAN`, `TRUCK `) giữ nguyên công thức và định dạng in ấn.

### Phase 24: Tối ưu hóa Tốc độ Truy vấn Web & Hiệu năng (GSD + GitNexus)

**Goal:** Tối ưu hóa toàn diện tốc độ truy vấn Supabase, IndexedDB và tốc độ tải/render giao diện dựa trên kiểm toán GitNexus + GSD theo 2 đợt (Wave 1: Nhóm 1 High Impact + Nhóm 2 Medium Impact; Wave 2: Nhóm 3 Low Impact — Composite DB Indexes, Auth Fast-Path & Serialization).
**Requirements**: PERF-HIGH-01, PERF-HIGH-02, PERF-HIGH-03, PERF-HIGH-04, PERF-MED-01, PERF-MED-02, PERF-MED-03, PERF-LOW-01, PERF-LOW-02, PERF-LOW-03
**Depends on:** Phase 22, Phase 23
**Plans:** 2 plans

Plans:

- [x] 24-01 (Wave 1 — Complete 2026-11-12): Thực thi Nhóm 1 (HIGH-1..4: Batch `getTrucksByBargeIds` + Memory Cache loại bỏ N+1 queries, `defineAsyncComponent` cho UnifiedWorkspaceView & UtilitiesView, In-Memory Cache + `Promise.all` + `Map` O(1) cho `WarehouseInventoryService` & `VehicleService`, hợp nhất `SettingsService.updateSettings` 1-RTT) và Nhóm 2 (MED-1..3: `Promise.all` IndexedDB + Debounce deep watchers + O(1) lookups cho Allocator/Importer, tăng `chunkSize=500` & lọc điều kiện `syncScaleHeadByTicketNo`, phân trang 100 dòng/trang cho bảng chi tiết Tồn kho 4 kho). Verified: `npm test` 20/20 files (107/107 tests) PASS, `npm run build` PASS 0 errors.
- [x] 24-02 (Wave 2 — Complete 2026-11-12): Thực thi Nhóm 3 (LOW-1..3: Migration `20261112_add_performance_composite_indexes.sql` bổ sung Composite Indexes trên PostgreSQL/Supabase cho `warehouse_inventory_tickets`, `weighbridge_allocation_tracking`, `weighbridge_trucks`; tối ưu `AuthService.login()` fast-path cho username nội bộ; song song hóa `Promise.all` trong `DBContext.clearDemoData()` & tra cứu `Map` O(1) trong `DemoSandboxService.addInserted()`).

### Phase 25: Chuẩn hóa toàn bộ giao diện theo DESIGN.md

**Goal:** Chuẩn hóa đồng bộ toàn bộ giao diện web theo 6 quy chuẩn trong `DESIGN.md` (Playful Pastel Blue & Slate): sửa cấu hình gốc `tailwind.config.js` / `style.css` / `index.html` (`borderRadius`, `.shadow-soft`, chỉ 2 font `Space Grotesk` & `Quicksand`), loại bỏ tàn dư màu hồng/tím/lạc tông và class lỗi (`bg-gray-55`, `border-gray-150`), nâng toàn bộ chữ `< 12px` lên tối thiểu `text-xs`, chuẩn hóa nút Puffy / Toolbar `h-7` / Tab Switcher `h-8`, bổ sung `sticky top-0 z-10` cho các bảng dữ liệu và sửa lỗi font tiếng Việt (mojibake) ở các component con `weighbridge/`.
**Requirements**: DESIGN-01, DESIGN-02, DESIGN-03, DESIGN-04
**Depends on:** Phase 24
**Plans:** 6/6 plans complete

Plans:

- [x] 25-01 (Wave 1): Chuẩn hóa cấu hình gốc (`tailwind.config.js`, `style.css`, `index.html`), Shell (`App.vue`, `UnifiedWorkspaceView`, `WorkspaceTreeSidebar`) và toàn bộ Views chính (`HomeView`, `LoginView`, `ChangePasswordView`, `AdminView`, `AboutView`, `DocumentsView`).
- [x] 25-02 (Wave 2): Chuẩn hóa Báo Cáo Tồn Kho (`WarehouseInventoryManager`), Báo Cáo Lô Hàng (`WeighbridgePrinter`), 7 sub-component `weighbridge/` (gồm sửa mojibake tiếng Việt), 3 component `settlement/` và tinh chỉnh `VesselSourceManager`, `WeighbridgeDataImporter`.
- [x] 25-03 (Wave 2): Chuẩn hóa Phân Bổ (`SingleBargeAllocator`, `CargoAllocator`), Hồ Sơ Phương Tiện (`BargeProfileManager`), Biên Bản (`BargeMinutes`) và Lịch Sử Cân Kho/Cont (`WeighbridgeOtherManager`).
- [x] 25-04 (Wave 2): Chuẩn hóa Danh Mục Dùng Chung (`MasterCategoryManager`, `VehicleManager`, `GoodsManager`), bộ Tiện Ích (`FormatConverter`, `ExcelMerger`, `PdfOcrTools`) và `ToolLayout.vue`.
- [x] 25-05 (Wave 1 UAT Closure): Đóng 4 phản hồi UAT Wave 1 (`HomeView`, `LoginView`, `AdminView`, `UnifiedWorkspaceView`) & đồng bộ `DESIGN.md`.
- [x] 25-06 (Wave 2 UAT Closure): Đóng 3 nhóm phản hồi UAT Wave 2 (`WarehouseInventoryManager` bảng Web dịu mắt, `SingleBargeAllocator` & Modal Chỉnh sửa phiếu cân, kéo dài khung Danh mục dùng chung và xóa toàn bộ màu cam `amber`/`orange` ngoài `DESIGN.md`).

### Phase 26: Khởi tạo Tồn đầu Bãi Container Eastwood (Baseline Excel/CSV 1 cột & Mốc 26/11/2026)

**Goal:** Bổ sung tính năng **Nạp tồn đầu kỳ Bãi Container Eastwood** bằng cách upload file Excel/CSV chỉ cần 1 cột mã Container (cho 2 nhóm: `782` cont rỗng và `122` cont đã trả nhà máy, tổng `904` cont chốt tại mốc cuối ngày `25/11/2026`), để bắt đầu theo dõi phát sinh hàng ngày sạch sẽ từ ngày `26/11/2026` trở đi qua phiếu cân: bản ghi tồn đầu kỳ hiển thị và tự cập nhật trạng thái trên tab `Trạng thái bãi` & `Sơ đồ kho`, nhưng **tự động loại trừ** khỏi bảng `Báo cáo ngày (REPORT)` và 3 tab chi tiết (`Hạ / Load / Trả`) để không làm nhiễu số liệu phát sinh ngày.
**Requirements**: CONT-BASE-01, CONT-BASE-02, CONT-BASE-03
**Depends on:** Phase 20, Phase 21
**Plans:** 1 plan

Plans:

- [x] 26-01: Triển khai parser upload file Excel/CSV 1 cột mã container & cờ tồn đầu kỳ (`isBaseline` / `BASELINE_`) trong `EastwoodContainerService.ts`, loại trừ bản ghi tồn đầu khỏi `REPORT` & tab chi tiết, xây dựng Modal "Nạp tồn đầu kỳ" chuẩn `DESIGN.md` trong `EastwoodContainerManager.vue`, và bổ sung unit test xác minh toàn bộ kịch bản 782 rỗng + 122 đã trả + phát sinh từ 26/11/2026.
