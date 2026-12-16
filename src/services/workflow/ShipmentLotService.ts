import { supabase } from '@/supabase';
import { WeighbridgeService } from '@/services/weighbridge/WeighbridgeService';
import { PaymentWorkflowService, DEFAULT_WORKFLOW_ID } from '@/services/workflow/PaymentWorkflowService';
import { ShipmentLotEngine } from './ShipmentLotEngine';
import type {
    AvailableVesselOption,
    CreateShipmentLotInput,
    ShipmentLot,
    ShipmentLotActor,
    ShipmentLotLog,
    ShipmentLotStatus,
    TransitionShipmentLotInput
} from '@/types/shipmentLot';

function normalizeLot(row: any): ShipmentLot {
    return {
        ...row,
        vessel_id: Number(row.vessel_id),
        estimated_quantity: row.estimated_quantity !== null && row.estimated_quantity !== undefined
            ? Number(row.estimated_quantity)
            : null,
        actual_quantity: row.actual_quantity !== null && row.actual_quantity !== undefined
            ? Number(row.actual_quantity)
            : null,
        dntt_amount: row.dntt_amount !== null && row.dntt_amount !== undefined
            ? Number(row.dntt_amount)
            : null,
        data_summary: row.data_summary || {}
    };
}

export const ShipmentLotService = {
    async getLots(filters?: { status?: ShipmentLotStatus | 'all'; search?: string }): Promise<ShipmentLot[]> {
        try {
            let query = supabase
                .from('shipment_lots')
                .select('*')
                .order('created_at', { ascending: false });

            if (filters?.status && filters.status !== 'all') {
                query = query.eq('status', filters.status);
            }

            const { data, error } = await query;
            if (error) {
                console.error('Error fetching shipment_lots:', error);
                return [];
            }

            let lots = (data || []).map(normalizeLot);
            if (filters?.search && filters.search.trim()) {
                const kw = filters.search.trim().toLowerCase();
                lots = lots.filter(lot =>
                    lot.lot_code.toLowerCase().includes(kw) ||
                    lot.vessel_name.toLowerCase().includes(kw) ||
                    (lot.customer || '').toLowerCase().includes(kw) ||
                    (lot.cargo_type || '').toLowerCase().includes(kw)
                );
            }
            return lots;
        } catch (err) {
            console.error('Exception fetching shipment_lots:', err);
            return [];
        }
    },

    async getLotById(id: string): Promise<ShipmentLot | null> {
        try {
            const { data, error } = await supabase
                .from('shipment_lots')
                .select('*')
                .eq('id', id)
                .maybeSingle();

            if (error) {
                console.error('Error fetching shipment_lot by id:', error);
                return null;
            }
            return data ? normalizeLot(data) : null;
        } catch (err) {
            console.error('Exception fetching shipment_lot by id:', err);
            return null;
        }
    },

    async getLotLogs(lotId: string): Promise<ShipmentLotLog[]> {
        try {
            const { data, error } = await supabase
                .from('shipment_lot_logs')
                .select('*')
                .eq('lot_id', lotId)
                .order('created_at', { ascending: true });

            if (error) {
                console.error('Error fetching shipment_lot_logs:', error);
                return [];
            }
            return (data || []) as ShipmentLotLog[];
        } catch (err) {
            console.error('Exception fetching shipment_lot_logs:', err);
            return [];
        }
    },

    async getAvailableVessels(): Promise<AvailableVesselOption[]> {
        try {
            const [vessels, existingLots] = await Promise.all([
                WeighbridgeService.getVessels(),
                this.getLots()
            ]);

            const lotByVessel = new Map<number, ShipmentLot>();
            existingLots.forEach(lot => {
                lotByVessel.set(Number(lot.vessel_id), lot);
            });

            return (vessels || []).map(v => {
                const existing = lotByVessel.get(Number(v.id));
                return {
                    id: Number(v.id),
                    name: v.name,
                    customer: v.customer,
                    cargo_type: v.cargo_type,
                    status: v.status,
                    alreadyHasLot: !!existing,
                    existingLotCode: existing?.lot_code
                };
            });
        } catch (err) {
            console.error('Exception fetching available vessels:', err);
            return [];
        }
    },

    async createLot(
        input: CreateShipmentLotInput,
        actor: ShipmentLotActor
    ): Promise<{ ok: boolean; lot?: ShipmentLot; error?: string }> {
        try {
            if (!input.vessel_id || !input.vessel_name?.trim()) {
                return { ok: false, error: 'Vui lòng chọn nguồn tàu cho lô hàng.' };
            }

            // Đảm bảo nguyên tắc 1 lô hàng = 1 nguồn tàu
            const { data: existing, error: checkError } = await supabase
                .from('shipment_lots')
                .select('id, lot_code, vessel_id')
                .eq('vessel_id', input.vessel_id)
                .maybeSingle();

            if (checkError) {
                console.error('Error checking duplicate vessel_id:', checkError);
                return { ok: false, error: 'Không thể kiểm tra trạng thái nguồn tàu.' };
            }

            if (existing) {
                return {
                    ok: false,
                    error: `Nguồn tàu "${input.vessel_name}" đã được gắn với lô hàng ${existing.lot_code}. Mỗi nguồn tàu chỉ thuộc 1 lô hàng.`
                };
            }

            const lotCode = input.lot_code?.trim() || ShipmentLotEngine.generateLotCode(input.vessel_name);
            const payload = {
                lot_code: lotCode,
                vessel_id: input.vessel_id,
                vessel_name: input.vessel_name.trim(),
                status: 'created_pending_leader' as ShipmentLotStatus,
                cargo_type: input.cargo_type || null,
                customer: input.customer || null,
                estimated_quantity: input.estimated_quantity ?? null,
                dntt_note: input.dntt_note || null,
                created_by_username: actor.username,
                created_by_name: actor.displayName || actor.username
            };

            const { data, error } = await supabase
                .from('shipment_lots')
                .insert(payload)
                .select()
                .single();

            if (error || !data) {
                console.error('Error creating shipment_lot:', error);
                return { ok: false, error: error?.message || 'Không thể tạo lô hàng.' };
            }

            const createdLot = normalizeLot(data);

            await supabase.from('shipment_lot_logs').insert({
                lot_id: createdLot.id,
                from_status: null,
                to_status: 'created_pending_leader',
                action: 'create',
                actor_username: actor.username,
                actor_name: actor.displayName || actor.username,
                actor_role: actor.role,
                comment: `Tạo lô hàng ${createdLot.lot_code} gắn nguồn tàu ${createdLot.vessel_name}`,
                metadata: { vessel_id: createdLot.vessel_id, vessel_name: createdLot.vessel_name }
            });

            return { ok: true, lot: createdLot };
        } catch (err: any) {
            console.error('Exception creating shipment_lot:', err);
            return { ok: false, error: err?.message || 'Lỗi hệ thống khi tạo lô hàng.' };
        }
    },

    async transitionLot(
        lotId: string,
        input: TransitionShipmentLotInput,
        actor: ShipmentLotActor
    ): Promise<{ ok: boolean; lot?: ShipmentLot; error?: string }> {
        try {
            if (input.action === 'create') {
                return { ok: false, error: 'Không thể dùng transitionLot cho hành động create.' };
            }

            const currentLot = await this.getLotById(lotId);
            if (!currentLot) {
                return { ok: false, error: 'Không tìm thấy lô hàng.' };
            }

            let linkedPaymentRequestId = input.payment_request_id ?? currentLot.payment_request_id ?? null;

            // Tùy chọn tự động tạo ĐNTT liên kết trong PaymentWorkflowService khi Làm ĐNTT / Trình ĐNTT
            if (
                (input.action === 'start_dntt' || input.action === 'submit_dntt') &&
                input.create_payment_request &&
                !linkedPaymentRequestId
            ) {
                const dnttAmount = Number(input.dntt_amount ?? currentLot.dntt_amount ?? 0);
                if (dnttAmount > 0) {
                    const createdPr = await PaymentWorkflowService.createPaymentRequest({
                        title: `ĐNTT Lô hàng ${currentLot.lot_code} - Tàu ${currentLot.vessel_name}`,
                        payment_type: input.payment_type || 'settlement',
                        amount: dnttAmount,
                        currency: 'VND',
                        beneficiary_name: input.payment_beneficiary_name || currentLot.customer || currentLot.vessel_name,
                        bank_account: input.payment_bank_account || '',
                        bank_name: input.payment_bank_name || '',
                        description: input.dntt_note || currentLot.dntt_note || '',
                        vessel_name: currentLot.vessel_name,
                        settlement_metadata: {
                            lot_id: currentLot.id,
                            lot_code: currentLot.lot_code,
                            vessel_id: currentLot.vessel_id,
                            actual_quantity: currentLot.actual_quantity
                        },
                        workflow_id: DEFAULT_WORKFLOW_ID,
                        current_step_id: input.action === 'submit_dntt' ? 'step_1' : null,
                        current_step_order: input.action === 'submit_dntt' ? 1 : null,
                        status: input.action === 'submit_dntt' ? 'pending' : 'draft',
                        requester_username: actor.username,
                        requester_name: actor.displayName || actor.username
                    });

                    if (createdPr?.id) {
                        linkedPaymentRequestId = createdPr.id;
                    }
                }
            }

            const validation = ShipmentLotEngine.validateTransition(currentLot, input.action, actor, {
                ...input,
                payment_request_id: linkedPaymentRequestId
            });

            if (!validation.ok || !validation.updates || !validation.nextStatus) {
                return { ok: false, error: validation.error || 'Chuyển trạng thái thất bại.' };
            }

            const { data, error } = await supabase
                .from('shipment_lots')
                .update(validation.updates)
                .eq('id', lotId)
                .select()
                .single();

            if (error || !data) {
                console.error('Error updating shipment_lot:', error);
                return { ok: false, error: error?.message || 'Không thể cập nhật trạng thái lô hàng.' };
            }

            const updatedLot = normalizeLot(data);

            await supabase.from('shipment_lot_logs').insert({
                lot_id: lotId,
                from_status: currentLot.status,
                to_status: validation.nextStatus,
                action: input.action,
                actor_username: actor.username,
                actor_name: actor.displayName || actor.username,
                actor_role: actor.role,
                comment: input.comment?.trim() || ShipmentLotEngine.getActionLabel(input.action),
                metadata: {
                    actual_quantity: updatedLot.actual_quantity,
                    dntt_amount: updatedLot.dntt_amount,
                    payment_request_id: updatedLot.payment_request_id
                }
            });

            return { ok: true, lot: updatedLot };
        } catch (err: any) {
            console.error('Exception transitioning shipment_lot:', err);
            return { ok: false, error: err?.message || 'Lỗi hệ thống khi chuyển bước lô hàng.' };
        }
    },

    async deleteLot(id: string): Promise<boolean> {
        try {
            const { error } = await supabase
                .from('shipment_lots')
                .delete()
                .eq('id', id);

            if (error) {
                console.error('Error deleting shipment_lot:', error);
                return false;
            }
            return true;
        } catch (err) {
            console.error('Exception deleting shipment_lot:', err);
            return false;
        }
    }
};
