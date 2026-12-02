---
status: complete
phase: 25-chu-n-h-a-to-n-b-giao-di-n-theo-design-md
source: [25-01-SUMMARY.md, 25-05-SUMMARY.md, 25-02-SUMMARY.md, 25-03-SUMMARY.md, 25-04-SUMMARY.md, 25-06-SUMMARY.md]
started: 2026-11-26T08:45:00Z
updated: 2026-12-02T09:08:00Z
---

## Current Test

[testing complete]

## Tests

### 1. Hệ thống Font & Thanh điều hướng nổi (Header)
expected: Mở ứng dụng (đã đăng nhập). Thanh điều hướng nổi phía trên cùng có nền kính mờ (trắng bán trong suốt), viền xanh pastel nhạt, logo & chữ "Cảng Nguyên Ngọc" màu xanh chủ đạo (#4a78c2). Tiêu đề hiển thị bằng Space Grotesk đậm, nội dung & menu dùng Quicksand rõ nét; khi mở modal "Chỉnh sửa hồ sơ" từ avatar, hộp thoại bo góc mềm (rounded-[2rem]) với nút "Lưu Thay Đổi" dạng Puffy có bóng xanh phía dưới.
result: pass

### 2. Trang Chủ (HomeView)
expected: Tiêu đề chào mừng dùng font đậm sắc nét; nút "Mở Workspace" có kiểu Puffy nổi (bóng xanh #6495ed dưới chân, nhún xuống khi hover/nhấn); nút "Quản trị" (nếu là Admin) giữ kiểu bo tròn mờ bản cũ; khối "Tiện ích hệ thống" bo góc lớn mềm mại và toàn bộ nhãn phụ đều rõ nét (>= 12px).
result: issue
reported: "Nút quản trị không đúng phải bo góc như bản cũ, và màu, mờ cũng như bản cũ, sử dụng lại thiết kế cũ cho nút này"
severity: cosmetic

### 3. Trang Đăng nhập & Đổi mật khẩu (LoginView & ChangePasswordView)
expected: Màn hình đăng nhập hiển thị biểu tượng xanh chủ đạo, ô nhập liệu nền xám nhạt (#f1f5f9) chữ đậm rõ ràng, nút "Đăng Nhập Chính Thức" dạng Puffy, nút Demo Sandbox dạng viền mảnh gọn nhỏ.
result: issue
reported: "Bỏ dòng 🔒 Dành cho người test: Trải nghiệm full tính năng, không ghi đè dữ liệu gốc. Vào Chế Độ Thử Nghiệm (Demo Sandbox) làm gọn nhỏ thôi"
severity: cosmetic

### 4. Trang Tài liệu (Docs) & Giới thiệu (About)
expected: Mở tab Docs: nền xanh xám nhạt đồng bộ toàn app, banner bo góc lớn, các nút Bước 1–4 và hộp lưu ý (màu teal cho thành công, xanh chủ đạo cho thông tin) hiển thị rõ chữ >= 12px. Mở tab About: viền các thẻ hiển thị rõ nét (không bị mất viền), chữ mô tả dễ đọc.
result: pass

### 5. Trang Quản trị (AdminView) — Màu sắc, Bảng & Modal
expected: Mở /admin: không còn bóng đổ/vệt màu hồng cũ; bảng Tài khoản và bảng Lịch sử hoạt động nằm trong khung bo góc rounded-[24px] có tiêu đề cột cố định khi cuộn, ẩn thanh cuộn thô và ghim phân trang ngoài vùng cuộn; nhãn hành động trong Logs dùng hệ màu chuẩn (teal/primary/slate/rose).
result: issue
reported: "Thêm vào DESIGN.md cho thanh Scroll này nhỏ xuống hoặc bỏ luôn chỉ cần scroll chuột không cần hiện thanh đó. Phải cuộn xuống dưới cùng mới hiện trước sau để chuyển, bất tiện"
severity: major

### 6. Không gian làm việc & Sơ đồ cây (UnifiedWorkspaceView & WorkspaceTreeSidebar)
expected: Mở /workspace: cây menu bên trái các mục con bo góc đều (rounded-2xl), nút ghim và thu gọn phản hồi mượt khi hover/nhấn, bỏ cụm tài khoản trùng lặp ở góc phải trong Workspace.
result: issue
reported: "Bỏ phần admin trong này đi hiển thị ở ngoài là được sửa lại UAT đi"
severity: cosmetic

### 7. Báo Cáo Tồn Kho (WarehouseInventoryManager)
expected: Mở Workspace → Báo cáo tồn kho. Toàn bộ chữ/nhãn số liệu rõ nét (>= 12px), bảng hiển thị trên Web dùng tông dịu chuẩn DESIGN.md (giữ nguyên màu khi Xuất Excel & Copy Ảnh Zalo); các nút điều khiển & badge dùng màu xanh chủ đạo / teal; bảng có tiêu đề cố định (sticky) và ẩn thanh cuộn thô.
result: issue
reported: "PA A: Chuyển bảng hiển thị trên Web của Báo cáo tồn kho về tông dịu chuẩn DESIGN.md (bg-gray-50 / pastel), giữ nguyên màu khi Xuất Excel & Copy Ảnh Zalo"
severity: cosmetic

### 8. Báo Cáo Lô Hàng, Weighbridge & Quyết toán (WeighbridgePrinter & settlement/)
expected: Mở Workspace → Báo cáo lô hàng. Toàn bộ chữ tiếng Việt hiển thị sạch đẹp không còn lỗi font/mojibake ở danh sách tàu/sà lan, bảng phiếu cân, cấu hình in và xem trước; các nút thanh công cụ gọn (h-7), nút sửa/xóa/in tròn đều (size-8); mẫu in A5 vẫn giữ nguyên bố cục in chuẩn; modal Quyết toán dùng tông xanh chủ đạo đồng bộ.
result: pass

### 9. Tạo Nguồn Tàu & Dữ Liệu Cân (VesselSourceManager & WeighbridgeDataImporter)
expected: Mở Workspace → Tạo nguồn tàu và Dữ liệu cân. Khung bảng bo góc rounded-[24px], ẩn thanh cuộn thô, chữ rõ nét (>= 12px), mở modal thêm/sửa thấy nút đóng tròn (size-10).
result: pass

### 10. Báo Cáo Phân Bổ De Heus (SingleBargeAllocator)
expected: Mở Workspace → Báo cáo Phân bổ De Heus. Thanh chuyển Tab gọn gàng (h-8), nút "Lưu vào Sổ theo dõi" màu xanh teal-600, không trùng nút Danh sách tàu, ẩn thanh cuộn trên cả bảng và modal Chỉnh sửa phiếu cân, ô Khách hàng dài hết chiều ngang và không còn màu cam ngoài hệ DESIGN.md.
result: issue
reported: "Trùng Danh sách tàu; Thanh Cuộn vẫn còn và quá to (trong modal Chỉnh sửa phiếu cân); Ô công ty (Khách hàng) đưa xuống dưới dài hết chiều ngang, Số lệnh xuất / nhận đưa lên vị trí ô cty cạnh Hình thức; Đổi tab/màu cam Chưa phân bổ sang màu chuẩn DESIGN.md"
severity: major

### 11. Hồ Sơ Phương Tiện & Biên Bản Sà Lan (BargeProfileManager & BargeMinutes)
expected: Mở Workspace → Quản lý hồ sơ phương tiện và Biên bản. Hồ sơ phương tiện có thanh toolbar gọn (h-7), bảng bo góc rounded-[24px], trạng thái Đủ (teal) / Thiếu (rose); Biên bản không còn nền hồng/bóng đỏ cũ, ô nhập liệu nền #f1f5f9 bo góc rounded-2xl, nút xuất chính dạng Puffy bo tròn màu xanh chủ đạo.
result: pass

### 12. Danh Mục Dùng Chung (MasterCategoryManager, VehicleManager, GoodsManager)
expected: Mở Workspace → các mục Danh mục (Danh sách xe, Khách hàng, Kho hàng, Hàng hóa). Ô tìm kiếm và nút toolbar (Import/Export/Xóa) gọn đều (h-7 rounded-[8px]), khung bảng bên phải kéo dài hết chiều dọc màn hình Workspace, bo góc rounded-[24px] ẩn thanh cuộn, tiêu đề đậm Space Grotesk, nút thêm mới dạng Puffy và toàn bộ giao diện không còn màu cam.
result: issue
reported: "Khung ở Danh mục dùng chung dài xuống và xử lý màu cam luôn"
severity: cosmetic

## Summary

total: 12
passed: 5
issues: 7
pending: 0
skipped: 0

## Gaps

- gap_id: G-25-2
  truth: "Nút 'Quản trị' trên Trang Chủ (HomeView) giữ đúng thiết kế cũ: bo góc tròn (rounded-full), nền trong suốt mờ (hover:bg-white/50), viền border-2 border-strawberry-cream, chữ text-primary; khu vực Tiện ích hệ thống giữ đúng bo góc & độ mờ bản cũ và rút gọn 'Hồ Sơ Phương Tiện'."
  status: resolved
  resolved_by: 25-05-PLAN.md
  resolved_at: 2026-11-28
  reason: "User reported: Nút quản trị không đúng phải bo góc như bản cũ, và màu, mờ cũng như bản cũ, sử dụng lại thiết kế cũ cho nút này; phần tiện ích mở rộng sửa lại như bản cũ, bỏ chữ Quản lý"
  severity: cosmetic
  test: 2
  artifacts:
    - src/views/HomeView.vue
  missing: []
- gap_id: G-25-3
  truth: "Trang Đăng nhập (LoginView) không hiển thị dòng ghi chú '🔒 Dành cho người test...' và nút 'Vào Chế Độ Thử Nghiệm (Demo Sandbox)' được làm gọn nhỏ."
  status: resolved
  resolved_by: 25-05-PLAN.md
  resolved_at: 2026-11-28
  reason: "User reported: Bỏ dòng 🔒 Dành cho người test: Trải nghiệm full tính năng, không ghi đè dữ liệu gốc. Vào Chế Độ Thử Nghiệm (Demo Sandbox) làm gọn nhỏ thôi"
  severity: cosmetic
  test: 3
  artifacts:
    - src/views/LoginView.vue
  missing: []
- gap_id: G-25-5
  truth: "Thanh cuộn bảng dữ liệu được ẩn (scrollbar-none) theo quy chuẩn bổ sung vào DESIGN.md và thanh phân trang (Trước / Sau) trong bảng Lịch Sử Hoạt Động được ghim cố định bên ngoài vùng cuộn."
  status: resolved
  resolved_by: 25-05-PLAN.md
  resolved_at: 2026-11-28
  reason: "User reported: Thêm vào DESIGN.md cho thanh Scroll này nhỏ xuống hoặc bỏ luôn chỉ cần scroll chuột không cần hiện thanh đó. Phải cuộn xuống dưới cùng mới hiện trước sau để chuyển, bất tiện"
  severity: major
  test: 5
  artifacts:
    - DESIGN.md
    - src/views/AdminView.vue
  missing: []
- gap_id: G-25-6
  truth: "Header trong Workspace (UnifiedWorkspaceView) bỏ cụm hiển thị tên/avatar tài khoản góc phải vì đã có ở Header ngoài."
  status: resolved
  resolved_by: 25-05-PLAN.md
  resolved_at: 2026-11-28
  reason: "User reported: Bỏ phần admin trong này đi hiển thị ở ngoài là được sửa lại UAT đi"
  severity: cosmetic
  test: 6
  artifacts:
    - src/views/workspace/UnifiedWorkspaceView.vue
  missing: []
- gap_id: G-25-7
  truth: "Bảng hiển thị trên Web của Báo cáo tồn kho (WarehouseInventoryManager) dùng tông dịu chuẩn DESIGN.md (thead bg-gray-50, tfoot bg-slate-50, header thẻ kho pastel nhẹ) thay cho màu Excel chói (#92d050, #fff2cc...), đồng thời giữ nguyên 100% màu chuẩn khi Xuất Excel và Copy Ảnh Zalo."
  status: resolved
  resolved_by: 25-06-PLAN.md
  resolved_at: 2026-12-02
  reason: "User reported: PA A đi (Chuyển bảng hiển thị trên Web về tông dịu chuẩn DESIGN.md, giữ nguyên màu khi Xuất Excel & Copy Ảnh Zalo)"
  severity: cosmetic
  test: 7
  artifacts:
    - src/components/tools/WarehouseInventoryManager.vue
  missing: []
- gap_id: G-25-10
  truth: "SingleBargeAllocator (và các modal liên quan) không trùng nút 'Danh sách tàu', ẩn hoàn toàn thanh cuộn thô trên cả bảng và modal (scrollbar-none), sắp xếp lại modal Chỉnh sửa phiếu cân (Số lệnh xuất/nhận cạnh Hình thức, Khách hàng xuống dưới dài full-width), và đổi màu cam ngoài hệ DESIGN.md sang primary/rose/teal chuẩn."
  status: resolved
  resolved_by: 25-06-PLAN.md
  resolved_at: 2026-12-02
  reason: "User reported: Trùng Danh sách tàu; Thanh Cuộn vẫn còn và quá to; Ô công ty đưa xuống dưới, Số lệnh xuất / nhận đưa lên vị trí ô cty và ô cty dài hết chiều ngang; Màu cam không thuộc DESIGN.md"
  severity: major
  test: 10
  artifacts:
    - src/components/tools/SingleBargeAllocator.vue
    - src/components/tools/CargoAllocator.vue
    - src/components/workspace/WeighbridgeDataImporter.vue
    - src/style.css
  missing: []
- gap_id: G-25-12
  truth: "Các trang Danh mục dùng chung (GoodsManager, VehicleManager, MasterCategoryManager) có khung bảng bên phải kéo dài phủ hết chiều dọc màn hình Workspace và toàn bộ ứng dụng không còn các class màu cam (amber/orange) ngoài chuẩn DESIGN.md."
  status: resolved
  resolved_by: 25-06-PLAN.md
  resolved_at: 2026-12-02
  reason: "User reported: Khung ở Danh mục dùng chung dài xuống và xử lý màu cam luôn"
  severity: cosmetic
  test: 12
  artifacts:
    - src/components/tools/GoodsManager.vue
    - src/components/tools/VehicleManager.vue
    - src/components/workspace/MasterCategoryManager.vue
    - src/components/tools/WeighbridgePrinter.vue
    - src/components/tools/EastwoodContainerManager.vue
  missing: []
