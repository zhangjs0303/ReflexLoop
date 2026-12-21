// Read-only companion to TargetAccessibility for one exclusive reversible
// selection. The host supplies all handles, a grant generation and a monotone
// interaction version. It must attest a complete, single-selection group,
// unchanged surrounding UI, focus, visibility and authorization via isCurrent.
// Hold the lock across both captures, one input, and independent task review.
// A matching transition establishes only what was selected, never intent.
import ApplicationServices
import Foundation

public enum SelectionAccessibility {
    public typealias Target = TargetAccessibility.Target
    public typealias Failure = TargetAccessibility.Failure

    // The public snapshot retains opaque handles locally. Serialize only the
    // visible targets for the locator, never a model prompt or the AX handles.
    public struct Snapshot {
        fileprivate let state: State<Handle>
        public var targets: [Target] { state.targets }
        public var selectedIndex: Int? { state.selectedIndex }
        public var version: UInt64 { state.version }
    }
    fileprivate struct Handle: Equatable {
        let value: AXUIElement
        static func == (a: Self, b: Self) -> Bool { CFEqual(a.value, b.value) }
    }

    // Keep transition checking independent of AX for deterministic tests.
    struct State<ID: Equatable>: Equatable {
        let authority, version: UInt64
        let owner: [ID], paths: [[ID]], role: String
        let bounds: CGRect, width, height: Int
        let targets: [Target], selectedIndex: Int?

        init(authority: UInt64, version: UInt64, owner: [ID], paths: [[ID]], role: String,
             bounds: CGRect, width: Int, height: Int, targets: [Target], selected: [Bool]) throws {
            guard owner.count == 3, role == "AXRow" || role == "AXRadioButton",
                  (2...128).contains(targets.count), targets.count == selected.count,
                  targets.count == paths.count, paths.allSatisfy({ !$0.isEmpty }),
                  selected.filter({ $0 }).count <= 1 else { throw Failure.unsupported }
            self.authority = authority; self.version = version
            self.owner = owner; self.paths = paths; self.role = role
            self.bounds = bounds; self.width = width; self.height = height
            self.targets = targets; self.selectedIndex = selected.firstIndex(of: true)
        }

        func confirm(_ next: Self, target: Target) throws -> Target {
            guard authority == next.authority, version < UInt64.max, next.version == version + 1,
                  owner == next.owner, paths == next.paths, role == next.role,
                  bounds == next.bounds, width == next.width, height == next.height,
                  targets == next.targets, selectedIndex == nil, let i = next.selectedIndex,
                  targets[i] == target else { throw Failure.unstable }
            return next.targets[i]
        }
    }

    // Strictly distinguish a Boolean AXSelected from an AXValue represented
    // by an integer. Reject strings, mixed states and lossy numeric coercion.
    static func decode(_ value: CFTypeRef, role: String) throws -> Bool {
        guard role == "AXRadioButton" || role == "AXRow" else { throw Failure.unsupported }
        if CFGetTypeID(value) == CFBooleanGetTypeID() { return CFEqual(value, kCFBooleanTrue) }
        guard role == "AXRadioButton", CFGetTypeID(value) == CFNumberGetTypeID(),
              !CFNumberIsFloatType((value as! CFNumber)), let n = value as? NSNumber,
              n == 0 || n == 1 else { throw Failure.unsupported }
        return n == 1
    }

    private static func attr(_ el: AXUIElement, _ key: String) throws -> CFTypeRef {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success,
              let value else { throw Failure.unsupported }
        return value
    }
    private static func handle(_ value: CFTypeRef) throws -> AXUIElement {
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw Failure.unsupported }
        return value as! AXUIElement
    }
    private static func role(_ el: AXUIElement) throws -> String {
        guard let role = try attr(el,"AXRole") as? String else { throw Failure.unsupported }
        return role
    }

    // Only the already authorized row's single child and optional cell label
    // are pinned. TargetAccessibility separately validates their visible text.
    private static func path(_ el: AXUIElement) throws -> [Handle] {
        var ids = [Handle(value:el)], node = el
        while true {
            var raw: CFTypeRef?
            let status = AXUIElementCopyAttributeValue(node, "AXChildren" as CFString, &raw)
            if status == .attributeUnsupported || status == .noValue { return ids }
            guard status == .success, let children = raw as? NSArray,
                  children.count <= 1 else { throw Failure.unsupported }
            guard let only = children.firstObject else { return ids }
            guard ids.count < 3 else { throw Failure.unsupported }
            node = try handle(only as CFTypeRef)
            ids.append(Handle(value:node))
        }
    }

    public static func read(application app: AXUIElement, window: AXUIElement,
                            controls: [AXUIElement], bounds: CGRect, width: Int, height: Int,
                            authority: UInt64, version: UInt64, isCurrent: () -> Bool) throws -> Snapshot {
        func scan() throws -> State<Handle> {
            let targets = try TargetAccessibility.read(application:app, window:window,
                controls:controls, bounds:bounds, width:width, height:height, isCurrent:isCurrent)
            guard isCurrent(), controls.count >= 2 else { throw Failure.unstable }
            let first = controls[0], kind = try role(first)
            let group = try handle(attr(first,"AXParent"))
            var appID: pid_t = 0, groupID: pid_t = 0
            guard AXUIElementGetPid(app,&appID) == .success, appID > 0,
                  AXUIElementGetPid(group,&groupID) == .success, appID == groupID,
                  try CFEqual(attr(group,"AXWindow"),window) else { throw Failure.unstable }
            let container = try role(group)
            guard (kind == "AXRadioButton" && container == "AXRadioGroup") ||
                  (kind == "AXRow" && ["AXTable","AXList"].contains(container)) else {
                throw Failure.unsupported
            }
            // Neither a visible subset nor a reordered list is sufficient.
            let members = container == "AXTable" ? "AXRows" : "AXChildren"
            var count: CFIndex = 0
            guard AXUIElementGetAttributeValueCount(group, members as CFString, &count) == .success,
                  count == controls.count, let list = try attr(group,members) as? NSArray,
                  list.count == count else { throw Failure.unsupported }
            var paths = [[Handle]](), selected = [Bool]()
            for (i, el) in controls.enumerated() {
                guard isCurrent(), try CFEqual(handle(list[i] as CFTypeRef),el),
                      try CFEqual(attr(el,"AXParent"),group), try role(el) == kind
                else { throw Failure.unstable }
                let key = kind == "AXRow" ? "AXSelected" : "AXValue"
                selected.append(try decode(attr(el,key),role:kind))
                paths.append(try path(el))
            }
            return try State(authority:authority, version:version, owner:[app,window,group].map(Handle.init),
                             paths:paths, role:kind, bounds:bounds, width:width, height:height,
                             targets:targets, selected:selected)
        }
        let state = try scan()
        guard isCurrent(), try scan() == state, isCurrent() else { throw Failure.unstable }
        return Snapshot(state:state)
    }

    // Only empty -> one selected target is supported. Never treat a readback
    // of the existing selection or multiple interactions as a fresh success.
    public static func confirm(before: Snapshot, after: Snapshot, target: Target) throws -> Target {
        try before.state.confirm(after.state, target:target)
    }
}
