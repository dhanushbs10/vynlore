import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

import { motion } from "framer-motion";
import { usePlayer } from "../context/PlayerContext";
import { formatDuration } from "../utils/format";
import StarRating from "./StarRating";
import { Play, Pause, SkipBack, SkipForward, Volume2, Shuffle, Repeat, Repeat1, Heart, ListPlus, Zap, Gauge } from "lucide-react";

export default function PlayerBar({ onExpandCurrentTrack }: { onExpandCurrentTrack?: () => void }) {
const {
currentTrack,
isPlaying,
isPaused,
currentTime,
isShuffle,
repeatMode,
volume,
  exclusiveEnabled,
  exclusiveActive,
  playbackRate,
  pitchSemitones,
  setVolume,
  setPlaybackRate,
  setPitchSemitones,
seekTime,
togglePlayPause,
toggleShuffle,
toggleRepeat,
toggleExclusive,
playNext,
playPrev,
patchTrack,
} = usePlayer();
const [isLiked, setIsLiked] = useState(false);
const [showPlaylistDropdown, setShowPlaylistDropdown] = useState(false);
const [playlists, setPlaylists] = useState<{ id: number; name: string }[]>([]);
const [showExclWarning, setShowExclWarning] = useState(false);
const [showSpeedMenu, setShowSpeedMenu] = useState(false);
const [speedAnchor, setSpeedAnchor] = useState<{ right: number } | null>(null);
const playlistDropdownRef = useRef<HTMLDivElement>(null);
const speedMenuRef = useRef<HTMLDivElement>(null);
const speedButtonRef = useRef<HTMLButtonElement>(null);
const speedPopupRef = useRef<HTMLDivElement>(null);

useEffect(() => {
  if (!showSpeedMenu) return;
  const handleClick = (e: MouseEvent) => {
    const t = e.target as Node;
    if (
      (!speedMenuRef.current || !speedMenuRef.current.contains(t)) &&
      (!speedPopupRef.current || !speedPopupRef.current.contains(t))
    ) {
      setShowSpeedMenu(false);
    }
  };
  document.addEventListener("mousedown", handleClick);
  return () => document.removeEventListener("mousedown", handleClick);
}, [showSpeedMenu]);

useEffect(() => {
  if (!showPlaylistDropdown) return;
  const handleClick = (e: MouseEvent) => {
    if (playlistDropdownRef.current && !playlistDropdownRef.current.contains(e.target as Node)) {
      setShowPlaylistDropdown(false);
    }
  };
  document.addEventListener("mousedown", handleClick);
  return () => document.removeEventListener("mousedown", handleClick);
}, [showPlaylistDropdown]);

useEffect(() => {
if (!currentTrack) return;
let cancelled = false;
const checkLiked = async () => {
try {
const liked = await invoke<boolean>("is_track_liked", { trackId: currentTrack.id });
if (!cancelled) setIsLiked(liked);
} catch (err) {
console.error("Failed to check like status:", err);
}
};
checkLiked();
return () => {
cancelled = true;
};
}, [currentTrack]);

const handleToggleLike = async () => {
if (!currentTrack) return;
try {
const liked = await invoke<boolean>("toggle_like_track", { trackId: currentTrack.id });
setIsLiked(liked);
} catch (err) {
console.error("Failed to toggle like:", err);
}
};

const handleAddToPlaylistClick = async (e: React.MouseEvent) => {
e.stopPropagation();
const next = !showPlaylistDropdown;
setShowPlaylistDropdown(next);
if (next) {
try {
const pls = await invoke<{ id: number; name: string }[]>("get_playlists");
setPlaylists(pls.filter((p) => p.name !== "Liked Songs"));
} catch (err) {
console.error("Failed to load playlists:", err);
}
}
};

const handleAddToPlaylist = async (playlistId: number) => {
if (!currentTrack) return;
try {
  await invoke("add_track_to_playlist", { playlistId, trackId: currentTrack.id });
} catch (err) {
  console.error("Failed to add to playlist:", err);
}
setShowPlaylistDropdown(false);
};

const duration = currentTrack?.duration_secs ?? 0;
const pct = duration > 0 ? Math.min((currentTime / duration) * 100, 100) : 0;

const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
if (!currentTrack || duration <= 0) return;
const rect = e.currentTarget.getBoundingClientRect();
const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
seekTime(ratio * duration);
};

const coverSrc = currentTrack?.cover_path ? convertFileSrc(currentTrack.cover_path) : undefined;

const formatLabel = currentTrack
? [
    currentTrack.format || "FLAC",
    currentTrack.bit_depth > 0 ? `${currentTrack.bit_depth}/${(currentTrack.sample_rate / 1000).toFixed(0)}kHz` : `${(currentTrack.sample_rate / 1000).toFixed(0)}kHz`,
  ].join(" ")
: "";

return (
<div className="fixed bottom-0 left-0 right-0 h-[92px] bg-black-70 backdrop-blur-xl border-t border-border z-[100]">
  <div className="absolute top-0 left-0 right-0 h-4 cursor-pointer group z-[2]" onClick={handleSeek}>
      <div className="absolute top-0 left-0 right-0 h-[6px]">
      <div className="absolute inset-0 bg-white-8" />
      <div className="absolute top-0 left-0 bottom-0 bg-white rounded-r pointer-events-none" style={{ width: `${pct}%` }} />
      <div className="absolute top-1/2 w-3 h-3 bg-white rounded-full -translate-x-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" style={{ left: `${pct}%` }} />
    </div>
  </div>

  <div className="flex items-center justify-between h-full px-6 relative">
    <div className="flex items-center gap-3 min-w-0 flex-1 relative z-[1]">
      {coverSrc ? (
        <div
          onClick={() => onExpandCurrentTrack?.()}
          className="cursor-pointer rounded overflow-hidden shrink-0"
        >
          <img
            src={coverSrc}
            alt=""
            className="w-[38px] h-[38px] rounded object-cover block"
          />
        </div>
      ) : (
        <div
          onClick={() => onExpandCurrentTrack?.()}
          className="cursor-pointer w-[38px] h-[38px] rounded bg-bg-raised shrink-0"
        />
      )}
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-text truncate">{currentTrack?.title || "Not Playing"}</span>
          <button
            onClick={handleToggleLike}
            aria-label={isLiked ? "Unlike" : "Like"}
            className={`inline-flex items-center bg-transparent border-none cursor-pointer p-0 ${isLiked ? "text-white" : "text-text-muted"}`}
          >
            <Heart size={16} fill={isLiked ? "currentColor" : "none"} />
          </button>
          {currentTrack && currentTrack.id !== -1 && (
            <StarRating
              size={13}
              value={currentTrack.rating ?? 0}
              onChange={(n) => {
                patchTrack(currentTrack.file_path, { rating: n });
                invoke("set_track_rating", { trackId: currentTrack.id, rating: n }).catch(() => {});
              }}
            />
          )}
          <div className="relative" ref={playlistDropdownRef}>
          <button
            onClick={handleAddToPlaylistClick}
            aria-label="Add to playlist"
            className="inline-flex items-center bg-transparent border-none cursor-pointer p-0 text-text-muted"
          >
            <ListPlus size={15} />
          </button>
            {showPlaylistDropdown && (
              <div className="absolute bottom-full right-0 mb-2 bg-bg-raised border border-border rounded-md p-1 min-w-[160px] z-[1000] shadow-lg shadow-black-50">
                {playlists.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => {
                      void handleAddToPlaylist(p.id);
                    }}
                    className="px-3 py-2 cursor-pointer text-text rounded text-[13px] hover:bg-bg-hover transition-colors"
                  >
                    {p.name}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="text-[11px] text-text-secondary truncate">{currentTrack?.album || ""}</div>
        <div className="text-[11px] text-text-muted truncate">{currentTrack?.artist || ""}</div>
      </div>
    </div>

    <div className="flex items-center gap-3 relative z-[1]">
      <button className={`inline-flex items-center justify-center w-9 h-9 rounded-lg border-none bg-transparent p-0 cursor-pointer transition-colors ${isShuffle ? "text-white" : "text-text-secondary hover:text-text hover:bg-bg-hover"}`} aria-label="Shuffle" onClick={toggleShuffle}>
        <Shuffle size={15} />
      </button>
      <button className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-text-secondary hover:text-text hover:bg-bg-hover border-none bg-transparent p-0 cursor-pointer transition-colors" aria-label="Previous" onClick={playPrev}>
        <SkipBack size={15} />
      </button>
      <motion.button
        whileTap={{ scale: 0.95 }}
        className="w-11 h-11 rounded-full bg-white text-black inline-flex items-center justify-center cursor-pointer border-none"
        onClick={() => {
          if (!currentTrack) return;
          togglePlayPause();
        }}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying && !isPaused ? <Pause size={16} /> : <Play size={16} />}
      </motion.button>
      <button className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-text-secondary hover:text-text hover:bg-bg-hover border-none bg-transparent p-0 cursor-pointer transition-colors" aria-label="Next" onClick={playNext}>
        <SkipForward size={15} />
      </button>
      <button
        className={`inline-flex items-center justify-center w-9 h-9 rounded-lg border-none bg-transparent p-0 cursor-pointer transition-colors relative ${repeatMode === "off" ? "text-text-muted" : "text-white"}`}
        aria-label="Repeat"
        onClick={toggleRepeat}
      >
        {repeatMode === "one" ? <Repeat1 size={15} /> : <Repeat size={15} />}
        {repeatMode === "one" && (
          <span className="absolute top-0.5 right-0.5 text-[7px] font-extrabold leading-none text-white pointer-events-none">
            1
          </span>
        )}
      </button>
    </div>

    <div className="flex items-center gap-3 flex-1 justify-end relative z-[1]">
      <button
        onClick={() => {
          if (!exclusiveEnabled) {
            setShowExclWarning(true);
          } else {
            toggleExclusive();
          }
        }}
        title={
          exclusiveEnabled
            ? exclusiveActive
              ? "Bit-perfect exclusive mode active — click to disable"
              : "Exclusive mode on, but this track's format isn't supported by the device — playing shared"
            : "Enable bit-perfect exclusive output"
        }
        className="flex items-center bg-transparent border-none cursor-pointer p-0.5 relative"
      >
        <Zap size={13} className={exclusiveEnabled ? "text-white" : "text-text-muted"} fill={exclusiveActive ? "currentColor" : "none"} />
        {exclusiveActive && (
          <span className="ml-[3px] text-[8px] font-extrabold tracking-wider text-white">
            EXCL
          </span>
        )}
      </button>
      <div className="relative" ref={speedMenuRef}>
        <button
          ref={speedButtonRef}
          onClick={() => {
            if (!showSpeedMenu) {
              const r = speedButtonRef.current?.getBoundingClientRect();
              if (r) setSpeedAnchor({ right: window.innerWidth - r.right });
            }
            setShowSpeedMenu((s) => !s);
          }}
          title="Playback speed & pitch"
          className={`inline-flex items-center gap-1 bg-transparent border-none cursor-pointer p-0.5 rounded transition-colors ${playbackRate !== 1 || pitchSemitones !== 0 ? "text-white" : "text-text-muted hover:text-text"}`}
        >
          <Gauge size={13} />
          <span className="text-[10px] font-extrabold tracking-wider tabular-nums">{Math.round(playbackRate * 100) / 100}x</span>
        </button>
        {showSpeedMenu &&
          createPortal(
            <div
              ref={speedPopupRef}
              className="fixed z-[1000] bg-bg-raised border border-border rounded-md p-3 shadow-lg shadow-black-50 w-[220px]"
              style={{
                right: speedAnchor?.right ?? 16,
                bottom: 100,
              }}
            >
              <div className="text-[10px] font-bold tracking-wider uppercase text-text-muted mb-2">Speed</div>
              <div className="flex flex-wrap gap-1.5 mb-3">
                {[0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((r) => (
                  <button
                    key={r}
                    onClick={() => setPlaybackRate(r)}
                    className={`px-2 py-1 rounded text-[11px] border transition-colors ${Math.abs(playbackRate - r) < 1e-6 ? "bg-white text-black border-transparent" : "bg-bg-surface border-border text-text-muted hover:text-text hover:bg-bg-hover"}`}
                  >
                    {r}x
                  </button>
                ))}
              </div>
              <div className="text-[10px] font-bold tracking-wider uppercase text-text-muted mb-2 flex items-center justify-between">
                <span>Pitch</span>
                <span className="text-text tabular-nums">{pitchSemitones > 0 ? "+" : ""}{pitchSemitones.toFixed(1)} st</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="-6"
                  max="6"
                  step="0.5"
                  value={pitchSemitones}
                  onChange={(e) => setPitchSemitones(Number(e.target.value))}
                  className="w-full"
                />
                {pitchSemitones !== 0 && (
                  <button
                    onClick={() => setPitchSemitones(0)}
                    className="text-[10px] text-text-muted hover:text-text whitespace-nowrap border border-border rounded px-1.5 py-0.5"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>,
            document.body
          )}
      </div>
      <span className="inline-flex items-center px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase bg-bg-surface text-text-muted rounded border border-border">
        {formatLabel}
      </span>
      <span className="text-xs text-text-secondary tabular-nums min-w-[84px] text-center">
        {formatDuration(currentTime)} / {formatDuration(currentTrack?.duration_secs ?? 0)}
      </span>
      <Volume2 size={13} className="text-text-secondary" />
      <input
        type="range"
        min="0"
        max="100"
        value={Math.round(volume * 100)}
        onChange={(e) => setVolume(Number(e.target.value) / 100)}
        className="w-24 volume-slider"
      />
      <span className="text-[10px] text-text-muted tabular-nums w-[28px] text-right">{Math.round(volume * 100)}%</span>
    </div>
  </div>
  {showExclWarning && createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black-60" onClick={() => setShowExclWarning(false)}>
      <div
        className="bg-bg-surface border border-border rounded-lg p-6 max-w-sm w-full mx-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-white-10 flex items-center justify-center">
            <Zap size={20} className="text-white" />
          </div>
          <h2 className="font-display text-lg font-bold text-text">Exclusive Mode</h2>
        </div>
        <p className="text-sm text-text-secondary leading-relaxed mb-6">
          Exclusive mode gives this app direct access to your audio device for bit-perfect output.
          <span className="block mt-2 text-text font-medium">
            While active, no other app (YouTube, Discord, Spotify, etc.) will be able to play any sound.
          </span>
          <span className="block mt-2">
            Heads-up: after exclusive mode grabs the device, Chrome/YouTube often gets stuck showing
            "Audio renderer error" — even after you turn exclusive off. That&apos;s the browser, not a
            stuck session: just refresh the tab and sound comes back. Other apps resume on their own.
          </span>
        </p>
        <div className="flex gap-3 justify-end">
          <button
            onClick={() => setShowExclWarning(false)}
            className="px-4 py-2 rounded-lg border border-border text-text-secondary text-sm font-medium hover:bg-bg-hover transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              setShowExclWarning(false);
              toggleExclusive();
            }}
            className="px-4 py-2 rounded-lg bg-white text-black text-sm font-semibold hover:opacity-90 transition-opacity"
          >
            Enable
          </button>
        </div>
      </div>
    </div>,
    document.body
  )}
</div>
);
}
