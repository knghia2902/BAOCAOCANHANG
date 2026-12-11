<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import WorkflowDiagram from './WorkflowDiagram.vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import { PaymentWorkflowService, DEFAULT_PAYMENT_WORKFLOW } from '@/services/workflow/PaymentWorkflowService';
import { authStore, getRoleLabel } from '@/stores/auth';
import { useToast } from '@/composables/useToast';
import type {
    ApprovalWorkflow,
    PaymentApprovalLog,
    PaymentRequest,
    PaymentRequestStatus,
    WorkflowAction
} from '@/types/paymentWorkflow';

const props = defineProps<{
    visible: boolean;
    request: PaymentRequest | null;
    workflows: ApprovalWorkflow[];
}>();

const emit = defineEmits<{
    (e: 'close'): void;
    (e: 'updated', request: PaymentRequest): void;
    (e: 'edit', request: PaymentRequest): void;
}>();

const { addToast } = useToast();

const logs = ref<PaymentApprovalLog[]>([]);
const loadingLogs = ref(false);
const comment = ref('');
const processingAction = ref<WorkflowAction | null>(null);
const actionError = ref('');

const PAYMENT_TYPE_LABELS: Record<string, string> = {
    general: 'Thanh toán chung',
    supplier: 'Thanh toán nhà cung cấp',
    fuel: 'Nhiên liệu / Vật tư',
    service: 'Dịch vụ / Sửa chữa',
    advance: 'Tạm ứng công tác',
    salary: 'Lương / Phụ cấp',
    other: 'Khác'
};

const STATUS_META: Record<PaymentRequestStatus, { label: string; badgeClass: string; icon: string }> = {
    draft: { label: 'Bản nháp', badgeClass: 'bg-slate-100 text-slate-600', icon: 'edit_note' },
    pending: { label: 'Đang chờ duyệt', badgeClass: 'bg-amber-50 text-amber-600', icon: 'hourglass_top' },
    approved: { label: 'Đã phê duyệt', badgeClass: 'bg-teal-50 text-teal-600', icon: 'check_circle' },
    rejected: { label: 'Đã từ chối', badgeClass: 'bg-rose-50 text-rose-600', icon: 'cancel' },
    returned: { label: 'Trả lại chỉnh sửa', badgeClass: 'bg-orange-50 text-orange-600', icon: 'reply' },
    cancelled: { label: 'Đã hủy', badgeClass: 'bg-slate-100 text-slate-500', icon: 'block' }
};

const ACTION_META: Record<WorkflowAction, { label: string; colorClass: string; icon: string }> = {
    submit: { label: 'Gửi duyệt', colorClass: 'bg-primary/10 text-primary', icon: 'send' },
    approve: { label: 'Đã duyệt', colorClass: 'bg-teal-50 text-teal-600', icon: 'check_circle' },
    reject: { label: 'Từ chối', colorClass: 'bg-rose-50 text-rose-600', icon: 'cancel' },
    return: { label: 'Trả lại chỉnh sửa', colorClass: 'bg-orange-50 text-orange-600', icon: 'reply' },
    resubmit: { label: 'Gửi lại đề nghị', colorClass: 'bg-primary/10 text-primary', icon: 'refresh' },
    cancel: { label: 'Hủy đề nghị', colorClass: 'bg-slate-100 text-slate-600', icon: 'block' }
};

const activeWorkflow = computed<ApprovalWorkflow>(() => {
    if (!props.request) return DEFAULT_PAYMENT_WORKFLOW;
    return (
        props.workflows.find(w => w.id === props.request?.workflow_id) ||
        props.workflows.find(w => w.is_default) ||
        DEFAULT_PAYMENT_WORKFLOW
    );
});

const currentStep = computed(() => {
    if (!props.request?.current_step_id) return null;
    return activeWorkflow.value.steps.find(s => s.id === props.request?.current_step_id) || null;
});

const isOwner = computed(() => {
    return Boolean(
        props.request &&
        authStore.user &&
        props.request.requester_username === authStore.user
    );
});

const isAdmin = computed(() => authStore.role === 'admin');

const canApproveCurrentStep = computed(() => {
    if (!props.request || props.request.status !== 'pending' || !currentStep.value) {
        return false;
    }
    return PaymentWorkflowEngine.canUserApproveStep(currentStep.value, {
        username: authStore.user,
        role: authStore.role
    });
});

const canResubmitOrSubmit = computed(() => {
    if (!props.request) return false;
    return (
        (props.request.status === 'draft' || props.request.status === 'returned') &&
        (isOwner.value || isAdmin.value)
    );
});

const canEdit = computed(() => {
    if (!props.request) return false;
    return (
        (props.request.status === 'draft' || props.request.status === 'returned') &&
        (isOwner.value || isAdmin.value)
    );
});

const canCancel = computed(() => {
    if (!props.request) return false;
    return (
        ['draft', 'pending', 'returned'].includes(props.request.status) &&
        (isOwner.value || isAdmin.value)
    );
});

const hasAnyAction = computed(() => {
    return canApproveCurrentStep.value || canResubmitOrSubmit.value || canCancel.value;
});

const formatCurrency = (amount: number) => {
    return `${new Intl.NumberFormat('vi-VN').format(Number(amount || 0))} VNĐ`;
};

const formatDateTime = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
};

const loadLogs = async () => {
    if (!props.request) {
        logs.value = [];
        return;
    }
    loadingLogs.value = true;
    try {
        logs.value = await PaymentWorkflowService.getApprovalLogs(props.request.id);
    } finally {
        loadingLogs.value = false;
    }
};

watch(
    () => [props.visible, props.request?.id] as const,
    ([isVisible]) => {
        if (isVisible && props.request) {
            comment.value = '';
            actionError.value = '';
            loadLogs();
        }
    },
    { immediate: true }
);

const handleAction = async (action: WorkflowAction) => {
    if (!props.request || processingAction.value) return;

    if ((action === 'return' || action === 'reject') && !comment.value.trim()) {
        actionError.value =
            action === 'return'
                ? 'Vui lòng nhập lý do trả lại để người đề nghị chỉnh sửa.'
                : 'Vui lòng nhập lý do từ chối đề nghị thanh toán.';
        return;
    }

    actionError.value = '';
    processingAction.value = action;

    try {
        const res = await PaymentWorkflowService.executeWorkflowAction(
            props.request,
            activeWorkflow.value,
            action,
            {
                username: authStore.user,
                displayName: authStore.displayName,
                role: authStore.role
            },
            comment.value.trim() || null
        );

        if (res.error || !res.request) {
            actionError.value = res.error || 'Không thể thực hiện thao tác.';
            addToast(actionError.value, 'error');
            return;
        }

        const successMessages: Record<WorkflowAction, string> = {
            submit: 'Đã gửi đề nghị vào quy trình duyệt!',
            approve: 'Đã phê duyệt thành công!',
            return: 'Đã trả lại đề nghị để chỉnh sửa.',
            reject: 'Đã từ chối đề nghị thanh toán.',
            resubmit: 'Đã gửi lại đề nghị thanh toán!',
            cancel: 'Đã hủy đề nghị thanh toán.'
        };

        addToast(successMessages[action], 'success');
        comment.value = '';
        await loadLogs();
        emit('updated', res.request);
    } catch (err: any) {
        actionError.value = err?.message || 'Đã xảy ra lỗi khi xử lý thao tác.';
        addToast(actionError.value, 'error');
    } finally {
        processingAction.value = null;
    }
};
</script>

<template>
    <div
        v-if="visible && request"
        class="fixed inset-0 z-[120] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4"
        @click.self="emit('close')"
    >
        <div class="bg-white rounded-[2rem] border border-primary/10 shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
            <!-- Header -->
            <div class="px-6 py-5 border-b border-primary/10 flex flex-wrap items-center justify-between gap-4 bg-white shrink-0">
                <div class="flex items-center gap-3 min-w-0">
                    <div class="size-11 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">payments</span>
                    </div>
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="px-2.5 py-0.5 rounded-lg bg-[#f1f5f9] text-primary text-xs font-black tracking-wide">
                                {{ request.request_code }}
                            </span>
                            <span
                                :class="[
                                    'px-3 py-0.5 rounded-full text-xs font-bold inline-flex items-center gap-1',
                                    STATUS_META[request.status]?.badgeClass
                                ]"
                            >
                                <span class="material-symbols-outlined text-sm">{{ STATUS_META[request.status]?.icon }}</span>
                                {{ STATUS_META[request.status]?.label }}
                            </span>
                        </div>
                        <h3 class="text-xl font-display font-black text-[#1e293b] truncate mt-1">
                            {{ request.title }}
                        </h3>
                    </div>
                </div>

                <div class="flex items-center gap-2 shrink-0">
                    <button
                        v-if="canEdit"
                        type="button"
                        @click="emit('edit', request)"
                        class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl hover:bg-primary/5 active:scale-95 transition-all text-xs flex items-center gap-1.5"
                    >
                        <span class="material-symbols-outlined text-base">edit</span>
                        <span>Chỉnh sửa</span>
                    </button>
                    <button
                        type="button"
                        @click="emit('close')"
                        aria-label="Đóng"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all"
                    >
                        <span class="material-symbols-outlined text-xl">close</span>
                    </button>
                </div>
            </div>

            <!-- Body -->
            <div class="flex-1 overflow-y-auto p-6 space-y-6 bg-[#f8fafc]">
                <!-- Summary & Details Grid -->
                <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
                    <!-- Main Info -->
                    <div class="lg:col-span-2 bg-white rounded-3xl p-5 border border-primary/5 shadow-sm space-y-4">
                        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                            <div>
                                <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Số tiền đề nghị</p>
                                <p class="text-2xl font-display font-black text-primary mt-0.5">
                                    {{ formatCurrency(request.amount) }}
                                </p>
                            </div>
                            <div class="text-right">
                                <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Loại thanh toán</p>
                                <p class="text-sm font-bold text-[#1e293b] mt-0.5">
                                    {{ PAYMENT_TYPE_LABELS[request.payment_type] || request.payment_type }}
                                </p>
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                            <div>
                                <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Đơn vị thụ hưởng</p>
                                <p class="font-bold text-[#1e293b] mt-1">{{ request.beneficiary_name }}</p>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Tài khoản & Ngân hàng</p>
                                <p class="font-bold text-[#1e293b] mt-1">
                                    {{ request.bank_account }} • {{ request.bank_name }}
                                </p>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Người đề nghị</p>
                                <p class="font-bold text-[#1e293b] mt-1">
                                    {{ request.requester_name || request.requester_username }}
                                    <span class="text-xs font-semibold text-slate-400">({{ request.requester_username }})</span>
                                </p>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Quy trình áp dụng</p>
                                <p class="font-bold text-[#1e293b] mt-1">{{ activeWorkflow.name }}</p>
                            </div>
                        </div>

                        <div class="pt-2 border-t border-slate-100">
                            <p class="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Diễn giải chi tiết</p>
                            <p class="text-sm font-semibold text-slate-600 whitespace-pre-line bg-[#f8fafc] rounded-2xl p-3.5 border border-slate-100">
                                {{ request.description || 'Không có diễn giải thêm.' }}
                            </p>
                        </div>
                    </div>

                    <!-- Timeline Metadata Card -->
                    <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-sm flex flex-col justify-between gap-4">
                        <div class="space-y-3">
                            <h4 class="text-base font-bold text-[#1e293b] flex items-center gap-2">
                                <span class="material-symbols-outlined text-primary text-lg">schedule</span>
                                Thông tin tiến độ
                            </h4>
                            <div class="space-y-2.5 text-xs">
                                <div class="flex items-center justify-between py-1.5 border-b border-slate-100">
                                    <span class="font-semibold text-slate-500">Ngày tạo</span>
                                    <span class="font-bold text-[#1e293b]">{{ formatDateTime(request.created_at) }}</span>
                                </div>
                                <div class="flex items-center justify-between py-1.5 border-b border-slate-100">
                                    <span class="font-semibold text-slate-500">Ngày gửi duyệt</span>
                                    <span class="font-bold text-[#1e293b]">{{ formatDateTime(request.submitted_at) }}</span>
                                </div>
                                <div class="flex items-center justify-between py-1.5 border-b border-slate-100">
                                    <span class="font-semibold text-slate-500">Ngày hoàn tất</span>
                                    <span class="font-bold text-[#1e293b]">{{ formatDateTime(request.completed_at) }}</span>
                                </div>
                                <div class="pt-1">
                                    <span class="font-semibold text-slate-500 block mb-1">Bước xử lý hiện tại</span>
                                    <div v-if="currentStep" class="px-3 py-2 rounded-2xl bg-primary/10 text-primary font-bold text-xs">
                                        {{ currentStep.name }}
                                        <span class="block text-slate-500 font-semibold mt-0.5">
                                            Người duyệt: {{ currentStep.approverType === 'role' ? getRoleLabel(currentStep.approverValue) : currentStep.approverValue }}
                                        </span>
                                    </div>
                                    <div v-else class="px-3 py-2 rounded-2xl bg-[#f1f5f9] text-slate-500 font-semibold text-xs">
                                        {{ request.status === 'approved' ? 'Đã hoàn tất toàn bộ các bước' : 'Chưa ở bước duyệt nào' }}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Visual Workflow Diagram -->
                <div class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm space-y-3">
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-primary text-xl">account_tree</span>
                        <h4 class="text-base font-bold text-[#1e293b]">Sơ đồ tiến trình phê duyệt</h4>
                    </div>
                    <WorkflowDiagram
                        :workflow="activeWorkflow"
                        :current-step-id="request.current_step_id"
                        :status="request.status"
                        :request="{ amount: request.amount, payment_type: request.payment_type }"
                    />
                </div>

                <!-- Approval History Timeline -->
                <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-sm space-y-4">
                    <div class="flex items-center justify-between">
                        <h4 class="text-base font-bold text-[#1e293b] flex items-center gap-2">
                            <span class="material-symbols-outlined text-primary text-xl">history</span>
                            Lịch sử phê duyệt & thao tác
                        </h4>
                        <span class="text-xs font-bold text-slate-500">{{ logs.length }} bản ghi</span>
                    </div>

                    <div v-if="loadingLogs" class="py-6 text-center text-xs font-bold text-slate-400">
                        Đang tải lịch sử phê duyệt...
                    </div>
                    <div v-else-if="logs.length === 0" class="py-6 text-center text-xs font-semibold text-slate-400 bg-[#f8fafc] rounded-2xl">
                        Chưa có lịch sử thao tác nào cho đề nghị này.
                    </div>
                    <div v-else class="space-y-3">
                        <div
                            v-for="log in logs"
                            :key="log.id"
                            class="flex items-start gap-3 p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100"
                        >
                            <span
                                :class="[
                                    'size-9 rounded-full flex items-center justify-center shrink-0',
                                    ACTION_META[log.action]?.colorClass || 'bg-slate-100 text-slate-600'
                                ]"
                            >
                                <span class="material-symbols-outlined text-base">
                                    {{ ACTION_META[log.action]?.icon || 'info' }}
                                </span>
                            </span>
                            <div class="flex-1 min-w-0">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="text-sm font-bold text-[#1e293b]">
                                            {{ log.actor_name || log.actor_username }}
                                        </span>
                                        <span
                                            v-if="log.actor_role"
                                            class="px-2 py-0.5 rounded-lg bg-white border border-slate-200 text-slate-500 text-xs font-bold"
                                        >
                                            {{ getRoleLabel(log.actor_role) }}
                                        </span>
                                        <span
                                            :class="[
                                                'px-2.5 py-0.5 rounded-full text-xs font-bold',
                                                ACTION_META[log.action]?.colorClass || 'bg-slate-100 text-slate-600'
                                            ]"
                                        >
                                            {{ ACTION_META[log.action]?.label || log.action }}
                                        </span>
                                    </div>
                                    <span class="text-xs font-semibold text-slate-400">
                                        {{ formatDateTime(log.created_at) }}
                                    </span>
                                </div>
                                <p v-if="log.step_name" class="text-xs font-semibold text-slate-500 mt-1">
                                    Bước: {{ log.step_name }}
                                </p>
                                <p v-if="log.comment" class="text-xs font-semibold text-[#1e293b] mt-1.5 bg-white px-3 py-2 rounded-xl border border-slate-100">
                                    “{{ log.comment }}”
                                </p>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Action Panel (if eligible) -->
                <div v-if="hasAnyAction" class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm space-y-4">
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-primary text-xl">fact_check</span>
                        <h4 class="text-base font-bold text-[#1e293b]">Thao tác xử lý đề nghị</h4>
                    </div>

                    <div
                        v-if="actionError"
                        class="px-4 py-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 text-xs font-bold flex items-center gap-2"
                    >
                        <span class="material-symbols-outlined text-base">error</span>
                        <span>{{ actionError }}</span>
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Ý kiến / Ghi chú xử lý (bắt buộc khi Trả lại hoặc Từ chối)
                        </label>
                        <textarea
                            v-model="comment"
                            rows="2"
                            placeholder="Nhập nhận xét, yêu cầu bổ sung chứng từ hoặc lý do từ chối..."
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all resize-none"
                        ></textarea>
                    </div>

                    <div class="flex flex-wrap items-center justify-end gap-3 pt-1">
                        <button
                            v-if="canCancel"
                            type="button"
                            @click="handleAction('cancel')"
                            :disabled="!!processingAction"
                            class="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold rounded-2xl active:scale-95 transition-all text-sm flex items-center gap-1.5 disabled:opacity-50"
                        >
                            <span class="material-symbols-outlined text-base">block</span>
                            <span>Hủy đề nghị</span>
                        </button>

                        <button
                            v-if="canApproveCurrentStep"
                            type="button"
                            @click="handleAction('reject')"
                            :disabled="!!processingAction"
                            class="px-4 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 font-bold rounded-2xl active:scale-95 transition-all text-sm flex items-center gap-1.5 disabled:opacity-50"
                        >
                            <span class="material-symbols-outlined text-base">cancel</span>
                            <span>Từ chối</span>
                        </button>

                        <button
                            v-if="canApproveCurrentStep"
                            type="button"
                            @click="handleAction('return')"
                            :disabled="!!processingAction"
                            class="px-4 py-2.5 bg-orange-50 hover:bg-orange-100 text-orange-600 border border-orange-200 font-bold rounded-2xl active:scale-95 transition-all text-sm flex items-center gap-1.5 disabled:opacity-50"
                        >
                            <span class="material-symbols-outlined text-base">reply</span>
                            <span>Trả lại chỉnh sửa</span>
                        </button>

                        <button
                            v-if="canResubmitOrSubmit"
                            type="button"
                            @click="handleAction(request.status === 'returned' ? 'resubmit' : 'submit')"
                            :disabled="!!processingAction"
                            class="px-6 py-2.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-sm flex items-center gap-2 disabled:opacity-50"
                        >
                            <span class="material-symbols-outlined text-base">send</span>
                            <span>{{ request.status === 'returned' ? 'Gửi lại duyệt' : 'Gửi duyệt ngay' }}</span>
                        </button>

                        <button
                            v-if="canApproveCurrentStep"
                            type="button"
                            @click="handleAction('approve')"
                            :disabled="!!processingAction"
                            class="px-6 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-full shadow-[0_4px_0_0_#0f766e] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#0f766e] active:translate-y-[4px] active:shadow-none transition-all text-sm flex items-center gap-2 disabled:opacity-50"
                        >
                            <span class="material-symbols-outlined text-base">check_circle</span>
                            <span>{{ processingAction === 'approve' ? 'Đang duyệt...' : 'Phê duyệt' }}</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
