import { describe, it, expect, beforeEach, vi } from 'vitest';
import { supabase } from '@/supabase';

const mockStore = new Map<string, any>();

vi.mock('@/services/storage/DBContext', () => ({
    dbContext: {
        get: vi.fn(async (key: string) => mockStore.get(key)),
        set: vi.fn(async (key: string, val: any) => { mockStore.set(key, val); }),
        delete: vi.fn(async (key: string) => { mockStore.delete(key); }),
        clear: vi.fn(async () => { mockStore.clear(); })
    }
}));

vi.mock('@/supabase', () => {
    const chain: any = {
        select: () => chain,
        eq: () => chain,
        in: () => Promise.resolve({ data: [], error: null }),
        neq: () => Promise.resolve({ data: [], error: null }),
        order: () => chain,
        range: () => Promise.resolve({ data: [], error: null }),
        single: () => Promise.resolve({ data: { settings: {} }, error: null }),
        upsert: () => Promise.resolve({ data: [], error: null }),
        update: () => chain,
        delete: () => chain,
        then: (resolve: any) => resolve({ data: [], error: null })
    };
    return {
        supabase: {
            from: () => chain
        }
    };
});

import {
    WarehouseInventoryService,
    computeReportDate,
    normalizeWarehouseId,
    classifyWeighbridgeRow,
    computeWarehouseFinalTable,
    sanitizeCustomerName,
    sanitizeDailyRemarks,
    sanitizeNoteWithoutFactoryWeight,
    parseToIsoDate,
    getTicketCustomerGroup,
    isBachKhoaCustomer,
    isBachKhoaTicket,
    isEastwoodCustomer,
    isEastwoodTicket,
    isPortDustTicket,
    isTicketValidForInventoryReport,
    getStandardCarrierDisplay,
    getStandardWarehouseDisplay,
    getStandardAreaDisplay,
    normalizePlateKey,
    lookupCarrierName,
    LEGACY_XLS_UNSUPPORTED_ERROR
} from '../WarehouseInventoryService';
import type { WarehouseConfig, WarehouseInventoryTicket } from '@/types/excel';

describe('WarehouseInventoryService', () => {
    describe('Master Category Standardization & Ticket Validation', () => {
        const validCarriers = new Set(['VAN TAI A', 'CONG TY AN PHAT', 'THUONG MAI HOANG HA']);
        const validWarehouses = new Set(['KHO 1', 'KHO 2', 'KHO 3', 'KHO 4', 'GREEN WOOD', 'KHO BAO', 'KHO HUNG', 'KHO BINH DINH']);

        it('accepts ticket into report when warehouse is recognized, even if carrier is missing or uncataloged (carrier column becomes blank)', () => {
            const ticketWithoutCarrier = {
                id: 'T1',
                soPhieu: 'P001',
                maLenh: 'ML1',
                flowType: 'IMPORT',
                warehouseId: 'KHO 1',
                vehiclePlate: '77C-12345',
                carrierName: '',
                originWarehouseName: 'Kho Bảo',
                originArea: 'Phường Tân Hiệp',
                reportDate: '2026-10-20',
                netWeight: 30
            } as WarehouseInventoryTicket;

            // Vẫn ghi nhận vào báo cáo
            expect(isTicketValidForInventoryReport(ticketWithoutCarrier, validWarehouses)).toBe(true);
            // Cột nhà xe bị khuyết
            expect(getStandardCarrierDisplay(ticketWithoutCarrier.carrierName, validCarriers)).toBe('');

            const ticketWithUnknownCarrier = {
                ...ticketWithoutCarrier,
                carrierName: 'Nhà xe lạ chưa đăng ký'
            } as WarehouseInventoryTicket;
            expect(isTicketValidForInventoryReport(ticketWithUnknownCarrier, validWarehouses)).toBe(true);
            expect(getStandardCarrierDisplay(ticketWithUnknownCarrier.carrierName, validCarriers)).toBe('');

            const ticketWithValidCarrier = {
                ...ticketWithoutCarrier,
                carrierName: 'Vận Tải A'
            } as WarehouseInventoryTicket;
            expect(isTicketValidForInventoryReport(ticketWithValidCarrier, validWarehouses)).toBe(true);
            expect(getStandardCarrierDisplay(ticketWithValidCarrier.carrierName, validCarriers)).toBe('Vận Tải A');
        });

        it('normalizes warehouse display based on warehouse catalog and accepts ticket without excluding it', () => {
            expect(getStandardWarehouseDisplay('-', validWarehouses)).toBe('');
            expect(getStandardWarehouseDisplay('Kho Chưa Tồn Tại', validWarehouses)).toBe('');
            expect(getStandardWarehouseDisplay('Kho Bảo', validWarehouses)).toBe('Kho Bảo');
            expect(getStandardWarehouseDisplay('KHO 4', validWarehouses)).toBe('KHO 4');

            const ticketMissingOrigin = {
                id: 'T_NO_WH',
                soPhieu: 'P002',
                flowType: 'IMPORT',
                warehouseId: 'KHO 1',
                vehiclePlate: '77C-99999',
                carrierName: 'Vận Tải A',
                originWarehouseName: 'Kho Lạ Chưa Khai Báo',
                originArea: 'Khu Vực Lạ',
                reportDate: '2026-10-20',
                netWeight: 35
            } as WarehouseInventoryTicket;

            // Báo cáo vẫn ghi nhận đầy đủ chuyến đó (không bị loại)
            expect(isTicketValidForInventoryReport(ticketMissingOrigin, validWarehouses)).toBe(true);
            // Cột Tên kho để trống khi không có trong danh mục
            expect(getStandardWarehouseDisplay(ticketMissingOrigin.originWarehouseName, validWarehouses)).toBe('');
            // Cột Khu vực để trống khi Tên kho không hợp lệ
            expect(getStandardAreaDisplay(ticketMissingOrigin.originArea, ticketMissingOrigin.originWarehouseName, validWarehouses)).toBe('');
        });

        it('correctly matches and looks up carrier for plate with space/dot/trailer like 50E 83794', () => {
            expect(normalizePlateKey('50E 83794')).toBe('50E83794');
            expect(normalizePlateKey('50E-837.94')).toBe('50E83794');
            expect(normalizePlateKey('50E-83794')).toBe('50E83794');
            expect(normalizePlateKey('50E 83794 / 51R 12345')).toBe('50E83794');
            expect(normalizePlateKey('50E-837.94 - 51R-123.45')).toBe('50E83794');

            const vehicleMap = {
                '50E83794': {
                    vehiclePlate: '50E83794',
                    displayPlate: '50E 83794',
                    carrierName: 'VẬN TẢI THÀNH CÔNG'
                }
            };

            expect(lookupCarrierName('50E 83794', vehicleMap)).toBe('VẬN TẢI THÀNH CÔNG');
            expect(lookupCarrierName('50E-837.94', vehicleMap)).toBe('VẬN TẢI THÀNH CÔNG');
            expect(lookupCarrierName('50E 83794 / 51R 12345', vehicleMap)).toBe('VẬN TẢI THÀNH CÔNG');
            expect(lookupCarrierName('51R-123.45 / 50E 83794', vehicleMap)).toBe('VẬN TẢI THÀNH CÔNG');
        });

        it('reapplyVehicleCarriersAndWarehouses fills known carrier, blanks uncataloged carrier, and fills place info', async () => {
            await WarehouseInventoryService.saveVehiclesBulk([
                { vehiclePlate: '51C12345', displayPlate: '51C-123.45', carrierName: 'VẬN TẢI TIẾN THÀNH' }
            ]);
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'T_REAPPLY_1',
                    soPhieu: 'P_RE1',
                    maLenh: 'ML_RE1',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 1',
                    vehiclePlate: '51C-123.45',
                    carrierName: '',
                    sourceOrRemark: 'BINH DINH',
                    reportDate: '2026-10-20',
                    netWeight: 25
                } as WarehouseInventoryTicket,
                {
                    id: 'T_REAPPLY_2',
                    soPhieu: 'P_RE2',
                    maLenh: 'ML_RE2',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 1',
                    vehiclePlate: '99A-99999',
                    carrierName: 'Nhà Xe Chưa Khai Báo',
                    sourceOrRemark: 'GREEN WOOD',
                    reportDate: '2026-10-20',
                    netWeight: 20
                } as WarehouseInventoryTicket
            ]);

            const res = await WarehouseInventoryService.reapplyVehicleCarriersAndWarehouses();
            expect(res.updatedCount).toBeGreaterThanOrEqual(1);

            const all = await WarehouseInventoryService.getAllTickets();
            const reloaded1 = all.find(t => t.id === 'T_REAPPLY_1');
            expect(reloaded1).toBeDefined();
            expect(reloaded1?.carrierName).toBe('VẬN TẢI TIẾN THÀNH');
            expect(reloaded1?.originWarehouseName).toBe('Kho Bình Định');
            expect(reloaded1?.originArea).toBe('Xã Trừ Văn Thố');

            const reloaded2 = all.find(t => t.id === 'T_REAPPLY_2');
            expect(reloaded2).toBeDefined();
            // Nhà xe chưa có trong danh mục xe -> cột nhà xe bị khuyết ('')
            expect(reloaded2?.carrierName).toBe('');
            // Vẫn ghi nhận vào báo cáo vì tên kho hợp lệ
            expect(isTicketValidForInventoryReport(reloaded2!, validWarehouses)).toBe(true);
        });
    });

    describe('sanitizeCustomerName & sanitizeDailyRemarks', () => {
        it('cleans date strings, 1899/1900 artifacts and restores fallback', () => {
            expect(sanitizeCustomerName('Sat Dec 30 1899 00:00:00 GMT+0706', 'EASTWOOD')).toBe('EASTWOOD');
            expect(sanitizeCustomerName(new Date(0), 'EASTWOOD')).toBe('EASTWOOD');
            expect(sanitizeCustomerName('2026-10-22', 'GỖ BÌNH ĐỊNH')).toBe('GỖ BÌNH ĐỊNH');
            expect(sanitizeCustomerName('', 'EASTWOOD')).toBe('EASTWOOD');
            expect(sanitizeCustomerName('EASTWOOD', 'DEFAULT')).toBe('EASTWOOD');
            expect(sanitizeCustomerName('GỖ BÌNH ĐỊNH', 'DEFAULT')).toBe('GỖ BÌNH ĐỊNH');
        });

        it('rejects weight numbers like 100080 in parseToIsoDate and purges corrupted dailyRemarks', () => {
            expect(parseToIsoDate(100080)).toBe('');
            expect(parseToIsoDate('100080')).toBe('');
            expect(parseToIsoDate('2026-05-28')).toBe('2026-05-28');

            const { cleaned, hadInvalid } = sanitizeDailyRemarks({
                '100080-01-01': 'Thu May 28 2026 07:00:00 GMT+0700 (Indochina Time)',
                '102140-01-01': 'Tue May 26 2026 07:00:00 GMT+0700 (Indochina Time)',
                '2026-05-28': 'Thu May 28 2026 07:00:00 GMT+0700 (Indochina Time)',
                '2026-01-05': 'Xuất hết hàng kho 1,2'
            });
            expect(hadInvalid).toBe(true);
            expect(cleaned).toEqual({
                '2026-01-05': 'Xuất hết hàng kho 1,2'
            });
        });
    });

    describe('getTicketCustomerGroup', () => {
        it('identifies Kho 4 vs Kho 1-2-3 customer groups for both direct and warehouse tickets', () => {
            const ticketWh4: WarehouseInventoryTicket = {
                id: '1', soPhieu: '1', reportDate: '2026-10-20', weighOutDate: '2026-10-20',
                weighOutTime: '10:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                cargoType: 'Viên nén', vehiclePlate: '50H1', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
            };
            expect(getTicketCustomerGroup(ticketWh4)).toBe('KHO_4');

            const ticketWh1: WarehouseInventoryTicket = {
                id: '2', soPhieu: '2', reportDate: '2026-10-20', weighOutDate: '2026-10-20',
                weighOutTime: '10:00', flowType: 'IMPORT', warehouseId: 'KHO 1', customerName: 'GBD',
                cargoType: 'Viên nén', vehiclePlate: '50H2', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
            };
            expect(getTicketCustomerGroup(ticketWh1)).toBe('KHO_123');

            const ticketDirectEW: WarehouseInventoryTicket = {
                id: '3', soPhieu: '3', reportDate: '2026-10-20', weighOutDate: '2026-10-20',
                weighOutTime: '10:00', flowType: 'DIRECT', warehouseId: null, customerName: 'EASTWOOD',
                cargoType: 'Viên nén', vehiclePlate: '50H3', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
            };
            expect(getTicketCustomerGroup(ticketDirectEW)).toBe('KHO_4');

            const ticketDirectGBD: WarehouseInventoryTicket = {
                id: '4', soPhieu: '4', reportDate: '2026-10-20', weighOutDate: '2026-10-20',
                weighOutTime: '10:00', flowType: 'DIRECT', warehouseId: null, customerName: 'GỖ BÌNH ĐỊNH',
                cargoType: 'Viên nén', vehiclePlate: '50H4', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
            };
            expect(getTicketCustomerGroup(ticketDirectGBD)).toBe('KHO_123');
        });
    });

    describe('isBachKhoaCustomer & isBachKhoaTicket', () => {
        it('accurately identifies Bach Khoa customer variants and keywords', () => {
            expect(isBachKhoaCustomer('CÔNG TY CP NĂNG LƯỢNG BÁCH KHOA')).toBe(true);
            expect(isBachKhoaCustomer('Bách Khoa')).toBe(true);
            expect(isBachKhoaCustomer('BACH KHOA')).toBe(true);
            expect(isBachKhoaCustomer('Cty BK')).toBe(true);
            expect(isBachKhoaCustomer('BKTH')).toBe(true);
            expect(isBachKhoaCustomer('KHÁCH BK')).toBe(true);
            expect(isBachKhoaCustomer('EASTWOOD ENERGY')).toBe(false);
            expect(isBachKhoaCustomer('GỖ BÌNH ĐỊNH')).toBe(false);
            expect(isBachKhoaCustomer('')).toBe(false);

            expect(isEastwoodCustomer('EASTWOOD ENERGY')).toBe(true);
            expect(isEastwoodCustomer('EAST WOOD')).toBe(true);
            expect(isEastwoodCustomer('EW')).toBe(true);
            expect(isEastwoodCustomer('BÁCH KHOA')).toBe(false);
        });

        it('identifies Bach Khoa vs Eastwood SOLELY by customerName column, ignoring any other columns', () => {
            // Ticket with Bach Khoa customerName: must be Bach Khoa even if sourceOrRemark has EASTWOOD
            const ticketBK: WarehouseInventoryTicket = {
                id: 'bk-1', soPhieu: '101', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                weighOutTime: '08:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'CÔNG TY CP BÁCH KHOA',
                cargoType: 'Viên nén', vehiclePlate: '77C12345', carrierName: 'VT BK', grossWeight: 50, tareWeight: 15, netWeight: 35,
                sourceOrRemark: 'EASTWOOD KHO 4', vesselName: 'EASTWOOD BARGE'
            };
            expect(isBachKhoaTicket(ticketBK)).toBe(true);
            expect(isEastwoodTicket(ticketBK)).toBe(false);
            expect(getTicketCustomerGroup(ticketBK)).toBe('KHO_4_BK');

            // Ticket with Eastwood customerName: must be Eastwood even if sourceOrRemark or vesselName mentions BÁCH KHOA
            const ticketEW: WarehouseInventoryTicket = {
                id: 'ew-1', soPhieu: '102', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                weighOutTime: '08:30', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                cargoType: 'Viên nén', vehiclePlate: '77C67890', carrierName: 'VT EW', grossWeight: 50, tareWeight: 15, netWeight: 35,
                sourceOrRemark: 'BÁCH KHOA Ô 1', vesselName: 'SÀ LAN BÁCH KHOA'
            };
            expect(isBachKhoaTicket(ticketEW)).toBe(false);
            expect(isEastwoodTicket(ticketEW)).toBe(true);
            expect(getTicketCustomerGroup(ticketEW)).toBe('KHO_4');

            // Ticket with empty customerName: does NOT become Bach Khoa even if remark mentions BK
            const ticketEmptyCust: WarehouseInventoryTicket = {
                id: 'empty-1', soPhieu: '103', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                weighOutTime: '09:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: '',
                cargoType: 'Viên nén', vehiclePlate: '77C99999', carrierName: 'VT', grossWeight: 50, tareWeight: 15, netWeight: 35,
                sourceOrRemark: 'BÁCH KHOA'
            };
            expect(isBachKhoaTicket(ticketEmptyCust)).toBe(false);
        });
    });

    describe('normalizeWarehouseId', () => {
        it('normalizes warehouse names and sheet names accurately', () => {
            expect(normalizeWarehouseId('Kho 1')).toBe('KHO 1');
            expect(normalizeWarehouseId('KHO 2')).toBe('KHO 2');
            expect(normalizeWarehouseId('IMPORT KHO 3')).toBe('KHO 3');
            expect(normalizeWarehouseId('EXPORT KH 3')).toBe('KHO 3');
            expect(normalizeWarehouseId('Kho 4')).toBe('KHO 4');
            expect(normalizeWarehouseId('CHƠN THÀNH')).toBeNull();
            expect(normalizeWarehouseId('TG 15767 (105)')).toBeNull();
        });
    });

    describe('computeReportDate (06:00 AM shift cutoff)', () => {
        it('assigns tickets weighed out between 00:00 and 05:59:59 to previous day (D - 1)', () => {
            expect(computeReportDate('21/10/2026', '05:59:59')).toBe('2026-10-20');
            expect(computeReportDate('21/10/2026', '00:15:00')).toBe('2026-10-20');
            expect(computeReportDate('01/10/2026', '04:30:00')).toBe('2026-09-30');
        });

        it('keeps tickets weighed out at or after 06:00:00 on the same calendar day D', () => {
            expect(computeReportDate('20/10/2026', '06:00:00')).toBe('2026-10-20');
            expect(computeReportDate('20/10/2026', '18:45:12')).toBe('2026-10-20');
            expect(computeReportDate('2026-10-20', '23:59:00')).toBe('2026-10-20');
        });
    });

    describe('classifyWeighbridgeRow (3-way classification)', () => {
        const vehicleMap = {
            '50H23564': {
                vehiclePlate: '50H23564',
                displayPlate: '50H-235.64',
                carrierName: 'NGUYÊN NGỌC'
            }
        };

        it('classifies Nhap into KHO 1..4 as IMPORT and captures factory name from Tai Xe', () => {
            const ticket = classifyWeighbridgeRow({
                soPhieu: '1001',
                maLenh: '',
                soXe: '50H23564/51R18269',
                khachHang: 'EASTWOOD',
                kl1: 58200,
                kl2: 16000,
                klHang: 42200,
                ngay1: '20/10/2026',
                gio1: '14:10:00',
                ngay2: '20/10/2026',
                gio2: '14:35:00',
                xuatNhap: 'Nhap',
                loaiHang: 'Viên nén gỗ',
                loaiSalan: 'KHO 4',
                taiXe: 'VỮNG BỀN',
                ghiChu: '42100'
            }, vehicleMap);

            expect(ticket).not.toBeNull();
            expect(ticket?.flowType).toBe('IMPORT');
            expect(ticket?.warehouseId).toBe('KHO 4');
            expect(ticket?.netWeight).toBe(42.2);
            expect(ticket?.carrierName).toBe('NGUYÊN NGỌC');
            expect(ticket?.sourceOrRemark).toBe('VỮNG BỀN');
            expect(ticket?.factoryWeight).toBe(42.1);
            expect(ticket?.rawNote).toBe('');
            expect(ticket?.reportDate).toBe('2026-10-20');
        });

        it('classifies Xuat with Tai Xe = KHO 1..4 as EXPORT from warehouse to barge', () => {
            const ticket = classifyWeighbridgeRow({
                soPhieu: '2002',
                maLenh: '138/04/G.38',
                soXe: '50H23564',
                khachHang: 'EASTWOOD',
                kl1: 48000,
                kl2: 16030,
                klHang: 31970,
                ngay1: '21/10/2026',
                gio1: '05:10:00',
                ngay2: '21/10/2026',
                gio2: '05:30:00',
                xuatNhap: 'Xuat',
                loaiHang: 'Viên nén gỗ',
                loaiSalan: 'DONA 04( 138/04/G.38)',
                taiXe: 'Kho 4',
                ghiChu: ''
            }, vehicleMap);

            expect(ticket).not.toBeNull();
            expect(ticket?.flowType).toBe('EXPORT');
            expect(ticket?.warehouseId).toBe('KHO 4');
            expect(ticket?.netWeight).toBe(31.97);
            expect(ticket?.bargeInfo).toBe('DONA 04( 138/04/G.38)');
            // 05:30 AM on 21/10/2026 belongs to 20/10/2026 shift
            expect(ticket?.reportDate).toBe('2026-10-20');
        });

        it('classifies Xuat with Tai Xe != KHO 1..4 as DIRECT (Đi thẳng / Xá thẳng)', () => {
            const ticket = classifyWeighbridgeRow({
                soPhieu: '3003',
                maLenh: '142/01/G.38',
                soXe: '50H23564',
                khachHang: 'EASTWOOD',
                kl1: 55000,
                kl2: 15000,
                klHang: 40000,
                ngay1: '20/10/2026',
                gio1: '10:00:00',
                ngay2: '20/10/2026',
                gio2: '10:20:00',
                xuatNhap: 'Xuat',
                loaiHang: 'Viên nén gỗ',
                loaiSalan: 'TÂY NAM 05 (142/01/G.38)',
                taiXe: 'CHƠN THÀNH',
                ghiChu: ''
            }, vehicleMap);

            expect(ticket).not.toBeNull();
            expect(ticket?.flowType).toBe('DIRECT');
            expect(ticket?.warehouseId).toBeNull();
            expect(ticket?.netWeight).toBe(40);
            expect(ticket?.sourceOrRemark).toBe('CHƠN THÀNH');
        });

        it('ignores non-warehouse agricultural Nhap rows (e.g. BẮP from barge)', () => {
            const ticket = classifyWeighbridgeRow({
                soPhieu: '4004',
                maLenh: '105',
                soXe: '61C12345',
                khachHang: 'DE HEUS',
                kl1: 45000,
                kl2: 15000,
                klHang: 30000,
                ngay1: '20/10/2026',
                gio1: '09:00:00',
                ngay2: '20/10/2026',
                gio2: '09:15:00',
                xuatNhap: 'Nhap',
                loaiHang: 'BẮP',
                loaiSalan: 'TG 15767 (105)',
                taiXe: 'TÀI XẾ A',
                ghiChu: ''
            }, vehicleMap);

            expect(ticket).toBeNull();
        });

        it('resolves vesselName from Ma lenh via vessels list and handles KOH 3 typo + DIRECT factoryWeight', () => {
            const vessels = [
                {
                    id: 'v1',
                    name: 'EPOCH WIND',
                    barges: [
                        { id: 'b1', name: 'TN-LA 06789', order_no: '172', trips: [] },
                        { id: 'b2', name: 'ĐT-TG 15767', order_no: '173', trips: [] }
                    ]
                },
                {
                    id: 'v2',
                    name: 'BL IVY',
                    barges: [
                        { id: 'b3', name: 'TG 13939', order_no: '174', trips: [] },
                        { id: 'b4', name: 'AG 26126', order_no: '175', trips: [] }
                    ]
                }
            ] as any[];

            // 1. EXPORT ticket with typo "KOH 3 " in Tai Xe and Ma lenh = 173
            const exportTicket = classifyWeighbridgeRow({
                soPhieu: '016884/26B',
                maLenh: '173',
                soXe: '77H03966',
                khachHang: 'GỖ BÌNH ĐỊNH',
                kl1: 43260,
                kl2: 11220,
                klHang: 32040,
                ngay1: '24/10/2026',
                gio1: '17:58:02',
                ngay2: '24/10/2026',
                gio2: '18:04:40',
                xuatNhap: 'Xuat',
                loaiHang: 'Viên nén gỗ',
                loaiSalan: 'ĐT TG 15767',
                taiXe: 'KOH 3 ',
                ghiChu: ''
            }, vehicleMap, vessels);

            expect(exportTicket).not.toBeNull();
            expect(exportTicket?.flowType).toBe('EXPORT');
            expect(exportTicket?.warehouseId).toBe('KHO 3');
            expect(exportTicket?.vesselName).toBe('EPOCH WIND');

            // 2. DIRECT ticket with numeric Ghi Chu = 44760 (factoryWeight) and Ma lenh = 172
            const directTicket = classifyWeighbridgeRow({
                soPhieu: '016833/26B',
                maLenh: '172',
                soXe: '50H20256/51R12485',
                khachHang: 'GỖ BÌNH ĐỊNH',
                kl1: 59200,
                kl2: 15920,
                klHang: 43280,
                ngay1: '24/10/2026',
                gio1: '06:51:52',
                ngay2: '24/10/2026',
                gio2: '07:03:00',
                xuatNhap: 'Xuat',
                loaiHang: 'Viên nén gỗ',
                loaiSalan: 'LA 06789',
                taiXe: 'GREEN WOOD',
                ghiChu: '44760'
            }, vehicleMap, vessels);

            expect(directTicket).not.toBeNull();
            expect(directTicket?.flowType).toBe('DIRECT');
            expect(directTicket?.vesselName).toBe('EPOCH WIND');
            expect(directTicket?.factoryWeight).toBe(44.76);
            expect(directTicket?.rawNote).toBe('');
        });
    });

    describe('computeWarehouseFinalTable (Continuous cumulative stock)', () => {
        it('accumulates stock continuously across days and customer changes without resetting', () => {
            const config: WarehouseConfig = {
                warehouseId: 'KHO 1',
                initialStock: 100,
                initialDate: '2026-10-18',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: {
                    '2026-10-20': 'Xuất tàu MV. HENG SHUN'
                }
            };

            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: '1',
                    soPhieu: '101',
                    reportDate: '2026-10-19',
                    weighOutDate: '2026-10-19',
                    weighOutTime: '10:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'GỖ BÌNH ĐỊNH',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H11111',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 50,
                    tareWeight: 10,
                    netWeight: 40
                },
                {
                    id: '2',
                    soPhieu: '102',
                    reportDate: '2026-10-20',
                    weighOutDate: '2026-10-20',
                    weighOutTime: '11:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H22222',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 60,
                    tareWeight: 10,
                    netWeight: 50
                },
                {
                    id: '3',
                    soPhieu: '103',
                    reportDate: '2026-10-20',
                    weighOutDate: '2026-10-20',
                    weighOutTime: '15:00:00',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H33333',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 45,
                    tareWeight: 15,
                    netWeight: 30,
                    bargeInfo: 'DONA 04',
                    vesselName: 'MV. HENG SHUN'
                }
            ];

            const result = computeWarehouseFinalTable('KHO 1', tickets, config);
            expect(result.openingStockBeforeFilter).toBe(100);
            expect(result.rows).toHaveLength(2);
            // Day 1 (2026-10-19): 100 + 40 - 0 = 140
            expect(result.rows[0]?.reportDate).toBe('2026-10-19');
            expect(result.rows[0]?.remainingStockTons).toBe(140);
            expect(result.rows[0]?.remark).toBe('');
            // Day 2 (2026-10-20): 140 + 50 - 30 = 160
            expect(result.rows[1]?.reportDate).toBe('2026-10-20');
            expect(result.rows[1]?.remainingStockTons).toBe(160);
            expect(result.rows[1]?.remark).toBe('Xuất tàu MV. HENG SHUN');
            expect(result.closingStockTons).toBe(160);
        });

        it('computes KHO 4 - BK independently with initialStock 0 and only BK tickets', () => {
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'bk-1', soPhieu: '101', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                    weighOutTime: '08:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'BÁCH KHOA',
                    cargoType: 'Viên nén', vehiclePlate: '77C1', carrierName: 'VT', grossWeight: 50, tareWeight: 20, netWeight: 30
                },
                {
                    id: 'ew-1', soPhieu: '102', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                    weighOutTime: '09:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén', vehiclePlate: '77C2', carrierName: 'VT', grossWeight: 50, tareWeight: 10, netWeight: 40
                },
                {
                    id: 'bk-2', soPhieu: '103', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                    weighOutTime: '14:00', flowType: 'EXPORT', warehouseId: 'KHO 4', customerName: 'BÁCH KHOA',
                    cargoType: 'Viên nén', vehiclePlate: '77C3', carrierName: 'VT', grossWeight: 40, tareWeight: 30, netWeight: 10
                }
            ];

            const configs = WarehouseInventoryService.getDefaultConfigs();
            const resultBK = computeWarehouseFinalTable('KHO 4 - BK', tickets, configs['KHO 4 - BK']!);
            expect(resultBK.totalImportTons).toBe(30);
            expect(resultBK.totalExportTons).toBe(10);
            expect(resultBK.closingStockTons).toBe(20);

            const resultEW = computeWarehouseFinalTable('KHO 4', tickets, configs['KHO 4']!);
            // EW has initial stock 532.55 by default in configs, and imported 40
            expect(resultEW.totalImportTons).toBe(40);
            expect(resultEW.totalExportTons).toBe(0);
        });
    });

    describe('Multi-sheet Excel Report Exporters (INV-05)', () => {
        beforeEach(async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            await WarehouseInventoryService.saveConfig({
                warehouseId: 'KHO 4',
                initialStock: 250,
                initialDate: '2026-10-01',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: { '2026-10-20': 'Xuất tàu MV. HENG SHUN' }
            });
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'IMP_K4_1',
                    soPhieu: '9001',
                    reportDate: '2026-10-20',
                    weighOutDate: '2026-10-20',
                    weighOutTime: '09:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H23564',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 55,
                    tareWeight: 15,
                    netWeight: 40
                },
                {
                    id: 'EXP_K4_1',
                    soPhieu: '9002',
                    reportDate: '2026-10-20',
                    weighOutDate: '2026-10-20',
                    weighOutTime: '14:00:00',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H23564',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 45,
                    tareWeight: 15,
                    netWeight: 30,
                    bargeInfo: 'DONA 04',
                    vesselName: 'MV. HENG SHUN'
                }
            ]);
        });

        it('exports Single-Warehouse workbook with IMPORT 4, EXPORT 4, FINAL 4, XÁ THẲNG (without Data sheet) and live formulas', async () => {
            const { buffer, filename } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4');
            expect(filename).toContain('EW');
            expect(buffer.byteLength).toBeGreaterThan(1000);

            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const sheetNames = wb.worksheets.map(s => s.name);
            expect(sheetNames).toEqual(['IMPORT 4', 'EXPORT 4', 'FINAL 4', 'XÁ THẲNG']);

            const importSheet = wb.getWorksheet('IMPORT 4')!;
            const row6Headers = Array.from({ length: 14 }, (_, i) => String(importSheet.getRow(6).getCell(i + 1).value || ''));
            expect(row6Headers).toEqual([
                'STT (No)',
                'Ngày nhập\nDate',
                'Số phiếu (Serial)',
                'Số xe (Truck no)',
                'T.Lượng vào (Weight in)',
                'T.Lượng ra (Weight out)',
                'T.Lượng hàng (N.Weight)',
                'Ngày cân vào',
                'Ngày cân ra',
                'Cân Nhà Máy',
                'Chênh lệch',
                'Ghi chú',
                'Ghi chú 2',
                'Nhà xe'
            ]);

            const exportSheet = wb.getWorksheet('EXPORT 4')!;
            const exportRow7Headers = Array.from({ length: 14 }, (_, i) => String(exportSheet.getRow(7).getCell(i + 1).value || ''));
            expect(exportRow7Headers).toEqual([
                'STT (No)',
                'Ngày xuất\n(Date)',
                'Số phiếu (Serial)',
                'Số xe (Truck no)',
                'T.Lượng vào (Weight in)',
                'T.Lượng ra (Weight out)',
                'T.Lượng hàng (N.Weight)',
                'Nhập/Xuất (In/Out)',
                'Kho (Warehouse)',
                'Ngày cân vào',
                'Ngày cân ra',
                'Salan',
                'Tàu',
                'Ghi chú'
            ]);
            expect(exportSheet.getRow(9).getCell(1).value).toBe('TỔNG CỘNG');
            const exportTotalG = exportSheet.getRow(9).getCell(7).value as any;
            expect(exportTotalG.formula).toBe('SUBTOTAL(9,G8:G8)');
            expect(exportTotalG.result).toBe(30000);

            const finalSheet = wb.getWorksheet('FINAL 4')!;
            const finalRow7Headers = Array.from({ length: 5 }, (_, i) => String(finalSheet.getRow(7).getCell(i + 1).value || ''));
            expect(finalRow7Headers).toEqual([
                'Ngày\nDate',
                'Trọng lượng nhập \nImported weight',
                'Trọng lượng xuất \nExported weight',
                'Tồn cuối \nStock',
                'Ghi chú\nRemarks '
            ]);
            expect(finalSheet.getRow(7).getCell(6).value).toBeNull();
            const row9ImportCell = finalSheet.getRow(9).getCell(2).value as any;
            const row9StockCell = finalSheet.getRow(9).getCell(4).value as any;
            expect(row9ImportCell.formula).toContain("SUMIFS('IMPORT 4'");
            expect(row9ImportCell.result).toBe(40000);
            expect(row9StockCell.formula).toBe('D8+B9-C9');
            // 250,000 + 40,000 - 30,000 = 260,000 kg
            expect(row9StockCell.result).toBe(260000);

            const directSheet = wb.getWorksheet('XÁ THẲNG')!;
            const directRow7Headers = Array.from({ length: 16 }, (_, i) => String(directSheet.getRow(7).getCell(i + 1).value || ''));
            expect(directRow7Headers).toEqual([
                'STT (No)',
                'Ngày nhập\nDate',
                'Số phiếu (Serial)',
                'Số xe (Truck no)',
                'T.Lượng vào (Weight in)',
                'T.Lượng ra (Weight out)',
                'T.Lượng hàng (N.Weight)',
                'Ngày cân vào',
                'Ngày cân ra',
                'Cân Nhà Máy',
                'Chênh lệch',
                'Ghi chú',
                'Nơi nhận',
                'Tàu',
                'Nhà xe',
                'Loại hàng'
            ]);
        }, 30000);

        it('populates Nhà xe (carrierName) column in Single-Warehouse XÁ THẲNG sheet for KHO 4 Eastwood', async () => {
            const directTicket: WarehouseInventoryTicket = {
                id: 'DIR_K4_EW_CARRIER',
                soPhieu: '9099',
                reportDate: '2026-10-20',
                weighOutDate: '2026-10-20',
                weighOutTime: '11:30:00',
                flowType: 'DIRECT',
                warehouseId: null,
                customerName: 'EASTWOOD',
                cargoType: 'Viên nén gỗ',
                vehiclePlate: '50H-235.64',
                carrierName: 'VẬN TẢI THÀNH CÔNG',
                grossWeight: 56,
                tareWeight: 16,
                netWeight: 40,
                factoryWeight: 39.8,
                bargeInfo: 'DONA 04',
                sourceOrRemark: 'CHƠN THÀNH',
                vesselName: 'MV. HENG SHUN'
            };

            const { buffer } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', {
                tickets: [directTicket]
            });
            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const directSheet = wb.getWorksheet('XÁ THẲNG')!;
            expect(directSheet.getRow(7).getCell(15).value).toBe('Nhà xe');
            expect(directSheet.getRow(8).getCell(15).value).toBe('VẬN TẢI THÀNH CÔNG');
        }, 30000);

        it('exports Combined 1-2-3 Warehouse workbook with horizontal FINAL layout', async () => {
            const { buffer, filename } = await WarehouseInventoryService.exportCombined123WarehouseWorkbook();
            expect(filename).toContain('GBD');
            expect(buffer.byteLength).toBeGreaterThan(1000);

            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const sheetNames = wb.worksheets.map(s => s.name);
            expect(sheetNames).toEqual([
                'FINAL',
                'IMPORT 1',
                'EXPORT 1',
                'IMPORT 2',
                'EXPORT 2',
                'IMPORT KHO 3',
                'EXPORT KH 3',
                'XÁ THẲNG'
            ]);
            expect(wb.getWorksheet('Data')).toBeUndefined();

            const import1Sheet = wb.getWorksheet('IMPORT 1')!;
            expect(import1Sheet.getRow(13).getCell(1).value).toContain('STT');
            expect(import1Sheet.getRow(13).getCell(18).value).toContain('Ghi chú');

            const export1Sheet = wb.getWorksheet('EXPORT 1')!;
            expect(export1Sheet.getRow(7).getCell(1).value).toContain('STT');
            expect(export1Sheet.getRow(7).getCell(14).value).toContain('Nhà xe');

            const directSheet = wb.getWorksheet('XÁ THẲNG')!;
            expect(directSheet.getRow(12).getCell(1).value).toContain('STT');
            expect(directSheet.getRow(12).getCell(19).value).toContain('Nhà xe');
        }, 30000);

        it('exports full 8-sheet workbook when calling exportSingleWarehouseWorkbook for Kho 1, 2, or 3', async () => {
            const { buffer } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 1');
            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);
            expect(wb.worksheets.map(s => s.name)).toEqual([
                'FINAL',
                'IMPORT 1',
                'EXPORT 1',
                'IMPORT 2',
                'EXPORT 2',
                'IMPORT KHO 3',
                'EXPORT KH 3',
                'XÁ THẲNG'
            ]);
            expect(wb.getWorksheet('Data')).toBeUndefined();
        }, 30000);

        it('exports Single-Warehouse workbook for KHO 4 - BK with _BK_ in filename and proper sheets', async () => {
            const { buffer, filename } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4 - BK');
            expect(filename).toContain('_BK_');
            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);
            expect(wb.worksheets.map(s => s.name)).toEqual([
                'IMPORT 4',
                'EXPORT 4',
                'FINAL 4',
                'XÁ THẲNG'
            ]);
        }, 30000);

        it('clears only Kho 4 direct tickets when target is DIRECT_KHO4', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'DIR_K4', soPhieu: '1', reportDate: '2026-10-20', weighOutDate: '2026-10-20',
                    weighOutTime: '10:00', flowType: 'DIRECT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén', vehiclePlate: '50H1', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
                },
                {
                    id: 'DIR_GBD', soPhieu: '2', reportDate: '2026-10-20', weighOutDate: '2026-10-20',
                    weighOutTime: '10:00', flowType: 'DIRECT', warehouseId: 'KHO 1', customerName: 'GỖ BÌNH ĐỊNH',
                    cargoType: 'Viên nén', vehiclePlate: '50H2', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
                }
            ]);

            await WarehouseInventoryService.clearWarehouseTickets('DIRECT_KHO4');
            const remaining = await WarehouseInventoryService.getAllTickets();
            expect(remaining).toHaveLength(1);
            expect(remaining[0]?.id).toBe('DIR_GBD');
        });

        it('clears only Bach Khoa tickets when target is KHO 4 - BK', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'BK_1', soPhieu: '1', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                    weighOutTime: '10:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'BÁCH KHOA',
                    cargoType: 'Viên nén', vehiclePlate: '50H1', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
                },
                {
                    id: 'EW_1', soPhieu: '2', reportDate: '2026-11-10', weighOutDate: '2026-11-10',
                    weighOutTime: '10:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén', vehiclePlate: '50H2', carrierName: 'NN', grossWeight: 50, tareWeight: 10, netWeight: 40
                }
            ]);
            await WarehouseInventoryService.clearWarehouseTickets('KHO 4 - BK');
            const remaining = await WarehouseInventoryService.getAllTickets();
            expect(remaining).toHaveLength(1);
            expect(remaining[0]?.id).toBe('EW_1');
        });

        it('imports small Kg adjustment rows (e.g. -40 kg Clear chênh lệch) as -0.04 Tons instead of -40 Tons when sheet uses Kg', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet('EXPORT KHO 4');
            ws.getRow(6).values = ['STT', 'Số phiếu', 'Ngày', 'Giờ ra', 'Biển số', 'KL Tổng', 'KL Bì', 'KL Hàng', 'Sà lan', 'Tàu', 'Kho', 'Nhập/Xuất', 'Khách hàng', 'Nhà xe', 'Ghi chú'];
            ws.getRow(7).values = [1, '101', '2026-03-14', '10:00:00', '50H29839', 41140, 18300, 22840, 'VL 15711', '', 'Kho 4', 'Xuất', 'Eastwood', 'NGUYÊN NGỌC', ''];
            ws.getRow(8).values = [321, 'Clear chênh lệch', '2026-03-14', '', '', 0, 0, -40, '', '', 'Kho 4', 'Xuất', 'Eastwood', '', ''];

            const buf = await wb.xlsx.writeBuffer();
            const file = new File([buf], 'test_clear_40kg.xlsx', {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            });
            await WarehouseInventoryService.importHistoricalExcelWorkbook(file);

            const tickets = await WarehouseInventoryService.getAllTickets();
            const clearTicket = tickets.find(t => t.soPhieu === 'Clear chênh lệch');
            expect(clearTicket).toBeDefined();
            expect(clearTicket?.netWeight).toBe(-0.04);
        });

        it('preserves 1000 kg (1 Ton) on EXPORT_KHO 1_XECLEAR_2026-03-14_86 and saves ticket edits across reload', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'EXPORT_KHO 1_XECLEAR_2026-03-14_86',
                    soPhieu: '',
                    maLenh: 'Xuất',
                    reportDate: '2026-03-14',
                    weighInDate: '2026-03-14',
                    weighInTime: '',
                    weighOutDate: '2026-03-14',
                    weighOutTime: '',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'GỖ BÌNH ĐỊNH',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: 'XE_CLEAR',
                    carrierName: '',
                    grossWeight: 0,
                    tareWeight: 0,
                    netWeight: 1,
                    factoryWeight: null,
                    bargeInfo: '',
                    vesselName: '',
                    sourceOrRemark: 'Kho 1',
                    rawNote: 'Clear chênh lệch'
                }
            ]);

            let loaded = await WarehouseInventoryService.getAllTickets();
            expect(loaded).toHaveLength(1);
            expect(loaded[0]?.netWeight).toBe(1);

            const edited = { ...loaded[0]!, netWeight: 1.5, rawNote: 'Đã sửa 1500kg' };
            await WarehouseInventoryService.updateTicket(edited);

            loaded = await WarehouseInventoryService.getAllTickets();
            expect(loaded[0]?.netWeight).toBe(1.5);
            expect(loaded[0]?.rawNote).toBe('Đã sửa 1500kg');
        });

        it('preserves Excel time Date cells (1899-12-30) and classifies Xuat rows where Loai Salan holds KHO 4', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet('Sheet1');
            ws.getRow(1).values = [
                'So phieu', 'Ma lenh', 'So xe', 'Khach hang', 'KL can lan 1', 'KL can lan 2', 'KL hang',
                'Ngay can lan 1', 'Gio can lan 1', 'Ngay can lan 2', 'Gio can lan 2', 'Xuat/Nhap',
                'Loai hang', 'Loai Salan', 'Tai Xe', 'Ghi chu'
            ];
            ws.getRow(2).values = [
                '016918/26B', '175', '50H 35185', 'CÔNG TY EASTWOOD ENERGY', 20980, 49500, 28520,
                new Date(Date.UTC(2026, 9, 25)),
                new Date(Date.UTC(1899, 11, 30, 7, 36, 6)),
                new Date(Date.UTC(2026, 9, 25)),
                new Date(Date.UTC(1899, 11, 30, 8, 21, 56)),
                'Xuat', 'Viên Nén Gỗ (FSC Mix 1%)', 'KHO 4', 'HÀNG BỤI', 'HÀNG BỤI SÀN TRẢ NHÀ MÁY'
            ];

            const buf = await wb.xlsx.writeBuffer();
            const file = new File([buf], 'Book2.xlsx', {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            });
            await WarehouseInventoryService.importWeighbridgeCsvFiles([file]);

            const tickets = await WarehouseInventoryService.getAllTickets();
            const t = tickets.find(x => x.soPhieu === '016918/26B');
            expect(t).toBeDefined();
            expect(t?.flowType).toBe('EXPORT');
            expect(t?.warehouseId).toBe('KHO 4');
            expect(t?.bargeInfo).toBe('HÀNG BỤI');
            expect(t?.weighInTime).toBe('07:36:06');
            expect(t?.weighOutTime).toBe('08:21:56');

            // Verify exported worksheet writes 'Xuất' in column 8 instead of maLenh ('175')
            const outWb = new ExcelJS.Workbook();
            const outWs = outWb.addWorksheet('EXPORT');
            WarehouseInventoryService.populateExportWorksheet(outWs, 'KHO 4', 'EASTWOOD', [t!]);
            expect(outWs.getRow(8).getCell(8).value).toBe('Xuất');
        });
    });

    describe('Duplicate Scanning & Smart Deduplication', () => {
        beforeEach(async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
        });

        it('1. Re-importing the exact same CSV file does not duplicate tickets, reports newCount/duplicateCount, and preserves manual edits', async () => {
            const csvText = [
                'So phieu,Ma lenh,So xe,Khach hang,KL can lan 1,KL can lan 2,KL hang,Ngay can lan 1,Gio can lan 1,Ngay can lan 2,Gio can lan 2,Xuat/Nhap,Loai hang,Loai Salan,Tai Xe,Ghi chu',
                '007209/26A,,60C 37772,CÔNG TY EASTWOOD ENERGY,45300,16000,29300,24/10/2026,08:40:00,24/10/2026,09:03:41,Nhap,Viên Nén Gỗ,KHO 4,ĐỒNG NAI,'
            ].join('\n');
            const file1 = new File([csvText], '2410 cc1.csv', { type: 'text/csv' });

            const sum1 = await WarehouseInventoryService.importWeighbridgeCsvFiles([file1]);
            expect(sum1.importedCount).toBe(1);
            expect(sum1.newCount).toBe(1);
            expect(sum1.duplicateCount).toBe(0);

            // Manually edit factoryWeight and rawNote on the imported ticket
            const ticketsAfterFirst = await WarehouseInventoryService.getAllTickets();
            expect(ticketsAfterFirst).toHaveLength(1);
            const edited = { ...ticketsAfterFirst[0]!, factoryWeight: 29.1, rawNote: 'Ghi chú sửa tay' };
            await WarehouseInventoryService.updateTicket(edited);

            // Re-import the exact same CSV file
            const file2 = new File([csvText], '2410 cc1.csv', { type: 'text/csv' });
            const sum2 = await WarehouseInventoryService.importWeighbridgeCsvFiles([file2]);
            expect(sum2.importedCount).toBe(1);
            expect(sum2.newCount).toBe(0);
            expect(sum2.duplicateCount).toBe(1);

            const ticketsAfterSecond = await WarehouseInventoryService.getAllTickets();
            expect(ticketsAfterSecond).toHaveLength(1);
            expect(ticketsAfterSecond[0]?.factoryWeight).toBe(29.1);
            expect(ticketsAfterSecond[0]?.rawNote).toBe('Ghi chú sửa tay');
        });

        it('2. Cross-format deduplication: Historical Excel ticket (_rowNum ID) + Daily CSV ticket (_HH:mm:ss ID) with same soPhieu merge into 1 row', async () => {
            // Simulate a ticket already imported from Historical Excel (ID ends with row index _2191)
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'IMPORT_KHO 4_007124/26A_2026-10-21_2191',
                    soPhieu: '007124/26A',
                    maLenh: '',
                    reportDate: '2026-10-21',
                    weighInDate: '2026-10-21',
                    weighInTime: '09:05:10',
                    weighOutDate: '2026-10-21',
                    weighOutTime: '09:28:28',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H 17116',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 54.88,
                    tareWeight: 16.0,
                    netWeight: 38.88,
                    factoryWeight: 38.5,
                    bargeInfo: '',
                    vesselName: '',
                    sourceOrRemark: 'BÌNH PHƯỚC',
                    rawNote: 'Từ file lịch sử'
                }
            ]);

            // Now import a Daily CSV containing the same ticket 007124/26A (which generates ID ending in _09:28:28)
            const csvText = [
                'So phieu,Ma lenh,So xe,Khach hang,KL can lan 1,KL can lan 2,KL hang,Ngay can lan 1,Gio can lan 1,Ngay can lan 2,Gio can lan 2,Xuat/Nhap,Loai hang,Loai Salan,Tai Xe,Ghi chu',
                '007124/26A,,50H 17116,CÔNG TY EASTWOOD ENERGY,54880,16000,38880,21/10/2026,09:05:10,21/10/2026,09:28:28,Nhap,Viên Nén Gỗ,KHO 4,BÌNH PHƯỚC,'
            ].join('\n');
            const file = new File([csvText], '2110 cc1.csv', { type: 'text/csv' });
            const summary = await WarehouseInventoryService.importWeighbridgeCsvFiles([file]);

            expect(summary.newCount).toBe(0);
            expect(summary.duplicateCount).toBe(1);

            const all = await WarehouseInventoryService.getAllTickets();
            expect(all).toHaveLength(1);
            expect(all[0]?.id).toBe('IMPORT_KHO 4_007124/26A_2026-10-21_2191');
            expect(all[0]?.factoryWeight).toBe(38.5);
            expect(all[0]?.rawNote).toBe('Từ file lịch sử');
        });

        it('3. Re-classified ticket deduplication: fixing a swapped CSV row from DIRECT to EXPORT KHO 4 replaces the old DIRECT ticket', async () => {
            // Previously misclassified as DIRECT
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'DIRECT_016918/26B_2026-10-25_08:21:56',
                    soPhieu: '016918/26B',
                    maLenh: '',
                    reportDate: '2026-10-25',
                    weighInDate: '2026-10-25',
                    weighInTime: '07:36:06',
                    weighOutDate: '2026-10-25',
                    weighOutTime: '08:21:56',
                    flowType: 'DIRECT',
                    warehouseId: null,
                    customerName: 'CÔNG TY EASTWOOD ENERGY',
                    cargoType: 'Viên Nén Gỗ',
                    vehiclePlate: '50H 35185',
                    carrierName: '',
                    grossWeight: 49.5,
                    tareWeight: 20.98,
                    netWeight: 28.52,
                    factoryWeight: null,
                    bargeInfo: 'HÀNG BỤI',
                    vesselName: 'HÀNG BỤI SÀN TRẢ NHÀ MÁY',
                    sourceOrRemark: 'KHO 4',
                    rawNote: 'HÀNG BỤI SÀN TRẢ NHÀ MÁY'
                }
            ]);

            // Now import corrected row classified as EXPORT KHO 4
            const csvText = [
                'So phieu,Ma lenh,So xe,Khach hang,KL can lan 1,KL can lan 2,KL hang,Ngay can lan 1,Gio can lan 1,Ngay can lan 2,Gio can lan 2,Xuat/Nhap,Loai hang,Loai Salan,Tai Xe,Ghi chu',
                '016918/26B,,50H 35185,CÔNG TY EASTWOOD ENERGY,20980,49500,28520,25/10/2026,07:36:06,25/10/2026,08:21:56,Xuat,Viên Nén Gỗ,HÀNG BỤI,KHO 4,HÀNG BỤI SÀN TRẢ NHÀ MÁY'
            ].join('\n');
            const file = new File([csvText], '2510 cc2.csv', { type: 'text/csv' });
            const summary = await WarehouseInventoryService.importWeighbridgeCsvFiles([file]);

            expect(summary.duplicateCount).toBe(1);

            const all = await WarehouseInventoryService.getAllTickets();
            expect(all).toHaveLength(1);
            expect(all[0]?.flowType).toBe('EXPORT');
            expect(all[0]?.warehouseId).toBe('KHO 4');
            expect(all[0]?.id).toBe('EXPORT_KHO 4_016918/26B_2026-10-25_08:21:56');
        });

        it('4. Intra-file duplicate rows: a CSV containing the same ticket twice only saves 1 record', async () => {
            const csvText = [
                'So phieu,Ma lenh,So xe,Khach hang,KL can lan 1,KL can lan 2,KL hang,Ngay can lan 1,Gio can lan 1,Ngay can lan 2,Gio can lan 2,Xuat/Nhap,Loai hang,Loai Salan,Tai Xe,Ghi chu',
                '016970/26B,175,50E 34118,CÔNG TY EASTWOOD ENERGY,15000,45700,30700,26/10/2026,03:10:00,26/10/2026,03:44:55,Xuat,Viên Nén Gỗ,TH 18,KHO 4,BL IVY',
                '016970/26B,175,50E 34118,CÔNG TY EASTWOOD ENERGY,15000,45700,30700,26/10/2026,03:10:00,26/10/2026,03:44:55,Xuat,Viên Nén Gỗ,TH 18,KHO 4,BL IVY'
            ].join('\n');
            const file = new File([csvText], 'dup_in_same_file.csv', { type: 'text/csv' });
            const summary = await WarehouseInventoryService.importWeighbridgeCsvFiles([file]);

            expect(summary.importedCount).toBe(2);
            expect(summary.newCount).toBe(1);
            expect(summary.duplicateCount).toBe(1);

            const all = await WarehouseInventoryService.getAllTickets();
            expect(all).toHaveLength(1);
        });

        it('5. Fallback deduplication when soPhieu is empty (by Plate + Date + NetWeight + Time), while keeping distinct XE_CLEAR adjustment rows', async () => {
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'IMPORT_KHO 4_50H17116_2026-10-21_100',
                    soPhieu: '',
                    reportDate: '2026-10-21',
                    weighOutDate: '2026-10-21',
                    weighOutTime: '09:28:28',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H-171.16',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 54.88,
                    tareWeight: 16.0,
                    netWeight: 38.88
                },
                {
                    id: 'EXPORT_KHO 1_XECLEAR_2026-03-14_86',
                    soPhieu: '',
                    reportDate: '2026-03-14',
                    weighOutDate: '2026-03-14',
                    weighOutTime: '',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'GỖ BÌNH ĐỊNH',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: 'XE_CLEAR',
                    carrierName: '',
                    grossWeight: 0,
                    tareWeight: 0,
                    netWeight: 1.0,
                    rawNote: 'Clear chênh lệch đợt 1'
                }
            ]);

            // Save a duplicate no-serial ticket with different ID format + a second distinct XE_CLEAR row
            const stats = await WarehouseInventoryService.saveTicketsBulkWithStats(
                [
                    {
                        id: 'IMPORT_KHO 4_50H17116_2026-10-21_09:28:28',
                        soPhieu: '',
                        reportDate: '2026-10-21',
                        weighOutDate: '2026-10-21',
                        weighOutTime: '09:28:28',
                        flowType: 'IMPORT',
                        warehouseId: 'KHO 4',
                        customerName: 'EASTWOOD',
                        cargoType: 'Viên nén gỗ',
                        vehiclePlate: '50H 17116',
                        carrierName: 'NGUYÊN NGỌC',
                        grossWeight: 54.88,
                        tareWeight: 16.0,
                        netWeight: 38.88
                    },
                    {
                        id: 'EXPORT_KHO 1_XECLEAR_2026-08-02_281',
                        soPhieu: '',
                        reportDate: '2026-08-02',
                        weighOutDate: '2026-08-02',
                        weighOutTime: '',
                        flowType: 'EXPORT',
                        warehouseId: 'KHO 1',
                        customerName: 'GỖ BÌNH ĐỊNH',
                        cargoType: 'Viên nén gỗ',
                        vehiclePlate: 'XE_CLEAR',
                        carrierName: '',
                        grossWeight: 0,
                        tareWeight: 0,
                        netWeight: 1.0,
                        rawNote: 'Clear chênh lệch đợt 2'
                    }
                ],
                { preserveExistingFields: true }
            );

            expect(stats.newCount).toBe(1);
            expect(stats.duplicateCount).toBe(1);

            const all = await WarehouseInventoryService.getAllTickets();
            expect(all).toHaveLength(3);
        });

        it('does not resurrect orphaned stale local tickets (e.g. old KHO 4 - BK before 5/11) when Supabase Cloud returns authoritative data', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');

            // Giả lập máy tính đang lưu cache cục bộ (IndexedDB) có phiếu cũ Bách Khoa trước ngày 5/11
            mockStore.set('warehouse_inventory_tickets', [
                {
                    id: 'IMPORT_KHO 4_OLD_BK_1101',
                    soPhieu: 'OLD_BK_1',
                    maLenh: '',
                    reportDate: '2026-11-01',
                    weighOutDate: '2026-11-01',
                    weighOutTime: '08:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'BÁCH KHOA',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '51C-999.99',
                    carrierName: 'CÔNG TY CŨ',
                    grossWeight: 50,
                    tareWeight: 15,
                    netWeight: 35
                }
            ]);

            // Supabase Cloud thực tế chỉ có dữ liệu từ ngày 05/11 trở đi
            const spy = vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
                if (table === 'warehouse_inventory_tickets') {
                    const remoteChain: any = {
                        select: () => remoteChain,
                        order: () => remoteChain,
                        range: () =>
                            Promise.resolve({
                                data: [
                                    {
                                        id: 'IMPORT_KHO 4_NEW_BK_1106',
                                        so_phieu: 'NEW_BK_1',
                                        ma_lenh: '',
                                        report_date: '2026-11-06',
                                        weigh_out_date: '2026-11-06',
                                        weigh_out_time: '09:00:00',
                                        flow_type: 'IMPORT',
                                        warehouse_id: 'KHO 4',
                                        customer_name: 'BÁCH KHOA',
                                        cargo_type: 'Viên nén gỗ',
                                        vehicle_plate: '50E-837.94',
                                        carrier_name: 'VẬN TẢI MỚI',
                                        gross_weight: 50,
                                        tare_weight: 15,
                                        net_weight: 35
                                    }
                                ],
                                error: null
                            })
                    };
                    return remoteChain;
                }
                const emptyChain: any = {
                    select: () => emptyChain,
                    eq: () => emptyChain,
                    order: () => emptyChain,
                    range: () => Promise.resolve({ data: [], error: null }),
                    single: () => Promise.resolve({ data: { settings: {} }, error: null })
                };
                return emptyChain;
            });

            try {
                const loaded = await WarehouseInventoryService.getAllTickets();
                expect(loaded).toHaveLength(1);
                expect(loaded[0]!.id).toBe('IMPORT_KHO 4_NEW_BK_1106');
                expect(loaded[0]!.reportDate).toBe('2026-11-06');

                // Kiểm tra lại cache cục bộ trên máy cũng đã được làm sạch theo Cloud
                const localAfter = mockStore.get('warehouse_inventory_tickets');
                expect(localAfter).toHaveLength(1);
                expect(localAfter[0].id).toBe('IMPORT_KHO 4_NEW_BK_1106');
            } finally {
                spy.mockRestore();
            }
        });

        it('clears KHO 4 - BK completely (tickets in <=80 chunks, initialStock, dailyRemarks) so FINAL table is completely empty', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');

            const bkTickets: WarehouseInventoryTicket[] = Array.from({ length: 120 }, (_, i) => ({
                id: `BK_BATCH_${i}`,
                soPhieu: `BK_${i}`,
                reportDate: '2026-11-10',
                weighOutDate: '2026-11-10',
                weighOutTime: '10:00:00',
                flowType: 'IMPORT',
                warehouseId: 'KHO 4',
                customerName: 'BÁCH KHOA',
                cargoType: 'Viên nén',
                vehiclePlate: '50H1',
                carrierName: 'NN',
                grossWeight: 50,
                tareWeight: 10,
                netWeight: 40
            }));
            bkTickets.push({
                id: 'EW_KEEP_1',
                soPhieu: 'EW_1',
                reportDate: '2026-11-10',
                weighOutDate: '2026-11-10',
                weighOutTime: '10:00:00',
                flowType: 'IMPORT',
                warehouseId: 'KHO 4',
                customerName: 'EASTWOOD',
                cargoType: 'Viên nén',
                vehiclePlate: '50H2',
                carrierName: 'NN',
                grossWeight: 50,
                tareWeight: 10,
                netWeight: 40
            });
            await WarehouseInventoryService.saveTicketsBulk(bkTickets);
            await WarehouseInventoryService.saveConfig({
                warehouseId: 'KHO 4 - BK',
                initialStock: 500,
                initialDate: '2026-11-01',
                currentCustomer: 'BÁCH KHOA',
                dailyRemarks: { '2026-11-10': 'Ghi chú cũ' }
            });

            const deleteChunkSizes: number[] = [];
            const spy = vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
                if (table === 'warehouse_inventory_tickets') {
                    const chain: any = {
                        select: () => chain,
                        order: () => chain,
                        range: () => Promise.resolve({ data: [], error: null }),
                        delete: () => ({
                            in: (_col: string, ids: string[]) => {
                                deleteChunkSizes.push(ids.length);
                                return Promise.resolve({ error: null });
                            }
                        })
                    };
                    return chain;
                }
                const chain: any = {
                    select: () => chain,
                    eq: () => chain,
                    upsert: () => Promise.resolve({ error: null }),
                    delete: () => ({
                        eq: () => Promise.resolve({ error: null })
                    })
                };
                return chain;
            });

            try {
                await WarehouseInventoryService.clearWarehouseTickets('KHO 4 - BK');
            } finally {
                spy.mockRestore();
            }

            // Chunk size phải <= 80 để không vượt giới hạn độ dài URL của Supabase PostgREST
            expect(deleteChunkSizes.length).toBeGreaterThanOrEqual(2);
            expect(Math.max(...deleteChunkSizes)).toBeLessThanOrEqual(80);

            const remainingTickets = await WarehouseInventoryService.getAllTickets();
            expect(remainingTickets).toHaveLength(1);
            expect(remainingTickets[0]?.id).toBe('EW_KEEP_1');

            const updatedConfigs = await WarehouseInventoryService.getConfigs();
            const bkConfig = updatedConfigs['KHO 4 - BK']!;
            expect(bkConfig.initialStock).toBe(0);
            expect(bkConfig.initialDate).toBe('');
            expect(bkConfig.dailyRemarks).toEqual({});

            const finalCalc = computeWarehouseFinalTable('KHO 4 - BK', remainingTickets, bkConfig, {
                allConfigs: updatedConfigs
            });
            expect(finalCalc.rows).toHaveLength(0);
            expect(finalCalc.openingStockBeforeFilter).toBe(0);
            expect(finalCalc.totalImportTons).toBe(0);
            expect(finalCalc.totalExportTons).toBe(0);
            expect(finalCalc.totalDirectTons).toBe(0);
            expect(finalCalc.closingStockTons).toBe(0);
        });

        it('deduplicates tickets sharing the same real soPhieu (e.g. 007120/26A on 2026-10-20 in KHO 3) across different IDs and plate formats', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');

            const deletedIds: string[] = [];
            const spy = vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
                if (table === 'warehouse_inventory_tickets') {
                    const remoteChain: any = {
                        select: () => remoteChain,
                        order: () => remoteChain,
                        range: () =>
                            Promise.resolve({
                                data: [
                                    {
                                        id: 'IMPORT_KHO 3_007120/26A_2026-10-20_142',
                                        so_phieu: '007120/26A',
                                        ma_lenh: '',
                                        report_date: '2026-10-20',
                                        weigh_out_date: '2026-10-20',
                                        weigh_out_time: '00:00:00',
                                        flow_type: 'IMPORT',
                                        warehouse_id: 'KHO 3',
                                        customer_name: 'GỖ BÌNH ĐỊNH',
                                        cargo_type: 'Viên nén',
                                        vehicle_plate: '50H-123.45',
                                        carrier_name: 'NHÀ XE A',
                                        gross_weight: 45,
                                        tare_weight: 15,
                                        net_weight: 30
                                    },
                                    {
                                        id: 'IMPORT_KHO 3_007120/26A_2026-10-20_08:30:00',
                                        so_phieu: '007120/26A',
                                        ma_lenh: '',
                                        report_date: '2026-10-20',
                                        weigh_out_date: '2026-10-20',
                                        weigh_out_time: '08:30:00',
                                        flow_type: 'IMPORT',
                                        warehouse_id: 'KHO 3',
                                        customer_name: 'GỖ BÌNH ĐỊNH',
                                        cargo_type: 'Viên nén',
                                        vehicle_plate: '50H-123.45 / 51R-678.90',
                                        carrier_name: '',
                                        gross_weight: 45,
                                        tare_weight: 15,
                                        net_weight: 30
                                    }
                                ],
                                error: null
                            }),
                        delete: () => ({
                            in: (_col: string, ids: string[]) => {
                                deletedIds.push(...ids);
                                return Promise.resolve({ error: null });
                            }
                        }),
                        upsert: () => Promise.resolve({ error: null })
                    };
                    return remoteChain;
                }
                const emptyChain: any = {
                    select: () => emptyChain,
                    eq: () => emptyChain,
                    order: () => emptyChain,
                    range: () => Promise.resolve({ data: [], error: null }),
                    single: () => Promise.resolve({ data: { settings: {} }, error: null })
                };
                return emptyChain;
            });

            try {
                const loaded = await WarehouseInventoryService.getAllTickets(true);
                expect(loaded).toHaveLength(1);
                expect(loaded[0]!.soPhieu).toBe('007120/26A');
                expect(loaded[0]!.carrierName).toBe('NHÀ XE A');
                expect(deletedIds).toContain('IMPORT_KHO 3_007120/26A_2026-10-20_08:30:00');
            } finally {
                spy.mockRestore();
            }
        });
    });

    describe('Eastwood (KHO 4) vs Bach Khoa (KHO 4 - BK) isolation', () => {
        it('keeps Eastwood KHO 4 tickets and config intact when importing a Bách Khoa historical Excel workbook', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');

            // Seed existing Eastwood (KHO 4) config and ticket
            await WarehouseInventoryService.saveConfig({
                warehouseId: 'KHO 4',
                initialStock: 1500,
                initialDate: '2026-03-01',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: { '2026-03-14': 'EW remark' }
            });
            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'IMPORT_KHO 4_EW001_2026-03-14_10',
                    soPhieu: 'EW001',
                    maLenh: '',
                    reportDate: '2026-03-14',
                    weighInDate: '2026-03-14',
                    weighInTime: '08:00:00',
                    weighOutDate: '2026-03-14',
                    weighOutTime: '08:15:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'CÔNG TY CP EASTWOOD ENERGY',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H11111',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 50,
                    tareWeight: 15,
                    netWeight: 35,
                    factoryWeight: null,
                    bargeInfo: '',
                    vesselName: '',
                    sourceOrRemark: 'EW Source',
                    rawNote: ''
                }
            ]);

            // Build a Bách Khoa historical Excel workbook WITHOUT explicit Customer column on IMPORT rows
            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            const wsImp = wb.addWorksheet('IMPORT KHO 4');
            wsImp.getRow(3).values = ['', 'Khách hàng:', 'BÁCH KHOA'];
            wsImp.getRow(6).values = ['STT', 'Số phiếu', 'Ngày', 'Giờ ra', 'Biển số', 'KL Tổng', 'KL Bì', 'KL Hàng', 'Nhà xe', 'Nơi nhận'];
            wsImp.getRow(7).values = [1, 'BK001', '2026-03-15', '09:00:00', '50H22222', 45000, 15000, 30000, 'BK TRANS', 'BK Source'];

            const wsFinal = wb.addWorksheet('FINAL');
            wsFinal.getRow(7).values = ['Ngày', 'Trọng lượng nhập', 'Trọng lượng xuất', 'Tồn cuối', 'Xá thẳng', 'Ghi chú'];
            wsFinal.getRow(8).values = ['Tồn đầu', 0, 0, 500000, 0, ''];
            wsFinal.getRow(9).values = ['2026-03-15', 30000, 0, 530000, 0, 'BK daily note'];

            const buf = await wb.xlsx.writeBuffer();
            const file = new File([buf], 'WL_KHO4_BK_20260315.xlsx', {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            });

            const summary = await WarehouseInventoryService.importHistoricalExcelWorkbook(file, 'KHO 4 - BK');

            expect(summary.warehousesUpdated).toEqual(['KHO 4 - BK']);
            expect(summary.importFlowCount).toBe(1);

            const tickets = await WarehouseInventoryService.getAllTickets(true);
            const ewTickets = tickets.filter(t => t.soPhieu === 'EW001');
            const bkTickets = tickets.filter(t => t.soPhieu === 'BK001');
            expect(ewTickets).toHaveLength(1);
            expect(ewTickets[0]?.customerName).toBe('CÔNG TY CP EASTWOOD ENERGY');
            expect(bkTickets).toHaveLength(1);
            expect(bkTickets[0]?.warehouseId).toBe('KHO 4');
            expect(bkTickets[0]?.customerName).toBe('BÁCH KHOA');

            const configs = await WarehouseInventoryService.getConfigs(true);
            expect(configs['KHO 4']?.currentCustomer).toBe('EASTWOOD');
            expect(configs['KHO 4']?.initialStock).toBe(1500);
            expect(configs['KHO 4']?.initialDate).toBe('2026-03-01');
            expect(configs['KHO 4']?.dailyRemarks['2026-03-14']).toBe('EW remark');

            expect(configs['KHO 4 - BK']?.currentCustomer).toBe('BÁCH KHOA');
            expect(configs['KHO 4 - BK']?.initialStock).toBe(500);
            expect(configs['KHO 4 - BK']?.dailyRemarks['2026-03-15']).toBe('BK daily note');
        });

        it('does not deduplicate Eastwood and Bách Khoa tickets sharing soPhieu or fallback key, and preserves customerName when incoming is empty', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');

            await WarehouseInventoryService.saveTicketsBulk([
                {
                    id: 'IMPORT_KHO 4_SHARED01_2026-03-14_08:00:00',
                    soPhieu: 'SHARED01',
                    maLenh: '',
                    reportDate: '2026-03-14',
                    weighInDate: '2026-03-14',
                    weighInTime: '08:00:00',
                    weighOutDate: '2026-03-14',
                    weighOutTime: '08:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'CÔNG TY CP EASTWOOD ENERGY',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H99999',
                    carrierName: 'XE A',
                    grossWeight: 50,
                    tareWeight: 15,
                    netWeight: 35,
                    factoryWeight: null,
                    bargeInfo: '',
                    vesselName: '',
                    sourceOrRemark: ''
                },
                {
                    id: 'IMPORT_KHO 4_50H88888_2026-03-14_1',
                    soPhieu: '',
                    maLenh: '',
                    reportDate: '2026-03-14',
                    weighInDate: '2026-03-14',
                    weighInTime: '09:00:00',
                    weighOutDate: '2026-03-14',
                    weighOutTime: '09:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ',
                    vehiclePlate: '50H88888',
                    carrierName: 'XE B',
                    grossWeight: 48,
                    tareWeight: 15,
                    netWeight: 33,
                    factoryWeight: null,
                    bargeInfo: '',
                    vesselName: '',
                    sourceOrRemark: ''
                }
            ]);

            const stats = await WarehouseInventoryService.saveTicketsBulkWithStats(
                [
                    // Same soPhieu & plate as Eastwood ticket, but Bách Khoa customer -> must NOT merge
                    {
                        id: 'IMPORT_KHO 4_SHARED01_2026-03-14_08:05:00_BK',
                        soPhieu: 'SHARED01',
                        maLenh: '',
                        reportDate: '2026-03-14',
                        weighInDate: '2026-03-14',
                        weighInTime: '08:05:00',
                        weighOutDate: '2026-03-14',
                        weighOutTime: '08:05:00',
                        flowType: 'IMPORT',
                        warehouseId: 'KHO 4',
                        customerName: 'BÁCH KHOA',
                        cargoType: 'Viên nén gỗ',
                        vehiclePlate: '50H99999',
                        carrierName: 'XE A',
                        grossWeight: 50,
                        tareWeight: 15,
                        netWeight: 35,
                        factoryWeight: null,
                        bargeInfo: '',
                        vesselName: '',
                        sourceOrRemark: ''
                    },
                    // Same fallback key (no soPhieu, same date, plate, netWeight) as Eastwood, but Bách Khoa -> must NOT merge
                    {
                        id: 'IMPORT_KHO 4_50H88888_2026-03-14_2_BK',
                        soPhieu: '',
                        maLenh: '',
                        reportDate: '2026-03-14',
                        weighInDate: '2026-03-14',
                        weighInTime: '09:00:00',
                        weighOutDate: '2026-03-14',
                        weighOutTime: '09:00:00',
                        flowType: 'IMPORT',
                        warehouseId: 'KHO 4',
                        customerName: 'BÁCH KHOA',
                        cargoType: 'Viên nén gỗ',
                        vehiclePlate: '50H88888',
                        carrierName: 'XE B',
                        grossWeight: 48,
                        tareWeight: 15,
                        netWeight: 33,
                        factoryWeight: null,
                        bargeInfo: '',
                        vesselName: '',
                        sourceOrRemark: ''
                    },
                    // Legitimate duplicate of Eastwood SHARED01 with empty customerName -> must merge AND preserve Eastwood customerName
                    {
                        id: 'IMPORT_KHO 4_SHARED01_2026-03-14_DUP',
                        soPhieu: 'SHARED01',
                        maLenh: '',
                        reportDate: '2026-03-14',
                        weighInDate: '2026-03-14',
                        weighInTime: '',
                        weighOutDate: '2026-03-14',
                        weighOutTime: '',
                        flowType: 'IMPORT',
                        warehouseId: 'KHO 4',
                        customerName: '',
                        cargoType: 'Viên nén gỗ',
                        vehiclePlate: '50H99999',
                        carrierName: '',
                        grossWeight: 50,
                        tareWeight: 15,
                        netWeight: 35,
                        factoryWeight: null,
                        bargeInfo: '',
                        vesselName: '',
                        sourceOrRemark: ''
                    }
                ],
                { preserveExistingFields: true }
            );

            expect(stats.newCount).toBe(2);
            expect(stats.duplicateCount).toBe(1);

            const all = await WarehouseInventoryService.getAllTickets(true);
            expect(all).toHaveLength(4);
            const ewShared = all.find(t => t.id === 'IMPORT_KHO 4_SHARED01_2026-03-14_08:00:00');
            expect(ewShared?.customerName).toBe('CÔNG TY CP EASTWOOD ENERGY');
            const bkShared = all.find(t => t.id === 'IMPORT_KHO 4_SHARED01_2026-03-14_08:05:00_BK');
            expect(bkShared?.customerName).toBe('BÁCH KHOA');
        });
    });

    describe('Import Hardening, Error Surfacing & Dynamic Custom Customers', () => {
        beforeEach(() => {
            mockStore.clear();
            vi.restoreAllMocks();
        });

        it('deduplicates saveVehiclesBulk by normalized vehicle_plate before Supabase upsert and surfaces non-missing-table errors', async () => {
            const upsertSpy = vi.fn().mockResolvedValue({ data: [], error: null });
            vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
                if (table === 'warehouse_vehicles') {
                    return { upsert: upsertSpy } as any;
                }
                return {
                    select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { settings: {} }, error: null }) }) })
                } as any;
            });

            const count = await WarehouseInventoryService.saveVehiclesBulk([
                { vehiclePlate: '50H-123.45', displayPlate: '50H-123.45', carrierName: 'NHA XE A' },
                { vehiclePlate: '50H 12345', displayPlate: '50H-123.45', carrierName: 'NHA XE B' },
                { vehiclePlate: '77C-999.00', displayPlate: '77C-999.00', carrierName: 'NHA XE C' }
            ]);

            expect(count).toBe(2);
            expect(upsertSpy).toHaveBeenCalledTimes(1);
            const sentRows = upsertSpy.mock.calls[0]![0];
            expect(sentRows).toHaveLength(2);
            expect(sentRows.find((r: any) => r.vehicle_plate === '50H12345')?.carrier_name).toBe('NHA XE B');

            // Surface non-missing-table error
            upsertSpy.mockResolvedValueOnce({
                data: null,
                error: { code: '42501', message: 'permission denied for table warehouse_vehicles' }
            });
            await expect(
                WarehouseInventoryService.saveVehiclesBulk([
                    { vehiclePlate: '50H-123.45', displayPlate: '50H-123.45', carrierName: 'NHA XE A' }
                ])
            ).rejects.toThrow(/permission denied/i);
        });

        it('unescapes doubled quotes ("") in parseWeighbridgeCsvText and returns clear Vietnamese error on binary .xls', async () => {
            const csv = [
                'So phieu,So xe,Khach hang,KL hang,Ngay can 2,Gio can 2,Xuat/Nhap,Ghi chu',
                'P001,50H-123.45,"CONG TY ""ABC"" CO., LTD",30.5,20/10/2026,08:00:00,Nhap kho,"Ghi chu ""dac biet"""'
            ].join('\n');

            const rows = WarehouseInventoryService.parseWeighbridgeCsvText(csv);
            expect(rows).toHaveLength(1);
            expect(rows[0]!.khachHang).toBe('CONG TY "ABC" CO., LTD');
            expect(rows[0]!.ghiChu).toBe('Ghi chu "dac biet"');

            const ole2Header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
            const xlsFile = {
                name: 'legacy_report.xls',
                arrayBuffer: async () => ole2Header.buffer
            } as unknown as File;

            const summary = await WarehouseInventoryService.importHistoricalExcelWorkbook(xlsFile);
            expect(summary.errors).toContain(LEGACY_XLS_UNSUPPORTED_ERROR);
        });

        it('surfaces Supabase upsert errors in importWeighbridgeCsvFiles summary.errors and handles 23514 CHECK constraint gracefully in saveConfigsBulk', async () => {
            const csv = [
                'So phieu,So xe,Khach hang,Loai hang,KL hang,Ngay can 2,Gio can 2,Xuat/Nhap,Loai salan,Tai xe',
                'P100,50H-555.55,EASTWOOD,VIEN NEN GO,32.0,20/10/2026,09:00:00,Nhap,KHO 4,NHA MAY A'
            ].join('\n');
            const csvFile = {
                name: 'can_hang.csv',
                arrayBuffer: async () => new TextEncoder().encode(csv).buffer
            } as unknown as File;

            const defaultChain: any = {
                select: () => defaultChain,
                eq: () => defaultChain,
                in: () => Promise.resolve({ data: [], error: null }),
                neq: () => Promise.resolve({ data: [], error: null }),
                order: () => defaultChain,
                range: () => Promise.resolve({ data: [], error: null }),
                single: () => Promise.resolve({ data: { settings: {} }, error: null }),
                upsert: () => Promise.resolve({ data: [], error: null }),
                update: () => defaultChain,
                delete: () => defaultChain,
                then: (resolve: any) => resolve({ data: [], error: null })
            };

            vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
                if (table === 'warehouse_inventory_tickets') {
                    return {
                        ...defaultChain,
                        upsert: () => Promise.resolve({ data: null, error: { code: '42501', message: 'RLS violation on tickets' } })
                    } as any;
                }
                if (table === 'warehouse_configs') {
                    return {
                        ...defaultChain,
                        upsert: (rows: any[]) => {
                            if (rows.some((r: any) => r.warehouse_id === 'KHO 4 - BK')) {
                                return Promise.resolve({
                                    data: null,
                                    error: { code: '23514', message: 'new row violates check constraint "warehouse_configs_warehouse_id_check"' }
                                });
                            }
                            return Promise.resolve({ data: [], error: null });
                        }
                    } as any;
                }
                return defaultChain;
            });

            const summary = await WarehouseInventoryService.importWeighbridgeCsvFiles([csvFile]);
            expect(summary.errors.some(e => e.includes('RLS violation on tickets'))).toBe(true);

            // saveConfigsBulk should save KHO 4 and warn on KHO 4 - BK 23514 without failing the whole batch
            const errorsOut: string[] = [];
            const warningsOut: string[] = [];
            const ok = await WarehouseInventoryService.saveConfigsBulk(
                [
                    { warehouseId: 'KHO 4', initialStock: 100, initialDate: '2026-10-01', currentCustomer: 'EASTWOOD', dailyRemarks: {} },
                    { warehouseId: 'KHO 4 - BK', initialStock: 50, initialDate: '2026-10-01', currentCustomer: 'BÁCH KHOA', dailyRemarks: {} }
                ],
                errorsOut,
                warningsOut
            );
            expect(ok).toBe(true);
            expect(errorsOut).toHaveLength(0);
            expect(warningsOut.length).toBeGreaterThan(0);
        });

        it('isolates dynamic CustomWarehouseCustomer CRUD, FINAL calculation, import, clear, and export from built-in customers', async () => {
            const cust = await WarehouseInventoryService.saveCustomCustomer({
                customerName: 'CÔNG TY GỖ MỚI',
                warehouseId: 'KHO 2',
                initialStock: 100,
                initialDate: '2026-10-01',
                dailyRemarks: { '2026-10-20': 'Nhập khách mới' }
            });
            expect(cust.id).toBeTruthy();

            const list = await WarehouseInventoryService.getCustomCustomers(true);
            expect(list).toHaveLength(1);
            expect(list[0]!.customerName).toBe('CÔNG TY GỖ MỚI');

            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'T_GBD_1',
                    soPhieu: 'GBD01',
                    reportDate: '2026-10-20',
                    weighOutDate: '2026-10-20',
                    weighOutTime: '08:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 2',
                    customerName: 'GỖ BÌNH ĐỊNH',
                    cargoType: 'Viên nén',
                    vehiclePlate: '77C11111',
                    carrierName: '',
                    grossWeight: 40,
                    tareWeight: 10,
                    netWeight: 30
                },
                {
                    id: 'T_CUSTOM_1',
                    soPhieu: 'NEW01',
                    reportDate: '2026-10-20',
                    weighOutDate: '2026-10-20',
                    weighOutTime: '09:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 2',
                    customerName: 'CÔNG TY GỖ MỚI',
                    cargoType: 'Viên nén',
                    vehiclePlate: '77C22222',
                    carrierName: '',
                    grossWeight: 55,
                    tareWeight: 15,
                    netWeight: 40
                }
            ];
            await WarehouseInventoryService.saveTicketsBulk(tickets);

            // Built-in KHO 2 (GỖ BÌNH ĐỊNH) excludes custom customer when excludeCustomerNames is passed
            const gbdFinal = WarehouseInventoryService.computeWarehouseFinalTable(
                'KHO 2',
                tickets,
                { warehouseId: 'KHO 2', initialStock: 0, initialDate: '', currentCustomer: 'GỖ BÌNH ĐỊNH', dailyRemarks: {} },
                { excludeCustomerNames: ['CÔNG TY GỖ MỚI'] }
            );
            expect(gbdFinal.totalImportTons).toBe(30);
            expect(gbdFinal.closingStockTons).toBe(30);

            // Custom customer FINAL is 100% isolated (100 opening + 40 import = 140)
            const custFinal = WarehouseInventoryService.computeWarehouseFinalTable(
                'KHO 2',
                tickets,
                {
                    warehouseId: 'KHO 2',
                    initialStock: cust.initialStock,
                    initialDate: cust.initialDate,
                    currentCustomer: cust.customerName,
                    dailyRemarks: cust.dailyRemarks
                },
                { customerFilter: cust.customerName }
            );
            expect(custFinal.totalImportTons).toBe(40);
            expect(custFinal.closingStockTons).toBe(140);

            // Export isolated single-warehouse workbook for custom customer at KHO 2
            const exported = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 2', {
                tickets,
                customerFilter: cust.customerName
            });
            expect(exported.buffer.byteLength).toBeGreaterThan(0);
            expect(exported.filename).toContain('CONG_TY_GO_MOI');

            // Clear only custom customer tickets without touching GỖ BÌNH ĐỊNH
            await WarehouseInventoryService.clearWarehouseTickets('KHO 2', {
                customerFilter: cust.customerName,
                customCustomerId: cust.id
            });
            const remaining = await WarehouseInventoryService.getAllTickets(true);
            expect(remaining.map(t => t.id)).toEqual(['T_GBD_1']);

            await WarehouseInventoryService.deleteCustomCustomer(cust.id);
            expect(await WarehouseInventoryService.getCustomCustomers(true)).toHaveLength(0);
        });
    });

    describe('Port Dust Tickets (Bụi cầu cảng) Handling & Isolated Export', () => {
        it('identifies port dust tickets via isPortDustTicket based on sourceOrRemark or rawNote', () => {
            const ticket1: WarehouseInventoryTicket = {
                id: 'T1',
                soPhieu: 'P001',
                reportDate: '2026-11-19',
                weighOutDate: '2026-11-19',
                weighOutTime: '08:00:00',
                flowType: 'EXPORT',
                warehouseId: null,
                customerName: 'KHACH A',
                cargoType: 'Bụi cầu cảng',
                vehiclePlate: '51C-12345',
                carrierName: 'XE A',
                grossWeight: 30,
                tareWeight: 10,
                netWeight: 20,
                sourceOrRemark: 'BỤI CẢNG'
            };
            expect(isPortDustTicket(ticket1)).toBe(true);

            // Test lowercase with accents: "bụi cảng"
            const ticketLowerAccent: WarehouseInventoryTicket = {
                ...ticket1,
                id: 'T1_lower_accent',
                cargoType: 'Viên nén',
                sourceOrRemark: 'bụi cảng'
            };
            expect(isPortDustTicket(ticketLowerAccent)).toBe(true);

            // Test uppercase unaccented: "BUI CANG"
            const ticketUpperNoAccent: WarehouseInventoryTicket = {
                ...ticket1,
                id: 'T1_upper_no_accent',
                cargoType: 'Viên nén',
                sourceOrRemark: 'BUI CANG'
            };
            expect(isPortDustTicket(ticketUpperNoAccent)).toBe(true);

            // Test lowercase unaccented: "bui cang"
            const ticketLowerNoAccent: WarehouseInventoryTicket = {
                ...ticket1,
                id: 'T1_lower_no_accent',
                cargoType: 'Viên nén',
                sourceOrRemark: 'bui cang'
            };
            expect(isPortDustTicket(ticketLowerNoAccent)).toBe(true);

            const ticket2: WarehouseInventoryTicket = {
                ...ticket1,
                id: 'T2',
                sourceOrRemark: 'Bụi cầu cảng',
                rawNote: ''
            };
            expect(isPortDustTicket(ticket2)).toBe(true);

            const ticket3: WarehouseInventoryTicket = {
                ...ticket1,
                id: 'T3',
                sourceOrRemark: 'XE NGOAI',
                rawNote: 'Can bui cang ra ben'
            };
            expect(isPortDustTicket(ticket3)).toBe(true);

            const normalTicket: WarehouseInventoryTicket = {
                ...ticket1,
                id: 'T4',
                cargoType: 'Viên gỗ nén',
                sourceOrRemark: 'KHO 1',
                rawNote: 'Xuat hang binh thuong'
            };
            expect(isPortDustTicket(normalTicket)).toBe(false);
        });

        it('classifies weighbridge row with driver BỤI CẢNG as port dust ticket without assigning to warehouse export', () => {
            const row = {
                soPhieu: 'P_DUST_1',
                maLenh: 'ML001',
                soXe: '60C-999.88',
                khachHang: 'EASTWOOD',
                kl1: 45000,
                kl2: 15000,
                klHang: 30000,
                ngay1: '19/11/2026',
                gio1: '07:30',
                ngay2: '19/11/2026',
                gio2: '08:00',
                xuatNhap: 'Xuất',
                loaiHang: 'Viên nén',
                loaiSalan: 'KHO 4', // Operators might put KHO 4 in loaiSalan by habit
                taiXe: 'BỤI CẢNG',
                ghiChu: 'Cân bụi cảng'
            };

            const ticket = classifyWeighbridgeRow(row);
            expect(ticket).not.toBeNull();
            expect(ticket?.warehouseId).toBeNull(); // NOT assigned to KHO 4!
            expect(ticket?.sourceOrRemark).toBe('BỤI CẢNG');
            expect(isPortDustTicket(ticket!)).toBe(true);
        });

        it('excludes port dust tickets from computeWarehouseFinalTable import, export, and closing stock', () => {
            const config: WarehouseConfig = {
                warehouseId: 'KHO 4',
                initialStock: 100,
                initialDate: '2026-11-01',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: {}
            };

            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'IMP1',
                    soPhieu: 'P01',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '08:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '51C-11111',
                    carrierName: 'XE 1',
                    grossWeight: 50,
                    tareWeight: 10,
                    netWeight: 40
                },
                {
                    id: 'EXP1',
                    soPhieu: 'P02',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '09:00',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '51C-22222',
                    carrierName: 'XE 2',
                    grossWeight: 45,
                    tareWeight: 15,
                    netWeight: 30
                },
                {
                    id: 'DUST1',
                    soPhieu: 'P03',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '10:00',
                    flowType: 'EXPORT',
                    warehouseId: null,
                    customerName: 'EASTWOOD',
                    cargoType: 'Bụi cầu cảng',
                    vehiclePlate: '51C-33333',
                    carrierName: 'XE 3',
                    grossWeight: 35,
                    tareWeight: 10,
                    netWeight: 25,
                    sourceOrRemark: 'BỤI CẢNG'
                },
                // Even if mistakenly tagged with warehouseId = 'KHO 4' or flowType = 'IMPORT'
                {
                    id: 'DUST2',
                    soPhieu: 'P04',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '11:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Bụi cầu cảng',
                    vehiclePlate: '51C-44444',
                    carrierName: 'XE 4',
                    grossWeight: 40,
                    tareWeight: 15,
                    netWeight: 25,
                    sourceOrRemark: 'bụi cảng'
                },
                {
                    id: 'DUST3',
                    soPhieu: 'P05',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '12:00',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '51C-55555',
                    carrierName: 'XE 5',
                    grossWeight: 50,
                    tareWeight: 20,
                    netWeight: 30,
                    rawNote: 'BUI CANG xuat di'
                }
            ];

            const result = computeWarehouseFinalTable('KHO 4', tickets, config);
            expect(result.totalImportTons).toBe(40);
            expect(result.totalExportTons).toBe(30);
            // 100 opening + 40 import - 30 export = 110 (dust tickets of 25t, 25t, 30t MUST NOT be counted)
            expect(result.closingStockTons).toBe(110);
            expect(result.rows[0]?.exportTons).toBe(30);
            expect(result.rows[0]?.importTons).toBe(40);
        });

        it('exports sheet BỤI CẢNG matching reference layout (kg, Row 7 header, Row 8 data, TỔNG) when port dust tickets are present', async () => {
            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'IMP4_1',
                    soPhieu: 'P01',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '08:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '51C-11111',
                    carrierName: 'XE 1',
                    grossWeight: 50,
                    tareWeight: 10,
                    netWeight: 40
                },
                {
                    id: 'DUST_1',
                    soPhieu: 'P_DUST_01',
                    reportDate: '2026-11-19',
                    weighInTime: '09:45:00',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '10:15:00',
                    flowType: 'EXPORT',
                    warehouseId: null,
                    customerName: 'EASTWOOD',
                    cargoType: 'Bụi cầu cảng',
                    vehiclePlate: '50H-999.01',
                    carrierName: 'TẤN PHÁT',
                    grossWeight: 38.5,
                    tareWeight: 12.2,
                    netWeight: 26.3,
                    sourceOrRemark: 'BỤI CẢNG'
                }
            ];

            // 1. Single Warehouse Export (KHO 4 / EASTWOOD)
            const singleResult = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', { tickets });
            const wbSingle = new ExcelJS.Workbook();
            await wbSingle.xlsx.load(singleResult.buffer);

            const dustSheet = wbSingle.getWorksheet('BỤI CẢNG');
            expect(dustSheet).toBeDefined();
            expect(wbSingle.getWorksheet('BỤI CẦU CẢNG')).toBeUndefined();
            expect(dustSheet?.getCell('A1').value).toBe('BÁO CÁO CHI TIẾT CÂN XUẤT KHO');
            expect(dustSheet?.getCell('A2').value).toBe('(WEIGHING LIST REPORT)');
            expect(dustSheet?.getCell('C3').value).toBe('KHO 4');
            expect(dustSheet?.getCell('C4').value).toBe('VIÊN GỖ NÉN');
            expect(dustSheet?.getCell('L4').value).toBe('ĐVT : kg');
            expect(dustSheet?.getCell('C5').value).toBe('EASTWOOD');

            // Verify Row 7 headers and light green fill
            const hRow7 = Array.from({ length: 13 }, (_, i) => String(dustSheet?.getRow(7).getCell(i + 1).value || ''));
            expect(hRow7).toEqual([
                'STT (No)',
                'Ngày xuất\n(Date)',
                'Số phiếu (Serial)',
                'Số xe (Truck no)',
                'T.Lượng vào (Weight in)',
                'T.Lượng ra (Weight out)',
                'T.Lượng hàng (N.Weight)',
                'Nhập/Xuất (In/Out)',
                'Kho (Warehouse)',
                'Ngày cân vào',
                'Ngày cân ra',
                'Salan',
                'Ghi chú'
            ]);
            const hCell = dustSheet?.getCell('A7');
            expect(hCell?.fill).toMatchObject({
                type: 'pattern',
                pattern: 'solid',
                fgColor: { theme: 9 }
            });

            // Verify Row 8 data in kg with accounting kg format
            const netWeightCell = dustSheet?.getCell('G8');
            expect(netWeightCell?.value).toBe(26300);
            expect(netWeightCell?.numFmt).toBe('_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)');
            expect(dustSheet?.getCell('H8').value).toBe('xuất');
            expect(dustSheet?.getCell('I8').value).toBe('CẦU CẢNG');
            expect(dustSheet?.getCell('L8').value).toBe('BỤI CẢNG');
            expect(dustSheet?.getCell('M8').value).toBe('HÀNG BỤI');

            // Verify total row at Row 9
            const totalRow = dustSheet?.getRow(9);
            expect(totalRow?.getCell(1).value).toBe('TỔNG');
            expect(totalRow?.getCell(7).value).toMatchObject({
                formula: 'SUM(G8:G8)',
                result: 26300
            });

            // 2. Combined Warehouse Export (via alias exportCombinedWorkbook) for GBD
            const gbdDustTicket: WarehouseInventoryTicket = {
                id: 'DUST_GBD',
                soPhieu: 'P_GBD',
                reportDate: '2026-11-19',
                weighOutDate: '2026-11-19',
                weighOutTime: '10:00',
                flowType: 'EXPORT',
                warehouseId: null,
                customerName: 'CTY GỖ BÌNH ĐỊNH',
                cargoType: 'Bụi cầu cảng',
                vehiclePlate: '77C-12345',
                carrierName: 'XE GBD',
                grossWeight: 35,
                tareWeight: 10,
                netWeight: 25,
                sourceOrRemark: 'BỤI CẢNG'
            };
            const combinedResult = await WarehouseInventoryService.exportCombinedWorkbook({
                tickets: [...tickets, gbdDustTicket]
            });
            const wbCombined = new ExcelJS.Workbook();
            await wbCombined.xlsx.load(combinedResult.buffer);
            const combinedDustSheet = wbCombined.getWorksheet('BỤI CẢNG');
            expect(combinedDustSheet).toBeDefined();
            expect(combinedDustSheet?.getCell('A1').value).toBe('BÁO CÁO CHI TIẾT CÂN XUẤT KHO');
            expect(combinedDustSheet?.getCell('C3').value).toBe('KHO 1-2-3');
            expect(combinedDustSheet?.getCell('G8').value).toBe(25000);
            expect(combinedDustSheet?.getCell('G8').numFmt).toBe('_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)');
        });

        it('strictly separates port dust tickets by customer in exportSingleWarehouseWorkbook and exportCombinedWorkbook', async () => {
            const ExcelJS = await import('exceljs');
            const dustEastwood: WarehouseInventoryTicket = {
                id: 'DUST_EW',
                soPhieu: 'P_EW',
                reportDate: '2026-11-19',
                weighOutDate: '2026-11-19',
                weighOutTime: '10:00',
                flowType: 'EXPORT',
                warehouseId: null,
                customerName: 'EASTWOOD',
                cargoType: 'Bụi cầu cảng',
                vehiclePlate: '51C-11111',
                carrierName: 'XE EW',
                grossWeight: 30,
                tareWeight: 10,
                netWeight: 20,
                sourceOrRemark: 'BỤI CẢNG'
            };
            const dustBK: WarehouseInventoryTicket = {
                id: 'DUST_BK',
                soPhieu: 'P_BK',
                reportDate: '2026-11-19',
                weighOutDate: '2026-11-19',
                weighOutTime: '11:00',
                flowType: 'EXPORT',
                warehouseId: null,
                customerName: 'CÔNG TY TNHH BÁCH KHOA',
                cargoType: 'Bụi cầu cảng',
                vehiclePlate: '60C-22222',
                carrierName: 'XE BK',
                grossWeight: 40,
                tareWeight: 15,
                netWeight: 25,
                sourceOrRemark: 'BỤI CẢNG'
            };
            const dustGBD: WarehouseInventoryTicket = {
                id: 'DUST_GBD2',
                soPhieu: 'P_GBD2',
                reportDate: '2026-11-19',
                weighOutDate: '2026-11-19',
                weighOutTime: '12:00',
                flowType: 'EXPORT',
                warehouseId: null,
                customerName: 'CTY CP GỖ BÌNH ĐỊNH',
                cargoType: 'Bụi cầu cảng',
                vehiclePlate: '77C-33333',
                carrierName: 'XE GBD',
                grossWeight: 45,
                tareWeight: 15,
                netWeight: 30,
                sourceOrRemark: 'BỤI CẢNG'
            };
            const dustCustom: WarehouseInventoryTicket = {
                id: 'DUST_CUST',
                soPhieu: 'P_CUST',
                reportDate: '2026-11-19',
                weighOutDate: '2026-11-19',
                weighOutTime: '13:00',
                flowType: 'EXPORT',
                warehouseId: null,
                customerName: 'KHACH HANG MOI',
                cargoType: 'Bụi cầu cảng',
                vehiclePlate: '50H-44444',
                carrierName: 'XE CUST',
                grossWeight: 35,
                tareWeight: 15,
                netWeight: 20,
                sourceOrRemark: 'BỤI CẢNG'
            };

            const allDustTickets = [dustEastwood, dustBK, dustGBD, dustCustom];

            // 1. Export KHO 4 (Eastwood) -> should only have dustEastwood (20,000 kg)
            const resKho4 = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', { tickets: allDustTickets });
            const wbKho4 = new ExcelJS.Workbook();
            await wbKho4.xlsx.load(resKho4.buffer);
            const sheetKho4 = wbKho4.getWorksheet('BỤI CẢNG');
            expect(sheetKho4).toBeDefined();
            expect(sheetKho4?.getCell('C8').value).toBe('P_EW');
            expect(sheetKho4?.getCell('G8').value).toBe(20000);
            expect(sheetKho4?.getCell('C5').value).toBe('EASTWOOD');
            expect(sheetKho4?.getCell('G9').value).toMatchObject({ formula: 'SUM(G8:G8)', result: 20000 });

            // 2. Export KHO 4 - BK (Bách Khoa) -> should only have dustBK (25,000 kg)
            const resBK = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4 - BK', { tickets: allDustTickets });
            const wbBK = new ExcelJS.Workbook();
            await wbBK.xlsx.load(resBK.buffer);
            const sheetBK = wbBK.getWorksheet('BỤI CẢNG');
            expect(sheetBK).toBeDefined();
            expect(sheetBK?.getCell('C8').value).toBe('P_BK');
            expect(sheetBK?.getCell('G8').value).toBe(25000);
            expect(sheetBK?.getCell('C5').value).toBe('BÁCH KHOA');

            // 3. Export Combined KHO 1, 2, 3 (GBD) -> should only have dustGBD (30,000 kg)
            const resGBD = await WarehouseInventoryService.exportCombinedWorkbook({ tickets: allDustTickets });
            const wbGBD = new ExcelJS.Workbook();
            await wbGBD.xlsx.load(resGBD.buffer);
            const sheetGBD = wbGBD.getWorksheet('BỤI CẢNG');
            expect(sheetGBD).toBeDefined();
            expect(sheetGBD?.getCell('C8').value).toBe('P_GBD2');
            expect(sheetGBD?.getCell('G8').value).toBe(30000);
            expect(sheetGBD?.getCell('C5').value).toBe('GỖ BÌNH ĐỊNH');

            // 4. Export Custom Customer -> should only have dustCustom (20,000 kg)
            const resCust = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', {
                tickets: allDustTickets,
                customerFilter: 'KHACH HANG MOI'
            });
            const wbCust = new ExcelJS.Workbook();
            await wbCust.xlsx.load(resCust.buffer);
            const sheetCust = wbCust.getWorksheet('BỤI CẢNG');
            expect(sheetCust).toBeDefined();
            expect(sheetCust?.getCell('C8').value).toBe('P_CUST');
            expect(sheetCust?.getCell('G8').value).toBe(20000);
            expect(sheetCust?.getCell('C5').value).toBe('KHACH HANG MOI');
        });

        it('does NOT create sheet BỤI CẢNG when there are no port dust tickets', async () => {
            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'IMP4_ONLY',
                    soPhieu: 'P01',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '08:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '51C-11111',
                    carrierName: 'XE 1',
                    grossWeight: 50,
                    tareWeight: 10,
                    netWeight: 40
                }
            ];

            const singleResult = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', { tickets });
            const wbSingle = new ExcelJS.Workbook();
            await wbSingle.xlsx.load(singleResult.buffer);
            expect(wbSingle.getWorksheet('BỤI CẢNG')).toBeUndefined();
            expect(wbSingle.getWorksheet('BỤI CẦU CẢNG')).toBeUndefined();
        });

        it('keeps Xá thẳng column on FINAL 4 for non-Eastwood (KHO 4 - BK) while omitting it for Eastwood', async () => {
            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'IMP4_BK_1',
                    soPhieu: 'P_BK_1',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '08:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'BÁCH KHOA',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '51C-11111',
                    carrierName: 'XE 1',
                    grossWeight: 50,
                    tareWeight: 10,
                    netWeight: 40
                }
            ];

            const bkRes = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4 - BK', { tickets });
            const wbBK = new ExcelJS.Workbook();
            await wbBK.xlsx.load(bkRes.buffer);
            const finalBK = wbBK.getWorksheet('FINAL 4')!;
            const headersBK = Array.from({ length: 6 }, (_, i) => String(finalBK.getRow(7).getCell(i + 1).value || ''));
            expect(headersBK).toEqual([
                'Ngày\nDate',
                'Trọng lượng nhập \nImported weight',
                'Trọng lượng xuất \nExported weight',
                'Tồn cuối \nStock',
                'Xá thẳng',
                'Ghi chú\nRemarks '
            ]);
        });

        it('deduplicates Ghi chú 2 when Cân nhà máy (factoryWeight) is present and preserves non-numeric remarks', async () => {
            expect(sanitizeNoteWithoutFactoryWeight('40510', 40.51)).toBe('');
            expect(sanitizeNoteWithoutFactoryWeight('40,510', 40.51)).toBe('');
            expect(sanitizeNoteWithoutFactoryWeight('40.51', 40.51)).toBe('');
            expect(sanitizeNoteWithoutFactoryWeight('37390/ĐỔ SL SG 7272 ĐẦY VÀO NHẬP KHO', 37.39)).toBe('ĐỔ SL SG 7272 ĐẦY VÀO NHẬP KHO');
            expect(sanitizeNoteWithoutFactoryWeight('/ĐỔ SL SG 7272 ĐẦY VÀO NHẬP KHO ', 37.39)).toBe('/ĐỔ SL SG 7272 ĐẦY VÀO NHẬP KHO');
            expect(sanitizeNoteWithoutFactoryWeight('Xe 60H 00075 bị hư', 29.59)).toBe('Xe 60H 00075 bị hư');
            expect(sanitizeNoteWithoutFactoryWeight('40510', null)).toBe('40510');

            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'IMP_NUM_NOTE',
                    soPhieu: 'P101',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '08:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '50H11113',
                    carrierName: 'TTP',
                    grossWeight: 60.58,
                    tareWeight: 20.01,
                    netWeight: 40.57,
                    factoryWeight: 40.51,
                    sourceOrRemark: 'CHƠN THÀNH DR',
                    rawNote: '40510'
                },
                {
                    id: 'IMP_TEXT_NOTE',
                    soPhieu: 'P102',
                    reportDate: '2026-11-19',
                    weighOutDate: '2026-11-19',
                    weighOutTime: '09:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '60H00075',
                    carrierName: 'TTP',
                    grossWeight: 50,
                    tareWeight: 20,
                    netWeight: 30,
                    factoryWeight: 29.59,
                    sourceOrRemark: 'CT06-2',
                    rawNote: 'Xe 60H 00075 bị hư'
                }
            ];

            const res = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', { tickets });
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(res.buffer);
            const impSheet = wb.getWorksheet('IMPORT 4')!;
            // Row 7: factoryWeight 40510 in col J (10), Ghi chú 2 in col M (13) must be blank
            expect(impSheet.getRow(7).getCell(10).value).toBe(40510);
            expect(impSheet.getRow(7).getCell(13).value).toBe('');
            // Row 8: factoryWeight 29590 in col J (10), non-numeric Ghi chú 2 in col M (13) preserved
            expect(impSheet.getRow(8).getCell(10).value).toBe(29590);
            expect(impSheet.getRow(8).getCell(13).value).toBe('Xe 60H 00075 bị hư');
        });

        it('exports unstandardized tickets workbook with correct missing statuses, styles, and formula', async () => {
            const ExcelJS = await import('exceljs');
            const sampleTickets: WarehouseInventoryTicket[] = [
                {
                    id: 'MISSING_ALL',
                    soPhieu: 'P_MISSING_1',
                    reportDate: '2026-11-20',
                    weighOutDate: '2026-11-20',
                    weighOutTime: '08:30',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Dăm gỗ',
                    vehiclePlate: '60C-99999',
                    carrierName: 'NHÀ XE LẠ',
                    originWarehouseName: 'KHO NGOÀI',
                    grossWeight: 45,
                    tareWeight: 10,
                    netWeight: 35
                },
                {
                    id: 'MISSING_CARRIER_ONLY',
                    soPhieu: 'P_MISSING_2',
                    reportDate: '2026-11-20',
                    weighOutDate: '2026-11-20',
                    weighOutTime: '09:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Dăm gỗ',
                    vehiclePlate: '61H-88888',
                    carrierName: '-',
                    originWarehouseName: 'KHO CHUẨN',
                    grossWeight: 40,
                    tareWeight: 10,
                    netWeight: 30
                },
                {
                    id: 'MISSING_WH_ONLY',
                    soPhieu: 'P_MISSING_3',
                    reportDate: '2026-11-20',
                    weighOutDate: '2026-11-20',
                    weighOutTime: '09:30',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'GBD',
                    cargoType: 'Viên nén',
                    vehiclePlate: '50H-77777',
                    carrierName: 'XE CHUẨN',
                    originWarehouseName: '',
                    grossWeight: 50,
                    tareWeight: 10,
                    netWeight: 40
                }
            ];

            const validCarriers = new Set(['XE CHUAN']);
            const validWarehouses = new Set(['KHO CHUAN']);

            const { buffer, filename } = await WarehouseInventoryService.exportUnstandardizedTicketsWorkbook(
                sampleTickets,
                validCarriers,
                validWarehouses
            );

            expect(filename).toMatch(/^DANH_SACH_CHUYEN_KHUYET_THONG_TIN_\d{8}_\d{4}\.xlsx$/);
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const ws = wb.getWorksheet('CHUYẾN KHUYẾT THÔNG TIN');
            expect(ws).toBeDefined();

            // Check title
            expect(ws?.getCell('A1').value).toContain('DANH SÁCH CHUYẾN CÂN KHUYẾT THÔNG TIN');

            // Check Row 5 (First ticket: missing both)
            expect(ws?.getCell('B5').value).toBe('P_MISSING_1');
            expect(ws?.getCell('C5').value).toBe('60C-99999');
            expect(ws?.getCell('D5').value).toBe(''); // standard carrier empty
            expect(ws?.getCell('E5').value).toBe('NHÀ XE LẠ'); // raw carrier
            expect(ws?.getCell('F5').value).toBe(''); // standard warehouse empty
            expect(ws?.getCell('G5').value).toBe('KHO NGOÀI'); // raw warehouse
            expect(ws?.getCell('M5').value).toBe(35);
            expect(ws?.getCell('O5').value).toBe('Khuyết cả Nhà xe & Nơi xuất');

            // Check Row 6 (Missing carrier only, warehouse valid)
            expect(ws?.getCell('B6').value).toBe('P_MISSING_2');
            expect(ws?.getCell('D6').value).toBe('');
            expect(ws?.getCell('F6').value).toBe('KHO CHUẨN');
            expect(ws?.getCell('O6').value).toBe('Khuyết Nhà xe (chưa có trong danh mục)');

            // Check Row 7 (Carrier valid, missing warehouse)
            expect(ws?.getCell('B7').value).toBe('P_MISSING_3');
            expect(ws?.getCell('D7').value).toBe('XE CHUẨN');
            expect(ws?.getCell('F7').value).toBe('');
            expect(ws?.getCell('O7').value).toBe('Khuyết Nơi xuất (chưa có trong danh mục)');

            // Check total row at row 8
            expect(ws?.getCell('A8').value).toBe('TỔNG CỘNG');
            expect((ws?.getCell('M8').value as any).formula).toBe('SUM(M5:M7)');
        });
    });

    describe('Per-Customer Report Template Customization', () => {
        it('resolves column letters and customer keys accurately', async () => {
            const { colIndexToLetter, resolveReportCustomerKey } = await import('@/services/excel/WarehouseReportTemplates');
            expect(colIndexToLetter(1)).toBe('A');
            expect(colIndexToLetter(7)).toBe('G');
            expect(colIndexToLetter(26)).toBe('Z');
            expect(colIndexToLetter(27)).toBe('AA');

            expect(resolveReportCustomerKey('KHO 4')).toBe('KHO_4');
            expect(resolveReportCustomerKey('KHO 4 - BK')).toBe('KHO_4_BK');
            expect(resolveReportCustomerKey('KHO 1')).toBe('KHO_123');
            expect(resolveReportCustomerKey('COMBINED_123')).toBe('KHO_123');
            expect(resolveReportCustomerKey('KHO 2', 'Công Ty Gỗ Việt')).toBe('CUSTOM:CONG TY GO VIET');
        });

        it('applies custom column order, toggles, and dynamic formulas in Single-Warehouse export', async () => {
            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'CUSTOM_IMP_1',
                    soPhieu: 'P-9001',
                    reportDate: '2026-11-25',
                    weighOutDate: '2026-11-25',
                    weighOutTime: '08:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '50H-999.01',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 55,
                    tareWeight: 15,
                    netWeight: 40,
                    factoryWeight: 39.5,
                    sourceOrRemark: 'NHÀ MÁY A',
                    rawNote: ''
                },
                {
                    id: 'CUSTOM_EXP_1',
                    soPhieu: 'P-9002',
                    reportDate: '2026-11-25',
                    weighOutDate: '2026-11-25',
                    weighOutTime: '10:00:00',
                    flowType: 'EXPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '50H-999.02',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 45,
                    tareWeight: 15,
                    netWeight: 30,
                    bargeInfo: 'SL 123',
                    vesselName: 'MV TEST',
                    sourceOrRemark: 'KHO 4',
                    rawNote: ''
                }
            ];

            // Reorder IMPORT: vehiclePlate(A), reportDate(B), netWeight(C), factoryWeight(D), weightDiff(E)
            // Reorder EXPORT: vehiclePlate(A), netWeight(B), reportDate(C)
            const customTemplate = {
                customerKey: 'KHO_4' as const,
                sheets: {
                    import: [
                        { key: 'vehiclePlate', enabled: true },
                        { key: 'reportDate', enabled: true },
                        { key: 'netWeight', enabled: true },
                        { key: 'factoryWeight', enabled: true },
                        { key: 'weightDiff', enabled: true },
                        { key: 'stt', enabled: false },
                        { key: 'soPhieu', enabled: false },
                        { key: 'grossWeight', enabled: false },
                        { key: 'tareWeight', enabled: false },
                        { key: 'weighInTime', enabled: false },
                        { key: 'weighOutTime', enabled: false },
                        { key: 'sourceOrRemark', enabled: false },
                        { key: 'rawNote', enabled: false },
                        { key: 'carrierName', enabled: false },
                        { key: 'cargoType', enabled: false }
                    ],
                    export: [
                        { key: 'vehiclePlate', enabled: true },
                        { key: 'netWeight', enabled: true },
                        { key: 'reportDate', enabled: true },
                        { key: 'stt', enabled: false },
                        { key: 'soPhieu', enabled: false },
                        { key: 'grossWeight', enabled: false },
                        { key: 'tareWeight', enabled: false },
                        { key: 'flowDirection', enabled: false },
                        { key: 'warehouse', enabled: false },
                        { key: 'weighInTime', enabled: false },
                        { key: 'weighOutTime', enabled: false },
                        { key: 'bargeInfo', enabled: false },
                        { key: 'vesselName', enabled: false },
                        { key: 'rawNote', enabled: false },
                        { key: 'cargoType', enabled: false }
                    ]
                }
            };

            const { buffer } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', {
                tickets,
                reportTemplate: customTemplate
            });
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const impWs = wb.getWorksheet('IMPORT 4')!;
            expect(impWs.getRow(6).getCell(1).value).toBe('Số xe (Truck no)');
            expect(impWs.getRow(6).getCell(3).value).toBe('T.Lượng hàng (N.Weight)');
            expect(impWs.getRow(6).getCell(4).value).toBe('Cân Nhà Máy');
            expect(impWs.getRow(6).getCell(5).value).toBe('Chênh lệch');
            expect(impWs.getRow(6).getCell(6).value).toBeNull();

            // Dynamic weightDiff formula: C7-D7 (not hardcoded G7-J7)
            expect((impWs.getRow(7).getCell(5).value as any).formula).toBe('C7-D7');
            expect((impWs.getRow(7).getCell(5).value as any).result).toBe(500);
            // Dynamic SUBTOTAL in total row (row 8)
            expect((impWs.getRow(8).getCell(3).value as any).formula).toBe('SUBTOTAL(9,C7:C7)');
            expect((impWs.getRow(8).getCell(4).value as any).formula).toBe('SUBTOTAL(9,D7:D7)');

            const expWs = wb.getWorksheet('EXPORT 4')!;
            expect(expWs.getRow(7).getCell(1).value).toBe('Số xe (Truck no)');
            expect(expWs.getRow(7).getCell(2).value).toBe('T.Lượng hàng (N.Weight)');
            expect(expWs.getRow(7).getCell(3).value).toBe('Ngày xuất\n(Date)');
            // Dynamic top subtotal in B6 and bottom subtotal in B9
            expect((expWs.getCell('B6').value as any).formula).toBe('SUBTOTAL(9,B8:B8)');
            expect((expWs.getRow(9).getCell(2).value as any).formula).toBe('SUBTOTAL(9,B8:B8)');

            // FINAL 4 SUMIFS must dynamically reference IMPORT 4 ($C, $B) and EXPORT 4 ($B, $C)
            const finalWs = wb.getWorksheet('FINAL 4')!;
            expect((finalWs.getRow(8).getCell(2).value as any).formula).toBe(
                "SUMIFS('IMPORT 4'!$C$6:$C$50000,'IMPORT 4'!$B$6:$B$50000,A8)"
            );
            expect((finalWs.getRow(8).getCell(3).value as any).formula).toBe(
                "SUMIFS('EXPORT 4'!$B$8:$B$50000,'EXPORT 4'!$C$8:$C$50000,A8)"
            );
        });

        it('falls back to static values without broken formulas when formula-dependent columns are hidden', async () => {
            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'FALLBACK_IMP_1',
                    soPhieu: 'P-9101',
                    reportDate: '2026-11-26',
                    weighOutDate: '2026-11-26',
                    weighOutTime: '08:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 4',
                    customerName: 'EASTWOOD',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '50H-999.10',
                    carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 55,
                    tareWeight: 15,
                    netWeight: 40,
                    factoryWeight: 39.2,
                    sourceOrRemark: 'NHÀ MÁY B',
                    rawNote: ''
                }
            ];

            // Hide reportDate and factoryWeight on IMPORT, keep weightDiff and netWeight
            const template = WarehouseInventoryService.getDefaultReportTemplate('KHO_4');
            template.sheets.import = template.sheets.import!.map(item => ({
                ...item,
                enabled: item.key === 'vehiclePlate' || item.key === 'netWeight' || item.key === 'weightDiff'
            }));

            const { buffer } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', {
                tickets,
                reportTemplate: template
            });
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const impWs = wb.getWorksheet('IMPORT 4')!;
            // weightDiff (col 3) falls back to static number 800 because factoryWeight is hidden
            expect(impWs.getRow(7).getCell(3).value).toBe(800);

            // FINAL 4 importWeight (col 2) falls back to static 40000 because IMPORT 4 reportDate is hidden
            const finalWs = wb.getWorksheet('FINAL 4')!;
            expect(finalWs.getRow(8).getCell(2).value).toBe(40000);
        });

        it('applies custom columns & dynamic SUMIF in Combined GBD (KHO_123) export', async () => {
            const ExcelJS = await import('exceljs');
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'GBD_TPL_IMP_1',
                    soPhieu: 'P-GBD-1',
                    reportDate: '2026-11-27',
                    weighOutDate: '2026-11-27',
                    weighOutTime: '09:00:00',
                    flowType: 'IMPORT',
                    warehouseId: 'KHO 1',
                    customerName: 'GỖ BÌNH ĐỊNH',
                    cargoType: 'Viên gỗ nén',
                    vehiclePlate: '60H-123.45',
                    carrierName: 'TTP',
                    grossWeight: 50,
                    tareWeight: 15,
                    netWeight: 35,
                    factoryWeight: 34.8,
                    sourceOrRemark: 'GREEN WOOD',
                    originWarehouseName: 'GREEN WOOD',
                    originArea: 'Phường Đồng Xoài',
                    rawNote: ''
                }
            ];

            const template = WarehouseInventoryService.getDefaultReportTemplate('KHO_123');
            // IMPORT: vehiclePlate(A), netWeight(B), reportDate(C), factoryWeight(D), weightDiff(E)
            template.sheets.import = [
                { key: 'vehiclePlate', enabled: true },
                { key: 'netWeight', enabled: true },
                { key: 'reportDate', enabled: true },
                { key: 'factoryWeight', enabled: true },
                { key: 'weightDiff', enabled: true },
                ...template.sheets.import!
                    .filter(c => !['vehiclePlate', 'netWeight', 'reportDate', 'factoryWeight', 'weightDiff'].includes(c.key))
                    .map(c => ({ ...c, enabled: false }))
            ];
            // FINAL: hide remark (4 cols per block -> blocks at col 1, 6, 11)
            template.sheets.final = template.sheets.final!.map(c => ({
                ...c,
                enabled: c.key !== 'remark'
            }));

            const { buffer } = await WarehouseInventoryService.exportCombined123WarehouseWorkbook({
                tickets,
                reportTemplate: template
            });
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const imp1 = wb.getWorksheet('IMPORT 1')!;
            expect(imp1.getRow(13).getCell(1).value).toBe('Số xe (Truck no)');
            expect((imp1.getRow(14).getCell(5).value as any).formula).toBe('B14-D14');
            expect((imp1.getRow(15).getCell(2).value as any).formula).toBe('SUBTOTAL(9,B14:B14)');

            const finalWs = wb.getWorksheet('FINAL')!;
            // Block 1 KHO 1: A=Date, B=NHẬP KHO 1, C=XUẤT KHO 1, D=Stock; Block 2 KHO 2 starts at col 6 (F)
            expect(finalWs.getRow(9).getCell(1).value).toBe('Ngày\nDate');
            expect(finalWs.getRow(9).getCell(6).value).toBe('Ngày\nDate');
            expect((finalWs.getRow(10).getCell(2).value as any).formula).toBe(
                "SUMIF('IMPORT 1'!C:C,FINAL!A10,'IMPORT 1'!B:B)"
            );
        });

        it('persists and resets per-customer report templates independently via dbContext/SettingsService', async () => {
            const ewTemplate = WarehouseInventoryService.getDefaultReportTemplate('KHO_4');
            ewTemplate.sheets.import = ewTemplate.sheets.import!.map(c =>
                c.key === 'cargoType' ? { ...c, enabled: false } : c
            );

            await WarehouseInventoryService.saveReportTemplate('KHO_4', ewTemplate);

            const loadedEw = await WarehouseInventoryService.getCustomerReportTemplate('KHO_4', true);
            const loadedBk = await WarehouseInventoryService.getCustomerReportTemplate('KHO_4_BK', true);

            expect(loadedEw.sheets.import!.find(c => c.key === 'cargoType')?.enabled).toBe(false);
            // Bách Khoa remains unaffected (default enabled)
            expect(loadedBk.sheets.import!.find(c => c.key === 'cargoType')?.enabled).toBe(true);

            // Reset KHO_4 back to defaults
            await WarehouseInventoryService.resetReportTemplate('KHO_4');
            const afterReset = await WarehouseInventoryService.getCustomerReportTemplate('KHO_4', true);
            expect(afterReset.sheets.import!.find(c => c.key === 'cargoType')?.enabled).toBe(true);
        });
    });

    describe('computeWarehouseFinalTable (Continuous zero-activity calendar dates & fillThroughDate)', () => {
        it('fills missing zero-activity days for KHO 4 (Eastwood) between 2026-12-26 and 2026-12-29/30', () => {
            const config: WarehouseConfig = {
                warehouseId: 'KHO 4',
                initialStock: 1000,
                initialDate: '2026-12-20',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: {}
            };

            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'EW_26', soPhieu: 'P26', reportDate: '2026-12-26', weighOutDate: '2026-12-26',
                    weighOutTime: '10:00:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-11111', carrierName: 'NN',
                    grossWeight: 60, tareWeight: 20, netWeight: 40
                },
                {
                    id: 'EW_29', soPhieu: 'P29', reportDate: '2026-12-29', weighOutDate: '2026-12-29',
                    weighOutTime: '11:00:00', flowType: 'EXPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-22222', carrierName: 'NN',
                    grossWeight: 50, tareWeight: 20, netWeight: 30
                },
                {
                    id: 'EW_30', soPhieu: 'P30', reportDate: '2026-12-30', weighOutDate: '2026-12-30',
                    weighOutTime: '12:00:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-33333', carrierName: 'NN',
                    grossWeight: 55, tareWeight: 20, netWeight: 35
                }
            ];

            const result = computeWarehouseFinalTable('KHO 4', tickets, config);
            expect(result.rows.map(r => r.reportDate)).toEqual([
                '2026-12-26',
                '2026-12-27',
                '2026-12-28',
                '2026-12-29',
                '2026-12-30'
            ]);

            // 27/12 and 28/12 have zero activity and carry forward closing stock (1040)
            expect(result.rows[0]?.remainingStockTons).toBe(1040);
            expect(result.rows[1]).toMatchObject({
                reportDate: '2026-12-27',
                displayDate: '27/12/2026',
                importTons: 0,
                exportTons: 0,
                remainingStockTons: 1040
            });
            expect(result.rows[2]).toMatchObject({
                reportDate: '2026-12-28',
                displayDate: '28/12/2026',
                importTons: 0,
                exportTons: 0,
                remainingStockTons: 1040
            });
            expect(result.rows[3]?.remainingStockTons).toBe(1010);
            expect(result.rows[4]?.remainingStockTons).toBe(1045);
            expect(result.closingStockTons).toBe(1045);
        });

        it('fills zero-activity calendar gaps for both KHO 4 - BK and CUSTOM customers', () => {
            const bkTickets: WarehouseInventoryTicket[] = [
                {
                    id: 'BK_01', soPhieu: 'BK1', reportDate: '2026-12-01', weighOutDate: '2026-12-01',
                    weighOutTime: '08:00:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'BÁCH KHOA',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '77C-11111', carrierName: 'VT',
                    grossWeight: 50, tareWeight: 10, netWeight: 40
                },
                {
                    id: 'BK_04', soPhieu: 'BK4', reportDate: '2026-12-04', weighOutDate: '2026-12-04',
                    weighOutTime: '09:00:00', flowType: 'EXPORT', warehouseId: 'KHO 4', customerName: 'BÁCH KHOA',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '77C-22222', carrierName: 'VT',
                    grossWeight: 35, tareWeight: 10, netWeight: 25
                }
            ];

            const bkConfig: WarehouseConfig = {
                warehouseId: 'KHO 4 - BK',
                initialStock: 100,
                initialDate: '',
                currentCustomer: 'BÁCH KHOA',
                dailyRemarks: {}
            };
            const bkResult = computeWarehouseFinalTable('KHO 4 - BK', bkTickets, bkConfig);
            expect(bkResult.rows.map(r => r.reportDate)).toEqual([
                '2026-12-01',
                '2026-12-02',
                '2026-12-03',
                '2026-12-04'
            ]);
            expect(bkResult.rows[1]).toMatchObject({ importTons: 0, exportTons: 0, remainingStockTons: 140 });
            expect(bkResult.rows[2]).toMatchObject({ importTons: 0, exportTons: 0, remainingStockTons: 140 });
            expect(bkResult.closingStockTons).toBe(115);

            const customTickets: WarehouseInventoryTicket[] = [
                {
                    id: 'CUST_10', soPhieu: 'C10', reportDate: '2026-12-10', weighOutDate: '2026-12-10',
                    weighOutTime: '08:00:00', flowType: 'IMPORT', warehouseId: 'KHO 2', customerName: 'CÔNG TY KHÁCH RIÊNG',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '77C-33333', carrierName: 'VT',
                    grossWeight: 60, tareWeight: 10, netWeight: 50
                },
                {
                    id: 'CUST_12', soPhieu: 'C12', reportDate: '2026-12-12', weighOutDate: '2026-12-12',
                    weighOutTime: '10:00:00', flowType: 'EXPORT', warehouseId: 'KHO 2', customerName: 'CÔNG TY KHÁCH RIÊNG',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '77C-44444', carrierName: 'VT',
                    grossWeight: 30, tareWeight: 10, netWeight: 20
                }
            ];
            const customConfig: WarehouseConfig = {
                warehouseId: 'KHO 2',
                initialStock: 200,
                initialDate: '',
                currentCustomer: 'CÔNG TY KHÁCH RIÊNG',
                dailyRemarks: {}
            };
            const custResult = computeWarehouseFinalTable('KHO 2', customTickets, customConfig, {
                customerFilter: 'CÔNG TY KHÁCH RIÊNG'
            });
            expect(custResult.rows.map(r => r.reportDate)).toEqual([
                '2026-12-10',
                '2026-12-11',
                '2026-12-12'
            ]);
            expect(custResult.rows[1]).toMatchObject({ importTons: 0, exportTons: 0, remainingStockTons: 250 });
            expect(custResult.closingStockTons).toBe(230);
        });

        it('extends trailing zero-activity rows up to fillThroughDate only when closing stock > 0', () => {
            const configWithStock: WarehouseConfig = {
                warehouseId: 'KHO 4',
                initialStock: 500,
                initialDate: '',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: { '2026-12-29': 'Nghỉ lễ' }
            };
            const ticketsWithStock: WarehouseInventoryTicket[] = [
                {
                    id: 'EW_S1', soPhieu: 'S1', reportDate: '2026-12-28', weighOutDate: '2026-12-28',
                    weighOutTime: '10:00:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-11111', carrierName: 'NN',
                    grossWeight: 50, tareWeight: 10, netWeight: 40
                }
            ];

            const resWithStock = computeWarehouseFinalTable('KHO 4', ticketsWithStock, configWithStock, {
                fillThroughDate: '2026-12-30'
            });
            expect(resWithStock.rows.map(r => r.reportDate)).toEqual([
                '2026-12-28',
                '2026-12-29',
                '2026-12-30'
            ]);
            expect(resWithStock.rows[1]).toMatchObject({
                reportDate: '2026-12-29',
                importTons: 0,
                exportTons: 0,
                remainingStockTons: 540,
                remark: 'Nghỉ lễ'
            });
            expect(resWithStock.rows[2]).toMatchObject({
                reportDate: '2026-12-30',
                importTons: 0,
                exportTons: 0,
                remainingStockTons: 540,
                remark: ''
            });

            // Warehouse with zero closing stock MUST NOT append trailing empty rows
            const configZeroStock: WarehouseConfig = {
                warehouseId: 'KHO 4',
                initialStock: 0,
                initialDate: '',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: {}
            };
            const ticketsZeroStock: WarehouseInventoryTicket[] = [
                {
                    id: 'EW_Z1', soPhieu: 'Z1', reportDate: '2026-12-28', weighOutDate: '2026-12-28',
                    weighOutTime: '08:00:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-11111', carrierName: 'NN',
                    grossWeight: 50, tareWeight: 10, netWeight: 40
                },
                {
                    id: 'EW_Z2', soPhieu: 'Z2', reportDate: '2026-12-28', weighOutDate: '2026-12-28',
                    weighOutTime: '14:00:00', flowType: 'EXPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-11111', carrierName: 'NN',
                    grossWeight: 50, tareWeight: 10, netWeight: 40
                }
            ];

            const resZeroStock = computeWarehouseFinalTable('KHO 4', ticketsZeroStock, configZeroStock, {
                fillThroughDate: '2026-12-30'
            });
            expect(resZeroStock.closingStockTons).toBe(0);
            expect(resZeroStock.rows.map(r => r.reportDate)).toEqual(['2026-12-28']);
        });

        it('exports FINAL 4 Excel worksheet with zero-activity gap rows and fillThroughDate rows intact', async () => {
            await WarehouseInventoryService.clearWarehouseTickets('ALL');
            await WarehouseInventoryService.saveConfig({
                warehouseId: 'KHO 4',
                initialStock: 100,
                initialDate: '2026-12-20',
                currentCustomer: 'EASTWOOD',
                dailyRemarks: {}
            });
            const tickets: WarehouseInventoryTicket[] = [
                {
                    id: 'EX_26', soPhieu: 'EX26', reportDate: '2026-12-26', weighOutDate: '2026-12-26',
                    weighOutTime: '09:00:00', flowType: 'IMPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-23564', carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 55, tareWeight: 15, netWeight: 40
                },
                {
                    id: 'EX_29', soPhieu: 'EX29', reportDate: '2026-12-29', weighOutDate: '2026-12-29',
                    weighOutTime: '14:00:00', flowType: 'EXPORT', warehouseId: 'KHO 4', customerName: 'EASTWOOD',
                    cargoType: 'Viên nén gỗ', vehiclePlate: '50H-23564', carrierName: 'NGUYÊN NGỌC',
                    grossWeight: 45, tareWeight: 15, netWeight: 30
                }
            ];

            const { buffer } = await WarehouseInventoryService.exportSingleWarehouseWorkbook('KHO 4', {
                tickets,
                fillThroughDate: '2026-12-30'
            });

            const ExcelJS = await import('exceljs');
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(buffer);

            const finalSheet = wb.getWorksheet('FINAL 4')!;
            // Row 8 = opening row (2026-12-20, 100,000 kg)
            // Rows 9..13 = 26/12, 27/12, 28/12, 29/12, 30/12
            const exportedDates: string[] = [];
            const exportedStocks: number[] = [];
            for (let r = 9; r <= 13; r++) {
                const dtVal = finalSheet.getRow(r).getCell(1).value as Date;
                exportedDates.push(parseToIsoDate(dtVal));
                const stockCell = finalSheet.getRow(r).getCell(4).value as any;
                exportedStocks.push(typeof stockCell === 'object' ? stockCell.result : stockCell);
            }

            expect(exportedDates).toEqual([
                '2026-12-26',
                '2026-12-27',
                '2026-12-28',
                '2026-12-29',
                '2026-12-30'
            ]);
            expect(exportedStocks).toEqual([140000, 140000, 140000, 110000, 110000]);
            expect(finalSheet.getRow(14).getCell(1).value).toBe('Tổng cộng (Total)');
        }, 30000);
    });
});
