import { supabase } from '@/supabase';
import { dbContext } from '@/services/storage/DBContext';
import { SettingsService } from '@/services/storage/SettingsService';

export interface VehicleRecord {
    id?: number;
    plateNumber: string;
    moocNumber: string;
    carrierName?: string;
    notes?: string;
    created_at?: string;
    updated_at?: string;
}

export class VehicleService {
    static readonly TABLE_NAME = 'weighbridge_vehicles';
    static readonly INDEXED_KEY = 'allocator_vehicles';
    private static vehiclesCache: VehicleRecord[] | null = null;
    private static vehiclesCacheTime = 0;
    private static vehiclesInFlight: Promise<VehicleRecord[]> | null = null;
    private static readonly CACHE_TTL = 30_000;

    static invalidateCache() {
        VehicleService.vehiclesCache = null;
        VehicleService.vehiclesCacheTime = 0;
        VehicleService.vehiclesInFlight = null;
    }

    static normalizePlate(plate: string | null | undefined): string {
        if (!plate) return '';
        return String(plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
    }

    /**
     * Fetch all vehicles from weighbridge_vehicles (falls back to IndexedDB/settings if table not ready)
     */
    static async getVehicles(forceRefresh = false): Promise<VehicleRecord[]> {
        const isTest = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
        if (!isTest && !forceRefresh && VehicleService.vehiclesCache && (Date.now() - VehicleService.vehiclesCacheTime < VehicleService.CACHE_TTL)) {
            return VehicleService.vehiclesCache;
        }
        if (!isTest && !forceRefresh && VehicleService.vehiclesInFlight) {
            return VehicleService.vehiclesInFlight;
        }

        const fetchPromise = (async (): Promise<VehicleRecord[]> => {
            try {
                // 1. Query dedicated table
                const { data, error } = await supabase
                    .from(VehicleService.TABLE_NAME)
                    .select('*')
                    .order('plate_number', { ascending: true });

                if (!error && data && data.length > 0) {
                    const hasAnyCarrierInDb = data.some((row: any) => Boolean(row.carrier_name));
                    let fallbackCarrierMap: Map<string, string> | null = null;
                    if (!hasAnyCarrierInDb) {
                        try {
                            const localCached = await dbContext.get<VehicleRecord[]>(VehicleService.INDEXED_KEY);
                            if (Array.isArray(localCached) && localCached.length > 0) {
                                fallbackCarrierMap = new Map();
                                for (const item of localCached) {
                                    if (item.carrierName) {
                                        fallbackCarrierMap.set(VehicleService.normalizePlate(item.plateNumber), item.carrierName);
                                    }
                                }
                            }
                        } catch {
                            // ignore
                        }
                    }

                    const list: VehicleRecord[] = data.map((row: any) => {
                        const plate = row.plate_number || '';
                        const norm = VehicleService.normalizePlate(plate);
                        return {
                            id: row.id,
                            plateNumber: plate,
                            moocNumber: row.mooc_number || '',
                            carrierName: row.carrier_name || fallbackCarrierMap?.get(norm) || '',
                            notes: row.notes || '',
                            created_at: row.created_at,
                            updated_at: row.updated_at
                        };
                    });

                    if (!isTest) {
                        VehicleService.vehiclesCache = list;
                        VehicleService.vehiclesCacheTime = Date.now();
                    }

                    // Cache to IndexedDB
                    try {
                        await dbContext.set(VehicleService.INDEXED_KEY, list);
                    } catch (e) {
                        console.warn('[VehicleService] Failed to cache vehicles to IndexedDB:', e);
                    }

                    return list;
                }

                if (error) {
                    console.warn('[VehicleService] Query failed, using local cache:', error.message);
                }
            } catch (e) {
                console.warn('[VehicleService] Error fetching vehicles from remote:', e);
            }

            // 2. Fallback to IndexedDB
            try {
                const cached = await dbContext.get<VehicleRecord[]>(VehicleService.INDEXED_KEY);
                if (cached && Array.isArray(cached) && cached.length > 0) {
                    if (!isTest) {
                        VehicleService.vehiclesCache = cached;
                        VehicleService.vehiclesCacheTime = Date.now();
                    }
                    return cached;
                }
            } catch (_) {}

            // 3. Fallback to content.settings (cached)
            try {
                const settings = await SettingsService.getSettings();
                const remote = settings?.allocator_vehicles;
                if (Array.isArray(remote)) {
                    if (!isTest) {
                        VehicleService.vehiclesCache = remote;
                        VehicleService.vehiclesCacheTime = Date.now();
                    }
                    return remote;
                }
            } catch (_) {}

            return [];
        })();

        if (!isTest && !forceRefresh) {
            VehicleService.vehiclesInFlight = fetchPromise.finally(() => {
                VehicleService.vehiclesInFlight = null;
            });
            return VehicleService.vehiclesInFlight;
        }
        return fetchPromise;
    }

    /**
     * Add a single vehicle
     */
    static async addVehicle(vehicle: { plateNumber: string; moocNumber: string; carrierName?: string; notes?: string }): Promise<VehicleRecord | null> {
        const plate = vehicle.plateNumber.trim().toUpperCase();
        const mooc = vehicle.moocNumber.trim().toUpperCase();
        const carrier = (vehicle.carrierName || '').trim();

        try {
            let { data, error } = await supabase
                .from(VehicleService.TABLE_NAME)
                .insert([{
                    plate_number: plate,
                    mooc_number: mooc,
                    carrier_name: carrier,
                    notes: vehicle.notes || ''
                }])
                .select()
                .single();

            if (error) {
                // Retry without carrier_name if table column pending
                const retry = await supabase
                    .from(VehicleService.TABLE_NAME)
                    .insert([{
                        plate_number: plate,
                        mooc_number: mooc,
                        notes: vehicle.notes || ''
                    }])
                    .select()
                    .single();
                data = retry.data;
                error = retry.error;
            }

            if (!error && data) {
                VehicleService.invalidateCache();
                const record: VehicleRecord = {
                    id: data.id,
                    plateNumber: data.plate_number,
                    moocNumber: data.mooc_number,
                    carrierName: data.carrier_name || carrier,
                    notes: data.notes,
                    created_at: data.created_at,
                    updated_at: data.updated_at
                };
                return record;
            }
        } catch (e) {
            console.error('[VehicleService] Error adding vehicle:', e);
        }
        return null;
    }

    /**
     * Update an existing vehicle by plate number
     */
    static async updateVehicle(oldPlate: string, vehicle: { plateNumber: string; moocNumber: string; carrierName?: string; notes?: string }): Promise<boolean> {
        const newPlate = vehicle.plateNumber.trim().toUpperCase();
        const newMooc = vehicle.moocNumber.trim().toUpperCase();
        const carrier = (vehicle.carrierName || '').trim();

        try {
            let { error } = await supabase
                .from(VehicleService.TABLE_NAME)
                .update({
                    plate_number: newPlate,
                    mooc_number: newMooc,
                    carrier_name: carrier,
                    notes: vehicle.notes || '',
                    updated_at: new Date().toISOString()
                })
                .eq('plate_number', oldPlate.trim().toUpperCase());

            if (error) {
                // Retry without carrier_name
                const retry = await supabase
                    .from(VehicleService.TABLE_NAME)
                    .update({
                        plate_number: newPlate,
                        mooc_number: newMooc,
                        notes: vehicle.notes || '',
                        updated_at: new Date().toISOString()
                    })
                    .eq('plate_number', oldPlate.trim().toUpperCase());
                error = retry.error;
            }

            if (!error) {
                VehicleService.invalidateCache();
            }
            return !error;
        } catch (e) {
            console.error('[VehicleService] Error updating vehicle:', e);
            return false;
        }
    }

    /**
     * Delete a vehicle by plate number
     */
    static async deleteVehicle(plateNumber: string): Promise<boolean> {
        try {
            const { error } = await supabase
                .from(VehicleService.TABLE_NAME)
                .delete()
                .eq('plate_number', plateNumber.trim().toUpperCase());

            if (!error) {
                VehicleService.invalidateCache();
            }
            return !error;
        } catch (e) {
            console.error('[VehicleService] Error deleting vehicle:', e);
            return false;
        }
    }

    /**
     * Clear all vehicles
     */
    static async clearAllVehicles(): Promise<boolean> {
        try {
            const { error } = await supabase
                .from(VehicleService.TABLE_NAME)
                .delete()
                .neq('id', 0);

            VehicleService.invalidateCache();
            await dbContext.set(VehicleService.INDEXED_KEY, []);
            return !error;
        } catch (e) {
            console.error('[VehicleService] Error clearing vehicles:', e);
            return false;
        }
    }

    /**
     * Bulk upsert vehicles (for Excel import or initial migration)
     */
    static async bulkUpsertVehicles(
        vehicles: { plateNumber: string; moocNumber: string; carrierName?: string; notes?: string }[]
    ): Promise<{ count: number; error: any; carrierColumnMissing?: boolean }> {
        if (!vehicles || vehicles.length === 0) return { count: 0, error: null };

        // Deduplicate vehicles by normalized plate number
        const map = new Map<string, { plate_number: string; mooc_number: string; carrier_name: string; notes: string }>();
        for (const v of vehicles) {
            const norm = VehicleService.normalizePlate(v.plateNumber);
            if (!norm || norm === 'SOXE' || norm === 'BIENSOXE') continue; // Skip empty or header rows
            map.set(norm, {
                plate_number: v.plateNumber.trim().toUpperCase(),
                mooc_number: v.moocNumber ? v.moocNumber.trim().toUpperCase() : '',
                carrier_name: (v.carrierName || '').trim(),
                notes: v.notes || ''
            });
        }

        const rows = Array.from(map.values());
        if (rows.length === 0) return { count: 0, error: null };

        try {
            let carrierColumnMissing = false;
            let { error } = await supabase
                .from(VehicleService.TABLE_NAME)
                .upsert(rows, { onConflict: 'plate_number' });

            // Retry without carrier_name if DB hasn't run 20261111_add_carrier_name_to_weighbridge_vehicles.sql yet
            if (error && (error.code === 'PGRST204' || String(error.message || '').includes('carrier_name'))) {
                carrierColumnMissing = true;
                const rowsWithoutCarrier = rows.map(({ carrier_name: _ignored, ...rest }) => rest);
                const retry = await supabase
                    .from(VehicleService.TABLE_NAME)
                    .upsert(rowsWithoutCarrier, { onConflict: 'plate_number' });
                error = retry.error;
            }

            if (!error) {
                VehicleService.invalidateCache();
                const all = await VehicleService.getVehicles(true);
                await dbContext.set(VehicleService.INDEXED_KEY, all);
                return { count: rows.length, error: null, carrierColumnMissing };
            }
            return { count: 0, error, carrierColumnMissing };
        } catch (e) {
            return { count: 0, error: e };
        }
    }
}
