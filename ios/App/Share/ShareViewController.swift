import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Kite in the share sheet. It only puts what was shared into a folder that Kite can read too, and opens Kite, which knows
/// the chats and has the keys. Kite takes it from there (ios/App/App/Shared.swift, src/features/compose/ForwardDialog.tsx).
final class ShareViewController: UIViewController {
    private static let mine = (Bundle.main.bundleIdentifier ?? "app.kite.matrix.Share").split(separator: ".").dropLast().joined(separator: ".")
    private let wheel = UIActivityIndicatorView(style: .large)
    private let words = UILabel()
    private let button = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        words.font = .preferredFont(forTextStyle: .headline)
        words.adjustsFontForContentSizeCategory = true
        words.numberOfLines = 0
        words.textAlignment = .center
        words.isHidden = true
        button.setTitle(String(localized: "Done"), for: .normal)
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        button.isHidden = true
        button.addAction(UIAction { [weak self] _ in self?.close() }, for: .touchUpInside)
        wheel.startAnimating()
        let stack = UIStackView(arrangedSubviews: [wheel, words, button])
        stack.axis = .vertical
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        Task { await hand() }
    }

    private func hand() async {
        do {
            guard try await keep() else { return say(String(localized: "There's nothing here that Kite can send.")) }
            // The scheme is one of Kite's own, so only Kite answers to it.
            if await openKite() { close() } else { say(String(localized: "Open Kite to choose a chat.")) }
        } catch {
            say(String(localized: "Couldn't share this. Is there enough space on this iPhone?"))
        }
    }

    private func say(_ text: String) {
        wheel.stopAnimating()
        words.text = text
        words.isHidden = false
        button.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: words)
    }

    private func close() { extensionContext?.completeRequest(returningItems: nil) }

    private func openKite() async -> Bool {
        guard let url = URL(string: "example.kite.matrix:/share") else { return false }
        var next: UIResponder? = self
        while let responder = next {
            if let app = responder as? UIApplication {
                return await withCheckedContinuation { done in app.open(url, options: [:]) { done.resume(returning: $0) } }
            }
            next = responder.next
        }
        return false
    }

    // MARK: What was shared

    /// False if there was nothing to keep.
    private func keep() async throws -> Bool {
        let disk = FileManager.default
        guard let group = disk.containerURL(forSecurityApplicationGroupIdentifier: "group." + Self.mine) else { throw CocoaError(.fileNoSuchFile) }
        let all = group.appendingPathComponent("shared")
        // What was shared before and never sent.
        try? disk.removeItem(at: all)
        let folder = all.appendingPathComponent(UUID().uuidString)
        // Unreadable while the phone is locked.
        try disk.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var files: [[String: String]] = []
        var texts: [String] = []
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            if let file = try await Self.file(from: provider, number: files.count, in: folder) { files.append(file) }
            else if let text = await Self.text(from: provider) { texts.append(text) }
        }
        if files.isEmpty, texts.isEmpty { texts = items.compactMap { $0.attributedContentText?.string } }
        let text = texts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n")
        guard !files.isEmpty || !text.isEmpty else { return false }
        let manifest: [String: Any] = ["at": Date().timeIntervalSince1970, "text": text, "files": files]
        try JSONSerialization.data(withJSONObject: manifest).write(to: folder.appendingPathComponent("manifest.json"), options: [.atomic, .completeFileProtection])
        return true
    }

    private static func text(from provider: NSItemProvider) async -> String? {
        if provider.canLoadObject(ofClass: URL.self) {
            return await withCheckedContinuation { done in _ = provider.loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url?.absoluteString) } }
        }
        guard provider.canLoadObject(ofClass: String.self) else { return nil }
        return await withCheckedContinuation { done in _ = provider.loadObject(ofClass: String.self) { text, _ in done.resume(returning: text) } }
    }

    /// Nil for things that are words or links.
    private static func file(from provider: NSItemProvider, number: Int, in folder: URL) async throws -> [String: String]? {
        let kinds = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        let isFile = kinds.contains(.fileURL)
        let kind = [UTType.movie, .gif, .image].lazy.compactMap { wanted in kinds.first { $0.conforms(to: wanted) } }.first
            ?? kinds.first { $0.conforms(to: .data) && $0 != .fileURL && (isFile || !($0.conforms(to: .text) || $0.conforms(to: .url))) }
            ?? (isFile ? .fileURL : nil)
        guard let kind else { return nil }
        if kind == .fileURL {
            guard let url = await withCheckedContinuation({ (done: CheckedContinuation<URL?, Never>) in _ = provider.loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) } }) else { return nil }
            let open = url.startAccessingSecurityScopedResource()
            defer { if open { url.stopAccessingSecurityScopedResource() } }
            return try copy(url, named: url.lastPathComponent, number: number, to: folder)
        }
        do {
            return try await withCheckedThrowingContinuation { done in
                // The file is gone as soon as this returns.
                _ = provider.loadFileRepresentation(forTypeIdentifier: kind.identifier) { url, problem in
                    guard let url else { return done.resume(throwing: problem ?? CocoaError(.fileReadUnknown)) }
                    var name = provider.suggestedName ?? url.lastPathComponent
                    if !url.pathExtension.isEmpty, (name as NSString).pathExtension.lowercased() != url.pathExtension.lowercased() { name += "." + url.pathExtension }
                    done.resume(with: Result { try copy(url, named: name, number: number, to: folder) })
                }
            }
        } catch {
            // Some apps hand over a picture that was never a file, such as a screenshot that was just taken.
            guard kind.conforms(to: .image), let picture = try? await provider.loadItem(forTypeIdentifier: kind.identifier) as? UIImage, let data = picture.pngData() else { throw error }
            let stored = "\(number).png"
            try data.write(to: folder.appendingPathComponent(stored), options: .completeFileProtection)
            return ["stored": stored, "name": (provider.suggestedName ?? "Picture") + ".png", "type": "image/png"]
        }
    }

    private static func copy(_ url: URL, named name: String, number: Int, to folder: URL) throws -> [String: String] {
        let type = UTType(filenameExtension: url.pathExtension)
        // The page can't show what iPhones take by default everywhere, and other apps can't either.
        if type?.conforms(to: .heic) == true || type?.conforms(to: .heif) == true, let jpeg = UTType.jpeg.preferredFilenameExtension {
            let stored = "\(number).\(jpeg)"
            if photo(url, to: folder.appendingPathComponent(stored)) {
                return ["stored": stored, "name": (name as NSString).deletingPathExtension + ".jpg", "type": "image/jpeg"]
            }
        }
        let stored = url.pathExtension.isEmpty ? "\(number)" : "\(number).\(url.pathExtension)"
        let to = folder.appendingPathComponent(stored)
        try FileManager.default.copyItem(at: url, to: to)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: to.path)
        return ["stored": stored, "name": name, "type": type?.preferredMIMEType ?? "application/octet-stream"]
    }

    /// Reads the picture in pieces: an extension may use little memory.
    private static func photo(_ from: URL, to: URL) -> Bool {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 4096]
        guard let source = CGImageSourceCreateWithURL(from as CFURL, nil), let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let target = CGImageDestinationCreateWithURL(to as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return false }
        CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
        guard CGImageDestinationFinalize(target) else { return false }
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: to.path)
        return true
    }
}
