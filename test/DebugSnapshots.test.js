import zlib from 'zlib';
import DebugSnapshots, { sendGzippedJson } from '../src/DebugSnapshots.js';

function fakeResponse() {
  return {
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body) {
      this.body = body;
    },
  };
}

describe('DebugSnapshots', () => {
  test('keeps only the newest snapshots, newest first', async () => {
    const snapshots = new DebugSnapshots({ limit: 3 });
    for (let i = 1; i <= 5; i++) {
      await snapshots.add(1000 + i, JSON.stringify([{ i }]), JSON.stringify({ i }));
    }
    expect(snapshots.list().map((snapshot) => snapshot.saveDate)).toEqual([1005, 1004, 1003]);
    expect(snapshots.all()).toHaveLength(3);
  });

  test('stores parts gzipped and returns them by id and part', async () => {
    const snapshots = new DebugSnapshots();
    const vessels = JSON.stringify([{ VesselName: 'Wenatchee' }]);
    const ferryTempo = JSON.stringify({ 'sea-bi': { boatData: {} } });
    const summary = await snapshots.add(1234, vessels, ferryTempo);

    expect(summary).toMatchObject({ saveDate: 1234, vesselBytes: vessels.length, ferryTempoBytes: ferryTempo.length });
    const part = snapshots.get(summary.id, 'ferrytempo');
    expect(zlib.gunzipSync(part.gzipped).toString()).toBe(ferryTempo);
    expect(snapshots.get(summary.id, 'nope')).toBeNull();
    expect(snapshots.get(summary.id + 1, 'vessels')).toBeNull();
  });

  test('a list never carries snapshot data', async () => {
    const snapshots = new DebugSnapshots();
    await snapshots.add(1, '[]', '{}');
    expect(Object.keys(snapshots.list()[0]).sort())
        .toEqual(['ferryTempoBytes', 'gzippedBytes', 'id', 'saveDate', 'vesselBytes']);
  });

  test('compresses large repetitive snapshots well', async () => {
    const snapshots = new DebugSnapshots();
    const big = JSON.stringify(Array.from({ length: 5000 }, (_, i) => ({ VesselName: 'Tacoma', Speed: i % 20 })));
    await snapshots.add(1, big, big);
    expect(snapshots.memoryBytes()).toBeLessThan(big.length / 5);
  });

  test('sends gzip as-is when accepted and inflates it otherwise', async () => {
    const gzipped = zlib.gzipSync('{"a":1}');
    const gzipResponse = fakeResponse();
    sendGzippedJson({ headers: { 'accept-encoding': 'gzip, br' } }, gzipResponse, gzipped);
    expect(gzipResponse.headers['content-encoding']).toBe('gzip');
    expect(gzipResponse.body).toBe(gzipped);

    const plainResponse = fakeResponse();
    sendGzippedJson({ headers: {} }, plainResponse, gzipped);
    expect(plainResponse.headers['content-encoding']).toBeUndefined();
    expect(plainResponse.body.toString()).toBe('{"a":1}');
  });
});
