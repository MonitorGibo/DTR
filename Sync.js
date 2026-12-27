/* ============================================================================
   WorkPulse DTR - Online / Offline Sync Engine (sync.js)
   Handles network detection, offline sync queue flushing, and optional
   cloud database sync using Supabase REST API (HTTPS).
   ============================================================================ */

const WorkPulseSync = (() => {
  const SUPABASE_SCHEMA_SQL = `-- Run this SQL inside your Supabase SQL Editor to enable online cloud sync
create table if not exists public.dtr_logs (
  id text primary key,
  date text not null,
  am_in text default '',
  am_out text default '',
  pm_in text default '',
  pm_out text default '',
  ot_in text default '',
  ot_out text default '',
  day_type text default 'Regular',
  remarks text default '',
  updated_at timestamptz default now()
);

create table if not exists public.work_done (
  id text primary key,
  date text not null,
  title text not null,
  category text default 'Operations',
  status text default 'Completed',
  hours numeric default 0,
  notes text default '',
  updated_at timestamptz default now()
);

create table if not exists public.dtr_adjustments (
  id text primary key,
  label text not null,
  type text not null,
  amount numeric default 0,
  cutoff text default 'all',
  updated_at timestamptz default now()
);

alter table public.dtr_logs enable row level security;
alter table public.work_done enable row level security;
alter table public.dtr_adjustments enable row level security;`;

  let statusListener = null;
  let isSyncing = false;

  function isOnline() {
    return typeof navigator !== "undefined" ? navigator.onLine : true;
  }

  function onStatusChange(cb) {
    statusListener = cb;
    window.addEventListener("online", () => {
      if (statusListener) statusListener("online");
    });
    window.addEventListener("offline", () => {
      if (statusListener) statusListener("offline");
    });
  }

  function isConfigured(settings) {
    return Boolean(
      settings &&
      settings.supabaseUrl &&
      settings.supabaseUrl.trim().startsWith("https://") &&
      settings.supabaseKey &&
      settings.supabaseKey.trim().length > 12
    );
  }

  function mapToRemotePayload(table, rec) {
    if (table === "dtr_logs") {
      return {
        id: rec.id,
        date: rec.date,
        am_in: rec.amIn || "",
        am_out: rec.amOut || "",
        pm_in: rec.pmIn || "",
        pm_out: rec.pmOut || "",
        ot_in: rec.otIn || "",
        ot_out: rec.otOut || "",
        day_type: rec.dayType || "Regular",
        remarks: rec.remarks || "",
        updated_at: rec.updated_at || new Date().toISOString()
      };
    }
    if (table === "work_done") {
      return {
        id: rec.id,
        date: rec.date,
        title: rec.title,
        category: rec.category || "Operations",
        status: rec.status || "Completed",
        hours: Number(rec.hours || 0),
        notes: rec.notes || "",
        updated_at: rec.updated_at || new Date().toISOString()
      };
    }
    return {
      id: rec.id,
      label: rec.label,
      type: rec.type,
      amount: Number(rec.amount || 0),
      cutoff: rec.cutoff || "all",
      updated_at: rec.updated_at || new Date().toISOString()
    };
  }

  function getRemoteTableName(localTable) {
    return localTable === "adjustments" ? "dtr_adjustments" : localTable;
  }

  async function flushQueue(settings) {
    if (isSyncing) return { synced: 0, remaining: 0, message: "Sync already in progress." };
    const queue = await WorkPulseDB.getAll("sync_queue");
    if (queue.length === 0) {
      return { synced: 0, remaining: 0, message: "All records are already up to date." };
    }

    if (!isOnline()) {
      return {
        synced: 0,
        remaining: queue.length,
        message: "Device is offline. Changes remain safely queued in local database."
      };
    }

    if (!isConfigured(settings)) {
      return {
        synced: 0,
        remaining: queue.length,
        message: "Cloud database is not configured yet. Records are saved offline and ready to sync once connected."
      };
    }

    isSyncing = true;
    if (statusListener) statusListener("syncing");

    const baseUrl = settings.supabaseUrl.trim().replace(/\/+$/, "");
    const apiKey = settings.supabaseKey.trim();
    const headers = {
      apikey: apiKey,
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates"
    };

    let syncedCount = 0;
    let failedCount = 0;

    try {
      for (const item of queue) {
        const remoteTable = getRemoteTableName(item.table);
        try {
          if (item.action === "delete") {
            const res = await fetch(`${baseUrl}/rest/v1/${remoteTable}?id=eq.${encodeURIComponent(item.record_id)}`, {
              method: "DELETE",
              headers
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
          } else {
            const body = mapToRemotePayload(item.table, item.payload);
            const res = await fetch(`${baseUrl}/rest/v1/${remoteTable}`, {
              method: "POST",
              headers,
              body: JSON.stringify(body)
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);

            // Mark local record as synced
            const existing = await WorkPulseDB.get(item.table, item.record_id);
            if (existing) {
              existing.sync_status = "synced";
              await WorkPulseDB.put(item.table, existing);
            }
          }
          await WorkPulseDB.remove("sync_queue", item.id);
          syncedCount++;
        } catch (_) {
          failedCount++;
        }
      }
    } finally {
      isSyncing = false;
      if (statusListener) statusListener(isOnline() ? "online" : "offline");
    }

    const remaining = (await WorkPulseDB.getAll("sync_queue")).length;
    return {
      synced: syncedCount,
      failed: failedCount,
      remaining,
      message: failedCount > 0
        ? `Synced ${syncedCount} item(s). ${failedCount} item(s) could not reach the cloud database.`
        : `Successfully synced ${syncedCount} pending record(s) to cloud database.`
    };
  }

  async function pullFromCloud(settings) {
    if (!isOnline()) {
      throw new Error("Device is offline. Cannot pull updates right now.");
    }
    if (!isConfigured(settings)) {
      throw new Error("Please enter your Supabase HTTPS URL and Anon Key first.");
    }

    isSyncing = true;
    if (statusListener) statusListener("syncing");
    const baseUrl = settings.supabaseUrl.trim().replace(/\/+$/, "");
    const apiKey = settings.supabaseKey.trim();
    const headers = {
      apikey: apiKey,
      Authorization: `Bearer ${apiKey}`
    };

    try {
      let pulled = 0;
      const logRes = await fetch(`${baseUrl}/rest/v1/dtr_logs?select=*`, { headers });
      if (!logRes.ok) throw new Error(`Failed to fetch dtr_logs (HTTP ${logRes.status})`);
      const remoteLogs = await logRes.json();
      for (const r of remoteLogs) {
        await WorkPulseDB.put("dtr_logs", {
          id: r.id,
          date: r.date,
          amIn: r.am_in || "",
          amOut: r.am_out || "",
          pmIn: r.pm_in || "",
          pmOut: r.pm_out || "",
          otIn: r.ot_in || "",
          otOut: r.ot_out || "",
          dayType: r.day_type || "Regular",
          remarks: r.remarks || "",
          sync_status: "synced",
          updated_at: r.updated_at
        });
        pulled++;
      }

      const workRes = await fetch(`${baseUrl}/rest/v1/work_done?select=*`, { headers });
      if (!workRes.ok) throw new Error(`Failed to fetch work_done (HTTP ${workRes.status})`);
      const remoteWork = await workRes.json();
      for (const w of remoteWork) {
        await WorkPulseDB.put("work_done", {
          id: w.id,
          date: w.date,
          title: w.title,
          category: w.category || "Operations",
          status: w.status || "Completed",
          hours: Number(w.hours || 0),
          notes: w.notes || "",
          sync_status: "synced",
          updated_at: w.updated_at
        });
        pulled++;
      }

      const adjRes = await fetch(`${baseUrl}/rest/v1/dtr_adjustments?select=*`, { headers });
      if (!adjRes.ok) throw new Error(`Failed to fetch dtr_adjustments (HTTP ${adjRes.status})`);
      const remoteAdj = await adjRes.json();
      for (const a of remoteAdj) {
        await WorkPulseDB.put("adjustments", {
          id: a.id,
          label: a.label,
          type: a.type,
          amount: Number(a.amount || 0),
          cutoff: a.cutoff || "all",
          sync_status: "synced",
          updated_at: a.updated_at
        });
        pulled++;
      }

      return pulled;
    } finally {
      isSyncing = false;
      if (statusListener) statusListener(isOnline() ? "online" : "offline");
    }
  }

  return {
    SUPABASE_SCHEMA_SQL,
    isOnline,
    isConfigured,
    onStatusChange,
    flushQueue,
    pullFromCloud
  };
})();