use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager,
};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{
        ProcessStatus::GetModuleFileNameExW,
        Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    },
    UI::{
        Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
        WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId},
    },
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Settings {
    idle_minutes: u32,
    collect_titles: bool,
    excluded: String,
    autostart: bool,
    paused: bool,
    daily_goal_minutes: u32,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            idle_minutes: 5,
            collect_titles: true,
            excluded: String::new(),
            autostart: false,
            paused: false,
            daily_goal_minutes: 240,
        }
    }
}
#[derive(Serialize)]
struct Row {
    id: i64,
    app: String,
    process: String,
    title: String,
    started: i64,
    ended: i64,
    category: String,
    idle: bool,
    project_id: Option<i64>,
    classification: String,
}
#[derive(Serialize)]
struct Project {
    id: i64,
    name: String,
    archived: bool,
    app_rule: String,
    title_rule: String,
}
#[derive(Serialize)]
struct CurrentActivity {
    app: String,
    process: String,
    title: String,
    started: i64,
    elapsed: i64,
}
#[derive(Clone, PartialEq)]
struct Focus {
    app: String,
    process: String,
    title: String,
    idle: bool,
}
struct Shared {
    path: PathBuf,
    settings: Mutex<Settings>,
    history_generation: AtomicU64,
    current_focus: Mutex<Option<(Focus, i64)>>,
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn db(path: &PathBuf) -> Result<Connection, String> {
    Connection::open(path).map_err(|e| e.to_string())
}
fn init(path: &PathBuf) -> Result<(), String> {
    let c = db(path)?;
    c.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, app TEXT NOT NULL, process TEXT NOT NULL, title TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, idle INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS activity_time ON activity(started,ended); CREATE INDEX IF NOT EXISTS activity_process ON activity(process); CREATE TABLE IF NOT EXISTS categories(process TEXT PRIMARY KEY, category TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS classifications(process TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, archived INTEGER NOT NULL DEFAULT 0, app_rule TEXT NOT NULL DEFAULT '', title_rule TEXT NOT NULL DEFAULT '');").map_err(|e| e.to_string())?;
    let has_project = c.prepare("PRAGMA table_info(activity)").map_err(|e| e.to_string())?
        .query_map([], |r| r.get::<_, String>(1)).map_err(|e| e.to_string())?
        .filter_map(Result::ok).any(|name| name == "project_id");
    if !has_project {
        c.execute("ALTER TABLE activity ADD COLUMN project_id INTEGER", []).map_err(|e| e.to_string())?;
    }
    let has_category = c.prepare("PRAGMA table_info(activity)").map_err(|e| e.to_string())?
        .query_map([], |r| r.get::<_, String>(1)).map_err(|e| e.to_string())?
        .filter_map(Result::ok).any(|name| name == "category_override");
    if !has_category {
        c.execute("ALTER TABLE activity ADD COLUMN category_override TEXT", []).map_err(|e| e.to_string())?;
    }
    c.execute_batch("CREATE INDEX IF NOT EXISTS activity_project ON activity(project_id,started);").map_err(|e| e.to_string())
}
fn category(process: &str) -> &'static str {
    let p = process.to_ascii_lowercase();
    if [
        "code",
        "visual studio",
        "devenv",
        "rider",
        "idea",
        "pycharm",
        "terminal",
        "powershell",
        "cmd",
        "git",
    ]
    .iter()
    .any(|x| p.contains(x))
    {
        "Development"
    } else if ["chrome", "firefox", "msedge", "brave", "opera", "vivaldi"]
        .iter()
        .any(|x| p.contains(x))
    {
        "Browsing"
    } else if [
        "slack", "teams", "discord", "zoom", "telegram", "whatsapp", "outlook",
    ]
    .iter()
    .any(|x| p.contains(x))
    {
        "Communication"
    } else if ["spotify", "vlc", "steam", "netflix", "game"]
        .iter()
        .any(|x| p.contains(x))
    {
        "Entertainment"
    } else if [
        "word", "excel", "powerpnt", "notion", "obsidian", "onenote", "acrobat",
    ]
    .iter()
    .any(|x| p.contains(x))
    {
        "Productivity"
    } else {
        "Other"
    }
}
fn save_row(path: &PathBuf, f: &Focus, start: i64, end: i64) {
    if end <= start {
        return;
    }
    if let Ok(c) = db(path) {
        // Lowest project ID wins when multiple active rules match.
        let project_id: Option<i64> = c.query_row(
            "SELECT id FROM projects WHERE archived=0 AND (app_rule<>'' OR title_rule<>'') AND (app_rule='' OR instr(lower(?1),lower(app_rule))>0 OR instr(lower(?2),lower(app_rule))>0) AND (title_rule='' OR instr(lower(?3),lower(title_rule))>0) ORDER BY id LIMIT 1",
            params![f.app, f.process, f.title], |r| r.get(0),
        ).ok();
        let _ = c.execute(
            "INSERT INTO activity(app,process,title,started,ended,idle,project_id) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![f.app, f.process, f.title, start, end, f.idle, if f.idle { None } else { project_id }],
        );
    }
}
fn idle_seconds() -> u32 {
    unsafe {
        let mut info = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        if GetLastInputInfo(&mut info) == 0 {
            return 0;
        }
        windows_sys::Win32::System::SystemInformation::GetTickCount().wrapping_sub(info.dwTime)
            / 1000
    }
}
fn focus(collect_titles: bool) -> Option<Focus> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let len = GetModuleFileNameExW(
            handle,
            std::ptr::null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
        );
        CloseHandle(handle);
        if len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        let process = full.rsplit(['\\', '/']).next().unwrap_or(&full).to_string();
        let app = process.trim_end_matches(".exe").to_string();
        let title = if collect_titles {
            let mut t = [0u16; 512];
            let n = GetWindowTextW(hwnd, t.as_mut_ptr(), t.len() as i32);
            String::from_utf16_lossy(&t[..n.max(0) as usize])
        } else {
            String::new()
        };
        Some(Focus {
            app,
            process,
            title,
            idle: false,
        })
    }
}
fn tracking(shared: Arc<Shared>) {
    thread::spawn(move || {
        let mut current: Option<Focus> = None;
        let mut start = now();
        let mut previous = start;
        let mut last_flush = start;
        let mut session_start = start;
        let mut generation = shared.history_generation.load(Ordering::Relaxed);
        loop {
            thread::sleep(Duration::from_secs(5));
            let tick = now();
            let cfg = shared.settings.lock().unwrap().clone();
            let next_generation = shared.history_generation.load(Ordering::Relaxed);
            if next_generation != generation {
                current = None;
                start = tick;
                last_flush = tick;
                session_start = tick;
                generation = next_generation;
            }
            let f = if cfg.paused {
                None
            } else if idle_seconds() >= cfg.idle_minutes.max(1) * 60 {
                Some(Focus {
                    app: "Idle".into(),
                    process: "idle".into(),
                    title: String::new(),
                    idle: true,
                })
            } else {
                focus(cfg.collect_titles).filter(|f| {
                    !cfg.excluded
                        .split(',')
                        .any(|p| !p.trim().is_empty() && p.trim().eq_ignore_ascii_case(&f.process))
                })
            };
            let gap = tick - previous;
            if gap > 15 {
                if let Some(ref old) = current {
                    save_row(&shared.path, old, start, previous + 5);
                }
                current = None;
                start = tick;
                session_start = tick;
            }
            if f != current {
                if let Some(ref old) = current {
                    let end = if f.as_ref().is_some_and(|next| next.idle) && !old.idle {
                        (tick - i64::from(idle_seconds()) + i64::from(cfg.idle_minutes) * 60)
                            .clamp(start, tick)
                    } else {
                        tick.min(previous + 5)
                    };
                    save_row(&shared.path, old, start, end);
                }
                current = f;
                session_start = tick;
                start = if current.as_ref().is_some_and(|next| next.idle) {
                    (tick - i64::from(idle_seconds()) + i64::from(cfg.idle_minutes) * 60)
                        .clamp(previous, tick)
                } else { tick };
                last_flush = tick;
            } else if tick - last_flush >= 15 {
                if let Some(ref old) = current {
                    save_row(&shared.path, old, start, tick);
                }
                start = tick;
                last_flush = tick;
            }
            previous = tick;
            *shared.current_focus.lock().unwrap() = current.as_ref().filter(|focus| !focus.idle)
                .map(|focus| (focus.clone(), session_start));
        }
    });
}
#[tauri::command]
fn get_activity(
    state: tauri::State<Arc<Shared>>,
    start: i64,
    end: i64,
) -> Result<Vec<Row>, String> {
    let c = db(&state.path)?;
    let mut q = c.prepare("SELECT a.id,a.app,a.process,a.title,MAX(a.started,?1),MIN(a.ended,?2),COALESCE(a.category_override,c.category,''),a.idle,a.project_id,COALESCE(k.value,'') FROM activity a LEFT JOIN categories c ON a.process=c.process LEFT JOIN classifications k ON a.process=k.process WHERE a.ended>?1 AND a.started<?2 ORDER BY a.started DESC").map_err(|e| e.to_string())?;
    let items = q
        .query_map(params![start, end], |r| {
            let p: String = r.get(2)?;
            let cat: String = r.get(6)?;
            Ok(Row {
                id: r.get(0)?,
                app: r.get(1)?,
                process: p.clone(),
                title: r.get(3)?,
                started: r.get(4)?,
                ended: r.get(5)?,
                category: if cat.is_empty() {
                    category(&p).into()
                } else {
                    cat
                },
                idle: r.get(7)?,
                project_id: r.get(8)?,
                classification: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    items
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
#[tauri::command]
fn get_settings(state: tauri::State<Arc<Shared>>) -> Settings {
    state.settings.lock().unwrap().clone()
}
#[tauri::command]
fn get_current_activity(state: tauri::State<Arc<Shared>>) -> Option<CurrentActivity> {
    state.current_focus.lock().unwrap().as_ref().map(|(focus, started)| CurrentActivity {
        app: focus.app.clone(), process: focus.process.clone(), title: focus.title.clone(),
        started: *started, elapsed: (now() - started).max(0),
    })
}
fn startup(enabled: bool) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            winreg::enums::KEY_SET_VALUE,
        )
        .map_err(|e| e.to_string())?;
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        key.set_value("Tempo", &format!("\"{}\"", exe.display()))
            .map_err(|e| e.to_string())
    } else {
        match key.delete_value("Tempo") {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}
#[tauri::command]
fn save_settings(state: tauri::State<Arc<Shared>>, settings: Settings) -> Result<(), String> {
    if settings.idle_minutes == 0 || settings.idle_minutes > 120 {
        return Err("Idle threshold must be 1–120 minutes".into());
    }
    if settings.daily_goal_minutes > 1440 {
        return Err("Daily goal must be at most 1440 minutes".into());
    }
    startup(settings.autostart)?;
    let json = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    db(&state.path)?.execute("INSERT INTO settings(key,value) VALUES('config',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [json]).map_err(|e| e.to_string())?;
    *state.settings.lock().unwrap() = settings;
    Ok(())
}
#[tauri::command]
fn set_paused(state: tauri::State<Arc<Shared>>, paused: bool) -> Result<(), String> {
    let mut s = state.settings.lock().unwrap().clone();
    s.paused = paused;
    save_settings(state, s)
}
#[tauri::command]
fn set_category(
    state: tauri::State<Arc<Shared>>,
    process: String,
    category: String,
) -> Result<(), String> {
    if ![
        "Development",
        "Browsing",
        "Communication",
        "Entertainment",
        "Productivity",
        "Other",
    ]
    .contains(&category.as_str())
    {
        return Err("Invalid category".into());
    }
    db(&state.path)?.execute("INSERT INTO categories(process,category) VALUES(?1,?2) ON CONFLICT(process) DO UPDATE SET category=excluded.category", params![process,category]).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn set_classification(state: tauri::State<Arc<Shared>>, process: String, value: String) -> Result<(), String> {
    if !["Productive", "Neutral", "Distracting"].contains(&value.as_str()) {
        return Err("Invalid classification".into());
    }
    db(&state.path)?.execute("INSERT INTO classifications(process,value) VALUES(?1,?2) ON CONFLICT(process) DO UPDATE SET value=excluded.value", params![process,value]).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn set_activity_category(state: tauri::State<Arc<Shared>>, id: i64, category: String) -> Result<(), String> {
    if !["Development", "Browsing", "Communication", "Entertainment", "Productivity", "Other"].contains(&category.as_str()) {
        return Err("Invalid category".into());
    }
    db(&state.path)?.execute("UPDATE activity SET category_override=?1 WHERE id=?2", params![category,id]).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn get_projects(state: tauri::State<Arc<Shared>>) -> Result<Vec<Project>, String> {
    let c = db(&state.path)?;
    let mut q = c.prepare("SELECT id,name,archived,app_rule,title_rule FROM projects ORDER BY archived,name").map_err(|e| e.to_string())?;
    let result = q.query_map([], |r| Ok(Project { id: r.get(0)?, name: r.get(1)?, archived: r.get(2)?, app_rule: r.get(3)?, title_rule: r.get(4)? }))
        .map_err(|e| e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string());
    result
}
#[tauri::command]
fn save_project(state: tauri::State<Arc<Shared>>, id: Option<i64>, name: String, app_rule: String, title_rule: String, archived: bool) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 100 || app_rule.len() > 100 || title_rule.len() > 200 {
        return Err("Project name or rule length is invalid".into());
    }
    let c = db(&state.path)?;
    if let Some(id) = id {
        let changed = c.execute("UPDATE projects SET name=?1,app_rule=?2,title_rule=?3,archived=?4 WHERE id=?5",params![name,app_rule.trim(),title_rule.trim(),archived,id]).map_err(|e| e.to_string())?;
        if changed == 0 { return Err("Project not found".into()); }
    } else {
        c.execute("INSERT INTO projects(name,app_rule,title_rule,archived) VALUES(?1,?2,?3,?4)",params![name,app_rule.trim(),title_rule.trim(),archived]).map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[tauri::command]
fn assign_activity(state: tauri::State<Arc<Shared>>, id: i64, project_id: Option<i64>) -> Result<(), String> {
    let c = db(&state.path)?;
    if let Some(project_id) = project_id {
        let found: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND archived=0)",[project_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !found { return Err("Project not found".into()); }
    }
    c.execute("UPDATE activity SET project_id=?1 WHERE id=?2 AND idle=0",params![project_id,id]).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
fn delete_activity(state: tauri::State<Arc<Shared>>, id: i64) -> Result<(), String> {
    db(&state.path)?.execute("DELETE FROM activity WHERE id=?1",[id]).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
fn clear_history(state: tauri::State<Arc<Shared>>) -> Result<(), String> {
    state.history_generation.fetch_add(1, Ordering::Relaxed);
    db(&state.path)?
        .execute("DELETE FROM activity", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn export_csv(state: tauri::State<Arc<Shared>>) -> Result<String, String> {
    let path = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or("No user profile")?
        .join("Downloads")
        .join(format!("tempo-activity-{}.csv", now()));
    let mut w = csv::Writer::from_path(&path).map_err(|e| e.to_string())?;
    w.write_record([
        "app",
        "process",
        "window_title",
        "start_unix",
        "end_unix",
        "duration_seconds",
        "idle",
    ])
    .map_err(|e| e.to_string())?;
    let c = db(&state.path)?;
    let mut q = c
        .prepare("SELECT app,process,title,started,ended,idle FROM activity ORDER BY started")
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, bool>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (app, process, title, start, end, idle) = row.map_err(|e| e.to_string())?;
        w.write_record([
            app,
            process,
            title,
            start.to_string(),
            end.to_string(),
            (end - start).to_string(),
            idle.to_string(),
        ])
        .map_err(|e| e.to_string())?;
    }
    w.flush().map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let path = dir.join("tempo.sqlite3");
            init(&path).map_err(std::io::Error::other)?;
            let settings = db(&path)
                .map_err(std::io::Error::other)?
                .query_row("SELECT value FROM settings WHERE key='config'", [], |r| {
                    r.get::<_, String>(0)
                })
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let shared = Arc::new(Shared {
                path,
                settings: Mutex::new(settings),
                history_generation: AtomicU64::new(0),
                current_focus: Mutex::new(None),
            });
            tracking(shared.clone());
            app.manage(shared.clone());
            let open = MenuItem::with_id(app, "open", "Open dashboard", true, None::<&str>)?;
            let pause = MenuItem::with_id(app, "pause", "Pause tracking", true, None::<&str>)?;
            let resume = MenuItem::with_id(app, "resume", "Resume tracking", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &pause, &resume, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "pause" | "resume" => {
                        let state = app.state::<Arc<Shared>>();
                        let mut s = state.settings.lock().unwrap().clone();
                        s.paused = event.id().as_ref() == "pause";
                        let _ = save_settings(state, s);
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            if let Some(w) = app.get_webview_window("main") {
                let window = w.clone();
                w.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_activity,
            get_settings,
            get_current_activity,
            save_settings,
            set_paused,
            set_category,
            set_classification,
            set_activity_category,
            get_projects,
            save_project,
            assign_activity,
            delete_activity,
            clear_history,
            export_csv
        ])
        .run(tauri::generate_context!())
        .expect("error running Tempo");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_preserves_existing_activity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.sqlite3");
        let c = Connection::open(&path).unwrap();
        c.execute_batch("CREATE TABLE activity(id INTEGER PRIMARY KEY,app TEXT NOT NULL,process TEXT NOT NULL,title TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER NOT NULL,idle INTEGER NOT NULL DEFAULT 0); INSERT INTO activity(app,process,title,started,ended,idle) VALUES('Code','Code.exe','project',10,20,0);").unwrap();
        drop(c);
        init(&path).unwrap();
        init(&path).unwrap();
        let c = db(&path).unwrap();
        let count: i64 = c.query_row("SELECT COUNT(*) FROM activity WHERE app='Code' AND started=10 AND ended=20",[],|r|r.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn project_rules_require_both_fields_and_use_earliest_match() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rules.sqlite3");
        init(&path).unwrap();
        let c = db(&path).unwrap();
        c.execute("INSERT INTO projects(name,app_rule,title_rule) VALUES('Wrong title','Code','other')",[]).unwrap();
        c.execute("INSERT INTO projects(name,app_rule,title_rule) VALUES('First match','Code','onengs')",[]).unwrap();
        c.execute("INSERT INTO projects(name,app_rule,title_rule) VALUES('Second match','Code','onengs')",[]).unwrap();
        drop(c);
        save_row(&path, &Focus { app: "Code".into(), process: "Code.exe".into(), title: "onengs-empire".into(), idle: false }, 10, 20);
        let c = db(&path).unwrap();
        let assigned: Option<i64> = c.query_row("SELECT project_id FROM activity",[],|r|r.get(0)).unwrap();
        assert_eq!(assigned, Some(2));
    }

    #[test]
    fn old_settings_gain_a_daily_goal_without_losing_preferences() {
        let old = r#"{"idle_minutes":10,"collect_titles":false,"excluded":"private.exe","autostart":false,"paused":true}"#;
        let parsed: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(parsed.idle_minutes, 10);
        assert!(!parsed.collect_titles);
        assert_eq!(parsed.excluded, "private.exe");
        assert!(parsed.paused);
        assert_eq!(parsed.daily_goal_minutes, 240);
    }
}
