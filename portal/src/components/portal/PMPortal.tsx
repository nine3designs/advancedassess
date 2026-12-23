// mobile layout pass: tracker cards + dashboard stacking
import { Fragment, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, ArrowLeft, ArrowRight, Bell, CalendarDays, Car, Check, ChevronDown, ChevronLeft, ChevronRight, Circle, ClipboardList, Clock, Eye, FileDown, FileText, Flag, FolderOpen, LayoutDashboard, ListTodo, Mail, Menu, Paperclip, Pencil, Play, Plus, Repeat, ShieldCheck, Square, StickyNote, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { downloadInvoicePdf, downloadNotesPdf } from "@/lib/invoice-pdf";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/common";
import { supabase } from "@/integrations/supabase/client";
import { portalAction } from "@/lib/portal.functions";
import { InvoiceDocument, AasTimesheet } from "@/components/portal/InvoiceDocument";
import { effectiveStatus, fmtDate, invoiceTotals, money, type LineItem } from "@/lib/format";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const COLUMNS = [
  { key: "todo", label: "To Do" },
  { key: "doing", label: "In-Progress" },
  { key: "done", label: "Finished" },
] as const;
type ColKey = (typeof COLUMNS)[number]["key"];

export const TAB_ICONS: Record<string, Any> = {
  dashboard: LayoutDashboard,
  board: ClipboardList,
  tasks: ListTodo,
  mytodo: ListTodo,
  weekly: Repeat,
  time: Clock,
  cal: CalendarDays,
  mileage: Car,
  notes: StickyNote,
  cases: FolderOpen,
  tracker: ClipboardList,
  assess: Flag,
  templates: FileText,
};

const londonDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date(iso));

function weekStart(dayKey: string) {
  const d = new Date(dayKey + "T12:00:00Z");
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

function fmtMins(mins: number) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h}h ${r}m`;
  if (h) return `${h}h`;
  return `${r}m`;
}

function hms(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function relDay(iso: string) {
  const day = londonDay(iso);
  const today = londonDay(new Date().toISOString());
  if (day === today) return "Today";
  const yesterday = new Date(Date.now() - 86400000);
  if (day === londonDay(yesterday.toISOString())) return "Yesterday";
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export type Act = (action: Any, success?: string) => Promise<Any | null>;

/* Instantly update the cached portal payload for deletes so the row vanishes the moment it's tapped.
   Returns the patched payload (or null when the action isn't a delete). The real refetch reconciles after. */
export function optimisticPortalPatch(p: Any, action: Any): Any | null {
  if (!p || !action || !action.type) return null;
  const prefs: Any = (p.client?.portal_prefs ?? {});
  const withPrefs = (patch: Any) => ({ ...p, client: { ...(p.client ?? {}), portal_prefs: { ...prefs, ...patch } } });
  const drop = (list: Any, id: Any) => (Array.isArray(list) ? list : []).filter((x: Any) => String(x?.id) !== String(id));
  const casesList = (): Any[] => (Array.isArray(prefs.cases) ? prefs.cases : []);
  const patchCase = (id: Any, fn: (c: Any) => Any) => withPrefs({ cases: casesList().map((c: Any) => (String(c?.id) === String(id) ? fn({ ...c }) : c)) });
  const id = String(action.id ?? "");
  switch (String(action.type)) {
    case "timeDelete": {
      const tc: Any = (prefs.time_cases && typeof prefs.time_cases === "object") ? { ...prefs.time_cases } : null;
      if (tc) delete tc[id];
      const base = { ...p, time: drop(p.time, action.id) };
      return tc ? { ...base, client: { ...p.client, portal_prefs: { ...prefs, time_cases: tc } } } : base;
    }
    case "mileageDelete": return withPrefs({ mileage: drop(prefs.mileage, action.id) });
    case "noteDelete": { const k = action.store === "jerm" ? "jerm_notes" : "sara_notes"; return withPrefs({ [k]: drop(prefs[k], action.id) }); }
    case "natNoteDelete": return withPrefs({ nat_notes: drop(prefs.nat_notes, action.id) });
    case "deleteFile": return { ...p, deliverables: drop(p.deliverables, action.id) };
    case "cardDelete": return { ...p, board: drop(p.board, action.id), archived: drop(p.archived, action.id) };
    case "taskDelete": return { ...p, tasks: drop(p.tasks, action.id) };
    case "caseDelete": return withPrefs({ cases: casesList().filter((c: Any) => String(c?.id) !== id) });
    case "caseNoteDelete": return patchCase(action.id, (c) => ({ ...c, notes: drop(c.notes, action.noteId) }));
    case "caseLogDelete": return patchCase(action.id, (c) => ({ ...c, log: drop(c.log, action.logId) }));
    case "caseQaFileDelete": {
      const slot = action.slot === "final" ? "final" : action.slot === "grammar" ? "grammar" : "interim";
      const kind = action.kind === "amend" ? "amend" : "report";
      return patchCase(action.id, (c) => { const k = `${slot}:${kind}`; const qa = { ...(c.qa ?? {}) }; qa[k] = drop(qa[k], action.fileId); return { ...c, qa }; });
    }
    case "weeklyToggle": {
      const w: Any = (prefs.weekly && typeof prefs.weekly === "object") ? prefs.weekly : {};
      const done: Any = { ...(w.done && typeof w.done === "object" ? w.done : {}) };
      const wk = weekStart(londonDay(new Date().toISOString()));
      const cur: Any = { ...(done[wk] && typeof done[wk] === "object" ? done[wk] : {}) };
      if (action.on) cur[id] = { at: new Date().toISOString(), by: String(action.actor ?? "Sara") };
      else delete cur[id];
      if (Object.keys(cur).length) done[wk] = cur; else delete done[wk];
      return withPrefs({ weekly: { ...w, done } });
    }
    case "weeklyAdd": {
      const w: Any = (prefs.weekly && typeof prefs.weekly === "object") ? prefs.weekly : {};
      const items: Any[] = Array.isArray(w.items) && w.items.length ? [...w.items] : [...WEEKLY_DEFAULTS];
      items.push({ id: `tmp-${Date.now().toString(36)}`, title: String(action.title ?? "").slice(0, 120), assignee: String(action.assignee ?? ""), created_at: new Date().toISOString() });
      return withPrefs({ weekly: { ...w, items } });
    }
    case "weeklyRemove": {
      const w: Any = (prefs.weekly && typeof prefs.weekly === "object") ? prefs.weekly : {};
      const src: Any[] = Array.isArray(w.items) && w.items.length ? w.items : WEEKLY_DEFAULTS;
      const items = src.filter((i: Any) => String(i?.id) !== id);
      const done: Any = { ...(w.done && typeof w.done === "object" ? w.done : {}) };
      for (const k of Object.keys(done)) {
        if (done[k] && typeof done[k] === "object" && done[k][id] !== undefined) { const d = { ...done[k] }; delete d[id]; done[k] = d; }
      }
      return withPrefs({ weekly: { ...w, items, done } });
    }
    default: return null;
  }
}

export function openFileHref(href: string, download?: string) {
  const click = (u: string, target?: string) => {
    const a = document.createElement("a");
    a.href = u;
    if (download) a.download = download;
    if (target) a.target = target;
    a.rel = "noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  if (href.startsWith("data:")) {
    const meta = href.slice(5, href.indexOf(","));
    const mime = meta.split(";")[0] || "application/octet-stream";
    const b64 = href.slice(href.indexOf(",") + 1);
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const u = URL.createObjectURL(new Blob([arr], { type: mime }));
    click(u);
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  } else {
    click(href, "_blank");
  }
}

export function PMPortal({ p, token }: { p: Any; token: string | null }) {
  const act0 = useServerFn(portalAction);
  const qc = useQueryClient();
  const act: Act = async (action, success) => {
    const key = ["portal", token];
    const next = optimisticPortalPatch(qc.getQueryData(key), action);
    if (next) qc.setQueryData(key, next);
    try {
      const r = await act0({ data: { token, action } });
      void qc.invalidateQueries({ queryKey: key });
      if (success) toast.success(success);
      return r;
    } catch (e) {
      if (next) void qc.invalidateQueries({ queryKey: key });
      toast.error((e as Error).message);
      return null;
    }
  };

  const jermTokenKey = String((p.client?.portal_prefs ?? {}).jermaine_token ?? "").trim().toLowerCase();
  const isJermToken = !!token && jermTokenKey !== "" && token.trim().toLowerCase() === jermTokenKey;
  const [viewer, setViewer] = useState<"Sara" | "Natalie" | "Jermaine">(isJermToken ? "Jermaine" : "Sara");
  useEffect(() => {
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const uid = data.session?.user?.id;
        if (!uid) return;
        const { data: isAdmin } = await supabase.rpc("has_role", { _user_id: uid, _role: "admin" });
        if (isAdmin && !isJermToken) setViewer("Natalie");
      } catch { /* stay as client viewer */ }
    })();
  }, []);

  const prefs = p.client.portal_prefs ?? {};
  const NOTIF_RE = /^(added an urgent task|added a task|sent invoice|shared invoice|shared availability)/;
  const notifActs: Any[] = viewer === "Natalie" ? [] : ((p.activity ?? []) as Any[]).filter((a: Any) => String(a.actor) === "Natalie" && NOTIF_RE.test(String(a.message).toLowerCase()));
  const notifSeen = String((prefs as Any).notif_seen ?? "");
  const notifUnread = notifActs.filter((a: Any) => !notifSeen || String(a.created_at) > notifSeen).length;
  const rate = Number(prefs.rate ?? 17);
  const badge = p.client.home_kit?.badge as string | undefined;

  const [tab, setTab] = useState<"dashboard" | "board" | "tasks" | "time" | "cal" | "mileage" | "notes" | "mytodo" | "cases" | "tracker" | "weekly">(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    return ["board", "tasks", "time", "cal", "mileage", "notes", "mytodo", "cases", "tracker", "weekly"].includes(t) ? (t as Any) : "dashboard";
  });
  const [boardAdd, setBoardAdd] = useState(false);
  const [boardAddUrgent, setBoardAddUrgent] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const entries: Any[] = p.time ?? [];
  const cards: Any[] = p.board ?? [];
  const running = entries.find((e: Any) => !e.ended_at);
  const doneEntries = entries.filter((e: Any) => e.ended_at && Number(e.minutes) > 0);
  const unbilled = doneEntries.filter((e: Any) => !e.billed);
  const unbilledMins = unbilled.reduce((s: number, e: Any) => s + Number(e.minutes), 0);

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [running?.id]);

  const stats = useMemo(() => {
    const today = londonDay(new Date().toISOString());
    const thisWeek = weekStart(today);
    const thisMonth = today.slice(0, 7);
    let today_ = 0, week = 0, month = 0;
    for (const e of doneEntries) {
      const day = londonDay(e.started_at ?? e.created_at);
      if (day === today) today_ += Number(e.minutes);
      if (weekStart(day) === thisWeek) week += Number(e.minutes);
      if (day.slice(0, 7) === thisMonth) month += Number(e.minutes);
    }
    if (running) today_ += (Date.now() - Date.parse(running.started_at)) / 60000;
    const open = cards.filter((c: Any) => c.status !== "done").length;
    return { today: today_, week, month, open, thisWeek };
  }, [p.time, p.board, running?.id]);

  const weeks = useMemo(() => {
    const out: { key: string; label: string; mins: number }[] = [];
    const base = new Date(stats.thisWeek + "T12:00:00Z");
    for (let i = 5; i >= 0; i--) {
      const d = new Date(base);
      d.setUTCDate(d.getUTCDate() - i * 7);
      const key = d.toISOString().slice(0, 10);
      let mins = 0;
      for (const e of doneEntries) if (weekStart(londonDay(e.started_at ?? e.created_at)) === key) mins += Number(e.minutes);
      const start = new Date(key + "T12:00:00Z");
      out.push({ key, label: start.toLocaleDateString("en-GB", { weekday: "short", timeZone: "Europe/London" }) + " " + start.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" }), mins });
    }
    return out;
  }, [p.time]);

  const maxWeek = Math.max(60, ...weeks.map((w) => w.mins));

  const tabs = viewer === "Natalie" ? [
    { v: "dashboard", l: "Dashboard" },
    { v: "tasks", l: "My Tasks" },
    { v: "weekly", l: "Weekly Tasks" },
    { v: "cases", l: "Cases" },
    { v: "tracker", l: "Assessment Tracker" },
    { v: "assess", l: "Assessment Process" },
    { v: "board", l: "To-Do Board" },
    { v: "time", l: "Time & Invoices" },
  ] : viewer === "Jermaine" ? [
    { v: "dashboard", l: "Dashboard" },
    { v: "mytodo", l: "My Tasks" },
    { v: "cases", l: "Cases" },
    { v: "tracker", l: "Assessment Tracker" },
    { v: "assess", l: "Assessment Process" },
    { v: "templates", l: "Templates" },
    { v: "time", l: "Time & Invoices" },
    { v: "mileage", l: "Mileage" },
    { v: "notes", l: "Notes" },
  ] : [
    { v: "dashboard", l: "Dashboard" },
    { v: "mytodo", l: "My To Do" },
    { v: "weekly", l: "Weekly Tasks" },
    { v: "cases", l: "Cases" },
    { v: "tracker", l: "Assessment Tracker" },
    { v: "assess", l: "Assessment Process" },
    { v: "board", l: "Tasks Board" },
    { v: "cal", l: "Calendar" },
    { v: "time", l: "Invoices" },
    { v: "mileage", l: "Mileage" },
    { v: "notes", l: "Notes" },
  ];

  const first = (p.client.name ?? "").split(" ")[0] || "there";
  const welcome = viewer === "Natalie" ? "Natalie" : viewer === "Jermaine" ? "Jermaine" : first;

  return (
    <div className="pm">
      <style>{PM_STYLES}</style>

      <aside className={`pm-side ${menuOpen ? "open" : ""}`} aria-label="Portal sections">
        <div className="pm-side-head">
          {badge ? <img src={badge} alt="Advanced Assessment & Solutions" /> : <span className="pm-brand-fallback">AAS</span>}
        </div>
        <nav className="pm-side-nav">
          {tabs.map((t) => {
            const Ic = TAB_ICONS[t.v];
            return (
              <button key={t.v} type="button" onClick={() => { setMenuOpen(false); setTab(t.v as Any); window.scrollTo({ top: 0, behavior: "smooth" }); }} className={`pm-side-item ${t.v === tab ? "active" : ""}`}>
                {Ic ? <Ic className="h-4 w-4 flex-none" /> : null}
                <span>{t.l}</span>
              </button>
            );
          })}
        </nav>
        <div className="pm-side-foot">
          <span className="pm-side-avatar">{(viewer === "Natalie" ? "Natalie" : welcome).slice(0, 1)}</span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{viewer === "Natalie" ? "Natalie" : welcome}</p>
            <p className="text-[11px] text-white/50">{viewer === "Natalie" ? "Admin" : viewer === "Jermaine" ? "Assessor portal" : "Client portal"}</p>
          </div>
        </div>
      </aside>
      {menuOpen && <button type="button" className="pm-scrim" aria-label="Close menu" onClick={() => setMenuOpen(false)} />}
      <div className="pm-content">
        <div className="pm-topbar">
          <button type="button" className="pm-burger" aria-label="Open menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
            <Menu className="h-5 w-5" />
          </button>
          <span className="pm-topbar-title">{tabs.find((t) => t.v === tab)?.l ?? "Dashboard"}</span>
          <span className="pm-topbar-badge">{badge ? <img src={badge} alt="" /> : <span className="pm-brand-fallback">AAS</span>}</span>
        </div>

      <main className="pm-main">
        <header className="mb-6 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[1.65rem] font-semibold tracking-tight md:text-4xl">{viewer === "Natalie" ? "HQ Projects Portal" : "HQ Workspace"}</h1>
            {viewer === "Natalie"
              ? <p className="mt-1 text-[1.65rem] font-semibold tracking-tight text-[var(--pm-orange)] md:text-4xl">Hi, Natalie</p>
              : <p className="mt-1 text-[1.65rem] font-semibold tracking-tight text-[var(--pm-orange)] md:text-4xl">Welcome back, {welcome}</p>}
          </div>
          {viewer !== "Natalie" && (
            <div className="relative flex-none">
              <button type="button" aria-label="Notifications" onClick={() => setNotifOpen((o: boolean) => !o)} className={`pm-notif-btn mt-1${notifUnread > 0 ? " new" : ""}`}>
                <Bell className="h-4 w-4" />
                {notifUnread > 0 && <span className="pm-notif-badge">{notifUnread > 9 ? "9+" : notifUnread}</span>}
              </button>
              {notifOpen && (
                <>
                  <button type="button" aria-label="Close notifications" className="fixed inset-0 z-30 cursor-default" onClick={() => setNotifOpen(false)} />
                  <div className="pm-notif-panel">
                    <div className="flex items-center justify-between gap-2 border-b border-[#e6e8ea] pb-2.5">
                      <p className="text-sm font-semibold text-[#0d1c34]">Notifications</p>
                      {notifUnread > 0 && <button type="button" onClick={async () => { await act({ type: "notifSeen" }); }} className="text-xs font-semibold text-[#f59a2b] hover:underline">Mark all read</button>}
                    </div>
                    {notifActs.length === 0 ? <p className="pmt-empty mt-2">Nothing yet · new tasks, invoices and availability will land here.</p> : (
                      <ul className="mt-1 max-h-80 space-y-0.5 overflow-y-auto">
                        {notifActs.map((a: Any) => {
                          const un = !notifSeen || String(a.created_at) > notifSeen;
                          return (
                            <li key={a.id} className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 ${un ? "bg-[#fff7ec]" : ""}`}>
                              <span className="mt-1.5 h-2 w-2 flex-none rounded-full" style={{ background: un ? "#f59a2b" : "#d6dade" }} />
                              <p className="min-w-0 flex-1 text-xs leading-snug text-[#0d1c34]"><span className="font-semibold">{a.actor === "client" ? "Sara" : a.actor}</span> {a.message}</p>
                              <span className="flex-none pt-0.5 text-[10px] text-[#9aa0a6]">{relDay(a.created_at)}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </header>

        {tab === "dashboard" && viewer === "Jermaine" && (
          <JermDashboard p={p} rate={rate} viewer={viewer} go={setTab} act={act} />
        )}
        {tab === "dashboard" && viewer !== "Jermaine" && (
          <Dashboard p={p} stats={stats} weeks={weeks} maxWeek={maxWeek} rate={rate} unbilledMins={unbilledMins} running={running} viewer={viewer} go={setTab} act={act} onQuickAdd={() => { setBoardAdd(true); setTab("board"); }} onQuickUrgent={() => { setBoardAddUrgent(true); setTab("board"); }} />
        )}
        {tab === "board" && <Board p={p} viewer={viewer} act={act} go={setTab} autoAdd={boardAdd} onAutoAddDone={() => setBoardAdd(false)} autoAddUrgent={boardAddUrgent} onAutoAddUrgentDone={() => setBoardAddUrgent(false)} />}
        {tab === "tasks" && <TasksTab p={p} viewer={viewer} act={act} />}
        {tab === "time" && <TimeTab entries={entries} running={running} unbilledMins={unbilledMins} rate={rate} viewer={viewer} act={act} cards={cards} invoices={p.invoices} files={p.deliverables ?? []} client={p.client} />}
        {tab === "cal" && viewer !== "Natalie" && <CalendarTab avail={(p.client?.portal_prefs?.availability ?? null) as Any} days={(p.client?.portal_prefs?.avail_days ?? null) as Any} />}
        {tab === "mileage" && <MileageTab act={act} drivers={viewer === "Jermaine" ? ["Jermaine"] : undefined} entries={((p.client?.portal_prefs?.mileage ?? []) as Any[])} files={((p.deliverables ?? []) as Any[])} caseOpts={viewer === "Jermaine" ? jermCaseOpts(p.client?.portal_prefs) : undefined} caseNames={viewer === "Jermaine" ? caseNameMap(p.client?.portal_prefs) : undefined} />}
        {tab === "notes" && viewer !== "Natalie" && <NotesTab act={act} jerm={viewer === "Jermaine"} notes={((p.client?.portal_prefs?.[viewer === "Jermaine" ? "jerm_notes" : "sara_notes"] ?? []) as Any[])} />}
        {tab === "mytodo" && viewer !== "Natalie" && <MyTodoTab p={p} viewer={viewer} act={act} />}
        {tab === "weekly" && viewer !== "Jermaine" && <WeeklyTasksTab p={p} viewer={viewer} act={act} />}
        {tab === "cases" && <CasesTab p={p} viewer={viewer} act={act} />}
        {tab === "tracker" && <AssessmentTracker p={p} viewer={viewer} act={act} go={setTab} />}
        {tab === "assess" && <AssessmentsTab />}
        {tab === "templates" && viewer === "Jermaine" && <TemplatesTab saved={((p.client?.portal_prefs?.templates ?? []) as Any[])} />}
      </main>

        <footer className="pm-foot">Advanced Assessment &amp; Solutions · HQ Portal - Crafted by <a href="https://nine3designs.co.uk" target="_blank" rel="noreferrer">Nine3 Designs</a></footer>
      </div>
    </div>
  );
}

/* ---------------- styles ---------------- */

export const PM_STYLES = `
.pm { --pm-navy:#0d1c34; --pm-navy2:#16294a; --pm-orange:#f59a2b; --pm-orange-deep:#d97406; --pm-soft:#eef0f2; --pm-soft2:#e7eaee; --pm-ink:#1f2630; --pm-muted:#5e5e5e; --pm-line:#e6e8ea; }
.pm { color: var(--pm-ink); font-family: 'Poppins', ui-sans-serif, system-ui, sans-serif; }
.pm h1, .pm h2, .pm h3 { font-family: 'Poppins', ui-sans-serif, system-ui, sans-serif; color: var(--pm-ink); font-weight: 600; }
.pm { display: flex; min-height: 100vh; }
.pm .pm-side { position: fixed; top: 0; bottom: 0; left: 0; z-index: 60; width: 15.5rem; display: flex; flex-direction: column; background: linear-gradient(180deg, #0d1c34 0%, #101f3b 100%); border-right: 1px solid rgba(255,255,255,.08); box-shadow: 20px 0 60px rgba(13,28,52,.18); transform: translateX(-105%); transition: transform .28s cubic-bezier(.4,0,.2,1); }
.pm .pm-side.open { transform: none; box-shadow: 30px 0 80px rgba(13,28,52,.45); }
.pm .pm-side-head { display: flex; align-items: center; height: auto; min-height: 4.4rem; padding: 1rem 1.1rem; border-bottom: 1px solid rgba(255,255,255,.08); flex: none; }
.pm .pm-side-head img { height: 4.5rem; width: auto; max-width: 13.4rem; }
.pm .pm-brand-fallback { color: #fff; font-size: .8rem; font-weight: 600; letter-spacing: .08em; }
.pm .pm-side-nav { flex: 1; overflow-y: auto; padding: 1rem .8rem; display: flex; flex-direction: column; gap: .2rem; }
.pm .pm-side-item { position: relative; display: flex; align-items: center; gap: .7rem; border-radius: .8rem; padding: .68rem .9rem; font-size: .875rem; font-weight: 500; color: rgba(255,255,255,.72); transition: background .15s ease, color .15s ease; text-align: left; }
.pm .pm-side-item:hover { color: #fff; background: rgba(255,255,255,.08); }
.pm .pm-side-item.active { color: #fff; background: rgba(255,255,255,.10); box-shadow: inset 0 0 0 1px rgba(255,255,255,.10); }
.pm .pm-side-item.active svg { color: var(--pm-orange); }
.pm .pm-side-item.active::before { content: ""; position: absolute; left: -.8rem; top: 22%; bottom: 22%; width: 3px; border-radius: 999px; background: var(--pm-orange); }
.pm .pm-side-foot { display: flex; align-items: center; gap: .7rem; padding: 1rem 1.1rem 1.2rem; border-top: 1px solid rgba(255,255,255,.08); flex: none; }
.pm .pm-side-avatar { width: 2.3rem; height: 2.3rem; border-radius: 999px; background: var(--pm-orange); color: #3d2400; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; font-size: .9rem; flex: none; }
.pm .pm-content { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.pm .pm-topbar { display: flex; align-items: center; gap: .8rem; position: sticky; top: 0; z-index: 40; background: rgba(255,255,255,.86); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); padding: .7rem 1rem; border-bottom: 1px solid var(--pm-line); }
.pm .pm-topbar-title { font-size: .95rem; font-weight: 600; color: var(--pm-navy); flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pm .pm-topbar-badge { display: inline-flex; align-items: center; background: var(--pm-navy); border-radius: 999px; height: auto; padding: .5rem .9rem; flex: none; }
.pm .pm-topbar-badge img { height: 3.3rem; width: auto; max-width: 360px; }
.pm .pm-burger { display: inline-flex; align-items: center; justify-content: center; width: 2.5rem; height: 2.5rem; border-radius: .9rem; background: var(--pm-navy); color: #fff; border: none; flex: none; cursor: pointer; }
.pm .pm-scrim { position: fixed; inset: 0; z-index: 55; background: rgba(13,28,52,.45); border: none; cursor: pointer; }
.pm .pm-topbar-badge img { height: 2.1rem; }
.pm .pm-topbar-badge { padding: .35rem .6rem; }
.pm .pm-topbar-title { font-size: .86rem; }
@media (min-width: 1024px) {
  .pm .pm-side { transform: none; width: 16rem; }
  .pm .pm-content { padding-left: 16rem; }
  .pm .pm-topbar { display: none; }
  .pm .pm-scrim { display: none; }
}
.pm .pm-dark h2 { color: var(--pm-orange); }
.pm .pm-col { background: linear-gradient(180deg, #ffffff 0%, #f4f6f8 100%); border: 1px solid var(--pm-line); border-top-width: 4px; box-shadow: 0 2px 6px rgba(13,28,52,.05), 0 14px 30px rgba(13,28,52,.07); }
.pm .pm-col:nth-child(1) { border-top-color: #2e9e5b; }
.pm .pm-col:nth-child(2) { border-top-color: var(--pm-orange); }
.pm .pm-col:nth-child(3) { border-top-color: #e5484d; }
.pm .pm-col:nth-child(1) .pm-chip { background: rgba(46,158,91,.14); color: #1d6b3a; }
.pm .pm-col:nth-child(2) .pm-chip { background: rgba(245,154,43,.18); color: #a35803; }
.pm .pm-col:nth-child(3) .pm-chip { background: rgba(229,72,77,.14); color: #a3262b; }
.pm .pm-col .pm-task { box-shadow: 0 1px 2px rgba(13,28,52,.08); }
.pm .pm-main { width: 100%; max-width: 68rem; margin: 0 auto; padding: 1.6rem 1.4rem 0; }
.pm .pm-foot { max-width: 64rem; margin: 0 auto; padding: 2.2rem 1rem 2rem; text-align: center; font-size: .72rem; color: #9aa1a9; }
.pm .pm-card { background: #fff; border-radius: 1.5rem; box-shadow: 0 1px 2px rgba(13,28,52,.04), 0 12px 32px rgba(13,28,52,.06); transition: transform .18s ease, box-shadow .18s ease; }
.pm .pm-card:hover { transform: translateY(-2px); box-shadow: 0 2px 4px rgba(13,28,52,.05), 0 18px 44px rgba(13,28,52,.10); }
.pm .pm-dark { background: var(--pm-navy); border-radius: 1.5rem; color: #fff; box-shadow: 0 16px 40px rgba(13,28,52,.28); }
.pm .pm-dark h2, .pm .pm-dark h3 { color: #fff; }
.pm .pm-tile-icon { width: 2.6rem; height: 2.6rem; display: flex; align-items: center; justify-content: center; border-radius: 1rem; background: rgba(245,154,43,.14); color: var(--pm-orange-deep); flex: none; }
.pm .pm-tile-icon.navy { background: rgba(13,28,52,.06); color: var(--pm-navy); }
.pm .pm-btn { background: var(--pm-navy) !important; color: #fff !important; border-radius: 999px !important; font-weight: 500 !important; font-size: .875rem !important; transition: background .15s ease, transform .15s ease, box-shadow .15s ease !important; }
.pm .pm-btn:hover { background: var(--pm-navy2) !important; transform: translateY(-1px); box-shadow: 0 8px 20px rgba(13,28,52,.25); }
.pm .pm-btn-orange { background: var(--pm-orange) !important; color: #3d2400 !important; border-radius: 999px !important; font-weight: 500 !important; font-size: .875rem !important; transition: background .15s ease, transform .15s ease, box-shadow .15s ease !important; }
.pm .pm-btn-orange:hover { background: var(--pm-orange-deep) !important; color: #fff !important; transform: translateY(-1px); box-shadow: 0 8px 20px rgba(217,116,6,.30); }
.pm .pm-btn:active, .pm .pm-btn-orange:active, .pm .pm-btn-green:active { transform: scale(.97) !important; }
.pm .pm-btn-sm { font-size: .76rem !important; padding-left: .7rem !important; padding-right: .7rem !important; gap: .3rem; }
.pm .pm-filebtn { display: inline-flex; align-items: center; gap: .35rem; border-radius: 999px; border: 1px solid var(--pm-line); background: #fff; color: var(--pm-ink); font-size: .74rem; font-weight: 600; padding: .35rem .85rem; transition: border-color .15s ease, box-shadow .15s ease, color .15s ease; cursor: pointer; }
.pm .pm-filebtn:hover { border-color: var(--pm-orange); color: var(--pm-orange-deep); box-shadow: 0 4px 14px rgba(217,116,6,.16); }
.pm .pm-trow { transition: background .15s ease; }
.pm .pm-trow:hover { background: #f6f8fa; }
@media print {
  body * { visibility: hidden !important; }
  .pm-inv-sheet, .pm-inv-sheet * { visibility: visible !important; }
  .pm-inv-sheet { position: absolute !important; left: 0; top: 0; width: 100%; box-shadow: none !important; }
  .no-print { display: none !important; }
}
.pm .pm-chip { display: inline-flex; align-items: center; gap: .35rem; border-radius: 999px; background: var(--pm-soft2); color: var(--pm-ink); font-size: .72rem; font-weight: 600; padding: .22rem .65rem; white-space: nowrap; }
.pm .pm-chip.orange { background: rgba(245,154,43,.16); color: #a35803; }
.pm .pm-chip.navy { background: var(--pm-navy); color: #fff; }
.pm .pm-chip.line { background: #fff; border: 1px solid var(--pm-line); color: var(--pm-muted); }
.pm .pm-circle { width: 2.4rem; height: 2.4rem; border-radius: 999px; background: #fff; box-shadow: 0 2px 8px rgba(13,28,52,.08); display: inline-flex; align-items: center; justify-content: center; color: var(--pm-muted); transition: color .15s ease; flex: none; }
.pm .pm-circle:hover { color: var(--pm-ink); }
.pm .pm-circle.dark { background: var(--pm-navy); color: #fff; box-shadow: 0 8px 20px rgba(13,28,52,.3); }
.pm .pm-circle.orange { background: rgba(245,154,43,.14); color: var(--pm-orange-deep); }
.pm .pm-notif-btn { position: relative; width: 2.6rem; height: 2.6rem; border-radius: 999px; background: #fff; color: var(--pm-muted); display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--pm-line); box-shadow: 0 2px 10px rgba(13,28,52,.08); transition: all .18s ease; flex: none; }
.pm .pm-notif-btn:hover { color: var(--pm-navy); box-shadow: 0 4px 14px rgba(13,28,52,.14); transform: translateY(-1px); }
.pm .pm-notif-btn.new { background: linear-gradient(135deg, #f7a63f, #e07f0a); border-color: transparent; color: #fff; box-shadow: 0 4px 16px rgba(245,154,43,.42); }
.pm .pm-notif-btn.new:hover { color: #fff; }
.pm .pm-notif-btn.new svg { animation: pm-ring 2.6s ease-in-out infinite; transform-origin: top center; }
@keyframes pm-ring { 0%, 12%, 100% { transform: rotate(0); } 3% { transform: rotate(11deg); } 6% { transform: rotate(-9deg); } 9% { transform: rotate(5deg); } }
.pm .pm-notif-badge { position: absolute; top: -.35rem; right: -.35rem; min-width: 1.15rem; height: 1.15rem; padding: 0 .3rem; border-radius: 999px; background: #fff; color: #d97406; font-size: .62rem; font-weight: 700; line-height: 1; display: inline-flex; align-items: center; justify-content: center; box-shadow: 0 1px 5px rgba(13,28,52,.22); }
.pm .pm-notif-panel { position: absolute; right: 0; top: calc(100% + .55rem); z-index: 40; width: 21rem; max-width: calc(100vw - 2rem); border-radius: 1.1rem; background: #fff; border: 1px solid var(--pm-line); box-shadow: 0 18px 50px rgba(13,28,52,.18); padding: .95rem; animation: pm-pop .16s ease-out; }
@keyframes pm-pop { from { opacity: 0; transform: translateY(-4px) scale(.98); } to { opacity: 1; transform: none; } }
.pm input, .pm textarea, .pm select { font-family: 'Poppins', sans-serif; }
.pm .timer-num { font-variant-numeric: tabular-nums; letter-spacing: .02em; }
.pm .pm-bar { background: var(--pm-navy); border-radius: 999px; min-height: 4px; width: 100%; max-width: .55rem; margin: 0 auto; }
.pm .pm-bar.now { background: var(--pm-orange); }
.pm .pm-dot { width: .55rem; height: .55rem; border-radius: 999px; flex: none; }
.pm .clamp2 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.pm .pm-col { background: #fff; border-radius: 1.5rem; padding: 1rem; min-height: 140px; box-shadow: 0 1px 2px rgba(13,28,52,.04), 0 12px 32px rgba(13,28,52,.06); }
.pm .pm-col.drop { outline: 2px dashed var(--pm-orange); outline-offset: 3px; }
.pm .pm-task { background: var(--pm-soft); border-radius: 1.1rem; transition: background .15s ease, box-shadow .15s ease; }
.pm .pm-task:hover { background: #e6e9ee; box-shadow: 0 4px 14px rgba(13,28,52,.08); }
.pm .pm-row { background: var(--pm-soft); border-radius: 1.1rem; transition: background .15s ease; }
.pm .pm-row:hover { background: #e6e9ee; }
.pm .pm-tile-dark { background: var(--pm-navy) !important; box-shadow: 0 16px 40px rgba(13,28,52,.28); }
.pm .pm-tile-icon.ondark { background: rgba(245,154,43,.22); color: var(--pm-orange); }
@media (max-width: 640px) {
  .pm .pm-main { padding-top: 1.1rem; }
  .pm .pm-card { border-radius: 1.3rem; }
  .pm .pm-taskactions button { width: 2.35rem !important; height: 2.35rem !important; font-size: .85rem; }
  .pm .pm-taskactions button svg { width: 1.1rem; height: 1.1rem; }
  .pm .pm-task { touch-action: pan-y; }
  .pm .pm-side { width: min(17rem, 84vw); }
  .pm .pm-main { padding-left: .9rem; padding-right: .9rem; }
}
/* mobile optimisation */
@media (max-width: 640px) {
  .pm .pm-main { padding: 1.1rem .75rem 0; }
  .pm .pm-main h1 { font-size: 1.5rem !important; }
  .pm .pm-card { padding: 1rem !important; }
  .pm .pm-boardwrap { padding: .7rem; gap: .7rem; }
  .pm table { font-size: .8rem; }
  .pm .pm-foot { padding: 1.6rem .75rem 1.6rem; }
}
/* board: rounded glass columns · tick-to-complete · task file chips */
.pm .pm-boardwrap { background: linear-gradient(135deg, #dce4ec 0%, #edf0f3 52%, #e9e2d6 100%); border-radius: 1.6rem; padding: 1rem; }
@media (min-width: 768px) { .pm .pm-boardwrap { padding: 1.25rem; } }
.pm .pm-col { background: rgba(255,255,255,.55) !important; backdrop-filter: blur(14px) saturate(1.15); -webkit-backdrop-filter: blur(14px) saturate(1.15); border: 1px solid rgba(255,255,255,.78) !important; border-top-width: 4px !important; box-shadow: 0 10px 34px rgba(13,28,52,.10), inset 0 1px 0 rgba(255,255,255,.65) !important; }
.pm .pm-col:nth-child(1) { border-top-color: #2e9e5b !important; }
.pm .pm-col:nth-child(2) { border-top-color: var(--pm-orange) !important; }
.pm .pm-col:nth-child(3) { border-top-color: #e5484d !important; }
.pm .pm-tickbtn { display: inline-flex; align-items: center; justify-content: center; width: 1.7rem; height: 1.7rem; border-radius: .55rem; border: 1.5px solid #cfd5db; background: #fff; color: #9aa0a6; transition: all .15s ease; }
.pm .pm-tickbtn:hover { background: #3f7d4e; border-color: #3f7d4e; color: #fff; box-shadow: 0 3px 10px rgba(63,125,78,.3); }
.pm .pm-task.important { background: #fff7ed; box-shadow: 0 1px 2px rgba(217,116,6,.10), 0 4px 14px rgba(217,116,6,.10); border-left: 4px solid var(--pm-orange); border-top-left-radius: .4rem; border-bottom-left-radius: .4rem; }
.pm .pm-urgent-chip { display: inline-flex; align-items: center; gap: .3rem; border-radius: 999px; background: rgba(245,154,43,.16); color: #a35803; font-size: .68rem; font-weight: 700; padding: .2rem .55rem; width: fit-content; }
.pm .pm-urgent-toggle { display: inline-flex; align-items: center; gap: .5rem; color: var(--pm-ink); }
/* task board v2 · glass columns, expandable cards */
.pm .pm-bcols { display: flex; gap: .8rem; overflow-x: auto; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; padding-bottom: .4rem; align-items: flex-start; }
.pm .pm-bcols > section { scroll-snap-align: start; flex: 0 0 88%; max-width: 88%; }
@media (min-width: 640px) { .pm .pm-bcols > section { flex: 0 0 72%; max-width: 72%; } }
@media (min-width: 768px) { .pm .pm-bcols > section { flex: 0 0 calc(50% - .5rem); max-width: calc(50% - .5rem); } }
@media (min-width: 1024px) { .pm .pm-bcols { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 1rem; overflow: visible; } .pm .pm-bcols > section { flex: none; max-width: none; } }
.pm .pm-boardpage { background: linear-gradient(155deg, #0b1a2e 0%, #142d4a 52%, #1e405f 100%); border-radius: 1.5rem; padding: 1.1rem; box-shadow: 0 18px 44px rgba(11,26,46,.28); }
@media (min-width: 768px) { .pm .pm-boardpage { padding: 1.5rem; } }
.pm .pm-boardpage h2 { color: #fff; }
.pm .pm-boardhint { color: rgba(255,255,255,.62) !important; }
.pm .pm-boardpage .pm-btn { background: #fff !important; color: #12233b !important; }
.pm .pm-boardpage .pm-btn:hover { background: #eef2f6 !important; }
.pm .pm-bshell { border-radius: 1.5rem; padding: .85rem; background: transparent; box-shadow: none; }
@media (min-width: 768px) { .pm .pm-bshell { padding: 0; } }
@media (min-width: 1024px) { .pm .pm-bcol { max-height: calc(100vh - 24rem); overflow-y: auto; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.28) transparent; } .pm .pm-bcol::-webkit-scrollbar { width: 6px; } .pm .pm-bcol::-webkit-scrollbar-thumb { background: rgba(255,255,255,.25); border-radius: 999px; } .pm .pm-bcolhead { position: sticky; top: 0; z-index: 2; background: linear-gradient(180deg, rgba(16,36,60,.92) 0%, rgba(16,36,60,.72) 100%); backdrop-filter: blur(6px); border-radius: .6rem; padding-top: .35rem; } }
.pm .pm-bcol { background: rgba(255,255,255,.07); backdrop-filter: blur(16px) saturate(1.25); -webkit-backdrop-filter: blur(16px) saturate(1.25); border: 1px solid rgba(255,255,255,.14); border-radius: 1.15rem; padding: .75rem; box-shadow: inset 0 1px 0 rgba(255,255,255,.12); min-height: 7rem; }
.pm .pm-bcard .pm-chip { font-size: 10px; line-height: 1.35; padding: .1rem .4rem; gap: .2rem; }
.pm .pm-bcard .pm-chip svg { width: .7rem; height: .7rem; }
.pm .pm-bcol.drop { outline: 2px dashed var(--pm-orange); outline-offset: 3px; background: rgba(255,255,255,.13); }
.pm .pm-bcolhead { display: flex; align-items: center; gap: .45rem; padding: 0 .15rem .6rem; }
.pm .pm-bcolhead h3 { font-size: .74rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: rgba(255,255,255,.92); }
.pm .pm-bdot { width: .55rem; height: .55rem; border-radius: 999px; flex: none; }
.pm .pm-bcount { min-width: 1.45rem; text-align: center; border-radius: 999px; background: rgba(255,255,255,.14); color: rgba(255,255,255,.9); font-size: .68rem; font-weight: 700; padding: .1rem .4rem; }
.pm .pm-badd { margin-left: auto; display: inline-flex; align-items: center; justify-content: center; width: 1.85rem; height: 1.85rem; border-radius: 999px; background: rgba(255,255,255,.12); border: 1px solid rgba(255,255,255,.2); color: rgba(255,255,255,.9); transition: background .15s ease, color .15s ease, border-color .15s ease; }
.pm .pm-badd:hover { background: var(--pm-orange); border-color: var(--pm-orange); color: #3d2400; }
.pm .pm-bcard { position: relative; border-radius: .9rem; background: #fff; border: 1.5px solid rgba(20,45,74,.24); box-shadow: 0 2px 8px rgba(4,12,24,.2); padding: .65rem .7rem; transition: box-shadow .18s ease, background .18s ease, opacity .15s ease; cursor: grab; }
.pm .pm-bcard:hover { background: #fff; box-shadow: 0 12px 26px rgba(4,12,24,.26); }
.pm .pm-bcard:active { cursor: grabbing; }
.pm .pm-bcard.important { background: linear-gradient(180deg, #fffaf3 0%, #fff 72%); }
.pm .pm-bcard.urgent { border-color: #f59a2b; box-shadow: 0 2px 8px rgba(4,12,24,.2), 0 0 0 1px rgba(245,154,43,.28); }
.pm .pm-bcard.late { border-color: #e5484d; box-shadow: 0 2px 8px rgba(4,12,24,.2), 0 0 0 1px rgba(229,72,77,.25); }
.pm .pm-bcard.open { background: #fff; box-shadow: 0 14px 34px rgba(4,12,24,.3); cursor: default; }
.pm .pm-bcard.ghosting { opacity: .55; }
.pm .pm-bcard.done { background: #f5f7f9; }
.pm .pm-btitle { font-size: .875rem; font-weight: 600; line-height: 1.35; color: #152232; word-break: break-word; }
.pm .pm-bcard.done .pm-btitle { color: #6b7480; text-decoration: line-through; }
.pm .pm-bnotes { color: #4c5864; }
.pm .pm-bmeta { display: flex; flex-wrap: wrap; align-items: center; gap: .3rem; margin-top: .4rem; }
.pm .pm-bchev { flex: none; width: 1.6rem; height: 1.6rem; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; color: #7a8490; background: rgba(13,28,52,.05); transition: background .15s ease, color .15s ease; }
.pm .pm-bchev:hover { background: rgba(13,28,52,.11); color: #22303f; }
.pm .pm-bchev svg { transition: transform .26s cubic-bezier(.4,0,.2,1); }
.pm .pm-bcard.open .pm-bchev svg { transform: rotate(180deg); }
.pm .pm-btick { flex: none; width: 1.5rem; height: 1.5rem; border-radius: .5rem; border: 1.5px solid #cfd5db; background: #fff; color: #a2a9b1; display: inline-flex; align-items: center; justify-content: center; transition: background .15s ease, color .15s ease, border-color .15s ease, transform .12s ease; }
.pm .pm-btick:hover { background: #2e9e5b; border-color: #2e9e5b; color: #fff; }
.pm .pm-btick:active { transform: scale(.94); }
.pm .pm-bmore { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .3s cubic-bezier(.4,0,.2,1), opacity .22s ease; }
.pm .pm-bmore > div { overflow: hidden; min-height: 0; }
.pm .pm-bcard.open .pm-bmore { grid-template-rows: 1fr; opacity: 1; }
.pm .pm-bactions { display: flex; align-items: center; gap: .2rem; margin-top: .55rem; padding-top: .5rem; border-top: 1px solid rgba(13,28,52,.08); }
.pm .pm-bempty { border: 1px dashed rgba(255,255,255,.24) !important; background: rgba(255,255,255,.05) !important; color: rgba(255,255,255,.6) !important; }
.pm .pm-bempty:hover { border-color: var(--pm-orange) !important; color: #fff !important; }
@media (max-width: 640px) {
  .pm .pm-btick { width: 2.3rem; height: 2.3rem; }
  .pm .pm-bchev { width: 2.1rem; height: 2.1rem; }
  .pm .pm-bactions button { width: 2.5rem !important; height: 2.5rem !important; }
}
.pm .pm-urgent-box { width: 1.15rem; height: 1.15rem; border-radius: .4rem; border: 1.5px solid #cfd5db; background: #fff; display: inline-flex; align-items: center; justify-content: center; color: transparent; transition: all .15s ease; flex: none; }
.pm .pm-urgent-box.on { background: var(--pm-orange); border-color: var(--pm-orange); color: #3d2400; }
.pm .pm-flag-on { color: var(--pm-orange-deep); fill: var(--pm-orange-deep); }
.pm .pm-filechip { display: inline-flex; align-items: center; gap: .3rem; border-radius: 999px; border: 1px solid var(--pm-line); background: #fff; color: var(--pm-ink); font-size: .7rem; font-weight: 500; padding: .25rem .6rem; text-decoration: none; transition: border-color .15s ease, box-shadow .15s ease; }
.pm .pm-filechip:hover { border-color: var(--pm-navy); box-shadow: 0 3px 10px rgba(13,28,52,.10); }
@media (max-width: 640px) {
  .pm .pm-boardwrap { padding: .8rem; }
  .pm .pm-tickbtn { width: 2.35rem; height: 2.35rem; }
  .pm .pm-tickbtn svg { width: 1.1rem; height: 1.1rem; }
  .pm .pm-task { padding: 1rem !important; border-radius: 1rem; }
  .pm .pm-task > div:first-child > p { font-size: .95rem; }
  .pm .pm-task-more { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .34s cubic-bezier(.4,0,.2,1), opacity .26s ease; }
.pm .pm-task-more > div { overflow: hidden; min-height: 0; }
.pm .pm-task-more.open { grid-template-rows: 1fr; opacity: 1; }
.pm .pm-task { cursor: pointer; }
.pm .pm-task:has(.pm-task-more.open) { cursor: default; }
.pm .pm-taskactions { gap: .35rem; }
  .pm .pm-taskactions button { width: 2.5rem !important; height: 2.5rem !important; }
  .pm .pm-taskactions button svg { width: 1.15rem; height: 1.15rem; }
  .pm .pm-taskactions .ml-auto { display: none; }
  .pm .pm-filechip { font-size: .78rem; padding: .45rem .75rem; min-height: 2.1rem; }
  .pm .pm-col { padding: .8rem; }
}
.pm .pm-postit { border-radius: .9rem; padding: 1.1rem 1rem .8rem; box-shadow: 0 8px 18px rgba(13,28,52,.10); border: 1px solid rgba(13,28,52,.05); position: relative; }
.pm .pm-postit::before { content: ""; position: absolute; top: -.45rem; left: 50%; transform: translateX(-50%) rotate(-1.5deg); width: 3.2rem; height: .9rem; background: rgba(255,255,255,.65); border: 1px solid rgba(13,28,52,.06); border-radius: .2rem; }
.pm .pm-case-nav { display: flex; gap: .4rem; overflow-x: auto; padding-bottom: .25rem; scrollbar-width: none; }
.pm .pm-case-nav::-webkit-scrollbar { display: none; }
.pm .pm-case-nav button { flex: none; display: inline-flex; align-items: center; gap: .4rem; border-radius: 999px; border: 1px solid var(--pm-line); background: #fff; padding: .45rem .85rem; font-size: .78rem; font-weight: 500; color: var(--pm-ink); white-space: nowrap; transition: all .15s ease; }
.pm .pm-case-nav button:hover { border-color: var(--pm-orange); }
.pm .pm-case-nav button.active { background: var(--pm-navy); color: #fff; border-color: var(--pm-navy); }
.pm .pm-case-nav button.sub { padding-left: .65rem; font-size: .72rem; }
.pm .pm-case-nav button .pm-dot { flex: none; }
@media (min-width: 768px) { .pm .pm-case-nav { flex-direction: column; overflow: visible; align-items: stretch; } .pm .pm-case-nav button { text-align: left; border-radius: .8rem; justify-content: flex-start; } }
.pm .pm-case-progress { height: .55rem; border-radius: 999px; background: var(--pm-soft2); overflow: hidden; }
.pm .pm-case-progress > span { display: block; height: 100%; border-radius: 999px; background: var(--pm-orange); transition: width .3s ease; }
.pm .pm-case-tick { display: inline-flex; align-items: center; gap: .45rem; }
.pm .pm-case-tick .box { width: 1.15rem; height: 1.15rem; border-radius: .35rem; border: 1.5px solid var(--pm-line); display: inline-flex; align-items: center; justify-content: center; background: #fff; flex: none; transition: all .15s ease; }
.pm .pm-case-tick .box.on { background: #2e9e5b; border-color: #2e9e5b; color: #fff; }
.pm .pm-check-row { display: flex; align-items: center; gap: .6rem; border-radius: .7rem; padding: .5rem .6rem; transition: background .15s ease; }
.pm .pm-check-row:hover { background: var(--pm-soft2); }
.pm .pm-check-row .box { width: 1.15rem; height: 1.15rem; border-radius: .35rem; border: 1.5px solid var(--pm-line); display: inline-flex; align-items: center; justify-content: center; background: #fff; flex: none; transition: all .15s ease; color: #fff; }
.pm .pm-check-row .box.on { background: #2e9e5b; border-color: #2e9e5b; }
.pm .pm-btn-green { background: #2e9e5b !important; color: #fff !important; border-radius: 999px !important; font-weight: 500 !important; font-size: .875rem !important; transition: background .15s ease !important; }
.pm .pm-btn-green:hover { background: #27894e !important; }
.pm .pm-navy-board { background: linear-gradient(155deg, #0d1c34 0%, #142a4d 55%, #1d3f63 100%); border-radius: 1.75rem; padding: 1.4rem 1.4rem 1.6rem; box-shadow: 0 18px 44px rgba(13,28,52,.35); }
.pm .pm-navy-board h2, .pm .pm-navy-board h3 { color: #fff; }
.pm .pm-navy-board .pm-drag-hint, .pm .pm-navy-board .pm-drag-hide { color: rgba(255,255,255,.65) !important; }
.pm .pm-navy-board .pm-col { background: rgba(255,255,255,.08) !important; border: 1px solid rgba(255,255,255,.18) !important; box-shadow: none !important; }
.pm .pm-navy-board .pm-boardwrap { background: transparent !important; }
.pm .pm-navy-board .pm-col .pm-chip { background: rgba(13,28,52,.55); color: #fff; }
.pm .pm-navy-board .pm-col > div > button, .pm .pm-navy-board .pm-col .flex.items-center.gap-1\.5 button { background: rgba(255,255,255,.14) !important; color: #fff !important; }

/* assessment tracker page · glass */
.pm .pm-glasswrap { background: radial-gradient(circle at 8% 4%, rgba(245,154,43,.24), transparent 46%), radial-gradient(circle at 94% 0%, rgba(13,28,52,.16), transparent 48%), linear-gradient(135deg, #cfdbe5 0%, #e3ebf1 46%, #e4d7c3 100%); border-radius: 1.75rem; padding: 1rem; }
@media (min-width: 768px) { .pm .pm-glasswrap { padding: 1.6rem; } }
.pm .pm-glass { background: rgba(255,255,255,.36); backdrop-filter: blur(24px) saturate(1.4); -webkit-backdrop-filter: blur(24px) saturate(1.4); border: 1px solid rgba(255,255,255,.7); border-radius: 1.5rem; box-shadow: 0 14px 44px rgba(13,28,52,.13), inset 0 1px 0 rgba(255,255,255,.7); }
.pm .pm-gpill { border-radius: 999px; border: 1px solid rgba(255,255,255,.85); background: rgba(255,255,255,.45); color: var(--pm-navy); font-size: .78rem; font-weight: 600; padding: .42rem .9rem; cursor: pointer; backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); transition: background .15s ease, color .15s ease, box-shadow .15s ease; }
.pm .pm-gpill:hover { background: rgba(255,255,255,.78); }
.pm .pm-gpill.on { background: var(--pm-navy); color: #fff; border-color: transparent; box-shadow: 0 6px 18px rgba(13,28,52,.25); }
.pm .pm-gchip { display: inline-flex; align-items: center; border-radius: 999px; padding: .34rem .72rem; font-size: .72rem; font-weight: 700; background: rgba(255,255,255,.6); border: 1px solid rgba(255,255,255,.85); color: var(--pm-navy); }
.pm .pm-gtable { width: 100%; border-collapse: separate; border-spacing: 0 .45rem; }
.pm .pm-gtable thead th { font-size: .66rem; letter-spacing: .06em; text-transform: uppercase; color: #64707d; text-align: left; font-weight: 700; padding: .2rem .45rem .35rem; }
.pm .pm-gtable tbody td { background: rgba(255,255,255,.48); backdrop-filter: blur(10px) saturate(1.1); -webkit-backdrop-filter: blur(10px) saturate(1.1); border-top: 1px solid rgba(255,255,255,.85); border-bottom: 1px solid rgba(255,255,255,.85); padding: .5rem .45rem; vertical-align: middle; }
.pm .pm-gtable td:first-child, .pm .pm-gtable th:first-child { padding-left: .8rem; }
.pm .pm-gtable tbody td:first-child { border-left: 1px solid rgba(255,255,255,.9); border-radius: .9rem 0 0 .9rem; }
.pm .pm-gcard { border-radius: 1rem; background: rgba(255,255,255,.66); border: 1px solid rgba(255,255,255,.92); box-shadow: 0 6px 16px rgba(13,28,52,.06); padding: .8rem .9rem; }
.pm .pm-gcard-top { display: flex; align-items: flex-start; justify-content: space-between; gap: .5rem; }
.pm .pm-gcard-date { display: flex; flex-direction: column; gap: .2rem; }
.pm .pm-gcard-lab { font-size: 9.5px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: #64707d; }
.pm .pm-gcard input[type="date"] { width: 100%; max-width: 11rem; }
@media (max-width: 767px) { .pm .pm-gtable-wrap { display: none; } }
@media (min-width: 768px) { .pm .pm-gcards { display: none; } }
.pm { overflow-x: clip; }
.pm .pm-main { overflow-x: clip; }
.pm .pm-gtable tbody td:last-child { border-right: 1px solid rgba(255,255,255,.9); border-radius: 0 .9rem .9rem 0; }
.pm .pm-gtable tbody tr:hover td { background: rgba(255,255,255,.80); }
.pm .pm-garch { display: inline-flex; align-items: center; gap: .5rem; border-radius: 999px; border: 1px dashed rgba(13,28,52,.24); background: rgba(255,255,255,.42); padding: .42rem .8rem; font-size: .75rem; font-weight: 600; color: #42505f; cursor: pointer; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); transition: background .15s ease, color .15s ease; }
.pm .pm-garch:hover { background: rgba(255,255,255,.72); color: var(--pm-navy); }
.pm .pm-garch-n { display: inline-flex; align-items: center; justify-content: center; min-width: 1.35rem; height: 1.35rem; padding: 0 .35rem; border-radius: 999px; background: rgba(46,158,91,.2); color: #1d6b3a; font-size: .7rem; font-weight: 700; }
.pm .pm-garch-act { font-weight: 500; color: #64707d; text-decoration: underline; text-underline-offset: 2px; }
.pm .pm-garch-body tbody td { background: rgba(255,255,255,.32); }
.pm .pm-garch-body tbody tr:hover td { background: rgba(255,255,255,.62); }
.pm .pm-gtable td:last-child, .pm .pm-gtable th:last-child { padding-right: .85rem; white-space: nowrap; }
.pm .pm-gtable input[type="date"] { background: rgba(255,255,255,.78); border: 1px solid rgba(13,28,52,.14); color: var(--pm-navy); font-weight: 600; }
.pm .pm-gtable input[type="date"]::-webkit-datetime-edit, .pm .pm-gtable input[type="date"]::-webkit-datetime-edit-fields-wrapper, .pm .pm-gtable input[type="date"]::-webkit-datetime-edit-text, .pm .pm-gtable input[type="date"]::-webkit-datetime-edit-month-field, .pm .pm-gtable input[type="date"]::-webkit-datetime-edit-day-field, .pm .pm-gtable input[type="date"]::-webkit-datetime-edit-year-field { color: var(--pm-navy); opacity: 1; }
.pm .pm-gtable input[type="date"]::-webkit-calendar-picker-indicator { opacity: .5; cursor: pointer; }
.pm .pm-gtable input[type="date"]:hover::-webkit-calendar-picker-indicator { opacity: .9; }
.pm .pm-gtable input[type="date"]:disabled { color: rgba(13,28,52,.42); font-weight: 500; }
.pm .pm-navy-board .pm-task { background: rgba(255,255,255,.62) !important; border: 1px solid rgba(13,28,52,.5) !important; color: #0d1c34; backdrop-filter: blur(14px) saturate(1.15); -webkit-backdrop-filter: blur(14px) saturate(1.15); }
.pm .pm-navy-board .pm-task.important { background: rgba(255,247,237,.8) !important; }
.pm .pm-navy-board .pm-task-more { background: transparent; }

.pm .pm-navy-board .pm-taskactions { border-color: rgba(255,255,255,.2); }
`;

/* ---------------- shared bits ---------------- */

function Ring({ frac, children }: { frac: number; children?: Any }) {
  const R = 56;
  const C = 2 * Math.PI * R;
  const f = Math.min(0.998, Math.max(0.002, Number(frac) || 0));
  return (
    <div className="relative h-40 w-40">
      <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90">
        <circle cx="64" cy="64" r={R} fill="none" stroke="#c9ced4" strokeWidth="6" strokeDasharray="2 7" />
        <circle cx="64" cy="64" r={R} fill="none" stroke="#f59a2b" strokeWidth="7" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - f)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

function Tile({ icon, label, value, sub, tone, onClick }: { icon: Any; label: string; value: string; sub: string; tone?: "navy" | "dark"; onClick?: () => void }) {
  const dark = tone === "dark";
  return (
    <div className={`pm-card p-4 md:p-5 ${dark ? "pm-tile-dark" : ""} ${onClick ? "cursor-pointer" : ""}`} onClick={onClick} role={onClick ? "button" : undefined}>
      <div className="flex items-center gap-3">
        <span className={`pm-tile-icon ${dark ? "ondark" : tone === "navy" ? "navy" : ""}`}>{icon}</span>
        <p className={`text-sm font-medium ${dark ? "text-white" : "text-[#1f2630]"}`}>{label}</p>
      </div>
      <p className={`mt-2.5 text-[1.6rem] font-semibold tracking-tight md:text-3xl ${dark ? "text-[var(--pm-orange)]" : ""}`}>{value}</p>
      <p className={`mt-0.5 text-[11px] ${dark ? "text-white/60" : "text-[#5e5e5e]"}`}>{sub}</p>
    </div>
  );
}

/* ---------------- dashboard ---------------- */
function TrackerSummary({ p, viewer, go }: Any) {
  const prefs = (p?.client?.portal_prefs ?? {}) as Any;
  const all: Any[] = Array.isArray(prefs.cases) ? prefs.cases : [];
  const scoped: Any[] = viewer === "Jermaine" ? all.filter((c: Any) => c.assigned === "Jermaine") : all;
  const active = scoped.filter((c: Any) => !c.completed_at);
  const dueSoon = active.filter((c: Any) => c.filing_date && daysUntil(String(c.filing_date)) <= 21).length;
  const late = active.filter((c: Any) => c.filing_date && daysUntil(String(c.filing_date)) < 0).length;
  const noFiling = active.filter((c: Any) => !c.filing_date).length;
  const stats = [
    { v: active.length, l: "active", c: "#0d1c34", bg: "rgba(13,28,52,.06)" },
    { v: dueSoon, l: "filing within 3 weeks", c: "#8a5208", bg: "rgba(245,154,43,.14)" },
    { v: late, l: "past filing date", c: "#a02222", bg: "rgba(197,48,48,.12)" },
    { v: noFiling, l: "need a filing date", c: "#1b3358", bg: "rgba(13,28,52,.05)" },
  ];
  return (
    <div className="pm-card cursor-pointer p-4 md:p-5" onClick={() => go && go("tracker")} role="button" tabIndex={0}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="pm-tile-icon navy"><ClipboardList className="h-5 w-5" /></span>
          <div>
            <p className="text-sm font-medium text-[#1f2630]">Assessment tracker</p>
            <p className="text-[11px] text-[#5e5e5e]">Filing dates and QA deadlines</p>
          </div>
        </div>
        <span className="pm-circle" aria-hidden="true"><ArrowUpRight className="h-4 w-4" /></span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {stats.map((s: Any) => (
          <div key={s.l} className="rounded-xl px-3 py-2.5" style={{ background: s.bg }}>
            <p className="text-[1.3rem] font-semibold leading-none tracking-tight" style={{ color: s.c }}>{s.v}</p>
            <p className="mt-1 text-[10.5px] leading-tight text-[#5e5e5e]">{s.l}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

const BOARD_ICONS = [ClipboardList, CalendarDays, Clock];

function splitAssign(notes?: string | null) {
  const t = String(notes ?? "");
  const m = t.match(/^\[assign:(Sara|Natalie|Jermaine)\]\s*/i);
  return m ? { who: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), rest: t.slice(m[0].length) } : { who: "", rest: t };
}
function withAssign(who: string, rest: string) {
  const r = String(rest ?? "").replace(/^\[assign:(Sara|Natalie|Jermaine)\]\s*/i, "");
  return who ? `[assign:${who}] ${r}`.trim() : r;
}
function AssignChip({ who }: { who: string }) {
  if (!who) return null;
  if (who.toLowerCase() === "jermaine") return <span className="pm-chip flex-none" style={{ background: "#e2e6f0", color: "#28345c" }}>{who}</span>;
  const pink = who.toLowerCase().startsWith("sara");
  return <span className="pm-chip flex-none" style={{ background: pink ? "#fbe3ef" : "#e2edfa", color: pink ? "#b23a74" : "#28598f" }}>{who}</span>;
}
const COL_ACCENT: Record<string, string> = { todo: "#f59a2b", doing: "#5b8fc7", done: "#2e9e5b" };

export function AssessmentTracker({ p, act, viewer, go }: Any) {
  const prefs = (p?.client?.portal_prefs ?? {}) as Any;
  const all: Any[] = Array.isArray(prefs.cases) ? prefs.cases : [];
  const scoped: Any[] = viewer === "Jermaine" ? all.filter((c: Any) => c.assigned === "Jermaine") : all;
  const [addOpen, setAddOpen] = useState(false);
  const [who, setWho] = useState("all");
  const [archOpen, setArchOpen] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const day = (v: Any) => String(v ?? "").slice(0, 10);
  const confirmedOf = (c: Any) => day(c?.confirmed_at) || day(c?.created_at);
  const qaOf = (c: Any, slot: string) => day(c?.qa?.[`${slot}:date`]);
  const assessors = useMemo(() => {
    const set = new Set<string>();
    for (const c of scoped) if (c?.assigned) set.add(String(c.assigned));
    return Array.from(set).sort((a: string, b: string) => (a === "Sara" ? -1 : b === "Sara" ? 1 : a.localeCompare(b)));
  }, [scoped]);
  const picked = who === "all" ? scoped : scoped.filter((c: Any) => c.assigned === who);
  const active = picked.filter((c: Any) => !c.completed_at);
  const done = picked.filter((c: Any) => !!c.completed_at);
  const rows = [...active].sort((a: Any, b: Any) => String(a.filing_date || "9999-99-99").localeCompare(String(b.filing_date || "9999-99-99")));
  const archived = [...done].sort((a: Any, b: Any) => String(b.completed_at || "").localeCompare(String(a.completed_at || "")));
  const noFiling = active.filter((c: Any) => !c.filing_date).length;
  const dueSoon = active.filter((c: Any) => c.filing_date && daysUntil(String(c.filing_date)) <= 21).length;
  const late = active.filter((c: Any) => c.filing_date && daysUntil(String(c.filing_date)) < 0).length;
  const save = async (id: string, key: string, val: string) => {
    setBusyKey(id + key);
    await act({ type: "caseSave", id, key, content: val }, "Date saved");
    setBusyKey("");
  };
  const dateCell = (c: Any, key: string, value: string) => (
    <Input type="date" value={value} disabled={!!c.completed_at || busyKey === c.id + key} onChange={(e: Any) => save(c.id, key, e.target.value)} className="h-8 w-[6.9rem] rounded-lg px-1.5 text-[11px]" />
  );
  const rowFor = (c: Any) => {
    const fd = day(c.filing_date);
    const tone = fd && !c.completed_at ? filingTone(fd) : null;
    return (
      <tr key={c.id}>
        <td>
          <div className="flex items-center gap-2">
            <span className="min-w-0 max-w-[11rem] truncate font-medium" title={c.title}>{c.title}</span>
            {c.completed_at ? <span className="pm-gchip" style={{ background: "rgba(46,158,91,.18)", borderColor: "rgba(46,158,91,.3)", color: "#1d6b3a" }}>Complete</span> : null}
          </div>
        </td>
        <td><AssignChip who={c.assigned} /></td>
        <td><span className="text-xs text-[#5e5e5e]">{confirmedOf(c) ? fmtDue(confirmedOf(c)) : "—"}</span></td>
        <td>{dateCell(c, "filing_date", fd)}</td>
        <td>{dateCell(c, "qa:interim:date", qaOf(c, "interim"))}</td>
        <td>{dateCell(c, "qa:final:date", qaOf(c, "final"))}</td>
        <td className="text-right">
          {fd && !c.completed_at && tone ? (
            <span className="inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-[10.5px] font-bold" style={{ background: tone.bg, color: tone.c }}>{daysUntil(fd) < 0 ? `${Math.abs(daysUntil(fd))}d late` : `${daysUntil(fd)}d`}</span>
          ) : <span className="text-xs text-[#9aa0a6]">—</span>}
        </td>
      </tr>
    );
  };
  const cardFor = (c: Any) => {
    const fd = day(c.filing_date);
    const tone = fd && !c.completed_at ? filingTone(fd) : null;
    return (
      <div key={c.id} className="pm-gcard">
        <div className="pm-gcard-top">
          <p className="min-w-0 flex-1 text-sm font-semibold leading-snug">{c.title}</p>
          {c.completed_at ? <span className="pm-gchip" style={{ background: "rgba(46,158,91,.18)", borderColor: "rgba(46,158,91,.3)", color: "#1d6b3a" }}>Complete</span> : fd && tone ? <span className="inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-[10.5px] font-bold" style={{ background: tone.bg, color: tone.c }}>{daysUntil(fd) < 0 ? `${Math.abs(daysUntil(fd))}d late` : `${daysUntil(fd)}d`}</span> : null}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <AssignChip who={c.assigned} />
          <span className="text-[11px] text-[#5e5e5e]">Confirmed {confirmedOf(c) ? fmtDue(confirmedOf(c)) : "—"}</span>
        </div>
        <div className="mt-2.5 space-y-1.5">
          <div className="pm-gcard-date"><span className="pm-gcard-lab">Filing date</span>{dateCell(c, "filing_date", fd)}</div>
          <div className="pm-gcard-date"><span className="pm-gcard-lab">Interim QA</span>{dateCell(c, "qa:interim:date", qaOf(c, "interim"))}</div>
          <div className="pm-gcard-date"><span className="pm-gcard-lab">Final QA</span>{dateCell(c, "qa:final:date", qaOf(c, "final"))}</div>
        </div>
      </div>
    );
  };
  const head = (
    <thead>
      <tr>
        <th>Assessment</th>
        <th>Assessor</th>
        <th>Confirmed</th>
        <th>Filing date</th>
        <th>Interim QA</th>
        <th>Final QA</th>
        <th className="text-right">Days</th>
      </tr>
    </thead>
  );
  return (
    <div className="pm-glasswrap">
      <div className="pm-glass p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold md:text-xl">Assessment tracker</h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="pm-gchip">{active.length} active</span>
              {dueSoon > 0 && <span className="pm-gchip" style={{ background: "rgba(245,154,43,.22)", borderColor: "rgba(245,154,43,.35)", color: "#8a5208" }}>{dueSoon} filing within 3 weeks</span>}
              {late > 0 && <span className="pm-gchip" style={{ background: "rgba(197,48,48,.18)", borderColor: "rgba(197,48,48,.3)", color: "#a02222" }}>{late} past filing date</span>}
              {noFiling > 0 && <span className="pm-gchip" style={{ background: "rgba(13,28,52,.12)", borderColor: "rgba(13,28,52,.18)", color: "#1b3358" }}>{noFiling} need a filing date</span>}
            </div>
          </div>
          <Button className="pm-btn h-9 px-4" onClick={() => setAddOpen(true)}><Plus className="h-3.5 w-3.5" /> Add assessment</Button>
        </div>
        {viewer !== "Jermaine" && assessors.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-semibold uppercase tracking-wide text-[#64707d]">Assessor</span>
            <button type="button" onClick={() => setWho("all")} className={`pm-gpill ${who === "all" ? "on" : ""}`}>All</button>
            {assessors.map((a: string) => (
              <button key={a} type="button" onClick={() => setWho(a)} className={`pm-gpill ${who === a ? "on" : ""}`}>{a}</button>
            ))}
          </div>
        )}
        {rows.length === 0 ? (
          <p className="mt-4 rounded-2xl border border-dashed border-white/80 bg-white/40 px-4 py-8 text-center text-sm text-[#5e5e5e]">{archived.length ? "No open assessments here · everything is filed." : "Nothing on the tracker for this assessor yet."}</p>
        ) : (
          <>
            <div className="pm-gtable-wrap mt-3 overflow-x-auto">
              <table className="pm-gtable min-w-[40rem] text-sm">{head}<tbody>{rows.map(rowFor)}</tbody></table>
            </div>
            <div className="pm-gcards mt-3">{rows.map(cardFor)}</div>
          </>
        )}
        {archived.length > 0 && (
          <div className="mt-3">
            <button type="button" onClick={() => setArchOpen((v) => !v)} className="pm-garch">
              <Check className="h-3.5 w-3.5" />
              <span>Archive</span>
              <span className="pm-garch-n">{archived.length}</span>
              <span className="pm-garch-act">{archOpen ? "hide" : "show"}</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${archOpen ? "rotate-180" : ""}`} />
            </button>
            {archOpen && (
              <>
                <div className="pm-gtable-wrap mt-2 overflow-x-auto pm-garch-body">
                  <table className="pm-gtable min-w-[40rem] text-sm">{head}<tbody>{archived.map(rowFor)}</tbody></table>
                </div>
                <div className="pm-gcards mt-2">{archived.map(cardFor)}</div>
              </>
            )}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-[#5e5e5e]">Dates save as you change them · open the full case from Cases.</p>
          {go ? <button type="button" onClick={() => go("cases")} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--pm-orange-deep)] hover:underline">Open cases <ArrowUpRight className="h-3.5 w-3.5" /></button> : null}
        </div>
      </div>
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-md">
          <AddTrackerCase act={act} defaultWho={viewer === "Jermaine" ? "Jermaine" : "Sara"} onDone={() => setAddOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AddTrackerCase({ act, defaultWho, onDone }: Any) {
  const [title, setTitle] = useState("");
  const [who, setWho] = useState(defaultWho === "Jermaine" ? "Jermaine" : "Sara");
  const [confirmed, setConfirmed] = useState(londonDay(new Date().toISOString()));
  const [filing, setFiling] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <DialogHeader><DialogTitle>Add confirmed assessment</DialogTitle></DialogHeader>
      <div className="mt-4 space-y-3">
        <div className="space-y-1.5"><Label>Family / case name</Label><Input autoFocus value={title} onChange={(e: Any) => setTitle(e.target.value)} placeholder="e.g. Smith family" /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>Assessor</Label>
            <select value={who} onChange={(e: Any) => setWho(e.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
              <option value="Sara">Sara</option>
              <option value="Jermaine">Jermaine</option>
            </select>
          </div>
          <div className="space-y-1.5"><Label>Confirmed on</Label><Input type="date" value={confirmed} onChange={(e: Any) => setConfirmed(e.target.value)} className="h-9" /></div>
        </div>
        <div className="space-y-1.5"><Label>Filing date</Label><Input type="date" value={filing} onChange={(e: Any) => setFiling(e.target.value)} className="h-9" /></div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" type="button" onClick={onDone}>Cancel</Button>
        <Button className="pm-btn" disabled={busy} onClick={async () => {
          if (!title.trim()) { toast.error("Give the assessment a name."); return; }
          setBusy(true);
          const r = await act({ type: "caseAdd", title: title.trim(), assigned: who, confirmed_at: confirmed || undefined, filing_date: filing || undefined }, "Assessment added to the tracker");
          setBusy(false);
          if (r) onDone();
        }}>{busy ? "Saving…" : "Add to tracker"}</Button>
      </div>
    </div>
  );
}

export function Dashboard({ p, stats, weeks, maxWeek, rate, unbilledMins, running, viewer, go, act, onQuickAdd, onQuickUrgent }: Any) {
  const cards: Any[] = p.board ?? [];
  const open_ = cards.filter((c: Any) => c.status !== "done");
  const urg = open_.filter((c: Any) => c.important);
  const upNext = (urg.length ? urg : open_.sort((a: Any, b: Any) => a.position - b.position)).slice(0, 4);
  const doneList = cards.filter((c: Any) => c.status === "done").sort((a: Any, b: Any) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 5);
  const activity: Any[] = (p.activity ?? []).filter((a: Any) => {
    if (viewer === "Natalie") return true;
    const msg = String(a.message ?? "").toLowerCase();
    return msg.includes("task") || msg.startsWith("moved");
  }).slice(0, 6);
  const [busy, setBusy] = useState(false);
  const [qtOpen, setQtOpen] = useState(false);
  const [qtDate, setQtDate] = useState(londonDay(new Date().toISOString()));
  const [qtH, setQtH] = useState("");
  const [qtM, setQtM] = useState("");
  const [qtNote, setQtNote] = useState("");
  const [qtBusy, setQtBusy] = useState(false);
  const todoCount = cards.filter((c: Any) => c.status === "todo").length;
  const mineOpen = cards.filter((c: Any) => c.status !== "done" && (viewer === "Jermaine" ? splitAssign(c.notes).who === "Jermaine" : true)).length;
  const doingCount = cards.filter((c: Any) => c.status === "doing").length;
  const doneCount = cards.length - todoCount - doingCount;
  const todayMins = stats.today ?? 0;
  const frac = running ? (Date.now() - Date.parse(running.started_at)) / (8 * 3600000) : todayMins / 480;
  const isNat = viewer === "Natalie";
  const avail = (p.client?.portal_prefs?.availability ?? null) as Any;
  const myTasks: Any[] = (p.tasks ?? []).filter((t: Any) => t.status !== "done" && t.due_date).sort((a: Any, b: Any) => String(a.due_date).localeCompare(String(b.due_date))).slice(0, 6);
  const invLive: Any[] = (p.invoices ?? []).filter((i: Any) => i.status !== "draft");
  const invNew: Any[] = invLive.filter((i: Any) => i.status === "sent");
  const todoOpen: Any[] = cards.filter((c: Any) => c.status !== "done").sort((a: Any, b: Any) => ((b.important ? 1 : 0) - (a.important ? 1 : 0)) || String(a.due_date ?? "9999-99-99").localeCompare(String(b.due_date ?? "9999-99-99")));
  const urgentOpen = todoOpen.filter((c: Any) => c.important);
  const toggleDay = async (dow: number) => {
    const prefs = (p.client?.portal_prefs ?? {}) as Any;
    const av = prefs.availability ?? {};
    const dayName = DAY_NAMES[(dow + 1) % 7];
    const prev = Array.isArray(av.days) ? av.days : [];
    const was = !!(prev.find((d: Any) => String(d?.day) === dayName)?.available);
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((day) => {
      const existing = prev.find((d: Any) => String(d?.day) === day);
      return { day, available: day === dayName ? !was : !!existing?.available, note: existing?.note ?? "" };
    });
    const monday = (d: Date) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
    await act({ type: "availabilitySave", week: String(av.week_start ?? monday(new Date())), days, notes: av.notes ?? "" }, "Availability updated");
  };

  const boardCard = (
    <div className="pm-dark p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Urgent tasks</h2>
        <span className="text-sm font-medium text-white/70">{urgentOpen.length ? `${urgentOpen.length} urgent` : `${stats.open} open`}</span>
      </div>
      {upNext.length === 0 ? <p className="mt-4 text-sm text-white/60">No urgent tasks right now · add tasks on the board.</p> : (
        <ul className="mt-4 space-y-3.5">
          {upNext.map((c: Any, i: number) => {
            const Ico = BOARD_ICONS[i % BOARD_ICONS.length];
            return (
              <li key={c.id} className="flex items-center gap-3">
                <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-white/10"><Ico className="h-4 w-4 text-white" /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-white">{c.title}</p>
                  <p className="text-[11px] text-white/50">{c.status === "doing" ? "In progress" : "To do"}</p>
                </div>
                <span className="pm-dot" style={{ background: c.important ? "#e5484d" : c.status === "doing" ? "#f59a2b" : "rgba(255,255,255,.25)" }} />
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" onClick={() => go("board")} className="mt-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#f59a2b] hover:underline">Open the board <ArrowUpRight className="h-3.5 w-3.5" /></button>
    </div>
  );
  const todoCard = (
    <div className="pm-card p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Outstanding To Do</h2>
        <span className="text-sm font-medium text-[#5e5e5e]">{todoOpen.length} open</span>
      </div>
      <p className="mt-1 text-xs text-[#5e5e5e]">Flagged tasks jump to the top.</p>
      {todoOpen.length === 0 ? <p className="mt-4 text-sm text-[#5e5e5e]">Nothing outstanding · add items on the To Do tab.</p> : (
        <ul className="mt-4 space-y-2.5">
          {todoOpen.slice(0, 6).map((c: Any) => (
            <li key={c.id} className="pm-row flex items-center gap-3 px-3 py-2.5">
              {c.important
                ? <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-[#f59a2b]"><Flag className="h-3 w-3 text-[#3d2400]" /></span>
                : <span className="pm-dot" style={{ background: c.status === "doing" ? "#f59a2b" : "#0d1c34" }} />}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{c.title}</p>
                <p className="text-[11px] text-[#5e5e5e]">{c.status === "doing" ? "In progress" : "To do"}{c.due_date ? ` · due ${fmtDate(c.due_date)}` : ""}{c.files?.length ? ` · ${c.files.length} file${c.files.length > 1 ? "s" : ""}` : ""}</p>
              </div>
              {c.important ? <span className="pm-chip orange flex-none">Flagged</span> : null}
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={() => go("tasks")} className="mt-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#f59a2b] hover:underline">Open To Do <ArrowUpRight className="h-3.5 w-3.5" /></button>
    </div>
  );
  const recentCard = (
    <div className="pm-card p-6">
      <h2 className="text-lg font-semibold">Recently completed</h2>
      {doneList.length === 0 ? <p className="mt-3 text-sm text-[#5e5e5e]">Finished tasks will collect here.</p> : (
        <ul className="mt-4 space-y-3">
          {doneList.map((c: Any) => (
            <li key={c.id} className="flex items-center gap-2.5">
              <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-[#f59a2b]"><Check className="h-3.5 w-3.5 text-[#3d2400]" /></span>
              <p className="min-w-0 flex-1 truncate text-sm text-[#5e5e5e] line-through">{c.title}</p>
              <span className="flex-none text-xs text-[#5e5e5e]">{fmtDate(c.updated_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  const activityCard = (
    <div className={`p-6 ${isNat ? "pm-card" : "pm-dark"}`}>
      <h2 className="text-lg font-semibold">Latest activity</h2>
      {activity.length === 0 ? <p className={`mt-3 text-sm ${isNat ? "text-[#5e5e5e]" : "text-white/60"}`}>Activity will show here as you work together.</p> : (
        <ul className="mt-4 space-y-3">
          {activity.map((a: Any) => (
            <li key={a.id} className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 text-sm"><span className="font-medium">{a.actor === "client" ? "Sara" : a.actor}</span> <span className={isNat ? "text-[#5e5e5e]" : "text-white/60"}>{a.message}</span></p>
              <span className={`flex-none text-xs ${isNat ? "text-[#5e5e5e]" : "text-white/50"}`}>{fmtDate(a.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const tasksDueBlock = !isNat ? (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="pm-dark self-start p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Tasks due</h2>
          <button type="button" aria-label="Open the board" onClick={() => go("board")} className="pm-circle"><ClipboardList className="h-4 w-4" /></button>
        </div>
        {myTasks.length === 0 ? <p className="mt-3 text-sm text-white/60">No dated tasks right now.</p> : (
          <ul className="mt-4 grid gap-2.5">
            {myTasks.map((t: Any) => (
              <li key={t.id} className="pm-row flex items-center gap-3 px-3 py-2.5">
                <span className="pm-dot" style={{ background: "#f59a2b" }} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{t.title}</p>
                  {t.notes ? <p className="truncate text-xs text-white/60">{t.notes}</p> : null}
                </div>
                <span className="pm-chip line">Due {fmtDate(t.due_date)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <MonthCalCard avail={avail} />
    </div>
  ) : null;

  return (
    <div className="space-y-5">
      <div className={`grid grid-cols-2 gap-4 ${isNat ? "lg:grid-cols-3" : "lg:grid-cols-4"}`}>
        <Tile icon={<ClipboardList className="h-5 w-5" />} tone="navy" label={isNat ? "Tasks to do" : "Tasks Outstanding"} value={String(isNat ? todoCount : stats.open)} sub="on the board" onClick={() => go("board")} />
        {!isNat && <Tile icon={<Clock className="h-5 w-5" />} label="This week" value={fmtMins(unbilledMins)} sub="hours logged · resets when invoiced" onClick={() => go("time")} />}
        {isNat ? <Tile icon={<Clock className="h-5 w-5" />} label="This week" value={fmtMins(unbilledMins)} sub="hours logged · resets when invoiced" onClick={() => go("time")} />
          : <Tile icon={<Play className="h-5 w-5" />} tone="dark" label="My to do" value={String(mineOpen)} sub="assigned to you" onClick={() => go("mytodo")} />}
        {isNat ? null
          : <Tile icon={<Check className="h-5 w-5" />} tone="navy" label="Completed" value={String(doneCount)} sub="tasks finished" onClick={() => go("board")} />}
        {isNat
          ? <Tile icon={<FileText className="h-5 w-5" />} label="Unbilled" value={money((unbilledMins / 60) * rate)} sub={`${fmtMins(unbilledMins)} · ${money(rate)}/hr`} />
          : <Tile icon={<FileText className="h-5 w-5" />} label="Invoices" value={String(invNew.length)} sub={invNew.length ? "new to view" : "all caught up"} onClick={() => go("time")} />}
      </div>
      <TrackerSummary p={p} viewer={viewer} go={go} />

      {!isNat && (
        <div className="pm-card self-start p-6">
          <div>
            <h2 className="text-lg font-semibold">Quick actions</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Jump straight to what you need</p>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <button type="button" onClick={onQuickAdd} className="flex flex-col items-start gap-2 rounded-2xl bg-[var(--pm-navy)] px-4 py-5 text-left text-white transition-transform hover:-translate-y-0.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10"><Plus className="h-4 w-4" /></span>
              <span className="text-sm font-semibold">Add new task</span>
              <span className="text-[11px] text-white/60">Put something on the board</span>
            </button>
            <button type="button" onClick={onQuickUrgent} className="flex flex-col items-start gap-2 rounded-2xl bg-[#b3261e] px-4 py-5 text-left text-white transition-transform hover:-translate-y-0.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15"><Flag className="h-4 w-4" /></span>
              <span className="text-sm font-semibold">Add URGENT task</span>
              <span className="text-[11px] text-white/70">Put something important on the board</span>
            </button>
            <button type="button" onClick={() => go("board")} className="flex flex-col items-start gap-2 rounded-2xl bg-[var(--pm-soft)] px-4 py-5 text-left transition-transform hover:-translate-y-0.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-[var(--pm-navy)] shadow-sm"><ClipboardList className="h-4 w-4" /></span>
              <span className="text-sm font-semibold">To-Do Board</span>
              <span className="text-[11px] text-[#5e5e5e]">See everything on the go</span>
            </button>
            <button type="button" onClick={() => go("cal")} className="flex flex-col items-start gap-2 rounded-2xl bg-[var(--pm-soft)] px-4 py-5 text-left transition-transform hover:-translate-y-0.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-[var(--pm-navy)] shadow-sm"><CalendarDays className="h-4 w-4" /></span>
              <span className="text-sm font-semibold">Calendar</span>
              <span className="text-[11px] text-[#5e5e5e]">Dates &amp; availability</span>
            </button>
          </div>
        </div>
      )}

      {tasksDueBlock}


      {isNat && (
      <div className="grid gap-5 lg:grid-cols-3">
        {isNat ? (
        <div className="pm-card flex flex-col items-center p-6">
          <div className="flex w-full items-center justify-between">
            <h2 className="text-lg font-semibold">Time tracker</h2>
            <button type="button" aria-label="Open time tracking" onClick={() => go("time")} className="pm-circle"><Clock className="h-4 w-4" /></button>
          </div>
          <div className="mt-2">
            <Ring frac={frac}>
              <span className="timer-num text-[1.35rem] font-semibold tracking-tight md:text-2xl">{running ? hms(Date.now() - Date.parse(running.started_at)) : "00:00:00"}</span>
              <span className="mt-0.5 text-[10px] text-[#5e5e5e]">{running ? "on the clock" : "not tracking"}</span>
            </Ring>
          </div>
          <p className="mt-2 text-center text-xs text-[#5e5e5e]">{running ? (running.note ? `Tracking · ${running.note}` : "Tracking · no note added") : viewer === "Natalie" ? "Ready when you are" : "Natalie's live work timer"}</p>
          {!running && (
            <Button className="pm-btn-orange mt-4 h-10 px-6" disabled={busy} onClick={async () => { setBusy(true); await act({ type: "timeStart", note: "" }, "Timer started"); setBusy(false); }}>
              <Play className="h-4 w-4" /> Start timer
            </Button>
          )}
          {running && (
            <Button className="pm-btn mt-4 h-10 px-6" disabled={busy} onClick={async () => { setBusy(true); await act({ type: "timeStop", id: running.id }, "Timer stopped · hours logged"); setBusy(false); }}>
              <Square className="h-4 w-4" /> Stop timer
            </Button>
          )}
          <div className="mt-4 grid w-full grid-cols-1 gap-1.5 sm:grid-cols-2">
            <Button type="button" className="pm-btn pm-btn-sm h-9" onClick={() => setQtOpen(true)}><Plus className="h-3.5 w-3.5" /> Quick Add Time</Button>
            <Button type="button" className="pm-btn-orange pm-btn-sm h-9" onClick={() => (onQuickAdd ? onQuickAdd() : go("board"))}><ClipboardList className="h-3.5 w-3.5" /> Log Task</Button>
          </div>
          <Dialog open={qtOpen} onOpenChange={setQtOpen}>
            <DialogContent className="max-w-sm">
              <DialogHeader><DialogTitle>Quick Add Time</DialogTitle></DialogHeader>
              <div className="mt-2 space-y-3">
                <div className="space-y-1.5"><Label>Date</Label><Input type="date" value={qtDate} max={londonDay(new Date().toISOString())} onChange={(e) => setQtDate(e.target.value)} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5"><Label>Hours</Label><Input type="number" min="0" max="23" value={qtH} onChange={(e) => setQtH(e.target.value)} /></div>
                  <div className="space-y-1.5"><Label>Minutes</Label><Input type="number" min="0" max="59" value={qtM} onChange={(e) => setQtM(e.target.value)} /></div>
                </div>
                <div className="space-y-1.5"><Label>What was it for? (optional)</Label><Input value={qtNote} onChange={(e) => setQtNote(e.target.value)} placeholder="e.g. QA report proofreading" /></div>
                <Button type="button" className="pm-btn-orange h-10 w-full" disabled={qtBusy} onClick={async () => {
                  const mins = (parseInt(qtH || "0", 10) || 0) * 60 + (parseInt(qtM || "0", 10) || 0);
                  if (!qtDate) { toast.error("Pick a date."); return; }
                  if (mins <= 0) { toast.error("Enter how long you worked."); return; }
                  setQtBusy(true);
                  const r = await act({ type: "timeAdd", date: qtDate, minutes: mins, note: qtNote.trim(), actor: "Natalie" }, "Time logged");
                  setQtBusy(false);
                  if (r !== null) { setQtOpen(false); setQtH(""); setQtM(""); setQtNote(""); }
                }}>{qtBusy ? "Saving…" : "Log time"}</Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
        ) : null}

        {isNat ? <MonthCalCard avail={(p.client?.portal_prefs?.availability ?? null) as Any} booked={((p.client?.portal_prefs?.booked ?? []) as Any[])} days={(p.client?.portal_prefs?.avail_days ?? null) as Any} cta={false} onCircle={() => go("availability")} onToggleDay={toggleDay} /> : null}
        {isNat ? boardCard : null}
      </div>
      )}

    </div>
  );
}

/* ---------------- monthly calendar ---------------- */

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const POSTIT_COLOURS = ["#FFF3B0", "#FFDCE5", "#D9EEFF", "#DFF5D3", "#F1E4FF", "#FFE7CF"];
const BOOK_CALL_URL = "https://calendar.google.com/calendar/u/0/r/eventedit?vcon=meet&dates=20261012T170000&hl=en&add=natalie@nine3designs.co.uk&text=Free%20discovery%20call%20with%20Nine3%20Designs&details=Free%2015-minute%20video%20call%20to%20discuss%20your%20project.%20Booked%20via%20nine3designs.co.uk";

function MonthCal({ avail, large, booked, onToggleDay, days }: { avail: Any; large?: boolean; booked?: Any[]; onToggleDay?: (dow: number) => void; days?: Any }) {
  const [off, setOff] = useState(0);
  const base = new Date();
  base.setDate(1);
  base.setMonth(base.getMonth() + off);
  const y = base.getFullYear(), m = base.getMonth();
  const label = base.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const firstDow = (new Date(y, m, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const now = new Date();
  const dayMap: Record<string, Any> = days && typeof days === "object" ? days : {};
  const dkey = (d: number) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const availSet = new Set<string>();
  if (avail?.week_start && Array.isArray(avail.days)) {
    const ws = new Date(avail.week_start + "T12:00:00Z");
    for (const d of avail.days as Any[]) if (d?.available) {
      const idx = DAY_NAMES.indexOf(String(d.day));
      if (idx >= 0) { const dt = new Date(ws); dt.setDate(ws.getDate() + idx); availSet.add(`${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}`); }
    }
  }
  const bookedSet = new Set<string>();
  const bookedWho = new Map<string, string>();
  for (const b of booked ?? []) if (b?.date) { bookedSet.add(String(b.date).slice(0, 10)); bookedWho.set(String(b.date).slice(0, 10), String((b as Any).who ?? "")); }
  const cells: (number | null)[] = [...Array(firstDow).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  return (
    <div>
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">{label}</p>
        <div className="flex items-center gap-1.5">
          <button type="button" aria-label="Previous month" onClick={() => setOff((o) => o - 1)} className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--pm-soft2)] text-[#1f2630] transition-colors hover:bg-[var(--pm-navy)] hover:text-white"><ChevronLeft className="h-3.5 w-3.5" /></button>
          <button type="button" aria-label="Next month" onClick={() => setOff((o) => o + 1)} className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--pm-soft2)] text-[#1f2630] transition-colors hover:bg-[var(--pm-navy)] hover:text-white"><ChevronRight className="h-3.5 w-3.5" /></button>
        </div>
      </div>
      <div className={`mt-3 grid grid-cols-7 ${large ? "gap-1.5" : "gap-1"} text-center`}>
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} className="text-[10px] font-semibold uppercase tracking-wide text-[#9aa0a6]">{d}</span>)}
        {cells.map((d, i) => d === null ? <span key={`b${i}`} /> : (() => {
          const today = d === now.getDate() && m === now.getMonth() && y === now.getFullYear();
          const dk = dkey(d);
          const info = dayMap[dk];
          const hrs = info?.from && info?.to ? `${info.from}\u2013${info.to}` : "";
          const isAvail = availSet.has(`${y}-${m}-${d}`) || !!info;
          const isBooked = bookedSet.has(`${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
          return (
            <span key={d} className={`flex flex-col items-center ${onToggleDay ? "cursor-pointer" : ""}`} onClick={onToggleDay ? () => onToggleDay(i % 7) : undefined}>
              <span title={isBooked ? "Booked call" : undefined} className={`flex items-center justify-center rounded-full ${large ? "h-9 w-9 text-sm" : "h-7 w-7 text-xs"} ${today ? "bg-[var(--pm-orange)] font-semibold text-[#3d2400]" : isAvail || isBooked ? "bg-[rgba(245,154,43,.14)] font-semibold text-[#a35803]" : "text-[#5e5e5e]"}`}>{d}</span>
              {hrs && large ? <span className="mt-0.5 text-[9px] font-semibold text-[#a35803]">{hrs}</span> : <span className="pm-dot mt-0.5" style={{ width: ".4rem", height: ".4rem", background: isBooked ? (bookedWho.get(`${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`) === "Jermaine" ? "#0d1c34" : "#f59a2b") : isAvail ? "#f59a2b" : "transparent" }} />}
            </span>
          );
        })())}
      </div>
      {(availSet.size > 0 || bookedSet.size > 0) ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#5e5e5e]">
          {availSet.size > 0 ? <span className="flex items-center gap-1.5"><span className="pm-dot" style={{ background: "#f59a2b" }} /> Natalie</span> : null}
          <span className="flex items-center gap-1.5"><span className="pm-dot" style={{ background: "#0d1c34" }} /> Jermaine</span>
          {bookedSet.size > 0 ? <span className="flex items-center gap-1.5"><span className="pm-dot" style={{ background: "#f59a2b" }} /> Booked calls</span> : null}
        </p>
      ) : null}
    </div>
  );
}

function MonthCalCard({ avail, booked, days, cta = true, onCircle, onToggleDay }: { avail: Any; booked?: Any[]; days?: Any; cta?: boolean; onCircle?: () => void; onToggleDay?: (dow: number) => void }) {
  return (
    <div className="pm-card flex flex-col p-6">
      <div className="flex w-full items-center justify-between">
        <h2 className="text-lg font-semibold">This month</h2>
        <button type="button" aria-label="Availability settings" onClick={onCircle} style={onCircle ? { cursor: "pointer" } : undefined}><span className="pm-circle"><CalendarDays className="h-4 w-4" /></span></button>
      </div>
      <div className="mt-3 flex-1">
        <MonthCal avail={avail} booked={booked} days={days} onToggleDay={onToggleDay} />
      </div>
      {cta ? (
        <a href={BOOK_CALL_URL} target="_blank" rel="noreferrer" className="pm-btn-orange mt-4 inline-flex h-10 items-center justify-center gap-2 px-5 text-sm no-underline">
          <CalendarDays className="h-4 w-4" /> Book a call with Natalie
        </a>
      ) : null}
    </div>
  );
}

function CalendarTab({ avail, days }: { avail: Any; days?: Any }) {
  const map: Record<string, Any> = days && typeof days === "object" ? days : {};
  const today = londonDay(new Date().toISOString());
  const upcoming = Object.keys(map)
    .filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && k >= today && map[k]?.from && map[k]?.to)
    .sort()
    .slice(0, 10);
  const dayFull = (k: string) => new Date(k + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "Europe/London" });
  return (
    <div className="space-y-4">
      <div className="pm-card p-6 md:p-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Calendar</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Natalie's availability · the days she's working and her hours</p>
          </div>
          <span className="pm-circle orange"><CalendarDays className="h-4 w-4" /></span>
        </div>
        <div className="mx-auto mt-6 max-w-xl">
          <MonthCal avail={avail} days={map} large />
        </div>
        <div className="mt-6 text-center">
          <a href={BOOK_CALL_URL} target="_blank" rel="noreferrer" className="pm-btn-orange inline-flex h-11 items-center justify-center gap-2 px-6 text-sm no-underline">
            <CalendarDays className="h-4 w-4" /> Book call with Natalie
          </a>
        </div>
      </div>
      <div className="pm-card p-6">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: "#f59a2b" }} /> Next available days</h3>
          <span className="pm-chip">{upcoming.length}</span>
        </div>
        {upcoming.length === 0 ? (
          <p className="pmt-empty mt-3">Nothing marked in yet · Natalie updates her days each month.</p>
        ) : (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {upcoming.map((k) => (
              <div key={k} className="flex items-center justify-between gap-2 rounded-xl border border-[#e6e8ea] bg-white px-3 py-2.5">
                <span className="min-w-0 truncate text-sm font-medium text-[#1f2630]">{dayFull(k)}</span>
                <span className="pm-chip flex-none">{map[k].from}–{map[k].to}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- notes (Sara's brain dump) ---------------- */

function NotesTab({ act, notes, jerm }: { act: Act; notes: Any[]; jerm?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <div className="pm-card p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Notes</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Your brain dump · ideas, reminders, anything</p>
          </div>
          <span className="pm-circle orange"><Pencil className="h-4 w-4" /></span>
        </div>
        <form className="mt-4" onSubmit={async (e) => { e.preventDefault(); if (!text.trim() || busy) return; setBusy(true); const r = await act({ type: "noteAdd", text: text.trim(), store: jerm ? "jerm" : undefined }, "Note saved"); if (r) setText(""); setBusy(false); }}>
          <Textarea autoFocus placeholder="Dump a thought..." value={text} onChange={(e) => setText(e.target.value)} rows={3} className="text-sm" />
          <div className="mt-2.5 flex justify-end">
            <Button type="submit" className="pm-btn-orange h-9 px-5" disabled={busy}>Save note</Button>
          </div>
        </form>
      </div>
      {notes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#d5dade] px-4 py-10 text-center text-sm text-[#5e5e5e]">Nothing jotted yet · your notes will collect here.</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {notes.map((n: Any, ni: number) => (
            <div key={n.id} className="pm-postit" style={{ background: POSTIT_COLOURS[ni % POSTIT_COLOURS.length], transform: `rotate(${ni % 2 ? 0.7 : -0.7}deg)` }}>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#3a3627]">{n.text}</p>
              <div className="mt-3 flex items-center justify-between border-t border-[#00000014] pt-2.5">
                <span className="text-[11px] text-[#7a7460]">{fmtDate(n.at)}</span>
                <IconBtn label="Delete note" danger={confirmDel === n.id} onClick={() => {
                  if (confirmDel === n.id) { act({ type: "noteDelete", id: n.id, store: jerm ? "jerm" : undefined }, "Note deleted"); setConfirmDel(null); }
                  else { setConfirmDel(n.id); setTimeout(() => setConfirmDel((k) => (k === n.id ? null : k)), 2600); }
                }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Jermaine (assessor) ---------------- */

function qaWrapDone(c: Any) {
  return ["interim", "final", "grammar", "filed"].filter((k) => c?.checks?.[`wrap:${k}`] === true).length;
}
function QaChip({ c }: { c: Any }) {
  if (c?.completed_at) return <span className="pm-chip navy">Complete ✓</span>;
  if (!c?.filing_date) return null;
  const done = qaWrapDone(c);
  return <span className={`pm-chip ${done === 4 ? "navy" : "line"}`}>Wrap-up {done}/4</span>;
}

function WrapSection({ c, act }: Any) {
  const [busyDone, setBusyDone] = useState(false);
  const [confirmDone, setConfirmDone] = useState(false);
  const fd = String(c?.filing_date ?? "");
  const target = (days: number) => {
    if (!fd) return "set the filing date first";
    const dte = new Date(fd + "T12:00:00Z");
    dte.setDate(dte.getDate() - days);
    return `aim for ${dte.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" })}`;
  };
  const step = (key: string, title: string, sub: string) => {
    const on = c?.checks?.[`wrap:${key}`] === true;
    return (
      <button key={key} type="button" aria-pressed={on} onClick={async () => { await act({ type: "caseCheck", id: c.id, key: `wrap:${key}`, done: !on }); }} className="pm-check-row w-full">
        <span className={`box ${on ? "on" : ""}`}><Check className="h-3.5 w-3.5" /></span>
        <span className="min-w-0 flex-1 text-left">
          <span className={`block text-sm ${on ? "text-[#9aa0a6] line-through" : "font-medium"}`}>{title}</span>
          <span className="block text-xs text-[#5e5e5e]">{sub}</span>
        </span>
      </button>
    );
  };
  return (
    <div className="space-y-4">
      <div className="pm-card p-5">
        <h3 className="text-lg font-semibold">Wrap-up · from draft to filed</h3>
        <p className="mt-1 text-xs text-[#5e5e5e]">Tick each step as you go{fd ? ` · filing date ${fd}` : ""} · file early if you can.</p>
        <div className="mt-3 space-y-1">
          {step("interim", "Interim QA sent to Sara", target(14))}
          {step("final", "Final QA done", target(7))}
          {step("grammar", "Grammar check with Natalie", "send to Natalie after final QA")}
          {step("filed", "Assessment filed", fd ? `due ${fd}` : "set the filing date first")}
        </div>
      </div>
      <div className="pm-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-semibold">{c?.completed_at ? "Assessment complete" : "All wrapped up?"}</h3>
            <p className="mt-0.5 text-xs text-[#5e5e5e]">{c?.completed_at ? `Marked complete ${fmtDate(String(c.completed_at).slice(0, 10))} · tap reopen to bring it back` : "Tick all four steps, then move this case to the completed list"}</p>
          </div>
          {c?.completed_at ? (
            <Button type="button" className="pm-btn h-10 flex-none px-6" disabled={busyDone} onClick={async () => { setBusyDone(true); await act({ type: "caseComplete", id: c.id, done: false }, "Assessment reopened"); setBusyDone(false); }}>Reopen assessment</Button>
          ) : confirmDone ? (
            <div className="flex flex-none gap-2">
              <Button type="button" className="pm-btn-green h-10 px-6" disabled={busyDone} onClick={async () => { setBusyDone(true); await act({ type: "caseComplete", id: c.id, done: true }, "Assessment marked complete 🎉"); setBusyDone(false); setConfirmDone(false); }}>Yes · mark complete</Button>
              <Button type="button" className="pm-btn h-10 px-5" onClick={() => setConfirmDone(false)}>Cancel</Button>
            </div>
          ) : (
            <Button type="button" className="pm-btn-green h-10 flex-none px-6" onClick={() => setConfirmDone(true)}><Check className="h-4 w-4" /> Mark complete</Button>
          )}
        </div>
      </div>
    </div>
  );
}

function JermDashboard({ p, rate, viewer, go, act }: Any) {
  const prefs = (p.client?.portal_prefs ?? {}) as Any;
  const myEntries: Any[] = (p.time ?? []).filter((e: Any) => String(e.created_by ?? "") === "Jermaine");
  const running: Any = myEntries.find((e: Any) => !e.ended_at) ?? null;
  const cards: Any[] = p.board ?? [];
  const myCards = cards.filter((c: Any) => splitAssign(c.notes).who === "Jermaine");
  const openTasks = myCards.filter((c: Any) => c.status !== "done");
  const cases: Any[] = (prefs.cases ?? []).filter((c: Any) => c.assigned === "Jermaine");
  const doneEntries = myEntries.filter((e: Any) => e.ended_at && Number(e.minutes) > 0);
  const today = londonDay(new Date().toISOString());
  const monday = weekStart(today);
  const weekMins = doneEntries.filter((e: Any) => weekStart(londonDay(e.started_at ?? e.created_at)) === monday).reduce((s: number, e: Any) => s + Number(e.minutes), 0);
  const unbilled = doneEntries.filter((e: Any) => !e.billed);
  const periods: Any[] = Array.isArray(prefs.rate_periods) ? prefs.rate_periods : [];
  const rateForDay = (day: string) => { let r = 17; for (const pp of periods) { const from = String(pp?.from ?? ""); if (from && from <= day) r = Number(pp.rate) || r; } return r; };
  const unbilledTotal = unbilled.reduce((s: number, e: Any) => s + (Number(e.minutes) / 60) * rateForDay(String(e.started_at ?? e.created_at).slice(0, 10)), 0);
  const [busy, setBusy] = useState(false);
  const secs = running ? Math.max(0, Math.floor((Date.now() - Date.parse(running.started_at)) / 1000)) : 0;
  const qaDue = cases.filter((c: Any) => c.filing_date && !c.completed_at && qaWrapDone(c) < 4).sort((a: Any, b: Any) => String(a.filing_date).localeCompare(String(b.filing_date)));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Tile icon={<Clock className="h-5 w-5" />} label="This week" value={fmtMins(weekMins)} sub="hours logged · your timer" onClick={() => go("time")} />
        <Tile icon={<ListTodo className="h-5 w-5" />} tone="dark" label="My tasks" value={String(openTasks.length)} sub="assigned to you" onClick={() => go("mytodo")} />
        <Tile icon={<FolderOpen className="h-5 w-5" />} tone="navy" label="My cases" value={String(cases.filter((c: Any) => !c.completed_at).length)} sub="assessments on your desk" onClick={() => go("cases")} />
      </div>

      <TrackerSummary p={p} viewer={viewer} go={go} />

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="pm-card flex flex-col items-center p-6">
          <div className="flex w-full items-center justify-between">
            <h2 className="text-lg font-semibold">Time tracker</h2>
            <button type="button" aria-label="Open time tracking" onClick={() => go("time")} className="pm-circle"><Clock className="h-4 w-4" /></button>
          </div>
          <div className="mt-2">
            <Ring frac={running ? (secs % 480) / 480 : 0}>
              <span className="timer-num text-[1.35rem] font-semibold tracking-tight md:text-2xl">{running ? hms(Date.now() - Date.parse(running.started_at)) : "00:00:00"}</span>
              <span className="mt-0.5 text-[10px] text-[#5e5e5e]">{running ? "on the clock" : "not tracking"}</span>
            </Ring>
          </div>
          <p className="mt-2 text-center text-xs text-[#5e5e5e]">{running ? (running.note ? `Tracking · ${running.note}` : "Tracking · no note added") : "Ready when you are"}</p>
          {!running ? (
            <Button className="pm-btn-orange mt-4 h-10 px-6" disabled={busy} onClick={async () => { setBusy(true); await act({ type: "timeStart", note: "", actor: viewer }, "Timer started"); setBusy(false); }}>
              <Play className="h-4 w-4" /> Start timer
            </Button>
          ) : (
            <Button className="pm-btn mt-4 h-10 px-6" disabled={busy} onClick={async () => { setBusy(true); await act({ type: "timeStop", id: running.id }, "Timer stopped · hours logged"); setBusy(false); }}>
              <Square className="h-4 w-4" /> Stop timer
            </Button>
          )}
        </div>
        <MonthCalCard avail={(prefs.availability ?? null) as Any} booked={((prefs.booked ?? []) as Any[])} cta={false} />
        <div className="pm-card p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">QA pipeline</h2>
            <button type="button" aria-label="Open cases" onClick={() => go("cases")} className="pm-circle"><FolderOpen className="h-4 w-4" /></button>
          </div>
          <p className="mt-1 text-xs text-[#5e5e5e]">Wrap-up steps left per case · file early if you can</p>
          {qaDue.length === 0 ? <p className="pmt-empty mt-4">Nothing waiting · your cases are all wrapped up.</p> : (
            <ul className="mt-4 space-y-3">
              {qaDue.slice(0, 5).map((c: Any) => (
                <li key={c.id} className="flex items-center gap-3">
                  <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full text-xs font-bold" style={{ background: daysUntil(c.filing_date) <= 7 ? "rgba(192,57,43,.12)" : "rgba(245,154,43,.14)", color: daysUntil(c.filing_date) <= 7 ? "#c0392b" : "#a35803" }}>{daysUntil(c.filing_date)}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{c.title}</p>
                    <p className="text-[11px] text-[#5e5e5e]">Wrap-up {qaWrapDone(c)}/4 · files {fmtDate(c.filing_date)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- my to do (Sara) ---------------- */

function MyTodoTab({ p, viewer, act }: { p: Any; viewer: string; act: Act }) {
  const cards: Any[] = p.board ?? [];
  const me = viewer === "Jermaine" ? "Jermaine" : "Sara";
  const mine = me === "Jermaine" ? cards.filter((c: Any) => splitAssign(c.notes).who === "Jermaine") : cards;
  const archived: Any[] = Array.isArray(p.archived) ? p.archived : [];
  const [showDone, setShowDone] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [composer, setComposer] = useState<null | "normal" | "urgent">(null);

  const notes: Any[] = ((p.client?.portal_prefs?.[viewer === "Jermaine" ? "jerm_notes" : "sara_notes"] ?? []) as Any[]);
  const open_ = mine.filter((c: Any) => c.status !== "done");
  const urg = open_.filter((c: Any) => c.important);
  const doing = open_.filter((c: Any) => c.status === "doing");
  const done = mine.filter((c: Any) => c.status === "done").sort((a: Any, b: Any) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const sortDue = (list: Any[]) => [...list].sort((a: Any, b: Any) => ((b.important ? 1 : 0) - (a.important ? 1 : 0)) || String(a.due_date ?? "9999-99-99").localeCompare(String(b.due_date ?? "9999-99-99")) || Number(a.position) - Number(b.position));

  const toggle = async (c: Any) => {
    setBusy(c.id);
    await act({ type: "cardEdit", id: c.id, status: c.status === "done" ? "todo" : "done", actor: viewer }, c.status === "done" ? "Moved back to To do" : "Ticked off");
    setBusy(null);
  };

  const stat = (label: string, value: number | string, tone: string, icon: Any) => (
    <div className="pm-card flex items-center gap-3.5 p-4">
      <span className="flex h-11 w-11 flex-none items-center justify-center rounded-2xl" style={{ background: `${tone}1a`, color: tone }}>{icon}</span>
      <div className="min-w-0">
        <p className="text-2xl font-semibold leading-none tracking-tight text-[#0d1c34]">{value}</p>
        <p className="mt-1.5 truncate text-xs font-medium text-[#5e5e5e]">{label}</p>
      </div>
    </div>
  );

  const tickRow = (c: Any) => (
    <div key={c.id} className={`pmt-row ${c.status === "done" ? "done" : ""}`}>
      <div className="flex items-start gap-2.5">
        <button type="button" aria-label={c.status === "done" ? "Mark as not done" : "Tick off"} disabled={busy === c.id} onClick={() => toggle(c)}
          className={`pm-tickbtn mt-0.5 flex-none ${c.status === "done" ? "" : ""}`}
          style={c.status === "done" ? { background: "#2e9e5b", borderColor: "#2e9e5b", color: "#fff" } : undefined}>
          <Check className="h-3.5 w-3.5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className={`text-sm font-semibold leading-snug ${c.status === "done" ? "text-[#5e5e5e] line-through" : "text-[#0d1c34]"}`}>{c.title}</p>
            {c.important ? <span className="pm-urgent-chip"><Flag className="h-3 w-3" /> Urgent</span> : null}
            {splitAssign(c.notes).who ? <AssignChip who={splitAssign(c.notes).who} /> : (viewer !== "Jermaine" ? <span className="pm-chip" style={{ background: "rgba(13,28,52,.05)", color: "#6b7480" }}>Unassigned</span> : null)}
            {c.due_date ? <span className={`pmt-due ${c.status !== "done" ? dueState(c.due_date) : ""}`}><CalendarDays className="h-3 w-3" /> Due {fmtDue(c.due_date)}</span> : null}
          </div>
          {splitAssign(c.notes).rest ? <p className="pmt-detail">{splitAssign(c.notes).rest}</p> : null}
          {Array.isArray(c.files) && c.files.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(c.files as Any[]).map((f: Any, k: number) => (
                <button key={k} type="button" className="pm-filechip" title={`Download ${f.name}`} onClick={async () => { const r = await act({ type: "cardFilesGet", id: c.id }); const m = (r?.files ?? []).find((x: Any) => x?.name === f.name); if (m?.dataUri) openFileHref(m.dataUri, m.name); }}><Paperclip className="h-3 w-3 flex-none" /><span className="max-w-36 truncate">{f.name}</span></button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const panel = (label: string, sub: string, items: Any[], empty: string, tone: string) => (
    <div className="pm-card p-5">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: tone }} /> {label}</h3>
        <span className="pm-chip">{items.length}</span>
      </div>
      <p className="mt-1 text-xs text-[#5e5e5e]">{sub}</p>
      {items.length === 0 ? <p className="pmt-empty mt-3">{empty}</p> : <div className="mt-3 space-y-2">{items.slice(0, 60).map(tickRow)}</div>}
    </div>
  );

  return (
    <div className="space-y-4">
      <style>{PMT_STYLES}</style>
      <style>{PM_STYLES}</style>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">My To Do</h2>
          <p className="mt-0.5 text-xs text-[#5e5e5e]">Everything on the Task board · tick things off as you go</p>
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:items-end">
          <Button className="pm-btn" onClick={() => setComposer(composer === "normal" ? null : "normal")}><Plus className="h-4 w-4" /> Add New Task</Button>
          <Button className="pm-btn-orange" onClick={() => setComposer(composer === "urgent" ? null : "urgent")}><Flag className="h-4 w-4" /> Add Urgent Task</Button>
        </div>
      </div>
      {composer && (
        <AddComposer col="mytodo" startImportant={composer === "urgent"} onCancel={() => setComposer(null)} onSubmit={async (title, notes, files, important, due) => {
          const r = await act({ type: "cardAdd", title, notes, status: "todo", actor: viewer, important: !!important, due_date: due || undefined }, important ? "Urgent task added" : "Task added");
          if (r?.id && files.length) await act({ type: "cardFiles", id: r.id, files, actor: viewer }, "File attached to task");
          if (r) setComposer(null);
          return r;
        }} />
      )}

      {mine.length === 0 ? (
        <div className="pmt-empty">Nothing assigned to you yet · tasks appear here when Natalie or you add one with your name on.</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {stat("Urgent tasks", urg.length, "#e5484d", <Flag className="h-5 w-5" />)}
            {stat("Outstanding tasks", open_.length, "#0d1c34", <ClipboardList className="h-5 w-5" />)}
            {stat("In progress", doing.length, "#f59a2b", <ListTodo className="h-5 w-5" />)}
            {stat("Completed tasks", done.length, "#2e9e5b", <Check className="h-5 w-5" />)}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {panel("To do", "Straight from the Task board · nearest due first", sortDue(open_.filter((c: Any) => c.status !== "doing")), "The To Do column is empty.", "#0d1c34")}
            {panel("Urgent tasks", "Flagged · do these first", sortDue(urg), "Nothing urgent · good news.", "#e5484d")}
          </div>

          <div className="pm-card p-5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><StickyNote className="h-4 w-4 text-[#d97406]" /> My notepad</h3>
              <span className="pm-chip">{notes.length}</span>
            </div>
            <p className="mt-1 text-xs text-[#5e5e5e]">Quick jottings · these also appear on your Notes page</p>
            <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={async (e: Any) => { e.preventDefault(); if (!noteText.trim() || noteBusy) return; setNoteBusy(true); const r = await act({ type: "noteAdd", text: noteText, store: viewer === "Jermaine" ? "jerm" : undefined }, "Noted"); setNoteBusy(false); if (r !== null) setNoteText(""); }}>
              <Input value={noteText} onChange={(e: Any) => setNoteText(e.target.value)} placeholder="Jot something down…" className="h-10" />
              <Button type="submit" className="pm-btn-orange h-10 px-6" disabled={noteBusy}>{noteBusy ? "…" : "Add"}</Button>
            </form>
            {notes.length === 0 ? <p className="pmt-empty mt-3">Your notepad is empty.</p> : (
              <ul className="mt-3 space-y-2">
                {notes.slice(0, 6).map((n: Any) => (
                  <li key={n.id} className="pm-row flex items-start gap-2.5 px-3 py-2.5">
                    <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">{n.text}</p>
                    <span className="flex-none text-[11px] text-[#9aa0a6]">{relDay(n.at)}</span>
                    <IconBtn label="Delete note" onClick={async () => { await act({ type: "noteDelete", id: n.id, store: viewer === "Jermaine" ? "jerm" : undefined }, "Note deleted"); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="pm-card p-5">
            <div className="flex w-full items-center justify-between gap-2">
              <button type="button" onClick={() => setShowDone((o: boolean) => !o)} className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: "#2e9e5b" }} /> Completed</h3>
                <span className="pm-chip">{done.length}{done.length ? (showDone ? " · hide" : " · show") : ""}</span>
              </button>
              {done.length > 0 ? <button type="button" onClick={async () => { await act({ type: "cardArchive" }, "Completed tasks archived"); }} className="flex-none rounded-full bg-[#eef0f2] px-3 py-1.5 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b] hover:text-[#3d2400]">Archive</button> : null}
            </div>
            {showDone && (done.length === 0 ? <p className="pmt-empty mt-3">Completed tasks will collect here.</p> : <div className="mt-3 space-y-2">{done.slice(0, 12).map(tickRow)}</div>)}
          </div>

          {archived.length > 0 && (
            <div className="pm-card p-5">
              <div className="flex w-full items-center justify-between gap-2">
                <button type="button" onClick={() => setShowArchived((o: boolean) => !o)} className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: "#9aa0a6" }} /> Archived</h3>
                  <span className="pm-chip">{archived.length}{showArchived ? " · hide" : " · show"}</span>
                </button>
                <button type="button" onClick={async () => { await act({ type: "cardRestore", all: true }, "Archived tasks restored"); }} className="flex-none rounded-full bg-[#eef0f2] px-3 py-1.5 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b] hover:text-[#3d2400]">Restore all</button>
              </div>
              <p className="mt-1 text-xs text-[#5e5e5e]">Old completed tasks · tucked away to keep your list tidy</p>
              {showArchived && (
                <div className="mt-3 space-y-2">
                  {archived.slice(0, 40).map((c: Any) => (
                    <div key={c.id} className="pmt-row done flex items-center gap-2.5">
                      <p className="min-w-0 flex-1 truncate text-sm font-medium text-[#5e5e5e]">{c.title}</p>
                      <span className="flex-none text-xs text-[#9aa0a6]">{c.updated_at ? relDay(c.updated_at) : ""}</span>
                      <button type="button" onClick={async () => { await act({ type: "cardRestore", ids: [c.id] }, "Task restored"); }} className="flex-none rounded-full bg-[#eef0f2] px-2.5 py-1 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b]">Restore</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------------- cases (Sara) ---------------- */

const CASE_CHECKLIST: { k: string; t: string; plain?: boolean; enq?: boolean; heading?: boolean; dd?: boolean }[] = [
  { k: "0", t: "Instruction", plain: true },
  { k: "1", t: "Format of the assessment", plain: true },
  { k: "2", t: "Enquiries and interviews undertaken", plain: true, enq: true },
  { k: "3", t: "Executive Summary (background)", plain: true },
  { k: "4", t: "Summary of the child's needs", plain: true },
  { k: "5", t: "Analysis - Social, Family & Environment History x2", plain: true },
  { k: "6", t: "Analysis of ability to meet children's needs", plain: true, dd: true },
  { k: "7", t: "Teaching needs", plain: true },
  { k: "8", t: "Recommendation", plain: true },
  { k: "9", t: "Family History & Functioning" },
  { k: "ph1", t: "Physical health" },
  { k: "mh1", t: "Mental health" },
  { k: "13", t: "Relationships" },
  { k: "d1", t: "Domestic abuse" },
  { k: "10", t: "Education and Employment" },
  { k: "11", t: "Forensic History" },
  { k: "12", t: "Alcohol and Drugs" },
  { k: "15", t: "Routine" },
  { k: "p1", t: "Pace of learning" },
  { k: "14", t: "Independence Skills" },
  { k: "16", t: "Housing" },
  { k: "17", t: "Social integration" },
  { k: "c1", t: "Community resources" },
  { k: "18", t: "Money" },
  { k: "19", t: "Wider Family and Support Network" },
  { k: "pcap", t: "PARENTING CAPACITY", heading: true },
  { k: "25", t: "Basic care" },
  { k: "26", t: "Ensuring safety" },
  { k: "mr1", t: "Managing risk" },
  { k: "27", t: "Emotional Warmth" },
  { k: "28", t: "Stimulation" },
  { k: "29", t: "Guidance and Boundaries" },
  { k: "30", t: "Stability" },
  { k: "20", t: "Working with professionals" },
  { k: "cdneeds", t: "CHILD'S DEVELOPMENTAL NEEDS", heading: true },
  { k: "21", t: "Health" },
  { k: "edu1", t: "Child Education" },
  { k: "22", t: "Emotional and Behavioural Development" },
  { k: "23", t: "Identity" },
  { k: "f1", t: "Family and social relationships" },
  { k: "24", t: "Social presentation and self care skills" },
  { k: "31", t: "Answers to questions from instruction", plain: true },
  { k: "32", t: "Declaration", plain: true },
  { k: "33", t: "Photos taken in family time and attached to report", plain: true },
];

const ENQ_GROUPS: { label: string; items: string[] }[] = [
  { label: "READING", items: ["Health / medical documents", "Police records / disclosure", "Previous Court bundle/s", "Private law documents", "Social Care case files (if necessary)", "Read contact / Family Time records"] },
  { label: "INTERVIEW - PROFESSIONALS", items: ["Social Worker", "Health visitor", "Foster carers", "Family time supervisors", "School staff", "Nursery staff", "Family support worker"] },
  { label: "SUPPORT NETWORK", items: ["Adult children", "Family members", "Friends"] },
];

const FORMK_CHECKLIST: { t: string; na?: boolean }[] = [
  { t: "Details about the child/ren" },
  { t: "Details about siblings", na: true },
  { t: "Details about the carer/s" },
  { t: "Details about the parent/s" },
  { t: "Genogram" },
  { t: "Introduction to the child/ren and their history" },
  { t: "Introduction to the carer/s and their relationship with the child/ren" },
  { t: "Introduction to the parent/s" },
  { t: "Details of any children or other adults in the household" },
  { t: "Child/ren's health and education history" },
  { t: "Parental health, education and employment history" },
  { t: "Work undertaken to complete assessment" },
  { t: "Recommendation (Part 1)" },
  { t: "How have the carer/s' experiences influenced the person they are now - childhood" },
  { t: "How have the carer/s' experiences influenced the person they are now - adulthood and caring for children" },
  { t: "How have the carer/s' experiences influenced the person they are now - adult relationships" },
  { t: "How have the carer/s' experiences influenced the person they are now - education and employment" },
  { t: "How will the carer/s' health and lifestyle influence their care of the child/ren?" },
  { t: "How will the carer/s meet the child/ren's needs throughout childhood, into young adulthood and beyond?" },
  { t: "Describe family relationships both within the home and with wider family members" },
  { t: "How will the carer/s' financial situation be affected by caring for the child/ren?" },
  { t: "How will the carer/s' housing be affected by caring for the child/ren?" },
  { t: "How will the carer/s' household and work commitments be managed whilst caring for the child/ren?" },
  { t: "How will important people in the carer/s' life and wider community be able to support them in their care of the child/ren?" },
  { t: "Summary of analysis - strengths, vulnerabilities and meaning for the child" },
  { t: "Recommendation (final)" },
  { t: "Prospective kinship carer/s' comments on the assessment" },
  { t: "Team manager comments" },
  { t: "Signatures completed" },
  { t: "Checks & references: DBS" },
  { t: "Checks & references: Local authority records" },
  { t: "Checks & references: Medical report" },
  { t: "Checks & references: Nursery/school/college" },
  { t: "Checks & references: Employer" },
  { t: "Checks & references: Home visit" },
  { t: "Checks & references: Health and safety" },
  { t: "Checks & references: Other", na: true },
  { t: "References" },
];

function caseProgress(c: Any) {
  if (c?.form_k) {
    const done = FORMK_CHECKLIST.filter((_x: Any, i: number) => c?.checks?.[`check:${i}`] === true).length;
    return { done, total: FORMK_CHECKLIST.length };
  }
  const items: Any[] = CASE_CHECKLIST.filter((x: Any) => !x.heading);
  const done = items.filter((x: Any) => c?.checks?.[`check:${x.k}`] === true).length;
  return { done, total: items.length };
}

function ageFromDob(dob: string) {
  if (!dob) return "";
  const d = new Date(dob + "T00:00:00");
  if (isNaN(d.getTime())) return "";
  const t = new Date();
  let a = t.getFullYear() - d.getFullYear();
  const m = t.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && t.getDate() < d.getDate())) a--;
  if (a < 0) return "Not born yet";
  if (a < 2) { const mo = Math.round((Date.now() - d.getTime()) / (86400000 * 30.44)); return `${mo} month${mo === 1 ? "" : "s"} old`; }
  return `${a} year${a === 1 ? "" : "s"} old`;
}

function daysUntil(d: string) {
  if (!d) return 0;
  const f = new Date(d + "T00:00:00");
  const t = new Date();
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  return Math.round((f.getTime() - today.getTime()) / 86400000);
}

function filingTone(d: string) {
  const n = daysUntil(d);
  if (n <= 20) return { c: "#a3262b", bg: "rgba(229,72,77,.16)", label: "Red" };
  if (n <= 35) return { c: "#a35803", bg: "rgba(245,154,43,.2)", label: "Amber" };
  return { c: "#1d6b3a", bg: "rgba(46,158,91,.16)", label: "Green" };
}

const MALD_COLOURS = [
  { k: "green", bg: "#e7f5ec", solid: "#2e9e5b", text: "#1d6b3a" },
  { k: "amber", bg: "#fdf3e0", solid: "#f59a2b", text: "#a35803" },
  { k: "red", bg: "#fdeaea", solid: "#e5484d", text: "#a3262b" },
];

function ColourDot({ k }: Any) {
  const c = MALD_COLOURS.find((x) => x.k === k);
  if (!c) return null;
  return <span className="pm-dot" style={{ background: c.solid }} />;
}

function NotesBox({ initial, onSave }: Any) {
  const [v, setV] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-2">
      <textarea value={v} onChange={(e: Any) => setV(e.target.value)} rows={3} placeholder="Summary of what was said…" className="w-full rounded-xl border border-[#d5dade] bg-white p-3 text-sm text-[#0d1c34] outline-none focus:border-[#f59a2b]" />
      <button type="button" disabled={busy} onClick={async () => { setBusy(true); await onSave({ notes: v }); setBusy(false); }} className="pm-btn mt-2 h-8 px-3 text-xs">{busy ? "Saving…" : "Save summary"}</button>
    </div>
  );
}

function ChecklistItem({ label, k, c, act, na, plain, enquiries, tabs, dd }: Any) {
  const [open, setOpen] = useState(false);
  const [enqOpen, setEnqOpen] = useState(false);
  const [who, setWho] = useState("mum");
  const [addChild, setAddChild] = useState(false);
  const [childName, setChildName] = useState("");
  const childList: string[] = Array.isArray(c.mald_children) ? c.mald_children : [];
  const val = c.checks?.[`check:${k}`];
  const on = val === true;
  const naOn = val === "na";
  const mald = c.mald?.[String(k)] ?? {};
  const slotKey = tabs ? who : "all";
  const slot = mald[slotKey] ?? {};
  const save = async (patch: Any) => { await act({ type: "caseMald", id: c.id, item: k, who: slotKey, ...patch }); };
  const ddFlags: Any = slot.flags ?? {};
  const setFlag = async (key: string, on: boolean) => { await save({ flags: { ...ddFlags, [key]: on } }); };
  const saveChildren = async (list: string[]) => { await act({ type: "caseSave", id: c.id, key: "mald_children", content: JSON.stringify(list) }); };
  const addExtraChild = async () => {
    if (childList.length >= 8) { toast.error("Up to 8 extra children per case."); return; }
    const nm = (childName.trim() || `Child ${childList.length + 1}`).slice(0, 60);
    setChildName(""); setAddChild(false);
    await saveChildren([...childList, nm]);
    setWho(`child:${childList.length}`);
  };
  const removeExtraChild = async (idx: number) => {
    if (who === `child:${idx}`) setWho("mum");
    await act({ type: "caseMaldChildRemove", id: c.id, idx });
  };
  return (
    <li className="rounded-xl border border-transparent transition-colors hover:border-[#e6e8ea]">
      <div className="flex items-center gap-1">
        <button type="button" aria-pressed={on} onClick={async () => { await act({ type: "caseCheck", id: c.id, key: `check:${k}`, done: !on }); }} className="pm-check-row w-full">
          <span className={`box ${on ? "on" : ""}`}><Check className="h-3.5 w-3.5" /></span>
          <span className={`min-w-0 flex-1 text-left text-sm ${on || naOn ? "text-[#9aa0a6] line-through" : "font-medium"}`}>{label}</span>
          {naOn ? <span className="pm-chip orange flex-none">N/A</span> : null}
          {dd && (ddFlags.strengths || ddFlags.reservations) ? <span className="pm-chip flex-none">{[ddFlags.strengths ? "Strengths" : "", ddFlags.reservations ? "Reservations / risks" : ""].filter(Boolean).join(" · ")}</span> : null}
          {mald.all?.colour ? <ColourDot k={mald.all.colour} /> : null}
          {mald.mum?.colour ? <ColourDot k={mald.mum.colour} /> : null}
          {mald.dad?.colour ? <ColourDot k={mald.dad.colour} /> : null}
          {childList.map((_nm: string, ci: number) => (mald[`child:${ci}`]?.colour ? <ColourDot key={`cd${ci}`} k={mald[`child:${ci}`].colour} /> : null))}
        </button>
        {na ? <button type="button" aria-pressed={naOn} onClick={() => act({ type: "caseCheck", id: c.id, key: `check:${k}`, done: false, na: !naOn })} className={`flex-none rounded-full px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${naOn ? "bg-[#a35803] text-white" : "bg-[#eef0f2] text-[#0d1c34] hover:bg-[#f59a2b] hover:text-[#3d2400]"}`}>N/A</button> : null}
        {enquiries ? (
          <button type="button" onClick={() => setEnqOpen((o: boolean) => !o)} aria-expanded={enqOpen} className="flex-none rounded-full bg-[#eef0f2] px-2.5 py-1.5 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#e2e5e9]">{enqOpen ? "Hide list" : "Enquiries & interviews"}</button>
        ) : null}
        {(!plain && !enquiries) || dd ? (
          <button type="button" onClick={() => setOpen((o: boolean) => !o)} aria-expanded={open} className="flex-none rounded-full bg-[#eef0f2] px-2.5 py-1.5 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b] hover:text-[#3d2400]">{open ? "Close" : (dd ? "Strengths / Reservations" : "Colours & notes")}</button>
        ) : null}
      </div>
      {enquiries && enqOpen && (
        <div className="border-t border-[#eef0f2] px-1 pb-3 pt-3">
          <p className="px-1 pb-1 text-[11px] text-[#9aa0a6]">Tick each one off when it's complete · no colours here, just done or not done</p>
          {ENQ_GROUPS.map((g: Any, gi: number) => {
            const gDone = g.items.filter((_x: string, ii: number) => c.checks?.[`enq:${gi}:${ii}`] === true).length;
            return (
              <div key={g.label} className="mt-2 rounded-xl bg-[#fafbfc] p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold tracking-wide text-[#0d1c34]">{g.label}</p>
                  <span className="pm-chip">{gDone}/{g.items.length}</span>
                </div>
                <ul className="mt-1.5 space-y-0.5">
                  {g.items.map((it: string, ii: number) => {
                    const on = c.checks?.[`enq:${gi}:${ii}`] === true;
                    return (
                      <li key={it}>
                        <button type="button" aria-pressed={on} onClick={async () => { await act({ type: "caseCheck", id: c.id, key: `enq:${gi}:${ii}`, done: !on }); }} className="pm-check-row w-full">
                          <span className={`box ${on ? "on" : ""}`}><Check className="h-3.5 w-3.5" /></span>
                          <span className={`min-w-0 flex-1 text-left text-sm ${on ? "text-[#9aa0a6] line-through" : "font-medium"}`}>{it}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      )}
      {open && (
        <div className="border-t border-[#eef0f2] px-1 pb-3 pt-3">
          {tabs && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {[{ k: "mum", l: "Mum" }, { k: "dad", l: "Dad" }].map((w) => (
                <button key={w.k} type="button" onClick={() => setWho(w.k)} className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${who === w.k ? "bg-[#0d1c34] text-white" : "bg-[#eef0f2] text-[#0d1c34] hover:bg-[#e2e5e9]"}`}>{w.l}</button>
              ))}
              {childList.map((nm: string, ci: number) => (
                <span key={`ct${ci}`} className="relative inline-flex">
                  <button type="button" onClick={() => setWho(`child:${ci}`)} className={`rounded-full py-1.5 pl-3.5 pr-7 text-xs font-semibold transition-colors ${who === `child:${ci}` ? "bg-[#0d1c34] text-white" : "bg-[#eef0f2] text-[#0d1c34] hover:bg-[#e2e5e9]"}`}>{nm || `Child ${ci + 1}`}</button>
                  <button type="button" aria-label="Remove child tab" onClick={() => removeExtraChild(ci)} className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-bold text-[#9aa0a6] hover:text-[#a3262b]">×</button>
                </span>
              ))}
              {addChild ? (
                <span className="inline-flex items-center gap-1">
                  <input autoFocus value={childName} onChange={(e: Any) => setChildName(e.target.value)} onKeyDown={(e: Any) => { if (e.key === "Enter") { e.preventDefault(); addExtraChild(); } }} placeholder="Child's name" className="h-7 w-36 rounded-full border border-[#d5dade] bg-white px-3 text-xs text-[#0d1c34] outline-none focus:border-[#f59a2b]" />
                  <button type="button" onClick={() => addExtraChild()} className="rounded-full bg-[#0d1c34] px-3 py-1.5 text-xs font-semibold text-white">Add</button>
                  <button type="button" onClick={() => { setAddChild(false); setChildName(""); }} className="rounded-full bg-[#eef0f2] px-3 py-1.5 text-xs font-semibold text-[#0d1c34]">Cancel</button>
                </span>
              ) : (
                <button type="button" onClick={() => setAddChild(true)} className="rounded-full border border-dashed border-[#c8cdd3] px-3.5 py-1.5 text-xs font-semibold text-[#5e5e5e] transition-colors hover:border-[#f59a2b] hover:text-[#0d1c34]">+ Add child</button>
              )}
            </div>
          )}
          {dd ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-pressed={!!ddFlags.strengths} onClick={() => setFlag("strengths", !ddFlags.strengths)} className={`pm-check-row w-auto rounded-xl px-3 py-2 ${ddFlags.strengths ? "bg-[#f2faf5]" : ""}`}>
                <span className={`box ${ddFlags.strengths ? "on" : ""}`}><Check className="h-3.5 w-3.5" /></span>
                <span className={`text-sm ${ddFlags.strengths ? "font-semibold text-[#1d6b3a]" : "font-medium"}`}>Strengths</span>
              </button>
              <button type="button" aria-pressed={!!ddFlags.reservations} onClick={() => setFlag("reservations", !ddFlags.reservations)} className={`pm-check-row w-auto rounded-xl px-3 py-2 ${ddFlags.reservations ? "bg-[#fdf4f3]" : ""}`}>
                <span className={`box ${ddFlags.reservations ? "on" : ""}`}><Check className="h-3.5 w-3.5" /></span>
                <span className={`text-sm ${ddFlags.reservations ? "font-semibold text-[#a3262b]" : "font-medium"}`}>Reservations / risks</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {MALD_COLOURS.map((col) => (
                <button key={col.k} type="button" onClick={() => save({ colour: col.k })} aria-pressed={slot.colour === col.k} className="rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all" style={slot.colour === col.k ? { background: col.solid, color: "#fff" } : { background: col.bg, color: col.text }}>{col.k.charAt(0).toUpperCase() + col.k.slice(1)}</button>
              ))}
            </div>
          )}
          {!dd && <NotesBox key={slotKey} initial={slot.notes} onSave={save} />}
        </div>
      )}
    </li>
  );
}

function QaSection({ c, act, slot, label, hint }: Any) {
  const [date, setDate] = useState(String(c?.qa?.[`${slot}:date`] ?? ""));
  const [dateBusy, setDateBusy] = useState(false);
  const [uploading, setUploading] = useState<"" | "report" | "amend">("");
  const saveDate = async (v: string) => {
    setDate(v);
    setDateBusy(true);
    await act({ type: "caseSave", id: c.id, key: `qa:${slot}:date`, content: v }, "QA date saved");
    setDateBusy(false);
  };
  const upload = async (kind: "report" | "amend", fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    setUploading(kind);
    const read = await Promise.all(Array.from(fileList).map((f: Any) => new Promise<Any>((res) => { const r = new FileReader(); r.onload = () => res({ name: f.name, dataUri: String(r.result) }); r.onerror = () => res(null); r.readAsDataURL(f); })));
    const clean = read.filter(Boolean);
    const total = clean.reduce((s2: number, f: Any) => s2 + (f?.dataUri?.length ?? 0), 0);
    if (total > 6_200_000) { toast.error("Those files are too large altogether · keep uploads under about 4 MB."); setUploading(""); return; }
    const r = await act({ type: "caseQaFiles", id: c.id, slot, kind, files: clean }, kind === "report" ? "Report uploaded" : "Amendment file uploaded");
    setUploading("");
  };
  const reports: Any[] = ((c?.qa?.[`${slot}:report`] ?? []) as Any[]);
  const amends: Any[] = ((c?.qa?.[`${slot}:amend`] ?? []) as Any[]);
  const dl = (f: Any) => { if (f?.dataUri) openFileHref(f.dataUri, f.name); };
  const fileRow = (f: Any, kind: "report" | "amend") => (
    <li key={f.id} className="pm-row flex items-center gap-2.5 px-3 py-2.5">
      <FileText className="h-4 w-4 flex-none text-[#d97406]" />
      <button type="button" className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline" onClick={() => dl(f)}>{f.name}</button>
      <span className="flex-none text-[11px] text-[#9aa0a6]">{f.at ? relDay(f.at) : ""}</span>
      <IconBtn label="Delete file" onClick={async () => { await act({ type: "caseQaFileDelete", id: c.id, slot, kind, fileId: f.id }, "File removed"); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
    </li>
  );
  return (
    <div className="space-y-4">
      <div className="pm-card p-5">
        <h3 className="text-lg font-semibold">{label} · QA report</h3>
        <p className="mt-1 text-xs text-[#5e5e5e]">{hint}</p>
        <input type="file" multiple className="hidden" id={`qa-${slot}-report`} onChange={(e: Any) => { upload("report", e.target.files); if (e.target) e.target.value = ""; }} />
        <label htmlFor={`qa-${slot}-report`} className="pm-filebtn mt-3 cursor-pointer"><Upload className="h-3.5 w-3.5" /> {uploading === "report" ? "Uploading…" : "Upload report"}{reports.length ? ` (${reports.length})` : ""}</label>
        {reports.length === 0 ? <p className="pmt-empty mt-3">No report uploaded yet.</p> : <ul className="mt-3 space-y-2">{reports.map((f: Any) => fileRow(f, "report"))}</ul>}
      </div>
      <div className="pm-card p-5">
        <h3 className="text-lg font-semibold">{label} · QA date</h3>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Input type="date" value={date} onChange={(e: Any) => saveDate(e.target.value)} className="h-10 max-w-52" />
          {dateBusy ? <span className="text-xs text-[#9aa0a6]">Saving…</span> : date ? <span className="pm-chip">Saved</span> : null}
        </div>
      </div>
      <div className="pm-card p-5">
        <h3 className="text-lg font-semibold">{label} · Amendment files</h3>
        <p className="mt-1 text-xs text-[#5e5e5e]">Any amended or corrected versions — everything here can be downloaded again.</p>
        <input type="file" multiple className="hidden" id={`qa-${slot}-amend`} onChange={(e: Any) => { upload("amend", e.target.files); if (e.target) e.target.value = ""; }} />
        <label htmlFor={`qa-${slot}-amend`} className="pm-filebtn mt-3 cursor-pointer"><Upload className="h-3.5 w-3.5" /> {uploading === "amend" ? "Uploading…" : "Upload amendment file"}{amends.length ? ` (${amends.length})` : ""}</label>
        {amends.length === 0 ? <p className="pmt-empty mt-3">No amendment files yet.</p> : <ul className="mt-3 space-y-2">{amends.map((f: Any) => fileRow(f, "amend"))}</ul>}
      </div>
    </div>
  );
}

function NotesSheet({ c }: Any) {
  const notes: Any[] = Array.isArray(c?.notes) ? c.notes : [];
  return (
    <div className="pm-notes-sheet" style={{ width: 820, background: "#fff", padding: "48px 56px 40px", fontFamily: "Poppins, sans-serif", color: "#0d1c34" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "3px solid #0d1c34", paddingBottom: 18 }}>
        <img src="/branding/sara-logo.png" alt="" style={{ height: 64, maxWidth: 300 }} />
        <div style={{ textAlign: "right", fontSize: 12, color: "#5e5e5e", lineHeight: 1.6 }}>
          <p style={{ margin: 0, fontWeight: 600, fontSize: 15, color: "#0d1c34" }}>Sara Dawson</p>
          <p style={{ margin: 0 }}>Advanced Assessment &amp; Solutions</p>
          <p style={{ margin: 0 }}>e: sara@advancedassessmentandsolutions.co.uk</p>
          <p style={{ margin: 0 }}>m: 07862 754980 · w: advancedassessmentandsolutions.co.uk</p>
        </div>
      </div>
      <h2 style={{ margin: "26px 0 4px", fontSize: 22, fontWeight: 700 }}>Case notes</h2>
      <p style={{ margin: 0, fontSize: 13, color: "#5e5e5e" }}>{c?.title}{c?.filing_date ? ` · filing date ${c.filing_date}` : ""} · downloaded {new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</p>
      <div style={{ marginTop: 18 }}>
        {notes.map((n: Any) => (
          <div key={n.id} style={{ marginBottom: 16 }}>
            <p style={{ margin: 0, fontSize: 11, fontWeight: 700, color: "#a35803", textTransform: "uppercase", letterSpacing: ".04em" }}>{fmtDate(n.at)}</p>
            <p style={{ margin: "3px 0 0", fontSize: 14, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>{n.text}</p>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 30, borderTop: "1px solid #e6e8ea", paddingTop: 10, fontSize: 10, color: "#9aa0a6", textAlign: "center" }}>sara@advancedassessmentandsolutions.co.uk · 07862 754980 · advancedassessmentandsolutions.co.uk</div>
    </div>
  );
}

const DEFAULT_PEOPLE = [{ role: "child" }, { role: "child" }, { role: "adult" }, { role: "adult" }];

function PeopleEditor({ c, act, onLive }: Any) {
  const people: Any[] = Array.isArray(c.people) ? c.people : [];
  const okFor = (list: Any[], deadline: string) => ({
    adult: list.some((p: Any) => p?.role !== "child" && String(p?.name ?? "").trim().length > 0),
    child: list.some((p: Any) => p?.role === "child" && String(p?.name ?? "").trim().length > 0),
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(deadline ?? "")),
  });
  const [curList, setCurList] = useState<Any[]>(() => people);
  const [deadline, setDeadline] = useState(String(c?.filing_date ?? ""));
  const [liveOk, setLiveOk] = useState(() => okFor(people, String(c?.filing_date ?? "")));
  const report = (v: Any) => { setLiveOk(v); if (onLive) onLive(v); };
  const bump = (list: Any[], dl: string = deadline) => { setCurList(list); report(okFor(list, dl)); };
  const [busy, setBusy] = useState(false);
  const [noteText, setNoteText] = useState(String(c?.sections?.details ?? ""));
  const [noteBusy, setNoteBusy] = useState(false);
  const dirtyNote = noteText !== String(c?.sections?.details ?? "");
  const savePeople = async (list: Any[]) => { setBusy(true); await act({ type: "caseSave", id: c.id, key: "people", content: JSON.stringify(list) }, "Details saved"); setBusy(false); };
  const base = () => (people.length ? [...people] : DEFAULT_PEOPLE.map((x: Any) => ({ ...x, name: "", dob: "", address: "" })));
  const setP = (i: number, patch: Any) => { const list = base(); list[i] = { ...list[i], ...patch }; if (patch.name !== undefined) bump(list); savePeople(list); };
  const setDeadlineSave = async (v: string) => { setDeadline(v); bump(curList, v); await act({ type: "caseSave", id: c.id, key: "filing_date", content: v }, v ? "Filing deadline saved" : "Filing deadline cleared"); };
  const addP = (role: string) => { const list = [...base(), { role, name: "", dob: "", address: "" }]; bump(list); savePeople(list); };
  const delP = (i: number) => { const list = base().filter((_x: Any, k: number) => k !== i); bump(list); savePeople(list); };
  const shown: Any[] = people.length ? people : DEFAULT_PEOPLE;
  let cn = 0, an = 0;
  return (
    <div className="pm-card p-5">
      <h3 className="text-lg font-semibold">Basic Details &amp; Contact Info</h3>
      <p className="mt-1 text-xs text-[#5e5e5e]">Names, ages, addresses, contact details · who's who in the family</p>
      {(() => {
        const miss: string[] = [];
        if (!liveOk.deadline) miss.push("the filing deadline");
        if (!liveOk.adult) miss.push("a parent/carer name");
        if (!liveOk.child) miss.push("a child's name");
        if (!miss.length) return null;
        const txt = miss.length === 1 ? miss[0] : `${miss.slice(0, -1).join(", ")} and ${miss[miss.length - 1]}`;
        return (
          <div className="mt-3 rounded-xl border border-[#f2c9a0] bg-[#fff7ec] px-4 py-3 text-xs text-[#8a4b06]">
            <p className="font-semibold">Required to move on</p>
            <p className="mt-1">Add {txt} below — you can&apos;t go to the next section until {miss.length === 1 ? "it's" : "they're"} filled in.</p>
          </div>
        );
      })()}
      <div className="mt-4 rounded-2xl border border-[#e6e8ea] bg-white p-4">
        <Label>Filing deadline<span className="text-destructive"> *</span></Label>
        <Input type="date" value={deadline} onChange={(e: Any) => setDeadlineSave(e.target.value)} className="mt-1.5 h-9 max-w-52" />
        {liveOk.deadline ? (() => { const t = filingTone(deadline); return <span className="mt-2 inline-flex rounded-full font-bold" style={{ background: t.bg, color: t.c, fontSize: "0.8rem", padding: ".25rem .7rem" }}>{daysUntil(deadline) < 0 ? `filed ${Math.abs(daysUntil(deadline))} days ago` : `${daysUntil(deadline)} days · ${t.label}`}</span>; })() : null}
      </div>
      <div className="mt-4 space-y-3">
        {shown.map((pp: Any, i: number) => {
          const label = pp.role === "adult" ? `Parent/Carer ${++an}` : `Child ${++cn}`;
          const reqName = pp.role === "adult" ? an === 1 : cn === 1;
          return (
            <div key={i} className="rounded-2xl border border-[#e6e8ea] bg-[#fafbfc] p-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-[#0d1c34]">{label}</p>
                {people.length > 0 ? <IconBtn label="Remove this person" danger onClick={() => delP(i)}><Trash2 className="h-3.5 w-3.5" /></IconBtn> : null}
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="space-y-1"><Label>Name{reqName ? <span className="text-destructive"> *</span> : null}</Label><Input defaultValue={pp.name ?? ""} onBlur={(e: Any) => setP(i, { name: e.target.value })} placeholder={pp.role === "adult" ? "Parent/carer name" : "Child's name"} /></div>
                <div className="space-y-1"><Label>Date of birth</Label><Input type="date" defaultValue={pp.dob ?? ""} onChange={(e: Any) => setP(i, { dob: e.target.value })} /><p className="text-[11px] font-semibold text-[#a35803]">{ageFromDob(pp.dob ?? "")}</p></div>
              </div>
              <div className="mt-2 space-y-1"><Label>Address</Label><Input defaultValue={pp.address ?? ""} onBlur={(e: Any) => setP(i, { address: e.target.value })} placeholder="Address" /></div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" className="pm-btn h-9" disabled={busy} onClick={() => addP("child")}><Plus className="h-4 w-4" /> Add New Child</Button>
        <Button type="button" className="pm-btn h-9" disabled={busy} onClick={() => addP("adult")}><Plus className="h-4 w-4" /> Add New Parent/Carer</Button>
      </div>
      <div className="mt-5 border-t border-[#e6e8ea] pt-4">
        <Label>Details / Who's who in the family</Label>
        <Textarea value={noteText} onChange={(e: Any) => setNoteText(e.target.value)} rows={5} className="mt-2 text-sm" placeholder="Anything else · relationships, contact details, who's who…" />
        <div className="mt-2 flex items-center justify-between">
          <span className="text-[11px] text-[#9aa0a6]">{dirtyNote ? "Unsaved changes" : "All changes saved"}</span>
          <Button type="button" className="pm-btn-orange h-9 px-5" disabled={noteBusy || !dirtyNote} onClick={async () => { setNoteBusy(true); await act({ type: "caseSave", id: c.id, key: "details", content: noteText }, "Saved"); setNoteBusy(false); }}>{noteBusy ? "Saving…" : "Save"}</Button>
        </div>
      </div>
    </div>
  );
}

function FormKCard({ c, act }: Any) {
  const fk = c.formk ?? {};
  const rows = [
    { k: "dbs", label: "DBS checks requested" },
    { k: "medical", label: "Medical checks requested" },
    { k: "refs", label: "References requested" },
  ];
  return (
    <div className="pm-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">Assessment type</h3>
        <select value={c.form_k ? "formk" : "mald"} onChange={async (e: Any) => { await act({ type: "caseSave", id: c.id, key: "form_k", content: e.target.value === "formk" ? "1" : "" }, e.target.value === "formk" ? "Switched to Form K assessment" : "Switched to MALD assessment"); }} className="h-10 rounded-md border border-input bg-transparent px-3 text-sm font-medium">
          <option value="mald">MALD assessment</option>
          <option value="formk">Form K assessment</option>
        </select>
      </div>
      {c.form_k ? (
        <ul className="mt-3 space-y-2">
          {rows.map((r) => {
            const st = fk[r.k] ?? {};
            return (
              <li key={r.k} className="pm-row flex flex-wrap items-center gap-3 px-3 py-2.5">
                <button type="button" aria-label={r.label} aria-pressed={!!st.done} onClick={async () => { await act({ type: "caseFormK", id: c.id, item: r.k, done: !st.done, date: st.date ?? "" }); }} className="pm-tickbtn mt-0 flex-none" style={st.done ? { background: "#2e9e5b", borderColor: "#2e9e5b", color: "#fff" } : undefined}><Check className="h-3.5 w-3.5" /></button>
                <span className={`min-w-0 flex-1 text-sm font-medium ${st.done ? "text-[#9aa0a6] line-through" : "text-[#0d1c34]"}`}>{r.label}</span>
                <Input type="date" value={st.date ?? ""} onChange={async (e: Any) => { await act({ type: "caseFormK", id: c.id, item: r.k, done: !!st.done, date: e.target.value }); }} className="h-9 max-w-40" />
              </li>
            );
          })}
        </ul>
      ) : <p className="mt-2 text-xs italic text-[#9aa0a6]">MALD assessment · the full framework checklist lives under Checklists.</p>}
    </div>
  );
}

function FilingDateCard({ c, act }: Any) {
  const [date, setDate] = useState(String(c?.filing_date ?? ""));
  const [busy, setBusy] = useState(false);
  return (
    <div className="pm-card p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Filing date</h3>
        {busy ? <span className="text-xs text-[#9aa0a6]">Saving…</span> : date ? <span className="pm-chip">Saved</span> : null}
      </div>
      <p className="mt-1 text-xs text-[#5e5e5e]">When this assessment is due to be filed · will drive dashboard countdowns later</p>
      <Input type="date" value={date} onChange={async (e: Any) => { const v = e.target.value; setDate(v); setBusy(true); await act({ type: "caseSave", id: c.id, key: "filing_date", content: v }, "Filing date saved"); setBusy(false); }} className="mt-3 h-10 max-w-52" />
      {date ? (() => { const t = filingTone(date); return <span className="mt-3 inline-flex rounded-full font-bold" style={{ background: t.bg, color: t.c, fontSize: "1rem", padding: ".4rem 1rem" }}>Days until filing: {daysUntil(date) < 0 ? `filed ${Math.abs(daysUntil(date))} days ago` : `${daysUntil(date)} days · ${t.label}`}</span>; })() : null}
    </div>
  );
}

const TRAVEL_RATE = 0.45;

function fmtHrs(mins: number) {
  const m = Math.round(Number(mins) || 0);
  if (!m) return "";
  const h = Math.floor(m / 60), r = m % 60;
  return h && r ? `${h} hr ${r}` : h ? `${h} hr${h === 1 ? "" : "s"}` : `${r} min${r === 1 ? "" : "s"}`;
}

function TravelTab({ c, act }: Any) {
  const rows: Any[] = Array.isArray(c?.travel) ? c.travel : [];
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [activity, setActivity] = useState("");
  const [profH, setProfH] = useState(""); const [profM, setProfM] = useState("");
  const [travH, setTravH] = useState(""); const [travM, setTravM] = useState("");
  const [mode, setMode] = useState<"manual" | "route">("manual");
  const [miles, setMiles] = useState("");
  const [fromPc, setFromPc] = useState(""); const [toPc, setToPc] = useState("");
  const [trip, setTrip] = useState("single");
  const [calc, setCalc] = useState<Any | null>(null);
  const [calcBusy, setCalcBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const totProf = rows.reduce((s2: number, r: Any) => s2 + Number(r.prof || 0), 0);
  const totTrav = rows.reduce((s2: number, r: Any) => s2 + Number(r.travel || 0), 0);
  const totMiles = Math.round(rows.reduce((s2: number, r: Any) => s2 + Number(r.miles || 0), 0) * 10) / 10;
  const charge = Math.round(totMiles * TRAVEL_RATE * 100) / 100;
  const calcRoute = async () => {
    if (calcBusy) return;
    const clean = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const f = clean(fromPc), t = clean(toPc);
    if (f.length < 4 || t.length < 4) { toast.error("Enter both postcodes or outcodes."); return; }
    setCalcBusy(true);
    try {
      const geo = async (pc: string) => {
        const eps: string[] = [`https://api.postcodes.io/postcodes/${pc}`, `https://findthatpostcode.uk/postcodes/${pc}.json`];
        if (pc.length > 4) eps.push(`https://api.postcodes.io/outcodes/${pc}`);
        for (const ep of eps) {
          try {
            const r = await fetch(ep).then((x: Any) => x.json());
            const raw = r?.result ?? r?.data;
            if (!raw) continue;
            const g = Array.isArray(raw) ? raw[0] : raw;
            const a2 = (g?.attributes ?? g) ?? {};
            const lat = Number(a2.latitude), lng = Number(a2.longitude);
            if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng, pc: String(a2.postcode ?? a2.outcode ?? pc) };
          } catch { continue; }
        }
        throw new Error("geo");
      };
      let A: Any, B: Any;
      try { A = await geo(f); B = await geo(t); } catch { toast.error("One of those postcodes doesn't look right · check them and try again."); return; }
      let mi = 0;
      for (const rp of ["https://router.project-osrm.org", "https://routing.openstreetmap.de/routed-car"]) {
        try {
          const r = await fetch(`${rp}/route/v1/driving/${A.lng},${A.lat};${B.lng},${B.lat}?overview=false`).then((x: Any) => x.json());
          const d = r?.routes?.[0]?.distance;
          if (d > 0) { mi = Math.round((d / 1609.344) * 10) / 10; break; }
        } catch { continue; }
      }
      if (!mi) {
        const R = 3958.7613;
        const dLat = (B.lat - A.lat) * Math.PI / 180, dLng = (B.lng - A.lng) * Math.PI / 180;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(A.lat * Math.PI / 180) * Math.cos(B.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
        mi = Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.25 * 10) / 10;
      }
      setCalc({ miles: mi, from: A.pc, to: B.pc });
    } finally { setCalcBusy(false); }
  };
  const addRow = async () => {
    if (busy) return;
    const prof = (Number(profH) || 0) * 60 + (Number(profM) || 0);
    const trav = (Number(travH) || 0) * 60 + (Number(travM) || 0);
    const useMiles = mode === "route" ? (calc ? calc.miles : 0) : Number(miles);
    if (!activity.trim() && !useMiles && !prof && !trav) { toast.error("Add what you did, or the miles first."); return; }
    if (mode === "route" && !useMiles) { toast.error("Work out the miles first."); return; }
    setBusy(true);
    const list = [...rows, { id: `tr${Date.now()}`, date, activity: activity.trim(), prof, travel: trav, miles: useMiles, from: mode === "route" && calc ? calc.from : fromPc.trim().toUpperCase(), to: mode === "route" && calc ? calc.to : toPc.trim().toUpperCase(), trip }];
    await act({ type: "caseSave", id: c.id, key: "travel", content: JSON.stringify(list) }, "Added to Travel & Mileage");
    setActivity(""); setProfH(""); setProfM(""); setTravH(""); setTravM(""); setMiles(""); setCalc(null);
    setBusy(false);
  };
  const delRow = async (id: string) => {
    await act({ type: "caseSave", id: c.id, key: "travel", content: JSON.stringify(rows.filter((r: Any) => r.id !== id)) }, "Entry removed");
  };
  const downloadCsv = () => {
    const q = (v: Any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const L: string[] = [];
    L.push(q(`name of case: ${c.title}`));
    L.push(q("Sara Dawson - Advanced Assessment & Solutions"));
    L.push(q(`type of assessment and who of - specialist ${c.form_k ? "Form K" : "MALD"} assessment`));
    L.push("");
    L.push([q("activity"), q("DATE"), q("PROF hours charged"), q("TRAVEL hours charged"), q("MILEAGE miles"), q("MILEAGE charge @ 45p"), q("journey details"), q("single or return journey")].join(","));
    for (const r of rows) L.push([q(r.activity), q(r.date ? String(r.date).split("-").reverse().join(".") : ""), q(r.prof ? fmtHrs(r.prof) : ""), q(r.travel ? fmtHrs(r.travel) : ""), q(r.miles ? `${r.miles} miles` : ""), q(r.miles ? `£${(Number(r.miles) * TRAVEL_RATE).toFixed(2)}` : ""), q(r.from && r.to ? `${r.from} to ${r.to}` : String(r.from || r.to || "")), q(r.miles ? (r.trip === "return" ? "return" : "single") : "")].join(","));
    L.push("");
    L.push([q("TOTAL"), "", q(fmtHrs(totProf)), q(fmtHrs(totTrav)), q(`${totMiles} miles`), q(`£${charge.toFixed(2)}`), "", ""].join(","));
    L.push("");
    L.push(q(`date: ${new Date().toISOString().slice(0, 10).split("-").reverse().join(".")}`));
    const blob = new Blob(["\ufeff" + L.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `Travel & Mileage - ${c.title}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="pm-card p-5"><p className="text-xs font-medium text-[#5e5e5e]">Hours done</p><p className="mt-1.5 text-2xl font-semibold tracking-tight">{fmtHrs(totProf) || "0"}</p><p className="mt-1 text-[11px] text-[#9aa0a6]">prof hours charged</p></div>
        <div className="pm-card p-5"><p className="text-xs font-medium text-[#5e5e5e]">Time on road</p><p className="mt-1.5 text-2xl font-semibold tracking-tight">{fmtHrs(totTrav) || "0"}</p><p className="mt-1 text-[11px] text-[#9aa0a6]">travel hours charged</p></div>
        <div className="pm-card p-5"><p className="text-xs font-medium text-[#5e5e5e]">Miles</p><p className="mt-1.5 text-2xl font-semibold tracking-tight">{totMiles.toLocaleString()}</p><p className="mt-1 text-[11px] text-[#9aa0a6]">total for this case</p></div>
        <div className="pm-card p-5"><p className="text-xs font-medium text-[#5e5e5e]">Mileage charge</p><p className="mt-1.5 text-2xl font-semibold tracking-tight">£{charge.toFixed(2)}</p><p className="mt-1 text-[11px] text-[#9aa0a6]">{Math.round(TRAVEL_RATE * 100)}p a mile</p></div>
      </div>

      <div className="pm-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold">Add an entry</h3>
            <p className="mt-1 text-xs text-[#5e5e5e]">Sessions, observations, travel · everything lands on one sheet for this case</p>
          </div>
          <span className="pm-circle orange"><Car className="h-4 w-4" /></span>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-12">
          <div className="sm:col-span-6">
            <Label className="text-xs font-medium">What was done</Label>
            <Input placeholder="e.g. assessment session at Vernon's home - joint" value={activity} onChange={(e: Any) => setActivity(e.target.value)} className="mt-1.5 h-9 text-sm" />
          </div>
          <div className="sm:col-span-3">
            <Label className="text-xs font-medium">Date</Label>
            <Input type="date" value={date} onChange={(e: Any) => setDate(e.target.value)} className="mt-1.5 h-9 text-sm" />
          </div>
          <div className="sm:col-span-2">
            <Label className="text-xs font-medium">Hours done</Label>
            <div className="mt-1.5 flex gap-1.5">
              <Input type="number" min="0" placeholder="hrs" value={profH} onChange={(e: Any) => setProfH(e.target.value)} className="h-9 text-sm" />
              <Input type="number" min="0" max="59" placeholder="min" value={profM} onChange={(e: Any) => setProfM(e.target.value)} className="h-9 text-sm" />
            </div>
          </div>
          <div className="sm:col-span-2">
            <Label className="text-xs font-medium">Hours on road</Label>
            <div className="mt-1.5 flex gap-1.5">
              <Input type="number" min="0" placeholder="hrs" value={travH} onChange={(e: Any) => setTravH(e.target.value)} className="h-9 text-sm" />
              <Input type="number" min="0" max="59" placeholder="min" value={travM} onChange={(e: Any) => setTravM(e.target.value)} className="h-9 text-sm" />
            </div>
          </div>
          <div className="sm:col-span-3">
            <Label className="text-xs font-medium">Miles by</Label>
            <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-[#eef0f2] p-1">
              <button type="button" onClick={() => setMode("manual")} className={`h-8 rounded-lg px-2 text-xs font-semibold transition-colors ${mode === "manual" ? "bg-[var(--pm-navy)] text-white shadow-sm" : "text-[#5e5e5e] hover:text-[#0d1c34]"}`}>Manual</button>
              <button type="button" onClick={() => setMode("route")} className={`h-8 rounded-lg px-2 text-xs font-semibold transition-colors ${mode === "route" ? "bg-[var(--pm-navy)] text-white shadow-sm" : "text-[#5e5e5e] hover:text-[#0d1c34]"}`}>Postcodes</button>
            </div>
          </div>
          {mode === "manual" ? (
            <>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">Miles</Label>
                <Input type="number" min="0" step="0.1" placeholder="e.g. 120" value={miles} onChange={(e: Any) => setMiles(e.target.value)} className="mt-1.5 h-9 text-sm" />
              </div>
              <div className="sm:col-span-4">
                <Label className="text-xs font-medium">Journey details (optional)</Label>
                <Input placeholder="e.g. YO25 9 to WF6 1AQ" value={fromPc} onChange={(e: Any) => setFromPc(e.target.value)} className="mt-1.5 h-9 text-sm" />
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">From postcode</Label>
                <Input placeholder="e.g. YO25 9" value={fromPc} onChange={(e: Any) => { setFromPc(e.target.value); setCalc(null); }} className="mt-1.5 h-9 text-sm uppercase" />
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">To postcode</Label>
                <Input placeholder="e.g. WF6 1AQ" value={toPc} onChange={(e: Any) => { setToPc(e.target.value); setCalc(null); }} className="mt-1.5 h-9 text-sm uppercase" />
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">Journey</Label>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5 rounded-xl bg-[#eef0f2] p-1">
                  {["single", "return"].map((tp) => (
                    <button key={tp} type="button" onClick={() => setTrip(tp)} className={`h-7 rounded-lg text-xs font-semibold capitalize transition-colors ${trip === tp ? "bg-[var(--pm-navy)] text-white" : "text-[#5e5e5e]"}`}>{tp}</button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="flex items-end gap-2 sm:col-span-2">
            {mode === "route" ? <Button type="button" className="pm-btn h-9 px-3" disabled={calcBusy || busy} onClick={calcRoute}>{calcBusy ? "Working it out…" : calc ? "Recalculate" : "Work out miles"}</Button> : null}
            <div className="flex-1">
              <Button type="button" className="pm-btn-orange h-9 w-full whitespace-nowrap px-3" disabled={busy} onClick={addRow}>{busy ? "Saving…" : "Add entry"}</Button>
            </div>
          </div>
          {mode === "route" && calc ? <p className="sm:col-span-12 rounded-full bg-[rgba(245,154,43,.14)] px-3 py-1.5 text-xs font-semibold text-[#a35803]">{calc.miles} miles · {calc.from} to {calc.to} · {trip === "return" ? "return journey (distance is one-way · double the miles if there and back)" : "single journey"}</p> : null}
        </div>
      </div>

      <div className="pm-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 pb-1 pt-5">
          <div>
            <h3 className="text-lg font-semibold">Travel &amp; Mileage sheet</h3>
            <p className="mt-0.5 text-xs text-[#5e5e5e]">{rows.length} {rows.length === 1 ? "entry" : "entries"} · mileage at {Math.round(TRAVEL_RATE * 100)}p a mile</p>
          </div>
          {rows.length > 0 ? <Button type="button" className="pm-btn h-9" onClick={downloadCsv}><FileDown className="h-4 w-4" /> Download sheet</Button> : null}
        </div>
        {rows.length === 0 ? (
          <p className="pmt-empty m-6">Nothing logged yet · add the first entry above.</p>
        ) : (
          <div className="overflow-x-auto px-3 pb-4">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-[#e6e8ea] text-left text-[11px] font-semibold uppercase tracking-wide text-[#9aa0a6]">
                  <th className="px-3 py-2">Activity</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Prof</th><th className="px-3 py-2">Travel</th><th className="px-3 py-2">Miles</th><th className="px-3 py-2">Journey</th><th className="px-3 py-2">Trip</th><th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r: Any) => (
                  <tr key={r.id} className="border-b border-[#eef0f2]">
                    <td className="px-3 py-2.5 font-medium">{r.activity || "Entry"}</td>
                    <td className="px-3 py-2.5 text-[#5e5e5e]">{r.date ? fmtDate(r.date) : ""}</td>
                    <td className="px-3 py-2.5">{fmtHrs(r.prof) || <span className="text-[#c3c9cf]">–</span>}</td>
                    <td className="px-3 py-2.5">{fmtHrs(r.travel) || <span className="text-[#c3c9cf]">–</span>}</td>
                    <td className="px-3 py-2.5">{r.miles ? <span className="font-semibold">{r.miles} mi</span> : <span className="text-[#c3c9cf]">–</span>}</td>
                    <td className="px-3 py-2.5 text-[#5e5e5e]">{r.from && r.to ? `${r.from} to ${r.to}` : String(r.from || r.to || "")}</td>
                    <td className="px-3 py-2.5 text-[#5e5e5e]">{r.miles ? (r.trip === "return" ? "return" : "single") : ""}</td>
                    <td className="px-3 py-2.5 text-right">
                      <IconBtn label="Delete entry" danger={confirmDel === r.id} onClick={() => {
                        if (confirmDel === r.id) { delRow(r.id); setConfirmDel(null); }
                        else { setConfirmDel(r.id); setTimeout(() => setConfirmDel((k: Any) => (k === r.id ? null : k)), 2600); }
                      }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                    </td>
                  </tr>
                ))}
                <tr className="text-sm font-semibold">
                  <td className="px-3 py-2.5">TOTAL</td>
                  <td className="px-3 py-2.5"></td>
                  <td className="px-3 py-2.5">{fmtHrs(totProf) || "0"}</td>
                  <td className="px-3 py-2.5">{fmtHrs(totTrav) || "0"}</td>
                  <td className="px-3 py-2.5">{totMiles} miles</td>
                  <td className="px-3 py-2.5">£{charge.toFixed(2)} @ {Math.round(TRAVEL_RATE * 100)}p</td>
                  <td className="px-3 py-2.5"></td><td className="px-3 py-2.5"></td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function DateBoxes({ c, act }: Any) {
  const dates: Any[] = Array.isArray(c?.date_boxes) ? [...c.date_boxes] : [];
  while (dates.length < 10) dates.push({});
  const setBox = async (i: number, patch: Any) => {
    const cur: Any[] = Array.isArray(c?.date_boxes) ? [...c.date_boxes] : [];
    while (cur.length < 10) cur.push({});
    cur[i] = { ...cur[i], ...patch };
    await act({ type: "caseSave", id: c.id, key: "date_boxes", content: JSON.stringify(cur) }, "Dates saved");
  };
  return (
    <div className="pm-card p-5">
      <h3 className="text-lg font-semibold">Important Dates</h3>
      <p className="mt-1 text-xs text-[#5e5e5e]">Hearing dates, deadlines, key appointments · each with its own note</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {dates.map((d: Any, i: number) => (
          <div key={i} className="rounded-2xl border border-[#e6e8ea] bg-[#fafbfc] p-3.5">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-[#0d1c34] text-xs font-bold text-white">{i + 1}</span>
              <Input type="date" value={String(d?.date ?? "")} onChange={(e: Any) => setBox(i, { date: e.target.value })} className="h-9" />
            </div>
            <Textarea value={String(d?.note ?? "")} onChange={(e: Any) => setBox(i, { note: e.target.value })} rows={2} placeholder="Notes / description…" className="mt-2 text-sm" />
          </div>
        ))}
      </div>
    </div>
  );
}

function SectionEditor({ c, act, skey, label, hint, rows }: Any) {
  const [text, setText] = useState(String(c?.sections?.[skey] ?? ""));
  const [busy, setBusy] = useState(false);
  const dirty = text !== String(c?.sections?.[skey] ?? "");
  const save = async () => {
    if (!dirty || busy) return;
    setBusy(true);
    await act({ type: "caseSave", id: c.id, key: skey, content: text }, "Saved");
    setBusy(false);
  };
  return (
    <div className="pm-card p-5">
      <h3 className="text-lg font-semibold">{label}</h3>
      {hint ? <p className="mt-1 text-xs text-[#5e5e5e]">{hint}</p> : null}
      <Textarea value={text} onChange={(e: Any) => setText(e.target.value)} onBlur={save} rows={rows ?? 10} className="mt-3 text-sm" placeholder="Write here…" />
      <div className="mt-2.5 flex items-center justify-between">
        <span className="text-[11px] text-[#9aa0a6]">{dirty ? "Unsaved changes" : "All changes saved"}</span>
        <Button type="button" className="pm-btn-orange h-9 px-5" disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}

function CaseDetail({ c, act, viewer, onBack }: Any) {
  const [sel, setSel] = useState("home");
  const [liveNames, setLiveNames] = useState<{ adult: boolean; child: boolean; deadline: boolean } | null>(null);
  useEffect(() => { setLiveNames(null); }, [c.id]);
  const [maldOpen, setMaldOpen] = useState(true);
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [logDate, setLogDate] = useState(new Date().toISOString().slice(0, 10));
  const [logH, setLogH] = useState("");
  const [logM, setLogM] = useState("");
  const [logNote, setLogNote] = useState("");
  const [logBusy, setLogBusy] = useState(false);
  const prog = caseProgress(c);
  const notes: Any[] = Array.isArray(c.notes) ? c.notes : [];
  const log: Any[] = Array.isArray(c.log) ? c.log : [];
  const serverNamesOk = (() => {
    const ppl: Any[] = Array.isArray(c.people) ? c.people : [];
    return ppl.some((p: Any) => p?.role !== "child" && String(p?.name ?? "").trim().length > 0) && ppl.some((p: Any) => p?.role === "child" && String(p?.name ?? "").trim().length > 0);
  })();
  const serverDeadlineOk = /^\d{4}-\d{2}-\d{2}$/.test(String(c?.filing_date ?? ""));
  const namesOkNow = liveNames ? (liveNames.adult && liveNames.child && liveNames.deadline) : (serverNamesOk && serverDeadlineOk);
  const go = (key: string) => {
    if (sel === "details" && key !== "details" && viewer === "Sara" && !namesOkNow) {
      toast.error("Add the filing deadline, a parent/carer name and a child's name before moving on.");
      return;
    }
    setSel(key);
  };
  const navBtn = (key: string, label: string, sub = false, dotColor = "") => (
    <button key={key} type="button" onClick={() => go(key)} className={`${sub ? "sub " : ""}${sel === key ? "active" : ""}`}>
      {dotColor ? <span className="pm-dot" style={{ background: dotColor }} /> : null}
      {label}
      {key === "checklists" ? <span className="pm-chip ml-auto">{prog.done}/{prog.total}</span> : null}
    </button>
  );
  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5e5e5e] hover:text-[#0d1c34]"><ArrowLeft className="h-3.5 w-3.5" /> All cases</button>

      <div className="grid gap-4 md:grid-cols-[230px_1fr]">
        <nav className="pm-case-nav" aria-label="Case sections">
          {navBtn("home", "Case Home")}
          {navBtn("details", "Basic Details & Contact Info")}
          {navBtn("dates", "Important Dates")}
          {navBtn("checklists", "Checklists")}
          {navBtn("notes", "Notes")}
          {navBtn("log", "Time Log")}
          {navBtn("travel", "Travel & Mileage")}
          {navBtn("interim", "Interim QA")}
          {navBtn("final", "Final QA")}
          {navBtn("wrap", "Wrap-up & File")}
        </nav>

        <div className="min-w-0 space-y-4">
          {sel === "home" && (
            <>
              <div className="pm-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xl font-semibold">{c.title}</h2>
                  <span className={`pm-chip ${c.assigned === "Jermaine" ? "navy" : "orange"}`}>Assigned to {c.assigned === "Jermaine" ? "Jermaine" : "Sara"}</span>
                </div>
                {c.info ? <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#4b5563]">{c.info}</p> : <p className="mt-2 text-sm italic text-[#9aa0a6]">No basic info added yet · add it under Basic Details.</p>}
                <div className="mt-4">
                  <div className="flex items-center justify-between text-xs text-[#5e5e5e]">
                    <span className="font-semibold">Assessment framework · checklist progress</span>
                    <span>{prog.done}/{prog.total} complete</span>
                  </div>
                  <div className="pm-case-progress mt-1.5"><span style={{ width: `${prog.total ? Math.round((prog.done / prog.total) * 100) : 0}%` }} /></div>
                </div>
                <p className="mt-3 text-[11px] text-[#9aa0a6]">Created {fmtDate(c.created_at)} · updated {relDay(c.updated_at)}</p>
              </div>
              <FilingDateCard c={c} act={act} />
              <FormKCard c={c} act={act} />
              <div className="grid gap-3 sm:grid-cols-3">
                <button type="button" onClick={() => go("details")} className="pm-card p-4 text-left"><p className="text-sm font-semibold">Basic details</p><p className="mt-0.5 text-[11px] text-[#5e5e5e]">Names &amp; contact info</p></button>
                <button type="button" onClick={() => setSel("checklists")} className="pm-card p-4 text-left"><p className="text-sm font-semibold">Checklists</p><p className="mt-0.5 text-[11px] text-[#5e5e5e]">{prog.done}/{prog.total} sections done</p></button>
                <button type="button" onClick={() => setSel("log")} className="pm-card p-4 text-left"><p className="text-sm font-semibold">Time log</p><p className="mt-0.5 text-[11px] text-[#5e5e5e]">{log.length} entr{log.length === 1 ? "y" : "ies"}</p></button>
              </div>
            </>
          )}

          {sel === "details" && <PeopleEditor c={c} act={act} onLive={setLiveNames} />}
          {sel === "dates" && <DateBoxes c={c} act={act} />}

          {sel === "checklists" && c.form_k && (
            <div className="pm-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold">Form K assessment checklist</h3>
                <span className="pm-chip">{prog.done}/{prog.total} complete</span>
              </div>
              <div className="pm-case-progress mt-3"><span style={{ width: `${prog.total ? Math.round((prog.done / prog.total) * 100) : 0}%` }} /></div>
              <ul className="mt-3 space-y-1">
                {FORMK_CHECKLIST.map((item: Any, i: number) => (
                  <ChecklistItem key={`fk${i}`} label={item.t} k={String(i)} c={c} act={act} na={!!item.na} tabs={i >= 9 && i <= 30} />
                ))}
              </ul>
            </div>
          )}

          {sel === "checklists" && !c.form_k && (
            <div className="pm-card p-5">
              <button type="button" onClick={() => setMaldOpen((o: boolean) => !o)} aria-expanded={maldOpen} className="flex w-full flex-wrap items-center justify-between gap-2 text-left">
                <h3 className="text-lg font-semibold">MALD checklist</h3>
                <span className="flex items-center gap-2"><span className="pm-chip">{prog.done}/{prog.total} complete</span><ChevronDown className={`h-4 w-4 text-[#5e5e5e] transition-transform ${maldOpen ? "" : "-rotate-90"}`} /></span>
              </button>
              {maldOpen && (
                <>
                  <div className="pm-case-progress mt-3"><span style={{ width: `${prog.total ? Math.round((prog.done / prog.total) * 100) : 0}%` }} /></div>
                  <p className="mt-3 rounded-xl bg-[#eef0f2] px-3 py-2 text-[11px] text-[#5e5e5e]">"Enquiries &amp; interviews" opens the full list of reading and interviews to tick off. Sections from Family History &amp; Functioning onwards also have "Colours &amp; notes" — Green / Amber / Red and a summary, with Mum, Dad and extra child tabs — tap "+ Add child" to grade each child separately.</p>
                  <ul className="mt-3 space-y-1">
                    {CASE_CHECKLIST.map((it: Any) => it.heading ? (
                      <li key={it.k} className="pt-4"><div className="rounded-xl bg-[#0d1c34] px-4 py-2.5"><p className="text-xs font-bold tracking-[0.14em] text-white">{it.t}</p></div></li>
                    ) : (
                      <ChecklistItem key={it.k} label={it.t} k={it.k} c={c} act={act} plain={!!it.plain} enquiries={!!it.enq} tabs={!it.plain} dd={!!it.dd} />
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {sel === "notes" && (
            <div className="pm-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold">Case notes</h3>
                {notes.length > 0 ? (
                  <Button type="button" className="pm-btn h-9" onClick={async () => { try { await downloadNotesPdf(document.querySelector(".pm-notes-sheet") as HTMLElement, `Case notes - ${c.title}.pdf`); toast.success("Notes PDF downloaded"); } catch { toast.error("Could not build the PDF · please try again."); } }}><FileDown className="h-4 w-4" /> Download notes (PDF)</Button>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-[#5e5e5e]">Working notes for this case · only people in this portal can see them</p>
              <form className="mt-3" onSubmit={async (e: Any) => { e.preventDefault(); if (!noteText.trim() || noteBusy) return; setNoteBusy(true); const r = await act({ type: "caseNoteAdd", id: c.id, text: noteText }, "Note added"); setNoteBusy(false); if (r !== null) setNoteText(""); }}>
                <Textarea value={noteText} onChange={(e: Any) => setNoteText(e.target.value)} rows={3} className="text-sm" placeholder="Add a note…" />
                <div className="mt-2 flex justify-end"><Button type="submit" className="pm-btn-orange h-9 px-5" disabled={noteBusy}>{noteBusy ? "Saving…" : "Add note"}</Button></div>
              </form>
              {notes.length === 0 ? <p className="pmt-empty mt-3">No notes yet.</p> : (
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {notes.map((n: Any, ni: number) => (
                    <div key={n.id} className="pm-postit" style={{ background: POSTIT_COLOURS[ni % POSTIT_COLOURS.length], transform: `rotate(${ni % 2 ? 0.7 : -0.7}deg)` }}>
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#3a3627]">{n.text}</p>
                      <div className="mt-3 flex items-center justify-between border-t border-[#00000014] pt-2.5">
                        <span className="text-[11px] text-[#7a7460]">{fmtDate(n.at)}</span>
                        <IconBtn label="Delete note" onClick={async () => { await act({ type: "caseNoteDelete", id: c.id, noteId: n.id }, "Note deleted"); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ position: "fixed", left: "-99999px", top: 0, zIndex: -1 }} aria-hidden="true"><NotesSheet c={c} /></div>
            </div>
          )}

          {sel === "travel" && <TravelTab c={c} act={act} />}

          {sel === "log" && (
            <div className="pm-card p-5">
              <h3 className="text-lg font-semibold">Time log</h3>
              <p className="mt-1 text-xs text-[#5e5e5e]">Hours spent on this case · Natalie picks these up for invoicing</p>
              <form className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_2fr_auto]" onSubmit={async (e: Any) => {
                e.preventDefault();
                const mins = (parseInt(logH || "0", 10) || 0) * 60 + (parseInt(logM || "0", 10) || 0);
                if (!logDate) { toast.error("Pick a date."); return; }
                if (mins <= 0) { toast.error("Enter how long you worked."); return; }
                setLogBusy(true);
                const r = await act({ type: "caseLogAdd", id: c.id, date: logDate, hours: Math.round((mins / 60) * 100) / 100, note: logNote.trim() }, "Time logged");
                setLogBusy(false);
                if (r !== null) { setLogH(""); setLogM(""); setLogNote(""); }
              }}>
                <Input type="date" value={logDate} max={logDate} onChange={(e: Any) => setLogDate(e.target.value)} className="h-10" />
                <div className="flex gap-2">
                  <Input type="number" min="0" max="23" placeholder="Hrs" value={logH} onChange={(e: Any) => setLogH(e.target.value)} className="h-10" />
                  <Input type="number" min="0" max="59" placeholder="Min" value={logM} onChange={(e: Any) => setLogM(e.target.value)} className="h-10" />
                </div>
                <Input value={logNote} onChange={(e: Any) => setLogNote(e.target.value)} placeholder="What was it for? (optional)" className="h-10" />
                <Button type="submit" className="pm-btn-orange h-10" disabled={logBusy}>{logBusy ? "…" : "Add"}</Button>
              </form>
              {log.length === 0 ? <p className="pmt-empty mt-4">No time logged against this case yet.</p> : (
                <ul className="mt-4 space-y-2">
                  {log.map((t: Any) => (
                    <li key={t.id} className="pm-row flex items-center gap-3 px-3 py-2.5">
                      <Clock className="h-4 w-4 flex-none text-[#d97406]" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{fmtDate(t.date)}{t.note ? ` · ${t.note}` : ""}</p>
                      </div>
                      <span className="pm-chip orange flex-none">{Number(t.hours).toFixed(2)} h</span>
                      <IconBtn label="Delete entry" onClick={async () => { await act({ type: "caseLogDelete", id: c.id, logId: t.id }, "Entry removed"); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {sel === "interim" && <QaSection c={c} act={act} slot="interim" label="Interim QA" hint="Upload the report, log the QA date, and attach any amendment files." />}
          {sel === "final" && <QaSection c={c} act={act} slot="final" label="Final QA" hint="Upload the report, log the QA date, and attach any amendment files." />}
          {sel === "wrap" && <WrapSection c={c} act={act} />}
        </div>
      </div>
    </div>
  );
}

export function CasesTab({ p, viewer, act }: { p: Any; viewer: string; act: Act }) {
  const allCases: Any[] = ((p.client?.portal_prefs?.cases ?? []) as Any[]);
  const cases: Any[] = viewer === "Jermaine" ? allCases.filter((c: Any) => c.assigned === "Jermaine") : allCases;
  const [openId, setOpenId] = useState<string | null>(null);
  const [expandAll, setExpandAll] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [info, setInfo] = useState("");
  const [assigned, setAssigned] = useState(viewer === "Jermaine" ? "Jermaine" : "Sara");
  const [aType, setAType] = useState("standard");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const activeCases: Any[] = cases.filter((c: Any) => !c.completed_at);
  const completedCases: Any[] = cases.filter((c: Any) => c.completed_at).sort((x: Any, y: Any) => String(y.completed_at ?? "").localeCompare(String(x.completed_at ?? "")));
  const cur = cases.find((c: Any) => c.id === openId);
  if (cur) return <CaseDetail c={cur} act={act} viewer={viewer} onBack={() => setOpenId(null)} />;
  const addCase = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    const r = await act({ type: "caseAdd", title: title.trim(), info: info.trim(), assigned, form_k: aType === "formk" }, "Case created");
    setBusy(false);
    if (r !== null) { setAddOpen(false); setTitle(""); setInfo(""); setAssigned(viewer === "Jermaine" ? "Jermaine" : "Sara"); setAType("standard"); if (r?.id) setOpenId(r.id); }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Cases</h2>
          <p className="mt-0.5 text-xs text-[#5e5e5e]">Every case &amp; family in one place · soonest filing date first</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" className="pm-btn h-10" onClick={() => setAddOpen(true)}><Plus className="h-4 w-4" /> Add new case</Button>
          <Button type="button" className="pm-btn-orange h-10" onClick={() => setExpandAll((o: boolean) => !o)} disabled={activeCases.length === 0}>{expandAll ? "Close all cases" : "Open all cases"}</Button>
        </div>
      </div>

      {activeCases.length === 0 ? (
        <div className="pmt-empty">No cases yet · tap "Add new case" to set up the first one.</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {[...activeCases].sort((x: Any, y: Any) => String(x.filing_date || "9999-99-99").localeCompare(String(y.filing_date || "9999-99-99"))).map((c: Any) => {
            const prog = caseProgress(c);
            const notes: Any[] = Array.isArray(c.notes) ? c.notes : [];
            return (
              <div key={c.id} className="pm-card p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold">{c.title}</h3>
                  <span className="flex flex-none flex-wrap gap-1.5">
                    <span className="pm-chip line">{c.form_k ? "Form K" : "MALD"}</span>
                    <span className={`pm-chip ${c.assigned === "Jermaine" ? "navy" : "orange"}`}>{c.assigned === "Jermaine" ? "Jermaine" : "Sara"}</span>
                    <QaChip c={c} />
                  </span>
                </div>
                {(expandAll || !c.info) ? null : <p className="clamp2 mt-1.5 text-xs text-[#5e5e5e]">{c.info}</p>}
                {expandAll && c.info ? <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#4b5563]">{c.info}</p> : null}
                <div className="mt-3">
                  <div className="flex items-center justify-between text-[11px] text-[#5e5e5e]">
                    <span>Checklist</span><span>{prog.done}/{prog.total}</span>
                  </div>
                  <div className="pm-case-progress mt-1"><span style={{ width: `${prog.total ? Math.round((prog.done / prog.total) * 100) : 0}%` }} /></div>
                </div>
                {c.filing_date ? (() => { const t = filingTone(c.filing_date); return <div className="mt-2.5 flex items-center justify-between text-xs"><span className="text-[#5e5e5e]">Days until filing</span><span className="rounded-full font-bold" style={{ background: t.bg, color: t.c, fontSize: ".92rem", padding: ".32rem .85rem" }}>{daysUntil(c.filing_date) < 0 ? `Filed ${Math.abs(daysUntil(c.filing_date))}d ago` : `${daysUntil(c.filing_date)} · ${t.label}`}</span></div>; })() : null}
                {expandAll && notes.length > 0 ? (
                  <div className="mt-3 border-t border-[#e6e8ea] pt-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5e5e5e]">Latest note</p>
                    <p className="clamp2 mt-1 text-xs text-[#4b5563]">{notes[0]?.text}</p>
                  </div>
                ) : null}
                <div className="mt-4 flex items-center gap-2">
                  <Button type="button" className="pm-btn h-9 flex-1" onClick={() => setOpenId(c.id)}>Open case</Button>
                  <IconBtn label="Delete case" danger={confirmDel === c.id} onClick={() => {
                    if (confirmDel === c.id) { act({ type: "caseDelete", id: c.id }, "Case deleted"); setConfirmDel(null); }
                    else { setConfirmDel(c.id); setTimeout(() => setConfirmDel((k: Any) => (k === c.id ? null : k)), 2600); }
                  }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {completedCases.length > 0 && (
        <div className="pm-card p-5">
          <button type="button" aria-expanded={showDone} className="flex w-full items-center justify-between gap-3" onClick={() => setShowDone((o: boolean) => !o)}>
            <span className="flex items-center gap-2">
              <Check className="h-4 w-4 text-[#2e9e5b]" />
              <span className="text-base font-semibold">Completed assessments</span>
              <span className="pm-chip navy">{completedCases.length}</span>
            </span>
            <ChevronDown className={`h-4 w-4 flex-none text-[#5e5e5e] transition-transform ${showDone ? "rotate-180" : ""}`} />
          </button>
          {showDone && (
            <ul className="mt-3 space-y-1">
              {completedCases.map((c: Any) => (
                <li key={c.id}>
                  <button type="button" onClick={() => setOpenId(c.id)} className="pm-check-row w-full">
                    <span className="box on"><Check className="h-3.5 w-3.5" /></span>
                    <span className="min-w-0 flex-1 text-left">
                      <span className="block text-sm font-medium">{c.title}</span>
                      <span className="block text-xs text-[#5e5e5e]">Completed {fmtDate(String(c.completed_at).slice(0, 10))}{c.filing_date ? ` · filed ${fmtDate(c.filing_date)}` : ""} · {c.assigned === "Jermaine" ? "Jermaine" : "Sara"}</span>
                    </span>
                    <ArrowUpRight className="h-4 w-4 flex-none text-[#5e5e5e]" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Add new case</DialogTitle></DialogHeader>
          <div className="mt-2 space-y-3">
            <div className="space-y-1.5"><Label>Case title</Label><Input autoFocus value={title} onChange={(e: Any) => setTitle(e.target.value)} placeholder="e.g. Smith family" maxLength={200} /></div>
            <div className="space-y-1.5"><Label>Basic info (optional)</Label><Textarea value={info} onChange={(e: Any) => setInfo(e.target.value)} rows={3} placeholder="Names, who's who, anything useful" /></div>
            <div className="space-y-1.5">
              <Label>Assigned to</Label>
              <select value={assigned} onChange={(e: Any) => setAssigned(e.target.value)} className="h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm">
                <option value="Sara">Sara</option>
                <option value="Jermaine">Jermaine</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label>Assessment type · sections below change to match</Label>
              <select value={aType} onChange={(e: Any) => setAType(e.target.value)} className="h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm">
                <option value="standard">MALD assessment</option>
                <option value="formk">Form K assessment</option>
              </select>
            </div>
            <Button type="button" className="pm-btn-orange h-10 w-full" disabled={busy} onClick={addCase}>{busy ? "Creating…" : "Create case"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ---------------- board ---------------- */

const MILEAGE_CAP = 10000;
const MILEAGE_RATE = 0.55;

export function AssessmentsTab() {
  const standards = [
    "Read all key documents and cross-reference in brackets for each topic.",
    "7 assessment sessions and a minimum of 2 observations.",
    "Provide feedback after each observation.",
    "Provide teaching and role modelling in family time if you are concerned — make a written record of your teaching.",
    "Go back and review your teaching and see if the parent can learn and adapt — if not, repeat your teaching.",
    "Intervene in family time if you are worried about the child's safety (emotional wellbeing and / or physical safety).",
    "The MALD self assessment questionnaire — do alongside the assessment triangle cards, booklet and / or poster. Take pictures of activities completed.",
    "Change: refer to adult social care if you are concerned about their safety / welfare.",
  ];
  const checklist = [
    "Read key documents from the Court bundle / paperwork available.",
    "Assessment sessions and observations should be spread out throughout the course of the assessment period, in line with the parent's needs.",
    "Plan for 7 assessment sessions minimum where possible (plus two observations if family time is already occurring).",
    "MALD® Assessment Plan should be completed within 7 days of receiving formal instruction, shared with the parents and sent to Sara to circulate with legal parties.",
    "Share the MALD® Parent's Explanation Video link with the parent.",
    "Lead Instructing Professional should complete the MALD® Evaluation Table (Questionnaire) — unless the MALD® Assessor is the child's allocated Social Worker.",
    "The MALD® Parent's Self-Assessment Exercise (Questionnaire) should be completed with the parent early in the assessment process, where possible.",
    "Reminders should be sent to the parent prior to each assessment session (text messages and / or telephone calls and / or voice notes).",
    "Refer to Adult Services where you have concerns about a parent's welfare:",
    "» Request a Care Act assessment if you think the parent would qualify for support — a parent's limited independence may affect their own welfare and / or they may require such support.",
    "» Raise safeguarding concerns straight away if you are worried about exploitation / abuse.",
    "If two appointments are cancelled, issue a poor engagement letter. Send a copy to Sara to file and share with the other parties, and provide a copy to the parents.",
    "Use the MALD® tools, Assessor's Handbook, and practical activities throughout the assessment process; encourage interactive engagement from the parent, in line with their identified needs.",
    "Identify at an early stage 'three key areas of change' which can be measured throughout the assessment (see the MALD® Assessor's Handbook).",
    "At the earliest possible stage, all paperwork should be read in full and relevant updates should be received during the course of assessment (i.e. drug testing reports, agency reports, and review of family time records).",
    "All professionals involved with the family should be interviewed, where possible.",
    "With permission, all support network (family and friends) involved with the family should be interviewed, where possible.",
    "The MALD® Assessment Report should be produced.",
    "The MALD® Simplified Parent's Letter and photographs taken of the completed, interactive exercises should be appended to the assessment.",
  ];
  return (
    <div className="space-y-4">
      <div className="pm-card p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Practice standards</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">What every assessment must include</p>
          </div>
          <span className="pm-circle orange"><Flag className="h-4 w-4" /></span>
        </div>
        <ol className="mt-5 space-y-3">
          {standards.map((it, i) => (
            <li key={i} className="flex items-start gap-3">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#eef0f2] text-xs font-semibold text-[#1f2630]">{i + 1}</span>
              <span className="text-sm leading-6 text-[#333]">{it}</span>
            </li>
          ))}
        </ol>
      </div>
      <div className="pm-card p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">MALD® Assessment Expected Practice Checklist</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Where possible, the following should occur</p>
          </div>
          <span className="pm-circle orange"><ClipboardList className="h-4 w-4" /></span>
        </div>
        <ul className="mt-5 space-y-3">
          {checklist.map((it, i) => it.startsWith("» ") ? (
            <li key={i} className="flex items-start gap-3 pl-7">
              <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--pm-orange)]" />
              <span className="text-sm leading-6 text-[#333]">{it.slice(2)}</span>
            </li>
          ) : (
            <li key={i} className="flex items-start gap-3">
              <span className="mt-0.5 h-4 w-4 shrink-0 rounded border-2 border-[#c8ccd2]" />
              <span className="text-sm leading-6 text-[#333]">{it}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const TEMPLATE_CARDS: { key: string; title: string; desc: string; kind: string; Icon: Any }[] = [
  { key: "mald", title: "MALD Template", desc: "The MALD® assessment report template — start every report from this.", kind: "Word", Icon: FileText },
  { key: "plan", title: "Assessment Plan Template", desc: "Complete within 7 days of instruction, then send to Sara to circulate.", kind: "Word", Icon: ClipboardList },
  { key: "evaluation", title: "MALD® Evaluation Table", desc: "Blank evaluation table — rate every area Green, Amber or Red with the parent.", kind: "Word", Icon: Check },
  { key: "engagement", title: "Poor Engagement Letter", desc: "Send when appointments are missed — log the dates, next sessions and the filing deadline.", kind: "Word", Icon: Mail },
  { key: "invoice-template", title: "Invoice Template", desc: "How your invoices look when you raise one in the portal — one layout, your details filled in.", kind: "Word", Icon: FileText },
  { key: "timesheet", title: "Timesheet Template", desc: "Timesheet layout for your hours — date, case, task, time and notes.", kind: "Word", Icon: ClipboardList },
  { key: "signature", title: "My Email Signature", desc: "Your Advanced Assessment & Solutions email signature.", kind: "Signature", Icon: Mail },
  { key: "welcome", title: "Welcome Pack", desc: "The pack families receive at the start of an assessment.", kind: "PDF", Icon: FolderOpen },
  { key: "policies", title: "Policies", desc: "Advanced Assessment & Solutions policies and procedures.", kind: "PDF", Icon: ShieldCheck },
  { key: "logo-circle", title: "Logo Circle", desc: "Round logo for stamps, stickers and social posts.", kind: "Image", Icon: Circle },
  { key: "logo-header", title: "Logo Header", desc: "Wide logo lockup for letters, reports and documents.", kind: "Image", Icon: FileDown },
];

export function TemplatesTab({ saved }: { saved?: Any[] }) {
  const map = new Map<string, Any>();
  for (const s of Array.isArray(saved) ? saved : []) {
    if (s && typeof s.key === "string") map.set(s.key, s);
  }
  const [open, setOpen] = useState<{ title: string; url: string } | null>(null);
  const openUrl = open?.url ?? "";
  const ext = openUrl.split("?")[0].split("#")[0].split(".").pop()?.toLowerCase() ?? "";
  const isImg = ["jpg", "jpeg", "png", "webp", "gif", "svg"].includes(ext);
  const isPdf = ext === "pdf";
  return (
    <div className="space-y-4">
      <div className="pm-card p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Templates &amp; brand files</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Everything you need to run an assessment · preview here, download a copy to edit</p>
          </div>
          <span className="pm-circle orange"><FileText className="h-4 w-4" /></span>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {TEMPLATE_CARDS.map((c) => {
            const s = map.get(c.key) ?? {};
            const url = typeof s.url === "string" && s.url ? s.url : "";
            const Ic = c.Icon;
            return (
              <div key={c.key} className="flex flex-col rounded-2xl border border-[#e6e8ea] bg-white p-4">
                <button type="button" disabled={!url} onClick={() => url && setOpen({ title: c.title, url })} className="flex-1 text-left disabled:cursor-default">
                  <span className="pm-circle orange"><Ic className="h-4 w-4" /></span>
                  <span className="mt-3 block text-sm font-semibold text-[#1f2630]">{c.title}</span>
                  <span className="mt-1 block text-xs leading-5 text-[#5e5e5e]">{c.desc}</span>
                </button>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="pm-chip">{c.kind}</span>
                  {url ? (
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => setOpen({ title: c.title, url })} className="inline-flex items-center gap-1.5 rounded-full border border-[#d8dde2] px-3 py-1.5 text-[11px] font-semibold text-[#1f2630]">
                        <Eye className="h-3.5 w-3.5" /> Preview
                      </button>
                      <a className="inline-flex items-center gap-1.5 rounded-full bg-[var(--pm-navy)] px-3 py-1.5 text-[11px] font-semibold text-white" href={url} target="_blank" rel="noreferrer" download>
                        <FileDown className="h-3.5 w-3.5" /> Download
                      </a>
                    </div>
                  ) : (
                    <span className="text-[11px] font-medium text-[#98a0aa]">File coming soon</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-4 text-xs text-[#5e5e5e]">Something missing or out of date? Message Natalie and she will update it.</p>
      </div>
      <Dialog open={!!open} onOpenChange={(o: boolean) => { if (!o) setOpen(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>{open?.title ?? "Preview"}</DialogTitle></DialogHeader>
          <div className="mt-3 overflow-hidden rounded-xl border border-[#e6e8ea] bg-[#f3f4f6]">
            {isImg ? (
              <img src={openUrl} alt={open?.title ?? ""} className="max-h-[70vh] w-full object-contain" />
            ) : (
              <iframe title={open?.title ?? "Preview"} src={isPdf ? openUrl : `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(openUrl)}`} className="h-[70vh] w-full border-0 bg-white" />
            )}
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="text-[11px] text-[#5e5e5e]">
              <a className="underline decoration-dotted underline-offset-2 hover:text-[#1f2630]" href={openUrl} target="_blank" rel="noreferrer">Preview not loading? Open in a new tab</a>
            </p>
            <a className="inline-flex items-center gap-1.5 rounded-full bg-[var(--pm-navy)] px-4 py-2 text-xs font-semibold text-white" href={openUrl} target="_blank" rel="noreferrer" download>
              <FileDown className="h-3.5 w-3.5" /> Download
            </a>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
function jermCaseOpts(prefs: Any) {
  const all: Any[] = Array.isArray(prefs?.cases) ? prefs.cases : [];
  const mine = all.filter((c: Any) => c.assigned === "Jermaine" && !c.completed_at);
  return mine.length ? mine : all.filter((c: Any) => !c.completed_at);
}

function caseNameMap(prefs: Any) {
  const out: Record<string, string> = {};
  for (const c of (Array.isArray(prefs?.cases) ? prefs.cases : [])) if (c?.id) out[String(c.id)] = String(c.title ?? "Case");
  return out;
}

function jermAmount(minutes: number, rate: number) {
  return rate > 0 ? (Number(minutes || 0) / 60) * rate : 0;
}

function MileageTab({ act, entries, files, drivers, caseOpts, caseNames }: { act: Act; entries: Any[]; files?: Any[]; drivers?: string[]; caseOpts?: Any[]; caseNames?: Record<string, string> }) {
  const DRIVERS: string[] = drivers && drivers.length ? drivers : ["Sara", "Kieron"];
  const docs = (files ?? []).filter((f: Any) => f.kind === "mileage-doc");
  const [docBusy, setDocBusy] = useState(false);
  const uploadDoc = async (f: File | undefined) => {
    if (!f || docBusy) return;
    setDocBusy(true);
    const dataUri = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => res(""); r.readAsDataURL(f); });
    try {
      await act({ type: "mileageDoc", dataUri, fileName: f.name }, "Document uploaded · Natalie can see it");
    } finally { setDocBusy(false); }
  };
  const list = (entries ?? []) as Any[];
  const [driver, setDriver] = useState<string>(DRIVERS[0]);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [desc, setDesc] = useState("");
  const [miles, setMiles] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [caseId, setCaseId] = useState("");
  const [edit, setEdit] = useState<Any | null>(null);
  const [edDate, setEdDate] = useState("");
  const [edMiles, setEdMiles] = useState("");
  const [edDesc, setEdDesc] = useState("");
  const [edCase, setEdCase] = useState("");
  const CO: Any[] = Array.isArray(caseOpts) ? caseOpts : [];
  const CN: Record<string, string> = caseNames ?? {};
  const [mode, setMode] = useState<"manual" | "route">("manual");
  const [fromPc, setFromPc] = useState("");
  const [toPc, setToPc] = useState("");
  const [calc, setCalc] = useState<Any | null>(null);
  const [calcBusy, setCalcBusy] = useState(false);
  const [roundTrip, setRoundTrip] = useState(false);
  const total = (name: string) => Math.round(list.filter((e) => e.driver === name).reduce((s, e) => s + Number(e.miles || 0), 0) * 10) / 10;
  const claim = (m: number) => Math.min(m, MILEAGE_CAP) * MILEAGE_RATE;
  const money = (n: number) => `£${n.toFixed(2)}`;
  const calcRoute = async () => {
    if (calcBusy) return;
    const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const f = clean(fromPc), t = clean(toPc);
    if (f.length < 5 || t.length < 5) { toast.error("Enter both postcodes."); return; }
    setCalcBusy(true);
    try {
      const geo = async (pc: string) => {
        const eps: string[] = [`https://api.postcodes.io/postcodes/${pc}`, `https://findthatpostcode.uk/postcodes/${pc}.json`];
        if (pc.length > 4) eps.push(`https://api.postcodes.io/outcodes/${pc.slice(0, -3)}`);
        for (const ep of eps) {
          try {
            const r = await fetch(ep).then((x: Any) => x.json());
            const raw = r?.result ?? r?.data;
            if (!raw) continue;
            const g = Array.isArray(raw) ? raw[0] : raw;
            const a2 = (g?.attributes ?? g) ?? {};
            const lat = Number(a2.latitude), lng = Number(a2.longitude);
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
              const apiPc = String(a2.postcode ?? "").trim();
              return { lat, lng, pc: apiPc || (pc.length > 4 ? pc.slice(0, -3) + " " + pc.slice(-3) : pc) };
            }
          } catch { continue; }
        }
        throw new Error("geo");
      };
      let A: Any, B: Any;
      try { A = await geo(f); B = await geo(t); } catch { toast.error("One of those postcodes doesn't look right · check them and try again."); return; }
      let mi = 0;
      for (const rp of ["https://router.project-osrm.org", "https://routing.openstreetmap.de/routed-car"]) {
        try {
          const r = await fetch(`${rp}/route/v1/driving/${A.lng},${A.lat};${B.lng},${B.lat}?overview=false`).then((x: Any) => x.json());
          const d = r?.routes?.[0]?.distance;
          if (d > 0) { mi = Math.round((d / 1609.344) * 10) / 10; break; }
        } catch { continue; }
      }
      if (!mi) {
        const R = 3958.7613;
        const dLat = (B.lat - A.lat) * Math.PI / 180, dLng = (B.lng - A.lng) * Math.PI / 180;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(A.lat * Math.PI / 180) * Math.cos(B.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
        mi = Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.25 * 10) / 10;
      }
      setCalc({ miles: mi, from: A.pc, to: B.pc });
    } finally { setCalcBusy(false); }
  };
  return (
    <div className="space-y-4">
      <div className={`grid gap-4 ${DRIVERS.length > 1 ? "sm:grid-cols-2" : ""}`}>
        {DRIVERS.map((name) => {
          const t = total(name);
          const left = Math.max(0, MILEAGE_CAP - t);
          const over = Math.max(0, t - MILEAGE_CAP);
          return (
            <div key={name} className="pm-card p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">{name}</h2>
                <span className="pm-circle orange"><Car className="h-4 w-4" /></span>
              </div>
              <p className="mt-3 text-3xl font-semibold tracking-tight">{money(claim(t))} <span className="text-lg font-medium text-[#5e5e5e]">claimed</span></p>
              <p className="mt-1 text-xs text-[#5e5e5e]">{t.toLocaleString()} of {MILEAGE_CAP.toLocaleString()} miles at 55p</p>
              <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-[#e7eaee]">
                <div className="h-full rounded-full" style={{ width: `${Math.min(100, (t / MILEAGE_CAP) * 100)}%`, background: "var(--pm-orange)" }} />
              </div>
              {over > 0
                ? <p className="mt-2 text-xs font-medium text-[var(--pm-orange-deep)]">{over.toLocaleString()} miles over allowance · rate to confirm with Natalie</p>
                : <p className="mt-2 text-xs text-[#5e5e5e]">{left.toLocaleString()} miles left at 55p</p>}
            </div>
          );
        })}
      </div>

      <div className="pm-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Mileage documents</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Upload a sheet or document · Natalie works the mileage out with you</p>
          </div>
          <span className="pm-circle orange"><Upload className="h-4 w-4" /></span>
        </div>
        <input type="file" id="mileagedoc" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.csv,.xlsx,.doc,.docx" disabled={docBusy} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadDoc(f); e.target.value = ""; }} />
        <label htmlFor="mileagedoc" className={`pm-filebtn mt-4 cursor-pointer ${docBusy ? "opacity-60" : ""}`}><Upload className="h-3.5 w-3.5" /> {docBusy ? "Uploading…" : "Upload document"}</label>
        {docs.length > 0 && (
          <ul className="mt-3 space-y-2">
            {docs.map((f: Any) => (
              <li key={f.id} className="pm-row flex flex-wrap items-center gap-3 px-3 py-2.5">
                <FileText className="h-4 w-4 flex-none text-[#d97406]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{f.title || f.file_name}</p>
                  <p className="text-xs text-[#5e5e5e]">Uploaded {fmtDate(f.created_at)}</p>
                </div>
                <button type="button" className="pm-filebtn navy" style={{ textDecoration: "none" }} onClick={async () => { const r = await act({ type: "fileGet", id: f.id }); if (r?.href || r?.url) openFileHref(r.href ?? r.url, f.file_name ?? f.title); }}>Open</button>
                <IconBtn label="Delete document" onClick={async () => { await act({ type: "deleteFile", id: f.id }, "Document removed"); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="pm-card p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Log a journey</h2>
            <p className="mt-1 text-xs text-[#5e5e5e]">Add it once · totals update for both of you</p>
          </div>
          <span className="pm-circle orange"><Car className="h-4 w-4" /></span>
        </div>
        <form className="mt-4 grid gap-3 sm:grid-cols-12" onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const useMiles = mode === "route" ? (calc ? (roundTrip ? Math.round(calc.miles * 2 * 10) / 10 : calc.miles) : 0) : Number(miles);
          if (!useMiles || !(useMiles > 0)) { toast.error(mode === "route" ? "Work out the miles first." : "How many miles was the journey?"); return; }
          setBusy(true);
          const finalDesc = mode === "route" ? `${calc.from} to ${calc.to}${roundTrip ? " · return" : ""}${desc.trim() ? ` · ${desc.trim()}` : ""}` : desc.trim();
          const r = await act({ type: "mileageAdd", driver, date, description: finalDesc, miles: useMiles, caseId: caseId || undefined }, "Journey logged");
          if (r) { setDesc(""); setMiles(""); setCalc(null); setRoundTrip(false); setCaseId(""); }
          setBusy(false);
        }}>
          <div className="sm:col-span-3">
            <Label className="text-xs font-medium">Who drove</Label>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 rounded-xl bg-[#eef0f2] p-1">
              {DRIVERS.map((n) => (
                <button key={n} type="button" onClick={() => setDriver(n)} className={`h-9 rounded-lg text-sm font-semibold transition-colors ${driver === n ? "bg-[var(--pm-navy)] text-white" : "text-[#5e5e5e] hover:text-[#1f2630]"}`}>{n}</button>
              ))}
            </div>
          </div>
          <div className="sm:col-span-3">
            <Label className="text-xs font-medium">Work out miles by</Label>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 rounded-xl bg-[#eef0f2] p-1">
              <button type="button" onClick={() => setMode("manual")} className={`h-9 rounded-lg text-sm font-semibold transition-colors ${mode === "manual" ? "bg-[var(--pm-navy)] text-white" : "text-[#5e5e5e] hover:text-[#1f2630]"}`}>Manual miles</button>
              <button type="button" onClick={() => setMode("route")} className={`h-9 rounded-lg text-sm font-semibold transition-colors ${mode === "route" ? "bg-[var(--pm-navy)] text-white" : "text-[#5e5e5e] hover:text-[#1f2630]"}`}>Postcodes</button>
            </div>
          </div>
          <div className="sm:col-span-2">
            <Label className="text-xs font-medium">Date</Label>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1.5 h-9 text-sm" />
          </div>
          {CO.length > 0 && (
            <div className="sm:col-span-4">
              <Label className="text-xs font-medium">Case (optional)</Label>
              <select value={caseId} onChange={(e) => setCaseId(e.target.value)} className="mt-1.5 h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
                <option value="">No case</option>
                {CO.map((c: Any) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            </div>
          )}
          {mode === "manual" ? (
            <>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">Miles</Label>
                <Input type="number" min="0.1" step="0.1" placeholder="e.g. 42" value={miles} onChange={(e) => setMiles(e.target.value)} className="mt-1.5 h-9 text-sm" />
              </div>
              <div className="sm:col-span-4">
                <Label className="text-xs font-medium">Journey</Label>
                <Input placeholder="Where to and why" value={desc} onChange={(e) => setDesc(e.target.value)} className="mt-1.5 h-9 text-sm" />
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">From postcode</Label>
                <Input placeholder="e.g. S64 8PP" value={fromPc} onChange={(e) => { setFromPc(e.target.value); setCalc(null); }} className="mt-1.5 h-9 text-sm uppercase" />
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs font-medium">To postcode</Label>
                <Input placeholder="e.g. DN1 1AA" value={toPc} onChange={(e) => { setToPc(e.target.value); setCalc(null); }} className="mt-1.5 h-9 text-sm uppercase" />
              </div>
              <div className="sm:col-span-4">
                <Label className="text-xs font-medium">Note (optional)</Label>
                <Input placeholder="What the trip was for" value={desc} onChange={(e) => setDesc(e.target.value)} className="mt-1.5 h-9 text-sm" />
              </div>
            </>
          )}
          <div className="flex items-end gap-2 sm:col-span-2">
            {mode === "route" ? (
              <Button type="button" className="pm-btn h-9 w-full px-3" disabled={calcBusy || busy} onClick={calcRoute}>{calcBusy ? "Working it out..." : calc ? "Recalculate" : "Work out miles"}</Button>
            ) : null}
            <Button type="submit" className="pm-btn-orange h-9 flex-1 px-3" disabled={busy}>{busy ? "Saving..." : "Log journey"}</Button>
          </div>
        </form>
        {mode === "route" ? (
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            <label className="flex cursor-pointer items-center gap-2 text-[#5e5e5e]">
              <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} className="h-4 w-4 accent-[var(--pm-orange)]" />
              There and back (double it)
            </label>
            {calc ? <span className="rounded-full bg-[rgba(245,154,43,.14)] px-3 py-1 font-semibold text-[#a35803]">{calc.miles} miles · {calc.from} to {calc.to}</span> : <span className="text-[#9aa0a6]">Road distance worked out automatically · UK postcodes only</span>}
          </div>
        ) : null}
      </div>

      {list.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#d5dade] px-4 py-10 text-center text-sm text-[#5e5e5e]">No journeys logged yet · they'll collect here.</div>
      ) : (
        <div className="pm-card overflow-hidden">
          <div className="flex items-center justify-between px-6 pb-1 pt-5">
            <h2 className="text-lg font-semibold">Journeys</h2>
            <p className="text-xs text-[#5e5e5e]">{list.length} {list.length === 1 ? "entry" : "entries"}</p>
          </div>
          <ul className="divide-y divide-[#e6e8ea] px-3 pb-3">
            {list.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className={`flex-none rounded-full px-2.5 py-1 text-[11px] font-semibold ${e.driver === "Kieron" ? "bg-[#e7eaee] text-[#1f2630]" : "bg-[rgba(245,154,43,.14)] text-[#a35803]"}`}>{e.driver}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{e.description || "Journey"}</p>
                  <p className="flex flex-wrap items-center gap-2 text-[11px] text-[#9aa0a6]">
                    <span>{fmtDate(e.date || e.at)}</span>
                    {e.caseId ? <span className="rounded-full bg-[rgba(13,28,52,.07)] px-2 py-0.5 font-semibold text-[#0d1c34]">{CN[String(e.caseId)] ?? "Case"}</span> : null}
                  </p>
                </div>
                <span className="flex-none text-sm font-semibold">{e.miles} <span className="text-[11px] font-medium text-[#5e5e5e]">mi</span></span>
                <IconBtn label="Edit entry" onClick={() => { setEdit(e); setEdDate(String(e.date ?? (e.at ? String(e.at).slice(0, 10) : ""))); setEdMiles(String(e.miles ?? "")); setEdDesc(String(e.description ?? "")); setEdCase(String(e.caseId ?? "")); }}><Pencil className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label="Delete entry" danger={confirmDel === e.id} onClick={() => {
                  if (confirmDel === e.id) { act({ type: "mileageDelete", id: e.id }, "Entry deleted"); setConfirmDel(null); }
                  else { setConfirmDel(e.id); setTimeout(() => setConfirmDel((k) => (k === e.id ? null : k)), 2600); }
                }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Dialog open={!!edit} onOpenChange={(o: boolean) => { if (!o) setEdit(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit journey</DialogTitle></DialogHeader>
          <div className="mt-4 space-y-3">
            <div className="space-y-1.5"><Label>Date</Label><Input type="date" value={edDate} onChange={(e) => setEdDate(e.target.value)} /></div>
            <div className="space-y-1.5"><Label>Miles</Label><Input type="number" min="0.1" step="0.1" value={edMiles} onChange={(e) => setEdMiles(e.target.value)} /></div>
            <div className="space-y-1.5"><Label>Journey</Label><Input value={edDesc} onChange={(e) => setEdDesc(e.target.value)} /></div>
            {CO.length > 0 && (
              <div className="space-y-1.5"><Label>Case</Label>
                <select value={edCase} onChange={(e) => setEdCase(e.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
                  <option value="">No case</option>
                  {CO.map((c: Any) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select>
              </div>
            )}
          </div>
          <Button type="button" className="pm-btn mt-5 w-full" onClick={async () => {
            const mi = Math.round(Number(edMiles) * 10) / 10;
            if (!mi || mi <= 0) { toast.error("Enter the miles for that journey."); return; }
            const r = await act({ type: "mileageUpdate", id: edit.id, date: edDate, description: edDesc.trim(), miles: mi, caseId: edCase || "" }, "Journey updated");
            if (r) setEdit(null);
          }}>Save journey</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function Board({ p, viewer, act, go, autoAdd, onAutoAddDone, autoAddUrgent, onAutoAddUrgentDone }: { p: Any; viewer: string; act: Act; go: Any; autoAdd?: boolean; onAutoAddDone?: () => void; autoAddUrgent?: boolean; onAutoAddUrgentDone?: () => void }) {
  const cards: Any[] = p.board ?? [];
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [composer, setComposer] = useState<ColKey | null>(null);
  const [editing, setEditing] = useState<Any | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const [urgentStart, setUrgentStart] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [focus, setFocus] = useState<"all" | "over" | "today" | "week" | "none">("all");
  const [pendingStatus, setPendingStatus] = useState<Record<string, string>>({});
  const [pendingNotes, setPendingNotes] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<Record<string, true>>({});
  const todayKey = londonDay(new Date().toISOString());
  const weekKey = londonDay(new Date(Date.now() + 7 * 864e5).toISOString());
  const live = cards
    .filter((c: Any) => !hidden[c.id])
    .map((c: Any) => (pendingStatus[c.id] || pendingNotes[c.id] ? { ...c, status: pendingStatus[c.id] ?? c.status, notes: pendingNotes[c.id] ?? c.notes } : c));
  const openCards = live.filter((c: Any) => c.status !== "done");
  const dayOf = (c: Any) => String(c.due_date ?? "").slice(0, 10);
  const counts = {
    all: openCards.length,
    over: openCards.filter((c: Any) => dayOf(c) && dayOf(c) < todayKey).length,
    today: openCards.filter((c: Any) => dayOf(c) === todayKey).length,
    week: openCards.filter((c: Any) => dayOf(c) && dayOf(c) > todayKey && dayOf(c) <= weekKey).length,
    none: openCards.filter((c: Any) => !c.due_date).length,
  };
  const inFocus = (c: Any) => {
    if (focus === "all") return true;
    const d = dayOf(c);
    if (focus === "none") return !d;
    if (!d) return false;
    if (focus === "over") return d < todayKey;
    if (focus === "today") return d === todayKey;
    return d > todayKey && d <= weekKey;
  };
  useEffect(() => {
    if (autoAdd) { setComposer("todo"); setUrgentStart(false); if (onAutoAddDone) onAutoAddDone(); }
  }, [autoAdd]);
  useEffect(() => {
    if (autoAddUrgent) { setComposer("todo"); setUrgentStart(true); if (onAutoAddUrgentDone) onAutoAddUrgentDone(); }
  }, [autoAddUrgent]);

  const colCards = (key: string) => live.filter((c: Any) => c.status === key && inFocus(c)).sort((a: Any, b: Any) => {
    const aOver = a.status !== "done" && String(a.due_date ?? "").slice(0, 10) && String(a.due_date).slice(0, 10) < todayKey ? 0 : 1;
    const bOver = b.status !== "done" && String(b.due_date ?? "").slice(0, 10) && String(b.due_date).slice(0, 10) < todayKey ? 0 : 1;
    return (aOver - bOver)
      || ((b.important ? 1 : 0) - (a.important ? 1 : 0))
      || String(a.due_date ?? "9999-99-99").localeCompare(String(b.due_date ?? "9999-99-99"))
      || Number(a.position) - Number(b.position)
      || String(a.created_at).localeCompare(String(b.created_at));
  });

  async function push(c: Any, patch: Any, msg: string) {
    if (patch.status) setPendingStatus((s) => ({ ...s, [c.id]: patch.status }));
    if (typeof patch.notes === "string") setPendingNotes((s) => ({ ...s, [c.id]: patch.notes }));
    const r = await act({ type: "cardEdit", id: c.id, actor: viewer, ...patch }, msg);
    setPendingStatus((s) => { const n = { ...s }; delete n[c.id]; return n; });
    setPendingNotes((s) => { const n = { ...s }; delete n[c.id]; return n; });
    return r;
  }

  async function removeCard(c: Any) {
    setHidden((h) => ({ ...h, [c.id]: true }));
    setOpenId((o) => (o === c.id ? null : o));
    setConfirmDel(null);
    const r = await act({ type: "cardDelete", id: c.id, actor: viewer }, "Task removed");
    if (!r) setHidden((h) => { const n = { ...h }; delete n[c.id]; return n; });
  }

  async function dropInto(status: string, beforeId?: string) {
    if (!dragId) return;
    const ids = colCards(status).filter((c: Any) => c.id !== dragId).map((c: Any) => c.id);
    const idx = beforeId ? ids.indexOf(beforeId) : ids.length;
    ids.splice(idx < 0 ? ids.length : idx, 0, dragId);
    const card = live.find((c: Any) => c.id === dragId);
    setOverCol(null); setDragId(null);
    if (card && card.status !== status) setPendingStatus((s) => ({ ...s, [card.id]: status }));
    await act({ type: "cardOrder", status, ids });
    setPendingStatus((s) => { const n = { ...s }; delete n[card?.id ?? ""]; return n; });
  }

  function nudge(card: Any, dir: -1 | 1) {
    const order = COLUMNS.map((c) => c.key);
    const i = order.indexOf(card.status);
    const next = order[Math.min(order.length - 1, Math.max(0, i + dir))];
    if (!next || next === card.status) return;
    push(card, { status: next }, next === "done" ? "Ticked off · moved to Finished" : `Moved to ${COLUMNS.find((c) => c.key === next)?.label}`);
  }

  const dueChip = (c: Any) => {
    if (!c.due_date) return null;
    const st = c.status === "done" ? "done" : dueState(c.due_date);
    const sty = st === "over" ? { background: "rgba(197,48,48,.12)", color: "#a02222" } : st === "soon" ? { background: "rgba(245,154,43,.16)", color: "#8a5208" } : st === "done" ? { background: "rgba(13,28,52,.06)", color: "#5e5e5e" } : { background: "rgba(13,28,52,.07)", color: "#33475b" };
    return <span className="pm-chip flex-none" style={sty}><CalendarDays className="h-3 w-3" />{st === "over" ? "Overdue" : `Due ${fmtDue(c.due_date)}`}</span>;
  };

  const cardEl = (c: Any, colKey: string) => {
    const sp = splitAssign(c.notes);
    const isOpen = openId === c.id;
    const over = c.status !== "done" && c.due_date && dueState(c.due_date) === "over";
    const busy = !!pendingStatus[c.id];
    return (
      <article key={c.id}
        draggable
        onDragStart={() => setDragId(c.id)}
        onDragEnd={() => { setDragId(null); setOverCol(null); }}
        onDragOver={(e) => { if (dragId && dragId !== c.id) e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropInto(colKey, c.id); }}
        className={`pm-bcard ${isOpen ? "open" : ""} ${c.important ? "important" : ""} ${c.status === "done" ? "done" : over ? "late" : c.important ? "urgent" : ""} ${dragId === c.id || busy ? "ghosting" : ""}`}>
        <div className="flex items-start gap-2">
          {c.status !== "done" ? (
            <button type="button" aria-label="Mark complete" title="Mark complete" className="pm-btick"
              onClick={(e) => { e.stopPropagation(); setOpenId(null); push(c, { status: "done" }, "Ticked off · moved to Finished"); }}>
              <Check className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button type="button" aria-label="Reopen task" title="Reopen task" className="pm-btick"
              onClick={(e) => { e.stopPropagation(); push(c, { status: "doing" }, "Reopened · moved to In-Progress"); }}>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <div className="min-w-0 flex-1 cursor-pointer" onClick={() => setOpenId(isOpen ? null : c.id)}>
            <p className="pm-btitle">{c.title}</p>
            <div className="pm-bmeta">
              {sp.who ? <AssignChip who={sp.who} /> : <span className="pm-chip flex-none" style={{ background: "rgba(13,28,52,.05)", color: "#6b7480" }}>Unassigned</span>}
              {dueChip(c)}
              {c.important ? <span className="pm-chip flex-none" style={{ background: "rgba(229,72,77,.12)", color: "#c53030" }}><Flag className="h-3 w-3" />Priority</span> : null}
              {Array.isArray(c.files) && c.files.length > 0 ? <span className="pm-chip flex-none" style={{ background: "rgba(13,28,52,.06)", color: "#33475b" }}><Paperclip className="h-3 w-3" />{c.files.length}</span> : null}
            </div>
          </div>
          <button type="button" aria-label={isOpen ? "Hide details" : "Show details"} aria-expanded={isOpen} className="pm-bchev" onClick={(e) => { e.stopPropagation(); setOpenId(isOpen ? null : c.id); }}>
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
        <div className="pm-bmore" onClick={(e) => e.stopPropagation()}>
          <div>
            {sp.rest ? <p className="pm-bnotes mt-2.5 whitespace-pre-wrap break-words text-xs leading-relaxed">{sp.rest}</p> : null}
            {Array.isArray(c.files) && c.files.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(c.files as Any[]).map((f: Any, kk: number) => (
                  <button key={kk} type="button" className="pm-filechip" title={`Download ${f.name}`} onClick={async () => { const r = await act({ type: "cardFilesGet", id: c.id }); const m = (r?.files ?? []).find((x: Any) => x?.name === f.name); if (m?.dataUri) openFileHref(m.dataUri, m.name); }}><Paperclip className="h-3 w-3 flex-none" /><span className="max-w-36 truncate">{f.name}</span></button>
                ))}
              </div>
            )}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[#64707d]">Assignee</span>
              {["Sara", "Jermaine", "Natalie"].map((w: string) => (
                <button key={w} type="button" onClick={() => push(c, { notes: withAssign(w, sp.rest) }, `Assigned to ${w}`)}
                  className={`pm-chip transition-colors ${sp.who.toLowerCase() === w.toLowerCase() ? "ring-1 ring-[#0d1c34]/25" : ""}`}
                  style={sp.who.toLowerCase() === w.toLowerCase() ? (w === "Jermaine" ? { background: "#e2e6f0", color: "#28345c" } : w === "Sara" ? { background: "#fbe3ef", color: "#b23a74" } : { background: "#e2edfa", color: "#28598f" }) : { background: "rgba(13,28,52,.05)", color: "#64707d" }}>{w}</button>
              ))}
              {sp.who ? <button type="button" onClick={() => push(c, { notes: withAssign("", sp.rest) }, "Assignment cleared")} className="pm-chip" style={{ background: "rgba(13,28,52,.05)", color: "#64707d" }}>Clear</button> : null}
            </div>
            <div className="pm-bactions">
              <IconBtn label="Move left" onClick={() => nudge(c, -1)} disabled={c.status === "todo"}><ArrowLeft className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Move right" onClick={() => nudge(c, 1)} disabled={c.status === "done"}><ArrowRight className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label={c.important ? "Remove priority" : "Mark high priority"} onClick={() => push(c, { important: !c.important }, c.important ? "Priority removed" : "Marked high priority")}><Flag className={`h-3.5 w-3.5 ${c.important ? "pm-flag-on" : ""}`} /></IconBtn>
              <IconBtn label="Edit task" onClick={() => setEditing(c)}><Pencil className="h-3.5 w-3.5" /></IconBtn>
              <span className="ml-auto text-[10px] text-[#9aa0a6]">{c.updated_at ? relDay(c.updated_at) : ""}</span>
              <IconBtn label="Delete task" danger={confirmDel === c.id} onClick={() => {
                if (confirmDel === c.id) { removeCard(c); }
                else { setConfirmDel(c.id); setTimeout(() => setConfirmDel((k2) => (k2 === c.id ? null : k2)), 2600); }
              }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
            </div>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="pm-boardpage space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Task board</h2>
          <p className="pm-boardhint mt-1 text-xs leading-relaxed">Drag cards between columns<br />Use the arrows on each card to move tasks</p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <Button className="pm-btn h-10 w-full sm:w-auto" onClick={() => { setUrgentStart(false); setComposer("todo"); }}><Plus className="h-4 w-4" /> Add task</Button>
          <Button className="pm-btn-orange h-10 w-full sm:w-auto" onClick={() => { setUrgentStart(true); setComposer("todo"); }}><Flag className="h-4 w-4" /> Add urgent task</Button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {([
          { k: "all", l: "Everything" },
          { k: "over", l: "Overdue", tone: "#c53030" },
          { k: "today", l: "Due today", tone: "#a35803" },
          { k: "week", l: "Next 7 days" },
          { k: "none", l: "No deadline" },
        ] as { k: "all" | "over" | "today" | "week" | "none"; l: string; tone?: string }[]).map((f) => {
          const active = focus === f.k;
          return (
            <button key={f.k} type="button" aria-pressed={active} onClick={() => setFocus(f.k)}
              className={`inline-flex flex-none items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${active ? "border-[#f59a2b] bg-[#f59a2b] text-white" : "border-[#d8dde2] bg-white text-[#1f2630] hover:border-[#f59a2b]"}`}>
              {f.l}
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${active ? "bg-white/25 text-white" : "bg-[#f1f3f5] text-[#5e5e5e]"}`} style={!active && f.tone ? { color: f.tone } : undefined}>{counts[f.k]}</span>
            </button>
          );
        })}
        {focus !== "all" && (
          <button type="button" onClick={() => setFocus("all")} className="ml-0.5 flex-none text-[11px] font-medium text-[#5e5e5e] underline decoration-dotted underline-offset-2 hover:text-[#1f2630]">Clear</button>
        )}
      </div>

      <div className="pm-bshell">
          <div className="pm-bcols">
            {COLUMNS.map((col) => {
              const list = colCards(col.key);
              const isOver = overCol === col.key;
              const collapsedDone = col.key === "done" && list.length > 0 && !doneOpen;
              return (
                <section key={col.key} className={`pm-bcol ${isOver ? "drop" : ""}`}
                  onDragOver={(e) => { e.preventDefault(); setOverCol(col.key); }}
                  onDragLeave={() => setOverCol((c) => (c === col.key ? null : c))}
                  onDrop={(e) => { e.preventDefault(); dropInto(col.key); }}>
                  <header className="pm-bcolhead">
                    <span className="pm-bdot" style={{ background: COL_ACCENT[col.key] }} />
                    <h3>{col.label}</h3>
                    <span className="pm-bcount">{list.length}</span>
                    <button type="button" onClick={() => setComposer(col.key)} aria-label={`Add to ${col.label}`} className="pm-badd"><Plus className="h-4 w-4" /></button>
                  </header>
                  {composer === col.key && <AddComposer col={col.key} startImportant={urgentStart} onCancel={() => setComposer(null)} onSubmit={async (title, notes, files, important, due) => {
                    const r = await act({ type: "cardAdd", title, notes, status: col.key, actor: viewer, important: !!important, due_date: due || undefined }, important ? "Important task added" : "Task added");
                    if (r?.id && files.length) await act({ type: "cardFiles", id: r.id, files, actor: viewer }, "File attached to task");
                    if (r) setComposer(null);
                    return r;
                  }} />}
                  {collapsedDone ? (
                    <button type="button" onClick={() => setDoneOpen(true)} className="pm-bempty w-full rounded-xl px-3 py-5 text-center text-xs font-medium transition-colors">
                      {list.length} completed {list.length === 1 ? "task" : "tasks"} · tap to show
                    </button>
                  ) : (
                    <div className="space-y-2">
                      {list.length === 0 && composer !== col.key && <p className="pm-bempty rounded-xl px-3 py-6 text-center text-xs">{focus === "all" ? "Nothing here yet" : "Nothing in this view"}</p>}
                      {col.key === "done" && list.length > 0 ? (
                        <button type="button" onClick={() => setDoneOpen(false)} className="pm-bempty flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium">
                          <span>Hide completed ({list.length})</span><ChevronDown className="h-3.5 w-3.5 rotate-180" />
                        </button>
                      ) : null}
                      {list.map((c: Any) => cardEl(c, col.key))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
      </div>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-md">
          {editing && (
            <EditCard card={editing} onSave={async (title, notes, due) => {
              const r = await act({ type: "cardEdit", id: editing.id, title, notes, actor: viewer, due_date: due || null }, "Task updated");
              if (r) setEditing(null);
            }} onDelete={async () => {
              const r = await act({ type: "cardDelete", id: editing.id, actor: viewer }, "Task removed");
              if (r) setEditing(null);
            }} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
function IconBtn({ children, label, onClick, disabled, danger }: { children: Any; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-full text-[#5e5e5e] transition duration-150 hover:bg-[#e7eaee] hover:text-[#0d1c34] active:scale-90 disabled:opacity-30 ${danger ? "bg-[#fdecea] text-[#c0392b] ring-2 ring-[#f5b7b1] animate-pulse" : ""}`}>
      {children}
    </button>
  );
}

function AddComposer({ col, onSubmit, onCancel, startImportant }: { col: string; onSubmit: (title: string, notes: string, files: Any[], important: boolean, due: string) => Promise<Any | null>; onCancel: () => void; startImportant?: boolean }) {
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<Any[]>([]);
  const [important, setImportant] = useState(!!startImportant);
  const [assign, setAssign] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const readFile = (f: File) => new Promise<Any>((res) => { const r = new FileReader(); r.onload = () => res({ name: f.name, dataUri: String(r.result) }); r.onerror = () => res(null); r.readAsDataURL(f); });
  return (
    <form className="mb-2.5 rounded-xl border border-[#e6e8ea] bg-white p-3 shadow-sm" onSubmit={async (e) => {
      e.preventDefault(); if (!title.trim() || busy) return;
      const total = files.reduce((s, f) => s + (f?.dataUri?.length ?? 0), 0);
      if (total > 6_200_000) { toast.error("Those files are too large altogether · keep attachments under about 4 MB."); return; }
      setBusy(true);
      const read = await Promise.all(files.map(readFile));
      const clean = read.filter(Boolean);
      const r = await onSubmit(title.trim(), withAssign(assign, notes.trim()), clean, important, due);
      setBusy(false); if (!r) return;
      setTitle(""); setNotes(""); setFiles([]);
      setImportant(false); setAssign(""); setDue("");
    }}>
      <Input autoFocus placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-9" />
      <Textarea placeholder="Details (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="mt-2 text-sm" />
      <button type="button" onClick={() => setImportant(!important)} aria-pressed={important} className="pm-urgent-toggle mt-2">
        <span className={`pm-urgent-box ${important ? "on" : ""}`}><Flag className="h-3 w-3" /></span>
        <span className="text-xs font-medium">Mark as important · jumps to the top</span>
      </button>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label>Assign to</Label>
          <select value={assign} onChange={(e) => setAssign(e.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
            <option value="">Unassigned</option>
            <option value="Sara">Sara</option>
            <option value="Natalie">Natalie</option>
            <option value="Jermaine">Jermaine</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label>Deadline</Label>
          <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="h-9" />
        </div>
      </div>
      <div className="mt-2">
        <input type="file" multiple className="hidden" id={`taskfile-${col}`} onChange={(e) => { setFiles((prev) => [...prev, ...Array.from(e.target.files ?? [])].slice(0, 3)); if (e.target) e.target.value = ""; }} />
        <label htmlFor={`taskfile-${col}`} className="pm-filebtn cursor-pointer"><Paperclip className="h-3.5 w-3.5" /> Attach file{files.length ? ` (${files.length}/3)` : " (optional)"}</label>
        {files.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {files.map((f: Any, k: number) => (
              <span key={k} className="pm-filechip"><span className="max-w-36 truncate">{f.name}</span><button type="button" aria-label="Remove file" onClick={() => setFiles((prev) => prev.filter((_: Any, j: number) => j !== k))}><X className="h-3 w-3" /></button></span>
            ))}
          </div>
        )}
      </div>
      <div className="mt-2.5 flex gap-2">
        <Button type="submit" className="pm-btn-orange h-8 flex-1" disabled={busy}>Add task</Button>
        <Button type="button" variant="ghost" className="h-8 flex-1" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function EditCard({ card, onSave, onDelete }: { card: Any; onSave: (title: string, notes: string, due: string) => Promise<Any | null>; onDelete: () => Promise<Any | null> }) {
  const [title, setTitle] = useState(card.title ?? "");
  const _sp = splitAssign(card.notes);
  const [notes, setNotes] = useState(_sp.rest);
  const [assign, setAssign] = useState(_sp.who);
  const [due, setDue] = useState(String(card.due_date ?? "").slice(0, 10));
  const [confirm, setConfirm] = useState(false);
  return (
    <div>
      <DialogHeader><DialogTitle>Edit task</DialogTitle></DialogHeader>
      <div className="mt-4 space-y-3">
        <div className="space-y-1.5"><Label>Title</Label><Input value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="space-y-1.5"><Label>Details</Label><Textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>Assign to</Label>
            <select value={assign} onChange={(e) => setAssign(e.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
              <option value="">Unassigned</option>
              <option value="Sara">Sara</option>
              <option value="Natalie">Natalie</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label>Deadline</Label>
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="h-9" />
          </div>
        </div>
      </div>
      <div className="mt-5 flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10" onClick={async () => { if (!confirm) { setConfirm(true); setTimeout(() => setConfirm(false), 2600); return; } await onDelete(); }}>{confirm ? "Really delete?" : "Delete"}</Button>
        <Button type="button" className="pm-btn" onClick={async () => { if (!title.trim()) { toast.error("Title can't be empty."); return; } await onSave(title.trim(), withAssign(assign, notes.trim()), due); }}>Save changes</Button>
      </div>
    </div>
  );
}

/* ---------------- time ---------------- */

function TimeTab({ entries, running, unbilledMins, rate, viewer, act, cards, invoices: allInvoices, files, client }: Any) {
  const invoices = (allInvoices ?? []).filter((i: Any) => (i.status !== "draft" || viewer === "Jermaine") && (viewer !== "Jermaine" || String(i.number ?? "").startsWith("JS-")));
  const [viewInv, setViewInv] = useState<Any | null>(null);
  const [showPaid, setShowPaid] = useState(false);
  const draftInv = invoices.filter((i: Any) => i.status === "draft");
  const unpaidInv = invoices.filter((i: Any) => i.status !== "draft" && effectiveStatus(i) !== "paid");
  const paidInv = invoices.filter((i: Any) => effectiveStatus(i) === "paid");
  const dueTotal = unpaidInv.reduce((t: number, i: Any) => t + invoiceTotals(i.items as LineItem[], i.tax_rate).total, 0);
  const isNat = viewer === "Natalie";
  const isJerm = viewer === "Jermaine";
  const myEntries: Any[] = isJerm ? entries.filter((e: Any) => String(e.created_by ?? "") === "Jermaine") : entries;
  const doneAll = myEntries.filter((e: Any) => e.ended_at && Number(e.minutes) > 0);
  const unbilled = doneAll.filter((e: Any) => !e.billed);
  const myUnbilledMins = unbilled.reduce((s: number, e: Any) => s + Number(e.minutes), 0);
  const jermRunning = isJerm ? ((running && String(running.created_by ?? "") === "Jermaine") ? running : null) : running;
  const prefsC = ((client as Any)?.portal_prefs ?? {}) as Any;
  const jermRate = Number(prefsC.jerm_rate ?? 0);
  const jermCases = jermCaseOpts(prefsC);
  const caseNamesAll: Record<string, string> = caseNameMap(prefsC);
  const timeCaseMap: Record<string, string> = (prefsC.time_cases && typeof prefsC.time_cases === "object") ? prefsC.time_cases : {};
  const rateForEntry = (e: Any) => {
    if (isJerm) return jermRate;
    const periods: Any[] = Array.isArray(prefsC.rate_periods) ? prefsC.rate_periods : [];
    const day = String(e.started_at ?? e.created_at).slice(0, 10);
    let r = 17;
    for (const p of periods) { const from = String(p?.from ?? ""); if (from && from <= day) r = Number(p.rate) || r; }
    return r;
  };
  const timeAmtMap: Record<string, number> = (prefsC.time_amounts && typeof prefsC.time_amounts === "object") ? prefsC.time_amounts : {};
  const amountFor = (e: Any) => {
    const ov = Number(timeAmtMap[String(e.id)]);
    if (Number.isFinite(ov) && ov > 0) return ov;
    if (isJerm) return 0;
    return (Number(e.minutes) / 60) * rateForEntry(e);
  };
  const unbilledTotal = unbilled.reduce((s: number, e: Any) => s + amountFor(e), 0);
  const invExtra = (inv: Any) => {
    if (!inv || !String(inv.number ?? "").startsWith("JS-")) return undefined;
    const ids = new Set<string>();
    for (const e of (entries as Any[])) {
      if (String(e.invoice_id ?? "") === String(inv.id ?? "")) { const cid = timeCaseMap[String(e.id)]; if (cid) ids.add(cid); }
    }
    const names = [...ids].map((c) => caseNamesAll[c]).filter(Boolean);
    return names.length ? { family: names.join(", ") } : undefined;
  };
  const thisWeekKey = londonDay(new Date().toISOString());
  const [tsFrom, setTsFrom] = useState(() => weekStart(thisWeekKey));
  const [tsTo, setTsTo] = useState(() => { const d = new Date(weekStart(thisWeekKey) + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); });
  const [tsOpen, setTsOpen] = useState(false);
  const tsRows = (isJerm ? doneAll : [])
    .filter((e: Any) => { const k = londonDay(String(e.started_at ?? e.created_at)); return k >= tsFrom && k <= tsTo; })
    .sort((a: Any, b: Any) => String(a.started_at ?? a.created_at).localeCompare(String(b.started_at ?? b.created_at)))
    .map((e: Any) => ({ date: londonDay(String(e.started_at ?? e.created_at)), caseTitle: caseNamesAll[timeCaseMap[String(e.id)] ?? ""] ?? "", task: String(e.note ?? ""), minutes: Number(e.minutes) }));
  const rateLabel = () => {
    if (isJerm) {
      const missing = unbilled.filter((e: Any) => !(amountFor(e) > 0)).length;
      return missing > 0
        ? <span>{missing === 1 ? "1 entry has" : `${missing} entries have`} no £ amount yet · tap Edit to add it</span>
        : <span>Your invoice uses the £ amount on each entry</span>;
    }
    const rates = [...new Set(unbilled.map((e: Any) => rateForEntry(e)))].sort((a: number, b: number) => a - b);
    if (rates.length === 1) return <span>£{rates[0]} per hour</span>;
    return <span>{rates.map((r: number, i: number) => (i ? " · " : "") + `£${r}/hr`).join("")} (mixed rates)</span>;
  };
  const jermMiles: Any[] = isJerm ? ((Array.isArray(prefsC.mileage) ? prefsC.mileage : []).filter((m: Any) => String(m?.driver ?? "") === "Jermaine")) : [];
  const byCaseRows = (() => {
    const map = new Map<string, { mins: number; miles: number; amt: number }>();
    for (const e of doneAll) { const id = timeCaseMap[String(e.id)]; if (!id) continue; const g = map.get(id) ?? { mins: 0, miles: 0, amt: 0 }; g.mins += Number(e.minutes); g.amt += amountFor(e); map.set(id, g); }
    for (const x of jermMiles) { const id = String(x?.caseId ?? ""); if (!id) continue; const g = map.get(id) ?? { mins: 0, miles: 0, amt: 0 }; g.miles += Number(x.miles || 0); map.set(id, g); }
    return [...map.entries()].map(([id, v]) => ({ id, title: caseNamesAll[id] ?? "Case", mins: v.mins, miles: v.miles, amt: v.amt })).sort((a, b) => (b.mins + b.miles) - (a.mins + a.miles));
  })();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!jermRunning) return;
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [jermRunning?.id]);

  const todayKey = londonDay(new Date().toISOString());
  const groups = useMemo(() => {
    const map = new Map<string, Any[]>();
    for (const e of (isJerm ? myEntries : entries).filter((x: Any) => x.ended_at)) {
      const day = londonDay(e.started_at ?? e.created_at);
      (map.get(day) ?? map.set(day, []).get(day)!).push(e);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [entries]);
  const cardTitle = (id: string) => cards.find((c: Any) => c.id === id)?.title;
  const dayLabel = (key: string) => new Date(key + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" });

  const secs = jermRunning ? Math.max(0, Math.floor((Date.now() - Date.parse(jermRunning.started_at)) / 1000)) : 0;
  const frac = jermRunning ? (secs % 480) / 480 : 0;

  return (
    <div className="space-y-5">
      {(isNat || isJerm) && <div className="pm-card p-6 md:p-7">
        <div className="flex flex-col gap-6 md:flex-row md:items-center">
          <div className="flex items-center gap-5">
            <Ring frac={jermRunning ? (secs % 480) / 480 : 0}>
              <span className="timer-num text-base font-semibold tracking-tight">{jermRunning ? hms(Date.now() - Date.parse(jermRunning.started_at)) : "00:00:00"}</span>
            </Ring>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.28em] text-[#d97406]">Time tracking</p>
              <p className="mt-1 text-sm text-[#5e5e5e]">{jermRunning ? (jermRunning.note ? `Tracking · ${jermRunning.note}` : "Tracking · no note added") : isNat ? "Ready when you are" : isJerm ? "Ready when you are" : "Natalie's live work timer"}</p>
              {jermRunning && <p className="timer-num mt-1 text-3xl font-semibold tracking-tight md:text-4xl">{hms(Date.now() - Date.parse(jermRunning.started_at))}</p>}
            </div>
          </div>
          {(isNat || isJerm) && (
            <div className="md:ml-auto">
              {jermRunning ? (
                <Button className="pm-btn h-11 px-7" disabled={busy} onClick={async () => { setBusy(true); await act({ type: "timeStop", id: jermRunning.id }, "Timer stopped · hours logged"); setBusy(false); }}>
                  <Square className="h-4 w-4" /> Stop timer
                </Button>
              ) : (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input placeholder="What are you working on? (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="h-11 w-full rounded-full sm:w-64" />
                  <Button className="pm-btn-orange h-11 px-6" disabled={busy} onClick={async () => { setBusy(true); await act({ type: "timeStart", note: note.trim(), actor: viewer }, "Timer started"); setBusy(false); setNote(""); }}>
                    <Play className="h-4 w-4" /> Start
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>}

      {(isNat || isJerm) && <div className="pm-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Unbilled work</h2>
            <p className="mt-0.5 text-xs text-[#5e5e5e]">{rateLabel()}</p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-semibold tracking-tight">{money(unbilledTotal)}</p>
            <p className="text-xs text-[#5e5e5e]">{fmtMins(myUnbilledMins)}</p>
          </div>
        </div>
        {(isNat || isJerm) && myUnbilledMins > 0 && (
          <div className="mt-4 border-t border-[#f0f1f3] pt-4">
            <Button className="pm-btn-orange h-10" disabled={busy} onClick={async () => {
              setBusy(true);
              const r = await act({ type: "timeInvoice", actor: viewer, dueDays: isJerm ? 28 : undefined });
              setBusy(false);
              if (r?.number) toast.success(isJerm ? `Invoice ${r.number} created · open it in the list below to download` : `Invoice ${r.number} created as a draft · review & send it in your studio`);
            }}><FileText className="h-4 w-4" /> Create invoice · {fmtMins(myUnbilledMins)} · {money(unbilledTotal)}</Button>
            <p className="mt-2 text-xs text-[#5e5e5e]">Creates a draft invoice (one line per day) in your studio · nothing is sent to Sara until you mark it sent.</p>
          </div>
        )}
        {(isNat || isJerm) && myUnbilledMins === 0 && <p className="mt-3 text-sm text-[#5e5e5e]">All logged hours have been invoiced.</p>}
      </div>}

      {(isNat || isJerm) && <ManualLog act={act} cards={isJerm ? cards.filter((c: Any) => splitAssign(c.notes).who === "Jermaine") : cards} todayKey={todayKey} actor={viewer} jerm={isJerm} cases={jermCases} rate={jermRate} />}

      {(isNat || isJerm) && <div className="pm-card p-5">
        <h2 className="text-lg font-semibold">Work log</h2>
        {groups.length === 0 ? <p className="mt-3 text-sm text-[#5e5e5e]">No hours logged yet.</p> : isJerm ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-[#5e5e5e]">
                <tr>
                  <th className="pb-2 pr-3">Case</th>
                  <th className="pb-2 pr-3">Time spent</th>
                  <th className="pb-2 pr-3 text-right">£ amount</th>
                  <th className="pb-2 pl-3">Note</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody>
                {groups.map(([day, list]) => (
                  <Fragment key={day}>
                    <tr className="border-t border-[#f0f1f3]">
                      <td colSpan={5} className="pb-1 pt-3 text-xs font-semibold text-[#5e5e5e]">{day === todayKey ? "Today" : dayLabel(day)} · {fmtMins(list.reduce((s: number, e: Any) => s + Number(e.minutes), 0))}</td>
                    </tr>
                    {list.sort((a: Any, b: Any) => String(b.started_at ?? b.created_at).localeCompare(String(a.started_at ?? a.created_at))).map((e: Any) => (
                      <JermEntryRow key={e.id} e={e} cases={jermCases} caseId={timeCaseMap[String(e.id)] ?? ""} caseTitle={caseNamesAll[timeCaseMap[String(e.id)] ?? ""] ?? ""} rate={jermRate} amountOverride={Number(timeAmtMap[String(e.id)] ?? 0)} act={act} />
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            {groups.map(([day, list]) => (
              <div key={day}>
                <div className="flex items-center justify-between border-b border-[#f0f1f3] pb-2">
                  <p className="text-sm font-semibold">{day === todayKey ? "Today" : dayLabel(day)}</p>
                  <span className="pm-chip">{fmtMins(list.reduce((s: number, e: Any) => s + Number(e.minutes), 0))}</span>
                </div>
                <ul className="mt-2.5 space-y-2">
                  {list.sort((a: Any, b: Any) => String(b.started_at ?? b.created_at).localeCompare(String(a.started_at ?? a.created_at))).map((e: Any) => (
                    <EntryRow key={e.id} e={e} cardTitle={cardTitle(e.card_id)} isNat={isNat} act={act} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>}

      {isJerm && (
        <div className="pm-card p-5">
          <h2 className="text-lg font-semibold">Timesheet</h2>
          <p className="mt-0.5 text-xs text-[#5e5e5e]">Pick a period · it lists your entries with their case, ready to send.</p>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="space-y-1.5"><Label>From</Label><Input type="date" value={tsFrom} onChange={(e) => setTsFrom(e.target.value)} /></div>
            <div className="space-y-1.5"><Label>To</Label><Input type="date" value={tsTo} onChange={(e) => setTsTo(e.target.value)} /></div>
            <Button type="button" className="pm-btn" onClick={() => setTsOpen(true)}><FileText className="h-4 w-4" /> View timesheet</Button>
          </div>
        </div>
      )}

      <Dialog open={tsOpen} onOpenChange={setTsOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Timesheet · {fmtDate(tsFrom)} to {fmtDate(tsTo)}</DialogTitle></DialogHeader>
          <div className="mt-3 max-h-[65vh] overflow-y-auto">
            <div className="pm-inv-sheet"><AasTimesheet rows={tsRows} from={tsFrom} to={tsTo} by="Jermaine Smith" /></div>
          </div>
          <div className="no-print mt-4 flex justify-end gap-2">
            <Button type="button" variant="outline" className="pm-btn" onClick={() => setTsOpen(false)}>Close</Button>
            <Button type="button" className="pm-btn-orange" onClick={async () => {
              try { await downloadInvoicePdf(document.querySelector(".pm-inv-sheet") as HTMLElement, `Timesheet ${tsFrom} to ${tsTo}.pdf`); toast.success("PDF downloaded"); }
              catch (err: Any) { toast.error(err?.message ?? "Couldn't build the PDF · try again."); }
            }}><FileDown className="h-4 w-4" /> Download PDF</Button>
          </div>
        </DialogContent>
      </Dialog>

      {isJerm && byCaseRows.length > 0 && (
        <div className="pm-card p-5">
          <h2 className="text-lg font-semibold">By case</h2>
          <p className="mt-0.5 text-xs text-[#5e5e5e]">Your time and mileage from the mileage page, grouped by case</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-[#5e5e5e]">
                <tr>
                  <th className="pb-2 pr-3">Case</th>
                  <th className="pb-2 pr-3">Time spent</th>
                  <th className="pb-2 pr-3 text-right">£ amount</th>
                  <th className="pb-2 pl-3 text-right">Mileage</th>
                </tr>
              </thead>
              <tbody>
                {byCaseRows.map((r) => (
                  <tr key={r.id} className="border-t border-[#f0f1f3]">
                    <td className="py-2.5 pr-3 font-medium">{r.title}</td>
                    <td className="whitespace-nowrap py-2.5 pr-3">{fmtMins(r.mins)}</td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-right font-medium">{r.amt > 0 ? money(r.amt) : "—"}</td>
                    <td className="whitespace-nowrap py-2.5 pl-3 text-right">{r.miles ? `${r.miles} mi · ${money(Math.min(r.miles, MILEAGE_CAP) * MILEAGE_RATE)}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="pm-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Invoices</h2>
          {!isNat && invoices.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <span className="pm-chip orange">{unpaidInv.length} unpaid invoice{unpaidInv.length === 1 ? "" : "s"}</span>
              <span className="pm-chip navy">{money(dueTotal)} due</span>
            </div>
          )}
        </div>
        {invoices.length === 0 ? <p className="mt-3 text-sm text-[#5e5e5e]">Invoices raised for this work will appear here.</p> : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-[#5e5e5e]"><tr><th className="pb-2">Invoice</th><th className="pb-2">Issued</th><th className="pb-2">Due</th><th className="pb-2">Status</th><th className="pb-2 text-right">Total</th><th className="pb-2 text-right">PDF</th></tr></thead>
              <tbody>
                {(isNat ? invoices : (showPaid ? [...draftInv, ...unpaidInv, ...paidInv] : [...draftInv, ...unpaidInv])).map((i: Any) => (
                  <tr key={i.id} className="border-t border-[#f0f1f3]">
                    <td className="py-2.5 font-medium">{i.number}</td>
                    <td className="py-2.5 text-[#5e5e5e]">{fmtDate(i.issue_date)}</td>
                    <td className="py-2.5 text-[#5e5e5e]">{fmtDate(i.due_date)}</td>
                    <td className="py-2.5"><StatusBadge status={effectiveStatus(i)} /></td>
                    <td className="py-2.5 text-right">{money(invoiceTotals(i.items as LineItem[], i.tax_rate).total)}</td>
                    <td className="py-2.5 text-right"><button type="button" className="pm-filebtn navy" onClick={() => setViewInv(i)}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isNat && paidInv.length > 0 && (
          <button type="button" onClick={() => setShowPaid((o: boolean) => !o)} className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--pm-line)] px-3.5 py-1.5 text-xs font-semibold text-[#5e5e5e] hover:border-[var(--pm-orange)]">
            {showPaid ? "Hide paid invoices" : `Show paid invoices (${paidInv.length})`}
          </button>
        )}
      </div>

      {!isJerm && files.filter((f: Any) => f.kind === "invoice").length > 0 && (
        <div className="pm-card p-5">
          <h2 className="text-lg font-semibold">Invoices &amp; documents from Natalie</h2>
          <p className="mt-1 text-xs text-[#5e5e5e]">Open to view in your browser · or download the PDF.</p>
          <ul className="mt-3 space-y-2">
            {files.filter((f: Any) => f.kind === "invoice").map((f: Any) => (
              <li key={f.id} className="pm-row flex flex-wrap items-center gap-3 px-3 py-2.5">
                <FileText className="h-4 w-4 flex-none text-[#d97406]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{f.title || f.file_name}</p>
                  <p className="text-xs text-[#5e5e5e]">Shared {fmtDate(f.created_at)} · by Natalie</p>
                </div>
                <button type="button" className="pm-filebtn navy" style={{ textDecoration: "none" }} onClick={async () => { const r = await act({ type: "fileGet", id: f.id }); if (r?.href) openFileHref(r.href); }}>View</button>
                <button type="button" className="pm-filebtn" style={{ textDecoration: "none" }} onClick={async () => { const r = await act({ type: "fileGet", id: f.id }); if (r?.href) openFileHref(r.href, f.file_name || "invoice.pdf"); }}>Download</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Dialog open={!!viewInv} onOpenChange={(o: boolean) => { if (!o) setViewInv(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Invoice {viewInv?.number}</DialogTitle></DialogHeader>
          <div className="mt-3 max-h-[65vh] overflow-y-auto">
            <InvoiceSheet inv={viewInv} client={client} extra={invExtra(viewInv)} />
          </div>
          <div className="no-print mt-4 flex justify-end gap-2">
            <Button type="button" variant="outline" className="pm-btn" onClick={() => setViewInv(null)}>Close</Button>
            <Button type="button" className="pm-btn-orange" onClick={async () => {
              try { await downloadInvoicePdf(document.querySelector(".pm-inv-sheet") as HTMLElement, `Invoice ${viewInv?.number || ""}.pdf`); toast.success("PDF downloaded"); }
              catch (err: Any) { toast.error(err?.message ?? "Couldn't build the PDF · try again."); }
            }}><FileDown className="h-4 w-4" /> Download PDF</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EntryRow({ e, cardTitle, isNat, act }: Any) {
  const [open, setOpen] = useState(false);
  const [mins, setMins] = useState(String(Math.round(Number(e.minutes))));
  const [note, setNote] = useState(e.note ?? "");
  const [confirm, setConfirm] = useState(false);
  const billedChip = e.billed ? <span className="pm-chip line">Invoiced</span> : null;
  return (
    <li className="pm-row flex items-center gap-3 px-3 py-2.5">
      <span className="pm-dot" style={{ background: e.billed ? "#c6cbd1" : "#f59a2b" }} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{e.note || cardTitle || "Support work"}</p>
        {cardTitle && e.note ? <p className="truncate text-xs text-[#5e5e5e]">{cardTitle}</p> : null}
      </div>
      {billedChip}
      <span className="flex-none text-sm font-medium">{fmtMins(e.minutes)}</span>
      {isNat && (
        <span className="flex flex-none items-center gap-1">
          <IconBtn label="Edit entry" onClick={() => setOpen(true)}><Pencil className="h-3.5 w-3.5" /></IconBtn>
          <IconBtn label="Delete entry" danger={confirm} onClick={() => {
            if (confirm) { act({ type: "timeDelete", id: e.id }, "Entry removed"); setConfirm(false); }
            else { setConfirm(true); setTimeout(() => setConfirm(false), 2600); }
          }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
        </span>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit time entry</DialogTitle></DialogHeader>
          <div className="mt-4 space-y-3">
            <div className="space-y-1.5"><Label>Minutes</Label><Input type="number" min="1" value={mins} onChange={(e) => setMins(e.target.value)} /></div>
            <div className="space-y-1.5"><Label>Note</Label><Input value={note} onChange={(e) => setNote(e.target.value)} /></div>
          </div>
          <Button type="button" className="pm-btn mt-5 w-full" onClick={async () => {
            const m = Math.round(Number(mins));
            if (!m || m <= 0) { toast.error("Enter the minutes worked."); return; }
            const r = await act({ type: "timeUpdate", id: e.id, minutes: m, note: note.trim() }, "Entry updated");
            if (r) setOpen(false);
          }}>Save entry</Button>
        </DialogContent>
      </Dialog>
    </li>
  );
}

function JermEntryRow({ e, cases, caseId, caseTitle, rate, amountOverride, act }: Any) {
  const [open, setOpen] = useState(false);
  const [eh, setEh] = useState(String(Math.floor(Number(e.minutes) / 60)));
  const [em, setEm] = useState(String(Number(e.minutes) % 60));
  const [note, setNote] = useState(e.note ?? "");
  const [cid, setCid] = useState(caseId ?? "");
  const [eAmt, setEAmt] = useState(Number(amountOverride) > 0 ? String(amountOverride) : "");
  const [confirm, setConfirm] = useState(false);
  const opts: Any[] = Array.isArray(cases) ? cases : [];
  const autoAmount = rate > 0 ? (Number(e.minutes) / 60) * Number(rate) : 0;
  const amount = Number(amountOverride) > 0 ? Number(amountOverride) : autoAmount;
  const liveMins = (Number(eh) || 0) * 60 + (Number(em) || 0);
  const liveAuto = rate > 0 ? (liveMins / 60) * Number(rate) : 0;
  return (
    <tr className="border-t border-[#f0f1f3] align-top">
      <td className="py-2.5 pr-3 font-medium">{caseTitle || <span className="text-[#9aa0a6]">General</span>}</td>
      <td className="whitespace-nowrap py-2.5 pr-3">{fmtMins(e.minutes)}</td>
      <td className="whitespace-nowrap py-2.5 pr-3 text-right font-medium">{amount > 0 ? money(amount) : "—"}</td>
      <td className="py-2.5 pl-3 text-[#5e5e5e]">{e.note || "—"}</td>
      <td className="whitespace-nowrap py-2.5 pl-2 text-right">
        <span className="inline-flex items-center gap-1">
          {e.billed ? <span className="pm-chip line">Invoiced</span> : null}
          <IconBtn label="Edit entry" onClick={() => { setEh(String(Math.floor(Number(e.minutes) / 60))); setEm(String(Number(e.minutes) % 60)); setNote(e.note ?? ""); setCid(caseId ?? ""); setEAmt(Number(amountOverride) > 0 ? String(amountOverride) : ""); setOpen(true); }}><Pencil className="h-3.5 w-3.5" /></IconBtn>
          <IconBtn label="Delete entry" danger={confirm} onClick={() => {
            if (confirm) { act({ type: "timeDelete", id: e.id }, "Entry removed"); setConfirm(false); }
            else { setConfirm(true); setTimeout(() => setConfirm(false), 2600); }
          }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
        </span>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-sm">
            <DialogHeader><DialogTitle>Edit time entry</DialogTitle></DialogHeader>
            <div className="mt-4 space-y-3">
              <div className="space-y-1.5"><Label>Case</Label>
                <select value={cid} onChange={(ev) => setCid(ev.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
                  <option value="">No case</option>
                  {opts.map((c: Any) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>Hours</Label><Input type="number" min="0" max="23" value={eh} onChange={(ev) => setEh(ev.target.value)} /></div>
                <div className="space-y-1.5"><Label>Minutes</Label><Input type="number" min="0" max="59" value={em} onChange={(ev) => setEm(ev.target.value)} /></div>
              </div>
              <div className="space-y-1.5"><Label>Note</Label><Input value={note} onChange={(ev) => setNote(ev.target.value)} /></div>
              <div className="space-y-1.5">
                <Label>£ amount</Label>
                <Input type="number" min="0" step="0.01" placeholder={liveAuto > 0 ? liveAuto.toFixed(2) : "0.00"} value={eAmt} onChange={(ev) => setEAmt(ev.target.value)} />
                <p className="text-[11px] text-[#5e5e5e]">The amount for this work · this is what your invoice will show.{rate > 0 ? ` Leave blank to use £${rate}/hr (${money(liveAuto)}).` : ""}</p>
              </div>
            </div>
            <Button type="button" className="pm-btn mt-5 w-full" onClick={async () => {
              if (!liveMins || liveMins <= 0) { toast.error("Enter how long you worked."); return; }
              const r = await act({ type: "timeUpdate", id: e.id, minutes: liveMins, note: note.trim(), caseId: cid || "", amount: eAmt.trim() === "" ? null : Number(eAmt) }, "Entry updated");
              if (r) setOpen(false);
            }}>Save entry</Button>
          </DialogContent>
        </Dialog>
      </td>
    </tr>
  );
}

function ManualLog({ act, cards, todayKey, actor, jerm, cases, rate }: Any) {
  const [date, setDate] = useState(todayKey);
  const [h, setH] = useState("");
  const [m, setM] = useState("");
  const [note, setNote] = useState("");
  const [cardId, setCardId] = useState("");
  const [caseId, setCaseId] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const total = (Number(h) || 0) * 60 + (Number(m) || 0);
  const open = cards.filter((c: Any) => c.status !== "done").slice(0, 50);
  const opts: Any[] = Array.isArray(cases) ? cases : [];
  const amount = rate > 0 ? (total / 60) * Number(rate) : 0;
  return (
    <form className="pm-card p-5" onSubmit={async (e) => {
      e.preventDefault();
      if (!total) { toast.error("Enter how long you worked."); return; }
      setBusy(true);
      const r = await act({ type: "timeAdd", date, minutes: total, note: note.trim(), cardId: jerm ? undefined : (cardId || undefined), caseId: jerm ? (caseId || undefined) : undefined, amount: jerm && amt.trim() !== "" ? Number(amt) : undefined, actor }, "Time logged");
      setBusy(false);
      if (r) { setH(""); setM(""); setNote(""); setCardId(""); setAmt(""); }
    }}>
      <h2 className="text-lg font-semibold">Log time manually</h2>
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="space-y-1.5"><Label>Date</Label><Input type="date" value={date} max={todayKey} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="space-y-1.5"><Label>Hours</Label><Input type="number" min="0" max="23" placeholder="0" value={h} onChange={(e) => setH(e.target.value)} /></div>
        <div className="space-y-1.5"><Label>Minutes</Label><Input type="number" min="0" max="59" placeholder="0" value={m} onChange={(e) => setM(e.target.value)} /></div>
        <div className="col-span-2 space-y-1.5">
          <Label>{jerm ? "Note (optional)" : "What was it for? (optional)"}</Label>
          <Input placeholder={jerm ? "e.g. Home visit and write-up" : "e.g. Blog graphics, inbox tidy-up"} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {jerm ? (
          <div className="min-w-52 flex-1 space-y-1.5"><Label>Case</Label>
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
              <option value="">{opts.length ? "No case" : "No cases assigned yet"}</option>
              {opts.map((c: Any) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
        ) : (
          <div className="min-w-52 flex-1 space-y-1.5"><Label>Link to a board task (optional)</Label>
            <select value={cardId} onChange={(e) => setCardId(e.target.value)} className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
              <option value="">No linked task</option>
              {open.map((c: Any) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
        )}
        {jerm && (
          <div className="space-y-1.5"><Label>£ amount</Label>
            <Input type="number" min="0" step="0.01" placeholder={amount > 0 ? amount.toFixed(2) : "Auto"} value={amt} onChange={(e) => setAmt(e.target.value)} className="h-9 w-28" />
          </div>
        )}
        <Button type="submit" className="pm-btn-orange h-9" disabled={busy}>Add entry</Button>
      </div>
      {jerm && <p className="mt-2 text-[11px] text-[#5e5e5e]">Add the £ amount for this work — it&apos;s what your invoice will show. You can change it later with Edit.</p>}
    </form>
  );
}

export function InvoiceSheet({ inv, client, extra }: Any) {
  if (!inv) return null;
  const accName = client?.company || client?.name || "Advanced Assessment & Solutions";
  const email = client?.email || "";
  return (
    <div className="pm-inv-sheet">
      <InvoiceDocument inv={{ ...inv, clientName: accName, clientCompany: client?.name ?? null, clientEmail: email }} jermBank={((client as Any)?.portal_prefs?.jerm_bank ?? null)} extra={extra} />
    </div>
  );
}

/* ---------------- tasks tab ---------------- */

export function fmtDue(d: string) {
  try {
    return new Date(String(d).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
  } catch { return String(d); }
}

function dueState(d: string) {
  const key = String(d).slice(0, 10);
  const today = londonDay(new Date().toISOString());
  if (key < today) return "over";
  const soon = new Date();
  soon.setDate(soon.getDate() + 3);
  if (key <= londonDay(soon.toISOString())) return "soon";
  return "";
}

const PMT_STYLES = `
.pmt-form { border-radius: 1rem; background: #fff; border: 1px solid #e6e8ea; padding: 1.25rem; box-shadow: 0 1px 2px rgba(13,28,52,.05); }
.pmt-row { border-radius: 1rem; background: #fff; border: 1px solid #e6e8ea; padding: 1rem 1.1rem; }
.pmt-row.done { opacity: .7; }
.pmt-detail { margin-top: .5rem; font-size: .82rem; line-height: 1.55; color: #4b5563; white-space: pre-wrap; overflow-wrap: anywhere; }
.pmt-meta { margin-top: .5rem; font-size: .68rem; color: #9aa0a6; }
.pmt-due { display: inline-flex; align-items: center; gap: .3rem; border-radius: 999px; background: rgba(13,28,52,.07); color: #0d1c34; font-size: .68rem; font-weight: 700; padding: .2rem .55rem; }
.pmt-due.soon { background: rgba(245,154,43,.16); color: #a35803; }
.pmt-due.over { background: rgba(192,57,43,.12); color: #c0392b; }
.pmt-empty { border-radius: 1rem; border: 1px dashed #d5dade; padding: 1.5rem 1rem; text-align: center; font-size: .78rem; color: #5e5e5e; }
`;

const WEEKLY_DEFAULTS: { id: string; title: string; note?: string; assignee?: string }[] = [
  { id: "flyers", title: "Email Flyers to Solicitors", note: "Send the current flyer out to the solicitor contact list" },
  { id: "linkedin", title: "LinkedIn Post Planning", note: "Plan next week's LinkedIn posts" },
  { id: "social", title: "Social Media Content Planning", note: "Plan the weekly social media content" },
];

const WEEK_STYLES = `
.wk-hero { border-radius: 1.25rem; background: linear-gradient(135deg,#0c1c33 0%,#142d4a 55%,#1d3f63 100%); color:#fff; padding:1.4rem 1.5rem; }
.pm .wk-hero h2 { color:#fff; }
.pm .wk-hero p { color: rgba(255,255,255,.78); }
.wk-bar { margin-top:.9rem; height:.5rem; border-radius:999px; background:rgba(255,255,255,.18); overflow:hidden; }
.wk-bar > span { display:block; height:100%; border-radius:999px; background:linear-gradient(90deg,#f59a2b,#ffc46b); transition:width .3s ease; }
.wk-chip { display:inline-flex; align-items:center; gap:.35rem; border-radius:999px; background:rgba(255,255,255,.24); border:1px solid rgba(255,255,255,.4); color:#fff; font-size:.7rem; font-weight:700; padding:.28rem .62rem; }
.wk-row { display:flex; align-items:center; gap:.85rem; border-radius:1rem; background:#fff; border:1px solid #e6e8ea; padding:.9rem 1rem; transition:border-color .15s ease, box-shadow .15s ease; }
.wk-row:hover { border-color:#cfd6dd; box-shadow:0 1px 3px rgba(13,28,52,.07); }
.wk-row.on { background:#f3faf5; border-color:#bfe3cb; }
.wk-tick { display:flex; height:1.6rem; width:1.6rem; flex:none; align-items:center; justify-content:center; border-radius:999px; border:2px solid #cfd6dd; background:#fff; color:#fff; transition:background .15s ease, border-color .15s ease, transform .1s ease; touch-action:manipulation; cursor:pointer; }
.wk-tick:active { transform:scale(.88); }
.wk-row.on .wk-tick { border-color:#2e9e5b; background:#2e9e5b; }
.wk-title { font-size:.9rem; font-weight:600; color:#0d1c34; }
.wk-row.on .wk-title { color:#4b5563; text-decoration:line-through; }
.wk-meta { margin-top:.15rem; font-size:.72rem; color:#8d949c; }
.wk-del { flex:none; display:flex; height:1.75rem; width:1.75rem; align-items:center; justify-content:center; border-radius:999px; color:#9aa0a6; }
.wk-del:hover { background:#fdecea; color:#c0392b; }
.wk-hist { display:flex; flex-wrap:wrap; gap:.4rem; }
.wk-histchip { border-radius:999px; background:#f1f3f5; color:#4b5563; font-size:.7rem; font-weight:600; padding:.28rem .62rem; }
`;

export function WeeklyTasksTab({ p, viewer, act }: { p: Any; viewer: string; act: Act }) {
  const saved = ((p.client?.portal_prefs?.weekly ?? {}) as Any);
  const items: Any[] = Array.isArray(saved.items) && saved.items.length > 0 ? saved.items : WEEKLY_DEFAULTS;
  const done: Any = saved.done && typeof saved.done === "object" ? saved.done : {};
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const dayLabel = (key: string) => new Date(key + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/London" });
  const today = londonDay(new Date().toISOString());
  const week = weekStart(today);
  const weekDone: Any = done[week] && typeof done[week] === "object" ? done[week] : {};
  const count = items.filter((i: Any) => weekDone[i.id]).length;
  const pct = items.length ? Math.round((count / items.length) * 100) : 0;
  const weekEndKey = (() => { const d = new Date(week + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); })();
  const history = Object.keys(done).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && k !== week).sort().reverse().slice(0, 6);

  const submit = async (e: Any) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    const r = await act({ type: "weeklyAdd", title: title.trim(), assignee, actor: viewer }, "Weekly task added");
    setBusy(false);
    if (r) { setTitle(""); setAssignee(""); }
  };

  return (
    <div className="space-y-4">
      <style>{WEEK_STYLES}</style>

      <div className="wk-hero">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Repeat className="h-4 w-4" /> Weekly tasks
            </h2>
            <p className="mt-1 text-xs">Recurring jobs · week of {dayLabel(week)} – {dayLabel(weekEndKey)} · ticks reset every Monday</p>
          </div>
          <span className="wk-chip"><Check className="h-3 w-3" /> {count} of {items.length} done</span>
        </div>
        <div className="wk-bar"><span style={{ width: `${pct}%` }} /></div>
        <p className="mt-2 text-[11px]">{count === items.length && items.length > 0 ? "All done for this week · nice work 🎉" : "Shared list — either of you can tick something off or add a new one."}</p>
      </div>

      <div className="pm-card p-5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: "#0d1c34" }} /> This week</h3>
          <span className="pm-chip">{items.length}</span>
        </div>
        {items.length === 0 ? <p className="pmt-empty mt-3">No weekly tasks yet · add the first one below.</p> : (
          <div className="mt-3 space-y-2">
            {items.map((i: Any) => {
              const rec = weekDone[i.id];
              const on = !!rec;
              return (
                <div key={i.id} className={`wk-row${on ? " on" : ""}`}>
                  <button type="button" aria-label={on ? `Mark ${i.title} as not done` : `Mark ${i.title} as done`} onClick={async () => { await act({ type: "weeklyToggle", id: i.id, on: !on, actor: viewer }, on ? "Unticked · back on this week's list" : "Tick · done for this week"); }} className="wk-tick">
                    {on ? <Check className="h-3.5 w-3.5" /> : null}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="wk-title">{i.title}</p>
                    <p className="wk-meta">
                      {on ? `Done${rec?.by ? ` · ${rec.by}` : ""}${rec?.at ? ` · ${dayLabel(londonDay(rec.at))}` : ""}` : (i.note || "Not done yet this week")}
                    </p>
                  </div>
                  {i.assignee ? <span className="pm-chip">{i.assignee}</span> : null}
                  {confirmDel === i.id ? (
                    <span className="flex flex-none items-center gap-1">
                      <button type="button" onClick={async () => { setConfirmDel(null); await act({ type: "weeklyRemove", id: i.id }, "Weekly task removed"); }} className="rounded-full bg-[#fdecea] px-2.5 py-1 text-[11px] font-semibold text-[#c0392b]">Delete</button>
                      <button type="button" onClick={() => setConfirmDel(null)} className="rounded-full px-2 py-1 text-[11px] font-semibold text-[#5e5e5e]">Cancel</button>
                    </span>
                  ) : (
                    <button type="button" aria-label="Remove weekly task" title="Remove weekly task" onClick={() => setConfirmDel(i.id)} className="wk-del"><Trash2 className="h-3.5 w-3.5" /></button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <form className="mt-4 flex flex-col gap-2 border-t border-[#eef0f2] pt-4 sm:flex-row" onSubmit={submit}>
          <Input value={title} onChange={(e: Any) => setTitle(e.target.value)} placeholder="Add another weekly task…" className="h-10" maxLength={120} />
          <select value={assignee} onChange={(e: Any) => setAssignee(e.target.value)} className="h-10 rounded-xl border border-[#d5dade] bg-white px-3 text-sm text-[#0d1c34]">
            <option value="">Anyone</option>
            <option value="Sara">Sara</option>
            <option value="Natalie">Natalie</option>
          </select>
          <Button type="submit" className="pm-btn-orange h-10 px-6" disabled={busy || !title.trim()}>{busy ? "…" : "Add"}</Button>
        </form>
      </div>

      {history.length > 0 && (
        <div className="pm-card p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><Clock className="h-4 w-4 text-[#5e5e5e]" /> Previous weeks</h3>
          <div className="wk-hist mt-3">
            {history.map((k) => {
              const wk = done[k] && typeof done[k] === "object" ? done[k] : {};
              const n = items.filter((i: Any) => wk[i.id]).length;
              return <span key={k} className="wk-histchip">{dayLabel(k)} · {n}/{items.length}</span>;
            })}
          </div>
          <p className="mt-3 text-xs text-[#5e5e5e]">History is kept for the last few weeks so you can see what slipped.</p>
        </div>
      )}
    </div>
  );
}

export function TasksTab({ p, viewer, act }: { p: Any; viewer: string; act: Act }) {
  const cards: Any[] = p.board ?? [];
  const [addOpen, setAddOpen] = useState(false);
  const [startUrgent, setStartUrgent] = useState(false);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [due, setDue] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [files, setFiles] = useState<Any[]>([]);
  const [busy, setBusy] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [assign, setAssign] = useState("");
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [viewAll, setViewAll] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const archivedCards: Any[] = Array.isArray(p.archived) ? p.archived : [];

  const readFile = (f: File) => new Promise<Any>((res) => { const r = new FileReader(); r.onload = () => res({ name: f.name, dataUri: String(r.result) }); r.onerror = () => res(null); r.readAsDataURL(f); });

  useEffect(() => { if (addOpen) setUrgent(startUrgent); }, [addOpen, startUrgent]);

  const notes: Any[] = ((p.client?.portal_prefs?.nat_notes ?? []) as Any[]);
  const open_ = cards.filter((c: Any) => c.status !== "done");
  const urg = open_.filter((c: Any) => c.important);
  const assigned = open_.filter((c: Any) => splitAssign(c.notes).who === "Natalie");
  const assignedDoing = assigned.filter((c: Any) => c.status === "doing");
  const assignedNew = assigned.filter((c: Any) => c.status !== "doing");
  const doneList = cards.filter((c: Any) => c.status === "done").sort((a: Any, b: Any) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const sortDue = (list: Any[]) => [...list].sort((a: Any, b: Any) => ((b.important ? 1 : 0) - (a.important ? 1 : 0)) || String(a.due_date ?? "9999-99-99").localeCompare(String(b.due_date ?? "9999-99-99")) || Number(a.position) - Number(b.position));

  const submit = async (e: Any) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    const total = files.reduce((s2, f) => s2 + (f?.dataUri?.length ?? 0), 0);
    if (total > 6_200_000) { toast.error("Those files are too large altogether · keep attachments under about 4 MB."); return; }
    setBusy(true);
    const read = await Promise.all(files.map(readFile));
    const clean = read.filter(Boolean);
    const r = await act({ type: "cardAdd", title: title.trim(), notes: withAssign(assign, details.trim()), status: "todo", actor: viewer, important: urgent, due_date: due || undefined }, urgent ? "Urgent task added · it's on the board" : "Task added · it's on the board");
    if (r?.id && clean.length) await act({ type: "cardFiles", id: r.id, files: clean, actor: viewer }, "Files attached to task");
    if (r) { setTitle(""); setDetails(""); setDue(""); setUrgent(false); setFiles([]); setAssign(""); setAddOpen(false); }
    setBusy(false);
  };

  const stat = (label: string, value: number | string, tone: string, icon: Any) => (
    <div className="pm-card flex items-center gap-3.5 p-4">
      <span className="flex h-11 w-11 flex-none items-center justify-center rounded-2xl" style={{ background: `${tone}1a`, color: tone }}>{icon}</span>
      <div className="min-w-0">
        <p className="text-2xl font-semibold leading-none tracking-tight text-[#0d1c34]">{value}</p>
        <p className="mt-1.5 truncate text-xs font-medium text-[#5e5e5e]">{label}</p>
      </div>
    </div>
  );

  const tickRow = (c: Any) => (
    <div key={c.id} className="pmt-row">
      <div className="flex items-start gap-2.5">
        <button type="button" aria-label="Tick off · mark completed" onClick={async () => { await act({ type: "cardEdit", id: c.id, status: "done", actor: viewer }, "Ticked off · moved to Completed"); }} className="pm-tickbtn mt-0.5 flex-none"><Check className="h-3.5 w-3.5" /></button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-sm font-semibold leading-snug text-[#0d1c34]">{c.title}</p>
            {c.important ? <span className="pm-urgent-chip"><Flag className="h-3 w-3" /> Urgent</span> : null}
            {splitAssign(c.notes).who ? <span className="pm-chip">{"\u2192"} {splitAssign(c.notes).who}</span> : null}
            {c.due_date ? <span className={`pmt-due ${dueState(c.due_date)}`}><CalendarDays className="h-3 w-3" /> Due {fmtDue(c.due_date)}</span> : null}
          </div>
          {splitAssign(c.notes).rest ? <p className="pmt-detail">{splitAssign(c.notes).rest}</p> : null}
          {Array.isArray(c.files) && c.files.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(c.files as Any[]).map((f: Any, k: number) => (
                <button key={k} type="button" className="pm-filechip" title={`Download ${f.name}`} onClick={async () => { const r = await act({ type: "cardFilesGet", id: c.id }); const m = (r?.files ?? []).find((x: Any) => x?.name === f.name); if (m?.dataUri) openFileHref(m.dataUri, m.name); }}><Paperclip className="h-3 w-3 flex-none" /><span className="max-w-36 truncate">{f.name}</span></button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const doneRow = (c: Any) => (
    <div key={c.id} className="pmt-row done flex items-center gap-2.5">
      <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-[#2e9e5b] text-white"><Check className="h-3.5 w-3.5" /></span>
      <p className="min-w-0 flex-1 truncate text-sm font-medium text-[#5e5e5e] line-through">{c.title}</p>
      <span className="flex-none text-xs text-[#9aa0a6]">{c.updated_at ? relDay(c.updated_at) : ""}</span>
    </div>
  );

  const panel = (label: string, sub: string, items: Any[], empty: string, tone: string) => (
    <div className="pm-card p-5">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: tone }} /> {label}</h3>
        <span className="pm-chip">{items.length}</span>
      </div>
      <p className="mt-1 text-xs text-[#5e5e5e]">{sub}</p>
      {items.length === 0 ? <p className="pmt-empty mt-3">{empty}</p> : <div className="mt-3 space-y-2">{items.slice(0, 60).map(tickRow)}</div>}
    </div>
  );

  return (
    <div className="space-y-4">
      <style>{PMT_STYLES}</style>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Task List</h2>
          <p className="mt-0.5 text-xs text-[#5e5e5e]">Everything on the go · tick things off or drag them on the board</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" className={viewAll ? "h-10 rounded-full border border-[#d5dade] bg-white px-4 text-sm font-medium text-[#0d1c34] transition-colors hover:bg-[#f59a2b] hover:text-[#3d2400]" : "pm-btn h-10 px-4"} onClick={() => setViewAll((o: boolean) => !o)}>{viewAll ? "Show my tasks only" : "View all tasks"}</Button>
          <Button type="button" className="pm-btn-orange h-10" onClick={() => { setStartUrgent(false); setAddOpen(true); }}><Plus className="h-4 w-4" /> New Task</Button>
          <Button type="button" className="h-10 rounded-full bg-[#b3261e] px-4 text-sm font-medium text-white transition-colors hover:bg-[#9a1f18]" onClick={() => { setStartUrgent(true); setAddOpen(true); }}><Flag className="h-4 w-4" /> Urgent Task</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stat("Urgent tasks", urg.length, "#e5484d", <Flag className="h-5 w-5" />)}
        {stat("Outstanding tasks", open_.length, "#0d1c34", <ClipboardList className="h-5 w-5" />)}
        {stat("My tasks", assigned.length, "#f59a2b", <ListTodo className="h-5 w-5" />)}
        {stat("Completed tasks", doneList.length, "#2e9e5b", <Check className="h-5 w-5" />)}
      </div>

      <div className={viewAll ? "grid gap-4 lg:grid-cols-2" : "grid gap-4 md:grid-cols-2 xl:grid-cols-3"}>
        {viewAll
          ? panel("All outstanding tasks", "Every open task · nearest due first", sortDue(open_), "Nothing outstanding · all clear.", "#0d1c34")
          : <>
              {panel("New tasks", "Not started yet · nearest due first", sortDue(assignedNew), "Nothing new · your list is clear.", "#0d1c34")}
              {panel("In progress", "Started · your name on it", sortDue(assignedDoing), "Nothing in progress right now.", "#f59a2b")}
            </>}
        {panel("Urgent tasks", "Flagged · do these first", sortDue(urg), "Nothing urgent · good news.", "#e5484d")}
      </div>

      <div className="pm-card p-5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><StickyNote className="h-4 w-4 text-[#d97406]" /> Private notepad</h3>
          <span className="pm-chip">{notes.length}</span>
        </div>
        <p className="mt-1 text-xs text-[#5e5e5e]">Only you can see this · quick jottings, reminders, links</p>
        <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={async (e: Any) => { e.preventDefault(); if (!noteText.trim() || noteBusy) return; setNoteBusy(true); const r = await act({ type: "natNoteAdd", text: noteText }, "Noted"); setNoteBusy(false); if (r !== null) setNoteText(""); }}>
          <Input value={noteText} onChange={(e: Any) => setNoteText(e.target.value)} placeholder="Jot something down…" className="h-10" />
          <Button type="submit" className="pm-btn-orange h-10 px-6" disabled={noteBusy}>{noteBusy ? "…" : "Add"}</Button>
        </form>
        {notes.length === 0 ? <p className="pmt-empty mt-3">Your notepad is empty.</p> : (
          <ul className="mt-3 space-y-2">
            {notes.map((n: Any) => (
              <li key={n.id} className="pm-row flex items-start gap-2.5 px-3 py-2.5">
                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">{n.text}</p>
                <span className="flex-none text-[11px] text-[#9aa0a6]">{relDay(n.at)}</span>
                <IconBtn label="Delete note" onClick={async () => { await act({ type: "natNoteDelete", id: n.id }, "Note deleted"); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="pm-card p-5">
        <div className="flex w-full items-center justify-between gap-2">
          <button type="button" onClick={() => setShowDone((o) => !o)} className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: "#2e9e5b" }} /> Completed</h3>
            <span className="pm-chip">{doneList.length}{doneList.length ? (showDone ? " · hide" : " · show") : ""}</span>
          </button>
          {doneList.length > 0 ? <button type="button" onClick={async () => { await act({ type: "cardArchive", actor: viewer }, "Completed tasks archived"); }} className="flex-none rounded-full bg-[#eef0f2] px-3 py-1.5 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b] hover:text-[#3d2400]">Archive</button> : null}
        </div>
        {showDone && (doneList.length === 0 ? <p className="pmt-empty mt-3">Completed tasks will collect here.</p> : <div className="mt-3 space-y-2">{doneList.slice(0, 12).map(doneRow)}</div>)}
      </div>

      {archivedCards.length > 0 && (
        <div className="pm-card p-5">
          <div className="flex w-full items-center justify-between gap-2">
            <button type="button" onClick={() => setShowArchived((o) => !o)} className="flex min-w-0 flex-1 items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide"><span className="pm-dot" style={{ background: "#9aa0a6" }} /> Archived</h3>
              <span className="pm-chip">{archivedCards.length}{showArchived ? " · hide" : " · show"}</span>
            </button>
            <button type="button" onClick={async () => { await act({ type: "cardRestore", all: true, actor: viewer }, "Archived tasks restored"); }} className="flex-none rounded-full bg-[#eef0f2] px-3 py-1.5 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b] hover:text-[#3d2400]">Restore all</button>
          </div>
          <p className="mt-1 text-xs text-[#5e5e5e]">Old completed tasks · archived automatically each Friday</p>
          {showArchived && (
            <div className="mt-3 space-y-2">
              {archivedCards.slice(0, 40).map((c: Any) => (
                <div key={c.id} className="pmt-row done flex items-center gap-2.5">
                  <p className="min-w-0 flex-1 truncate text-sm font-medium text-[#5e5e5e]">{c.title}</p>
                  <span className="flex-none text-xs text-[#9aa0a6]">{c.updated_at ? relDay(c.updated_at) : ""}</span>
                  <button type="button" onClick={async () => { await act({ type: "cardRestore", ids: [c.id], actor: viewer }, "Task restored"); }} className="flex-none rounded-full bg-[#eef0f2] px-2.5 py-1 text-[11px] font-semibold text-[#0d1c34] transition-colors hover:bg-[#f59a2b]">Restore</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{urgent ? "Add urgent task" : "Add a task"}</DialogTitle></DialogHeader>
          <form className="mt-2 space-y-3" onSubmit={submit}>
            <div className="space-y-1.5">
              <Label>Task title</Label>
              <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Onboarding doc" className="h-10" maxLength={200} />
            </div>
            <button type="button" onClick={() => setUrgent(!urgent)} aria-pressed={urgent} className="pm-urgent-toggle">
              <span className={`pm-urgent-box ${urgent ? "on" : ""}`}><Flag className="h-3 w-3" /></span>
              <span className="text-xs font-medium">Flag as urgent · jumps to the top of the board</span>
            </button>
            <div className="space-y-1.5">
              <Label>Details</Label>
              <Textarea value={details} onChange={(e) => setDetails(e.target.value)} placeholder="What needs doing? Add any detail the task needs." rows={4} className="text-sm" maxLength={2000} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Due by (optional)</Label>
                <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="h-10" />
              </div>
              <div className="space-y-1.5">
                <Label>Assign to</Label>
                <select value={assign} onChange={(e) => setAssign(e.target.value)} className="h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm">
                  <option value="">Unassigned</option>
                  <option value="Sara">Sara</option>
                  <option value="Natalie">Natalie</option>
                  <option value="Jermaine">Jermaine</option>
                </select>
              </div>
            </div>
            <div>
              <input type="file" multiple className="hidden" id="pmt-taskfile" onChange={(e) => { setFiles((prev) => [...prev, ...Array.from(e.target.files ?? [])].slice(0, 3)); if (e.target) e.target.value = ""; }} />
              <label htmlFor="pmt-taskfile" className="pm-filebtn cursor-pointer"><Paperclip className="h-3.5 w-3.5" /> Attach file{files.length ? ` (${files.length}/3)` : " (optional)"}</label>
              {files.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {files.map((f: Any, k: number) => (
                    <span key={k} className="pm-filechip"><span className="max-w-36 truncate">{f.name}</span><button type="button" aria-label="Remove file" onClick={() => setFiles((prev) => prev.filter((_: Any, j: number) => j !== k))}><X className="h-3 w-3" /></button></span>
                  ))}
                </div>
              )}
            </div>
            <Button type="submit" className="pm-btn-orange h-11 w-full" disabled={busy}>
              {busy ? "Adding…" : <><Plus className="h-4 w-4" /> Add task</>}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
