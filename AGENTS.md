# moose agent rules

## Map
- `src/`: React 19 + TypeScript UI
- `src-tauri/`: Rust Tauri 2 backend, SQLite, encrypted vault (`vault.rs`), audio/packaging configs
- `bridge/`: Google Drive encrypted backup Apps Script bridge
- `tools/`: build/prototype/Android patch scripts (`check-prototype.mjs`, `patch-android.mjs`)
- `tests/`: unit tests (`*.test.mjs`)
- `.github/workflows/`: `android.yml`, `linux.yml`

## Verification (run in order; stop on first failure)
1. `npm run check`
2. `npm run build`
3. `npm test`
4. `cargo test --locked --manifest-path src-tauri/Cargo.toml`

## Model routing
- Default execution & test fixes: Orchestrator or Gemini Neon (Medium).
- Architecture / cross-platform specs only: Gemini Neon (High).
- Load modular skills (`verify-tauri-app`, `ci-triage`, `tauri-release-pack`) only when that phase applies.

## Installer packaging and build cache cleanup
- Before or after packing a new installer, remove `src-tauri/target/debug` if it exists so old debug build snapshots (`build/moose`) and incremental caches do not bloat the shared folder.
- Keep `src-tauri/target/release/bundle` installers until the user asks to remove older versions; run `cargo clean` inside `src-tauri` only when a full rebuild is needed or explicitly requested.
- Before deleting build artifacts, verify no `cargo`, `rustc`, `tauri`, `nsis`, or `moose` build process is running.
- Check the resulting folder size of `src-tauri/target` after cleanup and report how much space was freed.
