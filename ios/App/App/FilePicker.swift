import AVFoundation
import Capacitor
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// Opens the camera, the photo library or Files straight away. A file field on a page always asks which of them first.
/// The chosen files are copied to a folder the page can read, which is emptied before the next choice.
@MainActor
final class FilePicker: NSObject {
    typealias Done = (Result<[[String: String]], Problem>) -> Void
    enum Problem: Error {
        case noCamera, cameraBlocked, unreadable
        var text: String {
            switch self {
            case .noCamera: String(localized: "This device has no camera")
            case .cameraBlocked: String(localized: "Kite can't use the camera. Allow it in the Settings app, under Kite.")
            case .unreadable: String(localized: "Couldn't open that file")
            }
        }
    }

    nonisolated static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picked", isDirectory: true)
    private var done: Done?
    /// Counts the choices. A picture that arrives from iCloud after the next choice began must not pass for that one.
    private var turn = 0
    /// Called once something is chosen: getting it can take a while when it's only in iCloud.
    private var chosen: () -> Void = {}

    func open(_ source: String, multiple: Bool, video: Bool, over screen: UIViewController, chosen: @escaping () -> Void, done: @escaping Done) {
        finish(.success([]))
        turn += 1
        try? FileManager.default.removeItem(at: Self.folder)
        self.done = done
        self.chosen = chosen
        switch source {
        case "camera": camera(video: video, over: screen)
        case "photos":
            var wanted = PHPickerConfiguration()
            wanted.filter = video ? .any(of: [.images, .videos]) : .images
            wanted.selectionLimit = multiple ? 0 : 1
            wanted.selection = .ordered
            // JPEG and H.264, which every other client can show.
            wanted.preferredAssetRepresentationMode = .compatible
            let picker = PHPickerViewController(configuration: wanted)
            picker.delegate = self
            show(picker, over: screen)
        default:
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.allowsMultipleSelection = multiple
            picker.delegate = self
            show(picker, over: screen)
        }
    }

    private func camera(video: Bool, over screen: UIViewController) {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return finish(.failure(.noCamera)) }
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        guard status != .denied, status != .restricted else { return finish(.failure(.cameraBlocked)) }
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = video ? [UTType.image.identifier, UTType.movie.identifier] : [UTType.image.identifier]
        picker.videoQuality = .typeHigh
        picker.delegate = self
        picker.modalPresentationStyle = .fullScreen
        screen.present(picker, animated: true)
    }

    private func show(_ picker: UIViewController, over screen: UIViewController) {
        // Pulled down instead of cancelled. The pickers don't report that themselves.
        picker.presentationController?.delegate = self
        screen.present(picker, animated: true)
    }

    private func finish(_ result: Result<[[String: String]], Problem>) {
        let answer = done
        done = nil
        answer?(result)
    }

    /// Each file gets its own folder, so two called IMG_1.jpg don't meet.
    nonisolated static func place(_ name: String, in parent: URL = folder) throws -> URL {
        let own = parent.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        return own.appendingPathComponent(name)
    }

    nonisolated static func describe(_ url: URL) -> [String: String] {
        ["path": url.absoluteString, "name": url.lastPathComponent, "type": UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"]
    }

    nonisolated private static func keep(_ url: URL) -> [String: String]? {
        guard let copy = try? place(url.lastPathComponent), (try? FileManager.default.copyItem(at: url, to: copy)) != nil else { return nil }
        return describe(copy)
    }

    nonisolated private static func load(_ item: NSItemProvider) async -> [String: String]? {
        let types = item.registeredTypeIdentifiers.compactMap { UTType($0) }
        let type = types.first { $0.conforms(to: .movie) } ?? types.first { $0.conforms(to: .gif) } ?? .image
        return await withCheckedContinuation { next in
            // The file is gone as soon as this returns.
            item.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in next.resume(returning: url.flatMap(keep)) }
        }
    }

    private func finish(with files: [[String: String]?], of mine: Int) {
        guard mine == turn else { return }
        let got = files.compactMap { $0 }
        finish(got.isEmpty && !files.isEmpty ? .failure(.unreadable) : .success(got))
    }
}

extension FilePicker: PHPickerViewControllerDelegate {
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard !results.isEmpty else { return finish(.success([])) }
        chosen()
        let items = results.map(\.itemProvider)
        let mine = turn
        Task {
            var files: [[String: String]?] = []
            for item in items { files.append(await Self.load(item)) }
            finish(with: files, of: mine)
        }
    }
}

extension FilePicker: UIDocumentPickerDelegate {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        chosen()
        let mine = turn
        Task.detached {
            let files = urls.map(Self.keep)
            await self.finish(with: files, of: mine)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(.success([])) }
}

extension FilePicker: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        chosen()
        let film = info[.mediaURL] as? URL
        let image = info[.originalImage] as? UIImage
        let time = DateFormatter()
        time.locale = Locale(identifier: "en_US_POSIX")
        time.dateFormat = "yyyy-MM-dd HH.mm.ss"
        let mine = turn
        let name = "\(film == nil ? "Photo" : "Video") \(time.string(from: Date()))"
        Task.detached {
            var file: [String: String]?
            if let film, let copy = try? Self.place("\(name).\(film.pathExtension)"), (try? FileManager.default.moveItem(at: film, to: copy)) != nil {
                file = Self.describe(copy)
            } else if let data = image?.jpegData(compressionQuality: 0.9), let copy = try? Self.place("\(name).jpg"), (try? data.write(to: copy)) != nil {
                file = Self.describe(copy)
            }
            await self.finish(with: [file], of: mine)
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        finish(.success([]))
    }
}

extension FilePicker: UIAdaptivePresentationControllerDelegate {
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish(.success([])) }
}
