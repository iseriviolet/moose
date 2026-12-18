# moose · windows backend handoff

the windows backend uses the native commands in `src/native.ts` and types in `src/contract.ts`. slice 3b adds latex math prompts, validated interactive visuals (`plot2d`, `plot3d`, `chart`, `mermaid`), local video playback (`recorder.video` / `video_chunk`), optional youtube audio retention (`keepAudio`), and a narrow youtube `frame-src` csp. release version files remain `0.3.0` until the frontend wires slice 3b and bumps `0.4.0` together.

see `src/ImportSheet.tsx` for import controls, `src/imports.ts` for language selection and save snapshots, `src/useWorkspace.ts` for commit and rescan, `src/Reader.tsx` for playback, export and retry, and `src/visualContract.ts` for shared client-side visual validation.

## slice 3b · math, visual studio, video playback and optional youtube audio

use `library`, `media`, `recorder`, `loadVideo` and `problem` from `src/native.ts`, `appendAnswer` and `withTranscript` from `src/desktop.ts`, `prepareImport` from `src/imports.ts`, and `validVisual` from `src/visualContract.ts`.

```ts
// new and updated signatures
recorder.video(lectureId: string): Promise<Blob>
loadVideo(lectureId: string, call?: typeof invoke): Promise<Blob>
validVisual(value: unknown, legacy?: boolean): value is ChatVisual

interface Lecture {
  sourceKind?: 'recorded' | 'youtube' | 'file'
  mediaKind?: 'audio' | 'video'
  sourceUrl?: string
  sourceChannel?: string
  transcriptSource?: 'deepgram' | 'youtube_captions' | 'local'
  language?: string
  // ...existing required fields unchanged
}

type YoutubeImport = ImportOptions & { url: string; keepAudio?: boolean } & (
  { mode: 'deepgram' | 'audio_only' } | { mode: 'captions'; language: Exclude<ImportLanguage, 'multi'> }
)

interface RecordingStatus {
  mimeType?: 'audio/ogg' | 'audio/wav'
  extension?: 'ogg' | 'wav'
  playbackParts?: number
  videoMimeType?: 'video/mp4' | 'video/webm'
  videoParts?: number
  lectureId: string
  state: 'recording' | 'paused' | 'finished'
  durationSec: number
  chunks: number
  completed: number
  error: string | null
  transcribe: boolean
  language: string
}

type TutorAnswer = Pick<ChatMessage, 'contentMd' | 'citations'> & { visuals?: ChatVisual[] }
```

### 1. latex math in tutor and briefs

- **tutor (`tutor_ask`)**: the system prompt explicitly enables katex/latex (`$...$` inline math and `$$...$$` on separate lines for display equations) while keeping every existing grounding, untrusted-data, `[s1]` citation, and no-html rule intact.
- **briefs (`lecture_brief`)**: the prompt explicitly allows inline `$...$` formulas in `briefBullets` (with json-escaped backslashes like `"$\\frac{1}{2}$"`).
- **frontend rendering**: render `$...$` and `$$...$$` in tutor replies and lecture brief bullets using katex (`throwOnError: false`, raw html disabled, never `trust: true`), keeping `[1]` citation links active outside math spans.

### 2. interactive visual studio (`moose-visual`)

- **extraction and stripping**: `tutor_ask` strips every fenced ` ```moose-visual ... ``` ` block from `contentMd` before resolving `[s1]` citations (tolerating case differences, optional spaces after ```` ``` ````, and extra info-string words on the opening fence line), so prose and citation numbering stay clean and unclosed or malformed blocks never leak raw json or fake citations.
- **strict validation**: each block must be strict json `{"kind":"plot2d"|"plot3d"|"chart"|"mermaid","title":"...","spec":{...}}` with no unknown keys, title 1–120 chars (no `<`, `>`, control chars, or rtl override), serialized `spec` <= 16,384 utf-8 bytes, and finite numbers (`|x| <= 1e12`). malformed blocks are dropped silently. at most 3 visuals are returned per reply with deterministic ids `v1`, `v2`, `v3`.
- **persistence**: `appendAnswer` in `src/desktop.ts` validates and persists `(answer.visuals ?? []).filter(v => validVisual(v)).slice(0, 3)` onto the assistant `ChatMessage` (older answers without `visuals` still save `[]`). `checkedStudy` validates `messages[].visuals` on load and restore (accepting legacy seed presets via `validVisual(v, true)`).
- **spec shapes (`ChatVisual.spec` is a json string, or raw flowchart text for raw `mermaid`)**:
  - **`plot2d`**:
    ```json
    {
      "xRange": [-3, 3],
      "yRange": [-3, 5],
      "xLabel": "x",
      "yLabel": "y",
      "curves": [{ "expr": "(x^2-1)/(x-1)", "label": "f(x)", "color": "moss", "dashed": false }],
      "points": [{ "x": 1, "y": 2, "label": "hole (1, 2)", "style": "open" }],
      "asymptotes": [{ "axis": "x", "value": 1, "label": "x = 1" }],
      "sliders": [{ "name": "a", "label": "a", "min": -3, "max": 3, "step": 0.1, "value": 1 }]
    }
    ```
    bounds: 1–12 `curves`, 0–128 `points` (`style`: `open` | `filled`), 0–16 `asymptotes` (`axis`: `x` | `y`), 0–8 `sliders`. colors: `moss` | `peach` | `wheat` | `heather`.
  - **`plot3d`**:
    ```json
    {
      "expr": "a*sin(x)*cos(y)",
      "xRange": [-3, 3],
      "yRange": [-3, 3],
      "xLabel": "x",
      "yLabel": "y",
      "zLabel": "z",
      "sliders": [{ "name": "a", "label": "a", "min": -3, "max": 3, "step": 0.1, "value": 1 }]
    }
    ```
    bounds: 0–8 `sliders`.
  - **safe expression grammar (`plot2d` & `plot3d`)**: max 512 ascii chars; variables `x`, `pi`, `e` (plus `y` for `plot3d`) and distinct single lowercase slider names `a`–`z` (never shadowing `x`, `y`, `e`); operators `+ - * / ^`, parentheses, decimal numbers; functions `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `sqrt`, `abs`, `exp`, `log`, `ln`, `log10`, `floor`, `ceil`, `min`, `max`, `pow`. **never pass `expr` to `eval` or `new Function`**; evaluate with a dedicated recursive-descent math parser in the frontend.
  - **`chart`**:
    ```json
    {
      "chartType": "bar",
      "xLabel": "group",
      "yLabel": "count",
      "series": [{ "label": "A", "color": "peach", "points": [{ "x": "first", "y": 3 }] }]
    }
    ```
    bounds: `chartType` in `bar` | `line` | `scatter`; 1–12 `series`; 1–512 `points` per series (`x` string label or finite number, `y` finite number).
  - **`mermaid`**: either structured json:
    ```json
    {
      "direction": "TD",
      "nodes": [{ "id": "a", "label": "Start" }, { "id": "b", "label": "End" }],
      "edges": [{ "from": "a", "to": "b", "label": "next" }]
    }
    ```
    (1–64 nodes with unique ids `^[A-Za-z][A-Za-z0-9_]{0,31}$` excluding `constructor`/`prototype`/`end`; 0–128 edges referencing existing node ids) **or** safe raw directed flowchart text (`flowchart TD|LR` or `graph TD|LR`, 1–64 `from --> to` lines with optional plain `[label]`, no directives, click handlers, styling, html, or reserved ids).

### 3. local video playback (`recorder.video` and `video_chunk`)

- **when video is created**: `file_import` for `.mp4`, `.webm`, and `.mkv` always extracts the 32 kbps mono opus stream for deepgram/retry AND probes the open file handle via `ffprobe` (`fd:` only; user paths never appear on cli args). if a real video stream exists (ignoring `attached_pic` cover art), it writes a webview2-playable `video.mp4` or `video.webm` into `audio-v1/<id>/`:
  - `.mp4` with `h264` + `aac` + `yuv420p` -> fast stream-copy remux (`-c copy -movflags +faststart`) to `video.mp4`.
  - `.webm` with `vp8`/`vp9`/`av1` + `opus`/`vorbis` + `yuv420p` -> fast stream-copy remux to `video.webm`.
  - `.mkv` or other codecs/pixel formats (or failed copy) -> bounded transcode to `video.mp4` (`scale='trunc(min(1280,iw)/2)*2':-2`, `libx264`, `yuv420p`, `veryfast`, `crf 24`, `aac 96k`, `+faststart`, max 1 gib).
  - audio-only `.mp3`/`.m4a`/`.wav`/`.ogg`/`.opus`/`.flac`, audio-only `.webm`, and mic recordings never create a video file and never set `videoMimeType`/`videoParts`.
- **playback and cleanup**: `RecordingStatus` exposes `videoMimeType` (`video/mp4` | `video/webm`) and `videoParts` (1–256 slices of up to 4 mib each). call `URL.createObjectURL(await recorder.video(id))` (backed by native `video_chunk({ lectureId, index })`) and revoke the url on unmount. `library.deleteLecture` calls `audio_delete`, removing the entire `audio-v1/<id>/` folder including local video.
- **reader gating**: show video playback only for video lessons (`lecture.mediaKind === 'video'`, or pre-0.4.0 youtube lectures with `lecture.sourceKind === 'youtube' && lecture.sourceUrl`). `prepareImport` sets `mediaKind: 'video'` for youtube imports and local files whose native status reports `videoMimeType`, and `'audio'` otherwise; `finishSession` sets `mediaKind: 'audio'`. `storage.rs` allows `mediaKind` and blocks `videoBytes`, `videoBase64`, and `videoPath` in `private_fields`.
- **new error codes (`problem(code)`)**: `no_video`, `missing_ffprobe`, `video_size`.

### 4. optional youtube audio retention (`keepAudio`)

- **default (`keepAudio: true` or omitted)**: unchanged from 0.3.0; downloads and converts compact 32 kbps opus audio for offline reader playback and **save audio**.
- **`keepAudio: false` + `mode: 'captions'`**: skips `yt-dlp` audio download and `ffmpeg` conversion completely (`~0 mb` on disk). uses `probe.durationSec`, writes caption windows, and marks `finished`, `captions`, and `no_audio`. `status` has `chunks > 0`, `completed === chunks`, `playbackParts: 0`, and omits `mimeType`/`extension`. `recorder.audio(id)` throws `'no_audio'`. `withTranscript` handles `playbackParts === 0` cleanly.
- **`keepAudio: false` + `mode: 'deepgram'`**: extracts temporary opus (`ephemeral_audio`) so deepgram and retry work. if any chunk fails, `audio.ogg` stays on disk until retry succeeds. once all chunks finish (`completed === chunks`), the backend writes `no_audio`, deletes `audio.ogg`, and emits updated `moose-progress` with `playbackParts: 0` (startup recovery also finishes any interrupted cleanup).
- **`mode: 'audio_only'`**: always keeps audio even if `keepAudio: false` is passed.

### 5. csp and youtube embeds (`src-tauri/tauri.conf.json`)

- **narrow `frame-src` change only**: `frame-src` was widened from `'none'` to `frame-src https://www.youtube-nocookie.com https://www.youtube.com;`. every other csp directive (`default-src 'none'`, `script-src 'self'`, `media-src 'self' data: blob:`, etc.) is strictly unchanged.
- **embed guidance**: build `<iframe>` URLs strictly from a validated 11-character youtube video id (prefer `https://www.youtube-nocookie.com/embed/<videoId>`). because `script-src 'self'` blocks remote scripts, do not inject YouTube's external IFrame API `<script>` tag; control seeks via iframe `src` start parameter or safe `postMessage` and keep an external-link copy fallback when a creator disables embedding.

## slice 3a · reader and import handoff

use `media`, `recorder` and `problem` from `src/native.ts`. types and the runtime `importLanguages` array live in `src/contract.ts`.

```ts
media.toolsStatus(): Promise<MediaToolsStatus>
media.youtubeProbe(url: string): Promise<YoutubeProbe>
media.youtubeImport(options: YoutubeImport): Promise<Transcription>
media.fileImport(options: FileImport): Promise<Transcription>
media.onProgress(fn: (event: ImportProgress) => void): Promise<() => void>
recorder.audio(lectureId: string): Promise<Blob>
recorder.exportAudio(lectureId: string): Promise<{blob: Blob, mimeType: string, extension: 'ogg' | 'wav'}>

type MediaToolsStatus = { ytdlp: boolean, ffmpeg: boolean }
type YoutubeProbe = {
  videoId: string, title: string, channel: string, durationSec: number,
  sourceUrl: string, manualCaptions: string[], autoCaptions: string[]
}
type ImportLanguage = 'en'|'pt-BR'|'es'|'fr'|'de'|'multi'|'en-US'|'en-GB'|'pt'|'pt-PT'|'es-419'
type ImportOptions = { lectureId: string, language: ImportLanguage, glossaryTerms?: string[] }
type YoutubeImport = ImportOptions & {url: string} & (
  {mode: 'deepgram'|'audio_only'} | {mode: 'captions', language: Exclude<ImportLanguage,'multi'>}
)
type FileImport = ImportOptions & {filePath: string, mode: 'deepgram'|'audio_only'}
type Transcription = {status: RecordingStatus, segments: TranscriptSegment[]}
type ImportProgress = {
  lectureId: string|null,
  stage: 'probing'|'captions'|'downloading'|'converting'|'transcribing'|'ready'|'error',
  error: string|null
}
// optional additions to Lecture
interface Lecture {
  sourceKind?: 'recorded'|'youtube'|'file'
  sourceUrl?: string
  sourceChannel?: string
  transcriptSource?: 'deepgram'|'youtube_captions'|'local'
  language?: string
}
```

1. **check tools.** native commands are `media_tools_status`, `youtube_probe` with `{url}`, and `youtube_import` or `file_import` with `{options}`. youtube needs yt-dlp, both imports need ffmpeg. on windows, `winget install -e --id yt-dlp.yt-dlp --source winget` includes deno and ffmpeg as dependencies. for ffmpeg alone use `winget install -e --id yt-dlp.FFmpeg --source winget`. check status again after installation. existing playback needs neither tool.
2. **choose input.** probe a single https video and store only the returned canonical `sourceUrl`. accepted hosts are youtube.com, www.youtube.com, m.youtube.com and youtu.be. extra watch parameters and playlists are rejected. render titles and channels as text. for files use a local absolute path from native drag and drop or a picker. supported extensions are mp3, m4a, wav, ogg, opus, flac, webm, mp4 and mkv. keep paths out of study records. only the converted copy belongs to moose.
3. **choose language and mode.** show creator captions first, then automatic tracks. match exact code, base code, then variants including `-orig`, ignoring case. for example `en` can use `en-US` and `pt-BR` can use `pt`. youtube may offer automatically translated tracks. captions require a specific language. missing or invalid tracks fail without charging. [nova-3 language codes](https://developers.deepgram.com/docs/models-languages-overview) include [multi for switching languages](https://developers.deepgram.com/docs/nova-3-language-prompting). this selects speech recognition, not translation. the subject glossary is optional. only deepgram requests include nonempty terms, with a conservative 450-byte send budget including separators to stay below the [500-token limit](https://developers.deepgram.com/docs/keyterm). order terms by importance. captions ignore the glossary.
4. **import and save.** allocate a fresh `uid()` and await the import. the command publishes local audio atomically and returns a transcript snapshot. it does not insert a library row. create the lecture with the selected subject and title, actual `status.durationSec`, `status.language`, source kind, and youtube channel/url where applicable. use `youtube_captions`, `deepgram` or `local` for transcript source. set lecture status to `ready` when `status.completed === status.chunks`, otherwise `queued_transcribe`. save the returned `segments` under `db.transcripts[id]`, omit sample mappings and call `capture.scan()` after insertion to catch early events. if saving fails, retain the id and retry saving the row without reimporting. `recorder.list()` includes finished imports even after interruption.
5. **observe locally.** `media.onProgress` listens on `moose-import-progress`. a standalone probe has null lecture id. ready means the selected operation succeeded, including an audio-only save. use `recorder.onProgress` for chunk counts and errors on `moose-progress`, then `recorder.read(id)` for actual text. unsubscribe both on teardown. never persist progress or trigger a backup from it. deepgram runs asynchronously after conversion. missing credentials or provider errors leave playable audio queued. only an explicit `recorder.retry(id)` submits pending audio-only windows. captions mark every window complete. retry never converts captions into a paid job.
6. **play and export.** use the regular reader player. `RecordingStatus` adds optional `mimeType` (`audio/ogg` or `audio/wav`), `extension` (`ogg` or `wav`) and `playbackParts`. `chunks` counts transcription windows, independent of playback parts. for save audio, use the existing blob or `recorder.exportAudio(id)`, create an object url, provide a safe filename with the returned extension, and revoke the url after use. the helper returns bytes without writing a second copy. use `library.deleteLecture` for removal.
7. **storage.** imports and successfully converted mic recordings use one seekable mono 32 kbps ogg opus stream, about 14.4 mb per hour plus container overhead. the durable queue maps five-minute windows onto this stream. ffmpeg decodes a single window to 16 khz mono wav in memory per deepgram request. retry of compact audio needs ffmpeg. this avoids keeping duplicate audio. capture retains pcm until conversion succeeds and temporarily needs space for a second pcm copy. old recordings remain in place. grouped lines keep the first timestamp and last end, breaking at a long pause, a complete sentence after 72 characters or eight seconds, or around 28 seconds or 300 characters, subject to available timestamps. old local sidecars are grouped on read. the original files remain intact.

## typed calls

all names below are exported by `src/native.ts`. result types are in `src/contract.ts` except `Library` in `src/model.ts`. `Provider` accepts only `deepgram` or `openrouter`. show errors with `problem(error)`. a successful key check resolves to status. a stored key can still be invalid.

```ts
providerKeys.status(): Promise<KeyStatus>
providerKeys.store(provider: Provider, key: string): Promise<KeyStatus>
providerKeys.clear(provider: Provider): Promise<KeyStatus>
providerKeys.test(provider: Provider): Promise<KeyStatus>

recorder.start(options: RecordingOptions): Promise<RecordingStatus>
recorder.pause(lectureId: string): Promise<RecordingStatus>
recorder.resume(lectureId: string): Promise<RecordingStatus>
recorder.finish(lectureId: string): Promise<RecordingStatus>
recorder.discard(lectureId: string): Promise<void>
recorder.status(lectureId: string): Promise<RecordingStatus>
recorder.list(): Promise<RecordingStatus[]>
recorder.audio(lectureId: string): Promise<Blob>
recorder.video(lectureId: string): Promise<Blob>
recorder.deleteAudio(lectureId: string): Promise<void>
recorder.read(lectureId: string): Promise<Transcription>
recorder.retry(lectureId: string): Promise<RecordingStatus>
recorder.onProgress(fn: (s: RecordingStatus) => void): Promise<() => void>

library.deleteLecture(db: Library, lectureId: string): Promise<{next: Library, audioError: string | null}>
library.ask(request: TutorRequest): Promise<TutorAnswer>
library.brief(lectureId: string, model?: string, localOnly?: boolean): Promise<LectureBrief>
```

| wrapper group | native commands in order |
| --- | --- |
| provider keys | `provider_key_status`, `provider_key_store`, `provider_key_clear`, `provider_key_test` |
| capture | `recording_start`, `recording_pause`, `recording_resume`, `recording_finish`, `recording_discard`, `recording_status`, `recording_list` |
| audio, video and text | `audio_chunk` returns binary pcm chunks or contiguous ogg byte ranges, `video_chunk` returns binary mp4/webm byte ranges (up to 4 mib per part), `audio_delete`, `transcribe_read`, `transcribe_retry`, local event `moose-progress` |
| study | `library_write` followed by `audio_delete` for explicit deletion, `tutor_ask`, `lecture_brief` |

## integration order

1. use uncontrolled password inputs. clear them immediately after handing off the new value. never persist form values in the library, debug output or analytics. only `{deepgram,openrouter,persistent}` booleans come back. windows credential manager stores each provider separately from drive pairing. other operating systems use process memory. `test` calls the [deepgram token check](https://developers.deepgram.com/guides/fundamentals/authenticating) or [openrouter key check](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key). neither submits user study material.
2. create an id with `uid()` and save session metadata including its subject and start time. allow one active recording. call `recorder.start({lectureId,language:subject.language,glossaryTerms:subject.glossaryTerms,transcribe})`. set `transcribe` to true only if the user wants to send audio and terms to deepgram as chunks close. local mode leaves everything queued until explicit retry. the language defaults to [brazilian portuguese](https://developers.deepgram.com/changelog/2026/5/13). use a short glossary. the local ceiling is 100 terms and 1,500 combined utf-8 bytes including separators. the service can impose tighter [keyterm limits](https://developers.deepgram.com/docs/keyterm).
3. subscribe once and call the returned unlisten function on teardown. progress contains `{lectureId,state,durationSec,chunks,completed,error,transcribe,language}` (`transcribe` and `language` come from persisted `options.json`, defaulting to `false` and `pt-BR` if missing from older metadata, and are preserved by `recorder.list()` and `recorder.status()` for recovery). use the sample clock for marker positions. state is `recording`, `paused` or `finished`. use the return values of control commands immediately. keep progress in temporary view state. it never calls drive. `discard` removes unfinished local files. previously submitted audio cannot be recalled.
4. on finish create the lecture with the returned duration in seconds. set `endedAt` from the wall clock. omit a sample mapping. use `queued_transcribe` until all chunks have completed. call `recorder.read(id)` after finish, on completion changes and after restart. replace `db.transcripts[id]` with the returned `segments` for a locally recorded lecture. guard against stale async results after deletion or restore. save the updated library. a completed silent chunk can return zero segments. use `recorder.list()` to reconcile interrupted sessions and recordings after a crash. resume or finish paused recordings by id. never overwrite a restored transcript with missing local audio.
5. `retry` explicitly submits all remaining sealed chunks for that lecture. it returns current status immediately, including any prior error. wait for progress or read again. the queue survives restarts. no automatic resend on startup. if a network failure hides a successful provider response, a retry could consume credit twice. progress does not contain transcript text. the service uses [prerecorded speech](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded) with [utterance timestamps](https://developers.deepgram.com/docs/utterances) and [smart formatting](https://developers.deepgram.com/docs/smart-format).
6. use `URL.createObjectURL(await recorder.audio(id))` as the audio source, then revoke the url when leaving the reader. the loader assembles one seekable ogg or wav for a finished lecture. it reads the complete recording into memory. avoid preloading multiple lectures. explicit deletion through `library.deleteLecture(db,id)` saves the updated records first. apply `next` even on an audio cleanup warning. retry `deleteAudio` if needed. restoring a backup never removes local audio.
7. after awaiting `library.save(db)`, call `library.ask({question, model, lectureId, subjectId, threadId, atSec})`. only question is required. lecture and subject restrict retrieval. provide a lecture id for a specific playback position. the request sends a bounded selection of schedule, index, nearby markers, transcript excerpts and optional recent thread turns to [openrouter](https://openrouter.ai/openrouter/free). the default is `openrouter/free`. alternate models may cost money. display `contentMd` as untrusted markdown, with raw html disabled. render numbered references from the returned `citations` array, starting at 1. only recognized source labels produce links. a model can omit citations. never synthesize timestamps from model prose.
8. `library.brief(id, model, true)` uses local excerpts only. omit the final argument to use openrouter if configured. an absent key or malformed generated brief falls back to excerpts. service failures return an error, so the ui can offer local mode. apply the returned title, topic tags and brief bullets after review. the helper never changes a lecture by itself.

## storage and upgrade limits

- keep the original windows app identifier. milestone 1 sqlite rows, encrypted snapshots, pairing and recovery copies use their existing formats. loading fills missing transcript and sample maps with empty objects. there is no script redeployment. use empty arrays for the six study collections plus empty `samples` and `transcripts` maps to start fresh. leave settings, sync and the credential store intact.
- local sqlite holds up to 16 mib of json per library. the existing bridge limits the entire study snapshot to 2 mib of utf-8 json before encryption, including transcripts. a large library may exceed that limit after several long lectures. the app returns `large` without uploading a truncated copy. no automatic two-way sync or audio backup. old preview builds cannot safely edit the upgraded library.
- local audio and transcript sidecars are unencrypted files under the windows app data directory in `audio-v1`. active capture and legacy storage use 16 khz mono signed 16-bit pcm, 9.6 mb per five minutes and about 115 mb per hour. a partial file is flushed about once a second. each complete chunk stays pending until its matching transcript is written atomically. a power failure can lose recent unflushed samples. keep audio on a private device.
- only windows supports capture in this milestone. confirm the default input device, permission prompts, recorded sound, playback, credential persistence and a live service round trip separately before classroom use. tests substitute synthetic audio, a memory vault, loopback http and simulated drive.

## build and test

from the repository root with dependencies installed, run the following for offline verification.

```powershell
npm.cmd run check
npm.cmd run build
npm.cmd test
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline
```

build the per-user nsis installer with a start menu folder and the standalone executable together. the first build may fetch bundling tools. the installer goes in `src-tauri/target/release/bundle/nsis` and the standalone file in `src-tauri/target/release/moose.exe`.

```powershell
npm.cmd run tauri -- build --ci --bundles nsis
```
