import { supabase } from '@/supabase';
import { PaymentWorkflowEngine } from './PaymentWorkflowEngine';
import type {
    ApprovalWorkflow,
    CreateApprovalWorkflowInput,
    CreatePaymentRequestInput,
    PaymentApprovalLog,
    PaymentRequest,
    PaymentRequestStatus,
    UpdateApprovalWorkflowInput,
    UpdatePaymentRequestInput,
    WorkflowAction,
    WorkflowActor
} from '@/types/paymentWorkflow';

export const DEFAULT_WORKFLOW_ID = '00000000-0000-4000-a000-000000000001';

export const DEFAULT_PAYMENT_WORKFLOW: ApprovalWorkflow = {
    id: DEFAULT_WORKFLOW_ID,
    name: 'Quy trình duyệt thanh toán mặc định',
    description: 'Kế toán kiểm tra; nếu số tiền >= 50.000.000 VNĐ chuyển Giám đốc/Admin duyệt, ngược lại hoàn tất.',
    module: 'payment_request',
    is_active: true,
    is_default: true,
    version: 1,
    workflow_status: 'published',
    created_by: 'system',
    steps: [
        {
            id: 'step_1',
            name: 'Kế toán / Nhân viên kiểm tra',
            order: 1,
            approverType: 'role',
            approverValue: 'staff',
            description: 'Kiểm tra chứng từ, hóa đơn và thông tin thụ hưởng',
            slaHours: 24,
            branches: [
                {
                    id: 'rule_1_high',
                    field: 'amount',
                    operator: 'gte',
                    value: 50000000,
                    targetType: 'step',
                    targetStepId: 'step_2',
                    label: 'Số tiền >= 50.000.000đ -> Giám đốc duyệt'
                },
                {
                    id: 'rule_1_low',
                    field: 'amount',
                    operator: 'lt',
                    value: 50000000,
                    targetType: 'approve',
                    targetStepId: null,
                    label: 'Số tiền < 50.000.000đ -> Hoàn tất duyệt'
                }
            ]
        },
        {
            id: 'step_2',
            name: 'Giám đốc / Admin phê duyệt',
            order: 2,
            approverType: 'role',
            approverValue: 'admin',
            description: 'Phê duyệt cuối cùng cho đề nghị thanh toán giá trị lớn',
            slaHours: 48,
            branches: []
        }
    ],
    graph: {
        nodes: [
            {
                id: 'node_start',
                type: 'start',
                label: 'Bắt đầu',
                position: { x: 80, y: 200 },
                data: { description: 'Khởi tạo đề nghị thanh toán' }
            },
            {
                id: 'step_1',
                type: 'approval',
                label: 'Kế toán / Nhân viên kiểm tra',
                position: { x: 320, y: 200 },
                data: {
                    approverType: 'role',
                    approverValue: 'staff',
                    slaHours: 24,
                    autoSkipIfRequester: false,
                    description: 'Kiểm tra chứng từ, hóa đơn và thông tin thụ hưởng'
                }
            },
            {
                id: 'node_cond_amount',
                type: 'condition',
                label: 'Kiểm tra giá trị >= 50tr',
                position: { x: 600, y: 200 },
                data: {
                    conditionRule: {
                        id: 'rule_cond_amount',
                        field: 'amount',
                        operator: 'gte',
                        value: 50000000,
                        targetType: 'step',
                        targetStepId: 'step_2',
                        label: 'Số tiền >= 50.000.000đ'
                    }
                }
            },
            {
                id: 'step_2',
                type: 'approval',
                label: 'Giám đốc / Admin phê duyệt',
                position: { x: 880, y: 100 },
                data: {
                    approverType: 'role',
                    approverValue: 'admin',
                    slaHours: 48,
                    autoSkipIfRequester: false,
                    description: 'Phê duyệt cuối cùng cho đề nghị thanh toán giá trị lớn'
                }
            },
            {
                id: 'node_end_approved',
                type: 'end_approved',
                label: 'Đã duyệt',
                position: { x: 1160, y: 200 },
                data: { description: 'Hoàn tất phê duyệt đề nghị thanh toán' }
            },
            {
                id: 'node_end_rejected',
                type: 'end_rejected',
                label: 'Từ chối',
                position: { x: 600, y: 400 },
                data: { description: 'Đề nghị thanh toán bị từ chối' }
            }
        ],
        edges: [
            {
                id: 'edge_start_step1',
                source: 'node_start',
                target: 'step_1',
                sourceHandle: 'default'
            },
            {
                id: 'edge_step1_cond',
                source: 'step_1',
                target: 'node_cond_amount',
                sourceHandle: 'approve',
                label: 'Duyệt'
            },
            {
                id: 'edge_step1_reject',
                source: 'step_1',
                target: 'node_end_rejected',
                sourceHandle: 'reject',
                label: 'Từ chối'
            },
            {
                id: 'edge_cond_true',
                source: 'node_cond_amount',
                target: 'step_2',
                sourceHandle: 'true',
                label: 'Đúng (>= 50tr)'
            },
            {
                id: 'edge_cond_false',
                source: 'node_cond_amount',
                target: 'node_end_approved',
                sourceHandle: 'false',
                label: 'Sai (< 50tr)'
            },
            {
                id: 'edge_step2_approve',
                source: 'step_2',
                target: 'node_end_approved',
                sourceHandle: 'approve',
                label: 'Duyệt'
            },
            {
                id: 'edge_step2_reject',
                source: 'step_2',
                target: 'node_end_rejected',
                sourceHandle: 'reject',
                label: 'Từ chối'
            }
        ]
    }
};

export interface PaymentRequestFilters {
    status?: PaymentRequestStatus | 'all';
    requesterUsername?: string;
    vesselName?: string;
    search?: string;
}

function normalizeWorkflow(row: any): ApprovalWorkflow {
    const graph = row?.graph && Array.isArray(row.graph.nodes)
        ? {
            nodes: row.graph.nodes,
            edges: Array.isArray(row.graph.edges) ? row.graph.edges : []
        }
        : undefined;

    return {
        ...row,
        steps: Array.isArray(row?.steps) ? row.steps : [],
        graph,
        version: typeof row?.version === 'number' ? row.version : 1,
        workflow_status: row?.workflow_status || 'published'
    };
}

function normalizePaymentRequest(row: any): PaymentRequest {
    return {
        ...row,
        amount: Number(row?.amount ?? 0),
        attachments: Array.isArray(row?.attachments) ? row.attachments : [],
        settlement_metadata: row?.settlement_metadata && typeof row.settlement_metadata === 'object'
            ? row.settlement_metadata
            : {}
    };
}

export const PaymentWorkflowService = {
    /**
     * Generates a payment request code in the format `DNTT-YYYYMMDD-XXXX`.
     */
    generateRequestCode(date: Date = new Date()): string {
        const yyyy = date.getFullYear();
        const mm = String(date.getMonth() + 1).padStart(2, '0');
        const dd = String(date.getDate()).padStart(2, '0');
        const randomPart = String(Math.floor(1000 + Math.random() * 9000));
        return `DNTT-${yyyy}${mm}${dd}-${randomPart}`;
    },

    // =========================================================================
    // APPROVAL WORKFLOWS CRUD
    // =========================================================================

    async getWorkflows(): Promise<ApprovalWorkflow[]> {
        try {
            const { data, error } = await supabase
                .from('approval_workflows')
                .select('*')
                .eq('module', 'payment_request')
                .order('is_default', { ascending: false })
                .order('created_at', { ascending: true });

            if (error) {
                console.error('Error fetching approval_workflows, using fallback:', error);
                return [DEFAULT_PAYMENT_WORKFLOW];
            }

            if (!data || data.length === 0) {
                return [DEFAULT_PAYMENT_WORKFLOW];
            }

            return data.map(normalizeWorkflow);
        } catch (err) {
            console.error('Exception fetching approval_workflows:', err);
            return [DEFAULT_PAYMENT_WORKFLOW];
        }
    },

    async getDefaultWorkflow(): Promise<ApprovalWorkflow> {
        const workflows = await this.getWorkflows();
        const activeDefault = workflows.find(w => w.is_default && w.is_active);
        if (activeDefault) return activeDefault;

        const anyDefault = workflows.find(w => w.is_default);
        if (anyDefault) return anyDefault;

        const anyActive = workflows.find(w => w.is_active);
        return anyActive || workflows[0] || DEFAULT_PAYMENT_WORKFLOW;
    },

    async getWorkflowById(id: string): Promise<ApprovalWorkflow | null> {
        if (id === DEFAULT_WORKFLOW_ID) {
            try {
                const { data, error } = await supabase
                    .from('approval_workflows')
                    .select('*')
                    .eq('id', id)
                    .maybeSingle();

                if (!error && data) {
                    return normalizeWorkflow(data);
                }
            } catch (_) {
                // Fall back to built-in default workflow
            }
            return DEFAULT_PAYMENT_WORKFLOW;
        }

        try {
            const { data, error } = await supabase
                .from('approval_workflows')
                .select('*')
                .eq('id', id)
                .maybeSingle();

            if (error) {
                console.error('Error fetching workflow by id:', error);
                return null;
            }

            return data ? normalizeWorkflow(data) : null;
        } catch (err) {
            console.error('Exception fetching workflow by id:', err);
            return null;
        }
    },

    async createWorkflow(input: CreateApprovalWorkflowInput): Promise<ApprovalWorkflow | null> {
        try {
            if (input.is_default) {
                await supabase
                    .from('approval_workflows')
                    .update({ is_default: false })
                    .eq('module', input.module || 'payment_request');
            }

            const payload = {
                ...input,
                module: input.module || 'payment_request',
                steps: input.steps || []
            };

            const { data, error } = await supabase
                .from('approval_workflows')
                .insert(payload)
                .select()
                .single();

            if (error) {
                console.error('Error creating approval_workflow:', error);
                return null;
            }

            return data ? normalizeWorkflow(data) : null;
        } catch (err) {
            console.error('Exception creating approval_workflow:', err);
            return null;
        }
    },

    async updateWorkflow(
        id: string,
        updates: UpdateApprovalWorkflowInput
    ): Promise<ApprovalWorkflow | null> {
        try {
            if (updates.is_default) {
                await supabase
                    .from('approval_workflows')
                    .update({ is_default: false })
                    .eq('module', updates.module || 'payment_request');
            }

            const { data, error } = await supabase
                .from('approval_workflows')
                .update({
                    ...updates,
                    updated_at: new Date().toISOString()
                })
                .eq('id', id)
                .select()
                .single();

            if (error) {
                console.error('Error updating approval_workflow:', error);
                return null;
            }

            return data ? normalizeWorkflow(data) : null;
        } catch (err) {
            console.error('Exception updating approval_workflow:', err);
            return null;
        }
    },

    async deleteWorkflow(id: string): Promise<boolean> {
        try {
            const { error } = await supabase
                .from('approval_workflows')
                .delete()
                .eq('id', id);

            if (error) {
                console.error('Error deleting approval_workflow:', error);
                return false;
            }

            return true;
        } catch (err) {
            console.error('Exception deleting approval_workflow:', err);
            return false;
        }
    },

    async setDefaultWorkflow(id: string): Promise<boolean> {
        try {
            const { error: resetError } = await supabase
                .from('approval_workflows')
                .update({ is_default: false })
                .eq('module', 'payment_request');

            if (resetError) {
                console.error('Error resetting default workflow:', resetError);
                return false;
            }

            const { error } = await supabase
                .from('approval_workflows')
                .update({ is_default: true, is_active: true, updated_at: new Date().toISOString() })
                .eq('id', id);

            if (error) {
                console.error('Error setting default workflow:', error);
                return false;
            }

            return true;
        } catch (err) {
            console.error('Exception setting default workflow:', err);
            return false;
        }
    },

    // =========================================================================
    // PAYMENT REQUESTS CRUD
    // =========================================================================

    async getPaymentRequests(filters?: PaymentRequestFilters): Promise<PaymentRequest[]> {
        try {
            let query = supabase
                .from('payment_requests')
                .select('*')
                .order('created_at', { ascending: false });

            if (filters?.status && filters.status !== 'all') {
                query = query.eq('status', filters.status);
            }

            if (filters?.requesterUsername) {
                query = query.eq('requester_username', filters.requesterUsername);
            }

            if (filters?.vesselName) {
                query = query.eq('vessel_name', filters.vesselName);
            }

            const { data, error } = await query;

            if (error) {
                console.error('Error fetching payment_requests:', error);
                return [];
            }

            let items = (data || []).map(normalizePaymentRequest);

            if (filters?.search && filters.search.trim()) {
                const keyword = filters.search.trim().toLowerCase();
                items = items.filter(item =>
                    item.request_code.toLowerCase().includes(keyword) ||
                    item.title.toLowerCase().includes(keyword) ||
                    item.beneficiary_name.toLowerCase().includes(keyword) ||
                    (item.requester_name || item.requester_username).toLowerCase().includes(keyword)
                );
            }

            return items;
        } catch (err) {
            console.error('Exception fetching payment_requests:', err);
            return [];
        }
    },

    async getPaymentRequestById(id: string): Promise<PaymentRequest | null> {
        try {
            const { data, error } = await supabase
                .from('payment_requests')
                .select('*')
                .eq('id', id)
                .maybeSingle();

            if (error) {
                console.error('Error fetching payment_request by id:', error);
                return null;
            }

            return data ? normalizePaymentRequest(data) : null;
        } catch (err) {
            console.error('Exception fetching payment_request by id:', err);
            return null;
        }
    },

    async createPaymentRequest(input: CreatePaymentRequestInput): Promise<PaymentRequest | null> {
        try {
            const payload = {
                ...input,
                request_code: input.request_code || this.generateRequestCode(),
                currency: input.currency || 'VND',
                attachments: input.attachments || [],
                status: input.status || 'draft'
            };

            const { data, error } = await supabase
                .from('payment_requests')
                .insert(payload)
                .select()
                .single();

            if (error) {
                console.error('Error creating payment_request:', error);
                return null;
            }

            return data ? normalizePaymentRequest(data) : null;
        } catch (err) {
            console.error('Exception creating payment_request:', err);
            return null;
        }
    },

    async updatePaymentRequest(
        id: string,
        updates: UpdatePaymentRequestInput
    ): Promise<PaymentRequest | null> {
        try {
            const { data, error } = await supabase
                .from('payment_requests')
                .update({
                    ...updates,
                    updated_at: new Date().toISOString()
                })
                .eq('id', id)
                .select()
                .single();

            if (error) {
                console.error('Error updating payment_request:', error);
                return null;
            }

            return data ? normalizePaymentRequest(data) : null;
        } catch (err) {
            console.error('Exception updating payment_request:', err);
            return null;
        }
    },

    async deletePaymentRequest(id: string): Promise<boolean> {
        try {
            const { error } = await supabase
                .from('payment_requests')
                .delete()
                .eq('id', id);

            if (error) {
                console.error('Error deleting payment_request:', error);
                return false;
            }

            return true;
        } catch (err) {
            console.error('Exception deleting payment_request:', err);
            return false;
        }
    },

    // =========================================================================
    // APPROVAL LOGS & ACTION EXECUTION
    // =========================================================================

    async getApprovalLogs(requestId: string): Promise<PaymentApprovalLog[]> {
        try {
            const { data, error } = await supabase
                .from('payment_approval_logs')
                .select('*')
                .eq('request_id', requestId)
                .order('created_at', { ascending: true });

            if (error) {
                console.error('Error fetching payment_approval_logs:', error);
                return [];
            }

            return data || [];
        } catch (err) {
            console.error('Exception fetching payment_approval_logs:', err);
            return [];
        }
    },

    async addApprovalLog(
        entry: Omit<PaymentApprovalLog, 'id' | 'created_at'>
    ): Promise<PaymentApprovalLog | null> {
        try {
            const { data, error } = await supabase
                .from('payment_approval_logs')
                .insert(entry)
                .select()
                .single();

            if (error) {
                console.error('Error inserting payment_approval_log:', error);
                return null;
            }

            return data || null;
        } catch (err) {
            console.error('Exception inserting payment_approval_log:', err);
            return null;
        }
    },

    async executeWorkflowAction(
        request: PaymentRequest,
        workflow: ApprovalWorkflow,
        action: WorkflowAction,
        actor: WorkflowActor,
        comment?: string | null
    ): Promise<{ request: PaymentRequest | null; log: PaymentApprovalLog | null; error?: string }> {
        try {
            const { requestUpdates, logEntry } = PaymentWorkflowEngine.applyAction(
                workflow,
                request,
                action,
                actor,
                comment
            );

            const updatedRequest = await this.updatePaymentRequest(request.id, requestUpdates);
            if (!updatedRequest) {
                return {
                    request: null,
                    log: null,
                    error: 'Không thể cập nhật trạng thái đề nghị thanh toán.'
                };
            }

            const log = await this.addApprovalLog(logEntry);
            return { request: updatedRequest, log };
        } catch (err: any) {
            return {
                request: null,
                log: null,
                error: err?.message || 'Lỗi khi xử lý thao tác quy trình.'
            };
        }
    }
};
