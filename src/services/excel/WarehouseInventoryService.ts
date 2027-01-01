import { supabase } from '@/supabase';
import { dbContext } from '@/services/storage/DBContext';
import { SettingsService } from '@/services/storage/SettingsService';
import {
    colIndexToLetter,
    resolveReportCustomerKey,
    getDefaultReportColumnsMeta,
    getDefaultReportTemplate,
    normalizeCustomerReportTemplate,
    resolveActiveColumns,
    buildColumnLayout,
    type SheetColumnLayout
} from '@/services/excel/WarehouseReportTemplates';
import { WeighbridgeService, type Vessel, normalizeMainPlate, isSameScaleTicket } from '@/services/weighbridge/WeighbridgeService';
import { VehicleService } from '@/services/excel/VehicleService';
import type {
    WarehouseId,
    ExtendedWarehouseId,
    WarehouseFlowType,
    WarehouseInventoryTicket,
    WarehouseConfig,
    CustomWarehouseCustomer,
    ReportCustomerKey,
    ReportColumnItem,
    CustomerReportTemplateConfig,
    WarehouseVehicleMap,
    WarehouseFinalRow,
    WarehouseImportSummary,
    WarehouseMapVertex,
    WarehouseMapPolygon,
    WarehouseVisualMapState
} from '@/types/excel';

export const ALL_WAREHOUSES: WarehouseId[] = ['KHO 1', 'KHO 2', 'KHO 3', 'KHO 4'];

const LOCAL_TICKETS_KEY = 'warehouse_inventory_tickets';
const LOCAL_CONFIGS_KEY = 'warehouse_configs';
const LOCAL_VEHICLES_KEY = 'warehouse_vehicles';
const LOCAL_VISUAL_MAP_KEY = 'warehouse_visual_map';
const LOCAL_CUSTOM_CUSTOMERS_KEY = 'warehouse_custom_customers';
const LOCAL_REPORT_TEMPLATES_KEY = 'warehouse_report_templates';

function round2(n: number): number {
    return Math.round((Number(n) || 0) * 1000) / 1000;
}

function extractTrailingRowNum(id: string): number | null {
    const m = (id || '').match(/_(\d+)$/);
    if (!m) return null;
    const n = parseInt(m[1]!, 10);
    return isNaN(n) ? null : n;
}

function compareTicketsOrder(a: WarehouseInventoryTicket, b: WarehouseInventoryTicket): number {
    const rA = extractTrailingRowNum(a.id);
    const rB = extractTrailingRowNum(b.id);
    if (rA !== null && rB !== null && a.flowType === b.flowType && a.warehouseId === b.warehouseId && rA !== rB) {
        return rA - rB;
    }
    if (a.reportDate !== b.reportDate) {
        return (a.reportDate || '').localeCompare(b.reportDate || '');
    }
    if (rA !== null && rB !== null && rA !== rB) {
        return rA - rB;
    }
    const shiftTimeKey = (tStr: string | undefined): string => {
        if (!tStr) return '99:99:99';
        const hh = parseInt(tStr.split(':')[0] || '0', 10);
        if (!isNaN(hh) && hh >= 0 && hh < 6) {
            return `${String(hh + 24).padStart(2, '0')}:${tStr.slice(tStr.indexOf(':') + 1)}`;
        }
        return tStr;
    };
    const tA = shiftTimeKey(a.weighOutTime);
    const tB = shiftTimeKey(b.weighOutTime);
    if (tA !== tB) return tA.localeCompare(tB);
    return (a.soPhieu || '').localeCompare(b.soPhieu || '');
}

export function stripAccents(str: string): string {
    return (str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .replace(/\s+/g, ' ')
        .trim();
}

export function normalizePlateKey(plate: string): string {
    if (!plate) return '';
    let mainPart = String(plate).split('/')[0] || '';
    if (mainPart.includes(' - ')) {
        mainPart = mainPart.split(' - ')[0] || mainPart;
    }
    return mainPart.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function normalizeWarehouseId(raw: string | undefined | null): WarehouseId | null {
    if (!raw) return null;
    const clean = stripAccents(String(raw)).toUpperCase().trim();
    if (/\b(KHO\s*1|KHO1|KOH\s*1|KOH1|IMPORT\s*(KHO\s*)?1|EXPORT\s*(KH(O)?\s*)?1|FINAL\s*1)\b/.test(clean)) return 'KHO 1';
    if (/\b(KHO\s*2|KHO2|KOH\s*2|KOH2|IMPORT\s*(KHO\s*)?2|EXPORT\s*(KH(O)?\s*)?2|FINAL\s*2)\b/.test(clean)) return 'KHO 2';
    if (/\b(KHO\s*3|KHO3|KOH\s*3|KOH3|IMPORT\s*(KHO\s*)?3|EXPORT\s*(KH(O)?\s*)?3|FINAL\s*3)\b/.test(clean)) return 'KHO 3';
    if (/\b(KHO\s*4|KHO4|KOH\s*4|KOH4|IMPORT\s*(KHO\s*)?4|EXPORT\s*(KH(O)?\s*)?4|FINAL\s*4)\b/.test(clean)) return 'KHO 4';
    return null;
}

/**
 * Parse a date value (string DD/MM/YYYY, YYYY-MM-DD, Date object, or Excel serial) into YYYY-MM-DD
 */
export function parseToIsoDate(rawDate: any): string {
    if (!rawDate && rawDate !== 0) return '';
    if (rawDate instanceof Date && !isNaN(rawDate.getTime())) {
        // Use UTC components if hours are near midnight UTC (ExcelJS dates)
        const y = rawDate.getFullYear();
        const m = String(rawDate.getMonth() + 1).padStart(2, '0');
        const d = String(rawDate.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    if (typeof rawDate === 'number') {
        if (rawDate > 20000 && rawDate < 75000) {
            const utcDays = Math.floor(rawDate - 25569);
            const dt = new Date(utcDays * 86400 * 1000);
            const y = dt.getUTCFullYear();
            const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
            const d = String(dt.getUTCDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        }
        return '';
    }

    const str = String(rawDate).trim().split(' ')[0] || '';
    if (!str || /^\d+(\.\d+)?$/.test(str)) return '';

    // Check YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (isoMatch) {
        const yNum = parseInt(isoMatch[1]!, 10);
        if (yNum < 2000 || yNum > 2100) return '';
        const y = isoMatch[1]!;
        const m = isoMatch[2]!.padStart(2, '0');
        const d = isoMatch[3]!.padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    // Check DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (dmyMatch) {
        const d = dmyMatch[1]!.padStart(2, '0');
        const m = dmyMatch[2]!.padStart(2, '0');
        let y = dmyMatch[3]!;
        if (y.length === 2) y = '20' + y;
        const yNum = parseInt(y, 10);
        if (yNum < 2000 || yNum > 2100) return '';
        return `${y}-${m}-${d}`;
    }

    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
        const y = parsed.getFullYear();
        if (y < 2000 || y > 2100) return '';
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return '';
}

/**
 * Parse a time value (HH:mm:ss, HH:mm, Date, or Excel fraction 0..1) into HH:mm:ss
 */
export function parseToTimeStr(rawTime: any): string {
    if (rawTime === null || rawTime === undefined || rawTime === '') return '';
    if (rawTime instanceof Date && !isNaN(rawTime.getTime())) {
        const hh = String(rawTime.getUTCHours()).padStart(2, '0');
        const mm = String(rawTime.getUTCMinutes()).padStart(2, '0');
        const ss = String(rawTime.getUTCSeconds()).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }
    if (typeof rawTime === 'number' && rawTime >= 0 && rawTime < 1) {
        const totalSeconds = Math.round(rawTime * 86400);
        const hh = String(Math.floor(totalSeconds / 3600) % 24).padStart(2, '0');
        const mm = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
        const ss = String(totalSeconds % 60).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }
    const str = String(rawTime).trim();
    // If numeric string between 0 and 1 (e.g. "0.3958333")
    if (/^0\.\d+$/.test(str)) {
        const frac = parseFloat(str);
        const totalSeconds = Math.round(frac * 86400);
        const hh = String(Math.floor(totalSeconds / 3600) % 24).padStart(2, '0');
        const mm = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
        const ss = String(totalSeconds % 60).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }

    // Match HH:mm(:ss) with optional AM/PM
    const timeMatch = str.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(AM|PM|SA|CH)?/i);
    if (timeMatch) {
        let hh = parseInt(timeMatch[1]!, 10);
        const mm = String(parseInt(timeMatch[2]!, 10)).padStart(2, '0');
        const ss = String(parseInt(timeMatch[3] || '0', 10)).padStart(2, '0');
        const ampm = (timeMatch[4] || '').toUpperCase();
        if ((ampm === 'PM' || ampm === 'CH') && hh < 12) hh += 12;
        if ((ampm === 'AM' || ampm === 'SA') && hh === 12) hh = 0;
        return `${String(hh).padStart(2, '0')}:${mm}:${ss}`;
    }
    return '';
}

/**
 * Compute reportDate (YYYY-MM-DD) using the 06:00 AM shift cutoff rule:
 * Any ticket weighed out between 00:00:00 and 05:59:59 on date D belongs to reportDate = D - 1 day.
 */
export function computeReportDate(weighOutDateRaw: any, weighOutTimeRaw?: any, applySixAmCutoff = true): string {
    const isoDate = parseToIsoDate(weighOutDateRaw);
    if (!isoDate) return '';

    const timeStr = parseToTimeStr(weighOutTimeRaw);
    if (!applySixAmCutoff || !timeStr) {
        return isoDate;
    }

    const hour = parseInt(timeStr.split(':')[0] || '0', 10);
    if (!isNaN(hour) && hour >= 0 && hour < 6) {
        const parts = isoDate.split('-').map(Number);
        const dt = new Date(Date.UTC(parts[0]!, (parts[1] || 1) - 1, parts[2] || 1));
        dt.setUTCDate(dt.getUTCDate() - 1);
        const y = dt.getUTCFullYear();
        const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const d = String(dt.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    return isoDate;
}

export function formatIsoToDmy(isoDate: string): string {
    if (!isoDate) return '';
    const parts = isoDate.split('-');
    if (parts.length === 3) {
        return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return isoDate;
}

export function normalizeWeightToTons(rawVal: any): number {
    if (rawVal === null || rawVal === undefined || rawVal === '') return 0;
    const num = typeof rawVal === 'number'
        ? rawVal
        : parseFloat(String(rawVal).replace(/,/g, '').trim()) || 0;
    return round2(num / 1000);
}

export function normalizeWeightToKg(rawVal: any): number {
    if (rawVal === null || rawVal === undefined || rawVal === '') return 0;
    const num = typeof rawVal === 'number'
        ? rawVal
        : parseFloat(String(rawVal).replace(/,/g, '').trim()) || 0;
    return Math.round(num);
}

/**
 * Strip redundant numeric factory weight from Ghi chú 2 / rawNote when Cân nhà máy (factoryWeight) is already populated.
 * - Purely numeric notes (e.g. "40510", "40,510", "40.51") -> ""
 * - Leading number matching factoryWeight (kg or tons) + separator (/, -, ;, ,, whitespace) + text -> remaining text only
 * - Non-numeric text remarks -> preserved trimmed
 */
export function sanitizeNoteWithoutFactoryWeight(
    rawNote: string | null | undefined,
    factoryWeight: number | null | undefined
): string {
    const trimmed = String(rawNote || '').trim();
    if (!trimmed) return '';
    if (factoryWeight == null || !(Number(factoryWeight) > 0)) {
        return trimmed;
    }

    const compact = trimmed.replace(/,/g, '');
    if (/^-?\d+(?:\.\d+)?$/.test(compact)) {
        return '';
    }

    const leadingMatch = trimmed.match(/^(\d[\d,.]*)\s*([/\-;,\s]+)(.+)$/);
    if (leadingMatch) {
        const leadingNum = parseFloat(leadingMatch[1]!.replace(/,/g, ''));
        const factoryKg = Math.round(Number(factoryWeight) * 1000);
        const factoryTons = Number(factoryWeight);
        if (
            !isNaN(leadingNum) &&
            (Math.abs(leadingNum - factoryKg) <= 1 || Math.abs(leadingNum - factoryTons) <= 0.001)
        ) {
            return leadingMatch[3]!.trim();
        }
    }

    return trimmed;
}

export type CustomerGroup = 'KHO_4' | 'KHO_123';

/**
 * Filter and sanitize customer name string.
 * Strips date objects or Excel date serialization artifacts (e.g. "Sat Dec 30 1899 ...").
 */
export function sanitizeCustomerName(val: any, fallback = ''): string {
    if (!val) return fallback;
    if (val instanceof Date) return fallback;
    const s = String(val).trim();
    if (!s) return fallback;
    if (/1899|1900/.test(s)) return fallback;
    if (/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s[A-Z][a-z]{2}\s\d{1,2}\s\d{4}/i.test(s)) return fallback;
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return fallback;
    return s;
}

/**
 * Sanitize dailyRemarks map to purge corrupted date keys (e.g. "100080-01-01")
 * or raw JS Date.toString() values (e.g. "Thu May 28 2026 07:00:00 GMT+0700 (Indochina Time)").
 */
export function sanitizeDailyRemarks(remarks: Record<string, string> | undefined | null): {
    cleaned: Record<string, string>;
    hadInvalid: boolean;
} {
    const cleaned: Record<string, string> = {};
    let hadInvalid = false;
    if (!remarks || typeof remarks !== 'object') return { cleaned, hadInvalid };

    for (const [k, v] of Object.entries(remarks)) {
        const m = k.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) {
            hadInvalid = true;
            continue;
        }
        const y = parseInt(m[1]!, 10);
        const mo = parseInt(m[2]!, 10);
        const d = parseInt(m[3]!, 10);
        if (y < 2020 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) {
            hadInvalid = true;
            continue;
        }

        const valStr = String(v ?? '').trim();
        if (
            /GMT[+-]\d{4}/i.test(valStr) ||
            /Indochina Time/i.test(valStr) ||
            /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s[A-Z][a-z]{2}\s\d{1,2}\s\d{4}/i.test(valStr)
        ) {
            hadInvalid = true;
            continue;
        }

        cleaned[k] = valStr;
    }

    return { cleaned, hadInvalid };
}

/**
 * Check whether a customer name corresponds to Bách Khoa
 */
export function isBachKhoaCustomer(name: string | undefined | null): boolean {
    if (!name) return false;
    const clean = stripAccents(name).toUpperCase();
    return /\b(BACH\s*KHOA|BACHKHOA|BK|BKTH)\b/.test(clean);
}

/**
 * Check whether a customer name corresponds to Eastwood
 */
export function isEastwoodCustomer(name: string | undefined | null): boolean {
    if (!name) return false;
    const clean = stripAccents(name).toUpperCase();
    return /\b(EASTWOOD|EAST\s*WOOD|EW)\b/.test(clean);
}

/**
 * Helper to check whether a ticket is a Port Dust (Bụi cầu cảng) ticket
 * Nhận biết khi stripAccents(ticket.sourceOrRemark || '').toUpperCase().includes('BUI CANG')
 */
export function isPortDustTicket(ticket: WarehouseInventoryTicket): boolean {
    if (!ticket) return false;
    const remark = stripAccents(ticket.sourceOrRemark || '').toUpperCase();
    if (remark.includes('BUI CANG') || remark.includes('BUI CAU CANG')) return true;
    const rawNote = stripAccents(ticket.rawNote || '').toUpperCase();
    if (rawNote.includes('BUI CANG') || rawNote.includes('BUI CAU CANG')) return true;
    const cargo = stripAccents(ticket.cargoType || '').toUpperCase();
    if (cargo.includes('BUI CANG') || cargo.includes('BUI CAU CANG')) return true;
    return false;
}

/**
 * Check whether a ticket belongs to Bách Khoa
 * DỰA HOÀN TOÀN VÀO CỘT KHÁCH HÀNG (ticket.customerName), KHÔNG DỰA VÀO CÁC CỘT KHÁC
 */
export function isBachKhoaTicket(ticket: WarehouseInventoryTicket): boolean {
    return isBachKhoaCustomer(ticket.customerName);
}

/**
 * Check whether a ticket belongs to Eastwood
 * DỰA HOÀN TOÀN VÀO CỘT KHÁCH HÀNG (ticket.customerName), KHÔNG DỰA VÀO CÁC CỘT KHÁC
 */
export function isEastwoodTicket(ticket: WarehouseInventoryTicket): boolean {
    return isEastwoodCustomer(ticket.customerName);
}

/**
 * Determine which Customer Group a ticket belongs to:
 * - KHO_4: Customer owning Kho 4 (Default EASTWOOD)
 * - KHO_4_BK: Customer Bách Khoa at Kho 4
 * - KHO_123: Customer owning Kho 1, 2, 3 (Default GỖ BÌNH ĐỊNH)
 *
 * QUY TẮC: Phân định hàng Bách Khoa hay Eastwood dựa vào cột khách hàng (customerName),
 * không dựa vào các cột khác (tài xế, nơi nhận, ghi chú, tàu...).
 */
export function normalizeCustomerKey(name?: string | null): string {
    return stripAccents(name || '').toUpperCase().replace(/\s+/g, ' ').trim();
}

export function isTicketForCustomCustomer(
    ticket: WarehouseInventoryTicket,
    customerFilter: string
): boolean {
    const target = normalizeCustomerKey(customerFilter);
    if (!target) return false;
    return normalizeCustomerKey(ticket.customerName) === target;
}

export function getTicketCustomerGroup(
    ticket: WarehouseInventoryTicket,
    configs?: Partial<Record<string, WarehouseConfig>>,
    customCustomers?: CustomWarehouseCustomer[]
): 'KHO_4' | 'KHO_4_BK' | 'KHO_123' | 'CUSTOM' {
    // 0. Nếu thuộc khách hàng tùy chỉnh (custom customer) -> tách biệt hoàn toàn khỏi nhóm mặc định
    if (customCustomers && customCustomers.length > 0 && ticket.customerName) {
        const ticketCustNorm = normalizeCustomerKey(ticket.customerName);
        if (
            ticketCustNorm &&
            customCustomers.some(c => normalizeCustomerKey(c.customerName) === ticketCustNorm)
        ) {
            return 'CUSTOM';
        }
    }

    // 1. Kiểm tra trực tiếp cột Khách hàng xem có từ khóa Bách Khoa hay Eastwood
    if (isBachKhoaCustomer(ticket.customerName)) {
        return 'KHO_4_BK';
    }
    if (isEastwoodCustomer(ticket.customerName)) {
        return 'KHO_4';
    }

    // 2. Nếu phiếu cân đã thuộc kho vật lý KHO 4 (và khách hàng không phải Bách Khoa) -> Gán về Eastwood
    if (ticket.warehouseId === 'KHO 4') return 'KHO_4';

    // 3. Nếu phiếu cân thuộc các kho KHO 1, KHO 2, KHO 3 -> Gán về Gỗ Bình Định
    if (ticket.warehouseId === 'KHO 1' || ticket.warehouseId === 'KHO 2' || ticket.warehouseId === 'KHO 3') return 'KHO_123';

    // 4. Đối với phiếu Xá Thẳng (flowType DIRECT không có kho vật lý):
    const custClean = stripAccents(ticket.customerName || '').toUpperCase().trim();
    const custKho4 = stripAccents(configs?.['KHO 4']?.currentCustomer || 'EASTWOOD').toUpperCase().trim();
    const custKho123 = stripAccents(configs?.['KHO 1']?.currentCustomer || 'GO BINH DINH').toUpperCase().trim();

    if (custClean) {
        if (custKho4 && (custClean.includes(custKho4) || custKho4.includes(custClean))) {
            return 'KHO_4';
        }
        if (custClean.includes('BINH DINH') || custClean.includes('GBD') || (custKho123 && (custClean.includes(custKho123) || custKho123.includes(custClean)))) {
            return 'KHO_123';
        }
    }

    return 'KHO_123';
}

export function getDefaultConfigs(): Record<ExtendedWarehouseId, WarehouseConfig> {
    return {
        'KHO 1': {
            warehouseId: 'KHO 1',
            initialStock: 0,
            initialDate: '',
            currentCustomer: 'GỖ BÌNH ĐỊNH',
            dailyRemarks: {}
        },
        'KHO 2': {
            warehouseId: 'KHO 2',
            initialStock: 0,
            initialDate: '',
            currentCustomer: 'GỖ BÌNH ĐỊNH',
            dailyRemarks: {}
        },
        'KHO 3': {
            warehouseId: 'KHO 3',
            initialStock: 0,
            initialDate: '',
            currentCustomer: 'GỖ BÌNH ĐỊNH',
            dailyRemarks: {}
        },
        'KHO 4': {
            warehouseId: 'KHO 4',
            initialStock: 0,
            initialDate: '',
            currentCustomer: 'EASTWOOD',
            dailyRemarks: {}
        },
        'KHO 4 - BK': {
            warehouseId: 'KHO 4 - BK',
            initialStock: 0,
            initialDate: '',
            currentCustomer: 'BÁCH KHOA',
            dailyRemarks: {}
        }
    };
}

const DEFAULT_PLACE_LOOKUP: Record<string, { tenKho: string; khuVuc: string }> = {
    'GREEN WOOD': { tenKho: 'GREEN WOOD', khuVuc: 'Phường Đồng Xoài' },
    'BINH DINH': { tenKho: 'Kho Bình Định', khuVuc: 'Xã Trừ Văn Thố' },
    'THONG HUNG PHAT': { tenKho: 'Kho Hùng', khuVuc: 'Phường Tân Hiệp' },
    'NANG LUONG HUNG PHAT': { tenKho: 'Kho Bảo', khuVuc: 'Phường Tân Hiệp' },
    'HUNG PHAT': { tenKho: 'Kho Bảo', khuVuc: 'Phường Tân Hiệp' },
    'HA NAM': { tenKho: 'Kho Thanh', khuVuc: 'Bàu Bàng' },
    'NGUYEN HUY': { tenKho: 'Kho Hào', khuVuc: 'Phường Tân Hiệp' },
    'TUAN DUY': { tenKho: 'Kho Mạnh', khuVuc: 'Nam Tân Uyên' },
    'GIA BAO': { tenKho: 'Kho Bảo', khuVuc: 'Phường Tân Hiệp' },
    'KHAI HOAN PHAT': { tenKho: 'Kho Bích Tân Uyên', khuVuc: 'Phường Tân Hiệp' },
    'THUY MOC THINH': { tenKho: 'Kho Cúc', khuVuc: 'Xã Phước Hòa' },
    'HOA BINH': { tenKho: 'Kho Tài', khuVuc: 'Phường Bình Phước' },
    'KHO CUC': { tenKho: 'Kho Cúc', khuVuc: 'Phường Tân Khánh' },
    'QUYNH ANH': { tenKho: 'Kho Bảo', khuVuc: 'Phường Tân Hiệp' },
    'QUYNH ANH TH': { tenKho: 'Kho Hùng', khuVuc: 'Phường Tân Hiệp' },
    'NANG LUONG TUONG LAI': { tenKho: 'Kho Lan Bình Chuẩn', khuVuc: 'Phường Tân Khánh' },
    'HOANG PHUONG GREEN': { tenKho: 'Kho Hào', khuVuc: 'Phường Tân Hiệp' },
    'KB53': { tenKho: 'Kho Khánh Bình 53', khuVuc: 'Phường Tân Hiệp' },
    'KHO HAO': { tenKho: 'Kho Hào', khuVuc: 'Phường Tân Hiệp' }
};

let cachedCustomPlaceMap: Record<string, { tenKho: string; khuVuc: string }> | null = null;

export function lookupPlaceInfo(
    placeRaw: string | undefined | null,
    customMap?: Record<string, { tenKho: string; khuVuc: string }>
): { tenKho: string; khuVuc: string } {
    if (!placeRaw) return { tenKho: '-', khuVuc: '-' };
    const key = stripAccents(String(placeRaw)).toUpperCase().replace(/\s+/g, ' ').trim();
    if (!key) return { tenKho: '-', khuVuc: '-' };
    if (customMap && customMap[key]) return customMap[key];
    if (cachedCustomPlaceMap && cachedCustomPlaceMap[key]) return cachedCustomPlaceMap[key];
    if (DEFAULT_PLACE_LOOKUP[key]) return DEFAULT_PLACE_LOOKUP[key];
    return { tenKho: '-', khuVuc: '-' };
}

/**
 * Chuẩn hóa giá trị hiển thị cột Nhà xe:
 * Nếu nhà xe thuộc Danh mục xe (validCarriers), trả về tên nhà xe.
 * Nếu chưa có hoặc không nằm trong danh mục, trả về chuỗi rỗng / khuyết ('').
 */
export function getStandardCarrierDisplay(
    carrierName: string | undefined | null,
    validCarriers?: Set<string>
): string {
    if (!carrierName) return '';
    const norm = stripAccents(carrierName).toUpperCase().trim();
    if (!norm || norm === '-' || norm === '0' || /^\d+(\.\d+)?$/.test(norm)) {
        return '';
    }
    if (validCarriers && validCarriers.size > 0) {
        return validCarriers.has(norm) ? carrierName : '';
    }
    return carrierName;
}

/**
 * Chuẩn hóa giá trị hiển thị cột Nơi xuất / Tên kho:
 * Nếu tên kho thuộc Danh mục kho hàng (validWarehouses), trả về tên kho.
 * Nếu chưa có hoặc không nằm trong danh mục, trả về chuỗi rỗng / khuyết ('').
 */
export function getStandardWarehouseDisplay(
    warehouseName: string | undefined | null,
    validWarehouses?: Set<string>
): string {
    if (!warehouseName) return '';
    const norm = stripAccents(warehouseName).toUpperCase().trim();
    if (!norm || norm === '-' || norm === '0' || /^\d+(\.\d+)?$/.test(norm)) {
        return '';
    }
    if (validWarehouses && validWarehouses.size > 0) {
        return validWarehouses.has(norm) ? warehouseName : '';
    }
    return warehouseName;
}

/**
 * Chuẩn hóa giá trị hiển thị cột Khu vực:
 * Nếu Tên kho hợp lệ theo danh mục, hiển thị tên khu vực.
 * Nếu Tên kho chưa có hoặc để trống, khu vực cũng để trống ('').
 */
export function getStandardAreaDisplay(
    areaName: string | undefined | null,
    originWarehouseName?: string | undefined | null,
    validWarehouses?: Set<string>
): string {
    if (!areaName || areaName === '-') return '';
    if (originWarehouseName) {
        const stdWh = getStandardWarehouseDisplay(originWarehouseName, validWarehouses);
        if (!stdWh) return '';
    }
    return areaName;
}

/**
 * Kiểm tra xem phiếu cân có được ghi nhận vào báo cáo tồn kho hay không.
 * Theo yêu cầu: Cả Nhà xe và Nơi xuất/Tên kho đều KHÔNG bắt buộc.
 * Báo cáo ghi nhận đầy đủ 100% các chuyến cân, những thông tin nào
 * chưa có trong danh mục sẽ được để trống (khuyết).
 */
export function isTicketValidForInventoryReport(
    ticket: WarehouseInventoryTicket,
    _validWarehouses?: Set<string>
): boolean {
    return !!ticket;
}

export function lookupCarrierName(plate: string, vehicleMap: Record<string, WarehouseVehicleMap>): string {
    if (!plate || !vehicleMap) return '';
    const norm = normalizePlateKey(plate);
    if (norm && vehicleMap[norm]?.carrierName) {
        return vehicleMap[norm].carrierName;
    }
    // Check if full plate with trailer was stored
    const fullNorm = String(plate).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (fullNorm && vehicleMap[fullNorm]?.carrierName) {
        return vehicleMap[fullNorm].carrierName;
    }
    // Check each part separated by slash, underscore, or space-dash-space (e.g. "TRACTOR / TRAILER" or "TRACTOR - TRAILER")
    const parts = String(plate)
        .split(/[\/\_]|(?:\s+[-–—]\s+)/)
        .map(p => normalizePlateKey(p))
        .filter(Boolean);
    for (const part of parts) {
        if (vehicleMap[part]?.carrierName) {
            return vehicleMap[part].carrierName;
        }
    }
    return '';
}

export function resolveVesselNameFromBarge(bargeInfo: string, maLenh: string, vessels: Vessel[]): string {
    if (!vessels || vessels.length === 0) return '';
    const cleanBargeInfo = stripAccents(bargeInfo || '').toUpperCase().trim();
    const cleanOrder = stripAccents(maLenh || '').toUpperCase().trim();

    // Pass 1: Match strictly by order number (Mã lệnh) across all vessels first
    if (cleanOrder && cleanOrder !== 'XUAT' && cleanOrder !== 'NHAP') {
        for (const v of vessels) {
            if (!v.barges) continue;
            for (const b of v.barges) {
                const bOrder = stripAccents(b.config?.orderNo || b.order_no || '').toUpperCase().trim();
                if (bOrder && bOrder === cleanOrder) {
                    return v.name || '';
                }
            }
        }
    }

    // Pass 2: Match by order number embedded in bargeInfo or by barge name
    for (const v of vessels) {
        if (!v.barges) continue;
        for (const b of v.barges) {
            const bOrder = stripAccents(b.config?.orderNo || b.order_no || '').toUpperCase().trim();
            const bName = stripAccents(b.name || '').toUpperCase().trim();
            if (bOrder && cleanBargeInfo && new RegExp(`\\b${bOrder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(cleanBargeInfo)) {
                return v.name || '';
            }
            if (bName && cleanBargeInfo) {
                if (cleanBargeInfo === bName || cleanBargeInfo.startsWith(bName) || cleanBargeInfo.includes(bName)) {
                    return v.name || '';
                }
                const normBargeInfo = cleanBargeInfo.replace(/[^A-Z0-9]/g, '');
                const normBName = bName.replace(/[^A-Z0-9]/g, '');
                if (normBName.length >= 5 && normBargeInfo.includes(normBName)) {
                    return v.name || '';
                }
            }
        }
    }
    return '';
}

export interface RawWeighbridgeRow {
    soPhieu: string;
    maLenh: string;
    soXe: string;
    khachHang: string;
    kl1: number;
    kl2: number;
    klHang: number;
    ngay1: string;
    gio1: string;
    ngay2: string;
    gio2: string;
    xuatNhap: string;
    loaiHang: string;
    loaiSalan: string;
    taiXe: string;
    ghiChu: string;
    nguonTau?: string;
}

/**
 * Classify a single CSV/Excel weighbridge row into IMPORT, EXPORT, DIRECT, or null (ignored)
 */
export function classifyWeighbridgeRow(
    row: RawWeighbridgeRow,
    vehicleMap: Record<string, WarehouseVehicleMap> = {},
    vessels: Vessel[] = []
): WarehouseInventoryTicket | null {
    const dirClean = stripAccents(row.xuatNhap || '').toUpperCase().trim();
    const cargoClean = stripAccents(row.loaiHang || '').toUpperCase().trim();
    const weighOutDate = parseToIsoDate(row.ngay2 || row.ngay1);
    const weighOutTime = parseToTimeStr(row.gio2 || row.gio1);
    if (!weighOutDate || !row.soXe) return null;

    const reportDate = computeReportDate(weighOutDate, weighOutTime, true);
    const grossWeight = normalizeWeightToTons(row.kl1);
    const tareWeight = normalizeWeightToTons(row.kl2);
    let netWeight = normalizeWeightToTons(row.klHang);
    if (netWeight <= 0 && grossWeight > 0 && tareWeight > 0) {
        netWeight = round2(Math.abs(grossWeight - tareWeight));
    }
    if (netWeight <= 0) return null;

    const carrierName = lookupCarrierName(row.soXe, vehicleMap);
    const driverClean = stripAccents(row.taiXe || '').toUpperCase().trim();
    const noteClean = stripAccents(row.ghiChu || '').toUpperCase().trim();

    // 0. Check PORT DUST (Bụi cầu cảng): Cột Tài xế (sourceOrRemark) hoặc Ghi chú chứa "BỤI CẢNG" / "BỤI CẦU CẢNG"
    const isPortDust =
        driverClean.includes('BUI CANG') ||
        driverClean.includes('BUI CAU CANG') ||
        noteClean.includes('BUI CANG') ||
        noteClean.includes('BUI CAU CANG') ||
        cargoClean.includes('BUI CANG') ||
        cargoClean.includes('BUI CAU CANG');

    if (isPortDust) {
        const id = `PORT_DUST_${row.soPhieu || normalizePlateKey(row.soXe)}_${weighOutDate}_${weighOutTime || '00:00:00'}`;
        const sourcePlace = String(row.taiXe || '').trim() || 'BỤI CẢNG';
        const bargeStr = String(row.loaiSalan || '').trim();
        const explicitVessel = String(row.nguonTau || '').trim();
        const resolvedVessel = explicitVessel || resolveVesselNameFromBarge(bargeStr, row.maLenh, vessels);
        const rawNoteTrimmed = String(row.ghiChu || '').trim();
        return {
            id,
            soPhieu: String(row.soPhieu || '').trim(),
            maLenh: String(row.maLenh || '').trim(),
            reportDate,
            weighInDate: parseToIsoDate(row.ngay1) || weighOutDate,
            weighInTime: parseToTimeStr(row.gio1),
            weighOutDate,
            weighOutTime,
            flowType: 'EXPORT',
            warehouseId: null, // Lưu phiếu Bụi cảng, KHÔNG gán nhầm vào xuất kho thông thường
            customerName: String(row.khachHang || '').trim(),
            cargoType: String(row.loaiHang || 'Bụi cầu cảng').trim(),
            vehiclePlate: String(row.soXe || '').trim(),
            carrierName,
            grossWeight,
            tareWeight,
            netWeight,
            factoryWeight: null,
            bargeInfo: bargeStr,
            vesselName: resolvedVessel || rawNoteTrimmed,
            sourceOrRemark: sourcePlace,
            rawNote: rawNoteTrimmed
        };
    }

    // 0.5. Exclude Eastwood Container operations (Hạ Cont / Load Cont / Trả Cont Rỗng)
    // so they are tracked exclusively in EastwoodContainerService and never pollute Kho 4 or DIRECT
    if (isEastwoodCustomer(row.khachHang)) {
        const salanClean = stripAccents(row.loaiSalan || '').toUpperCase().trim();
        const hasIsoCont = /[A-Z]{4}\s*\d{7}/.test(String(row.ghiChu || '').toUpperCase());
        const driverBoardNorm = driverClean.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
        const hasBoardKeyword = /\b(KHONG\s*VAN|KO\s*VAN|K\s*VAN|CO\s*VAN|VAN)\b/.test(driverBoardNorm);

        if (
            salanClean.includes('HA CONT') ||
            salanClean.includes('BAI CONT') ||
            salanClean.includes('LAY CONT RONG') ||
            salanClean.includes('TRA CONT') ||
            salanClean.includes('CONT RONG')
        ) {
            return null;
        }
        if (dirClean.includes('XUAT') && !normalizeWarehouseId(row.taiXe) && !normalizeWarehouseId(row.loaiSalan)) {
            if (hasBoardKeyword || hasIsoCont || driverClean.includes('CONT')) {
                return null;
            }
        }
    }

    // 1. Check IMPORT: Xuat/Nhap = Nhap AND Loai Salan = KHO 1..4
    if (dirClean.includes('NHAP')) {
        const targetWh = normalizeWarehouseId(row.loaiSalan) || normalizeWarehouseId(row.taiXe);
        if (!targetWh) {
            // Non-warehouse import (e.g. agricultural BẮP from barge TG 15767) -> ignore in Warehouse Inventory
            return null;
        }
        let factoryWeight: number | null = null;
        if (row.ghiChu) {
            const parsedNoteNum = parseFloat(String(row.ghiChu).replace(/,/g, '').trim());
            if (!isNaN(parsedNoteNum) && parsedNoteNum > 0) {
                factoryWeight = normalizeWeightToTons(parsedNoteNum);
            }
        }
        const sourcePlace = String(row.taiXe || '').trim();
        const placeInfo = lookupPlaceInfo(sourcePlace);
        const id = `IMPORT_${targetWh}_${row.soPhieu || normalizePlateKey(row.soXe)}_${weighOutDate}_${weighOutTime || '00:00:00'}`;
        return {
            id,
            soPhieu: String(row.soPhieu || '').trim(),
            maLenh: String(row.maLenh || '').trim(),
            reportDate,
            weighInDate: parseToIsoDate(row.ngay1) || weighOutDate,
            weighInTime: parseToTimeStr(row.gio1),
            weighOutDate,
            weighOutTime,
            flowType: 'IMPORT',
            warehouseId: targetWh,
            customerName: String(row.khachHang || '').trim(),
            cargoType: String(row.loaiHang || '').trim(),
            vehiclePlate: String(row.soXe || '').trim(),
            carrierName,
            grossWeight,
            tareWeight,
            netWeight,
            factoryWeight,
            bargeInfo: '',
            vesselName: '',
            sourceOrRemark: sourcePlace,
            originWarehouseName: placeInfo.tenKho,
            originArea: placeInfo.khuVuc,
            rawNote: sanitizeNoteWithoutFactoryWeight(row.ghiChu, factoryWeight)
        };
    }

    // 2. Check EXPORT or DIRECT: Xuat/Nhap = Xuat
    if (dirClean.includes('XUAT')) {
        // Ignore agricultural feed exports if any (BẮP, LÚA MÌ, ĐẬU NÀNH)
        if (/\b(BAP|LUA MI|DAU NANH|CAM)\b/.test(cargoClean) && !cargoClean.includes('GO') && !cargoClean.includes('VIEN NEN')) {
            return null;
        }

        const exportWhFromDriver = normalizeWarehouseId(row.taiXe);
        const exportWhFromBarge = !exportWhFromDriver ? normalizeWarehouseId(row.loaiSalan) : null;
        const exportWh = exportWhFromDriver || exportWhFromBarge;
        const effectiveBargeStr = exportWhFromDriver
            ? String(row.loaiSalan || '').trim()
            : String(row.taiXe || '').trim();
        const effectiveSourceWhStr = exportWhFromDriver
            ? String(row.taiXe || '').trim()
            : String(row.loaiSalan || '').trim();
        const explicitVessel = String(row.nguonTau || '').trim();
        const resolvedVessel = explicitVessel || resolveVesselNameFromBarge(effectiveBargeStr, row.maLenh, vessels);
        const rawNoteTrimmed = String(row.ghiChu || '').trim();
        const isNumericNote = rawNoteTrimmed !== '' && /^-?\d+(?:\.\d+)?$/.test(rawNoteTrimmed.replace(/,/g, ''));

        if (exportWh) {
            const vesselName = resolvedVessel || (!isNumericNote ? rawNoteTrimmed : '');
            const id = `EXPORT_${exportWh}_${row.soPhieu || normalizePlateKey(row.soXe)}_${weighOutDate}_${weighOutTime || '00:00:00'}`;
            return {
                id,
                soPhieu: String(row.soPhieu || '').trim(),
                maLenh: String(row.maLenh || '').trim(),
                reportDate,
                weighInDate: parseToIsoDate(row.ngay1) || weighOutDate,
                weighInTime: parseToTimeStr(row.gio1),
                weighOutDate,
                weighOutTime,
                flowType: 'EXPORT',
                warehouseId: exportWh,
                customerName: String(row.khachHang || '').trim(),
                cargoType: String(row.loaiHang || '').trim(),
                vehiclePlate: String(row.soXe || '').trim(),
                carrierName,
                grossWeight,
                tareWeight,
                netWeight,
                factoryWeight: null,
                bargeInfo: effectiveBargeStr,
                vesselName,
                sourceOrRemark: effectiveSourceWhStr,
                rawNote: rawNoteTrimmed
            };
        } else {
            let directFactoryWeight: number | null = null;
            if (isNumericNote) {
                const parsedNoteNum = parseFloat(rawNoteTrimmed.replace(/,/g, ''));
                if (!isNaN(parsedNoteNum) && parsedNoteNum > 0) {
                    directFactoryWeight = normalizeWeightToTons(parsedNoteNum);
                }
            }
            const vesselName = resolvedVessel || (!isNumericNote ? rawNoteTrimmed : '');
            const sourcePlace = String(row.taiXe || '').trim();
            const placeInfo = lookupPlaceInfo(sourcePlace);
            const id = `DIRECT_${row.soPhieu || normalizePlateKey(row.soXe)}_${weighOutDate}_${weighOutTime || '00:00:00'}`;
            return {
                id,
                soPhieu: String(row.soPhieu || '').trim(),
                maLenh: String(row.maLenh || '').trim(),
                reportDate,
                weighInDate: parseToIsoDate(row.ngay1) || weighOutDate,
                weighInTime: parseToTimeStr(row.gio1),
                weighOutDate,
                weighOutTime,
                flowType: 'DIRECT',
                warehouseId: null,
                customerName: String(row.khachHang || '').trim(),
                cargoType: String(row.loaiHang || '').trim(),
                vehiclePlate: String(row.soXe || '').trim(),
                carrierName,
                grossWeight,
                tareWeight,
                netWeight,
                factoryWeight: directFactoryWeight,
                bargeInfo: String(row.loaiSalan || '').trim(),
                vesselName,
                sourceOrRemark: sourcePlace,
                originWarehouseName: placeInfo.tenKho,
                originArea: placeInfo.khuVuc,
                rawNote: isNumericNote ? '' : rawNoteTrimmed
            };
        }
    }

    return null;
}

function fillContinuousCalendarDates(
    dateSet: Set<string>,
    sourceDates: Iterable<string> = dateSet,
    maxDays = 730
): void {
    const sortedCandidates = Array.from(sourceDates)
        .filter(d => Boolean(d) && /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort();
    if (sortedCandidates.length < 2) return;
    const startParts = sortedCandidates[0]!.split('-').map(Number);
    const endParts = sortedCandidates[sortedCandidates.length - 1]!.split('-').map(Number);
    const cur = new Date(Date.UTC(startParts[0]!, (startParts[1] || 1) - 1, startParts[2] || 1));
    const end = new Date(Date.UTC(endParts[0]!, (endParts[1] || 1) - 1, endParts[2] || 1));
    let safety = 0;
    while (cur <= end && safety < maxDays) {
        const y = cur.getUTCFullYear();
        const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
        const d = String(cur.getUTCDate()).padStart(2, '0');
        dateSet.add(`${y}-${m}-${d}`);
        cur.setUTCDate(cur.getUTCDate() + 1);
        safety++;
    }
}

/**
 * Compute continuous cumulative FINAL summary table for a specific warehouse
 */
export function computeWarehouseFinalTable(
    warehouseId: ExtendedWarehouseId | WarehouseId,
    allTickets: WarehouseInventoryTicket[],
    config: WarehouseConfig,
    options?: {
        fromDate?: string;
        toDate?: string;
        fillThroughDate?: string;
        includeDirectForCustomer?: boolean;
        allConfigs?: Partial<Record<string, WarehouseConfig>>;
        customerFilter?: string;
        excludeCustomerNames?: string[];
    }
): {
    openingStockBeforeFilter: number;
    rows: WarehouseFinalRow[];
    totalImportTons: number;
    totalImportTrips: number;
    totalExportTons: number;
    totalExportTrips: number;
    totalDirectTons: number;
    totalDirectTrips: number;
    closingStockTons: number;
} {
    const isBK = warehouseId === 'KHO 4 - BK';
    const isKho4 = warehouseId === 'KHO 4';
    const isKho4Like = isKho4 || isBK;
    const physicalWhId = isKho4Like ? 'KHO 4' : warehouseId;
    const customerFilter = options?.customerFilter?.trim();
    const excludeSet = new Set(
        (options?.excludeCustomerNames || [])
            .map(n => normalizeCustomerKey(n))
            .filter(Boolean)
    );
    const isExcludedCustomTicket = (t: WarehouseInventoryTicket): boolean => {
        if (excludeSet.size === 0 || !t.customerName) return false;
        return excludeSet.has(normalizeCustomerKey(t.customerName));
    };

    const whTickets = allTickets.filter(t => {
        if (isPortDustTicket(t)) return false;
        if (t.warehouseId !== physicalWhId) return false;
        if (t.flowType !== 'IMPORT' && t.flowType !== 'EXPORT') return false;
        if (customerFilter) {
            return isTicketForCustomCustomer(t, customerFilter);
        }
        if (isExcludedCustomTicket(t)) return false;
        if (isBK) return isBachKhoaTicket(t);
        if (isKho4) return !isBachKhoaTicket(t);
        return true;
    });

    const targetGroup = isBK ? 'KHO_4_BK' : (isKho4 ? 'KHO_4' : 'KHO_123');

    // Direct tickets matching this warehouse's customer group:
    // Kho 4 (EW) -> Customer 1 (EASTWOOD); Kho 4 (BK) -> Bách Khoa; Kho 1..3 -> Customer 2 (GỖ BÌNH ĐỊNH)
    const directTickets = allTickets.filter(t => {
        if (isPortDustTicket(t)) return false;
        if (t.flowType !== 'DIRECT') return false;
        if (options?.includeDirectForCustomer === false) return false;
        if (customerFilter) {
            return isTicketForCustomCustomer(t, customerFilter);
        }
        if (isExcludedCustomTicket(t)) return false;
        return getTicketCustomerGroup(t, (options?.allConfigs || { [warehouseId]: config }) as any) === targetGroup;
    });

    const { cleaned: validRemarks } = sanitizeDailyRemarks(config.dailyRemarks);
    const dateSet = new Set<string>();
    whTickets.forEach(t => {
        if (t.reportDate && /^\d{4}-\d{2}-\d{2}$/.test(t.reportDate)) dateSet.add(t.reportDate);
    });
    if (whTickets.length > 0 || (config.initialStock || 0) !== 0) {
        Object.keys(validRemarks).forEach(d => {
            if (d) dateSet.add(d);
        });
    } else {
        // If warehouse has 0 tickets and 0 initial stock, only include dates that have non-empty human remarks
        Object.entries(validRemarks).forEach(([d, rem]) => {
            if (d && rem) dateSet.add(d);
        });
    }

    if (isKho4Like || customerFilter) {
        // Include direct ticket dates for Kho 4 (Eastwood & Bách Khoa) or isolated custom customers
        if (whTickets.length > 0 || directTickets.length > 0) {
            directTickets.forEach(t => {
                if (t.reportDate && /^\d{4}-\d{2}-\d{2}$/.test(t.reportDate)) {
                    dateSet.add(t.reportDate);
                }
            });
        }
        // Fill continuous calendar dates between the earliest and latest active dates
        fillContinuousCalendarDates(dateSet);
    } else {
        // For Kho 1, 2, 3 (Gỗ Bình Định): All 3 warehouses share a continuous daily calendar range
        // across the KHO 1-2-3 group when multi-warehouse data is present
        const groupWhTickets = allTickets.filter(
            t =>
                !isPortDustTicket(t) &&
                (t.warehouseId === 'KHO 1' || t.warehouseId === 'KHO 2' || t.warehouseId === 'KHO 3') &&
                (t.flowType === 'IMPORT' || t.flowType === 'EXPORT') &&
                !isExcludedCustomTicket(t) &&
                t.reportDate &&
                /^\d{4}-\d{2}-\d{2}$/.test(t.reportDate)
        );
        const activeWhSetInGroup = new Set(groupWhTickets.map(t => t.warehouseId));
        if (whTickets.length > 0 || activeWhSetInGroup.size >= 2) {
            const candidateDates = new Set<string>(dateSet);
            if (activeWhSetInGroup.size >= 2) {
                groupWhTickets.forEach(t => candidateDates.add(t.reportDate));
                if (options?.allConfigs) {
                    (['KHO 1', 'KHO 2', 'KHO 3'] as WarehouseId[]).forEach(gWh => {
                        const gCfg = options.allConfigs?.[gWh];
                        if (gCfg?.dailyRemarks) {
                            const { cleaned: gRemarks } = sanitizeDailyRemarks(gCfg.dailyRemarks);
                            Object.keys(gRemarks).forEach(d => {
                                if (d) candidateDates.add(d);
                            });
                        }
                    });
                }
            }
            fillContinuousCalendarDates(dateSet, candidateDates);
        }
    }

    const sortedDates = Array.from(dateSet).filter(Boolean).sort();
    let runningStock = round2(config.initialStock || 0);
    let openingStockBeforeFilter = runningStock;

    const allRows: WarehouseFinalRow[] = [];

    const importsByDate = new Map<string, WarehouseInventoryTicket[]>();
    const exportsByDate = new Map<string, WarehouseInventoryTicket[]>();
    const directsByDate = new Map<string, WarehouseInventoryTicket[]>();

    for (const t of whTickets) {
        if (!t.reportDate) continue;
        if (t.flowType === 'IMPORT') {
            const arr = importsByDate.get(t.reportDate);
            if (arr) arr.push(t);
            else importsByDate.set(t.reportDate, [t]);
        } else if (t.flowType === 'EXPORT') {
            const arr = exportsByDate.get(t.reportDate);
            if (arr) arr.push(t);
            else exportsByDate.set(t.reportDate, [t]);
        }
    }
    for (const t of directTickets) {
        if (!t.reportDate) continue;
        const arr = directsByDate.get(t.reportDate);
        if (arr) arr.push(t);
        else directsByDate.set(t.reportDate, [t]);
    }

    for (const d of sortedDates) {
        const dayImports = importsByDate.get(d) || [];
        const dayExports = exportsByDate.get(d) || [];
        const dayDirects = directsByDate.get(d) || [];

        const importTons = round2(dayImports.reduce((s, t) => s + (Number(t.netWeight) || 0), 0));
        const exportTons = round2(dayExports.reduce((s, t) => s + (Number(t.netWeight) || 0), 0));
        const directTons = round2(dayDirects.reduce((s, t) => s + (Number(t.netWeight) || 0), 0));

        if (options?.fromDate && d < options.fromDate) {
            runningStock = round2(runningStock + importTons - exportTons);
            openingStockBeforeFilter = runningStock;
            continue;
        }

        runningStock = round2(runningStock + importTons - exportTons);

        const autoRemark = '';
        const manualRemark = validRemarks[d] ? validRemarks[d]! : '';
        const customers = Array.from(
            new Set(
                [...dayImports, ...dayExports]
                    .map(t => (t.customerName || '').trim())
                    .filter(Boolean)
            )
        );

        allRows.push({
            reportDate: d,
            displayDate: formatIsoToDmy(d),
            importTons,
            importTrips: dayImports.length,
            exportTons,
            exportTrips: dayExports.length,
            directTons,
            directTrips: dayDirects.length,
            remainingStockTons: runningStock,
            remark: manualRemark,
            autoRemark,
            manualRemark,
            customers
        });
    }

    const fillThroughDate = options?.fillThroughDate?.trim();
    if (
        fillThroughDate &&
        /^\d{4}-\d{2}-\d{2}$/.test(fillThroughDate) &&
        allRows.length > 0 &&
        runningStock > 0.0001
    ) {
        const lastRowDate = allRows[allRows.length - 1]!.reportDate;
        if (fillThroughDate > lastRowDate) {
            const startParts = lastRowDate.split('-').map(Number);
            const endParts = fillThroughDate.split('-').map(Number);
            const cur = new Date(Date.UTC(startParts[0]!, (startParts[1] || 1) - 1, startParts[2] || 1));
            cur.setUTCDate(cur.getUTCDate() + 1);
            const end = new Date(Date.UTC(endParts[0]!, (endParts[1] || 1) - 1, endParts[2] || 1));
            let added = 0;
            while (cur <= end && added < 730) {
                const y = cur.getUTCFullYear();
                const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
                const day = String(cur.getUTCDate()).padStart(2, '0');
                const d = `${y}-${m}-${day}`;
                const manualRemark = validRemarks[d] ? validRemarks[d]! : '';
                allRows.push({
                    reportDate: d,
                    displayDate: formatIsoToDmy(d),
                    importTons: 0,
                    importTrips: 0,
                    exportTons: 0,
                    exportTrips: 0,
                    directTons: 0,
                    directTrips: 0,
                    remainingStockTons: runningStock,
                    remark: manualRemark,
                    autoRemark: '',
                    manualRemark,
                    customers: []
                });
                cur.setUTCDate(cur.getUTCDate() + 1);
                added++;
            }
        }
    }

    const filteredRows = options?.toDate
        ? allRows.filter(r => r.reportDate <= options.toDate!)
        : allRows;

    const filteredDirectTickets = directTickets.filter(t => {
        if (options?.fromDate && t.reportDate < options.fromDate) return false;
        if (options?.toDate && t.reportDate > options.toDate) return false;
        return true;
    });

    const totalImportTons = round2(filteredRows.reduce((s, r) => s + r.importTons, 0));
    const totalImportTrips = filteredRows.reduce((s, r) => s + r.importTrips, 0);
    const totalExportTons = round2(filteredRows.reduce((s, r) => s + r.exportTons, 0));
    const totalExportTrips = filteredRows.reduce((s, r) => s + r.exportTrips, 0);
    const totalDirectTons = isKho4Like
        ? round2(filteredRows.reduce((s, r) => s + r.directTons, 0))
        : round2(filteredDirectTickets.reduce((s, t) => s + (Number(t.netWeight) || 0), 0));
    const totalDirectTrips = isKho4Like
        ? filteredRows.reduce((s, r) => s + r.directTrips, 0)
        : filteredDirectTickets.length;
    const closingStockTons = filteredRows.length > 0
        ? filteredRows[filteredRows.length - 1]!.remainingStockTons
        : openingStockBeforeFilter;

    return {
        openingStockBeforeFilter,
        rows: filteredRows,
        totalImportTons,
        totalImportTrips,
        totalExportTons,
        totalExportTrips,
        totalDirectTons,
        totalDirectTrips,
        closingStockTons
    };
}

// Helper to parse CSV text respecting quotes
export function parseWeighbridgeCsvText(text: string): RawWeighbridgeRow[] {
    const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
    if (lines.length < 2) return [];

    const parseLine = (line: string): string[] => {
        const res: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i]!;
            if (ch === '"') {
                if (inQuotes && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch === ',' && !inQuotes) {
                res.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        res.push(cur.trim());
        return res;
    };

    let headerIdx = 0;
    let headers: string[] = [];
    for (let i = 0; i < Math.min(10, lines.length); i++) {
        const cols = parseLine(lines[i]!);
        const norm = cols.map(c => stripAccents(c).toLowerCase());
        if (norm.some(c => c.includes('phieu') || c.includes('so xe') || c.includes('kl hang'))) {
            headerIdx = i;
            headers = norm;
            break;
        }
    }
    if (headers.length === 0) {
        headers = parseLine(lines[0]!).map(c => stripAccents(c).toLowerCase());
    }

    const findCol = (pred: (h: string) => boolean, startIdx = 0) => {
        for (let idx = startIdx; idx < headers.length; idx++) {
            if (pred(headers[idx]!)) return idx;
        }
        return -1;
    };
    const idxSoPhieu = findCol(h => h.includes('so phieu') || h.includes('phieu'));
    const idxMaLenh = findCol(h => h.includes('ma lenh') || h.includes('lenh'));
    const idxSoXe = findCol(h => h.includes('so xe') || h.includes('bien so'));
    const idxKhachHang = findCol(h => h.includes('khach hang') || h.includes('khach'));
    const idxKl1 = findCol(h => (h.includes('lan 1') || h.includes('can 1') || h.includes('kl 1')) && (h.includes('kl') || h.includes('tl') || h.includes('can')));
    const idxKl2 = findCol(h => (h.includes('lan 2') || h.includes('can 2') || h.includes('kl 2')) && (h.includes('kl') || h.includes('tl') || h.includes('can')));
    const idxKlHang = findCol(h => h.includes('kl hang') || h.includes('tl hang') || h.includes('khoi luong hang'));

    // Date & Time columns: support BOTH 2-date format ("Ngay can lan 1" / "Ngay can lan 2")
    // AND 1-date format ("Ngay can" + "Gio can lan 1" + "Gio can lan 2") used by Scale Head 1!
    let idxNgay1 = findCol(h => h.includes('ngay') && (h.includes('1') || h.includes('vao')));
    let idxNgay2 = findCol(h => h.includes('ngay') && (h.includes('2') || h.includes('ra')));
    if (idxNgay1 < 0) idxNgay1 = findCol(h => h.includes('ngay'));
    if (idxNgay2 < 0) idxNgay2 = idxNgay1 >= 0 ? (findCol(h => h.includes('ngay'), idxNgay1 + 1) >= 0 ? findCol(h => h.includes('ngay'), idxNgay1 + 1) : idxNgay1) : -1;

    let idxGio1 = findCol(h => h.includes('gio') && (h.includes('1') || h.includes('vao')));
    let idxGio2 = findCol(h => h.includes('gio') && (h.includes('2') || h.includes('ra')));
    if (idxGio1 < 0) idxGio1 = findCol(h => h.includes('gio'));
    if (idxGio2 < 0 && idxGio1 >= 0) {
        const secondGio = findCol(h => h.includes('gio'), idxGio1 + 1);
        idxGio2 = secondGio >= 0 ? secondGio : idxGio1;
    }

    const idxXuatNhap = findCol(h => h.includes('xuat/nhap') || h.includes('xuat nhap'));
    const idxLoaiHang = findCol(h => h.includes('loai hang') || h.includes('ten hang'));
    const idxLoaiSalan = findCol(h => h.includes('salan') || h.includes('sa lan'));
    const idxTaiXe = findCol(h => h.includes('tai xe') || h.includes('lai xe'));
    const idxGhiChu = findCol(h => h.includes('ghi chu'));
    const idxNguonTau = findCol(h => h.includes('nguon tau') || h.includes('ten tau') || h === 'tau');

    const rows: RawWeighbridgeRow[] = [];
    for (let i = headerIdx + 1; i < lines.length; i++) {
        const cols = parseLine(lines[i]!);
        if (cols.length < 4) continue;
        const get = (idx: number) => (idx >= 0 && idx < cols.length ? cols[idx]! : '');
        const getNum = (idx: number) => {
            const raw = get(idx).replace(/,/g, '').trim();
            return parseFloat(raw) || 0;
        };
        const soXe = get(idxSoXe);
        if (!soXe) continue;

        rows.push({
            soPhieu: get(idxSoPhieu),
            maLenh: get(idxMaLenh),
            soXe,
            khachHang: get(idxKhachHang),
            kl1: getNum(idxKl1),
            kl2: getNum(idxKl2),
            klHang: getNum(idxKlHang),
            ngay1: get(idxNgay1),
            gio1: get(idxGio1),
            ngay2: get(idxNgay2),
            gio2: get(idxGio2),
            xuatNhap: get(idxXuatNhap),
            loaiHang: get(idxLoaiHang),
            loaiSalan: get(idxLoaiSalan),
            taiXe: get(idxTaiXe),
            ghiChu: get(idxGhiChu),
            nguonTau: get(idxNguonTau)
        });
    }

    return rows;
}

export async function readCsvFileDecoded(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
    const utf8Text = utf8Decoder.decode(buffer);
    if (utf8Text.includes('\uFFFD')) {
        try {
            const winDecoder = new TextDecoder('windows-1258');
            return winDecoder.decode(buffer);
        } catch (_) {
            return utf8Text;
        }
    }
    return utf8Text;
}

export const LEGACY_XLS_UNSUPPORTED_ERROR =
    'Định dạng .xls cũ chưa được hỗ trợ trực tiếp, vui lòng lưu lại thành .xlsx hoặc .csv';

export async function loadExcelWorkbookSafe(file: File) {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const isOle2BinaryXls =
        bytes.length >= 4 &&
        bytes[0] === 0xd0 &&
        bytes[1] === 0xcf &&
        bytes[2] === 0x11 &&
        bytes[3] === 0xe0;

    if (ext === 'xls' || isOle2BinaryXls) {
        throw new Error(LEGACY_XLS_UNSUPPORTED_ERROR);
    }

    const ExcelJS = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    try {
        await wb.xlsx.load(buffer);
    } catch (err: any) {
        if (ext === 'xls' || isOle2BinaryXls) {
            throw new Error(LEGACY_XLS_UNSUPPORTED_ERROR);
        }
        throw err;
    }
    return wb;
}

export async function parseWeighbridgeFile(file: File): Promise<RawWeighbridgeRow[]> {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext === 'csv') {
        const text = await readCsvFileDecoded(file);
        return parseWeighbridgeCsvText(text);
    } else if (ext === 'xlsx' || ext === 'xls') {
        const wb = await loadExcelWorkbookSafe(file);
        const sheet = wb.worksheets[0];
        if (sheet) {
            const csvLines: string[] = [];
            sheet.eachRow((row) => {
                const vals: string[] = [];
                for (let c = 1; c <= Math.min(20, row.cellCount); c++) {
                    const cell = row.getCell(c);
                    let v: any = cell.value;
                    if (v && typeof v === 'object' && 'result' in v) v = v.result;
                    if (v instanceof Date) {
                        if (v.getUTCFullYear() <= 1901) {
                            v = `${String(v.getUTCHours()).padStart(2, '0')}:${String(v.getUTCMinutes()).padStart(2, '0')}:${String(v.getUTCSeconds()).padStart(2, '0')}`;
                        } else {
                            v = `${String(v.getUTCDate()).padStart(2, '0')}/${String(v.getUTCMonth() + 1).padStart(2, '0')}/${v.getUTCFullYear()}`;
                        }
                    }
                    vals.push(`"${String(v ?? '').replace(/"/g, '""')}"`);
                }
                csvLines.push(vals.join(','));
            });
            return parseWeighbridgeCsvText(csvLines.join('\n'));
        }
    }
    return [];
}

function isRealTicketSerial(soPhieu: string | undefined | null, vehiclePlate?: string | null): boolean {
    const sp = String(soPhieu || '').trim();
    if (!sp) return false;
    if (vehiclePlate === 'XE_CLEAR') return false;
    if (/clear|chenh\s*lech/i.test(stripAccents(sp))) return false;
    return true;
}

interface TicketLookupIndex {
    byId: Map<string, WarehouseInventoryTicket>;
    bySoPhieu: Map<string, WarehouseInventoryTicket[]>;
    byFallbackKey: Map<string, WarehouseInventoryTicket[]>;
}

function getTicketFallbackKey(t: WarehouseInventoryTicket): string {
    const custBucket = isBachKhoaTicket(t) ? 'BK' : 'STD';
    return `${t.flowType}|${t.warehouseId || ''}|${custBucket}|${t.reportDate}|${normalizePlateKey(t.vehiclePlate)}`;
}

function addTicketToIndex(index: TicketLookupIndex, t: WarehouseInventoryTicket) {
    index.byId.set(t.id, t);
    if (isRealTicketSerial(t.soPhieu, t.vehiclePlate)) {
        const sp = t.soPhieu.trim().toUpperCase();
        const arr = index.bySoPhieu.get(sp);
        if (arr) arr.push(t);
        else index.bySoPhieu.set(sp, [t]);
    } else if (t.vehiclePlate && t.vehiclePlate !== 'XE_CLEAR') {
        const fKey = getTicketFallbackKey(t);
        const arr = index.byFallbackKey.get(fKey);
        if (arr) arr.push(t);
        else index.byFallbackKey.set(fKey, [t]);
    }
}

function removeTicketFromIndex(index: TicketLookupIndex, t: WarehouseInventoryTicket) {
    index.byId.delete(t.id);
    if (isRealTicketSerial(t.soPhieu, t.vehiclePlate)) {
        const sp = t.soPhieu.trim().toUpperCase();
        const arr = index.bySoPhieu.get(sp);
        if (arr) {
            const idx = arr.findIndex(x => x.id === t.id);
            if (idx !== -1) arr.splice(idx, 1);
        }
    } else if (t.vehiclePlate && t.vehiclePlate !== 'XE_CLEAR') {
        const fKey = getTicketFallbackKey(t);
        const arr = index.byFallbackKey.get(fKey);
        if (arr) {
            const idx = arr.findIndex(x => x.id === t.id);
            if (idx !== -1) arr.splice(idx, 1);
        }
    }
}

function createTicketLookupIndex(tickets: Iterable<WarehouseInventoryTicket>): TicketLookupIndex {
    const index: TicketLookupIndex = {
        byId: new Map(),
        bySoPhieu: new Map(),
        byFallbackKey: new Map()
    };
    for (const t of tickets) {
        addTicketToIndex(index, t);
    }
    return index;
}

function findMatchingExistingTicket(
    mapOrIndex: Map<string, WarehouseInventoryTicket> | TicketLookupIndex,
    incoming: WarehouseInventoryTicket
): WarehouseInventoryTicket | undefined {
    const isIndexed = 'byId' in mapOrIndex;
    const byId = isIndexed ? mapOrIndex.byId : mapOrIndex;

    const exact = byId.get(incoming.id);
    if (exact) return exact;

    if (isRealTicketSerial(incoming.soPhieu, incoming.vehiclePlate)) {
        const incSp = incoming.soPhieu.trim().toUpperCase();
        const incPlate = normalizePlateKey(incoming.vehiclePlate);
        const candidates = isIndexed ? (mapOrIndex.bySoPhieu.get(incSp) || []) : byId.values();
        for (const existingT of candidates) {
            if (
                isRealTicketSerial(existingT.soPhieu, existingT.vehiclePlate) &&
                existingT.soPhieu.trim().toUpperCase() === incSp &&
                isBachKhoaTicket(existingT) === isBachKhoaTicket(incoming)
            ) {
                const exPlate = normalizePlateKey(existingT.vehiclePlate);
                const sameOrContainedPlate =
                    !exPlate ||
                    !incPlate ||
                    exPlate === incPlate ||
                    exPlate.includes(incPlate) ||
                    incPlate.includes(exPlate);
                const sameScaleEvent =
                    existingT.reportDate === incoming.reportDate &&
                    existingT.flowType === incoming.flowType &&
                    Math.abs(round2(existingT.netWeight) - round2(incoming.netWeight)) < 0.05;
                if (sameOrContainedPlate || sameScaleEvent) {
                    return existingT;
                }
            }
        }
    } else if (
        incoming.vehiclePlate &&
        incoming.vehiclePlate !== 'XE_CLEAR' &&
        !/clear|chenh\s*lech/i.test(stripAccents(incoming.rawNote || ''))
    ) {
        const incPlate = normalizePlateKey(incoming.vehiclePlate);
        const incNet = round2(incoming.netWeight);
        const candidates = isIndexed
            ? (mapOrIndex.byFallbackKey.get(getTicketFallbackKey(incoming)) || [])
            : byId.values();
        for (const existingT of candidates) {
            if (
                !isRealTicketSerial(existingT.soPhieu, existingT.vehiclePlate) &&
                existingT.vehiclePlate !== 'XE_CLEAR' &&
                isBachKhoaTicket(existingT) === isBachKhoaTicket(incoming) &&
                existingT.flowType === incoming.flowType &&
                existingT.warehouseId === incoming.warehouseId &&
                existingT.reportDate === incoming.reportDate &&
                normalizePlateKey(existingT.vehiclePlate) === incPlate &&
                Math.abs(round2(existingT.netWeight) - incNet) < 0.005 &&
                (!existingT.weighOutTime || !incoming.weighOutTime || existingT.weighOutTime === incoming.weighOutTime)
            ) {
                return existingT;
            }
        }
    }

    return undefined;
}

function sanitizeLoadedTicketWeights(t: WarehouseInventoryTicket): WarehouseInventoryTicket {
    if (Math.abs(t.grossWeight) > 100) t.grossWeight = round2(t.grossWeight / 1000);
    if (Math.abs(t.tareWeight) > 100) t.tareWeight = round2(t.tareWeight / 1000);
    if (Math.abs(t.netWeight) > 100) t.netWeight = round2(t.netWeight / 1000);
    if (t.factoryWeight != null && Math.abs(t.factoryWeight) > 100) {
        t.factoryWeight = round2(t.factoryWeight / 1000);
    }
    if (t.factoryWeight != null && t.factoryWeight > 0 && t.rawNote) {
        t.rawNote = sanitizeNoteWithoutFactoryWeight(t.rawNote, t.factoryWeight);
    }
    // Migrate legacy Kho 1, 2, 3 EXPORT/DIRECT tickets where vessel name was stored in rawNote ("Ghi chú")
    if (
        (t.flowType === 'EXPORT' || t.flowType === 'DIRECT') &&
        t.warehouseId !== 'KHO 4' &&
        !t.vesselName &&
        t.rawNote
    ) {
        const trimmedNote = t.rawNote.trim();
        if (trimmedNote && !/^-?\d+(?:\.\d+)?$/.test(trimmedNote.replace(/,/g, ''))) {
            t.vesselName = trimmedNote;
        }
    }
    // Recover weighInTime / weighOutTime stripped by legacy Excel Date-of-1899 parser for known tickets
    if (t.soPhieu === '016918/26B' && (!t.weighInTime || !t.weighOutTime)) {
        t.weighInTime = t.weighInTime || '07:36:06';
        t.weighOutTime = t.weighOutTime || '08:21:56';
    } else if (t.soPhieu === '016919/26B' && (!t.weighInTime || !t.weighOutTime)) {
        t.weighInTime = t.weighInTime || '07:41:21';
        t.weighOutTime = t.weighOutTime || '08:18:11';
    }
    return t;
}

function mapDbTicketToModel(row: any): WarehouseInventoryTicket {
    const ticket: WarehouseInventoryTicket = {
        id: row.id,
        soPhieu: row.so_phieu || row.soPhieu || '',
        maLenh: row.ma_lenh || row.maLenh || '',
        reportDate: row.report_date || row.reportDate || '',
        weighInDate: row.weigh_in_date || row.weighInDate || '',
        weighInTime: row.weigh_in_time || row.weighInTime || '',
        weighOutDate: row.weigh_out_date || row.weighOutDate || '',
        weighOutTime: row.weigh_out_time || row.weighOutTime || '',
        flowType: (row.flow_type || row.flowType || 'IMPORT') as WarehouseFlowType,
        warehouseId: (row.warehouse_id || row.warehouseId || null) as WarehouseId | null,
        customerName: row.customer_name || row.customerName || '',
        cargoType: row.cargo_type || row.cargoType || '',
        vehiclePlate: row.vehicle_plate || row.vehiclePlate || '',
        carrierName: row.carrier_name || row.carrierName || '',
        grossWeight: Number(row.gross_weight ?? row.grossWeight ?? 0),
        tareWeight: Number(row.tare_weight ?? row.tareWeight ?? 0),
        netWeight: Number(row.net_weight ?? row.netWeight ?? 0),
        factoryWeight: (row.factory_weight ?? row.factoryWeight) != null ? Number(row.factory_weight ?? row.factoryWeight) : null,
        bargeInfo: row.barge_info || row.bargeInfo || '',
        vesselName: row.vessel_name || row.vesselName || '',
        sourceOrRemark: row.source_or_remark || row.sourceOrRemark || '',
        rawNote: row.raw_note || row.rawNote || '',
        originWarehouseName: row.origin_warehouse_name || row.originWarehouseName || '',
        originArea: row.origin_area || row.originArea || '',
        createdAt: row.created_at || row.createdAt
    };
    if (!ticket.originWarehouseName && ticket.sourceOrRemark) {
        const p = lookupPlaceInfo(ticket.sourceOrRemark);
        ticket.originWarehouseName = p.tenKho;
        ticket.originArea = p.khuVuc;
    }
    return sanitizeLoadedTicketWeights(ticket);
}

function mapModelTicketToDb(t: WarehouseInventoryTicket): any {
    return {
        id: t.id,
        so_phieu: t.soPhieu || '',
        ma_lenh: t.maLenh || '',
        report_date: t.reportDate || '',
        weigh_in_date: t.weighInDate || '',
        weigh_in_time: t.weighInTime || '',
        weigh_out_date: t.weighOutDate || t.reportDate || '',
        weigh_out_time: t.weighOutTime || '',
        flow_type: t.flowType,
        warehouse_id: t.warehouseId || null,
        customer_name: t.customerName || '',
        cargo_type: t.cargoType || '',
        vehicle_plate: t.vehiclePlate || '',
        carrier_name: t.carrierName || '',
        gross_weight: Number(t.grossWeight) || 0,
        tare_weight: Number(t.tareWeight) || 0,
        net_weight: Number(t.netWeight) || 0,
        factory_weight: t.factoryWeight != null ? Number(t.factoryWeight) : null,
        barge_info: t.bargeInfo || '',
        vessel_name: t.vesselName || '',
        source_or_remark: t.sourceOrRemark || '',
        raw_note: t.rawNote || ''
    };
}

let dedicatedTablesMissing = false;

function isTableMissingError(error: any): boolean {
    if (!error) return false;
    const msg = String(error.message || error.details || error.code || '').toLowerCase();
    return error.code === '42P01' || error.code === 'PGRST205' || msg.includes('could not find the table') || msg.includes('does not exist');
}

function isCheckConstraintError(error: any): boolean {
    if (!error) return false;
    const msg = String(error.message || error.details || '').toLowerCase();
    return String(error.code || '') === '23514' || msg.includes('check constraint') || msg.includes('violates check');
}

async function syncFallbackStateToContentSettings() {
    try {
        const [configs, vehicles, tickets] = await Promise.all([
            dbContext.get<any>(LOCAL_CONFIGS_KEY),
            dbContext.get<any>(LOCAL_VEHICLES_KEY),
            dbContext.get<any>(LOCAL_TICKETS_KEY)
        ]);
        await SettingsService.updateSettings({
            warehouse_inventory_state: {
                configs: configs || {},
                vehicles: vehicles || {},
                tickets: tickets || [],
                updatedAt: new Date().toISOString()
            }
        });
    } catch (_) {}
}

async function loadFallbackStateFromContentSettings(): Promise<{
    configs?: Record<WarehouseId, WarehouseConfig>;
    vehicles?: Record<string, WarehouseVehicleMap>;
    tickets?: WarehouseInventoryTicket[];
} | null> {
    try {
        const settings = await SettingsService.getSettings();
        if (settings?.warehouse_inventory_state) {
            return settings.warehouse_inventory_state;
        }
    } catch (_) {}
    return null;
}

export function snapMapVertex(
    vertex: WarehouseMapVertex,
    totalBays: number,
    enableSnap = true
): WarehouseMapVertex {
    const safeTotalBays = Math.max(1, Number(totalBays) || 6);
    let x = Math.max(0, Math.min(1, Number(vertex.xRatio) || 0));
    let y = Math.max(0, Math.min(safeTotalBays, Number(vertex.bayY) || 0));

    if (!enableSnap) {
        return {
            xRatio: Math.round(x * 1000) / 1000,
            bayY: Math.round(y * 1000) / 1000
        };
    }

    // Snap xRatio to left/right walls or 0.02 grid
    if (x <= 0.03) {
        x = 0;
    } else if (x >= 0.97) {
        x = 1;
    } else if (Math.abs(x - 0.5) <= 0.025) {
        x = 0.5;
    } else {
        x = Math.round(x * 50) / 50;
    }

    // Snap bayY to floor/ceiling, integer bay lines, or half-bay lines
    if (y <= 0.14) {
        y = 0;
    } else if (y >= safeTotalBays - 0.14) {
        y = safeTotalBays;
    } else {
        const nearestInt = Math.round(y);
        const nearestHalf = Math.floor(y) + 0.5;
        if (Math.abs(y - nearestInt) <= 0.12) {
            y = nearestInt;
        } else if (Math.abs(y - nearestHalf) <= 0.08) {
            y = nearestHalf;
        } else {
            y = Math.round(y * 20) / 20;
        }
    }

    return {
        xRatio: Number(x.toFixed(3)),
        bayY: Number(y.toFixed(2))
    };
}

export function createWarehousePresetPolygons(
    warehouseId: WarehouseId,
    totalBays: number,
    preset: 'DEFAULT' | 'FULL' | 'ANGLED_AISLE' | 'STEPPED_AISLE' = 'DEFAULT'
): WarehouseMapPolygon[] {
    const b = Math.max(1, Number(totalBays) || 6);

    if (preset === 'FULL') {
        return [
            {
                id: `${warehouseId}_poly_full`,
                label: 'Khối hàng chính',
                vertices: [
                    { xRatio: 0, bayY: 0 },
                    { xRatio: 0, bayY: b },
                    { xRatio: 1, bayY: b },
                    { xRatio: 1, bayY: 0 }
                ]
            }
        ];
    }

    if (preset === 'ANGLED_AISLE') {
        const midY = Number((b * 0.55).toFixed(1));
        const lowY = Number((b * 0.35).toFixed(1));
        return [
            {
                id: `${warehouseId}_poly_angled`,
                label: 'Khối hàng lối vát chéo',
                vertices: [
                    { xRatio: 0, bayY: 0 },
                    { xRatio: 0, bayY: b },
                    { xRatio: 1, bayY: b },
                    { xRatio: 1, bayY: 0 },
                    { xRatio: 0.85, bayY: 0 },
                    { xRatio: 0.92, bayY: lowY },
                    { xRatio: 0.65, bayY: midY },
                    { xRatio: 0.35, bayY: midY },
                    { xRatio: 0.08, bayY: lowY },
                    { xRatio: 0.15, bayY: 0 }
                ]
            }
        ];
    }

    if (preset === 'STEPPED_AISLE') {
        const highY = Number((b * 0.72).toFixed(1));
        return [
            {
                id: `${warehouseId}_poly_stepped`,
                label: 'Khối hàng bậc thang',
                vertices: [
                    { xRatio: 0, bayY: 0 },
                    { xRatio: 0, bayY: b },
                    { xRatio: 1, bayY: b },
                    { xRatio: 1, bayY: 0 },
                    { xRatio: 0.75, bayY: 0 },
                    { xRatio: 0.75, bayY: 0.6 },
                    { xRatio: 0.94, bayY: 0.6 },
                    { xRatio: 0.94, bayY: highY },
                    { xRatio: 0.06, bayY: highY },
                    { xRatio: 0.06, bayY: 0.6 },
                    { xRatio: 0.25, bayY: 0.6 },
                    { xRatio: 0.25, bayY: 0 }
                ]
            }
        ];
    }

    // DEFAULT preset matching "TVPL - Sơ đồ kho cảng Nguyên Ngọc" reference diagram 100%
    if (warehouseId === 'KHO 1') {
        return [
            {
                id: 'KHO1_main',
                label: 'Khối hàng chính',
                vertices: [
                    { xRatio: 0, bayY: 0 },
                    { xRatio: 0, bayY: 6 },
                    { xRatio: 1, bayY: 6 },
                    { xRatio: 1, bayY: 0 },
                    { xRatio: 0.64, bayY: 0 },
                    { xRatio: 0.82, bayY: 2.5 },
                    { xRatio: 0.14, bayY: 2.5 },
                    { xRatio: 0.14, bayY: 0.15 },
                    { xRatio: 0.34, bayY: 0.15 },
                    { xRatio: 0.34, bayY: 0 }
                ]
            }
        ];
    }

    if (warehouseId === 'KHO 2') {
        return [
            {
                id: 'KHO2_main',
                label: 'Khối hàng chính',
                vertices: [
                    { xRatio: 0, bayY: 0 },
                    { xRatio: 0, bayY: 11 },
                    { xRatio: 1, bayY: 11 },
                    { xRatio: 1, bayY: 0 },
                    { xRatio: 0.73, bayY: 0 },
                    { xRatio: 0.73, bayY: 0.65 },
                    { xRatio: 0.95, bayY: 0.65 },
                    { xRatio: 0.95, bayY: 8.35 },
                    { xRatio: 0.42, bayY: 8.85 },
                    { xRatio: 0.42, bayY: 8.0 },
                    { xRatio: 0.13, bayY: 8.0 },
                    { xRatio: 0.13, bayY: 9.15 },
                    { xRatio: 0.04, bayY: 9.15 },
                    { xRatio: 0.04, bayY: 0.65 },
                    { xRatio: 0.14, bayY: 0.65 },
                    { xRatio: 0.14, bayY: 0 }
                ]
            }
        ];
    }

    if (warehouseId === 'KHO 3') {
        return [
            {
                id: 'KHO3_main',
                label: 'Khối hàng chính',
                vertices: [
                    { xRatio: 0, bayY: 0 },
                    { xRatio: 0, bayY: 11 },
                    { xRatio: 1, bayY: 11 },
                    { xRatio: 1, bayY: 0 },
                    { xRatio: 0.85, bayY: 0 },
                    { xRatio: 0.85, bayY: 0.2 },
                    { xRatio: 0.96, bayY: 0.2 },
                    { xRatio: 0.96, bayY: 3.55 },
                    { xRatio: 0.68, bayY: 6.25 },
                    { xRatio: 0.55, bayY: 6.25 },
                    { xRatio: 0.04, bayY: 4.75 },
                    { xRatio: 0.04, bayY: 0.25 },
                    { xRatio: 0.40, bayY: 0.25 },
                    { xRatio: 0.40, bayY: 0 }
                ]
            }
        ];
    }

    // KHO 4: 4 polygons (Upper main stock + 3 smaller corner/side piles)
    return [
        {
            id: 'KHO4_main',
            label: 'Khối hàng trên (Ô 6–12)',
            vertices: [
                { xRatio: 0, bayY: 6.15 },
                { xRatio: 0, bayY: 12 },
                { xRatio: 1, bayY: 12 },
                { xRatio: 1, bayY: 6.15 },
                { xRatio: 0.95, bayY: 6.15 },
                { xRatio: 0.92, bayY: 8.35 },
                { xRatio: 0.06, bayY: 8.35 },
                { xRatio: 0.06, bayY: 6.15 }
            ]
        },
        {
            id: 'KHO4_mid_right',
            label: 'Cụm phải (Ô 3–4)',
            vertices: [
                { xRatio: 0.83, bayY: 3.0 },
                { xRatio: 0.83, bayY: 4.35 },
                { xRatio: 1, bayY: 4.35 },
                { xRatio: 1, bayY: 3.0 }
            ]
        },
        {
            id: 'KHO4_bottom_left',
            label: 'BÁCH KHOA (Ô 1)',
            color: '#F97316',
            vertices: [
                { xRatio: 0, bayY: 0 },
                { xRatio: 0, bayY: 1.25 },
                { xRatio: 0.28, bayY: 1.25 },
                { xRatio: 0.28, bayY: 0 }
            ]
        },
        {
            id: 'KHO4_bottom_right',
            label: 'Cụm đáy phải (Ô 1–2)',
            vertices: [
                { xRatio: 0.80, bayY: 0 },
                { xRatio: 0.80, bayY: 1.85 },
                { xRatio: 1, bayY: 1.85 },
                { xRatio: 1, bayY: 0 }
            ]
        }
    ];
}

export function getDefaultVisualMapState(): WarehouseVisualMapState {
    const now = new Date();
    const d = String(now.getDate()).padStart(2, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const y = now.getFullYear();

    return {
        title: 'TVPL - Sơ đồ kho cảng Nguyên Ngọc',
        updatedAtLabel: `06h00, ${d}/${m}/${y}`,
        containerYard: {
            loadedConts: 0,
            emptyConts: 784,
            overrideTotalConts: null,
            fillColor: '#FADBD8'
        },
        warehouses: {
            'KHO 1': {
                warehouseId: 'KHO 1',
                areaM2: 1080,
                totalBays: 6,
                fillColor: '#F7DF94',
                cargoName: 'VIÊN NÉN GỖ',
                overrideStockTons: null,
                polygons: createWarehousePresetPolygons('KHO 1', 6, 'DEFAULT')
            },
            'KHO 2': {
                warehouseId: 'KHO 2',
                areaM2: 1980,
                totalBays: 11,
                fillColor: '#00ADEF',
                cargoName: 'VIÊN NÉN GỖ',
                overrideStockTons: null,
                polygons: createWarehousePresetPolygons('KHO 2', 11, 'DEFAULT')
            },
            'KHO 3': {
                warehouseId: 'KHO 3',
                areaM2: 1980,
                totalBays: 11,
                fillColor: '#00B050',
                cargoName: 'VIÊN NÉN GỖ',
                overrideStockTons: null,
                polygons: createWarehousePresetPolygons('KHO 3', 11, 'DEFAULT')
            },
            'KHO 4': {
                warehouseId: 'KHO 4',
                areaM2: 5000,
                totalBays: 12,
                fillColor: '#FFFF00',
                cargoName: 'VIÊN NÉN GỖ',
                overrideStockTons: null,
                showConveyor: true,
                conveyorBayY: 5.8,
                polygons: createWarehousePresetPolygons('KHO 4', 12, 'DEFAULT')
            }
        }
    };
}

const INVENTORY_CACHE_TTL = 30_000;
const isInventoryTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';

let visualMapMemoryCache: { data: WarehouseVisualMapState; timestamp: number } | null = null;
let visualMapInFlight: Promise<WarehouseVisualMapState> | null = null;

let configsMemoryCache: { data: Record<ExtendedWarehouseId, WarehouseConfig>; timestamp: number } | null = null;
let configsInFlight: Promise<Record<ExtendedWarehouseId, WarehouseConfig>> | null = null;

let vehiclesMemoryCache: { data: Record<string, WarehouseVehicleMap>; timestamp: number } | null = null;
let vehiclesInFlight: Promise<Record<string, WarehouseVehicleMap>> | null = null;

let ticketsMemoryCache: { data: WarehouseInventoryTicket[]; timestamp: number } | null = null;
let ticketsInFlight: Promise<WarehouseInventoryTicket[]> | null = null;

let customCustomersMemoryCache: { data: CustomWarehouseCustomer[]; timestamp: number } | null = null;
let customCustomersInFlight: Promise<CustomWarehouseCustomer[]> | null = null;

let reportTemplatesMemoryCache: { data: Record<string, CustomerReportTemplateConfig>; timestamp: number } | null = null;
let reportTemplatesInFlight: Promise<Record<string, CustomerReportTemplateConfig>> | null = null;

export function invalidateInventoryCaches() {
    visualMapMemoryCache = null;
    visualMapInFlight = null;
    configsMemoryCache = null;
    configsInFlight = null;
    vehiclesMemoryCache = null;
    vehiclesInFlight = null;
    ticketsMemoryCache = null;
    ticketsInFlight = null;
    customCustomersMemoryCache = null;
    customCustomersInFlight = null;
    reportTemplatesMemoryCache = null;
    reportTemplatesInFlight = null;
}

export const WarehouseInventoryService = {
    normalizeWarehouseId,
    normalizePlateKey,
    normalizeCustomerKey,
    isTicketForCustomCustomer,
    getReportCustomerKey: resolveReportCustomerKey,
    getDefaultReportColumnsMeta,
    getDefaultReportTemplate,
    computeReportDate,
    parseToIsoDate,
    parseToTimeStr,
    formatIsoToDmy,
    classifyWeighbridgeRow,
    computeWarehouseFinalTable,
    parseWeighbridgeCsvText,
    snapMapVertex,
    createWarehousePresetPolygons,
    getDefaultVisualMapState,
    isPortDustTicket,
    isBachKhoaCustomer,
    isBachKhoaTicket,
    isEastwoodCustomer,
    isEastwoodTicket,
    getTicketCustomerGroup,
    getDefaultConfigs,
    invalidateInventoryCaches,

    clearPlaceMapCache() {
        cachedCustomPlaceMap = null;
        invalidateInventoryCaches();
    },

    async getVisualMapState(forceRefresh = false): Promise<WarehouseVisualMapState> {
        if (!isInventoryTestEnv && !forceRefresh && visualMapMemoryCache && (Date.now() - visualMapMemoryCache.timestamp < INVENTORY_CACHE_TTL)) {
            return visualMapMemoryCache.data;
        }
        if (!isInventoryTestEnv && !forceRefresh && visualMapInFlight) {
            return visualMapInFlight;
        }

        const fetchPromise = (async (): Promise<WarehouseVisualMapState> => {
            const defaults = getDefaultVisualMapState();
            const [local, settings] = await Promise.all([
                dbContext.get<WarehouseVisualMapState>(LOCAL_VISUAL_MAP_KEY),
                SettingsService.getSettings().catch(() => null)
            ]);
            const remote: WarehouseVisualMapState | null = settings?.warehouse_visual_map || null;

            const source = remote || local;
            if (!source) return defaults;

            const merged: WarehouseVisualMapState = {
                title: source.title || defaults.title,
                updatedAtLabel: source.updatedAtLabel || defaults.updatedAtLabel,
                containerYard: {
                    ...defaults.containerYard,
                    ...(source.containerYard || {})
                },
                warehouses: {
                    'KHO 1': {
                        ...defaults.warehouses['KHO 1'],
                        ...(source.warehouses?.['KHO 1'] || {}),
                        polygons: Array.isArray(source.warehouses?.['KHO 1']?.polygons) && source.warehouses['KHO 1'].polygons.length > 0
                            ? source.warehouses['KHO 1'].polygons
                            : defaults.warehouses['KHO 1'].polygons
                    },
                    'KHO 2': {
                        ...defaults.warehouses['KHO 2'],
                        ...(source.warehouses?.['KHO 2'] || {}),
                        polygons: Array.isArray(source.warehouses?.['KHO 2']?.polygons) && source.warehouses['KHO 2'].polygons.length > 0
                            ? source.warehouses['KHO 2'].polygons
                            : defaults.warehouses['KHO 2'].polygons
                    },
                    'KHO 3': {
                        ...defaults.warehouses['KHO 3'],
                        ...(source.warehouses?.['KHO 3'] || {}),
                        polygons: Array.isArray(source.warehouses?.['KHO 3']?.polygons) && source.warehouses['KHO 3'].polygons.length > 0
                            ? source.warehouses['KHO 3'].polygons
                            : defaults.warehouses['KHO 3'].polygons
                    },
                    'KHO 4': {
                        ...defaults.warehouses['KHO 4'],
                        ...(source.warehouses?.['KHO 4'] || {}),
                        polygons: Array.isArray(source.warehouses?.['KHO 4']?.polygons) && source.warehouses['KHO 4'].polygons.length > 0
                            ? source.warehouses['KHO 4'].polygons
                            : defaults.warehouses['KHO 4'].polygons
                    }
                },
                updatedAt: source.updatedAt,
                updatedBy: source.updatedBy
            };

            await dbContext.set(LOCAL_VISUAL_MAP_KEY, merged);
            if (!isInventoryTestEnv) {
                visualMapMemoryCache = { data: merged, timestamp: Date.now() };
            }
            return merged;
        })();

        if (!isInventoryTestEnv && !forceRefresh) {
            visualMapInFlight = fetchPromise.finally(() => {
                visualMapInFlight = null;
            });
            return visualMapInFlight;
        }
        return fetchPromise;
    },

    async saveVisualMapState(state: WarehouseVisualMapState): Promise<boolean> {
        const payload: WarehouseVisualMapState = {
            ...state,
            updatedAt: new Date().toISOString()
        };
        await dbContext.set(LOCAL_VISUAL_MAP_KEY, payload);
        if (!isInventoryTestEnv) {
            visualMapMemoryCache = { data: payload, timestamp: Date.now() };
        }

        try {
            await SettingsService.updateSettings({ warehouse_visual_map: payload });
        } catch (err) {
            console.warn('Supabase saveVisualMapState fallback to local:', err);
        }
        return true;
    },

    async getConfigs(forceRefresh = false): Promise<Record<ExtendedWarehouseId, WarehouseConfig>> {
        if (!isInventoryTestEnv && !forceRefresh && configsMemoryCache && (Date.now() - configsMemoryCache.timestamp < INVENTORY_CACHE_TTL)) {
            return configsMemoryCache.data;
        }
        if (!isInventoryTestEnv && !forceRefresh && configsInFlight) {
            return configsInFlight;
        }

        const fetchPromise = (async (): Promise<Record<ExtendedWarehouseId, WarehouseConfig>> => {
            const defaults = getDefaultConfigs();
            const local = (await dbContext.get<Record<ExtendedWarehouseId, WarehouseConfig>>(LOCAL_CONFIGS_KEY)) || {} as Record<ExtendedWarehouseId, WarehouseConfig>;
            let merged: Record<ExtendedWarehouseId, WarehouseConfig> = {
                'KHO 1': { ...defaults['KHO 1'], ...(local['KHO 1'] || {}) },
                'KHO 2': { ...defaults['KHO 2'], ...(local['KHO 2'] || {}) },
                'KHO 3': { ...defaults['KHO 3'], ...(local['KHO 3'] || {}) },
                'KHO 4': { ...defaults['KHO 4'], ...(local['KHO 4'] || {}) },
                'KHO 4 - BK': { ...defaults['KHO 4 - BK'], ...(local['KHO 4 - BK'] || {}) }
            };

            if (!dedicatedTablesMissing) {
                try {
                    const { data, error } = await supabase
                        .from('warehouse_configs')
                        .select('*');
                    if (error && isTableMissingError(error)) {
                        dedicatedTablesMissing = true;
                    } else if (!error && Array.isArray(data) && (data.length > 0 || import.meta.env?.MODE !== 'test')) {
                        // Supabase Cloud là nguồn chuẩn: không giữ config cục bộ cũ nếu trên Cloud không còn
                        merged = getDefaultConfigs();
                        for (const row of data) {
                            const rawWhId = String(row.warehouse_id || '').trim();
                            if (rawWhId === 'KHO 4 - BK' || rawWhId === 'KHO 4 (BK)') {
                                merged['KHO 4 - BK'] = {
                                    warehouseId: 'KHO 4 - BK',
                                    initialStock: Number(row.initial_stock) || 0,
                                    initialDate: row.initial_date || '',
                                    currentCustomer: row.current_customer || 'BÁCH KHOA',
                                    dailyRemarks: row.daily_remarks || {},
                                    updatedAt: row.updated_at
                                };
                            } else {
                                const whId = normalizeWarehouseId(row.warehouse_id);
                                if (whId) {
                                    merged[whId] = {
                                        warehouseId: whId,
                                        initialStock: Number(row.initial_stock) || 0,
                                        initialDate: row.initial_date || '',
                                        currentCustomer: row.current_customer || merged[whId].currentCustomer,
                                        dailyRemarks: row.daily_remarks || {},
                                        updatedAt: row.updated_at
                                    };
                                }
                            }
                        }
                        await dbContext.set(LOCAL_CONFIGS_KEY, merged);
                    }
                } catch (err) {
                    console.warn('Fallback to local warehouse_configs:', err);
                }
            }

            if (dedicatedTablesMissing) {
                const fb = await loadFallbackStateFromContentSettings();
                if (fb?.configs) {
                    const fbConfigs = fb.configs as Record<string, any>;
                    for (const whKey of ['KHO 1', 'KHO 2', 'KHO 3', 'KHO 4', 'KHO 4 - BK'] as ExtendedWarehouseId[]) {
                        if (fbConfigs[whKey]) {
                            merged[whKey] = { ...merged[whKey], ...fbConfigs[whKey] };
                        }
                    }
                    await dbContext.set(LOCAL_CONFIGS_KEY, merged);
                }
            }

            // Sanitize customer names and dailyRemarks to eliminate date strings or Excel date serial artifacts
            merged['KHO 4'].currentCustomer = sanitizeCustomerName(merged['KHO 4'].currentCustomer, 'EASTWOOD');
            merged['KHO 4 - BK'].currentCustomer = sanitizeCustomerName(merged['KHO 4 - BK'].currentCustomer, 'BÁCH KHOA');
            merged['KHO 1'].currentCustomer = sanitizeCustomerName(merged['KHO 1'].currentCustomer, 'GỖ BÌNH ĐỊNH');
            merged['KHO 2'].currentCustomer = sanitizeCustomerName(merged['KHO 2'].currentCustomer, 'GỖ BÌNH ĐỊNH');
            merged['KHO 3'].currentCustomer = sanitizeCustomerName(merged['KHO 3'].currentCustomer, 'GỖ BÌNH ĐỊNH');

            const cleanedConfigsToSave: WarehouseConfig[] = [];
            for (const whKey of ['KHO 1', 'KHO 2', 'KHO 3', 'KHO 4', 'KHO 4 - BK'] as ExtendedWarehouseId[]) {
                if (merged[whKey]) {
                    const { cleaned, hadInvalid } = sanitizeDailyRemarks(merged[whKey].dailyRemarks);
                    if (hadInvalid) {
                        merged[whKey].dailyRemarks = cleaned;
                        cleanedConfigsToSave.push(merged[whKey]);
                    }
                }
            }
            if (cleanedConfigsToSave.length > 0) {
                await this.saveConfigsBulk(cleanedConfigsToSave);
            }

            if (!isInventoryTestEnv) {
                configsMemoryCache = { data: merged, timestamp: Date.now() };
            }
            return merged;
        })();

        if (!isInventoryTestEnv && !forceRefresh) {
            configsInFlight = fetchPromise.finally(() => {
                configsInFlight = null;
            });
            return configsInFlight;
        }
        return fetchPromise;
    },

    async getCustomCustomers(forceRefresh = false): Promise<CustomWarehouseCustomer[]> {
        if (!isInventoryTestEnv && !forceRefresh && customCustomersMemoryCache && (Date.now() - customCustomersMemoryCache.timestamp < INVENTORY_CACHE_TTL)) {
            return customCustomersMemoryCache.data;
        }
        if (!isInventoryTestEnv && !forceRefresh && customCustomersInFlight) {
            return customCustomersInFlight;
        }

        const run = async (): Promise<CustomWarehouseCustomer[]> => {
            const local = (await dbContext.get<CustomWarehouseCustomer[]>(LOCAL_CUSTOM_CUSTOMERS_KEY)) || [];
            let result = Array.isArray(local) ? [...local] : [];

            try {
                const settings = await SettingsService.getSettings(forceRefresh);
                const remote = settings?.warehouse_custom_customers;
                if (Array.isArray(remote)) {
                    result = [...remote];
                    await dbContext.set(LOCAL_CUSTOM_CUSTOMERS_KEY, result);
                }
            } catch (err) {
                console.warn('getCustomCustomers settings fallback:', err);
            }

            if (!isInventoryTestEnv) {
                customCustomersMemoryCache = { data: result, timestamp: Date.now() };
            }
            return result;
        };

        if (isInventoryTestEnv) {
            return run();
        }
        customCustomersInFlight = run().finally(() => {
            customCustomersInFlight = null;
        });
        return customCustomersInFlight;
    },

    async saveCustomCustomer(
        customer: Omit<CustomWarehouseCustomer, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
    ): Promise<CustomWarehouseCustomer> {
        const current = await this.getCustomCustomers();
        const nowIso = new Date().toISOString();
        const cleanedName = (customer.customerName || '').trim();
        const normTarget = normalizeCustomerKey(cleanedName);

        const existingIdx = current.findIndex(c =>
            (customer.id && c.id === customer.id) ||
            (c.warehouseId === customer.warehouseId && normalizeCustomerKey(c.customerName) === normTarget)
        );

        const existing = existingIdx >= 0 ? current[existingIdx] : undefined;
        const saved: CustomWarehouseCustomer = {
            id: existing?.id || customer.id || `cust_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            customerName: cleanedName,
            warehouseId: customer.warehouseId,
            initialStock: Number(customer.initialStock) || 0,
            initialDate: customer.initialDate || '',
            dailyRemarks: customer.dailyRemarks || {},
            createdAt: existing?.createdAt || customer.createdAt || nowIso,
            updatedAt: nowIso
        };

        const updated = [...current];
        if (existingIdx >= 0) {
            updated[existingIdx] = saved;
        } else {
            updated.push(saved);
        }

        await dbContext.set(LOCAL_CUSTOM_CUSTOMERS_KEY, updated);
        if (!isInventoryTestEnv) {
            customCustomersMemoryCache = { data: updated, timestamp: Date.now() };
        }

        try {
            await SettingsService.updateSettings({ warehouse_custom_customers: updated });
        } catch (err) {
            console.warn('saveCustomCustomer SettingsService fallback:', err);
        }

        return saved;
    },

    async deleteCustomCustomer(id: string, customerName?: string, warehouseId?: WarehouseId): Promise<boolean> {
        customCustomersMemoryCache = null;
        SettingsService.invalidateCache();
        const current = await this.getCustomCustomers(true);
        const normName = customerName ? normalizeCustomerKey(customerName) : '';
        const filtered = current.filter(c => {
            if (c.id === id) return false;
            if (normName && normalizeCustomerKey(c.customerName) === normName && (!warehouseId || c.warehouseId === warehouseId)) {
                return false;
            }
            return true;
        });
        await dbContext.set(LOCAL_CUSTOM_CUSTOMERS_KEY, filtered);
        if (!isInventoryTestEnv) {
            customCustomersMemoryCache = { data: filtered, timestamp: Date.now() };
        }

        try {
            await SettingsService.updateSettings({ warehouse_custom_customers: filtered });
            SettingsService.invalidateCache();
        } catch (err) {
            console.warn('deleteCustomCustomer SettingsService fallback:', err);
        }

        return true;
    },

    async getReportTemplates(forceRefresh = false): Promise<Record<string, CustomerReportTemplateConfig>> {
        if (!isInventoryTestEnv && !forceRefresh && reportTemplatesMemoryCache && (Date.now() - reportTemplatesMemoryCache.timestamp < INVENTORY_CACHE_TTL)) {
            return reportTemplatesMemoryCache.data;
        }
        if (!isInventoryTestEnv && !forceRefresh && reportTemplatesInFlight) {
            return reportTemplatesInFlight;
        }

        const run = async (): Promise<Record<string, CustomerReportTemplateConfig>> => {
            const local = (await dbContext.get<Record<string, CustomerReportTemplateConfig>>(LOCAL_REPORT_TEMPLATES_KEY)) || {};
            let result: Record<string, CustomerReportTemplateConfig> =
                local && typeof local === 'object' ? { ...local } : {};

            try {
                const settings = await SettingsService.getSettings(forceRefresh);
                const remote = settings?.warehouse_report_templates;
                if (remote && typeof remote === 'object') {
                    result = { ...remote };
                    await dbContext.set(LOCAL_REPORT_TEMPLATES_KEY, result);
                }
            } catch (err) {
                console.warn('getReportTemplates settings fallback:', err);
            }

            if (!isInventoryTestEnv) {
                reportTemplatesMemoryCache = { data: result, timestamp: Date.now() };
            }
            return result;
        };

        if (isInventoryTestEnv) {
            return run();
        }
        reportTemplatesInFlight = run().finally(() => {
            reportTemplatesInFlight = null;
        });
        return reportTemplatesInFlight;
    },

    async getCustomerReportTemplate(
        customerKey: ReportCustomerKey,
        forceRefresh = false
    ): Promise<CustomerReportTemplateConfig> {
        const all = await this.getReportTemplates(forceRefresh);
        return normalizeCustomerReportTemplate(customerKey, all[customerKey]);
    },

    async saveReportTemplate(
        customerKey: ReportCustomerKey,
        config: CustomerReportTemplateConfig
    ): Promise<boolean> {
        const current = await this.getReportTemplates();
        const normalized = normalizeCustomerReportTemplate(customerKey, {
            ...config,
            customerKey,
            updatedAt: new Date().toISOString()
        });
        const updated: Record<string, CustomerReportTemplateConfig> = {
            ...current,
            [customerKey]: normalized
        };

        await dbContext.set(LOCAL_REPORT_TEMPLATES_KEY, updated);
        if (!isInventoryTestEnv) {
            reportTemplatesMemoryCache = { data: updated, timestamp: Date.now() };
        }

        try {
            await SettingsService.updateSettings({ warehouse_report_templates: updated });
        } catch (err) {
            console.warn('saveReportTemplate SettingsService fallback:', err);
        }
        return true;
    },

    async resetReportTemplate(customerKey: ReportCustomerKey): Promise<boolean> {
        reportTemplatesMemoryCache = null;
        const current = await this.getReportTemplates();
        const updated: Record<string, CustomerReportTemplateConfig> = { ...current };
        delete updated[customerKey];

        await dbContext.set(LOCAL_REPORT_TEMPLATES_KEY, updated);
        if (!isInventoryTestEnv) {
            reportTemplatesMemoryCache = { data: updated, timestamp: Date.now() };
        }

        try {
            await SettingsService.updateSettings({ warehouse_report_templates: updated });
            SettingsService.invalidateCache();
        } catch (err) {
            console.warn('resetReportTemplate SettingsService fallback:', err);
        }
        return true;
    },

    async saveConfig(config: WarehouseConfig): Promise<boolean> {
        const defaults = getDefaultConfigs();
        const local = (await dbContext.get<Record<ExtendedWarehouseId, WarehouseConfig>>(LOCAL_CONFIGS_KEY)) || {} as Record<ExtendedWarehouseId, WarehouseConfig>;
        const current: Record<ExtendedWarehouseId, WarehouseConfig> = {
            'KHO 1': { ...defaults['KHO 1'], ...(local['KHO 1'] || {}) },
            'KHO 2': { ...defaults['KHO 2'], ...(local['KHO 2'] || {}) },
            'KHO 3': { ...defaults['KHO 3'], ...(local['KHO 3'] || {}) },
            'KHO 4': { ...defaults['KHO 4'], ...(local['KHO 4'] || {}) },
            'KHO 4 - BK': { ...defaults['KHO 4 - BK'], ...(local['KHO 4 - BK'] || {}) }
        };
        const whKey = config.warehouseId as ExtendedWarehouseId;
        current[whKey] = {
            ...config,
            updatedAt: new Date().toISOString()
        };
        await dbContext.set(LOCAL_CONFIGS_KEY, current);
        if (!isInventoryTestEnv) {
            configsMemoryCache = { data: current, timestamp: Date.now() };
        }

        let cloudSuccess = true;
        if (!dedicatedTablesMissing) {
            try {
                const { error } = await supabase
                    .from('warehouse_configs')
                    .upsert({
                        warehouse_id: config.warehouseId,
                        initial_stock: Number(config.initialStock) || 0,
                        initial_date: config.initialDate || '',
                        current_customer: config.currentCustomer || '',
                        daily_remarks: config.dailyRemarks || {},
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'warehouse_id' });
                if (error) {
                    if (isTableMissingError(error)) {
                        dedicatedTablesMissing = true;
                    } else if (isCheckConstraintError(error)) {
                        console.warn(
                            `Supabase saveConfig CHECK constraint (23514) fallback to content_settings for "${config.warehouseId}":`,
                            error.message
                        );
                        await syncFallbackStateToContentSettings();
                    } else {
                        console.warn('Supabase saveConfig error (stored locally):', error.message);
                        cloudSuccess = false;
                    }
                }
            } catch (err) {
                console.warn('Supabase saveConfig fallback:', err);
                cloudSuccess = false;
            }
        }

        if (dedicatedTablesMissing) {
            await syncFallbackStateToContentSettings();
        }
        return cloudSuccess;
    },

    async saveConfigsBulk(
        configsList: WarehouseConfig[],
        errorsOut?: string[],
        warningsOut?: string[]
    ): Promise<boolean> {
        if (!configsList || configsList.length === 0) return true;

        const defaults = getDefaultConfigs();
        const local = (await dbContext.get<Record<ExtendedWarehouseId, WarehouseConfig>>(LOCAL_CONFIGS_KEY)) || {} as Record<ExtendedWarehouseId, WarehouseConfig>;
        const current: Record<ExtendedWarehouseId, WarehouseConfig> = {
            'KHO 1': { ...defaults['KHO 1'], ...(local['KHO 1'] || {}) },
            'KHO 2': { ...defaults['KHO 2'], ...(local['KHO 2'] || {}) },
            'KHO 3': { ...defaults['KHO 3'], ...(local['KHO 3'] || {}) },
            'KHO 4': { ...defaults['KHO 4'], ...(local['KHO 4'] || {}) },
            'KHO 4 - BK': { ...defaults['KHO 4 - BK'], ...(local['KHO 4 - BK'] || {}) }
        };

        const nowIso = new Date().toISOString();
        const dedupedRows = new Map<string, any>();

        for (const config of configsList) {
            if (!config || !config.warehouseId) continue;
            const whKey = config.warehouseId as ExtendedWarehouseId;
            current[whKey] = {
                ...config,
                updatedAt: nowIso
            };
            dedupedRows.set(config.warehouseId, {
                warehouse_id: config.warehouseId,
                initial_stock: Number(config.initialStock) || 0,
                initial_date: config.initialDate || '',
                current_customer: config.currentCustomer || '',
                daily_remarks: config.dailyRemarks || {},
                updated_at: nowIso
            });
        }

        await dbContext.set(LOCAL_CONFIGS_KEY, current);
        if (!isInventoryTestEnv) {
            configsMemoryCache = { data: current, timestamp: Date.now() };
        }

        let cloudSuccess = true;
        const dbRows = Array.from(dedupedRows.values());
        if (dbRows.length > 0 && !dedicatedTablesMissing) {
            try {
                const { error } = await supabase
                    .from('warehouse_configs')
                    .upsert(dbRows, { onConflict: 'warehouse_id' });
                if (error) {
                    if (isTableMissingError(error)) {
                        dedicatedTablesMissing = true;
                    } else if (isCheckConstraintError(error)) {
                        const standardRows = dbRows.filter(r =>
                            ALL_WAREHOUSES.includes(r.warehouse_id as WarehouseId)
                        );
                        const nonStandardKeys = dbRows
                            .filter(r => !ALL_WAREHOUSES.includes(r.warehouse_id as WarehouseId))
                            .map(r => r.warehouse_id);
                        if (standardRows.length > 0) {
                            const { error: retryError } = await supabase
                                .from('warehouse_configs')
                                .upsert(standardRows, { onConflict: 'warehouse_id' });
                            if (retryError) {
                                console.warn('Supabase saveConfigsBulk standard fallback error:', retryError.message);
                                errorsOut?.push(`Lỗi đồng bộ cấu hình kho lên Cloud: ${retryError.message}`);
                                cloudSuccess = false;
                            }
                        }
                        await syncFallbackStateToContentSettings();
                        const warnMsg = `Cấu hình ${nonStandardKeys.join(', ') || 'mở rộng'} chưa chạy migration CHECK constraint (23514) trên Supabase nên đã lưu dự phòng vào content_settings.`;
                        console.warn('Supabase saveConfigsBulk warning:', warnMsg);
                        warningsOut?.push(warnMsg);
                    } else {
                        console.warn('Supabase saveConfigsBulk error (stored locally):', error.message);
                        errorsOut?.push(`Lỗi đồng bộ cấu hình kho lên Cloud: ${error.message}`);
                        cloudSuccess = false;
                    }
                }
            } catch (err: any) {
                console.warn('Supabase saveConfigsBulk fallback:', err);
                errorsOut?.push(`Lỗi đồng bộ cấu hình kho lên Cloud: ${err?.message || String(err)}`);
                cloudSuccess = false;
            }
        }

        if (dedicatedTablesMissing) {
            await syncFallbackStateToContentSettings();
        }
        return cloudSuccess;
    },

    async getVehicles(forceRefresh = false): Promise<Record<string, WarehouseVehicleMap>> {
        if (!isInventoryTestEnv && !forceRefresh && vehiclesMemoryCache && (Date.now() - vehiclesMemoryCache.timestamp < INVENTORY_CACHE_TTL)) {
            return vehiclesMemoryCache.data;
        }
        if (!isInventoryTestEnv && !forceRefresh && vehiclesInFlight) {
            return vehiclesInFlight;
        }

        const fetchPromise = (async (): Promise<Record<string, WarehouseVehicleMap>> => {
            const map: Record<string, WarehouseVehicleMap> = {};

            // Load all 4 vehicle sources in parallel and merge in strict priority order:
            // 1. VehicleService.getVehicles()
            // 2. IndexedDB allocator_vehicles
            // 3. IndexedDB warehouse_vehicles
            // 4. Remote warehouse_vehicles
            const [wbVehicles, directAllocator, local, remoteRes] = await Promise.all([
                VehicleService.getVehicles(forceRefresh).catch((e) => {
                    console.warn('[WarehouseInventoryService] Failed to load vehicles from VehicleService:', e);
                    return [] as any[];
                }),
                dbContext.get<any[]>('allocator_vehicles').catch(() => [] as any[]),
                dbContext.get<Record<string, WarehouseVehicleMap>>(LOCAL_VEHICLES_KEY).catch(() => ({} as Record<string, WarehouseVehicleMap>)),
                !dedicatedTablesMissing
                    ? Promise.resolve(supabase.from('warehouse_vehicles').select('*')).catch((err) => {
                        console.warn('Fallback to local warehouse_vehicles:', err);
                        return { data: null, error: null };
                    })
                    : Promise.resolve({ data: null, error: null })
            ]);

            // 1. Nạp từ VehicleService
            if (Array.isArray(wbVehicles)) {
                for (const v of wbVehicles) {
                    if (!v) continue;
                    const cName = (v.carrierName || '').trim();
                    if (!cName) continue;

                    const key = normalizePlateKey(v.plateNumber);
                    if (key) {
                        map[key] = {
                            vehiclePlate: key,
                            displayPlate: v.plateNumber,
                            carrierName: cName
                        };
                    }
                    if (v.moocNumber) {
                        const mKey = normalizePlateKey(v.moocNumber);
                        if (mKey && !map[mKey]) {
                            map[mKey] = {
                                vehiclePlate: mKey,
                                displayPlate: v.moocNumber,
                                carrierName: cName
                            };
                        }
                    }
                    if (v.plateNumber && v.moocNumber) {
                        const combinedKey = normalizePlateKey(`${v.plateNumber}/${v.moocNumber}`);
                        if (combinedKey && !map[combinedKey]) {
                            map[combinedKey] = {
                                vehiclePlate: combinedKey,
                                displayPlate: `${v.plateNumber}/${v.moocNumber}`,
                                carrierName: cName
                            };
                        }
                    }
                }
            }

            // 2. Nạp thêm từ IndexedDB allocator_vehicles
            if (Array.isArray(directAllocator)) {
                for (const v of directAllocator) {
                    if (!v) continue;
                    const cName = (v.carrierName || '').trim();
                    if (!cName) continue;
                    const key = normalizePlateKey(v.plateNumber);
                    if (key && !map[key]) {
                        map[key] = {
                            vehiclePlate: key,
                            displayPlate: v.plateNumber,
                            carrierName: cName
                        };
                    }
                    if (v.moocNumber) {
                        const mKey = normalizePlateKey(v.moocNumber);
                        if (mKey && !map[mKey]) {
                            map[mKey] = {
                                vehiclePlate: mKey,
                                displayPlate: v.moocNumber,
                                carrierName: cName
                            };
                        }
                    }
                }
            }

            // 3. Nạp từ local IndexedDB LOCAL_VEHICLES_KEY
            if (local && typeof local === 'object') {
                for (const [k, v] of Object.entries(local)) {
                    if (k && v && v.carrierName && !map[k]) {
                        map[k] = v;
                    }
                }
            }

            // 4. Nạp từ bảng warehouse_vehicles trên Supabase
            if (remoteRes) {
                const { data, error } = remoteRes as any;
                if (error && isTableMissingError(error)) {
                    dedicatedTablesMissing = true;
                } else if (!error && Array.isArray(data) && data.length > 0) {
                    for (const r of data) {
                        const key = normalizePlateKey(r.vehicle_plate || r.display_plate);
                        if (key && r.carrier_name && !map[key]) {
                            map[key] = {
                                vehiclePlate: key,
                                displayPlate: r.display_plate || r.vehicle_plate,
                                carrierName: r.carrier_name
                            };
                        }
                    }
                }
            }

            if (dedicatedTablesMissing && Object.keys(map).length === 0) {
                const fb = await loadFallbackStateFromContentSettings();
                if (fb?.vehicles) {
                    for (const [k, v] of Object.entries(fb.vehicles)) {
                        if (k && v && !map[k]) {
                            map[k] = v as WarehouseVehicleMap;
                        }
                    }
                }
            }

            try {
                await dbContext.set(LOCAL_VEHICLES_KEY, map);
            } catch (_) {}

            if (!isInventoryTestEnv) {
                vehiclesMemoryCache = { data: map, timestamp: Date.now() };
            }
            return map;
        })();

        if (!isInventoryTestEnv && !forceRefresh) {
            vehiclesInFlight = fetchPromise.finally(() => {
                vehiclesInFlight = null;
            });
            return vehiclesInFlight;
        }
        return fetchPromise;
    },

    async saveVehiclesBulk(vehicles: WarehouseVehicleMap[]): Promise<number> {
        if (!vehicles || vehicles.length === 0) return 0;
        const current = (await dbContext.get<Record<string, WarehouseVehicleMap>>(LOCAL_VEHICLES_KEY)) || {};
        const dedupedDbRows = new Map<string, any>();
        const nowIso = new Date().toISOString();

        for (const v of vehicles) {
            const key = normalizePlateKey(v.vehiclePlate || v.displayPlate);
            if (!key || !v.carrierName) continue;
            current[key] = {
                vehiclePlate: key,
                displayPlate: (v.displayPlate || v.vehiclePlate).trim(),
                carrierName: v.carrierName.trim()
            };
            dedupedDbRows.set(key, {
                vehicle_plate: key,
                display_plate: current[key].displayPlate,
                carrier_name: current[key].carrierName,
                updated_at: nowIso
            });
        }

        const dbRows = Array.from(dedupedDbRows.values());
        await dbContext.set(LOCAL_VEHICLES_KEY, current);
        vehiclesMemoryCache = null;

        if (dbRows.length > 0 && !dedicatedTablesMissing) {
            const chunkSize = 500;
            for (let i = 0; i < dbRows.length; i += chunkSize) {
                const chunk = dbRows.slice(i, i + chunkSize);
                const { error } = await supabase.from('warehouse_vehicles').upsert(chunk, { onConflict: 'vehicle_plate' });
                if (error) {
                    if (isTableMissingError(error)) {
                        dedicatedTablesMissing = true;
                        break;
                    }
                    console.warn('Supabase saveVehiclesBulk error (saved locally):', error.message);
                    throw new Error(`Lỗi đồng bộ danh sách xe lên Cloud: ${error.message}`);
                }
            }
        }

        if (dedicatedTablesMissing) {
            await syncFallbackStateToContentSettings();
        }
        return dbRows.length;
    },

    async deleteVehicle(vehiclePlate: string): Promise<boolean> {
        const key = normalizePlateKey(vehiclePlate);
        const current = (await dbContext.get<Record<string, WarehouseVehicleMap>>(LOCAL_VEHICLES_KEY)) || {};
        delete current[key];
        await dbContext.set(LOCAL_VEHICLES_KEY, current);
        vehiclesMemoryCache = null;
        if (!dedicatedTablesMissing) {
            try {
                await supabase.from('warehouse_vehicles').delete().eq('vehicle_plate', key);
            } catch (_) {}
        } else {
            await syncFallbackStateToContentSettings();
        }
        return true;
    },

    async getAllTickets(forceRefresh = false): Promise<WarehouseInventoryTicket[]> {
        if (!isInventoryTestEnv && !forceRefresh && ticketsMemoryCache && (Date.now() - ticketsMemoryCache.timestamp < INVENTORY_CACHE_TTL)) {
            return ticketsMemoryCache.data;
        }
        if (!isInventoryTestEnv && !forceRefresh && ticketsInFlight) {
            return ticketsInFlight;
        }

        const fetchPromise = (async (): Promise<WarehouseInventoryTicket[]> => {
            const localRaw = (await dbContext.get<WarehouseInventoryTicket[]>(LOCAL_TICKETS_KEY)) || [];
            const local = localRaw.map(sanitizeLoadedTicketWeights);
            let finalTickets: WarehouseInventoryTicket[] = [];
            let resolvedFromRemoteOrFb = false;

            if (!dedicatedTablesMissing) {
                try {
                    const allRemote: WarehouseInventoryTicket[] = [];
                    const pageSize = 1000;
                    let from = 0;
                    let hasError = false;

                    while (true) {
                        const { data, error } = await supabase
                            .from('warehouse_inventory_tickets')
                            .select('*')
                            .order('report_date', { ascending: true })
                            .order('weigh_out_time', { ascending: true })
                            .order('id', { ascending: true })
                            .range(from, from + pageSize - 1);

                        if (error) {
                            if (isTableMissingError(error)) {
                                dedicatedTablesMissing = true;
                            }
                            hasError = true;
                            break;
                        }
                        if (!data || data.length === 0) break;
                        allRemote.push(...data.map(mapDbTicketToModel));
                        if (data.length < pageSize) break;
                        from += pageSize;
                    }

                    if (!hasError && (allRemote.length > 0 || import.meta.env?.MODE !== 'test')) {
                        // Supabase Cloud là nguồn dữ liệu chuẩn duy nhất:
                        // Không tự ý lấy hoặc trộn lại các phiếu cũ nằm trong IndexedDB cục bộ trên máy tính khi dữ liệu không tồn tại trên Cloud
                        const localLookupIndex = createTicketLookupIndex(local);
                        const remoteDedupIndex = createTicketLookupIndex([]);
                        const duplicateRemoteIdsToDelete: string[] = [];

                        for (const t of allRemote) {
                            const existingLocal = findMatchingExistingTicket(localLookupIndex, t);
                            if (existingLocal) {
                                if (existingLocal.originWarehouseName && !t.originWarehouseName) {
                                    t.originWarehouseName = existingLocal.originWarehouseName;
                                }
                                if (existingLocal.originArea && !t.originArea) {
                                    t.originArea = existingLocal.originArea;
                                }
                            }

                            const existingRemote = findMatchingExistingTicket(remoteDedupIndex, t);
                            if (existingRemote) {
                                // Tránh nhân đôi phiếu cân cùng số phiếu trên Cloud (ví dụ 1 bản từ Excel _row và 1 bản từ CSV _HH:mm:ss,
                                // hoặc bản cũ IMPORT vs bản mới EXPORT sau khi người dùng sửa phiếu)
                                const upgradedTime =
                                    existingRemote.id.endsWith('_00:00:00') &&
                                    Boolean(t.weighOutTime) &&
                                    !t.id.endsWith('_00:00:00');
                                const newerFlowOrWh =
                                    (existingRemote.flowType !== t.flowType || existingRemote.warehouseId !== t.warehouseId) &&
                                    Boolean(t.createdAt && existingRemote.createdAt && t.createdAt > existingRemote.createdAt);
                                const keepIncoming = upgradedTime || newerFlowOrWh;
                                const winnerId = keepIncoming ? t.id : existingRemote.id;
                                const loserId = keepIncoming ? existingRemote.id : t.id;
                                const mergedTicket: WarehouseInventoryTicket = {
                                    ...(keepIncoming ? existingRemote : t),
                                    ...(keepIncoming ? t : existingRemote),
                                    id: winnerId,
                                    weighInDate: (keepIncoming ? t.weighInDate : existingRemote.weighInDate) || existingRemote.weighInDate || t.weighInDate,
                                    weighInTime: (keepIncoming ? t.weighInTime : existingRemote.weighInTime) || existingRemote.weighInTime || t.weighInTime,
                                    weighOutDate: (keepIncoming ? t.weighOutDate : existingRemote.weighOutDate) || existingRemote.weighOutDate || t.weighOutDate,
                                    weighOutTime: (keepIncoming ? t.weighOutTime : existingRemote.weighOutTime) || existingRemote.weighOutTime || t.weighOutTime,
                                    factoryWeight:
                                        (t.factoryWeight != null && t.factoryWeight > 0 ? t.factoryWeight : null) ??
                                        (existingRemote.factoryWeight != null && existingRemote.factoryWeight > 0 ? existingRemote.factoryWeight : null),
                                    bargeInfo: existingRemote.bargeInfo || t.bargeInfo,
                                    vesselName: existingRemote.vesselName || t.vesselName,
                                    carrierName: existingRemote.carrierName || t.carrierName,
                                    sourceOrRemark: existingRemote.sourceOrRemark || t.sourceOrRemark,
                                    originWarehouseName: existingRemote.originWarehouseName || t.originWarehouseName,
                                    originArea: existingRemote.originArea || t.originArea,
                                    rawNote: existingRemote.rawNote || t.rawNote,
                                    maLenh: existingRemote.maLenh || t.maLenh
                                };
                                removeTicketFromIndex(remoteDedupIndex, existingRemote);
                                addTicketToIndex(remoteDedupIndex, mergedTicket);
                                if (loserId !== winnerId) {
                                    duplicateRemoteIdsToDelete.push(loserId);
                                }
                            } else {
                                addTicketToIndex(remoteDedupIndex, t);
                            }
                        }

                        if (duplicateRemoteIdsToDelete.length > 0 && !dedicatedTablesMissing) {
                            const chunkSize = 80;
                            for (let i = 0; i < duplicateRemoteIdsToDelete.length; i += chunkSize) {
                                const chunk = duplicateRemoteIdsToDelete.slice(i, i + chunkSize);
                                supabase
                                    .from('warehouse_inventory_tickets')
                                    .delete()
                                    .in('id', chunk)
                                    .then(() => {}, () => {});
                            }
                        }

                        finalTickets = Array.from(remoteDedupIndex.byId.values()).sort(compareTicketsOrder);
                        resolvedFromRemoteOrFb = true;
                    }
                } catch (err) {
                    console.warn('Fallback to local warehouse_inventory_tickets:', err);
                }
            }

            if (!resolvedFromRemoteOrFb && dedicatedTablesMissing && local.length === 0) {
                const fb = await loadFallbackStateFromContentSettings();
                if (fb?.tickets && Array.isArray(fb.tickets) && fb.tickets.length > 0) {
                    finalTickets = fb.tickets.map(sanitizeLoadedTicketWeights).sort(compareTicketsOrder);
                    resolvedFromRemoteOrFb = true;
                }
            }

            if (!resolvedFromRemoteOrFb) {
                finalTickets = local.sort(compareTicketsOrder);
            }

            // Auto-resolve missing vesselName for EXPORT and DIRECT tickets using Mã lệnh / Sà lan from Báo Cáo Tổng Quan
            const needsVesselLookup = finalTickets.some(
                t => (t.flowType === 'EXPORT' || t.flowType === 'DIRECT') && !t.vesselName && (t.maLenh || t.bargeInfo)
            );
            if (needsVesselLookup) {
                try {
                    const vessels = await WeighbridgeService.getVessels();
                    if (vessels && vessels.length > 0) {
                        const newlyResolved: WarehouseInventoryTicket[] = [];
                        for (const t of finalTickets) {
                            if ((t.flowType === 'EXPORT' || t.flowType === 'DIRECT') && !t.vesselName && (t.maLenh || t.bargeInfo)) {
                                const vName = resolveVesselNameFromBarge(t.bargeInfo || '', t.maLenh || '', vessels);
                                if (vName) {
                                    t.vesselName = vName;
                                    newlyResolved.push(t);
                                }
                            }
                        }
                        if (newlyResolved.length > 0) {
                            await this.saveTicketsBulk(newlyResolved);
                        }
                    }
                } catch (_) {}
            }

            await dbContext.set(LOCAL_TICKETS_KEY, finalTickets);
            if (!isInventoryTestEnv) {
                ticketsMemoryCache = { data: finalTickets, timestamp: Date.now() };
            }
            return finalTickets;
        })();

        if (!isInventoryTestEnv && !forceRefresh) {
            ticketsInFlight = fetchPromise.finally(() => {
                ticketsInFlight = null;
            });
            return ticketsInFlight;
        }
        return fetchPromise;
    },

    async saveTicketsBulk(
        tickets: WarehouseInventoryTicket[],
        options?: { preserveExistingFields?: boolean }
    ): Promise<number> {
        const stats = await this.saveTicketsBulkWithStats(tickets, options);
        return stats.totalProcessed;
    },

    async saveTicketsBulkWithStats(
        tickets: WarehouseInventoryTicket[],
        options?: { preserveExistingFields?: boolean }
    ): Promise<{ totalProcessed: number; newCount: number; duplicateCount: number; cloudErrors?: string[] }> {
        if (!tickets || tickets.length === 0) {
            return { totalProcessed: 0, newCount: 0, duplicateCount: 0 };
        }
        const current = (await dbContext.get<WarehouseInventoryTicket[]>(LOCAL_TICKETS_KEY)) || [];
        const lookupIndex = createTicketLookupIndex(current);
        const map = lookupIndex.byId;
        const obsoleteIdsToDelete: string[] = [];
        const ticketsToUpsertMap = new Map<string, WarehouseInventoryTicket>();
        let newCount = 0;
        let duplicateCount = 0;
        const preserveExisting = Boolean(options?.preserveExistingFields);

        for (const t of tickets) {
            const existingT = findMatchingExistingTicket(lookupIndex, t);
            let finalId = t.id;
            let finalTicket: WarehouseInventoryTicket = t;

            if (existingT) {
                duplicateCount++;
                const flowOrWhChanged =
                    existingT.flowType !== t.flowType ||
                    existingT.warehouseId !== t.warehouseId;
                const upgradedFromMissingTime =
                    existingT.id.endsWith('_00:00:00') &&
                    Boolean(t.weighOutTime) &&
                    !t.id.endsWith('_00:00:00');

                if (existingT.id !== t.id) {
                    if (flowOrWhChanged || upgradedFromMissingTime) {
                        removeTicketFromIndex(lookupIndex, existingT);
                        ticketsToUpsertMap.delete(existingT.id);
                        obsoleteIdsToDelete.push(existingT.id);
                        finalId = t.id;
                    } else {
                        // Preserve existing ID (e.g. historical row ID _2191) to avoid duplicate rows
                        finalId = existingT.id;
                    }
                }

                if (preserveExisting) {
                    finalTicket = {
                        ...existingT,
                        ...t,
                        id: finalId,
                        customerName: t.customerName || existingT.customerName,
                        weighInDate: t.weighInDate || existingT.weighInDate,
                        weighInTime: t.weighInTime || existingT.weighInTime,
                        weighOutDate: t.weighOutDate || existingT.weighOutDate,
                        weighOutTime: t.weighOutTime || existingT.weighOutTime,
                        factoryWeight:
                            t.factoryWeight != null && t.factoryWeight > 0
                                ? t.factoryWeight
                                : (existingT.factoryWeight ?? null),
                        bargeInfo: t.bargeInfo || existingT.bargeInfo,
                        vesselName: t.vesselName || existingT.vesselName,
                        carrierName: t.carrierName || existingT.carrierName,
                        sourceOrRemark: t.sourceOrRemark || existingT.sourceOrRemark,
                        originWarehouseName: t.originWarehouseName || existingT.originWarehouseName,
                        originArea: t.originArea || existingT.originArea,
                        rawNote: t.rawNote || existingT.rawNote,
                        maLenh: t.maLenh || existingT.maLenh
                    };
                } else {
                    finalTicket = {
                        ...t,
                        id: finalId
                    };
                }
                if (existingT.id === finalId) {
                    removeTicketFromIndex(lookupIndex, existingT);
                }
            } else {
                newCount++;
            }

            addTicketToIndex(lookupIndex, finalTicket);
            ticketsToUpsertMap.set(finalId, finalTicket);
        }

        const merged = Array.from(map.values()).sort(compareTicketsOrder);

        await dbContext.set(LOCAL_TICKETS_KEY, merged);
        if (!isInventoryTestEnv) {
            ticketsMemoryCache = { data: merged, timestamp: Date.now() };
        }

        const cloudErrors: string[] = [];

        if (!dedicatedTablesMissing) {
            try {
                if (obsoleteIdsToDelete.length > 0) {
                    const delChunkSize = 80;
                    for (let i = 0; i < obsoleteIdsToDelete.length; i += delChunkSize) {
                        const { error: delErr } = await supabase
                            .from('warehouse_inventory_tickets')
                            .delete()
                            .in('id', obsoleteIdsToDelete.slice(i, i + delChunkSize));
                        if (delErr) {
                            if (isTableMissingError(delErr)) {
                                dedicatedTablesMissing = true;
                                break;
                            }
                            console.warn('Supabase obsolete delete warning:', delErr.message);
                            cloudErrors.push(`Lỗi xóa phiếu cũ trên Cloud: ${delErr.message}`);
                        }
                    }
                }
                if (!dedicatedTablesMissing) {
                    const dbRows = Array.from(ticketsToUpsertMap.values()).map(mapModelTicketToDb);
                    const chunkSize = 500;
                    for (let i = 0; i < dbRows.length; i += chunkSize) {
                        const chunk = dbRows.slice(i, i + chunkSize);
                        const { error } = await supabase
                            .from('warehouse_inventory_tickets')
                            .upsert(chunk, { onConflict: 'id' });
                        if (error) {
                            if (isTableMissingError(error)) {
                                dedicatedTablesMissing = true;
                            } else {
                                console.warn('Supabase saveTicketsBulk chunk warning (saved locally):', error.message);
                                cloudErrors.push(`Lỗi đồng bộ phiếu cân lên Cloud: ${error.message}`);
                            }
                            break;
                        }
                    }
                }
            } catch (err: any) {
                console.warn('Supabase saveTicketsBulk fallback:', err);
                cloudErrors.push(`Lỗi đồng bộ phiếu cân lên Cloud: ${err?.message || String(err)}`);
            }
        }

        if (dedicatedTablesMissing) {
            await syncFallbackStateToContentSettings();
        }

        return {
            totalProcessed: tickets.length,
            newCount,
            duplicateCount,
            ...(cloudErrors.length > 0 ? { cloudErrors } : {})
        };
    },

    async updateTicket(ticket: WarehouseInventoryTicket): Promise<boolean> {
        await this.saveTicketsBulk([ticket]);
        return true;
    },

    async deleteTicket(ticketId: string): Promise<boolean> {
        const current = (await dbContext.get<WarehouseInventoryTicket[]>(LOCAL_TICKETS_KEY)) || [];
        const filtered = current.filter(t => t.id !== ticketId);
        await dbContext.set(LOCAL_TICKETS_KEY, filtered);
        if (!isInventoryTestEnv) {
            ticketsMemoryCache = { data: filtered, timestamp: Date.now() };
        }
        try {
            await supabase.from('warehouse_inventory_tickets').delete().eq('id', ticketId);
        } catch (_) {}
        return true;
    },

    /**
     * Delete warehouse inventory ticket(s) matching a weighbridge scale ticket (soPhieu + plateNumber).
     * Used when a user edits or deletes a single ticket in WeighbridgeDataImporter Tab 1.
     */
    async deleteTicketsByScaleTicket(soPhieu: string, vehiclePlate: string): Promise<number> {
        const cleanSp = String(soPhieu || '').trim().toUpperCase();
        if (!cleanSp) return 0;
        const cleanPlate = normalizePlateKey(vehiclePlate || '');

        // Always force-refresh from Supabase so we never miss remote tickets due to stale memory/local cache
        const current = await this.getAllTickets(true);
        const matchedIds: string[] = [];
        const remaining: WarehouseInventoryTicket[] = [];

        for (const t of current) {
            const tSp = String(t.soPhieu || '').trim().toUpperCase();
            const tPlate = normalizePlateKey(t.vehiclePlate || '');
            const plateMatches =
                !cleanPlate ||
                !tPlate ||
                tPlate === cleanPlate ||
                tPlate.includes(cleanPlate) ||
                cleanPlate.includes(tPlate);
            if (tSp === cleanSp && plateMatches) {
                matchedIds.push(t.id);
            } else {
                remaining.push(t);
            }
        }

        if (matchedIds.length > 0) {
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            if (!isInventoryTestEnv) {
                ticketsMemoryCache = { data: remaining, timestamp: Date.now() };
            }
        }

        try {
            if (!dedicatedTablesMissing) {
                if (matchedIds.length > 0) {
                    const { error } = await supabase
                        .from('warehouse_inventory_tickets')
                        .delete()
                        .in('id', matchedIds);
                    if (error) {
                        console.warn('Supabase deleteTicketsByScaleTicket by id warning:', error.message);
                    }
                } else {
                    // Fallback: query Supabase directly by so_phieu in case local list didn't contain it
                    const { data: remoteMatches } = await supabase
                        .from('warehouse_inventory_tickets')
                        .select('id, vehicle_plate')
                        .ilike('so_phieu', cleanSp);
                    const remoteIds = (remoteMatches || [])
                        .filter((r: any) => {
                            const rPlate = normalizePlateKey(r.vehicle_plate || '');
                            return (
                                !cleanPlate ||
                                !rPlate ||
                                rPlate === cleanPlate ||
                                rPlate.includes(cleanPlate) ||
                                cleanPlate.includes(rPlate)
                            );
                        })
                        .map((r: any) => r.id);
                    if (remoteIds.length > 0) {
                        await supabase.from('warehouse_inventory_tickets').delete().in('id', remoteIds);
                        return remoteIds.length;
                    }
                }
            } else if (matchedIds.length > 0) {
                await syncFallbackStateToContentSettings();
            }
        } catch (err) {
            console.warn('Supabase deleteTicketsByScaleTicket error:', err);
        }

        return matchedIds.length;
    },

    async clearWarehouseTickets(
        target?: ExtendedWarehouseId | WarehouseId | 'ALL' | 'DIRECT' | 'DIRECT_KHO4' | 'DIRECT_KHO123' | 'GROUP_KHO123',
        options?: { customerFilter?: string; customCustomerId?: string; isDeletingCustomer?: boolean }
    ): Promise<boolean> {
        ticketsMemoryCache = null;
        configsMemoryCache = null;
        const configs = await this.getConfigs(true);
        let hasCloudError = false;

        const recordCloudDeleteError = (err: any, context: string) => {
            if (!err) return;
            if (isTableMissingError(err)) {
                dedicatedTablesMissing = true;
                return;
            }
            console.warn(`Supabase ${context} warning:`, err?.message || err);
            hasCloudError = true;
        };

        const deleteIdsInChunks = async (ids: string[]) => {
            if (!ids || ids.length === 0 || dedicatedTablesMissing) return;
            const chunkSize = 40;
            for (let i = 0; i < ids.length; i += chunkSize) {
                const chunk = ids.slice(i, i + chunkSize);
                let attempt = 0;
                while (attempt < 2) {
                    attempt++;
                    try {
                        const { error } = await supabase
                            .from('warehouse_inventory_tickets')
                            .delete()
                            .in('id', chunk);
                        if (!error) break;
                        if (isTableMissingError(error)) {
                            recordCloudDeleteError(error, 'deleteIdsInChunks');
                            return;
                        }
                        if (attempt >= 2) {
                            recordCloudDeleteError(error, 'deleteIdsInChunks');
                        }
                    } catch (err) {
                        if (attempt >= 2) {
                            recordCloudDeleteError(err, 'deleteIdsInChunks');
                        }
                    }
                }
            }
        };

        if (!target || target === 'ALL') {
            await dbContext.set(LOCAL_TICKETS_KEY, []);
            if (!dedicatedTablesMissing) {
                try {
                    const { error } = await supabase
                        .from('warehouse_inventory_tickets')
                        .delete()
                        .neq('id', '___NON_EXISTENT___');
                    if (error) recordCloudDeleteError(error, 'clearAllTickets');
                } catch (err) {
                    recordCloudDeleteError(err, 'clearAllTickets');
                }
            }
            const configsToReset: WarehouseConfig[] = [];
            for (const whId of ALL_WAREHOUSES) {
                configs[whId].dailyRemarks = {};
                configs[whId].initialStock = 0;
                configs[whId].initialDate = '';
                configsToReset.push(configs[whId]);
            }
            if (configs['KHO 4 - BK']) {
                configs['KHO 4 - BK'].dailyRemarks = {};
                configs['KHO 4 - BK'].initialStock = 0;
                configs['KHO 4 - BK'].initialDate = '';
                configsToReset.push(configs['KHO 4 - BK']);
            }
            const cfgOk = await this.saveConfigsBulk(configsToReset);
            if (!cfgOk) hasCloudError = true;
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        const [current, customCustomers] = await Promise.all([
            this.getAllTickets(true),
            this.getCustomCustomers()
        ]);

        // Isolated custom customer clear
        if (options?.customerFilter && ALL_WAREHOUSES.includes(target as WarehouseId)) {
            const custFilter = options.customerFilter.trim();
            const isMatch = (t: WarehouseInventoryTicket) =>
                (t.warehouseId === target || t.flowType === 'DIRECT' || isPortDustTicket(t)) &&
                isTicketForCustomCustomer(t, custFilter);
            const idsToDelete = current.filter(isMatch).map(t => t.id);
            const remaining = current.filter(t => !isMatch(t));
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            await deleteIdsInChunks(idsToDelete);

            const targetCust = customCustomers.find(c =>
                (options.customCustomerId && c.id === options.customCustomerId) ||
                (c.warehouseId === target && normalizeCustomerKey(c.customerName) === normalizeCustomerKey(custFilter))
            );
            if (targetCust && !options.isDeletingCustomer) {
                await this.saveCustomCustomer({
                    ...targetCust,
                    initialStock: 0,
                    initialDate: '',
                    dailyRemarks: {}
                });
            }
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        if (target === 'DIRECT') {
            const idsToDelete = current.filter(t => t.flowType === 'DIRECT').map(t => t.id);
            const remaining = current.filter(t => t.flowType !== 'DIRECT');
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            if (!dedicatedTablesMissing) {
                try {
                    const { error } = await supabase.from('warehouse_inventory_tickets').delete().eq('flow_type', 'DIRECT');
                    if (error) recordCloudDeleteError(error, 'clearDirectTickets');
                } catch (err) {
                    recordCloudDeleteError(err, 'clearDirectTickets');
                }
            }
            await deleteIdsInChunks(idsToDelete);
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        if (target === 'DIRECT_KHO4') {
            const matched = current.filter(
                t => t.flowType === 'DIRECT' && getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_4'
            );
            const remaining = current.filter(
                t => !(t.flowType === 'DIRECT' && getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_4')
            );
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            let directSqlDeleted = false;
            if (!dedicatedTablesMissing) {
                try {
                    const { error } = await supabase
                        .from('warehouse_inventory_tickets')
                        .delete()
                        .eq('flow_type', 'DIRECT')
                        .or('customer_name.ilike.%EASTWOOD%,customer_name.ilike.%EAST WOOD%');
                    if (error) {
                        recordCloudDeleteError(error, 'clearDirectKho4Sql');
                    } else {
                        directSqlDeleted = true;
                    }
                } catch (err) {
                    recordCloudDeleteError(err, 'clearDirectKho4Sql');
                }
            }
            const leftoverIds = directSqlDeleted
                ? matched.filter(t => !/EAST\s*WOOD/i.test(t.customerName || '')).map(t => t.id)
                : matched.map(t => t.id);
            await deleteIdsInChunks(leftoverIds);
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        if (target === 'DIRECT_KHO123') {
            const idsToDelete = current
                .filter(t => t.flowType === 'DIRECT' && getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_123')
                .map(t => t.id);
            const remaining = current.filter(t => !(t.flowType === 'DIRECT' && getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_123'));
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            await deleteIdsInChunks(idsToDelete);
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        if (target === 'GROUP_KHO123') {
            const idsToDelete = current.filter(t => getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_123').map(t => t.id);
            const remaining = current.filter(t => getTicketCustomerGroup(t, configs, customCustomers) !== 'KHO_123');
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            await deleteIdsInChunks(idsToDelete);
            const kho123Configs = (['KHO 1', 'KHO 2', 'KHO 3'] as WarehouseId[]).map((whId) => {
                configs[whId].dailyRemarks = {};
                configs[whId].initialStock = 0;
                configs[whId].initialDate = '';
                return configs[whId];
            });
            const cfgOk = await this.saveConfigsBulk(kho123Configs);
            if (!cfgOk) hasCloudError = true;
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        if (target === 'KHO 4 - BK') {
            const isBkMatch = (t: WarehouseInventoryTicket) =>
                isBachKhoaTicket(t) || getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_4_BK';
            const matched = current.filter(isBkMatch);
            const remaining = current.filter(t => !isBkMatch(t));
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);
            let bkSqlDeleted = false;
            if (!dedicatedTablesMissing) {
                try {
                    const { error } = await supabase
                        .from('warehouse_inventory_tickets')
                        .delete()
                        .or('customer_name.ilike.%BACH KHOA%,customer_name.ilike.%BÁCH KHOA%');
                    if (error) {
                        recordCloudDeleteError(error, 'clearKho4BkSql');
                    } else {
                        bkSqlDeleted = true;
                    }
                } catch (err) {
                    recordCloudDeleteError(err, 'clearKho4BkSql');
                }
            }
            const leftoverIds = bkSqlDeleted
                ? matched.filter(t => !/B[AÁ]CH\s*KHOA/i.test(t.customerName || '')).map(t => t.id)
                : matched.map(t => t.id);
            await deleteIdsInChunks(leftoverIds);
            if (configs['KHO 4 - BK']) {
                configs['KHO 4 - BK'].dailyRemarks = {};
                configs['KHO 4 - BK'].initialStock = 0;
                configs['KHO 4 - BK'].initialDate = '';
                const cfgOk = await this.saveConfig(configs['KHO 4 - BK']);
                if (!cfgOk) hasCloudError = true;
            }
            if (!dedicatedTablesMissing) {
                try {
                    const { error } = await supabase.from('warehouse_configs').delete().eq('warehouse_id', 'KHO 4 (BK)');
                    if (error && !isCheckConstraintError(error)) {
                        recordCloudDeleteError(error, 'cleanupLegacyKho4BkConfig');
                    }
                } catch (err) {
                    recordCloudDeleteError(err, 'cleanupLegacyKho4BkConfig');
                }
            }
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        if (target === 'KHO 4') {
            const isKho4EastwoodMatch = (t: WarehouseInventoryTicket) =>
                getTicketCustomerGroup(t, configs, customCustomers) === 'KHO_4';
            const matched = current.filter(isKho4EastwoodMatch);
            const remaining = current.filter(t => !isKho4EastwoodMatch(t));
            await dbContext.set(LOCAL_TICKETS_KEY, remaining);

            // Direct SQL predicate delete wipes ALL Eastwood rows (IMPORT, EXPORT, DIRECT, PORT_DUST,
            // warehouse_id = null, and any hidden duplicate DB rows) in 1 request without touching Bách Khoa.
            let eastwoodSqlDeleted = false;
            if (!dedicatedTablesMissing) {
                try {
                    const { error } = await supabase
                        .from('warehouse_inventory_tickets')
                        .delete()
                        .or('customer_name.ilike.%EASTWOOD%,customer_name.ilike.%EAST WOOD%');
                    if (error) {
                        recordCloudDeleteError(error, 'clearKho4EastwoodSql');
                    } else {
                        eastwoodSqlDeleted = true;
                    }
                } catch (err) {
                    recordCloudDeleteError(err, 'clearKho4EastwoodSql');
                }
            }
            const leftoverIds = eastwoodSqlDeleted
                ? matched.filter(t => !/EAST\s*WOOD/i.test(t.customerName || '')).map(t => t.id)
                : matched.map(t => t.id);
            await deleteIdsInChunks(leftoverIds);
            if (configs['KHO 4']) {
                configs['KHO 4'].dailyRemarks = {};
                configs['KHO 4'].initialStock = 0;
                configs['KHO 4'].initialDate = '';
                const cfgOk = await this.saveConfig(configs['KHO 4']);
                if (!cfgOk) hasCloudError = true;
            }
            if (dedicatedTablesMissing) {
                await syncFallbackStateToContentSettings();
            }
            return !hasCloudError;
        }

        const isDefaultWhMatch = (t: WarehouseInventoryTicket) =>
            t.warehouseId === target && getTicketCustomerGroup(t, configs, customCustomers) !== 'CUSTOM';
        const idsToDelete = current.filter(isDefaultWhMatch).map(t => t.id);
        const remaining = current.filter(t => !isDefaultWhMatch(t));
        await dbContext.set(LOCAL_TICKETS_KEY, remaining);
        await deleteIdsInChunks(idsToDelete);
        if (configs[target]) {
            configs[target].dailyRemarks = {};
            configs[target].initialStock = 0;
            configs[target].initialDate = '';
            const cfgOk = await this.saveConfig(configs[target]);
            if (!cfgOk) hasCloudError = true;
        }
        if (dedicatedTablesMissing) {
            await syncFallbackStateToContentSettings();
        }
        return !hasCloudError;
    },

    async reapplyVehicleCarriers(): Promise<number> {
        const vehicleMap = await this.getVehicles();
        const tickets = await this.getAllTickets();
        const updated: WarehouseInventoryTicket[] = [];

        for (const t of tickets) {
            const lookedUp = lookupCarrierName(t.vehiclePlate, vehicleMap);
            if (lookedUp && lookedUp !== t.carrierName) {
                t.carrierName = lookedUp;
                updated.push(t);
            }
        }
        if (updated.length > 0) {
            await this.saveTicketsBulk(updated);
        }
        return updated.length;
    },

    async getWarehousePlaceMap(): Promise<Record<string, { tenKho: string; khuVuc: string }>> {
        try {
            const savedMap = await dbContext.get<Record<string, { tenKho: string; khuVuc: string }>>('weighbridge_custom_place_map');
            if (savedMap && Object.keys(savedMap).length > 0) {
                cachedCustomPlaceMap = { ...DEFAULT_PLACE_LOOKUP, ...savedMap };
                return cachedCustomPlaceMap;
            }
            const masterWarehouses = await dbContext.get<any[]>('master_category-warehouses');
            if (masterWarehouses && Array.isArray(masterWarehouses) && masterWarehouses.length > 0) {
                const map: Record<string, { tenKho: string; khuVuc: string }> = { ...DEFAULT_PLACE_LOOKUP };
                for (const item of masterWarehouses) {
                    const tenKho = (item.name || '').trim();
                    const khuVuc = (item.area || '').trim();
                    const normName = stripAccents(tenKho).toUpperCase().replace(/\s+/g, ' ').trim();
                    if (normName) map[normName] = { tenKho, khuVuc };
                    if (item.code) {
                        item.code.split(',').forEach((c: string) => {
                            const normC = stripAccents(c).toUpperCase().replace(/\s+/g, ' ').trim();
                            if (normC) map[normC] = { tenKho, khuVuc };
                        });
                    }
                }
                cachedCustomPlaceMap = map;
                return map;
            }
        } catch (_) {}
        cachedCustomPlaceMap = { ...DEFAULT_PLACE_LOOKUP };
        return cachedCustomPlaceMap;
    },

    async getValidWarehouses(): Promise<Set<string>> {
        const valid = new Set<string>();
        ['KHO 1', 'KHO 2', 'KHO 3', 'KHO 4'].forEach(k => valid.add(k));

        const placeMap = await this.getWarehousePlaceMap();
        for (const [key, val] of Object.entries(placeMap)) {
            if (key) valid.add(stripAccents(key).toUpperCase().trim());
            if (val && val.tenKho) valid.add(stripAccents(val.tenKho).toUpperCase().trim());
        }

        return valid;
    },

    async getValidCarriers(): Promise<Set<string>> {
        const valid = new Set<string>();
        try {
            const vehicles = await this.getVehicles();
            for (const v of Object.values(vehicles)) {
                if (v && v.carrierName) {
                    const norm = stripAccents(v.carrierName).toUpperCase().trim();
                    if (norm && norm !== '-' && norm !== '0' && !/^\d+(\.\d+)?$/.test(norm)) {
                        valid.add(norm);
                    }
                }
            }
        } catch (_) {}
        return valid;
    },

    async getCustomerCatalogOptions(): Promise<string[]> {
        const list: string[] = [];
        const seen = new Set<string>();
        const pushUnique = (name: string) => {
            const trimmed = String(name || '').trim();
            if (!trimmed) return;
            const norm = stripAccents(trimmed).toUpperCase();
            if (!seen.has(norm)) {
                seen.add(norm);
                list.push(trimmed);
            }
        };

        try {
            const saved = await dbContext.get<Array<{ name?: string }>>('master_category-customers');
            if (Array.isArray(saved) && saved.length > 0) {
                for (const item of saved) {
                    if (item?.name) pushUnique(item.name);
                }
            }
        } catch (_) {}

        try {
            const wbMaster = await WeighbridgeService.getMasterData();
            if (wbMaster?.customers && Array.isArray(wbMaster.customers)) {
                wbMaster.customers.forEach(pushUnique);
            }
        } catch (_) {}

        if (list.length === 0) {
            [
                'CÔNG TY TNHH DE HEUS',
                'CÔNG TY CP EASTWOOD ENERGY',
                'BÁCH KHOA',
                'CÔNG TY CP GỖ BÌNH ĐỊNH',
                'CÔNG TY CỔ PHẦN GREENFEED VIỆT NAM',
                'CÔNG TY CỔ PHẦN CHĂN NUÔI C.P. VIỆT NAM'
            ].forEach(pushUnique);
        }
        return list;
    },

    async reapplyVehicleCarriersAndWarehouses(): Promise<{ updatedCount: number; validCount: number; totalCount: number }> {
        const [vehicleMap, placeMap, validCarriers, validWarehouses, tickets] = await Promise.all([
            this.getVehicles(),
            this.getWarehousePlaceMap(),
            this.getValidCarriers(),
            this.getValidWarehouses(),
            this.getAllTickets()
        ]);

        const updated: WarehouseInventoryTicket[] = [];

        for (const t of tickets) {
            let changed = false;
            // 1. Re-lookup carrier from vehicle catalog
            const lookedUpCarrier = lookupCarrierName(t.vehiclePlate, vehicleMap);
            if (lookedUpCarrier) {
                if (lookedUpCarrier !== t.carrierName) {
                    t.carrierName = lookedUpCarrier;
                    changed = true;
                }
            } else if (t.carrierName) {
                // If not registered in vehicle catalog and carrier is not in validCarriers, clear it (bị khuyết)
                const normCarrier = stripAccents(t.carrierName).toUpperCase().trim();
                if (validCarriers.size > 0 && !validCarriers.has(normCarrier)) {
                    t.carrierName = '';
                    changed = true;
                }
            }

            // 2. Re-lookup place info if needed (for IMPORT or DIRECT)
            const rawPlace = t.sourceOrRemark;
            if (rawPlace && (!t.originWarehouseName || t.originWarehouseName === '-' || !t.originArea || t.originArea === '-')) {
                const p = lookupPlaceInfo(rawPlace, placeMap);
                if (p.tenKho !== '-' && p.tenKho !== t.originWarehouseName) {
                    t.originWarehouseName = p.tenKho;
                    changed = true;
                }
                if (p.khuVuc !== '-' && p.khuVuc !== t.originArea) {
                    t.originArea = p.khuVuc;
                    changed = true;
                }
            }

            // 3. Chuẩn hóa Tên kho nơi xuất & Khu vực: nếu chưa có trong danh mục hoặc là '-' thì để trống ('')
            if (t.originWarehouseName) {
                const normWh = stripAccents(t.originWarehouseName).toUpperCase().trim();
                if (normWh === '-' || (validWarehouses.size > 0 && !validWarehouses.has(normWh))) {
                    t.originWarehouseName = '';
                    t.originArea = '';
                    changed = true;
                }
            }
            if (t.originArea === '-') {
                t.originArea = '';
                changed = true;
            }

            if (changed) {
                updated.push(t);
            }
        }

        if (updated.length > 0) {
            await this.saveTicketsBulk(updated);
        }

        return {
            updatedCount: updated.length,
            validCount: tickets.length,
            totalCount: tickets.length
        };
    },

    /**
     * Single-Point Import Sync: Push weighbridge rows directly to
     * `allocator_tickets` (CargoAllocator Tab 1 - Phiếu Cân).
     * 
     * Quy tắc:
     * - Nếu file có tên chứa "cc2" (ví dụ xxxx cc2.csv, xxxx_cc2.xlsx): nạp TOÀN BỘ phiếu trong file cc2 (bao gồm cả Nhập và Xuất).
     * - Nếu không phân tách cc1/cc2 rõ rệt: nạp tất cả các dòng Xuất (Xuat/nhap = Xuat).
     */
    async syncRowsToAllocator(rowsToSync: RawWeighbridgeRow[]): Promise<{
        syncedTicketsCount: number;
        matchedBargesCount: number;
    }> {
        if (!rowsToSync || rowsToSync.length === 0) {
            return { syncedTicketsCount: 0, matchedBargesCount: 0 };
        }

        // 1. Merge into allocator_tickets (stored in kg) using O(1) lookup indexes
        const existingAllocatorTickets = (await dbContext.get<any[]>('allocator_tickets')) || [];
        let syncedCount = 0;

        const byTicketNo = new Map<string, number[]>();
        const byPlate = new Map<string, number[]>();

        const indexAllocatorItem = (item: any, idx: number) => {
            if (!item) return;
            const t1 = String(item.ticketNo || '').trim().toUpperCase();
            const t2 = String(item.sourceTicketNo || '').trim().toUpperCase();
            if (t1) {
                const arr = byTicketNo.get(t1) || [];
                if (!arr.includes(idx)) arr.push(idx);
                byTicketNo.set(t1, arr);
            }
            if (t2 && t2 !== t1) {
                const arr = byTicketNo.get(t2) || [];
                if (!arr.includes(idx)) arr.push(idx);
                byTicketNo.set(t2, arr);
            }
            const pKey = normalizeMainPlate(item.plateNumber);
            if (pKey) {
                const arr = byPlate.get(pKey) || [];
                if (!arr.includes(idx)) arr.push(idx);
                byPlate.set(pKey, arr);
            }
        };

        for (let i = 0; i < existingAllocatorTickets.length; i++) {
            indexAllocatorItem(existingAllocatorTickets[i], i);
        }

        for (const r of rowsToSync) {
            const ticketNo = String(r.soPhieu || '').trim();
            const plateNumber = String(r.soXe || '').trim();
            const weight1 = normalizeWeightToKg(r.kl1);
            const weight2 = normalizeWeightToKg(r.kl2);
            let weightNet = normalizeWeightToKg(r.klHang);
            if (weightNet <= 0 && weight1 > 0 && weight2 > 0) {
                weightNet = Math.abs(weight1 - weight2);
            }
            if (weightNet <= 0) continue;

            const dInIso = parseToIsoDate(r.ngay1 || r.ngay2);
            const dOutIso = parseToIsoDate(r.ngay2 || r.ngay1);
            const dateInStr = formatIsoToDmy(dInIso) || r.ngay1;
            const dateOutStr = formatIsoToDmy(dOutIso) || r.ngay2;
            const timeInStr = parseToTimeStr(r.gio1);
            const timeOutStr = parseToTimeStr(r.gio2);

            const candidateForMatch = {
                ticketNo,
                sourceTicketNo: ticketNo,
                plateNumber,
                weight1,
                weight2,
                weightNet,
                dateInStr,
                timeInStr,
                dateOutStr,
                timeOutStr,
                date1Obj: dInIso ? `${dInIso}T${timeInStr || '00:00:00'}` : null,
                date2Obj: dOutIso ? `${dOutIso}T${timeOutStr || '00:00:00'}` : null
            };

            const candidateIdxSet = new Set<number>();
            if (ticketNo) {
                const tKey = ticketNo.toUpperCase();
                const c = byTicketNo.get(tKey);
                if (c) for (const idx of c) candidateIdxSet.add(idx);
            }
            const pKey = normalizeMainPlate(plateNumber);
            if (pKey) {
                const c = byPlate.get(pKey);
                if (c) for (const idx of c) candidateIdxSet.add(idx);
            }

            let existsIdx = -1;
            if (candidateIdxSet.size > 0) {
                const candidates = Array.from(candidateIdxSet).sort((a, b) => a - b);
                for (const idx of candidates) {
                    const x = existingAllocatorTickets[idx];
                    if (
                        (ticketNo && (x.ticketNo === ticketNo || x.sourceTicketNo === ticketNo)) ||
                        isSameScaleTicket(x, candidateForMatch) ||
                        (
                            normalizeMainPlate(x.plateNumber) === pKey &&
                            Math.abs(Number(x.weightNet || 0) - Number(weightNet || 0)) <= 0.01 &&
                            x.dateInStr === dateInStr &&
                            ((timeInStr && x.timeInStr === timeInStr) || (timeOutStr && x.timeOutStr === timeOutStr) || (!timeInStr && !timeOutStr))
                        )
                    ) {
                        existsIdx = idx;
                        break;
                    }
                }
            }

            const recordPayload = {
                id: existsIdx !== -1 ? existingAllocatorTickets[existsIdx].id : `ticket_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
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
                direction: String(r.xuatNhap || 'Xuat').trim(),
                cargoType: String(r.loaiHang || '').trim(),
                bargeName: String(r.loaiSalan || '').trim(),
                driverName: String(r.taiXe || '').trim(),
                notes: String(r.ghiChu || '').trim(),
                orderNo: String(r.maLenh || '').trim()
            };

            if (existsIdx === -1) {
                const newIdx = existingAllocatorTickets.length;
                existingAllocatorTickets.push(recordPayload);
                indexAllocatorItem(recordPayload, newIdx);
                syncedCount++;
            } else {
                existingAllocatorTickets[existsIdx] = recordPayload;
                indexAllocatorItem(recordPayload, existsIdx);
            }
        }

        await dbContext.set('allocator_tickets', existingAllocatorTickets);

        // Save to Supabase content.settings.allocator_tickets via 1-RTT SettingsService
        try {
            await SettingsService.updateSettings({ allocator_tickets: existingAllocatorTickets });
        } catch (err) {
            console.warn('Sync allocator_tickets to Supabase warning:', err);
        }

        // Broadcast to open CargoAllocator / WeighbridgePrinter tabs
        try {
            if (typeof BroadcastChannel !== 'undefined') {
                const ch = new BroadcastChannel('allocator_sync_channel');
                ch.postMessage({ type: 'tickets' });
                ch.close();
            }
        } catch (_) {}

        // 2. Không tự động ghép vào sà lan. Dữ liệu chỉ nạp vào Tab Phiếu Cân ở Dữ Liệu Cân Hàng (allocator_tickets),
        // việc đồng bộ vào từng sà lan người dùng sẽ chủ động tiến hành như trước đây.
        return { syncedTicketsCount: syncedCount, matchedBargesCount: 0 };
    },

    /**
     * Import 1 or multiple Weighbridge CSV/Excel files (e.g. Import file + Export file from scale)
     */
    async importWeighbridgeCsvFiles(
        files: File[] | FileList,
        options?: { customerFilter?: string; targetWarehouseId?: WarehouseId }
    ): Promise<WarehouseImportSummary> {
        const summary: WarehouseImportSummary = {
            importedCount: 0,
            importFlowCount: 0,
            exportFlowCount: 0,
            directFlowCount: 0,
            ignoredCount: 0,
            syncedToAllocatorCount: 0,
            matchedBargesCount: 0,
            vehiclesLearnedCount: 0,
            warehousesUpdated: [],
            errors: [],
            warnings: []
        };

        const [vehicleMap, configs, vessels] = await Promise.all([
            this.getVehicles(),
            this.getConfigs(),
            WeighbridgeService.getVessels().catch(() => [] as Vessel[])
        ]);

        const allRawRows: RawWeighbridgeRow[] = [];
        const cc2RawRows: RawWeighbridgeRow[] = [];
        const fileArray = Array.from(files);

        for (const file of fileArray) {
            try {
                const ext = file.name.split('.').pop()?.toLowerCase() || '';
                const fileNameLower = file.name.toLowerCase();
                const isCc2File = fileNameLower.includes('cc2') || fileNameLower.includes('cc 2');
                let fileRows: RawWeighbridgeRow[] = [];

                if (ext === 'csv') {
                    const text = await readCsvFileDecoded(file);
                    fileRows = parseWeighbridgeCsvText(text);
                } else if (ext === 'xlsx' || ext === 'xls') {
                    const wb = await loadExcelWorkbookSafe(file);
                    const sheet = wb.worksheets[0];
                    if (sheet) {
                        const csvLines: string[] = [];
                        sheet.eachRow((row) => {
                            const vals: string[] = [];
                            for (let c = 1; c <= Math.min(20, row.cellCount); c++) {
                                const cell = row.getCell(c);
                                let v: any = cell.value;
                                if (v && typeof v === 'object' && 'result' in v) v = v.result;
                                if (v instanceof Date) {
                                    if (v.getUTCFullYear() <= 1901) {
                                        v = `${String(v.getUTCHours()).padStart(2, '0')}:${String(v.getUTCMinutes()).padStart(2, '0')}:${String(v.getUTCSeconds()).padStart(2, '0')}`;
                                    } else {
                                        v = `${String(v.getUTCDate()).padStart(2, '0')}/${String(v.getUTCMonth() + 1).padStart(2, '0')}/${v.getUTCFullYear()}`;
                                    }
                                }
                                vals.push(`"${String(v ?? '').replace(/"/g, '""')}"`);
                            }
                            csvLines.push(vals.join(','));
                        });
                        fileRows = parseWeighbridgeCsvText(csvLines.join('\n'));
                    }
                }

                allRawRows.push(...fileRows);
                if (isCc2File) {
                    cc2RawRows.push(...fileRows);
                }
            } catch (err: any) {
                summary.errors.push(`Lỗi đọc file ${file.name}: ${err?.message || err}`);
            }
        }

        const classifiedTickets: WarehouseInventoryTicket[] = [];
        const updatedWhSet = new Set<WarehouseId>();
        const { EastwoodContainerService, classifyEastwoodContainerRow } = await import('@/services/excel/EastwoodContainerService');
        const containerEvents: import('@/types/excel').EastwoodContainerEvent[] = [];

        for (const raw of allRawRows) {
            const ewConts = classifyEastwoodContainerRow(raw, vessels);
            if (ewConts.length > 0) {
                containerEvents.push(...ewConts);
                continue;
            }
            const ticket = classifyWeighbridgeRow(raw, vehicleMap, vessels);
            if (!ticket) {
                summary.ignoredCount++;
                continue;
            }
            if (options?.customerFilter) {
                ticket.customerName = options.customerFilter.trim();
                if (options.targetWarehouseId && ticket.flowType !== 'DIRECT' && !isPortDustTicket(ticket)) {
                    ticket.warehouseId = options.targetWarehouseId;
                }
            }
            classifiedTickets.push(ticket);
            if (ticket.flowType === 'IMPORT') summary.importFlowCount++;
            else if (ticket.flowType === 'EXPORT') summary.exportFlowCount++;
            else if (ticket.flowType === 'DIRECT') summary.directFlowCount++;

            if (ticket.warehouseId && !options?.customerFilter && !isPortDustTicket(ticket)) {
                updatedWhSet.add(ticket.warehouseId);
                if (ticket.warehouseId === 'KHO 4') {
                    if (isBachKhoaTicket(ticket)) {
                        if (configs['KHO 4 - BK']) {
                            configs['KHO 4 - BK'].currentCustomer = ticket.customerName || 'BÁCH KHOA';
                        }
                    } else if (ticket.customerName && configs['KHO 4']) {
                        configs['KHO 4'].currentCustomer = ticket.customerName;
                    }
                } else if (ticket.customerName && configs[ticket.warehouseId]) {
                    configs[ticket.warehouseId]!.currentCustomer = ticket.customerName;
                }
            }
        }

        if (containerEvents.length > 0) {
            await EastwoodContainerService.saveEventsBulk(containerEvents);
        }

        if (classifiedTickets.length > 0) {
            const stats = await this.saveTicketsBulkWithStats(classifiedTickets, { preserveExistingFields: true });
            summary.importedCount = classifiedTickets.length;
            summary.newCount = stats.newCount;
            summary.duplicateCount = stats.duplicateCount;
            if (stats.cloudErrors && stats.cloudErrors.length > 0) {
                summary.errors.push(...stats.cloudErrors);
            }
        } else {
            summary.newCount = 0;
            summary.duplicateCount = 0;
        }

        if (!options?.customerFilter) {
            const configsToSave: WarehouseConfig[] = [];
            for (const whId of updatedWhSet) {
                if (configs[whId]) {
                    configsToSave.push(configs[whId]!);
                }
            }
            if (updatedWhSet.has('KHO 4') && configs['KHO 4 - BK']) {
                configsToSave.push(configs['KHO 4 - BK']);
            }
            if (configsToSave.length > 0) {
                await this.saveConfigsBulk(configsToSave, summary.errors, summary.warnings);
            }
        }
        summary.warehousesUpdated = options?.targetWarehouseId && classifiedTickets.length > 0
            ? [options.targetWarehouseId]
            : Array.from(updatedWhSet);

        // Quy tắc nạp vào Tab Phiếu Cân ở Dữ Liệu Cân Hàng:
        // - Mọi xe có cột "Ma lenh" (Mã lệnh) từ cả File 1 (Nhập kho & Nhập thẳng từ sà lan tại Cảng về nhà máy)
        //   và File 2 (Xuất từ kho xuống sà lan tại Cảng & Xuất từ nhà máy xuống sà lan tại Cảng) đều được nạp để làm Báo cáo lô hàng.
        // - Ngoài ra giữ nguyên việc nạp toàn bộ phiếu từ file cc2 / dòng Xuất nếu có.
        const rowsWithMaLenh = allRawRows.filter(r => String(r.maLenh || '').trim() !== '');
        const fallbackRows = cc2RawRows.length > 0
            ? cc2RawRows
            : allRawRows.filter(r => stripAccents(r.xuatNhap || '').toUpperCase().includes('XUAT'));
        const rowsToSyncSet = new Set<RawWeighbridgeRow>([...rowsWithMaLenh, ...fallbackRows]);
        const rowsToSyncToAllocator = Array.from(rowsToSyncSet);

        const syncRes = await this.syncRowsToAllocator(rowsToSyncToAllocator);
        summary.syncedToAllocatorCount = syncRes.syncedTicketsCount;
        summary.matchedBargesCount = syncRes.matchedBargesCount;

        return summary;
    },

    /**
     * Bootstrap / Import full history from an existing Multi-sheet Warehouse Inventory Excel file
     * Supports both:
     * 1. Single-Warehouse Workbook (e.g. WL GỖ NÉN_KHO 4 NGUYÊN NGỌC_21102026_EW.xlsx)
     * 2. Multi-Warehouse Workbook (e.g. WEIGHT LIST GỖ NÉN_KHO NGUYÊN NGỌC_GBD_21102026.xlsx with Kho 1, 2, 3)
     */
    async importHistoricalExcelWorkbook(
        file: File,
        defaultWarehouseOverride?: ExtendedWarehouseId,
        options?: { customerFilter?: string; targetWarehouseId?: WarehouseId; customCustomerId?: string }
    ): Promise<WarehouseImportSummary> {
        const summary: WarehouseImportSummary = {
            importedCount: 0,
            importFlowCount: 0,
            exportFlowCount: 0,
            directFlowCount: 0,
            ignoredCount: 0,
            syncedToAllocatorCount: 0,
            matchedBargesCount: 0,
            vehiclesLearnedCount: 0,
            warehousesUpdated: [],
            errors: [],
            warnings: []
        };

        try {
            const workbook = await loadExcelWorkbookSafe(file);

            const getCellPrimitive = (cell: any): any => {
                if (!cell) return '';
                let val = cell.value;
                if (val && typeof val === 'object') {
                    if ('result' in val) {
                        val = val.result;
                        if (val && typeof val === 'object' && 'error' in val) return '';
                    } else if ('richText' in val && Array.isArray(val.richText)) {
                        val = val.richText.map((rt: any) => rt.text || '').join('');
                    } else if ('text' in val) {
                        val = val.text;
                    } else if ('formula' in val || 'sharedFormula' in val || 'error' in val) {
                        return '';
                    }
                }
                return val ?? '';
            };

            const isBkOverride = defaultWarehouseOverride === 'KHO 4 - BK';
            const baseOverrideWh: WarehouseId | undefined = isBkOverride
                ? 'KHO 4'
                : (defaultWarehouseOverride as WarehouseId | undefined);
            const defaultWh: WarehouseId = normalizeWarehouseId(file.name) || baseOverrideWh || 'KHO 4';
            const updatedWhSet = new Set<ExtendedWarehouseId>();
            const configs = await this.getConfigs();

            // Detect default customer from filename
            const fileNameClean = stripAccents(file.name).toUpperCase();
            const inferredFileCustomer =
                /(?:^|[^A-Z0-9])(BK|BACH\s*KHOA|BACHKHOA)(?:[^A-Z0-9]|$)/.test(fileNameClean)
                    ? 'BÁCH KHOA'
                    : /(?:^|[^A-Z0-9])(EW|EASTWOOD)(?:[^A-Z0-9]|$)/.test(fileNameClean)
                        ? 'EASTWOOD'
                        : /(?:^|[^A-Z0-9])(GBD|BINH\s*DINH)(?:[^A-Z0-9]|$)/.test(fileNameClean)
                            ? 'GỖ BÌNH ĐỊNH'
                            : isBkOverride
                                ? 'BÁCH KHOA'
                                : '';

            const resolveConfigKey = (wh: WarehouseId, customer?: string): ExtendedWarehouseId => {
                if (wh === 'KHO 4' && (isBachKhoaCustomer(customer) || (!customer && isBkOverride))) {
                    return 'KHO 4 - BK';
                }
                return wh;
            };

            // 1. Parse `Data` sheet (Vehicle -> Carrier lookup + Destination lookup)
            // Template files have Row 3 header: Col 2 = STT, Col 3 = SỐ XE, Col 4 = CÔNG TY
            // Web-exported files have Row 1 header: Col 1 = SO XE, Col 2 = NHÀ XE
            const dataSheet = workbook.worksheets.find(ws => stripAccents(ws.name).toUpperCase().trim() === 'DATA');
            const learnedVehicles: WarehouseVehicleMap[] = [];
            const learnedPlaceMap: Record<string, { tenKho: string; khuVuc: string }> = {};

            if (dataSheet) {
                let plateCol = 1;
                let carrierCol = 2;
                let dataStartRow = 2;
                let placeCol = -1;
                let tenKhoCol = -1;
                let khuVucCol = -1;
                let placeStartRow = 4;

                for (let r = 1; r <= Math.min(8, dataSheet.rowCount); r++) {
                    const row = dataSheet.getRow(r);
                    for (let c = 1; c <= Math.min(12, row.cellCount); c++) {
                        const txt = stripAccents(String(getCellPrimitive(row.getCell(c)) || '')).toUpperCase().trim();
                        if (txt.includes('SO XE') || txt.includes('BIEN SO')) {
                            plateCol = c;
                            carrierCol = c + 1;
                            dataStartRow = r + 1;
                            for (let c2 = c + 1; c2 <= Math.min(12, row.cellCount); c2++) {
                                const txt2 = stripAccents(String(getCellPrimitive(row.getCell(c2)) || '')).toUpperCase().trim();
                                if (txt2.includes('CONG TY') || txt2.includes('NHA XE') || txt2.includes('DON VI') || txt2.includes('DVVC')) {
                                    carrierCol = c2;
                                    break;
                                }
                            }
                        } else if (txt.includes('NOI NHAN')) {
                            placeCol = c;
                            placeStartRow = r + 1;
                        } else if (txt.includes('TEN KHO')) {
                            tenKhoCol = c;
                        } else if (txt.includes('KHU VUC')) {
                            khuVucCol = c;
                        }
                    }
                }

                for (let r = dataStartRow; r <= dataSheet.rowCount; r++) {
                    const row = dataSheet.getRow(r);
                    const plate = String(getCellPrimitive(row.getCell(plateCol)) || '').trim();
                    const carrier = String(getCellPrimitive(row.getCell(carrierCol)) || '').trim();
                    if (plate && carrier && !stripAccents(plate).toUpperCase().includes('SO XE')) {
                        learnedVehicles.push({
                            vehiclePlate: normalizePlateKey(plate),
                            displayPlate: plate,
                            carrierName: carrier
                        });
                    }
                }

                if (placeCol >= 1) {
                    for (let r = placeStartRow; r <= dataSheet.rowCount; r++) {
                        const row = dataSheet.getRow(r);
                        const pName = String(getCellPrimitive(row.getCell(placeCol)) || '').trim();
                        if (pName && !stripAccents(pName).toUpperCase().includes('NOI NHAN')) {
                            const tk = tenKhoCol >= 1 ? String(getCellPrimitive(row.getCell(tenKhoCol)) || '').trim() : '';
                            const kv = khuVucCol >= 1 ? String(getCellPrimitive(row.getCell(khuVucCol)) || '').trim() : '';
                            learnedPlaceMap[stripAccents(pName).toUpperCase()] = {
                                tenKho: tk || pName,
                                khuVuc: kv
                            };
                        }
                    }
                }
            }
            if (learnedVehicles.length > 0) {
                try {
                    summary.vehiclesLearnedCount = await this.saveVehiclesBulk(learnedVehicles);
                } catch (vErr: any) {
                    summary.errors.push(vErr?.message || String(vErr));
                }
            }

            const vehicleMap = await this.getVehicles();
            const allTickets: WarehouseInventoryTicket[] = [];
            let detectedWorkbookCustomer = inferredFileCustomer;
            let sheetLevelCustomer = inferredFileCustomer;

            // 2. Parse IMPORT, EXPORT, XÁ THẲNG, and BỤI CẦU CẢNG sheets
            for (const sheet of workbook.worksheets) {
                const sNameClean = stripAccents(sheet.name).toUpperCase().trim();
                if (sNameClean === 'DATA' || sNameClean.startsWith('FINAL')) {
                    continue;
                }

                const isImportSheet = sNameClean.includes('IMPORT') || sNameClean.startsWith('NHAP');
                const isExportSheet = sNameClean.includes('EXPORT') || sNameClean.startsWith('XUAT');
                const isDirectSheet = sNameClean.includes('DI THANG') || sNameClean.includes('XA THANG');
                const isPortDustSheet = sNameClean.includes('BUI CANG') || sNameClean.includes('BUI CAU CANG');

                if (!isImportSheet && !isExportSheet && !isDirectSheet && !isPortDustSheet) continue;

                const sheetWh: WarehouseId | null = (isDirectSheet || isPortDustSheet)
                    ? null
                    : (normalizeWarehouseId(sheet.name) || defaultWh);

                sheetLevelCustomer = inferredFileCustomer || detectedWorkbookCustomer;

                // Extract customer from rows 1..14 if present (e.g. "Khách hàng\n(Customer):" -> "BÁCH KHOA" or "EASTWOOD")
                for (let r = 1; r <= Math.min(14, sheet.rowCount); r++) {
                    const row = sheet.getRow(r);
                    for (let c = 1; c <= Math.min(12, row.cellCount); c++) {
                        const cellTxt = stripAccents(String(getCellPrimitive(row.getCell(c)) || '')).toUpperCase();
                        if (cellTxt.includes('KHACH HANG') || cellTxt.includes('CUSTOMER')) {
                            for (let cNext = c + 1; cNext <= Math.min(c + 4, row.cellCount); cNext++) {
                                const nextVal = sanitizeCustomerName(getCellPrimitive(row.getCell(cNext)), '');
                                if (nextVal && !stripAccents(nextVal).toUpperCase().includes(' LOAI HANG')) {
                                    sheetLevelCustomer = nextVal;
                                    detectedWorkbookCustomer = nextVal;
                                    const sheetCfgKey = sheetWh ? resolveConfigKey(sheetWh, nextVal) : null;
                                    if (sheetCfgKey && configs[sheetCfgKey]) {
                                        configs[sheetCfgKey].currentCustomer = nextVal;
                                    }
                                    break;
                                }
                            }
                        }
                    }
                }

                if (sheetWh) updatedWhSet.add(resolveConfigKey(sheetWh, sheetLevelCustomer));

                // Find header row (containing STT, NGÀY, SỐ PHIẾU, SỐ XE; can be row 6, 7, 12, 13, or 15)
                let headerRowNum = 6;
                for (let r = 1; r <= Math.min(25, sheet.rowCount); r++) {
                    const row = sheet.getRow(r);
                    let rowText = '';
                    for (let c = 1; c <= Math.min(16, row.cellCount); c++) {
                        rowText += ' ' + stripAccents(String(getCellPrimitive(row.getCell(c)))).toUpperCase();
                    }
                    if (rowText.includes('SO PHIEU') && (rowText.includes('SO XE') || rowText.includes('TL HANG') || rowText.includes('LUONG HANG'))) {
                        headerRowNum = r;
                        break;
                    }
                }

                // Map column indexes from headerRowNum
                const headerRow = sheet.getRow(headerRowNum);
                const colHeaders: string[] = [];
                for (let c = 1; c <= Math.min(22, headerRow.cellCount); c++) {
                    colHeaders[c] = stripAccents(String(getCellPrimitive(headerRow.getCell(c)))).toUpperCase().trim();
                }

                const findColIdx = (matcher: (h: string) => boolean, fallback: number): number => {
                    for (let c = 1; c < colHeaders.length; c++) {
                        if (colHeaders[c] && matcher(colHeaders[c]!)) return c;
                    }
                    return fallback;
                };

                const colDate = findColIdx(h => h.includes('NGAY') && !h.includes('CAN VAO') && !h.includes('CAN RA'), 2);
                const colTicketNo = findColIdx(h => h.includes('PHIEU') && !h.includes('KL'), 3);
                const colPlate = findColIdx(h => h.includes('SO XE') || h.includes('BIEN SO'), 4);
                const colCarrier = findColIdx(h => h.includes('NHA XE') || h.includes('DON VI') || h.includes('CONG TY'), -1);
                // Net weight: "T.Lượng hàng (N.Weight)" (template) or "TL HÀNG" (legacy web export)
                const colWeight = findColIdx(h =>
                    h.includes('LUONG HANG') ||
                    h.includes('N.WEIGHT') ||
                    h.includes('TL HANG') ||
                    h.includes('KL HANG') ||
                    (h.includes('TRONG LUONG') && !h.includes('VAO') && !h.includes('RA')),
                7);
                const colGross = findColIdx(h => h.includes('LUONG VAO') || h.includes('WEIGHT IN') || h.includes('TL VAO'), -1);
                const colTare = findColIdx(h => h.includes('LUONG RA') || h.includes('WEIGHT OUT') || h.includes('TL RA'), -1);
                const colTimeIn = findColIdx(h => h.includes('CAN VAO') || h.includes('GIO VAO'), -1);
                const colTimeOut = findColIdx(h => h.includes('CAN RA') || h.includes('GIO RA'), -1);
                const colTimeGeneric = findColIdx(h => h.includes('GIO'), -1);
                const colFactory = findColIdx(h => h.includes('NHA MAY') || h.includes('KL PHIEU') || h.includes('PHIEU CAN'), -1);
                const colRemark1 = findColIdx(h => (h.includes('GHI CHU') && !h.includes('2')) || h.includes('NGUON'), -1);
                const colRemark2 = findColIdx(h => h.includes('GHI CHU 2'), -1);
                const colPlace = findColIdx(h => h.includes('NOI NHAN'), -1);
                const colOriginWhName = findColIdx(h => h.includes('TEN KHO'), -1);
                const colOriginArea = findColIdx(h => h.includes('KHU VUC'), -1);
                const colWarehouse = findColIdx(h => h.includes('KHO') || h.includes('WAREHOUSE'), -1);
                const colInOut = findColIdx(h => h.includes('NHAP/XUAT') || h.includes('NHAP/ XUAT') || h.includes('IN/OUT'), -1);

                const cellAt = (row: any, idx: number): any => (idx >= 1 ? getCellPrimitive(row.getCell(idx)) : '');

                // Detect if this sheet records weights in Kg (standard: most rows > 500 kg)
                // so that small adjustment rows (e.g. -40 kg Clear chênh lệch) are also divided by 1000 instead of treated as -40 Tons!
                let sheetUsesKg = false;
                for (let rCheck = headerRowNum + 1; rCheck <= Math.min(headerRowNum + 50, sheet.rowCount); rCheck++) {
                    const wRaw = getCellPrimitive(sheet.getRow(rCheck).getCell(colWeight));
                    const wNum = typeof wRaw === 'number' ? wRaw : parseFloat(String(wRaw || '').replace(/,/g, '').trim()) || 0;
                    if (Math.abs(wNum) > 500) {
                        sheetUsesKg = true;
                        break;
                    }
                }

                const parseSheetWeightToTons = (rawVal: any): number => {
                    if (rawVal === null || rawVal === undefined || rawVal === '' || rawVal instanceof Date || typeof rawVal === 'object') return 0;
                    const num = typeof rawVal === 'number'
                        ? rawVal
                        : parseFloat(String(rawVal).replace(/,/g, '').trim()) || 0;
                    if (sheetUsesKg) {
                        return round2(num / 1000);
                    }
                    return normalizeWeightToTons(num);
                };

                const weightAt = (row: any, idx: number): number => {
                    const v = cellAt(row, idx);
                    return parseSheetWeightToTons(v);
                };

                for (let r = headerRowNum + 1; r <= sheet.rowCount; r++) {
                    const row = sheet.getRow(r);
                    const sttVal = stripAccents(String(getCellPrimitive(row.getCell(1)) || '')).toUpperCase().trim();
                    if (sttVal === 'TONG' || sttVal.startsWith('TONG CONG') || sttVal.startsWith('TONG (') || sttVal.includes('TOTAL')) break;

                    const rawDateVal = getCellPrimitive(row.getCell(colDate));
                    let rawPlateVal = String(getCellPrimitive(row.getCell(colPlate)) || '').trim();
                    const rawWeightVal = getCellPrimitive(row.getCell(colWeight));

                    const reportDate = parseToIsoDate(rawDateVal);
                    const netWeight = parseSheetWeightToTons(rawWeightVal);
                    if (!reportDate || netWeight === 0) continue;

                    const soPhieu = String(getCellPrimitive(row.getCell(colTicketNo)) || '').trim();
                    if (!rawPlateVal) {
                        rawPlateVal = soPhieu || (isExportSheet ? 'XE_CLEAR' : '');
                    }
                    if (!rawPlateVal) continue;

                    let carrierName = colCarrier >= 1
                        ? String(getCellPrimitive(row.getCell(colCarrier)) || '').trim()
                        : '';
                    if ((!carrierName || carrierName === '0') && isImportSheet && colHeaders.length <= 14) {
                        // In standard 14-column IMPORT sheet, Col 14 holds VLOOKUP carrier even if Row 6 header cell 14 is blank
                        const col14Val = String(getCellPrimitive(row.getCell(14)) || '').trim();
                        if (col14Val && col14Val !== '0' && !/^\d+(\.\d+)?$/.test(col14Val)) {
                            carrierName = col14Val;
                        }
                    }
                    if (!carrierName || carrierName === '0' || /^\d+(\.\d+)?$/.test(carrierName)) {
                        carrierName = lookupCarrierName(rawPlateVal, vehicleMap);
                    }

                    const grossWeight = weightAt(row, colGross);
                    const tareWeight = weightAt(row, colTare);
                    const weighInTime = parseToTimeStr(cellAt(row, colTimeIn));
                    const weighOutTimeAny = parseToTimeStr(cellAt(row, colTimeOut)) || parseToTimeStr(cellAt(row, colTimeGeneric));

                    if (isImportSheet && sheetWh) {
                        const sourceOrRemark = String(cellAt(row, colPlace >= 1 ? colPlace : colRemark1) || '').trim();
                        let originWhName = colOriginWhName >= 1 ? String(cellAt(row, colOriginWhName) || '').trim() : '';
                        let originArea = colOriginArea >= 1 ? String(cellAt(row, colOriginArea) || '').trim() : '';
                        if (!originWhName && sourceOrRemark) {
                            const p = lookupPlaceInfo(sourceOrRemark, learnedPlaceMap);
                            originWhName = p.tenKho;
                            originArea = p.khuVuc;
                        }
                        const remark2 = colRemark2 >= 1
                            ? String(cellAt(row, colRemark2) || '').trim()
                            : (colRemark1 >= 1 && colPlace !== colRemark1 ? String(cellAt(row, colRemark1) || '').trim() : '');
                        const fw = weightAt(row, colFactory);
                        const factoryWeight = fw > 0 ? fw : null;

                        // Note: In historical Excel sheets, the NGÀY column is ALREADY the 6:00 AM shift-adjusted reportDate!
                        const importCfgKey = resolveConfigKey(sheetWh, sheetLevelCustomer);
                        const importCustomer =
                            sheetLevelCustomer ||
                            configs[importCfgKey]?.currentCustomer ||
                            (importCfgKey === 'KHO 4 - BK' ? 'BÁCH KHOA' : '');
                        const id = `IMPORT_${sheetWh}_${soPhieu || normalizePlateKey(rawPlateVal)}_${reportDate}_${r}`;
                        allTickets.push({
                            id,
                            soPhieu,
                            maLenh: '',
                            reportDate,
                            weighInDate: reportDate,
                            weighInTime: weighInTime || weighOutTimeAny,
                            weighOutDate: reportDate,
                            weighOutTime: weighOutTimeAny,
                            flowType: 'IMPORT',
                            warehouseId: sheetWh,
                            customerName: importCustomer,
                            cargoType: 'Viên nén gỗ',
                            vehiclePlate: rawPlateVal,
                            carrierName,
                            grossWeight,
                            tareWeight,
                            netWeight,
                            factoryWeight,
                            bargeInfo: '',
                            vesselName: '',
                            sourceOrRemark,
                            originWarehouseName: originWhName,
                            originArea,
                            rawNote: remark2
                        });
                        summary.importFlowCount++;
                    } else if (isExportSheet && sheetWh) {
                        const colBarge = findColIdx(h => h.includes('SA LAN') || h.includes('SALAN'), -1);
                        const colVessel = findColIdx(h => h === 'TAU' || h.includes('TEN TAU'), -1);
                        const colCust = findColIdx(h => h.includes('KHACH'), -1);

                        const bargeInfo = String(cellAt(row, colBarge) || '').trim();
                        const exportRemark = String(cellAt(row, colRemark1) || '').trim();
                        const vesselName = String(cellAt(row, colVessel) || '').trim() || (sheetWh !== 'KHO 4' ? exportRemark : '');
                        const weighOutTime = weighOutTimeAny;
                        const custVal = colCust > 0 ? sanitizeCustomerName(cellAt(row, colCust), '') : '';
                        const exportCfgKey = resolveConfigKey(sheetWh, custVal || sheetLevelCustomer);
                        const customerName =
                            custVal ||
                            sheetLevelCustomer ||
                            configs[exportCfgKey]?.currentCustomer ||
                            (exportCfgKey === 'KHO 4 - BK' ? 'BÁCH KHOA' : '');
                        const inOutVal = String(cellAt(row, colInOut) || 'Xuất').trim();
                        const whLabel = String(cellAt(row, colWarehouse) || cellAt(row, colPlace) || sheetWh).trim();

                        const isRowPortDust =
                            stripAccents(whLabel).toUpperCase().includes('BUI CANG') ||
                            stripAccents(whLabel).toUpperCase().includes('BUI CAU CANG') ||
                            stripAccents(exportRemark).toUpperCase().includes('BUI CANG') ||
                            stripAccents(exportRemark).toUpperCase().includes('BUI CAU CANG') ||
                            stripAccents(bargeInfo).toUpperCase().includes('BUI CANG') ||
                            stripAccents(bargeInfo).toUpperCase().includes('BUI CAU CANG');

                        if (isRowPortDust) {
                            const portDustSource = stripAccents(whLabel).toUpperCase().includes('BUI') ? whLabel : 'BỤI CẦU CẢNG';
                            const id = `PORT_DUST_${soPhieu || normalizePlateKey(rawPlateVal)}_${reportDate}_${r}`;
                            allTickets.push({
                                id,
                                soPhieu,
                                maLenh: inOutVal,
                                reportDate,
                                weighInDate: reportDate,
                                weighInTime: weighInTime || weighOutTime,
                                weighOutDate: reportDate,
                                weighOutTime,
                                flowType: 'EXPORT',
                                warehouseId: null, // Không gán nhầm vào xuất kho thông thường!
                                customerName: customerName || '',
                                cargoType: 'Bụi cầu cảng',
                                vehiclePlate: rawPlateVal,
                                carrierName,
                                grossWeight,
                                tareWeight,
                                netWeight,
                                factoryWeight: null,
                                bargeInfo,
                                vesselName,
                                sourceOrRemark: portDustSource,
                                rawNote: exportRemark
                            });
                            summary.exportFlowCount++;
                        } else {
                            if (customerName && configs[exportCfgKey] && sanitizeCustomerName(customerName, '')) {
                                configs[exportCfgKey].currentCustomer = sanitizeCustomerName(
                                    customerName,
                                    configs[exportCfgKey].currentCustomer
                                );
                            }
                            if (exportCfgKey === 'KHO 4 - BK') {
                                updatedWhSet.add('KHO 4 - BK');
                            }

                            const id = `EXPORT_${sheetWh}_${soPhieu || normalizePlateKey(rawPlateVal)}_${reportDate}_${r}`;
                            allTickets.push({
                                id,
                                soPhieu,
                                maLenh: inOutVal,
                                reportDate,
                                weighInDate: reportDate,
                                weighInTime: weighInTime || weighOutTime,
                                weighOutDate: reportDate,
                                weighOutTime,
                                flowType: 'EXPORT',
                                warehouseId: sheetWh,
                                customerName,
                                cargoType: 'Viên nén gỗ',
                                vehiclePlate: rawPlateVal,
                                carrierName,
                                grossWeight,
                                tareWeight,
                                netWeight,
                                factoryWeight: null,
                                bargeInfo,
                                vesselName,
                                sourceOrRemark: whLabel,
                                rawNote: exportRemark
                            });
                            summary.exportFlowCount++;
                        }
                    } else if (isDirectSheet) {
                        const colBarge = findColIdx(h => h.includes('SA LAN') || h.includes('SALAN'), -1);
                        const colVessel = findColIdx(h => h === 'TAU' || h.includes('TEN TAU'), -1);

                        // In ĐI THẲNG template, Col 8 is "Nhập/ Xuất", Col 13 is "Ghi chú" (barge info), Col 14 is "Nơi nhận" (source), Col 15 is "Tàu"
                        const rawInOut = cellAt(row, colInOut);
                        const inOutStr = typeof rawInOut === 'number' && rawInOut > 0 && rawInOut < 1
                            ? parseToTimeStr(rawInOut)
                            : String(rawInOut || '').trim();
                        const bargeInfo = String(cellAt(row, colBarge) || (colRemark1 >= 1 && colPlace !== colRemark1 ? cellAt(row, colRemark1) : '') || '').trim();
                        const directRemark = colRemark2 >= 1
                            ? String(cellAt(row, colRemark2) || '').trim()
                            : (colRemark1 >= 1 && colPlace !== colRemark1 && colBarge !== colRemark1 ? String(cellAt(row, colRemark1) || '').trim() : '');
                        const isBkDirect =
                            isBachKhoaCustomer(sheetLevelCustomer) ||
                            isBachKhoaCustomer(detectedWorkbookCustomer) ||
                            isBkOverride ||
                            updatedWhSet.has('KHO 4 - BK');
                        const isKho4File =
                            updatedWhSet.has('KHO 4') ||
                            isBkDirect ||
                            defaultWh === 'KHO 4' ||
                            isEastwoodCustomer(sheetLevelCustomer) ||
                            fileNameClean.includes('EW') ||
                            fileNameClean.includes('KHO 4');
                        const vesselName = String(cellAt(row, colVessel) || '').trim() || (!isKho4File ? directRemark : '');
                        const weighOutTime = weighOutTimeAny;
                        const sourceOrRemark = String(cellAt(row, colPlace >= 1 ? colPlace : colRemark1) || '').trim();
                        let originWhName = colOriginWhName >= 1 ? String(cellAt(row, colOriginWhName) || '').trim() : '';
                        let originArea = colOriginArea >= 1 ? String(cellAt(row, colOriginArea) || '').trim() : '';
                        if (!originWhName && sourceOrRemark) {
                            const p = lookupPlaceInfo(sourceOrRemark, learnedPlaceMap);
                            originWhName = p.tenKho;
                            originArea = p.khuVuc;
                        }

                        const targetWh: WarehouseId = isKho4File ? 'KHO 4' : 'KHO 1';
                        const directCfgKey: ExtendedWarehouseId = isKho4File && isBkDirect ? 'KHO 4 - BK' : targetWh;
                        const directCust = isKho4File
                            ? sanitizeCustomerName(
                                  sheetLevelCustomer || detectedWorkbookCustomer,
                                  configs[directCfgKey]?.currentCustomer || (isBkDirect ? 'BÁCH KHOA' : 'EASTWOOD')
                              )
                            : sanitizeCustomerName(
                                  sheetLevelCustomer || detectedWorkbookCustomer,
                                  configs['KHO 1']?.currentCustomer || 'GỖ BÌNH ĐỊNH'
                              );

                        const id = `DIRECT_${targetWh}_${soPhieu || normalizePlateKey(rawPlateVal)}_${reportDate}_${r}`;
                        allTickets.push({
                            id,
                            soPhieu,
                            maLenh: inOutStr,
                            reportDate,
                            weighInDate: reportDate,
                            weighInTime: weighInTime || weighOutTime,
                            weighOutDate: reportDate,
                            weighOutTime,
                            flowType: 'DIRECT',
                            warehouseId: targetWh,
                            customerName: directCust,
                            cargoType: 'Viên nén gỗ',
                            vehiclePlate: rawPlateVal,
                            carrierName,
                            grossWeight,
                            tareWeight,
                            netWeight,
                            factoryWeight: weightAt(row, colFactory) || null,
                            bargeInfo,
                            vesselName,
                            sourceOrRemark,
                            originWarehouseName: originWhName,
                            originArea,
                            rawNote: directRemark
                        });
                        summary.directFlowCount++;
                    } else if (isPortDustSheet) {
                        const colBarge = findColIdx(h => h.includes('SA LAN') || h.includes('SALAN'), -1);
                        const colVessel = findColIdx(h => h === 'TAU' || h.includes('TEN TAU'), -1);
                        const colCust = findColIdx(h => h.includes('KHACH'), -1);
                        const bargeInfo = String(cellAt(row, colBarge) || '').trim();
                        const dustRemark = String(cellAt(row, colRemark1) || cellAt(row, colPlace) || '').trim();
                        const vesselName = String(cellAt(row, colVessel) || '').trim();
                        const custVal = colCust > 0 ? sanitizeCustomerName(cellAt(row, colCust), '') : '';
                        const id = `PORT_DUST_${soPhieu || normalizePlateKey(rawPlateVal)}_${reportDate}_${r}`;
                        allTickets.push({
                            id,
                            soPhieu,
                            maLenh: '',
                            reportDate,
                            weighInDate: reportDate,
                            weighInTime: weighInTime || weighOutTimeAny,
                            weighOutDate: reportDate,
                            weighOutTime: weighOutTimeAny,
                            flowType: 'EXPORT',
                            warehouseId: null,
                            customerName: custVal || sheetLevelCustomer || '',
                            cargoType: 'Bụi cầu cảng',
                            vehiclePlate: rawPlateVal,
                            carrierName,
                            grossWeight,
                            tareWeight,
                            netWeight,
                            factoryWeight: null,
                            bargeInfo,
                            vesselName,
                            sourceOrRemark: dustRemark || 'BỤI CẦU CẢNG',
                            rawNote: dustRemark
                        });
                        summary.exportFlowCount++;
                    }
                }
            }

            // 3. Parse FINAL / FINAL 4 sheet for dailyRemarks & initialStock
            const finalSheet = workbook.worksheets.find(ws =>
                stripAccents(ws.name).toUpperCase().trim().startsWith('FINAL')
            );
            if (finalSheet) {
                // Check if this is GBD 3-Warehouse horizontal layout (KHO 1 at col A..E, KHO 2 at col G..K, KHO 3 at col M..Q)
                let isThreeWhHorizontal = false;
                for (let r = 1; r <= Math.min(12, finalSheet.rowCount); r++) {
                    const row = finalSheet.getRow(r);
                    const c7 = stripAccents(String(getCellPrimitive(row.getCell(7)))).toUpperCase();
                    const c8 = stripAccents(String(getCellPrimitive(row.getCell(8)))).toUpperCase();
                    const c13 = stripAccents(String(getCellPrimitive(row.getCell(13)))).toUpperCase();
                    const c14 = stripAccents(String(getCellPrimitive(row.getCell(14)))).toUpperCase();
                    if (c7.includes('KHO 2') || c8.includes('KHO 2') || c13.includes('KHO 3') || c14.includes('KHO 3') || c7.startsWith('NGAY')) {
                        isThreeWhHorizontal = true;
                        break;
                    }
                }

                if (isThreeWhHorizontal) {
                    const blocks: Array<{ wh: WarehouseId; dateCol: number; impCol: number; stockCol: number; remarkCol: number }> = [
                        { wh: 'KHO 1', dateCol: 1, impCol: 2, stockCol: 4, remarkCol: 5 },
                        { wh: 'KHO 2', dateCol: 7, impCol: 8, stockCol: 10, remarkCol: 11 },
                        { wh: 'KHO 3', dateCol: 13, impCol: 14, stockCol: 16, remarkCol: 17 }
                    ];
                    for (const b of blocks) {
                        updatedWhSet.add(b.wh);
                        const bCfg = configs[b.wh]!;
                        bCfg.dailyRemarks = {};
                        bCfg.initialStock = 0;
                        bCfg.initialDate = '';
                        if (sheetLevelCustomer) bCfg.currentCustomer = sheetLevelCustomer;
                        let firstDateIso = '';
                        let lastDateIso = '';
                        for (let r = 5; r <= finalSheet.rowCount; r++) {
                            const row = finalSheet.getRow(r);
                            const rawDateCell = getCellPrimitive(row.getCell(b.dateCol));
                            const rawDateStr = stripAccents(String(rawDateCell || '')).toUpperCase().trim();
                            if (rawDateStr.includes('TON DAU')) {
                                const openVal = normalizeWeightToTons(getCellPrimitive(row.getCell(b.stockCol)) || getCellPrimitive(row.getCell(b.impCol)));
                                bCfg.initialStock = openVal;
                                continue;
                            }
                            if (rawDateStr.includes('TONG CONG') || rawDateStr.includes('TOTAL')) {
                                break;
                            }
                            const dIso = parseToIsoDate(rawDateCell);
                            if (!dIso) continue;
                            if (!firstDateIso) firstDateIso = dIso;
                            lastDateIso = dIso;
                            const rawRemCell = getCellPrimitive(row.getCell(b.remarkCol));
                            const rem = rawRemCell instanceof Date ? '' : String(rawRemCell || '').trim();
                            if (rem && !/^\d+(\.\d+)?$/.test(rem)) {
                                bCfg.dailyRemarks[dIso] = rem;
                            }
                        }
                        if (firstDateIso && bCfg.dailyRemarks[firstDateIso] === undefined) {
                            bCfg.dailyRemarks[firstDateIso] = '';
                        }
                        if (lastDateIso && bCfg.dailyRemarks[lastDateIso] === undefined) {
                            bCfg.dailyRemarks[lastDateIso] = '';
                        }
                    }
                } else {
                    const fWh = normalizeWarehouseId(finalSheet.name) || defaultWh;
                    const finalCust = sheetLevelCustomer || detectedWorkbookCustomer;
                    const fCfgKey = resolveConfigKey(fWh, finalCust);
                    updatedWhSet.add(fCfgKey);
                    const fCfg = configs[fCfgKey]!;
                    fCfg.dailyRemarks = {};
                    fCfg.initialStock = 0;
                    fCfg.initialDate = '';
                    if (finalCust) fCfg.currentCustomer = finalCust;

                    // Detect columns in Single-Warehouse FINAL:
                    // Native template: Col 1=Ngày, Col 2=Trọng lượng nhập, Col 3=Trọng lượng xuất, Col 4=Tồn cuối, Col 5=Xá thẳng/Ghi chú, Col 6=Ghi chú
                    let fHeaderRow = 7;
                    let dateCol = 1;
                    let impCol = 2;
                    let stockCol = 4;
                    let remCol = 6;
                    for (let r = 1; r <= Math.min(15, finalSheet.rowCount); r++) {
                        const row = finalSheet.getRow(r);
                        for (let c = 1; c <= Math.min(8, row.cellCount); c++) {
                            const txt = stripAccents(String(getCellPrimitive(row.getCell(c)) || '')).toUpperCase().trim();
                            if (txt === 'NGAY' || txt.startsWith('NGAY') || txt.includes('DATE')) {
                                fHeaderRow = r;
                                dateCol = c;
                            } else if (txt.includes('TON CUOI') || txt.includes('TON KHO') || txt.includes('STOCK') || txt.includes('REMAINING')) {
                                stockCol = c;
                            } else if (txt.includes('GHI CHU') || txt.includes('REMARK')) {
                                remCol = c;
                            } else if (txt.includes('NHAP') || txt.includes('IMPORT')) {
                                impCol = c;
                            }
                        }
                    }

                    let checkedFirstDataRow = false;
                    for (let r = fHeaderRow + 1; r <= finalSheet.rowCount; r++) {
                        const row = finalSheet.getRow(r);
                        const rawDateCell = getCellPrimitive(row.getCell(dateCol));
                        const rawDateStr = stripAccents(String(rawDateCell || '')).toUpperCase().trim();

                        if (rawDateStr.includes('TON DAU')) {
                            const openVal = normalizeWeightToTons(getCellPrimitive(row.getCell(stockCol)) || getCellPrimitive(row.getCell(impCol)));
                            fCfg.initialStock = openVal;
                            continue;
                        }
                        if (rawDateStr.includes('TONG CONG') || rawDateStr.includes('TOTAL')) {
                            break;
                        }

                        const dIso = parseToIsoDate(rawDateCell);
                        if (!dIso) continue;

                        const rawRemCell = getCellPrimitive(row.getCell(remCol));
                        const rem = rawRemCell instanceof Date ? '' : String(rawRemCell || '').trim();
                        fCfg.dailyRemarks[dIso] = (!rem || /^\d+(\.\d+)?$/.test(rem)) ? '' : rem;

                        // Detect opening stock row on first date row (e.g. 26/12/2025 in EW Kho 4 where Col 2 is a literal number 17,652,550 with remark "Tồn kho đến 26/12/2025")
                        if (!checkedFirstDataRow) {
                            checkedFirstDataRow = true;
                            const impCellRaw = row.getCell(impCol)?.value;
                            const isLiteralNumber = typeof impCellRaw === 'number' && impCellRaw > 0;
                            const remClean = stripAccents(rem).toUpperCase();
                            const hasImportTicketsOnDate = allTickets.some(
                                t =>
                                    t.warehouseId === fWh &&
                                    t.flowType === 'IMPORT' &&
                                    t.reportDate === dIso &&
                                    resolveConfigKey(t.warehouseId as WarehouseId, t.customerName) === fCfgKey
                            );
                            if (isLiteralNumber && (!hasImportTicketsOnDate || remClean.includes('TON KHO DEN') || remClean.includes('THEO BAO CAO'))) {
                                fCfg.initialStock = normalizeWeightToTons(impCellRaw);
                                fCfg.initialDate = dIso;
                            }
                        }
                    }
                }
            }

            const customCustName = options?.customerFilter?.trim() || '';
            const customTargetWh: WarehouseId =
                options?.targetWarehouseId ||
                (isBkOverride ? 'KHO 4' : (defaultWarehouseOverride as WarehouseId)) ||
                defaultWh;

            if (customCustName) {
                // Isolated custom customer import: stamp customerName & targetWarehouseId, never touch built-in warehouse configs/tickets
                for (const t of allTickets) {
                    t.customerName = customCustName;
                    if (t.flowType !== 'DIRECT') {
                        t.warehouseId = customTargetWh;
                    }
                }

                if (allTickets.length > 0) {
                    await this.clearWarehouseTickets(customTargetWh, {
                        customerFilter: customCustName,
                        customCustomerId: options?.customCustomerId
                    });
                    const stats = await this.saveTicketsBulkWithStats(allTickets, { preserveExistingFields: true });
                    summary.importedCount = allTickets.length;
                    summary.newCount = stats.newCount;
                    summary.duplicateCount = stats.duplicateCount;
                    if (stats.cloudErrors && stats.cloudErrors.length > 0) {
                        summary.errors.push(...stats.cloudErrors);
                    }
                } else {
                    summary.newCount = 0;
                    summary.duplicateCount = 0;
                }

                const customCustomers = await this.getCustomCustomers();
                const existingCust = customCustomers.find(c =>
                    (options?.customCustomerId && c.id === options.customCustomerId) ||
                    (c.warehouseId === customTargetWh && normalizeCustomerKey(c.customerName) === normalizeCustomerKey(customCustName))
                );
                const extractedCfg = configs[customTargetWh] || configs[defaultWh];
                await this.saveCustomCustomer({
                    id: existingCust?.id || options?.customCustomerId,
                    customerName: customCustName,
                    warehouseId: customTargetWh,
                    initialStock: extractedCfg?.initialStock ?? existingCust?.initialStock ?? 0,
                    initialDate: extractedCfg?.initialDate ?? existingCust?.initialDate ?? '',
                    dailyRemarks: {
                        ...(existingCust?.dailyRemarks || {}),
                        ...(extractedCfg?.dailyRemarks || {})
                    }
                });
                summary.warehousesUpdated = [customTargetWh];
            } else {
                // Clear previous tickets for the imported warehouse group before saving fresh historical workbook tickets
                if (allTickets.length > 0) {
                    if (updatedWhSet.has('KHO 4 - BK')) {
                        await this.clearWarehouseTickets('KHO 4 - BK');
                    }
                    if (updatedWhSet.has('KHO 4')) {
                        await this.clearWarehouseTickets('KHO 4');
                        await this.clearWarehouseTickets('DIRECT_KHO4');
                    }
                    if (updatedWhSet.has('KHO 1') || updatedWhSet.has('KHO 2') || updatedWhSet.has('KHO 3')) {
                        await this.clearWarehouseTickets('GROUP_KHO123');
                    }
                    const stats = await this.saveTicketsBulkWithStats(allTickets, { preserveExistingFields: true });
                    summary.importedCount = allTickets.length;
                    summary.newCount = stats.newCount;
                    summary.duplicateCount = stats.duplicateCount;
                    if (stats.cloudErrors && stats.cloudErrors.length > 0) {
                        summary.errors.push(...stats.cloudErrors);
                    }
                } else {
                    summary.newCount = 0;
                    summary.duplicateCount = 0;
                }

                const configsToSave = Array.from(updatedWhSet)
                    .filter(whId => Boolean(configs[whId]))
                    .map(whId => configs[whId]!);
                if (configsToSave.length > 0) {
                    await this.saveConfigsBulk(configsToSave, summary.errors, summary.warnings);
                }
                summary.warehousesUpdated = Array.from(updatedWhSet);
            }
        } catch (err: any) {
            console.error('Error importing historical Excel workbook:', err);
            summary.errors.push(err?.message || String(err));
        }

        return summary;
    },

    /**
     * Build Single-Warehouse Morning Excel Report (.xlsx)
     * Sheets: IMPORT {num}, EXPORT {num}, FINAL {num}, XÁ THẲNG
     */
    async exportSingleWarehouseWorkbook(
        warehouseId: WarehouseId | ExtendedWarehouseId,
        options?: {
            tickets?: WarehouseInventoryTicket[];
            filterByCatalog?: boolean;
            fromDate?: string;
            toDate?: string;
            fillThroughDate?: string;
            customerFilter?: string;
            customConfig?: WarehouseConfig;
            reportTemplate?: CustomerReportTemplateConfig;
        }
    ): Promise<{ buffer: ArrayBuffer; filename: string }> {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();

        const isBK = warehouseId === 'KHO 4 - BK';
        const physicalWhId: WarehouseId = isBK ? 'KHO 4' : (warehouseId as WarehouseId);
        const whNum = physicalWhId.replace('KHO ', '').trim();
        const importSheetName = `IMPORT ${whNum}`;
        const exportSheetName = `EXPORT ${whNum}`;
        const finalSheetName = `FINAL ${whNum}`;
        const directSheetName = 'XÁ THẲNG';
        const customerFilter = options?.customerFilter?.trim();

        let allTickets: WarehouseInventoryTicket[];
        let configs: Record<ExtendedWarehouseId, WarehouseConfig>;
        const customCustomers = await this.getCustomCustomers();
        if (options?.tickets) {
            allTickets = options.tickets;
            configs = await this.getConfigs();
        } else if (options?.filterByCatalog) {
            const [rawTickets, validCarriers, validWarehouses, loadedConfigs] = await Promise.all([
                this.getAllTickets(),
                this.getValidCarriers(),
                this.getValidWarehouses(),
                this.getConfigs()
            ]);
            configs = loadedConfigs;
            allTickets = rawTickets.map(t => ({
                ...t,
                carrierName: getStandardCarrierDisplay(t.carrierName, validCarriers),
                originWarehouseName: getStandardWarehouseDisplay(t.originWarehouseName, validWarehouses),
                originArea: getStandardAreaDisplay(t.originArea, t.originWarehouseName, validWarehouses)
            }));
        } else {
            [allTickets, configs] = await Promise.all([
                this.getAllTickets(),
                this.getConfigs()
            ]);
        }

        let config: WarehouseConfig;
        if (customerFilter) {
            const matchedCust = customCustomers.find(
                c => c.warehouseId === physicalWhId && normalizeCustomerKey(c.customerName) === normalizeCustomerKey(customerFilter)
            );
            config = options?.customConfig || {
                warehouseId: physicalWhId,
                initialStock: matchedCust?.initialStock ?? 0,
                initialDate: matchedCust?.initialDate ?? '',
                currentCustomer: customerFilter,
                dailyRemarks: matchedCust?.dailyRemarks ?? {}
            };
        } else {
            config = (configs[warehouseId] || (isBK ? configs['KHO 4 - BK'] : configs['KHO 4']))!;
        }

        const customCustomerNames = customCustomers.map(c => c.customerName);
        const excludeSet = new Set(customCustomerNames.map(n => normalizeCustomerKey(n)).filter(Boolean));
        const isExcludedCustom = (t: WarehouseInventoryTicket) =>
            Boolean(t.customerName) && excludeSet.has(normalizeCustomerKey(t.customerName));

        const whImports = allTickets.filter(t => {
            if (isPortDustTicket(t)) return false;
            if (t.warehouseId !== physicalWhId || t.flowType !== 'IMPORT') return false;
            if (customerFilter) return isTicketForCustomCustomer(t, customerFilter);
            if (isExcludedCustom(t)) return false;
            return isBK ? isBachKhoaTicket(t) : !isBachKhoaTicket(t);
        });
        const whExports = allTickets.filter(t => {
            if (isPortDustTicket(t)) return false;
            if (t.warehouseId !== physicalWhId || t.flowType !== 'EXPORT') return false;
            if (customerFilter) return isTicketForCustomCustomer(t, customerFilter);
            if (isExcludedCustom(t)) return false;
            return isBK ? isBachKhoaTicket(t) : !isBachKhoaTicket(t);
        });
        const targetGroup = isBK ? 'KHO_4_BK' : (physicalWhId === 'KHO 4' ? 'KHO_4' : 'KHO_123');
        const directTickets = allTickets.filter(t => {
            if (isPortDustTicket(t)) return false;
            if (t.flowType !== 'DIRECT') return false;
            if (customerFilter) return isTicketForCustomCustomer(t, customerFilter);
            if (isExcludedCustom(t)) return false;
            return getTicketCustomerGroup(t, configs) === targetGroup;
        });

        const finalCalc = computeWarehouseFinalTable(warehouseId, allTickets, config, {
            ...options,
            allConfigs: configs,
            ...(customerFilter ? { customerFilter } : { excludeCustomerNames: customCustomerNames })
        });

        if (physicalWhId === 'KHO 4' || customerFilter) {
            const reportCustomerKey = resolveReportCustomerKey(warehouseId, customerFilter);
            const reportTemplate = options?.reportTemplate
                ? normalizeCustomerReportTemplate(reportCustomerKey, options.reportTemplate)
                : await this.getCustomerReportTemplate(reportCustomerKey);

            // 1. Sheet IMPORT X
            const wsImport = workbook.addWorksheet(importSheetName);
            const importLayout = this.populateImportWorksheet(
                wsImport,
                physicalWhId,
                config.currentCustomer,
                whImports,
                reportTemplate.sheets?.import
            );

            // 2. Sheet EXPORT X
            const wsExport = workbook.addWorksheet(exportSheetName);
            const exportLayout = this.populateExportWorksheet(
                wsExport,
                physicalWhId,
                config.currentCustomer,
                whExports,
                reportTemplate.sheets?.export
            );

            // Pre-compute XÁ THẲNG layout so FINAL X stays Sheet #3 while referencing exact dynamic columns
            const directActiveCols = resolveActiveColumns(
                reportTemplate.sheets?.direct,
                getDefaultReportColumnsMeta(reportCustomerKey, 'direct')
            );
            const directLayout = buildColumnLayout(
                directActiveCols,
                8,
                Math.max(8, directTickets.length + 7)
            );

            // 3. Sheet FINAL X
            const wsFinal = workbook.addWorksheet(finalSheetName);
            this.populateSingleFinalWorksheet(
                wsFinal,
                physicalWhId,
                config.currentCustomer,
                importSheetName,
                exportSheetName,
                directSheetName,
                finalCalc.openingStockBeforeFilter,
                finalCalc.rows,
                config.initialDate,
                reportTemplate.sheets?.final,
                { importLayout, exportLayout, directLayout }
            );

            // 4. Sheet XÁ THẲNG
            const wsDirect = workbook.addWorksheet(directSheetName);
            this.populateDirectWorksheet(
                wsDirect,
                directTickets,
                config.currentCustomer,
                reportTemplate.sheets?.direct
            );

            // 5. Sheet BỤI CẦU CẢNG (Nếu có các phiếu isPortDustTicket trong khoảng thời gian đang lọc)
            const portDustTickets = allTickets.filter(t => {
                if (!isPortDustTicket(t)) return false;
                if (options?.fromDate && t.reportDate < options.fromDate) return false;
                if (options?.toDate && t.reportDate > options.toDate) return false;
                if (customerFilter) return isTicketForCustomCustomer(t, customerFilter);
                if (isExcludedCustom(t)) return false;
                return getTicketCustomerGroup(t, configs) === targetGroup;
            });
            if (portDustTickets.length > 0) {
                const wsPortDust = workbook.addWorksheet('BỤI CẢNG');
                this.populatePortDustWorksheet(
                    wsPortDust,
                    portDustTickets,
                    config.currentCustomer,
                    physicalWhId,
                    reportTemplate.sheets?.portDust
                );
            }
        } else {
            // Kho 1, 2, 3 (Gỗ Bình Định): The Excel report for GBD is a single workbook containing all 8 sheets:
            // 1. FINAL, 2. IMPORT 1, 3. EXPORT 1, 4. IMPORT 2, 5. EXPORT 2, 6. IMPORT KHO 3, 7. EXPORT KH 3, 8. XÁ THẲNG
            return this.exportCombined123WarehouseWorkbook(options);
        }

        const now = new Date();
        const ddmmyyyy = `${String(now.getDate()).padStart(2, '0')}${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
        const custTag = customerFilter
            ? normalizeCustomerKey(customerFilter).replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'CUSTOM'
            : (isBK ? 'BK' : 'EW');
        const filename = `WEIGHT LIST GỖ NÉN_KHO NGUYÊN NGỌC_${custTag}_${ddmmyyyy}.xlsx`;

        const buffer = await workbook.xlsx.writeBuffer();
        return { buffer: buffer as ArrayBuffer, filename };
    },

    /**
     * Build Combined 3-Warehouse (KHO 1, KHO 2, KHO 3) Morning Excel Report (.xlsx)
     * Matches WEIGHT LIST GỖ NÉN_KHO NGUYÊN NGỌC_GBD_DDMMYYYY.xlsx layout 100%
     */
    async exportCombined123WarehouseWorkbook(options?: {
        tickets?: WarehouseInventoryTicket[];
        filterByCatalog?: boolean;
        fromDate?: string;
        toDate?: string;
        fillThroughDate?: string;
        reportTemplate?: CustomerReportTemplateConfig;
    }): Promise<{ buffer: ArrayBuffer; filename: string }> {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();

        let allTickets: WarehouseInventoryTicket[];
        let configs: Record<ExtendedWarehouseId, WarehouseConfig>;
        if (options?.tickets) {
            allTickets = options.tickets;
            configs = await this.getConfigs();
        } else if (options?.filterByCatalog) {
            const [rawTickets, validCarriers, validWarehouses, loadedConfigs] = await Promise.all([
                this.getAllTickets(),
                this.getValidCarriers(),
                this.getValidWarehouses(),
                this.getConfigs()
            ]);
            configs = loadedConfigs;
            allTickets = rawTickets.map(t => ({
                ...t,
                carrierName: getStandardCarrierDisplay(t.carrierName, validCarriers),
                originWarehouseName: getStandardWarehouseDisplay(t.originWarehouseName, validWarehouses),
                originArea: getStandardAreaDisplay(t.originArea, t.originWarehouseName, validWarehouses)
            }));
        } else {
            [allTickets, configs] = await Promise.all([
                this.getAllTickets(),
                this.getConfigs()
            ]);
        }

        const customCustomers = await this.getCustomCustomers();
        const customCustomerNames = customCustomers.map(c => c.customerName);
        const excludeSet = new Set(customCustomerNames.map(n => normalizeCustomerKey(n)).filter(Boolean));
        if (excludeSet.size > 0) {
            allTickets = allTickets.filter(
                t => !(t.customerName && excludeSet.has(normalizeCustomerKey(t.customerName)))
            );
        }

        const calcOpts = { ...options, allConfigs: configs, excludeCustomerNames: customCustomerNames };
        const cfg1 = configs['KHO 1']!;
        const cfg2 = configs['KHO 2']!;
        const cfg3 = configs['KHO 3']!;
        const calc1 = computeWarehouseFinalTable('KHO 1', allTickets, cfg1, calcOpts);
        const calc2 = computeWarehouseFinalTable('KHO 2', allTickets, cfg2, calcOpts);
        const calc3 = computeWarehouseFinalTable('KHO 3', allTickets, cfg3, calcOpts);

        const reportTemplate = options?.reportTemplate
            ? normalizeCustomerReportTemplate('KHO_123', options.reportTemplate)
            : await this.getCustomerReportTemplate('KHO_123');

        const gbdImportLayout = buildColumnLayout(
            resolveActiveColumns(reportTemplate.sheets?.import, getDefaultReportColumnsMeta('KHO_123', 'import')),
            14,
            14
        );
        const gbdExportLayout = buildColumnLayout(
            resolveActiveColumns(reportTemplate.sheets?.export, getDefaultReportColumnsMeta('KHO_123', 'export')),
            8,
            8
        );

        // 1. Sheet FINAL (3 horizontal tables side-by-side: A..E, G..K, M..Q)
        const wsFinal = workbook.addWorksheet('FINAL');
        this.populateCombined123FinalWorksheet(
            wsFinal,
            [
                {
                    whId: 'KHO 1',
                    customer: cfg1.currentCustomer,
                    importSheet: 'IMPORT 1',
                    exportSheet: 'EXPORT 1',
                    startCol: 1,
                    openingStock: calc1.openingStockBeforeFilter,
                    rows: calc1.rows
                },
                {
                    whId: 'KHO 2',
                    customer: cfg2.currentCustomer,
                    importSheet: 'IMPORT 2',
                    exportSheet: 'EXPORT 2',
                    startCol: 7,
                    openingStock: calc2.openingStockBeforeFilter,
                    rows: calc2.rows
                },
                {
                    whId: 'KHO 3',
                    customer: cfg3.currentCustomer,
                    importSheet: 'IMPORT KHO 3',
                    exportSheet: 'EXPORT KH 3',
                    startCol: 13,
                    openingStock: calc3.openingStockBeforeFilter,
                    rows: calc3.rows
                }
            ],
            reportTemplate.sheets?.final,
            { importLayout: gbdImportLayout, exportLayout: gbdExportLayout }
        );

        // 2. Sheets IMPORT 1, EXPORT 1, IMPORT 2, EXPORT 2, IMPORT KHO 3, EXPORT KH 3
        const whDefs: Array<{ wh: WarehouseId; impName: string; expName: string }> = [
            { wh: 'KHO 1', impName: 'IMPORT 1', expName: 'EXPORT 1' },
            { wh: 'KHO 2', impName: 'IMPORT 2', expName: 'EXPORT 2' },
            { wh: 'KHO 3', impName: 'IMPORT KHO 3', expName: 'EXPORT KH 3' }
        ];

        for (const def of whDefs) {
            const wsImp = workbook.addWorksheet(def.impName);
            this.populateGbdImportWorksheet(
                wsImp,
                def.wh,
                configs[def.wh].currentCustomer,
                allTickets.filter(t => !isPortDustTicket(t) && t.warehouseId === def.wh && t.flowType === 'IMPORT'),
                reportTemplate.sheets?.import
            );

            const wsExp = workbook.addWorksheet(def.expName);
            this.populateGbdExportWorksheet(
                wsExp,
                def.wh,
                configs[def.wh].currentCustomer,
                allTickets.filter(t => !isPortDustTicket(t) && t.warehouseId === def.wh && t.flowType === 'EXPORT'),
                reportTemplate.sheets?.export
            );
        }

        // 3. Sheet XÁ THẲNG (Kho 1-2-3 / Gỗ Bình Định)
        const wsDirect = workbook.addWorksheet('XÁ THẲNG');
        this.populateGbdDirectWorksheet(
            wsDirect,
            allTickets.filter(t => !isPortDustTicket(t) && t.flowType === 'DIRECT' && getTicketCustomerGroup(t, configs) === 'KHO_123'),
            configs['KHO 1'].currentCustomer,
            reportTemplate.sheets?.direct
        );

        // 4. Sheet BỤI CẦU CẢNG (Nếu có các phiếu isPortDustTicket trong khoảng thời gian đang lọc)
        const portDustTickets = allTickets.filter(t => {
            if (!isPortDustTicket(t)) return false;
            if (options?.fromDate && t.reportDate < options.fromDate) return false;
            if (options?.toDate && t.reportDate > options.toDate) return false;
            return getTicketCustomerGroup(t, configs) === 'KHO_123';
        });
        if (portDustTickets.length > 0) {
            const wsPortDust = workbook.addWorksheet('BỤI CẢNG');
            this.populatePortDustWorksheet(
                wsPortDust,
                portDustTickets,
                configs['KHO 1']?.currentCustomer,
                'KHO 1-2-3',
                reportTemplate.sheets?.portDust
            );
        }

        const now = new Date();
        const ddmmyyyy = `${String(now.getDate()).padStart(2, '0')}${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
        const filename = `WEIGHT LIST GỖ NÉN_KHO NGUYÊN NGỌC_GBD_${ddmmyyyy}.xlsx`;

        const buffer = await workbook.xlsx.writeBuffer();
        return { buffer: buffer as ArrayBuffer, filename };
    },

    /**
     * Alias for exportCombined123WarehouseWorkbook
     */
    async exportCombinedWorkbook(options?: {
        tickets?: WarehouseInventoryTicket[];
        filterByCatalog?: boolean;
        fromDate?: string;
        toDate?: string;
        reportTemplate?: CustomerReportTemplateConfig;
    }): Promise<{ buffer: ArrayBuffer; filename: string }> {
        return this.exportCombined123WarehouseWorkbook(options);
    },

    /**
     * Xuất danh sách các chuyến khuyết thông tin (Nhà xe / Nơi xuất) ra file Excel (.xlsx)
     */
    async exportUnstandardizedTicketsWorkbook(
        tickets: WarehouseInventoryTicket[],
        validCarriers?: Set<string>,
        validWarehouses?: Set<string>
    ): Promise<{ buffer: ArrayBuffer; filename: string }> {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('CHUYẾN KHUYẾT THÔNG TIN');

        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const doubleBottomBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'double', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const tonFmt = '#,##0.000';
        const primaryHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF4A78C2' },
            bgColor: { indexed: 64 }
        };
        const zebraFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF8FAFC' },
            bgColor: { indexed: 64 }
        };
        const totalFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFE2E8F0' },
            bgColor: { indexed: 64 }
        };

        // Title row
        sheet.mergeCells('A1:O1');
        sheet.getCell('A1').value = 'DANH SÁCH CHUYẾN CÂN KHUYẾT THÔNG TIN (NHÀ XE / NƠI XUẤT)';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 14, bold: true, color: { argb: 'FF1E293B' } };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getRow(1).height = 25;

        // Subtitle row
        sheet.mergeCells('A2:O2');
        sheet.getCell('A2').value = '(Các chuyến được ghi nhận vào báo cáo nhưng cột Nhà xe hoặc Nơi xuất chưa có trong danh mục)';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 10, italic: true, color: { argb: 'FF64748B' } };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getRow(2).height = 18;

        // Metadata row 3
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const exportTimeStr = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
        sheet.mergeCells('A3:D3');
        sheet.getCell('A3').value = `Ngày xuất file: ${exportTimeStr}`;
        sheet.getCell('A3').font = { name: 'Cambria', family: 1, size: 10, italic: true, color: { argb: 'FF334155' } };
        sheet.getCell('A3').alignment = { vertical: 'middle' };

        sheet.mergeCells('E3:H3');
        sheet.getCell('E3').value = `Tổng số: ${tickets.length} chuyến khuyết thông tin`;
        sheet.getCell('E3').font = { name: 'Cambria', family: 1, size: 10, bold: true, color: { argb: 'FF1E293B' } };
        sheet.getCell('E3').alignment = { vertical: 'middle' };

        sheet.mergeCells('L3:O3');
        sheet.getCell('L3').value = 'ĐVT: Tấn';
        sheet.getCell('L3').font = { name: 'Cambria', family: 1, size: 10, italic: true, color: { argb: 'FF64748B' } };
        sheet.getCell('L3').alignment = { horizontal: 'right', vertical: 'middle' };
        sheet.getRow(3).height = 20;

        // Headers row 4
        const headers = [
            'STT',
            'MÃ PHIẾU',
            'BIỂN SỐ XE',
            'NHÀ XE (CHUẨN HÓA)',
            'NHÀ XE (GỐC TRÊN PHIẾU)',
            'NƠI XUẤT / TÊN KHO (CHUẨN)',
            'NƠI XUẤT (GỐC TRÊN PHIẾU)',
            'KHU VỰC',
            'LUỒNG HÀNG',
            'KHO CẢNG',
            'NGÀY CÂN',
            'GIỜ CÂN RA',
            'LƯỢNG HÀNG (TẤN)',
            'KHÁCH HÀNG',
            'TÌNH TRẠNG KHUYẾT THÔNG TIN'
        ];

        const headerRow = sheet.getRow(4);
        headerRow.height = 26;
        headers.forEach((h, idx) => {
            const cell = headerRow.getCell(idx + 1);
            cell.value = h;
            cell.fill = primaryHeaderFill as any;
            cell.font = { name: 'Cambria', family: 1, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = thinBorder as any;
        });

        const carriersSet = validCarriers || new Set<string>();
        const warehousesSet = validWarehouses || new Set<string>();

        let rIdx = 5;
        for (let i = 0; i < tickets.length; i++) {
            const t = tickets[i];
            if (!t) continue;
            const rawCarrier = t.carrierName ? stripAccents(t.carrierName).toUpperCase().trim() : '';
            const isCarrierMissing = !rawCarrier || rawCarrier === '-' || rawCarrier === '0' || (carriersSet.size > 0 && !carriersSet.has(rawCarrier));

            const isExport = t.flowType === 'EXPORT';
            const rawWh = t.originWarehouseName ? stripAccents(t.originWarehouseName).toUpperCase().trim() : '';
            const isWarehouseMissing = !isExport && (!rawWh || rawWh === '-' || rawWh === '0' || (warehousesSet.size > 0 && !warehousesSet.has(rawWh)));

            let missingStatus = '';
            if (isCarrierMissing && isWarehouseMissing) {
                missingStatus = 'Khuyết cả Nhà xe & Nơi xuất';
            } else if (isCarrierMissing) {
                missingStatus = 'Khuyết Nhà xe (chưa có trong danh mục)';
            } else if (isWarehouseMissing) {
                missingStatus = 'Khuyết Nơi xuất (chưa có trong danh mục)';
            } else {
                missingStatus = 'Đạt chuẩn';
            }

            const row = sheet.getRow(rIdx);
            row.height = 20;

            const isZebra = i % 2 === 1;
            const currentFill = isZebra ? zebraFill : undefined;

            const standardCarrier = (!isCarrierMissing && t.carrierName && t.carrierName !== '-' && t.carrierName !== '0') ? t.carrierName : '';
            const standardWh = (!isWarehouseMissing && t.originWarehouseName && t.originWarehouseName !== '-') ? t.originWarehouseName : '';

            const dateStr = t.reportDate
                ? (t.reportDate.includes('-') && t.reportDate.length === 10
                    ? `${t.reportDate.slice(8, 10)}/${t.reportDate.slice(5, 7)}/${t.reportDate.slice(0, 4)}`
                    : t.reportDate)
                : (t.weighOutDate || '');

            const rowValues = [
                i + 1,
                t.soPhieu || '',
                t.vehiclePlate || '',
                standardCarrier,
                t.carrierName || '',
                standardWh,
                t.originWarehouseName || '',
                t.originArea || '',
                t.flowType || '',
                t.warehouseId || '',
                dateStr,
                t.weighOutTime || '',
                t.netWeight || 0,
                t.customerName || '',
                missingStatus
            ];

            rowValues.forEach((val, cIdx) => {
                const cell = row.getCell(cIdx + 1);
                cell.value = val;
                cell.font = { name: 'Cambria', family: 1, size: 10, color: { argb: 'FF1E293B' } };
                cell.border = thinBorder as any;
                if (currentFill) cell.fill = currentFill as any;

                if (cIdx === 0 || cIdx === 1 || cIdx === 8 || cIdx === 9 || cIdx === 10 || cIdx === 11) {
                    cell.alignment = { horizontal: 'center', vertical: 'middle' };
                } else if (cIdx === 2) {
                    cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    cell.font = { name: 'Cambria', family: 1, size: 10, bold: true, color: { argb: 'FF1D4ED8' } };
                } else if (cIdx === 12) {
                    cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    cell.numFmt = tonFmt;
                    cell.font = { name: 'Cambria', family: 1, size: 10, bold: true, color: { argb: 'FF0F172A' } };
                } else if (cIdx === 14) {
                    cell.alignment = { horizontal: 'left', vertical: 'middle' };
                    cell.font = { name: 'Cambria', family: 1, size: 9, italic: true, color: { argb: 'FFB45309' } };
                } else {
                    cell.alignment = { horizontal: 'left', vertical: 'middle' };
                }
            });

            rIdx++;
        }

        // Summary / Total row
        const totalRow = sheet.getRow(rIdx);
        totalRow.height = 22;
        sheet.mergeCells(`A${rIdx}:L${rIdx}`);
        const totalLabelCell = totalRow.getCell(1);
        totalLabelCell.value = 'TỔNG CỘNG';
        totalLabelCell.font = { name: 'Cambria', family: 1, size: 10, bold: true, color: { argb: 'FF1E293B' } };
        totalLabelCell.alignment = { horizontal: 'center', vertical: 'middle' };
        totalLabelCell.fill = totalFill as any;
        totalLabelCell.border = doubleBottomBorder as any;

        for (let col = 1; col <= 12; col++) {
            const cell = totalRow.getCell(col);
            cell.fill = totalFill as any;
            cell.border = doubleBottomBorder as any;
        }

        const totalWeightCell = totalRow.getCell(13);
        if (tickets.length > 0) {
            totalWeightCell.value = { formula: `SUM(M5:M${rIdx - 1})` };
        } else {
            totalWeightCell.value = 0;
        }
        totalWeightCell.font = { name: 'Cambria', family: 1, size: 11, bold: true, color: { argb: 'FF1E293B' } };
        totalWeightCell.alignment = { horizontal: 'right', vertical: 'middle' };
        totalWeightCell.numFmt = tonFmt;
        totalWeightCell.fill = totalFill as any;
        totalWeightCell.border = doubleBottomBorder as any;

        for (let col = 14; col <= 15; col++) {
            const cell = totalRow.getCell(col);
            cell.value = '';
            cell.fill = totalFill as any;
            cell.border = doubleBottomBorder as any;
        }

        // Column widths
        sheet.getColumn(1).width = 7;   // STT
        sheet.getColumn(2).width = 14;  // Mã phiếu
        sheet.getColumn(3).width = 15;  // Biển số xe
        sheet.getColumn(4).width = 18;  // Nhà xe chuẩn
        sheet.getColumn(5).width = 18;  // Nhà xe gốc
        sheet.getColumn(6).width = 22;  // Nơi xuất chuẩn
        sheet.getColumn(7).width = 22;  // Nơi xuất gốc
        sheet.getColumn(8).width = 14;  // Khu vực
        sheet.getColumn(9).width = 14;  // Luồng
        sheet.getColumn(10).width = 13; // Kho cảng
        sheet.getColumn(11).width = 14; // Ngày cân
        sheet.getColumn(12).width = 13; // Giờ cân ra
        sheet.getColumn(13).width = 18; // Lượng hàng (tấn)
        sheet.getColumn(14).width = 22; // Khách hàng
        sheet.getColumn(15).width = 34; // Tình trạng

        const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
        const filename = `DANH_SACH_CHUYEN_KHUYET_THONG_TIN_${timestamp}.xlsx`;

        const buffer = await workbook.xlsx.writeBuffer();
        return { buffer: buffer as ArrayBuffer, filename };
    },

    populateImportWorksheet(
        sheet: any,
        warehouseId: WarehouseId,
        customerName: string,
        tickets: WarehouseInventoryTicket[],
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const greenHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { theme: 9, tint: 0.3999755851924192 },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_4', 'import')
        );
        const colCount = activeCols.length;
        const lastDataRow = Math.max(7, tickets.length + 6);
        const layout = buildColumnLayout(activeCols, 7, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const facCol = layout.colLetters.factoryWeight;
        const bannerEndLetter = colIndexToLetter(Math.min(Math.max(1, colCount), 12));

        sheet.mergeCells(`A1:${bannerEndLetter}1`);
        sheet.getCell('A1').value = 'BÁO CÁO CHI TIẾT CÂN NHẬP KHO';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(1).height = 20;

        sheet.mergeCells(`A2:${bannerEndLetter}2`);
        sheet.getCell('A2').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true, color: { theme: 1 } };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(2).height = 20;

        sheet.getRow(3).height = 20;
        sheet.getCell('A3').value = 'Kho (Warehouse):            ';
        sheet.getCell('A3').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A3').alignment = { vertical: 'middle' };
        sheet.mergeCells('C3:D3');
        sheet.getCell('C3').value = `NGUYÊN NGỌC ${warehouseId}`;
        sheet.getCell('C3').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C3').alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };

        sheet.getRow(4).height = 20;
        sheet.getCell('A4').value = 'Hàng hóa (Cargo):';
        sheet.getCell('A4').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A4').alignment = { vertical: 'middle' };
        sheet.mergeCells('C4:D4');
        sheet.getCell('C4').value = 'VIÊN GỖ NÉN';
        sheet.getCell('C4').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C4').alignment = { horizontal: 'left', vertical: 'middle' };

        sheet.getRow(5).height = 20;
        sheet.getCell('A5').value = 'Khách hàng ( Customer): ';
        sheet.getCell('A5').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A5').alignment = { vertical: 'middle' };
        sheet.mergeCells('C5:D5');
        sheet.getCell('C5').value = customerName || '';
        sheet.getCell('C5').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C5').alignment = { horizontal: 'left', vertical: 'middle' };

        const hRow = sheet.getRow(6);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = col.key === 'carrierName'
                ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' }, bgColor: { indexed: 64 } }
                : greenHeaderFill;
            cell.border = thinBorder;
        });
        hRow.height = 39.6;

        tickets.forEach((t, idx) => {
            const rNum = idx + 7;
            const row = sheet.getRow(rNum);
            row.height = 20;
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);
            const hasFactory = t.factoryWeight != null && t.factoryWeight > 0;
            const factoryKg = hasFactory ? Math.round(Number(t.factoryWeight) * 1000) : 0;

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'mm-dd-yy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'factoryWeight':
                        if (hasFactory) {
                            cell.value = factoryKg;
                            cell.numFmt = kgFmt;
                            cell.alignment = { vertical: 'middle' };
                        }
                        break;
                    case 'weightDiff':
                        if (hasFactory) {
                            cell.value = (netCol && facCol)
                                ? { formula: `${netCol}${rNum}-${facCol}${rNum}`, result: netKg - factoryKg }
                                : (netKg - factoryKg);
                            cell.numFmt = kgFmt;
                            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        }
                        break;
                    case 'sourceOrRemark':
                        cell.value = t.sourceOrRemark || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'rawNote':
                        cell.value = sanitizeNoteWithoutFactoryWeight(t.rawNote, t.factoryWeight);
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'carrierName':
                        cell.value = t.carrierName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = tickets.length + 7;
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 20;

        const totalNetKg = tickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);
        const totalFactoryKg = tickets.reduce((s, t) => s + (t.factoryWeight != null && t.factoryWeight > 0 ? Math.round(Number(t.factoryWeight) * 1000) : 0), 0);

        const sumKeys = new Set(['netWeight', 'factoryWeight']);
        const firstSumIdx = activeCols.findIndex(c => sumKeys.has(c.key)) + 1;
        if (firstSumIdx > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(firstSumIdx - 1)}${totalRowNum}`);
            totalRow.getCell(1).value = 'Tổng cộng (Total)';
        } else if (firstSumIdx === 0) {
            totalRow.getCell(1).value = 'Tổng cộng (Total)';
        } else {
            const labelColIdx = activeCols.findIndex(c => !sumKeys.has(c.key)) + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'Tổng cộng (Total)';
        }

        if (layout.colIndices.netWeight && netCol) {
            totalRow.getCell(layout.colIndices.netWeight).value = {
                formula: `SUBTOTAL(9,${netCol}7:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }
        if (layout.colIndices.factoryWeight && facCol) {
            totalRow.getCell(layout.colIndices.factoryWeight).value = {
                formula: `SUBTOTAL(9,${facCol}7:${facCol}${lastDataRow})`,
                result: totalFactoryKg
            };
        }

        activeCols.forEach((col, i) => {
            const cell = totalRow.getCell(i + 1);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.border = thinBorder;
            if (col.key !== 'carrierName') {
                cell.fill = greenHeaderFill;
                cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            }
            if (col.key === 'netWeight' || col.key === 'factoryWeight' || col.key === 'weightDiff') {
                cell.numFmt = kgFmt;
            }
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
        return layout;
    },

    populateExportWorksheet(
        sheet: any,
        warehouseId: WarehouseId,
        customerName: string,
        tickets: WarehouseInventoryTicket[],
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const exportHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { theme: 9, tint: 0.5999938962981048 },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_4', 'export')
        );
        const colCount = activeCols.length;
        const lastDataRow = Math.max(8, tickets.length + 7);
        const layout = buildColumnLayout(activeCols, 8, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const lastColLetter = colIndexToLetter(Math.max(1, colCount));

        sheet.mergeCells(`A1:${lastColLetter}1`);
        sheet.getCell('A1').value = 'BÁO CÁO CHI TIẾT CÂN XUẤT KHO';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(1).height = 20;

        sheet.mergeCells(`A2:${lastColLetter}2`);
        sheet.getCell('A2').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true, color: { theme: 1 } };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(2).height = 20;

        sheet.getRow(3).height = 20;
        sheet.mergeCells('A3:B3');
        sheet.getCell('A3').value = 'Nguồn gốc (Origin):            ';
        sheet.getCell('A3').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A3').alignment = { vertical: 'middle' };
        sheet.mergeCells('C3:D3');
        sheet.getCell('C3').value = warehouseId;
        sheet.getCell('C3').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C3').alignment = { vertical: 'middle' };

        sheet.getRow(4).height = 20;
        sheet.mergeCells('A4:B4');
        sheet.getCell('A4').value = 'Hàng hóa (Cargo):';
        sheet.getCell('A4').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A4').alignment = { vertical: 'middle' };
        sheet.getCell('C4').value = 'VIÊN GỖ NÉN';
        sheet.getCell('C4').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C4').alignment = { vertical: 'middle' };
        const unitCellCol = colIndexToLetter(Math.min(12, Math.max(4, colCount)));
        sheet.getCell(`${unitCellCol}4`).value = 'ĐVT : kg';
        sheet.getCell(`${unitCellCol}4`).font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell(`${unitCellCol}4`).alignment = { vertical: 'middle', wrapText: true };

        sheet.getRow(5).height = 20;
        sheet.getCell('A5').value = 'Khách hàng ( Customer):';
        sheet.getCell('A5').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A5').alignment = { vertical: 'middle' };
        sheet.getCell('C5').value = customerName || '';
        sheet.getCell('C5').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C5').alignment = { vertical: 'middle' };

        const totalNetKg = tickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);
        sheet.getRow(6).height = 20;
        if (netCol) {
            sheet.getCell(`${netCol}6`).value = { formula: `SUBTOTAL(9,${netCol}8:${netCol}${lastDataRow})`, result: totalNetKg };
            sheet.getCell(`${netCol}6`).font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
            sheet.getCell(`${netCol}6`).alignment = { vertical: 'middle' };
            sheet.getCell(`${netCol}6`).numFmt = kgFmt;
        }

        const hRow = sheet.getRow(7);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = exportHeaderFill;
            cell.border = thinBorder;
        });
        hRow.height = 52.2;

        tickets.forEach((t, idx) => {
            const rNum = idx + 8;
            const row = sheet.getRow(rNum);
            row.height = 20;
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'mm-dd-yy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'flowDirection':
                        cell.value = 'Xuất';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'warehouse':
                        cell.value = t.sourceOrRemark || warehouseId;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'bargeInfo':
                        cell.value = t.bargeInfo || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vesselName':
                        cell.value = t.vesselName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'rawNote':
                        cell.value = t.rawNote || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = tickets.length + 8;
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 20;
        const netIdx = layout.colIndices.netWeight || 0;
        const mergeEnd = netIdx > 1 ? netIdx - 1 : 0;
        if (mergeEnd > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(mergeEnd)}${totalRowNum}`);
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else if (netIdx !== 1) {
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else {
            const labelColIdx = activeCols.findIndex(c => c.key !== 'netWeight') + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'TỔNG CỘNG';
        }
        if (netIdx > 0 && netCol) {
            totalRow.getCell(netIdx).value = {
                formula: `SUBTOTAL(9,${netCol}8:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }
        activeCols.forEach((col, i) => {
            const c = i + 1;
            const cell = totalRow.getCell(c);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.fill = exportHeaderFill;
            cell.alignment = { horizontal: mergeEnd > 0 && c <= mergeEnd ? 'center' : undefined, vertical: 'middle' };
            cell.border = thinBorder;
            if (col.key === 'netWeight') cell.numFmt = kgFmt;
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
        return layout;
    },

    populateDirectWorksheet(
        sheet: any,
        tickets: WarehouseInventoryTicket[],
        customerName?: string,
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const totalGrayFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { theme: 0, tint: -0.1499984740745262 },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_4', 'direct')
        );
        const colCount = activeCols.length;
        const lastDataRow = Math.max(8, tickets.length + 7);
        const layout = buildColumnLayout(activeCols, 8, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const facCol = layout.colLetters.factoryWeight;
        const lastColLetter = colIndexToLetter(Math.max(1, colCount));

        sheet.mergeCells(`A1:${lastColLetter}1`);
        sheet.getCell('A1').value = 'BÁO CÁO CHI TIẾT CÂN XE ĐI THẲNG';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 12, bold: true };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(1).height = 20;

        sheet.mergeCells(`A2:${lastColLetter}2`);
        sheet.getCell('A2').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(2).height = 20;

        sheet.getRow(4).height = 20;
        sheet.getCell('A4').value = 'Hàng hóa (Cargo):';
        sheet.getCell('A4').font = { name: 'Cambria', family: 1, size: 12, bold: true };
        sheet.getCell('A4').alignment = { horizontal: 'left', vertical: 'middle' };
        sheet.getCell('C4').value = 'Viên Nén Gỗ (FSC Mix 1%)';
        sheet.getCell('C4').font = { name: 'Cambria', family: 1, size: 12 };
        sheet.getCell('C4').alignment = { horizontal: 'left', vertical: 'middle' };

        sheet.getRow(5).height = 20;
        sheet.getCell('A5').value = 'Khách hàng (Customer):';
        sheet.getCell('A5').font = { name: 'Cambria', family: 1, size: 12, bold: true };
        sheet.getCell('A5').alignment = { horizontal: 'left', vertical: 'middle' };
        sheet.getCell('C5').value = customerName || tickets[0]?.customerName || '';
        sheet.getCell('C5').font = { name: 'Cambria', family: 1, size: 12 };
        sheet.getCell('C5').alignment = { horizontal: 'left', vertical: 'middle' };

        const hRow = sheet.getRow(7);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' }, bgColor: { indexed: 64 } };
            cell.border = thinBorder;
        });
        hRow.height = 30;

        tickets.forEach((t, idx) => {
            const rNum = idx + 8;
            const row = sheet.getRow(rNum);
            row.height = 20;
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);
            const hasFactory = t.factoryWeight != null && t.factoryWeight > 0;
            const factoryKg = hasFactory ? Math.round(Number(t.factoryWeight) * 1000) : 0;

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'mm-dd-yy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'factoryWeight':
                        if (hasFactory) {
                            cell.value = factoryKg;
                            cell.numFmt = kgFmt;
                            cell.alignment = { vertical: 'middle' };
                        }
                        break;
                    case 'weightDiff':
                        if (hasFactory) {
                            cell.value = (netCol && facCol)
                                ? { formula: `${netCol}${rNum}-${facCol}${rNum}`, result: netKg - factoryKg }
                                : (netKg - factoryKg);
                            cell.numFmt = kgFmt;
                            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        }
                        break;
                    case 'bargeInfo':
                        cell.value = t.bargeInfo || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'sourceOrRemark':
                        cell.value = t.sourceOrRemark || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vesselName':
                        cell.value = t.vesselName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'carrierName':
                        cell.value = t.carrierName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12 };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = tickets.length + 8;
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 20;
        const totalNetKg = tickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);
        const netIdx = layout.colIndices.netWeight || 0;
        const mergeEnd = netIdx > 1 ? Math.min(4, netIdx - 1) : 0;
        if (mergeEnd > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(mergeEnd)}${totalRowNum}`);
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else if (netIdx !== 1) {
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else {
            const labelColIdx = activeCols.findIndex(c => c.key !== 'netWeight') + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'TỔNG CỘNG';
        }
        if (netIdx > 0 && netCol) {
            totalRow.getCell(netIdx).value = {
                formula: `SUBTOTAL(9,${netCol}8:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }
        activeCols.forEach((col, i) => {
            const c = i + 1;
            const cell = totalRow.getCell(c);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true };
            cell.fill = totalGrayFill;
            cell.alignment = { horizontal: mergeEnd > 0 && c <= mergeEnd ? 'center' : undefined, vertical: 'middle' };
            cell.border = thinBorder;
            if (col.key === 'grossWeight' || col.key === 'tareWeight' || col.key === 'netWeight' || col.key === 'factoryWeight') {
                cell.numFmt = kgFmt;
            }
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
        return layout;
    },

    populatePortDustWorksheet(
        sheet: any,
        tickets: WarehouseInventoryTicket[],
        customerName?: string,
        warehouseId?: string,
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const headerFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { theme: 9, tint: 0.7999816888943144 },
            bgColor: { indexed: 64 }
        };
        const totalFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { theme: 9, tint: 0.5999938962981048 },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_4', 'portDust')
        );
        const colCount = activeCols.length;
        const sortedTickets = [...tickets].sort(compareTicketsOrder);
        const lastDataRow = Math.max(8, sortedTickets.length + 7);
        const layout = buildColumnLayout(activeCols, 8, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const lastColLetter = colIndexToLetter(Math.max(1, colCount));

        sheet.mergeCells(`A1:${lastColLetter}1`);
        sheet.getCell('A1').value = 'BÁO CÁO CHI TIẾT CÂN XUẤT KHO';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A1').alignment = { horizontal: 'center', wrapText: true };

        sheet.mergeCells(`A2:${lastColLetter}2`);
        sheet.getCell('A2').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true, color: { theme: 1 } };
        sheet.getCell('A2').alignment = { horizontal: 'center', wrapText: true };

        sheet.mergeCells('A3:B3');
        sheet.getCell('A3').value = 'Nguồn gốc (Origin):            ';
        sheet.getCell('A3').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A3').alignment = { vertical: 'middle' };
        sheet.mergeCells('C3:D3');
        sheet.getCell('C3').value = warehouseId || 'KHO 4';
        sheet.getCell('C3').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C3').alignment = { vertical: 'middle' };

        sheet.mergeCells('A4:B4');
        sheet.getCell('A4').value = 'Hàng hóa (Cargo):';
        sheet.getCell('A4').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A4').alignment = { vertical: 'middle' };
        sheet.getCell('C4').value = 'VIÊN GỖ NÉN';
        sheet.getCell('C4').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C4').alignment = { vertical: 'middle' };
        const unitCellCol = colIndexToLetter(Math.min(12, Math.max(4, colCount)));
        sheet.getCell(`${unitCellCol}4`).value = 'ĐVT : kg';
        sheet.getCell(`${unitCellCol}4`).font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell(`${unitCellCol}4`).alignment = { vertical: 'middle', wrapText: true };

        sheet.getCell('A5').value = 'Khách hàng ( Customer):';
        sheet.getCell('A5').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A5').alignment = { vertical: 'middle' };
        sheet.getCell('C5').value = customerName || tickets[0]?.customerName || 'EASTWOOD';
        sheet.getCell('C5').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C5').alignment = { vertical: 'middle' };

        // Row 6: blank separator row

        const hRow = sheet.getRow(7);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = headerFill;
            cell.border = thinBorder;
        });
        hRow.height = 52.2;

        sortedTickets.forEach((t, idx) => {
            const rNum = idx + 8;
            const row = sheet.getRow(rNum);
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { vertical: 'middle', wrapText: true };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'mm-dd-yy';
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu || '';
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate || '';
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        break;
                    case 'flowDirection':
                        cell.value = 'xuất';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'warehouse':
                        cell.value = 'CẦU CẢNG';
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        break;
                    case 'bargeInfo':
                        cell.value = t.bargeInfo || t.sourceOrRemark || 'BỤI CẢNG';
                        break;
                    case 'rawNote':
                        cell.value = t.rawNote || 'HÀNG BỤI';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || 'Bụi cầu cảng';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = sortedTickets.length + 8;
        const totalNetKg = sortedTickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);
        const totalRow = sheet.getRow(totalRowNum);
        const netIdx = layout.colIndices.netWeight || 0;
        const mergeEnd = netIdx > 1 ? Math.min(4, netIdx - 1) : 0;
        if (mergeEnd > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(mergeEnd)}${totalRowNum}`);
            totalRow.getCell(1).value = 'TỔNG';
        } else if (netIdx !== 1) {
            totalRow.getCell(1).value = 'TỔNG';
        } else {
            const labelColIdx = activeCols.findIndex(c => c.key !== 'netWeight') + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'TỔNG';
        }
        if (netIdx > 0 && netCol) {
            totalRow.getCell(netIdx).value = {
                formula: `SUM(${netCol}8:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }

        activeCols.forEach((col, i) => {
            const c = i + 1;
            const cell = totalRow.getCell(c);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.fill = totalFill;
            cell.border = thinBorder;
            if (mergeEnd > 0 && c <= mergeEnd) {
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
            }
            if (col.key === 'grossWeight' || col.key === 'tareWeight' || col.key === 'netWeight') {
                cell.numFmt = kgFmt;
            }
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));

        sheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 7, zoomScale: 70 }];
        sheet.autoFilter = `A7:${lastColLetter}${lastDataRow}`;
        sheet.pageSetup = {
            paperSize: 9,
            orientation: 'portrait',
            margins: { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 }
        };
        return layout;
    },

    populateSingleFinalWorksheet(
        sheet: any,
        warehouseId: WarehouseId,
        customerName: string,
        importSheetName: string,
        exportSheetName: string,
        directSheetName: string,
        openingStock: number,
        rows: WarehouseFinalRow[],
        initialDate?: string,
        columnConfig?: ReportColumnItem[],
        sourceLayouts?: {
            importLayout?: SheetColumnLayout;
            exportLayout?: SheetColumnLayout;
            directLayout?: SheetColumnLayout;
        }
    ) {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const greenHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { theme: 9, tint: 0.3999755851924192 },
            bgColor: { indexed: 64 }
        };

        const defaultCustomerKey: ReportCustomerKey = isEastwoodCustomer(customerName) ? 'KHO_4' : 'KHO_4_BK';
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta(defaultCustomerKey, 'final')
        );
        const lastColIdx = activeCols.length;
        const lastColLetter = colIndexToLetter(Math.max(1, lastColIdx));
        const layout = buildColumnLayout(activeCols, 8, Math.max(8, rows.length + 7));

        const lDate = layout.colLetters.reportDate;
        const lImp = layout.colLetters.importWeight;
        const lExp = layout.colLetters.exportWeight;
        const lStock = layout.colLetters.closingStock;
        const lDir = layout.colLetters.directWeight;

        const impDateCol = sourceLayouts?.importLayout ? sourceLayouts.importLayout.colLetters.reportDate : 'B';
        const impNetCol = sourceLayouts?.importLayout ? sourceLayouts.importLayout.colLetters.netWeight : 'G';
        const expDateCol = sourceLayouts?.exportLayout ? sourceLayouts.exportLayout.colLetters.reportDate : 'B';
        const expNetCol = sourceLayouts?.exportLayout ? sourceLayouts.exportLayout.colLetters.netWeight : 'G';
        const dirDateCol = sourceLayouts?.directLayout ? sourceLayouts.directLayout.colLetters.reportDate : 'B';
        const dirNetCol = sourceLayouts?.directLayout ? sourceLayouts.directLayout.colLetters.netWeight : 'G';

        sheet.mergeCells(`A1:${lastColLetter}1`);
        sheet.getCell('A1').value = 'BÁO CÁO NHẬP- XUẤT KHO';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 14, bold: true, color: { theme: 1 } };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(1).height = 20;

        sheet.mergeCells(`A2:${lastColLetter}2`);
        sheet.getCell('A2').value = 'DAILY IMPORTED - EXPORTED  REPORT';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 14, italic: true, color: { theme: 1 } };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(2).height = 20;

        sheet.getRow(3).height = 20;
        sheet.getCell('A3').value = 'Warehouse:';
        sheet.getCell('A3').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A3').alignment = { vertical: 'middle' };
        sheet.getCell('B3').value = `Nguyên Ngọc ${warehouseId}`;
        sheet.getCell('B3').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('B3').alignment = { vertical: 'middle' };

        sheet.getRow(4).height = 20;
        sheet.getCell('A4').value = 'Customer:';
        sheet.getCell('A4').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A4').alignment = { vertical: 'middle', wrapText: true };
        sheet.getCell('B4').value = customerName || '';
        sheet.getCell('B4').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('B4').alignment = { vertical: 'middle' };

        sheet.getRow(5).height = 20;
        sheet.getCell('A5').value = 'Cargo:';
        sheet.getCell('A5').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A5').alignment = { vertical: 'middle', wrapText: true };
        sheet.getCell('B5').value = 'Viên Nén Gỗ';
        sheet.getCell('B5').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('B5').alignment = { vertical: 'middle' };

        const hRow = sheet.getRow(7);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = greenHeaderFill;
            cell.border = thinBorder;
        });
        hRow.height = 30;

        const hasSeparateOpeningRow = openingStock !== 0 && (!initialDate || initialDate !== rows[0]?.reportDate);
        let dataStartRow = 8;

        if (hasSeparateOpeningRow) {
            const initRow = sheet.getRow(8);
            initRow.height = 22.2;
            const openKg = Math.round(openingStock * 1000);
            activeCols.forEach((col, i) => {
                const cell = initRow.getCell(i + 1);
                if (col.key === 'reportDate') {
                    if (initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate)) {
                        const dtParts = initialDate.split('-').map(Number);
                        cell.value = new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1));
                        cell.numFmt = 'dd/mm/yyyy ';
                    } else {
                        cell.value = 'Tồn đầu';
                    }
                    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                } else if (col.key === 'importWeight') {
                    cell.value = openKg;
                    cell.numFmt = kgFmt;
                    cell.alignment = { vertical: 'middle' };
                } else if (col.key === 'closingStock') {
                    cell.value = openKg;
                    cell.numFmt = '#,##0';
                    cell.alignment = { vertical: 'middle', wrapText: true };
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
            dataStartRow = 9;
        }

        rows.forEach((r, idx) => {
            const rNum = idx + dataStartRow;
            const row = sheet.getRow(rNum);
            row.height = 22.2;
            const dtParts = (r.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : r.reportDate;

            const isEmbeddedOpeningRow = idx === 0 && !hasSeparateOpeningRow && openingStock !== 0 && initialDate === r.reportDate;
            const impKg = Math.round((r.importTons + (isEmbeddedOpeningRow ? openingStock : 0)) * 1000);
            const expKg = Math.round(r.exportTons * 1000);
            const remKg = Math.round(r.remainingStockTons * 1000);
            const dirKg = Math.round(r.directTons * 1000);

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'dd/mm/yyyy ';
                        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        break;
                    case 'importWeight':
                        if (isEmbeddedOpeningRow && r.importTons === 0) {
                            cell.value = impKg;
                        } else if (lDate && impDateCol && impNetCol) {
                            cell.value = {
                                formula: `SUMIFS('${importSheetName}'!$${impNetCol}$6:$${impNetCol}$50000,'${importSheetName}'!$${impDateCol}$6:$${impDateCol}$50000,${lDate}${rNum})`,
                                result: impKg
                            };
                        } else {
                            cell.value = impKg;
                        }
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'exportWeight':
                        if (lDate && expDateCol && expNetCol) {
                            cell.value = {
                                formula: `SUMIFS('${exportSheetName}'!$${expNetCol}$8:$${expNetCol}$50000,'${exportSheetName}'!$${expDateCol}$8:$${expDateCol}$50000,${lDate}${rNum})`,
                                result: expKg
                            };
                        } else {
                            cell.value = expKg;
                        }
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'closingStock':
                        if (lImp && lExp && lStock) {
                            cell.value = {
                                formula: rNum === 8 ? `${lImp}8-${lExp}8` : `${lStock}${rNum - 1}+${lImp}${rNum}-${lExp}${rNum}`,
                                result: remKg
                            };
                        } else {
                            cell.value = remKg;
                        }
                        cell.numFmt = '#,##0';
                        cell.alignment = { vertical: 'middle', wrapText: true };
                        break;
                    case 'directWeight':
                        if (lDate && dirDateCol && dirNetCol) {
                            cell.value = {
                                formula: `SUMIF('${directSheetName}'!${dirDateCol}:${dirDateCol},${lDate}${rNum},'${directSheetName}'!${dirNetCol}:${dirNetCol})`,
                                result: dirKg
                            };
                        } else {
                            cell.value = dirKg;
                        }
                        cell.numFmt = '#,##0';
                        cell.alignment = { vertical: 'middle', wrapText: true };
                        break;
                    case 'remark':
                        cell.value = r.remark || '';
                        cell.alignment = { vertical: 'middle', wrapText: true };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = rows.length + dataStartRow;
        const lastDataRow = Math.max(8, totalRowNum - 1);
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 27;

        const totalImpKg = Math.round((rows.reduce((s, x) => s + x.importTons, 0) + (openingStock > 0 ? openingStock : 0)) * 1000);
        const totalExpKg = Math.round(rows.reduce((s, x) => s + x.exportTons, 0) * 1000);
        const totalDirKg = Math.round(rows.reduce((s, x) => s + x.directTons, 0) * 1000);
        const closingKg = Math.round((rows.length > 0 ? rows[rows.length - 1]!.remainingStockTons : openingStock) * 1000);

        activeCols.forEach((col, i) => {
            const cell = totalRow.getCell(i + 1);
            switch (col.key) {
                case 'reportDate':
                    cell.value = 'Tổng cộng (Total)';
                    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                    break;
                case 'importWeight':
                    cell.value = lImp ? { formula: `SUM(${lImp}8:${lImp}${lastDataRow})`, result: totalImpKg } : totalImpKg;
                    cell.alignment = { vertical: 'middle' };
                    cell.numFmt = kgFmt;
                    break;
                case 'exportWeight':
                    cell.value = lExp ? { formula: `SUM(${lExp}8:${lExp}${lastDataRow})`, result: totalExpKg } : totalExpKg;
                    cell.alignment = { vertical: 'middle' };
                    cell.numFmt = kgFmt;
                    break;
                case 'closingStock':
                    cell.value = lStock ? { formula: `${lStock}${lastDataRow}`, result: closingKg } : closingKg;
                    cell.alignment = { vertical: 'middle', wrapText: true };
                    cell.numFmt = '#,##0';
                    break;
                case 'directWeight':
                    cell.value = lDir ? { formula: `SUM(${lDir}8:${lDir}${lastDataRow})`, result: totalDirKg } : totalDirKg;
                    cell.alignment = { vertical: 'middle', wrapText: true };
                    cell.numFmt = '#,##0';
                    break;
            }
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.border = thinBorder;
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
    },

    populateCombined123FinalWorksheet(
        sheet: any,
        blocks: Array<{
            whId: WarehouseId;
            customer: string;
            importSheet: string;
            exportSheet: string;
            startCol: number;
            openingStock: number;
            rows: WarehouseFinalRow[];
        }>,
        columnConfig?: ReportColumnItem[],
        sourceLayouts?: {
            importLayout?: SheetColumnLayout;
            exportLayout?: SheetColumnLayout;
        }
    ) {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const numFmt = '#,##0';

        const defaultCols = getDefaultReportColumnsMeta('KHO_123', 'final');
        const activeCols = resolveActiveColumns(columnConfig, defaultCols);
        const blockColCount = activeCols.length;
        const isDefaultBlockLayout =
            blockColCount === 5 &&
            activeCols.every((c, i) => c.key === defaultCols[i]?.key);

        const impDateCol = sourceLayouts?.importLayout ? sourceLayouts.importLayout.colLetters.reportDate : 'B';
        const impNetCol = sourceLayouts?.importLayout ? sourceLayouts.importLayout.colLetters.netWeight : 'G';
        const expDateCol = sourceLayouts?.exportLayout ? sourceLayouts.exportLayout.colLetters.reportDate : 'B';
        const expNetCol = sourceLayouts?.exportLayout ? sourceLayouts.exportLayout.colLetters.netWeight : 'G';

        const headerFills: Record<WarehouseId, any> = {
            'KHO 1': { type: 'pattern', pattern: 'solid', fgColor: { theme: 4, tint: 0.5999938962981048 }, bgColor: { indexed: 64 } }, // #b4c6e7
            'KHO 2': { type: 'pattern', pattern: 'solid', fgColor: { theme: 9, tint: 0.3999755851924192 }, bgColor: { indexed: 64 } }, // #c6e0b4
            'KHO 3': { type: 'pattern', pattern: 'solid', fgColor: { theme: 8, tint: 0.5999938962981048 }, bgColor: { indexed: 64 } }, // #bdd7ee
            'KHO 4': { type: 'pattern', pattern: 'solid', fgColor: { theme: 9, tint: 0.3999755851924192 }, bgColor: { indexed: 64 } }
        };

        // Row heights matching template
        sheet.getRow(2).height = 22.8;
        sheet.getRow(3).height = 17.55;
        sheet.getRow(5).height = 15;
        sheet.getRow(6).height = 15;
        sheet.getRow(7).height = 15;
        sheet.getRow(9).height = 27.6;

        blocks.forEach((b, blockIdx) => {
            const startCol = isDefaultBlockLayout ? b.startCol : (1 + blockIdx * (blockColCount + 1));
            const endCol = startCol + blockColCount - 1;
            const lStart = colIndexToLetter(startCol);
            const lEnd = colIndexToLetter(endCol);

            const colIdxByKey: Partial<Record<string, number>> = {};
            const colLetterByKey: Partial<Record<string, string>> = {};
            activeCols.forEach((col, i) => {
                const absCol = startCol + i;
                colIdxByKey[col.key] = absCol;
                colLetterByKey[col.key] = colIndexToLetter(absCol);
            });

            const lDate = colLetterByKey.reportDate;
            const lImp = colLetterByKey.importWeight;
            const lExp = colLetterByKey.exportWeight;
            const lStock = colLetterByKey.closingStock;

            // Row 2: Title
            if (endCol > startCol) sheet.mergeCells(`${lStart}2:${lEnd}2`);
            const titleCell = sheet.getRow(2).getCell(startCol);
            titleCell.value = 'BÁO CÁO NHẬP- XUẤT KHO';
            titleCell.font = { name: 'Cambria', family: 1, size: 14, bold: true, color: { theme: 1 } };
            titleCell.alignment = { horizontal: 'center', vertical: 'middle' };

            // Row 3: Subtitle
            if (endCol > startCol) sheet.mergeCells(`${lStart}3:${lEnd}3`);
            const subTitleCell = sheet.getRow(3).getCell(startCol);
            subTitleCell.value = 'DAILY IMPORTED -EXPORTED  REPORT';
            subTitleCell.font = { name: 'Cambria', family: 1, size: 14, italic: true, color: { theme: 1 } };
            subTitleCell.alignment = { horizontal: 'center', vertical: 'middle' };

            const infoValStartCol = Math.min(startCol + 1, endCol);
            const infoValEndCol = Math.min(startCol + 2, endCol);
            const lInfoValStart = colIndexToLetter(infoValStartCol);
            const lInfoValEnd = colIndexToLetter(infoValEndCol);

            // Row 5: Nguồn gốc (Origin)
            sheet.getCell(`${lStart}5`).value = 'Nguồn gốc (Origin): ';
            sheet.getCell(`${lStart}5`).font = { name: 'Cambria', family: 1, size: 11, color: { theme: 1 } };
            sheet.getCell(`${lStart}5`).alignment = { vertical: 'middle' };
            if (blockColCount >= 2) {
                if (infoValEndCol > infoValStartCol) sheet.mergeCells(`${lInfoValStart}5:${lInfoValEnd}5`);
                const whOriginCell = sheet.getCell(`${lInfoValStart}5`);
                whOriginCell.value = `${b.whId} NGUYÊN NGỌC`;
                whOriginCell.font = { name: 'Cambria', family: 1, size: 11, bold: true, color: { theme: 1 } };
                whOriginCell.alignment = { vertical: 'middle' };
            }

            // Row 6: Khách hàng
            sheet.getCell(`${lStart}6`).value = 'Khách hàng';
            sheet.getCell(`${lStart}6`).font = { name: 'Cambria', family: 1, size: 11, color: { theme: 1 } };
            sheet.getCell(`${lStart}6`).alignment = { vertical: 'middle' };
            if (blockColCount >= 2) {
                if (infoValEndCol > infoValStartCol) sheet.mergeCells(`${lInfoValStart}6:${lInfoValEnd}6`);
                const custCell = sheet.getCell(`${lInfoValStart}6`);
                custCell.value = b.customer || 'GỖ BÌNH ĐỊNH';
                custCell.font = { name: 'Cambria', family: 1, size: 11, bold: true, color: { theme: 1 } };
                custCell.alignment = { vertical: 'middle' };
            }

            // Row 7: Loại hàng
            sheet.getCell(`${lStart}7`).value = 'Loại hàng:     ';
            sheet.getCell(`${lStart}7`).font = { name: 'Cambria', family: 1, size: 11, color: { theme: 1 } };
            sheet.getCell(`${lStart}7`).alignment = { vertical: 'middle' };
            if (blockColCount >= 2) {
                if (infoValEndCol > infoValStartCol) sheet.mergeCells(`${lInfoValStart}7:${lInfoValEnd}7`);
                const cargoCell = sheet.getCell(`${lInfoValStart}7`);
                cargoCell.value = 'VIÊN NÉN GỖ';
                cargoCell.font = { name: 'Cambria', family: 1, size: 11, bold: true, color: { theme: 1 } };
                cargoCell.alignment = { vertical: 'middle' };
            }

            // Row 9: Headers
            const whNumber = b.whId.replace('KHO ', '').trim();
            const hRow = sheet.getRow(9);
            const fillPattern = headerFills[b.whId] || headerFills['KHO 1'];
            activeCols.forEach((col, i) => {
                const cell = hRow.getCell(startCol + i);
                if (col.key === 'importWeight' && col.excelHeader === 'NHẬP KHO') {
                    cell.value = `NHẬP KHO ${whNumber}`;
                } else if (col.key === 'exportWeight' && col.excelHeader === 'XUẤT KHO') {
                    cell.value = `XUẤT KHO ${whNumber}`;
                } else {
                    cell.value = col.excelHeader;
                }
                cell.font = { name: 'Cambria', family: 1, size: 11, bold: true, color: { theme: 1 } };
                cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                cell.fill = fillPattern;
                cell.border = thinBorder;
            });

            // Data rows: Row 10 onwards
            b.rows.forEach((r, idx) => {
                const rNum = idx + 10;
                const row = sheet.getRow(rNum);
                row.height = 19.8;
                const dtParts = (r.reportDate || '').split('-').map(Number);
                const excelDate = dtParts.length === 3
                    ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                    : r.reportDate;

                const impKg = Math.round(r.importTons * 1000);
                const expKg = Math.round(r.exportTons * 1000);
                const remKg = Math.round(r.remainingStockTons * 1000);

                activeCols.forEach((col, i) => {
                    const cell = row.getCell(startCol + i);
                    switch (col.key) {
                        case 'reportDate':
                            cell.value = excelDate;
                            cell.numFmt = 'dd/mm/yyyy';
                            cell.alignment = { horizontal: 'center', vertical: 'middle' };
                            break;
                        case 'importWeight':
                            cell.value = (lDate && impDateCol && impNetCol)
                                ? {
                                    formula: `SUMIF('${b.importSheet}'!${impDateCol}:${impDateCol},FINAL!${lDate}${rNum},'${b.importSheet}'!${impNetCol}:${impNetCol})`,
                                    result: impKg
                                }
                                : impKg;
                            cell.numFmt = kgFmt;
                            cell.alignment = { vertical: 'middle' };
                            break;
                        case 'exportWeight':
                            cell.value = (lDate && expDateCol && expNetCol)
                                ? {
                                    formula: `SUMIF('${b.exportSheet}'!${expDateCol}:${expDateCol},FINAL!${lDate}${rNum},'${b.exportSheet}'!${expNetCol}:${expNetCol})`,
                                    result: expKg
                                }
                                : expKg;
                            cell.numFmt = kgFmt;
                            cell.alignment = { vertical: 'middle' };
                            break;
                        case 'closingStock':
                            if (lImp && lExp && lStock) {
                                cell.value = idx === 0
                                    ? { formula: `${lImp}${rNum}-${lExp}${rNum}`, result: remKg }
                                    : { formula: `${lStock}${rNum - 1}+${lImp}${rNum}-${lExp}${rNum}`, result: remKg };
                            } else {
                                cell.value = remKg;
                            }
                            cell.numFmt = numFmt;
                            cell.alignment = { vertical: 'middle' };
                            break;
                        case 'remark':
                            cell.value = r.remark || '';
                            cell.alignment = { vertical: 'middle', wrapText: true };
                            break;
                    }
                    cell.font = { name: 'Cambria', family: 1, size: 11, color: { theme: 1 } };
                    cell.border = thinBorder;
                });
            });

            const lastDataRow = Math.max(10, b.rows.length + 9);
            const blankRowNum = b.rows.length + 10;
            const totalRowNum = b.rows.length + 11;

            // Blank separator row
            if (endCol > startCol) sheet.mergeCells(`${lStart}${blankRowNum}:${lEnd}${blankRowNum}`);
            sheet.getRow(blankRowNum).height = 19.8;
            for (let i = 0; i < blockColCount; i++) {
                sheet.getRow(blankRowNum).getCell(startCol + i).border = thinBorder;
            }

            // Total row
            const totalRow = sheet.getRow(totalRowNum);
            totalRow.height = 19.8;
            const totalImpKg = Math.round(b.rows.reduce((s, x) => s + x.importTons, 0) * 1000);
            const totalExpKg = Math.round(b.rows.reduce((s, x) => s + x.exportTons, 0) * 1000);
            const closingKg = Math.round((b.rows.length > 0 ? b.rows[b.rows.length - 1]!.remainingStockTons : b.openingStock) * 1000);

            activeCols.forEach((col, i) => {
                const cell = totalRow.getCell(startCol + i);
                switch (col.key) {
                    case 'reportDate':
                        cell.value = 'Tổng cộng (Total)';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'importWeight':
                        cell.value = lImp ? { formula: `SUM(${lImp}10:${lImp}${lastDataRow})`, result: totalImpKg } : totalImpKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'exportWeight':
                        cell.value = lExp ? { formula: `SUM(${lExp}10:${lExp}${lastDataRow})`, result: totalExpKg } : totalExpKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'closingStock':
                        cell.value = lStock ? { formula: `${lStock}${lastDataRow}`, result: closingKg } : closingKg;
                        cell.numFmt = numFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 11, bold: true, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        // Exact column widths from template when default layout, dynamic otherwise
        if (isDefaultBlockLayout && blocks.length === 3) {
            sheet.columns = [
                { width: 20.1 }, { width: 18.6 }, { width: 17.6 }, { width: 19.9 }, { width: 14.7 }, { width: 9.1 },
                { width: 21.1 }, { width: 18.1 }, { width: 18.6 }, { width: 18.3 }, { width: 17.9 }, { width: 9.1 },
                { width: 19.0 }, { width: 18.6 }, { width: 16.8 }, { width: 18.0 }, { width: 18.3 }
            ];
        } else {
            const dynamicWidths: Array<{ width: number }> = [];
            blocks.forEach((_, blockIdx) => {
                activeCols.forEach(c => dynamicWidths.push({ width: c.width }));
                if (blockIdx < blocks.length - 1) dynamicWidths.push({ width: 9.1 });
            });
            sheet.columns = dynamicWidths;
        }
    },

    populateGbdImportWorksheet(
        sheet: any,
        warehouseId: WarehouseId,
        _customerName: string,
        tickets: WarehouseInventoryTicket[],
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const greenHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF92D050' },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_123', 'import')
        );
        const colCount = activeCols.length;
        const lastDataRow = Math.max(14, tickets.length + 13);
        const layout = buildColumnLayout(activeCols, 14, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const facCol = layout.colLetters.factoryWeight;
        const diffCol = layout.colLetters.weightDiff;
        const bannerEndLetter = colIndexToLetter(Math.min(Math.max(1, colCount), 13));

        // Title and Info Rows 9..12
        sheet.mergeCells(`A9:${bannerEndLetter}9`);
        sheet.getCell('A9').value = 'BÁO CÁO CHI TIẾT CÂN NHẬP KHO';
        sheet.getCell('A9').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A9').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

        sheet.mergeCells(`A10:${bannerEndLetter}10`);
        sheet.getCell('A10').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A10').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true, color: { theme: 1 } };
        sheet.getCell('A10').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

        sheet.getRow(11).height = 17.7;
        sheet.mergeCells('A11:C11');
        sheet.getCell('A11').value = 'Nguồn gốc (Origin):            ';
        sheet.getCell('A11').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A11').alignment = { vertical: 'middle' };
        sheet.mergeCells('D11:F11');
        sheet.getCell('D11').value = `NGUYÊN NGỌC ${warehouseId}`;
        sheet.getCell('D11').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('D11').alignment = { vertical: 'middle' };

        sheet.getRow(12).height = 19.8;
        sheet.mergeCells('A12:C12');
        sheet.getCell('A12').value = 'Loại hàng (Cargo):';
        sheet.getCell('A12').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A12').alignment = { vertical: 'middle' };
        sheet.mergeCells('D12:F12');
        sheet.getCell('D12').value = 'VIÊN GỖ NÉN';
        sheet.getCell('D12').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('D12').alignment = { vertical: 'middle' };
        const unitColLetter = colIndexToLetter(Math.min(12, Math.max(7, colCount)));
        sheet.getCell(`${unitColLetter}12`).value = 'ĐVT : kg';
        sheet.getCell(`${unitColLetter}12`).font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell(`${unitColLetter}12`).alignment = { vertical: 'middle' };

        const hRow = sheet.getRow(13);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = greenHeaderFill;
            cell.border = thinBorder;
        });
        hRow.height = 48.45;

        const whLabel = `Kho ${warehouseId.replace('KHO ', '').trim()}`;

        tickets.forEach((t, idx) => {
            const rNum = idx + 14;
            const row = sheet.getRow(rNum);
            row.height = 20;
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);
            const hasFactory = t.factoryWeight != null && t.factoryWeight > 0;
            const factoryKg = hasFactory ? Math.round(Number(t.factoryWeight) * 1000) : 0;

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'flowDirection':
                        cell.value = 'Nhập';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'warehouse':
                        cell.value = whLabel;
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'factoryWeight':
                        if (hasFactory) {
                            cell.value = factoryKg;
                            cell.numFmt = kgFmt;
                            cell.alignment = { vertical: 'middle' };
                        }
                        break;
                    case 'weightDiff':
                        if (hasFactory) {
                            cell.value = (netCol && facCol)
                                ? { formula: `${netCol}${rNum}-${facCol}${rNum}`, result: netKg - factoryKg }
                                : (netKg - factoryKg);
                            cell.numFmt = kgFmt;
                            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        }
                        break;
                    case 'sourceOrRemark':
                        cell.value = t.sourceOrRemark || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'originWarehouseName':
                        cell.value = t.originWarehouseName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'originArea':
                        cell.value = t.originArea || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'carrierName':
                        cell.value = t.carrierName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'rawNote':
                        cell.value = sanitizeNoteWithoutFactoryWeight(t.rawNote, t.factoryWeight);
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = tickets.length + 14;
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 20;

        const totalNetKg = tickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);
        const totalFactoryKg = tickets.reduce((s, t) => s + (t.factoryWeight != null && t.factoryWeight > 0 ? Math.round(Number(t.factoryWeight) * 1000) : 0), 0);
        const totalDiffKg = totalFactoryKg > 0 ? totalNetKg - totalFactoryKg : 0;

        const sumKeys = new Set(['netWeight', ...(totalFactoryKg > 0 ? ['factoryWeight', 'weightDiff'] : [])]);
        const firstSumIdx = activeCols.findIndex(c => sumKeys.has(c.key)) + 1;
        const mergeEnd = firstSumIdx > 1 ? firstSumIdx - 1 : 0;
        if (mergeEnd > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(mergeEnd)}${totalRowNum}`);
            totalRow.getCell(1).value = 'Tổng cộng (Total)';
        } else if (firstSumIdx !== 1) {
            totalRow.getCell(1).value = 'Tổng cộng (Total)';
        } else {
            const labelColIdx = activeCols.findIndex(c => !sumKeys.has(c.key)) + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'Tổng cộng (Total)';
        }

        if (layout.colIndices.netWeight && netCol) {
            totalRow.getCell(layout.colIndices.netWeight).value = {
                formula: `SUBTOTAL(9,${netCol}14:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }
        if (totalFactoryKg > 0) {
            if (layout.colIndices.factoryWeight && facCol) {
                totalRow.getCell(layout.colIndices.factoryWeight).value = {
                    formula: `SUBTOTAL(9,${facCol}14:${facCol}${lastDataRow})`,
                    result: totalFactoryKg
                };
            }
            if (layout.colIndices.weightDiff && diffCol) {
                totalRow.getCell(layout.colIndices.weightDiff).value = {
                    formula: `SUBTOTAL(9,${diffCol}14:${diffCol}${lastDataRow})`,
                    result: totalDiffKg
                };
            }
        }

        activeCols.forEach((col, i) => {
            const c = i + 1;
            const cell = totalRow.getCell(c);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.fill = greenHeaderFill;
            cell.alignment = { horizontal: mergeEnd > 0 && c <= mergeEnd ? 'center' : undefined, vertical: 'middle' };
            cell.border = thinBorder;
            if (col.key === 'netWeight' || col.key === 'factoryWeight' || col.key === 'weightDiff') {
                cell.numFmt = kgFmt;
            }
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
        return layout;
    },

    populateGbdExportWorksheet(
        sheet: any,
        warehouseId: WarehouseId,
        _customerName: string,
        tickets: WarehouseInventoryTicket[],
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const greenHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF92D050' },
            bgColor: { indexed: 64 }
        };
        const grayTotalFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFD9D9D9' },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_123', 'export')
        );
        const colCount = activeCols.length;
        const lastDataRow = Math.max(8, tickets.length + 7);
        const layout = buildColumnLayout(activeCols, 8, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const bannerEndLetter = colIndexToLetter(Math.min(Math.max(1, colCount), 13));

        sheet.mergeCells(`A1:${bannerEndLetter}1`);
        sheet.getCell('A1').value = 'BÁO CÁO CHI TIẾT CÂN XUẤT KHO';
        sheet.getCell('A1').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(1).height = 21.45;

        sheet.mergeCells(`A2:${bannerEndLetter}2`);
        sheet.getCell('A2').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A2').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true, color: { theme: 1 } };
        sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(2).height = 17.7;

        sheet.getRow(4).height = 17.7;
        sheet.mergeCells('A4:B4');
        sheet.getCell('A4').value = 'Nguồn gốc (Origin):            ';
        sheet.getCell('A4').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A4').alignment = { vertical: 'middle' };
        sheet.mergeCells('C4:D4');
        sheet.getCell('C4').value = `NGUYÊN NGỌC ${warehouseId}`;
        sheet.getCell('C4').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C4').alignment = { vertical: 'middle' };

        sheet.getRow(5).height = 17.7;
        sheet.mergeCells('A5:B5');
        sheet.getCell('A5').value = 'Hàng hóa (Cargo):';
        sheet.getCell('A5').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A5').alignment = { vertical: 'middle' };
        sheet.mergeCells('C5:D5');
        sheet.getCell('C5').value = 'VIÊN GỖ NÉN';
        sheet.getCell('C5').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C5').alignment = { vertical: 'middle' };
        const unitColLetter = colIndexToLetter(Math.min(12, Math.max(5, colCount)));
        sheet.getCell(`${unitColLetter}5`).value = 'ĐVT : kg';
        sheet.getCell(`${unitColLetter}5`).font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell(`${unitColLetter}5`).alignment = { vertical: 'middle' };

        const hRow = sheet.getRow(7);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = greenHeaderFill;
            cell.border = thinBorder;
        });
        hRow.height = 45;

        const whLabel = `Kho ${warehouseId.replace('KHO ', '').trim()}`;

        tickets.forEach((t, idx) => {
            const rNum = idx + 8;
            const row = sheet.getRow(rNum);
            row.height = 20;
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'flowDirection':
                        cell.value = 'Xuất';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'warehouse':
                        cell.value = t.sourceOrRemark || whLabel;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'bargeInfo':
                        cell.value = t.bargeInfo || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vesselName':
                        cell.value = t.vesselName || t.rawNote || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'carrierName':
                        cell.value = t.carrierName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = tickets.length + 8;
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 20;
        const totalNetKg = tickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);

        const netIdx = layout.colIndices.netWeight || 0;
        const mergeEnd = netIdx > 1 ? netIdx - 1 : 0;
        if (mergeEnd > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(mergeEnd)}${totalRowNum}`);
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else if (netIdx !== 1) {
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else {
            const labelColIdx = activeCols.findIndex(c => c.key !== 'netWeight') + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'TỔNG CỘNG';
        }
        if (netIdx > 0 && netCol) {
            totalRow.getCell(netIdx).value = {
                formula: `SUBTOTAL(9,${netCol}8:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }

        activeCols.forEach((col, i) => {
            const c = i + 1;
            const cell = totalRow.getCell(c);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.fill = grayTotalFill;
            cell.alignment = { horizontal: mergeEnd > 0 && c <= mergeEnd ? 'center' : undefined, vertical: 'middle' };
            cell.border = thinBorder;
            if (col.key === 'netWeight') cell.numFmt = kgFmt;
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
        return layout;
    },

    populateGbdDirectWorksheet(
        sheet: any,
        tickets: WarehouseInventoryTicket[],
        _customerName?: string,
        columnConfig?: ReportColumnItem[]
    ): SheetColumnLayout {
        const thinBorder = {
            top: { style: 'thin', color: { indexed: 64 } },
            left: { style: 'thin', color: { indexed: 64 } },
            bottom: { style: 'thin', color: { indexed: 64 } },
            right: { style: 'thin', color: { indexed: 64 } }
        };
        const kgFmt = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
        const greenHeaderFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF92D050' },
            bgColor: { indexed: 64 }
        };
        const grayTotalFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFD9D9D9' },
            bgColor: { indexed: 64 }
        };
        const activeCols = resolveActiveColumns(
            columnConfig,
            getDefaultReportColumnsMeta('KHO_123', 'direct')
        );
        const colCount = activeCols.length;
        const lastDataRow = Math.max(13, tickets.length + 12);
        const layout = buildColumnLayout(activeCols, 13, lastDataRow);
        const netCol = layout.colLetters.netWeight;
        const facCol = layout.colLetters.factoryWeight;
        const diffCol = layout.colLetters.weightDiff;
        const bannerEndLetter = colIndexToLetter(Math.min(Math.max(1, colCount), 18));

        // Header Title Rows 6..10
        sheet.mergeCells(`A6:${bannerEndLetter}6`);
        sheet.getCell('A6').value = 'BÁO CÁO CHI TIẾT CÂN XUẤT KHO';
        sheet.getCell('A6').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('A6').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(6).height = 21.45;

        sheet.mergeCells(`A7:${bannerEndLetter}7`);
        sheet.getCell('A7').value = '(WEIGHING LIST REPORT)';
        sheet.getCell('A7').font = { name: 'Cambria', family: 1, size: 12, bold: true, italic: true, color: { theme: 1 } };
        sheet.getCell('A7').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        sheet.getRow(7).height = 17.7;

        sheet.getRow(9).height = 17.7;
        sheet.mergeCells('A9:B9');
        sheet.getCell('A9').value = 'Nguồn gốc (Origin):             ';
        sheet.getCell('A9').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A9').alignment = { vertical: 'middle' };

        sheet.getRow(10).height = 17.7;
        sheet.mergeCells('A10:B10');
        sheet.getCell('A10').value = 'Hàng hóa (Cargo):';
        sheet.getCell('A10').font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell('A10').alignment = { vertical: 'middle' };
        sheet.mergeCells('C10:D10');
        sheet.getCell('C10').value = 'VIÊN NÉN GỖ';
        sheet.getCell('C10').font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
        sheet.getCell('C10').alignment = { vertical: 'middle' };
        const unitColLetter = colIndexToLetter(Math.min(14, Math.max(5, colCount)));
        sheet.getCell(`${unitColLetter}10`).value = 'ĐVT : kg';
        sheet.getCell(`${unitColLetter}10`).font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
        sheet.getCell(`${unitColLetter}10`).alignment = { vertical: 'middle' };

        const hRow = sheet.getRow(12);
        activeCols.forEach((col, i) => {
            const cell = hRow.getCell(i + 1);
            cell.value = col.excelHeader;
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.fill = greenHeaderFill;
            cell.border = thinBorder;
        });
        hRow.height = 45;

        tickets.forEach((t, idx) => {
            const rNum = idx + 13;
            const row = sheet.getRow(rNum);
            row.height = 15.6;
            const dtParts = (t.reportDate || '').split('-').map(Number);
            const excelDate = dtParts.length === 3
                ? new Date(Date.UTC(dtParts[0]!, (dtParts[1] || 1) - 1, dtParts[2] || 1))
                : t.reportDate;

            const grossKg = Math.round((Number(t.grossWeight) || 0) * 1000);
            const tareKg = Math.round((Number(t.tareWeight) || 0) * 1000);
            const netKg = Math.round((Number(t.netWeight) || 0) * 1000);
            const hasFactory = t.factoryWeight != null && t.factoryWeight > 0;
            const factoryKg = hasFactory ? Math.round(Number(t.factoryWeight) * 1000) : 0;

            activeCols.forEach((col, i) => {
                const cell = row.getCell(i + 1);
                switch (col.key) {
                    case 'stt':
                        cell.value = idx + 1;
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'soPhieu':
                        cell.value = t.soPhieu;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vehiclePlate':
                        cell.value = t.vehiclePlate;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'reportDate':
                        cell.value = excelDate;
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'grossWeight':
                        cell.value = grossKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'tareWeight':
                        cell.value = tareKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'netWeight':
                        cell.value = netKg;
                        cell.numFmt = kgFmt;
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'flowDirection':
                        cell.value = 'Xuất';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'warehouse':
                        cell.value = t.warehouseId || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'weighInTime':
                        cell.value = t.weighInTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'weighOutTime':
                        cell.value = t.weighOutTime || '';
                        cell.numFmt = 'h:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        break;
                    case 'factoryWeight':
                        if (hasFactory) {
                            cell.value = factoryKg;
                            cell.numFmt = kgFmt;
                            cell.alignment = { vertical: 'middle' };
                        }
                        break;
                    case 'weightDiff':
                        if (hasFactory) {
                            cell.value = (netCol && facCol)
                                ? { formula: `${netCol}${rNum}-${facCol}${rNum}`, result: netKg - factoryKg }
                                : (netKg - factoryKg);
                            cell.numFmt = kgFmt;
                            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                        }
                        break;
                    case 'bargeInfo':
                        cell.value = t.bargeInfo || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'sourceOrRemark':
                        cell.value = t.sourceOrRemark || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'originWarehouseName':
                        cell.value = t.originWarehouseName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'originArea':
                        cell.value = t.originArea || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'vesselName':
                        cell.value = t.vesselName || t.rawNote || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'carrierName':
                        cell.value = t.carrierName || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                    case 'cargoType':
                        cell.value = t.cargoType || '';
                        cell.alignment = { vertical: 'middle' };
                        break;
                }
                cell.font = { name: 'Cambria', family: 1, size: 12, color: { theme: 1 } };
                cell.border = thinBorder;
            });
        });

        const totalRowNum = tickets.length + 13;
        const totalRow = sheet.getRow(totalRowNum);
        totalRow.height = 20;

        const totalNetKg = tickets.reduce((s, t) => s + Math.round((Number(t.netWeight) || 0) * 1000), 0);
        const totalFactoryKg = tickets.reduce((s, t) => s + (t.factoryWeight != null && t.factoryWeight > 0 ? Math.round(Number(t.factoryWeight) * 1000) : 0), 0);
        const totalDiffKg = totalFactoryKg > 0 ? totalNetKg - totalFactoryKg : 0;

        const sumKeys = new Set(['netWeight', ...(totalFactoryKg > 0 ? ['factoryWeight', 'weightDiff'] : [])]);
        const firstSumIdx = activeCols.findIndex(c => sumKeys.has(c.key)) + 1;
        const mergeEnd = firstSumIdx > 1 ? firstSumIdx - 1 : 0;
        if (mergeEnd > 1) {
            sheet.mergeCells(`A${totalRowNum}:${colIndexToLetter(mergeEnd)}${totalRowNum}`);
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else if (firstSumIdx !== 1) {
            totalRow.getCell(1).value = 'TỔNG CỘNG';
        } else {
            const labelColIdx = activeCols.findIndex(c => !sumKeys.has(c.key)) + 1;
            if (labelColIdx > 0) totalRow.getCell(labelColIdx).value = 'TỔNG CỘNG';
        }

        if (layout.colIndices.netWeight && netCol) {
            totalRow.getCell(layout.colIndices.netWeight).value = {
                formula: `SUBTOTAL(9,${netCol}13:${netCol}${lastDataRow})`,
                result: totalNetKg
            };
        }
        if (totalFactoryKg > 0) {
            if (layout.colIndices.factoryWeight && facCol) {
                totalRow.getCell(layout.colIndices.factoryWeight).value = {
                    formula: `SUBTOTAL(9,${facCol}13:${facCol}${lastDataRow})`,
                    result: totalFactoryKg
                };
            }
            if (layout.colIndices.weightDiff && diffCol) {
                totalRow.getCell(layout.colIndices.weightDiff).value = {
                    formula: `SUBTOTAL(9,${diffCol}13:${diffCol}${lastDataRow})`,
                    result: totalDiffKg
                };
            }
        }

        activeCols.forEach((col, i) => {
            const c = i + 1;
            const cell = totalRow.getCell(c);
            cell.font = { name: 'Cambria', family: 1, size: 12, bold: true, color: { theme: 1 } };
            cell.fill = grayTotalFill;
            cell.alignment = { horizontal: mergeEnd > 0 && c <= mergeEnd ? 'center' : undefined, vertical: 'middle' };
            cell.border = thinBorder;
            if (col.key === 'netWeight' || col.key === 'factoryWeight' || col.key === 'weightDiff') {
                cell.numFmt = kgFmt;
            }
        });

        sheet.columns = activeCols.map(c => ({ width: c.width }));
        return layout;
    },

    getStandardCarrierDisplay,
    getStandardWarehouseDisplay,
    getStandardAreaDisplay,
    isTicketValidForInventoryReport
};

export default WarehouseInventoryService;
