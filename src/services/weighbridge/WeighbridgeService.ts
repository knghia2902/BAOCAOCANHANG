import { supabase } from '@/supabase';
import { dbContext } from '@/services/storage/DBContext';
import { SettingsService } from '@/services/storage/SettingsService';
import { DemoSandboxService } from '@/services/storage/DemoSandboxService';

export interface Vessel {
    id: number;
    name: string;
    created_at?: string;
    barges?: Barge[];
    status?: 'in_progress' | 'done';
    customer?: string; // Tên khách hàng / Chủ hàng
    cargo_type?: string; // Loại hàng hóa
    cargo_code?: string; // Mã hàng hóa
    is_pinned?: boolean; // Ghim tàu đặc biệt lên đầu
}

export interface MasterCargoItem {
    name: string;
    code: string;
}

export interface WeighbridgeMasterData {
    customers: string[];
    goods: MasterCargoItem[];
}

export const DEFAULT_MASTER_DATA: WeighbridgeMasterData = {
    customers: [
        'CÔNG TY TNHH DE HEUS',
        'CÔNG TY CỔ PHẦN CHĂN NUÔI C.P. VIỆT NAM',
        'CÔNG TY TNHH CARGILL VIỆT NAM',
        'CÔNG TY TNHH CJ VINA AGRI',
        'CÔNG TY CỔ PHẦN JAPFA COMFEED VIỆT NAM',
        'CÔNG TY TNHH SUNJIN VINA',
        'CÔNG TY CỔ PHẦN GREENFEED VIỆT NAM',
        'CÔNG TY CỔ PHẦN DỊCH VỤ CẢNG NGUYÊN NGỌC'
    ],
    goods: [
        { name: 'BẮP HẠT', code: 'BH' },
        { name: 'BÃ ĐẬU NÀNH', code: 'BDN' },
        { name: 'LÚA MÌ', code: 'LM' },
        { name: 'CÁM MÌ', code: 'CM' },
        { name: 'BÃ HẠT CẢI', code: 'BHC' },
        { name: 'BỘT MÌ', code: 'BM' },
        { name: 'CÁM GẠO', code: 'CG' },
        { name: 'BÃ RƯỢU DDGS', code: 'DDGS' },
        { name: 'KHÔ ĐẬU TƯƠNG', code: 'KDT' }
    ]
};

export interface WeighbridgeStandardTemplate {
    printFields: CustomFieldConfig[];
    printElements: PrintElement[];
    companyName: string;
    companyAddress: string;
    companyPhone: string;
    ticketTitle: string;
    signatures: string[];
    updatedAt: number;
}

export const getDefaultPrintFields = (): CustomFieldConfig[] => [
    { id: 'plateNumber', label: 'Số xe', visible: true, column: 'left', order: 1 },
    { id: 'goods', label: 'Hàng hóa', visible: true, column: 'left', order: 2 },
    { id: 'owner', label: 'Tên chủ hàng', visible: true, column: 'left', order: 3 },
    { id: 'weight1', label: 'Trọng lượng lần 1', visible: true, column: 'left', order: 4 },
    { id: 'weight2', label: 'Trọng lượng lần 2', visible: true, column: 'left', order: 5 },
    { id: 'weightNet', label: 'Trọng lượng hàng', visible: true, column: 'left', order: 6 },
    { id: 'words', label: 'Bằng chữ', visible: true, column: 'left', order: 7 },
    { id: 'barge', label: 'Sà lan', visible: true, column: 'left', order: 8 },
    { id: 'note', label: 'Ghi chú', visible: true, column: 'left', order: 9 },
    
    { id: 'driver', label: 'Tài xế', visible: true, column: 'right', order: 1 },
    { id: 'goodsCode', label: 'Mã hàng', visible: true, column: 'right', order: 2 },
    { id: 'xn', label: 'X/N', visible: true, column: 'right', order: 3 },
    { id: 'chinhpham', label: '*Chính phẩm', visible: true, column: 'right', order: 4 },
    { id: 'phupham', label: '*Phụ phẩm', visible: true, column: 'right', order: 5 },
    { id: 'ketluan', label: 'Kết luận', visible: true, column: 'right', order: 6 }
];

export const getDefaultPrintElements = (): PrintElement[] => [
    { id: 'companyName', type: 'text', x: 9, y: 18, width: 140, height: 5, text: 'CÔNG TY CỔ PHẦN DỊCH VỤ CẢNG NGUYÊN NGỌC', fontSize: 13, fontWeight: 'bold' },
    { id: 'companyAddress', type: 'text', x: 9, y: 25, width: 150, height: 4, text: 'Địa chỉ: Số 167, tổ 78, Đường Đê Bao, Khu phố 9, Phường Phú An, TP. Hồ Chí Minh, Việt Nam', fontSize: 10, fontWeight: 'normal' },
    { id: 'companyPhone', type: 'text', x: 9, y: 30.5, width: 140, height: 4, text: 'ĐT: 0964 258 671 / Fax:', fontSize: 10, fontWeight: 'normal' },
    { id: 'ticketNo', type: 'field', x: 145.5, y: 34.5, width: 45, height: 5, label: 'Phiếu số', fieldId: 'ticketNo', labelWidth: 15, fontSize: 10, fontWeight: 'normal' },
    { id: 'title', type: 'text', x: 0, y: 38, width: 198.5, height: 9.5, text: 'PHIẾU CÂN XE', fontSize: 24, fontWeight: 'bold', align: 'center' },
    { id: 'dateIn', type: 'field', x: 60, y: 49, width: 75, height: 4, label: 'Ngày, giờ vào', fieldId: 'dateIn', labelWidth: 24, fontSize: 10, fontWeight: 'normal' },
    { id: 'dateOut', type: 'field', x: 60, y: 54.5, width: 75, height: 4, label: 'Ngày, giờ ra', fieldId: 'dateOut', labelWidth: 24, fontSize: 10, fontWeight: 'normal' },
    
    // Left Column Fields
    { id: 'plateNumber', type: 'field', x: 9, y: 61.5, width: 85, height: 5, label: 'Số xe', fieldId: 'plateNumber', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'goods', type: 'field', x: 9, y: 66.5, width: 85, height: 5, label: 'Hàng hóa', fieldId: 'goods', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'owner', type: 'field', x: 9, y: 73, width: 100.5, height: 5, label: 'Tên chủ hàng', fieldId: 'owner', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'weight1', type: 'field', x: 9, y: 79, width: 85, height: 5, label: 'Trọng lượng lần 1', fieldId: 'weight1', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'weight2', type: 'field', x: 9, y: 85.5, width: 85, height: 5, label: 'Trọng lượng lần 2', fieldId: 'weight2', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'weightNet', type: 'field', x: 9, y: 92.5, width: 85, height: 5, label: 'Trọng lượng hàng', fieldId: 'weightNet', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'words', type: 'field', x: 9, y: 97.5, width: 100, height: 8.5, label: 'Bằng chữ', fieldId: 'words', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'barge', type: 'field', x: 9, y: 106, width: 85, height: 5, label: 'Sà lan', fieldId: 'barge', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },
    
    // Right Column Fields
    { id: 'driver', type: 'field', x: 80.5, y: 61.5, width: 85, height: 5, label: 'Tài xế', fieldId: 'driver', labelWidth: 11, fontSize: 10, fontWeight: 'normal' },
    { id: 'goodsCode', type: 'field', x: 114.5, y: 66.5, width: 85, height: 5, label: 'Mã hàng', fieldId: 'goodsCode', labelWidth: 15.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'xn', type: 'field', x: 114.5, y: 73, width: 85, height: 5, label: 'X/N', fieldId: 'xn', labelWidth: 15.5, fontSize: 10, fontWeight: 'normal' },
    { id: 'qualityHeader', type: 'text', x: 114.5, y: 79, width: 85, height: 4, text: 'ĐÁNH GIÁ CHẤT LƯỢNG HÀNG HÓA', fontSize: 10, fontWeight: 'normal' },
    { id: 'chinhpham', type: 'field', x: 114.5, y: 85.5, width: 85, height: 5, label: '*Chính phẩm', fieldId: 'chinhpham', labelWidth: 24, fontSize: 10, fontWeight: 'normal' },
    { id: 'phupham', type: 'field', x: 114.5, y: 91.5, width: 85, height: 5, label: '*Phụ phẩm', fieldId: 'phupham', labelWidth: 24, fontSize: 10, fontWeight: 'normal' },
    { id: 'ketluan', type: 'field', x: 116, y: 97.5, width: 85, height: 11.5, label: 'Kết luận', fieldId: 'ketluan', labelWidth: 22.5, fontSize: 10, fontWeight: 'normal' },
    
    // Note Field
    { id: 'field_note_1782290495031', type: 'field', x: 9, y: 111, width: 80, height: 5, label: 'Ghi chú', fieldId: 'note', labelWidth: 33.5, fontSize: 10, fontWeight: 'normal' },

    // Footer
    { id: 'sig1', type: 'text', x: 18.5, y: 118, width: 30, height: 4, text: 'NV TRẠM CÂN', align: 'center', fontSize: 10, fontWeight: 'bold' },
    { id: 'sig1_name', type: 'field', x: 18.5, y: 133, width: 30, height: 4, label: '', fieldId: 'operator', align: 'center', fontSize: 10, fontWeight: 'bold' },
    { id: 'sig2', type: 'text', x: 60, y: 118, width: 25, height: 4, text: 'BẢO VỆ', align: 'center', fontSize: 10, fontWeight: 'bold' },
    { id: 'sig3', type: 'text', x: 86, y: 118, width: 25, height: 4, text: 'CHỦ HÀNG', align: 'center', fontSize: 10, fontWeight: 'bold' },
    { id: 'sig4', type: 'text', x: 116, y: 118, width: 25, height: 4, text: 'THỦ KHO', align: 'center', fontSize: 10, fontWeight: 'bold' },
    { id: 'sig5', type: 'text', x: 141, y: 118, width: 20, height: 4, text: 'TÀI XẾ', align: 'center', fontSize: 10, fontWeight: 'bold' }
];

export interface CustomFieldConfig {
    id: string;
    label: string;
    visible: boolean;
    column: 'left' | 'right';
    order: number;
}

export interface PrintElement {
    id: string;
    type: 'text' | 'field' | 'line' | 'rect';
    x: number; // in mm
    y: number; // in mm
    width: number; // in mm
    height: number; // in mm
    text?: string;
    label?: string; // (for type='field')
    fieldId?: string;
    labelWidth?: number; // in mm (for type='field')
    fontSize?: number; // in pt
    fontWeight?: 'normal' | 'bold' | 'black';
    fontStyle?: 'normal' | 'italic';
    align?: 'left' | 'center' | 'right';
    borderStyle?: 'solid' | 'dashed' | 'double';
}

export interface BargeConfig {
    [key: string]: any;
    goods: string;
    goodsCode: string;
    owner: string;
    operator: string;
    xn: string;
    ticketPrefix: string;
    ticketSeed: string | number;
    chinhpham: number | string;
    phupham: number | string;
    ketluan: string;
    locked?: boolean;
    orderNo?: string;
    printFields?: CustomFieldConfig[];
    printElements?: PrintElement[];
    companyName?: string;
    companyAddress?: string;
    companyPhone?: string;
    ticketTitle?: string;
    signatures?: string[];
    goodsList?: string[];
    updatedAt?: number;
    // Hồ sơ phương tiện (NNP QL HỒ SƠ PHƯƠNG TIỆN CẢNG)
    tonnage?: number;
    hp?: number;
    gcnNo?: string;
    gcnIssuedDate?: string;
    gcnExpiryDate?: string;
    dkNo?: string;
    dkIssuedDate?: string;
    dkExpiryDate?: string;
    bhNo?: string;
    bhIssuedDate?: string;
    bhExpiryDate?: string;
    // Crew & Movement details
    captain?: string;
    captainGrade?: string;
    captainCccd?: string;
    chiefEngineer?: string;
    chiefEngineerGrade?: string;
    chiefEngineerCccd?: string;
    sailors?: string;
    sailorsCccd?: string;
    hasCrewBook?: boolean;
    arrivalTime?: string;
    departureTime?: string;
    lastPort?: string;
}

export interface Barge {
    id: number;
    vessel_id: number;
    name: string;
    config: BargeConfig;
    created_at?: string;
    trucks?: Truck[];
    order_no?: string;
    goods?: string;
    goods_code?: string;
    owner?: string;
    operator?: string;
    tonnage?: number;
    hp?: number;
    gcn_no?: string;
    gcn_expiry_date?: string;
    dk_no?: string;
    bh_no?: string;
    bh_expiry_date?: string;
    captain?: string;
    chief_engineer?: string;
    arrival_time?: string;
    departure_time?: string;
}

export interface Truck {
    id: number;
    barge_id: number;
    ticketNo: string;
    plateNumber: string;
    driver: string;
    weight1: number;
    weight2: number;
    weightNet: number;
    dateIn: string;
    dateOut: string;
    note: string;
    created_at?: string;
    sourceTicketNo?: string; // Original CSV ticketNo used for sync dedup (not persisted to DB)
    yard?: string;
    clientName?: string;
    driverName?: string;
}

const AUTO_SERIAL_TICKET_RE = /^\d{5,6}\/\d{4}$/;
const SHORT_SEQ_TICKET_RE = /^\d{1,4}$/;

/**
 * Chuẩn hóa biển số xe đầu kéo chính: tách bỏ phần rơ-moóc sau dấu '/',
 * xóa ký tự đặc biệt và viết hoa (VD: "61H-16907/61R-55588" -> "61H16907").
 */
export function normalizeMainPlate(plate?: string | null): string {
    if (!plate) return '';
    return (String(plate).split('/')[0] || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

/**
 * Chuẩn hóa chuỗi ngày giờ về định dạng đến phút YYYY-MM-DDTHH:mm (hoặc YYYY-MM-DD nếu chỉ có ngày).
 */
export function normalizeDateTimeMinute(dt?: string | null): string {
    if (!dt) return '';
    const str = String(dt).trim();
    if (!str) return '';

    // 1. ISO hoặc YYYY-MM-DD HH:mm(:ss.sssZ)
    const isoMatch = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})[T\s]+(\d{1,2}):(\d{1,2})/i);
    if (isoMatch && isoMatch[1] && isoMatch[2] && isoMatch[3] && isoMatch[4] && isoMatch[5]) {
        const y = isoMatch[1];
        const m = String(isoMatch[2]).padStart(2, '0');
        const d = String(isoMatch[3]).padStart(2, '0');
        const h = String(isoMatch[4]).padStart(2, '0');
        const min = String(isoMatch[5]).padStart(2, '0');
        return `${y}-${m}-${d}T${h}:${min}`;
    }

    // 2. Định dạng Việt Nam: DD/MM/YYYY HH:mm(:ss) [AM/PM]
    const dmyHm = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})[T\s]+(\d{1,2}):(\d{1,2})(?::\d{1,2})?\s*(AM|PM)?/i);
    if (dmyHm && dmyHm[1] && dmyHm[2] && dmyHm[3] && dmyHm[4] && dmyHm[5]) {
        let day = parseInt(dmyHm[1], 10);
        let month = parseInt(dmyHm[2], 10);
        const y = dmyHm[3];
        let hour = parseInt(dmyHm[4], 10);
        const min = String(dmyHm[5]).padStart(2, '0');
        const ampm = (dmyHm[6] || '').toUpperCase();

        if (ampm === 'PM' && hour < 12) hour += 12;
        if (ampm === 'AM' && hour === 12) hour = 0;

        if (day <= 12 && month > 12) {
            const tmp = day;
            day = month;
            month = tmp;
        }

        return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${min}`;
    }

    // 3. Chỉ có ngày YYYY-MM-DD
    const ymdOnly = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
    if (ymdOnly && ymdOnly[1] && ymdOnly[2] && ymdOnly[3]) {
        return `${ymdOnly[1]}-${String(ymdOnly[2]).padStart(2, '0')}-${String(ymdOnly[3]).padStart(2, '0')}`;
    }

    // 4. Chỉ có ngày DD/MM/YYYY
    const dmyOnly = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmyOnly && dmyOnly[1] && dmyOnly[2] && dmyOnly[3]) {
        let day = parseInt(dmyOnly[1], 10);
        let month = parseInt(dmyOnly[2], 10);
        const y = dmyOnly[3];
        if (day <= 12 && month > 12) {
            const tmp = day;
            day = month;
            month = tmp;
        }
        return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }

    return str.slice(0, 16);
}

function normalizeTicketCode(code?: string | null): string {
    if (!code) return '';
    return String(code).trim().toUpperCase();
}

function extractRawDateTime(item: Partial<any>, dir: 'in' | 'out'): string {
    if (!item) return '';
    if (dir === 'out') {
        if (item.dateOut) return String(item.dateOut);
        if (item.dateOutStr) return `${item.dateOutStr} ${item.timeOutStr || ''}`.trim();
        if (item.date2Obj) return item.date2Obj instanceof Date ? item.date2Obj.toISOString() : String(item.date2Obj);
        return '';
    } else {
        if (item.dateIn) return String(item.dateIn);
        if (item.dateInStr) return `${item.dateInStr} ${item.timeInStr || ''}`.trim();
        if (item.date1Obj) return item.date1Obj instanceof Date ? item.date1Obj.toISOString() : String(item.date1Obj);
        return '';
    }
}

/**
 * Xác định 2 bản ghi xe/phiếu cân có phải là cùng một chuyến cân thực tế hay không.
 * Hỗ trợ đối chiếu 2 lớp:
 * 1. Khớp mã phiếu (ticketNo / sourceTicketNo).
 * 2. Khớp chữ ký vật lý chuyến cân (biển số đầu kéo chính + khối lượng tịnh + thời gian cân / cặp cân)
 *    ngay cả khi ticketNo trên sà lan đã bị đánh số lại (ví dụ 000001/1026).
 */
export function isSameScaleTicket(a: Partial<any>, b: Partial<any>): boolean {
    if (!a || !b) return false;

    const plateA = normalizeMainPlate(a.plateNumber || a.plate);
    const plateB = normalizeMainPlate(b.plateNumber || b.plate);
    const netA = Number(a.weightNet ?? 0);
    const netB = Number(b.weightNet ?? 0);

    // Lớp 1: Đối chiếu tất cả mã phiếu có mặt trên a và b
    const ticketsA = Array.from(new Set([
        normalizeTicketCode(a.ticketNo),
        normalizeTicketCode(a.sourceTicketNo)
    ].filter(Boolean)));
    const ticketsB = Array.from(new Set([
        normalizeTicketCode(b.ticketNo),
        normalizeTicketCode(b.sourceTicketNo)
    ].filter(Boolean)));

    if (ticketsA.length > 0 && ticketsB.length > 0) {
        const matchedTicket = ticketsA.find(t => ticketsB.includes(t));
        if (matchedTicket) {
            const platesConflict = Boolean(plateA && plateB && plateA !== plateB);
            if (!platesConflict) {
                if (SHORT_SEQ_TICKET_RE.test(matchedTicket) && netA > 0 && netB > 0 && Math.abs(netA - netB) > 0.01) {
                    // Số thứ tự ngắn (1, 2, 3...) nhưng khác trọng lượng -> kiểm tra tiếp chữ ký vật lý
                } else {
                    return true;
                }
            } else if (!SHORT_SEQ_TICKET_RE.test(matchedTicket) && !AUTO_SERIAL_TICKET_RE.test(matchedTicket)) {
                if (netA > 0 && netB > 0 && Math.abs(netA - netB) <= 0.01) {
                    return true;
                }
            }
        } else {
            // Nếu cả 2 bản ghi đều có số phiếu cân thật (VD: 008262/26A và 008278/26A — không phải số thứ tự ngắn hay số tự động 000001/1026)
            // mà khác nhau hoàn toàn -> chắc chắn là 2 phiếu cân khác nhau, tuyệt đối không gộp trùng!
            const isRealScaleSerial = (code: string) =>
                Boolean(code) && !SHORT_SEQ_TICKET_RE.test(code) && !AUTO_SERIAL_TICKET_RE.test(code);
            const hasRealA = ticketsA.some(isRealScaleSerial);
            const hasRealB = ticketsB.some(isRealScaleSerial);
            if (hasRealA && hasRealB) {
                return false;
            }
        }
    }

    // Lớp 2: Đối chiếu chữ ký vật lý của chuyến cân (Physical Trip Signature)
    if (!plateA || !plateB || plateA !== plateB) return false;
    if (netA <= 0 || netB <= 0 || Math.abs(netA - netB) > 0.01) return false;

    const outA = normalizeDateTimeMinute(extractRawDateTime(a, 'out'));
    const outB = normalizeDateTimeMinute(extractRawDateTime(b, 'out'));
    const inA = normalizeDateTimeMinute(extractRawDateTime(a, 'in'));
    const inB = normalizeDateTimeMinute(extractRawDateTime(b, 'in'));

    const hasSpecificMinute = (dt: string) => dt.length >= 16 && !dt.endsWith('T00:00');

    // Khớp giờ ra tới phút
    if (outA && outB && hasSpecificMinute(outA) && hasSpecificMinute(outB) && outA === outB) {
        return true;
    }
    // Khớp giờ vào tới phút
    if (inA && inB && hasSpecificMinute(inA) && hasSpecificMinute(inB) && inA === inB) {
        return true;
    }

    // Nếu cả 2 đều có giờ cân cụ thể nhưng lệch nhau -> 2 chuyến khác nhau của cùng 1 xe trong ngày
    const outConflict = Boolean(outA && outB && hasSpecificMinute(outA) && hasSpecificMinute(outB) && outA !== outB);
    const inConflict = Boolean(inA && inB && hasSpecificMinute(inA) && hasSpecificMinute(inB) && inA !== inB);
    if (outConflict && inConflict) {
        return false;
    }
    if (outConflict && (!inA || !inB || !hasSpecificMinute(inA) || !hasSpecificMinute(inB))) {
        return false;
    }
    if (inConflict && (!outA || !outB || !hasSpecificMinute(outA) || !hasSpecificMinute(outB))) {
        return false;
    }

    // Cùng ngày (YYYY-MM-DD) và khớp cặp cân lần 1 & lần 2 (hoặc bản ghi chỉ có ngày)
    const dayA = (outA || inA).slice(0, 10);
    const dayB = (outB || inB).slice(0, 10);
    if (dayA && dayB && dayA.length === 10 && dayA === dayB) {
        const w1A = Number(a.weight1 ?? 0);
        const w1B = Number(b.weight1 ?? 0);
        const w2A = Number(a.weight2 ?? 0);
        const w2B = Number(b.weight2 ?? 0);
        if (w1A > 0 && w1B > 0 && Math.abs(w1A - w1B) <= 0.01 && Math.abs(w2A - w2B) <= 0.01) {
            return true;
        }
        if (!hasSpecificMinute(outA) && !hasSpecificMinute(inA) && !hasSpecificMinute(outB) && !hasSpecificMinute(inB)) {
            return true;
        }
    }

    return false;
}

/**
 * Gộp và loại bỏ các bản ghi xe/phiếu cân bị lặp trên cùng một sà lan.
 * Bảo toàn id ổn định, ticketNo chuẩn, sourceTicketNo, yard, clientName, driverName,
 * và trả về danh sách removedIds để xóa trên Supabase.
 */
export function deduplicateBargeTrucks<T extends Record<string, any>>(trucks: T[]): {
    uniqueTrucks: T[];
    removedIds: any[];
} {
    const uniqueTrucks: T[] = [];
    const removedIds: any[] = [];

    if (!Array.isArray(trucks) || trucks.length === 0) {
        return { uniqueTrucks, removedIds };
    }

    const hasSpecificMinute = (dt?: string) => {
        const norm = normalizeDateTimeMinute(dt);
        return norm.length >= 16 && !norm.endsWith('T00:00');
    };

    const byTicketCode = new Map<string, number[]>();
    const byPlateKey = new Map<string, number[]>();

    const indexTruckAt = (t: Record<string, any>, idx: number) => {
        const t1 = normalizeTicketCode(t.ticketNo);
        const t2 = normalizeTicketCode(t.sourceTicketNo);
        if (t1) {
            const arr = byTicketCode.get(t1) || [];
            if (!arr.includes(idx)) arr.push(idx);
            byTicketCode.set(t1, arr);
        }
        if (t2 && t2 !== t1) {
            const arr = byTicketCode.get(t2) || [];
            if (!arr.includes(idx)) arr.push(idx);
            byTicketCode.set(t2, arr);
        }
        const pKey = normalizeMainPlate(t.plateNumber || t.soXe);
        if (pKey) {
            const arr = byPlateKey.get(pKey) || [];
            if (!arr.includes(idx)) arr.push(idx);
            byPlateKey.set(pKey, arr);
        }
    };

    const findDuplicateIndex = (item: Record<string, any>): number => {
        const candidateSet = new Set<number>();
        const t1 = normalizeTicketCode(item.ticketNo);
        const t2 = normalizeTicketCode(item.sourceTicketNo);
        if (t1) {
            const c = byTicketCode.get(t1);
            if (c) for (const idx of c) candidateSet.add(idx);
        }
        if (t2) {
            const c = byTicketCode.get(t2);
            if (c) for (const idx of c) candidateSet.add(idx);
        }
        const pKey = normalizeMainPlate(item.plateNumber || item.soXe);
        if (pKey) {
            const c = byPlateKey.get(pKey);
            if (c) for (const idx of c) candidateSet.add(idx);
        }
        if (candidateSet.size === 0) return -1;
        const candidates = Array.from(candidateSet).sort((a, b) => a - b);
        for (const idx of candidates) {
            if (isSameScaleTicket(uniqueTrucks[idx]!, item)) {
                return idx;
            }
        }
        return -1;
    };

    for (const item of trucks) {
        if (!item) continue;
        const dupIdx = findDuplicateIndex(item);
        if (dupIdx === -1) {
            const newIdx = uniqueTrucks.length;
            const copy = { ...item };
            uniqueTrucks.push(copy);
            indexTruckAt(copy, newIdx);
            continue;
        }

        const existing = uniqueTrucks[dupIdx]!;
        const existingIsAutoSerial = AUTO_SERIAL_TICKET_RE.test(String(existing.ticketNo || '').trim());
        const itemIsAutoSerial = AUTO_SERIAL_TICKET_RE.test(String(item.ticketNo || '').trim());

        const preferItemAsPrimary = !existingIsAutoSerial && itemIsAutoSerial;
        const primary: Record<string, any> = preferItemAsPrimary ? { ...item } : { ...existing };
        const secondary: Record<string, any> = preferItemAsPrimary ? existing : item;

        const rawSourceTicket =
            primary.sourceTicketNo ||
            secondary.sourceTicketNo ||
            (!AUTO_SERIAL_TICKET_RE.test(String(primary.ticketNo || '').trim()) ? primary.ticketNo : '') ||
            (!AUTO_SERIAL_TICKET_RE.test(String(secondary.ticketNo || '').trim()) ? secondary.ticketNo : '') ||
            '';

        const merged: Record<string, any> = {
            ...secondary,
            ...primary,
            id: primary.id ?? secondary.id,
            barge_id: primary.barge_id ?? secondary.barge_id,
            ticketNo: primary.ticketNo || secondary.ticketNo || '',
            plateNumber: (primary.plateNumber && String(primary.plateNumber).includes('/'))
                ? primary.plateNumber
                : (secondary.plateNumber && String(secondary.plateNumber).includes('/'))
                    ? secondary.plateNumber
                    : (primary.plateNumber || secondary.plateNumber || ''),
            driver: primary.driver || secondary.driver || primary.driverName || secondary.driverName || '',
            weight1: Number(primary.weight1) || Number(secondary.weight1) || 0,
            weight2: Number(primary.weight2) || Number(secondary.weight2) || 0,
            weightNet: Number(primary.weightNet) || Number(secondary.weightNet) || 0,
            dateIn: hasSpecificMinute(primary.dateIn)
                ? primary.dateIn
                : hasSpecificMinute(secondary.dateIn)
                    ? secondary.dateIn
                    : (primary.dateIn || secondary.dateIn || ''),
            dateOut: hasSpecificMinute(primary.dateOut)
                ? primary.dateOut
                : hasSpecificMinute(secondary.dateOut)
                    ? secondary.dateOut
                    : (primary.dateOut || secondary.dateOut || ''),
            note: primary.note || secondary.note || ''
        };

        if (rawSourceTicket) {
            merged.sourceTicketNo = rawSourceTicket;
        }
        if (primary.yard || secondary.yard) {
            merged.yard = primary.yard || secondary.yard;
        }
        if (primary.clientName || secondary.clientName) {
            merged.clientName = primary.clientName || secondary.clientName;
        }
        if (primary.driverName || secondary.driverName) {
            merged.driverName = primary.driverName || secondary.driverName;
        }

        uniqueTrucks[dupIdx] = merged as T;
        indexTruckAt(merged, dupIdx);

        const removedId = secondary.id;
        if (removedId !== undefined && removedId !== null && removedId !== merged.id && !removedIds.includes(removedId)) {
            removedIds.push(removedId);
        }
    }

    return { uniqueTrucks, removedIds };
}

// Local IndexedDB cache helpers
async function getLocalVessels(): Promise<Vessel[]> {
    const list = (await dbContext.get<Vessel[]>('wb_vessels')) || [];
    return list.map(v => ({
        ...v,
        status: v.status || 'in_progress',
        customer: v.customer || '',
        cargo_type: v.cargo_type || '',
        cargo_code: v.cargo_code || ''
    }));
}

async function saveLocalVessels(vessels: Vessel[]) {
    await dbContext.set('wb_vessels', vessels);
    if (!isTestEnv) {
        vesselsMemoryCache = vessels;
        vesselsCacheTimestamp = Date.now();
    }
}

let vesselsMemoryCache: Vessel[] | null = null;
let vesselsCacheTimestamp = 0;
let vesselsInFlightPromise: Promise<Vessel[]> | null = null;
const VESSELS_CACHE_TTL = 30_000;

const trucksMemoryCache = new Map<number, { data: Truck[]; timestamp: number }>();
const trucksInFlightMap = new Map<number, Promise<Truck[]>>();
const TRUCKS_CACHE_TTL = 30_000;

const isTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';

export function invalidateTrucksCache(bargeId?: number) {
    if (bargeId !== undefined) {
        trucksMemoryCache.delete(Number(bargeId));
        trucksInFlightMap.delete(Number(bargeId));
    } else {
        trucksMemoryCache.clear();
        trucksInFlightMap.clear();
    }
}

export function invalidateVesselsCache() {
    vesselsMemoryCache = null;
    vesselsCacheTimestamp = 0;
    invalidateTrucksCache();
}

export const WeighbridgeService = {
    invalidateVesselsCache,
    invalidateTrucksCache,

    /**
     * Get Master Data (customers and cargo goods)
     */
    async getMasterData(): Promise<WeighbridgeMasterData> {
        try {
            const cached = await dbContext.get<WeighbridgeMasterData>('weighbridge_master_data');
            
            const settings = await SettingsService.getSettings();
                
            if (settings?.weighbridge_master_data) {
                const remote = settings.weighbridge_master_data as WeighbridgeMasterData;
                await dbContext.set('weighbridge_master_data', remote);
                return remote;
            }

            if (cached && (cached.customers?.length || cached.goods?.length)) {
                return cached;
            }

            return DEFAULT_MASTER_DATA;
        } catch (e) {
            console.warn('Error fetching master data:', e);
            const cached = await dbContext.get<WeighbridgeMasterData>('weighbridge_master_data');
            return cached || DEFAULT_MASTER_DATA;
        }
    },

    /**
     * Save Master Data (customers and cargo goods)
     */
    async saveMasterData(masterData: WeighbridgeMasterData): Promise<boolean> {
        try {
            await dbContext.set('weighbridge_master_data', masterData);
            try {
                DemoSandboxService.setLocalItem('weighbridge_master_data', JSON.stringify(masterData));
            } catch (_) {}

            await SettingsService.updateSettings({ weighbridge_master_data: masterData });
            return true;
        } catch (e) {
            console.error('Error saving master data:', e);
            return false;
        }
    },

    /**
     * Get Global Standard Weigh Ticket Template
     */
    async getGlobalTicketTemplate(): Promise<WeighbridgeStandardTemplate> {
        try {
            const cached = await dbContext.get<WeighbridgeStandardTemplate>('weighbridge_standard_template');
            
            const settings = await SettingsService.getSettings();

            if (settings?.weighbridge_standard_template) {
                const remote = settings.weighbridge_standard_template as WeighbridgeStandardTemplate;
                await dbContext.set('weighbridge_standard_template', remote);
                return remote;
            }

            if (cached && cached.printElements?.length) {
                return cached;
            }

            let savedElements: any = null;
            let savedDetails: any = null;
            try {
                const strEl = DemoSandboxService.getLocalItem('weighbridge_default_layout');
                if (strEl) savedElements = JSON.parse(strEl);
                const strDet = DemoSandboxService.getLocalItem('weighbridge_default_company_details');
                if (strDet) savedDetails = JSON.parse(strDet);
            } catch (_) {}

            return {
                printFields: getDefaultPrintFields(),
                printElements: savedElements || getDefaultPrintElements(),
                companyName: savedDetails?.companyName || 'CÔNG TY CỔ PHẦN DỊCH VỤ CẢNG NGUYÊN NGỌC',
                companyAddress: savedDetails?.companyAddress || 'Địa chỉ: Số 167, tổ 78, Đường Đê Bao, Khu phố 9, Phường Phú An, TP. Hồ Chí Minh, Việt Nam',
                companyPhone: savedDetails?.companyPhone || 'ĐT: 0964 258 671 / Fax:',
                ticketTitle: savedDetails?.ticketTitle || 'PHIẾU CÂN XE',
                signatures: savedDetails?.signatures || ['NV TRẠM CÂN', 'BẢO VỆ', 'CHỦ HÀNG', 'THỦ KHO', 'TÀI XẾ'],
                updatedAt: Date.now()
            };
        } catch (e) {
            console.warn('Error fetching global ticket template:', e);
            return {
                printFields: getDefaultPrintFields(),
                printElements: getDefaultPrintElements(),
                companyName: 'CÔNG TY CỔ PHẦN DỊCH VỤ CẢNG NGUYÊN NGỌC',
                companyAddress: 'Địa chỉ: Số 167, tổ 78, Đường Đê Bao, Khu phố 9, Phường Phú An, TP. Hồ Chí Minh, Việt Nam',
                companyPhone: 'ĐT: 0964 258 671 / Fax:',
                ticketTitle: 'PHIẾU CÂN XE',
                signatures: ['NV TRẠM CÂN', 'BẢO VỆ', 'CHỦ HÀNG', 'THỦ KHO', 'TÀI XẾ'],
                updatedAt: Date.now()
            };
        }
    },

    /**
     * Save Global Standard Weigh Ticket Template
     */
    async saveGlobalTicketTemplate(template: WeighbridgeStandardTemplate): Promise<boolean> {
        try {
            template.updatedAt = Date.now();
            await dbContext.set('weighbridge_standard_template', template);
            try {
                DemoSandboxService.setLocalItem('weighbridge_default_layout', JSON.stringify(template.printElements));
                DemoSandboxService.setLocalItem('weighbridge_default_company_details', JSON.stringify({
                    companyName: template.companyName,
                    companyAddress: template.companyAddress,
                    companyPhone: template.companyPhone,
                    ticketTitle: template.ticketTitle,
                    signatures: template.signatures
                }));
            } catch (_) {}

            await SettingsService.updateSettings({ weighbridge_standard_template: template });
            return true;
        } catch (e) {
            console.error('Error saving global ticket template:', e);
            return false;
        }
    },

    /**
     * Fetch all vessels along with their barges
     */
    async getVessels(forceRefresh = false): Promise<Vessel[]> {
        if (!isTestEnv && !forceRefresh && vesselsMemoryCache && (Date.now() - vesselsCacheTimestamp < VESSELS_CACHE_TTL)) {
            return vesselsMemoryCache;
        }
        if (!isTestEnv && vesselsInFlightPromise) {
            return vesselsInFlightPromise;
        }

        const fetchPromise = (async () => {
            const [local, localStatusMapRaw, localPinnedMapRaw] = await Promise.all([
                getLocalVessels(),
                dbContext.get<Record<string, 'in_progress' | 'done'>>('weighbridge_vessel_statuses').catch(() => null),
                dbContext.get<Record<string, boolean>>('weighbridge_vessel_pinned').catch(() => null)
            ]);
            const localStatusMap = localStatusMapRaw || {};
            const localPinnedMap = localPinnedMapRaw || {};

            try {
                const { data, error } = await supabase
                    .from('weighbridge_vessels')
                    .select('*, barges:weighbridge_barges(*)')
                    .order('created_at', { ascending: true });

                if (error) {
                    console.warn('Supabase fetch failed, loading local vessels:', error);
                    if (!isTestEnv) {
                        vesselsMemoryCache = local;
                        vesselsCacheTimestamp = Date.now();
                    }
                    return local;
                }

            const formatted = (data || []).map((vessel: any) => {
                const localVessel = local.find(v => String(v.id) === String(vessel.id));
                const resolvedCustomer = vessel.customer || localVessel?.customer || '';
                const resolvedCargoType = vessel.cargo_type || localVessel?.cargo_type || '';
                const resolvedCargoCode = vessel.cargo_code || localVessel?.cargo_code || '';

                const barges = (vessel.barges || []).map((remoteBarge: any) => {
                    // Search if local has a newer config
                    const localBarge = localVessel?.barges?.find(b => String(b.id) === String(remoteBarge.id));
                    if (localBarge && localBarge.config) {
                        const localTime = localBarge.config.updatedAt || 0;
                        const remoteTime = remoteBarge.config?.updatedAt || 0;
                        if (localTime > remoteTime) {
                            console.log(`Preserving newer local config for barge ${remoteBarge.name} (${remoteBarge.id})`);
                            // Sync local config back to Supabase in the background
                            WeighbridgeService.updateBargeConfig(remoteBarge.id, localBarge.config).catch(err => {
                                console.warn('Background sync config failed:', err);
                            });
                            const bargeConfig = { ...localBarge.config };
                            if (resolvedCustomer) bargeConfig.owner = resolvedCustomer;
                            if (resolvedCargoType) bargeConfig.goods = resolvedCargoType;
                            if (resolvedCargoCode) bargeConfig.goodsCode = resolvedCargoCode;
                            return {
                                ...remoteBarge,
                                config: bargeConfig
                            };
                        }
                    }

                    const mergedConfig = {
                        ...(remoteBarge.config || {}),
                        ...(remoteBarge.order_no ? { orderNo: remoteBarge.order_no } : {}),
                        ...(remoteBarge.goods ? { goods: remoteBarge.goods } : {}),
                        ...(remoteBarge.goods_code ? { goodsCode: remoteBarge.goods_code } : {}),
                        ...(remoteBarge.owner ? { owner: remoteBarge.owner } : {}),
                        ...(remoteBarge.operator ? { operator: remoteBarge.operator } : {}),
                        ...(remoteBarge.tonnage !== undefined && remoteBarge.tonnage !== null ? { tonnage: remoteBarge.tonnage } : {}),
                        ...(remoteBarge.hp !== undefined && remoteBarge.hp !== null ? { hp: remoteBarge.hp } : {}),
                        ...(remoteBarge.gcn_no ? { gcnNo: remoteBarge.gcn_no } : {}),
                        ...(remoteBarge.gcn_expiry_date ? { gcnExpiryDate: remoteBarge.gcn_expiry_date } : {}),
                        ...(remoteBarge.dk_no ? { dkNo: remoteBarge.dk_no } : {}),
                        ...(remoteBarge.bh_no ? { bhNo: remoteBarge.bh_no } : {}),
                        ...(remoteBarge.bh_expiry_date ? { bhExpiryDate: remoteBarge.bh_expiry_date } : {}),
                        ...(remoteBarge.captain ? { captain: remoteBarge.captain } : {}),
                        ...(remoteBarge.chief_engineer ? { chiefEngineer: remoteBarge.chief_engineer } : {}),
                        ...(remoteBarge.arrival_time ? { arrivalTime: remoteBarge.arrival_time } : {}),
                        ...(remoteBarge.departure_time ? { departureTime: remoteBarge.departure_time } : {})
                    };

                    // Enforce 100% inheritance from vessel
                    if (resolvedCustomer) mergedConfig.owner = resolvedCustomer;
                    if (resolvedCargoType) mergedConfig.goods = resolvedCargoType;
                    if (resolvedCargoCode) mergedConfig.goodsCode = resolvedCargoCode;

                    return {
                        ...remoteBarge,
                        config: mergedConfig
                    };
                }).sort((a: any, b: any) => {
                    const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
                    const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
                    return dateA - dateB;
                });

                // Status priority:
                // 1. Direct column on weighbridge_vessels (if table column added)
                // 2. Local status map (IndexedDB persistent)
                // 3. Local cached vessel status
                // 4. Default 'in_progress'
                const resolvedStatus = (vessel.status as ('in_progress' | 'done') | undefined)
                    || localStatusMap[String(vessel.id)]
                    || localVessel?.status
                    || 'in_progress';

                const resolvedPinned = typeof vessel.is_pinned === 'boolean'
                    ? vessel.is_pinned
                    : (localPinnedMap[String(vessel.id)] ?? localVessel?.is_pinned ?? false);

                return {
                    ...vessel,
                    status: resolvedStatus,
                    customer: resolvedCustomer,
                    cargo_type: resolvedCargoType,
                    cargo_code: resolvedCargoCode,
                    is_pinned: resolvedPinned,
                    barges
                };
            });

            // Cache locally
            await saveLocalVessels(formatted);
            if (!isTestEnv) {
                vesselsMemoryCache = formatted;
                vesselsCacheTimestamp = Date.now();
            }
            return formatted;
        } catch (e) {
            console.warn('Network offline or error fetching vessels, loading local vessels:', e);
            const fallback = await getLocalVessels();
            if (!isTestEnv) {
                vesselsMemoryCache = fallback;
                vesselsCacheTimestamp = Date.now();
            }
            return fallback;
        } finally {
            vesselsInFlightPromise = null;
        }
    })();

    if (!isTestEnv) {
        vesselsInFlightPromise = fetchPromise;
    }
    return fetchPromise;
},

    /**
     * Create a new vessel with optional master data fields and pinned status
     */
    async createVessel(name: string, customer?: string, cargo_type?: string, cargo_code?: string, is_pinned?: boolean): Promise<Vessel | null> {
        const newVessel: Vessel = {
            id: Date.now(),
            name: name.trim().toUpperCase(),
            status: 'in_progress',
            customer: customer?.trim() || '',
            cargo_type: cargo_type?.trim() || '',
            cargo_code: cargo_code?.trim() || '',
            is_pinned: Boolean(is_pinned),
            barges: []
        };
        try {
            let { data, error } = await supabase
                .from('weighbridge_vessels')
                .insert([{ 
                    id: newVessel.id, 
                    name: newVessel.name, 
                    status: 'in_progress',
                    customer: newVessel.customer,
                    cargo_type: newVessel.cargo_type,
                    cargo_code: newVessel.cargo_code,
                    is_pinned: newVessel.is_pinned
                }])
                .select()
                .single();

            // If table does not have some columns, retry with minimal fields
            if (error) {
                const retry = await supabase
                    .from('weighbridge_vessels')
                    .insert([{ id: newVessel.id, name: newVessel.name }])
                    .select()
                    .single();
                data = retry.data;
                error = retry.error;
            }

            if (newVessel.is_pinned) {
                try {
                    const pinnedMap = (await dbContext.get<Record<string, boolean>>('weighbridge_vessel_pinned')) || {};
                    pinnedMap[String(newVessel.id)] = true;
                    await dbContext.set('weighbridge_vessel_pinned', pinnedMap);
                } catch (_) {}
            }

            if (error) {
                console.warn('Supabase create vessel failed, saving locally:', error);
                const local = await getLocalVessels();
                local.push(newVessel);
                await saveLocalVessels(local);
                return newVessel;
            }
            const syncedVessel = { 
                ...data, 
                status: data?.status || 'in_progress',
                customer: data?.customer || newVessel.customer,
                cargo_type: data?.cargo_type || newVessel.cargo_type,
                cargo_code: data?.cargo_code || newVessel.cargo_code,
                is_pinned: typeof data?.is_pinned === 'boolean' ? data.is_pinned : newVessel.is_pinned,
                barges: [] 
            };
            const local = await getLocalVessels();
            local.push(syncedVessel);
            await saveLocalVessels(local);
            return syncedVessel;
        } catch (e) {
            console.warn('Supabase offline, saving vessel locally:', e);
            const local = await getLocalVessels();
            local.push(newVessel);
            await saveLocalVessels(local);
            return newVessel;
        }
    },

    /**
     * Update vessel status ('in_progress' | 'done')
     */
    async updateVesselStatus(id: number, status: 'in_progress' | 'done'): Promise<boolean> {
        const local = await getLocalVessels();
        const vessel = local.find(v => String(v.id) === String(id));
        if (vessel) {
            vessel.status = status;
            await saveLocalVessels(local);
        }

        // Keep an isolated persistent status map in IndexedDB to survive any cache flushes
        try {
            const statusMap = await dbContext.get<Record<string, 'in_progress' | 'done'>>('weighbridge_vessel_statuses') || {};
            statusMap[String(id)] = status;
            await dbContext.set('weighbridge_vessel_statuses', statusMap);
        } catch (_) {}

        // Update weighbridge_vessels table directly in Supabase
        try {
            const { error } = await supabase
                .from('weighbridge_vessels')
                .update({ status })
                .eq('id', id);

            if (error) {
                console.warn('Supabase weighbridge_vessels.status update skipped/failed (schema column might be pending):', error.message || error);
            }
        } catch (e) {
            console.warn('Supabase offline or update failed:', e);
        }

        return true;
    },

    /**
     * Toggle or set vessel pinned status ('is_pinned')
     */
    async toggleVesselPinned(id: number, isPinned?: boolean): Promise<boolean> {
        const local = await getLocalVessels();
        const vessel = local.find(v => String(v.id) === String(id));
        const newPinned = isPinned !== undefined ? isPinned : !(vessel?.is_pinned);
        if (vessel) {
            vessel.is_pinned = newPinned;
            await saveLocalVessels(local);
        }

        try {
            const pinnedMap = (await dbContext.get<Record<string, boolean>>('weighbridge_vessel_pinned')) || {};
            pinnedMap[String(id)] = newPinned;
            await dbContext.set('weighbridge_vessel_pinned', pinnedMap);
        } catch (_) {}

        try {
            const { error } = await supabase
                .from('weighbridge_vessels')
                .update({ is_pinned: newPinned })
                .eq('id', id);

            if (error) {
                console.warn('Supabase weighbridge_vessels.is_pinned update skipped/failed:', error.message || error);
            }
        } catch (e) {
            console.warn('Supabase offline or update failed:', e);
        }

        return newPinned;
    },

    /**
     * Update vessel name, fixed cargo info and pinned state
     */
    async updateVessel(id: number, updatesOrName: string | { name?: string; customer?: string; cargo_type?: string; cargo_code?: string; is_pinned?: boolean }): Promise<boolean> {
        const payload: { name?: string; customer?: string; cargo_type?: string; cargo_code?: string; is_pinned?: boolean } = 
            typeof updatesOrName === 'string' ? { name: updatesOrName.trim().toUpperCase() } : { ...updatesOrName };
            
        if (payload.name) payload.name = payload.name.trim().toUpperCase();

        const local = await getLocalVessels();
        const vessel = local.find(v => v.id === id);
        if (vessel) {
            if (payload.name !== undefined) vessel.name = payload.name;
            if (payload.customer !== undefined) vessel.customer = payload.customer;
            if (payload.cargo_type !== undefined) vessel.cargo_type = payload.cargo_type;
            if (payload.cargo_code !== undefined) vessel.cargo_code = payload.cargo_code;
            if (payload.is_pinned !== undefined) vessel.is_pinned = payload.is_pinned;

            // Enforce on child barges locally
            if (vessel.barges) {
                for (const b of vessel.barges) {
                    if (b.config) {
                        if (vessel.customer) b.config.owner = vessel.customer;
                        if (vessel.cargo_type) b.config.goods = vessel.cargo_type;
                        if (vessel.cargo_code) b.config.goodsCode = vessel.cargo_code;
                    }
                }
            }
            await saveLocalVessels(local);
        }

        if (payload.is_pinned !== undefined) {
            try {
                const pinnedMap = (await dbContext.get<Record<string, boolean>>('weighbridge_vessel_pinned')) || {};
                pinnedMap[String(id)] = payload.is_pinned;
                await dbContext.set('weighbridge_vessel_pinned', pinnedMap);
            } catch (_) {}
        }

        try {
            let { error } = await supabase
                .from('weighbridge_vessels')
                .update(payload)
                .eq('id', id);

            if (error) {
                // Retry with name only if columns don't exist yet
                const retryPayload: { name?: string } = {};
                if (payload.name) retryPayload.name = payload.name;
                const retry = await supabase
                    .from('weighbridge_vessels')
                    .update(retryPayload)
                    .eq('id', id);
                error = retry.error;
            }

            if (error) {
                console.warn('Supabase update vessel failed, kept local change:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, updated vessel locally:', e);
            return true;
        }
    },

    /**
     * Delete a vessel
     */
    async deleteVessel(id: number): Promise<boolean> {
        const local = await getLocalVessels();
        const vessel = local.find(v => v.id === id);
        if (vessel) {
            if (vessel.barges) {
                await Promise.all(vessel.barges.map(barge => {
                    invalidateTrucksCache(barge.id);
                    return dbContext.delete(`wb_trucks_${barge.id}`);
                }));
            }
            const updated = local.filter(v => v.id !== id);
            await saveLocalVessels(updated);
        }

        try {
            const { error } = await supabase
                .from('weighbridge_vessels')
                .delete()
                .eq('id', id);

            if (error) {
                console.warn('Supabase delete vessel failed, kept local deletion:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, deleted vessel locally:', e);
            return true;
        }
    },

    /**
     * Create a new barge
     */
    async createBarge(vesselId: number, name: string, customOrderNo?: string): Promise<Barge | null> {
        const local = await getLocalVessels();

        let nextOrderNo = '';
        if (customOrderNo !== undefined && customOrderNo.trim() !== '') {
            nextOrderNo = customOrderNo.trim();
        } else {
            // Calculate next orderNo sequentially based on max orderNo across all barges
            let maxNum = 0;
            for (const vessel of local) {
                if (vessel.barges) {
                    for (const barge of vessel.barges) {
                        const orderStr = barge.config?.orderNo || '';
                        const match = orderStr.match(/(\d+)$/);
                        if (match) {
                            const num = parseInt(match[1] || '', 10);
                            if (num > maxNum) {
                                maxNum = num;
                            }
                        } else {
                            const num = parseInt(orderStr, 10);
                            if (!isNaN(num) && num > maxNum) {
                                maxNum = num;
                            }
                        }
                    }
                }
            }
            nextOrderNo = String(maxNum + 1);
        }

        const defaultConfig: BargeConfig = {
            goods: '',
            goodsCode: '',
            owner: '',
            operator: '',
            xn: 'XUẤT KHẨU',
            ticketPrefix: 'PC-',
            ticketSeed: 1,
            chinhpham: '------------',
            phupham: '------------',
            ketluan: '[ ] Đạt\n[ ] Không đạt',
            orderNo: nextOrderNo,
            updatedAt: Date.now()
        };
        const newBarge: Barge = {
            id: Date.now(),
            vessel_id: vesselId,
            name: name.trim().toUpperCase(),
            config: defaultConfig,
            trucks: []
        };

        const vessel = local.find(v => v.id === vesselId);
        if (vessel) {
            if (!vessel.barges) vessel.barges = [];
            vessel.barges.push(newBarge);
            await saveLocalVessels(local);
        }

        try {
            const rowData: Record<string, any> = {
                id: newBarge.id,
                vessel_id: vesselId,
                name: newBarge.name,
                config: defaultConfig,
                order_no: nextOrderNo
            };

            let { data, error } = await supabase
                .from('weighbridge_barges')
                .insert([rowData])
                .select()
                .single();

            // If order_no column doesn't exist yet, retry with just config
            if (error && (error.code === 'PGRST204' || error.message?.includes('order_no'))) {
                const retry = await supabase
                    .from('weighbridge_barges')
                    .insert([{
                        id: newBarge.id,
                        vessel_id: vesselId,
                        name: newBarge.name,
                        config: defaultConfig
                    }])
                    .select()
                    .single();
                data = retry.data;
                error = retry.error;
            }

            if (error) {
                console.warn('Supabase create barge failed, saved locally:', error);
                return newBarge;
            }
            return { ...data, config: data.config || defaultConfig };
        } catch (e) {
            console.warn('Supabase offline, created barge locally:', e);
            return newBarge;
        }
    },

    /**
     * Update barge name
     */
    async updateBarge(id: number, name: string): Promise<boolean> {
        const cleanName = name.trim().toUpperCase();
        
        const local = await getLocalVessels();
        let found = false;
        for (const vessel of local) {
            const barge = vessel.barges?.find(b => b.id === id);
            if (barge) {
                barge.name = cleanName;
                found = true;
                break;
            }
        }
        if (found) {
            await saveLocalVessels(local);
        }

        try {
            const { error } = await supabase
                .from('weighbridge_barges')
                .update({ name: cleanName })
                .eq('id', id);

            if (error) {
                console.warn('Supabase update barge failed, kept local change:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, updated barge locally:', e);
            return true;
        }
    },

    /**
     * Update barge config
     */
    async updateBargeConfig(id: number, config: BargeConfig): Promise<boolean> {
        const local = await getLocalVessels();
        let localBarge: Barge | undefined;
        for (const vessel of local) {
            const foundBarge = vessel.barges?.find(b => b.id === id);
            if (foundBarge) {
                localBarge = foundBarge;
                break;
            }
        }
        
        // 1. Use local config if already loaded, otherwise fetch from Supabase for a safe merge
        let baseConfig: BargeConfig = (localBarge?.config || {}) as BargeConfig;
        if (!localBarge?.config || Object.keys(localBarge.config).length === 0) {
            try {
                const { data, error } = await supabase
                    .from('weighbridge_barges')
                    .select('config')
                    .eq('id', id)
                    .single();
                if (!error && data && data.config) {
                    baseConfig = data.config;
                }
            } catch (e) {
                console.warn('Failed to fetch remote config for merge:', e);
            }
        }
        
        // 2. Perform merge
        const finalConfig = { ...baseConfig, ...config, updatedAt: Date.now() };
        
        // 3. Update local cache
        if (localBarge) {
            localBarge.config = finalConfig;
            await saveLocalVessels(local);
        }

        // 4. Update Supabase
        try {
            // Clean config so it doesn't duplicate relational columns on remote DB
            const cleanConfig: any = { ...finalConfig };
            delete cleanConfig.orderNo;
            delete cleanConfig.goods;
            delete cleanConfig.goodsCode;
            delete cleanConfig.owner;
            delete cleanConfig.operator;
            delete cleanConfig.tonnage;
            delete cleanConfig.hp;
            delete cleanConfig.gcnNo;
            delete cleanConfig.gcnExpiryDate;
            delete cleanConfig.dkNo;
            delete cleanConfig.bhNo;
            delete cleanConfig.bhExpiryDate;
            delete cleanConfig.captain;
            delete cleanConfig.chiefEngineer;
            delete cleanConfig.arrivalTime;
            delete cleanConfig.departureTime;

            const updates: Record<string, any> = { config: cleanConfig };
            if (finalConfig.orderNo !== undefined) updates.order_no = String(finalConfig.orderNo);
            if (finalConfig.goods !== undefined) updates.goods = finalConfig.goods;
            if (finalConfig.goodsCode !== undefined) updates.goods_code = finalConfig.goodsCode;
            if (finalConfig.owner !== undefined) updates.owner = finalConfig.owner;
            if (finalConfig.operator !== undefined) updates.operator = finalConfig.operator;
            if (finalConfig.tonnage !== undefined) updates.tonnage = finalConfig.tonnage ? Number(finalConfig.tonnage) || null : null;
            if (finalConfig.hp !== undefined) updates.hp = finalConfig.hp ? Number(finalConfig.hp) || null : null;
            if (finalConfig.gcnNo !== undefined) updates.gcn_no = finalConfig.gcnNo;
            if (finalConfig.gcnExpiryDate !== undefined) updates.gcn_expiry_date = finalConfig.gcnExpiryDate;
            if (finalConfig.dkNo !== undefined) updates.dk_no = finalConfig.dkNo;
            if (finalConfig.bhNo !== undefined) updates.bh_no = finalConfig.bhNo;
            if (finalConfig.bhExpiryDate !== undefined) updates.bh_expiry_date = finalConfig.bhExpiryDate;
            if (finalConfig.captain !== undefined) updates.captain = finalConfig.captain;
            if (finalConfig.chiefEngineer !== undefined) updates.chief_engineer = finalConfig.chiefEngineer;
            if (finalConfig.arrivalTime !== undefined) updates.arrival_time = finalConfig.arrivalTime;
            if (finalConfig.departureTime !== undefined) updates.departure_time = finalConfig.departureTime;

            let { error } = await supabase
                .from('weighbridge_barges')
                .update(updates)
                .eq('id', id);

            // Fallback if columns not yet added on Supabase
            if (error && (error.code === 'PGRST204' || error.message?.includes('column'))) {
                const retry = await supabase
                    .from('weighbridge_barges')
                    .update({ config: finalConfig })
                    .eq('id', id);
                error = retry.error;
            }

            if (error) {
                console.warn('Supabase update config failed, kept local change:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, updated config locally:', e);
            return true;
        }
    },

    /**
     * Delete a barge
     */
    async deleteBarge(id: number): Promise<boolean> {
        const local = await getLocalVessels();
        let found = false;
        for (const vessel of local) {
            if (vessel.barges) {
                const initialLength = vessel.barges.length;
                vessel.barges = vessel.barges.filter(b => b.id !== id);
                if (vessel.barges.length !== initialLength) {
                    found = true;
                    break;
                }
            }
        }
        if (found) {
            await saveLocalVessels(local);
            await dbContext.delete(`wb_trucks_${id}`);
        }
        invalidateTrucksCache(id);

        try {
            const { error } = await supabase
                .from('weighbridge_barges')
                .delete()
                .eq('id', id);

            if (error) {
                console.warn('Supabase delete barge failed, kept local deletion:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, deleted barge locally:', e);
            return true;
        }
    },

    /**
     * Move a barge from its current vessel to a target vessel
     */
    async moveBarge(bargeId: number, targetVesselId: number): Promise<boolean> {
        const local = await getLocalVessels();
        let targetBarge: Barge | null = null;
        let sourceVessel: Vessel | null = null;
        const targetVessel = local.find(v => String(v.id) === String(targetVesselId));

        if (!targetVessel) {
            console.error('Target vessel not found:', targetVesselId);
            return false;
        }

        // Find the barge and its source vessel
        for (const vessel of local) {
            if (vessel.barges) {
                const bIdx = vessel.barges.findIndex(b => String(b.id) === String(bargeId));
                if (bIdx !== -1) {
                    sourceVessel = vessel;
                    targetBarge = vessel.barges[bIdx] || null;
                    // Remove from source vessel
                    vessel.barges.splice(bIdx, 1);
                    break;
                }
            }
        }

        if (!targetBarge || !sourceVessel) {
            console.error('Source barge or vessel not found:', bargeId);
            return false;
        }

        if (String(sourceVessel.id) === String(targetVesselId)) {
            // Already in target vessel, nothing to do
            return true;
        }

        // Update barge's vessel_id
        targetBarge.vessel_id = targetVessel.id;
        if (!targetVessel.barges) {
            targetVessel.barges = [];
        }
        targetVessel.barges.push(targetBarge);

        // Save updated local vessels cache
        await saveLocalVessels(local);

        // Update Supabase
        try {
            const { error } = await supabase
                .from('weighbridge_barges')
                .update({ vessel_id: targetVessel.id })
                .eq('id', bargeId);

            if (error) {
                console.warn('Supabase move barge failed, kept local change:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, moved barge locally:', e);
            return true;
        }
    },

    /**
     * Get all trucks for a specific barge (with 30s in-memory cache & in-flight deduplication)
     */
    async getTrucks(bargeId: number, forceRefresh = false): Promise<Truck[]> {
        const numericBargeId = Number(bargeId);
        if (!isTestEnv && !forceRefresh) {
            const cached = trucksMemoryCache.get(numericBargeId);
            if (cached && (Date.now() - cached.timestamp < TRUCKS_CACHE_TTL)) {
                return cached.data;
            }
            const inFlight = trucksInFlightMap.get(numericBargeId);
            if (inFlight) {
                return inFlight;
            }
        }

        const getLocalTrucks = async (): Promise<Truck[]> => {
            const rawLocal = (await dbContext.get<Truck[]>(`wb_trucks_${bargeId}`)) || [];
            const { uniqueTrucks, removedIds } = deduplicateBargeTrucks(rawLocal);
            if (removedIds.length > 0) {
                await dbContext.set(`wb_trucks_${bargeId}`, uniqueTrucks);
            }
            if (!isTestEnv) {
                trucksMemoryCache.set(numericBargeId, { data: uniqueTrucks, timestamp: Date.now() });
            }
            return uniqueTrucks;
        };

        const fetchPromise = (async (): Promise<Truck[]> => {
            try {
                const cachedLocal = (await dbContext.get<Truck[]>(`wb_trucks_${bargeId}`)) || [];
                const localById = new Map<any, Truck>();
                for (const lt of cachedLocal) {
                    if (lt && lt.id !== undefined && lt.id !== null) {
                        localById.set(lt.id, lt);
                    }
                }

                const { data, error } = await supabase
                    .from('weighbridge_trucks')
                    .select('*')
                    .eq('barge_id', bargeId)
                    .order('created_at', { ascending: true });

                if (error) {
                    console.warn('Supabase fetch trucks failed, loading locally:', error);
                    return await getLocalTrucks();
                }

                const formatted: Truck[] = (data || []).map((t: any) => {
                    const prev = localById.get(t.id);
                    return {
                        id: t.id,
                        barge_id: t.barge_id,
                        ticketNo: t.ticket_no,
                        sourceTicketNo: prev?.sourceTicketNo || '',
                        plateNumber: t.plate_number,
                        driver: t.driver || '',
                        weight1: Number(t.weight_1),
                        weight2: Number(t.weight_2),
                        weightNet: Number(t.weight_net),
                        dateIn: t.date_in || '',
                        dateOut: t.date_out || '',
                        note: t.note || '',
                        created_at: t.created_at,
                        ...(prev?.yard ? { yard: prev.yard } : {})
                    };
                });

                const { uniqueTrucks, removedIds } = deduplicateBargeTrucks(formatted);
                await dbContext.set(`wb_trucks_${bargeId}`, uniqueTrucks);
                if (!isTestEnv) {
                    trucksMemoryCache.set(numericBargeId, { data: uniqueTrucks, timestamp: Date.now() });
                }

                if (removedIds.length > 0) {
                    try {
                        const { error: delError } = await supabase
                            .from('weighbridge_trucks')
                            .delete()
                            .eq('barge_id', bargeId)
                            .in('id', removedIds);
                        if (delError) {
                            console.warn('Supabase cleanup duplicate trucks failed:', delError);
                        }
                    } catch (cleanupErr) {
                        console.warn('Supabase offline during duplicate trucks cleanup:', cleanupErr);
                    }
                }

                return uniqueTrucks;
            } catch (e) {
                console.warn('Supabase offline, loading trucks locally:', e);
                return await getLocalTrucks();
            }
        })();

        if (!isTestEnv && !forceRefresh) {
            trucksInFlightMap.set(numericBargeId, fetchPromise.finally(() => {
                trucksInFlightMap.delete(numericBargeId);
            }));
            return trucksInFlightMap.get(numericBargeId)!;
        }
        return fetchPromise;
    },

    /**
     * Batch fetch trucks for multiple barges in a single query (`in('barge_id', bargeIds)`)
     * Eliminates N+1 queries across WeighbridgePrinter, CargoAllocator, BargeStatsReport, etc.
     */
    async getTrucksByBargeIds(bargeIds: number[], forceRefresh = false): Promise<Record<number, Truck[]>> {
        const result: Record<number, Truck[]> = {};
        if (!Array.isArray(bargeIds) || bargeIds.length === 0) return result;

        const uniqueIds = Array.from(new Set(bargeIds.map(Number).filter(id => !isNaN(id) && id > 0)));
        if (uniqueIds.length === 0) return result;

        const missingIds: number[] = [];
        const now = Date.now();

        for (const bId of uniqueIds) {
            if (!isTestEnv && !forceRefresh) {
                const cached = trucksMemoryCache.get(bId);
                if (cached && (now - cached.timestamp < TRUCKS_CACHE_TTL)) {
                    result[bId] = cached.data;
                    continue;
                }
            }
            missingIds.push(bId);
        }

        if (missingIds.length === 0) {
            return result;
        }

        if (missingIds.length === 1) {
            const bId = missingIds[0]!;
            result[bId] = await this.getTrucks(bId, forceRefresh);
            return result;
        }

        // Load local cached trucks for all missingIds in parallel
        const localEntries = await Promise.all(
            missingIds.map(async (bId) => {
                const list = (await dbContext.get<Truck[]>(`wb_trucks_${bId}`)) || [];
                const mapById = new Map<any, Truck>();
                for (const lt of list) {
                    if (lt && lt.id !== undefined && lt.id !== null) {
                        mapById.set(lt.id, lt);
                    }
                }
                return { bId, list, mapById };
            })
        );
        const localMapByBarge = new Map<number, { list: Truck[]; mapById: Map<any, Truck> }>();
        for (const entry of localEntries) {
            localMapByBarge.set(entry.bId, entry);
        }

        const fallbackToLocal = async () => {
            await Promise.all(
                missingIds.map(async (bId) => {
                    const rawLocal = localMapByBarge.get(bId)?.list || [];
                    const { uniqueTrucks, removedIds } = deduplicateBargeTrucks(rawLocal);
                    if (removedIds.length > 0) {
                        await dbContext.set(`wb_trucks_${bId}`, uniqueTrucks);
                    }
                    if (!isTestEnv) {
                        trucksMemoryCache.set(bId, { data: uniqueTrucks, timestamp: Date.now() });
                    }
                    result[bId] = uniqueTrucks;
                })
            );
            return result;
        };

        try {
            const allRows: any[] = [];
            const idChunkSize = 200;
            const pageSize = 1000;
            for (let i = 0; i < missingIds.length; i += idChunkSize) {
                const idChunk = missingIds.slice(i, i + idChunkSize);
                let from = 0;
                while (true) {
                    const { data, error } = await supabase
                        .from('weighbridge_trucks')
                        .select('*')
                        .in('barge_id', idChunk)
                        .order('created_at', { ascending: true })
                        .order('id', { ascending: true })
                        .range(from, from + pageSize - 1);

                    if (error) {
                        console.warn('Supabase batch fetch trucks failed, loading locally:', error);
                        return await fallbackToLocal();
                    }
                    if (!data || data.length === 0) {
                        break;
                    }
                    allRows.push(...data);
                    if (data.length < pageSize) {
                        break;
                    }
                    from += data.length;
                }
            }

            const groupedRaw = new Map<number, any[]>();
            for (const bId of missingIds) {
                groupedRaw.set(bId, []);
            }
            for (const row of allRows) {
                const bId = Number(row.barge_id);
                const list = groupedRaw.get(bId);
                if (list) {
                    list.push(row);
                }
            }

            const idsToRemoveFromRemote: any[] = [];
            await Promise.all(
                missingIds.map(async (bId) => {
                    const rows = groupedRaw.get(bId) || [];
                    const localById = localMapByBarge.get(bId)?.mapById || new Map<any, Truck>();
                    const formatted: Truck[] = rows.map((t: any) => {
                        const prev = localById.get(t.id);
                        return {
                            id: t.id,
                            barge_id: t.barge_id,
                            ticketNo: t.ticket_no,
                            sourceTicketNo: prev?.sourceTicketNo || '',
                            plateNumber: t.plate_number,
                            driver: t.driver || '',
                            weight1: Number(t.weight_1),
                            weight2: Number(t.weight_2),
                            weightNet: Number(t.weight_net),
                            dateIn: t.date_in || '',
                            dateOut: t.date_out || '',
                            note: t.note || '',
                            created_at: t.created_at,
                            ...(prev?.yard ? { yard: prev.yard } : {})
                        };
                    });

                    const { uniqueTrucks, removedIds } = deduplicateBargeTrucks(formatted);
                    await dbContext.set(`wb_trucks_${bId}`, uniqueTrucks);
                    if (!isTestEnv) {
                        trucksMemoryCache.set(bId, { data: uniqueTrucks, timestamp: Date.now() });
                    }
                    result[bId] = uniqueTrucks;
                    if (removedIds.length > 0) {
                        idsToRemoveFromRemote.push(...removedIds);
                    }
                })
            );

            if (idsToRemoveFromRemote.length > 0) {
                try {
                    await supabase
                        .from('weighbridge_trucks')
                        .delete()
                        .in('id', idsToRemoveFromRemote);
                } catch (_) {}
            }

            return result;
        } catch (e) {
            console.warn('Supabase offline during batch fetch trucks, loading locally:', e);
            return await fallbackToLocal();
        }
    },

    /**
     * Delete all trucks for a barge (used when overwriting)
     */
    async deleteAllTrucksForBarge(bargeId: number): Promise<boolean> {
        invalidateTrucksCache(bargeId);
        await dbContext.delete(`wb_trucks_${bargeId}`);
        try {
            const { error } = await supabase
                .from('weighbridge_trucks')
                .delete()
                .eq('barge_id', bargeId);
            if (error) {
                console.warn('Supabase delete all trucks for barge failed:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, deleted all trucks locally:', e);
            return true;
        }
    },

    /**
     * Upsert multiple trucks (used in Excel import or bulk edits)
     */
    async saveTrucks(bargeId: number, trucks: any[]): Promise<boolean> {
        const { uniqueTrucks, removedIds } = deduplicateBargeTrucks(trucks);
        await dbContext.set(`wb_trucks_${bargeId}`, uniqueTrucks);
        if (!isTestEnv) {
            trucksMemoryCache.set(Number(bargeId), { data: uniqueTrucks, timestamp: Date.now() });
        }

        try {
            if (removedIds.length > 0) {
                const { error: delError } = await supabase
                    .from('weighbridge_trucks')
                    .delete()
                    .eq('barge_id', bargeId)
                    .in('id', removedIds);
                if (delError) {
                    console.warn('Supabase delete duplicate trucks in saveTrucks failed:', delError);
                }
            }

            if (uniqueTrucks.length === 0) return true;

            const dbTrucks = uniqueTrucks.map(t => ({
                id: t.id,
                barge_id: bargeId,
                ticket_no: t.ticketNo,
                plate_number: t.plateNumber,
                driver: t.driver || null,
                weight_1: t.weight1,
                weight_2: t.weight2,
                weight_net: t.weightNet,
                date_in: t.dateIn || null,
                date_out: t.dateOut || null,
                note: t.note || null
            }));

            const chunkSize = 500;
            for (let i = 0; i < dbTrucks.length; i += chunkSize) {
                const chunk = dbTrucks.slice(i, i + chunkSize);
                const { error } = await supabase
                    .from('weighbridge_trucks')
                    .upsert(chunk);

                if (error) {
                    console.warn(`Supabase save trucks chunk ${i}-${i + chunkSize} failed:`, error);
                }
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, saved trucks locally:', e);
            return true;
        }
    },

    /**
     * Save or update a single truck
     */
    async saveSingleTruck(bargeId: number, truck: any): Promise<boolean> {
        const localTrucks = (await dbContext.get<Truck[]>(`wb_trucks_${bargeId}`)) || [];
        const index = localTrucks.findIndex(t => t.id === truck.id);
        if (index !== -1) {
            localTrucks[index] = { ...truck, barge_id: bargeId };
        } else {
            localTrucks.push({ ...truck, barge_id: bargeId });
        }
        await dbContext.set(`wb_trucks_${bargeId}`, localTrucks);
        if (!isTestEnv) {
            trucksMemoryCache.set(Number(bargeId), { data: localTrucks, timestamp: Date.now() });
        }

        try {
            const dbTruck = {
                id: truck.id,
                barge_id: bargeId,
                ticket_no: truck.ticketNo,
                plate_number: truck.plateNumber,
                driver: truck.driver || null,
                weight_1: truck.weight1,
                weight_2: truck.weight2,
                weight_net: truck.weightNet,
                date_in: truck.dateIn || null,
                date_out: truck.dateOut || null,
                note: truck.note || null
            };

            const { error } = await supabase
                .from('weighbridge_trucks')
                .upsert([dbTruck]);

            if (error) {
                console.warn('Supabase save single truck failed, kept local change:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, saved single truck locally:', e);
            return true;
        }
    },

    /**
     * Delete a single truck
     */
    async deleteTruck(id: number): Promise<boolean> {
        invalidateTrucksCache();
        const localVessels = await getLocalVessels();
        const bargeIds: number[] = [];
        for (const vessel of localVessels) {
            if (vessel.barges) {
                vessel.barges.forEach(b => bargeIds.push(b.id));
            }
        }
        
        const allLocalLists = await Promise.all(
            bargeIds.map(async (bargeId) => ({
                bargeId,
                localTrucks: await dbContext.get<Truck[]>(`wb_trucks_${bargeId}`)
            }))
        );
        for (const { bargeId, localTrucks } of allLocalLists) {
            if (localTrucks) {
                const initialLength = localTrucks.length;
                const updated = localTrucks.filter(t => t.id !== id);
                if (updated.length !== initialLength) {
                    await dbContext.set(`wb_trucks_${bargeId}`, updated);
                    break;
                }
            }
        }

        try {
            const { error } = await supabase
                .from('weighbridge_trucks')
                .delete()
                .eq('id', id);

            if (error) {
                console.warn('Supabase delete truck failed, kept local deletion:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, deleted truck locally:', e);
            return true;
        }
    },

    /**
     * Clear all trucks for a specific barge
     */
    async clearBargeTrucks(bargeId: number): Promise<boolean> {
        await dbContext.set(`wb_trucks_${bargeId}`, []);
        if (!isTestEnv) {
            trucksMemoryCache.set(Number(bargeId), { data: [], timestamp: Date.now() });
        }

        try {
            const { error } = await supabase
                .from('weighbridge_trucks')
                .delete()
                .eq('barge_id', bargeId);

            if (error) {
                console.warn('Supabase clear trucks failed, cleared locally:', error);
            }
            return true;
        } catch (e) {
            console.warn('Supabase offline, cleared trucks locally:', e);
            return true;
        }
    },

    /**
     * Kiểm tra xem số phiếu cân có đang nằm trong sà lan nào bị khóa (locked) ở Báo cáo lô hàng không
     */
    async findLockedBargesForTicket(ticketNo?: string): Promise<string[]> {
        const cleanTicket = String(ticketNo || '').trim();
        if (!cleanTicket) return [];
        try {
            const { data, error } = await supabase
                .from('weighbridge_trucks')
                .select('barge_id')
                .eq('ticket_no', cleanTicket);
            if (error || !data || data.length === 0) return [];

            const bargeIdSet = new Set<number>(data.map((r: any) => Number(r.barge_id)).filter(Boolean));
            if (bargeIdSet.size === 0) return [];

            const vessels = await this.getVessels();
            const lockedNames: string[] = [];
            for (const v of vessels) {
                for (const b of v.barges || []) {
                    if (bargeIdSet.has(Number(b.id)) && b.config?.locked) {
                        lockedNames.push(`${b.name}${v.name ? ` (${v.name})` : ''}`);
                    }
                }
            }
            return lockedNames;
        } catch {
            return [];
        }
    },

    /**
     * Đồng bộ thay đổi (Sửa / Xóa) một phiếu cân từ Sổ theo dõi sang Báo cáo lô hàng (weighbridge_trucks)
     */
    async syncScaleTicketChange(
        previous: { ticketNo?: string; plateNumber?: string; orderNo?: string } | null,
        next: {
            ticketNo?: string;
            plateNumber?: string;
            orderNo?: string;
            driver?: string;
            weight1?: number;
            weight2?: number;
            weightNet?: number;
            dateIn?: string;
            dateOut?: string;
            note?: string;
            bargeName?: string;
        } | null
    ): Promise<{ updated: number; moved: number; deleted: number }> {
        const result = { updated: 0, moved: 0, deleted: 0 };
        const lookupTicketNos = Array.from(
            new Set(
                [previous?.ticketNo, next?.ticketNo]
                    .map(s => String(s || '').trim())
                    .filter(Boolean)
            )
        );
        if (lookupTicketNos.length === 0) return result;

        try {
            const { data: matchedRows, error } = await supabase
                .from('weighbridge_trucks')
                .select('*')
                .in('ticket_no', lookupTicketNos);

            if (error) {
                console.warn('syncScaleTicketChange query failed:', error.message);
                return result;
            }

            const existingRows = Array.isArray(matchedRows) ? matchedRows : [];

            // Case 1: Delete from Báo cáo lô hàng
            if (!next) {
                for (const row of existingRows) {
                    const ok = await this.deleteTruck(Number(row.id));
                    if (ok) result.deleted++;
                }
                return result;
            }

            // Resolve target barge by next.orderNo (if provided)
            const normalizeOrder = (val?: string) => String(val || '').trim().toUpperCase();
            const nextOrderNorm = normalizeOrder(next.orderNo);
            const prevOrderNorm = normalizeOrder(previous?.orderNo);
            const vessels = await this.getVessels();

            let targetBargeId: number | null = null;
            if (nextOrderNorm) {
                outer: for (const v of vessels) {
                    for (const b of v.barges || []) {
                        const bOrder = normalizeOrder(b.order_no || b.config?.orderNo);
                        if (bOrder && bOrder === nextOrderNorm) {
                            targetBargeId = Number(b.id);
                            break outer;
                        }
                    }
                }
            }

            // Case 2: Update existing truck row(s)
            if (existingRows.length > 0) {
                for (const row of existingRows) {
                    const oldBargeId = Number(row.barge_id);
                    const orderChanged = nextOrderNorm !== prevOrderNorm;
                    const destBargeId = orderChanged && targetBargeId ? targetBargeId : oldBargeId;

                    const updatedTruck = {
                        id: Number(row.id),
                        ticketNo: String(next.ticketNo || row.ticket_no || '').trim(),
                        plateNumber: String(next.plateNumber || row.plate_number || '').trim(),
                        driver: next.driver != null ? next.driver : (row.driver || ''),
                        weight1: next.weight1 != null ? Number(next.weight1) : Number(row.weight_1 || 0),
                        weight2: next.weight2 != null ? Number(next.weight2) : Number(row.weight_2 || 0),
                        weightNet: next.weightNet != null ? Number(next.weightNet) : Number(row.weight_net || 0),
                        dateIn: next.dateIn || row.date_in || null,
                        dateOut: next.dateOut || row.date_out || null,
                        note: next.note != null ? next.note : (row.note || '')
                    };

                    if (destBargeId !== oldBargeId) {
                        // Move truck to new barge: remove from old barge cache & upsert with new barge_id
                        const oldLocal = (await dbContext.get<Truck[]>(`wb_trucks_${oldBargeId}`)) || [];
                        await dbContext.set(
                            `wb_trucks_${oldBargeId}`,
                            oldLocal.filter(t => t.id !== updatedTruck.id)
                        );
                        invalidateTrucksCache(oldBargeId);
                        await this.saveSingleTruck(destBargeId, updatedTruck);
                        result.moved++;
                    } else {
                        await this.saveSingleTruck(oldBargeId, updatedTruck);
                        result.updated++;
                    }
                }
            } else if (targetBargeId) {
                // Case 3: Ticket was not yet in Báo cáo lô hàng, but user added a valid Mã lệnh
                const newTruck = {
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    ticketNo: String(next.ticketNo || '').trim(),
                    plateNumber: String(next.plateNumber || '').trim(),
                    driver: next.driver || '',
                    weight1: Number(next.weight1 || 0),
                    weight2: Number(next.weight2 || 0),
                    weightNet: Number(next.weightNet || 0),
                    dateIn: next.dateIn || null,
                    dateOut: next.dateOut || null,
                    note: next.note || ''
                };
                await this.saveSingleTruck(targetBargeId, newTruck);
                result.moved++;
            }

            return result;
        } catch (err) {
            console.warn('syncScaleTicketChange error:', err);
            return result;
        }
    }
};
