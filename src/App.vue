<script setup lang="ts">
import { RouterView, useRouter, useRoute } from 'vue-router'
import { onMounted, ref, onUnmounted, watch } from 'vue';
import { ContentService } from './services/ContentService';
import { authStore, logout, updateStoreProfile, refreshRolePermissions, getRoleLabel, hasPermission } from './stores/auth';
import { authService } from './services/storage/AuthService';
import { StorageService } from './services/storage/StorageService';
import { DemoSandboxService } from './services/storage/DemoSandboxService';
import ToastNotification from './components/ui/ToastNotification.vue';

const router = useRouter();
const route = useRoute();
const showDropdown = ref(false);

const resetDemoData = () => {
    if (confirm('Bạn có chắc chắn muốn xóa dữ liệu đã test thử và khôi phục lại dữ liệu gốc không?')) {
        DemoSandboxService.reset();
        window.location.reload();
    }
};

const toggleDropdown = (e: Event) => {
    e.stopPropagation();
    showDropdown.value = !showDropdown.value;
};

const closeDropdown = () => {
    showDropdown.value = false;
};

const handleHeaderLogout = async () => {
    await logout();
    router.push('/login');
};

// Profile Edit Modal State
const showProfileModal = ref(false);
const profileForm = ref({
    displayName: '',
    avatar: ''
});
const uploadingAvatar = ref(false);

const openProfileModal = () => {
    profileForm.value = {
        displayName: authStore.displayName || '',
        avatar: authStore.avatar || ''
    };
    showProfileModal.value = true;
    closeDropdown();
};

const handleProfileAvatarUpload = async (e: Event) => {
    const target = e.target as HTMLInputElement;
    if (target.files && target.files[0]) {
        uploadingAvatar.value = true;
        const url = await StorageService.uploadImage(target.files[0], 'avatars');
        if (url) {
            profileForm.value.avatar = url;
        }
        uploadingAvatar.value = false;
    }
};

const handleSaveProfile = async () => {
    if (!profileForm.value.displayName.trim()) {
        return;
    }
    
    const success = await authService.updateProfile(
        authStore.user || '',
        profileForm.value.displayName.trim(),
        undefined,
        profileForm.value.avatar
    );
    
    if (success) {
        updateStoreProfile(profileForm.value.displayName.trim(), profileForm.value.avatar);
        showProfileModal.value = false;
    }
};

const updateZoom = () => {
    if (typeof window !== 'undefined') {
        const isToolPage = route.path.startsWith('/tools/') || route.path.startsWith('/workspace') || route.path === '/split';
        if (window.innerWidth >= 1024) {
            (document.documentElement.style as any).zoom = isToolPage ? 0.9 : 0.8;
        } else {
            (document.documentElement.style as any).zoom = '';
        }
    }
};

watch(() => route.path, updateZoom, { immediate: true });

watch(
    () => [authStore.user, authStore.isDemoMode] as const,
    async ([newUser, newDemo], [oldUser, oldDemo]) => {
        if (newUser !== oldUser || newDemo !== oldDemo) {
            await ContentService.loadAll();
        }
    }
);

onMounted(async () => {
    // Xác thực phiên làm việc chống can thiệp giả mạo vai trò qua localStorage (Client-Side Role Tampering)
    if (authStore.isAuthenticated && authStore.user && !authStore.isDemoMode) {
        try {
            const validatedUser = await authService.validateSession(authStore.user);
            if (!validatedUser) {
                console.warn('[Security] Phiên làm việc không hợp lệ hoặc đã bị vô hiệu hóa. Đang đăng xuất...');
                await logout();
                router.push('/login');
            } else {
                if (authStore.role !== validatedUser.role) {
                    console.warn('[Security] Phát hiện sai lệch vai trò! Đang đồng bộ vai trò thực từ server:', validatedUser.role);
                    authStore.role = validatedUser.role;
                    authStore.displayName = validatedUser.displayName || authStore.displayName;
                    try {
                        localStorage.setItem('auth_session', JSON.stringify(authStore));
                    } catch (_) {}
                }
                await refreshRolePermissions();
            }
        } catch (e) {
            console.warn('[Security] Lỗi kiểm tra phiên làm việc:', e);
        }
    }

    // Load all content from Supabase
    await ContentService.loadAll();
    window.addEventListener('click', closeDropdown);
    window.addEventListener('resize', updateZoom);
});

onUnmounted(() => {
    window.removeEventListener('click', closeDropdown);
    window.removeEventListener('resize', updateZoom);
});
</script>

<template>
  <div class="layout-container flex h-full grow flex-col min-h-screen">
    <!-- Demo Mode Top Alert Banner -->
    <div
      v-if="authStore.isDemoMode"
      class="bg-gradient-to-r from-primary via-teal-600 to-primary text-white text-xs font-bold py-2 px-4 text-center flex flex-wrap items-center justify-center gap-3 sticky top-0 z-[60] shadow-md no-print"
    >
      <div class="flex items-center gap-1.5 font-display font-black tracking-wide uppercase">
        <span class="material-symbols-outlined text-base animate-pulse">science</span>
        <span>Chế Độ Thử Nghiệm (Sandbox Mode)</span>
      </div>
      <span class="hidden md:inline text-white/95 font-medium">• Bạn có toàn quyền test full tính năng (Nạp file, Lưu sổ, Sửa/Xóa). Dữ liệu chỉ lưu tạm trên máy này, bảo vệ an toàn 100% cho dữ liệu gốc.</span>
      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          @click="resetDemoData"
          class="bg-white/20 hover:bg-white/30 text-white px-2.5 py-1 rounded-lg text-xs font-black transition-all flex items-center gap-1 cursor-pointer"
          title="Xóa dữ liệu đã test và khôi phục lại dữ liệu gốc ban đầu"
        >
          <span class="material-symbols-outlined text-xs">restart_alt</span>
          Đặt lại dữ liệu gốc
        </button>
        <button
          type="button"
          @click="handleHeaderLogout"
          class="bg-white text-primary hover:bg-white/90 px-2.5 py-1 rounded-lg text-xs font-black transition-all shadow-sm cursor-pointer"
        >
          Thoát Demo
        </button>
      </div>
    </div>

    <!-- Top global floating header (only if logged in) -->
    <header v-if="authStore.isAuthenticated" class="mx-auto mt-6 w-[95%] max-w-[1200px] flex items-center justify-between whitespace-nowrap backdrop-blur bg-white/80 px-8 py-4 rounded-full shadow-sm sticky top-6 z-50 border border-soft-pink no-print">
      <div class="flex items-center gap-3">
        <router-link to="/" class="size-10 bg-primary rounded-full flex items-center justify-center text-white glow-primary">
          <span class="material-symbols-outlined text-xl">magic_button</span>
        </router-link>
        <router-link to="/" class="text-xl font-display font-black tracking-tight text-primary hover:text-[#3b5e9c] transition-colors">Cảng Nguyên Ngọc</router-link>
      </div>
      
      <nav class="hidden md:flex items-center gap-8">
        <router-link to="/" class="flex items-center gap-2 text-sm font-bold text-[#1e293b]/80 hover:text-primary transition-colors" active-class="text-primary">
            <span class="material-symbols-outlined text-base">home</span>
            Home
        </router-link>
        <router-link to="/workspace" class="text-sm font-bold text-[#1e293b]/80 hover:text-primary transition-colors border-b-2 border-transparent hover:border-primary" active-class="text-primary border-primary">
            Workspace
        </router-link>
        <router-link
            v-if="authStore.role === 'admin' || hasPermission('payment_workflow')"
            to="/tools/payment-workflow"
            class="text-sm font-bold text-[#1e293b]/80 hover:text-primary transition-colors border-b-2 border-transparent hover:border-primary"
            active-class="text-primary border-primary"
        >
            Duyệt thanh toán
        </router-link>
        <router-link to="/documents" class="text-sm font-bold text-[#1e293b]/80 hover:text-primary transition-colors border-b-2 border-transparent hover:border-primary" active-class="text-primary border-primary">Docs</router-link>
        <router-link to="/about" class="text-sm font-bold text-[#1e293b]/80 hover:text-primary transition-colors border-b-2 border-transparent hover:border-primary" active-class="text-primary border-primary">About</router-link>
      </nav>

      <div class="flex items-center gap-3">
        <span class="text-xs font-bold text-[#1e293b]/60 hidden sm:inline">
            Chào, {{ authStore.displayName }}
        </span>
        
        <!-- Avatar Wrapper with Dropdown -->
        <div class="relative flex items-center">
          <div 
            @click="toggleDropdown($event)" 
            class="bg-center bg-no-repeat aspect-square bg-cover rounded-full size-11 border-2 border-pastel-pink cursor-pointer hover:border-primary hover:scale-105 active:scale-95 transition-all flex items-center justify-center overflow-hidden" 
            :style="{ backgroundImage: `url(${authStore.avatar || ('https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(authStore.displayName || 'User'))})` }"
            :title="`Tài khoản: ${authStore.displayName} (${getRoleLabel(authStore.role || '')})`"
          >
          </div>
 
          <!-- Dropdown Menu -->
          <Transition name="slide-up">
            <div 
              v-if="showDropdown" 
              @click.stop 
              class="absolute right-0 top-14 w-60 bg-white rounded-3xl shadow-xl border border-primary/10 py-3 z-50 overflow-hidden flex flex-col"
            >
              <!-- User Info Header inside Dropdown -->
              <div class="px-4 py-3 border-b border-primary/5 bg-[#f1f5f9]/50 flex items-center gap-3 mb-2">
                <div 
                  class="size-9 bg-center bg-no-repeat bg-cover rounded-full border border-primary/10 shrink-0"
                  :style="{ backgroundImage: `url(${authStore.avatar || ('https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(authStore.displayName || 'User'))})` }"
                ></div>
                <div class="truncate">
                  <p class="text-xs font-black text-primary truncate leading-tight">{{ authStore.displayName }}</p>
                  <p class="text-xs font-black uppercase text-gray-400 mt-0.5 tracking-wider">
                    {{ getRoleLabel(authStore.role || '') }}
                  </p>
                </div>
              </div>
 
              <!-- Mobile-only Navigation Links -->
              <div class="md:hidden flex flex-col border-b border-primary/5 pb-2 mb-2">
                <router-link 
                  to="/" 
                  @click="closeDropdown"
                  class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors"
                >
                  <span class="material-symbols-outlined text-base text-primary/60">home</span>
                  Home
                </router-link>
                <router-link 
                  to="/workspace" 
                  @click="closeDropdown"
                  class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors border-t border-primary/5"
                >
                  <span class="material-symbols-outlined text-base text-primary/60">account_tree</span>
                  Workspace
                </router-link>
                <router-link 
                  v-if="authStore.role === 'admin' || hasPermission('payment_workflow')"
                  to="/tools/payment-workflow" 
                  @click="closeDropdown"
                  class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors border-t border-primary/5"
                >
                  <span class="material-symbols-outlined text-base text-primary/60">payments</span>
                  Duyệt thanh toán
                </router-link>
                <router-link 
                  to="/documents" 
                  @click="closeDropdown"
                  class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors border-t border-primary/5"
                >
                  <span class="material-symbols-outlined text-base text-primary/60">menu_book</span>
                  Docs
                </router-link>
                <router-link 
                  to="/about" 
                  @click="closeDropdown"
                  class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors border-t border-primary/5"
                >
                  <span class="material-symbols-outlined text-base text-primary/60">info</span>
                  About
                </router-link>
              </div>
 
              <!-- Menu Options -->
              <button 
                @click="openProfileModal"
                class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors text-left"
              >
                <span class="material-symbols-outlined text-base text-primary/60">person</span>
                Chỉnh sửa hồ sơ
              </button>

              <router-link 
                to="/change-password" 
                @click="closeDropdown"
                class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors border-t border-primary/5"
              >
                <span class="material-symbols-outlined text-base text-primary/60">lock_reset</span>
                Đổi mật khẩu
              </router-link>
 
              <router-link 
                v-if="authStore.role === 'admin'"
                to="/admin" 
                @click="closeDropdown"
                class="px-4 py-2.5 hover:bg-primary/10 text-[#1e293b]/85 font-bold text-xs flex items-center gap-2 transition-colors border-t border-primary/5"
              >
                <span class="material-symbols-outlined text-base text-primary/60">settings_applications</span>
                Trang quản trị (Admin)
              </router-link>
 
              <div class="h-px bg-primary/5 my-1"></div>
 
              <!-- Logout option -->
              <button 
                @click="() => { handleHeaderLogout(); closeDropdown(); }"
                class="px-4 py-2.5 hover:bg-red-50 text-red-600 font-bold text-xs flex items-center gap-2 transition-colors text-left"
              >
                <span class="material-symbols-outlined text-base">logout</span>
                Đăng xuất tài khoản
              </button>
            </div>
          </Transition>
        </div>
      </div>
    </header>
 
    <!-- Main Workspace / View Content -->
    <div class="flex-1 flex flex-col min-h-0">
      <RouterView v-slot="{ Component }">
        <KeepAlive :max="10">
          <component
            :is="Component"
            :key="`${String(route.name || route.path)}-${authStore.user || 'guest'}-${authStore.isDemoMode ? 'demo' : 'prod'}`"
          />
        </KeepAlive>
      </RouterView>
    </div>

    <!-- Edit Profile Modal -->
    <div v-if="showProfileModal" class="fixed inset-0 bg-black/40 backdrop-blur-md z-[100] flex items-center justify-center p-6">
         <div class="bg-white w-full max-w-md rounded-[2rem] p-8 shadow-soft border border-primary/10 space-y-6 animate-scale-up relative">
            <header class="flex justify-between items-center">
                <div>
                    <h3 class="text-xl font-display font-black text-primary">Chỉnh Sửa Hồ Sơ</h3>
                    <p class="text-xs font-semibold text-slate-500">Cập nhật tên hiển thị và ảnh đại diện của bạn ✨</p>
                </div>
                <button @click="showProfileModal = false" class="size-10 bg-[#f1f5f9] rounded-full flex items-center justify-center text-gray-400 hover:text-red-400 hover:scale-105 active:scale-95 transition-all">
                     <span class="material-symbols-outlined">close</span>
                </button>
            </header>
            
            <div class="space-y-4">
                <div class="flex flex-col items-center gap-3">
                    <img :src="profileForm.avatar || ('https://api.dicebear.com/7.x/initials/svg?seed=' + encodeURIComponent(profileForm.displayName || 'User'))" class="size-24 rounded-full border-4 border-pastel-pink shadow-md object-cover" />
                    
                    <label class="px-4 py-2 bg-primary/5 hover:bg-primary/10 text-primary text-xs font-bold rounded-full cursor-pointer transition-colors">
                        Tải ảnh lên
                        <input type="file" accept="image/*" @change="handleProfileAvatarUpload" class="hidden" />
                    </label>
                    <span v-if="uploadingAvatar" class="text-xs font-bold text-primary animate-pulse">Đang tải lên...</span>
                </div>

                <div class="space-y-1">
                    <label class="text-xs font-bold text-slate-500 uppercase tracking-widest ml-1">Tên hiển thị</label>
                    <input v-model="profileForm.displayName" placeholder="Tên hiển thị" class="w-full bg-[#f1f5f9] text-[#1e293b] p-4 rounded-2xl text-sm font-bold border-none outline-none focus:ring-2 focus:ring-primary/20 shadow-sm" />
                </div>

                <button @click="handleSaveProfile" class="w-full py-3.5 bg-primary text-white font-bold rounded-full shadow-[0_4px_0_0_#6495ed] hover:translate-y-[2px] hover:shadow-[0_2px_0_0_#6495ed] active:translate-y-[4px] active:shadow-none transition-all text-sm">Lưu Thay Đổi ✨</button>
            </div>
         </div>
    </div>
 
    <ToastNotification />
  </div>
</template>

<style>
/* Dropdown animation */
.slide-up-enter-active,
.slide-up-leave-active {
  transition: all 0.2s ease-out;
}
.slide-up-enter-from {
  opacity: 0;
  transform: translateY(8px);
}
.slide-up-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
