//! Single seekable Opus stream per lecture. The queue indexes 300s windows
//! of that stream; only the window currently being submitted is decoded.
use super::*;
pub(super) mod video;
use serde_json::Value;
use std::{
    env,
    process::{Command, Stdio},
};

fn find(name: &str) -> Option<PathBuf> {
    let exe = format!("{name}{}", env::consts::EXE_SUFFIX);
    let mut dirs: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .collect();
    if cfg!(windows) {
        for key in ["LOCALAPPDATA", "ProgramFiles", "APPDATA"] {
            let Some(base) = env::var_os(key).map(PathBuf::from) else {
                continue;
            };
            let root = if key == "LOCALAPPDATA" {
                base.join("Microsoft/WinGet")
            } else {
                base.join("WinGet")
            };
            dirs.extend([
                root.join("Links"),
                base.join(name),
                base.join(name).join("bin"),
                base.join("Programs").join(name),
                base.join("Programs").join(name).join("bin"),
            ]);
            for package in fs::read_dir(root.join("Packages"))
                .into_iter()
                .flatten()
                .flatten()
            {
                let label = package.file_name().to_string_lossy().to_ascii_lowercase();
                if ![
                    "yt-dlp.ffmpeg_",
                    "gyan.ffmpeg_",
                    "yt-dlp.yt-dlp_",
                    "denoland.deno_",
                ]
                .iter()
                .any(|p| label.starts_with(p))
                {
                    continue;
                }
                dirs.extend([package.path(), package.path().join("bin")]);
                for child in fs::read_dir(package.path()).into_iter().flatten().flatten() {
                    dirs.push(child.path().join("bin"));
                }
            }
        }
    }
    dirs.into_iter().map(|p| p.join(&exe)).find(|p| p.is_file())
}

#[derive(Serialize)]
pub struct Tools {
    ytdlp: bool,
    ffmpeg: bool,
}
#[tauri::command]
pub fn media_tools_status() -> Tools {
    Tools {
        ytdlp: find("yt-dlp").is_some(),
        ffmpeg: find("ffmpeg").is_some(),
    }
}

fn command(exe: &Path, dir: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.current_dir(dir)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

fn youtube(raw: &str) -> Result<(&str, String)> {
    const BAD: &str = "youtube_url";
    let (host, path) = raw
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .ok_or(BAD)?;
    let code = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    let value = match host {
        "youtu.be" => path,
        "youtube.com" | "www.youtube.com" | "m.youtube.com" => path
            .strip_prefix("watch?v=")
            .or_else(|| path.strip_prefix("shorts/"))
            .or_else(|| path.strip_prefix("embed/"))
            .or_else(|| path.strip_prefix("live/"))
            .ok_or(BAD)?,
        _ => return Err(BAD),
    };
    let id = if let Some((id, q)) = value.split_once('?') {
        if path.starts_with("watch?")
            || q.len() > 128
            || !["si=", "t=", "start="]
                .iter()
                .any(|k| q.strip_prefix(k).is_some_and(code))
        {
            return Err(BAD);
        }
        id
    } else {
        value
    };
    if id.len() != 11 || !code(id) {
        return Err(BAD);
    }
    Ok((id, format!("https://www.youtube.com/watch?v={id}")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    video_id: String,
    title: String,
    channel: String,
    duration_sec: f64,
    source_url: String,
    manual_captions: Vec<String>,
    auto_captions: Vec<String>,
}
fn languages(v: &Value) -> Vec<String> {
    let mut codes = vec![];
    if let Some(map) = v.as_object() {
        for (key, formats) in map {
            if key == "live_chat"
                || key.len() > 32
                || !key.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                || !formats.as_array().is_some_and(|a| {
                    a.iter()
                        .any(|f| matches!(f["ext"].as_str(), Some("vtt" | "json3")))
                })
            {
                continue;
            }
            codes.push(key.clone());
        }
    }
    codes.sort();
    codes
}
fn normalized(s: &str) -> String {
    let mut parts = s.split('-');
    let mut code = parts.next().unwrap_or_default().to_ascii_lowercase();
    for p in parts {
        code.push('-');
        code.push_str(&if p.len() == 2 {
            p.to_ascii_uppercase()
        } else {
            p.to_ascii_lowercase()
        });
    }
    code
}
fn track<'a>(codes: &'a [String], language: &str) -> Option<&'a str> {
    let base = language.split('-').next()?;
    codes
        .iter()
        .filter(|s| {
            s.split('-')
                .next()
                .is_some_and(|v| v.eq_ignore_ascii_case(base))
        })
        .min_by_key(|s| {
            if s.eq_ignore_ascii_case(language) {
                0
            } else if s.eq_ignore_ascii_case(base) {
                1
            } else if s.ends_with("-orig") {
                2
            } else {
                3
            }
        })
        .map(String::as_str)
}

trait Downloader {
    fn run(&self, dir: &Path, args: &[&str], url: &str) -> Result<Vec<u8>>;
}
struct Yt;
impl Downloader for Yt {
    fn run(&self, dir: &Path, args: &[&str], url: &str) -> Result<Vec<u8>> {
        let mut cmd = command(&find("yt-dlp").ok_or("missing_ytdlp")?, dir);
        cmd.args([
            "--ignore-config",
            "--no-plugin-dirs",
            "--no-remote-components",
            "--no-playlist",
            "--no-progress",
            "--no-cache-dir",
            "--socket-timeout",
            "20",
            "--retries",
            "2",
            "--no-warnings",
        ]);
        // A GUI launched before winget finished also needs the dependency directories.
        let mut dirs: Vec<_> = ["deno", "ffmpeg"]
            .iter()
            .filter_map(|n| find(n))
            .filter_map(|p| p.parent().map(Path::to_path_buf))
            .collect();
        dirs.extend(
            env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
        );
        if let Ok(path) = env::join_paths(dirs) {
            cmd.env("PATH", path);
        }
        let output = cmd
            .args(args)
            .arg("--")
            .arg(url)
            .output()
            .map_err(|_| "missing_ytdlp")?;
        if !output.status.success() {
            return Err("youtube_failed");
        }
        Ok(output.stdout)
    }
}
fn probe(yt: &impl Downloader, dir: &Path, input: &str) -> Result<Probe> {
    let (id, url) = youtube(input)?;
    let bytes = yt.run(dir, &["--dump-single-json", "--skip-download"], &url)?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|_| "youtube_failed")?;
    if v["id"] != id || v["is_live"] == true || v.get("entries").is_some() {
        return Err("youtube_failed");
    }
    let duration = v["duration"]
        .as_f64()
        .filter(|t| *t > 0. && *t <= 604800.)
        .ok_or("youtube_failed")?;
    Ok(Probe {
        video_id: id.into(),
        source_url: url,
        duration_sec: duration,
        title: v["title"]
            .as_str()
            .unwrap_or(id)
            .chars()
            .take(512)
            .collect(),
        channel: v["channel"]
            .as_str()
            .or_else(|| v["uploader"].as_str())
            .unwrap_or_default()
            .chars()
            .take(256)
            .collect(),
        manual_captions: languages(&v["subtitles"]),
        auto_captions: languages(&v["automatic_captions"]),
    })
}
fn subtitles(
    yt: &impl Downloader,
    dir: &Path,
    p: &Probe,
    language: &str,
) -> Result<(String, bool)> {
    let (flag, code) = track(&p.manual_captions, language)
        .map(|s| ("--write-subs", s))
        .or_else(|| track(&p.auto_captions, language).map(|s| ("--write-auto-subs", s)))
        .ok_or("captions_missing")?;
    yt.run(
        dir,
        &[
            "--skip-download",
            flag,
            "--sub-langs",
            code,
            "--sub-format",
            "vtt/json3",
            "-o",
            "track.%(ext)s",
        ],
        &p.source_url,
    )?;
    for ext in ["vtt", "json3"] {
        let file = dir.join(format!("track.{code}.{ext}"));
        if file.is_file() && size(&file)? <= 16 * 1024 * 1024 {
            return Ok((io(fs::read_to_string(file))?, ext == "json3"));
        }
    }
    Err("captions_missing")
}

fn local_file(path: &Path) -> Result<File> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !path.is_absolute()
        || !matches!(
            ext.as_str(),
            "mp3" | "m4a" | "wav" | "ogg" | "opus" | "flac" | "webm" | "mp4" | "mkv"
        )
    {
        return Err("media_file");
    }
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
        || path.to_string_lossy()[2..].contains(':')
    {
        return Err("media_file");
    }
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err("media_file");
    }
    File::open(path).map_err(|_| "media_file")
}

const CONVERT: &str = "conversion";
pub(super) const STREAM: &str = "audio.ogg";
const META: &str = "opus.json";
pub(super) fn compact_duration(dir: &Path) -> Result<Option<f64>> {
    if !dir.join(META).is_file() {
        return Ok(None);
    }
    let seconds: f64 = read_json(&dir.join(META))?;
    if !(seconds > 0. && seconds <= 604800.)
        || (!dir.join("no_audio").is_file() && !dir.join(STREAM).is_file())
    {
        return Err(IO);
    }
    Ok(Some(seconds))
}

// Under the queue lock, after an atomic transcript commit, or during startup.
// Write the marker first so a crash between the two operations is recoverable.
pub(super) fn finish_ephemeral(dir: &Path) -> Result<()> {
    if !dir.join("ephemeral_audio").is_file() {
        return Ok(());
    }
    let duration = compact_duration(dir)?.ok_or(IO)?;
    let n = (duration / 300.).ceil() as usize;
    if !(0..n).all(|i| done(dir, i).is_file()) {
        return Ok(());
    }
    io(fs::write(dir.join("no_audio"), []))?;
    if io(dir.join(STREAM).try_exists())? {
        io(fs::remove_file(dir.join(STREAM)))?
    }
    io(fs::remove_file(dir.join("ephemeral_audio")))
}

fn ffmpeg(dir: &Path) -> Result<Command> {
    let mut cmd = command(&find("ffmpeg").ok_or("missing_ffmpeg")?, dir);
    cmd.args(["-nostdin", "-v", "error", "-xerror", "-n"]);
    Ok(cmd)
}
fn encode(dir: &Path, source: File, raw: bool) -> Result<f64> {
    let mut cmd = ffmpeg(dir)?;
    // Seekable file descriptor, including MP4 with its index at the end.
    // No user path is interpreted by ffmpeg. Disable nested files/network protocols.
    cmd.stdin(source).args(["-protocol_whitelist", "fd"]);
    if raw {
        cmd.args(["-f", "s16le", "-ar", "16000", "-ac", "1"]);
    } else {
        cmd.args([
            "-format_whitelist",
            "mp3,mov,matroska,webm,wav,ogg,flac,aac",
        ]);
    }
    let out = cmd
        .args([
            "-i",
            "fd:",
            "-map",
            "0:a:0",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-af",
            "asetpts=N/SR/TB",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "libopus",
            "-b:a",
            "32k",
            "-vbr",
            "off",
            "-progress",
            "pipe:1",
            "-f",
            "ogg",
            "--",
            STREAM,
        ])
        .output()
        .map_err(|_| CONVERT)?;
    if !out.status.success() {
        return Err(CONVERT);
    }
    let seconds = String::from_utf8_lossy(&out.stdout)
        .lines()
        .rev()
        .find_map(|s| s.strip_prefix("out_time_us=")?.parse::<u64>().ok())
        .ok_or(CONVERT)? as f64
        / 1e6;
    if seconds <= 0. || seconds > 604800. || size(&dir.join(STREAM))? < 100 {
        return Err(CONVERT);
    }
    io(io(OpenOptions::new().write(true).open(dir.join(STREAM)))?.sync_all())?;
    Ok(seconds)
}

// Decode precisely one queue window for the existing lossless WAV upload path.
pub(super) fn window(source: File, index: usize) -> Result<Vec<u8>> {
    let out = ffmpeg(&env::temp_dir())?
        .stdin(source)
        .args([
            "-protocol_whitelist",
            "fd",
            "-ss",
            &(index * 300).to_string(),
            "-i",
            "fd:",
            "-t",
            "300",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "s16le",
            "--",
            "pipe:1",
        ])
        .output()
        .map_err(|_| CONVERT)?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err(CONVERT);
    }
    Ok(out.stdout)
}

pub(super) fn compress(rec: &Recorder, id: &str) -> Result<()> {
    if find("ffmpeg").is_none() {
        return Ok(());
    }
    let dir = rec.locate(id)?;
    let generation = io(fs::read(dir.join("generation")))?;
    let tmp = io(tempfile::tempdir_in(&rec.root))?;
    let n = count(&dir)?;
    let mut input = io(tempfile::tempfile_in(tmp.path()))?;
    for i in 0..n {
        io(std::io::copy(
            &mut io(File::open(pcm(&dir, i)))?,
            &mut input,
        ))?;
    }
    let seconds = io(input.stream_position())? as f64 / (2 * RATE) as f64;
    io(input.rewind())?;
    let actual = encode(tmp.path(), input, true)?;
    if (actual - seconds).abs() > 0.001 {
        return Err(CONVERT);
    }
    let _lock = rec.gate.lock().map_err(|_| IO)?;
    if io(fs::read(dir.join("generation")))? != generation {
        return Err(IO);
    }
    // The manifest is the atomic switch. Never remove PCM before it commits.
    io(fs::rename(tmp.path().join(STREAM), dir.join(STREAM)))?;
    write_json(&dir.join(META), &seconds)?;
    for i in 0..n {
        let _ = fs::remove_file(pcm(&dir, i));
    }
    Ok(())
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Captions,
    Deepgram,
    AudioOnly,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Import {
    lecture_id: String,
    language: String,
    #[serde(default)]
    glossary_terms: Vec<String>,
    mode: Mode,
    url: Option<String>,
    file_path: Option<PathBuf>,
    keep_audio: Option<bool>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    lecture_id: Option<&'a str>,
    stage: &'static str,
    error: Option<&'static str>,
}
pub(super) fn progress(
    app: &tauri::AppHandle,
    id: Option<&str>,
    stage: &'static str,
    error: Option<&'static str>,
) {
    let _ = app.emit(
        "moose-import-progress",
        Progress {
            lecture_id: id,
            stage,
            error,
        },
    );
}
#[tauri::command]
pub async fn youtube_probe(app: tauri::AppHandle, url: String) -> Result<Probe> {
    progress(&app, None, "probing", None);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let tmp = io(tempfile::tempdir())?;
        let mut p = probe(&Yt, tmp.path(), &url)?;
        for list in [&mut p.manual_captions, &mut p.auto_captions] {
            for code in list.iter_mut() {
                *code = normalized(code)
            }
            list.sort();
            list.dedup();
        }
        Ok(p)
    })
    .await
    .unwrap_or(Err(IO));
    progress(
        &app,
        None,
        if result.is_ok() { "ready" } else { "error" },
        result.as_ref().err().copied(),
    );
    result
}

fn prepare(
    rec: &Recorder,
    req: Import,
    is_yt: bool,
    yt: &impl Downloader,
    convert: impl FnOnce(&Path, File, bool) -> Result<f64>,
    emit: impl Fn(&'static str),
) -> Result<Transcript> {
    rec.writable()?;
    let id = &req.lecture_id;
    let dest = folder(&rec.root, id)?;
    if dest.exists() {
        return Err("audio_exists");
    }
    let language = normalized(&req.language);
    if !matches!(
        language.as_str(),
        "en" | "en-US"
            | "en-GB"
            | "pt-BR"
            | "pt"
            | "pt-PT"
            | "es"
            | "es-419"
            | "de"
            | "fr"
            | "multi"
    ) || (req.mode == Mode::Captions && (!is_yt || language == "multi"))
    {
        return Err("speech_options");
    }
    let cfg = Options {
        lecture_id: id.clone(),
        speech: Speech {
            language: Some(language.clone()),
            glossary_terms: if req.mode == Mode::Captions {
                vec![]
            } else {
                req.glossary_terms
            },
        },
        transcribe: req.mode == Mode::Deepgram,
    };
    cfg.speech.validate()?;
    let tmp = io(tempfile::tempdir_in(&rec.root))?;
    let dir = tmp.path().join("lecture");
    io(fs::create_dir(&dir))?;
    let mut text = None;
    let temporary = is_yt && req.keep_audio == Some(false) && req.mode != Mode::AudioOnly;
    let seconds = match (is_yt, req.url, req.file_path) {
        (true, Some(input), None) => {
            emit("probing");
            let p = probe(yt, tmp.path(), &input)?;
            if req.mode == Mode::Captions {
                emit("captions");
                text = Some(subtitles(yt, tmp.path(), &p, &language)?);
            }
            if temporary && req.mode == Mode::Captions {
                io(fs::write(dir.join("no_audio"), []))?;
                p.duration_sec
            } else {
                emit("downloading");
                yt.run(
                    tmp.path(),
                    &[
                        "--no-simulate",
                        "--fixup",
                        "never",
                        "-f",
                        "bestaudio/best",
                        "-o",
                        "source.media",
                    ],
                    &p.source_url,
                )?;
                emit("converting");
                if temporary {
                    io(fs::write(dir.join("ephemeral_audio"), []))?
                }
                convert(
                    &dir,
                    io(File::open(tmp.path().join("source.media")))?,
                    false,
                )?
            }
        }
        (false, None, Some(path)) => {
            let mut file = local_file(&path)?;
            emit("converting");
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if matches!(ext.as_str(), "mp4" | "webm" | "mkv") {
                video::prepare(&dir, &mut file, &ext)?;
            }
            convert(&dir, file, false)?
        }
        _ => return Err("media_file"),
    };
    write_json(&dir.join(META), &seconds)?;
    write_json(&dir.join("options.json"), &cfg)?;
    io(fs::write(
        dir.join("generation"),
        format!(
            "{:?}-{:?}",
            std::time::SystemTime::now(),
            tmp.path().file_name()
        ),
    ))?;
    io(fs::write(dir.join("finished"), []))?;
    if let Some((data, json)) = text {
        let rows = captions::parse(&data, json, id, seconds)?;
        // Mark every window complete, even during silent sections. No cloud fallback.
        let mut windows = vec![vec![]; (seconds / 300.).ceil() as usize];
        for row in rows {
            windows[(row.start_sec / 300.) as usize].push(row);
        }
        for (i, rows) in windows.iter().enumerate() {
            write_json(&done(&dir, i), rows)?
        }
        io(fs::write(dir.join("captions"), []))?;
    }
    io(fs::write(dir.join("imported"), []))?;
    let t = transcript(&dir, id, "finished")?;
    let _lock = rec.gate.lock().map_err(|_| IO)?;
    if dest.exists() {
        return Err("audio_exists");
    }
    io(fs::rename(&dir, dest))?;
    Ok(t)
}
async fn import(app: tauri::AppHandle, options: Import, is_yt: bool) -> Result<Transcript> {
    let id = options.lecture_id.clone();
    let worker = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let rec = worker.state::<Recorder>();
        let id = options.lecture_id.clone();
        prepare(&rec, options, is_yt, &Yt, encode, |stage| {
            progress(&worker, Some(&id), stage, None)
        })
    })
    .await
    .unwrap_or(Err(IO));
    match &result {
        Err(code) => progress(&app, Some(&id), "error", Some(code)),
        Ok(t) if t.status.transcribe => {
            let dir = app.state::<Recorder>().locate(&id)?;
            let rec = app.state::<Recorder>();
            let _guard = rec.gate.lock().map_err(|_| IO)?;
            let cfg: Options = read_json(&dir.join("options.json"))?;
            if !cfg.transcribe || cfg.lecture_id != id {
                return Err(IO);
            }
            progress(&app, Some(&id), "transcribing", None);
            for i in 0..t.status.chunks {
                enqueue(&app, &dir, i)
            }
        }
        Ok(_) => progress(&app, Some(&id), "ready", None),
    }
    result
}
#[tauri::command]
pub async fn youtube_import(app: tauri::AppHandle, options: Import) -> Result<Transcript> {
    import(app, options, true).await
}
#[tauri::command]
pub async fn file_import(app: tauri::AppHandle, options: Import) -> Result<Transcript> {
    import(app, options, false).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const URL: &str = "https://www.youtube.com/watch?v=abcdEF12_-3";
    #[test]
    fn strict_links() {
        for url in [
            URL,
            "https://youtu.be/abcdEF12_-3?si=abc_23",
            "https://m.youtube.com/shorts/abcdEF12_-3",
            "https://youtube.com/embed/abcdEF12_-3",
        ] {
            assert_eq!(youtube(url).unwrap().1, URL);
        }
        for url in [
            "http://youtu.be/abcdEF12_-3",
            "https://youtube.com:443/watch?v=abcdEF12_-3",
            "https://youtube.com.evil.org/watch?v=abcdEF12_-3",
            "https://user@youtube.com/watch?v=abcdEF12_-3",
            "--exec whoami",
            "https://youtube.com/playlist?list=abcdEF12_-3",
            "https://youtu.be/abc",
            "https://youtu.be/abcdEF12_-3?si=aa;dir",
            "https://youtu.be/abcdEF12_-3?list=test",
            "https://youtu.be/abcdEF12_-3%0a",
            "https://youtu.be/a/../abcdEF12_-3",
        ] {
            assert_eq!(youtube(url), Err("youtube_url"));
        }
        for suffix in [
            "&list=bad",
            "&v=other",
            "?si=abc",
            ";dir",
            " |dir",
            "\n",
            " --exec=bad",
            "#x",
            "$(foo)",
            "%20",
            "\\",
        ] {
            assert!(youtube(&format!("{URL}{suffix}")).is_err());
        }
    }
    struct Fixture;
    impl Downloader for Fixture {
        fn run(&self, dir: &Path, args: &[&str], url: &str) -> Result<Vec<u8>> {
            assert_eq!(url, URL);
            if args.contains(&"--dump-single-json") {
                return Ok(json!({"id":"abcdEF12_-3","duration":301,"title":"Practice","uploader":"Teacher","subtitles":{"en-US":[{"ext":"vtt"}],"live_chat":[{"ext":"json"}],"--exec":[{"ext":"vtt"}]},"automatic_captions":{"en":[{"ext":"json3"}],"pt":[{"ext":"vtt"}]}}).to_string().into_bytes());
            }
            if args.contains(&"--write-subs") || args.contains(&"--write-auto-subs") {
                let code = if args.contains(&"--write-subs") {
                    "en-US"
                } else {
                    "pt"
                };
                assert!(args.contains(&code));
                io(fs::write(
                    dir.join(format!("track.{code}.vtt")),
                    "WEBVTT\n\n00:01.000 --> 00:02.300\none\n\n05:00.200 --> 05:02.000\ntwo",
                ))?;
            } else {
                assert!(args.contains(&"bestaudio/best"));
                io(fs::write(dir.join("source.media"), b"fixture"))?;
            }
            Ok(vec![])
        }
    }
    fn fake_encoder(dir: &Path, mut input: File, raw: bool) -> Result<f64> {
        use std::io::Read;
        assert!(!raw);
        let mut bytes = vec![];
        input.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"fixture");
        io(fs::write(dir.join(STREAM), b"OggS"))?;
        Ok(301.)
    }
    fn request(mode: &str, lang: &str) -> Import {
        serde_json::from_value(json!({"lectureId":"sample","url":URL,"mode":mode,"language":lang,"glossaryTerms":["calculus"]})).unwrap()
    }
    #[test]
    fn caption_preference_no_upload_and_cleanup() {
        let tmp = tempfile::tempdir().unwrap();
        let rec = Recorder::open(tmp.path().to_owned()).unwrap();
        let p = probe(&Fixture, tmp.path(), URL).unwrap();
        assert_eq!(p.manual_captions, ["en-US"]);
        assert_eq!(p.channel, "Teacher");
        assert_eq!(track(&["en-orig".into()], "en"), Some("en-orig"));
        for lang in ["en", "pt-BR"] {
            let phases = Mutex::new(vec![]);
            let t = prepare(
                &rec,
                request("captions", lang),
                true,
                &Fixture,
                fake_encoder,
                |s| phases.lock().unwrap().push(s),
            )
            .unwrap();
            assert_eq!(
                *phases.lock().unwrap(),
                ["probing", "captions", "downloading", "converting"]
            );
            assert_eq!(t.status.completed, 2);
            assert!(!t.status.transcribe);
            assert_eq!(t.segments[1].end_sec, 301.);
            assert_eq!(t.status.playback_parts, 1);
            let dir = rec.locate("sample").unwrap();
            assert!(dir.join("captions").exists());
            assert!(!dir.join("source.media").exists());
            rec.remove("sample", false).unwrap();
            assert!(!dir.exists());
        }
        assert!(matches!(
            prepare(
                &rec,
                request("captions", "fr"),
                true,
                &Fixture,
                fake_encoder,
                |_| {}
            ),
            Err("captions_missing")
        ));
        assert!(matches!(
            prepare(
                &rec,
                request("deepgram", "bad"),
                true,
                &Fixture,
                fake_encoder,
                |_| {}
            ),
            Err("speech_options")
        ));
        assert!(matches!(
            prepare(
                &rec,
                request("audio_only", "en"),
                true,
                &Fixture,
                |_, _, _| Err(CONVERT),
                |_| {}
            ),
            Err(CONVERT)
        ));
        assert!(rec.list().unwrap().is_empty());
    }
    #[test]
    fn offline_queue_reopen() {
        let tmp = tempfile::tempdir().unwrap();
        for mode in ["audio_only", "deepgram"] {
            let rec = Recorder::open(tmp.path().to_owned()).unwrap();
            let t = prepare(
                &rec,
                request(mode, "multi"),
                true,
                &Fixture,
                fake_encoder,
                |_| {},
            )
            .unwrap();
            assert_eq!(t.status.transcribe, mode == "deepgram");
            assert!(matches!(
                prepare(
                    &rec,
                    request(mode, "multi"),
                    true,
                    &Fixture,
                    fake_encoder,
                    |_| {}
                ),
                Err("audio_exists")
            ));
            let dir = rec.locate("sample").unwrap();
            let cfg: Options = read_json(&dir.join("options.json")).unwrap();
            assert_eq!(cfg.speech.glossary_terms, ["calculus"]);
            assert_eq!(commit(&dir, 0, Err("network")), Err("network"));
            drop(rec);
            let rec = Recorder::open(tmp.path().to_owned()).unwrap();
            let status = rec.status("sample").unwrap();
            assert_eq!(status.language, "multi");
            assert_eq!(status.error.as_deref(), Some("network"));
            assert_eq!((status.chunks, status.completed), (2, 0));
            commit(&dir, 0, Ok(vec![])).unwrap();
            assert_eq!(rec.status("sample").unwrap().completed, 1);
            rec.remove("sample", false).unwrap();
        }
    }
    #[test]
    fn captions_skip_audio_entirely() {
        struct OnlyText;
        impl Downloader for OnlyText {
            fn run(&self, dir: &Path, args: &[&str], url: &str) -> Result<Vec<u8>> {
                assert!(args.contains(&"--skip-download"));
                Fixture.run(dir, args, url)
            }
        }
        let tmp = tempfile::tempdir().unwrap();
        let rec = Recorder::open(tmp.path().into()).unwrap();
        let mut req = request("captions", "en");
        req.keep_audio = Some(false);
        let t = prepare(
            &rec,
            req,
            true,
            &OnlyText,
            |_, _, _| panic!("conversion"),
            |stage| assert!(matches!(stage, "probing" | "captions")),
        )
        .unwrap();
        assert_eq!(
            (t.status.chunks, t.status.completed, t.status.playback_parts),
            (2, 2, 0)
        );
        assert_eq!(t.status.duration_sec, 301.);
        assert_eq!(t.segments.len(), 2);
        let dir = rec.locate("sample").unwrap();
        assert!(dir.join("no_audio").exists() && !dir.join(STREAM).exists());
        let v = serde_json::to_value(&t.status).unwrap();
        for k in ["mimeType", "extension", "videoMimeType", "videoParts"] {
            assert!(v.get(k).is_none())
        }
        rec.remove("sample", false).unwrap();
    }
    #[test]
    fn temporary_queue_keeps_failures_then_removes_audio() {
        let tmp = tempfile::tempdir().unwrap();
        let rec = Recorder::open(tmp.path().into()).unwrap();
        let mut req = request("deepgram", "en");
        req.keep_audio = Some(false);
        let t = prepare(&rec, req, true, &Fixture, fake_encoder, |_| {}).unwrap();
        assert_eq!(t.status.mime_type, Some("audio/ogg"));
        let dir = rec.locate("sample").unwrap();
        assert!(dir.join("ephemeral_audio").exists());
        commit(&dir, 1, Err("network")).unwrap_err();
        commit(&dir, 0, Ok(vec![])).unwrap();
        drop(rec);
        let rec = Recorder::open(tmp.path().into()).unwrap();
        assert!(dir.join(STREAM).exists());
        assert_eq!(rec.status("sample").unwrap().completed, 1);
        commit(&dir, 1, Ok(vec![])).unwrap();
        assert!(!dir.join(STREAM).exists() && dir.join("no_audio").exists());
        let status = rec.status("sample").unwrap();
        assert_eq!(
            (
                status.completed,
                status.chunks,
                status.playback_parts,
                status.mime_type
            ),
            (2, 2, 0, None)
        );
        rec.remove("sample", false).unwrap();
        for mode in ["audio_only", "deepgram"] {
            let mut req = request(mode, "en");
            req.keep_audio = Some(mode == "deepgram");
            prepare(&rec, req, true, &Fixture, fake_encoder, |_| {}).unwrap();
            commit(&dir, 0, Ok(vec![])).unwrap();
            commit(&dir, 1, Ok(vec![])).unwrap();
            assert!(dir.join(STREAM).is_file());
            rec.remove("sample", false).unwrap();
        }
    }
    #[test]
    fn local_video_copy_transcode_and_cleanup() {
        if find("ffmpeg").is_none() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let rec = Recorder::open(tmp.path().into()).unwrap();
        for (ext, codec, audio, mime) in [
            ("mp4", "libx264", "aac", "video/mp4"),
            ("mkv", "mpeg4", "aac", "video/mp4"),
            ("mp4", "mpeg4", "aac", "video/mp4"),
            ("webm", "libvpx", "libopus", "video/webm"),
            ("webm", "", "libopus", ""),
        ] {
            let name = format!("private & {codec}.{ext}");
            let mut cmd = ffmpeg(tmp.path()).unwrap();
            if !codec.is_empty() {
                cmd.args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=128x96:rate=10:duration=1",
                ]);
            }
            cmd.args(["-f", "lavfi", "-i", "sine=frequency=440:duration=1"]);
            if !codec.is_empty() {
                cmd.args(["-c:v", codec]);
            }
            assert!(
                cmd.args(["-c:a", audio, "--", &name])
                    .status()
                    .unwrap()
                    .success()
            );
            let path = tmp.path().join(name);
            let mut req = request("audio_only", "en");
            req.file_path = Some(path.clone());
            req.url = None;
            let result = prepare(&rec, req, false, &Fixture, encode, |_| {}).unwrap();
            let dir = rec.locate("sample").unwrap();
            assert!(dir.join(STREAM).exists());
            if mime.is_empty() {
                assert!(result.status.video_mime_type.is_none());
                assert_eq!(video::chunk(&rec, "sample", 0), Err("no_video"));
            } else {
                assert_eq!(result.status.video_mime_type, Some(mime));
                assert_eq!(result.status.video_parts, Some(1));
                let stored = dir.join(if mime == "video/mp4" {
                    "video.mp4"
                } else {
                    "video.webm"
                });
                assert_eq!(
                    video::chunk(&rec, "sample", 0).unwrap(),
                    fs::read(&stored).unwrap()
                );
                let streams =
                    video::streams(dir.as_path(), &mut File::open(&stored).unwrap()).unwrap();
                assert_eq!(
                    streams[0]["codec_name"],
                    if mime == "video/mp4" { "h264" } else { "vp8" }
                );
                assert_eq!(streams[1]["codec_name"], audio.trim_start_matches("lib"));
                assert!(video::chunk(&rec, "sample", usize::MAX).is_err());
                assert_eq!(video::chunk(&rec, "../sample", 0), Err("lecture_id"));
                OpenOptions::new()
                    .write(true)
                    .open(&stored)
                    .unwrap()
                    .set_len(4194307)
                    .unwrap();
                assert_eq!(video::chunk(&rec, "sample", 1).unwrap().len(), 3);
            }
            rec.remove("sample", false).unwrap();
            assert!(!dir.exists() && path.exists());
        }
    }
    #[test]
    fn safe_local_files() {
        let tmp = tempfile::tempdir().unwrap();
        for ext in [
            "MP3", "m4a", "wav", "ogg", "opus", "flac", "webm", "mp4", "mkv", "exe", "m3u8", "txt",
        ] {
            let path = tmp.path().join(format!("--file & test.{ext}"));
            fs::write(&path, b"fixture").unwrap();
            assert_eq!(
                local_file(&path).is_ok(),
                !matches!(ext, "exe" | "m3u8" | "txt")
            );
        }
        assert!(local_file(Path::new("https://example.com/song.mp3")).is_err());
        assert!(local_file(Path::new("relative.wav")).is_err());
    }
    #[test]
    fn installed_tools_run_without_network() {
        let tools = media_tools_status();
        if std::env::var_os("MOOSE_REQUIRE_MEDIA").is_some() {
            assert!(tools.ytdlp && tools.ffmpeg);
        }
        let tmp = tempfile::tempdir().unwrap();
        if tools.ytdlp {
            let version = Yt.run(tmp.path(), &["--version"], URL).unwrap();
            assert!(!version.is_empty());
        }
        if tools.ffmpeg {
            let out = ffmpeg(tmp.path())
                .unwrap()
                .arg("-version")
                .output()
                .unwrap();
            assert!(out.status.success() && out.stdout.starts_with(b"ffmpeg version"));
        }
    }
    #[test]
    fn real_ffmpeg_seek_and_mic_fallback() {
        if !media_tools_status().ffmpeg {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let rec = Recorder::open(tmp.path().to_owned()).unwrap();
        let path = tmp.path().join("test & audio.wav");
        fs::write(&path, wav(vec![0; FRAMES * 2 + RATE * 2])).unwrap();
        let mut req = request("audio_only", "es");
        req.url = None;
        req.file_path = Some(path.clone());
        let t = prepare(&rec, req, false, &Fixture, encode, |_| {}).unwrap();
        assert_eq!(t.status.duration_sec, 301.);
        assert_eq!(t.status.chunks, 2);
        assert_eq!(t.status.mime_type, Some("audio/ogg"));
        assert!(t.status.video_mime_type.is_none());
        let file = rec.locate("sample").unwrap().join(STREAM);
        assert!((1200000..1300000).contains(&size(&file).unwrap()));
        assert_eq!(&fs::read(&file).unwrap()[..4], b"OggS");
        assert_eq!(
            window(File::open(&file).unwrap(), 0).unwrap().len(),
            FRAMES * 2
        );
        let tail = window(File::open(&file).unwrap(), 1).unwrap();
        assert_eq!(tail.len(), RATE * 2);
        crate::mock::run(async {
            let (api, req) = crate::mock::reply(
                200,
                json!({"results":{"utterances":[{"start":0.2,"end":0.7,"transcript":"hola"}]}}),
            );
            let dir = rec.locate("sample").unwrap();
            let options: Options = read_json(&dir.join("options.json")).unwrap();
            commit(
                &dir,
                1,
                transcribe(&api, "fixture", &options, 1, tail).await,
            )
            .unwrap();
            assert!(req.join().unwrap().0.contains("language=es"));
            assert_eq!(
                transcript(&dir, "sample", "finished").unwrap().segments[0].start_sec,
                300.2
            );
        });
        rec.remove("sample", false).unwrap();
        assert!(path.exists());
        let dir = folder(tmp.path(), "mic").unwrap();
        fs::create_dir(&dir).unwrap();
        write_json(&dir.join("options.json"), &json!({"lectureId":"mic"})).unwrap();
        fs::write(dir.join("generation"), "test").unwrap();
        fs::write(dir.join("finished"), []).unwrap();
        fs::write(pcm(&dir, 0), vec![0; RATE * 2]).unwrap();
        assert_eq!(rec.status("mic").unwrap().mime_type, Some("audio/wav"));
        compress(&rec, "mic").unwrap();
        assert_eq!(rec.status("mic").unwrap().mime_type, Some("audio/ogg"));
        assert!(!pcm(&dir, 0).exists());
        assert_eq!(rec.status("mic").unwrap().duration_sec, 1.);
    }
}
