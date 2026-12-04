// The Automatic mark table from vizql.md §3
import { automaticMarkType, type InnerPill } from './markType.ts';

const O: InnerPill = { continuous: false, continuousDate: false };
const Q: InnerPill = { continuous: true, continuousDate: false };
const date: InnerPill = { continuous: true, continuousDate: true };
const plainCard = { geoRoles: [], continuousColor: false };

describe('automaticMarkType', () => {
    it('follows the rule table', () => {
        expect(automaticMarkType(Q, Q, plainCard)).toBe('circle');
        expect(automaticMarkType(O, Q, plainCard)).toBe('bar');
        expect(automaticMarkType(Q, O, plainCard)).toBe('bar');
        expect(automaticMarkType(date, Q, plainCard)).toBe('line');
        expect(automaticMarkType(Q, date, plainCard)).toBe('line');
        expect(automaticMarkType(O, O, plainCard)).toBe('text');
        expect(automaticMarkType(undefined, undefined, plainCard)).toBe('text');
        expect(automaticMarkType(O, undefined, plainCard)).toBe('text');
        expect(automaticMarkType(undefined, Q, plainCard)).toBe('bar');
    });

    it('picks a square for O × O with a continuous Color (heat map)', () => {
        expect(automaticMarkType(O, O, { geoRoles: [], continuousColor: true })).toBe('square');
        // A measure on an axis still wins
        expect(automaticMarkType(O, Q, { geoRoles: [], continuousColor: true })).toBe('bar');
    });

    it('draws latitude × longitude as circles, or a filled map for areas', () => {
        const longitude: InnerPill = { ...Q, geoRole: 'longitude' };
        const latitude: InnerPill = { ...Q, geoRole: 'latitude' };
        expect(automaticMarkType(longitude, latitude, plainCard)).toBe('circle');
        expect(
            automaticMarkType(longitude, latitude, {
                geoRoles: ['state'],
                continuousColor: false,
            }),
        ).toBe('map');
        expect(
            automaticMarkType(longitude, latitude, { geoRoles: ['city'], continuousColor: false }),
        ).toBe('circle');
    });
});
