import { BrowserWindow, screen } from 'electron';
import { DisplayModeOption, DisplayMonitorInfo, MonitorColorSettings, MonitorProfile } from '../../src/types/game';
import { brightnessService } from './brightnessService';
import { nvidiaColorService } from './nvidiaColorService';

const DPI_TABLE = [100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500];

const DM_POSITION = 0x00000020;
const DM_DISPLAYORIENTATION = 0x00000080;
const DM_PELSWIDTH = 0x00080000;
const DM_PELSHEIGHT = 0x00100000;
const DM_DISPLAYFREQUENCY = 0x00400000;

const CDS_UPDATEREGISTRY = 0x00000001;
const CDS_SET_PRIMARY = 0x00000010;
const CDS_NORESET = 0x10000000;
const DISP_CHANGE_SUCCESSFUL = 0;
const ENUM_CURRENT_SETTINGS = 0xffffffff;
const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x00000001;
const DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004;

function fromU16(arr: number[]): string {
  let s = '';
  for (const c of arr) {
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
}

let cachedWinApi: any = undefined;

function getWinApi() {
  if (cachedWinApi !== undefined) return cachedWinApi;
  if (process.platform !== 'win32') {
    cachedWinApi = null;
    return null;
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');

  const DISPLAY_DEVICEW = koffi.struct('DM_DISPLAY_DEVICEW', {
    cb: 'uint32',
    DeviceName: koffi.array('uint16', 32),
    DeviceString: koffi.array('uint16', 128),
    StateFlags: 'uint32',
    DeviceID: koffi.array('uint16', 128),
    DeviceKey: koffi.array('uint16', 128),
  });

  const DEVMODEW = koffi.struct('DM_DEVMODEW', {
    dmDeviceName: koffi.array('uint16', 32),
    dmSpecVersion: 'uint16',
    dmDriverVersion: 'uint16',
    dmSize: 'uint16',
    dmDriverExtra: 'uint16',
    dmFields: 'uint32',
    dmPositionX: 'int32',
    dmPositionY: 'int32',
    dmDisplayOrientation: 'uint32',
    dmDisplayFixedOutput: 'uint32',
    dmColor: 'int16',
    dmDuplex: 'int16',
    dmYResolution: 'int16',
    dmTTOption: 'int16',
    dmCollate: 'int16',
    dmFormName: koffi.array('uint16', 32),
    dmLogPixels: 'uint16',
    dmBitsPerPel: 'uint32',
    dmPelsWidth: 'uint32',
    dmPelsHeight: 'uint32',
    dmDisplayFlags: 'uint32',
    dmDisplayFrequency: 'uint32',
    dmICMMethod: 'uint32',
    dmICMIntent: 'uint32',
    dmMediaType: 'uint32',
    dmDitherType: 'uint32',
    dmReserved1: 'uint32',
    dmReserved2: 'uint32',
    dmPanningWidth: 'uint32',
    dmPanningHeight: 'uint32',
  });

  const LUID = koffi.struct('DM_LUID', { LowPart: 'uint32', HighPart: 'int32' });
  const PATH_SRC = koffi.struct('DM_PATH_SRC', {
    adapterId: LUID,
    id: 'uint32',
    modeInfoIdx: 'uint32',
    statusFlags: 'uint32',
  });
  const PATH_TGT = koffi.struct('DM_PATH_TGT', {
    adapterId: LUID,
    id: 'uint32',
    modeInfoIdx: 'uint32',
    outputTechnology: 'uint32',
    rotation: 'uint32',
    scaling: 'uint32',
    refreshRateNumerator: 'uint32',
    refreshRateDenominator: 'uint32',
    scanLineOrdering: 'uint32',
    targetAvailable: 'bool',
    statusFlags: 'uint32',
  });
  const PATH_INFO = koffi.struct('DM_PATH_INFO', {
    sourceInfo: PATH_SRC,
    targetInfo: PATH_TGT,
    flags: 'uint32',
  });
  const MODE_INFO = koffi.struct('DM_MODE_INFO', {
    infoType: 'uint32',
    id: 'uint32',
    adapterId: LUID,
    modeInfo: koffi.array('uint8', 48),
  });
  const DEV_HEADER = koffi.struct('DM_DEV_HEADER', {
    type: 'int32',
    size: 'uint32',
    adapterId: LUID,
    id: 'uint32',
  });
  const SRC_NAME = koffi.struct('DM_SRC_NAME', {
    header: DEV_HEADER,
    viewGdiDeviceName: koffi.array('uint16', 32),
  });
  const TGT_NAME = koffi.struct('DM_TGT_NAME', {
    header: DEV_HEADER,
    flags: 'uint32',
    outputTechnology: 'uint32',
    edidManufactureId: 'uint16',
    edidProductCodeId: 'uint16',
    connectorInstance: 'uint32',
    monitorFriendlyDeviceName: koffi.array('uint16', 64),
    monitorDevicePath: koffi.array('uint16', 128),
  });
  const DPI_GET = koffi.struct('DM_DPI_GET', {
    header: DEV_HEADER,
    minScaleRel: 'int32',
    curScaleRel: 'int32',
    maxScaleRel: 'int32',
  });
  const DPI_SET = koffi.struct('DM_DPI_SET', {
    header: DEV_HEADER,
    scaleRel: 'int32',
  });
  const HDR_GET = koffi.struct('DM_HDR_GET', {
    header: DEV_HEADER,
    value: 'uint32',
    colorEncoding: 'int32',
    bitsPerColorChannel: 'int32',
  });
  const HDR_SET = koffi.struct('DM_HDR_SET', {
    header: DEV_HEADER,
    value: 'uint32',
  });

  cachedWinApi = {
    koffi,
    DISPLAY_DEVICEW,
    DEVMODEW,
    SRC_NAME,
    TGT_NAME,
    DPI_GET,
    DPI_SET,
    HDR_GET,
    HDR_SET,
    EnumDisplayDevicesW: user32.func(
      'bool __stdcall EnumDisplayDevicesW(str16 lpDevice, uint32 iDevNum, _Inout_ DM_DISPLAY_DEVICEW* lpDisplayDevice, uint32 dwFlags)'
    ),
    EnumDisplaySettingsW: user32.func(
      'bool __stdcall EnumDisplaySettingsW(str16 lpszDeviceName, uint32 iModeNum, _Inout_ DM_DEVMODEW* lpDevMode)'
    ),
    ChangeDisplaySettingsExW: user32.func(
      'int32 __stdcall ChangeDisplaySettingsExW(str16 lpszDeviceName, DM_DEVMODEW* lpDevMode, void* hwnd, uint32 dwflags, void* lParam)'
    ),
    GetDisplayConfigBufferSizes: user32.func(
      'int32 __stdcall GetDisplayConfigBufferSizes(uint32 flags, _Out_ uint32* p, _Out_ uint32* m)'
    ),
    QueryDisplayConfig: user32.func(
      'int32 __stdcall QueryDisplayConfig(uint32 flags, _Inout_ uint32* p, _Out_ DM_PATH_INFO* paths, _Inout_ uint32* m, _Out_ DM_MODE_INFO* modes, void* top)'
    ),
    SetDisplayConfig: user32.func(
      'int32 __stdcall SetDisplayConfig(uint32 numPathArrayElements, DM_PATH_INFO* pathArray, uint32 numModeInfoArrayElements, DM_MODE_INFO* modeInfoArray, uint32 flags)'
    ),
    GetSrcName: user32.func('int32 __stdcall DisplayConfigGetDeviceInfo(_Inout_ DM_SRC_NAME* pkt)'),
    GetTgtName: user32.func('int32 __stdcall DisplayConfigGetDeviceInfo(_Inout_ DM_TGT_NAME* pkt)'),
    GetDpi: user32.func('int32 __stdcall DisplayConfigGetDeviceInfo(_Inout_ DM_DPI_GET* pkt)'),
    SetDpi: user32.func('int32 __stdcall DisplayConfigSetDeviceInfo(DM_DPI_SET* pkt)'),
    GetHdr: user32.func('int32 __stdcall DisplayConfigGetDeviceInfo(_Inout_ DM_HDR_GET* pkt)'),
    SetHdr: user32.func('int32 __stdcall DisplayConfigSetDeviceInfo(DM_HDR_SET* pkt)'),
  };
  return cachedWinApi;
}

function makeEmptyDevMode(api: any) {
  return {
    dmDeviceName: new Array(32).fill(0),
    dmSpecVersion: 0,
    dmDriverVersion: 0,
    dmSize: api.koffi.sizeof(api.DEVMODEW),
    dmDriverExtra: 0,
    dmFields: 0,
    dmPositionX: 0,
    dmPositionY: 0,
    dmDisplayOrientation: 0,
    dmDisplayFixedOutput: 0,
    dmColor: 0,
    dmDuplex: 0,
    dmYResolution: 0,
    dmTTOption: 0,
    dmCollate: 0,
    dmFormName: new Array(32).fill(0),
    dmLogPixels: 0,
    dmBitsPerPel: 0,
    dmPelsWidth: 0,
    dmPelsHeight: 0,
    dmDisplayFlags: 0,
    dmDisplayFrequency: 0,
    dmICMMethod: 0,
    dmICMIntent: 0,
    dmMediaType: 0,
    dmDitherType: 0,
    dmReserved1: 0,
    dmReserved2: 0,
    dmPanningWidth: 0,
    dmPanningHeight: 0,
  };
}

function queryActivePaths(api: any) {
  const pCnt = [0];
  const mCnt = [0];
  if (api.GetDisplayConfigBufferSizes(2, pCnt, mCnt) !== 0 || pCnt[0] === 0) return [];
  const paths = Array.from({ length: pCnt[0] }, () => ({}));
  const modes = Array.from({ length: mCnt[0] }, () => ({}));
  if (api.QueryDisplayConfig(2, pCnt, paths, mCnt, modes, null) !== 0) return [];
  return paths.slice(0, pCnt[0]);
}

function queryAllPaths(api: any) {
  const pCnt = [0];
  const mCnt = [0];
  if (api.GetDisplayConfigBufferSizes(1, pCnt, mCnt) !== 0 || pCnt[0] === 0) return [];
  const paths = Array.from({ length: pCnt[0] }, () => ({}));
  const modes = Array.from({ length: mCnt[0] }, () => ({}));
  if (api.QueryDisplayConfig(1, pCnt, paths, mCnt, modes, null) !== 0) return [];
  return paths.slice(0, pCnt[0]);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function findMatchingMonitorProfile(
  monitors: DisplayMonitorInfo[],
  profiles: MonitorProfile[]
): MonitorProfile | null {
  if (!monitors || monitors.length === 0 || !profiles || profiles.length === 0) return null;

  const activeLive = monitors.filter((m) => m.active);

  for (const profile of profiles) {
    const activeEntries = profile.monitors.filter((e) => e.active);
    if (activeEntries.length !== activeLive.length) continue;

    let allMatch = true;
    for (const entry of activeEntries) {
      const live =
        activeLive.find((m) => m.devicePath.toLowerCase() === entry.devicePath.toLowerCase()) ||
        activeLive.find((m) => m.friendlyName.toLowerCase() === entry.friendlyName.toLowerCase());

      if (!live) {
        allMatch = false;
        break;
      }

      if (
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

    if (allMatch) return profile;
  }

  return null;
}

export class DisplayManagerService {
  private lastMonitorsSnapshot: DisplayMonitorInfo[] = [];

  public getCachedActiveProfileId(profiles: MonitorProfile[]): string | null {
    return findMatchingMonitorProfile(this.lastMonitorsSnapshot, profiles)?.id || null;
  }

  public async getMonitors(): Promise<DisplayMonitorInfo[]> {
    const api = getWinApi();
    if (!api) return [];

    const brightnessMap = await brightnessService.readAllMonitors().catch(() => ({} as any));
    const paths = queryActivePaths(api);

    // Build DisplayConfig lookup by GDI device name (\\.\DISPLAY1)
    const dcMap = new Map<
      string,
      {
        friendlyName: string;
        devicePath: string;
        targetId: number;
        dpiScale: number;
        availableDpiScales: number[];
        hdrSupported: boolean;
        hdrEnabled: boolean;
      }
    >();

    for (const p of paths as any[]) {
      const src = {
        header: {
          type: 1,
          size: api.koffi.sizeof(api.SRC_NAME),
          adapterId: p.sourceInfo.adapterId,
          id: p.sourceInfo.id,
        },
        viewGdiDeviceName: new Array(32).fill(0),
      };
      if (api.GetSrcName(src) !== 0) continue;
      const gdiName = fromU16(src.viewGdiDeviceName);
      if (!gdiName) continue;

      const tgt = {
        header: {
          type: 2,
          size: api.koffi.sizeof(api.TGT_NAME),
          adapterId: p.targetInfo.adapterId,
          id: p.targetInfo.id,
        },
        flags: 0,
        outputTechnology: 0,
        edidManufactureId: 0,
        edidProductCodeId: 0,
        connectorInstance: 0,
        monitorFriendlyDeviceName: new Array(64).fill(0),
        monitorDevicePath: new Array(128).fill(0),
      };
      api.GetTgtName(tgt);
      const friendlyName = fromU16(tgt.monitorFriendlyDeviceName);
      const devicePath = fromU16(tgt.monitorDevicePath);

      const dpi = {
        header: {
          type: -3,
          size: api.koffi.sizeof(api.DPI_GET),
          adapterId: p.sourceInfo.adapterId,
          id: p.sourceInfo.id,
        },
        minScaleRel: 0,
        curScaleRel: 0,
        maxScaleRel: 0,
      };
      let dpiScale = 100;
      let availableDpiScales = [100, 125, 150, 175, 200];
      if (api.GetDpi(dpi) === 0) {
        const minIdx = Math.max(0, -dpi.minScaleRel);
        const curIdx = Math.max(0, Math.min(DPI_TABLE.length - 1, minIdx + dpi.curScaleRel));
        const maxCount = Math.max(1, dpi.maxScaleRel - dpi.minScaleRel + 1);
        dpiScale = DPI_TABLE[curIdx] || 100;
        availableDpiScales = DPI_TABLE.slice(0, Math.min(DPI_TABLE.length, maxCount));
      }

      const hdr = {
        header: {
          type: 9,
          size: api.koffi.sizeof(api.HDR_GET),
          adapterId: p.targetInfo.adapterId,
          id: p.targetInfo.id,
        },
        value: 0,
        colorEncoding: 0,
        bitsPerColorChannel: 0,
      };
      let hdrSupported = false;
      let hdrEnabled = false;
      if (api.GetHdr(hdr) === 0) {
        hdrSupported = (hdr.value & 0x1) !== 0;
        hdrEnabled = (hdr.value & 0x2) !== 0;
      }

      dcMap.set(gdiName.toLowerCase(), {
        friendlyName,
        devicePath,
        targetId: p.targetInfo.id,
        dpiScale,
        availableDpiScales,
        hdrSupported,
        hdrEnabled,
      });
    }

    const result: DisplayMonitorInfo[] = [];
    for (let i = 0; i < 16; i++) {
      const dd = {
        cb: api.koffi.sizeof(api.DISPLAY_DEVICEW),
        DeviceName: new Array(32).fill(0),
        DeviceString: new Array(128).fill(0),
        StateFlags: 0,
        DeviceID: new Array(128).fill(0),
        DeviceKey: new Array(128).fill(0),
      };
      if (!api.EnumDisplayDevicesW(null, i, dd, 0)) break;
      if ((dd.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) === 0) continue;

      const devName = fromU16(dd.DeviceName);
      const adapterName = fromU16(dd.DeviceString);
      const primary = (dd.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) !== 0;

      const monDev = {
        cb: api.koffi.sizeof(api.DISPLAY_DEVICEW),
        DeviceName: new Array(32).fill(0),
        DeviceString: new Array(128).fill(0),
        StateFlags: 0,
        DeviceID: new Array(128).fill(0),
        DeviceKey: new Array(128).fill(0),
      };
      api.EnumDisplayDevicesW(devName, 0, monDev, 0);
      const gdiMonitorName = fromU16(monDev.DeviceString);

      const curDm = makeEmptyDevMode(api);
      if (!api.EnumDisplaySettingsW(devName, ENUM_CURRENT_SETTINGS, curDm)) continue;

      // Enumerate supported modes
      const resMap = new Map<string, Set<number>>();
      for (let m = 0; m < 1024; m++) {
        const modeDm = makeEmptyDevMode(api);
        if (!api.EnumDisplaySettingsW(devName, m, modeDm)) break;
        if (modeDm.dmBitsPerPel !== 32 || modeDm.dmPelsWidth < 800 || modeDm.dmPelsHeight < 600) continue;
        const key = `${modeDm.dmPelsWidth}x${modeDm.dmPelsHeight}`;
        if (!resMap.has(key)) resMap.set(key, new Set<number>());
        if (modeDm.dmDisplayFrequency > 0) {
          resMap.get(key)!.add(modeDm.dmDisplayFrequency);
        }
      }

      const availableModes: DisplayModeOption[] = Array.from(resMap.entries())
        .map(([key, hzSet]) => {
          const [w, h] = key.split('x').map(Number);
          return {
            width: w,
            height: h,
            refreshRates: Array.from(hzSet).sort((a, b) => b - a),
          };
        })
        .sort((a, b) => b.width * b.height - a.width * a.height || b.width - a.width);

      const dc = dcMap.get(devName.toLowerCase());
      const bInfo = brightnessMap[devName];
      const displayNumMatch = devName.match(/(\d+)$/);
      const displayIndex = displayNumMatch ? Number(displayNumMatch[1]) : result.length + 1;

      result.push({
        id: devName,
        index: displayIndex,
        devicePath: dc?.devicePath || devName,
        targetId: dc?.targetId || displayIndex,
        active: true,
        friendlyName: dc?.friendlyName || gdiMonitorName || `Display ${displayIndex}`,
        adapterName,
        primary,
        bounds: {
          x: curDm.dmPositionX,
          y: curDm.dmPositionY,
          width: curDm.dmPelsWidth,
          height: curDm.dmPelsHeight,
        },
        currentWidth: curDm.dmPelsWidth,
        currentHeight: curDm.dmPelsHeight,
        currentRefreshRate: curDm.dmDisplayFrequency,
        orientation: (curDm.dmDisplayOrientation % 4) as 0 | 1 | 2 | 3,
        dpiScale: dc?.dpiScale || 100,
        availableDpiScales: dc?.availableDpiScales || [100, 125, 150, 175, 200],
        availableModes,
        hdrSupported: dc?.hdrSupported ?? false,
        hdrEnabled: dc?.hdrEnabled ?? false,
        brightnessSupported: bInfo?.supported ?? false,
        brightness: bInfo?.brightness ?? 50,
        brightnessMethod: bInfo?.method ?? 'none',
        color: nvidiaColorService.getColorSettings(devName, dc?.devicePath),
      });
    }

    // Also include physically connected but currently disabled displays via QDC_ALL_PATHS
    const activeDevicePaths = new Set(result.map((r) => r.devicePath.toLowerCase()));
    const seenDisabled = new Set<string>();
    const allPaths = queryAllPaths(api);
    let nextDisabledIdx = result.reduce((max, m) => Math.max(max, m.index), 0) + 1;

    for (const p of allPaths as any[]) {
      if (!p.targetInfo?.targetAvailable) continue;
      if ((p.flags & 1) !== 0) continue; // active path

      const tgt = {
        header: {
          type: 2,
          size: api.koffi.sizeof(api.TGT_NAME),
          adapterId: p.targetInfo.adapterId,
          id: p.targetInfo.id,
        },
        flags: 0,
        outputTechnology: 0,
        edidManufactureId: 0,
        edidProductCodeId: 0,
        connectorInstance: 0,
        monitorFriendlyDeviceName: new Array(64).fill(0),
        monitorDevicePath: new Array(128).fill(0),
      };
      api.GetTgtName(tgt);
      const devPath = fromU16(tgt.monitorDevicePath);
      if (!devPath) continue;
      const lower = devPath.toLowerCase();
      if (activeDevicePaths.has(lower) || seenDisabled.has(lower)) continue;
      seenDisabled.add(lower);

      const friendly = fromU16(tgt.monitorFriendlyDeviceName) || `Display ${nextDisabledIdx}`;
      result.push({
        id: `disabled:${devPath}`,
        index: nextDisabledIdx++,
        devicePath: devPath,
        targetId: p.targetInfo.id,
        active: false,
        friendlyName: friendly,
        adapterName: 'Disconnected from Desktop',
        primary: false,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        currentWidth: 1920,
        currentHeight: 1080,
        currentRefreshRate: 60,
        orientation: 0,
        dpiScale: 100,
        availableDpiScales: [100, 125, 150, 175, 200],
        availableModes: [{ width: 1920, height: 1080, refreshRates: [60] }],
        hdrSupported: false,
        hdrEnabled: false,
        brightnessSupported: false,
        brightness: 50,
        brightnessMethod: 'none',
      });
    }

    const sorted = result.sort((a, b) => Number(b.active) - Number(a.active) || a.index - b.index);
    this.lastMonitorsSnapshot = sorted;
    return sorted;
  }

  public applyMode(
    deviceName: string,
    opts: { width: number; height: number; refreshRate: number; orientation: 0 | 1 | 2 | 3 }
  ): { success: boolean; message?: string } {
    const api = getWinApi();
    if (!api) return { success: false, message: 'Windows Display API unavailable' };

    const dm = makeEmptyDevMode(api);
    if (!api.EnumDisplaySettingsW(deviceName, ENUM_CURRENT_SETTINGS, dm)) {
      return { success: false, message: 'Failed to read current display settings' };
    }

    const wasPortrait = dm.dmDisplayOrientation === 1 || dm.dmDisplayOrientation === 3;
    const isPortrait = opts.orientation === 1 || opts.orientation === 3;
    let targetW = opts.width;
    let targetH = opts.height;
    if (wasPortrait !== isPortrait && targetW > targetH && isPortrait) {
      [targetW, targetH] = [targetH, targetW];
    }

    dm.dmPelsWidth = targetW;
    dm.dmPelsHeight = targetH;
    dm.dmDisplayFrequency = opts.refreshRate;
    dm.dmDisplayOrientation = opts.orientation;
    dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY | DM_DISPLAYORIENTATION;

    const code = api.ChangeDisplaySettingsExW(deviceName, dm, null, CDS_UPDATEREGISTRY, null);
    if (code === DISP_CHANGE_SUCCESSFUL) {
      return { success: true };
    }
    return { success: false, message: `Windows returned error code ${code}` };
  }

  public setPrimary(deviceName: string): { success: boolean; message?: string } {
    const api = getWinApi();
    if (!api) return { success: false, message: 'Windows Display API unavailable' };

    const targetDm = makeEmptyDevMode(api);
    if (!api.EnumDisplaySettingsW(deviceName, ENUM_CURRENT_SETTINGS, targetDm)) {
      return { success: false, message: 'Display not found' };
    }

    const offsetX = targetDm.dmPositionX;
    const offsetY = targetDm.dmPositionY;

    for (let i = 0; i < 16; i++) {
      const dd = {
        cb: api.koffi.sizeof(api.DISPLAY_DEVICEW),
        DeviceName: new Array(32).fill(0),
        DeviceString: new Array(128).fill(0),
        StateFlags: 0,
        DeviceID: new Array(128).fill(0),
        DeviceKey: new Array(128).fill(0),
      };
      if (!api.EnumDisplayDevicesW(null, i, dd, 0)) break;
      if ((dd.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) === 0) continue;

      const devName = fromU16(dd.DeviceName);
      const dm = makeEmptyDevMode(api);
      if (!api.EnumDisplaySettingsW(devName, ENUM_CURRENT_SETTINGS, dm)) continue;

      dm.dmPositionX -= offsetX;
      dm.dmPositionY -= offsetY;
      dm.dmFields = DM_POSITION;

      const flags =
        devName.toLowerCase() === deviceName.toLowerCase()
          ? CDS_SET_PRIMARY | CDS_UPDATEREGISTRY | CDS_NORESET
          : CDS_UPDATEREGISTRY | CDS_NORESET;
      api.ChangeDisplaySettingsExW(devName, dm, null, flags, null);
    }

    const code = api.ChangeDisplaySettingsExW(null, null, null, 0, null);
    return code === DISP_CHANGE_SUCCESSFUL
      ? { success: true }
      : { success: false, message: `Failed to set primary display (code ${code})` };
  }

  public applyLayout(positions: Array<{ id: string; x: number; y: number }>): { success: boolean; message?: string } {
    const api = getWinApi();
    if (!api) return { success: false, message: 'Windows Display API unavailable' };

    for (const pos of positions) {
      const dm = makeEmptyDevMode(api);
      if (!api.EnumDisplaySettingsW(pos.id, ENUM_CURRENT_SETTINGS, dm)) continue;
      dm.dmPositionX = Math.round(pos.x);
      dm.dmPositionY = Math.round(pos.y);
      dm.dmFields = DM_POSITION;
      api.ChangeDisplaySettingsExW(pos.id, dm, null, CDS_UPDATEREGISTRY | CDS_NORESET, null);
    }

    const code = api.ChangeDisplaySettingsExW(null, null, null, 0, null);
    return code === DISP_CHANGE_SUCCESSFUL
      ? { success: true }
      : { success: false, message: `Failed to apply display layout (code ${code})` };
  }

  public setDpiScale(deviceName: string, scalePercent: number): { success: boolean; message?: string } {
    const api = getWinApi();
    if (!api) return { success: false, message: 'Windows Display API unavailable' };

    const paths = queryActivePaths(api);
    for (const p of paths as any[]) {
      const src = {
        header: {
          type: 1,
          size: api.koffi.sizeof(api.SRC_NAME),
          adapterId: p.sourceInfo.adapterId,
          id: p.sourceInfo.id,
        },
        viewGdiDeviceName: new Array(32).fill(0),
      };
      if (api.GetSrcName(src) !== 0) continue;
      if (fromU16(src.viewGdiDeviceName).toLowerCase() !== deviceName.toLowerCase()) continue;

      const dpiGet = {
        header: {
          type: -3,
          size: api.koffi.sizeof(api.DPI_GET),
          adapterId: p.sourceInfo.adapterId,
          id: p.sourceInfo.id,
        },
        minScaleRel: 0,
        curScaleRel: 0,
        maxScaleRel: 0,
      };
      if (api.GetDpi(dpiGet) !== 0) {
        return { success: false, message: 'Unable to query DPI range for this monitor' };
      }

      const targetIdx = DPI_TABLE.indexOf(scalePercent);
      if (targetIdx < 0) {
        return { success: false, message: `Unsupported DPI scale ${scalePercent}%` };
      }

      const scaleRel = targetIdx + dpiGet.minScaleRel;
      const dpiSet = {
        header: {
          type: -4,
          size: api.koffi.sizeof(api.DPI_SET),
          adapterId: p.sourceInfo.adapterId,
          id: p.sourceInfo.id,
        },
        scaleRel,
      };
      const res = api.SetDpi(dpiSet);
      return res === 0
        ? { success: true }
        : { success: false, message: `Windows DPI change returned code ${res}` };
    }

    return { success: false, message: 'Monitor path not found' };
  }

  public setMonitorHdr(deviceName: string, enable: boolean): { success: boolean; enabled: boolean } {
    const api = getWinApi();
    if (!api) return { success: false, enabled: false };

    const paths = queryActivePaths(api);
    for (const p of paths as any[]) {
      const src = {
        header: {
          type: 1,
          size: api.koffi.sizeof(api.SRC_NAME),
          adapterId: p.sourceInfo.adapterId,
          id: p.sourceInfo.id,
        },
        viewGdiDeviceName: new Array(32).fill(0),
      };
      if (api.GetSrcName(src) !== 0) continue;
      if (fromU16(src.viewGdiDeviceName).toLowerCase() !== deviceName.toLowerCase()) continue;

      const setPkt = {
        header: {
          type: 10,
          size: api.koffi.sizeof(api.HDR_SET),
          adapterId: p.targetInfo.adapterId,
          id: p.targetInfo.id,
        },
        value: enable ? 1 : 0,
      };
      const res = api.SetHdr(setPkt);
      return { success: res === 0, enabled: res === 0 ? enable : !enable };
    }
    return { success: false, enabled: false };
  }

  public async identifyDisplays(): Promise<void> {
    const monitors = await this.getMonitors();
    const electronDisplays = screen.getAllDisplays();

    const overlays: BrowserWindow[] = [];
    for (let i = 0; i < electronDisplays.length; i++) {
      const ed = electronDisplays[i];
      const matched =
        monitors.find((m) => m.bounds.x === ed.bounds.x && m.bounds.y === ed.bounds.y) || monitors[i];
      const labelNum = matched ? matched.index : i + 1;
      const labelName = matched ? matched.friendlyName : `Display ${labelNum}`;

      const win = new BrowserWindow({
        width: 180,
        height: 150,
        x: Math.round(ed.bounds.x + 48),
        y: Math.round(ed.bounds.y + ed.bounds.height - 210),
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        hasShadow: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false },
      });
      win.setIgnoreMouseEvents(true);
      const html = `
        <html><body style="margin:0;background:transparent;display:flex;align-items:center;justify-content:center;font-family:Segoe UI,sans-serif;overflow:hidden;">
          <div style="width:170px;height:140px;background:rgba(15,23,42,0.94);border:2px solid #3b82f6;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:white;box-shadow:0 10px 30px rgba(0,0,0,0.6);">
            <div style="font-size:56px;font-weight:800;line-height:1;color:#60a5fa;">${labelNum}</div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:6px;max-width:145px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${labelName}</div>
          </div>
        </body></html>
      `;
      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      overlays.push(win);
    }

    setTimeout(() => {
      for (const w of overlays) {
        try {
          if (!w.isDestroyed()) w.close();
        } catch {}
      }
    }, 2500);
  }

  private getTargetDevicePath(api: any, pathInfo: any): string {
    const tgt = {
      header: {
        type: 2,
        size: api.koffi.sizeof(api.TGT_NAME),
        adapterId: pathInfo.targetInfo.adapterId,
        id: pathInfo.targetInfo.id,
      },
      flags: 0,
      outputTechnology: 0,
      edidManufactureId: 0,
      edidProductCodeId: 0,
      connectorInstance: 0,
      monitorFriendlyDeviceName: new Array(64).fill(0),
      monitorDevicePath: new Array(128).fill(0),
    };
    api.GetTgtName(tgt);
    return fromU16(tgt.monitorDevicePath);
  }

  private applyActiveTargetPaths(desiredDevicePaths: string[]): { success: boolean; message?: string } {
    const api = getWinApi();
    if (!api) return { success: false, message: 'Windows Display API unavailable' };
    if (desiredDevicePaths.length === 0) {
      return { success: false, message: 'At least one display must remain active.' };
    }

    const allPaths = queryAllPaths(api) as any[];
    const pathsByDevPath = new Map<string, any[]>();

    for (const p of allPaths) {
      if (!p.targetInfo?.targetAvailable) continue;
      const devPath = this.getTargetDevicePath(api, p);
      if (!devPath) continue;
      const key = devPath.toLowerCase();
      if (!pathsByDevPath.has(key)) pathsByDevPath.set(key, []);
      pathsByDevPath.get(key)!.push(p);
    }

    const usedSourceKeys = new Set<string>();
    const chosenPaths: any[] = [];

    for (const rawDevPath of desiredDevicePaths) {
      const candidates = pathsByDevPath.get(rawDevPath.toLowerCase()) || [];
      if (candidates.length === 0) continue;

      // Prefer a candidate whose sourceId isn't taken yet on that adapter
      let picked =
        candidates.find((c) => {
          const sk = `${c.sourceInfo.adapterId.LowPart}:${c.sourceInfo.adapterId.HighPart}:${c.sourceInfo.id}`;
          return !usedSourceKeys.has(sk);
        }) || candidates[0];

      const cloned = JSON.parse(JSON.stringify(picked));
      const sk = `${cloned.sourceInfo.adapterId.LowPart}:${cloned.sourceInfo.adapterId.HighPart}:${cloned.sourceInfo.id}`;
      if (usedSourceKeys.has(sk)) {
        // Assign next free source id on this adapter
        for (let sid = 0; sid < 16; sid++) {
          const testSk = `${cloned.sourceInfo.adapterId.LowPart}:${cloned.sourceInfo.adapterId.HighPart}:${sid}`;
          if (!usedSourceKeys.has(testSk)) {
            cloned.sourceInfo.id = sid;
            break;
          }
        }
      }
      const finalSk = `${cloned.sourceInfo.adapterId.LowPart}:${cloned.sourceInfo.adapterId.HighPart}:${cloned.sourceInfo.id}`;
      usedSourceKeys.add(finalSk);

      cloned.flags = (cloned.flags || 0) | 1; // DISPLAYCONFIG_PATH_ACTIVE
      cloned.sourceInfo.modeInfoIdx = 0xffffffff;
      cloned.targetInfo.modeInfoIdx = 0xffffffff;
      chosenPaths.push(cloned);
    }

    if (chosenPaths.length === 0) {
      return { success: false, message: 'No matching connected displays found.' };
    }

    // SDC_APPLY (0x80) | SDC_USE_SUPPLIED_DISPLAY_CONFIG (0x20) | SDC_SAVE_TO_DATABASE (0x200) | SDC_ALLOW_CHANGES (0x400)
    const flags = 0x80 | 0x20 | 0x200 | 0x400;
    const res = api.SetDisplayConfig(chosenPaths.length, chosenPaths, 0, null, flags);
    if (res === 0) return { success: true };
    return { success: false, message: `SetDisplayConfig returned error code ${res}` };
  }

  public async setDisplayActive(devicePath: string, enable: boolean): Promise<{ success: boolean; message?: string }> {
    const current = await this.getMonitors();
    const activePaths = current.filter((m) => m.active).map((m) => m.devicePath);
    const lowerTarget = devicePath.toLowerCase();

    let nextActive: string[];
    if (enable) {
      if (activePaths.some((p) => p.toLowerCase() === lowerTarget)) {
        return { success: true };
      }
      nextActive = [...activePaths, devicePath];
    } else {
      nextActive = activePaths.filter((p) => p.toLowerCase() !== lowerTarget);
      if (nextActive.length === 0) {
        return { success: false, message: 'Cannot disable the last active display.' };
      }
    }

    const res = this.applyActiveTargetPaths(nextActive);
    if (res.success) {
      await sleepMs(1500);
    }
    return res;
  }

  public async applyProfile(profile: MonitorProfile): Promise<{ success: boolean; message?: string }> {
    const api = getWinApi();
    if (!api) return { success: false, message: 'Windows Display API unavailable' };

    const activeEntries = profile.monitors.filter((m) => m.active);
    if (activeEntries.length === 0) {
      return { success: false, message: 'Profile has no active displays.' };
    }

    // 1. Activate/deactivate the exact set of monitors in the profile
    const current = await this.getMonitors();
    const desiredPaths = activeEntries
      .map((e) => {
        const byPath = current.find((m) => m.devicePath.toLowerCase() === e.devicePath.toLowerCase());
        if (byPath) return byPath.devicePath;
        const byName = current.find((m) => m.friendlyName.toLowerCase() === e.friendlyName.toLowerCase());
        return byName ? byName.devicePath : e.devicePath;
      })
      .filter(Boolean);

    const currentActiveSet = new Set(current.filter((m) => m.active).map((m) => m.devicePath.toLowerCase()));
    const desiredActiveSet = new Set(desiredPaths.map((p) => p.toLowerCase()));
    const topologyChanged =
      currentActiveSet.size !== desiredActiveSet.size ||
      Array.from(desiredActiveSet).some((p) => !currentActiveSet.has(p));

    if (topologyChanged) {
      const topoRes = this.applyActiveTargetPaths(desiredPaths);
      if (!topoRes.success) return topoRes;
      // Generous wait for HDMI/DP handshakes when waking TVs or secondary monitors
      await sleepMs(1800);
    }

    // 2. Re-read newly active GDI device names (\\.\DISPLAY1, \\.\DISPLAY2...)
    const updatedMonitors = await this.getMonitors();
    const activeUpdated = updatedMonitors.filter((m) => m.active);

    // 3. Apply resolution, refresh, orientation, position, and primary flag in one atomic GDI commit
    for (const entry of activeEntries) {
      const mon =
        activeUpdated.find((m) => m.devicePath.toLowerCase() === entry.devicePath.toLowerCase()) ||
        activeUpdated.find((m) => m.friendlyName.toLowerCase() === entry.friendlyName.toLowerCase());
      if (!mon) continue;

      const dm = makeEmptyDevMode(api);
      if (!api.EnumDisplaySettingsW(mon.id, ENUM_CURRENT_SETTINGS, dm)) continue;

      dm.dmPositionX = Math.round(entry.x);
      dm.dmPositionY = Math.round(entry.y);
      dm.dmPelsWidth = entry.width;
      dm.dmPelsHeight = entry.height;
      dm.dmDisplayFrequency = entry.refreshRate;
      dm.dmDisplayOrientation = entry.orientation;
      dm.dmFields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY | DM_DISPLAYORIENTATION;

      const flags = entry.primary
        ? CDS_SET_PRIMARY | CDS_UPDATEREGISTRY | CDS_NORESET
        : CDS_UPDATEREGISTRY | CDS_NORESET;
      api.ChangeDisplaySettingsExW(mon.id, dm, null, flags, null);
    }

    api.ChangeDisplaySettingsExW(null, null, null, 0, null);
    await sleepMs(750);

    // 4. Apply DPI, HDR, and Brightness per monitor
    for (const entry of activeEntries) {
      const mon =
        activeUpdated.find((m) => m.devicePath.toLowerCase() === entry.devicePath.toLowerCase()) ||
        activeUpdated.find((m) => m.friendlyName.toLowerCase() === entry.friendlyName.toLowerCase());
      if (!mon) continue;

      if (entry.dpiScale && mon.dpiScale !== entry.dpiScale) {
        this.setDpiScale(mon.id, entry.dpiScale);
      }
      if (mon.hdrSupported && mon.hdrEnabled !== entry.hdrEnabled) {
        this.setMonitorHdr(mon.id, entry.hdrEnabled);
        await sleepMs(700);
      }
      if (typeof entry.brightness === 'number' && mon.brightnessSupported) {
        await brightnessService.setBrightness(entry.brightness, false, mon.id);
      }
      if (entry.color?.supported && mon.color?.supported) {
        nvidiaColorService.setColorSettings(mon.id, entry.color);
      }
    }

    return { success: true };
  }

  public async reapplySavedColors(savedColors?: Record<string, MonitorColorSettings>): Promise<void> {
    if (!savedColors || Object.keys(savedColors).length === 0) return;
    const monitors = await this.getMonitors();
    for (const mon of monitors) {
      if (!mon.active || !mon.color?.supported) continue;
      const target = savedColors[mon.devicePath];
      if (!target || !target.supported) continue;
      nvidiaColorService.setColorSettings(mon.id, target);
    }
  }
}

export const displayManagerService = new DisplayManagerService();
