# India train layer

Switch with the train button in the right-hand controls.

## What is real and what is simulated
- Every train is **simulated from its timetable** (snapshot 2026-12-15, RailGrid India, unofficial). Not GPS.
- Trains run on real track lines (`public/trains/tracks.json`, from datta07/INDIAN-SHAPEFILES, MIT).
  About 3% of hops (14% by distance) have no match there and stay straight lines. The file's age is unknown.
- Speed is estimated (accelerate, cruise, brake) so the train arrives on time.
- For the selected train, RailRadar can supply the delay and the last reported position (optional). A report under 10 minutes old is labelled FROM LIVE REPORT: a moving train is carried on from the reported point at timetable pace, so the current position is still an estimate. The rest of the fleet is always timetable-based. Each 5 minutes of watching one train uses one request; the server stops at 40 a day and 480 a month.
- Stations are shown by how many trains halt there. Click a dot or name for the next 3 hours of scheduled arrivals.
- The hologram is a stylised model: 8 cars, not the train's real coach order.

## Optional live data
1. Get a free key at https://railradar.in (500 requests a month). Read their terms.
2. In Render, add the environment variable `RAILRADAR_API_KEY`.
3. It works on the deployed site only; `npm run dev` shows "Scheduled".

## Check
    npm test
    npm run build

## Refresh the timetable
    git clone --depth 1 https://github.com/134shubhamyadav/railgrid-india
    python3 scripts/build_trains.py railgrid-india public/trains/india.json
    git clone --depth 1 https://github.com/datta07/INDIAN-SHAPEFILES
    python3 scripts/build_tracks.py INDIAN-SHAPEFILES/INDIA/INDIAN_RAILWAYS.geojson public/trains/india.json public/trains/tracks.json
Then update the `snapshot` date in the script.
