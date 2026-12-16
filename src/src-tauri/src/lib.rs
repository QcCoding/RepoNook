mod clipboard;
mod commands;
mod credentials;
mod git;
mod model;
mod network_proxy;
#[cfg(windows)]
mod process_job;
mod settings;
mod terminal;
use tauri::{Emitter, Manager};

pub use credentials::run_askpass;
pub use git::run_sequence_editor;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(commands::BackendState::default())
        .manage(terminal::TerminalState::default())
        .setup(|app| {
            settings::load(app.handle());
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                window.with_webview(|webview| {
                    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
                    use windows_core::Interface;
                    // Disable WebView accelerators, while leaving editing shortcuts and
                    // DOM keyboard events available to the application's own handlers.
                    let configure = || -> windows_core::Result<()> {
                        unsafe {
                            let settings = webview.controller().CoreWebView2()?.Settings()?;
                            settings.cast::<ICoreWebView2Settings3>()?
                                .SetAreBrowserAcceleratorKeysEnabled(false)?;
                            settings.SetAreDefaultContextMenusEnabled(false)?;
                        }
                        Ok(())
                    };
                    if let Err(error) = configure() {
                        eprintln!("Failed to disable WebView browser shortcuts: {error}");
                    }
                })?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(focused) = event {
                #[cfg(windows)]
                if let Ok(hwnd) = window.hwnd() {
                    // WebView2 can exchange keyboard focus with its host while RepoNook stays in front.
                    let foreground = unsafe {
                        windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow()
                    };
                    if !focused && foreground == hwnd.0 {
                        return;
                    }
                }
                let _ = window.emit_to(window.label(), "workbench-focus-changed", focused);
            }
        })
        .invoke_handler(tauri::generate_handler![
            settings::get_settings,
            settings::save_settings,
            commands::open_external_editor,
            commands::detect_git,
            commands::get_repository,
            commands::get_history,
            commands::get_commit_sync,
            commands::get_tags,
            commands::merged_branches,
            commands::get_worktrees,
            commands::get_reflog,
            commands::search_history,
            commands::get_diff,
            commands::get_conflict,
            commands::save_conflict,
            commands::stage_conflict,
            commands::get_directory,
            commands::search_directory,
            commands::get_directory_children,
            commands::check_copy_files,
            commands::copy_files,
            commands::open_in_file_manager,
            commands::rename_entry,
            commands::delete_entry,
            commands::get_changed_files,
            commands::read_file,
            commands::read_hex_page,
            commands::file_applications,
            commands::extension_applications,
            commands::open_with_application,
            commands::save_worktree_file,
            commands::read_file_preview,
            commands::get_file_history,
            commands::get_blame,
            commands::get_line_annotations,
            commands::get_line_history,
            commands::preview_ignore,
            commands::ignore_item,
            commands::get_commit_files,
            commands::init_repository,
            commands::clone_repository,
            commands::stage_files,
            commands::preview_discard,
            commands::discard_files,
            commands::apply_diff_hunk,
            commands::commit_changes,
            commands::branch_operation,
            commands::preview_branch_deletion,
            commands::current_branch_contains_commit,
            commands::sync_repository,
            commands::cancel_git_task,
            commands::git_operation,
            commands::git_task_operation,
            commands::compare_commits,
            commands::get_stash_diff,
            commands::get_related_commits,
            commands::save_remote,
            commands::get_remote_branches,
            commands::fetch_remote_branch,
            commands::checkout_branch,
            commands::create_tracking_branch,
            commands::remove_remote,
            commands::get_remote_credential,
            commands::save_remote_credential,
            commands::remove_remote_credential,
            terminal::start_terminal,
            terminal::write_terminal,
            terminal::resize_terminal,
            terminal::close_terminal,
            terminal::terminal_paths,
            terminal::terminal_completions,
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 RepoNook 桌面应用")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<commands::BackendState>().git_tasks.shutdown();
                app.state::<terminal::TerminalState>().shutdown();
            }
        });
}
