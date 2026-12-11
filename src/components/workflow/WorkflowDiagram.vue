<script setup lang="ts">
import { computed } from 'vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import type {
    ApprovalWorkflow,
    BranchRule,
    PaymentRequest,
    PaymentRequestStatus,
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
}>();

const ROLE_LABELS: Record<string, string> = {
    admin: 'Quản trị viên (admin)',
    staff: 'Nhân viên VP (staff)',
    operator: 'Vận hành (operator)',
    viewer: 'Giám sát (viewer)'
};

const OPERATOR_SYMBOLS: Record<string, string> = {
    gte: '≥',
    gt: '>',
    lte: '≤',
    lt: '<',
    eq: '=',
    neq: '≠',
    in: 'thuộc'
};

const orderedSteps = computed<WorkflowStep[]>(() => {
    if (!props.workflow) return [];
    return PaymentWorkflowEngine.getOrderedSteps(props.workflow);
});

const activePathSteps = computed<WorkflowStep[]>(() => {
    if (!props.workflow || !props.request) return [];
    return PaymentWorkflowEngine.getWorkflowPathPreview(props.workflow, props.request);
});

const activePathIds = computed<Set<string>>(() => {
    return new Set(activePathSteps.value.map(s => s.id));
});

const currentStepOrder = computed<number | null>(() => {
    if (!props.currentStepId) return null;
    const found = orderedSteps.value.find(s => s.id === props.currentStepId);
    return found ? found.order : null;
});

const previewFinalOutcome = computed<'approved' | 'rejected' | null>(() => {
    if (!props.workflow || !props.request || activePathSteps.value.length === 0) {
        return null;
    }
    const lastStep = activePathSteps.value[activePathSteps.value.length - 1];
    if (!lastStep) return null;
    const res = PaymentWorkflowEngine.resolveNextStep(props.workflow, lastStep.id, props.request);
    if (res.outcome === 'rejected') return 'rejected';
    if (res.outcome === 'approved') return 'approved';
    return null;
});

type StepVisualState = 'active' | 'completed' | 'rejected' | 'returned' | 'skipped' | 'upcoming';

function getStepState(step: WorkflowStep): StepVisualState {
    const status = props.status;

    if (status === 'pending' && props.currentStepId === step.id) {
        return 'active';
    }
    if (status === 'rejected' && props.currentStepId === step.id) {
        return 'rejected';
    }
    if (status === 'returned' && props.currentStepId === step.id) {
        return 'returned';
    }

    if (props.request && !activePathIds.value.has(step.id)) {
        return 'skipped';
    }

    if (status === 'approved') {
        return 'completed';
    }

    if (
        (status === 'pending' || status === 'rejected' || status === 'returned') &&
        currentStepOrder.value !== null &&
        step.order < currentStepOrder.value
    ) {
        return 'completed';
    }

    return 'upcoming';
}

function getStepStateLabel(state: StepVisualState): string {
    switch (state) {
        case 'active':
            return 'Đang duyệt';
        case 'completed':
            return 'Đã duyệt';
        case 'rejected':
            return 'Từ chối';
        case 'returned':
            return 'Trả lại';
        case 'skipped':
            return 'Bỏ qua';
        default:
            return 'Chờ xử lý';
    }
}

function formatApprover(step: WorkflowStep): string {
    if (step.approverType === 'role') {
        const key = String(step.approverValue || '').toLowerCase();
        return ROLE_LABELS[key] || `Vai trò: ${step.approverValue}`;
    }
    return `@${step.approverValue || 'chưa chọn'}`;
}

function formatAmount(val: number | string | string[]): string {
    const num = Number(val);
    if (Number.isNaN(num)) return String(val ?? '');
    return new Intl.NumberFormat('vi-VN').format(num) + 'đ';
}

function formatRuleCondition(rule: BranchRule): string {
    const fieldLabel = rule.field === 'amount' ? 'Số tiền' : 'Loại TT';
    const opLabel = OPERATOR_SYMBOLS[rule.operator] || rule.operator;
    let valText = '';
    if (rule.field === 'amount' && !Array.isArray(rule.value)) {
        valText = formatAmount(rule.value);
    } else if (Array.isArray(rule.value)) {
        valText = rule.value.join(', ');
    } else {
        valText = String(rule.value ?? '');
    }
    return `${fieldLabel} ${opLabel} ${valText}`;
}

function formatRuleTarget(rule: BranchRule): string {
    if (rule.targetType === 'approve') return 'Hoàn tất duyệt';
    if (rule.targetType === 'reject') return 'Từ chối';
    if (rule.targetType === 'step' && rule.targetStepId) {
        const target = orderedSteps.value.find(s => s.id === rule.targetStepId);
        return target ? `Bước ${target.order}: ${target.name}` : 'Bước tiếp theo';
    }
    return 'Bước tiếp theo';
}

function isRuleMatched(rule: BranchRule): boolean {
    if (!props.request) return false;
    return PaymentWorkflowEngine.evaluateCondition(rule, props.request);
}

function getStepCardClasses(state: StepVisualState): string {
    switch (state) {
        case 'active':
            return 'bg-primary/5 border-primary shadow-soft ring-2 ring-primary/20';
        case 'completed':
            return 'bg-teal-50/70 border-teal-300';
        case 'rejected':
            return 'bg-rose-50/80 border-rose-300';
        case 'returned':
            return 'bg-amber-50/80 border-amber-300';
        case 'skipped':
            return 'bg-slate-50 border-dashed border-slate-200 opacity-60';
        default:
            return 'bg-white border-soft-pink hover:border-primary/40 shadow-sm';
    }
}

function getStateBadgeClasses(state: StepVisualState): string {
    switch (state) {
        case 'active':
            return 'bg-primary text-white';
        case 'completed':
            return 'bg-teal-50 text-teal-600 border border-teal-200';
        case 'rejected':
            return 'bg-rose-50 text-rose-600 border border-rose-200';
        case 'returned':
            return 'bg-amber-50 text-amber-700 border border-amber-200';
        case 'skipped':
            return 'bg-slate-100 text-slate-500 border border-slate-200';
        default:
            return 'bg-[#f1f5f9] text-slate-500 border border-slate-200';
    }
}
</script>

<template>
    <div
        class="bg-[#f8fafc] border border-soft-pink rounded-[2rem] p-4 sm:p-5"
        :class="compact ? 'p-3.5 sm:p-4' : ''"
    >
        <!-- Header & Legend -->
        <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div class="flex items-center gap-2.5 min-w-0">
                <div class="size-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-lg">account_tree</span>
                </div>
                <div class="min-w-0">
                    <h4 class="text-sm font-display font-black text-[#1e293b] truncate">
                        {{ workflow?.name || 'Sơ đồ quy trình phê duyệt' }}
                    </h4>
                    <p class="text-xs font-semibold text-slate-500">
                        {{ orderedSteps.length }} bước xử lý
                        <span v-if="request"> • Đang mô phỏng theo số tiền {{ formatAmount(request.amount) }}</span>
                    </p>
                </div>
            </div>

            <!-- Status Legend -->
            <div class="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-primary/10 text-primary border border-primary/20">
                    <span class="size-2 rounded-full bg-primary"></span>
                    Đang duyệt
                </span>
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-teal-50 text-teal-600 border border-teal-200">
                    <span class="size-2 rounded-full bg-teal-600"></span>
                    Đã duyệt
                </span>
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-rose-50 text-rose-600 border border-rose-200">
                    <span class="size-2 rounded-full bg-rose-600"></span>
                    Từ chối
                </span>
                <span
                    v-if="request"
                    class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 text-slate-500 border border-slate-200"
                >
                    <span class="size-2 rounded-full bg-slate-400"></span>
                    Bỏ qua nhánh
                </span>
            </div>
        </div>

        <!-- Empty State -->
        <div
            v-if="!workflow || orderedSteps.length === 0"
            class="flex flex-col items-center justify-center py-8 text-center bg-white rounded-2xl border border-dashed border-slate-200"
        >
            <span class="material-symbols-outlined text-3xl text-slate-300 mb-2">schema</span>
            <p class="text-sm font-bold text-slate-500">Chưa có bước nào trong quy trình</p>
            <p class="text-xs font-semibold text-slate-400 mt-1">Thêm bước phê duyệt để xem sơ đồ luồng xử lý</p>
        </div>

        <!-- Flowchart Stepper -->
        <div v-else class="overflow-x-auto scrollbar-none pb-1">
            <div class="flex flex-col lg:flex-row lg:items-stretch gap-3 min-w-0">
                <!-- Start Node -->
                <div class="flex flex-col lg:flex-row items-center gap-2 shrink-0">
                    <div
                        class="w-full lg:w-auto rounded-2xl border-2 px-4 py-3 flex items-center gap-2.5 transition-all"
                        :class="
                            status && status !== 'draft'
                                ? 'bg-teal-50/70 border-teal-300 text-teal-700'
                                : 'bg-white border-soft-pink text-[#1e293b]'
                        "
                    >
                        <span
                            class="material-symbols-outlined text-xl shrink-0"
                            :class="status && status !== 'draft' ? 'text-teal-600' : 'text-primary'"
                        >
                            play_circle
                        </span>
                        <div>
                            <div class="text-xs font-display font-black leading-tight">Bắt đầu</div>
                            <div class="text-xs font-semibold text-slate-500">Gửi đề nghị</div>
                        </div>
                    </div>

                    <span class="material-symbols-outlined text-primary/60 text-xl hidden lg:inline-flex shrink-0">
                        arrow_forward
                    </span>
                    <span class="material-symbols-outlined text-primary/60 text-xl lg:hidden shrink-0">
                        arrow_downward
                    </span>
                </div>

                <!-- Dynamic Step Nodes -->
                <template v-for="(step, idx) in orderedSteps" :key="step.id">
                    <div class="flex flex-col lg:flex-row items-center gap-2 shrink-0">
                        <div
                            role="button"
                            tabindex="0"
                            @click="emit('select-step', step)"
                            @keydown.enter="emit('select-step', step)"
                            class="w-full lg:w-[245px] rounded-2xl border-2 p-3.5 transition-all cursor-pointer flex flex-col justify-between gap-2.5"
                            :class="getStepCardClasses(getStepState(step))"
                        >
                            <!-- Top Row: Order & Status -->
                            <div>
                                <div class="flex items-center justify-between gap-2 mb-1.5">
                                    <span class="text-xs font-display font-black text-primary bg-primary/10 px-2.5 py-0.5 rounded-xl">
                                        Bước {{ idx + 1 }}
                                    </span>
                                    <span
                                        class="text-xs font-bold px-2.5 py-0.5 rounded-xl"
                                        :class="getStateBadgeClasses(getStepState(step))"
                                    >
                                        {{ getStepStateLabel(getStepState(step)) }}
                                    </span>
                                </div>

                                <h5 class="text-sm font-display font-black text-[#1e293b] leading-snug">
                                    {{ step.name || `Bước ${idx + 1}` }}
                                </h5>

                                <p
                                    v-if="step.description && !compact"
                                    class="text-xs font-semibold text-slate-500 mt-1 line-clamp-2"
                                >
                                    {{ step.description }}
                                </p>
                            </div>

                            <!-- Approver & SLA -->
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span
                                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold bg-[#f1f5f9] text-[#1e293b]"
                                >
                                    <span class="material-symbols-outlined text-sm text-primary">
                                        {{ step.approverType === 'role' ? 'shield_person' : 'person' }}
                                    </span>
                                    <span class="truncate max-w-[175px]">{{ formatApprover(step) }}</span>
                                </span>

                                <span
                                    v-if="step.slaHours"
                                    class="inline-flex items-center gap-1 px-2 py-1 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-500"
                                >
                                    <span class="material-symbols-outlined text-sm">schedule</span>
                                    {{ step.slaHours }}h
                                </span>
                            </div>

                            <!-- Branching Rules -->
                            <div
                                v-if="step.branches && step.branches.length > 0"
                                class="pt-2 border-t border-slate-200/70 space-y-1.5"
                            >
                                <div class="text-xs font-bold text-slate-500 flex items-center gap-1">
                                    <span class="material-symbols-outlined text-sm text-primary">call_split</span>
                                    Điều kiện rẽ nhánh:
                                </div>
                                <div
                                    v-for="rule in step.branches"
                                    :key="rule.id"
                                    class="rounded-xl px-2.5 py-1.5 text-xs font-semibold border transition-all"
                                    :class="
                                        isRuleMatched(rule)
                                            ? rule.targetType === 'reject'
                                                ? 'bg-rose-50 border-rose-300 text-rose-700 font-bold'
                                                : rule.targetType === 'approve'
                                                  ? 'bg-teal-50 border-teal-300 text-teal-700 font-bold'
                                                  : 'bg-primary/10 border-primary/40 text-primary font-bold'
                                            : 'bg-white border-slate-200 text-slate-600'
                                    "
                                >
                                    <div class="flex items-center justify-between gap-1">
                                        <span class="truncate">{{ rule.label || formatRuleCondition(rule) }}</span>
                                        <span
                                            v-if="isRuleMatched(rule)"
                                            class="material-symbols-outlined text-sm shrink-0"
                                        >
                                            check_circle
                                        </span>
                                    </div>
                                    <div
                                        v-if="rule.label"
                                        class="text-xs opacity-80 mt-0.5 flex items-center gap-1"
                                    >
                                        <span>{{ formatRuleCondition(rule) }}</span>
                                        <span>→</span>
                                        <span>{{ formatRuleTarget(rule) }}</span>
                                    </div>
                                    <div v-else class="text-xs mt-0.5 flex items-center gap-1 font-bold">
                                        <span class="material-symbols-outlined text-sm">subdirectory_arrow_right</span>
                                        <span>{{ formatRuleTarget(rule) }}</span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <span class="material-symbols-outlined text-primary/60 text-xl hidden lg:inline-flex shrink-0">
                            arrow_forward
                        </span>
                        <span class="material-symbols-outlined text-primary/60 text-xl lg:hidden shrink-0">
                            arrow_downward
                        </span>
                    </div>
                </template>

                <!-- End Nodes -->
                <div class="flex flex-row lg:flex-col justify-center gap-2 shrink-0">
                    <!-- Approved End -->
                    <div
                        class="flex-1 lg:flex-initial rounded-2xl border-2 px-4 py-2.5 flex items-center gap-2 transition-all"
                        :class="
                            status === 'approved' || previewFinalOutcome === 'approved'
                                ? 'bg-teal-50 border-teal-400 text-teal-700 shadow-sm ring-2 ring-teal-200/70'
                                : 'bg-white border-teal-200/70 text-teal-600'
                        "
                    >
                        <span class="material-symbols-outlined text-xl text-teal-600">check_circle</span>
                        <div>
                            <div class="text-xs font-display font-black leading-tight">Đã duyệt</div>
                            <div class="text-xs font-semibold opacity-80">Hoàn tất</div>
                        </div>
                    </div>

                    <!-- Rejected End -->
                    <div
                        class="flex-1 lg:flex-initial rounded-2xl border-2 px-4 py-2.5 flex items-center gap-2 transition-all"
                        :class="
                            status === 'rejected' || previewFinalOutcome === 'rejected'
                                ? 'bg-rose-50 border-rose-400 text-rose-700 shadow-sm ring-2 ring-rose-200/70'
                                : 'bg-white border-rose-200/70 text-rose-600'
                        "
                    >
                        <span class="material-symbols-outlined text-xl text-rose-600">cancel</span>
                        <div>
                            <div class="text-xs font-display font-black leading-tight">Từ chối</div>
                            <div class="text-xs font-semibold opacity-80">Kết thúc</div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
