import { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, screen, Tray, Menu, MenuItemConstructorOptions, nativeImage, powerMonitor, globalShortcut } from 'electron';
import path from 'path';
import fs from 'fs';
import { pathToFileURL } from 'url';
import { spawn, ChildProcess, execFile } from 'child_process';
import { LauncherStore } from './store';
import { scanEpicGames } from './scanners/epicScanner';
import { scanGogGames } from './scanners/gogScanner';
import { scanSteamGames } from './scanners/steamScanner';
import { scanWindowsRegistryGames } from './scanners/registryScanner';
import { scanXboxGames } from './scanners/xboxScanner';
import { lookupGameArtwork, scrapeEmulatorGameMetadata } from './services/artworkService';
import { StoreAccountService } from './services/storeAccountService';
import { StoreAuthManager } from './services/storeAuthManager';
import { ImageManager } from './services/imageManager';
import { galaxyDbService } from './services/galaxyDbService';
import { steamAchievementService } from './services/steamAchievementService';
import { steamPlaytimeService } from './services/steamPlaytimeService';
import { steamRatingService } from './services/steamRatingService';
import { gameCategoryService } from './services/gameCategoryService';
import { genreEnrichmentService } from './services/genreEnrichmentService';
import { emulatorService, isBiosOrSystemFile } from './services/emulatorService';
import { gameGalleryService } from './services/gameGalleryService';
import { gameDiscoveryService } from './services/gameDiscoveryService';
import { steamDiscoveryService } from './services/steamDiscoveryService';
import { geminiService } from './services/geminiService';
import { gamePulseService } from './services/gamePulseService';
import { gameInstallationService } from './services/gameInstallationService';
import { epicDirectService } from './services/epicDirectService';
import { steamOwnedService } from './services/steamOwnedService';
import { ubisoftDirectService } from './services/ubisoftDirectService';
import { eaDirectService } from './services/eaDirectService';
import { xboxDirectService } from './services/xboxDirectService';
import { hdrService } from './services/hdrService';
import { brightnessService, calculateSunTimes } from './services/brightnessService';
import { displayManagerService, findMatchingMonitorProfile } from './services/displayManagerService';
import { nvidiaColorService } from './services/nvidiaColorService';
import { windowLayoutService } from './services/windowLayoutService';
import { updaterService } from './services/updaterService';
import { Game, GamePlatform, LauncherSettings, MonitorProfile, ScanResult } from '../src/types/game';

// Global uncaught exception handlers to prevent dialog crashes
process.on('uncaughtException', (err) => {
  console.error('[Main Process] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Main Process] Unhandled Rejection:', reason);
});

// Register custom protocols for local media before app is ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aegis-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      corsEnabled: true,
    },
  },
  {
    scheme: 'nexus-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      corsEnabled: true,
    },
  },
]);

// Support for true self-contained portable mode:
// When running as an electron-builder portable executable, store all data in "Aegis Hub Data" beside the .exe
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  try {
    const portableDataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'Aegis Hub Data');
    if (!fs.existsSync(portableDataDir)) {
      fs.mkdirSync(portableDataDir, { recursive: true });
    }
    app.setPath('userData', portableDataDir);
  } catch (err) {
    console.warn('Failed to initialize portable data directory beside executable:', err);
  }
}

let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
const store = new LauncherStore();
const accountService = new StoreAccountService();
const authManager = new StoreAuthManager();
const imageManager = new ImageManager();

// Track running games: gameId -> { startTime: number, process?: any }
const runningGames = new Map<string, { startTime: number; process?: any }>();

let isInBigPicture = process.argv.includes('--bigpicture');
let wasInBigPictureBeforeSuspend = false;

function getSuspendFlagPath(): string {
  return path.join(app.getPath('userData'), 'bigpicture-suspend.flag');
}

function getSavedWindowState(): { width: number; height: number; x?: number; y?: number; isMaximized: boolean } {
  const defaultState = {
    width: 1320,
    height: 860,
    x: undefined as number | undefined,
    y: undefined as number | undefined,
    isMaximized: false,
  };

  try {
    const stateFile = path.join(app.getPath('userData'), 'window-state.json');
    if (fs.existsSync(stateFile)) {
      const data = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
      let { width, height, x, y, isMaximized } = data;

      width = typeof width === 'number' && width >= 800 ? width : defaultState.width;
      height = typeof height === 'number' && height >= 600 ? height : defaultState.height;

      // If a previous session accidentally saved the full display screen resolution as unmaximized bounds (from Big Picture),
      // sanitize it back to normal centered desktop window dimensions:
      const primaryDisplay = screen.getPrimaryDisplay();
      if (
        !isMaximized &&
        x === 0 &&
        y === 0 &&
        primaryDisplay &&
        width === primaryDisplay.bounds.width &&
        height === primaryDisplay.bounds.height
      ) {
        width = Math.min(1366, primaryDisplay.workArea.width - 80);
        height = Math.min(840, primaryDisplay.workArea.height - 60);
        x = Math.round((primaryDisplay.workArea.width - width) / 2);
        y = Math.round((primaryDisplay.workArea.height - height) / 2);
      }

      if (typeof x === 'number' && typeof y === 'number') {
        const displays = screen.getAllDisplays();
        const isVisible = displays.some((d) => {
          const b = d.bounds;
          return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
        });
        if (!isVisible) {
          x = undefined;
          y = undefined;
        }
      } else {
        x = undefined;
        y = undefined;
      }

      return { width, height, x, y, isMaximized: Boolean(isMaximized) };
    }
  } catch (err) {
    console.warn('Error reading window state:', err);
  }

  return defaultState;
}

function saveWindowState(win: BrowserWindow) {
  try {
    // CRITICAL: NEVER overwrite desktop window bounds if currently in Big Picture or Fullscreen!
    if (isInBigPicture || win.isFullScreen()) {
      return;
    }

    const stateFile = path.join(app.getPath('userData'), 'window-state.json');
    const isMaximized = win.isMaximized();
    if (!isMaximized) {
      const bounds = win.getBounds();
      // Double safety: don't save if bounds match entire screen
      const primaryDisplay = screen.getPrimaryDisplay();
      if (
        primaryDisplay &&
        bounds.x === 0 &&
        bounds.y === 0 &&
        bounds.width === primaryDisplay.bounds.width &&
        bounds.height === primaryDisplay.bounds.height
      ) {
        return;
      }

      fs.writeFileSync(
        stateFile,
        JSON.stringify({
          width: bounds.width,
          height: bounds.height,
          x: bounds.x,
          y: bounds.y,
          isMaximized: false,
        }),
        'utf-8'
      );
    } else {
      let existing: any = {};
      try {
        if (fs.existsSync(stateFile)) {
          existing = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
        }
      } catch {}
      fs.writeFileSync(
        stateFile,
        JSON.stringify({
          ...existing,
          isMaximized: true,
        }),
        'utf-8'
      );
    }
  } catch (err) {
    console.warn('Error saving window state:', err);
  }
}

function getAppIcon(): nativeImage {
  const iconPath = path.join(__dirname, 'assets', 'aegis_logo.png');
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath);
  }
  const rootIconPath = path.join(__dirname, '../logos/aegis_logo.png');
  if (fs.existsSync(rootIconPath)) {
    return nativeImage.createFromPath(rootIconPath);
  }
  return nativeImage.createEmpty();
}

function getSettingsAppIcon(): nativeImage {
  const candidatePaths = [
    path.join(__dirname, 'assets', 'aegis_settings_logo.png'),
    path.join(__dirname, '../logos', 'aegis_settings_logo.png'),
    path.join(__dirname, '../public', 'aegis_settings_logo.png'),
    path.join(process.cwd(), 'logos', 'aegis_settings_logo.png'),
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      return nativeImage.createFromPath(p);
    }
  }
  return getAppIcon();
}

function getTrayIconImage(color?: 'white' | 'black'): nativeImage {
  const settings = store.getSettings();
  const selectedColor = color || settings.trayIconColor || 'white';
  const fileName = selectedColor === 'black' ? 'aegis_logo_b.png' : 'aegis_logo_w.png';

  const assetPath = path.join(__dirname, 'assets', fileName);
  if (fs.existsSync(assetPath)) {
    return nativeImage.createFromPath(assetPath).resize({ width: 16, height: 16 });
  }

  const rootPath = path.join(__dirname, '../logos', fileName);
  if (fs.existsSync(rootPath)) {
    return nativeImage.createFromPath(rootPath).resize({ width: 16, height: 16 });
  }

  // Fallback icon if png missing
  const iconDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA2klEQVR4nO2OUQcCQRSF+1+JJJJIJJFEIiUlpaSk9Ivb2Z19PT0NY8zZsWtn9DCH72Hcc+98jUZMTEzMv6X5yeETp0DrncMnToH2S8InToHOU8InToHuQ0IHwFdhzhhFO4Wf9+4SOvohhdmx4epTgf4tg45NwOywvu2toAKDawYdm4DZYX3bW0EFhpcMJvoR27zKDhUYnVPUgS5gm1OB8SlFCKjA5JgiBFRgehAIARWY7QVCQAXmOwEGXarz1mIrwCgrUOnWcpOAUVag0q3VOgGjrECdt2JivOYHa7uNbeFHaRoAAAAASUVORK5CYII=';
  return nativeImage.createFromDataURL(iconDataUrl);
}

function updateTrayIcon(color?: 'white' | 'black') {
  if (!tray) return;
  const icon = getTrayIconImage(color);
  tray.setImage(icon);
}

function syncLoginItemSettings(settings: LauncherSettings) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    const openAtLogin = Boolean(settings.startWithWindows);
    const isMinimized = settings.startupWindowMode === 'minimized';
    const args: string[] = ['--autostart'];
    if (isMinimized) {
      args.push('--hidden');
    }
    app.setLoginItemSettings({
      openAtLogin,
      openAsHidden: isMinimized,
      args,
    });
  } catch (err) {
    console.warn('Failed to set login item settings:', err);
  }
}

function createWindow() {
  const winState = getSavedWindowState();
  const appIcon = getAppIcon();
  const isHiddenStartup = process.argv.includes('--hidden');

  mainWindow = new BrowserWindow({
    width: winState.width,
    height: winState.height,
    x: winState.x,
    y: winState.y,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    backgroundColor: '#0b0e14',
    title: 'Aegis Hub',
    icon: appIcon.isEmpty() ? undefined : appIcon,
    show: !isHiddenStartup,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });

  const settings = store.getSettings();
  if (winState.isMaximized || (settings.startupWindowMode === 'maximized' && !settings.startInBigPicture && process.argv.includes('--autostart'))) {
    mainWindow.maximize();
  }

  let resizeTimer: any = null;
  const debouncedSave = () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen() && !isInBigPicture) {
        saveWindowState(mainWindow);
      }
    }, 300);
  };

  let hdrCheckTimer: NodeJS.Timeout | null = null;
  const syncHdrStatusToWindow = (delayMs = 120) => {
    if (hdrCheckTimer) clearTimeout(hdrCheckTimer);
    hdrCheckTimer = setTimeout(async () => {
      try {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const status = await hdrService.getStatus();
        mainWindow.webContents.send('hdr-status-changed', {
          supported: status.supported,
          enabled: status.enabled,
        });
      } catch {}
    }, delayMs);
  };

  screen.on('display-metrics-changed', () => {
    syncHdrStatusToWindow(250);
    setTimeout(() => syncHdrStatusToWindow(0), 1100);
  });
  screen.on('display-added', () => syncHdrStatusToWindow(300));
  screen.on('display-removed', () => syncHdrStatusToWindow(300));

  mainWindow.on('resize', debouncedSave);
  mainWindow.on('move', debouncedSave);
  mainWindow.on('show', () => syncHdrStatusToWindow(120));
  mainWindow.on('focus', () => {
    mainWindow?.webContents.send('main-window-focused', true);
    syncHdrStatusToWindow(120);
    try {
      const currentGames = store.getGames();
      const { updatedCount, games } = steamPlaytimeService.syncGamesPlaytime(currentGames, store);
      if (updatedCount > 0) {
        store.saveGames(games);
        mainWindow?.webContents.send('games-updated', games);
      }
    } catch (err) {
      console.warn('Focus steam playtime sync failed:', err);
    }
  });
  mainWindow.on('blur', () => {
    mainWindow?.webContents.send('main-window-focused', false);
  });
  mainWindow.on('close', (event) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen() && !isInBigPicture) {
      saveWindowState(mainWindow);
    }

    const settings = store.getSettings();
    if (!isQuitting && settings.closeToTray) {
      event.preventDefault();
      mainWindow?.hide();
      return;
    }
  });

  const indexPath = path.join(__dirname, '../dist/index.html');
  const isDev = process.env.NODE_ENV === 'development';

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173').catch(() => {
      if (fs.existsSync(indexPath)) {
        mainWindow?.loadFile(indexPath);
      }
    });
  } else if (fs.existsSync(indexPath)) {
    mainWindow.loadFile(indexPath);
  } else {
    mainWindow.loadURL('http://localhost:5173');
  }

  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (params.selectionText && params.selectionText.trim().length > 0) {
      const menu = Menu.buildFromTemplate([
        { role: 'copy', label: 'Copy' },
        { role: 'selectAll', label: 'Select All' },
      ]);
      menu.popup();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function openSettingsWindow(initialTab?: string) {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (initialTab) {
      settingsWindow.webContents.send('set-settings-tab', initialTab);
    }
    if (settingsWindow.isMinimized()) {
      settingsWindow.restore();
    }
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const settingsIcon = getSettingsAppIcon();
  settingsWindow = new BrowserWindow({
    width: 1040,
    height: 740,
    minWidth: 860,
    minHeight: 580,
    frame: false,
    backgroundColor: '#0b0e14',
    title: 'Aegis Hub Settings',
    icon: settingsIcon.isEmpty() ? undefined : settingsIcon,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });

  if (process.platform === 'win32' && !settingsIcon.isEmpty()) {
    settingsWindow.setIcon(settingsIcon);
    try {
      const iconPath = path.join(__dirname, 'assets', 'aegis_settings_logo.png');
      settingsWindow.setAppDetails({
        appId: 'com.aegis.launcher.settings',
        appIconPath: fs.existsSync(iconPath) ? iconPath : undefined,
        relaunchDisplayName: 'Aegis Hub Settings',
      });
    } catch {}
  }

  const indexPath = path.join(__dirname, '../dist/index.html');
  const isDev = process.env.NODE_ENV === 'development';
  const query = { view: 'settings', tab: initialTab || '' };

  if (isDev) {
    const devUrl = `http://localhost:5173/?view=settings${initialTab ? `&tab=${initialTab}` : ''}`;
    settingsWindow.loadURL(devUrl).catch(() => {
      if (fs.existsSync(indexPath)) {
        settingsWindow?.loadFile(indexPath, { query });
      }
    });
  } else if (fs.existsSync(indexPath)) {
    settingsWindow.loadFile(indexPath, { query });
  } else {
    settingsWindow.loadURL(`http://localhost:5173/?view=settings${initialTab ? `&tab=${initialTab}` : ''}`);
  }

  settingsWindow.once('ready-to-show', () => {
    settingsWindow?.show();
    if (initialTab) {
      settingsWindow?.webContents.send('set-settings-tab', initialTab);
    }
  });

  settingsWindow.webContents.on('did-finish-load', () => {
    if (initialTab) {
      settingsWindow?.webContents.send('set-settings-tab', initialTab);
    }
  });

  settingsWindow.webContents.on('context-menu', (_event, params) => {
    if (params.selectionText && params.selectionText.trim().length > 0) {
      const menu = Menu.buildFromTemplate([
        { role: 'copy', label: 'Copy' },
        { role: 'selectAll', label: 'Select All' },
      ]);
      menu.popup();
    }
  });

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function getRecentGamesForTray(): Game[] {
  try {
    const games = store.getGames();
    const installed = games.filter((g) => !g.hidden && g.installed !== false);

    // Primary sort: games with lastPlayed timestamp (most recent first)
    const played = installed.filter((g) => Boolean(g.lastPlayed));
    played.sort((a, b) => new Date(b.lastPlayed!).getTime() - new Date(a.lastPlayed!).getTime());

    if (played.length >= 10) {
      return played.slice(0, 10);
    }

    // Fill remaining slots up to 10 with other installed games
    const playedIds = new Set(played.map((g) => g.id));
    const remaining = installed
      .filter((g) => !playedIds.has(g.id))
      .sort((a, b) => (b.playtimeMinutes || 0) - (a.playtimeMinutes || 0));

    return [...played, ...remaining].slice(0, 10);
  } catch (err) {
    console.warn('Error fetching recent games for tray:', err);
    return [];
  }
}

function buildTrayContextMenu(): Menu {
  const recentGames = getRecentGamesForTray();

  const recentMenuItems: MenuItemConstructorOptions[] = recentGames.length > 0
    ? recentGames.map((g) => ({
        label: g.title.length > 38 ? g.title.substring(0, 36) + '...' : g.title,
        click: async () => {
          await launchGameCore(g.id);
          updateTrayMenu();
        },
      }))
    : [
        {
          label: 'No recent games',
          enabled: false,
        },
      ];

  const profiles = store.getSettings().monitorProfiles || [];
  const activeProfileId = displayManagerService.getCachedActiveProfileId(profiles);
  const monitorProfileItems: MenuItemConstructorOptions[] = [
    ...(profiles.length > 0
      ? profiles.map((p) => ({
          type: 'checkbox' as const,
          checked: p.id === activeProfileId,
          label: p.shortcut
            ? `${p.name} (${p.shortcut.replace(/CommandOrControl/g, 'Ctrl')})`
            : p.name,
          click: async () => {
            try {
              await applyMonitorProfileWithLayout(p);
            } catch (err) {
              console.warn('[Tray] Failed to apply monitor profile:', err);
            }
          },
        }))
      : [
          {
            label: 'No monitor profiles saved',
            enabled: false,
          },
        ]),
    { type: 'separator' },
    {
      label: 'Manage Monitor Profiles...',
      click: () => {
        openSettingsWindow('display');
      },
    },
  ];

  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Open Aegis Hub',
      click: () => {
        if (mainWindow) {
          if (!mainWindow.isVisible()) mainWindow.show();
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        } else {
          createWindow();
        }
      },
    },
    {
      label: 'Recent Games',
      submenu: recentMenuItems,
    },
    {
      label: 'Monitor Profiles',
      submenu: monitorProfileItems,
    },
    {
      label: 'Settings & Options...',
      click: () => {
        openSettingsWindow();
      },
    },
    { type: 'separator' },
    {
      label: 'Exit Aegis Hub',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ];

  return Menu.buildFromTemplate(template);
}

function updateTrayMenu() {
  if (!tray) return;
  try {
    const menu = buildTrayContextMenu();
    tray.setContextMenu(menu);
  } catch (err) {
    console.warn('Failed to update tray context menu:', err);
  }
}

let trayBrightnessWindow: BrowserWindow | null = null;
let trayBrightnessBlurAt = 0;

function createTray() {
  if (tray) return;

function toggleTrayBrightnessPopup() {
  if (!tray) return;

  if (trayBrightnessWindow && !trayBrightnessWindow.isDestroyed()) {
    if (trayBrightnessWindow.isVisible()) {
      trayBrightnessWindow.hide();
      return;
    }
    // If it just auto-hid from clicking the tray icon itself, treat click as closing it
    if (Date.now() - trayBrightnessBlurAt < 250) {
      return;
    }
  } else {
    trayBrightnessWindow = new BrowserWindow({
      width: 320,
      height: 186,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      backgroundColor: '#0f172a',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const isDev = process.env.NODE_ENV === 'development';
    const indexPath = path.join(__dirname, '../dist/index.html');
    if (isDev) {
      trayBrightnessWindow.loadURL('http://localhost:5173/?view=trayBrightness').catch(() => {
        if (fs.existsSync(indexPath)) {
          trayBrightnessWindow?.loadFile(indexPath, { query: { view: 'trayBrightness' } });
        }
      });
    } else {
      trayBrightnessWindow.loadFile(indexPath, { query: { view: 'trayBrightness' } });
    }

    trayBrightnessWindow.on('blur', () => {
      trayBrightnessBlurAt = Date.now();
      if (trayBrightnessWindow && !trayBrightnessWindow.isDestroyed() && trayBrightnessWindow.isVisible()) {
        trayBrightnessWindow.hide();
      }
    });

    trayBrightnessWindow.on('closed', () => {
      trayBrightnessWindow = null;
    });
  }

  const popupW = 320;
  const popupH = 186;
  const trayBounds = tray.getBounds();
  const display = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y });
  const workArea = display.workArea;

  let x = Math.round(trayBounds.x + trayBounds.width / 2 - popupW / 2);
  let y = Math.round(trayBounds.y - popupH - 8);

  if (x + popupW > workArea.x + workArea.width - 8) {
    x = workArea.x + workArea.width - popupW - 8;
  }
  if (x < workArea.x + 8) {
    x = workArea.x + 8;
  }
  if (y < workArea.y + 8) {
    y = trayBounds.y + trayBounds.height + 8;
  }

  trayBrightnessWindow.setBounds({ x, y, width: popupW, height: popupH });
  if (trayBrightnessWindow.webContents.isLoading()) {
    trayBrightnessWindow.once('ready-to-show', () => {
      trayBrightnessWindow?.show();
      trayBrightnessWindow?.focus();
    });
  } else {
    trayBrightnessWindow.show();
    trayBrightnessWindow.focus();
  }
}

  const icon = getTrayIconImage();

  tray = new Tray(icon);
  tray.setToolTip('Aegis Hub');

  updateTrayMenu();

  // Refresh recent games submenu when right-clicked
  tray.on('right-click', () => {
    updateTrayMenu();
  });

  let singleClickTimer: NodeJS.Timeout | null = null;

  // Single left-click on tray icon opens Brightness quick slider popup
  tray.on('click', () => {
    if (singleClickTimer) clearTimeout(singleClickTimer);
    singleClickTimer = setTimeout(() => {
      singleClickTimer = null;
      toggleTrayBrightnessPopup();
    }, 220);
  });

  // Double-click restores/opens Aegis Hub main window
  tray.on('double-click', () => {
    if (singleClickTimer) {
      clearTimeout(singleClickTimer);
      singleClickTimer = null;
    }
    if (trayBrightnessWindow && !trayBrightnessWindow.isDestroyed() && trayBrightnessWindow.isVisible()) {
      trayBrightnessWindow.hide();
    }
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

// Helper to merge newly synced cloud games while preserving enriched genres, tags, descriptions, and user preferences
const mergeSyncedCloudGame = (prev: Game | undefined, cg: Game): Game => {
  if (!prev) return cg;
  const hasEnrichedPrevGenres =
    prev.genres &&
    prev.genres.length > 0 &&
    !genreEnrichmentService.isPlaceholderOrGenericGenres(prev.genres, prev.title, prev.storeId, prev.platform);
  const hasEnrichedCgGenres =
    cg.genres &&
    cg.genres.length > 0 &&
    !genreEnrichmentService.isPlaceholderOrGenericGenres(cg.genres, cg.title, cg.storeId, cg.platform);

  const hasEnrichedPrevDesc =
    prev.description && !gameCategoryService.isGenericDescription(prev.description, prev.title);
  const hasEnrichedCgDesc =
    cg.description && !gameCategoryService.isGenericDescription(cg.description, cg.title);

  return {
    ...cg,
    favorite: prev.favorite || cg.favorite,
    hidden: prev.hidden || cg.hidden,
    autoHdr: prev.autoHdr ?? cg.autoHdr,
    // @ts-ignore
    customCoverUrl: (prev as any).customCoverUrl,
    // @ts-ignore
    customBannerUrl: (prev as any).customBannerUrl,
    genres: hasEnrichedCgGenres ? cg.genres : hasEnrichedPrevGenres ? prev.genres : cg.genres,
    tags: prev.tags && prev.tags.length > 0 ? Array.from(new Set([...cg.tags, ...prev.tags])) : cg.tags,
    description: hasEnrichedCgDesc ? cg.description : hasEnrichedPrevDesc ? prev.description : cg.description,
    summary: prev.summary || cg.summary,
    developer: cg.developer || prev.developer,
    publisher: cg.publisher || prev.publisher,
    releaseDate: cg.releaseDate || prev.releaseDate,
    rating: typeof cg.rating === 'number' && cg.rating > 0 ? cg.rating : prev.rating,
    playtimeMinutes: Math.max(prev.playtimeMinutes || 0, cg.playtimeMinutes || 0),
    lastPlayed: prev.lastPlayed || cg.lastPlayed,
  };
};

// Automatically enriches genres in the background for any newly added or synced games lacking real genres
const triggerBackgroundGenreSyncIfNeeded = (gamesList?: Game[]) => {
  setTimeout(async () => {
    try {
      const currentGames = gamesList || store.getGames();
      const needsGenreSync = currentGames.some(
        (g) => g.platform !== 'emulator' && genreEnrichmentService.isPlaceholderOrGenericGenres(g.genres, g.title, g.storeId, g.platform)
      );
      if (needsGenreSync) {
        const { updatedCount } = await genreEnrichmentService.syncAllLibraryGenres(currentGames);
        if (updatedCount > 0) {
          store.saveGames(currentGames);
          const wins = BrowserWindow.getAllWindows();
          for (const win of wins) {
            win.webContents.send('games-updated', currentGames);
          }
        }
      }
    } catch (err) {
      console.warn('[GenreSync] Background genre enrichment error:', err);
    }
  }, 150);
};

app.on('before-quit', () => {
  isQuitting = true;
  try {
    const flagPath = getSuspendFlagPath();
    if (fs.existsSync(flagPath)) {
      fs.unlinkSync(flagPath);
    }
  } catch {}
});

app.whenReady().then(() => {
  // Listen for system sleep / suspend and wake events
  powerMonitor.on('suspend', () => {
    if (isInBigPicture || (mainWindow && mainWindow.isFullScreen())) {
      wasInBigPictureBeforeSuspend = true;
      try {
        fs.writeFileSync(getSuspendFlagPath(), '1', 'utf-8');
      } catch (err) {
        console.warn('Failed to write suspend flag:', err);
      }
    }
  });

  powerMonitor.on('resume', () => {
    const flagPath = getSuspendFlagPath();
    const hadFlag = fs.existsSync(flagPath);
    if (hadFlag) {
      try {
        fs.unlinkSync(flagPath);
      } catch {}
    }

    if (wasInBigPictureBeforeSuspend || hadFlag) {
      wasInBigPictureBeforeSuspend = false;
      if (mainWindow && !mainWindow.isDestroyed()) {
        isInBigPicture = true;
        if (!mainWindow.isFullScreen()) {
          mainWindow.setFullScreen(true);
        }
        setTimeout(() => {
          mainWindow?.webContents.send('restore-big-picture');
        }, 150);
      }
    }
    setTimeout(() => {
      brightnessService.applySchedule(true).catch(() => {});
    }, 2500);
  });
  // Handle aegis-media:// and legacy nexus-media:// local image loading reliably without Chromium sandbox blocks
  const handleMediaProtocol = async (request: Request) => {
    try {
      // Strip scheme 'aegis-media://' or 'nexus-media://'
      let raw = request.url.replace(/^(?:aegis|nexus)-media:\/\//i, '');
      // Strip legacy 'local/' prefix if present
      if (raw.startsWith('local/')) raw = raw.slice(6);
      // Discard query params and hash fragments (e.g. ?t=123456)
      raw = raw.split('?')[0].split('#')[0];
      // Decode percent-encoded characters (spaces, special chars)
      raw = decodeURIComponent(raw);
      // Remove any leading slashes or backslashes before the Windows drive letter or Unix root
      while (raw.startsWith('/') || raw.startsWith('\\')) {
        raw = raw.slice(1);
      }
      // If starts with a drive letter missing colon (e.g. 'c/Users' or 'C/Users' from host normalization), restore colon
      if (/^[a-zA-Z][\/\\]/.test(raw)) {
        raw = raw[0] + ':' + raw.slice(1);
      }
      const normalizedPath = path.normalize(raw);

      if (!fs.existsSync(normalizedPath)) {
        console.warn('media protocol 404:', normalizedPath, 'from request:', request.url);
        return new Response('Media file not found on disk', {
          status: 404,
          headers: { 'Cache-Control': 'no-store' },
        });
      }

      const fileBuffer = await fs.promises.readFile(normalizedPath);
      const ext = path.extname(normalizedPath).toLowerCase();
      let contentType = 'image/jpeg';
      if (ext === '.png') contentType = 'image/png';
      else if (ext === '.webp') contentType = 'image/webp';
      else if (ext === '.gif') contentType = 'image/gif';
      else if (ext === '.svg') contentType = 'image/svg+xml';

      return new Response(fileBuffer, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-cache, must-revalidate',
        },
      });
    } catch (err: any) {
      console.error('media protocol error:', err);
      return new Response(`Error reading media: ${err?.message}`, { status: 500 });
    }
  };

  protocol.handle('aegis-media', handleMediaProtocol);
  protocol.handle('nexus-media', handleMediaProtocol);

  createWindow();
  createTray();
  syncLoginItemSettings(store.getSettings());
  syncMonitorProfileShortcuts(store.getSettings());
  displayManagerService
    .getMonitors()
    .then(() => updateTrayMenu())
    .catch(() => {});

  const startupSettings = store.getSettings();
  if (startupSettings.reapplyColorOnStartup && startupSettings.savedMonitorColors) {
    setTimeout(() => {
      displayManagerService.reapplySavedColors(startupSettings.savedMonitorColors).catch(() => {});
    }, 2000);
  }

  app.on('will-quit', () => {
    try {
      globalShortcut.unregisterAll();
    } catch {}
  });

  brightnessService.startScheduler(
    () => store.getSettings(),
    (status) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('brightness-changed', status);
        }
      });
    }
  );

  // Initial auto-sync of Steam playtimes and daily activity
  try {
    const currentGames = store.getGames();
    const { updatedCount, games } = steamPlaytimeService.syncGamesPlaytime(currentGames, store);
    if (updatedCount > 0) {
      store.saveGames(games);
    }
  } catch (err) {
    console.warn('Initial Steam playtime sync failed:', err);
  }

  // Initial silent background auto-sync for cloud libraries on launch
  setTimeout(async () => {
    try {
      let currentGames = store.getGames();
      let hasChanges = false;

      // 1. Epic Games auto-sync
      if (epicDirectService.hasSavedTokens()) {
        try {
          console.log('[AutoSync] Running background Epic Games sync...');
          const epicGames = await epicDirectService.fetchOwnedGames();
          const prevEpicMap = new Map<string, Game>();
          for (const g of currentGames.filter(g => g.platform === 'epic')) {
            if (g.storeId) prevEpicMap.set(g.storeId, g);
            prevEpicMap.set(g.title.toLowerCase().trim(), g);
          }

          const updatedEpicGames = epicGames.map(cg => {
            const prev = (cg.storeId ? prevEpicMap.get(cg.storeId) : undefined) || prevEpicMap.get(cg.title.toLowerCase().trim());
            return mergeSyncedCloudGame(prev, cg);
          });

          const nonEpic = currentGames.filter(g => g.platform !== 'epic');
          currentGames = [...nonEpic, ...updatedEpicGames];
          hasChanges = true;

          const accounts = accountService.getAccounts();
          const epicAcc = accounts.find(a => a.platform === 'epic');
          if (epicAcc) {
            epicAcc.totalOwnedGames = epicGames.length;
            epicAcc.connected = true;
            epicAcc.lastSynced = new Date().toISOString();
            accountService.saveAccounts(accounts);
          }
        } catch (err: any) {
          console.warn('[AutoSync] Background Epic sync skipped/error:', err.message);
        }
      }

      // 2. Direct Steam auto-sync
      try {
        const steamGames = steamOwnedService.getOwnedSteamGames();
        if (steamGames.length > 0) {
          console.log('[AutoSync] Running background Steam sync...');
          const prevSteamMap = new Map<string, Game>();
          for (const g of currentGames.filter(g => g.platform === 'steam')) {
            if (g.storeId) prevSteamMap.set(g.storeId, g);
            prevSteamMap.set(g.title.toLowerCase().trim(), g);
          }

          const updatedSteamGames = steamGames.map(cg => {
            const prev = (cg.storeId ? prevSteamMap.get(cg.storeId) : undefined) || prevSteamMap.get(cg.title.toLowerCase().trim());
            return mergeSyncedCloudGame(prev, cg);
          });

          const nonSteam = currentGames.filter(g => g.platform !== 'steam');
          currentGames = [...nonSteam, ...updatedSteamGames];
          hasChanges = true;

          const accounts = accountService.getAccounts();
          const steamAcc = accounts.find(a => a.platform === 'steam');
          if (steamAcc) {
            steamAcc.totalOwnedGames = steamGames.length;
            steamAcc.connected = true;
            steamAcc.lastSynced = new Date().toISOString();
            accountService.saveAccounts(accounts);
          }
        }
      } catch (err: any) {
        console.warn('[AutoSync] Background Steam sync skipped/error:', err.message);
      }

      // 3. Ubisoft Connect auto-sync & token health check
      if (ubisoftDirectService.hasSavedTokens()) {
        try {
          const isExpired = ubisoftDirectService.isTokenExpired();
          const accounts = accountService.getAccounts();
          const ubiAcc = accounts.find(a => a.platform === 'ubisoft');
          if (isExpired) {
            console.log('[AutoSync] Ubisoft token expired, marking re-authentication required.');
            if (ubiAcc) {
              ubiAcc.needsReauth = true;
              ubiAcc.description = 'Session token expired. Re-authentication required.';
              accountService.saveAccounts(accounts);
            }
          } else {
            console.log('[AutoSync] Running background Ubisoft Connect sync...');
            const ubiGames = await ubisoftDirectService.fetchOwnedGames();
            if (ubiGames.length > 0) {
              const prevUbiMap = new Map<string, Game>();
              for (const g of currentGames.filter(g => g.platform === 'ubisoft')) {
                if (g.storeId) prevUbiMap.set(g.storeId, g);
                prevUbiMap.set(g.title.toLowerCase().trim(), g);
              }
              const updatedUbiGames = ubiGames.map(cg => {
                const prev = (cg.storeId ? prevUbiMap.get(cg.storeId) : undefined) || prevUbiMap.get(cg.title.toLowerCase().trim());
                return mergeSyncedCloudGame(prev, cg);
              });
              const nonUbi = currentGames.filter(g => g.platform !== 'ubisoft');
              currentGames = [...nonUbi, ...updatedUbiGames];
              hasChanges = true;
            }
            if (ubiAcc) {
              ubiAcc.needsReauth = false;
              ubiAcc.connected = true;
              if (ubiGames.length > 0) ubiAcc.totalOwnedGames = ubiGames.length;
              ubiAcc.lastSynced = new Date().toISOString();
              accountService.saveAccounts(accounts);
            }
          }
        } catch (err: any) {
          console.warn('[AutoSync] Background Ubisoft sync error:', err.message);
          const accounts = accountService.getAccounts();
          const ubiAcc = accounts.find(a => a.platform === 'ubisoft');
          if (ubiAcc && (err.message.includes('expired') || err.message.includes('re-auth'))) {
            ubiAcc.needsReauth = true;
            ubiAcc.description = 'Session token expired. Re-authentication required.';
            accountService.saveAccounts(accounts);
          }
        }
      }

      // 4. EA App auto-sync & token health check
      if (eaDirectService.hasSavedTokens()) {
        try {
          const isExpired = eaDirectService.isTokenExpired();
          const accounts = accountService.getAccounts();
          const eaAcc = accounts.find(a => a.platform === 'ea');
          if (isExpired) {
            console.log('[AutoSync] EA App token expired, marking re-authentication required.');
            if (eaAcc) {
              eaAcc.needsReauth = true;
              eaAcc.description = 'Session token expired. Re-authentication required.';
              accountService.saveAccounts(accounts);
            }
          } else {
            console.log('[AutoSync] Running background EA App sync...');
            const eaGames = await eaDirectService.fetchOwnedGames();
            if (eaGames.length > 0) {
              const prevEaMap = new Map<string, Game>();
              for (const g of currentGames.filter(g => g.platform === 'ea')) {
                if (g.storeId) prevEaMap.set(g.storeId, g);
                prevEaMap.set(g.title.toLowerCase().trim(), g);
              }
              const updatedEaGames = eaGames.map(cg => {
                const prev = (cg.storeId ? prevEaMap.get(cg.storeId) : undefined) || prevEaMap.get(cg.title.toLowerCase().trim());
                return mergeSyncedCloudGame(prev, cg);
              });
              const nonEa = currentGames.filter(g => g.platform !== 'ea');
              currentGames = [...nonEa, ...updatedEaGames];
              hasChanges = true;
            }
            if (eaAcc) {
              eaAcc.needsReauth = false;
              eaAcc.connected = true;
              if (eaGames.length > 0) eaAcc.totalOwnedGames = eaGames.length;
              eaAcc.lastSynced = new Date().toISOString();
              accountService.saveAccounts(accounts);
            }
          }
        } catch (err: any) {
          console.warn('[AutoSync] Background EA sync error:', err.message);
          const accounts = accountService.getAccounts();
          const eaAcc = accounts.find(a => a.platform === 'ea');
          if (eaAcc && (err.message.includes('expired') || err.message.includes('re-auth'))) {
            eaAcc.needsReauth = true;
            eaAcc.description = 'Session token expired. Re-authentication required.';
            accountService.saveAccounts(accounts);
          }
        }
      }

      if (hasChanges) {
        store.saveGames(currentGames);
        const windows = BrowserWindow.getAllWindows();
        for (const win of windows) {
          win.webContents.send('games-updated', currentGames);
        }
      }

      // Broadcast store accounts update to UI
      const finalAccounts = accountService.getAccounts();
      const allWins = BrowserWindow.getAllWindows();
      for (const win of allWins) {
        win.webContents.send('store-accounts-updated', finalAccounts);
      }

      // Background genre enrichment for any games with missing or placeholder genres
      triggerBackgroundGenreSyncIfNeeded(currentGames);
    } catch (err: any) {
      console.warn('[AutoSync] Background auto-sync error:', err.message);
    }
  }, 2500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });
});

app.on('window-all-closed', () => {
  const settings = store.getSettings();
  if (process.platform !== 'darwin' && !settings.closeToTray) {
    app.quit();
  }
});

// Window controls IPC
ipcMain.on('window-minimize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  win?.minimize();
});

ipcMain.on('window-maximize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  if (win?.isMaximized()) {
    win.unmaximize();
  } else {
    win?.maximize();
  }
});

ipcMain.on('window-close', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && win !== mainWindow) {
    win.close();
    return;
  }
  const settings = store.getSettings();
  if (!isQuitting && settings.closeToTray) {
    mainWindow?.hide();
    return;
  }
  app.quit();
});

ipcMain.on('app-quit', () => {
  isQuitting = true;
  app.quit();
});

ipcMain.handle('is-maximized', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  return win?.isMaximized() || false;
});

ipcMain.handle('is-main-window-focused', () => {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
});

ipcMain.handle('open-settings-window', (_event, tab?: string) => {
  openSettingsWindow(tab);
  return true;
});

ipcMain.handle('set-fullscreen', (_event, full: boolean) => {
  if (mainWindow) {
    if (full) {
      // Save current desktop bounds before entering Big Picture
      if (!mainWindow.isFullScreen() && !isInBigPicture) {
        saveWindowState(mainWindow);
      }
      isInBigPicture = true;
      mainWindow.setFullScreen(true);
    } else {
      isInBigPicture = false;
      mainWindow.setFullScreen(false);
      // Restore normal desktop bounds
      const state = getSavedWindowState();
      if (state.isMaximized) {
        if (state.x !== undefined && state.y !== undefined) {
          mainWindow.setBounds({
            x: state.x,
            y: state.y,
            width: state.width || 1280,
            height: state.height || 800,
          });
        }
        mainWindow.maximize();
      } else if (state.width && state.height) {
        if (state.x !== undefined && state.y !== undefined) {
          mainWindow.setBounds({
            x: state.x,
            y: state.y,
            width: state.width,
            height: state.height,
          });
        } else {
          mainWindow.setSize(state.width, state.height);
          mainWindow.center();
        }
      }
    }
    return mainWindow.isFullScreen();
  }
  return false;
});

ipcMain.handle('is-fullscreen', () => {
  return mainWindow?.isFullScreen() || false;
});

ipcMain.handle('check-start-big-picture', () => {
  const flagPath = getSuspendFlagPath();
  if (fs.existsSync(flagPath)) {
    try {
      fs.unlinkSync(flagPath);
    } catch {}
    isInBigPicture = true;
    return true;
  }
  // When launching hidden to tray with Windows, don't trigger Big Picture fullscreen
  if (process.argv.includes('--hidden')) {
    return false;
  }
  if (process.argv.includes('--bigpicture')) {
    isInBigPicture = true;
    return true;
  }
  const settings = store.getSettings();
  if (settings.startInBigPicture) {
    isInBigPicture = true;
    return true;
  }
  return false;
});

ipcMain.handle('system-power-action', async (_event, action: 'shutdown' | 'restart' | 'sleep') => {
  const flagPath = getSuspendFlagPath();

  if (action === 'shutdown' || action === 'restart') {
    wasInBigPictureBeforeSuspend = false;
    try {
      if (fs.existsSync(flagPath)) fs.unlinkSync(flagPath);
    } catch {}
  } else if (action === 'sleep') {
    wasInBigPictureBeforeSuspend = isInBigPicture || (mainWindow?.isFullScreen() ?? false);
    if (wasInBigPictureBeforeSuspend) {
      try {
        fs.writeFileSync(flagPath, '1', 'utf-8');
      } catch (err) {
        console.warn('Failed to write suspend flag:', err);
      }
    }
  }

  const { exec } = await import('child_process');
  if (process.platform === 'win32') {
    if (action === 'shutdown') {
      exec('shutdown /s /t 1');
    } else if (action === 'restart') {
      exec('shutdown /r /t 1');
    } else if (action === 'sleep') {
      exec('powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)"');
    }
    return { success: true };
  } else if (process.platform === 'darwin') {
    if (action === 'shutdown') {
      exec('osascript -e \'tell app "System Events" to shut down\'');
    } else if (action === 'restart') {
      exec('osascript -e \'tell app "System Events" to restart\'');
    } else if (action === 'sleep') {
      exec('osascript -e \'tell app "System Events" to sleep\'');
    }
    return { success: true };
  } else {
    // Linux
    if (action === 'shutdown') {
      exec('systemctl poweroff || shutdown -h now');
    } else if (action === 'restart') {
      exec('systemctl reboot || reboot');
    } else if (action === 'sleep') {
      exec('systemctl suspend');
    }
    return { success: true };
  }
});

// Library Storage IPC
let xboxMigrationRunning = false;
ipcMain.handle('get-games', () => {
  const games = store.getGames();

  // Auto-clean legacy Xbox Game Bar Win32 entries (ms-xbox://search?q=...) and resync real Xbox PC games
  if (!xboxMigrationRunning && games.some(g => g.platform === 'xbox' && g.installUrl?.startsWith('ms-xbox://'))) {
    xboxMigrationRunning = true;
    accountService
      .syncXboxAccount()
      .then((result) => {
        const accounts = accountService.getAccounts();
        const idx = accounts.findIndex((a) => a.platform === 'xbox');
        if (idx >= 0) accounts[idx] = result.account;
        else accounts.push(result.account);
        accountService.saveAccounts(accounts);

        const latestGames = store.getGames().filter((g) => g.platform !== 'xbox');
        const merged = [...latestGames, ...result.games];
        store.saveGames(merged);
        mainWindow?.webContents.send('games-updated', merged);
        mainWindow?.webContents.send('store-accounts-updated', accounts);
      })
      .catch((err) => console.warn('[Main] Xbox auto-migration warning:', err))
      .finally(() => {
        xboxMigrationRunning = false;
      });
  }

  const { updatedCount } = steamPlaytimeService.syncGamesPlaytime(games);
  const { updatedCount: genreUpdatedCount } = genreEnrichmentService.enrichAllGamesSync(games);
  const { updatedCount: installUpdatedCount } = gameInstallationService.syncInstallationStatus(games);
  
  let ratingUpdated = false;
  for (const g of games) {
    if (g.platform === 'steam' && g.storeId && (typeof g.rating !== 'number' || g.rating === 0)) {
      const cached = steamRatingService.getCachedRating(g.storeId);
      if (typeof cached === 'number' && cached > 0) {
        g.rating = cached;
        ratingUpdated = true;
      }
    }
  }

  if (updatedCount > 0 || ratingUpdated || genreUpdatedCount > 0 || installUpdatedCount > 0) {
    store.saveGames(games);
  }

  return games.map(g => {
    let coverUrl = g.coverUrl;
    let bannerUrl = g.bannerUrl;
    let storeId = g.storeId;

    if (!storeId && g.executablePath) {
      const match = g.executablePath.match(/steam:\/\/rungameid\/(\d+)/);
      if (match) storeId = match[1];
    }
    if (!storeId && g.id.startsWith('steam-')) {
      const match = g.id.match(/steam-(\d+)/);
      if (match) storeId = match[1];
    }

    if (g.platform === 'steam' && storeId) {
      if (!coverUrl || coverUrl.startsWith('data:image/svg')) {
        coverUrl = `https://cdn.cloudflare.steamstatic.com/steam/apps/${storeId}/library_600x900.jpg`;
      }
      if (!bannerUrl || bannerUrl.startsWith('data:image/svg')) {
        bannerUrl = `https://cdn.cloudflare.steamstatic.com/steam/apps/${storeId}/library_hero.jpg`;
      }
    }

    return {
      ...g,
      storeId: storeId || g.storeId,
      coverUrl,
      bannerUrl,
      isRunning: runningGames.has(g.id),
    };
  });
});

ipcMain.handle('sync-steam-playtime', () => {
  const currentGames = store.getGames();
  const { updatedCount, games } = steamPlaytimeService.syncGamesPlaytime(currentGames, store);
  if (updatedCount > 0) {
    store.saveGames(games);
  }
  return { updatedCount, games };
});

ipcMain.handle('sync-steam-ratings', async () => {
  const currentGames = store.getGames();
  const { updatedCount, games } = await steamRatingService.syncGamesRatings(currentGames);
  if (updatedCount > 0) {
    store.saveGames(games);
  }
  return { updatedCount, games };
});

ipcMain.handle('get-steam-rating', async (_event, args: { title: string; storeId?: string; platform?: string; installUrl?: string; id?: string }) => {
  if (!args || !args.title) return null;
  try {
    const idOrUrl = args.installUrl || args.id;
    return await steamRatingService.getSteamScoreForGame(args.title, args.storeId, args.platform, idOrUrl);
  } catch (err) {
    return null;
  }
});

ipcMain.handle('sync-installation-status', () => {
  const currentGames = store.getGames();
  const { updatedCount, installedCount } = gameInstallationService.syncInstallationStatus(currentGames, true);
  if (updatedCount > 0) {
    store.saveGames(currentGames);
  }
  return { updatedCount, installedCount, games: currentGames };
});

ipcMain.handle('fetch-game-categories', async (_event, game: Game) => {
  const result = await gameCategoryService.fetchCategoriesForGame({
    title: game.title,
    platform: game.platform,
    storeId: game.storeId,
  });
  if (result) {
    const games = store.getGames();
    const target = games.find((g) => g.id === game.id);
    if (target) {
      target.genres = result.genres;
      if (result.tags) {
        target.tags = Array.from(new Set([...(target.tags || []), ...result.tags]));
      }
      if (result.developer && (target.platform === 'emulator' || !target.developer || target.developer === 'Unknown')) {
        target.developer = result.developer;
      }
      if (result.publisher && (target.platform === 'emulator' || !target.publisher || target.publisher === 'Independent' || target.publisher.includes('|language=') || target.publisher.includes('</ref>') || target.publisher.includes('}}'))) {
        target.publisher = result.publisher;
      }
      if (result.releaseDate && (target.platform === 'emulator' || !target.releaseDate)) {
        target.releaseDate = result.releaseDate;
      }
      if (result.description && (!target.description || gameCategoryService.isGenericDescription(target.description) || target.description.startsWith('Emulated title for'))) {
        target.description = result.description;
      }
      if (result.summary && (!target.summary || gameCategoryService.isGenericDescription(target.summary) || target.summary.startsWith('Emulated title for'))) {
        target.summary = result.summary;
      }
      store.saveGames(games);
    }
  }
  return result;
});

ipcMain.handle('sync-all-categories', async () => {
  const games = store.getGames();
  const { updatedCount, games: updatedGames } = await gameCategoryService.syncMissingCategories(games);
  if (updatedCount > 0) {
    store.saveGames(updatedGames);
  }
  return { updatedCount, games: updatedGames };
});

ipcMain.handle('get-game-gallery', async (_event, game: Game) => {
  return await gameGalleryService.fetchGameGallery({
    title: game.title,
    platform: game.platform,
    storeId: game.storeId,
    bannerUrl: game.bannerUrl,
    coverUrl: game.coverUrl,
  });
});

ipcMain.handle('open-external-url', async (_event, url: string) => {
  if (url && (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('steam://'))) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle('save-games', (_event, games: Game[]) => {
  store.saveGames(games);
  updateTrayMenu();
  triggerBackgroundGenreSyncIfNeeded(games);
  return true;
});

ipcMain.handle('get-settings', () => {
  return store.getSettings();
});

ipcMain.handle('save-settings', (_event, settings: LauncherSettings) => {
  store.saveSettings(settings);
  if (settings.trayIconColor) {
    updateTrayIcon(settings.trayIconColor);
  }
  syncLoginItemSettings(settings);
  syncMonitorProfileShortcuts(settings);
  updateTrayMenu();
  brightnessService.applySchedule(true).catch(() => {});
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('settings-updated', settings);
    }
  });
  return true;
});

// Daily Activity History IPC
ipcMain.handle('get-daily-activity', () => {
  try {
    const currentGames = store.getGames();
    const { updatedCount, games } = steamPlaytimeService.syncGamesPlaytime(currentGames, store);
    if (updatedCount > 0) {
      store.saveGames(games);
      const updatedActivity = store.getActivity();
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('daily-activity-updated', updatedActivity);
        }
      });
    }
  } catch (err) {
    console.warn('get-daily-activity auto-sync failed:', err);
  }
  return store.getActivity();
});

ipcMain.handle('record-daily-activity', (_event, dateStr: string, minutes: number) => {
  store.recordDailyActivity(dateStr, minutes);
  const updatedActivity = store.getActivity();
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('daily-activity-updated', updatedActivity);
    }
  });
  return true;
});

ipcMain.handle('get-recommended-games', async (_event, options?: { platform?: string; store?: string; genre?: string; query?: string; yearFrom?: number; yearTo?: number; excludeTitles?: string[] }) => {
  const settings = store.getSettings();
  const libraryGames = store.getGames();
  const filterAdult = settings.filterAdultGames !== false;
  return gameDiscoveryService.getRecommendedGames({
    ...options,
    rawgApiKey: settings.rawgApiKey,
    libraryGames,
    filterAdult,
  });
});

ipcMain.handle('get-steam-releases', async (_event, args?: { year?: number; month?: number }) => {
  const settings = store.getSettings();
  const filterAdult = settings.filterAdultGames !== false; // Default true
  return steamDiscoveryService.getReleases(args?.year, args?.month, filterAdult);
});

ipcMain.handle('ask-gemini-recommended-games', async (_event, args: { prompt: string; apiKey?: string; excludeTitles?: string[] }) => {
  const settings = store.getSettings();
  const apiKey = args.apiKey || settings.geminiApiKey || '';
  const filterAdult = settings.filterAdultGames !== false;
  return geminiService.getAiRecommendations(args.prompt, apiKey, {
    excludeTitles: args.excludeTitles,
    filterAdult,
  });
});

ipcMain.handle('get-pulse-data', async (_event, forceRefresh?: boolean) => {
  try {
    const currentGames = store.getGames();
    const { updatedCount, games } = steamPlaytimeService.syncGamesPlaytime(currentGames, store);
    if (updatedCount > 0) {
      store.saveGames(games);
    }
  } catch (err) {
    console.warn('get-pulse-data auto-sync failed:', err);
  }
  return gamePulseService.getPulseData(Boolean(forceRefresh));
});

ipcMain.handle('get-recent-achievements', async (_event, limit?: number) => {
  const steamAchs = steamAchievementService.getRecentAchievements(limit || 6);
  if (steamAchs.length > 0) return steamAchs;
  return galaxyDbService.getRecentAchievements(limit || 6);
});

ipcMain.handle('get-game-achievement-progress', async (_event, appId: string) => {
  return steamAchievementService.getGameAchievementProgress(appId);
});

// App Update IPC Handlers
ipcMain.handle('check-for-updates', async () => {
  return updaterService.checkForUpdates();
});

ipcMain.handle('download-update', async (_event, args: { downloadUrl: string; fileName: string }) => {
  return updaterService.downloadUpdate(args.downloadUrl, args.fileName, (progress) => {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('update-download-progress', progress);
      }
    });
  });
});

ipcMain.handle('install-update', async (_event, installerPath?: string) => {
  isQuitting = true;
  return updaterService.installAndRestart(installerPath);
});

ipcMain.handle('reset-launcher-data', () => {
  const dataDir = app.getPath('userData');
  const gamesFile = path.join(dataDir, 'games.json');
  const accountsFile = path.join(dataDir, 'store-accounts.json');
  const epicTokensFile = path.join(dataDir, 'epic-tokens.json');
  const mediaCache = path.join(dataDir, 'media-cache');

  try {
    if (fs.existsSync(gamesFile)) fs.unlinkSync(gamesFile);
    if (fs.existsSync(accountsFile)) fs.unlinkSync(accountsFile);
    if (fs.existsSync(epicTokensFile)) fs.unlinkSync(epicTokensFile);
    if (fs.existsSync(mediaCache)) fs.rmSync(mediaCache, { recursive: true, force: true });
  } catch (err) {
    console.error('Error clearing data:', err);
  }

  // Clear Epic service tokens from memory
  epicDirectService.clearTokens();

  const freshGames = store.getGames();
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('games-updated', freshGames);
      win.webContents.send('store-accounts-updated', []);
    }
  });

  return freshGames;
});

// Local Backup & Restore IPC (Settings, API Keys, and Playtime - NO store credentials)
ipcMain.handle('export-backup', async () => {
  if (!mainWindow) return { success: false, message: 'Main window not available' };

  const defaultDate = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Aegis Hub Local Backup',
    defaultPath: `aegis-backup-${defaultDate}.json`,
    filters: [{ name: 'JSON Backup', extensions: ['json'] }],
  });

  if (result.canceled || !result.filePath) {
    return { success: false, canceled: true };
  }

  try {
    const settings = store.getSettings();
    // Exclude store accounts and tokens - strictly export settings & API keys
    const safeSettings: Partial<LauncherSettings> = {
      geminiApiKey: settings.geminiApiKey,
      rawgApiKey: settings.rawgApiKey,
      steamGridDbApiKey: settings.steamGridDbApiKey,
      closeOnLaunch: settings.closeOnLaunch,
      minimizeToTray: settings.minimizeToTray,
      closeToTray: settings.closeToTray,
      autoScanOnStartup: settings.autoScanOnStartup,
      libraryViewMode: settings.libraryViewMode,
      gridSize: settings.gridSize,
      sortBy: settings.sortBy,
      sortOrder: settings.sortOrder,
      scanPaths: settings.scanPaths,
      defaultFilter: settings.defaultFilter,
      defaultPlatform: settings.defaultPlatform,
      showHiddenGamesCollection: settings.showHiddenGamesCollection,
      showPlatformBadges: settings.showPlatformBadges,
      autoCheckUpdates: settings.autoCheckUpdates,
      trayIconColor: settings.trayIconColor,
    };

    const dailyActivity = store.getActivity();
    const games = store.getGames();

    // Export games with artwork, metadata, and custom properties
    const backupGames = games.map((g) => {
      let exportCover = g.coverUrl || '';
      let exportBanner = g.bannerUrl || '';
      let coverBase64: string | undefined;
      let bannerBase64: string | undefined;

      // For Steam games, ensure public CDN url is exported so it's portable
      if (g.platform === 'steam' && g.storeId) {
        if (!exportCover || exportCover.startsWith('aegis-media')) {
          exportCover = `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.storeId}/library_600x900.jpg`;
        }
        if (!exportBanner || exportBanner.startsWith('aegis-media')) {
          exportBanner = `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.storeId}/library_hero.jpg`;
        }
      } else {
        // If local custom image exists on disk and is reasonable size (<= 300KB), embed base64
        if (exportCover && exportCover.startsWith('aegis-media:///')) {
          try {
            let p = exportCover.replace(/^aegis-media:\/\/(?:local\/)?/i, '').replace(/^file:\/\/\/?/i, '');
            p = decodeURIComponent(p).replace(/^[/\\]+/, '');
            if (fs.existsSync(p)) {
              const stat = fs.statSync(p);
              if (stat.size <= 300 * 1024) {
                coverBase64 = `data:image/jpeg;base64,${fs.readFileSync(p).toString('base64')}`;
              }
            }
          } catch {}
        }
        if (exportBanner && exportBanner.startsWith('aegis-media:///')) {
          try {
            let p = exportBanner.replace(/^aegis-media:\/\/(?:local\/)?/i, '').replace(/^file:\/\/\/?/i, '');
            p = decodeURIComponent(p).replace(/^[/\\]+/, '');
            if (fs.existsSync(p)) {
              const stat = fs.statSync(p);
              if (stat.size <= 400 * 1024) {
                bannerBase64 = `data:image/jpeg;base64,${fs.readFileSync(p).toString('base64')}`;
              }
            }
          } catch {}
        }
      }

      return {
        id: g.id,
        title: g.title,
        platform: g.platform,
        storeId: g.storeId,
        executablePath: g.executablePath,
        launchArgs: g.launchArgs,
        installPath: g.installPath,
        installUrl: g.installUrl,
        coverUrl: exportCover,
        bannerUrl: exportBanner,
        coverBase64,
        bannerBase64,
        logoUrl: g.logoUrl,
        iconUrl: g.iconUrl,
        description: g.description,
        summary: g.summary,
        developer: g.developer,
        publisher: g.publisher,
        releaseDate: g.releaseDate,
        genres: g.genres,
        tags: g.tags,
        rating: g.rating,
        favorite: g.favorite || false,
        hidden: g.hidden || false,
        installed: g.installed !== false,
        playtimeMinutes: g.playtimeMinutes || 0,
        lastPlayed: g.lastPlayed,
      };
    });

    // For backwards compatibility with v1 restore tools
    const gamesPlaytime = backupGames.map((g) => ({
      id: g.id,
      title: g.title,
      platform: g.platform,
      storeId: g.storeId,
      playtimeMinutes: g.playtimeMinutes,
      lastPlayed: g.lastPlayed,
      favorite: g.favorite,
      hidden: g.hidden,
    }));

    const backupPayload = {
      backupVersion: 2,
      app: 'Aegis Hub',
      exportedAt: new Date().toISOString(),
      settings: safeSettings,
      dailyActivity,
      games: backupGames,
      gamesPlaytime,
    };

    fs.writeFileSync(result.filePath, JSON.stringify(backupPayload, null, 2), 'utf-8');
    return { success: true, filePath: result.filePath, gamesCount: backupGames.length };
  } catch (err: any) {
    console.error('Failed to export backup:', err);
    return { success: false, message: err?.message || 'Error exporting backup' };
  }
});

ipcMain.handle('import-backup', async () => {
  if (!mainWindow) return { success: false, message: 'Main window not available' };

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Aegis Hub Backup File',
    properties: ['openFile'],
    filters: [{ name: 'JSON Backup', extensions: ['json'] }],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, canceled: true };
  }

  try {
    const filePath = result.filePaths[0];
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(raw);

    if (!data || typeof data !== 'object') {
      return { success: false, message: 'Invalid backup file format.' };
    }

    // 1. Restore settings & API keys
    if (data.settings && typeof data.settings === 'object') {
      const current = store.getSettings();
      const updatedSettings: LauncherSettings = {
        ...current,
        ...(data.settings.geminiApiKey ? { geminiApiKey: data.settings.geminiApiKey } : {}),
        ...(data.settings.rawgApiKey ? { rawgApiKey: data.settings.rawgApiKey } : {}),
        ...(data.settings.steamGridDbApiKey ? { steamGridDbApiKey: data.settings.steamGridDbApiKey } : {}),
        ...(data.settings.closeOnLaunch !== undefined ? { closeOnLaunch: data.settings.closeOnLaunch } : {}),
        ...(data.settings.minimizeToTray !== undefined ? { minimizeToTray: data.settings.minimizeToTray } : {}),
        ...(data.settings.closeToTray !== undefined ? { closeToTray: data.settings.closeToTray } : {}),
        ...(data.settings.autoScanOnStartup !== undefined ? { autoScanOnStartup: data.settings.autoScanOnStartup } : {}),
        ...(data.settings.libraryViewMode ? { libraryViewMode: data.settings.libraryViewMode } : {}),
        ...(data.settings.gridSize ? { gridSize: data.settings.gridSize } : {}),
        ...(data.settings.sortBy ? { sortBy: data.settings.sortBy } : {}),
        ...(data.settings.sortOrder ? { sortOrder: data.settings.sortOrder } : {}),
        ...(Array.isArray(data.settings.scanPaths) ? { scanPaths: data.settings.scanPaths } : {}),
        ...(data.settings.defaultFilter ? { defaultFilter: data.settings.defaultFilter } : {}),
        ...(data.settings.defaultPlatform ? { defaultPlatform: data.settings.defaultPlatform } : {}),
        ...(data.settings.showHiddenGamesCollection !== undefined ? { showHiddenGamesCollection: data.settings.showHiddenGamesCollection } : {}),
        ...(data.settings.showPlatformBadges !== undefined ? { showPlatformBadges: data.settings.showPlatformBadges } : {}),
        ...(data.settings.autoCheckUpdates !== undefined ? { autoCheckUpdates: data.settings.autoCheckUpdates } : {}),
        ...(data.settings.trayIconColor ? { trayIconColor: data.settings.trayIconColor } : {}),
      };
      store.saveSettings(updatedSettings);
    }

    // 2. Restore daily activity (merge with existing so no days are lost)
    if (data.dailyActivity && typeof data.dailyActivity === 'object') {
      const currentActivity = store.getActivity();
      const mergedActivity = { ...currentActivity };
      for (const [dateStr, mins] of Object.entries(data.dailyActivity)) {
        if (typeof mins === 'number' && mins > 0) {
          mergedActivity[dateStr] = Math.max(mergedActivity[dateStr] || 0, mins);
        }
      }
      store.saveActivity(mergedActivity);
    }

    // 3. Helper validation functions to prevent broken paths & missing files
    const resolveBackupArtworkUrl = (imgSrc?: string): string => {
      if (!imgSrc || typeof imgSrc !== 'string') return '';
      const trimmed = imgSrc.trim();
      if (!trimmed) return '';

      // Web URLs or embedded Data URIs are directly accessible
      if (
        trimmed.startsWith('http://') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('data:image/')
      ) {
        return trimmed;
      }

      // Check local file path
      try {
        let localPath = trimmed
          .replace(/^(?:aegis|nexus)-media:\/\/(?:local\/)?/i, '')
          .replace(/^file:\/\/\/?/i, '');
        localPath = decodeURIComponent(localPath);
        while (localPath.startsWith('/') || localPath.startsWith('\\')) {
          localPath = localPath.slice(1);
        }

        // 1. Direct path check
        if (fs.existsSync(localPath)) {
          return `aegis-media:///${localPath.replace(/\\/g, '/')}`;
        }

        // 2. Migration check: if from dev folder (game-launcher) to prod (Aegis Hub) or vice-versa
        const appUserData = app.getPath('userData');
        const fileName = path.basename(localPath);
        const isCover = localPath.includes('covers');
        const subDir = isCover ? 'covers' : 'banners';
        const migratedTarget = path.join(appUserData, 'media-cache', subDir, fileName);

        if (fs.existsSync(migratedTarget)) {
          return `aegis-media:///${migratedTarget.replace(/\\/g, '/')}`;
        }

        // If source file exists in older appdata path, copy it over to current userData
        const altUserData = localPath.includes('game-launcher')
          ? localPath.replace(/game-launcher/gi, 'Aegis Hub')
          : localPath.replace(/Aegis Hub/gi, 'game-launcher');

        if (fs.existsSync(altUserData)) {
          try {
            fs.mkdirSync(path.dirname(migratedTarget), { recursive: true });
            fs.copyFileSync(altUserData, migratedTarget);
            return `aegis-media:///${migratedTarget.replace(/\\/g, '/')}`;
          } catch {}
        }
      } catch {
        // Fallback
      }

      return '';
    };

    const isExecutableAccessible = (exePath?: string): boolean => {
      if (!exePath || typeof exePath !== 'string') return false;
      const trimmed = exePath.trim();
      if (!trimmed) return false;
      // Store launcher protocol URIs (e.g. steam://rungameid/..., com.epicgames.launcher://, uplay://, origin2://)
      if (/^[a-z0-9+.-]+:\/\//i.test(trimmed)) {
        return true;
      }
      // Filesystem path
      try {
        return fs.existsSync(trimmed);
      } catch {
        return false;
      }
    };

    // 4. Restore games, metadata, custom artwork, playtime, and status
    let updatedGamesCount = 0;
    let addedGamesCount = 0;
    const currentGames = store.getGames();
    const currentGamesMap = new Map<string, Game>();
    for (const g of currentGames) {
      if (g.id) currentGamesMap.set(g.id, g);
    }

    const backupList: any[] = Array.isArray(data.games)
      ? data.games
      : Array.isArray(data.gamesPlaytime)
      ? data.gamesPlaytime
      : [];

    const resolveArtwork = (
      rawUrl?: string,
      base64?: string,
      platform?: string,
      storeId?: string,
      isHero?: boolean
    ): string => {
      if (base64 && typeof base64 === 'string' && base64.startsWith('data:image/')) {
        return base64;
      }
      if (rawUrl && typeof rawUrl === 'string') {
        const trimmed = rawUrl.trim();
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:image/')) {
          return trimmed;
        }
        const local = resolveBackupArtworkUrl(trimmed);
        if (local) return local;
      }
      if (platform === 'steam' && storeId) {
        return isHero
          ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${storeId}/library_hero.jpg`
          : `https://cdn.cloudflare.steamstatic.com/steam/apps/${storeId}/library_600x900.jpg`;
      }
      return '';
    };

    const newGamesToAdd: Game[] = [];

    for (const b of backupList) {
      if (!b || typeof b !== 'object') continue;

      try {
        // Try finding matching existing game in current library
        let existing =
          (b.id && currentGamesMap.get(b.id)) ||
          currentGames.find(
            (g) =>
              (b.storeId && g.storeId && b.platform === g.platform && String(b.storeId) === String(g.storeId)) ||
              (b.title && g.title && b.title.trim().toLowerCase() === g.title.trim().toLowerCase())
          );

        const cleanT = (b.title || '').trim();
        const knownArt = cleanT ? await lookupGameArtwork(cleanT, b.platform) : null;

        if (existing) {
          let modified = false;

          // 1. Playtime & Last Played (keep highest / most recent)
          if (typeof b.playtimeMinutes === 'number' && b.playtimeMinutes > (existing.playtimeMinutes || 0)) {
            existing.playtimeMinutes = b.playtimeMinutes;
            modified = true;
          }
          if (b.lastPlayed && (!existing.lastPlayed || new Date(b.lastPlayed) > new Date(existing.lastPlayed))) {
            existing.lastPlayed = b.lastPlayed;
            modified = true;
          }
          if (b.favorite !== undefined && b.favorite !== existing.favorite) {
            existing.favorite = b.favorite;
            modified = true;
          }
          if (b.hidden !== undefined && b.hidden !== existing.hidden) {
            existing.hidden = b.hidden;
            modified = true;
          }

          // 2. Custom Title (apply customized title from backup)
          if (b.title && typeof b.title === 'string' && b.title.trim() && b.title.trim() !== existing.title) {
            existing.title = b.title.trim();
            modified = true;
          }

          // 3. Covers & Banners
          let resolvedCover = resolveArtwork(b.coverUrl, b.coverBase64, b.platform, b.storeId, false);
          let resolvedBanner = resolveArtwork(b.bannerUrl, b.bannerBase64, b.platform, b.storeId, true);
          const resolvedIcon = resolveBackupArtworkUrl(b.iconUrl);
          const resolvedLogo = resolveBackupArtworkUrl(b.logoUrl);

          if (!resolvedCover && knownArt?.coverUrl) {
            resolvedCover = knownArt.coverUrl;
          }
          if (!resolvedBanner && knownArt?.bannerUrl) {
            resolvedBanner = knownArt.bannerUrl;
          }

          if (resolvedCover && resolvedCover !== existing.coverUrl) {
            existing.coverUrl = resolvedCover;
            modified = true;
          }
          if (resolvedBanner && resolvedBanner !== existing.bannerUrl) {
            existing.bannerUrl = resolvedBanner;
            modified = true;
          }
          if (resolvedIcon && resolvedIcon !== existing.iconUrl) {
            existing.iconUrl = resolvedIcon;
            modified = true;
          }
          if (resolvedLogo && resolvedLogo !== existing.logoUrl) {
            existing.logoUrl = resolvedLogo;
            modified = true;
          }

          // 4. Metadata: description, summary, genres, developer, publisher
          if (b.description && typeof b.description === 'string' && b.description.trim()) {
            const isBDescGeneric = gameCategoryService.isGenericDescription(b.description, b.title);
            const isExistingDescGeneric = !existing.description || gameCategoryService.isGenericDescription(existing.description, existing.title);
            if (!isBDescGeneric) {
              if (existing.description !== b.description) {
                existing.description = b.description;
                modified = true;
              }
            } else if (isExistingDescGeneric && knownArt?.description) {
              existing.description = knownArt.description;
              modified = true;
            }
          } else if ((!existing.description || gameCategoryService.isGenericDescription(existing.description, existing.title)) && knownArt?.description) {
            existing.description = knownArt.description;
            modified = true;
          }

          if (b.summary && typeof b.summary === 'string' && b.summary.trim()) {
            existing.summary = b.summary;
            modified = true;
          } else if (!existing.summary && knownArt?.description) {
            existing.summary = knownArt.description;
            modified = true;
          }

          if (Array.isArray(b.genres) && b.genres.length > 0 && (!existing.genres || existing.genres.length === 0)) {
            existing.genres = b.genres;
            modified = true;
          } else if ((!existing.genres || existing.genres.length === 0) && knownArt?.genres) {
            existing.genres = knownArt.genres;
            modified = true;
          }

          if (b.developer && (!existing.developer || existing.developer === 'Unknown')) {
            existing.developer = b.developer;
            modified = true;
          } else if ((!existing.developer || existing.developer === 'Unknown') && knownArt?.developer) {
            existing.developer = knownArt.developer;
            modified = true;
          }

          if (b.publisher && (!existing.publisher || existing.publisher === 'Independent')) {
            existing.publisher = b.publisher;
            modified = true;
          }

          if (modified) {
            updatedGamesCount++;
          }
        } else {
          // Game not currently in library.
          // Skip if it is a manual or emulator game whose executable/ROM no longer exists on disk
          if (b.platform === 'manual' || b.platform === 'emulator') {
            if (!isExecutableAccessible(b.executablePath)) {
              continue;
            }
          }

          let finalCover = resolveArtwork(b.coverUrl, b.coverBase64, b.platform, b.storeId, false);
          let finalBanner = resolveArtwork(b.bannerUrl, b.bannerBase64, b.platform, b.storeId, true);
          if (!finalCover && knownArt?.coverUrl) finalCover = knownArt.coverUrl;
          if (!finalBanner && knownArt?.bannerUrl) finalBanner = knownArt.bannerUrl;

          let desc = b.description || '';
          if ((!desc || gameCategoryService.isGenericDescription(desc, b.title)) && knownArt?.description) {
            desc = knownArt.description;
          }

          const newGame: Game = {
            id: b.id || `game-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            title: b.title || 'Unknown Title',
            platform: b.platform || 'manual',
            executablePath: b.executablePath || '',
            launchArgs: b.launchArgs,
            installPath: b.installPath,
            installUrl: b.installUrl,
            coverUrl: finalCover,
            bannerUrl: finalBanner,
            iconUrl: resolveBackupArtworkUrl(b.iconUrl) || undefined,
            logoUrl: resolveBackupArtworkUrl(b.logoUrl) || undefined,
            description: desc,
            summary: b.summary || (knownArt?.description ? knownArt.description : undefined),
            genres: Array.isArray(b.genres) && b.genres.length > 0 ? b.genres : (knownArt?.genres || ['PC Game']),
            tags: Array.isArray(b.tags) ? b.tags : [],
            developer: b.developer || knownArt?.developer,
            publisher: b.publisher,
            releaseDate: b.releaseDate || knownArt?.releaseDate,
            rating: typeof b.rating === 'number' ? b.rating : undefined,
            favorite: Boolean(b.favorite),
            hidden: Boolean(b.hidden),
            installed: b.installed !== false,
            playtimeMinutes: typeof b.playtimeMinutes === 'number' ? b.playtimeMinutes : 0,
            lastPlayed: b.lastPlayed,
          };

          newGamesToAdd.push(newGame);
          currentGamesMap.set(newGame.id, newGame);
          addedGamesCount++;
        }
      } catch (errItem) {
        console.warn('Skipping corrupt backup game item:', errItem);
      }
    }

    const finalGames = [...currentGames, ...newGamesToAdd];

    // Always persist restored state and notify UI immediately
    store.saveGames(finalGames);
    const windows = BrowserWindow.getAllWindows();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send('games-updated', finalGames);
      }
    }

    // Auto-recovery background worker: asynchronously fetch missing covers and descriptions for any local/emulator games
    setImmediate(async () => {
      try {
        const gamesList = store.getGames();
        let changed = false;
        let batchCounter = 0;

        for (const g of gamesList) {
          const needsCover =
            !g.coverUrl ||
            g.coverUrl.trim() === '' ||
            g.coverUrl.startsWith('data:image/svg') ||
            g.coverUrl.includes('placeholder');
          const needsDesc =
            !g.description ||
            g.description.trim() === '' ||
            gameCategoryService.isGenericDescription(g.description, g.title);

          if (!needsCover && !needsDesc) continue;

          try {
            const art = await lookupGameArtwork(g.title, g.platform === 'emulator' ? (g.storeId || 'emulator') : g.platform);
            if (art) {
              if (needsCover && art.coverUrl) {
                g.coverUrl = art.coverUrl;
                if (art.bannerUrl && (!g.bannerUrl || g.bannerUrl.startsWith('data:image/svg'))) {
                  g.bannerUrl = art.bannerUrl;
                }
                changed = true;
              }
              if (needsDesc && art.description) {
                g.description = art.description;
                if (!g.summary) g.summary = art.description;
                changed = true;
              }
              if (art.developer && (!g.developer || g.developer === 'Unknown')) {
                g.developer = art.developer;
                changed = true;
              }
              if (art.genres && (!g.genres || g.genres.length === 0 || g.genres[0] === 'PC Game')) {
                g.genres = art.genres;
                changed = true;
              }
            }

            // If still missing description, try category service
            if (!g.description || gameCategoryService.isGenericDescription(g.description, g.title)) {
              const cat = await gameCategoryService.fetchCategoriesForGame({
                title: g.title,
                platform: g.platform,
                storeId: g.storeId,
              });
              if (cat && (cat.description || cat.summary)) {
                g.description = (cat.description || cat.summary)!;
                if (!g.summary) g.summary = cat.summary || cat.description;
                changed = true;
              }
            }

            if (changed) {
              batchCounter++;
              if (batchCounter % 3 === 0) {
                store.saveGames(gamesList);
                BrowserWindow.getAllWindows().forEach((win) => {
                  if (!win.isDestroyed()) win.webContents.send('games-updated', gamesList);
                });
              }
            }
          } catch (e) {
            console.warn(`Auto-recovery error for game "${g.title}":`, e);
          }
        }

        if (changed) {
          store.saveGames(gamesList);
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) win.webContents.send('games-updated', gamesList);
          });
        }
      } catch (e) {
        console.warn('Backup auto-recovery worker failed:', e);
      }
    });

    const currentSettings = store.getSettings();
    return {
      success: true,
      updatedGamesCount,
      addedGamesCount,
      settings: currentSettings,
      games: finalGames,
      dailyActivity: store.getActivity(),
    };
  } catch (err: any) {
    console.error('Failed to import backup:', err);
    return { success: false, message: err?.message || 'Error restoring backup' };
  }
});

// Artwork Lookup & Caching IPC
ipcMain.handle('search-artwork', async (_event, title: string, platformOrEmuId?: string) => {
  return await lookupGameArtwork(title, platformOrEmuId);
});

ipcMain.handle(
  'search-artwork-suggestions',
  async (
    _event,
    title: string,
    platformOrEmuId?: string,
    options?: { includeWeb?: boolean; includeRetro?: boolean }
  ) => {
    const settings = store.getSettings();
    return await imageManager.searchArtworkSuggestions(title, platformOrEmuId, {
      ...options,
      steamGridDbApiKey: settings.steamGridDbApiKey,
      rawgApiKey: settings.rawgApiKey,
    });
  }
);

ipcMain.handle('cache-image', async (_event, { url, type, gameId }: { url: string; type: 'cover' | 'banner'; gameId: string }) => {
  return await imageManager.cacheRemoteImage(url, type, gameId);
});

ipcMain.handle('to-media-url', (_event, localPath: string) => {
  return imageManager.toMediaUrl(localPath);
});

// Auto-fetch missing artwork from online stores for Local and cloud games
ipcMain.handle('auto-fetch-all-missing-artwork', async () => {
  const currentGames = store.getGames();
  let updatedCount = 0;

  for (const game of currentGames) {
    let storeId = game.storeId;
    if (!storeId && game.executablePath) {
      const match = game.executablePath.match(/steam:\/\/rungameid\/(\d+)/);
      if (match) storeId = match[1];
    }
    if (!storeId && game.id.startsWith('steam-')) {
      const match = game.id.match(/steam-(\d+)/);
      if (match) storeId = match[1];
    }

    const isMissingCover =
      !game.coverUrl ||
      game.coverUrl.startsWith('data:image/svg') ||
      game.coverUrl.includes('placeholder');

    if (isMissingCover) {
      if (game.platform === 'steam' && storeId) {
        game.storeId = storeId;
        game.coverUrl = `https://cdn.cloudflare.steamstatic.com/steam/apps/${storeId}/library_600x900.jpg`;
        game.bannerUrl = `https://cdn.cloudflare.steamstatic.com/steam/apps/${storeId}/library_hero.jpg`;
        updatedCount++;
        continue;
      }

      // Online lookup (Libretro Boxarts + Wikipedia + Steam Store API + GOG Catalog API)
      const platformOrEmuId = game.platform === 'emulator' ? (game.storeId || 'emulator') : game.platform;
      const art = await lookupGameArtwork(game.title, platformOrEmuId);
      if (art && art.coverUrl) {
        game.coverUrl = art.coverUrl;
        if (art.bannerUrl && (!game.bannerUrl || game.bannerUrl.startsWith('data:image/svg'))) {
          game.bannerUrl = art.bannerUrl;
        }
        if (art.genres && (!game.genres || game.genres.length === 0 || game.genres[0] === 'PC Game')) {
          game.genres = art.genres;
        }
        if (art.developer && !game.developer) {
          game.developer = art.developer;
        }
        updatedCount++;
      }
    }
  }

  if (updatedCount > 0) {
    store.saveGames(currentGames);
  }

  return { updatedCount, games: currentGames };
});

function resolveEmulatorSystemHint(storeId?: string): string {
  if (!storeId) return 'emulator';
  const configs = emulatorService.getSavedConfigs();
  const emu = configs.find((c) => c.id === storeId);
  if (emu) {
    if (emu.systemKey && emu.systemKey !== 'custom') {
      return emu.systemKey;
    }
    if (emu.consoleName) {
      return emu.consoleName.toLowerCase().trim();
    }
    if (emu.name) {
      return emu.name.toLowerCase().trim();
    }
  }
  return storeId;
}

// Bulk Scrape metadata and artwork for all emulated games
ipcMain.handle(
  'scrape-all-emulators-metadata',
  async (_event, options?: { emulatorId?: string; forceRefresh?: boolean }) => {
    const currentGames = store.getGames();
    const targetEmuId = options?.emulatorId && options.emulatorId !== 'all' ? options.emulatorId : undefined;
    const forceRefresh = options?.forceRefresh ?? true;

    const emuGames = currentGames.filter(
      (g) => g.platform === 'emulator' && !g.hidden && (!targetEmuId || g.storeId === targetEmuId)
    );
    let updatedCount = 0;
    const total = emuGames.length;

    for (let i = 0; i < emuGames.length; i++) {
      const game = emuGames[i];
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('scraper-progress', {
          current: i + 1,
          total,
          gameTitle: game.title,
          coverUrl: game.coverUrl,
        });
      }

      try {
        const platformOrEmuId = resolveEmulatorSystemHint(game.storeId);
        const rawRomTitle =
          game.executablePath && game.title.split(/\s+/).length <= 1
            ? path.basename(game.executablePath)
            : game.title;
        const meta = await scrapeEmulatorGameMetadata(rawRomTitle, platformOrEmuId);
        // Brief pause between requests to prevent API rate limiting
        await new Promise((r) => setTimeout(r, 200));
        if (meta) {
          let changed = false;
          const isCustomLocalCover = Boolean(game.coverUrl && game.coverUrl.startsWith('aegis-media://'));
          const isPlaceholderCover =
            !game.coverUrl ||
            game.coverUrl.startsWith('data:image/svg') ||
            game.coverUrl.includes('placeholder') ||
            game.coverUrl.includes('images.unsplash.com');

          if (meta.coverUrl && (isPlaceholderCover || (forceRefresh && !isCustomLocalCover))) {
            if (game.coverUrl !== meta.coverUrl) {
              game.coverUrl = meta.coverUrl;
              changed = true;
            }
          }

          const isCustomLocalBanner = Boolean(game.bannerUrl && game.bannerUrl.startsWith('aegis-media://'));
          const isPlaceholderBanner =
            !game.bannerUrl ||
            game.bannerUrl.startsWith('data:image/svg') ||
            game.bannerUrl.includes('images.unsplash.com');

          if (meta.bannerUrl && (isPlaceholderBanner || (forceRefresh && !isCustomLocalBanner))) {
            if (game.bannerUrl !== meta.bannerUrl) {
              game.bannerUrl = meta.bannerUrl;
              changed = true;
            }
          }

          if (
            meta.description &&
            (forceRefresh || !game.description || game.description.startsWith('Emulated title for'))
          ) {
            game.description = meta.description;
            changed = true;
          }
          if (meta.developer) {
            game.developer = meta.developer;
            changed = true;
          }
          if (meta.publisher) {
            game.publisher = meta.publisher;
            changed = true;
          }
          if (meta.releaseDate) {
            game.releaseDate = meta.releaseDate;
            changed = true;
          }
          if (meta.genres && meta.genres.length > 0) {
            const isGeneric =
              !game.genres ||
              game.genres.length === 0 ||
              game.genres.every((g) => g === 'Emulated' || g.toLowerCase().includes('retro'));
            if (isGeneric || forceRefresh) {
              game.genres = meta.genres;
              changed = true;
            }
          }
          if (changed) {
            updatedCount++;
          }
        }
      } catch (e: any) {
        console.warn(`[Scraper] Failed to scrape metadata for ${game.title}:`, e?.message);
      }
    }

    if (updatedCount > 0) {
      store.saveGames(currentGames);
    }

    return { updatedCount, totalCount: total, games: currentGames };
  }
);

// Single game metadata scrape
ipcMain.handle('scrape-single-game-metadata', async (_event, gameId: string) => {
  const currentGames = store.getGames();
  const game = currentGames.find((g) => g.id === gameId);
  if (!game) return { success: false, message: 'Game not found' };

  try {
    const systemHint = game.platform === 'emulator' ? resolveEmulatorSystemHint(game.storeId) : (game.storeId || game.platform);
    const meta = await scrapeEmulatorGameMetadata(game.title, systemHint);
    if (meta) {
      if (meta.coverUrl) game.coverUrl = meta.coverUrl;
      if (meta.bannerUrl) game.bannerUrl = meta.bannerUrl;
      if (meta.description) game.description = meta.description;
      if (meta.developer) game.developer = meta.developer;
      if (meta.publisher) game.publisher = meta.publisher;
      if (meta.releaseDate) game.releaseDate = meta.releaseDate;
      if (meta.genres && meta.genres.length > 0) game.genres = meta.genres;

      store.saveGames(currentGames);
      return { success: true, game, games: currentGames };
    }
  } catch (e: any) {
    return { success: false, message: e?.message };
  }
  return { success: false, message: 'No metadata found' };
});

// Store Accounts & Cloud Sync IPC
ipcMain.handle('get-store-accounts', () => {
  return accountService.getAccounts();
});

ipcMain.handle('detect-local-accounts', () => {
  return authManager.detectLocalAccounts();
});

// Real OAuth / Webview Login Window IPC
ipcMain.handle('open-store-login', async (_event, platform: GamePlatform) => {
  try {
    const result = await authManager.openStoreLoginWindow(mainWindow, platform);

    // Save account state
    const accounts = accountService.getAccounts();
    const index = accounts.findIndex(a => a.platform === platform);
    if (index >= 0) {
      accounts[index] = result.account;
    } else {
      accounts.push(result.account);
    }
    accountService.saveAccounts(accounts);

    // Merge newly synced cloud games into library (refresh platform items while preserving favorites & custom art)
    const currentGames = store.getGames();
    const prevMap = new Map<string, Game>();
    for (const g of currentGames.filter(g => g.platform === platform)) {
      if (g.storeId) prevMap.set(g.storeId, g);
      prevMap.set(g.title.toLowerCase().trim(), g);
    }

    const updatedPlatformGames = result.games.map(cg => {
      const prev = (cg.storeId ? prevMap.get(cg.storeId) : undefined) || prevMap.get(cg.title.toLowerCase().trim());
      return mergeSyncedCloudGame(prev, cg);
    });

    const otherGames = currentGames.filter(g => g.platform !== platform);
    const merged = [...otherGames, ...updatedPlatformGames];
    store.saveGames(merged);
    triggerBackgroundGenreSyncIfNeeded(merged);

    return { account: result.account, games: updatedPlatformGames };
  } catch (err: any) {
    console.error('Store login error:', err);
    throw err;
  }
});

ipcMain.handle('sync-store-account', async (_event, { platform, identifier, apiKey }: { platform: GamePlatform; identifier: string; apiKey?: string }) => {
  let result: { account: any; games: Game[] };

  switch (platform) {
    case 'steam':
      result = await accountService.syncSteamAccount(identifier, apiKey);
      break;
    case 'epic':
      result = await accountService.syncEpicAccount(identifier);
      break;
    case 'gog':
      result = await accountService.syncGogAccount(identifier);
      break;
    case 'ea':
      result = await accountService.syncEaAccount(identifier);
      break;
    case 'ubisoft':
      result = await accountService.syncUbisoftAccount(identifier);
      break;
    case 'xbox':
      result = await accountService.syncXboxAccount(identifier);
      break;
    default:
      throw new Error(`Unsupported platform ${platform}`);
  }

  // Update saved accounts list
  const accounts = accountService.getAccounts();
  const index = accounts.findIndex(a => a.platform === platform);
  if (index >= 0) {
    accounts[index] = result.account;
  } else {
    accounts.push(result.account);
  }
  accountService.saveAccounts(accounts);

  // Merge newly synced cloud games into library (refresh platform items while preserving favorites & custom art)
  const currentGames = store.getGames();
  const prevMap = new Map<string, Game>();
  for (const g of currentGames.filter(g => g.platform === platform)) {
    if (g.storeId) prevMap.set(g.storeId, g);
    prevMap.set(g.title.toLowerCase().trim(), g);
  }

  const updatedPlatformGames = result.games.map(cg => {
    const prev = (cg.storeId ? prevMap.get(cg.storeId) : undefined) || prevMap.get(cg.title.toLowerCase().trim());
    return mergeSyncedCloudGame(prev, cg);
  });

  const otherGames = currentGames.filter(g => g.platform !== platform);
  const merged = [...otherGames, ...updatedPlatformGames];
  store.saveGames(merged);
  triggerBackgroundGenreSyncIfNeeded(merged);

  return { account: result.account, games: updatedPlatformGames };
});

ipcMain.handle('disconnect-store-account', (_event, platform: GamePlatform) => {
  if (platform === 'epic') {
    epicDirectService.clearTokens();
  }
  if (platform === 'ea') {
    eaDirectService.clearTokens();
  }
  if (platform === 'ubisoft') {
    ubisoftDirectService.clearTokens();
  }
  if (platform === 'xbox') {
    xboxDirectService.clearTokens();
  }
  const accounts = accountService.getAccounts();
  const target = accounts.find(a => a.platform === platform);
  if (target) {
    target.connected = false;
    target.accountIdentifier = undefined;
    target.totalOwnedGames = 0;
    target.needsReauth = false;
    accountService.saveAccounts(accounts);
  }
  return true;
});

// Cloud Multi-Store Database IPC
ipcMain.handle('has-galaxy-database', () => {
  return galaxyDbService.isAvailable();
});

ipcMain.handle('get-cloud-games', (_event, platform?: GamePlatform) => {
  return galaxyDbService.getCloudGames(platform);
});

ipcMain.handle('import-all-cloud-games', async (_event, platform?: GamePlatform) => {
  const cloudGames = galaxyDbService.getCloudGames(platform);
  const currentGames = store.getGames();
  const currentPlatformStoreIds = new Set(
    currentGames.filter(g => g.storeId).map(g => `${g.platform}-${g.storeId}`)
  );
  const currentPlatformTitles = new Set(
    currentGames.map(g => `${g.platform}-${g.title.toLowerCase().trim()}`)
  );

  const toAdd: Game[] = [];
  for (const cloudGame of cloudGames) {
    const key = `${cloudGame.platform}-${cloudGame.storeId}`;
    const titleKey = `${cloudGame.platform}-${cloudGame.title.toLowerCase().trim()}`;
    if (!currentPlatformStoreIds.has(key) && !currentPlatformTitles.has(titleKey)) {
      toAdd.push(cloudGame);
      currentPlatformStoreIds.add(key);
      currentPlatformTitles.add(titleKey);
    }
  }

  const merged = [...currentGames, ...toAdd];
  store.saveGames(merged);
  triggerBackgroundGenreSyncIfNeeded(merged);

  // Also update accounts counts in store accounts
  const accounts = accountService.getAccounts();
  for (const acc of accounts) {
    const count = merged.filter(g => g.platform === acc.platform).length;
    if (count > 0) {
      acc.totalOwnedGames = count;
      acc.connected = true;
    }
  }
  accountService.saveAccounts(accounts);

  return { addedCount: toAdd.length, total: merged.length, games: merged };
});

// File / Folder selection dialogs
ipcMain.handle('select-file', async (_event, filters: { name: string; extensions: string[] }[]) => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || [
      { name: 'Executables and Shortcuts', extensions: ['exe', 'lnk', 'bat'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('select-folder', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

async function openXboxAppOrInstaller(game: Game): Promise<void> {
  const xboxAppPkgDir = path.join(process.env.LOCALAPPDATA || '', 'Packages', 'Microsoft.GamingApp_8wekyb3d8bbwe');
  const isXboxAppInstalled = fs.existsSync(xboxAppPkgDir);

  // Extract or resolve the 12-character Microsoft Store ProductId (BigId)
  let productId = '';
  if (game.storeId && /^[A-Z0-9]{12}$/i.test(game.storeId)) {
    productId = game.storeId;
  } else if (game.installUrl) {
    const m = game.installUrl.match(/productId=([A-Z0-9]{12})/i);
    if (m) productId = m[1];
  }

  if (!productId && game.storeId && /^\d+$/.test(game.storeId)) {
    productId = await xboxDirectService.resolveStoreProductId(undefined, game.storeId);
  }

  if (isXboxAppInstalled) {
    if (productId) {
      await shell.openExternal(`msxbox://game/?productId=${productId}`);
    } else if (game.installUrl && game.installUrl.startsWith('ms-windows-store://pdp/?PFN=')) {
      await shell.openExternal(game.installUrl);
    } else {
      await shell.openExternal('msxbox://');
    }
  } else {
    // Xbox PC App not installed: open Microsoft Store to install the game or the Xbox App itself (9WZDNCRFHVJL)
    const targetProductId = productId || '9WZDNCRFHVJL';
    await shell.openExternal(`ms-windows-store://pdp/?ProductId=${targetProductId}`);
  }
}

// HDR Control IPC
ipcMain.handle('get-hdr-status', async () => {
  return hdrService.getStatus();
});

ipcMain.handle('set-hdr-status', async (_event, enable: boolean) => {
  const res = await hdrService.setHdr(Boolean(enable));
  mainWindow?.webContents.send('hdr-status-changed', { supported: res.supported, enabled: res.enabled });
  return res;
});

ipcMain.handle('toggle-hdr-status', async () => {
  const res = await hdrService.toggleHdr();
  mainWindow?.webContents.send('hdr-status-changed', { supported: res.supported, enabled: res.enabled });
  return res;
});

// Display Brightness Control IPC
ipcMain.handle('get-brightness-status', async () => {
  return brightnessService.getStatus();
});

ipcMain.handle('set-brightness', async (_event, value: number, smooth = false, monitorId?: string) => {
  return brightnessService.setBrightness(value, smooth, monitorId);
});

ipcMain.handle('get-display-monitors', async () => {
  return displayManagerService.getMonitors();
});

ipcMain.handle(
  'apply-display-mode',
  async (
    _event,
    deviceName: string,
    opts: { width: number; height: number; refreshRate: number; orientation: 0 | 1 | 2 | 3 }
  ) => {
    return displayManagerService.applyMode(deviceName, opts);
  }
);

ipcMain.handle('set-primary-display', async (_event, deviceName: string) => {
  return displayManagerService.setPrimary(deviceName);
});

ipcMain.handle('apply-display-layout', async (_event, positions: Array<{ id: string; x: number; y: number }>) => {
  return displayManagerService.applyLayout(positions);
});

ipcMain.handle('set-display-dpi-scale', async (_event, deviceName: string, scalePercent: number) => {
  return displayManagerService.setDpiScale(deviceName, scalePercent);
});

ipcMain.handle('set-display-hdr', async (_event, deviceName: string, enable: boolean) => {
  const res = displayManagerService.setMonitorHdr(deviceName, enable);
  try {
    const hdr = await hdrService.getStatus();
    mainWindow?.webContents.send('hdr-status-changed', { supported: hdr.supported, enabled: hdr.enabled });
  } catch {}
  return res;
});

ipcMain.handle('identify-displays', async () => {
  await displayManagerService.identifyDisplays();
});

let registeredProfileShortcuts: string[] = [];

function findElectronDisplayForProfileTarget(
  target: { x: number; y: number; primary: boolean; friendlyName?: string } | undefined
): Electron.Display {
  const displays = screen.getAllDisplays();
  if (!target || displays.length <= 1) {
    return screen.getPrimaryDisplay();
  }

  // 1. Prefer exact friendly name match when unique among active Electron displays
  const targetLabel = (target.friendlyName || '').trim().toLowerCase();
  if (targetLabel) {
    const labelMatches = displays.filter((d) => {
      const dl = (d.label || '').trim().toLowerCase();
      return dl && (dl === targetLabel || dl.includes(targetLabel) || targetLabel.includes(dl));
    });
    if (labelMatches.length === 1) {
      return labelMatches[0];
    }
  }

  // 2. Fallback to physical screen coordinates (DIP -> Win32 pixels)
  if (target.primary) {
    return screen.getPrimaryDisplay();
  }

  let best = screen.getPrimaryDisplay();
  let bestDist = Infinity;
  for (const d of displays) {
    const phys = process.platform === 'win32' ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
    const dist = Math.hypot(phys.x - target.x, phys.y - target.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

let windowLayoutRestoreTimer: NodeJS.Timeout | null = null;

function buildTopologyKeyFromEntries(
  entries: Array<{ devicePath: string; active: boolean; width: number; height: number; dpiScale: number }>
): string {
  return entries
    .filter((m) => m.active)
    .map((m) => `${m.devicePath.toLowerCase()}:${m.width}x${m.height}@${m.dpiScale}`)
    .sort()
    .join('|');
}

async function applyMonitorProfileWithLayout(profile: MonitorProfile): Promise<{
  success: boolean;
  message?: string;
  latestMonitors?: Awaited<ReturnType<typeof displayManagerService.getMonitors>>;
}> {
  const knownProfiles = store.getSettings().monitorProfiles || [];
  const currentMonitors = await displayManagerService.getMonitors().catch(() => []);
  const currentMatched =
    currentMonitors.length > 0 ? findMatchingMonitorProfile(currentMonitors, knownProfiles) : null;
  const currentTopoKey = buildTopologyKeyFromEntries(
    currentMonitors.map((m) => ({
      devicePath: m.devicePath,
      active: m.active,
      width: m.currentWidth,
      height: m.currentHeight,
      dpiScale: m.dpiScale,
    }))
  );
  const targetTopoKey = buildTopologyKeyFromEntries(profile.monitors);
  const isDifferentTarget =
    (currentMatched && currentMatched.id !== profile.id) ||
    (!currentMatched && currentTopoKey !== targetTopoKey);

  if (isDifferentTarget) {
    if (currentMatched) {
      windowLayoutService.captureSnapshot(currentMatched.id);
    }
    if (currentTopoKey) {
      windowLayoutService.captureSnapshot(currentTopoKey);
    }
  }

  const res = await displayManagerService.applyProfile(profile);
  if (!res.success) {
    return res;
  }

  await new Promise((r) => setTimeout(r, 500));
  const latestMonitors = await displayManagerService.getMonitors().catch(() => []);
  updateTrayMenu();
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('monitor-profile-applied', profile.name);
    }
  });

  if (isDifferentTarget) {
    if (windowLayoutRestoreTimer) clearTimeout(windowLayoutRestoreTimer);
    windowLayoutRestoreTimer = setTimeout(() => {
      const restoredById = windowLayoutService.restoreSnapshot(profile.id);
      if (restoredById === 0 && targetTopoKey) {
        windowLayoutService.restoreSnapshot(targetTopoKey);
      }
    }, 450);
  }

  setTimeout(() => {
    brightnessService.applySchedule(true).catch(() => {});
  }, 1200);

  return { ...res, latestMonitors };
}

function syncMonitorProfileShortcuts(settings: LauncherSettings) {
  for (const acc of registeredProfileShortcuts) {
    try {
      globalShortcut.unregister(acc);
    } catch {}
  }
  registeredProfileShortcuts = [];

  const profiles = settings.monitorProfiles || [];
  for (const profile of profiles) {
    if (!profile.shortcut || !profile.shortcut.trim()) continue;
    try {
      const ok = globalShortcut.register(profile.shortcut, async () => {
        try {
          // Save original desktop window state BEFORE any topology/window move
          if (profile.runBigPictureOnShortcut && mainWindow && !mainWindow.isDestroyed()) {
            if (!isInBigPicture && !mainWindow.isFullScreen()) {
              saveWindowState(mainWindow);
            }
          }

          const res = await applyMonitorProfileWithLayout(profile);
          if (res.success) {
            const latestMonitors = res.latestMonitors || [];

            if (profile.runBigPictureOnShortcut && mainWindow && !mainWindow.isDestroyed()) {
              const activeProfileEntries = profile.monitors.filter((m) => m.active);
              const targetEntry =
                activeProfileEntries.find((m) => m.devicePath === profile.bigPictureMonitorPath) ||
                activeProfileEntries.find((m) => m.primary) ||
                activeProfileEntries[0];
              const liveMatch = targetEntry
                ? latestMonitors.find((m) => m.active && m.devicePath === targetEntry.devicePath)
                : undefined;

              const matchTarget = liveMatch
                ? {
                    x: liveMatch.bounds.x,
                    y: liveMatch.bounds.y,
                    primary: liveMatch.primary,
                    friendlyName: liveMatch.friendlyName,
                  }
                : targetEntry
                ? {
                    x: targetEntry.x,
                    y: targetEntry.y,
                    primary: targetEntry.primary,
                    friendlyName: targetEntry.friendlyName,
                  }
                : undefined;

              const targetDisplay = findElectronDisplayForProfileTarget(matchTarget);

              // Lock window-state.json updates while relocating for Big Picture
              isInBigPicture = true;
              if (mainWindow.isMinimized()) mainWindow.restore();
              if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
              if (mainWindow.isMaximized()) mainWindow.unmaximize();

              const wa = targetDisplay.workArea;
              mainWindow.setBounds({
                x: wa.x + 40,
                y: wa.y + 40,
                width: Math.min(1280, Math.max(640, wa.width - 80)),
                height: Math.min(720, Math.max(480, wa.height - 80)),
              });
              mainWindow.show();
              mainWindow.focus();
              await new Promise((r) => setTimeout(r, 100));
              mainWindow.webContents.send('restore-big-picture');
            }
          }
        } catch (err) {
          console.warn('[MonitorProfiles] Shortcut apply failed:', err);
        }
      });
      if (ok) {
        registeredProfileShortcuts.push(profile.shortcut);
      }
    } catch (err) {
      console.warn('[MonitorProfiles] Failed to register shortcut:', profile.shortcut, err);
    }
  }
}

ipcMain.handle('set-display-active', async (_event, devicePath: string, enable: boolean) => {
  return displayManagerService.setDisplayActive(devicePath, enable);
});

ipcMain.handle('set-display-color', async (_event, deviceName: string, color: any) => {
  return nvidiaColorService.setColorSettings(deviceName, color);
});

ipcMain.handle('apply-monitor-profile', async (_event, profile: MonitorProfile) => {
  const { success, message } = await applyMonitorProfileWithLayout(profile);
  return { success, message };
});

ipcMain.handle('detect-location', async () => {
  return brightnessService.detectLocation();
});

ipcMain.handle('get-sun-times', async (_event, latitude: number, longitude: number) => {
  return calculateSunTimes(new Date(), latitude, longitude);
});

ipcMain.handle('open-main-window-from-tray', () => {
  if (trayBrightnessWindow && !trayBrightnessWindow.isDestroyed() && trayBrightnessWindow.isVisible()) {
    trayBrightnessWindow.hide();
  }
  if (mainWindow) {
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } else {
    createWindow();
  }
});

function collectInstallDirExes(dirPath?: string, depth = 0, maxDepth = 3): string[] {
  if (!dirPath || depth > maxDepth || !fs.existsSync(dirPath)) return [];
  const results: string[] = [];
  const ignored = /^(unins|crash|redist|vcredist|dxsetup|unitycrash|ue4prereq|ueprereq|easyanticheat|battleye|launcher|gamelaunchhelper)/i;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
        if (!ignored.test(entry.name)) {
          results.push(entry.name.toLowerCase());
        }
      } else if (entry.isDirectory() && depth < maxDepth) {
        results.push(...collectInstallDirExes(path.join(dirPath, entry.name), depth + 1, maxDepth));
      }
    }
  } catch {}
  return Array.from(new Set(results));
}

function checkSteamAppRunning(appId: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', `HKCU\\Software\\Valve\\Steam\\Apps\\${appId}`, '/v', 'Running'],
      { windowsHide: true, timeout: 3000 },
      (err, stdout) => {
        if (err || !stdout) return resolve(false);
        resolve(/Running\s+REG_DWORD\s+0x1\b/i.test(stdout));
      }
    );
  });
}

function checkAnyExeRunning(exeNames: string[]): Promise<boolean> {
  if (exeNames.length === 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      'tasklist.exe',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 4000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve(false);
        const lower = stdout.toLowerCase();
        resolve(exeNames.some((exe) => lower.includes(`"${exe}"`)));
      }
    );
  });
}

function monitorStoreGameSession(game: Game, startTime: number, onClosed: () => void): void {
  const steamAppId = game.platform === 'steam' ? gameInstallationService.extractSteamAppId(game) : null;
  const candidateExes = collectInstallDirExes(game.installPath);

  if (!steamAppId && candidateExes.length === 0) {
    setTimeout(onClosed, 15000);
    return;
  }

  let detectedRunning = false;
  let closed = false;

  const timer = setInterval(async () => {
    if (closed) {
      clearInterval(timer);
      return;
    }

    let isRunningNow = false;
    if (steamAppId) {
      isRunningNow = await checkSteamAppRunning(steamAppId);
    }
    if (!isRunningNow && candidateExes.length > 0) {
      isRunningNow = await checkAnyExeRunning(candidateExes);
    }

    if (isRunningNow) {
      detectedRunning = true;
      return;
    }

    const elapsedMs = Date.now() - startTime;
    // Allow up to 35 seconds for store client splash screen / game startup before concluding it exited
    if (detectedRunning || elapsedMs > 35000) {
      closed = true;
      clearInterval(timer);
      onClosed();
    }
  }, 5000);
}

// Install Game IPC (for uninstalled cloud games)
ipcMain.handle('install-game', async (_event, gameId: string) => {
  const games = store.getGames();
  const game = games.find(g => g.id === gameId);
  if (!game) return { success: false, message: 'Game not found' };

  // Proactively check if the game is already installed on this PC
  if (gameInstallationService.isGameInstalled(game)) {
    game.installed = true;
    if (game.tags) {
      game.tags = game.tags.filter(t => t.toLowerCase() !== 'uninstalled');
    }
    store.saveGames(games);
    mainWindow?.webContents.send('games-updated', games);

    // Launch it seamlessly since it is already installed!
    if (game.executablePath) {
      if (game.executablePath.startsWith('shell:AppsFolder')) {
        const child = spawn('explorer.exe', [game.executablePath], { detached: true, stdio: 'ignore' });
        child.unref();
      } else {
        await shell.openExternal(game.executablePath);
      }
      const startTime = Date.now();
      runningGames.set(game.id, { startTime });
      mainWindow?.webContents.send('game-status-changed', { gameId: game.id, isRunning: true });
    }
    return { success: true, message: 'Game is already installed. Launching now!' };
  }

  if (game.platform === 'xbox') {
    await openXboxAppOrInstaller(game);
    return { success: true };
  }

  if (game.platform === 'epic') {
    const epicUrl = game.installUrl || `https://store.epicgames.com/en-US/browse?q=${encodeURIComponent(game.title)}`;
    await shell.openExternal(epicUrl);
    return { success: true };
  }

  if (game.installUrl) {
    await shell.openExternal(game.installUrl);
    return { success: true };
  }

  if (game.platform === 'steam' && game.storeId) {
    await shell.openExternal(`steam://install/${game.storeId}`);
    return { success: true };
  }

  return { success: false, message: 'No installation URL available for this title.' };
});

// Launch Game Core logic (used by IPC and Tray context menu)
async function launchGameCore(gameId: string): Promise<{ success: boolean; message?: string }> {
  const games = store.getGames();
  const game = games.find(g => g.id === gameId);

  if (!game) {
    return { success: false, message: 'Game not found in library.' };
  }

  // If marked not installed, check if it is physically installed on disk right now
  if (!game.installed) {
    if (gameInstallationService.isGameInstalled(game)) {
      game.installed = true;
      if (game.tags) {
        game.tags = game.tags.filter(t => t.toLowerCase() !== 'uninstalled');
      }
      store.saveGames(games);
    } else if (game.platform === 'xbox') {
      await openXboxAppOrInstaller(game);
      return { success: true, message: 'Opened Xbox app.' };
    } else if (game.installUrl) {
      await shell.openExternal(game.installUrl);
      return { success: true, message: 'Prompted store installer.' };
    }
  }

  const execPath = game.executablePath;
  const startTime = Date.now();

  let hdrAutoActivated = false;
  if (game.autoHdr) {
    try {
      const hdrBefore = await hdrService.getStatus();
      if (hdrBefore.supported && !hdrBefore.enabled) {
        const res = await hdrService.setHdr(true);
        if (res.enabled) {
          hdrAutoActivated = true;
          mainWindow?.webContents.send('hdr-status-changed', { supported: res.supported, enabled: true });
          // Brief pause so the monitor completes its HDR handshake before game swapchain init
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
    } catch (hdrErr) {
      console.warn('[HDR] Failed to auto-enable HDR before launch:', hdrErr);
    }
  }

  const restoreHdrIfNeeded = async () => {
    if (hdrAutoActivated) {
      hdrAutoActivated = false;
      try {
        const res = await hdrService.setHdr(false);
        mainWindow?.webContents.send('hdr-status-changed', { supported: res.supported, enabled: res.enabled });
      } catch (err) {
        console.warn('[HDR] Failed to restore HDR after game exit:', err);
      }
    }
  };

  try {
    // 1. Epic Games Launcher Protocol (preferred for Epic games to sync cloud saves, achievements, and EOS)
    if (game.platform === 'epic') {
      // Use the resolved executablePath which contains the validated 3-part launcher URI
      // (or fallback to apps/${storeId} only if executablePath is missing)
      const epicUri = (execPath && execPath.startsWith('com.epicgames.launcher://'))
        ? execPath
        : (game.storeId ? `com.epicgames.launcher://apps/${game.storeId}?action=launch&silent=true` : '');

      if (epicUri) {
        try {
          await shell.openExternal(epicUri);
          runningGames.set(gameId, { startTime });
          mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: true });

          game.lastPlayed = new Date().toISOString();
          store.saveGames(games);
          updateTrayMenu();

          const currentSettings = store.getSettings();
          if (currentSettings.minimizeToTray && mainWindow) {
            mainWindow.hide();
          }

          monitorStoreGameSession(game, startTime, () => {
            runningGames.delete(gameId);
            restoreHdrIfNeeded();
            mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: false, elapsedMinutes: 0 });
            if (currentSettings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.show();
            }
          });

          return { success: true };
        } catch (epicErr) {
          console.warn('Failed to launch via Epic URI, falling back to executable:', epicErr);
        }
      }
    }

    // 1.5. Windows Store / Xbox UWP AppsFolder Launcher
    if (execPath && execPath.startsWith('shell:AppsFolder')) {
      const child = spawn('explorer.exe', [execPath], { detached: true, stdio: 'ignore' });
      child.unref();
      runningGames.set(gameId, { startTime });
      mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: true });

      game.lastPlayed = new Date().toISOString();
      store.saveGames(games);
      updateTrayMenu();

      const currentSettings = store.getSettings();
      if (currentSettings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.hide();
      }

      monitorStoreGameSession(game, startTime, () => {
        runningGames.delete(gameId);
        restoreHdrIfNeeded();
        mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: false, elapsedMinutes: 0 });
        if (currentSettings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
        }
      });

      return { success: true };
    }

    // 2. URI Protocol Launcher (Steam, GOG Galaxy, etc.)
    if (execPath && execPath.includes('://')) {
      let finalUri = execPath;
      if (game.launchArgs && execPath.startsWith('steam://rungameid/')) {
        const appIdMatch = execPath.match(/steam:\/\/rungameid\/(\d+)/i);
        if (appIdMatch) {
          finalUri = `steam://run/${appIdMatch[1]}//${encodeURIComponent(game.launchArgs)}/`;
        }
      }
      await shell.openExternal(finalUri);
      runningGames.set(gameId, { startTime });
      mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: true });

      game.lastPlayed = new Date().toISOString();
      store.saveGames(games);
      updateTrayMenu();

      const currentSettings = store.getSettings();
      if (currentSettings.minimizeToTray && mainWindow) {
        mainWindow.hide();
      }

      monitorStoreGameSession(game, startTime, () => {
        runningGames.delete(gameId);
        restoreHdrIfNeeded();
        mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: false, elapsedMinutes: 0 });
        if (currentSettings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
        }
      });

      return { success: true };
    }

    // 3. Local Executable Launcher (Manual games, GOG standalone, Emulators, Local .exe)
    let finalExe = execPath;
    const spawnArgs: string[] = [];

    if (game.platform === 'emulator') {
      const configs = emulatorService.getSavedConfigs();
      const emu = configs.find((c) => c.id === game.storeId);
      if (emu && emu.executablePath && fs.existsSync(emu.executablePath)) {
        finalExe = emu.executablePath;
      }
    }

    if (game.launchArgs) {
      const regex = /[^\s"']+|"([^"]*)"|'([^']*)'/g;
      let match;
      while ((match = regex.exec(game.launchArgs)) !== null) {
        spawnArgs.push(match[1] || match[2] || match[0]);
      }
    }

    if (!finalExe || !fs.existsSync(finalExe)) {
      await restoreHdrIfNeeded();
      return {
        success: false,
        message: finalExe
          ? `O executável não foi encontrado no caminho especificado: "${finalExe}"`
          : 'O executável não foi encontrado no caminho especificado.',
      };
    }

    const isBatch = finalExe.toLowerCase().endsWith('.bat') || finalExe.toLowerCase().endsWith('.cmd');

    let gameProcess: ChildProcess | null = null;
    let fallbackAttempted = false;

    const runShellFallback = async () => {
      if (fallbackAttempted) return;
      fallbackAttempted = true;
      runningGames.delete(gameId);

      const err = await shell.openPath(finalExe);
      if (!err) {
        runningGames.set(gameId, { startTime });
        mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: true });

        game.lastPlayed = new Date().toISOString();
        store.saveGames(games);
        updateTrayMenu();

        const currentSettings = store.getSettings();
        if (currentSettings.minimizeToTray && mainWindow) {
          mainWindow.hide();
        }

        monitorStoreGameSession(game, startTime, () => {
          runningGames.delete(gameId);
          restoreHdrIfNeeded();
          mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: false, elapsedMinutes: 1 });
          if (currentSettings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
          }
        });
      } else {
        console.error('shell.openPath failed:', err);
        restoreHdrIfNeeded();
        mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: false });
      }
    };

    try {
      gameProcess = spawn(finalExe, spawnArgs, {
        detached: true,
        cwd: path.dirname(finalExe),
        stdio: 'ignore',
        shell: isBatch,
      });
    } catch (syncErr: any) {
      console.warn('Direct spawn failed synchronously, falling back to shell.openPath:', syncErr);
      await runShellFallback();
      return { success: true };
    }

    // CRITICAL: Attach 'error' handler IMMEDIATELY to prevent Uncaught Exception
    gameProcess.on('error', async (err: any) => {
      console.warn(`gameProcess emitted error for "${finalExe}" (${err?.code}): falling back to shell.openPath`);
      await runShellFallback();
    });

    gameProcess.unref();

    runningGames.set(gameId, { startTime, process: gameProcess });
    mainWindow?.webContents.send('game-status-changed', { gameId, isRunning: true });

    game.lastPlayed = new Date().toISOString();
    store.saveGames(games);
    updateTrayMenu();

    const currentSettings = store.getSettings();
    if (currentSettings.minimizeToTray && mainWindow) {
      mainWindow.hide();
    }

    let processExited = false;
    const handleProcessExit = () => {
      if (processExited || fallbackAttempted) return;
      processExited = true;

      const durationMs = Date.now() - startTime;
      const minutesPlayed = durationMs < 60000 ? (durationMs >= 15000 ? 1 : 0) : Math.round(durationMs / 60000);

      runningGames.delete(gameId);
      restoreHdrIfNeeded();

      if (minutesPlayed > 0) {
        const now = new Date();
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        store.recordDailyActivity(todayStr, minutesPlayed);

        const currentGames = store.getGames();
        const target = currentGames.find(g => g.id === gameId);
        if (target) {
          target.playtimeMinutes = (target.playtimeMinutes || 0) + minutesPlayed;
          target.lastPlayed = new Date().toISOString();
          store.saveGames(currentGames);
          updateTrayMenu();
        }

        const updatedActivity = store.getActivity();
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed()) {
            win.webContents.send('daily-activity-updated', updatedActivity);
          }
        });
      }

      mainWindow?.webContents.send('game-status-changed', {
        gameId,
        isRunning: false,
        elapsedMinutes: minutesPlayed,
      });

      if (currentSettings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
      }
    };

    gameProcess.on('close', handleProcessExit);
    gameProcess.on('exit', handleProcessExit);

    return { success: true };
  } catch (err: any) {
    console.error('Failed to launch game:', err);
    return { success: false, message: err?.message || 'Failed to start game process.' };
  }
}

// Launch Game IPC
ipcMain.handle('launch-game', async (_event, gameId: string) => {
  return await launchGameCore(gameId);
});

// Extract native Windows file/shortcut icon as PNG data URL
ipcMain.handle('get-file-icon', async (_event, rawPath: string): Promise<string | null> => {
  if (!rawPath || typeof rawPath !== 'string') return null;

  let target = rawPath.trim().replace(/^"|"$/g, '');
  if (!target || target.includes('://') || target.startsWith('spotify:') || target.startsWith('steam:')) {
    return null;
  }

  target = target.replace(/%([^%]+)%/g, (_, envVar) => process.env[envVar] || `%${envVar}%`);

  try {
    // If bare executable name (e.g. chrome.exe), resolve full path via where.exe
    if (!target.includes('\\') && !target.includes('/') && !fs.existsSync(target)) {
      const resolved = await new Promise<string | null>((resolve) => {
        execFile('where.exe', [target], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
          if (err || !stdout) return resolve(null);
          const firstLine = stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => l && fs.existsSync(l));
          resolve(firstLine || null);
        });
      });
      if (resolved) target = resolved;
    }

    if (!fs.existsSync(target)) return null;

    let iconSource = target;
    if (target.toLowerCase().endsWith('.lnk')) {
      try {
        const shortcut = shell.readShortcutLink(target);
        if (shortcut.icon && fs.existsSync(shortcut.icon)) {
          iconSource = shortcut.icon;
        } else if (shortcut.target && fs.existsSync(shortcut.target)) {
          iconSource = shortcut.target;
        }
      } catch {}
    }

    // Extract real high-res Windows icon using user32 PrivateExtractIcons / System.Drawing (avoids Electron's generic Win11 stub icon bug)
    const psScript = `
      Add-Type -AssemblyName System.Drawing
      $p = $env:AEGIS_ICON_TARGET
      $bmp = $null
      try {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinIconEx {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern uint PrivateExtractIcons(string szFileName, int nIconIndex, int cxIcon, int cyIcon, IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);
  [DllImport("user32.dll")]
  public static extern bool DestroyIcon(IntPtr hIcon);
}
"@
        $h = New-Object IntPtr[] 1
        $id = New-Object uint[] 1
        $res = [WinIconEx]::PrivateExtractIcons($p, 0, 64, 64, $h, $id, 1, 0)
        if ($res -gt 0 -and $h[0] -ne [IntPtr]::Zero) {
          $ico = [System.Drawing.Icon]::FromHandle($h[0])
          $bmp = $ico.ToBitmap()
          [WinIconEx]::DestroyIcon($h[0]) | Out-Null
        }
      } catch {}
      if ($null -eq $bmp) {
        $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($p)
        if ($null -ne $ico) { $bmp = $ico.ToBitmap() }
      }
      if ($null -ne $bmp) {
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        [Convert]::ToBase64String($ms.ToArray())
      }
    `;

    const base64Png = await new Promise<string | null>((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        {
          windowsHide: true,
          timeout: 6000,
          env: { ...process.env, AEGIS_ICON_TARGET: iconSource },
        },
        (err, stdout) => {
          if (err || !stdout) return resolve(null);
          const trimmed = stdout.trim();
          resolve(trimmed.length > 20 ? trimmed : null);
        }
      );
    });

    if (base64Png) {
      return `data:image/png;base64,${base64Png}`;
    }

    const nativeIcon = await app.getFileIcon(iconSource, { size: 'large' });
    if (nativeIcon && !nativeIcon.isEmpty()) {
      return nativeIcon.toDataURL();
    }
  } catch (err) {
    console.warn('[Icon] Failed to extract file icon:', err);
  }
  return null;
});

// Launch Custom App IPC (Big Picture Quick Start Menu & Settings)
ipcMain.handle('launch-custom-app', async (_event, customApp: { name: string; executablePath: string; arguments?: string }) => {
  if (!customApp || !customApp.executablePath) {
    return { success: false, message: 'No executable path provided' };
  }

  const rawPath = customApp.executablePath.trim();

  // 1. URI Protocols (e.g. discord://, spotify:, steam:, https://)
  if (rawPath.includes('://') || rawPath.startsWith('spotify:') || rawPath.startsWith('steam:')) {
    try {
      await shell.openExternal(rawPath);
      return { success: true };
    } catch (e: any) {
      return { success: false, message: e?.message || 'Failed to open protocol URL' };
    }
  }

  // 2. Expand environment variables like %APPDATA%, %LOCALAPPDATA%, %ProgramFiles%
  const expandedPath = rawPath.replace(/%([^%]+)%/g, (_, n) => process.env[n] || _);

  // 3. Local executable or shortcut
  if (fs.existsSync(expandedPath)) {
    const isExeOrBat = /\.(exe|bat|cmd)$/i.test(expandedPath);
    if (isExeOrBat && customApp.arguments) {
      const spawnArgs: string[] = [];
      const regex = /[^\s"']+|"([^"]*)"|'([^']*)'/g;
      let match;
      while ((match = regex.exec(customApp.arguments)) !== null) {
        spawnArgs.push(match[1] || match[2] || match[0]);
      }
      try {
        const proc = spawn(expandedPath, spawnArgs, {
          detached: true,
          cwd: path.dirname(expandedPath),
          stdio: 'ignore',
          shell: expandedPath.toLowerCase().endsWith('.bat') || expandedPath.toLowerCase().endsWith('.cmd'),
        });
        proc.on('error', async () => {
          await shell.openPath(expandedPath);
        });
        proc.unref();
        return { success: true };
      } catch {
        const err = await shell.openPath(expandedPath);
        if (err) return { success: false, message: err };
        return { success: true };
      }
    }

    const err = await shell.openPath(expandedPath);
    if (err) {
      return { success: false, message: err };
    }
    return { success: true };
  }

  // 4. Try system command / PATH (e.g. 'chrome.exe', 'notepad.exe', 'calc.exe', 'obs64.exe')
  try {
    const proc = spawn(expandedPath, customApp.arguments ? customApp.arguments.split(/\s+/).filter(Boolean) : [], {
      detached: true,
      stdio: 'ignore',
      shell: true,
    });
    proc.on('error', async () => {
      await shell.openExternal(`https://${encodeURIComponent(expandedPath)}`);
    });
    proc.unref();
    return { success: true };
  } catch (e: any) {
    return { success: false, message: e?.message || `Application not found: ${expandedPath}` };
  }
});

// PC Scanners IPC
ipcMain.handle('scan-pc', async () => {
  const [epicGames, gogGames, steamGames, registryGames, xboxGames] = await Promise.all([
    scanEpicGames(),
    scanGogGames(),
    scanSteamGames(),
    scanWindowsRegistryGames(),
    scanXboxGames(),
  ]);

  const currentGames = store.getGames();
  const { updatedCount } = gameInstallationService.syncInstallationStatus(currentGames, true);
  if (updatedCount > 0) {
    store.saveGames(currentGames);
  }

  const allFound = [...epicGames, ...gogGames, ...steamGames, ...registryGames, ...xboxGames];

  const uniqueMap = new Map<string, ScanResult>();
  for (const item of allFound) {
    const key = item.title.toLowerCase().trim();
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, item);
    }
  }

  return Array.from(uniqueMap.values());
});

// Custom folder scanner IPC (Supports single games or entire directory folders recursively)
ipcMain.handle('scan-folder', async (_event, dirPath: string) => {
  const results: ScanResult[] = [];
  if (!fs.existsSync(dirPath)) return results;

  const IGNORED_NAMES = new Set([
    'windows',
    'system volume information',
    '$recycle.bin',
    'node_modules',
    '.git',
    'commonredist',
    '_commonredist',
    'redist',
    'support',
    'directx',
    'easyanticheat',
    'battleye',
    'crashreports',
  ]);

  const EXCLUDE_EXE_PATTERNS = /(unins|crash|reporter|update|setup|installer|patcher|helper|launcher_helper|dxwebsetup|vcredist|dotnet|ue4prereq|eac_|easyanticheat|unitycrash)/i;

  const candidates: { title: string; exePath: string; dir: string }[] = [];

  const inspectDirectory = (dir: string, depth = 0) => {
    if (depth > 3) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const dirExes: string[] = [];

      for (const entry of entries) {
        if (entry.isDirectory()) {
          const lowerName = entry.name.toLowerCase();
          if (!IGNORED_NAMES.has(lowerName)) {
            inspectDirectory(path.join(dir, entry.name), depth + 1);
          }
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
          if (!EXCLUDE_EXE_PATTERNS.test(entry.name)) {
            dirExes.push(entry.name);
          }
        }
      }

      // If this directory has qualifying executables, find the best main game executable
      if (dirExes.length > 0) {
        const dirName = path.basename(dir);
        // Prioritize exe matching folder name, or clean game title
        let chosenExe = dirExes[0];
        const folderClean = dirName.toLowerCase().replace(/[^a-z0-9]/g, '');
        const match = dirExes.find(e => {
          const exeClean = path.parse(e).name.toLowerCase().replace(/[^a-z0-9]/g, '');
          return folderClean.includes(exeClean) || exeClean.includes(folderClean);
        });
        if (match) {
          chosenExe = match;
        }

        const cleanTitle = path.parse(chosenExe).name
          .replace(/[-_]/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());

        candidates.push({
          title: cleanTitle.length > 2 ? cleanTitle : dirName.replace(/[-_]/g, ' '),
          exePath: path.join(dir, chosenExe),
          dir,
        });
      }
    } catch {
      // Skip inaccessible directories
    }
  };

  inspectDirectory(dirPath, 0);

  // De-duplicate candidates by executable path
  const seenExes = new Set<string>();
  for (const cand of candidates) {
    if (seenExes.has(cand.exePath.toLowerCase())) continue;
    seenExes.add(cand.exePath.toLowerCase());

    const art = (await lookupGameArtwork(cand.title)) || {
      coverUrl: '',
      bannerUrl: '',
      genres: ['PC Game'],
    };

    results.push({
      title: cand.title,
      executablePath: cand.exePath,
      platform: 'manual',
      installPath: cand.dir,
      coverUrl: art.coverUrl,
      bannerUrl: art.bannerUrl,
      description: `Discovered in folder ${cand.dir}`,
      genres: art.genres || ['PC Game'],
      installed: true,
    });
  }

  return results;
});

// Emulators IPC Handlers
ipcMain.handle('get-emulators', () => {
  let configs = emulatorService.getSavedConfigs();
  if (configs.length === 0) {
    const res = emulatorService.scanEmulatorsAndGames(store.getGames());
    configs = res.emulators;
    if (res.games.length > 0) {
      const current = store.getGames();
      const existingIds = new Set(current.map((g) => g.id));
      const toAdd = res.games.filter((g) => !existingIds.has(g.id));
      if (toAdd.length > 0) {
        store.saveGames([...current, ...toAdd]);
      }
    }
  }
  return configs;
});

ipcMain.handle('scan-emulators', async () => {
  const currentGames = store.getGames();
  const { emulators, games: foundGames } = emulatorService.scanEmulatorsAndGames(currentGames);

  // Keep non-emulated titles (Steam, Epic, GOG, manual PC games)
  const nonEmulatedGames = currentGames.filter((g) => g.platform !== 'emulator');

  // Filter out any BIOS or system files from found games and deduplicate by id
  const seenFoundIds = new Set<string>();
  const uniqueFoundGames: Game[] = [];
  for (const g of foundGames) {
    if (isBiosOrSystemFile(g.title)) continue;
    if (!seenFoundIds.has(g.id)) {
      seenFoundIds.add(g.id);
      uniqueFoundGames.push(g);
    }
  }

  // Map previously existing emulated games to preserve stats and custom covers
  const existingEmuMap = new Map<string, Game>();
  for (const g of currentGames) {
    if (g.platform === 'emulator' && !isBiosOrSystemFile(g.title)) {
      existingEmuMap.set(g.id, g);
    }
  }

  const mergedEmuGames = uniqueFoundGames.map((found) => {
    const prev = existingEmuMap.get(found.id);
    if (prev) {
      return {
        ...found,
        playtimeMinutes: prev.playtimeMinutes || 0,
        lastPlayed: prev.lastPlayed,
        favorite: prev.favorite || false,
        description: prev.description && !prev.description.startsWith('Emulated title for') ? prev.description : found.description,
        developer: prev.developer || found.developer,
        publisher: prev.publisher || found.publisher,
        releaseDate: prev.releaseDate || found.releaseDate,
        genres: prev.genres && prev.genres.length > 0 ? prev.genres : found.genres,
        coverUrl: (prev.coverUrl && !prev.coverUrl.startsWith('data:image/svg') && !prev.coverUrl.includes('images.unsplash.com')) ? prev.coverUrl : found.coverUrl,
        bannerUrl: (prev.bannerUrl && !prev.bannerUrl.startsWith('data:image/svg') && !prev.bannerUrl.includes('images.unsplash.com')) ? prev.bannerUrl : found.bannerUrl,
      };
    }
    return found;
  });

  const merged = [...nonEmulatedGames, ...mergedEmuGames];
  store.saveGames(merged);

  // Automatically fetch covers & metadata in the background for any ROMs still missing covers
  const gamesNeedingArt = mergedEmuGames.filter(
    (g) => !g.coverUrl || g.coverUrl.startsWith('data:image/svg') || g.coverUrl.includes('placeholder')
  );
  if (gamesNeedingArt.length > 0) {
    (async () => {
      const latestGames = store.getGames();
      let updatedAny = false;
      for (const target of gamesNeedingArt) {
        const gameRef = latestGames.find((g) => g.id === target.id);
        if (!gameRef) continue;
        try {
          const systemHint = resolveEmulatorSystemHint(gameRef.storeId);
          const meta = await scrapeEmulatorGameMetadata(gameRef.title, systemHint);
          await new Promise((r) => setTimeout(r, 150));
          if (meta) {
            if (meta.coverUrl && (!gameRef.coverUrl || gameRef.coverUrl.startsWith('data:image/svg'))) {
              gameRef.coverUrl = meta.coverUrl;
              updatedAny = true;
            }
            if (meta.bannerUrl && (!gameRef.bannerUrl || gameRef.bannerUrl.startsWith('data:image/svg'))) {
              gameRef.bannerUrl = meta.bannerUrl;
              updatedAny = true;
            }
            if (meta.description && (!gameRef.description || gameRef.description.startsWith('Emulated title for'))) {
              gameRef.description = meta.description;
              updatedAny = true;
            }
            if (meta.developer) gameRef.developer = meta.developer;
            if (meta.publisher) gameRef.publisher = meta.publisher;
            if (meta.releaseDate) gameRef.releaseDate = meta.releaseDate;
            if (meta.genres && meta.genres.length > 0) gameRef.genres = meta.genres;
          }
        } catch {}
      }
      if (updatedAny) {
        store.saveGames(latestGames);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(
            'games-updated',
            latestGames.map((g) => ({ ...g, isRunning: runningGames.has(g.id) }))
          );
        }
      }
    })();
  }

  return { emulators, games: merged.map(g => ({ ...g, isRunning: runningGames.has(g.id) })) };
});

ipcMain.handle('launch-emulator', async (_event, emulatorId: string) => {
  const configs = emulatorService.getSavedConfigs();
  const emu = configs.find((c) => c.id === emulatorId);
  if (!emu || !emu.executablePath || !fs.existsSync(emu.executablePath)) {
    return { success: false, message: `Emulator executable not found for ${emulatorId}.` };
  }
  try {
    spawn(emu.executablePath, [], {
      detached: true,
      cwd: path.dirname(emu.executablePath),
      shell: true,
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, message: err.message };
  }
});

ipcMain.handle('download-emulator', async (_event, emulatorId: string, downloadUrl?: string) => {
  const configs = emulatorService.getSavedConfigs();
  const emu = configs.find((c) => c.id === emulatorId);
  const targetUrl = downloadUrl || emu?.downloadUrl || emu?.websiteUrl;

  if (!targetUrl) {
    return { success: false, message: 'No download URL available for this emulator.' };
  }

  try {
    const userData = app.getPath('userData');
    const downloadsDir = path.join(userData, 'downloads');
    const emuInstallDir = path.join(userData, 'emulators', emulatorId);
    if (!fs.existsSync(downloadsDir)) fs.mkdirSync(downloadsDir, { recursive: true });
    if (!fs.existsSync(emuInstallDir)) fs.mkdirSync(emuInstallDir, { recursive: true });

    let directDownloadAssetUrl: string | null = null;
    let assetFileName = `${emulatorId}-release.zip`;

    // 1. Check if GitHub release URL
    const ghMatch = targetUrl.match(/github\.com\/([^/]+)\/([^/]+)\/releases(?:\/latest)?/i);
    if (ghMatch) {
      const owner = ghMatch[1];
      const repo = ghMatch[2];
      try {
        const ghApiRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
          headers: { 'User-Agent': 'AegisHub/1.0' },
        });
        if (ghApiRes.ok) {
          const releaseData: any = await ghApiRes.json();
          if (Array.isArray(releaseData.assets)) {
            const asset =
              releaseData.assets.find((a: any) => {
                const fn = (a.name || '').toLowerCase();
                return (
                  (fn.includes('win') || fn.includes('x64') || fn.includes('windows')) &&
                  (fn.endsWith('.zip') || fn.endsWith('.7z') || fn.endsWith('.exe')) &&
                  !fn.includes('source') &&
                  !fn.includes('symbols')
                );
              }) ||
              releaseData.assets.find((a: any) => (a.name || '').toLowerCase().endsWith('.zip'));

            if (asset && asset.browser_download_url) {
              directDownloadAssetUrl = asset.browser_download_url;
              assetFileName = asset.name || assetFileName;
            }
          }
        }
      } catch (err) {
        console.warn('Failed to query GitHub release API:', err);
      }
    } else if (targetUrl.endsWith('.zip') || targetUrl.endsWith('.7z') || targetUrl.endsWith('.exe')) {
      directDownloadAssetUrl = targetUrl;
      assetFileName = path.basename(targetUrl.split('?')[0]);
    }

    if (!directDownloadAssetUrl) {
      // Fallback: open official download website
      if (emu?.websiteUrl || targetUrl) {
        shell.openExternal(emu?.websiteUrl || targetUrl);
        return {
          success: false,
          fallbackUrl: emu?.websiteUrl || targetUrl,
          message: 'Direct download package not found. Opening the official release page in your browser!',
        };
      }
      return { success: false, message: 'Could not resolve release download URL.' };
    }

    // 2. Download the file
    const downloadFilePath = path.join(downloadsDir, assetFileName);
    const resp = await fetch(directDownloadAssetUrl);
    if (!resp.ok) {
      throw new Error(`Download HTTP error ${resp.status}`);
    }
    const buffer = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(downloadFilePath, buffer);

    // 3. Extract if .zip / .tar
    if (assetFileName.toLowerCase().endsWith('.zip')) {
      const { execSync } = await import('child_process');
      execSync(`tar -xf "${downloadFilePath}" -C "${emuInstallDir}"`, { stdio: 'ignore' });
    } else if (assetFileName.toLowerCase().endsWith('.exe')) {
      const destExe = path.join(emuInstallDir, assetFileName);
      fs.copyFileSync(downloadFilePath, destExe);
    }

    // 4. Find executable in emuInstallDir
    const findExe = (dir: string, depth = 0): string | null => {
      if (depth > 3) return null;
      const items = fs.readdirSync(dir, { withFileTypes: true });
      for (const item of items) {
        const full = path.join(dir, item.name);
        if (item.isFile() && item.name.toLowerCase().endsWith('.exe')) {
          const lowerName = item.name.toLowerCase();
          if (!lowerName.includes('uninstall') && !lowerName.includes('crash') && !lowerName.includes('update')) {
            return full;
          }
        }
        if (item.isDirectory()) {
          const nested = findExe(full, depth + 1);
          if (nested) return nested;
        }
      }
      return null;
    };

    const foundExe = findExe(emuInstallDir);
    if (foundExe) {
      if (emu) {
        emu.executablePath = foundExe;
        emu.installed = true;
        emulatorService.saveConfigs(configs);
      }
      return { success: true, executablePath: foundExe, message: `Installed successfully!` };
    } else {
      return {
        success: true,
        message: `Extracted to ${emuInstallDir}. Please specify the executable manually.`,
      };
    }
  } catch (err: any) {
    console.error('Download emulator error:', err);
    if (emu?.websiteUrl || targetUrl) {
      shell.openExternal(emu?.websiteUrl || targetUrl);
    }
    return {
      success: false,
      fallbackUrl: emu?.websiteUrl || targetUrl,
      message: `Direct download encountered an issue (${err.message}). Opened official download page in browser.`,
    };
  }
});

ipcMain.handle('update-emulator-config', async (_event, emulator: any) => {
  const configs = emulatorService.getSavedConfigs();
  const idx = configs.findIndex((c) => c.id === emulator.id);
  if (idx >= 0) {
    configs[idx] = { ...configs[idx], ...emulator };
  } else {
    configs.push(emulator);
  }
  emulatorService.saveConfigs(configs);

  // If executablePath changed, update in library games for this emulator
  const currentGames = store.getGames();
  let changed = false;
  if (emulator.executablePath) {
    for (const g of currentGames) {
      if (g.platform === 'emulator' && g.storeId === emulator.id) {
        g.executablePath = emulator.executablePath;
        changed = true;
      }
    }
  }

  let finalGames = currentGames;
  if (emulator.romPaths && emulator.romPaths.length > 0) {
    try {
      const scanRes = emulatorService.scanEmulatorsAndGames(currentGames);
      emulatorService.saveConfigs(scanRes.emulators);

      const nonEmulatedGames = currentGames.filter((g) => g.platform !== 'emulator');
      const seenFoundIds = new Set<string>();
      const uniqueFoundGames: Game[] = [];
      for (const g of scanRes.games) {
        if (isBiosOrSystemFile(g.title)) continue;
        if (!seenFoundIds.has(g.id)) {
          seenFoundIds.add(g.id);
          uniqueFoundGames.push(g);
        }
      }
      const existingEmuMap = new Map<string, Game>();
      for (const g of currentGames) {
        if (g.platform === 'emulator') existingEmuMap.set(g.id, g);
      }
      const mergedEmuGames = uniqueFoundGames.map((found) => {
        const prev = existingEmuMap.get(found.id);
        if (prev) {
          return {
            ...found,
            playtimeMinutes: prev.playtimeMinutes || 0,
            lastPlayed: prev.lastPlayed,
            favorite: prev.favorite || false,
            coverUrl: (prev.coverUrl && !prev.coverUrl.startsWith('data:image/svg')) ? prev.coverUrl : found.coverUrl,
            bannerUrl: (prev.bannerUrl && !prev.bannerUrl.startsWith('data:image/svg')) ? prev.bannerUrl : found.bannerUrl,
          };
        }
        return found;
      });
      finalGames = [...nonEmulatedGames, ...mergedEmuGames];
      changed = true;
    } catch (e) {
      console.warn('Auto-scan on emulator update failed:', e);
    }
  }

  if (changed) {
    store.saveGames(finalGames);
  }

  const latestConfigs = emulatorService.getSavedConfigs();
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('emulators-updated', latestConfigs);
      if (changed) {
        win.webContents.send('games-updated', finalGames);
      }
    }
  });

  return true;
});

ipcMain.handle('delete-emulator-config', (_event, emulatorId: string) => {
  emulatorService.deleteConfig(emulatorId);

  // Remove games associated with this emulator from store
  const currentGames = store.getGames();
  const remainingGames = currentGames.filter(
    (g) => !(g.platform === 'emulator' && g.storeId === emulatorId)
  );
  if (remainingGames.length !== currentGames.length) {
    store.saveGames(remainingGames);
  }

  const configs = emulatorService.getSavedConfigs();

  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('emulators-updated', configs);
      if (remainingGames.length !== currentGames.length) {
        win.webContents.send('games-updated', remainingGames);
      }
    }
  });

  return true;
});

