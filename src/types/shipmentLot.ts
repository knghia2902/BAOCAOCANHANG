export type ShipmentLotStatus =
    | 'created_pending_leader'
    | 'handling'
    | 'data_finalized'
    | 'dntt_drafting'
    | 'dntt_pending_accountant'
    | 'dntt_pending_manager'
    | 'done'
    | 'rejected';

export type ShipmentLotAction =
    | 'create'
    | 'leader_approve'
    | 'leader_reject'
    | 'finalize_data'
    | 'reopen_handling'
    | 'start_dntt'
    | 'submit_dntt'
    | 'accountant_approve'
    | 'accountant_return'
    | 'accountant_reject'
    | 'manager_approve'
    | 'manager_return'
    | 'manager_reject'
    | 'reopen_rejected';

export interface ShipmentLotDataSummary {
    bargeCount?: number;
    ticketCount?: number;
    grossWeight?: number;
    netWeight?: number;
    unit?: string;
    note?: string;
    [key: string]: unknown;
}

export interface ShipmentLot {
    id: string;
    lot_code: string;
    vessel_id: number;
    vessel_name: string;
    status: ShipmentLotStatus;
    cargo_type?: string | null;
    customer?: string | null;
    estimated_quantity?: number | null;
    actual_quantity?: number | null;
    data_summary?: ShipmentLotDataSummary | null;
    payment_request_id?: string | null;
    dntt_amount?: number | null;
    dntt_note?: string | null;
    created_by_username?: string | null;
    created_by_name?: string | null;
    leader_approved_by?: string | null;
    leader_approved_at?: string | null;
    data_finalized_by?: string | null;
    data_finalized_at?: string | null;
    accountant_approved_by?: string | null;
    accountant_approved_at?: string | null;
    manager_approved_by?: string | null;
    manager_approved_at?: string | null;
    completed_at?: string | null;
    rejected_reason?: string | null;
    created_at?: string;
    updated_at?: string;
}

export interface ShipmentLotLog {
    id: string;
    lot_id: string;
    from_status?: ShipmentLotStatus | null;
    to_status: ShipmentLotStatus;
    action: ShipmentLotAction;
    actor_username: string;
    actor_name: string;
    actor_role: string;
    comment?: string | null;
    metadata?: Record<string, unknown> | null;
    created_at?: string;
}

export interface ShipmentLotStepMeta {
    order: number;
    status: ShipmentLotStatus;
    label: string;
    shortLabel: string;
    description: string;
    requiredPermission: string;
    allowedRoles: string[];
    badgeClass: string;
}

export interface ShipmentLotActor {
    username: string;
    displayName: string;
    role: string;
    hasDetailPermission?: (permissionId: string, action?: string) => boolean;
}

export interface CreateShipmentLotInput {
    vessel_id: number;
    vessel_name: string;
    lot_code?: string;
    cargo_type?: string | null;
    customer?: string | null;
    estimated_quantity?: number | null;
    dntt_note?: string | null;
}

export interface TransitionShipmentLotInput {
    action: ShipmentLotAction;
    comment?: string;
    actual_quantity?: number | null;
    data_summary?: ShipmentLotDataSummary | null;
    dntt_amount?: number | null;
    dntt_note?: string | null;
    payment_request_id?: string | null;
    create_payment_request?: boolean;
    payment_beneficiary_name?: string;
    payment_bank_account?: string;
    payment_bank_name?: string;
    payment_type?: string;
}

export interface AvailableVesselOption {
    id: number;
    name: string;
    customer?: string;
    cargo_type?: string;
    status?: 'in_progress' | 'done';
    alreadyHasLot: boolean;
    existingLotCode?: string;
}

export interface TransitionResult {
    ok: boolean;
    error?: string;
    nextStatus?: ShipmentLotStatus;
    updates?: Partial<ShipmentLot>;
}
