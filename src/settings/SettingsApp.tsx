import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getSettings, setSettings } from "../shared/api/settings";
import { DEFAULT_NOTE_COLOR, MAX_PETAL_COUNT, MIN_PETAL_COUNT } from "../shared/constants";
import { DEFAULT_LOCALE, normalizeLocale, t, type Locale } from "../shared/i18n";
import { displayNoteColor } from "../shared/noteColor";
import { IS_WINDOWS } from "../shared/platform";
import type { AppSettings } from "../shared/types";
import { WindowControls } from "../shared/WindowControls";
import "./SettingsApp.css";

async function applyChromeColor(hex: string) {
  const color = displayNoteColor(hex);
  try {
    await Promise.all([
      getCurrentWindow().setBackgroundColor(color),
      getCurrentWebview().setBackgroundColor(color),
    ]);
  } catch {
    // ignore
  }
}

const BOOT_RETRY_COUNT = 8;
const BOOT_RETRY_STEP_MS = 150;
const IPC_TIMEOUT_MS = 1500;

/**
 * Windows WebView2 启动时 invoke 偶发未就绪，可能拒绝甚至一直挂起；
 * 加超时后才能落到重试分支，避免设置窗永远停在「加载中」。
 */
function getSettingsWithTimeout(): Promise<AppSettings> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("settings_get timeout")),
      IPC_TIMEOUT_MS,
    );
    getSettings().then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 设置页：与主界面同一纸面风格；花瓣数量与系统语言。
 */
export function SettingsApp() {
  const [settings, setLocal] = useState<AppSettings | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const settingsRef = useRef<AppSettings | null>(null);
  const locale: Locale = normalizeLocale(settings?.locale ?? DEFAULT_LOCALE);
  const chromeColor = displayNoteColor(DEFAULT_NOTE_COLOR);

  // Windows 上设置窗随启动隐藏加载，首帧 IPC 可能未就绪；短重试直到拿到设置。
  // macOS 保持原有一次性读取，不受该兜底影响。
  useEffect(() => {
    if (!IS_WINDOWS) {
      void getSettings()
        .then(setLocal)
        .catch(() => {
          setStatus(t(DEFAULT_LOCALE, "loadFailed"));
        });
      return;
    }

    let cancelled = false;
    let retryTimer: number | null = null;
    setStatus("");

    const attempt = async (index: number) => {
      if (cancelled) return;
      try {
        const next = await getSettingsWithTimeout();
        if (cancelled) return;
        settingsRef.current = next;
        setLocal(next);
      } catch {
        if (cancelled) return;
        if (index + 1 < BOOT_RETRY_COUNT) {
          retryTimer = window.setTimeout(
            () => void attempt(index + 1),
            BOOT_RETRY_STEP_MS * (index + 1),
          );
          return;
        }
        setStatus(t(DEFAULT_LOCALE, "loadFailed"));
      }
    };
    void attempt(0);

    return () => {
      cancelled = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [reloadKey]);

  useEffect(() => {
    void applyChromeColor(DEFAULT_NOTE_COLOR);

    // Windows：启动重试全部失败后，用户再次打开设置窗时补一次加载。
    const onVisibility = () => {
      if (
        IS_WINDOWS &&
        document.visibilityState === "visible" &&
        !settingsRef.current
      ) {
        setReloadKey((key) => key + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    const unlistenClose = getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      try {
        await getCurrentWindow().hide();
      } catch {
        // ignore
      }
    });
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      void unlistenClose.then((fn) => fn());
    };
  }, []);

  const save = async (patch: Partial<AppSettings>) => {
    if (!settings) return;
    try {
      const next = await setSettings(patch);
      setLocal(next);
      setStatus(t(normalizeLocale(next.locale), "saved"));
      await invoke("emit_settings_updated");
    } catch {
      setStatus(t(locale, "saveFailed"));
    }
  };

  /** 调用原生文件对话框导出 / 导入（macOS、Windows 同一命令）。 */
  const runBackup = async (kind: "export" | "import") => {
    if (busy) return;
    setBusy(true);
    try {
      await invoke(kind === "export" ? "notes_export" : "notes_import");
      setStatus(t(locale, kind === "export" ? "exportOk" : "importOk"));
    } catch {
      setStatus(t(locale, kind === "export" ? "exportFailed" : "importFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (!settings) {
    return (
      <div className="settings" style={{ background: chromeColor }}>
        <header className="settings-titlebar" data-tauri-drag-region>
          <WindowControls locale={DEFAULT_LOCALE} allowMaximize={false} />
        </header>
        <div className="settings-body">
          {IS_WINDOWS && status ? (
            <div className="settings-load-error">
              <span>{status}</span>
              <button
                type="button"
                className="backup-btn"
                onClick={() => setReloadKey((key) => key + 1)}
              >
                {t(DEFAULT_LOCALE, "retry")}
              </button>
            </div>
          ) : (
            <div className="settings-loading">{t(DEFAULT_LOCALE, "loading")}</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="settings" style={{ background: chromeColor }}>
      <header className="settings-titlebar" data-tauri-drag-region>
        <h1 className="settings-title">{t(locale, "settingsTitle")}</h1>
        <WindowControls locale={locale} allowMaximize={false} />
      </header>

      <div className="settings-body">
        <div className="settings-field">
          <label htmlFor="petalCount">
            {t(locale, "petalCount")}（{MIN_PETAL_COUNT}–{MAX_PETAL_COUNT}）
          </label>
          <input
            id="petalCount"
            type="number"
            min={MIN_PETAL_COUNT}
            max={MAX_PETAL_COUNT}
            value={settings.petalCount}
            onChange={(event) => {
              const petalCount = Number(event.target.value);
              setLocal({ ...settings, petalCount });
              void save({ petalCount });
            }}
          />
        </div>

        <div className="settings-field">
          <span className="settings-field-label">{t(locale, "language")}</span>
          <div className="lang-grid" role="listbox" aria-label={t(locale, "language")}>
            {(
              [
                { id: "zh" as const, label: t(locale, "languageZh") },
                { id: "en" as const, label: t(locale, "languageEn") },
              ] as const
            ).map((option) => {
              const active = locale === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={`lang-option${active ? " active" : ""}`}
                  aria-selected={active}
                  onClick={() => {
                    setLocal({ ...settings, locale: option.id });
                    void save({ locale: option.id });
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="settings-field">
          <span className="settings-field-label">{t(locale, "openAtLogin")}</span>
          <div
            className="lang-grid"
            role="listbox"
            aria-label={t(locale, "openAtLogin")}
          >
            {(
              [
                { id: true, label: t(locale, "openAtLoginOn") },
                { id: false, label: t(locale, "openAtLoginOff") },
              ] as const
            ).map((option) => {
              const active = (settings.openAtLogin !== false) === option.id;
              return (
                <button
                  key={String(option.id)}
                  type="button"
                  className={`lang-option${active ? " active" : ""}`}
                  aria-selected={active}
                  onClick={() => {
                    setLocal({ ...settings, openAtLogin: option.id });
                    void save({ openAtLogin: option.id });
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="settings-field">
          <span className="settings-field-label">{t(locale, "backup")}</span>
          <div className="backup-actions">
            <button
              type="button"
              className="backup-btn"
              disabled={busy}
              onClick={() => {
                void runBackup("export");
              }}
            >
              {t(locale, "exportNotes")}
            </button>
            <button
              type="button"
              className="backup-btn"
              disabled={busy}
              onClick={() => {
                void runBackup("import");
              }}
            >
              {t(locale, "importNotes")}
            </button>
          </div>
        </div>

        <p className="settings-hint">{t(locale, "settingsHint")}</p>
        <div className="settings-status">{status}</div>
      </div>
    </div>
  );
}
