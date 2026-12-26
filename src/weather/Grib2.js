/**
 * Reads single points from a GRIB2 message, the format NOAA publishes its models in. It supports what HRRR uses: a
 * Lambert conformal grid (template 3.30) packed with complex packing and spatial differencing (template 5.3).
 * Anything else throws. Values are unpacked one at a time, so a grid of 1.9 million points is never held in memory.
 * https://www.nco.ncep.noaa.gov/pmb/docs/grib2/grib2_doc/
 */
const D2R = Math.PI / 180;
const EARTH_RADIUS_M = 6371229;

/** GRIB2 stores negative numbers as a sign bit and a magnitude. */
function signed(value, bytes) {
  const signBit = 2 ** ((bytes * 8) - 1);
  return value >= signBit ? signBit - value : value;
}

/** The message's sections by number, as buffers. */
function readSections(message) {
  if (message.length < 16 || message.toString('latin1', 0, 4) !== 'GRIB' || message[7] !== 2) {
    throw new Error('Not a GRIB2 message');
  }
  if (Number(message.readBigUInt64BE(8)) > message.length) {
    throw new Error('Truncated GRIB2 message');
  }
  const sections = {};
  let offset = 16;
  while (message.toString('latin1', offset, offset + 4) !== '7777') {
    const length = message.readUInt32BE(offset);
    if (length < 5 || offset + length + 4 > message.length) {
      throw new Error('Malformed GRIB2 section');
    }
    sections[message[offset + 4]] = message.subarray(offset, offset + length);
    offset += length;
  }
  return sections;
}

/** The index of the grid point nearest to a place. */
function gridIndex(section, latitude, longitude) {
  const template = section.readUInt16BE(12);
  if (template !== 30) {
    throw new Error(`Unsupported GRIB2 grid template 3.${template}`);
  }
  const degrees = (offset) => signed(section.readUInt32BE(offset), 4) / 1e6;
  const nx = section.readUInt32BE(30);
  const ny = section.readUInt32BE(34);
  const [firstLat, firstLon, centerLon] = [degrees(38), degrees(42), degrees(51)];
  const [dx, dy] = [section.readUInt32BE(55) / 1000, section.readUInt32BE(59) / 1000];
  const [latin1, latin2] = [degrees(65), degrees(69)];
  if (section[64] !== 0x40) {
    throw new Error(`Unsupported GRIB2 scanning mode ${section[64]}`);
  }

  const tangent = (lat) => Math.tan((Math.PI / 4) + (lat * D2R / 2));
  const n = latin1 === latin2 ? Math.sin(latin1 * D2R) :
    Math.log(Math.cos(latin1 * D2R) / Math.cos(latin2 * D2R)) / Math.log(tangent(latin2) / tangent(latin1));
  const f = Math.cos(latin1 * D2R) * (tangent(latin1) ** n) / n;
  const project = (lat, lon) => {
    const rho = EARTH_RADIUS_M * f / (tangent(lat) ** n);
    const theta = n * ((((lon - centerLon) % 360) + 540) % 360 - 180) * D2R;
    return [rho * Math.sin(theta), -rho * Math.cos(theta)];
  };
  const [x0, y0] = project(firstLat, firstLon);
  const [x, y] = project(latitude, longitude);
  const [i, j] = [Math.round((x - x0) / dx), Math.round((y - y0) / dy)];
  if (i < 0 || i >= nx || j < 0 || j >= ny) {
    throw new Error(`${latitude},${longitude} is outside the GRIB2 grid`);
  }
  return (j * nx) + i;
}

/** Reads unsigned integers of any width up to 32 bits. */
class BitReader {
  constructor(buffer, offset) {
    this.buffer = buffer;
    this.position = offset * 8;
  }

  read(bits) {
    let value = 0;
    let left = bits;
    while (left > 0) {
      const available = 8 - (this.position & 7);
      const take = Math.min(available, left);
      const byte = this.buffer[this.position >> 3];
      if (byte === undefined) throw new Error('Truncated GRIB2 data');
      value = (value * (1 << take)) + ((byte >> (available - take)) & ((1 << take) - 1));
      this.position += take;
      left -= take;
    }
    return value;
  }

  readAll(count, bits) {
    const values = Array.from({length: count}, () => this.read(bits));
    this.position = Math.ceil(this.position / 8) * 8;
    return values;
  }
}

/** The values at the given grid indexes. */
function unpack(packing, data, indexes) {
  const template = packing.readUInt16BE(9);
  if (template !== 3) {
    throw new Error(`Unsupported GRIB2 packing template 5.${template}`);
  }
  const count = packing.readUInt32BE(5);
  const reference = packing.readFloatBE(11);
  const binaryScale = 2 ** signed(packing.readUInt16BE(15), 2);
  const decimalScale = 10 ** signed(packing.readUInt16BE(17), 2);
  const referenceBits = packing[19];
  const missingValues = packing[22];
  const groups = packing.readUInt32BE(31);
  const [widthReference, widthBits] = [packing[35], packing[36]];
  const [lengthReference, lengthIncrement] = [packing.readUInt32BE(37), packing[41]];
  const [lastLength, lengthBits] = [packing.readUInt32BE(42), packing[46]];
  const [order, extraBytes] = [packing[47], packing[48]];
  if (missingValues !== 0 || (order !== 1 && order !== 2)) {
    throw new Error('Unsupported GRIB2 packing options');
  }

  const reader = new BitReader(data, 5);
  const extra = Array.from({length: order + 1}, () => signed(reader.read(extraBytes * 8), extraBytes));
  const minimum = extra[order];
  const references = reader.readAll(groups, referenceBits);
  const widths = reader.readAll(groups, widthBits);
  const lengths = reader.readAll(groups, lengthBits);

  const wanted = new Set(indexes);
  const last = Math.max(...indexes);
  if (last >= count) throw new Error('GRIB2 grid and data differ in size');
  const found = new Map();
  let index = 0;
  let previous = 0;
  let beforePrevious = 0;
  for (let group = 0; group < groups && index <= last; group++) {
    const width = widthReference + widths[group];
    const length = group === groups - 1 ? lastLength : lengthReference + (lengths[group] * lengthIncrement);
    for (let k = 0; k < length && index <= last; k++, index++) {
      const difference = references[group] + reader.read(width) + minimum;
      let value;
      if (index < order) value = extra[index];
      else if (order === 1) value = difference + previous;
      else value = difference + (2 * previous) - beforePrevious;
      beforePrevious = previous;
      previous = value;
      if (wanted.has(index)) found.set(index, (reference + (value * binaryScale)) / decimalScale);
    }
  }
  return indexes.map((wantedIndex) => found.get(wantedIndex));
}

/**
 * The values nearest to some places.
 * @param {Buffer} message - One GRIB2 message.
 * @param {object[]} places - {latitude, longitude}.
 * @return {number[]} One value per place, in the message's own unit.
 */
export function readGrib2Points(message, places) {
  const sections = readSections(message);
  if (!sections[3] || !sections[5] || !sections[7]) throw new Error('Incomplete GRIB2 message');
  if (sections[6] && sections[6][5] !== 255) throw new Error('GRIB2 bitmaps are not supported');
  const indexes = places.map(({latitude, longitude}) => gridIndex(sections[3], latitude, longitude));
  return unpack(sections[5], sections[7], indexes);
}
