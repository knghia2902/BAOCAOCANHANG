import { describe, it, expect } from 'vitest';
import { PaymentWorkflowEngine } from '../PaymentWorkflowEngine';
import { DEFAULT_PAYMENT_WORKFLOW, PaymentWorkflowService } from '../PaymentWorkflowService';
import type {
    ApprovalWorkflow,
    BranchRule,
    PaymentRequest,
    WorkflowStep
} from '@/types/paymentWorkflow';

function makeRequest(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
    return {
        id: 'req-1',
        request_code: 'DNTT-20261211-1001',
        title: 'Thanh toán cước vận chuyển',
        payment_type: 'shipping',
        amount: 25000000,
        currency: 'VND',
        beneficiary_name: 'Công ty Vận tải ABC',
        bank_account: '123456789',
        bank_name: 'Vietcombank',
        description: 'Thanh toán chuyến tàu tháng 12',
        attachments: [],
        workflow_id: DEFAULT_PAYMENT_WORKFLOW.id,
        current_step_id: null,
        current_step_order: null,
        status: 'draft',
        requester_username: 'ngocanh',
        requester_name: 'Ngọc Ánh',
        ...overrides
    };
}

describe('PaymentWorkflowEngine', () => {
    describe('evaluateCondition', () => {
        it('evaluates numeric amount operators accurately', () => {
            const req = { amount: 50000000, payment_type: 'shipping' };

            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r1', field: 'amount', operator: 'gte', value: 50000000, targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r2', field: 'amount', operator: 'gt', value: 50000000, targetType: 'approve' },
                    req
                )
            ).toBe(false);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r3', field: 'amount', operator: 'lte', value: 50000000, targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r4', field: 'amount', operator: 'lt', value: 50000000, targetType: 'approve' },
                    req
                )
            ).toBe(false);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r5', field: 'amount', operator: 'eq', value: 50000000, targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r6', field: 'amount', operator: 'neq', value: 10000000, targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 'r7', field: 'amount', operator: 'in', value: ['10000000', '50000000'], targetType: 'approve' },
                    req
                )
            ).toBe(true);
        });

        it('evaluates payment_type operators case-insensitively', () => {
            const req = { amount: 1000000, payment_type: 'Advance' };

            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 't1', field: 'payment_type', operator: 'eq', value: 'advance', targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 't2', field: 'payment_type', operator: 'neq', value: 'salary', targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 't3', field: 'payment_type', operator: 'in', value: ['shipping', 'advance'], targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 't4', field: 'payment_type', operator: 'in', value: 'shipping, advance', targetType: 'approve' },
                    req
                )
            ).toBe(true);
            expect(
                PaymentWorkflowEngine.evaluateCondition(
                    { id: 't5', field: 'payment_type', operator: 'gt', value: 'a', targetType: 'approve' },
                    req
                )
            ).toBe(false);
        });

        it('returns false for NaN amount', () => {
            const rule: BranchRule = {
                id: 'nan',
                field: 'amount',
                operator: 'gte',
                value: 100,
                targetType: 'approve'
            };
            expect(PaymentWorkflowEngine.evaluateCondition(rule, { amount: Number.NaN, payment_type: 'general' })).toBe(false);
        });
    });

    describe('resolveNextStep', () => {
        it('returns first ordered step when currentStepId is null', () => {
            const res = PaymentWorkflowEngine.resolveNextStep(
                DEFAULT_PAYMENT_WORKFLOW,
                null,
                { amount: 1000000, payment_type: 'general' }
            );
            expect(res.outcome).toBe('next_step');
            expect(res.nextStep?.id).toBe('step_1');
        });

        it('branches to step_2 when amount >= 50,000,000', () => {
            const res = PaymentWorkflowEngine.resolveNextStep(
                DEFAULT_PAYMENT_WORKFLOW,
                'step_1',
                { amount: 75000000, payment_type: 'general' }
            );
            expect(res.outcome).toBe('next_step');
            expect(res.nextStep?.id).toBe('step_2');
            expect(res.matchedRule?.id).toBe('rule_1_high');
        });

        it('short-circuits to approved when amount < 50,000,000', () => {
            const res = PaymentWorkflowEngine.resolveNextStep(
                DEFAULT_PAYMENT_WORKFLOW,
                'step_1',
                { amount: 49999999, payment_type: 'general' }
            );
            expect(res.outcome).toBe('approved');
            expect(res.nextStep).toBeNull();
            expect(res.matchedRule?.id).toBe('rule_1_low');
        });

        it('supports reject branch outcome', () => {
            const workflow: ApprovalWorkflow = {
                ...DEFAULT_PAYMENT_WORKFLOW,
                steps: [
                    {
                        id: 's1',
                        name: 'Kiểm tra',
                        order: 1,
                        approverType: 'role',
                        approverValue: 'staff',
                        branches: [
                            {
                                id: 'r_reject',
                                field: 'amount',
                                operator: 'gt',
                                value: 1000000000,
                                targetType: 'reject',
                                label: 'Vượt hạn mức'
                            }
                        ]
                    }
                ]
            };

            const res = PaymentWorkflowEngine.resolveNextStep(workflow, 's1', {
                amount: 1500000000,
                payment_type: 'general'
            });
            expect(res.outcome).toBe('rejected');
            expect(res.nextStep).toBeNull();
            expect(res.matchedRule?.id).toBe('r_reject');
        });

        it('approves immediately when workflow has no steps', () => {
            const emptyWf: ApprovalWorkflow = { ...DEFAULT_PAYMENT_WORKFLOW, steps: [] };
            const res = PaymentWorkflowEngine.resolveNextStep(emptyWf, null, {
                amount: 1000,
                payment_type: 'general'
            });
            expect(res.outcome).toBe('approved');
            expect(res.nextStep).toBeNull();
        });
    });

    describe('getWorkflowPathPreview', () => {
        it('returns [step_1] for amount < 50,000,000', () => {
            const path = PaymentWorkflowEngine.getWorkflowPathPreview(DEFAULT_PAYMENT_WORKFLOW, {
                amount: 20000000,
                payment_type: 'general'
            });
            expect(path.map(s => s.id)).toEqual(['step_1']);
        });

        it('returns [step_1, step_2] for amount >= 50,000,000', () => {
            const path = PaymentWorkflowEngine.getWorkflowPathPreview(DEFAULT_PAYMENT_WORKFLOW, {
                amount: 50000000,
                payment_type: 'general'
            });
            expect(path.map(s => s.id)).toEqual(['step_1', 'step_2']);
        });

        it('prevents infinite loops when branch rules form a cycle', () => {
            const cyclicWf: ApprovalWorkflow = {
                ...DEFAULT_PAYMENT_WORKFLOW,
                steps: [
                    {
                        id: 's1',
                        name: 'Step 1',
                        order: 1,
                        approverType: 'role',
                        approverValue: 'staff',
                        branches: [
                            { id: 'b1', field: 'amount', operator: 'gte', value: 0, targetType: 'step', targetStepId: 's2' }
                        ]
                    },
                    {
                        id: 's2',
                        name: 'Step 2',
                        order: 2,
                        approverType: 'role',
                        approverValue: 'admin',
                        branches: [
                            { id: 'b2', field: 'amount', operator: 'gte', value: 0, targetType: 'step', targetStepId: 's1' }
                        ]
                    }
                ]
            };

            const path = PaymentWorkflowEngine.getWorkflowPathPreview(cyclicWf, {
                amount: 1000,
                payment_type: 'general'
            });
            expect(path.map(s => s.id)).toEqual(['s1', 's2']);
        });
    });

    describe('canUserApproveStep', () => {
        const roleStep: WorkflowStep = {
            id: 's1',
            name: 'Kế toán',
            order: 1,
            approverType: 'role',
            approverValue: 'staff',
            branches: []
        };

        const userStep: WorkflowStep = {
            id: 's2',
            name: 'Ngọc Ánh duyệt',
            order: 2,
            approverType: 'user',
            approverValue: 'ngocanh',
            branches: []
        };

        it('matches role-based approvers accurately', () => {
            expect(PaymentWorkflowEngine.canUserApproveStep(roleStep, { username: 'user1', role: 'staff' })).toBe(true);
            expect(PaymentWorkflowEngine.canUserApproveStep(roleStep, { username: 'user1', role: 'STAFF' })).toBe(true);
            expect(PaymentWorkflowEngine.canUserApproveStep(roleStep, { username: 'user1', role: 'operator' })).toBe(false);
        });

        it('matches user-based approvers accurately', () => {
            expect(PaymentWorkflowEngine.canUserApproveStep(userStep, { username: 'ngocanh', role: 'admin' })).toBe(true);
            expect(PaymentWorkflowEngine.canUserApproveStep(userStep, { username: 'other', role: 'admin' })).toBe(false);
            expect(PaymentWorkflowEngine.canUserApproveStep(userStep, { username: null, role: 'admin' })).toBe(false);
        });
    });

    describe('applyAction', () => {
        const fixedNow = '2026-12-11T15:00:00.000Z';

        it('submits a draft request to step_1', () => {
            const req = makeRequest({ status: 'draft' });
            const res = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                req,
                'submit',
                { username: 'ngocanh', displayName: 'Ngọc Ánh', role: 'operator' },
                'Trình duyệt',
                fixedNow
            );

            expect(res.requestUpdates.status).toBe('pending');
            expect(res.requestUpdates.current_step_id).toBe('step_1');
            expect(res.requestUpdates.current_step_order).toBe(1);
            expect(res.requestUpdates.submitted_at).toBe(fixedNow);
            expect(res.logEntry.action).toBe('submit');
            expect(res.logEntry.comment).toBe('Trình duyệt');
        });

        it('approves low-amount request directly at step_1', () => {
            const req = makeRequest({
                status: 'pending',
                amount: 15000000,
                current_step_id: 'step_1',
                current_step_order: 1
            });

            const res = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                req,
                'approve',
                { username: 'ketoan1', displayName: 'Kế toán 1', role: 'staff' },
                'Hợp lệ',
                fixedNow
            );

            expect(res.requestUpdates.status).toBe('approved');
            expect(res.requestUpdates.current_step_id).toBeNull();
            expect(res.requestUpdates.completed_at).toBe(fixedNow);
            expect(res.logEntry.step_id).toBe('step_1');
            expect(res.logEntry.action).toBe('approve');
        });

        it('advances high-amount request from step_1 to step_2 and completes at step_2', () => {
            const req1 = makeRequest({
                status: 'pending',
                amount: 80000000,
                current_step_id: 'step_1',
                current_step_order: 1
            });

            const res1 = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                req1,
                'approve',
                { username: 'ketoan1', role: 'staff' },
                'Đã kiểm tra chứng từ',
                fixedNow
            );

            expect(res1.requestUpdates.status).toBe('pending');
            expect(res1.requestUpdates.current_step_id).toBe('step_2');
            expect(res1.requestUpdates.current_step_order).toBe(2);

            const req2 = makeRequest({
                ...req1,
                ...res1.requestUpdates
            });

            const res2 = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                req2,
                'approve',
                { username: 'giamdoc', role: 'admin' },
                'Đồng ý chi',
                fixedNow
            );

            expect(res2.requestUpdates.status).toBe('approved');
            expect(res2.requestUpdates.current_step_id).toBeNull();
            expect(res2.requestUpdates.completed_at).toBe(fixedNow);
        });

        it('throws when unauthorized user attempts to approve', () => {
            const req = makeRequest({
                status: 'pending',
                current_step_id: 'step_2',
                current_step_order: 2
            });

            expect(() =>
                PaymentWorkflowEngine.applyAction(
                    DEFAULT_PAYMENT_WORKFLOW,
                    req,
                    'approve',
                    { username: 'ketoan1', role: 'staff' }
                )
            ).toThrow();
        });

        it('handles return and resubmit cycle', () => {
            const pendingReq = makeRequest({
                status: 'pending',
                current_step_id: 'step_1',
                current_step_order: 1
            });

            const returnedRes = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                pendingReq,
                'return',
                { username: 'ketoan1', role: 'staff' },
                'Thiếu hóa đơn VAT',
                fixedNow
            );

            expect(returnedRes.requestUpdates.status).toBe('returned');
            expect(returnedRes.requestUpdates.current_step_id).toBeNull();

            const returnedReq = makeRequest({ ...pendingReq, ...returnedRes.requestUpdates });
            const resubmitRes = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                returnedReq,
                'resubmit',
                { username: 'ngocanh', role: 'operator' },
                'Đã bổ sung hóa đơn',
                fixedNow
            );

            expect(resubmitRes.requestUpdates.status).toBe('pending');
            expect(resubmitRes.requestUpdates.current_step_id).toBe('step_1');
            expect(resubmitRes.logEntry.action).toBe('resubmit');
        });

        it('handles reject and cancel actions with permission checks', () => {
            const pendingReq = makeRequest({
                status: 'pending',
                current_step_id: 'step_1',
                current_step_order: 1,
                requester_username: 'ngocanh'
            });

            const rejectRes = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                pendingReq,
                'reject',
                { username: 'ketoan1', role: 'staff' },
                'Không đúng quy định',
                fixedNow
            );
            expect(rejectRes.requestUpdates.status).toBe('rejected');
            expect(rejectRes.requestUpdates.completed_at).toBe(fixedNow);

            expect(() =>
                PaymentWorkflowEngine.applyAction(
                    DEFAULT_PAYMENT_WORKFLOW,
                    pendingReq,
                    'cancel',
                    { username: 'other_user', role: 'staff' }
                )
            ).toThrow();

            const cancelRes = PaymentWorkflowEngine.applyAction(
                DEFAULT_PAYMENT_WORKFLOW,
                pendingReq,
                'cancel',
                { username: 'ngocanh', role: 'operator' },
                'Hủy do nhập nhầm',
                fixedNow
            );
            expect(cancelRes.requestUpdates.status).toBe('cancelled');
            expect(cancelRes.requestUpdates.completed_at).toBe(fixedNow);
        });
    });

    describe('PaymentWorkflowService.generateRequestCode', () => {
        it('generates DNTT-YYYYMMDD-XXXX format', () => {
            const code = PaymentWorkflowService.generateRequestCode(new Date(2026, 11, 11));
            expect(code).toMatch(/^DNTT-20261211-\d{4}$/);
        });
    });
});
