<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import WorkflowDiagram from './WorkflowDiagram.vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import { PaymentWorkflowService, DEFAULT_PAYMENT_WORKFLOW } from '@/services/workflow/PaymentWorkflowService';
import { authStore } from '@/stores/auth';
import { useToast } from '@/composables/useToast';
import type { ApprovalWorkflow, PaymentRequest } from '@/types/paymentWorkflow';

const props = defineProps<{
    visible: boolean;
    workflows: ApprovalWorkflow[];
    editingRequest?: PaymentRequest | null;
    prefill?: Partial<PaymentRequest> | null;
}>();

const emit = defineEmits<{
    (e: 'close'): void;
    (e: 'saved', request: PaymentRequest): void;
}>();

const { addToast } = useToast();

const PAYMENT_TYPE_OPTIONS = [
    { value: 'general', label: 'Thanh toán chung' },
    { value: 'supplier', label: 'Thanh toán nhà cung cấp' },
    { value: 'fuel', label: 'Nhiên liệu / Vật tư' },
    { value: 'service', label: 'Dịch vụ / Sửa chữa' },
    { value: 'advance', label: 'Tạm ứng công tác' },
    { value: 'salary', label: 'Lương / Phụ cấp' },
    { value: 'other', label: 'Khác' }
];

const form = ref({
    title: '',
    payment_type: 'general',
    amount: 0,
    beneficiary_name: '',
    bank_account: '',
    bank_name: '',
    description: '',
    workflow_id: ''
});

const submitting = ref(false);
const validationError = ref('');

const activeWorkflows = computed(() => {
    const active = props.workflows.filter(w => w.is_active);
    return active.length > 0 ? active : [DEFAULT_PAYMENT_WORKFLOW];
});

const defaultWorkflow = computed(() => {
    return (
        activeWorkflows.value.find(w => w.is_default) ||
        activeWorkflows.value[0] ||
        DEFAULT_PAYMENT_WORKFLOW
    );
});

const selectedWorkflow = computed<ApprovalWorkflow>(() => {
    return (
        activeWorkflows.value.find(w => w.id === form.value.workflow_id) ||
        props.workflows.find(w => w.id === form.value.workflow_id) ||
        defaultWorkflow.value
    );
});

const previewContext = computed(() => ({
    amount: Number(form.value.amount) || 0,
    payment_type: form.value.payment_type || 'general'
}));

const predictedPath = computed(() => {
    return PaymentWorkflowEngine.getWorkflowPathPreview(
        selectedWorkflow.value,
        previewContext.value
    );
});

const formattedAmount = computed(() => {
    const val = Number(form.value.amount) || 0;
    return `${new Intl.NumberFormat('vi-VN').format(val)} VNĐ`;
});

const resetForm = () => {
    validationError.value = '';
    if (props.editingRequest) {
        form.value = {
            title: props.editingRequest.title || '',
            payment_type: props.editingRequest.payment_type || 'general',
            amount: Number(props.editingRequest.amount) || 0,
            beneficiary_name: props.editingRequest.beneficiary_name || '',
            bank_account: props.editingRequest.bank_account || '',
            bank_name: props.editingRequest.bank_name || '',
            description: props.editingRequest.description || '',
            workflow_id: props.editingRequest.workflow_id || defaultWorkflow.value.id
        };
    } else if (props.prefill) {
        form.value = {
            title: props.prefill.title || '',
            payment_type: props.prefill.payment_type || 'general',
            amount: Number(props.prefill.amount) || 0,
            beneficiary_name: props.prefill.beneficiary_name || '',
            bank_account: props.prefill.bank_account || '',
            bank_name: props.prefill.bank_name || '',
            description: props.prefill.description || '',
            workflow_id: props.prefill.workflow_id || defaultWorkflow.value.id
        };
    } else {
        form.value = {
            title: '',
            payment_type: 'general',
            amount: 0,
            beneficiary_name: '',
            bank_account: '',
            bank_name: '',
            description: '',
            workflow_id: defaultWorkflow.value.id
        };
    }
};

watch(
    () => [props.visible, props.editingRequest] as const,
    ([isVisible]) => {
        if (isVisible) {
            resetForm();
        }
    },
    { immediate: true }
);

const validate = (): boolean => {
    if (!form.value.title.trim()) {
        validationError.value = 'Vui lòng nhập tiêu đề đề nghị thanh toán.';
        return false;
    }
    if (Number(form.value.amount) <= 0 || Number.isNaN(Number(form.value.amount))) {
        validationError.value = 'Số tiền thanh toán phải lớn hơn 0 VNĐ.';
        return false;
    }
    if (!form.value.beneficiary_name.trim()) {
        validationError.value = 'Vui lòng nhập tên đơn vị / người thụ hưởng.';
        return false;
    }
    if (!form.value.bank_account.trim()) {
        validationError.value = 'Vui lòng nhập số tài khoản thụ hưởng.';
        return false;
    }
    if (!form.value.bank_name.trim()) {
        validationError.value = 'Vui lòng nhập tên ngân hàng.';
        return false;
    }
    validationError.value = '';
    return true;
};

const handleSave = async (submitNow: boolean) => {
    if (!validate() || submitting.value) return;
    submitting.value = true;

    try {
        const wf = selectedWorkflow.value;
        const payload = {
            title: form.value.title.trim(),
            payment_type: form.value.payment_type,
            amount: Number(form.value.amount),
            currency: 'VND',
            beneficiary_name: form.value.beneficiary_name.trim(),
            bank_account: form.value.bank_account.trim(),
            bank_name: form.value.bank_name.trim(),
            description: form.value.description.trim() || null,
            workflow_id: wf.id
        };

        let savedRequest: PaymentRequest | null = null;

        if (props.editingRequest) {
            savedRequest = await PaymentWorkflowService.updatePaymentRequest(
                props.editingRequest.id,
                payload
            );
            if (!savedRequest) {
                addToast('Không thể cập nhật đề nghị thanh toán.', 'error');
                return;
            }
        } else {
            savedRequest = await PaymentWorkflowService.createPaymentRequest({
                ...payload,
                vessel_name: props.prefill?.vessel_name ?? null,
                settlement_metadata: props.prefill?.settlement_metadata ?? {},
                attachments: [],
                current_step_id: null,
                current_step_order: null,
                status: 'draft',
                requester_username: authStore.user || 'unknown',
                requester_name: authStore.displayName || authStore.user || 'Người dùng',
                submitted_at: null,
                completed_at: null
            });
            if (!savedRequest) {
                addToast('Không thể tạo đề nghị thanh toán. Kiểm tra kết nối cơ sở dữ liệu.', 'error');
                return;
            }
        }

        if (submitNow) {
            const actionName = savedRequest.status === 'returned' ? 'resubmit' : 'submit';
            const res = await PaymentWorkflowService.executeWorkflowAction(
                savedRequest,
                wf,
                actionName,
                {
                    username: authStore.user,
                    displayName: authStore.displayName,
                    role: authStore.role
                },
                actionName === 'resubmit' ? 'Gửi lại đề nghị thanh toán' : 'Gửi duyệt đề nghị thanh toán'
            );

            if (res.error || !res.request) {
                addToast(res.error || 'Đã lưu nháp nhưng gửi duyệt thất bại.', 'error');
                emit('saved', savedRequest);
                return;
            }

            addToast('Đã gửi đề nghị thanh toán vào quy trình duyệt!', 'success');
            emit('saved', res.request);
            return;
        }

        addToast(
            props.editingRequest ? 'Đã cập nhật bản nháp đề nghị.' : 'Đã lưu nháp đề nghị thanh toán.',
            'success'
        );
        emit('saved', savedRequest);
    } catch (err: any) {
        console.error('Error saving payment request:', err);
        addToast(err?.message || 'Đã xảy ra lỗi khi lưu đề nghị.', 'error');
    } finally {
        submitting.value = false;
    }
};
</script>

<template>
    <div
        v-if="visible"
        class="fixed inset-0 z-[120] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4"
        @click.self="emit('close')"
    >
        <div class="bg-white rounded-[2rem] border border-primary/10 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <!-- Header -->
            <div class="px-6 py-5 border-b border-primary/10 flex items-center justify-between bg-white shrink-0">
                <div class="flex items-center gap-3">
                    <div class="size-11 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">receipt_long</span>
                    </div>
                    <div>
                        <h3 class="text-xl font-display font-black text-[#1e293b]">
                            {{ editingRequest ? 'Chỉnh sửa đề nghị thanh toán' : 'Tạo đề nghị thanh toán mới' }}
                        </h3>
                        <p class="text-xs font-semibold text-slate-500">
                            Điền thông tin chứng từ và xem trước luồng phê duyệt tự động theo số tiền
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    @click="emit('close')"
                    aria-label="Đóng"
                    class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all"
                >
                    <span class="material-symbols-outlined text-xl">close</span>
                </button>
            </div>

            <!-- Body -->
            <div class="flex-1 overflow-y-auto p-6 space-y-6 bg-[#f8fafc]">
                <div
                    v-if="validationError"
                    class="px-4 py-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 text-xs font-bold flex items-center gap-2"
                >
                    <span class="material-symbols-outlined text-base">error</span>
                    <span>{{ validationError }}</span>
                </div>

                <!-- Form Card -->
                <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-sm grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div class="md:col-span-2 flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Tiêu đề đề nghị <span class="text-rose-500">*</span>
                        </label>
                        <input
                            v-model="form.title"
                            type="text"
                            placeholder="VD: Thanh toán tiền nhiên liệu dầu DO tháng 12..."
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Loại thanh toán
                        </label>
                        <select
                            v-model="form.payment_type"
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        >
                            <option v-for="opt in PAYMENT_TYPE_OPTIONS" :key="opt.value" :value="opt.value">
                                {{ opt.label }}
                            </option>
                        </select>
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <div class="flex items-center justify-between">
                            <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                                Số tiền (VNĐ) <span class="text-rose-500">*</span>
                            </label>
                            <span class="text-xs font-black text-primary">{{ formattedAmount }}</span>
                        </div>
                        <input
                            v-model.number="form.amount"
                            type="number"
                            min="0"
                            step="1000"
                            placeholder="0"
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Đơn vị / Người thụ hưởng <span class="text-rose-500">*</span>
                        </label>
                        <input
                            v-model="form.beneficiary_name"
                            type="text"
                            placeholder="VD: Công ty TNHH Xăng Dầu..."
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Số tài khoản <span class="text-rose-500">*</span>
                        </label>
                        <input
                            v-model="form.bank_account"
                            type="text"
                            placeholder="VD: 190368686868"
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Ngân hàng <span class="text-rose-500">*</span>
                        </label>
                        <input
                            v-model="form.bank_name"
                            type="text"
                            placeholder="VD: Vietcombank - CN TP.HCM"
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Quy trình duyệt áp dụng
                        </label>
                        <select
                            v-model="form.workflow_id"
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all"
                        >
                            <option v-for="wf in activeWorkflows" :key="wf.id" :value="wf.id">
                                {{ wf.name }}{{ wf.is_default ? ' (Mặc định)' : '' }}
                            </option>
                        </select>
                    </div>

                    <div class="md:col-span-2 flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Diễn giải / Ghi chú chứng từ
                        </label>
                        <textarea
                            v-model="form.description"
                            rows="3"
                            placeholder="Mô tả nội dung thanh toán, số hóa đơn, hợp đồng liên quan..."
                            class="w-full bg-[#f1f5f9] rounded-2xl px-4 py-3 text-sm font-bold text-[#1e293b] border border-transparent focus:border-primary focus:bg-white outline-none transition-all resize-none"
                        ></textarea>
                    </div>
                </div>

                <!-- Live WorkflowDiagram Preview -->
                <div class="bg-white rounded-3xl p-5 border border-primary/10 shadow-sm space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex items-center gap-2">
                            <span class="material-symbols-outlined text-primary text-xl">account_tree</span>
                            <h4 class="text-base font-bold text-[#1e293b]">
                                Dự kiến luồng phê duyệt ({{ selectedWorkflow.name }})
                            </h4>
                        </div>
                        <span class="px-3 py-1 rounded-full bg-primary/10 text-primary text-xs font-bold">
                            Dự kiến đi qua {{ predictedPath.length }} bước
                        </span>
                    </div>

                    <WorkflowDiagram
                        :workflow="selectedWorkflow"
                        :request="previewContext"
                        :compact="true"
                    />
                </div>
            </div>

            <!-- Footer -->
            <div class="px-6 py-4 border-t border-primary/10 bg-white flex flex-wrap items-center justify-end gap-3 shrink-0">
                <button
                    type="button"
                    @click="emit('close')"
                    :disabled="submitting"
                    class="px-5 py-2.5 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl hover:bg-primary/5 active:scale-95 transition-all text-sm"
                >
                    Đóng
                </button>
                <button
                    type="button"
                    @click="handleSave(false)"
                    :disabled="submitting"
                    class="px-5 py-2.5 bg-[#f1f5f9] hover:bg-slate-200 text-[#1e293b] font-bold rounded-2xl active:scale-95 transition-all text-sm flex items-center gap-2 disabled:opacity-50"
                >
                    <span class="material-symbols-outlined text-base">save</span>
                    <span>Lưu nháp</span>
                </button>
                <button
                    type="button"
                    @click="handleSave(true)"
                    :disabled="submitting"
                    class="px-6 py-2.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-sm flex items-center gap-2 disabled:opacity-50"
                >
                    <span class="material-symbols-outlined text-base">send</span>
                    <span>{{ submitting ? 'Đang xử lý...' : 'Gửi duyệt ngay' }}</span>
                </button>
            </div>
        </div>
    </div>
</template>
