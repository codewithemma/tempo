# Tempo

Tempo is a local Windows activity tracker built with Tauri 2, Rust, React, TypeScript, Tailwind CSS 4, and SQLite. It records the foreground application, process, optional window title, and active or idle intervals. It does not record keys, screenshots, clipboard data, or document contents. No account or network service is used.

## Develop

Install Node.js, pnpm, Rust with the MSVC target, Microsoft C++ Build Tools, and WebView2. Then run:

```powershell
pnpm install
pnpm tauri dev
```

## Build

```powershell
pnpm build
pnpm tauri build
```

The NSIS installer is written to `src-tauri/target/release/bundle/nsis/`.

## Data and behavior

- SQLite database: `%APPDATA%/com.tempo.activity/tempo.sqlite3` (the exact app data directory is selected by Tauri).
- The tracker samples focus and idle state every five seconds. It persists segments at most every fifteen seconds and whenever focus changes. An abrupt crash can lose up to fifteen seconds of activity.
- Closing the window hides it; tracking continues in the tray. Use **Quit** in the tray to stop the process.
- Excluded process names are comma separated, such as `password-manager.exe`.
- CSV exports are saved to Downloads. Clearing history deletes the activity rows but keeps settings and category preferences.
- Startup registration uses the current user's Windows Run key.

## Limits

Windows does not expose the names of some protected processes to ordinary apps; those intervals may be skipped. The five second sample rate means short focus changes can be missed. Native tracking is Windows only. The hourly chart splits intervals at local hour boundaries.
