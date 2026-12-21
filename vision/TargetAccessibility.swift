// Read-only reference adapter for a trusted, host-owned macOS preview.
// The caller supplies existing authorized AX handles. Keep an exclusive lock
// through dispatch. isCurrent must attest the SAME capture and permissions,
// all and only reversible choices, complete visible text, no clipping or
// overlays, and one display scale. AX alone cannot establish these facts.
// No screen capture, app discovery, system-wide hit test or input here.
import ApplicationServices
import Foundation

public enum TargetAccessibility {
    public enum Failure: Error { case unsupported, unstable }
    public struct Target: Encodable, Equatable {
        public let text: String
        public let x, y, width, height: Int
        public static func == (a: Self, b: Self) -> Bool {
            a.text.utf8.elementsEqual(b.text.utf8) && a.x == b.x && a.y == b.y &&
            a.width == b.width && a.height == b.height
        }
    }

    private static func require(_ ok: Bool) throws {
        if !ok { throw Failure.unsupported }
    }

    // AX positions already use top-left global points. Never flip AppKit Y,
    // round a boundary, rescale a thumbnail or clip a partially visible item.
    struct Raster {
        let bounds: CGRect, scale: CGFloat

        init(bounds: CGRect, width: Int, height: Int) throws {
            try require((2...8192).contains(width) && (2...8192).contains(height) &&
                        width * height <= 8388608 && bounds.size.width > 0 && bounds.size.height > 0)
            self.bounds = bounds
            scale = CGFloat(width) / bounds.width
            try require((scale == 1 || scale == 2) && bounds.width * scale == CGFloat(width) &&
                        bounds.height * scale == CGFloat(height) &&
                        [bounds.origin.x, bounds.origin.y].allSatisfy {
                            abs($0) <= 1048576 && Int(exactly: $0 * scale) != nil
                        })
        }

        func project(_ pairs: [(String, CGRect)]) throws -> [Target] {
            try require((1...128).contains(pairs.count))
            var names = Set<String>(), boxes = [CGRect]()
            return try pairs.map { text, rect in
                try require(!text.isEmpty && text.utf16.count <= 256 &&
                    text == text.trimmingCharacters(in: .whitespacesAndNewlines) &&
                    text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil)
                // Normalization only vetoes ambiguity. Preserve original bytes.
                let key = text.precomposedStringWithCompatibilityMapping
                    .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                try require(!key.isEmpty && names.insert(key).inserted)
                guard rect.size.width > 0, rect.size.height > 0, bounds.contains(rect),
                      let x = Int(exactly: (rect.origin.x - bounds.origin.x) * scale),
                      let y = Int(exactly: (rect.origin.y - bounds.origin.y) * scale),
                      let w = Int(exactly: rect.width * scale), w >= 2,
                      let h = Int(exactly: rect.height * scale), h >= 2,
                      !boxes.contains(where: { $0.minX < rect.maxX && rect.minX < $0.maxX &&
                          $0.minY < rect.maxY && rect.minY < $0.maxY }) else { throw Failure.unsupported }
                boxes.append(rect)
                return Target(text: text, x: x, y: y, width: w, height: h)
            }
        }
    }

    private typealias Element = AXUIElement
    private static func attr(_ el: Element, _ key: String) throws -> CFTypeRef? {
        var result: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(el, key as CFString, &result)
        if status == .attributeUnsupported || status == .noValue { return nil }
        try require(status == .success && result != nil)
        return result
    }
    private static func flag(_ el: Element, _ key: String) throws -> Bool? {
        guard let value = try attr(el, key) else { return nil }
        try require(CFGetTypeID(value) == CFBooleanGetTypeID())
        return CFEqual(value, kCFBooleanTrue)
    }
    private static func string(_ el: Element, _ key: String) throws -> String? {
        guard let value = try attr(el, key) else { return nil }
        guard let raw = value as? NSString, raw.length <= 256 else { throw Failure.unsupported }
        let text = raw as String
        try require(text.utf16.elementsEqual((0..<raw.length).map { raw.character(at: $0) }))
        return text
    }
    private static func same(_ el: Element, _ key: String, _ other: Element) throws {
        guard let value = try attr(el, key), CFEqual(value, other) else { throw Failure.unsupported }
    }
    private static func pid(_ el: Element) throws -> pid_t {
        var id: pid_t = 0
        try require(AXUIElementGetPid(el, &id) == .success && id > 0)
        return id
    }
    private static func frame(_ el: Element) throws -> CGRect {
        func value(_ key: String, _ kind: AXValueType, _ out: UnsafeMutableRawPointer) throws {
            guard let raw = try attr(el, key), CFGetTypeID(raw) == AXValueGetTypeID(),
                  AXValueGetValue(raw as! AXValue, kind, out) else { throw Failure.unsupported }
        }
        var p = CGPoint.zero, s = CGSize.zero
        try value("AXPosition", .cgPoint, &p)
        try value("AXSize", .cgSize, &s)
        try require(s.width > 0 && s.height > 0 &&
                    [p.x,p.y,s.width,s.height].allSatisfy { $0.isFinite })
        return CGRect(origin: p, size: s)
    }

    // A leaf title, or one static label under a row (optionally via one cell).
    // Never descend into arbitrary subtrees or read editable values.
    private static func child(_ el: Element) throws -> Element? {
        guard let raw = try attr(el, "AXChildren") else { return nil }
        guard let list = raw as? NSArray, list.count <= 1 else { throw Failure.unsupported }
        guard let first = list.firstObject else { return nil }
        try require(CFGetTypeID(first as CFTypeRef) == AXUIElementGetTypeID())
        return (first as! Element)
    }

    public static func read(application app: AXUIElement, window: AXUIElement,
                            controls: [AXUIElement], bounds: CGRect, width: Int, height: Int,
                            isCurrent: () -> Bool) throws -> [Target] {
        let raster = try Raster(bounds: bounds, width: width, height: height)
        try require((1...128).contains(controls.count) && isCurrent())
        let owner = try pid(app)
        func focused() throws {
            try require(isCurrent())
            try require(try pid(window) == owner && string(app, "AXRole") == "AXApplication" &&
                        string(window, "AXRole") == "AXWindow" && flag(app, "AXFrontmost") == true &&
                        flag(app, "AXHidden") == false && flag(window, "AXMinimized") == false)
            try same(app, "AXFocusedWindow", window)
        }
        func validate(_ el: Element) throws -> String {
            try require(try pid(el) == owner)
            try same(el, "AXWindow", window)
            guard let role = try string(el, "AXRole"),
                  ["AXButton","AXRadioButton","AXCheckBox","AXRow","AXCell","AXStaticText"].contains(role),
                  try string(el, "AXSubrole") != "AXSecureTextField",
                  try flag(el, "AXProtectedContent") != true, try flag(el, "AXHidden") != true,
                  try flag(el, "AXIsEditable") != true, try flag(el, "AXEnabled") != false,
                  try attr(el, "AXTitleUIElement") == nil else { throw Failure.unsupported }
            return role
        }
        func scan() throws -> ([Target], [Element], [CGRect]) {
            try focused()
            let windowFrame = try frame(window)
            var handles = [Element](), pairs = [(String, CGRect)](), layout = [windowFrame]
            for el in controls {
                let role = try validate(el), box = try frame(el)
                try require(try flag(el, "AXEnabled") == true && windowFrame.contains(box) && bounds.contains(box))
                if role != "AXRow" {
                    var names: CFArray?
                    try require(["AXButton","AXRadioButton","AXCheckBox"].contains(role) &&
                        AXUIElementCopyActionNames(el, &names) == .success &&
                        (names as? [String])?.contains("AXPress") == true)
                }
                var path = [el], label = try string(el, "AXTitle")
                if var node = try child(el) {
                    try require(role == "AXRow" && label == nil)
                    var parent = el, area = box
                    if try validate(node) == "AXCell" {
                        try same(node, "AXParent", el)
                        area = try frame(node)
                        guard box.contains(area), try string(node, "AXTitle") == nil,
                              let only = try child(node) else { throw Failure.unsupported }
                        layout.append(area)
                        path.append(node); parent = node; node = only
                    }
                    try require(try validate(node) == "AXStaticText" && child(node) == nil &&
                                string(node, "AXTitle") == nil)
                    try same(node, "AXParent", parent)
                    let ink = try frame(node)
                    try require(area.contains(ink)); layout.append(ink)
                    label = try string(node, "AXValue")
                    path.append(node)
                }
                guard let label else { throw Failure.unsupported }
                // Application-scoped hit testing supplements the host's
                // independent guarantee of no external overlays.
                var hit: Element?
                let x = box.minX + floor(box.width * raster.scale / 2) / raster.scale
                let y = box.minY + floor(box.height * raster.scale / 2) / raster.scale
                guard AXUIElementCopyElementAtPosition(app, Float(x), Float(y), &hit) == .success,
                      let hit, path.contains(where: { CFEqual($0, hit) }) else { throw Failure.unsupported }
                handles += path
                pairs.append((label, box))
            }
            try focused()
            return (try raster.project(pairs), handles, layout)
        }
        let a = try scan(), b = try scan()
        guard a.0 == b.0, a.2 == b.2, a.1.elementsEqual(b.1, by: { CFEqual($0,$1) }), isCurrent()
        else { throw Failure.unstable }
        return b.0
    }
}
