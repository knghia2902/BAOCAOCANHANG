export type ApproverType = 'role' | 'user';

export type BranchField = 'amount' | 'payment_type';

export type BranchOperator = 'gte' | 'gt' | 'lte' | 'lt' | 'eq' | 'neq' | 'in';

export type BranchTargetType = 'step' | 'approve' | 'reject';

export interface BranchRule {
    id: string;
    field: BranchField;
    operator: BranchOperator;
    value: number | string | string[];
    targetType: BranchTargetType;
    targetStepId?: string | null;
    label?: string;
}

export interface WorkflowStep {
    id: string;
    name: string;
    order: number;
    approverType: ApproverType;
    approverValue: string;
    description?: string;
    slaHours?: number;
    branches: BranchRule[];
}

export interface ApprovalWorkflow {
    id: string;
    name: string;
    description?: string | null;
    module: string;
    is_active: boolean;
    is_default: boolean;
    steps: WorkflowStep[];
    created_by?: string | null;
    created_at?: string;
    updated_at?: string;
}

export type PaymentRequestStatus =
    | 'draft'
    | 'pending'
    | 'approved'
    | 'rejected'
    | 'returned'
    | 'cancelled';

export interface PaymentAttachment {
    name: string;
    url?: string;
    size?: number;
    type?: string;
}

export interface PaymentRequest {
    id: string;
    request_code: string;
    title: string;
    payment_type: string;
    amount: number;
    currency: string;
    beneficiary_name: string;
    bank_account: string;
    bank_name: string;
    description?: string | null;
    attachments?: PaymentAttachment[];
    workflow_id: string | null;
    current_step_id: string | null;
    current_step_order: number | null;
    status: PaymentRequestStatus;
    requester_username: string;
    requester_name?: string | null;
    submitted_at?: string | null;
    completed_at?: string | null;
    created_at?: string;
    updated_at?: string;
}

export type WorkflowAction =
    | 'submit'
    | 'approve'
    | 'reject'
    | 'return'
    | 'resubmit'
    | 'cancel';

export interface PaymentApprovalLog {
    id: string;
    request_id: string;
    workflow_id: string | null;
    step_id: string | null;
    step_name: string | null;
    action: WorkflowAction;
    actor_username: string;
    actor_name?: string | null;
    actor_role?: string | null;
    comment?: string | null;
    metadata?: Record<string, any>;
    created_at?: string;
}

export interface WorkflowActor {
    username: string | null;
    displayName?: string | null;
    role: string | null;
}

export interface NextStepResolution {
    outcome: 'next_step' | 'approved' | 'rejected';
    nextStep: WorkflowStep | null;
    matchedRule?: BranchRule;
}

export interface ApplyActionResult {
    requestUpdates: Partial<PaymentRequest>;
    logEntry: Omit<PaymentApprovalLog, 'id' | 'created_at'>;
    resolution?: NextStepResolution;
}

export type CreateApprovalWorkflowInput = Omit<
    ApprovalWorkflow,
    'id' | 'created_at' | 'updated_at'
>;

export type UpdateApprovalWorkflowInput = Partial<CreateApprovalWorkflowInput>;

export type CreatePaymentRequestInput = Omit<
    PaymentRequest,
    'id' | 'request_code' | 'created_at' | 'updated_at'
> & {
    request_code?: string;
};

export type UpdatePaymentRequestInput = Partial<
    Omit<PaymentRequest, 'id' | 'request_code' | 'created_at'>
>;
