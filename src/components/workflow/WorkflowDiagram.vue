<script setup lang="ts">
import { computed, ref } from 'vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import type {
    ApprovalWorkflow,
    PaymentRequest,
    PaymentRequestStatus,
    WorkflowEdge,
    WorkflowEdgeHandle,
    WorkflowNode,
    WorkflowNodeType,
    WorkflowStep
} from '@/types/paymentWorkflow';

const props = withDefaults(
    defineProps<{
        workflow: ApprovalWorkflow | null | undefined;
        currentStepId?: string | null;
        status?: PaymentRequestStatus | null;
        request?: Pick<PaymentRequest, 'amount' | 'payment_type'> | null;
        compact?: boolean;
    }>(),
    {
        currentStepId: null,
        status: null,
        request: null,
        compact: false
    }
);

const emit = defineEmits<{
    (e: 'select-step', step: WorkflowStep): void;
    (e: 'select-node', node: WorkflowNode): void;
}>();

const NODE_WIDTH = 216;
const NODE_HEIGHT = 86;

const ROLE_LABELS: Record<string, string> = {
    admin: 'Quản trị viên',
    staff: 'Nhân viên VP',
    operator: 'Vận hành',
    viewer: 'Giám sát'
};

const NODE_TYPE_META: Record<
    WorkflowNodeType,
    { icon: string; badge: string; accent: string; bg: string; border: string }
> = {
    start: {
        icon: 'play_circle',
        badge: 'Bắt đầu',
        accent: 'text-primary',
        bg: 'bg-primary/5',
        border: 'border-primary/30'
    },
    approval: {
        icon: 'verified_user',
        badge: 'Phê duyệt',
        accent: 'text-primary',
        bg: 'bg-white',
        border: 'border-soft-pink'
    },
    parallel: {
        icon: 'groups',
        badge: 'Song song',
        accent: 'text-indigo-600',
        bg: 'bg-indigo-50/40',
        border: 'border-indigo-200'
    },
    condition: {
        icon: 'call_split',
        badge: 'Điều kiện',
        accent: 'text-amber-600',
        bg: 'bg-amber-50/50',
        border: 'border-amber-200'
    },
    sla_escalation: {
        icon: 'notification_important',
        badge: 'SLA',
        accent: 'text-orange-600',
        bg: 'bg-orange-50/50',
        border: 'border-orange-200'
    },
    notification: {
        icon: 'notifications_active',
        badge: 'Thông báo',
        accent: 'text-sky-600',
        bg: 'bg-sky-50/50',
        border: 'border-sky-200'
    },
    end_approved: {
        icon: 'check_circle',
        badge: 'Đã duyệt',
        accent: 'text-teal-600',
        bg: 'bg-teal-50/70',
        border: 'border-teal-300'
    },
    end_rejected: {
        icon: 'cancel',
        badge: 'Từ chối',
        accent: 'text-rose-600',
        bg: 'bg-rose-50/70',
        border: 'border-rose-300'
    }
};

const zoom = ref(1);

const hasGraph = computed(() => Boolean(props.workflow?.graph?.nodes && props.workflow.graph.nodes.length > 0));

const graphNodes = computed<WorkflowNode[]>(() => props.workflow?.graph?.nodes ?? []);
const graphEdges = computed<WorkflowEdge[]>(() => props.workflow?.graph?.edges ?? []);

const simulation = computed(() => {
    if (!hasGraph.value || !props.workflow?.graph || !props.request) return null;
    return PaymentWorkflowEngine.simulateWorkflowGraph(props.workflow.graph, props.request);
});

const visitedNodeSet = computed(() => new Set(simulation.value?.visitedNodeIds ?? []));
const visitedEdgeSet = computed(() => new Set(simulation.value?.visitedEdgeIds ?? []));

const canvasBounds = computed(() => {
    if (graphNodes.value.length === 0) {
        return { minX: 0, minY: 0, width: 800, height: 320 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const n of graphNodes.value) {
        minX = Math.min(minX, n.position.x);
        minY = Math.min(minY, n.position.y);
        maxX = Math.max(maxX, n.position.x + NODE_WIDTH);
        maxY = Math.max(maxY, n.position.y + NODE_HEIGHT);
    }

    const padX = 48;
    const padY = 40;
    return {
        minX: minX - padX,
        minY: minY - padY,
        width: Math.max(680, maxX - minX + padX * 2),
        height: Math.max(260, maxY - minY + padY * 2)
    };
});

function getNodeLocalPos(node: WorkflowNode) {
    return {
        x: node.position.x - canvasBounds.value.minX,
        y: node.position.y - canvasBounds.value.minY
    };
}

function getSourcePortOffset(node: WorkflowNode, handle?: WorkflowEdgeHandle): { dx: number; dy: number } {
    if (
        (node.type === 'approval' || node.type === 'parallel') &&
        (handle === 'approve' || handle === 'reject')
    ) {
        return {
            dx: NODE_WIDTH,
            dy: handle === 'approve' ? NODE_HEIGHT * 0.34 : NODE_HEIGHT * 0.72
        };
    }
    if (node.type === 'condition' && (handle === 'true' || handle === 'false')) {
        return {
            dx: NODE_WIDTH,
            dy: handle === 'true' ? NODE_HEIGHT * 0.34 : NODE_HEIGHT * 0.72
        };
    }
    return { dx: NODE_WIDTH, dy: NODE_HEIGHT / 2 };
}

function getEdgeColor(edge: WorkflowEdge): string {
    if (edge.color) return edge.color;
    switch (edge.sourceHandle) {
        case 'approve':
            return '#0d9488';
        case 'reject':
            return '#e11d48';
        case 'true':
            return '#059669';
        case 'false':
            return '#d97706';
        default:
            return '#4a78c2';
    }
}

function getEdgePathData(edge: WorkflowEdge) {
    const src = graphNodes.value.find(n => n.id === edge.source);
    const tgt = graphNodes.value.find(n => n.id === edge.target);
    if (!src || !tgt) return null;

    const srcPos = getNodeLocalPos(src);
    const tgtPos = getNodeLocalPos(tgt);
    const port = getSourcePortOffset(src, edge.sourceHandle);

    const x1 = srcPos.x + port.dx;
    const y1 = srcPos.y + port.dy;
    const x2 = tgtPos.x;
    const y2 = tgtPos.y + NODE_HEIGHT / 2;

    const dx = Math.max(50, Math.abs(x2 - x1) * 0.45);
    const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;

    return {
        path,
        midX,
        midY,
        color: getEdgeColor(edge),
        isVisited: visitedEdgeSet.value.has(edge.id)
    };
}

function getNodeVisualState(node: WorkflowNode): 'active' | 'completed' | 'rejected' | 'returned' | 'visited' | 'idle' {
    if (props.status === 'pending' && props.currentStepId === node.id) return 'active';
    if (props.status === 'rejected' && props.currentStepId === node.id) return 'rejected';
    if (props.status === 'returned' && props.currentStepId === node.id) return 'returned';

    if (props.status === 'approved' && node.type === 'end_approved') return 'completed';
    if (props.status === 'rejected' && node.type === 'end_rejected') return 'rejected';

    if (visitedNodeSet.value.has(node.id)) {
        if (props.status === 'approved') return 'completed';
        return 'visited';
    }
    return 'idle';
}

function getNodeCardClasses(node: WorkflowNode): string {
    const state = getNodeVisualState(node);
    const meta = NODE_TYPE_META[node.type] || NODE_TYPE_META.approval;
    if (state === 'active') {
        return 'bg-primary/10 border-primary ring-4 ring-primary/20 shadow-soft';
    }
    if (state === 'completed') {
        return 'bg-teal-50/90 border-teal-400 ring-2 ring-teal-200/70 shadow-sm';
    }
    if (state === 'rejected') {
        return 'bg-rose-50/90 border-rose-400 ring-2 ring-rose-200/70 shadow-sm';
    }
    if (state === 'returned') {
        return 'bg-amber-50/90 border-amber-400 ring-2 ring-amber-200/70 shadow-sm';
    }
    if (state === 'visited') {
        return 'bg-white border-primary/60 shadow-sm';
    }
    return `${meta.bg} ${meta.border} shadow-sm`;
}

function formatNodeSubtitle(node: WorkflowNode): string {
    if (node.type === 'approval' || node.type === 'parallel') {
        const val = node.data?.approverValue || 'chưa chọn';
        if (node.data?.approverType === 'role') {
            return ROLE_LABELS[val.toLowerCase()] || val;
        }
        return `@${val}`;
    }
    if (node.type === 'condition' && node.data?.conditionRule) {
        const r = node.data.conditionRule;
        if (r.label) return r.label;
        const val = r.field === 'amount' ? `${new Intl.NumberFormat('vi-VN').format(Number(r.value))}đ` : r.value;
        return `${r.field === 'amount' ? 'Số tiền' : 'Loại'} ${r.operator} ${val}`;
    }
    if (node.type === 'sla_escalation' && node.data?.slaHours) {
        return `Quá hạn ${node.data.slaHours}h`;
    }
    return node.data?.description || NODE_TYPE_META[node.type]?.badge || '';
}

function handleNodeClick(node: WorkflowNode) {
    emit('select-node', node);
    const matchingStep = props.workflow?.steps?.find(s => s.id === node.id);
    if (matchingStep) {
        emit('select-step', matchingStep);
    }
}

// Legacy fallback steps when graph is empty
const orderedFallbackSteps = computed<WorkflowStep[]>(() => {
    if (!props.workflow) return [];
    return PaymentWorkflowEngine.getOrderedSteps(props.workflow);
});
</script>

<template>
    <div
        class="bg-[#f8fafc] border border-soft-pink rounded-[2rem] overflow-hidden"
        :class="compact ? 'p-3' : 'p-4 sm:p-5'"
    >
        <!-- Header & Legend -->
        <div class="flex flex-wrap items-center justify-between gap-2.5 mb-3">
            <div class="flex items-center gap-2.5 min-w-0">
                <div class="size-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-lg">account_tree</span>
                </div>
                <div class="min-w-0">
                    <h4 class="text-sm font-display font-black text-[#1e293b] truncate">
                        {{ workflow?.name || 'Sơ đồ quy trình phê duyệt' }}
                    </h4>
                    <p class="text-xs font-semibold text-slate-500">
                        <template v-if="hasGraph">{{ graphNodes.length }} node • {{ graphEdges.length }} kết nối</template>
                        <template v-else>{{ orderedFallbackSteps.length }} bước xử lý</template>
                        <span v-if="request">
                            • Mô phỏng: {{ new Intl.NumberFormat('vi-VN').format(Number(request.amount || 0)) }}đ
                        </span>
                    </p>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-primary/10 text-primary border border-primary/20">
                    <span class="size-2 rounded-full bg-primary"></span>
                    Đang xử lý
                </span>
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-teal-50 text-teal-600 border border-teal-200">
                    <span class="size-2 rounded-full bg-teal-600"></span>
                    Hoàn tất
                </span>
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-rose-50 text-rose-600 border border-rose-200">
                    <span class="size-2 rounded-full bg-rose-600"></span>
                    Từ chối
                </span>

                <div v-if="hasGraph" class="flex items-center gap-1 ml-1 bg-white border border-slate-200 rounded-xl p-0.5">
                    <button
                        type="button"
                        @click="zoom = Math.max(0.55, Number((zoom - 0.1).toFixed(2)))"
                        class="size-6 rounded-lg hover:bg-[#f1f5f9] flex items-center justify-center text-slate-600"
                        title="Thu nhỏ"
                    >
                        <span class="material-symbols-outlined text-sm">remove</span>
                    </button>
                    <span class="px-1.5 text-xs font-bold text-slate-600">{{ Math.round(zoom * 100) }}%</span>
                    <button
                        type="button"
                        @click="zoom = Math.min(1.3, Number((zoom + 0.1).toFixed(2)))"
                        class="size-6 rounded-lg hover:bg-[#f1f5f9] flex items-center justify-center text-slate-600"
                        title="Phóng to"
                    >
                        <span class="material-symbols-outlined text-sm">add</span>
                    </button>
                </div>
            </div>
        </div>

        <!-- Empty State -->
        <div
            v-if="!workflow || (!hasGraph && orderedFallbackSteps.length === 0)"
            class="flex flex-col items-center justify-center py-8 text-center bg-white rounded-2xl border border-dashed border-slate-200"
        >
            <span class="material-symbols-outlined text-3xl text-slate-300 mb-2">schema</span>
            <p class="text-sm font-bold text-slate-500">Chưa có sơ đồ quy trình</p>
        </div>

        <!-- Node-Based Graph View -->
        <div
            v-else-if="hasGraph"
            class="relative bg-white rounded-2xl border border-soft-pink overflow-auto scrollbar-none"
            :style="{
                maxHeight: compact ? '310px' : '420px',
                backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
                backgroundSize: '20px 20px'
            }"
        >
            <div
                class="relative origin-top-left transition-transform duration-150"
                :style="{
                    width: `${canvasBounds.width}px`,
                    height: `${canvasBounds.height}px`,
                    transform: `scale(${zoom})`
                }"
            >
                <!-- SVG Edges Layer -->
                <svg
                    class="absolute inset-0 pointer-events-none"
                    :width="canvasBounds.width"
                    :height="canvasBounds.height"
                >
                    <defs>
                        <marker
                            id="wf-arrow-primary"
                            markerWidth="8"
                            markerHeight="8"
                            refX="7"
                            refY="4"
                            orient="auto"
                        >
                            <path d="M 0 1 L 7 4 L 0 7 z" fill="#4a78c2" />
                        </marker>
                        <marker
                            id="wf-arrow-teal"
                            markerWidth="8"
                            markerHeight="8"
                            refX="7"
                            refY="4"
                            orient="auto"
                        >
                            <path d="M 0 1 L 7 4 L 0 7 z" fill="#0d9488" />
                        </marker>
                        <marker
                            id="wf-arrow-rose"
                            markerWidth="8"
                            markerHeight="8"
                            refX="7"
                            refY="4"
                            orient="auto"
                        >
                            <path d="M 0 1 L 7 4 L 0 7 z" fill="#e11d48" />
                        </marker>
                        <marker
                            id="wf-arrow-emerald"
                            markerWidth="8"
                            markerHeight="8"
                            refX="7"
                            refY="4"
                            orient="auto"
                        >
                            <path d="M 0 1 L 7 4 L 0 7 z" fill="#059669" />
                        </marker>
                        <marker
                            id="wf-arrow-amber"
                            markerWidth="8"
                            markerHeight="8"
                            refX="7"
                            refY="4"
                            orient="auto"
                        >
                            <path d="M 0 1 L 7 4 L 0 7 z" fill="#d97706" />
                        </marker>
                    </defs>

                    <g v-for="edge in graphEdges" :key="edge.id">
                        <template v-if="getEdgePathData(edge)">
                            <path
                                :d="getEdgePathData(edge)!.path"
                                fill="none"
                                :stroke="getEdgePathData(edge)!.color"
                                :stroke-width="getEdgePathData(edge)!.isVisited ? 3 : 2"
                                :stroke-opacity="
                                    simulation
                                        ? getEdgePathData(edge)!.isVisited
                                            ? 1
                                            : 0.25
                                        : 0.75
                                "
                                :stroke-dasharray="edge.sourceHandle === 'reject' ? '5 4' : undefined"
                                :marker-end="
                                    edge.sourceHandle === 'approve'
                                        ? 'url(#wf-arrow-teal)'
                                        : edge.sourceHandle === 'reject'
                                          ? 'url(#wf-arrow-rose)'
                                          : edge.sourceHandle === 'true'
                                            ? 'url(#wf-arrow-emerald)'
                                            : edge.sourceHandle === 'false'
                                              ? 'url(#wf-arrow-amber)'
                                              : 'url(#wf-arrow-primary)'
                                "
                            />
                        </template>
                    </g>
                </svg>

                <!-- Edge Labels -->
                <template v-for="edge in graphEdges" :key="`lbl-${edge.id}`">
                    <div
                        v-if="edge.label && getEdgePathData(edge)"
                        class="absolute -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-lg text-xs font-bold bg-white border shadow-sm pointer-events-none whitespace-nowrap"
                        :style="{
                            left: `${getEdgePathData(edge)!.midX}px`,
                            top: `${getEdgePathData(edge)!.midY}px`,
                            color: getEdgePathData(edge)!.color,
                            borderColor: `${getEdgePathData(edge)!.color}40`,
                            opacity: simulation && !getEdgePathData(edge)!.isVisited ? 0.45 : 1
                        }"
                    >
                        {{ edge.label }}
                    </div>
                </template>

                <!-- Nodes Layer -->
                <div
                    v-for="node in graphNodes"
                    :key="node.id"
                    @click="handleNodeClick(node)"
                    class="absolute rounded-2xl border-2 p-3 cursor-pointer transition-all flex flex-col justify-between"
                    :class="getNodeCardClasses(node)"
                    :style="{
                        left: `${getNodeLocalPos(node).x}px`,
                        top: `${getNodeLocalPos(node).y}px`,
                        width: `${NODE_WIDTH}px`,
                        height: `${NODE_HEIGHT}px`,
                        opacity:
                            simulation &&
                            !visitedNodeSet.has(node.id) &&
                            getNodeVisualState(node) === 'idle'
                                ? 0.55
                                : 1
                    }"
                >
                    <div class="flex items-center justify-between gap-1.5">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span
                                class="material-symbols-outlined text-base shrink-0"
                                :class="NODE_TYPE_META[node.type]?.accent || 'text-primary'"
                            >
                                {{ NODE_TYPE_META[node.type]?.icon || 'circle' }}
                            </span>
                            <span class="text-xs font-bold text-slate-500 truncate">
                                {{ NODE_TYPE_META[node.type]?.badge }}
                            </span>
                        </div>

                        <span
                            v-if="getNodeVisualState(node) === 'active'"
                            class="px-2 py-0.5 rounded-full bg-primary text-white text-xs font-bold shrink-0"
                        >
                            Đang duyệt
                        </span>
                        <span
                            v-else-if="node.data?.slaHours"
                            class="text-xs font-semibold text-slate-400 shrink-0"
                        >
                            {{ node.data.slaHours }}h
                        </span>
                    </div>

                    <div class="min-w-0">
                        <div class="text-xs font-display font-black text-[#1e293b] truncate">
                            {{ node.label }}
                        </div>
                        <div class="text-xs font-semibold text-slate-500 truncate">
                            {{ formatNodeSubtitle(node) }}
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Legacy Fallback Linear View (when graph is empty) -->
        <div v-else class="flex flex-wrap items-center gap-3">
            <div
                v-for="(step, idx) in orderedFallbackSteps"
                :key="step.id"
                @click="emit('select-step', step)"
                class="rounded-2xl border-2 bg-white border-soft-pink p-3.5 min-w-[200px] cursor-pointer"
                :class="currentStepId === step.id ? 'border-primary bg-primary/5' : ''"
            >
                <div class="text-xs font-bold text-primary">Bước {{ idx + 1 }}</div>
                <div class="text-sm font-display font-black text-[#1e293b]">{{ step.name }}</div>
                <div class="text-xs font-semibold text-slate-500 mt-1">
                    {{ step.approverType === 'role' ? ROLE_LABELS[step.approverValue] || step.approverValue : `@${step.approverValue}` }}
                </div>
            </div>
        </div>
    </div>
</template>
