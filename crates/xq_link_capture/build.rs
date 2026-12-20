fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/mac_sck.m");
        println!("cargo:rerun-if-changed=src/mac_cam.m");
        cc::Build::new()
            .file("src/mac_sck.m")
            .file("src/mac_cam.m")
            .flag("-fobjc-arc")
            .compile("xq_mac_sck");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=CoreMedia");
        println!("cargo:rustc-link-lib=framework=CoreVideo");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }

    #[cfg(target_os = "windows")]
    {
        println!("cargo:rerun-if-changed=src/win_cam.cpp");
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
