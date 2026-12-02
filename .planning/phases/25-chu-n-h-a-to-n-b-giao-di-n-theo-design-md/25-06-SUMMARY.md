---
phase: 25-chu-n-h-a-to-n-b-giao-di-n-theo-design-md
plan: 06
subsystem: ui-design-system
tags: [design-system, uat-fixes, scrollbar, category-layout, modal-layout, color-cleanup]
completed: 2026-12-02
gap_closure: true
gaps_resolved: [G-25-7, G-25-10, G-25-12]
---

# Summary 25-06: Đóng phản hồi UAT Wave 2 & Hoàn tất chuẩn hóa giao diện DESIGN.md

## Các hạng mục đã hoàn thành
1. **Báo cáo Tồn kho Web dịu mắt (`G-25-7` — `WarehouseInventoryManager.vue`):**
   - Chuyển toàn bộ `thead`/`tfoot` và tiêu đề kho trên giao diện Web từ màu Excel chói (`#92d050`, `#c6e0b4`, `#fff2cc`, `#b4c6e7`...) về hệ nền chuẩn `DESIGN.md` (`bg-gray-50`, `bg-slate-50`, `bg-primary/5`, `bg-teal-50/70`), giữ nguyên 100% hàm vẽ ảnh Zalo (`renderFinalTableToPngBlob`) và xuất file Excel (`WarehouseInventoryExporter`).
2. **Tinh gọn Phân bổ De Heus & Modal Chỉnh sửa phiếu cân (`G-25-10`):**
   - Xóa nút `← Danh sách tàu` bị lặp ở thanh toolbar Card 3 trong `SingleBargeAllocator.vue` (giữ nút duy nhất trên Header Card 1).
   - Bổ sung quy tắc ẩn thanh cuộn toàn cục (`scrollbar-width: none !important`, `*::-webkit-scrollbar { display: none !important }`) trong `src/style.css` và xóa `.custom-workspace-scroll` trong `UnifiedWorkspaceView.vue` để mọi bảng và modal cuộn mượt bằng chuột không hiện thanh cuộn thô.
   - Đồng bộ bố cục Modal "Chỉnh sửa phiếu cân" tại `SingleBargeAllocator.vue`, `CargoAllocator.vue` và `WeighbridgeDataImporter.vue`: đưa `Số lệnh xuất / nhận` lên hàng 2 cột cạnh `Hình thức`, đưa `Khách hàng` xuống dòng riêng `col-span-2` dài hết chiều ngang.
3. **Kéo dài khung Danh mục dùng chung & Loại bỏ hoàn toàn màu cam (`G-25-12`):**
   - Cập nhật `GoodsManager.vue`, `VehicleManager.vue`, `MasterCategoryManager.vue` sang bố cục flex/grid co giãn hết chiều dọc (`h-full flex-1 flex flex-col min-h-0` và `lg:grid-rows-[minmax(0,1fr)]`), bỏ giới hạn `max-h-[380px..420px]`.
   - Thay thế triệt để toàn bộ class `amber-*` / `orange-*` trên toàn bộ `src/` (`App.vue`, Views, `SingleBargeAllocator`, `WarehouseInventoryManager`, `WeighbridgePrinter`, `EastwoodContainerManager`, `VesselSourceManager`, `WbVesselSidebar`, `BargeDemurrageTable`, `BaseConfirmModal`, `BargeMinutes`, `BargeProfileManager`, `WarehouseVisualMap`) sang bảng màu chuẩn `DESIGN.md` (`primary`, `teal-600`, `rose-600`, `slate`).
