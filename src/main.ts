import "./style.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  AppConfig,
  DriveQuota,
  LogEntry,
  RcloneEnvStatus,
  SyncFolder,
  SyncMode,
  SyncProgressPayload,
} from "./types";

type NavTab = "folders" | "logs" | "settings";

let config: AppConfig = {
  remoteName: "gdrive",
  intervalMinutes: 10,
  theme: "light",
  autostart: false,
  paused: false,
  folders: [],
};

let envStatus: RcloneEnvStatus = { installed: true, version: null, remotes: [] };
let quota: DriveQuota | null = null;
let logs: LogEntry[] = [];
let activeTab: NavTab = "folders";
let syncState: SyncProgressPayload = {
  syncing: false,
  activeFolderId: null,
  activeFolderName: null,
  progressPercent: 0,
  statusLine: "",
};
let toastMsg: string | null = null;
let toastTimer: number | null = null;
let showAddModal = false;
let showDriveBrowser = false;
let driveBrowserPath = "";
let driveBrowserDirs: string[] = [];
let driveBrowserError: string | null = null;
let loadingRemoteDirs = false;

// Modal draft state
let draftName = "";
let draftIcon = "folder";
let draftLocal = "";
let draftRemote = "";
let draftMode: SyncMode = "pc_to_drive";
let draftPropagate = false;

const palettes = {
  light: {
    windowBg: "#f8fafd",
    sidebarBg: "#f0f4f9",
    titlebarBg: "#f0f4f9",
    contentBg: "#ffffff",
    cardBg: "#f8fafd",
    cardInner: "#ffffff",
    border: "#dfe3eb",
    borderHover: "#0b57d0",
    text: "#1f1f1f",
    muted: "#5f6368",
    navActiveBg: "#c2e7ff",
    navActiveText: "#001d35",
    fabBg: "#ffffff",
    fabShadow:
      "0 1px 3px rgba(60,64,67,.3), 0 4px 8px 3px rgba(60,64,67,.15)",
    pillTrack: "#edf2fa",
    blue: "#0b57d0",
    blueSoft: "#d3e3fd",
    green: "#146c2e",
    greenSoft: "#c4eed0",
    amber: "#b06000",
    amberSoft: "#feefc3",
    red: "#b3261e",
    redSoft: "#fce8e6",
    dotPattern: "radial-gradient(rgba(60,64,67,0.06) 1px, transparent 1px)",
  },
  dark: {
    windowBg: "#131314",
    sidebarBg: "#1b1c1f",
    titlebarBg: "#1b1c1f",
    contentBg: "#1e1f22",
    cardBg: "#24262a",
    cardInner: "#1b1c1f",
    border: "#32353b",
    borderHover: "#a8c7fa",
    text: "#e3e3e3",
    muted: "#9aa0a6",
    navActiveBg: "#004a77",
    navActiveText: "#c2e7ff",
    fabBg: "#2a2d34",
    fabShadow: "0 2px 6px rgba(0,0,0,0.45)",
    pillTrack: "#16171a",
    blue: "#a8c7fa",
    blueSoft: "rgba(168,199,250,0.16)",
    green: "#6dd58c",
    greenSoft: "rgba(109,213,140,0.16)",
    amber: "#fdd663",
    amberSoft: "rgba(253,214,99,0.16)",
    red: "#f28b82",
    redSoft: "rgba(242,139,130,0.16)",
    dotPattern: "radial-gradient(rgba(255,255,255,0.05) 1px, transparent 1px)",
  },
};

function p() {
  return config.theme === "dark" ? palettes.dark : palettes.light;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(val >= 100 ? 0 : 1).replace(".", ",")} ${units[i]}`;
}

function showToast(msg: string) {
  toastMsg = msg;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMsg = null;
    render();
  }, 3200);
  render();
}

function driveLogoSvg(size = 24): string {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" shape-rendering="geometricPrecision" class="shrink-0">
      <!-- Blue left-top arc -->
      <path d="M16 28 L25.5 13.5 C28.5 9 35.5 9 38.5 13.5" stroke="#4285f4" stroke-width="8.5" stroke-linecap="round"/>
      <!-- Red top-right arrow -->
      <path d="M31 11.5 C36 9.5 41 11.5 44 16.5 L49.5 26" stroke="#ea4335" stroke-width="8.5" stroke-linecap="round"/>
      <path d="M40.5 26.5 L51.5 30 L54 18.5 Z" fill="#ea4335"/>
      <!-- Green right-bottom arc -->
      <path d="M51 35 L54.5 41 C57 45.5 53.8 51 48.5 51 H33" stroke="#34a853" stroke-width="8.5" stroke-linecap="round"/>
      <!-- Yellow bottom-left arrow -->
      <path d="M33 51 H15.5 C10.2 51 7 45.5 9.5 41 L14.5 32.5" stroke="#fbbc04" stroke-width="8.5" stroke-linecap="round"/>
      <path d="M6.5 31.5 L18 28 L19.5 39.5 Z" fill="#fbbc04"/>
    </svg>
  `;
}

function folderIcon(type: string) {
  if (type === "camera") {
    return {
      bg: "#e8f0fe",
      fg: "#1a73e8",
      svg: `<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`,
    };
  }
  if (type === "film") {
    return {
      bg: "#fef7e0",
      fg: "#ea8600",
      svg: `<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="20" rx="2.18"/><path d="M7 2v20M17 2v20M2 12h20"/></svg>`,
    };
  }
  return {
    bg: "#e6f4ea",
    fg: "#188038",
    svg: `<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
  };
}

function modeColor(mode: SyncMode): string {
  if (mode === "pc_to_drive") return "#1a73e8";
  if (mode === "drive_to_pc") return "#f9ab00";
  return "#188038";
}

function renderFlow(f: SyncFolder): string {
  const pal = p();
  const col = modeColor(f.mode);
  const activeAnim =
    !f.enabled || config.paused
      ? ""
      : f.mode === "pc_to_drive"
        ? "packet-right"
        : f.mode === "drive_to_pc"
          ? "packet-left"
          : "packet-bi";
  const arrow =
    f.mode === "pc_to_drive" ? "→" : f.mode === "drive_to_pc" ? "←" : "⇄";
  const remoteDisplay = f.remotePath
    ? `Meine Ablage/${f.remotePath}`
    : "Meine Ablage/";

  return `
    <div class="flex items-center gap-2 text-xs font-mono mt-1.5 min-w-0">
      <span class="truncate max-w-[42%]" style="color:${pal.muted};" title="${escapeHtml(f.localPath)}">${escapeHtml(f.localPath)}</span>
      <div class="relative flex-1 min-w-[48px] max-w-[90px] h-4 flex items-center">
        <div class="w-full h-[2px] rounded-full" style="background:${pal.border};"></div>
        ${activeAnim ? `<span class="absolute w-2 h-2 rounded-full ${activeAnim}" style="background:${col};"></span>` : ""}
        <span class="absolute left-1/2 -translate-x-1/2 px-1.5 text-xs leading-none rounded-full font-sans font-semibold" style="background:${pal.cardInner}; color:${col};">${arrow}</span>
      </div>
      <span class="truncate max-w-[38%] font-medium" style="color:${pal.text};" title="${escapeHtml(remoteDisplay)}">${escapeHtml(remoteDisplay)}</span>
    </div>
  `;
}

async function refreshEnvironment() {
  try {
    envStatus = await invoke<RcloneEnvStatus>("check_rclone");
    if (envStatus.installed && envStatus.remotes.includes(config.remoteName)) {
      try {
        quota = await invoke<DriveQuota>("get_quota");
      } catch {
        quota = null;
      }
    } else {
      quota = null;
    }
  } catch (e) {
    console.error(e);
  }
  render();
}

async function loadInitialData() {
  try {
    config = await invoke<AppConfig>("get_config");
    logs = await invoke<LogEntry[]>("get_logs");
  } catch (e) {
    console.error("Failed loading config:", e);
  }
  render();
  await refreshEnvironment();
}

async function pickLocalFolder() {
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Lokalen Ordner wählen",
  });
  if (typeof selected === "string" && selected.length > 0) {
    draftLocal = selected;
    if (!draftName) {
      const parts = selected.split("/").filter(Boolean);
      draftName = parts[parts.length - 1] || "Ordner";
    }
    render();
  }
}

async function openDriveBrowser(startPath?: string) {
  showDriveBrowser = true;
  driveBrowserPath = (startPath ?? draftRemote).trim().replace(/^\/+|\/+$/g, "");
  await loadDriveSubdirs(driveBrowserPath);
}

async function loadDriveSubdirs(path: string) {
  loadingRemoteDirs = true;
  driveBrowserError = null;
  driveBrowserPath = path.trim().replace(/^\/+|\/+$/g, "");
  render();
  try {
    const dirs = await invoke<string[]>("list_drive_folders", {
      path: driveBrowserPath,
    });
    driveBrowserDirs = dirs.sort((a, b) => a.localeCompare(b));
  } catch (e) {
    driveBrowserDirs = [];
    driveBrowserError = String(e);
  }
  loadingRemoteDirs = false;
  render();
}

async function submitAddFolder() {
  if (!draftLocal.trim()) {
    showToast("Bitte wähle einen lokalen Ordner aus");
    return;
  }
  const name =
    draftName.trim() ||
    draftLocal.split("/").filter(Boolean).pop() ||
    "Sync-Ordner";
  try {
    config = await invoke<AppConfig>("add_folder", {
      input: {
        name,
        icon: draftIcon,
        localPath: draftLocal.trim(),
        remotePath: draftRemote.trim(),
        mode: draftMode,
        propagateDelete: draftMode === "bidirectional" ? true : draftPropagate,
      },
    });
    showAddModal = false;
    draftName = "";
    draftLocal = "";
    draftRemote = "";
    draftMode = "pc_to_drive";
    draftPropagate = false;
    showToast(`„${name}“ hinzugefügt`);
    render();
  } catch (e) {
    showToast(`Fehler: ${String(e)}`);
  }
}

async function setFolderMode(id: string, mode: SyncMode) {
  config = await invoke<AppConfig>("update_folder", { id, mode });
  render();
}

async function toggleFolderMirror(id: string, current: boolean) {
  config = await invoke<AppConfig>("update_folder", {
    id,
    propagateDelete: !current,
  });
  render();
}

async function toggleFolderEnabled(id: string, current: boolean) {
  config = await invoke<AppConfig>("update_folder", { id, enabled: !current });
  render();
}

async function deleteFolder(id: string) {
  config = await invoke<AppConfig>("remove_folder", { id });
  showToast("Ordner entfernt (lokale Dateien bleiben erhalten)");
  render();
}

async function toggleTheme() {
  const next = config.theme === "dark" ? "light" : "dark";
  config = await invoke<AppConfig>("update_settings", { theme: next });
  render();
}

async function togglePause() {
  config = await invoke<AppConfig>("update_settings", {
    paused: !config.paused,
  });
  showToast(config.paused ? "Alle Syncs pausiert" : "Sync fortgesetzt");
  render();
}

async function triggerSyncAll() {
  if (!envStatus.installed) {
    showToast("rclone ist nicht installiert");
    return;
  }
  await invoke("sync_all_now");
}

async function triggerSyncOne(id: string) {
  if (!envStatus.installed) {
    showToast("rclone ist nicht installiert");
    return;
  }
  await invoke("sync_folder_now", { id });
}

function renderSetupBanner(): string {
  const pal = p();
  if (!envStatus.installed) {
    return `
      <div class="p-3.5 rounded-2xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2" style="background:${pal.amberSoft}; color:${pal.amber};">
        <div>
          <span class="font-semibold">rclone nicht gefunden.</span>
          Installiere es auf CachyOS / Arch mit <code class="font-mono px-1.5 py-0.5 rounded bg-black/10">sudo pacman -S rclone</code>.
        </div>
        <button data-action="refresh-env" class="tactile px-3 py-1 rounded-full font-medium cursor-pointer shrink-0" style="background:${pal.cardInner}; color:${pal.text};">Neu prüfen</button>
      </div>
    `;
  }
  if (!envStatus.remotes.includes(config.remoteName)) {
    return `
      <div class="p-3.5 rounded-2xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2" style="background:${pal.blueSoft}; color:${pal.blue};">
        <div>
          <span class="font-semibold">Google Drive Remote „${escapeHtml(config.remoteName)}“ noch nicht verbunden.</span>
          Verbinde dein Konto einmalig im Terminal mit <code class="font-mono px-1.5 py-0.5 rounded bg-black/10">rclone config</code> (Name: <strong>${escapeHtml(config.remoteName)}</strong>, Typ: <strong>drive</strong>).
        </div>
        <button data-action="refresh-env" class="tactile px-3 py-1 rounded-full font-medium cursor-pointer shrink-0" style="background:${pal.cardInner}; color:${pal.text};">Neu prüfen</button>
      </div>
    `;
  }
  return "";
}

function renderFoldersTab(): string {
  const pal = p();
  const banner = renderSetupBanner();

  const progressHtml = syncState.syncing
    ? `
      <div class="p-3.5 rounded-2xl space-y-2 text-xs toast-in" style="background:${pal.cardBg}; border: 1px solid ${pal.border};">
        <div class="flex justify-between font-medium gap-3">
          <span class="truncate">${escapeHtml(syncState.statusLine || "Synchronisiere…")}</span>
          <span class="font-mono shrink-0" style="color:${pal.blue};">${syncState.progressPercent}%</span>
        </div>
        <div class="w-full h-1.5 rounded-full overflow-hidden" style="background:${pal.pillTrack};">
          <div class="h-full rounded-full shimmer-bar transition-all duration-300" style="width:${syncState.progressPercent}%; background: linear-gradient(90deg, #4285f4, #34a853, #fbbc04, #4285f4);"></div>
        </div>
      </div>
    `
    : "";

  const listHtml =
    config.folders.length === 0
      ? `
        <div class="p-10 rounded-2xl text-center space-y-3" style="background:${pal.cardBg}; border: 1px dashed ${pal.border};">
          <div class="mx-auto w-12 h-12 rounded-2xl flex items-center justify-center" style="background:${pal.blueSoft};">
            ${driveLogoSvg(26)}
          </div>
          <div class="text-sm font-semibold">Noch keine Sync-Ordner eingerichtet</div>
          <p class="text-xs max-w-md mx-auto" style="color:${pal.muted};">
            Füge deinen ersten lokalen Ordner hinzu und wähle pro Ordner zwischen <strong>PC → Drive</strong> (sicheres Backup oder Spiegelung), <strong>Drive → PC</strong> oder <strong>Bidirektional</strong>.
          </p>
          <button data-action="open-add" class="tactile px-4 py-2 rounded-full text-xs font-semibold cursor-pointer" style="background:#0b57d0; color:#ffffff;">
            + Ersten Ordner hinzufügen
          </button>
        </div>
      `
      : config.folders
          .map((f) => {
            const ic = folderIcon(f.icon);
            const modes: { k: SyncMode; l: string; c: string }[] = [
              { k: "pc_to_drive", l: "PC → Drive", c: "#0b57d0" },
              { k: "drive_to_pc", l: "Drive → PC", c: "#d97706" },
              { k: "bidirectional", l: "Bidirektional", c: "#188038" },
            ];
            const statusText =
              f.lastStatus === "error"
                ? `<span style="color:${pal.red};">Fehler</span>`
                : f.lastSync
                  ? `Zuletzt ${escapeHtml(f.lastSync)}`
                  : "Noch nicht gesynct";

            return `
              <div class="card-lift p-4 rounded-2xl space-y-3 ${f.enabled ? "" : "opacity-55"}"
                   style="background:${pal.cardInner}; border: 1px solid ${f.lastStatus === "error" ? pal.red : pal.border};">
                <div class="flex items-start justify-between gap-3">
                  <div class="flex items-start gap-3 min-w-0 flex-1">
                    <div class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style="background:${config.theme === "light" ? ic.bg : pal.pillTrack}; color:${ic.fg};">
                      ${ic.svg}
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="font-semibold text-sm">${escapeHtml(f.name)}</span>
                        <span class="text-xs" style="color:${pal.muted};">· ${statusText}</span>
                      </div>
                      ${renderFlow(f)}
                      ${f.lastError ? `<div class="mt-1.5 text-xs px-2.5 py-1 rounded-lg" style="background:${pal.redSoft}; color:${pal.red};">${escapeHtml(f.lastError)}</div>` : ""}
                    </div>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <button data-action="sync-one" data-id="${f.id}" class="tactile w-7 h-7 rounded-full flex items-center justify-center text-xs cursor-pointer" style="background:${pal.pillTrack}; color:${pal.blue};" title="Nur diesen Ordner jetzt syncen">↻</button>
                    <button data-action="toggle-enabled" data-id="${f.id}" data-val="${f.enabled}" class="tactile px-3 py-1 rounded-full text-xs font-medium cursor-pointer" style="background:${f.enabled ? pal.greenSoft : pal.pillTrack}; color:${f.enabled ? pal.green : pal.muted};">
                      ${f.enabled ? "Aktiv" : "Pausiert"}
                    </button>
                    <button data-action="remove-folder" data-id="${f.id}" class="tactile w-7 h-7 rounded-full flex items-center justify-center text-xs cursor-pointer" style="background:${pal.pillTrack}; color:${pal.muted};" title="Aus Sync entfernen">✕</button>
                  </div>
                </div>

                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-2.5" style="border-top: 1px solid ${pal.border};">
                  <div class="inline-flex rounded-full p-1 gap-0.5 self-start" style="background:${pal.pillTrack};">
                    ${modes
                      .map(
                        (m) => `
                        <button data-action="set-mode" data-id="${f.id}" data-mode="${m.k}"
                          class="tactile px-3 py-1 rounded-full text-xs font-medium cursor-pointer"
                          style="${f.mode === m.k ? `background:${m.c}; color:#ffffff;` : `color:${pal.muted};`}">
                          ${m.l}
                        </button>`
                      )
                      .join("")}
                  </div>

                  ${
                    f.mode === "bidirectional"
                      ? `<span class="text-xs" style="color:${pal.muted};">Beide Richtungen inkl. Löschungen (rclone bisync)</span>`
                      : `<label class="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
                           <input type="checkbox" data-action="toggle-mirror" data-id="${f.id}" data-val="${f.propagateDelete}" ${f.propagateDelete ? "checked" : ""} style="accent-color:#0b57d0;" />
                           <span style="color:${pal.muted};">Löschungen übertragen</span>
                           <span class="px-2.5 py-0.5 rounded-full font-medium" style="background:${f.propagateDelete ? pal.amberSoft : pal.greenSoft}; color:${f.propagateDelete ? pal.amber : pal.green};">
                             ${f.propagateDelete ? "Spiegelung" : "Backup (sicher)"}
                           </span>
                         </label>`
                  }
                </div>
              </div>
            `;
          })
          .join("");

  return `
    <div class="space-y-3.5">
      ${banner}
      ${progressHtml}
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-sm font-semibold">Meine Sync-Ordner</h2>
          <p class="text-xs" style="color:${pal.muted};">Richtung &amp; Löschverhalten pro Ordner direkt umschaltbar</p>
        </div>
      </div>
      <div class="space-y-3">${listHtml}</div>
    </div>
  `;
}

function renderLogsTab(): string {
  const pal = p();
  return `
    <div class="space-y-3">
      <div>
        <h2 class="text-sm font-semibold">Aktivitätslog</h2>
        <p class="text-xs" style="color:${pal.muted};">Letzte Synchronisationen und Meldungen der rclone-Engine</p>
      </div>
      <div class="rounded-2xl p-4 space-y-2 font-mono text-xs" style="background:${pal.cardBg}; border: 1px solid ${pal.border};">
        ${
          logs.length === 0
            ? `<div style="color:${pal.muted};">Noch keine Einträge in dieser Sitzung.</div>`
            : logs
                .map((l) => {
                  const dotColor =
                    l.level === "ok"
                      ? "#34a853"
                      : l.level === "error"
                        ? "#ea4335"
                        : l.level === "warn"
                          ? "#fbbc04"
                          : "#4285f4";
                  return `
                    <div class="flex items-start gap-2.5">
                      <span class="shrink-0" style="color:${pal.muted};">${escapeHtml(l.time)}</span>
                      <span class="mt-1 w-2 h-2 rounded-full shrink-0" style="background:${dotColor};"></span>
                      <span class="break-all">${escapeHtml(l.message)}</span>
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    </div>
  `;
}

function renderSettingsTab(): string {
  const pal = p();
  return `
    <div class="space-y-4 max-w-xl">
      <div>
        <h2 class="text-sm font-semibold">Einstellungen</h2>
        <p class="text-xs" style="color:${pal.muted};">Alle Einstellungen werden ausschließlich lokal unter ~/.config/gdrive-sync-linux/config.json gespeichert.</p>
      </div>

      <div class="p-4 rounded-2xl space-y-4 text-xs" style="background:${pal.cardBg}; border: 1px solid ${pal.border};">
        <div>
          <label class="block font-medium mb-1">rclone Remote-Name</label>
          <div class="flex gap-2">
            <input id="set-remote" type="text" value="${escapeHtml(config.remoteName)}" class="flex-1 px-3 py-2 rounded-xl font-mono" style="background:${pal.cardInner}; border: 1px solid ${pal.border}; color:${pal.text};" />
            <button data-action="save-remote" class="tactile px-4 py-2 rounded-full font-medium cursor-pointer" style="background:#0b57d0; color:#ffffff;">Speichern</button>
          </div>
          <div class="mt-1" style="color:${pal.muted};">
            Gefundene Remotes: ${envStatus.remotes.length ? envStatus.remotes.map(escapeHtml).join(", ") : "keine"}
          </div>
        </div>

        <div>
          <label class="block font-medium mb-1">Sync-Intervall (Minuten)</label>
          <select id="set-interval" class="px-3 py-2 rounded-xl" style="background:${pal.cardInner}; border: 1px solid ${pal.border}; color:${pal.text}; color-scheme:${config.theme};">
            ${[5, 10, 15, 30, 60]
              .map(
                (m) =>
                  `<option value="${m}" style="background:${pal.cardInner}; color:${pal.text};" ${config.intervalMinutes === m ? "selected" : ""}>Alle ${m} Minuten</option>`
              )
              .join("")}
          </select>
        </div>

        <label class="flex items-center justify-between pt-2 cursor-pointer" style="border-top: 1px solid ${pal.border};">
          <div>
            <div class="font-medium">Autostart mit KDE / Linux-Login</div>
            <div style="color:${pal.muted};">Startet minimiert im Systemabschnitt (Tray)</div>
          </div>
          <input id="set-autostart" type="checkbox" ${config.autostart ? "checked" : ""} style="accent-color:#0b57d0;" />
        </label>

        <div class="pt-2 flex items-center justify-between" style="border-top: 1px solid ${pal.border};">
          <div>
            <div class="font-medium">rclone Status</div>
            <div style="color:${pal.muted};">${envStatus.installed ? escapeHtml(envStatus.version || "Installiert") : "Nicht installiert"}</div>
          </div>
          <button data-action="refresh-env" class="tactile px-3 py-1.5 rounded-full font-medium cursor-pointer" style="background:${pal.cardInner}; border: 1px solid ${pal.border};">Neu prüfen</button>
        </div>
      </div>
    </div>
  `;
}

function renderModal(): string {
  if (!showAddModal) return "";
  const pal = p();
  return `
    <div class="fixed inset-0 z-50 flex items-center justify-center p-4" style="background: rgba(15,23,42,0.45); backdrop-filter: blur(3px);">
      <div class="w-full max-w-md rounded-3xl shadow-2xl p-6 space-y-4 toast-in" style="background:${pal.contentBg}; border: 1px solid ${pal.border}; color:${pal.text};">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold">Neuen Ordner verknüpfen</h2>
          <button data-action="close-add" class="opacity-60 hover:opacity-100 cursor-pointer text-sm">✕</button>
        </div>

        <div class="space-y-3 text-xs">
          <div class="grid grid-cols-3 gap-2">
            <div class="col-span-2">
              <label class="block mb-1" style="color:${pal.muted};">Anzeigename</label>
              <input id="m-name" type="text" value="${escapeHtml(draftName)}" placeholder="z. B. Post Edit Fotos" class="w-full px-3 py-2 rounded-xl" style="background:${pal.cardBg}; border: 1px solid ${pal.border}; color:${pal.text};" />
            </div>
            <div>
              <label class="block mb-1" style="color:${pal.muted};">Icon</label>
              <select id="m-icon" class="w-full px-2.5 py-2 rounded-xl" style="background:${pal.cardBg}; border: 1px solid ${pal.border}; color:${pal.text}; color-scheme:${config.theme};">
                <option value="folder" style="background:${pal.cardInner}; color:${pal.text};" ${draftIcon === "folder" ? "selected" : ""}>Ordner</option>
                <option value="camera" style="background:${pal.cardInner}; color:${pal.text};" ${draftIcon === "camera" ? "selected" : ""}>Fotos</option>
                <option value="film" style="background:${pal.cardInner}; color:${pal.text};" ${draftIcon === "film" ? "selected" : ""}>Videos</option>
              </select>
            </div>
          </div>

          <div>
            <label class="block mb-1" style="color:${pal.muted};">Lokaler Ordner (PC)</label>
            <div class="flex gap-2">
              <input id="m-local" type="text" value="${escapeHtml(draftLocal)}" placeholder="/pfad/zum/ordner" class="flex-1 px-3 py-2 rounded-xl font-mono" style="background:${pal.cardBg}; border: 1px solid ${pal.border}; color:${pal.text};" />
              <button data-action="pick-local" class="tactile px-3 py-2 rounded-xl font-medium cursor-pointer shrink-0" style="background:${pal.pillTrack}; color:${pal.blue};">Wählen…</button>
            </div>
          </div>

          <div>
            <label class="block mb-1" style="color:${pal.muted};">Zielordner in Google Drive (Meine Ablage)</label>
            <div class="flex gap-2">
              <input id="m-remote" type="text" value="${escapeHtml(draftRemote)}" placeholder="z. B. Photos/Post Edit" class="flex-1 px-3 py-2 rounded-xl font-mono" style="background:${pal.cardBg}; border: 1px solid ${pal.border}; color:${pal.text};" />
              <button data-action="browse-remote" class="tactile px-3 py-2 rounded-xl font-medium cursor-pointer shrink-0" style="background:${pal.pillTrack}; color:${pal.blue};">Durchsuchen…</button>
            </div>
          </div>

          <div>
            <label class="block mb-1" style="color:${pal.muted};">Sync-Richtung</label>
            <select id="m-mode" class="w-full px-3 py-2 rounded-xl" style="background:${pal.cardBg}; border: 1px solid ${pal.border}; color:${pal.text}; color-scheme:${config.theme};">
              <option value="pc_to_drive" style="background:${pal.cardInner}; color:${pal.text};" ${draftMode === "pc_to_drive" ? "selected" : ""}>PC → Drive (Upload / Backup)</option>
              <option value="drive_to_pc" style="background:${pal.cardInner}; color:${pal.text};" ${draftMode === "drive_to_pc" ? "selected" : ""}>Drive → PC (Download)</option>
              <option value="bidirectional" style="background:${pal.cardInner}; color:${pal.text};" ${draftMode === "bidirectional" ? "selected" : ""}>Bidirektional (Beide Richtungen)</option>
            </select>
          </div>

          ${
            draftMode !== "bidirectional"
              ? `<label class="flex items-start gap-2 pt-1 cursor-pointer">
                   <input id="m-prop" type="checkbox" ${draftPropagate ? "checked" : ""} class="mt-0.5" style="accent-color:#0b57d0;" />
                   <span>
                     <span class="font-medium block">Löschungen übertragen (Spiegelung)</span>
                     <span style="color:${pal.muted};">Aus = Backup-Modus: Lokal gelöschte Dateien bleiben sicher in Google Drive.</span>
                   </span>
                 </label>`
              : ""
          }
        </div>

        <div class="flex justify-end gap-2 pt-2">
          <button data-action="close-add" class="tactile px-4 py-2 rounded-full text-xs font-medium cursor-pointer" style="border: 1px solid ${pal.border};">Abbrechen</button>
          <button data-action="confirm-add" class="tactile px-4 py-2 rounded-full text-xs font-semibold cursor-pointer" style="background:#0b57d0; color:#ffffff;">Hinzufügen</button>
        </div>
      </div>
    </div>
  `;
}

function renderDriveBrowserModal(): string {
  if (!showDriveBrowser) return "";
  const pal = p();
  const segments = driveBrowserPath ? driveBrowserPath.split("/").filter(Boolean) : [];

  const breadcrumbs = `
    <div class="flex flex-wrap items-center gap-1 text-xs">
      <button data-action="drive-nav" data-path="" class="px-2 py-1 rounded-lg font-medium cursor-pointer" style="background:${segments.length === 0 ? pal.blueSoft : pal.pillTrack}; color:${segments.length === 0 ? pal.blue : pal.text};">
        Meine Ablage
      </button>
      ${segments
        .map((seg, idx) => {
          const subPath = segments.slice(0, idx + 1).join("/");
          const isLast = idx === segments.length - 1;
          return `
            <span style="color:${pal.muted};">/</span>
            <button data-action="drive-nav" data-path="${escapeHtml(subPath)}" class="px-2 py-1 rounded-lg font-medium cursor-pointer" style="background:${isLast ? pal.blueSoft : pal.pillTrack}; color:${isLast ? pal.blue : pal.text};">
              ${escapeHtml(seg)}
            </button>
          `;
        })
        .join("")}
    </div>
  `;

  return `
    <div class="fixed inset-0 z-[60] flex items-center justify-center p-4" style="background: rgba(15,23,42,0.55); backdrop-filter: blur(4px);">
      <div class="w-full max-w-lg rounded-3xl shadow-2xl p-5 flex flex-col gap-3.5 max-h-[82vh] toast-in" style="background:${pal.contentBg}; border: 1px solid ${pal.border}; color:${pal.text};">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            ${driveLogoSvg(18)}
            <h2 class="text-sm font-semibold">Google Drive Ordner wählen</h2>
          </div>
          <button data-action="close-drive-browser" class="opacity-60 hover:opacity-100 cursor-pointer text-sm">✕</button>
        </div>

        <div class="flex items-center justify-between gap-2 pb-2" style="border-bottom: 1px solid ${pal.border};">
          ${breadcrumbs}
          ${
            segments.length > 0
              ? `<button data-action="drive-up" class="tactile px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer shrink-0" style="background:${pal.pillTrack}; color:${pal.text};">↑ Hoch</button>`
              : ""
          }
        </div>

        <div class="flex-1 min-h-[220px] max-h-[340px] overflow-y-auto rounded-2xl p-2 space-y-1" style="background:${pal.cardBg}; border: 1px solid ${pal.border};">
          ${
            loadingRemoteDirs
              ? `<div class="py-12 text-center text-xs" style="color:${pal.muted};">Lade Ordner aus Google Drive…</div>`
              : driveBrowserError
                ? `<div class="p-3 rounded-xl text-xs" style="background:${pal.redSoft}; color:${pal.red};">
                     Konnte Ordner nicht laden: ${escapeHtml(driveBrowserError)}
                     <div class="mt-2">
                       <button data-action="drive-nav" data-path="" class="px-2.5 py-1 rounded-full font-medium cursor-pointer" style="background:${pal.cardInner}; color:${pal.text};">Zurück zu Meine Ablage</button>
                     </div>
                   </div>`
                : driveBrowserDirs.length === 0
                  ? `<div class="py-12 text-center text-xs" style="color:${pal.muted};">Keine weiteren Unterordner in diesem Verzeichnis.</div>`
                  : driveBrowserDirs
                      .map((dir) => {
                        const nextPath = driveBrowserPath
                          ? `${driveBrowserPath}/${dir}`
                          : dir;
                        return `
                          <button data-action="drive-nav" data-path="${escapeHtml(nextPath)}"
                            class="tactile w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs text-left cursor-pointer"
                            style="background:${pal.cardInner}; border: 1px solid ${pal.border}; color:${pal.text};">
                            <span class="flex items-center gap-2.5 min-w-0">
                              <svg class="w-4 h-4 shrink-0" style="color:${pal.blue};" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
                              <span class="truncate font-medium">${escapeHtml(dir)}</span>
                            </span>
                            <span style="color:${pal.muted};">›</span>
                          </button>
                        `;
                      })
                      .join("")
          }
        </div>

        <div class="flex items-center justify-between gap-2 pt-1">
          <span class="text-xs font-mono truncate" style="color:${pal.muted};">
            Ziel: Meine Ablage${driveBrowserPath ? `/${escapeHtml(driveBrowserPath)}` : "/"}
          </span>
          <div class="flex items-center gap-2 shrink-0">
            <button data-action="close-drive-browser" class="tactile px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer" style="border: 1px solid ${pal.border};">Abbrechen</button>
            <button data-action="confirm-drive-path" class="tactile px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer" style="background:#0b57d0; color:#ffffff;">Diesen Ordner wählen</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const pal = p();
  document.documentElement.style.colorScheme =
    config.theme === "dark" ? "dark" : "light";
  const root = document.getElementById("app");
  if (!root) return;

  const quotaPct =
    quota && quota.total > 0
      ? Math.min(100, Math.round((quota.used / quota.total) * 100))
      : 0;

  root.innerHTML = `
    <div class="h-full w-full flex flex-col overflow-hidden" style="background:${pal.windowBg}; color:${pal.text};">
      <!-- Google 4-Color Top Hairline -->
      <div class="h-[3px] w-full flex shrink-0">
        <div class="flex-1" style="background:#4285f4;"></div>
        <div class="flex-1" style="background:#ea4335;"></div>
        <div class="flex-1" style="background:#fbbc04;"></div>
        <div class="flex-1" style="background:#34a853;"></div>
      </div>

      <!-- Topbar -->
      <header class="flex items-center justify-between px-4 py-2.5 text-xs shrink-0" style="background:${pal.titlebarBg}; border-bottom: 1px solid ${pal.border};">
        <div class="flex items-center gap-2.5">
          ${driveLogoSvg(20)}
          <span class="font-semibold text-sm tracking-tight">DriveSync</span>
          <span class="px-2 py-0.5 rounded-full text-xs font-medium" style="background:${pal.blueSoft}; color:${pal.blue};">Linux</span>
        </div>

        <div class="flex items-center gap-3">
          <div class="flex items-center gap-1.5">
            <span class="relative flex w-2.5 h-2.5">
              ${syncState.syncing ? `<span class="absolute inset-0 rounded-full pulse-dot" style="background:#1a73e8;"></span>` : ""}
              <span class="relative w-2.5 h-2.5 rounded-full" style="background:${config.paused ? "#f9ab00" : syncState.syncing ? "#1a73e8" : "#34a853"};"></span>
            </span>
            <span style="color:${pal.muted};">${config.paused ? "Pausiert" : syncState.syncing ? "Synchronisiert…" : "Bereit"}</span>
          </div>
          <button data-action="toggle-theme" class="tactile px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer" style="background:${pal.cardInner}; border: 1px solid ${pal.border}; color:${pal.text};">
            ${config.theme === "dark" ? "☀ Hell" : "☾ Dunkel"}
          </button>
        </div>
      </header>

      <!-- Main Body -->
      <div class="flex-1 grid grid-cols-12 min-h-0">
        <!-- Sidebar -->
        <aside class="col-span-3 p-4 flex flex-col justify-between gap-4 overflow-y-auto" style="background:${pal.sidebarBg};">
          <div class="space-y-4">
            <button data-action="open-add" class="tactile inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl text-xs font-semibold cursor-pointer" style="background:${pal.fabBg}; color:${pal.text}; box-shadow:${pal.fabShadow};">
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" shape-rendering="crispEdges" class="shrink-0">
                <rect x="9" y="3" width="2" height="14" rx="1" fill="#ea4335"/>
                <rect x="3" y="9" width="14" height="2" rx="1" fill="#4285f4"/>
                <rect x="9" y="9" width="2" height="2" fill="#34a853"/>
              </svg>
              <span>Ordner hinzufügen</span>
            </button>

            <nav class="space-y-1 text-xs">
              <button data-action="nav" data-tab="folders" class="w-full text-left px-3.5 py-2 rounded-full flex items-center justify-between cursor-pointer ${activeTab === "folders" ? "font-semibold" : ""}" style="${activeTab === "folders" ? `background:${pal.navActiveBg}; color:${pal.navActiveText};` : `color:${pal.muted};`}">
                <span>Sync-Ordner</span>
                <span class="font-mono">${config.folders.length}</span>
              </button>
              <button data-action="nav" data-tab="logs" class="w-full text-left px-3.5 py-2 rounded-full flex items-center justify-between cursor-pointer ${activeTab === "logs" ? "font-semibold" : ""}" style="${activeTab === "logs" ? `background:${pal.navActiveBg}; color:${pal.navActiveText};` : `color:${pal.muted};`}">
                <span>Aktivitätslog</span>
                <span class="font-mono">${logs.length}</span>
              </button>
              <button data-action="nav" data-tab="settings" class="w-full text-left px-3.5 py-2 rounded-full flex items-center justify-between cursor-pointer ${activeTab === "settings" ? "font-semibold" : ""}" style="${activeTab === "settings" ? `background:${pal.navActiveBg}; color:${pal.navActiveText};` : `color:${pal.muted};`}">
                <span>Einstellungen</span>
                <span class="font-mono">${config.intervalMinutes}m</span>
              </button>
            </nav>

            <!-- Storage Bar -->
            <div class="p-3.5 rounded-2xl space-y-2 text-xs" style="background:${pal.cardInner}; border: 1px solid ${pal.border};">
              <div class="flex items-center justify-between">
                <span class="font-medium">Google Drive</span>
                <span style="color:${pal.muted};">${quota ? `${quotaPct} %` : "—"}</span>
              </div>
              <div class="w-full h-1.5 rounded-full overflow-hidden flex gap-[1px]" style="background:${pal.pillTrack};">
                <div class="h-full transition-all duration-500" style="width:${quotaPct}%; background: linear-gradient(90deg, #4285f4, #34a853);"></div>
              </div>
              <div style="color:${pal.muted};">
                ${quota ? `${formatBytes(quota.used)} von ${formatBytes(quota.total)}` : `Remote: ${escapeHtml(config.remoteName)}`}
              </div>
            </div>
          </div>

          <div class="space-y-2">
            <button data-action="sync-all" class="tactile w-full py-2 px-4 rounded-full text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5" style="background:#0b57d0; color:#ffffff;">
              <svg class="w-3.5 h-3.5 ${syncState.syncing ? "spin-slow" : ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
              <span>${syncState.syncing ? "Synchronisiert…" : "Jetzt synchronisieren"}</span>
            </button>
            <button data-action="toggle-pause" class="tactile w-full py-2 px-4 rounded-full text-xs font-medium cursor-pointer" style="background:${pal.cardInner}; border: 1px solid ${pal.border}; color:${pal.text};">
              ${config.paused ? "▶ Fortsetzen" : "⏸ Pausieren"}
            </button>
          </div>
        </aside>

        <!-- Main Workspace -->
        <main class="col-span-9 p-5 overflow-y-auto rounded-tl-2xl" style="background:${pal.contentBg}; border-top: 1px solid ${pal.border}; border-left: 1px solid ${pal.border}; background-image:${pal.dotPattern}; background-size: 18px 18px;">
          ${activeTab === "folders" ? renderFoldersTab() : activeTab === "logs" ? renderLogsTab() : renderSettingsTab()}
        </main>
      </div>

      ${renderModal()}
      ${renderDriveBrowserModal()}

      ${
        toastMsg
          ? `<div class="toast-in fixed bottom-4 right-4 z-50 flex items-center gap-2.5 px-4 py-2.5 rounded-full shadow-lg text-xs font-medium" style="background:#202124; color:#ffffff;">
               <span class="w-2 h-2 rounded-full" style="background:#34a853;"></span>
               <span>${escapeHtml(toastMsg)}</span>
             </div>`
          : ""
      }
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll<HTMLElement>("[data-action]").forEach((el) => {
    const action = el.dataset.action;
    if (el.tagName === "INPUT" && el.getAttribute("type") === "checkbox") {
      el.onchange = () => {
        if (action === "toggle-mirror" && el.dataset.id) {
          toggleFolderMirror(el.dataset.id, el.dataset.val === "true");
        }
      };
      return;
    }
    el.onclick = () => {
      if (action === "nav" && el.dataset.tab) {
        activeTab = el.dataset.tab as NavTab;
        render();
      } else if (action === "toggle-theme") {
        toggleTheme();
      } else if (action === "toggle-pause") {
        togglePause();
      } else if (action === "sync-all") {
        triggerSyncAll();
      } else if (action === "sync-one" && el.dataset.id) {
        triggerSyncOne(el.dataset.id);
      } else if (action === "refresh-env") {
        refreshEnvironment();
      } else if (action === "open-add") {
        showAddModal = true;
        render();
      } else if (action === "close-add") {
        showAddModal = false;
        render();
      } else if (action === "pick-local") {
        pickLocalFolder();
      } else if (action === "browse-remote") {
        openDriveBrowser();
      } else if (action === "close-drive-browser") {
        showDriveBrowser = false;
        render();
      } else if (action === "drive-nav") {
        loadDriveSubdirs(el.dataset.path ?? "");
      } else if (action === "drive-up") {
        const parts = driveBrowserPath.split("/").filter(Boolean);
        parts.pop();
        loadDriveSubdirs(parts.join("/"));
      } else if (action === "confirm-drive-path") {
        draftRemote = driveBrowserPath;
        showDriveBrowser = false;
        render();
      } else if (action === "confirm-add") {
        submitAddFolder();
      } else if (action === "set-mode" && el.dataset.id && el.dataset.mode) {
        setFolderMode(el.dataset.id, el.dataset.mode as SyncMode);
      } else if (action === "toggle-enabled" && el.dataset.id) {
        toggleFolderEnabled(el.dataset.id, el.dataset.val === "true");
      } else if (action === "remove-folder" && el.dataset.id) {
        deleteFolder(el.dataset.id);
      } else if (action === "save-remote") {
        const inp = document.getElementById("set-remote") as HTMLInputElement | null;
        if (inp) {
          invoke<AppConfig>("update_settings", { remoteName: inp.value }).then(
            (c) => {
              config = c;
              showToast("Remote gespeichert");
              refreshEnvironment();
            }
          );
        }
      }
    };
  });

  // Modal inputs live sync to draft state
  const mName = document.getElementById("m-name") as HTMLInputElement | null;
  if (mName) mName.oninput = () => (draftName = mName.value);
  const mIcon = document.getElementById("m-icon") as HTMLSelectElement | null;
  if (mIcon) mIcon.onchange = () => (draftIcon = mIcon.value);
  const mLocal = document.getElementById("m-local") as HTMLInputElement | null;
  if (mLocal) mLocal.oninput = () => (draftLocal = mLocal.value);
  const mRemote = document.getElementById("m-remote") as HTMLInputElement | null;
  if (mRemote) mRemote.oninput = () => (draftRemote = mRemote.value);
  const mMode = document.getElementById("m-mode") as HTMLSelectElement | null;
  if (mMode) {
    mMode.onchange = () => {
      draftMode = mMode.value as SyncMode;
      render();
    };
  }
  const mProp = document.getElementById("m-prop") as HTMLInputElement | null;
  if (mProp) mProp.onchange = () => (draftPropagate = mProp.checked);

  // Settings inputs
  const setInt = document.getElementById("set-interval") as HTMLSelectElement | null;
  if (setInt) {
    setInt.onchange = async () => {
      config = await invoke<AppConfig>("update_settings", {
        intervalMinutes: Number(setInt.value),
      });
      showToast(`Intervall auf ${config.intervalMinutes} Min. gesetzt`);
      render();
    };
  }
  const setAuto = document.getElementById("set-autostart") as HTMLInputElement | null;
  if (setAuto) {
    setAuto.onchange = async () => {
      try {
        config = await invoke<AppConfig>("update_settings", {
          autostart: setAuto.checked,
        });
        showToast(
          config.autostart ? "Autostart aktiviert" : "Autostart deaktiviert"
        );
      } catch (e) {
        showToast(`Autostart-Fehler: ${String(e)}`);
      }
      render();
    };
  }
}

async function setupListeners() {
  await listen<SyncProgressPayload>("sync-progress", (e) => {
    syncState = e.payload;
    if (!e.payload.syncing && e.payload.progressPercent === 100) {
      showToast("Synchronisation abgeschlossen");
      refreshEnvironment();
    }
    if (!showAddModal) render();
  });

  await listen<LogEntry>("sync-log", (e) => {
    logs.unshift(e.payload);
    if (logs.length > 80) logs.pop();
    if (activeTab === "logs" && !showAddModal) render();
  });

  await listen<AppConfig>("config-updated", (e) => {
    config = e.payload;
    if (!showAddModal) render();
  });
}

setupListeners();
loadInitialData();
