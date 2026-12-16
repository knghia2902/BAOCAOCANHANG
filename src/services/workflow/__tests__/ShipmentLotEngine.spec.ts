import { describe, it, expect } from 'vitest';
import { ShipmentLotEngine, SHIPMENT_LOT_STEPS } from '../ShipmentLotEngine';
import type { ShipmentLot, ShipmentLotActor } from '@/types/shipmentLot';

const makeLot = (overrides: Partial<ShipmentLot> = {}): ShipmentLot => ({
    id: 'lot-1',
    lot_code: 'LH-20261216-VESSEL-1234',
    vessel_id: 101,
    vessel_name: 'MV OCEAN STAR',
    status: 'created_pending_leader',
    cargo_type: 'BẮP HẠT',
    customer: 'CÔNG TY TNHH DE HEUS',
    estimated_quantity: 5000,
    actual_quantity: null,
    dntt_amount: null,
    ...overrides
});

const adminActor: ShipmentLotActor = { username: 'admin', displayName: 'Quản trị', role: 'admin' };
const leaderActor: ShipmentLotActor = { username: 'leader1', displayName: 'Trưởng nhóm A', role: 'truong_nhom' };
const staffActor: ShipmentLotActor = { username: 'staff1', displayName: 'Nhân viên B', role: 'staff' };
const accountantActor: ShipmentLotActor = { username: 'kt1', displayName: 'Kế toán C', role: 'ke_toan' };
const managerActor: ShipmentLotActor = { username: 'tp1', displayName: 'Trưởng phòng D', role: 'truong_phong' };
const viewerActor: ShipmentLotActor = { username: 'viewer1', displayName: 'Giám sát', role: 'viewer' };

describe('ShipmentLotEngine', () => {
    it('defines 7 ordered workflow steps from created_pending_leader to done', () => {
        const steps = ShipmentLotEngine.getSteps();
        expect(steps).toHaveLength(7);
        expect(steps.map(s => s.status)).toEqual([
            'created_pending_leader',
            'handling',
            'data_finalized',
            'dntt_drafting',
            'dntt_pending_accountant',
            'dntt_pending_manager',
            'done'
        ]);
        expect(SHIPMENT_LOT_STEPS.map(s => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });

    it('runs the full 7-step happy path with appropriate roles', () => {
        let lot = makeLot({ status: 'created_pending_leader' });

        // 1 -> 2: Trưởng nhóm duyệt tạo lô
        const step1 = ShipmentLotEngine.validateTransition(lot, 'leader_approve', leaderActor);
        expect(step1.ok).toBe(true);
        expect(step1.nextStatus).toBe('handling');
        lot = { ...lot, ...step1.updates! };
        expect(lot.leader_approved_by).toBe('Trưởng nhóm A');
        expect(lot.leader_approved_at).toBeTruthy();

        // 2 -> 3: Nhân viên chốt số liệu
        const step2 = ShipmentLotEngine.validateTransition(lot, 'finalize_data', staffActor, {
            actual_quantity: 4980.5,
            data_summary: { bargeCount: 4, ticketCount: 120, netWeight: 4980500 }
        });
        expect(step2.ok).toBe(true);
        expect(step2.nextStatus).toBe('data_finalized');
        lot = { ...lot, ...step2.updates! };
        expect(lot.actual_quantity).toBe(4980.5);
        expect(lot.data_finalized_by).toBe('Nhân viên B');

        // 3 -> 4: Nhân viên bắt đầu làm ĐNTT
        const step3 = ShipmentLotEngine.validateTransition(lot, 'start_dntt', staffActor);
        expect(step3.ok).toBe(true);
        expect(step3.nextStatus).toBe('dntt_drafting');
        lot = { ...lot, ...step3.updates! };

        // 4 -> 5: Nhân viên trình Kế toán duyệt ĐNTT
        const step4 = ShipmentLotEngine.validateTransition(lot, 'submit_dntt', staffActor, {
            dntt_amount: 125000000,
            dntt_note: 'Thanh toán phí bốc dỡ tàu MV OCEAN STAR'
        });
        expect(step4.ok).toBe(true);
        expect(step4.nextStatus).toBe('dntt_pending_accountant');
        lot = { ...lot, ...step4.updates! };
        expect(lot.dntt_amount).toBe(125000000);

        // 5 -> 6: Kế toán duyệt ĐNTT
        const step5 = ShipmentLotEngine.validateTransition(lot, 'accountant_approve', accountantActor);
        expect(step5.ok).toBe(true);
        expect(step5.nextStatus).toBe('dntt_pending_manager');
        lot = { ...lot, ...step5.updates! };
        expect(lot.accountant_approved_by).toBe('Kế toán C');

        // 6 -> 7: Trưởng phòng duyệt ĐNTT -> Done
        const step6 = ShipmentLotEngine.validateTransition(lot, 'manager_approve', managerActor);
        expect(step6.ok).toBe(true);
        expect(step6.nextStatus).toBe('done');
        lot = { ...lot, ...step6.updates! };
        expect(lot.manager_approved_by).toBe('Trưởng phòng D');
        expect(lot.completed_at).toBeTruthy();
    });

    it('enforces role permissions at each gate and supports detailPermissions', () => {
        const pendingLeaderLot = makeLot({ status: 'created_pending_leader' });
        expect(ShipmentLotEngine.canPerformAction(pendingLeaderLot, 'leader_approve', staffActor)).toBe(false);
        expect(ShipmentLotEngine.canPerformAction(pendingLeaderLot, 'leader_approve', viewerActor)).toBe(false);
        expect(ShipmentLotEngine.canPerformAction(pendingLeaderLot, 'leader_approve', leaderActor)).toBe(true);
        expect(ShipmentLotEngine.canPerformAction(pendingLeaderLot, 'leader_approve', adminActor)).toBe(true);

        // Custom role with detailPermission
        const customLeader: ShipmentLotActor = {
            username: 'custom1',
            displayName: 'Custom Leader',
            role: 'custom_role',
            hasDetailPermission: (perm) => perm === 'leader_approve'
        };
        expect(ShipmentLotEngine.canPerformAction(pendingLeaderLot, 'leader_approve', customLeader)).toBe(true);

        const pendingAccountantLot = makeLot({ status: 'dntt_pending_accountant', dntt_amount: 50000000 });
        expect(ShipmentLotEngine.canPerformAction(pendingAccountantLot, 'accountant_approve', staffActor)).toBe(false);
        expect(ShipmentLotEngine.canPerformAction(pendingAccountantLot, 'accountant_approve', managerActor)).toBe(false);
        expect(ShipmentLotEngine.canPerformAction(pendingAccountantLot, 'accountant_approve', accountantActor)).toBe(true);

        const pendingManagerLot = makeLot({ status: 'dntt_pending_manager', dntt_amount: 50000000 });
        expect(ShipmentLotEngine.canPerformAction(pendingManagerLot, 'manager_approve', accountantActor)).toBe(false);
        expect(ShipmentLotEngine.canPerformAction(pendingManagerLot, 'manager_approve', managerActor)).toBe(true);
    });

    it('rejects invalid state transitions and missing required fields', () => {
        const lotPendingLeader = makeLot({ status: 'created_pending_leader' });
        const skipRes = ShipmentLotEngine.validateTransition(lotPendingLeader, 'finalize_data', adminActor, {
            actual_quantity: 100
        });
        expect(skipRes.ok).toBe(false);

        const handlingLot = makeLot({ status: 'handling', actual_quantity: null });
        const missingQty = ShipmentLotEngine.validateTransition(handlingLot, 'finalize_data', staffActor, {});
        expect(missingQty.ok).toBe(false);
        expect(missingQty.error).toContain('sản lượng thực tế');

        const draftingLot = makeLot({ status: 'dntt_drafting', dntt_amount: 0 });
        const missingAmount = ShipmentLotEngine.validateTransition(draftingLot, 'submit_dntt', staffActor, {});
        expect(missingAmount.ok).toBe(false);
        expect(missingAmount.error).toContain('số tiền ĐNTT');
    });

    it('handles return, reject, and reopen flows with mandatory comment', () => {
        const pendingAccountant = makeLot({ status: 'dntt_pending_accountant', dntt_amount: 1000000 });

        // Missing comment on return
        const noComment = ShipmentLotEngine.validateTransition(pendingAccountant, 'accountant_return', accountantActor, {});
        expect(noComment.ok).toBe(false);

        // Return to dntt_drafting
        const returned = ShipmentLotEngine.validateTransition(pendingAccountant, 'accountant_return', accountantActor, {
            comment: 'Thiếu hóa đơn VAT'
        });
        expect(returned.ok).toBe(true);
        expect(returned.nextStatus).toBe('dntt_drafting');

        // Manager reject -> rejected, then reopen -> created_pending_leader
        const pendingManager = makeLot({ status: 'dntt_pending_manager', dntt_amount: 1000000 });
        const rejected = ShipmentLotEngine.validateTransition(pendingManager, 'manager_reject', managerActor, {
            comment: 'Sai đơn giá hợp đồng'
        });
        expect(rejected.ok).toBe(true);
        expect(rejected.nextStatus).toBe('rejected');
        expect(rejected.updates?.rejected_reason).toBe('Sai đơn giá hợp đồng');

        const rejectedLot = makeLot({ status: 'rejected', rejected_reason: 'Sai đơn giá hợp đồng' });
        const reopened = ShipmentLotEngine.validateTransition(rejectedLot, 'reopen_rejected', leaderActor);
        expect(reopened.ok).toBe(true);
        expect(reopened.nextStatus).toBe('created_pending_leader');
        expect(reopened.updates?.rejected_reason).toBeNull();
    });

    it('enforces 1-vessel-1-lot rule and generates valid lot codes', () => {
        const existingLots = [
            makeLot({ id: 'lot-1', vessel_id: 10 }),
            makeLot({ id: 'lot-2', vessel_id: 25 })
        ];

        expect(ShipmentLotEngine.isVesselAlreadyAssigned(10, existingLots)).toBe(true);
        expect(ShipmentLotEngine.isVesselAlreadyAssigned(25, existingLots)).toBe(true);
        expect(ShipmentLotEngine.isVesselAlreadyAssigned(99, existingLots)).toBe(false);

        const code = ShipmentLotEngine.generateLotCode('Tàu Hải Phòng 01', new Date('2026-12-16T00:00:00Z'));
        expect(code).toMatch(/^LH-20261216-TAUHA[A-Z0-9]*-\d{4}$/);
    });
});
