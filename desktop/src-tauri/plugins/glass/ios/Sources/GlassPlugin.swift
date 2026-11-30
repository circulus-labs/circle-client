// Circle's native tab bar: the page's panel switcher drawn by UIKit/SwiftUI over the WKWebView,
// so on iOS 26 it is real Liquid Glass (it refracts the conversation scrolling underneath, and
// reacts to touch). Before iOS 26 it falls back to a system material blur.
//
// Page → native: set_tabs { tabs: [{ id, label, symbol, badge?, action? }], selected }
//   `symbol` is an SF Symbol name; an `action` tab (e.g. settings) fires `select` but does not
//   become the selected tab. An empty list removes the bar.
// Native → page: event `select` { id }
//
// It also removes WebKit's input accessory toolbar (∧ ∨ ✓ above the keyboard, made for stepping
// through web forms). Circle is a chat app: tap the field, type, send; the keyboard closes when
// you touch the conversation (see Conversation.tsx), as in Messages.
import SwiftRs
import SwiftUI
import Tauri
import UIKit
import WebKit

struct TabItem: Decodable, Identifiable, Equatable {
  let id: String
  let label: String
  let symbol: String
  var badge: Int?
  var action: Bool?
}

struct SetTabsArgs: Decodable {
  let tabs: [TabItem]
  let selected: String
}

struct SelectEvent: Encodable {
  let id: String
}

final class TabModel: ObservableObject {
  @Published var tabs: [TabItem] = []
  @Published var selected = ""
  var onSelect: ((String) -> Void)?

  func tap(_ tab: TabItem) {
    if tab.action != true, tab.id != selected {
      withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) { selected = tab.id }
    }
    onSelect?(tab.id)
  }
}

struct TabBar: View {
  @ObservedObject var model: TabModel
  @Namespace private var selection

  var body: some View {
    HStack(spacing: 0) {
      ForEach(model.tabs) { tab in
        Button { model.tap(tab) } label: { item(tab) }
          .buttonStyle(.plain)
          .accessibilityLabel(tab.badge.map { $0 > 0 ? "\(tab.label)（\($0)）" : tab.label } ?? tab.label)
          .accessibilityAddTraits(tab.id == model.selected ? .isSelected : [])
      }
    }
    .padding(4)
    .modifier(GlassCapsule())
  }

  private func item(_ tab: TabItem) -> some View {
    let on = tab.id == model.selected
    return VStack(spacing: 2) {
      Image(systemName: tab.symbol)
        .font(.system(size: 19, weight: on ? .semibold : .regular))
        .frame(height: 26)
        .overlay(alignment: .topTrailing) {
          if let badge = tab.badge, badge > 0 {
            Text(badge > 99 ? "99+" : "\(badge)")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(.white)
              .padding(.horizontal, 5)
              .frame(minWidth: 18, minHeight: 18)
              .background(Capsule().fill(Color.red))
              .offset(x: 12, y: -4)
          }
        }
      Text(tab.label)
        .font(.system(size: 10, weight: on ? .semibold : .medium))
    }
    .foregroundStyle(on ? Color.primary : Color.primary.opacity(0.8))
    .frame(maxWidth: .infinity)
    .frame(height: 54)
    .background {
      if on {
        Capsule()
          .fill(Color.primary.opacity(0.1))
          .matchedGeometryEffect(id: "selection", in: selection)
      }
    }
    .contentShape(Capsule())
  }
}

/// Liquid Glass on iOS 26+, a material blur before.
struct GlassCapsule: ViewModifier {
  func body(content: Content) -> some View {
    if #available(iOS 26.0, *) {
      content.glassEffect(.regular.interactive(), in: .capsule)
    } else {
      content
        .background(.ultraThinMaterial, in: Capsule())
        .shadow(color: .black.opacity(0.15), radius: 16, y: 6)
    }
  }
}

/// Supplies the `inputAccessoryView` getter for the content view subclass below.
private final class NoAccessoryView: NSObject {
  @objc var inputAccessoryView: UIView? { nil }
}

/// WebKit asks its content view (a private `WKContentView` inside the scroll view) which toolbar to
/// show over the keyboard. Swap that one view's class for a subclass answering "none"; the
/// subclass is made once and only overrides that getter, so everything else is unchanged.
private func hideInputAccessory(in webview: WKWebView) {
  guard
    let content = webview.scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }),
    let base = object_getClass(content)
  else { return }
  let name = "\(NSStringFromClass(base))_CircleNoAccessory"
  var subclass: AnyClass? = NSClassFromString(name)
  if subclass == nil, let made = objc_allocateClassPair(base, name, 0) {
    let selector = #selector(getter: NoAccessoryView.inputAccessoryView)
    if let method = class_getInstanceMethod(NoAccessoryView.self, selector) {
      class_addMethod(made, selector, method_getImplementation(method), method_getTypeEncoding(method))
    }
    objc_registerClassPair(made)
    subclass = made
  }
  if let subclass { object_setClass(content, subclass) }
}

class GlassPlugin: Plugin {
  private let model = TabModel()
  private var host: UIHostingController<TabBar>?
  private weak var webview: WKWebView?

  override func load(webview: WKWebView) {
    self.webview = webview
    hideInputAccessory(in: webview)
    model.onSelect = { [weak self] id in
      try? self?.trigger("select", data: SelectEvent(id: id))
    }
  }

  @objc public func setTabs(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetTabsArgs.self)
    DispatchQueue.main.async {
      if args.tabs.isEmpty {
        self.dismiss()
      } else {
        self.model.tabs = args.tabs
        self.model.selected = args.selected
        self.show()
      }
      invoke.resolve()
    }
  }

  /// Slides the bar in (installing it if needed), or back if it was on its way out.
  private func show() {
    install()
    guard let view = host?.view else { return }
    view.isUserInteractionEnabled = true
    UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
      view.alpha = 1
      view.transform = .identity
    }
  }

  /// Slides the bar out and drops it (a sheet now covers the page, or the page has gone).
  private func dismiss() {
    guard let view = host?.view else { return }
    view.isUserInteractionEnabled = false
    UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .curveEaseIn]) {
      view.alpha = 0
      view.transform = Self.offstage
    } completion: { [weak self] _ in
      // A `show` since then wins.
      guard let self, self.host?.view === view, view.alpha == 0 else { return }
      view.removeFromSuperview()
      self.host = nil
    }
  }

  private static let offstage = CGAffineTransform(translationX: 0, y: 24)

  /// Puts the bar over the webview, floating above the home indicator like the system tab bar.
  private func install() {
    guard host == nil, let webview else { return }
    let container: UIView = webview.superview ?? webview
    let host = UIHostingController(rootView: TabBar(model: model))
    host.view.backgroundColor = .clear
    host.view.alpha = 0
    host.view.transform = Self.offstage
    host.view.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(host.view)
    let safe = container.safeAreaLayoutGuide
    let fullWidth = host.view.widthAnchor.constraint(equalTo: safe.widthAnchor, constant: -40)
    fullWidth.priority = .defaultHigh
    // Into the home-indicator inset a little (as iOS does), but never closer than 12pt to the edge.
    let nearIndicator = host.view.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: 8)
    nearIndicator.priority = .defaultHigh
    NSLayoutConstraint.activate([
      host.view.centerXAnchor.constraint(equalTo: container.centerXAnchor),
      fullWidth,
      host.view.widthAnchor.constraint(lessThanOrEqualToConstant: 480),
      host.view.heightAnchor.constraint(equalToConstant: 62),
      nearIndicator,
      host.view.bottomAnchor.constraint(lessThanOrEqualTo: container.bottomAnchor, constant: -12),
    ])
    self.host = host
  }
}

@_cdecl("init_plugin_glass")
func initPlugin() -> Plugin {
  return GlassPlugin()
}
