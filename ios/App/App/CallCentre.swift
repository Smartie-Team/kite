import AVFoundation
import CallKit
import UIKit
import UserNotifications

/// Rings with the iPhone's own call screen. `onAction` reports what the user does there: answer or end.
///
/// The call screen closes as soon as someone answers, and calls made from Kite never show it. While CallKit has a call going, iOS
/// keeps the sound for this process. The call itself runs in WebKit's processes, which then get picture but no sound.
/// Element X rings the same way: https://github.com/element-hq/element-x-ios/issues/3041
final class CallCentre: NSObject, CXProviderDelegate {
    private let provider: CXProvider
    private let controller = CXCallController()
    private var ids: [String: UUID] = [:]
    private let onAction: (_ id: String, _ action: String) -> Void
    /// CallKit has the sound at the moment.
    private var hasSound = false
    private var onSoundFree: (() -> Void)?

    init(onAction: @escaping (String, String) -> Void) {
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.iconTemplateImageData = UIImage(systemName: "paperplane.fill")?.pngData()
        provider = CXProvider(configuration: config)
        self.onAction = onAction
        super.init()
        provider.setDelegate(self, queue: .main)
    }

    func ring(id: String, name: String, video: Bool, done: @escaping (Bool) -> Void) {
        #if targetEnvironment(simulator)
        // Simulators have no system call screen, so iOS hangs up every call reported there.
        return done(false)
        #else
        let uuid = UUID()
        ids[id] = uuid
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        update.hasVideo = video
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        provider.reportNewIncomingCall(with: uuid, update: update) { error in
            DispatchQueue.main.async {
                if error != nil { self.ids[id] = nil } else { self.hush(id, uuid) }
                done(error == nil)
            }
        }
        #endif
    }

    /// iOS rings now, so the notification of the same call (ios/App/Notify) goes quiet. It may still be on its way, and it
    /// stays in the list in case nobody answers.
    private func hush(_ id: String, _ uuid: UUID, looks: Int = 10) {
        guard looks > 0, ids[id] == uuid else { return }
        let center = UNUserNotificationCenter.current()
        let away = UIApplication.shared.applicationState != .active
        center.getDeliveredNotifications { delivered in
            for loud in delivered.map(\.request) where loud.content.userInfo["kite_call"] as? String == id {
                center.removeDeliveredNotifications(withIdentifiers: [loud.identifier])
                guard away else { continue }
                let quiet = UNMutableNotificationContent()
                quiet.title = loud.content.title
                quiet.body = loud.content.body
                quiet.threadIdentifier = loud.content.threadIdentifier
                quiet.interruptionLevel = .passive
                var about = loud.content.userInfo
                about["kite_call"] = nil
                about["cap_extra"] = ["roomId": loud.content.threadIdentifier]
                quiet.userInfo = about
                center.add(UNNotificationRequest(identifier: "call \(id)", content: quiet, trigger: nil))
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.hush(id, uuid, looks: looks - 1) }
    }

    /// `done` comes once CallKit has let go of the sound, so that the call in the page can have it.
    func end(id: String, reason: String, done: @escaping () -> Void) {
        guard let uuid = ids.removeValue(forKey: id) else { return done() }
        defer { whenSoundIsFree(done) }
        if reason == "local" {
            controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { error in
                if error != nil { self.provider.reportCall(with: uuid, endedAt: nil, reason: .failed) }
            }
            return
        }
        let reasons: [String: CXCallEndedReason] = ["remote": .remoteEnded, "unanswered": .unanswered, "elsewhere": .answeredElsewhere, "answered": .answeredElsewhere]
        provider.reportCall(with: uuid, endedAt: nil, reason: reasons[reason] ?? .failed)
    }

    private func id(of uuid: UUID) -> String? { ids.first { $0.value == uuid }?.key }

    // MARK: CXProviderDelegate

    func providerDidReset(_ provider: CXProvider) {
        let open = ids.keys
        ids = [:]
        open.forEach { onAction($0, "end") }
    }
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        action.fulfill()
        guard let id = id(of: action.callUUID) else { return }
        // iOS needs a moment to bring Kite to the front, and only does so while the call is there.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            guard self.ids[id] == action.callUUID else { return } // Over meanwhile.
            self.ids[id] = nil
            provider.reportCall(with: action.callUUID, endedAt: nil, reason: .remoteEnded)
            self.whenSoundIsFree { self.onAction(id, "answer") }
        }
    }
    /// Runs once CallKit has let go of the sound, or after a second if it doesn't say so.
    private func whenSoundIsFree(_ run: @escaping () -> Void) {
        guard hasSound else { return run() }
        let before = onSoundFree
        onSoundFree = { before?(); run() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.soundIsFree() }
    }
    private func soundIsFree() {
        let run = onSoundFree
        onSoundFree = nil
        run?()
    }
    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) { hasSound = true }
    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        hasSound = false
        soundIsFree()
    }
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        if let id = id(of: action.callUUID) {
            ids[id] = nil
            onAction(id, "end")
        }
        action.fulfill()
    }
}
