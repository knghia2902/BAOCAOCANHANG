<script setup lang="ts">
import { ref, computed, onMounted, onActivated, onUnmounted, watch, nextTick } from 'vue';
import { useToast } from '@/composables/useToast';
import { authStore, hasDetailPermission } from '@/stores/auth';
import {
    WarehouseInventoryService,
    computeWarehouseFinalTable,
    formatIsoToDmy,
    getTicketCustomerGroup,
    sanitizeCustomerName,
    isBachKhoaTicket,
    getStandardCarrierDisplay,
    getStandardWarehouseDisplay,
    getStandardAreaDisplay,
    stripAccents,
    lookupCarrierName,
    isTicketForCustomCustomer,
    normalizeCustomerKey,
    isPortDustTicket
} from '@/services/excel/WarehouseInventoryService';
import type {
    WarehouseId,
    ExtendedWarehouseId,
    WarehouseInventoryTicket,
    WarehouseConfig,
    WarehouseVehicleMap,
    WarehouseFinalRow,
    CustomWarehouseCustomer,
    EastwoodContainerYardSummary,
    ReportCustomerKey
} from '@/types/excel';
import {
    EastwoodContainerService,
    computeContainerStatuses
} from '@/services/excel/EastwoodContainerService';
import WarehouseVisualMap from './WarehouseVisualMap.vue';
import EastwoodContainerManager from './EastwoodContainerManager.vue';
import WarehouseReportConfigPanel from './WarehouseReportConfigPanel.vue';

const emit = defineEmits<{
    (e: 'synced-to-allocator', payload: { syncedTicketsCount: number; matchedBargesCount: number }): void;
}>();

const { addToast } = useToast();

// Permissions for Warehouse operations
const isAdmin = computed(() => authStore.role === 'admin');
const canWhImport = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_import', 'create'));
const canWhExport = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_export', 'read'));
const canWhConfig = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_config', 'update'));
const canWhCustomerCreate = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_customer_manage', 'create'));
const canWhCustomerUpdate = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_customer_manage', 'update'));
const canWhCustomerDelete = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_customer_manage', 'delete'));
const canWhDeleteTickets = computed(() => authStore.role === 'admin' || hasDetailPermission('warehouse', 'wh_delete_tickets', 'delete'));

type ViewWarehouseMode = WarehouseId | 'KHO 4 - BK' | 'COMBINED_123';
type SheetTabMode = 'FINAL' | 'IMPORT' | 'EXPORT' | 'DIRECT' | 'PORT_DUST' | 'REPORT_CONFIG';

const selectedWarehouseMode = ref<ViewWarehouseMode>('KHO 4');
const activeSheetTab = ref<SheetTabMode>('IMPORT');
const previousSheetTabBeforeConfig = ref<Exclude<SheetTabMode, 'REPORT_CONFIG'>>('IMPORT');
const isVisualMapOpen = ref(true);
const isContainerYardOpen = ref(false);
const eastwoodContainerSummary = ref<EastwoodContainerYardSummary>({
    loadedCount: 0,
    emptyCount: 0,
    returnedCount: 0,
    totalTracked: 0
});
const loading = ref(false);
const importingCsv = ref(false);
const importingHistoryExcel = ref(false);
const exportingExcel = ref(false);
const capturingZaloImage = ref(false);

const allTickets = ref<WarehouseInventoryTicket[]>([]);
const customCustomers = ref<CustomWarehouseCustomer[]>([]);
const customerCatalogOptions = ref<string[]>([]);
const selectedCustomCustomerId = ref<string | null>(null);
const validCarriers = ref<Set<string>>(new Set());
const validWarehouses = ref<Set<string>>(new Set());
const showExcludedModal = ref(false);
const restandardizing = ref(false);
const exportingExcludedExcel = ref(false);

const syncChannel = new BroadcastChannel('allocator_sync_channel');
syncChannel.onmessage = async (event) => {
    if (
        event.data?.type === 'vehicles' ||
        event.data?.type === 'vehicles_updated' ||
        event.data?.type === 'warehouses_updated' ||
        event.data?.type === 'master_data' ||
        event.data?.type === 'warehouse_inventory_updated'
    ) {
        await loadAllData(true, true);
    } else if (event.data?.type === 'eastwood_containers_updated') {
        await refreshEastwoodContainerSummary();
    }
};

async function refreshEastwoodContainerSummary() {
    try {
        const contEvents = await EastwoodContainerService.getEvents();
        eastwoodContainerSummary.value = computeContainerStatuses(contEvents).summary;
    } catch (_) {}
}

onUnmounted(() => {
    try {
        syncChannel.close();
    } catch (_) {}
});
const configs = ref<Record<ExtendedWarehouseId, WarehouseConfig>>({
    'KHO 1': { warehouseId: 'KHO 1', initialStock: 0, initialDate: '', currentCustomer: 'GỖ BÌNH ĐỊNH', dailyRemarks: {} },
    'KHO 2': { warehouseId: 'KHO 2', initialStock: 0, initialDate: '', currentCustomer: 'GỖ BÌNH ĐỊNH', dailyRemarks: {} },
    'KHO 3': { warehouseId: 'KHO 3', initialStock: 0, initialDate: '', currentCustomer: 'GỖ BÌNH ĐỊNH', dailyRemarks: {} },
    'KHO 4': { warehouseId: 'KHO 4', initialStock: 0, initialDate: '', currentCustomer: 'EASTWOOD', dailyRemarks: {} },
    'KHO 4 - BK': { warehouseId: 'KHO 4 - BK', initialStock: 0, initialDate: '', currentCustomer: 'BÁCH KHOA', dailyRemarks: {} }
});
const vehiclesMap = ref<Record<string, WarehouseVehicleMap>>({});

// Filter states
const filterFromDate = ref('');
const filterToDate = ref('');
const showDirectColumnInSingleFinal = ref(true);
const detailSearchQuery = ref('');
const detailFilterDate = ref('');

// Sidebar tree collapse state
const expandedCustomer = ref<Record<string, boolean>>({
    'EASTWOOD': true,
    'BACH_KHOA': true,
    'GBD': true
});

// Batch Vessel assignment for EXPORT tab
const batchVesselName = ref('');

// Config inline editing modal / panel
const showInfoPopover = ref(false);
const showConfigModal = ref(false);
const editingConfigForm = ref<{
    warehouseId: ExtendedWarehouseId;
    currentCustomer: string;
    initialStock: number;
    initialDate: string;
}>({
    warehouseId: 'KHO 4',
    currentCustomer: 'EASTWOOD',
    initialStock: 0,
    initialDate: ''
});

// Customer inline editing modal
const showEditCustomerModal = ref(false);
const editingCustomerGroup = ref<'KHO_4' | 'KHO_4_BK' | 'KHO_123'>('KHO_4');
const editingCustomerName = ref('');

// Custom Customer Add / Edit modal
const showCustomCustomerModal = ref(false);
const savingCustomCustomer = ref(false);
const customCustomerForm = ref<{
    id: string | null;
    customerName: string;
    warehouseId: WarehouseId;
    initialStock: number;
    initialDate: string;
    dailyRemarks: Record<string, string>;
}>({
    id: null,
    customerName: '',
    warehouseId: 'KHO 1',
    initialStock: 0,
    initialDate: '',
    dailyRemarks: {}
});

// Ticket detail editing modal
const showEditTicketModal = ref(false);
const editingTicketForm = ref<WarehouseInventoryTicket | null>(null);
const editingTicketWeightsKg = ref<{
    grossKg: number;
    tareKg: number;
    netKg: number;
    factoryKg: number | '';
}>({
    grossKg: 0,
    tareKg: 0,
    netKg: 0,
    factoryKg: ''
});

function openEditCustomerModal(group: 'KHO_4' | 'KHO_4_BK' | 'KHO_123') {
    if (!canWhCustomerUpdate.value) {
        addToast('Bạn không có quyền đổi tên khách hàng!', 'error');
        return;
    }
    editingCustomerGroup.value = group;
    if (group === 'KHO_4_BK') {
        editingCustomerName.value = configs.value['KHO 4 - BK']?.currentCustomer || 'BÁCH KHOA';
    } else if (group === 'KHO_4') {
        editingCustomerName.value = configs.value['KHO 4']?.currentCustomer || 'EASTWOOD';
    } else {
        editingCustomerName.value = configs.value['KHO 1']?.currentCustomer || 'GỖ BÌNH ĐỊNH';
    }
    showEditCustomerModal.value = true;
}

async function saveCustomerNameModal() {
    if (!canWhCustomerUpdate.value) {
        addToast('Bạn không có quyền đổi tên khách hàng!', 'error');
        return;
    }
    const defaultFallback = editingCustomerGroup.value === 'KHO_4_BK'
        ? 'BÁCH KHOA'
        : (editingCustomerGroup.value === 'KHO_4' ? 'EASTWOOD' : 'GỖ BÌNH ĐỊNH');
    const newName = sanitizeCustomerName(editingCustomerName.value.trim(), defaultFallback);
    if (!newName) {
        addToast('Vui lòng nhập tên khách hàng hợp lệ', 'error');
        return;
    }

    try {
        if (editingCustomerGroup.value === 'KHO_4_BK') {
            if (!configs.value['KHO 4 - BK']) {
                configs.value['KHO 4 - BK'] = {
                    warehouseId: 'KHO 4 - BK',
                    initialStock: 0,
                    initialDate: '',
                    currentCustomer: newName,
                    dailyRemarks: {}
                };
            } else {
                configs.value['KHO 4 - BK'].currentCustomer = newName;
            }
            await WarehouseInventoryService.saveConfig(configs.value['KHO 4 - BK']);
        } else if (editingCustomerGroup.value === 'KHO_4') {
            configs.value['KHO 4'].currentCustomer = newName;
            await WarehouseInventoryService.saveConfig(configs.value['KHO 4']);
        } else {
            configs.value['KHO 1'].currentCustomer = newName;
            configs.value['KHO 2'].currentCustomer = newName;
            configs.value['KHO 3'].currentCustomer = newName;
            await Promise.all([
                WarehouseInventoryService.saveConfig(configs.value['KHO 1']),
                WarehouseInventoryService.saveConfig(configs.value['KHO 2']),
                WarehouseInventoryService.saveConfig(configs.value['KHO 3'])
            ]);
        }
        showEditCustomerModal.value = false;
        await loadAllData();
        addToast(`Đã đổi tên khách hàng thành "${newName}"!`, 'success');
    } catch (err: any) {
        addToast('Lỗi lưu tên khách hàng: ' + (err?.message || err), 'error');
    }
}

const selectedCustomCustomer = computed<CustomWarehouseCustomer | null>(() => {
    if (!selectedCustomCustomerId.value) return null;
    return customCustomers.value.find(c => c.id === selectedCustomCustomerId.value) || null;
});

function selectBuiltInMode(mode: ViewWarehouseMode, tab?: SheetTabMode) {
    isVisualMapOpen.value = false;
    isContainerYardOpen.value = false;
    selectedCustomCustomerId.value = null;
    selectedWarehouseMode.value = mode;
    if (tab) activeSheetTab.value = tab;
}

function openEastwoodContainerYard() {
    isVisualMapOpen.value = false;
    selectedCustomCustomerId.value = null;
    isContainerYardOpen.value = true;
}

function selectCustomCustomer(cust: CustomWarehouseCustomer, tab?: SheetTabMode) {
    isVisualMapOpen.value = false;
    isContainerYardOpen.value = false;
    selectedCustomCustomerId.value = cust.id;
    selectedWarehouseMode.value = cust.warehouseId;
    if (tab) {
        activeSheetTab.value = tab;
    } else if (activeSheetTab.value === 'FINAL') {
        activeSheetTab.value = 'IMPORT';
    }
}

function openAddCustomCustomerModal() {
    if (!canWhCustomerCreate.value) {
        addToast('Bạn không có quyền thêm khách hàng mới!', 'error');
        return;
    }
    customCustomerForm.value = {
        id: null,
        customerName: '',
        warehouseId: 'KHO 1',
        initialStock: 0,
        initialDate: '',
        dailyRemarks: {}
    };
    showCustomCustomerModal.value = true;
}

function openEditCustomCustomerModal(cust: CustomWarehouseCustomer) {
    if (!canWhCustomerUpdate.value) {
        addToast('Bạn không có quyền sửa thông tin khách hàng!', 'error');
        return;
    }
    customCustomerForm.value = {
        id: cust.id,
        customerName: cust.customerName,
        warehouseId: cust.warehouseId,
        initialStock: Number(cust.initialStock) || 0,
        initialDate: cust.initialDate || '',
        dailyRemarks: { ...(cust.dailyRemarks || {}) }
    };
    showCustomCustomerModal.value = true;
}

async function saveCustomCustomerModal() {
    const isEditing = !!customCustomerForm.value.id;
    if (isEditing && !canWhCustomerUpdate.value) {
        addToast('Bạn không có quyền cập nhật khách hàng!', 'error');
        return;
    }
    if (!isEditing && !canWhCustomerCreate.value) {
        addToast('Bạn không có quyền thêm khách hàng mới!', 'error');
        return;
    }
    const trimmedName = sanitizeCustomerName(customCustomerForm.value.customerName.trim(), '');
    if (!trimmedName) {
        addToast('Vui lòng nhập tên khách hàng hợp lệ', 'error');
        return;
    }
    savingCustomCustomer.value = true;
    try {
        const saved = await WarehouseInventoryService.saveCustomCustomer({
            ...(customCustomerForm.value.id ? { id: customCustomerForm.value.id } : {}),
            customerName: trimmedName,
            warehouseId: customCustomerForm.value.warehouseId,
            initialStock: Number(customCustomerForm.value.initialStock) || 0,
            initialDate: customCustomerForm.value.initialDate || '',
            dailyRemarks: customCustomerForm.value.dailyRemarks
        });
        showCustomCustomerModal.value = false;
        expandedCustomer.value[saved.id] = true;
        await loadAllData(false, true);
        selectCustomCustomer(saved, 'FINAL');
        addToast(
            customCustomerForm.value.id
                ? `Đã cập nhật khách hàng "${saved.customerName}"!`
                : `Đã thêm khách hàng "${saved.customerName}" (${saved.warehouseId})!`,
            'success'
        );
    } catch (err: any) {
        addToast('Lỗi lưu khách hàng: ' + (err?.message || err), 'error');
    } finally {
        savingCustomCustomer.value = false;
    }
}

async function handleDeleteCustomCustomer(cust: CustomWarehouseCustomer) {
    if (!canWhCustomerDelete.value) {
        addToast('Bạn không có quyền xóa khách hàng!', 'error');
        return;
    }
    if (!window.confirm(`Bạn có chắc chắn muốn XÓA khách hàng "${cust.customerName}" (${cust.warehouseId})?\n(Phiếu cân của khách hàng này sẽ bị xóa theo)`)) {
        return;
    }
    try {
        await WarehouseInventoryService.clearWarehouseTickets(cust.warehouseId, {
            customerFilter: cust.customerName,
            customCustomerId: cust.id,
            isDeletingCustomer: true
        });
        await WarehouseInventoryService.deleteCustomCustomer(cust.id, cust.customerName, cust.warehouseId);
        customCustomers.value = customCustomers.value.filter(
            c => c.id !== cust.id && normalizeCustomerKey(c.customerName) !== normalizeCustomerKey(cust.customerName)
        );
        delete expandedCustomer.value[cust.id];
        if (selectedCustomCustomerId.value === cust.id) {
            selectedCustomCustomerId.value = null;
            selectedWarehouseMode.value = 'KHO 4';
        }
        await loadAllData(false, true);
        addToast(`Đã xóa khách hàng "${cust.customerName}"!`, 'success');
    } catch (err: any) {
        addToast('Lỗi xóa khách hàng: ' + (err?.message || err), 'error');
    }
}

// Active customer group
const activeCustomerGroup = computed<'KHO_4' | 'KHO_4_BK' | 'KHO_123' | 'CUSTOM'>(() => {
    if (selectedCustomCustomer.value) return 'CUSTOM';
    if (selectedWarehouseMode.value === 'KHO 4 - BK') return 'KHO_4_BK';
    if (selectedWarehouseMode.value === 'KHO 4') return 'KHO_4';
    return 'KHO_123';
});

const activeReportCustomerKey = computed<ReportCustomerKey>(() => {
    if (selectedCustomCustomer.value) {
        return WarehouseInventoryService.getReportCustomerKey(
            selectedCustomCustomer.value.warehouseId,
            selectedCustomCustomer.value.customerName
        );
    }
    if (selectedWarehouseMode.value === 'KHO 4 - BK') {
        return WarehouseInventoryService.getReportCustomerKey('KHO 4 - BK');
    }
    if (selectedWarehouseMode.value === 'KHO 4') {
        return WarehouseInventoryService.getReportCustomerKey('KHO 4');
    }
    return WarehouseInventoryService.getReportCustomerKey('COMBINED_123');
});

const activeReportCustomerLabel = computed<string>(() => {
    if (selectedCustomCustomer.value) {
        return `${selectedCustomCustomer.value.warehouseId} (${selectedCustomCustomer.value.customerName})`;
    }
    if (selectedWarehouseMode.value === 'KHO 4 - BK') {
        return `KHO 4 (${configs.value['KHO 4 - BK']?.currentCustomer || 'BÁCH KHOA'})`;
    }
    if (selectedWarehouseMode.value === 'KHO 4') {
        return `KHO 4 (${configs.value['KHO 4']?.currentCustomer || 'EASTWOOD'})`;
    }
    return `KHO 1-2-3 (${configs.value['KHO 1']?.currentCustomer || 'GỖ BÌNH ĐỊNH'})`;
});

function openReportConfigTab() {
    if (!isAdmin.value) return;
    if (activeSheetTab.value !== 'REPORT_CONFIG') {
        previousSheetTabBeforeConfig.value = activeSheetTab.value;
    }
    showDeleteMenu.value = false;
    activeSheetTab.value = 'REPORT_CONFIG';
}

function closeReportConfigTab() {
    activeSheetTab.value = previousSheetTabBeforeConfig.value || 'IMPORT';
}

const showDirectColumnInFinalTable = computed(
    () => showDirectColumnInSingleFinal.value && activeCustomerGroup.value !== 'KHO_123' && activeCustomerGroup.value !== 'KHO_4'
);

// File inputs
const csvFileInput = ref<HTMLInputElement | null>(null);
const historyExcelFileInput = ref<HTMLInputElement | null>(null);

const activeSingleWarehouseId = computed<WarehouseId>(() => {
    if (selectedCustomCustomer.value) return selectedCustomCustomer.value.warehouseId;
    if (selectedWarehouseMode.value === 'COMBINED_123') return 'KHO 1';
    if (selectedWarehouseMode.value === 'KHO 4 - BK') return 'KHO 4';
    return selectedWarehouseMode.value as WarehouseId;
});

const activeWarehouseConfigKey = computed<ExtendedWarehouseId>(() => {
    if (selectedCustomCustomer.value) return selectedCustomCustomer.value.warehouseId;
    if (selectedWarehouseMode.value === 'KHO 4 - BK') return 'KHO 4 - BK';
    return activeSingleWarehouseId.value;
});

const activeDisplayConfig = computed<WarehouseConfig>(() => {
    if (selectedCustomCustomer.value) {
        const cust = selectedCustomCustomer.value;
        return {
            warehouseId: cust.warehouseId,
            currentCustomer: cust.customerName,
            initialStock: cust.initialStock,
            initialDate: cust.initialDate,
            dailyRemarks: cust.dailyRemarks || {}
        };
    }
    return configs.value[activeWarehouseConfigKey.value]!;
});

// Dropdown menu state for Delete options
const showDeleteMenu = ref(false);

const currentOperatingWarehouseName = computed(() => {
    if (selectedCustomCustomer.value) {
        return `${selectedCustomCustomer.value.warehouseId} (${selectedCustomCustomer.value.customerName})`;
    }
    if (selectedWarehouseMode.value === 'COMBINED_123') {
        const custName = configs.value['KHO 1']?.currentCustomer || 'GỖ BÌNH ĐỊNH';
        return `${custName} (Kho 1, 2, 3)`;
    }
    if (selectedWarehouseMode.value === 'KHO 4 - BK') {
        const custName = configs.value['KHO 4 - BK']?.currentCustomer || 'BÁCH KHOA';
        return `Kho 4 (${custName})`;
    }
    const whId = activeSingleWarehouseId.value;
    const custName = configs.value[whId]?.currentCustomer;
    return `${whId}${custName ? ` (${custName})` : ''}`;
});

const rootContainer = ref<HTMLElement | null>(null);

async function scrollTablesToBottom() {
    await nextTick();
    requestAnimationFrame(() => {
        if (!rootContainer.value) return;
        const scrollEls = rootContainer.value.querySelectorAll<HTMLElement>('.inventory-table-scroll');
        scrollEls.forEach(el => {
            el.scrollTop = el.scrollHeight;
        });
    });
}

let isDataLoading = false;
let hasInitialLoaded = false;
let activeLoadPromise: Promise<void> | null = null;
let pendingForceRefresh = false;
let backgroundCarrierSyncPromise: Promise<any> | null = null;
let isDeletingWarehouse = false;

async function loadAllData(silent = false, forceRefresh = false) {
    if (isDataLoading && activeLoadPromise) {
        if (forceRefresh) {
            pendingForceRefresh = true;
        }
        await activeLoadPromise;
        if (forceRefresh && pendingForceRefresh) {
            pendingForceRefresh = false;
            return loadAllData(silent, true);
        }
        return;
    }
    isDataLoading = true;
    if (!silent) {
        loading.value = true;
    }
    const run = async () => {
        try {
            const [loadedConfigs, loadedTickets, loadedVehicles, loadedCarriers, loadedWarehouses, loadedCustomCustomers, loadedCatalogCustomers] = await Promise.all([
                WarehouseInventoryService.getConfigs(forceRefresh),
                WarehouseInventoryService.getAllTickets(forceRefresh),
                WarehouseInventoryService.getVehicles(),
                WarehouseInventoryService.getValidCarriers(),
                WarehouseInventoryService.getValidWarehouses(),
                WarehouseInventoryService.getCustomCustomers(forceRefresh),
                WarehouseInventoryService.getCustomerCatalogOptions()
            ]);
            configs.value = loadedConfigs;
            allTickets.value = loadedTickets;
            vehiclesMap.value = loadedVehicles;
            validCarriers.value = loadedCarriers;
            validWarehouses.value = loadedWarehouses;
            customCustomers.value = loadedCustomCustomers;
            customerCatalogOptions.value = loadedCatalogCustomers;
            for (const cust of loadedCustomCustomers) {
                if (expandedCustomer.value[cust.id] === undefined) {
                    expandedCustomer.value[cust.id] = true;
                }
            }
            if (selectedCustomCustomerId.value && !loadedCustomCustomers.some(c => c.id === selectedCustomCustomerId.value)) {
                selectedCustomCustomerId.value = null;
            }
            hasInitialLoaded = true;
            refreshEastwoodContainerSummary();

            // Tự động đối soát và điền Nhà xe từ Danh mục xe cho các phiếu chưa có hoặc khuyết nhà xe
            const ticketsWithUpdatedCarrier: WarehouseInventoryTicket[] = [];
            allTickets.value.forEach(t => {
                const rawCarrier = t.carrierName ? t.carrierName.trim() : '';
                if (!rawCarrier || rawCarrier === '-' || rawCarrier === '0') {
                    const lookedUp = lookupCarrierName(t.vehiclePlate, vehiclesMap.value);
                    if (lookedUp) {
                        t.carrierName = lookedUp;
                        ticketsWithUpdatedCarrier.push(t);
                    }
                }
            });
            if (ticketsWithUpdatedCarrier.length > 0 && !isDeletingWarehouse) {
                backgroundCarrierSyncPromise = WarehouseInventoryService.saveTicketsBulk(ticketsWithUpdatedCarrier)
                    .catch(console.warn)
                    .finally(() => {
                        backgroundCarrierSyncPromise = null;
                    });
            }
        } catch (err: any) {
            console.error('Lỗi tải dữ liệu tồn kho:', err);
            addToast('Không thể tải dữ liệu tồn kho: ' + (err?.message || err), 'error');
        } finally {
            isDataLoading = false;
            activeLoadPromise = null;
            loading.value = false;
            void scrollTablesToBottom();
        }
    };
    activeLoadPromise = run();
    await activeLoadPromise;
    if (pendingForceRefresh) {
        pendingForceRefresh = false;
        await loadAllData(silent, true);
    }
}

// Báo cáo tồn kho ghi nhận đầy đủ 100% các chuyến cân
const validTickets = computed(() => {
    return allTickets.value;
});

// Số lượng phiếu bụi cầu cảng theo phân hệ / khách hàng đang chọn
const portDustTicketsCount = computed(() => {
    const activeCust = selectedCustomCustomer.value;
    const targetGroup = activeCustomerGroup.value;

    return validTickets.value.filter(t => {
        if (!isPortDustTicket(t)) return false;
        if (activeCust) {
            return isTicketForCustomCustomer(t, activeCust.customerName);
        }
        if (customCustomers.value.some(c => isTicketForCustomCustomer(t, c.customerName))) {
            return false;
        }
        return getTicketCustomerGroup(t, configs.value) === targetGroup;
    }).length;
});

// Số lượng xe trong báo cáo chưa có Nhà xe trong Danh mục xe (cột nhà xe để trống)
const missingCarrierCount = computed(() => {
    return allTickets.value.filter(t => {
        const raw = t.carrierName ? stripAccents(t.carrierName).toUpperCase().trim() : '';
        return !raw || raw === '-' || raw === '0' || (validCarriers.value.size > 0 && !validCarriers.value.has(raw));
    }).length;
});

// Số lượng chuyến chưa có Tên kho trong Danh mục kho hàng (cột Tên kho để trống)
const missingWarehouseCount = computed(() => {
    return allTickets.value.filter(t => {
        if (t.flowType === 'EXPORT') return false; // Luồng xuất không có cột nơi xuất
        const raw = t.originWarehouseName ? stripAccents(t.originWarehouseName).toUpperCase().trim() : '';
        return !raw || raw === '-' || raw === '0' || (validWarehouses.value.size > 0 && !validWarehouses.value.has(raw));
    }).length;
});

// Danh sách chuyến khuyết thông tin (nhà xe hoặc nơi xuất)
const unstandardizedTickets = computed<WarehouseInventoryTicket[]>(() => {
    return allTickets.value.filter(t => {
        const rawCarrier = t.carrierName ? stripAccents(t.carrierName).toUpperCase().trim() : '';
        const isCarrierMissing = !rawCarrier || rawCarrier === '-' || rawCarrier === '0' || (validCarriers.value.size > 0 && !validCarriers.value.has(rawCarrier));

        const isExport = t.flowType === 'EXPORT';
        const rawWh = t.originWarehouseName ? stripAccents(t.originWarehouseName).toUpperCase().trim() : '';
        const isWarehouseMissing = !isExport && (!rawWh || rawWh === '-' || rawWh === '0' || (validWarehouses.value.size > 0 && !validWarehouses.value.has(rawWh)));

        return isCarrierMissing || isWarehouseMissing;
    });
});

async function handleExportUnstandardizedExcel() {
    if (!canWhExport.value) {
        addToast('Bạn không có quyền xuất dữ liệu Excel tồn kho!', 'error');
        return;
    }
    if (!unstandardizedTickets.value.length) {
        addToast('Không có chuyến khuyết thông tin nào để xuất!', 'info');
        return;
    }
    exportingExcludedExcel.value = true;
    try {
        const { buffer, filename } = await WarehouseInventoryService.exportUnstandardizedTicketsWorkbook(
            unstandardizedTickets.value,
            validCarriers.value,
            validWarehouses.value
        );
        const blob = new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        addToast(`Đã xuất file Excel "${filename}" thành công!`, 'success');
    } catch (err: any) {
        console.error('Lỗi xuất Excel chuyến khuyết thông tin:', err);
        addToast('Lỗi xuất file Excel: ' + (err?.message || err), 'error');
    } finally {
        exportingExcludedExcel.value = false;
    }
}

async function handleRestandardizeData() {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền chuẩn hóa dữ liệu kho!', 'error');
        return;
    }
    restandardizing.value = true;
    try {
        const res = await WarehouseInventoryService.reapplyVehicleCarriersAndWarehouses();
        addToast(
            `Chuẩn hóa hoàn tất: ${res.updatedCount} phiếu cập nhật mới, ${res.validCount}/${res.totalCount} phiếu hợp lệ theo danh mục!`,
            'success'
        );
        await loadAllData();
    } catch (err: any) {
        console.error('Lỗi chuẩn hóa tồn kho:', err);
        addToast('Lỗi chuẩn hóa: ' + (err?.message || err), 'error');
    } finally {
        restandardizing.value = false;
    }
}

onMounted(() => {
    void loadAllData(false);
});

onActivated(() => {
    if (hasInitialLoaded) {
        void loadAllData(true);
    } else {
        void loadAllData(false);
    }
    void scrollTablesToBottom();
});

// Client-side pagination for detail tables (IMPORT / EXPORT / DIRECT)
const detailCurrentPage = ref(1);
const detailPageSize = 100;

watch(
    [selectedWarehouseMode, selectedCustomCustomerId, activeSheetTab, isVisualMapOpen, detailFilterDate, detailSearchQuery, filterFromDate, filterToDate],
    () => {
        detailCurrentPage.value = 1;
        void scrollTablesToBottom();
    }
);

const customCustomerNames = computed(() => customCustomers.value.map(c => c.customerName));

// Ngày báo cáo (YYYY-MM-DD) lớn nhất trên toàn bộ phiếu đã tải của tất cả các kho
const globalMaxTicketDate = computed<string | undefined>(() => {
    let max = '';
    for (const t of allTickets.value) {
        const d = t.reportDate;
        if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d > max) {
            max = d;
        }
    }
    return max || undefined;
});

// Computed FINAL tables for each warehouse
const finalTablesByWarehouse = computed(() => {
    const opts = {
        fromDate: filterFromDate.value || undefined,
        toDate: filterToDate.value || undefined,
        includeDirectForCustomer: showDirectColumnInSingleFinal.value,
        allConfigs: configs.value,
        excludeCustomerNames: customCustomerNames.value,
        fillThroughDate: globalMaxTicketDate.value
    };
    return {
        'KHO 1': computeWarehouseFinalTable('KHO 1', validTickets.value, configs.value['KHO 1']!, opts),
        'KHO 2': computeWarehouseFinalTable('KHO 2', validTickets.value, configs.value['KHO 2']!, opts),
        'KHO 3': computeWarehouseFinalTable('KHO 3', validTickets.value, configs.value['KHO 3']!, opts),
        'KHO 4': computeWarehouseFinalTable('KHO 4', validTickets.value, configs.value['KHO 4']!, {
            ...opts,
            includeDirectForCustomer: false
        }),
        'KHO 4 - BK': computeWarehouseFinalTable(
            'KHO 4 - BK',
            validTickets.value,
            configs.value['KHO 4 - BK'] || { warehouseId: 'KHO 4 - BK', initialStock: 0, initialDate: '', currentCustomer: 'BÁCH KHOA', dailyRemarks: {} },
            opts
        )
    };
});

const finalTablesByCustomCustomer = computed<Record<string, ReturnType<typeof computeWarehouseFinalTable>>>(() => {
    const res: Record<string, ReturnType<typeof computeWarehouseFinalTable>> = {};
    for (const cust of customCustomers.value) {
        const cfg: WarehouseConfig = {
            warehouseId: cust.warehouseId,
            currentCustomer: cust.customerName,
            initialStock: cust.initialStock,
            initialDate: cust.initialDate,
            dailyRemarks: cust.dailyRemarks || {}
        };
        res[cust.id] = computeWarehouseFinalTable(cust.warehouseId, validTickets.value, cfg, {
            fromDate: filterFromDate.value || undefined,
            toDate: filterToDate.value || undefined,
            includeDirectForCustomer: showDirectColumnInSingleFinal.value,
            allConfigs: configs.value,
            customerFilter: cust.customerName,
            fillThroughDate: globalMaxTicketDate.value
        });
    }
    return res;
});

const activeFinalCalc = computed(() => {
    if (selectedCustomCustomer.value) {
        return finalTablesByCustomCustomer.value[selectedCustomCustomer.value.id]!;
    }
    if (selectedWarehouseMode.value === 'KHO 4 - BK') {
        return finalTablesByWarehouse.value['KHO 4 - BK'];
    }
    return finalTablesByWarehouse.value[activeSingleWarehouseId.value];
});

const closingStocksByWarehouse = computed<Record<WarehouseId, number>>(() => ({
    'KHO 1': finalTablesByWarehouse.value['KHO 1'].closingStockTons,
    'KHO 2': finalTablesByWarehouse.value['KHO 2'].closingStockTons,
    'KHO 3': finalTablesByWarehouse.value['KHO 3'].closingStockTons,
    'KHO 4': finalTablesByWarehouse.value['KHO 4'].closingStockTons
}));

// Filtered detail tickets for IMPORT, EXPORT, DIRECT, PORT_DUST tabs
const filteredDetailTickets = computed(() => {
    const whId = activeSingleWarehouseId.value;
    const q = detailSearchQuery.value.trim().toLowerCase();
    const dFilter = detailFilterDate.value;
    const activeCust = selectedCustomCustomer.value;

    let list = validTickets.value.filter(t => {
        // Tab BỤI CẦU CẢNG: lọc các phiếu thỏa mãn isPortDustTicket theo khách hàng đang chọn
        if (activeSheetTab.value === 'PORT_DUST') {
            if (!isPortDustTicket(t)) return false;
            if (activeCust) {
                return isTicketForCustomCustomer(t, activeCust.customerName);
            }
            if (customCustomers.value.some(c => isTicketForCustomCustomer(t, c.customerName))) {
                return false;
            }
            return getTicketCustomerGroup(t, configs.value) === activeCustomerGroup.value;
        }

        // Đảm bảo các phiếu BỤI CẦU CẢNG KHÔNG BAO GIỜ bị lẫn vào tab IMPORT, EXPORT hay DIRECT
        if (isPortDustTicket(t)) {
            return false;
        }

        if (activeCust) {
            if (!isTicketForCustomCustomer(t, activeCust.customerName)) return false;
            if (activeSheetTab.value === 'IMPORT') {
                return t.flowType === 'IMPORT' && t.warehouseId === activeCust.warehouseId;
            }
            if (activeSheetTab.value === 'EXPORT') {
                return t.flowType === 'EXPORT' && t.warehouseId === activeCust.warehouseId;
            }
            if (activeSheetTab.value === 'DIRECT') {
                return t.flowType === 'DIRECT';
            }
            return false;
        }

        // Built-in nodes must never include tickets belonging to custom customers
        if (customCustomers.value.some(c => isTicketForCustomCustomer(t, c.customerName))) {
            return false;
        }

        if (activeSheetTab.value === 'IMPORT') {
            if (selectedWarehouseMode.value === 'KHO 4 - BK') {
                return t.flowType === 'IMPORT' && t.warehouseId === 'KHO 4' && isBachKhoaTicket(t);
            }
            if (selectedWarehouseMode.value === 'KHO 4') {
                return t.flowType === 'IMPORT' && t.warehouseId === 'KHO 4' && !isBachKhoaTicket(t);
            }
            return t.flowType === 'IMPORT' && t.warehouseId === whId;
        }
        if (activeSheetTab.value === 'EXPORT') {
            if (selectedWarehouseMode.value === 'KHO 4 - BK') {
                return t.flowType === 'EXPORT' && t.warehouseId === 'KHO 4' && isBachKhoaTicket(t);
            }
            if (selectedWarehouseMode.value === 'KHO 4') {
                return t.flowType === 'EXPORT' && t.warehouseId === 'KHO 4' && !isBachKhoaTicket(t);
            }
            return t.flowType === 'EXPORT' && t.warehouseId === whId;
        }
        if (activeSheetTab.value === 'DIRECT') {
            return t.flowType === 'DIRECT' && getTicketCustomerGroup(t, configs.value) === activeCustomerGroup.value;
        }
        return false;
    });

    if (dFilter) {
        list = list.filter(t => t.reportDate === dFilter);
    }

    if (q) {
        list = list.filter(t =>
            (t.soPhieu || '').toLowerCase().includes(q) ||
            (t.vehiclePlate || '').toLowerCase().includes(q) ||
            (t.carrierName || '').toLowerCase().includes(q) ||
            (t.bargeInfo || '').toLowerCase().includes(q) ||
            (t.vesselName || '').toLowerCase().includes(q) ||
            (t.sourceOrRemark || '').toLowerCase().includes(q) ||
            (t.customerName || '').toLowerCase().includes(q) ||
            (t.rawNote || '').toLowerCase().includes(q)
        );
    }

    return list;
});

const detailTotalPages = computed(() => {
    return Math.max(1, Math.ceil(filteredDetailTickets.value.length / detailPageSize));
});

const detailPageStartIndex = computed(() => {
    const safePage = Math.min(detailCurrentPage.value, detailTotalPages.value);
    return (safePage - 1) * detailPageSize;
});

const paginatedDetailTickets = computed(() => {
    const start = detailPageStartIndex.value;
    return filteredDetailTickets.value.slice(start, start + detailPageSize);
});

const detailTotalTons = computed(() => {
    return filteredDetailTickets.value.reduce((s, t) => s + (Number(t.netWeight) || 0), 0);
});

const detailTotalGrossTons = computed(() => {
    return filteredDetailTickets.value.reduce((s, t) => s + (Number(t.grossWeight) || 0), 0);
});

const detailTotalTareTons = computed(() => {
    return filteredDetailTickets.value.reduce((s, t) => s + (Number(t.tareWeight) || 0), 0);
});

const detailTotalFactoryTons = computed(() => {
    return filteredDetailTickets.value.reduce((s, t) => s + (Number(t.factoryWeight) || 0), 0);
});

const detailTotalDiffTons = computed(() => {
    return filteredDetailTickets.value.reduce(
        (s, t) => s + (t.factoryWeight ? (Number(t.netWeight) || 0) - Number(t.factoryWeight) : 0),
        0
    );
});

function getWarehouseThemeBg(whId: WarehouseId): string {
    if (whId === 'KHO 1') return 'bg-primary/[0.06] text-[#1e293b]';
    if (whId === 'KHO 2') return 'bg-teal-50/70 text-[#1e293b]';
    if (whId === 'KHO 3') return 'bg-primary/[0.04] text-[#1e293b]';
    return 'bg-slate-100 text-[#1e293b]';
}

function formatTons(val: number | undefined | null): string {
    const num = Number(val) || 0;
    return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Display a ton value as integer kilograms (same unit as the template IMPORT sheet)
function formatKg(tons: number | undefined | null): string {
    const num = Number(tons) || 0;
    if (!num) return '-';
    return Math.round(num * 1000).toLocaleString('en-US');
}

type GbdSheetTab = 'FINAL' | 'IMPORT_1' | 'EXPORT_1' | 'IMPORT_2' | 'EXPORT_2' | 'IMPORT_3' | 'EXPORT_3' | 'DIRECT';

function isGbdTabActive(tab: GbdSheetTab): boolean {
    if (tab === 'FINAL') return activeSheetTab.value === 'FINAL';
    if (tab === 'IMPORT_1') return activeSheetTab.value === 'IMPORT' && activeSingleWarehouseId.value === 'KHO 1';
    if (tab === 'EXPORT_1') return activeSheetTab.value === 'EXPORT' && activeSingleWarehouseId.value === 'KHO 1';
    if (tab === 'IMPORT_2') return activeSheetTab.value === 'IMPORT' && activeSingleWarehouseId.value === 'KHO 2';
    if (tab === 'EXPORT_2') return activeSheetTab.value === 'EXPORT' && activeSingleWarehouseId.value === 'KHO 2';
    if (tab === 'IMPORT_3') return activeSheetTab.value === 'IMPORT' && activeSingleWarehouseId.value === 'KHO 3';
    if (tab === 'EXPORT_3') return activeSheetTab.value === 'EXPORT' && activeSingleWarehouseId.value === 'KHO 3';
    if (tab === 'DIRECT') return activeSheetTab.value === 'DIRECT';
    return false;
}

function selectGbdTab(tab: GbdSheetTab) {
    if (tab === 'FINAL') {
        selectedWarehouseMode.value = 'COMBINED_123';
        activeSheetTab.value = 'FINAL';
    } else if (tab === 'IMPORT_1') {
        selectedWarehouseMode.value = 'KHO 1';
        activeSheetTab.value = 'IMPORT';
    } else if (tab === 'EXPORT_1') {
        selectedWarehouseMode.value = 'KHO 1';
        activeSheetTab.value = 'EXPORT';
    } else if (tab === 'IMPORT_2') {
        selectedWarehouseMode.value = 'KHO 2';
        activeSheetTab.value = 'IMPORT';
    } else if (tab === 'EXPORT_2') {
        selectedWarehouseMode.value = 'KHO 2';
        activeSheetTab.value = 'EXPORT';
    } else if (tab === 'IMPORT_3') {
        selectedWarehouseMode.value = 'KHO 3';
        activeSheetTab.value = 'IMPORT';
    } else if (tab === 'EXPORT_3') {
        selectedWarehouseMode.value = 'KHO 3';
        activeSheetTab.value = 'EXPORT';
    } else if (tab === 'DIRECT') {
        activeSheetTab.value = 'DIRECT';
    }
}

async function onFactoryKgChange(t: WarehouseInventoryTicket, e: Event) {
    const raw = (e.target as HTMLInputElement).value;
    const kg = Number(raw);
    t.factoryWeight = raw === '' || !kg ? null : Math.round(kg) / 1000;
    await handleUpdateTicketField(t);
}

// Trigger CSV import (supports multiple CSV/Excel files at once)
function triggerCsvImport() {
    if (!canWhImport.value) {
        addToast('Bạn không có quyền nạp file CSV trạm cân!', 'error');
        return;
    }
    csvFileInput.value?.click();
}

async function handleCsvFilesSelected(e: Event) {
    if (!canWhImport.value) {
        addToast('Bạn không có quyền nạp file CSV trạm cân!', 'error');
        return;
    }
    const input = e.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;

    importingCsv.value = true;
    try {
        const activeCust = selectedCustomCustomer.value;
        const summary = await WarehouseInventoryService.importWeighbridgeCsvFiles(
            input.files,
            activeCust
                ? { customerFilter: activeCust.customerName, targetWarehouseId: activeCust.warehouseId }
                : undefined
        );
        await loadAllData(false, true);

        if (summary.errors.length > 0) {
            const errPreview = summary.errors.slice(0, 2).join(' • ');
            const extra = summary.errors.length > 2 ? ` (+${summary.errors.length - 2} lỗi khác)` : '';
            addToast(`Lỗi nạp file CSV: ${errPreview}${extra}`, 'error');
            return;
        }

        if (!activeCust && summary.warehousesUpdated.length > 0 && selectedWarehouseMode.value !== 'COMBINED_123') {
            if (!summary.warehousesUpdated.includes(activeSingleWarehouseId.value)) {
                selectedWarehouseMode.value = summary.warehousesUpdated[0]!;
            }
        }

        const dupNote = summary.duplicateCount && summary.duplicateCount > 0
            ? ` [Mới: ${summary.newCount ?? 0}, Trùng đã gộp: ${summary.duplicateCount}]`
            : '';
        const msgParts = [
            `Đã nạp ${summary.importedCount} phiếu vào Tồn kho${dupNote} (Nhập kho: ${summary.importFlowCount}, Xuất kho: ${summary.exportFlowCount}, Đi thẳng: ${summary.directFlowCount})`
        ];
        if (summary.syncedToAllocatorCount > 0) {
            msgParts.push(`Đã đồng bộ ${summary.syncedToAllocatorCount} phiếu vào Tab Phiếu Cân ở Dữ Liệu Cân Hàng`);
            emit('synced-to-allocator', {
                syncedTicketsCount: summary.syncedToAllocatorCount,
                matchedBargesCount: 0
            });
        }
        addToast(msgParts.join(' • '), 'success');
    } catch (err: any) {
        console.error('Lỗi nạp file CSV trạm cân:', err);
        addToast('Lỗi nạp file CSV: ' + (err?.message || err), 'error');
    } finally {
        importingCsv.value = false;
        input.value = '';
    }
}

// Trigger Historical Excel Bootstrap
function triggerHistoryExcelImport() {
    if (!canWhImport.value) {
        addToast('Bạn không có quyền nạp file Excel tồn kho!', 'error');
        return;
    }
    historyExcelFileInput.value?.click();
}

async function handleHistoryExcelSelected(e: Event) {
    if (!canWhImport.value) {
        addToast('Bạn không có quyền nạp file Excel tồn kho!', 'error');
        return;
    }
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    importingHistoryExcel.value = true;
    try {
        const activeCust = selectedCustomCustomer.value;
        const summary = await WarehouseInventoryService.importHistoricalExcelWorkbook(
            file,
            activeCust ? activeCust.warehouseId : activeWarehouseConfigKey.value,
            activeCust
                ? {
                    customerFilter: activeCust.customerName,
                    targetWarehouseId: activeCust.warehouseId,
                    customCustomerId: activeCust.id
                }
                : undefined
        );
        await loadAllData(false, true);

        if (summary.errors.length > 0) {
            const errPreview = summary.errors.slice(0, 2).join(' • ');
            const extra = summary.errors.length > 2 ? ` (+${summary.errors.length - 2} lỗi khác)` : '';
            addToast(`Lỗi nạp "${file.name}": ${errPreview}${extra}`, 'error');
            return;
        }

        if (!activeCust) {
            if (summary.warehousesUpdated.some(w => w === 'KHO 1' || w === 'KHO 2' || w === 'KHO 3') && summary.warehousesUpdated.length >= 2) {
                selectedWarehouseMode.value = 'COMBINED_123';
            } else if (summary.warehousesUpdated.length === 1) {
                selectedWarehouseMode.value = summary.warehousesUpdated[0]!;
            }
        }

        addToast(
            `Đã hút lịch sử từ "${file.name}": ${summary.importFlowCount} phiếu Nhập, ${summary.exportFlowCount} phiếu Xuất, ${summary.directFlowCount} Đi thẳng, ${summary.vehiclesLearnedCount} xe trong Data!`,
            'success'
        );
    } catch (err: any) {
        console.error('Lỗi nạp file Excel Tồn kho:', err);
        addToast('Lỗi nạp file Excel Tồn kho: ' + (err?.message || err), 'error');
    } finally {
        importingHistoryExcel.value = false;
        input.value = '';
    }
}

async function handleClearCurrentWarehouse() {
    showDeleteMenu.value = false;
    if (!canWhDeleteTickets.value) {
        addToast('Bạn không có quyền xóa dữ liệu kho!', 'error');
        return;
    }
    const whName = currentOperatingWarehouseName.value;
    if (!confirm(`Bạn có chắc chắn muốn XÓA DỮ LIỆU của ${whName} không?\n(Dữ liệu của các kho khác sẽ được giữ nguyên)`)) {
        return;
    }
    isDeletingWarehouse = true;
    try {
        if (backgroundCarrierSyncPromise) {
            await backgroundCarrierSyncPromise;
        }
        let deletedOk = true;
        const activeCust = selectedCustomCustomer.value;
        if (activeCust) {
            deletedOk = await WarehouseInventoryService.clearWarehouseTickets(activeCust.warehouseId, {
                customerFilter: activeCust.customerName,
                customCustomerId: activeCust.id
            });
        } else if (selectedWarehouseMode.value === 'COMBINED_123') {
            const ok1 = await WarehouseInventoryService.clearWarehouseTickets('GROUP_KHO123');
            const ok2 = await WarehouseInventoryService.clearWarehouseTickets('DIRECT_KHO123');
            deletedOk = ok1 && ok2;
        } else if (selectedWarehouseMode.value === 'KHO 4 - BK') {
            deletedOk = await WarehouseInventoryService.clearWarehouseTickets('KHO 4 - BK');
        } else if (activeSingleWarehouseId.value === 'KHO 4') {
            deletedOk = await WarehouseInventoryService.clearWarehouseTickets('KHO 4');
        } else {
            deletedOk = await WarehouseInventoryService.clearWarehouseTickets(activeSingleWarehouseId.value);
        }
        await loadAllData(false, true);
        if (deletedOk) {
            addToast(`Đã xóa sạch dữ liệu của ${whName}!`, 'success');
        } else {
            addToast(`Xóa dữ liệu ${whName} trên Cloud chưa hoàn tất (một số phiếu có thể vẫn còn). Vui lòng thử lại!`, 'error');
        }
    } catch (err: any) {
        addToast('Lỗi khi xóa dữ liệu: ' + (err?.message || err), 'error');
    } finally {
        isDeletingWarehouse = false;
    }
}

async function handleClearAllWarehouses() {
    showDeleteMenu.value = false;
    if (!canWhDeleteTickets.value) {
        addToast('Bạn không có quyền xóa dữ liệu toàn bộ kho!', 'error');
        return;
    }
    if (!confirm('CẢNH BÁO: Bạn có chắc chắn muốn XÓA TẤT CẢ dữ liệu ở TẤT CẢ các kho (Kho 1, Kho 2, Kho 3, Kho 4 và Xá Thẳng) để làm lại từ đầu không?')) {
        return;
    }
    isDeletingWarehouse = true;
    try {
        if (backgroundCarrierSyncPromise) {
            await backgroundCarrierSyncPromise;
        }
        const deletedOk = await WarehouseInventoryService.clearWarehouseTickets('ALL');
        await loadAllData(false, true);
        if (deletedOk) {
            addToast('Đã xóa sạch toàn bộ dữ liệu ở tất cả các kho (Kho 1, 2, 3, 4 và Xá thẳng)!', 'success');
        } else {
            addToast('Xóa toàn bộ dữ liệu trên Cloud chưa hoàn tất. Vui lòng thử lại!', 'error');
        }
    } catch (err: any) {
        addToast('Lỗi khi xóa dữ liệu: ' + (err?.message || err), 'error');
    } finally {
        isDeletingWarehouse = false;
    }
}

// Save daily remark inline on FINAL table
async function handleSaveDailyRemark(whId: ExtendedWarehouseId | WarehouseId, reportDate: string, newRemark: string) {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền cập nhật ghi chú kho!', 'error');
        return;
    }
    if (selectedCustomCustomer.value) {
        const cust = selectedCustomCustomer.value;
        if (!cust.dailyRemarks) cust.dailyRemarks = {};
        cust.dailyRemarks[reportDate] = newRemark.trim();
        await WarehouseInventoryService.saveCustomCustomer(cust);
        addToast(`Đã lưu ghi chú ngày ${formatIsoToDmy(reportDate)} cho ${cust.customerName}`, 'success');
        return;
    }
    const cfg = configs.value[whId];
    if (!cfg) return;
    if (!cfg.dailyRemarks) cfg.dailyRemarks = {};
    cfg.dailyRemarks[reportDate] = newRemark.trim();
    await WarehouseInventoryService.saveConfig(cfg);
    addToast(`Đã lưu ghi chú ngày ${formatIsoToDmy(reportDate)} cho ${whId}`, 'success');
}

function openEditConfigModal(whId?: ExtendedWarehouseId) {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền cấu hình tồn đầu kỳ kho!', 'error');
        return;
    }
    const targetWh = whId || activeWarehouseConfigKey.value;
    const cfg = configs.value[targetWh];
    editingConfigForm.value = {
        warehouseId: targetWh,
        currentCustomer: cfg?.currentCustomer || '',
        initialStock: Number(cfg?.initialStock) || 0,
        initialDate: cfg?.initialDate || ''
    };
    showConfigModal.value = true;
}

async function saveConfigModal() {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền cập nhật cấu hình kho!', 'error');
        return;
    }
    const f = editingConfigForm.value;
    const cfg = configs.value[f.warehouseId];
    const updated: WarehouseConfig = {
        ...(cfg || {
            warehouseId: f.warehouseId,
            currentCustomer: f.currentCustomer.trim(),
            initialStock: 0,
            initialDate: '',
            dailyRemarks: {}
        }),
        warehouseId: f.warehouseId,
        currentCustomer: f.currentCustomer.trim(),
        initialStock: Number(f.initialStock) || 0,
        initialDate: f.initialDate
    };
    await WarehouseInventoryService.saveConfig(updated);
    configs.value[f.warehouseId] = updated;
    showConfigModal.value = false;
    addToast(`Đã cập nhật cấu hình ${f.warehouseId}!`, 'success');
}

// Inline update ticket fields (Factory Weight, Vessel Name, Carrier Name)
async function handleUpdateTicketField(ticket: WarehouseInventoryTicket) {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền cập nhật phiếu cân kho!', 'error');
        return;
    }
    await WarehouseInventoryService.updateTicket(ticket);
    addToast(`Đã cập nhật phiếu ${ticket.soPhieu || ticket.vehiclePlate}`, 'success');
}

async function handleDeleteTicket(ticket: WarehouseInventoryTicket) {
    if (!canWhDeleteTickets.value) {
        addToast('Bạn không có quyền xóa phiếu cân kho!', 'error');
        return;
    }
    if (!window.confirm(`Xóa phiếu cân ${ticket.soPhieu || ticket.vehiclePlate} (${ticket.netWeight} tấn)?`)) return;
    await WarehouseInventoryService.deleteTicket(ticket.id);
    allTickets.value = allTickets.value.filter(t => t.id !== ticket.id);
    addToast('Đã xóa phiếu cân khỏi tồn kho!', 'info');
}

function openEditTicketModal(ticket: WarehouseInventoryTicket) {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền sửa phiếu cân kho!', 'error');
        return;
    }
    editingTicketForm.value = JSON.parse(JSON.stringify(ticket));
    editingTicketWeightsKg.value = {
        grossKg: Math.round((Number(ticket.grossWeight) || 0) * 1000),
        tareKg: Math.round((Number(ticket.tareWeight) || 0) * 1000),
        netKg: Math.round((Number(ticket.netWeight) || 0) * 1000),
        factoryKg: ticket.factoryWeight !== null && ticket.factoryWeight !== undefined
            ? Math.round(Number(ticket.factoryWeight) * 1000)
            : ''
    };
    showEditTicketModal.value = true;
}

function onModalGrossOrTareChange() {
    if (!editingTicketForm.value) return;
    const g = Number(editingTicketWeightsKg.value.grossKg) || 0;
    const t = Number(editingTicketWeightsKg.value.tareKg) || 0;
    editingTicketWeightsKg.value.netKg = Math.round(g - t);
}

async function handleDeleteFromEditModal() {
    if (!canWhDeleteTickets.value) {
        addToast('Bạn không có quyền xóa phiếu cân kho!', 'error');
        return;
    }
    if (!editingTicketForm.value) return;
    const t = editingTicketForm.value;
    showEditTicketModal.value = false;
    await handleDeleteTicket(t);
}

async function saveEditTicketModal() {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền cập nhật phiếu cân kho!', 'error');
        return;
    }
    if (!editingTicketForm.value) return;
    try {
        const t = editingTicketForm.value;
        const gKg = Number(editingTicketWeightsKg.value.grossKg) || 0;
        const tKg = Number(editingTicketWeightsKg.value.tareKg) || 0;
        const nKg = editingTicketWeightsKg.value.netKg !== null && editingTicketWeightsKg.value.netKg !== undefined && (editingTicketWeightsKg.value.netKg as any) !== ''
            ? Number(editingTicketWeightsKg.value.netKg)
            : (gKg - tKg);

        t.grossWeight = Math.round(gKg) / 1000;
        t.tareWeight = Math.round(tKg) / 1000;
        t.netWeight = Math.round(nKg) / 1000;

        if (editingTicketWeightsKg.value.factoryKg !== null && editingTicketWeightsKg.value.factoryKg !== undefined && editingTicketWeightsKg.value.factoryKg !== '') {
            t.factoryWeight = Math.round(Number(editingTicketWeightsKg.value.factoryKg)) / 1000;
        } else {
            t.factoryWeight = null;
        }

        await WarehouseInventoryService.updateTicket(t);

        const idx = allTickets.value.findIndex(item => item.id === t.id);
        if (idx !== -1) {
            allTickets.value[idx] = { ...t };
        } else {
            allTickets.value.push({ ...t });
        }

        showEditTicketModal.value = false;
        editingTicketForm.value = null;
        addToast(`Đã lưu thay đổi phiếu ${t.soPhieu || t.vehiclePlate}!`, 'success');
    } catch (err: any) {
        console.error('Lỗi lưu phiếu cân:', err);
        addToast('Lỗi lưu phiếu cân: ' + (err?.message || err), 'error');
    }
}

async function handleBatchAssignVessel() {
    if (!canWhConfig.value) {
        addToast('Bạn không có quyền gán tàu cho phiếu xuất!', 'error');
        return;
    }
    const vName = batchVesselName.value.trim();
    if (!vName) {
        addToast('Vui lòng nhập tên Tàu cần gán!', 'info');
        return;
    }
    const targetTickets = filteredDetailTickets.value;
    if (targetTickets.length === 0) {
        addToast('Không có phiếu xuất nào trong danh sách lọc hiện tại!', 'info');
        return;
    }
    for (const t of targetTickets) {
        t.vesselName = vName;
    }
    await WarehouseInventoryService.saveTicketsBulk(targetTickets);
    addToast(`Đã gán tàu "${vName}" cho ${targetTickets.length} chuyến xuất!`, 'success');
}

// Export Excel (.xlsx)
async function handleExportExcel() {
    if (!canWhExport.value) {
        addToast('Bạn không có quyền xuất file Excel tồn kho!', 'error');
        return;
    }
    exportingExcel.value = true;
    try {
        const activeCust = selectedCustomCustomer.value;
        const baseTickets = allTickets.value.map(t => ({
            ...t,
            carrierName: getStandardCarrierDisplay(t.carrierName, validCarriers.value),
            originWarehouseName: getStandardWarehouseDisplay(t.originWarehouseName, validWarehouses.value),
            originArea: getStandardAreaDisplay(t.originArea, t.originWarehouseName, validWarehouses.value)
        }));
        const scopedTickets = activeCust
            ? baseTickets
            : baseTickets.filter(t => !customCustomers.value.some(c => isTicketForCustomCustomer(t, c.customerName)));

        const opts = {
            tickets: scopedTickets,
            fromDate: filterFromDate.value || undefined,
            toDate: filterToDate.value || undefined,
            fillThroughDate: globalMaxTicketDate.value
        };

        const { buffer, filename } = activeCust
            ? await WarehouseInventoryService.exportSingleWarehouseWorkbook(activeCust.warehouseId, {
                ...opts,
                customerFilter: activeCust.customerName,
                customConfig: {
                    warehouseId: activeCust.warehouseId,
                    currentCustomer: activeCust.customerName,
                    initialStock: activeCust.initialStock,
                    initialDate: activeCust.initialDate,
                    dailyRemarks: activeCust.dailyRemarks || {}
                }
            })
            : (selectedWarehouseMode.value === 'KHO 4 - BK'
                ? await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4 - BK', opts)
                : (activeCustomerGroup.value === 'KHO_4'
                    ? await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', opts)
                    : await WarehouseInventoryService.exportCombined123WarehouseWorkbook(opts)));

        const blob = new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        addToast(`Đã xuất file Excel "${filename}" thành công!`, 'success');
    } catch (err: any) {
        console.error('Lỗi xuất Excel tồn kho:', err);
        addToast('Lỗi xuất file Excel: ' + (err?.message || err), 'error');
    } finally {
        exportingExcel.value = false;
    }
}

/**
 * Render crisp, high-DPI PNG image of the FINAL table directly using HTML5 2D Canvas
 * matching the Excel FINAL report style (last 3 days up to the report date, black separator bar, and Total row).
 */
async function renderFinalTableToPngBlob(overrideWarehouseId?: ExtendedWarehouseId): Promise<Blob> {
    const scale = 2; // Retina 2x resolution for Zalo
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;

    const activeCust = !overrideWarehouseId ? selectedCustomCustomer.value : null;
    const isCombined = !overrideWarehouseId && !activeCust && selectedWarehouseMode.value === 'COMBINED_123';
    const isBK = !overrideWarehouseId && !activeCust && selectedWarehouseMode.value === 'KHO 4 - BK';
    const targetWarehouses: ExtendedWarehouseId[] = activeCust
        ? [activeCust.warehouseId]
        : (isCombined
            ? ['KHO 1', 'KHO 2', 'KHO 3']
            : [isBK ? 'KHO 4 - BK' : (overrideWarehouseId || activeWarehouseConfigKey.value)]);

    const getBlockColWidths = (_whId: string): number[] => {
        return [135, 130, 130, 135, 125];
    };

    const getRecentRows = (whId: string): WarehouseFinalRow[] => {
        const allRows = activeCust
            ? (finalTablesByCustomCustomer.value[activeCust.id]?.rows || [])
            : ((finalTablesByWarehouse.value as any)[whId]?.rows || []);
        return allRows.slice(-3);
    };

    const maxDataRows = Math.max(
        ...targetWarehouses.map(whId => getRecentRows(whId).length),
        1
    );

    const padX = 12;
    const padY = 12;
    const gapW = 28; // Empty separator column between blocks when rendering 3 warehouses side-by-side

    const rowTitleH = 30;
    const rowSubTitleH = 24;
    const rowBlankH = 18;
    const rowInfoH = 22;
    const headerH = 42;
    const dataRowH = 28;
    const blackBarH = 13;
    const totalRowH = 30;

    const topSectionH = rowTitleH + rowSubTitleH + rowBlankH + rowInfoH * 3 + rowBlankH;
    const blockH = topSectionH + headerH + maxDataRows * dataRowH + blackBarH + totalRowH;

    const blockWidths = targetWarehouses.map(whId => getBlockColWidths(whId).reduce((a, b) => a + b, 0));
    const totalBlocksW = blockWidths.reduce((a, b) => a + b, 0) + (targetWarehouses.length - 1) * gapW;

    const logicalW = padX * 2 + totalBlocksW;
    const logicalH = padY * 2 + blockH;

    canvas.width = logicalW * scale;
    canvas.height = logicalH * scale;
    ctx.scale(scale, scale);

    // Pure white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, logicalW, logicalH);

    const drawGridCell = (x: number, y: number, w: number, h: number, stroke = '#e2e8f0', lineWidth = 0.7) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.strokeRect(x, y, w, h);
    };

    let currentBlockStartX = padX;

    targetWarehouses.forEach((whId, bIdx) => {
        const colWidths = getBlockColWidths(whId);
        const blockW = blockWidths[bIdx]!;
        const startX = currentBlockStartX;
        const cfg = activeCust
            ? {
                warehouseId: activeCust.warehouseId,
                currentCustomer: activeCust.customerName,
                initialStock: activeCust.initialStock,
                initialDate: activeCust.initialDate,
                dailyRemarks: activeCust.dailyRemarks || {}
            }
            : configs.value[whId];
        const calc = activeCust
            ? finalTablesByCustomCustomer.value[activeCust.id]
            : (finalTablesByWarehouse.value as any)[whId];
        const recentRows = getRecentRows(whId);

        let curY = padY;

        // 1. Row: BÁO CÁO NHẬP- XUẤT KHO (Merged across block)
        drawGridCell(startX, curY, blockW, rowTitleH);
        ctx.fillStyle = '#000000';
        ctx.font = 'bold 20px "Cambria", "Times New Roman", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('BÁO CÁO NHẬP- XUẤT KHO', startX + blockW / 2, curY + rowTitleH / 2 + 1);
        curY += rowTitleH;

        // 2. Row: DAILY IMPORTED -EXPORTED  REPORT (Merged across block)
        drawGridCell(startX, curY, blockW, rowSubTitleH);
        ctx.fillStyle = '#000000';
        ctx.font = 'italic 15px "Cambria", "Times New Roman", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('DAILY IMPORTED -EXPORTED  REPORT', startX + blockW / 2, curY + rowSubTitleH / 2);
        curY += rowSubTitleH;

        // 3. Blank row with faint Excel cell gridlines
        let gx = startX;
        colWidths.forEach(w => {
            drawGridCell(gx, curY, w, rowBlankH);
            gx += w;
        });
        curY += rowBlankH;

        // 4-6. Info Rows: Nguồn gốc, Khách hàng, Loại hàng
        const displayWhName = (whId === 'KHO 4' || whId === 'KHO 4 - BK') ? 'KHO 4' : whId;
        const infoRows: Array<[string, string]> = [
            ['Nguồn gốc (Origin):', `${displayWhName} NGUYÊN NGỌC`],
            ['Khách hàng', cfg?.currentCustomer || (whId === 'KHO 4 - BK' ? 'BÁCH KHOA' : (whId === 'KHO 4' ? 'EASTWOOD' : 'GỖ BÌNH ĐỊNH'))],
            ['Loại hàng:', 'VIÊN NÉN GỖ']
        ];

        infoRows.forEach(([label, val]) => {
            let cx = startX;
            colWidths.forEach(w => {
                drawGridCell(cx, curY, w, rowInfoH);
                cx += w;
            });
            ctx.fillStyle = '#000000';
            ctx.font = 'normal 13.5px "Cambria", "Times New Roman", serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, startX + 4, curY + rowInfoH / 2);
            ctx.fillText(val, startX + colWidths[0]! + 4, curY + rowInfoH / 2);
            curY += rowInfoH;
        });

        // 7. Blank row before table header
        gx = startX;
        colWidths.forEach(w => {
            drawGridCell(gx, curY, w, rowBlankH);
            gx += w;
        });
        curY += rowBlankH;

        // 8. Table Header Row (Sky-blue #84d0f0 with black borders)
        const headers: Array<string[]> = [
            ['Ngày', 'Date'],
            [`NHẬP ${whId}`],
            [`XUẤT ${whId}`],
            ['Tồn cuối', 'Stock'],
            ['Ghi chú', 'Remarks']
        ];

        let hx = startX;
        headers.forEach((lines, i) => {
            const w = colWidths[i]!;
            ctx.fillStyle = '#84d0f0';
            ctx.fillRect(hx, curY, w, headerH);
            drawGridCell(hx, curY, w, headerH, '#000000', 1);

            ctx.fillStyle = '#000000';
            ctx.font = 'bold 13px "Cambria", "Times New Roman", serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            if (lines.length === 1) {
                ctx.fillText(lines[0]!, hx + w / 2, curY + headerH / 2);
            } else {
                ctx.fillText(lines[0]!, hx + w / 2, curY + headerH / 2 - 8);
                ctx.fillText(lines[1]!, hx + w / 2, curY + headerH / 2 + 9);
            }
            hx += w;
        });
        curY += headerH;

        // 9. Data Rows (last 3 days up to report date)
        const aligns: Array<'center' | 'right' | 'right' | 'center' | 'left'> = [
            'center', 'right', 'right', 'center', 'left'
        ];

        for (let rIdx = 0; rIdx < maxDataRows; rIdx++) {
            const r = recentRows[rIdx];
            const cells = r
                ? [
                    r.displayDate,
                    r.importTons !== 0 ? formatKg(r.importTons) : '-',
                    r.exportTons !== 0 ? formatKg(r.exportTons) : '-',
                    r.remainingStockTons !== 0 ? formatKg(r.remainingStockTons) : '0',
                    r.remark || ''
                ]
                : colWidths.map(() => '');

            let dx = startX;
            cells.forEach((txt, i) => {
                const w = colWidths[i]!;
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(dx, curY, w, dataRowH);
                drawGridCell(dx, curY, w, dataRowH, '#000000', 1);

                ctx.fillStyle = '#000000';
                ctx.font = 'normal 13.5px "Cambria", "Times New Roman", serif';
                const al = aligns[i]!;
                ctx.textAlign = al;
                ctx.textBaseline = 'middle';
                const tx = al === 'right' ? dx + w - 12 : al === 'left' ? dx + 8 : dx + w / 2;
                ctx.fillText(txt || '', tx, curY + dataRowH / 2, w - 14);
                dx += w;
            });
            curY += dataRowH;
        }

        // 10. Solid Black Separator Bar above Total Row
        ctx.fillStyle = '#000000';
        ctx.fillRect(startX, curY, blockW, blackBarH);
        drawGridCell(startX, curY, blockW, blackBarH, '#000000', 1);
        curY += blackBarH;

        // 11. Total Row: Tổng cộng (Total)
        const totalImpTons = calc.totalImportTons + (calc.openingStockBeforeFilter > 0 ? calc.openingStockBeforeFilter : 0);
        const totalCells = [
            'Tổng cộng (Total)',
            totalImpTons !== 0 ? formatKg(totalImpTons) : '-',
            calc.totalExportTons !== 0 ? formatKg(calc.totalExportTons) : '-',
            '',
            ''
        ];

        let tx = startX;
        totalCells.forEach((txt, i) => {
            const w = colWidths[i]!;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(tx, curY, w, totalRowH);
            drawGridCell(tx, curY, w, totalRowH, '#000000', 1);

            ctx.fillStyle = '#000000';
            ctx.font = 'bold 13.5px "Cambria", "Times New Roman", serif';
            const al = aligns[i]!;
            ctx.textAlign = al;
            ctx.textBaseline = 'middle';
            const textX = al === 'right' ? tx + w - 8 : al === 'left' ? tx + 8 : tx + w / 2;
            ctx.fillText(txt || '', textX, curY + totalRowH / 2, w - 12);
            tx += w;
        });

        currentBlockStartX += blockW + gapW;
    });

    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('Không thể tạo ảnh PNG'));
        }, 'image/png');
    });
}

async function handleCopyZaloImage(overrideWarehouseId?: ExtendedWarehouseId | WarehouseId | Event) {
    if (!canWhExport.value) {
        addToast('Bạn không có quyền copy ảnh báo cáo tồn kho!', 'error');
        return;
    }
    const whId = typeof overrideWarehouseId === 'string' ? (overrideWarehouseId as ExtendedWarehouseId) : undefined;
    capturingZaloImage.value = true;
    try {
        const blob = await renderFinalTableToPngBlob(whId);
        if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            const targetLabel = whId || (selectedWarehouseMode.value === 'COMBINED_123' ? 'Gộp Kho 1-2-3' : (selectedWarehouseMode.value === 'KHO 4 - BK' ? 'Kho 4 (Bách Khoa)' : activeSingleWarehouseId.value));
            addToast(`Đã copy ảnh Báo cáo Nhập-Xuất Kho (${targetLabel}) 3 ngày gần nhất vào Clipboard! Nhấn Ctrl+V vào Zalo ngay.`, 'success');
        } else {
            await handleDownloadZaloImage(whId);
        }
    } catch (err: any) {
        console.warn('Clipboard write fallback to download:', err);
        await handleDownloadZaloImage(whId);
    } finally {
        capturingZaloImage.value = false;
    }
}

async function handleDownloadZaloImage(overrideWarehouseId?: ExtendedWarehouseId | WarehouseId) {
    if (!canWhExport.value) {
        addToast('Bạn không có quyền tải ảnh báo cáo tồn kho!', 'error');
        return;
    }
    capturingZaloImage.value = true;
    try {
        const blob = await renderFinalTableToPngBlob(overrideWarehouseId);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const label = overrideWarehouseId
            ? overrideWarehouseId.replace(/\s+/g, '_')
            : selectedWarehouseMode.value === 'COMBINED_123'
                ? 'GOP_KHO_1_2_3'
                : selectedWarehouseMode.value.replace(/\s+/g, '_');
        a.href = url;
        a.download = `BAO_CAO_TON_KHO_${label}_ZALO.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        addToast('Đã tải ảnh PNG Báo cáo Tồn kho gửi Zalo!', 'success');
    } catch (err: any) {
        addToast('Lỗi tạo ảnh PNG: ' + (err?.message || err), 'error');
    } finally {
        capturingZaloImage.value = false;
    }
}
</script>

<template>
    <div ref="rootContainer" class="w-full h-full flex flex-col gap-3.5 font-display text-[#1e293b] min-h-0 overflow-y-auto md:overflow-hidden pb-4 md:pb-0">
        <!-- Hidden File Inputs -->
        <input
            ref="csvFileInput"
            type="file"
            multiple
            accept=".csv,.xlsx,.xls"
            class="hidden"
            @change="handleCsvFilesSelected"
        />
        <input
            ref="historyExcelFileInput"
            type="file"
            accept=".xlsx,.xls"
            class="hidden"
            @change="handleHistoryExcelSelected"
        />

        <!-- Main Master-Detail Work Area: Sidebar Tree + Content -->
        <div class="flex-1 flex flex-col md:flex-row gap-3.5 min-h-0 overflow-hidden">
            <!-- Sidebar: Tree Structure by Customer & Warehouses -->
            <aside class="w-full md:w-64 bg-white rounded-[24px] p-3 border border-primary/5 soft-shadow flex flex-col gap-2 shrink-0 overflow-y-auto">
                <!-- Sơ đồ kho (nằm trên danh sách khách hàng) -->
                <button
                    type="button"
                    @click="isVisualMapOpen = true; isContainerYardOpen = false"
                    :class="[
                        'w-full px-3 py-2.5 rounded-2xl border text-xs font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] shrink-0',
                        isVisualMapOpen
                            ? 'bg-primary text-white border-primary shadow-sm'
                            : 'bg-primary/10 text-primary border-primary/20 hover:bg-primary/20'
                    ]"
                    title="Mở Sơ đồ trực quan 4 Kho & Bãi Cont"
                >
                    <span class="material-symbols-outlined text-base">map</span>
                    <span>Sơ đồ kho</span>
                </button>

                <!-- Thêm khách hàng (DESIGN.md Secondary Outline) -->
                <button
                    v-if="canWhCustomerCreate"
                    type="button"
                    @click="openAddCustomCustomerModal"
                    class="w-full px-3 py-2 bg-white border border-primary/15 hover:border-primary text-primary font-bold rounded-2xl text-xs hover:bg-primary/5 active:scale-95 transition-all shadow-sm flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                    title="Thêm khách hàng mới theo kho (Kho 1, 2, 3, 4)"
                >
                    <span class="material-symbols-outlined text-base">person_add</span>
                    <span>Thêm khách hàng</span>
                </button>

                <!-- Tree Group 1: EASTWOOD (Kho 4) -->
                <div class="border rounded-2xl overflow-hidden border-slate-200/80 bg-slate-50/50">
                    <!-- Customer Node Header (Click to view Overview / FINAL Kho 4) -->
                    <div
                        @click="selectBuiltInMode('KHO 4', 'FINAL')"
                        :class="[
                            'p-2.5 flex items-center justify-between cursor-pointer select-none transition-all',
                            !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab === 'FINAL'
                                ? 'bg-primary text-white shadow-sm font-black'
                                : 'hover:bg-slate-100/70 text-[#1e293b]'
                        ]"
                    >
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span
                                class="material-symbols-outlined text-base shrink-0"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab === 'FINAL' ? 'text-white' : 'text-primary'"
                            >
                                corporate_fare
                            </span>
                            <div class="min-w-0 flex items-center gap-1">
                                <span class="text-xs font-black truncate max-w-[100px]">
                                    {{ configs['KHO 4']?.currentCustomer || 'EASTWOOD' }}
                                </span>
                                <!-- Quick edit customer name button -->
                                <button
                                    v-if="canWhCustomerUpdate"
                                    @click.stop="openEditCustomerModal('KHO_4')"
                                    :class="[
                                        'size-6 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all active:scale-95',
                                        !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab === 'FINAL'
                                            ? 'bg-white/20 hover:bg-white/30 text-white'
                                            : 'bg-primary/10 hover:bg-primary/20 text-primary'
                                    ]"
                                    title="Đổi tên khách hàng"
                                >
                                    <span class="material-symbols-outlined text-xs">edit</span>
                                </button>
                            </div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                            <span
                                class="text-xs font-mono font-black"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab === 'FINAL' ? 'text-white' : 'text-primary'"
                            >
                                {{ formatTons(finalTablesByWarehouse['KHO 4'].closingStockTons) }} T
                            </span>
                            <button
                                @click.stop="expandedCustomer['EASTWOOD'] = !expandedCustomer['EASTWOOD']"
                                class="size-6 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/10 transition-all active:scale-95"
                                title="Đóng/mở nhánh"
                            >
                                <span
                                    class="material-symbols-outlined text-sm transition-transform"
                                    :class="[
                                        {'rotate-180': expandedCustomer['EASTWOOD']},
                                        !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab === 'FINAL' ? 'text-white/80' : 'text-slate-400'
                                    ]"
                                >
                                    expand_more
                                </span>
                            </button>
                        </div>
                    </div>

                    <!-- Child Warehouses of EASTWOOD: Kho 4 + Bãi Container -->
                    <div v-if="expandedCustomer['EASTWOOD']" class="bg-white p-1.5 flex flex-col gap-1 border-t border-slate-100">
                        <button
                            @click="selectBuiltInMode('KHO 4')"
                            :class="[
                                'w-full px-2.5 py-1.5 rounded-xl text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 pl-4',
                                !isVisualMapOpen && !isContainerYardOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab !== 'FINAL'
                                    ? 'bg-primary text-white font-black shadow-sm'
                                    : 'hover:bg-slate-50 text-slate-700 font-bold'
                            ]"
                        >
                            <span class="flex items-center gap-1.5 text-xs truncate">
                                <span class="material-symbols-outlined text-xs">subdirectory_arrow_right</span>
                                <span>KHO 4</span>
                            </span>
                            <span
                                class="text-xs font-mono font-black shrink-0"
                                :class="!isVisualMapOpen && !isContainerYardOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4' && activeSheetTab !== 'FINAL' ? 'text-white' : 'text-slate-600'"
                            >
                                {{ formatTons(finalTablesByWarehouse['KHO 4'].closingStockTons) }} T
                            </span>
                        </button>

                        <button
                            @click="openEastwoodContainerYard"
                            :class="[
                                'w-full px-2.5 py-1.5 rounded-xl text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 pl-4',
                                !isVisualMapOpen && isContainerYardOpen
                                    ? 'bg-primary text-white font-black shadow-sm'
                                    : 'hover:bg-slate-50 text-slate-700 font-bold'
                            ]"
                            title="Theo dõi Hạ Cont, Load Cont lên Sà lan & Trả Cont rỗng (Eastwood)"
                        >
                            <span class="flex items-center gap-1.5 text-xs truncate">
                                <span class="material-symbols-outlined text-xs">inventory_2</span>
                                <span>BÃI CONT</span>
                            </span>
                            <span
                                class="text-xs font-mono font-black shrink-0"
                                :class="!isVisualMapOpen && isContainerYardOpen ? 'text-white' : 'text-primary'"
                            >
                                {{ eastwoodContainerSummary.loadedCount }}H / {{ eastwoodContainerSummary.emptyCount }}R
                            </span>
                        </button>
                    </div>
                </div>

                <!-- Tree Group 2: BÁCH KHOA (Kho 4) -->
                <div class="border rounded-2xl overflow-hidden border-slate-200/80 bg-slate-50/50">
                    <!-- Customer Node Header (Click to view Overview / FINAL Kho 4 - Bách Khoa) -->
                    <div
                        @click="selectBuiltInMode('KHO 4 - BK', 'FINAL')"
                        :class="[
                            'p-2.5 flex items-center justify-between cursor-pointer select-none transition-all',
                            !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab === 'FINAL'
                                ? 'bg-primary text-white shadow-sm font-black'
                                : 'hover:bg-slate-100/70 text-[#1e293b]'
                        ]"
                    >
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span
                                class="material-symbols-outlined text-base shrink-0"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab === 'FINAL' ? 'text-white' : 'text-primary'"
                            >
                                school
                            </span>
                            <div class="min-w-0 flex items-center gap-1">
                                <span class="text-xs font-black truncate max-w-[100px]">
                                    {{ configs['KHO 4 - BK']?.currentCustomer || 'BÁCH KHOA' }}
                                </span>
                                <!-- Quick edit customer name button -->
                                <button
                                    v-if="canWhCustomerUpdate"
                                    @click.stop="openEditCustomerModal('KHO_4_BK')"
                                    :class="[
                                        'size-6 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all active:scale-95',
                                        !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab === 'FINAL'
                                            ? 'bg-white/20 hover:bg-white/30 text-white'
                                            : 'bg-primary/10 hover:bg-primary/20 text-primary'
                                    ]"
                                    title="Đổi tên khách hàng"
                                >
                                    <span class="material-symbols-outlined text-xs">edit</span>
                                </button>
                            </div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                            <span
                                class="text-xs font-mono font-black"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab === 'FINAL' ? 'text-white' : 'text-primary'"
                            >
                                {{ formatTons(finalTablesByWarehouse['KHO 4 - BK']?.closingStockTons || 0) }} T
                            </span>
                            <button
                                @click.stop="expandedCustomer['BACH_KHOA'] = !expandedCustomer['BACH_KHOA']"
                                class="size-6 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/10 transition-all active:scale-95"
                                title="Đóng/mở nhánh"
                            >
                                <span
                                    class="material-symbols-outlined text-sm transition-transform"
                                    :class="[
                                        {'rotate-180': expandedCustomer['BACH_KHOA']},
                                        !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab === 'FINAL' ? 'text-white/80' : 'text-slate-400'
                                    ]"
                                >
                                    expand_more
                                </span>
                            </button>
                        </div>
                    </div>

                    <!-- Child Warehouses of BÁCH KHOA: Kho 4 with subdirectory_arrow_right -->
                    <div v-if="expandedCustomer['BACH_KHOA']" class="bg-white p-1.5 flex flex-col gap-1 border-t border-slate-100">
                        <button
                            @click="selectBuiltInMode('KHO 4 - BK')"
                            :class="[
                                'w-full px-2.5 py-1.5 rounded-xl text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 pl-4',
                                !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab !== 'FINAL'
                                    ? 'bg-primary text-white font-black shadow-sm'
                                    : 'hover:bg-slate-50 text-slate-700 font-bold'
                            ]"
                        >
                            <span class="flex items-center gap-1.5 text-xs truncate">
                                <span class="material-symbols-outlined text-xs">subdirectory_arrow_right</span>
                                <span>KHO 4 (BK)</span>
                            </span>
                            <span
                                class="text-xs font-mono font-black shrink-0"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'KHO 4 - BK' && activeSheetTab !== 'FINAL' ? 'text-white' : 'text-slate-600'"
                            >
                                {{ formatTons(finalTablesByWarehouse['KHO 4 - BK']?.closingStockTons || 0) }} T
                            </span>
                        </button>
                    </div>
                </div>

                <!-- Tree Group 3: GỖ BÌNH ĐỊNH (Kho 1, 2, 3) -->
                <div class="border rounded-2xl overflow-hidden border-slate-200/80 bg-slate-50/50">
                    <!-- Customer Node Header (Click to view Combined overview Kho 1-2-3) -->
                    <div
                        @click="selectBuiltInMode('COMBINED_123', 'FINAL')"
                        :class="[
                            'p-2.5 flex items-center justify-between cursor-pointer select-none transition-all',
                            !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'COMBINED_123'
                                ? 'bg-primary text-white shadow-sm font-black'
                                : 'hover:bg-slate-100/70 text-[#1e293b]'
                        ]"
                    >
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span
                                class="material-symbols-outlined text-base shrink-0"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'COMBINED_123' ? 'text-white' : 'text-primary'"
                            >
                                apartment
                            </span>
                            <div class="min-w-0 flex items-center gap-1">
                                <span class="text-xs font-black truncate max-w-[100px]">
                                    {{ configs['KHO 1']?.currentCustomer || 'GỖ BÌNH ĐỊNH' }}
                                </span>
                                <!-- Quick edit customer name button -->
                                <button
                                    v-if="canWhCustomerUpdate"
                                    @click.stop="openEditCustomerModal('KHO_123')"
                                    :class="[
                                        'size-6 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all active:scale-95',
                                        !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'COMBINED_123'
                                            ? 'bg-white/20 hover:bg-white/30 text-white'
                                            : 'bg-primary/10 hover:bg-primary/20 text-primary'
                                    ]"
                                    title="Đổi tên khách hàng"
                                >
                                    <span class="material-symbols-outlined text-xs">edit</span>
                                </button>
                            </div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                            <span
                                class="text-xs font-mono font-black"
                                :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'COMBINED_123' ? 'text-white' : 'text-primary'"
                            >
                                {{
                                    formatTons(
                                        finalTablesByWarehouse['KHO 1'].closingStockTons +
                                        finalTablesByWarehouse['KHO 2'].closingStockTons +
                                        finalTablesByWarehouse['KHO 3'].closingStockTons
                                    )
                                }} T
                            </span>
                            <button
                                @click.stop="expandedCustomer['GBD'] = !expandedCustomer['GBD']"
                                class="size-6 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/10 transition-all active:scale-95"
                                title="Đóng/mở nhánh"
                            >
                                <span
                                    class="material-symbols-outlined text-sm transition-transform"
                                    :class="[
                                        {'rotate-180': expandedCustomer['GBD']},
                                        !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === 'COMBINED_123' ? 'text-white/80' : 'text-slate-400'
                                    ]"
                                >
                                    expand_more
                                </span>
                            </button>
                        </div>
                    </div>

                    <!-- Child Warehouses of GỖ BÌNH ĐỊNH: Kho 1, 2, 3 with subdirectory_arrow_right -->
                    <div v-if="expandedCustomer['GBD']" class="bg-white p-1.5 flex flex-col gap-1 border-t border-slate-100">
                        <!-- Individual Warehouse 1, 2, 3 Buttons -->
                        <button
                            v-for="whId in (['KHO 1', 'KHO 2', 'KHO 3'] as WarehouseId[])"
                            :key="whId"
                            @click="selectBuiltInMode(whId)"
                            :class="[
                                'w-full px-2.5 py-1.5 rounded-xl text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 pl-4',
                                !isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === whId
                                    ? 'bg-primary text-white font-black shadow-sm'
                                    : 'hover:bg-slate-50 text-slate-700 font-bold'
                            ]"
                        >
                            <span class="flex items-center gap-1.5 text-xs truncate">
                                <span class="material-symbols-outlined text-xs">subdirectory_arrow_right</span>
                                <span>{{ whId }}</span>
                            </span>
                            <span class="text-xs font-mono font-black shrink-0" :class="!isVisualMapOpen && !selectedCustomCustomerId && selectedWarehouseMode === whId ? 'text-white' : 'text-slate-600'">
                                {{ formatTons(finalTablesByWarehouse[whId].closingStockTons) }} T
                            </span>
                        </button>
                    </div>
                </div>

                <!-- Dynamic Custom Customer Tree Groups -->
                <div
                    v-for="cust in customCustomers"
                    :key="cust.id"
                    class="border rounded-2xl overflow-hidden border-slate-200/80 bg-slate-50/50"
                >
                    <div
                        @click="selectCustomCustomer(cust, 'FINAL')"
                        :class="[
                            'p-2.5 flex items-center justify-between cursor-pointer select-none transition-all',
                            !isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab === 'FINAL'
                                ? 'bg-primary text-white shadow-sm font-black'
                                : 'hover:bg-slate-100/70 text-[#1e293b]'
                        ]"
                    >
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span
                                class="material-symbols-outlined text-base shrink-0"
                                :class="!isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab === 'FINAL' ? 'text-white' : 'text-primary'"
                            >
                                storefront
                            </span>
                            <div class="min-w-0 flex items-center gap-1">
                                <span class="text-xs font-black truncate max-w-[82px]" :title="cust.customerName">
                                    {{ cust.customerName }}
                                </span>
                                <button
                                    v-if="canWhCustomerUpdate"
                                    @click.stop="openEditCustomCustomerModal(cust)"
                                    :class="[
                                        'size-6 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all active:scale-95',
                                        !isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab === 'FINAL'
                                            ? 'bg-white/20 hover:bg-white/30 text-white'
                                            : 'bg-primary/10 hover:bg-primary/20 text-primary'
                                    ]"
                                    title="Sửa thông tin khách hàng"
                                >
                                    <span class="material-symbols-outlined text-xs">edit</span>
                                </button>
                                <button
                                    v-if="canWhCustomerDelete"
                                    @click.stop="handleDeleteCustomCustomer(cust)"
                                    :class="[
                                        'size-6 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all active:scale-95',
                                        !isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab === 'FINAL'
                                            ? 'bg-white/20 hover:bg-rose-500 text-white'
                                            : 'bg-rose-50 hover:bg-rose-100 text-rose-600'
                                    ]"
                                    title="Xóa khách hàng"
                                >
                                    <span class="material-symbols-outlined text-xs">delete</span>
                                </button>
                            </div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                            <span
                                class="text-xs font-mono font-black"
                                :class="!isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab === 'FINAL' ? 'text-white' : 'text-primary'"
                            >
                                {{ formatTons(finalTablesByCustomCustomer[cust.id]?.closingStockTons || 0) }} T
                            </span>
                            <button
                                @click.stop="expandedCustomer[cust.id] = !expandedCustomer[cust.id]"
                                class="size-6 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/10 transition-all active:scale-95"
                                title="Đóng/mở nhánh"
                            >
                                <span
                                    class="material-symbols-outlined text-sm transition-transform"
                                    :class="[
                                        {'rotate-180': expandedCustomer[cust.id]},
                                        !isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab === 'FINAL' ? 'text-white/80' : 'text-slate-400'
                                    ]"
                                >
                                    expand_more
                                </span>
                            </button>
                        </div>
                    </div>

                    <div v-if="expandedCustomer[cust.id]" class="bg-white p-1.5 flex flex-col gap-1 border-t border-slate-100">
                        <button
                            @click="selectCustomCustomer(cust)"
                            :class="[
                                'w-full px-2.5 py-1.5 rounded-xl text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 pl-4',
                                !isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab !== 'FINAL'
                                    ? 'bg-primary text-white font-black shadow-sm'
                                    : 'hover:bg-slate-50 text-slate-700 font-bold'
                            ]"
                        >
                            <span class="flex items-center gap-1.5 text-xs truncate">
                                <span class="material-symbols-outlined text-xs">subdirectory_arrow_right</span>
                                <span>{{ cust.warehouseId }}</span>
                            </span>
                            <span
                                class="text-xs font-mono font-black shrink-0"
                                :class="!isVisualMapOpen && selectedCustomCustomerId === cust.id && activeSheetTab !== 'FINAL' ? 'text-white' : 'text-slate-600'"
                            >
                                {{ formatTons(finalTablesByCustomCustomer[cust.id]?.closingStockTons || 0) }} T
                            </span>
                        </button>
                    </div>
                </div>

            </aside>

            <!-- Main Content Area: Action Bar + Sheet Tabs + Tables -->
            <div class="flex-1 flex flex-col gap-3.5 min-h-0 overflow-hidden">
                <!-- VISUAL WAREHOUSE MAP MODE (Only opens when user explicitly clicks "Sơ đồ kho") -->
                <WarehouseVisualMap
                    v-if="isVisualMapOpen"
                    :configs="configs"
                    :closing-stocks="closingStocksByWarehouse"
                    :auto-container-stats="eastwoodContainerSummary"
                    @close="isVisualMapOpen = false"
                />

                <!-- EASTWOOD CONTAINER YARD MODE -->
                <EastwoodContainerManager
                    v-else-if="isContainerYardOpen"
                    @summary-updated="eastwoodContainerSummary = $event"
                />

                <template v-else>
                <!-- Action & View Header Bar -->
                <div
                    class="bg-white rounded-[24px] px-4 py-3 border border-primary/5 soft-shadow shrink-0 flex flex-wrap items-center justify-between gap-3"
                >
                    <div class="flex items-center gap-2">
                        <div class="text-sm font-black text-[#1e293b] flex items-center gap-1.5">
                            <span>{{ selectedCustomCustomer ? selectedCustomCustomer.warehouseId : (selectedWarehouseMode === 'COMBINED_123' ? 'GỘP KHO 1-2-3' : (selectedWarehouseMode === 'KHO 4 - BK' ? 'KHO 4 (BÁCH KHOA)' : activeSingleWarehouseId)) }}</span>
                            <span class="text-primary">
                                ({{
                                    selectedCustomCustomer
                                        ? selectedCustomCustomer.customerName
                                        : (selectedWarehouseMode === 'COMBINED_123'
                                            ? (configs['KHO 1']?.currentCustomer || 'GỖ BÌNH ĐỊNH')
                                            : (configs[activeWarehouseConfigKey]?.currentCustomer || 'Chưa gán'))
                                }})
                            </span>
                            <button
                                v-if="selectedCustomCustomer && canWhCustomerUpdate"
                                @click="openEditCustomCustomerModal(selectedCustomCustomer)"
                                class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                title="Sửa Tồn đầu kỳ & Tên khách hàng"
                            >
                                <span class="material-symbols-outlined text-sm">edit</span>
                            </button>
                            <button
                                v-else-if="!selectedCustomCustomer && selectedWarehouseMode !== 'COMBINED_123' && canWhConfig"
                                @click="openEditConfigModal(activeWarehouseConfigKey)"
                                class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                title="Sửa Tồn đầu kỳ & Tên khách hàng"
                            >
                                <span class="material-symbols-outlined text-sm">edit</span>
                            </button>
                        </div>

                        <!-- Compact ! Info Dot & Popover -->
                        <div class="relative inline-flex items-center">
                            <button
                                type="button"
                                @click="showInfoPopover = !showInfoPopover"
                                :class="[
                                    'relative size-7 rounded-full flex items-center justify-center border transition-all active:scale-95 cursor-pointer font-display font-black text-xs',
                                    (missingCarrierCount > 0 || missingWarehouseCount > 0 || unstandardizedTickets.length > 0)
                                        ? 'bg-rose-50 text-rose-600 border-rose-200 hover:bg-rose-100'
                                        : 'bg-teal-50 text-teal-600 border-teal-200 hover:bg-teal-100'
                                ]"
                                title="Xem thông tin thống kê & cảnh báo dữ liệu"
                            >
                                <span>!</span>
                                <span
                                    v-if="missingCarrierCount > 0 || missingWarehouseCount > 0 || unstandardizedTickets.length > 0"
                                    class="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-rose-500 ring-2 ring-white"
                                ></span>
                            </button>

                            <div
                                v-if="showInfoPopover"
                                class="fixed inset-0 z-30"
                                @click="showInfoPopover = false"
                            ></div>

                            <div
                                v-if="showInfoPopover"
                                class="absolute left-0 top-full mt-2 w-72 bg-white rounded-2xl shadow-xl border border-slate-200 p-3 z-40 flex flex-col gap-2 text-left"
                            >
                                <div class="text-xs font-black uppercase tracking-wider text-slate-400 border-b border-slate-100 pb-1.5">
                                    Thông tin báo cáo
                                </div>
                                <div class="px-2.5 py-1.5 bg-teal-50 border border-teal-200 text-teal-700 rounded-xl text-xs font-bold flex items-center gap-2">
                                    <span class="material-symbols-outlined text-sm">verified</span>
                                    <span>{{ allTickets.length }} chuyến trong báo cáo</span>
                                </div>
                                <div
                                    v-if="missingCarrierCount > 0"
                                    class="px-2.5 py-1.5 bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-2"
                                >
                                    <span class="material-symbols-outlined text-sm text-rose-500">no_accounts</span>
                                    <span>{{ missingCarrierCount }} xe khuyết nhà xe</span>
                                </div>
                                <div
                                    v-if="missingWarehouseCount > 0"
                                    class="px-2.5 py-1.5 bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-2"
                                >
                                    <span class="material-symbols-outlined text-sm text-slate-500">store</span>
                                    <span>{{ missingWarehouseCount }} chuyến khuyết nơi xuất</span>
                                </div>
                                <button
                                    v-if="unstandardizedTickets.length > 0"
                                    type="button"
                                    @click="showInfoPopover = false; showExcludedModal = true"
                                    class="px-2.5 py-1.5 bg-rose-50/70 hover:bg-rose-100/80 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold flex items-center justify-between gap-2 cursor-pointer transition-all"
                                >
                                    <span class="flex items-center gap-2">
                                        <span class="material-symbols-outlined text-sm text-rose-600">info</span>
                                        <span>{{ unstandardizedTickets.length }} chuyến khuyết TT</span>
                                    </span>
                                    <span class="material-symbols-outlined text-sm text-rose-600">chevron_right</span>
                                </button>
                            </div>
                        </div>
                    </div>

                    <!-- Primary Actions on the right (DESIGN.md Section 6 Toolbar Spec) -->
                    <div class="flex flex-wrap items-center gap-1.5">
                        <button
                            v-if="canWhExport"
                            @click="handleCopyZaloImage"
                            :disabled="capturingZaloImage"
                            class="h-7 px-3 bg-teal-600 text-white border border-teal-600 text-xs font-bold rounded-[8px] hover:bg-teal-700 active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-sm"
                            title="Chụp bảng FINAL độ nét cao vào bộ nhớ tạm để dán vào Zalo"
                        >
                            <span class="material-symbols-outlined text-[14px]">content_copy</span>
                            <span>{{ capturingZaloImage ? 'Đang tạo ảnh...' : 'Copy' }}</span>
                        </button>

                        <button
                            v-if="canWhExport"
                            @click="handleExportExcel()"
                            :disabled="exportingExcel"
                            class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            title="Xuất file báo cáo Excel"
                        >
                            <span class="material-symbols-outlined text-[14px]">download</span>
                            <span>{{ exportingExcel ? 'Đang export...' : 'Export' }}</span>
                        </button>

                        <!-- Nút 3 chấm thu gọn: Nạp CSV Trạm Cân, Nạp từ Excel Tồn Kho Đang Dùng, Tùy chỉnh file báo cáo (Admin), Delete all -->
                        <div v-if="canWhImport || canWhDeleteTickets || isAdmin" class="relative inline-block">
                            <button
                                type="button"
                                @click="showDeleteMenu = !showDeleteMenu"
                                class="h-7 w-7 rounded-[8px] bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-[#1e293b] border border-slate-200 flex items-center justify-center transition-all active:scale-[0.98] cursor-pointer"
                                title="Thêm tác vụ (Nạp dữ liệu, Cấu hình & Xóa dữ liệu)"
                            >
                                <span class="material-symbols-outlined text-base">more_vert</span>
                            </button>

                            <!-- Backdrop for closing dropdown on outside click -->
                            <div
                                v-if="showDeleteMenu"
                                class="fixed inset-0 z-30"
                                @click="showDeleteMenu = false"
                            ></div>

                            <!-- Dropdown Menu -->
                            <div
                                v-if="showDeleteMenu"
                                class="absolute right-0 top-full mt-1.5 w-72 bg-white rounded-2xl shadow-xl border border-slate-200 py-1.5 z-40 flex flex-col overflow-hidden text-left"
                            >
                                <template v-if="canWhImport">
                                    <div class="px-3 py-1.5 text-xs font-black uppercase tracking-wider text-slate-400 border-b border-slate-100">
                                        Nạp dữ liệu tồn kho
                                    </div>

                                    <button
                                        type="button"
                                        :disabled="importingCsv"
                                        @click="showDeleteMenu = false; triggerCsvImport()"
                                        class="px-3.5 py-2.5 text-left hover:bg-primary/5 transition-colors flex items-center gap-2.5 cursor-pointer text-[#1e293b] disabled:opacity-40"
                                    >
                                        <span class="material-symbols-outlined text-primary text-lg shrink-0">{{ importingCsv ? 'sync' : 'upload_file' }}</span>
                                        <span class="text-xs font-bold text-slate-800">{{ importingCsv ? 'Đang nạp CSV...' : 'Nạp CSV Trạm Cân' }}</span>
                                    </button>

                                    <button
                                        type="button"
                                        :disabled="importingHistoryExcel"
                                        @click="showDeleteMenu = false; triggerHistoryExcelImport()"
                                        class="px-3.5 py-2.5 text-left hover:bg-primary/5 transition-colors flex items-center gap-2.5 cursor-pointer text-[#1e293b] disabled:opacity-40"
                                    >
                                        <span class="material-symbols-outlined text-primary text-lg shrink-0">{{ importingHistoryExcel ? 'sync' : 'folder_open' }}</span>
                                        <span class="text-xs font-bold text-slate-800">{{ importingHistoryExcel ? 'Đang hút lịch sử...' : 'Nạp từ Excel Tồn Kho Đang Dùng' }}</span>
                                    </button>
                                </template>

                                <div v-if="canWhImport && isAdmin" class="h-px bg-slate-100 my-1"></div>

                                <template v-if="isAdmin">
                                    <div class="px-3 py-1.5 text-xs font-black uppercase tracking-wider text-slate-400 border-b border-slate-100">
                                        Cấu hình báo cáo (Admin)
                                    </div>

                                    <button
                                        type="button"
                                        @click="openReportConfigTab"
                                        class="px-3.5 py-2.5 text-left hover:bg-primary/5 transition-colors flex items-start gap-2.5 cursor-pointer text-[#1e293b]"
                                    >
                                        <span class="material-symbols-outlined text-primary text-lg mt-0.5 shrink-0">tune</span>
                                        <div class="flex flex-col min-w-0">
                                            <span class="text-xs font-bold text-slate-800">Tùy chỉnh file báo cáo</span>
                                            <span class="text-xs text-slate-400 mt-0.5">Chọn &amp; sắp xếp cột xuất Excel theo khách hàng</span>
                                        </div>
                                    </button>
                                </template>

                                <div v-if="(canWhImport || isAdmin) && canWhDeleteTickets" class="h-px bg-slate-100 my-1"></div>

                                <template v-if="canWhDeleteTickets">
                                    <div class="px-3 py-1.5 text-xs font-black uppercase tracking-wider text-slate-400 border-b border-slate-100">
                                        Xóa dữ liệu (Delete all)
                                    </div>

                                    <!-- Option 1: Xóa kho đang thao tác -->
                                    <button
                                        type="button"
                                        @click="handleClearCurrentWarehouse"
                                        class="px-3.5 py-2.5 text-left hover:bg-rose-50/70 transition-colors flex items-start gap-2.5 cursor-pointer text-[#1e293b]"
                                    >
                                        <span class="material-symbols-outlined text-rose-600 text-lg mt-0.5 shrink-0">delete_sweep</span>
                                        <div class="flex flex-col min-w-0">
                                            <span class="text-xs font-black text-slate-800">1. Xóa kho đang thao tác</span>
                                            <span class="text-xs font-bold text-rose-600 truncate">{{ currentOperatingWarehouseName }}</span>
                                            <span class="text-xs text-slate-400 mt-0.5">Chỉ xóa phiếu và tồn đầu kho này, kho khác giữ nguyên</span>
                                        </div>
                                    </button>

                                    <div class="h-px bg-slate-100 my-1"></div>

                                    <!-- Option 2: Xóa tất cả các kho -->
                                    <button
                                        type="button"
                                        @click="handleClearAllWarehouses"
                                        class="px-3.5 py-2.5 text-left hover:bg-rose-50 transition-colors flex items-start gap-2.5 cursor-pointer text-[#1e293b]"
                                    >
                                        <span class="material-symbols-outlined text-rose-600 text-lg mt-0.5 shrink-0">delete_forever</span>
                                        <div class="flex flex-col min-w-0">
                                            <span class="text-xs font-black text-rose-600">2. Xóa tất cả các kho</span>
                                            <span class="text-xs font-bold text-rose-500">Kho 1, 2, 3, 4 & Xá thẳng</span>
                                            <span class="text-xs text-rose-400 mt-0.5">Xóa trắng toàn bộ dữ liệu làm lại từ đầu</span>
                                        </div>
                                    </button>
                                </template>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Card 3: Sheet Tabs + Main Table Content -->
                <div class="bg-white rounded-[24px] p-4 border border-primary/5 soft-shadow flex-1 flex flex-col gap-3 min-h-[460px] md:min-h-0 overflow-hidden">
                    <!-- Sheet Tabs Navigation (DESIGN.md Section 6 Compact Tab Switcher & Toolbar) -->
                    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5 shrink-0">
                        <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center gap-1 overflow-x-auto scrollbar-none">
                            <!-- KHO 4 (EASTWOOD & BÁCH KHOA): 4 Tabs (Import, Export, Final, Xá Thẳng) -->
                            <template v-if="activeCustomerGroup !== 'KHO_123'">
                                <button
                                    @click="activeSheetTab = 'IMPORT'"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0',
                                        activeSheetTab === 'IMPORT'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">south_west</span>
                                    <span>IMPORT</span>
                                </button>

                                <button
                                    @click="activeSheetTab = 'EXPORT'"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0',
                                        activeSheetTab === 'EXPORT'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">north_east</span>
                                    <span>EXPORT</span>
                                </button>

                                <button
                                    @click="activeSheetTab = 'FINAL'"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0',
                                        activeSheetTab === 'FINAL'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">table_chart</span>
                                    <span>FINAL</span>
                                </button>

                                <button
                                    @click="activeSheetTab = 'DIRECT'"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0',
                                        activeSheetTab === 'DIRECT'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">bolt</span>
                                    <span>XÁ THẲNG</span>
                                </button>
                            </template>

                            <!-- GỖ BÌNH ĐỊNH (KHO 1, 2, 3): 8 Tabs matching the 8 Sheets in Excel 100% -->
                            <template v-else>
                                <button
                                    @click="selectGbdTab('FINAL')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('FINAL')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">table_chart</span>
                                    <span>FINAL</span>
                                </button>

                                <button
                                    @click="selectGbdTab('IMPORT_1')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('IMPORT_1')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">south_west</span>
                                    <span>IMPORT 1</span>
                                </button>

                                <button
                                    @click="selectGbdTab('EXPORT_1')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('EXPORT_1')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">north_east</span>
                                    <span>EXPORT 1</span>
                                </button>

                                <button
                                    @click="selectGbdTab('IMPORT_2')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('IMPORT_2')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">south_west</span>
                                    <span>IMPORT 2</span>
                                </button>

                                <button
                                    @click="selectGbdTab('EXPORT_2')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('EXPORT_2')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">north_east</span>
                                    <span>EXPORT 2</span>
                                </button>

                                <button
                                    @click="selectGbdTab('IMPORT_3')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('IMPORT_3')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">south_west</span>
                                    <span>IMPORT KHO 3</span>
                                </button>

                                <button
                                    @click="selectGbdTab('EXPORT_3')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('EXPORT_3')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">north_east</span>
                                    <span>EXPORT KH 3</span>
                                </button>

                                <button
                                    @click="selectGbdTab('DIRECT')"
                                    :class="[
                                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1 h-6.5 shrink-0',
                                        isGbdTabActive('DIRECT')
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    <span class="material-symbols-outlined text-sm">bolt</span>
                                    <span>XÁ THẲNG</span>
                                </button>
                            </template>

                            <!-- Tab BỤI CẦU CẢNG (hiển thị cho mọi phân hệ kho, badge đếm số lượng phiếu) -->
                            <button
                                @click="activeSheetTab = 'PORT_DUST'"
                                :class="[
                                    'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0',
                                    activeSheetTab === 'PORT_DUST'
                                        ? 'bg-primary text-white shadow-soft'
                                        : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                ]"
                                title="Phiếu Bụi Cầu Cảng"
                            >
                                <span class="material-symbols-outlined text-sm">filter_drama</span>
                                <span>BỤI CẦU CẢNG</span>
                                <span
                                    v-if="portDustTicketsCount > 0"
                                    :class="[
                                        'px-1.5 py-0.2 rounded-full text-xs font-bold leading-tight',
                                        activeSheetTab === 'PORT_DUST' ? 'bg-white/20 text-white' : 'bg-rose-50 text-rose-600 border border-rose-200'
                                    ]"
                                >
                                    {{ portDustTicketsCount }}
                                </span>
                            </button>

                            <!-- Active Pill Indicator for Admin-only Tùy chỉnh file báo cáo -->
                            <button
                                v-if="isAdmin && activeSheetTab === 'REPORT_CONFIG'"
                                type="button"
                                class="px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0 bg-primary text-white shadow-soft"
                                title="Đang mở cấu hình tùy chỉnh file báo cáo (Admin)"
                            >
                                <span class="material-symbols-outlined text-sm">tune</span>
                                <span>TÙY CHỈNH FILE</span>
                            </button>
                        </div>

                        <!-- Right contextual controls (DESIGN.md Section 6 Toolbar Spec) -->
                        <div class="flex items-center gap-2">
                            <label v-if="activeSheetTab === 'FINAL' && selectedWarehouseMode !== 'COMBINED_123' && activeCustomerGroup !== 'KHO_4' && activeCustomerGroup !== 'KHO_123'" class="flex items-center gap-1.5 text-xs font-bold text-slate-600 cursor-pointer select-none ml-2">
                                <input
                                    v-model="showDirectColumnInSingleFinal"
                                    type="checkbox"
                                    class="rounded border-slate-300 text-primary focus:ring-primary"
                                />
                                <span>Hiển thị cột Xá thẳng</span>
                            </label>

                            <template v-if="activeSheetTab === 'IMPORT' || activeSheetTab === 'EXPORT' || activeSheetTab === 'DIRECT' || activeSheetTab === 'PORT_DUST'">
                                <div v-if="detailTotalPages > 1" class="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-[8px] px-1.5 h-7 shrink-0 text-xs font-bold text-slate-600">
                                    <button
                                        type="button"
                                        :disabled="detailCurrentPage <= 1"
                                        @click="detailCurrentPage = Math.max(1, detailCurrentPage - 1)"
                                        class="px-1.5 py-0.5 rounded hover:bg-slate-200/70 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                        title="Trang trước"
                                    >
                                        ‹
                                    </button>
                                    <span class="px-1 font-mono text-xs">Trang {{ detailCurrentPage }}/{{ detailTotalPages }}</span>
                                    <button
                                        type="button"
                                        :disabled="detailCurrentPage >= detailTotalPages"
                                        @click="detailCurrentPage = Math.min(detailTotalPages, detailCurrentPage + 1)"
                                        class="px-1.5 py-0.5 rounded hover:bg-slate-200/70 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                        title="Trang sau"
                                    >
                                        ›
                                    </button>
                                </div>
                                <input
                                    v-model="detailFilterDate"
                                    type="date"
                                    class="h-7 px-2.5 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold focus:outline-none focus:border-primary transition-all text-slate-700"
                                    title="Lọc theo ngày báo cáo (Ca 6h sáng)"
                                />
                                <div class="relative w-full sm:w-[240px] h-7 flex items-center">
                                    <span class="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm select-none">search</span>
                                    <input
                                        v-model="detailSearchQuery"
                                        type="text"
                                        placeholder="Tìm phiếu, số xe, nhà xe, sà lan..."
                                        class="w-full pl-9 pr-7 h-7 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold focus:outline-none focus:border-primary transition-all text-slate-700 placeholder:text-slate-400"
                                    />
                                    <button
                                        v-if="detailSearchQuery"
                                        @click="detailSearchQuery = ''"
                                        class="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-primary flex items-center cursor-pointer"
                                    >
                                        <span class="material-symbols-outlined text-xs">close</span>
                                    </button>
                                </div>
                            </template>
                        </div>
                    </div>

            <!-- TAB 1A: SINGLE WAREHOUSE FINAL TABLE -->
            <div
                v-if="activeSheetTab === 'FINAL' && selectedWarehouseMode !== 'COMBINED_123'"
                class="inventory-table-scroll flex-1 overflow-auto scrollbar-thin-x rounded-[24px] border border-primary/5 bg-white"
            >
                <table class="w-full text-left border-collapse text-xs font-bold">
                    <thead
                        class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200"
                    >
                        <tr v-if="activeCustomerGroup === 'KHO_123'">
                            <th class="py-2.5 px-3 text-center w-36 border-r border-slate-300">Ngày<br /><span class="font-semibold text-xs">Date</span></th>
                            <th class="py-2.5 px-3 text-right w-44 border-r border-slate-300">NHẬP KHO {{ activeSingleWarehouseId.replace('KHO ', '') }}</th>
                            <th class="py-2.5 px-3 text-right w-44 border-r border-slate-300">XUẤT KHO {{ activeSingleWarehouseId.replace('KHO ', '') }}</th>
                            <th class="py-2.5 px-3 text-right w-44 border-r border-slate-300 bg-teal-100/70 text-teal-900">Tồn cuối<br /><span class="font-semibold text-xs">Stock</span></th>
                            <th class="py-2.5 px-3 text-left">Ghi chú<br /><span class="font-semibold text-xs">Remarks</span></th>
                        </tr>
                        <tr v-else>
                            <th class="py-2.5 px-3 text-center w-32 border-r border-slate-300">Ngày<br /><span class="font-semibold text-xs">Date</span></th>
                            <th class="py-2.5 px-3 text-right w-40 border-r border-slate-300">Trọng lượng nhập<br /><span class="font-semibold text-xs">Imported weight</span></th>
                            <th class="py-2.5 px-3 text-right w-40 border-r border-slate-300">Trọng lượng xuất<br /><span class="font-semibold text-xs">Exported weight</span></th>
                            <th class="py-2.5 px-3 text-right w-40 border-r border-slate-300 bg-teal-100/70 text-teal-900">Tồn cuối<br /><span class="font-semibold text-xs">Stock</span></th>
                            <th v-if="showDirectColumnInFinalTable" class="py-2.5 px-3 text-right w-36 border-r border-slate-300">Xá thẳng</th>
                            <th class="py-2.5 px-3 text-left">Ghi chú<br /><span class="font-semibold text-xs">Remarks</span></th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-200">
                        <!-- Opening Stock Row (shown only if openingStockBeforeFilter != 0 and not already represented as the first date row) -->
                        <tr
                            v-if="activeFinalCalc.openingStockBeforeFilter !== 0 && activeDisplayConfig?.initialDate !== activeFinalCalc.rows[0]?.reportDate"
                            class="bg-slate-50 font-black"
                        >
                            <td class="py-2 px-3 text-center text-slate-700 border-r border-slate-200">
                                {{ activeDisplayConfig?.initialDate ? formatIsoToDmy(activeDisplayConfig.initialDate) : 'Tồn đầu' }}
                            </td>
                            <td class="py-2 px-3 text-right font-mono text-primary border-r border-slate-200">
                                {{ formatKg(activeFinalCalc.openingStockBeforeFilter) }}
                            </td>
                            <td class="py-2 px-3 text-right text-slate-400 border-r border-slate-200">-</td>
                            <td class="py-2 px-3 text-right font-mono text-teal-800 bg-teal-50/50 border-r border-slate-200">
                                {{ formatKg(activeFinalCalc.openingStockBeforeFilter) }}
                            </td>
                            <td v-if="showDirectColumnInFinalTable" class="py-2 px-3 text-right text-slate-400 border-r border-slate-200">-</td>
                            <td class="py-2 px-3 text-slate-500 italic">
                                {{ activeDisplayConfig?.initialDate ? `Tồn kho đến ${formatIsoToDmy(activeDisplayConfig.initialDate)} (Theo báo cáo)` : 'Tồn đầu kỳ lũy kế' }}
                            </td>
                        </tr>

                        <tr
                            v-for="(row, idx) in activeFinalCalc.rows"
                            :key="row.reportDate"
                            class="hover:bg-gray-50 transition-colors"
                        >
                            <td class="py-2 px-3 text-center font-mono text-[#1e293b] border-r border-slate-200">
                                {{ row.displayDate }}
                            </td>
                            <td class="py-2 px-3 text-right font-mono text-primary border-r border-slate-200">
                                <template v-if="idx === 0 && activeFinalCalc.openingStockBeforeFilter > 0 && activeDisplayConfig?.initialDate === row.reportDate">
                                    {{ formatKg(row.importTons + activeFinalCalc.openingStockBeforeFilter) }}
                                </template>
                                <template v-else>
                                    {{ row.importTons > 0 ? formatKg(row.importTons) : '-' }}
                                </template>
                            </td>
                            <td class="py-2 px-3 text-right font-mono text-rose-600 border-r border-slate-200">
                                {{ row.exportTons > 0 ? formatKg(row.exportTons) : '-' }}
                            </td>
                            <td class="py-2 px-3 text-right font-mono font-black text-teal-800 bg-teal-50/40 border-r border-slate-200">
                                {{ row.remainingStockTons !== 0 ? formatKg(row.remainingStockTons) : '-' }}
                            </td>
                            <td v-if="showDirectColumnInFinalTable" class="py-2 px-3 text-right font-mono text-primary border-r border-slate-200">
                                {{ row.directTons > 0 ? formatKg(row.directTons) : '-' }}
                            </td>
                            <td class="py-1.5 px-2">
                                <input
                                    type="text"
                                    :value="row.remark"
                                    :disabled="!canWhConfig"
                                    placeholder=""
                                    @change="handleSaveDailyRemark(activeWarehouseConfigKey, row.reportDate, ($event.target as HTMLInputElement).value)"
                                    class="w-full px-2 py-1 rounded-lg bg-transparent hover:bg-slate-100 focus:bg-white focus:border focus:border-primary text-xs font-semibold outline-none transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                                />
                            </td>
                        </tr>

                        <tr v-if="activeFinalCalc.rows.length === 0">
                            <td :colspan="showDirectColumnInFinalTable ? 6 : 5" class="py-12 text-center text-slate-400 font-semibold">
                                Chưa có dữ liệu phát sinh cho {{ selectedCustomCustomer ? `${selectedCustomCustomer.warehouseId} (${selectedCustomCustomer.customerName})` : (selectedWarehouseMode === 'KHO 4 - BK' ? 'Kho 4 (Bách Khoa)' : activeSingleWarehouseId) }}. Hãy bấm <b>"Nạp CSV Trạm Cân"</b> hoặc <b>"Nạp từ Excel Tồn Kho Đang Dùng"</b> ở góc trên!
                            </td>
                        </tr>
                    </tbody>
                    <tfoot class="sticky bottom-0 bg-slate-50 text-[#1e293b] font-black border-t-2 border-slate-200">
                        <tr>
                            <td class="py-2.5 px-3 text-center border-r border-slate-300">Tổng cộng (Total)</td>
                            <td class="py-2.5 px-3 text-right font-mono border-r border-slate-300">
                                {{ formatKg(activeFinalCalc.totalImportTons + (activeFinalCalc.openingStockBeforeFilter > 0 ? activeFinalCalc.openingStockBeforeFilter : 0)) }}
                            </td>
                            <td class="py-2.5 px-3 text-right font-mono border-r border-slate-300">
                                {{ formatKg(activeFinalCalc.totalExportTons) }}
                            </td>
                            <td class="py-2.5 px-3 text-right font-mono text-teal-900 border-r border-slate-300">
                                {{ formatKg(activeFinalCalc.closingStockTons) }}
                            </td>
                            <td v-if="showDirectColumnInFinalTable" class="py-2.5 px-3 text-right font-mono border-r border-slate-300">
                                {{ formatKg(activeFinalCalc.totalDirectTons) }}
                            </td>
                            <td class="py-2.5 px-3"></td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            <!-- TAB 1B: COMBINED 3-WAREHOUSE HORIZONTAL VIEW (KHO 1, KHO 2, KHO 3) -->
            <div
                v-else-if="activeSheetTab === 'FINAL' && selectedWarehouseMode === 'COMBINED_123'"
                class="inventory-table-scroll flex-1 overflow-auto scrollbar-thin-x rounded-[24px] border border-primary/5 bg-slate-50/50 p-2"
            >
                <div class="grid grid-cols-1 xl:grid-cols-3 gap-3 min-w-[1200px]">
                    <div
                        v-for="whId in (['KHO 1', 'KHO 2', 'KHO 3'] as WarehouseId[])"
                        :key="whId"
                        class="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col shadow-sm"
                    >
                        <div
                            class="px-3 py-2 border-b border-slate-300 flex items-center justify-between gap-2"
                            :class="getWarehouseThemeBg(whId)"
                        >
                            <span class="text-xs font-black text-[#1e293b]">
                                {{ whId }} ({{ configs[whId]?.currentCustomer || 'GỖ BÌNH ĐỊNH' }})
                            </span>
                            <div class="flex items-center gap-2">
                                <span class="text-xs font-black text-teal-900 font-mono">
                                    Tồn: {{ formatKg(finalTablesByWarehouse[whId].closingStockTons) }} kg
                                </span>
                                <button
                                    v-if="canWhExport"
                                    @click="handleCopyZaloImage(whId)"
                                    :disabled="capturingZaloImage"
                                    class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all whitespace-nowrap flex items-center gap-1.5 cursor-pointer"
                                    :title="`Copy ảnh báo cáo ${whId} (3 ngày gần nhất) để gửi Zalo`"
                                >
                                    <span class="material-symbols-outlined text-[14px]">content_copy</span>
                                    <span>Ảnh Zalo</span>
                                </button>
                            </div>
                        </div>
                        <table class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                            <thead class="sticky top-0 z-10 bg-slate-100 text-slate-700 border-b border-slate-300">
                                <tr>
                                    <th class="py-2 px-2 text-center border-r border-slate-200">Ngày</th>
                                    <th class="py-2 px-2 text-right border-r border-slate-200">Nhập</th>
                                    <th class="py-2 px-2 text-right border-r border-slate-200">Xuất</th>
                                    <th class="py-2 px-2 text-right border-r border-slate-200 bg-teal-50">Tồn kho</th>
                                    <th class="py-2 px-2">Ghi chú</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100">
                                <tr class="bg-slate-50 font-black">
                                    <td class="py-1.5 px-2 text-center border-r border-slate-200">Tồn đầu</td>
                                    <td class="py-1.5 px-2 text-right border-r border-slate-200">-</td>
                                    <td class="py-1.5 px-2 text-right border-r border-slate-200">-</td>
                                    <td class="py-1.5 px-2 text-right font-mono border-r border-slate-200 bg-teal-50/40">
                                        {{ formatKg(finalTablesByWarehouse[whId].openingStockBeforeFilter) }}
                                    </td>
                                    <td class="py-1.5 px-2"></td>
                                </tr>
                                <tr
                                    v-for="r in finalTablesByWarehouse[whId].rows"
                                    :key="r.reportDate"
                                    class="hover:bg-gray-50"
                                >
                                    <td class="py-1.5 px-2 text-center font-mono border-r border-slate-200">{{ r.displayDate }}</td>
                                    <td class="py-1.5 px-2 text-right font-mono text-primary border-r border-slate-200">
                                        {{ r.importTons > 0 ? formatKg(r.importTons) : '-' }}
                                    </td>
                                    <td class="py-1.5 px-2 text-right font-mono text-rose-600 border-r border-slate-200">
                                        {{ r.exportTons > 0 ? formatKg(r.exportTons) : '-' }}
                                    </td>
                                    <td class="py-1.5 px-2 text-right font-mono font-black text-teal-800 bg-teal-50/30 border-r border-slate-200">
                                        {{ formatKg(r.remainingStockTons) }}
                                    </td>
                                    <td class="py-1 px-1.5">
                                        <input
                                            type="text"
                                            :value="r.remark"
                                            :disabled="!canWhConfig"
                                            @change="handleSaveDailyRemark(whId, r.reportDate, ($event.target as HTMLInputElement).value)"
                                            class="w-full px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none disabled:opacity-60 disabled:cursor-not-allowed"
                                        />
                                    </td>
                                </tr>
                            </tbody>
                            <tfoot class="bg-slate-50 font-black border-t border-slate-200">
                                <tr>
                                    <td class="py-2 px-2 text-center border-r border-slate-300">TỔNG CỘNG</td>
                                    <td class="py-2 px-2 text-right font-mono border-r border-slate-300">
                                        {{ formatKg(finalTablesByWarehouse[whId].totalImportTons) }}
                                    </td>
                                    <td class="py-2 px-2 text-right font-mono border-r border-slate-300">
                                        {{ formatKg(finalTablesByWarehouse[whId].totalExportTons) }}
                                    </td>
                                    <td class="py-2 px-2 text-right font-mono text-teal-900 border-r border-slate-300">
                                        {{ formatKg(finalTablesByWarehouse[whId].closingStockTons) }}
                                    </td>
                                    <td class="py-2 px-2"></td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>
            </div>

            <!-- TAB 2: IMPORT SHEET DETAILS -->
            <div
                v-else-if="activeSheetTab === 'IMPORT'"
                class="inventory-table-scroll flex-1 overflow-auto scrollbar-thin-x rounded-[24px] border border-primary/5 bg-white"
            >
                <!-- KHO 1-2-3 (GỖ BÌNH ĐỊNH) 18-COLUMN IMPORT TABLE -->
                <table v-if="activeCustomerGroup === 'KHO_123'" class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                    <thead class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200">
                        <tr>
                            <th class="py-2.5 px-2 text-center w-12 border-r border-slate-300">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày nhập<br /><span class="font-semibold text-xs">Date</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng vào<br /><span class="font-semibold text-xs">(Weight in)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng ra<br /><span class="font-semibold text-xs">(Weight out)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng hàng<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Nhập/Xuất<br /><span class="font-semibold text-xs">(In/Out)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Kho<br /><span class="font-semibold text-xs">(Warehouse)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân vào</th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân ra</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Cân nhà máy</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Chênh lệch</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nơi Nhận</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">TÊN KHO</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">KHU VỰC</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nhà xe</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Ghi chú</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Loại hàng</th>
                            <th class="py-2.5 px-2 text-center w-20">Thao tác</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        <tr
                            v-for="(t, idx) in paginatedDetailTickets"
                            :key="t.id"
                            class="hover:bg-gray-50 transition-colors"
                        >
                            <td class="py-2 px-2 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                            <td class="py-2 px-2 text-center font-mono">{{ formatIsoToDmy(t.reportDate) }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-600">{{ t.soPhieu }}</td>
                            <td class="py-2 px-2 font-mono font-black">{{ t.vehiclePlate }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.grossWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.tareWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-primary font-black">{{ formatKg(t.netWeight) }}</td>
                            <td class="py-2 px-2 text-center text-slate-600">Nhập</td>
                            <td class="py-2 px-2 text-center">Kho {{ activeSingleWarehouseId.replace('KHO ', '') }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighInTime || '-' }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighOutTime || '-' }}</td>
                            <td class="py-2 px-2 text-right">
                                <input
                                    :value="t.factoryWeight ? Math.round(t.factoryWeight * 1000) : ''"
                                    type="number"
                                    step="10"
                                    placeholder="-"
                                    @change="onFactoryKgChange(t, $event)"
                                    class="w-20 px-1.5 py-0.5 text-right rounded bg-slate-50 border border-slate-200 font-mono text-xs"
                                />
                            </td>
                            <td class="py-2 px-2 text-right font-mono" :class="t.factoryWeight ? (t.netWeight - t.factoryWeight < 0 ? 'text-rose-600' : 'text-teal-600') : 'text-slate-400'">
                                {{ t.factoryWeight ? formatKg(t.netWeight - t.factoryWeight) : '-' }}
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.sourceOrRemark"
                                    type="text"
                                    placeholder="Nơi nhận..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.originWarehouseName"
                                    type="text"
                                    placeholder="Tên kho..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.originArea"
                                    type="text"
                                    placeholder="Khu vực..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.carrierName"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-24 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-bold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.rawNote"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.cargoType"
                                    type="text"
                                    placeholder="Loại hàng..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2 text-center">
                                <div class="inline-flex items-center gap-1 justify-center">
                                    <button
                                        v-if="canWhConfig"
                                        @click="openEditTicketModal(t)"
                                        class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Sửa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">edit</span>
                                    </button>
                                    <button
                                        v-if="canWhDeleteTickets"
                                        @click="handleDeleteTicket(t)"
                                        class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Xóa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">delete</span>
                                    </button>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                    <tfoot class="sticky bottom-0 bg-slate-50 border-t-2 border-slate-200 font-black text-[#1e293b]">
                        <tr>
                            <td colspan="4" class="py-2.5 px-2 text-center border-r border-slate-300">
                                Tổng cộng (Total): {{ filteredDetailTickets.length }} chuyến
                            </td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalGrossTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalTareTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono text-primary border-r border-slate-300">{{ formatKg(detailTotalTons) }}</td>
                            <td colspan="4" class="py-2.5 px-2 border-r border-slate-300"></td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalFactoryTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300" :class="detailTotalDiffTons < 0 ? 'text-rose-600' : 'text-teal-700'">
                                {{ formatKg(detailTotalDiffTons) }}
                            </td>
                            <td colspan="7" class="py-2.5 px-2"></td>
                        </tr>
                    </tfoot>
                </table>

                <!-- KHO 4 (EASTWOOD) ORIGINAL 15-COLUMN IMPORT TABLE -->
                <table v-else class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                    <thead class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200">
                        <tr>
                            <th class="py-2.5 px-2 text-center w-12 border-r border-slate-300">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày nhập<br /><span class="font-semibold text-xs">Date</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng vào<br /><span class="font-semibold text-xs">(Weight in)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng ra<br /><span class="font-semibold text-xs">(Weight out)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng hàng<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân vào</th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân ra</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Cân Nhà Máy</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Chênh lệch</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Ghi chú</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Ghi chú 2</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nhà xe</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Loại hàng</th>
                            <th class="py-2.5 px-2 text-center w-20">Thao tác</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        <tr
                            v-for="(t, idx) in paginatedDetailTickets"
                            :key="t.id"
                            class="hover:bg-gray-50 transition-colors"
                        >
                            <td class="py-2 px-2 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                            <td class="py-2 px-2 text-center font-mono">{{ formatIsoToDmy(t.reportDate) }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-600">{{ t.soPhieu }}</td>
                            <td class="py-2 px-2 font-mono font-black">{{ t.vehiclePlate }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.grossWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.tareWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-primary font-black">{{ formatKg(t.netWeight) }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighInTime || '-' }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighOutTime || '-' }}</td>
                            <td class="py-2 px-2 text-right">
                                <input
                                    :value="t.factoryWeight ? Math.round(t.factoryWeight * 1000) : ''"
                                    type="number"
                                    step="10"
                                    placeholder="-"
                                    @change="onFactoryKgChange(t, $event)"
                                    class="w-20 px-1.5 py-0.5 text-right rounded bg-slate-50 border border-slate-200 font-mono text-xs"
                                />
                            </td>
                            <td class="py-2 px-2 text-right font-mono" :class="t.factoryWeight ? (t.netWeight - t.factoryWeight < 0 ? 'text-rose-600' : 'text-teal-600') : 'text-slate-400'">
                                {{ t.factoryWeight ? formatKg(t.netWeight - t.factoryWeight) : '-' }}
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.sourceOrRemark"
                                    type="text"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.rawNote"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.carrierName"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-24 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-bold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.cargoType"
                                    type="text"
                                    placeholder="Loại hàng..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2 text-center">
                                <div class="inline-flex items-center gap-1 justify-center">
                                    <button
                                        v-if="canWhConfig"
                                        @click="openEditTicketModal(t)"
                                        class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Sửa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">edit</span>
                                    </button>
                                    <button
                                        v-if="canWhDeleteTickets"
                                        @click="handleDeleteTicket(t)"
                                        class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Xóa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">delete</span>
                                    </button>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                    <tfoot class="sticky bottom-0 bg-slate-50 border-t-2 border-slate-200 font-black text-[#1e293b]">
                        <tr>
                            <td colspan="4" class="py-2.5 px-2 text-center border-r border-slate-300">
                                Tổng cộng (Total): {{ filteredDetailTickets.length }} chuyến
                            </td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalGrossTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalTareTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono text-primary border-r border-slate-300">{{ formatKg(detailTotalTons) }}</td>
                            <td colspan="2" class="py-2.5 px-2 border-r border-slate-300"></td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalFactoryTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300" :class="detailTotalDiffTons < 0 ? 'text-rose-600' : 'text-teal-700'">
                                {{ formatKg(detailTotalDiffTons) }}
                            </td>
                            <td colspan="5" class="py-2.5 px-2"></td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            <!-- TAB 3: EXPORT SHEET DETAILS -->
            <div
                v-else-if="activeSheetTab === 'EXPORT'"
                class="flex-1 flex flex-col gap-2 min-h-0 overflow-hidden"
            >
                <!-- Quick Batch Vessel Bar -->
                <div v-if="canWhConfig" class="flex flex-wrap items-center gap-2 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200 shrink-0 text-xs">
                    <span class="font-bold text-slate-600">Gán nhanh tên Tàu mẹ cho các chuyến đang lọc:</span>
                    <input
                        v-model="batchVesselName"
                        type="text"
                        placeholder="VD: MV. HENG SHUN - BẮC VÂN PHONG"
                        class="h-7 px-3 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold w-64 focus:outline-none focus:border-primary transition-all"
                    />
                    <button
                        @click="handleBatchAssignVessel"
                        class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-[14px]">check</span>
                        <span>Gán cho {{ filteredDetailTickets.length }} chuyến</span>
                    </button>
                </div>

                <div class="inventory-table-scroll flex-1 overflow-auto scrollbar-thin-x rounded-[24px] border border-primary/5 bg-white">
                    <!-- KHO 1-2-3 (GỖ BÌNH ĐỊNH) 14-COLUMN EXPORT TABLE -->
                    <table v-if="activeCustomerGroup === 'KHO_123'" class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                        <thead class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200">
                            <tr>
                                <th class="py-2.5 px-2 text-center w-12 border-r border-slate-300">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày xuất<br /><span class="font-semibold text-xs">(Date)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                                <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng vào<br /><span class="font-semibold text-xs">(Weight in)</span></th>
                                <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng ra<br /><span class="font-semibold text-xs">(Weight out)</span></th>
                                <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng hàng<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Nhập/Xuất<br /><span class="font-semibold text-xs">(In/Out)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Kho<br /><span class="font-semibold text-xs">(Warehouse)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân vào</th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân ra</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Salan</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Tàu</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Nhà xe</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Loại hàng</th>
                                <th class="py-2.5 px-2 text-center w-20">Thao tác</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                            <tr
                                v-for="(t, idx) in paginatedDetailTickets"
                                :key="t.id"
                                class="hover:bg-gray-50 transition-colors"
                            >
                                <td class="py-2 px-2 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                                <td class="py-2 px-2 text-center font-mono">{{ formatIsoToDmy(t.reportDate) }}</td>
                                <td class="py-2 px-2 text-center font-mono text-slate-600">{{ t.soPhieu }}</td>
                                <td class="py-2 px-2 font-mono font-black">{{ t.vehiclePlate }}</td>
                                <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.grossWeight) }}</td>
                                <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.tareWeight) }}</td>
                                <td class="py-2 px-2 text-right font-mono text-rose-600 font-black">{{ formatKg(t.netWeight) }}</td>
                                <td class="py-2 px-2 text-center text-slate-600">Xuất</td>
                                <td class="py-2 px-2 text-center">{{ t.sourceOrRemark || `Kho ${activeSingleWarehouseId.replace('KHO ', '')}` }}</td>
                                <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighInTime || '-' }}</td>
                                <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighOutTime || '-' }}</td>
                                <td class="py-2 px-2 text-teal-700">
                                    <input
                                        v-model="t.bargeInfo"
                                        type="text"
                                        placeholder="-"
                                        @change="handleUpdateTicketField(t)"
                                        class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2">
                                    <input
                                        v-model="t.vesselName"
                                        type="text"
                                        placeholder="Nhập tên tàu..."
                                        @change="handleUpdateTicketField(t)"
                                        class="w-36 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2">
                                    <input
                                        v-model="t.carrierName"
                                        type="text"
                                        placeholder="-"
                                        @change="handleUpdateTicketField(t)"
                                        class="w-24 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-bold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2">
                                    <input
                                        v-model="t.cargoType"
                                        type="text"
                                        placeholder="Loại hàng..."
                                        @change="handleUpdateTicketField(t)"
                                        class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2 text-center">
                                    <div class="inline-flex items-center gap-1 justify-center">
                                        <button
                                            v-if="canWhConfig"
                                            @click="openEditTicketModal(t)"
                                            class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                            title="Sửa phiếu cân"
                                        >
                                            <span class="material-symbols-outlined text-sm">edit</span>
                                        </button>
                                        <button
                                            v-if="canWhDeleteTickets"
                                            @click="handleDeleteTicket(t)"
                                            class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                            title="Xóa phiếu cân"
                                        >
                                            <span class="material-symbols-outlined text-sm">delete</span>
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                        <tfoot class="sticky bottom-0 bg-slate-50 border-t-2 border-slate-200 font-black text-[#1e293b]">
                            <tr>
                                <td colspan="4" class="py-2.5 px-2 text-center border-r border-slate-300">
                                    TỔNG CỘNG: {{ filteredDetailTickets.length }} chuyến
                                </td>
                                <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalGrossTons) }}</td>
                                <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalTareTons) }}</td>
                                <td class="py-2.5 px-2 text-right font-mono text-rose-700 border-r border-slate-300">{{ formatKg(detailTotalTons) }}</td>
                                <td colspan="9" class="py-2.5 px-2"></td>
                            </tr>
                        </tfoot>
                    </table>

                    <!-- KHO 4 (EASTWOOD) ORIGINAL 15-COLUMN EXPORT TABLE -->
                    <table v-else class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                        <thead class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200">
                            <tr>
                                <th class="py-2.5 px-2 text-center w-12 border-r border-slate-300">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày xuất<br /><span class="font-semibold text-xs">(Date)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                                <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng vào<br /><span class="font-semibold text-xs">(Weight in)</span></th>
                                <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng ra<br /><span class="font-semibold text-xs">(Weight out)</span></th>
                                <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng hàng<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Nhập/Xuất<br /><span class="font-semibold text-xs">(In/Out)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Kho<br /><span class="font-semibold text-xs">(Warehouse)</span></th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân vào</th>
                                <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân ra</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Salan</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Tàu</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Ghi chú</th>
                                <th class="py-2.5 px-2 border-r border-slate-300">Loại hàng</th>
                                <th class="py-2.5 px-2 text-center w-20">Thao tác</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                            <tr
                                v-for="(t, idx) in paginatedDetailTickets"
                                :key="t.id"
                                class="hover:bg-gray-50 transition-colors"
                            >
                                <td class="py-2 px-2 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                                <td class="py-2 px-2 text-center font-mono">{{ formatIsoToDmy(t.reportDate) }}</td>
                                <td class="py-2 px-2 text-center font-mono text-slate-600">{{ t.soPhieu }}</td>
                                <td class="py-2 px-2 font-mono font-black">{{ t.vehiclePlate }}</td>
                                <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.grossWeight) }}</td>
                                <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.tareWeight) }}</td>
                                <td class="py-2 px-2 text-right font-mono text-rose-600 font-black">{{ formatKg(t.netWeight) }}</td>
                                <td class="py-2 px-2 text-center text-slate-600">Xuất</td>
                                <td class="py-2 px-2 text-center">{{ t.sourceOrRemark || `Kho ${(t.warehouseId || '').replace('KHO ', '')}` }}</td>
                                <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighInTime || '-' }}</td>
                                <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighOutTime || '-' }}</td>
                                <td class="py-2 px-2 text-teal-700">
                                    <input
                                        v-model="t.bargeInfo"
                                        type="text"
                                        placeholder="-"
                                        @change="handleUpdateTicketField(t)"
                                        class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2">
                                    <input
                                        v-model="t.vesselName"
                                        type="text"
                                        placeholder="Nhập tên tàu..."
                                        @change="handleUpdateTicketField(t)"
                                        class="w-36 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2">
                                    <input
                                        v-model="t.rawNote"
                                        type="text"
                                        placeholder="-"
                                        @change="handleUpdateTicketField(t)"
                                        class="w-36 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2">
                                    <input
                                        v-model="t.cargoType"
                                        type="text"
                                        placeholder="Loại hàng..."
                                        @change="handleUpdateTicketField(t)"
                                        class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                    />
                                </td>
                                <td class="py-2 px-2 text-center">
                                    <div class="inline-flex items-center gap-1 justify-center">
                                        <button
                                            v-if="canWhConfig"
                                            @click="openEditTicketModal(t)"
                                            class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                            title="Sửa phiếu cân"
                                        >
                                            <span class="material-symbols-outlined text-sm">edit</span>
                                        </button>
                                        <button
                                            v-if="canWhDeleteTickets"
                                            @click="handleDeleteTicket(t)"
                                            class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                            title="Xóa phiếu cân"
                                        >
                                            <span class="material-symbols-outlined text-sm">delete</span>
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                        <tfoot class="sticky bottom-0 bg-slate-50 border-t-2 border-slate-200 font-black text-[#1e293b]">
                            <tr>
                                <td colspan="4" class="py-2.5 px-2 text-center border-r border-slate-300">
                                    TỔNG CỘNG: {{ filteredDetailTickets.length }} chuyến
                                </td>
                                <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalGrossTons) }}</td>
                                <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalTareTons) }}</td>
                                <td class="py-2.5 px-2 text-right font-mono text-rose-700 border-r border-slate-300">{{ formatKg(detailTotalTons) }}</td>
                                <td colspan="9" class="py-2.5 px-2"></td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>

            <!-- TAB 4: XÁ THẲNG DETAILS -->
            <div
                v-else-if="activeSheetTab === 'DIRECT'"
                class="inventory-table-scroll flex-1 overflow-auto scrollbar-thin-x rounded-[24px] border border-primary/5 bg-white"
            >
                <!-- KHO 1-2-3 (GỖ BÌNH ĐỊNH) 19-COLUMN XÁ THẲNG TABLE -->
                <table v-if="activeCustomerGroup === 'KHO_123'" class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                    <thead class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200">
                        <tr>
                            <th class="py-2.5 px-2 text-center w-12 border-r border-slate-300">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày xuất<br /><span class="font-semibold text-xs">Date</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng vào<br /><span class="font-semibold text-xs">(Weight in)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng ra<br /><span class="font-semibold text-xs">(Weight out)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng hàng<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Nhập/Xuất<br /><span class="font-semibold text-xs">(In/Out)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Kho<br /><span class="font-semibold text-xs">(Warehouse)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân vào</th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân ra</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Cân nhà máy</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Chênh lệch</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Salan</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nơi Nhận</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Tên Kho</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Khu Vực</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Tàu</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nhà xe</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Loại hàng</th>
                            <th class="py-2.5 px-2 text-center w-20">Thao tác</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        <tr
                            v-for="(t, idx) in paginatedDetailTickets"
                            :key="t.id"
                            class="hover:bg-gray-50 transition-colors"
                        >
                            <td class="py-2 px-2 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-600">{{ t.soPhieu }}</td>
                            <td class="py-2 px-2 font-mono font-black">{{ t.vehiclePlate }}</td>
                            <td class="py-2 px-2 text-center font-mono">{{ formatIsoToDmy(t.reportDate) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.grossWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.tareWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-primary font-black">{{ formatKg(t.netWeight) }}</td>
                            <td class="py-2 px-2 text-center text-slate-600">Xuất</td>
                            <td class="py-2 px-2 text-center">{{ t.warehouseId || '' }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighInTime || '-' }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighOutTime || '-' }}</td>
                            <td class="py-2 px-2 text-right">
                                <input
                                    :value="t.factoryWeight ? Math.round(t.factoryWeight * 1000) : ''"
                                    type="number"
                                    step="10"
                                    placeholder="-"
                                    @change="onFactoryKgChange(t, $event)"
                                    class="w-20 px-1.5 py-0.5 text-right rounded bg-slate-50 border border-slate-200 font-mono text-xs"
                                />
                            </td>
                            <td class="py-2 px-2 text-right font-mono" :class="t.factoryWeight ? (t.netWeight - t.factoryWeight < 0 ? 'text-rose-600' : 'text-teal-600') : 'text-slate-400'">
                                {{ t.factoryWeight ? formatKg(t.netWeight - t.factoryWeight) : '-' }}
                            </td>
                            <td class="py-2 px-2 text-teal-700">
                                <input
                                    v-model="t.bargeInfo"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.sourceOrRemark"
                                    type="text"
                                    placeholder="Nơi nhận..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.originWarehouseName"
                                    type="text"
                                    placeholder="Tên kho..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.originArea"
                                    type="text"
                                    placeholder="Khu vực..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.vesselName"
                                    type="text"
                                    placeholder="Nhập tên tàu..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.carrierName"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-24 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-bold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.cargoType"
                                    type="text"
                                    placeholder="Loại hàng..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2 text-center">
                                <div class="inline-flex items-center gap-1 justify-center">
                                    <button
                                        v-if="canWhConfig"
                                        @click="openEditTicketModal(t)"
                                        class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Sửa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">edit</span>
                                    </button>
                                    <button
                                        v-if="canWhDeleteTickets"
                                        @click="handleDeleteTicket(t)"
                                        class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Xóa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">delete</span>
                                    </button>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                    <tfoot class="sticky bottom-0 bg-slate-50 border-t-2 border-slate-200 font-black text-[#1e293b]">
                        <tr>
                            <td colspan="4" class="py-2.5 px-2 text-center border-r border-slate-300">
                                TỔNG CỘNG: {{ filteredDetailTickets.length }} chuyến
                            </td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalGrossTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalTareTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono text-primary border-r border-slate-300">{{ formatKg(detailTotalTons) }}</td>
                            <td colspan="4" class="py-2.5 px-2 border-r border-slate-300"></td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalFactoryTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300" :class="detailTotalDiffTons < 0 ? 'text-rose-600' : 'text-teal-700'">
                                {{ formatKg(detailTotalDiffTons) }}
                            </td>
                            <td colspan="8" class="py-2.5 px-2"></td>
                        </tr>
                    </tfoot>
                </table>

                <!-- KHO 4 (EASTWOOD) ORIGINAL 15-COLUMN XÁ THẲNG TABLE -->
                <table v-else class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                    <thead class="sticky top-0 z-10 bg-gray-50 text-slate-600 border-b border-slate-200">
                        <tr>
                            <th class="py-2.5 px-2 text-center w-12 border-r border-slate-300">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày nhập<br /><span class="font-semibold text-xs">Date</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng vào<br /><span class="font-semibold text-xs">(Weight in)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng ra<br /><span class="font-semibold text-xs">(Weight out)</span></th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">T.Lượng hàng<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân vào</th>
                            <th class="py-2.5 px-2 text-center border-r border-slate-300">Ngày cân ra</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Cân Nhà Máy</th>
                            <th class="py-2.5 px-2 text-right border-r border-slate-300">Chênh lệch</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Salan</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nơi nhận</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Tàu</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Nhà xe</th>
                            <th class="py-2.5 px-2 border-r border-slate-300">Loại hàng</th>
                            <th class="py-2.5 px-2 text-center w-20">Thao tác</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        <tr
                            v-for="(t, idx) in paginatedDetailTickets"
                            :key="t.id"
                            class="hover:bg-gray-50 transition-colors"
                        >
                            <td class="py-2 px-2 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                            <td class="py-2 px-2 text-center font-mono">{{ formatIsoToDmy(t.reportDate) }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-600">{{ t.soPhieu }}</td>
                            <td class="py-2 px-2 font-mono font-black">{{ t.vehiclePlate }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.grossWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-slate-600">{{ formatKg(t.tareWeight) }}</td>
                            <td class="py-2 px-2 text-right font-mono text-primary font-black">{{ formatKg(t.netWeight) }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighInTime || '-' }}</td>
                            <td class="py-2 px-2 text-center font-mono text-slate-500">{{ t.weighOutTime || '-' }}</td>
                            <td class="py-2 px-2 text-right">
                                <input
                                    :value="t.factoryWeight ? Math.round(t.factoryWeight * 1000) : ''"
                                    type="number"
                                    step="10"
                                    placeholder="-"
                                    @change="onFactoryKgChange(t, $event)"
                                    class="w-20 px-1.5 py-0.5 text-right rounded bg-slate-50 border border-slate-200 font-mono text-xs"
                                />
                            </td>
                            <td class="py-2 px-2 text-right font-mono" :class="t.factoryWeight ? (t.netWeight - t.factoryWeight < 0 ? 'text-rose-600' : 'text-teal-600') : 'text-slate-400'">
                                {{ t.factoryWeight ? formatKg(t.netWeight - t.factoryWeight) : '-' }}
                            </td>
                            <td class="py-2 px-2 text-teal-700">
                                <input
                                    v-model="t.bargeInfo"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2 font-semibold text-primary">
                                <input
                                    v-model="t.sourceOrRemark"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.vesselName"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.carrierName"
                                    type="text"
                                    placeholder="-"
                                    @change="handleUpdateTicketField(t)"
                                    class="w-24 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-bold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2">
                                <input
                                    v-model="t.cargoType"
                                    type="text"
                                    placeholder="Loại hàng..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-2 text-center">
                                <div class="inline-flex items-center gap-1 justify-center">
                                    <button
                                        v-if="canWhConfig"
                                        @click="openEditTicketModal(t)"
                                        class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Sửa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">edit</span>
                                    </button>
                                    <button
                                        v-if="canWhDeleteTickets"
                                        @click="handleDeleteTicket(t)"
                                        class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Xóa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">delete</span>
                                    </button>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                    <tfoot class="sticky bottom-0 bg-slate-50 border-t-2 border-slate-200 font-black text-[#1e293b]">
                        <tr>
                            <td colspan="4" class="py-2.5 px-2 text-center border-r border-slate-300">
                                Tổng cộng (Total): {{ filteredDetailTickets.length }} chuyến
                            </td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalGrossTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalTareTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono text-primary border-r border-slate-300">{{ formatKg(detailTotalTons) }}</td>
                            <td colspan="2" class="py-2.5 px-2 border-r border-slate-300"></td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300">{{ formatKg(detailTotalFactoryTons) }}</td>
                            <td class="py-2.5 px-2 text-right font-mono border-r border-slate-300" :class="detailTotalDiffTons < 0 ? 'text-rose-600' : 'text-teal-700'">
                                {{ formatKg(detailTotalDiffTons) }}
                            </td>
                            <td colspan="6" class="py-2.5 px-2"></td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            <!-- TAB 5: BỤI CẦU CẢNG DETAILS -->
            <div
                v-else-if="activeSheetTab === 'PORT_DUST'"
                class="inventory-table-scroll flex-1 overflow-auto scrollbar-thin-x rounded-[24px] border border-primary/5 bg-white"
            >
                <table class="w-full text-left border-collapse text-xs font-bold whitespace-nowrap">
                    <thead class="sticky top-0 z-10 bg-primary text-white border-b border-primary/20">
                        <tr>
                            <th class="py-2.5 px-3 text-center w-12 border-r border-white/20">STT<br /><span class="font-semibold text-xs">(No)</span></th>
                            <th class="py-2.5 px-3 text-center border-r border-white/20">Ngày cân<br /><span class="font-semibold text-xs">(Date)</span></th>
                            <th class="py-2.5 px-3 text-center border-r border-white/20">Giờ cân<br /><span class="font-semibold text-xs">(Time)</span></th>
                            <th class="py-2.5 px-3 text-center border-r border-white/20">Số phiếu<br /><span class="font-semibold text-xs">(Serial)</span></th>
                            <th class="py-2.5 px-3 border-r border-white/20">Biển số xe<br /><span class="font-semibold text-xs">(Truck no)</span></th>
                            <th class="py-2.5 px-3 border-r border-white/20">Nhà xe<br /><span class="font-semibold text-xs">(Carrier)</span></th>
                            <th class="py-2.5 px-3 border-r border-white/20">Khách hàng<br /><span class="font-semibold text-xs">(Customer)</span></th>
                            <th class="py-2.5 px-3 text-right border-r border-white/20">Khối lượng tịnh (Tấn)<br /><span class="font-semibold text-xs">(N.Weight)</span></th>
                            <th class="py-2.5 px-3 border-r border-white/20">Nơi xuất / Tài xế<br /><span class="font-semibold text-xs">(Source / Driver)</span></th>
                            <th class="py-2.5 px-3 border-r border-white/20">Ghi chú<br /><span class="font-semibold text-xs">(Note)</span></th>
                            <th class="py-2.5 px-3 border-r border-white/20">Loại hàng<br /><span class="font-semibold text-xs">(Cargo)</span></th>
                            <th class="py-2.5 px-3 text-center w-24">Thao tác</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        <tr
                            v-for="(t, idx) in paginatedDetailTickets"
                            :key="t.id"
                            class="hover:bg-gray-50 transition-colors"
                        >
                            <td class="py-2 px-3 text-center text-slate-400">{{ detailPageStartIndex + idx + 1 }}</td>
                            <td class="py-2 px-3 text-center font-mono text-slate-700">{{ formatIsoToDmy(t.reportDate) }}</td>
                            <td class="py-2 px-3 text-center font-mono text-slate-500">{{ t.weighOutTime || t.weighInTime || '-' }}</td>
                            <td class="py-2 px-3 text-center font-mono text-slate-600">{{ t.soPhieu || '-' }}</td>
                            <td class="py-2 px-3 font-mono font-black text-slate-800">{{ t.vehiclePlate || '-' }}</td>
                            <td class="py-2 px-3">
                                <input
                                    v-model="t.carrierName"
                                    type="text"
                                    placeholder="Nhà xe..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-28 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-bold outline-none"
                                />
                            </td>
                            <td class="py-2 px-3">
                                <input
                                    v-model="t.customerName"
                                    type="text"
                                    placeholder="Khách hàng..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-3 text-right font-mono text-primary font-black">{{ formatTons(t.netWeight) }}</td>
                            <td class="py-2 px-3">
                                <input
                                    v-model="t.sourceOrRemark"
                                    type="text"
                                    placeholder="Nơi xuất / Tài xế..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-36 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-3">
                                <input
                                    v-model="t.rawNote"
                                    type="text"
                                    placeholder="Ghi chú..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-3">
                                <input
                                    v-model="t.cargoType"
                                    type="text"
                                    placeholder="Loại hàng..."
                                    @change="handleUpdateTicketField(t)"
                                    class="w-32 px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 focus:bg-white text-xs font-semibold outline-none"
                                />
                            </td>
                            <td class="py-2 px-3 text-center">
                                <div class="inline-flex items-center gap-1.5 justify-center">
                                    <button
                                        v-if="canWhConfig"
                                        @click="openEditTicketModal(t)"
                                        class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Sửa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">edit</span>
                                    </button>
                                    <button
                                        v-if="canWhDeleteTickets"
                                        @click="handleDeleteTicket(t)"
                                        class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 inline-flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Xóa phiếu cân"
                                    >
                                        <span class="material-symbols-outlined text-sm">delete</span>
                                    </button>
                                </div>
                            </td>
                        </tr>
                        <tr v-if="paginatedDetailTickets.length === 0">
                            <td colspan="12" class="py-12 text-center text-slate-400">
                                <div class="flex flex-col items-center justify-center gap-2">
                                    <span class="material-symbols-outlined text-4xl text-slate-300">filter_drama</span>
                                    <span>Chưa có phiếu bụi cầu cảng nào trong danh sách</span>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                    <tfoot class="sticky bottom-0 bg-slate-100 border-t-2 border-slate-300 font-black text-[#1e293b]">
                        <tr>
                            <td colspan="7" class="py-2.5 px-3 text-center border-r border-slate-300">
                                Tổng cộng (Total): {{ filteredDetailTickets.length }} chuyến
                            </td>
                            <td class="py-2.5 px-3 text-right font-mono text-primary text-sm font-black border-r border-slate-300">
                                {{ formatTons(detailTotalTons) }}
                            </td>
                            <td colspan="4" class="py-2.5 px-3"></td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            <!-- TAB: ADMIN-ONLY TÙY CHỈNH FILE BÁO CÁO -->
            <WarehouseReportConfigPanel
                v-else-if="activeSheetTab === 'REPORT_CONFIG' && isAdmin"
                :customer-key="activeReportCustomerKey"
                :customer-label="activeReportCustomerLabel"
                :updated-by="authStore.displayName || authStore.user || 'Admin'"
                @close="closeReportConfigTab"
            />
            <!-- /Card 3: Sheet Tabs + Main Table Content -->
            </div>
                </template>
        <!-- /Main Content Area: line 1040 -->
        </div>
        <!-- /Main Master-Detail Work Area: line 881 -->
        </div>

        <!-- Modal: Edit Warehouse Config (Customer & Initial Stock) -->
        <div
            v-if="showConfigModal"
            class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
        >
            <div class="bg-white rounded-[2rem] p-6 w-full max-w-md border border-primary/10 shadow-xl flex flex-col gap-4">
                <div class="flex items-center justify-between">
                    <h3 class="text-xl font-display font-black text-[#1e293b]">
                        Cấu hình {{ editingConfigForm.warehouseId }}
                    </h3>
                    <button
                        @click="showConfigModal = false"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                <div class="flex flex-col gap-3 text-xs font-bold">
                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Tên Khách Hàng Hiện Tại</label>
                        <input
                            v-model="editingConfigForm.currentCustomer"
                            type="text"
                            placeholder="VD: EASTWOOD, GỖ BÌNH ĐỊNH..."
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-bold outline-none focus:border-primary"
                        />
                        <span class="text-xs text-slate-400 font-normal">
                            Lưu ý: Khi đổi tên khách hàng, lịch sử tồn kho vẫn được cộng dồn liên tục (không tách lô).
                        </span>
                    </div>

                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Số Dư Tồn Đầu Kỳ (Đơn vị: Tấn)</label>
                        <input
                            v-model.number="editingConfigForm.initialStock"
                            type="number"
                            step="0.01"
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-mono font-bold outline-none focus:border-primary"
                        />
                    </div>

                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Ngày Mốc Tồn Đầu (Tùy chọn)</label>
                        <input
                            v-model="editingConfigForm.initialDate"
                            type="date"
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-bold outline-none focus:border-primary"
                        />
                    </div>
                </div>

                <div class="flex justify-end gap-2 pt-2">
                    <button
                        @click="showConfigModal = false"
                        class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-xs hover:bg-primary/5 active:scale-95 transition-all shadow-sm cursor-pointer"
                    >
                        Hủy
                    </button>
                    <button
                        @click="saveConfigModal"
                        class="px-5 py-2 bg-primary text-white font-bold rounded-full text-xs shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all cursor-pointer"
                    >
                        Lưu Cấu Hình
                    </button>
                </div>
            </div>
        </div>

        <!-- Modal: Edit Customer Name -->
        <div
            v-if="showEditCustomerModal"
            class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
        >
            <div class="bg-white rounded-[2rem] p-6 w-full max-w-md border border-primary/10 shadow-xl flex flex-col gap-4">
                <div class="flex items-center justify-between">
                    <h3 class="text-xl font-display font-black text-[#1e293b]">
                        Đổi Tên Khách Hàng ({{ editingCustomerGroup === 'KHO_4' ? 'Kho 4' : 'Kho 1 - 2 - 3' }})
                    </h3>
                    <button
                        @click="showEditCustomerModal = false"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                <div class="flex flex-col gap-3 text-xs font-bold">
                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Tên Khách Hàng</label>
                        <input
                            v-model="editingCustomerName"
                            type="text"
                            placeholder="VD: EASTWOOD, GỖ BÌNH ĐỊNH..."
                            @keydown.enter="saveCustomerNameModal"
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-bold outline-none focus:border-primary"
                        />
                        <span class="text-xs text-slate-400 font-normal">
                            {{
                                editingCustomerGroup === 'KHO_4'
                                    ? 'Tên này sẽ áp dụng cho toàn bộ báo cáo và phiếu của Kho 4.'
                                    : 'Tên này sẽ áp dụng đồng bộ cho cả 3 Kho 1, 2, 3 và bảng Gộp Kho.'
                            }}
                        </span>
                    </div>
                </div>

                <div class="flex justify-end gap-2 pt-2">
                    <button
                        @click="showEditCustomerModal = false"
                        class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-xs hover:bg-primary/5 active:scale-95 transition-all shadow-sm cursor-pointer"
                    >
                        Hủy
                    </button>
                    <button
                        @click="saveCustomerNameModal"
                        class="px-5 py-2 bg-primary text-white font-bold rounded-full text-xs shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all cursor-pointer"
                    >
                        Lưu Tên Khách Hàng
                    </button>
                </div>
            </div>
        </div>

        <!-- Modal: Add / Edit Custom Customer -->
        <div
            v-if="showCustomCustomerModal"
            class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
        >
            <div class="bg-white rounded-[2rem] p-6 w-full max-w-md border border-primary/10 shadow-xl flex flex-col gap-4">
                <div class="flex items-center justify-between">
                    <h3 class="text-xl font-display font-black text-[#1e293b]">
                        {{ customCustomerForm.id ? 'Chỉnh Sửa Khách Hàng' : 'Thêm Khách Hàng Mới' }}
                    </h3>
                    <button
                        type="button"
                        @click="showCustomCustomerModal = false"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                <div class="flex flex-col gap-3 text-xs font-bold">
                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Tên Khách Hàng (chọn từ Danh mục hoặc nhập)</label>
                        <input
                            v-model="customCustomerForm.customerName"
                            type="text"
                            list="customer-catalog-datalist"
                            placeholder="Chọn hoặc nhập tên khách hàng..."
                            @keydown.enter="saveCustomCustomerModal"
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-bold outline-none focus:border-primary"
                        />
                        <datalist id="customer-catalog-datalist">
                            <option
                                v-for="cName in customerCatalogOptions"
                                :key="cName"
                                :value="cName"
                            />
                        </datalist>
                    </div>

                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Thuộc Kho</label>
                        <div class="grid grid-cols-4 gap-1.5">
                            <button
                                v-for="wh in (['KHO 1', 'KHO 2', 'KHO 3', 'KHO 4'] as WarehouseId[])"
                                :key="wh"
                                type="button"
                                @click="customCustomerForm.warehouseId = wh"
                                :class="[
                                    'py-2 rounded-2xl text-xs font-bold border transition-all cursor-pointer active:scale-95',
                                    customCustomerForm.warehouseId === wh
                                        ? 'bg-primary text-white border-primary shadow-sm'
                                        : 'bg-[#f1f5f9] text-slate-600 border-slate-200 hover:border-primary/40'
                                ]"
                            >
                                {{ wh }}
                            </button>
                        </div>
                    </div>

                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Số Dư Tồn Đầu Kỳ (Đơn vị: Tấn)</label>
                        <input
                            v-model.number="customCustomerForm.initialStock"
                            type="number"
                            step="0.01"
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-mono font-bold outline-none focus:border-primary"
                        />
                    </div>

                    <div class="flex flex-col gap-1">
                        <label class="text-slate-600">Ngày Chốt Tồn Đầu (Tùy chọn)</label>
                        <input
                            v-model="customCustomerForm.initialDate"
                            type="date"
                            class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-2xl text-sm font-bold outline-none focus:border-primary"
                        />
                    </div>
                </div>

                <div class="flex justify-end gap-2 pt-2">
                    <button
                        type="button"
                        @click="showCustomCustomerModal = false"
                        class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-xs hover:bg-primary/5 active:scale-95 transition-all shadow-sm cursor-pointer"
                    >
                        Hủy
                    </button>
                    <button
                        type="button"
                        :disabled="savingCustomCustomer"
                        @click="saveCustomCustomerModal"
                        class="px-5 py-2 bg-primary text-white font-bold rounded-full text-xs shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all cursor-pointer disabled:opacity-50"
                    >
                        {{ savingCustomCustomer ? 'Đang lưu...' : (customCustomerForm.id ? 'Lưu Thay Đổi' : 'Thêm Khách Hàng') }}
                    </button>
                </div>
            </div>
        </div>

        <!-- Modal: Edit Ticket Details -->
        <div
            v-if="showEditTicketModal && editingTicketForm"
            class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
            <div class="bg-white rounded-[2rem] p-6 w-full max-w-2xl border border-primary/10 shadow-2xl flex flex-col gap-4 my-auto max-h-[90vh]">
                <!-- Header -->
                <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
                    <div class="flex items-center gap-2.5">
                        <div class="size-10 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                            <span class="material-symbols-outlined text-lg">edit_note</span>
                        </div>
                        <div>
                            <h3 class="text-xl font-display font-black text-[#1e293b]">
                                Sửa Phiếu Cân: {{ editingTicketForm.soPhieu || editingTicketForm.vehiclePlate }}
                            </h3>
                            <p class="text-xs text-slate-500 font-semibold">
                                Luồng: <span class="font-bold text-primary">{{ editingTicketForm.flowType }}</span> • Kho: <span class="font-bold">{{ editingTicketForm.warehouseId || 'Xá thẳng' }}</span>
                            </p>
                        </div>
                    </div>
                    <button
                        @click="showEditTicketModal = false"
                        class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                <!-- Scrollable Form Body -->
                <div class="overflow-y-auto flex-1 pr-1 flex flex-col gap-4 text-xs font-bold">
                    <!-- Group 1: Mã phiếu & Xe -->
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Số phiếu</label>
                            <input
                                v-model="editingTicketForm.soPhieu"
                                type="text"
                                placeholder="VD: 00123"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Biển số xe</label>
                            <input
                                v-model="editingTicketForm.vehiclePlate"
                                type="text"
                                placeholder="VD: 77C-12345"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-mono font-black uppercase outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Mã lệnh / Loại cân</label>
                            <input
                                v-model="editingTicketForm.maLenh"
                                type="text"
                                placeholder="Nhập / Xuất"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                    </div>

                    <!-- Group 2: Thời gian & Ngày báo cáo -->
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Ngày báo cáo (Ca 6h)</label>
                            <input
                                v-model="editingTicketForm.reportDate"
                                type="date"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Giờ vào (Weigh In)</label>
                            <input
                                v-model="editingTicketForm.weighInTime"
                                type="text"
                                placeholder="HH:mm:ss"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Giờ ra (Weigh Out)</label>
                            <input
                                v-model="editingTicketForm.weighOutTime"
                                type="text"
                                placeholder="HH:mm:ss"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary"
                            />
                        </div>
                    </div>

                    <!-- Group 3: Trọng lượng (Kg) -->
                    <div class="p-3 bg-slate-50 rounded-2xl border border-slate-200/80 flex flex-col gap-2.5">
                        <span class="text-xs font-black uppercase text-slate-500 tracking-wider">
                            Số liệu cân (Đơn vị: Kg)
                        </span>
                        <div class="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <div class="flex flex-col gap-1">
                                <label class="text-slate-600">Tổng trọng (Gross Kg)</label>
                                <input
                                    v-model.number="editingTicketWeightsKg.grossKg"
                                    type="number"
                                    step="1"
                                    @input="onModalGrossOrTareChange"
                                    class="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary text-right"
                                />
                                <span class="text-xs text-slate-400 text-right">{{ formatTons(editingTicketWeightsKg.grossKg / 1000) }} tấn</span>
                            </div>
                            <div class="flex flex-col gap-1">
                                <label class="text-slate-600">Tự trọng xe (Tare Kg)</label>
                                <input
                                    v-model.number="editingTicketWeightsKg.tareKg"
                                    type="number"
                                    step="1"
                                    @input="onModalGrossOrTareChange"
                                    class="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary text-right"
                                />
                                <span class="text-xs text-slate-400 text-right">{{ formatTons(editingTicketWeightsKg.tareKg / 1000) }} tấn</span>
                            </div>
                            <div class="flex flex-col gap-1">
                                <label class="text-slate-600 font-black text-primary">TL Hàng (Net Kg)</label>
                                <input
                                    v-model.number="editingTicketWeightsKg.netKg"
                                    type="number"
                                    step="1"
                                    class="px-3 py-2 bg-primary/5 border border-primary/30 rounded-xl text-xs font-mono font-black text-primary outline-none focus:border-primary text-right"
                                />
                                <span class="text-xs text-primary/70 font-black text-right">{{ formatTons(editingTicketWeightsKg.netKg / 1000) }} tấn</span>
                            </div>
                            <div class="flex flex-col gap-1">
                                <label class="text-slate-600">Cân nhà máy (Kg)</label>
                                <input
                                    v-model.number="editingTicketWeightsKg.factoryKg"
                                    type="number"
                                    step="1"
                                    placeholder="-"
                                    class="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:border-primary text-right"
                                />
                                <span class="text-xs text-slate-400 text-right">{{ editingTicketWeightsKg.factoryKg !== '' ? formatTons(Number(editingTicketWeightsKg.factoryKg) / 1000) + ' tấn' : '-' }}</span>
                            </div>
                        </div>
                    </div>

                    <!-- Group 4: Vận chuyển, kho bãi & Ghi chú -->
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Kho lưu trữ</label>
                            <select
                                v-model="editingTicketForm.warehouseId"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary cursor-pointer"
                            >
                                <option :value="null">Không phân kho (Xá thẳng)</option>
                                <option value="KHO 1">Kho 1</option>
                                <option value="KHO 2">Kho 2</option>
                                <option value="KHO 3">Kho 3</option>
                                <option value="KHO 4">Kho 4</option>
                            </select>
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Nhà xe</label>
                            <input
                                v-model="editingTicketForm.carrierName"
                                type="text"
                                placeholder="Tên nhà xe"
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Nơi nhận / Xuất phát</label>
                            <input
                                v-model="editingTicketForm.sourceOrRemark"
                                type="text"
                                placeholder="Nơi nhận..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-4 gap-3">
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Tên kho (Origin)</label>
                            <input
                                v-model="editingTicketForm.originWarehouseName"
                                type="text"
                                placeholder="VD: GBD..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Khu vực (Area)</label>
                            <input
                                v-model="editingTicketForm.originArea"
                                type="text"
                                placeholder="VD: Bình Định..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Sà lan</label>
                            <input
                                v-model="editingTicketForm.bargeInfo"
                                type="text"
                                placeholder="Tên sà lan..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Tàu</label>
                            <input
                                v-model="editingTicketForm.vesselName"
                                type="text"
                                placeholder="Tên tàu..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary"
                            />
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Loại hàng</label>
                            <input
                                v-model="editingTicketForm.cargoType"
                                type="text"
                                placeholder="VD: Viên nén gỗ, Bụi cầu cảng..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-semibold outline-none focus:border-primary"
                            />
                        </div>
                        <div class="flex flex-col gap-1">
                            <label class="text-slate-600">Ghi chú</label>
                            <input
                                v-model="editingTicketForm.rawNote"
                                type="text"
                                placeholder="Ghi chú thêm về phiếu cân..."
                                class="px-3 py-2 bg-[#f1f5f9] border border-slate-200 rounded-xl text-xs font-semibold outline-none focus:border-primary"
                            />
                        </div>
                    </div>
                </div>

                <!-- Footer Actions -->
                <div class="flex items-center justify-between pt-3 border-t border-slate-100 shrink-0">
                    <button
                        v-if="canWhDeleteTickets"
                        type="button"
                        @click="handleDeleteFromEditModal"
                        class="px-4 py-2 bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold rounded-2xl text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-sm">delete</span>
                        <span>Xóa phiếu này</span>
                    </button>
                    <div v-else></div>
                    <div class="flex gap-2">
                        <button
                            type="button"
                            @click="showEditTicketModal = false"
                            class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-xs hover:bg-primary/5 active:scale-95 transition-all shadow-sm cursor-pointer"
                        >
                            Hủy
                        </button>
                        <button
                            type="button"
                            @click="saveEditTicketModal"
                            class="px-5 py-2 bg-primary text-white font-bold rounded-full text-xs shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all cursor-pointer flex items-center gap-1.5"
                        >
                            <span class="material-symbols-outlined text-sm">save</span>
                            <span>Lưu Phiếu Cân</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Modal Danh Sách Chuyến Khuyết Thông Tin (Nhà xe / Nơi xuất) -->
        <div
            v-if="showExcludedModal"
            class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
        >
            <div
                class="bg-white rounded-[2rem] p-6 max-w-4xl w-full flex flex-col gap-4 shadow-2xl border border-slate-200 max-h-[90vh] overflow-hidden"
            >
                <!-- Modal Header -->
                <div class="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-primary text-2xl">info</span>
                        <div>
                            <h3 class="text-xl font-display font-black text-[#1e293b]">
                                Danh Sách Chuyến Khuyết Thông Tin
                            </h3>
                            <p class="text-xs text-slate-500 font-semibold">
                                Các chuyến dưới đây vẫn được ghi nhận đầy đủ vào báo cáo tồn kho. Cột Nhà xe hoặc Nơi xuất chưa có trong danh mục sẽ được để trống.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        @click="showExcludedModal = false"
                        class="size-10 rounded-full bg-[#f1f5f9] flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                <!-- Summary Bar -->
                <div class="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-2xl px-4 py-2.5 text-xs shrink-0 gap-3">
                    <div class="flex items-center gap-2 font-bold text-slate-800 shrink-0">
                        <span class="material-symbols-outlined text-base text-primary">fact_check</span>
                        <span>Tổng số: <span class="font-mono font-black text-primary text-sm">{{ unstandardizedTickets.length }}</span> chuyến để trống thông tin</span>
                    </div>
                    <div class="flex items-center gap-3">
                        <div class="text-xs text-slate-500 font-semibold hidden md:block">
                            Ghi nhận 100% vào báo cáo • Cột chưa có trong danh mục được để trống
                        </div>
                        <button
                            v-if="canWhExport"
                            type="button"
                            @click="handleExportUnstandardizedExcel"
                            :disabled="exportingExcludedExcel || !unstandardizedTickets.length"
                            class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-40"
                            title="Xuất file Excel danh sách các chuyến khuyết thông tin"
                        >
                            <span class="material-symbols-outlined text-sm" :class="{ 'animate-spin': exportingExcludedExcel }">
                                {{ exportingExcludedExcel ? 'sync' : 'download' }}
                            </span>
                            <span>{{ exportingExcludedExcel ? 'Đang xuất...' : 'Xuất Excel' }}</span>
                        </button>
                    </div>
                </div>

                <!-- Table of Missing Info Tickets -->
                <div class="overflow-y-auto scrollbar-none flex-1 rounded-[24px] border border-primary/5 min-h-0">
                    <table class="w-full text-left border-collapse text-xs whitespace-nowrap">
                        <thead class="bg-slate-50 sticky top-0 z-10 text-xs font-black uppercase text-slate-500 tracking-wider border-b border-slate-200">
                            <tr>
                                <th class="px-3 py-2.5 text-center w-12">STT</th>
                                <th class="px-3 py-2.5">Biển số</th>
                                <th class="px-3 py-2.5">Nhà xe</th>
                                <th class="px-3 py-2.5">Nơi xuất / Tên kho</th>
                                <th class="px-3 py-2.5 text-center">Luồng</th>
                                <th class="px-3 py-2.5 text-center">Kho cảng</th>
                                <th class="px-3 py-2.5 text-center">Ngày cân</th>
                                <th class="px-3 py-2.5 text-right">Lượng hàng (tấn)</th>
                                <th class="px-3 py-2.5">Tình trạng hiển thị</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                            <tr
                                v-for="(t, idx) in unstandardizedTickets"
                                :key="t.id || idx"
                                class="hover:bg-slate-50/80 transition-colors"
                            >
                                <td class="px-3 py-2 text-center text-slate-400 font-mono font-bold">{{ idx + 1 }}</td>
                                <td class="px-3 py-2 font-mono font-black text-primary">{{ t.vehiclePlate }}</td>
                                <td class="px-3 py-2">
                                    <span
                                        v-if="t.carrierName && t.carrierName !== '-' && t.carrierName !== '0' && (!validCarriers.size || validCarriers.has(stripAccents(t.carrierName).toUpperCase().trim()))"
                                        class="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 font-semibold text-xs border border-slate-200"
                                    >
                                        {{ t.carrierName }}
                                    </span>
                                    <span v-else class="text-slate-400 italic text-xs">
                                        (Để trống)
                                    </span>
                                </td>
                                <td class="px-3 py-2">
                                    <span
                                        v-if="t.originWarehouseName && t.originWarehouseName !== '-' && (!validWarehouses.size || validWarehouses.has(stripAccents(t.originWarehouseName).toUpperCase().trim()))"
                                        class="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 font-semibold text-xs border border-slate-200"
                                    >
                                        {{ t.originWarehouseName }}
                                    </span>
                                    <span v-else class="text-slate-400 italic text-xs">
                                        (Để trống)
                                    </span>
                                </td>
                                <td class="px-3 py-2 text-center font-bold text-slate-600">
                                    <span
                                        :class="[
                                            'px-2 py-0.5 rounded-lg text-xs font-black',
                                            t.flowType === 'IMPORT' ? 'bg-teal-50 text-teal-700' :
                                            t.flowType === 'EXPORT' ? 'bg-rose-50 text-rose-600' :
                                            'bg-primary/10 text-primary'
                                        ]"
                                    >
                                        {{ t.flowType }}
                                    </span>
                                </td>
                                <td class="px-3 py-2 text-center font-bold text-slate-700">{{ t.warehouseId || '--' }}</td>
                                <td class="px-3 py-2 text-center font-mono text-slate-600">{{ formatIsoToDmy(t.reportDate) }}</td>
                                <td class="px-3 py-2 text-right font-mono font-black text-slate-800">
                                    {{ t.netWeight ? Number(t.netWeight).toFixed(3) : '--' }}
                                </td>
                                <td class="px-3 py-2 font-medium text-xs text-slate-600">
                                    <span class="inline-flex items-center gap-1">
                                        <span class="size-1.5 rounded-full bg-rose-500"></span>
                                        <span>Ghi nhận báo cáo (cột khuyết để trống)</span>
                                    </span>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>

                <!-- Footer Actions -->
                <div class="flex items-center justify-between pt-3 border-t border-slate-100 shrink-0">
                    <div class="flex items-center gap-2">
                        <button
                            v-if="canWhExport"
                            type="button"
                            @click="handleExportUnstandardizedExcel"
                            :disabled="exportingExcludedExcel || !unstandardizedTickets.length"
                            class="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-2xl text-xs transition-all flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-40"
                        >
                            <span class="material-symbols-outlined text-sm" :class="{ 'animate-spin': exportingExcludedExcel }">
                                {{ exportingExcludedExcel ? 'sync' : 'download' }}
                            </span>
                            <span>{{ exportingExcludedExcel ? 'Đang xuất Excel...' : 'Xuất Excel danh sách' }}</span>
                        </button>
                        <button
                            v-if="canWhConfig"
                            type="button"
                            @click="handleRestandardizeData"
                            :disabled="restandardizing"
                            class="px-4 py-2 bg-primary/10 hover:bg-primary/20 text-primary font-bold rounded-2xl text-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                        >
                            <span class="material-symbols-outlined text-sm" :class="{ 'animate-spin': restandardizing }">
                                {{ restandardizing ? 'sync' : 'auto_fix_high' }}
                            </span>
                            <span>{{ restandardizing ? 'Đang chuẩn hóa lại...' : 'Chuẩn hóa lại ngay' }}</span>
                        </button>
                    </div>
                    <button
                        type="button"
                        @click="showExcludedModal = false"
                        class="px-5 py-2 bg-primary text-white font-bold rounded-full text-xs shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all cursor-pointer"
                    >
                        Đóng
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>
