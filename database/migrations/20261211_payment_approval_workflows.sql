-- ==============================================================================
-- MIGRATION: HỆ THỐNG QUY TRÌNH DUYỆT ĐỀ NGHỊ THANH TOÁN ĐỘNG (PAYMENT WORKFLOW)
-- Ngày tạo: 2026-12-11
-- Hướng dẫn: Mở Supabase Dashboard -> SQL Editor -> Dán toàn bộ script và bấm RUN.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Bảng `public.approval_workflows` (Cấu hình quy trình duyệt động)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.approval_workflows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    module TEXT NOT NULL DEFAULT 'payment_request',
    is_active BOOLEAN NOT NULL DEFAULT true,
    is_default BOOLEAN NOT NULL DEFAULT false,
    steps JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approval_workflows_module
    ON public.approval_workflows(module);
CREATE INDEX IF NOT EXISTS idx_approval_workflows_active_default
    ON public.approval_workflows(is_active, is_default);

-- ------------------------------------------------------------------------------
-- 2. Bảng `public.payment_requests` (Đề nghị thanh toán)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    payment_type TEXT NOT NULL DEFAULT 'general',
    amount NUMERIC NOT NULL DEFAULT 0 CHECK (amount >= 0),
    currency TEXT NOT NULL DEFAULT 'VND',
    beneficiary_name TEXT NOT NULL DEFAULT '',
    bank_account TEXT DEFAULT '',
    bank_name TEXT DEFAULT '',
    description TEXT DEFAULT '',
    attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
    workflow_id UUID REFERENCES public.approval_workflows(id) ON DELETE SET NULL,
    current_step_id TEXT,
    current_step_order INTEGER,
    status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'returned', 'cancelled')),
    requester_username TEXT NOT NULL DEFAULT '',
    requester_name TEXT NOT NULL DEFAULT '',
    submitted_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_requests_status
    ON public.payment_requests(status);
CREATE INDEX IF NOT EXISTS idx_payment_requests_workflow_id
    ON public.payment_requests(workflow_id);
CREATE INDEX IF NOT EXISTS idx_payment_requests_requester
    ON public.payment_requests(requester_username);
CREATE INDEX IF NOT EXISTS idx_payment_requests_current_step
    ON public.payment_requests(current_step_id);
CREATE INDEX IF NOT EXISTS idx_payment_requests_created_at
    ON public.payment_requests(created_at DESC);

-- ------------------------------------------------------------------------------
-- 3. Bảng `public.payment_approval_logs` (Lịch sử duyệt & thao tác)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_approval_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES public.payment_requests(id) ON DELETE CASCADE,
    workflow_id UUID REFERENCES public.approval_workflows(id) ON DELETE SET NULL,
    step_id TEXT,
    step_name TEXT DEFAULT '',
    action TEXT NOT NULL
        CHECK (action IN ('submit', 'approve', 'reject', 'return', 'resubmit', 'cancel')),
    actor_username TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    actor_role TEXT NOT NULL DEFAULT '',
    comment TEXT DEFAULT '',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_approval_logs_request_id
    ON public.payment_approval_logs(request_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_payment_approval_logs_actor
    ON public.payment_approval_logs(actor_username);

-- ------------------------------------------------------------------------------
-- 4. Trigger tự động cập nhật `updated_at`
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_payment_workflow_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_approval_workflows_updated_at ON public.approval_workflows;
CREATE TRIGGER trg_approval_workflows_updated_at
    BEFORE UPDATE ON public.approval_workflows
    FOR EACH ROW
    EXECUTE FUNCTION public.update_payment_workflow_updated_at();

DROP TRIGGER IF EXISTS trg_payment_requests_updated_at ON public.payment_requests;
CREATE TRIGGER trg_payment_requests_updated_at
    BEFORE UPDATE ON public.payment_requests
    FOR EACH ROW
    EXECUTE FUNCTION public.update_payment_workflow_updated_at();

-- ------------------------------------------------------------------------------
-- 5. Bật Row Level Security (RLS) tương thích Mode A (đăng nhập nội bộ)
-- ------------------------------------------------------------------------------
ALTER TABLE public.approval_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_approval_logs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.approval_workflows TO anon, authenticated;
GRANT ALL ON TABLE public.approval_workflows TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_requests TO anon, authenticated;
GRANT ALL ON TABLE public.payment_requests TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_approval_logs TO anon, authenticated;
GRANT ALL ON TABLE public.payment_approval_logs TO service_role;

DROP POLICY IF EXISTS "Mode A - Internal manage approval_workflows" ON public.approval_workflows;
CREATE POLICY "Mode A - Internal manage approval_workflows"
    ON public.approval_workflows
    FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Mode A - Internal manage payment_requests" ON public.payment_requests;
CREATE POLICY "Mode A - Internal manage payment_requests"
    ON public.payment_requests
    FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Mode A - Internal manage payment_approval_logs" ON public.payment_approval_logs;
CREATE POLICY "Mode A - Internal manage payment_approval_logs"
    ON public.payment_approval_logs
    FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- ------------------------------------------------------------------------------
-- 6. Seed quy trình duyệt mặc định (có phân nhánh theo số tiền >= 50.000.000 VNĐ)
-- ------------------------------------------------------------------------------
INSERT INTO public.approval_workflows (
    id,
    name,
    description,
    module,
    is_active,
    is_default,
    steps,
    created_by
)
VALUES (
    '00000000-0000-4000-a000-000000000001'::uuid,
    'Quy trình duyệt thanh toán chuẩn',
    'Bước 1: Kế toán / Nhân viên kiểm tra hồ sơ. Nếu số tiền >= 50.000.000 VNĐ chuyển Giám đốc / Admin duyệt; dưới 50.000.000 VNĐ hoàn tất duyệt.',
    'payment_request',
    true,
    true,
    '[
        {
            "id": "step_1",
            "name": "Kế toán / Nhân viên kiểm tra",
            "order": 1,
            "approverType": "role",
            "approverValue": "staff",
            "description": "Kiểm tra chứng từ, hóa đơn và thông tin đơn vị thụ hưởng",
            "slaHours": 24,
            "branches": [
                {
                    "id": "rule_high_amount",
                    "field": "amount",
                    "operator": "gte",
                    "value": 50000000,
                    "targetType": "step",
                    "targetStepId": "step_2",
                    "label": "Số tiền >= 50.000.000 đ -> Giám đốc duyệt"
                },
                {
                    "id": "rule_low_amount",
                    "field": "amount",
                    "operator": "lt",
                    "value": 50000000,
                    "targetType": "approve",
                    "label": "Số tiền < 50.000.000 đ -> Hoàn tất duyệt"
                }
            ]
        },
        {
            "id": "step_2",
            "name": "Giám đốc / Admin phê duyệt",
            "order": 2,
            "approverType": "role",
            "approverValue": "admin",
            "description": "Phê duyệt cuối cùng cho đề nghị thanh toán giá trị từ 50.000.000 VNĐ trở lên",
            "slaHours": 48,
            "branches": []
        }
    ]'::jsonb,
    'system'
)
ON CONFLICT (id) DO NOTHING;
