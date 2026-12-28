# DualSCP

A dual-pane SFTP client and SSH terminal for macOS that can import and export WinSCP sites.

WinSCP has no Mac version. DualSCP is for people who move to a Mac and want to keep their WinSCP sites, saved passwords and PuTTY keys.

> **Status:** early release (0.1.0). It is tested against OpenSSH. Keep a backup of anything important.

## Features

- **File transfer:** local and server panes side by side, drag and drop (including from Finder), whole folders, progress, cancel, and a prompt before overwriting
- **SSH terminal:** opens on the same connection as your files, or on its own
- **WinSCP import:** sites, folders, saved passwords and key passphrases from a `WinSCP.ini`
- **WinSCP export:** writes a `WinSCP.ini`, and leaves passwords out unless you ask for them
- **PuTTY keys:** `.ppk` v2 and v3 (RSA, ECDSA, Ed25519) work directly, with no conversion
- **Logins:** password, key file, SSH agent, and servers that ask for a one-time code
- **Tabs, reconnect, light and dark mode**

## Install

There is no ready-made download yet, so build it from source. You need macOS and [Node.js](https://nodejs.org) 22.12 or newer.

```sh
git clone https://github.com/thanhtutoo/dualscp.git
cd dualscp
npm install
npm run dist
```

Open the `.dmg` in `dist/` and drag DualSCP to Applications. The build matches your Mac's processor.

The app is not notarized by Apple. If you copy the `.dmg` to another Mac, macOS will warn before opening it.

## Move your sites from WinSCP

1. On Windows, open the WinSCP Login window and choose **Tools > Export/Backup Configuration**.
2. Copy the `.ini` file and any `.ppk` key files to your Mac. **Keep the `.ini` private:** without a master password, anyone who has it can recover your saved passwords.
3. In DualSCP, choose **Import WinSCP…** and pick the `.ini` file.
4. If your sites use keys, choose **Link key files…** and pick the folder that holds them.

Good to know:

- Passwords protected by a WinSCP **master password** are not imported. Turn the master password off in WinSCP before exporting, or type the passwords into DualSCP.
- Sites that already exist in DualSCP are left unchanged.
- **Restoring an exported file in WinSCP replaces its whole configuration.** Back up WinSCP first.

## Not supported yet

- FTP, WebDAV and S3 sites (skipped on import)
- Proxies and SSH tunnels (the settings are kept for export, but not used)
- Folder sync and editing remote files in place
- Resuming an interrupted transfer

## Security

- Saved passwords are encrypted with a key held in the macOS Keychain. They are never passed back to the interface.
- A new server's fingerprint must be accepted once. If it changes later, DualSCP warns you before logging in.
- Downloads are written to a temporary file first, so a failed one does not damage an existing file.
- The app has no analytics, and connects only to the servers you choose.

Your data is in `~/Library/Application Support/DualSCP/`: `sites.json` holds sites and encrypted passwords, `known-hosts.json` holds trusted fingerprints.

Found a security problem? Please don't include real passwords, keys or `WinSCP.ini` files in an issue.

## Development

```sh
npm run dev        # run the app with live reload
npm test           # unit tests, and end-to-end tests against a temporary local sshd
npm run typecheck
```

The `.ppk` tests use PuTTYgen (`brew install putty`) and are skipped if it is missing.

Built with Electron, React, TypeScript, [ssh2](https://github.com/mscdex/ssh2) and [xterm.js](https://xtermjs.org).

| Path | What it does |
|---|---|
| `src/main/winscp.ts` | WinSCP.ini format and password scrambling |
| `src/main/ppk.ts` | PuTTY key to OpenSSH conversion |
| `src/main/connection.ts` | SSH login, SFTP operations and shell |
| `src/main/transfers.ts` | Upload and download queue |
| `src/main/sites.ts`, `src/main/hostKeys.ts` | Saved sites and server identity checks |
| `src/preload/`, `src/shared/types.ts` | The only API the interface can call |
| `src/renderer/` | React interface |

Bug reports and pull requests are welcome. Please run `npm run typecheck` and `npm test` before opening a pull request.

## License

[GPL-3.0](LICENSE). The WinSCP file format support was written by following the [WinSCP](https://github.com/winscp/winscp) source code.

DualSCP is an independent project. It is not affiliated with or endorsed by WinSCP or PuTTY.
