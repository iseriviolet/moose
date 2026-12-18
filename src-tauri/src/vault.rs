use crate::storage::Result;
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use zeroize::Zeroizing;

pub struct FileVault {
    dir: PathBuf,
    lock: Mutex<()>,
}

fn lock_dir(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| "vault")?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn write_atomic_private(dir: &Path, target: &Path, bytes: &[u8]) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "vault")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| "vault")?;
    }
    tmp.write_all(bytes).map_err(|_| "vault")?;
    tmp.as_file().sync_all().map_err(|_| "vault")?;
    tmp.persist(target).map_err(|_| "vault")?;
    Ok(())
}

impl FileVault {
    pub fn open(dir: &Path) -> Result<Self> {
        fs::create_dir_all(dir).map_err(|_| "vault")?;
        lock_dir(dir)?;
        Ok(Self {
            dir: dir.to_path_buf(),
            lock: Mutex::new(()),
        })
    }

    fn entry_path(&self, name: &str) -> PathBuf {
        let mut hex = String::with_capacity(name.len() * 2 + 3);
        for b in name.as_bytes() {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{b:02x}");
        }
        hex.push_str(".v1");
        self.dir.join(hex)
    }

    fn master_key(&self) -> Result<aead::LessSafeKey> {
        let path = self.dir.join("key.v1");
        let raw = if path.exists() {
            let bytes = Zeroizing::new(fs::read(&path).map_err(|_| "vault")?);
            if bytes.len() != 32 {
                return Err("vault");
            }
            bytes
        } else {
            let mut key = Zeroizing::new(vec![0u8; 32]);
            SystemRandom::new().fill(&mut key).map_err(|_| "vault")?;
            write_atomic_private(&self.dir, &path, &key)?;
            key
        };
        let unbound =
            aead::UnboundKey::new(&aead::AES_256_GCM, &raw).map_err(|_| "vault")?;
        Ok(aead::LessSafeKey::new(unbound))
    }

    pub fn get(&self, name: &str) -> Result<Option<Zeroizing<String>>> {
        let _guard = self.lock.lock().map_err(|_| "vault")?;
        let path = self.entry_path(name);
        let mut data = match fs::read(&path) {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("vault"),
        };
        if !(28..=8192).contains(&data.len()) {
            return Err("vault");
        }
        let key = self.master_key()?;
        let nonce = aead::Nonce::try_assume_unique_for_key(&data[..12]).map_err(|_| "vault")?;
        let plain = key
            .open_in_place(nonce, aead::Aad::from(name.as_bytes()), &mut data[12..])
            .map_err(|_| "vault")?;
        let s = std::str::from_utf8(plain).map_err(|_| "vault")?.to_owned();
        Ok(Some(Zeroizing::new(s)))
    }

    pub fn set(&self, name: &str, value: Option<&str>) -> Result<()> {
        let _guard = self.lock.lock().map_err(|_| "vault")?;
        let path = self.entry_path(name);
        let Some(val) = value else {
            return match fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err("vault"),
            };
        };
        if val.len() > 8000 {
            return Err("vault");
        }
        let key = self.master_key()?;
        let mut nonce_bytes = [0u8; 12];
        SystemRandom::new()
            .fill(&mut nonce_bytes)
            .map_err(|_| "vault")?;
        let mut payload = Zeroizing::new(val.as_bytes().to_vec());
        let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);
        key.seal_in_place_append_tag(nonce, aead::Aad::from(name.as_bytes()), &mut *payload)
            .map_err(|_| "vault")?;
        let mut buf = Zeroizing::new(Vec::with_capacity(12 + payload.len()));
        buf.extend_from_slice(&nonce_bytes);
        buf.extend_from_slice(&payload);
        write_atomic_private(&self.dir, &path, &buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_stores_reopens_isolates_and_detects_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let vault = FileVault::open(dir.path()).unwrap();

        assert_eq!(vault.get("openrouter-v1").unwrap().as_deref().map(String::as_str), None);

        vault.set("openrouter-v1", Some("sk-or-secret-1")).unwrap();
        vault.set("deepgram-v1", Some("dg-secret-2")).unwrap();
        vault
            .set(
                "drive-bridge-v1",
                Some("https://script.google.com/macros/s/test_1234567890_abcdef/exec\n0123"),
            )
            .unwrap();

        assert_eq!(
            vault.get("openrouter-v1").unwrap().as_deref().map(String::as_str),
            Some("sk-or-secret-1")
        );
        assert_eq!(
            vault.get("deepgram-v1").unwrap().as_deref().map(String::as_str),
            Some("dg-secret-2")
        );

        // Reopen from disk — secrets persist across instances.
        let reopened = FileVault::open(dir.path()).unwrap();
        assert_eq!(
            reopened.get("openrouter-v1").unwrap().as_deref().map(String::as_str),
            Some("sk-or-secret-1")
        );

        // Overwrite & delete.
        reopened.set("openrouter-v1", Some("sk-or-updated")).unwrap();
        assert_eq!(
            reopened.get("openrouter-v1").unwrap().as_deref().map(String::as_str),
            Some("sk-or-updated")
        );
        reopened.set("deepgram-v1", None).unwrap();
        assert_eq!(
            reopened.get("deepgram-v1").unwrap().as_deref().map(String::as_str),
            None
        );

        // Tampering with ciphertext fails closed with "vault".
        let entry = reopened.entry_path("openrouter-v1");
        let mut raw = fs::read(&entry).unwrap();
        raw[16] ^= 0xff;
        fs::write(&entry, raw).unwrap();
        assert_eq!(
            reopened.get("openrouter-v1").map(|v| v.map(|s| (*s).clone())),
            Err("vault")
        );
    }
}
