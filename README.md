# FerryTempo Server

This is the [NodeJS](https://nodejs.org/) server providing data for the FerryTempo.  It fetches data from the WSDOT Traveler Information API, specifically the [ferry vessel location endpoint](https://www.wsdot.wa.gov/ferries/api/vessels/rest/help/operations/GetAllVesselLocations).  Then, it processes that ferry data into the FerryTempo data object format.  Finally, it provides HTTP endpoints for fetching ferry data on a per-route basis.

## Getting Started
If you'd like to run FTServer locally, follow these instructions:

1. Clone this repo (see [clone instructions](https://docs.github.com/en/repositories/creating-and-managing-repositories/cloning-a-repository)).
2. Install NodeJS (see [install instructions](https://nodejs.org)).
3. Run `npm i` to install the dependencies.
4. Create a `.env` file in the project root containing `WSDOT_API_KEY=<API KEY>` (ask a team member for the key).
5. Run `npm run dev` to start the server in development mode with hot reloading.
or
5. Run `npm run start` to start the server in production mode.

## Persistent state (Render disk)

The day's sailing logs, day averages and completed-departure metrics live in memory. To keep them
across deploys and restarts, attach a persistent disk and set:

- `STATE_DIR`: the disk's mount path, for example `/var/data`. The server restores
  `ftserver-state.json` from it at startup, saves it every minute, and saves it on shutdown (SIGTERM).
  When unset, state is kept in memory only.
- `NOTIFICATION_DB_PATH`: put the notification subscriptions on the same disk, for example
  `/var/data/notifications.sqlite`. Otherwise they're stored in the app directory, which a deploy
  replaces.

## Debug pages, health check and compression

- `DEBUG_PASSWORD`: the password for everything under `/debug` and for `/export` (HTTP basic auth,
  any user name). They show client IP addresses and raw feeds. On Render (where `RENDER` is set) they
  answer 503 until it is set; locally they stay open. Use a long random value.
- `/debug` lists the last 120 snapshots (10 minutes). Each one opens on its own as JSON, and they are
  kept gzipped in memory (`src/DebugSnapshots.js`). Never render many snapshots in one response: a page
  of all 120 restarted the server on 19 December 2026.
- `/healthz` is a cheap liveness check for Render's health check path. It answers 200 while the server
  runs, even when WSDOT is down, and reports `dataAgeSeconds`.
- Responses are gzipped for clients that ask, except device requests (`cid`, `view=device`, update
  checks, Gen 1), which FerryClocks can't inflate.
- `/robots.txt` disallows everything.

## Notification API limits

`/api/v1/notifications` has no auth: the app identifies itself by a `deviceId` it makes up. So that a
script can't fill the database, the server (`src/notifications/NotificationLimits.js`):

- refuses fields longer than a sane length (400)
- allows at most `NOTIFICATION_MAX_SUBSCRIPTIONS_PER_DEVICE` (100) active pings per device (429). A
  repeat of the same sailing replaces the earlier ping and doesn't count
- refuses new devices, subscriptions or Live Activities past whole-server caps (`NOTIFICATION_MAX_DEVICES`
  50,000, `NOTIFICATION_MAX_ACTIVE_SUBSCRIPTIONS` 200,000, `NOTIFICATION_MAX_OPEN_LIVE_ACTIVITIES` 20,000)
  with a 503, and logs a warning at most hourly
- prunes hourly: one-time pings a day after their sailing, cancelled pings after 30 days, sent-ping
  records after 14 days, Live Activities a day after their sailing (deleted a week after ending), and
  rejected push tokens after 90 days

Rate limiting belongs at Cloudflare (a rule on `/api/v1/notifications`, `/debug` and `/export`), not here:
clocks behind one NAT share an IP, so never rate limit `/api/v1/route`.

## Route alerts

The app's opt-in ROUTE Alerts toggle sends `PUT /api/v1/notifications/route-alerts` with `{deviceId, routeIds}`
(the whole list each time; empty turns them off). Each new route-only alert in a route's `RouteAlerts` is then
pushed once to that route's devices (`src/notifications/RouteAlertEvaluator.js`). Route-only means it names a
single route, as in the app; the Fauntleroy / Vashon / Southworth triangle counts as one. Alerts already showing
when a device opts in aren't sent. An alert gone for a day is new if it returns. Failed sends are retried each
minute for an hour.

## Device dashboard

`/debug/departures` lists the last 1,000 WSF departures as JSON, for tracing a late "departed": when WSF first reported
each one, when we received it and when our data showed it (`src/DepartureLog.js`; saved under `STATE_DIR`).

`/debug/wrong-way` lists WSF boats that moved away from the destination we showed, as JSON, for judging whether to
correct WSF's destination by a boat's movement: each one's `result` is `right`, `falseAlarm`, `missed` or `open`, out of
`crossings` watched (`src/WrongWayLog.js`; saved under `STATE_DIR`). It changes nothing that's served.

`/debug/devices` counts the devices (by `cid`) requesting route data. To show each device's
approximate location (usually the city) from its IP address, set `GEOIP_ENABLED=true`. The server
then downloads the free [DB-IP](https://db-ip.com) "IP to City Lite" database (about 60 MB to
download, roughly 130 MB in memory) and refreshes it monthly. It is saved in `GEOIP_DIR`, else
`STATE_DIR`, else `data/`. IP addresses are looked up on the server and never shown on the page.

## Route views (app vs. FerryClock)

`/api/v1/route/:routeId` serves two views of the same data:

- `view=full` (the default): every field, for the app and the website.
- `view=device`: only the fields FerryClock firmware reads, about 600 bytes instead of about
  20 KB. Clocks without PSRAM have roughly 60 KB of RAM left for an HTTPS request, so the
  response must stay small.

A request with `cid` and no `view` gets the device view, so clocks already in the field get it
without a firmware update. Unknown views return 400.

The device view is an **allowlist** (`DEVICE_BOAT_FIELDS` and `DEVICE_PORT_FIELDS` in
`src/RouteEndpointHelpers.js`): fields added for the app never reach clocks unless they're added
there. Add a field only together with a firmware release that reads it.

## Schema Documentation
We auto-generate schema documentation based on the JSON Schema. That documentation is [available in the /docs directory](https://github.com/FerryTempo/FTServer/blob/main/docs/README.md).

## Contributing
To help contribute to FTServer, please read and follow the guidelines in [Contributing.md](./docs/Contributing.md).
### Completed stop and departure metrics

The route API keeps its `boatData` and `portData` dictionaries. `LastStop` beside
`StopTimerAverage` is the vessel's latest completed stop. `PortLastStop` beside
`PortStopTimerAverage` is the latest completed stop at that route terminal, across
vessels. Both measure seconds from the first observed docked timestamp to WSF
`LeftDock`, or the first observed underway timestamp when `LeftDock` is missing.
An unobserved arrival, incomplete stop, terminal mismatch, or negative duration
cannot produce a stop value.

`StopTimerAverage` and `PortStopTimerAverage` average completed turnarounds
only when the server observes both the arrival and following departure within
the same 3am-Pacific sailing day. The initial docked interval before a vessel's
first sailing and overnight stops are excluded, so idle time does not inflate
active-service averages. The persistent daily averages still reset at the next
sailing-day boundary.

`PortLastDepartureDelay` is the latest completed terminal departure's `LeftDock`
minus `ScheduledDeparture` in seconds; both WSF timestamps and an underway vessel
are required. Zero and negative (early) delays are valid. It remains distinct from
vessel-specific `LastDepartureDelay`. `PortDepartureDelay` still prefers a docked
vessel's current delay, otherwise the latest departed vessel; its cached value and
`PortDepartureDelayAverage` retain their existing behavior.

`NextScheduledDeparture` is the terminal's next sailing however late, from the boats: a boat docked
there departs on the sailing WSF reports for it until it leaves (unless that boat's own next sailing has
already passed, a sign of stale WSF data); a boat crossing there departs on its vessel position's next
sailing there after the one it's on. The earliest of those, otherwise the next scheduled slot. Never a
cancelled sailing, nor one more than 3 hours past.

`PortSailingLog` rows are `[scheduledDeparture, departureDelay, crossingTime, vesselPosition]`, with a
fifth status element when there is one: `"cancelled"` (WSF terminal sailing space `IsCancelled`, recorded
while WSF lists it and kept for the sailing day) or `"skipped"` (never departed, though the same vessel
position departed this terminal both before and after it). Rows without a status stay four elements long.

`PortSailingStates` reads `"unseen"` for a past sailing never seen leaving, once a later sailing from that
terminal has left or 3 hours after its time (as after a restart), so `"upcoming"` means still to leave.

A tracked sailing's Live Activity state carries `projectedDeparture` before it leaves, when its boat's lateness
projects it to leave late (`src/ProjectedDeparture.js`, the app's own projection rules: change both together).

New completed metrics are ordered by actual departure time, use the existing WSF
sailing-day boundary (3am Pacific), and are `null` until a qualifying event is
observed that day. They use in-memory observation history, which resets on server
restart. Port metrics do not require a vessel position assignment and exclude
vessels off duty. Provisional or incomplete `PortSailingLog` rows do not supply
completed metrics. New fields also pass through the device-filtered route response
and triangle leg dictionaries. This repository does not own client decoders.

## Other ferry systems

King County Water Taxi (`kcwt-…`), Staten Island Ferry (`sif`), Kitsap Ferries (`kf-…`, with its foot
ferries), San Francisco Bay Ferry (`sfb-…`) and Golden Gate Ferry (`ggf-…`) come from `src/systems`, not WSDOT,
and are served like WSF's. Their routes are in `data/systems/SystemRoutes.js`, their boats in `SystemFleets.js`.
Systems and routes are in the app's order, grouped by state (`systemNames`, `systemStates`), everywhere.
`test/SystemRegistry.test.js` checks every one. To add one, use the app repository's `add-ferry-system` skill.


- **Timetables:** built from each system's GTFS (`src/systems/GtfsTimetableBuilder.js`, feed URLs there).
  The server downloads and rebuilds them daily (`TimetableRefresh.js`; saved under `STATE_DIR/systems`), keeps the current one until
  a new one's first day (one missing a route waits until the current one ends), and logs when one runs out within 14 days. A trip with several stops is a sailing per leg, and a leg no route
  serves is skipped. `data/systems/<system>-timetable.json` are the bundled fallbacks:
  `node scripts/build-system-timetables.js <system>=<gtfs-dir> ...` updates them.
- **Schedule paths:** each port's `PortScheduleRuns` lists today's and tomorrow's sailings as `[departure, run]`.
  A run is one boat's back-and-forth sailings on the route (its GTFS block; Staten Island's are chained from its
  timetable). It comes from the timetable alone, so it's there before any boat is. `VesselPosition` names the
  boat making a sailing, once one is seen. WSF routes don't have it.
- **Exact days:** the reference schedule's weekday and weekend times are only typical. Its `DatedDepartures`
  has each terminal's exact departures for the next 14 sailing days, and the app shows days from those (holidays,
  odd weekdays, days without service). WSF's doesn't have it.
- **Kitsap's trip updates** (`https://kttracker.com/gtfsrt/trips`, every 30 seconds, `KitsapFeed.js`): the boat a
  trip names (before it leaves) takes that sailing and route, at Pier 50 too; its predicted arrival is the boat's
  `Eta`; a trip it cancels is cancelled for the day (`setFeedCancellations`), until listed running again. Port
  Orchard's temporary timetable has no trip IDs, so it gets none of this while that's in force.
- **Leaving a dock:** a boat has left only once it's 0.8 km closer to the far terminal of one of its routes
  from that dock, or 0.3 km closer at 6 knots (beyond 1.5 km, whichever way), timed from its first report off
  the berth: a boat manoeuvring at the berth, moving between berths, or a jumping position doesn't take a sailing.
- **Crossing times:** on these routes a logged crossing counts unless it's faster than the route's path at
  40 knots (`minimumCrossingSeconds`); the timetable's crossing time is a schedule block, not a speed.
- **Position history:** `/debug/positions/<system>/<boat name>` lists a boat's raw positions over the last 8
  hours, to replay a problem through `buildSystemData`.
- **Sailing audit:** `src/systems/SailingAudit.js` judges each sailing 45 minutes after its time: did a shown boat
  leave on it, and if not, was a boat the server hid (or didn't match) moving on the route, or an alert in effect?
  It also flags two boats given one sailing. Sailings while the server was down or no boat reported aren't judged.
  `/debug/audit` lists today's and yesterday's; Needs attention shows routes with a hidden boat moving, two or more
  sailings without a boat, or a doubled sailing. It's saved with the state (`STATE_DIR`).
- **Service changes:** what operators post but their feeds don't have (`data/systems/ServiceChanges.js`; applied by
  `src/systems/ServiceChanges.js`): cancelled service, and temporary weekday timetables. Cancelled sailings are
  `cancelled` in `PortSailingStates`, listed for today and tomorrow in `PortCancelledDepartures`, and not in
  `PortScheduleRuns` or `DatedDepartures`; no boat is given one. A temporary timetable replaces the route's on
  weekdays it runs, for one feed version. Both add a route alert. Each change's page is checked hourly for its
  text: Needs attention says when it's gone, can't be read, or is due to be read again. Nothing is lifted by itself.
- **Fares:** the reference schedule's `Fares` (`data/systems/SystemFares.js`: each price from the operator's page
  or the feed, with its source and the date it was checked). The feed's own adult fares are read with each
  timetable: if they differ, that route's fares aren't served and it's on Needs attention, as are fares not checked
  in six months. Null when none are listed.
- **Positions:** the Water Taxis from WSDOT VesselWatch's Water Taxi layer (`VesselsKCM.ashx`, polled every
  10 s), the Staten Island ferries from AIS (the AIS worker forwards their MMSIs, `data/systems/SystemFleets.js`).
  The Water Taxis' AIS reports are a second source.
  Kitsap's ferries from Kitsap Transit's GTFS-realtime vehicle positions (`KitsapFeed.js`): by name, every few
  seconds, and in service with the GTFS trip they're on, which binds them to that sailing. Data under Kitsap
  Transit's Developer User Agreement (non-commercial; no Kitsap logos with the data).
  San Francisco Bay Ferry's from 511 (`SF511.js`; needs `SF511_API_KEY`), with AIS as a second source for some
  boats. Golden Gate Ferry's from AIS only. Both timetables come from 511, which must be credited in the app.
- **Sailings:** where a feed doesn't give a boat's trip, `SystemVessels.js` decides which sailing it makes:
  a boat at a terminal is on the next sailing no other boat can make sooner, and keeps it until it leaves.
  Spares laid up at a terminal are off duty until a sailing needs them.
- The results are WSDOT-shaped vessel records and schedules, processed by `FerryTempo.js` in their own pass
  after WSF's (`SystemPass.js`: a failure there leaves WSF's update untouched and keeps the systems' last data), so
  delays, sailing logs, ETAs, pings and Live Activities work the same. WSF-only code (WSDOT requests, the WSF
  AIS route assignment) skips these routes (`isWsfRoute`).
- **Alerts:** the Water Taxi's operator message (when not routine) and Metro's, Kitsap's and San Francisco Bay
  Ferry's GTFS-realtime alerts are route alerts. Staten Island and Golden Gate have no feed.
- Sailing days still turn at 3:00 Pacific for every route (the logs share one day): Staten Island's day
  resets at 6:00 Eastern.

## Tides and sky (the app's Celestide)

`/api/v1/tides/:resource/:year` and `/api/v1/sky/:resource/:year` serve a year of tides (6-minute
heights from NOAA, high/lows interpolated for subordinate stations) and sky (sun and moon, computed), by the
app's resource names (`src/environment/EnvironmentData.js` maps them to NOAA stations and places). Years
from last year to two ahead; each is built once, kept gzipped under `STATE_DIR/environment`, and this
year's and next year's are built shortly after startup. The format is the app's former bundled files.

## Temperature (the app)

`/api/v1/route/:routeId/weather/:terminalAbbrev` gives a terminal's temperature (the current hour's NWS
forecast, else the grid value covering now) with the day's high and low, from the terminal's coordinates in
the route data. Each place is fetched from NWS at most every 10 minutes (`src/environment/Weather.js`).
NWS covers the US only.

## City weather (Bluebird)

`/api/v1/weather/:city` gives the weather, air quality, sun and moon for each city in `data/CityLocations.js`
(`src/weather/CityWeather.js`). A value that isn't known is `null`. `/api/v1/sun-times/:city` has the same sunrise
and sunset, for the FerryClocks. Each reading has its sources in order. A later one is only asked when the ones before
it fail or answer with something impossible; readings are never averaged.

| Reading | Sources, in order | Asked at most every |
|---|---|---|
| Temperature, conditions, snowfall | weather.gov, MET Norway, OpenWeather | 30 min |
| Pressure and its trend | the airport's report on weather.gov, MET Norway, OpenWeather | 10 min |
| Visibility | NOAA's HRRR model | hour |
| Air quality | the city's AirNow monitor, OpenWeather | hour |
| UV | MET Norway, OpenWeather; 0 at night | 30 min |
| Sun, moon, solstice, equinox | calculated on the server, once a day | never |

`forecast.precipitation` is the snow expected in the next 24 hours, in inches of depth, because that is what Bluebird's
precipitation dial shows. Rain counts as 0. weather.gov forecasts the depth. MET Norway and OpenWeather only give melted
water, so there it is estimated from the temperature of each hour with snow (`estimateSnowDepth` in
`src/weather/Conditions.js`): 13 times the water below -3 °C, 10 times up to 0 °C and 7 times above.

MET Norway and OpenWeather are asked at most every 30 and 10 minutes. Only OpenWeather needs a key
(`OPENWEATHER_KEY`); without one it is skipped. `/debug/weather` shows where each reading came from and what failed.

Credits: air quality from the Idaho Department of Environmental Quality, the Washington Department of Ecology and the EPA
AirNow program; these readings are preliminary. Backup weather and UV based on data from
[MET Norway](https://www.met.no/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

## Solar (Bluebird Village)

`/api/v1/solar/bluebird` gives the array's power now and energy this month (`src/SolarEdge.js`). A value that
isn't known is `null`. In daylight, power is read every 15 minutes, or up to 19 in summer to stay inside the free
plan's 2,000 calls a month, and energy every 3 hours. SolarEdge's power is a 15-minute average that arrives 15 to
30 minutes late, so a passing cloud shows late and smoothed. To set it up:

1. As the site owner, create an application at https://developer.solaredge.com with the Monitoring API, Site
   Access and the `SITE_DATA` scope. Its redirect URL must equal `SOLAREDGE_REDIRECT_URL` exactly.
2. Set `SOLAREDGE_CLIENT_ID`, `SOLAREDGE_CLIENT_SECRET`, `SOLAREDGE_SITE_ID` and `SOLAREDGE_REDIRECT_URL`
   (`https://<server>/solaredge/callback`). `STATE_DIR` must be set too, or each restart loses the approval.
3. Open `/debug/solaredge` and choose "Approve access".

The approval lasts 24 months, and ends early after 14 days without use. `/debug/solaredge` shows whether it still
works. Use each approval on one server only: a second server renewing it would lock the first one out.

## Needs attention

The home page lists what needs attention (`src/attention/AttentionItems.js`) and the deployed commit (Render's
`RENDER_GIT_COMMIT`). Problems clear themselves: another system's timetable ending within 14 days with no
gap-free successor, its update rejected or failing twice in a row, a route with no sailings, no boat reporting
during an hour or more of sailings, or `SF511_API_KEY` not set. Other tasks are in `data/MaintenanceTasks.js`;
remove each when it's done. The page and the file are public, so keep them free of private details.

A scheduled task in the Claude app reads the list, looks into it and reports; dated items are highlighted
from 3 days before.

## Push notifications

Sailing pings go to iOS through APNs (`APNS_*` variables) and to Android through Firebase Cloud Messaging.

For Android, create a service account key in the Firebase console (project `ferrytempo-7f0f8` → Project settings → Service accounts → Generate new private key) and give the server either:

- `FCM_SERVICE_ACCOUNT_PATH`: the path to the key file. On Render, add it as a Secret File named `firebase-service-account.json` and set `FCM_SERVICE_ACCOUNT_PATH=/etc/secrets/firebase-service-account.json`.
- `FCM_SERVICE_ACCOUNT_JSON`: the key file's contents.

Without either, Android notifications are skipped (and logged once). The key grants send access to the Firebase project, so keep it out of the repository.
