import CallKit
import UIKit
import UserNotifications

/// Shows Kite's calls on the iPhone's own call screen. The web layer runs the call itself.
/// `onAction` reports what the user does there: answer, end, mute or unmute.
final class CallCentre: NSObject, CXProviderDelegate {
    private let provider: CXProvider
    private let controller = CXCallController()
    private var ids: [String: UUID] = [:]
    private let onAction: (_ id: String, _ action: String) -> Void
    /// Changes Kite asked for itself come back through the delegate and must not be reported as taps.
    private var own: Set<UUID> = []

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

    func start(id: String, name: String, video: Bool, incoming: Bool, done: @escaping (Bool) -> Void) {
        #if targetEnvironment(simulator)
        // Simulators have no system call screen, so iOS hangs up every call reported there.
        return done(false)
        #else
        report(id: id, name: name, video: video, incoming: incoming, done: done)
        #endif
    }

    private func report(id: String, name: String, video: Bool, incoming: Bool, done: @escaping (Bool) -> Void) {
        let uuid = UUID()
        ids[id] = uuid
        let handle = CXHandle(type: .generic, value: name)
        let finish: (Error?) -> Void = { error in
            DispatchQueue.main.async {
                if error != nil { self.ids[id] = nil } else if incoming { self.hush(id, uuid) }
                done(error == nil)
            }
        }
        if incoming {
            let update = CXCallUpdate()
            update.remoteHandle = handle
            update.localizedCallerName = name
            update.hasVideo = video
            update.supportsHolding = false
            update.supportsGrouping = false
            update.supportsUngrouping = false
            update.supportsDTMF = false
            provider.reportNewIncomingCall(with: uuid, update: update, completion: finish)
        } else {
            let action = CXStartCallAction(call: uuid, handle: handle)
            action.isVideo = video
            action.contactIdentifier = name
            controller.request(CXTransaction(action: action), completion: finish)
        }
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

    func update(id: String, answered: Bool?, connected: Bool?, muted: Bool?, video: Bool?) {
        guard let uuid = ids[id] else { return }
        if answered == true { request(CXAnswerCallAction(call: uuid)) }
        if connected == true { provider.reportOutgoingCall(with: uuid, connectedAt: nil) }
        if let video {
            let update = CXCallUpdate()
            update.hasVideo = video
            provider.reportCall(with: uuid, updated: update)
        }
        if let muted { request(CXSetMutedCallAction(call: uuid, muted: muted)) }
    }

    private func request(_ action: CXCallAction) {
        own.insert(action.uuid)
        controller.request(CXTransaction(action: action)) { error in
            if error != nil { DispatchQueue.main.async { self.own.remove(action.uuid) } }
        }
    }

    func end(id: String, reason: String) {
        guard let uuid = ids.removeValue(forKey: id) else { return }
        if reason == "local" {
            controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { error in
                if error != nil { self.provider.reportCall(with: uuid, endedAt: nil, reason: .failed) }
            }
            return
        }
        let reasons: [String: CXCallEndedReason] = ["remote": .remoteEnded, "unanswered": .unanswered, "elsewhere": .answeredElsewhere]
        provider.reportCall(with: uuid, endedAt: nil, reason: reasons[reason] ?? .failed)
    }

    private func id(of uuid: UUID) -> String? { ids.first { $0.value == uuid }?.key }

    // MARK: CXProviderDelegate

    func providerDidReset(_ provider: CXProvider) {
        let open = ids.keys
        ids = [:]
        open.forEach { onAction($0, "end") }
    }
    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        action.fulfill()
        provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
    }
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        if own.remove(action.uuid) == nil, let id = id(of: action.callUUID) { onAction(id, "answer") }
        action.fulfill()
    }
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        if let id = id(of: action.callUUID) {
            ids[id] = nil
            onAction(id, "end")
        }
        action.fulfill()
    }
    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        if own.remove(action.uuid) == nil, let id = id(of: action.callUUID) { onAction(id, action.isMuted ? "mute" : "unmute") }
        action.fulfill()
    }
}
