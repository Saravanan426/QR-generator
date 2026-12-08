const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "www");

const FILES_TO_COPY = [
  "index.html",
  "login.html",
  "styles.css",
  "app.js",
  "login.js",
  "config.js",
  "manifest.json",
  "sw.js",
];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const file of FILES_TO_COPY) {
  fs.copyFileSync(path.join(rootDir, file), path.join(outDir, file));
}

fs.cpSync(path.join(rootDir, "icons"), path.join(outDir, "icons"), { recursive: true });
console.log("Prepared Capacitor web assets in www/");
