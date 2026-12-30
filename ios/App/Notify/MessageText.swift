import Foundation

/// What a message says, in a line. Matches `summarize` in src/matrix/events.ts.
enum MessageText {
    static func of(type: String, content original: [String: Any], sender: String) -> String? {
        let content = original["m.new_content"] as? [String: Any] ?? original
        let info = content["info"] as? [String: Any]
        let name = content["filename"] as? String
        // With a file name next to it, the text is a caption. Without one, it is the file name.
        let caption = name != nil && name != content["body"] as? String ? words(content) : nil
        switch type {
        case "m.sticker": return "\(content["body"] as? String ?? "") \(String(localized: "Sticker"))".trimmingCharacters(in: .whitespaces)
        case "m.reaction":
            return ((content["m.relates_to"] as? [String: Any])?["key"] as? String).map { String(localized: "Reacted \($0)") }
        case "m.poll.start", "org.matrix.msc3381.poll.start":
            let poll = content["m.poll"] as? [String: Any] ?? content["org.matrix.msc3381.poll.start"] as? [String: Any]
            return "📊 \(text(of: poll?["question"]) ?? String(localized: "Poll"))"
        case "m.beacon_info", "org.matrix.msc3672.beacon_info": return String(localized: "📍 Live location")
        case "m.call.invite", "m.rtc.notification", "org.matrix.msc4075.rtc.notification", "m.call.notify", "org.matrix.msc4075.call.notify": return String(localized: "📞 Call")
        case "m.room.message": break
        default: return nil
        }
        switch content["msgtype"] as? String {
        case "dm.filament.gallery", "m.gallery": return words(content).map { "🖼 \($0)" } ?? gallery(content)
        case "m.image": return caption.map { "🖼 \($0)" } ?? (info?["mimetype"] as? String == "image/gif" ? "GIF" : String(localized: "🖼 Photo"))
        case "m.video" where content["app.kite.round_video"] as? Bool == true: return String(localized: "🎥 Video message")
        case "m.video": return caption.map { "📹 \($0)" } ?? String(localized: "📹 Video")
        case "m.audio":
            let voice = content["org.matrix.msc3245.voice"] != nil || content["m.voice"] != nil
            return voice ? "🎤 \(caption ?? String(localized: "Voice message"))" : "🎵 \(name ?? content["body"] as? String ?? String(localized: "Audio"))"
        case "m.file": return "📎 \(caption ?? name ?? content["body"] as? String ?? String(localized: "File"))"
        case "m.location": return String(localized: "📍 Location")
        case "m.emote": return words(content).map { "\(sender) \($0)" }
        default: return words(content)
        }
    }

    private static func text(of value: Any?) -> String? {
        guard let value = value as? [String: Any] else { return nil }
        return value["org.matrix.msc1767.text"] as? String ?? value["body"] as? String ?? (value["m.text"] as? [[String: Any]])?.first?["body"] as? String
    }

    /// The same as `galleryName` in src/matrix/gallery.ts.
    private static func gallery(_ content: [String: Any]) -> String {
        let known: Set = ["m.image", "m.video", "m.audio", "m.file"]
        let kinds = ((content["itemtypes"] as? [Any]) ?? []).prefix(100).compactMap { ($0 as? [String: Any])?["itemtype"] as? String }.filter(known.contains)
        let n = kinds.count
        if n == 0 { return String(localized: "🖼 Album") }
        if kinds.allSatisfy({ $0 == "m.image" }) { return n == 1 ? String(localized: "🖼 1 photo") : String(localized: "🖼 \(n) photos") }
        if kinds.allSatisfy({ $0 == "m.video" }) { return n == 1 ? String(localized: "📹 1 video") : String(localized: "📹 \(n) videos") }
        if kinds.allSatisfy({ $0 == "m.image" || $0 == "m.video" }) { return String(localized: "🖼 \(n) photos and videos") }
        return n == 1 ? String(localized: "📎 1 file") : String(localized: "📎 \(n) files")
    }

    private static func words(_ content: [String: Any]) -> String? {
        var text: String
        if content["format"] as? String == "org.matrix.custom.html", let html = content["formatted_body"] as? String {
            text = plain(html)
        } else {
            text = withoutQuote(content["body"] as? String ?? "")
            text = replace(#"\|\|(.+?)\|\|"#, in: text) { cover($0[1]) }
        }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    /// Only for show: nothing here is ever rendered as a page.
    static func plain(_ html: String) -> String {
        var s = replace(#"<mx-reply>.*?</mx-reply>"#, in: html) { _ in "" }
        s = replace(#"<span[^>]*data-mx-spoiler[^>]*>(.*?)</span>"#, in: s) { cover(replace("<[^>]*>", in: $0[1]) { _ in "" }) }
        s = replace(#"<img[^>]*?alt="([^"]*)"[^>]*>"#, in: s) { $0[1] }
        // Mentions come with or without the sign, depending on the app. People see them with.
        s = replace(##"<a\s[^>]*href="(?:https://matrix\.to/#/(?:@|%40)|matrix:u(?:ser)?/)[^"]*"[^>]*>(?!@)"##, in: s) { _ in "@" }
        s = replace(#"\s*<li[^>]*>\s*"#, in: s) { _ in "\n• " }
        s = replace(#"<br\s*/?>|</(p|div|ul|ol|pre|blockquote|h[1-6]|tr)>\s*"#, in: s) { _ in "\n" }
        s = replace("<[^>]*>", in: s) { _ in "" }
        s = replace(#"&#(x?)([0-9a-fA-F]{1,6});"#, in: s) { m in
            UInt32(m[2], radix: m[1].isEmpty ? 10 : 16).flatMap(Unicode.Scalar.init).map(String.init) ?? ""
        }
        for (code, char) in [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&nbsp;", " "), ("&amp;", "&")] { s = s.replacingOccurrences(of: code, with: char) }
        return replace(#"\n{2,}"#, in: s) { _ in "\n" }
    }

    private static func cover(_ s: String) -> String { String(repeating: "▒", count: min(s.count, 20)) }

    /// Older clients put a quote of the original in front of a reply.
    private static func withoutQuote(_ body: String) -> String {
        guard body.hasPrefix("> <") || body.hasPrefix("> * <") else { return body }
        return body.components(separatedBy: "\n").drop { $0.hasPrefix(">") }.joined(separator: "\n")
    }

    private static func replace(_ pattern: String, in s: String, with make: ([String]) -> String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators, .caseInsensitive]) else { return s }
        let source = s as NSString
        var out = "", at = 0
        for m in regex.matches(in: s, range: NSRange(location: 0, length: source.length)) {
            out += source.substring(with: NSRange(location: at, length: m.range.location - at))
            out += make((0..<m.numberOfRanges).map { m.range(at: $0).location == NSNotFound ? "" : source.substring(with: m.range(at: $0)) })
            at = m.range.location + m.range.length
        }
        return out + source.substring(from: at)
    }
}
