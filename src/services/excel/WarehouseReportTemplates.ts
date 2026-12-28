import type {
    ReportCustomerKey,
    ReportSheetKey,
    ReportColumnItem,
    ReportColumnMeta,
    CustomerReportTemplateConfig
} from '@/types/excel';

export const ALL_REPORT_SHEET_KEYS: ReportSheetKey[] = [
    'import',
    'export',
    'direct',
    'portDust',
    'final'
];

export interface SheetColumnLayout {
    colLetters: Partial<Record<string, string>>;
    colIndices: Partial<Record<string, number>>;
    dataStartRow: number;
    lastDataRow: number;
    colCount: number;
}

/**
 * Convert 1-based Excel column index to column letter(s) (1 -> 'A', 26 -> 'Z', 27 -> 'AA').
 */
export function colIndexToLetter(colIndex: number): string {
    let s = '';
    let n = Math.max(1, Math.floor(colIndex));
    while (n > 0) {
        const m = (n - 1) % 26;
        s = String.fromCharCode(65 + m) + s;
        n = Math.floor((n - m) / 26);
    }
    return s;
}

function normalizeCustomerNameForKey(name?: string | null): string {
    return (name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Resolve canonical ReportCustomerKey from warehouseId/mode and optional custom customer name.
 */
export function resolveReportCustomerKey(
    warehouseId: string,
    customerFilter?: string | null
): ReportCustomerKey {
    const cleanedCustom = normalizeCustomerNameForKey(customerFilter);
    if (cleanedCustom) {
        return `CUSTOM:${cleanedCustom}`;
    }
    const cleanWh = normalizeCustomerNameForKey(warehouseId);
    if (cleanWh === 'KHO 4 - BK' || cleanWh === 'KHO_4_BK' || cleanWh.includes('BACH KHOA')) {
        return 'KHO_4_BK';
    }
    if (cleanWh === 'KHO 4' || cleanWh === 'KHO_4' || cleanWh.includes('EASTWOOD')) {
        return 'KHO_4';
    }
    return 'KHO_123';
}

const SINGLE_IMPORT_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 7.4 },
    { key: 'reportDate', uiLabel: 'Ngày nhập', excelHeader: 'Ngày nhập\nDate', width: 17.1, requiredForFormula: true },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 17.6 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 15.1 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 18.2 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 18.3 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 17.4, requiredForFormula: true },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 14.1 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 12.8 },
    { key: 'factoryWeight', uiLabel: 'Cân nhà máy', excelHeader: 'Cân Nhà Máy', width: 17.9, requiredForFormula: true },
    { key: 'weightDiff', uiLabel: 'Chênh lệch', excelHeader: 'Chênh lệch', width: 13.9 },
    { key: 'sourceOrRemark', uiLabel: 'Ghi chú (Nguồn)', excelHeader: 'Ghi chú', width: 21 },
    { key: 'rawNote', uiLabel: 'Ghi chú 2', excelHeader: 'Ghi chú 2', width: 50.6 },
    { key: 'carrierName', uiLabel: 'Nhà xe', excelHeader: 'Nhà xe', width: 12 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const SINGLE_EXPORT_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 8 },
    { key: 'reportDate', uiLabel: 'Ngày xuất', excelHeader: 'Ngày xuất\n(Date)', width: 17.1, requiredForFormula: true },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 15.1 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 12.8 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 16.3 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 15.8 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 18, requiredForFormula: true },
    { key: 'flowDirection', uiLabel: 'Nhập/Xuất', excelHeader: 'Nhập/Xuất (In/Out)', width: 15.1 },
    { key: 'warehouse', uiLabel: 'Kho', excelHeader: 'Kho (Warehouse)', width: 17.4 },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 17.3 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 15.2 },
    { key: 'bargeInfo', uiLabel: 'Sà lan', excelHeader: 'Salan', width: 41.1 },
    { key: 'vesselName', uiLabel: 'Tàu', excelHeader: 'Tàu', width: 19.7 },
    { key: 'rawNote', uiLabel: 'Ghi chú', excelHeader: 'Ghi chú', width: 46.4 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const SINGLE_DIRECT_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 10.7 },
    { key: 'reportDate', uiLabel: 'Ngày nhập', excelHeader: 'Ngày nhập\nDate', width: 13.3, requiredForFormula: true },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 19.8 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 20.3 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 16.3 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 16 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 16.4, requiredForFormula: true },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 19.8 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 17.1 },
    { key: 'factoryWeight', uiLabel: 'Cân nhà máy', excelHeader: 'Cân Nhà Máy', width: 20.6, requiredForFormula: true },
    { key: 'weightDiff', uiLabel: 'Chênh lệch', excelHeader: 'Chênh lệch', width: 14.7 },
    { key: 'bargeInfo', uiLabel: 'Ghi chú (Sà lan)', excelHeader: 'Ghi chú', width: 40 },
    { key: 'sourceOrRemark', uiLabel: 'Nơi nhận', excelHeader: 'Nơi nhận', width: 21.9 },
    { key: 'vesselName', uiLabel: 'Tàu', excelHeader: 'Tàu', width: 18.6 },
    { key: 'carrierName', uiLabel: 'Nhà xe', excelHeader: 'Nhà xe', width: 16 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const PORT_DUST_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 8 },
    { key: 'reportDate', uiLabel: 'Ngày xuất', excelHeader: 'Ngày xuất\n(Date)', width: 14.44 },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 15.11 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 12.78 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 16.33 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 15.78 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 18, requiredForFormula: true },
    { key: 'flowDirection', uiLabel: 'Nhập/Xuất', excelHeader: 'Nhập/Xuất (In/Out)', width: 15.11 },
    { key: 'warehouse', uiLabel: 'Kho', excelHeader: 'Kho (Warehouse)', width: 17.44 },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 17.33 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 15.22 },
    { key: 'bargeInfo', uiLabel: 'Sà lan', excelHeader: 'Salan', width: 32.66 },
    { key: 'rawNote', uiLabel: 'Ghi chú', excelHeader: 'Ghi chú', width: 15.78 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const EASTWOOD_FINAL_COLUMNS: ReportColumnMeta[] = [
    { key: 'reportDate', uiLabel: 'Ngày', excelHeader: 'Ngày\nDate', width: 24.4, requiredForFormula: true },
    { key: 'importWeight', uiLabel: 'Trọng lượng nhập', excelHeader: 'Trọng lượng nhập \nImported weight', width: 21.8, requiredForFormula: true },
    { key: 'exportWeight', uiLabel: 'Trọng lượng xuất', excelHeader: 'Trọng lượng xuất \nExported weight', width: 22.8, requiredForFormula: true },
    { key: 'closingStock', uiLabel: 'Tồn cuối', excelHeader: 'Tồn cuối \nStock', width: 24.7 },
    { key: 'remark', uiLabel: 'Ghi chú', excelHeader: 'Ghi chú\nRemarks ', width: 27.9 }
];

const SINGLE_WITH_DIRECT_FINAL_COLUMNS: ReportColumnMeta[] = [
    { key: 'reportDate', uiLabel: 'Ngày', excelHeader: 'Ngày\nDate', width: 24.4, requiredForFormula: true },
    { key: 'importWeight', uiLabel: 'Trọng lượng nhập', excelHeader: 'Trọng lượng nhập \nImported weight', width: 21.8, requiredForFormula: true },
    { key: 'exportWeight', uiLabel: 'Trọng lượng xuất', excelHeader: 'Trọng lượng xuất \nExported weight', width: 22.8, requiredForFormula: true },
    { key: 'closingStock', uiLabel: 'Tồn cuối', excelHeader: 'Tồn cuối \nStock', width: 24.7 },
    { key: 'directWeight', uiLabel: 'Xá thẳng', excelHeader: 'Xá thẳng', width: 24.7 },
    { key: 'remark', uiLabel: 'Ghi chú', excelHeader: 'Ghi chú\nRemarks ', width: 27.9 }
];

const GBD_IMPORT_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 6.8 },
    { key: 'reportDate', uiLabel: 'Ngày nhập', excelHeader: 'Ngày nhập\nDate', width: 17.3, requiredForFormula: true },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 16.4 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 13.4 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 14.7 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 14.3 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 16.4, requiredForFormula: true },
    { key: 'flowDirection', uiLabel: 'Nhập/Xuất', excelHeader: 'Nhập/Xuất (In/Out)', width: 13.8 },
    { key: 'warehouse', uiLabel: 'Kho', excelHeader: 'Kho (Warehouse)', width: 14.7 },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 17.1 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 14.8 },
    { key: 'factoryWeight', uiLabel: 'Cân nhà máy', excelHeader: 'Cân nhà máy', width: 17.3, requiredForFormula: true },
    { key: 'weightDiff', uiLabel: 'Chênh lệch', excelHeader: 'Chênh lệch', width: 15.3 },
    { key: 'sourceOrRemark', uiLabel: 'Nơi nhận', excelHeader: 'Nơi Nhận', width: 28.9 },
    { key: 'originWarehouseName', uiLabel: 'Tên kho', excelHeader: 'TÊN KHO', width: 21.1 },
    { key: 'originArea', uiLabel: 'Khu vực', excelHeader: 'KHU VỰC', width: 19.4 },
    { key: 'carrierName', uiLabel: 'Nhà xe', excelHeader: 'Nhà xe', width: 14.1 },
    { key: 'rawNote', uiLabel: 'Ghi chú', excelHeader: 'Ghi chú', width: 27.8 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const GBD_EXPORT_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 8.6 },
    { key: 'reportDate', uiLabel: 'Ngày xuất', excelHeader: 'Ngày xuất\nDate', width: 14.4, requiredForFormula: true },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 15.8 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 18.3 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 20.4 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 20.1 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 16.1, requiredForFormula: true },
    { key: 'flowDirection', uiLabel: 'Nhập/Xuất', excelHeader: 'Nhập/Xuất (In/Out)', width: 18.3 },
    { key: 'warehouse', uiLabel: 'Kho', excelHeader: 'Kho (Warehouse)', width: 20.4 },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 16.3 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 18.9 },
    { key: 'bargeInfo', uiLabel: 'Sà lan', excelHeader: 'Salan', width: 31.8 },
    { key: 'vesselName', uiLabel: 'Tàu', excelHeader: 'Tàu', width: 26.8 },
    { key: 'carrierName', uiLabel: 'Nhà xe', excelHeader: 'Nhà xe', width: 13.3 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const GBD_DIRECT_COLUMNS: ReportColumnMeta[] = [
    { key: 'stt', uiLabel: 'STT', excelHeader: 'STT (No)', width: 5.7 },
    { key: 'soPhieu', uiLabel: 'Số phiếu', excelHeader: 'Số phiếu (Serial)', width: 15.8 },
    { key: 'vehiclePlate', uiLabel: 'Số xe', excelHeader: 'Số xe (Truck no)', width: 13 },
    { key: 'reportDate', uiLabel: 'Ngày xuất', excelHeader: 'Ngày xuất\nDate', width: 17.1 },
    { key: 'grossWeight', uiLabel: 'Trọng lượng vào', excelHeader: 'T.Lượng vào (Weight in)', width: 13.4 },
    { key: 'tareWeight', uiLabel: 'Trọng lượng ra', excelHeader: 'T.Lượng ra (Weight out)', width: 13 },
    { key: 'netWeight', uiLabel: 'Trọng lượng hàng', excelHeader: 'T.Lượng hàng (N.Weight)', width: 15.7, requiredForFormula: true },
    { key: 'flowDirection', uiLabel: 'Nhập/Xuất', excelHeader: 'Nhập/Xuất (In/Out)', width: 13.4 },
    { key: 'warehouse', uiLabel: 'Kho', excelHeader: 'Kho (Warehouse)', width: 13.4 },
    { key: 'weighInTime', uiLabel: 'Giờ cân vào', excelHeader: 'Ngày cân vào', width: 13.3 },
    { key: 'weighOutTime', uiLabel: 'Giờ cân ra', excelHeader: 'Ngày cân ra', width: 14.1 },
    { key: 'factoryWeight', uiLabel: 'Cân nhà máy', excelHeader: 'Cân nhà máy', width: 17.9, requiredForFormula: true },
    { key: 'weightDiff', uiLabel: 'Chênh lệch', excelHeader: 'Chênh lệch', width: 15.4 },
    { key: 'bargeInfo', uiLabel: 'Sà lan', excelHeader: 'Salan', width: 17.2 },
    { key: 'sourceOrRemark', uiLabel: 'Nơi nhận', excelHeader: 'Nơi Nhận', width: 28.9 },
    { key: 'originWarehouseName', uiLabel: 'Tên kho', excelHeader: 'Tên Kho', width: 23.4 },
    { key: 'originArea', uiLabel: 'Khu vực', excelHeader: 'Khu Vực', width: 20.9 },
    { key: 'vesselName', uiLabel: 'Tàu', excelHeader: 'Tàu', width: 24.4 },
    { key: 'carrierName', uiLabel: 'Nhà xe', excelHeader: 'Nhà xe', width: 20 },
    { key: 'cargoType', uiLabel: 'Loại hàng', excelHeader: 'Loại hàng', width: 22 }
];

const GBD_FINAL_COLUMNS: ReportColumnMeta[] = [
    { key: 'reportDate', uiLabel: 'Ngày', excelHeader: 'Ngày\nDate', width: 20.1, requiredForFormula: true },
    { key: 'importWeight', uiLabel: 'Nhập kho', excelHeader: 'NHẬP KHO', width: 18.6, requiredForFormula: true },
    { key: 'exportWeight', uiLabel: 'Xuất kho', excelHeader: 'XUẤT KHO', width: 17.6, requiredForFormula: true },
    { key: 'closingStock', uiLabel: 'Tồn cuối', excelHeader: 'Tồn cuối \nStock', width: 19.9 },
    { key: 'remark', uiLabel: 'Ghi chú', excelHeader: 'Ghi chú\nRemarks ', width: 14.7 }
];

/**
 * Get the canonical default column metadata list for a customer key and sheet key.
 */
export function getDefaultReportColumnsMeta(
    customerKey: ReportCustomerKey,
    sheetKey: ReportSheetKey
): ReportColumnMeta[] {
    if (customerKey === 'KHO_123') {
        switch (sheetKey) {
            case 'import':
                return GBD_IMPORT_COLUMNS.map(c => ({ ...c }));
            case 'export':
                return GBD_EXPORT_COLUMNS.map(c => ({ ...c }));
            case 'direct':
                return GBD_DIRECT_COLUMNS.map(c => ({ ...c }));
            case 'portDust':
                return PORT_DUST_COLUMNS.map(c => ({ ...c }));
            case 'final':
                return GBD_FINAL_COLUMNS.map(c => ({ ...c }));
        }
    }

    switch (sheetKey) {
        case 'import':
            return SINGLE_IMPORT_COLUMNS.map(c => ({ ...c }));
        case 'export':
            return SINGLE_EXPORT_COLUMNS.map(c => ({ ...c }));
        case 'direct':
            return SINGLE_DIRECT_COLUMNS.map(c => ({ ...c }));
        case 'portDust':
            return PORT_DUST_COLUMNS.map(c => ({ ...c }));
        case 'final':
            return (customerKey === 'KHO_4'
                ? EASTWOOD_FINAL_COLUMNS
                : SINGLE_WITH_DIRECT_FINAL_COLUMNS
            ).map(c => ({ ...c }));
    }
}

/**
 * Build a complete default CustomerReportTemplateConfig with all default columns enabled in default order.
 */
export function getDefaultReportTemplate(
    customerKey: ReportCustomerKey
): CustomerReportTemplateConfig {
    const sheets: Partial<Record<ReportSheetKey, ReportColumnItem[]>> = {};
    for (const sheetKey of ALL_REPORT_SHEET_KEYS) {
        sheets[sheetKey] = getDefaultReportColumnsMeta(customerKey, sheetKey).map(meta => ({
            key: meta.key,
            enabled: true
        }));
    }
    return {
        customerKey,
        sheets
    };
}

/**
 * Merge a saved sheet column config with default metadata, preserving saved order & enabled flags,
 * appending any newly introduced default columns (enabled), and filtering out unknown/stale keys.
 */
export function mergeSheetColumnItems(
    savedItems: ReportColumnItem[] | undefined,
    defaults: ReportColumnMeta[]
): ReportColumnItem[] {
    if (!Array.isArray(savedItems) || savedItems.length === 0) {
        return defaults.map(d => ({ key: d.key, enabled: true }));
    }
    const defaultKeys = new Set(defaults.map(d => d.key));
    const seen = new Set<string>();
    const merged: ReportColumnItem[] = [];

    for (const item of savedItems) {
        if (!item || typeof item.key !== 'string' || !defaultKeys.has(item.key) || seen.has(item.key)) {
            continue;
        }
        seen.add(item.key);
        merged.push({
            key: item.key,
            ...(item.label ? { label: item.label } : {}),
            enabled: item.enabled !== false
        });
    }

    for (const d of defaults) {
        if (!seen.has(d.key)) {
            merged.push({ key: d.key, enabled: true });
        }
    }

    return merged;
}

/**
 * Normalize a saved CustomerReportTemplateConfig against defaults for all 5 sheets.
 */
export function normalizeCustomerReportTemplate(
    customerKey: ReportCustomerKey,
    saved?: Partial<CustomerReportTemplateConfig> | null
): CustomerReportTemplateConfig {
    const sheets: Partial<Record<ReportSheetKey, ReportColumnItem[]>> = {};
    for (const sheetKey of ALL_REPORT_SHEET_KEYS) {
        const defaults = getDefaultReportColumnsMeta(customerKey, sheetKey);
        sheets[sheetKey] = mergeSheetColumnItems(saved?.sheets?.[sheetKey], defaults);
    }
    return {
        customerKey,
        sheets,
        ...(saved?.updatedAt ? { updatedAt: saved.updatedAt } : {}),
        ...(saved?.updatedBy ? { updatedBy: saved.updatedBy } : {})
    };
}

/**
 * Resolve the ordered list of active (enabled) ReportColumnMeta items for export.
 * Falls back to defaults if savedItems is omitted or if every column was disabled.
 */
export function resolveActiveColumns(
    savedItems: ReportColumnItem[] | undefined,
    defaults: ReportColumnMeta[]
): ReportColumnMeta[] {
    if (!Array.isArray(savedItems) || savedItems.length === 0) {
        return defaults.map(d => ({ ...d }));
    }

    const metaByKey = new Map<string, ReportColumnMeta>(defaults.map(d => [d.key, d]));
    const merged = mergeSheetColumnItems(savedItems, defaults);
    const active: ReportColumnMeta[] = [];

    for (const item of merged) {
        if (!item.enabled) continue;
        const meta = metaByKey.get(item.key);
        if (!meta) continue;
        active.push({
            ...meta,
            excelHeader: item.label?.trim() ? item.label : meta.excelHeader
        });
    }

    if (active.length === 0) {
        return defaults.map(d => ({ ...d }));
    }
    return active;
}

/**
 * Build a column letter/index lookup map from an ordered list of active columns.
 */
export function buildColumnLayout(
    activeCols: ReportColumnMeta[],
    dataStartRow: number,
    lastDataRow: number
): SheetColumnLayout {
    const colLetters: Partial<Record<string, string>> = {};
    const colIndices: Partial<Record<string, number>> = {};
    activeCols.forEach((col, i) => {
        const idx = i + 1;
        colIndices[col.key] = idx;
        colLetters[col.key] = colIndexToLetter(idx);
    });
    return {
        colLetters,
        colIndices,
        dataStartRow,
        lastDataRow,
        colCount: activeCols.length
    };
}
