import type {
    ShipmentLot,
    ShipmentLotAction,
    ShipmentLotActor,
    ShipmentLotStatus,
    ShipmentLotStepMeta,
    TransitionResult,
    TransitionShipmentLotInput
} from '@/types/shipmentLot';

export const SHIPMENT_LOT_STEPS: ShipmentLotStepMeta[] = [
    {
        order: 1,
        status: 'created_pending_leader',
        label: 'Tạo lô hàng (Chờ Trưởng nhóm duyệt)',
        shortLabel: 'Chờ Trưởng nhóm',
        description: 'Lô hàng mới gắn 1 nguồn tàu, đang chờ Trưởng nhóm phê duyệt để bắt đầu làm hàng.',
        requiredPermission: 'leader_approve',
        allowedRoles: ['admin', 'truong_nhom', 'leader'],
        badgeClass: 'bg-amber-50 text-amber-700 border-amber-200'
    },
    {
        order: 2,
        status: 'handling',
        label: 'Đang làm hàng',
        shortLabel: 'Làm hàng',
        description: 'Trưởng nhóm đã duyệt. Đội vận hành tiến hành bốc dỡ, cân hàng và ghi nhận số liệu.',
        requiredPermission: 'finalize_data',
        allowedRoles: ['admin', 'staff', 'operator', 'truong_nhom', 'leader'],
        badgeClass: 'bg-sky-50 text-sky-700 border-sky-200'
    },
    {
        order: 3,
        status: 'data_finalized',
        label: 'Đã chốt số liệu',
        shortLabel: 'Chốt số liệu',
        description: 'Số liệu sản lượng thực tế đã được chốt, sẵn sàng lập Đề nghị thanh toán (ĐNTT).',
        requiredPermission: 'create_dntt',
        allowedRoles: ['admin', 'staff', 'operator', 'ke_toan', 'accountant'],
        badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200'
    },
    {
        order: 4,
        status: 'dntt_drafting',
        label: 'Đang làm ĐNTT',
        shortLabel: 'Làm ĐNTT',
        description: 'Nhân viên lập hồ sơ Đề nghị thanh toán và liên kết chứng từ trước khi trình Kế toán.',
        requiredPermission: 'create_dntt',
        allowedRoles: ['admin', 'staff', 'operator', 'ke_toan', 'accountant'],
        badgeClass: 'bg-violet-50 text-violet-700 border-violet-200'
    },
    {
        order: 5,
        status: 'dntt_pending_accountant',
        label: 'Chờ Kế toán duyệt ĐNTT',
        shortLabel: 'Kế toán duyệt',
        description: 'ĐNTT đã trình, chờ Kế toán kiểm tra chứng từ, số tiền và phê duyệt.',
        requiredPermission: 'accountant_approve',
        allowedRoles: ['admin', 'ke_toan', 'accountant'],
        badgeClass: 'bg-orange-50 text-orange-700 border-orange-200'
    },
    {
        order: 6,
        status: 'dntt_pending_manager',
        label: 'Chờ Trưởng phòng duyệt ĐNTT',
        shortLabel: 'Trưởng phòng duyệt',
        description: 'Kế toán đã duyệt ĐNTT, chờ Trưởng phòng phê duyệt cuối cùng.',
        requiredPermission: 'manager_approve',
        allowedRoles: ['admin', 'truong_phong', 'manager'],
        badgeClass: 'bg-blue-50 text-blue-700 border-blue-200'
    },
    {
        order: 7,
        status: 'done',
        label: 'Hoàn tất (Done)',
        shortLabel: 'Hoàn tất',
        description: 'Lô hàng đã hoàn thành toàn bộ quy trình làm hàng, chốt số liệu và duyệt ĐNTT.',
        requiredPermission: 'create_lot',
        allowedRoles: ['admin'],
        badgeClass: 'bg-teal-50 text-teal-700 border-teal-200'
    }
];

export const REJECTED_STEP_META: ShipmentLotStepMeta = {
    order: 0,
    status: 'rejected',
    label: 'Đã từ chối',
    shortLabel: 'Từ chối',
    description: 'Lô hàng hoặc ĐNTT đã bị từ chối trong quá trình phê duyệt.',
    requiredPermission: 'create_lot',
    allowedRoles: ['admin', 'truong_nhom', 'leader'],
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200'
};

interface TransitionRule {
    from: ShipmentLotStatus;
    to: ShipmentLotStatus;
    requiredPermission: string;
    allowedRoles: string[];
    requireComment?: boolean;
    label: string;
}

const TRANSITION_RULES: Record<Exclude<ShipmentLotAction, 'create'>, TransitionRule> = {
    leader_approve: {
        from: 'created_pending_leader',
        to: 'handling',
        requiredPermission: 'leader_approve',
        allowedRoles: ['admin', 'truong_nhom', 'leader'],
        label: 'Trưởng nhóm duyệt tạo lô'
    },
    leader_reject: {
        from: 'created_pending_leader',
        to: 'rejected',
        requiredPermission: 'leader_approve',
        allowedRoles: ['admin', 'truong_nhom', 'leader'],
        requireComment: true,
        label: 'Trưởng nhóm từ chối lô'
    },
    finalize_data: {
        from: 'handling',
        to: 'data_finalized',
        requiredPermission: 'finalize_data',
        allowedRoles: ['admin', 'staff', 'operator', 'truong_nhom', 'leader'],
        label: 'Chốt số liệu làm hàng'
    },
    reopen_handling: {
        from: 'data_finalized',
        to: 'handling',
        requiredPermission: 'finalize_data',
        allowedRoles: ['admin', 'staff', 'operator', 'truong_nhom', 'leader'],
        label: 'Mở lại làm hàng'
    },
    start_dntt: {
        from: 'data_finalized',
        to: 'dntt_drafting',
        requiredPermission: 'create_dntt',
        allowedRoles: ['admin', 'staff', 'operator', 'ke_toan', 'accountant'],
        label: 'Bắt đầu làm ĐNTT'
    },
    submit_dntt: {
        from: 'dntt_drafting',
        to: 'dntt_pending_accountant',
        requiredPermission: 'create_dntt',
        allowedRoles: ['admin', 'staff', 'operator', 'ke_toan', 'accountant'],
        label: 'Trình Kế toán duyệt ĐNTT'
    },
    accountant_approve: {
        from: 'dntt_pending_accountant',
        to: 'dntt_pending_manager',
        requiredPermission: 'accountant_approve',
        allowedRoles: ['admin', 'ke_toan', 'accountant'],
        label: 'Kế toán duyệt ĐNTT'
    },
    accountant_return: {
        from: 'dntt_pending_accountant',
        to: 'dntt_drafting',
        requiredPermission: 'accountant_approve',
        allowedRoles: ['admin', 'ke_toan', 'accountant'],
        requireComment: true,
        label: 'Kế toán trả lại ĐNTT'
    },
    accountant_reject: {
        from: 'dntt_pending_accountant',
        to: 'rejected',
        requiredPermission: 'accountant_approve',
        allowedRoles: ['admin', 'ke_toan', 'accountant'],
        requireComment: true,
        label: 'Kế toán từ chối ĐNTT'
    },
    manager_approve: {
        from: 'dntt_pending_manager',
        to: 'done',
        requiredPermission: 'manager_approve',
        allowedRoles: ['admin', 'truong_phong', 'manager'],
        label: 'Trưởng phòng duyệt ĐNTT'
    },
    manager_return: {
        from: 'dntt_pending_manager',
        to: 'dntt_drafting',
        requiredPermission: 'manager_approve',
        allowedRoles: ['admin', 'truong_phong', 'manager'],
        requireComment: true,
        label: 'Trưởng phòng trả lại ĐNTT'
    },
    manager_reject: {
        from: 'dntt_pending_manager',
        to: 'rejected',
        requiredPermission: 'manager_approve',
        allowedRoles: ['admin', 'truong_phong', 'manager'],
        requireComment: true,
        label: 'Trưởng phòng từ chối ĐNTT'
    },
    reopen_rejected: {
        from: 'rejected',
        to: 'created_pending_leader',
        requiredPermission: 'create_lot',
        allowedRoles: ['admin', 'truong_nhom', 'leader'],
        label: 'Khôi phục lô hàng'
    }
};

export class ShipmentLotEngine {
    static getSteps(): ShipmentLotStepMeta[] {
        return SHIPMENT_LOT_STEPS;
    }

    static getStepMeta(status: ShipmentLotStatus): ShipmentLotStepMeta {
        if (status === 'rejected') return REJECTED_STEP_META;
        return SHIPMENT_LOT_STEPS.find(s => s.status === status) ?? REJECTED_STEP_META;
    }

    static getStepOrder(status: ShipmentLotStatus): number {
        return this.getStepMeta(status).order;
    }

    static getActionLabel(action: ShipmentLotAction): string {
        if (action === 'create') return 'Tạo lô hàng';
        return TRANSITION_RULES[action]?.label || action;
    }

    static isVesselAlreadyAssigned(vesselId: number, existingLots: Pick<ShipmentLot, 'vessel_id'>[]): boolean {
        return existingLots.some(lot => Number(lot.vessel_id) === Number(vesselId));
    }

    static generateLotCode(vesselName: string, date: Date = new Date()): string {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        const slug = (vesselName || 'TAU')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-zA-Z0-9]+/g, '')
            .toUpperCase()
            .slice(0, 6) || 'TAU';
        const rand = Math.floor(1000 + Math.random() * 9000);
        return `LH-${y}${m}${d}-${slug}-${rand}`;
    }

    static hasActorPermission(
        actor: ShipmentLotActor,
        requiredPermission: string,
        allowedRoles: string[]
    ): boolean {
        const normalizedRole = (actor.role || '').trim().toLowerCase();
        if (normalizedRole === 'admin') return true;
        if (actor.hasDetailPermission && actor.hasDetailPermission(requiredPermission)) {
            return true;
        }
        return allowedRoles.includes(normalizedRole);
    }

    static getAllowedActions(lot: Pick<ShipmentLot, 'status'>, actor: ShipmentLotActor): Exclude<ShipmentLotAction, 'create'>[] {
        const actions = Object.keys(TRANSITION_RULES) as Exclude<ShipmentLotAction, 'create'>[];
        return actions.filter(action => {
            const rule = TRANSITION_RULES[action];
            return rule.from === lot.status && this.hasActorPermission(actor, rule.requiredPermission, rule.allowedRoles);
        });
    }

    static canPerformAction(
        lot: Pick<ShipmentLot, 'status'>,
        action: Exclude<ShipmentLotAction, 'create'>,
        actor: ShipmentLotActor
    ): boolean {
        const rule = TRANSITION_RULES[action];
        if (!rule) return false;
        if (rule.from !== lot.status) return false;
        return this.hasActorPermission(actor, rule.requiredPermission, rule.allowedRoles);
    }

    static validateTransition(
        lot: ShipmentLot,
        action: Exclude<ShipmentLotAction, 'create'>,
        actor: ShipmentLotActor,
        input: Partial<TransitionShipmentLotInput> = {}
    ): TransitionResult {
        const rule = TRANSITION_RULES[action];
        if (!rule) {
            return { ok: false, error: `Hành động không hợp lệ: ${action}` };
        }

        if (lot.status !== rule.from) {
            return {
                ok: false,
                error: `Không thể thực hiện "${rule.label}" khi lô hàng đang ở trạng thái "${this.getStepMeta(lot.status).label}".`
            };
        }

        if (!this.hasActorPermission(actor, rule.requiredPermission, rule.allowedRoles)) {
            return {
                ok: false,
                error: `Tài khoản (${actor.role}) không có quyền thực hiện "${rule.label}".`
            };
        }

        if (rule.requireComment && (!input.comment || !input.comment.trim())) {
            return {
                ok: false,
                error: `Vui lòng nhập lý do / ghi chú khi thực hiện "${rule.label}".`
            };
        }

        if (action === 'finalize_data') {
            const qty = input.actual_quantity ?? lot.actual_quantity;
            if (qty === undefined || qty === null || Number(qty) <= 0) {
                return {
                    ok: false,
                    error: 'Vui lòng nhập sản lượng thực tế (> 0) trước khi chốt số liệu.'
                };
            }
        }

        if (action === 'submit_dntt') {
            const amount = input.dntt_amount ?? lot.dntt_amount;
            if (amount === undefined || amount === null || Number(amount) <= 0) {
                return {
                    ok: false,
                    error: 'Vui lòng nhập số tiền ĐNTT (> 0) trước khi trình Kế toán duyệt.'
                };
            }
        }

        const nowIso = new Date().toISOString();
        const actorLabel = actor.displayName || actor.username;
        const updates: Partial<ShipmentLot> = {
            status: rule.to,
            updated_at: nowIso
        };

        if (action === 'leader_approve') {
            updates.leader_approved_by = actorLabel;
            updates.leader_approved_at = nowIso;
            updates.rejected_reason = null;
        } else if (action === 'finalize_data') {
            if (input.actual_quantity !== undefined) updates.actual_quantity = input.actual_quantity;
            if (input.data_summary !== undefined) updates.data_summary = input.data_summary;
            updates.data_finalized_by = actorLabel;
            updates.data_finalized_at = nowIso;
        } else if (action === 'start_dntt' || action === 'submit_dntt') {
            if (input.dntt_amount !== undefined) updates.dntt_amount = input.dntt_amount;
            if (input.dntt_note !== undefined) updates.dntt_note = input.dntt_note;
            if (input.payment_request_id !== undefined) updates.payment_request_id = input.payment_request_id;
        } else if (action === 'accountant_approve') {
            updates.accountant_approved_by = actorLabel;
            updates.accountant_approved_at = nowIso;
        } else if (action === 'manager_approve') {
            updates.manager_approved_by = actorLabel;
            updates.manager_approved_at = nowIso;
            updates.completed_at = nowIso;
        } else if (action === 'leader_reject' || action === 'accountant_reject' || action === 'manager_reject') {
            updates.rejected_reason = input.comment?.trim() || '';
        } else if (action === 'reopen_rejected') {
            updates.rejected_reason = null;
        }

        return {
            ok: true,
            nextStatus: rule.to,
            updates
        };
    }
}
