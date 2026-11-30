//! Native iOS chrome for Circle. On iOS the page's panel switcher becomes a real system
//! Liquid Glass tab bar (SwiftUI `glassEffect`, iOS 26; a material blur before that), drawn by
//! UIKit over the webview so the glass refracts the conversation scrolling under it.
//!
//! The page drives it: `invoke('plugin:glass|set_tabs', { tabs, selected })` and listens for
//! the `select` event (`addPluginListener('glass', 'select', …)`). The commands are handled by
//! the Swift side (ios/Sources/GlassPlugin.swift); on other platforms the plugin does nothing
//! and the call rejects, so the page keeps its CSS bar.
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_glass);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("glass")
        .setup(|_app, _api| {
            #[cfg(target_os = "ios")]
            _api.register_ios_plugin(init_plugin_glass)?;
            Ok(())
        })
        .build()
}
