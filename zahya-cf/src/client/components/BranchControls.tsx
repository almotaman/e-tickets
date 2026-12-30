import { ArrowDown, ArrowUp, Check, ExternalLink, MapPin, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DAYS_OF_WEEK } from '../lib/i18n.ts';
import { MAX_STORE_BRANCHES } from '../../shared/branches.ts';
import type { StoreBranch } from '../../shared/types.ts';

function formatHourRangeShort(openHour: number, closeHour: number): string {
  const pad = (h: number) => `${String(Math.max(0, Math.min(24, h))).padStart(2, '0')}:00`;
  return `${pad(openHour)}–${pad(closeHour)}`;
}

/**
 * Reusable branch multi-select chip/search picker for Services, Offers, and Staff modals.
 * Empty `value` array means "All branches".
 */
export function BranchScopePicker({
  branches,
  value,
  onChange,
  label = 'Available Branches',
}: {
  branches: StoreBranch[];
  value: string[];
  onChange: (nextIds: string[]) => void;
  label?: string;
}) {
  const [query, setQuery] = useState('');
  const activeBranches = useMemo(
    () => branches.filter((b) => b.isActive !== false || value.includes(b.id)),
    [branches, value],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeBranches;
    return activeBranches.filter(
      (b) => b.name.toLowerCase().includes(q) || b.address.toLowerCase().includes(q),
    );
  }, [activeBranches, query]);

  if (branches.length <= 1) return null;

  return (
    <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/60 p-3 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="field-label mb-0 flex items-center gap-1.5">
          <MapPin size={12} className="text-stone-500" />
          <span>{label}</span>
        </label>
        <button
          type="button"
          onClick={() => onChange([])}
          className={`rounded-lg border px-2.5 py-0.5 text-[11px] font-semibold transition ${
            value.length === 0
              ? 'border-ink bg-ink text-white'
              : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          All branches ({activeBranches.length})
        </button>
      </div>

      {activeBranches.length > 6 && (
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-stone-400"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search branches…"
            className="field-input h-8 py-1 ps-8 text-xs"
          />
        </div>
      )}

      <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
        {filtered.map((branch) => {
          const selected = value.includes(branch.id);
          return (
            <button
              key={branch.id}
              type="button"
              onClick={() =>
                onChange(
                  selected ? value.filter((id) => id !== branch.id) : [...value, branch.id],
                )
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                selected
                  ? 'border-ink bg-ink text-white'
                  : 'border-stone-200 bg-white text-stone-700 hover:border-stone-400'
              }`}
            >
              {selected && <Check size={11} />}
              <span className="max-w-[160px] truncate">{branch.name}</span>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <p className="py-1 text-[11px] text-stone-500">No branches match &ldquo;{query}&rdquo;.</p>
        )}
      </div>
    </div>
  );
}

/**
 * Clean, flat, scalable Branch Manager for Admin Settings -> Hours & Locations.
 * Supports 1 to 50 branches with search, custom hours override, pause/resume, and reorder.
 */
export function BranchesSettingsCard({
  branches,
  defaultOpenHour,
  defaultCloseHour,
  defaultWorkingDays,
  legacyStudioAddress,
  legacyStudioMapsUrl,
  onChange,
}: {
  branches: StoreBranch[];
  defaultOpenHour: number;
  defaultCloseHour: number;
  defaultWorkingDays: string[];
  legacyStudioAddress: string;
  legacyStudioMapsUrl: string;
  onChange: (next: StoreBranch[]) => void;
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const [draftName, setDraftName] = useState('');
  const [draftAddress, setDraftAddress] = useState('');
  const [draftMapsUrl, setDraftMapsUrl] = useState('');
  const [draftPhone, setDraftPhone] = useState('');
  const [draftActive, setDraftActive] = useState(true);
  const [draftCustomHours, setDraftCustomHours] = useState(false);
  const [draftOpenHour, setDraftOpenHour] = useState(defaultOpenHour);
  const [draftCloseHour, setDraftCloseHour] = useState(defaultCloseHour);
  const [draftWorkingDays, setDraftWorkingDays] = useState<string[]>(defaultWorkingDays);
  const [draftError, setDraftError] = useState('');

  const filteredWithIndex = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return branches
      .map((branch, index) => ({ branch, index }))
      .filter(({ branch }) => {
        if (!q) return true;
        return (
          branch.name.toLowerCase().includes(q) ||
          branch.address.toLowerCase().includes(q) ||
          branch.phone.toLowerCase().includes(q)
        );
      });
  }, [branches, searchQuery]);

  function openCreate() {
    setDraftError('');
    setEditingIndex(null);
    setIsCreating(true);
    const seedFromLegacy = branches.length === 0 && Boolean(legacyStudioAddress.trim());
    setDraftName(seedFromLegacy ? 'Main Branch' : '');
    setDraftAddress(seedFromLegacy ? legacyStudioAddress : '');
    setDraftMapsUrl(seedFromLegacy ? legacyStudioMapsUrl : '');
    setDraftPhone('');
    setDraftActive(true);
    setDraftCustomHours(false);
    setDraftOpenHour(defaultOpenHour);
    setDraftCloseHour(defaultCloseHour);
    setDraftWorkingDays([...defaultWorkingDays]);
  }

  function openEdit(index: number) {
    const target = branches[index];
    if (!target) return;
    setDraftError('');
    setIsCreating(false);
    setEditingIndex(index);
    setDraftName(target.name);
    setDraftAddress(target.address);
    setDraftMapsUrl(target.mapsUrl);
    setDraftPhone(target.phone);
    setDraftActive(target.isActive !== false);
    const hasCustom =
      typeof target.openHour === 'number' ||
      typeof target.closeHour === 'number' ||
      (Array.isArray(target.workingDays) && target.workingDays.length > 0);
    setDraftCustomHours(hasCustom);
    setDraftOpenHour(typeof target.openHour === 'number' ? target.openHour : defaultOpenHour);
    setDraftCloseHour(typeof target.closeHour === 'number' ? target.closeHour : defaultCloseHour);
    setDraftWorkingDays(
      Array.isArray(target.workingDays) && target.workingDays.length > 0
        ? [...target.workingDays]
        : [...defaultWorkingDays],
    );
  }

  function closeEditor() {
    setIsCreating(false);
    setEditingIndex(null);
    setDraftError('');
  }

  function commitDraft() {
    const cleanName = draftName.trim().slice(0, 80);
    if (!cleanName) {
      setDraftError('Enter a branch name.');
      return;
    }
    const cleanMaps = draftMapsUrl.trim();
    if (cleanMaps && !/^https?:\/\//i.test(cleanMaps)) {
      setDraftError('Google Maps link must start with https:// or http://.');
      return;
    }
    const existing = editingIndex !== null ? branches[editingIndex] : null;
    const slugPart =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 20) || 'branch';
    const nextBranch: StoreBranch = {
      id: existing?.id || `br_${slugPart}_${Date.now().toString(36).slice(-4)}`,
      name: cleanName,
      address: draftAddress.trim().slice(0, 200),
      mapsUrl: cleanMaps.slice(0, 500),
      phone: draftPhone.trim().slice(0, 32),
      isActive: draftActive,
      sortOrder: existing?.sortOrder ?? branches.length,
      ...(draftCustomHours
        ? {
            openHour: Math.max(0, Math.min(22, Math.round(Number(draftOpenHour) || 0))),
            closeHour: Math.max(
              Math.max(0, Math.min(22, Math.round(Number(draftOpenHour) || 0))) + 1,
              Math.min(24, Math.round(Number(draftCloseHour) || 22)),
            ),
            workingDays: draftWorkingDays.length > 0 ? [...draftWorkingDays] : [...defaultWorkingDays],
          }
        : {}),
    };

    const nextList =
      editingIndex !== null
        ? branches.map((b, i) => (i === editingIndex ? nextBranch : b))
        : [...branches, nextBranch];

    onChange(nextList.map((b, idx) => ({ ...b, sortOrder: idx })));
    closeEditor();
  }

  function moveBranch(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= branches.length) return;
    const next = [...branches];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChange(next.map((b, idx) => ({ ...b, sortOrder: idx })));
  }

  function deleteBranch(index: number) {
    const next = branches.filter((_, i) => i !== index).map((b, idx) => ({ ...b, sortOrder: idx }));
    onChange(next);
    if (editingIndex === index) closeEditor();
  }

  const editorOpen = isCreating || editingIndex !== null;

  return (
    <div className="space-y-3 border-t border-stone-200 pt-5 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MapPin size={15} className="text-stone-500" />
          <h3 className="text-sm font-semibold text-ink">Branches</h3>
          <span className="count-chip">{branches.length}</span>
        </div>
        {branches.length < MAX_STORE_BRANCHES && !editorOpen && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50"
          >
            <Plus size={13} /> Add branch
          </button>
        )}
      </div>

      {branches.length === 0 && !editorOpen && (
        <p className="rounded-xl border border-dashed border-stone-200 bg-stone-50/70 px-3.5 py-3 text-xs text-stone-500">
          Single location mode. Add branches if you operate more than one studio or outlet — customers will pick a branch while booking.
        </p>
      )}

      {editorOpen && (
        <div className="space-y-3 rounded-xl border border-stone-300 bg-stone-50/80 p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-ink">
              {isCreating ? 'New Branch' : `Edit: ${branches[editingIndex!]?.name ?? ''}`}
            </p>
            <button
              type="button"
              onClick={closeEditor}
              aria-label="Close branch editor"
              className="rounded-lg p-1 text-stone-500 hover:bg-stone-200/70 hover:text-ink"
            >
              <X size={14} />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="field-label">Branch Name *</label>
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="e.g. Mohandessin, New Cairo, Zayed"
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Branch Phone / WhatsApp</label>
              <input
                value={draftPhone}
                onChange={(e) => setDraftPhone(e.target.value)}
                placeholder="Optional"
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Address</label>
              <input
                value={draftAddress}
                onChange={(e) => setDraftAddress(e.target.value)}
                placeholder="Street, area, landmark"
                className="field-input text-xs"
              />
            </div>
            <div>
              <label className="field-label">Google Maps URL</label>
              <input
                value={draftMapsUrl}
                onChange={(e) => setDraftMapsUrl(e.target.value)}
                placeholder="https://maps.google.com/..."
                className="field-input text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-ink">
              <input
                type="checkbox"
                checked={draftActive}
                onChange={(e) => setDraftActive(e.target.checked)}
              />
              <span>Active &amp; open for bookings</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-ink">
              <input
                type="checkbox"
                checked={draftCustomHours}
                onChange={(e) => setDraftCustomHours(e.target.checked)}
              />
              <span>Custom hours for this branch</span>
            </label>
          </div>

          {draftCustomHours && (
            <div className="space-y-2.5 rounded-lg border border-stone-200 bg-white p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">Open Hour (0–22)</label>
                  <input
                    type="number"
                    min="0"
                    max="22"
                    value={draftOpenHour}
                    onChange={(e) => setDraftOpenHour(Number(e.target.value) || 0)}
                    className="field-input h-9 text-xs"
                  />
                </div>
                <div>
                  <label className="field-label">Close Hour (1–24)</label>
                  <input
                    type="number"
                    min="1"
                    max="24"
                    value={draftCloseHour}
                    onChange={(e) => setDraftCloseHour(Number(e.target.value) || 22)}
                    className="field-input h-9 text-xs"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DAYS_OF_WEEK.map((day) => {
                  const on = draftWorkingDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() =>
                        setDraftWorkingDays((cur) =>
                          cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day],
                        )
                      }
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                        on ? 'border-ink bg-ink text-white' : 'border-stone-200 bg-stone-50 text-stone-600'
                      }`}
                    >
                      {day.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {draftError && (
            <p role="alert" className="text-[11px] font-semibold text-rose-700">
              {draftError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={closeEditor}
              className="rounded-lg border border-stone-200 bg-white px-3 py-1.5 font-semibold text-stone-700 hover:bg-stone-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={commitDraft}
              className="rounded-lg bg-ink px-3.5 py-1.5 font-semibold text-white hover:bg-stone-800"
            >
              {isCreating ? 'Add Branch' : 'Apply Branch'}
            </button>
          </div>
          <p className="text-[10.5px] text-stone-500">
            Click &ldquo;Save Changes&rdquo; at the top when you&apos;re done editing branches.
          </p>
        </div>
      )}

      {branches.length >= 5 && (
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-stone-400"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search branches…"
            className="field-input h-9 py-1.5 ps-8 text-xs"
          />
        </div>
      )}

      {branches.length > 0 && (
        <div className="max-h-80 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200 bg-white">
          {filteredWithIndex.map(({ branch, index }) => {
            const hasCustomHours =
              typeof branch.openHour === 'number' && typeof branch.closeHour === 'number';
            return (
              <div
                key={branch.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-semibold text-ink">{branch.name}</span>
                    <span className="status-tag py-0 text-[10px]">
                      <span
                        className={`h-[5px] w-[5px] rounded-full ${
                          branch.isActive !== false ? 'bg-emerald-600' : 'bg-stone-400'
                        }`}
                      />
                      {branch.isActive !== false ? 'Active' : 'Paused'}
                    </span>
                    <span className="text-[10.5px] text-stone-500 tabular-nums">
                      {hasCustomHours
                        ? formatHourRangeShort(branch.openHour!, branch.closeHour!)
                        : 'Store hours'}
                    </span>
                  </div>
                  {(branch.address || branch.phone) && (
                    <p className="mt-0.5 truncate text-[11px] text-stone-500">
                      {[branch.address, branch.phone].filter(Boolean).join(' · ')}
                      {branch.mapsUrl && (
                        <>
                          {' · '}
                          <a
                            href={branch.mapsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-stone-600 underline hover:text-ink"
                          >
                            Maps <ExternalLink size={9} />
                          </a>
                        </>
                      )}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={index === 0}
                    aria-label="Move branch up"
                    onClick={() => moveBranch(index, -1)}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-50 disabled:opacity-35"
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={index === branches.length - 1}
                    aria-label="Move branch down"
                    onClick={() => moveBranch(index, 1)}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-50 disabled:opacity-35"
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Edit ${branch.name}`}
                    onClick={() => openEdit(index)}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-50"
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${branch.name}`}
                    onClick={() => deleteBranch(index)}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-stone-200 text-stone-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })}
          {filteredWithIndex.length === 0 && (
            <p className="px-3.5 py-4 text-center text-[11px] text-stone-500">
              No branches match &ldquo;{searchQuery}&rdquo;.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
