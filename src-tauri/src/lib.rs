mod audio;
mod bridge;
#[cfg(test)]
mod mock;
mod providers;
mod storage;
mod tutor;
#[cfg(any(target_os = "android", target_os = "linux", test))]
mod vault;
use tauri::Manager;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    platform: &'static str,
    capture: bool,
    import_tools: bool,
}

#[tauri::command]
fn app_capabilities() -> Capabilities {
    Capabilities {
        platform: if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "android") {
            "android"
        } else if cfg!(target_os = "linux") {
            "linux"
        } else {
            "other"
        },
        capture: cfg!(any(windows, target_os = "android", target_os = "linux")),
        import_tools: !cfg!(target_os = "android"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let folder = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&folder)?;
            let vault_dir = folder.join(".vault");
            app.manage(bridge::Vault::open(&vault_dir).map_err(std::io::Error::other)?);
            app.manage(providers::Keys::open(&vault_dir).map_err(std::io::Error::other)?);
            app.manage(tutor::TutorCancel::default());
            app.manage(
                audio::Recorder::open(folder.join("audio-v1")).map_err(std::io::Error::other)?,
            );
            app.manage(
                storage::Library::open(&folder.join("library.sqlite3"))
                    .map_err(std::io::Error::other)?,
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_capabilities,
            providers::provider_key_status,
            providers::provider_key_store,
            providers::provider_key_clear,
            providers::provider_key_test,
            audio::media::media_tools_status,
            audio::media::youtube_probe,
            audio::media::youtube_import,
            audio::media::file_import,
            audio::recording_start,
            audio::recording_pause,
            audio::recording_resume,
            audio::recording_finish,
            audio::recording_discard,
            audio::recording_status,
            audio::recording_list,
            audio::audio_delete,
            audio::audio_chunk,
            audio::video_chunk,
            audio::transcribe_read,
            audio::transcribe_retry,
            tutor::tutor_ask,
            tutor::tutor_cancel,
            tutor::lecture_brief,
            tutor::schedule_parse_photo,
            tutor::whiteboard_to_visual,
            storage::library_read,
            storage::library_write,
            storage::library_previous,
            bridge::bridge_status,
            bridge::bridge_generate,
            bridge::bridge_pair,
            bridge::bridge_disconnect,
            bridge::bridge_list,
            bridge::bridge_clear,
            bridge::bridge_upload,
            bridge::bridge_download,
            bridge::bridge_apply_vault
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
