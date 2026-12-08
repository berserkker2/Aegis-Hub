import React, { useEffect, useState } from 'react';
import {
  X,
  Monitor,
  Keyboard,
  Play,
  Trash2,
  Save,
  RefreshCw,
  Check,
  Loader2,
  Plus,
  AlertCircle,
  PowerOff,
  Tv,
} from 'lucide-react';
import { DisplayMonitorInfo, MonitorProfile, MonitorProfileEntry } from '../types/game';

interface MonitorProfilesModalProps {
  isOpen: boolean;
  onClose: () => void;
  profiles: MonitorProfile[];
  monitors: DisplayMonitorInfo[];
  onSaveProfiles: (next: MonitorProfile[]) => void;
  onProfileApplied: () => void;
  focusSaveInput?: boolean;
}

function buildSnapshotFromMonitors(monitors: DisplayMonitorInfo[]): MonitorProfileEntry[] {
  return monitors.map((m) => ({
    devicePath: m.devicePath,
    friendlyName: m.friendlyName,
    active: m.active,
    primary: m.primary,
    x: m.bounds.x,
    y: m.bounds.y,
    width: m.currentWidth,
    height: m.currentHeight,
    refreshRate: m.currentRefreshRate,
    orientation: m.orientation,
    dpiScale: m.dpiScale,
    hdrEnabled: m.hdrEnabled,
    brightness: m.brightnessSupported ? m.brightness : undefined,
    color: m.color?.supported ? m.color : undefined,
  }));
}

function keyEventToAccelerator(e: React.KeyboardEvent): string | null {
  const ignoredKeys = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'CapsLock', 'Tab', 'Escape']);
  if (ignoredKeys.has(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  // Require at least one modifier so normal typing isn't hijacked globally
  if (parts.length === 0 && !/^F\d{1,2}$/.test(e.key)) {
    return null;
  }

  let mainKey = e.key;
  if (e.code.startsWith('Digit')) {
    mainKey = e.code.replace('Digit', '');
  } else if (e.code.startsWith('Key')) {
    mainKey = e.code.replace('Key', '');
  } else if (e.code.startsWith('Numpad')) {
    mainKey = e.code.replace('Numpad', 'num');
  } else if (mainKey === ' ') {
    mainKey = 'Space';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  parts.push(mainKey);
  return parts.join('+');
}

function formatAcceleratorLabel(acc?: string): string {
  if (!acc) return '';
  return acc.replace(/CommandOrControl/g, 'Ctrl').replace(/\+/g, ' + ');
}

export const MonitorProfilesModal: React.FC<MonitorProfilesModalProps> = ({
  isOpen,
  onClose,
  profiles,
  monitors,
  onSaveProfiles,
  onProfileApplied,
  focusSaveInput = false,
}) => {
  const [newName, setNewName] = useState('');
  const [newShortcut, setNewShortcut] = useState('');
  const [recordingForId, setRecordingForId] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (isOpen && focusSaveInput) {
      setNewName('');
      setNewShortcut('');
    }
  }, [isOpen, focusSaveInput]);

  if (!isOpen) return null;

  const showMsg = (type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    window.setTimeout(() => setNotice(null), 3500);
  };

  const handleSaveNewProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;

    const newProfile: MonitorProfile = {
      id: `mon-profile-${Date.now()}`,
      name: trimmed,
      shortcut: newShortcut || undefined,
      monitors: buildSnapshotFromMonitors(monitors),
      updatedAt: new Date().toISOString(),
    };

    onSaveProfiles([...profiles, newProfile]);
    setNewName('');
    setNewShortcut('');
    showMsg('success', `Saved monitor profile "${trimmed}".`);
  };

  const handleUpdateProfile = (profile: MonitorProfile) => {
    const next = profiles.map((p) =>
      p.id === profile.id
        ? {
            ...p,
            monitors: buildSnapshotFromMonitors(monitors),
            updatedAt: new Date().toISOString(),
          }
        : p
    );
    onSaveProfiles(next);
    showMsg('success', `Updated "${profile.name}" with current display settings.`);
  };

  const handleDeleteProfile = (id: string) => {
    onSaveProfiles(profiles.filter((p) => p.id !== id));
  };

  const handleSetShortcut = (profileId: string, shortcut: string | undefined) => {
    const next = profiles.map((p) => (p.id === profileId ? { ...p, shortcut } : p));
    onSaveProfiles(next);
    setRecordingForId(null);
  };

  const handleToggleBigPictureShortcut = (profileId: string, enabled: boolean) => {
    const next = profiles.map((p) => {
      if (p.id !== profileId) return p;
      const activeMonitors = p.monitors.filter((m) => m.active);
      const defaultTarget =
        p.bigPictureMonitorPath && activeMonitors.some((m) => m.devicePath === p.bigPictureMonitorPath)
          ? p.bigPictureMonitorPath
          : activeMonitors.find((m) => m.primary)?.devicePath || activeMonitors[0]?.devicePath;
      return {
        ...p,
        runBigPictureOnShortcut: enabled,
        bigPictureMonitorPath: defaultTarget,
      };
    });
    onSaveProfiles(next);
  };

  const handleSetBigPictureMonitor = (profileId: string, devicePath: string) => {
    const next = profiles.map((p) =>
      p.id === profileId ? { ...p, bigPictureMonitorPath: devicePath } : p
    );
    onSaveProfiles(next);
  };

  const handleApplyProfile = async (profile: MonitorProfile) => {
    if (!window.api?.applyMonitorProfile) return;
    setApplyingId(profile.id);
    try {
      const res = await window.api.applyMonitorProfile(profile);
      if (res.success) {
        showMsg('success', `Applied profile "${profile.name}".`);
        onProfileApplied();
      } else {
        showMsg('error', res.message || `Failed to apply "${profile.name}".`);
      }
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="w-full max-w-3xl bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950/60 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
              <Monitor className="w-4 h-4 text-blue-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Monitor Profiles &amp; Global Shortcuts</h2>
              <p className="text-[11px] text-slate-400">
                Save active/disabled display layouts, resolutions, HDR &amp; brightness, and switch anytime with hotkeys.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 overflow-y-auto flex-1">
          {notice && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                notice.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                  : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
              }`}
            >
              {notice.type === 'success' ? (
                <Check className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span>{notice.text}</span>
            </div>
          )}

          {/* Save Current Profile Form */}
          <form
            onSubmit={handleSaveNewProfile}
            className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3"
          >
            <div className="text-xs font-bold text-white flex items-center gap-2">
              <Plus className="w-3.5 h-3.5 text-blue-400" />
              <span>Save Current Monitor Setup as Profile</span>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Profile name (e.g. Living Room TV, Desk Dual, Office Only)"
                required
                autoFocus={focusSaveInput}
                className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setRecordingForId(recordingForId === '__new__' ? null : '__new__')}
                  onKeyDown={(e) => {
                    if (recordingForId !== '__new__') return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === 'Escape') {
                      setRecordingForId(null);
                      return;
                    }
                    const acc = keyEventToAccelerator(e);
                    if (acc) {
                      setNewShortcut(acc);
                      setRecordingForId(null);
                    }
                  }}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                    recordingForId === '__new__'
                      ? 'bg-blue-600/25 border-blue-400 text-blue-200 animate-pulse'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                  title="Click and press a key combination (e.g. Ctrl+Alt+1)"
                >
                  <Keyboard className="w-3.5 h-3.5 text-blue-400" />
                  <span>
                    {recordingForId === '__new__'
                      ? 'Press keys...'
                      : newShortcut
                      ? formatAcceleratorLabel(newShortcut)
                      : 'Set Shortcut'}
                  </span>
                </button>
                {newShortcut && (
                  <button
                    type="button"
                    onClick={() => setNewShortcut('')}
                    className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-400 hover:text-white transition cursor-pointer"
                    title="Clear shortcut"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow transition cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save Profile</span>
              </button>
            </div>
          </form>

          {/* Saved Profiles List */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-400 px-1">
              Saved Profiles ({profiles.length})
            </div>

            {profiles.length === 0 ? (
              <div className="p-8 rounded-xl bg-slate-950/40 border border-dashed border-slate-800 text-center text-xs text-slate-400">
                No monitor profiles saved yet. Configure your displays above and save your first profile!
              </div>
            ) : (
              profiles.map((profile) => {
                const isRecording = recordingForId === profile.id;
                const isApplying = applyingId === profile.id;
                return (
                  <div
                    key={profile.id}
                    className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 hover:border-slate-700 space-y-2.5 transition"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold text-white">{profile.name}</h3>
                        <p className="text-[10px] text-slate-500">
                          Updated {new Date(profile.updatedAt).toLocaleString()}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {/* Shortcut Recorder */}
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setRecordingForId(isRecording ? null : profile.id)}
                            onKeyDown={(e) => {
                              if (!isRecording) return;
                              e.preventDefault();
                              e.stopPropagation();
                              if (e.key === 'Escape') {
                                setRecordingForId(null);
                                return;
                              }
                              const acc = keyEventToAccelerator(e);
                              if (acc) handleSetShortcut(profile.id, acc);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition cursor-pointer ${
                              isRecording
                                ? 'bg-blue-600/25 border-blue-400 text-blue-200 animate-pulse'
                                : profile.shortcut
                                ? 'bg-slate-900 border-blue-500/40 text-blue-300'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                            }`}
                            title="Click and press a key combination (e.g. Ctrl+Alt+1)"
                          >
                            <Keyboard className="w-3 h-3" />
                            <span>
                              {isRecording
                                ? 'Press keys...'
                                : profile.shortcut
                                ? formatAcceleratorLabel(profile.shortcut)
                                : 'Set Shortcut'}
                            </span>
                          </button>
                          {profile.shortcut && (
                            <button
                              type="button"
                              onClick={() => handleSetShortcut(profile.id, undefined)}
                              className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-400 hover:text-white transition cursor-pointer"
                              title="Clear shortcut"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => handleApplyProfile(profile)}
                          disabled={isApplying}
                          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                        >
                          {isApplying ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                          <span>Apply</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleUpdateProfile(profile)}
                          title="Overwrite with current monitor configuration"
                          className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteProfile(profile.id)}
                          title="Delete profile"
                          className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-500/40 text-slate-400 hover:text-rose-400 transition cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Monitor Snapshot Chips */}
                    <div className="flex flex-wrap gap-1.5">
                      {profile.monitors.map((m) => (
                        <span
                          key={m.devicePath}
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] border ${
                            m.active
                              ? 'bg-blue-950/40 border-blue-500/30 text-blue-200'
                              : 'bg-slate-900/70 border-slate-800 text-slate-500'
                          }`}
                        >
                          {m.active ? (
                            <Monitor className="w-3 h-3 text-blue-400" />
                          ) : (
                            <PowerOff className="w-3 h-3 text-slate-600" />
                          )}
                          <span className="font-semibold">{m.friendlyName}</span>
                          {m.active ? (
                            <span className="text-slate-400">
                              {m.width}×{m.height}@{m.refreshRate}Hz{m.primary ? ' • Main' : ''}
                              {m.hdrEnabled ? ' • HDR' : ''}
                              {m.color?.supported ? ` • ${m.color.colorDepth}bpc ${m.color.colorFormat} ${m.color.dynamicRange}` : ''}
                            </span>
                          ) : (
                            <span>Disabled</span>
                          )}
                        </span>
                      ))}
                    </div>

                    {/* Run Aegis in Big Picture on shortcut */}
                    <div className="mt-2.5 pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={Boolean(profile.runBigPictureOnShortcut)}
                          onChange={(e) => handleToggleBigPictureShortcut(profile.id, e.target.checked)}
                          className="w-3.5 h-3.5 rounded bg-slate-950 border-slate-700 text-blue-600 focus:ring-0 cursor-pointer"
                        />
                        <Tv className="w-3.5 h-3.5 text-blue-400" />
                        <span>Run Aegis in Big Picture on shortcut</span>
                      </label>

                      {profile.runBigPictureOnShortcut && (() => {
                        const activeProfileMonitors = profile.monitors.filter((m) => m.active);
                        if (activeProfileMonitors.length === 0) return null;
                        const selectedPath =
                          profile.bigPictureMonitorPath &&
                          activeProfileMonitors.some((m) => m.devicePath === profile.bigPictureMonitorPath)
                            ? profile.bigPictureMonitorPath
                            : activeProfileMonitors.find((m) => m.primary)?.devicePath ||
                              activeProfileMonitors[0].devicePath;
                        return (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] text-slate-400">Screen:</span>
                            <select
                              value={selectedPath}
                              onChange={(e) => handleSetBigPictureMonitor(profile.id, e.target.value)}
                              style={{ colorScheme: 'dark' }}
                              className="px-2 py-1 rounded-md bg-slate-900 border border-slate-700 text-[11px] text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                            >
                              {activeProfileMonitors.map((m) => (
                                <option key={m.devicePath} value={m.devicePath}>
                                  {m.friendlyName} ({m.width}×{m.height}){m.primary ? ' • Main' : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
