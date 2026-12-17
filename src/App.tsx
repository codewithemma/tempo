import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import "./App.css";

type Row = {
  id: number;
  app: string;
  process: string;
  title: string;
  started: number;
  ended: number;
  category: string;
  idle: boolean;
};
type Settings = {
  idle_minutes: number;
  collect_titles: boolean;
  excluded: string;
  autostart: boolean;
  paused: boolean;
};
const categories = [
  "Development",
  "Browsing",
  "Communication",
  "Entertainment",
  "Productivity",
  "Other",
];
const fmt = (s: number) =>
  s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.floor(s / 60)}m`
      : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
const day = (offset = 0) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return Math.floor(d.getTime() / 1000);
};

export default function App() {
  const [page, setPage] = useState("Overview"),
    [period, setPeriod] = useState("Today");
  const [rows, setRows] = useState<Row[]>([]);
  const [settings, setSettings] = useState<Settings>({
    idle_minutes: 5,
    collect_titles: true,
    excluded: "",
    autostart: false,
    paused: false,
  });
  const [dark, setDark] = useState(localStorage.getItem("theme") === "dark"),
    [message, setMessage] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const checkForUpdate = useCallback(async (showResult = false) => {
    setCheckingUpdate(true);
    try {
      const found = await check({ timeout: 15000 });
      setUpdate(found);
      if (showResult && !found) setMessage("Tempo is up to date.");
    } catch (error) {
      if (showResult) setMessage(`Could not check for updates: ${error}`);
    } finally {
      setCheckingUpdate(false);
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void checkForUpdate(), 5000);
    const timer = setInterval(() => void checkForUpdate(), 6 * 60 * 60 * 1000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [checkForUpdate]);
  const installUpdate = async () => {
    if (!update || installingUpdate) return;
    setInstallingUpdate(true);
    setMessage(`Downloading Tempo ${update.version}...`);
    try {
      await update.downloadAndInstall();
      setMessage("Update installed. Restart Tempo to finish.");
    } catch (error) {
      setMessage(`Update failed: ${error}`);
      setInstallingUpdate(false);
    }
  };
  const refresh = useCallback(async () => {
    try {
      setRows(
        await invoke<Row[]>("get_activity", {
          start:
            period === "Today"
              ? day()
              : period === "Yesterday"
                ? day(-1)
                : day(-6),
          end: period === "Yesterday" ? day() : Math.floor(Date.now() / 1000),
        }),
      );
      setSettings(await invoke<Settings>("get_settings"));
    } catch (e) {
      setMessage(String(e));
    }
  }, [period]);
  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, 15000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [dark]);
  const save = async (next: Settings) => {
    try {
      await invoke("save_settings", { settings: next });
      setSettings(next);
      setMessage("");
    } catch (e) {
      setMessage(String(e));
    }
  };
  const active = rows.filter((r) => !r.idle),
    seconds = (r: Row) => Math.max(0, r.ended - r.started);
  const total = active.reduce((n, r) => n + seconds(r), 0),
    idle = rows.filter((r) => r.idle).reduce((n, r) => n + seconds(r), 0);
  const apps = Object.entries(
    active.reduce<
      Record<string, { time: number; category: string; app: string }>
    >((acc, r) => {
      const a = acc[r.process] || { time: 0, category: r.category, app: r.app };
      a.time += seconds(r);
      acc[r.process] = a;
      return acc;
    }, {}),
  )
    .map(([process, data]) => ({ process, ...data }))
    .sort((a, b) => b.time - a.time);
  const hours = Array.from({ length: 24 }, (_, h) =>
      active.reduce((n, r) => {
        let cursor = r.started;
        let sum = 0;
        while (cursor < r.ended) {
          const boundary = new Date(cursor * 1000);
          boundary.setMinutes(0, 0, 0);
          boundary.setHours(boundary.getHours() + 1);
          const next = Math.min(r.ended, Math.floor(boundary.getTime() / 1000));
          if (new Date(cursor * 1000).getHours() === h) sum += next - cursor;
          cursor = next;
        }
        return n + sum;
      }, 0),
    ),
    maxHour = Math.max(1, ...hours);
  return (
    <div className="shell">
      <aside>
        <div className="brand">
          ◉ <b>tempo</b>
        </div>
        <nav>
          {["Overview", "Activity", "Settings"].map((p) => (
            <button
              key={p}
              className={page === p ? "chosen" : ""}
              onClick={() => setPage(p)}
            >
              {p}
            </button>
          ))}
        </nav>
        <div className="sidefoot">
          <span className={settings.paused ? "status paused" : "status"} />
          {settings.paused ? "Paused" : "Tracking active"}
          <button onClick={() => setDark(!dark)}>
            {dark ? "Light" : "Dark"} mode
          </button>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <small>PERSONAL ACTIVITY</small>
            <h1>{page}</h1>
          </div>
          {page !== "Settings" && (
            <div className="filters">
              {["Today", "Yesterday", "Last 7 Days"].map((p) => (
                <button
                  key={p}
                  className={period === p ? "chosen" : ""}
                  onClick={() => setPeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </header>
        {message && <div className="notice">{message}</div>}
        {update && <div className="notice update-notice">
          <span>Tempo {update.version} is available.</span>
          <button disabled={installingUpdate} onClick={() => void installUpdate()}>
            {installingUpdate ? "Installing..." : "Install update"}
          </button>
        </div>}
        {page === "Overview" && (
          <>
            <div className="metrics">
              <div>
                <label>ACTIVE TIME</label>
                <strong>{fmt(total)}</strong>
                <small>Across {apps.length} applications</small>
              </div>
              <div>
                <label>IDLE TIME</label>
                <strong>{fmt(idle)}</strong>
                <small>Time away</small>
              </div>
              <div>
                <label>MOST USED</label>
                <strong>{apps[0]?.app || "—"}</strong>
                <small>{apps[0] ? fmt(apps[0].time) : "No activity yet"}</small>
              </div>
              <div>
                <label>APPLICATIONS</label>
                <strong>{apps.length}</strong>
                <small>Unique applications</small>
              </div>
            </div>
            <section>
              <div className="sectionhead">
                <h2>Activity by hour</h2>
                <small>Active time throughout the day</small>
              </div>
              <div className="chart">
                {hours.map((v, i) => (
                  <div className="barbox" key={i} title={`${i}:00 · ${fmt(v)}`}>
                    <div
                      style={{ height: `${Math.max(2, (v / maxHour) * 100)}%` }}
                    />
                    {i % 3 === 0 && <small>{String(i).padStart(2, "0")}</small>}
                  </div>
                ))}
              </div>
            </section>
            <div className="columns">
              <section>
                <div className="sectionhead">
                  <h2>Top applications</h2>
                  <small>By active time</small>
                </div>
                {apps.slice(0, 6).map((a) => (
                  <div className="app" key={a.process}>
                    <span className="icon">{a.app[0]}</span>
                    <div className="appbody">
                      <div>
                        <b>{a.app}</b>
                        <small>{fmt(a.time)}</small>
                      </div>
                      <div className="track">
                        <i style={{ width: `${(a.time / total) * 100}%` }} />
                      </div>
                    </div>
                  </div>
                ))}
                {!apps.length && (
                  <p className="empty">
                    Activity will appear here as you use your computer.
                  </p>
                )}
              </section>
              <section>
                <div className="sectionhead">
                  <h2>Recent activity</h2>
                  <small>Latest sessions</small>
                </div>
                {active.slice(0, 7).map((r) => (
                  <div className="recent" key={r.id}>
                    <span className="status" />
                    <div>
                      <b>{r.app}</b>
                      <small>{r.title || r.category}</small>
                    </div>
                    <small>{fmt(seconds(r))}</small>
                  </div>
                ))}
                {!active.length && (
                  <p className="empty">No recorded activity yet.</p>
                )}
              </section>
            </div>
          </>
        )}
        {page === "Activity" && (
          <section>
            <div className="sectionhead">
              <h2>Applications</h2>
              <small>
                {apps.length} applications · {fmt(total)} active
              </small>
            </div>
            <div className="table heading">
              <span>APPLICATION</span>
              <span>CATEGORY</span>
              <span>TIME</span>
              <span>SHARE</span>
            </div>
            {apps.map((a) => (
              <div className="table" key={a.process}>
                <div className="appname">
                  <span className="icon">{a.app[0]}</span>
                  <div>
                    <b>{a.app}</b>
                    <small>{a.process}</small>
                  </div>
                </div>
                <select
                  value={a.category}
                  onChange={async (e) => {
                    await invoke("set_category", {
                      process: a.process,
                      category: e.target.value,
                    });
                    refresh();
                  }}
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <span>{fmt(a.time)}</span>
                <span>{Math.round((a.time / total) * 100)}%</span>
              </div>
            ))}
            {!apps.length && (
              <p className="empty">No activity in this period.</p>
            )}
          </section>
        )}
        {page === "Settings" && (
          <div className="settings">
            <section>
              <div className="sectionhead"><h2>Updates</h2><small>Signed releases from GitHub</small></div>
              <div className="setting">
                <div><b>Check for updates</b><small>Tempo checks automatically every six hours</small></div>
                <button disabled={checkingUpdate} onClick={() => void checkForUpdate(true)}>
                  {checkingUpdate ? "Checking..." : "Check now"}
                </button>
              </div>
            </section>
            <section>
              <div className="sectionhead">
                <h2>Tracking</h2>
                <small>Control what tempo records</small>
              </div>
              <div className="setting">
                <div>
                  <b>Pause tracking</b>
                  <small>Stop recording until resumed</small>
                </div>
                <button
                  onClick={async () => {
                    await invoke("set_paused", { paused: !settings.paused });
                    refresh();
                  }}
                >
                  {settings.paused ? "Resume" : "Pause"}
                </button>
              </div>
              <div className="setting">
                <div>
                  <b>Launch on Windows startup</b>
                  <small>Start tracking after sign in</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autostart}
                  onChange={(e) =>
                    save({ ...settings, autostart: e.target.checked })
                  }
                />
              </div>
              <div className="setting">
                <div>
                  <b>Idle threshold</b>
                  <small>Mark time away after this many minutes</small>
                </div>
                <select
                  value={settings.idle_minutes}
                  onChange={(e) =>
                    save({ ...settings, idle_minutes: Number(e.target.value) })
                  }
                >
                  {[1, 2, 3, 5, 10, 15, 30].map((n) => (
                    <option key={n} value={n}>
                      {n} minutes
                    </option>
                  ))}
                </select>
              </div>
              <div className="setting">
                <div>
                  <b>Collect window titles</b>
                  <small>Store focused window titles locally</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.collect_titles}
                  onChange={(e) =>
                    save({ ...settings, collect_titles: e.target.checked })
                  }
                />
              </div>
              <div className="setting stacked">
                <div>
                  <b>Excluded applications</b>
                  <small>Process names separated by commas</small>
                </div>
                <input
                  value={settings.excluded}
                  onChange={(e) =>
                    setSettings({ ...settings, excluded: e.target.value })
                  }
                  onBlur={() => save(settings)}
                  placeholder="app.exe, another.exe"
                />
              </div>
            </section>
            <section>
              <div className="sectionhead">
                <h2>Data</h2>
                <small>Your history stays on this device</small>
              </div>
              <div className="setting">
                <div>
                  <b>Export history</b>
                  <small>Save a CSV file in Downloads</small>
                </div>
                <button
                  onClick={async () => {
                    try {
                      setMessage(
                        `Exported to ${await invoke<string>("export_csv")}`,
                      );
                    } catch (e) {
                      setMessage(String(e));
                    }
                  }}
                >
                  Export CSV
                </button>
              </div>
              <div className="setting">
                <div>
                  <b>Clear history</b>
                  <small>Permanently remove all activity</small>
                </div>
                <button
                  className="danger"
                  onClick={async () => {
                    if (confirm("Permanently clear all activity history?")) {
                      await invoke("clear_history");
                      refresh();
                    }
                  }}
                >
                  Clear
                </button>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
