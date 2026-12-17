# Tempo

Tempo is a local Windows activity tracker built with Tauri 2, Rust, React, TypeScript, Tailwind CSS 4, and SQLite. It records the foreground application, process, optional window title, and active or idle intervals. It does not record keys, screenshots, clipboard data, or document contents. Activity data stays on the device. The app contacts GitHub only to check for and download signed updates.

## Develop

Install Node.js, pnpm, Rust with the MSVC target, Microsoft C++ Build Tools, and WebView2. Then run:

```powershell
pnpm install
pnpm tauri dev
```

## Build

```powershell
pnpm build
$env:TAURI_SIGNING_PRIVATE_KEY = Join-Path $env:USERPROFILE '.tauri\tempo.key'
pnpm tauri build
```

The NSIS installer is written to `src-tauri/target/release/bundle/nsis/`.

## Releases and updates

Version 0.2.0 adds the updater. Anyone using 0.1.0 must install 0.2.0 once; later releases are found in the app and installed from the update banner. Tempo checks on launch and every six hours while it is running. Users can also select **Settings → Check now**. Updates are signed, and the updater accepts only signatures matching the public key in `tauri.conf.json`.

To enable the release workflow, add the repository secret `TAURI_SIGNING_PRIVATE_KEY` in GitHub **Settings → Secrets and variables → Actions**. Set its value to the entire contents of `C:\Users\User\.tauri\tempo.key`. Keep this private key safe outside the repository; losing it prevents existing installations from accepting future updates. The corresponding public key is in `tauri.conf.json`.

For each release, update the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `package.json`. Commit and push those changes, then push a matching tag such as `v0.2.0`. The workflow builds a Windows installer, signs its updater bundle, creates a public GitHub Release, and publishes `latest.json`. The tag must match the app version. A normal `pnpm tauri build` also requires `TAURI_SIGNING_PRIVATE_KEY` in the environment when updater artifacts are enabled.

## Data and behavior

- SQLite database: `%APPDATA%/com.tempo.activity/tempo.sqlite3` (the exact app data directory is selected by Tauri).
- The tracker samples focus and idle state every five seconds. It persists segments at most every fifteen seconds and whenever focus changes. An abrupt crash can lose up to fifteen seconds of activity.
- Closing the window hides it; tracking continues in the tray. Use **Quit** in the tray to stop the process.
- Excluded process names are comma separated, such as `password-manager.exe`.
- CSV exports are saved to Downloads. Clearing history deletes the activity rows but keeps settings and category preferences.
- Startup registration uses the current user's Windows Run key.

## Limits

Windows does not expose the names of some protected processes to ordinary apps; those intervals may be skipped. The five second sample rate means short focus changes can be missed. Native tracking is Windows only. The hourly chart splits intervals at local hour boundaries.
