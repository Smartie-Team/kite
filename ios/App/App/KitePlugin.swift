import WebKit
import AVFoundation
import AuthenticationServices
import Capacitor
import CoreLocation
import Intents
import KiteModel
import LocalAuthentication
import Security
import UIKit
import UserNotifications

/// Keychain storage, Face ID, location and browser sign-in for the web layer. See src/platform/index.ts.
@objc(KitePlugin)
public class KitePlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding, CLLocationManagerDelegate {
    public let identifier = "KitePlugin"
    public let jsName = "Kite"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "secureGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureRemove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureRemoveAll", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "biometryAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "sound", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "freeze", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "languages", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "confirm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prompt", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ready", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "display", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forgetFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearNotifications", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoAlbums", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cameraAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoChooseMore", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "systemSettings", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "appearance", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "fieldHeight", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "webAuth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelCancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelRemove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelRun", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "watchLocation", returnType: CAPPluginReturnCallback),
        CAPPluginMethod(name: "clearLocation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "callStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "callUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "callEnd", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "callsForget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "answers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "answered", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeShared", returnType: CAPPluginReturnPromise)
    ]
    private var authSession: ASWebAuthenticationSession?
    private var location: CLLocationManager?
    private var locationCalls: [String: CAPPluginCall] = [:]

    private func query(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "app.kite.matrix",
            kSecAttrAccount as String: key
        ]
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Missing key") }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        switch SecItemCopyMatching(q as CFDictionary, &item) {
        case errSecSuccess:
            guard let data = item as? Data, let value = String(data: data, encoding: .utf8) else { return call.reject("Unreadable keychain item") }
            call.resolve(["value": value])
        case errSecItemNotFound:
            call.resolve(["value": NSNull()])
        case let status:
            call.reject("Keychain error \(status)")
        }
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let data = call.getString("value")?.data(using: .utf8) else { return call.reject("Missing key or value") }
        // Readable after the first unlock so a notification can wake the app. Never leaves this device in a backup.
        let values: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(query(key) as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query(key).merging(values) { $1 } as CFDictionary, nil)
        }
        status == errSecSuccess ? call.resolve() : call.reject("Keychain error \(status)")
    }

    @objc func secureRemove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Missing key") }
        let status = SecItemDelete(query(key) as CFDictionary)
        status == errSecSuccess || status == errSecItemNotFound ? call.resolve() : call.reject("Keychain error \(status)")
    }

    @objc func secureRemoveAll(_ call: CAPPluginCall) {
        guard let prefix = call.getString("prefix"), !prefix.isEmpty else { return call.reject("Missing prefix") }
        let all: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "app.kite.matrix",
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var found: CFTypeRef?
        let status = SecItemCopyMatching(all as CFDictionary, &found)
        guard status == errSecSuccess || status == errSecItemNotFound else { return call.reject("Keychain error \(status)") }
        var failed: OSStatus = errSecSuccess
        for case let key as String in (found as? [[String: Any]] ?? []).map({ $0[kSecAttrAccount as String] as Any }) where key.hasPrefix(prefix) {
            let status = SecItemDelete(query(key) as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound { failed = status }
        }
        failed == errSecSuccess ? call.resolve() : call.reject("Keychain error \(failed)")
    }

    /// Copies of what was picked, sent or shared. In the caches only loose files are Kite's, the folders belong to WebKit.
    @objc func forgetFiles(_ call: CAPPluginCall) {
        let files = FileManager.default
        Shared.forget()
        for url in (try? files.contentsOfDirectory(at: files.temporaryDirectory, includingPropertiesForKeys: nil)) ?? [] { try? files.removeItem(at: url) }
        if let caches = files.urls(for: .cachesDirectory, in: .userDomainMask).first {
            for url in (try? files.contentsOfDirectory(at: caches, includingPropertiesForKeys: [.isRegularFileKey])) ?? []
            where (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true { try? files.removeItem(at: url) }
        }
        DispatchQueue.main.async {
            let copies: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]
            WKWebsiteDataStore.default().removeData(ofTypes: copies, modifiedSince: .distantPast) { call.resolve() }
        }
    }

    /// Counts on while the phone sleeps, and starts again when it does. Changing the date in Settings doesn't touch it.
    @objc func clock(_ call: CAPPluginCall) {
        call.resolve(["ms": Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1_000_000])
    }

    @objc func display(_ call: CAPPluginCall) {
        #if APP_STORE
        DispatchQueue.main.async {
            call.resolve(["between": UIScreen.main.maximumFramesPerSecond > 60 && !ProcessInfo.processInfo.isLowPowerModeEnabled])
        }
        #else
        // Here the page itself draws at the full rate.
        call.resolve(["between": false])
        #endif
    }

    @objc func biometryAvailable(_ call: CAPPluginCall) {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return call.resolve(["type": "none"]) }
        call.resolve(["type": context.biometryType == .faceID ? "face" : context.biometryType == .touchID ? "touch" : "none"])
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        LAContext().evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: call.getString("reason") ?? "Unlock") { ok, _ in
            call.resolve(["ok": ok])
        }
    }

    // Kept ready, so a tap is felt at once.
    private lazy var selection = UISelectionFeedbackGenerator()
    private lazy var notice = UINotificationFeedbackGenerator()
    private var sounds: [String: SystemSoundID] = [:]
    private lazy var impacts: [String: UIImpactFeedbackGenerator] = [
        "light": UIImpactFeedbackGenerator(style: .light), "medium": UIImpactFeedbackGenerator(style: .medium), "heavy": UIImpactFeedbackGenerator(style: .heavy)
    ]
    @objc func haptic(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? "light"
        DispatchQueue.main.async {
            switch kind {
            case "selection": self.selection.selectionChanged(); self.selection.prepare()
            case "success": self.notice.notificationOccurred(.success)
            case "error": self.notice.notificationOccurred(.error)
            default: self.impacts[kind]?.impactOccurred(); self.impacts[kind]?.prepare()
            }
        }
    }

    /* The language model on the graphics chip. The work is in native/model, which the Mac app uses too. */

    private static let modelQueue = DispatchQueue(label: "app.kite.model", qos: .userInitiated)
    /// Takes over a string from there and frees it.
    private static func take(_ text: UnsafeMutablePointer<CChar>?) -> String? {
        guard let text else { return nil }
        defer { kite_model_free(text) }
        return String(cString: text)
    }

    @objc func modelState(_ call: CAPPluginCall) {
        var progress = 0.0
        let status = kite_model_state(&progress)
        let name = status == KITE_MODEL_READY ? "ready" : status == KITE_MODEL_DOWNLOADING ? "downloading" : "absent"
        call.resolve(["status": name, "progress": progress, "bytes": kite_model_bytes(), "error": Self.take(kite_model_download_error()) as Any? ?? NSNull()])
    }

    @objc func modelDownload(_ call: CAPPluginCall) {
        kite_model_download()
        call.resolve()
    }

    @objc func modelCancel(_ call: CAPPluginCall) {
        kite_model_cancel()
        call.resolve()
    }

    @objc func modelRemove(_ call: CAPPluginCall) {
        kite_model_remove() ? call.resolve() : call.reject("The model couldn't be removed")
    }

    @objc func modelRun(_ call: CAPPluginCall) {
        guard let prompts = call.getArray("prompts", String.self), let grammar = call.getString("grammar") else { return call.reject("Missing prompts") }
        let limit = Int32(call.getInt("maxTokens") ?? 24)
        Self.modelQueue.async {
            let copies = prompts.map { strdup($0) }
            defer { copies.forEach { free($0) } }
            var texts = [UnsafeMutablePointer<CChar>?](repeating: nil, count: prompts.count)
            var error: UnsafeMutablePointer<CChar>?
            let ok = kite_model_run(copies.map { UnsafePointer($0) }, Int32(prompts.count), grammar, limit, &texts, &error)
            let answers = texts.map { Self.take($0) ?? "" }
            ok ? call.resolve(["texts": answers]) : call.reject(Self.take(error) ?? "The model stopped")
        }
    }

    @objc func languages(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let keyboards = UITextInputMode.activeInputModes.compactMap(\.primaryLanguage).filter { $0 != "emoji" && $0 != "dictation" }
            var seen = Set<String>()
            call.resolve(["languages": (keyboards + Locale.preferredLanguages).filter { seen.insert($0).inserted }])
        }
    }

    @objc func confirm(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let alert = UIAlertController(title: call.getString("title"), message: call.getString("text"), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in call.resolve(["ok": false]) })
            let ok = UIAlertAction(title: call.getString("confirm"), style: call.getBool("danger") == true ? .destructive : .default) { _ in call.resolve(["ok": true]) }
            alert.addAction(ok)
            alert.preferredAction = ok
            self.present(alert, call)
        }
    }

    @objc func prompt(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let alert = UIAlertController(title: call.getString("title"), message: call.getString("text"), preferredStyle: .alert)
            let ok = UIAlertAction(title: call.getString("confirm"), style: .default) { [weak alert] _ in call.resolve(["value": alert?.textFields?.first?.text ?? ""]) }
            let needsText = call.getBool("allowEmpty") != true
            alert.addTextField { field in
                field.placeholder = call.getString("label")
                field.text = call.getString("initial")
                field.isSecureTextEntry = call.getBool("secure") == true
                field.clearButtonMode = .whileEditing
                guard needsText else { return }
                let check = { [weak field, weak ok] in ok?.isEnabled = !(field?.text ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
                check()
                field.addAction(UIAction { _ in check() }, for: .editingChanged)
            }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in call.resolve([:]) })
            alert.addAction(ok)
            alert.preferredAction = ok
            self.present(alert, call)
        }
    }

    private func present(_ alert: UIAlertController, _ call: CAPPluginCall) {
        guard let top = topScreen() else { return call.reject("Nothing to show this on") }
        top.present(alert, animated: true)
    }

    private func topScreen() -> UIViewController? {
        var top = bridge?.viewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    @MainActor private static let picker = FilePicker()

    @objc func pickFiles(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let top = self.topScreen() else { return call.reject("Nothing to show this on") }
            self.bridge?.viewController?.view.endEditing(true)
            Self.picker.open(call.getString("source") ?? "files", multiple: call.getBool("multiple") ?? false, video: call.getBool("video") ?? false, over: top, chosen: { [weak self] in
                self?.notifyListeners("filesChosen", data: [:])
            }, done: { result in
                switch result {
                case .success(let files): call.resolve(["files": files])
                case .failure(let problem): call.reject(problem.rawValue)
                }
            })
        }
    }

    private var photos: PhotoLibrary? { (bridge?.viewController as? KiteViewController)?.photos }

    /// The page may only show the camera's picture where iOS wouldn't ask first.
    @objc func cameraAccess(_ call: CAPPluginCall) {
        call.resolve(["allowed": AVCaptureDevice.authorizationStatus(for: .video) == .authorized])
    }

    @objc func photoAccess(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let photos else { return call.resolve(["access": "none"]) }
            photos.changed = { [weak self] in self?.notifyListeners("photosChanged", data: [:]) }
            call.resolve(["access": call.getBool("ask") == true ? await photos.ask() : PhotoLibrary.access, "base": "\(PhotoLibrary.scheme)://library/"])
        }
    }

    @objc func photoPage(_ call: CAPPluginCall) {
        Task { @MainActor in
            call.resolve(await photos?.page(album: call.getString("album") ?? "", from: call.getInt("from") ?? 0, count: call.getInt("count") ?? 100) ?? [:])
        }
    }

    @objc func photoAlbums(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(["albums": await photos?.albums() ?? []]) }
    }

    @objc func photoExport(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                guard let photos, let id = call.getString("id") else { throw PhotoLibrary.Problem.gone }
                call.resolve(try await photos.export(id, original: call.getBool("original") ?? false))
            } catch {
                call.reject((error as? PhotoLibrary.Problem ?? .unreadable).rawValue)
            }
        }
    }

    @objc func photoChooseMore(_ call: CAPPluginCall) {
        Task { @MainActor in if let top = topScreen() { photos?.chooseMore(over: top) } }
    }

    @objc func systemSettings(_ call: CAPPluginCall) {
        Task { @MainActor in _ = await UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
    }

    /// System sounds play along with music from other apps, and the silent switch mutes them.
    @objc func sound(_ call: CAPPluginCall) {
        guard let name = call.getString("name") else { return }
        DispatchQueue.main.async {
            if self.sounds[name] == nil, let url = Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "public/sounds") {
                var id: SystemSoundID = 0
                if AudioServicesCreateSystemSoundID(url as CFURL, &id) == kAudioServicesNoError { self.sounds[name] = id }
            }
            if let id = self.sounds[name] { AudioServicesPlaySystemSound(id) }
        }
    }

    @objc func freeze(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            (self.bridge?.viewController as? KiteViewController)?.freeze()
            call.resolve()
        }
    }

    @objc func ready(_ call: CAPPluginCall) {
        DispatchQueue.main.async { (self.bridge?.viewController as? KiteViewController)?.uncover() }
    }

    /// Removes delivered notifications about these chats. Pushes carry the chat in `room_id`, the app's own as their thread.
    @objc func clearNotifications(_ call: CAPPluginCall) {
        let read = Set(call.getArray("roomIds", String.self) ?? [])
        let center = UNUserNotificationCenter.current()
        if call.getBool("all") == true {
            center.removeAllDeliveredNotifications()
            center.removeAllPendingNotificationRequests()
            return call.resolve()
        }
        center.getDeliveredNotifications { delivered in
            let ids = delivered.map(\.request).filter { r in
                read.contains((r.content.userInfo["room_id"] as? String) ?? r.content.threadIdentifier)
            }.map(\.identifier)
            center.removeDeliveredNotifications(withIdentifiers: ids)
            call.resolve()
        }
    }

    @objc func fieldHeight(_ call: CAPPluginCall) {
        let height = call.getDouble("height") ?? 0
        DispatchQueue.main.async { (self.bridge?.viewController as? KiteViewController)?.keyboard?.setFieldHeight(height) }
        call.resolve()
    }
    @objc func appearance(_ call: CAPPluginCall) {
        UserDefaults.standard.set(["mode": call.getString("mode") ?? "system", "dark": call.getString("darkBackground") ?? "#000000"], forKey: KiteViewController.look)
        DispatchQueue.main.async { (self.bridge?.viewController as? KiteViewController)?.applyLook() }
    }

    @objc func webAuth(_ call: CAPPluginCall) {
        guard let url = call.getString("url").flatMap(URL.init(string:)), url.scheme == "https" || url.host == "localhost",
              let scheme = call.getString("scheme") else { return call.reject("Invalid sign-in address") }
        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callback, error in
                self?.authSession = nil
                if let callback {
                    call.resolve(["url": callback.absoluteString])
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    call.reject("Sign-in was cancelled", "CANCELLED")
                } else {
                    call.reject(error?.localizedDescription ?? "Sign-in failed")
                }
            }
            session.presentationContextProvider = self
            self.authSession = session
            if !session.start() { call.reject("Couldn't open the sign-in page") }
        }
    }

    // MARK: From outside

    @objc func answers(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["answers": Answers.shared.all]) }
    }

    @objc func answered(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("Missing id") }
        DispatchQueue.main.async {
            Answers.shared.remove(id)
            call.resolve()
        }
    }

    @objc func takeShared(_ call: CAPPluginCall) { call.resolve(Shared.take()) }

    // MARK: Calls

    private lazy var calls = CallCentre { [weak self] id, action in
        self?.notifyListeners("callAction", data: ["id": id, "action": action], retainUntilConsumed: true)
    }

    @objc func callStart(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let name = call.getString("name") else { return call.reject("Missing call") }
        DispatchQueue.main.async {
            self.calls.start(id: id, name: name, video: call.getBool("video", false), incoming: call.getBool("incoming", false)) { call.resolve(["shown": $0]) }
        }
    }

    @objc func callUpdate(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("Missing call") }
        DispatchQueue.main.async {
            self.calls.update(id: id, answered: call.getBool("answered"), connected: call.getBool("connected"), muted: call.getBool("muted"), video: call.getBool("video"))
            call.resolve()
        }
    }

    @objc func callEnd(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("Missing call") }
        DispatchQueue.main.async {
            self.calls.end(id: id, reason: call.getString("reason", "failed"))
            call.resolve()
        }
    }

    /// Takes back what the notification extension told iOS about who called.
    @objc func callsForget(_ call: CAPPluginCall) {
        INInteraction.deleteAll { _ in call.resolve() }
    }

    // MARK: Location

    // Location goes through here because a web view adds its own prompt on top of the system's.

    @objc func watchLocation(_ call: CAPPluginCall) {
        call.keepAlive = true
        DispatchQueue.main.async {
            self.locationCalls[call.callbackId] = call
            if self.location == nil {
                let manager = CLLocationManager()
                manager.desiredAccuracy = kCLLocationAccuracyBest
                self.location = manager
                manager.delegate = self // Reports the current permission straight away.
            } else if let manager = self.location {
                self.locationManagerDidChangeAuthorization(manager)
            }
        }
    }

    @objc func clearLocation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // Without an id: a new page has loaded, and nobody is left to hear about the old ones.
            for id in call.getString("id").map({ [$0] }) ?? Array(self.locationCalls.keys) {
                if let watch = self.locationCalls.removeValue(forKey: id) { self.bridge?.releaseCall(watch) }
            }
            if self.locationCalls.isEmpty {
                self.location?.stopUpdatingLocation()
                self.location = nil
            }
            call.resolve()
        }
    }

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .denied, .restricted: failLocation("DENIED")
        default: manager.startUpdatingLocation()
        }
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let l = locations.last, l.horizontalAccuracy >= 0 else { return }
        for call in locationCalls.values {
            call.resolve(["lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "accuracy": l.horizontalAccuracy])
        }
    }

    public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // "Unknown" means still looking.
        if (error as? CLError)?.code == .locationUnknown { return }
        failLocation((error as? CLError)?.code == .denied ? "DENIED" : "FAILED")
    }

    private func failLocation(_ code: String) {
        locationCalls.values.forEach { $0.reject("Location unavailable", code) }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}

/// Registers the app's own plugin, which isn't an npm package Capacitor can discover.
class KiteViewController: CAPBridgeViewController {
    static let look = "kite.look"
    private var cover: UIView?
    private var background: Background?
    private(set) var keyboard: KeyboardFollower?
    let photos = PhotoLibrary()

    /// Loaded before there is a window, because iOS started Kite to send a reply. The window gets the same one: two pages
    /// would write into the same database.
    private static var early: KiteViewController?
    static func openEarly() {
        guard early == nil else { return }
        let screen = KiteViewController()
        early = screen
        screen.loadViewIfNeeded()
    }
    static func takeEarly() -> KiteViewController? {
        defer { early = nil }
        return early
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let configuration = super.webViewConfiguration(for: instanceConfiguration)
        configuration.setURLSchemeHandler(photos, forURLScheme: PhotoLibrary.scheme)
        #if !APP_STORE
        Self.drawAtFullRate(configuration.preferences)
        #endif
        return configuration
    }

    /// WebKit draws a page about 60 times a second, even on a screen that can show 120. It has a switch for this, the one in
    /// Safari's list of feature flags, but no public API. Where the switch is missing, everything stays as it was.
    /// Apple doesn't take apps that use such things, so builds for TestFlight and the App Store leave it out.
    #if !APP_STORE
    private static func drawAtFullRate(_ preferences: WKPreferences) {
        let list = NSSelectorFromString("_features")
        let set = NSSelectorFromString("_setEnabled:forFeature:")
        guard WKPreferences.responds(to: list), preferences.responds(to: set),
              let features = WKPreferences.perform(list)?.takeUnretainedValue() as? [NSObject],
              let limit = features.first(where: { $0.responds(to: NSSelectorFromString("key")) && $0.value(forKey: "key") as? String == "PreferPageRenderingUpdatesNear60FPSEnabled" })
        else { return }
        typealias Set = @convention(c) (NSObject, Selector, Bool, NSObject) -> Void
        unsafeBitCast(preferences.method(for: set), to: Set.self)(preferences, set, false, limit)
    }
    #endif

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(KitePlugin())
        webView?.allowsBackForwardNavigationGestures = false
        webView?.scrollView.bounces = false
        background = webView.map(Background.init)
        if let router = bridge?.notificationRouter { Answers.shared.attach(router) }
        keyboard = webView.map(KeyboardFollower.init)
        keyboard?.moved = { [weak self] by in self?.bridge?.triggerWindowJSEvent(eventName: "keyboardPull", data: "{ 'by': \(by) }") }
        // A web view is white until its page draws. Show the chosen theme's colour instead.
        webView?.isOpaque = false
        applyLook()
        let cover = UIView(frame: view.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.backgroundColor = view.backgroundColor
        view.addSubview(cover)
        self.cover = cover
        // Never keep someone out because the page is slow.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.uncover() }
    }

    /// The look the page asked for last, so the next launch starts in it.
    func applyLook() {
        let look = UserDefaults.standard.dictionary(forKey: Self.look) as? [String: String]
        let dark = look?["dark"].flatMap(UIColor.init(hex:)) ?? UIColor(red: 0.09, green: 0.13, blue: 0.17, alpha: 1)
        let colour = UIColor { $0.userInterfaceStyle == .dark ? dark : .white }
        view.backgroundColor = colour
        webView?.backgroundColor = colour
        webView?.scrollView.backgroundColor = colour
        // Left alone when following the system, or the page would never hear of a change.
        let style: UIUserInterfaceStyle = look?["mode"] == "dark" ? .dark : look?["mode"] == "light" ? .light : .unspecified
        overrideUserInterfaceStyle = style
        view.window?.overrideUserInterfaceStyle = style
    }

    /// The page starts again behind a picture of itself.
    func freeze() {
        guard cover == nil, let picture = view.snapshotView(afterScreenUpdates: false) else { return }
        view.addSubview(picture)
        cover = picture
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self, weak picture] in
            if let picture, self?.cover === picture { self?.uncover() }
        }
    }

    func uncover() {
        guard let cover else { return }
        self.cover = nil
        UIView.animate(withDuration: 0.18, animations: { cover.alpha = 0 }, completion: { _ in cover.removeFromSuperview() })
    }
}

private extension UIColor {
    convenience init?(hex: String) {
        guard hex.hasPrefix("#"), hex.count == 7, let n = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: CGFloat(n >> 16 & 255) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
    }
}
