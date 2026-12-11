const test = require('node:test');
const assert = require('node:assert');
const { parsePlace, distanceM } = require('./place');

test('a good spot is kept, with the radius held between 100 m and 2 km', () => {
  assert.deepEqual(parsePlace({ lat: '17.4', lon: 78.5, radius: 20, label: ' Bank ' }), { lat: 17.4, lon: 78.5, radius: 100, label: 'Bank', setHere: false });
  assert.equal(parsePlace({ lat: 17, lon: 78, radius: 999999 }).radius, 2000);
  assert.equal(parsePlace({ lat: 17, lon: 78 }).radius, 150);
  assert.equal(parsePlace({ lat: 17, lon: 78, set_here: true }).setHere, true);
});

test('missing or impossible spots are refused', () => {
  for (const body of [{}, { lat: null, lon: null }, { lat: '', lon: '' }, { lat: 91, lon: 0 }, { lat: 0, lon: 181 }, { lat: 'x', lon: 1 }]) {
    assert.equal(parsePlace(body), null, JSON.stringify(body));
  }
});

test('distance is in metres', () => {
  const metres = distanceM({ lat: 17.4, lon: 78.5 }, { lat: 17.401, lon: 78.5 });
  assert.ok(metres > 105 && metres < 117, String(metres));
  assert.equal(distanceM({ lat: 1, lon: 1 }, { lat: 1, lon: 1 }), 0);
});
