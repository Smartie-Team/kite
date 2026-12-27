import CommonCrypto
import CryptoKit
import Foundation

/// Reads one message of an encrypted chat, given the key Kite saved for it. It can't write, and it keeps nothing.
/// The format is described in https://gitlab.matrix.org/matrix-org/olm/-/blob/master/docs/megolm.md
enum Megolm {
    /// - Parameters:
    ///   - key: an exported session: version, index, 128 bytes of ratchet, and the sender's signing key.
    static func decrypt(_ ciphertext: String, key: String) -> Data? {
        guard let message = data(base64: ciphertext), let session = data(base64: key), session.count == 165, session[0] == 1,
              message.count > 73, message[0] == 3 else { return nil }
        let signed = message.prefix(message.count - 64)
        guard let sender = try? Curve25519.Signing.PublicKey(rawRepresentation: session.suffix(32)),
              sender.isValidSignature(message.suffix(64), for: signed) else { return nil }
        let body = signed.dropLast(8)
        guard let (index, encrypted) = fields(body.dropFirst()) else { return nil }

        let first = session[1..<5].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
        guard index >= first else { return nil }
        let ratchet = advance((0..<4).map { Data(session[(5 + $0 * 32)..<(37 + $0 * 32)]) }, from: first, to: index)
        let keys = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ratchet.reduce(Data(), +)), info: Data("MEGOLM_KEYS".utf8), outputByteCount: 80)
            .withUnsafeBytes { Data($0) }
        let mac = Data(HMAC<SHA256>.authenticationCode(for: body, using: SymmetricKey(data: keys[32..<64])))
        guard mac.prefix(8).elementsEqual(signed.suffix(8)) else { return nil }
        return aes(Data(encrypted), key: Data(keys[0..<32]), iv: Data(keys[64..<80]))
    }

    /// Four parts, each turning 256 times slower than the next, so skipping ahead is quick.
    private static func advance(_ start: [Data], from: UInt32, to: UInt32) -> [Data] {
        var parts = start
        var counter = from
        func hash(_ source: Int, into target: Int) {
            parts[target] = Data(HMAC<SHA256>.authenticationCode(for: [UInt8(target)], using: SymmetricKey(data: parts[source])))
        }
        for j in 0..<4 {
            let shift = UInt32((3 - j) * 8)
            var steps = ((to >> shift) &- (counter >> shift)) & 0xff
            if steps == 0 {
                if to >= counter { continue }
                steps = 0x100
            }
            while steps > 1 {
                hash(j, into: j)
                steps -= 1
            }
            for k in stride(from: 3, through: j, by: -1) { hash(j, into: k) }
            counter = to & (UInt32.max << shift)
        }
        return parts
    }

    /// The message index and the encrypted text, from their protobuf fields.
    private static func fields(_ input: Data) -> (UInt32, Data)? {
        let bytes = [UInt8](input)
        var at = 0
        func number() -> Int? {
            var value = 0
            for shift in stride(from: 0, to: 35, by: 7) {
                guard at < bytes.count else { return nil }
                let b = bytes[at]
                at += 1
                value |= Int(b & 0x7f) << shift
                if b < 0x80 { return value }
            }
            return nil
        }
        var index: UInt32?
        var text: Data?
        while at < bytes.count {
            guard let tag = number(), let value = number() else { return nil }
            if tag & 7 == 0 {
                if tag == 0x08 { index = UInt32(exactly: value) }
            } else if tag & 7 == 2, value <= bytes.count - at {
                if tag == 0x12 { text = Data(bytes[at..<(at + value)]) }
                at += value
            } else {
                return nil
            }
        }
        guard let index, let text else { return nil }
        return (index, text)
    }

    private static func aes(_ input: Data, key: Data, iv: Data) -> Data? {
        var output = [UInt8](repeating: 0, count: input.count + kCCBlockSizeAES128)
        var length = 0
        let status = CCCrypt(CCOperation(kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                             [UInt8](key), key.count, [UInt8](iv), [UInt8](input), input.count, &output, output.count, &length)
        return status == kCCSuccess ? Data(output.prefix(length)) : nil
    }

    /// Matrix leaves out the padding.
    static func data(base64 s: String) -> Data? {
        Data(base64Encoded: s.padding(toLength: (s.count + 3) / 4 * 4, withPad: "=", startingAt: 0))
    }
}
