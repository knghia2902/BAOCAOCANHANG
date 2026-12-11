import { describe, it, expect } from 'vitest';
import { PaymentWorkflowEngine } from '../PaymentWorkflowEngine';
import { DEFAULT_PAYMENT_WORKFLOW, PaymentWorkflowService } from '../PaymentWorkflowService';
import type {
    ApprovalWorkflow,
    BranchRule,
    PaymentRequest,
    WorkflowGraph,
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
            expect(res.matchedRule?.id).toBe('rule_cond_amount');
        });

        it('short-circuits to approved when amount < 50,000,000', () => {
            const res = PaymentWorkflowEngine.resolveNextStep(
                DEFAULT_PAYMENT_WORKFLOW,
                'step_1',
                { amount: 49999999, payment_type: 'general' }
            );
            expect(res.outcome).toBe('approved');
            expect(res.nextStep).toBeNull();
        });

        it('supports reject branch outcome on legacy steps-only workflow', () => {
            const workflow: ApprovalWorkflow = {
                ...DEFAULT_PAYMENT_WORKFLOW,
                graph: undefined,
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

        it('approves immediately when legacy workflow has no steps and no graph', () => {
            const emptyWf: ApprovalWorkflow = { ...DEFAULT_PAYMENT_WORKFLOW, graph: undefined, steps: [] };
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
                graph: undefined,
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

    describe('validateWorkflowGraph', () => {
        it('validates the built-in DEFAULT_PAYMENT_WORKFLOW graph as valid with 0 errors', () => {
            const res = PaymentWorkflowEngine.validateWorkflowGraph(DEFAULT_PAYMENT_WORKFLOW.graph!);
            expect(res.valid).toBe(true);
            expect(res.errors).toHaveLength(0);
        });

        it('detects missing start, missing end_approved, orphan nodes, missing condition edges, and missing approverValue', () => {
            const badGraph: WorkflowGraph = {
                nodes: [
                    {
                        id: 'n_approval',
                        type: 'approval',
                        label: 'Duyệt không người',
                        position: { x: 100, y: 100 },
                        data: { approverType: 'role', approverValue: '' }
                    },
                    {
                        id: 'n_cond',
                        type: 'condition',
                        label: 'Điều kiện thiếu nhánh',
                        position: { x: 300, y: 100 },
                        data: {}
                    }
                ],
                edges: []
            };

            const res = PaymentWorkflowEngine.validateWorkflowGraph(badGraph);
            expect(res.valid).toBe(false);
            expect(res.errors.some(e => e.severity === 'error' && e.message.includes('Bắt đầu'))).toBe(true);
            expect(res.errors.some(e => e.severity === 'error' && e.message.includes('Đã duyệt'))).toBe(true);
            expect(res.errors.some(e => e.nodeId === 'n_approval' && e.severity === 'error')).toBe(true);
            expect(res.errors.some(e => e.nodeId === 'n_cond' && e.severity === 'error')).toBe(true);
        });

        it('detects unreachable orphan nodes', () => {
            const graphWithOrphan: WorkflowGraph = {
                nodes: [
                    { id: 's', type: 'start', label: 'Start', position: { x: 0, y: 0 }, data: {} },
                    { id: 'e', type: 'end_approved', label: 'End', position: { x: 200, y: 0 }, data: {} },
                    {
                        id: 'orphan',
                        type: 'notification',
                        label: 'Thông báo cô lập',
                        position: { x: 100, y: 200 },
                        data: {}
                    }
                ],
                edges: [{ id: 'e1', source: 's', target: 'e', sourceHandle: 'default' }]
            };

            const res = PaymentWorkflowEngine.validateWorkflowGraph(graphWithOrphan);
            expect(res.valid).toBe(false);
            expect(res.errors.some(e => e.nodeId === 'orphan')).toBe(true);
        });
    });

    describe('simulateWorkflowGraph', () => {
        it('simulates low-amount path through default graph', () => {
            const sim = PaymentWorkflowEngine.simulateWorkflowGraph(DEFAULT_PAYMENT_WORKFLOW.graph!, {
                amount: 20000000,
                payment_type: 'general'
            });
            expect(sim.outcome).toBe('approved');
            expect(sim.visitedNodeIds).toEqual(['node_start', 'step_1', 'node_cond_amount', 'node_end_approved']);
            expect(sim.visitedEdgeIds).toEqual(['edge_start_step1', 'edge_step1_cond', 'edge_cond_false']);
            expect(sim.steps).toEqual(['Kế toán / Nhân viên kiểm tra']);
        });

        it('simulates high-amount path through default graph', () => {
            const sim = PaymentWorkflowEngine.simulateWorkflowGraph(DEFAULT_PAYMENT_WORKFLOW.graph!, {
                amount: 80000000,
                payment_type: 'general'
            });
            expect(sim.outcome).toBe('approved');
            expect(sim.visitedNodeIds).toEqual([
                'node_start',
                'step_1',
                'node_cond_amount',
                'step_2',
                'node_end_approved'
            ]);
            expect(sim.visitedEdgeIds).toEqual([
                'edge_start_step1',
                'edge_step1_cond',
                'edge_cond_true',
                'edge_step2_approve'
            ]);
            expect(sim.steps).toEqual(['Kế toán / Nhân viên kiểm tra', 'Giám đốc / Admin phê duyệt']);
        });

        it('returns incomplete when graph has no start node', () => {
            const sim = PaymentWorkflowEngine.simulateWorkflowGraph({ nodes: [], edges: [] }, {
                amount: 1000,
                payment_type: 'general'
            });
            expect(sim.outcome).toBe('incomplete');
            expect(sim.visitedNodeIds).toEqual([]);
        });
    });

    describe('autoSkipIfRequester', () => {
        const fixedNow = '2026-12-11T15:00:00.000Z';

        it('skips initial step on submit when autoSkipIfRequester is enabled and requester matches approver', () => {
            const wf: ApprovalWorkflow = {
                ...DEFAULT_PAYMENT_WORKFLOW,
                graph: {
                    nodes: [
                        { id: 'node_start', type: 'start', label: 'Start', position: { x: 0, y: 0 }, data: {} },
                        {
                            id: 'step_1',
                            type: 'approval',
                            label: 'Kế toán kiểm tra',
                            position: { x: 200, y: 0 },
                            data: { approverType: 'role', approverValue: 'staff', autoSkipIfRequester: true }
                        },
                        {
                            id: 'step_2',
                            type: 'approval',
                            label: 'Admin duyệt',
                            position: { x: 400, y: 0 },
                            data: { approverType: 'role', approverValue: 'admin', autoSkipIfRequester: false }
                        },
                        { id: 'node_end', type: 'end_approved', label: 'Done', position: { x: 600, y: 0 }, data: {} }
                    ],
                    edges: [
                        { id: 'e1', source: 'node_start', target: 'step_1', sourceHandle: 'default' },
                        { id: 'e2', source: 'step_1', target: 'step_2', sourceHandle: 'approve' },
                        { id: 'e3', source: 'step_2', target: 'node_end', sourceHandle: 'approve' }
                    ]
                }
            };

            const req = makeRequest({ status: 'draft', requester_username: 'ketoan1' });
            const res = PaymentWorkflowEngine.applyAction(
                wf,
                req,
                'submit',
                { username: 'ketoan1', role: 'staff' },
                'Tự nộp',
                fixedNow
            );

            expect(res.requestUpdates.status).toBe('pending');
            expect(res.requestUpdates.current_step_id).toBe('step_2');
            expect(res.logEntry.metadata?.skippedStepIds).toEqual(['step_1']);
        });

        it('skips subsequent user-assigned step when requester is the assigned approver and autoSkipIfRequester is true', () => {
            const wf: ApprovalWorkflow = {
                ...DEFAULT_PAYMENT_WORKFLOW,
                graph: {
                    nodes: [
                        { id: 'node_start', type: 'start', label: 'Start', position: { x: 0, y: 0 }, data: {} },
                        {
                            id: 'step_1',
                            type: 'approval',
                            label: 'Kế toán kiểm tra',
                            position: { x: 200, y: 0 },
                            data: { approverType: 'role', approverValue: 'staff', autoSkipIfRequester: false }
                        },
                        {
                            id: 'step_2',
                            type: 'approval',
                            label: 'Ngọc Ánh duyệt',
                            position: { x: 400, y: 0 },
                            data: { approverType: 'user', approverValue: 'ngocanh', autoSkipIfRequester: true }
                        },
                        { id: 'node_end', type: 'end_approved', label: 'Done', position: { x: 600, y: 0 }, data: {} }
                    ],
                    edges: [
                        { id: 'e1', source: 'node_start', target: 'step_1', sourceHandle: 'default' },
                        { id: 'e2', source: 'step_1', target: 'step_2', sourceHandle: 'approve' },
                        { id: 'e3', source: 'step_2', target: 'node_end', sourceHandle: 'approve' }
                    ]
                }
            };

            const req = makeRequest({
                status: 'pending',
                current_step_id: 'step_1',
                current_step_order: 1,
                requester_username: 'ngocanh'
            });

            const res = PaymentWorkflowEngine.applyAction(
                wf,
                req,
                'approve',
                { username: 'ketoan1', role: 'staff' },
                'OK',
                fixedNow
            );

            expect(res.requestUpdates.status).toBe('approved');
            expect(res.requestUpdates.current_step_id).toBeNull();
            expect(res.logEntry.metadata?.skippedStepIds).toEqual(['step_2']);
        });
    });
});
