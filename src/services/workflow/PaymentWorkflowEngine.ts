import type {
    ApplyActionResult,
    ApprovalWorkflow,
    BranchRule,
    NextStepResolution,
    PaymentRequest,
    WorkflowAction,
    WorkflowActor,
    WorkflowStep
} from '@/types/paymentWorkflow';

export type RequestConditionContext = Pick<PaymentRequest, 'amount' | 'payment_type'>;

export class PaymentWorkflowEngine {
    /**
     * Returns a shallow-copied array of workflow steps sorted by `order` ascending.
     */
    static getOrderedSteps(workflow: ApprovalWorkflow): WorkflowStep[] {
        if (!workflow || !Array.isArray(workflow.steps)) {
            return [];
        }
        return [...workflow.steps].sort((a, b) => a.order - b.order);
    }

    /**
     * Evaluates a single branching rule against a payment request.
     */
    static evaluateCondition(rule: BranchRule, request: RequestConditionContext): boolean {
        if (!rule || !request) {
            return false;
        }

        if (rule.field === 'amount') {
            const actual = Number(request.amount);
            if (Number.isNaN(actual)) {
                return false;
            }

            if (rule.operator === 'in') {
                const values = Array.isArray(rule.value)
                    ? rule.value.map(v => Number(v))
                    : String(rule.value ?? '')
                        .split(',')
                        .map(v => Number(v.trim()));
                return values.some(v => !Number.isNaN(v) && v === actual);
            }

            const target = Number(rule.value);
            if (Number.isNaN(target)) {
                return false;
            }

            switch (rule.operator) {
                case 'gte':
                    return actual >= target;
                case 'gt':
                    return actual > target;
                case 'lte':
                    return actual <= target;
                case 'lt':
                    return actual < target;
                case 'eq':
                    return actual === target;
                case 'neq':
                    return actual !== target;
                default:
                    return false;
            }
        }

        if (rule.field === 'payment_type') {
            const actual = String(request.payment_type ?? '').trim().toLowerCase();

            if (rule.operator === 'in') {
                const list = Array.isArray(rule.value)
                    ? rule.value.map(v => String(v).trim().toLowerCase())
                    : String(rule.value ?? '')
                        .split(',')
                        .map(v => v.trim().toLowerCase())
                        .filter(Boolean);
                return list.includes(actual);
            }

            const target = String(rule.value ?? '').trim().toLowerCase();
            switch (rule.operator) {
                case 'eq':
                    return actual === target;
                case 'neq':
                    return actual !== target;
                default:
                    return false;
            }
        }

        return false;
    }

    /**
     * Resolves the next step (or terminal outcome) after `currentStepId` for the given request.
     * Pass `currentStepId = null` to resolve the initial step when submitting.
     */
    static resolveNextStep(
        workflow: ApprovalWorkflow,
        currentStepId: string | null,
        request: RequestConditionContext
    ): NextStepResolution {
        const orderedSteps = this.getOrderedSteps(workflow);
        if (orderedSteps.length === 0) {
            return { outcome: 'approved', nextStep: null };
        }

        if (!currentStepId) {
            return { outcome: 'next_step', nextStep: orderedSteps[0] ?? null };
        }

        const currentIndex = orderedSteps.findIndex(step => step.id === currentStepId);
        if (currentIndex === -1) {
            return { outcome: 'next_step', nextStep: orderedSteps[0] ?? null };
        }

        const currentStep = orderedSteps[currentIndex];
        if (!currentStep) {
            return { outcome: 'approved', nextStep: null };
        }

        const branches = Array.isArray(currentStep.branches) ? currentStep.branches : [];
        for (const rule of branches) {
            if (!this.evaluateCondition(rule, request)) {
                continue;
            }

            if (rule.targetType === 'approve') {
                return { outcome: 'approved', nextStep: null, matchedRule: rule };
            }

            if (rule.targetType === 'reject') {
                return { outcome: 'rejected', nextStep: null, matchedRule: rule };
            }

            if (rule.targetType === 'step' && rule.targetStepId) {
                const targetStep = orderedSteps.find(s => s.id === rule.targetStepId) ?? null;
                if (targetStep) {
                    return { outcome: 'next_step', nextStep: targetStep, matchedRule: rule };
                }
            }
        }

        const sequentialNext = orderedSteps[currentIndex + 1] ?? null;
        if (sequentialNext) {
            return { outcome: 'next_step', nextStep: sequentialNext };
        }

        return { outcome: 'approved', nextStep: null };
    }

    /**
     * Computes the ordered list of steps that will execute for a given request.
     * Guards against cyclic branch configurations.
     */
    static getWorkflowPathPreview(
        workflow: ApprovalWorkflow,
        request: RequestConditionContext
    ): WorkflowStep[] {
        const orderedSteps = this.getOrderedSteps(workflow);
        if (orderedSteps.length === 0) {
            return [];
        }

        const path: WorkflowStep[] = [];
        const visited = new Set<string>();
        let current: WorkflowStep | null = orderedSteps[0] ?? null;
        let safetyCounter = 0;

        while (current && !visited.has(current.id) && safetyCounter < orderedSteps.length + 1) {
            path.push(current);
            visited.add(current.id);
            safetyCounter++;

            const resolution = this.resolveNextStep(workflow, current.id, request);
            if (resolution.outcome !== 'next_step' || !resolution.nextStep) {
                break;
            }
            current = resolution.nextStep;
        }

        return path;
    }

    /**
     * Checks whether the given user is authorized to act on a workflow step.
     */
    static canUserApproveStep(
        step: WorkflowStep | null | undefined,
        user: { username: string | null; role: string | null }
    ): boolean {
        if (!step || !user) {
            return false;
        }

        const expected = String(step.approverValue ?? '').trim().toLowerCase();
        if (!expected) {
            return false;
        }

        if (step.approverType === 'role') {
            return Boolean(user.role && user.role.trim().toLowerCase() === expected);
        }

        if (step.approverType === 'user') {
            return Boolean(user.username && user.username.trim().toLowerCase() === expected);
        }

        return false;
    }

    /**
     * Applies a workflow action to a payment request deterministically, returning
     * the updated request fields and an audit log entry.
     */
    static applyAction(
        workflow: ApprovalWorkflow,
        request: PaymentRequest,
        action: WorkflowAction,
        actor: WorkflowActor,
        comment?: string | null,
        nowIso: string = new Date().toISOString()
    ): ApplyActionResult {
        const actorUsername = actor.username || 'unknown';
        const actorName = actor.displayName || actor.username || null;
        const actorRole = actor.role || null;
        const trimmedComment = comment?.trim() || null;

        const baseLog = {
            request_id: request.id,
            workflow_id: workflow.id || request.workflow_id || null,
            actor_username: actorUsername,
            actor_name: actorName,
            actor_role: actorRole,
            comment: trimmedComment
        };

        if (action === 'submit' || action === 'resubmit') {
            const allowedStatuses = action === 'submit' ? ['draft', 'returned'] : ['returned', 'draft'];
            if (!allowedStatuses.includes(request.status)) {
                throw new Error(`Không thể ${action === 'submit' ? 'gửi duyệt' : 'gửi lại'} đề nghị ở trạng thái "${request.status}".`);
            }

            const resolution = this.resolveNextStep(workflow, null, request);
            const nextStep = resolution.nextStep;

            if (resolution.outcome === 'next_step' && nextStep) {
                return {
                    requestUpdates: {
                        workflow_id: workflow.id,
                        status: 'pending',
                        current_step_id: nextStep.id,
                        current_step_order: nextStep.order,
                        submitted_at: action === 'resubmit' ? nowIso : (request.submitted_at || nowIso),
                        completed_at: null,
                        updated_at: nowIso
                    },
                    logEntry: {
                        ...baseLog,
                        step_id: nextStep.id,
                        step_name: action === 'submit' ? 'Gửi duyệt' : 'Gửi lại đề nghị',
                        action,
                        metadata: { nextStepId: nextStep.id, nextStepName: nextStep.name }
                    },
                    resolution
                };
            }

            return {
                requestUpdates: {
                    workflow_id: workflow.id,
                    status: 'approved',
                    current_step_id: null,
                    current_step_order: null,
                    submitted_at: request.submitted_at || nowIso,
                    completed_at: nowIso,
                    updated_at: nowIso
                },
                logEntry: {
                    ...baseLog,
                    step_id: null,
                    step_name: action === 'submit' ? 'Gửi duyệt' : 'Gửi lại đề nghị',
                    action,
                    metadata: { outcome: 'approved' }
                },
                resolution
            };
        }

        if (action === 'cancel') {
            if (!['draft', 'pending', 'returned'].includes(request.status)) {
                throw new Error(`Không thể hủy đề nghị ở trạng thái "${request.status}".`);
            }
            const isOwner = Boolean(actor.username && actor.username === request.requester_username);
            const isAdmin = actor.role === 'admin';
            if (!isOwner && !isAdmin) {
                throw new Error('Chỉ người tạo đề nghị hoặc quản trị viên mới có quyền hủy.');
            }

            const orderedSteps = this.getOrderedSteps(workflow);
            const currentStep = orderedSteps.find(s => s.id === request.current_step_id) ?? null;

            return {
                requestUpdates: {
                    status: 'cancelled',
                    current_step_id: null,
                    current_step_order: null,
                    completed_at: nowIso,
                    updated_at: nowIso
                },
                logEntry: {
                    ...baseLog,
                    step_id: currentStep?.id ?? request.current_step_id ?? null,
                    step_name: currentStep?.name ?? 'Hủy đề nghị',
                    action: 'cancel',
                    metadata: { previousStatus: request.status }
                }
            };
        }

        if (request.status !== 'pending') {
            throw new Error(`Đề nghị không ở trạng thái chờ duyệt (hiện tại: "${request.status}").`);
        }

        const orderedSteps = this.getOrderedSteps(workflow);
        const currentStep = orderedSteps.find(s => s.id === request.current_step_id) ?? null;
        if (!currentStep) {
            throw new Error('Không tìm thấy bước duyệt hiện tại trong quy trình.');
        }

        if (!this.canUserApproveStep(currentStep, actor)) {
            throw new Error(`Bạn không có quyền thực hiện thao tác tại bước "${currentStep.name}".`);
        }

        if (action === 'approve') {
            const resolution = this.resolveNextStep(workflow, currentStep.id, request);

            if (resolution.outcome === 'next_step' && resolution.nextStep) {
                return {
                    requestUpdates: {
                        status: 'pending',
                        current_step_id: resolution.nextStep.id,
                        current_step_order: resolution.nextStep.order,
                        updated_at: nowIso
                    },
                    logEntry: {
                        ...baseLog,
                        step_id: currentStep.id,
                        step_name: currentStep.name,
                        action: 'approve',
                        metadata: {
                            outcome: resolution.outcome,
                            nextStepId: resolution.nextStep.id,
                            nextStepName: resolution.nextStep.name,
                            ...(resolution.matchedRule ? { matchedRuleId: resolution.matchedRule.id, matchedRuleLabel: resolution.matchedRule.label } : {})
                        }
                    },
                    resolution
                };
            }

            if (resolution.outcome === 'rejected') {
                return {
                    requestUpdates: {
                        status: 'rejected',
                        current_step_id: null,
                        current_step_order: null,
                        completed_at: nowIso,
                        updated_at: nowIso
                    },
                    logEntry: {
                        ...baseLog,
                        step_id: currentStep.id,
                        step_name: currentStep.name,
                        action: 'approve',
                        metadata: {
                            outcome: 'rejected',
                            ...(resolution.matchedRule ? { matchedRuleId: resolution.matchedRule.id, matchedRuleLabel: resolution.matchedRule.label } : {})
                        }
                    },
                    resolution
                };
            }

            return {
                requestUpdates: {
                    status: 'approved',
                    current_step_id: null,
                    current_step_order: null,
                    completed_at: nowIso,
                    updated_at: nowIso
                },
                logEntry: {
                    ...baseLog,
                    step_id: currentStep.id,
                    step_name: currentStep.name,
                    action: 'approve',
                    metadata: {
                        outcome: 'approved',
                        ...(resolution.matchedRule ? { matchedRuleId: resolution.matchedRule.id, matchedRuleLabel: resolution.matchedRule.label } : {})
                    }
                },
                resolution
            };
        }

        if (action === 'reject') {
            return {
                requestUpdates: {
                    status: 'rejected',
                    current_step_id: null,
                    current_step_order: null,
                    completed_at: nowIso,
                    updated_at: nowIso
                },
                logEntry: {
                    ...baseLog,
                    step_id: currentStep.id,
                    step_name: currentStep.name,
                    action: 'reject',
                    metadata: {}
                }
            };
        }

        if (action === 'return') {
            return {
                requestUpdates: {
                    status: 'returned',
                    current_step_id: null,
                    current_step_order: null,
                    completed_at: null,
                    updated_at: nowIso
                },
                logEntry: {
                    ...baseLog,
                    step_id: currentStep.id,
                    step_name: currentStep.name,
                    action: 'return',
                    metadata: {}
                }
            };
        }

        throw new Error(`Thao tác không hợp lệ: "${String(action)}".`);
    }
}
