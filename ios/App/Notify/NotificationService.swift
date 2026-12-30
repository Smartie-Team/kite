import Intents
import Security
import UserNotifications

/// Runs when a push arrives, also while Kite is closed. The push says only which message it is about. This reads the message
/// from the homeserver, decrypts it here, and puts the words into the notification. Whatever goes wrong, "New message" stays.
final class NotificationService: UNNotificationServiceExtension {
    private var deliver: ((UNNotificationContent) -> Void)?
    private var content: UNNotificationContent?
    private var work: Task<Void, Never>?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return handler(request.content) }
        self.content = content
        deliver = handler
        work = Task {
            let filled = await Self.fill(content)
            await MainActor.run {
                self.content = filled
                self.finish()
            }
        }
    }

    /// iOS calls this shortly before it stops the extension.
    override func serviceExtensionTimeWillExpire() {
        work?.cancel()
        finish()
    }

    private func finish() {
        guard let content else { return }
        deliver?(content)
        deliver = nil
    }

    private static func fill(_ content: UNMutableNotificationContent) async -> UNNotificationContent {
        guard let roomId = content.userInfo["room_id"] as? String else { return content }
        content.threadIdentifier = roomId
        // The gateway only knows English.
        if content.body == "New message" { content.body = String(localized: "New message") }
        let account = content.userInfo["kite_account"] as? String
        // The only unread message is this one, so whatever still shows was read on another device while Kite couldn't run.
        // The server counts for one account. Notifications of others stay.
        if content.userInfo["event_id"] != nil, content.userInfo["unread_count"] as? Int == 1 {
            let center = UNUserNotificationCenter.current()
            let old = await center.deliveredNotifications().filter {
                if $0.request.content.threadIdentifier.hasSuffix("#reminder") { return false }
                let its = $0.request.content.userInfo["kite_account"] as? String
                return account == nil || its == nil || its == account
            }
            center.removeDeliveredNotifications(withIdentifiers: old.map(\.request.identifier))
        }
        guard let kite = Kite.load() else { return content }
        if !kite.sound { content.sound = nil }
        // The icon counts for all accounts. iOS takes its number only from here: the gateway passes on the server's count under
        // a name of its own.
        if content.userInfo["event_id"] != nil, let unread = content.userInfo["unread_count"] as? Int, let whose = account ?? kite.tag {
            content.badge = NSNumber(value: Counts.total(with: unread + (whose == kite.tag ? kite.uncounted : 0), for: whose))
        }
        guard let eventId = content.userInfo["event_id"] as? String else { return content }
        let chat = kite.chats[roomId]
        // Kite leaves things here for the account in use. Another one's server mustn't be asked about this message.
        guard account == nil ? chat != nil : account == kite.tag else { return content }
        if kite.preview, let chat { content.title = chat.name }
        guard let event = await kite.get("rooms", roomId, "event", eventId), var type = event["type"] as? String,
              let sender = event["sender"] as? String, var inner = event["content"] as? [String: Any] else { return content }
        // How messages belong together isn't encrypted. A tap then opens the thread right away.
        if let relation = inner["m.relates_to"] as? [String: Any], relation["rel_type"] as? String == "m.thread",
           let thread = relation["event_id"] as? String { content.userInfo["thread_id"] = thread }
        let group = chat?.direct != true
        let name = !kite.preview ? "" : group ? await kite.name(of: sender, in: roomId) : chat!.name
        if kite.preview, chat == nil { content.title = name }
        if kite.preview, group, chat != nil { content.body = "\(name): \(String(localized: "New message"))" }

        // Everyone in this chat encrypts. Plain words can only come from the server itself.
        if chat?.encrypted == true, type != "m.room.encrypted" { return content }
        if type == "m.room.encrypted" {
            guard let sessionId = inner["session_id"] as? String, let text = inner["ciphertext"] as? String,
                  let key = Kite.key(for: sessionId, in: roomId), let data = Megolm.decrypt(text, key: key),
                  let clear = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  // A message copied over from another chat mustn't pass for one from this chat.
                  clear["room_id"] as? String == roomId,
                  let t = clear["type"] as? String, let c = clear["content"] as? [String: Any] else { return content }
            (type, inner) = (t, c)
        }
        // A call rings with previews off as well, but doesn't say who it is.
        if let call = IncomingCall.of(type: type, content: inner, event: eventId, room: roomId, sender: sender, me: kite.user,
                                      sent: (event["origin_server_ts"] as? NSNumber)?.doubleValue ?? 0, now: Date().timeIntervalSince1970 * 1000) {
            let words = call.video ? String(localized: "Incoming video call") : String(localized: "Incoming call")
            content.body = kite.preview && group && chat != nil ? "\(name): \(words)" : words
            return await ringing(content, call, room: roomId, donate: kite.preview)
        }
        // What can be done on it, see Answers.swift. Reactions and the like aren't messages to answer.
        let words = MessageText.of(type: type, content: inner, sender: name)
        if kite.answers, words != nil, type != "m.reaction", !type.contains("call"), !type.contains("rtc") { content.categoryIdentifier = chat?.readOnly == true ? "read" : "reply" }
        guard kite.preview, let words else { return content }
        let emote = inner["msgtype"] as? String == "m.emote"
        content.body = String((group && chat != nil && !emote ? "\(name): \(words)" : words).prefix(500))
        return content
    }

    /// Rings with the iPhone's ringtone for up to 30 seconds. iOS only does that for a notification that names a caller.
    private static func ringing(_ content: UNMutableNotificationContent, _ call: IncomingCall, room: String, donate: Bool) async -> UNNotificationContent {
        content.userInfo["kite_call"] = call.id
        content.sound = .defaultRingtone
        let caller = INPerson(personHandle: INPersonHandle(value: room, type: .unknown), nameComponents: nil, displayName: content.title, image: nil, contactIdentifier: nil, customIdentifier: room)
        let intent = INStartCallIntent(callRecordFilter: nil, callRecordToCallBack: nil, audioRoute: .unknown, destinationType: .normal, contacts: [caller], callCapability: call.video ? .videoCall : .audioCall)
        if donate {
            let interaction = INInteraction(intent: intent, response: nil)
            interaction.direction = .incoming
            try? await interaction.donate()
        }
        return (try? content.updating(from: intent)) ?? content
    }
}

/// How many messages each account has unread, by its push tag. Kite reads and writes the same numbers (src/matrix/counts.ts).
private enum Counts {
    private static let prefix = "kite.count."
    private static func query(_ name: String?) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.kite.matrix"]
        if let name { q[kSecAttrAccount as String] = name }
        return q
    }

    static func total(with count: Int, for tag: String) -> Int {
        let mine = prefix + tag
        let values: [String: Any] = [kSecValueData as String: Data(String(count).utf8), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(query(mine) as CFDictionary, values as CFDictionary) == errSecItemNotFound {
            SecItemAdd(query(mine).merging(values) { $1 } as CFDictionary, nil)
        }
        var all = query(nil)
        all[kSecReturnAttributes as String] = true
        all[kSecMatchLimit as String] = kSecMatchLimitAll
        var found: CFTypeRef?
        guard SecItemCopyMatching(all as CFDictionary, &found) == errSecSuccess else { return count }
        let names = (found as? [[String: Any]] ?? []).compactMap { $0[kSecAttrAccount as String] as? String }
        return names.filter { $0.hasPrefix(prefix) && $0 != mine }.reduce(count) { $0 + value(of: $1) }
    }

    private static func value(of name: String) -> Int {
        var q = query(name)
        q[kSecReturnData as String] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return 0 }
        return Int(String(decoding: data, as: UTF8.self)) ?? 0
    }
}

/// What Kite left in the keychain for this extension (src/matrix/pushText.ts). Only read here, never changed: renewing the
/// access token behind Kite's back would sign the person out.
private struct Kite {
    let user: String
    let base: URL
    let token: String
    let tag: String?
    let preview: Bool
    let sound: Bool
    let answers: Bool
    let uncounted: Int
    let chats: [String: (name: String, direct: Bool, encrypted: Bool, readOnly: Bool)]

    static func load() -> Kite? {
        guard let info = item("kite.push"), let user = info["userId"] as? String, let base = (info["baseUrl"] as? String).flatMap(URL.init(string:)),
              let token = item("kite.session.\(user)")?["accessToken"] as? String else { return nil }
        let chats = (info["chats"] as? [String: [String: Any]] ?? [:]).compactMapValues { c in
            (c["name"] as? String).map { (name: $0, direct: c["direct"] as? Bool ?? false, encrypted: c["encrypted"] as? Bool ?? false, readOnly: c["readOnly"] as? Bool ?? false) }
        }
        return Kite(user: user, base: base, token: token, tag: info["tag"] as? String, preview: info["preview"] as? Bool ?? false, sound: info["sound"] as? Bool ?? true, answers: info["answers"] as? Bool ?? false, uncounted: info["uncounted"] as? Int ?? 0, chats: chats)
    }

    static func key(for sessionId: String, in roomId: String) -> String? { item("kite.keys.\(roomId)")?[sessionId] as? String }

    private static func item(_ name: String) -> [String: Any]? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.kite.matrix", kSecAttrAccount as String: name,
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    func get(_ path: String...) async -> [String: Any]? {
        let safe = CharacterSet.alphanumerics.intersection(CharacterSet(charactersIn: Unicode.Scalar(0)..<Unicode.Scalar(128))).union(CharacterSet(charactersIn: "-._~"))
        let encoded = path.compactMap { $0.addingPercentEncoding(withAllowedCharacters: safe) }.joined(separator: "/")
        guard let url = URL(string: base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/_matrix/client/v3/" + encoded) else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession(configuration: .ephemeral).data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    func name(of user: String, in roomId: String) async -> String {
        let member = await get("rooms", roomId, "state", "m.room.member", user)
        if let name = member?["displayname"] as? String, !name.isEmpty { return name }
        return String(user.dropFirst().prefix { $0 != ":" })
    }
}
