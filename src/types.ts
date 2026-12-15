export type SyncMode = "pc_to_drive" | "drive_to_pc" | "bidirectional";

export interface SyncFolder {
  id: string;
  name: string;
  icon: string;
  localPath: string;
  remotePath: string;
  mode: SyncMode;
  propagateDelete: boolean;
  enabled: boolean;
  lastSync: string | null;
  lastStatus: string;
  lastError: string | null;
  bisyncInitialized: boolean;
}

export interface AppConfig {
  remoteName: string;
  intervalMinutes: number;
  theme: "light" | "dark" | string;
  language: "de" | "en" | string;
  autostart: boolean;
  paused: boolean;
  folders: SyncFolder[];
}

export interface RcloneEnvStatus {
  installed: boolean;
  version: string | null;
  remotes: string[];
}

export interface DriveQuota {
  total: number;
  used: number;
  free: number;
}

export interface LogEntry {
  time: string;
  level: "info" | "ok" | "warn" | "error" | string;
  message: string;
}

export interface SyncProgressPayload {
  syncing: boolean;
  activeFolderId: string | null;
  activeFolderName: string | null;
  progressPercent: number;
  statusLine: string;
}
