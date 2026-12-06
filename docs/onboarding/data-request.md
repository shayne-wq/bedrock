# What to send us

Send whatever you already have. Nothing below is required: we build from the
layers you can fill, and standard exports from your database or modelling
software are exactly what we want. Please don't clean or reformat anything.

**The one thing we must have:** the coordinate system your data is in (for
example *NAD83 / UTM zone 9N* or *EPSG:26909*). If you are not sure, tell us who
would know. A guessed coordinate system is the most common reason a deck is late.

## Checklist

| ✓ | Layer | Send as | What's in it |
|---|---|---|---|
| ☐ | **Coordinate system** | A line in your email | Datum and projection, or the EPSG code |
| ☐ | **Drill collars** | `.csv` `.txt` `.tsv` | hole ID, easting, northing, elevation, total depth, azimuth, dip |
| ☐ | **Downhole surveys** | `.csv` `.txt` `.tsv` | hole ID, depth, azimuth, dip |
| ☐ | **Assays** | `.csv` `.txt` `.tsv` | hole ID, from, to, length, grade (e.g. Au g/t). Below-detection values like `<5` are fine as they are. |
| ☐ | **Planned holes** (optional) | Same as collars | Kept separate from drilled holes and labelled as planned |
| ☐ | **Geochemistry** | `.csv` `.txt` `.tsv` | easting, northing, and the element columns. Soil, till, stream sediment or rock. |
| ☐ | **Geophysics** | GeoTIFF `.tif`, ASCII grid `.asc`, or an image with its world file (`.png`/`.jpg` + `.tfw`) | Magnetics, radiometrics, gravity, IP. Put the product in the filename: TMI, RTP, 1VD, analytic signal. |
| ☐ | **Claims** | `.geojson` `.kml` | Skip this in BC: we pull your claims live from the Mineral Titles register. |
| ☐ | **Topography / LiDAR** | `.tif` `.asc` `.obj` `.ts` `.dxf` | Your own survey at full resolution, if you have one |
| ☐ | **Surfaces** | `.omf` (preferred), `.obj` `.dxf` `.ts` | Vein wireframes, grade shells, lithology |
| ☐ | **Block model** | `.omf` or `.csv` | Only if you have a resource estimate. Skip entirely for an exploration-stage property. |
| ☐ | **Published results** | Links to the news releases | The intercepts you have already announced. We check our numbers against yours. |
| ☐ | **Logo and colours** | `.svg` or `.png`, hex codes | For the deck's branding |

## Exporting from your software

**If your software writes OMF, use it.** Leapfrog, Micromine and Deswik all do.
OMF names every surface and attribute, so nothing is guessed.

Otherwise, CSV for tables and DXF or OBJ for surfaces works from Leapfrog,
Vulcan, Hexagon MinePlan, Studio RM, Surpac and most others.

**Please don't send these native formats.** We can't read them reliably, and we
won't guess: Datamine `.dm`, Vulcan `.bmf` / `.bdf`, Surpac `.mdl`, Deswik or
Micromine native project files, Geosoft `.grd` / `.gxf`. Export them as above
instead (Geosoft grids export to GeoTIFF).

## Your block model stays with you

If you have a block model, it is never uploaded as a file. It is read in your
browser, and only the display summary (a few megabytes) is uploaded. The full
model never leaves your machine.

## How to send it

A shared folder (Dropbox, Google Drive, OneDrive, SharePoint) is easiest for
large files. Email is fine for anything under 20 MB.

Questions: admin@getbedrock.ca
