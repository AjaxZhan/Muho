use crate::locale::Locale;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationPayload {
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub event_type: Option<String>,
    pub title: String,
    pub subtitle: Option<String>,
    pub body: String,
    pub sound: Option<String>,
    pub mission_id: Option<String>,
    pub node_id: Option<String>,
    pub server_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationStatus {
    pub available: bool,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationClickTarget {
    #[serde(rename = "type")]
    event_type: Option<String>,
    mission_id: Option<String>,
    node_id: Option<String>,
    server_id: Option<String>,
}

fn dispatch_click_to_webview(app: &AppHandle, target: NotificationClickTarget) {
    let payload_json = match serde_json::to_string(&target) {
        Ok(s) => s,
        Err(_) => return,
    };

    // ADR-0010 D3 §3: Route notification click to the exact window bound to `server_id` (or main)
    let preferred_label = target
        .server_id
        .as_deref()
        .and_then(|sid| crate::resolve_window_label_for_server(app, sid))
        .unwrap_or_else(|| "main".to_string());

    let win = app
        .get_webview_window(&preferred_label)
        .or_else(|| app.get_webview_window("main"));

    if let Some(win) = win {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let script = format!(
            "window.__muhoPendingNotificationTarget = {payload_json}; if (typeof window.__muhoHandleNotificationClick === 'function') {{ window.__muhoHandleNotificationClick({payload_json}); }}"
        );
        let _ = win.eval(&script);
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{dispatch_click_to_webview, DesktopNotificationPayload, NotificationClickTarget};
    use block2::{Block, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{define_class, msg_send, AnyThread, DefinedClass};
    use objc2_foundation::{NSBundle, NSDictionary, NSError, NSMutableDictionary, NSObject, NSString};
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicU64, Ordering};
    use tauri::AppHandle;

    #[link(name = "UserNotifications", kind = "framework")]
    extern "C" {}

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {}

    static DELEGATE_STORAGE: OnceLock<usize> = OnceLock::new();
    static NOTIF_SEQ: AtomicU64 = AtomicU64::new(1);

    pub struct DelegateIvars {
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "MuhoUserNotificationCenterDelegate"]
        #[ivars = DelegateIvars]
        struct MuhoNotificationDelegate;

        impl MuhoNotificationDelegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: *mut AnyObject,
                _notification: *mut AnyObject,
                completion_handler: &Block<dyn Fn(usize)>,
            ) {
                // UNNotificationPresentationOptionSound (1<<1) | List (1<<3) | Banner (1<<4)
                completion_handler.call((2 | 8 | 16,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive_response(
                &self,
                _center: *mut AnyObject,
                response: *mut AnyObject,
                completion_handler: &Block<dyn Fn()>,
            ) {
                let target = unsafe { extract_click_target(response) };
                let app = self.ivars().app.clone();
                let app_for_main = app.clone();
                let _ = app.run_on_main_thread(move || {
                    unsafe { activate_app() };
                    dispatch_click_to_webview(&app_for_main, target);
                });
                completion_handler.call(());
            }
        }
    );

    impl MuhoNotificationDelegate {
        fn new(app: AppHandle) -> Retained<Self> {
            let this = Self::alloc().set_ivars(DelegateIvars { app });
            unsafe { msg_send![super(this), init] }
        }
    }

    unsafe fn activate_app() {
        if let Some(ns_app_cls) = AnyClass::get(c"NSApplication") {
            let ns_app: *mut AnyObject = msg_send![ns_app_cls, sharedApplication];
            if !ns_app.is_null() {
                let _: () = msg_send![ns_app, activateIgnoringOtherApps: Bool::YES];
            }
        }
    }

    unsafe fn dict_string(dict: &NSDictionary<AnyObject, AnyObject>, key: &str) -> Option<String> {
        let k = NSString::from_str(key);
        let obj: *mut AnyObject = msg_send![dict, objectForKey: &*k];
        if obj.is_null() {
            return None;
        }
        let ns_str_cls = AnyClass::get(c"NSString")?;
        let is_str: Bool = msg_send![obj, isKindOfClass: ns_str_cls];
        if !is_str.as_bool() {
            return None;
        }
        let s: &NSString = &*(obj as *const NSString);
        let rust_str = s.to_string();
        if rust_str.trim().is_empty() {
            None
        } else {
            Some(rust_str)
        }
    }

    unsafe fn extract_click_target(response: *mut AnyObject) -> NotificationClickTarget {
        if response.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
                server_id: None,
            };
        }
        let notification: *mut AnyObject = msg_send![response, notification];
        if notification.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
                server_id: None,
            };
        }
        let request: *mut AnyObject = msg_send![notification, request];
        if request.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
                server_id: None,
            };
        }
        let content: *mut AnyObject = msg_send![request, content];
        if content.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
                server_id: None,
            };
        }
        let user_info: *mut NSDictionary<AnyObject, AnyObject> = msg_send![content, userInfo];
        if user_info.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
                server_id: None,
            };
        }
        let dict = &*user_info;
        NotificationClickTarget {
            event_type: dict_string(dict, "eventType"),
            mission_id: dict_string(dict, "missionId"),
            node_id: dict_string(dict, "nodeId"),
            server_id: dict_string(dict, "serverId"),
        }
    }

    pub fn has_bundle() -> bool {
        objc2::rc::autoreleasepool(|_| NSBundle::mainBundle().bundleIdentifier().is_some())
    }

    fn current_center() -> Option<*mut AnyObject> {
        if !has_bundle() {
            return None;
        }
        let cls = AnyClass::get(c"UNUserNotificationCenter")?;
        let center: *mut AnyObject = unsafe { msg_send![cls, currentNotificationCenter] };
        if center.is_null() {
            None
        } else {
            Some(center)
        }
    }

    pub fn setup(app: &AppHandle) {
        let Some(center) = current_center() else {
            return;
        };

        let delegate_ptr = *DELEGATE_STORAGE.get_or_init(|| {
            let delegate = MuhoNotificationDelegate::new(app.clone());
            // Keep delegate alive for the lifetime of the desktop process
            Retained::into_raw(delegate) as usize
        });

        unsafe {
            let _: () = msg_send![center, setDelegate: delegate_ptr as *mut AnyObject];

            // Request Badge (1) | Sound (2) | Alert (4) authorization
            let auth_block = RcBlock::new(|_granted: Bool, _err: *mut NSError| {});
            let _: () = msg_send![
                center,
                requestAuthorizationWithOptions: 7usize,
                completionHandler: &*auth_block
            ];
        }
    }

    pub fn send(payload: DesktopNotificationPayload) -> Result<(), String> {
        // Wrap in autoreleasepool so Tokio worker threads never leak autoreleased Objective-C objects
        objc2::rc::autoreleasepool(|_| send_inner(payload))
    }

    fn send_inner(payload: DesktopNotificationPayload) -> Result<(), String> {
        let center = current_center().ok_or_else(|| {
            "UNUserNotificationCenter unavailable (app is not running from a macOS .app bundle)"
                .to_string()
        })?;

        unsafe {
            let content_cls = AnyClass::get(c"UNMutableNotificationContent")
                .ok_or_else(|| "UNMutableNotificationContent class not found".to_string())?;
            let content_alloc: *mut AnyObject = msg_send![content_cls, alloc];
            let content: Retained<AnyObject> = Retained::from_raw(msg_send![content_alloc, init])
                .ok_or_else(|| "Failed to init UNMutableNotificationContent".to_string())?;

            let title = NSString::from_str(&payload.title);
            let _: () = msg_send![&*content, setTitle: &*title];

            if let Some(sub) = payload.subtitle.as_deref() {
                if !sub.trim().is_empty() {
                    let ns_sub = NSString::from_str(sub);
                    let _: () = msg_send![&*content, setSubtitle: &*ns_sub];
                }
            }

            let body = NSString::from_str(&payload.body);
            let _: () = msg_send![&*content, setBody: &*body];

            if let Some(sound_name) = payload.sound.as_deref() {
                let trimmed = sound_name.trim();
                if !trimmed.is_empty() {
                    if let Some(sound_cls) = AnyClass::get(c"UNNotificationSound") {
                        let sound_obj: *mut AnyObject = if trimmed.eq_ignore_ascii_case("default") {
                            msg_send![sound_cls, defaultSound]
                        } else {
                            let file_name = if trimmed.contains('.') {
                                trimmed.to_string()
                            } else {
                                format!("{trimmed}.aiff")
                            };
                            let ns_sound = NSString::from_str(&file_name);
                            msg_send![sound_cls, soundNamed: &*ns_sound]
                        };
                        if !sound_obj.is_null() {
                            let _: () = msg_send![&*content, setSound: sound_obj];
                        }
                    }
                }
            }

            let user_info: Retained<NSMutableDictionary<NSString, NSString>> =
                NSMutableDictionary::new();
            if let Some(ref et) = payload.event_type {
                if !et.trim().is_empty() {
                    let k = NSString::from_str("eventType");
                    let v = NSString::from_str(et);
                    let _: () = msg_send![&*user_info, setObject: &*v, forKey: &*k];
                }
            }
            if let Some(ref mid) = payload.mission_id {
                if !mid.trim().is_empty() {
                    let k = NSString::from_str("missionId");
                    let v = NSString::from_str(mid);
                    let _: () = msg_send![&*user_info, setObject: &*v, forKey: &*k];
                }
            }
            if let Some(ref nid) = payload.node_id {
                if !nid.trim().is_empty() {
                    let k = NSString::from_str("nodeId");
                    let v = NSString::from_str(nid);
                    let _: () = msg_send![&*user_info, setObject: &*v, forKey: &*k];
                }
            }
            if let Some(ref sid) = payload.server_id {
                if !sid.trim().is_empty() {
                    let k = NSString::from_str("serverId");
                    let v = NSString::from_str(sid);
                    let _: () = msg_send![&*user_info, setObject: &*v, forKey: &*k];
                }
            }
            let _: () = msg_send![&*content, setUserInfo: &*user_info];

            let req_id = payload.id.unwrap_or_else(|| {
                format!("muho-notif-{}", NOTIF_SEQ.fetch_add(1, Ordering::Relaxed))
            });
            let ns_req_id = NSString::from_str(&req_id);
            let req_cls = AnyClass::get(c"UNNotificationRequest")
                .ok_or_else(|| "UNNotificationRequest class not found".to_string())?;
            let nil_trigger: *mut AnyObject = std::ptr::null_mut();
            let request: *mut AnyObject = msg_send![
                req_cls,
                requestWithIdentifier: &*ns_req_id,
                content: &*content,
                trigger: nil_trigger
            ];
            if request.is_null() {
                return Err("Failed to construct UNNotificationRequest".to_string());
            }

            let add_block = RcBlock::new(|_err: *mut NSError| {});
            let _: () = msg_send![
                center,
                addNotificationRequest: request,
                withCompletionHandler: &*add_block
            ];
        }

        Ok(())
    }
}

#[cfg(windows)]
static WINDOWS_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

#[cfg(any(windows, test))]
fn windows_toast_xml(sound: Option<&str>) -> String {
    // Sound names are shared with macOS. Never interpolate server data into XML.
    let audio = match sound.map(str::trim) {
        Some("") => r#"<audio silent="true"/>"#,
        Some("Ping") => r#"<audio src="ms-winsoundevent:Notification.IM"/>"#,
        Some("Pop") => r#"<audio src="ms-winsoundevent:Notification.Mail"/>"#,
        Some("Hero") => r#"<audio src="ms-winsoundevent:Notification.Reminder"/>"#,
        Some("Submarine") => r#"<audio src="ms-winsoundevent:Notification.SMS"/>"#,
        _ => r#"<audio src="ms-winsoundevent:Notification.Default"/>"#,
    };
    format!(r#"<toast><visual><binding template="ToastGeneric"/></visual>{audio}</toast>"#)
}

#[cfg(windows)]
fn send_windows_toast(payload: DesktopNotificationPayload) -> windows::core::Result<()> {
    use windows::core::{HSTRING, IInspectable};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    // The WebSocket watcher runs on Tokio workers. A UI thread may already be STA.
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() };
        }
    }
    let _apartment = match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
        Ok(()) => Some(Apartment),
        Err(error) if error.code() == RPC_E_CHANGED_MODE => None,
        Err(error) => return Err(error),
    };

    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(windows_toast_xml(payload.sound.as_deref())))?;
    let binding = document.SelectSingleNode(&HSTRING::from("/toast/visual/binding"))?;
    for text in [Some(payload.title), payload.subtitle, Some(payload.body)]
        .into_iter()
        .flatten()
        .filter(|text| !text.is_empty())
    {
        let element = document.CreateElement(&HSTRING::from("text"))?;
        element.SetInnerText(&HSTRING::from(text))?;
        binding.AppendChild(&element)?;
    }
    let toast = ToastNotification::CreateToastNotification(&document)?;
    let target = NotificationClickTarget {
        event_type: payload.event_type,
        mission_id: payload.mission_id,
        node_id: payload.node_id,
        server_id: payload.server_id,
    };
    toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
        if let Some(app) = WINDOWS_APP.get() {
            dispatch_click_to_webview(app, target.clone());
        }
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from("dev.muho.desktop"))?
        .Show(&toast)
}

pub fn setup_notifications(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::setup(app);

    #[cfg(windows)]
    let _ = WINDOWS_APP.set(app.clone());
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = app;
}

#[tauri::command]
pub fn desktop_notification_status(
    window: tauri::WebviewWindow,
) -> Result<DesktopNotificationStatus, String> {
    crate::ensure_trusted_window(&window, true)?;
    #[cfg(target_os = "macos")]
    {
        if macos::has_bundle() {
            return Ok(DesktopNotificationStatus {
                available: true,
                provider: "macos_uncenter".to_string(),
            });
        }
    }
    #[cfg(windows)]
    return Ok(DesktopNotificationStatus {
        available: true,
        provider: "windows_toast".to_string(),
    });
    #[cfg(not(windows))]
    Ok(DesktopNotificationStatus {
        available: false,
        provider: "unsupported".to_string(),
    })
}

#[tauri::command]
pub fn send_desktop_notification(
    window: tauri::WebviewWindow,
    payload: DesktopNotificationPayload,
) -> Result<(), String> {
    crate::ensure_trusted_window(&window, false)?;
    deliver_native_notification(payload)
}

pub fn deliver_native_notification(payload: DesktopNotificationPayload) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return macos::send(payload);
    }

    #[cfg(windows)]
    {
        use windows::Win32::System::Diagnostics::Debug::MessageBeep;
        use windows::Win32::UI::WindowsAndMessaging::MB_ICONINFORMATION;

        let audible = payload.sound.as_deref().is_some_and(|s| !s.trim().is_empty());
        send_windows_toast(payload).map_err(|error| {
            crate::diag_log::log_line("notifications", &format!("Windows Toast failed ({:?})", error.code()));
            // Fall back only on a failed WinRT call. A successful Show owns its audio.
            if audible && unsafe { MessageBeep(MB_ICONINFORMATION) }.is_err() {
                crate::diag_log::log_line("notifications", "Windows sound fallback failed");
            }
            error.to_string()
        })
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = payload;
        Err("Native desktop notifications are not supported on this platform yet".to_string())
    }
}

// Older Servers send pre-rendered banners. Translate only their exact built-in
// templates, leaving status text, names, diagnostics and click targets intact.
fn localize_server_notification(payload: &mut DesktopNotificationPayload, locale: Locale) {
    if locale != Locale::English {
        return;
    }
    let kind = payload.event_type.as_deref().unwrap_or_default();
    let title = match (kind, payload.title.as_str()) {
        ("node_blocked", "Muho · 节点等待确认") => "Muho · Node awaiting confirmation",
        ("inbox_created", "Muho · 需要人工介入") => "Muho · Action required",
        ("node_completed", "Muho · 任务完成") => "Muho · Task completed",
        ("node_error", "Muho · 节点异常") => "Muho · Node error",
        ("operator_completed", "Muho · 总控台完成") => "Muho · SuperAgent finished",
        ("test", "Muho · 测试通知") => "Muho · Test notification",
        _ => return,
    };
    payload.title = title.to_string();
    if kind == "test" {
        if matches!(payload.subtitle.as_deref(), Some("macOS 系统通知已就绪" | "系统通知已就绪")) {
            payload.subtitle = Some("System notifications are ready".into());
        }
        if payload.body
            == "当任意 Mission 节点完成任务、受阻或需要人工介入时，你将在这里收到实时提醒。"
        {
            payload.body = "You’ll receive alerts when a Node completes a task, gets blocked or needs your input.".into();
        }
    }
    if kind == "operator_completed" {
        if let Some(name) = payload
            .subtitle
            .as_deref()
            .and_then(|s| s.strip_prefix("总控台 / "))
        {
            payload.subtitle = Some(format!("SuperAgent / {name}"));
        }
        if payload.body == "总控台 Agent 已完成当前回合" {
            payload.body = "SuperAgent completed the current turn.".into();
        }
    }
    if let Some(id) = &payload.node_id {
        let Some(message) = payload.body.strip_prefix(&format!("节点 {id} ")) else {
            return;
        };
        payload.body = match (kind, message) {
            ("node_blocked", "需要人工确认或输入") => {
                format!("Node {id} needs confirmation or input.")
            }
            ("node_completed", "运行已结束") => format!("Node {id} finished running."),
            ("node_completed", "已完成当前任务") => {
                format!("Node {id} completed the current task.")
            }
            ("node_error", "执行出现错误，请检查终端") => {
                format!("Node {id} encountered an error. Check the terminal.")
            }
            _ => return,
        };
    }
}

/// Spawns a Rust-managed WebSocket listener on `/ws/system/events?desktop_notify=1` so the
/// Tauri main process is the SOLE native notification owner per Server (ADR-0010 P1-6).
pub fn spawn_server_notification_watcher(
    server_id: String,
    server_name: String,
    base_url: String,
    bearer_token: String,
    tls_sha256: Option<String>,
    cancel: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let ws_base = base_url
            .trim_end_matches('/')
            .replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1);
        let ws_url = format!("{ws_base}/ws/system/events?desktop_notify=1");
        let is_tls = ws_url.starts_with("wss://");
        let tls_connector = if is_tls {
            match crate::proxy::build_tls_client_config(tls_sha256.as_deref()) {
                Ok(cfg) => Some(tokio_tungstenite::Connector::Rustls(cfg)),
                Err(err) => {
                    eprintln!("[muho-notify] Failed to build TLS config for {server_id}: {err}");
                    return;
                }
            }
        } else {
            None
        };

        let mut cancel_rx = cancel;
        let mut backoff_ms: u64 = 1_000;
        loop {
            if *cancel_rx.borrow() {
                break;
            }
            let Ok(mut req) = ws_url.clone().into_client_request() else {
                break;
            };
            if let Ok(hv) = format!("Bearer {bearer_token}").parse() {
                req.headers_mut().insert("Authorization", hv);
            }
            let connect_res = tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        return;
                    }
                    continue;
                }
                res = tokio::time::timeout(
                    std::time::Duration::from_secs(10),
                    tokio_tungstenite::connect_async_tls_with_config(
                        req,
                        None,
                        false,
                        tls_connector.clone(),
                    ),
                ) => res,
            };
            if let Ok(Ok((mut ws, _))) = connect_res {
                backoff_ms = 1_000;
                let mut ping_interval =
                    tokio::time::interval(std::time::Duration::from_secs(30));
                ping_interval.tick().await;
                let mut awaiting_pong = false;
                loop {
                    tokio::select! {
                        _ = cancel_rx.changed() => {
                            if *cancel_rx.borrow() {
                                let _ = ws.close(None).await;
                                return;
                            }
                        }
                        _ = ping_interval.tick() => {
                            if awaiting_pong {
                                // Half-open socket after sleep/NAT drop -> reconnect
                                break;
                            }
                            awaiting_pong = true;
                            if ws.send(tokio_tungstenite::tungstenite::Message::Ping(Vec::new().into())).await.is_err() {
                                break;
                            }
                        }
                        msg = ws.next() => {
                            match msg {
                                Some(Ok(tokio_tungstenite::tungstenite::Message::Pong(_))) => {
                                    awaiting_pong = false;
                                }
                                Some(Ok(tokio_tungstenite::tungstenite::Message::Ping(p))) => {
                                    awaiting_pong = false;
                                    let _ = ws.send(tokio_tungstenite::tungstenite::Message::Pong(p)).await;
                                }
                                Some(Ok(tokio_tungstenite::tungstenite::Message::Text(txt))) => {
                                    awaiting_pong = false;
                                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                                        if val.get("type").and_then(|v| v.as_str()) == Some("system.notification") {
                                            if let Some(n) = val.get("notification") {
                                                let title = n.get("title").and_then(|v| v.as_str()).unwrap_or("Muho").to_string();
                                                let subtitle = n.get("subtitle").and_then(|v| v.as_str()).map(String::from);
                                                let body = n.get("body").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                                let mut payload = DesktopNotificationPayload {
                                                    id: n.get("id").and_then(|v| v.as_str()).map(String::from),
                                                    event_type: n.get("type").and_then(|v| v.as_str()).map(String::from),
                                                    title,
                                                    subtitle,
                                                    body,
                                                    sound: n.get("sound").and_then(|v| v.as_str()).map(String::from),
                                                    mission_id: n.get("missionId").and_then(|v| v.as_str()).map(String::from),
                                                    node_id: n.get("nodeId").and_then(|v| v.as_str()).map(String::from),
                                                    server_id: Some(server_id.clone()),
                                                };
                                                localize_server_notification(&mut payload, Locale::current());
                                                if server_id != "local" {
                                                    payload.subtitle = Some(match payload.subtitle {
                                                        Some(s) if !s.is_empty() => format!("[{server_name}] {s}"),
                                                        _ => server_name.clone(),
                                                    });
                                                }
                                                let _ = deliver_native_notification(payload);
                                            }
                                        }
                                    }
                                }
                                Some(Ok(tokio_tungstenite::tungstenite::Message::Close(_))) | None => break,
                                Some(Err(_)) => break,
                                _ => {}
                            }
                        }
                    }
                }
            }
            if *cancel_rx.borrow() {
                break;
            }
            tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)) => {}
            }
            backoff_ms = (backoff_ms * 2).min(15_000);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_toast_uses_only_system_sounds_and_honors_mute() {
        for (sound, event) in [
            (None, "Default"),
            (Some("Glass"), "Default"),
            (Some("Ping"), "IM"),
            (Some("Pop"), "Mail"),
            (Some("Hero"), "Reminder"),
            (Some("Submarine"), "SMS"),
            (Some("bad\"/><script/>"), "Default"),
        ] {
            let xml = windows_toast_xml(sound);
            assert!(xml.ends_with(&format!(
                r#"</visual><audio src="ms-winsoundevent:Notification.{event}"/></toast>"#
            )));
            assert!(!xml.contains("script"));
        }
        for sound in ["", "  "] {
            assert!(windows_toast_xml(Some(sound)).ends_with(r#"<audio silent="true"/></toast>"#));
        }
    }

    #[test]
    fn translates_only_builtin_notifications_and_preserves_server_text() {
        let mut banner: DesktopNotificationPayload = serde_json::from_value(serde_json::json!({
            "type": "node_completed",
            "title": "Muho · 任务完成",
            "subtitle": "研究 / 用户节点",
            "body": "节点 abc 已完成当前任务",
            "nodeId": "abc",
            "serverId": "remote"
        }))
        .unwrap();
        localize_server_notification(&mut banner, Locale::Chinese);
        assert_eq!(banner.title, "Muho · 任务完成");
        let mut custom = banner.clone();
        custom.body = "节点 abc 已完成当前任务：原始输出".into();
        localize_server_notification(&mut custom, Locale::English);
        assert_eq!(custom.body, "节点 abc 已完成当前任务：原始输出");
        localize_server_notification(&mut banner, Locale::English);
        assert_eq!(banner.title, "Muho · Task completed");
        assert_eq!(banner.body, "Node abc completed the current task.");
        assert_eq!(banner.subtitle.as_deref(), Some("研究 / 用户节点"));
        assert_eq!(banner.server_id.as_deref(), Some("remote"));
    }
}
