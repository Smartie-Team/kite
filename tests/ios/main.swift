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
expect("voice", say(["msgtype": "m.audio", "body": "v.ogg", "org.matrix.msc3245.voice": [:]]), "🎤 Voice message")
expect("file", say(["msgtype": "m.file", "body": "plan.pdf"]), "📎 plan.pdf")
expect("emote", say(["msgtype": "m.emote", "body": "waves"]), "Ida waves")
expect("unknown", say([:], "m.something"), nil)
print(failed == 0 ? "ios: all passed" : "ios: \(failed) failed")
exit(failed == 0 ? 0 : 1)
