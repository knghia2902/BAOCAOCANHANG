-- Migration: Bổ sung cột driver_name (Tài xế / Nơi nhận) vào bảng weighbridge_tracking (Sổ theo dõi)
-- Mục đích: Bảo toàn thông tin Tài xế / Nơi nhận khi lưu từ Tab 1 (Phiếu cân) sang Tab 2 (Sổ theo dõi)
--           và đồng bộ đầy đủ khi kéo dữ liệu sang Báo cáo lô hàng.

ALTER TABLE public.weighbridge_tracking
ADD COLUMN IF NOT EXISTS driver_name TEXT DEFAULT '';
