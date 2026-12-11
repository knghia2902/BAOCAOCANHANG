<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import WorkflowDiagram from './WorkflowDiagram.vue';
import { PaymentWorkflowService } from '@/services/workflow/PaymentWorkflowService';
import { authStore } from '@/stores/auth';
import { supabase } from '@/supabase';
import type {
    ApprovalWorkflow,
    BranchField,
    BranchOperator,
    BranchRule,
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
    { value: 'in', label: 'Thuộc danh sách (cách nhau dấu phẩy)' }
];

const PAYMENT_TYPE_PRESETS = [
    { value: 'general', label: 'Thanh toán chung (general)' },
    { value: 'advance', label: 'Tạm ứng (advance)' },
    { value: 'supplier', label: 'Nhà cung cấp (supplier)' },
    { value: 'salary', label: 'Lương / Thưởng (salary)' },
    { value: 'expense', label: 'Chi phí vận hành (expense)' }
];

const internalWorkflows = ref<ApprovalWorkflow[]>([]);
const isFetching = ref(false);
const isSaving = ref(false);
const selectedId = ref<string | null>(null);
const isCreatingNew = ref(false);
const confirmDeleteId = ref<string | null>(null);
const highlightedStepId = ref<string | null>(null);

const feedbackMessage = ref<{ type: 'success' | 'error'; text: string } | null>(null);
const userSuggestions = ref<{ username: string; display_name?: string; role?: string }[]>([]);

// Live diagram preview simulation inputs
const previewAmount = ref<number>(50000000);
const previewPaymentType = ref<string>('general');

function createUniqueId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function createEmptyStep(order: number): WorkflowStep {
    return {
        id: createUniqueId('step'),
        name: `Bước ${order}`,
        order,
        approverType: 'role',
        approverValue: 'staff',
        description: '',
        slaHours: 24,
        branches: []
    };
}

function createEmptyDraft(): ApprovalWorkflow {
    return {
        id: '',
        name: 'Quy trình duyệt mới',
        description: '',
        module: 'payment_request',
        is_active: true,
        is_default: false,
        steps: [createEmptyStep(1)]
    };
}

const draft = ref<ApprovalWorkflow>(createEmptyDraft());

const workflowList = computed<ApprovalWorkflow[]>(() => {
    return props.workflows !== undefined ? props.workflows : internalWorkflows.value;
});

function cloneWorkflow(w: ApprovalWorkflow): ApprovalWorkflow {
    return {
        ...w,
        steps: (w.steps || [])
            .slice()
            .sort((a, b) => a.order - b.order)
            .map((step, index) => ({
                ...step,
                order: index + 1,
                branches: (step.branches || []).map(rule => ({ ...rule }))
            }))
    };
}

function selectWorkflow(w: ApprovalWorkflow) {
    isCreatingNew.value = false;
    confirmDeleteId.value = null;
    feedbackMessage.value = null;
    selectedId.value = w.id;
    draft.value = cloneWorkflow(w);
}

function startNewWorkflow() {
    isCreatingNew.value = true;
    confirmDeleteId.value = null;
    feedbackMessage.value = null;
    selectedId.value = null;
    draft.value = createEmptyDraft();
}

function resetDraft() {
    feedbackMessage.value = null;
    if (isCreatingNew.value) {
        draft.value = createEmptyDraft();
        return;
    }
    const found = workflowList.value.find(w => w.id === selectedId.value);
    if (found) {
        draft.value = cloneWorkflow(found);
    }
}

async function loadWorkflows() {
    isFetching.value = true;
    try {
        const list = await PaymentWorkflowService.getWorkflows();
        internalWorkflows.value = list;
        if (!selectedId.value && !isCreatingNew.value && list.length > 0 && list[0]) {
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
    } catch (_) {
        // Optional helper list; ignore if unavailable
    }
}

watch(
    () => props.workflows,
    newList => {
        if (newList && newList.length > 0 && !isCreatingNew.value) {
            const current = newList.find(w => w.id === selectedId.value) || newList[0];
            if (current) {
                selectWorkflow(current);
            }
        }
    },
    { immediate: true }
);

onMounted(() => {
    if (props.workflows === undefined) {
        loadWorkflows();
    }
    loadUserSuggestions();
});

// =========================================================================
// STEP & BRANCH MANIPULATION
// =========================================================================

function reindexSteps() {
    draft.value.steps.forEach((step, idx) => {
        step.order = idx + 1;
    });
}

function addStep() {
    const nextOrder = draft.value.steps.length + 1;
    const newStep = createEmptyStep(nextOrder);
    draft.value.steps.push(newStep);
    highlightedStepId.value = newStep.id;
}

function removeStep(index: number) {
    if (draft.value.steps.length <= 1) return;
    const removed = draft.value.steps[index];
    draft.value.steps.splice(index, 1);
    if (removed) {
        // Clean up any branch rules pointing to the deleted step
        draft.value.steps.forEach(s => {
            s.branches = (s.branches || []).filter(
                b => !(b.targetType === 'step' && b.targetStepId === removed.id)
            );
        });
    }
    reindexSteps();
}

function moveStep(index: number, direction: -1 | 1) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= draft.value.steps.length) return;
    const temp = draft.value.steps[index]!;
    draft.value.steps[index] = draft.value.steps[targetIdx]!;
    draft.value.steps[targetIdx] = temp;
    reindexSteps();
}

function onApproverTypeChange(step: WorkflowStep) {
    step.approverValue = step.approverType === 'role' ? 'staff' : '';
}

function addBranchRule(step: WorkflowStep) {
    if (!Array.isArray(step.branches)) {
        step.branches = [];
    }
    const otherStep = draft.value.steps.find(s => s.id !== step.id);
    step.branches.push({
        id: createUniqueId('rule'),
        field: 'amount',
        operator: 'gte',
        value: 50000000,
        targetType: otherStep ? 'step' : 'approve',
        targetStepId: otherStep ? otherStep.id : null,
        label: ''
    });
}

function removeBranchRule(step: WorkflowStep, ruleIndex: number) {
    step.branches.splice(ruleIndex, 1);
}

function onBranchFieldChange(rule: BranchRule, newField: BranchField) {
    rule.field = newField;
    if (newField === 'amount') {
        rule.operator = 'gte';
        rule.value = 50000000;
    } else {
        rule.operator = 'eq';
        rule.value = 'advance';
    }
}

function onBranchTargetTypeChange(rule: BranchRule, stepId: string) {
    if (rule.targetType !== 'step') {
        rule.targetStepId = null;
    } else if (!rule.targetStepId) {
        const other = draft.value.steps.find(s => s.id !== stepId);
        rule.targetStepId = other ? other.id : null;
    }
}

function getOtherSteps(currentStepId: string): WorkflowStep[] {
    return draft.value.steps.filter(s => s.id !== currentStepId);
}

function handleDiagramSelectStep(step: WorkflowStep) {
    highlightedStepId.value = step.id;
    const el = document.getElementById(`builder-step-${step.id}`);
    if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

// =========================================================================
// SAVE / DUPLICATE / DELETE / SET DEFAULT
// =========================================================================

function validateDraft(): string | null {
    if (!draft.value.name.trim()) {
        return 'Vui lòng nhập tên quy trình phê duyệt.';
    }
    if (!draft.value.steps || draft.value.steps.length === 0) {
        return 'Quy trình phải có ít nhất 1 bước phê duyệt.';
    }
    for (let i = 0; i < draft.value.steps.length; i++) {
        const step = draft.value.steps[i]!;
        if (!step.name.trim()) {
            return `Bước ${i + 1} chưa có tên bước.`;
        }
        if (!String(step.approverValue || '').trim()) {
            return `Bước ${i + 1} ("${step.name}") chưa chọn người hoặc vai trò duyệt.`;
        }
        for (const rule of step.branches || []) {
            if (rule.targetType === 'step' && !rule.targetStepId) {
                return `Quy tắc rẽ nhánh ở Bước ${i + 1} chưa chọn bước đích.`;
            }
        }
    }
    return null;
}

async function saveWorkflow() {
    feedbackMessage.value = null;
    const validationError = validateDraft();
    if (validationError) {
        feedbackMessage.value = { type: 'error', text: validationError };
        return;
    }

    isSaving.value = true;
    try {
        reindexSteps();
        const payload = {
            name: draft.value.name.trim(),
            description: draft.value.description?.trim() || null,
            module: 'payment_request',
            is_active: Boolean(draft.value.is_active),
            is_default: Boolean(draft.value.is_default),
            steps: draft.value.steps.map((s, idx) => ({
                ...s,
                order: idx + 1,
                name: s.name.trim(),
                approverValue: String(s.approverValue).trim(),
                slaHours: s.slaHours ? Number(s.slaHours) : undefined,
                branches: (s.branches || []).map(b => ({
                    ...b,
                    value:
                        b.field === 'amount' && b.operator !== 'in'
                            ? Number(b.value)
                            : b.value
                }))
            }))
        };

        let result: ApprovalWorkflow | null = null;
        if (isCreatingNew.value || !draft.value.id) {
            result = await PaymentWorkflowService.createWorkflow({
                ...payload,
                created_by: authStore.user || 'admin'
            });
        } else {
            result = await PaymentWorkflowService.updateWorkflow(draft.value.id, payload);
        }

        if (!result) {
            feedbackMessage.value = {
                type: 'error',
                text: 'Không thể lưu quy trình. Vui lòng kiểm tra kết nối Supabase hoặc migration SQL.'
            };
            return;
        }

        isCreatingNew.value = false;
        selectedId.value = result.id;
        draft.value = cloneWorkflow(result);
        feedbackMessage.value = { type: 'success', text: 'Đã lưu quy trình phê duyệt thành công!' };

        if (props.workflows === undefined) {
            await loadWorkflows();
        }
        emit('saved', result);
        emit('refresh');
    } finally {
        isSaving.value = false;
    }
}

async function duplicateWorkflow(w: ApprovalWorkflow) {
    feedbackMessage.value = null;
    isSaving.value = true;
    try {
        const idMap = new Map<string, string>();
        const clonedSteps: WorkflowStep[] = (w.steps || []).map((s, idx) => {
            const newStepId = createUniqueId(`step_${idx + 1}`);
            idMap.set(s.id, newStepId);
            return {
                ...s,
                id: newStepId,
                order: idx + 1,
                branches: (s.branches || []).map(b => ({ ...b, id: createUniqueId('rule') }))
            };
        });

        // Remap targetStepId to new cloned step IDs
        clonedSteps.forEach(s => {
            s.branches.forEach(b => {
                if (b.targetType === 'step' && b.targetStepId && idMap.has(b.targetStepId)) {
                    b.targetStepId = idMap.get(b.targetStepId)!;
                }
            });
        });

        const created = await PaymentWorkflowService.createWorkflow({
            name: `${w.name} (Bản sao)`,
            description: w.description || null,
            module: w.module || 'payment_request',
            is_active: true,
            is_default: false,
            steps: clonedSteps,
            created_by: authStore.user || 'admin'
        });

        if (!created) {
            feedbackMessage.value = { type: 'error', text: 'Không thể nhân bản quy trình.' };
            return;
        }

        feedbackMessage.value = { type: 'success', text: `Đã nhân bản "${w.name}".` };
        if (props.workflows === undefined) {
            await loadWorkflows();
        }
        selectWorkflow(created);
        emit('saved', created);
        emit('refresh');
    } finally {
        isSaving.value = false;
    }
}

async function handleSetDefault(w: ApprovalWorkflow) {
    feedbackMessage.value = null;
    isSaving.value = true;
    try {
        const ok = await PaymentWorkflowService.setDefaultWorkflow(w.id);
        if (!ok) {
            feedbackMessage.value = { type: 'error', text: 'Không thể đặt làm quy trình mặc định.' };
            return;
        }
        feedbackMessage.value = { type: 'success', text: `Đã đặt "${w.name}" làm quy trình mặc định.` };
        if (props.workflows === undefined) {
            await loadWorkflows();
        }
        emit('default-changed', w.id);
        emit('refresh');
    } finally {
        isSaving.value = false;
    }
}

async function handleDelete(w: ApprovalWorkflow) {
    if (workflowList.value.length <= 1) {
        feedbackMessage.value = { type: 'error', text: 'Không thể xóa quy trình duy nhất còn lại.' };
        confirmDeleteId.value = null;
        return;
    }

    isSaving.value = true;
    try {
        const ok = await PaymentWorkflowService.deleteWorkflow(w.id);
        confirmDeleteId.value = null;
        if (!ok) {
            feedbackMessage.value = { type: 'error', text: 'Không thể xóa quy trình này.' };
            return;
        }
        feedbackMessage.value = { type: 'success', text: `Đã xóa quy trình "${w.name}".` };
        if (selectedId.value === w.id) {
            selectedId.value = null;
        }
        if (props.workflows === undefined) {
            await loadWorkflows();
        }
        emit('deleted', w.id);
        emit('refresh');
    } finally {
        isSaving.value = false;
    }
}
</script>

<template>
    <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <!-- Left Column: Workflow List -->
        <div class="xl:col-span-4 bg-white rounded-[2rem] border border-primary/5 shadow-soft p-5 space-y-4">
            <div class="flex items-center justify-between gap-3">
                <div>
                    <h3 class="text-xl font-display font-black text-[#1e293b]">Quy trình duyệt</h3>
                    <p class="text-xs font-semibold text-slate-500">
                        {{ workflowList.length }} quy trình đã cấu hình
                    </p>
                </div>
                <button
                    type="button"
                    @click="startNewWorkflow"
                    class="h-8 px-3.5 bg-primary text-white text-xs font-bold rounded-full shadow-[0_3px_0_0_#6495ed] hover:translate-y-[1px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[3px] active:shadow-none transition-all flex items-center gap-1.5 shrink-0"
                >
                    <span class="material-symbols-outlined text-base">add</span>
                    Tạo mới
                </button>
            </div>

            <div v-if="loading || isFetching" class="py-8 text-center text-xs font-semibold text-slate-400">
                Đang tải danh sách quy trình...
            </div>

            <div v-else class="space-y-2.5 max-h-[600px] overflow-y-auto scrollbar-none pr-0.5">
                <div
                    v-for="wf in workflowList"
                    :key="wf.id"
                    @click="selectWorkflow(wf)"
                    class="rounded-2xl border-2 p-3.5 cursor-pointer transition-all"
                    :class="
                        !isCreatingNew && selectedId === wf.id
                            ? 'bg-primary/5 border-primary shadow-sm'
                            : 'bg-[#f8fafc] border-soft-pink hover:border-primary/40 hover:bg-white'
                    "
                >
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-1.5 mb-1">
                                <span
                                    v-if="wf.is_default"
                                    class="px-2 py-0.5 rounded-xl bg-primary text-white text-xs font-bold"
                                >
                                    Mặc định
                                </span>
                                <span
                                    class="px-2 py-0.5 rounded-xl text-xs font-bold"
                                    :class="
                                        wf.is_active
                                            ? 'bg-teal-50 text-teal-600 border border-teal-200'
                                            : 'bg-slate-100 text-slate-500 border border-slate-200'
                                    "
                                >
                                    {{ wf.is_active ? 'Đang bật' : 'Tạm tắt' }}
                                </span>
                                <span class="px-2 py-0.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">
                                    {{ wf.steps?.length || 0 }} bước
                                </span>
                            </div>
                            <h4 class="text-sm font-display font-black text-[#1e293b] truncate">
                                {{ wf.name }}
                            </h4>
                            <p v-if="wf.description" class="text-xs font-semibold text-slate-500 mt-0.5 line-clamp-2">
                                {{ wf.description }}
                            </p>
                        </div>
                    </div>

                    <!-- Row Actions -->
                    <div class="flex flex-wrap items-center gap-1.5 mt-3 pt-2.5 border-t border-slate-200/70" @click.stop>
                        <button
                            v-if="!wf.is_default"
                            type="button"
                            @click="handleSetDefault(wf)"
                            :disabled="isSaving"
                            class="h-7 px-2.5 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1"
                        >
                            <span class="material-symbols-outlined text-sm">star</span>
                            Mặc định
                        </button>
                        <button
                            type="button"
                            @click="duplicateWorkflow(wf)"
                            :disabled="isSaving"
                            class="h-7 px-2.5 bg-white text-slate-600 border border-slate-200 text-xs font-bold rounded-[8px] hover:border-primary hover:text-primary active:scale-[0.98] transition-all flex items-center gap-1"
                        >
                            <span class="material-symbols-outlined text-sm">content_copy</span>
                            Nhân bản
                        </button>

                        <template v-if="confirmDeleteId === wf.id">
                            <button
                                type="button"
                                @click="handleDelete(wf)"
                                :disabled="isSaving"
                                class="h-7 px-2.5 bg-rose-600 text-white text-xs font-bold rounded-[8px] hover:bg-rose-700 transition-all"
                            >
                                Xác nhận xóa
                            </button>
                            <button
                                type="button"
                                @click="confirmDeleteId = null"
                                class="h-7 px-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-[8px] hover:bg-slate-200 transition-all"
                            >
                                Hủy
                            </button>
                        </template>
                        <button
                            v-else-if="workflowList.length > 1"
                            type="button"
                            @click="confirmDeleteId = wf.id"
                            class="h-7 px-2.5 bg-red-50 text-red-600 border border-red-200 text-xs font-bold rounded-[8px] hover:bg-red-100 active:scale-[0.98] transition-all flex items-center gap-1 ml-auto"
                        >
                            <span class="material-symbols-outlined text-sm">delete</span>
                            Xóa
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Right Column: Designer + Live Preview -->
        <div class="xl:col-span-8 space-y-5">
            <!-- Editor Card -->
            <div class="bg-white rounded-[2rem] border border-primary/5 shadow-soft p-5 sm:p-6 space-y-5">
                <div class="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-soft-pink">
                    <div>
                        <span class="text-xs font-bold text-primary uppercase tracking-wider">
                            {{ isCreatingNew ? 'Tạo quy trình mới' : 'Chỉnh sửa quy trình' }}
                        </span>
                        <h3 class="text-xl font-display font-black text-[#1e293b]">
                            {{ draft.name || 'Quy trình chưa đặt tên' }}
                        </h3>
                    </div>

                    <div class="flex items-center gap-3">
                        <label class="inline-flex items-center gap-2 cursor-pointer select-none bg-[#f1f5f9] px-3 py-1.5 rounded-2xl">
                            <input
                                v-model="draft.is_active"
                                type="checkbox"
                                class="rounded text-primary focus:ring-primary"
                            />
                            <span class="text-xs font-bold text-[#1e293b]">Kích hoạt</span>
                        </label>
                        <label class="inline-flex items-center gap-2 cursor-pointer select-none bg-[#f1f5f9] px-3 py-1.5 rounded-2xl">
                            <input
                                v-model="draft.is_default"
                                type="checkbox"
                                class="rounded text-primary focus:ring-primary"
                            />
                            <span class="text-xs font-bold text-[#1e293b]">Đặt mặc định</span>
                        </label>
                    </div>
                </div>

                <!-- Feedback Banner -->
                <div
                    v-if="feedbackMessage"
                    class="rounded-2xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-2 border"
                    :class="
                        feedbackMessage.type === 'success'
                            ? 'bg-teal-50 text-teal-600 border-teal-200'
                            : 'bg-rose-50 text-rose-600 border-rose-200'
                    "
                >
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-base">
                            {{ feedbackMessage.type === 'success' ? 'check_circle' : 'error' }}
                        </span>
                        <span>{{ feedbackMessage.text }}</span>
                    </div>
                    <button type="button" @click="feedbackMessage = null" class="opacity-70 hover:opacity-100">
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                <!-- Metadata Inputs -->
                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label class="block text-xs font-bold text-[#1e293b] mb-1.5">
                            Tên quy trình <span class="text-rose-600">*</span>
                        </label>
                        <input
                            v-model="draft.name"
                            type="text"
                            placeholder="VD: Quy trình duyệt chi phí vận tải"
                            class="w-full px-4 py-2.5 bg-[#f1f5f9] border border-transparent focus:border-primary focus:bg-white rounded-2xl text-sm font-bold text-[#1e293b] outline-none transition-all"
                        />
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-[#1e293b] mb-1.5">Mô tả ngắn</label>
                        <input
                            v-model="draft.description"
                            type="text"
                            placeholder="Mô tả phạm vi áp dụng của quy trình..."
                            class="w-full px-4 py-2.5 bg-[#f1f5f9] border border-transparent focus:border-primary focus:bg-white rounded-2xl text-sm font-bold text-[#1e293b] outline-none transition-all"
                        />
                    </div>
                </div>

                <!-- Steps Builder -->
                <div class="space-y-3">
                    <div class="flex items-center justify-between gap-3">
                        <h4 class="text-base font-display font-black text-[#1e293b] flex items-center gap-2">
                            <span class="material-symbols-outlined text-primary">linear_scale</span>
                            Các bước phê duyệt ({{ draft.steps.length }})
                        </h4>
                        <button
                            type="button"
                            @click="addStep"
                            class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5"
                        >
                            <span class="material-symbols-outlined text-sm">add</span>
                            Thêm bước
                        </button>
                    </div>

                    <datalist id="workflow-user-suggestions">
                        <option
                            v-for="u in userSuggestions"
                            :key="u.username"
                            :value="u.username"
                        >
                            {{ u.display_name || u.username }} ({{ u.role || 'staff' }})
                        </option>
                    </datalist>

                    <div class="space-y-3">
                        <div
                            v-for="(step, sIdx) in draft.steps"
                            :id="`builder-step-${step.id}`"
                            :key="step.id"
                            class="rounded-2xl bg-[#f8fafc] border-2 p-4 space-y-3.5 transition-all"
                            :class="
                                highlightedStepId === step.id
                                    ? 'border-primary bg-primary/[0.02]'
                                    : 'border-soft-pink'
                            "
                        >
                            <!-- Step Card Header -->
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="px-3 py-1 rounded-xl bg-primary text-white text-xs font-display font-black">
                                        Bước {{ sIdx + 1 }}
                                    </span>
                                    <span class="text-sm font-display font-black text-[#1e293b]">
                                        {{ step.name || 'Chưa đặt tên' }}
                                    </span>
                                </div>

                                <div class="flex items-center gap-1.5">
                                    <button
                                        type="button"
                                        :disabled="sIdx === 0"
                                        @click="moveStep(sIdx, -1)"
                                        title="Di chuyển lên"
                                        class="size-8 rounded-full bg-white border border-slate-200 text-slate-600 hover:border-primary hover:text-primary disabled:opacity-40 flex items-center justify-center transition-all"
                                    >
                                        <span class="material-symbols-outlined text-base">arrow_upward</span>
                                    </button>
                                    <button
                                        type="button"
                                        :disabled="sIdx === draft.steps.length - 1"
                                        @click="moveStep(sIdx, 1)"
                                        title="Di chuyển xuống"
                                        class="size-8 rounded-full bg-white border border-slate-200 text-slate-600 hover:border-primary hover:text-primary disabled:opacity-40 flex items-center justify-center transition-all"
                                    >
                                        <span class="material-symbols-outlined text-base">arrow_downward</span>
                                    </button>
                                    <button
                                        type="button"
                                        :disabled="draft.steps.length <= 1"
                                        @click="removeStep(sIdx)"
                                        title="Xóa bước"
                                        class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 disabled:opacity-40 flex items-center justify-center transition-all active:scale-95"
                                    >
                                        <span class="material-symbols-outlined text-base">delete</span>
                                    </button>
                                </div>
                            </div>

                            <!-- Step Config Fields -->
                            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                <div class="sm:col-span-2">
                                    <label class="block text-xs font-bold text-slate-600 mb-1">Tên bước</label>
                                    <input
                                        v-model="step.name"
                                        type="text"
                                        placeholder="VD: Kế toán kiểm tra"
                                        class="w-full px-3.5 py-2 bg-white border border-slate-200 focus:border-primary rounded-2xl text-sm font-bold text-[#1e293b] outline-none"
                                    />
                                </div>

                                <div>
                                    <label class="block text-xs font-bold text-slate-600 mb-1">Kiểu người duyệt</label>
                                    <select
                                        v-model="step.approverType"
                                        @change="onApproverTypeChange(step)"
                                        class="w-full px-3.5 py-2 bg-white border border-slate-200 focus:border-primary rounded-2xl text-sm font-bold text-[#1e293b] outline-none"
                                    >
                                        <option value="role">Theo vai trò</option>
                                        <option value="user">Tài khoản cụ thể</option>
                                    </select>
                                </div>

                                <div>
                                    <label class="block text-xs font-bold text-slate-600 mb-1">
                                        {{ step.approverType === 'role' ? 'Vai trò duyệt' : 'Tên đăng nhập' }}
                                    </label>
                                    <select
                                        v-if="step.approverType === 'role'"
                                        v-model="step.approverValue"
                                        class="w-full px-3.5 py-2 bg-white border border-slate-200 focus:border-primary rounded-2xl text-sm font-bold text-[#1e293b] outline-none"
                                    >
                                        <option v-for="r in ROLE_OPTIONS" :key="r.value" :value="r.value">
                                            {{ r.label }}
                                        </option>
                                    </select>
                                    <input
                                        v-else
                                        v-model="step.approverValue"
                                        type="text"
                                        list="workflow-user-suggestions"
                                        placeholder="Nhập username..."
                                        class="w-full px-3.5 py-2 bg-white border border-slate-200 focus:border-primary rounded-2xl text-sm font-bold text-[#1e293b] outline-none"
                                    />
                                </div>
                            </div>

                            <div class="grid grid-cols-1 sm:grid-cols-4 gap-3">
                                <div class="sm:col-span-3">
                                    <label class="block text-xs font-bold text-slate-600 mb-1">Mô tả nhiệm vụ (tùy chọn)</label>
                                    <input
                                        v-model="step.description"
                                        type="text"
                                        placeholder="Hướng dẫn kiểm tra ở bước này..."
                                        class="w-full px-3.5 py-2 bg-white border border-slate-200 focus:border-primary rounded-2xl text-xs font-semibold text-[#1e293b] outline-none"
                                    />
                                </div>
                                <div>
                                    <label class="block text-xs font-bold text-slate-600 mb-1">SLA (giờ)</label>
                                    <input
                                        v-model.number="step.slaHours"
                                        type="number"
                                        min="1"
                                        placeholder="24"
                                        class="w-full px-3.5 py-2 bg-white border border-slate-200 focus:border-primary rounded-2xl text-sm font-bold text-[#1e293b] outline-none"
                                    />
                                </div>
                            </div>

                            <!-- Branching Rules -->
                            <div class="pt-2.5 border-t border-slate-200/80 space-y-2">
                                <div class="flex items-center justify-between gap-2">
                                    <span class="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                                        <span class="material-symbols-outlined text-sm text-primary">call_split</span>
                                        Quy tắc rẽ nhánh sau bước này ({{ step.branches?.length || 0 }})
                                    </span>
                                    <button
                                        type="button"
                                        @click="addBranchRule(step)"
                                        class="h-7 px-2.5 bg-white border border-primary/20 text-primary text-xs font-bold rounded-[8px] hover:bg-primary/5 transition-all flex items-center gap-1"
                                    >
                                        <span class="material-symbols-outlined text-sm">add</span>
                                        Thêm nhánh
                                    </button>
                                </div>

                                <div
                                    v-if="!step.branches || step.branches.length === 0"
                                    class="text-xs font-semibold text-slate-400 italic"
                                >
                                    Không có nhánh rẽ — mặc định chuyển sang bước tiếp theo (hoặc hoàn tất nếu là bước cuối).
                                </div>

                                <div
                                    v-for="(rule, rIdx) in step.branches"
                                    :key="rule.id"
                                    class="rounded-xl bg-white border border-slate-200 p-3 space-y-2.5"
                                >
                                    <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                                        <div class="sm:col-span-3">
                                            <label class="block text-xs font-bold text-slate-500 mb-1">Nếu</label>
                                            <select
                                                :value="rule.field"
                                                @change="onBranchFieldChange(rule, ($event.target as HTMLSelectElement).value as BranchField)"
                                                class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                                            >
                                                <option value="amount">Số tiền (VNĐ)</option>
                                                <option value="payment_type">Loại thanh toán</option>
                                            </select>
                                        </div>

                                        <div class="sm:col-span-3">
                                            <label class="block text-xs font-bold text-slate-500 mb-1">Điều kiện</label>
                                            <select
                                                v-model="rule.operator"
                                                class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                                            >
                                                <option
                                                    v-for="op in rule.field === 'amount' ? AMOUNT_OPERATORS : TYPE_OPERATORS"
                                                    :key="op.value"
                                                    :value="op.value"
                                                >
                                                    {{ op.label }}
                                                </option>
                                            </select>
                                        </div>

                                        <div class="sm:col-span-3">
                                            <label class="block text-xs font-bold text-slate-500 mb-1">Giá trị</label>
                                            <input
                                                v-if="rule.field === 'amount'"
                                                v-model.number="rule.value"
                                                type="number"
                                                min="0"
                                                step="1000000"
                                                class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                                            />
                                            <input
                                                v-else
                                                v-model="rule.value"
                                                type="text"
                                                list="payment-type-presets"
                                                placeholder="advance, supplier..."
                                                class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                                            />
                                        </div>

                                        <div class="sm:col-span-3 flex items-center gap-1.5">
                                            <div class="flex-1 min-w-0">
                                                <label class="block text-xs font-bold text-slate-500 mb-1">Thì</label>
                                                <select
                                                    v-model="rule.targetType"
                                                    @change="onBranchTargetTypeChange(rule, step.id)"
                                                    class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                                                >
                                                    <option value="step">Chuyển tới bước</option>
                                                    <option value="approve">Hoàn tất duyệt</option>
                                                    <option value="reject">Từ chối luôn</option>
                                                </select>
                                            </div>
                                            <button
                                                type="button"
                                                @click="removeBranchRule(step, rIdx)"
                                                title="Xóa quy tắc"
                                                class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 flex items-center justify-center shrink-0 mt-5 transition-all"
                                            >
                                                <span class="material-symbols-outlined text-sm">close</span>
                                            </button>
                                        </div>
                                    </div>

                                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                        <div v-if="rule.targetType === 'step'">
                                            <label class="block text-xs font-bold text-slate-500 mb-1">Bước đích</label>
                                            <select
                                                v-model="rule.targetStepId"
                                                class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-bold text-[#1e293b] outline-none"
                                            >
                                                <option
                                                    v-for="target in getOtherSteps(step.id)"
                                                    :key="target.id"
                                                    :value="target.id"
                                                >
                                                    Bước {{ target.order }}: {{ target.name }}
                                                </option>
                                            </select>
                                        </div>
                                        <div :class="rule.targetType === 'step' ? '' : 'sm:col-span-2'">
                                            <label class="block text-xs font-bold text-slate-500 mb-1">Nhãn hiển thị (tùy chọn)</label>
                                            <input
                                                v-model="rule.label"
                                                type="text"
                                                placeholder="VD: Số tiền >= 50tr -> Giám đốc duyệt"
                                                class="w-full px-2.5 py-1.5 bg-[#f1f5f9] rounded-xl text-xs font-semibold text-[#1e293b] outline-none"
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <datalist id="payment-type-presets">
                        <option v-for="pt in PAYMENT_TYPE_PRESETS" :key="pt.value" :value="pt.value">
                            {{ pt.label }}
                        </option>
                    </datalist>
                </div>

                <!-- Footer Save Actions -->
                <div class="flex flex-wrap items-center justify-end gap-3 pt-4 border-t border-soft-pink">
                    <button
                        type="button"
                        @click="resetDraft"
                        :disabled="isSaving"
                        class="px-5 py-2.5 bg-white border border-primary/10 hover:border-primary text-primary font-bold text-sm rounded-2xl hover:bg-primary/5 active:scale-95 transition-all shadow-sm"
                    >
                        Khôi phục
                    </button>
                    <button
                        type="button"
                        @click="saveWorkflow"
                        :disabled="isSaving"
                        class="px-6 py-2.5 bg-primary text-white font-bold text-sm rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all disabled:opacity-60 flex items-center gap-2"
                    >
                        <span class="material-symbols-outlined text-lg">save</span>
                        {{ isSaving ? 'Đang lưu...' : 'Lưu quy trình' }}
                    </button>
                </div>
            </div>

            <!-- Live Preview Card -->
            <div class="bg-white rounded-[2rem] border border-primary/5 shadow-soft p-5 sm:p-6 space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h3 class="text-xl font-display font-black text-[#1e293b]">Xem trước sơ đồ trực tiếp</h3>
                        <p class="text-xs font-semibold text-slate-500">
                            Nhập số tiền và loại thanh toán giả lập để kiểm tra nhánh rẽ tự động
                        </p>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <div class="flex items-center gap-1.5 bg-[#f1f5f9] px-3 py-1.5 rounded-2xl">
                            <span class="text-xs font-bold text-slate-600">Số tiền thử:</span>
                            <input
                                v-model.number="previewAmount"
                                type="number"
                                min="0"
                                step="5000000"
                                class="w-32 bg-white px-2.5 py-1 rounded-xl text-xs font-bold text-[#1e293b] border border-slate-200 outline-none focus:border-primary"
                            />
                        </div>
                        <select
                            v-model="previewPaymentType"
                            class="bg-[#f1f5f9] px-3 py-2 rounded-2xl text-xs font-bold text-[#1e293b] outline-none"
                        >
                            <option v-for="pt in PAYMENT_TYPE_PRESETS" :key="pt.value" :value="pt.value">
                                {{ pt.label }}
                            </option>
                        </select>
                    </div>
                </div>

                <WorkflowDiagram
                    :workflow="draft"
                    :request="{ amount: previewAmount || 0, payment_type: previewPaymentType }"
                    @select-step="handleDiagramSelectStep"
                />
            </div>
        </div>
    </div>
</template>
