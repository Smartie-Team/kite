import UIKit
import WebKit

/// Lets a finger take the keyboard down, and tells the page where the keyboard is while it does.
/// The page is one web view, whose lists are scroll views of their own inside it.
final class KeyboardFollower: NSObject, UIGestureRecognizerDelegate {
    private weak var web: WKWebView?
    private let marker = UIView()
    private var link: CADisplayLink?
    private var full: CGFloat = 0
    private var last: CGFloat = 0
    /// How far a finger has pulled the keyboard down.
    var moved: ((CGFloat) -> Void)?

    init(_ web: WKWebView) {
        self.web = web
        super.init()
        guard let host = web.superview ?? Optional(web as UIView) else { return }
        marker.isUserInteractionEnabled = false
        marker.isHidden = true
        marker.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(marker)
        if #available(iOS 17.0, *) { host.keyboardLayoutGuide.usesBottomSafeArea = false }
        NSLayoutConstraint.activate([
            marker.topAnchor.constraint(equalTo: host.keyboardLayoutGuide.topAnchor),
            marker.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            marker.widthAnchor.constraint(equalToConstant: 1),
            marker.heightAnchor.constraint(equalToConstant: 1),
        ])
        let touches = UITapGestureRecognizer()
        touches.delegate = self
        web.addGestureRecognizer(touches)
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(shown), name: UIResponder.keyboardDidShowNotification, object: nil)
        center.addObserver(self, selector: #selector(hiding), name: UIResponder.keyboardWillHideNotification, object: nil)
    }

    /// How much above the keyboard belongs to it: a finger that gets to the text field starts to pull.
    func setFieldHeight(_ height: CGFloat) {
        if #available(iOS 17.0, *) { web?.superview?.keyboardLayoutGuide.keyboardDismissPadding = height }
    }

    /// WebKit makes a list's scroll view only once the list overflows, which can be long after the keyboard came up.
    /// So the list under the finger is set up as the finger lands. The recognizer itself never takes a touch.
    func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var view = touch.view
        while let v = view, v !== web {
            // Small ones are text fields and rows of buttons.
            if let list = v as? UIScrollView, list.bounds.height > 200 { list.keyboardDismissMode = .interactive }
            view = v.superview
        }
        return false
    }

    @objc private func shown(_ note: Notification) {
        guard let web, let host = web.superview, let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        full = max(0, host.bounds.maxY - host.convert(frame, from: nil).minY)
        last = full
        guard full > 80 else { return }
        link?.invalidate()
        link = CADisplayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }
    @objc private func hiding() {
        link?.invalidate()
        link = nil
    }
    @objc private func tick() {
        guard let host = marker.superview else { return }
        let height = min(full, max(0, host.bounds.maxY - (marker.layer.presentation() ?? marker.layer).frame.minY))
        guard abs(height - last) > 0.3 else { return }
        last = height
        moved?(full - height)
    }
}
