use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use tauri::menu::{Menu, MenuItemBuilder, SubmenuBuilder};
use tauri::AppHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub(crate) enum Locale {
    #[serde(rename = "zh-CN")]
    Chinese,
    #[serde(rename = "en")]
    English,
}

// Only the foreground window controls the app-wide menu. Background tasks can
// read its locale without holding the window map or blocking the UI thread.
static CHINESE: LazyLock<AtomicBool> =
    LazyLock::new(|| AtomicBool::new(Locale::system() == Locale::Chinese));

impl Locale {
    fn from_language(language: &str) -> Self {
        let prefix = language.split(['-', '_', '.', '@']).next().unwrap_or("");
        if prefix.eq_ignore_ascii_case("zh") {
            Self::Chinese
        } else {
            Self::English
        }
    }

    pub(crate) fn system() -> Self {
        #[cfg(target_os = "macos")]
        let language = objc2::rc::autoreleasepool(|_| {
            objc2_foundation::NSLocale::preferredLanguages()
                .firstObject()
                .map(|language| language.to_string())
        });
        #[cfg(windows)]
        let language = {
            // The low ten bits of LANGID are the primary language identifier.
            let id = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
            Some(if id & 0x03ff == 0x04 { "zh" } else { "en" })
        };
        #[cfg(not(any(target_os = "macos", windows)))]
        let language = ["LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .find_map(|key| std::env::var(key).ok().filter(|value| !value.is_empty()));
        Self::from_language(language.as_deref().unwrap_or("en"))
    }

    pub(crate) fn current() -> Self {
        if CHINESE.load(Ordering::Relaxed) {
            Self::Chinese
        } else {
            Self::English
        }
    }

    pub(crate) fn text(self, zh: &'static str, en: &'static str) -> &'static str {
        match self {
            Self::Chinese => zh,
            Self::English => en,
        }
    }

    pub(crate) fn tag(self) -> &'static str {
        self.text("zh-CN", "en")
    }

    pub(crate) fn install_menu(self, app: &AppHandle) -> tauri::Result<()> {
        let menu = Menu::default(app)?;
        let restart = MenuItemBuilder::with_id(
            "muho_restart_active_server",
            self.text("重启当前 Server", "Restart Current Server"),
        )
        .build(app)?;
        let switch = MenuItemBuilder::with_id(
            "muho_switch_local",
            self.text("切回本机 Server (Local)", "Switch to Local Server"),
        )
        .accelerator("CmdOrCtrl+Shift+L")
        .build(app)?;
        let restart_local = MenuItemBuilder::with_id(
            "muho_restart_local_server",
            self.text(
                "重启本机 Server 并重连",
                "Restart Local Server and Reconnect",
            ),
        )
        .build(app)?;
        let server = SubmenuBuilder::new(app, "Server")
            .item(&restart)
            .separator()
            .item(&switch)
            .item(&restart_local)
            .build()?;
        menu.append(&server)?;

        let copy = MenuItemBuilder::with_id(
            "muho_copy_diagnostics",
            self.text("复制诊断日志", "Copy Diagnostic Logs"),
        )
        .accelerator("CmdOrCtrl+Shift+D")
        .build(app)?;
        let logs = MenuItemBuilder::with_id(
            "muho_open_logs",
            self.text(
                "打开日志目录 (~/.muho/logs)",
                "Open Logs Folder (~/.muho/logs)",
            ),
        )
        .build(app)?;
        let reload = MenuItemBuilder::with_id(
            "muho_reload_window",
            self.text("重新加载当前界面", "Reload Current Window"),
        )
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
        let diagnostics = SubmenuBuilder::new(app, self.text("诊断", "Diagnostics"))
            .item(&copy)
            .item(&logs)
            .separator()
            .item(&reload)
            .build()?;
        menu.append(&diagnostics)?;
        app.set_menu(menu)?;
        CHINESE.store(self == Self::Chinese, Ordering::Relaxed);
        Ok(())
    }
}

pub(crate) fn tr(zh: &'static str, en: &'static str) -> &'static str {
    Locale::current().text(zh, en)
}

// Each format string is checked by Rust. Values (including stderr and Server
// responses) are interpolated only after choosing the UI language.
macro_rules! tr_format {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        match $crate::locale::Locale::current() {
            $crate::locale::Locale::Chinese => format!($zh $(, $arg)*),
            $crate::locale::Locale::English => format!($en $(, $arg)*),
        }
    };
}
pub(crate) use tr_format;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_fallback_matches_the_web_ui() {
        for language in ["zh", "ZH-CN", "zh_Hans_CN.UTF-8", "zh-TW"] {
            assert_eq!(Locale::from_language(language), Locale::Chinese);
        }
        for language in ["", "C", "en-US", "de", "zhx"] {
            assert_eq!(Locale::from_language(language), Locale::English);
        }
    }

    #[test]
    fn ipc_only_accepts_resolved_locales() {
        for locale in [Locale::Chinese, Locale::English] {
            let value = serde_json::Value::from(locale.tag());
            assert_eq!(serde_json::from_value::<Locale>(value).unwrap(), locale);
        }
        for value in ["zh", "system", "en-US", "", "<script>"] {
            assert!(serde_json::from_value::<Locale>(value.into()).is_err());
        }
    }
}
