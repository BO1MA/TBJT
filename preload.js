const { contextBridge, ipcRenderer } = require("electron");

// ترحيل بيانات localStorage القديمة (file://) إلى الـ origin الجديد (app://) مرة واحدة.
// لا يكتب فوق أي مفتاح موجود حالياً.
try {
  const legacy = ipcRenderer.sendSync("get-legacy-storage");
  if (legacy && typeof legacy === "object") {
    for (const [key, value] of Object.entries(legacy)) {
      if (window.localStorage.getItem(key) === null) {
        window.localStorage.setItem(key, String(value));
      }
    }
  }
} catch (error) {
  console.warn("[Preload] Legacy storage migration skipped:", error);
}

let appVersion = null;
try {
  appVersion = ipcRenderer.sendSync("get-version");
} catch (error) {
  appVersion = null;
}

contextBridge.exposeInMainWorld("desktopAPI", {
  isDesktop: true,
  version: appVersion,
  setDisplayMode: (mode) => {
    const allowedModes = ["fullscreen", "borderless", "windowed"];
    if (allowedModes.includes(mode)) {
      ipcRenderer.send("set-display-mode", mode);
    }
  },
  quitApp: () => ipcRenderer.send("quit-app"),
  restartForUpdate: () => ipcRenderer.send("restart-for-update"),
  onUpdateStatus: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, data) => callback(data);
    ipcRenderer.on("update-status", listener);
    return () => ipcRenderer.removeListener("update-status", listener);
  }
});
