import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterBookingsForBranchAvailability,
  getActiveBranches,
  getEligibleBranchesForServices,
  getEligibleStaffForBranch,
  isItemAvailableAtBranch,
  MAX_STORE_BRANCHES,
  normalizeExternalHttpUrl,
  resolveBookingGoogleMapsInfo,
  resolveBookingLocationDisplay,
  resolveBranchSchedule,
  sanitizeStoreBranchesInput,
} from './branches.ts';
import type { Provider } from './types.ts';

test('sanitizeStoreBranchesInput handles many branches, enforces cap, and sanitizes URLs & hours', () => {
  const input = Array.from({ length: 55 }, (_, i) => ({
    name: `Branch ${i + 1}`,
    address: `Street ${i + 1}`,
    mapsUrl: i % 2 === 0 ? `https://maps.google.com/?q=${i + 1}` : 'javascript:alert(1)',
    phone: `+20100000${String(i).padStart(2, '0')}`,
    isActive: i !== 3,
    ...(i === 0 ? { openHour: 12, closeHour: 23, workingDays: ['Friday', 'Saturday'] } : {}),
  }));

  const cleaned = sanitizeStoreBranchesInput(input);
  assert.equal(cleaned.length, MAX_STORE_BRANCHES);
  assert.equal(cleaned[0].mapsUrl, 'https://maps.google.com/?q=1');
  assert.equal(cleaned[1].mapsUrl, '');
  assert.equal(cleaned[0].openHour, 12);
  assert.equal(cleaned[0].closeHour, 23);
  assert.deepEqual(cleaned[0].workingDays, ['Friday', 'Saturday']);
  assert.equal(cleaned[3].isActive, false);
  assert.equal(new Set(cleaned.map((b) => b.id)).size, MAX_STORE_BRANCHES);
});

test('branch eligibility, staff scoping, and schedule overrides', () => {
  const provider: Pick<Provider, 'openHour' | 'closeHour' | 'workingDays' | 'branches'> = {
    openHour: 10,
    closeHour: 22,
    workingDays: ['Saturday', 'Sunday', 'Monday'],
    branches: sanitizeStoreBranchesInput([
      { id: 'br_maadi', name: 'Maadi', address: 'Road 9', mapsUrl: 'https://maps.google.com/?q=maadi', openHour: 11, closeHour: 20, workingDays: ['Sunday', 'Monday'] },
      { id: 'br_zayed', name: 'Sheikh Zayed', address: 'Arkan', mapsUrl: '' },
      { id: 'br_paused', name: 'Alex', address: 'Gleem', isActive: false },
    ]),
  };

  const active = getActiveBranches(provider);
  assert.equal(active.length, 2);
  assert.deepEqual(
    active.map((b) => b.id),
    ['br_maadi', 'br_zayed'],
  );

  assert.equal(isItemAvailableAtBranch({ branchIds: [] }, 'br_maadi'), true);
  assert.equal(isItemAvailableAtBranch({ branchIds: ['br_maadi'] }, 'br_zayed'), false);

  const elig = getEligibleBranchesForServices(active, [
    { branchIds: ['br_maadi', 'br_zayed'] },
    { branchIds: ['br_zayed'] },
  ]);
  assert.deepEqual(
    elig.map((b) => b.id),
    ['br_zayed'],
  );

  const conflict = getEligibleBranchesForServices(active, [
    { branchIds: ['br_maadi'] },
    { branchIds: ['br_zayed'] },
  ]);
  assert.equal(conflict.length, 0);

  const staff = getEligibleStaffForBranch(
    [
      { id: 's1', branchIds: ['br_maadi'] },
      { id: 's2', branchIds: ['br_zayed'] },
      { id: 's3', branchIds: [] },
    ],
    'br_maadi',
  );
  assert.deepEqual(
    staff.map((s) => s.id),
    ['s1', 's3'],
  );

  const maadiSched = resolveBranchSchedule(provider, active[0]);
  assert.equal(maadiSched.openHour, 11);
  assert.equal(maadiSched.closeHour, 20);
  assert.deepEqual(maadiSched.workingDays, ['Sunday', 'Monday']);

  const zayedSched = resolveBranchSchedule(provider, active[1]);
  assert.equal(zayedSched.openHour, 10);
  assert.equal(zayedSched.closeHour, 22);
});

test('filterBookingsForBranchAvailability isolates unassigned capacity across branches while keeping named specialists busy', () => {
  const active = sanitizeStoreBranchesInput([
    { id: 'br_1', name: 'Branch 1' },
    { id: 'br_2', name: 'Branch 2' },
  ]);
  const bookings = [
    { branch_id: 'br_1', staff_member_id: '', start_time: '14:00' },
    { branch_id: 'br_2', staff_member_id: '', start_time: '15:00' },
    { branch_id: 'br_1', staff_member_id: 'st_maya', start_time: '16:00' },
    { branch_id: '', staff_member_id: '', start_time: '17:00' },
  ];

  const br1 = filterBookingsForBranchAvailability(bookings, 'br_1', active);
  assert.deepEqual(
    br1.map((b) => b.start_time),
    ['14:00', '16:00', '17:00'],
  );

  const br2 = filterBookingsForBranchAvailability(bookings, 'br_2', active);
  assert.deepEqual(
    br2.map((b) => b.start_time),
    ['15:00', '16:00'],
  );
});

test('resolveBookingLocationDisplay prefers booked branch over legacy studio address', () => {
  const loc = resolveBookingLocationDisplay(
    {
      locationMode: 'studio',
      clientAddress: '',
      branchId: 'br_zayed',
      branchName: 'Sheikh Zayed',
      branchAddress: 'Arkan Plaza',
    },
    {
      studioAddress: 'Old Maadi',
      studioMapsUrl: 'https://maps.google.com/?q=old',
      branches: [
        {
          id: 'br_zayed',
          name: 'Sheikh Zayed',
          address: 'Arkan Plaza',
          mapsUrl: 'https://maps.google.com/?q=arkan',
          phone: '',
          isActive: true,
          sortOrder: 0,
        },
      ],
    },
  );
  assert.equal(loc.branchName, 'Sheikh Zayed');
  assert.equal(loc.address, 'Arkan Plaza');
  assert.equal(loc.mapsUrl, 'https://maps.google.com/?q=arkan');
  assert.equal(loc.fullLabel, 'Sheikh Zayed — Arkan Plaza');
});

test('resolveBookingGoogleMapsInfo normalizes Google Maps links, isolates branches, and omits home visits', () => {
  assert.equal(normalizeExternalHttpUrl('maps.app.goo.gl/abc123'), 'https://maps.app.goo.gl/abc123');
  assert.equal(normalizeExternalHttpUrl('javascript:alert(1)'), '');

  // Single-location store with studio_maps_url
  const single = resolveBookingGoogleMapsInfo(
    { location_mode: 'studio', branch_id: '', branch_name: '' },
    { studio_address: '54 Shehab St', studio_maps_url: 'maps.app.goo.gl/rashma1' },
  );
  assert.equal(single.mapsUrl, 'https://maps.app.goo.gl/rashma1');
  assert.equal(single.locationLabel, '54 Shehab St');

  // Home visit suppresses studio Google Maps button
  const home = resolveBookingGoogleMapsInfo(
    { location_mode: 'home', branch_id: '', branch_name: '' },
    { studio_address: '54 Shehab St', studio_maps_url: 'https://maps.app.goo.gl/rashma1' },
  );
  assert.equal(home.mapsUrl, '');

  // Multi-branch store resolves exact booked branch link and does not leak legacy link to a branch without mapsUrl
  const branchesJson = JSON.stringify([
    { id: 'br_1', name: 'Maadi', address: 'Road 9', mapsUrl: 'https://maps.app.goo.gl/maadi', isActive: true },
    { id: 'br_2', name: 'New Cairo', address: '5th Settlement', mapsUrl: '', isActive: true },
  ]);
  const maadi = resolveBookingGoogleMapsInfo(
    { location_mode: 'studio', branch_id: 'br_1', branch_name: 'Maadi' },
    { studio_maps_url: 'https://maps.app.goo.gl/legacy', branches_json: branchesJson },
  );
  assert.equal(maadi.mapsUrl, 'https://maps.app.goo.gl/maadi');

  const newCairoNoMap = resolveBookingGoogleMapsInfo(
    { location_mode: 'studio', branch_id: 'br_2', branch_name: 'New Cairo' },
    { studio_maps_url: 'https://maps.app.goo.gl/legacy', branches_json: branchesJson },
  );
  assert.equal(newCairoNoMap.mapsUrl, '');
});
