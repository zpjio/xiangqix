fn main() {
    println!("cargo:rustc-check-cfg=cfg(xq_has_sck)");
    println!("cargo:rerun-if-changed=src/mac_sck.m");

    #[cfg(target_os = "macos")]
    {
        let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
        if target_os == "macos" {
            cc::Build::new()
                .file("src/mac_sck.m")
                .flag("-fobjc-arc")
                .compile("xq_mac_sck");
            println!("cargo:rustc-cfg=xq_has_sck");
            println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
            println!("cargo:rustc-link-lib=framework=CoreMedia");
            println!("cargo:rustc-link-lib=framework=CoreVideo");
            println!("cargo:rustc-link-lib=framework=CoreGraphics");
            println!("cargo:rustc-link-lib=framework=Foundation");
        }
    }
}
