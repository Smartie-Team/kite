import Foundation

/// A call that rings for this person right now. The rules match `ringsUntil` in src/matrix/ring.ts.
struct IncomingCall: Equatable {
    /// The name Kite gives the same call on the iPhone's call screen.
    let id: String
    let video: Bool

    static func of(type: String, content: [String: Any], event: String, room: String, sender: String, me: String, sent: Double, now: Double) -> IncomingCall? {
        guard sender != me, let lifetime = (content["lifetime"] as? NSNumber)?.doubleValue else { return nil }
        switch type {
        case "m.call.invite":
            if let invited = content["invitee"] as? String, invited != me { return nil }
            guard let id = content["call_id"] as? String, sent + lifetime > now else { return nil }
            let sdp = (content["offer"] as? [String: Any])?["sdp"] as? String
            return IncomingCall(id: id, video: sdp?.contains("m=video") == true)
        case "m.rtc.notification", "org.matrix.msc4075.rtc.notification":
            guard content["notification_type"] as? String == "ring", let from = (content["sender_ts"] as? NSNumber)?.doubleValue else { return nil }
            let mentions = content["m.mentions"] as? [String: Any]
            guard mentions?["room"] as? Bool == true || (mentions?["user_ids"] as? [String])?.contains(me) == true else { return nil }
            // A sender whose clock is far ahead could make a call ring long after it ended.
            guard (from - sent > 20_000 ? sent : from) + lifetime > now else { return nil }
            return IncomingCall(id: "group:\(room):\(event)", video: (content["m.call.intent"] as? String)?.contains("video") == true)
        default: return nil
        }
    }
}
