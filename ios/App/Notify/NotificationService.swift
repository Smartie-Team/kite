import Security
import UserNotifications

/// Runs when a push arrives, also while Kite is closed. The push says only which message it is about. This reads the message
/// from the homeserver, decrypts it here, and puts the words into the notification. Whatever goes wrong, "New message" stays.
final class NotificationService: UNNotificationServiceExtension {
    private var deliver: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?
    private var work: Task<Void, Never>?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return handler(request.content) }
        self.content = content
        deliver = handler
        work = Task {
            await Self.fill(content)
            await MainActor.run { self.finish() }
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

    private static func fill(_ content: UNMutableNotificationContent) async {
        guard let roomId = content.userInfo["room_id"] as? String else { return }
        content.threadIdentifier = roomId
        let account = content.userInfo["kite_account"] as? String
        // The only unread message is this one, so whatever still shows was read on another device while Kite couldn't run.
        // The server counts for one account. Notifications of others stay.
        if content.userInfo["event_id"] != nil, content.userInfo["unread_count"] as? Int == 1 {
            let center = UNUserNotificationCenter.current()
            let old = await center.deliveredNotifications().filter {
                let its = $0.request.content.userInfo["kite_account"] as? String
                return account == nil || its == nil || its == account
            }
            center.removeDeliveredNotifications(withIdentifiers: old.map(\.request.identifier))
        }
        guard let kite = Kite.load() else { return }
        if !kite.sound { content.sound = nil }
        guard kite.preview, let eventId = content.userInfo["event_id"] as? String else { return }
        let chat = kite.chats[roomId]
        // Kite leaves things here for the account in use. Another one's server mustn't be asked about this message.
        guard account == nil ? chat != nil : account == kite.tag else { return }
        if let chat { content.title = chat.name }
        guard let event = await kite.get("rooms", roomId, "event", eventId), var type = event["type"] as? String,
              let sender = event["sender"] as? String, var inner = event["content"] as? [String: Any] else { return }
        // How messages belong together isn't encrypted. A tap then opens the thread right away.
        if let relation = inner["m.relates_to"] as? [String: Any], relation["rel_type"] as? String == "m.thread",
           let thread = relation["event_id"] as? String { content.userInfo["thread_id"] = thread }
        let name = chat?.direct == true ? chat!.name : await kite.name(of: sender, in: roomId)
        let group = chat?.direct != true
        if chat == nil { content.title = name }
        if group && chat != nil { content.body = "\(name): New message" }

        // Everyone in this chat encrypts. Plain words can only come from the server itself.
        if chat?.encrypted == true, type != "m.room.encrypted" { return }
        if type == "m.room.encrypted" {
            guard let sessionId = inner["session_id"] as? String, let text = inner["ciphertext"] as? String,
                  let key = Kite.key(for: sessionId, in: roomId), let data = Megolm.decrypt(text, key: key),
                  let clear = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  // A message copied over from another chat mustn't pass for one from this chat.
                  clear["room_id"] as? String == roomId,
                  let t = clear["type"] as? String, let c = clear["content"] as? [String: Any] else { return }
            (type, inner) = (t, c)
        }
        guard let words = MessageText.of(type: type, content: inner, sender: name) else { return }
        let emote = inner["msgtype"] as? String == "m.emote"
        content.body = String((group && chat != nil && !emote ? "\(name): \(words)" : words).prefix(500))
    }
}

/// What Kite left in the keychain for this extension (src/matrix/pushText.ts). Only read here, never changed: renewing the
/// access token behind Kite's back would sign the person out.
private struct Kite {
    let base: URL
    let token: String
    let tag: String?
    let preview: Bool
    let sound: Bool
    let chats: [String: (name: String, direct: Bool, encrypted: Bool)]

    static func load() -> Kite? {
        guard let info = item("kite.push"), let user = info["userId"] as? String, let base = (info["baseUrl"] as? String).flatMap(URL.init(string:)),
              let token = item("kite.session.\(user)")?["accessToken"] as? String else { return nil }
        let chats = (info["chats"] as? [String: [String: Any]] ?? [:]).compactMapValues { c in
            (c["name"] as? String).map { (name: $0, direct: c["direct"] as? Bool ?? false, encrypted: c["encrypted"] as? Bool ?? false) }
        }
        return Kite(base: base, token: token, tag: info["tag"] as? String, preview: info["preview"] as? Bool ?? false, sound: info["sound"] as? Bool ?? true, chats: chats)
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
