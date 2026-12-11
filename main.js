const { app, BrowserWindow, ipcMain, protocol, net } = require("electron");
const { autoUpdater } = require("electron-updater");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

// يجب تسجيل البروتوكول قبل app.ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
]);

let mainWindow;
let legacyStorage = null;

autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

function sendUpdateStatus(status, info = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("update-status", { status, ...info });
  }
}

// ---------- ترحيل الحفظ والإعدادات من file:// إلى app:// ----------
// localStorage مرتبط بالـ origin، والانتقال من file:// إلى app://game
// كان سيمسح الحفظ والإنجازات والإعدادات. هنا نقرأها مرة واحدة من القديم.
function migrationFlagPath() {
  return path.join(app.getPath("userData"), "legacy-storage-migrated.flag");
}

async function readLegacyStorage() {
  if (fs.existsSync(migrationFlagPath())) return;

  const legacyWindow = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });

  try {
    await legacyWindow.loadFile(path.join(__dirname, "legacy-storage.html"));
    const json = await legacyWindow.webContents.executeJavaScript(
      "JSON.stringify(Object.fromEntries(Object.entries(localStorage)))"
    );
    const parsed = JSON.parse(json);
    legacyStorage = Object.keys(parsed).length > 0 ? parsed : null;
  } catch (error) {
    console.warn("[Migration] Could not read legacy storage:", error);
  } finally {
    if (!legacyWindow.isDestroyed()) legacyWindow.destroy();
  }
}

ipcMain.on("get-legacy-storage", (event) => {
  event.returnValue = legacyStorage;
  if (legacyStorage !== null || !fs.existsSync(migrationFlagPath())) {
    try {
      fs.writeFileSync(migrationFlagPath(), "1");
    } catch (error) {
      console.warn("[Migration] Could not write flag:", error);
    }
  }
  legacyStorage = null;
});

ipcMain.on("get-version", (event) => {
  event.returnValue = app.getVersion();
});

// ---------- بروتوكول app:// لخدمة ملفات اللعبة ----------
function registerAppProtocol() {
  const root = __dirname;

  protocol.handle("app", (request) => {
    let pathname = decodeURIComponent(new URL(request.url).pathname);
    if (pathname.endsWith("/")) pathname += "index.html";

    const filePath = path.normalize(path.join(root, pathname));
    const relative = path.relative(root, filePath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return new Response("Forbidden", { status: 403 });
    }

    return net.fetch(pathToFileURL(filePath).toString(), {
      headers: request.headers,
      bypassCustomProtocolHandlers: true
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1920,
    height: 1080,
    show: false,
    backgroundColor: "#000000",
    fullscreen: true,
    autoHideMenuBar: true,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "preload.js")
    }
  });

  // منع فتح نوافذ جديدة أو التنقل خارج اللعبة
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://")) event.preventDefault();
  });

  mainWindow.loadURL("app://game/index.html");

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    // التحديث التلقائي يعمل فقط في النسخة المثبتة
    if (app.isPackaged) {
      autoUpdater.checkForUpdates().catch((error) => {
        console.warn("[Updater] Check failed:", error);
        sendUpdateStatus("error", { message: error.message });
      });
    }
  });
}

autoUpdater.on("checking-for-update", () => sendUpdateStatus("checking"));
autoUpdater.on("update-available", (info) => {
  sendUpdateStatus("available", { version: info.version });
});
autoUpdater.on("update-not-available", (info) => {
  sendUpdateStatus("up-to-date", { version: info.version });
});
autoUpdater.on("download-progress", (progress) => {
  sendUpdateStatus("downloading", { percent: Math.round(progress.percent) });
});
autoUpdater.on("update-downloaded", (info) => {
  sendUpdateStatus("ready", { version: info.version });
});
autoUpdater.on("error", (error) => {
  console.error("[Updater]", error);
  sendUpdateStatus("error", { message: error.message });
});

const ALLOWED_DISPLAY_MODES = ["fullscreen", "borderless", "windowed"];

ipcMain.on("set-display-mode", (_event, mode) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!ALLOWED_DISPLAY_MODES.includes(mode)) return;

  if (mode === "fullscreen") {
    mainWindow.setFullScreen(true);
  } else if (mode === "borderless") {
    mainWindow.setFullScreen(false);
    mainWindow.maximize();
  } else {
    mainWindow.setFullScreen(false);
    mainWindow.unmaximize();
    mainWindow.setSize(1280, 720);
    mainWindow.center();
  }
});

ipcMain.on("quit-app", () => app.quit());

ipcMain.on("restart-for-update", () => {
  autoUpdater.quitAndInstall();
});

// ---------- نسخة واحدة فقط من اللعبة ----------
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerAppProtocol();
    await readLegacyStorage();
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
