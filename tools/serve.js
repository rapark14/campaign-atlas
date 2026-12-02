// Serves the tools folder on http://localhost:4173 so the test pages can be opened in a browser.
//   node tools/serve.js
const http = require("http");
const fs = require("fs");
const path = require("path");
http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(req.url.split("?")[0])) || "gm-test.html";
  fs.readFile(path.join(__dirname, name), (err, buf) => {
    if ( err ) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": name.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream", "Cache-Control": "no-store" });
    res.end(buf);
  });
}).listen(4173, () => console.log("http://localhost:4173/gm-test.html  and  /player-test.html"));
