use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
#[cfg(any(target_os = "macos", windows))]
use tauri::menu::WINDOW_SUBMENU_ID;
use tauri::menu::{AboutMetadata, Menu, MenuItemBuilder, SubmenuBuilder, HELP_SUBMENU_ID};
use tauri::AppHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub(crate) enum Locale {
    #[serde(rename = "zh-CN")]
    Chinese,
    #[serde(rename = "en")]
    English,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ServerMenu {
    Startup,
    Local,
    Remote,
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

    fn menu_id(self, server: ServerMenu) -> String {
        format!("muho-{}-{server:?}", self.tag())
    }

    pub(crate) fn build_menu(
        self,
        app: &AppHandle,
        target: ServerMenu,
    ) -> tauri::Result<Menu<tauri::Wry>> {
        let menu = Menu::with_id(app, self.menu_id(target))?;
        let package = app.package_info();
        let about = AboutMetadata {
            name: Some(package.name.clone()),
            version: Some(package.version.to_string()),
            copyright: app.config().bundle.copyright.clone(),
            authors: app.config().bundle.publisher.clone().map(|p| vec![p]),
            ..Default::default()
        };
        let about_label = self.text("关于 Muho", "About Muho");
        #[cfg(target_os = "macos")]
        menu.append(
            &SubmenuBuilder::new(app, &package.name)
                .about_with_text(about_label, Some(about))
                .separator()
                .services_with_text(self.text("服务", "Services"))
                .separator()
                .hide_with_text(self.text("隐藏 Muho", "Hide Muho"))
                .hide_others_with_text(self.text("隐藏其他", "Hide Others"))
                .show_all_with_text(self.text("全部显示", "Show All"))
                .separator()
                .quit_with_text(self.text("退出 Muho", "Quit Muho"))
                .build()?,
        )?;
        #[cfg(windows)]
        menu.append(
            &SubmenuBuilder::new(app, self.text("文件", "File"))
                .close_window_with_text(self.text("关闭窗口", "Close Window"))
                .quit_with_text(self.text("退出", "Exit"))
                .build()?,
        )?;

        let edit = SubmenuBuilder::new(app, self.text("编辑", "Edit"))
            .undo_with_text(self.text("撤销", "Undo"))
            .redo_with_text(self.text("重做", "Redo"))
            .separator()
            .cut_with_text(self.text("剪切", "Cut"))
            .copy_with_text(self.text("复制", "Copy"))
            .paste_with_text(self.text("粘贴", "Paste"))
            .select_all_with_text(self.text("全选", "Select All"))
            .build()?;
        menu.append(&edit)?;

        let split_right_accel = if cfg!(target_os = "macos") {
            "Cmd+D"
        } else {
            "Ctrl+Alt+Backslash"
        };
        let split_down_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+D"
        } else {
            "Ctrl+Alt+Minus"
        };
        let split_left_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Shift+Left"
        } else {
            "Ctrl+Alt+Shift+Left"
        };
        let split_up_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Shift+Up"
        } else {
            "Ctrl+Alt+Shift+Up"
        };
        let focus_left_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Left"
        } else {
            "Ctrl+Alt+Left"
        };
        let focus_right_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Right"
        } else {
            "Ctrl+Alt+Right"
        };
        let focus_up_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Up"
        } else {
            "Ctrl+Alt+Up"
        };
        let focus_down_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Down"
        } else {
            "Ctrl+Alt+Down"
        };
        let equalize_accel = if cfg!(target_os = "macos") {
            "Cmd+Alt+Equal"
        } else {
            "Ctrl+Alt+Equal"
        };

        let split_right = MenuItemBuilder::with_id(
            "muho_split_right",
            self.text("向右分屏", "Split Right"),
        )
        .accelerator(split_right_accel)
        .build(app)?;
        let split_down = MenuItemBuilder::with_id(
            "muho_split_down",
            self.text("向下分屏", "Split Down"),
        )
        .accelerator(split_down_accel)
        .build(app)?;
        let split_left = MenuItemBuilder::with_id(
            "muho_split_left",
            self.text("向左分屏", "Split Left"),
        )
        .accelerator(split_left_accel)
        .build(app)?;
        let split_up = MenuItemBuilder::with_id(
            "muho_split_up",
            self.text("向上分屏", "Split Up"),
        )
        .accelerator(split_up_accel)
        .build(app)?;
        let toggle_files = MenuItemBuilder::with_id(
            "muho_toggle_files",
            self.text("右侧文件辅佐", "Toggle Companion Files"),
        )
        .accelerator("CmdOrCtrl+Shift+E")
        .build(app)?;
        let split_files_down = MenuItemBuilder::with_id(
            "muho_split_files_down",
            self.text("下方文件辅佐", "Split Files Down"),
        )
        .build(app)?;
        let focus_left = MenuItemBuilder::with_id(
            "muho_focus_left",
            self.text("聚焦左侧窗格", "Focus Left Pane"),
        )
        .accelerator(focus_left_accel)
        .build(app)?;
        let focus_right = MenuItemBuilder::with_id(
            "muho_focus_right",
            self.text("聚焦右侧窗格", "Focus Right Pane"),
        )
        .accelerator(focus_right_accel)
        .build(app)?;
        let focus_up = MenuItemBuilder::with_id(
            "muho_focus_up",
            self.text("聚焦上方窗格", "Focus Upper Pane"),
        )
        .accelerator(focus_up_accel)
        .build(app)?;
        let focus_down = MenuItemBuilder::with_id(
            "muho_focus_down",
            self.text("聚焦下方窗格", "Focus Lower Pane"),
        )
        .accelerator(focus_down_accel)
        .build(app)?;
        let toggle_zoom = MenuItemBuilder::with_id(
            "muho_toggle_zoom",
            self.text("放大 / 还原当前窗格", "Zoom / Restore Pane"),
        )
        .accelerator("CmdOrCtrl+Shift+Return")
        .build(app)?;
        let equalize_splits = MenuItemBuilder::with_id(
            "muho_equalize_splits",
            self.text("均分窗格尺寸", "Equalize Splits"),
        )
        .accelerator(equalize_accel)
        .build(app)?;
        let close_pane = MenuItemBuilder::with_id(
            "muho_close_pane",
            self.text("关闭当前分屏", "Close Split Pane"),
        )
        .accelerator("CmdOrCtrl+Shift+W")
        .build(app)?;
        let close_all_splits = MenuItemBuilder::with_id(
            "muho_close_all_splits",
            self.text("关闭所有分屏", "Close All Splits"),
        )
        .build(app)?;

        let split_submenu = SubmenuBuilder::new(app, self.text("分屏", "Split"))
            .item(&split_right)
            .item(&split_down)
            .item(&split_left)
            .item(&split_up)
            .separator()
            .item(&toggle_files)
            .item(&split_files_down)
            .separator()
            .item(&focus_left)
            .item(&focus_right)
            .item(&focus_up)
            .item(&focus_down)
            .separator()
            .item(&toggle_zoom)
            .item(&equalize_splits)
            .item(&close_pane)
            .item(&close_all_splits)
            .build()?;

        let reload = MenuItemBuilder::with_id(
            "muho_reload_window",
            self.text("重新加载窗口", "Reload Window"),
        )
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
        let view = SubmenuBuilder::new(app, self.text("显示", "View"))
            .item(&split_submenu)
            .separator()
            .item(&reload);
        #[cfg(target_os = "macos")]
        let view = view
            .separator()
            .fullscreen_with_text(self.text("切换全屏", "Toggle Full Screen"));
        menu.append(&view.build()?)?;

        let local_action = match target {
            ServerMenu::Local => self.text("重新连接本机", "Reconnect to Local Server"),
            ServerMenu::Startup | ServerMenu::Remote => {
                self.text("切回本机", "Switch to Local Server")
            }
        };
        let switch = MenuItemBuilder::with_id("muho_switch_local", local_action)
            .accelerator("CmdOrCtrl+Shift+L")
            .build(app)?;
        let mut server = SubmenuBuilder::new(app, self.text("服务端", "Server"));
        if target == ServerMenu::Remote {
            server = server
                .text(
                    "muho_restart_remote_server",
                    self.text("重启远端服务", "Restart Remote Server"),
                )
                .separator();
        }
        let server = server
            .item(&switch)
            .text(
                "muho_restart_local_server",
                self.text("重启本机服务并重连", "Restart Local Server and Reconnect"),
            )
            .build()?;
        menu.append(&server)?;

        // Keep Tauri's reserved IDs for the native window list and Help search.
        #[cfg(any(target_os = "macos", windows))]
        {
            let window =
                SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, self.text("窗口", "Window"))
                    .minimize_with_text(self.text("最小化", "Minimize"));
            #[cfg(target_os = "macos")]
            let window = window
                .maximize_with_text(self.text("缩放", "Zoom"))
                .separator()
                .close_window_with_text(self.text("关闭窗口", "Close Window"));
            #[cfg(windows)]
            let window = window.maximize_with_text(self.text("最大化", "Maximize"));
            menu.append(&window.build()?)?;
        }

        let copy = MenuItemBuilder::with_id(
            "muho_copy_diagnostics",
            self.text("复制诊断日志", "Copy Diagnostic Logs"),
        )
        .accelerator("CmdOrCtrl+Shift+D")
        .build(app)?;
        let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, self.text("帮助", "Help"))
            .item(&copy)
            .text(
                "muho_open_logs",
                self.text("打开日志文件夹", "Open Logs Folder"),
            );
        #[cfg(not(target_os = "macos"))]
        let help = help.separator().about_with_text(about_label, Some(about));
        menu.append(&help.build()?)?;
        Ok(menu)
    }

    pub(crate) fn install_menu(self, app: &AppHandle, target: ServerMenu) -> tauri::Result<()> {
        if app
            .menu()
            .is_some_and(|menu| menu.id().as_ref() == self.menu_id(target))
        {
            return Ok(());
        }
        app.set_menu(self.build_menu(app, target)?)?;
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
