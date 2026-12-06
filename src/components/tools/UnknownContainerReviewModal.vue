<script setup lang="ts">
import { ref, watch } from 'vue';
import type { UnknownContainerReviewItem } from '@/services/excel/EastwoodContainerService';
import { formatIsoToDmy } from '@/services/excel/WarehouseInventoryService';

const props = defineProps<{
    show: boolean;
    items: UnknownContainerReviewItem[];
}>();

const emit = defineEmits<{
    (e: 'confirm', editedMap: Record<number, string>): void;
    (e: 'cancel'): void;
}>();

const localEdits = ref<Record<number, string>>({});

watch(
    () => [props.show, props.items],
    () => {
        if (props.show) {
            const map: Record<number, string> = {};
            for (const item of props.items) {
                map[item.eventIndex] = item.editedContainerNo || item.originalContainerNo;
            }
            localEdits.value = map;
        }
    },
    { immediate: true, deep: true }
);

function applySuggestion(eventIndex: number, suggestedCont: string) {
    localEdits.value[eventIndex] = suggestedCont;
}

function getFlowLabel(flowType: string): string {
    if (flowType === 'HA_CONT') return 'Hạ Cont';
    if (flowType === 'LOAD_CONT') return 'Load Cont';
    return 'Trả rỗng';
}

function getFlowBadgeClass(flowType: string): string {
    if (flowType === 'HA_CONT') return 'bg-primary/10 text-primary';
    if (flowType === 'LOAD_CONT') return 'bg-amber-50 text-amber-700';
    return 'bg-teal-50 text-teal-700';
}

function isModified(item: UnknownContainerReviewItem): boolean {
    const cur = String(localEdits.value[item.eventIndex] || '').trim().toUpperCase();
    return Boolean(cur && cur !== item.originalContainerNo);
}

function handleConfirm() {
    const cleaned: Record<number, string> = {};
    for (const item of props.items) {
        const val = String(localEdits.value[item.eventIndex] || item.originalContainerNo)
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .trim();
        cleaned[item.eventIndex] = val || item.originalContainerNo;
    }
    emit('confirm', cleaned);
}
</script>

<template>
    <div
        v-if="show"
        class="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4 font-display text-[#1e293b]"
    >
        <div class="bg-white rounded-[2rem] p-6 w-full max-w-4xl max-h-[88vh] border border-primary/10 shadow-xl flex flex-col gap-4">
            <!-- Header -->
            <div class="flex items-start justify-between gap-3 shrink-0">
                <div class="flex items-start gap-3">
                    <div class="size-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-xl">warning</span>
                    </div>
                    <div>
                        <h3 class="text-xl font-display font-black text-[#1e293b]">
                            Phát hiện {{ items.length }} mã Container chưa có trên hệ thống
                        </h3>
                        <p class="text-xs font-semibold text-slate-500 mt-0.5">
                            Kiểm tra xem trạm cân có gõ nhầm số Container không — bấm gợi ý gần đúng để sửa ngay tại chỗ, hoặc giữ nguyên nếu là container mới của Eastwood.
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    @click="emit('cancel')"
                    class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all cursor-pointer shrink-0"
                    title="Đóng"
                >
                    <span class="material-symbols-outlined">close</span>
                </button>
            </div>

            <!-- Scrollable Review Table -->
            <div class="flex-1 min-h-0 overflow-auto scrollbar-none border border-slate-200/80 rounded-[24px]">
                <table class="w-full text-left border-collapse font-sans">
                    <thead class="bg-gray-50 sticky top-0 z-10 border-b border-slate-200">
                        <tr class="text-xs font-bold text-slate-600">
                            <th class="px-3 py-2.5 whitespace-nowrap">Số phiếu</th>
                            <th class="px-3 py-2.5 text-center whitespace-nowrap">Loại</th>
                            <th class="px-3 py-2.5 whitespace-nowrap">Ngày / Xe</th>
                            <th class="px-3 py-2.5 whitespace-nowrap">Số Container (Sửa trực tiếp)</th>
                            <th class="px-3 py-2.5">Gợi ý gần đúng trên bãi</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100 text-xs font-semibold text-[#1e293b]">
                        <tr v-for="item in items" :key="item.eventIndex" class="hover:bg-gray-50 transition-colors">
                            <td class="px-3 py-2.5 font-mono font-bold whitespace-nowrap">
                                {{ item.soPhieu || '-' }}
                            </td>
                            <td class="px-3 py-2.5 text-center whitespace-nowrap">
                                <span :class="['px-2.5 py-1 rounded-xl text-xs font-bold inline-block', getFlowBadgeClass(item.flowType)]">
                                    {{ getFlowLabel(item.flowType) }}
                                </span>
                            </td>
                            <td class="px-3 py-2.5 whitespace-nowrap">
                                <div class="font-bold">{{ formatIsoToDmy(item.actualDate) }}</div>
                                <div class="text-slate-400">{{ item.plateNumber || '-' }}</div>
                            </td>
                            <td class="px-3 py-2.5 whitespace-nowrap">
                                <div class="flex flex-col gap-1">
                                    <input
                                        v-model="localEdits[item.eventIndex]"
                                        type="text"
                                        class="w-40 px-3 py-1.5 rounded-2xl text-xs font-mono font-bold uppercase focus:outline-none focus:ring-2 focus:ring-primary/30 transition-all"
                                        :class="isModified(item) ? 'bg-teal-50 border border-teal-400 text-teal-800' : 'bg-[#f1f5f9] border border-amber-300 text-[#1e293b]'"
                                    />
                                    <span v-if="isModified(item)" class="text-xs font-bold text-teal-600">
                                        Đã sửa từ {{ item.originalContainerNo }}
                                    </span>
                                    <span v-else class="text-xs font-semibold text-amber-600">
                                        Chưa có trong danh sách
                                    </span>
                                </div>
                            </td>
                            <td class="px-3 py-2.5">
                                <div v-if="item.suggestions.length > 0" class="flex flex-wrap gap-1.5">
                                    <button
                                        v-for="sug in item.suggestions"
                                        :key="sug.containerNo"
                                        type="button"
                                        @click="applySuggestion(item.eventIndex, sug.containerNo)"
                                        :class="[
                                            'px-2.5 py-1 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center gap-1 active:scale-95',
                                            String(localEdits[item.eventIndex] || '').toUpperCase() === sug.containerNo
                                                ? 'bg-teal-600 text-white border-teal-600'
                                                : 'bg-white border-primary/20 text-primary hover:bg-primary/5'
                                        ]"
                                        :title="`Sai lệch ${sug.distance} ký tự — Trạng thái: ${sug.statusLabel}`"
                                    >
                                        <span class="font-mono">{{ sug.containerNo }}</span>
                                        <span class="opacity-75">({{ sug.statusLabel }})</span>
                                    </button>
                                </div>
                                <span v-else class="text-slate-400">
                                    Không có mã gần đúng (có thể là cont mới)
                                </span>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <!-- Footer Actions -->
            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 shrink-0">
                <span class="text-xs font-semibold text-slate-500">
                    Toàn bộ các chuyến (kể cả chuyến đã sửa mã cont) sẽ được lưu đủ, không bỏ sót xe nào.
                </span>
                <div class="flex items-center gap-2">
                    <button
                        type="button"
                        @click="emit('cancel')"
                        class="px-4 py-2 bg-white border border-primary/10 hover:border-primary text-primary font-bold rounded-2xl text-sm hover:bg-primary/5 active:scale-95 transition-all cursor-pointer"
                    >
                        Hủy nạp cont lạ
                    </button>
                    <button
                        type="button"
                        @click="handleConfirm"
                        class="px-5 py-2 bg-primary text-white font-bold rounded-full text-sm shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all cursor-pointer"
                    >
                        Xác nhận &amp; Lưu tất cả
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>
