use crate::storage::Result;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use reqwest::{
    Client, RequestBuilder,
    header::{AUTHORIZATION, HeaderValue},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, time::Duration};
use tauri::State;
use zeroize::Zeroizing;

type Secret = Zeroizing<String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Deepgram,
    OpenRouter,
    Google,
    OpenAI,
    Anthropic,
    Groq,
}
use Provider::*;

impl Provider {
    pub const ALL: [Provider; 6] = [Deepgram, OpenRouter, Google, OpenAI, Anthropic, Groq];

    pub fn as_str(self) -> &'static str {
        match self {
            Deepgram => "deepgram",
            OpenRouter => "openrouter",
            Google => "google",
            OpenAI => "openai",
            Anthropic => "anthropic",
            Groq => "groq",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "deepgram" => Some(Deepgram),
            "openrouter" => Some(OpenRouter),
            "google" => Some(Google),
            "openai" => Some(OpenAI),
            "anthropic" => Some(Anthropic),
            "groq" => Some(Groq),
            _ => None,
        }
    }

    #[cfg(not(test))]
    fn vault_key(self) -> &'static str {
        match self {
            Deepgram => "deepgram-v1",
            OpenRouter => "openrouter-v1",
            Google => "google-v1",
            OpenAI => "openai-v1",
            Anthropic => "anthropic-v1",
            Groq => "groq-v1",
        }
    }

    pub fn default_model(self) -> &'static str {
        match self {
            OpenRouter => "deepseek/deepseek-v4.1-flash-1214",
            Google => "gemini-2.5-flash",
            OpenAI => "gpt-4.1-mini",
            Anthropic => "claude-sonnet-4-20250514",
            Groq => "meta-llama/llama-4-scout-17b-16e-instruct",
            Deepgram => "nova-3",
        }
    }
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct KeyStatus {
    pub deepgram: bool,
    pub openrouter: bool,
    pub google: bool,
    pub openai: bool,
    pub anthropic: bool,
    pub groq: bool,
    pub persistent: bool,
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
    memory: std::sync::Mutex<[Option<Secret>; 6]>,
}
// Tests deliberately never open a real credential store.
#[cfg(all(windows, not(test)))]
impl Keys {
    pub fn open(_dir: &std::path::Path) -> Result<Self> {
        Ok(Self::default())
    }
    fn entry(p: Provider) -> Result<keyring::Entry> {
        keyring::Entry::new("io.github.iseriviolet.moose", p.vault_key()).map_err(|_| "vault")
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
    pub fn get(&self, p: Provider) -> Result<Option<Secret>> {
        self.file.get(p.vault_key())
    }
    fn set(&self, p: Provider, key: Option<Secret>) -> Result<()> {
        self.file.set(p.vault_key(), key.as_deref().map(String::as_str))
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

fn valid_key_format(key: &str) -> bool {
    (8..=1024).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic())
}

impl Keys {
    pub fn status(&self) -> Result<KeyStatus> {
        Ok(KeyStatus {
            deepgram: self.get(Deepgram)?.is_some(),
            openrouter: self.get(OpenRouter)?.is_some(),
            google: self.get(Google)?.is_some(),
            openai: self.get(OpenAI)?.is_some(),
            anthropic: self.get(Anthropic)?.is_some(),
            groq: self.get(Groq)?.is_some(),
            persistent: cfg!(all(windows, not(test)))
                || cfg!(all(any(target_os = "android", target_os = "linux"), not(test))),
        })
    }
    fn save(&self, p: Provider, key: String) -> Result<KeyStatus> {
        let key = Zeroizing::new(key);
        if !valid_key_format(&key) {
            return Err("key_format");
        }
        self.set(p, Some(key))?;
        self.status()
    }
    pub fn require(&self, p: Provider) -> Result<Secret> {
        self.get(p)?.ok_or("key_missing")
    }
    pub fn export_all(&self) -> Result<HashMap<String, String>> {
        let mut out = HashMap::new();
        for p in Provider::ALL {
            if let Some(secret) = self.get(p)?
                && !secret.trim().is_empty()
            {
                out.insert(p.as_str().to_owned(), (*secret).clone());
            }
        }
        Ok(out)
    }
    pub fn import_all(&self, map: &HashMap<String, String>) -> Result<KeyStatus> {
        let mut parsed = Vec::new();
        for (name, value) in map {
            let Some(provider) = Provider::from_name(name) else {
                continue;
            };
            if !valid_key_format(value) {
                return Err("key_format");
            }
            parsed.push((provider, Zeroizing::new(value.clone())));
        }
        for (provider, secret) in parsed {
            self.set(provider, Some(secret))?;
        }
        self.status()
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
    google: String,
    openai: String,
    anthropic: String,
    groq: String,
}
impl Default for Api {
    fn default() -> Self {
        Self {
            deepgram: "https://api.deepgram.com/v1".into(),
            router: "https://openrouter.ai/api/v1".into(),
            google: "https://generativelanguage.googleapis.com/v1beta".into(),
            openai: "https://api.openai.com/v1".into(),
            anthropic: "https://api.anthropic.com/v1".into(),
            groq: "https://api.groq.com/openai/v1".into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct ChatMessage {
    pub role: &'static str,
    pub content: String,
}
impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: "system",
            content: content.into(),
        }
    }
    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user",
            content: content.into(),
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

fn sensitive_header(value: &str) -> Result<HeaderValue> {
    let mut header = HeaderValue::from_str(value).map_err(|_| "key_format")?;
    header.set_sensitive(true);
    Ok(header)
}

fn attach_auth(req: RequestBuilder, p: Provider, key: &str) -> Result<RequestBuilder> {
    match p {
        Deepgram => {
            let auth = Zeroizing::new(format!("Token {key}"));
            Ok(req.header(AUTHORIZATION, sensitive_header(&auth)?))
        }
        OpenRouter => {
            let auth = Zeroizing::new(format!("Bearer {key}"));
            Ok(req
                .header(AUTHORIZATION, sensitive_header(&auth)?)
                .header("HTTP-Referer", "https://github.com/iseriviolet/moose")
                .header("X-Title", "moose"))
        }
        OpenAI | Groq => {
            let auth = Zeroizing::new(format!("Bearer {key}"));
            Ok(req.header(AUTHORIZATION, sensitive_header(&auth)?))
        }
        Anthropic => Ok(req
            .header("x-api-key", sensitive_header(key)?)
            .header("anthropic-version", "2023-06-01")),
        Google => Ok(req.header("x-goog-api-key", sensitive_header(key)?)),
    }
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

async fn send_json(req: RequestBuilder, key: &str) -> Result<Value> {
    let mut res = req.send().await.map_err(|_| "network")?;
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

async fn send(req: RequestBuilder, p: Provider, key: &str) -> Result<Value> {
    let req = attach_auth(req, p, key)?;
    send_json(req, key).await
}

fn validate_model<'a>(provider: Provider, model: Option<&'a str>, fallback: &'a str) -> Result<&'a str> {
    let model = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback);
    if model.len() > 180 || !model.is_ascii() || model.chars().any(char::is_control) {
        return Err("provider_request");
    }
    if matches!(provider, Google) {
        let stripped = model.strip_prefix("models/").unwrap_or(model);
        if stripped.is_empty()
            || stripped.contains("..")
            || !stripped
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        {
            return Err("provider_request");
        }
        return Ok(stripped);
    }
    Ok(model)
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

fn parse_provider_reply(provider: Provider, v: &Value) -> Result<ChatReply> {
    match provider {
        OpenRouter | OpenAI | Groq => {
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
        Google => {
            let parts = v["candidates"][0]["content"]["parts"]
                .as_array()
                .ok_or("provider_reply")?;
            let mut content = String::new();
            let mut reasoning = String::new();
            for part in parts {
                let Some(text) = part["text"].as_str() else {
                    continue;
                };
                if part["thought"].as_bool() == Some(true) {
                    if reasoning.len() + text.len() < 100000 {
                        reasoning.push_str(text);
                    }
                } else if content.len() + text.len() < 100000 {
                    content.push_str(text);
                }
            }
            let content = content.trim().to_owned();
            if content.is_empty() {
                return Err("provider_reply");
            }
            let reasoning = (!reasoning.trim().is_empty()).then(|| reasoning.trim().to_owned());
            Ok(ChatReply {
                content,
                reasoning,
                cancelled: false,
            })
        }
        Anthropic => {
            let blocks = v["content"].as_array().ok_or("provider_reply")?;
            let mut content = String::new();
            let mut reasoning = String::new();
            for block in blocks {
                match block["type"].as_str() {
                    Some("text") => {
                        if let Some(t) = block["text"].as_str()
                            && content.len() + t.len() < 100000
                        {
                            content.push_str(t);
                        }
                    }
                    Some("thinking") => {
                        if let Some(t) = block["thinking"].as_str()
                            && reasoning.len() + t.len() < 100000
                        {
                            reasoning.push_str(t);
                        }
                    }
                    _ => {}
                }
            }
            let content = content.trim().to_owned();
            if content.is_empty() {
                return Err("provider_reply");
            }
            let reasoning = (!reasoning.trim().is_empty()).then(|| reasoning.trim().to_owned());
            Ok(ChatReply {
                content,
                reasoning,
                cancelled: false,
            })
        }
        Deepgram => Err("provider_request"),
    }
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
    provider: Provider,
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
    match provider {
        OpenRouter | OpenAI | Groq => {
            let choice = &v["choices"][0];
            let delta = if choice["delta"].is_object() {
                &choice["delta"]
            } else {
                &choice["message"]
            };
            if let Some(piece) = extract_delta_reasoning(delta)
                && reasoning_buf.len() + piece.len() < 100000
            {
                reasoning_buf.push_str(&piece);
                on_delta(StreamDelta::Reasoning(piece));
            }
            if let Some(piece) = delta["content"].as_str()
                && !piece.is_empty()
                && content_buf.len() + piece.len() < 100000
            {
                content_buf.push_str(piece);
                on_delta(StreamDelta::Content(piece.to_owned()));
            }
            Ok(false)
        }
        Google => {
            if let Some(parts) = v["candidates"][0]["content"]["parts"].as_array() {
                for part in parts {
                    let Some(piece) = part["text"].as_str() else {
                        continue;
                    };
                    if piece.is_empty() {
                        continue;
                    }
                    if part["thought"].as_bool() == Some(true) {
                        if reasoning_buf.len() + piece.len() < 100000 {
                            reasoning_buf.push_str(piece);
                            on_delta(StreamDelta::Reasoning(piece.to_owned()));
                        }
                    } else if content_buf.len() + piece.len() < 100000 {
                        content_buf.push_str(piece);
                        on_delta(StreamDelta::Content(piece.to_owned()));
                    }
                }
            }
            Ok(false)
        }
        Anthropic => {
            match v["type"].as_str() {
                Some("error") => return Err("provider_reply"),
                Some("message_stop") => return Ok(true),
                Some("content_block_delta") => {
                    let delta = &v["delta"];
                    match delta["type"].as_str() {
                        Some("text_delta") => {
                            if let Some(piece) = delta["text"].as_str()
                                && !piece.is_empty()
                                && content_buf.len() + piece.len() < 100000
                            {
                                content_buf.push_str(piece);
                                on_delta(StreamDelta::Content(piece.to_owned()));
                            }
                        }
                        Some("thinking_delta") => {
                            if let Some(piece) = delta["thinking"].as_str()
                                && !piece.is_empty()
                                && reasoning_buf.len() + piece.len() < 100000
                            {
                                reasoning_buf.push_str(piece);
                                on_delta(StreamDelta::Reasoning(piece.to_owned()));
                            }
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
            Ok(false)
        }
        Deepgram => Err("provider_request"),
    }
}

fn split_system_and_turns(messages: &[ChatMessage]) -> (String, Vec<(&'static str, &str)>) {
    let mut system_parts = Vec::new();
    let mut turns = Vec::new();
    for m in messages {
        if m.role == "system" {
            if !m.content.trim().is_empty() {
                system_parts.push(m.content.as_str());
            }
        } else {
            let role = if m.role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            turns.push((role, m.content.as_str()));
        }
    }
    (system_parts.join("\n\n"), turns)
}

fn build_chat_body(
    provider: Provider,
    model: &str,
    messages: &[ChatMessage],
    max_tokens: Option<u32>,
    stream: bool,
) -> Result<Value> {
    match provider {
        OpenRouter | OpenAI | Groq => {
            let msgs: Vec<Value> = messages
                .iter()
                .map(|m| json!({"role": m.role, "content": m.content}))
                .collect();
            let mut body = json!({
                "model": model,
                "messages": msgs,
            });
            if stream {
                body["stream"] = json!(true);
            }
            if let Some(limit) = max_tokens {
                if matches!(provider, OpenAI) {
                    body["max_completion_tokens"] = json!(limit);
                } else {
                    body["max_tokens"] = json!(limit);
                }
            }
            Ok(body)
        }
        Google => {
            let (sys, turns) = split_system_and_turns(messages);
            let contents: Vec<Value> = turns
                .into_iter()
                .map(|(role, text)| {
                    json!({
                        "role": if role == "assistant" { "model" } else { "user" },
                        "parts": [{"text": text}],
                    })
                })
                .collect();
            let mut body = json!({"contents": contents});
            if !sys.is_empty() {
                body["systemInstruction"] = json!({"parts": [{"text": sys}]});
            }
            if let Some(limit) = max_tokens {
                body["generationConfig"] = json!({"maxOutputTokens": limit});
            }
            Ok(body)
        }
        Anthropic => {
            let (sys, turns) = split_system_and_turns(messages);
            let msgs: Vec<Value> = turns
                .into_iter()
                .map(|(role, text)| json!({"role": role, "content": text}))
                .collect();
            let mut body = json!({
                "model": model,
                "max_tokens": max_tokens.unwrap_or(4096),
                "messages": msgs,
            });
            if !sys.is_empty() {
                body["system"] = json!(sys);
            }
            if stream {
                body["stream"] = json!(true);
            }
            Ok(body)
        }
        Deepgram => Err("provider_request"),
    }
}

fn validate_vision_image(image_base64: &str, mime_type: &str) -> Result<(String, &'static str)> {
    let mime = match mime_type.trim().to_ascii_lowercase().as_str() {
        "image/png" => "image/png",
        "image/jpeg" => "image/jpeg",
        "image/webp" => "image/webp",
        _ => return Err("provider_request"),
    };
    let cleaned: String = image_base64
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() || cleaned.len() > 11_200_000 {
        return Err("provider_request");
    }
    let decoded = B64.decode(&cleaned).map_err(|_| "provider_request")?;
    if decoded.is_empty() || decoded.len() > 8 * 1024 * 1024 {
        return Err("provider_request");
    }
    Ok((cleaned, mime))
}

impl Api {
    #[cfg(test)]
    pub fn local(addr: std::net::SocketAddr) -> Self {
        assert!(addr.ip().is_loopback());
        let url = format!("http://{addr}");
        Self {
            deepgram: url.clone(),
            router: url.clone(),
            google: url.clone(),
            openai: url.clone(),
            anthropic: url.clone(),
            groq: url,
        }
    }

    fn chat_url(&self, provider: Provider, model: &str, stream: bool) -> Result<String> {
        match provider {
            OpenRouter => Ok(format!("{}/chat/completions", self.router)),
            OpenAI => Ok(format!("{}/chat/completions", self.openai)),
            Groq => Ok(format!("{}/chat/completions", self.groq)),
            Anthropic => Ok(format!("{}/messages", self.anthropic)),
            Google => Ok(if stream {
                format!(
                    "{}/models/{model}:streamGenerateContent?alt=sse",
                    self.google
                )
            } else {
                format!("{}/models/{model}:generateContent", self.google)
            }),
            Deepgram => Err("provider_request"),
        }
    }

    pub async fn check(&self, p: Provider, key: &str) -> Result<()> {
        let result = match p {
            Google => {
                let req = client()?
                    .get(format!("{}/models", self.google))
                    .query(&[("key", key)])
                    .timeout(Duration::from_secs(20));
                send_json(req, key).await?
            }
            _ => {
                let url = match p {
                    Deepgram => format!("{}/projects", self.deepgram),
                    OpenRouter => format!("{}/auth/key", self.router),
                    OpenAI => format!("{}/models", self.openai),
                    Anthropic => format!("{}/models", self.anthropic),
                    Groq => format!("{}/models", self.groq),
                    Google => unreachable!(),
                };
                send(client()?.get(url).timeout(Duration::from_secs(20)), p, key).await?
            }
        };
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

    pub async fn chat_provider(
        &self,
        provider: Provider,
        key: &str,
        model: Option<&str>,
        messages: &[ChatMessage],
        max_tokens: Option<u32>,
    ) -> Result<ChatReply> {
        if matches!(provider, Deepgram) {
            return Err("provider_request");
        }
        let model = validate_model(provider, model, provider.default_model())?;
        let url = self.chat_url(provider, model, false)?;
        let body = build_chat_body(provider, model, messages, max_tokens, false)?;
        let req = client()?.post(url).json(&body);
        let v = send(req, provider, key).await?;
        parse_provider_reply(provider, &v)
    }

    pub async fn chat_stream_provider<F>(
        &self,
        provider: Provider,
        key: &str,
        model: Option<&str>,
        messages: &[ChatMessage],
        mut cancel: Option<&mut tokio::sync::watch::Receiver<bool>>,
        mut on_delta: F,
    ) -> Result<ChatReply>
    where
        F: FnMut(StreamDelta),
    {
        if matches!(provider, Deepgram) {
            return Err("provider_request");
        }
        let model = validate_model(provider, model, provider.default_model())?;
        if cancel.as_deref().is_some_and(|rx| *rx.borrow()) {
            return Ok(ChatReply {
                content: String::new(),
                reasoning: None,
                cancelled: true,
            });
        }
        let url = self.chat_url(provider, model, true)?;
        let body = build_chat_body(provider, model, messages, None, true)?;
        let req = attach_auth(
            client()?
                .post(url)
                .header("Accept", "text/event-stream, application/json")
                .json(&body),
            provider,
            key,
        )?;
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
            let reply = parse_provider_reply(provider, &v)?;
            if let Some(r) = &reply.reasoning {
                on_delta(StreamDelta::Reasoning(r.clone()));
            }
            on_delta(StreamDelta::Content(reply.content.clone()));
            return Ok(reply);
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
                    provider,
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
                provider,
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

    #[allow(clippy::too_many_arguments)]
    pub async fn chat_vision(
        &self,
        provider: Provider,
        key: &str,
        model: Option<&str>,
        system_prompt: &str,
        user_text: &str,
        image_base64: &str,
        mime_type: &str,
    ) -> Result<ChatReply> {
        if matches!(provider, Deepgram) {
            return Err("provider_request");
        }
        let model = validate_model(provider, model, provider.default_model())?;
        let (clean_b64, mime) = validate_vision_image(image_base64, mime_type)?;
        let url = self.chat_url(provider, model, false)?;
        let body = match provider {
            OpenRouter | OpenAI | Groq => {
                let data_uri = format!("data:{mime};base64,{clean_b64}");
                json!({
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": [
                            {"type": "text", "text": user_text},
                            {"type": "image_url", "image_url": {"url": data_uri}}
                        ]}
                    ]
                })
            }
            Google => {
                let mut obj = json!({
                    "contents": [{
                        "role": "user",
                        "parts": [
                            {"text": user_text},
                            {"inline_data": {"mime_type": mime, "data": clean_b64}}
                        ]
                    }]
                });
                if !system_prompt.trim().is_empty() {
                    obj["systemInstruction"] = json!({"parts": [{"text": system_prompt}]});
                }
                obj
            }
            Anthropic => {
                let mut obj = json!({
                    "model": model,
                    "max_tokens": 4096,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "image", "source": {"type": "base64", "media_type": mime, "data": clean_b64}},
                            {"type": "text", "text": user_text}
                        ]
                    }]
                });
                if !system_prompt.trim().is_empty() {
                    obj["system"] = json!(system_prompt);
                }
                obj
            }
            Deepgram => return Err("provider_request"),
        };
        let req = client()?.post(url).json(&body);
        let v = send(req, provider, key).await?;
        parse_provider_reply(provider, &v)
    }

    #[cfg(test)]
    pub async fn chat(
        &self,
        key: &str,
        model: Option<&str>,
        system: &str,
        body: Value,
    ) -> Result<String> {
        Ok(self.chat_with_reasoning(key, model, system, body).await?.content)
    }

    #[cfg(test)]
    pub async fn chat_with_reasoning(
        &self,
        key: &str,
        model: Option<&str>,
        system: &str,
        body: Value,
    ) -> Result<ChatReply> {
        let model = validate_model(OpenRouter, model, "openrouter/free")?;
        let msgs = [ChatMessage::system(system), ChatMessage::user(body.to_string())];
        self.chat_provider(OpenRouter, key, Some(model), &msgs, None)
            .await
    }

    #[cfg(test)]
    pub async fn chat_stream<F>(
        &self,
        key: &str,
        model: Option<&str>,
        system: &str,
        body: Value,
        cancel: Option<&mut tokio::sync::watch::Receiver<bool>>,
        on_delta: F,
    ) -> Result<ChatReply>
    where
        F: FnMut(StreamDelta),
    {
        let model = validate_model(OpenRouter, model, "openrouter/free")?;
        let msgs = [ChatMessage::system(system), ChatMessage::user(body.to_string())];
        self.chat_stream_provider(OpenRouter, key, Some(model), &msgs, cancel, on_delta)
            .await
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
    use crate::mock::{reply, reply_raw, run};

    #[test]
    fn isolated_status_clear_export_import_and_invalid_input() {
        let keys = Keys::default();
        assert!(matches!(keys.require(Deepgram), Err("key_missing")));
        assert!(matches!(
            keys.save(Deepgram, "bad token".into()),
            Err("key_format")
        ));
        let status = keys.save(Deepgram, "fixture-one".into()).unwrap();
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            json!({
                "deepgram": true,
                "openrouter": false,
                "google": false,
                "openai": false,
                "anthropic": false,
                "groq": false,
                "persistent": false
            })
        );
        keys.save(OpenRouter, "fixture-two".into()).unwrap();
        keys.save(Google, "fixture-google".into()).unwrap();
        keys.save(OpenAI, "fixture-openai".into()).unwrap();
        keys.save(Anthropic, "fixture-anthropic".into()).unwrap();
        keys.save(Groq, "fixture-groq".into()).unwrap();
        keys.set(Deepgram, None).unwrap();
        keys.set(Deepgram, None).unwrap();
        assert!(!keys.status().unwrap().deepgram);
        assert_eq!(keys.require(OpenRouter).unwrap().as_str(), "fixture-two");

        let exported = keys.export_all().unwrap();
        assert_eq!(exported.len(), 5);
        assert!(!exported.contains_key("deepgram"));
        assert_eq!(exported.get("google").map(String::as_str), Some("fixture-google"));

        let fresh = Keys::default();
        let imported_status = fresh.import_all(&exported).unwrap();
        assert!(!imported_status.deepgram);
        assert!(imported_status.openrouter);
        assert!(imported_status.google);
        assert!(imported_status.openai);
        assert!(imported_status.anthropic);
        assert!(imported_status.groq);
        assert_eq!(fresh.require(Anthropic).unwrap().as_str(), "fixture-anthropic");

        let mut bad = HashMap::new();
        bad.insert("openai".into(), "short".into());
        assert_eq!(fresh.import_all(&bad), Err("key_format"));
    }

    #[test]
    fn auth_paths_headers_error_mapping_and_redaction() {
        run(async {
            for (p, path, header_fragment) in [
                (Deepgram, "/projects", "authorization: token dummy-value"),
                (OpenRouter, "/auth/key", "authorization: bearer dummy-value"),
                (OpenAI, "/models", "authorization: bearer dummy-value"),
                (Groq, "/models", "authorization: bearer dummy-value"),
                (Anthropic, "/models", "x-api-key: dummy-value"),
            ] {
                let (client, request) = reply(200, json!({"data":{"valid":true}}));
                client.check(p, "dummy-value").await.unwrap();
                let (headers, body) = request.join().unwrap();
                assert!(headers.starts_with(&format!("GET {path} HTTP/")));
                assert!(headers.to_lowercase().contains(header_fragment));
                if matches!(p, Anthropic) {
                    assert!(headers.to_lowercase().contains("anthropic-version: 2023-06-01"));
                }
                assert!(body.is_empty());
            }

            // Google uses ?key=... query param on /models
            let (client, request) = reply(200, json!({"models":[]}));
            client.check(Google, "dummy-value").await.unwrap();
            let (headers, body) = request.join().unwrap();
            assert!(headers.starts_with("GET /models?key=dummy-value HTTP/"));
            assert!(body.is_empty());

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
    fn multi_provider_chat_stream_and_vision() {
        run(async {
            let msgs = [ChatMessage::system("Be concise."), ChatMessage::user("Hi")];

            // Google non-streaming
            let (client, req) = reply(
                200,
                json!({"candidates":[{"content":{"parts":[{"text":"Thinking...","thought":true},{"text":"Hello from Gemini"}]}}]}),
            );
            let out = client
                .chat_provider(Google, "goog-key", Some("gemini-2.5-flash"), &msgs, Some(256))
                .await
                .unwrap();
            let (h, b) = req.join().unwrap();
            assert!(h.starts_with("POST /models/gemini-2.5-flash:generateContent HTTP/"));
            assert!(h.to_lowercase().contains("x-goog-api-key: goog-key"));
            let sent: Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(sent["systemInstruction"]["parts"][0]["text"], "Be concise.");
            assert_eq!(sent["generationConfig"]["maxOutputTokens"], 256);
            assert_eq!(out.content, "Hello from Gemini");
            assert_eq!(out.reasoning.as_deref(), Some("Thinking..."));

            // Google SSE streaming
            let google_sse = vec![
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Step 1\",\"thought\":true}]}}]}\n\n".into(),
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Ans \"}]}}]}\n\n".into(),
                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]}}]}\n\n".into(),
            ];
            let (client, req) = reply_raw(200, "text/event-stream", google_sse);
            let mut g_events = Vec::new();
            let out = client
                .chat_stream_provider(Google, "goog-key", None, &msgs, None, |d| match d {
                    StreamDelta::Reasoning(r) => g_events.push(("r", r)),
                    StreamDelta::Content(c) => g_events.push(("c", c)),
                })
                .await
                .unwrap();
            let (h, _) = req.join().unwrap();
            assert!(h.starts_with("POST /models/gemini-2.5-flash:streamGenerateContent?alt=sse HTTP/"));
            assert_eq!(out.content, "Ans ok");
            assert_eq!(out.reasoning.as_deref(), Some("Step 1"));
            assert_eq!(g_events.len(), 3);

            // Anthropic non-streaming
            let (client, req) = reply(
                200,
                json!({"content":[{"type":"thinking","thinking":"Plan"},{"type":"text","text":"Hello Claude"}]}),
            );
            let out = client
                .chat_provider(Anthropic, "ant-key", None, &msgs, Some(512))
                .await
                .unwrap();
            let (h, b) = req.join().unwrap();
            assert!(h.starts_with("POST /messages HTTP/"));
            assert!(h.to_lowercase().contains("x-api-key: ant-key"));
            assert!(h.to_lowercase().contains("anthropic-version: 2023-06-01"));
            let sent: Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(sent["max_tokens"], 512);
            assert_eq!(sent["system"], "Be concise.");
            assert_eq!(out.content, "Hello Claude");
            assert_eq!(out.reasoning.as_deref(), Some("Plan"));

            // Anthropic SSE streaming
            let ant_sse = vec![
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Think\"}}\n\n".into(),
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hi \"}}\n\n".into(),
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"there\"}}\n\n".into(),
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".into(),
            ];
            let (client, req) = reply_raw(200, "text/event-stream", ant_sse);
            let mut a_events = Vec::new();
            let out = client
                .chat_stream_provider(Anthropic, "ant-key", None, &msgs, None, |d| match d {
                    StreamDelta::Reasoning(r) => a_events.push(("r", r)),
                    StreamDelta::Content(c) => a_events.push(("c", c)),
                })
                .await
                .unwrap();
            req.join().unwrap();
            assert_eq!(out.content, "Hi there");
            assert_eq!(out.reasoning.as_deref(), Some("Think"));
            assert_eq!(a_events.len(), 3);

            // Vision across OpenRouter, Google, and Anthropic + validation
            let tiny_png = B64.encode([137u8, 80, 78, 71, 13, 10, 26, 10]);
            let (client, req) = reply(200, json!({"choices":[{"message":{"content":"Saw graph"}}]}));
            let out = client
                .chat_vision(OpenRouter, "or-key", None, "sys", "describe", &tiny_png, "image/png")
                .await
                .unwrap();
            let (_, b) = req.join().unwrap();
            let sent: Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(
                sent["messages"][1]["content"][1]["image_url"]["url"],
                format!("data:image/png;base64,{tiny_png}")
            );
            assert_eq!(out.content, "Saw graph");

            let (client, req) = reply(
                200,
                json!({"candidates":[{"content":{"parts":[{"text":"Gemini saw it"}]}}]}),
            );
            let out = client
                .chat_vision(Google, "g-key", None, "sys", "describe", &tiny_png, "image/webp")
                .await
                .unwrap();
            let (_, b) = req.join().unwrap();
            let sent: Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(sent["contents"][0]["parts"][1]["inline_data"]["mime_type"], "image/webp");
            assert_eq!(out.content, "Gemini saw it");

            let (client, req) = reply(200, json!({"content":[{"type":"text","text":"Claude saw it"}]}));
            let out = client
                .chat_vision(Anthropic, "a-key", None, "sys", "describe", &tiny_png, "image/jpeg")
                .await
                .unwrap();
            let (_, b) = req.join().unwrap();
            let sent: Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(sent["messages"][0]["content"][0]["source"]["media_type"], "image/jpeg");
            assert_eq!(out.content, "Claude saw it");

            // Invalid mime type or oversized image rejected
            assert_eq!(
                Api::default()
                    .chat_vision(OpenRouter, "k", None, "s", "u", &tiny_png, "image/gif")
                    .await
                    .err(),
                Some("provider_request")
            );
            let oversized = B64.encode(vec![0u8; 8 * 1024 * 1024 + 1]);
            assert_eq!(
                Api::default()
                    .chat_vision(OpenRouter, "k", None, "s", "u", &oversized, "image/png")
                    .await
                    .err(),
                Some("provider_request")
            );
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
            let (client, req) = reply_raw(200, "text/event-stream", sse_chunks);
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
            let (client, req) = reply_raw(200, "text/event-stream", slow_chunks);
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
