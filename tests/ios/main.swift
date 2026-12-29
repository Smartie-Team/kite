import Foundation

var failed = 0
func expect(_ name: String, _ got: String?, _ want: String?) {
    if got != want { failed += 1; print("✗ \(name): got \(got ?? "nil"), wanted \(want ?? "nil")") }
}
func say(_ content: [String: Any], _ type: String = "m.room.message") -> String? { MessageText.of(type: type, content: content, sender: "Ida") }

let v = try! JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [String: Any]
let key = v["key"] as! String
for m in v["messages"] as! [[String: String]] {
    let clear = Megolm.decrypt(m["ciphertext"]!, key: key).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    expect("decrypts", (clear?["content"] as? [String: Any])?["body"] as? String, m["body"])
    expect("keeps the room", clear?["room_id"] as? String, "!kitchen:example.org")
    var bytes = Megolm.data(base64: m["ciphertext"]!)!
    bytes[20] ^= 1
    expect("refuses a changed message", Megolm.decrypt(bytes.base64EncodedString(), key: key).map { _ in "read" }, nil)
}
expect("refuses junk", Megolm.decrypt("AwgA", key: key).map { _ in "read" }, nil)

let html = "org.matrix.custom.html"
expect("text", say(["msgtype": "m.text", "body": "Hi"]), "Hi")
expect("formatting", say(["msgtype": "m.text", "body": "**No.** a", "format": html, "formatted_body": "<p><strong>No.</strong> 1 &lt; 2 &amp;&#39;</p><ul><li>one</li><li>two</li></ul>"]), "No. 1 < 2 &'\n• one\n• two")
expect("spoiler", say(["msgtype": "m.text", "body": "it was me", "format": html, "formatted_body": "it was <span data-mx-spoiler><b>me</b></span>"]), "it was ▒▒")
expect("plain spoiler", say(["msgtype": "m.text", "body": "it was ||me||"]), "it was ▒▒")
expect("old reply", say(["msgtype": "m.text", "body": "> <@a:b> soup?\n\nYes"]), "Yes")
expect("photo", say(["msgtype": "m.image", "body": "IMG_1.jpg"]), "🖼 Photo")
expect("caption", say(["msgtype": "m.image", "body": "Look", "filename": "IMG_1.jpg"]), "🖼 Look")
expect("mention without the sign", say(["msgtype": "m.text", "body": "x", "format": html, "formatted_body": "<a href=\"https://matrix.to/#/%40ola%3Ax\">Ola</a> look"]), "@Ola look")
expect("mention with the sign", say(["msgtype": "m.text", "body": "x", "format": html, "formatted_body": "<a href=\"https://matrix.to/#/@ola:x\">@Ola</a> look"]), "@Ola look")
expect("a link to a chat", say(["msgtype": "m.text", "body": "x", "format": html, "formatted_body": "<a href=\"https://matrix.to/#/!a:x\">Garden</a>"]), "Garden")
expect("photos", say(["msgtype": "dm.filament.gallery", "body": "", "itemtypes": [["itemtype": "m.image"], ["itemtype": "m.image"]]]), "🖼 2 photos")
expect("photos with a caption", say(["msgtype": "m.gallery", "body": "Lake", "itemtypes": [["itemtype": "m.image"], ["itemtype": "m.video"]]]), "🖼 Lake")
expect("photos and videos", say(["msgtype": "m.gallery", "itemtypes": [["itemtype": "m.image"], ["itemtype": "m.video"]]]), "🖼 2 photos and videos")
expect("no photos", say(["msgtype": "m.gallery", "itemtypes": "x"]), "🖼 Album")
expect("voice", say(["msgtype": "m.audio", "body": "v.ogg", "org.matrix.msc3245.voice": [:]]), "🎤 Voice message")
expect("file", say(["msgtype": "m.file", "body": "plan.pdf"]), "📎 plan.pdf")
expect("emote", say(["msgtype": "m.emote", "body": "waves"]), "Ida waves")
expect("unknown", say([:], "m.something"), nil)
let start = 1_000_000.0
func rings(_ change: [String: Any] = [:], type: String = "m.rtc.notification", from: String = "@ann:x", after: Double = 1000, sent: Double = start) -> String? {
    let ring: [String: Any] = ["notification_type": "ring", "m.mentions": ["user_ids": [String](), "room": true], "sender_ts": start, "lifetime": 90_000]
    let invite: [String: Any] = ["call_id": "c1", "lifetime": 60_000, "offer": ["sdp": "v=0 m=audio"]]
    let content = (type == "m.call.invite" ? invite : ring).merging(change) { $1 }
    return IncomingCall.of(type: type, content: content, event: "$1", room: "!r", sender: from, me: "@me:x", sent: sent, now: start + after).map { "\($0.id) \($0.video ? "video" : "voice")" }
}
expect("rings", rings(), "group:!r:$1 voice")
expect("rings as Element sends it", rings(["m.call.intent": "video"], type: "org.matrix.msc4075.rtc.notification"), "group:!r:$1 video")
expect("rings for me", rings(["m.mentions": ["user_ids": ["@me:x"]]]), "group:!r:$1 voice")
expect("for someone else", rings(["m.mentions": ["user_ids": ["@bob:x"]]]), nil)
expect("my own call", rings(from: "@me:x"), nil)
expect("a group call only tells", rings(["notification_type": "notification"]), nil)
expect("a call that is over", rings(after: 90_001), nil)
expect("a clock far ahead", rings(["sender_ts": start + 3_600_000], after: 90_001), nil)
expect("no lifetime", rings(["lifetime": "long"]), nil)
expect("device to device", rings(type: "m.call.invite"), "c1 voice")
expect("device to device with video", rings(["offer": ["sdp": "m=audio m=video"]], type: "m.call.invite"), "c1 video")
expect("an old invite", rings(type: "m.call.invite", after: 60_001), nil)
expect("an invite for someone else", rings(["invitee": "@bob:x"], type: "m.call.invite"), nil)
expect("a message", rings(type: "m.room.message"), nil)
print(failed == 0 ? "ios: all passed" : "ios: \(failed) failed")
exit(failed == 0 ? 0 : 1)
