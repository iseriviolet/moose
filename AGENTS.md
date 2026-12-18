# moose agent rules

## Installer packaging and build cache cleanup
- Before or after packing a new installer, remove `src-tauri/target/debug` if it exists so old debug build snapshots (`build/moose`) and incremental caches do not bloat the shared folder.
- Keep `src-tauri/target/release/bundle` installers until the user asks to remove older versions; run `cargo clean` inside `src-tauri` only when a full rebuild is needed or explicitly requested.
- Before deleting build artifacts, verify no `cargo`, `rustc`, `tauri`, `nsis`, or `moose` build process is running.
- Check the resulting folder size of `src-tauri/target` after cleanup and report how much space was freed.
