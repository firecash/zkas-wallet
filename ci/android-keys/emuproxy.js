// keyaudit: the emulator's ONLY way out: CONNECT/HTTP proxy that allows host loopback and refuses everything else.
const http = require("http"), net = require("net");
const PORT = +(process.argv[2] || 7897);
const local = (h) => /^(10\.0\.2\.2|127\.0\.0\.1|localhost)$/i.test(h);
let blocked = 0; setInterval(() => { if (blocked) { console.log(new Date().toISOString(), "BLOCKED x" + blocked); blocked = 0; } }, 30000);
const srv = http.createServer((req, res) => {
  let host = ""; try { host = new URL(req.url).hostname; } catch (e) { host = (req.headers.host || "").split(":")[0]; }
  if (!local(host)) { blocked++; res.writeHead(403); return res.end("blocked"); }
  const u = new URL(req.url); const r = http.request({ host: "127.0.0.1", port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers }, (rr) => { res.writeHead(rr.statusCode, rr.headers); rr.pipe(res); });
  r.on("error", () => { res.writeHead(502); res.end(); }); req.pipe(r);
});
srv.on("connect", (req, sock, head) => {
  const [host, port] = req.url.split(":");
  if (!local(host)) { blocked++; sock.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
  const up = net.connect(+port, "127.0.0.1", () => { sock.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head && head.length) up.write(head); up.pipe(sock); sock.pipe(up); });
  up.on("error", () => sock.destroy()); sock.on("error", () => up.destroy());
});
srv.listen(PORT, "127.0.0.1", () => console.log("emu proxy on", PORT));
