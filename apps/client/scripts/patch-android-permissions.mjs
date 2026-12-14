import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(
  __dirname,
  "../src-tauri/gen/android/app/src/main/AndroidManifest.xml"
);

if (!fs.existsSync(manifestPath)) {
  console.log("[Team Talk Android] Android project not initialized yet. Run `pnpm tauri:android:init` first.");
  process.exit(0);
}

let xml = fs.readFileSync(manifestPath, "utf-8");

const requiredPermissions = [
  "android.permission.INTERNET",
  "android.permission.RECORD_AUDIO",
  "android.permission.MODIFY_AUDIO_SETTINGS",
  "android.permission.WAKE_LOCK",
  "android.permission.BLUETOOTH",
  "android.permission.BLUETOOTH_CONNECT",
];

const missingTags = requiredPermissions
  .filter((perm) => !xml.includes(perm))
  .map((perm) => `    <uses-permission android:name="${perm}" />`)
  .join("\n");

if (missingTags) {
  xml = xml.replace("<application", `${missingTags}\n\n    <application`);
  fs.writeFileSync(manifestPath, xml, "utf-8");
  console.log("[Team Talk Android] Patched AndroidManifest.xml with WebRTC voice permissions.");
} else {
  console.log("[Team Talk Android] AndroidManifest.xml already has all WebRTC voice permissions.");
}
