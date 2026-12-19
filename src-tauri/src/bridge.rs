use crate::{
    providers::{KeyStatus, Keys, Provider},
    storage::{Library, Result, study},
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use reqwest::{Client, StatusCode, Url, header::LOCATION, redirect::Policy};
use ring::{
    aead, hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{Read, Write},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use zeroize::Zeroizing;

const MAX: usize = 2 * 1024 * 1024;
const MAX_PLAIN: usize = 16 * 1024 * 1024;
const AUTH: &str = "auth";
const BAD: &str = "pairing";
const DECRYPT: &str = "decrypt";

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut data = [0; N];
    SystemRandom::new().fill(&mut data).map_err(|_| "vault")?;
    Ok(data)
}
fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        write!(&mut out, "{b:02x}").expect("write to string");
    }
    out
}
fn lower_hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn endpoint(s: &str) -> bool {
    s.strip_prefix("https://script.google.com/macros/s/")
        .and_then(|s| s.strip_suffix("/exec"))
        .is_some_and(|id| {
            (20..=256).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
}
fn content_url(s: &str) -> Result<Url> {
    let url = Url::parse(s).map_err(|_| "deploy")?;
    if url.scheme() != "https"
        || url.host_str() != Some("script.googleusercontent.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !url.path().starts_with("/macros/")
        || url.fragment().is_some()
    {
        return Err("deploy");
    }
    Ok(url)
}

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tutor_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tutor_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_language: Option<String>,
}

fn clean_setting(v: Option<String>) -> Option<String> {
    v.and_then(|s| {
        let t = s.trim();
        if t.is_empty() || t.len() > 180 || t.chars().any(char::is_control) {
            None
        } else {
            Some(t.to_owned())
        }
    })
}

fn sanitize_settings(s: BackupSettings) -> Option<BackupSettings> {
    let out = BackupSettings {
        tutor_provider: clean_setting(s.tutor_provider),
        tutor_model: clean_setting(s.tutor_model),
        transcription_provider: clean_setting(s.transcription_provider),
        transcription_language: clean_setting(s.transcription_language),
    };
    if out.tutor_provider.is_none()
        && out.tutor_model.is_none()
        && out.transcription_provider.is_none()
        && out.transcription_language.is_none()
    {
        None
    } else {
        Some(out)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VaultPayload {
    pub keys: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<BackupSettings>,
}

#[derive(Clone)]
struct Connection {
    url: Zeroizing<String>,
    pairing: Zeroizing<String>,
}

impl Connection {
    fn new(url: String, pairing: String) -> Result<Self> {
        let this = Self {
            url: Zeroizing::new(url),
            pairing: Zeroizing::new(pairing),
        };
        if !endpoint(&this.url) || !lower_hex(&this.pairing, 64) {
            return Err(BAD);
        }
        Ok(this)
    }
    // Two domain-separated HMAC outputs from a random 256-bit pairing code.
    // Only the signing key is entered into Apps Script. Keep backups private
    // even from a script editor who can read the script's signing property.
    fn derive(&self, purpose: &[u8]) -> hmac::Tag {
        hmac::sign(
            &hmac::Key::new(hmac::HMAC_SHA256, self.pairing.as_bytes()),
            purpose,
        )
    }
    fn signing(&self) -> String {
        hex(self.derive(b"moose.v1.signing").as_ref())
    }
    fn mac_key(&self) -> hmac::Key {
        let signing = Zeroizing::new(self.signing());
        hmac::Key::new(hmac::HMAC_SHA256, signing.as_bytes())
    }
    fn encryption(&self) -> Result<aead::LessSafeKey> {
        let key = self.derive(b"moose.v1.backup");
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, key.as_ref()).map_err(|_| DECRYPT)?;
        Ok(aead::LessSafeKey::new(key))
    }
    fn seal(&self, id: &str, data: &Value) -> Result<String> {
        let raw = Zeroizing::new(serde_json::to_vec(data).map_err(|_| "invalid")?);
        if raw.len() > MAX_PLAIN {
            return Err("large");
        }
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&raw).map_err(|_| "invalid")?;
        let compressed = Zeroizing::new(encoder.finish().map_err(|_| "invalid")?);
        // Use gzip whenever it shrinks the payload; gzip magic (1f 8b) never collides with JSON ('{').
        let mut bytes = if compressed.len() < raw.len() {
            compressed
        } else {
            raw
        };
        if bytes.len() > MAX {
            return Err("large");
        }
        let nonce = random::<12>()?;
        self.encryption()?
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(id.as_bytes()),
                &mut *bytes,
            )
            .map_err(|_| DECRYPT)?;
        Ok(B64.encode([&nonce[..], &bytes].concat()))
    }
    fn open(&self, id: &str, blob: &str) -> Result<(Value, Option<VaultPayload>)> {
        let mut bytes = Zeroizing::new(B64.decode(blob).map_err(|_| DECRYPT)?);
        if !(28..=MAX + 28).contains(&bytes.len()) {
            return Err(DECRYPT);
        }
        let nonce = aead::Nonce::try_assume_unique_for_key(&bytes[..12]).map_err(|_| DECRYPT)?;
        let plain = self
            .encryption()?
            .open_in_place(nonce, aead::Aad::from(id.as_bytes()), &mut bytes[12..])
            .map_err(|_| DECRYPT)?;
        let parsed: Value = if plain.starts_with(&[0x1f, 0x8b]) {
            let mut inflated = Zeroizing::new(Vec::new());
            GzDecoder::new(&*plain)
                .take((MAX_PLAIN + 1) as u64)
                .read_to_end(&mut inflated)
                .map_err(|_| "invalid")?;
            if inflated.len() > MAX_PLAIN {
                return Err("invalid");
            }
            serde_json::from_slice(&inflated).map_err(|_| "invalid")?
        } else {
            serde_json::from_slice(plain).map_err(|_| "invalid")?
        };
        if parsed.get("v").and_then(Value::as_u64) == Some(2) {
            let study_val = study(parsed.get("study").ok_or("invalid")?)?;
            let vault_payload = match parsed.get("vault") {
                Some(v) if v.is_object() => {
                    let mut vp: VaultPayload =
                        serde_json::from_value(v.clone()).map_err(|_| "invalid")?;
                    vp.settings = vp.settings.and_then(sanitize_settings);
                    Some(vp)
                }
                Some(Value::Null) | None => None,
                _ => return Err("invalid"),
            };
            Ok((study_val, vault_payload))
        } else {
            Ok((study(&parsed)?, None))
        }
    }
    fn request(&self, rid: &str, ts: u64, op: &str, id: &str, blob: &str) -> Envelope {
        let body = json!({"v":1,"op":op,"ts":ts,"rid":rid,"id":id,"blob":blob}).to_string();
        let mac = B64.encode(
            hmac::sign(
                &self.mac_key(),
                format!("moose.v1.request\n{body}").as_bytes(),
            )
            .as_ref(),
        );
        Envelope { body, mac }
    }
    fn verify<T: DeserializeOwned>(&self, rid: &str, raw: &[u8]) -> Result<T> {
        let env: Envelope = serde_json::from_slice(raw).map_err(|_| AUTH)?;
        let tag = B64.decode(env.mac).map_err(|_| AUTH)?;
        hmac::verify(
            &self.mac_key(),
            format!("moose.v1.reply\n{}", env.body).as_bytes(),
            &tag,
        )
        .map_err(|_| AUTH)?;
        let reply: Reply = serde_json::from_str(&env.body).map_err(|_| AUTH)?;
        if reply.rid != rid || reply.v != 1 {
            return Err(AUTH);
        }
        if let Some(code) = reply.error {
            return Err(match code.as_str() {
                "auth" => AUTH,
                "busy" => "busy",
                "folder" => "folder",
                "missing" => "missing",
                "budget" => "budget",
                "changed" => "changed",
                _ => "drive",
            });
        }
        serde_json::from_value(reply.data).map_err(|_| "drive")
    }
    async fn send<T: DeserializeOwned>(&self, op: &str, id: &str, blob: &str) -> Result<T> {
        let rid = hex(&random::<16>()?);
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| AUTH)?
            .as_millis() as u64;
        let message = self.request(&rid, ts, op, id, blob);
        let client = Client::builder()
            .https_only(true)
            .redirect(Policy::none())
            .referer(false)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| "network")?;
        let mut response = client
            .post(self.url.as_str())
            .json(&message)
            .send()
            .await
            .map_err(|_| "network")?;
        // ContentService returns a one-time HTTPS redirect. A GET is the only
        // follow-up allowed. Never forward the POST, even to another Google app.
        if matches!(response.status(), StatusCode::FOUND | StatusCode::SEE_OTHER) {
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("deploy")?;
            response = client
                .get(content_url(location)?)
                .send()
                .await
                .map_err(|_| "network")?;
        }
        if !response.status().is_success() {
            return Err("deploy");
        }
        let mut raw = Vec::new();
        let limit = if op == "get" { 2_800_000 } else { 64 * 1024 };
        while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
            if raw.len() + chunk.len() > limit {
                return Err("large");
            }
            raw.extend_from_slice(&chunk);
        }
        if raw.first() != Some(&b'{') {
            return Err("deploy");
        }
        self.verify(&rid, &raw)
    }
}

fn map_clear_error(res: Result<Cleared>) -> Result<Cleared> {
    match res {
        Ok(v) => Ok(v),
        Err("auth") => Err("script_update"),
        Err(e) => Err(e),
    }
}

fn apply_vault_payload(keys: &Keys, payload: Option<VaultPayload>) -> Result<AppliedVault> {
    let Some(vp) = payload else {
        return Ok(AppliedVault {
            keys: keys.status()?,
            settings: None,
            imported_keys: 0,
        });
    };
    let imported_keys = vp
        .keys
        .keys()
        .filter(|name| Provider::from_name(name).is_some())
        .count();
    let status = if vp.keys.is_empty() {
        keys.status()?
    } else {
        keys.import_all(&vp.keys)?
    };
    Ok(AppliedVault {
        keys: status,
        settings: vp.settings,
        imported_keys,
    })
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    body: String,
    mac: String,
}
#[derive(Deserialize)]
struct Reply {
    v: u8,
    rid: String,
    data: Value,
    error: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Version {
    id: String,
    created: String,
    bytes: u64,
}
#[derive(Serialize, Deserialize)]
pub struct Inventory {
    versions: Vec<Version>,
    bytes: u64,
    count: u64,
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Cleared {
    pub cleared: u64,
    pub bytes: u64,
}
#[derive(Deserialize)]
struct Download {
    id: String,
    blob: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedBackup {
    pub study: Value,
    pub has_vault: bool,
    pub key_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<BackupSettings>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedVault {
    pub keys: KeyStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<BackupSettings>,
    pub imported_keys: usize,
}
#[derive(Serialize)]
pub struct Device {
    paired: bool,
    persistent: bool,
}
#[derive(Serialize)]
pub struct Pair {
    pairing: String,
    signing: String,
}

#[cfg_attr(
    any(
        windows,
        not(any(target_os = "android", target_os = "linux")),
        test
    ),
    derive(Default)
)]
pub struct Vault {
    #[cfg(all(any(target_os = "android", target_os = "linux"), not(test)))]
    file: crate::vault::FileVault,
    #[cfg(all(
        not(windows),
        any(not(any(target_os = "android", target_os = "linux")), test)
    ))]
    session: std::sync::Mutex<Option<Connection>>,
}
#[cfg(windows)]
impl Vault {
    pub fn open(_dir: &std::path::Path) -> Result<Self> {
        Ok(Self::default())
    }
    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new("io.github.iseriviolet.moose", "drive-bridge-v1").map_err(|_| "vault")
    }
    fn read(&self) -> Result<Option<Connection>> {
        let value = match self.entry()?.get_password() {
            Ok(s) => Zeroizing::new(s),
            Err(keyring::Error::NoEntry) => return Ok(None),
            Err(_) => return Err("vault"),
        };
        let (url, code) = value.split_once('\n').ok_or("vault")?;
        Ok(Some(Connection::new(url.into(), code.into())?))
    }
    fn store(&self, c: Option<Connection>) -> Result<()> {
        let entry = self.entry()?;
        if let Some(c) = c {
            let value = Zeroizing::new(format!("{}\n{}", c.url.as_str(), c.pairing.as_str()));
            entry.set_password(&value).map_err(|_| "vault")
        } else {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err("vault"),
            }
        }
    }
}
#[cfg(all(any(target_os = "android", target_os = "linux"), not(test)))]
impl Vault {
    pub fn open(dir: &std::path::Path) -> Result<Self> {
        Ok(Self {
            file: crate::vault::FileVault::open(dir)?,
        })
    }
    fn read(&self) -> Result<Option<Connection>> {
        let Some(value) = self.file.get("drive-bridge-v1")? else {
            return Ok(None);
        };
        let (url, code) = value.split_once('\n').ok_or("vault")?;
        Ok(Some(Connection::new(url.into(), code.into())?))
    }
    fn store(&self, c: Option<Connection>) -> Result<()> {
        if let Some(c) = c {
            let value = Zeroizing::new(format!("{}\n{}", c.url.as_str(), c.pairing.as_str()));
            self.file.set("drive-bridge-v1", Some(&value))
        } else {
            self.file.set("drive-bridge-v1", None)
        }
    }
}
#[cfg(all(
    not(windows),
    any(not(any(target_os = "android", target_os = "linux")), test)
))]
impl Vault {
    pub fn open(_dir: &std::path::Path) -> Result<Self> {
        Ok(Self::default())
    }
    // No plaintext fallback on systems without an integrated vault.
    fn read(&self) -> Result<Option<Connection>> {
        Ok(self.session.lock().map_err(|_| "vault")?.clone())
    }
    fn store(&self, c: Option<Connection>) -> Result<()> {
        *self.session.lock().map_err(|_| "vault")? = c;
        Ok(())
    }
}
impl Vault {
    fn connected(&self) -> Result<Connection> {
        self.read()?.ok_or(BAD)
    }
}

async fn resolve_backup_id(c: &Connection, id: Option<String>) -> Result<String> {
    match id {
        Some(s) => {
            if !lower_hex(&s, 32) {
                return Err("missing");
            }
            Ok(s)
        }
        None => {
            let inv: Inventory = c.send("list", "", "").await?;
            inv.versions
                .into_iter()
                .next()
                .map(|v| v.id)
                .ok_or("missing")
        }
    }
}

#[tauri::command]
pub fn bridge_status(vault: State<'_, Vault>) -> Result<Device> {
    Ok(Device {
        paired: vault.read()?.is_some(),
        persistent: cfg!(windows)
            || cfg!(all(any(target_os = "android", target_os = "linux"), not(test))),
    })
}
#[tauri::command]
pub fn bridge_generate() -> Result<Pair> {
    let secret = Zeroizing::new(random::<32>()?);
    let pairing = hex(secret.as_ref());
    let key = hmac::Key::new(hmac::HMAC_SHA256, pairing.as_bytes());
    let signing = hex(hmac::sign(&key, b"moose.v1.signing").as_ref());
    Ok(Pair { pairing, signing })
}
#[tauri::command]
pub async fn bridge_pair(
    vault: State<'_, Vault>,
    url: String,
    pairing: String,
) -> Result<Inventory> {
    let c = Connection::new(url, pairing)?;
    let inventory = c.send("list", "", "").await?;
    vault.store(Some(c))?;
    Ok(inventory)
}
#[tauri::command]
pub fn bridge_disconnect(vault: State<'_, Vault>) -> Result<()> {
    vault.store(None)
}
#[tauri::command]
pub async fn bridge_list(vault: State<'_, Vault>) -> Result<Inventory> {
    vault.connected()?.send("list", "", "").await
}
#[tauri::command]
pub async fn bridge_clear(vault: State<'_, Vault>) -> Result<Cleared> {
    let c = vault.connected()?;
    map_clear_error(c.send("clear", "", "").await)
}
#[tauri::command]
pub async fn bridge_upload(
    vault: State<'_, Vault>,
    db: State<'_, Library>,
    keys: State<'_, Keys>,
    expected: i64,
    settings: Option<BackupSettings>,
) -> Result<Version> {
    let c = vault.connected()?;
    let id = hex(&random::<16>()?);
    let study_val = db.snapshot(expected)?;
    let exported_keys = keys.export_all()?;
    let clean_settings = settings.and_then(sanitize_settings);
    let envelope = json!({
        "v": 2,
        "study": study_val,
        "vault": {
            "keys": exported_keys,
            "settings": clean_settings,
        }
    });
    let blob = c.seal(&id, &envelope)?;
    let version: Version = c.send("put", &id, &blob).await?;
    if version.id != id || version.bytes != blob.len() as u64 {
        return Err("drive");
    }
    Ok(version)
}
#[tauri::command]
pub async fn bridge_download(
    vault: State<'_, Vault>,
    id: Option<String>,
) -> Result<DownloadedBackup> {
    let c = vault.connected()?;
    let target_id = resolve_backup_id(&c, id).await?;
    let file: Download = c.send("get", &target_id, "").await?;
    if file.id != target_id {
        return Err(AUTH);
    }
    let (study_val, vault_payload) = c.open(&target_id, &file.blob)?;
    let (has_vault, key_count, settings) = match vault_payload {
        Some(vp) => {
            let kc = vp
                .keys
                .keys()
                .filter(|name| Provider::from_name(name).is_some())
                .count();
            let has = kc > 0 || vp.settings.is_some();
            (has, kc, vp.settings)
        }
        None => (false, 0, None),
    };
    Ok(DownloadedBackup {
        study: study_val,
        has_vault,
        key_count,
        settings,
    })
}
#[tauri::command]
pub async fn bridge_apply_vault(
    vault: State<'_, Vault>,
    keys: State<'_, Keys>,
    id: Option<String>,
) -> Result<AppliedVault> {
    let c = vault.connected()?;
    let target_id = resolve_backup_id(&c, id).await?;
    let file: Download = c.send("get", &target_id, "").await?;
    if file.id != target_id {
        return Err(AUTH);
    }
    let (_, vault_payload) = c.open(&target_id, &file.blob)?;
    apply_vault_payload(&keys, vault_payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    const URL: &str = "https://script.google.com/macros/s/fixture_1234567890_only/exec";
    fn data() -> Value {
        json!({"subjects":[{"name":"biologia · célula"}],"slots":[],"lectures":[],
            "markers":[],"messages":[],"threads":[],"samples":{}})
    }
    #[test]
    fn addresses_are_strict() {
        assert!(endpoint(URL));
        for url in [
            URL.replace("https:", "http:"),
            URL.replace("google.com", "google.com.example"),
            URL.replace("/exec", "/dev"),
            URL.replace("script.", "name@script."),
            format!("{URL}?q=other"),
            URL.replace("fixture", "../fixture"),
        ] {
            assert!(!endpoint(&url));
        }
        assert!(content_url("https://script.googleusercontent.com/macros/echo?one=two").is_ok());
        for url in [
            "https://accounts.google.com/",
            "http://script.googleusercontent.com/macros/x",
            "https://script.googleusercontent.com@other.example/macros/echo",
            "https://script.googleusercontent.com:8443/macros/echo",
        ] {
            assert!(content_url(url).is_err());
        }
    }
    #[test]
    fn wrong_pairing_modified_ciphertext_wrong_id_and_oversize_are_rejected() {
        let c = Connection::new(URL.into(), bridge_generate().unwrap().pairing).unwrap();
        let other = Connection::new(URL.into(), bridge_generate().unwrap().pairing).unwrap();
        let blob = c.seal("id", &data()).unwrap();
        assert_ne!(blob, c.seal("id", &data()).unwrap());
        assert!(other.open("id", &blob).is_err());
        assert!(c.open("other", &blob).is_err());
        let mut bytes = B64.decode(blob).unwrap();
        bytes[15] ^= 1;
        assert!(c.open("id", &B64.encode(bytes)).is_err());
        assert_eq!(c.seal("id", &json!("a".repeat(MAX_PLAIN + 1))), Err("large"));
        // Deterministic high-entropy ASCII cannot gzip below the 2 MiB wire limit.
        let mut state = 0x1234_5678_9abc_def0u64;
        let alpha = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let incompressible: String = (0..MAX * 2)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                alpha[(state as usize) & 63] as char
            })
            .collect();
        assert_eq!(c.seal("id", &json!(incompressible)), Err("large"));
    }
    #[test]
    fn v2_vault_envelope_roundtrips_and_applies_keys_without_leaking_secrets() {
        let c = Connection::new(URL.into(), bridge_generate().unwrap().pairing).unwrap();
        let mut key_map: HashMap<String, String> = HashMap::new();
        key_map.insert("openrouter".into(), "sk-or-secret-123456".into());
        key_map.insert("google".into(), "AIza-secret-987654".into());
        let settings = BackupSettings {
            tutor_provider: Some("google".into()),
            tutor_model: Some("gemini-2.5-flash".into()),
            transcription_provider: Some("deepgram".into()),
            transcription_language: Some("pt-BR".into()),
        };
        let v2 = json!({
            "v": 2,
            "study": data(),
            "vault": {
                "keys": key_map,
                "settings": settings,
            }
        });
        let blob = c.seal("v2-id", &v2).unwrap();
        let (opened_study, opened_vault) = c.open("v2-id", &blob).unwrap();
        assert_eq!(opened_study, data());
        let vp = opened_vault.expect("v2 backup should contain vault");
        assert_eq!(vp.keys.len(), 2);
        assert_eq!(vp.settings.as_ref(), Some(&settings));

        // Applying vault writes keys directly into Keys and never returns plaintext.
        let target_keys = Keys::default();
        let applied = apply_vault_payload(&target_keys, Some(vp)).unwrap();
        assert_eq!(applied.imported_keys, 2);
        assert!(applied.keys.openrouter);
        assert!(applied.keys.google);
        assert!(!applied.keys.openai);
        let serialized = serde_json::to_string(&applied).unwrap();
        assert!(!serialized.contains("sk-or-secret"));
        assert!(!serialized.contains("AIza-secret"));
        assert_eq!(
            target_keys.require(Provider::OpenRouter).unwrap().as_str(),
            "sk-or-secret-123456"
        );
        assert_eq!(
            target_keys.require(Provider::Google).unwrap().as_str(),
            "AIza-secret-987654"
        );

        // Old script rejecting clear with "auth" maps cleanly to "script_update".
        assert_eq!(map_clear_error(Err("auth")), Err("script_update"));
        assert_eq!(map_clear_error(Err("network")), Err("network"));
    }
    #[test]
    fn compressed_backups_expand_capacity_restore_legacy_and_reject_zip_bombs() {
        let pair = bridge_generate().unwrap();
        let c = Connection::new(URL.into(), pair.pairing).unwrap();
        let key = c.encryption().unwrap();

        // 1. Legacy uncompressed v1 backup still opens cleanly with vault == None.
        let mut legacy_bytes = serde_json::to_vec(&data()).unwrap();
        let nonce = random::<12>().unwrap();
        key.seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(b"legacy-id".as_slice()),
            &mut legacy_bytes,
        )
        .unwrap();
        let legacy_blob = B64.encode([&nonce[..], &legacy_bytes].concat());
        let (legacy_study, legacy_vault) = c.open("legacy-id", &legacy_blob).unwrap();
        assert_eq!(legacy_study, data());
        assert!(legacy_vault.is_none());

        // 2. >2.5 MiB realistic transcript payload compresses below 2 MiB and round-trips through Apps Script.
        let mut big = data();
        big["lectures"] = json!([{"id":"lec1","title":"Cálculo II"}]);
        let segs: Vec<Value> = (0..18000)
            .map(|i| {
                json!({
                    "id": format!("s{i}"),
                    "lectureId": "lec1",
                    "startSec": i as f64 * 1.5,
                    "endSec": i as f64 * 1.5 + 1.4,
                    "text": format!("Segmento {i}: a derivada da função composta usa a regra da cadeia no ponto crítico.")
                })
            })
            .collect();
        big["transcripts"] = json!({"lec1": segs});
        assert!(serde_json::to_vec(&big).unwrap().len() > MAX + 500_000);
        let id = hex(&random::<16>().unwrap());
        let blob = c.seal(&id, &big).unwrap();
        assert!(blob.len() <= 2_796_240);

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let rids: [String; 2] = std::array::from_fn(|_| hex(&random::<16>().unwrap()));
        let req = json!({"key":pair.signing,"requests":[
            c.request(&rids[0], ts, "put", &id, &blob),
            c.request(&rids[1], ts, "get", &id, "")
        ]});
        let mut task = Command::new("node")
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../tests/apps-script.mjs"
            ))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        task.stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&req).unwrap())
            .unwrap();
        let output = task.wait_with_output().unwrap();
        assert!(output.status.success());
        let replies: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
        let downloaded: Download = c
            .verify(&rids[1], &serde_json::to_vec(&replies[1]).unwrap())
            .unwrap();
        assert_eq!(c.open(&downloaded.id, &downloaded.blob).unwrap().0, big);

        // 3. Zip-bomb (>16 MiB inflated) is rejected.
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&vec![b' '; MAX_PLAIN + 4096]).unwrap();
        let mut bomb = encoder.finish().unwrap();
        assert!(bomb.len() < MAX);
        let bomb_nonce = random::<12>().unwrap();
        c.encryption()
            .unwrap()
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(bomb_nonce),
                aead::Aad::from(b"bomb-id".as_slice()),
                &mut bomb,
            )
            .unwrap();
        let bomb_blob = B64.encode([&bomb_nonce[..], &bomb].concat());
        assert_eq!(c.open("bomb-id", &bomb_blob).err(), Some("invalid"));
    }
    #[test]
    fn native_to_real_script_and_back_using_fake_drive() {
        let pair = bridge_generate().unwrap();
        let c = Connection::new(URL.into(), pair.pairing).unwrap();
        assert_eq!(c.signing(), pair.signing);
        let id = hex(&random::<16>().unwrap());
        let old = c.seal(&id, &data()).unwrap();
        assert_eq!(c.open(&id, &old).unwrap().0, data());
        let mut real = data();
        real["lectures"] = json!([{"id":"lecture","sourceKind":"youtube","sourceUrl":"https://www.youtube.com/watch?v=abcdEF12_-3","transcriptSource":"youtube_captions","language":"en"}]);
        real["transcripts"] = json!({"lecture":[{"lectureId":"lecture","text":"Aula"}]});
        let blob = c.seal(&id, &real).unwrap();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let rids: [String; 5] = std::array::from_fn(|_| hex(&random::<16>().unwrap()));
        let req = json!({"key":pair.signing,"requests":[
            c.request(&rids[0],ts,"put",&id,&blob),
            c.request(&rids[1],ts,"list","",""),
            c.request(&rids[2],ts,"get",&id,""),
            c.request(&rids[3],ts,"clear","",""),
            c.request(&rids[4],ts,"list","","")
        ]});
        let mut task = Command::new("node")
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../tests/apps-script.mjs"
            ))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        task.stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&req).unwrap())
            .unwrap();
        let output = task.wait_with_output().unwrap();
        assert!(output.status.success());
        let replies: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
        let raw = |i: usize| serde_json::to_vec(&replies[i]).unwrap();
        assert_eq!(c.verify::<Version>(&rids[0], &raw(0)).unwrap().id, id);
        assert_eq!(c.verify::<Inventory>(&rids[1], &raw(1)).unwrap().count, 1);
        let downloaded: Download = c.verify(&rids[2], &raw(2)).unwrap();
        assert_eq!(c.open(&downloaded.id, &downloaded.blob).unwrap().0, real);
        let cleared: Cleared = c.verify(&rids[3], &raw(3)).unwrap();
        assert_eq!(cleared.cleared, 1);
        assert_eq!(cleared.bytes, blob.len() as u64);
        assert_eq!(c.verify::<Inventory>(&rids[4], &raw(4)).unwrap().count, 0);
        assert!(c.verify::<Download>(&rids[1], &raw(2)).is_err());
        let mut tampered = replies[2].clone();
        tampered["body"] = json!("{}");
        assert!(
            c.verify::<Value>(&rids[2], &serde_json::to_vec(&tampered).unwrap())
                .is_err()
        );
    }
}
