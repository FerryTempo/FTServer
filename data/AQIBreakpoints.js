
// US EPA AQI breakpoints. PM in μg/m3, CO in ppm, the other gases in ppb.
export default {
 // Since May 2024: https://www.law.cornell.edu/cfr/text/40/appendix-G_to_part_58
 "pm2_5" : [
    { C_low: 0.0, C_high: 9.0, I_low: 0, I_high: 50 },
    { C_low: 9.1, C_high: 35.4, I_low: 51, I_high: 100 },
    { C_low: 35.5, C_high: 55.4, I_low: 101, I_high: 150 },
    { C_low: 55.5, C_high: 125.4, I_low: 151, I_high: 200 },
    { C_low: 125.5, C_high: 225.4, I_low: 201, I_high: 300 },
    { C_low: 225.5, C_high: 325.4, I_low: 301, I_high: 500 },
  ],
  "pm10" : [
    { C_low: 0, C_high: 54, I_low: 0, I_high: 50 },
    { C_low: 55, C_high: 154, I_low: 51, I_high: 100 },
    { C_low: 155, C_high: 254, I_low: 101, I_high: 150 },
    { C_low: 255, C_high: 354, I_low: 151, I_high: 200 },
    { C_low: 355, C_high: 424, I_low: 201, I_high: 300 },
    { C_low: 425, C_high: 504, I_low: 301, I_high: 400 },
    { C_low: 505, C_high: 604, I_low: 401, I_high: 500 },
  ],
  "o3_8h" : [
    { C_low: 0, C_high: 54, I_low: 0, I_high: 50 },
    { C_low: 55, C_high: 70, I_low: 51, I_high: 100 },
    { C_low: 71, C_high: 85, I_low: 101, I_high: 150 },
    { C_low: 86, C_high: 105, I_low: 151, I_high: 200 },
    { C_low: 106, C_high: 200, I_low: 201, I_high: 300 },
  ],
  "o3_1h" : [
    { C_low: 125, C_high: 164, I_low: 101, I_high: 150 },
    { C_low: 165, C_high: 204, I_low: 151, I_high: 200 },
    { C_low: 205, C_high: 404, I_low: 201, I_high: 300 },
    { C_low: 405, C_high: 504, I_low: 301, I_high: 400 },
    { C_low: 505, C_high: 604, I_low: 401, I_high: 500 },
  ],
  "no2" : [
    { C_low: 0, C_high: 53, I_low: 0, I_high: 50 },
    { C_low: 54, C_high: 100, I_low: 51, I_high: 100 },
    { C_low: 101, C_high: 360, I_low: 101, I_high: 150 },
    { C_low: 361, C_high: 649, I_low: 151, I_high: 200 },
    { C_low: 650, C_high: 1249, I_low: 201, I_high: 300 },
    { C_low: 1250, C_high: 1649, I_low: 301, I_high: 400 },
    { C_low: 1650, C_high: 2049, I_low: 401, I_high: 500 },
  ],
  "so2" : [
    { C_low: 0, C_high: 35, I_low: 0, I_high: 50 },
    { C_low: 36, C_high: 75, I_low: 51, I_high: 100 },
    { C_low: 76, C_high: 185, I_low: 101, I_high: 150 },
    { C_low: 186, C_high: 304, I_low: 151, I_high: 200 },
    { C_low: 305, C_high: 604, I_low: 201, I_high: 300 },
    { C_low: 605, C_high: 804, I_low: 301, I_high: 400 },
    { C_low: 805, C_high: 1004, I_low: 401, I_high: 500 },
  ],
  "co" : [
    { C_low: 0.0, C_high: 4.4, I_low: 0, I_high: 50 },
    { C_low: 4.5, C_high: 9.4, I_low: 51, I_high: 100 },
    { C_low: 9.5, C_high: 12.4, I_low: 101, I_high: 150 },
    { C_low: 12.5, C_high: 15.4, I_low: 151, I_high: 200 },
    { C_low: 15.5, C_high: 30.4, I_low: 201, I_high: 300 },
    { C_low: 30.5, C_high: 40.4, I_low: 301, I_high: 400 },
    { C_low: 40.5, C_high: 50.4, I_low: 401, I_high: 500 },
  ]
};
  