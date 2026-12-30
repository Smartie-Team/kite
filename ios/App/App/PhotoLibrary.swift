import AVFoundation
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import WebKit

/// The photo library for the page. It lists what is there, and serves small and screen-sized pictures at
/// `kite-photo://library/?id=…&side=…`. Originals are only read for what gets sent.
@MainActor
final class PhotoLibrary: NSObject {
    static let scheme = "kite-photo"
    /// Apart from the picker's folder, which is emptied while these may still be on their way.
    nonisolated static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("sending", isDirectory: true)
    enum Problem: Error {
        case gone, unreadable
        var text: String {
            self == .gone ? String(localized: "That photo isn't in the library any more") : String(localized: "Couldn't read that photo. If it's in iCloud, check your connection.")
        }
    }

    /// Something was added or removed, or the person changed what Kite may see.
    var changed: () -> Void = {}
    private let images = PHCachingImageManager()
    private var lists: [String: PHFetchResult<PHAsset>] = [:]
    private var running: [ObjectIdentifier: PHImageRequestID] = [:]
    private var watching = false

    override init() {
        super.init()
        try? FileManager.default.removeItem(at: Self.folder)
    }

    static var access: String {
        switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
        case .authorized: "all"
        case .limited: "some"
        case .notDetermined: "unasked"
        default: "none"
        }
    }

    func ask() async -> String {
        if Self.access == "unasked" { _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite) }
        return Self.access
    }

    /// Newest first. An empty album means the whole library. A large one takes a while to read, so never on the main thread.
    private func list(_ album: String) async -> PHFetchResult<PHAsset> {
        if let known = lists[album] { return known }
        if !watching {
            watching = true
            PHPhotoLibrary.shared().register(self)
        }
        let found = await Task.detached(priority: .userInitiated) {
            let options = PHFetchOptions()
            options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
            options.predicate = NSPredicate(format: "mediaType == %d || mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
            let collection = album.isEmpty ? nil : PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [album], options: nil).firstObject
            return collection.map { PHAsset.fetchAssets(in: $0, options: options) } ?? PHAsset.fetchAssets(with: options)
        }.value
        lists[album] = found
        return found
    }

    func page(album: String, from: Int, count: Int) async -> [String: Any] {
        let all = await list(album)
        let items = await Task.detached(priority: .userInitiated) {
            let range = max(0, from)..<max(max(0, from), min(all.count, from + count))
            return range.map { i -> [String: Any] in
                let a = all.object(at: i)
                return ["id": a.localIdentifier, "video": a.mediaType == .video, "seconds": a.duration, "w": a.pixelWidth, "h": a.pixelHeight]
            }
        }.value
        return ["total": all.count, "items": items]
    }

    func albums() async -> [[String: Any]] {
        await Task.detached(priority: .userInitiated) {
            var found: [[String: Any]] = []
            let kinds: [(PHAssetCollectionType, PHAssetCollectionSubtype)] = [
                (.smartAlbum, .smartAlbumFavorites), (.smartAlbum, .smartAlbumVideos), (.smartAlbum, .smartAlbumScreenshots),
                (.smartAlbum, .smartAlbumSelfPortraits), (.smartAlbum, .smartAlbumAnimated), (.album, .any),
            ]
            for (type, subtype) in kinds {
                PHAssetCollection.fetchAssetCollections(with: type, subtype: subtype, options: nil).enumerateObjects { c, _, _ in
                    let count = PHAsset.fetchAssets(in: c, options: nil).count
                    if count > 0 { found.append(["id": c.localIdentifier, "title": c.localizedTitle ?? "", "count": count]) }
                }
            }
            return found
        }.value
    }

    /// For access to some photos only: the system's sheet to choose more of them.
    func chooseMore(over screen: UIViewController) { PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: screen) }

    /// Copies one photo or video out of the library. As it is, or in a form every client can show and without the place it was taken.
    func export(_ id: String, original: Bool) async throws -> [String: String] {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else { throw Problem.gone }
        let resources = PHAssetResource.assetResources(for: asset)
        let video = asset.mediaType == .video
        let wanted: [PHAssetResourceType] = video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
        guard let resource = wanted.lazy.compactMap({ t in resources.first { $0.type == t } }).first else { throw Problem.gone }
        // An edited photo is stored as "FullSizeRender". Its own name is the one people know.
        let known = resources.first { $0.type == (video ? .video : .photo) }?.originalFilename ?? resource.originalFilename
        let ext = (resource.originalFilename as NSString).pathExtension
        let name = (known as NSString).deletingPathExtension
        let type = UTType(resource.uniformTypeIdentifier)
        if video, !original { return try await film(asset, name: name) }
        let file = try FilePicker.place("\(name).\(ext)", in: Self.folder)
        let network = PHAssetResourceRequestOptions()
        network.isNetworkAccessAllowed = true
        do { try await PHAssetResourceManager.default().writeData(for: resource, toFile: file, options: network) } catch { throw Problem.unreadable }
        // Screenshots stay sharp, and animations keep moving.
        if original || type?.conforms(to: .png) == true || type?.conforms(to: .gif) == true { return FilePicker.describe(file) }
        let copy = try FilePicker.place("\(name).jpg", in: Self.folder)
        return try await Task.detached {
            defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
            let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 2560] as CFDictionary
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, options),
                  let data = UIImage(cgImage: picture).jpegData(compressionQuality: 0.95) else { throw Problem.unreadable }
            try data.write(to: copy)
            return FilePicker.describe(copy)
        }.value
    }

    private func film(_ asset: PHAsset, name: String) async throws -> [String: String] {
        let options = PHVideoRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        let session: AVAssetExportSession? = await withCheckedContinuation { next in
            // H.264 in 1080p at most.
            images.requestExportSession(forVideo: asset, options: options, exportPreset: AVAssetExportPreset1920x1080) { s, _ in next.resume(returning: s) }
        }
        guard let session else { throw Problem.unreadable }
        let file = try FilePicker.place("\(name).mp4", in: Self.folder)
        session.outputURL = file
        session.outputFileType = .mp4
        session.shouldOptimizeForNetworkUse = true
        session.metadataItemFilter = .forSharing()
        await session.export()
        guard session.status == .completed else { throw Problem.unreadable }
        return FilePicker.describe(file)
    }
}

extension PhotoLibrary: PHPhotoLibraryChangeObserver {
    nonisolated func photoLibraryDidChange(_ change: PHChange) {
        Task { @MainActor in
            var differs = false
            for (album, old) in self.lists {
                guard let details = change.changeDetails(for: old) else { continue }
                self.lists[album] = details.fetchResultAfterChanges
                differs = true
            }
            if differs { self.changed() }
        }
    }
}

extension PhotoLibrary: WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let query = task.request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?.queryItems ?? []
        let value = { (name: String) in query.first { $0.name == name }?.value }
        guard let url = task.request.url, let id = value("id"), let side = value("side").flatMap(Double.init),
              let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        let options = PHImageRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        options.resizeMode = .fast
        let small = side <= 600
        let key = ObjectIdentifier(task)
        running[key] = PHInvalidImageRequestID
        let request = images.requestImage(for: asset, targetSize: CGSize(width: side, height: side), contentMode: small ? .aspectFill : .aspectFit, options: options) { image, _ in
            Task { @MainActor in
                let data = await Task.detached { image?.jpegData(compressionQuality: small ? 0.75 : 0.88) }.value
                // The page may have stopped waiting, and WebKit raises an exception for answers after that.
                guard self.running.removeValue(forKey: key) != nil else { return }
                guard let data else { return task.didFailWithError(URLError(.cannotDecodeContentData)) }
                task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/jpeg", "Content-Length": "\(data.count)", "Cache-Control": "max-age=600"])!)
                task.didReceive(data)
                task.didFinish()
            }
        }
        if running[key] != nil { running[key] = request }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        if let request = running.removeValue(forKey: ObjectIdentifier(task)) { images.cancelImageRequest(request) }
    }
}
