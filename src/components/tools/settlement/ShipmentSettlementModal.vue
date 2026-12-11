<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import type { Vessel, Barge } from '@/services/excel/WeighbridgeService';
import type {
    SettlementContract,
    DailyFuelPrice,
    BargeDemurrageItem,
    SettlementSummary,
    SettlementTicketFlows
} from '@/types/settlement';
import {
    DEFAULT_GREEN_WOOD_CONTRACT,
    calculateBargeDemurrage,
    calculateAverageFuelPrice,
    resolveFuelTier,
    computeSettlementSummary
} from '@/services/settlement/BargeDemurrageService';
import { SettlementExcelExporter } from '@/services/excel/SettlementExcelExporter';
import BargeDemurrageTable from './BargeDemurrageTable.vue';
import DebitNotePreview from './DebitNotePreview.vue';
import WorkflowDiagram from '@/components/workflow/WorkflowDiagram.vue';
import WorkflowBuilder from '@/components/workflow/WorkflowBuilder.vue';
import PaymentRequestModal from '@/components/workflow/PaymentRequestModal.vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import { PaymentWorkflowService, DEFAULT_PAYMENT_WORKFLOW } from '@/services/workflow/PaymentWorkflowService';
import { authStore, getRoleLabel } from '@/stores/auth';
import type {
    ApprovalWorkflow,
    PaymentApprovalLog,
    PaymentRequest,
    PaymentRequestStatus,
    WorkflowAction
} from '@/types/paymentWorkflow';
import { useToast } from '@/composables/useToast';

const props = defineProps<{
    isOpen: boolean;
    vessel: Vessel | null;
    barges: Barge[];
    allTickets?: any[];
}>();

const emit = defineEmits<{
    (e: 'close'): void;
    (e: 'export', summary: SettlementSummary): void;
}>();

const { addToast } = useToast();

const activeTab = ref<'demurrage' | 'debitNote' | 'fuel' | 'workflow'>('demurrage');
const currentContract = ref<SettlementContract>(DEFAULT_GREEN_WOOD_CONTRACT);
const selectedFuelTierId = ref<string>('tier_3');

// Nhật ký giá dầu DO mặc định (mẫu tàu EPOCH WIND)
const dailyFuelPrices = ref<DailyFuelPrice[]>([
    { date: '2026-10-19', price: 28800 },
    { date: '2026-10-20', price: 28800 },
    { date: '2026-10-21', price: 28800 },
    { date: '2026-10-22', price: 29250 },
    { date: '2026-10-23', price: 29250 },
    { date: '2026-10-24', price: 29250 },
    { date: '2026-10-25', price: 29250 },
    { date: '2026-10-26', price: 29250 },
    { date: '2026-10-27', price: 29250 },
    { date: '2026-10-28', price: 29250 },
    { date: '2026-10-29', price: 30240 },
    { date: '2026-10-30', price: 30240 }
]);

const newFuelDate = ref('');
const newFuelPrice = ref<number>(29000);

// Danh sách sà lan lưu neo
const demurrageBarges = ref<BargeDemurrageItem[]>([]);

// Tùy chỉnh dịch vụ
const serviceSelections = ref<Record<string, { enabled?: boolean; customPrice?: number; customQuantity?: number }>>({});

const isExporting = ref(false);

// =========================================================================
// TAB 4: TRÌNH DUYỆT & WORKFLOW
// =========================================================================
const workflows = ref<ApprovalWorkflow[]>([DEFAULT_PAYMENT_WORKFLOW]);
const vesselRequests = ref<PaymentRequest[]>([]);
const selectedPaymentRequestId = ref<string | null>(null);
const approvalLogs = ref<PaymentApprovalLog[]>([]);
const loadingWorkflowData = ref(false);
const loadingLogs = ref(false);
const showCreatePaymentModal = ref(false);
const editingPaymentRequest = ref<PaymentRequest | null>(null);
const showWorkflowDesignerModal = ref(false);
const workflowComment = ref('');
const processingWorkflowAction = ref<WorkflowAction | null>(null);
const workflowActionError = ref('');

const isAdmin = computed(() => authStore.role === 'admin');
const vesselNameKey = computed(() => props.vessel?.name || 'EPOCH WIND');

const totalSettlementAmount = computed(() => {
    return Math.round((currentSummary.value.totalAmountDntt1 || 0) + (currentSummary.value.totalAmountDntt2 || 0));
});

const settlementPrefill = computed<Partial<PaymentRequest>>(() => ({
    title: `Quyết toán & ĐNTT - ${vesselNameKey.value}`,
    payment_type: 'service',
    amount: totalSettlementAmount.value,
    beneficiary_name: currentContract.value.beneficiaryInfo?.name || currentContract.value.customerName,
    bank_account: currentContract.value.beneficiaryInfo?.accountNo || '',
    bank_name: currentContract.value.beneficiaryInfo?.bank || '',
    vessel_name: vesselNameKey.value,
    description: `Đề nghị thanh toán cho tàu ${vesselNameKey.value} theo HĐ ${currentContract.value.agreementNo} (ĐNTT 1: ${currentSummary.value.totalAmountDntt1.toLocaleString('vi-VN')} đ, ĐNTT 2: ${currentSummary.value.totalAmountDntt2.toLocaleString('vi-VN')} đ).`,
    settlement_metadata: {
        agreementNo: currentContract.value.agreementNo,
        serviceOrderNo: currentSummary.value.serviceOrderNo,
        dntt1: currentSummary.value.totalAmountDntt1,
        dntt2: currentSummary.value.totalAmountDntt2
    }
}));

const selectedPaymentRequest = computed<PaymentRequest | null>(() => {
    if (vesselRequests.value.length === 0) return null;
    return (
        vesselRequests.value.find(r => r.id === selectedPaymentRequestId.value) ||
        vesselRequests.value[0] ||
        null
    );
});

const defaultWorkflow = computed<ApprovalWorkflow>(() => {
    return (
        workflows.value.find(w => w.is_default && w.is_active) ||
        workflows.value.find(w => w.is_default) ||
        workflows.value[0] ||
        DEFAULT_PAYMENT_WORKFLOW
    );
});

const selectedRequestWorkflow = computed<ApprovalWorkflow>(() => {
    if (!selectedPaymentRequest.value) return defaultWorkflow.value;
    return (
        workflows.value.find(w => w.id === selectedPaymentRequest.value?.workflow_id) ||
        defaultWorkflow.value
    );
});

const currentRequestStep = computed(() => {
    if (!selectedPaymentRequest.value?.current_step_id) return null;
    return (
        selectedRequestWorkflow.value.steps.find(
            s => s.id === selectedPaymentRequest.value?.current_step_id
        ) || null
    );
});

const isRequestOwner = computed(() => {
    return Boolean(
        selectedPaymentRequest.value &&
        authStore.user &&
        selectedPaymentRequest.value.requester_username === authStore.user
    );
});

const canApproveSelectedStep = computed(() => {
    if (!selectedPaymentRequest.value || selectedPaymentRequest.value.status !== 'pending') {
        return false;
    }
    if (!currentRequestStep.value) return false;
    return PaymentWorkflowEngine.canUserApproveStep(currentRequestStep.value, {
        username: authStore.user,
        role: authStore.role
    });
});

const canResubmitSelected = computed(() => {
    if (!selectedPaymentRequest.value) return false;
    return (
        (selectedPaymentRequest.value.status === 'draft' || selectedPaymentRequest.value.status === 'returned') &&
        (isRequestOwner.value || isAdmin.value)
    );
});

const canCancelSelected = computed(() => {
    if (!selectedPaymentRequest.value) return false;
    return (
        ['draft', 'pending', 'returned'].includes(selectedPaymentRequest.value.status) &&
        (isRequestOwner.value || isAdmin.value)
    );
});

const hasAnyWorkflowAction = computed(() => {
    return canApproveSelectedStep.value || canResubmitSelected.value || canCancelSelected.value;
});

const WORKFLOW_STATUS_META: Record<PaymentRequestStatus, { label: string; badgeClass: string }> = {
    draft: { label: 'Bản nháp', badgeClass: 'bg-slate-100 text-slate-600' },
    pending: { label: 'Đang chờ duyệt', badgeClass: 'bg-amber-50 text-amber-600' },
    approved: { label: 'Đã phê duyệt', badgeClass: 'bg-teal-50 text-teal-600' },
    rejected: { label: 'Đã từ chối', badgeClass: 'bg-rose-50 text-rose-600' },
    returned: { label: 'Trả lại chỉnh sửa', badgeClass: 'bg-orange-50 text-orange-600' },
    cancelled: { label: 'Đã hủy', badgeClass: 'bg-slate-100 text-slate-500' }
};

const WORKFLOW_ACTION_META: Record<WorkflowAction, { label: string; colorClass: string; icon: string }> = {
    submit: { label: 'Gửi duyệt', colorClass: 'bg-primary/10 text-primary', icon: 'send' },
    approve: { label: 'Đã duyệt', colorClass: 'bg-teal-50 text-teal-600', icon: 'check_circle' },
    reject: { label: 'Từ chối', colorClass: 'bg-rose-50 text-rose-600', icon: 'cancel' },
    return: { label: 'Trả lại chỉnh sửa', colorClass: 'bg-orange-50 text-orange-600', icon: 'reply' },
    resubmit: { label: 'Gửi lại đề nghị', colorClass: 'bg-primary/10 text-primary', icon: 'refresh' },
    cancel: { label: 'Hủy đề nghị', colorClass: 'bg-slate-100 text-slate-600', icon: 'block' }
};

async function loadSelectedRequestLogs(requestId?: string | null) {
    if (!requestId) {
        approvalLogs.value = [];
        return;
    }
    loadingLogs.value = true;
    try {
        approvalLogs.value = await PaymentWorkflowService.getApprovalLogs(requestId);
    } finally {
        loadingLogs.value = false;
    }
}

async function loadWorkflowData() {
    loadingWorkflowData.value = true;
    try {
        const withTimeout = <T>(promise: Promise<T>, fallback: T, ms = 5000): Promise<T> =>
            Promise.race([
                promise.catch(() => fallback),
                new Promise<T>(resolve => setTimeout(() => resolve(fallback), ms))
            ]);

        const [wfList, reqList] = await Promise.all([
            withTimeout(PaymentWorkflowService.getWorkflows(), [DEFAULT_PAYMENT_WORKFLOW]),
            withTimeout(PaymentWorkflowService.getPaymentRequests({ vesselName: vesselNameKey.value }), [])
        ]);
        workflows.value = wfList.length > 0 ? wfList : [DEFAULT_PAYMENT_WORKFLOW];
        vesselRequests.value = reqList;
        if (reqList.length > 0) {
            const stillExists = reqList.some(r => r.id === selectedPaymentRequestId.value);
            if (!stillExists && reqList[0]) {
                selectedPaymentRequestId.value = reqList[0].id;
            }
        } else {
            selectedPaymentRequestId.value = null;
        }
        await loadSelectedRequestLogs(selectedPaymentRequest.value?.id);
    } catch (err) {
        console.error('Error loading settlement workflow data:', err);
        workflows.value = [DEFAULT_PAYMENT_WORKFLOW];
        vesselRequests.value = [];
    } finally {
        loadingWorkflowData.value = false;
    }
}

watch(
    () => [props.isOpen, vesselNameKey.value] as const,
    ([open]) => {
        if (open) {
            loadWorkflowData();
        }
    },
    { immediate: true }
);

watch(
    () => selectedPaymentRequest.value?.id,
    (newId) => {
        workflowActionError.value = '';
        workflowComment.value = '';
        loadSelectedRequestLogs(newId);
    }
);

function openCreateSettlementPayment() {
    editingPaymentRequest.value = null;
    showCreatePaymentModal.value = true;
}

function openEditSettlementPayment(req: PaymentRequest) {
    editingPaymentRequest.value = req;
    showCreatePaymentModal.value = true;
}

async function handleSettlementPaymentSaved(saved: PaymentRequest) {
    showCreatePaymentModal.value = false;
    editingPaymentRequest.value = null;
    selectedPaymentRequestId.value = saved.id;
    await loadWorkflowData();
}

async function handleSettlementWorkflowAction(action: WorkflowAction) {
    if (!selectedPaymentRequest.value || processingWorkflowAction.value) return;

    if ((action === 'return' || action === 'reject') && !workflowComment.value.trim()) {
        workflowActionError.value =
            action === 'return'
                ? 'Vui lòng nhập lý do trả lại để người đề nghị chỉnh sửa.'
                : 'Vui lòng nhập lý do từ chối đề nghị thanh toán.';
        return;
    }

    workflowActionError.value = '';
    processingWorkflowAction.value = action;
    try {
        const res = await PaymentWorkflowService.executeWorkflowAction(
            selectedPaymentRequest.value,
            selectedRequestWorkflow.value,
            action,
            {
                username: authStore.user,
                displayName: authStore.displayName,
                role: authStore.role
            },
            workflowComment.value.trim() || null
        );

        if (res.error || !res.request) {
            workflowActionError.value = res.error || 'Không thể xử lý thao tác.';
            addToast(workflowActionError.value, 'error');
            return;
        }

        addToast('Đã cập nhật trạng thái phê duyệt thành công!', 'success');
        workflowComment.value = '';
        await loadWorkflowData();
    } catch (err: any) {
        workflowActionError.value = err?.message || 'Lỗi khi xử lý thao tác.';
        addToast(workflowActionError.value, 'error');
    } finally {
        processingWorkflowAction.value = null;
    }
}

function formatWorkflowDateTime(iso?: string | null) {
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
}

function initBargesFromProps() {
    if (!props.barges || props.barges.length === 0) {
        demurrageBarges.value = [];
        return;
    }

    demurrageBarges.value = props.barges.map(b => {
        // Lấy ngày giờ đến/rời từ cột db hoặc config nếu có
        const arr = b.arrival_time || b.config?.arrivalTime || '';
        const dep = b.departure_time || b.config?.departureTime || '';

        // Tổng tấn thực nhận/giao: tính từ danh sách xe của sà lan hoặc allTickets
        const matchedTickets = Array.isArray(b.trucks) && b.trucks.length > 0
            ? b.trucks
            : (Array.isArray(props.allTickets)
                ? props.allTickets.filter((t: any) => t.barge_id === b.id || t.bargeName === b.name)
                : []);

        const totalNetKg = matchedTickets.reduce((sum: number, t: any) => sum + (Number(t.weightNet) || 0), 0);
        const dischargedTons = Math.round((totalNetKg / 1000) * 100) / 100;

        const calc = calculateBargeDemurrage(
            arr,
            dep,
            dischargedTons,
            currentContract.value.freeDemurrageDays,
            currentContract.value.demurrageRatePerTonDay
        );

        return {
            bargeId: b.id,
            bargeName: b.name,
            arrivalTime: arr,
            departureTime: dep,
            receivedTons: dischargedTons,
            dischargedTons,
            totalDays: calc.totalDays,
            freeDays: calc.freeDays,
            excessDaysRaw: calc.excessDaysRaw,
            excessDaysRounded: calc.excessDaysRounded,
            ratePerTonDay: currentContract.value.demurrageRatePerTonDay,
            amount: calc.amount,
            area: 'Nguyên Ngọc'
        };
    });
}

watch(() => props.barges, () => {
    initBargesFromProps();
}, { immediate: true, deep: true });

// Tự động phân loại khối lượng từ allTickets
const ticketTonnage = computed(() => {
    let expWarehouse = 0;
    let dirBarge = 0;

    if (Array.isArray(props.allTickets) && props.allTickets.length > 0) {
        for (const t of props.allTickets) {
            const flow = String(t.flowType || t.flow_type || '').toUpperCase();
            const note = String(t.note || t.sourceOrRemark || '').toUpperCase();
            const yard = String(t.yard || t.originWarehouseName || '').toUpperCase();
            const tons = (Number(t.weightNet) || 0) > 200 ? (Number(t.weightNet) / 1000) : (Number(t.weightNet) || 0);

            if (flow === 'EXPORT' || note.includes('XUẤT KHO') || yard.includes('KHO')) {
                expWarehouse += tons;
            } else {
                dirBarge += tons;
            }
        }
    } else {
        // Fallback từ các sà lan của tàu mẫu
        expWarehouse = 8181.13;
        dirBarge = 2319.49;
    }

    return {
        exportWarehouseTons: Math.round(expWarehouse * 100) / 100,
        directBargeTons: Math.round(dirBarge * 100) / 100,
        customsTons: Math.round((expWarehouse + dirBarge) * 100) / 100
    };
});

// Tính giá dầu bình quân
const averageFuelPrice = computed(() => {
    return calculateAverageFuelPrice(dailyFuelPrices.value);
});

// Tự động gợi ý bậc dầu khi đổi nhật ký giá dầu
function autoSelectFuelTier() {
    const tier = resolveFuelTier(averageFuelPrice.value, currentContract.value.fuelTiers);
    selectedFuelTierId.value = tier.id;
    addToast(`Đã áp dụng khung giá dầu: ${tier.label} (Giá TB: ${averageFuelPrice.value.toLocaleString('vi-VN')} đ/lít)`, 'info');
}

function handleAddFuelPrice() {
    if (!newFuelDate.value || !newFuelPrice.value) {
        addToast('Vui lòng chọn ngày và mức giá dầu!', 'error');
        return;
    }
    dailyFuelPrices.value.push({
        date: newFuelDate.value,
        price: Number(newFuelPrice.value)
    });
    newFuelDate.value = '';
    autoSelectFuelTier();
}

function handleRemoveFuelPrice(idx: number) {
    dailyFuelPrices.value.splice(idx, 1);
    autoSelectFuelTier();
}

// Tổng hợp quyết toán phản ứng thời gian thực
const currentSummary = computed<SettlementSummary>(() => {
    return computeSettlementSummary({
        vesselName: props.vessel?.name || 'EPOCH WIND',
        contract: currentContract.value,
        fuelTierId: selectedFuelTierId.value,
        dailyFuelPrices: dailyFuelPrices.value,
        barges: demurrageBarges.value,
        serviceSelections: serviceSelections.value,
        totalExportWarehouseTons: ticketTonnage.value.exportWarehouseTons,
        totalDirectBargeTons: ticketTonnage.value.directBargeTons,
        totalCustomsTons: ticketTonnage.value.customsTons,
        truckingDetails: [
            { serviceId: 'truck_binh_phuoc', quantityTons: 61.2 },
            { serviceId: 'truck_tan_hiep', quantityTons: 172.5 },
            { serviceId: 'truck_tan_khanh', quantityTons: 35.8 }
        ]
    });
});

function handleToggleItem(payload: { isDntt1: boolean; id: string; enabled: boolean }) {
    const existing = serviceSelections.value[payload.id] || {};
    existing.enabled = payload.enabled;
    serviceSelections.value[payload.id] = existing;
}

const classifiedTicketFlows = computed<SettlementTicketFlows>(() => {
    const exportWarehouseTickets: any[] = [];
    const directBargeTickets: any[] = [];
    const truckRoadTickets: any[] = [];

    if (Array.isArray(props.allTickets) && props.allTickets.length > 0) {
        for (const t of props.allTickets) {
            const flow = String(t.flowType || t.flow_type || '').toUpperCase();
            const note = String(t.note || t.sourceOrRemark || '').toUpperCase();
            const yard = String(t.yard || t.originWarehouseName || '').toUpperCase();

            if (flow === 'TRUCK') {
                truckRoadTickets.push(t);
            } else if (flow === 'EXPORT' || note.includes('XUẤT KHO') || yard.includes('KHO')) {
                exportWarehouseTickets.push(t);
            } else {
                directBargeTickets.push(t);
            }
        }
    }

    return {
        exportWarehouseTickets,
        directBargeTickets,
        truckRoadTickets
    };
});

async function handleExportExcel() {
    if (isExporting.value) return;
    isExporting.value = true;
    try {
        const filename = await SettlementExcelExporter.exportSettlementWorkbook(
            currentSummary.value,
            classifiedTicketFlows.value
        );
        addToast(`Đã xuất file Quyết toán & ĐNTT thành công (${filename})!`, 'success');
        emit('export', currentSummary.value);
    } catch (error) {
        console.error('Lỗi xuất Excel quyết toán:', error);
        addToast('Có lỗi khi tạo file Excel quyết toán. Vui lòng thử lại.', 'error');
    } finally {
        isExporting.value = false;
    }
}

onMounted(() => {
    initBargesFromProps();
});
</script>

<template>
    <div
        v-if="isOpen"
        class="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in"
    >
        <div
            class="bg-background-light w-full max-w-6xl max-h-[92vh] rounded-[2rem] border border-primary/20 shadow-2xl flex flex-col overflow-hidden"
            @click.stop
        >
            <!-- Modal Header -->
            <div class="px-6 py-4 bg-white border-b border-slate-200/80 flex items-center justify-between shrink-0">
                <div class="flex items-center gap-3">
                    <div class="size-10 rounded-2xl bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-600">
                        <span class="material-symbols-outlined text-xl">receipt_long</span>
                    </div>
                    <div>
                        <h2 class="text-xl font-display font-black text-[#1e293b] flex items-center gap-2">
                            <span>QUYẾT TOÁN LÔ HÀNG & ĐỀ NGHỊ THANH TOÁN</span>
                            <span class="px-2 py-0.5 rounded-lg bg-primary/10 text-primary text-xs font-mono font-bold">
                                {{ vessel?.name || 'EPOCH WIND' }}
                            </span>
                        </h2>
                        <p class="text-xs text-slate-500 font-medium mt-0.5">
                            {{ currentContract.customerName }} • HĐ: <span class="font-mono font-bold text-slate-700">{{ currentContract.agreementNo }}</span>
                        </p>
                    </div>
                </div>

                <div class="flex items-center gap-2">
                    <button
                        type="button"
                        @click="emit('close')"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                        title="Đóng"
                    >
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>
            </div>

            <!-- Top Controls Bar -->
            <div class="bg-white px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <!-- Tabs navigation -->
                <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center gap-1">
                    <button
                        type="button"
                        @click="activeTab = 'demurrage'"
                        class="px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5 cursor-pointer"
                        :class="activeTab === 'demurrage' ? 'bg-primary text-white shadow-soft' : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'"
                    >
                        <span class="material-symbols-outlined text-[13px]">directions_boat</span>
                        <span>1. Bảng kê Lưu sà lan</span>
                    </button>
                    <button
                        type="button"
                        @click="activeTab = 'debitNote'"
                        class="px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5 cursor-pointer"
                        :class="activeTab === 'debitNote' ? 'bg-primary text-white shadow-soft' : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'"
                    >
                        <span class="material-symbols-outlined text-[13px]">description</span>
                        <span>2. Xem trước ĐNTT 1 & 2</span>
                    </button>
                    <button
                        type="button"
                        @click="activeTab = 'fuel'"
                        class="px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5 cursor-pointer"
                        :class="activeTab === 'fuel' ? 'bg-primary text-white shadow-soft' : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'"
                    >
                        <span class="material-symbols-outlined text-xs">local_gas_station</span>
                        <span>3. Nhật ký Giá dầu DO</span>
                    </button>
                    <button
                        type="button"
                        @click="activeTab = 'workflow'"
                        class="px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5 cursor-pointer"
                        :class="activeTab === 'workflow' ? 'bg-primary text-white shadow-soft' : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'"
                    >
                        <span class="material-symbols-outlined text-xs">account_tree</span>
                        <span>4. Trình duyệt & Workflow</span>
                        <span
                            v-if="vesselRequests.length > 0"
                            :class="[
                                'px-1.5 py-0.5 rounded-full text-xs font-black leading-none',
                                activeTab === 'workflow' ? 'bg-white text-primary' : 'bg-primary/15 text-primary'
                            ]"
                        >
                            {{ vesselRequests.length }}
                        </span>
                    </button>
                </div>

                <!-- Fuel Tier Selector -->
                <div class="flex items-center gap-2">
                    <label class="text-xs font-bold text-slate-600">Bậc giá dầu áp dụng:</label>
                    <select
                        v-model="selectedFuelTierId"
                        class="h-7 px-3 bg-white border border-slate-200 rounded-[8px] text-xs font-bold text-[#1e293b] focus:outline-none focus:border-primary font-mono cursor-pointer"
                    >
                        <option
                            v-for="tier in currentContract.fuelTiers"
                            :key="tier.id"
                            :value="tier.id"
                        >
                            {{ tier.label }} (VND/lít)
                        </option>
                    </select>

                    <button
                        type="button"
                        @click="autoSelectFuelTier"
                        class="h-7 px-2.5 bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 rounded-[8px] text-xs font-bold flex items-center gap-1 transition-all cursor-pointer"
                        title="Tự động chọn bậc theo giá dầu DO trung bình của các ngày làm hàng"
                    >
                        <span class="material-symbols-outlined text-[13px]">auto_mode</span>
                        <span>Khớp giá TB</span>
                    </button>
                </div>
            </div>

            <!-- Modal Body Content -->
            <div class="flex-1 overflow-y-auto p-6 space-y-4">
                <!-- TAB 1: BẢNG KÊ LƯU SÀ LAN -->
                <div v-show="activeTab === 'demurrage'">
                    <BargeDemurrageTable
                        v-model="demurrageBarges"
                        :free-days="currentContract.freeDemurrageDays"
                        :rate-per-ton-day="currentContract.demurrageRatePerTonDay"
                        :vat-rate="currentContract.vatRate"
                    />
                </div>

                <!-- TAB 2: XEM TRƯỚC ĐNTT -->
                <div v-show="activeTab === 'debitNote'">
                    <DebitNotePreview
                        :summary="currentSummary"
                        @toggle:item="handleToggleItem"
                    />
                </div>

                <!-- TAB 3: NHẬT KÝ GIÁ DẦU DO -->
                <div v-show="activeTab === 'fuel'" class="space-y-4">
                    <div class="flex items-center justify-between">
                        <div>
                            <h3 class="text-sm font-display font-black text-[#1e293b] uppercase">
                                NHẬT KÝ GIÁ DẦU DO VÙNG 1 (PETROLIMEX)
                            </h3>
                            <p class="text-xs text-slate-500">
                                Giá dầu trung bình trong suốt thời gian làm hàng:
                                <span class="font-mono font-black text-primary text-sm">{{ averageFuelPrice.toLocaleString('vi-VN') }} đ/lít</span>
                            </p>
                        </div>

                        <!-- Add fuel price inline form -->
                        <div class="flex items-center gap-2">
                            <input
                                v-model="newFuelDate"
                                type="date"
                                class="h-7 px-2 text-xs bg-white border border-slate-200 rounded-[8px]"
                            />
                            <input
                                v-model.number="newFuelPrice"
                                type="number"
                                placeholder="29000"
                                class="h-7 w-24 px-2 text-xs bg-white border border-slate-200 rounded-[8px] font-mono text-right"
                            />
                            <button
                                type="button"
                                @click="handleAddFuelPrice"
                                class="h-7 px-3 bg-primary text-white rounded-[8px] text-xs font-bold hover:bg-primary/90 transition-all cursor-pointer flex items-center gap-1"
                            >
                                <span class="material-symbols-outlined text-[13px]">add</span>
                                <span>Thêm ngày</span>
                            </button>
                        </div>
                    </div>

                    <!-- Daily prices table -->
                    <div class="overflow-auto scrollbar-none rounded-[24px] border border-primary/5 bg-white max-w-xl">
                        <table class="w-full text-left text-xs whitespace-nowrap">
                            <thead class="sticky top-0 z-10 bg-slate-50 text-xs font-black uppercase text-slate-600 border-b border-slate-200">
                                <tr>
                                    <th class="px-3 py-2 w-10 text-center">STT</th>
                                    <th class="px-3 py-2">Ngày áp dụng</th>
                                    <th class="px-3 py-2 text-right">Giá dầu DO (VNĐ/lít)</th>
                                    <th class="px-3 py-2 text-center w-12">Xóa</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100 font-medium">
                                <tr v-for="(p, idx) in dailyFuelPrices" :key="idx" class="hover:bg-slate-50">
                                    <td class="px-3 py-1.5 text-center text-slate-400 font-mono">{{ idx + 1 }}</td>
                                    <td class="px-3 py-1.5 font-mono font-bold">{{ p.date }}</td>
                                    <td class="px-3 py-1.5 text-right font-mono text-primary font-bold">
                                        {{ p.price.toLocaleString('vi-VN') }} đ
                                    </td>
                                    <td class="px-3 py-1.5 text-center">
                                        <button
                                            type="button"
                                            @click="handleRemoveFuelPrice(idx)"
                                            class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 transition-all active:scale-95 inline-flex items-center justify-center cursor-pointer"
                                            title="Xóa dòng"
                                        >
                                            <span class="material-symbols-outlined text-[14px]">delete</span>
                                        </button>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- TAB 4: TRÌNH DUYỆT & WORKFLOW -->
                <div v-show="activeTab === 'workflow'" class="space-y-5">
                    <!-- Top Action Bar -->
                    <div class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm flex flex-wrap items-center justify-between gap-4">
                        <div>
                            <h3 class="text-base font-display font-black text-[#1e293b]">
                                Trình duyệt Đề nghị Thanh toán — Tàu {{ vesselNameKey }}
                            </h3>
                            <p class="text-xs font-semibold text-slate-500 mt-0.5">
                                Giá trị quyết toán dự kiến (ĐNTT 1 + 2):
                                <span class="font-black text-primary">{{ totalSettlementAmount.toLocaleString('vi-VN') }} VNĐ</span>
                            </p>
                        </div>

                        <div class="flex flex-wrap items-center gap-2.5">
                            <button
                                v-if="isAdmin"
                                type="button"
                                @click="showWorkflowDesignerModal = true"
                                class="px-4 py-2 bg-white border border-primary/20 hover:border-primary text-primary font-bold rounded-2xl hover:bg-primary/5 active:scale-95 transition-all text-xs flex items-center gap-1.5 cursor-pointer"
                            >
                                <span class="material-symbols-outlined text-base">schema</span>
                                <span>Thiết kế Workflow</span>
                            </button>

                            <button
                                type="button"
                                @click="openCreateSettlementPayment"
                                class="px-5 py-2.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-xs flex items-center gap-1.5 cursor-pointer"
                            >
                                <span class="material-symbols-outlined text-base">add_circle</span>
                                <span>Tạo đề nghị trình duyệt</span>
                            </button>
                        </div>
                    </div>

                    <!-- Loading State -->
                    <div v-if="loadingWorkflowData" class="bg-white rounded-3xl p-8 text-center text-xs font-bold text-slate-400 border border-primary/5">
                        Đang tải dữ liệu trình duyệt...
                    </div>

                    <!-- Empty State with Live Workflow Preview -->
                    <div v-else-if="vesselRequests.length === 0" class="bg-white rounded-3xl p-6 border border-primary/10 shadow-sm space-y-4">
                        <div class="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h4 class="text-sm font-display font-black text-[#1e293b]">
                                    Chưa có đề nghị thanh toán nào được tạo cho tàu {{ vesselNameKey }}
                                </h4>
                                <p class="text-xs font-semibold text-slate-500 mt-0.5">
                                    Xem trước luồng duyệt mặc định ({{ defaultWorkflow.name }}) cho số tiền {{ totalSettlementAmount.toLocaleString('vi-VN') }} VNĐ:
                                </p>
                            </div>
                        </div>
                        <WorkflowDiagram
                            :workflow="defaultWorkflow"
                            :request="{ amount: totalSettlementAmount, payment_type: 'service' }"
                        />
                    </div>

                    <!-- Existing Requests Selector + Detail + Diagram + Logs + Actions -->
                    <div v-else class="space-y-4">
                        <!-- Request Pills if multiple -->
                        <div class="flex flex-wrap items-center gap-2">
                            <button
                                v-for="req in vesselRequests"
                                :key="req.id"
                                type="button"
                                @click="selectedPaymentRequestId = req.id"
                                :class="[
                                    'px-3.5 py-2 rounded-2xl border text-xs font-bold transition-all flex items-center gap-2 cursor-pointer',
                                    selectedPaymentRequest?.id === req.id
                                        ? 'bg-primary text-white border-primary shadow-sm'
                                        : 'bg-white text-[#1e293b] border-slate-200 hover:border-primary/40'
                                ]"
                            >
                                <span>{{ req.request_code }}</span>
                                <span
                                    :class="[
                                        'px-2 py-0.5 rounded-full text-xs font-bold',
                                        selectedPaymentRequest?.id === req.id
                                            ? 'bg-white/20 text-white'
                                            : WORKFLOW_STATUS_META[req.status]?.badgeClass
                                    ]"
                                >
                                    {{ WORKFLOW_STATUS_META[req.status]?.label }}
                                </span>
                            </button>
                        </div>

                        <template v-if="selectedPaymentRequest">
                            <!-- Request Summary Card -->
                            <div class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm flex flex-wrap items-center justify-between gap-4">
                                <div class="space-y-1">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="px-2.5 py-0.5 rounded-lg bg-[#f1f5f9] text-primary text-xs font-black">
                                            {{ selectedPaymentRequest.request_code }}
                                        </span>
                                        <span
                                            :class="[
                                                'px-2.5 py-0.5 rounded-full text-xs font-bold',
                                                WORKFLOW_STATUS_META[selectedPaymentRequest.status]?.badgeClass
                                            ]"
                                        >
                                            {{ WORKFLOW_STATUS_META[selectedPaymentRequest.status]?.label }}
                                        </span>
                                        <span class="text-xs font-semibold text-slate-400">
                                            • Tạo bởi {{ selectedPaymentRequest.requester_name || selectedPaymentRequest.requester_username }}
                                        </span>
                                    </div>
                                    <h4 class="text-base font-display font-black text-[#1e293b]">
                                        {{ selectedPaymentRequest.title }}
                                    </h4>
                                    <p class="text-xs font-semibold text-slate-500">
                                        Thụ hưởng: <span class="text-[#1e293b] font-bold">{{ selectedPaymentRequest.beneficiary_name }}</span>
                                        • STK: <span class="font-mono font-bold text-[#1e293b]">{{ selectedPaymentRequest.bank_account }}</span> ({{ selectedPaymentRequest.bank_name }})
                                    </p>
                                </div>

                                <div class="flex items-center gap-3">
                                    <div class="text-right">
                                        <p class="text-xs font-bold text-slate-400 uppercase">Số tiền trình duyệt</p>
                                        <p class="text-xl font-display font-black text-primary">
                                            {{ Number(selectedPaymentRequest.amount).toLocaleString('vi-VN') }} VNĐ
                                        </p>
                                    </div>
                                    <button
                                        v-if="(selectedPaymentRequest.status === 'draft' || selectedPaymentRequest.status === 'returned') && (isRequestOwner || isAdmin)"
                                        type="button"
                                        @click="openEditSettlementPayment(selectedPaymentRequest)"
                                        class="px-3.5 py-2 bg-white border border-primary/20 hover:border-primary text-primary font-bold rounded-2xl text-xs flex items-center gap-1 cursor-pointer"
                                    >
                                        <span class="material-symbols-outlined text-base">edit</span>
                                        <span>Sửa</span>
                                    </button>
                                </div>
                            </div>

                            <!-- Visual Node Workflow Diagram -->
                            <div class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm space-y-3">
                                <div class="flex items-center justify-between">
                                    <h4 class="text-sm font-display font-black text-[#1e293b] flex items-center gap-2">
                                        <span class="material-symbols-outlined text-primary text-lg">account_tree</span>
                                        <span>Sơ đồ quy trình duyệt ({{ selectedRequestWorkflow.name }})</span>
                                    </h4>
                                    <span v-if="currentRequestStep" class="text-xs font-bold text-primary bg-primary/10 px-3 py-1 rounded-full">
                                        Bước hiện tại: {{ currentRequestStep.name }}
                                    </span>
                                </div>
                                <WorkflowDiagram
                                    :workflow="selectedRequestWorkflow"
                                    :current-step-id="selectedPaymentRequest.current_step_id"
                                    :status="selectedPaymentRequest.status"
                                    :request="{ amount: selectedPaymentRequest.amount, payment_type: selectedPaymentRequest.payment_type }"
                                />
                            </div>

                            <!-- Approval Actions -->
                            <div v-if="hasAnyWorkflowAction" class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm space-y-3">
                                <h4 class="text-sm font-display font-black text-[#1e293b] flex items-center gap-2">
                                    <span class="material-symbols-outlined text-primary text-lg">fact_check</span>
                                    <span>Xử lý phê duyệt</span>
                                </h4>

                                <div
                                    v-if="workflowActionError"
                                    class="px-4 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 text-xs font-bold"
                                >
                                    {{ workflowActionError }}
                                </div>

                                <textarea
                                    v-model="workflowComment"
                                    rows="2"
                                    placeholder="Nhập ý kiến phê duyệt / lý do trả lại hoặc từ chối..."
                                    class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-2.5 text-xs font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all resize-none"
                                ></textarea>

                                <div class="flex flex-wrap items-center justify-end gap-2.5">
                                    <button
                                        v-if="canCancelSelected"
                                        type="button"
                                        @click="handleSettlementWorkflowAction('cancel')"
                                        :disabled="!!processingWorkflowAction"
                                        class="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold rounded-2xl text-xs cursor-pointer"
                                    >
                                        Hủy đề nghị
                                    </button>
                                    <button
                                        v-if="canApproveSelectedStep"
                                        type="button"
                                        @click="handleSettlementWorkflowAction('reject')"
                                        :disabled="!!processingWorkflowAction"
                                        class="px-4 py-2 bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 font-bold rounded-2xl text-xs cursor-pointer"
                                    >
                                        Từ chối
                                    </button>
                                    <button
                                        v-if="canApproveSelectedStep"
                                        type="button"
                                        @click="handleSettlementWorkflowAction('return')"
                                        :disabled="!!processingWorkflowAction"
                                        class="px-4 py-2 bg-orange-50 hover:bg-orange-100 text-orange-600 border border-orange-200 font-bold rounded-2xl text-xs cursor-pointer"
                                    >
                                        Trả lại chỉnh sửa
                                    </button>
                                    <button
                                        v-if="canResubmitSelected"
                                        type="button"
                                        @click="handleSettlementWorkflowAction(selectedPaymentRequest.status === 'returned' ? 'resubmit' : 'submit')"
                                        :disabled="!!processingWorkflowAction"
                                        class="px-5 py-2.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-xs cursor-pointer"
                                    >
                                        {{ selectedPaymentRequest.status === 'returned' ? 'Gửi lại duyệt' : 'Gửi duyệt ngay' }}
                                    </button>
                                    <button
                                        v-if="canApproveSelectedStep"
                                        type="button"
                                        @click="handleSettlementWorkflowAction('approve')"
                                        :disabled="!!processingWorkflowAction"
                                        class="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-full shadow-[0_4px_0_0_#0f766e] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#0f766e] active:translate-y-[4px] active:shadow-none transition-all text-xs cursor-pointer"
                                    >
                                        {{ processingWorkflowAction === 'approve' ? 'Đang duyệt...' : 'Phê duyệt' }}
                                    </button>
                                </div>
                            </div>

                            <!-- Approval History Logs -->
                            <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-sm space-y-3">
                                <h4 class="text-sm font-display font-black text-[#1e293b] flex items-center gap-2">
                                    <span class="material-symbols-outlined text-primary text-lg">history</span>
                                    <span>Lịch sử phê duyệt ({{ approvalLogs.length }})</span>
                                </h4>
                                <div v-if="loadingLogs" class="text-xs font-bold text-slate-400 py-3">Đang tải lịch sử...</div>
                                <div v-else-if="approvalLogs.length === 0" class="text-xs font-semibold text-slate-400 py-3">
                                    Chưa có lịch sử thao tác.
                                </div>
                                <div v-else class="space-y-2.5">
                                    <div
                                        v-for="log in approvalLogs"
                                        :key="log.id"
                                        class="flex items-start gap-3 p-3 rounded-2xl bg-[#f8fafc] border border-slate-100 text-xs"
                                    >
                                        <span
                                            :class="[
                                                'size-8 rounded-full flex items-center justify-center shrink-0',
                                                WORKFLOW_ACTION_META[log.action]?.colorClass || 'bg-slate-100 text-slate-600'
                                            ]"
                                        >
                                            <span class="material-symbols-outlined text-sm">
                                                {{ WORKFLOW_ACTION_META[log.action]?.icon || 'info' }}
                                            </span>
                                        </span>
                                        <div class="flex-1 min-w-0">
                                            <div class="flex flex-wrap items-center justify-between gap-2">
                                                <div class="flex flex-wrap items-center gap-1.5">
                                                    <span class="font-bold text-[#1e293b]">{{ log.actor_name || log.actor_username }}</span>
                                                    <span v-if="log.actor_role" class="px-2 py-0.5 rounded-lg bg-white border border-slate-200 text-slate-500 font-bold">
                                                        {{ getRoleLabel(log.actor_role) }}
                                                    </span>
                                                    <span
                                                        :class="[
                                                            'px-2 py-0.5 rounded-full font-bold',
                                                            WORKFLOW_ACTION_META[log.action]?.colorClass || 'bg-slate-100 text-slate-600'
                                                        ]"
                                                    >
                                                        {{ WORKFLOW_ACTION_META[log.action]?.label || log.action }}
                                                    </span>
                                                </div>
                                                <span class="text-slate-400 font-semibold">{{ formatWorkflowDateTime(log.created_at) }}</span>
                                            </div>
                                            <p v-if="log.step_name" class="text-slate-500 font-semibold mt-0.5">Bước: {{ log.step_name }}</p>
                                            <p v-if="log.comment" class="text-[#1e293b] font-semibold mt-1 bg-white px-3 py-1.5 rounded-xl border border-slate-100">
                                                “{{ log.comment }}”
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </template>
                    </div>
                </div>
            </div>

            <!-- Modal Footer Toolbar -->
            <div class="px-6 py-3.5 bg-white border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <!-- Summary Tonnages & Amount -->
                <div class="flex items-center gap-4 text-xs font-semibold text-slate-600">
                    <div>
                        Xuất kho: <span class="font-mono font-black text-slate-900">{{ ticketTonnage.exportWarehouseTons }}</span> tấn
                    </div>
                    <div>
                        Xe-sà lan: <span class="font-mono font-black text-slate-900">{{ ticketTonnage.directBargeTons }}</span> tấn
                    </div>
                    <div>
                        Tổng tiền DNTT 1: <span class="font-mono font-black text-primary text-sm">{{ currentSummary.totalAmountDntt1.toLocaleString('vi-VN') }} đ</span>
                    </div>
                </div>

                <!-- Action buttons -->
                <div class="flex items-center gap-3">
                    <button
                        type="button"
                        @click="emit('close')"
                        class="h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-bold rounded-2xl hover:bg-slate-50 active:scale-95 transition-all text-xs cursor-pointer shadow-sm"
                    >
                        Đóng
                    </button>

                    <button
                        type="button"
                        @click="handleExportExcel"
                        :disabled="isExporting"
                        class="h-9 px-5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-2xl shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all text-xs flex items-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                        <span v-if="isExporting" class="material-symbols-outlined text-base animate-spin">sync</span>
                        <span v-else class="material-symbols-outlined text-base">download</span>
                        <span>{{ isExporting ? 'Đang kết xuất 8 Sheets...' : 'Xuất Excel Trọn Gói (8 Sheets)' }}</span>
                    </button>
                </div>
            </div>
        </div>

        <!-- Create / Edit Payment Request Modal -->
        <PaymentRequestModal
            :visible="showCreatePaymentModal"
            :workflows="workflows"
            :editing-request="editingPaymentRequest"
            :prefill="settlementPrefill"
            @close="showCreatePaymentModal = false"
            @saved="handleSettlementPaymentSaved"
        />

        <!-- Full-screen Admin Workflow Designer Modal -->
        <div
            v-if="showWorkflowDesignerModal && isAdmin"
            class="fixed inset-0 z-[130] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
            @click.self="showWorkflowDesignerModal = false"
        >
            <div class="bg-[#f0f4f8] w-full max-w-[96vw] h-[92vh] rounded-[2rem] border border-primary/20 shadow-2xl flex flex-col overflow-hidden">
                <div class="px-6 py-4 bg-white border-b border-primary/10 flex items-center justify-between shrink-0">
                    <div class="flex items-center gap-3">
                        <div class="size-10 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                            <span class="material-symbols-outlined text-xl">schema</span>
                        </div>
                        <div>
                            <h3 class="text-xl font-display font-black text-[#1e293b]">
                                Thiết kế Quy trình Phê duyệt (Visual Workflow Builder)
                            </h3>
                            <p class="text-xs font-semibold text-slate-500">
                                Kéo thả node, nối nhánh điều kiện và xuất bản quy trình áp dụng cho Quyết toán & ĐNTT
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        @click="showWorkflowDesignerModal = false"
                        aria-label="Đóng"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-xl">close</span>
                    </button>
                </div>
                <div class="flex-1 min-h-0 overflow-y-auto p-4">
                    <WorkflowBuilder
                        :workflows="workflows"
                        :loading="loadingWorkflowData"
                        @saved="loadWorkflowData"
                        @deleted="loadWorkflowData"
                        @default-changed="loadWorkflowData"
                        @refresh="loadWorkflowData"
                    />
                </div>
            </div>
        </div>
    </div>
</template>
