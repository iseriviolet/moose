use crate::storage::Result;
use reqwest::{
    Client, RequestBuilder,
    header::{AUTHORIZATION, HeaderValue},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use tauri::State;
use zeroize::Zeroizing;

type Secret = Zeroizing<String>;
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Deepgram,
    OpenRouter,
}
use Provider::*;
#[derive(Serialize)]
pub struct KeyStatus {
    deepgram: bool,
    openrouter: bool,
    persistent: bool,
}

#[cfg_attr(
    any(
        windows,
        test,
        not(any(target_os = "android", target_os = "linux"))
    ),
    derive(Default)
)]
pub struct Keys {
    #[cfg(all(any(target_os = "android", target_os = "linux"), not(test)))]
    file: crate::vault::FileVault,
    #[cfg(any(
        test,
        all(not(windows), not(target_os = "android"), not(target_os = "linux"))
    ))]
    memory: std::sync::Mutex<[Option<Secret>; 2]>,
}
// Tests deliberately never open a real credential store.
#[cfg(all(windows, not(test)))]
impl Keys {
    pub fn open(_dir: &std::path::Path) -> Result<Self> {
        Ok(Self::default())
    }
    fn entry(p: Provider) -> Result<keyring::Entry> {
        keyring::Entry::new(
            "io.github.iseriviolet.moose",
            match p {
                Deepgram => "deepgram-v1",
                OpenRouter => "openrouter-v1",
            },
        )
        .map_err(|_| "vault")
    }
    pub fn get(&self, p: Provider) -> Result<Option<Secret>> {
        match Self::entry(p)?.get_password() {
            Ok(s) => Ok(Some(Zeroizing::new(s))),
            Err(keyring::Error::NoEntry) => Ok(None),
            _ => Err("vault"),
        }
    }
    fn set(&self, p: Provider, key: Option<Secret>) -> Result<()> {
        let entry = Self::entry(p)?;
        match key {
            Some(s) => entry.set_password(&s).map_err(|_| "vault"),
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                _ => Err("vault"),
            },
        }
    }
}
#[cfg(all(any(target_os = "android", target_os = "linux"), not(test)))]
impl Keys {
    pub fn open(dir: &std::path::Path) -> Result<Self> {
        Ok(Self {
            file: crate::vault::FileVault::open(dir)?,
        })
    }
    fn key_name(p: Provider) -> &'static str {
        match p {
            Deepgram => "deepgram-v1",
            OpenRouter => "openrouter-v1",
        }
    }
    pub fn get(&self, p: Provider) -> Result<Option<Secret>> {
        self.file.get(Self::key_name(p))
    }
    fn set(&self, p: Provider, key: Option<Secret>) -> Result<()> {
        self.file.set(Self::key_name(p), key.as_deref().map(String::as_str))
    }
}
#[cfg(any(
    test,
    all(not(windows), not(target_os = "android"), not(target_os = "linux"))
))]
impl Keys {
    pub fn open(_dir: &std::path::Path) -> Result<Self> {
        Ok(Self::default())
    }
    pub fn get(&self, p: Provider) -> Result<Option<Secret>> {
        Ok(self.memory.lock().map_err(|_| "vault")?[p as usize].clone())
    }
    fn set(&self, p: Provider, key: Option<Secret>) -> Result<()> {
        self.memory.lock().map_err(|_| "vault")?[p as usize] = key;
        Ok(())
    }
}
impl Keys {
    fn status(&self) -> Result<KeyStatus> {
        Ok(KeyStatus {
            deepgram: self.get(Deepgram)?.is_some(),
            openrouter: self.get(OpenRouter)?.is_some(),
            persistent: cfg!(all(windows, not(test)))
                || cfg!(all(any(target_os = "android", target_os = "linux"), not(test))),
        })
    }
    fn save(&self, p: Provider, key: String) -> Result<KeyStatus> {
        let key = Zeroizing::new(key);
        if !(8..=1024).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("key_format");
        }
        self.set(p, Some(key))?;
        self.status()
    }
    pub fn require(&self, p: Provider) -> Result<Secret> {
        self.get(p)?.ok_or("key_missing")
    }
}

#[tauri::command]
pub fn provider_key_status(keys: State<'_, Keys>) -> Result<KeyStatus> {
    keys.status()
}
#[tauri::command]
pub fn provider_key_store(
    keys: State<'_, Keys>,
    provider: Provider,
    key: String,
) -> Result<KeyStatus> {
    keys.save(provider, key)
}
#[tauri::command]
pub fn provider_key_clear(keys: State<'_, Keys>, provider: Provider) -> Result<KeyStatus> {
    keys.set(provider, None)?;
    keys.status()
}
#[tauri::command]
pub async fn provider_key_test(keys: State<'_, Keys>, provider: Provider) -> Result<KeyStatus> {
    let key = keys.require(provider)?;
    Api::default().check(provider, &key).await?;
    keys.status()
}

// Endpoint injection is confined to native loopback tests. No caller-provided host,
// no forwarding credentials across redirects, no provider response bodies in errors.
pub struct Api {
    deepgram: String,
    router: String,
}
impl Default for Api {
    fn default() -> Self {
        Self {
            deepgram: "https://api.deepgram.com/v1".into(),
            router: "https://openrouter.ai/api/v1".into(),
        }
    }
}
fn client() -> Result<Client> {
    let builder = Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(150));
    #[cfg(test)]
    let builder = builder.no_proxy();
    #[cfg(not(test))]
    let builder = builder.https_only(true);
    builder.build().map_err(|_| "network")
}
fn bearer_header(p: Provider, key: &str) -> Result<HeaderValue> {
    let auth = Zeroizing::new(format!(
        "{} {key}",
        match p {
            Deepgram => "Token",
            OpenRouter => "Bearer",
        }
    ));
    let mut header = HeaderValue::from_str(&auth).map_err(|_| "key_format")?;
    header.set_sensitive(true);
    Ok(header)
}
fn status_err(code: u16) -> Result<()> {
    match code {
        200..=299 => Ok(()),
        401 => Err("key_invalid"),
        403 => Err("key_permission"),
        402 => Err("credits"),
        429 => Err("rate_limit"),
        408 | 500..=599 => Err("provider_busy"),
        _ => Err("provider_request"),
    }
}
async fn send(req: RequestBuilder, p: Provider, key: &str) -> Result<Value> {
    let header = bearer_header(p, key)?;
    let mut res = req
        .header(AUTHORIZATION, header)
        .send()
        .await
        .map_err(|_| "network")?;
    status_err(res.status().as_u16())?;
    let mut data = Zeroizing::new(Vec::new());
    while let Some(b) = res.chunk().await.map_err(|_| "network")? {
        if data.len() + b.len() > 8 * 1024 * 1024 {
            return Err("provider_reply");
        }
        data.extend_from_slice(&b)
    }
    let v: Value = serde_json::from_slice(&data).map_err(|_| "provider_reply")?;
    if !v.is_object() || v.get("error").is_some_and(|v| !v.is_null()) || v.to_string().contains(key)
    {
        return Err("provider_reply");
    }
    Ok(v)
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Speech {
    pub language: Option<String>,
    pub glossary_terms: Vec<String>,
}
impl Speech {
    pub fn validate(&self) -> Result<()> {
        if self.language.as_ref().is_some_and(|s| {
            s.is_empty()
                || s.len() > 24
                || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }) || self
            .glossary_terms
            .iter()
            .map(|s| s.len() + 1)
            .sum::<usize>()
            > 1500
            || self.glossary_terms.len() > 100
            || self
                .glossary_terms
                .iter()
                .any(|s| s.chars().any(char::is_control))
        {
            return Err("speech_options");
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub id: String,
    pub lecture_id: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

pub struct ChatReply {
    pub content: String,
    pub reasoning: Option<String>,
    pub cancelled: bool,
}

pub enum StreamDelta {
    Reasoning(String),
    Content(String),
}

fn extract_api_reasoning(message: &Value) -> Option<String> {
    if let Some(s) = message["reasoning"]
        .as_str()
        .or_else(|| message["reasoning_content"].as_str())
    {
        let trimmed = s.trim();
        if !trimmed.is_empty() && trimmed.len() < 100000 {
            return Some(trimmed.to_owned());
        }
    }
    if let Some(details) = message["reasoning_details"].as_array() {
        let mut parts = Vec::new();
        for item in details {
            if let Some(s) = item["text"]
                .as_str()
                .or_else(|| item["summary"].as_str())
            {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    parts.push(trimmed);
                }
            }
        }
        let joined = parts.join("\n\n");
        if !joined.is_empty() && joined.len() < 100000 {
            return Some(joined);
        }
    }
    None
}

fn extract_delta_reasoning(delta: &Value) -> Option<String> {
    if let Some(s) = delta["reasoning"]
        .as_str()
        .or_else(|| delta["reasoning_content"].as_str())
    {
        if !s.is_empty() && s.len() < 100000 {
            return Some(s.to_owned());
        }
    }
    if let Some(details) = delta["reasoning_details"].as_array() {
        let mut joined = String::new();
        for item in details {
            if let Some(s) = item["text"]
                .as_str()
                .or_else(|| item["summary"].as_str())
            {
                if !s.is_empty() {
                    joined.push_str(s);
                }
            }
        }
        if !joined.is_empty() && joined.len() < 100000 {
            return Some(joined);
        }
    }
    None
}

async fn race_cancel<T, F: std::future::Future<Output = T>>(
    cancel: Option<&mut tokio::sync::watch::Receiver<bool>>,
    fut: F,
) -> Option<T> {
    let Some(rx) = cancel else {
        return Some(fut.await);
    };
    if *rx.borrow() {
        return None;
    }
    let mut fut = std::pin::pin!(fut);
    let mut changed = std::pin::pin!(rx.changed());
    std::future::poll_fn(|cx| {
        if let std::task::Poll::Ready(res) = fut.as_mut().poll(cx) {
            return std::task::Poll::Ready(Some(res));
        }
        if changed.as_mut().poll(cx).is_ready() {
            return std::task::Poll::Ready(None);
        }
        std::task::Poll::Pending
    })
    .await
}

fn apply_sse_line(
    trimmed: &str,
    key: &str,
    reasoning_buf: &mut String,
    content_buf: &mut String,
    on_delta: &mut impl FnMut(StreamDelta),
) -> Result<bool> {
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return Ok(false);
    }
    let Some(rest) = trimmed.strip_prefix("data:") else {
        return Ok(false);
    };
    let payload = rest.trim_start();
    if payload == "[DONE]" {
        return Ok(true);
    }
    if payload.contains(key) {
        return Err("provider_reply");
    }
    let Ok(v) = serde_json::from_str::<Value>(payload) else {
        return Ok(false);
    };
    if v.get("error").is_some_and(|e| !e.is_null()) {
        return Err("provider_reply");
    }
    let choice = &v["choices"][0];
    let delta = if choice["delta"].is_object() {
        &choice["delta"]
    } else {
        &choice["message"]
    };
    if let Some(piece) = extract_delta_reasoning(delta) {
        if reasoning_buf.len() + piece.len() < 100000 {
            reasoning_buf.push_str(&piece);
            on_delta(StreamDelta::Reasoning(piece));
        }
    }
    if let Some(piece) = delta["content"].as_str() {
        if !piece.is_empty() && content_buf.len() + piece.len() < 100000 {
            content_buf.push_str(piece);
            on_delta(StreamDelta::Content(piece.to_owned()));
        }
    }
    Ok(false)
}

impl Api {
    #[cfg(test)]
    pub fn local(addr: std::net::SocketAddr) -> Self {
        assert!(addr.ip().is_loopback());
        let url = format!("http://{addr}");
        Self {
            deepgram: url.clone(),
            router: url,
        }
    }
    async fn check(&self, p: Provider, key: &str) -> Result<()> {
        let url = match p {
            Deepgram => format!("{}/auth/token", self.deepgram),
            OpenRouter => format!("{}/key", self.router),
        };
        let result = send(client()?.get(url).timeout(Duration::from_secs(20)), p, key).await?;
        if result.as_object().is_none_or(|o| o.is_empty())
            || (matches!(p, OpenRouter) && !result["data"].is_object())
        {
            return Err("provider_reply");
        }
        Ok(())
    }
    pub async fn listen(&self, key: &str, audio: Vec<u8>, cfg: &Speech) -> Result<Value> {
        cfg.validate()?;
        let mut req = client()?
            .post(format!("{}/listen", self.deepgram))
            .header("Content-Type", "audio/wav")
            .query(&[
                ("model", "nova-3"),
                ("language", cfg.language.as_deref().unwrap_or("pt-BR")),
                ("smart_format", "true"),
                ("punctuate", "true"),
                ("utterances", "true"),
            ]);
        // Nova-3 allows 500 tokens. Bound UTF-8 bytes conservatively, including separators.
        let mut budget = 450usize;
        for term in &cfg.glossary_terms {
            let Some(left) = budget.checked_sub(term.trim().len() + 1) else {
                continue;
            };
            budget = left;
            if !term.trim().is_empty() {
                req = req.query(&[("keyterm", term.trim())]);
            }
        }
        send(req.body(audio), Deepgram, key).await
    }
    pub async fn chat(
        &self,
        key: &str,
        model: Option<&str>,
        system: &str,
        body: Value,
    ) -> Result<String> {
        Ok(self.chat_with_reasoning(key, model, system, body).await?.content)
    }
    pub async fn chat_with_reasoning(
        &self,
        key: &str,
        model: Option<&str>,
        system: &str,
        body: Value,
    ) -> Result<ChatReply> {
        let model = model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("openrouter/free");
        if model.len() > 180 || !model.is_ascii() || model.chars().any(char::is_control) {
            return Err("provider_request");
        }
        let request=client()?.post(format!("{}/chat/completions",self.router)).header("HTTP-Referer","https://github.com/iseriviolet/moose")
   .header("X-Title","moose").json(&json!({"model":model,"messages":[{"role":"system","content":system},{"role":"user","content":body.to_string()}]}));
        let v = send(request, OpenRouter, key).await?;
        let message = &v["choices"][0]["message"];
        let content = message["content"]
            .as_str()
            .map(str::trim)
            .filter(|t| !t.is_empty() && t.len() < 100000)
            .map(String::from)
            .ok_or("provider_reply")?;
        let reasoning = extract_api_reasoning(message);
        Ok(ChatReply {
            content,
            reasoning,
            cancelled: false,
        })
    }
    pub async fn chat_stream<F>(
        &self,
        key: &str,
        model: Option<&str>,
        system: &str,
        body: Value,
        mut cancel: Option<&mut tokio::sync::watch::Receiver<bool>>,
        mut on_delta: F,
    ) -> Result<ChatReply>
    where
        F: FnMut(StreamDelta),
    {
        let model = model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("openrouter/free");
        if model.len() > 180 || !model.is_ascii() || model.chars().any(char::is_control) {
            return Err("provider_request");
        }
        if cancel.as_deref().is_some_and(|rx| *rx.borrow()) {
            return Ok(ChatReply {
                content: String::new(),
                reasoning: None,
                cancelled: true,
            });
        }
        let header = bearer_header(OpenRouter, key)?;
        let req = client()?
            .post(format!("{}/chat/completions", self.router))
            .header("HTTP-Referer", "https://github.com/iseriviolet/moose")
            .header("X-Title", "moose")
            .header("Accept", "text/event-stream, application/json")
            .header(AUTHORIZATION, header)
            .json(&json!({
                "model": model,
                "stream": true,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": body.to_string()}
                ]
            }));
        let mut res = match race_cancel(cancel.as_deref_mut(), req.send()).await {
            Some(sent) => sent.map_err(|_| "network")?,
            None => {
                return Ok(ChatReply {
                    content: String::new(),
                    reasoning: None,
                    cancelled: true,
                });
            }
        };
        status_err(res.status().as_u16())?;

        let is_json = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|ct| ct.to_ascii_lowercase().contains("application/json"));

        if is_json {
            let mut data = Zeroizing::new(Vec::new());
            loop {
                let chunk = match race_cancel(cancel.as_deref_mut(), res.chunk()).await {
                    Some(c) => c.map_err(|_| "network")?,
                    None => {
                        return Ok(ChatReply {
                            content: String::new(),
                            reasoning: None,
                            cancelled: true,
                        });
                    }
                };
                let Some(b) = chunk else { break };
                if data.len() + b.len() > 8 * 1024 * 1024 {
                    return Err("provider_reply");
                }
                data.extend_from_slice(&b);
            }
            let v: Value = serde_json::from_slice(&data).map_err(|_| "provider_reply")?;
            if !v.is_object()
                || v.get("error").is_some_and(|e| !e.is_null())
                || v.to_string().contains(key)
            {
                return Err("provider_reply");
            }
            let message = &v["choices"][0]["message"];
            let content = message["content"]
                .as_str()
                .map(str::trim)
                .filter(|t| !t.is_empty() && t.len() < 100000)
                .map(String::from)
                .ok_or("provider_reply")?;
            let reasoning = extract_api_reasoning(message);
            if let Some(r) = &reasoning {
                on_delta(StreamDelta::Reasoning(r.clone()));
            }
            on_delta(StreamDelta::Content(content.clone()));
            return Ok(ChatReply {
                content,
                reasoning,
                cancelled: false,
            });
        }

        let mut total_bytes = 0usize;
        let mut raw_buf = Vec::new();
        let mut content_buf = String::new();
        let mut reasoning_buf = String::new();
        let mut cancelled = false;
        let mut done = false;

        while !done {
            let chunk = match race_cancel(cancel.as_deref_mut(), res.chunk()).await {
                Some(c) => c.map_err(|_| "network")?,
                None => {
                    cancelled = true;
                    break;
                }
            };
            let Some(b) = chunk else { break };
            total_bytes += b.len();
            if total_bytes > 8 * 1024 * 1024 {
                return Err("provider_reply");
            }
            raw_buf.extend_from_slice(&b);
            while let Some(pos) = raw_buf.iter().position(|&byte| byte == b'\n') {
                let mut line_bytes = raw_buf.drain(..=pos).collect::<Vec<u8>>();
                line_bytes.pop();
                if line_bytes.last() == Some(&b'\r') {
                    line_bytes.pop();
                }
                let line = String::from_utf8_lossy(&line_bytes);
                if apply_sse_line(
                    line.trim_end(),
                    key,
                    &mut reasoning_buf,
                    &mut content_buf,
                    &mut on_delta,
                )? {
                    done = true;
                    break;
                }
            }
        }

        if !cancelled && !raw_buf.is_empty() {
            let line = String::from_utf8_lossy(&raw_buf);
            let _ = apply_sse_line(
                line.trim(),
                key,
                &mut reasoning_buf,
                &mut content_buf,
                &mut on_delta,
            )?;
        }

        if !cancelled && content_buf.trim().is_empty() {
            return Err("provider_reply");
        }
        Ok(ChatReply {
            content: content_buf.trim().to_owned(),
            reasoning: (!reasoning_buf.trim().is_empty())
                .then(|| reasoning_buf.trim().to_owned()),
            cancelled,
        })
    }
}

// Merge timed units without interpolating timestamps or changing the first id.
pub fn group(rows: Vec<Segment>) -> Vec<Segment> {
    let mut out: Vec<Segment> = vec![];
    for row in rows {
        if let Some(last) = out.last_mut() {
            let len = last.text.chars().count();
            let sentence = last
                .text
                .trim_end_matches(['"', '”', '’', ')'])
                .ends_with(['.', '!', '?', '…']);
            if row.start_sec < last.end_sec + 1.8
                && row.end_sec - last.start_sec <= 28.
                && len + 1 + row.text.chars().count() <= 300
                && !(sentence && (len >= 72 || last.end_sec - last.start_sec >= 8.))
            {
                last.text.push(' ');
                last.text.push_str(&row.text);
                last.end_sec = last.end_sec.max(row.end_sec);
                continue;
            }
        }
        out.push(row);
    }
    out
}

pub fn stitch(
    v: &Value,
    id: &str,
    index: usize,
    offset: f64,
    duration: f64,
) -> Result<Vec<Segment>> {
    let results = &v["results"];
    let mut out = vec![];
    if let Some(rows) = results["utterances"].as_array() {
        for (n, row) in rows.iter().enumerate() {
            let text = row["transcript"].as_str().ok_or("provider_reply")?.trim();
            if text.is_empty() {
                continue;
            }
            let start = row["start"].as_f64().ok_or("provider_reply")?;
            let end = row["end"].as_f64().ok_or("provider_reply")?;
            if start < 0. || start > duration || end < start {
                return Err("provider_reply");
            }
            // Long uninterrupted utterances can be split at real word boundaries.
            if (end - start > 28. || text.chars().count() > 300)
                && let Some(words) = row["words"].as_array().filter(|w| !w.is_empty())
            {
                let mut units = Vec::new();
                for (j, word) in words.iter().enumerate() {
                    let a = word["start"].as_f64().ok_or("provider_reply")?;
                    let b = word["end"].as_f64().ok_or("provider_reply")?;
                    if a < start || a > duration || b < a || b > end + 0.01 {
                        return Err("provider_reply");
                    }
                    let token = word["punctuated_word"]
                        .as_str()
                        .or_else(|| word["word"].as_str())
                        .ok_or("provider_reply")?;
                    units.push(Segment {
                        id: format!("{id}-{index}-{n}-{j}"),
                        lecture_id: id.into(),
                        start_sec: offset + if j == 0 { start } else { a },
                        end_sec: offset + if j + 1 == words.len() { end } else { b }.min(duration),
                        text: token.into(),
                    });
                }
                out.extend(units);
                continue;
            }
            out.push(Segment {
                id: format!("{id}-{index}-{n}"),
                lecture_id: id.into(),
                text: text.into(),
                start_sec: offset + start,
                end_sec: offset + end.min(duration),
            })
        }
        out.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
    }
    if out.is_empty() {
        if let Some(t) = results["channels"][0]["alternatives"][0]["transcript"].as_str() {
            if !t.trim().is_empty() {
                out.push(Segment {
                    id: format!("{id}-{index}-0"),
                    lecture_id: id.into(),
                    text: t.trim().into(),
                    start_sec: offset,
                    end_sec: offset + duration,
                });
            }
        } else if !results["utterances"].is_array() {
            return Err("provider_reply");
        }
    }
    Ok(group(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::{reply, run};
    #[test]
    fn isolated_status_clear_and_invalid_input() {
        let keys = Keys::default();
        assert!(matches!(keys.require(Deepgram), Err("key_missing")));
        assert!(matches!(
            keys.save(Deepgram, "bad token".into()),
            Err("key_format")
        ));
        let status = keys.save(Deepgram, "fixture-one".into()).unwrap();
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            json!({"deepgram":true,"openrouter":false,"persistent":false})
        );
        keys.save(OpenRouter, "fixture-two".into()).unwrap();
        keys.set(Deepgram, None).unwrap();
        keys.set(Deepgram, None).unwrap();
        assert!(!keys.status().unwrap().deepgram);
        assert_eq!(keys.require(OpenRouter).unwrap().as_str(), "fixture-two");
    }
    #[test]
    fn auth_paths_headers_error_mapping_and_redaction() {
        run(async {
            for (p, path, auth) in [
                (Deepgram, "/auth/token", "token"),
                (OpenRouter, "/key", "bearer"),
            ] {
                let (client, request) = reply(200, json!({"data":{"valid":true}}));
                client.check(p, "dummy-value").await.unwrap();
                let (headers, body) = request.join().unwrap();
                assert!(headers.starts_with(&format!("GET {path} HTTP/")));
                assert!(
                    headers
                        .to_lowercase()
                        .contains(&format!("authorization: {auth} dummy-value"))
                );
                assert!(body.is_empty());
            }
            for (status, error) in [
                (401, "key_invalid"),
                (403, "key_permission"),
                (402, "credits"),
                (429, "rate_limit"),
                (503, "provider_busy"),
                (302, "provider_request"),
                (200, "provider_reply"),
            ] {
                let (client, req) = reply(status, json!({"data":{"sensitive":"dummy-value"}}));
                assert_eq!(client.check(OpenRouter, "dummy-value").await, Err(error));
                req.join().unwrap();
            }
        })
    }
    #[test]
    fn locale_override_and_glossary_are_encoded() {
        run(async {
            let (client, req) = reply(200, json!({"results":{"utterances":[]}}));
            let cfg = Speech {
                language: Some("en-US".into()),
                glossary_terms: vec!["Cálculo II".into(), "A&B".into()],
            };
            let v = client.listen("test-value", vec![0], &cfg).await.unwrap();
            let (h, _) = req.join().unwrap();
            assert!(
                h.contains("language=en-US") && h.contains("keyterm=C%C3%A1lculo+II&keyterm=A%26B")
            );
            assert!(stitch(&v, "x", 0, 0., 1.).unwrap().is_empty());
            assert!(stitch(&json!({}), "x", 0, 0., 1.).is_err());
            assert!(
                stitch(
                    &json!({"results":{"utterances":[{"transcript":"x","start":-1,"end":1}]}}),
                    "x",
                    0,
                    0.,
                    1.
                )
                .is_err()
            );
        })
    }
    #[test]
    fn chat_with_reasoning_extracts_all_reasoning_shapes() {
        run(async {
            for (message, expected) in [
                (
                    json!({"content":"Answer","reasoning":"  First think  "}),
                    Some("First think"),
                ),
                (
                    json!({"content":"Answer","reasoning_content":"DeepSeek thought"}),
                    Some("DeepSeek thought"),
                ),
                (
                    json!({"content":"Answer","reasoning_details":[{"text":"Step A"},{"summary":"Step B"},{"text":"  "}]}),
                    Some("Step A\n\nStep B"),
                ),
                (json!({"content":"Answer"}), None),
            ] {
                let (client, req) = reply(200, json!({"choices":[{"message":message}]}));
                let out = client
                    .chat_with_reasoning("dummy-value", None, "sys", json!({"q":"hi"}))
                    .await
                    .unwrap();
                req.join().unwrap();
                assert_eq!(out.content, "Answer");
                assert_eq!(out.reasoning.as_deref(), expected);
            }
        })
    }
    #[test]
    fn chat_stream_parses_sse_deltas_json_fallback_and_cancel() {
        run(async {
            // 1. Multi-chunk SSE stream with reasoning, reasoning_content, reasoning_details, and content
            let sse_chunks = vec![
                "data: {\"choices\":[{\"delta\":{\"reasoning\":\"Plan \"}}]}\n\n".into(),
                ": keep-alive\n\ndata: {\"choices\":[{\"delta\":{\"reasoning_content\":\"step\"}}]}\n".into(),
                "data: {\"choices\":[{\"delta\":{\"reasoning_details\":[{\"text\":\" 2\"}]}}]}\n\n".into(),
                "data: {\"choices\":[{\"delta\":{\"content\":\"Olá \"}}]}\n".into(),
                "data: {\"choices\":[{\"delta\":{\"content\":\"mundo!\"}}]}\n\ndata: [DONE]\n\n".into(),
            ];
            let (client, req) = crate::mock::reply_raw(200, "text/event-stream", sse_chunks);
            let mut events = Vec::new();
            let out = client
                .chat_stream("dummy-value", None, "sys", json!({"q":"oi"}), None, |d| match d {
                    StreamDelta::Reasoning(r) => events.push(("r", r)),
                    StreamDelta::Content(c) => events.push(("c", c)),
                })
                .await
                .unwrap();
            let (_, req_body) = req.join().unwrap();
            let sent: Value = serde_json::from_slice(&req_body).unwrap();
            assert_eq!(sent["stream"], true);
            assert!(!out.cancelled);
            assert_eq!(out.content, "Olá mundo!");
            assert_eq!(out.reasoning.as_deref(), Some("Plan step 2"));
            assert_eq!(
                events,
                vec![
                    ("r", "Plan ".into()),
                    ("r", "step".into()),
                    ("r", " 2".into()),
                    ("c", "Olá ".into()),
                    ("c", "mundo!".into()),
                ]
            );

            // 2. Non-SSE application/json fallback
            let (client, req) = reply(
                200,
                json!({"choices":[{"message":{"content":"Fallback reply","reasoning":"Fallback thought"}}]}),
            );
            let mut fb_events = Vec::new();
            let out = client
                .chat_stream("dummy-value", None, "sys", json!({"q":"hi"}), None, |d| match d {
                    StreamDelta::Reasoning(r) => fb_events.push(("r", r)),
                    StreamDelta::Content(c) => fb_events.push(("c", c)),
                })
                .await
                .unwrap();
            req.join().unwrap();
            assert!(!out.cancelled);
            assert_eq!(out.content, "Fallback reply");
            assert_eq!(out.reasoning.as_deref(), Some("Fallback thought"));
            assert_eq!(
                fb_events,
                vec![
                    ("r", "Fallback thought".into()),
                    ("c", "Fallback reply".into()),
                ]
            );

            // 3. Cancellation via watch::channel mid-stream
            let slow_chunks = vec![
                "data: {\"choices\":[{\"delta\":{\"content\":\"Part 1\"}}]}\n\n".into(),
                "data: {\"choices\":[{\"delta\":{\"content\":\" Part 2\"}}]}\n\n".into(),
                "data: {\"choices\":[{\"delta\":{\"content\":\" Part 3\"}}]}\n\n".into(),
                "data: [DONE]\n\n".into(),
            ];
            let (client, req) = crate::mock::reply_raw(200, "text/event-stream", slow_chunks);
            let (tx, mut rx) = tokio::sync::watch::channel(false);
            let out = client
                .chat_stream(
                    "dummy-value",
                    None,
                    "sys",
                    json!({"q":"stop"}),
                    Some(&mut rx),
                    |d| {
                        if matches!(d, StreamDelta::Content(_)) {
                            let _ = tx.send(true);
                        }
                    },
                )
                .await
                .unwrap();
            let _ = req.join();
            assert!(out.cancelled);
            assert_eq!(out.content, "Part 1");
        })
    }
}

#[cfg(test)]
mod grouping_tests {
    use super::*;
    #[test]
    fn readable_bilingual_lines_and_limits() {
        for pieces in [
            ["na API do,", "ah,", "do transcrevedor,", "e, é isso."],
            ["so,", "uh,", "we add", "two."],
        ] {
            let rows = pieces
                .iter()
                .enumerate()
                .map(|(i, t)| json!({"transcript":t,"start":i as f64+0.125,"end":i as f64+0.75}))
                .collect::<Vec<_>>();
            let out = stitch(&json!({"results":{"utterances":rows}}), "l", 1, 300., 4.).unwrap();
            assert_eq!(out.len(), 1);
            assert_eq!(out[0].text, pieces.join(" "));
            assert_eq!((out[0].start_sec, out[0].end_sec), (300.125, 303.75));
        }
        let unit = |a, b, t: &str| Segment {
            id: "a".into(),
            lecture_id: "b".into(),
            start_sec: a,
            end_sec: b,
            text: t.into(),
        };
        assert_eq!(
            group(vec![unit(0., 1., "wait"), unit(2.8, 4., "now")]).len(),
            2
        );
        assert_eq!(
            group(vec![unit(0., 8., "complete?"), unit(8., 9., "yes")]).len(),
            2
        );
        assert_eq!(
            group(vec![unit(0., 27., "then"), unit(27., 29., "here")]).len(),
            2
        );
        assert_eq!(
            group(vec![unit(0., 1., &"a".repeat(298)), unit(1., 2., "more")]).len(),
            2
        );
    }
    #[test]
    fn language_and_glossary_limits() {
        crate::mock::run(async {
            for lang in ["en", "pt-BR", "es", "fr", "de", "multi"] {
                let (api, req) = crate::mock::reply(200, json!({"results":{"utterances":[]}}));
                let cfg = Speech {
                    language: Some(lang.into()),
                    glossary_terms: vec![" ".into(), "allowed".into(), "x".repeat(450)],
                };
                api.listen("fixture", vec![1], &cfg).await.unwrap();
                let h = req.join().unwrap().0;
                assert!(h.contains(&format!("language={lang}&")));
                assert_eq!(h.matches("keyterm=").count(), 1);
                assert!(h.contains("keyterm=allowed"));
            }
        });
    }
}
