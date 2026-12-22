fn main() {
    println!("cargo:rustc-check-cfg=cfg(xq_has_sck)");
    println!("cargo:rerun-if-changed=src/mac_sck.m");
    println!("cargo:rerun-if-changed=src/mac_cam.m");
    println!("cargo:rerun-if-changed=src/win_cam.cpp");

    #[cfg(target_os = "macos")]
    {
        let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
        if target_os == "macos" {
            cc::Build::new()
                .file("src/mac_sck.m")
                .file("src/mac_cam.m")
                .flag("-fobjc-arc")
                .compile("xq_mac_sck");
            println!("cargo:rustc-cfg=xq_has_sck");
            println!("cargo:rustc-link-lib=framework=AVFoundation");
            println!("cargo:rustc-link-lib=framework=CoreMedia");
            println!("cargo:rustc-link-lib=framework=CoreVideo");
            println!("cargo:rustc-link-lib=framework=Accelerate");
            println!("cargo:rustc-link-lib=framework=CoreGraphics");
            println!("cargo:rustc-link-lib=framework=Foundation");
        }
    }

    #[cfg(target_os = "windows")]
    {
        let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
        if target_os == "windows" {
            cc::Build::new()
                .cpp(true)
                .file("src/win_cam.cpp")
                .compile("xq_win_cam");
            println!("cargo:rustc-link-lib=mfplat");
            println!("cargo:rustc-link-lib=mf");
            println!("cargo:rustc-link-lib=mfreadwrite");
            println!("cargo:rustc-link-lib=mfuuid");
            println!("cargo:rustc-link-lib=ole32");
        }
    }
}
