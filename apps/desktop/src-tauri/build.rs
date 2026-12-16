fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/link/mac_ocr.m");
        cc::Build::new()
            .file("src/link/mac_ocr.m")
            .flag("-fobjc-arc")
            .compile("xq_mac_ocr");
        println!("cargo:rustc-link-lib=framework=Vision");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    tauri_build::build()
}
