import {
  MonitorColorSettings,
  NvidiaColorDepth,
  NvidiaColorFormat,
  NvidiaDynamicRange,
} from '../../src/types/game';

interface NvApiBindings {
  GetDisplayIdByDisplayName: (name: string, outId: number[]) => number;
  DispColorControl: (displayId: number, buf: Buffer) => number;
}

let cachedNvApi: NvApiBindings | null | undefined = undefined;

function getNvApi(): NvApiBindings | null {
  if (cachedNvApi !== undefined) return cachedNvApi;
  if (process.platform !== 'win32') {
    cachedNvApi = null;
    return null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi');
    const nv = koffi.load('nvapi64.dll');
    const qi = nv.func('void* __cdecl nvapi_QueryInterface(uint32 id)');

    const bind = (id: number, ret: string, args: string[]) => {
      const ptr = qi(id);
      if (!ptr) throw new Error(`Missing NVAPI function 0x${id.toString(16)}`);
      return koffi.decode(ptr, koffi.proto('__cdecl', `nv_color_${id.toString(16)}`, ret, args));
    };

    const initialize = bind(0x0150e828, 'int32', []);
    if (initialize() !== 0) {
      cachedNvApi = null;
      return null;
    }

    const GetDisplayIdByDisplayName = bind(0xae457190, 'int32', ['str', '_Out_ uint32*']);
    const DispColorControl = bind(0x92f9d80d, 'int32', ['uint32', '_Inout_ uint8*']);

    cachedNvApi = { GetDisplayIdByDisplayName, DispColorControl };
    return cachedNvApi;
  } catch {
    cachedNvApi = null;
    return null;
  }
}

const FORMAT_TO_CODE: Record<NvidiaColorFormat, number> = {
  RGB: 0,
  YCbCr422: 1,
  YCbCr444: 2,
  YCbCr420: 3,
};

const CODE_TO_FORMAT: Record<number, NvidiaColorFormat> = {
  0: 'RGB',
  1: 'YCbCr422',
  2: 'YCbCr444',
  3: 'YCbCr420',
};

const BPC_TO_CODE: Record<NvidiaColorDepth, number> = {
  8: 2,
  10: 3,
  12: 4,
};

const CODE_TO_BPC: Record<number, NvidiaColorDepth> = {
  2: 8,
  3: 10,
  4: 12,
};

const RANGE_TO_CODE: Record<NvidiaDynamicRange, number> = {
  Full: 0,
  Limited: 1,
};

const CODE_TO_RANGE: Record<number, NvidiaDynamicRange> = {
  0: 'Full',
  1: 'Limited',
};

let cachedAdvApi: {
  RegOpenKeyExW: any;
  RegQueryValueExW: any;
  RegCloseKey: any;
} | null | undefined = undefined;

function getAdvApi() {
  if (cachedAdvApi !== undefined) return cachedAdvApi;
  if (process.platform !== 'win32') {
    cachedAdvApi = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi');
    const adv = koffi.load('advapi32.dll');
    cachedAdvApi = {
      RegOpenKeyExW: adv.func(
        'long __stdcall RegOpenKeyExW(uintptr hKey, str16 lpSubKey, uint32 ulOptions, uint32 samDesired, _Out_ uintptr* phkResult)'
      ),
      RegQueryValueExW: adv.func(
        'long __stdcall RegQueryValueExW(uintptr hKey, str16 lpValueName, uintptr lpReserved, _Out_ uint32* lpType, _Out_ uint8* lpData, _Inout_ uint32* lpcbData)'
      ),
      RegCloseKey: adv.func('long __stdcall RegCloseKey(uintptr hKey)'),
    };
    return cachedAdvApi;
  } catch {
    cachedAdvApi = null;
    return null;
  }
}

function getEdidMaxBpc(devicePath?: string): number | null {
  if (!devicePath) return null;
  // Example: \\?\DISPLAY#TCL3401#5&3e39414&7&UID45317#{e6f07b5f-...}
  const match = devicePath.match(/DISPLAY#([^#]+)#([^#]+)#/i);
  if (!match) return null;

  const adv = getAdvApi();
  if (!adv) return null;

  const subKey = `SYSTEM\\CurrentControlSet\\Enum\\DISPLAY\\${match[1]}\\${match[2]}\\Device Parameters`;
  const hKey = [0n];
  if (adv.RegOpenKeyExW(0x80000002n, subKey, 0, 0x20019, hKey) !== 0) {
    return null;
  }

  try {
    const type = [0];
    const data = Buffer.alloc(512);
    const sz = [512];
    if (adv.RegQueryValueExW(hKey[0], 'EDID', 0n, type, data, sz) !== 0 || sz[0] < 128) {
      return null;
    }
    const rev = data[19];
    const inputByte = data[20];
    // EDID 1.4+ digital input defines panel bit depth in bits 6..4 of byte 20
    if (rev >= 4 && (inputByte & 0x80) !== 0) {
      const bpcBits = (inputByte >> 4) & 0x07;
      const bpcMap: Record<number, number> = { 1: 6, 2: 8, 3: 10, 4: 12, 5: 14, 6: 16 };
      return bpcMap[bpcBits] ?? null;
    }
    return null;
  } finally {
    adv.RegCloseKey(hKey[0]);
  }
}

const NV_COLOR_CMD_GET = 1;
const NV_COLOR_CMD_SET = 2;
const NV_COLOR_CMD_IS_SUPPORTED_COLOR = 3;

function buildColorDataBuffer(
  cmd: number,
  opts?: {
    colorFormat?: NvidiaColorFormat;
    colorDepth?: NvidiaColorDepth;
    dynamicRange?: NvidiaDynamicRange;
    policy?: number;
  }
): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32LE((5 << 16) | 24, 0); // NV_COLOR_DATA_V5
  buf.writeUInt16LE(0, 4); // size
  buf.writeUInt16LE(cmd, 6); // cmd
  if (opts) {
    if (opts.colorFormat !== undefined) buf[8] = FORMAT_TO_CODE[opts.colorFormat] ?? 0;
    buf[9] = 0; // colorimetry: auto/default
    if (opts.dynamicRange !== undefined) buf[10] = RANGE_TO_CODE[opts.dynamicRange] ?? 0;
    if (opts.colorDepth !== undefined) buf.writeUInt32LE(BPC_TO_CODE[opts.colorDepth] ?? 2, 12);
    if (opts.policy !== undefined) buf.writeUInt32LE(opts.policy, 16);
  }
  return buf;
}

export class NvidiaColorService {
  private getSupportedColorDepths(
    nv: NvApiBindings,
    displayId: number,
    colorFormat: NvidiaColorFormat,
    dynamicRange: NvidiaDynamicRange,
    maxEdidBpc: number | null
  ): NvidiaColorDepth[] {
    const candidates: NvidiaColorDepth[] = [8, 10, 12];
    const supported: NvidiaColorDepth[] = [];

    for (const depth of candidates) {
      if (maxEdidBpc !== null && depth > maxEdidBpc) continue;
      const buf = buildColorDataBuffer(NV_COLOR_CMD_IS_SUPPORTED_COLOR, {
        colorFormat,
        colorDepth: depth,
        dynamicRange,
      });
      if (nv.DispColorControl(displayId, buf) === 0) {
        supported.push(depth);
      }
    }

    return supported.length > 0 ? supported : [8];
  }

  private getSupportedColorFormats(
    nv: NvApiBindings,
    displayId: number,
    colorDepth: NvidiaColorDepth
  ): NvidiaColorFormat[] {
    const candidates: NvidiaColorFormat[] = ['RGB', 'YCbCr444', 'YCbCr422', 'YCbCr420'];
    const supported: NvidiaColorFormat[] = [];

    for (const fmt of candidates) {
      // YCbCr only supports Limited dynamic range in NVAPI
      const rangesToTest: NvidiaDynamicRange[] = fmt === 'RGB' ? ['Full', 'Limited'] : ['Limited'];
      const isOk = rangesToTest.some((rng) => {
        const buf = buildColorDataBuffer(NV_COLOR_CMD_IS_SUPPORTED_COLOR, {
          colorFormat: fmt,
          colorDepth,
          dynamicRange: rng,
        });
        return nv.DispColorControl(displayId, buf) === 0;
      });
      if (isOk) supported.push(fmt);
    }

    return supported.length > 0 ? supported : ['RGB'];
  }

  public getColorSettings(gdiDeviceName: string, devicePath?: string): MonitorColorSettings {
    const fallback: MonitorColorSettings = {
      supported: false,
      colorFormat: 'RGB',
      colorDepth: 8,
      dynamicRange: 'Full',
    };

    const nv = getNvApi();
    if (!nv) return fallback;

    const dispId = [0];
    if (nv.GetDisplayIdByDisplayName(gdiDeviceName, dispId) !== 0 || !dispId[0]) {
      return fallback;
    }

    const buf = buildColorDataBuffer(NV_COLOR_CMD_GET);
    if (nv.DispColorControl(dispId[0], buf) !== 0) {
      return fallback;
    }

    const formatCode = buf[8];
    const rangeCode = buf[10];
    const bpcCode = buf.readUInt32LE(12);
    const colorFormat = CODE_TO_FORMAT[formatCode] || 'RGB';
    const dynamicRange = CODE_TO_RANGE[rangeCode] || 'Full';
    const colorDepth = CODE_TO_BPC[bpcCode] || 8;
    const maxEdidBpc = getEdidMaxBpc(devicePath);
    const supportedColorDepths = this.getSupportedColorDepths(
      nv,
      dispId[0],
      colorFormat,
      dynamicRange,
      maxEdidBpc
    );
    if (!supportedColorDepths.includes(colorDepth)) {
      supportedColorDepths.push(colorDepth);
      supportedColorDepths.sort((a, b) => a - b);
    }

    const supportedColorFormats = this.getSupportedColorFormats(nv, dispId[0], colorDepth);
    if (!supportedColorFormats.includes(colorFormat)) {
      supportedColorFormats.unshift(colorFormat);
    }

    return {
      supported: true,
      colorFormat,
      colorDepth,
      dynamicRange,
      supportedColorDepths,
      supportedColorFormats,
    };
  }

  public setColorSettings(
    gdiDeviceName: string,
    target: {
      colorFormat: NvidiaColorFormat;
      colorDepth: NvidiaColorDepth;
      dynamicRange: NvidiaDynamicRange;
    }
  ): { success: boolean; changed?: boolean; message?: string } {
    const nv = getNvApi();
    if (!nv) {
      return { success: false, message: 'NVIDIA NVAPI is not available on this system.' };
    }

    const dispId = [0];
    if (nv.GetDisplayIdByDisplayName(gdiDeviceName, dispId) !== 0 || !dispId[0]) {
      return { success: false, message: `Display ${gdiDeviceName} is not managed by an NVIDIA GPU.` };
    }

    // Check current state first to avoid unnecessary display mode reset / flicker
    const current = this.getColorSettings(gdiDeviceName);
    if (
      current.supported &&
      current.colorFormat === target.colorFormat &&
      current.colorDepth === target.colorDepth &&
      current.dynamicRange === target.dynamicRange
    ) {
      return { success: true, changed: false };
    }

    const buf = buildColorDataBuffer(NV_COLOR_CMD_SET, {
      colorFormat: target.colorFormat,
      colorDepth: target.colorDepth,
      dynamicRange: target.dynamicRange,
      policy: 0, // NV_COLOR_SELECTION_POLICY_USER (Use NVIDIA color settings)
    });

    const res = nv.DispColorControl(dispId[0], buf);
    if (res === 0) {
      return { success: true, changed: true };
    }

    return {
      success: false,
      message: `NVIDIA driver rejected ${target.colorDepth} bpc ${target.colorFormat} ${target.dynamicRange} at current refresh rate (code ${res}).`,
    };
  }
}

export const nvidiaColorService = new NvidiaColorService();
