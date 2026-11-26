import AppKit
import ApplicationServices
import MacControlCore

func observedAttribute(_ element: AXUIElement, _ name: String, budget: OutlineBudget? = nil) -> FieldObservation<CFTypeRef> {
    if budget?.allowsNextCall == false { return .failed }
    AXUIElementSetMessagingTimeout(element, Float(NativeLimits.accessibilityTimeout))
    var result: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, name as CFString, &result)
    if error == .success, let result { return .value(result) }
    if error == .attributeUnsupported || error == .noValue { return .absent }
    return .failed
}
func attribute(_ element: AXUIElement, _ name: String, budget: OutlineBudget? = nil) -> CFTypeRef? {
    if case .value(let value) = observedAttribute(element, name, budget: budget) { return value }
    return nil
}
func observedString(_ element: AXUIElement, _ name: String, budget: OutlineBudget? = nil) -> FieldObservation<String> {
    switch observedAttribute(element, name, budget: budget) {
    case .value(let value): return (value as? String).map { .value($0) } ?? .failed
    case .absent: return .absent
    case .failed: return .failed
    }
}
func observedBool(_ element: AXUIElement, _ name: String, budget: OutlineBudget? = nil) -> FieldObservation<Bool> {
    switch observedAttribute(element, name, budget: budget) {
    case .value(let value): return (value as? Bool).map { .value($0) } ?? .failed
    case .absent: return .absent
    case .failed: return .failed
    }
}
func stringAttribute(_ element: AXUIElement, _ name: String, budget: OutlineBudget? = nil) -> String? { attribute(element, name, budget: budget) as? String }
func boolAttribute(_ element: AXUIElement, _ name: String, budget: OutlineBudget? = nil) -> Bool? { attribute(element, name, budget: budget) as? Bool }
func isSecure(_ element: AXUIElement) throws -> Bool {
    var current: AXUIElement? = element
    let seen = EqualityBuckets<AXUIElement>(hash: { CFHash($0) }, equal: { CFEqual($0, $1) })
    let budget = OutlineBudget()
    for _ in 0..<32 {
        try checkCancelled()
        guard budget.allowsNextCall, let node = current, seen.insert(node) else { throw ControlFailure("accessibility", "The focused field's protected content ancestry could not be checked safely.") }
        let role = observedString(node, kAXRoleAttribute, budget: budget)
        if try fieldIsSecure(role: role, subrole: observedString(node, kAXSubroleAttribute, budget: budget), protected: observedBool(node, "AXProtectedContent", budget: budget)) { return true }
        if case .value("AXApplication") = role { return false }
        guard let parent = attribute(node, kAXParentAttribute, budget: budget), CFGetTypeID(parent) == AXUIElementGetTypeID() else { throw ControlFailure("accessibility", "The focused field's protected content ancestry could not be checked safely.") }
        current = unsafeBitCast(parent, to: AXUIElement.self)
    }
    throw ControlFailure("accessibility", "The focused field's protected content ancestry exceeds its safe bound.")
}
func ancestryRoles(_ element: AXUIElement) throws -> [String] {
    var roles: [String] = [], current: AXUIElement? = element
    let seen = EqualityBuckets<AXUIElement>(hash: { CFHash($0) }, equal: { CFEqual($0, $1) })
    let budget = OutlineBudget()
    for _ in 0..<32 {
        try checkCancelled()
        guard budget.allowsNextCall else { throw ControlFailure("accessibility", "The app's accessibility target inspection timed out. Read the app again.") }
        guard let node = current, seen.insert(node) else { throw ControlFailure("accessibility", "The app did not expose a complete click target ancestry.") }
        guard let role = stringAttribute(node, kAXRoleAttribute, budget: budget) else { throw ControlFailure("accessibility", "The app did not expose the click target's role. Read the app again.") }
        roles.append(role)
        if ["AXApplication", "AXMenu", "AXMenuBar", "AXMenuItem", "AXMenuBarItem"].contains(role) { return roles }
        guard let parent = attribute(node, kAXParentAttribute, budget: budget), CFGetTypeID(parent) == AXUIElementGetTypeID() else {
            guard budget.allowsNextCall else { throw ControlFailure("accessibility", "The app's accessibility target inspection timed out. Read the app again.") }
            throw ControlFailure("accessibility", "The app did not expose a complete click target ancestry.")
        }
        current = unsafeBitCast(parent, to: AXUIElement.self)
    }
    throw ControlFailure("accessibility", "The click target's accessibility ancestry exceeds its safe bound.")
}
func elementAtPoint(_ point: CGPoint, app: NSRunningApplication, systemWide: Bool) throws -> AXUIElement {
    let root = systemWide ? AXUIElementCreateSystemWide() : AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, Float(NativeLimits.accessibilityTimeout))
    var element: AXUIElement?
    guard AXUIElementCopyElementAtPosition(root, Float(point.x), Float(point.y), &element) == .success, let element else { throw ControlFailure("point", "This point is not an accessible part of the selected app.") }
    AXUIElementSetMessagingTimeout(element, Float(NativeLimits.accessibilityTimeout))
    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success, pid == app.processIdentifier else { throw ControlFailure("point", "This point is outside the selected app. Capture a fresh screenshot.") }
    return element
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
        let maxDepth = request.args["maxDepth"] as? Int ?? 12, maxNodes = request.args["maxNodes"] as? Int ?? 500
        let visited = EqualityBuckets<AXUIElement>(hash: { CFHash($0) }, equal: { CFEqual($0, $1) })
        let budget = OutlineBudget()
        var lines: [String] = [], nodes = 0, bytes = 0, limited = false, timedOut = false
        let query = request.args["query"] as? String
        func walk(_ node: AXUIElement, depth: Int, protected: Bool) throws {
            try checkCancelled()
            guard budget.allowsNextCall else { timedOut = true; return }
            guard !limited, depth <= maxDepth, nodes < maxNodes, visited.insert(node) else { return }
            nodes += 1
            let roleObservation = observedString(node, kAXRoleAttribute, budget: budget)
            let secure: Bool
            do {
                secure = try fieldIsSecure(role: roleObservation, subrole: observedString(node, kAXSubroleAttribute, budget: budget), protected: observedBool(node, "AXProtectedContent", budget: budget), inherited: protected)
            } catch {
                if !budget.allowsNextCall { timedOut = true; return }
                throw error
            }
            let role: String
            if case .value(let name) = roleObservation { role = name } else { role = "AXElement" }
            let name = secure ? nil : (stringAttribute(node, kAXTitleAttribute, budget: budget) ?? stringAttribute(node, kAXDescriptionAttribute, budget: budget) ?? stringAttribute(node, "AXLabel", budget: budget))
            let state: String?
            do {
                state = secure ? try secureState(characterCount: attribute(node, "AXNumberOfCharacters", budget: budget) as? Int, readValue: { stringAttribute(node, kAXValueAttribute, budget: budget) }) : nil
            } catch {
                if !budget.allowsNextCall { timedOut = true; return }
                throw error
            }
            let value = secure ? (state == "filled" ? "filled" : "") : stringAttribute(node, kAXValueAttribute, budget: budget)
            let enabled = boolAttribute(node, kAXEnabledAttribute, budget: budget) ?? true
            let selected = boolAttribute(node, kAXSelectedAttribute, budget: budget) ?? false
            let focused = boolAttribute(node, kAXFocusedAttribute, budget: budget) ?? false
            guard budget.allowsNextCall else { timedOut = true; return }
            let ref = "ref_\(nextRef)"; nextRef += 1; refs[ref] = node
            let line = String(repeating: "  ", count: depth) + outlineLine(role: role, name: name, value: value, protected: secure, enabled: enabled, selected: selected, focused: focused, ref: ref)
            if query == nil || line.localizedCaseInsensitiveContains(query!) {
                // Reserve all truncation notices inside the shared 500000-byte reply bound.
                guard bytes + line.utf8.count + 1 <= 499744 else { limited = true; return }
                lines.append(line); bytes += line.utf8.count + 1
            }
            if !secure, let children = attribute(node, kAXChildrenAttribute, budget: budget) as? [AXUIElement] {
                for child in children.prefix(maxNodes - nodes) { try walk(child, depth: depth + 1, protected: secure) }
            }
            if !budget.allowsNextCall { timedOut = true }
        }
        try walk(root, depth: 0, protected: false)
        if nodes >= maxNodes { lines.append("[Outline limited to \(maxNodes) nodes.]") }
        if limited { lines.append("[Outline limited to 500000 bytes. Narrow the query.]") }
        if timedOut { lines.append("[Outline limited by time. Narrow the query.]") }
        return lines.isEmpty ? "No matching accessibility nodes." : lines.joined(separator: "\n")
    }
}
