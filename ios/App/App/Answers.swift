import Capacitor
import UIKit
import UserNotifications

/// "Reply" and "Mark as read" on notifications. The page does the work (src/matrix/answers.ts), and iOS may stop it halfway
/// or start Kite only for this. So each answer is kept in the keychain until the page says that it's done.
@MainActor
final class Answers: NSObject {
    static let shared = Answers()
    private static let key = "kite.answers"
    private static let note = "kite-answer-"
    /// Capacitor's own handler, which gets everything else. With a cold start it comes later than the first notification.
    private weak var router: UNUserNotificationCenterDelegate?
    private var early: [() -> Void] = []

    /// Has to run before the app has finished launching, or iOS drops the answer it was started for.
    func start() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let read = UNNotificationAction(identifier: "read", title: String(localized: "Mark as read"), options: .authenticationRequired, icon: UNNotificationActionIcon(systemImageName: "checkmark.message"))
        let reply = UNTextInputNotificationAction(identifier: "reply", title: String(localized: "Reply"), options: .authenticationRequired, icon: UNNotificationActionIcon(systemImageName: "arrowshape.turn.up.left"),
                                                  textInputButtonTitle: String(localized: "Send"), textInputPlaceholder: String(localized: "Message"))
        center.setNotificationCategories([
            UNNotificationCategory(identifier: "reply", actions: [reply, read], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "read", actions: [read], intentIdentifiers: [], options: [])
        ])
    }

    /// Capacitor makes itself the one who hears about notifications as soon as it loads.
    func attach(_ router: UNUserNotificationCenterDelegate) {
        self.router = router
        UNUserNotificationCenter.current().delegate = self
        let waiting = early
        early = []
        waiting.forEach { $0() }
    }

    // MARK: What is kept

    var all: [[String: Any]] {
        var q = Self.query
        q[kSecReturnData as String] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return [] }
        return (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] ?? []
    }

    func remove(_ id: String) {
        write(all.filter { $0["id"] as? String != id })
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.note + id])
    }

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Bundle.main.bundleIdentifier ?? "app.kite.matrix", kSecAttrAccount as String: key]
    }

    private func write(_ answers: [[String: Any]]) {
        guard !answers.isEmpty, let data = try? JSONSerialization.data(withJSONObject: answers) else { return _ = SecItemDelete(Self.query as CFDictionary) }
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(Self.query as CFDictionary, values as CFDictionary) == errSecItemNotFound {
            SecItemAdd(Self.query.merging(values) { $1 } as CFDictionary, nil)
        }
    }

    // MARK: Carrying out

    /// Pushes say what they're about in their own words, the app's own notifications in Capacitor's.
    private static func about(_ info: [AnyHashable: Any]) -> [String: String]? {
        if let room = info["room_id"] as? String {
            return ["roomId": room].merging(["eventId": info["event_id"], "threadId": info["thread_id"]].compactMapValues { $0 as? String }) { $1 }
        }
        let own = (info["cap_extra"] as? [String: Any])?.compactMapValues { $0 as? String }
        return own?["roomId"] == nil ? nil : own
    }

    private func take(_ response: UNNotificationResponse, then finished: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        guard let about = Self.about(info) else { return finished() }
        let id = UUID().uuidString
        var answer: [String: Any] = ["id": id, "kind": response.actionIdentifier, "at": (Date().timeIntervalSince1970 * 1000).rounded(), "about": about]
        answer["account"] = info["kite_account"] as? String
        answer["text"] = (response as? UNTextInputNotificationResponse)?.userText
        write(all + [answer])

        let app = UIApplication.shared
        var time = UIBackgroundTaskIdentifier.invalid
        var over = false
        let finish = { [weak self] in
            if over { return }
            over = true
            if response.actionIdentifier == "reply", self?.isWaiting(id) == true { self?.sayItWaits(id, about) }
            finished()
            app.endBackgroundTask(time)
        }
        time = app.beginBackgroundTask(withName: "Answer") { finish() }
        // iOS allows about 30 seconds. The page may also never answer.
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { finish() }
        Task {
            // Without a page, iOS started Kite only for this.
            if !Background.hasPage { KiteViewController.openEarly() }
            while !over, isWaiting(id) {
                await withCheckedContinuation { done in Background.answer { done.resume() } }
                if isWaiting(id) { try? await Task.sleep(for: .milliseconds(300)) }
            }
            finish()
        }
    }

    private func isWaiting(_ id: String) -> Bool { all.contains { $0["id"] as? String == id } }

    private func sayItWaits(_ id: String, _ about: [String: String]) {
        let content = UNMutableNotificationContent()
        content.title = "Kite"
        content.body = String(localized: "Your reply hasn't been sent yet. Open Kite to send it.")
        content.threadIdentifier = about["roomId"] ?? ""
        content.userInfo = ["cap_extra": about]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.note + id, content: content, trigger: nil))
    }
}

extension Answers: UNUserNotificationCenterDelegate {
    // iOS calls both on the main thread.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        onMain {
            guard let show = Answers.shared.router?.userNotificationCenter(_:willPresent:withCompletionHandler:) else { return done([]) }
            show(center, notification, done)
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        onMain {
            let me = Answers.shared
            if ["reply", "read"].contains(response.actionIdentifier) { return me.take(response, then: done) }
            if let open = me.router?.userNotificationCenter(_:didReceive:withCompletionHandler:) { return open(center, response, done) }
            me.early.append { me.router?.userNotificationCenter?(center, didReceive: response, withCompletionHandler: {}) }
            done()
        }
    }

    private nonisolated func onMain(_ work: @escaping @MainActor () -> Void) {
        if Thread.isMainThread { MainActor.assumeIsolated(work) } else { DispatchQueue.main.async(execute: work) }
    }
}
