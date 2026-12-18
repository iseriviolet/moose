use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use serde_json::Value;
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::State;

pub type Result<T> = std::result::Result<T, &'static str>;
const IO: &str = "storage";
const MAX_LOCAL: usize = 16 * 1024 * 1024;
const STUDY: [&str; 7] = [
    "subjects", "slots", "lectures", "markers", "threads", "messages", "samples",
];

pub struct Library(Mutex<Connection>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    revision: i64,
    body: Option<String>,
    can_undo: bool,
}

impl Library {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path).map_err(|_| IO)?;
        db.busy_timeout(Duration::from_secs(3)).map_err(|_| IO)?;
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(|_| IO)?;
        if version > 1 {
            return Err("newer_database");
        }
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
          PRAGMA synchronous=FULL;
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS library (
             id INTEGER PRIMARY KEY CHECK (id=1),
             revision INTEGER NOT NULL CHECK (revision>0),
             body TEXT NOT NULL CHECK (json_valid(body)),
             previous TEXT CHECK (previous IS NULL OR json_valid(previous))
          );
          PRAGMA user_version=1;
          COMMIT;",
        )
        .map_err(|_| IO)?;
        Ok(Self(Mutex::new(db)))
    }

    fn read(&self) -> Result<Saved> {
        let db = self.0.lock().map_err(|_| IO)?;
        let saved = db
            .query_row(
                "SELECT revision,body,previous IS NOT NULL FROM library WHERE id=1",
                [],
                |row| {
                    Ok(Saved {
                        revision: row.get(0)?,
                        body: row.get(1)?,
                        can_undo: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(|_| IO)?;
        Ok(saved.unwrap_or(Saved {
            revision: 0,
            body: None,
            can_undo: false,
        }))
    }

    fn write(&self, expected: i64, body: &str, restore: bool) -> Result<i64> {
        if body.len() > MAX_LOCAL {
            return Err("large_local");
        }
        let value: Value = serde_json::from_str(body).map_err(|_| "invalid")?;
        study(&value)?;
        if !value["settings"].is_object() {
            return Err("invalid");
        }
        let mut db = self.0.lock().map_err(|_| IO)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| IO)?;
        // A second open window cannot silently replace newer edits. Only an explicit
        // restore or undo rotates the local recovery copy, in this same transaction.
        let n = if expected == 0 && !restore {
            tx.execute(
                "INSERT OR IGNORE INTO library(id,revision,body) VALUES(1,1,?1)",
                [body],
            )
        } else {
            tx.execute(
                "UPDATE library SET revision=revision+1, body=?1,
                       previous=CASE WHEN ?2 THEN body ELSE previous END
                       WHERE id=1 AND revision=?3",
                params![body, restore, expected],
            )
        }
        .map_err(|_| IO)?;
        if n != 1 {
            return Err("conflict");
        }
        tx.commit().map_err(|_| IO)?;
        Ok(expected + 1)
    }

    pub fn snapshot(&self, expected: i64) -> Result<Value> {
        let saved = self.read()?;
        if expected != saved.revision {
            return Err("conflict");
        }
        let v = serde_json::from_str(&saved.body.ok_or("empty")?).map_err(|_| IO)?;
        study(&v)
    }

    fn previous(&self) -> Result<Value> {
        let db = self.0.lock().map_err(|_| IO)?;
        let json: String = db
            .query_row("SELECT previous FROM library WHERE id=1", [], |r| r.get(0))
            .map_err(|_| "empty")?;
        study(&serde_json::from_str(&json).map_err(|_| IO)?)
    }
}

// Credentials are accepted only by dedicated native commands. Reject accidental
// form state even if it is nested inside settings, a lecture or an undo copy.
fn private_fields(v: &Value) -> bool {
    match v {
        Value::Array(values) => values.iter().any(private_fields),
        Value::Object(map) => map.iter().any(|(k, v)| {
            let k = k.to_ascii_lowercase().replace(['-', '_'], "");
            k.ends_with("apikey")
                || matches!(
                    k.as_str(),
                    "deepgramkey"
                        | "openrouterkey"
                        | "providerkeys"
                        | "apikeys"
                        | "authorization"
                        | "accesstoken"
                        | "pairingcode"
                        | "signingkey"
                        | "password"
                        | "audio"
                        | "audiobytes"
                        | "audiobase64"
                        | "videobytes"
                        | "videobase64"
                        | "videopath"
                        | "localpath"
                        | "filepath"
                )
                || (matches!(k.as_str(), "key" | "openrouter" | "deepgram") && v.is_string())
                || private_fields(v)
        }),
        _ => false,
    }
}
// Only study records can cross the device boundary. Device preferences,
// provider flags, the recording in progress and vault data are excluded.
pub fn study(v: &Value) -> Result<Value> {
    if private_fields(v) {
        return Err("private_field");
    }
    let mut archive = serde_json::Map::new();
    for name in STUDY {
        if name == "samples" && v.get(name).is_none() {
            archive.insert(name.into(), serde_json::json!({}));
            continue;
        }
        if !(if name == "samples" {
            v[name].is_object()
        } else {
            v[name].is_array()
        }) {
            return Err("invalid");
        }
        archive.insert(name.into(), v[name].clone());
    }
    // Retain the original seven-field envelope for older databases and backups.
    if let Some(t) = v.get("transcripts") {
        if !t
            .as_object()
            .is_some_and(|map| map.values().all(Value::is_array))
        {
            return Err("invalid");
        }
        archive.insert("transcripts".into(), t.clone());
    }
    Ok(Value::Object(archive))
}

#[tauri::command]
pub fn library_read(db: State<'_, Library>) -> Result<Saved> {
    db.read()
}

#[tauri::command]
pub fn library_write(
    db: State<'_, Library>,
    expected: i64,
    body: String,
    restore: bool,
) -> Result<i64> {
    db.write(expected, &body, restore)
}

#[tauri::command]
pub fn library_previous(db: State<'_, Library>) -> Result<Value> {
    db.previous()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn data(name: &str) -> String {
        json!({"settings":{"theme":"dark","private":"local-only"},"session":{"private":true},
        "sync":{"secret":"local-only"},"subjects":[{"name":name}],"slots":[],"lectures":[],
        "threads":[],"samples":{},"messages":[],"markers":[]})
        .to_string()
    }
    #[test]
    fn reopen_and_conflict() {
        let dir = std::env::temp_dir().join(format!(
            "moose-db-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("test.sqlite");
        {
            let db = Library::open(&path).unwrap();
            assert!(db.read().unwrap().body.is_none());
            assert_eq!(db.write(0, &data("cálculo"), false), Ok(1));
        }
        {
            let db = Library::open(&path).unwrap();
            let window = Library::open(&path).unwrap();
            assert_eq!(db.read().unwrap().body, Some(data("cálculo")));
            assert_eq!(window.write(0, &data("stale"), false), Err("conflict"));
            assert_eq!(db.write(1, &data("new"), true), Ok(2));
            assert_eq!(window.write(1, &data("stale"), false), Err("conflict"));
            assert_eq!(db.write(2, &data("edit"), false), Ok(3));
            assert_eq!(db.previous().unwrap()["subjects"][0]["name"], "cálculo");
            assert_eq!(window.snapshot(2), Err("conflict"));
            assert_eq!(window.snapshot(3).unwrap()["subjects"][0]["name"], "edit");
        }
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn invalid_edit_never_replaces_good_data_or_leaks_preferences() {
        let db = Library::open(Path::new(":memory:")).unwrap();
        db.write(0, &data("ok"), false).unwrap();
        assert_eq!(db.write(1, "{}", true), Err("invalid"));
        assert_eq!(db.write(1, "not json", false), Err("invalid"));
        assert!(!db.read().unwrap().can_undo);
        let body = db.snapshot(1).unwrap();
        assert_eq!(body.as_object().unwrap().len(), 7);
        assert!(!body.to_string().contains("local-only"));
        assert!(body.get("session").is_none());
    }
    #[test]
    fn legacy_rows_transcripts_and_private_fields() {
        let db = Library::open(Path::new(":memory:")).unwrap();
        let mut v: Value = serde_json::from_str(&data("first")).unwrap();
        db.write(0, &v.to_string(), false).unwrap();
        v["transcripts"] = json!({"one":[{"lectureId":"one","text":"olá"}]});
        v["lectures"] = json!([{"id":"one","mediaKind":"video"}]);
        db.write(1, &v.to_string(), true).unwrap();
        assert_eq!(db.snapshot(2).unwrap()["lectures"][0]["mediaKind"], "video");
        assert_eq!(db.snapshot(2).unwrap()["transcripts"], v["transcripts"]);
        assert!(db.previous().unwrap().get("transcripts").is_none());
        for k in [
            "apiKey",
            "deepgramKey",
            "openrouter_api_key",
            "authorization",
            "audioBase64",
            "videoBase64",
            "videoPath",
            "filePath",
            "key",
        ] {
            for path in ["/settings", "/subjects/0"] {
                let mut bad = v.clone();
                bad.pointer_mut(path).unwrap()[k] = json!("never-persist");
                assert_eq!(db.write(2, &bad.to_string(), false), Err("private_field"));
                assert_eq!(study(&bad), Err("private_field"));
            }
        }
        assert!(!db.read().unwrap().body.unwrap().contains("never-persist"));
        assert!(
            !db.snapshot(2)
                .unwrap()
                .to_string()
                .contains("never-persist")
        );
    }
}
