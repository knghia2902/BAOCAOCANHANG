<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { ShipmentLotEngine, SHIPMENT_LOT_STEPS, REJECTED_STEP_META } from '@/services/workflow/ShipmentLotEngine';
import { ShipmentLotService } from '@/services/workflow/ShipmentLotService';
import { authStore, getRoleLabel, hasDetailPermission } from '@/stores/auth';
import { useToast } from '@/composables/useToast';
import type {
    ShipmentLot,
    ShipmentLotAction,
    ShipmentLotActor,
    ShipmentLotLog
} from '@/types/shipmentLot';

const props = defineProps<{
    visible: boolean;
    lot: ShipmentLot | null;
}>();

const emit = defineEmits<{
    (e: 'close'): void;
    (e: 'updated', lot: ShipmentLot): void;
}>();

const { addToast } = useToast();

const logs = ref<ShipmentLotLog[]>([]);
const loadingLogs = ref(false);
const processingAction = ref<ShipmentLotAction | null>(null);
const actionError = ref('');

// Contextual form fields
const comment = ref('');
const actualQuantity = ref<string>('');
const finalizeNote = ref('');
const dnttAmount = ref<string>('');
const dnttNote = ref('');
const createPaymentRequest = ref(false);
const beneficiaryName = ref('');
const bankAccount = ref('');
const bankName = ref('');

const currentActor = computed<ShipmentLotActor>(() => ({
    username: authStore.user || '',
    displayName: authStore.displayName || authStore.user || '',
    role: authStore.role || '',
    hasDetailPermission: (permId: string, action?: string) =>
        hasDetailPermission('shipment_workflow', permId, (action as any) || 'update')
}));

const currentStepMeta = computed(() => {
    if (!props.lot) return SHIPMENT_LOT_STEPS[0] ?? REJECTED_STEP_META;
    return ShipmentLotEngine.getStepMeta(props.lot.status) ?? REJECTED_STEP_META;
});

const currentOrder = computed(() => {
    if (!props.lot) return 1;
    return ShipmentLotEngine.getStepOrder(props.lot.status);
});

const allowedActions = computed<ShipmentLotAction[]>(() => {
    if (!props.lot) return [];
    return ShipmentLotEngine.getAllowedActions(props.lot, currentActor.value);
});

const canPerform = (action: ShipmentLotAction): boolean => {
    return allowedActions.value.includes(action);
};

const formatNumber = (val?: number | null) => {
    if (val === null || val === undefined) return '—';
    return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(Number(val));
};

const formatCurrency = (val?: number | null) => {
    if (val === null || val === undefined) return '—';
    return `${new Intl.NumberFormat('vi-VN').format(Number(val))} ₫`;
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

const ACTION_BADGE_META: Record<ShipmentLotAction, { icon: string; badgeClass: string }> = {
    create: { icon: 'add_circle', badgeClass: 'bg-primary/10 text-primary' },
    leader_approve: { icon: 'verified', badgeClass: 'bg-teal-50 text-teal-600' },
    leader_reject: { icon: 'cancel', badgeClass: 'bg-rose-50 text-rose-600' },
    finalize_data: { icon: 'fact_check', badgeClass: 'bg-indigo-50 text-indigo-600' },
    reopen_handling: { icon: 'replay', badgeClass: 'bg-sky-50 text-sky-600' },
    start_dntt: { icon: 'receipt_long', badgeClass: 'bg-violet-50 text-violet-600' },
    submit_dntt: { icon: 'send', badgeClass: 'bg-orange-50 text-orange-600' },
    accountant_approve: { icon: 'check_circle', badgeClass: 'bg-teal-50 text-teal-600' },
    accountant_return: { icon: 'reply', badgeClass: 'bg-amber-50 text-amber-600' },
    accountant_reject: { icon: 'cancel', badgeClass: 'bg-rose-50 text-rose-600' },
    manager_approve: { icon: 'task_alt', badgeClass: 'bg-teal-50 text-teal-600' },
    manager_return: { icon: 'reply', badgeClass: 'bg-amber-50 text-amber-600' },
    manager_reject: { icon: 'cancel', badgeClass: 'bg-rose-50 text-rose-600' },
    reopen_rejected: { icon: 'restart_alt', badgeClass: 'bg-primary/10 text-primary' }
};

const syncFormFromLot = (lot: ShipmentLot) => {
    comment.value = '';
    actionError.value = '';
    actualQuantity.value =
        lot.actual_quantity !== null && lot.actual_quantity !== undefined
            ? String(lot.actual_quantity)
            : lot.estimated_quantity !== null && lot.estimated_quantity !== undefined
              ? String(lot.estimated_quantity)
              : '';
    finalizeNote.value = typeof lot.data_summary?.note === 'string' ? lot.data_summary.note : '';
    dnttAmount.value =
        lot.dntt_amount !== null && lot.dntt_amount !== undefined ? String(lot.dntt_amount) : '';
    dnttNote.value = lot.dntt_note || '';
    createPaymentRequest.value = false;
    beneficiaryName.value = lot.customer || lot.vessel_name || '';
    bankAccount.value = '';
    bankName.value = '';
};

const loadLogs = async () => {
    if (!props.lot) {
        logs.value = [];
        return;
    }
    loadingLogs.value = true;
    try {
        logs.value = await ShipmentLotService.getLotLogs(props.lot.id);
    } finally {
        loadingLogs.value = false;
    }
};

watch(
    () => [props.visible, props.lot?.id, props.lot?.status] as const,
    ([isVisible]) => {
        if (isVisible && props.lot) {
            syncFormFromLot(props.lot);
            loadLogs();
        }
    },
    { immediate: true }
);

const executeAction = async (action: ShipmentLotAction) => {
    if (!props.lot || processingAction.value) return;

    actionError.value = '';

    // Validate step-specific fields
    if (action === 'finalize_data') {
        const qty = Number(actualQuantity.value);
        if (!actualQuantity.value.trim() || Number.isNaN(qty) || qty <= 0) {
            actionError.value = 'Vui lòng nhập sản lượng chốt thực tế (> 0).';
            return;
        }
    }

    if (action === 'submit_dntt') {
        const amt = Number(dnttAmount.value);
        if (!dnttAmount.value.trim() || Number.isNaN(amt) || amt <= 0) {
            actionError.value = 'Vui lòng nhập số tiền ĐNTT hợp lệ (> 0).';
            return;
        }
    }

    const requiresComment: ShipmentLotAction[] = [
        'leader_reject',
        'accountant_return',
        'accountant_reject',
        'manager_return',
        'manager_reject'
    ];
    if (requiresComment.includes(action) && !comment.value.trim()) {
        actionError.value = 'Vui lòng nhập lý do/ghi chú khi trả lại hoặc từ chối.';
        return;
    }

    processingAction.value = action;
    try {
        const payload: Parameters<typeof ShipmentLotService.transitionLot>[1] = {
            action,
            comment: comment.value.trim() || undefined
        };

        if (action === 'finalize_data') {
            payload.actual_quantity = Number(actualQuantity.value);
            payload.data_summary = {
                ...(props.lot.data_summary || {}),
                netWeight: Number(actualQuantity.value),
                note: finalizeNote.value.trim() || undefined
            };
        }

        if (action === 'start_dntt' || action === 'submit_dntt') {
            if (dnttAmount.value.trim()) {
                payload.dntt_amount = Number(dnttAmount.value);
            }
            if (dnttNote.value.trim()) {
                payload.dntt_note = dnttNote.value.trim();
            }
            if (action === 'submit_dntt' && createPaymentRequest.value) {
                payload.create_payment_request = true;
                payload.payment_beneficiary_name = beneficiaryName.value.trim() || props.lot.customer || props.lot.vessel_name;
                payload.payment_bank_account = bankAccount.value.trim();
                payload.payment_bank_name = bankName.value.trim();
            }
        }

        const res = await ShipmentLotService.transitionLot(props.lot.id, payload, currentActor.value);
        if (!res.ok || !res.lot) {
            actionError.value = res.error || 'Không thể chuyển bước lô hàng.';
            addToast(actionError.value, 'error');
            return;
        }

        addToast(`${ShipmentLotEngine.getActionLabel(action)} thành công!`, 'success');
        await loadLogs();
        emit('updated', res.lot);
    } catch (err: any) {
        actionError.value = err?.message || 'Lỗi hệ thống khi xử lý lô hàng.';
        addToast(actionError.value, 'error');
    } finally {
        processingAction.value = null;
    }
};
</script>

<template>
    <div
        v-if="visible && lot"
        class="fixed inset-0 z-[120] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4"
        @click.self="emit('close')"
    >
        <div class="bg-white rounded-[2rem] border border-primary/10 shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
            <!-- Header -->
            <div class="px-6 py-5 border-b border-primary/10 flex flex-wrap items-center justify-between gap-4 bg-white shrink-0">
                <div class="flex items-center gap-3 min-w-0">
                    <div class="size-11 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">route</span>
                    </div>
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="px-2.5 py-0.5 rounded-lg bg-[#f1f5f9] text-primary text-xs font-black tracking-wide">
                                {{ lot.lot_code }}
                            </span>
                            <span
                                :class="[
                                    'px-3 py-0.5 rounded-full text-xs font-bold border inline-flex items-center gap-1',
                                    currentStepMeta.badgeClass
                                ]"
                            >
                                {{ currentStepMeta.label }}
                            </span>
                        </div>
                        <h3 class="text-xl font-display font-black text-[#1e293b] truncate mt-1">
                            Tàu: {{ lot.vessel_name }}
                            <span v-if="lot.customer" class="text-sm font-bold text-slate-500">
                                • {{ lot.customer }}
                            </span>
                        </h3>
                    </div>
                </div>

                <button
                    type="button"
                    @click="emit('close')"
                    class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all shrink-0"
                    title="Đóng"
                >
                    <span class="material-symbols-outlined text-xl">close</span>
                </button>
            </div>

            <!-- Scrollable Content -->
            <div class="p-6 overflow-y-auto scrollbar-none space-y-6 flex-1 bg-[#f8fafc]/60">
                <!-- 7-Step Horizontal Pipeline Stepper -->
                <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-soft">
                    <div class="flex items-center justify-between gap-2 mb-4">
                        <h4 class="text-sm font-display font-black text-[#1e293b] flex items-center gap-2">
                            <span class="material-symbols-outlined text-primary text-lg">timeline</span>
                            Tiến trình 7 bước Lô Hàng
                        </h4>
                        <span class="text-xs font-bold text-slate-500">
                            {{ lot.status === 'rejected' ? 'Đang bị từ chối' : `Bước ${currentOrder} / 7` }}
                        </span>
                    </div>

                    <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                        <div
                            v-for="step in SHIPMENT_LOT_STEPS"
                            :key="step.status"
                            :class="[
                                'p-3 rounded-2xl border transition-all flex flex-col gap-1.5 relative',
                                lot.status === 'rejected'
                                    ? 'bg-slate-50 border-slate-200/70 opacity-70'
                                    : step.order < currentOrder || lot.status === 'done'
                                      ? 'bg-teal-50/70 border-teal-200 text-teal-800'
                                      : step.order === currentOrder
                                        ? 'bg-primary/5 border-primary ring-2 ring-primary/15 text-[#1e293b]'
                                        : 'bg-white border-slate-200/80 text-slate-400'
                            ]"
                        >
                            <div class="flex items-center justify-between gap-1">
                                <span
                                    :class="[
                                        'size-6 rounded-full text-xs font-black flex items-center justify-center shrink-0',
                                        lot.status !== 'rejected' && (step.order < currentOrder || lot.status === 'done')
                                            ? 'bg-teal-600 text-white'
                                            : step.order === currentOrder && lot.status !== 'rejected'
                                              ? 'bg-primary text-white'
                                              : 'bg-slate-200 text-slate-600'
                                    ]"
                                >
                                    <span
                                        v-if="lot.status !== 'rejected' && (step.order < currentOrder || (lot.status === 'done' && step.order === 7))"
                                        class="material-symbols-outlined text-sm"
                                    >
                                        check
                                    </span>
                                    <template v-else>{{ step.order }}</template>
                                </span>
                                <span
                                    v-if="step.order === currentOrder && lot.status !== 'rejected' && lot.status !== 'done'"
                                    class="px-1.5 py-0.5 rounded-md bg-primary text-white text-xs font-black uppercase"
                                >
                                    Hiện tại
                                </span>
                            </div>
                            <p class="text-xs font-bold leading-snug">
                                {{ step.shortLabel }}
                            </p>
                        </div>
                    </div>

                    <div
                        v-if="lot.status === 'rejected'"
                        class="mt-4 p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-start gap-2"
                    >
                        <span class="material-symbols-outlined text-base shrink-0 mt-0.5">report</span>
                        <div>
                            <p class="font-black">Lô hàng đang ở trạng thái Từ chối</p>
                            <p v-if="lot.rejected_reason" class="font-semibold mt-0.5">
                                Lý do: {{ lot.rejected_reason }}
                            </p>
                        </div>
                    </div>
                </div>

                <!-- Lot Metadata Grid -->
                <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div class="bg-white rounded-2xl p-4 border border-primary/5 shadow-sm">
                        <p class="text-xs font-bold text-slate-400">Nguồn tàu & Loại hàng</p>
                        <p class="text-sm font-display font-black text-[#1e293b] mt-1 truncate">{{ lot.vessel_name }}</p>
                        <p class="text-xs font-semibold text-slate-500 truncate mt-0.5">{{ lot.cargo_type || '—' }}</p>
                    </div>

                    <div class="bg-white rounded-2xl p-4 border border-primary/5 shadow-sm">
                        <p class="text-xs font-bold text-slate-400">Sản lượng (Dự kiến / Chốt)</p>
                        <p class="text-sm font-display font-black text-[#1e293b] mt-1">
                            {{ formatNumber(lot.estimated_quantity) }} /
                            <span class="text-teal-600">{{ formatNumber(lot.actual_quantity) }}</span> tấn
                        </p>
                        <p v-if="lot.data_summary?.note" class="text-xs font-semibold text-slate-500 truncate mt-0.5">
                            {{ lot.data_summary.note }}
                        </p>
                    </div>

                    <div class="bg-white rounded-2xl p-4 border border-primary/5 shadow-sm">
                        <p class="text-xs font-bold text-slate-400">Thông tin ĐNTT</p>
                        <p class="text-sm font-display font-black text-primary mt-1">
                            {{ formatCurrency(lot.dntt_amount) }}
                        </p>
                        <p class="text-xs font-semibold text-slate-500 truncate mt-0.5">
                            {{ lot.payment_request_id ? `Liên kết ĐNTT: ${lot.payment_request_id.slice(0, 8)}...` : (lot.dntt_note || 'Chưa lập ĐNTT') }}
                        </p>
                    </div>

                    <div class="bg-white rounded-2xl p-4 border border-primary/5 shadow-sm">
                        <p class="text-xs font-bold text-slate-400">Người tạo & Cập nhật</p>
                        <p class="text-sm font-bold text-[#1e293b] mt-1 truncate">
                            {{ lot.created_by_name || lot.created_by_username || '—' }}
                        </p>
                        <p class="text-xs font-semibold text-slate-500 mt-0.5">
                            {{ formatDateTime(lot.updated_at || lot.created_at) }}
                        </p>
                    </div>
                </div>

                <!-- Contextual Action Panel -->
                <div
                    v-if="lot.status !== 'done'"
                    class="bg-white rounded-3xl p-5 border border-primary/10 shadow-soft space-y-4"
                >
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h4 class="text-sm font-display font-black text-[#1e293b]">
                                Thao tác xử lý bước hiện tại
                            </h4>
                            <p class="text-xs font-semibold text-slate-500 mt-0.5">
                                {{ currentStepMeta.description }}
                            </p>
                        </div>
                    </div>

                    <div
                        v-if="actionError"
                        class="p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 text-xs font-bold flex items-center gap-2"
                    >
                        <span class="material-symbols-outlined text-base">error</span>
                        <span>{{ actionError }}</span>
                    </div>

                    <!-- No permission notice -->
                    <div
                        v-if="allowedActions.length === 0"
                        class="p-4 rounded-2xl bg-slate-50 border border-slate-200/70 text-xs font-semibold text-slate-500 flex items-center gap-2"
                    >
                        <span class="material-symbols-outlined text-base text-slate-400">lock</span>
                        <span>
                            Bạn đang ở chế độ xem. Bước này yêu cầu quyền
                            <strong class="text-[#1e293b]">{{ currentStepMeta.shortLabel }}</strong>.
                        </span>
                    </div>

                    <template v-else>
                        <!-- Step 2: Finalize Data inputs -->
                        <div v-if="canPerform('finalize_data')" class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div class="space-y-1.5">
                                <label class="text-xs font-bold text-[#1e293b]">
                                    Sản lượng chốt thực tế (tấn) <span class="text-rose-600">*</span>
                                </label>
                                <input
                                    v-model="actualQuantity"
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    placeholder="Nhập sản lượng thực tế..."
                                    class="w-full h-10 px-3.5 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-xs font-bold text-[#1e293b] focus:bg-white focus:border-primary outline-none"
                                />
                            </div>
                            <div class="space-y-1.5">
                                <label class="text-xs font-bold text-[#1e293b]">
                                    Ghi chú chốt số liệu
                                </label>
                                <input
                                    v-model="finalizeNote"
                                    type="text"
                                    placeholder="VD: Đã đối chiếu phiếu cân & biên bản sà lan..."
                                    class="w-full h-10 px-3.5 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-xs font-semibold text-[#1e293b] focus:bg-white focus:border-primary outline-none"
                                />
                            </div>
                        </div>

                        <!-- Step 4: DNTT Drafting inputs -->
                        <div v-if="canPerform('submit_dntt')" class="space-y-4">
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div class="space-y-1.5">
                                    <label class="text-xs font-bold text-[#1e293b]">
                                        Số tiền ĐNTT (VNĐ) <span class="text-rose-600">*</span>
                                    </label>
                                    <input
                                        v-model="dnttAmount"
                                        type="number"
                                        min="0"
                                        placeholder="VD: 125000000"
                                        class="w-full h-10 px-3.5 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-xs font-bold text-[#1e293b] focus:bg-white focus:border-primary outline-none"
                                    />
                                </div>
                                <div class="space-y-1.5">
                                    <label class="text-xs font-bold text-[#1e293b]">
                                        Nội dung / Ghi chú ĐNTT
                                    </label>
                                    <input
                                        v-model="dnttNote"
                                        type="text"
                                        placeholder="VD: Thanh toán cước bốc xếp lô hàng..."
                                        class="w-full h-10 px-3.5 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-xs font-semibold text-[#1e293b] focus:bg-white focus:border-primary outline-none"
                                    />
                                </div>
                            </div>

                            <div v-if="!lot.payment_request_id" class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-200/80 space-y-3">
                                <label class="flex items-center gap-2.5 cursor-pointer select-none">
                                    <input
                                        v-model="createPaymentRequest"
                                        type="checkbox"
                                        class="size-4 rounded accent-primary"
                                    />
                                    <span class="text-xs font-bold text-[#1e293b]">
                                        Tự động tạo & liên kết hồ sơ sang module Duyệt Thanh Toán (payment_requests)
                                    </span>
                                </label>

                                <div v-if="createPaymentRequest" class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                                    <input
                                        v-model="beneficiaryName"
                                        type="text"
                                        placeholder="Đơn vị thụ hưởng"
                                        class="h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-[#1e293b] focus:border-primary outline-none"
                                    />
                                    <input
                                        v-model="bankAccount"
                                        type="text"
                                        placeholder="Số tài khoản"
                                        class="h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-[#1e293b] focus:border-primary outline-none"
                                    />
                                    <input
                                        v-model="bankName"
                                        type="text"
                                        placeholder="Ngân hàng"
                                        class="h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-[#1e293b] focus:border-primary outline-none"
                                    />
                                </div>
                            </div>
                        </div>

                        <!-- Common comment box -->
                        <div class="space-y-1.5">
                            <label class="text-xs font-bold text-[#1e293b]">
                                Ghi chú / Lý do xử lý
                            </label>
                            <textarea
                                v-model="comment"
                                rows="2"
                                placeholder="Nhập nhận xét hoặc lý do (bắt buộc nếu Trả lại / Từ chối)..."
                                class="w-full p-3 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-xs font-semibold text-[#1e293b] focus:bg-white focus:border-primary outline-none resize-none"
                            ></textarea>
                        </div>

                        <!-- Action Buttons -->
                        <div class="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                            <!-- Step 1 -->
                            <button
                                v-if="canPerform('leader_reject')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('leader_reject')"
                                class="px-4 py-2 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                            >
                                Từ chối lô
                            </button>
                            <button
                                v-if="canPerform('leader_approve')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('leader_approve')"
                                class="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all disabled:opacity-50"
                            >
                                Trưởng nhóm duyệt → Làm hàng
                            </button>

                            <!-- Step 2 -->
                            <button
                                v-if="canPerform('finalize_data')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('finalize_data')"
                                class="px-5 py-2 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all active:scale-95 shadow-sm disabled:opacity-50"
                            >
                                Xác nhận Chốt số liệu
                            </button>

                            <!-- Step 3 -->
                            <button
                                v-if="canPerform('reopen_handling')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('reopen_handling')"
                                class="px-4 py-2 rounded-2xl bg-white border border-slate-200 hover:border-primary text-slate-600 hover:text-primary text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                            >
                                Mở lại Làm hàng
                            </button>
                            <button
                                v-if="canPerform('start_dntt')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('start_dntt')"
                                class="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all disabled:opacity-50"
                            >
                                Bắt đầu Làm ĐNTT
                            </button>

                            <!-- Step 4 -->
                            <button
                                v-if="canPerform('submit_dntt')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('submit_dntt')"
                                class="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all disabled:opacity-50"
                            >
                                Trình Kế toán duyệt ĐNTT
                            </button>

                            <!-- Step 5 -->
                            <button
                                v-if="canPerform('accountant_reject')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('accountant_reject')"
                                class="px-4 py-2 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                            >
                                Kế toán từ chối
                            </button>
                            <button
                                v-if="canPerform('accountant_return')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('accountant_return')"
                                class="px-4 py-2 rounded-2xl bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                            >
                                Trả lại Làm ĐNTT
                            </button>
                            <button
                                v-if="canPerform('accountant_approve')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('accountant_approve')"
                                class="px-5 py-2 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all active:scale-95 shadow-sm disabled:opacity-50"
                            >
                                Kế toán duyệt → Trưởng phòng
                            </button>

                            <!-- Step 6 -->
                            <button
                                v-if="canPerform('manager_reject')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('manager_reject')"
                                class="px-4 py-2 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                            >
                                Trưởng phòng từ chối
                            </button>
                            <button
                                v-if="canPerform('manager_return')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('manager_return')"
                                class="px-4 py-2 rounded-2xl bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                            >
                                Trả lại Làm ĐNTT
                            </button>
                            <button
                                v-if="canPerform('manager_approve')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('manager_approve')"
                                class="px-5 py-2 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all active:scale-95 shadow-sm disabled:opacity-50"
                            >
                                Trưởng phòng duyệt → Done
                            </button>

                            <!-- Rejected reopen -->
                            <button
                                v-if="canPerform('reopen_rejected')"
                                type="button"
                                :disabled="!!processingAction"
                                @click="executeAction('reopen_rejected')"
                                class="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all disabled:opacity-50"
                            >
                                Khôi phục lô hàng
                            </button>
                        </div>
                    </template>
                </div>

                <!-- Audit Log Timeline -->
                <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-soft">
                    <h4 class="text-sm font-display font-black text-[#1e293b] mb-4 flex items-center gap-2">
                        <span class="material-symbols-outlined text-primary text-lg">history</span>
                        Lịch sử phê duyệt & chuyển bước
                    </h4>

                    <div v-if="loadingLogs" class="py-6 text-center text-xs font-bold text-slate-400">
                        Đang tải lịch sử...
                    </div>

                    <div v-else-if="logs.length === 0" class="py-6 text-center text-xs font-semibold text-slate-400">
                        Chưa có nhật ký xử lý nào.
                    </div>

                    <div v-else class="space-y-3">
                        <div
                            v-for="log in logs"
                            :key="log.id"
                            class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex flex-wrap items-start justify-between gap-3"
                        >
                            <div class="flex items-start gap-3 min-w-0">
                                <div
                                    :class="[
                                        'size-8 rounded-xl flex items-center justify-center shrink-0',
                                        ACTION_BADGE_META[log.action]?.badgeClass || 'bg-slate-100 text-slate-600'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-base">
                                        {{ ACTION_BADGE_META[log.action]?.icon || 'history' }}
                                    </span>
                                </div>
                                <div class="min-w-0">
                                    <p class="text-xs font-black text-[#1e293b]">
                                        {{ ShipmentLotEngine.getActionLabel(log.action) }}
                                    </p>
                                    <p class="text-xs font-semibold text-slate-500 mt-0.5">
                                        {{ log.actor_name || log.actor_username }}
                                        <span class="text-slate-400">({{ getRoleLabel(log.actor_role) }})</span>
                                    </p>
                                    <p v-if="log.comment" class="text-xs font-semibold text-[#1e293b] mt-1.5 bg-white px-3 py-1.5 rounded-xl border border-slate-200/70">
                                        "{{ log.comment }}"
                                    </p>
                                </div>
                            </div>
                            <span class="text-xs font-bold text-slate-400 shrink-0">
                                {{ formatDateTime(log.created_at) }}
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
