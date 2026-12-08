import React, { useEffect, useRef, useState } from 'react';
import { Sun, Monitor, Settings, ExternalLink, Moon } from 'lucide-react';
import { BrightnessStatus, DisplayMonitorInfo, LauncherSettings } from '../types/game';

export const TrayBrightnessPopup: React.FC = () => {
  const [monitors, setMonitors] = useState<DisplayMonitorInfo[]>([]);
  const [selectedMonitorId, setSelectedMonitorId] = useState<string>('');
  const [status, setStatus] = useState<BrightnessStatus>({
    supported: true,
    brightness: 50,
    min: 0,
    max: 100,
    method: 'ddc',
    monitors: 1,
  });
  const [sliderValue, setSliderValue] = useState<number>(50);
  const [settings, setSettings] = useState<LauncherSettings | null>(null);
  const debounceRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    const load = async () => {
      try {
        if (window.api?.getDisplayMonitors) {
          const rawList = await window.api.getDisplayMonitors();
          const list = (rawList || []).filter((m) => m.active);
          setMonitors(list);
          const supportedFirst = list.find((m) => m.brightnessSupported) || list[0];
          if (supportedFirst) {
            setSelectedMonitorId(supportedFirst.id);
            setSliderValue(supportedFirst.brightness);
          }
        }
        if (window.api?.getBrightnessStatus) {
          const s = await window.api.getBrightnessStatus();
          setStatus(s);
          if (!selectedMonitorId) setSliderValue(s.brightness);
        }
        if (window.api?.getSettings) {
          const cfg = await window.api.getSettings();
          setSettings(cfg);
        }
      } catch {}
    };
    load();

    const unsubBrightness = window.api?.onBrightnessChanged?.((next) => {
      setStatus(next);
      if (!isDraggingRef.current) {
        const pm = selectedMonitorId ? next.perMonitor?.[selectedMonitorId] : undefined;
        setSliderValue(pm ? pm.brightness : next.brightness);
      }
    });

    const unsubSettings = window.api?.onSettingsUpdated?.((cfg) => {
      setSettings(cfg);
    });

    return () => {
      if (unsubBrightness) unsubBrightness();
      if (unsubSettings) unsubSettings();
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [selectedMonitorId]);

  const activeMonitor = monitors.find((m) => m.id === selectedMonitorId) || monitors[0];
  const isSupported = activeMonitor ? activeMonitor.brightnessSupported : status.supported;

  const handleSelectMonitor = (m: DisplayMonitorInfo) => {
    setSelectedMonitorId(m.id);
    const pm = status.perMonitor?.[m.id];
    setSliderValue(pm ? pm.brightness : m.brightness);
  };

  const handleSliderChange = (val: number) => {
    isDraggingRef.current = true;
    setSliderValue(val);

    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
    }
    debounceRef.current = window.setTimeout(async () => {
      try {
        if (window.api?.setBrightness) {
          const updated = await window.api.setBrightness(val, false, selectedMonitorId || undefined);
          setStatus(updated);
        }
      } finally {
        isDraggingRef.current = false;
      }
    }, 55);
  };

  const handleOpenSettings = () => {
    window.api?.openSettingsWindow?.('display');
  };

  const handleOpenMain = () => {
    window.api?.openMainWindowFromTray?.();
  };

  const perMonCfg =
    selectedMonitorId && settings?.brightness?.perMonitor?.[selectedMonitorId]
      ? settings.brightness.perMonitor[selectedMonitorId]
      : settings?.brightness;
  const autoMode = perMonCfg?.autoMode || 'off';
  const pmStatus = selectedMonitorId ? status.perMonitor?.[selectedMonitorId] : undefined;

  return (
    <div className="h-screen w-screen bg-slate-950 text-slate-100 border border-slate-700/80 p-4 flex flex-col justify-between select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0">
            <Sun className="w-4 h-4 text-blue-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xs font-bold text-white leading-tight truncate">
              {activeMonitor ? `Display ${activeMonitor.index} • ${activeMonitor.friendlyName}` : 'Display Brightness'}
            </h1>
            <p className="text-[10px] text-slate-400 leading-tight">
              {isSupported
                ? `${(activeMonitor?.brightnessMethod || status.method).toUpperCase()} Hardware Control`
                : 'No DDC/CI or WMI support'}
            </p>
          </div>
        </div>
        <span className="text-sm font-extrabold font-mono text-blue-400 bg-slate-900 px-2 py-0.5 rounded-md border border-slate-800 shrink-0">
          {sliderValue}%
        </span>
      </div>

      {/* Multi-Monitor Switcher (only shown if 2+ displays) */}
      {monitors.length > 1 && (
        <div className="flex items-center gap-1 overflow-x-auto py-0.5">
          {monitors.map((m) => (
            <button
              key={m.id}
              onClick={() => handleSelectMonitor(m)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition cursor-pointer shrink-0 ${
                m.id === selectedMonitorId
                  ? 'bg-blue-600/25 border-blue-500/50 text-blue-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {m.index} • {m.friendlyName}
            </button>
          ))}
        </div>
      )}

      {/* Brightness Slider */}
      <div className="my-1">
        <div className="flex items-center gap-2.5">
          <Moon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <input
            type="range"
            min={0}
            max={100}
            value={sliderValue}
            disabled={!isSupported}
            onChange={(e) => handleSliderChange(Number(e.target.value))}
            className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:opacity-40"
          />
          <Sun className="w-4 h-4 text-blue-400 shrink-0" />
        </div>
      </div>

      {/* Footer: Auto Status & Quick Actions */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/90">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold text-slate-300 truncate">
            {autoMode === 'off'
              ? 'Manual Control'
              : autoMode === 'schedule'
              ? `Schedule • ${(pmStatus?.activePeriod || status.activePeriod) === 'night' ? 'Night' : 'Day'}`
              : `Sun Position • ${(pmStatus?.activePeriod || status.activePeriod) === 'night' ? 'Night' : 'Day'}`}
          </div>
          {(pmStatus?.nextChangeLabel || status.nextChangeLabel) && autoMode !== 'off' && (
            <div className="text-[9px] text-slate-500 truncate">
              {pmStatus?.nextChangeLabel || status.nextChangeLabel}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={handleOpenSettings}
            title="Display Settings"
            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-700/80 transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleOpenMain}
            title="Open Aegis Hub"
            className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
          >
            <Monitor className="w-3 h-3" />
            <span>Open App</span>
            <ExternalLink className="w-2.5 h-2.5 opacity-75" />
          </button>
        </div>
      </div>
    </div>
  );
};
