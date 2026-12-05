import { dirname, join } from "node:path";

// Windows .cmd launchers cannot be executed by execFile without a shell.
// Node's Windows distribution includes npm here; invoke its JS entry directly
// so paths and arguments stay separate and do not need shell escaping.
export function npmCommand(args) {
  return process.platform === "win32"
    ? [process.execPath, [join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args]]
    : ["npm", args];
}
