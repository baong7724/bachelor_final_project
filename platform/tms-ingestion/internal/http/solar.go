package httpapi

import (
	"math"
	"os"
	"strconv"
	"time"
)

var siteLat, siteLon = envFloat("TMS_SITE_LAT", 11.8652), envFloat("TMS_SITE_LON", 107.0174)

func envFloat(k string, def float64) float64 {
	if v, err := strconv.ParseFloat(os.Getenv(k), 64); err == nil {
		return v
	}
	return def
}

// CosZenith mirrors tms-inference features.cos_zenith: solar cos(zenith) for the
// 30-min period starting at ts, at its centre, whole-degree zenith (Solcast style).
// Rows typed in by hand carry only P; the daytime grading mask still needs this.
func CosZenith(ts time.Time) float64 {
	t := ts.UTC().Add(15 * time.Minute)
	h := float64(t.Hour()) + float64(t.Minute())/60
	g := 2 * math.Pi / 365 * (float64(t.YearDay()-1) + (h-12)/24)
	decl := 0.006918 - 0.399912*math.Cos(g) + 0.070257*math.Sin(g) - 0.006758*math.Cos(2*g) +
		0.000907*math.Sin(2*g) - 0.002697*math.Cos(3*g) + 0.00148*math.Sin(3*g)
	eqt := 229.18 * (0.000075 + 0.001868*math.Cos(g) - 0.032077*math.Sin(g) -
		0.014615*math.Cos(2*g) - 0.040849*math.Sin(2*g))
	ha := ((h*60+eqt+4*siteLon)/4 - 180) * math.Pi / 180
	lat := siteLat * math.Pi / 180
	cz := math.Sin(lat)*math.Sin(decl) + math.Cos(lat)*math.Cos(decl)*math.Cos(ha)
	zen := math.Round(math.Acos(math.Max(-1, math.Min(1, cz))) * 180 / math.Pi)
	return math.Cos(zen * math.Pi / 180)
}
