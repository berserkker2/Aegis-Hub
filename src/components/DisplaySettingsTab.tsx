import React, { useEffect, useRef, useState } from 'react';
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
} from 'lucide-react';
import { BrightnessAutoMode, BrightnessSettings, BrightnessStatus } from '../types/game';

interface DisplaySettingsTabProps {
  brightness?: BrightnessSettings;
  onSaveBrightness: (next: BrightnessSettings) => void;
}

const DEFAULT_BRIGHTNESS: BrightnessSettings = {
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
}) => {
  const cfg: BrightnessSettings = { ...DEFAULT_BRIGHTNESS, ...(brightness || {}) };

  const [status, setStatus] = useState<BrightnessStatus>({
    supported: true,
    brightness: 50,
    min: 0,
    max: 100,
    method: 'ddc',
    monitors: 1,
  });
  const [liveSlider, setLiveSlider] = useState<number>(50);
  const [detectingLoc, setDetectingLoc] = useState(false);
  const [sunTimes, setSunTimes] = useState<{
    sunrise: string;
    sunset: string;
    sunriseMinutes: number;
    sunsetMinutes: number;
  } | null>(null);
  const debounceRef = useRef<number | null>(null);

  const loadStatus = async () => {
    if (!window.api?.getBrightnessStatus) return;
    try {
      const s = await window.api.getBrightnessStatus();
      setStatus(s);
      setLiveSlider(s.brightness);
    } catch {}
  };

  useEffect(() => {
    loadStatus();
    const unsub = window.api?.onBrightnessChanged?.((next) => {
      setStatus(next);
      setLiveSlider(next.brightness);
    });
    return () => {
      if (unsub) unsub();
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, []);

  useEffect(() => {
    if (
      cfg.autoMode === 'sun' &&
      typeof cfg.latitude === 'number' &&
      typeof cfg.longitude === 'number' &&
      window.api?.getSunTimes
    ) {
      window.api
        .getSunTimes(cfg.latitude, cfg.longitude)
        .then(setSunTimes)
        .catch(() => setSunTimes(null));
    } else {
      setSunTimes(null);
    }
  }, [cfg.autoMode, cfg.latitude, cfg.longitude]);

  const updateCfg = (patch: Partial<BrightnessSettings>) => {
    onSaveBrightness({ ...cfg, ...patch });
  };

  const handleManualSlider = (val: number) => {
    setLiveSlider(val);
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(async () => {
      if (window.api?.setBrightness) {
        const updated = await window.api.setBrightness(val, false);
        setStatus(updated);
      }
    }, 60);
  };

  const handleDetectLocation = async () => {
    if (!window.api?.detectLocation) return;
    setDetectingLoc(true);
    try {
      const loc = await window.api.detectLocation();
      if (loc) {
        updateCfg({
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
      {/* Live Monitor Brightness Control */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Monitor className="w-4 h-4 text-blue-400" />
              <span>Monitor Brightness Control</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Left-click the Aegis Hub tray icon anytime to adjust brightness quickly from the taskbar.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                status.supported
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                  : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
              }`}
            >
              {status.supported
                ? `${status.monitors} Display • ${status.method.toUpperCase()}`
                : 'Not Supported'}
            </span>
            <button
              type="button"
              onClick={loadStatus}
              title="Refresh monitor brightness"
              className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {!status.supported && (
          <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/30 flex items-center gap-2.5 text-xs text-amber-200">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              No DDC/CI or WMI brightness interface was detected. Make sure DDC/CI is enabled in your monitor OSD settings.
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
            disabled={!status.supported}
            onChange={(e) => handleManualSlider(Number(e.target.value))}
            className="flex-1 h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:opacity-40"
          />
          <Sun className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="w-12 text-right font-mono text-sm font-bold text-blue-400">{liveSlider}%</span>
        </div>
      </div>

      {/* Automatic Brightness Mode */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-5">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-blue-400" />
            <span>Automatic Brightness</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Automatically switch between Daytime and Nighttime brightness levels by schedule or sun position.
          </p>
        </div>

        {/* Mode Selector */}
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
            const active = cfg.autoMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => updateCfg({ autoMode: mode.id })}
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

        {/* Daytime & Nighttime Brightness Levels */}
        {cfg.autoMode !== 'off' && (
          <div className="space-y-4 pt-2 border-t border-slate-800/80">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Daytime Brightness */}
              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-blue-300 flex items-center gap-1.5">
                    <Sun className="w-3.5 h-3.5" />
                    <span>Daytime Brightness</span>
                  </label>
                  <span className="text-xs font-mono font-bold text-white">{cfg.dayBrightness}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={cfg.dayBrightness}
                  onChange={(e) => updateCfg({ dayBrightness: Number(e.target.value) })}
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500"
                />
              </div>

              {/* Nighttime Brightness */}
              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                    <Moon className="w-3.5 h-3.5" />
                    <span>Nighttime Brightness</span>
                  </label>
                  <span className="text-xs font-mono font-bold text-white">{cfg.nightBrightness}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={cfg.nightBrightness}
                  onChange={(e) => updateCfg({ nightBrightness: Number(e.target.value) })}
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-400"
                />
              </div>
            </div>

            {/* Custom Schedule Time Pickers */}
            {cfg.autoMode === 'schedule' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-slate-900/50 border border-slate-800">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Daytime Start (Increase Brightness)
                  </label>
                  <input
                    type="time"
                    value={cfg.dayStartTime}
                    onChange={(e) => updateCfg({ dayStartTime: e.target.value })}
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
                    value={cfg.nightStartTime}
                    onChange={(e) => updateCfg({ nightStartTime: e.target.value })}
                    style={{ colorScheme: 'dark' }}
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            )}

            {/* Sun Position Location & Dual Offsets */}
            {cfg.autoMode === 'sun' && (
              <div className="space-y-4 p-3.5 rounded-xl bg-slate-900/50 border border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-white flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Location: {cfg.locationName || 'Not set'}</span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {typeof cfg.latitude === 'number' && typeof cfg.longitude === 'number'
                        ? `Coordinates: ${cfg.latitude}, ${cfg.longitude}`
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

                {/* Manual Latitude / Longitude */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">Latitude</label>
                    <input
                      type="number"
                      step="0.0001"
                      value={cfg.latitude ?? ''}
                      onChange={(e) =>
                        updateCfg({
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
                      value={cfg.longitude ?? ''}
                      onChange={(e) =>
                        updateCfg({
                          longitude: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      placeholder="e.g. -9.1393"
                      className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                {/* Separate Sunrise & Sunset Offset Delays */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                        <Sunrise className="w-3.5 h-3.5" />
                        <span>Sunrise Delay / Offset</span>
                      </label>
                      <span className="text-[11px] font-mono text-slate-300">
                        {formatOffsetLabel(cfg.sunriseOffsetMinutes)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-120}
                      max={120}
                      step={5}
                      value={cfg.sunriseOffsetMinutes}
                      onChange={(e) => updateCfg({ sunriseOffsetMinutes: Number(e.target.value) })}
                      className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-400"
                    />
                    {sunTimes && (
                      <div className="text-[10px] text-slate-400">
                        Today&apos;s Sunrise: <span className="text-slate-200 font-mono">{sunTimes.sunrise}</span> → Effective:{' '}
                        <span className="text-amber-300 font-mono font-bold">
                          {formatMinutesWithOffset(sunTimes.sunriseMinutes, cfg.sunriseOffsetMinutes)}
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
                        {formatOffsetLabel(cfg.sunsetOffsetMinutes)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-120}
                      max={120}
                      step={5}
                      value={cfg.sunsetOffsetMinutes}
                      onChange={(e) => updateCfg({ sunsetOffsetMinutes: Number(e.target.value) })}
                      className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-400"
                    />
                    {sunTimes && (
                      <div className="text-[10px] text-slate-400">
                        Today&apos;s Sunset: <span className="text-slate-200 font-mono">{sunTimes.sunset}</span> → Effective:{' '}
                        <span className="text-indigo-300 font-mono font-bold">
                          {formatMinutesWithOffset(sunTimes.sunsetMinutes, cfg.sunsetOffsetMinutes)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Smooth 5-second Transition Toggle */}
            <label className="flex items-center justify-between p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 cursor-pointer hover:border-slate-700 transition">
              <div>
                <div className="text-xs font-bold text-white">Smooth Brightness Transition (5s)</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Gradually increase or decrease brightness over 5 seconds instead of an abrupt jump.
                </div>
              </div>
              <input
                type="checkbox"
                checked={cfg.smoothTransition}
                onChange={(e) => updateCfg({ smoothTransition: e.target.checked })}
                className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-blue-600 focus:ring-0 cursor-pointer"
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
};
