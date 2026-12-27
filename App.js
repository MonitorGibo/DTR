/* ============================================================================
   WorkPulse DTR - Main UI Controller (app.js)
   Coordinates real-time clock, IndexedDB state, UI rendering, charts,
   modals, toasts, print views, CSV/JSON export, and Service Worker setup.
   ============================================================================ */

(() => {
  const state = {
    settings: { ...WorkPulseEngine.DEFAULT_SETTINGS },
    logs: [],
    tasks: [],
    adjustments: [],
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
    { key: "pmOut", label: "PM Out" },
    { key: "otIn", label: "OT In" },
    { key: "otOut", label: "OT Out" }
  ];

  // ---------- Utility Helpers ----------
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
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

  // ---------- Sample Data Seeder (First Run Only) ----------
  function buildSampleData() {
    const today = new Date();
    const mkDate = (offsetDays) => {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays);
      return WorkPulseEngine.getTodayISO(d);
    };

    const logs = [
      { id: "dtr_s1", date: mkDate(-5), amIn: "07:56", amOut: "12:02", pmIn: "12:58", pmOut: "17:04", otIn: "", otOut: "", dayType: "Regular", remarks: "Regular shift", sync_status: "local" },
      { id: "dtr_s2", date: mkDate(-4), amIn: "08:11", amOut: "12:00", pmIn: "13:01", pmOut: "17:00", otIn: "17:15", otOut: "19:15", dayType: "Regular", remarks: "Month-end report OT", sync_status: "local" },
      { id: "dtr_s3", date: mkDate(-3), amIn: "08:00", amOut: "12:01", pmIn: "13:00", pmOut: "17:02", otIn: "", otOut: "", dayType: "Regular", remarks: "On-site operations", sync_status: "local" },
      { id: "dtr_s4", date: mkDate(-2), amIn: "07:54", amOut: "12:00", pmIn: "12:57", pmOut: "16:45", otIn: "", otOut: "", dayType: "Regular", remarks: "Early exit approved", sync_status: "local" },
      { id: "dtr_s5", date: mkDate(-1), amIn: "08:02", amOut: "12:00", pmIn: "13:00", pmOut: "17:10", otIn: "17:15", otOut: "18:45", dayType: "Regular", remarks: "Inventory reconciliation", sync_status: "local" }
    ];

    const tasks = [
      { id: "work_s1", date: mkDate(-1), title: "Reconciled weekly inventory & stock ledger", category: "Operations", status: "Completed", hours: 3.5, notes: "Verified all receipts against database entries.", sync_status: "local" },
      { id: "work_s2", date: mkDate(-2), title: "Prepared accomplishment & payroll summary", category: "Admin", status: "Completed", hours: 4.0, notes: "Submitted summary to finance supervisor.", sync_status: "local" },
      { id: "work_s3", date: mkDate(0), title: "Review daily attendance logs & pending tickets", category: "Technical", status: "In Progress", hours: 1.5, notes: "Checking offline sync queue status.", sync_status: "local" }
    ];

    const adjustments = [
      { id: "adj_s1", label: "SSS Contribution", type: "deduction", amount: 990, cutoff: "month", sync_status: "local" },
      { id: "adj_s2", label: "PhilHealth Contribution", type: "deduction", amount: 550, cutoff: "month", sync_status: "local" },
      { id: "adj_s3", label: "Pag-IBIG Fund", type: "deduction", amount: 200, cutoff: "month", sync_status: "local" },
      { id: "adj_s4", label: "Communication Allowance", type: "earning", amount: 500, cutoff: "month", sync_status: "local" }
    ];

    return { logs, tasks, adjustments };
  }

  async function seedSampleData() {
    const sample = buildSampleData();
    for (const l of sample.logs) await WorkPulseDB.put("dtr_logs", l);
    for (const t of sample.tasks) await WorkPulseDB.put("work_done", t);
    for (const a of sample.adjustments) await WorkPulseDB.put("adjustments", a);
    await WorkPulseDB.put("meta", { id: "seeded", value: true });
    await reloadState();
  }

  // ---------- Database Load & Save ----------
  async function reloadState() {
    const [logs, tasks, adjustments, queue, metaSettings, metaLastSync] = await Promise.all([
      WorkPulseDB.getAll("dtr_logs"),
      WorkPulseDB.getAll("work_done"),
      WorkPulseDB.getAll("adjustments"),
      WorkPulseDB.getAll("sync_queue"),
      WorkPulseDB.get("meta", "settings"),
      WorkPulseDB.get("meta", "last_sync")
    ]);

    state.logs = logs.sort((a, b) => b.date.localeCompare(a.date));
    state.tasks = tasks.sort((a, b) => b.date.localeCompare(a.date));
    state.adjustments = adjustments;
    state.queueCount = queue.length;
    if (metaSettings && metaSettings.value) {
      state.settings = { ...WorkPulseEngine.DEFAULT_SETTINGS, ...metaSettings.value };
    }
    state.lastSyncAt = metaLastSync ? metaLastSync.value : null;

    renderAll();
  }

  async function saveSettings(partial) {
    state.settings = { ...state.settings, ...partial };
    await WorkPulseDB.put("meta", { id: "settings", value: state.settings });
    renderAll();
  }

  async function upsertRecord(table, record) {
    const rec = { ...record, sync_status: "pending", updated_at: new Date().toISOString() };
    const saved = await WorkPulseDB.put(table, rec);
    await WorkPulseDB.enqueueSync(table, "upsert", saved);
    await reloadState();
    // Auto-sync silently if online and configured
    if (WorkPulseSync.isOnline() && WorkPulseSync.isConfigured(state.settings)) {
      runSync(false);
    }
    return saved;
  }

  async function deleteRecord(table, id) {
    await WorkPulseDB.remove(table, id);
    await WorkPulseDB.enqueueSync(table, "delete", { id });
    await reloadState();
    if (WorkPulseSync.isOnline() && WorkPulseSync.isConfigured(state.settings)) {
      runSync(false);
    }
  }

  async function runSync(showToast = true) {
    const res = await WorkPulseSync.flushQueue(state.settings);
    if (res.synced > 0) {
      state.lastSyncAt = new Date().toISOString();
      await WorkPulseDB.put("meta", { id: "last_sync", value: state.lastSyncAt });
    }
    await reloadState();
    if (showToast) {
      const type = res.failed > 0 ? "warning" : res.synced > 0 ? "success" : "info";
      toast(res.message, type);
    }
  }

  // ---------- Network Status & Theme ----------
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
      text.textContent = WorkPulseSync.isConfigured(state.settings) ? "Online (Cloud Ready)" : "Online (Local DB)";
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

  // ---------- Tab Navigation ----------
  function switchTab(tabId) {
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
    if (tabId === "database") renderDatabaseView();
  }

  // ---------- Today's Log & Real-Time Punch ----------
  function getTodayLog() {
    const today = WorkPulseEngine.getTodayISO();
    return state.logs.find(l => l.date === today) || null;
  }

  function getNextPunchSlot(todayLog) {
    if (!todayLog) return PUNCH_SLOTS[0];
    for (const slot of PUNCH_SLOTS) {
      if (!todayLog[slot.key]) return slot;
    }
    return null;
  }

  async function recordPunch(slotKey) {
    const now = new Date();
    const today = WorkPulseEngine.getTodayISO(now);
    const hhmm = WorkPulseEngine.getCurrentTimeHHMM(now);
    const existing = getTodayLog();

    const updated = existing
      ? { ...existing, [slotKey]: hhmm }
      : {
          id: `dtr_${today}`,
          date: today,
          amIn: "",
          amOut: "",
          pmIn: "",
          pmOut: "",
          otIn: "",
          otOut: "",
          dayType: "Regular",
          remarks: "",
          [slotKey]: hhmm
        };

    await upsertRecord("dtr_logs", updated);
    const slotLabel = PUNCH_SLOTS.find(s => s.key === slotKey)?.label || slotKey;
    toast(`${slotLabel} recorded at ${WorkPulseEngine.formatTime12(hhmm)} (Saved locally).`, "success");
  }

  // ---------- Real-Time Clock Tick (Every 1 Second) ----------
  function startClock() {
    if (state.clockTimer) clearInterval(state.clockTimer);
    const tick = () => {
      const now = new Date();
      const dateEl = document.getElementById("liveDateDisplay");
      const timeEl = document.getElementById("liveTimeDisplay");
      if (dateEl) {
        dateEl.textContent = now.toLocaleDateString("en-PH", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric"
        });
      }
      if (timeEl) {
        timeEl.textContent = now.toLocaleTimeString("en-PH", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true
        });
      }
      updateLiveMetricsOnly(now);
    };
    tick();
    state.clockTimer = setInterval(tick, 1000);
  }

  function updateLiveMetricsOnly(now) {
    const todayLog = getTodayLog();
    const earnEl = document.getElementById("liveTodayEarnings");
    const statusEl = document.getElementById("liveShiftStatusText");
    const summaryEl = document.getElementById("todaySummaryLine");
    const kpiTodayHrs = document.getElementById("kpiTodayHours");
    const kpiTodayMeta = document.getElementById("kpiTodayMeta");

    if (!todayLog) {
      if (earnEl) earnEl.textContent = WorkPulseEngine.formatCurrency(0, state.settings.currency);
      if (statusEl) statusEl.textContent = "Not clocked in yet";
      if (summaryEl) summaryEl.textContent = "Today: 0.00h logged • Saved to offline database";
      if (kpiTodayHrs) kpiTodayHrs.textContent = "0.00h";
      if (kpiTodayMeta) kpiTodayMeta.textContent = "No punch logged today";
      return;
    }

    const m = WorkPulseEngine.computeLogMetrics(todayLog, state.settings, now);
    if (earnEl) earnEl.textContent = WorkPulseEngine.formatCurrency(m.netPay, state.settings.currency);
    if (statusEl) {
      statusEl.innerHTML = m.activeNow
        ? `<span style="width:7px;height:7px;border-radius:50%;background:#86efac;display:inline-block;"></span> Counting live in real time`
        : m.status;
    }
    if (summaryEl) {
      summaryEl.textContent = `Today: ${m.totalHours.toFixed(2)}h total • ${m.lateMins > 0 ? `${Math.round(m.lateMins)}m late` : "On time"}`;
    }
    if (kpiTodayHrs) kpiTodayHrs.textContent = WorkPulseEngine.formatHours(m.totalHours);
    if (kpiTodayMeta) kpiTodayMeta.textContent = `${m.regularHours.toFixed(2)}h reg • ${m.otHours.toFixed(2)}h OT`;
  }

  // ---------- Render All Views ----------
  function renderAll() {
    document.getElementById("headerEmployeeLabel").textContent =
      `${state.settings.employeeName || "Employee"} • ${state.settings.position || "DTR & Salary Monitor"}`;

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

    updateNetworkUI(WorkPulseSync.isOnline() ? "online" : "offline");
    renderDashboard();
    renderDtrTable();
    renderSalaryView();
    renderWorkList();
    renderDatabaseView();
  }

  // ---------- Dashboard View ----------
  function renderDashboard() {
    const schedEl = document.getElementById("liveShiftSchedule");
    if (schedEl) {
      schedEl.textContent = `Schedule: ${WorkPulseEngine.formatTime12(state.settings.amStart)}–${WorkPulseEngine.formatTime12(state.settings.amEnd)} / ${WorkPulseEngine.formatTime12(state.settings.pmStart)}–${WorkPulseEngine.formatTime12(state.settings.pmEnd)}`;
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

    // KPIs
    const rates = WorkPulseEngine.getRates(state.settings);
    const payroll = WorkPulseEngine.computePayroll(state.logs, state.adjustments, state.settings, "month", new Date());
    document.getElementById("kpiMonthHours").textContent = WorkPulseEngine.formatHours(payroll.totalHours);
    document.getElementById("kpiMonthDays").textContent = `${payroll.daysCount} day(s) logged`;
    document.getElementById("kpiMonthNetPay").textContent = WorkPulseEngine.formatCurrency(payroll.netPay, state.settings.currency);
    document.getElementById("kpiHourlyRate").textContent = `Rate: ${WorkPulseEngine.formatCurrency(rates.hourlyRate, state.settings.currency)}/hr`;

    const doneCount = state.tasks.filter(t => t.status === "Completed").length;
    document.getElementById("kpiTasksDone").textContent = `${doneCount} / ${state.tasks.length}`;
    document.getElementById("kpiPendingSyncFoot").textContent =
      state.queueCount > 0 ? `${state.queueCount} pending cloud sync` : "All records saved locally";

    updateLiveMetricsOnly(new Date());
    render7DayChart();
    renderRecentWork();
  }

  function render7DayChart() {
    const container = document.getElementById("dashboardBarChart");
    const totalLabel = document.getElementById("chartTotalLabel");
    if (!container) return;

    const today = new Date();
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const iso = WorkPulseEngine.getTodayISO(d);
      const log = state.logs.find(l => l.date === iso);
      const m = log ? WorkPulseEngine.computeLogMetrics(log, state.settings, today) : { totalHours: 0, netPay: 0 };
      days.push({
        label: d.toLocaleDateString("en-PH", { weekday: "short" }),
        hours: m.totalHours,
        pay: m.netPay
      });
    }

    const totalHrs = days.reduce((s, d) => s + d.hours, 0);
    if (totalLabel) totalLabel.textContent = `${totalHrs.toFixed(1)}h total`;

    const maxH = Math.max(8, ...days.map(d => d.hours));
    const width = 460;
    const height = 190;
    const padX = 28;
    const padTop = 24;
    const padBottom = 30;
    const chartH = height - padTop - padBottom;
    const slotW = (width - padX * 2) / days.length;
    const barW = Math.min(34, slotW * 0.56);

    const barsSvg = days.map((d, idx) => {
      const h = (d.hours / maxH) * chartH;
      const x = padX + idx * slotW + (slotW - barW) / 2;
      const y = padTop + chartH - h;
      const fill = d.hours >= Number(state.settings.standardHoursPerDay || 8) ? "#0f766e" : d.hours > 0 ? "#14b8a6" : "#cbd5e1";
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${Math.max(padTop, y).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(3, h).toFixed(1)}" rx="5" fill="${fill}">
            <title>${d.label}: ${d.hours.toFixed(2)}h (${WorkPulseEngine.formatCurrency(d.pay, state.settings.currency)})</title>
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
    const recent = state.tasks.slice(0, 4);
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

  // ---------- DTR Table View ----------
  function renderDtrTable() {
    const tbody = document.getElementById("dtrTableBody");
    const periodEl = document.getElementById("dtrPeriodFilter");
    const searchEl = document.getElementById("dtrSearchInput");
    const summaryEl = document.getElementById("dtrTableSummary");
    if (!tbody || !periodEl) return;

    const query = (searchEl?.value || "").trim().toLowerCase();
    let rows = WorkPulseEngine.filterLogsByPeriod(state.logs, periodEl.value, new Date());
    if (query) {
      rows = rows.filter(l =>
        (l.date || "").toLowerCase().includes(query) ||
        (l.remarks || "").toLowerCase().includes(query) ||
        (l.dayType || "").toLowerCase().includes(query)
      );
    }

    if (summaryEl) summaryEl.textContent = `${rows.length} record(s)`;
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="12" class="empty-state">No DTR records match this filter.</td></tr>`;
      return;
    }

    const now = new Date();
    tbody.innerHTML = rows.map(log => {
      const m = WorkPulseEngine.computeLogMetrics(log, state.settings, now);
      const statusBadge =
        m.status === "Complete" || m.status === "Paid Holiday" || m.status === "Paid Leave"
          ? "badge-success"
          : m.status === "Clocked In"
          ? "badge-info"
          : m.status === "With L/UT"
          ? "badge-warning"
          : "badge-neutral";
      const syncBadge = log.sync_status === "synced" ? "badge-success" : "badge-warning";
      const syncText = log.sync_status === "synced" ? "Synced" : "Local";
      const lateUtText =
        m.lateMins > 0 || m.undertimeMins > 0
          ? `${Math.round(m.lateMins)}m / ${Math.round(m.undertimeMins)}m`
          : "—";
      const otText = log.otIn ? `${log.otIn}–${log.otOut || "now"}` : "—";

      return `
        <tr>
          <td>
            <div style="font-weight:700;">${esc(log.date)}</div>
            ${log.remarks ? `<div class="muted" style="font-size:11px;">${esc(log.remarks)}</div>` : ""}
          </td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.amIn))}</td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.amOut))}</td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.pmIn))}</td>
          <td class="mono">${esc(WorkPulseEngine.formatTime12(log.pmOut))}</td>
          <td class="mono" style="font-size:12px;">${esc(otText)}</td>
          <td class="text-right mono" style="font-weight:700;">${m.totalHours.toFixed(2)}h</td>
          <td class="text-right mono">${esc(lateUtText)}</td>
          <td class="text-right mono" style="font-weight:700;">${WorkPulseEngine.formatCurrency(m.netPay, state.settings.currency)}</td>
          <td><span class="badge ${statusBadge}">${esc(m.status)}</span></td>
          <td><span class="badge ${syncBadge}">${syncText}</span></td>
          <td class="text-right no-print">
            <button type="button" class="btn btn-sm" data-edit-dtr="${esc(log.id)}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-dtr="${esc(log.id)}">Del</button>
          </td>
        </tr>
      `;
    }).join("");
  }

  // ---------- Salary & Payroll View ----------
  function renderSalaryView() {
    const period = document.getElementById("payrollPeriodSelect")?.value || "month";
    const payroll = WorkPulseEngine.computePayroll(state.logs, state.adjustments, state.settings, period, new Date());
    const cur = state.settings.currency;

    const sub = document.getElementById("payrollEmployeeSubtitle");
    if (sub) {
      sub.textContent = `${state.settings.employeeName} (${state.settings.position || "Staff"}) • ${payroll.daysCount} day(s) in period`;
    }

    const lines = document.getElementById("payrollBreakdownLines");
    if (lines) {
      lines.innerHTML = `
        <div class="payroll-line">
          <span>Regular Hours (${payroll.totalRegularHours.toFixed(2)}h)</span>
          <strong class="mono">${WorkPulseEngine.formatCurrency(payroll.regularPay, cur)}</strong>
        </div>
        <div class="payroll-line">
          <span>Overtime Pay (${payroll.totalOtHours.toFixed(2)}h @ ${Number(state.settings.otMultiplier || 1.25)}x)</span>
          <strong class="mono">${WorkPulseEngine.formatCurrency(payroll.otPay, cur)}</strong>
        </div>
        <div class="payroll-line">
          <span>Allowances / Bonuses</span>
          <strong class="mono" style="color:var(--success);">+${WorkPulseEngine.formatCurrency(payroll.extraEarnings, cur)}</strong>
        </div>
        <div class="payroll-line" style="font-weight:700;">
          <span>Gross Earnings</span>
          <strong class="mono">${WorkPulseEngine.formatCurrency(payroll.grossPay, cur)}</strong>
        </div>
        <div class="payroll-line">
          <span>Fixed Deductions (SSS, Tax, etc.)</span>
          <strong class="mono" style="color:var(--danger);">-${WorkPulseEngine.formatCurrency(payroll.fixedDeductions, cur)}</strong>
        </div>
        <div class="payroll-line">
          <span class="muted">Ref: Late/UT (${Math.round(payroll.totalLateMins)}m / ${Math.round(payroll.totalUndertimeMins)}m)</span>
          <span class="mono muted">${WorkPulseEngine.formatCurrency(payroll.attendanceDeductions, cur)}</span>
        </div>
      `;
    }

    const netEl = document.getElementById("payrollNetTotal");
    if (netEl) netEl.textContent = WorkPulseEngine.formatCurrency(payroll.netPay, cur);

    // Visual horizontal bar breakdown
    const chartEl = document.getElementById("payrollVisualChart");
    if (chartEl) {
      const total = Math.max(1, payroll.grossPay);
      const netPct = Math.max(0, Math.min(100, (payroll.netPay / total) * 100));
      const dedPct = Math.max(0, Math.min(100, (payroll.fixedDeductions / total) * 100));
      chartEl.innerHTML = `
        <div style="display:flex; height:16px; border-radius:999px; overflow:hidden; background:var(--surface-alt); border:1px solid var(--border);">
          <div style="width:${netPct.toFixed(1)}%; background:#0f766e;" title="Net Pay"></div>
          <div style="width:${dedPct.toFixed(1)}%; background:#ef4444;" title="Deductions"></div>
        </div>
        <div class="flex-between mt-12" style="font-size:12px;">
          <span><strong style="color:#0f766e;">●</strong> Net Take-Home (${netPct.toFixed(1)}%)</span>
          <span><strong style="color:#ef4444;">●</strong> Deductions (${dedPct.toFixed(1)}%)</span>
        </div>
      `;
    }

    // Sync settings form fields
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = v;
    };
    setVal("setEmployeeName", state.settings.employeeName);
    setVal("setPosition", state.settings.position);
    setVal("setRateMode", state.settings.rateMode);
    setVal("setRateAmount", state.settings.rateAmount);
    setVal("setWorkDays", state.settings.workDaysPerMonth);
    setVal("setStdHours", state.settings.standardHoursPerDay);
    setVal("setGraceMins", state.settings.graceMinutes);
    setVal("setOtMultiplier", state.settings.otMultiplier);
    setVal("setAmStart", state.settings.amStart);
    setVal("setAmEnd", state.settings.amEnd);
    setVal("setPmStart", state.settings.pmStart);
    setVal("setPmEnd", state.settings.pmEnd);

    // Adjustments Table
    const adjBody = document.getElementById("adjustmentsTableBody");
    if (adjBody) {
      if (state.adjustments.length === 0) {
        adjBody.innerHTML = `<tr><td colspan="5" class="empty-state">No allowances or deductions added yet.</td></tr>`;
      } else {
        adjBody.innerHTML = state.adjustments.map(a => `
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
  }

  // ---------- Work Done View ----------
  function renderWorkList() {
    const container = document.getElementById("workListContainer");
    const statusFilter = document.getElementById("workStatusFilter")?.value || "all";
    const query = (document.getElementById("workSearchInput")?.value || "").trim().toLowerCase();
    const label = document.getElementById("workSummaryLabel");
    if (!container) return;

    let items = [...state.tasks];
    if (statusFilter !== "all") {
      items = items.filter(t => t.status === statusFilter);
    }
    if (query) {
      items = items.filter(t =>
        (t.title || "").toLowerCase().includes(query) ||
        (t.category || "").toLowerCase().includes(query) ||
        (t.date || "").toLowerCase().includes(query) ||
        (t.notes || "").toLowerCase().includes(query)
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
              <span class="badge ${t.sync_status === "synced" ? "badge-success" : "badge-warning"}">${t.sync_status === "synced" ? "Synced" : "Local"}</span>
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

  // ---------- Database & Sync View ----------
  function renderDatabaseView() {
    document.getElementById("dbEngineLabel").textContent = WorkPulseDB.getEngineName();
    document.getElementById("dbCountDtr").textContent = state.logs.length;
    document.getElementById("dbCountWork").textContent = state.tasks.length;
    document.getElementById("dbCountQueue").textContent = state.queueCount;
    document.getElementById("dbLastSyncText").textContent = state.lastSyncAt
      ? `Last sync: ${new Date(state.lastSyncAt).toLocaleString("en-PH")}`
      : "No cloud sync run yet";

    const sqlBox = document.getElementById("supabaseSqlBox");
    if (sqlBox && !sqlBox.textContent) {
      sqlBox.textContent = WorkPulseSync.SUPABASE_SCHEMA_SQL;
    }

    const urlInput = document.getElementById("cfgSupabaseUrl");
    const keyInput = document.getElementById("cfgSupabaseKey");
    if (urlInput && document.activeElement !== urlInput) urlInput.value = state.settings.supabaseUrl || "";
    if (keyInput && document.activeElement !== keyInput) keyInput.value = state.settings.supabaseKey || "";

    const badge = document.getElementById("cloudConfigBadge");
    if (badge) {
      if (WorkPulseSync.isConfigured(state.settings)) {
        badge.className = "badge badge-success";
        badge.textContent = "Cloud Configured (Ready)";
      } else {
        badge.className = "badge badge-neutral";
        badge.textContent = "Offline-Only Mode";
      }
    }
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    // Tabs
    document.querySelectorAll(".nav-tab").forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll("[data-goto-tab]").forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.gotoTab));
    });

    // Theme Toggle
    document.getElementById("btnThemeToggle").addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      applyTheme(current === "dark" ? "light" : "dark");
    });

    // Sync Buttons
    document.getElementById("btnQuickSync").addEventListener("click", () => runSync(true));
    document.getElementById("btnSyncNowDb").addEventListener("click", () => runSync(true));
    document.getElementById("btnPullCloudDb").addEventListener("click", async () => {
      try {
        const count = await WorkPulseSync.pullFromCloud(state.settings);
        state.lastSyncAt = new Date().toISOString();
        await WorkPulseDB.put("meta", { id: "last_sync", value: state.lastSyncAt });
        await reloadState();
        toast(`Pulled ${count} record(s) from cloud database.`, "success");
      } catch (err) {
        toast(err.message || "Could not pull from cloud database.", "error");
      }
    });

    // Smart Punch & Slot Punches
    document.getElementById("btnNextSmartPunch").addEventListener("click", (e) => {
      const slot = e.currentTarget.dataset.nextSlot;
      if (slot) recordPunch(slot);
    });
    document.getElementById("punchSlotsGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-punch]");
      if (btn && !btn.disabled) recordPunch(btn.dataset.punch);
    });

    // Quick Work Done Form
    document.getElementById("quickWorkForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const titleEl = document.getElementById("quickWorkTitle");
      const title = titleEl.value.trim();
      if (!title) return;
      await upsertRecord("work_done", {
        id: WorkPulseDB.generateId("work"),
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

    // DTR Filters & Actions
    document.getElementById("dtrPeriodFilter").addEventListener("change", renderDtrTable);
    document.getElementById("dtrSearchInput").addEventListener("input", renderDtrTable);
    document.getElementById("btnAddDtrLog").addEventListener("click", () => {
      document.getElementById("dtrModalTitle").textContent = "Add DTR Log";
      document.getElementById("dtrEditId").value = "";
      document.getElementById("dtrDate").value = WorkPulseEngine.getTodayISO();
      document.getElementById("dtrDayType").value = "Regular";
      document.getElementById("dtrAmIn").value = state.settings.amStart;
      document.getElementById("dtrAmOut").value = state.settings.amEnd;
      document.getElementById("dtrPmIn").value = state.settings.pmStart;
      document.getElementById("dtrPmOut").value = state.settings.pmEnd;
      document.getElementById("dtrOtIn").value = "";
      document.getElementById("dtrOtOut").value = "";
      document.getElementById("dtrRemarks").value = "";
      openModal("dtrModal");
    });

    document.getElementById("dtrModalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const editId = document.getElementById("dtrEditId").value;
      const date = document.getElementById("dtrDate").value;
      await upsertRecord("dtr_logs", {
        id: editId || `dtr_${date}`,
        date,
        dayType: document.getElementById("dtrDayType").value,
        amIn: document.getElementById("dtrAmIn").value,
        amOut: document.getElementById("dtrAmOut").value,
        pmIn: document.getElementById("dtrPmIn").value,
        pmOut: document.getElementById("dtrPmOut").value,
        otIn: document.getElementById("dtrOtIn").value,
        otOut: document.getElementById("dtrOtOut").value,
        remarks: document.getElementById("dtrRemarks").value.trim()
      });
      closeModal("dtrModal");
      toast("DTR record saved.", "success");
    });

    document.getElementById("dtrTableBody").addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-dtr]");
      const delBtn = e.target.closest("[data-del-dtr]");
      if (editBtn) {
        const log = state.logs.find(l => l.id === editBtn.dataset.editDtr);
        if (!log) return;
        document.getElementById("dtrModalTitle").textContent = "Edit DTR Log";
        document.getElementById("dtrEditId").value = log.id;
        document.getElementById("dtrDate").value = log.date;
        document.getElementById("dtrDayType").value = log.dayType || "Regular";
        document.getElementById("dtrAmIn").value = log.amIn || "";
        document.getElementById("dtrAmOut").value = log.amOut || "";
        document.getElementById("dtrPmIn").value = log.pmIn || "";
        document.getElementById("dtrPmOut").value = log.pmOut || "";
        document.getElementById("dtrOtIn").value = log.otIn || "";
        document.getElementById("dtrOtOut").value = log.otOut || "";
        document.getElementById("dtrRemarks").value = log.remarks || "";
        openModal("dtrModal");
      } else if (delBtn) {
        const id = delBtn.dataset.delDtr;
        askConfirm("Delete DTR Log", "Are you sure you want to delete this attendance record?", async () => {
          await deleteRecord("dtr_logs", id);
          toast("DTR record deleted.", "info");
        });
      }
    });

    // Salary & Settings
    document.getElementById("payrollPeriodSelect").addEventListener("change", renderSalaryView);
    document.getElementById("settingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveSettings({
        employeeName: document.getElementById("setEmployeeName").value.trim() || "Employee",
        position: document.getElementById("setPosition").value.trim(),
        rateMode: document.getElementById("setRateMode").value,
        rateAmount: Number(document.getElementById("setRateAmount").value) || 0,
        workDaysPerMonth: Number(document.getElementById("setWorkDays").value) || 22,
        standardHoursPerDay: Number(document.getElementById("setStdHours").value) || 8,
        graceMinutes: Number(document.getElementById("setGraceMins").value) || 0,
        otMultiplier: Number(document.getElementById("setOtMultiplier").value) || 1.25,
        amStart: document.getElementById("setAmStart").value || "08:00",
        amEnd: document.getElementById("setAmEnd").value || "12:00",
        pmStart: document.getElementById("setPmStart").value || "13:00",
        pmEnd: document.getElementById("setPmEnd").value || "17:00"
      });
      toast("Salary and schedule settings updated.", "success");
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
      const editId = document.getElementById("adjEditId").value;
      await upsertRecord("adjustments", {
        id: editId || WorkPulseDB.generateId("adj"),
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
        const adj = state.adjustments.find(a => a.id === editBtn.dataset.editAdj);
        if (!adj) return;
        document.getElementById("adjModalTitle").textContent = "Edit Payroll Item";
        document.getElementById("adjEditId").value = adj.id;
        document.getElementById("adjLabel").value = adj.label;
        document.getElementById("adjType").value = adj.type;
        document.getElementById("adjAmount").value = adj.amount;
        document.getElementById("adjCutoff").value = adj.cutoff || "month";
        openModal("adjModal");
      } else if (delBtn) {
        const id = delBtn.dataset.delAdj;
        askConfirm("Delete Item", "Remove this allowance or deduction from payroll?", async () => {
          await deleteRecord("adjustments", id);
          toast("Payroll item removed.", "info");
        });
      }
    });

    // Work Done Events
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
      const editId = document.getElementById("workEditId").value;
      await upsertRecord("work_done", {
        id: editId || WorkPulseDB.generateId("work"),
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
        const t = state.tasks.find(x => x.id === toggleBtn.dataset.toggleTask);
        if (!t) return;
        const nextStatus = t.status === "Completed" ? "In Progress" : "Completed";
        await upsertRecord("work_done", { ...t, status: nextStatus });
        toast(`Task marked as ${nextStatus}.`, "success");
      } else if (editBtn) {
        const t = state.tasks.find(x => x.id === editBtn.dataset.editTask);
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
        const id = delBtn.dataset.delTask;
        askConfirm("Delete Work Item", "Are you sure you want to delete this task entry?", async () => {
          await deleteRecord("work_done", id);
          toast("Task deleted.", "info");
        });
      }
    };
    document.getElementById("workListContainer").addEventListener("click", handleWorkClick);
    document.getElementById("dashboardRecentWork").addEventListener("click", handleWorkClick);

    // Exports & Print
    document.getElementById("btnExportDtrCsv").addEventListener("click", () => {
      const csv = WorkPulseEngine.buildDtrCsv(state.logs, state.settings);
      downloadFile(`workpulse-dtr-${WorkPulseEngine.getTodayISO()}.csv`, csv, "text/csv;charset=utf-8;");
      toast("DTR exported as CSV.", "success");
    });
    document.getElementById("btnExportWorkCsv").addEventListener("click", () => {
      const csv = WorkPulseEngine.buildWorkCsv(state.tasks);
      downloadFile(`workpulse-work-${WorkPulseEngine.getTodayISO()}.csv`, csv, "text/csv;charset=utf-8;");
      toast("Work Done log exported as CSV.", "success");
    });

    const triggerPrint = (label) => {
      document.getElementById("printMeta").textContent =
        `${state.settings.employeeName} • ${state.settings.position || "Staff"} • ${label} • Generated ${new Date().toLocaleString("en-PH")}`;
      window.print();
    };
    document.getElementById("btnPrintDtr").addEventListener("click", () => triggerPrint("Daily Time Record"));
    document.getElementById("btnPrintPayroll").addEventListener("click", () => triggerPrint("Payroll Summary"));
    document.getElementById("btnPrintWork").addEventListener("click", () => triggerPrint("Work Accomplished Report"));

    // Cloud Config & Backups
    document.getElementById("cloudConfigForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveSettings({
        supabaseUrl: document.getElementById("cfgSupabaseUrl").value.trim(),
        supabaseKey: document.getElementById("cfgSupabaseKey").value.trim()
      });
      toast("Cloud database configuration saved.", "success");
    });

    document.getElementById("btnExportJson").addEventListener("click", async () => {
      const snap = await WorkPulseDB.exportSnapshot();
      downloadFile(`workpulse-backup-${WorkPulseEngine.getTodayISO()}.json`, JSON.stringify(snap, null, 2), "application/json");
      toast("Full database backup downloaded.", "success");
    });

    document.getElementById("inputImportJson").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        await WorkPulseDB.importSnapshot(data);
        await reloadState();
        toast("Database backup restored successfully.", "success");
      } catch (err) {
        toast("Invalid backup file. Please upload a valid WorkPulse JSON export.", "error");
      } finally {
        e.target.value = "";
      }
    });

    document.getElementById("btnLoadSampleData").addEventListener("click", () => {
      askConfirm("Load Sample Data", "This will add sample DTR logs, work items, and payroll deductions to your local database. Continue?", async () => {
        await seedSampleData();
        toast("Sample data loaded.", "success");
      });
    });

    document.getElementById("btnClearAllData").addEventListener("click", () => {
      askConfirm("Clear All Data", "This permanently erases all local DTR logs, work items, and settings from this browser. Continue?", async () => {
        await WorkPulseDB.clearAll();
        state.settings = { ...WorkPulseEngine.DEFAULT_SETTINGS };
        await reloadState();
        toast("All local data cleared.", "warning");
      });
    });

    document.getElementById("btnCopySql").addEventListener("click", async () => {
      const sql = WorkPulseSync.SUPABASE_SCHEMA_SQL;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(sql);
        } else {
          const ta = document.createElement("textarea");
          ta.value = sql;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        toast("Supabase SQL schema copied to clipboard.", "success");
      } catch (_) {
        toast("Could not copy automatically. Please select and copy the SQL box.", "warning");
      }
    });

    // Modal Close & Confirm
    document.querySelectorAll("[data-close-modal]").forEach(btn => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll(".modal-backdrop").forEach(backdrop => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.getElementById("btnConfirmProceed").addEventListener("click", async () => {
      closeModal("confirmModal");
      if (typeof state.pendingConfirmAction === "function") {
        const fn = state.pendingConfirmAction;
        state.pendingConfirmAction = null;
        await fn();
      }
    });
  }

  // ---------- Initialize Application ----------
  async function init() {
    initTheme();
    await WorkPulseDB.open();

    const seeded = await WorkPulseDB.get("meta", "seeded");
    const existingLogs = await WorkPulseDB.getAll("dtr_logs");
    if (!seeded && existingLogs.length === 0) {
      await seedSampleData();
    } else {
      await reloadState();
    }

    bindEvents();
    startClock();

    WorkPulseSync.onStatusChange((status) => {
      updateNetworkUI(status);
      if (status === "online" && WorkPulseSync.isConfigured(state.settings)) {
        runSync(true);
      }
    });

    // Register Service Worker when served over HTTPS / localhost
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Ignore SW registration failure inside sandboxed previews
      });
    }
  }

  window.addEventListener("DOMContentLoaded", init);
})();