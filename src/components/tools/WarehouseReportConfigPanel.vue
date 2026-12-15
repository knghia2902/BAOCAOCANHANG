<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useToast } from '@/composables/useToast';
import { WarehouseInventoryService } from '@/services/excel/WarehouseInventoryService';
import type {
    ReportCustomerKey,
    ReportSheetKey,
    ReportColumnItem,
    ReportColumnMeta,
    CustomerReportTemplateConfig
} from '@/types/excel';

const props = defineProps<{
    customerKey: ReportCustomerKey;
    customerLabel: string;
    updatedBy?: string;
}>();

const emit = defineEmits<{
    (e: 'saved', config: CustomerReportTemplateConfig): void;
    (e: 'close'): void;
}>();

const { addToast } = useToast();

const SHEET_TABS: { key: ReportSheetKey; label: string; icon: string }[] = [
    { key: 'import', label: 'Nhập kho', icon: 'south_west' },
    { key: 'export', label: 'Xuất kho', icon: 'north_east' },
    { key: 'direct', label: 'Đi thẳng', icon: 'bolt' },
    { key: 'portDust', label: 'Bụi cảng', icon: 'filter_drama' },
    { key: 'final', label: 'Tổng hợp FINAL', icon: 'table_chart' }
];

const activeSubTab = ref<ReportSheetKey>('import');
const loading = ref(false);
const saving = ref(false);
const resetting = ref(false);

const draftSheets = ref<Record<ReportSheetKey, ReportColumnItem[]>>({
    import: [],
    export: [],
    direct: [],
    portDust: [],
    final: []
});

const savedSnapshot = ref('');
const lastUpdatedAt = ref<string | undefined>(undefined);
const lastUpdatedBy = ref<string | undefined>(undefined);

const draggingIndex = ref<number | null>(null);
const dragOverIndex = ref<number | null>(null);

function normalizeSheetItems(
    customerKey: ReportCustomerKey,
    sheetKey: ReportSheetKey,
    savedItems?: ReportColumnItem[]
): ReportColumnItem[] {
    const defaults = WarehouseInventoryService.getDefaultReportColumnsMeta(customerKey, sheetKey);
    if (!savedItems || savedItems.length === 0) {
        return defaults.map(d => ({ key: d.key, enabled: true }));
    }

    const defaultKeySet = new Set(defaults.map(d => d.key));
    const seen = new Set<string>();
    const result: ReportColumnItem[] = [];

    for (const item of savedItems) {
        if (!item?.key || !defaultKeySet.has(item.key) || seen.has(item.key)) continue;
        seen.add(item.key);
        result.push({
            key: item.key,
            enabled: item.enabled !== false,
            ...(item.label ? { label: item.label } : {})
        });
    }

    for (const def of defaults) {
        if (!seen.has(def.key)) {
            result.push({ key: def.key, enabled: true });
        }
    }

    return result;
}

function buildNormalizedSheets(
    customerKey: ReportCustomerKey,
    sheets?: Partial<Record<ReportSheetKey, ReportColumnItem[]>>
): Record<ReportSheetKey, ReportColumnItem[]> {
    return {
        import: normalizeSheetItems(customerKey, 'import', sheets?.import),
        export: normalizeSheetItems(customerKey, 'export', sheets?.export),
        direct: normalizeSheetItems(customerKey, 'direct', sheets?.direct),
        portDust: normalizeSheetItems(customerKey, 'portDust', sheets?.portDust),
        final: normalizeSheetItems(customerKey, 'final', sheets?.final)
    };
}

async function loadConfig(forceRefresh = false) {
    loading.value = true;
    try {
        const config = await WarehouseInventoryService.getCustomerReportTemplate(props.customerKey, forceRefresh);
        draftSheets.value = buildNormalizedSheets(props.customerKey, config?.sheets);
        savedSnapshot.value = JSON.stringify(draftSheets.value);
        lastUpdatedAt.value = config?.updatedAt;
        lastUpdatedBy.value = config?.updatedBy;
    } catch (err: any) {
        console.error('Lỗi tải cấu hình cột báo cáo:', err);
        const fallback = WarehouseInventoryService.getDefaultReportTemplate(props.customerKey);
        draftSheets.value = buildNormalizedSheets(props.customerKey, fallback?.sheets);
        savedSnapshot.value = JSON.stringify(draftSheets.value);
        addToast('Không tải được cấu hình đã lưu, đang hiển thị cấu hình mặc định.', 'error');
    } finally {
        loading.value = false;
    }
}

watch(
    () => props.customerKey,
    () => {
        draggingIndex.value = null;
        dragOverIndex.value = null;
        void loadConfig(false);
    },
    { immediate: true }
);

const currentMetaMap = computed<Record<string, ReportColumnMeta>>(() => {
    const metas = WarehouseInventoryService.getDefaultReportColumnsMeta(props.customerKey, activeSubTab.value);
    const map: Record<string, ReportColumnMeta> = {};
    for (const m of metas) {
        map[m.key] = m;
    }
    return map;
});

const currentColumns = computed<ReportColumnItem[]>(() => draftSheets.value[activeSubTab.value] || []);
const totalCount = computed(() => currentColumns.value.length);
const enabledCount = computed(() => currentColumns.value.filter(c => c.enabled).length);
const allEnabled = computed(() => totalCount.value > 0 && enabledCount.value === totalCount.value);
const hasUnsavedChanges = computed(() => savedSnapshot.value !== '' && JSON.stringify(draftSheets.value) !== savedSnapshot.value);

function formatUpdatedAt(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getSheetEnabledCount(sheetKey: ReportSheetKey): number {
    return (draftSheets.value[sheetKey] || []).filter(c => c.enabled).length;
}

function getSheetTotalCount(sheetKey: ReportSheetKey): number {
    return (draftSheets.value[sheetKey] || []).length;
}

function toggleColumn(index: number) {
    const list = draftSheets.value[activeSubTab.value];
    const item = list[index];
    if (!item) return;

    if (item.enabled && enabledCount.value <= 1) {
        addToast('Mỗi sheet báo cáo phải giữ ít nhất 1 cột hiển thị!', 'error');
        return;
    }

    item.enabled = !item.enabled;
}

function selectAllColumns() {
    const list = draftSheets.value[activeSubTab.value];
    for (const item of list) {
        item.enabled = true;
    }
}

function moveColumn(index: number, delta: -1 | 1) {
    const list = draftSheets.value[activeSubTab.value];
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    const moved = list.splice(index, 1)[0];
    if (!moved) return;
    list.splice(targetIndex, 0, moved);
}

function onDragStart(index: number, event: DragEvent) {
    draggingIndex.value = index;
    dragOverIndex.value = index;
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
    }
}

function onDragOver(index: number, event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
    }
    dragOverIndex.value = index;
}

function onDrop(targetIndex: number, event: DragEvent) {
    event.preventDefault();
    const fromIndex = draggingIndex.value;
    draggingIndex.value = null;
    dragOverIndex.value = null;

    if (fromIndex === null || fromIndex === targetIndex) return;
    const list = draftSheets.value[activeSubTab.value];
    if (fromIndex < 0 || fromIndex >= list.length || targetIndex < 0 || targetIndex >= list.length) return;
    const moved = list.splice(fromIndex, 1)[0];
    if (!moved) return;
    list.splice(targetIndex, 0, moved);
}

function onDragEnd() {
    draggingIndex.value = null;
    dragOverIndex.value = null;
}

async function handleSave() {
    for (const tab of SHEET_TABS) {
        const list = draftSheets.value[tab.key] || [];
        if (list.filter(c => c.enabled).length === 0) {
            activeSubTab.value = tab.key;
            addToast(`Sheet "${tab.label}" phải có ít nhất 1 cột được chọn!`, 'error');
            return;
        }
    }

    saving.value = true;
    try {
        const nowIso = new Date().toISOString();
        const actor = props.updatedBy || 'Admin';
        const payload: CustomerReportTemplateConfig = {
            customerKey: props.customerKey,
            sheets: {
                import: draftSheets.value.import.map(c => ({ key: c.key, enabled: c.enabled, ...(c.label ? { label: c.label } : {}) })),
                export: draftSheets.value.export.map(c => ({ key: c.key, enabled: c.enabled, ...(c.label ? { label: c.label } : {}) })),
                direct: draftSheets.value.direct.map(c => ({ key: c.key, enabled: c.enabled, ...(c.label ? { label: c.label } : {}) })),
                portDust: draftSheets.value.portDust.map(c => ({ key: c.key, enabled: c.enabled, ...(c.label ? { label: c.label } : {}) })),
                final: draftSheets.value.final.map(c => ({ key: c.key, enabled: c.enabled, ...(c.label ? { label: c.label } : {}) }))
            },
            updatedAt: nowIso,
            updatedBy: actor
        };

        const ok = await WarehouseInventoryService.saveReportTemplate(props.customerKey, payload);
        if (!ok) {
            addToast('Không thể lưu cấu hình báo cáo. Vui lòng thử lại!', 'error');
            return;
        }

        savedSnapshot.value = JSON.stringify(draftSheets.value);
        lastUpdatedAt.value = nowIso;
        lastUpdatedBy.value = actor;
        emit('saved', payload);
        addToast(`Đã lưu cấu hình file báo cáo cho "${props.customerLabel}"!`, 'success');
    } catch (err: any) {
        console.error('Lỗi lưu cấu hình cột báo cáo:', err);
        addToast('Lỗi lưu cấu hình báo cáo: ' + (err?.message || err), 'error');
    } finally {
        saving.value = false;
    }
}

async function handleResetDefault() {
    if (
        !window.confirm(
            `Khôi phục toàn bộ cột báo cáo của "${props.customerLabel}" về cấu hình mặc định ban đầu?`
        )
    ) {
        return;
    }

    resetting.value = true;
    try {
        const ok = await WarehouseInventoryService.resetReportTemplate(props.customerKey);
        if (!ok) {
            addToast('Không thể khôi phục mặc định. Vui lòng thử lại!', 'error');
            return;
        }

        const defaultCfg = WarehouseInventoryService.getDefaultReportTemplate(props.customerKey);
        draftSheets.value = buildNormalizedSheets(props.customerKey, defaultCfg?.sheets);
        savedSnapshot.value = JSON.stringify(draftSheets.value);
        lastUpdatedAt.value = undefined;
        lastUpdatedBy.value = undefined;
        emit('saved', defaultCfg);
        addToast(`Đã khôi phục cấu hình mặc định cho "${props.customerLabel}"!`, 'success');
    } catch (err: any) {
        console.error('Lỗi khôi phục cấu hình mặc định:', err);
        addToast('Lỗi khôi phục mặc định: ' + (err?.message || err), 'error');
    } finally {
        resetting.value = false;
    }
}
</script>

<template>
    <div class="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
        <!-- Header Banner -->
        <div class="flex flex-wrap items-center justify-between gap-2 px-1 shrink-0">
            <div class="flex items-center gap-2.5 min-w-0">
                <div class="size-8 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-base">tune</span>
                </div>
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <h3 class="text-sm font-display font-black text-[#1e293b]">
                            Tùy chỉnh file báo cáo
                        </h3>
                        <span class="px-2.5 py-0.5 rounded-xl bg-primary/10 text-primary text-xs font-bold truncate max-w-[220px]">
                            {{ customerLabel }}
                        </span>
                        <span
                            v-if="hasUnsavedChanges"
                            class="px-2 py-0.5 rounded-xl bg-rose-50 text-rose-600 border border-rose-200 text-xs font-bold"
                        >
                            Chưa lưu thay đổi
                        </span>
                        <span
                            v-else-if="lastUpdatedAt"
                            class="px-2 py-0.5 rounded-xl bg-teal-50 text-teal-600 border border-teal-200 text-xs font-bold"
                            :title="`Cập nhật lúc ${formatUpdatedAt(lastUpdatedAt)}${lastUpdatedBy ? ' bởi ' + lastUpdatedBy : ''}`"
                        >
                            Đã lưu · {{ formatUpdatedAt(lastUpdatedAt) }}
                        </span>
                    </div>
                    <p class="text-xs font-semibold text-slate-500 mt-0.5">
                        Chọn các tiêu chí cần xuất Excel và kéo thả hoặc bấm mũi tên để sắp xếp thứ tự cột theo từng sheet.
                    </p>
                </div>
            </div>

            <button
                type="button"
                @click="emit('close')"
                class="h-7 px-3 bg-[#f1f5f9] hover:bg-slate-200 text-slate-600 hover:text-[#1e293b] border border-slate-200 text-xs font-bold rounded-[8px] transition-all active:scale-[0.98] flex items-center gap-1.5 cursor-pointer shrink-0"
                title="Quay lại bảng dữ liệu tồn kho"
            >
                <span class="material-symbols-outlined text-sm">arrow_back</span>
                <span>Quay lại bảng</span>
            </button>
        </div>

        <!-- Sub-tabs + Toolbar Controls (DESIGN.md Section 6) -->
        <div class="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <!-- 5 Sheet Sub-tabs -->
            <div class="flex bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 shrink-0 h-8 items-center gap-1 overflow-x-auto scrollbar-none">
                <button
                    v-for="tab in SHEET_TABS"
                    :key="tab.key"
                    type="button"
                    @click="activeSubTab = tab.key"
                    :class="[
                        'px-3 py-1 rounded-lg text-xs font-display font-bold transition-all cursor-pointer flex items-center gap-1.5 h-6.5 shrink-0',
                        activeSubTab === tab.key
                            ? 'bg-primary text-white shadow-soft'
                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/50'
                    ]"
                >
                    <span class="material-symbols-outlined text-sm">{{ tab.icon }}</span>
                    <span>{{ tab.label }}</span>
                    <span
                        :class="[
                            'px-1.5 py-0.2 rounded-full text-xs font-bold leading-tight',
                            activeSubTab === tab.key
                                ? 'bg-white/20 text-white'
                                : 'bg-white text-slate-500 border border-slate-200'
                        ]"
                    >
                        {{ getSheetEnabledCount(tab.key) }}/{{ getSheetTotalCount(tab.key) }}
                    </span>
                </button>
            </div>

            <!-- Right Toolbar Actions -->
            <div class="flex flex-wrap items-center gap-1.5">
                <div class="h-7 px-2.5 bg-slate-50 border border-slate-200 text-slate-600 rounded-[8px] text-xs font-bold flex items-center shrink-0">
                    Đã chọn {{ enabledCount }}/{{ totalCount }} tiêu chí
                </div>

                <button
                    type="button"
                    :disabled="loading || allEnabled"
                    @click="selectAllColumns"
                    class="h-7 px-3 bg-primary/10 text-primary border border-primary/20 text-xs font-bold rounded-[8px] hover:bg-primary/20 active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Chọn toàn bộ cột trong sheet hiện tại"
                >
                    <span class="material-symbols-outlined text-sm">select_all</span>
                    <span>Chọn tất cả</span>
                </button>

                <button
                    type="button"
                    :disabled="loading || resetting || saving"
                    @click="handleResetDefault"
                    class="h-7 px-3 bg-red-50 text-red-600 border border-red-200 text-xs font-bold rounded-[8px] hover:bg-red-100 active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Khôi phục danh sách cột mặc định của hệ thống"
                >
                    <span class="material-symbols-outlined text-sm">restart_alt</span>
                    <span>{{ resetting ? 'Đang khôi phục...' : 'Khôi phục mặc định' }}</span>
                </button>

                <button
                    type="button"
                    :disabled="loading || saving || resetting"
                    @click="handleSave"
                    class="h-7 px-3 bg-teal-600 text-white border border-teal-600 text-xs font-bold rounded-[8px] hover:bg-teal-700 active:scale-[0.98] transition-all flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Lưu cấu hình tùy chỉnh cho khách hàng này"
                >
                    <span class="material-symbols-outlined text-sm">{{ saving ? 'sync' : 'save' }}</span>
                    <span>{{ saving ? 'Đang lưu...' : 'Lưu cấu hình' }}</span>
                </button>
            </div>
        </div>

        <!-- Column Checklist + Drag-and-Drop List -->
        <div class="flex-1 min-h-0 overflow-y-auto scrollbar-none rounded-[24px] border border-primary/5 bg-[#f0f4f8]/60 p-2.5 flex flex-col gap-1.5">
            <div
                v-if="loading"
                class="flex-1 flex flex-col items-center justify-center gap-2 py-12 text-slate-500 text-xs font-bold"
            >
                <span class="material-symbols-outlined text-2xl text-primary animate-spin">sync</span>
                <span>Đang tải cấu hình cột báo cáo...</span>
            </div>

            <template v-else>
                <div
                    v-for="(item, idx) in currentColumns"
                    :key="item.key"
                    draggable="true"
                    @dragstart="onDragStart(idx, $event)"
                    @dragover="onDragOver(idx, $event)"
                    @drop="onDrop(idx, $event)"
                    @dragend="onDragEnd"
                    :class="[
                        'rounded-2xl border px-3 py-2 flex items-center justify-between gap-3 transition-all select-none',
                        dragOverIndex === idx && draggingIndex !== null && draggingIndex !== idx
                            ? 'ring-2 ring-primary border-primary bg-primary/5'
                            : item.enabled
                                ? 'bg-white border-slate-200/80 hover:bg-[#e2ecfc]/40'
                                : 'bg-slate-50/80 border-slate-200/50 opacity-65 hover:opacity-90'
                    ]"
                >
                    <!-- Left: Drag Handle + Index + Checkbox + Column Metadata -->
                    <div class="flex items-center gap-2.5 min-w-0 flex-1">
                        <span
                            class="material-symbols-outlined text-base text-slate-400 hover:text-primary cursor-grab active:cursor-grabbing shrink-0"
                            title="Kéo thả để thay đổi thứ tự cột"
                        >
                            drag_indicator
                        </span>

                        <span class="w-6 text-center text-xs font-mono font-bold text-slate-400 shrink-0">
                            {{ idx + 1 }}
                        </span>

                        <input
                            type="checkbox"
                            :checked="item.enabled"
                            @change="toggleColumn(idx)"
                            class="size-4 rounded border-slate-300 text-primary focus:ring-primary cursor-pointer shrink-0"
                        />

                        <div
                            class="min-w-0 flex-1 cursor-pointer"
                            @click="toggleColumn(idx)"
                        >
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span
                                    :class="[
                                        'text-sm font-bold truncate',
                                        item.enabled ? 'text-[#1e293b]' : 'text-slate-500 line-through'
                                    ]"
                                >
                                    {{ currentMetaMap[item.key]?.uiLabel || item.key }}
                                </span>

                                <span
                                    v-if="currentMetaMap[item.key]?.requiredForFormula"
                                    class="px-2 py-0.5 rounded-xl bg-primary/10 text-primary text-xs font-bold shrink-0"
                                    title="Cột tham gia công thức Excel (SUMIFS / chênh lệch). Nếu ẩn, hệ thống tự chuyển sang giá trị tĩnh an toàn."
                                >
                                    Công thức
                                </span>
                            </div>

                            <div class="text-xs font-semibold text-slate-500 truncate">
                                Tiêu đề Excel: {{ (currentMetaMap[item.key]?.excelHeader || item.key).replace(/\n/g, ' / ') }}
                            </div>
                        </div>
                    </div>

                    <!-- Right: Circular Up / Down Reorder Buttons (DESIGN.md Section 4) -->
                    <div class="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            :disabled="idx === 0"
                            @click="moveColumn(idx, -1)"
                            class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                            title="Đưa cột lên trước"
                        >
                            <span class="material-symbols-outlined text-base">arrow_upward</span>
                        </button>
                        <button
                            type="button"
                            :disabled="idx === currentColumns.length - 1"
                            @click="moveColumn(idx, 1)"
                            class="size-8 rounded-full bg-primary/5 hover:bg-primary/10 text-primary flex items-center justify-center transition-all active:scale-95 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                            title="Đưa cột xuống sau"
                        >
                            <span class="material-symbols-outlined text-base">arrow_downward</span>
                        </button>
                    </div>
                </div>
            </template>
        </div>
    </div>
</template>
