// `register_listener` / `remove_listener` are implemented by Tauri's Swift `Plugin` base class;
// listing them here generates the permissions the page needs for addPluginListener().
const COMMANDS: &[&str] = &["set_tabs", "register_listener", "remove_listener"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
