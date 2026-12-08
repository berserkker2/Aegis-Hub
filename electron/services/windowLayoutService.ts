interface SavedWindowPlacement {
  hwnd: number | bigint;
  placement: Buffer;
}

interface Win32WindowBindings {
  GetTopWindow: (hwnd: number | bigint) => number | bigint;
  GetWindow: (hwnd: number | bigint, uCmd: number) => number | bigint;
  IsWindow: (hwnd: number | bigint) => boolean;
  IsWindowVisible: (hwnd: number | bigint) => boolean;
  GetWindowTextLengthW: (hwnd: number | bigint) => number;
  GetWindowLongW: (hwnd: number | bigint, nIndex: number) => number;
  GetWindowThreadProcessId: (hwnd: number | bigint, outPid: number[]) => number;
  GetClassNameW: (hwnd: number | bigint, buf: Buffer, maxCount: number) => number;
  GetWindowPlacement: (hwnd: number | bigint, wp: Buffer) => boolean;
  SetWindowPlacement: (hwnd: number | bigint, wp: Buffer) => boolean;
  DwmGetWindowAttribute?: (
    hwnd: number | bigint,
    attr: number,
    outVal: number[],
    cb: number
  ) => number;
}

const SKIP_WINDOW_CLASSES = new Set([
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'Progman',
  'WorkerW',
  'Windows.UI.Core.CoreWindow',
]);

let cachedBindings: Win32WindowBindings | null | undefined = undefined;

function getBindings(): Win32WindowBindings | null {
  if (cachedBindings !== undefined) return cachedBindings;
  if (process.platform !== 'win32') {
    cachedBindings = null;
    return null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    let DwmGetWindowAttribute: Win32WindowBindings['DwmGetWindowAttribute'];
    try {
      const dwm = koffi.load('dwmapi.dll');
      DwmGetWindowAttribute = dwm.func(
        'long __stdcall DwmGetWindowAttribute(uintptr hwnd, uint32 dwAttribute, _Out_ uint32* pvAttribute, uint32 cbAttribute)'
      );
    } catch {
      DwmGetWindowAttribute = undefined;
    }

    cachedBindings = {
      GetTopWindow: user32.func('uintptr __stdcall GetTopWindow(uintptr hwnd)'),
      GetWindow: user32.func('uintptr __stdcall GetWindow(uintptr hwnd, uint32 uCmd)'),
      IsWindow: user32.func('bool __stdcall IsWindow(uintptr hwnd)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(uintptr hwnd)'),
      GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(uintptr hwnd)'),
      GetWindowLongW: user32.func('int32 __stdcall GetWindowLongW(uintptr hwnd, int nIndex)'),
      GetWindowThreadProcessId: user32.func(
        'uint32 __stdcall GetWindowThreadProcessId(uintptr hwnd, _Out_ uint32* lpdwProcessId)'
      ),
      GetClassNameW: user32.func(
        'int __stdcall GetClassNameW(uintptr hwnd, _Out_ uint8* lpClassName, int nMaxCount)'
      ),
      GetWindowPlacement: user32.func(
        'bool __stdcall GetWindowPlacement(uintptr hwnd, _Inout_ uint8* lpwndpl)'
      ),
      SetWindowPlacement: user32.func(
        'bool __stdcall SetWindowPlacement(uintptr hwnd, _In_ uint8* lpwndpl)'
      ),
      DwmGetWindowAttribute,
    };
    return cachedBindings;
  } catch {
    cachedBindings = null;
    return null;
  }
}

/**
 * Captures and restores top-level desktop window positions/sizes per monitor profile
 * so DPI scaling or resolution changes do not permanently resize open apps (e.g. Firefox).
 */
export class WindowLayoutService {
  private snapshots = new Map<string, SavedWindowPlacement[]>();

  public captureSnapshot(key: string): void {
    const api = getBindings();
    if (!api || !key) return;

    const captured: SavedWindowPlacement[] = [];
    const ownPid = process.pid;
    const clsBuf = Buffer.alloc(256);

    try {
      let hwnd = api.GetTopWindow(0);
      let guard = 0;
      while (hwnd && hwnd !== 0 && hwnd !== 0n && guard < 2000) {
        guard++;
        if (api.IsWindowVisible(hwnd) && api.GetWindowTextLengthW(hwnd) > 0) {
          const exStyle = api.GetWindowLongW(hwnd, -20); // GWL_EXSTYLE
          const isToolWindow = (exStyle & 0x00000080) !== 0; // WS_EX_TOOLWINDOW
          if (!isToolWindow) {
            const pid = [0];
            api.GetWindowThreadProcessId(hwnd, pid);
            if (pid[0] !== ownPid) {
              let cloaked = false;
              if (api.DwmGetWindowAttribute) {
                const c = [0];
                if (api.DwmGetWindowAttribute(hwnd, 14, c, 4) === 0 && c[0] !== 0) {
                  cloaked = true;
                }
              }
              if (!cloaked) {
                const clsLen = api.GetClassNameW(hwnd, clsBuf, 128);
                const clsName = clsLen > 0 ? clsBuf.subarray(0, clsLen * 2).toString('utf16le') : '';
                if (!SKIP_WINDOW_CLASSES.has(clsName)) {
                  const wp = Buffer.alloc(44);
                  wp.writeUInt32LE(44, 0);
                  if (api.GetWindowPlacement(hwnd, wp)) {
                    captured.push({ hwnd, placement: wp });
                  }
                }
              }
            }
          }
        }
        hwnd = api.GetWindow(hwnd, 2); // GW_HWNDNEXT
      }

      if (captured.length > 0) {
        this.snapshots.set(key, captured);
      }
    } catch (err) {
      console.warn('[WindowLayout] Failed to capture window snapshot:', err);
    }
  }

  public restoreSnapshot(key: string): number {
    const api = getBindings();
    if (!api || !key) return 0;

    const saved = this.snapshots.get(key);
    if (!saved || saved.length === 0) return 0;

    let restored = 0;
    try {
      for (const entry of saved) {
        if (!api.IsWindow(entry.hwnd) || !api.IsWindowVisible(entry.hwnd)) {
          continue;
        }
        const currentWp = Buffer.alloc(44);
        currentWp.writeUInt32LE(44, 0);
        if (api.GetWindowPlacement(entry.hwnd, currentWp)) {
          // Skip if showCmd + min/max/normal rects already match
          if (currentWp.subarray(8, 44).equals(entry.placement.subarray(8, 44))) {
            continue;
          }
        }
        if (api.SetWindowPlacement(entry.hwnd, entry.placement)) {
          restored++;
        }
      }
    } catch (err) {
      console.warn('[WindowLayout] Failed to restore window snapshot:', err);
    }
    return restored;
  }
}

export const windowLayoutService = new WindowLayoutService();
