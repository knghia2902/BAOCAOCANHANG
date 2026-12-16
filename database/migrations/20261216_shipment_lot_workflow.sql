-- ==============================================================================
-- MIGRATION: QUY TRÌNH LÔ HÀNG THEO NGUỒN TÀU (SHIPMENT LOT WORKFLOW)
-- Ngày tạo: 2026-12-16
-- Nguyên tắc: 1 Lô hàng = 1 Nguồn tàu (vessel_id UNIQUE)
-- Quy trình 7 bước:
--   1. Tạo lô hàng (Chờ Trưởng nhóm duyệt) -> created_pending_leader
--   2. Đang làm hàng                       -> handling
--   3. Đã chốt số liệu                     -> data_finalized
--   4. Đang làm ĐNTT                       -> dntt_drafting
--   5. Chờ Kế toán duyệt ĐNTT              -> dntt_pending_accountant
--   6. Chờ Trưởng phòng duyệt ĐNTT         -> dntt_pending_manager
--   7. Hoàn tất (Done)                     -> done
--   (+ rejected: Từ chối / Hủy)
-- Hướng dẫn: Mở Supabase Dashboard -> SQL Editor -> Dán toàn bộ script và bấm RUN.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Bảng `public.shipment_lots` (Lô hàng gắn 1-1 với nguồn tàu weighbridge_vessels)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shipment_lots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lot_code TEXT NOT NULL UNIQUE,
    vessel_id BIGINT NOT NULL UNIQUE REFERENCES public.weighbridge_vessels(id) ON DELETE CASCADE,
    vessel_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'created_pending_leader'
        CHECK (status IN (
            'created_pending_leader',
            'handling',
            'data_finalized',
            'dntt_drafting',
            'dntt_pending_accountant',
            'dntt_pending_manager',
            'done',
            'rejected'
        )),
    cargo_type TEXT,
    customer TEXT,
    estimated_quantity NUMERIC,
    actual_quantity NUMERIC,
    data_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    payment_request_id UUID REFERENCES public.payment_requests(id) ON DELETE SET NULL,
    dntt_amount NUMERIC,
    dntt_note TEXT,
    created_by_username TEXT NOT NULL DEFAULT '',
    created_by_name TEXT NOT NULL DEFAULT '',
    leader_approved_by TEXT,
    leader_approved_at TIMESTAMPTZ,
    data_finalized_by TEXT,
    data_finalized_at TIMESTAMPTZ,
    accountant_approved_by TEXT,
    accountant_approved_at TIMESTAMPTZ,
    manager_approved_by TEXT,
    manager_approved_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    rejected_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipment_lots_status
    ON public.shipment_lots(status);
CREATE INDEX IF NOT EXISTS idx_shipment_lots_vessel_id
    ON public.shipment_lots(vessel_id);
CREATE INDEX IF NOT EXISTS idx_shipment_lots_payment_request_id
    ON public.shipment_lots(payment_request_id);
CREATE INDEX IF NOT EXISTS idx_shipment_lots_created_at
    ON public.shipment_lots(created_at DESC);

-- ------------------------------------------------------------------------------
-- 2. Bảng `public.shipment_lot_logs` (Nhật ký chuyển bước quy trình lô hàng)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shipment_lot_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lot_id UUID NOT NULL REFERENCES public.shipment_lots(id) ON DELETE CASCADE,
    from_status TEXT,
    to_status TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_username TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    actor_role TEXT NOT NULL DEFAULT '',
    comment TEXT DEFAULT '',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipment_lot_logs_lot_id
    ON public.shipment_lot_logs(lot_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_shipment_lot_logs_actor
    ON public.shipment_lot_logs(actor_username);

-- ------------------------------------------------------------------------------
-- 3. Trigger tự động cập nhật `updated_at`
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_shipment_lots_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_shipment_lots_updated_at ON public.shipment_lots;
CREATE TRIGGER trg_shipment_lots_updated_at
    BEFORE UPDATE ON public.shipment_lots
    FOR EACH ROW
    EXECUTE FUNCTION public.update_shipment_lots_updated_at();

-- ------------------------------------------------------------------------------
-- 4. Bật Row Level Security (RLS) Mode A (đăng nhập nội bộ)
-- ------------------------------------------------------------------------------
ALTER TABLE public.shipment_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_lot_logs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shipment_lots TO anon, authenticated;
GRANT ALL ON TABLE public.shipment_lots TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shipment_lot_logs TO anon, authenticated;
GRANT ALL ON TABLE public.shipment_lot_logs TO service_role;

DROP POLICY IF EXISTS "Enable all access for shipment_lots" ON public.shipment_lots;
CREATE POLICY "Enable all access for shipment_lots"
    ON public.shipment_lots
    FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Enable all access for shipment_lot_logs" ON public.shipment_lot_logs;
CREATE POLICY "Enable all access for shipment_lot_logs"
    ON public.shipment_lot_logs
    FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);
