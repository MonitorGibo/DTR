/* ============================================================================
   WorkPulse DTR - Calculation & Salary Engine (dtr-engine.js)
   Basic salary only (no OT multiplier), 4 punches/day (AM In/Out, PM In/Out),
   automatic per-minute late/undertime deduction, and flat ₱200 half-day rate.
   ============================================================================ */

const WorkPulseEngine = (() => {
  const DEFAULT_SETTINGS = {
    employeeName: "Juan Dela Cruz",
    position: "Operations Specialist",
    department: "Main Office",
    rateMode: "daily", // "monthly" | "daily" | "hourly"
    rateAmount: 500,
    halfDayRate: 200,
    workDaysPerMonth: 22,
    standardHoursPerDay: 8,
    amStart: "08:00",
    amEnd: "12:00",
    pmStart: "13:00",
    pmEnd: "17:00",
    graceMinutes: 0,
    currency: "₱",
    supabaseUrl: "",
    supabaseKey: ""
  };

  function getRates(settings) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const days = Math.max(1, Number(s.workDaysPerMonth) || 22);
    const hrs = Math.max(1, Number(s.standardHoursPerDay) || 8);
    const amt = Math.max(0, Number(s.rateAmount) || 0);
    const halfDayRate = Number(s.halfDayRate) >= 0 ? Number(s.halfDayRate) : 200;

    let monthlyRate = 0;
    let dailyRate = 0;
    let hourlyRate = 0;

    if (s.rateMode === "monthly") {
      monthlyRate = amt;
      dailyRate = amt / days;
      hourlyRate = dailyRate / hrs;
    } else if (s.rateMode === "daily") {
      dailyRate = amt;
      monthlyRate = amt * days;
      hourlyRate = dailyRate / hrs;
    } else {
      hourlyRate = amt;
      dailyRate = amt * hrs;
      monthlyRate = dailyRate * days;
    }

    return {
      monthlyRate,
      dailyRate,
      hourlyRate,
      perMinuteRate: hourlyRate / 60,
      halfDayRate
    };
  }

  function toMinutes(timeStr) {
    if (!timeStr || !timeStr.includes(":")) return null;
    const parts = timeStr.split(":").map(Number);
    if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
    return parts[0] * 60 + parts[1];
  }

  function formatTime12(timeStr) {
    if (!timeStr) return "--:--";
    const mins = toMinutes(timeStr);
    if (mins === null) return "--:--";
    const h24 = Math.floor(mins / 60) % 24;
    const m = mins % 60;
    const period = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`;
  }

  function getTodayISO(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getCurrentTimeHHMM(dateObj = new Date()) {
    return `${String(dateObj.getHours()).padStart(2, "0")}:${String(dateObj.getMinutes()).padStart(2, "0")}`;
  }

  function formatCurrency(value, currency = "₱") {
    const num = Number(value) || 0;
    return `${currency}${num.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function formatHours(hours) {
    const h = Number(hours) || 0;
    return `${h.toFixed(2)}h`;
  }

  function formatMinutesHuman(mins) {
    const total = Math.max(0, Math.round(Number(mins) || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m}m`;
    return `${h}h ${String(m).padStart(2, "0")}m`;
  }

  function computeLogMetrics(log, settings, liveNow = null) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const rates = getRates(s);
    const isTodayLive = Boolean(liveNow && log.date === getTodayISO(liveNow));
    const nowMinsFloat = isTodayLive
      ? liveNow.getHours() * 60 + liveNow.getMinutes() + liveNow.getSeconds() / 60
      : null;

    const amStartM = toMinutes(s.amStart) ?? 480;
    const amEndM = toMinutes(s.amEnd) ?? 720;
    const pmStartM = toMinutes(s.pmStart) ?? 780;
    const pmEndM = toMinutes(s.pmEnd) ?? 1020;
    const grace = Math.max(0, Number(s.graceMinutes) || 0);

    let regularMins = 0;
    let lateMins = 0;
    let undertimeMins = 0;
    let activeNow = false;
    let amActive = false;
    let pmActive = false;

    const normalizeByPolicy = (raw, targetStartM, targetEndM) => {
      const m = toMinutes(raw);
      if (m === null) return null;
      if (m >= 720 || targetEndM < 720) return m;
      const shifted = m + 720;
      const dist = (val) => {
        if (val >= targetStartM && val <= targetEndM) return 0;
        return Math.min(Math.abs(val - targetStartM), Math.abs(val - targetEndM));
      };
      return dist(shifted) < dist(m) ? shifted : m;
    };

    const amInM = normalizeByPolicy(log.amIn, amStartM, amEndM);
    const amOutM = normalizeByPolicy(log.amOut, amStartM, amEndM);
    const pmInM = normalizeByPolicy(log.pmIn, pmStartM, pmEndM);
    const pmOutM = normalizeByPolicy(log.pmOut, pmStartM, pmEndM);

    if (log.dayType === "Paid Holiday" || log.dayType === "Paid Leave") {
      const paidHrs = Number(s.standardHoursPerDay) || 8;
      return {
        regularMins: paidHrs * 60,
        regularHours: paidHrs,
        otMins: 0,
        otHours: 0,
        totalHours: paidHrs,
        lateMins: 0,
        undertimeMins: 0,
        basePay: rates.dailyRate,
        isHalfDay: false,
        perMinuteRate: rates.perMinuteRate,
        lateDeduction: 0,
        utDeduction: 0,
        regularPay: rates.dailyRate,
        otPay: 0,
        deductions: 0,
        netPay: rates.dailyRate,
        activeNow: false,
        status: log.dayType
      };
    }

    const hasAmComplete = amInM !== null && amOutM !== null && amOutM >= amInM;
    const hasPmComplete = pmInM !== null && pmOutM !== null && pmOutM >= pmInM;

    // Morning (AM) Session
    if (amInM !== null) {
      if (hasAmComplete) {
        if (amInM > amStartM + grace) {
          lateMins += amInM - amStartM;
        }
        regularMins += amOutM - amInM;
        if (amOutM < amEndM) {
          undertimeMins += amEndM - amOutM;
        }
      } else if (amOutM === null && isTodayLive && nowMinsFloat >= amInM) {
        if (amInM > amStartM + grace) {
          lateMins += amInM - amStartM;
        }
        regularMins += Math.min(nowMinsFloat, amEndM) - amInM;
        activeNow = true;
        amActive = true;
      }
    }

    // Afternoon (PM) Session
    if (pmInM !== null) {
      if (hasPmComplete) {
        if (pmInM > pmStartM + grace) {
          lateMins += pmInM - pmStartM;
        }
        regularMins += pmOutM - pmInM;
        if (pmOutM < pmEndM) {
          undertimeMins += pmEndM - pmOutM;
        }
      } else if (pmOutM === null && isTodayLive && nowMinsFloat >= pmInM) {
        if (pmInM > pmStartM + grace) {
          lateMins += pmInM - pmStartM;
        }
        regularMins += Math.min(nowMinsFloat, pmEndM) - pmInM;
        activeNow = true;
        pmActive = true;
      }
    }

    regularMins = Math.max(0, regularMins);
    const regularHours = regularMins / 60;

    // Only count sessions with a complete In/Out pair (or actively clocked in today)
    const countAm = hasAmComplete || amActive;
    const countPm = hasPmComplete || pmActive;
    const isHalfDay = (countAm && !countPm) || (!countAm && countPm);

    // Basic salary only (no OT):
    // Full day (complete AM + PM) = Daily Rate; Half day (complete AM or PM only) = Flat halfDayRate
    // Past/static logs with no complete In/Out pair earn ₱0.00 (Incomplete)
    let basePay = 0;
    if (countAm && countPm) {
      basePay = rates.dailyRate;
    } else if (isHalfDay) {
      basePay = rates.halfDayRate;
    }

    // Automatic per-minute deduction based on employee's rate
    const lateDeduction = basePay > 0 ? lateMins * rates.perMinuteRate : 0;
    const utDeduction = basePay > 0 ? undertimeMins * rates.perMinuteRate : 0;
    const deductions = lateDeduction + utDeduction;
    const netPay = Math.max(0, basePay - deductions);

    let status = "Incomplete";
    if (log.dayType === "Rest Day" && !countAm && !countPm) {
      status = "Rest Day";
    } else if (activeNow) {
      status = !countAm && countPm ? "PM Active" : "Clocked In";
    } else if (hasAmComplete && hasPmComplete) {
      status = lateMins > 0 || undertimeMins > 0 ? "Full Day (L/UT)" : "Full Day";
    } else if (!hasAmComplete && hasPmComplete) {
      status = lateMins > 0 || undertimeMins > 0 ? "PM Half (L/UT)" : "PM Half Day";
    } else if (hasAmComplete && !hasPmComplete) {
      status = lateMins > 0 || undertimeMins > 0 ? "AM Half (L/UT)" : "AM Half Day";
    }

    return {
      regularMins,
      regularHours,
      otMins: 0,
      otHours: 0,
      totalHours: regularHours,
      lateMins: basePay > 0 ? lateMins : 0,
      undertimeMins: basePay > 0 ? undertimeMins : 0,
      basePay,
      isHalfDay,
      perMinuteRate: rates.perMinuteRate,
      lateDeduction,
      utDeduction,
      regularPay: basePay,
      otPay: 0,
      deductions,
      netPay,
      activeNow,
      status
    };
  }

  function filterLogsByPeriod(logs, periodKey, refDate = new Date()) {
    const year = refDate.getFullYear();
    const month = String(refDate.getMonth() + 1).padStart(2, "0");
    const ymPrefix = `${year}-${month}-`;

    if (periodKey === "all") return [...logs];
    if (periodKey === "month") {
      return logs.filter(l => l.date && l.date.startsWith(ymPrefix));
    }
    if (periodKey === "cutoff1") {
      return logs.filter(l => {
        if (!l.date || !l.date.startsWith(ymPrefix)) return false;
        const day = Number(l.date.slice(8, 10));
        return day >= 1 && day <= 15;
      });
    }
    if (periodKey === "cutoff2") {
      return logs.filter(l => {
        if (!l.date || !l.date.startsWith(ymPrefix)) return false;
        const day = Number(l.date.slice(8, 10));
        return day >= 16;
      });
    }
    if (periodKey === "today") {
      const today = getTodayISO(refDate);
      return logs.filter(l => l.date === today);
    }
    return [...logs];
  }

  function computePayroll(logs, adjustments, settings, periodKey = "month", liveNow = new Date()) {
    const filtered = filterLogsByPeriod(logs, periodKey, liveNow);
    let totalRegularHours = 0;
    let totalLateMins = 0;
    let totalUndertimeMins = 0;
    let regularPay = 0;
    let attendanceDeductions = 0;

    filtered.forEach(log => {
      const m = computeLogMetrics(log, settings, liveNow);
      totalRegularHours += m.regularHours;
      totalLateMins += m.lateMins;
      totalUndertimeMins += m.undertimeMins;
      regularPay += m.basePay;
      attendanceDeductions += m.deductions;
    });

    const applicableAdj = (adjustments || []).filter(
      a => a.cutoff === "all" || a.cutoff === periodKey
    );

    const extraEarnings = applicableAdj
      .filter(a => a.type === "earning")
      .reduce((sum, a) => sum + (Number(a.amount) || 0), 0);

    const fixedDeductions = applicableAdj
      .filter(a => a.type === "deduction")
      .reduce((sum, a) => sum + (Number(a.amount) || 0), 0);

    const grossPay = regularPay + extraEarnings;
    const netPay = Math.max(0, grossPay - attendanceDeductions - fixedDeductions);

    return {
      daysCount: filtered.length,
      totalRegularHours,
      totalOtHours: 0,
      totalHours: totalRegularHours,
      totalLateMins,
      totalUndertimeMins,
      regularPay,
      otPay: 0,
      extraEarnings,
      attendanceDeductions,
      fixedDeductions,
      grossPay,
      netPay,
      adjustments: applicableAdj
    };
  }

  function buildDtrCsv(logs, settings) {
    const headers = [
      "Date", "Day Type", "AM In", "AM Out", "PM In", "PM Out",
      "Regular Hrs", "Base Pay", "Late (mins)", "Undertime (mins)",
      "Minute Deduction", "Net Daily Pay", "Status", "Remarks"
    ];
    const sorted = [...logs].sort((a, b) => a.date.localeCompare(b.date));
    const rows = sorted.map(log => {
      const m = computeLogMetrics(log, settings, null);
      return [
        log.date,
        log.dayType || "Regular",
        log.amIn || "",
        log.amOut || "",
        log.pmIn || "",
        log.pmOut || "",
        m.regularHours.toFixed(2),
        m.basePay.toFixed(2),
        Math.round(m.lateMins),
        Math.round(m.undertimeMins),
        m.deductions.toFixed(2),
        m.netPay.toFixed(2),
        m.status,
        log.remarks || ""
      ].map(csvEscape).join(",");
    });
    return [headers.join(","), ...rows].join("\n");
  }

  function buildWorkCsv(tasks) {
    const headers = ["Date", "Title", "Category", "Status", "Hours", "Notes"];
    const sorted = [...tasks].sort((a, b) => b.date.localeCompare(a.date));
    const rows = sorted.map(t =>
      [t.date, t.title, t.category, t.status, Number(t.hours || 0).toFixed(2), t.notes || ""]
        .map(csvEscape)
        .join(",")
    );
    return [headers.join(","), ...rows].join("\n");
  }

  function csvEscape(val) {
    const str = String(val ?? "");
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  return {
    DEFAULT_SETTINGS,
    getRates,
    toMinutes,
    formatTime12,
    getTodayISO,
    getCurrentTimeHHMM,
    formatCurrency,
    formatHours,
    formatMinutesHuman,
    computeLogMetrics,
    filterLogsByPeriod,
    computePayroll,
    buildDtrCsv,
    buildWorkCsv
  };
})();
