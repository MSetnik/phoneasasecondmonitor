import Foundation
import Network
import Darwin

struct Request {
    let method: String
    let path: String
    let headers: [String: String]
    let peer: String
    let body: Data
}

struct Reply {
    var status = 200
    var type = "text/plain; charset=utf-8"
    var data = Data()
    var cursor: String?
    var frame: UInt64?
    var touchGrant: String?
    var demoSeconds: Int?

    static func text(_ value: String, _ status: Int = 200) -> Reply {
        Reply(status: status, data: Data(value.utf8))
    }
}

// Bind one physical LAN interface. Do not serve on VPNs or every network adapter.
func lanAddress() -> String? {
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0, let head else { return nil }
    defer { freeifaddrs(head) }
    var choices = [(String, String)]()
    var item: UnsafeMutablePointer<ifaddrs>? = head
    while let current = item {
        let entry = current.pointee
        item = entry.ifa_next
        guard let address = entry.ifa_addr, address.pointee.sa_family == AF_INET,
              entry.ifa_flags & UInt32(IFF_UP) != 0 else { continue }
        let interface = String(cString: entry.ifa_name)
        guard interface.range(of: "^en[0-9]+$", options: .regularExpression) != nil else { continue }
        var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(address, socklen_t(address.pointee.sa_len), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 {
            choices.append((interface, String(cString: name)))
        }
    }
    return choices.sorted { $0.0.localizedStandardCompare($1.0) == .orderedAscending }.first?.1
}

// All requests and session transitions run on the main queue. JPEG encoding has its own queue.
final class LocalServer {
    private let listener: NWListener
    private var clients = [ObjectIdentifier: NWConnection]()
    var route: ((Request) -> Reply)?
    var onReady: ((UInt16) -> Void)?
    var onFailure: ((NWError) -> Void)?

    init(address: String, port: UInt16 = 0) throws {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let parameters = NWParameters(tls: nil, tcp: tcp)
        parameters.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(address), port: NWEndpoint.Port(rawValue: port)!)
        listener = try NWListener(using: parameters)
    }

    func start() {
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                if let port = self.listener.port { self.onReady?(port.rawValue) }
            case .failed(let error):
                self.onFailure?(error)
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] client in
            guard let self, self.clients.count < 24 else { client.cancel(); return }
            self.clients[ObjectIdentifier(client)] = client
            client.stateUpdateHandler = { [weak self, weak client] state in
                guard let client else { return }
                switch state {
                case .failed, .cancelled:
                    self?.clients.removeValue(forKey: ObjectIdentifier(client))
                    client.cancel()
                default: break
                }
            }
            client.start(queue: .main)
            self.readRequest(client)
        }
        listener.start(queue: .main)
    }

    func stop() {
        listener.cancel()
        for client in clients.values { client.cancel() }
        clients.removeAll()
    }

    private func readRequest(_ client: NWConnection) {
        let timeout = DispatchWorkItem { [weak client] in client?.cancel() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
        receiveHeader(client, prefix: Data(), timeout: timeout)
    }

    private func receiveHeader(_ client: NWConnection, prefix: Data, timeout: DispatchWorkItem) {
        client.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, done, error in
            guard let self, let data, error == nil else { timeout.cancel(); client.cancel(); return }
            var bytes = prefix
            bytes.append(data)
            let end = Data([13, 10, 13, 10])
            guard let boundary = bytes.range(of: end) else {
                if done || bytes.count > 8192 { timeout.cancel(); client.cancel(); return }
                self.receiveHeader(client, prefix: bytes, timeout: timeout)
                return
            }
            guard boundary.upperBound <= 8192,
                  let raw = String(data: bytes[..<boundary.lowerBound], encoding: .utf8) else { client.cancel(); return }
            let lines = raw.components(separatedBy: "\r\n")
            let parts = lines[0].split(separator: " ")
            guard parts.count == 3, parts[2] == "HTTP/1.1" else { client.cancel(); return }
            var headers = [String: String]()
            for line in lines.dropFirst() {
                guard let colon = line.firstIndex(of: ":") else { client.cancel(); return }
                let name = line[..<colon].lowercased()
                guard headers[name] == nil else { client.cancel(); return }
                headers[name] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            let method = String(parts[0]), path = String(parts[1])
            let bodyLimits = ["/video-answer": 65536, "/touch": 1024, "/keyboard": 32768,
                              "/video-latency-step": 39, "/video-latency-end": 36]
            let maximumBody = method == "POST" ? (bodyLimits[path] ?? 0) : 0
            guard headers["transfer-encoding"] == nil, let length = Int(headers["content-length"] ?? "0"),
                  (0...maximumBody).contains(length) else { timeout.cancel(); client.cancel(); return }
            let initial = Data(bytes[boundary.upperBound...])
            guard initial.count <= length else { timeout.cancel(); client.cancel(); return }
            let close = done || headers["connection"]?.lowercased() == "close"
            let peer: String
            if case let .hostPort(host, _) = client.endpoint { peer = "\(host)" } else { peer = "Local device" }
            func respond(_ body: Data) {
                timeout.cancel()
                let request = Request(method: method, path: path, headers: headers, peer: peer, body: body)
                self.respond(to: request, client: client, close: close)
            }
            if initial.count == length { respond(initial); return }
            guard !done else { timeout.cancel(); client.cancel(); return }
            let missing = length - initial.count
            client.receive(minimumIncompleteLength: missing, maximumLength: missing) { rest, _, _, error in
                guard error == nil, let rest, rest.count == missing else { timeout.cancel(); client.cancel(); return }
                respond(initial + rest)
            }
        }
    }

    private func respond(to request: Request, client: NWConnection, close: Bool) {
        let reply = self.route?(request) ?? .text("Connection closed.", 503)
        let connectionHeader = close ? "close" : "keep-alive"
        var header = "HTTP/1.1 \(reply.status) \(HTTPURLResponse.localizedString(forStatusCode: reply.status))\r\nContent-Type: \(reply.type)\r\nContent-Length: \(reply.data.count)\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nConnection: \(connectionHeader)\r\n"
        if let cursor = reply.cursor { header += "X-Cursor: \(cursor)\r\n" }
        if let frame = reply.frame { header += "X-Frame: \(frame)\r\n" }
        if let grant = reply.touchGrant { header += "X-Touch-Grant: \(grant)\r\n" }
        if let seconds = reply.demoSeconds { header += "X-Demo-Remaining: \(seconds)\r\n" }
        var response = Data((header + "\r\n").utf8)
        response.append(reply.data)
        client.send(content: response, completion: .contentProcessed { [weak self] error in
            if error != nil || close { client.cancel() } else { self?.readRequest(client) }
        })
    }
}
