# moose · preview 0.5.0

moose is a local-first study library. record a class, import a youtube video or bring in an audio or video file. the reader keeps audio, timestamped text, study markers and briefs together. the [desktop handoff](desktop-backend.md) documents native commands, media handling, provider settings and storage limits.

## new in 0.5.0

- **live tutor streaming & thought disclosure**: sending a question shows your message bubble right away, streams OpenRouter SSE tokens and live steps/reasoning into the conversation (with JSON fallback and a fast-typing reveal), adds a **stop** button to cancel generation, and provides a collapsible dropdown for the tutor's train of thought and steps.
- **compressed drive backups**: study text is gzip-compressed before aes-256-gcm encryption, supporting up to 2 mib compressed (up to 16 mib raw study text) while staying compatible with older uncompressed backups and existing apps script deployments.
- **android companion & mic recording**: adds an encrypted local device vault (`src-tauri/src/vault.rs`) so api keys and drive pairing persist across restarts on android, enables live microphone recording via `cpal` AAudio (android 8.0+ / api 26) with runtime `RECORD_AUDIO` permission patched by `tools/patch-android.mjs`, adapts today, import, and settings for mobile use, and supports optional signed release apk builds in `.github/workflows/android.yml`.
- **linux (fedora / kde) support**: enables ALSA/PipeWire microphone recording, reuses the encrypted local device vault, adds Fedora `dnf` import guidance and KDE launcher categorization (`Education`), and adds `.github/workflows/linux.yml` to build `.rpm` and `.deb` packages.
- **today quick edit & fox banner**: edit any subject directly from the today **record under** dropdown, plus a clean fox banner refinement.

## new in 0.4.2

- redrew the fox, birches, bear and cub on the subject cards. existing scene choices carry over.

## new in 0.4.1

- **visual studio** in tutor folds into a narrow tab when you click its heading. click the tab to return to the same graph with its zoom and sliders intact. clicking a graph in the conversation also reopens the panel. moose remembers whether you left it open on this device.
- **class illustrations** on today now include a fox, heron, owl, hare and bear with a cub alongside the moose. existing classes get a scene automatically. to choose one, open **library**, click the pencil on a subject, choose a **today illustration** and save. the scene works in both themes and keeps its proportions when the window changes size.

## using the preview

- close moose before upgrading. use the per-user installer or run `moose.exe` on 64-bit windows with webview2. both use the same app identifier and data folder as 0.2.0. the preview is unsigned.
- choose **import** on today, in the library or inside a subject. paste one youtube link and choose **check video**, or drop a local file onto the file tab. check the title, subject, language and transcription choice before importing.
- a matching caption track defaults to free captions. otherwise audio only is selected. deepgram nova-3 sends audio to the provider and uses api credit. multilingual speech recognition is available with deepgram. for youtube captions, select one language. only select material you have permission to use.
- youtube requires yt-dlp. both import paths require ffmpeg. the import sheet lists missing tools and their winget commands. existing recordings play without those tools. **save audio** exports a separate ogg opus or wav copy.
- **settings → api keys** manages deepgram and openrouter credentials in windows credential manager. the tutor can send selected study text to openrouter. local storage, listening and reading work without a provider key.
- **saved locally** reports a successful write to sqlite. local audio and study text are unencrypted. follow [the drive setup guide](bridge/README.md) for optional manual encrypted backups. these contain study text up to 2 mib compressed (up to 16 mib raw), including saved youtube metadata. audio, credentials and the original file paths are excluded. restoring replaces study material after review and keeps one local undo copy.

## local development

use node 24 or newer, rust stable with the windows msvc toolchain, microsoft c++ build tools with a windows sdk, and webview2. on windows powershell use the commands below from the project root. dependency setup and the first nsis build may need a connection. skip the first two commands when the dependencies are already installed and cached.

```powershell
npm.cmd ci
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
npm.cmd run check
npm.cmd run build
npm.cmd test
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline
npm.cmd run tauri -- build --ci --bundles nsis
```

the executable is `src-tauri/target/release/moose.exe`. find the installer under `src-tauri/target/release/bundle/nsis/`. the frontend in `dist` requires tauri native commands. all icons are included. the optional icon regeneration script uses sharp.

### project map

- `src` contains the react views. `native.ts` serializes saves and checks the study records from the database and backups. `DrivePanel.tsx` embeds both files in the setup screen at build time.
- `src-tauri/src/storage.rs` stores the current library and one recovery copy in a revision-checked sqlite transaction. on windows the file is under `%LOCALAPPDATA%\io.github.iseriviolet.moose\library.sqlite3`. local study records use ordinary sqlite and rely on the device's privacy controls. the drive archive is encrypted separately.
- `src-tauri/src/bridge.rs` handles keys, encryption, authentication, restricted https requests and the windows credential manager. other platforms keep the connection in memory for one session.
- `bridge` contains the google apps script and its manifest. keep all credentials out of the project. never place live pairing codes, signing keys, deployment urls, provider keys, a database or recording in a source archive.
- `tests` supplies a local imitation of google services. the native integration test signs requests in rust, runs the shipped script with that imitation, then verifies and decrypts the returned file. it needs node on the path. tests never call google or require credentials.

### android

`.github/workflows/android.yml` builds a preview apk for 64-bit arm phones on a manual trigger or push to `main`. it generates the tauri android project, copies the approved adaptive icons, patches microphone permissions with `tools/patch-android.mjs`, and uploads an arm64 debug apk (`moose-android-arm64-preview`). android stores api keys and drive pairing in an encrypted local app vault (`src-tauri/src/vault.rs`), supports live microphone recording via AAudio (android 8.0+ / api 26), and adapts today, import, and settings for mobile use. if `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` secrets are configured in github actions, the workflow also builds, zipaligns, and signs `moose-android-arm64-release.apk`.

### linux (fedora / kde)

`.github/workflows/linux.yml` builds `moose-linux-rpm` (for fedora) and `moose-linux-deb` (for debian/ubuntu) on a manual trigger or push to `main`.

- install on fedora: `sudo dnf install ./moose-*.rpm` (or open it in kde discover). moose appears under **education** in the application launcher.
- optional import tools: `sudo dnf install yt-dlp ffmpeg` (enable rpm fusion free if `ffmpeg` is not in your default repos).
- if kde wayland with an nvidia gpu shows a blank or flickering webview window, launch with `WEBKIT_DISABLE_DMABUF_RENDERER=1 moose`.

### credits

the frontend embeds font and javascript license notices in the html. the windows preview includes eight sample lectures with locally generated kokoro narration. the source zip deliberately omits all audio. building without the optional `assets` folder keeps sample text and timestamps, plus full playback for recordings and imports. the speech model is excluded.
