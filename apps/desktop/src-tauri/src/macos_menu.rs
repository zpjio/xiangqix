//! macOS 原生中文顶部菜单栏（仅在 macOS 启用，Windows / Linux 保持无菜单栏精简窗口）。

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{App, Emitter, Manager};

pub const MENU_ACTION_EVENT: &str = "app://menu-action";

pub fn install_macos_menu(app: &App) -> tauri::Result<()> {
    // 1. 应用菜单（象棋X）
    let check_updates = MenuItemBuilder::new("检查更新…")
        .id("menu:check-updates")
        .build(app)?;
    let settings = MenuItemBuilder::new("设置…")
        .id("menu:settings")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let app_menu = SubmenuBuilder::new(app, "象棋X")
        .item(&PredefinedMenuItem::about(app, Some("关于象棋X"), None)?)
        .item(&check_updates)
        .separator()
        .item(&settings)
        .separator()
        .item(&PredefinedMenuItem::services(app, Some("服务"))?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some("隐藏象棋X"))?)
        .item(&PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?)
        .item(&PredefinedMenuItem::show_all(app, Some("全部显示"))?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some("退出象棋X"))?)
        .build()?;

    // 2. 对局菜单（替代默认 File）
    let new_game = MenuItemBuilder::new("新建对局")
        .id("menu:new-game")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let import_game = MenuItemBuilder::new("导入棋谱…")
        .id("menu:import-game")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let export_game = MenuItemBuilder::new("导出棋谱…")
        .id("menu:export-game")
        .accelerator("CmdOrCtrl+Shift+E")
        .build(app)?;

    let game_menu = SubmenuBuilder::new(app, "对局")
        .item(&new_game)
        .item(&import_game)
        .item(&export_game)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some("关闭窗口"))?)
        .build()?;

    // 3. 编辑菜单（保留系统标准项，确保输入框复制/粘贴/撤销快捷键正常）
    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .item(&PredefinedMenuItem::undo(app, Some("撤销"))?)
        .item(&PredefinedMenuItem::redo(app, Some("重做"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("剪切"))?)
        .item(&PredefinedMenuItem::copy(app, Some("复制"))?)
        .item(&PredefinedMenuItem::paste(app, Some("粘贴"))?)
        .item(&PredefinedMenuItem::select_all(app, Some("全选"))?)
        .build()?;

    // 4. 视图菜单
    let flip_board = MenuItemBuilder::new("翻转棋盘")
        .id("menu:flip-board")
        .accelerator("CmdOrCtrl+Shift+F")
        .build(app)?;
    let toggle_analysis = MenuItemBuilder::new("开关引擎分析")
        .id("menu:toggle-analysis")
        .accelerator("CmdOrCtrl+Shift+A")
        .build(app)?;
    let toggle_theme = MenuItemBuilder::new("切换明暗主题")
        .id("menu:toggle-theme")
        .build(app)?;

    let view_menu = SubmenuBuilder::new(app, "视图")
        .item(&flip_board)
        .item(&toggle_analysis)
        .item(&toggle_theme)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some("进入全屏"))?)
        .build()?;

    // 5. 窗口菜单
    let window_menu = SubmenuBuilder::new(app, "窗口")
        .item(&PredefinedMenuItem::minimize(app, Some("最小化"))?)
        .item(&PredefinedMenuItem::maximize(app, Some("缩放"))?)
        .separator()
        .item(&PredefinedMenuItem::bring_all_to_front(
            app,
            Some("前置全部窗口"),
        )?)
        .build()?;

    // 6. 帮助菜单
    let open_website = MenuItemBuilder::new("访问官网")
        .id("menu:open-website")
        .build(app)?;
    let open_engine_guide = MenuItemBuilder::new("外部引擎指南")
        .id("menu:open-engine-guide")
        .build(app)?;

    let help_menu = SubmenuBuilder::new(app, "帮助")
        .item(&open_website)
        .item(&open_engine_guide)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &game_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ])
        .build()?;

    app.set_menu(menu)?;

    app.on_menu_event(|app_handle, event| {
        let id = event.id().as_ref();
        if id.starts_with("menu:") {
            if let Some(win) = app_handle.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            let _ = app_handle.emit(MENU_ACTION_EVENT, id);
        }
    });

    Ok(())
}
