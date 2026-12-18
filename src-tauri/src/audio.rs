//! A sealed PCM chunk or Opus window without its segment file is pending.
//! Every full chunk has exactly RATE * 300 frames. Pauses add no samples.
mod captions;
pub mod media;
use crate::{
    providers::{Api, Keys, Provider, Segment, Speech, stitch},
    storage::Result,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc},
    thread,
};
use tauri::{Emitter, Manager, State};

const RATE: usize = 16000;
const FRAMES: usize = 300 * RATE;
const IO: &str = "audio_io";
fn io<T>(r: std::io::Result<T>) -> Result<T> {
    r.map_err(|_| IO)
}
fn folder(root: &Path, id: &str) -> Result<PathBuf> {
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("lecture_id");
    }
    // Hex avoids NTFS case folding, device names and path aliases.
    let name = id
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let p = root.join(name);
    if p.symlink_metadata()
        .is_ok_and(|m| !m.is_dir() || m.file_type().is_symlink())
    {
        return Err(IO);
    }
    Ok(p)
}
fn write_json(path: &Path, v: &impl Serialize) -> Result<()> {
    let mut f = io(tempfile::NamedTempFile::new_in(path.parent().ok_or(IO)?))?;
    serde_json::to_writer(&mut f, v).map_err(|_| IO)?;
    io(f.as_file().sync_all())?;
    f.persist(path).map_err(|_| IO)?;
    Ok(())
}
fn read_json<T: serde::de::DeserializeOwned>(p: &Path) -> Result<T> {
    serde_json::from_reader(io(File::open(p))?).map_err(|_| IO)
}
fn pcm(dir: &Path, i: usize) -> PathBuf {
    dir.join(format!("{i}.pcm"))
}
fn done(dir: &Path, i: usize) -> PathBuf {
    dir.join(format!("{i}.json"))
}
fn size(path: &Path) -> Result<usize> {
    Ok(io(fs::metadata(path))?.len() as usize)
}
fn count(dir: &Path) -> Result<usize> {
    let mut n = 0;
    while io(pcm(dir, n).try_exists())? {
        n += 1
    }
    Ok(n)
}
fn wav(bytes: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(44 + bytes.len());
    out.extend(b"RIFF");
    out.extend((bytes.len() as u32 + 36).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend((RATE as u32).to_le_bytes());
    out.extend((RATE as u32 * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend((bytes.len() as u32).to_le_bytes());
    out.extend(bytes);
    out
}

struct Writer {
    dir: PathBuf,
    part: Option<File>,
    index: usize,
    frames: usize,
}
impl Writer {
    fn open(dir: PathBuf) -> Result<Self> {
        let index = count(&dir)?;
        if index > 0 && size(&pcm(&dir, index - 1))? != FRAMES * 2 {
            return Err("finished");
        }
        let mut file = io(OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(dir.join("partial")))?;
        let frames = io(file.metadata())?.len() as usize / 2;
        if frames > FRAMES {
            return Err(IO);
        }
        io(file.set_len((frames * 2) as u64))?;
        io(file.seek(SeekFrom::End(0)))?;
        Ok(Self {
            dir,
            part: Some(file),
            index,
            frames,
        })
    }
    fn sync(&self) -> Result<()> {
        if let Some(f) = &self.part {
            io(f.sync_data())?
        }
        Ok(())
    }
    fn seal(&mut self) -> Result<Option<usize>> {
        if self.frames == 0 {
            return Ok(None);
        }
        self.sync()?;
        drop(self.part.take());
        let i = self.index;
        io(fs::rename(self.dir.join("partial"), pcm(&self.dir, i)))?;
        self.index += 1;
        self.frames = 0;
        Ok(Some(i))
    }
    fn append(&mut self, mut samples: &[i16], mut ready: impl FnMut(usize)) -> Result<()> {
        while !samples.is_empty() {
            let n = (FRAMES - self.frames).min(samples.len());
            if self.part.is_none() {
                self.part = Some(io(File::create_new(self.dir.join("partial")))?)
            }
            let bytes: Vec<_> = samples[..n].iter().flat_map(|s| s.to_le_bytes()).collect();
            io(self.part.as_mut().ok_or(IO)?.write_all(&bytes))?;
            self.frames += n;
            samples = &samples[n..];
            if self.frames == FRAMES {
                ready(self.seal()?.ok_or(IO)?)
            }
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    lecture_id: String,
    #[serde(flatten)]
    speech: Speech,
    #[serde(default)]
    transcribe: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    lecture_id: String,
    state: &'static str,
    duration_sec: f64,
    chunks: usize,
    completed: usize,
    error: Option<String>,
    transcribe: bool,
    language: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime_type: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extension: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    video_mime_type: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    video_parts: Option<usize>,
    playback_parts: usize,
}
#[derive(Serialize)]
pub struct Transcript {
    status: Report,
    segments: Vec<Segment>,
}

fn report(dir: &Path, id: &str, state: &'static str) -> Result<Report> {
    let compact = media::compact_duration(dir)?;
    let chunks = match compact {
        Some(sec) => (sec / 300.).ceil() as usize,
        None => count(dir)?,
    };
    let mut n = 0;
    let mut bytes = 0;
    let mut error = None;
    for i in 0..chunks {
        if compact.is_none() {
            bytes += size(&pcm(dir, i))?;
        }
        if done(dir, i).is_file() {
            n += 1
        } else if let Ok(s) = fs::read_to_string(dir.join(format!("{i}.err"))) {
            error = Some(s)
        }
    }
    if let Ok(meta) = dir.join("partial").metadata() {
        bytes += meta.len() as usize
    }
    if let Ok(s) = fs::read_to_string(dir.join("capture.err")) {
        error = Some(s)
    }
    let (transcribe, language) = read_json::<Options>(&dir.join("options.json"))
        .map(|o| {
            let language = o
                .speech
                .language
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "pt-BR".into());
            (o.transcribe, language)
        })
        .unwrap_or_else(|_| (false, "pt-BR".into()));
    let no_audio = dir.join("no_audio").is_file();
    let video = if state == "finished" {
        media::video::info(dir)?
    } else {
        None
    };
    Ok(Report {
        video_mime_type: video.map(|v| v.0),
        video_parts: video.map(|v| v.1),
        lecture_id: id.into(),
        state,
        duration_sec: compact.unwrap_or((bytes / 2) as f64 / RATE as f64),
        mime_type: (!no_audio).then_some(if compact.is_some() {
            "audio/ogg"
        } else {
            "audio/wav"
        }),
        extension: (!no_audio).then_some(if compact.is_some() { "ogg" } else { "wav" }),
        playback_parts: if no_audio {
            0
        } else if compact.is_some() {
            size(&dir.join(media::STREAM))?.div_ceil(FRAMES * 2)
        } else {
            chunks
        },
        chunks,
        completed: n,
        error,
        transcribe,
        language,
    })
}
fn transcript(dir: &Path, id: &str, state: &'static str) -> Result<Transcript> {
    let status = report(dir, id, state)?;
    let mut segments = vec![];
    for i in 0..status.chunks {
        if done(dir, i).is_file() {
            // Smooth legacy utterances on read, without rewriting the original sidecars.
            segments.extend(crate::providers::group(read_json::<Vec<Segment>>(&done(
                dir, i,
            ))?))
        }
    }
    Ok(Transcript { status, segments })
}

type Ack = mpsc::Sender<Result<()>>;
enum Event {
    Packet(u64, Vec<i16>),
    Failure(u64),
    Pause(Ack),
    Resume(Ack),
    Finish(Ack),
    Discard,
}
struct Active {
    id: String,
    tx: mpsc::SyncSender<Event>,
    worker: thread::JoinHandle<()>,
}
#[derive(Default)]
pub struct Recorder {
    root: PathBuf,
    active: Mutex<Option<Active>>,
    // All queue mutations and deletion share one short-lived gate. Never held during HTTP.
    gate: Arc<Mutex<()>>,
    serial: Arc<tokio::sync::Mutex<()>>,
    jobs: Arc<Mutex<std::collections::HashSet<PathBuf>>>,
    _lock: Option<File>,
}
impl Recorder {
    pub fn open(root: PathBuf) -> Result<Self> {
        io(fs::create_dir_all(&root))?;
        let lock = io(OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(root.join("session.lock")))?;
        let lock = if lock.try_lock().is_ok() {
            Some(lock)
        } else {
            None
        };
        // A short sealed last file can only come from finish. Recover the
        // marker if the process stopped between rename and marker creation.
        if lock.is_some() {
            for entry in io(fs::read_dir(&root))?.flatten() {
                let path = entry.path();
                if entry.file_type().is_ok_and(|t| t.is_dir())
                    && path.join("finished").is_file()
                    && path.join("imported").is_file()
                {
                    let _ = media::finish_ephemeral(&path);
                }
                if !entry.file_type().is_ok_and(|t| t.is_dir())
                    || !path.join("options.json").is_file()
                    || path.join("finished").exists()
                    || path.join("partial").exists()
                {
                    continue;
                }
                if let Ok(n) = count(&path) {
                    if n > 0 && size(&pcm(&path, n - 1)).is_ok_and(|s| s < FRAMES * 2) {
                        io(fs::write(path.join("finished"), []))?;
                    }
                }
            }
        }
        Ok(Self {
            root,
            _lock: lock,
            ..Default::default()
        })
    }
    fn writable(&self) -> Result<()> {
        if self._lock.is_none() {
            Err("recorder_busy")
        } else {
            Ok(())
        }
    }
    fn locate(&self, id: &str) -> Result<PathBuf> {
        let path = folder(&self.root, id)?;
        if !path.join("options.json").is_file() {
            return Err("no_audio");
        }
        Ok(path)
    }
    fn state(&self, id: &str, dir: &Path) -> &'static str {
        if dir.join("finished").exists() {
            "finished"
        } else if self.active.lock().is_ok_and(|a| {
            a.as_ref()
                .is_some_and(|a| a.id == id && !a.worker.is_finished())
        }) && !dir.join("paused").exists()
        {
            "recording"
        } else {
            "paused"
        }
    }
    fn status(&self, id: &str) -> Result<Report> {
        let dir = self.locate(id)?;
        let state = self.state(id, &dir);
        let _guard = self.gate.lock().map_err(|_| IO)?;
        report(&dir, id, state)
    }
    fn list(&self) -> Result<Vec<Report>> {
        let mut all = vec![];
        for path in io(fs::read_dir(&self.root))?.flatten() {
            if !path.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            if let Ok(o) = read_json::<Options>(&path.path().join("options.json")) {
                if let Ok(s) = self.status(&o.lecture_id) {
                    all.push(s)
                }
            }
        }
        Ok(all)
    }
    fn remove(&self, id: &str, discard: bool) -> Result<()> {
        self.writable()?;
        let mut a = self.active.lock().map_err(|_| IO)?;
        let dir = self.locate(id)?;
        if discard && dir.join("finished").exists() {
            return Err("finished");
        }
        if !discard && !dir.join("finished").exists() {
            return Err("recorder_busy");
        }
        if a.as_ref().is_some_and(|s| s.id == id) {
            if !discard {
                return Err("recorder_busy");
            }
            if let Some(active) = a.take() {
                let _ = active.tx.send(Event::Discard);
                let _ = active.worker.join();
            }
        }
        let _guard = self.gate.lock().map_err(|_| IO)?;
        io(fs::remove_dir_all(dir))
    }
}

fn notify(app: &tauri::AppHandle, id: &str, dir: &Path, error: Option<&'static str>) {
    if let Ok(s) = app.state::<Recorder>().status(id) {
        if dir.join("imported").exists() {
            if error.is_some() {
                media::progress(app, Some(id), "error", error)
            } else if s.completed == s.chunks {
                media::progress(app, Some(id), "ready", None)
            }
        }
        let _ = app.emit("moose-progress", s);
    }
}
struct Ticket(Arc<Mutex<std::collections::HashSet<PathBuf>>>, PathBuf);
impl Drop for Ticket {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.0.lock() {
            jobs.remove(&self.1);
        }
    }
}
fn enqueue(app: &tauri::AppHandle, dir: &Path, index: usize) {
    let app = app.clone();
    let dir = dir.to_owned();
    // A fresh generation is created with each recording. Stale jobs cannot
    // resurrect files after a discard or send bytes from a replacement recording.
    let Ok(generation) = fs::read(dir.join("generation")) else {
        return;
    };
    let jobs = app.state::<Recorder>().jobs.clone();
    let token = pcm(&dir, index).join(String::from_utf8_lossy(&generation).as_ref());
    if !jobs.lock().is_ok_and(|mut set| set.insert(token.clone())) {
        return;
    }
    let ticket = Ticket(jobs, token);
    tauri::async_runtime::spawn(async move {
        let ticket = ticket;
        let rec = app.state::<Recorder>();
        let _permit = rec.serial.lock().await;
        let current = || {
            fs::read(dir.join("generation")).ok().as_ref() == Some(&generation)
                && !done(&dir, index).exists()
        };
        let cfg: Options = {
            let Ok(_lock) = rec.gate.lock() else { return };
            if !current() {
                return;
            }
            let Ok(cfg) = read_json(&dir.join("options.json")) else {
                return;
            };
            cfg
        };
        let result = async {
            let key = app.state::<Keys>().require(Provider::Deepgram)?;
            let (file, compact) = {
                let _lock = rec.gate.lock().map_err(|_| IO)?;
                if !current() || dir.join("captions").exists() {
                    return Err("no_audio");
                }
                let compact = media::compact_duration(&dir)?.is_some();
                let path = if compact {
                    dir.join(media::STREAM)
                } else {
                    pcm(&dir, index)
                };
                (io(File::open(path))?, compact)
            };
            let bytes = tauri::async_runtime::spawn_blocking(move || {
                use std::io::Read;
                if compact {
                    return media::window(file, index);
                }
                let mut bytes = Vec::new();
                io(file.take((FRAMES * 2 + 1) as u64).read_to_end(&mut bytes))?;
                Ok(bytes)
            })
            .await
            .map_err(|_| IO)??;
            if !current() {
                return Err("no_audio");
            }
            transcribe(&Api::default(), &key, &cfg, index, bytes).await
        }
        .await;
        let error = {
            let Ok(_lock) = rec.gate.lock() else { return };
            if !current() {
                return;
            }
            commit(&dir, index, result).err()
        };
        drop(ticket);
        notify(&app, &cfg.lecture_id, &dir, error);
    });
}
async fn transcribe(
    api: &Api,
    key: &str,
    cfg: &Options,
    index: usize,
    bytes: Vec<u8>,
) -> Result<Vec<Segment>> {
    if bytes.is_empty() || bytes.len() > FRAMES * 2 || bytes.len() % 2 != 0 {
        return Err(IO);
    }
    let duration = (bytes.len() / 2) as f64 / RATE as f64;
    let reply = api.listen(key, wav(bytes), &cfg.speech).await?;
    stitch(
        &reply,
        &cfg.lecture_id,
        index,
        index as f64 * 300.,
        duration,
    )
}
fn commit(dir: &Path, index: usize, result: Result<Vec<Segment>>) -> Result<()> {
    let err = dir.join(format!("{index}.err"));
    match result.and_then(|rows| write_json(&done(dir, index), &rows)) {
        Ok(()) => {
            let _ = fs::remove_file(err);
            media::finish_ephemeral(dir)
        }
        Err(code) => {
            io(fs::write(err, code))?;
            Err(code)
        }
    }
}

#[cfg(any(windows, target_os = "android", target_os = "linux", test))]
#[derive(Default)]
struct Mixer {
    phase: usize,
    sum: f64,
    n: usize,
}
#[cfg(any(windows, target_os = "android", target_os = "linux", test))]
impl Mixer {
    // Keep fractional position between WASAPI callbacks, downmix and average
    // over each output frame instead of dropping channels or counting wall time.
    fn mix(&mut self, samples: impl Iterator<Item = f64>, rate: usize) -> Vec<i16> {
        let mut out = vec![];
        for v in samples {
            self.sum += v;
            self.n += 1;
            self.phase += RATE;
            if self.phase >= rate {
                let s = ((self.sum / self.n as f64).clamp(-1., 1.) * 32767.).round() as i16;
                while self.phase >= rate {
                    self.phase -= rate;
                    out.push(s)
                }
                self.sum = 0.;
                self.n = 0;
            }
        }
        out
    }
}
#[cfg(any(windows, target_os = "android", target_os = "linux"))]
type Mic = cpal::Stream;
#[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
type Mic = ();
#[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
fn start_mic(_: mpsc::SyncSender<Event>, _: u64) -> Result<Mic> {
    Err("microphone")
}
#[cfg(any(windows, target_os = "android", target_os = "linux"))]
fn start_mic(tx: mpsc::SyncSender<Event>, epoch: u64) -> Result<Mic> {
    use cpal::{
        SampleFormat,
        traits::{DeviceTrait, HostTrait, StreamTrait},
    };
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("microphone")?;
    let cfg = device.default_input_config().map_err(|_| "microphone")?;
    let rate = cfg.sample_rate().0 as usize;
    let channels = cfg.channels() as usize;
    if rate == 0 || channels == 0 {
        return Err("microphone");
    }
    let mut mixer = Mixer::default();
    let errors = tx.clone();
    let on_error = move |_| {
        let _ = errors.try_send(Event::Failure(epoch));
    };
    // Bound memory and never perform file or network operations on the mic thread.
    let mut overflow = false;
    macro_rules! capture {
        ($ty:ty) => {
            device.build_input_stream(
                &cfg.clone().into(),
                move |data: &[$ty], _| {
                    if overflow {
                        let _ = tx.try_send(Event::Failure(epoch));
                        return;
                    }
                    let samples = mixer.mix(
                        data.chunks_exact(channels).map(|f| {
                            f.iter()
                                .map(|v| cpal::Sample::to_sample::<f64>(*v))
                                .sum::<f64>()
                                / channels as f64
                        }),
                        rate,
                    );
                    if tx.try_send(Event::Packet(epoch, samples)).is_err() {
                        // The writer detects an overrun as an explicit recording failure.
                        overflow = true;
                    }
                },
                on_error,
                None,
            )
        };
    }

    let stream = match cfg.sample_format() {
        SampleFormat::F32 => capture!(f32),
        SampleFormat::I16 => capture!(i16),
        SampleFormat::I32 => capture!(i32),
        SampleFormat::U16 => capture!(u16),
        SampleFormat::F64 => capture!(f64),
        _ => return Err("microphone"),
    }
    .map_err(|_| "microphone")?;
    stream.play().map_err(|_| "microphone")?;
    Ok(stream)
}

fn finish(dir: &Path, writer: &mut Writer) -> Result<Option<usize>> {
    if writer.index == 0 && writer.frames == 0 {
        return Err("empty_audio");
    }
    let chunk = writer.seal()?;
    io(fs::write(dir.join("finished"), []))?;
    Ok(chunk)
}

fn worker(
    app: tauri::AppHandle,
    dir: PathBuf,
    cfg: Options,
    tx: mpsc::SyncSender<Event>,
    rx: mpsc::Receiver<Event>,
    init: Ack,
) -> Result<()> {
    let gate = app.state::<Recorder>().gate.clone();
    let emit = |state| {
        if let Ok(r) = report(&dir, &cfg.lecture_id, state) {
            let _ = app.emit("moose-progress", r);
        }
    };
    let queue = |i| {
        if cfg.transcribe {
            enqueue(&app, &dir, i)
        }
    };
    capture_loop(
        &dir,
        gate,
        rx,
        init,
        |epoch| start_mic(tx.clone(), epoch),
        queue,
        emit,
    )
}

fn capture_loop<M>(
    dir: &Path,
    gate: Arc<Mutex<()>>,
    rx: mpsc::Receiver<Event>,
    init: Ack,
    open: impl Fn(u64) -> Result<M>,
    queue: impl Fn(usize),
    emit: impl Fn(&'static str),
) -> Result<()> {
    let mut writer = Writer::open(dir.to_owned())?;
    let mut epoch = 0;
    let mut mic = None;
    let mut tick = std::time::Instant::now();
    io(fs::write(dir.join("paused"), []))?;
    let _ = init.send(Ok(()));
    while let Ok(event) = rx.recv() {
        match event {
            Event::Resume(ack) => {
                if mic.is_some() {
                    let _ = ack.send(Err("recorder_busy"));
                    continue;
                }
                epoch += 1;
                let result = open(epoch).map(|stream| {
                    mic = Some(stream);
                    let _ = fs::remove_file(dir.join("paused"));
                    let _ = fs::remove_file(dir.join("capture.err"));
                });
                let ok = result.is_ok();
                let _ = ack.send(result);
                if !ok {
                    return Ok(());
                }
            }
            Event::Pause(ack) => {
                drop(mic.take());
                writer.sync()?;
                io(fs::write(dir.join("paused"), []))?;
                let _ = ack.send(Ok(()));
            }
            Event::Finish(ack) => {
                let _guard = gate.lock().map_err(|_| IO)?;
                if writer.index == 0 && writer.frames == 0 {
                    let _ = ack.send(Err("empty_audio"));
                    continue;
                }
                drop(mic.take());
                if let Some(i) = finish(dir, &mut writer)? {
                    queue(i)
                }
                let _ = ack.send(Ok(()));
                return Ok(());
            }
            Event::Discard => return Ok(()),
            Event::Failure(e) if e == epoch && mic.is_some() => return Err("microphone"),
            Event::Packet(e, samples) if e == epoch && mic.is_some() => {
                let previous = writer.index;
                {
                    let _guard = gate.lock().map_err(|_| IO)?;
                    writer.append(&samples, &queue)?;
                }
                if tick.elapsed().as_secs() >= 1 || previous != writer.index {
                    writer.sync()?;
                    tick = std::time::Instant::now();
                    emit("recording");
                }
            }
            _ => {}
        }
    }
    Ok(())
}

impl Recorder {
    fn launch(&self, app: &tauri::AppHandle, id: &str, dir: &Path) -> Result<Active> {
        let cfg: Options = read_json(&dir.join("options.json"))?;
        if cfg.lecture_id != id {
            return Err(IO);
        }
        let (tx, rx) = mpsc::sync_channel(256);
        let (init, ready) = mpsc::channel();
        let t = tx.clone();
        let app = app.clone();
        let path = dir.to_owned();
        let worker = io(thread::Builder::new()
            .name("moose-recorder".into())
            .spawn(move || {
                if let Err(code) = worker(app.clone(), path.clone(), cfg, t, rx, init) {
                    let _ = fs::write(path.join("capture.err"), code);
                    if let Ok(options) = read_json::<Options>(&path.join("options.json")) {
                        if let Ok(r) = report(&path, &options.lecture_id, "paused") {
                            let _ = app.emit("moose-progress", r);
                        }
                    }
                }
            }))?;
        ready.recv().map_err(|_| IO)??;
        Ok(Active {
            id: id.into(),
            tx,
            worker,
        })
    }
    fn command(
        &self,
        app: &tauri::AppHandle,
        id: &str,
        new: Option<Options>,
        action: fn(Ack) -> Event,
    ) -> Result<Report> {
        self.writable()?;
        let mut a = self.active.lock().map_err(|_| IO)?;
        if a.as_ref().is_some_and(|x| x.worker.is_finished()) {
            a.take();
        }
        if a.as_ref().is_some_and(|x| x.id != id || new.is_some()) {
            return Err("recorder_busy");
        }
        let fresh = new.is_some();
        let dir = if let Some(cfg) = new {
            cfg.speech.validate()?;
            let path = folder(&self.root, id)?;
            if path.exists() {
                return Err("audio_exists");
            }
            let tmp = io(tempfile::tempdir_in(&self.root))?;
            write_json(&tmp.path().join("options.json"), &cfg)?;
            io(fs::write(
                tmp.path().join("generation"),
                format!(
                    "{:?}-{:?}",
                    std::time::SystemTime::now(),
                    tmp.path().file_name()
                ),
            ))?;
            io(fs::rename(tmp.path(), &path))?;
            path
        } else {
            self.locate(id)?
        };
        if dir.join("finished").exists() {
            return Err("finished");
        }
        let (ack, wait) = mpsc::channel();
        let event = action(ack);
        let finishing = matches!(event, Event::Finish(_));
        let result = (|| {
            if a.is_none() {
                if matches!(event, Event::Pause(_)) {
                    return Err("recorder_busy");
                }
                *a = Some(self.launch(app, id, &dir)?);
            }
            a.as_ref().ok_or(IO)?.tx.send(event).map_err(|_| IO)?;
            wait.recv().map_err(|_| IO)?
        })();
        if (finishing && result.is_ok())
            || (result.is_err() && result != Err("empty_audio") && result != Err("recorder_busy"))
        {
            if let Some(old) = a.take() {
                let _ = old.worker.join();
            }
            if fresh && result.is_err() {
                let _ = fs::remove_dir_all(&dir);
            }
        }
        drop(a);
        result?;
        self.status(id)
    }
}
#[tauri::command]
pub async fn recording_start(
    app: tauri::AppHandle,
    rec: State<'_, Recorder>,
    options: Options,
) -> Result<Report> {
    let id = options.lecture_id.clone();
    rec.command(&app, &id, Some(options), Event::Resume)
}
macro_rules! control {
    ($name:ident,$ev:ident) => {
        #[tauri::command]
        pub async fn $name(
            app: tauri::AppHandle,
            rec: State<'_, Recorder>,
            lecture_id: String,
        ) -> Result<Report> {
            rec.command(&app, &lecture_id, None, Event::$ev)
        }
    };
}
control!(recording_pause, Pause);
control!(recording_resume, Resume);
#[tauri::command]
pub async fn recording_finish(
    app: tauri::AppHandle,
    rec: State<'_, Recorder>,
    lecture_id: String,
) -> Result<Report> {
    rec.command(&app, &lecture_id, None, Event::Finish)?;
    let id = lecture_id.clone();
    // A failed conversion leaves the original, fully playable queue intact.
    let _ = tauri::async_runtime::spawn_blocking(move || {
        media::compress(&app.state::<Recorder>(), &id)
    })
    .await;
    rec.status(&lecture_id)
}
#[tauri::command]
pub async fn recording_discard(rec: State<'_, Recorder>, lecture_id: String) -> Result<()> {
    rec.remove(&lecture_id, true)
}
#[tauri::command]
pub async fn audio_delete(rec: State<'_, Recorder>, lecture_id: String) -> Result<()> {
    rec.remove(&lecture_id, false)
}
#[tauri::command]
pub async fn recording_status(rec: State<'_, Recorder>, lecture_id: String) -> Result<Report> {
    rec.status(&lecture_id)
}
#[tauri::command]
pub async fn recording_list(rec: State<'_, Recorder>) -> Result<Vec<Report>> {
    rec.list()
}
#[tauri::command]
pub async fn video_chunk(
    rec: State<'_, Recorder>,
    lecture_id: String,
    index: usize,
) -> Result<tauri::ipc::Response> {
    media::video::chunk(&rec, &lecture_id, index).map(tauri::ipc::Response::new)
}
#[tauri::command]
pub async fn audio_chunk(
    rec: State<'_, Recorder>,
    lecture_id: String,
    index: usize,
) -> Result<tauri::ipc::Response> {
    let dir = rec.locate(&lecture_id)?;
    use std::io::Read;
    let _guard = rec.gate.lock().map_err(|_| IO)?;
    if !dir.join("finished").exists() || dir.join("no_audio").is_file() {
        return Err("no_audio");
    }
    if media::compact_duration(&dir)?.is_some() {
        let mut stream = io(File::open(dir.join(media::STREAM)))?;
        let offset = index.checked_mul(FRAMES * 2).ok_or(IO)? as u64;
        if offset >= io(stream.metadata())?.len() {
            return Err("no_audio");
        }
        io(stream.seek(SeekFrom::Start(offset)))?;
        let mut bytes = Vec::new();
        io(stream.take((FRAMES * 2) as u64).read_to_end(&mut bytes))?;
        return Ok(tauri::ipc::Response::new(bytes));
    }
    if index >= count(&dir)? {
        return Err("no_audio");
    }
    let path = pcm(&dir, index);
    if size(&path)? > FRAMES * 2 {
        return Err(IO);
    }
    Ok(tauri::ipc::Response::new(io(fs::read(path))?))
}
#[tauri::command]
pub async fn transcribe_read(rec: State<'_, Recorder>, lecture_id: String) -> Result<Transcript> {
    let dir = rec.locate(&lecture_id)?;
    let state = rec.state(&lecture_id, &dir);
    let _guard = rec.gate.lock().map_err(|_| IO)?;
    transcript(&dir, &lecture_id, state)
}
#[tauri::command]
pub async fn transcribe_retry(
    app: tauri::AppHandle,
    rec: State<'_, Recorder>,
    keys: State<'_, Keys>,
    lecture_id: String,
) -> Result<Report> {
    rec.writable()?;
    let dir = rec.locate(&lecture_id)?;
    let status = rec.status(&lecture_id)?;
    if dir.join("captions").exists() || status.chunks == status.completed {
        return Ok(status);
    }
    keys.require(Provider::Deepgram)?;
    let _guard = rec.gate.lock().map_err(|_| IO)?;
    if dir.join("imported").exists() {
        media::progress(&app, Some(&lecture_id), "transcribing", None)
    }
    for i in 0..status.chunks {
        if !done(&dir, i).is_file() {
            enqueue(&app, &dir, i)
        }
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::{reply, run};
    use serde_json::json;

    fn config() -> Options {
        serde_json::from_value(json!({"lectureId":"one","transcribe":true})).unwrap()
    }
    fn prepare(root: &Path) -> PathBuf {
        let dir = folder(root, "one").unwrap();
        fs::create_dir(&dir).unwrap();
        write_json(&dir.join("options.json"), &config()).unwrap();
        dir
    }
    #[test]
    fn resample_across_callbacks() {
        for rate in [8000, 16000, 44100, 48000] {
            let mut mixer = Mixer::default();
            let mut samples = mixer.mix(std::iter::repeat_n(0.5, 577), rate);
            samples.extend(mixer.mix(std::iter::repeat_n(0.5, rate - 577), rate));
            assert_eq!(samples.len(), RATE);
            assert!(samples.iter().all(|s| *s == 16384))
        }
    }
    fn event(tx: &mpsc::SyncSender<Event>, make: fn(Ack) -> Event) -> Result<()> {
        let (ack, wait) = mpsc::channel();
        tx.send(make(ack)).unwrap();
        wait.recv_timeout(std::time::Duration::from_secs(10))
            .unwrap()
    }
    #[test]
    fn five_minutes_pause_resume_stale_packets_and_final_chunk() {
        let d = tempfile::tempdir().unwrap();
        let dir = prepare(d.path());
        let (tx, rx) = mpsc::sync_channel(16);
        let (init, r) = mpsc::channel();
        let (publish, queue) = mpsc::channel();
        let p = dir.clone();
        let thread = thread::spawn(move || {
            capture_loop(
                &p,
                Arc::default(),
                rx,
                init,
                Ok::<u64, &'static str>,
                |i| publish.send(i).unwrap(),
                |_| {},
            )
        });
        r.recv().unwrap().unwrap();
        event(&tx, Event::Resume).unwrap();
        assert_eq!(event(&tx, Event::Finish), Err("empty_audio"));
        tx.send(Event::Packet(1, vec![17; FRAMES - 1])).unwrap();
        event(&tx, Event::Pause).unwrap();
        tx.send(Event::Packet(1, vec![41; 100])).unwrap();
        event(&tx, Event::Resume).unwrap();
        tx.send(Event::Packet(1, vec![55; 100])).unwrap();
        tx.send(Event::Packet(2, vec![29; 5])).unwrap();
        assert_eq!(
            queue
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap(),
            0
        );
        event(&tx, Event::Finish).unwrap();
        thread.join().unwrap().unwrap();
        assert_eq!(queue.into_iter().collect::<Vec<_>>(), [1]);
        assert_eq!(size(&pcm(&dir, 0)).unwrap(), FRAMES * 2);
        assert_eq!(
            fs::read(pcm(&dir, 1)).unwrap(),
            [29, 0, 29, 0, 29, 0, 29, 0]
        );
        let rec = Recorder::open(d.path().to_owned()).unwrap();
        let s = rec.status("one").unwrap();
        assert_eq!(s.duration_sec, 300. + 4. / RATE as f64);
        assert_eq!(s.state, "finished");
        assert_eq!(rec.remove("one", true), Err("finished"));
        rec.remove("one", false).unwrap();
        assert!(!dir.exists())
    }
    #[test]
    fn recovery_discard_lock_and_traversal() {
        let d = tempfile::tempdir().unwrap();
        let dir = prepare(d.path());
        let rec = Recorder::open(d.path().to_owned()).unwrap();
        for id in ["", "..", "../x", "c:", "//", "a\\b"] {
            assert!(folder(d.path(), id).is_err())
        }
        assert_ne!(
            folder(d.path(), "A").unwrap(),
            folder(d.path(), "a").unwrap()
        );
        let second = Recorder::open(d.path().to_owned()).unwrap();
        assert_eq!(second.writable(), Err("recorder_busy"));
        let mut first = Writer::open(dir.clone()).unwrap();
        first.append(&[1, 2], |_| panic!()).unwrap();
        drop(first);
        let mut again = Writer::open(dir.clone()).unwrap();
        again.append(&[3], |_| panic!()).unwrap();
        drop(again);
        assert_eq!(fs::read(dir.join("partial")).unwrap(), [1, 0, 2, 0, 3, 0]);
        let recovered = rec.status("one").unwrap();
        assert_eq!(recovered.state, "paused");
        assert!(recovered.transcribe);
        assert_eq!(recovered.language, "pt-BR");
        assert_eq!(rec.remove("one", false), Err("recorder_busy"));
        rec.remove("one", true).unwrap();
        assert!(!dir.exists());
    }
    #[test]
    fn recovery_list_and_status_preserve_transcribe_language_and_legacy_defaults() {
        let d = tempfile::tempdir().unwrap();
        let cloud_dir = folder(d.path(), "cloud").unwrap();
        fs::create_dir(&cloud_dir).unwrap();
        write_json(
            &cloud_dir.join("options.json"),
            &json!({"lectureId":"cloud","transcribe":true,"language":"en-US"}),
        )
        .unwrap();
        fs::write(cloud_dir.join("partial"), vec![0u8; 32]).unwrap();

        let legacy_dir = folder(d.path(), "legacy").unwrap();
        fs::create_dir(&legacy_dir).unwrap();
        write_json(
            &legacy_dir.join("options.json"),
            &json!({"lectureId":"legacy"}),
        )
        .unwrap();
        fs::write(legacy_dir.join("partial"), vec![0u8; 16]).unwrap();

        let rec = Recorder::open(d.path().to_owned()).unwrap();

        let cloud = rec.status("cloud").unwrap();
        assert_eq!(cloud.state, "paused");
        assert!(cloud.transcribe);
        assert_eq!(cloud.language, "en-US");
        let cloud_json = serde_json::to_value(&cloud).unwrap();
        assert_eq!(cloud_json["transcribe"], json!(true));
        assert_eq!(cloud_json["language"], json!("en-US"));

        let legacy = rec.status("legacy").unwrap();
        assert_eq!(legacy.state, "paused");
        assert!(!legacy.transcribe);
        assert_eq!(legacy.language, "pt-BR");

        let list = rec.list().unwrap();
        assert_eq!(list.len(), 2);
        let listed_cloud = list.iter().find(|r| r.lecture_id == "cloud").unwrap();
        assert_eq!(listed_cloud.state, "paused");
        assert!(listed_cloud.transcribe);
        assert_eq!(listed_cloud.language, "en-US");
        let listed_legacy = list.iter().find(|r| r.lecture_id == "legacy").unwrap();
        assert_eq!(listed_legacy.state, "paused");
        assert!(!listed_legacy.transcribe);
        assert_eq!(listed_legacy.language, "pt-BR");
    }
    #[test]
    fn durable_offline_retry_and_absolute_timestamps() {
        run(async {
            let d = tempfile::tempdir().unwrap();
            let dir = prepare(d.path());
            File::create(pcm(&dir, 0))
                .unwrap()
                .set_len((FRAMES * 2) as u64)
                .unwrap();
            fs::write(pcm(&dir, 1), vec![0; RATE * 2]).unwrap();
            let cfg = config();
            let (api, req) = reply(503, json!({"message":"transient"}));
            assert_eq!(
                commit(
                    &dir,
                    1,
                    transcribe(&api, "fictional", &cfg, 1, vec![0; RATE * 2]).await
                ),
                Err("provider_busy")
            );
            req.join().unwrap();
            let rec = Recorder::open(d.path().to_owned()).unwrap();
            assert_eq!(
                rec.status("one").unwrap().error.as_deref(),
                Some("provider_busy")
            );
            assert!(!done(&dir, 1).exists());
            let (api, req) = reply(
                200,
                json!({"results":{"utterances":[{"start":0.6,"end":1.02,"transcript":"dois"},{"start":0.1,"end":0.5,"transcript":"um"}]}}),
            );
            let rows =
                transcribe(&api, "fictional", &cfg, 1, fs::read(pcm(&dir, 1)).unwrap()).await;
            commit(&dir, 1, rows).unwrap();
            let (h, b) = req.join().unwrap();
            assert!(h.starts_with("POST /listen?model=nova-3&language=pt-BR&smart_format=true&punctuate=true&utterances=true "));
            assert!(
                h.to_lowercase().contains("content-type: audio/wav")
                    && h.to_lowercase().contains("authorization: token fictional")
            );
            assert_eq!(&b[..4], b"RIFF");
            assert_eq!(b.len(), 44 + RATE * 2);
            commit(
                &dir,
                0,
                stitch(
                    &json!({"results":{"channels":[{"alternatives":[{"transcript":"intro"}]}]}}),
                    "one",
                    0,
                    0.,
                    300.,
                ),
            )
            .unwrap();
            let t = transcript(&dir, "one", "finished").unwrap();
            assert_eq!(t.status.completed, 2);
            assert_eq!(t.status.error, None);
            assert_eq!(t.segments[0].text, "intro");
            assert_eq!(t.segments[1].start_sec, 300.1);
            assert_eq!(t.segments[1].text, "um dois");
            assert_eq!(t.segments[1].end_sec, 301.);
            assert!(!serde_json::to_string(&t.status).unwrap().contains("intro"))
        })
    }
}
