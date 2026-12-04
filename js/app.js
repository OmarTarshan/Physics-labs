const SUPABASE_URL = 'https://jyowafphntzjnfavcrok.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Zj-rG6oCGAUZ5yNF8HnI8g_ITsUn2R1';

const COOLDOWN_KEY = 'physics_lab_guest_report_ts';
const GUEST_COOLDOWN_MS = 3 * 60 * 1000;

let appState = {
  labs: [],
  categories: [],
  profiles: [],
  equipment: [],
  maintenance_logs: [],
  consumables: []
};

let currentUser = null;
let supabaseClient = null;
let currentTab = 'dashboard';
let currentMaintFilter = 'all';
let activeProfileDeviceId = null;
let publicQrDeviceTag = null;
let compressedProofDataUrl = '';
let pendingCategoryImageDataUrl = '';
let pendingEqCatImageDataUrl = null;
let eqCatImageModified = false;
let donutChart = null;
let barChart = null;
let confirmCallback = null;

const DataService = {
  hasCloudConfig() {
    return Boolean(
      SUPABASE_URL &&
      SUPABASE_KEY &&
      !SUPABASE_KEY.includes('PUT_YOUR') &&
      SUPABASE_KEY.trim().length > 10
    );
  },

  isCloud() {
    return Boolean(supabaseClient);
  },

  initClient() {
    if (!this.hasCloudConfig()) {
      showToast('إعدادات الاتصال بقاعدة البيانات غير مكتملة', 'error');
      return false;
    }
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    return true;
  },

  async fetchPublicCatalog() {
    if (!supabaseClient) return;
    const [labsRes, catsRes, eqRes] = await Promise.all([
      supabaseClient.from('labs').select('*').order('id', { ascending: true }),
      supabaseClient.from('categories').select('*').order('id', { ascending: true }),
      supabaseClient.from('equipment').select('*').order('id', { ascending: true })
    ]);
    if (labsRes.error) throw labsRes.error;
    if (catsRes.error) throw catsRes.error;
    if (eqRes.error) throw eqRes.error;
    appState.labs = labsRes.data || [];
    appState.categories = catsRes.data || [];
    appState.equipment = eqRes.data || [];
  },

  async fetchRoleData() {
    if (!supabaseClient) return;
    await this.fetchPublicCatalog();

    if (isStaff()) {
      const [maintRes, consRes] = await Promise.all([
        supabaseClient.from('maintenance_logs').select('*').order('id', { ascending: true }),
        supabaseClient.from('consumables').select('*').order('id', { ascending: true })
      ]);
      if (maintRes.error) throw maintRes.error;
      if (consRes.error) throw consRes.error;
      appState.maintenance_logs = maintRes.data || [];
      appState.consumables = consRes.data || [];
    } else {
      appState.maintenance_logs = [];
      appState.consumables = [];
    }

    if (getRole() === 'admin') {
      const { data, error } = await supabaseClient.from('profiles').select('*').order('created_at', { ascending: true });
      if (error) throw error;
      appState.profiles = data || [];
    } else {
      appState.profiles = [];
    }
  },

  async fetchPublicDeviceHistory(equipmentId) {
    if (!supabaseClient) return [];
    const { data, error } = await supabaseClient.rpc('get_public_device_history', {
      p_equipment_id: Number(equipmentId)
    });
    if (error) {
      console.error('Public history fetch error:', error);
      return [];
    }
    return data || [];
  },

  async insert(table, payload) {
    if (!this.isCloud()) {
      showToast('غير متصل بقاعدة البيانات', 'error');
      throw new Error('No database connection');
    }
    const { data, error } = await supabaseClient.from(table).insert([payload]).select().single();
    if (error) { showToast('حدث خطأ أثناء الحفظ: ' + error.message, 'error'); throw error; }
    appState[table].push(data);
    return data;
  },

  async insertGuestReport(payload) {
    if (!this.isCloud()) {
      showToast('غير متصل بقاعدة البيانات', 'error');
      throw new Error('No database connection');
    }
    const { error } = await supabaseClient.from('maintenance_logs').insert([payload]);
    if (error) { showToast('حدث خطأ أثناء إرسال البلاغ: ' + error.message, 'error'); throw error; }
  },

  async update(table, id, patch) {
    if (!this.isCloud()) {
      showToast('غير متصل بقاعدة البيانات', 'error');
      throw new Error('No database connection');
    }
    const { data, error } = await supabaseClient.from(table).update(patch).eq('id', id).select().single();
    if (error) { showToast('حدث خطأ أثناء التحديث: ' + error.message, 'error'); throw error; }
    const idx = appState[table].findIndex(x => String(x.id) === String(id));
    if (idx !== -1) appState[table][idx] = data;
    return data;
  },

  async remove(table, id) {
    if (!this.isCloud()) {
      showToast('غير متصل بقاعدة البيانات', 'error');
      throw new Error('No database connection');
    }
    const { error } = await supabaseClient.from(table).delete().eq('id', id);
    if (error) { showToast('حدث خطأ أثناء الحذف: ' + error.message, 'error'); throw error; }
    appState[table] = appState[table].filter(x => String(x.id) !== String(id));
  }
};

const ROLE_META = {
  admin:      { label: 'مدير النظام', badgeClass: 'bg-indigo-100 text-[#1e3a8a]' },
  technician: { label: 'فني المعمل',  badgeClass: 'bg-teal-100 text-[#0d9488]' },
  student:    { label: 'طالب',        badgeClass: 'bg-slate-200 text-slate-700' }
};

function getRole() { return currentUser ? currentUser.role : null; }
function isStaff() { const r = getRole(); return r === 'admin' || r === 'technician'; }

function can(action) {
  const r = getRole();
  if (!r) return false;
  const matrix = {
    view_maintenance_tab: r === 'admin' || r === 'technician',
    manage_maintenance:   r === 'technician', // تغيير حالة البلاغات متاح لفني المعمل فقط
    view_consumables_tab: r === 'admin' || r === 'technician',
    edit_consumables:     r === 'admin' || r === 'technician',
    delete_consumables:   r === 'admin',
    add_edit_equipment:   r === 'admin' || r === 'technician',
    delete_equipment:     r === 'admin',
    print_qr:             r === 'admin' || r === 'technician',
    export_csv:           r === 'admin',
    view_taxonomy_tab:    r === 'admin' || r === 'technician',
    add_edit_taxonomy:    r === 'admin',
    delete_taxonomy:      r === 'admin',
    manage_users:         r === 'admin'
  };
  return Boolean(matrix[action]);
}

async function loadAuthenticatedProfile() {
  currentUser = null;
  if (!supabaseClient) return null;
  const { data: { session }, error: sessErr } = await supabaseClient.auth.getSession();
  if (sessErr || !session || !session.user) return null;

  const { data: profile, error: profErr } = await supabaseClient
    .from('profiles')
    .select('*')
    .eq('id', session.user.id)
    .single();

  if (profErr || !profile) {
    console.error('Profile lookup error:', profErr);
    return null;
  }
  currentUser = profile;
  return profile;
}

function showScreen(screenId) {
  ['auth-screen', 'public-qr-screen', 'app-shell'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (id === screenId) {
      el.classList.remove('hidden');
      if (id === 'auth-screen' || id === 'public-qr-screen') el.classList.add('flex');
    } else {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim().toLowerCase();
  const pass = document.getElementById('login-password').value;
  const errBox = document.getElementById('auth-error-box');
  const errText = document.getElementById('auth-error-text');
  const submitBtn = document.getElementById('auth-submit-btn');

  errBox.classList.add('hidden');
  submitBtn.disabled = true;

  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password: pass });
    if (error || !data.user) {
      errText.textContent = 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
      errBox.classList.remove('hidden');
      return;
    }

    const profile = await loadAuthenticatedProfile();
    if (!profile) {
      await supabaseClient.auth.signOut();
      errText.textContent = 'الحساب غير مكتمل في جدول الصلاحيات (profiles). راجع مدير النظام.';
      errBox.classList.remove('hidden');
      return;
    }

    await DataService.fetchRoleData();
    document.getElementById('login-password').value = '';
    enterAuthenticatedApp();
    showToast(`أهلاً بك، ${profile.full_name}`, 'success');
  } catch (err) {
    console.error('Login error:', err);
    errText.textContent = 'حدث خطأ أثناء الاتصال بالخادم، حاول مرة أخرى.';
    errBox.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
  }
}

async function handleLogout() {
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }
  currentUser = null;
  appState.maintenance_logs = [];
  appState.consumables = [];
  appState.profiles = [];
  closeAllModals();

  if (publicQrDeviceTag) {
    await renderPublicQrView(publicQrDeviceTag);
    showScreen('public-qr-screen');
  } else {
    document.getElementById('auth-back-qr-wrap').classList.add('hidden');
    showScreen('auth-screen');
  }
  showToast('تم تسجيل الخروج بنجاح', 'info');
}

function goToLoginFromQr() {
  closeAllModals();
  document.getElementById('auth-error-box').classList.add('hidden');
  document.getElementById('auth-back-qr-wrap').classList.toggle('hidden', !publicQrDeviceTag);
  showScreen('auth-screen');
}

async function returnToPublicQrScreen() {
  if (!publicQrDeviceTag) return;
  await renderPublicQrView(publicQrDeviceTag);
  showScreen('public-qr-screen');
}

function enterAuthenticatedApp() {
  showScreen('app-shell');
  applyRBACToUI();
  switchTab('dashboard');
  if (publicQrDeviceTag) {
    const dev = appState.equipment.find(e => e.asset_tag.toLowerCase() === publicQrDeviceTag.toLowerCase());
    if (dev) openDeviceProfile(dev.id);
  }
}

function applyRBACToUI() {
  if (!currentUser) return;
  const role = getRole();
  const meta = ROLE_META[role] || ROLE_META.student;

  document.getElementById('sidebar-user-name').textContent = currentUser.full_name;
  document.getElementById('sidebar-user-role').textContent = meta.label;
  document.getElementById('sidebar-user-avatar').textContent = currentUser.full_name.trim().charAt(0);
  document.getElementById('topbar-user-name').textContent = currentUser.full_name;

  const topBadge = document.getElementById('topbar-role-badge');
  topBadge.textContent = meta.label;
  topBadge.className = `text-[11px] font-bold px-2 py-0.5 rounded-md ${meta.badgeClass}`;

  document.getElementById('nav-maintenance').classList.toggle('hidden', !can('view_maintenance_tab'));
  document.getElementById('nav-consumables').classList.toggle('hidden', !can('view_consumables_tab'));
  document.getElementById('nav-taxonomy').classList.toggle('hidden', !can('view_taxonomy_tab'));
  document.getElementById('nav-users').classList.toggle('hidden', !can('manage_users'));
  document.getElementById('nav-management-divider').classList.toggle('hidden', !can('view_taxonomy_tab'));

  document.getElementById('btn-dash-add-device').classList.toggle('hidden', !can('add_edit_equipment'));
  document.getElementById('btn-dash-export-csv').classList.toggle('hidden', !can('export_csv'));
  document.getElementById('btn-dash-goto-maint').classList.toggle('hidden', !can('view_maintenance_tab'));
  document.getElementById('btn-dash-goto-cons').classList.toggle('hidden', !can('view_consumables_tab'));
  document.getElementById('dash-staff-alerts').classList.toggle('hidden', !isStaff());
  document.getElementById('maint-admin-notice').classList.toggle('hidden', role !== 'admin');
  document.getElementById('btn-eq-add').classList.toggle('hidden', !can('add_edit_equipment'));
  document.getElementById('btn-cons-add').classList.toggle('hidden', !can('edit_consumables'));
  document.getElementById('btn-lab-add').classList.toggle('hidden', !can('add_edit_taxonomy'));
  document.getElementById('btn-cat-add').classList.toggle('hidden', !can('add_edit_taxonomy'));
  document.getElementById('btn-profile-print').classList.toggle('hidden', !can('print_qr'));
}

async function renderPublicQrView(assetTag) {
  const container = document.getElementById('public-qr-card');
  const dev = appState.equipment.find(e => e.asset_tag.toLowerCase() === assetTag.trim().toLowerCase());

  if (!dev) {
    container.innerHTML = `
      <div class="p-7 text-center space-y-3">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center text-2xl"><i class="fa-solid fa-circle-question"></i></div>
        <h2 class="text-lg font-extrabold text-slate-900">الجهاز غير مسجل في النظام</h2>
        <p class="text-xs text-slate-500">لم يتم العثور على جهاز بالكود <span dir="ltr" class="font-mono font-bold text-slate-700">${escapeHtml(assetTag)}</span>.</p>
      </div>`;
    return;
  }

  const lab = getLabById(dev.lab_id);
  const catImg = getCategoryImage(dev.category_code);
  const recentHistory = await DataService.fetchPublicDeviceHistory(dev.id);
  const activeReport = recentHistory.find(l => l.status === 'pending_review' || l.status === 'open' || l.status === 'in_progress');

  container.innerHTML = `
    ${catImg ? `
      <div class="w-full bg-slate-50 border-b border-slate-100 p-4 flex items-center justify-center">
        <img src="${escapeHtml(catImg)}" alt="${escapeHtml(dev.name)}" class="h-40 sm:h-48 w-full object-contain rounded-xl" />
      </div>` : ''}

    <div class="p-4 sm:p-6 space-y-4 sm:space-y-5">
      <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 border-b border-slate-100 pb-4">
        <div class="min-w-0">
          <div class="flex items-center flex-wrap gap-2 mb-2">
            <span dir="ltr" class="inline-block font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-indigo-50 text-[#1e3a8a] border border-indigo-100">${escapeHtml(dev.asset_tag)}</span>
            <div class="sm:hidden">${statusBadge(dev.status)}</div>
          </div>
          <h2 class="text-base sm:text-xl font-extrabold text-slate-900 leading-snug break-words">${escapeHtml(dev.name)}</h2>
        </div>
        <div class="hidden sm:block shrink-0">${statusBadge(dev.status)}</div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3 text-xs">
        <div class="p-3 rounded-2xl bg-slate-50 border border-slate-200/70">
          <p class="text-slate-400 font-semibold">المعمل والموقع</p>
          <p class="font-extrabold text-slate-800 mt-1 break-words">${escapeHtml(lab.name)}</p>
          <p class="text-slate-500 mt-0.5 break-words">${escapeHtml(lab.location)}</p>
        </div>
        <div class="p-3 rounded-2xl bg-slate-50 border border-slate-200/70">
          <p class="text-slate-400 font-semibold">التصنيف وآخر معايرة</p>
          <p class="font-extrabold text-slate-800 mt-1 break-words">${escapeHtml(getCategoryName(dev.category_code))}</p>
          <p class="text-slate-500 mt-0.5">آخر معايرة: ${escapeHtml(dev.last_calibration || '—')}</p>
        </div>
      </div>

      ${dev.notes ? `<div class="p-3 rounded-xl bg-blue-50/60 border border-blue-100 text-xs text-slate-700 leading-relaxed break-words"><strong>ملاحظات التشغيل:</strong> ${escapeHtml(dev.notes)}</div>` : ''}
      ${dev.manual_url ? `<div><a href="${escapeHtml(dev.manual_url)}" target="_blank" rel="noopener noreferrer" class="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#1e3a8a] text-xs font-extrabold transition-colors"><i class="fa-solid fa-book-open"></i>فتح دليل التشغيل (Manual)</a></div>` : ''}

      ${activeReport ? `
        <div class="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
          <i class="fa-solid fa-hourglass-half text-amber-600 mt-0.5 text-sm shrink-0"></i>
          <div class="min-w-0"><p class="font-extrabold">يوجد بلاغ نشط بالفعل لهذا الجهاز</p><p class="mt-0.5 text-amber-800">حالة البلاغ الحالي: <strong>${logStatusLabel(activeReport.status)}</strong> بتاريخ ${escapeHtml(activeReport.reported_at)}.</p></div>
        </div>` : `
        <button type="button" onclick="openFaultModal(${dev.id}, true)" class="w-full py-3.5 px-4 rounded-2xl bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white text-sm font-extrabold shadow-sm transition-all cursor-pointer flex items-center justify-center gap-2">
          <i class="fa-solid fa-triangle-exclamation"></i><span>إبلاغ عن عطل في هذا الجهاز</span>
        </button>`}

      <div class="pt-3 border-t border-slate-100">
        <h3 class="text-xs font-extrabold text-slate-700 mb-2.5 flex items-center gap-1.5"><i class="fa-solid fa-clock-rotate-left text-[#0d9488]"></i>آخر سجل صيانة للجهاز</h3>
        ${!recentHistory.length ? `<p class="text-xs text-slate-400 bg-slate-50 rounded-xl p-3 text-center">لا توجد أعطال مسجلة سابقاً لهذا الجهاز.</p>` : `
          <div class="space-y-2">
            ${recentHistory.slice(0, 3).map(l => `
              <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/70 text-xs space-y-1">
                <div class="flex items-center justify-between gap-2 flex-wrap"><span class="font-bold text-slate-700">${escapeHtml(l.reported_at)}</span>${logStatusBadge(l.status)}</div>
                <p class="text-slate-600 break-words">${escapeHtml(l.issue_description)}</p>
                ${l.repair_notes ? `<p class="text-emerald-700 font-semibold break-words">الإجراء المتخذ: ${escapeHtml(l.repair_notes)}</p>` : ''}
              </div>`).join('')}
          </div>`}
      </div>
    </div>`;
}

const TAB_TITLES = {
  dashboard: 'لوحة التحكم', equipment: 'الأجهزة والمعدات', maintenance: 'مركز الصيانة والبلاغات',
  consumables: 'المستهلكات والقطع', taxonomy: 'المعامل والتصنيفات', users: 'إدارة المستخدمين'
};

function toggleSidebar(open) {
  document.getElementById('sidebar').classList.toggle('translate-x-full', !open);
  document.getElementById('sidebar-backdrop').classList.toggle('hidden', !open);
}

function switchTab(tabId) {
  if (!currentUser) return;
  if (tabId === 'maintenance' && !can('view_maintenance_tab')) return showToast('غير مصرح لك بالوصول لمركز الصيانة', 'error');
  if (tabId === 'consumables' && !can('view_consumables_tab')) return showToast('غير مصرح لك بالوصول لإدارة المستهلكات', 'error');
  if (tabId === 'taxonomy' && !can('view_taxonomy_tab')) return showToast('غير مصرح لك بالوصول لإعدادات المعامل', 'error');
  if (tabId === 'users' && !can('manage_users')) return showToast('هذه الصفحة متاحة لمدير النظام فقط', 'error');

  currentTab = tabId;
  document.getElementById('page-title').textContent = TAB_TITLES[tabId] || 'لوحة التحكم';

  Object.keys(TAB_TITLES).forEach(key => {
    const sec = document.getElementById(`tab-${key}`);
    const nav = document.getElementById(`nav-${key}`);
    if (sec) sec.classList.toggle('hidden', key !== tabId);
    if (nav) {
      if (key === tabId) { nav.classList.add('bg-indigo-50', 'text-[#1e3a8a]'); nav.classList.remove('text-slate-600', 'hover:bg-slate-50'); }
      else { nav.classList.remove('bg-indigo-50', 'text-[#1e3a8a]'); nav.classList.add('text-slate-600', 'hover:bg-slate-50'); }
    }
  });
  toggleSidebar(false);
  renderAll();
}

function getLabById(id) { return appState.labs.find(l => Number(l.id) === Number(id)) || { code: '—', name: 'معمل غير محدد', location: '—', supervisor: '—' }; }
function getCategoryObj(code) { return appState.categories.find(cat => cat.code === code) || null; }
function getCategoryName(code) { const c = getCategoryObj(code); return c ? c.name : code; }
function getCategoryImage(code) { const c = getCategoryObj(code); return (c && c.image_url) ? c.image_url : ''; }
function todayISO() { return new Date().toISOString().split('T')[0]; }
function escapeHtml(str) { return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

function statusBadge(status) {
  if (status === 'working') return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>يعمل بكفاءة</span>`;
  if (status === 'maintenance') return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200/80"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>تحت الصيانة</span>`;
  return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200/80"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>خارج الخدمة</span>`;
}

function severityBadge(sev) {
  if (sev === 'critical') return `<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-100 text-rose-800">عاجلة</span>`;
  if (sev === 'medium') return `<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-100 text-amber-800">متوسطة</span>`;
  return `<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-700">منخفضة</span>`;
}

function logStatusLabel(st) {
  return { pending_review: 'بانتظار مراجعة الفني', open: 'مفتوح', in_progress: 'قيد الصيانة', resolved: 'تم الإصلاح', rejected: 'مرفوض', unrepairable: 'تكهين / خارج الخدمة' }[st] || st;
}

function logStatusBadge(st) {
  if (st === 'pending_review') return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-50 text-purple-700 border border-purple-200">بانتظار المراجعة</span>`;
  if (st === 'open') return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">مفتوح</span>`;
  if (st === 'in_progress') return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">قيد الصيانة</span>`;
  if (st === 'rejected') return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-500 border border-slate-200">مرفوض</span>`;
  if (st === 'unrepairable') return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-200 text-slate-700">تكهين</span>`;
  return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">تم الإصلاح</span>`;
}

function getActiveReportForDevice(equipmentId) {
  return appState.maintenance_logs.find(l => Number(l.equipment_id) === Number(equipmentId) && (l.status === 'pending_review' || l.status === 'open' || l.status === 'in_progress'));
}

function renderAll() {
  if (!currentUser) return;
  updateSidebarBadges();
  populateDynamicFilterDropdowns();
  renderDashboard();
  renderEquipmentTable();
  if (can('view_maintenance_tab')) renderMaintenanceGrid();
  if (can('view_consumables_tab')) renderConsumablesTable();
  if (can('view_taxonomy_tab')) renderTaxonomyTables();
  if (can('manage_users')) renderUsersTable();
}

function updateSidebarBadges() {
  document.getElementById('badge-eq-count').textContent = appState.equipment.length;
  const activeCount = appState.maintenance_logs.filter(l => l.status === 'pending_review' || l.status === 'open' || l.status === 'in_progress').length;
  const openBadge = document.getElementById('badge-open-faults');
  openBadge.textContent = activeCount;
  openBadge.classList.toggle('hidden', activeCount === 0);

  const lowCount = appState.consumables.filter(c => Number(c.quantity) <= Number(c.min_threshold)).length;
  const lowBadge = document.getElementById('badge-low-stock');
  lowBadge.textContent = lowCount;
  lowBadge.classList.toggle('hidden', lowCount === 0);
}

function populateDynamicFilterDropdowns() {
  const eqLabFilter = document.getElementById('eq-filter-lab');
  const prevVal = eqLabFilter.value || 'all';
  eqLabFilter.innerHTML = `<option value="all">كل المعامل (${appState.labs.length})</option>` +
    appState.labs.map(l => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  if ([...eqLabFilter.options].some(o => o.value === prevVal)) eqLabFilter.value = prevVal;
}

function renderDashboard() {
  const total = appState.equipment.length;
  const working = appState.equipment.filter(e => e.status === 'working').length;
  const maintenance = appState.equipment.filter(e => e.status === 'maintenance').length;
  const broken = appState.equipment.filter(e => e.status === 'broken').length;
  const pct = n => total > 0 ? Math.round((n / total) * 100) + '%' : '0%';

  document.getElementById('kpi-total').textContent = total;
  document.getElementById('kpi-labs-count-text').textContent = `موزعة على ${appState.labs.length} معامل فيزياء`;
  document.getElementById('kpi-working').textContent = working;
  document.getElementById('kpi-working-pct').textContent = pct(working);
  document.getElementById('kpi-maintenance').textContent = maintenance;
  document.getElementById('kpi-maintenance-pct').textContent = pct(maintenance);
  document.getElementById('kpi-broken').textContent = broken;
  document.getElementById('kpi-broken-pct').textContent = pct(broken);

  if (currentTab === 'dashboard') renderCharts(working, maintenance, broken);

  if (!isStaff()) return;

  const activeFaults = appState.maintenance_logs
    .filter(l => l.status === 'pending_review' || l.status === 'open' || l.status === 'in_progress')
    .sort((a, b) => b.id - a.id).slice(0, 4);

  const faultsBox = document.getElementById('dash-alerts-faults');
  if (!activeFaults.length) {
    faultsBox.innerHTML = `<div class="py-6 text-center text-xs font-semibold text-slate-400"><i class="fa-solid fa-circle-check text-emerald-500 text-2xl block mb-1.5"></i>لا توجد بلاغات أعطال نشطة حالياً.</div>`;
  } else {
    faultsBox.innerHTML = activeFaults.map(log => {
      const dev = appState.equipment.find(e => Number(e.id) === Number(log.equipment_id));
      return `
        <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-sm font-bold text-slate-900 truncate">${escapeHtml(dev ? dev.name : 'جهاز محذوف')}</span>
              <span dir="ltr" class="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-white border border-slate-200 text-[#1e3a8a]">${escapeHtml(dev ? dev.asset_tag : '')}</span>
            </div>
            <p class="text-xs text-slate-600 mt-1 line-clamp-1">${escapeHtml(log.issue_description)}</p>
            <p class="text-[11px] text-slate-400 mt-1">المُبلّغ: ${escapeHtml(log.reported_by)} • ${escapeHtml(log.reported_at)}</p>
          </div>
          <div class="flex flex-col items-end gap-1.5 shrink-0">${severityBadge(log.severity)}${logStatusBadge(log.status)}</div>
        </div>`;
    }).join('');
  }

  const lowItems = appState.consumables.filter(c => Number(c.quantity) <= Number(c.min_threshold));
  const stockBox = document.getElementById('dash-alerts-stock');
  if (!lowItems.length) {
    stockBox.innerHTML = `<div class="py-6 text-center text-xs font-semibold text-slate-400"><i class="fa-solid fa-boxes-stacked text-[#0d9488] text-2xl block mb-1.5"></i>جميع أصناف المستهلكات في المستوى الآمن.</div>`;
  } else {
    stockBox.innerHTML = lowItems.map(item => `
      <div class="p-3.5 rounded-xl bg-rose-50/70 border border-rose-200/80 flex items-center justify-between gap-3">
        <div>
          <p class="text-sm font-bold text-slate-900">${escapeHtml(item.name)}</p>
          <p class="text-xs text-slate-500 mt-0.5">${escapeHtml(getLabById(item.lab_id).name)} • الحد الأدنى: ${item.min_threshold} ${escapeHtml(item.unit)}</p>
        </div>
        <span class="shrink-0 px-2.5 py-1 rounded-lg bg-rose-600 text-white text-xs font-extrabold">متبقي ${item.quantity} ${escapeHtml(item.unit)}</span>
      </div>`).join('');
  }
}

function renderCharts(working, maintenance, broken) {
  Chart.defaults.font.family = "'Cairo', sans-serif";
  const dCtx = document.getElementById('chart-status-donut').getContext('2d');
  if (donutChart) donutChart.destroy();
  donutChart = new Chart(dCtx, {
    type: 'doughnut',
    data: { labels: ['تعمل بكفاءة', 'تحت الصيانة', 'خارج الخدمة'], datasets: [{ data: [working, maintenance, broken], backgroundColor: ['#10b981', '#f59e0b', '#f43f5e'], borderWidth: 3, borderColor: '#ffffff', hoverOffset: 6 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '65%', plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, padding: 16, font: { size: 12, weight: '700' } } } } }
  });

  const labLabels = appState.labs.map(l => l.name);
  const labCounts = appState.labs.map(l => appState.equipment.filter(e => Number(e.lab_id) === Number(l.id)).length);
  const palette = ['#1e3a8a', '#0d9488', '#2563eb', '#0ea5e9', '#6366f1', '#14b8a6'];
  const bCtx = document.getElementById('chart-labs-bar').getContext('2d');
  if (barChart) barChart.destroy();
  barChart = new Chart(bCtx, {
    type: 'bar',
    data: { labels: labLabels, datasets: [{ label: 'عدد الأجهزة', data: labCounts, backgroundColor: labLabels.map((_, i) => palette[i % palette.length]), borderRadius: 10, maxBarThickness: 42 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1, font: { size: 12, weight: '600' } }, grid: { color: '#f1f5f9' } }, x: { ticks: { font: { size: 11, weight: '700' } }, grid: { display: false } } } }
  });
}

function renderEquipmentTable() {
  const q = (document.getElementById('eq-search-input').value || '').trim().toLowerCase();
  const labF = document.getElementById('eq-filter-lab').value;
  const stF = document.getElementById('eq-filter-status').value;

  const filtered = appState.equipment.filter(d => {
    const matchLab = labF === 'all' || String(d.lab_id) === String(labF);
    const matchSt = stF === 'all' || d.status === stF;
    const matchQ = !q || d.name.toLowerCase().includes(q) || d.asset_tag.toLowerCase().includes(q) || d.serial_number.toLowerCase().includes(q);
    return matchLab && matchSt && matchQ;
  });

  const tbody = document.getElementById('equipment-tbody');
  const empty = document.getElementById('equipment-empty');
  if (!filtered.length) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }

  empty.classList.add('hidden');
  tbody.innerHTML = filtered.map(d => {
    const lab = getLabById(d.lab_id);
    const catImg = getCategoryImage(d.category_code);
    const thumbHtml = catImg
      ? `<img src="${escapeHtml(catImg)}" alt="${escapeHtml(d.name)}" class="w-11 h-11 rounded-xl object-contain bg-slate-50 border border-slate-200/90 p-1 shrink-0" />`
      : `<div class="w-11 h-11 rounded-xl bg-slate-100 border border-slate-200/70 text-slate-400 flex items-center justify-center shrink-0"><i class="fa-solid fa-microscope text-sm"></i></div>`;

    return `
      <tr class="hover:bg-slate-50/80 transition-colors">
        <td class="py-3.5 px-4 whitespace-nowrap"><button onclick="openDeviceProfile(${d.id})" dir="ltr" class="font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-[#1e3a8a] border border-indigo-100 cursor-pointer">${escapeHtml(d.asset_tag)}</button></td>
        <td class="py-3.5 px-4">
          <div class="flex items-center gap-3 min-w-[200px]">
            ${thumbHtml}
            <div class="min-w-0">
              <button onclick="openDeviceProfile(${d.id})" class="font-bold text-slate-900 hover:text-[#2563eb] text-right cursor-pointer block truncate max-w-[260px]">${escapeHtml(d.name)}</button>
              <div class="text-[11px] text-slate-400 font-mono mt-0.5" dir="ltr" style="text-align:right">SN: ${escapeHtml(d.serial_number)}</div>
            </div>
          </div>
        </td>
        <td class="py-3.5 px-4 whitespace-nowrap"><div class="text-xs font-bold text-slate-700">${escapeHtml(lab.name)}</div><div class="text-[11px] text-slate-400">${escapeHtml(getCategoryName(d.category_code))}</div></td>
        <td class="py-3.5 px-4 whitespace-nowrap text-xs font-semibold text-slate-600">${escapeHtml(d.last_calibration || '—')}</td>
        <td class="py-3.5 px-4 whitespace-nowrap">${statusBadge(d.status)}</td>
        <td class="py-3.5 px-4 whitespace-nowrap text-center">
          <div class="inline-flex items-center gap-1.5">
            <button onclick="openDeviceProfile(${d.id})" title="ملف الجهاز والـ QR" class="p-2 rounded-lg bg-teal-50 hover:bg-teal-100 text-[#0d9488] cursor-pointer"><i class="fa-solid fa-qrcode text-xs"></i></button>
            <button onclick="openFaultModal(${d.id})" title="إبلاغ عن عطل" class="p-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer"><i class="fa-solid fa-triangle-exclamation text-xs"></i></button>
            ${can('add_edit_equipment') ? `<button onclick="openEquipmentModal(${d.id})" title="تعديل" class="p-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#2563eb] cursor-pointer"><i class="fa-solid fa-pen text-xs"></i></button>` : ''}
            ${can('delete_equipment') ? `<button onclick="deleteEquipment(${d.id})" title="حذف" class="p-2 rounded-lg bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 cursor-pointer"><i class="fa-solid fa-trash text-xs"></i></button>` : ''}
          </div>
        </td>
      </tr>`;
  }).join('');
}

function generateNextAssetTag(labId, catCode) {
  const lab = getLabById(labId);
  const prefix = `${lab.code}-${catCode}-`;
  const nums = appState.equipment.filter(e => e.asset_tag.startsWith(prefix)).map(e => parseInt(e.asset_tag.slice(prefix.length), 10)).filter(n => !isNaN(n));
  return `${prefix}${String(nums.length ? Math.max(...nums) + 1 : 1).padStart(3, '0')}`;
}

function autoGenerateAssetTagIfNew() {
  if (document.getElementById('eq-form-id').value) return;
  const labId = document.getElementById('eq-form-lab').value;
  const catCode = document.getElementById('eq-form-cat').value;
  if (labId && catCode) document.getElementById('eq-form-tag').value = generateNextAssetTag(labId, catCode);
}

function updateEquipmentCategoryPreview(overrideImg = null) {
  const catCode = document.getElementById('eq-form-cat').value;
  const imgUrl = overrideImg !== null ? overrideImg : getCategoryImage(catCode);
  const img = document.getElementById('eq-cat-preview-img');
  const placeholder = document.getElementById('eq-cat-preview-placeholder');
  const clearBtn = document.getElementById('eq-cat-image-clear-btn');
  const controls = document.getElementById('eq-cat-upload-controls');
  const canEditCat = can('add_edit_taxonomy');

  if (controls) {
    controls.querySelector('label').classList.toggle('hidden', !canEditCat);
    const hint = document.getElementById('eq-cat-image-hint');
    if (hint) {
      hint.textContent = canEditCat
        ? 'اختر صورة من الجهاز أو المعرض لتظهر افتراضياً لكل أجهزة هذا التصنيف.'
        : (imgUrl ? 'الصورة الافتراضية لهذا التصنيف.' : 'لا توجد صورة افتراضية لهذا التصنيف (يمكن للمدير إضافتها).');
    }
  }

  if (imgUrl) {
    img.src = imgUrl;
    img.classList.remove('hidden');
    placeholder.classList.add('hidden');
    if (clearBtn) clearBtn.classList.toggle('hidden', !canEditCat);
  } else {
    img.src = '';
    img.classList.add('hidden');
    placeholder.classList.remove('hidden');
    if (clearBtn) clearBtn.classList.add('hidden');
  }
}

async function handleEquipmentCategoryImageChange(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showToast('يرجى اختيار ملف صورة صالح فقط', 'error'); event.target.value = ''; return; }
  try {
    pendingEqCatImageDataUrl = await compressImageToDataUrl(file, 600, 0.75);
    eqCatImageModified = true;
    updateEquipmentCategoryPreview(pendingEqCatImageDataUrl);
  } catch (err) {
    showToast(err.message || 'تعذر معالجة الصورة', 'error');
  }
}

function clearEquipmentCategoryImage() {
  pendingEqCatImageDataUrl = '';
  eqCatImageModified = true;
  document.getElementById('eq-cat-image-file').value = '';
  updateEquipmentCategoryPreview('');
}

function onEquipmentCategoryChange() {
  autoGenerateAssetTagIfNew();
  pendingEqCatImageDataUrl = null;
  eqCatImageModified = false;
  document.getElementById('eq-cat-image-file').value = '';
  updateEquipmentCategoryPreview();
}

function openEquipmentModal(editId = null) {
  if (!can('add_edit_equipment')) return showToast('ليس لديك صلاحية إضافة أو تعديل الأجهزة', 'error');
  if (!appState.labs.length || !appState.categories.length) return showToast('يرجى إضافة معمل وتصنيف واحد على الأقل أولاً', 'warning');

  document.getElementById('eq-form-lab').innerHTML = appState.labs.map(l => `<option value="${l.id}">${escapeHtml(l.name)} (${escapeHtml(l.code)})</option>`).join('');
  document.getElementById('eq-form-cat').innerHTML = appState.categories.map(c => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.name)} (${escapeHtml(c.code)})</option>`).join('');

  if (editId) {
    const d = appState.equipment.find(x => Number(x.id) === Number(editId));
    if (!d) return;
    document.getElementById('modal-eq-title').textContent = 'تعديل بيانات الجهاز';
    document.getElementById('eq-form-id').value = d.id;
    document.getElementById('eq-form-lab').value = d.lab_id || appState.labs[0].id;
    document.getElementById('eq-form-cat').value = d.category_code;
    document.getElementById('eq-form-tag').value = d.asset_tag;
    document.getElementById('eq-form-serial').value = d.serial_number;
    document.getElementById('eq-form-name').value = d.name;
    document.getElementById('eq-form-status').value = d.status;
    document.getElementById('eq-form-cal').value = d.last_calibration || todayISO();
    document.getElementById('eq-form-manual').value = d.manual_url || '';
    document.getElementById('eq-form-notes').value = d.notes || '';
  } else {
    document.getElementById('modal-eq-title').textContent = 'إضافة جهاز جديد';
    document.getElementById('eq-form-id').value = '';
    document.getElementById('eq-form-serial').value = '';
    document.getElementById('eq-form-name').value = '';
    document.getElementById('eq-form-status').value = 'working';
    document.getElementById('eq-form-cal').value = todayISO();
    document.getElementById('eq-form-manual').value = '';
    document.getElementById('eq-form-notes').value = '';
    autoGenerateAssetTagIfNew();
  }
  pendingEqCatImageDataUrl = null;
  eqCatImageModified = false;
  document.getElementById('eq-cat-image-file').value = '';
  updateEquipmentCategoryPreview();
  openModal('modal-equipment');
}

async function handleEquipmentSubmit(e) {
  e.preventDefault();
  if (!can('add_edit_equipment')) return;
  const editId = document.getElementById('eq-form-id').value;
  const payload = {
    lab_id: Number(document.getElementById('eq-form-lab').value),
    category_code: document.getElementById('eq-form-cat').value,
    asset_tag: document.getElementById('eq-form-tag').value.trim().toUpperCase(),
    serial_number: document.getElementById('eq-form-serial').value.trim(),
    name: document.getElementById('eq-form-name').value.trim(),
    status: document.getElementById('eq-form-status').value,
    last_calibration: document.getElementById('eq-form-cal').value,
    manual_url: document.getElementById('eq-form-manual').value.trim(),
    notes: document.getElementById('eq-form-notes').value.trim()
  };
  const dup = appState.equipment.find(x => x.asset_tag.toLowerCase() === payload.asset_tag.toLowerCase() && String(x.id) !== String(editId));
  if (dup) return showToast('الكود الداخلي مستخدم بالفعل لجهاز آخر', 'error');

  try {
    if (eqCatImageModified && can('add_edit_taxonomy')) {
      const catObj = getCategoryObj(payload.category_code);
      if (catObj) {
        await DataService.update('categories', catObj.id, { image_url: pendingEqCatImageDataUrl || '' });
      }
      eqCatImageModified = false;
      pendingEqCatImageDataUrl = null;
    }

    if (editId) {
      await DataService.update('equipment', Number(editId), payload);
      closeModal('modal-equipment'); renderAll(); showToast('تم تحديث بيانات الجهاز بنجاح', 'success');
    } else {
      const created = await DataService.insert('equipment', payload);
      closeModal('modal-equipment'); renderAll(); showToast(`تمت إضافة الجهاز بالكود ${created.asset_tag}`, 'success');
      openDeviceProfile(created.id);
    }
  } catch (err) {}
}

function deleteEquipment(id) {
  if (!can('delete_equipment')) return showToast('حذف الأجهزة متاح لمدير النظام فقط', 'error');
  const d = appState.equipment.find(x => Number(x.id) === Number(id));
  openConfirmModal('حذف الجهاز', `هل أنت متأكد من حذف "${d ? d.name : ''}" وسجل صيانته نهائياً؟`, async () => {
    await DataService.remove('equipment', id);
    appState.maintenance_logs = appState.maintenance_logs.filter(l => Number(l.equipment_id) !== Number(id));
    renderAll(); showToast('تم حذف الجهاز بنجاح', 'info');
  });
}

function getQrTargetUrl(assetTag) { return `${window.location.origin + window.location.pathname}?device=${encodeURIComponent(assetTag)}`; }

async function openDeviceProfile(deviceId) {
  const d = appState.equipment.find(x => Number(x.id) === Number(deviceId));
  if (!d) return;
  activeProfileDeviceId = d.id;
  const lab = getLabById(d.lab_id);
  const catImg = getCategoryImage(d.category_code);

  const imgWrap = document.getElementById('profile-device-image-wrap');
  const imgEl = document.getElementById('profile-device-image');
  if (catImg) {
    imgEl.src = catImg;
    imgWrap.classList.remove('hidden');
  } else {
    imgEl.src = '';
    imgWrap.classList.add('hidden');
  }

  document.getElementById('profile-tag').textContent = d.asset_tag;
  document.getElementById('profile-name').textContent = d.name;
  document.getElementById('profile-status').innerHTML = statusBadge(d.status);
  document.getElementById('profile-lab').textContent = `${lab.name} (${lab.location})`;
  document.getElementById('profile-cat').textContent = getCategoryName(d.category_code);
  document.getElementById('profile-serial').textContent = d.serial_number;
  document.getElementById('profile-cal').textContent = d.last_calibration || '—';

  const notesEl = document.getElementById('profile-notes');
  if (d.notes) { notesEl.textContent = 'ملاحظات: ' + d.notes; notesEl.classList.remove('hidden'); } else { notesEl.classList.add('hidden'); }

  const manualWrap = document.getElementById('profile-manual-wrap');
  if (d.manual_url) { document.getElementById('profile-manual-link').href = d.manual_url; manualWrap.classList.remove('hidden'); } else { manualWrap.classList.add('hidden'); }

  const qrBox = document.getElementById('profile-qr-box');
  qrBox.innerHTML = '';
  new QRCode(qrBox, { text: getQrTargetUrl(d.asset_tag), width: 124, height: 124, colorDark: '#0f172a', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });

  const logs = isStaff()
    ? appState.maintenance_logs.filter(l => Number(l.equipment_id) === Number(d.id)).sort((a, b) => b.id - a.id)
    : await DataService.fetchPublicDeviceHistory(d.id);

  const histBox = document.getElementById('profile-history');
  histBox.innerHTML = !logs.length
    ? `<p class="text-xs text-slate-400 bg-slate-50 rounded-xl p-3 text-center">لا توجد أعطال مسجلة سابقاً لهذا الجهاز.</p>`
    : logs.map(l => `
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/70 text-xs space-y-1">
        <div class="flex items-center justify-between gap-2"><span class="font-bold text-slate-800">${escapeHtml(l.reported_at)}${l.reported_by ? ' — ' + escapeHtml(l.reported_by) : ''}</span>${logStatusBadge(l.status)}</div>
        <p class="text-slate-600">${escapeHtml(l.issue_description)}</p>
        ${l.repair_notes ? `<p class="text-emerald-700 font-semibold pt-1">ملاحظات الفني: ${escapeHtml(l.repair_notes)}</p>` : ''}
      </div>`).join('');

  document.getElementById('btn-profile-print').classList.toggle('hidden', !can('print_qr'));
  openModal('modal-device-profile');
}

function printActiveQrSticker() {
  if (!can('print_qr')) return;
  const d = appState.equipment.find(x => Number(x.id) === Number(activeProfileDeviceId));
  if (!d) return;
  const lab = getLabById(d.lab_id);
  document.getElementById('print-qr-tag').textContent = d.asset_tag;
  document.getElementById('print-qr-name').textContent = d.name;
  document.getElementById('print-qr-lab').textContent = `${lab.name} — ${lab.location}`;
  const box = document.getElementById('print-qr-box');
  box.innerHTML = '';
  new QRCode(box, { text: getQrTargetUrl(d.asset_tag), width: 170, height: 170, colorDark: '#0f172a', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
  setTimeout(() => window.print(), 180);
}

function openFaultFromProfile() { closeModal('modal-device-profile'); openFaultModal(activeProfileDeviceId); }

function compressImageToDataUrl(file, maxWidth = 800, quality = 0.65) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error('الملف المختار ليس صورة صالحة'));
      img.onload = () => {
        try {
          let w = img.width, h = img.height;
          if (w > maxWidth) { h = Math.round((h * maxWidth) / w); w = maxWidth; }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (err) { reject(err); }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

async function handleProofFileChange(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showToast('يرجى اختيار ملف صورة صالح فقط', 'error'); event.target.value = ''; return; }
  try {
    compressedProofDataUrl = await compressImageToDataUrl(file, 800, 0.65);
    document.getElementById('fault-proof-preview').src = compressedProofDataUrl;
    document.getElementById('fault-proof-preview-wrap').classList.remove('hidden');
  } catch (err) { showToast(err.message || 'تعذر معالجة الصورة', 'error'); clearProofImage(); }
}

function clearProofImage() {
  compressedProofDataUrl = '';
  document.getElementById('fault-proof-input').value = '';
  document.getElementById('fault-proof-preview').src = '';
  document.getElementById('fault-proof-preview-wrap').classList.add('hidden');
}

function openFaultModal(preselectDeviceId = null, lockDeviceSelect = false) {
  if (!appState.equipment.length) return showToast('لا توجد أجهزة مسجلة للإبلاغ عنها', 'warning');
  const sel = document.getElementById('fault-device-select');
  sel.innerHTML = appState.equipment.map(d => `<option value="${d.id}">${escapeHtml(d.name)} (${escapeHtml(d.asset_tag)})</option>`).join('');
  if (preselectDeviceId) sel.value = String(preselectDeviceId);
  sel.disabled = Boolean(lockDeviceSelect);

  document.getElementById('fault-severity').value = 'medium';
  document.getElementById('fault-desc').value = '';
  clearProofImage();

  const staffMode = isStaff();
  const verFields = document.getElementById('fault-verification-fields');
  const nameInput = document.getElementById('fault-reporter-name');
  const idInput = document.getElementById('fault-reporter-id');
  const banner = document.getElementById('fault-info-banner');

  if (staffMode) {
    verFields.classList.add('hidden'); nameInput.required = false; idInput.required = false;
    banner.innerHTML = `سيتم تسجيل البلاغ مباشرة باسم <strong>${escapeHtml(currentUser.full_name)}</strong> وتحويل حالة الجهاز فوراً إلى <strong>"تحت الصيانة"</strong> ليباشر الفني معالجته.`;
  } else {
    verFields.classList.remove('hidden'); nameInput.required = true; idInput.required = true;
    nameInput.value = currentUser ? currentUser.full_name : ''; idInput.value = '';
    banner.innerHTML = `سيتم إرسال البلاغ بحالة <strong>"بانتظار مراجعة الفني"</strong> مع إرفاق صورة إثبات الهوية، ولن تتغير حالة الجهاز إلا بعد التحقق من صحة البلاغ.`;
  }
  openModal('modal-fault');
}

async function handleFaultSubmit(e) {
  e.preventDefault();
  const eqId = Number(document.getElementById('fault-device-select').value);
  const staffMode = isStaff();

  if (staffMode && getActiveReportForDevice(eqId)) {
    return showToast('يوجد بلاغ نشط بالفعل لهذا الجهاز ولم يتم إغلاقه بعد', 'warning');
  }

  let reporterName = currentUser ? currentUser.full_name : '', reporterIdNumber = '', proofImg = '';
  if (!staffMode) {
    const publicHistory = await DataService.fetchPublicDeviceHistory(eqId);
    const hasActive = publicHistory.some(l => l.status === 'pending_review' || l.status === 'open' || l.status === 'in_progress');
    if (hasActive) return showToast('يوجد بلاغ نشط بالفعل لهذا الجهاز ولم يتم إغلاقه بعد', 'warning');

    try {
      const lastTs = Number(localStorage.getItem(COOLDOWN_KEY) || 0);
      const diff = Date.now() - lastTs;
      if (lastTs && diff < GUEST_COOLDOWN_MS) {
        const remSec = Math.ceil((GUEST_COOLDOWN_MS - diff) / 1000);
        const mins = Math.floor(remSec / 60), secs = remSec % 60;
        return showToast(`يرجى الانتظار ${mins > 0 ? `${mins} دقيقة و${secs} ثانية` : `${secs} ثانية`} قبل إرسال بلاغ جديد`, 'warning');
      }
    } catch (err) {}

    reporterName = document.getElementById('fault-reporter-name').value.trim();
    reporterIdNumber = document.getElementById('fault-reporter-id').value.trim();
    if (!reporterName || !reporterIdNumber) return showToast('يرجى إدخال الاسم الكامل والرقم الجامعي أو القومي', 'error');
    if (!compressedProofDataUrl) return showToast('إرفاق صورة الكارنيه الجامعي أو البطاقة إلزامي لتأكيد البلاغ', 'error');
    proofImg = compressedProofDataUrl;
  }

  const payload = {
    equipment_id: eqId, reported_by: reporterName, reporter_id_number: reporterIdNumber, proof_image: proofImg,
    technician_name: '', severity: document.getElementById('fault-severity').value,
    issue_description: document.getElementById('fault-desc').value.trim(),
    status: staffMode ? 'open' : 'pending_review', reported_at: todayISO(), resolved_at: null, repair_notes: ''
  };

  try {
    if (staffMode) {
      await DataService.insert('maintenance_logs', payload);
      await DataService.update('equipment', eqId, { status: 'maintenance' });
      closeModal('modal-fault'); renderAll(); showToast('تم تسجيل البلاغ وتحويل حالة الجهاز إلى "تحت الصيانة"', 'warning');
    } else {
      await DataService.insertGuestReport(payload);
      try { localStorage.setItem(COOLDOWN_KEY, String(Date.now())); } catch (err) {}
      closeModal('modal-fault');
      if (currentUser) renderAll(); else if (publicQrDeviceTag) await renderPublicQrView(publicQrDeviceTag);
      showToast('تم استلام بلاغك بنجاح وهو الآن بانتظار مراجعة فني المعمل', 'success');
    }
  } catch (err) {}
}

function setMaintFilter(f) { currentMaintFilter = f; renderMaintenanceGrid(); }

function openImageLightbox(logId) {
  const log = appState.maintenance_logs.find(l => Number(l.id) === Number(logId));
  if (!log || !log.proof_image) return;
  document.getElementById('lightbox-img').src = log.proof_image;
  document.getElementById('lightbox-meta').textContent = `المُبلّغ: ${log.reported_by}${log.reporter_id_number ? ' — الرقم: ' + log.reporter_id_number : ''}`;
  openModal('modal-image-lightbox');
}

function renderMaintenanceGrid() {
  document.querySelectorAll('.maint-filter-pill').forEach(btn => {
    const active = btn.dataset.filter === currentMaintFilter;
    btn.className = active
      ? 'maint-filter-pill px-3.5 py-2 rounded-xl text-xs font-bold bg-[#1e3a8a] text-white shadow-xs cursor-pointer'
      : 'maint-filter-pill px-3.5 py-2 rounded-xl text-xs font-bold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer';
  });

  const order = { pending_review: 1, open: 2, in_progress: 3, resolved: 4, rejected: 5, unrepairable: 6 };
  const list = appState.maintenance_logs.filter(l => currentMaintFilter === 'all' || l.status === currentMaintFilter).sort((a, b) => ((order[a.status] || 9) - (order[b.status] || 9)) || (b.id - a.id));
  const grid = document.getElementById('maintenance-grid');
  if (!list.length) {
    grid.innerHTML = `<div class="col-span-full bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400"><i class="fa-solid fa-clipboard-check text-3xl mb-2"></i><p class="text-sm font-bold">لا توجد بلاغات في هذا التصنيف</p></div>`;
    return;
  }

  grid.innerHTML = list.map(log => {
    const dev = appState.equipment.find(e => Number(e.id) === Number(log.equipment_id));
    const closed = log.status === 'resolved' || log.status === 'rejected' || log.status === 'unrepairable';
    const isPending = log.status === 'pending_review';

    return `
      <div class="bg-white rounded-2xl border ${isPending ? 'border-purple-300 ring-1 ring-purple-100 shadow-xs' : (closed ? 'border-slate-200/80 opacity-90' : 'border-slate-200 shadow-xs')} p-5 flex flex-col justify-between gap-4">
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <h4 class="text-sm font-extrabold text-slate-900">${escapeHtml(dev ? dev.name : 'جهاز محذوف')}</h4>
                <span dir="ltr" class="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-[#1e3a8a]">${escapeHtml(dev ? dev.asset_tag : '')}</span>
              </div>
              <p class="text-xs text-slate-500 mt-0.5">${dev ? escapeHtml(getLabById(dev.lab_id).name) : ''}</p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">${severityBadge(log.severity)}${logStatusBadge(log.status)}</div>
          </div>

          <p class="text-sm text-slate-700 bg-slate-50 p-3 rounded-xl border border-slate-100">${escapeHtml(log.issue_description)}</p>

          ${(log.reporter_id_number || log.proof_image) ? `
            <div class="p-3 rounded-xl bg-purple-50/60 border border-purple-200/70 flex items-center justify-between gap-3">
              <div class="text-xs space-y-0.5">
                <p class="font-extrabold text-purple-900"><i class="fa-solid fa-id-card ml-1"></i>بيانات التحقق من المُبلّغ</p>
                <p class="text-slate-700">الاسم: <strong>${escapeHtml(log.reported_by)}</strong></p>
                ${log.reporter_id_number ? `<p class="text-slate-700">الرقم الجامعي/القومي: <span dir="ltr" class="font-mono font-bold">${escapeHtml(log.reporter_id_number)}</span></p>` : ''}
              </div>
              ${log.proof_image ? `
                <button type="button" onclick="openImageLightbox(${log.id})" class="group relative shrink-0 rounded-xl overflow-hidden border-2 border-white shadow-sm cursor-pointer" title="اضغط لتكبير صورة الإثبات">
                  <img src="${log.proof_image}" alt="إثبات الهوية" class="w-16 h-12 object-cover group-hover:scale-105 transition-transform" />
                  <span class="absolute inset-0 bg-slate-900/35 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-xs transition-opacity"><i class="fa-solid fa-magnifying-glass-plus"></i></span>
                </button>` : `<span class="text-[11px] font-semibold text-slate-400">بدون صورة مرفقة</span>`}
            </div>` : ''}

          <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span><i class="fa-regular fa-user ml-1"></i>المُبلّغ: <strong class="text-slate-700">${escapeHtml(log.reported_by)}</strong></span>
            ${log.technician_name ? `<span><i class="fa-solid fa-wrench ml-1"></i>الفني: <strong class="text-slate-700">${escapeHtml(log.technician_name)}</strong></span>` : ''}
            <span><i class="fa-regular fa-calendar ml-1"></i>${escapeHtml(log.reported_at)}</span>
          </div>

          ${log.repair_notes ? `<div class="text-xs ${log.status === 'resolved' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'} border p-3 rounded-xl"><strong class="block mb-0.5">ملاحظات الإغلاق (${escapeHtml(log.resolved_at || '')}):</strong>${escapeHtml(log.repair_notes)}</div>` : ''}
        </div>

        ${!closed && can('manage_maintenance') ? `
          <div class="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
            ${isPending ? `
              <button onclick="approvePendingReport(${log.id})" class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"><i class="fa-solid fa-circle-check"></i>اعتماد البلاغ وبدء الصيانة</button>
              <button onclick="openMaintActionModal(${log.id}, 'reject')" class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold cursor-pointer"><i class="fa-solid fa-ban"></i>رفض البلاغ (وهمي / غير صالح)</button>` : `
              ${log.status === 'open' ? `<button onclick="startMaintenance(${log.id})" class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold cursor-pointer"><i class="fa-solid fa-play"></i>بدء الصيانة</button>` : ''}
              <button onclick="openMaintActionModal(${log.id}, 'resolve')" class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"><i class="fa-solid fa-check"></i>تم الإصلاح</button>
              <button onclick="openMaintActionModal(${log.id}, 'broken')" class="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold cursor-pointer"><i class="fa-solid fa-ban"></i>تكهين</button>`}
          </div>` : (!closed && getRole() === 'admin' ? `
          <div class="pt-3 border-t border-slate-100 text-[11px] font-semibold text-slate-400 flex items-center gap-1.5">
            <i class="fa-solid fa-wrench text-slate-400"></i>
            <span>بانتظار إجراء فني المعمل</span>
          </div>` : '')}
      </div>`;
  }).join('');
}

async function approvePendingReport(logId) {
  if (!can('manage_maintenance')) return showToast('تغيير حالة البلاغ متاح لفني المعمل فقط', 'error');
  const log = appState.maintenance_logs.find(l => Number(l.id) === Number(logId));
  if (!log) return;
  await DataService.update('maintenance_logs', logId, { status: 'in_progress', technician_name: currentUser.full_name });
  await DataService.update('equipment', log.equipment_id, { status: 'maintenance' });
  renderAll(); showToast('تم اعتماد البلاغ وتحويل الجهاز إلى "تحت الصيانة"', 'success');
}

async function startMaintenance(logId) {
  if (!can('manage_maintenance')) return showToast('تغيير حالة البلاغ متاح لفني المعمل فقط', 'error');
  await DataService.update('maintenance_logs', logId, { status: 'in_progress', technician_name: currentUser.full_name });
  renderAll(); showToast('تم تحويل البلاغ إلى "قيد الصيانة"', 'info');
}

function openMaintActionModal(logId, type) {
  if (!can('manage_maintenance')) return showToast('تغيير حالة البلاغ متاح لفني المعمل فقط', 'error');
  const log = appState.maintenance_logs.find(l => Number(l.id) === Number(logId));
  if (!log) return;
  const dev = appState.equipment.find(e => Number(e.id) === Number(log.equipment_id));

  document.getElementById('maint-action-log-id').value = logId;
  document.getElementById('maint-action-type').value = type;
  document.getElementById('maint-action-notes').value = '';
  document.getElementById('maint-action-subtitle').textContent = `الجهاز: ${dev ? dev.name + ' (' + dev.asset_tag + ')' : ''}`;

  const btn = document.getElementById('maint-action-submit-btn');
  const label = document.getElementById('maint-action-notes-label');
  if (type === 'resolve') {
    document.getElementById('maint-action-title').textContent = 'تأكيد الإصلاح وعودة الجهاز للعمل';
    label.innerHTML = 'ملاحظات الإصلاح والمعايرة <span class="text-rose-500">*</span>';
    btn.textContent = 'تأكيد الإصلاح'; btn.className = 'px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer';
  } else if (type === 'reject') {
    document.getElementById('maint-action-title').textContent = 'رفض البلاغ (وهمي أو غير صالح)';
    label.innerHTML = 'سبب الرفض <span class="text-rose-500">*</span>';
    btn.textContent = 'تأكيد الرفض'; btn.className = 'px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold cursor-pointer';
  } else {
    document.getElementById('maint-action-title').textContent = 'تحويل الجهاز إلى خارج الخدمة (تكهين)';
    label.innerHTML = 'سبب التكهين <span class="text-rose-500">*</span>';
    btn.textContent = 'تأكيد التكهين'; btn.className = 'px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold cursor-pointer';
  }
  openModal('modal-maint-action');
}

async function handleMaintActionSubmit(e) {
  e.preventDefault();
  if (!can('manage_maintenance')) return showToast('تغيير حالة البلاغ متاح لفني المعمل فقط', 'error');
  const logId = Number(document.getElementById('maint-action-log-id').value);
  const type = document.getElementById('maint-action-type').value;
  const notes = document.getElementById('maint-action-notes').value.trim();
  const log = appState.maintenance_logs.find(l => Number(l.id) === Number(logId));
  if (!log) return;

  if (type === 'reject') {
    await DataService.update('maintenance_logs', logId, { status: 'rejected', technician_name: currentUser.full_name, resolved_at: todayISO(), repair_notes: notes });
    closeModal('modal-maint-action'); renderAll(); showToast('تم رفض البلاغ مع بقاء حالة الجهاز دون تغيير', 'info');
    return;
  }

  const isResolve = type === 'resolve';
  await DataService.update('maintenance_logs', logId, { status: isResolve ? 'resolved' : 'unrepairable', technician_name: log.technician_name || currentUser.full_name, resolved_at: todayISO(), repair_notes: notes });
  await DataService.update('equipment', log.equipment_id, isResolve ? { status: 'working', last_calibration: todayISO() } : { status: 'broken' });
  closeModal('modal-maint-action'); renderAll();
  showToast(isResolve ? 'تم إغلاق البلاغ وعودة الجهاز للعمل بكفاءة' : 'تم تحويل الجهاز إلى خارج الخدمة', isResolve ? 'success' : 'warning');
}

function renderConsumablesTable() {
  const tbody = document.getElementById('consumables-tbody');
  if (!appState.consumables.length) { tbody.innerHTML = `<tr><td colspan="6" class="py-10 text-center text-slate-400 text-sm font-bold">لا توجد أصناف مسجلة بعد</td></tr>`; return; }

  tbody.innerHTML = appState.consumables.map(item => {
    const isLow = Number(item.quantity) <= Number(item.min_threshold);
    return `
      <tr class="${isLow ? 'bg-rose-50/50' : 'hover:bg-slate-50/70'} transition-colors">
        <td class="py-3.5 px-4 font-bold text-slate-900">${escapeHtml(item.name)}</td>
        <td class="py-3.5 px-4 text-xs font-semibold text-slate-600">${escapeHtml(getLabById(item.lab_id).name)}</td>
        <td class="py-3.5 px-4 text-xs font-semibold text-slate-500">${item.min_threshold} ${escapeHtml(item.unit)}</td>
        <td class="py-3.5 px-4">${isLow ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-700"><i class="fa-solid fa-triangle-exclamation"></i>نقص مخزون</span>` : `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700"><i class="fa-solid fa-check"></i>متوفر</span>`}</td>
        <td class="py-3.5 px-4">
          <div class="flex items-center justify-center gap-2">
            ${can('edit_consumables') ? `<button onclick="adjustConsumableQty(${item.id}, -1)" class="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 flex items-center justify-center cursor-pointer"><i class="fa-solid fa-minus text-xs"></i></button>` : ''}
            <span class="min-w-[70px] text-center font-extrabold text-sm ${isLow ? 'text-rose-700' : 'text-slate-800'}">${item.quantity} <span class="text-[11px] font-semibold text-slate-400">${escapeHtml(item.unit)}</span></span>
            ${can('edit_consumables') ? `<button onclick="adjustConsumableQty(${item.id}, 1)" class="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 hover:text-emerald-700 flex items-center justify-center cursor-pointer"><i class="fa-solid fa-plus text-xs"></i></button>` : ''}
          </div>
        </td>
        <td class="py-3.5 px-4 text-center whitespace-nowrap">
          <div class="inline-flex items-center gap-1.5">
            ${can('edit_consumables') ? `<button onclick="openConsumableModal(${item.id})" class="p-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#2563eb] cursor-pointer"><i class="fa-solid fa-pen text-xs"></i></button>` : ''}
            ${can('delete_consumables') ? `<button onclick="deleteConsumable(${item.id})" class="p-2 rounded-lg bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 cursor-pointer"><i class="fa-solid fa-trash text-xs"></i></button>` : ''}
          </div>
        </td>
      </tr>`;
  }).join('');
}

async function adjustConsumableQty(id, delta) {
  if (!can('edit_consumables')) return;
  const item = appState.consumables.find(c => Number(c.id) === Number(id));
  if (!item) return;
  await DataService.update('consumables', id, { quantity: Math.max(0, Number(item.quantity) + delta) });
  renderAll();
}

function openConsumableModal(editId = null) {
  if (!can('edit_consumables')) return;
  document.getElementById('cons-form-lab').innerHTML = appState.labs.map(l => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  if (editId) {
    const c = appState.consumables.find(x => Number(x.id) === Number(editId));
    if (!c) return;
    document.getElementById('modal-cons-title').textContent = 'تعديل صنف مستهلك';
    document.getElementById('cons-form-id').value = c.id;
    document.getElementById('cons-form-name').value = c.name;
    document.getElementById('cons-form-lab').value = c.lab_id || (appState.labs[0] ? appState.labs[0].id : '');
    document.getElementById('cons-form-qty').value = c.quantity;
    document.getElementById('cons-form-min').value = c.min_threshold;
    document.getElementById('cons-form-unit').value = c.unit;
  } else {
    document.getElementById('modal-cons-title').textContent = 'إضافة صنف مستهلك';
    document.getElementById('cons-form-id').value = '';
    document.getElementById('cons-form-name').value = '';
    document.getElementById('cons-form-qty').value = 10;
    document.getElementById('cons-form-min').value = 5;
    document.getElementById('cons-form-unit').value = 'قطعة';
  }
  openModal('modal-consumable');
}

async function handleConsumableSubmit(e) {
  e.preventDefault();
  if (!can('edit_consumables')) return;
  const editId = document.getElementById('cons-form-id').value;
  const payload = {
    name: document.getElementById('cons-form-name').value.trim(),
    lab_id: Number(document.getElementById('cons-form-lab').value),
    quantity: Number(document.getElementById('cons-form-qty').value),
    min_threshold: Number(document.getElementById('cons-form-min').value),
    unit: document.getElementById('cons-form-unit').value.trim()
  };
  if (editId) { await DataService.update('consumables', Number(editId), payload); showToast('تم تحديث الصنف بنجاح', 'success'); }
  else { await DataService.insert('consumables', payload); showToast('تمت إضافة الصنف للمخزون', 'success'); }
  closeModal('modal-consumable'); renderAll();
}

function deleteConsumable(id) {
  if (!can('delete_consumables')) return showToast('الحذف متاح لمدير النظام فقط', 'error');
  openConfirmModal('حذف صنف', 'هل تريد حذف هذا الصنف من سجل المستهلكات؟', async () => {
    await DataService.remove('consumables', id); renderAll(); showToast('تم حذف الصنف بنجاح', 'info');
  });
}

function renderTaxonomyTables() {
  document.getElementById('labs-tbody').innerHTML = appState.labs.map(l => `
    <tr class="hover:bg-slate-50/70">
      <td class="py-3 px-4"><span dir="ltr" class="font-mono text-xs font-extrabold px-2 py-0.5 rounded bg-indigo-50 text-[#1e3a8a]">${escapeHtml(l.code)}</span></td>
      <td class="py-3 px-4"><div class="font-bold text-slate-900">${escapeHtml(l.name)}</div><div class="text-[11px] text-slate-400">${escapeHtml(l.location)}</div></td>
      <td class="py-3 px-4 text-xs font-semibold text-slate-600">${escapeHtml(l.supervisor)}</td>
      <td class="py-3 px-4 text-center whitespace-nowrap">
        ${can('add_edit_taxonomy') ? `<button onclick="openLabModal(${l.id})" class="p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#2563eb] cursor-pointer ml-1"><i class="fa-solid fa-pen text-xs"></i></button>` : ''}
        ${can('delete_taxonomy') ? `<button onclick="deleteLab(${l.id})" class="p-1.5 rounded-lg bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 cursor-pointer"><i class="fa-solid fa-trash text-xs"></i></button>` : '<span class="text-[11px] text-slate-400">للعرض</span>'}
      </td>
    </tr>`).join('');

  document.getElementById('categories-tbody').innerHTML = appState.categories.map(c => {
    const thumb = c.image_url
      ? `<img src="${escapeHtml(c.image_url)}" alt="${escapeHtml(c.name)}" class="w-10 h-10 rounded-xl object-contain bg-slate-50 border border-slate-200 p-0.5 shrink-0" />`
      : `<div class="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200/70 text-slate-400 flex items-center justify-center shrink-0"><i class="fa-regular fa-image text-sm"></i></div>`;

    return `
      <tr class="hover:bg-slate-50/70">
        <td class="py-3 px-4">
          <div class="flex items-center gap-2.5">
            ${thumb}
            <span class="font-bold text-slate-900">${escapeHtml(c.name)}</span>
          </div>
        </td>
        <td class="py-3 px-4"><span dir="ltr" class="font-mono text-xs font-extrabold px-2 py-0.5 rounded bg-teal-50 text-[#0d9488]">${escapeHtml(c.code)}</span></td>
        <td class="py-3 px-4 text-center whitespace-nowrap">
          ${can('add_edit_taxonomy') ? `<button onclick="openCategoryModal(${c.id})" class="p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#2563eb] cursor-pointer ml-1"><i class="fa-solid fa-pen text-xs"></i></button>` : ''}
          ${can('delete_taxonomy') ? `<button onclick="deleteCategory(${c.id})" class="p-1.5 rounded-lg bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 cursor-pointer"><i class="fa-solid fa-trash text-xs"></i></button>` : '<span class="text-[11px] text-slate-400">للعرض</span>'}
        </td>
      </tr>`;
  }).join('');
}

function openLabModal(editId = null) {
  if (!can('add_edit_taxonomy')) return showToast('تعديل المعامل متاح لمدير النظام فقط', 'error');
  if (editId) {
    const l = appState.labs.find(x => Number(x.id) === Number(editId));
    if (!l) return;
    document.getElementById('modal-lab-title').textContent = 'تعديل بيانات المعمل';
    document.getElementById('lab-form-id').value = l.id;
    document.getElementById('lab-form-code').value = l.code;
    document.getElementById('lab-form-name').value = l.name;
    document.getElementById('lab-form-location').value = l.location;
    document.getElementById('lab-form-supervisor').value = l.supervisor;
  } else {
    document.getElementById('modal-lab-title').textContent = 'إضافة معمل جديد';
    ['lab-form-id', 'lab-form-code', 'lab-form-name', 'lab-form-location', 'lab-form-supervisor'].forEach(id => document.getElementById(id).value = '');
  }
  openModal('modal-lab');
}

async function handleLabSubmit(e) {
  e.preventDefault();
  if (!can('add_edit_taxonomy')) return;
  const editId = document.getElementById('lab-form-id').value;
  const payload = {
    code: document.getElementById('lab-form-code').value.trim().toUpperCase(),
    name: document.getElementById('lab-form-name').value.trim(),
    location: document.getElementById('lab-form-location').value.trim(),
    supervisor: document.getElementById('lab-form-supervisor').value.trim()
  };
  if (editId) { await DataService.update('labs', Number(editId), payload); showToast('تم تحديث بيانات المعمل', 'success'); }
  else { await DataService.insert('labs', payload); showToast('تمت إضافة المعمل الجديد بنجاح', 'success'); }
  closeModal('modal-lab'); renderAll();
}

function deleteLab(id) {
  if (!can('delete_taxonomy')) return showToast('حذف المعامل متاح لمدير النظام فقط', 'error');
  const count = appState.equipment.filter(e => Number(e.lab_id) === Number(id)).length;
  openConfirmModal('حذف معمل', count > 0 ? `يوجد ${count} أجهزة مرتبطة بهذا المعمل وسيتم فك ارتباطها بالمعمل. هل أنت متأكد؟` : 'هل تريد حذف هذا المعمل؟', async () => {
    await DataService.remove('labs', id);
    appState.equipment.forEach(eq => { if (Number(eq.lab_id) === Number(id)) eq.lab_id = null; });
    appState.consumables.forEach(c => { if (Number(c.lab_id) === Number(id)) c.lab_id = null; });
    renderAll(); showToast('تم حذف المعمل بنجاح', 'info');
  });
}

async function handleCategoryImageChange(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showToast('يرجى اختيار ملف صورة صالح فقط', 'error'); event.target.value = ''; return; }
  try {
    pendingCategoryImageDataUrl = await compressImageToDataUrl(file, 600, 0.75);
    document.getElementById('cat-form-image-url').value = '';
    document.getElementById('cat-image-preview').src = pendingCategoryImageDataUrl;
    document.getElementById('cat-image-preview-wrap').classList.remove('hidden');
  } catch (err) {
    showToast(err.message || 'تعذر معالجة الصورة', 'error');
    clearCategoryImage();
  }
}

function handleCategoryImageUrlInput() {
  const url = document.getElementById('cat-form-image-url').value.trim();
  if (url) {
    pendingCategoryImageDataUrl = url;
    document.getElementById('cat-image-file').value = '';
    document.getElementById('cat-image-preview').src = url;
    document.getElementById('cat-image-preview-wrap').classList.remove('hidden');
  } else {
    clearCategoryImage();
  }
}

function clearCategoryImage() {
  pendingCategoryImageDataUrl = '';
  document.getElementById('cat-image-file').value = '';
  document.getElementById('cat-form-image-url').value = '';
  document.getElementById('cat-image-preview').src = '';
  document.getElementById('cat-image-preview-wrap').classList.add('hidden');
}

function openCategoryModal(editId = null) {
  if (!can('add_edit_taxonomy')) return showToast('تعديل التصنيفات متاح لمدير النظام فقط', 'error');
  clearCategoryImage();
  if (editId) {
    const c = appState.categories.find(x => Number(x.id) === Number(editId));
    if (!c) return;
    document.getElementById('modal-cat-title').textContent = 'تعديل تصنيف الجهاز';
    document.getElementById('cat-form-id').value = c.id;
    document.getElementById('cat-form-code').value = c.code;
    document.getElementById('cat-form-name').value = c.name;
    if (c.image_url) {
      pendingCategoryImageDataUrl = c.image_url;
      if (c.image_url.startsWith('http')) {
        document.getElementById('cat-form-image-url').value = c.image_url;
      }
      document.getElementById('cat-image-preview').src = c.image_url;
      document.getElementById('cat-image-preview-wrap').classList.remove('hidden');
    }
  } else {
    document.getElementById('modal-cat-title').textContent = 'إضافة تصنيف جديد';
    ['cat-form-id', 'cat-form-code', 'cat-form-name'].forEach(id => document.getElementById(id).value = '');
  }
  openModal('modal-category');
}

async function handleCategorySubmit(e) {
  e.preventDefault();
  if (!can('add_edit_taxonomy')) return;
  const editId = document.getElementById('cat-form-id').value;
  const urlInput = document.getElementById('cat-form-image-url').value.trim();
  const finalImg = urlInput || pendingCategoryImageDataUrl || '';

  const payload = {
    code: document.getElementById('cat-form-code').value.trim().toUpperCase(),
    name: document.getElementById('cat-form-name').value.trim(),
    image_url: finalImg
  };
  if (editId) { await DataService.update('categories', Number(editId), payload); showToast('تم تحديث التصنيف والصورة الافتراضية', 'success'); }
  else { await DataService.insert('categories', payload); showToast('تمت إضافة التصنيف الجديد', 'success'); }
  closeModal('modal-category'); renderAll();
}

function deleteCategory(id) {
  if (!can('delete_taxonomy')) return showToast('حذف التصنيفات متاح لمدير النظام فقط', 'error');
  openConfirmModal('حذف تصنيف', 'هل أنت متأكد من حذف هذا التصنيف؟', async () => {
    await DataService.remove('categories', id); renderAll(); showToast('تم حذف التصنيف', 'info');
  });
}

function renderUsersTable() {
  document.getElementById('users-tbody').innerHTML = appState.profiles.map(u => {
    const meta = ROLE_META[u.role] || ROLE_META.student;
    const isMe = currentUser && String(u.id) === String(currentUser.id);
    const safeId = escapeHtml(u.id);
    return `
      <tr class="hover:bg-slate-50/70">
        <td class="py-3.5 px-4 font-bold text-slate-900">${escapeHtml(u.full_name)}</td>
        <td class="py-3.5 px-4 font-mono text-xs text-slate-600" dir="ltr" style="text-align:right">${escapeHtml(u.email)}</td>
        <td class="py-3.5 px-4"><span class="px-2.5 py-1 rounded-full text-xs font-bold ${meta.badgeClass}">${meta.label}</span></td>
        <td class="py-3.5 px-4 text-center whitespace-nowrap">
          <button onclick="openUserModal('${safeId}')" class="p-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#2563eb] cursor-pointer ml-1"><i class="fa-solid fa-pen text-xs"></i></button>
          ${!isMe ? `<button onclick="deleteUser('${safeId}')" class="p-2 rounded-lg bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 cursor-pointer"><i class="fa-solid fa-trash text-xs"></i></button>` : '<span class="text-[11px] font-bold text-emerald-600">الحساب الحالي</span>'}
        </td>
      </tr>`;
  }).join('');
}

function openUserModal(editId = null) {
  if (!can('manage_users')) return;
  const emailInput = document.getElementById('user-form-email');
  const passWrap = document.getElementById('user-form-pass-wrap');
  const passInput = document.getElementById('user-form-pass');

  if (editId) {
    const u = appState.profiles.find(x => String(x.id) === String(editId));
    if (!u) return;
    document.getElementById('modal-user-title').textContent = 'تعديل صلاحية واسم المستخدم';
    document.getElementById('user-form-id').value = u.id;
    document.getElementById('user-form-name').value = u.full_name;
    emailInput.value = u.email;
    emailInput.disabled = true;
    passWrap.classList.add('hidden');
    passInput.required = false;
    passInput.value = '';
    document.getElementById('user-form-role').value = u.role;
  } else {
    document.getElementById('modal-user-title').textContent = 'إضافة مستخدم جديد';
    document.getElementById('user-form-id').value = '';
    document.getElementById('user-form-name').value = '';
    emailInput.value = '';
    emailInput.disabled = false;
    passWrap.classList.remove('hidden');
    passInput.required = true;
    passInput.value = '';
    document.getElementById('user-form-role').value = 'technician';
  }
  openModal('modal-user');
}

async function handleUserSubmit(e) {
  e.preventDefault();
  if (!can('manage_users')) return;
  const editId = document.getElementById('user-form-id').value;
  const fullName = document.getElementById('user-form-name').value.trim();
  const email = document.getElementById('user-form-email').value.trim().toLowerCase();
  const password = document.getElementById('user-form-pass').value;
  const role = document.getElementById('user-form-role').value;
  const btn = document.getElementById('user-form-submit-btn');

  btn.disabled = true;
  try {
    if (editId) {
      await DataService.update('profiles', editId, { full_name: fullName, role });
      if (String(editId) === String(currentUser.id)) {
        currentUser.full_name = fullName;
        currentUser.role = role;
        applyRBACToUI();
      }
      showToast('تم تحديث بيانات وصلاحية الحساب', 'success');
    } else {
      const tempClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data, error } = await tempClient.auth.signUp({
        email,
        password,
        options: { data: { full_name: fullName } }
      });
      if (error) {
        showToast('تعذر إنشاء الحساب: ' + error.message, 'error');
        return;
      }
      if (data.user) {
        await new Promise(r => setTimeout(r, 400));
        await supabaseClient.from('profiles').update({ full_name: fullName, role }).eq('id', data.user.id);
        await DataService.fetchRoleData();
      }
      showToast('تم إنشاء الحساب وتعيين الصلاحية بنجاح', 'success');
    }
    closeModal('modal-user');
    renderAll();
  } finally {
    btn.disabled = false;
  }
}

function deleteUser(id) {
  if (!can('manage_users')) return;
  openConfirmModal('حذف صلاحية المستخدم', 'سيتم سحب صلاحية هذا الحساب من النظام (ولحذفه نهائياً من المصادقة يُحذف من Supabase Authentication). هل تريد المتابعة؟', async () => {
    await DataService.remove('profiles', id); renderAll(); showToast('تم حذف ملف المستخدم بنجاح', 'info');
  });
}

function exportInventoryCSV() {
  if (!can('export_csv')) return showToast('تصدير التقارير متاح لمدير النظام فقط', 'error');
  const headers = ['الكود الداخلي', 'اسم الجهاز', 'الرقم التسلسلي', 'المعمل', 'التصنيف', 'الحالة', 'آخر معايرة', 'ملاحظات'];
  const stMap = { working: 'يعمل بكفاءة', maintenance: 'تحت الصيانة', broken: 'خارج الخدمة' };
  const rows = appState.equipment.map(d => [d.asset_tag, d.name, d.serial_number, getLabById(d.lab_id).name, getCategoryName(d.category_code), stMap[d.status] || d.status, d.last_calibration || '', d.notes || '']);
  const esc = v => `"${String(v).replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `رصد_جرد_معامل_الفيزياء_${todayISO()}.csv`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  showToast('تم تحميل تقرير الجرد بصيغة Excel / CSV بنجاح', 'success');
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.remove('hidden');
    el.classList.add('flex');
    document.body.style.overflow = 'hidden';
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.add('hidden');
    el.classList.remove('flex');
  }
  if (!document.querySelector('.modal-overlay.flex')) {
    document.body.style.overflow = '';
  }
}

function closeAllModals() {
  document.querySelectorAll('.modal-overlay.flex').forEach(m => {
    m.classList.add('hidden');
    m.classList.remove('flex');
  });
  document.body.style.overflow = '';
}

function openConfirmModal(title, message, onConfirm) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  confirmCallback = onConfirm;
  document.getElementById('confirm-ok-btn').onclick = async () => { closeModal('modal-confirm'); if (confirmCallback) await confirmCallback(); };
  openModal('modal-confirm');
}

function showToast(msg, type = 'success') {
  const container = document.getElementById('toast-container');
  const styles = { success: 'bg-emerald-700 text-white', warning: 'bg-amber-600 text-white', error: 'bg-rose-600 text-white', info: 'bg-[#1e3a8a] text-white' };
  const icons = { success: 'fa-circle-check', warning: 'fa-triangle-exclamation', error: 'fa-circle-xmark', info: 'fa-circle-info' };
  const el = document.createElement('div');
  el.className = `toast-item pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg text-xs font-bold ${styles[type] || styles.success}`;
  el.innerHTML = `<i class="fa-solid ${icons[type] || icons.success} text-sm"></i><span>${escapeHtml(msg)}</span>`;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.25s ease'; setTimeout(() => el.remove(), 260); }, 3600);
}

document.addEventListener('click', (e) => { if (e.target.classList.contains('modal-overlay')) closeModal(e.target.id); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAllModals(); });

window.onload = async function () {
  if (!DataService.initClient()) return;

  const params = new URLSearchParams(window.location.search);
  const deviceParam = params.get('device');
  publicQrDeviceTag = deviceParam ? deviceParam.trim() : null;

  try {
    const profile = await loadAuthenticatedProfile();
    if (profile) {
      await DataService.fetchRoleData();
      enterAuthenticatedApp();
    } else if (publicQrDeviceTag) {
      await DataService.fetchPublicCatalog();
      await renderPublicQrView(publicQrDeviceTag);
      showScreen('public-qr-screen');
    } else {
      showScreen('auth-screen');
    }
  } catch (err) {
    console.error('Initialization error:', err);
    showToast('تعذر تحميل البيانات من الخادم، يرجى التأكد من تفعيل سياسات SQL', 'error');
    showScreen('auth-screen');
  }
};
