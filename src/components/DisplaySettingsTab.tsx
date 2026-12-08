import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sun,
  Moon,
  Clock,
  MapPin,
  RefreshCw,
  Sparkles,
  Monitor,
  Sunrise,
  Sunset,
  Loader2,
  AlertCircle,
  Check,
  Eye,
  Star,
  Move,
  Layers,
  Save,
  Power,
  PowerOff,
  Keyboard,
} from 'lucide-react';
import {
  BrightnessAutoMode,
  BrightnessSettings,
  DisplayMonitorInfo,
  MonitorColorSettings,
  MonitorProfile,
  NvidiaColorDepth,
  NvidiaColorFormat,
  NvidiaDynamicRange,
  PerMonitorBrightnessSettings,
} from '../types/game';
import { MonitorProfilesModal } from './MonitorProfilesModal';

interface DisplaySettingsTabProps {
  brightness?: BrightnessSettings;
  onSaveBrightness: (next: BrightnessSettings) => void;
  monitorProfiles?: MonitorProfile[];
  onSaveProfiles: (next: MonitorProfile[]) => void;
  reapplyColorOnStartup?: boolean;
  savedMonitorColors?: Record<string, MonitorColorSettings>;
  onSaveColorPrefs?: (patch: {
    reapplyColorOnStartup?: boolean;
    savedMonitorColors?: Record<string, MonitorColorSettings>;
  }) => void;
}

const DEFAULT_PER_MONITOR: PerMonitorBrightnessSettings = {
  autoMode: 'off',
  dayBrightness: 80,
  nightBrightness: 30,
  dayStartTime: '08:00',
  nightStartTime: '20:00',
  sunriseOffsetMinutes: 0,
  sunsetOffsetMinutes: 0,
  smoothTransition: true,
};

function formatMinutesWithOffset(baseMinutes: number, offsetMinutes: number): string {
  const total = (((baseMinutes + offsetMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export const DisplaySettingsTab: React.FC<DisplaySettingsTabProps> = ({
  brightness,
  onSaveBrightness,
  monitorProfiles = [],
  onSaveProfiles,
  reapplyColorOnStartup = false,
  savedMonitorColors = {},
  onSaveColorPrefs,
}) => {
  const rootBrightness: BrightnessSettings = {
    ...DEFAULT_PER_MONITOR,
    ...(brightness || {}),
    perMonitor: brightness?.perMonitor || {},
  };

  const [monitors, setMonitors] = useState<DisplayMonitorInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loadingMonitors, setLoadingMonitors] = useState(true);
  const [togglingActive, setTogglingActive] = useState(false);
  const [isProfilesModalOpen, setIsProfilesModalOpen] = useState(false);
  const [profilesFocusSave, setProfilesFocusSave] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Draft display mode state for selected monitor
  const [draftWidth, setDraftWidth] = useState<number>(0);
  const [draftHeight, setDraftHeight] = useState<number>(0);
  const [draftHz, setDraftHz] = useState<number>(0);
  const [draftOrient, setDraftOrient] = useState<0 | 1 | 2 | 3>(0);
  const [applyingMode, setApplyingMode] = useState(false);

  // NVIDIA color & dynamic range draft state
  const [draftColorDepth, setDraftColorDepth] = useState<NvidiaColorDepth>(8);
  const [draftColorFormat, setDraftColorFormat] = useState<NvidiaColorFormat>('RGB');
  const [draftDynamicRange, setDraftDynamicRange] = useState<NvidiaDynamicRange>('Full');
  const [applyingColor, setApplyingColor] = useState(false);

  // Drag arrangement state
  const [draftPositions, setDraftPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [layoutDirty, setLayoutDirty] = useState(false);
  const dragRef = useRef<{
    id: string;
    startMouseX: number;
    startMouseY: number;
    origX: number;
    origY: number;
    scale: number;
  } | null>(null);

  // Per-monitor brightness slider state
  const [liveSlider, setLiveSlider] = useState<number>(50);
  const [detectingLoc, setDetectingLoc] = useState(false);
  const [sunTimes, setSunTimes] = useState<{
    sunrise: string;
    sunset: string;
    sunriseMinutes: number;
    sunsetMinutes: number;
  } | null>(null);
  const sliderDebounceRef = useRef<number | null>(null);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    window.setTimeout(() => setFeedback(null), 3500);
  };

  const loadMonitors = async () => {
    if (!window.api?.getDisplayMonitors) return;
    setLoadingMonitors(true);
    try {
      const list = await window.api.getDisplayMonitors();
      setMonitors(list || []);
      const posMap: Record<string, { x: number; y: number }> = {};
      for (const m of list || []) {
        posMap[m.id] = { x: m.bounds.x, y: m.bounds.y };
      }
      setDraftPositions(posMap);
      setLayoutDirty(false);

      if (list && list.length > 0) {
        setSelectedId((prev) => (prev && list.some((m) => m.id === prev) ? prev : list[0].id));
      }
    } catch {} finally {
      setLoadingMonitors(false);
    }
  };

  useEffect(() => {
    loadMonitors();
    const unsub = window.api?.onBrightnessChanged?.((status) => {
      if (!status) return;
      setMonitors((prev) =>
        prev.map((m) => {
          const pm = status.perMonitor?.[m.id];
          if (pm) {
            return { ...m, brightness: pm.brightness, brightnessSupported: pm.supported, brightnessMethod: pm.method };
          }
          if (!status.monitorId || status.monitorId === m.id) {
            return { ...m, brightness: status.brightness, brightnessSupported: status.supported };
          }
          return m;
        })
      );
    });
    const unsubHdr = window.api?.onHdrStatusChanged?.(() => {
      window.setTimeout(() => {
        loadMonitors();
      }, 900);
    });
    const unsubProfile = window.api?.onMonitorProfileApplied?.((profileName) => {
      showNotice('success', `Loaded monitor profile "${profileName}".`);
      window.setTimeout(() => {
        loadMonitors();
      }, 900);
    });
    return () => {
      if (unsub) unsub();
      if (unsubHdr) unsubHdr();
      if (unsubProfile) unsubProfile();
      if (sliderDebounceRef.current) window.clearTimeout(sliderDebounceRef.current);
    };
  }, []);

  const selectedMonitor = useMemo(
    () => monitors.find((m) => m.id === selectedId) || monitors[0] || null,
    [monitors, selectedId]
  );

  // Sync draft controls whenever selectedMonitor changes
  useEffect(() => {
    if (!selectedMonitor) return;
    setDraftWidth(selectedMonitor.currentWidth);
    setDraftHeight(selectedMonitor.currentHeight);
    setDraftHz(selectedMonitor.currentRefreshRate);
    setDraftOrient(selectedMonitor.orientation);
    setLiveSlider(selectedMonitor.brightness);
    if (selectedMonitor.color?.supported) {
      setDraftColorDepth(selectedMonitor.color.colorDepth);
      setDraftColorFormat(selectedMonitor.color.colorFormat);
      setDraftDynamicRange(selectedMonitor.color.dynamicRange);
    }
  }, [
    selectedMonitor?.id,
    selectedMonitor?.currentWidth,
    selectedMonitor?.currentHeight,
    selectedMonitor?.currentRefreshRate,
    selectedMonitor?.orientation,
    selectedMonitor?.color?.colorDepth,
    selectedMonitor?.color?.colorFormat,
    selectedMonitor?.color?.dynamicRange,
  ]);

  const monCfg: PerMonitorBrightnessSettings = useMemo(() => {
    if (!selectedMonitor) return rootBrightness;
    const saved = rootBrightness.perMonitor?.[selectedMonitor.id];
    return {
      ...DEFAULT_PER_MONITOR,
      ...rootBrightness,
      ...(saved || {}),
    };
  }, [rootBrightness, selectedMonitor]);

  useEffect(() => {
    if (
      monCfg.autoMode === 'sun' &&
      typeof monCfg.latitude === 'number' &&
      typeof monCfg.longitude === 'number' &&
      window.api?.getSunTimes
    ) {
      window.api
        .getSunTimes(monCfg.latitude, monCfg.longitude)
        .then(setSunTimes)
        .catch(() => setSunTimes(null));
    } else {
      setSunTimes(null);
    }
  }, [monCfg.autoMode, monCfg.latitude, monCfg.longitude]);

  const updateMonCfg = (patch: Partial<PerMonitorBrightnessSettings>) => {
    if (!selectedMonitor) {
      onSaveBrightness({ ...rootBrightness, ...patch });
      return;
    }
    const nextMonCfg: PerMonitorBrightnessSettings = { ...monCfg, ...patch };
    onSaveBrightness({
      ...rootBrightness,
      perMonitor: {
        ...(rootBrightness.perMonitor || {}),
        [selectedMonitor.id]: nextMonCfg,
      },
    });
  };

  const activeMonitors = useMemo(() => monitors.filter((m) => m.active), [monitors]);
  const disabledMonitors = useMemo(() => monitors.filter((m) => !m.active), [monitors]);

  const activeProfileId = useMemo(() => {
    if (activeMonitors.length === 0 || monitorProfiles.length === 0) return '';
    for (const profile of monitorProfiles) {
      const activeEntries = profile.monitors.filter((e) => e.active);
      if (activeEntries.length !== activeMonitors.length) continue;

      let allMatch = true;
      for (const entry of activeEntries) {
        const live =
          activeMonitors.find((m) => m.devicePath.toLowerCase() === entry.devicePath.toLowerCase()) ||
          activeMonitors.find((m) => m.friendlyName.toLowerCase() === entry.friendlyName.toLowerCase());
        if (
          !live ||
          live.primary !== entry.primary ||
          live.currentWidth !== entry.width ||
          live.currentHeight !== entry.height ||
          live.currentRefreshRate !== entry.refreshRate ||
          live.orientation !== entry.orientation ||
          live.dpiScale !== entry.dpiScale ||
          (live.hdrSupported && live.hdrEnabled !== entry.hdrEnabled)
        ) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) return profile.id;
    }
    return '';
  }, [activeMonitors, monitorProfiles]);

  // Arrangement Canvas Geometry (active displays only)
  const canvasLayout = useMemo(() => {
    if (activeMonitors.length === 0) return { scale: 0.05, minX: 0, minY: 0, width: 500, height: 180 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const m of activeMonitors) {
      const p = draftPositions[m.id] || m.bounds;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + m.bounds.width);
      maxY = Math.max(maxY, p.y + m.bounds.height);
    }
    const spanW = Math.max(1920, maxX - minX);
    const spanH = Math.max(1080, maxY - minY);
    const scale = Math.min(460 / spanW, 150 / spanH);
    return { scale, minX, minY, width: spanW * scale, height: spanH * scale };
  }, [activeMonitors, draftPositions]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = (e.clientX - d.startMouseX) / d.scale;
      const dy = (e.clientY - d.startMouseY) / d.scale;
      setDraftPositions((prev) => ({
        ...prev,
        [d.id]: { x: Math.round(d.origX + dx), y: Math.round(d.origY + dy) },
      }));
      setLayoutDirty(true);
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const handleApplyLayout = async () => {
    if (!window.api?.applyDisplayLayout) return;
    const positions = monitors.map((m) => ({
      id: m.id,
      x: draftPositions[m.id]?.x ?? m.bounds.x,
      y: draftPositions[m.id]?.y ?? m.bounds.y,
    }));
    const res = await window.api.applyDisplayLayout(positions);
    if (res.success) {
      showNotice('success', 'Display arrangement updated.');
      await loadMonitors();
    } else {
      showNotice('error', res.message || 'Failed to update display arrangement.');
    }
  };

  const handleManualSlider = (val: number) => {
    if (!selectedMonitor) return;
    setLiveSlider(val);
    if (sliderDebounceRef.current) window.clearTimeout(sliderDebounceRef.current);
    sliderDebounceRef.current = window.setTimeout(async () => {
      if (window.api?.setBrightness) {
        const updated = await window.api.setBrightness(val, false, selectedMonitor.id);
        setMonitors((prev) =>
          prev.map((m) =>
            m.id === selectedMonitor.id
              ? { ...m, brightness: updated.perMonitor?.[m.id]?.brightness ?? updated.brightness }
              : m
          )
        );
      }
    }, 60);
  };

  const availableHzForDraft = useMemo(() => {
    if (!selectedMonitor) return [];
    const found = selectedMonitor.availableModes.find(
      (m) => m.width === draftWidth && m.height === draftHeight
    );
    return found ? found.refreshRates : [selectedMonitor.currentRefreshRate];
  }, [selectedMonitor, draftWidth, draftHeight]);

  const modeChanged = Boolean(
    selectedMonitor &&
      (draftWidth !== selectedMonitor.currentWidth ||
        draftHeight !== selectedMonitor.currentHeight ||
        draftHz !== selectedMonitor.currentRefreshRate ||
        draftOrient !== selectedMonitor.orientation)
  );

  const handleApplyMode = async () => {
    if (!selectedMonitor || !window.api?.applyDisplayMode) return;
    setApplyingMode(true);
    try {
      const res = await window.api.applyDisplayMode(selectedMonitor.id, {
        width: draftWidth,
        height: draftHeight,
        refreshRate: draftHz,
        orientation: draftOrient,
      });
      if (res.success) {
        showNotice('success', `Applied ${draftWidth}×${draftHeight} @ ${draftHz}Hz to Display ${selectedMonitor.index}.`);
        await loadMonitors();
      } else {
        showNotice('error', res.message || 'Failed to apply display mode.');
      }
    } finally {
      setApplyingMode(false);
    }
  };

  const handleDpiChange = async (pct: number) => {
    if (!selectedMonitor || !window.api?.setDisplayDpiScale) return;
    const res = await window.api.setDisplayDpiScale(selectedMonitor.id, pct);
    if (res.success) {
      showNotice('success', `Scale set to ${pct}% on Display ${selectedMonitor.index}.`);
      await loadMonitors();
    } else {
      showNotice('error', res.message || 'Failed to change DPI scale.');
    }
  };

  const handleSetPrimary = async () => {
    if (!selectedMonitor || !window.api?.setPrimaryDisplay) return;
    const res = await window.api.setPrimaryDisplay(selectedMonitor.id);
    if (res.success) {
      showNotice('success', `Display ${selectedMonitor.index} is now your main display.`);
      await loadMonitors();
    } else {
      showNotice('error', res.message || 'Failed to set main display.');
    }
  };

  const handleToggleMonitorActive = async () => {
    if (!selectedMonitor || !window.api?.setDisplayActive) return;
    const nextActive = !selectedMonitor.active;
    if (!nextActive && activeMonitors.length <= 1) {
      showNotice('error', 'At least one display must remain active.');
      return;
    }
    setTogglingActive(true);
    try {
      const res = await window.api.setDisplayActive(selectedMonitor.devicePath, nextActive);
      if (res.success) {
        showNotice(
          'success',
          `${selectedMonitor.friendlyName} ${nextActive ? 'enabled' : 'disabled'}.`
        );
        await loadMonitors();
      } else {
        showNotice('error', res.message || 'Failed to change display active state.');
      }
    } finally {
      setTogglingActive(false);
    }
  };

  const colorChanged = Boolean(
    selectedMonitor?.color?.supported &&
      (draftColorDepth !== selectedMonitor.color.colorDepth ||
        draftColorFormat !== selectedMonitor.color.colorFormat ||
        draftDynamicRange !== selectedMonitor.color.dynamicRange)
  );

  const handleApplyColor = async () => {
    if (!selectedMonitor || !window.api?.setDisplayColor) return;
    setApplyingColor(true);
    try {
      const targetColor: MonitorColorSettings = {
        supported: true,
        colorDepth: draftColorDepth,
        colorFormat: draftColorFormat,
        dynamicRange: draftDynamicRange,
      };
      const res = await window.api.setDisplayColor(selectedMonitor.id, {
        colorDepth: draftColorDepth,
        colorFormat: draftColorFormat,
        dynamicRange: draftDynamicRange,
      });
      if (res.success) {
        if (onSaveColorPrefs) {
          onSaveColorPrefs({
            savedMonitorColors: {
              ...savedMonitorColors,
              [selectedMonitor.devicePath]: targetColor,
            },
          });
        }
        showNotice(
          'success',
          `Applied ${draftColorDepth} bpc • ${draftColorFormat} • ${draftDynamicRange} to Display ${selectedMonitor.index}.`
        );
        await new Promise((r) => setTimeout(r, 700));
        await loadMonitors();
      } else {
        showNotice('error', res.message || 'Failed to apply color settings.');
      }
    } finally {
      setApplyingColor(false);
    }
  };

  const handleToggleMonitorHdr = async () => {
    if (!selectedMonitor || !window.api?.setDisplayHdr) return;
    const next = !selectedMonitor.hdrEnabled;
    const res = await window.api.setDisplayHdr(selectedMonitor.id, next);
    if (res.success) {
      showNotice('success', `HDR ${next ? 'enabled' : 'disabled'} on Display ${selectedMonitor.index}.`);
      await new Promise((r) => setTimeout(r, 900));
      await loadMonitors();
    } else {
      showNotice('error', 'Failed to toggle HDR on this display.');
    }
  };

  const handleDetectLocation = async () => {
    if (!window.api?.detectLocation) return;
    setDetectingLoc(true);
    try {
      const loc = await window.api.detectLocation();
      if (loc) {
        updateMonCfg({
          latitude: loc.latitude,
          longitude: loc.longitude,
          locationName: loc.locationName,
        });
      }
    } finally {
      setDetectingLoc(false);
    }
  };

  const formatOffsetLabel = (mins: number) => {
    if (mins === 0) return 'Exact time (0 min)';
    return mins > 0 ? `+${mins} min after` : `${mins} min before`;
  };

  return (
    <div className="space-y-6">
      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 0. Monitor Profiles & Quick Save Bar */}
      <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setProfilesFocusSave(false);
              setIsProfilesModalOpen(true);
            }}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-blue-500/50 text-xs font-bold text-white flex items-center gap-2 transition cursor-pointer"
          >
            <Layers className="w-4 h-4 text-blue-400" />
            <span>Monitor Profiles</span>
            {monitorProfiles.length > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-blue-600/20 text-blue-300 text-[10px] font-mono">
                {monitorProfiles.length}
              </span>
            )}
          </button>

          {monitorProfiles.length > 0 && (
            <select
              value={activeProfileId}
              onChange={async (e) => {
                const chosen = monitorProfiles.find((p) => p.id === e.target.value);
                if (!chosen) return;
                const res = await window.api?.applyMonitorProfile?.(chosen);
                if (res?.success) {
                  showNotice('success', `Applied profile "${chosen.name}".`);
                  await loadMonitors();
                } else if (res?.message) {
                  showNotice('error', res.message);
                }
              }}
              style={{ colorScheme: 'dark' }}
              className={`px-3 py-2 rounded-lg bg-slate-900 border text-xs font-medium focus:outline-none focus:border-blue-500 cursor-pointer min-w-[190px] ${
                activeProfileId
                  ? 'border-blue-500/50 text-blue-200'
                  : 'border-slate-700 hover:border-blue-500/50 text-slate-300'
              }`}
            >
              <option value="" disabled>
                Custom / Apply Profile...
              </option>
              {monitorProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.shortcut ? `${p.name} (${p.shortcut.replace(/CommandOrControl/g, 'Ctrl')})` : p.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setProfilesFocusSave(true);
            setIsProfilesModalOpen(true);
          }}
          className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow shadow-blue-600/20 transition cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          <span>Save Profile</span>
        </button>
      </div>

      {/* 1. Windows-Style Visual Display Selector & Arrangement */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Monitor className="w-4 h-4 text-blue-400" />
              <span>Select &amp; Arrange Displays</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Select a display to configure its resolution, scaling, HDR, and per-monitor brightness. Drag displays to rearrange.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.api?.identifyDisplays?.()}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-blue-400" />
              <span>Identify</span>
            </button>
            <button
              type="button"
              onClick={loadMonitors}
              disabled={loadingMonitors}
              title="Detect displays"
              className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMonitors ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Arrangement Canvas */}
        <div className="relative w-full h-52 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center justify-center overflow-hidden select-none">
          {activeMonitors.length === 0 ? (
            <div className="text-xs text-slate-500 flex items-center gap-2">
              {loadingMonitors ? <Loader2 className="w-4 h-4 animate-spin" /> : <AlertCircle className="w-4 h-4" />}
              <span>{loadingMonitors ? 'Detecting connected displays...' : 'No active displays detected.'}</span>
            </div>
          ) : (
            <div
              className="relative"
              style={{
                width: Math.max(120, canvasLayout.width),
                height: Math.max(80, canvasLayout.height),
              }}
            >
              {activeMonitors.map((m) => {
                const pos = draftPositions[m.id] || m.bounds;
                const left = (pos.x - canvasLayout.minX) * canvasLayout.scale;
                const top = (pos.y - canvasLayout.minY) * canvasLayout.scale;
                const width = Math.max(64, m.bounds.width * canvasLayout.scale);
                const height = Math.max(46, m.bounds.height * canvasLayout.scale);
                const isSelected = selectedMonitor?.id === m.id;

                return (
                  <div
                    key={m.id}
                    onMouseDown={(e) => {
                      setSelectedId(m.id);
                      if (activeMonitors.length > 1) {
                        dragRef.current = {
                          id: m.id,
                          startMouseX: e.clientX,
                          startMouseY: e.clientY,
                          origX: pos.x,
                          origY: pos.y,
                          scale: canvasLayout.scale,
                        };
                      }
                    }}
                    style={{ left, top, width, height }}
                    className={`absolute rounded-lg border-2 flex flex-col items-center justify-center p-1.5 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600/30 border-blue-400 text-white shadow-lg shadow-blue-500/20 z-10'
                        : 'bg-slate-800/80 border-slate-700 hover:border-slate-500 text-slate-300'
                    }`}
                  >
                    <span className="text-lg font-extrabold leading-none">{m.index}</span>
                    <span className="text-[10px] font-medium truncate max-w-full mt-1 opacity-85">
                      {m.friendlyName}
                    </span>
                    {m.primary && (
                      <span className="text-[9px] font-bold uppercase tracking-wider text-blue-300 mt-0.5">
                        Main
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {layoutDirty && activeMonitors.length > 1 && (
            <div className="absolute bottom-2.5 right-2.5 flex items-center gap-2 z-20">
              <button
                type="button"
                onClick={loadMonitors}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 border border-slate-700 transition cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleApplyLayout}
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center gap-1.5 shadow transition cursor-pointer"
              >
                <Move className="w-3 h-3" />
                <span>Apply Arrangement</span>
              </button>
            </div>
          )}
        </div>

        {/* Disabled / Disconnected-from-Desktop Displays */}
        {disabledMonitors.length > 0 && (
          <div className="pt-1">
            <div className="text-[11px] font-semibold text-slate-400 mb-2 flex items-center gap-1.5">
              <PowerOff className="w-3.5 h-3.5 text-slate-500" />
              <span>Disabled Displays (Click to select or enable)</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {disabledMonitors.map((m) => {
                const isSelected = selectedMonitor?.id === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedId(m.id)}
                    className={`px-3 py-2 rounded-xl border-2 border-dashed flex items-center gap-2.5 text-left transition cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600/20 border-blue-400 text-white'
                        : 'bg-slate-900/50 border-slate-700 hover:border-slate-500 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span className="text-sm font-bold text-slate-400">{m.index}</span>
                    <div>
                      <div className="text-xs font-bold leading-tight">{m.friendlyName}</div>
                      <div className="text-[10px] text-slate-500">Disabled</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 2. Per-Monitor DisplayFusion-Style Settings */}
      {selectedMonitor && (
        <>
          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-md bg-blue-600/20 border border-blue-500/40 text-blue-300 text-xs font-bold">
                    Display {selectedMonitor.index}
                  </span>
                  <h3 className="text-sm font-bold text-white">{selectedMonitor.friendlyName}</h3>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {selectedMonitor.adapterName} • {selectedMonitor.currentWidth}×{selectedMonitor.currentHeight} @{' '}
                  {selectedMonitor.currentRefreshRate}Hz
                </p>
              </div>

              <div className="flex items-center gap-2">
                {selectedMonitor.active && (
                  selectedMonitor.primary ? (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-1.5">
                      <Star className="w-3.5 h-3.5 fill-emerald-400 text-emerald-400" />
                      <span>Main Display</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSetPrimary}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 transition cursor-pointer"
                    >
                      Make this my main display
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={handleToggleMonitorActive}
                  disabled={togglingActive || (selectedMonitor.active && activeMonitors.length <= 1)}
                  title={
                    selectedMonitor.active && activeMonitors.length <= 1
                      ? 'At least one display must remain active'
                      : selectedMonitor.active
                      ? 'Disable / disconnect this display from desktop'
                      : 'Enable / extend desktop to this display'
                  }
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    selectedMonitor.active
                      ? 'bg-slate-900 hover:bg-rose-950/50 border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-300'
                      : 'bg-emerald-600 hover:bg-emerald-500 border-emerald-500 text-white shadow'
                  }`}
                >
                  {togglingActive ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : selectedMonitor.active ? (
                    <PowerOff className="w-3.5 h-3.5" />
                  ) : (
                    <Power className="w-3.5 h-3.5" />
                  )}
                  <span>{selectedMonitor.active ? 'Disable Display' : 'Enable Display'}</span>
                </button>
              </div>
            </div>

            {!selectedMonitor.active ? (
              <div className="p-4 rounded-xl bg-slate-900/50 border border-dashed border-slate-700 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-3">
                <span>
                  This display is currently disabled in Windows. Enable it to configure resolution, refresh rate, HDR, and brightness.
                </span>
              </div>
            ) : (
              <>

            {/* Resolution, Refresh Rate, Orientation, DPI Scale, HDR */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* Resolution */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Display Resolution</label>
                <select
                  value={`${draftWidth}x${draftHeight}`}
                  onChange={(e) => {
                    const [w, h] = e.target.value.split('x').map(Number);
                    setDraftWidth(w);
                    setDraftHeight(h);
                    const mode = selectedMonitor.availableModes.find((m) => m.width === w && m.height === h);
                    if (mode && !mode.refreshRates.includes(draftHz)) {
                      setDraftHz(mode.refreshRates[0] || 60);
                    }
                  }}
                  style={{ colorScheme: 'dark' }}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  {selectedMonitor.availableModes.map((m) => (
                    <option key={`${m.width}x${m.height}`} value={`${m.width}x${m.height}`}>
                      {m.width} × {m.height}
                    </option>
                  ))}
                </select>
              </div>

              {/* Refresh Rate */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Refresh Rate</label>
                <select
                  value={draftHz}
                  onChange={(e) => setDraftHz(Number(e.target.value))}
                  style={{ colorScheme: 'dark' }}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  {availableHzForDraft.map((hz) => (
                    <option key={hz} value={hz}>
                      {hz} Hz
                    </option>
                  ))}
                </select>
              </div>

              {/* Orientation */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Display Orientation</label>
                <select
                  value={draftOrient}
                  onChange={(e) => setDraftOrient(Number(e.target.value) as 0 | 1 | 2 | 3)}
                  style={{ colorScheme: 'dark' }}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  <option value={0}>Landscape</option>
                  <option value={1}>Portrait</option>
                  <option value={2}>Landscape (flipped)</option>
                  <option value={3}>Portrait (flipped)</option>
                </select>
              </div>

              {/* DPI Scaling */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Scale (DPI)</label>
                <select
                  value={selectedMonitor.dpiScale}
                  onChange={(e) => handleDpiChange(Number(e.target.value))}
                  style={{ colorScheme: 'dark' }}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  {selectedMonitor.availableDpiScales.map((s) => (
                    <option key={s} value={s}>
                      {s}%
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {/* Per-Monitor HDR Toggle */}
              {selectedMonitor.hdrSupported ? (
                <button
                  type="button"
                  onClick={handleToggleMonitorHdr}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
                    selectedMonitor.hdrEnabled
                      ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  <Sun className={`w-3.5 h-3.5 ${selectedMonitor.hdrEnabled ? 'text-cyan-400' : 'text-slate-400'}`} />
                  <span>Windows HDR: {selectedMonitor.hdrEnabled ? 'ON' : 'OFF'}</span>
                </button>
              ) : (
                <span className="text-[11px] text-slate-500">HDR not supported on this display</span>
              )}

              {modeChanged && (
                <button
                  type="button"
                  onClick={handleApplyMode}
                  disabled={applyingMode}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow transition cursor-pointer disabled:opacity-50"
                >
                  {applyingMode ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  <span>Apply Display Mode</span>
                </button>
              )}
            </div>

            {/* NVIDIA Color Depth, Color Format & Dynamic Range */}
            {selectedMonitor.color?.supported && (
              <div className="pt-3 border-t border-slate-800/80 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-200">
                    Color Depth &amp; Dynamic Range (NVIDIA)
                  </div>
                  {colorChanged && (
                    <button
                      type="button"
                      onClick={handleApplyColor}
                      disabled={applyingColor}
                      className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow transition cursor-pointer disabled:opacity-50"
                    >
                      {applyingColor ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      <span>Apply Color</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">Output Color Depth</label>
                    <select
                      value={draftColorDepth}
                      onChange={(e) => setDraftColorDepth(Number(e.target.value) as NvidiaColorDepth)}
                      style={{ colorScheme: 'dark' }}
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                    >
                      {(selectedMonitor.color.supportedColorDepths ?? [8, 10, 12]).map((depth) => (
                        <option key={depth} value={depth}>
                          {depth} bpc
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">Output Color Format</label>
                    <select
                      value={draftColorFormat}
                      onChange={(e) => {
                        const nextFmt = e.target.value as NvidiaColorFormat;
                        setDraftColorFormat(nextFmt);
                        if (nextFmt !== 'RGB' && draftDynamicRange === 'Full') {
                          setDraftDynamicRange('Limited');
                        }
                      }}
                      style={{ colorScheme: 'dark' }}
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                    >
                      {(selectedMonitor.color.supportedColorFormats ?? ['RGB', 'YCbCr444', 'YCbCr422', 'YCbCr420']).map((fmt) => (
                        <option key={fmt} value={fmt}>
                          {fmt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">Output Dynamic Range</label>
                    <select
                      value={draftDynamicRange}
                      onChange={(e) => setDraftDynamicRange(e.target.value as NvidiaDynamicRange)}
                      style={{ colorScheme: 'dark' }}
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                    >
                      <option value="Full" disabled={draftColorFormat !== 'RGB'}>
                        Full (0-255)
                      </option>
                      <option value="Limited">Limited (16-235)</option>
                    </select>
                  </div>
                </div>

                {onSaveColorPrefs && (
                  <label className="flex items-center justify-between p-2.5 rounded-lg bg-slate-900/50 border border-slate-800 cursor-pointer hover:border-slate-700 transition">
                    <div className="text-[11px] font-semibold text-slate-200">
                      Reapply saved color settings on startup
                    </div>
                    <input
                      type="checkbox"
                      checked={reapplyColorOnStartup}
                      onChange={(e) => onSaveColorPrefs({ reapplyColorOnStartup: e.target.checked })}
                      className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-blue-600 focus:ring-0 cursor-pointer"
                    />
                  </label>
                )}
              </div>
            )}
              </>
            )}
          </div>

          {selectedMonitor.active && (
            <>

          {/* 3. Per-Monitor Brightness Control */}
          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Sun className="w-4 h-4 text-blue-400" />
                  <span>Brightness — Display {selectedMonitor.index} ({selectedMonitor.friendlyName})</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Left-click the Aegis Hub tray icon anytime to adjust brightness quickly from the taskbar.
                </p>
              </div>
              <span
                className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                  selectedMonitor.brightnessSupported
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                }`}
              >
                {selectedMonitor.brightnessSupported
                  ? `${selectedMonitor.brightnessMethod.toUpperCase()} Ready`
                  : 'Not Supported'}
              </span>
            </div>

            {!selectedMonitor.brightnessSupported && (
              <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/30 flex items-center gap-2.5 text-xs text-amber-200">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  This display does not report DDC/CI or WMI brightness control (common on TVs or when DDC/CI is disabled in OSD).
                </span>
              </div>
            )}

            <div className="flex items-center gap-3">
              <Moon className="w-4 h-4 text-slate-500 shrink-0" />
              <input
                type="range"
                min={0}
                max={100}
                value={liveSlider}
                disabled={!selectedMonitor.brightnessSupported}
                onChange={(e) => handleManualSlider(Number(e.target.value))}
                className="flex-1 h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:opacity-40"
              />
              <Sun className="w-4 h-4 text-blue-400 shrink-0" />
              <span className="w-12 text-right font-mono text-sm font-bold text-blue-400">{liveSlider}%</span>
            </div>
          </div>

          {/* 4. Per-Monitor Automatic Brightness */}
          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-5">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-400" />
                <span>Automatic Brightness — Display {selectedMonitor.index}</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Configure independent Daytime and Nighttime brightness rules for this display.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {(
                [
                  {
                    id: 'off' as BrightnessAutoMode,
                    label: 'Off (Manual)',
                    desc: 'Adjust brightness manually only',
                    icon: Monitor,
                  },
                  {
                    id: 'schedule' as BrightnessAutoMode,
                    label: 'Custom Schedule',
                    desc: 'Switch at fixed day & night hours',
                    icon: Clock,
                  },
                  {
                    id: 'sun' as BrightnessAutoMode,
                    label: 'Sun Position',
                    desc: 'Follow local sunrise & sunset',
                    icon: MapPin,
                  },
                ] as const
              ).map((mode) => {
                const Icon = mode.icon;
                const active = monCfg.autoMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => updateMonCfg({ autoMode: mode.id })}
                    className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                      active
                        ? 'bg-blue-600/15 border-blue-500/50 text-white'
                        : 'bg-slate-900/60 border-slate-800 hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <Icon className={`w-4 h-4 ${active ? 'text-blue-400' : 'text-slate-400'}`} />
                      <span>{mode.label}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">{mode.desc}</p>
                  </button>
                );
              })}
            </div>

            {monCfg.autoMode !== 'off' && (
              <div className="space-y-4 pt-2 border-t border-slate-800/80">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-blue-300 flex items-center gap-1.5">
                        <Sun className="w-3.5 h-3.5" />
                        <span>Daytime Brightness</span>
                      </label>
                      <span className="text-xs font-mono font-bold text-white">{monCfg.dayBrightness}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={monCfg.dayBrightness}
                      onChange={(e) => updateMonCfg({ dayBrightness: Number(e.target.value) })}
                      className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500"
                    />
                  </div>

                  <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                        <Moon className="w-3.5 h-3.5" />
                        <span>Nighttime Brightness</span>
                      </label>
                      <span className="text-xs font-mono font-bold text-white">{monCfg.nightBrightness}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={monCfg.nightBrightness}
                      onChange={(e) => updateMonCfg({ nightBrightness: Number(e.target.value) })}
                      className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-400"
                    />
                  </div>
                </div>

                {monCfg.autoMode === 'schedule' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-slate-900/50 border border-slate-800">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Daytime Start (Increase Brightness)
                      </label>
                      <input
                        type="time"
                        value={monCfg.dayStartTime}
                        onChange={(e) => updateMonCfg({ dayStartTime: e.target.value })}
                        style={{ colorScheme: 'dark' }}
                        className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Nighttime Start (Reduce Brightness)
                      </label>
                      <input
                        type="time"
                        value={monCfg.nightStartTime}
                        onChange={(e) => updateMonCfg({ nightStartTime: e.target.value })}
                        style={{ colorScheme: 'dark' }}
                        className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                )}

                {monCfg.autoMode === 'sun' && (
                  <div className="space-y-4 p-3.5 rounded-xl bg-slate-900/50 border border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-white flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Location: {monCfg.locationName || 'Not set'}</span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {typeof monCfg.latitude === 'number' && typeof monCfg.longitude === 'number'
                            ? `Coordinates: ${monCfg.latitude}, ${monCfg.longitude}`
                            : 'Auto-detect your location or enter Latitude & Longitude manually.'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleDetectLocation}
                        disabled={detectingLoc}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                      >
                        {detectingLoc ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <MapPin className="w-3.5 h-3.5" />
                        )}
                        <span>Auto-Detect Location</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">Latitude</label>
                        <input
                          type="number"
                          step="0.0001"
                          value={monCfg.latitude ?? ''}
                          onChange={(e) =>
                            updateMonCfg({
                              latitude: e.target.value === '' ? undefined : Number(e.target.value),
                            })
                          }
                          placeholder="e.g. 38.7223"
                          className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">Longitude</label>
                        <input
                          type="number"
                          step="0.0001"
                          value={monCfg.longitude ?? ''}
                          onChange={(e) =>
                            updateMonCfg({
                              longitude: e.target.value === '' ? undefined : Number(e.target.value),
                            })
                          }
                          placeholder="e.g. -9.1393"
                          className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-semibold text-blue-300 flex items-center gap-1.5">
                            <Sunrise className="w-3.5 h-3.5" />
                            <span>Sunrise Delay / Offset</span>
                          </label>
                          <span className="text-[11px] font-mono text-slate-300">
                            {formatOffsetLabel(monCfg.sunriseOffsetMinutes)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-120}
                          max={120}
                          step={5}
                          value={monCfg.sunriseOffsetMinutes}
                          onChange={(e) => updateMonCfg({ sunriseOffsetMinutes: Number(e.target.value) })}
                          className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500"
                        />
                        {sunTimes && (
                          <div className="text-[10px] text-slate-400">
                            Today&apos;s Sunrise: <span className="text-slate-200 font-mono">{sunTimes.sunrise}</span> → Effective:{' '}
                            <span className="text-blue-300 font-mono font-bold">
                              {formatMinutesWithOffset(sunTimes.sunriseMinutes, monCfg.sunriseOffsetMinutes)}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                            <Sunset className="w-3.5 h-3.5" />
                            <span>Sunset Delay / Offset</span>
                          </label>
                          <span className="text-[11px] font-mono text-slate-300">
                            {formatOffsetLabel(monCfg.sunsetOffsetMinutes)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-120}
                          max={120}
                          step={5}
                          value={monCfg.sunsetOffsetMinutes}
                          onChange={(e) => updateMonCfg({ sunsetOffsetMinutes: Number(e.target.value) })}
                          className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-400"
                        />
                        {sunTimes && (
                          <div className="text-[10px] text-slate-400">
                            Today&apos;s Sunset: <span className="text-slate-200 font-mono">{sunTimes.sunset}</span> → Effective:{' '}
                            <span className="text-indigo-300 font-mono font-bold">
                              {formatMinutesWithOffset(sunTimes.sunsetMinutes, monCfg.sunsetOffsetMinutes)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                <label className="flex items-center justify-between p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 cursor-pointer hover:border-slate-700 transition">
                  <div>
                    <div className="text-xs font-bold text-white">Smooth Brightness Transition (5s)</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Gradually increase or decrease brightness over 5 seconds instead of an abrupt jump.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={monCfg.smoothTransition}
                    onChange={(e) => updateMonCfg({ smoothTransition: e.target.checked })}
                    className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                </label>
              </div>
            )}
          </div>
            </>
          )}
        </>
      )}

      <MonitorProfilesModal
        isOpen={isProfilesModalOpen}
        onClose={() => setIsProfilesModalOpen(false)}
        profiles={monitorProfiles}
        monitors={monitors}
        onSaveProfiles={onSaveProfiles}
        onProfileApplied={loadMonitors}
        focusSaveInput={profilesFocusSave}
      />
    </div>
  );
};
