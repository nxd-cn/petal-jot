fn main() {
    // 应用/托盘图标在编译期嵌入（generate_context!），
    // 而 tauri-build 默认只监听 tauri.conf.json，改图标不会触发重编；
    // 监听 icons 目录，保证 `tauri icon` 重新生成后 cargo 会重建并打包新图标。
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
