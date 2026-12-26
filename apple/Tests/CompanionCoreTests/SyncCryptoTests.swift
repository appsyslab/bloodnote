import XCTest
@testable import CompanionCore
@testable import CompanionSync

final class SyncCryptoTests: XCTestCase {
    func testAESGCMRoundTripWithPassphrase() throws {
        let box = CryptoBox(passphrase: "correct-horse-battery-staple", spaceId: "personal")
        let note = Note(id: "n-secret", title: "Secret", bodyMd: "Top secret checklist", hlc: "2026-12-26T06:00:00Z#0001#mac")
        let delta = DeltaEnvelope(hlc: note.hlc, entries: [.note(note)])

        let encrypted = try box.encryptJSON(delta)
        XCTAssertEqual(encrypted.version, 1)
        XCTAssertFalse(encrypted.ciphertext.isEmpty)
        XCTAssertFalse(encrypted.nonce.isEmpty)

        let decrypted = try box.decryptJSON(DeltaEnvelope.self, from: encrypted)
        XCTAssertEqual(decrypted, delta)
    }

    func testAESGCMFailsWithWrongPassphrase() throws {
        let sender = CryptoBox(passphrase: "pass-one", spaceId: "space-1")
        let attacker = CryptoBox(passphrase: "pass-two", spaceId: "space-1")

        let encrypted = try sender.encrypt(Data("hello bloodnote".utf8))
        XCTAssertThrowsError(try attacker.decrypt(encrypted))
    }

    func testSyncPushRequestMatchesContractKeys() throws {
        let req = SyncDeltaPushRequest(
            deviceId: "mac-01",
            hlc: "2026-12-26T06:00:00Z#0001#mac-01",
            ciphertext: "YWJj",
            nonce: "ZGVm",
            version: 1
        )
        let data = try JSONEncoder().encode(req)
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(obj["device_id"] as? String, "mac-01")
        XCTAssertEqual(obj["hlc"] as? String, "2026-12-26T06:00:00Z#0001#mac-01")
        XCTAssertEqual(obj["ciphertext"] as? String, "YWJj")
        XCTAssertEqual(obj["nonce"] as? String, "ZGVm")
        XCTAssertEqual(obj["version"] as? Int, 1)
    }
}
