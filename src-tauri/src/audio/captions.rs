use super::*;
use crate::providers::group;
use serde_json::Value;

const BAD: &str = "caption_format";

fn timestamp(s: &str) -> Option<f64> {
    let mut fields = s.split(':').rev();
    let seconds = fields.next()?.parse::<f64>().ok()?;
    let mins = fields.next()?.parse::<u32>().ok()?;
    let hours = fields.next().unwrap_or("0").parse::<u32>().ok()?;
    if fields.next().is_some() || !(0.0..60.).contains(&seconds) || mins >= 60 {
        return None;
    }
    Some(hours as f64 * 3600. + mins as f64 * 60. + seconds)
}

fn clean(input: &str) -> String {
    let mut tag = false;
    let plain: String = input
        .chars()
        .filter(|&c| match c {
            '<' => {
                tag = true;
                false
            }
            '>' if tag => {
                tag = false;
                false
            }
            _ => !tag,
        })
        .collect();
    plain
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn parse(data: &str, json: bool, id: &str, duration: f64) -> Result<Vec<Segment>> {
    let mut cues = Vec::new();
    if json {
        let body: Value = serde_json::from_str(data).map_err(|_| BAD)?;
        for event in body["events"].as_array().ok_or(BAD)? {
            let Some(parts) = event["segs"].as_array() else {
                continue;
            };
            let raw: String = parts.iter().filter_map(|s| s["utf8"].as_str()).collect();
            if raw.trim().is_empty() {
                continue;
            }
            let start = event["tStartMs"].as_u64().ok_or(BAD)? as f64 / 1000.;
            let len = event["dDurationMs"].as_u64().ok_or(BAD)? as f64 / 1000.;
            cues.push((
                start,
                start + len,
                raw.split_whitespace().collect::<Vec<_>>().join(" "),
            ));
        }
    } else {
        for block in data.replace("\r\n", "\n").split("\n\n") {
            let mut lines = block.lines();
            let Some(times) = lines.find(|s| s.contains(" --> ")) else {
                continue;
            };
            let (a, b) = times.split_once(" --> ").ok_or(BAD)?;
            let start = timestamp(a.trim()).ok_or(BAD)?;
            let end = timestamp(b.split_whitespace().next().ok_or(BAD)?).ok_or(BAD)?;
            cues.push((start, end, clean(&lines.collect::<Vec<_>>().join(" "))));
        }
    }
    cues.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut rows: Vec<Segment> = vec![];
    let mut previous = String::new();
    for (start, end, text) in cues {
        let end = end.min(duration);
        if end <= start || text.is_empty() {
            continue;
        }
        let words: Vec<_> = text.split_whitespace().collect();
        let mut skip = 0;
        if let Some(last) = rows.last_mut()
            && start <= last.end_sec + 0.12
        {
            let old: Vec<_> = previous.split_whitespace().collect();
            // YouTube repeats the last line in the next window, often after a 10ms cue.
            skip = (1..=old.len().min(words.len()).min(128))
                .rev()
                .find(|&n| {
                    old[old.len() - n..] == words[..n]
                        && (n >= 2 || start < last.end_sec || n == old.len() || n == words.len())
                })
                .unwrap_or(0);
            if skip == words.len() {
                last.end_sec = last.end_sec.max(end);
                previous = text;
                continue;
            }
        }
        rows.push(Segment {
            id: format!("{id}-yt-{}", rows.len()),
            lecture_id: id.into(),
            text: words[skip..].join(" "),
            start_sec: start,
            end_sec: end,
        });
        previous = text;
    }
    if rows.is_empty() {
        return Err("captions_missing");
    }
    Ok(group(rows))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rolling_vtt() {
        let data = "WEBVTT\r\n\r\n1\r\n00:00:01.125 --> 00:00:02.000 align:start\nhello <00:00:01.500><c>world</c>\n\n00:02.000 --> 00:02.010\nhello world\n\n00:02.010 --> 00:05.012\nhello world\n&amp; goodbye\n\n00:08.000 --> 00:12.000\nhello world";
        let rows = parse(data, false, "one", 10.).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].text, "hello world & goodbye");
        assert_eq!(rows[0].start_sec, 1.125);
        assert_eq!(rows[0].end_sec, 5.012);
        assert_eq!(rows[1].end_sec, 10.);
    }
    #[test]
    fn json3_windows() {
        let data = r#"{"events":[{},{"tStartMs":500,"dDurationMs":2300,"segs":[{"utf8":"one"},{"utf8":" two"}]},{"tStartMs":1400,"dDurationMs":2000,"segs":[{"utf8":"two three"}]}]}"#;
        let rows = parse(data, true, "one", 10.).unwrap();
        assert_eq!(rows[0].text, "one two three");
        assert_eq!(rows[0].end_sec, 3.4);
        assert!(parse("{}", true, "one", 10.).is_err());
    }
}
