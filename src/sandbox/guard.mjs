// Loaded with --import before any test file in the sandbox. Node 24 has no network permission, so
// this blocks the common ways out (fetch, TCP/TLS sockets, UDP, DNS). It stops accidents in
// model-written code; it is not a security boundary. Where the OS allows it, the runner also starts
// the process in an empty network namespace (unshare -rn), which is.
import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";

const deny = () => {
  throw new Error("Network access is disabled in the patchcrew sandbox.");
};

globalThis.fetch = deny;
globalThis.WebSocket = class {
  constructor() {
    deny();
  }
};
net.Socket.prototype.connect = deny;
dgram.Socket.prototype.send = deny;
dns.lookup = deny;
dns.resolve = deny;
dns.promises.lookup = deny;
dns.promises.resolve = deny;
