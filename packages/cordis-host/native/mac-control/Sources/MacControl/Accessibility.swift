import AppKit
import ApplicationServices
import MacControlCore

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
    return result
}
func stringAttribute(_ element: AXUIElement, _ name: String) -> String? { attribute(element, name) as? String }
func boolAttribute(_ element: AXUIElement, _ name: String) -> Bool? { attribute(element, name) as? Bool }
func isSecure(_ element: AXUIElement) -> Bool {
    var current: AXUIElement? = element
    // Protected content can be declared by a containing web area or window.
    for _ in 0..<32 {
        guard let node = current else { break }
        if stringAttribute(node, kAXRoleAttribute) == "AXSecureTextField" || stringAttribute(node, kAXSubroleAttribute) == "AXSecureTextField" || boolAttribute(node, "AXProtectedContent") == true { return true }
        guard let parent = attribute(node, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
        current = unsafeBitCast(parent, to: AXUIElement.self)
    }
    return false
}
func axPoint(_ element: AXUIElement) throws -> CGPoint {
    guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute), CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { throw ControlFailure("ref", "This accessibility ref has no clickable bounds; read the app again.") }
    var p = CGPoint.zero, s = CGSize.zero
    guard AXValueGetValue(unsafeBitCast(position, to: AXValue.self), .cgPoint, &p), AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &s), s.width > 0, s.height > 0 else { throw ControlFailure("ref", "This accessibility ref has no clickable bounds; read the app again.") }
    return CGPoint(x: p.x + s.width / 2, y: p.y + s.height / 2)
}

final class AccessibilityOutline {
    private var refs: [String: AXUIElement] = [:]
    private var appId = ""
    private var nextRef = 1

    func element(_ ref: String, app: String) throws -> AXUIElement {
        guard app == appId, let element = refs[ref] else { throw ControlFailure("ref", "This accessibility ref is stale or belongs to another app; read the app again.") }
        return element
    }
    func read(app: NSRunningApplication, bundleId: String, request: Request) throws -> String {
        refs.removeAll(); appId = bundleId
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.05)
        let maxDepth = request.args["maxDepth"] as? Int ?? 12, maxNodes = request.args["maxNodes"] as? Int ?? 500
        var lines: [String] = [], visited = Set<CFHashCode>(), nodes = 0, bytes = 0, limited = false
        let query = request.args["query"] as? String
        func walk(_ node: AXUIElement, depth: Int, protected: Bool) throws {
            try checkCancelled()
            guard !limited, depth <= maxDepth, nodes < maxNodes, !visited.contains(CFHash(node)) else { return }
            visited.insert(CFHash(node)); nodes += 1
            AXUIElementSetMessagingTimeout(node, 0.05)
            let role = stringAttribute(node, kAXRoleAttribute) ?? "AXElement"
            let secure = protected || role == "AXSecureTextField" || stringAttribute(node, kAXSubroleAttribute) == "AXSecureTextField" || boolAttribute(node, "AXProtectedContent") == true
            let ref = "ref_\(nextRef)"; nextRef += 1; refs[ref] = node
            let name = secure ? nil : (stringAttribute(node, kAXTitleAttribute) ?? stringAttribute(node, kAXDescriptionAttribute) ?? stringAttribute(node, "AXLabel"))
            // AXNumberOfCharacters is preferable. Some apps omit it; a fallback
            // value is inspected locally for emptiness and never leaves this helper.
            let state = secure ? try secureState(characterCount: attribute(node, "AXNumberOfCharacters") as? Int, readValue: { stringAttribute(node, kAXValueAttribute) }) : nil
            let value = secure ? (state == "filled" ? "filled" : "") : stringAttribute(node, kAXValueAttribute)
            let line = String(repeating: "  ", count: depth) + outlineLine(role: role, name: name, value: value, protected: secure, enabled: boolAttribute(node, kAXEnabledAttribute) ?? true, selected: boolAttribute(node, kAXSelectedAttribute) ?? false, focused: boolAttribute(node, kAXFocusedAttribute) ?? false, ref: ref)
            if query == nil || line.localizedCaseInsensitiveContains(query!) {
                guard bytes + line.utf8.count <= 500000 else { limited = true; return }
                lines.append(line); bytes += line.utf8.count + 1
            }
            // A protected container's descendants could duplicate secret text under other roles.
            if !secure, let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
                for child in children.prefix(maxNodes - nodes) { try walk(child, depth: depth + 1, protected: secure) }
            }
        }
        try walk(root, depth: 0, protected: false)
        if nodes >= maxNodes { lines.append("[Outline limited to \(maxNodes) nodes.]") }
        if limited { lines.append("[Outline limited to 500000 bytes. Narrow the query.]") }
        return lines.isEmpty ? "No matching accessibility nodes." : lines.joined(separator: "\n")
    }
}
