# FTClient OTA Release

This server exposes the OTA endpoints used by deployed FTClient devices:

- `GET /api/v1/check-update?type=flash`
- `GET /api/v1/check-update?type=spiffs`
- `GET /api/v1/update?type=flash`
- `GET /api/v1/update?type=spiffs`

Devices check for updates periodically while connected to Wi-Fi. The current
firmware version and model are sent in the query string. The server compares
those values against the update maps in `src/App.js`.

## Firmware Release Steps

1. Follow the **Release checklist** in FTClient's `README.md` up to its
   publishing step. The version comes from the git tag, so don't edit `VERSION`
   in `FTconfig.h`.
2. Use only the images from that tagged build, where every model printed a plain
   `X.Y.Z`. Never publish a build with anything after the number (such as
   `-7-gb147dc3` or `-dirty`). Each PlatformIO env is named like the `MODEL`
   string its current firmware reports as `hw=`, which is its key in
   `firmwareUpdates`.

3. Copy each built firmware into this repo's update folder with a versioned name:

   ```sh
   cp /Users/matthewcarrig/Documents/GitHub/FTClient/FerryTempoClient/.pio/build/<MODEL>/firmware.bin \
     /Users/matthewcarrig/Documents/GitHub/FTServer/src/updates/FTC_<MODEL>_<version>_<date>.bin
   ```

4. In `src/App.js`, list every version that should update to the new artifact,
   under the model name those clocks report. Check the device dashboard: versions
   must match exactly, so `2.2.0` doesn't cover a bench build like
   `2.2.0-7-gb147dc3`. Remember the version released last time.

   - **Never list 1.2.7.** Its firmware can't download over HTTPS, so it would
     send its hands home and fail about once an hour. Update it over USB. Don't
     list any other 1.x version without checking its download code first.
   - **If a 2.0.0 clock never updates,** it may be a build from before FTClient
     `2fdc42e` (2026-04-13), which has the same bug. Update it over USB.

   ```js
   const firmwareUpdates = {
     "PointsOfSail_8M" : {
       "2.0.0": "FTC_PointsOfSail_8M_2.1.0_2026_11_06.bin",
       "2.0.1": "FTC_PointsOfSail_8M_2.1.0_2026_11_06.bin",
     }
   };
   ```

   **Renamed models:** clocks keep reporting their old `MODEL` name until they
   install firmware that carries the new one. Keep the old key, map it to the
   new model's firmware, and keep it until no clock reports the old name. FTClient
   2.2.0 renamed `PorthoroleWPCC` → `Porthorole_4M_WPCC`,
   `PorthoroleWPCCinvert` → `Porthorole_4M_WPCC_Invert`, and `SPEEDBOAT` →
   `SpeedBoats_4M`. Clocks on 2.2.0 or later report the new names, so add keys
   for those too; with only the old keys, they're never offered an update.

5. Run `npm test` and `npm run lint`. They don't check the update table or the
   files it names, so check each file name against `src/updates` yourself.
6. Commit and deploy FTServer.
7. Check the live download for each model and one of its listed versions. `cmp`
   prints nothing when the files match:

   ```sh
   curl -fsS -o /tmp/ota.bin "https://ftserver-4fqq.onrender.com/api/v1/update?type=flash&flashVersion=<old version>&hw=<MODEL>"
   cmp /tmp/ota.bin src/updates/<file>
   ```

8. Over the next few hours, check on the dashboard that clocks move to the new
   version.

## SPIFFS Release Steps

Use a SPIFFS OTA release only when FerryTempo's setup page changes: files under
`FTClient/FerryTempoClient/data` or the shared `FTClient/MAUtils/setup-web`. The
build script writes the current filesystem version to `fs_version.txt`. Build it
from the release tag too.

1. Build the filesystem image from the FTClient repo:

   ```sh
   cd /Users/matthewcarrig/Documents/GitHub/FTClient/FerryTempoClient
   ~/.platformio/penv/bin/pio run -e PointsOfSail_8M -t buildfs
   ```

2. Copy `.pio/build/PointsOfSail_8M/spiffs.bin` into `FTServer/src/updates` with
   a versioned name. The image is the same for every FerryTempo model. Never
   offer it to Bluebird (`BBV`), which has its own setup page.
3. Add the deployed source SPIFFS versions to `spiffsUpdates` in `src/App.js`,
   under each model that should get the image.
4. Run tests, commit, and deploy FTServer.

## Field Behavior

- Devices check approximately hourly while connected.
- During OTA, all four nav lamps pulse together.
- A device already on the target version should not be added to the source
  version map, or it will repeatedly see the same update.
