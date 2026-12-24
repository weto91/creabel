// Qué se puede hacer con cada tipo de ficha sale de una sola tabla (ENTITY_TYPES). Si se añade un tipo o
// se cambia lo que admite, estas listas son las que cambian con él.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CODED_TYPES, EVENT_TARGET_TYPES } from '../app/assets/js/model.js';
import { RELATION_TYPES } from '../app/assets/js/relations.js';
import { STATE_TYPES } from '../app/assets/js/continuity.js';
import { DETECT_TYPES } from '../app/assets/js/mentions.js';
import { IO_TYPES } from '../app/assets/js/export/elements.js';

const PEOPLE_AND_THINGS = ['character', 'location', 'object', 'group'];

test('cada lista tiene los tipos que tocan', () => {
  assert.deepEqual(EVENT_TARGET_TYPES, PEOPLE_AND_THINGS);
  assert.deepEqual(DETECT_TYPES, PEOPLE_AND_THINGS);
  assert.deepEqual(RELATION_TYPES, [...PEOPLE_AND_THINGS, 'custom']);
  assert.deepEqual(STATE_TYPES, [...PEOPLE_AND_THINGS, 'custom']);
  assert.deepEqual(CODED_TYPES, [...PEOPLE_AND_THINGS, 'custom', 'event', 'scene']);
  assert.deepEqual(IO_TYPES, [...PEOPLE_AND_THINGS, 'custom', 'strand', 'note', 'term']);
});
