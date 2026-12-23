<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useToast } from '@/composables/useToast';
import { dbContext } from '@/services/storage/DBContext';
import { SettingsService } from '@/services/storage/SettingsService';
import { LogService } from '@/services/storage/LogService';
import { authStore, hasDetailPermission } from '@/stores/auth';

const { addToast } = useToast();

// Permissions for Vehicle Category Management
const canManageCreate = computed(() => authStore.role === 'admin' || hasDetailPermission('categories', 'cat_vehicles', 'create'));
const canManageUpdate = computed(() => authStore.role === 'admin' || hasDetailPermission('categories', 'cat_vehicles', 'update'));
const canManageDelete = computed(() => authStore.role === 'admin' || hasDetailPermission('categories', 'cat_vehicles', 'delete'));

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

function handleConfirmOk() {
    if (confirmDialog.value.onOk) {
        confirmDialog.value.onOk();
    }
}

function handleConfirmCancel() {
    if (confirmDialog.value.onCancel) {
        confirmDialog.value.onCancel();
    }
}

const syncChannel = new BroadcastChannel('allocator_sync_channel');

syncChannel.onmessage = async (event) => {
    try {
        if (event.data.type === 'vehicles') {
            const saved = await dbContext.get<Vehicle[]>('allocator_vehicles');
            if (saved && Array.isArray(saved)) {
                if (JSON.stringify(vehicles.value) !== JSON.stringify(saved)) {
                    vehicles.value = saved;
                }
            }
        }
    } catch (e) {
        console.error('Lỗi khi đồng bộ danh sách xe giữa các tab:', e);
    }
};

onUnmounted(() => {
    try {
        syncChannel.close();
    } catch (e) {
        console.error('Lỗi khi đóng sync channel:', e);
    }
});

import { VehicleService } from '@/services/excel/VehicleService';
import { WarehouseInventoryService } from '@/services/excel/WarehouseInventoryService';

interface Vehicle {
    id?: number;
    plateNumber: string;
    moocNumber: string;
    carrierName?: string;
    notes?: string;
}

function normalizePlate(plate: string): string {
    return VehicleService.normalizePlate(plate);
}

const vehicles = ref<Vehicle[]>([]);
const searchQuery = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

// Form state
const plateInput = ref('');
const moocInput = ref('');
const carrierInput = ref('');
const editingIndex = ref<number | null>(null);

const existingCarriers = computed(() => {
    const set = new Set<string>();
    vehicles.value.forEach(v => {
        const c = (v.carrierName || '').trim().toUpperCase();
        if (c) set.add(c);
    });
    return Array.from(set).sort();
});

const syncStatus = ref<'synced' | 'saving' | 'error'>('synced');
const loadingCloud = ref(false);

async function syncWithWarehouseVehicles() {
    try {
        const whMap = await WarehouseInventoryService.getVehicles();
        let changed = false;
        vehicles.value.forEach(v => {
            const key = normalizePlate(v.plateNumber);
            if (!v.carrierName && whMap[key]?.carrierName) {
                v.carrierName = whMap[key].carrierName;
                changed = true;
            }
        });
        if (changed) {
            await dbContext.set('allocator_vehicles', vehicles.value);
        }
    } catch (_) {}
}

async function loadVehiclesFromSupabase() {
    loadingCloud.value = true;
    try {
        const list = await VehicleService.getVehicles();
        if (list && list.length > 0) {
            vehicles.value = list.map(v => ({
                id: v.id,
                plateNumber: v.plateNumber,
                moocNumber: v.moocNumber,
                carrierName: v.carrierName || '',
                notes: v.notes
            }));
            await dbContext.set('allocator_vehicles', vehicles.value);
        }
        await syncWithWarehouseVehicles();
        syncStatus.value = 'synced';
    } catch (e) {
        console.warn('Lỗi khi tải danh sách xe từ Supabase:', e);
        syncStatus.value = 'error';
    } finally {
        loadingCloud.value = false;
    }
}

async function saveVehiclesToSupabase() {
    syncStatus.value = 'saving';
    try {
        const { error, carrierColumnMissing } = await VehicleService.bulkUpsertVehicles(vehicles.value);
        if (error) {
            console.warn('VehicleService.bulkUpsertVehicles error:', error);
            // Fallback to content.settings via SettingsService if table error
            const fbOk = await SettingsService.updateSettings({
                allocator_vehicles: vehicles.value
            });
            if (!fbOk) {
                syncStatus.value = 'error';
                addToast(`Lỗi lưu danh sách xe lên Database: ${error?.message || error}`, 'error');
                return;
            }
        } else if (carrierColumnMissing) {
            // Preserve carrierName in settings fallback until carrier_name migration is applied
            await SettingsService.updateSettings({
                allocator_vehicles: vehicles.value
            });
        }
        syncStatus.value = 'synced';
    } catch (e) {
        console.error('Lỗi khi lưu danh sách xe lên Supabase:', e);
        syncStatus.value = 'error';
        addToast('Lỗi đồng bộ dữ liệu đám mây!', 'error');
    }
}

// Load vehicles on mount
onMounted(async () => {
    try {
        const saved = await dbContext.get<Vehicle[]>('allocator_vehicles');
        if (saved && Array.isArray(saved)) {
            vehicles.value = saved;
        }
        await loadVehiclesFromSupabase();
    } catch (e) {
        console.error('Lỗi khi tải danh sách xe:', e);
    }
});

// Save to DB
const saveVehicles = async () => {
    try {
        await dbContext.set('allocator_vehicles', vehicles.value);
        await saveVehiclesToSupabase();

        // Đồng bộ trực tiếp danh sách xe & nhà xe sang Báo cáo tồn kho
        const whVehicles = vehicles.value
            .filter(v => v.plateNumber && v.carrierName)
            .map(v => ({
                vehiclePlate: normalizePlate(v.plateNumber),
                displayPlate: v.plateNumber,
                carrierName: (v.carrierName || '').trim()
            }));
        if (whVehicles.length > 0) {
            await WarehouseInventoryService.saveVehiclesBulk(whVehicles);
        }

        syncChannel.postMessage({ type: 'vehicles' });
    } catch (e) {
        console.error('Lỗi khi lưu danh sách xe:', e);
        addToast('Lỗi khi lưu dữ liệu xe!', 'error');
    }
};

// Filtered vehicles list
const filteredVehicles = computed(() => {
    const q = searchQuery.value.trim().toUpperCase();
    if (!q) return vehicles.value;
    return vehicles.value.filter(v => 
        v.plateNumber.toUpperCase().includes(q) || 
        v.moocNumber.toUpperCase().includes(q) ||
        (v.carrierName || '').toUpperCase().includes(q)
    );
});

// Add or edit vehicle
const handleSubmit = async () => {
    const isNew = editingIndex.value === null;
    if ((isNew && !canManageCreate.value) || (!isNew && !canManageUpdate.value)) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const plate = plateInput.value.trim().toUpperCase();
    const mooc = moocInput.value.trim().toUpperCase();
    const carrier = carrierInput.value.trim().toUpperCase();

    if (!plate) {
        addToast('Vui lòng nhập biển số xe!', 'info');
        return;
    }

    if (editingIndex.value === null) {
        // Add new
        const exists = vehicles.value.some(v => normalizePlate(v.plateNumber) === normalizePlate(plate));
        if (exists) {
            addToast('Biển số xe này đã tồn tại trong danh sách!', 'info');
            return;
        }
        vehicles.value.push({ plateNumber: plate, moocNumber: mooc, carrierName: carrier });
        addToast('Đã thêm xe mới thành công!', 'success');
        await LogService.logAction('Thêm xe', 'Thêm xe mới: ' + plate);
    } else {
        // Edit existing
        const index = editingIndex.value;
        const exists = vehicles.value.some((v, idx) => normalizePlate(v.plateNumber) === normalizePlate(plate) && idx !== index);
        if (exists) {
            addToast('Biển số xe này đã tồn tại ở dòng khác!', 'info');
            return;
        }
        const currentVehicle = vehicles.value[index];
        if (currentVehicle) {
            vehicles.value[index] = { plateNumber: plate, moocNumber: mooc, carrierName: carrier };
            addToast('Đã cập nhật thông tin xe!', 'success');
            await LogService.logAction('Sửa xe', 'Cập nhật xe: ' + plate);
        }
        editingIndex.value = null;
    }

    // Reset form & save
    plateInput.value = '';
    moocInput.value = '';
    carrierInput.value = '';
    await saveVehicles();
};

// Start edit (accept Vehicle object so search filtering never edits the wrong row)
const startEdit = (vehicle: Vehicle) => {
    if (!canManageUpdate.value) {
        addToast('Bạn không có quyền chỉnh sửa thông tin xe!', 'error');
        return;
    }
    const realIndex = vehicles.value.findIndex(
        item => normalizePlate(item.plateNumber) === normalizePlate(vehicle.plateNumber)
    );
    if (realIndex !== -1) {
        const v = vehicles.value[realIndex]!;
        plateInput.value = v.plateNumber;
        moocInput.value = v.moocNumber;
        carrierInput.value = v.carrierName || '';
        editingIndex.value = realIndex;
    }
};

// Cancel edit
const cancelEdit = () => {
    plateInput.value = '';
    moocInput.value = '';
    carrierInput.value = '';
    editingIndex.value = null;
};

// Delete vehicle (accept Vehicle object so search filtering never deletes the wrong row)
const deleteVehicle = async (vehicle: Vehicle) => {
    if (!canManageDelete.value) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const index = vehicles.value.findIndex(
        item => normalizePlate(item.plateNumber) === normalizePlate(vehicle.plateNumber)
    );
    if (index === -1) return;
    const v = vehicles.value[index];
    if (!v) return;
    const confirm = await showConfirm({
        title: 'Xóa xe khỏi danh sách',
        message: `Bạn có chắc chắn muốn xóa xe ${v.plateNumber} khỏi danh sách?`,
        type: 'danger',
        okText: 'Xóa',
        cancelText: 'Hủy'
    });
    if (confirm) {
        vehicles.value.splice(index, 1);
        await VehicleService.deleteVehicle(v.plateNumber);
        await saveVehicles();
        addToast('Đã xóa xe khỏi danh sách!', 'info');
        await LogService.logAction('Xóa xe', 'Xóa xe: ' + v.plateNumber);
        if (editingIndex.value === index) {
            cancelEdit();
        } else if (editingIndex.value !== null && editingIndex.value > index) {
            editingIndex.value--;
        }
    }
};

// Clear all
const clearAll = async () => {
    if (!canManageDelete.value) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const confirm = await showConfirm({
        title: 'Xóa sạch danh sách xe',
        message: 'Bạn có chắc chắn muốn xóa SẠCH toàn bộ danh sách xe không? Hành động này không thể hoàn tác!',
        type: 'danger',
        okText: 'Xóa sạch',
        cancelText: 'Hủy'
    });
    if (confirm) {
        vehicles.value = [];
        editingIndex.value = null;
        plateInput.value = '';
        moocInput.value = '';
        carrierInput.value = '';
        await VehicleService.clearAllVehicles();
        await saveVehicles();
        addToast('Đã xóa sạch danh sách xe!', 'info');
        await LogService.logAction('Xóa tất cả xe', 'Xóa sạch danh sách xe');
    }
};

// Import Excel
const triggerImport = () => {
    if (!canManageCreate.value) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    if (fileInput.value) {
        fileInput.value.click();
    }
};

const handleImportExcel = async (e: Event) => {
    if (!canManageCreate.value) {
        addToast('Bạn không có quyền thực hiện thao tác này!', 'error');
        return;
    }
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;
    try {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        const arrayBuffer = await file.arrayBuffer();
        await workbook.xlsx.load(arrayBuffer);
        const worksheet = workbook.worksheets[0];
        if (!worksheet) {
            addToast('Không tìm thấy sheet nào trong file Excel!', 'error');
            return;
        }

        const cellToText = (val: any): string => {
            if (val == null) return '';
            if (typeof val === 'object') {
                if (Array.isArray(val.richText)) {
                    return val.richText.map((r: any) => r.text || '').join('').trim();
                }
                if (val.result != null) return String(val.result).trim();
                if (val.text != null) return String(val.text).trim();
                return '';
            }
            return String(val).trim();
        };

        const stripAccents = (s: string) =>
            s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toUpperCase();

        // Auto-detect header row & column indices (handles files with or without leading STT column)
        let headerRowNum = 1;
        let plateCol = 1;
        let moocCol = 2;
        let carrierCol = 3;

        for (let r = 1; r <= Math.min(5, worksheet.rowCount); r++) {
            const row = worksheet.getRow(r);
            let foundPlate = -1;
            let foundMooc = -1;
            let foundCarrier = -1;
            for (let c = 1; c <= Math.min(10, row.cellCount || 6); c++) {
                const h = stripAccents(cellToText(row.getCell(c).value));
                if (!h) continue;
                if (foundPlate === -1 && (h.includes('SO XE') || h.includes('BIEN SO') || h.includes('DAU KEO') || h.includes('PLATE') || h.includes('TRUCK'))) {
                    foundPlate = c;
                } else if (foundMooc === -1 && (h.includes('MOOC') || h.includes('MOÓC') || h.includes('TRAILER'))) {
                    foundMooc = c;
                } else if (foundCarrier === -1 && (h.includes('NHA XE') || h.includes('VAN TAI') || h.includes('CARRIER'))) {
                    foundCarrier = c;
                }
            }
            if (foundPlate !== -1) {
                headerRowNum = r;
                plateCol = foundPlate;
                moocCol = foundMooc !== -1 ? foundMooc : plateCol + 1;
                carrierCol = foundCarrier !== -1 ? foundCarrier : moocCol + 1;
                break;
            }
        }

        let importedCount = 0;
        let updatedCount = 0;

        worksheet.eachRow((row, rowNumber) => {
            if (rowNumber <= headerRowNum) return; // Bỏ qua tiêu đề
            const rawPlateText = cellToText(row.getCell(plateCol).value).toUpperCase();
            if (!rawPlateText) return;

            let plate = rawPlateText;
            let mooc = cellToText(row.getCell(moocCol).value).toUpperCase();
            const carrier = cellToText(row.getCell(carrierCol).value).toUpperCase();

            // Tự động tách biển gộp dạng "61H-16907/61RM-00779" thành Đầu kéo + Số mooc
            if (plate.includes('/')) {
                const parts = plate.split('/').map(s => s.trim()).filter(Boolean);
                if (parts.length >= 2) {
                    plate = parts[0]!;
                    if (!mooc) mooc = parts[1]!;
                }
            }

            // Tự động bỏ qua dòng ví dụ từ file mẫu (VD) nếu người dùng quên xóa
            if (/\((VD|M[AẪ]U)\)/i.test(rawPlateText)) return;

            const normPlate = normalizePlate(plate);
            if (!normPlate || normPlate === 'SOXE' || normPlate === 'BIENSOXE') return;

            const existingIdx = vehicles.value.findIndex(v => normalizePlate(v.plateNumber) === normPlate);
            if (existingIdx !== -1) {
                const existingVehicle = vehicles.value[existingIdx];
                if (existingVehicle) {
                    if (mooc) existingVehicle.moocNumber = mooc;
                    if (carrier) existingVehicle.carrierName = carrier;
                    updatedCount++;
                }
            } else {
                vehicles.value.push({ plateNumber: plate, moocNumber: mooc, carrierName: carrier });
                importedCount++;
            }
        });

        await saveVehicles();
        addToast(`Đã nhập xong! Thêm mới: ${importedCount}, Cập nhật: ${updatedCount}`, 'success');
        await LogService.logAction('Import xe', `Import Excel: ${importedCount} mới, ${updatedCount} cập nhật`);
    } catch (err) {
        console.error(err);
        addToast('Có lỗi xảy ra khi đọc tệp Excel!', 'error');
    } finally {
        target.value = '';
    }
};

// Download Excel template (3 columns: Số xe, Số mooc, Nhà xe)
const handleDownloadTemplate = async () => {
    try {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Danh sách xe');

        worksheet.columns = [
            { header: 'Số xe', key: 'plateNumber', width: 22 },
            { header: 'Số mooc', key: 'moocNumber', width: 22 },
            { header: 'Nhà xe', key: 'carrierName', width: 28 }
        ];

        const thinBorder = {
            top: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } }
        };

        const headerRow = worksheet.getRow(1);
        headerRow.height = 28;
        headerRow.eachCell((cell) => {
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FF4A78C2' }
            };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            cell.border = thinBorder;
        });

        // 2 dòng ví dụ minh họa (hệ thống tự bỏ qua dòng có "(VD)" khi import nếu người dùng quên xóa)
        const sampleRows = [
            { plateNumber: '61H-16907 (VD)', moocNumber: '61RM-00779', carrierName: 'LQP' },
            { plateNumber: '60H-47796 (VD)', moocNumber: '', carrierName: 'KHANG QUÂN' }
        ];
        sampleRows.forEach((sample) => {
            const r = worksheet.addRow(sample);
            r.height = 22;
            r.eachCell({ includeEmpty: true }, (cell) => {
                cell.font = { italic: true, color: { argb: 'FF64748B' }, size: 11 };
                cell.alignment = { vertical: 'middle' };
                cell.border = thinBorder;
            });
        });

        worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Mau_Danh_Sach_Xe.xlsx';
        a.click();
        window.URL.revokeObjectURL(url);
        addToast('Đã tải file Excel mẫu (Mau_Danh_Sach_Xe.xlsx)!', 'success');
    } catch (err) {
        console.error(err);
        addToast('Lỗi khi tạo file Excel mẫu!', 'error');
    }
};

// Export Excel
const handleExportExcel = async () => {
    if (vehicles.value.length === 0) {
        addToast('Danh sách trống, không có gì để xuất!', 'info');
        return;
    }
    try {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Danh sách xe');

        worksheet.columns = [
            { header: 'Biển số xe', key: 'plateNumber', width: 20 },
            { header: 'Số mooc', key: 'moocNumber', width: 20 },
            { header: 'Nhà xe', key: 'carrierName', width: 28 }
        ];

        // Format header
        const headerRow = worksheet.getRow(1);
        headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF10B981' } // Emerald green
        };

        vehicles.value.forEach(v => {
            worksheet.addRow({
                plateNumber: v.plateNumber,
                moocNumber: v.moocNumber,
                carrierName: v.carrierName || ''
            });
        });

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `danh_sach_xe_${new Date().toISOString().slice(0, 10)}.xlsx`;
        link.click();
        window.URL.revokeObjectURL(url);
        addToast('Xuất tệp Excel thành công!', 'success');
        await LogService.logAction('Xuất Excel xe', 'Xuất danh sách xe ra Excel');
    } catch (err) {
        console.error(err);
        addToast('Có lỗi xảy ra khi xuất Excel!', 'error');
    }
};
</script>

<template>
    <div class="w-full h-full flex-1 flex flex-col gap-5 min-h-0 bg-white rounded-3xl p-6 border border-primary/5 shadow-soft">
        
        <!-- Header Section -->
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 pb-4 shrink-0">
            <div>
                <h3 class="text-xl font-display font-black text-primary flex items-center gap-2">
                    <span class="material-symbols-outlined text-2xl">local_shipping</span>
                    Danh sách xe
                </h3>
                <p class="text-xs text-slate-500 font-semibold mt-1">
                    Quản lý danh sách biển số xe, số mooc và nhà xe vận tải tương ứng. Tổng cộng: 
                    <span class="text-teal-600 font-bold font-mono">{{ vehicles.length }}</span> xe.
                </p>
            </div>
            
            <!-- Actions buttons -->
            <div class="flex items-center gap-2 flex-wrap">
                <input 
                    type="file" 
                    ref="fileInput" 
                    @change="handleImportExcel" 
                    accept=".xlsx" 
                    class="hidden" 
                />
                
                <button 
                    v-if="canManageCreate"
                    @click="handleDownloadTemplate"
                    class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer"
                    title="Tải file Excel mẫu (Số xe, Số mooc, Nhà xe)"
                >
                    <span class="material-symbols-outlined text-sm font-bold">description</span>
                    Tải file mẫu
                </button>

                <button 
                    v-if="canManageCreate"
                    @click="triggerImport"
                    class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer"
                >
                    <span class="material-symbols-outlined text-sm font-bold">upload_file</span>
                    Nhập Excel
                </button>
                
                <button 
                    @click="handleExportExcel"
                    class="h-7 px-3 bg-primary text-white border border-primary text-xs font-bold rounded-[8px] hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-1.5"
                >
                    <span class="material-symbols-outlined text-sm font-bold">download</span>
                    Xuất Excel
                </button>
                
                <button 
                    v-if="vehicles.length > 0 && canManageDelete"
                    @click="clearAll"
                    class="h-7 px-3 bg-red-50 text-red-600 border border-red-200 text-xs font-bold rounded-[8px] hover:bg-red-100 active:scale-[0.98] transition-all flex items-center gap-1.5"
                >
                    <span class="material-symbols-outlined text-sm font-bold">delete_forever</span>
                    Xóa sạch
                </button>
            </div>
        </div>

        <!-- Add/Edit form + Search in 1 row grid -->
        <div class="grid grid-cols-1 lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)] gap-6 flex-1 min-h-0">
            
            <!-- Form Card -->
            <div v-if="canManageCreate || canManageUpdate" class="bg-white p-5 rounded-2xl border border-gray-100 shadow-sm flex flex-col gap-4 self-start">
                <h4 class="text-xs font-black text-primary flex items-center gap-1.5">
                    <span class="material-symbols-outlined text-base">{{ editingIndex !== null ? 'edit_note' : 'add_circle' }}</span>
                    {{ editingIndex !== null ? 'Cập nhật thông tin xe' : 'Thêm xe mới' }}
                </h4>
                
                <form @submit.prevent="handleSubmit" class="flex flex-col gap-3">
                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">Biển số xe *</label>
                        <input 
                            type="text" 
                            v-model="plateInput"
                            placeholder="Ví dụ: 29C-12345"
                            required
                            class="w-full px-3.5 py-2.5 bg-white border border-gray-200 rounded-2xl text-xs font-semibold text-[#1e293b] focus:outline-none focus:border-primary transition-all font-mono"
                        />
                    </div>
                    
                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">Số mooc</label>
                        <input 
                            type="text" 
                            v-model="moocInput"
                            placeholder="Ví dụ: 29R-01234"
                            class="w-full px-3.5 py-2.5 bg-white border border-gray-200 rounded-2xl text-xs font-semibold text-[#1e293b] focus:outline-none focus:border-primary transition-all font-mono"
                        />
                    </div>
                    
                    <div class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-slate-500 uppercase tracking-wider">Nhà xe / Đơn vị vận tải</label>
                        <input 
                            type="text" 
                            v-model="carrierInput"
                            list="carrier-datalist"
                            placeholder="Ví dụ: NGUYÊN NGỌC, TẤN PHÁT..."
                            class="w-full px-3.5 py-2.5 bg-white border border-gray-200 rounded-2xl text-xs font-semibold text-[#1e293b] focus:outline-none focus:border-primary transition-all uppercase font-bold"
                        />
                        <datalist id="carrier-datalist">
                            <option v-for="c in existingCarriers" :key="c" :value="c" />
                        </datalist>
                    </div>
                    
                    <div class="flex items-center gap-2 mt-2">
                        <button 
                            type="submit"
                            class="flex-1 py-2.5 bg-primary text-white font-bold rounded-full text-xs shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all"
                        >
                            {{ editingIndex !== null ? 'Cập nhật' : 'Thêm mới' }}
                        </button>
                        
                        <button 
                            v-if="editingIndex !== null"
                            type="button"
                            @click="cancelEdit"
                            class="px-4 py-2.5 bg-[#f1f5f9] hover:bg-slate-200 text-[#1e293b] font-bold rounded-2xl text-xs transition-all"
                        >
                            Hủy
                        </button>
                    </div>
                </form>
            </div>

            <!-- Table & Search Card -->
            <div :class="(canManageCreate || canManageUpdate) ? 'lg:col-span-2' : 'lg:col-span-3'" class="bg-white p-5 rounded-2xl border border-gray-100 shadow-sm flex flex-col gap-4 h-full min-h-0">
                <!-- Search bar -->
                <div class="relative w-full shrink-0">
                    <span class="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">search</span>
                    <input 
                        type="text" 
                        v-model="searchQuery" 
                        placeholder="Tìm theo biển số xe, số mooc hoặc nhà xe..." 
                        class="w-full h-7 pl-8 pr-3 bg-white border border-slate-200 rounded-[8px] text-xs font-semibold text-[#1e293b] focus:outline-none focus:border-primary transition-all"
                    />
                </div>

                <!-- Vehicles Table -->
                <div class="flex-1 min-h-0 flex flex-col bg-white rounded-[24px] border border-primary/5 shadow-sm overflow-hidden">
                    <div class="flex-1 min-h-0 overflow-auto scrollbar-none">
                        <table class="w-full text-left border-collapse text-xs font-semibold whitespace-nowrap">
                            <thead class="bg-gray-50 border-b border-gray-100 sticky top-0 z-10 text-xs text-gray-500 uppercase tracking-wider select-none">
                                <tr>
                                    <th class="px-4 py-3 text-center w-14">STT</th>
                                    <th class="px-4 py-3">Biển số xe</th>
                                    <th class="px-4 py-3">Số mooc</th>
                                    <th class="px-4 py-3">Nhà xe</th>
                                    <th v-if="canManageUpdate || canManageDelete" class="px-4 py-3 text-center w-24">Thao tác</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-50">
                                <tr 
                                    v-for="(v, index) in filteredVehicles" 
                                    :key="v.plateNumber"
                                    :class="['hover:bg-primary/[0.02] transition-colors', editingIndex === index ? 'bg-primary/[0.04]' : '']"
                                >
                                    <td class="px-4 py-3 text-center text-gray-400 font-mono font-bold">{{ index + 1 }}</td>
                                    <td class="px-4 py-3 text-primary font-mono font-black select-all">{{ v.plateNumber }}</td>
                                    <td class="px-4 py-3 font-mono select-all">
                                        <span v-if="v.moocNumber" class="text-primary font-bold">{{ v.moocNumber }}</span>
                                        <span v-else class="text-gray-400 italic font-normal text-xs">Chưa cấu hình</span>
                                    </td>
                                    <td class="px-4 py-3 font-semibold select-all">
                                        <span v-if="v.carrierName" class="px-2 py-0.5 rounded-md bg-teal-50 text-teal-700 border border-teal-200/80 font-bold text-xs">
                                            {{ v.carrierName }}
                                        </span>
                                        <span v-else class="text-gray-400 italic font-normal text-xs">Chưa gán</span>
                                    </td>
                                    <td v-if="canManageUpdate || canManageDelete" class="px-4 py-3 text-center">
                                        <div class="flex items-center justify-center gap-1.5">
                                            <button v-if="canManageUpdate"
                                                @click="startEdit(v)"
                                                class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95"
                                                title="Sửa thông tin"
                                            >
                                                <span class="material-symbols-outlined text-[12px]">edit</span>
                                            </button>
                                            <button v-if="canManageDelete"
                                                @click="deleteVehicle(v)"
                                                class="size-8 rounded-full bg-red-50 hover:bg-red-100 text-red-500 flex items-center justify-center transition-all active:scale-95"
                                                title="Xóa xe"
                                            >
                                                <span class="material-symbols-outlined text-[12px]">delete</span>
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                                <tr v-if="filteredVehicles.length === 0">
                                    <td colspan="4" class="px-4 py-8 text-center text-gray-400 italic">
                                        Không tìm thấy xe nào phù hợp
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

        </div>
        
        <!-- Premium Custom Confirm Modal -->
        <Teleport to="body">
        <Transition
            enter-active-class="transition duration-200 ease-out"
            enter-from-class="opacity-0"
            enter-to-class="opacity-100"
            leave-active-class="transition duration-150 ease-in"
            leave-from-class="opacity-100"
            leave-to-class="opacity-0"
        >
            <div 
                v-if="confirmDialog.show" 
                class="fixed inset-0 z-[999] flex items-center justify-center bg-[#1e293b]/40 backdrop-blur-sm p-4"
                @click.self="handleConfirmCancel"
            >
                <div 
                    class="w-full max-w-[480px] bg-white rounded-[24px] border border-gray-100 shadow-2xl p-6 flex flex-col gap-4 transform transition-all scale-100"
                >
                    <!-- Header -->
                    <div class="flex items-center gap-3">
                        <div 
                            class="size-10 rounded-full flex items-center justify-center"
                            :class="[
                                confirmDialog.type === 'danger' ? 'bg-rose-50 text-rose-600' :
                                confirmDialog.type === 'warning' ? 'bg-rose-50 text-rose-600' :
                                confirmDialog.type === 'success' ? 'bg-teal-50 text-teal-600' :
                                'bg-primary/10 text-primary'
                            ]"
                        >
                            <span class="material-symbols-outlined text-xl">
                                {{ 
                                    confirmDialog.type === 'danger' ? 'error' :
                                    confirmDialog.type === 'warning' ? 'warning' :
                                    confirmDialog.type === 'success' ? 'check_circle' :
                                    'info'
                                }}
                            </span>
                        </div>
                        <h3 class="text-xl font-display font-black text-[#1e293b] leading-tight">
                            {{ confirmDialog.title }}
                        </h3>
                    </div>
                    
                    <!-- Message Content -->
                    <div class="text-xs font-semibold text-slate-600 leading-relaxed whitespace-pre-wrap max-h-[300px] overflow-y-auto scrollbar-none pr-1">
                        {{ confirmDialog.message }}
                    </div>
                    
                    <!-- Footer Buttons -->
                    <div class="flex items-center justify-end gap-2 pt-2 border-t border-gray-50">
                        <button 
                            @click="handleConfirmCancel"
                            class="h-9 px-4 rounded-2xl text-xs font-bold text-slate-500 hover:bg-[#f1f5f9] active:scale-95 transition-all border border-slate-200"
                        >
                            {{ confirmDialog.cancelText }}
                        </button>
                        <button 
                            @click="handleConfirmOk"
                            class="h-9 px-4 rounded-2xl text-xs font-bold text-white active:scale-95 transition-all"
                            :class="[
                                confirmDialog.type === 'danger' ? 'bg-rose-600 hover:bg-rose-700' :
                                confirmDialog.type === 'warning' ? 'bg-rose-600 hover:bg-rose-700' :
                                confirmDialog.type === 'success' ? 'bg-teal-600 hover:bg-teal-700' :
                                'bg-primary hover:bg-[#3b5e9c]'
                            ]"
                        >
                            {{ confirmDialog.okText }}
                        </button>
                    </div>
                </div>
            </div>
        </Transition>
        </Teleport>
    </div>
</template>
