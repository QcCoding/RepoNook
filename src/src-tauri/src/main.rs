#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = reponook_desktop_lib::run_sequence_editor() {
        std::process::exit(code);
    }
    if let Some(code) = reponook_desktop_lib::run_askpass() {
        std::process::exit(code);
    }
    reponook_desktop_lib::run()
}
