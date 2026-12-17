import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  Activity,
  AppWindow,
  BarChart3,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FolderKanban,
  LayoutDashboard,
  Menu,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  Settings2,
  Sun,
  Trash2,
} from "lucide-react";
import "./Phase2.css";

type Row = {
  id: number;
  app: string;
  process: string;
  title: string;
  started: number;
  ended: number;
  category: string;
  idle: boolean;
  project_id: number | null;
  classification: string;
};
type Project = {
  id: number;
  name: string;
  archived: boolean;
  app_rule: string;
  title_rule: string;
};
type CurrentActivity = {
  app: string;
  process: string;
  title: string;
  started: number;
  elapsed: number;
};
type Settings = {
  idle_minutes: number;
  collect_titles: boolean;
  excluded: string;
  autostart: boolean;
  paused: boolean;
  daily_goal_minutes: number;
};
const defaults: Settings = {
  idle_minutes: 5,
  collect_titles: true,
  excluded: "",
  autostart: false,
  paused: false,
  daily_goal_minutes: 240,
};
const categories = [
  "Development",
  "Browsing",
  "Communication",
  "Entertainment",
  "Productivity",
  "Other",
];
const productivity = ["Productive", "Neutral", "Distracting"];
const pages = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Timeline", icon: Clock3 },
  { name: "Applications", icon: AppWindow },
  { name: "Projects", icon: FolderKanban },
  { name: "Reports", icon: BarChart3 },
  { name: "Settings", icon: Settings2 },
] as const;
type Page = (typeof pages)[number]["name"];
const duration = (r: Row) => Math.max(0, r.ended - r.started);
const fmt = (n: number) =>
  n < 60
    ? `${Math.round(n)}s`
    : n < 3600
      ? `${Math.floor(n / 60)}m`
      : `${Math.floor(n / 3600)}h ${Math.floor((n % 3600) / 60)}m`;
const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayKey = localDate(new Date());
const date = (s: string) => new Date(`${s}T00:00:00`);
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const clock = (n: number) =>
  new Date(n * 1000).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
function periodRange(period: string, from: string, to: string) {
  const today = date(localDate(new Date()));
  let start = today,
    end = addDays(today, 1);
  if (period === "Yesterday") {
    start = addDays(today, -1);
    end = today;
  }
  if (period === "This Week" || period === "Last Week") {
    start = addDays(
      today,
      -((today.getDay() + 6) % 7) - (period === "Last Week" ? 7 : 0),
    );
    end = addDays(start, 7);
  }
  if (period === "This Month") {
    start = new Date(today.getFullYear(), today.getMonth(), 1);
    end = new Date(today.getFullYear(), today.getMonth() + 1, 1);
  }
  if (period === "Custom") {
    start = date(from);
    end = addDays(date(to), 1);
  }
  return { start: unix(start), end: Math.min(unix(end), unix(new Date())) };
}
function previousRange(period: string, range: { start: number; end: number }) {
  if (period === "Today" || period === "Yesterday") {
    return {
      start: unix(addDays(new Date(range.start * 1000), -1)),
      end: unix(addDays(new Date(range.end * 1000), -1)),
    };
  }
  if (period === "This Week" || period === "Last Week") {
    return {
      start: unix(addDays(new Date(range.start * 1000), -7)),
      end: unix(addDays(new Date(range.end * 1000), -7)),
    };
  }
  if (period === "This Month") {
    const current = new Date(range.start * 1000);
    const previous = new Date(current.getFullYear(), current.getMonth() - 1, 1);
    return {
      start: unix(previous),
      end: Math.min(range.start, unix(previous) + range.end - range.start),
    };
  }
  const span = range.end - range.start;
  return { start: range.start - span, end: range.start };
}
function hourTotals(rows: Row[]) {
  const hours = Array(24).fill(0) as number[];
  for (const row of rows.filter((r) => !r.idle)) {
    let t = row.started;
    while (t < row.ended) {
      const d = new Date(t * 1000);
      const h = d.getHours();
      d.setMinutes(0, 0, 0);
      d.setHours(d.getHours() + 1);
      const next = Math.min(row.ended, unix(d));
      hours[h] += next - t;
      t = next;
    }
  }
  return hours;
}
function groupTimeline(rows: Row[]) {
  const groups: { first: Row; last: Row; rows: Row[] }[] = [];
  for (const row of [...rows].sort((a, b) => a.started - b.started)) {
    const last = groups[groups.length - 1];
    if (
      last &&
      last.last.process === row.process &&
      last.last.title === row.title &&
      last.last.category === row.category &&
      last.last.project_id === row.project_id &&
      last.last.idle === row.idle &&
      row.started - last.last.ended <= 5
    ) {
      last.last = row;
      last.rows.push(row);
    } else groups.push({ first: row, last: row, rows: [row] });
  }
  return groups;
}
function AppMark({ name, category }: { name: string; category: string }) {
  return (
    <span className={`app-mark cat-${category.toLowerCase()}`}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
function Empty({ text }: { text: string }) {
  return (
    <div className="empty">
      <Activity size={19} />
      <span>{text}</span>
    </div>
  );
}
function Heading({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="section-heading">
      <h3>{title}</h3>
      <span>{detail}</span>
    </div>
  );
}
function HourChart({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  return (
    <div className="hour-chart">
      {values.map((v, h) => (
        <div key={h} className="hour" title={`${h}:00 · ${fmt(v)}`}>
          <i style={{ height: `${v ? Math.max(2, (v / max) * 100) : 0}%` }} />
          {h % 3 === 0 && <small>{String(h).padStart(2, "0")}</small>}
        </div>
      ))}
    </div>
  );
}

export default function Phase2() {
  const [page, setPage] = useState<Page>("Overview");
  const [collapsed, setCollapsed] = useState(
    localStorage.getItem("sidebar") === "1",
  );
  const [dark, setDark] = useState(localStorage.getItem("theme") === "dark");
  const [period, setPeriod] = useState("Today"),
    [from, setFrom] = useState(localDate(addDays(date(todayKey), -6))),
    [to, setTo] = useState(todayKey);
  const [timelineDate, setTimelineDate] = useState(todayKey);
  const [rows, setRows] = useState<Row[]>([]),
    [prior, setPrior] = useState<Row[]>([]),
    [projects, setProjects] = useState<Project[]>([]);
  const [currentActivity, setCurrentActivity] =
    useState<CurrentActivity | null>(null);
  const [settings, setSettings] = useState<Settings>(defaults),
    [busy, setBusy] = useState(true),
    [notice, setNotice] = useState("");
  const [query, setQuery] = useState(""),
    [categoryFilter, setCategoryFilter] = useState("All"),
    [projectFilter, setProjectFilter] = useState("All"),
    [sort, setSort] = useState("Time");
  const [selected, setSelected] = useState<Row | null>(null),
    [selectedApp, setSelectedApp] = useState<string | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<Row[]>([]);
  const [selectedProject, setSelectedProject] = useState<number | null>(null);
  const [projectEditor, setProjectEditor] = useState<Project | "new" | null>(
      null,
    ),
    [form, setForm] = useState({ name: "", app_rule: "", title_rule: "" });
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const range = useMemo(
    () =>
      page === "Timeline"
        ? {
            start: unix(date(timelineDate)),
            end: unix(addDays(date(timelineDate), 1)),
          }
        : periodRange(period, from, to),
    [page, timelineDate, period, from, to],
  );
  const rangeStart = range.start,
    rangeEnd = range.end;
  const priorRange =
    page === "Timeline"
      ? previousRange("Yesterday", range)
      : previousRange(period, range);
  const priorStart = priorRange.start,
    priorEnd = priorRange.end;
  const refresh = useCallback(async () => {
    try {
      const [activity, previous, saved, items, focused] = await Promise.all([
        invoke<Row[]>("get_activity", { start: rangeStart, end: rangeEnd }),
        invoke<Row[]>("get_activity", { start: priorStart, end: priorEnd }),
        invoke<Settings>("get_settings"),
        invoke<Project[]>("get_projects"),
        invoke<CurrentActivity | null>("get_current_activity"),
      ]);
      setRows(activity);
      setPrior(previous);
      setSettings(saved);
      setProjects(items);
      setCurrentActivity(focused);
    } catch (e) {
      setNotice(`Could not load activity: ${e}`);
    } finally {
      setBusy(false);
    }
  }, [rangeStart, rangeEnd, priorStart, priorEnd]);
  useEffect(() => {
    const initial = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), 30000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [refresh]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [dark]);
  useEffect(() => {
    localStorage.setItem("sidebar", collapsed ? "1" : "0");
  }, [collapsed]);
  useEffect(() => {
    const timer = setTimeout(() => {
      void check({ timeout: 15000 })
        .then(setAvailableUpdate)
        .catch(() => {});
    }, 5000);
    return () => clearTimeout(timer);
  }, []);
  const action = async (
    command: string,
    args: Record<string, unknown> = {},
  ) => {
    try {
      await invoke(command, args);
      await refresh();
    } catch (e) {
      setNotice(String(e));
    }
  };
  const saveSettings = async (next: Settings) => {
    try {
      await invoke("save_settings", { settings: next });
      setSettings(next);
      setNotice("Settings saved.");
    } catch (e) {
      setNotice(String(e));
    }
  };
  const active = rows.filter((r) => !r.idle),
    total = active.reduce((n, r) => n + duration(r), 0),
    idle = rows.filter((r) => r.idle).reduce((n, r) => n + duration(r), 0);
  const productive = active
      .filter((r) => r.classification === "Productive")
      .reduce((n, r) => n + duration(r), 0),
    distracting = active
      .filter((r) => r.classification === "Distracting")
      .reduce((n, r) => n + duration(r), 0);
  const prevTotal = prior
      .filter((r) => !r.idle)
      .reduce((n, r) => n + duration(r), 0),
    change = prevTotal
      ? Math.round(((total - prevTotal) / prevTotal) * 100)
      : null;
  const apps = Object.values(
    active.reduce<
      Record<
        string,
        {
          name: string;
          process: string;
          category: string;
          classification: string;
          time: number;
          sessions: number;
        }
      >
    >((all, r) => {
      const item = all[r.process] || {
        name: r.app,
        process: r.process,
        category: r.category,
        classification: r.classification || "Neutral",
        time: 0,
        sessions: 0,
      };
      item.time += duration(r);
      item.sessions++;
      all[r.process] = item;
      return all;
    }, {}),
  ).sort((a, b) => b.time - a.time);
  const sessionCounts: Record<string, number> = {};
  let lastSessionRow: Row | null = null;
  for (const row of [...active].sort((a, b) => a.started - b.started)) {
    if (
      !lastSessionRow ||
      row.process !== lastSessionRow.process ||
      row.started - lastSessionRow.ended > 5
    ) {
      sessionCounts[row.process] = (sessionCounts[row.process] || 0) + 1;
    }
    lastSessionRow = row;
  }
  for (const app of apps) app.sessions = sessionCounts[app.process] || 0;
  const categoriesUsed = Object.entries(
    active.reduce<Record<string, number>>((all, r) => {
      all[r.category] = (all[r.category] || 0) + duration(r);
      return all;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);
  const projectTimes = active.reduce<Record<number, number>>((all, r) => {
    if (r.project_id != null)
      all[r.project_id] = (all[r.project_id] || 0) + duration(r);
    return all;
  }, {});
  const hours = hourTotals(active),
    current = currentActivity;
  const daily: { key: string; seconds: number; hasData: boolean }[] = [];
  for (
    let d = new Date(range.start * 1000);
    unix(d) < range.end;
    d = addDays(d, 1)
  ) {
    const s = unix(d),
      e = unix(addDays(d, 1));
    const hit = rows.filter((r) => r.ended > s && r.started < e);
    daily.push({
      key: localDate(d),
      seconds: hit
        .filter((r) => !r.idle)
        .reduce(
          (n, r) =>
            n + Math.max(0, Math.min(e, r.ended) - Math.max(s, r.started)),
          0,
        ),
      hasData: hit.length > 0,
    });
  }
  const selectedProjectId =
    selectedProject ?? projects.find((p) => !p.archived)?.id;
  const projectDays = daily.map((day) => {
    const start = unix(date(day.key)),
      end = unix(addDays(date(day.key), 1));
    return active
      .filter((r) => r.project_id === selectedProjectId)
      .reduce(
        (n, r) =>
          n + Math.max(0, Math.min(end, r.ended) - Math.max(start, r.started)),
        0,
      );
  });
  const maxProjectDay = Math.max(1, ...projectDays);
  const filteredApps = apps
    .filter(
      (a) =>
        `${a.name} ${a.process}`.toLowerCase().includes(query.toLowerCase()) &&
        (categoryFilter === "All" || a.category === categoryFilter),
    )
    .sort((a, b) =>
      sort === "Name"
        ? a.name.localeCompare(b.name)
        : sort === "Sessions"
          ? b.sessions - a.sessions
          : b.time - a.time,
    );
  const openEditor = (p: Project | "new") => {
    setProjectEditor(p);
    setForm(
      p === "new"
        ? { name: "", app_rule: "", title_rule: "" }
        : { name: p.name, app_rule: p.app_rule, title_rule: p.title_rule },
    );
  };
  const inputClass = "rounded-md border px-3 py-2 text-sm";
  return (
    <div className={`tempo-shell ${collapsed ? "collapsed" : ""}`}>
      <aside className="tempo-side">
        <div className="tempo-brand">
          <span className="logo">t</span>
          {!collapsed && <strong>tempo</strong>}
          <button
            title="Toggle sidebar"
            aria-label="Toggle sidebar"
            onClick={() => setCollapsed(!collapsed)}
          >
            <Menu size={16} />
          </button>
        </div>
        <div className="nav-caption">{!collapsed && "WORKSPACE"}</div>
        <nav>
          {pages.map(({ name, icon: Icon }) => (
            <button
              key={name}
              title={name}
              className={page === name ? "selected" : ""}
              onClick={() => {
                setPage(name);
                setSelected(null);
              }}
            >
              <Icon size={17} />
              {!collapsed && <span>{name}</span>}
            </button>
          ))}
        </nav>
        <div className="side-footer">
          <button
            onClick={() =>
              void action("set_paused", { paused: !settings.paused })
            }
            title={settings.paused ? "Resume tracking" : "Pause tracking"}
          >
            {settings.paused ? <Play size={16} /> : <Pause size={16} />}{" "}
            {!collapsed && (
              <span>
                {settings.paused ? "Tracking paused" : "Tracking active"}
              </span>
            )}
          </button>
          <button onClick={() => setDark(!dark)} title="Toggle theme">
            {dark ? <Sun size={16} /> : <Moon size={16} />}{" "}
            {!collapsed && <span>{dark ? "Light mode" : "Dark mode"}</span>}
          </button>
        </div>
      </aside>
      <main className="tempo-main">
        <header className="tempo-top">
          <div>
            <small>TEMPO / {page.toUpperCase()}</small>
            <h1>{page}</h1>
          </div>
          <div className="top-controls">
            {page === "Timeline" ? (
              <div className="date-nav">
                <button
                  aria-label="Previous day"
                  onClick={() =>
                    setTimelineDate(localDate(addDays(date(timelineDate), -1)))
                  }
                >
                  <ChevronLeft size={17} />
                </button>
                <input
                  aria-label="Timeline day"
                  type="date"
                  value={timelineDate}
                  max={todayKey}
                  onChange={(e) => setTimelineDate(e.target.value)}
                />
                <button
                  aria-label="Next day"
                  disabled={timelineDate >= todayKey}
                  onClick={() =>
                    setTimelineDate(localDate(addDays(date(timelineDate), 1)))
                  }
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            ) : (
              page !== "Settings" && (
                <div className="date-nav">
                  <select
                    aria-label="Date range"
                    value={period}
                    onChange={(e) => setPeriod(e.target.value)}
                  >
                    {[
                      "Today",
                      "Yesterday",
                      "This Week",
                      "Last Week",
                      "This Month",
                      "Custom",
                    ].map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                  {period === "Custom" && (
                    <>
                      <input
                        aria-label="Start date"
                        type="date"
                        value={from}
                        max={to}
                        onChange={(e) => setFrom(e.target.value)}
                      />
                      <input
                        aria-label="End date"
                        type="date"
                        value={to}
                        min={from}
                        onChange={(e) => setTo(e.target.value)}
                      />
                    </>
                  )}
                </div>
              )
            )}
          </div>
        </header>
        {notice && (
          <div className="notice" role="status">
            {notice}
            <button onClick={() => setNotice("")}>Dismiss</button>
          </div>
        )}
        {availableUpdate && (
          <div className="notice">
            Tempo {availableUpdate.version} is available.{" "}
            <button
              onClick={() => {
                void availableUpdate
                  .downloadAndInstall()
                  .catch((e) => setNotice(String(e)));
              }}
            >
              Install update
            </button>
          </div>
        )}
        {busy ? (
          <div className="empty">Loading your activity…</div>
        ) : (
          <>
            {page === "Overview" && (
              <div className="page-body">
                <div className="page-intro">
                  <div>
                    <h2>Your time, clearly.</h2>
                    <p>
                      Recorded activity for {period.toLowerCase()} · Stored on
                      this device
                    </p>
                  </div>
                  <span className="tracking-label">
                    {settings.paused ? "Paused" : "● Recording"}
                  </span>
                </div>
                <div className="metrics">
                  <div>
                    <small>ACTIVE TIME</small>
                    <strong>{fmt(total)}</strong>
                    <span>
                      {change === null
                        ? "No previous data"
                        : `${change >= 0 ? "+" : ""}${change}% vs prior period`}
                    </span>
                  </div>
                  <div>
                    <small>PRODUCTIVE</small>
                    <strong>{fmt(productive)}</strong>
                    <span>Apps you classified</span>
                  </div>
                  <div>
                    <small>IDLE</small>
                    <strong>{fmt(idle)}</strong>
                    <span>Time away</span>
                  </div>
                  <div>
                    <small>DAILY GOAL</small>
                    <strong>
                      {settings.daily_goal_minutes
                        ? `${Math.min(100, Math.round((productive / (settings.daily_goal_minutes * 60)) * 100))}%`
                        : "Off"}
                    </strong>
                    <span>
                      {settings.daily_goal_minutes
                        ? `${settings.daily_goal_minutes}m target`
                        : "Set in Settings"}
                    </span>
                  </div>
                </div>
                <div className="two-col">
                  <section className="panel">
                    <Heading title="Activity by hour" detail="Local time" />
                    <HourChart values={hours} />
                  </section>
                  <section className="panel">
                    <Heading
                      title="Currently tracked"
                      detail="Latest recorded interval"
                    />
                    {current ? (
                      <div className="current">
                        <AppMark
                          name={current.app}
                          category={
                            apps.find((a) => a.process === current.process)
                              ?.category || "Other"
                          }
                        />
                        <div>
                          <strong>{current.app}</strong>
                          <small>
                            {current.title ||
                              apps.find((a) => a.process === current.process)
                                ?.category ||
                              "Other"}
                          </small>
                        </div>
                        <b>{fmt(current.elapsed)}</b>
                      </div>
                    ) : (
                      <Empty
                        text={
                          settings.paused
                            ? "Tracking is paused."
                            : "No recent activity yet."
                        }
                      />
                    )}
                    <div className="goal">
                      <span>Productive goal</span>
                      <b>
                        {fmt(productive)} / {settings.daily_goal_minutes}m
                      </b>
                      <i
                        style={{
                          width: `${settings.daily_goal_minutes ? Math.min(100, (productive / (settings.daily_goal_minutes * 60)) * 100) : 0}%`,
                        }}
                      />
                    </div>
                  </section>
                </div>
                <div className="two-col">
                  <section className="panel">
                    <Heading
                      title="Categories"
                      detail={`${categoriesUsed.length} used`}
                    />
                    {categoriesUsed.length ? (
                      categoriesUsed.map(([c, n]) => (
                        <div className="rank" key={c}>
                          <span className={`dot cat-${c.toLowerCase()}`} />
                          <span>{c}</span>
                          <i
                            style={{
                              width: `${total ? (n / total) * 100 : 0}%`,
                            }}
                          />
                          <b>{fmt(n)}</b>
                        </div>
                      ))
                    ) : (
                      <Empty text="No categories recorded yet." />
                    )}
                  </section>
                  <section className="panel">
                    <Heading
                      title="Top applications"
                      detail={`${apps.length} used`}
                    />
                    {apps.slice(0, 5).map((a) => (
                      <div className="rank" key={a.process}>
                        <AppMark name={a.name} category={a.category} />
                        <span>{a.name}</span>
                        <i
                          style={{
                            width: `${total ? (a.time / total) * 100 : 0}%`,
                          }}
                        />
                        <b>{fmt(a.time)}</b>
                      </div>
                    ))}
                    {!apps.length && (
                      <Empty text="Applications will appear as you use them." />
                    )}
                  </section>
                </div>
                <section className="panel">
                  <Heading title="Recent activity" detail="Latest intervals" />
                  {active.slice(0, 6).map((r) => (
                    <div className="activity-row" key={r.id}>
                      <AppMark name={r.app} category={r.category} />
                      <div>
                        <b>{r.app}</b>
                        <small>{r.title || r.category}</small>
                      </div>
                      <span>{clock(r.started)}</span>
                      <strong>{fmt(duration(r))}</strong>
                    </div>
                  ))}
                  {!active.length && (
                    <Empty text="Use your computer for a few minutes to begin." />
                  )}
                </section>
              </div>
            )}
            {page === "Timeline" && (
              <div className="page-body">
                <div className="page-intro">
                  <div>
                    <h2>
                      {date(timelineDate).toLocaleDateString(undefined, {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                      })}
                    </h2>
                    <p>
                      {fmt(total)} active · {fmt(idle)} idle · {rows.length}{" "}
                      intervals
                    </p>
                  </div>
                  <CalendarDays size={19} />
                </div>
                <div className="timeline-grid">
                  <section className="panel">
                    <Heading
                      title="Daily timeline"
                      detail="Select an interval for details"
                    />
                    <div className="filters">
                      <select
                        aria-label="App filter"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      >
                        <option value="">All applications</option>
                        {apps.map((a) => (
                          <option key={a.process} value={a.process}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Category filter"
                        value={categoryFilter}
                        onChange={(e) => setCategoryFilter(e.target.value)}
                      >
                        <option>All</option>
                        {categories.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                      <select
                        aria-label="Project filter"
                        value={projectFilter}
                        onChange={(e) => setProjectFilter(e.target.value)}
                      >
                        <option>All</option>
                        {projects
                          .filter((p) => !p.archived)
                          .map((p) => (
                            <option value={p.id} key={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="timeline-scroll">
                      <div className="timeline-axis">
                        {Array.from({ length: 24 }, (_, h) => (
                          <div className="tick" key={h}>
                            <span>{String(h).padStart(2, "0")}:00</span>
                          </div>
                        ))}
                        {groupTimeline(
                          rows.filter(
                            (r) =>
                              (!query || r.process === query) &&
                              (categoryFilter === "All" ||
                                r.category === categoryFilter) &&
                              (projectFilter === "All" ||
                                String(r.project_id) === projectFilter),
                          ),
                        ).map((g) => (
                          <button
                            key={g.first.id}
                            className={`block ${g.first.idle ? "idle-block" : `cat-${g.first.category.toLowerCase()}`} ${selectedGroup[0]?.id === g.first.id ? "chosen" : ""}`}
                            style={{
                              top: Math.max(
                                0,
                                (g.first.started - range.start) / 60,
                              ),
                              height: Math.max(
                                4,
                                (g.last.ended - g.first.started) / 60,
                              ),
                            }}
                            title={`${g.first.app} · ${clock(g.first.started)}–${clock(g.last.ended)}`}
                            onClick={() => {
                              setSelected(g.first);
                              setSelectedGroup(g.rows);
                            }}
                          >
                            <b>{g.first.app}</b>
                            {g.last.ended - g.first.started > 1800 && (
                              <small>
                                {clock(g.first.started)} – {clock(g.last.ended)}
                              </small>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  </section>
                  <section className="panel details">
                    <Heading
                      title="Details"
                      detail={
                        selected ? clock(selected.started) : "Select a block"
                      }
                    />
                    {selected ? (
                      <div className="detail-body">
                        <div className="current">
                          <AppMark
                            name={selected.app}
                            category={selected.category}
                          />
                          <div>
                            <strong>{selected.app}</strong>
                            <small>{selected.process}</small>
                          </div>
                        </div>
                        <dl>
                          <dt>Time</dt>
                          <dd>
                            {clock(selected.started)} – {clock(selected.ended)}
                          </dd>
                          <dt>Duration</dt>
                          <dd>{fmt(duration(selected))}</dd>
                          <dt>Category</dt>
                          <dd>
                            <select
                              aria-label="Category for this interval"
                              value={selected.category}
                              onChange={(e) => {
                                void action("set_activity_category", {
                                  id: selected.id,
                                  category: e.target.value,
                                });
                                setSelected({
                                  ...selected,
                                  category: e.target.value,
                                });
                              }}
                            >
                              {categories.map((c) => (
                                <option key={c}>{c}</option>
                              ))}
                            </select>
                          </dd>
                          <dt>Window</dt>
                          <dd>{selected.title || "Not collected"}</dd>
                        </dl>
                        {selectedGroup.length > 1 && (
                          <div className="segment-list">
                            <small>Records in this block</small>
                            <select
                              aria-label="Select record"
                              value={selected.id}
                              onChange={(e) =>
                                setSelected(
                                  selectedGroup.find(
                                    (r) => r.id === Number(e.target.value),
                                  ) || null,
                                )
                              }
                            >
                              {selectedGroup.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {clock(r.started)} · {fmt(duration(r))}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        {!selected.idle && (
                          <label>
                            Project
                            <select
                              value={selected.project_id ?? ""}
                              onChange={(e) => {
                                const id = e.target.value
                                  ? Number(e.target.value)
                                  : null;
                                void action("assign_activity", {
                                  id: selected.id,
                                  projectId: id,
                                });
                                setSelected({ ...selected, project_id: id });
                              }}
                            >
                              <option value="">Unassigned</option>
                              {projects
                                .filter((p) => !p.archived)
                                .map((p) => (
                                  <option value={p.id} key={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                            </select>
                          </label>
                        )}
                        <button
                          className="danger"
                          onClick={() => {
                            if (confirm("Delete this activity interval?")) {
                              void action("delete_activity", {
                                id: selected.id,
                              });
                              setSelected(null);
                            }
                          }}
                        >
                          <Trash2 size={15} /> Delete interval
                        </button>
                      </div>
                    ) : (
                      <Empty text="Select a timeline block to inspect or edit it." />
                    )}
                  </section>
                </div>
              </div>
            )}
            {page === "Applications" && (
              <div className="page-body">
                <div className="page-intro">
                  <div>
                    <h2>Applications</h2>
                    <p>
                      {apps.length} applications · {fmt(total)} recorded
                    </p>
                  </div>
                </div>
                <section className="panel">
                  <div className="filters">
                    <div className="search">
                      <Search size={15} />
                      <input
                        aria-label="Search applications"
                        placeholder="Search applications"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </div>
                    <select
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                    >
                      <option>All</option>
                      {categories.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                    <select
                      value={sort}
                      onChange={(e) => setSort(e.target.value)}
                    >
                      <option>Time</option>
                      <option>Sessions</option>
                      <option>Name</option>
                    </select>
                  </div>
                  <div className="apps-head apps-row">
                    <span>APPLICATION</span>
                    <span>CATEGORY</span>
                    <span>CLASSIFICATION</span>
                    <span>SESSIONS</span>
                    <span>TIME</span>
                    <span>SHARE</span>
                  </div>
                  {filteredApps.map((a) => (
                    <div className="apps-row" key={a.process}>
                      <button
                        className="app-name"
                        onClick={() =>
                          setSelectedApp(
                            selectedApp === a.process ? null : a.process,
                          )
                        }
                      >
                        <AppMark name={a.name} category={a.category} />
                        <span>
                          <b>{a.name}</b>
                          <small>{a.process}</small>
                        </span>
                      </button>
                      <select
                        value={a.category}
                        aria-label={`Category for ${a.name}`}
                        onChange={(e) =>
                          void action("set_category", {
                            process: a.process,
                            category: e.target.value,
                          })
                        }
                      >
                        {categories.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                      <select
                        value={a.classification}
                        aria-label={`Productivity for ${a.name}`}
                        onChange={(e) =>
                          void action("set_classification", {
                            process: a.process,
                            value: e.target.value,
                          })
                        }
                      >
                        {productivity.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                      <span>{a.sessions}</span>
                      <b>{fmt(a.time)}</b>
                      <span>
                        {total ? Math.round((a.time / total) * 100) : 0}%
                      </span>
                    </div>
                  ))}
                  {!filteredApps.length && (
                    <Empty text="No applications match this view." />
                  )}
                </section>
                {selectedApp && (
                  <section className="panel">
                    <Heading
                      title={`${selectedApp} history`}
                      detail="Recent intervals"
                    />
                    <div className="detail-actions">
                      <button
                        onClick={() => {
                          const list = new Set(
                            settings.excluded
                              .split(",")
                              .map((x) => x.trim())
                              .filter(Boolean),
                          );
                          list.add(selectedApp);
                          void saveSettings({
                            ...settings,
                            excluded: [...list].join(", "),
                          });
                        }}
                      >
                        Exclude from tracking
                      </button>
                    </div>
                    {active
                      .filter((r) => r.process === selectedApp)
                      .slice(0, 15)
                      .map((r) => (
                        <div className="activity-row" key={r.id}>
                          <AppMark name={r.app} category={r.category} />
                          <div>
                            <b>{r.app}</b>
                            <small>{r.title || r.category}</small>
                          </div>
                          <span>{clock(r.started)}</span>
                          <strong>{fmt(duration(r))}</strong>
                        </div>
                      ))}
                  </section>
                )}
              </div>
            )}
            {page === "Projects" && (
              <div className="page-body">
                <div className="page-intro">
                  <div>
                    <h2>Projects</h2>
                    <p>File time automatically with local matching rules</p>
                  </div>
                  <button className="primary" onClick={() => openEditor("new")}>
                    <Plus size={16} /> New project
                  </button>
                </div>
                <section className="panel">
                  <div className="project-head project-row">
                    <span>PROJECT</span>
                    <span>MATCHING RULE</span>
                    <span>TIME</span>
                    <span>STATUS</span>
                    <span></span>
                  </div>
                  {projects.map((p) => (
                    <div className="project-row" key={p.id}>
                      <strong>
                        <FolderKanban size={16} />
                        {p.name}
                      </strong>
                      <span className="truncate">
                        {[
                          p.app_rule && `App: ${p.app_rule}`,
                          p.title_rule && `Title: ${p.title_rule}`,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "Manual assignment"}
                      </span>
                      <b>{fmt(projectTimes[p.id] || 0)}</b>
                      <span>{p.archived ? "Archived" : "Active"}</span>
                      <button onClick={() => openEditor(p)}>Edit</button>
                    </div>
                  ))}
                  {!projects.length && (
                    <Empty text="Create a project to organize recorded time." />
                  )}
                </section>
                <section className="panel">
                  <Heading title="Project time" detail="Selected period" />
                  {projects
                    .filter((p) => projectTimes[p.id])
                    .map((p) => (
                      <div className="rank" key={p.id}>
                        <FolderKanban size={16} />
                        <span>{p.name}</span>
                        <i
                          style={{
                            width: `${(projectTimes[p.id] / total) * 100}%`,
                          }}
                        />
                        <b>{fmt(projectTimes[p.id])}</b>
                      </div>
                    ))}
                  {!Object.keys(projectTimes).length && (
                    <Empty text="No project activity in this period." />
                  )}
                </section>
                <section className="panel">
                  <Heading
                    title="Project activity by day"
                    detail="Recorded active time"
                  />
                  <div className="filters">
                    <select
                      aria-label="Project for daily activity"
                      value={
                        selectedProject ??
                        projects.find((p) => !p.archived)?.id ??
                        ""
                      }
                      onChange={(e) =>
                        setSelectedProject(Number(e.target.value))
                      }
                    >
                      {projects
                        .filter((p) => !p.archived)
                        .map((p) => (
                          <option value={p.id} key={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  {projects.some((p) => !p.archived) ? (
                    <div className="daily-chart">
                      {daily.map((day, index) => (
                        <div
                          key={day.key}
                          title={`${day.key}: ${day.hasData ? fmt(projectDays[index]) : "No data"}`}
                        >
                          <i
                            className={day.hasData ? "" : "missing"}
                            style={{
                              height: `${day.hasData ? Math.max(3, (projectDays[index] / maxProjectDay) * 100) : 3}%`,
                            }}
                          />
                          <small>{Number(day.key.slice(-2))}</small>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Empty text="Create a project to see its daily activity." />
                  )}
                </section>
              </div>
            )}
            {page === "Reports" && (
              <div className="page-body">
                <div className="page-intro">
                  <div>
                    <h2>Patterns over time</h2>
                    <p>Based only on recorded intervals</p>
                  </div>
                </div>
                <div className="metrics">
                  <div>
                    <small>ACTIVE</small>
                    <strong>{fmt(total)}</strong>
                    <span>
                      {daily.filter((d) => d.hasData).length} days with data
                    </span>
                  </div>
                  <div>
                    <small>DAILY AVERAGE</small>
                    <strong>
                      {fmt(
                        total /
                          Math.max(1, daily.filter((d) => d.hasData).length),
                      )}
                    </strong>
                    <span>Recorded days</span>
                  </div>
                  <div>
                    <small>PRODUCTIVE</small>
                    <strong>{fmt(productive)}</strong>
                    <span>
                      {total ? Math.round((productive / total) * 100) : 0}% of
                      active
                    </span>
                  </div>
                  <div>
                    <small>DISTRACTING</small>
                    <strong>{fmt(distracting)}</strong>
                    <span>
                      {total ? Math.round((distracting / total) * 100) : 0}% of
                      active
                    </span>
                  </div>
                </div>
                <div className="two-col">
                  <section className="panel">
                    <Heading
                      title="Daily trend"
                      detail="Muted bars mean no data"
                    />
                    <div className="daily-chart">
                      {daily.map((d) => (
                        <div
                          key={d.key}
                          title={`${d.key}: ${d.hasData ? fmt(d.seconds) : "No data"}`}
                        >
                          <i
                            className={d.hasData ? "" : "missing"}
                            style={{
                              height: `${d.hasData ? Math.max(3, (d.seconds / Math.max(1, ...daily.map((x) => x.seconds))) * 100) : 3}%`,
                            }}
                          />
                          <small>{Number(d.key.slice(-2))}</small>
                        </div>
                      ))}
                    </div>
                  </section>
                  <section className="panel">
                    <Heading title="Most active hours" detail="Local time" />
                    <HourChart values={hours} />
                  </section>
                </div>
                <div className="two-col">
                  <section className="panel">
                    <Heading title="Project breakdown" />
                    {projects
                      .filter((p) => projectTimes[p.id])
                      .map((p) => (
                        <div className="rank" key={p.id}>
                          <FolderKanban size={16} />
                          <span>{p.name}</span>
                          <i
                            style={{
                              width: `${(projectTimes[p.id] / total) * 100}%`,
                            }}
                          />
                          <b>{fmt(projectTimes[p.id])}</b>
                        </div>
                      ))}
                    {!Object.keys(projectTimes).length && (
                      <Empty text="No project time to report." />
                    )}
                  </section>
                  <section className="panel">
                    <Heading title="Activity facts" />
                    <div className="fact">
                      <span>Recorded intervals</span>
                      <b>{active.length}</b>
                    </div>
                    <div className="fact">
                      <span>Most active hour</span>
                      <b>
                        {hours.some(Boolean)
                          ? `${hours.indexOf(Math.max(...hours))}:00`
                          : "—"}
                      </b>
                    </div>
                    <div className="fact">
                      <span>Most used app</span>
                      <b>{apps[0]?.name || "—"}</b>
                    </div>
                    <div className="fact">
                      <span>Previous period</span>
                      <b>
                        {change === null
                          ? "No data"
                          : `${change >= 0 ? "+" : ""}${change}%`}
                      </b>
                    </div>
                  </section>
                </div>
              </div>
            )}
            {page === "Settings" && (
              <div className="page-body settings-body">
                <div className="page-intro">
                  <div>
                    <h2>Preferences</h2>
                    <p>Everything stays under your control</p>
                  </div>
                </div>
                <section className="panel">
                  <Heading title="General" />
                  <div className="setting">
                    <div>
                      <b>Launch on startup</b>
                      <small>Start after Windows sign-in</small>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.autostart}
                      onChange={(e) =>
                        void saveSettings({
                          ...settings,
                          autostart: e.target.checked,
                        })
                      }
                    />
                  </div>
                  <div className="setting">
                    <div>
                      <b>Tracking</b>
                      <small>Pause without closing Tempo</small>
                    </div>
                    <button
                      onClick={() =>
                        void action("set_paused", { paused: !settings.paused })
                      }
                    >
                      {settings.paused ? "Resume" : "Pause"}
                    </button>
                  </div>
                </section>
                <section className="panel">
                  <Heading title="Appearance" />
                  <div className="setting">
                    <div>
                      <b>Theme</b>
                      <small>Light or dark</small>
                    </div>
                    <select
                      value={dark ? "Dark" : "Light"}
                      onChange={(e) => setDark(e.target.value === "Dark")}
                    >
                      <option>Light</option>
                      <option>Dark</option>
                    </select>
                  </div>
                </section>
                <section className="panel">
                  <Heading title="Tracking and privacy" />
                  <div className="setting">
                    <div>
                      <b>Idle threshold</b>
                      <small>Minutes without input</small>
                    </div>
                    <select
                      value={settings.idle_minutes}
                      onChange={(e) =>
                        void saveSettings({
                          ...settings,
                          idle_minutes: Number(e.target.value),
                        })
                      }
                    >
                      {[1, 2, 3, 5, 10, 15, 30].map((n) => (
                        <option value={n} key={n}>
                          {n} min
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="setting">
                    <div>
                      <b>Collect window titles</b>
                      <small>Optional, stored only locally</small>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.collect_titles}
                      onChange={(e) =>
                        void saveSettings({
                          ...settings,
                          collect_titles: e.target.checked,
                        })
                      }
                    />
                  </div>
                  <div className="setting">
                    <div>
                      <b>Excluded applications</b>
                      <small>Comma separated process names</small>
                    </div>
                    <input
                      className={inputClass}
                      value={settings.excluded}
                      onChange={(e) =>
                        setSettings({ ...settings, excluded: e.target.value })
                      }
                      onBlur={() => void saveSettings(settings)}
                      placeholder="app.exe, other.exe"
                    />
                  </div>
                </section>
                <section className="panel">
                  <Heading title="Productivity" />
                  <div className="setting">
                    <div>
                      <b>Daily productive goal</b>
                      <small>Set to zero to disable</small>
                    </div>
                    <input
                      type="number"
                      min="0"
                      max="1440"
                      step="15"
                      value={settings.daily_goal_minutes}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          daily_goal_minutes: Number(e.target.value),
                        })
                      }
                      onBlur={() => void saveSettings(settings)}
                    />
                    <span>minutes</span>
                  </div>
                </section>
                <section className="panel">
                  <Heading title="Data and privacy" />
                  <div className="setting">
                    <div>
                      <b>Export history</b>
                      <small>CSV in Downloads</small>
                    </div>
                    <button
                      onClick={() =>
                        void invoke<string>("export_csv")
                          .then((path) => setNotice(`Exported to ${path}`))
                          .catch((e) => setNotice(String(e)))
                      }
                    >
                      Export CSV
                    </button>
                  </div>
                  <div className="setting">
                    <div>
                      <b>Clear activity</b>
                      <small>Preferences and projects remain</small>
                    </div>
                    <button
                      className="danger"
                      onClick={() => {
                        if (confirm("Permanently clear activity history?"))
                          void action("clear_history");
                      }}
                    >
                      Clear history
                    </button>
                  </div>
                </section>
                <section className="panel">
                  <Heading title="About Tempo" detail="Version 0.3.0" />
                  <div className="setting">
                    <div>
                      <b>Signed updates</b>
                      <small>Checks GitHub releases</small>
                    </div>
                    <button
                      onClick={() =>
                        void check({ timeout: 15000 })
                          .then((u) => {
                            setAvailableUpdate(u);
                            setNotice(
                              u
                                ? `Tempo ${u.version} available.`
                                : "Up to date.",
                            );
                          })
                          .catch((e) => setNotice(String(e)))
                      }
                    >
                      Check now
                    </button>
                  </div>
                  <p className="privacy-copy">
                    Tempo never records keystrokes, screenshots, clipboard
                    contents or document contents. Activity history stays in
                    SQLite on this device.
                  </p>
                </section>
              </div>
            )}
          </>
        )}
      </main>
      {projectEditor && (
        <div className="modal-backdrop">
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="project-title"
          >
            <div className="modal-heading">
              <h2 id="project-title">
                {projectEditor === "new" ? "New project" : "Edit project"}
              </h2>
              <button onClick={() => setProjectEditor(null)}>Close</button>
            </div>
            <p>
              New activity is assigned to the earliest created matching project.
              Both rules must match when provided.
            </p>
            <label>
              Name
              <input
                autoFocus
                maxLength={100}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              Application contains
              <input
                maxLength={100}
                value={form.app_rule}
                onChange={(e) => setForm({ ...form, app_rule: e.target.value })}
                placeholder="Code.exe"
              />
            </label>
            <label>
              Window title contains
              <input
                maxLength={200}
                value={form.title_rule}
                onChange={(e) =>
                  setForm({ ...form, title_rule: e.target.value })
                }
                placeholder="onengs-empire"
              />
            </label>
            <div className="modal-actions">
              {projectEditor !== "new" && (
                <button
                  onClick={() => {
                    void action("save_project", {
                      id: projectEditor.id,
                      name: form.name,
                      appRule: form.app_rule,
                      titleRule: form.title_rule,
                      archived: !projectEditor.archived,
                    });
                    setProjectEditor(null);
                  }}
                >
                  {projectEditor.archived ? "Restore" : "Archive"}
                </button>
              )}
              <button onClick={() => setProjectEditor(null)}>Cancel</button>
              <button
                className="primary"
                disabled={!form.name.trim()}
                onClick={() => {
                  void action("save_project", {
                    id: projectEditor === "new" ? null : projectEditor.id,
                    name: form.name,
                    appRule: form.app_rule,
                    titleRule: form.title_rule,
                    archived:
                      projectEditor === "new" ? false : projectEditor.archived,
                  });
                  setProjectEditor(null);
                }}
              >
                Save project
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
