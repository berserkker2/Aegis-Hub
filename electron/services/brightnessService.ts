import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import http from 'http';
import https from 'https';
import { execFile } from 'child_process';
import {
  BrightnessSettings,
  BrightnessStatus,
  LauncherSettings,
  PerMonitorBrightnessSettings,
} from '../../src/types/game';

interface DdcApi {
  koffi: any;
  MonitorEnumProc: any;
  EnumDisplayMonitors: any;
  GetMonitorInfoW: any;
  GetNumberOfPhysicalMonitorsFromHMONITOR: any;
  GetPhysicalMonitorsFromHMONITOR: any;
  DestroyPhysicalMonitors: any;
  GetMonitorBrightness: any;
  SetMonitorBrightness: any;
}

interface AcquiredDdcMonitor {
  deviceName: string; // e.g. "\\\\.\\DISPLAY1"
  hPhysicalMonitor: any;
  min: number;
  max: number;
  cur: number;
}

let cachedDdcApi: DdcApi | null | undefined = undefined;

function fromU16(arr: number[]): string {
  let s = '';
  for (const c of arr) {
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function getDdcApi(): DdcApi | null {
  if (cachedDdcApi !== undefined) return cachedDdcApi;
  if (process.platform !== 'win32') {
    cachedDdcApi = null;
    return null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const dxva2 = koffi.load('dxva2.dll');

    const RECT = koffi.struct('RECT_B', {
      left: 'int32',
      top: 'int32',
      right: 'int32',
      bottom: 'int32',
    });

    const MONITORINFOEXW = koffi.struct('MONITORINFOEXW_B', {
      cbSize: 'uint32',
      rcMonitor: RECT,
      rcWork: RECT,
      dwFlags: 'uint32',
      szDevice: koffi.array('uint16', 32),
    });

    const PHYSICAL_MONITOR = koffi.struct('PHYSICAL_MONITOR_B', {
      hPhysicalMonitor: 'void*',
      szPhysicalMonitorDescription: koffi.array('uint16', 128),
    });

    const MonitorEnumProc = koffi.proto(
      'bool __stdcall MonitorEnumProc_B(void* hMonitor, void* hdcMonitor, void* lprcMonitor, intptr_t dwData)'
    );
    const EnumDisplayMonitors = user32.func(
      'bool __stdcall EnumDisplayMonitors(void* hdc, void* lprcClip, MonitorEnumProc_B* lpfnEnum, intptr_t dwData)'
    );
    const GetMonitorInfoW = user32.func(
      'bool __stdcall GetMonitorInfoW(void* hMonitor, _Inout_ MONITORINFOEXW_B* lpmi)'
    );
    const GetNumberOfPhysicalMonitorsFromHMONITOR = dxva2.func(
      'bool __stdcall GetNumberOfPhysicalMonitorsFromHMONITOR(void* hMonitor, _Out_ uint32* pdwNumberOfPhysicalMonitors)'
    );
    const GetPhysicalMonitorsFromHMONITOR = dxva2.func(
      'bool __stdcall GetPhysicalMonitorsFromHMONITOR(void* hMonitor, uint32 dwPhysicalMonitorArraySize, _Out_ PHYSICAL_MONITOR_B* pPhysicalMonitorArray)'
    );
    const DestroyPhysicalMonitors = dxva2.func(
      'bool __stdcall DestroyPhysicalMonitors(uint32 dwPhysicalMonitorArraySize, PHYSICAL_MONITOR_B* pPhysicalMonitorArray)'
    );
    const GetMonitorBrightness = dxva2.func(
      'bool __stdcall GetMonitorBrightness(void* hMonitor, _Out_ uint32* pdwMin, _Out_ uint32* pdwCur, _Out_ uint32* pdwMax)'
    );
    const SetMonitorBrightness = dxva2.func(
      'bool __stdcall SetMonitorBrightness(void* hMonitor, uint32 dwNewBrightness)'
    );

    cachedDdcApi = {
      koffi,
      MonitorEnumProc,
      EnumDisplayMonitors,
      GetMonitorInfoW,
      GetNumberOfPhysicalMonitorsFromHMONITOR,
      GetPhysicalMonitorsFromHMONITOR,
      DestroyPhysicalMonitors,
      GetMonitorBrightness,
      SetMonitorBrightness,
    };
    return cachedDdcApi;
  } catch (err) {
    console.warn('[BrightnessService] Failed to initialize koffi DDC/CI bindings:', err);
    cachedDdcApi = null;
    return null;
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function parseHHMMToMinutes(hhmm?: string, fallbackMinutes = 480): number {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return fallbackMinutes;
  const [hStr, mStr] = hhmm.split(':');
  const h = Math.min(23, Math.max(0, Number(hStr)));
  const m = Math.min(59, Math.max(0, Number(mStr)));
  return h * 60 + m;
}

/**
 * Offline NOAA solar equation to compute local Sunrise & Sunset in minutes since midnight.
 */
export function calculateSunTimes(
  date: Date,
  latitude: number,
  longitude: number
): { sunriseMinutes: number; sunsetMinutes: number; sunrise: string; sunset: string } {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;

  const startOfYear = new Date(date.getFullYear(), 0, 0);
  const diff = date.getTime() - startOfYear.getTime();
  const dayOfYear = Math.floor(diff / 86400000);

  const tzOffsetHours = -date.getTimezoneOffset() / 60;
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);

  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const latRad = latitude * rad;
  const zenith = 90.833 * rad;

  let cosHa = Math.cos(zenith) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl);
  cosHa = Math.max(-1, Math.min(1, cosHa));
  const haDeg = Math.acos(cosHa) * deg;

  const sunriseMinutes = Math.round(720 - 4 * (longitude + haDeg) - eqTime + tzOffsetHours * 60);
  const sunsetMinutes = Math.round(720 - 4 * (longitude - haDeg) - eqTime + tzOffsetHours * 60);

  const normSunrise = ((sunriseMinutes % 1440) + 1440) % 1440;
  const normSunset = ((sunsetMinutes % 1440) + 1440) % 1440;

  return {
    sunriseMinutes: normSunrise,
    sunsetMinutes: normSunset,
    sunrise: formatMinutesToHHMM(normSunrise),
    sunset: formatMinutesToHHMM(normSunset),
  };
}

export class BrightnessService {
  private schedulerTimer: NodeJS.Timeout | null = null;
  private lastAppliedPeriodByMonitor = new Map<string, 'day' | 'night' | null>();
  private fadeTokens = new Map<string, number>();
  private perMonitorCache: Record<
    string,
    { supported: boolean; brightness: number; method: 'ddc' | 'wmi' | 'none' }
  > = {};
  private cachedStatus: BrightnessStatus = {
    supported: false,
    brightness: 50,
    min: 0,
    max: 100,
    method: 'none',
    monitors: 0,
    perMonitor: {},
  };
  private getSettingsFn: (() => LauncherSettings) | null = null;
  private onChangedFn: ((status: BrightnessStatus) => void) | null = null;

  constructor() {
    try {
      const dataDir = app.getPath('userData');
      for (const file of ['aegis-brightness-helper.exe', 'aegis-brightness-helper.cs']) {
        const full = path.join(dataDir, file);
        if (fs.existsSync(full)) fs.unlinkSync(full);
      }
    } catch {}
  }

  private async withDdcMonitors<T>(
    fn: (api: DdcApi, monitors: AcquiredDdcMonitor[]) => Promise<T>,
    targetMonitorId?: string
  ): Promise<T | null> {
    const api = getDdcApi();
    if (!api) return null;

    const hMonitors: any[] = [];
    const cb = api.koffi.register((hMon: any) => {
      hMonitors.push(hMon);
      return true;
    }, api.koffi.pointer(api.MonitorEnumProc));

    try {
      api.EnumDisplayMonitors(null, null, cb, 0);
    } finally {
      api.koffi.unregister(cb);
    }

    const acquiredBatches: Array<{ count: number; mons: any[] }> = [];
    const validMonitors: AcquiredDdcMonitor[] = [];

    try {
      for (let mIdx = 0; mIdx < hMonitors.length; mIdx++) {
        const hMon = hMonitors[mIdx];
        let deviceName = `\\\\.\\DISPLAY${mIdx + 1}`;
        try {
          const mi = {
            cbSize: 104, // sizeof(MONITORINFOEXW) = 40 + 64
            rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 },
            rcWork: { left: 0, top: 0, right: 0, bottom: 0 },
            dwFlags: 0,
            szDevice: new Array(32).fill(0),
          };
          if (api.GetMonitorInfoW(hMon, mi)) {
            const parsed = fromU16(mi.szDevice);
            if (parsed) deviceName = parsed;
          }
        } catch {}

        if (targetMonitorId && deviceName.toLowerCase() !== targetMonitorId.toLowerCase()) {
          continue;
        }

        const countOut = [0];
        if (!api.GetNumberOfPhysicalMonitorsFromHMONITOR(hMon, countOut) || countOut[0] <= 0) {
          continue;
        }
        const count = countOut[0];
        const mons = Array.from({ length: count }, () => ({
          hPhysicalMonitor: null,
          szPhysicalMonitorDescription: new Array(128).fill(0),
        }));
        if (!api.GetPhysicalMonitorsFromHMONITOR(hMon, count, mons)) {
          continue;
        }
        acquiredBatches.push({ count, mons });

        for (let i = 0; i < count; i++) {
          const handle = mons[i].hPhysicalMonitor;
          const min = [0];
          const cur = [0];
          const max = [0];
          let ok = false;

          for (let attempt = 0; attempt < 4; attempt++) {
            ok = api.GetMonitorBrightness(handle, min, cur, max);
            if (ok && max[0] > min[0]) break;
            if (attempt < 3) await sleepMs(60);
          }

          if (ok && max[0] > min[0]) {
            validMonitors.push({
              deviceName,
              hPhysicalMonitor: handle,
              min: min[0],
              max: max[0],
              cur: cur[0],
            });
          }
        }
      }

      if (validMonitors.length === 0) return null;
      return await fn(api, validMonitors);
    } finally {
      for (const batch of acquiredBatches) {
        try {
          api.DestroyPhysicalMonitors(batch.count, batch.mons);
        } catch {}
      }
    }
  }

  private async getWmiBrightness(): Promise<number | null> {
    if (process.platform !== 'win32') return null;
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty CurrentBrightness)',
        ],
        { windowsHide: true, timeout: 4000 },
        (err, stdout) => {
          if (err || !stdout) return resolve(null);
          const n = Number(stdout.trim());
          resolve(Number.isFinite(n) ? n : null);
        }
      );
    });
  }

  private async setWmiBrightness(pct: number): Promise<boolean> {
    if (process.platform !== 'win32') return false;
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1; if ($m) { Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]${clamped} } | Out-Null; 'OK' }`,
        ],
        { windowsHide: true, timeout: 4000 },
        (err, stdout) => {
          resolve(!err && stdout.trim() === 'OK');
        }
      );
    });
  }

  private getMonitorSettings(
    bSettings?: BrightnessSettings,
    monitorId?: string
  ): PerMonitorBrightnessSettings | undefined {
    if (!bSettings) return undefined;
    if (monitorId && bSettings.perMonitor && bSettings.perMonitor[monitorId]) {
      return bSettings.perMonitor[monitorId];
    }
    return bSettings;
  }

  private enrichStatus(base: BrightnessStatus, monitorId?: string): BrightnessStatus {
    const bSettings = this.getSettingsFn?.().brightness;
    const perMonSettings = this.getMonitorSettings(bSettings, monitorId);
    const evalRes = this.evaluateSchedule(perMonSettings);

    const enrichedPerMon: NonNullable<BrightnessStatus['perMonitor']> = {};
    for (const [id, info] of Object.entries(this.perMonitorCache)) {
      const mEval = this.evaluateSchedule(this.getMonitorSettings(bSettings, id));
      enrichedPerMon[id] = {
        ...info,
        activePeriod: mEval.period,
        nextChangeLabel: mEval.nextChangeLabel,
      };
    }

    return {
      ...base,
      monitorId,
      activePeriod: evalRes.period,
      nextChangeLabel: evalRes.nextChangeLabel,
      perMonitor: enrichedPerMon,
    };
  }

  public async readAllMonitors(): Promise<
    Record<string, { supported: boolean; brightness: number; method: 'ddc' | 'wmi' | 'none' }>
  > {
    const ddcRes = await this.withDdcMonitors(async (_api, monitors) => {
      const map: Record<string, { supported: boolean; brightness: number; method: 'ddc' | 'wmi' | 'none' }> = {};
      for (const m of monitors) {
        const pct = Math.max(0, Math.min(100, Math.round(((m.cur - m.min) / (m.max - m.min)) * 100)));
        map[m.deviceName] = { supported: true, brightness: pct, method: 'ddc' };
      }
      return map;
    });

    if (ddcRes && Object.keys(ddcRes).length > 0) {
      this.perMonitorCache = { ...this.perMonitorCache, ...ddcRes };
      const firstId = Object.keys(ddcRes)[0];
      this.cachedStatus = {
        supported: true,
        brightness: ddcRes[firstId].brightness,
        min: 0,
        max: 100,
        method: 'ddc',
        monitors: Object.keys(ddcRes).length,
        perMonitor: ddcRes,
      };
      return this.perMonitorCache;
    }

    const wmi = await this.getWmiBrightness();
    if (wmi !== null) {
      const pct = Math.max(0, Math.min(100, Math.round(wmi)));
      this.perMonitorCache['\\\\.\\DISPLAY1'] = { supported: true, brightness: pct, method: 'wmi' };
      this.cachedStatus = {
        supported: true,
        brightness: pct,
        min: 0,
        max: 100,
        method: 'wmi',
        monitors: 1,
        perMonitor: this.perMonitorCache,
      };
      return this.perMonitorCache;
    }

    return this.perMonitorCache;
  }

  private async readMonitorRaw(monitorId?: string): Promise<BrightnessStatus> {
    const all = await this.readAllMonitors();
    if (monitorId && all[monitorId]) {
      return {
        supported: all[monitorId].supported,
        brightness: all[monitorId].brightness,
        min: 0,
        max: 100,
        method: all[monitorId].method,
        monitors: Object.keys(all).length || 1,
        monitorId,
        perMonitor: all,
      };
    }
    return this.cachedStatus;
  }

  private async writeMonitorRaw(pct: number, monitorId?: string): Promise<BrightnessStatus> {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));

    if (this.cachedStatus.method === 'wmi') {
      const ok = await this.setWmiBrightness(clamped);
      if (ok) {
        const id = monitorId || '\\\\.\\DISPLAY1';
        this.perMonitorCache[id] = { supported: true, brightness: clamped, method: 'wmi' };
        this.cachedStatus = {
          ...this.cachedStatus,
          supported: true,
          brightness: clamped,
          perMonitor: this.perMonitorCache,
        };
      }
      return this.cachedStatus;
    }

    const ddcRes = await this.withDdcMonitors(async (api, monitors) => {
      let anySuccess = false;
      for (const m of monitors) {
        const raw = Math.round(m.min + (clamped / 100) * (m.max - m.min));
        let ok = false;
        for (let attempt = 0; attempt < 4; attempt++) {
          ok = api.SetMonitorBrightness(m.hPhysicalMonitor, raw);
          if (ok) break;
          if (attempt < 3) await sleepMs(50);
        }
        if (ok) {
          anySuccess = true;
          this.perMonitorCache[m.deviceName] = { supported: true, brightness: clamped, method: 'ddc' };
        }
      }
      if (!anySuccess) return null;
      const firstId = monitorId || monitors[0].deviceName;
      return {
        supported: true,
        brightness: clamped,
        min: 0,
        max: 100,
        method: 'ddc' as const,
        monitors: Object.keys(this.perMonitorCache).length || monitors.length,
        monitorId: firstId,
        perMonitor: this.perMonitorCache,
      };
    }, monitorId);

    if (ddcRes) {
      this.cachedStatus = ddcRes;
      return ddcRes;
    }

    const wmiOk = await this.setWmiBrightness(clamped);
    if (wmiOk) {
      const id = monitorId || '\\\\.\\DISPLAY1';
      this.perMonitorCache[id] = { supported: true, brightness: clamped, method: 'wmi' };
      this.cachedStatus = {
        supported: true,
        brightness: clamped,
        min: 0,
        max: 100,
        method: 'wmi',
        monitors: 1,
        monitorId: id,
        perMonitor: this.perMonitorCache,
      };
      return this.cachedStatus;
    }

    return this.cachedStatus;
  }

  public evaluateSchedule(settings?: PerMonitorBrightnessSettings): {
    period: 'day' | 'night' | null;
    targetBrightness: number | null;
    nextChangeLabel?: string;
  } {
    if (!settings || settings.autoMode === 'off') {
      return { period: null, targetBrightness: null };
    }

    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();

    let dayMin = parseHHMMToMinutes(settings.dayStartTime, 8 * 60);
    let nightMin = parseHHMMToMinutes(settings.nightStartTime, 20 * 60);

    if (settings.autoMode === 'sun') {
      if (typeof settings.latitude !== 'number' || typeof settings.longitude !== 'number') {
        return { period: null, targetBrightness: null, nextChangeLabel: 'Set location for Sun mode' };
      }
      const sun = calculateSunTimes(now, settings.latitude, settings.longitude);
      dayMin = (((sun.sunriseMinutes + (settings.sunriseOffsetMinutes || 0)) % 1440) + 1440) % 1440;
      nightMin = (((sun.sunsetMinutes + (settings.sunsetOffsetMinutes || 0)) % 1440) + 1440) % 1440;
    }

    let isDay = true;
    if (dayMin < nightMin) {
      isDay = nowMin >= dayMin && nowMin < nightMin;
    } else if (dayMin > nightMin) {
      isDay = nowMin >= dayMin || nowMin < nightMin;
    }

    const period = isDay ? 'day' : 'night';
    const targetBrightness = isDay ? settings.dayBrightness : settings.nightBrightness;
    const nextChangeLabel = isDay
      ? `Night (${settings.nightBrightness}%) at ${formatMinutesToHHMM(nightMin)}`
      : `Day (${settings.dayBrightness}%) at ${formatMinutesToHHMM(dayMin)}`;

    return { period, targetBrightness, nextChangeLabel };
  }

  public async getStatus(monitorId?: string): Promise<BrightnessStatus> {
    const status = await this.readMonitorRaw(monitorId);
    return this.enrichStatus(status, monitorId);
  }

  public async setBrightness(value: number, smooth = false, monitorId?: string): Promise<BrightnessStatus> {
    const clamped = Math.max(0, Math.min(100, Math.round(value)));
    const tokenKey = monitorId || '__all__';
    const myToken = (this.fadeTokens.get(tokenKey) || 0) + 1;
    this.fadeTokens.set(tokenKey, myToken);

    let finalStatus: BrightnessStatus;
    if (!smooth) {
      finalStatus = await this.writeMonitorRaw(clamped, monitorId);
    } else {
      const current = await this.readMonitorRaw(monitorId);
      if (!current.supported || current.brightness === clamped) {
        finalStatus = current;
      } else {
        const fromPct = current.brightness;
        const steps = 20;
        const stepDelay = 250; // 20 * 250ms = 5 seconds
        finalStatus = current;
        for (let i = 1; i <= steps; i++) {
          if (this.fadeTokens.get(tokenKey) !== myToken) {
            return this.getStatus(monitorId);
          }
          const pct = Math.round(fromPct + ((clamped - fromPct) * i) / steps);
          finalStatus = await this.writeMonitorRaw(pct, monitorId);
          this.onChangedFn?.(this.enrichStatus(finalStatus, monitorId));
          if (i < steps) await sleepMs(stepDelay);
        }
      }
    }

    const enriched = this.enrichStatus(finalStatus, monitorId);
    this.onChangedFn?.(enriched);
    return enriched;
  }

  public async applySchedule(force = false): Promise<void> {
    const bSettings = this.getSettingsFn?.().brightness;
    if (!bSettings) return;

    if (force || Object.keys(this.perMonitorCache).length === 0) {
      await this.readAllMonitors().catch(() => {});
    }

    const perMonMap = bSettings.perMonitor || {};
    const monitorIds = Object.keys(this.perMonitorCache);

    if (monitorIds.length > 0 && Object.keys(perMonMap).length > 0) {
      await Promise.allSettled(
        monitorIds.map(async (id) => {
          const mSettings = perMonMap[id] || bSettings;
          if (!mSettings || mSettings.autoMode === 'off') {
            this.lastAppliedPeriodByMonitor.set(id, null);
            return;
          }
          const evalRes = this.evaluateSchedule(mSettings);
          if (!evalRes.period || evalRes.targetBrightness === null) return;
          if (!force && this.lastAppliedPeriodByMonitor.get(id) === evalRes.period) return;

          try {
            const res = await this.setBrightness(
              evalRes.targetBrightness,
              Boolean(mSettings.smoothTransition),
              id
            );
            if (res.supported) {
              this.lastAppliedPeriodByMonitor.set(id, evalRes.period);
            }
          } catch {}
        })
      );
      return;
    }

    if (bSettings.autoMode === 'off') {
      this.lastAppliedPeriodByMonitor.set('__all__', null);
      return;
    }

    const evalRes = this.evaluateSchedule(bSettings);
    if (!evalRes.period || evalRes.targetBrightness === null) return;
    if (!force && this.lastAppliedPeriodByMonitor.get('__all__') === evalRes.period) return;

    try {
      const res = await this.setBrightness(
        evalRes.targetBrightness,
        Boolean(bSettings.smoothTransition)
      );
      if (res.supported) {
        this.lastAppliedPeriodByMonitor.set('__all__', evalRes.period);
      }
    } catch {}
  }

  public startScheduler(
    getSettings: () => LauncherSettings,
    onBrightnessChanged: (status: BrightnessStatus) => void
  ): void {
    this.getSettingsFn = getSettings;
    this.onChangedFn = onBrightnessChanged;

    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
    }

    setTimeout(async () => {
      await this.readAllMonitors().catch(() => {});
      await this.applySchedule(true).catch(() => {});
    }, 1500);

    this.schedulerTimer = setInterval(() => {
      this.applySchedule(false).catch(() => {});
    }, 30000);
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.fadeTokens.clear();
  }

  public async detectLocation(): Promise<{ latitude: number; longitude: number; locationName: string } | null> {
    const fetchJson = (url: string): Promise<any> =>
      new Promise((resolve, reject) => {
        const client = url.startsWith('https') ? https : http;
        const req = client.get(url, { headers: { 'User-Agent': 'AegisHub/1.0' } }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(e);
            }
          });
        });
        req.on('error', reject);
        req.setTimeout(6000, () => {
          req.destroy();
          reject(new Error('Location timeout'));
        });
      });

    try {
      const data = await fetchJson('https://ipwho.is/');
      if (data && data.success !== false && typeof data.latitude === 'number' && typeof data.longitude === 'number') {
        const label = [data.city, data.country].filter(Boolean).join(', ') || 'Detected Location';
        return {
          latitude: Number(data.latitude.toFixed(4)),
          longitude: Number(data.longitude.toFixed(4)),
          locationName: label,
        };
      }
    } catch {}

    try {
      const data = await fetchJson('http://ip-api.com/json/?fields=status,city,country,lat,lon');
      if (data && data.status === 'success' && typeof data.lat === 'number' && typeof data.lon === 'number') {
        const label = [data.city, data.country].filter(Boolean).join(', ') || 'Detected Location';
        return {
          latitude: Number(data.lat.toFixed(4)),
          longitude: Number(data.lon.toFixed(4)),
          locationName: label,
        };
      }
    } catch {}

    return null;
  }
}

export const brightnessService = new BrightnessService();
