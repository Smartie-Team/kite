import BackgroundTasks
import UIKit
import UserNotifications
import Capacitor
import KiteModel

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        Background.register()
        Answers.shared.start()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    /// A push also wakes the app for a moment, so the chat is up to date by the time it's opened.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        // The test from Settings says nothing about whether the homeserver sends pushes.
        if userInfo["room_id"] as? String == "!kite-test" { return completionHandler(.noData) }
        // Without a message, the push says how many are left unread, because something was read on another device. With none
        // left there is nothing to look up. Otherwise the page finds out which chats were read.
        let left = (userInfo["aps"] as? [String: Any])?["badge"] as? Int
        // The push doesn't say whose count it is, so with several accounts the page has to find out.
        if userInfo["event_id"] == nil, left == 0, accounts() == 1 {
            let center = UNUserNotificationCenter.current()
            // Reminders stay. They're about messages that were read long ago.
            center.getDeliveredNotifications { all in
                center.removeDeliveredNotifications(withIdentifiers: all.map(\.request).filter { !$0.content.threadIdentifier.hasSuffix("#reminder") }.map(\.identifier))
            }
        }
        Background.pushed(left: userInfo["event_id"] == nil ? left : nil) { completionHandler(.newData) }
    }

    /// How many accounts are signed in, going by what the page keeps in the keychain (src/matrix/session.ts).
    private func accounts() -> Int {
        let all: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Bundle.main.bundleIdentifier ?? "app.kite.matrix",
            kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var found: CFTypeRef?
        guard SecItemCopyMatching(all as CFDictionary, &found) == errSecSuccess else { return 0 }
        return (found as? [[String: Any]] ?? []).filter { ($0[kSecAttrAccount as String] as? String)?.hasPrefix("kite.session.") == true }.count
    }

    /// The language model has arrived while Kite was closed.
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        kite_model_download_events(completionHandler)
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}
