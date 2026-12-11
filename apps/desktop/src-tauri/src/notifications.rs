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
}

fn dispatch_click_to_webview(app: &AppHandle, target: NotificationClickTarget) {
    let payload_json = match serde_json::to_string(&target) {
        Ok(s) => s,
        Err(_) => return,
    };

    if let Some(win) = app.get_webview_window("main") {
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
            };
        }
        let notification: *mut AnyObject = msg_send![response, notification];
        if notification.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
            };
        }
        let request: *mut AnyObject = msg_send![notification, request];
        if request.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
            };
        }
        let content: *mut AnyObject = msg_send![request, content];
        if content.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
            };
        }
        let user_info: *mut NSDictionary<AnyObject, AnyObject> = msg_send![content, userInfo];
        if user_info.is_null() {
            return NotificationClickTarget {
                event_type: None,
                mission_id: None,
                node_id: None,
            };
        }
        let dict = &*user_info;
        NotificationClickTarget {
            event_type: dict_string(dict, "eventType"),
            mission_id: dict_string(dict, "missionId"),
            node_id: dict_string(dict, "nodeId"),
        }
    }

    pub fn has_bundle() -> bool {
        NSBundle::mainBundle().bundleIdentifier().is_some()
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

pub fn setup_notifications(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::setup(app);

    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[tauri::command]
pub fn desktop_notification_status() -> DesktopNotificationStatus {
    #[cfg(target_os = "macos")]
    {
        if macos::has_bundle() {
            return DesktopNotificationStatus {
                available: true,
                provider: "macos_uncenter".to_string(),
            };
        }
    }
    DesktopNotificationStatus {
        available: false,
        provider: "unsupported".to_string(),
    }
}

#[tauri::command]
pub fn send_desktop_notification(payload: DesktopNotificationPayload) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return macos::send(payload);
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = payload;
        Err("Native desktop notifications are not supported on this platform yet".to_string())
    }
}
