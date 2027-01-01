/* ============================================================================
   WorkPulse DTR - Main UI Controller (app.js)
   Handles:
   - Role-based Login (Admin vs User)
   - Focused User Dashboard (Unpaid Balance, Paid History w/ timestamp,
     Time In / Time Out, Work Done Remarks, & Attendance History w/ Remarks)
   - Full Admin Portal (Users & Salary Policies, Mark Paid / Payouts,
     DTR Logs, Payroll, Work Done, Offline IndexedDB & Cloud Sync)
   ============================================================================ */

(() => {
  const SESSION_KEY = "workpulse_active_session_v1";

  const state = {
    currentUser: null,
    activeUserId: null,
    users: [],
    globalCloud: { supabaseUrl: "", supabaseKey: "" },
    allLogs: [],
    allTasks: [],
    allAdjustments: [],
    allPayouts: [],
    queueCount: 0,
    activeTab: "dashboard",
    lastSyncAt: null,
    pendingConfirmAction: null,
    clockTimer: null
  };

  const PUNCH_SLOTS = [
    { key: "amIn", label: "AM In" },
    { key: "amOut", label: "AM Out" },
    { key: "pmIn", label: "PM In" },
    { key: "pmOut", label: "PM Out" }
  ];

  // ---------- Helpers ----------
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isAdmin() {
    return Boolean(state.currentUser && state.currentUser.role === "admin");
  }

  function getUserById(uid) {
    return state.users.find(u => u.id === uid) || null;
  }

  function getActiveUser() {
    return getUserById(state.activeUserId) || state.currentUser || state.users[0] || null;
  }

  function getSettingsForUser(user) {
    const policy = (user && user.policy) || {};
    return {
      ...WorkPulseEngine.DEFAULT_SETTINGS,
      ...policy,
      employeeName: (user && user.fullName) || WorkPulseEngine.DEFAULT_SETTINGS.employeeName,
      position: (user && user.position) || WorkPulseEngine.DEFAULT_SETTINGS.position,
      supabaseUrl: state.globalCloud.supabaseUrl || WorkPulseSync.DEFAULT_SUPABASE_URL || "",
      supabaseKey: state.globalCloud.supabaseKey || WorkPulseSync.DEFAULT_SUPABASE_KEY || ""
    };
  }

  function getActiveSettings() {
    return getSettingsForUser(getActiveUser());
  }

  function getLogsForUser(uid) {
    return state.allLogs.filter(l => (l.userId || "usr_juan") === uid);
  }

  function getPayoutsForUser(uid) {
    return state.allPayouts
      .filter(p => p.userId === uid)
      .sort((a, b) => (b.paidAt || "").localeCompare(a.paidAt || ""));
  }

  function computeUserBalance(uid, liveNow = new Date()) {
    const user = getUserById(uid);
    const settings = getSettingsForUser(user);
    const logs = getLogsForUser(uid);
    const totalEarned = logs.reduce((sum, l) => {
      return sum + WorkPulseEngine.computeLogMetrics(l, settings, liveNow).netPay;
    }, 0);
    const totalPaid = getPayoutsForUser(uid).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const unpaidBalance = Math.max(0, totalEarned - totalPaid);
    return { totalEarned, totalPaid, unpaidBalance, payoutCount: getPayoutsForUser(uid).length };
  }

  function getScopedLogs() {
    return getLogsForUser(state.activeUserId);
  }

  function getScopedTasks() {
    return state.allTasks.filter(t => (t.userId || "usr_juan") === state.activeUserId);
  }

  function getScopedAdjustments() {
    return state.allAdjustments.filter(a => !a.userId || a.userId === "all" || a.userId === state.activeUserId);
  }

  function toast(message, type = "info") {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("open");
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove("open");
  }

  function askConfirm(title, message, onConfirm) {
    document.getElementById("confirmTitle").textContent = title;
    document.getElementById("confirmMessage").textContent = message;
    state.pendingConfirmAction = onConfirm;
    openModal("confirmModal");
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function formatDisplayDate(iso) {
    if (!iso) return "";
    const parts = iso.split("-").map(Number);
    if (parts.length !== 3) return iso;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString("en-PH", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  }

  function formatDateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("en-PH", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });
  }

  // ---------- Default Accounts & Sample Data ----------
  function buildDefaultUsers() {
    return [
      {
        id: "usr_admin",
        username: "admin",
        password: "admin123",
        fullName: "System Administrator",
        position: "Payroll & HR Admin",
        role: "admin",
        status: "active",
        policy: {
          rateMode: "monthly", rateAmount: 35000, workDaysPerMonth: 22, standardHoursPerDay: 8,
          graceMinutes: 0, halfDayRate: 200, amStart: "08:00", amEnd: "12:00", pmStart: "13:00", pmEnd: "17:00"
        }
      },
      {
        id: "usr_juan",
        username: "juan",
        password: "user123",
        fullName: "Juan Dela Cruz",
        position: "Operations Specialist",
        role: "user",
        status: "active",
        policy: {
          rateMode: "daily", rateAmount: 650, workDaysPerMonth: 22, standardHoursPerDay: 8,
          graceMinutes: 0, halfDayRate: 200, amStart: "08:00", amEnd: "12:00", pmStart: "13:00", pmEnd: "17:00"
        }
      }
    ];
  }

  async function ensureDefaultUsers() {
    const existing = await WorkPulseDB.getAll("users");
    if (existing.length === 0) {
      for (const u of buildDefaultUsers()) {
        await WorkPulseDB.put("users", u);
      }
    }
  }

  function buildSampleData() {
    const today = new Date();
    const mkDate = (offsetDays) => {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays);
      return WorkPulseEngine.getTodayISO(d);
    };

    const logs = [
      { id: "dtr_s1", userId: "usr_juan", date: mkDate(-4), amIn: "08:00", amOut: "12:00", pmIn: "13:00", pmOut: "17:00", otIn: "", otOut: "", dayType: "Regular", remarks: "Organized office files and updated daily inventory.", sync_status: "local" },
      { id: "dtr_s2", userId: "usr_juan", date: mkDate(-3), amIn: "08:00", amOut: "12:00", pmIn: "13:00", pmOut: "17:00", otIn: "", otOut: "", dayType: "Regular", remarks: "Assisted site delivery and prepared dispatch receipts.", sync_status: "local" },
      { id: "dtr_s3", userId: "usr_juan", date: mkDate(-2), amIn: "07:55", amOut: "12:00", pmIn: "13:00", pmOut: "17:05", otIn: "", otOut: "", dayType: "Regular", remarks: "Completed weekly sales tally and client follow-ups.", sync_status: "local" },
      { id: "dtr_s4", userId: "usr_juan", date: mkDate(-1), amIn: "08:00", amOut: "12:00", pmIn: "13:00", pmOut: "17:00", otIn: "", otOut: "", dayType: "Regular", remarks: "Reconciled stock ledger and cleaned workstation.", sync_status: "local" }
    ];

    const tasks = [
      { id: "work_s1", userId: "usr_juan", date: mkDate(-1), title: "Reconciled stock ledger", category: "Operations", status: "Completed", hours: 3.5, notes: "Matched all receipts.", sync_status: "local" },
      { id: "work_s2", userId: "usr_juan", date: mkDate(-2), title: "Completed weekly sales tally", category: "Admin", status: "Completed", hours: 4.0, notes: "Submitted to admin.", sync_status: "local" }
    ];

    const payouts = [
      {
        id: "pay_s1",
        userId: "usr_juan",
        amount: 1300,
        note: "Partial payout (2 days) - Cash",
        paidAt: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2, 17, 30).toISOString(),
        recordedBy: "System Administrator"
      }
    ];

    const adjustments = [
      { id: "adj_s1", userId: "all", label: "SSS Contribution", type: "deduction", amount: 990, cutoff: "month", sync_status: "local" },
      { id: "adj_s2", userId: "all", label: "Communication Allowance", type: "earning", amount: 500, cutoff: "month", sync_status: "local" }
    ];

    return { logs, tasks, payouts, adjustments };
  }

  async function seedSampleData() {
    await ensureDefaultUsers();
    const s = buildSampleData();
    for (const l of s.logs) await WorkPulseDB.put("dtr_logs", l);
    for (const t of s.tasks) await WorkPulseDB.put("work_done", t);
    for (const p of s.payouts) await WorkPulseDB.put("payouts", p);
    for (const a of s.adjustments) await WorkPulseDB.put("adjustments", a);
    await WorkPulseDB.put("meta", { id: "seeded", value: true });
    await reloadState();
  }

  // ---------- Database Load & Save ----------
  async function reloadState() {
    const [users, logs, tasks, adjustments, payouts, queue, metaCloud, metaLastSync] = await Promise.all([
      WorkPulseDB.getAll("users"),
      WorkPulseDB.getAll("dtr_logs"),
      WorkPulseDB.getAll("work_done"),
      WorkPulseDB.getAll("adjustments"),
      WorkPulseDB.getAll("payouts"),
      WorkPulseDB.getAll("sync_queue"),
      WorkPulseDB.get("meta", "cloud_config"),
      WorkPulseDB.get("meta", "last_sync")
    ]);

    state.users = users.sort((a, b) => a.fullName.localeCompare(b.fullName));
    state.allLogs = logs.sort((a, b) => b.date.localeCompare(a.date));
    state.allTasks = tasks.sort((a, b) => b.date.localeCompare(a.date));
    state.allAdjustments = adjustments;
    state.allPayouts = payouts.sort((a, b) => (b.paidAt || "").localeCompare(a.paidAt || ""));
    state.queueCount = queue.length;
    if (metaCloud && metaCloud.value) {
      state.globalCloud = {
        supabaseUrl: metaCloud.value.supabaseUrl || "",
        supabaseKey: metaCloud.value.supabaseKey || ""
      };
    }
    state.lastSyncAt = metaLastSync ? metaLastSync.value : null;

    if (state.currentUser) {
      const refreshed = state.users.find(u => u.id === state.currentUser.id);
      if (refreshed) state.currentUser = refreshed;
      if (!state.activeUserId || !state.users.some(u => u.id === state.activeUserId)) {
        state.activeUserId = state.currentUser.id;
      }
      renderAll();
    }
  }

  async function runPushSilently() {
    const settings = getActiveSettings();
    if (!WorkPulseSync.isOnline() || !WorkPulseSync.isConfigured(settings)) return;
    try {
      const res = await WorkPulseSync.flushQueue(settings);
      if (res.synced > 0) {
        state.lastSyncAt = new Date().toISOString();
        await WorkPulseDB.put("meta", { id: "last_sync", value: state.lastSyncAt });
        await reloadState();
      }
    } catch (err) {
      console.error("[WorkPulse] Silent push failed:", err);
    }
  }

  async function upsertRecord(table, record) {
    const rec = { ...record, sync_status: "pending", updated_at: new Date().toISOString() };
    const saved = await WorkPulseDB.put(table, rec);
    await WorkPulseDB.enqueueSync(table, "upsert", saved);
    await reloadState();
    runPushSilently();
    return saved;
  }

  async function deleteRecord(table, id) {
    await WorkPulseDB.remove(table, id);
    await WorkPulseDB.enqueueSync(table, "delete", { id });
    await reloadState();
    runPushSilently();
  }

  async function runPullSilently() {
    const settings = getActiveSettings();
    if (!WorkPulseSync.isOnline() || !WorkPulseSync.isConfigured(settings)) return 0;
    try {
      const pulled = await WorkPulseSync.pullFromCloud(settings);
      state.lastSyncAt = new Date().toISOString();
      await WorkPulseDB.put("meta", { id: "last_sync", value: state.lastSyncAt });
      await reloadState();
      return pulled;
    } catch (err) {
      console.error("[WorkPulse] Auto-pull failed:", err);
      return 0;
    }
  }

  async function runSync(showToast = true) {
    const settings = getActiveSettings();
    const res = await WorkPulseSync.flushQueue(settings);
    let pulled = 0;
    if (WorkPulseSync.isOnline() && WorkPulseSync.isConfigured(settings)) {
      try {
        pulled = await WorkPulseSync.pullFromCloud(settings);
      } catch (err) {
        console.error("[WorkPulse] Pull after sync failed:", err);
      }
    }
    if (res.synced > 0 || pulled > 0) {
      state.lastSyncAt = new Date().toISOString();
      await WorkPulseDB.put("meta", { id: "last_sync", value: state.lastSyncAt });
    }
    await reloadState();
    if (showToast) {
      const type = res.failed > 0 ? "warning" : (res.synced > 0 || pulled > 0) ? "success" : "info";
      const msg = res.failed > 0
        ? res.message
        : `Sync complete! Uploaded ${res.synced}, downloaded ${pulled} record(s).`;
      toast(msg, type);
    }
  }

  // ---------- Auth & Role Visibility ----------
  function showLoginScreen() {
    document.getElementById("loginScreen").classList.remove("hidden");
    document.getElementById("appShell").style.display = "none";
    document.getElementById("loginError").classList.remove("show");
  }

  function showAppShell() {
    document.getElementById("loginScreen").classList.add("hidden");
    document.getElementById("appShell").style.display = "flex";
    applyRoleVisibility();
    renderAll();
    if (isAdmin()) {
      switchTab("dashboard");
    }
  }

  function applyRoleVisibility() {
    const adminMode = isAdmin();
    const shell = document.getElementById("appShell");
    shell.classList.toggle("user-mode", !adminMode);

    document.querySelectorAll(".admin-only").forEach(el => {
      el.classList.toggle("hidden-role", !adminMode);
    });

    const userDash = document.getElementById("userSimpleDashboard");
    if (userDash) userDash.style.display = adminMode ? "none" : "block";

    const rolePill = document.getElementById("currentRoleBadge");
    if (rolePill) {
      rolePill.textContent = adminMode ? "ADMIN" : "USER";
      rolePill.className = `role-pill ${adminMode ? "admin" : "user"}`;
    }
  }

  async function attemptLogin(username, password) {
    const errEl = document.getElementById("loginError");
    const u = state.users.find(x => x.username.toLowerCase() === username.trim().toLowerCase());
    if (!u || u.password !== password) {
      errEl.textContent = "Invalid username or password. Please try again.";
      errEl.classList.add("show");
      return;
    }
    if (u.status === "inactive") {
      errEl.textContent = "This account is currently inactive. Please contact your Administrator.";
      errEl.classList.add("show");
      return;
    }
    errEl.classList.remove("show");
    state.currentUser = u;
    state.activeUserId = u.role === "admin"
      ? (state.users.find(x => x.role === "user")?.id || u.id)
      : u.id;
    try {
      localStorage.setItem(SESSION_KEY, u.id);
    } catch (_) {}
    showAppShell();
    runPullSilently();
    toast(`Welcome back, ${u.fullName}!`, "success");
  }

  function logout() {
    state.currentUser = null;
    state.activeUserId = null;
    try {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {}
    document.getElementById("loginForm").reset();
    showLoginScreen();
    toast("Signed out successfully.", "info");
  }

  // ---------- Network & Theme ----------
  function updateNetworkUI(status) {
    const pill = document.getElementById("networkStatusPill");
    const text = document.getElementById("networkStatusText");
    if (!pill || !text) return;
    pill.classList.remove("online", "offline", "syncing");
    if (status === "syncing") {
      pill.classList.add("syncing");
      text.textContent = "Syncing...";
    } else if (status === "offline" || !WorkPulseSync.isOnline()) {
      pill.classList.add("offline");
      text.textContent = "Offline Mode";
    } else {
      pill.classList.add("online");
      text.textContent = WorkPulseSync.isConfigured(getActiveSettings()) ? "Online (Cloud Ready)" : "Online (Local DB)";
    }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("workpulse_theme", theme);
    } catch (_) {}
  }

  function initTheme() {
    let saved = "light";
    try {
      saved = localStorage.getItem("workpulse_theme") || "light";
    } catch (_) {}
    applyTheme(saved);
  }

  // ---------- Tabs (Admin) ----------
  function switchTab(tabId) {
    if (!isAdmin()) return;
    state.activeTab = tabId;
    document.querySelectorAll(".nav-tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    document.querySelectorAll(".view-panel").forEach(panel => {
      panel.classList.toggle("active", panel.id === `view-${tabId}`);
    });
    if (tabId === "dashboard") renderDashboard();
    if (tabId === "dtr") renderDtrTable();
    if (tabId === "salary") renderSalaryView();
    if (tabId === "work") renderWorkList();
    if (tabId === "admin") renderAdminUsersTable();
    if (tabId === "database") renderDatabaseView();
  }

  // ---------- Today's Log & Simple User Punch ----------
  function getTodayLog() {
    const today = WorkPulseEngine.getTodayISO();
    return getScopedLogs().find(l => l.date === today) || null;
  }

  function getNextPunchSlot(todayLog) {
    if (!todayLog) return PUNCH_SLOTS[0];
    for (const slot of PUNCH_SLOTS) {
      if (!todayLog[slot.key]) return slot;
    }
    return null;
  }

  async function recordUserPunch(slotKey) {
    const now = new Date();
    const today = WorkPulseEngine.getTodayISO(now);
    const hhmm = WorkPulseEngine.getCurrentTimeHHMM(now);
    const existing = getTodayLog();
    const uid = state.currentUser.id;
    const remarks = (document.getElementById("usrTodayRemarks")?.value || "").trim();

    if (existing && existing[slotKey]) {
      const label = PUNCH_SLOTS.find(s => s.key === slotKey)?.label || slotKey;
      toast(`${label} is already recorded for today.`, "warning");
      return;
    }

    const updated = existing
      ? { ...existing, [slotKey]: hhmm, remarks: remarks || existing.remarks || "", userId: uid }
      : {
          id: `dtr_${uid}_${today}`,
          userId: uid,
          date: today,
          amIn: "",
          amOut: "",
          pmIn: "",
          pmOut: "",
          dayType: "Regular",
          remarks,
          [slotKey]: hhmm
        };

    await upsertRecord("dtr_logs", updated);
    const label = PUNCH_SLOTS.find(s => s.key === slotKey)?.label || slotKey;
    toast(`${label} recorded at ${WorkPulseEngine.formatTime12(hhmm)}.`, "success");
  }

  async function saveUserTodayRemarks() {
    const uid = state.currentUser.id;
    const remarks = (document.getElementById("usrTodayRemarks")?.value || "").trim();
    const existing = getTodayLog();
    if (!existing) {
      toast("Record a punch first before saving remarks.", "warning");
      return;
    }
    await upsertRecord("dtr_logs", { ...existing, remarks, userId: uid });
    toast("Remarks saved.", "success");
  }

  async function recordAdminPunch(slotKey) {
    const now = new Date();
    const today = WorkPulseEngine.getTodayISO(now);
    const hhmm = WorkPulseEngine.getCurrentTimeHHMM(now);
    const existing = getTodayLog();
    const uid = state.activeUserId;

    const updated = existing
      ? { ...existing, [slotKey]: hhmm, userId: uid }
      : {
          id: `dtr_${uid}_${today}`,
          userId: uid,
          date: today,
          amIn: "", amOut: "", pmIn: "", pmOut: "",
          dayType: "Regular", remarks: "",
          [slotKey]: hhmm
        };

    await upsertRecord("dtr_logs", updated);
    const slotLabel = PUNCH_SLOTS.find(s => s.key === slotKey)?.label || slotKey;
    toast(`${slotLabel} recorded at ${WorkPulseEngine.formatTime12(hhmm)}.`, "success");
  }

  function computeUserLogDisplayMetrics(log, settings, liveNow = null) {
    return WorkPulseEngine.computeLogMetrics(log, settings, liveNow);
  }

  // ---------- Real-Time Clock ----------
  function startClock() {
    if (state.clockTimer) clearInterval(state.clockTimer);
    const tick = () => {
      const now = new Date();
      const dateStr = now.toLocaleDateString("en-PH", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
      const timeStr = now.toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });

      const d1 = document.getElementById("liveDateDisplay");
      const t1 = document.getElementById("liveTimeDisplay");
      const d2 = document.getElementById("usrLiveDate");
      const t2 = document.getElementById("usrLiveTime");
      if (d1) d1.textContent = dateStr;
      if (t1) t1.textContent = timeStr;
      if (d2) d2.textContent = dateStr;
      if (t2) t2.textContent = timeStr;

      if (!state.currentUser) return;
      if (isAdmin()) {
        updateAdminLiveMetrics(now);
      } else {
        updateUserLiveMetrics(now);
      }
    };
    tick();
    state.clockTimer = setInterval(tick, 1000);
  }

  function updateUserLiveMetrics(now) {
    const settings = getActiveSettings();
    const todayLog = getTodayLog();
    const earnedEl = document.getElementById("usrTodayEarnedText");
    const statusEl = document.getElementById("usrStatusLine");

    if (!todayLog || (!todayLog.amIn && !todayLog.pmIn)) {
      if (earnedEl) earnedEl.textContent = `Today's earned: ${WorkPulseEngine.formatCurrency(0, settings.currency)}`;
      if (statusEl) statusEl.textContent = "Ready — punch AM or PM";
      return;
    }

    const m = computeUserLogDisplayMetrics(todayLog, settings, now);
    const dedText = m.deductions > 0 ? ` • Deduction: -${WorkPulseEngine.formatCurrency(m.deductions, settings.currency)}` : "";
    if (earnedEl) earnedEl.textContent = `Today's earned: ${WorkPulseEngine.formatCurrency(m.netPay, settings.currency)}${dedText}`;
    if (statusEl) {
      statusEl.textContent = m.activeNow
        ? `${m.status} — tracking live`
        : `${m.status}${m.isHalfDay ? " (Half-Day Flat Rate)" : ""}`;
    }
  }

  function updateAdminLiveMetrics(now) {
    const settings = getActiveSettings();
    const todayLog = getTodayLog();
    const earnEl = document.getElementById("liveTodayEarnings");
    const statusEl = document.getElementById("liveShiftStatusText");
    const summaryEl = document.getElementById("todaySummaryLine");
    const kpiTodayHrs = document.getElementById("kpiTodayHours");
    const kpiTodayMeta = document.getElementById("kpiTodayMeta");

    if (!todayLog) {
      if (earnEl) earnEl.textContent = WorkPulseEngine.formatCurrency(0, settings.currency);
      if (statusEl) statusEl.textContent = "Not clocked in yet";
      if (summaryEl) summaryEl.textContent = "Today: 0.00h logged • Saved to offline database";
      if (kpiTodayHrs) kpiTodayHrs.textContent = "0.00h";
      if (kpiTodayMeta) kpiTodayMeta.textContent = "No punch logged today";
      return;
    }

    const m = WorkPulseEngine.computeLogMetrics(todayLog, settings, now);
    if (earnEl) earnEl.textContent = WorkPulseEngine.formatCurrency(m.netPay, settings.currency);
    if (statusEl) {
      statusEl.innerHTML = m.activeNow
        ? `<span style="width:7px;height:7px;border-radius:50%;background:#86efac;display:inline-block;"></span> Counting live in real time`
        : m.status;
    }
    if (summaryEl) {
      summaryEl.textContent = `Today: ${m.totalHours.toFixed(2)}h total • ${m.lateMins > 0 ? `${Math.round(m.lateMins)}m late` : "On time"}`;
    }
    if (kpiTodayHrs) kpiTodayHrs.textContent = WorkPulseEngine.formatHours(m.totalHours);
    if (kpiTodayMeta) kpiTodayMeta.textContent = `${m.regularHours.toFixed(2)}h reg${m.isHalfDay ? " • Half Day" : ""}`;
  }

  // ---------- Render All ----------
  function renderAll() {
    if (!state.currentUser) return;
    const activeUser = getActiveUser();
    document.getElementById("headerEmployeeLabel").textContent =
      `${activeUser ? activeUser.fullName : "Employee"} • ${activeUser?.position || "Staff"}`;

    updateNetworkUI(WorkPulseSync.isOnline() ? "online" : "offline");

    if (!isAdmin()) {
      renderUserSimpleDashboard();
      return;
    }

    const switcher = document.getElementById("adminUserSwitcher");
    if (switcher) {
      switcher.innerHTML = state.users
        .map(u => `<option value="${esc(u.id)}" ${u.id === state.activeUserId ? "selected" : ""}>${esc(u.fullName)} (${esc(u.role)})</option>`)
        .join("");
    }

    const dtrUserFilter = document.getElementById("dtrUserFilter");
    if (dtrUserFilter) {
      const prevVal = dtrUserFilter.value || "all";
      dtrUserFilter.innerHTML =
        `<option value="all">All Users</option>` +
        state.users
          .map(u => `<option value="${esc(u.id)}">${esc(u.fullName)} (${esc(u.role)})</option>`)
          .join("");
      dtrUserFilter.value = (prevVal === "all" || state.users.some(u => u.id === prevVal)) ? prevVal : "all";
    }

    const badgeTop = document.getElementById("topQueueBadge");
    const badgeNav = document.getElementById("navPendingBadge");
    [badgeTop, badgeNav].forEach(b => {
      if (!b) return;
      if (state.queueCount > 0) {
        b.style.display = "inline-block";
        b.textContent = state.queueCount;
      } else {
        b.style.display = "none";
      }
    });

    renderDashboard();
    renderDtrTable();
    renderSalaryView();
    renderWorkList();
    renderAdminUsersTable();
    renderDatabaseView();
  }

  // ---------- Render Focused User Dashboard ----------
  function renderUserSimpleDashboard() {
    const uid = state.currentUser.id;
    const settings = getSettingsForUser(state.currentUser);
    const rates = WorkPulseEngine.getRates(settings);
    const logs = getLogsForUser(uid);
    const payouts = getPayoutsForUser(uid);
    const now = new Date();

    // Calculate balance using user-friendly single-shift metrics
    const totalEarned = logs.reduce((sum, l) => sum + computeUserLogDisplayMetrics(l, settings, now).netPay, 0);
    const totalPaid = payouts.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const unpaidBalance = Math.max(0, totalEarned - totalPaid);

    document.getElementById("usrUnpaidBalance").textContent = WorkPulseEngine.formatCurrency(unpaidBalance, settings.currency);
    document.getElementById("usrUnpaidMeta").textContent = `Total earned: ${WorkPulseEngine.formatCurrency(totalEarned, settings.currency)} • Half-day: ${WorkPulseEngine.formatCurrency(rates.halfDayRate, settings.currency)}`;
    document.getElementById("usrPaidTotal").textContent = WorkPulseEngine.formatCurrency(totalPaid, settings.currency);
    document.getElementById("usrPaidCountBadge").textContent = `${payouts.length} payout(s)`;
    document.getElementById("usrRateHint").textContent = `Rate: ${WorkPulseEngine.formatCurrency(rates.dailyRate, settings.currency)}/day (${WorkPulseEngine.formatCurrency(rates.perMinuteRate, settings.currency)}/min)`;

    // Paid History List (with exact date & time Admin punched payment)
    const paidList = document.getElementById("usrPaidHistoryList");
    if (payouts.length === 0) {
      paidList.innerHTML = `<div class="muted" style="font-size:12px;">No payments recorded yet.</div>`;
    } else {
      paidList.innerHTML = payouts.map(p => `
        <div class="paid-history-row">
          <div class="paid-history-meta">
            <strong>${esc(p.note || "Salary payout")}</strong>
            <span class="paid-history-time">Paid on ${esc(formatDateTime(p.paidAt))}</span>
          </div>
          <strong class="mono" style="color:var(--success);">+${WorkPulseEngine.formatCurrency(p.amount, settings.currency)}</strong>
        </div>
      `).join("");
    }

    // Today's 4 Punches (AM In/Out, PM In/Out)
    const todayLog = getTodayLog();
    document.getElementById("usrAmIn").textContent = todayLog?.amIn ? WorkPulseEngine.formatTime12(todayLog.amIn) : "--:--";
    document.getElementById("usrAmOut").textContent = todayLog?.amOut ? WorkPulseEngine.formatTime12(todayLog.amOut) : "--:--";
    document.getElementById("usrPmIn").textContent = todayLog?.pmIn ? WorkPulseEngine.formatTime12(todayLog.pmIn) : "--:--";
    document.getElementById("usrPmOut").textContent = todayLog?.pmOut ? WorkPulseEngine.formatTime12(todayLog.pmOut) : "--:--";

    const remarksEl = document.getElementById("usrTodayRemarks");
    if (remarksEl && document.activeElement !== remarksEl) {
      remarksEl.value = todayLog?.remarks || "";
    }

    document.getElementById("btnUserAmIn").disabled = Boolean(todayLog && todayLog.amIn);
    document.getElementById("btnUserAmOut").disabled = Boolean(!todayLog || !todayLog.amIn || todayLog.amOut);
    document.getElementById("btnUserPmIn").disabled = Boolean(todayLog && todayLog.pmIn);
    document.getElementById("btnUserPmOut").disabled = Boolean(!todayLog || !todayLog.pmIn || todayLog.pmOut);

    updateUserLiveMetrics(now);

    // Right side: Attendance History with 4 punches, deductions & remarks
    const histEl = document.getElementById("usrAttendanceHistory");
    document.getElementById("usrHistoryCount").textContent = `${logs.length} day(s)`;
    if (logs.length === 0) {
      histEl.innerHTML = `<div class="empty-state">No attendance records yet. Click <strong>AM IN</strong> or <strong>PM IN</strong> to start.</div>`;
    } else {
      histEl.innerHTML = logs.map(l => {
        const m = computeUserLogDisplayMetrics(l, settings, now);
        return `
          <div class="user-history-card">
            <div class="user-history-top">
              <strong>${esc(formatDisplayDate(l.date))}</strong>
              <span class="badge ${m.activeNow ? "badge-info" : (m.isHalfDay ? "badge-warning" : "badge-success")}">${esc(m.status)}</span>
            </div>
            <div class="user-history-times" style="grid-template-columns: repeat(2, minmax(0,1fr)); gap:4px 12px;">
              <span><strong>AM In:</strong> ${esc(WorkPulseEngine.formatTime12(l.amIn))}</span>
              <span><strong>AM Out:</strong> ${esc(WorkPulseEngine.formatTime12(l.amOut))}</span>
              <span><strong>PM In:</strong> ${esc(WorkPulseEngine.formatTime12(l.pmIn))}</span>
              <span><strong>PM Out:</strong> ${esc(WorkPulseEngine.formatTime12(l.pmOut))}</span>
              <span><strong>Ded.:</strong> ${m.deductions > 0 ? `<span style="color:var(--danger);">-${WorkPulseEngine.formatCurrency(m.deductions, settings.currency)}</span>` : "—"}</span>
              <span><strong>Pay:</strong> <strong>${WorkPulseEngine.formatCurrency(m.netPay, settings.currency)}</strong></span>
            </div>
            <div class="user-history-remarks">
              <strong style="font-size:11px; color:var(--text-subtle); display:block; margin-bottom:2px;">Work Done / Remarks</strong>
              ${l.remarks ? esc(l.remarks) : "<span class='muted'>No remarks recorded for this day.</span>"}
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // ---------- Admin Dashboard ----------
  function renderDashboard() {
    const settings = getActiveSettings();
    const schedEl = document.getElementById("liveShiftSchedule");
    if (schedEl) {
      schedEl.textContent = `Schedule: ${WorkPulseEngine.formatTime12(settings.amStart)}–${WorkPulseEngine.formatTime12(settings.amEnd)} / ${WorkPulseEngine.formatTime12(settings.pmStart)}–${WorkPulseEngine.formatTime12(settings.pmEnd)}`;
    }

    const todayLog = getTodayLog();
    const grid = document.getElementById("punchSlotsGrid");
    if (grid) {
      grid.innerHTML = PUNCH_SLOTS.map(slot => {
        const val = todayLog ? todayLog[slot.key] : "";
        const recorded = Boolean(val);
        return `
          <div class="punch-slot">
            <div class="punch-slot-head">
              <span>${esc(slot.label)}</span>
              <span>${recorded ? "✓" : "—"}</span>
            </div>
            <div class="punch-slot-time">${recorded ? WorkPulseEngine.formatTime12(val) : "--:--"}</div>
            <button type="button" class="punch-btn" data-punch="${slot.key}" ${recorded ? "disabled" : ""}>
              ${recorded ? "Recorded" : `Log ${slot.label}`}
            </button>
          </div>
        `;
      }).join("");
    }

    const smartBtn = document.getElementById("btnNextSmartPunch");
    if (smartBtn) {
      const next = getNextPunchSlot(todayLog);
      if (next) {
        smartBtn.disabled = false;
        smartBtn.textContent = `Quick Punch: ${next.label}`;
        smartBtn.dataset.nextSlot = next.key;
      } else {
        smartBtn.disabled = true;
        smartBtn.textContent = "All Punches Complete";
        smartBtn.dataset.nextSlot = "";
      }
    }

    const rates = WorkPulseEngine.getRates(settings);
    const bal = computeUserBalance(state.activeUserId, new Date());
    const payroll = WorkPulseEngine.computePayroll(getScopedLogs(), getScopedAdjustments(), settings, "month", new Date());

    document.getElementById("kpiUnpaidBalance").textContent = WorkPulseEngine.formatCurrency(bal.unpaidBalance, settings.currency);
    document.getElementById("kpiPaidSoFar").textContent = `Paid: ${WorkPulseEngine.formatCurrency(bal.totalPaid, settings.currency)}`;
    document.getElementById("kpiMonthNetPay").textContent = WorkPulseEngine.formatCurrency(payroll.netPay, settings.currency);
    document.getElementById("kpiHourlyRate").textContent = `Rate: ${WorkPulseEngine.formatCurrency(rates.dailyRate, settings.currency)}/day`;

    const scopedTasks = getScopedTasks();
    const doneCount = scopedTasks.filter(t => t.status === "Completed").length;
    document.getElementById("kpiTasksDone").textContent = `${doneCount} / ${scopedTasks.length}`;
    document.getElementById("kpiPendingSyncFoot").textContent =
      state.queueCount > 0 ? `${state.queueCount} pending cloud sync` : "All records saved locally";

    updateAdminLiveMetrics(new Date());
    render7DayChart();
    renderRecentWork();
  }

  function render7DayChart() {
    const container = document.getElementById("dashboardBarChart");
    const totalLabel = document.getElementById("chartTotalLabel");
    if (!container) return;

    const settings = getActiveSettings();
    const scopedLogs = getScopedLogs();
    const today = new Date();
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const iso = WorkPulseEngine.getTodayISO(d);
      const log = scopedLogs.find(l => l.date === iso);
      const m = log ? computeUserLogDisplayMetrics(log, settings, today) : { totalHours: 0, netPay: 0 };
      days.push({ label: d.toLocaleDateString("en-PH", { weekday: "short" }), hours: m.totalHours, pay: m.netPay });
    }

    const totalHrs = days.reduce((s, d) => s + d.hours, 0);
    if (totalLabel) totalLabel.textContent = `${totalHrs.toFixed(1)}h total`;

    const maxH = Math.max(8, ...days.map(d => d.hours));
    const width = 460, height = 190, padX = 28, padTop = 24, padBottom = 30;
    const chartH = height - padTop - padBottom;
    const slotW = (width - padX * 2) / days.length;
    const barW = Math.min(34, slotW * 0.56);

    const barsSvg = days.map((d, idx) => {
      const h = (d.hours / maxH) * chartH;
      const x = padX + idx * slotW + (slotW - barW) / 2;
      const y = padTop + chartH - h;
      const fill = d.hours >= Number(settings.standardHoursPerDay || 8) ? "#0f766e" : d.hours > 0 ? "#14b8a6" : "#cbd5e1";
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${Math.max(padTop, y).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(3, h).toFixed(1)}" rx="5" fill="${fill}">
            <title>${d.label}: ${d.hours.toFixed(2)}h (${WorkPulseEngine.formatCurrency(d.pay, settings.currency)})</title>
          </rect>
          <text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(14, y - 6).toFixed(1)}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.78">${d.hours > 0 ? d.hours.toFixed(1) : "0"}</text>
          <text x="${(x + barW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.7">${d.label}</text>
        </g>
      `;
    }).join("");

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Last 7 days hours worked chart">
        <line x1="${padX}" y1="${padTop + chartH}" x2="${width - padX}" y2="${padTop + chartH}" stroke="currentColor" stroke-opacity="0.18" stroke-width="1"></line>
        ${barsSvg}
      </svg>
    `;
  }

  function renderRecentWork() {
    const container = document.getElementById("dashboardRecentWork");
    if (!container) return;
    const recent = getScopedTasks().slice(0, 4);
    if (recent.length === 0) {
      container.innerHTML = `<div class="empty-state">No work accomplished logged yet.</div>`;
      return;
    }
    container.innerHTML = recent.map(t => {
      const badgeClass = t.status === "Completed" ? "badge-success" : t.status === "In Progress" ? "badge-info" : "badge-warning";
      return `
        <div class="task-item">
          <div class="task-main">
            <div class="task-title ${t.status === "Completed" ? "done" : ""}">${esc(t.title)}</div>
            <div class="task-meta">
              <span>${esc(formatDisplayDate(t.date))}</span>
              <span class="badge badge-neutral">${esc(t.category)}</span>
              <span class="badge ${badgeClass}">${esc(t.status)}</span>
              <span>${Number(t.hours || 0).toFixed(1)}h</span>
            </div>
          </div>
          <button type="button" class="btn btn-sm" data-toggle-task="${esc(t.id)}">${t.status === "Completed" ? "Reopen" : "Done"}</button>
        </div>
      `;
    }).join("");
  }

  // ---------- Admin DTR Table ----------
  function renderDtrTable() {
    const tbody = document.getElementById("dtrTableBody");
    const userFilterEl = document.getElementById("dtrUserFilter");
    const periodEl = document.getElementById("dtrPeriodFilter");
    const searchEl = document.getElementById("dtrSearchInput");
    const summaryEl = document.getElementById("dtrTableSummary");
    if (!tbody || !periodEl) return;

    const filterUid = userFilterEl?.value || "all";
    const baseLogs = filterUid === "all" ? state.allLogs : getLogsForUser(filterUid);
    const query = (searchEl?.value || "").trim().toLowerCase();
    let rows = WorkPulseEngine.filterLogsByPeriod(baseLogs, periodEl.value, new Date());
    if (query) {
      rows = rows.filter(l => {
        const u = getUserById(l.userId || "usr_juan");
        const uName = (u?.fullName || "").toLowerCase();
        return (
          uName.includes(query) ||
          (l.date || "").toLowerCase().includes(query) ||
          (l.remarks || "").toLowerCase().includes(query)
        );
      });
    }

    if (summaryEl) summaryEl.textContent = `${rows.length} record(s)`;
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="13" class="empty-state">No DTR records match this filter.</td></tr>`;
      return;
    }

    const now = new Date();
    tbody.innerHTML = rows.map(log => {
      const rowUser = getUserById(log.userId || "usr_juan");
      const rowSettings = getSettingsForUser(rowUser);
      const m = computeUserLogDisplayMetrics(log, rowSettings, now);
      const lateMins = m.lateMins || 0;
      const utMins = m.undertimeMins || 0;
      const syncBadge = log.sync_status === "synced" ? "badge-success" : "badge-warning";
      const statusBadge = m.activeNow
        ? "badge-info"
        : m.status === "Incomplete"
          ? "badge-danger"
          : (m.isHalfDay ? "badge-warning" : "badge-success");
      const dedText = m.deductions > 0 ? `-${WorkPulseEngine.formatCurrency(m.deductions, rowSettings.currency)}` : "—";

      return `
        <tr>
          <td>
            <div style="font-weight:600;">${esc(rowUser ? rowUser.fullName : (log.userId || "Unknown"))}</div>
            <div class="muted" style="font-size:11px;">${esc(log.dayType || "Regular")}</div>
          </td>
          <td>
            <div style="font-weight:700;">${esc(log.date)}</div>
            ${log.remarks ? `<div class="muted" style="font-size:11px; max-width:220px;">${esc(log.remarks)}</div>` : ""}
          </td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.amIn))}</td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.amOut))}</td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.pmIn))}</td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.pmOut))}</td>
          <td class="text-right mono" style="font-size:12px; color:${m.deductions > 0 ? "var(--danger)" : "inherit"};">${esc(dedText)}</td>
          <td class="text-right mono" style="font-weight:700;">${m.totalHours.toFixed(2)}h</td>
          <td class="text-right mono">${lateMins || utMins ? `${Math.round(lateMins)}m / ${Math.round(utMins)}m` : "—"}</td>
          <td class="text-right mono" style="font-weight:700;">${WorkPulseEngine.formatCurrency(m.netPay, rowSettings.currency)}</td>
          <td><span class="badge ${statusBadge}">${esc(m.status)}</span></td>
          <td><span class="badge ${syncBadge}">${log.sync_status === "synced" ? "Synced" : "Local"}</span></td>
          <td class="text-right no-print">
            <button type="button" class="btn btn-sm" data-edit-dtr="${esc(log.id)}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-dtr="${esc(log.id)}">Del</button>
          </td>
        </tr>
      `;
    }).join("");
  }

  // ---------- Admin Salary, Payroll & Payouts ----------
  function renderSalaryView() {
    const settings = getActiveSettings();
    const period = document.getElementById("payrollPeriodSelect")?.value || "month";
    const scopedAdj = getScopedAdjustments();
    const payroll = WorkPulseEngine.computePayroll(getScopedLogs(), scopedAdj, settings, period, new Date());
    const cur = settings.currency;
    const bal = computeUserBalance(state.activeUserId, new Date());

    document.getElementById("payrollEmployeeSubtitle").textContent =
      `${settings.employeeName} (${settings.position || "Staff"}) • ${payroll.daysCount} day(s) in period`;

    document.getElementById("adminUnpaidBadge").textContent = `Unpaid Balance: ${WorkPulseEngine.formatCurrency(bal.unpaidBalance, cur)}`;

    const totalLU = Math.round((payroll.totalLateMins || 0) + (payroll.totalUndertimeMins || 0));
    document.getElementById("payrollBreakdownLines").innerHTML = `
      <div class="payroll-line"><span>Basic Salary (${payroll.daysCount} day(s) • Half-day: ${WorkPulseEngine.formatCurrency(settings.halfDayRate ?? 200, cur)})</span><strong class="mono">${WorkPulseEngine.formatCurrency(payroll.regularPay, cur)}</strong></div>
      <div class="payroll-line"><span>Allowances / Bonuses</span><strong class="mono" style="color:var(--success);">+${WorkPulseEngine.formatCurrency(payroll.extraEarnings, cur)}</strong></div>
      <div class="payroll-line" style="font-weight:700;"><span>Gross Earnings</span><strong class="mono">${WorkPulseEngine.formatCurrency(payroll.grossPay, cur)}</strong></div>
      <div class="payroll-line"><span>Late/Undertime Deduction (${totalLU} min @ ${WorkPulseEngine.formatCurrency(WorkPulseEngine.getRates(settings).perMinuteRate, cur)}/min)</span><strong class="mono" style="color:var(--danger);">-${WorkPulseEngine.formatCurrency(payroll.attendanceDeductions, cur)}</strong></div>
      <div class="payroll-line"><span>Fixed Deductions</span><strong class="mono" style="color:var(--danger);">-${WorkPulseEngine.formatCurrency(payroll.fixedDeductions, cur)}</strong></div>
    `;

    document.getElementById("payrollNetTotal").textContent = WorkPulseEngine.formatCurrency(payroll.netPay, cur);

    const chartEl = document.getElementById("payrollVisualChart");
    const total = Math.max(1, payroll.grossPay);
    const netPct = Math.max(0, Math.min(100, (payroll.netPay / total) * 100));
    const dedPct = Math.max(0, Math.min(100, (payroll.fixedDeductions / total) * 100));
    chartEl.innerHTML = `
      <div style="display:flex; height:16px; border-radius:999px; overflow:hidden; background:var(--surface-alt); border:1px solid var(--border);">
        <div style="width:${netPct.toFixed(1)}%; background:#0f766e;"></div>
        <div style="width:${dedPct.toFixed(1)}%; background:#ef4444;"></div>
      </div>
      <div class="flex-between mt-12" style="font-size:12px;">
        <span><strong style="color:#0f766e;">●</strong> Net Take-Home (${netPct.toFixed(1)}%)</span>
        <span><strong style="color:#ef4444;">●</strong> Deductions (${dedPct.toFixed(1)}%)</span>
      </div>
    `;

    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = v;
    };
    setVal("setEmployeeName", settings.employeeName);
    setVal("setPosition", settings.position);
    setVal("setRateMode", settings.rateMode);
    setVal("setRateAmount", settings.rateAmount);
    setVal("setWorkDays", settings.workDaysPerMonth);
    setVal("setStdHours", settings.standardHoursPerDay);
    setVal("setGraceMins", settings.graceMinutes);
    setVal("setHalfDayRate", settings.halfDayRate ?? 200);
    setVal("setAmStart", settings.amStart);
    setVal("setAmEnd", settings.amEnd);
    setVal("setPmStart", settings.pmStart);
    setVal("setPmEnd", settings.pmEnd);

    // Admin Payout History Table
    const payBody = document.getElementById("adminPayoutHistoryBody");
    const payouts = getPayoutsForUser(state.activeUserId);
    if (payouts.length === 0) {
      payBody.innerHTML = `<tr><td colspan="6" class="empty-state">No payouts recorded for this employee yet.</td></tr>`;
    } else {
      const u = getActiveUser();
      payBody.innerHTML = payouts.map(p => `
        <tr>
          <td class="mono">${esc(formatDateTime(p.paidAt))}</td>
          <td>${esc(u ? u.fullName : p.userId)}</td>
          <td>${esc(p.note || "Salary payout")}</td>
          <td>${esc(p.recordedBy || "Admin")}</td>
          <td class="text-right mono" style="font-weight:700; color:var(--success);">${WorkPulseEngine.formatCurrency(p.amount, cur)}</td>
          <td class="text-right no-print">
            <button type="button" class="btn btn-sm btn-danger" data-del-payout="${esc(p.id)}">Del</button>
          </td>
        </tr>
      `).join("");
    }

    // Adjustments Table
    const adjBody = document.getElementById("adjustmentsTableBody");
    if (scopedAdj.length === 0) {
      adjBody.innerHTML = `<tr><td colspan="5" class="empty-state">No allowances or deductions configured.</td></tr>`;
    } else {
      adjBody.innerHTML = scopedAdj.map(a => `
        <tr>
          <td style="font-weight:600;">${esc(a.label)}</td>
          <td><span class="badge ${a.type === "earning" ? "badge-success" : "badge-danger"}">${a.type === "earning" ? "Earning" : "Deduction"}</span></td>
          <td>${esc(a.cutoff === "all" ? "Every Period" : a.cutoff === "month" ? "Full Month" : a.cutoff)}</td>
          <td class="text-right mono" style="font-weight:700;">${WorkPulseEngine.formatCurrency(a.amount, cur)}</td>
          <td class="text-right no-print">
            <button type="button" class="btn btn-sm" data-edit-adj="${esc(a.id)}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-adj="${esc(a.id)}">Del</button>
          </td>
        </tr>
      `).join("");
    }
  }

  // ---------- Admin Work Done ----------
  function renderWorkList() {
    const container = document.getElementById("workListContainer");
    const statusFilter = document.getElementById("workStatusFilter")?.value || "all";
    const query = (document.getElementById("workSearchInput")?.value || "").trim().toLowerCase();
    const label = document.getElementById("workSummaryLabel");
    if (!container) return;

    let items = [...getScopedTasks()];
    if (statusFilter !== "all") items = items.filter(t => t.status === statusFilter);
    if (query) {
      items = items.filter(t =>
        (t.title || "").toLowerCase().includes(query) ||
        (t.category || "").toLowerCase().includes(query) ||
        (t.date || "").toLowerCase().includes(query)
      );
    }

    const totalHours = items.reduce((s, t) => s + (Number(t.hours) || 0), 0);
    if (label) label.textContent = `${items.length} task(s) • ${totalHours.toFixed(1)}h total`;

    if (items.length === 0) {
      container.innerHTML = `<div class="empty-state">No work accomplished entries match this filter.</div>`;
      return;
    }

    container.innerHTML = items.map(t => {
      const badgeClass = t.status === "Completed" ? "badge-success" : t.status === "In Progress" ? "badge-info" : "badge-warning";
      return `
        <div class="task-item">
          <div class="task-main">
            <div class="task-title ${t.status === "Completed" ? "done" : ""}">${esc(t.title)}</div>
            <div class="task-meta">
              <span>${esc(formatDisplayDate(t.date))}</span>
              <span class="badge badge-neutral">${esc(t.category)}</span>
              <span class="badge ${badgeClass}">${esc(t.status)}</span>
              <span>${Number(t.hours || 0).toFixed(2)}h</span>
            </div>
            ${t.notes ? `<div class="task-notes">${esc(t.notes)}</div>` : ""}
          </div>
          <div class="task-actions">
            <button type="button" class="btn btn-sm" data-toggle-task="${esc(t.id)}">${t.status === "Completed" ? "Reopen" : "Complete"}</button>
            <button type="button" class="btn btn-sm" data-edit-task="${esc(t.id)}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-task="${esc(t.id)}">Del</button>
          </div>
        </div>
      `;
    }).join("");
  }

  // ---------- Admin Users Table ----------
  function renderAdminUsersTable() {
    const tbody = document.getElementById("adminUsersTableBody");
    if (!tbody) return;
    const now = new Date();
    tbody.innerHTML = state.users.map(u => {
      const p = u.policy || WorkPulseEngine.DEFAULT_SETTINGS;
      const rates = WorkPulseEngine.getRates(p);
      const bal = computeUserBalance(u.id, now);
      const rateDesc = `${p.rateMode.charAt(0).toUpperCase() + p.rateMode.slice(1)}: ${WorkPulseEngine.formatCurrency(p.rateAmount)}`;
      return `
        <tr>
          <td>
            <div style="font-weight:700;">${esc(u.fullName)}</div>
            <div class="muted" style="font-size:11px;">${esc(u.position || "Staff")}</div>
          </td>
          <td class="mono">${esc(u.username)}</td>
          <td><span class="role-pill ${u.role === "admin" ? "admin" : "user"}">${esc(u.role)}</span></td>
          <td>${esc(rateDesc)}</td>
          <td class="text-right mono" style="font-weight:700;">${WorkPulseEngine.formatCurrency(rates.dailyRate)}</td>
          <td class="text-right mono" style="font-weight:700; color:${bal.unpaidBalance > 0 ? "var(--warning)" : "var(--success)"};">${WorkPulseEngine.formatCurrency(bal.unpaidBalance)}</td>
          <td><span class="badge ${u.status === "active" ? "badge-success" : "badge-danger"}">${esc(u.status)}</span></td>
          <td class="text-right">
            <button type="button" class="btn btn-sm" data-view-dtr-user="${esc(u.id)}">DTR Log</button>
            <button type="button" class="btn btn-sm" data-add-dtr-user="${esc(u.id)}">+ Log</button>
            <button type="button" class="btn btn-primary btn-sm" data-pay-user="${esc(u.id)}">Pay</button>
            <button type="button" class="btn btn-sm" data-edit-user="${esc(u.id)}">Policy</button>
            ${u.id !== state.currentUser?.id ? `<button type="button" class="btn btn-sm btn-danger" data-del-user="${esc(u.id)}">Del</button>` : ""}
          </td>
        </tr>
      `;
    }).join("");
  }

  // ---------- Database View ----------
  function renderDatabaseView() {
    document.getElementById("dbEngineLabel").textContent = WorkPulseDB.getEngineName();
    document.getElementById("dbCountDtr").textContent = state.allLogs.length;
    document.getElementById("dbCountWork").textContent = state.allTasks.length;
    document.getElementById("dbCountQueue").textContent = state.queueCount;
    document.getElementById("dbLastSyncText").textContent = state.lastSyncAt
      ? `Last sync: ${formatDateTime(state.lastSyncAt)}`
      : "No cloud sync run yet";

    const badge = document.getElementById("cloudConfigBadge");
    if (badge) {
      const effectiveCfg = {
        supabaseUrl: state.globalCloud.supabaseUrl || WorkPulseSync.DEFAULT_SUPABASE_URL || "",
        supabaseKey: state.globalCloud.supabaseKey || WorkPulseSync.DEFAULT_SUPABASE_KEY || ""
      };
      const configured = WorkPulseSync.isConfigured(effectiveCfg);
      badge.className = configured ? "badge badge-success" : "badge badge-neutral";
      badge.textContent = configured ? "Cloud Configured (Ready)" : "Offline-Only Mode";
    }
  }

  // ---------- Open Payout Modal Helper ----------
  function openPayoutModalForUser(uid) {
    const u = getUserById(uid);
    if (!u) return;
    const bal = computeUserBalance(uid, new Date());
    document.getElementById("payoutUserId").value = uid;
    document.getElementById("payoutEmployeeName").value = u.fullName;
    document.getElementById("payoutAmount").value = bal.unpaidBalance > 0 ? bal.unpaidBalance.toFixed(2) : "";
    const nowLocal = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    document.getElementById("payoutDate").value =
      `${nowLocal.getFullYear()}-${pad(nowLocal.getMonth() + 1)}-${pad(nowLocal.getDate())}T${pad(nowLocal.getHours())}:${pad(nowLocal.getMinutes())}`;
    document.getElementById("payoutNote").value = "";
    document.getElementById("payoutBalanceHint").textContent =
      `Current unpaid balance: ${WorkPulseEngine.formatCurrency(bal.unpaidBalance)}`;
    openModal("payoutModal");
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    // Login
    document.getElementById("loginForm").addEventListener("submit", (e) => {
      e.preventDefault();
      attemptLogin(document.getElementById("loginUsername").value, document.getElementById("loginPassword").value);
    });
    document.getElementById("btnToggleLoginPw").addEventListener("click", (e) => {
      const inp = document.getElementById("loginPassword");
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      e.currentTarget.textContent = show ? "Hide" : "Show";
    });
    document.querySelectorAll("[data-quick-login]").forEach(btn => {
      btn.addEventListener("click", () => {
        const u = state.users.find(x => x.username === btn.dataset.quickLogin);
        if (!u) return;
        document.getElementById("loginUsername").value = u.username;
        document.getElementById("loginPassword").value = u.password;
        attemptLogin(u.username, u.password);
      });
    });

    document.getElementById("btnLogout").addEventListener("click", logout);

    // User 4-Punch Controls (AM In/Out, PM In/Out) + Remarks
    document.getElementById("btnUserAmIn").addEventListener("click", () => recordUserPunch("amIn"));
    document.getElementById("btnUserAmOut").addEventListener("click", () => recordUserPunch("amOut"));
    document.getElementById("btnUserPmIn").addEventListener("click", () => recordUserPunch("pmIn"));
    document.getElementById("btnUserPmOut").addEventListener("click", () => recordUserPunch("pmOut"));
    document.getElementById("btnUserSaveRemarks").addEventListener("click", saveUserTodayRemarks);

    // Admin Switcher
    document.getElementById("adminUserSwitcher").addEventListener("change", (e) => {
      state.activeUserId = e.target.value;
      renderAll();
    });

    // Tabs
    document.querySelectorAll(".nav-tab").forEach(btn => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
    document.querySelectorAll("[data-goto-tab]").forEach(btn => btn.addEventListener("click", () => switchTab(btn.dataset.gotoTab)));

    // Theme & Sync
    document.getElementById("btnThemeToggle").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      applyTheme(cur === "dark" ? "light" : "dark");
    });
    document.getElementById("btnQuickSync").addEventListener("click", () => runSync(true));
    document.getElementById("btnSyncNowDb").addEventListener("click", () => runSync(true));
    document.getElementById("btnPullCloudDb").addEventListener("click", async () => {
      try {
        const count = await WorkPulseSync.pullFromCloud(getActiveSettings());
        state.lastSyncAt = new Date().toISOString();
        await WorkPulseDB.put("meta", { id: "last_sync", value: state.lastSyncAt });
        await reloadState();
        toast(`Pulled ${count} record(s) from cloud database.`, "success");
      } catch (err) {
        toast(err.message || "Could not pull from cloud database.", "error");
      }
    });

    // Admin Punch
    document.getElementById("btnNextSmartPunch").addEventListener("click", (e) => {
      const slot = e.currentTarget.dataset.nextSlot;
      if (slot) recordAdminPunch(slot);
    });
    document.getElementById("punchSlotsGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-punch]");
      if (btn && !btn.disabled) recordAdminPunch(btn.dataset.punch);
    });

    // Record Payout Modal (Admin)
    document.getElementById("btnOpenPayoutModal").addEventListener("click", () => openPayoutModalForUser(state.activeUserId));
    document.getElementById("payoutModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const uid = document.getElementById("payoutUserId").value;
      const amount = Number(document.getElementById("payoutAmount").value) || 0;
      if (amount <= 0) return;
      const rawDate = document.getElementById("payoutDate").value;
      const paidAt = rawDate ? new Date(rawDate).toISOString() : new Date().toISOString();
      await upsertRecord("payouts", {
        id: WorkPulseDB.generateId("pay"),
        userId: uid,
        amount,
        note: document.getElementById("payoutNote").value.trim() || "Salary payout",
        paidAt,
        recordedBy: state.currentUser.fullName
      });
      closeModal("payoutModal");
      toast(`Payment of ${WorkPulseEngine.formatCurrency(amount)} recorded with timestamp!`, "success");
    });

    document.getElementById("adminPayoutHistoryBody").addEventListener("click", (e) => {
      const delBtn = e.target.closest("[data-del-payout]");
      if (!delBtn) return;
      askConfirm("Delete Payout", "Remove this payment record and restore the amount to unpaid balance?", async () => {
        await deleteRecord("payouts", delBtn.dataset.delPayout);
        toast("Payout record removed.", "info");
      });
    });

    // Quick Work Done
    document.getElementById("quickWorkForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const titleEl = document.getElementById("quickWorkTitle");
      const title = titleEl.value.trim();
      if (!title) return;
      await upsertRecord("work_done", {
        id: WorkPulseDB.generateId("work"),
        userId: state.activeUserId,
        date: WorkPulseEngine.getTodayISO(),
        title,
        category: document.getElementById("quickWorkCategory").value,
        hours: Number(document.getElementById("quickWorkHours").value) || 0,
        status: document.getElementById("quickWorkStatus").value,
        notes: ""
      });
      titleEl.value = "";
      toast("Work accomplished added to database.", "success");
    });

    // Admin DTR
    const dtrUserFilterEl = document.getElementById("dtrUserFilter");
    if (dtrUserFilterEl) dtrUserFilterEl.addEventListener("change", renderDtrTable);
    document.getElementById("dtrPeriodFilter").addEventListener("change", renderDtrTable);
    document.getElementById("dtrSearchInput").addEventListener("input", renderDtrTable);

    const populateDtrUserSelect = (selectedId) => {
      const sel = document.getElementById("dtrUserId");
      if (!sel) return;
      sel.innerHTML = state.users.map(u =>
        `<option value="${esc(u.id)}">${esc(u.fullName)} (${esc(u.role)})</option>`
      ).join("");
      if (selectedId && state.users.some(u => u.id === selectedId)) {
        sel.value = selectedId;
      }
    };

    const updateDtrModalPreview = () => {
      const previewEl = document.getElementById("dtrPayPreviewHint");
      if (!previewEl) return;
      const uid = document.getElementById("dtrUserId").value || state.activeUserId;
      const s = getSettingsForUser(getUserById(uid));
      const draftLog = {
        date: document.getElementById("dtrDate").value,
        dayType: document.getElementById("dtrDayType").value,
        amIn: document.getElementById("dtrAmIn").value,
        amOut: document.getElementById("dtrAmOut").value,
        pmIn: document.getElementById("dtrPmIn").value,
        pmOut: document.getElementById("dtrPmOut").value
      };
      const m = WorkPulseEngine.computeLogMetrics(draftLog, s, null);
      const dedNote = m.deductions > 0
        ? ` • Deduction: -${WorkPulseEngine.formatCurrency(m.deductions, s.currency)}`
        : "";
      const warningNote = m.status === "Incomplete"
        ? " (complete In & Out pair required to earn pay)"
        : "";
      previewEl.innerHTML =
        `<strong>Preview:</strong> <span class="badge ${m.status === "Incomplete" ? "badge-danger" : (m.isHalfDay ? "badge-warning" : "badge-success")}">${esc(m.status)}</span> ` +
        `• Est. Pay: <strong class="mono">${WorkPulseEngine.formatCurrency(m.netPay, s.currency)}</strong>${dedNote}${warningNote}`;
    };

    ["dtrUserId", "dtrDate", "dtrDayType", "dtrAmIn", "dtrAmOut", "dtrPmIn", "dtrPmOut"].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("input", updateDtrModalPreview);
        el.addEventListener("change", updateDtrModalPreview);
      }
    });

    const openDtrModalForUser = (uid, logToEdit = null) => {
      const targetUser = getUserById(uid) || getActiveUser();
      populateDtrUserSelect(targetUser ? targetUser.id : state.activeUserId);
      const delBtn = document.getElementById("btnDeleteDtrInModal");

      if (logToEdit) {
        document.getElementById("dtrModalTitle").textContent = "Edit DTR Log";
        document.getElementById("dtrEditId").value = logToEdit.id;
        document.getElementById("dtrDate").value = logToEdit.date;
        document.getElementById("dtrDayType").value = logToEdit.dayType || "Regular";
        document.getElementById("dtrAmIn").value = logToEdit.amIn || "";
        document.getElementById("dtrAmOut").value = logToEdit.amOut || "";
        document.getElementById("dtrPmIn").value = logToEdit.pmIn || "";
        document.getElementById("dtrPmOut").value = logToEdit.pmOut || "";
        document.getElementById("dtrRemarks").value = logToEdit.remarks || "";
        if (delBtn) delBtn.style.display = "inline-flex";
      } else {
        document.getElementById("dtrModalTitle").textContent = "Add Past / Manual DTR Log";
        document.getElementById("dtrEditId").value = "";
        document.getElementById("dtrDate").value = WorkPulseEngine.getTodayISO();
        document.getElementById("dtrDayType").value = "Regular";
        document.getElementById("dtrAmIn").value = "";
        document.getElementById("dtrAmOut").value = "";
        document.getElementById("dtrPmIn").value = "";
        document.getElementById("dtrPmOut").value = "";
        document.getElementById("dtrRemarks").value = "";
        if (delBtn) delBtn.style.display = "none";
      }
      updateDtrModalPreview();
      openModal("dtrModal");
    };

    const btnDelInModal = document.getElementById("btnDeleteDtrInModal");
    if (btnDelInModal) {
      btnDelInModal.addEventListener("click", () => {
        const editId = document.getElementById("dtrEditId").value;
        if (!editId) return;
        askConfirm("Delete DTR Log", "Are you sure you want to delete this attendance record?", async () => {
          closeModal("dtrModal");
          await deleteRecord("dtr_logs", editId);
          toast("DTR record deleted.", "info");
        });
      });
    }

    document.getElementById("btnDtrPresetFull").addEventListener("click", () => {
      const s = getSettingsForUser(getUserById(document.getElementById("dtrUserId").value));
      document.getElementById("dtrAmIn").value = s.amStart;
      document.getElementById("dtrAmOut").value = s.amEnd;
      document.getElementById("dtrPmIn").value = s.pmStart;
      document.getElementById("dtrPmOut").value = s.pmEnd;
      updateDtrModalPreview();
    });
    document.getElementById("btnDtrPresetPmHalf").addEventListener("click", () => {
      const s = getSettingsForUser(getUserById(document.getElementById("dtrUserId").value));
      document.getElementById("dtrAmIn").value = "";
      document.getElementById("dtrAmOut").value = "";
      document.getElementById("dtrPmIn").value = s.pmStart;
      document.getElementById("dtrPmOut").value = s.pmEnd;
      updateDtrModalPreview();
    });
    document.getElementById("btnDtrPresetAmHalf").addEventListener("click", () => {
      const s = getSettingsForUser(getUserById(document.getElementById("dtrUserId").value));
      document.getElementById("dtrAmIn").value = s.amStart;
      document.getElementById("dtrAmOut").value = s.amEnd;
      document.getElementById("dtrPmIn").value = "";
      document.getElementById("dtrPmOut").value = "";
      updateDtrModalPreview();
    });
    document.getElementById("btnDtrPresetClear").addEventListener("click", () => {
      document.getElementById("dtrAmIn").value = "";
      document.getElementById("dtrAmOut").value = "";
      document.getElementById("dtrPmIn").value = "";
      document.getElementById("dtrPmOut").value = "";
      updateDtrModalPreview();
    });

    document.getElementById("btnAddDtrLog").addEventListener("click", () => {
      const filterUid = document.getElementById("dtrUserFilter")?.value;
      const defaultUid = (filterUid && filterUid !== "all") ? filterUid : state.activeUserId;
      openDtrModalForUser(defaultUid, null);
    });

    const saveDtrRecordFromModal = async (recordId, targetUid, date) => {
      state.activeUserId = targetUid;
      await upsertRecord("dtr_logs", {
        id: recordId,
        userId: targetUid,
        date,
        dayType: document.getElementById("dtrDayType").value,
        amIn: document.getElementById("dtrAmIn").value,
        amOut: document.getElementById("dtrAmOut").value,
        pmIn: document.getElementById("dtrPmIn").value,
        pmOut: document.getElementById("dtrPmOut").value,
        remarks: document.getElementById("dtrRemarks").value.trim()
      });
      closeModal("dtrModal");
      const filterEl = document.getElementById("dtrPeriodFilter");
      if (filterEl && filterEl.value !== "all") {
        const visible = WorkPulseEngine.filterLogsByPeriod([{ date }], filterEl.value, new Date());
        if (visible.length === 0) filterEl.value = "all";
      }
      const userFilterEl = document.getElementById("dtrUserFilter");
      if (userFilterEl && userFilterEl.value !== "all" && userFilterEl.value !== targetUid) {
        userFilterEl.value = targetUid;
      }
      if (state.activeTab !== "dtr") {
        switchTab("dtr");
      } else {
        renderDtrTable();
      }
      const targetName = getUserById(targetUid)?.fullName || "user";
      toast(`DTR log saved for ${targetName} (${date}).`, "success");
    };

    document.getElementById("dtrModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const editId = document.getElementById("dtrEditId").value;
      const targetUid = document.getElementById("dtrUserId").value || state.activeUserId;
      const date = document.getElementById("dtrDate").value;
      const existingSameDate = !editId
        ? state.allLogs.find(l => (l.userId || "usr_juan") === targetUid && l.date === date)
        : null;

      if (existingSameDate) {
        const targetName = getUserById(targetUid)?.fullName || "this employee";
        askConfirm(
          "Overwrite Existing Log?",
          `A DTR log already exists for ${targetName} on ${date}. Replace it with the times you entered?`,
          async () => {
            await saveDtrRecordFromModal(existingSameDate.id, targetUid, date);
          }
        );
        return;
      }

      await saveDtrRecordFromModal(editId || `dtr_${targetUid}_${date}`, targetUid, date);
    });

    document.getElementById("dtrTableBody").addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-dtr]");
      const delBtn = e.target.closest("[data-del-dtr]");
      if (editBtn) {
        const log = state.allLogs.find(l => l.id === editBtn.dataset.editDtr);
        if (!log) return;
        openDtrModalForUser(log.userId || state.activeUserId, log);
      } else if (delBtn) {
        askConfirm("Delete DTR Log", "Are you sure you want to delete this attendance record?", async () => {
          await deleteRecord("dtr_logs", delBtn.dataset.delDtr);
          toast("DTR record deleted.", "info");
        });
      }
    });

    // Salary & Policy
    document.getElementById("payrollPeriodSelect").addEventListener("change", renderSalaryView);
    document.getElementById("settingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const user = getActiveUser();
      if (!user) return;
      const updatedUser = {
        ...user,
        fullName: document.getElementById("setEmployeeName").value.trim() || user.fullName,
        position: document.getElementById("setPosition").value.trim(),
        policy: {
          rateMode: document.getElementById("setRateMode").value,
          rateAmount: Number(document.getElementById("setRateAmount").value) || 0,
          workDaysPerMonth: Number(document.getElementById("setWorkDays").value) || 22,
          standardHoursPerDay: Number(document.getElementById("setStdHours").value) || 8,
          graceMinutes: Number(document.getElementById("setGraceMins").value) || 0,
          halfDayRate: Number(document.getElementById("setHalfDayRate").value) >= 0 ? Number(document.getElementById("setHalfDayRate").value) : 200,
          amStart: document.getElementById("setAmStart").value || "08:00",
          amEnd: document.getElementById("setAmEnd").value || "12:00",
          pmStart: document.getElementById("setPmStart").value || "13:00",
          pmEnd: document.getElementById("setPmEnd").value || "17:00"
        }
      };
      await upsertRecord("users", updatedUser);
      toast(`Salary policy updated for ${updatedUser.fullName}.`, "success");
    });

    // Adjustments
    document.getElementById("btnAddAdjustment").addEventListener("click", () => {
      document.getElementById("adjModalTitle").textContent = "Add Allowance or Deduction";
      document.getElementById("adjEditId").value = "";
      document.getElementById("adjLabel").value = "";
      document.getElementById("adjType").value = "deduction";
      document.getElementById("adjAmount").value = "";
      document.getElementById("adjCutoff").value = "month";
      openModal("adjModal");
    });

    document.getElementById("adjModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      await upsertRecord("adjustments", {
        id: document.getElementById("adjEditId").value || WorkPulseDB.generateId("adj"),
        userId: "all",
        label: document.getElementById("adjLabel").value.trim(),
        type: document.getElementById("adjType").value,
        amount: Number(document.getElementById("adjAmount").value) || 0,
        cutoff: document.getElementById("adjCutoff").value
      });
      closeModal("adjModal");
      toast("Payroll adjustment saved.", "success");
    });

    document.getElementById("adjustmentsTableBody").addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-adj]");
      const delBtn = e.target.closest("[data-del-adj]");
      if (editBtn) {
        const adj = state.allAdjustments.find(a => a.id === editBtn.dataset.editAdj);
        if (!adj) return;
        document.getElementById("adjModalTitle").textContent = "Edit Payroll Item";
        document.getElementById("adjEditId").value = adj.id;
        document.getElementById("adjLabel").value = adj.label;
        document.getElementById("adjType").value = adj.type;
        document.getElementById("adjAmount").value = adj.amount;
        document.getElementById("adjCutoff").value = adj.cutoff || "month";
        openModal("adjModal");
      } else if (delBtn) {
        askConfirm("Delete Item", "Remove this allowance or deduction?", async () => {
          await deleteRecord("adjustments", delBtn.dataset.delAdj);
          toast("Payroll item removed.", "info");
        });
      }
    });

    // Admin Users & Policy Modal
    document.getElementById("btnAddUserModal").addEventListener("click", () => {
      document.getElementById("userModalTitle").textContent = "Add User & Salary Policy";
      document.getElementById("userModalForm").reset();
      document.getElementById("usrEditId").value = "";
      document.getElementById("usrRateMode").value = "daily";
      document.getElementById("usrRateAmount").value = "650";
      document.getElementById("usrWorkDays").value = "22";
      document.getElementById("usrStdHours").value = "8";
      document.getElementById("usrGraceMins").value = "5";
      document.getElementById("usrHalfDayRate").value = "200";
      document.getElementById("usrAmStart").value = "08:00";
      document.getElementById("usrAmEnd").value = "12:00";
      document.getElementById("usrPmStart").value = "13:00";
      document.getElementById("usrPmEnd").value = "17:00";
      openModal("userModal");
    });

    document.getElementById("userModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const editId = document.getElementById("usrEditId").value;
      const username = document.getElementById("usrUsername").value.trim();
      if (state.users.find(u => u.username.toLowerCase() === username.toLowerCase() && u.id !== editId)) {
        toast("Username already exists. Please choose another.", "error");
        return;
      }

      const rec = {
        id: editId || WorkPulseDB.generateId("usr"),
        username,
        password: document.getElementById("usrPassword").value,
        fullName: document.getElementById("usrName").value.trim(),
        position: document.getElementById("usrPosition").value.trim(),
        role: document.getElementById("usrRole").value,
        status: document.getElementById("usrStatus").value,
        policy: {
          rateMode: document.getElementById("usrRateMode").value,
          rateAmount: Number(document.getElementById("usrRateAmount").value) || 0,
          workDaysPerMonth: Number(document.getElementById("usrWorkDays").value) || 22,
          standardHoursPerDay: Number(document.getElementById("usrStdHours").value) || 8,
          graceMinutes: Number(document.getElementById("usrGraceMins").value) || 0,
          halfDayRate: Number(document.getElementById("usrHalfDayRate").value) >= 0 ? Number(document.getElementById("usrHalfDayRate").value) : 200,
          amStart: document.getElementById("usrAmStart").value || "08:00",
          amEnd: document.getElementById("usrAmEnd").value || "12:00",
          pmStart: document.getElementById("usrPmStart").value || "13:00",
          pmEnd: document.getElementById("usrPmEnd").value || "17:00"
        }
      };

      await upsertRecord("users", rec);
      closeModal("userModal");
      toast(`Account & salary policy saved for ${rec.fullName}.`, "success");
    });

    document.getElementById("adminUsersTableBody").addEventListener("click", (e) => {
      const viewDtrBtn = e.target.closest("[data-view-dtr-user]");
      const addDtrBtn = e.target.closest("[data-add-dtr-user]");
      const payBtn = e.target.closest("[data-pay-user]");
      const editBtn = e.target.closest("[data-edit-user]");
      const delBtn = e.target.closest("[data-del-user]");
      if (viewDtrBtn) {
        const uid = viewDtrBtn.dataset.viewDtrUser;
        state.activeUserId = uid;
        const uf = document.getElementById("dtrUserFilter");
        if (uf) uf.value = uid;
        const pf = document.getElementById("dtrPeriodFilter");
        if (pf) pf.value = "all";
        renderAll();
        switchTab("dtr");
      } else if (addDtrBtn) {
        openDtrModalForUser(addDtrBtn.dataset.addDtrUser, null);
      } else if (payBtn) {
        openPayoutModalForUser(payBtn.dataset.payUser);
      } else if (editBtn) {
        const u = getUserById(editBtn.dataset.editUser);
        if (!u) return;
        const p = u.policy || WorkPulseEngine.DEFAULT_SETTINGS;
        document.getElementById("userModalTitle").textContent = "Edit User & Salary Policy";
        document.getElementById("usrEditId").value = u.id;
        document.getElementById("usrName").value = u.fullName;
        document.getElementById("usrPosition").value = u.position || "";
        document.getElementById("usrUsername").value = u.username;
        document.getElementById("usrPassword").value = u.password;
        document.getElementById("usrRole").value = u.role;
        document.getElementById("usrStatus").value = u.status || "active";
        document.getElementById("usrRateMode").value = p.rateMode || "daily";
        document.getElementById("usrRateAmount").value = p.rateAmount ?? 0;
        document.getElementById("usrWorkDays").value = p.workDaysPerMonth || 22;
        document.getElementById("usrStdHours").value = p.standardHoursPerDay || 8;
        document.getElementById("usrGraceMins").value = p.graceMinutes ?? 0;
        document.getElementById("usrHalfDayRate").value = p.halfDayRate ?? 200;
        document.getElementById("usrAmStart").value = p.amStart || "08:00";
        document.getElementById("usrAmEnd").value = p.amEnd || "12:00";
        document.getElementById("usrPmStart").value = p.pmStart || "13:00";
        document.getElementById("usrPmEnd").value = p.pmEnd || "17:00";
        openModal("userModal");
      } else if (delBtn) {
        const id = delBtn.dataset.delUser;
        askConfirm("Delete User", "Remove this user account and salary policy?", async () => {
          if (state.activeUserId === id) state.activeUserId = state.currentUser.id;
          await deleteRecord("users", id);
          toast("User account removed.", "info");
        });
      }
    });

    // Work Done
    document.getElementById("workStatusFilter").addEventListener("change", renderWorkList);
    document.getElementById("workSearchInput").addEventListener("input", renderWorkList);
    document.getElementById("btnAddWorkModal").addEventListener("click", () => {
      document.getElementById("workModalTitle").textContent = "Log Work Done";
      document.getElementById("workEditId").value = "";
      document.getElementById("workDate").value = WorkPulseEngine.getTodayISO();
      document.getElementById("workCategory").value = "Operations";
      document.getElementById("workTitle").value = "";
      document.getElementById("workStatus").value = "Completed";
      document.getElementById("workHours").value = "1";
      document.getElementById("workNotes").value = "";
      openModal("workModal");
    });

    document.getElementById("workModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      await upsertRecord("work_done", {
        id: document.getElementById("workEditId").value || WorkPulseDB.generateId("work"),
        userId: state.activeUserId,
        date: document.getElementById("workDate").value,
        category: document.getElementById("workCategory").value,
        title: document.getElementById("workTitle").value.trim(),
        status: document.getElementById("workStatus").value,
        hours: Number(document.getElementById("workHours").value) || 0,
        notes: document.getElementById("workNotes").value.trim()
      });
      closeModal("workModal");
      toast("Work accomplished saved.", "success");
    });

    const handleWorkClick = async (e) => {
      const toggleBtn = e.target.closest("[data-toggle-task]");
      const editBtn = e.target.closest("[data-edit-task]");
      const delBtn = e.target.closest("[data-del-task]");
      if (toggleBtn) {
        const t = state.allTasks.find(x => x.id === toggleBtn.dataset.toggleTask);
        if (!t) return;
        const nextStatus = t.status === "Completed" ? "In Progress" : "Completed";
        await upsertRecord("work_done", { ...t, status: nextStatus });
        toast(`Task marked as ${nextStatus}.`, "success");
      } else if (editBtn) {
        const t = state.allTasks.find(x => x.id === editBtn.dataset.editTask);
        if (!t) return;
        document.getElementById("workModalTitle").textContent = "Edit Work Done";
        document.getElementById("workEditId").value = t.id;
        document.getElementById("workDate").value = t.date;
        document.getElementById("workCategory").value = t.category || "Operations";
        document.getElementById("workTitle").value = t.title;
        document.getElementById("workStatus").value = t.status || "Completed";
        document.getElementById("workHours").value = t.hours || 0;
        document.getElementById("workNotes").value = t.notes || "";
        openModal("workModal");
      } else if (delBtn) {
        askConfirm("Delete Work Item", "Delete this task entry?", async () => {
          await deleteRecord("work_done", delBtn.dataset.delTask);
          toast("Task deleted.", "info");
        });
      }
    };
    document.getElementById("workListContainer").addEventListener("click", handleWorkClick);
    document.getElementById("dashboardRecentWork").addEventListener("click", handleWorkClick);

    // Exports & Print
    document.getElementById("btnExportDtrCsv").addEventListener("click", () => {
      const csv = WorkPulseEngine.buildDtrCsv(getScopedLogs(), getActiveSettings());
      downloadFile(`workpulse-dtr-${WorkPulseEngine.getTodayISO()}.csv`, csv, "text/csv;charset=utf-8;");
      toast("DTR exported as CSV.", "success");
    });
    document.getElementById("btnExportWorkCsv").addEventListener("click", () => {
      const csv = WorkPulseEngine.buildWorkCsv(getScopedTasks());
      downloadFile(`workpulse-work-${WorkPulseEngine.getTodayISO()}.csv`, csv, "text/csv;charset=utf-8;");
      toast("Work Done log exported as CSV.", "success");
    });

    const triggerPrint = (label) => {
      const s = getActiveSettings();
      document.getElementById("printMeta").textContent = `${s.employeeName} • ${label} • Generated ${new Date().toLocaleString("en-PH")}`;
      window.print();
    };
    document.getElementById("btnPrintDtr").addEventListener("click", () => triggerPrint("Daily Time Record"));
    document.getElementById("btnPrintPayroll").addEventListener("click", () => triggerPrint("Payroll Summary"));
    document.getElementById("btnPrintWork").addEventListener("click", () => triggerPrint("Work Accomplished Report"));

    document.querySelectorAll("[data-close-modal]").forEach(btn => btn.addEventListener("click", () => closeModal(btn.dataset.closeModal)));
    document.querySelectorAll(".modal-backdrop").forEach(b => b.addEventListener("click", (e) => { if (e.target === b) closeModal(b.id); }));
    document.getElementById("btnConfirmProceed").addEventListener("click", async () => {
      closeModal("confirmModal");
      if (typeof state.pendingConfirmAction === "function") {
        const fn = state.pendingConfirmAction;
        state.pendingConfirmAction = null;
        await fn();
      }
    });
  }

  // ---------- Initialize ----------
  async function init() {
    initTheme();
    await WorkPulseDB.open();
    await ensureDefaultUsers();

    const seeded = await WorkPulseDB.get("meta", "seeded");
    const existingLogs = await WorkPulseDB.getAll("dtr_logs");
    if (!seeded && existingLogs.length === 0) {
      await seedSampleData();
    } else {
      await reloadState();
    }

    bindEvents();
    startClock();

    let savedUserId = null;
    try {
      savedUserId = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    } catch (_) {}
    const sessionUser = savedUserId ? state.users.find(u => u.id === savedUserId && u.status === "active") : null;
    if (sessionUser) {
      state.currentUser = sessionUser;
      state.activeUserId = sessionUser.role === "admin"
        ? (state.users.find(x => x.role === "user")?.id || sessionUser.id)
        : sessionUser.id;
      showAppShell();
      runPullSilently();
    } else {
      showLoginScreen();
    }

    WorkPulseSync.onStatusChange((status) => {
      updateNetworkUI(status);
    });

    window.addEventListener("online", () => {
      if (WorkPulseSync.isConfigured(getActiveSettings())) runSync(false);
    });

    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  window.addEventListener("DOMContentLoaded", init);
})();
