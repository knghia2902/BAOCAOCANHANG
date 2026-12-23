<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import { useToast } from '@/composables/useToast';
import { dbContext } from '@/services/storage/DBContext';
import { supabase } from '@/supabase';
import { authStore, hasDetailPermission } from '@/stores/auth';
import { LogService } from '@/services/storage/LogService';
import { AllocatorService } from '@/services/excel/AllocatorService';
import { VehicleService } from '@/services/excel/VehicleService';
import { SettingsService } from '@/services/storage/SettingsService';
import { WeighbridgeService, isSameScaleTicket, deduplicateBargeTrucks } from '@/services/excel/WeighbridgeService';
import {
    WarehouseInventoryService,
    classifyWeighbridgeRow,
    parseWeighbridgeFile,
    normalizeWeightToKg,
    parseToIsoDate,
    parseToTimeStr,
    formatIsoToDmy,
    isBachKhoaTicket,
    type RawWeighbridgeRow
} from '@/services/excel/WarehouseInventoryService';
import {
    EastwoodContainerService,
    classifyEastwoodContainerRow,
    detectEastwoodContainerFlow,
    findUnknownContainerEvents,
    applyContainerNumberFixes,
    type UnknownContainerReviewItem
} from '@/services/excel/EastwoodContainerService';
import type { WarehouseId, WarehouseInventoryTicket, EastwoodContainerEvent } from '@/types/excel';
import WeighbridgeOtherManager from '@/components/tools/WeighbridgeOtherManager.vue';
import UnknownContainerReviewModal from '@/components/tools/UnknownContainerReviewModal.vue';

const emit = defineEmits<{
    (e: 'view-inventory'): void;
    (e: 'view-shipment'): void;
    (e: 'view-deheus'): void;
}>();

const { addToast } = useToast();

interface CSVRecord {
    id?: string;
    ticketNo: string;
    sourceTicketNo?: string;
    plateNumber: string;
    customer: string;
    weight1: number;
    weight2: number;
    weightNet: number; // in kg
    dateInStr: string;
    timeInStr: string;
    dateOutStr: string;
    timeOutStr: string;
    date1Obj?: string | Date | null;
    date2Obj?: string | Date | null;
    direction: string; // Xuat/Nhap
    cargoType: string;
    bargeName: string;
    driverName: string;
    notes: string;
    orderNo?: string;
    fileSource?: 'FILE_1' | 'FILE_2' | 'MANUAL';
}

interface SplitTrip {
    id?: number;
    stt: number;
    timeStr: string;
    plateNumber: string;
    tttp: number;
    limit: number;
    ticketNo: string;
    sourceTicketNo?: string;
    cargoType: string;
    weightTons: number;
    notes: string;
    driverName?: string;
    customer: string;
    weight1: number;
    weight2: number;
    weightNet: number;
    direction: string;
    bargeName: string;
    date1Obj: Date;
    date2Obj: Date;
    orderNo?: string;
    fileSource?: 'FILE_1' | 'FILE_2' | 'MANUAL' | '';
}

// Main view tabs (như trước đây: 1. Phiếu cân | 2. Sổ theo dõi | 3. Cân Kho & Container)
const activeMainTab = ref<'source' | 'history' | 'other_tickets'>('history');
const sourceQuickFilter = ref<'all' | 'has_order' | 'file1' | 'file2'>('all');
// Sổ theo dõi tách theo 2 đầu cân: Đầu cân 1 (File 1 - Nhập) | Đầu cân 2 (File 2 - Xuất) | Tất cả
const historyScaleFilter = ref<'all' | 'FILE_1' | 'FILE_2'>('all');
// Menu 3 chấm dọc cho các tác vụ phụ ở Tab 1 (Phiếu cân)
const showSourceActionsMenu = ref(false);
// Bộ lọc ngày Sổ theo dõi & Modal lọc ngày trước khi Xuất file
const historyFromDate = ref('');
const historyToDate = ref('');
const showHistoryExportDialog = ref(false);
const exportScaleFilter = ref<'all' | 'FILE_1' | 'FILE_2'>('all');
const exportFromDate = ref('');
const exportToDate = ref('');

// File inputs & loading states
const file1InputRef = ref<HTMLInputElement | null>(null);
const file2InputRef = ref<HTMLInputElement | null>(null);
const multiFileInputRef = ref<HTMLInputElement | null>(null);

const file1Name = ref('');
const file2Name = ref('');
const file1Stats = ref({ total: 0, orderCount: 0, whImportCount: 0, netKg: 0 });
const file2Stats = ref({ total: 0, orderCount: 0, whExportCount: 0, whDirectCount: 0, netKg: 0 });

const loadingFile1 = ref(false);
const loadingFile2 = ref(false);
const loadingMulti = ref(false);
const isSavingToHistory = ref(false);
const compiling = ref(false);
const isInitLoading = ref(false);
const syncStatus = ref<'synced' | 'saving' | 'error'>('synced');

// Core data states (allocator_tickets & allocator_history_trips)
const csvRecords = ref<CSVRecord[]>([]);
const existingTrips = ref<SplitTrip[]>([]);
const vehiclesList = ref<{ plateNumber: string; moocNumber: string }[]>([]);

// Pagination & search & sort
const itemsPerPage = ref(20);
const sourceCurrentPage = ref(1);
const sourceSearchQuery = ref('');
const sourceSortKey = ref<string>('');
const sourceSortDesc = ref<boolean>(false);

const historyCurrentPage = ref(1);
const historySearchQuery = ref('');
const historySortKey = ref<string>('');
const historySortDesc = ref<boolean>(false);

watch(itemsPerPage, () => {
    sourceCurrentPage.value = 1;
    historyCurrentPage.value = 1;
});

watch([sourceSearchQuery, sourceQuickFilter], () => {
    sourceCurrentPage.value = 1;
});

watch(historySearchQuery, () => {
    historyCurrentPage.value = 1;
});

// BroadcastChannel sync (chuẩn CargoAllocator.vue & WeighbridgePrinter.vue)
const syncChannel = new BroadcastChannel('allocator_sync_channel');
let isSyncingFromChannel = false;

syncChannel.onmessage = async (event) => {
    try {
        isSyncingFromChannel = true;
        if (event.data.type === 'tickets') {
            const saved = await dbContext.get<CSVRecord[]>('allocator_tickets');
            if (saved && Array.isArray(saved)) {
                if (JSON.stringify(csvRecords.value) !== JSON.stringify(saved)) {
                    csvRecords.value = saved;
                }
            }
        } else if (event.data.type === 'history') {
            const savedHistory = await dbContext.get<SplitTrip[]>('allocator_history_trips');
            if (savedHistory && Array.isArray(savedHistory)) {
                if (JSON.stringify(existingTrips.value) !== JSON.stringify(savedHistory)) {
                    existingTrips.value = savedHistory;
                }
            }
        } else if (event.data.type === 'vehicles') {
            const savedVehicles = await dbContext.get<any[]>('allocator_vehicles');
            if (savedVehicles && Array.isArray(savedVehicles)) {
                vehiclesList.value = savedVehicles;
            }
        } else if (event.data.type === 'sync_response') {
            addToast(event.data.message, event.data.status || 'success');
        }
    } catch (e) {
        console.error('Lỗi đồng bộ kênh allocator_sync_channel:', e);
    } finally {
        await nextTick();
        isSyncingFromChannel = false;
    }
};

onUnmounted(() => {
    try {
        syncChannel.close();
    } catch (_) {}
});

// Unknown Container inline-fix modal state
const showUnknownContModal = ref(false);
const unknownContItems = ref<UnknownContainerReviewItem[]>([]);
let unknownContResolver: ((editedMap: Record<number, string> | null) => void) | null = null;

function promptUnknownContainers(items: UnknownContainerReviewItem[]): Promise<Record<number, string> | null> {
    return new Promise((resolve) => {
        unknownContItems.value = items;
        showUnknownContModal.value = true;
        unknownContResolver = resolve;
    });
}

function handleUnknownContConfirm(editedMap: Record<number, string>) {
    showUnknownContModal.value = false;
    if (unknownContResolver) {
        unknownContResolver(editedMap);
        unknownContResolver = null;
    }
}

function handleUnknownContCancel() {
    showUnknownContModal.value = false;
    if (unknownContResolver) {
        unknownContResolver(null);
        unknownContResolver = null;
    }
}

// Confirm dialog state
interface ConfirmDialogState {
    show: boolean;
    title: string;
    message: string;
    type: 'warning' | 'danger' | 'info' | 'success';
    okText?: string;
    cancelText?: string;
    onOk?: () => void;
    onCancel?: () => void;
}

const confirmDialog = ref<ConfirmDialogState>({
    show: false,
    title: '',
    message: '',
    type: 'info'
});

function showConfirm(options: Omit<ConfirmDialogState, 'show'>) {
    return new Promise<boolean>((resolve) => {
        confirmDialog.value = {
            show: true,
            title: options.title,
            message: options.message,
            type: options.type,
            okText: options.okText || 'Xác nhận',
            cancelText: options.cancelText || 'Hủy',
            onOk: () => {
                confirmDialog.value.show = false;
                resolve(true);
            },
            onCancel: () => {
                confirmDialog.value.show = false;
                resolve(false);
            }
        };
    });
}

// Helpers for plate & date formatting (giữ nguyên như CargoAllocator.vue)
function normalizePlate(plate: string | null | undefined): string {
    if (!plate) return '';
    return String(plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// Precomputed O(1) lookup map from normalized plate to preferred vehicle record
const vehiclesByPlateMap = computed(() => {
    const map = new Map<string, any>();
    for (const v of vehiclesList.value) {
        const key = normalizePlate(v.plateNumber);
        if (!key) continue;
        const existing = map.get(key);
        if (!existing || (!existing.moocNumber?.trim() && v.moocNumber?.trim())) {
            map.set(key, v);
        }
    }
    return map;
});

function formatPlate(plate: string | null | undefined): string {
    if (!plate) return '';
    const clean = String(plate).trim().toUpperCase().replace(/\s+/g, '');
    let mainPlate = clean;
    let existingMooc = '';
    if (clean.includes('/')) {
        const parts = clean.split('/');
        mainPlate = parts[0] || '';
        existingMooc = parts[1] || '';
    }

    let formattedMain = mainPlate;
    if (!mainPlate.includes('-')) {
        const match = mainPlate.match(/^([0-9]{2}[A-Z]{1,2})([0-9]+)$/);
        if (match) {
            formattedMain = match[1] + '-' + match[2];
        }
    }

    const normalized = normalizePlate(mainPlate);
    const vehicle = vehiclesByPlateMap.value.get(normalized);
    const targetMooc = vehicle && vehicle.moocNumber ? vehicle.moocNumber : existingMooc;

    if (targetMooc) {
        const cleanMooc = targetMooc.trim().toUpperCase().replace(/\s+/g, '');
        let formattedMooc = cleanMooc;
        if (!cleanMooc.includes('-')) {
            const match = cleanMooc.match(/^([0-9]{2}[A-Z]{1,2})([0-9]+)$/);
            if (match) {
                formattedMooc = match[1] + '-' + match[2];
            }
        }
        return `${formattedMain}/${formattedMooc}`;
    }

    return formattedMain;
}

function parseDateTime(dateStr: string, timeStr: string): Date {
    try {
        if (!dateStr) return new Date();
        if (dateStr.includes(' ') && !timeStr) {
            const parts = dateStr.split(' ');
            dateStr = parts[0] || '';
            timeStr = parts[1] || '';
        }
        const normalizedDate = dateStr.replace(/-/g, '/');
        const dParts = normalizedDate.split('/');
        let day = 1;
        let month = 0;
        let year = new Date().getFullYear();

        if (dParts.length >= 3) {
            const p0 = dParts[0] || '';
            const p1 = dParts[1] || '';
            const p2 = dParts[2] || '';
            if (p0.length === 4) {
                year = parseInt(p0, 10);
                month = parseInt(p1 || '1', 10) - 1;
                day = parseInt(p2 || '1', 10);
            } else {
                day = parseInt(p0 || '1', 10);
                month = parseInt(p1 || '1', 10) - 1;
                year = parseInt(p2 || '0', 10);
                if (year < 100) year += 2000;
            }
        }

        let hour = 0;
        let minute = 0;
        let second = 0;
        if (timeStr) {
            const tParts = timeStr.split(':');
            hour = parseInt(tParts[0] || '0', 10);
            minute = parseInt(tParts[1] || '0', 10);
            second = parseInt(tParts[2] || '0', 10);
        }
        const d = new Date(year, month, day, hour, minute, second);
        return isNaN(d.getTime()) ? new Date() : d;
    } catch (_) {
        return new Date();
    }
}

function ensureDate(d: any): Date {
    if (d instanceof Date) return d;
    if (!d) return new Date();
    const parsed = new Date(d);
    return isNaN(parsed.getTime()) ? new Date() : parsed;
}

function toLocalISOString(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
}

function formatExcelDateTimeCombined(date: any): string {
    const d = ensureDate(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hh}:${mm}`;
}

// Convert RawWeighbridgeRow to CSVRecord
function convertRawRowToCSVRecord(r: RawWeighbridgeRow, sourceTag: 'FILE_1' | 'FILE_2'): CSVRecord | null {
    const ticketNo = String(r.soPhieu || '').trim();
    const plateNumber = String(r.soXe || '').trim();
    if (!plateNumber) return null;

    const resolvedSource: 'FILE_1' | 'FILE_2' =
        AllocatorService.detectScaleHeadFromTicketNo(ticketNo) || sourceTag;

    const weight1 = normalizeWeightToKg(r.kl1);
    const weight2 = normalizeWeightToKg(r.kl2);
    let weightNet = normalizeWeightToKg(r.klHang);
    if (weightNet <= 0 && weight1 > 0 && weight2 > 0) {
        weightNet = Math.abs(weight1 - weight2);
    }
    if (weightNet <= 0) return null;

    const dInIso = parseToIsoDate(r.ngay1 || r.ngay2);
    const dOutIso = parseToIsoDate(r.ngay2 || r.ngay1);
    const dateInStr = formatIsoToDmy(dInIso) || String(r.ngay1 || '').trim();
    const dateOutStr = formatIsoToDmy(dOutIso) || String(r.ngay2 || '').trim();
    const timeInStr = parseToTimeStr(r.gio1) || String(r.gio1 || '').trim();
    const timeOutStr = parseToTimeStr(r.gio2) || String(r.gio2 || '').trim();

    return {
        id: `ticket_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        ticketNo,
        sourceTicketNo: ticketNo,
        plateNumber,
        customer: String(r.khachHang || '').trim(),
        weight1,
        weight2,
        weightNet,
        dateInStr,
        timeInStr,
        dateOutStr,
        timeOutStr,
        date1Obj: dInIso ? `${dInIso}T${timeInStr || '00:00:00'}` : null,
        date2Obj: dOutIso ? `${dOutIso}T${timeOutStr || '00:00:00'}` : null,
        direction: String(r.xuatNhap || (resolvedSource === 'FILE_1' ? 'Nhap' : 'Xuat')).trim(),
        cargoType: String(r.loaiHang || '').trim(),
        bargeName: String(r.loaiSalan || '').trim(),
        driverName: String(r.taiXe || '').trim(),
        notes: String(r.ghiChu || '').trim(),
        orderNo: String(r.maLenh || '').trim(),
        fileSource: resolvedSource
    };
}

// Check duplicates in Sổ theo dõi (existingTrips)
function getHistoryDuplicates(records: CSVRecord[]): { dupRecords: CSVRecord[]; description: string } {
    const dupRecords: CSVRecord[] = [];
    records.forEach(rec => {
        const isDup = existingTrips.value.some(et => isSameScaleTicket(rec, et));
        if (isDup) dupRecords.push(rec);
    });

    const desc = dupRecords
        .slice(0, 15)
        .map(r =>
            r.ticketNo
                ? `- Phiếu ${r.ticketNo} (${formatPlate(r.plateNumber)} - Lệnh: ${r.orderNo || '-'})`
                : `- Xe ${formatPlate(r.plateNumber)} (${r.weightNet.toLocaleString()} kg)`
        )
        .join('\n');
    return { dupRecords, description: dupRecords.length > 15 ? `${desc}\n... và ${dupRecords.length - 15} phiếu khác` : desc };
}

// Merge tickets into csvRecords (dedup by ticketNo / physical scale signature)
function mergeTickets(newRecords: CSVRecord[]): { added: number; updated: number; skipped: number } {
    const { uniqueTrucks: currentList } = deduplicateBargeTrucks([...csvRecords.value]);
    let added = 0;
    let updated = 0;
    let skipped = 0;

    newRecords.forEach(rec => {
        const matchIdx = currentList.findIndex(x => isSameScaleTicket(x, rec));
        const id = rec.id || 'ticket_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
        const mergedRec: CSVRecord = { ...rec, id };

        if (matchIdx !== -1) {
            const existing = currentList[matchIdx]!;
            const preservedId = existing.id || id;
            const nextRec: CSVRecord = {
                ...existing,
                ...rec,
                id: preservedId,
                ticketNo: rec.ticketNo || existing.ticketNo || '',
                orderNo: rec.orderNo || existing.orderNo || '',
                fileSource: rec.fileSource || existing.fileSource
            };
            if (
                existing.ticketNo === nextRec.ticketNo &&
                existing.plateNumber === nextRec.plateNumber &&
                existing.weightNet === nextRec.weightNet &&
                (existing.orderNo || '') === (nextRec.orderNo || '') &&
                (existing.notes || '') === (nextRec.notes || '')
            ) {
                skipped++;
            } else {
                currentList[matchIdx] = nextRec;
                updated++;
            }
        } else {
            currentList.push(mergedRec);
            added++;
        }
    });

    csvRecords.value = currentList;
    return { added, updated, skipped };
}

// Save & Load allocator_tickets from Supabase & IndexedDB
let saveSupabaseTimer: any = null;
let isSavingSupabase = false;

async function doExecuteSaveTicketsToSupabase() {
    syncStatus.value = 'saving';
    try {
        const cleanTickets = (csvRecords.value || []).map(r => ({
            id: r.id,
            ticketNo: r.ticketNo,
            sourceTicketNo: r.sourceTicketNo || r.ticketNo || '',
            plateNumber: r.plateNumber,
            customer: r.customer || '',
            weight1: r.weight1,
            weight2: r.weight2,
            weightNet: r.weightNet,
            dateInStr: r.dateInStr || '',
            timeInStr: r.timeInStr || '',
            dateOutStr: r.dateOutStr || '',
            timeOutStr: r.timeOutStr || '',
            date1Obj: r.date1Obj || (r.dateInStr ? toLocalISOString(parseDateTime(r.dateInStr, r.timeInStr)) : null),
            date2Obj: r.date2Obj || (r.dateOutStr ? toLocalISOString(parseDateTime(r.dateOutStr, r.timeOutStr)) : null),
            direction: r.direction || '',
            cargoType: r.cargoType || '',
            bargeName: r.bargeName || '',
            driverName: r.driverName || '',
            notes: r.notes || '',
            orderNo: r.orderNo || '',
            fileSource: r.fileSource || ''
        }));

        const ok = await SettingsService.updateSettings({
            allocator_tickets: cleanTickets,
            allocator_generated_trips: undefined
        });
        if (!ok) throw new Error('Failed to update settings via SettingsService');
        syncStatus.value = 'synced';
    } catch (e) {
        console.error('Lỗi khi lưu dữ liệu lên Supabase:', e);
        syncStatus.value = 'error';
    }
}

function saveTicketsToSupabase(): Promise<void> {
    return new Promise((resolve) => {
        if (saveSupabaseTimer) clearTimeout(saveSupabaseTimer);
        saveSupabaseTimer = setTimeout(async () => {
            if (isSavingSupabase) {
                saveSupabaseTimer = setTimeout(() => {
                    saveTicketsToSupabase().then(resolve);
                }, 300);
                return;
            }
            isSavingSupabase = true;
            try {
                await doExecuteSaveTicketsToSupabase();
            } finally {
                isSavingSupabase = false;
                resolve();
            }
        }, 150);
    });
}

let importerCsvRecordsIdbTimer: ReturnType<typeof setTimeout> | null = null;
let importerExistingTripsIdbTimer: ReturnType<typeof setTimeout> | null = null;

// Auto-save watch on csvRecords & existingTrips (debounced 300ms)
watch(
    csvRecords,
    (newVal) => {
        if (isSyncingFromChannel || isInitLoading.value) return;
        if (importerCsvRecordsIdbTimer) clearTimeout(importerCsvRecordsIdbTimer);
        importerCsvRecordsIdbTimer = setTimeout(async () => {
            try {
                await dbContext.set('allocator_tickets', newVal);
                syncChannel.postMessage({ type: 'tickets' });
            } catch (e) {
                console.error('Lỗi khi lưu allocator_tickets vào IndexedDB:', e);
            }
        }, 300);
    },
    { deep: true }
);

watch(
    existingTrips,
    (newVal) => {
        if (isSyncingFromChannel || isInitLoading.value) return;
        if (importerExistingTripsIdbTimer) clearTimeout(importerExistingTripsIdbTimer);
        importerExistingTripsIdbTimer = setTimeout(async () => {
            try {
                await dbContext.set('allocator_history_trips', newVal);
                syncChannel.postMessage({ type: 'history' });
            } catch (e) {
                console.error('Lỗi khi lưu allocator_history_trips vào IndexedDB:', e);
            }
        }, 300);
    },
    { deep: true }
);

async function loadInitialData() {
    isInitLoading.value = true;
    try {
        // 1. Load local cache immediately
        const [localTickets, localHistory, localVehicles] = await Promise.all([
            dbContext.get<CSVRecord[]>('allocator_tickets'),
            dbContext.get<SplitTrip[]>('allocator_history_trips'),
            dbContext.get<any[]>('allocator_vehicles')
        ]);
        if (localTickets && Array.isArray(localTickets)) csvRecords.value = localTickets;
        if (localHistory && Array.isArray(localHistory)) existingTrips.value = localHistory;
        if (localVehicles && Array.isArray(localVehicles)) vehiclesList.value = localVehicles;

        // 2. Sync from Supabase in parallel
        const [settingsRes, tripsRes, vehiclesRes] = await Promise.allSettled([
            SettingsService.getSettings(),
            AllocatorService.getAllTrips(),
            VehicleService.getVehicles()
        ]);

        if (settingsRes.status === 'fulfilled' && settingsRes.value) {
            isSyncingFromChannel = true;
            const remoteTickets = settingsRes.value.allocator_tickets;
            if (Array.isArray(remoteTickets)) {
                const { uniqueTrucks: dedupedRemote } = deduplicateBargeTrucks(remoteTickets as CSVRecord[]);
                csvRecords.value = dedupedRemote;
                await dbContext.set('allocator_tickets', dedupedRemote);
            }
        }

        if (tripsRes.status === 'fulfilled' && tripsRes.value && tripsRes.value.length > 0) {
            existingTrips.value = tripsRes.value as SplitTrip[];
            await dbContext.set('allocator_history_trips', tripsRes.value);
        }

        if (vehiclesRes.status === 'fulfilled' && vehiclesRes.value && vehiclesRes.value.length > 0) {
            vehiclesList.value = vehiclesRes.value;
            await dbContext.set('allocator_vehicles', vehiclesRes.value);
        }

        syncStatus.value = 'synced';
    } catch (e) {
        console.warn('Lỗi tải dữ liệu ban đầu:', e);
    } finally {
        await nextTick();
        isSyncingFromChannel = false;
        isInitLoading.value = false;
    }
}

onMounted(() => {
    loadInitialData();
});

/**
 * CORE PIPELINE: Xử lý nạp File 1 hoặc File 2
 * - File 1: Nhập hàng vào kho & Nhập thẳng (từ sà lan tại Cảng về nhà máy)
 * - File 2: Xuất hàng từ kho xuống sà lan tại Cảng, và từ nhà máy xuống sà lan tại Cảng
 * - Các xe có cột "Ma lenh" sẽ dùng để làm Báo cáo lô hàng (nạp vào allocator_tickets & đồng bộ sà lan theo Mã lệnh)
 * - Các xe thuộc Kho 1..4 (IMPORT / EXPORT / DIRECT) tự động cập nhật Báo cáo tồn kho 4 kho (WarehouseInventoryService)
 */
async function processWeighbridgeUpload(files: FileList | File[], sourceRole: 'FILE_1' | 'FILE_2' | 'AUTO') {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'create')) {
        addToast('Bạn không có quyền nhập file phiếu cân!', 'error');
        if (file1InputRef.value) file1InputRef.value.value = '';
        if (file2InputRef.value) file2InputRef.value.value = '';
        if (multiFileInputRef.value) multiFileInputRef.value.value = '';
        return;
    }
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return;

    const isFile1 = sourceRole === 'FILE_1';
    const isFile2 = sourceRole === 'FILE_2';
    if (isFile1) loadingFile1.value = true;
    else if (isFile2) loadingFile2.value = true;
    else loadingMulti.value = true;

    try {
        const [vehicleMap, configs, vessels] = await Promise.all([
            WarehouseInventoryService.getVehicles(),
            WarehouseInventoryService.getConfigs(),
            WeighbridgeService.getVessels().catch(() => [] as any[])
        ]);

        const allRawRows: { row: RawWeighbridgeRow; tag: 'FILE_1' | 'FILE_2' }[] = [];

        for (const f of fileArr) {
            const rows = await parseWeighbridgeFile(f);
            const nameLower = f.name.toLowerCase();
            let resolvedTag: 'FILE_1' | 'FILE_2' = 'FILE_1';
            if (sourceRole === 'FILE_1') {
                resolvedTag = 'FILE_1';
                file1Name.value = f.name;
            } else if (sourceRole === 'FILE_2') {
                resolvedTag = 'FILE_2';
                file2Name.value = f.name;
            } else {
                const isCc2 = nameLower.includes('cc2') || nameLower.includes('cc 2') || nameLower.includes('xuat');
                resolvedTag = isCc2 ? 'FILE_2' : 'FILE_1';
                if (resolvedTag === 'FILE_1') file1Name.value = f.name;
                else file2Name.value = f.name;
            }

            rows.forEach(r => {
                const rowTag = AllocatorService.detectScaleHeadFromTicketNo(r.soPhieu) || resolvedTag;
                allRawRows.push({ row: r, tag: rowTag });
            });
        }

        if (allRawRows.length === 0) {
            addToast('Không tìm thấy dòng phiếu cân hợp lệ nào trong tệp đã chọn!', 'error');
            return;
        }

        // 1. Phân loại vào Báo cáo Tồn kho 4 Kho (IMPORT / EXPORT / DIRECT) & Container Eastwood (HẠ / LOAD / TRẢ CONT)
        const classifiedWhTickets: WarehouseInventoryTicket[] = [];
        const eastwoodContainerEvents: EastwoodContainerEvent[] = [];
        const updatedWhSet = new Set<WarehouseId>();
        let impCount = 0;
        let expCount = 0;
        let dirCount = 0;
        let contHaCount = 0;
        let contLoadCount = 0;
        let contTraCount = 0;

        for (const item of allRawRows) {
            const raw = { ...item.row };
            // Nếu người dùng nạp qua ô File 1 hoặc File 2 mà cột Xuat/Nhap bị trống, gán mặc định theo luồng file
            if (!String(raw.xuatNhap || '').trim()) {
                raw.xuatNhap = item.tag === 'FILE_1' ? 'Nhap' : 'Xuat';
            }

            // 1a. Kiểm tra luồng Container riêng của Eastwood (bao gồm cả phiếu LẤY CONT RỖNG có KL = 0)
            const ewEvents = classifyEastwoodContainerRow(raw, vessels);
            if (ewEvents.length > 0) {
                eastwoodContainerEvents.push(...ewEvents);
                ewEvents.forEach(ev => {
                    if (ev.flowType === 'HA_CONT') contHaCount++;
                    else if (ev.flowType === 'LOAD_CONT') contLoadCount++;
                    else if (ev.flowType === 'TRA_CONT') contTraCount++;
                });
            }

            const whTicket = classifyWeighbridgeRow(raw, vehicleMap, vessels);
            if (whTicket) {
                classifiedWhTickets.push(whTicket);
                if (whTicket.flowType === 'IMPORT') impCount++;
                else if (whTicket.flowType === 'EXPORT') expCount++;
                else if (whTicket.flowType === 'DIRECT') dirCount++;

                if (whTicket.warehouseId) {
                    updatedWhSet.add(whTicket.warehouseId);
                    if (whTicket.warehouseId === 'KHO 4') {
                        if (isBachKhoaTicket(whTicket)) {
                            if (configs['KHO 4 - BK']) {
                                configs['KHO 4 - BK'].currentCustomer = whTicket.customerName || 'BÁCH KHOA';
                            }
                        } else if (whTicket.customerName && configs['KHO 4']) {
                            configs['KHO 4'].currentCustomer = whTicket.customerName;
                        }
                    } else if (whTicket.customerName && configs[whTicket.warehouseId]) {
                        configs[whTicket.warehouseId]!.currentCustomer = whTicket.customerName;
                    }
                }
            }
        }

        let whDupCount = 0;
        if (classifiedWhTickets.length > 0) {
            const whStats = await WarehouseInventoryService.saveTicketsBulkWithStats(classifiedWhTickets, {
                preserveExistingFields: true
            });
            whDupCount = whStats.duplicateCount;
            for (const whId of updatedWhSet) {
                if (configs[whId]) {
                    await WarehouseInventoryService.saveConfig(configs[whId]!);
                }
            }
            if (updatedWhSet.has('KHO 4') && configs['KHO 4 - BK']) {
                await WarehouseInventoryService.saveConfig(configs['KHO 4 - BK']);
            }
            syncChannel.postMessage({ type: 'warehouse_inventory_updated' });
        }

        let finalEastwoodEvents = eastwoodContainerEvents;
        const containerFixReplacements: Array<{ soPhieu: string; from: string; to: string }> = [];
        if (eastwoodContainerEvents.length > 0) {
            const existingContEvents = await EastwoodContainerService.getEvents();
            const unknownItems = findUnknownContainerEvents(eastwoodContainerEvents, existingContEvents);
            if (unknownItems.length > 0) {
                const editedMap = await promptUnknownContainers(unknownItems);
                if (editedMap !== null) {
                    for (const item of unknownItems) {
                        const nextCont = editedMap[item.eventIndex];
                        if (nextCont && nextCont !== item.originalContainerNo) {
                            containerFixReplacements.push({
                                soPhieu: item.soPhieu,
                                from: item.originalContainerNo,
                                to: nextCont
                            });
                        }
                    }
                    finalEastwoodEvents = applyContainerNumberFixes(eastwoodContainerEvents, editedMap);
                } else {
                    const unknownIdxSet = new Set(unknownItems.map(u => u.eventIndex));
                    finalEastwoodEvents = eastwoodContainerEvents.filter((_, idx) => !unknownIdxSet.has(idx));
                }
            }
            contHaCount = finalEastwoodEvents.filter(e => e.flowType === 'HA_CONT').length;
            contLoadCount = finalEastwoodEvents.filter(e => e.flowType === 'LOAD_CONT').length;
            contTraCount = finalEastwoodEvents.filter(e => e.flowType === 'TRA_CONT').length;

            if (finalEastwoodEvents.length > 0) {
                await EastwoodContainerService.saveEventsBulk(finalEastwoodEvents);
                syncChannel.postMessage({ type: 'eastwood_containers_updated' });
            }
        }

        // Apply any inline container number fixes back to raw rows so Tab 1 notes stay in sync
        if (containerFixReplacements.length > 0) {
            for (const rep of containerFixReplacements) {
                for (const item of allRawRows) {
                    if (
                        String(item.row.soPhieu || '').trim() === rep.soPhieu &&
                        item.row.ghiChu
                    ) {
                        item.row.ghiChu = String(item.row.ghiChu).replace(new RegExp(rep.from, 'gi'), rep.to);
                    }
                }
            }
        }

        // 2. Chuyển đổi các dòng sang CSVRecord cho Bảng Phiếu Cân & Báo cáo lô hàng
        // Quy tắc của người dùng:
        // - Các xe có cột "Ma lenh" (Mã lệnh) từ cả File 1 (nhập kho & nhập thẳng từ sà lan tại Cảng về nhà máy)
        //   và File 2 (xuất từ kho xuống sà lan tại Cảng & từ nhà máy xuống sà lan tại Cảng) dùng để làm Báo cáo lô hàng.
        // - Đồng thời hiển thị đầy đủ trên bảng Phiếu cân (như trước đây) để tra cứu, kiểm tra và lưu Sổ theo dõi.
        const convertedRecords: CSVRecord[] = [];
        let orderNoCount = 0;
        let autoFilledOrderCount = 0;
        let totalNetKg = 0;

        for (const item of allRawRows) {
            // Bỏ qua phiếu LẤY CONT RỖNG (kể cả khi lệch cân nhỏ vài chục kg) khỏi bảng Phiếu cân hàng
            if (detectEastwoodContainerFlow(item.row) === 'TRA_CONT') continue;
            const rec = convertRawRowToCSVRecord(item.row, item.tag);
            if (!rec) continue;
            if ((!rec.orderNo || !rec.orderNo.trim()) && rec.bargeName) {
                const inferredOrderNo = AllocatorService.resolveOrderNoFromActiveBarges(rec.bargeName, vessels);
                if (inferredOrderNo) {
                    rec.orderNo = inferredOrderNo;
                    autoFilledOrderCount++;
                }
            }
            convertedRecords.push(rec);
            totalNetKg += rec.weightNet || 0;
            if (rec.orderNo && rec.orderNo.trim() !== '') {
                orderNoCount++;
            }
        }

        if (sourceRole === 'FILE_1') {
            file1Stats.value = {
                total: convertedRecords.length,
                orderCount: orderNoCount,
                whImportCount: impCount,
                netKg: totalNetKg
            };
        } else if (sourceRole === 'FILE_2') {
            file2Stats.value = {
                total: convertedRecords.length,
                orderCount: orderNoCount,
                whExportCount: expCount,
                whDirectCount: dirCount,
                netKg: totalNetKg
            };
        }

        // Kiểm tra trùng với Sổ Theo Dõi (như CargoAllocator.vue trước đây)
        let finalRecordsToMerge = convertedRecords;
        const { dupRecords, description } = getHistoryDuplicates(convertedRecords);
        if (dupRecords.length > 0) {
            const skipDups = await showConfirm({
                title: 'Phát hiện phiếu cân trùng trong Sổ Theo Dõi',
                message: `Phát hiện ${dupRecords.length} phiếu cân trong tệp vừa chọn đã tồn tại trong Sổ Theo Dõi:\n\n${description}\n\n- Nhấn "Bỏ qua trùng": Chỉ nạp các xe mới vào bảng Phiếu cân.\n- Nhấn "Nhập tất cả": Nạp toàn bộ các dòng trong tệp.`,
                type: 'warning',
                okText: 'Bỏ qua trùng',
                cancelText: 'Nhập tất cả'
            });
            if (skipDups) {
                finalRecordsToMerge = convertedRecords.filter(r => !dupRecords.some(dr => isSameScaleTicket(r, dr)));
            }
        }

        const { added, updated, skipped } = mergeTickets(finalRecordsToMerge);
        await saveTicketsToSupabase();

        // Phát tín hiệu đồng bộ sang Báo cáo lô hàng (WeighbridgePrinter) & Phân bổ De Heus
        syncChannel.postMessage({ type: 'tickets' });

        // Tạo thông báo tổng hợp rõ ràng
        const summaryParts: string[] = [
            `Phiếu cân: +${added} mới, ${updated} cập nhật (${orderNoCount} xe có Mã lệnh làm Báo cáo lô hàng${autoFilledOrderCount > 0 ? `, tự điền Mã lệnh ${autoFilledOrderCount} xe` : ''})`
        ];
        if (classifiedWhTickets.length > 0) {
            summaryParts.push(
                `Tồn kho: ${classifiedWhTickets.length} xe (Nhập kho: ${impCount}, Xuất kho: ${expCount}, Đi thẳng: ${dirCount}${whDupCount > 0 ? `, gộp trùng: ${whDupCount}` : ''})`
            );
        }
        if (finalEastwoodEvents.length > 0) {
            summaryParts.push(
                `Container EW: ${finalEastwoodEvents.length} cont (Hạ: ${contHaCount}, Load: ${contLoadCount}, Trả rỗng: ${contTraCount})`
            );
        }
        if (skipped > 0) {
            summaryParts.push(`Bỏ qua trùng: ${skipped}`);
        }

        addToast(summaryParts.join(' • '), 'success');
        await LogService.logAction(
            `Import ${sourceRole === 'FILE_1' ? 'File 1 (Nhập kho & Nhập thẳng)' : sourceRole === 'FILE_2' ? 'File 2 (Xuất kho & Xuất thẳng)' : 'File phiếu cân'}`,
            summaryParts.join(' | ')
        );
    } catch (err: any) {
        console.error('Lỗi khi nạp file phiếu cân:', err);
        addToast('Lỗi khi đọc file phiếu cân: ' + (err?.message || err), 'error');
    } finally {
        loadingFile1.value = false;
        loadingFile2.value = false;
        loadingMulti.value = false;
        if (file1InputRef.value) file1InputRef.value.value = '';
        if (file2InputRef.value) file2InputRef.value.value = '';
        if (multiFileInputRef.value) multiFileInputRef.value.value = '';
    }
}

const handleMultiFileChange = (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
        processWeighbridgeUpload(input.files, 'AUTO');
    }
};

// Computed filters & sorting for Tab 1 (Phiếu cân)
function compareValues(a: any, b: any, key: string, desc: boolean): number {
    let valA = a[key];
    let valB = b[key];
    if (valA === undefined || valA === null) valA = '';
    if (valB === undefined || valB === null) valB = '';

    if (key === 'dateObj' || key === 'date1Obj' || key === 'date2Obj') {
        const timeA = valA ? new Date(valA).getTime() : 0;
        const timeB = valB ? new Date(valB).getTime() : 0;
        return desc ? timeB - timeA : timeA - timeB;
    }

    if (key === 'dateInStr' || key === 'dateOutStr') {
        const parseD = (s: string) => {
            if (!s) return 0;
            const p = s.split('/');
            if (p.length === 3) {
                return new Date(parseInt(p[2]!, 10), parseInt(p[1]!, 10) - 1, parseInt(p[0]!, 10)).getTime();
            }
            return new Date(s).getTime() || 0;
        };
        const timeA = parseD(valA);
        const timeB = parseD(valB);
        return desc ? timeB - timeA : timeA - timeB;
    }

    if (typeof valA === 'number' && typeof valB === 'number') {
        return desc ? valB - valA : valA - valB;
    }

    const strA = String(valA).trim().toLowerCase();
    const strB = String(valB).trim().toLowerCase();
    if (strA < strB) return desc ? 1 : -1;
    if (strA > strB) return desc ? -1 : 1;
    return 0;
}

function toggleSourceSort(key: string) {
    if (sourceSortKey.value === key) {
        sourceSortDesc.value = !sourceSortDesc.value;
    } else {
        sourceSortKey.value = key;
        sourceSortDesc.value = false;
    }
    sourceCurrentPage.value = 1;
}

function toggleHistorySort(key: string) {
    if (historySortKey.value === key) {
        historySortDesc.value = !historySortDesc.value;
    } else {
        historySortKey.value = key;
        historySortDesc.value = false;
    }
    historyCurrentPage.value = 1;
}

const ticketsWithOrderCount = computed(() => {
    return csvRecords.value.filter(t => t.orderNo && String(t.orderNo).trim() !== '').length;
});

const file1TicketsCount = computed(() => {
    return csvRecords.value.filter(t => AllocatorService.resolveScaleHead(t) === 'FILE_1').length;
});

const file2TicketsCount = computed(() => {
    return csvRecords.value.filter(t => AllocatorService.resolveScaleHead(t) === 'FILE_2').length;
});

const filteredSourceTickets = computed(() => {
    let list = csvRecords.value;

    if (sourceQuickFilter.value === 'has_order') {
        list = list.filter(t => t.orderNo && String(t.orderNo).trim() !== '');
    } else if (sourceQuickFilter.value === 'file1') {
        list = list.filter(t => AllocatorService.resolveScaleHead(t) === 'FILE_1');
    } else if (sourceQuickFilter.value === 'file2') {
        list = list.filter(t => AllocatorService.resolveScaleHead(t) === 'FILE_2');
    }

    if (sourceSearchQuery.value.trim()) {
        const q = sourceSearchQuery.value.toLowerCase().trim();
        list = list.filter(
            t =>
                (t.plateNumber && t.plateNumber.toLowerCase().includes(q)) ||
                (t.ticketNo && t.ticketNo.toLowerCase().includes(q)) ||
                (t.orderNo && t.orderNo.toLowerCase().includes(q)) ||
                (t.customer && t.customer.toLowerCase().includes(q)) ||
                (t.cargoType && t.cargoType.toLowerCase().includes(q)) ||
                (t.bargeName && t.bargeName.toLowerCase().includes(q)) ||
                (t.driverName && t.driverName.toLowerCase().includes(q)) ||
                (t.dateInStr && t.dateInStr.toLowerCase().includes(q)) ||
                (t.dateOutStr && t.dateOutStr.toLowerCase().includes(q))
        );
    }

    if (sourceSortKey.value) {
        list = [...list].sort((a, b) => compareValues(a, b, sourceSortKey.value, sourceSortDesc.value));
    }

    return list;
});

const pagedSourceTickets = computed(() => {
    const start = (sourceCurrentPage.value - 1) * itemsPerPage.value;
    return filteredSourceTickets.value.slice(start, start + itemsPerPage.value);
});

const sourceTotalPages = computed(() => {
    return Math.max(1, Math.ceil(filteredSourceTickets.value.length / itemsPerPage.value));
});

const totalCsvWeightTons = computed(() => {
    const kg = filteredSourceTickets.value.reduce((acc, r) => {
        let net = r.weightNet || 0;
        if (net <= 0 && r.weight1 && r.weight2) {
            net = Math.abs(r.weight1 - r.weight2);
        }
        return acc + net;
    }, 0);
    return kg / 1000;
});

// History (Tab 2: Sổ theo dõi) computed
function tripWeightTons(t: SplitTrip): number {
    return typeof t.weightTons === 'number' ? t.weightTons : Number(t.weightNet) / 1000 || 0;
}

const historyScaleStats = computed(() => {
    const stats = {
        FILE_1: { count: 0, tons: 0 },
        FILE_2: { count: 0, tons: 0 }
    };
    for (const t of existingTrips.value) {
        const head = AllocatorService.resolveScaleHead(t);
        stats[head].count++;
        stats[head].tons += tripWeightTons(t);
    }
    return stats;
});

watch([historyScaleFilter, historyFromDate, historyToDate], () => {
    historyCurrentPage.value = 1;
});

function toYmdStr(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function formatYmdToDmy(ymd: string): string {
    if (!ymd || !ymd.includes('-')) return ymd;
    const [y, m, d] = ymd.split('-');
    return `${d}/${m}/${y}`;
}

function getTripWeighInYmd(trip: SplitTrip): string {
    if (trip.date1Obj) {
        const dt = new Date(trip.date1Obj);
        if (!isNaN(dt.getTime())) return toYmdStr(dt);
    }
    if (trip.timeStr) {
        const lines = String(trip.timeStr).split(/\r?\n/);
        const datePart = lines.length > 1 ? lines[1] : lines[0];
        const dt = parseDateTime(datePart || '', lines.length > 1 ? lines[0] || '' : '');
        if (!isNaN(dt.getTime())) return toYmdStr(dt);
    }
    return '';
}

function getTripWeighOutYmd(trip: SplitTrip): string {
    if (trip.date2Obj) {
        const dt = new Date(trip.date2Obj);
        if (!isNaN(dt.getTime())) return toYmdStr(dt);
    }
    return getTripWeighInYmd(trip);
}

/**
 * Kiểm tra chuyến xe có nằm trong khoảng ngày lọc không:
 * - Ngày bắt đầu (fromYmd) đối chiếu với Ngày cân vào (date1Obj)
 * - Ngày kết thúc (toYmd) đối chiếu với Ngày cân ra (date2Obj, dự phòng date1Obj)
 */
function doesTripMatchDateRange(trip: SplitTrip, fromYmd: string, toYmd: string): boolean {
    if (!fromYmd && !toYmd) return true;
    const inYmd = getTripWeighInYmd(trip);
    const outYmd = getTripWeighOutYmd(trip) || inYmd;
    if (fromYmd && (!inYmd || inYmd < fromYmd)) return false;
    if (toYmd && (!outYmd || outYmd > toYmd)) return false;
    return true;
}

const filteredHistoryTrips = computed(() => {
    let list = existingTrips.value;
    if (historyScaleFilter.value !== 'all') {
        const head = historyScaleFilter.value;
        list = list.filter(t => AllocatorService.resolveScaleHead(t) === head);
    }
    if (historyFromDate.value || historyToDate.value) {
        list = list.filter(t => doesTripMatchDateRange(t, historyFromDate.value, historyToDate.value));
    }
    if (historySearchQuery.value.trim()) {
        const q = historySearchQuery.value.toLowerCase().trim();
        list = list.filter(
            t =>
                (t.plateNumber && t.plateNumber.toLowerCase().includes(q)) ||
                (t.ticketNo && t.ticketNo.toLowerCase().includes(q)) ||
                (t.orderNo && t.orderNo.toLowerCase().includes(q)) ||
                (t.customer && t.customer.toLowerCase().includes(q)) ||
                (t.cargoType && t.cargoType.toLowerCase().includes(q)) ||
                (t.bargeName && t.bargeName.toLowerCase().includes(q))
        );
    }
    if (historySortKey.value) {
        list = [...list].sort((a, b) => compareValues(a, b, historySortKey.value, historySortDesc.value));
    }
    return list;
});

const pagedHistoryTrips = computed(() => {
    const start = (historyCurrentPage.value - 1) * itemsPerPage.value;
    return filteredHistoryTrips.value.slice(start, start + itemsPerPage.value);
});

const historyTotalPages = computed(() => {
    return Math.max(1, Math.ceil(filteredHistoryTrips.value.length / itemsPerPage.value));
});

// CRUD Phiếu cân (Thêm / Sửa / Xóa / Xóa hết) — dùng chung cho cả Tab 1 & Tab 2 (Sổ theo dõi)
const showTicketDialog = ref(false);
const editingTicket = ref<CSVRecord | null>(null);
const editingHistoryTrip = ref<SplitTrip | null>(null);
const syncHistoryEditToReports = ref(true);
const lockedBargeWarning = ref<string[]>([]);
const savingTicket = ref(false);
const dialogTicket = ref<CSVRecord>({
    id: '',
    ticketNo: '',
    plateNumber: '',
    customer: '',
    weight1: 0,
    weight2: 0,
    weightNet: 0,
    dateInStr: '',
    timeInStr: '',
    dateOutStr: '',
    timeOutStr: '',
    direction: 'Xuat',
    cargoType: '',
    bargeName: '',
    driverName: '',
    notes: '',
    orderNo: ''
});

function openAddTicketDialog() {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'create')) {
        addToast('Bạn không có quyền thêm phiếu cân!', 'error');
        return;
    }
    editingTicket.value = null;
    editingHistoryTrip.value = null;
    lockedBargeWarning.value = [];
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateStr = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
    const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    dialogTicket.value = {
        id: '',
        ticketNo: 'PC' + Date.now().toString().slice(-6),
        plateNumber: '',
        customer: '',
        weight1: 0,
        weight2: 0,
        weightNet: 0,
        dateInStr: dateStr,
        timeInStr: timeStr,
        dateOutStr: dateStr,
        timeOutStr: timeStr,
        direction: 'Xuat',
        cargoType: 'Viên Nén Gỗ',
        bargeName: '',
        driverName: '',
        notes: '',
        orderNo: '',
        fileSource: 'MANUAL'
    };
    showTicketDialog.value = true;
}

function openEditTicketDialog(ticket: CSVRecord) {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'update')) {
        addToast('Bạn không có quyền sửa phiếu cân!', 'error');
        return;
    }
    editingTicket.value = ticket;
    editingHistoryTrip.value = null;
    lockedBargeWarning.value = [];
    dialogTicket.value = { ...ticket };
    showTicketDialog.value = true;
}

function splitDateAndTimeForDialog(d?: Date | string | null): { dateStr: string; timeStr: string } {
    if (!d) return { dateStr: '', timeStr: '' };
    const dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return { dateStr: '', timeStr: '' };
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
        dateStr: `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()}`,
        timeStr: `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
    };
}

function convertSplitTripToCSVRecord(trip: SplitTrip): CSVRecord {
    const dt1 = splitDateAndTimeForDialog(trip.date1Obj);
    const dt2 = splitDateAndTimeForDialog(trip.date2Obj);
    const netKg = Number(trip.weightNet || (trip.weightTons ? Math.round(trip.weightTons * 1000) : 0));
    const head = AllocatorService.resolveScaleHead(trip);
    return {
        id: String(trip.id || trip.ticketNo || trip.stt || ''),
        ticketNo: String(trip.ticketNo || trip.sourceTicketNo || '').trim(),
        sourceTicketNo: String(trip.sourceTicketNo || trip.ticketNo || '').trim(),
        plateNumber: String(trip.plateNumber || '').trim(),
        customer: String(trip.customer || '').trim(),
        weight1: Number(trip.weight1) || 0,
        weight2: Number(trip.weight2) || 0,
        weightNet: netKg,
        dateInStr: dt1.dateStr,
        timeInStr: dt1.timeStr,
        dateOutStr: dt2.dateStr || dt1.dateStr,
        timeOutStr: dt2.timeStr || dt1.timeStr,
        direction: String(trip.direction || (head === 'FILE_1' ? 'Nhap' : 'Xuat')).trim(),
        cargoType: String(trip.cargoType || '').trim(),
        bargeName: String(trip.bargeName || '').trim(),
        driverName: String(trip.driverName || '').trim(),
        notes: String(trip.notes || '').trim(),
        orderNo: String(trip.orderNo || '').trim(),
        fileSource: head
    };
}

function convertCSVRecordToRawRow(rec: CSVRecord): RawWeighbridgeRow {
    return {
        soPhieu: String(rec.ticketNo || rec.sourceTicketNo || '').trim(),
        maLenh: String(rec.orderNo || '').trim(),
        soXe: String(rec.plateNumber || '').trim(),
        khachHang: String(rec.customer || '').trim(),
        kl1: Number(rec.weight1) || 0,
        kl2: Number(rec.weight2) || 0,
        klHang: Number(rec.weightNet) || 0,
        ngay1: String(rec.dateInStr || rec.dateOutStr || '').trim(),
        gio1: String(rec.timeInStr || '').trim(),
        ngay2: String(rec.dateOutStr || rec.dateInStr || '').trim(),
        gio2: String(rec.timeOutStr || rec.timeInStr || '').trim(),
        xuatNhap: String(rec.direction || (rec.fileSource === 'FILE_1' ? 'Nhap' : 'Xuat')).trim(),
        loaiHang: String(rec.cargoType || '').trim(),
        loaiSalan: String(rec.bargeName || '').trim(),
        taiXe: String(rec.driverName || '').trim(),
        ghiChu: String(rec.notes || '').trim()
    };
}

/**
 * Sync a single created, edited, or deleted Tab 1 weighbridge ticket to
 * Warehouse Inventory (4 Warehouses) and Eastwood Container Yard.
 */
async function syncSingleTicketToInventoryAndContainers(
    previousTicket: CSVRecord | null,
    nextTicket: CSVRecord | null
): Promise<{ whSynced: boolean; contSynced: boolean }> {
    let whSynced = false;
    let contSynced = false;

    try {
        // 1. Remove old record(s) matched by previous & next ticketNo + plateNumber (handles warehouse/flow/container changes cleanly)
        const targetsToPurge: Array<{ sp: string; plate: string }> = [];
        if (previousTicket && (previousTicket.ticketNo || previousTicket.sourceTicketNo)) {
            targetsToPurge.push({
                sp: String(previousTicket.ticketNo || previousTicket.sourceTicketNo || '').trim(),
                plate: previousTicket.plateNumber
            });
        }
        if (nextTicket && (nextTicket.ticketNo || nextTicket.sourceTicketNo)) {
            const nextSp = String(nextTicket.ticketNo || nextTicket.sourceTicketNo || '').trim();
            if (!targetsToPurge.some(t => t.sp.toUpperCase() === nextSp.toUpperCase())) {
                targetsToPurge.push({ sp: nextSp, plate: nextTicket.plateNumber });
            }
        }
        for (const target of targetsToPurge) {
            const [delWh, delCont] = await Promise.all([
                WarehouseInventoryService.deleteTicketsByScaleTicket(target.sp, target.plate),
                EastwoodContainerService.deleteEventsByScaleTicket(target.sp, target.plate)
            ]);
            if (delWh > 0) whSynced = true;
            if (delCont > 0) contSynced = true;
        }

        // 2. Re-classify and upsert nextTicket if present
        if (nextTicket) {
            const raw = convertCSVRecordToRawRow(nextTicket);
            const [vehicleMap, vessels] = await Promise.all([
                WarehouseInventoryService.getVehicles(),
                WeighbridgeService.getVessels().catch(() => [] as any[])
            ]);

            const ewEvents = classifyEastwoodContainerRow(raw, vessels);
            if (ewEvents.length > 0) {
                await EastwoodContainerService.saveEventsBulk(ewEvents);
                contSynced = true;
            }

            const whTicket = classifyWeighbridgeRow(raw, vehicleMap, vessels);
            if (whTicket) {
                await WarehouseInventoryService.saveTicketsBulkWithStats([whTicket], {
                    preserveExistingFields: false
                });
                whSynced = true;
            }
        }

        // 3. Notify open views to refresh immediately
        if (whSynced) {
            syncChannel.postMessage({ type: 'warehouse_inventory_updated' });
        }
        if (contSynced) {
            syncChannel.postMessage({ type: 'eastwood_containers_updated' });
        }
    } catch (err) {
        console.warn('Lỗi đồng bộ phiếu cân sang Tồn kho / Bãi Cont:', err);
    }

    return { whSynced, contSynced };
}

async function saveTicket() {
    if (savingTicket.value) return;
    const isHistoryEdit = Boolean(editingHistoryTrip.value);
    const isNew = !isHistoryEdit && (!editingTicket.value || !editingTicket.value.id);
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', isNew ? 'create' : 'update')) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    if (!dialogTicket.value.plateNumber.trim()) {
        addToast('Vui lòng nhập biển số xe!', 'info');
        return;
    }
    if (dialogTicket.value.weightNet === 0 && dialogTicket.value.weight1 > 0 && dialogTicket.value.weight2 > 0) {
        dialogTicket.value.weightNet = Math.abs(dialogTicket.value.weight1 - dialogTicket.value.weight2);
    }
    if (dialogTicket.value.weightNet <= 0) {
        addToast('Vui lòng nhập khối lượng hàng hợp lệ!', 'info');
        return;
    }

    // Nhánh Sửa trực tiếp từ Tab 2: Sổ theo dõi (đồng bộ 3 chiều sang Tồn kho, Báo cáo lô hàng, Bãi Container)
    if (isHistoryEdit && editingHistoryTrip.value) {
        savingTicket.value = true;
        try {
            const oldTrip = { ...editingHistoryTrip.value };
            const prevCsvRec = convertSplitTripToCSVRecord(oldTrip);
            const rec = { ...dialogTicket.value };
            const d1 = parseDateTime(rec.dateInStr, rec.timeInStr);
            const d2 = parseDateTime(rec.dateOutStr || rec.dateInStr, rec.timeOutStr || rec.timeInStr);
            const nextTrip: SplitTrip = {
                ...oldTrip,
                ticketNo: rec.ticketNo.trim(),
                sourceTicketNo: rec.ticketNo.trim(),
                orderNo: (rec.orderNo || '').trim(),
                plateNumber: rec.plateNumber.trim(),
                customer: (rec.customer || '').trim(),
                cargoType: (rec.cargoType || '').trim(),
                weight1: Number(rec.weight1) || 0,
                weight2: Number(rec.weight2) || 0,
                weightNet: Number(rec.weightNet) || 0,
                weightTons: Number(((Number(rec.weightNet) || 0) / 1000).toFixed(2)),
                direction: rec.direction || oldTrip.direction || '',
                bargeName: (rec.bargeName || '').trim(),
                driverName: (rec.driverName || '').trim(),
                notes: (rec.notes || '').trim(),
                date1Obj: d1,
                date2Obj: d2,
                timeStr: rec.timeInStr ? `${rec.timeInStr}\n${rec.dateInStr}` : rec.dateInStr || oldTrip.timeStr || ''
            };

            const ok = await AllocatorService.updateTrip(
                { id: oldTrip.id, ticketNo: oldTrip.ticketNo, stt: oldTrip.stt },
                nextTrip
            );
            if (!ok) {
                addToast('Lỗi khi cập nhật phiếu cân trong Sổ theo dõi trên máy chủ!', 'error');
                return;
            }

            const idx = existingTrips.value.findIndex(
                t => (oldTrip.id && t.id === oldTrip.id) || (oldTrip.ticketNo && t.ticketNo === oldTrip.ticketNo) || t.stt === oldTrip.stt
            );
            if (idx !== -1) {
                existingTrips.value[idx] = nextTrip;
            }
            await dbContext.set('allocator_history_trips', existingTrips.value);
            syncChannel.postMessage({ type: 'history' });

            const syncNotes: string[] = [];
            if (syncHistoryEditToReports.value) {
                const [{ whSynced, contSynced }, shipRes] = await Promise.all([
                    syncSingleTicketToInventoryAndContainers(prevCsvRec, rec),
                    WeighbridgeService.syncScaleTicketChange(
                        {
                            ticketNo: oldTrip.ticketNo,
                            plateNumber: oldTrip.plateNumber,
                            orderNo: oldTrip.orderNo
                        },
                        {
                            ticketNo: nextTrip.ticketNo,
                            plateNumber: nextTrip.plateNumber,
                            orderNo: nextTrip.orderNo,
                            driver: nextTrip.driverName,
                            weight1: nextTrip.weight1,
                            weight2: nextTrip.weight2,
                            weightNet: nextTrip.weightNet,
                            dateIn: toLocalISOString(d1),
                            dateOut: toLocalISOString(d2),
                            note: nextTrip.notes,
                            bargeName: nextTrip.bargeName
                        }
                    )
                ]);
                if (whSynced) syncNotes.push('Tồn kho');
                if (shipRes.updated > 0 || shipRes.moved > 0) {
                    syncNotes.push(shipRes.moved > 0 ? 'Báo cáo lô hàng (chuyển lệnh)' : 'Báo cáo lô hàng');
                    syncChannel.postMessage({ type: 'weighbridge_updated' });
                }
                if (contSynced) syncNotes.push('Bãi Cont');
            }

            showTicketDialog.value = false;
            editingHistoryTrip.value = null;
            lockedBargeWarning.value = [];
            const suffix = syncNotes.length > 0 ? ` • Đã đồng bộ: ${syncNotes.join(', ')}` : '';
            addToast(`Đã cập nhật Sổ theo dõi thành công!${suffix}`, 'success');
            await LogService.logAction(
                'Sửa Sổ Theo Dõi',
                `Cập nhật phiếu ${nextTrip.ticketNo || nextTrip.plateNumber}${suffix}`
            );
        } finally {
            savingTicket.value = false;
        }
        return;
    }

    const previousTicket: CSVRecord | null = editingTicket.value ? { ...editingTicket.value } : null;
    let savedRecord: CSVRecord;
    const currentList = [...csvRecords.value];
    if (editingTicket.value && editingTicket.value.id) {
        savedRecord = { ...dialogTicket.value };
        const idx = currentList.findIndex(t => t.id === editingTicket.value!.id);
        if (idx !== -1) {
            currentList[idx] = savedRecord;
            await LogService.logAction('Sửa phiếu cân', 'Cập nhật phiếu cân: ' + dialogTicket.value.plateNumber);
        }
    } else {
        const id = 'ticket_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
        savedRecord = {
            ...dialogTicket.value,
            id
        };
        currentList.push(savedRecord);
        await LogService.logAction('Thêm phiếu cân', 'Thêm phiếu cân mới: ' + dialogTicket.value.plateNumber);
    }

    csvRecords.value = currentList;
    showTicketDialog.value = false;
    await saveTicketsToSupabase();
    syncChannel.postMessage({ type: 'tickets' });

    const { whSynced, contSynced } = await syncSingleTicketToInventoryAndContainers(previousTicket, savedRecord);
    const syncNotes: string[] = [];
    if (whSynced) syncNotes.push('Tồn kho');
    if (contSynced) syncNotes.push('Bãi Cont');
    const suffix = syncNotes.length > 0 ? ` (đã đồng bộ sang ${syncNotes.join(' & ')})` : '';
    addToast(
        isNew ? `Đã thêm phiếu cân mới thành công!${suffix}` : `Đã cập nhật phiếu cân thành công!${suffix}`,
        'success'
    );
}

async function deleteTicket(ticket: CSVRecord) {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'delete')) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const ok = await showConfirm({
        title: 'Xóa phiếu cân',
        message: `Bạn có chắc chắn muốn xóa phiếu cân ${ticket.ticketNo || ticket.plateNumber} không?\n(Nếu phiếu đã đồng bộ sang Tồn kho / Bãi Cont cũng sẽ được gỡ bỏ tương ứng)`,
        type: 'danger',
        okText: 'Xóa',
        cancelText: 'Hủy'
    });
    if (ok) {
        csvRecords.value = csvRecords.value.filter(t => t.id !== ticket.id);
        await LogService.logAction('Xóa phiếu cân', 'Xóa phiếu cân: ' + (ticket.ticketNo || ticket.plateNumber));
        await saveTicketsToSupabase();
        syncChannel.postMessage({ type: 'tickets' });
        const { whSynced, contSynced } = await syncSingleTicketToInventoryAndContainers(ticket, null);
        const syncNotes: string[] = [];
        if (whSynced) syncNotes.push('Tồn kho');
        if (contSynced) syncNotes.push('Bãi Cont');
        const suffix = syncNotes.length > 0 ? ` (đã gỡ khỏi ${syncNotes.join(' & ')})` : '';
        addToast(`Đã xóa phiếu cân!${suffix}`, 'info');
    }
}

async function clearAllTickets() {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'delete')) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const ok = await showConfirm({
        title: 'Xóa tất cả phiếu cân',
        message: 'Bạn có chắc chắn muốn xóa toàn bộ danh sách phiếu cân hiện tại ở Tab 1 không?',
        type: 'danger',
        okText: 'Xóa hết',
        cancelText: 'Hủy'
    });
    if (ok) {
        csvRecords.value = [];
        file1Name.value = '';
        file2Name.value = '';
        file1Stats.value = { total: 0, orderCount: 0, whImportCount: 0, netKg: 0 };
        file2Stats.value = { total: 0, orderCount: 0, whExportCount: 0, whDirectCount: 0, netKg: 0 };
        addToast('Đã xóa sạch danh sách phiếu cân!', 'info');
        await LogService.logAction('Xóa tất cả phiếu cân', 'Xóa toàn bộ danh sách phiếu cân');
        await saveTicketsToSupabase();
    }
}

// Lưu toàn bộ phiếu cân ở Tab 1 vào Sổ Theo Dõi (Tab 2) và làm sạch Tab 1
async function saveSourceTicketsToHistory() {
    if (isSavingToHistory.value) return;
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'create')) {
        addToast('Bạn không có quyền lưu dữ liệu vào Sổ Theo Dõi!', 'error');
        return;
    }
    if (csvRecords.value.length === 0) {
        addToast('Không có phiếu cân nào để lưu!', 'info');
        return;
    }

    const confirmSave = await showConfirm({
        title: 'Lưu vào Sổ Theo Dõi',
        message: `Bạn có chắc chắn muốn lưu toàn bộ ${csvRecords.value.length} phiếu cân này vào Sổ Theo Dõi?\n\nSau khi lưu thành công, danh sách phiếu cân ở Tab 1 sẽ được làm sạch.`,
        type: 'info',
        okText: 'Lưu & Làm sạch',
        cancelText: 'Hủy'
    });
    if (!confirmSave) return;

    isSavingToHistory.value = true;
    try {
        const tripsToSave: SplitTrip[] = csvRecords.value.map((rec, idx) => {
            const d1 = parseDateTime(rec.dateInStr, rec.timeInStr);
            const d2 = parseDateTime(rec.dateOutStr, rec.timeOutStr);
            return {
                stt: idx + 1,
                timeStr: rec.timeInStr ? `${rec.timeInStr}\n${rec.dateInStr}` : rec.dateInStr || '',
                plateNumber: rec.plateNumber || '',
                tttp: 0,
                limit: 0,
                ticketNo: rec.ticketNo || '',
                sourceTicketNo: rec.ticketNo || '',
                cargoType: rec.cargoType || '',
                weightTons: Number((rec.weightNet / 1000).toFixed(2)),
                notes: rec.notes || '',
                driverName: rec.driverName || '',
                customer: rec.customer || '',
                weight1: Number(rec.weight1) || 0,
                weight2: Number(rec.weight2) || 0,
                weightNet: Number(rec.weightNet) || 0,
                direction: rec.direction || '',
                bargeName: rec.bargeName || '',
                date1Obj: d1,
                date2Obj: d2,
                orderNo: rec.orderNo || '',
                fileSource: rec.fileSource === 'FILE_1' || rec.fileSource === 'FILE_2'
                    ? rec.fileSource
                    : AllocatorService.resolveScaleHead(rec)
            };
        });

        const uniqueTripsToSave = tripsToSave.filter(
            trip => !existingTrips.value.some(et => isSameScaleTicket(et, trip))
        );
        const skippedHistoryCount = tripsToSave.length - uniqueTripsToSave.length;

        if (uniqueTripsToSave.length > 0) {
            const insertRes = await AllocatorService.insertTrips(uniqueTripsToSave);
            if (insertRes.error) {
                addToast('Lỗi khi lưu vào cơ sở dữ liệu: ' + (insertRes.error.message || 'Thất bại'), 'error');
                return;
            }

            const savedItems: SplitTrip[] =
                insertRes.data && insertRes.data.length === uniqueTripsToSave.length
                    ? insertRes.data.map((item, i): SplitTrip => ({
                          ...item,
                          fileSource: item.fileSource || uniqueTripsToSave[i]?.fileSource || ''
                      }))
                    : uniqueTripsToSave;
            existingTrips.value = [...savedItems, ...existingTrips.value];
            await dbContext.set('allocator_history_trips', existingTrips.value);
        }

        csvRecords.value = [];
        await doExecuteSaveTicketsToSupabase();

        // Mở đúng Sổ theo dõi của đầu cân vừa lưu (nếu lưu cả 2 đầu cân thì xem Tất cả)
        const savedHeads = new Set(tripsToSave.map(t => AllocatorService.resolveScaleHead(t)));
        historyScaleFilter.value = savedHeads.size === 1 ? [...savedHeads][0]! : 'all';
        activeMainTab.value = 'history';
        const dupNote = skippedHistoryCount > 0 ? ` (bỏ qua ${skippedHistoryCount} phiếu đã tồn tại)` : '';
        addToast(`Đã lưu thành công ${uniqueTripsToSave.length} phiếu cân vào Sổ Theo Dõi${dupNote}!`, 'success');
        await LogService.logAction('Lưu Sổ Theo Dõi', `Lưu ${uniqueTripsToSave.length} phiếu cân vào sổ theo dõi${dupNote}`);
    } catch (err: any) {
        console.error('Lỗi khi lưu vào Sổ Theo Dõi:', err);
        addToast('Lỗi khi lưu vào Sổ Theo Dõi: ' + (err?.message || err), 'error');
    } finally {
        isSavingToHistory.value = false;
    }
}

// Sửa đầy đủ thông tin / Xóa bản ghi trong Sổ Theo Dõi (Tab 2) — đồng bộ sang tất cả báo cáo liên quan
async function editHistoryTripOrderNo(trip: SplitTrip) {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'update')) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    editingTicket.value = null;
    editingHistoryTrip.value = { ...trip };
    syncHistoryEditToReports.value = true;
    lockedBargeWarning.value = [];
    dialogTicket.value = convertSplitTripToCSVRecord(trip);
    showTicketDialog.value = true;

    // Kiểm tra nền xem phiếu có thuộc sà lan đã khóa trong Báo cáo lô hàng hay không
    if (trip.ticketNo) {
        WeighbridgeService.findLockedBargesForTicket(trip.ticketNo)
            .then(names => {
                if (editingHistoryTrip.value?.ticketNo === trip.ticketNo) {
                    lockedBargeWarning.value = names;
                }
            })
            .catch(() => {});
    }
}

async function deleteHistoryTrip(trip: SplitTrip) {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'delete')) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const lockedNames = trip.ticketNo ? await WeighbridgeService.findLockedBargesForTicket(trip.ticketNo) : [];
    const lockedNote =
        lockedNames.length > 0
            ? `\n\n⚠️ CẢNH BÁO: Phiếu này đang thuộc sà lan ĐÃ KHÓA (${lockedNames.join(', ')}).`
            : '';
    const proceed = await showConfirm({
        title: 'Xóa bản ghi lịch sử',
        message: `Bạn có chắc chắn muốn xóa phiếu "${trip.ticketNo || trip.plateNumber}" khỏi Sổ theo dõi?\n(Đồng thời sẽ tự động gỡ phiếu tương ứng ở Báo cáo tồn kho, Báo cáo lô hàng và Bãi Container)${lockedNote}`,
        type: 'danger',
        okText: 'Xóa & Đồng bộ',
        cancelText: 'Hủy'
    });
    if (!proceed) return;

    const ok = await AllocatorService.deleteTrip({ id: trip.id, ticketNo: trip.ticketNo, stt: trip.stt });
    if (ok) {
        existingTrips.value = existingTrips.value.filter(
            t => (trip.id ? t.id !== trip.id : true) && (!t.ticketNo || t.ticketNo !== trip.ticketNo) && t.stt !== trip.stt
        );
        await dbContext.set('allocator_history_trips', existingTrips.value);
        syncChannel.postMessage({ type: 'history' });

        const prevCsvRec = convertSplitTripToCSVRecord(trip);
        const [{ whSynced, contSynced }, shipRes] = await Promise.all([
            syncSingleTicketToInventoryAndContainers(prevCsvRec, null),
            WeighbridgeService.syncScaleTicketChange(
                { ticketNo: trip.ticketNo, plateNumber: trip.plateNumber, orderNo: trip.orderNo },
                null
            )
        ]);
        const syncNotes: string[] = [];
        if (whSynced) syncNotes.push('Tồn kho');
        if (shipRes.deleted > 0) {
            syncNotes.push('Báo cáo lô hàng');
            syncChannel.postMessage({ type: 'weighbridge_updated' });
        }
        if (contSynced) syncNotes.push('Bãi Cont');

        const suffix = syncNotes.length > 0 ? ` (đã gỡ khỏi ${syncNotes.join(', ')})` : '';
        addToast(`Đã xóa bản ghi khỏi Sổ theo dõi!${suffix}`, 'success');
        await LogService.logAction(
            'Xóa Sổ Theo Dõi',
            `Xóa phiếu ${trip.ticketNo || trip.plateNumber}${suffix}`
        );
    } else {
        addToast('Lỗi khi xóa bản ghi trên máy chủ!', 'error');
    }
}

async function clearHistory() {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_data_manage', 'delete')) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const ok = await showConfirm({
        title: 'Xóa sạch Sổ Theo Dõi',
        message: 'Bạn có chắc chắn muốn xóa toàn bộ lịch sử trong Sổ Theo Dõi không? Hành động này không thể hoàn tác!',
        type: 'danger',
        okText: 'Xóa hết lịch sử',
        cancelText: 'Hủy'
    });
    if (ok) {
        const { error } = await supabase.from(AllocatorService.TABLE_NAME).delete().neq('id', 0);
        if (error) {
            addToast('Lỗi khi xóa bảng lịch sử trên máy chủ: ' + error.message, 'error');
            return;
        }
        existingTrips.value = [];
        await dbContext.set('allocator_history_trips', []);
        addToast('Đã xóa sạch lịch sử Sổ Theo Dõi!', 'info');
    }
}

// Xuất Excel Tab 1 (Phiếu cân) & Tab 2 (Sổ theo dõi)
async function exportSourceTickets() {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_export', 'read')) {
        addToast('Bạn không có quyền xuất file Excel!', 'error');
        return;
    }
    if (filteredSourceTickets.value.length === 0) {
        addToast('Không có phiếu cân nào để xuất!', 'info');
        return;
    }
    compiling.value = true;
    try {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Phiếu cân');

        const headers = [
            'STT',
            'Số phiếu',
            'Mã lệnh',
            'Biển số xe',
            'Khách hàng',
            'Cân lần 1',
            'Cân lần 2',
            'KL hàng (kg)',
            'Loại hàng',
            'Ngày vào',
            'Giờ vào',
            'Ngày ra',
            'Giờ ra',
            'Xuất/Nhập',
            'Sà lan / Kho',
            'Tài xế / Nơi đi',
            'Ghi chú'
        ];
        const headerRow = sheet.getRow(1);
        headers.forEach((h, i) => {
            headerRow.getCell(i + 1).value = h;
        });
        headerRow.font = { name: 'Arial', size: 10, bold: true };
        headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

        filteredSourceTickets.value.forEach((r, idx) => {
            const row = sheet.getRow(idx + 2);
            row.getCell(1).value = idx + 1;
            row.getCell(2).value = r.ticketNo;
            row.getCell(3).value = r.orderNo || '';
            row.getCell(4).value = formatPlate(r.plateNumber);
            row.getCell(5).value = r.customer;
            row.getCell(6).value = r.weight1;
            row.getCell(7).value = r.weight2;
            row.getCell(8).value = r.weightNet;
            row.getCell(9).value = r.cargoType;
            row.getCell(10).value = r.dateInStr;
            row.getCell(11).value = r.timeInStr;
            row.getCell(12).value = r.dateOutStr;
            row.getCell(13).value = r.timeOutStr;
            row.getCell(14).value = r.direction;
            row.getCell(15).value = r.bargeName;
            row.getCell(16).value = r.driverName;
            row.getCell(17).value = r.notes;
            row.font = { name: 'Arial', size: 10 };
        });

        sheet.columns.forEach((col: any) => {
            col.width = 18;
        });

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'PHIẾU_CÂN_THỰC_TẾ.xlsx';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        addToast('Đã xuất phiếu cân thực tế thành công!', 'success');
    } catch (error) {
        console.error(error);
        addToast('Lỗi khi xuất tệp Excel!', 'error');
    } finally {
        compiling.value = false;
    }
}

const exportPreviewTrips = computed(() => {
    let list = existingTrips.value;
    if (exportScaleFilter.value !== 'all') {
        const head = exportScaleFilter.value;
        list = list.filter(t => AllocatorService.resolveScaleHead(t) === head);
    }
    if (exportFromDate.value || exportToDate.value) {
        list = list.filter(t => doesTripMatchDateRange(t, exportFromDate.value, exportToDate.value));
    }
    if (historySearchQuery.value.trim()) {
        const q = historySearchQuery.value.toLowerCase().trim();
        list = list.filter(
            t =>
                (t.plateNumber && t.plateNumber.toLowerCase().includes(q)) ||
                (t.ticketNo && t.ticketNo.toLowerCase().includes(q)) ||
                (t.orderNo && t.orderNo.toLowerCase().includes(q)) ||
                (t.customer && t.customer.toLowerCase().includes(q)) ||
                (t.cargoType && t.cargoType.toLowerCase().includes(q)) ||
                (t.bargeName && t.bargeName.toLowerCase().includes(q))
        );
    }
    if (historySortKey.value) {
        list = [...list].sort((a, b) => compareValues(a, b, historySortKey.value, historySortDesc.value));
    }
    return list;
});

const exportPreviewWeightTons = computed(() => {
    return exportPreviewTrips.value.reduce((sum, t) => sum + tripWeightTons(t), 0);
});

function openHistoryExportDialog() {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_export', 'read')) {
        addToast('Bạn không có quyền xuất Sổ theo dõi!', 'error');
        return;
    }
    if (existingTrips.value.length === 0) {
        addToast('Không có dữ liệu lịch sử để xuất!', 'info');
        return;
    }
    exportScaleFilter.value = historyScaleFilter.value;
    if (historyFromDate.value || historyToDate.value) {
        exportFromDate.value = historyFromDate.value;
        exportToDate.value = historyToDate.value;
    } else if (!exportFromDate.value && !exportToDate.value) {
        const baseList =
            exportScaleFilter.value === 'all'
                ? existingTrips.value
                : existingTrips.value.filter(t => AllocatorService.resolveScaleHead(t) === exportScaleFilter.value);
        let minIn = '';
        let maxOut = '';
        for (const t of baseList) {
            const inYmd = getTripWeighInYmd(t);
            const outYmd = getTripWeighOutYmd(t) || inYmd;
            if (inYmd && (!minIn || inYmd < minIn)) minIn = inYmd;
            if (outYmd && (!maxOut || outYmd > maxOut)) maxOut = outYmd;
        }
        exportFromDate.value = minIn;
        exportToDate.value = maxOut;
    }
    showHistoryExportDialog.value = true;
}

function setExportDatePreset(preset: 'today' | '7days' | 'month' | 'cycle26' | 'all') {
    const now = new Date();
    const todayYmd = toYmdStr(now);
    if (preset === 'today') {
        exportFromDate.value = todayYmd;
        exportToDate.value = todayYmd;
    } else if (preset === '7days') {
        const start = new Date(now);
        start.setDate(start.getDate() - 6);
        exportFromDate.value = toYmdStr(start);
        exportToDate.value = todayYmd;
    } else if (preset === 'month') {
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        exportFromDate.value = toYmdStr(start);
        exportToDate.value = todayYmd;
    } else if (preset === 'cycle26') {
        const day = now.getDate();
        const start =
            day >= 26
                ? new Date(now.getFullYear(), now.getMonth(), 26)
                : new Date(now.getFullYear(), now.getMonth() - 1, 26);
        const end =
            day >= 26
                ? new Date(now.getFullYear(), now.getMonth() + 1, 25)
                : new Date(now.getFullYear(), now.getMonth(), 25);
        exportFromDate.value = toYmdStr(start);
        exportToDate.value = toYmdStr(end);
    } else {
        exportFromDate.value = '';
        exportToDate.value = '';
    }
}

function applyExportDateFilterToTable() {
    historyScaleFilter.value = exportScaleFilter.value;
    historyFromDate.value = exportFromDate.value;
    historyToDate.value = exportToDate.value;
    showHistoryExportDialog.value = false;
}

async function exportHistoryTrips() {
    if (authStore.role !== 'admin' && !hasDetailPermission('allocator', 'al_export', 'read')) {
        addToast('Bạn không có quyền xuất Sổ theo dõi!', 'error');
        return;
    }
    const dataToExport = showHistoryExportDialog.value ? exportPreviewTrips.value : filteredHistoryTrips.value;
    if (dataToExport.length === 0) {
        addToast('Không có chuyến xe nào trong khoảng ngày đã chọn để xuất!', 'info');
        return;
    }
    // Đồng bộ bộ lọc đang chọn trong modal ra bảng
    if (showHistoryExportDialog.value) {
        historyScaleFilter.value = exportScaleFilter.value;
        historyFromDate.value = exportFromDate.value;
        historyToDate.value = exportToDate.value;
    }
    compiling.value = true;
    try {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Sổ theo dõi');

        const headers = [
            'STT',
            'Số phiếu',
            'Mã lệnh',
            'Biển số xe',
            'Khách hàng',
            'Cân lần 1',
            'Cân lần 2',
            'KL hàng (kg)',
            'Loại hàng',
            'Ngày vào',
            'Giờ vào',
            'Ngày ra',
            'Giờ ra',
            'Xuất/Nhập',
            'Sà lan',
            'Ghi chú',
            'Đầu cân'
        ];
        const headerRow = sheet.getRow(1);
        headers.forEach((h, i) => {
            headerRow.getCell(i + 1).value = h;
        });
        headerRow.font = { name: 'Arial', size: 10, bold: true };
        headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
        headerRow.height = 24;

        dataToExport.forEach((trip, idx) => {
            const row = sheet.getRow(idx + 2);
            row.getCell(1).value = idx + 1;
            row.getCell(2).value = trip.ticketNo || '';
            row.getCell(3).value = trip.orderNo || '';
            row.getCell(4).value = formatPlate(trip.plateNumber);
            row.getCell(5).value = trip.customer || '';
            row.getCell(6).value = trip.weight1 || 0;
            row.getCell(7).value = trip.weight2 || 0;
            row.getCell(8).value = trip.weightNet || (trip.weightTons ? trip.weightTons * 1000 : 0);
            row.getCell(9).value = trip.cargoType || '';

            let d1Str = '';
            let t1Str = '';
            let d2Str = '';
            let t2Str = '';
            if (trip.date1Obj) {
                const dt = new Date(trip.date1Obj);
                if (!isNaN(dt.getTime())) {
                    d1Str = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
                    t1Str = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
                }
            }
            if (trip.date2Obj) {
                const dt = new Date(trip.date2Obj);
                if (!isNaN(dt.getTime())) {
                    d2Str = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
                    t2Str = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
                }
            }
            if (!t1Str && trip.timeStr) t1Str = trip.timeStr;

            row.getCell(10).value = d1Str;
            row.getCell(11).value = t1Str;
            row.getCell(12).value = d2Str;
            row.getCell(13).value = t2Str;
            row.getCell(14).value = trip.direction || '';
            row.getCell(15).value = trip.bargeName || '';
            row.getCell(16).value = trip.notes || '';
            row.getCell(17).value =
                AllocatorService.resolveScaleHead(trip) === 'FILE_1'
                    ? 'Đầu cân 1 (26A - Nhập)'
                    : 'Đầu cân 2 (26B - Xuất)';
            row.font = { name: 'Arial', size: 10 };
        });

        sheet.columns.forEach((col: any) => {
            col.width = 18;
        });

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        const activeScale = showHistoryExportDialog.value ? exportScaleFilter.value : historyScaleFilter.value;
        const fromYmd = showHistoryExportDialog.value ? exportFromDate.value : historyFromDate.value;
        const toYmd = showHistoryExportDialog.value ? exportToDate.value : historyToDate.value;
        const dateSuffix =
            fromYmd || toYmd ? `_${fromYmd || 'DAU'}_DEN_${toYmd || 'CUOI'}` : '';
        const baseFileName =
            activeScale === 'FILE_1'
                ? 'SỔ_THEO_DÕI_ĐẦU_CÂN_1_26A'
                : activeScale === 'FILE_2'
                  ? 'SỔ_THEO_DÕI_ĐẦU_CÂN_2_26B'
                  : 'SỔ_THEO_DÕI_XẾP_HÀNG_HÓA';
        link.download = `${baseFileName}${dateSuffix}.xlsx`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showHistoryExportDialog.value = false;
        addToast(`Đã xuất ${dataToExport.length} chuyến trong Sổ theo dõi thành công!`, 'success');
    } catch (error) {
        console.error(error);
        addToast('Có lỗi xảy ra khi tạo tệp Excel!', 'error');
    } finally {
        compiling.value = false;
    }
}
</script>

<template>
    <div class="h-full flex flex-col gap-3.5 font-display min-h-0">
        <!-- Card 1: Tab Switcher + Lối tắt báo cáo (Chuẩn DESIGN.md Mục 6) -->
        <div class="flex flex-wrap items-center justify-between bg-white rounded-[24px] py-2.5 px-4 soft-shadow border border-primary/5 gap-3 shrink-0">
            <div class="flex items-center gap-3">
                <div class="text-sm md:text-base font-display font-black uppercase tracking-wide text-primary">Phân Hệ Dữ Liệu Cân Hàng & Sổ Theo Dõi</div>
            </div>

            <!-- Tab Switcher nhỏ gọn chuẩn DESIGN.md Mục 6 -->
            <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center">
                <button
                    type="button"
                    @click="activeMainTab = 'source'"
                    :class="[
                        'px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer flex items-center gap-1',
                        activeMainTab === 'source'
                            ? 'bg-primary text-white shadow-soft'
                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                    ]"
                >
                    <span>1. Phiếu cân</span>
                </button>
                <button
                    type="button"
                    @click="activeMainTab = 'history'"
                    :class="[
                        'px-3 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer flex items-center gap-1',
                        activeMainTab === 'history'
                            ? 'bg-primary text-white shadow-soft'
                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                    ]"
                >
                    <span>2. Sổ theo dõi</span>
                </button>
            </div>
        </div>

        <!-- Chế độ 3: Lịch sử cân Kho & Container (như trước đây) -->
        <div v-if="activeMainTab === 'other_tickets'" class="flex-1 min-h-0 flex flex-col overflow-hidden">
            <WeighbridgeOtherManager />
        </div>

        <!-- Chế độ 1 & 2: Phiếu cân & Sổ theo dõi -->
        <template v-else>
            <!-- Card 3: Toolbar + Bảng Dữ Liệu Đầy Đủ Như Trước Đây (DESIGN.md Mục 6) -->
            <div class="flex-1 bg-white rounded-[24px] p-4 md:p-5 pb-3 soft-shadow border border-primary/5 flex flex-col gap-3.5 min-h-0 overflow-hidden">
                <!-- Toolbar chuẩn DESIGN.md Mục 6 -->
                <div class="flex flex-col xl:flex-row xl:items-center justify-between gap-3 border-b border-gray-100 pb-3 shrink-0">
                    <!-- Left: Filter Chips (Tab 1) hoặc Tiêu đề Sổ theo dõi (Tab 2) -->
                    <div class="flex flex-wrap items-center gap-2">
                        <template v-if="activeMainTab === 'source'">
                            <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center">
                                <button
                                    type="button"
                                    @click="sourceQuickFilter = 'all'"
                                    :class="[
                                        'px-2.5 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer',
                                        sourceQuickFilter === 'all'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    Tất cả ({{ csvRecords.length }})
                                </button>
                                <button
                                    type="button"
                                    @click="sourceQuickFilter = 'file1'"
                                    :class="[
                                        'px-2.5 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer',
                                        sourceQuickFilter === 'file1'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    File 1 · 26A ({{ file1TicketsCount }})
                                </button>
                                <button
                                    type="button"
                                    @click="sourceQuickFilter = 'file2'"
                                    :class="[
                                        'px-2.5 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer',
                                        sourceQuickFilter === 'file2'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    File 2 · 26B ({{ file2TicketsCount }})
                                </button>
                            </div>
                        </template>

                        <template v-else>
                            <!-- Tab Switcher Sổ theo dõi theo đầu cân (DESIGN.md Mục 6) -->
                            <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center">
                                <button
                                    type="button"
                                    @click="historyScaleFilter = 'all'"
                                    :class="[
                                        'px-2.5 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer',
                                        historyScaleFilter === 'all'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    Tất cả
                                </button>
                                <button
                                    type="button"
                                    @click="historyScaleFilter = 'FILE_1'"
                                    :class="[
                                        'px-2.5 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer',
                                        historyScaleFilter === 'FILE_1'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                    title="Đầu cân 1 - File 1 (xxxxxx/26A): Nhập kho & Nhập thẳng"
                                >
                                    Đầu cân 1 · 26A
                                </button>
                                <button
                                    type="button"
                                    @click="historyScaleFilter = 'FILE_2'"
                                    :class="[
                                        'px-2.5 py-1 rounded-lg text-xs font-display font-bold h-6.5 transition-all cursor-pointer',
                                        historyScaleFilter === 'FILE_2'
                                            ? 'bg-teal-600 text-white shadow-soft'
                                            : 'text-teal-700 hover:bg-white/50'
                                    ]"
                                    title="Đầu cân 2 - File 2 (xxxxxx/26B): Xuất kho & Xuất thẳng"
                                >
                                    Đầu cân 2 · 26B
                                </button>
                            </div>
                            <div
                                v-if="historyFromDate || historyToDate"
                                class="h-7 px-2.5 bg-primary/10 border border-primary/20 text-primary rounded-[8px] text-xs font-bold flex items-center gap-1.5"
                                title="Đang lọc theo khoảng Ngày cân vào – Ngày cân ra"
                            >
                                <span class="material-symbols-outlined text-xs">date_range</span>
                                <span>
                                    Vào: {{ historyFromDate ? formatYmdToDmy(historyFromDate) : 'Đầu' }} → Ra:
                                    {{ historyToDate ? formatYmdToDmy(historyToDate) : 'Cuối' }}
                                </span>
                                <button
                                    type="button"
                                    @click="
                                        historyFromDate = '';
                                        historyToDate = '';
                                    "
                                    class="hover:text-rose-600 flex items-center cursor-pointer"
                                    title="Bỏ lọc ngày"
                                >
                                    <span class="material-symbols-outlined text-xs">close</span>
                                </button>
                            </div>
                        </template>
                    </div>

                    <!-- Right: Search Input + Action Buttons chuẩn Mục 6 DESIGN.md -->
                    <div class="flex flex-wrap items-center gap-1.5 xl:justify-end">
                        <!-- Search Input -->
                        <div v-if="activeMainTab === 'source'" class="relative w-full sm:w-[220px] h-7 flex items-center">
                            <span class="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm select-none">
                                search
                            </span>
                            <input
                                type="text"
                                v-model="sourceSearchQuery"
                                placeholder="Tìm số phiếu, mã lệnh, số xe..."
                                class="w-full h-7 pl-8 pr-7 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold focus:outline-none focus:border-primary"
                            />
                            <button
                                v-if="sourceSearchQuery"
                                @click="sourceSearchQuery = ''"
                                class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-primary flex items-center"
                            >
                                <span class="material-symbols-outlined text-xs">close</span>
                            </button>
                        </div>

                        <div v-else class="relative w-full sm:w-[220px] h-7 flex items-center">
                            <span class="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm select-none">
                                search
                            </span>
                            <input
                                type="text"
                                v-model="historySearchQuery"
                                placeholder="Tìm kiếm sổ theo dõi..."
                                class="w-full h-7 pl-8 pr-7 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold focus:outline-none focus:border-primary"
                            />
                            <button
                                v-if="historySearchQuery"
                                @click="historySearchQuery = ''"
                                class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-primary flex items-center"
                            >
                                <span class="material-symbols-outlined text-xs">close</span>
                            </button>
                        </div>

                        <input
                            ref="multiFileInputRef"
                            type="file"
                            multiple
                            accept=".csv,.xlsx,.xls"
                            @change="handleMultiFileChange"
                            class="hidden"
                        />

                        <!-- Actions for Tab 1: Phiếu cân -->
                        <template v-if="activeMainTab === 'source'">
                            <div class="h-7 px-2.5 bg-teal-50 rounded-[8px] border border-teal-200 text-teal-700 flex items-center font-bold text-xs">
                                KL: {{ totalCsvWeightTons.toFixed(2) }}t
                            </div>

                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create')"
                                type="button"
                                @click="saveSourceTicketsToHistory"
                                :disabled="csvRecords.length === 0 || isSavingToHistory"
                                class="h-7 px-3 bg-teal-600 text-white border border-teal-600 text-xs font-bold rounded-[8px] hover:bg-teal-700 active:scale-[0.98] transition-all flex items-center gap-1.5 disabled:opacity-40 shadow-sm cursor-pointer"
                                title="Lưu toàn bộ phiếu cân vào Sổ Theo Dõi và làm sạch danh sách ở Tab 1"
                            >
                                <span v-if="isSavingToHistory" class="material-symbols-outlined text-[14px] animate-spin">sync</span>
                                <span v-else class="material-symbols-outlined text-[14px]">save</span>
                                {{ isSavingToHistory ? 'Đang lưu...' : 'Lưu' }}
                            </button>

                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create')"
                                type="button"
                                :disabled="loadingMulti"
                                @click="multiFileInputRef?.click()"
                                class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                                title="Import file cân (.csv/.xlsx)"
                            >
                                <span v-if="loadingMulti" class="material-symbols-outlined text-[14px] animate-spin">sync</span>
                                <span v-else class="material-symbols-outlined text-[14px]">upload_file</span>
                                {{ loadingMulti ? 'Đang đọc...' : 'Import' }}
                            </button>

                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_export', 'read')"
                                type="button"
                                @click="exportSourceTickets"
                                :disabled="csvRecords.length === 0 || compiling"
                                class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                                title="Xuất danh sách phiếu cân ra Excel"
                            >
                                <span class="material-symbols-outlined text-[14px]">download</span>
                                Xuất
                            </button>

                            <!-- Nút dấu 3 chấm dọc bên phải ngoài cùng chứa: Nhập file, Thêm, Xóa -->
                            <div
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create') || hasDetailPermission('allocator', 'al_data_manage', 'delete')"
                                class="relative"
                            >
                                <div
                                    v-if="showSourceActionsMenu"
                                    class="fixed inset-0 z-20"
                                    @click="showSourceActionsMenu = false"
                                ></div>
                                <button
                                    type="button"
                                    @click="showSourceActionsMenu = !showSourceActionsMenu"
                                    class="h-7 w-7 bg-slate-100/80 hover:bg-primary/10 text-slate-600 hover:text-primary border border-slate-200/80 rounded-[8px] flex items-center justify-center transition-all active:scale-95 cursor-pointer relative z-30"
                                    title="Tác vụ khác (Nhập file, Thêm, Xóa)"
                                >
                                    <span class="material-symbols-outlined text-base">more_vert</span>
                                </button>

                                <div
                                    v-if="showSourceActionsMenu"
                                    class="absolute right-0 top-full mt-1.5 z-30 w-40 bg-white rounded-2xl soft-shadow border border-gray-100 py-1.5 flex flex-col overflow-hidden"
                                >
                                    <button
                                        v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create')"
                                        type="button"
                                        :disabled="loadingMulti"
                                        @click="
                                            showSourceActionsMenu = false;
                                            multiFileInputRef?.click();
                                        "
                                        class="w-full px-3.5 py-2 text-left text-xs font-bold text-[#1e293b] hover:bg-primary/5 hover:text-primary flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40"
                                    >
                                        <span class="material-symbols-outlined text-sm text-primary">upload_file</span>
                                        <span>{{ loadingMulti ? 'Đang đọc...' : 'Nhập file' }}</span>
                                    </button>
                                    <button
                                        v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create')"
                                        type="button"
                                        @click="
                                            showSourceActionsMenu = false;
                                            openAddTicketDialog();
                                        "
                                        class="w-full px-3.5 py-2 text-left text-xs font-bold text-[#1e293b] hover:bg-primary/5 hover:text-primary flex items-center gap-2 transition-colors cursor-pointer"
                                    >
                                        <span class="material-symbols-outlined text-sm text-primary">add</span>
                                        <span>Thêm</span>
                                    </button>
                                    <div
                                        v-if="(authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create')) && (authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'delete'))"
                                        class="my-1 border-t border-gray-100"
                                    ></div>
                                    <button
                                        v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'delete')"
                                        type="button"
                                        :disabled="csvRecords.length === 0"
                                        @click="
                                            showSourceActionsMenu = false;
                                            clearAllTickets();
                                        "
                                        class="w-full px-3.5 py-2 text-left text-xs font-bold text-rose-600 hover:bg-rose-50 flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40"
                                    >
                                        <span class="material-symbols-outlined text-sm">delete</span>
                                        <span>Xóa</span>
                                    </button>
                                </div>
                            </div>
                        </template>

                        <!-- Actions for Tab 2: Sổ theo dõi -->
                        <template v-else>
                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'delete')"
                                type="button"
                                @click="clearHistory"
                                :disabled="existingTrips.length === 0"
                                class="h-7 px-3 bg-red-50 text-red-600 border border-red-200 text-xs font-bold rounded-[8px] hover:bg-red-100 active:scale-[0.98] transition-all flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                            >
                                <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                                Xóa
                            </button>
                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'create')"
                                type="button"
                                :disabled="loadingMulti"
                                @click="multiFileInputRef?.click()"
                                class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                                title="Import file cân (.csv/.xlsx)"
                            >
                                <span v-if="loadingMulti" class="material-symbols-outlined text-[14px] animate-spin">sync</span>
                                <span v-else class="material-symbols-outlined text-[14px]">upload_file</span>
                                {{ loadingMulti ? 'Đang đọc...' : 'Import' }}
                            </button>
                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_export', 'read')"
                                type="button"
                                @click="openHistoryExportDialog"
                                :disabled="existingTrips.length === 0 || compiling"
                                class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                                title="Chọn khoảng ngày (Ngày cân vào – Ngày cân ra) và xuất Sổ theo dõi ra Excel"
                            >
                                <span v-if="compiling" class="material-symbols-outlined text-[14px] animate-spin">sync</span>
                                <span v-else class="material-symbols-outlined text-[14px]">download</span>
                                Xuất
                            </button>
                        </template>
                    </div>
                </div>

                <!-- BẢNG TAB 1: DANH SÁCH PHIẾU CÂN (Đầy đủ cột như trước đây) -->
                <div v-if="activeMainTab === 'source'" class="flex-1 flex flex-col gap-3 min-h-0">
                    <div
                        v-if="filteredSourceTickets.length > 0"
                        class="flex-1 overflow-auto scrollbar-none border border-primary/5 rounded-[24px] min-h-0"
                    >
                        <table class="w-full text-left border-collapse text-xs font-bold min-w-[1480px] whitespace-nowrap">
                            <thead class="bg-gray-50 border-b border-gray-100 sticky top-0 z-10 text-gray-500 select-none">
                                <tr>
                                    <th class="py-2.5 px-3 w-12 text-center">STT</th>
                                    <th
                                        @click="toggleSourceSort('ticketNo')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center gap-1">
                                            <span>Số phiếu</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'ticketNo'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('orderNo')"
                                        class="py-2.5 px-3 text-center cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center justify-center gap-1">
                                            <span>Mã lệnh (Lô hàng)</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'orderNo'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('plateNumber')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center gap-1">
                                            <span>Số xe</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'plateNumber'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('customer')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center gap-1">
                                            <span>Khách hàng</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'customer'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('cargoType')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center gap-1">
                                            <span>Loại hàng</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'cargoType'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('weight1')"
                                        class="py-2.5 px-3 text-right cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center justify-end gap-1">
                                            <span>TL1 (kg)</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'weight1'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('weight2')"
                                        class="py-2.5 px-3 text-right cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center justify-end gap-1">
                                            <span>TL2 (kg)</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'weight2'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('weightNet')"
                                        class="py-2.5 px-3 text-right cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center justify-end gap-1">
                                            <span>KL hàng (kg)</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'weightNet'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('dateInStr')"
                                        class="py-2.5 px-3 text-center cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center justify-center gap-1">
                                            <span>Ngày vào</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'dateInStr'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th class="py-2.5 px-3 text-center">Giờ vào</th>
                                    <th
                                        @click="toggleSourceSort('dateOutStr')"
                                        class="py-2.5 px-3 text-center cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center justify-center gap-1">
                                            <span>Ngày ra</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'dateOutStr'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th class="py-2.5 px-3 text-center">Giờ ra</th>
                                    <th class="py-2.5 px-3 text-center">Xuất/Nhập</th>
                                    <th
                                        @click="toggleSourceSort('bargeName')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center gap-1">
                                            <span>Sà lan / Kho</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'bargeName'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th
                                        @click="toggleSourceSort('driverName')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        <div class="flex items-center gap-1">
                                            <span>Tài xế / Nguồn</span>
                                            <span class="material-symbols-outlined text-[12px] text-gray-400">
                                                {{
                                                    sourceSortKey === 'driverName'
                                                        ? sourceSortDesc
                                                            ? 'arrow_downward'
                                                            : 'arrow_upward'
                                                        : 'unfold_more'
                                                }}
                                            </span>
                                        </div>
                                    </th>
                                    <th class="py-2.5 px-3 text-center w-24">Thao tác</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-100 text-[#1e293b]/90">
                                <tr
                                    v-for="(ticket, idx) in pagedSourceTickets"
                                    :key="ticket.id || idx"
                                    class="hover:bg-gray-50 transition-colors"
                                >
                                    <td class="py-2 px-3 text-center font-bold text-gray-400">
                                        {{ (sourceCurrentPage - 1) * itemsPerPage + idx + 1 }}
                                    </td>
                                    <td class="py-2 px-3 font-semibold text-gray-700 font-mono">
                                        {{ ticket.ticketNo || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center">
                                        <span
                                            v-if="ticket.orderNo && String(ticket.orderNo).trim()"
                                            class="px-2 py-0.5 rounded-full text-xs font-mono font-black bg-teal-50 text-teal-600 border border-teal-200/70"
                                            title="Xe có Mã lệnh ➔ Dùng làm Báo cáo lô hàng"
                                        >
                                            {{ ticket.orderNo }}
                                        </span>
                                        <span v-else class="text-gray-300">-</span>
                                    </td>
                                    <td class="py-2 px-3 font-black text-gray-900 font-mono">
                                        {{ formatPlate(ticket.plateNumber) }}
                                    </td>
                                    <td class="py-2 px-3 truncate max-w-[140px] text-gray-600" :title="ticket.customer">
                                        {{ ticket.customer || '-' }}
                                    </td>
                                    <td class="py-2 px-3 truncate max-w-[130px]" :title="ticket.cargoType">
                                        {{ ticket.cargoType || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-right font-mono text-gray-700">
                                        {{ ticket.weight1 ? ticket.weight1.toLocaleString() : '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-right font-mono text-gray-700">
                                        {{ ticket.weight2 ? ticket.weight2.toLocaleString() : '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-right font-black text-primary font-mono">
                                        {{ ticket.weightNet.toLocaleString() }}
                                    </td>
                                    <td class="py-2 px-3 text-center text-gray-600 font-mono">
                                        {{ ticket.dateInStr || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center text-primary font-mono font-bold">
                                        {{ ticket.timeInStr || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center text-gray-600 font-mono">
                                        {{ ticket.dateOutStr || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center text-primary font-mono font-bold">
                                        {{ ticket.timeOutStr || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center">
                                        <span
                                            :class="[
                                                'px-2 py-0.5 rounded-full text-xs font-bold',
                                                String(ticket.direction || '').toUpperCase().includes('NHAP')
                                                    ? 'bg-primary/10 text-primary'
                                                    : 'bg-teal-50 text-teal-600'
                                            ]"
                                        >
                                            {{ ticket.direction || '-' }}
                                        </span>
                                    </td>
                                    <td class="py-2 px-3 font-bold text-[#1e293b] truncate max-w-[140px]" :title="ticket.bargeName">
                                        {{ ticket.bargeName || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-gray-500 truncate max-w-[120px]" :title="ticket.driverName">
                                        {{ ticket.driverName || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center">
                                        <div class="flex items-center justify-center gap-1.5">
                                            <button
                                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'update')"
                                                type="button"
                                                @click="openEditTicketDialog(ticket)"
                                                class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                                title="Sửa phiếu cân"
                                            >
                                                <span class="material-symbols-outlined text-xs">edit</span>
                                            </button>
                                            <button
                                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'delete')"
                                                type="button"
                                                @click="deleteTicket(ticket)"
                                                class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                                title="Xóa phiếu cân"
                                            >
                                                <span class="material-symbols-outlined text-xs">delete</span>
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <div
                        v-else
                        class="flex-1 flex flex-col items-center justify-center p-8 text-gray-400 italic text-center gap-2 border border-dashed border-gray-100 rounded-[16px]"
                    >
                        <span class="material-symbols-outlined text-4xl text-gray-300">inventory_2</span>
                        <p class="text-xs font-semibold max-w-[460px] leading-relaxed not-italic text-slate-500">
                            {{
                                csvRecords.length === 0
                                    ? 'Chưa có phiếu cân nào.'
                                    : 'Không tìm thấy phiếu cân nào khớp bộ lọc!'
                            }}
                        </p>
                    </div>

                    <!-- Source Pagination -->
                    <div class="flex items-center justify-between gap-4 pt-2 border-t border-gray-50 text-xs font-semibold text-gray-500 shrink-0">
                        <div class="flex items-center gap-4">
                            <div>
                                Tổng: <span class="font-black text-gray-700">{{ filteredSourceTickets.length }}</span> xe
                                (Có Mã lệnh: <span class="font-black text-teal-600">{{ ticketsWithOrderCount }}</span>)
                            </div>
                            <span class="w-[1px] h-3 bg-gray-200"></span>
                            <div class="flex items-center gap-1.5">
                                <span>Hiển thị:</span>
                                <select
                                    v-model.number="itemsPerPage"
                                    class="px-2 py-1 bg-white border border-gray-200 rounded-[8px] text-xs font-bold focus:outline-none focus:border-primary cursor-pointer text-gray-700"
                                >
                                    <option :value="10">10</option>
                                    <option :value="20">20</option>
                                    <option :value="50">50</option>
                                    <option :value="100">100</option>
                                </select>
                            </div>
                        </div>
                        <div class="flex items-center gap-2">
                            <template v-if="sourceTotalPages > 1">
                                <button
                                    type="button"
                                    @click="sourceCurrentPage = Math.max(1, sourceCurrentPage - 1)"
                                    :disabled="sourceCurrentPage === 1"
                                    class="size-7 rounded-lg hover:bg-gray-100 disabled:opacity-30 flex items-center justify-center text-gray-700 border border-gray-100"
                                >
                                    <span class="material-symbols-outlined text-base">chevron_left</span>
                                </button>
                                <span class="text-xs font-bold text-gray-500">
                                    Trang {{ sourceCurrentPage }} / {{ sourceTotalPages }}
                                </span>
                                <button
                                    type="button"
                                    @click="sourceCurrentPage = Math.min(sourceTotalPages, sourceCurrentPage + 1)"
                                    :disabled="sourceCurrentPage === sourceTotalPages"
                                    class="size-7 rounded-lg hover:bg-gray-100 disabled:opacity-30 flex items-center justify-center text-gray-700 border border-gray-100"
                                >
                                    <span class="material-symbols-outlined text-base">chevron_right</span>
                                </button>
                            </template>
                        </div>
                    </div>
                </div>

                <!-- BẢNG TAB 2: SỔ THEO DÕI (Giữ nguyên đầy đủ như trước đây) -->
                <div v-else class="flex-1 flex flex-col gap-3 min-h-0">
                    <div
                        v-if="filteredHistoryTrips.length > 0"
                        class="flex-1 overflow-auto scrollbar-none border border-primary/5 rounded-[24px] min-h-0"
                    >
                        <table class="w-full text-left border-collapse text-xs font-bold min-w-[1350px] whitespace-nowrap">
                            <thead class="bg-gray-50 border-b border-gray-100 sticky top-0 z-10 text-gray-500 select-none">
                                <tr>
                                    <th class="py-2.5 px-3 w-12 text-center">STT</th>
                                    <th
                                        @click="toggleHistorySort('ticketNo')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Số phiếu
                                    </th>
                                    <th
                                        @click="toggleHistorySort('orderNo')"
                                        class="py-2.5 px-3 text-center cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Mã lệnh
                                    </th>
                                    <th
                                        @click="toggleHistorySort('plateNumber')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Số xe
                                    </th>
                                    <th
                                        @click="toggleHistorySort('customer')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Khách hàng
                                    </th>
                                    <th
                                        @click="toggleHistorySort('cargoType')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Loại hàng
                                    </th>
                                    <th
                                        @click="toggleHistorySort('weight1')"
                                        class="py-2.5 px-3 text-right cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        TL1 (kg)
                                    </th>
                                    <th
                                        @click="toggleHistorySort('weight2')"
                                        class="py-2.5 px-3 text-right cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        TL2 (kg)
                                    </th>
                                    <th
                                        @click="toggleHistorySort('weightNet')"
                                        class="py-2.5 px-3 text-right cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        KL hàng (kg)
                                    </th>
                                    <th
                                        @click="toggleHistorySort('date1Obj')"
                                        class="py-2.5 px-3 text-center cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Thời gian vào
                                    </th>
                                    <th
                                        @click="toggleHistorySort('date2Obj')"
                                        class="py-2.5 px-3 text-center cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Thời gian ra
                                    </th>
                                    <th
                                        @click="toggleHistorySort('bargeName')"
                                        class="py-2.5 px-3 cursor-pointer hover:bg-gray-100 transition-colors"
                                    >
                                        Tên sà lan / Kho
                                    </th>
                                    <th class="py-2.5 px-3 text-center">Đầu cân</th>
                                    <th class="py-2.5 px-3">Ghi chú</th>
                                    <th class="py-2.5 px-3 text-center w-20">Thao tác</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-100 text-[#1e293b]/90">
                                <tr
                                    v-for="(trip, idx) in pagedHistoryTrips"
                                    :key="trip.id || trip.stt || idx"
                                    class="hover:bg-gray-50 transition-colors"
                                >
                                    <td class="py-2 px-3 text-center font-bold text-gray-400">
                                        {{ (historyCurrentPage - 1) * itemsPerPage + idx + 1 }}
                                    </td>
                                    <td class="py-2 px-3 font-semibold text-gray-700 font-mono">
                                        {{ trip.ticketNo || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center font-semibold text-teal-600 font-mono">
                                        {{ trip.orderNo || '-' }}
                                    </td>
                                    <td class="py-2 px-3 font-bold text-gray-900 font-mono">
                                        {{ formatPlate(trip.plateNumber) }}
                                    </td>
                                    <td class="py-2 px-3 truncate max-w-[140px] text-gray-600" :title="trip.customer">
                                        {{ trip.customer || '-' }}
                                    </td>
                                    <td class="py-2 px-3 truncate max-w-[120px]" :title="trip.cargoType">
                                        {{ trip.cargoType || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-right font-mono text-gray-700">
                                        {{ trip.weight1 ? trip.weight1.toLocaleString() : '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-right font-mono text-gray-700">
                                        {{ trip.weight2 ? trip.weight2.toLocaleString() : '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-right font-black text-primary font-mono">
                                        {{
                                            (
                                                trip.weightNet || (trip.weightTons ? trip.weightTons * 1000 : 0)
                                            ).toLocaleString()
                                        }}
                                    </td>
                                    <td class="py-2 px-3 text-center text-gray-500 font-mono">
                                        {{
                                            trip.date1Obj
                                                ? formatExcelDateTimeCombined(trip.date1Obj)
                                                : trip.timeStr || '-'
                                        }}
                                    </td>
                                    <td class="py-2 px-3 text-center text-gray-500 font-mono">
                                        {{ trip.date2Obj ? formatExcelDateTimeCombined(trip.date2Obj) : '-' }}
                                    </td>
                                    <td class="py-2 px-3 truncate max-w-[130px] text-gray-600" :title="trip.bargeName">
                                        {{ trip.bargeName || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center">
                                        <span
                                            v-if="AllocatorService.resolveScaleHead(trip) === 'FILE_1'"
                                            class="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-bold"
                                        >
                                            ĐC 1 · 26A
                                        </span>
                                        <span v-else class="px-2 py-0.5 rounded-full bg-teal-50 text-teal-600 text-xs font-bold">
                                            ĐC 2 · 26B
                                        </span>
                                    </td>
                                    <td class="py-2 px-3 truncate max-w-[140px] text-gray-400" :title="trip.notes">
                                        {{ trip.notes || '-' }}
                                    </td>
                                    <td class="py-2 px-3 text-center">
                                        <div class="flex items-center justify-center gap-1.5">
                                            <button
                                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'update')"
                                                type="button"
                                                @click="editHistoryTripOrderNo(trip)"
                                                class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                                title="Sửa phiếu cân & đồng bộ báo cáo"
                                            >
                                                <span class="material-symbols-outlined text-xs">edit</span>
                                            </button>
                                            <button
                                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_data_manage', 'delete')"
                                                type="button"
                                                @click="deleteHistoryTrip(trip)"
                                                class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                                title="Xóa"
                                            >
                                                <span class="material-symbols-outlined text-xs">delete</span>
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <div
                        v-else
                        class="flex-1 flex flex-col items-center justify-center p-8 text-gray-400 italic text-center gap-2 border border-dashed border-gray-100 rounded-[16px]"
                    >
                        <span class="material-symbols-outlined text-4xl text-gray-300">inventory_2</span>
                        <p class="text-xs font-semibold max-w-[320px] leading-relaxed">
                            {{
                                existingTrips.length === 0
                                    ? 'Sổ theo dõi chưa có dữ liệu.'
                                    : 'Không tìm thấy bản ghi nào khớp bộ lọc!'
                            }}
                        </p>
                    </div>

                    <!-- History Pagination -->
                    <div class="flex items-center justify-between gap-4 pt-2 border-t border-gray-50 text-xs font-semibold text-gray-500 shrink-0">
                        <div class="flex items-center gap-4">
                            <div>
                                Tổng: <span class="font-black text-gray-700">{{ filteredHistoryTrips.length }}</span>
                            </div>
                            <span class="w-[1px] h-3 bg-gray-200"></span>
                            <div class="flex items-center gap-1.5">
                                <span>Hiển thị:</span>
                                <select
                                    v-model.number="itemsPerPage"
                                    class="px-2 py-1 bg-white border border-gray-200 rounded-[8px] text-xs font-bold focus:outline-none focus:border-primary cursor-pointer text-gray-700"
                                >
                                    <option :value="10">10</option>
                                    <option :value="20">20</option>
                                    <option :value="50">50</option>
                                    <option :value="100">100</option>
                                </select>
                            </div>
                        </div>
                        <div class="flex items-center gap-2">
                            <template v-if="historyTotalPages > 1">
                                <button
                                    type="button"
                                    @click="historyCurrentPage = Math.max(1, historyCurrentPage - 1)"
                                    :disabled="historyCurrentPage === 1"
                                    class="size-7 rounded-lg hover:bg-gray-100 disabled:opacity-30 flex items-center justify-center text-gray-700 border border-gray-100"
                                >
                                    <span class="material-symbols-outlined text-base">chevron_left</span>
                                </button>
                                <span class="text-xs font-bold text-gray-500">
                                    Trang {{ historyCurrentPage }} / {{ historyTotalPages }}
                                </span>
                                <button
                                    type="button"
                                    @click="historyCurrentPage = Math.min(historyTotalPages, historyCurrentPage + 1)"
                                    :disabled="historyCurrentPage === historyTotalPages"
                                    class="size-7 rounded-lg hover:bg-gray-100 disabled:opacity-30 flex items-center justify-center text-gray-700 border border-gray-100"
                                >
                                    <span class="material-symbols-outlined text-base">chevron_right</span>
                                </button>
                            </template>
                        </div>
                    </div>
                </div>
            </div>
        </template>

        <!-- DIALOG: ADD/EDIT TICKET -->
        <Teleport to="body">
            <div
                v-if="showTicketDialog"
                class="fixed inset-0 bg-black/50 z-[120] flex items-center justify-center p-4 font-display no-print"
                @click.self="showTicketDialog = false"
            >
                <div class="bg-white rounded-[24px] soft-shadow border border-primary/5 w-full max-w-lg overflow-hidden flex flex-col">
                    <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                        <div>
                            <h3 class="text-xl font-display font-black text-[#1e293b] flex items-center gap-1.5">
                                <span class="material-symbols-outlined text-primary text-base">receipt_long</span>
                                {{ editingTicket ? 'Chỉnh sửa phiếu cân' : 'Thêm phiếu cân thủ công' }}
                            </h3>
                            <p class="text-xs text-gray-400">
                                Các xe có nhập "Mã lệnh" sẽ được đồng bộ sang Báo cáo lô hàng
                            </p>
                        </div>
                        <button
                            type="button"
                            @click="showTicketDialog = false"
                            class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                        >
                            <span class="material-symbols-outlined text-base">close</span>
                        </button>
                    </div>

                    <div class="p-5 flex flex-col gap-4 overflow-y-auto scrollbar-none max-h-[75vh]">
                        <div class="grid grid-cols-2 gap-4">
                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Số xe (Biển số) *
                                </label>
                                <input
                                    v-model="dialogTicket.plateNumber"
                                    type="text"
                                    placeholder="Ví dụ: 61H-16907"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-bold focus:outline-none uppercase"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-teal-600 uppercase tracking-wider">
                                    Mã lệnh (Ma lenh - Lô hàng)
                                </label>
                                <input
                                    v-model="dialogTicket.orderNo"
                                    type="text"
                                    placeholder="Ví dụ: 1, 2, L123..."
                                    class="px-3.5 py-2.5 rounded-2xl bg-teal-50/60 border border-teal-200 focus:border-teal-600 focus:bg-white text-xs font-mono font-bold text-teal-700 focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Số phiếu cân
                                </label>
                                <input
                                    v-model="dialogTicket.ticketNo"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Sà lan / Kho (Loai Salan)
                                </label>
                                <input
                                    v-model="dialogTicket.bargeName"
                                    type="text"
                                    placeholder="Ví dụ: KHO 4, SG 9988..."
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    KL cân lần 1 (kg)
                                </label>
                                <input
                                    v-model.number="dialogTicket.weight1"
                                    type="number"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    KL cân lần 2 (kg)
                                </label>
                                <input
                                    v-model.number="dialogTicket.weight2"
                                    type="number"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5 col-span-2">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Khối lượng hàng thực tế (Net - kg) *
                                </label>
                                <input
                                    v-model.number="dialogTicket.weightNet"
                                    type="number"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-black text-primary focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5 col-span-2">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Khách hàng
                                </label>
                                <input
                                    v-model="dialogTicket.customer"
                                    type="text"
                                    class="w-full px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5 col-span-2">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Loại hàng hóa
                                </label>
                                <input
                                    v-model="dialogTicket.cargoType"
                                    type="text"
                                    class="w-full px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Ngày cân vào (DD/MM/YYYY)
                                </label>
                                <input
                                    v-model="dialogTicket.dateInStr"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Giờ cân vào (HH:mm:ss)
                                </label>
                                <input
                                    v-model="dialogTicket.timeInStr"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Ngày cân ra (DD/MM/YYYY)
                                </label>
                                <input
                                    v-model="dialogTicket.dateOutStr"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Giờ cân ra (HH:mm:ss)
                                </label>
                                <input
                                    v-model="dialogTicket.timeOutStr"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Xuất / Nhập
                                </label>
                                <select
                                    v-model="dialogTicket.direction"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none cursor-pointer"
                                >
                                    <option value="Nhap">Nhap (File 1)</option>
                                    <option value="Xuat">Xuat (File 2)</option>
                                </select>
                            </div>

                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Tài xế / Nguồn
                                </label>
                                <input
                                    v-model="dialogTicket.driverName"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <div class="flex flex-col gap-1.5 col-span-2">
                                <label class="text-xs font-bold text-gray-500 uppercase tracking-wider">
                                    Ghi chú
                                </label>
                                <input
                                    v-model="dialogTicket.notes"
                                    type="text"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-semibold focus:outline-none"
                                />
                            </div>

                            <!-- Tùy chọn đồng bộ 3 chiều khi sửa trong Sổ theo dõi -->
                            <div v-if="editingHistoryTrip" class="col-span-2 flex flex-col gap-2 pt-1">
                                <label class="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-primary/5 border border-primary/15 cursor-pointer select-none">
                                    <input
                                        v-model="syncHistoryEditToReports"
                                        type="checkbox"
                                        class="size-4 rounded border-slate-300 text-primary focus:ring-primary cursor-pointer"
                                    />
                                    <span class="text-xs font-bold text-[#1e293b]">
                                        Tự động đồng bộ thay đổi sang các báo cáo liên quan (Tồn kho, Báo cáo lô hàng, Bãi Container)
                                    </span>
                                </label>
                                <div
                                    v-if="lockedBargeWarning.length > 0 && syncHistoryEditToReports"
                                    class="flex items-start gap-2 px-3.5 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold"
                                >
                                    <span class="material-symbols-outlined text-base shrink-0 text-rose-600">warning</span>
                                    <span>
                                        Phiếu này đang thuộc sà lan <strong>ĐÃ KHÓA</strong> ({{ lockedBargeWarning.join(', ') }}). Khi lưu sẽ cập nhật trực tiếp số liệu trong Báo cáo lô hàng.
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="px-5 py-4 bg-gray-50 border-t border-gray-100 flex items-center justify-end gap-2">
                        <button
                            type="button"
                            @click="showTicketDialog = false; editingHistoryTrip = null; lockedBargeWarning = []"
                            class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-xs transition-all cursor-pointer"
                        >
                            Hủy
                        </button>
                        <button
                            type="button"
                            :disabled="savingTicket"
                            @click="saveTicket"
                            class="px-5 py-2 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none text-xs transition-all cursor-pointer disabled:opacity-50"
                        >
                            Lưu phiếu cân
                        </button>
                    </div>
                </div>
            </div>
        </Teleport>

        <!-- DIALOG: BỘ LỌC NGÀY TRƯỚC KHI XUẤT SỔ THEO DÕI -->
        <Teleport to="body">
            <div
                v-if="showHistoryExportDialog"
                class="fixed inset-0 bg-[#1e293b]/40 backdrop-blur-sm z-[130] flex items-center justify-center p-4 font-display no-print"
                @click.self="showHistoryExportDialog = false"
            >
                <div class="bg-white rounded-[24px] soft-shadow border border-primary/5 w-full max-w-lg overflow-hidden flex flex-col">
                    <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                        <div>
                            <h3 class="text-xl font-display font-black text-[#1e293b] flex items-center gap-2">
                                <span class="material-symbols-outlined text-primary text-xl">date_range</span>
                                Xuất Sổ Theo Dõi
                            </h3>
                            <p class="text-xs text-slate-500 font-semibold mt-0.5">
                                Chọn khoảng thời gian từ Ngày cân vào đến Ngày cân ra trước khi xuất file
                            </p>
                        </div>
                        <button
                            type="button"
                            @click="showHistoryExportDialog = false"
                            class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                        >
                            <span class="material-symbols-outlined text-base">close</span>
                        </button>
                    </div>

                    <div class="p-5 flex flex-col gap-4">
                        <!-- Chọn đầu cân cần xuất -->
                        <div class="flex flex-col gap-1.5">
                            <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">
                                Đầu cân cần xuất
                            </label>
                            <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 h-9 items-center">
                                <button
                                    type="button"
                                    @click="exportScaleFilter = 'all'"
                                    :class="[
                                        'flex-1 py-1 rounded-lg text-xs font-display font-bold h-7 transition-all cursor-pointer',
                                        exportScaleFilter === 'all'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    Tất cả ({{ existingTrips.length }})
                                </button>
                                <button
                                    type="button"
                                    @click="exportScaleFilter = 'FILE_1'"
                                    :class="[
                                        'flex-1 py-1 rounded-lg text-xs font-display font-bold h-7 transition-all cursor-pointer',
                                        exportScaleFilter === 'FILE_1'
                                            ? 'bg-primary text-white shadow-soft'
                                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                                    ]"
                                >
                                    Đầu cân 1 · 26A ({{ historyScaleStats.FILE_1.count }})
                                </button>
                                <button
                                    type="button"
                                    @click="exportScaleFilter = 'FILE_2'"
                                    :class="[
                                        'flex-1 py-1 rounded-lg text-xs font-display font-bold h-7 transition-all cursor-pointer',
                                        exportScaleFilter === 'FILE_2'
                                            ? 'bg-teal-600 text-white shadow-soft'
                                            : 'text-teal-700 hover:bg-white/50'
                                    ]"
                                >
                                    Đầu cân 2 · 26B ({{ historyScaleStats.FILE_2.count }})
                                </button>
                            </div>
                        </div>

                        <!-- Bộ lọc Từ ngày (Ngày cân vào) – Đến ngày (Ngày cân ra) -->
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-primary uppercase tracking-wider flex items-center gap-1">
                                    <span class="material-symbols-outlined text-sm">login</span>
                                    Từ ngày (Ngày cân vào)
                                </label>
                                <input
                                    v-model="exportFromDate"
                                    type="date"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-primary/30 focus:bg-white text-xs font-bold text-[#1e293b] focus:outline-none"
                                />
                            </div>
                            <div class="flex flex-col gap-1.5">
                                <label class="text-xs font-bold text-teal-600 uppercase tracking-wider flex items-center gap-1">
                                    <span class="material-symbols-outlined text-sm">logout</span>
                                    Đến ngày (Ngày cân ra)
                                </label>
                                <input
                                    v-model="exportToDate"
                                    type="date"
                                    class="px-3.5 py-2.5 rounded-2xl bg-[#f1f5f9] border border-transparent focus:border-teal-600/30 focus:bg-white text-xs font-bold text-[#1e293b] focus:outline-none"
                                />
                            </div>
                        </div>

                        <!-- Chọn nhanh khoảng ngày -->
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span class="text-xs font-bold text-slate-400 mr-1">Chọn nhanh:</span>
                            <button
                                type="button"
                                @click="setExportDatePreset('today')"
                                class="h-7 px-2.5 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 transition-all cursor-pointer"
                            >
                                Hôm nay
                            </button>
                            <button
                                type="button"
                                @click="setExportDatePreset('7days')"
                                class="h-7 px-2.5 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 transition-all cursor-pointer"
                            >
                                7 ngày qua
                            </button>
                            <button
                                type="button"
                                @click="setExportDatePreset('month')"
                                class="h-7 px-2.5 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 transition-all cursor-pointer"
                            >
                                Tháng này
                            </button>
                            <button
                                type="button"
                                @click="setExportDatePreset('cycle26')"
                                class="h-7 px-2.5 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 transition-all cursor-pointer"
                                title="Kỳ tính phí 26 tháng trước đến 25 tháng này"
                            >
                                Kỳ 26–25
                            </button>
                            <button
                                type="button"
                                @click="setExportDatePreset('all')"
                                class="h-7 px-2.5 bg-slate-100 text-slate-600 border border-slate-200 text-xs font-bold rounded-[8px] hover:bg-slate-200/70 transition-all cursor-pointer"
                            >
                                Tất cả ngày
                            </button>
                        </div>

                        <!-- Thống kê xem trước trước khi xuất -->
                        <div
                            :class="[
                                'rounded-2xl p-3.5 border flex items-center justify-between gap-3',
                                exportPreviewTrips.length > 0
                                    ? 'bg-teal-50/70 border-teal-200 text-teal-800'
                                    : 'bg-rose-50/70 border-rose-200 text-rose-700'
                            ]"
                        >
                            <div class="flex items-center gap-2.5">
                                <span class="material-symbols-outlined text-xl">
                                    {{ exportPreviewTrips.length > 0 ? 'fact_check' : 'warning' }}
                                </span>
                                <div>
                                    <div class="text-xs font-display font-black">
                                        {{
                                            exportPreviewTrips.length > 0
                                                ? `Sẵn sàng xuất ${exportPreviewTrips.length.toLocaleString()} chuyến`
                                                : 'Không có chuyến nào trong khoảng ngày đã chọn'
                                        }}
                                    </div>
                                    <div class="text-xs font-semibold opacity-80">
                                        Ngày cân vào: {{ exportFromDate ? formatYmdToDmy(exportFromDate) : 'Tất cả' }}
                                        → Ngày cân ra: {{ exportToDate ? formatYmdToDmy(exportToDate) : 'Tất cả' }}
                                    </div>
                                </div>
                            </div>
                            <div class="text-right shrink-0">
                                <div class="text-xs font-bold opacity-75">Tổng KL</div>
                                <div class="text-sm font-display font-black">
                                    {{ exportPreviewWeightTons.toFixed(2) }} tấn
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="px-5 py-4 bg-gray-50 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2">
                        <button
                            type="button"
                            @click="applyExportDateFilterToTable"
                            class="px-3.5 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl hover:bg-primary/5 active:scale-95 text-xs transition-all shadow-sm cursor-pointer flex items-center gap-1"
                        >
                            <span class="material-symbols-outlined text-sm">filter_alt</span>
                            Chỉ lọc trên bảng
                        </button>
                        <div class="flex items-center gap-2">
                            <button
                                type="button"
                                @click="showHistoryExportDialog = false"
                                class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-xs transition-all cursor-pointer"
                            >
                                Hủy
                            </button>
                            <button
                                v-if="authStore.role === 'admin' || hasDetailPermission('allocator', 'al_export', 'read')"
                                type="button"
                                :disabled="exportPreviewTrips.length === 0 || compiling"
                                @click="exportHistoryTrips"
                                class="px-5 py-2 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none text-xs transition-all disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                            >
                                <span v-if="compiling" class="material-symbols-outlined text-sm animate-spin">sync</span>
                                <span v-else class="material-symbols-outlined text-sm">download</span>
                                Xuất ({{ exportPreviewTrips.length }})
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </Teleport>

        <!-- Confirm Modal -->
        <Teleport to="body">
            <div
                v-if="confirmDialog.show"
                class="fixed inset-0 z-[999] flex items-center justify-center bg-[#1e293b]/40 backdrop-blur-sm p-4 font-display"
                @click.self="confirmDialog.onCancel && confirmDialog.onCancel()"
            >
                <div class="w-full max-w-[480px] bg-white rounded-[24px] border border-gray-100 shadow-2xl p-6 flex flex-col gap-4">
                    <div class="flex items-center gap-3">
                        <div
                            class="size-10 rounded-full flex items-center justify-center shrink-0"
                            :class="[
                                confirmDialog.type === 'danger'
                                    ? 'bg-red-50 text-red-600'
                                    : confirmDialog.type === 'warning'
                                      ? 'bg-rose-50 text-rose-600'
                                      : 'bg-primary/10 text-primary'
                            ]"
                        >
                            <span class="material-symbols-outlined text-xl">
                                {{
                                    confirmDialog.type === 'danger'
                                        ? 'error'
                                        : confirmDialog.type === 'warning'
                                          ? 'warning'
                                          : 'info'
                                }}
                            </span>
                        </div>
                        <h3 class="text-sm font-black text-gray-900 leading-tight">
                            {{ confirmDialog.title }}
                        </h3>
                    </div>

                    <div class="text-xs font-semibold text-gray-700 leading-relaxed whitespace-pre-wrap max-h-[280px] overflow-y-auto pr-1">
                        {{ confirmDialog.message }}
                    </div>

                    <div class="flex items-center justify-end gap-2 pt-2 border-t border-gray-50">
                        <button
                            type="button"
                            @click="confirmDialog.onCancel && confirmDialog.onCancel()"
                            class="h-9 px-4 rounded-2xl text-xs font-bold text-gray-600 hover:bg-gray-50 border border-gray-200 cursor-pointer"
                        >
                            {{ confirmDialog.cancelText }}
                        </button>
                        <button
                            type="button"
                            @click="confirmDialog.onOk && confirmDialog.onOk()"
                            class="h-9 px-4 rounded-2xl text-xs font-bold text-white cursor-pointer"
                            :class="[
                                confirmDialog.type === 'danger'
                                    ? 'bg-red-600 hover:bg-red-700'
                                    : confirmDialog.type === 'warning'
                                      ? 'bg-rose-600 hover:bg-rose-700'
                                      : 'bg-primary hover:bg-primary/95'
                            ]"
                        >
                            {{ confirmDialog.okText }}
                        </button>
                    </div>
                </div>
            </div>
        </Teleport>

        <Teleport to="body">
            <UnknownContainerReviewModal
                :show="showUnknownContModal"
                :items="unknownContItems"
                @confirm="handleUnknownContConfirm"
                @cancel="handleUnknownContCancel"
            />
        </Teleport>
    </div>
</template>

<style scoped>
.custom-scroll::-webkit-scrollbar {
    width: 5px;
    height: 5px;
}
.custom-scroll::-webkit-scrollbar-thumb {
    background: rgba(74, 120, 194, 0.2);
    border-radius: 9999px;
}
.custom-scroll::-webkit-scrollbar-thumb:hover {
    background: rgba(74, 120, 194, 0.4);
}
</style>
