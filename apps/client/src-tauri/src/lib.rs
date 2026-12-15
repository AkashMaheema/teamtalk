#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = {
        use tauri::{Emitter, Manager};
        use tauri_plugin_global_shortcut::{
            Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
        };

        let ptt_shortcut = Shortcut::new(Some(Modifiers::ALT), Code::KeyV);
        let mute_shortcut = Shortcut::new(Some(Modifiers::ALT), Code::KeyM);

        builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(move |app, shortcut, event| {
                        if shortcut == &ptt_shortcut {
                            match event.state() {
                                ShortcutState::Pressed => {
                                    let _ = app.emit("tt-ptt", "down");
                                    if let Some(win) = app.get_webview_window("main") {
                                        let _ = win.eval(
                                            "window.dispatchEvent(new Event('tt-global-ptt-down'))",
                                        );
                                    }
                                }
                                ShortcutState::Released => {
                                    let _ = app.emit("tt-ptt", "up");
                                    if let Some(win) = app.get_webview_window("main") {
                                        let _ = win.eval(
                                            "window.dispatchEvent(new Event('tt-global-ptt-up'))",
                                        );
                                    }
                                }
                            }
                        } else if shortcut == &mute_shortcut
                            && event.state() == ShortcutState::Pressed
                        {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.eval(
                                    "window.dispatchEvent(new Event('tt-global-toggle-mic'))",
                                );
                            }
                        }
                    })
                    .build(),
            )
            .setup(move |app| {
                let _ = app.global_shortcut().register(ptt_shortcut);
                let _ = app.global_shortcut().register(mute_shortcut);
                Ok(())
            })
    };

    builder
        .run(tauri::generate_context!())
        .expect("error while running Team Talk application");
}
