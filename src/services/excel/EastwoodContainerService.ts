import { supabase } from '@/supabase';
import { dbContext } from '@/services/storage/DBContext';
import { SettingsService } from '@/services/storage/SettingsService';
import { WeighbridgeService, type Vessel } from '@/services/weighbridge/WeighbridgeService';
import { COMPANY_LOGO_BASE64 } from './assets/CompanyLogo';
import {
    stripAccents,
    parseToIsoDate,
    parseToTimeStr,
    computeReportDate,
    formatIsoToDmy,
    normalizeWeightToKg,
    normalizeWarehouseId,
    isEastwoodCustomer,
    resolveVesselNameFromBarge,
    type RawWeighbridgeRow
} from '@/services/excel/WarehouseInventoryService';
import type {
    EastwoodContainerFlowType,
    EastwoodContainerEvent,
    EastwoodContainerStatus,
    EastwoodContainerStatusRow,
    EastwoodContainerDailyReportRow,
    EastwoodContainerYardSummary
} from '@/types/excel';

const LOCAL_EVENTS_KEY = 'eastwood_container_events';
const CONTAINER_ISO_RE = /[A-Z]{4}\s*\d{7}/g;

export function isBaselineContainerEvent(ev: EastwoodContainerEvent | null | undefined): boolean {
    if (!ev) return false;
    return String(ev.id || '').startsWith('BASELINE_') || String(ev.soPhieu || '').trim().toUpperCase() === 'TON_DAU';
}

/**
 * Parse a 1-column (or multi-column) CSV/text list of container numbers.
 * Automatically ignores header lines / blank lines, normalizes uppercase, and deduplicates.
 */
export function parseContainerListFromText(text: string): {
    containers: string[];
    duplicateCount: number;
    ignoredCount: number;
} {
    const cleanText = String(text || '').replace(/^\uFEFF/, '');
    const lines = cleanText.split(/\r?\n/);
    const containers: string[] = [];
    const seen = new Set<string>();
    let duplicateCount = 0;
    let ignoredCount = 0;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const extracted = extractContainerNumbers(trimmed);
        if (extracted.length === 0) {
            ignoredCount++;
            continue;
        }
        for (const c of extracted) {
            if (seen.has(c)) {
                duplicateCount++;
            } else {
                seen.add(c);
                containers.push(c);
            }
        }
    }

    return { containers, duplicateCount, ignoredCount };
}

/**
 * Build deterministic baseline container events anchored at cutoffDateIso (default 2026-11-25 23:59:59)
 * so any weighbridge ticket on/after 2026-11-26 naturally supersedes the baseline state.
 */
export function buildBaselineContainerEvents(
    containers: string[],
    targetStatus: EastwoodContainerStatus,
    cutoffDateIso = '2026-11-25'
): EastwoodContainerEvent[] {
    const safeDate = parseToIsoDate(cutoffDateIso) || '2026-11-25';
    const flowType: EastwoodContainerFlowType =
        targetStatus === 'LOADED'
            ? 'HA_CONT'
            : targetStatus === 'RETURNED'
                ? 'TRA_CONT'
                : 'LOAD_CONT';

    const seen = new Set<string>();
    const results: EastwoodContainerEvent[] = [];

    for (const raw of containers) {
        const contNo = normalizeContainerToken(raw);
        if (!contNo || seen.has(contNo)) continue;
        seen.add(contNo);

        results.push({
            id: `BASELINE_${flowType}_${contNo}`,
            flowType,
            containerNo: contNo,
            soPhieu: 'TON_DAU',
            maLenh: '',
            plateNumber: '',
            romoocNo: '',
            sealNo: '',
            boardType: '',
            grossWeightKg: 0,
            tareWeightKg: 0,
            netWeightKg: 0,
            actualDate: safeDate,
            reportDate: safeDate,
            weighInDate: safeDate,
            weighInTime: '',
            weighOutDate: safeDate,
            weighOutTime: '23:59:59',
            eventDatetime: `${safeDate}T23:59:59`,
            bargeInfo: '',
            vesselName: '',
            sourceFactory: '',
            warehouseNote: '',
            remark: 'Tồn đầu kỳ',
            rawNote: contNo,
            customerName: 'EASTWOOD',
            cargoType: targetStatus === 'EMPTY_YARD' ? 'Cont rỗng' : 'Viên Nén Gỗ'
        });
    }

    return results;
}

function normalizeContainerToken(raw: string): string {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
}

/**
 * Extract 1 or more container numbers from a note/cell string.
 * Supports multi-container notes separated by '/', ',', ';', whitespace (e.g. "WHLU2904564/TTLU2975023").
 */
export function extractContainerNumbers(rawText: string | undefined | null): string[] {
    if (!rawText) return [];
    const upper = String(rawText).toUpperCase().trim();
    if (!upper) return [];

    const found: string[] = [];
    const seen = new Set<string>();

    // Pass 1: Match standard ISO 6346 container numbers (4 letters + 7 digits, optional space)
    const matches = upper.match(CONTAINER_ISO_RE);
    if (matches) {
        for (const m of matches) {
            const norm = normalizeContainerToken(m);
            if (norm.length === 11 && !seen.has(norm)) {
                seen.add(norm);
                found.push(norm);
            }
        }
    }

    if (found.length > 0) return found;

    // Pass 2: Fallback for slightly non-standard container codes separated by '/' (e.g. 4 letters + 6..7 digits)
    const parts = upper.split(/[\/,;|\n]+/);
    for (const part of parts) {
        const norm = normalizeContainerToken(part);
        if (/^[A-Z]{4}\d{6,8}$/.test(norm) && !seen.has(norm)) {
            seen.add(norm);
            found.push(norm);
        }
    }

    return found;
}

/**
 * Detect whether the container has wooden boards ("Có ván" / "Không ván")
 * from either Loai Salan (for Hạ Cont) or Tai Xe (for Load Cont).
 */
export function detectBoardType(rawText: string | undefined | null): 'Có ván' | 'Không ván' | '' {
    if (!rawText) return '';
    const clean = stripAccents(String(rawText)).toUpperCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (/\b(KHONG\s*VAN|KO\s*VAN|K\s*VAN)\b/.test(clean)) return 'Không ván';
    if (/\b(CO\s*VAN|VAN)\b/.test(clean)) return 'Có ván';
    return '';
}

/**
 * Determine if a raw weighbridge row belongs to Eastwood's container workflow:
 * - HA_CONT: Nhap + Loai Salan contains "HẠ CONT" (or "BÃI CONT")
 * - TRA_CONT: Xuat + Loai Salan contains "LẤY CONT RỖNG" / "TRẢ CONT" / "CONT RỖNG"
 * - LOAD_CONT: Xuat + Tai Xe contains "VÁN" / "CÓ VÁN" / "KHÔNG VÁN" OR Ghi Chu has ISO container number (and not Kho 1..4 / not TRA_CONT)
 * Strictly scoped to Eastwood customer only.
 */
export function detectEastwoodContainerFlow(row: RawWeighbridgeRow): EastwoodContainerFlowType | null {
    if (!row || !isEastwoodCustomer(row.khachHang)) return null;

    const dir = stripAccents(row.xuatNhap || '').toUpperCase().trim();
    const salan = stripAccents(row.loaiSalan || '').toUpperCase().trim();
    const driver = stripAccents(row.taiXe || '').toUpperCase().trim();
    const conts = extractContainerNumbers(row.ghiChu);
    const boardFromDriver = detectBoardType(row.taiXe);

    // 1. TRẢ CONT RỖNG (Container OUT)
    if (
        salan.includes('LAY CONT RONG') ||
        salan.includes('TRA CONT') ||
        salan.includes('CONT RONG')
    ) {
        return 'TRA_CONT';
    }

    // 2. HẠ CONT HÀNG (Container IN)
    if (dir.includes('NHAP')) {
        if (salan.includes('HA CONT') || salan.includes('BAI CONT')) {
            return 'HA_CONT';
        }
        // Fallback: Nhap without Kho 1..4 but Ghi Chu explicitly contains ISO container number(s)
        if (!normalizeWarehouseId(row.loaiSalan) && conts.length > 0) {
            return 'HA_CONT';
        }
        return null;
    }

    // 3. LOAD CONT LÊN SÀ LAN (Container LOAD)
    if (dir.includes('XUAT')) {
        // If explicitly exported from KHO 1..4, it's bulk warehouse export, not container
        if (normalizeWarehouseId(row.taiXe) || normalizeWarehouseId(row.loaiSalan)) {
            return null;
        }
        if (boardFromDriver !== '' || conts.length > 0) {
            return 'LOAD_CONT';
        }
        if (driver.includes('CONT')) {
            return 'LOAD_CONT';
        }
    }

    return null;
}

function buildEventId(
    flowType: EastwoodContainerFlowType,
    soPhieu: string,
    containerNo: string,
    actualDate: string,
    weighOutTime: string,
    plateNumber: string
): string {
    const cleanSp = String(soPhieu || '').trim().toUpperCase().replace(/[^A-Z0-9/_-]/g, '');
    const cleanCont = normalizeContainerToken(containerNo);
    if (cleanSp) {
        return `${flowType}_${cleanSp}_${cleanCont}`;
    }
    const cleanPlate = String(plateNumber || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return `${flowType}_${cleanPlate}_${cleanCont}_${actualDate}_${weighOutTime || '00:00:00'}`;
}

function splitPlateAndRomooc(rawPlate: string): { plateNumber: string; romoocNo: string } {
    const s = String(rawPlate || '').trim();
    if (!s) return { plateNumber: '', romoocNo: '' };
    if (s.includes('/')) {
        const parts = s.split('/');
        return {
            plateNumber: (parts[0] || '').trim(),
            romoocNo: parts.slice(1).join('/').trim()
        };
    }
    return { plateNumber: s, romoocNo: '' };
}

/**
 * Classify a single raw weighbridge row into 0, 1, or multiple EastwoodContainerEvent records
 * (splits multi-container tickets like "WHLU2904564/TTLU2975023" into separate container rows).
 */
export function classifyEastwoodContainerRow(
    row: RawWeighbridgeRow,
    vessels: Vessel[] = []
): EastwoodContainerEvent[] {
    const flowType = detectEastwoodContainerFlow(row);
    if (!flowType) return [];

    const actualDate = parseToIsoDate(row.ngay2 || row.ngay1);
    const weighOutTime = parseToTimeStr(row.gio2 || row.gio1) || '00:00:00';
    if (!actualDate) return [];

    const reportDate = computeReportDate(actualDate, weighOutTime, true) || actualDate;
    const weighInDate = parseToIsoDate(row.ngay1) || actualDate;
    const weighInTime = parseToTimeStr(row.gio1);
    const eventDatetime = `${actualDate}T${weighOutTime}`;

    const grossKg = normalizeWeightToKg(row.kl1);
    const tareKg = normalizeWeightToKg(row.kl2);
    let netKg = normalizeWeightToKg(row.klHang);
    if (netKg <= 0 && flowType !== 'TRA_CONT' && grossKg > 0 && tareKg > 0) {
        netKg = Math.abs(grossKg - tareKg);
    }
    if (flowType !== 'TRA_CONT' && netKg <= 0) {
        return [];
    }

    const containers = extractContainerNumbers(row.ghiChu);
    const effectiveContainers = containers.length > 0
        ? containers
        : [String(row.ghiChu || '').trim().toUpperCase() || `UNKNOWN_${row.soPhieu || actualDate}`];

    const count = effectiveContainers.length;
    const soPhieu = String(row.soPhieu || '').trim();
    const maLenh = String(row.maLenh || '').trim();
    const { plateNumber, romoocNo } = splitPlateAndRomooc(row.soXe);

    const boardType: 'Có ván' | 'Không ván' | '' =
        flowType === 'HA_CONT'
            ? detectBoardType(row.loaiSalan) || detectBoardType(row.taiXe)
            : flowType === 'LOAD_CONT'
                ? detectBoardType(row.taiXe) || detectBoardType(row.loaiSalan)
                : '';

    const bargeInfo = flowType === 'LOAD_CONT' ? String(row.loaiSalan || '').trim() : '';
    const vesselName = flowType === 'LOAD_CONT'
        ? (String(row.nguonTau || '').trim() || resolveVesselNameFromBarge(bargeInfo, maLenh, vessels))
        : '';

    const sourceFactory = flowType === 'HA_CONT' ? String(row.taiXe || '').trim() : '';
    const warehouseNote = flowType === 'HA_CONT' ? String(row.loaiSalan || '').trim() : '';

    const events: EastwoodContainerEvent[] = [];
    let remainingNet = netKg;

    effectiveContainers.forEach((contNo, idx) => {
        let contNetKg = 0;
        if (flowType === 'TRA_CONT') {
            contNetKg = 0;
        } else if (count === 1) {
            contNetKg = netKg;
        } else if (idx === count - 1) {
            contNetKg = Math.max(0, remainingNet);
        } else {
            contNetKg = Math.round(netKg / count);
            remainingNet -= contNetKg;
        }

        const id = buildEventId(flowType, soPhieu, contNo, actualDate, weighOutTime, plateNumber);
        events.push({
            id,
            flowType,
            containerNo: contNo,
            soPhieu,
            maLenh,
            plateNumber,
            romoocNo,
            sealNo: '',
            boardType,
            grossWeightKg: count === 1 ? grossKg : Math.round(grossKg / count),
            tareWeightKg: count === 1 ? tareKg : Math.round(tareKg / count),
            netWeightKg: contNetKg,
            actualDate,
            reportDate,
            weighInDate,
            weighInTime,
            weighOutDate: actualDate,
            weighOutTime,
            eventDatetime,
            bargeInfo,
            vesselName,
            sourceFactory,
            warehouseNote,
            remark: '',
            rawNote: String(row.ghiChu || '').trim(),
            customerName: String(row.khachHang || 'EASTWOOD').trim() || 'EASTWOOD',
            cargoType: String(row.loaiHang || 'Viên Nén Gỗ').trim()
        });
    });

    return events;
}

/**
 * Compute Container Status Table (Sheet TRẠNG THÁI) using ACTUAL datetime (`eventDatetime`).
 * Matches the Excel MAXIFS logic: compares latest Hạ Cont vs latest Load Cont vs latest Trả Cont.
 */
export function computeContainerStatuses(
    events: EastwoodContainerEvent[]
): { rows: EastwoodContainerStatusRow[]; summary: EastwoodContainerYardSummary } {
    const byCont = new Map<string, EastwoodContainerEvent[]>();
    for (const ev of events) {
        const key = normalizeContainerToken(ev.containerNo);
        if (!key) continue;
        const list = byCont.get(key);
        if (list) list.push(ev);
        else byCont.set(key, [ev]);
    }

    const rows: EastwoodContainerStatusRow[] = [];
    let loadedCount = 0;
    let emptyCount = 0;
    let returnedCount = 0;

    for (const [contNo, list] of byCont.entries()) {
        // Sort ascending by actual eventDatetime
        const sorted = [...list].sort((a, b) => (a.eventDatetime || '').localeCompare(b.eventDatetime || ''));

        let latestHa: EastwoodContainerEvent | null = null;
        let latestLoad: EastwoodContainerEvent | null = null;
        let latestTra: EastwoodContainerEvent | null = null;
        let haCount = 0;

        for (const ev of sorted) {
            if (ev.flowType === 'HA_CONT') {
                latestHa = ev;
                haCount++;
            } else if (ev.flowType === 'LOAD_CONT') {
                latestLoad = ev;
            } else if (ev.flowType === 'TRA_CONT') {
                latestTra = ev;
            }
        }

        const dtHa = latestHa?.eventDatetime || '';
        const dtLoad = latestLoad?.eventDatetime || '';
        const dtTra = latestTra?.eventDatetime || '';

        // Compare latest actual datetime among the 3 flows
        // Tie-break priority if exact same timestamp: TRA_CONT > LOAD_CONT > HA_CONT
        let latestEv: EastwoodContainerEvent = sorted[sorted.length - 1]!;
        let status: EastwoodContainerStatus = 'LOADED';
        let statusLabel = 'Cont có hàng';

        if (dtTra && dtTra >= dtLoad && dtTra >= dtHa) {
            status = 'RETURNED';
            statusLabel = 'Đã hoàn tất';
            latestEv = latestTra!;
            returnedCount++;
        } else if (dtLoad && dtLoad >= dtHa && dtLoad >= dtTra) {
            status = 'EMPTY_YARD';
            statusLabel = 'Đang nằm bãi (đã xá)';
            latestEv = latestLoad!;
            emptyCount++;
        } else {
            status = 'LOADED';
            statusLabel = 'Cont có hàng';
            latestEv = latestHa || sorted[sorted.length - 1]!;
            loadedCount++;
        }

        // Detect minor sequence anomalies for operator visibility (skip baseline opening records)
        let hasWarning = false;
        let warningText = '';
        if (status === 'EMPTY_YARD' && !dtHa && !isBaselineContainerEvent(latestLoad)) {
            hasWarning = true;
            warningText = 'Đã Load nhưng chưa có phiếu Hạ Cont';
        } else if (status === 'RETURNED' && !isBaselineContainerEvent(latestTra)) {
            if (!dtHa && !dtLoad) {
                hasWarning = true;
                warningText = 'Trả cont rỗng chưa có lịch sử trên bãi';
            } else if (dtHa && (!dtLoad || dtLoad < dtHa)) {
                hasWarning = true;
                warningText = 'Trả cont rỗng khi chưa ghi nhận Load Cont';
            }
        }

        const latestBoard =
            latestEv.boardType ||
            latestLoad?.boardType ||
            latestHa?.boardType ||
            '';

        rows.push({
            containerNo: contNo,
            latestHaContDatetime: dtHa,
            latestLoadContDatetime: dtLoad,
            latestTraContDatetime: dtTra,
            status,
            statusLabel,
            latestEventDatetime: latestEv.eventDatetime || '',
            latestActualDate: latestEv.actualDate || '',
            latestBoardType: latestBoard,
            latestVesselName: latestLoad?.vesselName || '',
            latestBargeInfo: latestLoad?.bargeInfo || '',
            latestPlateNumber: latestEv.plateNumber || '',
            latestNetWeightKg: latestLoad?.netWeightKg || latestHa?.netWeightKg || 0,
            cycleCount: Math.max(haCount, 1),
            hasWarning,
            warningText
        });
    }

    // Sort: Cont có hàng first, then Cont rỗng, then Đã trả; within group sort newest first
    const statusOrder: Record<EastwoodContainerStatus, number> = {
        LOADED: 0,
        EMPTY_YARD: 1,
        RETURNED: 2
    };
    rows.sort((a, b) => {
        if (statusOrder[a.status] !== statusOrder[b.status]) {
            return statusOrder[a.status] - statusOrder[b.status];
        }
        return (b.latestEventDatetime || '').localeCompare(a.latestEventDatetime || '');
    });

    return {
        rows,
        summary: {
            loadedCount,
            emptyCount,
            returnedCount,
            totalTracked: rows.length
        }
    };
}

/**
 * Compute Daily Container Report (Sheet REPORT) grouped by SHIFT REPORT DATE (`reportDate`, 06:00 AM cutoff).
 */
export function computeContainerDailyReport(
    events: EastwoodContainerEvent[],
    options?: { fromDate?: string; toDate?: string }
): {
    rows: EastwoodContainerDailyReportRow[];
    totalIn: number;
    totalOut: number;
    totalLoad: number;
    totalHaWeightKg: number;
    totalLoadWeightKg: number;
} {
    const byDate = new Map<string, EastwoodContainerDailyReportRow>();

    for (const ev of events) {
        if (isBaselineContainerEvent(ev)) continue;
        const d = ev.reportDate || ev.actualDate;
        if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
        if (options?.fromDate && d < options.fromDate) continue;
        if (options?.toDate && d > options.toDate) continue;

        let row = byDate.get(d);
        if (!row) {
            row = {
                reportDate: d,
                displayDate: formatIsoToDmy(d),
                containerIn: 0,
                containerOut: 0,
                containerLoad: 0,
                haWeightKg: 0,
                loadWeightKg: 0,
                loadWeightTons: 0
            };
            byDate.set(d, row);
        }

        if (ev.flowType === 'HA_CONT') {
            row.containerIn += 1;
            row.haWeightKg += Number(ev.netWeightKg) || 0;
        } else if (ev.flowType === 'TRA_CONT') {
            row.containerOut += 1;
        } else if (ev.flowType === 'LOAD_CONT') {
            row.containerLoad += 1;
            row.loadWeightKg += Number(ev.netWeightKg) || 0;
        }
    }

    const rows = Array.from(byDate.values()).sort((a, b) => b.reportDate.localeCompare(a.reportDate));
    let totalIn = 0;
    let totalOut = 0;
    let totalLoad = 0;
    let totalHaWeightKg = 0;
    let totalLoadWeightKg = 0;

    for (const r of rows) {
        r.loadWeightTons = Math.round((r.loadWeightKg / 1000) * 1000) / 1000;
        totalIn += r.containerIn;
        totalOut += r.containerOut;
        totalLoad += r.containerLoad;
        totalHaWeightKg += r.haWeightKg;
        totalLoadWeightKg += r.loadWeightKg;
    }

    return {
        rows,
        totalIn,
        totalOut,
        totalLoad,
        totalHaWeightKg,
        totalLoadWeightKg
    };
}

function unwrapExcelCell(val: any): any {
    if (val === null || val === undefined) return '';
    if (typeof val === 'object') {
        if (val instanceof Date) return val;
        if ('result' in val) return val.result ?? '';
        if ('richText' in val && Array.isArray(val.richText)) {
            return val.richText.map((t: any) => t?.text || '').join('');
        }
        if ('text' in val) return val.text ?? '';
    }
    return val;
}

function extractExcelDateTimeParts(rawDate: any, rawTime: any, rawDatetime: any): {
    actualDate: string;
    timeStr: string;
    eventDatetime: string;
} {
    let actualDate = parseToIsoDate(rawDate);
    let timeStr = parseToTimeStr(rawTime);

    if (rawDatetime instanceof Date && !isNaN(rawDatetime.getTime())) {
        const y = rawDatetime.getUTCFullYear();
        if (y >= 2000 && y <= 2100) {
            const m = String(rawDatetime.getUTCMonth() + 1).padStart(2, '0');
            const d = String(rawDatetime.getUTCDate()).padStart(2, '0');
            const hh = String(rawDatetime.getUTCHours()).padStart(2, '0');
            const mm = String(rawDatetime.getUTCMinutes()).padStart(2, '0');
            const ss = String(rawDatetime.getUTCSeconds()).padStart(2, '0');
            if (!actualDate) actualDate = `${y}-${m}-${d}`;
            if (!timeStr || timeStr === '00:00:00') timeStr = `${hh}:${mm}:${ss}`;
        }
    } else if (typeof rawDatetime === 'string' && rawDatetime.trim()) {
        if (!actualDate) actualDate = parseToIsoDate(rawDatetime);
        if (!timeStr) timeStr = parseToTimeStr(rawDatetime);
    }

    const safeTime = timeStr || '00:00:00';
    return {
        actualDate,
        timeStr: safeTime,
        eventDatetime: actualDate ? `${actualDate}T${safeTime}` : ''
    };
}

function mapEventToDbRow(ev: EastwoodContainerEvent): Record<string, any> {
    return {
        id: ev.id,
        flow_type: ev.flowType,
        container_no: ev.containerNo,
        so_phieu: ev.soPhieu || '',
        ma_lenh: ev.maLenh || '',
        plate_number: ev.plateNumber || '',
        romooc_no: ev.romoocNo || '',
        seal_no: ev.sealNo || '',
        board_type: ev.boardType || '',
        gross_weight_kg: Number(ev.grossWeightKg) || 0,
        tare_weight_kg: Number(ev.tareWeightKg) || 0,
        net_weight_kg: Number(ev.netWeightKg) || 0,
        actual_date: ev.actualDate,
        report_date: ev.reportDate,
        weigh_in_date: ev.weighInDate || '',
        weigh_in_time: ev.weighInTime || '',
        weigh_out_date: ev.weighOutDate || ev.actualDate,
        weigh_out_time: ev.weighOutTime || '00:00:00',
        event_datetime: ev.eventDatetime,
        barge_info: ev.bargeInfo || '',
        vessel_name: ev.vesselName || '',
        source_factory: ev.sourceFactory || '',
        warehouse_note: ev.warehouseNote || '',
        remark: ev.remark || '',
        raw_note: ev.rawNote || '',
        customer_name: ev.customerName || 'EASTWOOD',
        cargo_type: ev.cargoType || ''
    };
}

function mapDbRowToEvent(row: any): EastwoodContainerEvent {
    return {
        id: String(row.id || ''),
        flowType: row.flow_type as EastwoodContainerFlowType,
        containerNo: String(row.container_no || '').toUpperCase(),
        soPhieu: String(row.so_phieu || ''),
        maLenh: String(row.ma_lenh || ''),
        plateNumber: String(row.plate_number || ''),
        romoocNo: String(row.romooc_no || ''),
        sealNo: String(row.seal_no || ''),
        boardType: (row.board_type || '') as 'Có ván' | 'Không ván' | '',
        grossWeightKg: Number(row.gross_weight_kg) || 0,
        tareWeightKg: Number(row.tare_weight_kg) || 0,
        netWeightKg: Number(row.net_weight_kg) || 0,
        actualDate: String(row.actual_date || ''),
        reportDate: String(row.report_date || row.actual_date || ''),
        weighInDate: String(row.weigh_in_date || ''),
        weighInTime: String(row.weigh_in_time || ''),
        weighOutDate: String(row.weigh_out_date || row.actual_date || ''),
        weighOutTime: String(row.weigh_out_time || '00:00:00'),
        eventDatetime: String(row.event_datetime || `${row.actual_date || ''}T${row.weigh_out_time || '00:00:00'}`),
        bargeInfo: String(row.barge_info || ''),
        vesselName: String(row.vessel_name || ''),
        sourceFactory: String(row.source_factory || ''),
        warehouseNote: String(row.warehouse_note || ''),
        remark: String(row.remark || ''),
        rawNote: String(row.raw_note || ''),
        customerName: String(row.customer_name || 'EASTWOOD'),
        cargoType: String(row.cargo_type || ''),
        createdAt: row.created_at
    };
}

export type ContainerReportSheetKey = 'haCont' | 'loadCont' | 'traCont' | 'report' | 'status';

export interface ContainerReportColumnMeta {
    key: string;
    uiLabel: string;
    excelHeader: string;
    width: number;
    requiredForFormula?: boolean;
}

export interface ContainerReportColumnItem {
    key: string;
    enabled: boolean;
}

export interface ContainerReportTemplateConfig {
    sheets: Record<ContainerReportSheetKey, ContainerReportColumnItem[]>;
    updatedAt?: string;
    updatedBy?: string;
}

const LOCAL_REPORT_TEMPLATE_KEY = 'eastwood_container_report_template';
const SETTINGS_REPORT_TEMPLATE_FIELD = 'eastwood_container_report_template';

export const CONTAINER_REPORT_DEFAULT_COLUMNS: Record<ContainerReportSheetKey, ContainerReportColumnMeta[]> = {
    haCont: [
        { key: 'no', uiLabel: 'STT (No.)', excelHeader: 'No.', width: 7 },
        { key: 'soPhieu', uiLabel: 'Số Phiếu', excelHeader: 'Số Phiếu', width: 14 },
        { key: 'actualDate', uiLabel: 'Ngày thực tế', excelHeader: 'Ngày thực tế', width: 14, requiredForFormula: true },
        { key: 'reportDate', uiLabel: 'Ngày báo cáo ca (Date)', excelHeader: 'Date', width: 14, requiredForFormula: true },
        { key: 'plateNumber', uiLabel: 'Biển số xe (Truck No.)', excelHeader: 'Truck No.', width: 15 },
        { key: 'romoocNo', uiLabel: 'Số Rơ-moóc (Romooc)', excelHeader: 'Romooc', width: 14 },
        { key: 'containerNo', uiLabel: 'Số Container', excelHeader: 'Container1No.', width: 16 },
        { key: 'sealNo', uiLabel: 'Số Seal', excelHeader: 'Seal1No.', width: 13 },
        { key: 'netWeightKg', uiLabel: 'Khối lượng hàng (kgs)', excelHeader: 'Cargo weight (kgs)', width: 18 },
        { key: 'weighInTime', uiLabel: 'Giờ vào (Truck in)', excelHeader: 'Truck in', width: 11 },
        { key: 'weighOutTime', uiLabel: 'Giờ ra (Truck out)', excelHeader: 'Truck out', width: 11, requiredForFormula: true },
        { key: 'warehouse', uiLabel: 'Kho / Nhà máy', excelHeader: 'Kho', width: 20 },
        { key: 'boardType', uiLabel: 'Ván (Có ván / Không ván)', excelHeader: 'Ván', width: 13 },
        { key: 'remark', uiLabel: 'Ghi chú (REMARKS)', excelHeader: 'REMARKS', width: 22 },
        { key: 'datetime', uiLabel: 'Ngày giờ đầy đủ (Datetime)', excelHeader: 'Datetime', width: 20 }
    ],
    loadCont: [
        { key: 'no', uiLabel: 'STT', excelHeader: 'STT', width: 7 },
        { key: 'reportDate', uiLabel: 'Ngày báo cáo ca (Date)', excelHeader: 'Date', width: 14, requiredForFormula: true },
        { key: 'soPhieu', uiLabel: 'Số Phiếu (No ID.)', excelHeader: 'No ID.', width: 14 },
        { key: 'plateNumber', uiLabel: 'Biển số xe (Truck No.)', excelHeader: 'Truck No.', width: 15 },
        { key: 'containerNo', uiLabel: 'Số Container (ContainerID)', excelHeader: 'ContainerID', width: 16 },
        { key: 'sealNo', uiLabel: 'Số Seal', excelHeader: 'Số Seal', width: 12 },
        { key: 'grossWeightKg', uiLabel: 'Tổng TL (Total weight)', excelHeader: 'Total weight', width: 14 },
        { key: 'tareWeightKg', uiLabel: 'TL xe (Truck weight)', excelHeader: 'Truck weight', width: 14 },
        { key: 'netWeightKg', uiLabel: 'TL hàng (weight)', excelHeader: 'weight', width: 14, requiredForFormula: true },
        { key: 'actualDate', uiLabel: 'Ngày thực tế', excelHeader: 'Date (Thực tế)', width: 15, requiredForFormula: true },
        { key: 'weighInTime', uiLabel: 'Giờ vào (Truck in)', excelHeader: 'Truck in', width: 11 },
        { key: 'weighOutTime', uiLabel: 'Giờ ra (Truck out)', excelHeader: 'Truck out', width: 11, requiredForFormula: true },
        { key: 'bargeInfo', uiLabel: 'Sà lan (Barge)', excelHeader: 'Barge', width: 32 },
        { key: 'vesselName', uiLabel: 'Tàu mẹ (Vessel)', excelHeader: 'Vessel', width: 20 },
        { key: 'remark', uiLabel: 'Ghi chú / Ván (Remarks)', excelHeader: 'Remarks', width: 22 },
        { key: 'datetime', uiLabel: 'Ngày giờ đầy đủ (Datetime)', excelHeader: 'Datetime', width: 20 }
    ],
    traCont: [
        { key: 'no', uiLabel: 'STT (No)', excelHeader: 'No', width: 7 },
        { key: 'reportDate', uiLabel: 'Ngày báo cáo ca (Date)', excelHeader: 'Date', width: 14, requiredForFormula: true },
        { key: 'soPhieu', uiLabel: 'Số Phiếu (ID)', excelHeader: 'ID', width: 14 },
        { key: 'plateNumber', uiLabel: 'Biển số xe (Truck No.)', excelHeader: 'Truck No.', width: 22 },
        { key: 'actualDate', uiLabel: 'Ngày thực tế', excelHeader: 'Date (Thực tế)', width: 15, requiredForFormula: true },
        { key: 'weighInTime', uiLabel: 'Giờ vào (Truck in)', excelHeader: 'Truck in', width: 11 },
        { key: 'weighOutTime', uiLabel: 'Giờ ra (Truck out)', excelHeader: 'Truck out', width: 11, requiredForFormula: true },
        { key: 'containerNo', uiLabel: 'Số Container', excelHeader: 'ContainerNo.', width: 16 },
        { key: 'datetime', uiLabel: 'Ngày giờ đầy đủ (Datetime)', excelHeader: 'Datetime', width: 20 }
    ],
    report: [
        { key: 'reportDate', uiLabel: 'Ngày báo cáo ca (Date)', excelHeader: 'Date', width: 16, requiredForFormula: true },
        { key: 'containerIn', uiLabel: 'Số Cont Hạ (Container IN)', excelHeader: 'Container IN', width: 18 },
        { key: 'containerOut', uiLabel: 'Số Cont Trả (Container OUT)', excelHeader: 'Container OUT', width: 18 },
        { key: 'containerLoad', uiLabel: 'Số Cont Load (CONTAINER LOAD)', excelHeader: 'CONTAINER LOAD', width: 20 },
        { key: 'loadWeightKg', uiLabel: 'Khối lượng Load Sà lan (kg)', excelHeader: 'KL LOAD SALAN', width: 22 }
    ],
    status: [
        { key: 'no', uiLabel: 'STT', excelHeader: 'STT', width: 7 },
        { key: 'containerNo', uiLabel: 'Số Container', excelHeader: 'ContainerNo.', width: 17 },
        { key: 'haContTime', uiLabel: 'Thời điểm Hạ cont', excelHeader: 'Hạ cont', width: 22 },
        { key: 'loadContTime', uiLabel: 'Thời điểm Load cont', excelHeader: 'Load cont', width: 22 },
        { key: 'traContTime', uiLabel: 'Thời điểm Trả cont', excelHeader: 'Trả cont', width: 22 },
        { key: 'statusLabel', uiLabel: 'Trạng thái cont', excelHeader: 'Trạng thái cont', width: 24, requiredForFormula: true },
        { key: 'extraInfo', uiLabel: 'Ván / Tàu mẹ', excelHeader: 'Ván / Tàu', width: 26 }
    ]
};

function normalizeSheetColumnItems(
    sheetKey: ContainerReportSheetKey,
    savedItems?: ContainerReportColumnItem[]
): ContainerReportColumnItem[] {
    const defaults = CONTAINER_REPORT_DEFAULT_COLUMNS[sheetKey];
    if (!savedItems || savedItems.length === 0) {
        return defaults.map(d => ({ key: d.key, enabled: true }));
    }
    const defaultSet = new Set(defaults.map(d => d.key));
    const seen = new Set<string>();
    const out: ContainerReportColumnItem[] = [];
    for (const item of savedItems) {
        if (!item?.key || !defaultSet.has(item.key) || seen.has(item.key)) continue;
        seen.add(item.key);
        out.push({ key: item.key, enabled: item.enabled !== false });
    }
    for (const def of defaults) {
        if (!seen.has(def.key)) {
            out.push({ key: def.key, enabled: true });
        }
    }
    if (!out.some(c => c.enabled) && out.length > 0) {
        out[0]!.enabled = true;
    }
    return out;
}

export function normalizeContainerReportTemplate(
    raw?: Partial<ContainerReportTemplateConfig> | null
): ContainerReportTemplateConfig {
    return {
        sheets: {
            haCont: normalizeSheetColumnItems('haCont', raw?.sheets?.haCont),
            loadCont: normalizeSheetColumnItems('loadCont', raw?.sheets?.loadCont),
            traCont: normalizeSheetColumnItems('traCont', raw?.sheets?.traCont),
            report: normalizeSheetColumnItems('report', raw?.sheets?.report),
            status: normalizeSheetColumnItems('status', raw?.sheets?.status)
        },
        updatedAt: raw?.updatedAt,
        updatedBy: raw?.updatedBy
    };
}

function colIndexToLetter(col1Based: number): string {
    let n = Math.max(1, Math.floor(col1Based));
    let letters = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        letters = String.fromCharCode(65 + rem) + letters;
        n = Math.floor((n - 1) / 26);
    }
    return letters;
}

export interface ContainerExportOptions {
    fromDate?: string;
    toDate?: string;
    sheets?: {
        haCont?: boolean;
        loadCont?: boolean;
        traCont?: boolean;
        report?: boolean;
        status?: boolean;
    };
    boardFilter?: 'ALL' | 'Có ván' | 'Không ván';
    statusFilter?: 'ALL' | EastwoodContainerStatus;
    columnTemplate?: ContainerReportTemplateConfig;
}

export function formatEventDatetimeDisplay(isoDt: string | undefined | null): string {
    if (!isoDt) return '-';
    const parts = isoDt.split('T');
    if (parts.length < 2) return formatIsoToDmy(isoDt);
    return `${formatIsoToDmy(parts[0]!)} ${parts[1]!.slice(0, 8)}`;
}

export interface UnknownContainerSuggestion {
    containerNo: string;
    status: EastwoodContainerStatus;
    statusLabel: string;
    distance: number;
}

export interface UnknownContainerReviewItem {
    eventIndex: number;
    originalContainerNo: string;
    editedContainerNo: string;
    flowType: EastwoodContainerFlowType;
    soPhieu: string;
    plateNumber: string;
    actualDate: string;
    suggestions: UnknownContainerSuggestion[];
}

function levenshteinDistanceBounded(a: string, b: string, maxDist = 2): number {
    if (a === b) return 0;
    const lenA = a.length;
    const lenB = b.length;
    if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;

    let prev = new Array<number>(lenB + 1);
    let curr = new Array<number>(lenB + 1);
    for (let j = 0; j <= lenB; j++) prev[j] = j;

    for (let i = 1; i <= lenA; i++) {
        curr[0] = i;
        let rowMin = i;
        const chA = a.charCodeAt(i - 1);
        for (let j = 1; j <= lenB; j++) {
            const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
            const val = Math.min(
                prev[j]! + 1,
                curr[j - 1]! + 1,
                prev[j - 1]! + cost
            );
            curr[j] = val;
            if (val < rowMin) rowMin = val;
        }
        if (rowMin > maxDist) return maxDist + 1;
        const tmp = prev;
        prev = curr;
        curr = tmp;
    }
    return prev[lenB]!;
}

/**
 * Find incoming container events whose containerNo does not exist in existingEvents yet,
 * and attach up to 3 fuzzy suggestions (edit distance <= 2) prioritized by expected yard status.
 */
export function findUnknownContainerEvents(
    incomingEvents: EastwoodContainerEvent[],
    existingEvents: EastwoodContainerEvent[]
): UnknownContainerReviewItem[] {
    if (!incomingEvents || incomingEvents.length === 0) return [];
    if (!existingEvents || existingEvents.length === 0) return [];

    const { rows: knownRows } = computeContainerStatuses(existingEvents);
    if (knownRows.length === 0) return [];

    const knownSet = new Set<string>(knownRows.map(r => normalizeContainerToken(r.containerNo)));
    const expectedStatusByFlow: Record<EastwoodContainerFlowType, EastwoodContainerStatus> = {
        HA_CONT: 'RETURNED',
        LOAD_CONT: 'LOADED',
        TRA_CONT: 'EMPTY_YARD'
    };

    const items: UnknownContainerReviewItem[] = [];
    incomingEvents.forEach((ev, idx) => {
        const contNo = normalizeContainerToken(ev.containerNo);
        if (!contNo || knownSet.has(contNo)) return;

        const preferredStatus = expectedStatusByFlow[ev.flowType];
        const candidates: UnknownContainerSuggestion[] = [];
        for (const kr of knownRows) {
            const dist = levenshteinDistanceBounded(contNo, kr.containerNo, 2);
            if (dist <= 2) {
                candidates.push({
                    containerNo: kr.containerNo,
                    status: kr.status,
                    statusLabel: kr.statusLabel,
                    distance: dist
                });
            }
        }
        candidates.sort((a, b) => {
            if (a.distance !== b.distance) return a.distance - b.distance;
            const aPref = a.status === preferredStatus ? 0 : 1;
            const bPref = b.status === preferredStatus ? 0 : 1;
            if (aPref !== bPref) return aPref - bPref;
            return a.containerNo.localeCompare(b.containerNo);
        });

        items.push({
            eventIndex: idx,
            originalContainerNo: contNo,
            editedContainerNo: contNo,
            flowType: ev.flowType,
            soPhieu: ev.soPhieu || '',
            plateNumber: ev.plateNumber || '',
            actualDate: ev.actualDate || '',
            suggestions: candidates.slice(0, 3)
        });
    });

    return items;
}

/**
 * Apply inline container number edits from the UnknownContainerReviewModal back onto the incoming events,
 * updating containerNo, rawNote, and rebuilding deterministic event IDs.
 */
export function applyContainerNumberFixes(
    events: EastwoodContainerEvent[],
    editedByIndex: Record<number, string>
): EastwoodContainerEvent[] {
    return events.map((ev, idx) => {
        const rawNext = editedByIndex[idx];
        if (!rawNext) return ev;
        const nextCont = normalizeContainerToken(rawNext);
        if (!nextCont || nextCont === normalizeContainerToken(ev.containerNo)) return ev;

        const oldCont = normalizeContainerToken(ev.containerNo);
        const nextId = buildEventId(
            ev.flowType,
            ev.soPhieu,
            nextCont,
            ev.actualDate,
            ev.weighOutTime,
            ev.plateNumber
        );
        const nextRawNote = ev.rawNote
            ? ev.rawNote.replace(new RegExp(oldCont, 'gi'), nextCont)
            : nextCont;

        return {
            ...ev,
            id: nextId,
            containerNo: nextCont,
            rawNote: nextRawNote
        };
    });
}

let lastCloudSyncError: string | null = null;

async function pushEventsChunksToSupabase(
    list: EastwoodContainerEvent[]
): Promise<string | undefined> {
    if (!list || list.length === 0) return undefined;
    try {
        const rows = list.map(mapEventToDbRow);
        const chunkSize = 500;
        for (let i = 0; i < rows.length; i += chunkSize) {
            const chunk = rows.slice(i, i + chunkSize);
            const { error } = await supabase
                .from('eastwood_container_events')
                .upsert(chunk, { onConflict: 'id' });
            if (error) {
                console.warn('Supabase upsert eastwood_container_events error:', error.message);
                return error.message;
            }
        }
        return undefined;
    } catch (err: any) {
        return err?.message || String(err);
    }
}

export const EastwoodContainerService = {
    getLastCloudError(): string | null {
        return lastCloudSyncError;
    },

    async syncLocalToCloud(): Promise<{ pushed: number; error?: string }> {
        const cached = await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY);
        const localList = Array.isArray(cached) ? cached : [];
        if (localList.length === 0) {
            // Still probe Supabase table health so caller knows if table is missing
            const { error } = await supabase
                .from('eastwood_container_events')
                .select('id')
                .limit(1);
            lastCloudSyncError = error ? error.message : null;
            return { pushed: 0, error: error?.message };
        }
        const err = await pushEventsChunksToSupabase(localList);
        lastCloudSyncError = err || null;
        return { pushed: err ? 0 : localList.length, error: err };
    },

    async getEvents(): Promise<EastwoodContainerEvent[]> {
        try {
            const allRows: any[] = [];
            const pageSize = 1000;
            let from = 0;
            let hasMore = true;

            while (hasMore) {
                const { data, error } = await supabase
                    .from('eastwood_container_events')
                    .select('*')
                    .order('event_datetime', { ascending: false })
                    .range(from, from + pageSize - 1);

                if (error) {
                    lastCloudSyncError = error.message;
                    console.warn('Supabase eastwood_container_events fallback to IndexedDB:', error.message);
                    const cached = await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY);
                    return Array.isArray(cached) ? cached : [];
                }

                if (data && data.length > 0) {
                    allRows.push(...data);
                    from += pageSize;
                    hasMore = data.length === pageSize;
                } else {
                    hasMore = false;
                }
            }

            const mapped = allRows.map(mapDbRowToEvent);

            // CRITICAL SAFETY: If cloud table is newly created & empty, NEVER overwrite local IndexedDB with [].
            // Instead, automatically push local events up to Supabase so all other devices can see them.
            if (mapped.length === 0) {
                const cached = await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY);
                if (Array.isArray(cached) && cached.length > 0) {
                    const pushErr = await pushEventsChunksToSupabase(cached);
                    lastCloudSyncError = pushErr || null;
                    return cached;
                }
            }

            lastCloudSyncError = null;
            await dbContext.set(LOCAL_EVENTS_KEY, mapped);
            return mapped;
        } catch (err: any) {
            lastCloudSyncError = err?.message || String(err);
            console.warn('getEvents fallback to IndexedDB:', err);
            const cached = await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY);
            return Array.isArray(cached) ? cached : [];
        }
    },

    async saveEventsBulk(
        incoming: EastwoodContainerEvent[]
    ): Promise<{ added: number; updated: number; total: number; cloudError?: string }> {
        if (!incoming || incoming.length === 0) {
            return { added: 0, updated: 0, total: 0 };
        }

        // Dedup incoming by id (latest wins)
        const dedupIncoming = new Map<string, EastwoodContainerEvent>();
        for (const ev of incoming) {
            dedupIncoming.set(ev.id, ev);
        }
        const uniqueList = Array.from(dedupIncoming.values());

        // Merge with local cache first
        const existing = (await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY)) || [];
        const existingMap = new Map<string, EastwoodContainerEvent>();
        for (const ev of existing) {
            existingMap.set(ev.id, ev);
        }

        let added = 0;
        let updated = 0;
        const mergedToSave: EastwoodContainerEvent[] = [];

        for (const ev of uniqueList) {
            const prev = existingMap.get(ev.id);
            if (prev) {
                const next: EastwoodContainerEvent = {
                    ...prev,
                    ...ev,
                    sealNo: ev.sealNo || prev.sealNo || '',
                    boardType: ev.boardType || prev.boardType || '',
                    vesselName: ev.vesselName || prev.vesselName || '',
                    remark: ev.remark || prev.remark || ''
                };
                existingMap.set(ev.id, next);
                mergedToSave.push(next);
                updated++;
            } else {
                existingMap.set(ev.id, ev);
                mergedToSave.push(ev);
                added++;
            }
        }

        const nextAll = Array.from(existingMap.values()).sort((a, b) =>
            (b.eventDatetime || '').localeCompare(a.eventDatetime || '')
        );
        await dbContext.set(LOCAL_EVENTS_KEY, nextAll);

        // Push to Supabase in chunks of 500
        const cloudError = await pushEventsChunksToSupabase(mergedToSave);
        lastCloudSyncError = cloudError || null;

        return { added, updated, total: uniqueList.length, cloudError };
    },

    async updateEvent(ev: EastwoodContainerEvent): Promise<boolean> {
        const res = await this.saveEventsBulk([ev]);
        return !res.cloudError;
    },

    async deleteEvent(id: string): Promise<boolean> {
        const existing = (await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY)) || [];
        const next = existing.filter(e => e.id !== id);
        await dbContext.set(LOCAL_EVENTS_KEY, next);

        try {
            const { error } = await supabase
                .from('eastwood_container_events')
                .delete()
                .eq('id', id);
            if (error) {
                console.warn('Supabase delete eastwood_container_events error:', error.message);
                return false;
            }
            return true;
        } catch {
            return false;
        }
    },

    /**
     * Delete non-baseline Eastwood container event(s) matching a weighbridge scale ticket (soPhieu + plateNumber).
     */
    async deleteEventsByScaleTicket(soPhieu: string, plateNumber: string): Promise<number> {
        const cleanSp = String(soPhieu || '').trim().toUpperCase();
        if (!cleanSp) return 0;
        const normPlate = (p: string) => String(p || '').split('/')[0]!.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        const targetPlate = normPlate(plateNumber);

        const existing = await this.getEvents();
        const matchedIds: string[] = [];
        const remaining: EastwoodContainerEvent[] = [];

        for (const ev of existing) {
            if (isBaselineContainerEvent(ev)) {
                remaining.push(ev);
                continue;
            }
            const evSp = String(ev.soPhieu || '').trim().toUpperCase();
            const evPlate = normPlate(ev.plateNumber);
            const plateMatches =
                !targetPlate ||
                !evPlate ||
                evPlate === targetPlate ||
                evPlate.includes(targetPlate) ||
                targetPlate.includes(evPlate);
            if (evSp === cleanSp && plateMatches) {
                matchedIds.push(ev.id);
            } else {
                remaining.push(ev);
            }
        }

        if (matchedIds.length === 0) return 0;

        await dbContext.set(LOCAL_EVENTS_KEY, remaining);
        try {
            await supabase.from('eastwood_container_events').delete().in('id', matchedIds);
        } catch (_) {}

        return matchedIds.length;
    },

    async clearAllEvents(): Promise<boolean> {
        await dbContext.set(LOCAL_EVENTS_KEY, []);
        try {
            const { error } = await supabase
                .from('eastwood_container_events')
                .delete()
                .neq('id', '');
            if (error) {
                console.warn('Supabase clear eastwood_container_events error:', error.message);
                return false;
            }
            return true;
        } catch {
            return false;
        }
    },

    async clearBaselineEvents(): Promise<boolean> {
        const existing = (await dbContext.get<EastwoodContainerEvent[]>(LOCAL_EVENTS_KEY)) || [];
        const next = existing.filter(e => !isBaselineContainerEvent(e));
        await dbContext.set(LOCAL_EVENTS_KEY, next);
        try {
            const { error } = await supabase
                .from('eastwood_container_events')
                .delete()
                .like('id', 'BASELINE_%');
            if (error) {
                console.warn('Supabase clearBaselineEvents error:', error.message);
                return false;
            }
            return true;
        } catch {
            return false;
        }
    },

    /**
     * Parse an uploaded Excel (.xlsx) or CSV (.csv) file containing a column of container numbers.
     */
    async parseContainerListFile(file: File): Promise<{
        containers: string[];
        duplicateCount: number;
        ignoredCount: number;
    }> {
        const ext = file.name.split('.').pop()?.toLowerCase() || '';
        if (ext === 'csv' || ext === 'txt') {
            const text = await file.text();
            return parseContainerListFromText(text);
        }

        const ExcelJS = await import('exceljs');
        const buffer = await file.arrayBuffer();
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buffer);

        const ws = wb.worksheets[0];
        if (!ws) {
            return { containers: [], duplicateCount: 0, ignoredCount: 0 };
        }

        const lines: string[] = [];
        ws.eachRow((row) => {
            const parts: string[] = [];
            const maxCol = Math.min(15, row.cellCount || 10);
            for (let c = 1; c <= maxCol; c++) {
                const rawVal = unwrapExcelCell(row.getCell(c).value);
                if (rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== '') {
                    parts.push(String(rawVal).trim());
                }
            }
            if (parts.length > 0) {
                lines.push(parts.join(' '));
            }
        });

        return parseContainerListFromText(lines.join('\n'));
    },

    /**
     * Import historical container Excel workbook (e.g. REPORT CONTAINER_NGUYÊN NGOC PORT_EW_*.xlsx)
     * Parses sheets: HẠ CONT, LOAD CONT, TRẢ CONT, and optional CONT RỖNG.
     */
    async importHistoricalContainerExcel(file: File): Promise<{
        haCount: number;
        loadCount: number;
        traCount: number;
        emptyLegacyCount: number;
        added: number;
        updated: number;
        errors: string[];
    }> {
        const errors: string[] = [];
        const ExcelJS = await import('exceljs');
        const buffer = await file.arrayBuffer();
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buffer);

        const vessels = await WeighbridgeService.getVessels().catch(() => [] as Vessel[]);
        const events: EastwoodContainerEvent[] = [];
        let haCount = 0;
        let loadCount = 0;
        let traCount = 0;
        let emptyLegacyCount = 0;

        const findHeaderRow = (ws: any, requiredKeywords: string[]): { rowIdx: number; colMap: Record<string, number> } | null => {
            const maxScan = Math.min(25, ws.rowCount || 25);
            for (let r = 1; r <= maxScan; r++) {
                const row = ws.getRow(r);
                const colMap: Record<string, number> = {};
                const maxCol = Math.min(25, row.cellCount || 20);
                for (let c = 1; c <= maxCol; c++) {
                    const text = stripAccents(String(unwrapExcelCell(row.getCell(c).value) || '')).toLowerCase().trim();
                    if (!text) continue;
                    if (!colMap.soPhieu && (text.includes('so phieu') || text === 'id' || text.includes('no id') || text.includes('noid'))) {
                        colMap.soPhieu = c;
                    } else if (!colMap.date && (text === 'date' || text.includes('ngay'))) {
                        colMap.date = c;
                    } else if (!colMap.date2 && text === 'date' && colMap.date && c > colMap.date) {
                        colMap.date2 = c;
                    } else if (!colMap.truckNo && (text.includes('truck no') || text.includes('truckno') || text.includes('so xe'))) {
                        colMap.truckNo = c;
                    } else if (!colMap.romooc && text.includes('romooc')) {
                        colMap.romooc = c;
                    } else if (!colMap.containerNo && (text.includes('container') || text.includes('so cont'))) {
                        colMap.containerNo = c;
                    } else if (!colMap.sealNo && text.includes('seal')) {
                        colMap.sealNo = c;
                    } else if (!colMap.grossWeight && (text.includes('total weight') || text.includes('kl 1') || text.includes('lan 1'))) {
                        colMap.grossWeight = c;
                    } else if (!colMap.tareWeight && (text.includes('truck weight') || text.includes('kl 2') || text.includes('lan 2'))) {
                        colMap.tareWeight = c;
                    } else if (!colMap.netWeight && (text.includes('cargo weight') || text === 'weight' || text.includes('kl hang'))) {
                        colMap.netWeight = c;
                    } else if (!colMap.truckIn && (text.includes('truck in') || text.includes('gio vao'))) {
                        colMap.truckIn = c;
                    } else if (!colMap.truckOut && (text.includes('truck out') || text.includes('gio ra'))) {
                        colMap.truckOut = c;
                    } else if (!colMap.barge && (text.includes('barge') || text.includes('salan') || text.includes('sa lan'))) {
                        colMap.barge = c;
                    } else if (!colMap.vessel && (text.includes('vessel') || text.includes('tau'))) {
                        colMap.vessel = c;
                    } else if (!colMap.kho && text === 'kho') {
                        colMap.kho = c;
                    } else if (!colMap.boardType && text.includes('van')) {
                        colMap.boardType = c;
                    } else if (!colMap.remark && (text.includes('remark') || text.includes('ghi chu'))) {
                        colMap.remark = c;
                    } else if (!colMap.datetime && text.includes('datetime')) {
                        colMap.datetime = c;
                    }
                }
                if (requiredKeywords.every(k => colMap[k] !== undefined)) {
                    return { rowIdx: r, colMap };
                }
            }
            return null;
        };

        for (const ws of wb.worksheets) {
            const sheetNorm = stripAccents(ws.name || '').toUpperCase().trim();

            if (sheetNorm.includes('HA CONT')) {
                const hdr = findHeaderRow(ws, ['containerNo']);
                if (!hdr) continue;
                const { rowIdx, colMap } = hdr;
                for (let r = rowIdx + 1; r <= ws.rowCount; r++) {
                    const row = ws.getRow(r);
                    const rawCont = String(unwrapExcelCell(row.getCell(colMap.containerNo!).value) || '').trim();
                    if (!rawCont) continue;
                    const conts = extractContainerNumbers(rawCont);
                    if (conts.length === 0) continue;

                    const rawDate = colMap.date ? unwrapExcelCell(row.getCell(colMap.date).value) : '';
                    const rawIn = colMap.truckIn ? unwrapExcelCell(row.getCell(colMap.truckIn).value) : '';
                    const rawOut = colMap.truckOut ? unwrapExcelCell(row.getCell(colMap.truckOut).value) : '';
                    const rawDt = colMap.datetime ? unwrapExcelCell(row.getCell(colMap.datetime).value) : '';
                    const { actualDate, timeStr, eventDatetime } = extractExcelDateTimeParts(rawDate, rawOut, rawDt);
                    if (!actualDate) continue;

                    const soPhieu = colMap.soPhieu ? String(unwrapExcelCell(row.getCell(colMap.soPhieu).value) || '').trim() : '';
                    const rawTruck = colMap.truckNo ? String(unwrapExcelCell(row.getCell(colMap.truckNo).value) || '').trim() : '';
                    const { plateNumber, romoocNo: splitRomooc } = splitPlateAndRomooc(rawTruck);
                    const romoocNo = (colMap.romooc ? String(unwrapExcelCell(row.getCell(colMap.romooc).value) || '').trim() : '') || splitRomooc;
                    const sealNo = colMap.sealNo ? String(unwrapExcelCell(row.getCell(colMap.sealNo).value) || '').trim() : '';
                    const netKg = colMap.netWeight ? normalizeWeightToKg(unwrapExcelCell(row.getCell(colMap.netWeight).value)) : 0;
                    const khoNote = colMap.kho ? String(unwrapExcelCell(row.getCell(colMap.kho).value) || '').trim() : '';
                    const remark = colMap.remark ? String(unwrapExcelCell(row.getCell(colMap.remark).value) || '').trim() : '';
                    const boardRaw = colMap.boardType ? String(unwrapExcelCell(row.getCell(colMap.boardType).value) || '').trim() : '';
                    const boardType = detectBoardType(boardRaw) || detectBoardType(khoNote) || detectBoardType(remark);

                    const reportDate = computeReportDate(actualDate, timeStr, true) || actualDate;
                    const weighInTime = parseToTimeStr(rawIn);

                    for (const contNo of conts) {
                        const id = buildEventId('HA_CONT', soPhieu, contNo, actualDate, timeStr, plateNumber);
                        events.push({
                            id,
                            flowType: 'HA_CONT',
                            containerNo: contNo,
                            soPhieu,
                            plateNumber,
                            romoocNo,
                            sealNo,
                            boardType,
                            grossWeightKg: 0,
                            tareWeightKg: 0,
                            netWeightKg: conts.length > 1 ? Math.round(netKg / conts.length) : netKg,
                            actualDate,
                            reportDate,
                            weighInDate: actualDate,
                            weighInTime,
                            weighOutDate: actualDate,
                            weighOutTime: timeStr,
                            eventDatetime,
                            warehouseNote: khoNote,
                            remark,
                            rawNote: rawCont,
                            customerName: 'EASTWOOD',
                            cargoType: 'Viên Nén Gỗ'
                        });
                        haCount++;
                    }
                }
            } else if (sheetNorm.includes('LOAD CONT')) {
                const hdr = findHeaderRow(ws, ['containerNo']);
                if (!hdr) continue;
                const { rowIdx, colMap } = hdr;
                for (let r = rowIdx + 1; r <= ws.rowCount; r++) {
                    const row = ws.getRow(r);
                    const rawCont = String(unwrapExcelCell(row.getCell(colMap.containerNo!).value) || '').trim();
                    if (!rawCont) continue;
                    const conts = extractContainerNumbers(rawCont);
                    if (conts.length === 0) continue;

                    const rawDate = colMap.date2
                        ? (unwrapExcelCell(row.getCell(colMap.date2).value) || (colMap.date ? unwrapExcelCell(row.getCell(colMap.date).value) : ''))
                        : (colMap.date ? unwrapExcelCell(row.getCell(colMap.date).value) : '');
                    const rawIn = colMap.truckIn ? unwrapExcelCell(row.getCell(colMap.truckIn).value) : '';
                    const rawOut = colMap.truckOut ? unwrapExcelCell(row.getCell(colMap.truckOut).value) : '';
                    const rawDt = colMap.datetime ? unwrapExcelCell(row.getCell(colMap.datetime).value) : '';
                    const { actualDate, timeStr, eventDatetime } = extractExcelDateTimeParts(rawDate, rawOut, rawDt);
                    if (!actualDate) continue;

                    const soPhieu = colMap.soPhieu ? String(unwrapExcelCell(row.getCell(colMap.soPhieu).value) || '').trim() : '';
                    const rawTruck = colMap.truckNo ? String(unwrapExcelCell(row.getCell(colMap.truckNo).value) || '').trim() : '';
                    const { plateNumber, romoocNo } = splitPlateAndRomooc(rawTruck);
                    const sealNo = colMap.sealNo ? String(unwrapExcelCell(row.getCell(colMap.sealNo).value) || '').trim() : '';
                    const grossKg = colMap.grossWeight ? normalizeWeightToKg(unwrapExcelCell(row.getCell(colMap.grossWeight).value)) : 0;
                    const tareKg = colMap.tareWeight ? normalizeWeightToKg(unwrapExcelCell(row.getCell(colMap.tareWeight).value)) : 0;
                    let netKg = colMap.netWeight ? normalizeWeightToKg(unwrapExcelCell(row.getCell(colMap.netWeight).value)) : 0;
                    if (netKg <= 0 && grossKg > 0 && tareKg > 0) netKg = Math.abs(grossKg - tareKg);
                    const bargeInfo = colMap.barge ? String(unwrapExcelCell(row.getCell(colMap.barge).value) || '').trim() : '';
                    const vesselRaw = colMap.vessel ? String(unwrapExcelCell(row.getCell(colMap.vessel).value) || '').trim() : '';
                    const vesselName = vesselRaw || resolveVesselNameFromBarge(bargeInfo, '', vessels);
                    const remark = colMap.remark ? String(unwrapExcelCell(row.getCell(colMap.remark).value) || '').trim() : '';
                    const boardRaw = colMap.boardType ? String(unwrapExcelCell(row.getCell(colMap.boardType).value) || '').trim() : '';
                    const boardType = detectBoardType(boardRaw) || detectBoardType(remark);

                    const reportDate = computeReportDate(actualDate, timeStr, true) || actualDate;
                    const weighInTime = parseToTimeStr(rawIn);

                    for (const contNo of conts) {
                        const id = buildEventId('LOAD_CONT', soPhieu, contNo, actualDate, timeStr, plateNumber);
                        events.push({
                            id,
                            flowType: 'LOAD_CONT',
                            containerNo: contNo,
                            soPhieu,
                            plateNumber,
                            romoocNo,
                            sealNo,
                            boardType,
                            grossWeightKg: grossKg,
                            tareWeightKg: tareKg,
                            netWeightKg: netKg,
                            actualDate,
                            reportDate,
                            weighInDate: actualDate,
                            weighInTime,
                            weighOutDate: actualDate,
                            weighOutTime: timeStr,
                            eventDatetime,
                            bargeInfo,
                            vesselName,
                            remark,
                            rawNote: rawCont,
                            customerName: 'EASTWOOD',
                            cargoType: 'Viên Nén Gỗ'
                        });
                        loadCount++;
                    }
                }
            } else if (sheetNorm.includes('TRA CONT')) {
                const hdr = findHeaderRow(ws, ['containerNo']);
                if (!hdr) continue;
                const { rowIdx, colMap } = hdr;
                for (let r = rowIdx + 1; r <= ws.rowCount; r++) {
                    const row = ws.getRow(r);
                    const rawCont = String(unwrapExcelCell(row.getCell(colMap.containerNo!).value) || '').trim();
                    if (!rawCont) continue;
                    const conts = extractContainerNumbers(rawCont);
                    if (conts.length === 0) continue;

                    const rawDate = colMap.date2
                        ? (unwrapExcelCell(row.getCell(colMap.date2).value) || (colMap.date ? unwrapExcelCell(row.getCell(colMap.date).value) : ''))
                        : (colMap.date ? unwrapExcelCell(row.getCell(colMap.date).value) : '');
                    const rawIn = colMap.truckIn ? unwrapExcelCell(row.getCell(colMap.truckIn).value) : '';
                    const rawOut = colMap.truckOut ? unwrapExcelCell(row.getCell(colMap.truckOut).value) : '';
                    const rawDt = colMap.datetime ? unwrapExcelCell(row.getCell(colMap.datetime).value) : '';
                    const { actualDate, timeStr, eventDatetime } = extractExcelDateTimeParts(rawDate, rawOut, rawDt);
                    if (!actualDate) continue;

                    const soPhieu = colMap.soPhieu ? String(unwrapExcelCell(row.getCell(colMap.soPhieu).value) || '').trim() : '';
                    const rawTruck = colMap.truckNo ? String(unwrapExcelCell(row.getCell(colMap.truckNo).value) || '').trim() : '';
                    const { plateNumber, romoocNo } = splitPlateAndRomooc(rawTruck);
                    const reportDate = computeReportDate(actualDate, timeStr, true) || actualDate;
                    const weighInTime = parseToTimeStr(rawIn);

                    for (const contNo of conts) {
                        const id = buildEventId('TRA_CONT', soPhieu, contNo, actualDate, timeStr, plateNumber);
                        events.push({
                            id,
                            flowType: 'TRA_CONT',
                            containerNo: contNo,
                            soPhieu,
                            plateNumber,
                            romoocNo,
                            sealNo: '',
                            boardType: '',
                            grossWeightKg: 0,
                            tareWeightKg: 0,
                            netWeightKg: 0,
                            actualDate,
                            reportDate,
                            weighInDate: actualDate,
                            weighInTime,
                            weighOutDate: actualDate,
                            weighOutTime: timeStr,
                            eventDatetime,
                            rawNote: rawCont,
                            customerName: 'EASTWOOD',
                            cargoType: 'Viên Nén Gỗ'
                        });
                        traCount++;
                    }
                }
            } else if (sheetNorm.includes('CONT RONG')) {
                // Legacy empty containers already on yard from 2024 ("chưa trả") -> import as LOAD_CONT if not already returned
                const hdr = findHeaderRow(ws, ['containerNo']);
                if (!hdr) continue;
                const { rowIdx, colMap } = hdr;
                for (let r = rowIdx + 1; r <= ws.rowCount; r++) {
                    const row = ws.getRow(r);
                    const rawCont = String(unwrapExcelCell(row.getCell(colMap.containerNo!).value) || '').trim();
                    if (!rawCont) continue;
                    const conts = extractContainerNumbers(rawCont);
                    if (conts.length === 0) continue;

                    const rawDate = colMap.date ? unwrapExcelCell(row.getCell(colMap.date).value) : '';
                    const { actualDate, timeStr, eventDatetime } = extractExcelDateTimeParts(rawDate, '', '');
                    if (!actualDate) continue;

                    const soPhieu = colMap.soPhieu ? String(unwrapExcelCell(row.getCell(colMap.soPhieu).value) || '').trim() : '';
                    const rawTruck = colMap.truckNo ? String(unwrapExcelCell(row.getCell(colMap.truckNo).value) || '').trim() : '';
                    const { plateNumber, romoocNo } = splitPlateAndRomooc(rawTruck);
                    const vesselName = colMap.vessel ? String(unwrapExcelCell(row.getCell(colMap.vessel).value) || '').trim() : '';
                    const remark = colMap.remark ? String(unwrapExcelCell(row.getCell(colMap.remark).value) || '').trim() : '';
                    const reportDate = computeReportDate(actualDate, timeStr, true) || actualDate;

                    for (const contNo of conts) {
                        const id = buildEventId('LOAD_CONT', soPhieu || `EMPTY_LEGACY_${r}`, contNo, actualDate, timeStr, plateNumber);
                        events.push({
                            id,
                            flowType: 'LOAD_CONT',
                            containerNo: contNo,
                            soPhieu,
                            plateNumber,
                            romoocNo,
                            sealNo: '',
                            boardType: '',
                            grossWeightKg: 0,
                            tareWeightKg: 0,
                            netWeightKg: 0,
                            actualDate,
                            reportDate,
                            weighInDate: actualDate,
                            weighInTime: '',
                            weighOutDate: actualDate,
                            weighOutTime: timeStr,
                            eventDatetime,
                            vesselName,
                            remark: remark || 'Cont rỗng tồn cũ',
                            rawNote: rawCont,
                            customerName: 'EASTWOOD',
                            cargoType: 'Cont rỗng'
                        });
                        emptyLegacyCount++;
                    }
                }
            }
        }

        if (events.length === 0) {
            errors.push('Không tìm thấy dữ liệu hợp lệ trong các sheet HẠ CONT / LOAD CONT / TRẢ CONT.');
            return { haCount, loadCount, traCount, emptyLegacyCount, added: 0, updated: 0, errors };
        }

        const saveRes = await this.saveEventsBulk(events);
        if (saveRes.cloudError) {
            errors.push(`Lưu cục bộ thành công, nhưng đồng bộ Supabase lỗi: ${saveRes.cloudError}`);
        }

        return {
            haCount,
            loadCount,
            traCount,
            emptyLegacyCount,
            added: saveRes.added,
            updated: saveRes.updated,
            errors
        };
    },

    getDefaultContainerReportColumnsMeta(sheetKey: ContainerReportSheetKey): ContainerReportColumnMeta[] {
        return CONTAINER_REPORT_DEFAULT_COLUMNS[sheetKey].map(c => ({ ...c }));
    },

    getDefaultContainerReportTemplate(): ContainerReportTemplateConfig {
        return normalizeContainerReportTemplate(null);
    },

    async getContainerReportTemplate(forceRefresh = false): Promise<ContainerReportTemplateConfig> {
        try {
            const settings = await SettingsService.getSettings(forceRefresh);
            const cloudCfg = settings?.[SETTINGS_REPORT_TEMPLATE_FIELD];
            if (cloudCfg?.sheets) {
                const normalized = normalizeContainerReportTemplate(cloudCfg);
                await dbContext.set(LOCAL_REPORT_TEMPLATE_KEY, normalized);
                return normalized;
            }
        } catch (err) {
            console.warn('getContainerReportTemplate SettingsService fallback:', err);
        }

        try {
            const localCfg = await dbContext.get<ContainerReportTemplateConfig>(LOCAL_REPORT_TEMPLATE_KEY);
            if (localCfg?.sheets) {
                return normalizeContainerReportTemplate(localCfg);
            }
        } catch {
            // ignore
        }

        return normalizeContainerReportTemplate(null);
    },

    async saveContainerReportTemplate(config: ContainerReportTemplateConfig): Promise<boolean> {
        const normalized = normalizeContainerReportTemplate({
            ...config,
            updatedAt: new Date().toISOString()
        });
        await dbContext.set(LOCAL_REPORT_TEMPLATE_KEY, normalized);
        try {
            await SettingsService.updateSettings({ [SETTINGS_REPORT_TEMPLATE_FIELD]: normalized });
        } catch (err) {
            console.warn('saveContainerReportTemplate SettingsService fallback:', err);
        }
        return true;
    },

    async resetContainerReportTemplate(): Promise<boolean> {
        const defaultCfg = normalizeContainerReportTemplate(null);
        await dbContext.set(LOCAL_REPORT_TEMPLATE_KEY, defaultCfg);
        try {
            await SettingsService.updateSettings({ [SETTINGS_REPORT_TEMPLATE_FIELD]: null });
            SettingsService.invalidateCache();
        } catch (err) {
            console.warn('resetContainerReportTemplate SettingsService fallback:', err);
        }
        return true;
    },

    /**
     * Build 5-sheet Excel workbook matching REPORT CONTAINER_NGUYÊN NGOC PORT_EW template
     * in exact sheet order: HẠ CONT, LOAD CONT, TRẢ CONT, REPORT, TRẠNG THÁI.
     * - Embeds TVPL company logo pixel-centered at top of every sheet (preserving 1208x237 aspect ratio)
     *   and centers titles across the active table width.
     * - Supports customizable columns & column ordering per sheet (ContainerReportTemplateConfig)
     *   as well as date range, sheet selection, boardFilter, and statusFilter.
     * - REPORT uses live COUNTIF / SUMIF formulas dynamically resolving shifted column letters.
     * - TRẠNG THÁI places the summary box INSIDE the frozen top pane (rows 8..12, ySplit: 14)
     *   so scrolling down keeps the full summary table & headers pinned in view.
     */
    async buildContainerReportWorkbook(
        events: EastwoodContainerEvent[],
        options?: ContainerExportOptions
    ): Promise<any> {
        const ExcelJS = await import('exceljs');
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Cảng Nguyên Ngọc - Góc Nhỏ Tiện Ích';
        wb.created = new Date();

        const template = normalizeContainerReportTemplate(options?.columnTemplate);

        const resolveActiveColumns = (sheetKey: ContainerReportSheetKey): ContainerReportColumnMeta[] => {
            const metaByKey = new Map(
                CONTAINER_REPORT_DEFAULT_COLUMNS[sheetKey].map(m => [m.key, m])
            );
            const items = template.sheets[sheetKey] || [];
            const active: ContainerReportColumnMeta[] = [];
            for (const item of items) {
                if (!item.enabled) continue;
                const meta = metaByKey.get(item.key);
                if (meta) active.push(meta);
            }
            if (active.length === 0) {
                return CONTAINER_REPORT_DEFAULT_COLUMNS[sheetKey].map(m => ({ ...m }));
            }
            return active;
        };

        const buildColLetterMap = (cols: ContainerReportColumnMeta[]): Record<string, string> => {
            const map: Record<string, string> = {};
            cols.forEach((c, idx) => {
                map[c.key] = colIndexToLetter(idx + 1);
            });
            return map;
        };

        const includeHa = options?.sheets?.haCont !== false;
        const includeLoad = options?.sheets?.loadCont !== false;
        const includeTra = options?.sheets?.traCont !== false;
        const includeReport = options?.sheets?.report !== false;
        const includeStatus = options?.sheets?.status !== false;
        const boardFilter = options?.boardFilter || 'ALL';
        const statusFilter = options?.statusFilter || 'ALL';

        const criteriaParts: string[] = [];
        if (options?.fromDate || options?.toDate) {
            criteriaParts.push(
                `Kỳ báo cáo: ${options.fromDate ? formatIsoToDmy(options.fromDate) : 'Đầu kỳ'} → ${options.toDate ? formatIsoToDmy(options.toDate) : 'Hiện tại'}`
            );
        }
        if (boardFilter !== 'ALL') {
            criteriaParts.push(`Loại ván: ${boardFilter}`);
        }
        if (statusFilter !== 'ALL') {
            const stLbl =
                statusFilter === 'LOADED'
                    ? 'Cont có hàng'
                    : statusFilter === 'EMPTY_YARD'
                        ? 'Cont rỗng (đã xá)'
                        : 'Đã trả (hoàn tất)';
            criteriaParts.push(`Trạng thái: ${stLbl}`);
        }
        const criteriaLabel = criteriaParts.join('  •  ');

        const isoToExcelDate = (iso: string | undefined | null): Date | string => {
            if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
            const [y, m, d] = iso.split('-').map(Number);
            return new Date(Date.UTC(y!, (m || 1) - 1, d || 1, 0, 0, 0));
        };

        const timeToExcelFraction = (t: string | undefined | null): number | string => {
            if (!t) return '';
            const m = String(t).trim().match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
            if (!m) return '';
            const hh = parseInt(m[1]!, 10) || 0;
            const mm = parseInt(m[2]!, 10) || 0;
            const ss = parseInt(m[3] || '0', 10) || 0;
            return (hh * 3600 + mm * 60 + ss) / 86400;
        };

        const isoDateTimeToExcelDate = (isoDt: string | undefined | null): Date | string => {
            if (!isoDt) return '';
            const [dPart, tPart] = isoDt.split('T');
            if (!dPart || !/^\d{4}-\d{2}-\d{2}$/.test(dPart)) return '';
            const [y, m, d] = dPart.split('-').map(Number);
            const [hh, mm, ss] = (tPart || '00:00:00').split(':').map(v => parseInt(v, 10) || 0);
            return new Date(Date.UTC(y!, (m || 1) - 1, d || 1, hh || 0, mm || 0, ss || 0));
        };

        const thinBorder = {
            top: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } }
        };

        let sharedLogoId: number | null = null;
        if (COMPANY_LOGO_BASE64) {
            try {
                sharedLogoId = wb.addImage({
                    base64: COMPANY_LOGO_BASE64,
                    extension: 'jpeg'
                });
            } catch (err) {
                console.warn('Could not register TVPL logo for Container workbook:', err);
            }
        }

        // TVPL Logo JPEG native size is 1208 x 237 (aspect ratio ~5.097:1)
        const LOGO_ASPECT = 1208 / 237;
        const EMU_PER_PX = 9525;
        const addSheetBanner = (
            ws: any,
            title: string,
            cargoSubtitle: string,
            colWidths: number[],
            logoRows = 5
        ) => {
            const colCount = Math.max(1, colWidths.length);
            const lastColLetter = colIndexToLetter(colCount);
            const rowHeightPt = 18;
            const rowHeightPx = rowHeightPt * (96 / 72); // 24px per row
            for (let r = 1; r <= logoRows; r++) {
                ws.getRow(r).height = rowHeightPt;
            }

            if (sharedLogoId !== null) {
                try {
                    // Standard Excel Calibri 11pt column pixel width: floor(width * 7 + 5)
                    const colPxList = colWidths.map(w => Math.max(36, Math.floor(w * 7 + 5)));
                    const totalTablePx = colPxList.reduce((sum, px) => sum + px, 0);
                    const totalBannerPx = logoRows * rowHeightPx;

                    // Keep clean vertical margin above the title row so the logo never overlaps text
                    const maxLogoH = logoRows >= 5 ? 82 : 68;
                    const maxLogoW = Math.min(Math.max(220, totalTablePx - 24), 460);
                    const logoW = Math.min(maxLogoW, Math.round(maxLogoH * LOGO_ASPECT));
                    const logoH = Math.max(38, Math.round(logoW / LOGO_ASPECT));

                    // Compute exact nativeCol + nativeColOff (in EMU) to bypass ExcelJS's buggy `width * 10000` anchor math
                    const leftPx = Math.max(0, (totalTablePx - logoW) / 2);
                    let accPx = 0;
                    let nativeCol = 0;
                    let offsetPx = 0;
                    for (let i = 0; i < colPxList.length; i++) {
                        const cPx = colPxList[i]!;
                        if (accPx + cPx > leftPx) {
                            nativeCol = i;
                            offsetPx = Math.max(0, leftPx - accPx);
                            break;
                        }
                        accPx += cPx;
                        nativeCol = i;
                        offsetPx = 0;
                    }

                    const topPx = Math.max(4, Math.round((totalBannerPx - logoH) / 2));
                    const nativeRow = Math.floor(topPx / rowHeightPx);
                    const rowOffsetPx = Math.max(0, topPx - nativeRow * rowHeightPx);

                    ws.addImage(sharedLogoId, {
                        tl: {
                            nativeCol,
                            nativeColOff: Math.round(offsetPx * EMU_PER_PX),
                            nativeRow,
                            nativeRowOff: Math.round(rowOffsetPx * EMU_PER_PX)
                        },
                        ext: { width: logoW, height: logoH },
                        editAs: 'oneCell'
                    } as any);
                } catch (err) {
                    console.warn('Could not embed TVPL logo on sheet:', err);
                }
            }

            const titleRow = logoRows + 1;
            const subRow = logoRows + 2;
            const critRow = logoRows + 3;

            if (colCount > 1) ws.mergeCells(`A${titleRow}:${lastColLetter}${titleRow}`);
            const tCell = ws.getCell(`A${titleRow}`);
            tCell.value = title;
            tCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF1E293B' } };
            tCell.alignment = { horizontal: 'center', vertical: 'middle' };
            ws.getRow(titleRow).height = 25;

            if (colCount > 1) ws.mergeCells(`A${subRow}:${lastColLetter}${subRow}`);
            const sCell = ws.getCell(`A${subRow}`);
            sCell.value = `Khách hàng (Customer): EAST WOOD   •   Hàng hóa (Cargo): ${cargoSubtitle}`;
            sCell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF475569' } };
            sCell.alignment = { horizontal: 'center', vertical: 'middle' };
            ws.getRow(subRow).height = 20;

            if (colCount > 1) ws.mergeCells(`A${critRow}:${lastColLetter}${critRow}`);
            const cCell = ws.getCell(`A${critRow}`);
            if (criteriaLabel) {
                cCell.value = criteriaLabel;
                cCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF4A78C2' } };
                cCell.alignment = { horizontal: 'center', vertical: 'middle' };
                ws.getRow(critRow).height = 18;
            } else {
                ws.getRow(critRow).height = 8;
            }
        };

        const styleHeaderRow = (row: any, maxCol: number) => {
            row.height = 26;
            for (let c = 1; c <= maxCol; c++) {
                const cell = row.getCell(c);
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4A78C2' } };
                cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
                cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                cell.border = thinBorder;
            }
        };

        const styleDataRow = (row: any, maxCol: number) => {
            row.height = 20;
            for (let c = 1; c <= maxCol; c++) {
                const cell = row.getCell(c);
                cell.font = { name: 'Calibri', size: 10.5, color: { argb: 'FF1E293B' } };
                cell.border = thinBorder;
                cell.alignment = { vertical: 'middle' };
            }
        };

        // Filter detail events by reportDate & boardFilter (exclude baseline opening records), sorted ascending chronologically
        const filterDetail = (flow: EastwoodContainerFlowType) =>
            events
                .filter(e => {
                    if (isBaselineContainerEvent(e)) return false;
                    if (e.flowType !== flow) return false;
                    if (options?.fromDate && e.reportDate < options.fromDate) return false;
                    if (options?.toDate && e.reportDate > options.toDate) return false;
                    if (boardFilter !== 'ALL' && flow !== 'TRA_CONT' && (e.boardType || '') !== boardFilter) {
                        return false;
                    }
                    return true;
                })
                .sort((a, b) => (a.eventDatetime || '').localeCompare(b.eventDatetime || ''));

        const filteredEventsForReport = events.filter(e => {
            if (isBaselineContainerEvent(e)) return false;
            if (boardFilter !== 'ALL' && e.flowType !== 'TRA_CONT' && (e.boardType || '') !== boardFilter) {
                return false;
            }
            return true;
        });

        // Standard Detail Sheet Layout: Logo rows 1..5, Title row 6, Subtitle row 7, Criteria/Spacer row 8, Header row 9, Data row 10+
        const DETAIL_HEADER_ROW = 9;
        const DETAIL_DATA_START = 10;

        // Track dynamic column letters of detail sheets so REPORT formulas always stay valid
        let haReportDateCol: string | null = null;
        let loadReportDateCol: string | null = null;
        let loadWeightCol: string | null = null;
        let traReportDateCol: string | null = null;

        // =========================================================================
        // SHEET 1: HẠ CONT
        // =========================================================================
        if (includeHa) {
            const cols = resolveActiveColumns('haCont');
            const colMap = buildColLetterMap(cols);
            haReportDateCol = colMap.reportDate || null;

            const wsHa = wb.addWorksheet('HẠ CONT');
            wsHa.columns = cols.map(c => ({ width: c.width }));
            addSheetBanner(
                wsHa,
                'BÁO CÁO HẠ CONTAINER (CONTAINER IN)',
                'Viên gỗ nén container / Wood Pellets in container',
                cols.map(c => c.width),
                5
            );
            const haHeader = wsHa.getRow(DETAIL_HEADER_ROW);
            haHeader.values = cols.map(c => c.excelHeader);
            styleHeaderRow(haHeader, cols.length);
            wsHa.views = [{ state: 'frozen', ySplit: DETAIL_HEADER_ROW }];

            const haEvents = filterDetail('HA_CONT');
            haEvents.forEach((e, idx) => {
                const rIdx = DETAIL_DATA_START + idx;
                const dr = wsHa.getRow(rIdx);
                const actualDt = isoToExcelDate(e.actualDate);
                const shiftDt = isoToExcelDate(e.reportDate || e.actualDate);
                const inFrac = timeToExcelFraction(e.weighInTime);
                const outFrac = timeToExcelFraction(e.weighOutTime);
                const fullDt = isoDateTimeToExcelDate(e.eventDatetime);

                const valuesByKey: Record<string, any> = {
                    no: idx + 1,
                    soPhieu: e.soPhieu || '',
                    actualDate: actualDt,
                    reportDate: shiftDt,
                    plateNumber: e.plateNumber || '',
                    romoocNo: e.romoocNo || '',
                    containerNo: e.containerNo,
                    sealNo: e.sealNo || '',
                    netWeightKg: Number(e.netWeightKg) || 0,
                    weighInTime: inFrac,
                    weighOutTime: outFrac,
                    warehouse: e.sourceFactory || e.warehouseNote || '',
                    boardType: e.boardType || '',
                    remark: e.remark || '',
                    datetime:
                        colMap.actualDate && colMap.weighOutTime
                            ? {
                                formula: `IF(AND(ISNUMBER(${colMap.actualDate}${rIdx}),ISNUMBER(${colMap.weighOutTime}${rIdx})),${colMap.actualDate}${rIdx}+${colMap.weighOutTime}${rIdx},"")`,
                                result: fullDt || ''
                            }
                            : (fullDt || '')
                };

                dr.values = cols.map(c => valuesByKey[c.key]);
                styleDataRow(dr, cols.length);
                cols.forEach((c, cIdx) => {
                    const cell = dr.getCell(cIdx + 1);
                    if (c.key === 'no' || c.key === 'boardType') {
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'actualDate' || c.key === 'reportDate') {
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'containerNo') {
                        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E293B' } };
                    } else if (c.key === 'netWeightKg') {
                        cell.numFmt = '#,##0';
                        cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    } else if (c.key === 'weighInTime' || c.key === 'weighOutTime') {
                        cell.numFmt = 'hh:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'datetime') {
                        cell.numFmt = 'dd/mm/yyyy hh:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    }
                });
            });
        }

        // =========================================================================
        // SHEET 2: LOAD CONT
        // =========================================================================
        if (includeLoad) {
            const cols = resolveActiveColumns('loadCont');
            const colMap = buildColLetterMap(cols);
            loadReportDateCol = colMap.reportDate || null;
            loadWeightCol = colMap.netWeightKg || null;

            const wsLoad = wb.addWorksheet('LOAD CONT');
            wsLoad.columns = cols.map(c => ({ width: c.width }));
            addSheetBanner(
                wsLoad,
                'BÁO CÁO LOAD CONTAINER LÊN SÀ LAN (CONTAINER LOAD)',
                'Viên gỗ nén container / Wood Pellets in container',
                cols.map(c => c.width),
                5
            );
            const loadHeader = wsLoad.getRow(DETAIL_HEADER_ROW);
            loadHeader.values = cols.map(c => c.excelHeader);
            styleHeaderRow(loadHeader, cols.length);
            wsLoad.views = [{ state: 'frozen', ySplit: DETAIL_HEADER_ROW }];

            const loadEvents = filterDetail('LOAD_CONT');
            loadEvents.forEach((e, idx) => {
                const rIdx = DETAIL_DATA_START + idx;
                const dr = wsLoad.getRow(rIdx);
                const shiftDt = isoToExcelDate(e.reportDate || e.actualDate);
                const actualDt = isoToExcelDate(e.actualDate);
                const inFrac = timeToExcelFraction(e.weighInTime);
                const outFrac = timeToExcelFraction(e.weighOutTime);
                const fullDt = isoDateTimeToExcelDate(e.eventDatetime);
                const remarksCombined = [e.boardType, e.remark].filter(Boolean).join(' - ');

                const valuesByKey: Record<string, any> = {
                    no: idx + 1,
                    reportDate: shiftDt,
                    soPhieu: e.soPhieu || '',
                    plateNumber: e.plateNumber || '',
                    containerNo: e.containerNo,
                    sealNo: e.sealNo || '',
                    grossWeightKg: Number(e.grossWeightKg) || 0,
                    tareWeightKg: Number(e.tareWeightKg) || 0,
                    netWeightKg: Number(e.netWeightKg) || 0,
                    actualDate: actualDt,
                    weighInTime: inFrac,
                    weighOutTime: outFrac,
                    bargeInfo: e.bargeInfo || '',
                    vesselName: e.vesselName || '',
                    remark: remarksCombined,
                    datetime:
                        colMap.actualDate && colMap.weighOutTime
                            ? {
                                formula: `IF(AND(ISNUMBER(${colMap.actualDate}${rIdx}),ISNUMBER(${colMap.weighOutTime}${rIdx})),${colMap.actualDate}${rIdx}+${colMap.weighOutTime}${rIdx},"")`,
                                result: fullDt || ''
                            }
                            : (fullDt || '')
                };

                dr.values = cols.map(c => valuesByKey[c.key]);
                styleDataRow(dr, cols.length);
                cols.forEach((c, cIdx) => {
                    const cell = dr.getCell(cIdx + 1);
                    if (c.key === 'no') {
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'reportDate' || c.key === 'actualDate') {
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'containerNo') {
                        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E293B' } };
                    } else if (c.key === 'grossWeightKg' || c.key === 'tareWeightKg' || c.key === 'netWeightKg') {
                        cell.numFmt = '#,##0';
                        cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    } else if (c.key === 'weighInTime' || c.key === 'weighOutTime') {
                        cell.numFmt = 'hh:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'datetime') {
                        cell.numFmt = 'dd/mm/yyyy hh:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    }
                });
            });
        }

        // =========================================================================
        // SHEET 3: TRẢ CONT
        // =========================================================================
        if (includeTra) {
            const cols = resolveActiveColumns('traCont');
            const colMap = buildColLetterMap(cols);
            traReportDateCol = colMap.reportDate || null;

            const wsTra = wb.addWorksheet('TRẢ CONT');
            wsTra.columns = cols.map(c => ({ width: c.width }));
            addSheetBanner(
                wsTra,
                'BÁO CÁO TRẢ CONTAINER RỖNG (CONTAINER OUT)',
                'Viên gỗ nén / Wood pellets',
                cols.map(c => c.width),
                5
            );
            const traHeader = wsTra.getRow(DETAIL_HEADER_ROW);
            traHeader.values = cols.map(c => c.excelHeader);
            styleHeaderRow(traHeader, cols.length);
            wsTra.views = [{ state: 'frozen', ySplit: DETAIL_HEADER_ROW }];

            const traEvents = filterDetail('TRA_CONT');
            traEvents.forEach((e, idx) => {
                const rIdx = DETAIL_DATA_START + idx;
                const dr = wsTra.getRow(rIdx);
                const shiftDt = isoToExcelDate(e.reportDate || e.actualDate);
                const actualDt = isoToExcelDate(e.actualDate);
                const inFrac = timeToExcelFraction(e.weighInTime);
                const outFrac = timeToExcelFraction(e.weighOutTime);
                const fullDt = isoDateTimeToExcelDate(e.eventDatetime);
                const truckDisplay = e.romoocNo ? `${e.plateNumber}/${e.romoocNo}` : (e.plateNumber || '');

                const valuesByKey: Record<string, any> = {
                    no: idx + 1,
                    reportDate: shiftDt,
                    soPhieu: e.soPhieu || '',
                    plateNumber: truckDisplay,
                    actualDate: actualDt,
                    weighInTime: inFrac,
                    weighOutTime: outFrac,
                    containerNo: e.containerNo,
                    datetime:
                        colMap.actualDate && colMap.weighOutTime
                            ? {
                                formula: `IF(AND(ISNUMBER(${colMap.actualDate}${rIdx}),ISNUMBER(${colMap.weighOutTime}${rIdx})),${colMap.actualDate}${rIdx}+${colMap.weighOutTime}${rIdx},"")`,
                                result: fullDt || ''
                            }
                            : (fullDt || '')
                };

                dr.values = cols.map(c => valuesByKey[c.key]);
                styleDataRow(dr, cols.length);
                cols.forEach((c, cIdx) => {
                    const cell = dr.getCell(cIdx + 1);
                    if (c.key === 'no') {
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'reportDate' || c.key === 'actualDate') {
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'weighInTime' || c.key === 'weighOutTime') {
                        cell.numFmt = 'hh:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'containerNo') {
                        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E293B' } };
                    } else if (c.key === 'datetime') {
                        cell.numFmt = 'dd/mm/yyyy hh:mm:ss';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    }
                });
            });
        }

        // =========================================================================
        // SHEET 4: REPORT (Live COUNTIF / SUMIF dynamically linked to active detail columns)
        // =========================================================================
        if (includeReport) {
            const cols = resolveActiveColumns('report');
            const colMap = buildColLetterMap(cols);
            const repDateCol = colMap.reportDate || null;

            const reportData = computeContainerDailyReport(filteredEventsForReport, {
                fromDate: options?.fromDate,
                toDate: options?.toDate
            });
            const sortedReportRows = [...reportData.rows].sort((a, b) => a.reportDate.localeCompare(b.reportDate));
            const wsReport = wb.addWorksheet('REPORT');
            wsReport.columns = cols.map(c => ({ width: c.width }));
            addSheetBanner(
                wsReport,
                'BÁO CÁO NHẬP - XUẤT CONT (DAILY REPORT)',
                'Tính theo Ngày báo cáo ca (06:00 sáng hôm nay → 05:59 sáng hôm sau)',
                cols.map(c => c.width),
                5
            );
            const repHeader = wsReport.getRow(DETAIL_HEADER_ROW);
            repHeader.values = cols.map(c => c.excelHeader);
            styleHeaderRow(repHeader, cols.length);
            wsReport.views = [{ state: 'frozen', ySplit: DETAIL_HEADER_ROW }];

            sortedReportRows.forEach((r, idx) => {
                const rIdx = DETAIL_DATA_START + idx;
                const dr = wsReport.getRow(rIdx);
                const valuesByKey: Record<string, any> = {
                    reportDate: isoToExcelDate(r.reportDate),
                    containerIn:
                        includeHa && haReportDateCol && repDateCol
                            ? { formula: `COUNTIF('HẠ CONT'!$${haReportDateCol}:$${haReportDateCol},REPORT!${repDateCol}${rIdx})`, result: r.containerIn }
                            : r.containerIn,
                    containerOut:
                        includeTra && traReportDateCol && repDateCol
                            ? { formula: `COUNTIF('TRẢ CONT'!$${traReportDateCol}:$${traReportDateCol},REPORT!${repDateCol}${rIdx})`, result: r.containerOut }
                            : r.containerOut,
                    containerLoad:
                        includeLoad && loadReportDateCol && repDateCol
                            ? { formula: `COUNTIF('LOAD CONT'!$${loadReportDateCol}:$${loadReportDateCol},REPORT!${repDateCol}${rIdx})`, result: r.containerLoad }
                            : r.containerLoad,
                    loadWeightKg:
                        includeLoad && loadReportDateCol && loadWeightCol && repDateCol
                            ? { formula: `SUMIF('LOAD CONT'!$${loadReportDateCol}:$${loadReportDateCol},REPORT!${repDateCol}${rIdx},'LOAD CONT'!$${loadWeightCol}:$${loadWeightCol})`, result: r.loadWeightKg }
                            : r.loadWeightKg
                };

                dr.values = cols.map(c => valuesByKey[c.key]);
                styleDataRow(dr, cols.length);
                cols.forEach((c, cIdx) => {
                    const cell = dr.getCell(cIdx + 1);
                    if (c.key === 'reportDate') {
                        cell.numFmt = 'dd/mm/yyyy';
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else {
                        cell.numFmt = '#,##0';
                        cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    }
                });
            });

            const totalRowIdx = DETAIL_DATA_START + sortedReportRows.length;
            const repTotal = wsReport.getRow(totalRowIdx);
            const lastDataRowIdx = totalRowIdx - 1;
            const totalByKey: Record<string, number> = {
                containerIn: reportData.totalIn,
                containerOut: reportData.totalOut,
                containerLoad: reportData.totalLoad,
                loadWeightKg: reportData.totalLoadWeightKg
            };

            repTotal.values = cols.map((c, idx) => {
                if (c.key === 'reportDate') return 'TỔNG CỘNG';
                if (sortedReportRows.length === 0) return 0;
                const letter = colIndexToLetter(idx + 1);
                return {
                    formula: `SUM(${letter}${DETAIL_DATA_START}:${letter}${lastDataRowIdx})`,
                    result: totalByKey[c.key] ?? 0
                };
            });
            repTotal.height = 24;
            cols.forEach((c, cIdx) => {
                const cell = repTotal.getCell(cIdx + 1);
                cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E293B' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2ECFC' } };
                cell.border = thinBorder;
                cell.alignment = { vertical: 'middle', horizontal: c.key === 'reportDate' ? 'center' : 'right' };
                if (c.key !== 'reportDate') cell.numFmt = '#,##0';
            });
        }

        // =========================================================================
        // SHEET 5: TRẠNG THÁI (Logo + Centered Title + Summary Box PINNED inside frozen pane ySplit: 14!)
        // =========================================================================
        if (includeStatus) {
            const cols = resolveActiveColumns('status');
            const colMap = buildColLetterMap(cols);
            const statusColLetter = colMap.statusLabel || null;

            const fullStatusData = computeContainerStatuses(events);
            const filteredStatusRows = fullStatusData.rows.filter(r => {
                if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
                if (boardFilter !== 'ALL' && (r.latestBoardType || '') !== boardFilter) return false;
                return true;
            });

            const wsStatus = wb.addWorksheet('TRẠNG THÁI');
            wsStatus.columns = cols.map(c => ({ width: c.width }));
            // Rows 1..4: Logo, Row 5: Title, Row 6: Subtitle, Row 7: Criteria/Spacer
            addSheetBanner(
                wsStatus,
                'TRẠNG THÁI BÃI CONTAINER (THEO NGÀY GIỜ THỰC TẾ)',
                'Viên gỗ nén / Wood pellets',
                cols.map(c => c.width),
                4
            );

            // Rows 8..12: PINNED Summary Table centered symmetrically across active columns
            // Default 7 cols (A..G: widths 7,17,22,22,22,24,26): C:D (44) | E:F (46) -> left margin A+B=24, right margin G=26 (dead center!)
            const STATUS_HEADER_ROW = 14;
            const STATUS_DATA_START = 15;
            const lastStatusRow = Math.max(STATUS_DATA_START, STATUS_DATA_START + filteredStatusRows.length - 1);

            let sumStartColIdx = 1;
            let sumLblEndIdx = 1;
            let sumValStartIdx = 2;
            let sumValEndIdx = 2;
            if (cols.length >= 6) {
                sumStartColIdx = 3; // C
                sumLblEndIdx = 4;   // D
                sumValStartIdx = 5; // E
                sumValEndIdx = 6;   // F
            } else if (cols.length === 5) {
                sumStartColIdx = 2; // B
                sumLblEndIdx = 3;   // C
                sumValStartIdx = 4; // D
                sumValEndIdx = 4;   // D
            } else if (cols.length === 4) {
                sumStartColIdx = 2; // B
                sumLblEndIdx = 2;   // B
                sumValStartIdx = 3; // C
                sumValEndIdx = 3;   // C
            } else if (cols.length === 3) {
                sumStartColIdx = 1; // A
                sumLblEndIdx = 2;   // B
                sumValStartIdx = 3; // C
                sumValEndIdx = 3;   // C
            }
            const lblStartL = colIndexToLetter(sumStartColIdx);
            const lblEndL = colIndexToLetter(sumLblEndIdx);
            const valL = colIndexToLetter(sumValStartIdx);
            const valEndL = colIndexToLetter(sumValEndIdx);

            if (sumLblEndIdx > sumStartColIdx) {
                wsStatus.mergeCells(`${lblStartL}8:${lblEndL}8`);
            }
            if (sumValEndIdx > sumValStartIdx) {
                wsStatus.mergeCells(`${valL}8:${valEndL}8`);
            }
            wsStatus.getCell(`${lblStartL}8`).value = 'Trạng thái container';
            wsStatus.getCell(`${valL}8`).value = 'Số Lượng';
            wsStatus.getRow(8).height = 22;
            for (let c = sumStartColIdx; c <= sumValEndIdx; c++) {
                const cell = wsStatus.getCell(`${colIndexToLetter(c)}8`);
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4A78C2' } };
                cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
                cell.alignment = { vertical: 'middle', horizontal: 'center' };
                cell.border = thinBorder;
            }

            const countByStatus = {
                loaded: filteredStatusRows.filter(r => r.status === 'LOADED').length,
                empty: filteredStatusRows.filter(r => r.status === 'EMPTY_YARD').length,
                returned: filteredStatusRows.filter(r => r.status === 'RETURNED').length,
                total: filteredStatusRows.length
            };

            const summarySpecs: Array<{ row: number; label: string; formula: string | null; result: number; isTotal?: boolean }> = [
                {
                    row: 9,
                    label: 'Cont có hàng',
                    formula: statusColLetter ? `COUNTIF($${statusColLetter}$${STATUS_DATA_START}:$${statusColLetter}$${lastStatusRow},"Cont có hàng")` : null,
                    result: countByStatus.loaded
                },
                {
                    row: 10,
                    label: 'Cont rỗng',
                    formula: statusColLetter ? `COUNTIF($${statusColLetter}$${STATUS_DATA_START}:$${statusColLetter}$${lastStatusRow},"Đang nằm bãi (đã xá)")` : null,
                    result: countByStatus.empty
                },
                {
                    row: 11,
                    label: 'Đã trả',
                    formula: statusColLetter ? `COUNTIF($${statusColLetter}$${STATUS_DATA_START}:$${statusColLetter}$${lastStatusRow},"Đã hoàn tất")` : null,
                    result: countByStatus.returned
                },
                {
                    row: 12,
                    label: 'Tổng',
                    formula: `SUM(${valL}9:${valL}11)`,
                    result: countByStatus.total,
                    isTotal: true
                }
            ];
            summarySpecs.forEach(s => {
                if (sumLblEndIdx > sumStartColIdx) {
                    wsStatus.mergeCells(`${lblStartL}${s.row}:${lblEndL}${s.row}`);
                }
                if (sumValEndIdx > sumValStartIdx) {
                    wsStatus.mergeCells(`${valL}${s.row}:${valEndL}${s.row}`);
                }
                wsStatus.getRow(s.row).height = 20;
                const lblCell = wsStatus.getCell(`${lblStartL}${s.row}`);
                const valCell = wsStatus.getCell(`${valL}${s.row}`);
                lblCell.value = s.label;
                valCell.value = s.formula ? { formula: s.formula, result: s.result } : s.result;
                for (let c = sumStartColIdx; c <= sumValEndIdx; c++) {
                    const cell = wsStatus.getCell(`${colIndexToLetter(c)}${s.row}`);
                    cell.border = thinBorder;
                    cell.font = {
                        name: 'Calibri',
                        size: 10.5,
                        bold: Boolean(s.isTotal) || c >= sumValStartIdx,
                        color: { argb: 'FF1E293B' }
                    };
                    if (s.isTotal) {
                        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2ECFC' } };
                    }
                }
                lblCell.alignment = { vertical: 'middle', horizontal: 'left' };
                valCell.alignment = { vertical: 'middle', horizontal: 'right' };
                valCell.numFmt = '#,##0';
            });

            wsStatus.getRow(13).height = 8;

            // Row 14: Main Table Header & Freeze Panes (ySplit: 14 keeps Logo + Title + Summary Box + Table Header pinned!)
            const stHeader = wsStatus.getRow(STATUS_HEADER_ROW);
            stHeader.values = cols.map(c => c.excelHeader);
            styleHeaderRow(stHeader, cols.length);
            wsStatus.views = [{ state: 'frozen', ySplit: STATUS_HEADER_ROW }];

            const baselineKeySet = new Set(
                events
                    .filter(isBaselineContainerEvent)
                    .map(e => `${e.flowType}|${normalizeContainerToken(e.containerNo)}|${e.eventDatetime}`)
            );
            const formatStatusTimestampCell = (
                flow: EastwoodContainerFlowType,
                contNo: string,
                isoDt: string
            ): Date | string => {
                if (!isoDt) return '';
                if (baselineKeySet.has(`${flow}|${normalizeContainerToken(contNo)}|${isoDt}`)) {
                    return `Tồn đầu (${formatIsoToDmy(isoDt.slice(0, 10))})`;
                }
                return isoDateTimeToExcelDate(isoDt);
            };

            filteredStatusRows.forEach((r, idx) => {
                const rIdx = STATUS_DATA_START + idx;
                const dr = wsStatus.getRow(rIdx);
                const haVal = formatStatusTimestampCell('HA_CONT', r.containerNo, r.latestHaContDatetime);
                const loadVal = formatStatusTimestampCell('LOAD_CONT', r.containerNo, r.latestLoadContDatetime);
                const traVal = formatStatusTimestampCell('TRA_CONT', r.containerNo, r.latestTraContDatetime);
                const extraInfo = [r.latestBoardType, r.latestVesselName || r.latestBargeInfo].filter(Boolean).join(' • ');

                const valuesByKey: Record<string, any> = {
                    no: idx + 1,
                    containerNo: r.containerNo,
                    haContTime: haVal,
                    loadContTime: loadVal,
                    traContTime: traVal,
                    statusLabel: r.statusLabel,
                    extraInfo
                };

                dr.values = cols.map(c => valuesByKey[c.key]);
                styleDataRow(dr, cols.length);
                cols.forEach((c, cIdx) => {
                    const cell = dr.getCell(cIdx + 1);
                    if (c.key === 'no') {
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (c.key === 'containerNo') {
                        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E293B' } };
                    } else if (c.key === 'haContTime' || c.key === 'loadContTime' || c.key === 'traContTime') {
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        if (cell.value instanceof Date) {
                            cell.numFmt = 'dd/mm/yyyy hh:mm:ss';
                        } else if (typeof cell.value === 'string' && cell.value.startsWith('Tồn đầu')) {
                            cell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF64748B' } };
                        }
                    } else if (c.key === 'statusLabel') {
                        cell.alignment = { horizontal: 'center', vertical: 'middle' };
                        if (r.status === 'LOADED') {
                            cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF4A78C2' } };
                        } else if (r.status === 'EMPTY_YARD') {
                            cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFB45309' } };
                        } else {
                            cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0D9488' } };
                        }
                    }
                });
            });
        }

        return wb;
    },

    /**
     * Export & download Eastwood Container Excel report with optional criteria & saved column template.
     */
    async exportContainerReportExcel(
        events: EastwoodContainerEvent[],
        options?: ContainerExportOptions
    ): Promise<void> {
        const resolvedTemplate = options?.columnTemplate || await this.getContainerReportTemplate();
        const wb = await this.buildContainerReportWorkbook(events, {
            ...options,
            columnTemplate: resolvedTemplate
        });
        const outBuffer = await wb.xlsx.writeBuffer();
        const blob = new Blob([outBuffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const now = new Date();
        const dd = String(now.getDate()).padStart(2, '0');
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const yyyy = now.getFullYear();
        a.href = url;
        a.download = `REPORT_CONTAINER_NGUYEN_NGOC_PORT_EW_${dd}${mm}${yyyy}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
};
