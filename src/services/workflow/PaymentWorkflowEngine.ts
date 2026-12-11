import type {
    ApplyActionResult,
    ApprovalWorkflow,
    BranchRule,
    GraphSimulationResult,
    GraphValidationIssue,
    GraphValidationResult,
    NextStepResolution,
    PaymentRequest,
    WorkflowAction,
    WorkflowActor,
    WorkflowEdge,
    WorkflowGraph,
    WorkflowNode,
    WorkflowStep
} from '@/types/paymentWorkflow';

export type RequestConditionContext = Pick<PaymentRequest, 'amount' | 'payment_type'>;

const APPROVAL_NODE_TYPES = new Set(['approval', 'parallel']);

export class PaymentWorkflowEngine {
    /**
     * Checks whether a workflow has a non-empty visual node graph.
     */
    static hasGraph(workflow: ApprovalWorkflow | null | undefined): boolean {
        return Boolean(
            workflow?.graph &&
            Array.isArray(workflow.graph.nodes) &&
            workflow.graph.nodes.length > 0
        );
    }

    /**
     * Converts a graph approval/parallel node into a WorkflowStep representation.
     */
    static nodeToStep(node: WorkflowNode, order: number): WorkflowStep {
        return {
            id: node.id,
            name: node.label,
            order,
            approverType: node.data?.approverType || 'role',
            approverValue: node.data?.approverValue || 'staff',
            description: node.data?.description,
            slaHours: node.data?.slaHours,
            autoSkipIfRequester: Boolean(node.data?.autoSkipIfRequester),
            branches: []
        };
    }

    /**
     * Picks the outgoing edge to follow from a graph node given the request context.
     */
    private static pickOutgoingEdge(
        node: WorkflowNode,
        edges: WorkflowEdge[],
        request: RequestConditionContext
    ): { edge: WorkflowEdge | null; matchedRule?: BranchRule } {
        const outgoing = edges.filter(e => e.source === node.id);
        if (outgoing.length === 0) {
            return { edge: null };
        }

        if (node.type === 'condition') {
            const rule = node.data?.conditionRule;
            const matched = rule ? this.evaluateCondition(rule, request) : false;
            const targetHandle = matched ? 'true' : 'false';
            const edge =
                outgoing.find(e => e.sourceHandle === targetHandle) ||
                outgoing.find(e => e.sourceHandle === 'default' || !e.sourceHandle) ||
                null;
            return { edge, matchedRule: matched ? rule : undefined };
        }

        const edge =
            outgoing.find(e => e.sourceHandle === 'approve') ||
            outgoing.find(e => e.sourceHandle === 'default' || !e.sourceHandle) ||
            outgoing.find(e => e.sourceHandle !== 'reject') ||
            null;
        return { edge };
    }

    /**
     * Returns workflow steps sorted by execution order (from graph if present, otherwise `workflow.steps`).
     */
    static getOrderedSteps(workflow: ApprovalWorkflow): WorkflowStep[] {
        if (!workflow) {
            return [];
        }

        if (this.hasGraph(workflow) && workflow.graph) {
            const { nodes, edges } = workflow.graph;
            const nodeMap = new Map(nodes.map(n => [n.id, n]));
            const startNode = nodes.find(n => n.type === 'start');
            const orderedApprovalNodes: WorkflowNode[] = [];
            const visited = new Set<string>();

            if (startNode) {
                const queue: string[] = [startNode.id];
                while (queue.length > 0) {
                    const currentId = queue.shift()!;
                    if (visited.has(currentId)) continue;
                    visited.add(currentId);

                    const node = nodeMap.get(currentId);
                    if (!node) continue;

                    if (APPROVAL_NODE_TYPES.has(node.type)) {
                        orderedApprovalNodes.push(node);
                    }

                    const outgoing = edges.filter(e => e.source === currentId);
                    for (const edge of outgoing) {
                        if (!visited.has(edge.target)) {
                            queue.push(edge.target);
                        }
                    }
                }
            }

            // Include any unvisited approval/parallel nodes sorted by position.x
            const remaining = nodes
                .filter(n => APPROVAL_NODE_TYPES.has(n.type) && !visited.has(n.id))
                .sort((a, b) => a.position.x - b.position.x);

            return [...orderedApprovalNodes, ...remaining].map((node, index) =>
                this.nodeToStep(node, index + 1)
            );
        }

        if (!Array.isArray(workflow.steps)) {
            return [];
        }
        return [...workflow.steps].sort((a, b) => a.order - b.order);
    }

    /**
     * Validates a visual workflow graph for structural correctness and completeness.
     */
    static validateWorkflowGraph(graph: WorkflowGraph): GraphValidationResult {
        const issues: GraphValidationIssue[] = [];
        const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
        const edges = Array.isArray(graph?.edges) ? graph.edges : [];
        const nodeMap = new Map(nodes.map(n => [n.id, n]));

        const startNodes = nodes.filter(n => n.type === 'start');
        if (startNodes.length === 0) {
            issues.push({
                message: 'Quy trình phải có ít nhất 1 node "Bắt đầu (Start)".',
                severity: 'error'
            });
        } else if (startNodes.length > 1) {
            for (const extra of startNodes.slice(1)) {
                issues.push({
                    nodeId: extra.id,
                    message: `Chỉ được phép có 1 node "Bắt đầu", phát hiện dư "${extra.label}".`,
                    severity: 'error'
                });
            }
        }

        const endApprovedNodes = nodes.filter(n => n.type === 'end_approved');
        if (endApprovedNodes.length === 0) {
            issues.push({
                message: 'Quy trình phải có ít nhất 1 node "Kết thúc - Đã duyệt".',
                severity: 'error'
            });
        }

        // Reachability check from start node
        if (startNodes.length >= 1) {
            const reachable = new Set<string>();
            const queue: string[] = [startNodes[0]!.id];
            while (queue.length > 0) {
                const currentId = queue.shift()!;
                if (reachable.has(currentId)) continue;
                reachable.add(currentId);

                for (const edge of edges) {
                    if (edge.source === currentId && nodeMap.has(edge.target) && !reachable.has(edge.target)) {
                        queue.push(edge.target);
                    }
                }
            }

            for (const node of nodes) {
                if (!reachable.has(node.id)) {
                    issues.push({
                        nodeId: node.id,
                        message: `Node "${node.label}" chưa được kết nối từ điểm Bắt đầu (node cô lập).`,
                        severity: 'error'
                    });
                }
            }
        }

        // Per-node configuration checks
        for (const node of nodes) {
            if (node.type === 'condition') {
                const outgoing = edges.filter(e => e.source === node.id);
                const hasTrue = outgoing.some(e => e.sourceHandle === 'true');
                const hasFalse = outgoing.some(e => e.sourceHandle === 'false');
                if (!hasTrue || !hasFalse) {
                    issues.push({
                        nodeId: node.id,
                        message: `Node điều kiện "${node.label}" phải có đủ cả 2 nhánh Đúng (true) và Sai (false).`,
                        severity: 'error'
                    });
                }
                if (!node.data?.conditionRule) {
                    issues.push({
                        nodeId: node.id,
                        message: `Node điều kiện "${node.label}" chưa cấu hình biểu thức điều kiện.`,
                        severity: 'warning'
                    });
                }
            }

            if (node.type === 'approval' || node.type === 'parallel') {
                if (!node.data?.approverValue || !String(node.data.approverValue).trim()) {
                    issues.push({
                        nodeId: node.id,
                        message: `Bước duyệt "${node.label}" chưa chọn người duyệt hoặc vai trò.`,
                        severity: 'error'
                    });
                }
            }

            if (node.type === 'sla_escalation' && (!node.data?.slaHours || node.data.slaHours <= 0)) {
                issues.push({
                    nodeId: node.id,
                    message: `Node SLA "${node.label}" nên cấu hình số giờ SLA lớn hơn 0.`,
                    severity: 'warning'
                });
            }
        }

        return {
            valid: issues.every(issue => issue.severity !== 'error'),
            errors: issues
        };
    }

    /**
     * Simulates execution of a visual workflow graph for a given payment request context.
     */
    static simulateWorkflowGraph(
        graph: WorkflowGraph,
        request: RequestConditionContext
    ): GraphSimulationResult {
        const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
        const edges = Array.isArray(graph?.edges) ? graph.edges : [];
        const nodeMap = new Map(nodes.map(n => [n.id, n]));

        const startNode = nodes.find(n => n.type === 'start');
        if (!startNode) {
            return {
                visitedNodeIds: [],
                visitedEdgeIds: [],
                outcome: 'incomplete',
                steps: []
            };
        }

        const visitedNodeIds: string[] = [];
        const visitedEdgeIds: string[] = [];
        const steps: string[] = [];
        const visitedSet = new Set<string>();

        let current: WorkflowNode | undefined = startNode;
        let safety = 0;

        while (current && !visitedSet.has(current.id) && safety < nodes.length + 2) {
            visitedSet.add(current.id);
            visitedNodeIds.push(current.id);
            safety++;

            if (APPROVAL_NODE_TYPES.has(current.type)) {
                steps.push(current.label);
            }

            if (current.type === 'end_approved') {
                return { visitedNodeIds, visitedEdgeIds, outcome: 'approved', steps };
            }

            if (current.type === 'end_rejected') {
                return { visitedNodeIds, visitedEdgeIds, outcome: 'rejected', steps };
            }

            const { edge } = this.pickOutgoingEdge(current, edges, request);
            if (!edge) {
                return { visitedNodeIds, visitedEdgeIds, outcome: 'incomplete', steps };
            }

            const nextNode = nodeMap.get(edge.target);
            if (!nextNode || visitedSet.has(nextNode.id)) {
                return { visitedNodeIds, visitedEdgeIds, outcome: 'incomplete', steps };
            }

            visitedEdgeIds.push(edge.id);
            current = nextNode;
        }

        return { visitedNodeIds, visitedEdgeIds, outcome: 'incomplete', steps };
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
     * Uses `workflow.graph` when present, otherwise falls back to `workflow.steps`.
     */
    static resolveNextStep(
        workflow: ApprovalWorkflow,
        currentStepId: string | null,
        request: RequestConditionContext
    ): NextStepResolution {
        if (this.hasGraph(workflow) && workflow.graph) {
            return this.resolveNextStepFromGraph(workflow, workflow.graph, currentStepId, request);
        }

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

    private static resolveNextStepFromGraph(
        workflow: ApprovalWorkflow,
        graph: WorkflowGraph,
        currentStepId: string | null,
        request: RequestConditionContext
    ): NextStepResolution {
        const nodes = graph.nodes;
        const edges = graph.edges;
        const nodeMap = new Map(nodes.map(n => [n.id, n]));
        const orderedSteps = this.getOrderedSteps(workflow);
        const orderLookup = new Map(orderedSteps.map(s => [s.id, s.order]));

        const originNode = currentStepId
            ? nodeMap.get(currentStepId)
            : nodes.find(n => n.type === 'start');

        if (!originNode) {
            return { outcome: 'approved', nextStep: null };
        }

        const visited = new Set<string>([originNode.id]);
        const firstHop = this.pickOutgoingEdge(originNode, edges, request);
        let lastMatchedRule = firstHop.matchedRule;
        let cursor = firstHop.edge ? nodeMap.get(firstHop.edge.target) : undefined;
        let safety = 0;

        while (cursor && !visited.has(cursor.id) && safety < nodes.length + 2) {
            visited.add(cursor.id);
            safety++;

            if (APPROVAL_NODE_TYPES.has(cursor.type)) {
                const order = orderLookup.get(cursor.id) ?? 1;
                return {
                    outcome: 'next_step',
                    nextStep: this.nodeToStep(cursor, order),
                    matchedRule: lastMatchedRule
                };
            }

            if (cursor.type === 'end_approved') {
                return { outcome: 'approved', nextStep: null, matchedRule: lastMatchedRule };
            }

            if (cursor.type === 'end_rejected') {
                return { outcome: 'rejected', nextStep: null, matchedRule: lastMatchedRule };
            }

            const hop = this.pickOutgoingEdge(cursor, edges, request);
            if (hop.matchedRule) {
                lastMatchedRule = hop.matchedRule;
            }
            if (!hop.edge) {
                break;
            }
            cursor = nodeMap.get(hop.edge.target);
        }

        return { outcome: 'approved', nextStep: null, matchedRule: lastMatchedRule };
    }

    /**
     * Computes the ordered list of approval steps that will execute for a given request.
     * Guards against cyclic branch configurations.
     */
    static getWorkflowPathPreview(
        workflow: ApprovalWorkflow,
        request: RequestConditionContext
    ): WorkflowStep[] {
        if (this.hasGraph(workflow) && workflow.graph) {
            const sim = this.simulateWorkflowGraph(workflow.graph, request);
            const nodeMap = new Map(workflow.graph.nodes.map(n => [n.id, n]));
            const orderedSteps = this.getOrderedSteps(workflow);
            const orderLookup = new Map(orderedSteps.map(s => [s.id, s.order]));

            const path: WorkflowStep[] = [];
            for (const nodeId of sim.visitedNodeIds) {
                const node = nodeMap.get(nodeId);
                if (node && APPROVAL_NODE_TYPES.has(node.type)) {
                    path.push(this.nodeToStep(node, orderLookup.get(node.id) ?? path.length + 1));
                }
            }
            return path;
        }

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
     * Resolves past any steps that have `autoSkipIfRequester` enabled and match the requester.
     */
    private static skipSelfApprovalSteps(
        workflow: ApprovalWorkflow,
        initialResolution: NextStepResolution,
        request: PaymentRequest,
        actor: WorkflowActor
    ): { resolution: NextStepResolution; skippedSteps: WorkflowStep[] } {
        let resolution = initialResolution;
        const skippedSteps: WorkflowStep[] = [];
        const visited = new Set<string>();

        while (
            resolution.outcome === 'next_step' &&
            resolution.nextStep &&
            !visited.has(resolution.nextStep.id)
        ) {
            const step = resolution.nextStep;
            visited.add(step.id);

            const isRequesterSameActor = Boolean(
                actor.username &&
                request.requester_username &&
                actor.username.trim().toLowerCase() === request.requester_username.trim().toLowerCase()
            );

            const requesterMatchesStep =
                (step.approverType === 'user' &&
                    Boolean(request.requester_username) &&
                    step.approverValue.trim().toLowerCase() === request.requester_username.trim().toLowerCase()) ||
                (isRequesterSameActor && this.canUserApproveStep(step, actor));

            if (step.autoSkipIfRequester && requesterMatchesStep) {
                skippedSteps.push(step);
                resolution = this.resolveNextStep(workflow, step.id, request);
                continue;
            }

            break;
        }

        return { resolution, skippedSteps };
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

            const initialResolution = this.resolveNextStep(workflow, null, request);
            const { resolution, skippedSteps } = this.skipSelfApprovalSteps(
                workflow,
                initialResolution,
                request,
                actor
            );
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
                        metadata: {
                            nextStepId: nextStep.id,
                            nextStepName: nextStep.name,
                            ...(skippedSteps.length > 0 ? { skippedStepIds: skippedSteps.map(s => s.id) } : {})
                        }
                    },
                    resolution
                };
            }

            const finalStatus = resolution.outcome === 'rejected' ? 'rejected' : 'approved';
            return {
                requestUpdates: {
                    workflow_id: workflow.id,
                    status: finalStatus,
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
                    metadata: {
                        outcome: finalStatus,
                        ...(skippedSteps.length > 0 ? { skippedStepIds: skippedSteps.map(s => s.id) } : {})
                    }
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
            const initialResolution = this.resolveNextStep(workflow, currentStep.id, request);
            const { resolution, skippedSteps } = this.skipSelfApprovalSteps(
                workflow,
                initialResolution,
                request,
                actor
            );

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
                            ...(skippedSteps.length > 0 ? { skippedStepIds: skippedSteps.map(s => s.id) } : {}),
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
                            ...(skippedSteps.length > 0 ? { skippedStepIds: skippedSteps.map(s => s.id) } : {}),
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
                        ...(skippedSteps.length > 0 ? { skippedStepIds: skippedSteps.map(s => s.id) } : {}),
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
