use std::path::Path;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        model();
        notify();
    }
    tauri_build::build()
}

/// The language model: our code in native/model, and llama.cpp, which native/model/fetch.sh downloads.
fn model() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../native/model").canonicalize().expect("native/model");
    let framework = dir.join("llama.xcframework/macos-arm64_x86_64");
    assert!(framework.exists(), "llama.cpp is missing. Run `pnpm native`.");
    let source = dir.join("Sources/KiteModel");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rerun-if-changed={}", dir.join("llama.xcframework/.build-id").display());
    cc::Build::new()
        .file(source.join("KiteModel.m"))
        .include(source.join("include"))
        .flag("-fobjc-arc")
        .flag("-fmodules")
        .flag("-Wno-unused-parameter")
        .flag(format!("-F{}", framework.display()))
        .compile("KiteModel");
    println!("cargo:rustc-link-search=framework={}", framework.display());
    println!("cargo:rustc-link-lib=framework=llama");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
    // `tauri dev` runs the program outside of an app.
    if std::env::var("PROFILE").as_deref() == Ok("debug") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,{}", framework.display());
    }
}

/// Notifications: our code in native/mac.
fn notify() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../native/mac");
    println!("cargo:rerun-if-changed={}", dir.display());
    cc::Build::new().file(dir.join("KiteNotify.m")).include(&dir).flag("-fobjc-arc").flag("-fmodules").flag("-Wno-unused-parameter").compile("KiteNotify");
    println!("cargo:rustc-link-lib=framework=UserNotifications");
}
