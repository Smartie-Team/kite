import Foundation

/// What the share sheet has left for Kite, see ios/App/Share. It goes to the page once, and what nobody took is deleted.
enum Shared {
    private static var folder: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + (Bundle.main.bundleIdentifier ?? "app.kite.matrix"))?.appendingPathComponent("shared")
    }

    static func take() -> [String: Any] {
        let files = FileManager.default
        guard let folder else { return [:] }
        defer { forget() }
        var newest: (at: Double, from: URL, said: [String: Any])?
        for one in (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] {
            // Written last, so without it the rest isn't complete.
            guard let data = try? Data(contentsOf: one.appendingPathComponent("manifest.json")),
                  let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let at = said["at"] as? Double,
                  Date().timeIntervalSince1970 - at < 3600, at > newest?.at ?? 0 else { continue }
            newest = (at, one, said)
        }
        guard let newest else { return [:] }
        let to = files.temporaryDirectory.appendingPathComponent("shared-" + UUID().uuidString)
        guard (try? files.moveItem(at: newest.from, to: to)) != nil else { return [:] }
        let list = (newest.said["files"] as? [[String: String]] ?? []).compactMap { f -> [String: String]? in
            guard let stored = f["stored"], !stored.contains("/"), let name = f["name"], let type = f["type"] else { return nil }
            return ["path": to.appendingPathComponent(stored).absoluteString, "name": name, "type": type]
        }
        return ["files": list, "text": newest.said["text"] as? String ?? ""]
    }

    static func forget() {
        if let folder { try? FileManager.default.removeItem(at: folder) }
    }
}
