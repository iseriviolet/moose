//! The original filename is never passed to a subprocess. Probe, remux and
//! audio conversion reuse the same open file, rewinding between operations.
use super::*;
use std::io::Read;

const PART: usize = 4 * 1024 * 1024;
const LIMIT: usize = 1024 * 1024 * 1024;
const MP4: &str = "video.mp4";
const WEBM: &str = "video.webm";
const INPUT: [&str; 4] = [
    "-protocol_whitelist",
    "fd",
    "-format_whitelist",
    "mov,matroska,webm",
];

pub(in crate::audio) fn info(dir: &Path) -> Result<Option<(&'static str, usize)>> {
    for (name, mime) in [(MP4, "video/mp4"), (WEBM, "video/webm")] {
        let path = dir.join(name);
        if !io(path.try_exists())? {
            continue;
        }
        let meta = io(path.symlink_metadata())?;
        if !meta.is_file() || meta.len() == 0 || meta.len() > LIMIT as u64 {
            return Err(IO);
        }
        return Ok(Some((mime, (meta.len() as usize).div_ceil(PART))));
    }
    Ok(None)
}
pub(in crate::audio) fn chunk(rec: &Recorder, id: &str, index: usize) -> Result<Vec<u8>> {
    let _guard = rec.gate.lock().map_err(|_| IO)?;
    let dir = rec.locate(id)?;
    if !dir.join("finished").is_file() {
        return Err("no_video");
    }
    let (mime, parts) = info(&dir)?.ok_or("no_video")?;
    if index >= parts {
        return Err("no_video");
    }
    let mut file = io(File::open(dir.join(if mime == "video/mp4" {
        MP4
    } else {
        WEBM
    })))?;
    io(file.seek(SeekFrom::Start((index * PART) as u64)))?;
    let mut buf = Vec::new();
    io(file.take(PART as u64).read_to_end(&mut buf))?;
    Ok(buf)
}

pub(super) fn streams(dir: &Path, file: &mut File) -> Result<Vec<Value>> {
    let probe = find("ffprobe").ok_or("missing_ffprobe")?;
    io(file.rewind())?;
    let out=command(&probe,dir).stdin(io(file.try_clone())?)
        .args(INPUT).args(["-v","error","-show_entries","stream=index,codec_name,codec_type,pix_fmt,width,height:stream_disposition=attached_pic","-of","json","-i","fd:"])
        .output().map_err(|_|CONVERT)?;
    if !out.status.success() {
        return Err(CONVERT);
    }
    let data: Value = serde_json::from_slice(&out.stdout).map_err(|_| CONVERT)?;
    data["streams"].as_array().cloned().ok_or(CONVERT)
}

fn render(dir: &Path, file: &mut File, track: u64, target: &str, copy: bool) -> Result<()> {
    io(file.rewind())?;
    let mut cmd = ffmpeg(dir)?;
    cmd.stdin(io(file.try_clone())?).args(INPUT).args([
        "-threads",
        "4",
        "-i",
        "fd:",
        "-map",
        &format!("0:{track}"),
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-sn",
        "-dn",
    ]);
    if copy {
        cmd.args(["-c", "copy"]);
    } else {
        cmd.args([
            "-vf",
            "scale='trunc(min(1280,iw)/2)*2':-2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "veryfast",
            "-crf",
            "24",
            "-threads",
            "4",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-b:a",
            "96k",
        ]);
    }
    if target == MP4 {
        cmd.args(["-movflags", "+faststart"]);
    }
    let ok = cmd
        .args(["-fs", &LIMIT.to_string(), "--", target])
        .status()
        .map_err(|_| CONVERT)?
        .success();
    let output = dir.join(target);
    if !ok || !output.is_file() {
        return Err(CONVERT);
    }
    let bytes = size(&output)?;
    // ffmpeg may report success at its file-size limit. Never publish a truncated lesson.
    if bytes >= LIMIT {
        return Err("video_size");
    }
    if bytes < 32 {
        return Err(CONVERT);
    }
    io(io(OpenOptions::new().write(true).open(output))?.sync_all())
}

pub(super) fn prepare(dir: &Path, file: &mut File, ext: &str) -> Result<()> {
    let tracks = streams(dir, file)?;
    let Some(v) = tracks
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1)
    else {
        io(file.rewind())?;
        return Ok(());
    };
    let track = v["index"].as_u64().ok_or(CONVERT)?;
    let audio = tracks
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .and_then(|s| s["codec_name"].as_str());
    let safe = match (ext, v["codec_name"].as_str(), audio, v["pix_fmt"].as_str()) {
        ("mp4", Some("h264"), Some("aac"), Some("yuv420p")) => Some(MP4),
        ("webm", Some("vp8" | "vp9" | "av1"), Some("opus" | "vorbis"), Some("yuv420p")) => {
            Some(WEBM)
        }
        _ => None,
    };
    if let Some(target) = safe {
        if render(dir, file, track, target, true).is_ok() {
            return io(file.rewind());
        }
        let failed = dir.join(target);
        if failed.exists() {
            io(fs::remove_file(failed))?
        }
    }
    render(dir, file, track, MP4, false)?;
    io(file.rewind())
}
