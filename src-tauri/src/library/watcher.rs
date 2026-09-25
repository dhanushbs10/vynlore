use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::library::db::{LibraryDb, StashedTrackState};
use crate::library::metadata;

const DEBOUNCE: Duration = Duration::from_millis(800);
const POLL_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Clone, serde::Serialize)]
pub struct WatcherEvent {
    pub title: String,
    pub artist: String,
    pub count: usize,
    #[serde(default)]
    pub total: Option<usize>,
    /// "scan" for scanner lifecycle/progress, "library" for watcher file
    /// add/remove batches. The frontend routes on this instead of sniffing
    /// titles (a track literally named "Scanner" used to hijack scan UI).
    #[serde(default)]
    pub kind: Option<String>,
}

type WatcherEntry = (RecommendedWatcher, Arc<AtomicBool>);

fn watcher_slot() -> &'static Mutex<HashMap<String, WatcherEntry>> {
    static SLOT: OnceLock<Mutex<HashMap<String, WatcherEntry>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(HashMap::new()))
}

fn watched_folders_slot() -> &'static Mutex<Vec<PathBuf>> {
    static FOLDERS: OnceLock<Mutex<Vec<PathBuf>>> = OnceLock::new();
    FOLDERS.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn folder_key(path: &Path) -> String {
    let value = path.to_string_lossy();
    let value = value.strip_prefix(r"\\?\").unwrap_or(value.as_ref());
    value
        .trim_end_matches(&['/', '\\'][..])
        .replace('/', "\\")
        .to_lowercase()
}

fn path_in_folder(path: &Path, folder: &Path) -> bool {
    let path = folder_key(path);
    let folder = folder_key(folder);
    if folder.is_empty() {
        return false;
    }
    path == folder
        || path.starts_with(&format!("{}\\", folder))
        || path.starts_with(&format!("{}/", folder))
}

fn folder_for_event_path(path: &Path, folders: &[PathBuf]) -> Option<PathBuf> {
    let mut best: Option<PathBuf> = None;
    let mut best_len = 0usize;
    for folder in folders {
        if path_in_folder(path, folder) {
            let len = folder_key(folder).len();
            if best.is_none() || len > best_len {
                best = Some(folder.clone());
                best_len = len;
            }
        }
    }
    best
}


fn stop_watcher_entry(entry: WatcherEntry) {
    entry.1.store(true, Ordering::SeqCst);
}

pub fn stop_watcher(folder_path: &Path) {
    let key = folder_key(folder_path);
    let entry = watcher_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&key);
    if let Some(entry) = entry {
        stop_watcher_entry(entry);
    }
}

fn start_watcher_for_folder(
    app: tauri::AppHandle,
    db: Arc<Mutex<LibraryDb>>,
    folder_path: &Path,
    cover_dir: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let key = folder_key(folder_path);
    {
        let slot = watcher_slot().lock().unwrap_or_else(|e| e.into_inner());
        if slot.contains_key(&key) {
            return Ok(());
        }
    }

    let pending: Arc<Mutex<HashMap<PathBuf, Instant>>> = Arc::new(Mutex::new(HashMap::new()));
    let removals: Arc<Mutex<HashMap<PathBuf, Instant>>> = Arc::new(Mutex::new(HashMap::new()));
    let root = folder_path.to_path_buf();
    let cover_dir_owned = cover_dir.to_path_buf();

    let cb_pending = pending.clone();
    let cb_removals = removals.clone();
    let cb_root = root.clone();
    let mut watcher: RecommendedWatcher = RecommendedWatcher::new(
        move |res: Result<notify::Event, notify::Error>| {
            let Ok(event) = res else {
                return;
            };
            if !matches!(
                event.kind,
                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
            ) {
                return;
            }
            let watched = watched_folders_slot()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let is_removal = matches!(event.kind, EventKind::Remove(_));
            let now = Instant::now();
            let mut map = cb_pending.lock().unwrap_or_else(|e| e.into_inner());
            for path in event.paths {
                let supported = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map_or(false, |e| metadata::is_supported_extension(e));
                if !supported {
                    continue;
                }
                let owner = folder_for_event_path(&path, &watched);
                if owner
                    .as_ref()
                    .map(|owner| folder_key(owner) != folder_key(&cb_root))
                    .unwrap_or(true)
                {
                    continue;
                }
                if is_removal {
                    map.remove(&path);
                    cb_removals
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(path, now);
                } else if path.is_file() {
                    cb_removals
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&path);
                    map.insert(path, now);
                }
            }
        },
        Config::default(),
    )?;

    watcher.watch(folder_path, RecursiveMode::Recursive)?;
    println!("Watching folder: {:?}", folder_path);

    let worker_stop = Arc::new(AtomicBool::new(false));
    {
        let mut slot = watcher_slot().lock().unwrap_or_else(|e| e.into_inner());
        if slot.contains_key(&key) {
            stop_watcher_entry((watcher, worker_stop.clone()));
            return Ok(());
        }
        slot.insert(key, (watcher, worker_stop.clone()));
    }

    let app_for_worker = app;
    // Recently deleted rows, kept briefly so a file that vanishes and comes
    // straight back (tag editor atomic save, temp-file replace) regains its
    // likes, play counts, loudness analysis and waveform instead of starting
    // over as a brand-new row.
    let mut stash: HashMap<PathBuf, (Instant, StashedTrackState)> = HashMap::new();
    let worker_result = std::thread::Builder::new()
        .name("vynlore-watch".into())
        .spawn(move || {
            loop {
                if worker_stop.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(POLL_INTERVAL);
                stash.retain(|_, (seen, _)| seen.elapsed() < Duration::from_secs(120));

                let due: Vec<PathBuf> = {
                    let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
                    let cutoff = Instant::now() - DEBOUNCE;
                    let expired: Vec<PathBuf> = map
                        .iter()
                        .filter(|(_, seen)| **seen < cutoff)
                        .map(|(path, _)| path.clone())
                        .collect();
                    for path in &expired {
                        map.remove(path);
                    }
                    expired
                };

                let due_removed: Vec<PathBuf> = {
                    let mut map = removals.lock().unwrap_or_else(|e| e.into_inner());
                    let cutoff = Instant::now() - DEBOUNCE;
                    let expired: Vec<PathBuf> = map
                        .iter()
                        .filter(|(_, seen)| **seen < cutoff)
                        .map(|(path, _)| path.clone())
                        .collect();
                    for path in &expired {
                        map.remove(path);
                    }
                    expired
                };

                if due.is_empty() && due_removed.is_empty() {
                    continue;
                }

                let watched = watched_folders_slot()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let root_key = folder_key(&root);
                if !watched
                    .iter()
                    .any(|folder| folder_key(folder) == root_key)
                {
                    continue;
                }

                let mut added: Vec<(String, String)> = Vec::new();
                let mut removed_count = 0usize;
                if let Ok(db) = db.lock() {
                    for path in due_removed {
                        if !root.is_dir() || !path_in_folder(&path, &root) {
                            continue;
                        }
                        let owner = folder_for_event_path(&path, &watched);
                        if owner
                            .as_ref()
                            .map(|folder| folder_key(folder) != root_key)
                            .unwrap_or(true)
                        {
                            continue;
                        }
                        let key = path.to_string_lossy().to_string();
                        if let Some(associated) = db.watched_folder_of(&key) {
                            if folder_key(Path::new(&associated)) != root_key {
                                continue;
                            }
                        }
                        if let Some(state) = db.stash_track_state(&key) {
                            stash.insert(path.clone(), (Instant::now(), state));
                        }
                        match db.remove_track_by_path(&key) {
                            Ok(n) => removed_count += n,
                            Err(e) => eprintln!("DB remove failed for {:?}: {}", path, e),
                        }
                    }
                    for path in due {
                        if !root.is_dir() || !path_in_folder(&path, &root) {
                            continue;
                        }
                        let owner = folder_for_event_path(&path, &watched);
                        if owner
                            .as_ref()
                            .map(|folder| folder_key(folder) != root_key)
                            .unwrap_or(true)
                        {
                            continue;
                        }
                        match metadata::read_metadata(&path, &cover_dir_owned) {
                            Ok(mut meta) => {
                                if meta.genre.is_empty() {
                                    meta.genre =
                                        metadata::infer_genre_from_path(&path, &root).to_string();
                                }
                                // New files get the same loudness analysis as scanned
                                // ones so ReplayGain stays consistent within a session
                                // (the scanner skips re-analysis only when a gain is
                                // already stored).
                                let key = path.to_string_lossy().to_string();
                                let existing_gain = db.get_replaygain(&key).unwrap_or((None, None, None));
                                let (gain, peak) = match existing_gain.0 {
                                    Some(gain) => (Some(gain), existing_gain.2),
                                    None => match crate::audio::replaygain::analyze(&path) {
                                        Ok(result) => (Some(result.track_gain_db), Some(result.track_peak)),
                                        Err(e) => {
                                            eprintln!("Warning: loudness analysis failed for {:?}: {}", path, e);
                                            (None, None)
                                        }
                                    },
                                };
                                let folder_str = root.to_string_lossy().to_string();
                                let (mtime, size) = metadata::file_signature(&path);
                                if let Err(e) = db.conn.execute(
                                    crate::library::db::UPSERT_TRACK_SQL,
                                    rusqlite::params![
                                        key,
                                        meta.title,
                                        meta.artist,
                                        meta.album,
                                        meta.genre,
                                        meta.sample_rate,
                                        meta.bit_depth,
                                        meta.channels,
                                        meta.duration_secs,
                                        meta.track_number,
                                        meta.disc_number,
                                        folder_str,
                                        meta.cover_path,
                                        meta.lyrics,
                                        meta.format,
                                        gain,
                                        peak,
                                        meta.bitrate as i64,
                                        mtime,
                                        size,
                                    ],
                                ) {
                                    eprintln!("DB update failed for {:?}: {}", path, e);
                                } else {
                                    added.push((meta.title, meta.artist));
                                    // File came back after a brief delete (editor
                                    // save): restore likes/counts/analysis/waveform.
                                    if let Some((seen, state)) = stash.remove(&path) {
                                        if seen.elapsed() < Duration::from_secs(120) {
                                            let _ = db.restore_track_state(&key, &state);
                                        }
                                    }
                                }
                            }
                            Err(e) => eprintln!("Warning: failed to read added file {:?}: {}", path, e),
                        }
                    }
                }

                if !added.is_empty() {
                    // A newcomer can shift its album's mean gain — refresh.
                    if let Ok(dbg) = db.lock() {
                        let _ = dbg.recompute_album_gains();
                    }
                    let count = added.len();
                    let titles: Vec<String> = added.into_iter().map(|(title, _)| title).collect();
                    let _ = app_for_worker.emit(
                        "watcher-event",
                        WatcherEvent {
                            title: titles.join(", "),
                            artist: root.to_string_lossy().to_string(),
                            count,
                            total: None,
                            kind: Some("library".to_string()),
                        },
                    );
                }

                if removed_count > 0 {
                    // Frontend treats "removed" specially: refresh, no toast.
                    let _ = app_for_worker.emit(
                        "watcher-event",
                        WatcherEvent {
                            title: "removed".to_string(),
                            artist: root.to_string_lossy().to_string(),
                            count: removed_count,
                            total: None,
                            kind: Some("library".to_string()),
                        },
                    );
                }
            }
        });

    if let Err(e) = worker_result {
        let mut slot = watcher_slot().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_watcher, stop)) = slot.remove(&key) {
            stop_watcher_entry((_watcher, stop));
        }
        return Err(e.into());
    }

    Ok(())
}

pub fn start_watcher(
    app: tauri::AppHandle,
    db: Arc<Mutex<LibraryDb>>,
    folder_path: &Path,
    cover_dir: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let folder = folder_path.to_path_buf();
    {
        let mut watched = watched_folders_slot()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !watched.iter().any(|candidate| folder_key(candidate) == folder_key(&folder)) {
            watched.push(folder.clone());
        }
    }
    start_watcher_for_folder(app, db, &folder, cover_dir)
}

pub fn reconcile_watchers(
    app: tauri::AppHandle,
    db: Arc<Mutex<LibraryDb>>,
    cover_dir: &Path,
    folders: &[String],
) -> Result<(), String> {
    let mut desired: Vec<PathBuf> = Vec::new();
    for folder in folders {
        if folder.trim().is_empty() {
            continue;
        }
        let path = PathBuf::from(folder);
        if !desired
            .iter()
            .any(|candidate| folder_key(candidate) == folder_key(&path))
        {
            desired.push(path);
        }
    }

    {
        let mut watched = watched_folders_slot()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *watched = desired.clone();
    }

    let desired_keys: Vec<String> = desired.iter().map(|folder| folder_key(folder)).collect();
    let stale_keys: Vec<String> = {
        let slot = watcher_slot().lock().unwrap_or_else(|e| e.into_inner());
        slot.keys()
            .filter(|key| !desired_keys.iter().any(|desired_key| desired_key == *key))
            .cloned()
            .collect()
    };
    {
        let mut slot = watcher_slot().lock().unwrap_or_else(|e| e.into_inner());
        for key in stale_keys {
            if let Some(entry) = slot.remove(&key) {
                stop_watcher_entry(entry);
            }
        }
    }

    for folder in desired {
        if !folder.is_dir() {
            eprintln!("Skipping watcher for unavailable folder: {:?}", folder);
            continue;
        }
        if let Err(e) = start_watcher_for_folder(app.clone(), db.clone(), &folder, cover_dir) {
            eprintln!("Failed to start watcher for {:?}: {}", folder, e);
        }
    }

    Ok(())
}
