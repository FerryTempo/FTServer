/**
 * The cities with weather. `altitude` is in meters. `station` is the nearest airport that reports pressure (its
 * weather.gov station id), and `airMonitor` the nearest AirNow PM2.5 monitor (its AQS id): Bremerton for Bainbridge,
 * and Ketchum's own.
 */
export default [
    {
        "cityName": "bainbridge",
        "latitude": 47.626208,
        "longitude": -122.521245,
        "altitude": 30,
        "timeZone": "America/Los_Angeles",
        "station": "KBFI",
        "airMonitor": "530350007"
    },
    {
        "cityName": "ketchum",
        "latitude": 43.680740,
        "longitude": -114.363662,
        "altitude": 1783,
        "timeZone": "America/Boise",
        "station": "KSUN",
        "airMonitor": "160130004"
    }
]
