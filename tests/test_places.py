from datetime import date
from io import BytesIO
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from movie_showtime_aggregator.location import GeoPoint
from movie_showtime_aggregator.places import opening_windows, search_places
from movie_showtime_aggregator.routing import AddressGeocoder, GeocodingError


def iso_windows(hours, show_date):
    windows = opening_windows(hours, show_date)
    if windows is None:
        return None
    return [
        (start.isoformat(timespec="minutes"), end.isoformat(timespec="minutes"))
        for start, end in windows
    ]


class PlaceHoursTests(TestCase):
    def test_weekly_ranges_multiple_intervals_and_override(self):
        hours = "Mo-Su 09:00-17:00; Sa 10:00-12:00,13:00-18:00; Su off"
        self.assertEqual(
            iso_windows(hours, date(2026, 12, 26)),
            [
                ("2026-12-26T10:00", "2026-12-26T12:00"),
                ("2026-12-26T13:00", "2026-12-26T18:00"),
            ],
        )
        self.assertEqual(iso_windows(hours, date(2026, 12, 27)), [])
        self.assertEqual(
            iso_windows(hours, date(2026, 12, 28)),
            [("2026-12-28T09:00", "2026-12-28T17:00")],
        )

    def test_wraparound_days_and_overnight_spill(self):
        hours = "Fr-Mo 20:00-02:00"
        self.assertEqual(
            iso_windows(hours, date(2026, 12, 26)),
            [
                ("2026-12-26T00:00", "2026-12-26T02:00"),
                ("2026-12-26T20:00", "2026-12-27T02:00"),
            ],
        )
        self.assertEqual(
            iso_windows(hours, date(2026, 12, 29)),
            [("2026-12-29T00:00", "2026-12-29T02:00")],
        )

    def test_always_open_and_explicit_day_list(self):
        self.assertEqual(
            iso_windows("24/7", date(2026, 12, 26)),
            [("2026-12-26T00:00", "2026-12-27T00:00")],
        )
        self.assertEqual(
            iso_windows("Mo,We,Sa 09:00-17:00", date(2026, 12, 26)),
            [("2026-12-26T09:00", "2026-12-26T17:00")],
        )
        self.assertEqual(iso_windows("Mo,We,Sa 09:00-17:00", date(2026, 12, 27)), [])

    def test_unknown_not_guessed(self):
        for hours in (
            None,
            "",
            '"on appointment"',
            "Mo-Su 09:00-17:00; PH off",
            "Mo-Su 09:00-17:00; Dec 25 off",
            "Mo-Su sunrise-sunset",
            "Mo-Su 09:00+",
            "Mo-Su 09:00-24:01",
            "Mo-Su 24:00-02:00",
            "Fr 20:00-02:00; Sa off",
            "Fr,Sa 20:00-02:00; Fr 10:00-17:00",
        ):
            with self.subTest(hours=hours):
                self.assertIsNone(iso_windows(hours, date(2026, 12, 26)))


class PlaceSearchTests(TestCase):
    @staticmethod
    def sample_payload():
        business = {
            "name": "Example Shop",
            "display_name": "Example Shop, Phoenix, Arizona, United States",
            "lat": "33.45",
            "lon": "-112.07",
            "extratags": {"opening_hours": "Mo-Sa 09:00-17:00"},
        }
        address = {
            "name": "123",
            "display_name": "123, Main Street, Phoenix, Arizona, United States",
            "lat": "33.44",
            "lon": "-112.08",
            "address": {"road": "Main Street", "house_number": "123"},
        }
        return [
            business,
            address,
            business,
            {"lat": "NaN", "lon": "0", "display_name": "bad"},
            {"lat": True, "lon": "0", "display_name": "bad"},
            {"lat": "33.45", "lon": "-112.07", "display_name": ""},
        ]

    def test_results_keep_real_addresses_and_date_local_hours(self):
        geocoder = AddressGeocoder()
        with patch.object(geocoder, "_lookup", return_value=self.sample_payload()) as lookup:
            saturday = search_places("Example Shop", date(2026, 12, 26), geocoder=geocoder)
            sunday = search_places(" Example  Shop ", date(2026, 12, 27), geocoder=geocoder)
        self.assertEqual(lookup.call_count, 1)
        self.assertEqual(len(saturday), 2)
        self.assertEqual(saturday[0]["name"], "Example Shop")
        self.assertEqual(saturday[0]["latitude"], 33.45)
        self.assertEqual(saturday[0]["longitude"], -112.07)
        self.assertEqual(saturday[0]["hours_status"], "known")
        self.assertEqual(
            saturday[0]["windows"],
            [{"start": "2026-12-26T09:00", "end": "2026-12-26T17:00"}],
        )
        self.assertEqual(saturday[1]["name"], "123 Main Street")
        self.assertEqual(saturday[1]["hours_status"], "unknown")
        self.assertIsNone(saturday[1]["windows"])
        self.assertEqual(sunday[0]["hours_status"], "closed")
        self.assertEqual(sunday[0]["windows"], [])

    def test_explicit_search_biases_to_market_without_bounding(self):
        geocoder = AddressGeocoder()
        with patch.object(geocoder, "_lookup", return_value=[]) as lookup:
            geocoder.search_places("Store", center=GeoPoint(33.45, -112.07))
            geocoder.search_places("store", center=GeoPoint(33.45, -112.07))
            geocoder.search_places("Store", center=GeoPoint(40.00, -111.00))
        self.assertEqual(lookup.call_count, 2)
        path, params, label = lookup.call_args_list[0].args
        self.assertEqual(path, "search")
        self.assertEqual(params["extratags"], 1)
        self.assertEqual(params["q"], "Store")
        self.assertIn("viewbox", params)
        self.assertNotIn("bounded", params)

    def test_malformed_provider_response_is_not_a_no_results_search(self):
        geocoder = AddressGeocoder()
        with (
            patch.object(geocoder, "_lookup", return_value={"error": "unavailable"}),
            self.assertRaises(GeocodingError),
        ):
            search_places("Shop", date(2026, 12, 26), geocoder=geocoder)

    def test_search_shares_geocode_request_throttle(self):
        geocoder = AddressGeocoder()
        response = BytesIO(b'[{"lat":"33.45","lon":"-112.07","display_name":"Phoenix, Arizona"}]')
        with (
            patch("movie_showtime_aggregator.routing.monotonic", return_value=100.0),
            patch("movie_showtime_aggregator.routing.sleep") as sleep,
            patch(
                "movie_showtime_aggregator.routing.urllib.request.urlopen",
                side_effect=[response, BytesIO(b"[]")],
            ) as urlopen,
        ):
            geocoder.geocode("Address")
            geocoder.search_places("Shop")
        sleep.assert_called_once_with(1.0)
        request = urlopen.call_args_list[-1].args[0]
        params = parse_qs(urlsplit(request.full_url).query)
        self.assertEqual(params["extratags"], ["1"])
        self.assertEqual(params["q"], ["Shop"])
        self.assertIn("movie-showtime-aggregator", request.get_header("User-agent"))

    def test_empty_or_excessively_long_query_never_contacts_provider(self):
        geocoder = AddressGeocoder()
        with patch.object(geocoder, "_lookup") as lookup:
            with self.assertRaises(ValueError):
                geocoder.search_places("  ")
            with self.assertRaises(ValueError):
                geocoder.search_places("a" * 301)
            lookup.assert_not_called()
