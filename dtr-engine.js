/* ============================================================================
   WorkPulse DTR - Calculation & Salary Engine (dtr-engine.js)
   Handles time parsing, real-time shift earnings ticker, attendance status
   (Late, Undertime, Overtime), payroll computations, and CSV exports.
   ============================================================================ */

const WorkPulseEngine = (() => {
  const DEFAULT_SETTINGS = {
    employeeName: "Juan Dela Cruz",
    position: "Operations Specialist",
    department: "Main Office",
    rateMode: "monthly", // "monthly" | "daily" | "hourly"
    rateAmount: 22000,
    workDaysPerMonth: 22,
    standardHoursPerDay: 8,
    amStart: "08:00",
    amEnd: "12:00",
    pmStart: "13:00",
    pmEnd: "17:00",
    graceMinutes: 5,
    otMultiplier: 1.25,
    currency: "₱",
    supabaseUrl: "",
    supabaseKey: ""
  };

  function getRates(settings) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const days = Math.max(1, Number(s.workDaysPerMonth) || 22);
    const hrs = Math.max(1, Number(s.standardHoursPerDay) || 8);
    const amt = Math.max(0, Number(s.rateAmount) || 0);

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

    return { monthlyRate, dailyRate, hourlyRate, perMinuteRate: hourlyRate / 60 };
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
    const isTodayLive = liveNow && log.date === getTodayISO(liveNow);
    const nowMinsFloat = isTodayLive
      ? liveNow.getHours() * 60 + liveNow.getMinutes() + liveNow.getSeconds() / 60
      : null;

    const amStartM = toMinutes(s.amStart) ?? 480;
    const amEndM = toMinutes(s.amEnd) ?? 720;
    const pmStartM = toMinutes(s.pmStart) ?? 780;
    const pmEndM = toMinutes(s.pmEnd) ?? 1020;
    const grace = Math.max(0, Number(s.graceMinutes) || 0);

    let regularMins = 0;
    let otMins = 0;
    let lateMins = 0;
    let undertimeMins = 0;
    let activeNow = false;

    const amInM = toMinutes(log.amIn);
    const amOutM = toMinutes(log.amOut);
    const pmInM = toMinutes(log.pmIn);
    const pmOutM = toMinutes(log.pmOut);
    const otInM = toMinutes(log.otIn);
    const otOutM = toMinutes(log.otOut);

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
        regularPay: paidHrs * rates.hourlyRate,
        otPay: 0,
        deductions: 0,
        netPay: paidHrs * rates.hourlyRate,
        activeNow: false,
        status: log.dayType
      };
    }

    // AM Session
    if (amInM !== null) {
      if (amInM > amStartM + grace) {
        lateMins += amInM - amStartM;
      }
      if (amOutM !== null && amOutM >= amInM) {
        regularMins += amOutM - amInM;
        if (amOutM < amEndM) {
          undertimeMins += amEndM - amOutM;
        }
      } else if (isTodayLive && nowMinsFloat >= amInM) {
        regularMins += nowMinsFloat - amInM;
        activeNow = true;
      }
    }

    // PM Session
    if (pmInM !== null) {
      if (pmInM > pmStartM + grace) {
        lateMins += pmInM - pmStartM;
      }
      if (pmOutM !== null && pmOutM >= pmInM) {
        regularMins += pmOutM - pmInM;
        if (pmOutM < pmEndM) {
          undertimeMins += pmEndM - pmOutM;
        }
      } else if (isTodayLive && nowMinsFloat >= pmInM) {
        regularMins += nowMinsFloat - pmInM;
        activeNow = true;
      }
    }

    // OT Session
    if (otInM !== null) {
      if (otOutM !== null && otOutM >= otInM) {
        otMins += otOutM - otInM;
      } else if (isTodayLive && nowMinsFloat >= otInM) {
        otMins += nowMinsFloat - otInM;
        activeNow = true;
      }
    }

    const regularHours = regularMins / 60;
    const otHours = otMins / 60;
    const totalHours = regularHours + otHours;

    const regularPay = regularHours * rates.hourlyRate;
    const otPay = otHours * rates.hourlyRate * (Number(s.otMultiplier) || 1.25);
    const lateDeduction = (lateMins / 60) * rates.hourlyRate;
    const utDeduction = (undertimeMins / 60) * rates.hourlyRate;
    const deductions = lateDeduction + utDeduction;
    const netPay = Math.max(0, regularPay + otPay);

    let status = "Incomplete";
    if (activeNow) {
      status = "Clocked In";
    } else if (amInM !== null && amOutM !== null && pmInM !== null && pmOutM !== null) {
      status = lateMins > 0 || undertimeMins > 0 ? "With L/UT" : "Complete";
    } else if ((amInM !== null && amOutM !== null) || (pmInM !== null && pmOutM !== null)) {
      status = "Half Day";
    } else if (otInM !== null && otOutM !== null) {
      status = "OT Only";
    }

    return {
      regularMins,
      regularHours,
      otMins,
      otHours,
      totalHours,
      lateMins,
      undertimeMins,
      regularPay,
      otPay,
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
    let totalOtHours = 0;
    let totalLateMins = 0;
    let totalUndertimeMins = 0;
    let regularPay = 0;
    let otPay = 0;
    let attendanceDeductions = 0;

    filtered.forEach(log => {
      const m = computeLogMetrics(log, settings, liveNow);
      totalRegularHours += m.regularHours;
      totalOtHours += m.otHours;
      totalLateMins += m.lateMins;
      totalUndertimeMins += m.undertimeMins;
      regularPay += m.regularPay;
      otPay += m.otPay;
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

    const grossPay = regularPay + otPay + extraEarnings;
    const netPay = Math.max(0, grossPay - fixedDeductions);

    return {
      daysCount: filtered.length,
      totalRegularHours,
      totalOtHours,
      totalHours: totalRegularHours + totalOtHours,
      totalLateMins,
      totalUndertimeMins,
      regularPay,
      otPay,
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
      "OT In", "OT Out", "Regular Hrs", "OT Hrs", "Late (mins)",
      "Undertime (mins)", "Est. Daily Pay", "Status", "Remarks"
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
        log.otIn || "",
        log.otOut || "",
        m.regularHours.toFixed(2),
        m.otHours.toFixed(2),
        Math.round(m.lateMins),
        Math.round(m.undertimeMins),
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
