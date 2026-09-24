use std::path::PathBuf;

/// Write a user settings backup (JSON assembled by the frontend) to a path
/// chosen through the native save dialog. Only allows writing inside the
/// user's conventional folders, mirroring the path allow-list used by
/// `export_theme_file` / `read_text_file`.
#[tauri::command]
pub fn export_settings_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    content: String,
    target_path: String,
) -> Result<String, String> {
    // Kept in the signature to mirror the other export commands; the write
    // itself only needs the caller-supplied content and target path.
    let _ = (&app, &state);

    if !within_allowed_dir(&target_path) {
        return Err(crate::error::AudioError::ConfigError(
            "Export path must be inside your Downloads, Music, Documents, Desktop, or home folder"
                .to_string(),
        )
        .to_string());
    }

    std::fs::write(&target_path, content.as_bytes())
        .map_err(|e| format!("Failed to write settings file: {}", e))?;

    Ok(target_path)
}

/// Returns true when `path` resolves to a location inside one of the
/// user-writable directories the app is allowed to export to.
fn within_allowed_dir(path: &str) -> bool {
    let path = PathBuf::from(path);
    // The file may not exist yet — canonicalize its parent directory instead,
    // and compare that against the canonicalized allow-list.
    let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) else {
        return false;
    };
    let Ok(canon_parent) = std::fs::canonicalize(parent) else {
        return false;
    };

    [dirs::download_dir(), dirs::audio_dir(), dirs::home_dir(), dirs::document_dir(), dirs::desktop_dir()]
        .into_iter()
        .flatten()
        .filter_map(|dir| std::fs::canonicalize(&dir).ok())
        .any(|dir| canon_parent.starts_with(&dir))
}