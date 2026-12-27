/* ============================================================================
   WorkPulse DTR - Online / Offline Sync Engine (sync.js)
   ----------------------------------------------------------------------------
   STEP 1: Paste your Supabase Project URL and Anon Public Key below if you
           want all devices to automatically connect to your cloud database.
           (Or leave blank and enter them inside Admin -> Database & Sync.)
   ============================================================================ */

const WorkPulseSync = (() => {
  // === PASTE YOUR SUPABASE CREDENTIALS HERE ===
  const DEFAULT_SUPABASE_URL = "https://dxikljzjplxucwfgcraq.supabase.co"; // Example: "https://your-project.supabase.co"
  const DEFAULT_SUPABASE_KEY = "sb_publishable_k6PfVNA29O54ZJEfatRdYA_dv0b-IhV"; // Example: "eyJhbGciOiJIUzI1NiIsInR5cCI6..."
  // ============================================

  const SUPABASE_SCHEMA_SQL = `-- Run this SQL inside your Supabase SQL Editor
create table if not exists public.dtr_logs (
  id text primary key,
  user_id text default 'usr_juan',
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
  user_id text default 'usr_juan',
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
  user_id text default 'all',
  label text not null,
  type text not null,
  amount numeric default 0,
  cutoff text default 'all',
  updated_at timestamptz default now()
);

create table if not exists public.users (
  id text primary key,
  username text unique not null,
  password text not null,
  full_name text not null,
  position text default '',
  role text default 'user',
  status text default 'active',
  policy jsonb default '{}'::jsonb,
  updated_at timestamptz default now()
);

create table if not exists public.payouts (
  id text primary key,
  user_id text not null,
  amount numeric not null default 0,
  note text default '',
  paid_at timestamptz default now(),
  recorded_by text default 'Admin',
  updated_at timestamptz default now()
);

-- Safe upgrade if old tables already exist without user_id
alter table public.dtr_logs add column if not exists user_id text default 'usr_juan';
alter table public.work_done add column if not exists user_id text default 'usr_juan';
alter table public.dtr_adjustments add column if not exists user_id text default 'all';

-- Enable RLS and allow app sync policies (required for anon/public key REST sync)
alter table public.dtr_logs enable row level security;
alter table public.work_done enable row level security;
alter table public.dtr_adjustments enable row level security;
alter table public.users enable row level security;
alter table public.payouts enable row level security;

drop policy if exists "Allow anon all dtr_logs" on public.dtr_logs;
create policy "Allow anon all dtr_logs" on public.dtr_logs for all using (true) with check (true);

drop policy if exists "Allow anon all work_done" on public.work_done;
create policy "Allow anon all work_done" on public.work_done for all using (true) with check (true);

drop policy if exists "Allow anon all dtr_adjustments" on public.dtr_adjustments;
create policy "Allow anon all dtr_adjustments" on public.dtr_adjustments for all using (true) with check (true);

drop policy if exists "Allow anon all users" on public.users;
create policy "Allow anon all users" on public.users for all using (true) with check (true);

drop policy if exists "Allow anon all payouts" on public.payouts;
create policy "Allow anon all payouts" on public.payouts for all using (true) with check (true);`;

  let statusListener = null;
  let isSyncing = false;

  function isOnline() {
    return typeof navigator !== "undefined" ? navigator.onLine : true;
  }

  function onStatusChange(cb) {
    statusListener = cb;
    window.addEventListener("online", () => statusListener && statusListener("online"));
    window.addEventListener("offline", () => statusListener && statusListener("offline"));
  }

  function resolveConfig(settings) {
    const url = (settings?.supabaseUrl || DEFAULT_SUPABASE_URL || "").trim();
    const key = (settings?.supabaseKey || DEFAULT_SUPABASE_KEY || "").trim();
    return { url: url.replace(/\/+$/, ""), key };
  }

  function isConfigured(settings) {
    const { url, key } = resolveConfig(settings);
    return Boolean(url.startsWith("https://") && key.length > 12);
  }

  function getRemoteTableName(localTable) {
    if (localTable === "adjustments") return "dtr_adjustments";
    return localTable; // dtr_logs, work_done, users, payouts
  }

  function mapToRemotePayload(table, rec) {
    if (table === "dtr_logs") {
      return {
        id: rec.id,
        user_id: rec.userId || "usr_juan",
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
        user_id: rec.userId || "usr_juan",
        date: rec.date,
        title: rec.title,
        category: rec.category || "Operations",
        status: rec.status || "Completed",
        hours: Number(rec.hours || 0),
        notes: rec.notes || "",
        updated_at: rec.updated_at || new Date().toISOString()
      };
    }
    if (table === "adjustments") {
      return {
        id: rec.id,
        user_id: rec.userId || "all",
        label: rec.label,
        type: rec.type,
        amount: Number(rec.amount || 0),
        cutoff: rec.cutoff || "all",
        updated_at: rec.updated_at || new Date().toISOString()
      };
    }
    if (table === "users") {
      return {
        id: rec.id,
        username: rec.username,
        password: rec.password,
        full_name: rec.fullName,
        position: rec.position || "",
        role: rec.role || "user",
        status: rec.status || "active",
        policy: rec.policy || {},
        updated_at: rec.updated_at || new Date().toISOString()
      };
    }
    // payouts
    return {
      id: rec.id,
      user_id: rec.userId,
      amount: Number(rec.amount || 0),
      note: rec.note || "",
      paid_at: rec.paidAt || new Date().toISOString(),
      recorded_by: rec.recordedBy || "Admin",
      updated_at: rec.updated_at || new Date().toISOString()
    };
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
        message: "Device is offline. Changes remain safely queued locally."
      };
    }
    if (!isConfigured(settings)) {
      return {
        synced: 0,
        remaining: queue.length,
        message: "Supabase URL and Public Key are not configured yet."
      };
    }

    isSyncing = true;
    if (statusListener) statusListener("syncing");

    const { url, key } = resolveConfig(settings);
    const headers = {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates"
    };

    let syncedCount = 0;
    let failedCount = 0;
    let lastError = "";

    try {
      for (const item of queue) {
        const remoteTable = getRemoteTableName(item.table);
        try {
          if (item.action === "delete") {
            const res = await fetch(`${url}/rest/v1/${remoteTable}?id=eq.${encodeURIComponent(item.record_id)}`, {
              method: "DELETE",
              headers
            });
            if (!res.ok) {
              const errText = await res.text().catch(() => "");
              throw new Error(`${remoteTable} HTTP ${res.status}${errText ? ": " + errText.slice(0, 120) : ""}`);
            }
          } else {
            const body = mapToRemotePayload(item.table, item.payload);
            const res = await fetch(`${url}/rest/v1/${remoteTable}`, {
              method: "POST",
              headers,
              body: JSON.stringify(body)
            });
            if (!res.ok) {
              const errText = await res.text().catch(() => "");
              throw new Error(`${remoteTable} HTTP ${res.status}${errText ? ": " + errText.slice(0, 120) : ""}`);
            }

            const existing = await WorkPulseDB.get(item.table, item.record_id);
            if (existing) {
              existing.sync_status = "synced";
              await WorkPulseDB.put(item.table, existing);
            }
          }
          await WorkPulseDB.remove("sync_queue", item.id);
          syncedCount++;
        } catch (err) {
          failedCount++;
          lastError = err && err.message ? err.message : "Network error";
          console.error("[WorkPulseSync] Failed:", item.table, item.action, item.record_id, err);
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
      lastError,
      message: failedCount > 0
        ? `Synced ${syncedCount}, ${failedCount} failed (${lastError || "check URL/Key/RLS"}).`
        : `Successfully synced ${syncedCount} record(s) to Supabase.`
    };
  }

  async function pullFromCloud(settings) {
    if (!isOnline()) throw new Error("Device is offline. Cannot pull updates right now.");
    if (!isConfigured(settings)) throw new Error("Please configure your Supabase HTTPS URL and Anon Key first.");

    isSyncing = true;
    if (statusListener) statusListener("syncing");
    const { url, key } = resolveConfig(settings);
    const headers = { apikey: key, Authorization: `Bearer ${key}` };

    try {
      let pulled = 0;

      const userRes = await fetch(`${url}/rest/v1/users?select=*`, { headers });
      if (userRes.ok) {
        for (const u of await userRes.json()) {
          await WorkPulseDB.put("users", {
            id: u.id, username: u.username, password: u.password, fullName: u.full_name,
            position: u.position || "", role: u.role || "user", status: u.status || "active",
            policy: u.policy || {}, sync_status: "synced", updated_at: u.updated_at
          });
          pulled++;
        }
      }

      const logRes = await fetch(`${url}/rest/v1/dtr_logs?select=*`, { headers });
      if (!logRes.ok) throw new Error(`Failed to fetch dtr_logs (HTTP ${logRes.status})`);
      for (const r of await logRes.json()) {
        await WorkPulseDB.put("dtr_logs", {
          id: r.id, userId: r.user_id || "usr_juan", date: r.date,
          amIn: r.am_in || "", amOut: r.am_out || "", pmIn: r.pm_in || "", pmOut: r.pm_out || "",
          otIn: r.ot_in || "", otOut: r.ot_out || "", dayType: r.day_type || "Regular",
          remarks: r.remarks || "", sync_status: "synced", updated_at: r.updated_at
        });
        pulled++;
      }

      const workRes = await fetch(`${url}/rest/v1/work_done?select=*`, { headers });
      if (workRes.ok) {
        for (const w of await workRes.json()) {
          await WorkPulseDB.put("work_done", {
            id: w.id, userId: w.user_id || "usr_juan", date: w.date, title: w.title,
            category: w.category || "Operations", status: w.status || "Completed",
            hours: Number(w.hours || 0), notes: w.notes || "",
            sync_status: "synced", updated_at: w.updated_at
          });
          pulled++;
        }
      }

      const adjRes = await fetch(`${url}/rest/v1/dtr_adjustments?select=*`, { headers });
      if (adjRes.ok) {
        for (const a of await adjRes.json()) {
          await WorkPulseDB.put("adjustments", {
            id: a.id, userId: a.user_id || "all", label: a.label, type: a.type,
            amount: Number(a.amount || 0), cutoff: a.cutoff || "all",
            sync_status: "synced", updated_at: a.updated_at
          });
          pulled++;
        }
      }

      const payRes = await fetch(`${url}/rest/v1/payouts?select=*`, { headers });
      if (payRes.ok) {
        for (const p of await payRes.json()) {
          await WorkPulseDB.put("payouts", {
            id: p.id, userId: p.user_id, amount: Number(p.amount || 0),
            note: p.note || "", paidAt: p.paid_at, recordedBy: p.recorded_by || "Admin",
            sync_status: "synced", updated_at: p.updated_at
          });
          pulled++;
        }
      }

      return pulled;
    } finally {
      isSyncing = false;
      if (statusListener) statusListener(isOnline() ? "online" : "offline");
    }
  }

  return {
    DEFAULT_SUPABASE_URL,
    DEFAULT_SUPABASE_KEY,
    SUPABASE_SCHEMA_SQL,
    isOnline,
    isConfigured,
    onStatusChange,
    flushQueue,
    pullFromCloud
  };
})();
