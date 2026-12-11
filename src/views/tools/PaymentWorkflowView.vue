<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import ToolLayout from '@/layouts/ToolLayout.vue';
import WorkflowBuilder from '@/components/workflow/WorkflowBuilder.vue';
import PaymentRequestModal from '@/components/workflow/PaymentRequestModal.vue';
import PaymentDetailModal from '@/components/workflow/PaymentDetailModal.vue';
import { PaymentWorkflowEngine } from '@/services/workflow/PaymentWorkflowEngine';
import { PaymentWorkflowService, DEFAULT_PAYMENT_WORKFLOW } from '@/services/workflow/PaymentWorkflowService';
import { authStore, canCreate, getRoleLabel } from '@/stores/auth';
import { useToast } from '@/composables/useToast';
import type {
    ApprovalWorkflow,
    PaymentRequest,
    PaymentRequestStatus
} from '@/types/paymentWorkflow';

type ActiveTab = 'requests' | 'pending_me' | 'config';
type ScopeFilter = 'all' | 'mine';

const { addToast } = useToast();
const route = useRoute();
const isWorkspaceEmbedded = computed(() => route.path.startsWith('/workspace'));

const activeTab = ref<ActiveTab>('requests');
const scopeFilter = ref<ScopeFilter>('all');
const statusFilter = ref<PaymentRequestStatus | 'all'>('all');
const searchQuery = ref('');

const loading = ref(false);
const workflows = ref<ApprovalWorkflow[]>([DEFAULT_PAYMENT_WORKFLOW]);
const requests = ref<PaymentRequest[]>([]);

// Pagination
const currentPage = ref(1);
const pageSize = 10;

// Modals
const showRequestModal = ref(false);
const editingRequest = ref<PaymentRequest | null>(null);
const showDetailModal = ref(false);
const selectedRequest = ref<PaymentRequest | null>(null);

const isAdmin = computed(() => authStore.role === 'admin');
const canCreateRequest = computed(() => isAdmin.value || canCreate());

const STATUS_META: Record<PaymentRequestStatus, { label: string; badgeClass: string }> = {
    draft: { label: 'Bản nháp', badgeClass: 'bg-slate-100 text-slate-600' },
    pending: { label: 'Chờ duyệt', badgeClass: 'bg-amber-50 text-amber-600' },
    approved: { label: 'Đã duyệt', badgeClass: 'bg-teal-50 text-teal-600' },
    rejected: { label: 'Từ chối', badgeClass: 'bg-rose-50 text-rose-600' },
    returned: { label: 'Trả lại', badgeClass: 'bg-orange-50 text-orange-600' },
    cancelled: { label: 'Đã hủy', badgeClass: 'bg-slate-100 text-slate-500' }
};

const loadAll = async () => {
    loading.value = true;
    try {
        const [wfList, reqList] = await Promise.all([
            PaymentWorkflowService.getWorkflows(),
            PaymentWorkflowService.getPaymentRequests()
        ]);
        workflows.value = wfList.length > 0 ? wfList : [DEFAULT_PAYMENT_WORKFLOW];
        requests.value = reqList;

        if (selectedRequest.value) {
            const refreshed = reqList.find(r => r.id === selectedRequest.value?.id);
            if (refreshed) {
                selectedRequest.value = refreshed;
            }
        }
    } catch (err) {
        console.error('Error loading payment workflow data:', err);
        addToast('Không thể tải dữ liệu đề nghị thanh toán.', 'error');
    } finally {
        loading.value = false;
    }
};

onMounted(loadAll);

const getWorkflowForRequest = (req: PaymentRequest): ApprovalWorkflow => {
    return (
        workflows.value.find(w => w.id === req.workflow_id) ||
        workflows.value.find(w => w.is_default) ||
        DEFAULT_PAYMENT_WORKFLOW
    );
};

const getCurrentStepForRequest = (req: PaymentRequest) => {
    if (!req.current_step_id) return null;
    const wf = getWorkflowForRequest(req);
    return wf.steps.find(s => s.id === req.current_step_id) || null;
};

const isPendingForCurrentUser = (req: PaymentRequest): boolean => {
    if (req.status !== 'pending' || !req.current_step_id) return false;
    const step = getCurrentStepForRequest(req);
    if (!step) return false;
    return PaymentWorkflowEngine.canUserApproveStep(step, {
        username: authStore.user,
        role: authStore.role
    });
};

const pendingForMeList = computed(() => {
    return requests.value.filter(isPendingForCurrentUser);
});

const pendingForMeCount = computed(() => pendingForMeList.value.length);

const filteredRequests = computed(() => {
    let list = activeTab.value === 'pending_me' ? pendingForMeList.value : requests.value;

    if (activeTab.value === 'requests') {
        if (scopeFilter.value === 'mine' && authStore.user) {
            list = list.filter(r => r.requester_username === authStore.user);
        }
        if (statusFilter.value !== 'all') {
            list = list.filter(r => r.status === statusFilter.value);
        }
    }

    if (searchQuery.value.trim()) {
        const kw = searchQuery.value.trim().toLowerCase();
        list = list.filter(
            r =>
                r.request_code.toLowerCase().includes(kw) ||
                r.title.toLowerCase().includes(kw) ||
                r.beneficiary_name.toLowerCase().includes(kw) ||
                (r.requester_name || r.requester_username).toLowerCase().includes(kw)
        );
    }

    return list;
});

watch([activeTab, scopeFilter, statusFilter, searchQuery], () => {
    currentPage.value = 1;
});

const totalPages = computed(() => Math.max(1, Math.ceil(filteredRequests.value.length / pageSize)));

const paginatedRequests = computed(() => {
    const start = (currentPage.value - 1) * pageSize;
    return filteredRequests.value.slice(start, start + pageSize);
});

// KPI Stats
const totalCount = computed(() => requests.value.length);
const pendingCount = computed(() => requests.value.filter(r => r.status === 'pending').length);
const approvedList = computed(() => requests.value.filter(r => r.status === 'approved'));
const approvedAmount = computed(() =>
    approvedList.value.reduce((sum, r) => sum + Number(r.amount || 0), 0)
);

const formatCurrency = (amount: number) => {
    return `${new Intl.NumberFormat('vi-VN').format(Number(amount || 0))} ₫`;
};

const formatShortDate = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('vi-VN');
};

const canEditRequest = (req: PaymentRequest): boolean => {
    const isOwner = Boolean(authStore.user && req.requester_username === authStore.user);
    return (req.status === 'draft' || req.status === 'returned') && (isOwner || isAdmin.value);
};

const canDeleteRequest = (req: PaymentRequest): boolean => {
    const isOwner = Boolean(authStore.user && req.requester_username === authStore.user);
    return req.status === 'draft' && (isOwner || isAdmin.value);
};

const openCreateModal = () => {
    editingRequest.value = null;
    showRequestModal.value = true;
};

const openEditModal = (req: PaymentRequest) => {
    showDetailModal.value = false;
    editingRequest.value = req;
    showRequestModal.value = true;
};

const openDetailModal = (req: PaymentRequest) => {
    selectedRequest.value = req;
    showDetailModal.value = true;
};

const handleRequestSaved = async (saved: PaymentRequest) => {
    showRequestModal.value = false;
    editingRequest.value = null;
    await loadAll();
    selectedRequest.value = saved;
};

const handleRequestUpdated = async (updated: PaymentRequest) => {
    selectedRequest.value = updated;
    await loadAll();
};

const handleDeleteRequest = async (req: PaymentRequest) => {
    if (!confirm(`Bạn có chắc muốn xóa bản nháp "${req.request_code} - ${req.title}" không?`)) {
        return;
    }
    const ok = await PaymentWorkflowService.deletePaymentRequest(req.id);
    if (ok) {
        addToast('Đã xóa bản nháp đề nghị thanh toán.', 'success');
        await loadAll();
    } else {
        addToast('Không thể xóa đề nghị thanh toán.', 'error');
    }
};
</script>

<template>
    <component
        :is="isWorkspaceEmbedded ? 'div' : ToolLayout"
        v-bind="
            isWorkspaceEmbedded
                ? { class: 'h-full flex-1 flex flex-col min-h-0' }
                : {
                    title: 'DUYỆT THANH TOÁN 💳',
                    subtitle: 'Quản lý đề nghị thanh toán & quy trình phê duyệt động',
                    icon: 'payments',
                    iconBg: 'bg-primary',
                    isFullWidth: false
                }
        "
    >
        <div class="h-full flex-1 flex flex-col gap-4 min-h-0">
            <!-- Card 1: Header Banner & Tab Switcher -->
            <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-soft shrink-0 flex flex-wrap items-center justify-between gap-4">
                <div class="flex flex-wrap items-center gap-4">
                    <div>
                        <h2 class="text-xl font-display font-black text-[#1e293b]">
                            Hệ thống Phê duyệt Thanh toán
                        </h2>
                        <p class="text-xs font-semibold text-slate-500 mt-0.5">
                            Tạo đề nghị, theo dõi sơ đồ bước duyệt và xử lý hồ sơ trực tuyến
                        </p>
                    </div>

                    <!-- Tab Switcher (DESIGN.md Mục 6) -->
                    <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center gap-1">
                        <button
                            type="button"
                            @click="activeTab = 'requests'"
                            :class="[
                                'px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5',
                                activeTab === 'requests'
                                    ? 'bg-primary text-white shadow-soft'
                                    : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                            ]"
                        >
                            <span>Danh sách đề nghị</span>
                        </button>
                        <button
                            type="button"
                            @click="activeTab = 'pending_me'"
                            :class="[
                                'px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5',
                                activeTab === 'pending_me'
                                    ? 'bg-primary text-white shadow-soft'
                                    : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                            ]"
                        >
                            <span>Chờ tôi duyệt</span>
                            <span
                                v-if="pendingForMeCount > 0"
                                :class="[
                                    'px-1.5 py-0.5 rounded-full text-xs font-black leading-none',
                                    activeTab === 'pending_me'
                                        ? 'bg-white text-primary'
                                        : 'bg-rose-500 text-white'
                                ]"
                            >
                                {{ pendingForMeCount }}
                            </span>
                        </button>
                        <button
                            v-if="isAdmin"
                            type="button"
                            @click="activeTab = 'config'"
                            :class="[
                                'px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5',
                                activeTab === 'config'
                                    ? 'bg-primary text-white shadow-soft'
                                    : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                            ]"
                        >
                            <span>Cấu hình Workflow</span>
                        </button>
                    </div>
                </div>

                <button
                    v-if="canCreateRequest && activeTab !== 'config'"
                    type="button"
                    @click="openCreateModal"
                    class="px-5 py-2.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-sm flex items-center gap-2 shrink-0"
                >
                    <span class="material-symbols-outlined text-lg">add_circle</span>
                    <span>Tạo đề nghị mới</span>
                </button>
            </div>

            <!-- Tab: Cấu hình Workflow (Admin Only) -->
            <div v-if="activeTab === 'config' && isAdmin" class="flex-1 min-h-0 overflow-y-auto scrollbar-none pb-4">
                <WorkflowBuilder
                    :workflows="workflows"
                    :loading="loading"
                    @saved="loadAll"
                    @deleted="loadAll"
                    @default-changed="loadAll"
                    @refresh="loadAll"
                />
            </div>

            <!-- Tabs: Danh sách đề nghị & Chờ tôi duyệt -->
            <template v-else>
                <!-- Card 2: KPI / Quick Summary -->
                <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-soft shrink-0 grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                        <div class="size-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                            <span class="material-symbols-outlined text-xl">receipt_long</span>
                        </div>
                        <div class="min-w-0">
                            <p class="text-xs font-bold text-slate-500">Tổng đề nghị</p>
                            <p class="text-xl font-display font-black text-[#1e293b]">{{ totalCount }}</p>
                        </div>
                    </div>

                    <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                        <div class="size-10 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                            <span class="material-symbols-outlined text-xl">hourglass_top</span>
                        </div>
                        <div class="min-w-0">
                            <p class="text-xs font-bold text-slate-500">Đang chờ duyệt</p>
                            <p class="text-xl font-display font-black text-amber-600">{{ pendingCount }}</p>
                        </div>
                    </div>

                    <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                        <div class="size-10 rounded-full bg-teal-50 text-teal-600 flex items-center justify-center shrink-0">
                            <span class="material-symbols-outlined text-xl">verified</span>
                        </div>
                        <div class="min-w-0">
                            <p class="text-xs font-bold text-slate-500">Đã duyệt ({{ approvedList.length }})</p>
                            <p class="text-base font-display font-black text-teal-600 truncate">
                                {{ formatCurrency(approvedAmount) }}
                            </p>
                        </div>
                    </div>

                    <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                        <div class="size-10 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                            <span class="material-symbols-outlined text-xl">notifications_active</span>
                        </div>
                        <div class="min-w-0">
                            <p class="text-xs font-bold text-slate-500">Chờ tôi xử lý</p>
                            <p class="text-xl font-display font-black text-rose-600">{{ pendingForMeCount }}</p>
                        </div>
                    </div>
                </div>

                <!-- Card 3: Toolbar + Table + Pinned Pagination -->
                <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-soft flex flex-col gap-4 flex-1 min-h-0 overflow-hidden">
                    <!-- Toolbar -->
                    <div class="flex flex-wrap items-center justify-between gap-2 shrink-0">
                        <div class="flex flex-wrap items-center gap-2">
                            <input
                                v-model="searchQuery"
                                type="text"
                                placeholder="Tìm mã, tiêu đề, thụ hưởng..."
                                class="h-7 px-3 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold text-[#1e293b] focus:border-primary outline-none w-56"
                            />

                            <template v-if="activeTab === 'requests'">
                                <select
                                    v-model="scopeFilter"
                                    class="h-7 px-2.5 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold text-[#1e293b] focus:border-primary outline-none"
                                >
                                    <option value="all">Tất cả đề nghị</option>
                                    <option value="mine">Đề nghị của tôi</option>
                                </select>

                                <select
                                    v-model="statusFilter"
                                    class="h-7 px-2.5 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold text-[#1e293b] focus:border-primary outline-none"
                                >
                                    <option value="all">Mọi trạng thái</option>
                                    <option value="draft">Bản nháp</option>
                                    <option value="pending">Chờ duyệt</option>
                                    <option value="approved">Đã duyệt</option>
                                    <option value="returned">Trả lại</option>
                                    <option value="rejected">Từ chối</option>
                                    <option value="cancelled">Đã hủy</option>
                                </select>
                            </template>

                            <span class="h-7 px-2.5 bg-slate-50 border border-slate-200 text-slate-600 rounded-[8px] text-xs font-bold inline-flex items-center">
                                {{ filteredRequests.length }} hồ sơ
                            </span>
                        </div>

                        <button
                            type="button"
                            @click="loadAll"
                            :disabled="loading"
                            class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5"
                        >
                            <span class="material-symbols-outlined text-sm">refresh</span>
                            <span>{{ loading ? 'Đang tải...' : 'Làm mới' }}</span>
                        </button>
                    </div>

                    <!-- Data Table Container -->
                    <div class="bg-white rounded-[24px] border border-primary/5 flex-1 min-h-0 overflow-y-auto scrollbar-none">
                        <table class="w-full text-left border-collapse">
                            <thead class="bg-gray-50 sticky top-0 z-10">
                                <tr class="border-b border-slate-100 text-xs font-bold text-slate-500 uppercase tracking-wider">
                                    <th class="py-3 px-4">Mã Đề Nghị</th>
                                    <th class="py-3 px-4">Tiêu đề & Thụ hưởng</th>
                                    <th class="py-3 px-4 text-right">Số tiền</th>
                                    <th class="py-3 px-4">Người tạo</th>
                                    <th class="py-3 px-4">Bước hiện tại</th>
                                    <th class="py-3 px-4">Trạng thái</th>
                                    <th class="py-3 px-4 text-right">Thao tác</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100 text-xs">
                                <tr v-if="loading && paginatedRequests.length === 0">
                                    <td colspan="7" class="py-12 text-center text-slate-400 font-bold">
                                        Đang tải danh sách đề nghị thanh toán...
                                    </td>
                                </tr>
                                <tr v-else-if="paginatedRequests.length === 0">
                                    <td colspan="7" class="py-12 text-center text-slate-400 font-semibold">
                                        {{
                                            activeTab === 'pending_me'
                                                ? 'Hiện không có đề nghị nào đang chờ bạn phê duyệt.'
                                                : 'Chưa có đề nghị thanh toán nào phù hợp bộ lọc.'
                                        }}
                                    </td>
                                </tr>
                                <tr
                                    v-for="req in paginatedRequests"
                                    :key="req.id"
                                    class="hover:bg-gray-50 transition-colors cursor-pointer"
                                    @click="openDetailModal(req)"
                                >
                                    <td class="py-3 px-4 whitespace-nowrap">
                                        <span class="px-2.5 py-1 rounded-xl bg-[#f1f5f9] text-primary font-black">
                                            {{ req.request_code }}
                                        </span>
                                        <div class="text-xs font-semibold text-slate-400 mt-1">
                                            {{ formatShortDate(req.created_at) }}
                                        </div>
                                    </td>
                                    <td class="py-3 px-4 max-w-xs">
                                        <p class="text-sm font-bold text-[#1e293b] truncate">{{ req.title }}</p>
                                        <p class="text-xs font-semibold text-slate-500 truncate mt-0.5">
                                            {{ req.beneficiary_name }} • {{ req.bank_name }}
                                        </p>
                                    </td>
                                    <td class="py-3 px-4 text-right whitespace-nowrap">
                                        <span class="text-sm font-display font-black text-primary">
                                            {{ formatCurrency(req.amount) }}
                                        </span>
                                    </td>
                                    <td class="py-3 px-4 whitespace-nowrap">
                                        <span class="font-bold text-[#1e293b]">
                                            {{ req.requester_name || req.requester_username }}
                                        </span>
                                    </td>
                                    <td class="py-3 px-4">
                                        <template v-if="getCurrentStepForRequest(req)">
                                            <p class="font-bold text-[#1e293b]">
                                                {{ getCurrentStepForRequest(req)?.name }}
                                            </p>
                                            <p class="text-xs font-semibold text-slate-400">
                                                {{
                                                    getCurrentStepForRequest(req)?.approverType === 'role'
                                                        ? getRoleLabel(getCurrentStepForRequest(req)!.approverValue)
                                                        : getCurrentStepForRequest(req)?.approverValue
                                                }}
                                            </p>
                                        </template>
                                        <span v-else class="text-slate-400 font-semibold">—</span>
                                    </td>
                                    <td class="py-3 px-4 whitespace-nowrap">
                                        <span
                                            :class="[
                                                'px-2.5 py-1 rounded-xl text-xs font-bold inline-flex items-center',
                                                STATUS_META[req.status]?.badgeClass
                                            ]"
                                        >
                                            {{ STATUS_META[req.status]?.label }}
                                        </span>
                                    </td>
                                    <td class="py-3 px-4 text-right whitespace-nowrap" @click.stop>
                                        <div class="inline-flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                @click="openDetailModal(req)"
                                                class="px-2.5 py-1 bg-[#f1f5f9] hover:bg-primary hover:text-white border border-soft-pink text-primary font-black rounded-xl text-xs transition-all whitespace-nowrap shadow-sm"
                                            >
                                                {{ isPendingForCurrentUser(req) ? 'Xử lý' : 'Chi tiết' }}
                                            </button>
                                            <button
                                                v-if="canEditRequest(req)"
                                                type="button"
                                                @click="openEditModal(req)"
                                                title="Chỉnh sửa"
                                                class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95"
                                            >
                                                <span class="material-symbols-outlined text-base">edit</span>
                                            </button>
                                            <button
                                                v-if="canDeleteRequest(req)"
                                                type="button"
                                                @click="handleDeleteRequest(req)"
                                                title="Xóa bản nháp"
                                                class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 flex items-center justify-center transition-all active:scale-95"
                                            >
                                                <span class="material-symbols-outlined text-base">delete</span>
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <!-- Pinned Pagination (outside overflow-y-auto) -->
                    <div class="flex items-center justify-between pt-2 border-t border-slate-100 shrink-0 text-xs font-bold text-slate-500">
                        <span>
                            Hiển thị {{ paginatedRequests.length }} / {{ filteredRequests.length }} đề nghị
                        </span>
                        <div class="flex items-center gap-2">
                            <button
                                type="button"
                                :disabled="currentPage <= 1"
                                @click="currentPage--"
                                class="px-3 py-1.5 rounded-xl bg-[#f1f5f9] hover:bg-slate-200 text-[#1e293b] disabled:opacity-40 transition-all"
                            >
                                Trước
                            </button>
                            <span class="px-2 text-[#1e293b]">
                                Trang {{ currentPage }} / {{ totalPages }}
                            </span>
                            <button
                                type="button"
                                :disabled="currentPage >= totalPages"
                                @click="currentPage++"
                                class="px-3 py-1.5 rounded-xl bg-[#f1f5f9] hover:bg-slate-200 text-[#1e293b] disabled:opacity-40 transition-all"
                            >
                                Sau
                            </button>
                        </div>
                    </div>
                </div>
            </template>
        </div>

        <!-- Create / Edit Modal -->
        <PaymentRequestModal
            :visible="showRequestModal"
            :workflows="workflows"
            :editing-request="editingRequest"
            @close="showRequestModal = false"
            @saved="handleRequestSaved"
        />

        <!-- Detail & Approval Modal -->
        <PaymentDetailModal
            :visible="showDetailModal"
            :request="selectedRequest"
            :workflows="workflows"
            @close="showDetailModal = false"
            @updated="handleRequestUpdated"
            @edit="openEditModal"
        />
    </component>
</template>
