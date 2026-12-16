<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import ToolLayout from '@/layouts/ToolLayout.vue';
import ShipmentLotCreateModal from '@/components/workflow/ShipmentLotCreateModal.vue';
import ShipmentLotDetailModal from '@/components/workflow/ShipmentLotDetailModal.vue';
import { ShipmentLotEngine, SHIPMENT_LOT_STEPS } from '@/services/workflow/ShipmentLotEngine';
import { ShipmentLotService } from '@/services/workflow/ShipmentLotService';
import { authStore, hasDetailPermission } from '@/stores/auth';
import { useToast } from '@/composables/useToast';
import type { ShipmentLot, ShipmentLotActor, ShipmentLotStatus } from '@/types/shipmentLot';

type ActiveTab = 'all' | 'pending_me';

const { addToast } = useToast();
const route = useRoute();
const isWorkspaceEmbedded = computed(() => route.path.startsWith('/workspace'));

const activeTab = ref<ActiveTab>('all');
const statusFilter = ref<ShipmentLotStatus | 'all'>('all');
const searchQuery = ref('');

const loading = ref(false);
const lots = ref<ShipmentLot[]>([]);

// Pagination
const currentPage = ref(1);
const pageSize = 10;

// Modals
const showCreateModal = ref(false);
const showDetailModal = ref(false);
const selectedLot = ref<ShipmentLot | null>(null);

const isAdmin = computed(() => authStore.role === 'admin');

const currentActor = computed<ShipmentLotActor>(() => ({
    username: authStore.user || '',
    displayName: authStore.displayName || authStore.user || '',
    role: authStore.role || '',
    hasDetailPermission: (permId: string, action?: string) =>
        hasDetailPermission('shipment_workflow', permId, (action as any) || 'read')
}));

const canCreateLot = computed(() => {
    return (
        isAdmin.value ||
        hasDetailPermission('shipment_workflow', 'create_lot', 'create') ||
        ['staff', 'operator', 'truong_nhom', 'leader'].includes((authStore.role || '').toLowerCase())
    );
});

const canDeleteLot = (lot: ShipmentLot): boolean => {
    if (isAdmin.value) return true;
    const isOwner = Boolean(authStore.user && lot.created_by_username === authStore.user);
    return (
        hasDetailPermission('shipment_workflow', 'delete_lot', 'delete') &&
        (isOwner || lot.status === 'created_pending_leader')
    );
};

const isActionableForMe = (lot: ShipmentLot): boolean => {
    if (lot.status === 'done') return false;
    return ShipmentLotEngine.getAllowedActions(lot, currentActor.value).length > 0;
};

const loadLots = async () => {
    loading.value = true;
    try {
        lots.value = await ShipmentLotService.getLots();
        if (selectedLot.value) {
            const refreshed = lots.value.find(l => l.id === selectedLot.value?.id);
            if (refreshed) {
                selectedLot.value = refreshed;
            }
        }
    } catch (err) {
        console.error('Error loading shipment lots:', err);
        addToast('Không thể tải danh sách lô hàng.', 'error');
    } finally {
        loading.value = false;
    }
};

onMounted(loadLots);

const actionableLots = computed(() => lots.value.filter(isActionableForMe));
const actionableCount = computed(() => actionableLots.value.length);

const filteredLots = computed(() => {
    let list = activeTab.value === 'pending_me' ? actionableLots.value : lots.value;

    if (activeTab.value === 'all' && statusFilter.value !== 'all') {
        list = list.filter(l => l.status === statusFilter.value);
    }

    if (searchQuery.value.trim()) {
        const kw = searchQuery.value.trim().toLowerCase();
        list = list.filter(
            l =>
                l.lot_code.toLowerCase().includes(kw) ||
                l.vessel_name.toLowerCase().includes(kw) ||
                (l.customer || '').toLowerCase().includes(kw) ||
                (l.cargo_type || '').toLowerCase().includes(kw) ||
                (l.created_by_name || l.created_by_username || '').toLowerCase().includes(kw)
        );
    }

    return list;
});

watch([activeTab, statusFilter, searchQuery], () => {
    currentPage.value = 1;
});

const totalPages = computed(() => Math.max(1, Math.ceil(filteredLots.value.length / pageSize)));

const paginatedLots = computed(() => {
    const start = (currentPage.value - 1) * pageSize;
    return filteredLots.value.slice(start, start + pageSize);
});

// KPI stats
const totalCount = computed(() => lots.value.length);
const handlingCount = computed(() =>
    lots.value.filter(l =>
        ['created_pending_leader', 'handling', 'data_finalized'].includes(l.status)
    ).length
);
const dnttPendingCount = computed(() =>
    lots.value.filter(l =>
        ['dntt_drafting', 'dntt_pending_accountant', 'dntt_pending_manager'].includes(l.status)
    ).length
);
const doneCount = computed(() => lots.value.filter(l => l.status === 'done').length);

const formatNumber = (val?: number | null) => {
    if (val === null || val === undefined) return '—';
    return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(Number(val));
};

const formatCurrency = (val?: number | null) => {
    if (val === null || val === undefined) return '—';
    return `${new Intl.NumberFormat('vi-VN').format(Number(val))} ₫`;
};

const formatShortDate = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('vi-VN');
};

const getStepOrder = (status: ShipmentLotStatus) => ShipmentLotEngine.getStepOrder(status);
const getStepMeta = (status: ShipmentLotStatus) => ShipmentLotEngine.getStepMeta(status);

const openDetailModal = (lot: ShipmentLot) => {
    selectedLot.value = lot;
    showDetailModal.value = true;
};

const handleLotCreated = async (lot: ShipmentLot) => {
    showCreateModal.value = false;
    await loadLots();
    selectedLot.value = lot;
    showDetailModal.value = true;
};

const handleLotUpdated = async (updated: ShipmentLot) => {
    selectedLot.value = updated;
    await loadLots();
};

const handleDeleteLot = async (lot: ShipmentLot) => {
    if (!confirm(`Bạn có chắc muốn xóa lô hàng "${lot.lot_code} (${lot.vessel_name})" không?`)) {
        return;
    }
    const ok = await ShipmentLotService.deleteLot(lot.id);
    if (ok) {
        addToast(`Đã xóa lô hàng ${lot.lot_code}.`, 'success');
        if (selectedLot.value?.id === lot.id) {
            showDetailModal.value = false;
            selectedLot.value = null;
        }
        await loadLots();
    } else {
        addToast('Không thể xóa lô hàng.', 'error');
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
                    title: 'WORKFLOW LÔ HÀNG 🚢',
                    subtitle: 'Quy trình 7 bước: Tạo lô → Làm hàng → Chốt số liệu → Làm ĐNTT → Kế toán → Trưởng phòng → Done',
                    icon: 'route',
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
                            Workflow Lô Hàng (1 Lô = 1 Nguồn Tàu)
                        </h2>
                        <p class="text-xs font-semibold text-slate-500 mt-0.5">
                            Theo dõi tiến trình 7 bước từ lúc tạo lô gắn tàu đến khi hoàn tất duyệt ĐNTT
                        </p>
                    </div>

                    <!-- Tab Switcher -->
                    <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center gap-1">
                        <button
                            type="button"
                            @click="activeTab = 'all'"
                            :class="[
                                'px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all flex items-center gap-1.5',
                                activeTab === 'all'
                                    ? 'bg-primary text-white shadow-soft'
                                    : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                            ]"
                        >
                            <span>Tất cả lô hàng</span>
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
                            <span>Cần tôi xử lý</span>
                            <span
                                v-if="actionableCount > 0"
                                :class="[
                                    'px-1.5 py-0.5 rounded-full text-xs font-black leading-none',
                                    activeTab === 'pending_me'
                                        ? 'bg-white text-primary'
                                        : 'bg-rose-500 text-white'
                                ]"
                            >
                                {{ actionableCount }}
                            </span>
                        </button>
                    </div>
                </div>

                <button
                    v-if="canCreateLot"
                    type="button"
                    @click="showCreateModal = true"
                    class="px-5 py-2.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-sm flex items-center gap-2 shrink-0"
                >
                    <span class="material-symbols-outlined text-lg">add_circle</span>
                    <span>Tạo lô hàng</span>
                </button>
            </div>

            <!-- Card 2: KPI / Quick Summary -->
            <div class="bg-white rounded-3xl p-5 border border-primary/5 shadow-soft shrink-0 grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                    <div class="size-10 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">inventory_2</span>
                    </div>
                    <div class="min-w-0">
                        <p class="text-xs font-bold text-slate-500">Tổng số lô hàng</p>
                        <p class="text-xl font-display font-black text-[#1e293b]">{{ totalCount }}</p>
                    </div>
                </div>

                <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                    <div class="size-10 rounded-full bg-sky-50 text-sky-600 flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">directions_boat</span>
                    </div>
                    <div class="min-w-0">
                        <p class="text-xs font-bold text-slate-500">Đang làm hàng / Chốt SL</p>
                        <p class="text-xl font-display font-black text-sky-600">{{ handlingCount }}</p>
                    </div>
                </div>

                <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                    <div class="size-10 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">receipt_long</span>
                    </div>
                    <div class="min-w-0">
                        <p class="text-xs font-bold text-slate-500">Đang lập & duyệt ĐNTT</p>
                        <p class="text-xl font-display font-black text-amber-600">{{ dnttPendingCount }}</p>
                    </div>
                </div>

                <div class="p-3.5 rounded-2xl bg-[#f8fafc] border border-slate-100 flex items-center gap-3">
                    <div class="size-10 rounded-full bg-teal-50 text-teal-600 flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">verified</span>
                    </div>
                    <div class="min-w-0">
                        <p class="text-xs font-bold text-slate-500">Hoàn tất (Done)</p>
                        <p class="text-xl font-display font-black text-teal-600">{{ doneCount }}</p>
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
                            placeholder="Tìm mã lô, tên tàu, khách hàng..."
                            class="h-7 px-3 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold text-[#1e293b] focus:border-primary outline-none w-56"
                        />

                        <select
                            v-if="activeTab === 'all'"
                            v-model="statusFilter"
                            class="h-7 px-2.5 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold text-[#1e293b] focus:border-primary outline-none"
                        >
                            <option value="all">Mọi bước quy trình</option>
                            <option
                                v-for="step in SHIPMENT_LOT_STEPS"
                                :key="step.status"
                                :value="step.status"
                            >
                                {{ step.order }}. {{ step.shortLabel }}
                            </option>
                            <option value="rejected">Đã từ chối</option>
                        </select>

                        <span class="h-7 px-2.5 bg-slate-50 border border-slate-200 text-slate-600 rounded-[8px] text-xs font-bold inline-flex items-center">
                            {{ filteredLots.length }} lô hàng
                        </span>
                    </div>

                    <div class="flex items-center gap-2">
                        <button
                            v-if="canCreateLot"
                            type="button"
                            @click="showCreateModal = true"
                            class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1"
                        >
                            <span class="material-symbols-outlined text-sm">add</span>
                            <span>Tạo lô hàng</span>
                        </button>
                        <button
                            type="button"
                            @click="loadLots"
                            :disabled="loading"
                            class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5"
                        >
                            <span class="material-symbols-outlined text-sm">refresh</span>
                            <span>{{ loading ? 'Đang tải...' : 'Làm mới' }}</span>
                        </button>
                    </div>
                </div>

                <!-- Data Table Container -->
                <div class="bg-white rounded-[24px] border border-primary/5 flex-1 min-h-0 overflow-y-auto scrollbar-none">
                    <table class="w-full text-left border-collapse">
                        <thead class="bg-gray-50 sticky top-0 z-10">
                            <tr class="border-b border-slate-100 text-xs font-bold text-slate-500 uppercase tracking-wider">
                                <th class="py-3 px-4">Mã Lô</th>
                                <th class="py-3 px-4">Nguồn Tàu (1 Lô = 1 Tàu)</th>
                                <th class="py-3 px-4">Khách hàng / Loại hàng</th>
                                <th class="py-3 px-4">Bước hiện tại (7 bước)</th>
                                <th class="py-3 px-4 text-right">Sản lượng (DK / Chốt)</th>
                                <th class="py-3 px-4 text-right">ĐNTT</th>
                                <th class="py-3 px-4">Người tạo</th>
                                <th class="py-3 px-4 text-right">Thao tác</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100 text-xs">
                            <tr v-if="loading && paginatedLots.length === 0">
                                <td colspan="8" class="py-12 text-center text-slate-400 font-bold">
                                    Đang tải danh sách lô hàng...
                                </td>
                            </tr>
                            <tr v-else-if="paginatedLots.length === 0">
                                <td colspan="8" class="py-12 text-center text-slate-400 font-semibold">
                                    {{
                                        activeTab === 'pending_me'
                                            ? 'Hiện không có lô hàng nào cần bạn xử lý.'
                                            : 'Chưa có lô hàng nào phù hợp bộ lọc.'
                                    }}
                                </td>
                            </tr>
                            <tr
                                v-for="lot in paginatedLots"
                                :key="lot.id"
                                class="hover:bg-gray-50 transition-colors cursor-pointer"
                                @click="openDetailModal(lot)"
                            >
                                <td class="py-3 px-4 whitespace-nowrap">
                                    <span class="px-2.5 py-1 rounded-xl bg-[#f1f5f9] text-primary font-black">
                                        {{ lot.lot_code }}
                                    </span>
                                    <div class="text-xs font-semibold text-slate-400 mt-1">
                                        {{ formatShortDate(lot.created_at) }}
                                    </div>
                                </td>

                                <td class="py-3 px-4">
                                    <p class="text-sm font-display font-black text-[#1e293b]">
                                        {{ lot.vessel_name }}
                                    </p>
                                    <p class="text-xs font-semibold text-slate-400">
                                        ID tàu #{{ lot.vessel_id }}
                                    </p>
                                </td>

                                <td class="py-3 px-4 max-w-[180px]">
                                    <p class="font-bold text-[#1e293b] truncate">{{ lot.customer || '—' }}</p>
                                    <p class="text-xs font-semibold text-slate-500 truncate mt-0.5">
                                        {{ lot.cargo_type || '—' }}
                                    </p>
                                </td>

                                <td class="py-3 px-4">
                                    <div class="flex flex-col gap-1.5">
                                        <span
                                            :class="[
                                                'px-2.5 py-1 rounded-xl text-xs font-bold border inline-flex items-center w-fit',
                                                getStepMeta(lot.status).badgeClass
                                            ]"
                                        >
                                            {{
                                                lot.status === 'rejected'
                                                    ? 'Từ chối'
                                                    : `${getStepOrder(lot.status)}/7 • ${getStepMeta(lot.status).shortLabel}`
                                            }}
                                        </span>
                                        <!-- Mini 7-step visual bar -->
                                        <div v-if="lot.status !== 'rejected'" class="flex items-center gap-1">
                                            <span
                                                v-for="s in SHIPMENT_LOT_STEPS"
                                                :key="s.status"
                                                :title="`${s.order}. ${s.shortLabel}`"
                                                :class="[
                                                    'h-1.5 w-4 rounded-full transition-all',
                                                    lot.status === 'done' || s.order < getStepOrder(lot.status)
                                                        ? 'bg-teal-500'
                                                        : s.order === getStepOrder(lot.status)
                                                          ? 'bg-primary'
                                                          : 'bg-slate-200'
                                                ]"
                                            ></span>
                                        </div>
                                    </div>
                                </td>

                                <td class="py-3 px-4 text-right whitespace-nowrap">
                                    <p class="font-bold text-slate-600">
                                        {{ formatNumber(lot.estimated_quantity) }}
                                    </p>
                                    <p class="font-display font-black text-teal-600 mt-0.5">
                                        {{ formatNumber(lot.actual_quantity) }} tấn
                                    </p>
                                </td>

                                <td class="py-3 px-4 text-right whitespace-nowrap">
                                    <p class="font-display font-black text-primary">
                                        {{ formatCurrency(lot.dntt_amount) }}
                                    </p>
                                    <p v-if="lot.payment_request_id" class="text-xs font-semibold text-teal-600 mt-0.5">
                                        Đã liên kết ĐNTT
                                    </p>
                                </td>

                                <td class="py-3 px-4 whitespace-nowrap">
                                    <p class="font-bold text-[#1e293b]">
                                        {{ lot.created_by_name || lot.created_by_username || '—' }}
                                    </p>
                                    <p class="text-xs font-semibold text-slate-400 mt-0.5">
                                        {{ formatShortDate(lot.updated_at || lot.created_at) }}
                                    </p>
                                </td>

                                <td class="py-3 px-4 text-right whitespace-nowrap" @click.stop>
                                    <div class="inline-flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            @click="openDetailModal(lot)"
                                            class="px-2.5 py-1 bg-[#f1f5f9] hover:bg-primary hover:text-white border border-soft-pink text-primary font-black rounded-xl text-xs transition-all whitespace-nowrap shadow-sm"
                                        >
                                            {{ isActionableForMe(lot) ? 'Xử lý' : 'Chi tiết' }}
                                        </button>
                                        <button
                                            v-if="canDeleteLot(lot)"
                                            type="button"
                                            @click="handleDeleteLot(lot)"
                                            title="Xóa lô hàng"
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
                        Hiển thị {{ paginatedLots.length }} / {{ filteredLots.length }} lô hàng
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
        </div>

        <!-- Create Lot Modal -->
        <ShipmentLotCreateModal
            :visible="showCreateModal"
            @close="showCreateModal = false"
            @created="handleLotCreated"
        />

        <!-- Detail & 7-Step Action Modal -->
        <ShipmentLotDetailModal
            :visible="showDetailModal"
            :lot="selectedLot"
            @close="showDetailModal = false"
            @updated="handleLotUpdated"
        />
    </component>
</template>
