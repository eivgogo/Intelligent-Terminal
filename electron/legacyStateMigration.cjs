"use strict";

/**
 * One-time rename of Intelligent Terminal's hidden per-user state folder.
 *
 * Older builds kept `~/.netcatty` (SSH keys, temp fallback). Renaming it on
 * first use keeps that data after the product rename instead of silently
 * starting from an empty folder.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const HOME_STATE_DIR_NAME = ".intelligent-terminal";
const LEGACY_HOME_STATE_DIR_NAME = ".netcatty";

/**
 * Rename `~/.netcatty` to `~/.intelligent-terminal` when the new folder does
 * not exist yet. Best effort: a cross-device move, a permission error or a
 * concurrent launch just leaves the legacy folder untouched.
 *
 * @returns {boolean} true when the folder was renamed by this call.
 */
function migrateLegacyHomeStateDir({ homeDir = os.homedir(), fsModule = fs } = {}) {
  try {
    const nextDir = path.join(homeDir, HOME_STATE_DIR_NAME);
    const legacyDir = path.join(homeDir, LEGACY_HOME_STATE_DIR_NAME);
    if (fsModule.existsSync(nextDir) || !fsModule.existsSync(legacyDir)) return false;
    const stat = fsModule.lstatSync(legacyDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return false;
    fsModule.renameSync(legacyDir, nextDir);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  HOME_STATE_DIR_NAME,
  LEGACY_HOME_STATE_DIR_NAME,
  migrateLegacyHomeStateDir,
};
