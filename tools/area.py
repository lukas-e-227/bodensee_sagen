"""The map area of the Bodensee site. Every tool imports this file, so the area is defined in one place only.

User's definition (2026-11-29): Freiburg = north-west corner, Bregenz = south-east corner, plus a small margin
(~5 km) so the two towns do not sit right on the edge.
Extended 2026-12-13 (user): the north edge now includes Beuron and Sigmaringen on the upper Danube (Sigmaringen + margin).
"""
import math, pathlib

FREIBURG = (7.8421, 47.9990)    # lon, lat
BREGENZ = (9.7471, 47.5031)
SIGMARINGEN = (9.2165, 48.0867)                 # northernmost town to include (Beuron 48.050 lies south of it)
MARGIN_LON, MARGIN_LAT = 0.065, 0.045           # ~5 km

WEST, NORTH = FREIBURG[0] - MARGIN_LON, SIGMARINGEN[1] + MARGIN_LAT
EAST, SOUTH = BREGENZ[0] + MARGIN_LON, BREGENZ[1] - MARGIN_LAT
BBOX = (WEST, SOUTH, EAST, NORTH)               # lon/lat

ROOT = pathlib.Path(__file__).resolve().parent.parent     # bodensee/
GEO_RAW = ROOT / "geo" / "raw"                   # downloads (never edited)
GEO = ROOT / "geo"                               # processed geodata
WEB = ROOT / "web"                               # the website
DATA = ROOT.parent / "data"                      # the shared project data (read only from here)
SITE_DATA = ROOT.parent / "site" / "data"        # the existing site's exported data (read only)

# Web Mercator, the projection Leaflet uses: rendering in it makes the drawn map line up with the pins exactly
def merc(lon, lat):
    x = (lon + 180.0) / 360.0
    y = (1.0 - math.log(math.tan(math.radians(lat)) + 1.0 / math.cos(math.radians(lat))) / math.pi) / 2.0
    return x, y                                  # 0..1 world coordinates, y grows southwards

def inside(lon, lat, pad=0.0):
    return WEST - pad <= lon <= EAST + pad and SOUTH - pad <= lat <= NORTH + pad
