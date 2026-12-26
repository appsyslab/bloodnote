import SwiftUI
import CompanionCore
import CompanionPersistence
#if os(macOS)
import AppKit

final class BloodnoteAppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate()
    }
}
#endif

@main
struct BloodnoteApp: App {
    #if os(macOS)
    @NSApplicationDelegateAdaptor(BloodnoteAppDelegate.self) private var appDelegate
    #endif

    @State private var store: CompanionStore = {
        let path = SQLiteStorageAdapter.defaultApplicationSupportPath()
        let storage = try? SQLiteStorageAdapter(path: path)
        return CompanionStore(storage: storage)
    }()

    var body: some Scene {
        WindowGroup("Bloodnote") {
            RootSplitView(store: store)
                .task {
                    await store.bootstrap()
                }
        }
        #if os(macOS)
        .defaultSize(width: 1120, height: 720)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Note") {
                    Task { await store.createNote() }
                }
                .keyboardShortcut("n", modifiers: .command)
            }
        }
        #endif
    }
}
