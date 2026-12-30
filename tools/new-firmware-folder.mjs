// Makes the folder the server offers under Server > Install firmware, from a finished ESP-IDF build:
//   node tools/new-firmware-folder.mjs <build folder> <new folder> --board heltec-v4.2 --version 1.0.0-dev --build 14fbc00b --name "MeshTrail for Heltec V4.2"
// It only reads the build folder. Copy the new folder to /var/lib/trail-server/firmware on the server (see deploy/app/README.md).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SECTOR = 4096, MB = 1048576;

export function makeFirmwareFolder(from, to, { board, version, build, name, test = true, chip = "ESP32-S3", megabytes = 16 }) {
  const id = path.basename(to);
  if (!/^[a-z0-9][a-z0-9.-]{0,63}$/.test(id)) throw new Error("the new folder's name may only have small letters, digits, dots and dashes");
  if (![board, version, build, name].every(Boolean)) throw new Error("give --board, --version, --build and --name");
  if (fs.existsSync(to)) throw new Error("there is already a " + to);
  const [flags, ...lines] = fs.readFileSync(path.join(from, "flash_args"), "utf8").trim().split(/\r?\n/), settings = flags.replace(/--flash_/g, "--flash-"); // older ESP-IDF writes underscores
  if (!settings.includes(`--flash-size ${megabytes}MB`)) throw new Error(`the build is not for ${megabytes} MB: ${settings}`);
  const parts = lines.map(line => {
    const [address, file] = line.trim().split(/\s+/), bytes = fs.readFileSync(path.join(from, file));
    return { file: path.basename(file), address: Number(address), size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
  }).sort((a, b) => a.address - b.address);
  let end = 0;
  for (const p of parts) {
    if (!(p.address >= end) || p.address % SECTOR || p.address + p.size > megabytes * MB || !p.size) throw new Error(`${p.file} does not fit at 0x${p.address.toString(16)}`);
    end = p.address + p.size;
  }
  if (new Set(parts.map(p => p.file)).size !== parts.length) throw new Error("two parts have the same name");
  // The page writes the files as they are, so the bootloader must already carry the flash settings of flash_args.
  const [first] = parts, modes = { qio: 0, qout: 1, dio: 2, dout: 3 }, speeds = { "80m": 0xf, "40m": 0, "26m": 1, "20m": 2 }, sizes = { 4: 2, 8: 3, 16: 4, 32: 5 };
  const want = what => settings.match(new RegExp(`--flash-${what} (\\S+)`))?.[1];
  if (first.address !== 0 || first.bytes[0] !== 0xe9) throw new Error("no ESP32-S3 bootloader at address 0");
  if (first.bytes[2] !== modes[want("mode")] || first.bytes[3] !== (sizes[megabytes] << 4 | speeds[want("freq")])) throw new Error("the bootloader has other flash settings than flash_args");
  // The page compares what the board reports with --build, so a typing mistake would make every install look failed.
  const app = parts.find(p => p.size > 0x50 && p.bytes.readUInt32LE(0x20) === 0xabcd5432), says = app?.bytes.toString("latin1", 0x30, 0x50).split("\0")[0];
  if (!says?.includes(build)) throw new Error(`the app says it is version ${says ?? "unknown"}, not ${build}`);
  fs.mkdirSync(to, { recursive: true });
  for (const p of parts) fs.writeFileSync(path.join(to, p.file), p.bytes);
  const manifest = { format: 1, id, name, board, version, build, test, chip, flashMegabytes: megabytes, parts: parts.map(({ file, address, size, sha256 }) => ({ file, address, size, sha256 })) };
  fs.writeFileSync(path.join(to, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [from, to, ...rest] = process.argv.slice(2), options = {};
  for (let i = 0; i < rest.length; i += 2) options[rest[i].replace(/^--/, "")] = rest[i + 1];
  if (!from || !to) { console.error("usage: node tools/new-firmware-folder.mjs <build folder> <new folder> --board … --version … --build … --name …"); process.exit(2); }
  const made = makeFirmwareFolder(path.resolve(from), path.resolve(to), options);
  console.log(`${made.id}: ${made.parts.length} files, ${made.parts.reduce((sum, p) => sum + p.size, 0)} bytes`);
}
