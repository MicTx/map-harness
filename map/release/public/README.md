# Map Harness

English | [中文](README.zh.md)

Map Harness is a self-hosted map agent. Describe a task in the chat on the left. The agent chooses tools to move the view, draw features and adjust layers on the map on the right.

## Check your download

Check the assets on the [Releases page](https://github.com/MicTx/map-harness/releases). A source-only release requires a [source build](https://github.com/MicTx/map-harness#run-from-source). Follow the steps below for a release that includes `web-service-release.json` and a matching service archive.

1. Match the operating system and CPU of the service host. The browser can run on a different platform. Use only targets listed in the manifest with an attached archive. Linux packages use GNU libc.
2. Check the archive’s SHA-256 against `SHASUMS256.txt` before extracting it. Stop if the values differ.
3. Run `start-web.cmd` on Windows or `./start-web.sh` on macOS or Linux. Follow the credential prompts and open the URL the launcher prints.

No Node.js, npm or Python installation is required for a prebuilt service package. Windows requires Windows PowerShell. Only managed distributions include the per-user `install-map.*` and `uninstall-map.*` scripts.

## Your first session

Read the [safety guide](https://github.com/MicTx/map-harness/blob/main/SAFETY.md). Add an empty folder as a workspace, configure a model and ask “Use the offline place list to find Urumqi and move the map there.” The list gives approximate positions.

Bring your own API key for DeepSeek. Model and online map providers may receive data from requests. Start with the [synthetic site selection example](https://github.com/MicTx/map-harness/tree/main/map/docs/first-analysis). Keep business locations, workspace snapshots and credentials out of issue reports.

## Data and upgrades

Stable releases keep sessions, credentials and map resources in `~/.map-harness`, separate from DeepSeek Harness. Override the location with `MAPHARNESS_HOME`. Back up the directory before upgrading. Use `manage import` to copy selected sessions and map resources from a previous shared installation while retaining the originals.

## License

Map Harness uses [PolyForm Noncommercial 1.0.0](https://github.com/MicTx/map-harness/blob/main/LICENSE). Commercial use requires separate written permission. Earlier releases retain their supplied licenses. Bundled DeepSeek Harness code retains its MIT license. See [third-party notices](https://github.com/MicTx/map-harness/blob/main/THIRD_PARTY_NOTICES.md) for third-party licenses and required source offers.
