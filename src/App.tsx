import { useEffect, useRef, useState, useCallback } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { motion, AnimatePresence } from "framer-motion";
import { PlayerProvider, usePlayer } from "./context/PlayerContext";
import { Sidebar } from "./components/Sidebar";
import { QueuePanel } from "./components/QueuePanel";
import { EqPanel } from "./components/EqPanel";
import { TracksView } from "./components/views/TracksView";
import { AlbumsView } from "./components/views/AlbumsView";
import { ArtistsView } from "./components/views/ArtistsView";
import { FullscreenNowPlaying } from "./components/views/FullscreenNowPlaying";
import { AlbumDetailView } from "./components/views/AlbumDetailView";
import { ArtistDetailView } from "./components/views/ArtistDetailView";
import { GenresView } from "./components/views/GenresView";
import { GenreDetailView } from "./components/views/GenreDetailView";
import { PlaylistsView } from "./components/views/PlaylistsView";
import { PlaylistDetailView } from "./components/views/PlaylistDetailView";
import { HomeView } from "./components/views/HomeView";
import PlayerBar from "./components/PlayerBar";
import { SearchPalette } from "./components/SearchPalette";
import { SettingsModal } from "./components/SettingsModal";
import { EditTagsModal } from "./components/EditTagsModal";
import { Toast } from "./components/Toast";
import type { Track, ToastMessage, AudioDevice } from "./types";

export type { Track };

export type View = "now" | "browse" | "albums" | "artists" | "playlists" | "playlist-detail" | "genres" | "genre-detail" | "album-detail" | "artist-detail";

type WatcherPayload = { title: string; artist: string; count: number; total?: number | null; kind?: string | null };

function folderPathKey(path: string): string {
  let key = path.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\");
  if (key.startsWith("\\\\?\\")) key = key.slice(4);
  return key.toLowerCase();
}

function scanKeyForFolder(path: string): string {
  return folderPathKey(path) || path;
}

function isTrackInFolder(filePath: string, folder: string): boolean {
  const fileKey = folderPathKey(filePath);
  const folderKey = folderPathKey(folder);
  return fileKey === folderKey || fileKey.startsWith(`${folderKey}\\`) || fileKey.startsWith(`${folderKey}/`);
}

function AppInner() {
  const [currentView, setCurrentView] = useState<View>("now");
  const [selectedAlbum, setSelectedAlbum] = useState<string | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<string | null>(null);
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [selectedPlaylist, setSelectedPlaylist] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [showFullNow, setShowFullNow] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showEq, setShowEq] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [tauriReady, setTauriReady] = useState(isTauri());
  const [watchedFolders, setWatchedFolders] = useState<string[]>([]);
  const [scanProgress, setScanProgress] = useState<{ scanned: number; total: number | null } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [editTrack, setEditTrack] = useState<Track | null>(null);
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>([]);
  const [topPlayed, setTopPlayed] = useState<Track[]>([]);
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const {
    currentTrackIndex,
    currentTrack,
    libraryTracks,
    displayedTracks,
    setLibraryTracks,
    setQueueToLibrary,
    patchTrack,
    playTrack,
    togglePlayPause,
    seekTime,
    playNext,
    playPrev,
    currentTime,
    stop,
    selectedDevice,
    setSelectedDevice,
  } = usePlayer();

  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowSearch((v) => !v);
        return;
      }
      if (typing) return;

      // A focused button already toggles on Space via click activation —
      // handling it here too would fire the action twice (net no-op).
      // closest() covers focus landing on an icon nested inside the button.
      const onButton = !!target && !!target.closest?.("button");

      if (e.code === "Space" && !onButton) {
        e.preventDefault();
        void togglePlayPause();
      } else if (e.key === "ArrowRight" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void playNext();
      } else if (e.key === "ArrowLeft" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void playPrev();
      } else if (e.key === "ArrowRight") {
        if (!currentTrack) return;
        e.preventDefault();
        seekTime(Math.min(currentTrack.duration_secs, currentTimeRef.current + 5));
      } else if (e.key === "ArrowLeft") {
        if (!currentTrack) return;
        e.preventDefault();
        seekTime(Math.max(0, currentTimeRef.current - 5));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlayPause, playNext, playPrev, seekTime, currentTrack]);

  const loadTracks = useCallback(async () => {
    try {
      // Only refreshes the displayed queue when it still mirrors the library.
      // A scan / watcher refresh must never clobber a user-built queue.
      const t = await invoke<Track[]>("get_tracks");
      setLibraryTracks(t);
    } catch (err) {
      console.error("failed to load library", err);
    }
  }, [setLibraryTracks]);

  const pushToast = useCallback((title: string, subtitle?: string) => {
    setToasts((prev) => [...prev, { id: Date.now() + Math.random(), title, subtitle: subtitle ?? "" }]);
  }, []);

  // While a scan is streaming in, reload the library on a cooldown instead of
  // hammering get_tracks on every progress event.
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleIncrementalLoad = useCallback(() => {
    if (loadTimerRef.current) return;
    loadTimerRef.current = setTimeout(() => {
      loadTimerRef.current = null;
      void loadTracks();
    }, 350);
  }, [loadTracks]);

  const activeScanFoldersRef = useRef<Set<string>>(new Set());
  const markScanStarted = useCallback((folder: string) => {
    activeScanFoldersRef.current.add(scanKeyForFolder(folder));
    setScanning(true);
  }, []);
  const markScanFinished = useCallback((folder: string, fallback: string) => {
    activeScanFoldersRef.current.delete(scanKeyForFolder(folder || fallback));
    const stillScanning = activeScanFoldersRef.current.size > 0;
    setScanning(stillScanning);
    return stillScanning;
  }, []);

  useEffect(
    () => () => {
      if (loadTimerRef.current) clearTimeout(loadTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!tauriReady) return;
    loadTracks();
    if (isTauri()) {
      invoke<string[]>("get_watched_folders")
        .then((folders) => setWatchedFolders(folders))
        .catch((err) => console.error("failed to read watched folders", err));
      invoke<AudioDevice[]>("list_devices")
        .then((d) => setDevices(d))
        .catch(() => {});
    }
  }, [tauriReady, loadTracks]);

  const loadRecentlyPlayed = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setRecentlyPlayed(await invoke<Track[]>("get_recently_played", { limit: 12 }));
    } catch (err) {
      console.error("failed to load recently played", err);
    }
    try {
      setTopPlayed(await invoke<Track[]>("get_top_played", { limit: 10 }));
    } catch (err) {
      console.error("failed to load top played", err);
    }
  }, []);

  // Refresh whenever a new track starts playing (its count was just bumped).
  useEffect(() => {
    if (tauriReady) void loadRecentlyPlayed();
  }, [tauriReady, currentTrack?.id, loadRecentlyPlayed]);

  useEffect(() => {
    if (!isTauri()) {
      setTauriReady(true);
      return;
    }
    const timer = setTimeout(() => setTauriReady(true), 100);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const setup = async () => {
      try {
        const fn = await listen<WatcherPayload>("watcher-event", (event) => {
          const { title, artist, count, total, kind } = event.payload;

          // Route on the backend's kind flag. The title-regex fallback stays
          // for older backends; note a track literally named e.g. "Scanner"
          // would false-positive the legacy path, which is why kind exists.
          const isScan = kind === "scan" || (kind == null && /scan/i.test(title));
          const isLibrary = kind === "library" || (kind == null && !/scan/i.test(title));

          // Scan lifecycle events stream progress from the backend scanner.
          if (isScan) {
            const scanKey = scanKeyForFolder(artist || title);
            if (/complete|failed/i.test(title)) {
              const stillScanning = markScanFinished(scanKey, title);
              if (!stillScanning) setScanProgress(null);
              if (loadTimerRef.current) {
                clearTimeout(loadTimerRef.current);
                loadTimerRef.current = null;
              }
              void loadTracks();
              if (/failed/i.test(title)) {
                pushToast("Scan failed", "Make sure the music folder is still accessible.");
              }
            } else {
              markScanStarted(scanKey);
              setScanProgress({ scanned: count, total: total ?? null });
              if (count > 0) {
                scheduleIncrementalLoad();
              }
            }
            return;
          }

          if (count > 0 && isLibrary) {
            if (!/^removed$/i.test(title)) {
              pushToast(title, `${count} new track${count > 1 ? "s" : ""}`);
            }
            void loadTracks();
          }
        });
        if (disposed) { fn(); return; }
        unlisten = fn;
      } catch (err) {
        console.error("Failed to listen for watcher events:", err);
      }
    };

    setup();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadTracks, scheduleIncrementalLoad, pushToast, markScanStarted, markScanFinished]);

  // Opening a song from anywhere on the PC (file association) jumps straight
  // into fullscreen playback — the file itself stays out of the library.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listen<string>("open-file", () => {
      if (disposed) return;
      window.setTimeout(() => {
        if (!disposed) setShowFullNow(true);
      }, 200);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleAddFolder = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false });
    if (!selected) return;
    const selectedKey = folderPathKey(selected);
    if (watchedFolders.some((folder) => folderPathKey(folder) === selectedKey)) return;

    markScanStarted(selected);
    try {
      const folders = await invoke<string[]>("add_watched_folder", { path: selected });
      setWatchedFolders(folders);
      if (folders.length === watchedFolders.length || !folders.some((folder) => folderPathKey(folder) === selectedKey)) {
        markScanFinished(selected, selected);
      }
      void loadTracks();
    } catch (err) {
      console.error("Scan failed:", err);
      markScanFinished(selected, selected);
    }
  }, [watchedFolders, markScanStarted, markScanFinished, loadTracks]);

  const handleRemoveFolder = useCallback(async (path: string) => {
    try {
      const folders = await invoke<string[]>("remove_watched_folder", { path });
      setWatchedFolders(folders);
      const removed = !folders.some((folder) => folderPathKey(folder) === folderPathKey(path));
      if (removed) {
        activeScanFoldersRef.current.delete(scanKeyForFolder(path));
        setScanning(activeScanFoldersRef.current.size > 0);
        if (currentTrack && isTrackInFolder(currentTrack.file_path, path)) {
          await stop();
        }
      }
      void loadTracks();
    } catch (err) {
      console.error("Remove folder failed:", err);
    }
  }, [currentTrack, loadTracks, stop]);

  const handleRescan = useCallback(async () => {
    if (watchedFolders.length === 0 || scanning) return;
    let started = 0;
    for (const folder of watchedFolders) {
      markScanStarted(folder);
      try {
        await invoke("rescan_folder", { path: folder });
        started += 1;
      } catch (err) {
        console.error("Rescan failed:", err);
        markScanFinished(folder, folder);
      }
    }
    if (started === 0) {
      setScanning(false);
      setScanProgress(null);
    }
  }, [watchedFolders, scanning, markScanStarted, markScanFinished]);

  useEffect(() => {
    if (!scanning) return;
    const timer = setTimeout(() => {
      setScanning(false);
      setScanProgress(null);
    }, 600_000);
    return () => clearTimeout(timer);
  }, [scanning]);

  const handleBackToPlaylist = useCallback(() => {
    setSelectedPlaylist(null);
    setCurrentView("playlists");
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);

  const handleNav = useCallback(
    (view: View) => {
      setCurrentView(view);
      setSelectedAlbum(null);
      setSelectedArtist(null);
      setSelectedGenre(null);
      setSelectedPlaylist(null);
      // Navigating back to a browse view restores the default (library) queue.
      setQueueToLibrary();
      setShowFullNow(false);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    },
    [setQueueToLibrary],
  );

  const handleAlbumClick = useCallback((album: string) => {
    setSelectedAlbum(album);
    setCurrentView("album-detail");
    setShowFullNow(false);
  }, []);

  const handleBackToAlbums = useCallback(() => {
    setSelectedAlbum(null);
    setCurrentView("albums");
  }, []);

  const handleArtistClick = useCallback((artist: string) => {
    setSelectedArtist(artist);
    setCurrentView("artist-detail");
    setShowFullNow(false);
  }, []);

  const handleBackToArtists = useCallback(() => {
    setSelectedArtist(null);
    setCurrentView("artists");
  }, []);

  const handleGenreClick = useCallback((genre: string) => {
    setSelectedGenre(genre);
    setCurrentView("genre-detail");
    setShowFullNow(false);
  }, []);

  const handleBackToGenres = useCallback(() => {
    setSelectedGenre(null);
    setCurrentView("genres");
  }, []);

  const handlePlaylistClick = useCallback((playlistId: number) => {
    setSelectedPlaylist(playlistId);
    setCurrentView("playlist-detail");
    setShowFullNow(false);
  }, []);

  const handleExpandTrack = useCallback((track: Track, queue?: Track[]) => {
    playTrack(track, queue ?? libraryTracks);
    setShowFullNow(true);
  }, [playTrack, libraryTracks]);

  const handleEditTrack = useCallback((track: Track) => {
    setEditTrack(track);
  }, []);

  const handleTagsSaved = useCallback((track: Track, patch: Partial<Track>) => {
    patchTrack(track.file_path, patch);
    void loadTracks();
    pushToast("Tags saved", patch.title && patch.title !== track.title ? patch.title : undefined);
    setEditTrack(null);
  }, [patchTrack, loadTracks, pushToast]);

  const handleWatchedFoldersChange = useCallback((folders: string[]) => {
    setWatchedFolders(folders);
    void loadTracks();
  }, [loadTracks]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-bg">
      <Sidebar
        onAddFolder={handleAddFolder}
        onRescan={handleRescan}
        currentView={currentView}
        onNavClick={handleNav}
        scanning={scanning}
        scanProgress={scanProgress}
        hasFolder={watchedFolders.length > 0}
        onOpenSearch={() => setShowSearch(true)}
        onToggleEq={() => setShowEq((v) => !v)}
        onOpenSettings={() => setShowSettings(true)}
        devices={devices}
        selectedDevice={selectedDevice}
        onSelectDevice={setSelectedDevice}
      />
      <main className="flex-1 flex flex-col min-w-0 min-h-0">
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-8 pb-24">
          <AnimatePresence mode="wait">
            <motion.div
              key={currentView}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.25 }}
            >
              {currentView === "now" && (
                <HomeView
                  libraryTracks={libraryTracks}
                  recentlyPlayed={recentlyPlayed}
                  topPlayed={topPlayed}
                  playTrack={playTrack}
                  onExpandTrack={handleExpandTrack}
                  watchedFolders={watchedFolders}
                  onSelectFolder={handleAddFolder}
                  scanning={scanning}
                  scanProgress={scanProgress}
                />
              )}
              {currentView === "browse" && (
                <TracksView tracks={displayedTracks} onEditTrack={handleEditTrack} />
              )}
              {currentView === "albums" && (
                <AlbumsView tracks={libraryTracks} onAlbumClick={handleAlbumClick} />
              )}
              {currentView === "album-detail" && selectedAlbum && (
                <AlbumDetailView
                  albumName={selectedAlbum}
                  tracks={libraryTracks}
                  onBack={handleBackToAlbums}
                  playTrack={playTrack}
                />
              )}
              {currentView === "artists" && (
                <ArtistsView tracks={libraryTracks} onArtistClick={handleArtistClick} />
              )}
              {currentView === "artist-detail" && selectedArtist && (
                <ArtistDetailView
                  artist={selectedArtist}
                  tracks={libraryTracks}
                  onBack={handleBackToArtists}
                  playTrack={playTrack}
                />
              )}
              {currentView === "genres" && (
                <GenresView tracks={libraryTracks} onGenreClick={handleGenreClick} />
              )}
              {currentView === "genre-detail" && selectedGenre && (
                <GenreDetailView
                  genre={selectedGenre}
                  tracks={libraryTracks}
                  onBack={handleBackToGenres}
                  playTrack={playTrack}
                />
              )}
              {currentView === "playlists" && (
                <PlaylistsView
                  onPlaylistClick={handlePlaylistClick}
                />
              )}
              {currentView === "playlist-detail" && selectedPlaylist !== null && (
                <PlaylistDetailView
                  playlistId={selectedPlaylist}
                  playTrack={playTrack}
                  onBack={handleBackToPlaylist}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
      <QueuePanel
        displayedTracks={displayedTracks}
        currentTrackIndex={currentTrackIndex}
        playTrack={playTrack}
      />
      <EqPanel open={showEq} onClose={() => setShowEq(false)} />
      <SettingsModal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        watchedFolders={watchedFolders}
        scanning={scanning}
        scanProgress={scanProgress}
        onSelectFolder={handleAddFolder}
        onRemoveFolder={handleRemoveFolder}
        onRescan={handleRescan}
        onWatchedFoldersChange={handleWatchedFoldersChange}
      />
      <PlayerBar onExpandCurrentTrack={() => setShowFullNow(true)} />
      {showSearch && (
        <SearchPalette
          tracks={libraryTracks}
          actions={{
            onClose: () => setShowSearch(false),
            onPlayTrack: (track, queue) => {
              void playTrack(track, queue);
            },
            onGoToArtist: handleArtistClick,
            onGoToAlbum: handleAlbumClick,
            onGoToGenre: handleGenreClick,
          }}
        />
      )}
      <AnimatePresence>
        {showFullNow && currentTrack && (
          <FullscreenNowPlaying
            onClose={() => setShowFullNow(false)}
            onOpenEq={() => { setShowFullNow(false); setShowEq(true); }}
            onEditTrack={handleEditTrack}
          />
        )}
      </AnimatePresence>
      <EditTagsModal track={editTrack} onClose={() => setEditTrack(null)} onSaved={handleTagsSaved} />
      <Toast toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default function App() {
  return (
    <PlayerProvider>
      <AppInner />
    </PlayerProvider>
  );
}
