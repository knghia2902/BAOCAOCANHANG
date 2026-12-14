<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import { PaymentWorkflowService } from '@/services/workflow/PaymentWorkflowService';
import { authStore } from '@/stores/auth';
import { supabase } from '@/supabase';
import type {
    ApprovalWorkflow,
    BranchField,
    BranchOperator,
    GraphSimulationResult,
    GraphValidationIssue,
    WorkflowEdge,
    WorkflowEdgeHandle,
    WorkflowGraph,
    WorkflowNode,
    WorkflowNodeType,
    WorkflowStep
} from '@/types/paymentWorkflow';

const props = withDefaults(
    defineProps<{
        workflows?: ApprovalWorkflow[];
        loading?: boolean;
    }>(),
    {
        workflows: undefined,
        loading: false
    }
);

const emit = defineEmits<{
    (e: 'saved', workflow: ApprovalWorkflow): void;
    (e: 'deleted', id: string): void;
    (e: 'default-changed', id: string): void;
    (e: 'refresh'): void;
}>();

const NODE_WIDTH = 228;
const NODE_HEIGHT = 96;

interface PaletteItem {
    type: WorkflowNodeType;
    title: string;
    desc: string;
    icon: string;
    accent: string;
    bg: string;
    border: string;
}

const PALETTE_ITEMS: PaletteItem[] = [
    {
        type: 'start',
        title: 'Bắt đầu (Start)',
        desc: 'Điểm khởi tạo phiếu',
        icon: 'play_circle',
        accent: 'text-primary',
        bg: 'bg-primary/5',
        border: 'border-primary/30'
    },
    {
        type: 'approval',
        title: 'Phê duyệt 1 cấp',
        desc: 'Quản lý / Chức danh / User',
        icon: 'verified_user',
        accent: 'text-primary',
        bg: 'bg-white',
        border: 'border-soft-pink'
    },
    {
        type: 'parallel',
        title: 'Duyệt song song',
        desc: 'AND / OR / Quorum đồng thuận',
        icon: 'groups',
        accent: 'text-indigo-600',
        bg: 'bg-indigo-50/40',
        border: 'border-indigo-200'
    },
    {
        type: 'condition',
        title: 'Điều kiện rẽ nhánh',
        desc: 'Nhánh Đúng / Sai theo dữ liệu',
        icon: 'call_split',
        accent: 'text-amber-600',
        bg: 'bg-amber-50/50',
        border: 'border-amber-200'
    },
    {
        type: 'sla_escalation',
        title: 'Cảnh báo / Leo thang SLA',
        desc: 'Nhắc hạn hoặc chuyển cấp trên',
        icon: 'notification_important',
        accent: 'text-orange-600',
        bg: 'bg-orange-50/50',
        border: 'border-orange-200'
    },
    {
        type: 'notification',
        title: 'Gửi thông báo',
        desc: 'In-App / Email / Mobile Push',
        icon: 'notifications_active',
        accent: 'text-sky-600',
        bg: 'bg-sky-50/50',
        border: 'border-sky-200'
    },
    {
        type: 'end_approved',
        title: 'Kết thúc - Đã duyệt',
        desc: 'Hoàn tất & cập nhật trạng thái',
        icon: 'check_circle',
        accent: 'text-teal-600',
        bg: 'bg-teal-50/70',
        border: 'border-teal-300'
    },
    {
        type: 'end_rejected',
        title: 'Kết thúc - Từ chối',
        desc: 'Đóng phiếu ở trạng thái từ chối',
        icon: 'cancel',
        accent: 'text-rose-600',
        bg: 'bg-rose-50/70',
        border: 'border-rose-300'
    }
];

const PALETTE_MAP = Object.fromEntries(PALETTE_ITEMS.map(p => [p.type, p])) as Record<
    WorkflowNodeType,
    PaletteItem
>;

const ROLE_OPTIONS = [
    { value: 'staff', label: 'Nhân viên văn phòng (staff)' },
    { value: 'operator', label: 'Nhân viên vận hành (operator)' },
    { value: 'admin', label: 'Quản trị viên (admin)' },
    { value: 'viewer', label: 'Giám sát (viewer)' }
];

const AMOUNT_OPERATORS: { value: BranchOperator; label: string }[] = [
    { value: 'gte', label: 'Lớn hơn hoặc bằng (>=)' },
    { value: 'gt', label: 'Lớn hơn (>)' },
    { value: 'lte', label: 'Nhỏ hơn hoặc bằng (<=)' },
    { value: 'lt', label: 'Nhỏ hơn (<)' },
    { value: 'eq', label: 'Bằng (=)' },
    { value: 'neq', label: 'Khác (!=)' }
];

const TYPE_OPERATORS: { value: BranchOperator; label: string }[] = [
    { value: 'eq', label: 'Bằng (=)' },
    { value: 'neq', label: 'Khác (!=)' },
    { value: 'in', label: 'Thuộc danh sách' }
];

const PAYMENT_TYPE_OPTIONS = [
    { value: 'general', label: 'Thanh toán chung' },
    { value: 'advance', label: 'Tạm ứng' },
    { value: 'supplier', label: 'Nhà cung cấp' },
    { value: 'salary', label: 'Lương / Thưởng' },
    { value: 'expense', label: 'Chi phí vận hành' }
];

const SLA_ACTIONS = [
    { value: 'remind', label: 'Gửi nhắc nhở người duyệt' },
    { value: 'escalate_admin', label: 'Chuyển cấp trên (Admin)' },
    { value: 'auto_approve', label: 'Tự động phê duyệt' },
    { value: 'auto_reject', label: 'Tự động từ chối' }
];

const NOTIFY_CHANNEL_OPTIONS = ['In-App', 'Email', 'Mobile Push'];

// State
const internalWorkflows = ref<ApprovalWorkflow[]>([]);
const isFetching = ref(false);
const isSaving = ref(false);
const selectedWorkflowId = ref<string | null>(null);
const isCreatingNew = ref(false);
const confirmDelete = ref(false);
const feedback = ref<{ type: 'success' | 'error'; text: string } | null>(null);
const userSuggestions = ref<{ username: string; display_name?: string; role?: string }[]>([]);

// Canvas & Selection State
const canvasRef = ref<HTMLElement | null>(null);
const zoom = ref(0.95);
const pan = ref({ x: 30, y: 30 });
const isLocked = ref(false);
const selectedNodeId = ref<string | null>(null);
const selectedEdgeId = ref<string | null>(null);
const inspectorTab = ref<'properties' | 'sla' | 'validation'>('properties');
const isInspectorCollapsed = ref(true);

// Dragging node or panning canvas
const draggingNode = ref<{
    id: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
} | null>(null);

const panningCanvas = ref<{
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
} | null>(null);

// Connecting edge state
const connectingFrom = ref<{
    nodeId: string;
    handle: WorkflowEdgeHandle;
    startX: number;
    startY: number;
    startClientX: number;
    startClientY: number;
} | null>(null);
const mouseCanvasPos = ref({ x: 0, y: 0 });

// Undo / Redo history
const historyStack = ref<WorkflowGraph[]>([]);
const historyIndex = ref(-1);

// Simulator state
const showSimulator = ref(false);
const simAmount = ref<number>(50000000);
const simPaymentType = ref<string>('general');
const simulationResult = ref<GraphSimulationResult | null>(null);

// Validation issues
const validationIssues = ref<GraphValidationIssue[]>([]);

function uid(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function createStarterGraph(): WorkflowGraph {
    const startId = uid('start');
    const step1Id = uid('approval');
    const endOkId = uid('end_ok');
    const endNoId = uid('end_no');
    return {
        nodes: [
            {
                id: startId,
                type: 'start',
                label: 'Bắt đầu',
                position: { x: 80, y: 180 },
                data: { description: 'Điểm khởi tạo phiếu' }
            },
            {
                id: step1Id,
                type: 'approval',
                label: 'Kế toán kiểm tra',
                position: { x: 360, y: 180 },
                data: {
                    approverType: 'role',
                    approverValue: 'staff',
                    slaHours: 24,
                    autoSkipIfRequester: false
                }
            },
            {
                id: endOkId,
                type: 'end_approved',
                label: 'Đã duyệt',
                position: { x: 680, y: 120 },
                data: { description: 'Hoàn tất & cập nhật trạng thái' }
            },
            {
                id: endNoId,
                type: 'end_rejected',
                label: 'Từ chối',
                position: { x: 680, y: 260 },
                data: { description: 'Đóng phiếu ở trạng thái từ chối' }
            }
        ],
        edges: [
            { id: uid('edge'), source: startId, target: step1Id, sourceHandle: 'default' },
            {
                id: uid('edge'),
                source: step1Id,
                target: endOkId,
                sourceHandle: 'approve',
                label: 'Duyệt'
            },
            {
                id: uid('edge'),
                source: step1Id,
                target: endNoId,
                sourceHandle: 'reject',
                label: 'Từ chối'
            }
        ]
    };
}

function createEmptyWorkflowDraft(): ApprovalWorkflow {
    return {
        id: '',
        name: 'Quy trình duyệt mới',
        description: '',
        module: 'payment_request',
        is_active: true,
        is_default: false,
        version: 1,
        workflow_status: 'draft',
        steps: [],
        graph: createStarterGraph()
    };
}

const draft = ref<ApprovalWorkflow>(createEmptyWorkflowDraft());

const workflowList = computed<ApprovalWorkflow[]>(() => {
    return props.workflows !== undefined ? props.workflows : internalWorkflows.value;
});

const activeGraph = computed<WorkflowGraph>(() => {
    if (!draft.value.graph) {
        draft.value.graph = { nodes: [], edges: [] };
    }
    return draft.value.graph;
});

const selectedNode = computed<WorkflowNode | null>(() => {
    if (!selectedNodeId.value) return null;
    return activeGraph.value.nodes.find(n => n.id === selectedNodeId.value) || null;
});

const canUndo = computed(() => historyIndex.value > 0);
const canRedo = computed(() => historyIndex.value < historyStack.value.length - 1);

const simVisitedNodes = computed(() => new Set(simulationResult.value?.visitedNodeIds ?? []));
const simVisitedEdges = computed(() => new Set(simulationResult.value?.visitedEdgeIds ?? []));

function cloneGraph(g: WorkflowGraph): WorkflowGraph {
    return JSON.parse(JSON.stringify({ nodes: g.nodes || [], edges: g.edges || [] }));
}

function resetHistory(g: WorkflowGraph) {
    historyStack.value = [cloneGraph(g)];
    historyIndex.value = 0;
}

function pushHistory() {
    const snap = cloneGraph(activeGraph.value);
    historyStack.value = historyStack.value.slice(0, historyIndex.value + 1);
    historyStack.value.push(snap);
    if (historyStack.value.length > 35) {
        historyStack.value.shift();
    }
    historyIndex.value = historyStack.value.length - 1;
}

function undo() {
    if (!canUndo.value) return;
    historyIndex.value--;
    draft.value.graph = cloneGraph(historyStack.value[historyIndex.value]!);
    selectedNodeId.value = null;
    selectedEdgeId.value = null;
}

function redo() {
    if (!canRedo.value) return;
    historyIndex.value++;
    draft.value.graph = cloneGraph(historyStack.value[historyIndex.value]!);
    selectedNodeId.value = null;
    selectedEdgeId.value = null;
}

function convertStepsToGraph(steps: WorkflowStep[]): WorkflowGraph {
    const sorted = [...(steps || [])].sort((a, b) => a.order - b.order);
    const nodes: WorkflowNode[] = [
        {
            id: 'node_start',
            type: 'start',
            label: 'Bắt đầu',
            position: { x: 80, y: 180 },
            data: { description: 'Khởi tạo đề nghị' }
        }
    ];
    const edges: WorkflowEdge[] = [];
    let prevId = 'node_start';

    sorted.forEach((step, idx) => {
        nodes.push({
            id: step.id,
            type: 'approval',
            label: step.name,
            position: { x: 340 + idx * 270, y: 180 },
            data: {
                approverType: step.approverType,
                approverValue: step.approverValue,
                slaHours: step.slaHours,
                autoSkipIfRequester: step.autoSkipIfRequester,
                description: step.description
            }
        });
        edges.push({
            id: uid('edge'),
            source: prevId,
            target: step.id,
            sourceHandle: prevId === 'node_start' ? 'default' : 'approve',
            label: prevId === 'node_start' ? undefined : 'Duyệt'
        });
        prevId = step.id;
    });

    const endOkId = 'node_end_approved';
    const endNoId = 'node_end_rejected';
    nodes.push({
        id: endOkId,
        type: 'end_approved',
        label: 'Đã duyệt',
        position: { x: 340 + sorted.length * 270, y: 120 },
        data: { description: 'Hoàn tất duyệt' }
    });
    nodes.push({
        id: endNoId,
        type: 'end_rejected',
        label: 'Từ chối',
        position: { x: 340 + sorted.length * 270, y: 270 },
        data: { description: 'Từ chối đề nghị' }
    });
    edges.push({
        id: uid('edge'),
        source: prevId,
        target: endOkId,
        sourceHandle: prevId === 'node_start' ? 'default' : 'approve',
        label: 'Duyệt'
    });
    return { nodes, edges };
}

function selectWorkflow(w: ApprovalWorkflow) {
    isCreatingNew.value = false;
    confirmDelete.value = false;
    feedback.value = null;
    selectedWorkflowId.value = w.id;
    selectedNodeId.value = null;
    selectedEdgeId.value = null;
    simulationResult.value = null;

    const cloned: ApprovalWorkflow = JSON.parse(JSON.stringify(w));
    if (!cloned.graph || !cloned.graph.nodes || cloned.graph.nodes.length === 0) {
        cloned.graph = convertStepsToGraph(cloned.steps || []);
    }
    cloned.version = cloned.version ?? 1;
    cloned.workflow_status = cloned.workflow_status ?? 'published';
    draft.value = cloned;
    resetHistory(cloned.graph);
    runValidation(false);
    fitView();
}

function startNewWorkflow() {
    isCreatingNew.value = true;
    confirmDelete.value = false;
    feedback.value = null;
    selectedWorkflowId.value = null;
    selectedNodeId.value = null;
    selectedEdgeId.value = null;
    simulationResult.value = null;
    const empty = createEmptyWorkflowDraft();
    draft.value = empty;
    resetHistory(empty.graph!);
    runValidation(false);
    fitView();
}

async function loadWorkflows() {
    isFetching.value = true;
    try {
        const list = await PaymentWorkflowService.getWorkflows();
        internalWorkflows.value = list;
        if (!selectedWorkflowId.value && !isCreatingNew.value && list[0]) {
            selectWorkflow(list[0]);
        }
    } finally {
        isFetching.value = false;
    }
}

async function loadUserSuggestions() {
    try {
        const { data, error } = await supabase
            .from('users')
            .select('username, display_name, role')
            .eq('is_active', true)
            .order('username', { ascending: true });
        if (!error && Array.isArray(data)) {
            userSuggestions.value = data;
        }
    } catch (_) {}
}

watch(
    () => props.workflows,
    newList => {
        if (newList && newList.length > 0 && !isCreatingNew.value) {
            const current = newList.find(w => w.id === selectedWorkflowId.value) || newList[0];
            if (current) selectWorkflow(current);
        }
    },
    { immediate: true }
);

onMounted(() => {
    if (props.workflows === undefined) {
        loadWorkflows();
    }
    loadUserSuggestions();
    window.addEventListener('keydown', handleKeyDown);
});

onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeyDown);
});

function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
        connectingFrom.value = null;
    }
}

// =========================================================================
// CANVAS INTERACTION: ADD, DRAG, PAN, ZOOM, CONNECT, DELETE
// =========================================================================

function createNodeByType(type: WorkflowNodeType, x: number, y: number): WorkflowNode {
    const meta = PALETTE_MAP[type];
    const base: WorkflowNode = {
        id: uid(type),
        type,
        label: meta.title,
        position: { x: Math.round(x), y: Math.round(y) },
        data: { description: meta.desc }
    };
    if (type === 'approval') {
        base.data = {
            approverType: 'role',
            approverValue: 'staff',
            slaHours: 24,
            autoSkipIfRequester: false
        };
    } else if (type === 'parallel') {
        base.data = {
            approverType: 'role',
            approverValue: 'admin',
            parallelMode: 'AND',
            quorumCount: 2,
            slaHours: 24,
            autoSkipIfRequester: false
        };
    } else if (type === 'condition') {
        base.data = {
            conditionRule: {
                id: uid('rule'),
                field: 'amount',
                operator: 'gte',
                value: 50000000,
                targetType: 'step',
                label: 'Số tiền >= 50.000.000đ'
            }
        };
    } else if (type === 'sla_escalation') {
        base.data = { slaHours: 24, slaAction: 'remind' };
    } else if (type === 'notification') {
        base.data = { notifyChannels: ['In-App', 'Email'] };
    }
    return base;
}

function addNodeToCenter(type: WorkflowNodeType) {
    if (isLocked.value) return;
    const rect = canvasRef.value?.getBoundingClientRect();
    const centerX = rect ? (rect.width / 2 - pan.value.x) / zoom.value - NODE_WIDTH / 2 : 240;
    const centerY = rect ? (rect.height / 2 - pan.value.y) / zoom.value - NODE_HEIGHT / 2 : 180;
    const offset = (activeGraph.value.nodes.length % 5) * 24;
    const node = createNodeByType(type, centerX + offset, centerY + offset);
    activeGraph.value.nodes.push(node);
    pushHistory();
    selectedNodeId.value = node.id;
    selectedEdgeId.value = null;
    inspectorTab.value = 'properties';
    isInspectorCollapsed.value = false;
}

function onPaletteDragStart(e: DragEvent, type: WorkflowNodeType) {
    if (isLocked.value) {
        e.preventDefault();
        return;
    }
    e.dataTransfer?.setData('application/workflow-node-type', type);
}

function getCssZoom(): number {
    const el = canvasRef.value;
    if (!el || el.clientWidth <= 0) return 1;
    return el.getBoundingClientRect().width / el.clientWidth || 1;
}

function clientToCanvas(clientX: number, clientY: number) {
    const el = canvasRef.value;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const cssZoom = getCssZoom();
    return {
        x: ((clientX - rect.left) / cssZoom - pan.value.x) / zoom.value,
        y: ((clientY - rect.top) / cssZoom - pan.value.y) / zoom.value
    };
}

function onCanvasDrop(e: DragEvent) {
    if (isLocked.value) return;
    const type = e.dataTransfer?.getData('application/workflow-node-type') as WorkflowNodeType;
    if (!type || !PALETTE_MAP[type]) return;
    if (!canvasRef.value) return;
    const pos = clientToCanvas(e.clientX, e.clientY);
    const x = pos.x - NODE_WIDTH / 2;
    const y = pos.y - NODE_HEIGHT / 2;
    const node = createNodeByType(type, x, y);
    activeGraph.value.nodes.push(node);
    pushHistory();
    selectedNodeId.value = node.id;
    selectedEdgeId.value = null;
    inspectorTab.value = 'properties';
    isInspectorCollapsed.value = false;
}

function onCanvasPointerDown(e: PointerEvent) {
    if (connectingFrom.value) {
        connectingFrom.value = null;
        return;
    }
    selectedNodeId.value = null;
    selectedEdgeId.value = null;
    panningCanvas.value = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: pan.value.x,
        origPanY: pan.value.y
    };
}

function onNodePointerDown(e: PointerEvent, node: WorkflowNode) {
    e.stopPropagation();

    // If we are in edge-connecting mode, finish connection to this node!
    if (connectingFrom.value) {
        finishConnectingToNode(node);
        return;
    }

    selectedNodeId.value = node.id;
    selectedEdgeId.value = null;
    isInspectorCollapsed.value = false;

    if (isLocked.value) return;

    draggingNode.value = {
        id: node.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: node.position.x,
        origY: node.position.y,
        moved: false
    };
}

function onNodePointerUp(e: PointerEvent, node: WorkflowNode) {
    if (connectingFrom.value && node.id !== connectingFrom.value.nodeId) {
        e.stopPropagation();
        finishConnectingToNode(node);
    }
}

function onCanvasPointerMove(e: PointerEvent) {
    const cssZoom = getCssZoom();
    if (canvasRef.value) {
        mouseCanvasPos.value = clientToCanvas(e.clientX, e.clientY);
    }

    if (draggingNode.value) {
        const dx = (e.clientX - draggingNode.value.startClientX) / (cssZoom * zoom.value);
        const dy = (e.clientY - draggingNode.value.startClientY) / (cssZoom * zoom.value);
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
            draggingNode.value.moved = true;
        }
        const target = activeGraph.value.nodes.find(n => n.id === draggingNode.value?.id);
        if (target) {
            target.position.x = Math.round(draggingNode.value.origX + dx);
            target.position.y = Math.round(draggingNode.value.origY + dy);
        }
        return;
    }

    if (panningCanvas.value) {
        pan.value = {
            x: panningCanvas.value.origPanX + (e.clientX - panningCanvas.value.startClientX) / cssZoom,
            y: panningCanvas.value.origPanY + (e.clientY - panningCanvas.value.startClientY) / cssZoom
        };
    }
}

function onCanvasPointerUp(e: PointerEvent) {
    if (connectingFrom.value) {
        const dist = Math.hypot(
            e.clientX - connectingFrom.value.startClientX,
            e.clientY - connectingFrom.value.startClientY
        );
        if (dist > 8) {
            connectingFrom.value = null;
        }
    }
    if (draggingNode.value?.moved) {
        pushHistory();
    }
    draggingNode.value = null;
    panningCanvas.value = null;
}

function onCanvasWheel(e: WheelEvent) {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    zoom.value = Math.min(1.6, Math.max(0.4, Number((zoom.value + delta).toFixed(2))));
}

function fitView() {
    const nodes = activeGraph.value.nodes;
    const rect = canvasRef.value?.getBoundingClientRect();
    if (!nodes.length || !rect) {
        zoom.value = 0.9;
        pan.value = { x: 30, y: 30 };
        return;
    }
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const n of nodes) {
        minX = Math.min(minX, n.position.x);
        minY = Math.min(minY, n.position.y);
        maxX = Math.max(maxX, n.position.x + NODE_WIDTH);
        maxY = Math.max(maxY, n.position.y + NODE_HEIGHT);
    }
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(150, maxY - minY);
    const pad = 60;
    const scaleX = (rect.width - pad * 2) / contentW;
    const scaleY = (rect.height - pad * 2) / contentH;
    const nextZoom = Math.min(1.05, Math.max(0.45, Number(Math.min(scaleX, scaleY).toFixed(2))));
    zoom.value = nextZoom;
    pan.value = {
        x: Math.round((rect.width - contentW * nextZoom) / 2 - minX * nextZoom),
        y: Math.round((rect.height - contentH * nextZoom) / 2 - minY * nextZoom)
    };
}

// Ports & Edges
function getOutputPorts(node: WorkflowNode): Array<{ handle: WorkflowEdgeHandle; label: string; color: string; dy: number }> {
    if (node.type === 'end_approved' || node.type === 'end_rejected') {
        return [];
    }
    if (node.type === 'approval' || node.type === 'parallel') {
        return [
            { handle: 'approve', label: 'Duyệt', color: '#0d9488', dy: NODE_HEIGHT * 0.34 },
            { handle: 'reject', label: 'Từ chối', color: '#e11d48', dy: NODE_HEIGHT * 0.72 }
        ];
    }
    if (node.type === 'condition') {
        return [
            { handle: 'true', label: 'Đúng', color: '#059669', dy: NODE_HEIGHT * 0.34 },
            { handle: 'false', label: 'Sai', color: '#d97706', dy: NODE_HEIGHT * 0.72 }
        ];
    }
    return [{ handle: 'default', label: '', color: '#4a78c2', dy: NODE_HEIGHT / 2 }];
}

function startConnecting(e: PointerEvent, node: WorkflowNode, handle: WorkflowEdgeHandle, dy: number) {
    e.stopPropagation();
    if (isLocked.value) return;
    connectingFrom.value = {
        nodeId: node.id,
        handle,
        startX: node.position.x + NODE_WIDTH,
        startY: node.position.y + dy,
        startClientX: e.clientX,
        startClientY: e.clientY
    };
    mouseCanvasPos.value = {
        x: node.position.x + NODE_WIDTH,
        y: node.position.y + dy
    };
}

function finishConnectingToNode(targetNode: WorkflowNode) {
    if (!connectingFrom.value) return;
    const srcId = connectingFrom.value.nodeId;
    const handle = connectingFrom.value.handle;
    connectingFrom.value = null;

    if (srcId === targetNode.id || targetNode.type === 'start') {
        return;
    }

    // Replace existing edge from the same source + handle to keep branching clean
    activeGraph.value.edges = activeGraph.value.edges.filter(
        edge => !(edge.source === srcId && (edge.sourceHandle || 'default') === handle)
    );

    const labelMap: Record<WorkflowEdgeHandle, string> = {
        default: '',
        approve: 'Duyệt',
        reject: 'Từ chối',
        true: 'Đúng',
        false: 'Sai'
    };

    activeGraph.value.edges.push({
        id: uid('edge'),
        source: srcId,
        target: targetNode.id,
        sourceHandle: handle,
        label: labelMap[handle] || undefined
    });
    pushHistory();
}

function deleteEdge(edgeId: string) {
    if (isLocked.value) return;
    activeGraph.value.edges = activeGraph.value.edges.filter(e => e.id !== edgeId);
    selectedEdgeId.value = null;
    pushHistory();
}

function deleteSelectedNode() {
    if (!selectedNodeId.value || isLocked.value) return;
    const id = selectedNodeId.value;
    activeGraph.value.nodes = activeGraph.value.nodes.filter(n => n.id !== id);
    activeGraph.value.edges = activeGraph.value.edges.filter(e => e.source !== id && e.target !== id);
    selectedNodeId.value = null;
    pushHistory();
}

function getEdgeGeometry(edge: WorkflowEdge) {
    const src = activeGraph.value.nodes.find(n => n.id === edge.source);
    const tgt = activeGraph.value.nodes.find(n => n.id === edge.target);
    if (!src || !tgt) return null;

    const ports = getOutputPorts(src);
    const matchedPort = ports.find(p => p.handle === (edge.sourceHandle || 'default')) || ports[0];
    const x1 = src.position.x + NODE_WIDTH;
    const y1 = src.position.y + (matchedPort ? matchedPort.dy : NODE_HEIGHT / 2);
    const x2 = tgt.position.x;
    const y2 = tgt.position.y + NODE_HEIGHT / 2;

    const dx = Math.max(55, Math.abs(x2 - x1) * 0.45);
    const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    const color = matchedPort?.color || '#4a78c2';
    return {
        path,
        midX: (x1 + x2) / 2,
        midY: (y1 + y2) / 2,
        color
    };
}

const previewWirePath = computed(() => {
    if (!connectingFrom.value) return '';
    const x1 = connectingFrom.value.startX;
    const y1 = connectingFrom.value.startY;
    const x2 = mouseCanvasPos.value.x;
    const y2 = mouseCanvasPos.value.y;
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
});

// Minimap Bounds
const minimapBounds = computed(() => {
    const nodes = activeGraph.value.nodes;
    if (!nodes.length) return { minX: 0, minY: 0, width: 1000, height: 600 };
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const n of nodes) {
        minX = Math.min(minX, n.position.x);
        minY = Math.min(minY, n.position.y);
        maxX = Math.max(maxX, n.position.x + NODE_WIDTH);
        maxY = Math.max(maxY, n.position.y + NODE_HEIGHT);
    }
    return {
        minX: minX - 60,
        minY: minY - 60,
        width: Math.max(600, maxX - minX + 120),
        height: Math.max(400, maxY - minY + 120)
    };
});

// =========================================================================
// VALIDATION, SIMULATION & SAVE
// =========================================================================

function runValidation(switchTab = true) {
    const res = PaymentWorkflowEngine.validateWorkflowGraph(activeGraph.value);
    validationIssues.value = res.errors;
    if (switchTab) {
        inspectorTab.value = 'validation';
        isInspectorCollapsed.value = false;
    }
    return res;
}

function focusNode(nodeId?: string) {
    if (!nodeId) return;
    const node = activeGraph.value.nodes.find(n => n.id === nodeId);
    if (!node) return;
    selectedNodeId.value = node.id;
    inspectorTab.value = 'properties';
    isInspectorCollapsed.value = false;
    const rect = canvasRef.value?.getBoundingClientRect();
    if (rect) {
        pan.value = {
            x: Math.round(rect.width / 2 - (node.position.x + NODE_WIDTH / 2) * zoom.value),
            y: Math.round(rect.height / 2 - (node.position.y + NODE_HEIGHT / 2) * zoom.value)
        };
    }
}

function runSimulation() {
    simulationResult.value = PaymentWorkflowEngine.simulateWorkflowGraph(activeGraph.value, {
        amount: Number(simAmount.value || 0),
        payment_type: simPaymentType.value || 'general'
    });
}

function toggleSimulator() {
    showSimulator.value = !showSimulator.value;
    if (showSimulator.value) {
        runSimulation();
    } else {
        simulationResult.value = null;
    }
}

function deriveStepsFromGraph(graph: WorkflowGraph): WorkflowStep[] {
    const approvalNodes = graph.nodes.filter(n => n.type === 'approval' || n.type === 'parallel');
    return approvalNodes.map((n, idx) => ({
        id: n.id,
        name: n.label || `Bước ${idx + 1}`,
        order: idx + 1,
        approverType: n.data?.approverType || 'role',
        approverValue: n.data?.approverValue || 'staff',
        description: n.data?.description,
        slaHours: n.data?.slaHours,
        autoSkipIfRequester: Boolean(n.data?.autoSkipIfRequester),
        branches: []
    }));
}

async function saveWorkflow(publish: boolean) {
    feedback.value = null;
    if (!draft.value.name.trim()) {
        feedback.value = { type: 'error', text: 'Vui lòng nhập tên quy trình.' };
        return;
    }

    if (publish) {
        const check = runValidation(true);
        if (!check.valid) {
            feedback.value = {
                type: 'error',
                text: 'Sơ đồ còn lỗi cấu hình (xem tab Kiểm lỗi bên phải) trước khi xuất bản.'
            };
            return;
        }
    }

    isSaving.value = true;
    try {
        const nextVersion =
            publish && !isCreatingNew.value && draft.value.workflow_status === 'published'
                ? (draft.value.version || 1) + 1
                : draft.value.version || 1;

        const payload = {
            name: draft.value.name.trim(),
            description: draft.value.description?.trim() || null,
            module: 'payment_request',
            is_active: Boolean(draft.value.is_active),
            is_default: Boolean(draft.value.is_default),
            steps: deriveStepsFromGraph(activeGraph.value),
            graph: cloneGraph(activeGraph.value),
            version: nextVersion,
            workflow_status: publish ? ('published' as const) : ('draft' as const)
        };

        let saved: ApprovalWorkflow | null = null;
        if (isCreatingNew.value || !draft.value.id) {
            saved = await PaymentWorkflowService.createWorkflow({
                ...payload,
                created_by: authStore.user || 'admin'
            });
        } else {
            saved = await PaymentWorkflowService.updateWorkflow(draft.value.id, payload);
        }

        if (!saved) {
            feedback.value = {
                type: 'error',
                text: 'Không thể lưu quy trình lên Supabase. Kiểm tra kết nối hoặc migration SQL.'
            };
            return;
        }

        isCreatingNew.value = false;
        selectedWorkflowId.value = saved.id;
        selectWorkflow(saved);
        feedback.value = {
            type: 'success',
            text: publish
                ? `Đã xuất bản phiên bản v${saved.version || 1} thành công!`
                : 'Đã lưu bản nháp quy trình.'
        };
        if (props.workflows === undefined) {
            await loadWorkflows();
        }
        emit('saved', saved);
        emit('refresh');
    } finally {
        isSaving.value = false;
    }
}

async function duplicateCurrent() {
    isSaving.value = true;
    try {
        const created = await PaymentWorkflowService.createWorkflow({
            name: `${draft.value.name} (Bản sao)`,
            description: draft.value.description || null,
            module: 'payment_request',
            is_active: true,
            is_default: false,
            steps: deriveStepsFromGraph(activeGraph.value),
            graph: cloneGraph(activeGraph.value),
            version: 1,
            workflow_status: 'draft',
            created_by: authStore.user || 'admin'
        });
        if (created) {
            if (props.workflows === undefined) await loadWorkflows();
            selectWorkflow(created);
            feedback.value = { type: 'success', text: 'Đã nhân bản quy trình.' };
            emit('saved', created);
            emit('refresh');
        }
    } finally {
        isSaving.value = false;
    }
}

async function setCurrentAsDefault() {
    if (!draft.value.id) return;
    isSaving.value = true;
    try {
        const ok = await PaymentWorkflowService.setDefaultWorkflow(draft.value.id);
        if (ok) {
            draft.value.is_default = true;
            feedback.value = { type: 'success', text: 'Đã đặt làm quy trình mặc định.' };
            if (props.workflows === undefined) await loadWorkflows();
            emit('default-changed', draft.value.id);
            emit('refresh');
        }
    } finally {
        isSaving.value = false;
    }
}

async function deleteCurrentWorkflow() {
    if (!draft.value.id || workflowList.value.length <= 1) return;
    isSaving.value = true;
    try {
        const deletedId = draft.value.id;
        const ok = await PaymentWorkflowService.deleteWorkflow(deletedId);
        confirmDelete.value = false;
        if (ok) {
            selectedWorkflowId.value = null;
            if (props.workflows === undefined) await loadWorkflows();
            feedback.value = { type: 'success', text: 'Đã xóa quy trình.' };
            emit('deleted', deletedId);
            emit('refresh');
        }
    } finally {
        isSaving.value = false;
    }
}

function toggleNotifyChannel(node: WorkflowNode, channel: string) {
    if (!Array.isArray(node.data.notifyChannels)) {
        node.data.notifyChannels = [];
    }
    const idx = node.data.notifyChannels.indexOf(channel);
    if (idx >= 0) {
        node.data.notifyChannels.splice(idx, 1);
    } else {
        node.data.notifyChannels.push(channel);
    }
}

function onConditionFieldChange(node: WorkflowNode, field: BranchField) {
    if (!node.data.conditionRule) {
        node.data.conditionRule = {
            id: uid('rule'),
            field,
            operator: field === 'amount' ? 'gte' : 'eq',
            value: field === 'amount' ? 50000000 : 'advance',
            targetType: 'step'
        };
        return;
    }
    node.data.conditionRule.field = field;
    node.data.conditionRule.operator = field === 'amount' ? 'gte' : 'eq';
    node.data.conditionRule.value = field === 'amount' ? 50000000 : 'advance';
}

function formatNodeMeta(node: WorkflowNode): string {
    if (node.type === 'approval' || node.type === 'parallel') {
        const val = node.data?.approverValue || 'Chưa chọn';
        return node.data?.approverType === 'user' ? `@${val}` : `Vai trò: ${val}`;
    }
    if (node.type === 'condition' && node.data?.conditionRule) {
        const r = node.data.conditionRule;
        return r.label || `${r.field === 'amount' ? 'Số tiền' : 'Loại'} ${r.operator} ${r.value}`;
    }
    if (node.type === 'sla_escalation') {
        return `SLA: ${node.data?.slaHours || 24} giờ`;
    }
    return node.data?.description || PALETTE_MAP[node.type]?.desc || '';
}
</script>

<template>
    <div class="h-full flex-1 flex flex-col gap-3 min-h-0">
        <!-- 1. TOP HEADER BAR -->
        <div class="bg-white rounded-3xl border border-primary/5 shadow-soft px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <!-- Left: Workflow Selector & Name & Version Badge -->
            <div class="flex flex-wrap items-center gap-2.5 min-w-0 flex-1">
                <select
                    :value="isCreatingNew ? '__new__' : draft.id"
                    @change="
                        ($event.target as HTMLSelectElement).value === '__new__'
                            ? startNewWorkflow()
                            : selectWorkflow(
                                  workflowList.find(w => w.id === ($event.target as HTMLSelectElement).value)!
                              )
                    "
                    class="h-8 px-3 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold text-[#1e293b] outline-none focus:border-primary max-w-[220px]"
                >
                    <option v-for="wf in workflowList" :key="wf.id" :value="wf.id">
                        {{ wf.is_default ? '★ ' : '' }}{{ wf.name }}
                    </option>
                    <option value="__new__">+ Tạo quy trình mới</option>
                </select>

                <input
                    v-model="draft.name"
                    type="text"
                    placeholder="Tên quy trình..."
                    class="h-8 px-3 bg-white border border-slate-200 focus:border-primary rounded-xl text-sm font-display font-black text-[#1e293b] outline-none min-w-[200px] flex-1 max-w-[320px]"
                />

                <span
                    class="h-7 px-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border shrink-0"
                    :class="
                        draft.workflow_status === 'published'
                            ? 'bg-teal-50 text-teal-600 border-teal-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200'
                    "
                >
                    v{{ draft.version || 1 }} •
                    {{ draft.workflow_status === 'published' ? 'Đã xuất bản' : 'Bản nháp' }}
                </span>

                <span
                    v-if="draft.is_default"
                    class="h-7 px-2.5 rounded-xl bg-primary/10 text-primary border border-primary/20 text-xs font-bold inline-flex items-center gap-1"
                >
                    <span class="material-symbols-outlined text-sm">star</span>
                    Mặc định
                </span>
            </div>

            <!-- Right: Toolbar Actions -->
            <div class="flex flex-wrap items-center gap-1.5">
                <button
                    type="button"
                    @click="undo"
                    :disabled="!canUndo"
                    title="Hoàn tác"
                    class="h-8 px-2.5 bg-[#f1f5f9] text-slate-600 rounded-xl text-xs font-bold hover:bg-primary/10 hover:text-primary disabled:opacity-40 transition-all flex items-center gap-1"
                >
                    <span class="material-symbols-outlined text-base">undo</span>
                </button>
                <button
                    type="button"
                    @click="redo"
                    :disabled="!canRedo"
                    title="Làm lại"
                    class="h-8 px-2.5 bg-[#f1f5f9] text-slate-600 rounded-xl text-xs font-bold hover:bg-primary/10 hover:text-primary disabled:opacity-40 transition-all flex items-center gap-1"
                >
                    <span class="material-symbols-outlined text-base">redo</span>
                </button>
                <button
                    type="button"
                    @click="fitView"
                    class="h-8 px-3 bg-[#f1f5f9] text-[#1e293b] rounded-xl text-xs font-bold hover:bg-primary/10 hover:text-primary transition-all flex items-center gap-1"
                >
                    <span class="material-symbols-outlined text-base">fit_screen</span>
                    Vừa khung
                </button>
                <button
                    type="button"
                    @click="runValidation(true)"
                    class="h-8 px-3 bg-primary/10 text-primary border border-primary/20 rounded-xl text-xs font-bold hover:bg-primary/20 transition-all flex items-center gap-1"
                >
                    <span class="material-symbols-outlined text-base">fact_check</span>
                    Kiểm tra sơ đồ
                </button>
                <button
                    type="button"
                    @click="toggleSimulator"
                    class="h-8 px-3 rounded-xl text-xs font-bold border transition-all flex items-center gap-1"
                    :class="
                        showSimulator
                            ? 'bg-amber-50 text-amber-700 border-amber-300'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-primary hover:text-primary'
                    "
                >
                    <span class="material-symbols-outlined text-base">play_arrow</span>
                    Chạy thử giả lập
                </button>
                <button
                    type="button"
                    @click="saveWorkflow(false)"
                    :disabled="isSaving"
                    class="h-8 px-3 bg-white border border-primary/20 text-primary rounded-xl text-xs font-bold hover:bg-primary/5 transition-all"
                >
                    Lưu nháp
                </button>
                <button
                    type="button"
                    @click="saveWorkflow(true)"
                    :disabled="isSaving"
                    class="h-8 px-4 bg-primary text-white text-xs font-bold rounded-full shadow-[0_3px_0_0_#6495ed] hover:translate-y-[1px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[3px] active:shadow-none transition-all flex items-center gap-1.5"
                >
                    <span class="material-symbols-outlined text-base">publish</span>
                    {{ isSaving ? 'Đang lưu...' : 'Xuất bản phiên bản' }}
                </button>
            </div>
        </div>

        <!-- Secondary Management & Feedback Strip -->
        <div
            v-if="feedback || showSimulator"
            class="flex flex-wrap items-center justify-between gap-3 bg-white rounded-2xl border border-soft-pink px-4 py-2.5"
        >
            <!-- Simulator Controls -->
            <div v-if="showSimulator" class="flex flex-wrap items-center gap-2.5">
                <span class="text-xs font-display font-black text-amber-700 flex items-center gap-1">
                    <span class="material-symbols-outlined text-base">science</span>
                    Giả lập luồng:
                </span>
                <input
                    v-model.number="simAmount"
                    type="number"
                    min="0"
                    step="5000000"
                    class="h-7 w-36 px-2.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                />
                <select
                    v-model="simPaymentType"
                    class="h-7 px-2.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                >
                    <option v-for="pt in PAYMENT_TYPE_OPTIONS" :key="pt.value" :value="pt.value">
                        {{ pt.label }}
                    </option>
                </select>
                <button
                    type="button"
                    @click="runSimulation"
                    class="h-7 px-3 bg-teal-600 text-white text-xs font-bold rounded-[8px] hover:bg-teal-700 transition-all"
                >
                    Chạy thử
                </button>
                <span
                    v-if="simulationResult"
                    class="text-xs font-bold px-2.5 py-1 rounded-xl"
                    :class="
                        simulationResult.outcome === 'approved'
                            ? 'bg-teal-50 text-teal-600'
                            : simulationResult.outcome === 'rejected'
                              ? 'bg-rose-50 text-rose-600'
                              : 'bg-amber-50 text-amber-700'
                    "
                >
                    Kết quả:
                    {{
                        simulationResult.outcome === 'approved'
                            ? 'Đã duyệt'
                            : simulationResult.outcome === 'rejected'
                              ? 'Từ chối'
                              : 'Chưa nối hoàn chỉnh'
                    }}
                    ({{ simulationResult.steps.length }} bước duyệt)
                </span>
            </div>

            <!-- Feedback Banner -->
            <div
                v-if="feedback"
                class="flex items-center gap-2 text-xs font-bold px-3 py-1 rounded-xl ml-auto"
                :class="
                    feedback.type === 'success'
                        ? 'bg-teal-50 text-teal-600'
                        : 'bg-rose-50 text-rose-600'
                "
            >
                <span class="material-symbols-outlined text-base">
                    {{ feedback.type === 'success' ? 'check_circle' : 'error' }}
                </span>
                <span>{{ feedback.text }}</span>
                <button type="button" @click="feedback = null" class="opacity-70 hover:opacity-100">
                    <span class="material-symbols-outlined text-sm">close</span>
                </button>
            </div>
        </div>

        <!-- 2. THREE-COLUMN WORKSPACE -->
        <div class="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 items-stretch">
            <!-- LEFT PALETTE -->
            <div class="w-full lg:w-[265px] shrink-0 min-h-0 bg-white rounded-3xl border border-primary/5 shadow-soft p-3.5 flex flex-col gap-2.5">
                <div class="shrink-0">
                    <h4 class="text-sm font-display font-black text-[#1e293b]">Thành phần quy trình</h4>
                    <p class="text-xs font-semibold text-slate-400">Kéo vào vùng vẽ hoặc bấm</p>
                </div>

                <div class="space-y-2 overflow-y-auto scrollbar-none flex-1 min-h-0">
                    <div
                        v-for="item in PALETTE_ITEMS"
                        :key="item.type"
                        draggable="true"
                        @dragstart="onPaletteDragStart($event, item.type)"
                        @click="addNodeToCenter(item.type)"
                        class="rounded-2xl border p-2.5 cursor-grab active:cursor-grabbing hover:border-primary hover:bg-[#e2ecfc]/30 transition-all flex items-start gap-2.5 bg-[#f8fafc]"
                        :class="item.border"
                    >
                        <div
                            class="size-8 rounded-xl bg-white border border-slate-100 flex items-center justify-center shrink-0 shadow-sm"
                        >
                            <span class="material-symbols-outlined text-lg" :class="item.accent">
                                {{ item.icon }}
                            </span>
                        </div>
                        <div class="min-w-0">
                            <div class="text-xs font-display font-black text-[#1e293b] leading-tight">
                                {{ item.title }}
                            </div>
                            <div class="text-xs font-semibold text-slate-500 leading-snug mt-0.5">
                                {{ item.desc }}
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Quick Workflow Actions -->
                <div class="pt-2.5 border-t border-soft-pink flex flex-wrap gap-1.5">
                    <button
                        type="button"
                        @click="duplicateCurrent"
                        :disabled="isSaving"
                        class="flex-1 h-7 px-2 bg-[#f1f5f9] hover:bg-primary/10 text-[#1e293b] hover:text-primary rounded-[8px] text-xs font-bold transition-all"
                    >
                        Nhân bản
                    </button>
                    <button
                        v-if="!draft.is_default && draft.id"
                        type="button"
                        @click="setCurrentAsDefault"
                        :disabled="isSaving"
                        class="flex-1 h-7 px-2 bg-primary/10 text-primary rounded-[8px] text-xs font-bold hover:bg-primary/20 transition-all"
                    >
                        Mặc định
                    </button>
                    <template v-if="draft.id && workflowList.length > 1">
                        <button
                            v-if="!confirmDelete"
                            type="button"
                            @click="confirmDelete = true"
                            class="w-full h-7 px-2 bg-red-50 text-red-600 rounded-[8px] text-xs font-bold hover:bg-red-100 transition-all"
                        >
                            Xóa quy trình
                        </button>
                        <div v-else class="w-full flex gap-1">
                            <button
                                type="button"
                                @click="deleteCurrentWorkflow"
                                class="flex-1 h-7 bg-rose-600 text-white rounded-[8px] text-xs font-bold"
                            >
                                Xác nhận
                            </button>
                            <button
                                type="button"
                                @click="confirmDelete = false"
                                class="flex-1 h-7 bg-slate-100 text-slate-600 rounded-[8px] text-xs font-bold"
                            >
                                Hủy
                            </button>
                        </div>
                    </template>
                </div>
            </div>

            <!-- CENTER INTERACTIVE CANVAS -->
            <div
                ref="canvasRef"
                @dragover.prevent
                @drop="onCanvasDrop"
                @pointerdown="onCanvasPointerDown"
                @pointermove="onCanvasPointerMove"
                @pointerup="onCanvasPointerUp"
                @wheel="onCanvasWheel"
                class="flex-1 min-w-0 min-h-[500px] lg:min-h-0 relative rounded-3xl border-2 border-soft-pink bg-white overflow-hidden select-none"
                :style="{
                    backgroundImage: 'radial-gradient(#cbd5e1 1.2px, transparent 1.2px)',
                    backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
                    backgroundPosition: `${pan.x}px ${pan.y}px`
                }"
            >
                <!-- Connecting Hint Banner -->
                <div
                    v-if="connectingFrom"
                    class="absolute top-3 left-1/2 -translate-x-1/2 z-30 bg-primary text-white px-3.5 py-1.5 rounded-full text-xs font-bold shadow-soft flex items-center gap-2"
                >
                    <span>Bấm vào node đích để nối nhánh (nhấn Esc để hủy)</span>
                </div>

                <!-- Transformed World -->
                <div
                    class="absolute top-0 left-0 origin-top-left"
                    :style="{
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`
                    }"
                >
                    <!-- SVG Edges -->
                    <svg
                        class="overflow-visible pointer-events-auto"
                        width="1"
                        height="1"
                    >
                        <g v-for="edge in activeGraph.edges" :key="edge.id">
                            <template v-if="getEdgeGeometry(edge)">
                                <!-- Invisible wide hit area -->
                                <path
                                    :d="getEdgeGeometry(edge)!.path"
                                    fill="none"
                                    stroke="transparent"
                                    stroke-width="16"
                                    class="cursor-pointer"
                                    @pointerdown.stop="selectedEdgeId = edge.id; selectedNodeId = null"
                                />
                                <!-- Visible curve -->
                                <path
                                    :d="getEdgeGeometry(edge)!.path"
                                    fill="none"
                                    :stroke="getEdgeGeometry(edge)!.color"
                                    :stroke-width="
                                        selectedEdgeId === edge.id || simVisitedEdges.has(edge.id) ? 3.5 : 2.2
                                    "
                                    :stroke-opacity="
                                        simulationResult
                                            ? simVisitedEdges.has(edge.id)
                                                ? 1
                                                : 0.22
                                            : 0.85
                                    "
                                    :stroke-dasharray="edge.sourceHandle === 'reject' ? '6 4' : undefined"
                                    class="pointer-events-none transition-all"
                                />
                            </template>
                        </g>

                        <!-- Live Connecting Preview Wire -->
                        <path
                            v-if="connectingFrom"
                            :d="previewWirePath"
                            fill="none"
                            stroke="#4a78c2"
                            stroke-width="2.5"
                            stroke-dasharray="5 4"
                            class="pointer-events-none"
                        />
                    </svg>

                    <!-- Edge Label Pills & Delete Button -->
                    <template v-for="edge in activeGraph.edges" :key="`edge-pill-${edge.id}`">
                        <div
                            v-if="getEdgeGeometry(edge)"
                            @pointerdown.stop="selectedEdgeId = edge.id; selectedNodeId = null"
                            class="absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border text-xs font-bold shadow-sm cursor-pointer z-10"
                            :style="{
                                left: `${getEdgeGeometry(edge)!.midX}px`,
                                top: `${getEdgeGeometry(edge)!.midY}px`,
                                color: getEdgeGeometry(edge)!.color,
                                borderColor:
                                    selectedEdgeId === edge.id
                                        ? getEdgeGeometry(edge)!.color
                                        : `${getEdgeGeometry(edge)!.color}40`
                            }"
                        >
                            <span>{{ edge.label || 'Nối' }}</span>
                            <button
                                v-if="!isLocked && (selectedEdgeId === edge.id || !edge.label)"
                                type="button"
                                @click.stop="deleteEdge(edge.id)"
                                class="size-4 rounded-full bg-rose-50 text-rose-600 hover:bg-rose-100 flex items-center justify-center"
                                title="Xóa kết nối"
                            >
                                <span class="material-symbols-outlined text-xs">close</span>
                            </button>
                        </div>
                    </template>

                    <!-- Node Cards -->
                    <div
                        v-for="node in activeGraph.nodes"
                        :key="node.id"
                        @pointerdown="onNodePointerDown($event, node)"
                        @pointerup="onNodePointerUp($event, node)"
                        class="absolute rounded-2xl border-2 p-3 transition-shadow cursor-grab active:cursor-grabbing flex flex-col justify-between"
                        :class="[
                            PALETTE_MAP[node.type]?.bg || 'bg-white',
                            selectedNodeId === node.id
                                ? 'border-primary ring-4 ring-primary/20 shadow-soft'
                                : simVisitedNodes.has(node.id)
                                  ? 'border-teal-400 ring-2 ring-teal-200/70 shadow-sm'
                                  : PALETTE_MAP[node.type]?.border || 'border-soft-pink',
                            connectingFrom && connectingFrom.nodeId !== node.id && node.type !== 'start'
                                ? 'hover:ring-4 hover:ring-primary/30'
                                : ''
                        ]"
                        :style="{
                            left: `${node.position.x}px`,
                            top: `${node.position.y}px`,
                            width: `${NODE_WIDTH}px`,
                            height: `${NODE_HEIGHT}px`,
                            opacity:
                                simulationResult && !simVisitedNodes.has(node.id) ? 0.5 : 1
                        }"
                    >
                        <!-- Input Port (left) -->
                        <div
                            v-if="node.type !== 'start'"
                            class="absolute -left-2 top-1/2 -translate-y-1/2 size-4 rounded-full bg-white border-2 border-primary shadow-sm"
                            title="Điểm vào"
                        ></div>

                        <!-- Card Content -->
                        <div class="flex items-center justify-between gap-1.5">
                            <div class="flex items-center gap-1.5 min-w-0">
                                <span
                                    class="material-symbols-outlined text-base shrink-0"
                                    :class="PALETTE_MAP[node.type]?.accent || 'text-primary'"
                                >
                                    {{ PALETTE_MAP[node.type]?.icon || 'circle' }}
                                </span>
                                <span class="text-xs font-bold text-slate-500 truncate">
                                    {{ PALETTE_MAP[node.type]?.title }}
                                </span>
                            </div>
                            <span
                                v-if="node.data?.slaHours"
                                class="text-xs font-bold text-slate-400 shrink-0"
                            >
                                {{ node.data.slaHours }}h
                            </span>
                        </div>

                        <div class="min-w-0">
                            <div class="text-xs font-display font-black text-[#1e293b] truncate">
                                {{ node.label }}
                            </div>
                            <div class="text-xs font-semibold text-slate-500 truncate">
                                {{ formatNodeMeta(node) }}
                            </div>
                        </div>

                        <!-- Output Ports (right) -->
                        <button
                            v-for="port in getOutputPorts(node)"
                            :key="port.handle"
                            type="button"
                            @pointerdown.stop="startConnecting($event, node, port.handle, port.dy)"
                            :title="`Kéo/bấm để nối nhánh ${port.label || 'tiếp theo'}`"
                            class="absolute -right-2.5 -translate-y-1/2 size-5 rounded-full bg-white border-2 shadow-sm hover:scale-125 transition-transform flex items-center justify-center"
                            :style="{ top: `${port.dy}px`, borderColor: port.color }"
                        >
                            <span
                                class="size-2 rounded-full"
                                :style="{ backgroundColor: port.color }"
                            ></span>
                        </button>
                    </div>
                </div>

                <!-- Bottom-Left Canvas Controls -->
                <div
                    @pointerdown.stop
                    class="absolute bottom-3 left-3 z-20 flex items-center gap-1 bg-white/95 backdrop-blur border border-soft-pink rounded-2xl p-1 shadow-soft"
                >
                    <button
                        type="button"
                        @click="zoom = Math.min(1.6, Number((zoom + 0.1).toFixed(2)))"
                        class="size-7 rounded-xl hover:bg-[#f1f5f9] flex items-center justify-center text-slate-600"
                        title="Phóng to"
                    >
                        <span class="material-symbols-outlined text-base">add</span>
                    </button>
                    <span class="px-1.5 text-xs font-bold text-slate-600">{{ Math.round(zoom * 100) }}%</span>
                    <button
                        type="button"
                        @click="zoom = Math.max(0.4, Number((zoom - 0.1).toFixed(2)))"
                        class="size-7 rounded-xl hover:bg-[#f1f5f9] flex items-center justify-center text-slate-600"
                        title="Thu nhỏ"
                    >
                        <span class="material-symbols-outlined text-base">remove</span>
                    </button>
                    <button
                        type="button"
                        @click="fitView"
                        class="size-7 rounded-xl hover:bg-[#f1f5f9] flex items-center justify-center text-slate-600"
                        title="Vừa khung"
                    >
                        <span class="material-symbols-outlined text-base">center_focus_strong</span>
                    </button>
                    <button
                        type="button"
                        @click="isLocked = !isLocked"
                        class="size-7 rounded-xl flex items-center justify-center transition-all"
                        :class="isLocked ? 'bg-amber-50 text-amber-600' : 'hover:bg-[#f1f5f9] text-slate-600'"
                        :title="isLocked ? 'Mở khóa kéo thả' : 'Khóa kéo thả'"
                    >
                        <span class="material-symbols-outlined text-base">
                            {{ isLocked ? 'lock' : 'lock_open' }}
                        </span>
                    </button>
                </div>

                <!-- Bottom-Right Minimap -->
                <div
                    @pointerdown.stop
                    class="hidden sm:block absolute bottom-3 right-3 z-20 w-40 h-24 bg-white/95 backdrop-blur border border-soft-pink rounded-2xl p-1.5 shadow-soft overflow-hidden"
                >
                    <svg
                        class="w-full h-full"
                        :viewBox="`${minimapBounds.minX} ${minimapBounds.minY} ${minimapBounds.width} ${minimapBounds.height}`"
                    >
                        <rect
                            v-for="n in activeGraph.nodes"
                            :key="`mm-${n.id}`"
                            :x="n.position.x"
                            :y="n.position.y"
                            :width="NODE_WIDTH"
                            :height="NODE_HEIGHT"
                            rx="18"
                            :fill="selectedNodeId === n.id ? '#4a78c2' : '#cbd5e1'"
                        />
                    </svg>
                </div>
            </div>

            <!-- RIGHT INSPECTOR PANEL (COLLAPSED) -->
            <div
                v-if="isInspectorCollapsed"
                class="w-full lg:w-12 shrink-0 bg-white rounded-3xl border border-primary/5 shadow-soft p-2 flex lg:flex-col items-center justify-between lg:justify-start gap-2"
            >
                <button
                    type="button"
                    @click="isInspectorCollapsed = false"
                    title="Mở rộng bảng thuộc tính"
                    class="size-8 rounded-xl bg-[#f1f5f9] hover:bg-primary/10 text-slate-600 hover:text-primary flex items-center justify-center transition-all"
                >
                    <span class="material-symbols-outlined text-base">chevron_left</span>
                </button>
                <div class="flex lg:flex-col items-center gap-1.5">
                    <button
                        type="button"
                        @click="inspectorTab = 'properties'; isInspectorCollapsed = false"
                        title="Thuộc tính"
                        class="size-8 rounded-xl hover:bg-primary/10 text-slate-600 hover:text-primary flex items-center justify-center transition-all"
                    >
                        <span class="material-symbols-outlined text-base">tune</span>
                    </button>
                    <button
                        type="button"
                        @click="inspectorTab = 'sla'; isInspectorCollapsed = false"
                        title="SLA & Nâng cao"
                        class="size-8 rounded-xl hover:bg-primary/10 text-slate-600 hover:text-primary flex items-center justify-center transition-all"
                    >
                        <span class="material-symbols-outlined text-base">schedule</span>
                    </button>
                    <button
                        type="button"
                        @click="inspectorTab = 'validation'; isInspectorCollapsed = false"
                        title="Kiểm lỗi"
                        class="relative size-8 rounded-xl hover:bg-primary/10 text-slate-600 hover:text-primary flex items-center justify-center transition-all"
                    >
                        <span class="material-symbols-outlined text-base">fact_check</span>
                        <span
                            v-if="validationIssues.length > 0"
                            class="absolute -top-1 -right-1 size-4 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center"
                        >
                            {{ validationIssues.length }}
                        </span>
                    </button>
                </div>
            </div>

            <!-- RIGHT INSPECTOR PANEL (EXPANDED) -->
            <div
                v-else
                class="w-full lg:w-[310px] shrink-0 min-h-0 bg-white rounded-3xl border border-primary/5 shadow-soft p-4 flex flex-col gap-3"
            >
                <!-- 3 Tabs + Collapse Button -->
                <div class="flex items-center gap-1.5 shrink-0">
                    <div class="flex-1 flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 h-9 items-center">
                    <button
                        type="button"
                        @click="inspectorTab = 'properties'"
                        class="flex-1 px-2.5 py-1 rounded-lg text-xs font-display font-bold whitespace-nowrap shrink-0 transition-all"
                        :class="
                            inspectorTab === 'properties'
                                ? 'bg-primary text-white shadow-soft'
                                : 'text-slate-600 hover:text-slate-800'
                        "
                    >
                        Thuộc tính
                    </button>
                    <button
                        type="button"
                        @click="inspectorTab = 'sla'"
                        class="flex-1 px-2.5 py-1 rounded-lg text-xs font-display font-bold whitespace-nowrap shrink-0 transition-all"
                        :class="
                            inspectorTab === 'sla'
                                ? 'bg-primary text-white shadow-soft'
                                : 'text-slate-600 hover:text-slate-800'
                        "
                    >
                        SLA & Nâng cao
                    </button>
                    <button
                        type="button"
                        @click="inspectorTab = 'validation'"
                        class="flex-1 px-2.5 py-1 rounded-lg text-xs font-display font-bold whitespace-nowrap shrink-0 transition-all flex items-center justify-center gap-1"
                        :class="
                            inspectorTab === 'validation'
                                ? 'bg-primary text-white shadow-soft'
                                : 'text-slate-600 hover:text-slate-800'
                        "
                    >
                        <span>Kiểm lỗi</span>
                        <span
                            v-if="validationIssues.length > 0"
                            class="px-1.5 rounded-full text-xs font-bold"
                            :class="
                                inspectorTab === 'validation'
                                    ? 'bg-white text-primary'
                                    : 'bg-rose-100 text-rose-600'
                            "
                        >
                            {{ validationIssues.length }}
                        </span>
                    </button>
                    </div>
                    <button
                        type="button"
                        @click="isInspectorCollapsed = true"
                        title="Thu gọn bảng thuộc tính"
                        class="size-8 rounded-xl bg-[#f1f5f9] hover:bg-primary/10 text-slate-600 hover:text-primary flex items-center justify-center shrink-0 transition-all"
                    >
                        <span class="material-symbols-outlined text-base">chevron_right</span>
                    </button>
                </div>

                <!-- Tab 1: Thuộc tính -->
                <div v-if="inspectorTab === 'properties'" class="space-y-3 flex-1 min-h-0 overflow-y-auto scrollbar-none">
                    <div
                        v-if="!selectedNode"
                        class="py-10 text-center space-y-2 bg-[#f8fafc] rounded-2xl border border-dashed border-slate-200 p-4"
                    >
                        <span class="material-symbols-outlined text-3xl text-slate-300">touch_app</span>
                        <p class="text-xs font-bold text-slate-500">
                            Chọn một node trên sơ đồ để chỉnh sửa thuộc tính
                        </p>
                    </div>

                    <template v-else>
                        <div>
                            <label class="block text-xs font-bold text-slate-600 mb-1">Tên hiển thị</label>
                            <input
                                v-model="selectedNode.label"
                                type="text"
                                class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-sm font-bold text-[#1e293b] outline-none focus:bg-white focus:ring-2 focus:ring-primary/30"
                            />
                        </div>

                        <div>
                            <label class="block text-xs font-bold text-slate-600 mb-1">Mô tả</label>
                            <textarea
                                v-model="selectedNode.data.description"
                                rows="2"
                                placeholder="Ghi chú cho bước này..."
                                class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-semibold text-[#1e293b] outline-none focus:bg-white focus:ring-2 focus:ring-primary/30"
                            ></textarea>
                        </div>

                        <!-- Approval & Parallel Config -->
                        <template v-if="selectedNode.type === 'approval' || selectedNode.type === 'parallel'">
                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1">
                                    Chế độ chọn người duyệt
                                </label>
                                <select
                                    v-model="selectedNode.data.approverType"
                                    @change="
                                        selectedNode.data.approverValue =
                                            selectedNode.data.approverType === 'role' ? 'staff' : ''
                                    "
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b] outline-none"
                                >
                                    <option value="role">Theo vai trò (Role)</option>
                                    <option value="user">Người dùng cụ thể (User)</option>
                                </select>
                            </div>

                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1">
                                    {{ selectedNode.data.approverType === 'user' ? 'Tên đăng nhập' : 'Vai trò duyệt' }}
                                </label>
                                <select
                                    v-if="selectedNode.data.approverType !== 'user'"
                                    v-model="selectedNode.data.approverValue"
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b] outline-none"
                                >
                                    <option v-for="r in ROLE_OPTIONS" :key="r.value" :value="r.value">
                                        {{ r.label }}
                                    </option>
                                </select>
                                <input
                                    v-else
                                    v-model="selectedNode.data.approverValue"
                                    type="text"
                                    list="wf-builder-users"
                                    placeholder="Nhập username..."
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b] outline-none"
                                />
                                <datalist id="wf-builder-users">
                                    <option v-for="u in userSuggestions" :key="u.username" :value="u.username">
                                        {{ u.display_name || u.username }}
                                    </option>
                                </datalist>
                            </div>

                            <label class="flex items-start gap-2 cursor-pointer bg-[#f8fafc] p-2.5 rounded-2xl border border-soft-pink">
                                <input
                                    v-model="selectedNode.data.autoSkipIfRequester"
                                    type="checkbox"
                                    class="mt-0.5 rounded text-primary focus:ring-primary"
                                />
                                <span class="text-xs font-semibold text-[#1e293b]">
                                    Tự động bỏ qua nếu người nộp cũng là người duyệt
                                </span>
                            </label>

                            <template v-if="selectedNode.type === 'parallel'">
                                <div class="grid grid-cols-2 gap-2">
                                    <div>
                                        <label class="block text-xs font-bold text-slate-600 mb-1">Chế độ</label>
                                        <select
                                            v-model="selectedNode.data.parallelMode"
                                            class="w-full px-2.5 py-2 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b]"
                                        >
                                            <option value="AND">AND (Tất cả)</option>
                                            <option value="OR">OR (1 người)</option>
                                            <option value="QUORUM">QUORUM (Tối thiểu)</option>
                                        </select>
                                    </div>
                                    <div v-if="selectedNode.data.parallelMode === 'QUORUM'">
                                        <label class="block text-xs font-bold text-slate-600 mb-1">Số phiếu</label>
                                        <input
                                            v-model.number="selectedNode.data.quorumCount"
                                            type="number"
                                            min="1"
                                            class="w-full px-2.5 py-2 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b]"
                                        />
                                    </div>
                                </div>
                            </template>
                        </template>

                        <!-- Condition Config -->
                        <template v-if="selectedNode.type === 'condition' && selectedNode.data.conditionRule">
                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1">Trường kiểm tra</label>
                                <select
                                    :value="selectedNode.data.conditionRule.field"
                                    @change="
                                        onConditionFieldChange(
                                            selectedNode,
                                            ($event.target as HTMLSelectElement).value as BranchField
                                        )
                                    "
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b]"
                                >
                                    <option value="amount">Số tiền (VNĐ)</option>
                                    <option value="payment_type">Loại thanh toán</option>
                                </select>
                            </div>

                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1">Toán tử</label>
                                <select
                                    v-model="selectedNode.data.conditionRule.operator"
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b]"
                                >
                                    <option
                                        v-for="op in selectedNode.data.conditionRule.field === 'amount'
                                            ? AMOUNT_OPERATORS
                                            : TYPE_OPERATORS"
                                        :key="op.value"
                                        :value="op.value"
                                    >
                                        {{ op.label }}
                                    </option>
                                </select>
                            </div>

                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1">Giá trị so sánh</label>
                                <input
                                    v-if="selectedNode.data.conditionRule.field === 'amount'"
                                    v-model.number="selectedNode.data.conditionRule.value"
                                    type="number"
                                    min="0"
                                    step="1000000"
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b]"
                                />
                                <input
                                    v-else
                                    v-model="selectedNode.data.conditionRule.value"
                                    type="text"
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b]"
                                />
                            </div>

                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1">Nhãn điều kiện</label>
                                <input
                                    v-model="selectedNode.data.conditionRule.label"
                                    type="text"
                                    placeholder="VD: Số tiền >= 50.000.000đ"
                                    class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-semibold text-[#1e293b]"
                                />
                            </div>
                        </template>

                        <!-- Notification Config -->
                        <template v-if="selectedNode.type === 'notification'">
                            <div>
                                <label class="block text-xs font-bold text-slate-600 mb-1.5">Kênh thông báo</label>
                                <div class="space-y-1.5">
                                    <label
                                        v-for="ch in NOTIFY_CHANNEL_OPTIONS"
                                        :key="ch"
                                        class="flex items-center gap-2 text-xs font-semibold text-[#1e293b] cursor-pointer"
                                    >
                                        <input
                                            type="checkbox"
                                            :checked="selectedNode.data.notifyChannels?.includes(ch)"
                                            @change="toggleNotifyChannel(selectedNode, ch)"
                                            class="rounded text-primary"
                                        />
                                        <span>{{ ch }}</span>
                                    </label>
                                </div>
                            </div>
                        </template>

                        <div class="pt-3 border-t border-soft-pink">
                            <button
                                type="button"
                                @click="deleteSelectedNode"
                                :disabled="isLocked"
                                class="w-full h-8 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5"
                            >
                                <span class="material-symbols-outlined text-base">delete</span>
                                Xóa bước này
                            </button>
                        </div>
                    </template>
                </div>

                <!-- Tab 2: SLA & Nâng cao -->
                <div v-else-if="inspectorTab === 'sla'" class="space-y-3 flex-1 min-h-0 overflow-y-auto scrollbar-none">
                    <div
                        v-if="!selectedNode"
                        class="py-10 text-center bg-[#f8fafc] rounded-2xl border border-dashed border-slate-200 p-4"
                    >
                        <p class="text-xs font-bold text-slate-500">Chọn một node để cấu hình SLA</p>
                    </div>
                    <template v-else>
                        <div>
                            <label class="block text-xs font-bold text-slate-600 mb-1">Thời hạn SLA (giờ)</label>
                            <input
                                v-model.number="selectedNode.data.slaHours"
                                type="number"
                                min="1"
                                placeholder="24"
                                class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-sm font-bold text-[#1e293b] outline-none"
                            />
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-slate-600 mb-1">
                                Hành động khi quá hạn SLA
                            </label>
                            <select
                                v-model="selectedNode.data.slaAction"
                                class="w-full px-3 py-2 bg-[#f1f5f9] rounded-2xl text-xs font-bold text-[#1e293b] outline-none"
                            >
                                <option v-for="act in SLA_ACTIONS" :key="act.value" :value="act.value">
                                    {{ act.label }}
                                </option>
                            </select>
                        </div>
                        <div class="pt-2 border-t border-soft-pink">
                            <label class="inline-flex items-center gap-2 cursor-pointer text-xs font-bold text-[#1e293b]">
                                <input v-model="draft.is_active" type="checkbox" class="rounded text-primary" />
                                <span>Kích hoạt quy trình này</span>
                            </label>
                        </div>
                    </template>
                </div>

                <!-- Tab 3: Kiểm lỗi -->
                <div v-else class="space-y-2.5 flex-1 min-h-0 overflow-y-auto scrollbar-none">
                    <button
                        type="button"
                        @click="runValidation(true)"
                        class="w-full h-8 bg-primary/10 text-primary border border-primary/20 rounded-xl text-xs font-bold hover:bg-primary/20 transition-all"
                    >
                        Chạy kiểm tra lại
                    </button>

                    <div
                        v-if="validationIssues.length === 0"
                        class="p-4 rounded-2xl bg-teal-50 border border-teal-200 text-teal-700 text-xs font-bold flex items-center gap-2"
                    >
                        <span class="material-symbols-outlined text-lg">check_circle</span>
                        <span>Sơ đồ hợp lệ! Sẵn sàng xuất bản.</span>
                    </div>

                    <div
                        v-for="(issue, idx) in validationIssues"
                        :key="idx"
                        @click="focusNode(issue.nodeId)"
                        class="p-3 rounded-2xl border text-xs font-semibold cursor-pointer transition-all"
                        :class="
                            issue.severity === 'error'
                                ? 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100/70'
                                : 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100/70'
                        "
                    >
                        <div class="flex items-start gap-1.5">
                            <span class="material-symbols-outlined text-base shrink-0">
                                {{ issue.severity === 'error' ? 'error' : 'warning' }}
                            </span>
                            <span>{{ issue.message }}</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
