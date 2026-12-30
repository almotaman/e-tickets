import {
  Check,
  Gift,
  Instagram,
  Pencil,
  Plus,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { FloatingSelectionToolbar, HoldToConfirmButton } from './MotionPrimitives.tsx';
import { BranchScopePicker } from './BranchControls.tsx';
import { CurrencyPicker } from './CurrencyControls.tsx';
import {
  computeOfferSavingsPercent,
  getOfferOriginalPriceForCurrency,
  isOfferExpired,
  suggestOfferBundleDefaults,
} from '../../shared/igGrowth.ts';
import {
  formatCurrency,
  formatDurationLabel,
  getServicePriceLines,
  parseCurrencyMode,
} from '../../shared/pricing.ts';
import type { CurrencyMode, Provider, Service, StoreTeamMember } from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function cairoTodayYmd(): string {
  const cairo = new Date(Date.now() + 2 * 60 * 60 * 1000);
  return cairo.toISOString().slice(0, 10);
}

export function AdminOffersTab({
  provider,
  offers,
  services,
  staffMembers,
  adminFetch,
  uploadMedia,
  onSaved,
  onError,
  onLaunchIgPromo,
}: {
  provider: Provider;
  offers: Service[];
  services: Service[];
  staffMembers: StoreTeamMember[];
  adminFetch: AuthedFetcher;
  uploadMedia: (f: File) => Promise<string>;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  onLaunchIgPromo?: (offer: Service, triggerType: 'comment' | 'story_reply') => void;
}) {
  const [editing, setEditing] = useState<Service | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [title, setTitle] = useState('');
  const [badgeLabel, setBadgeLabel] = useState('');
  const [category, setCategory] = useState('Offers');
  const [includedServiceIds, setIncludedServiceIds] = useState<string[]>([]);
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [bufferMinutes, setBufferMinutes] = useState(0);
  const [currencyMode, setCurrencyMode] = useState<CurrencyMode>(provider.currencyMode);
  const [offerPrices, setOfferPrices] = useState<Record<string, number>>({});
  const [originalPrices, setOriginalPrices] = useState<Record<string, number>>({});
  const [depositAmount, setDepositAmount] = useState(0);
  const [validUntil, setValidUntil] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [description, setDescription] = useState('');
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const descRef = useRef<HTMLTextAreaElement | null>(null);

  const todayYmd = useMemo(() => cairoTodayYmd(), []);
  const activeCurrencies = useMemo(() => parseCurrencyMode(currencyMode, ['EGP']), [currencyMode]);

  const bundleSuggestion = useMemo(() => {
    const chosen = services.filter((s) => includedServiceIds.includes(s.id));
    return suggestOfferBundleDefaults(chosen, activeCurrencies);
  }, [activeCurrencies, includedServiceIds, services]);

  function openNew() {
    setEditing(null);
    setTitle('');
    setBadgeLabel('عرض خاص');
    setCategory('Offers');
    setIncludedServiceIds([]);
    setDurationMinutes(60);
    setBufferMinutes(0);
    setCurrencyMode(provider.currencyMode);
    setOfferPrices({});
    setOriginalPrices({});
    setDepositAmount(0);
    setValidUntil('');
    setImageUrl('');
    setDescription('');
    setStaffIds([]);
    setBranchIds([]);
    setShowForm(true);
  }

  function openEdit(offer: Service) {
    setEditing(offer);
    setTitle(offer.title);
    setBadgeLabel(offer.badgeLabel || '');
    setCategory(offer.category || 'Offers');
    setIncludedServiceIds(offer.includedServiceIds ?? []);
    setDurationMinutes(offer.durationMinutes);
    setBufferMinutes(offer.bufferMinutes);
    setCurrencyMode(offer.currencyMode);
    setOfferPrices({
      ...(offer.prices ?? {}),
      ...(offer.priceEgp > 0 ? { EGP: offer.priceEgp } : {}),
      ...(offer.priceSdg > 0 ? { SDG: offer.priceSdg } : {}),
    });
    setOriginalPrices({ ...(offer.originalPrices ?? {}) });
    setDepositAmount(offer.depositAmount);
    setValidUntil(offer.validUntil || '');
    setImageUrl(offer.imageUrl);
    setDescription(offer.description);
    setStaffIds(offer.staffIds ?? []);
    setBranchIds(offer.branchIds ?? []);
    setShowForm(true);
  }

  function applyBundleSuggestion() {
    if (includedServiceIds.length === 0) return;
    setDurationMinutes(bundleSuggestion.durationMinutes);
    setOriginalPrices((prev) => ({ ...prev, ...bundleSuggestion.originalPrices }));
    if (bundleSuggestion.staffIds.length > 0) {
      setStaffIds(bundleSuggestion.staffIds);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving || uploading) return;
    setSaving(true);
    onError('');
    try {
      const pricesPayload: Record<string, number> = {};
      const originalPayload: Record<string, number> = {};
      for (const code of activeCurrencies) {
        pricesPayload[code] = Math.max(0, Number(offerPrices[code]) || 0);
        const origVal = Math.max(0, Number(originalPrices[code]) || 0);
        if (origVal > 0) originalPayload[code] = origVal;
      }

      const payload = {
        itemType: 'offer',
        title,
        badgeLabel,
        category,
        includedServiceIds: includedServiceIds.filter((id) => services.some((s) => s.id === id)),
        durationMinutes,
        bufferMinutes,
        currencyMode,
        prices: pricesPayload,
        originalPrices: originalPayload,
        priceEgp: pricesPayload.EGP ?? 0,
        priceSdg: pricesPayload.SDG ?? 0,
        depositAmount,
        validUntil: validUntil.trim(),
        imageUrl,
        description,
        staffIds: staffIds.filter((id) => staffMembers.some((s) => s.id === id)),
        branchIds,
      };

      const res = await adminFetch(
        editing ? `/api/admin/offers/${encodeURIComponent(editing.id)}` : '/api/admin/offers',
        {
          method: editing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not save offer.');
      setShowForm(false);
      await onSaved('Offer saved!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(offer: Service) {
    await adminFetch(`/api/admin/offers/${encodeURIComponent(offer.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !offer.isActive }),
    });
    await onSaved(offer.isActive ? 'Offer paused.' : 'Offer activated.');
  }

  async function remove(offer: Service) {
    await adminFetch(`/api/admin/offers/${encodeURIComponent(offer.id)}`, { method: 'DELETE' });
    await onSaved('Offer deleted.');
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-medium">Offers &amp; Packages</h2>
        <button type="button" onClick={openNew} className="primary-button min-h-10 bg-ink px-4 text-xs">
          <Plus size={15} /> Add Offer
        </button>
      </div>

      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowForm(false)}
        >
          <form
            onSubmit={save}
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[90vh] w-full max-w-2xl gap-4 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl sm:grid-cols-2 sm:p-6"
          >
            <div className="flex items-center justify-between gap-3 border-b border-stone-100 pb-3 sm:col-span-2">
              <div className="flex items-center gap-2">
                <Gift size={18} className="text-amber-700" />
                <h3 className="font-display text-2xl font-medium">
                  {editing ? `Edit: ${editing.title}` : 'Add Offer or Package'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="field-label">Offer / Package Name *</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Bridal Glow Package / عرض العروسة"
                className="field-input"
              />
            </div>

            <div>
              <label className="field-label">Promo Badge (optional)</label>
              <input
                value={badgeLabel}
                onChange={(e) => setBadgeLabel(e.target.value)}
                placeholder="e.g. خصم 30% · Flash Offer"
                maxLength={40}
                className="field-input"
              />
            </div>

            <div>
              <label className="field-label">Category</label>
              <input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Offers"
                className="field-input"
              />
            </div>

            <div>
              <label className="field-label">Valid Until (optional)</label>
              <input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                className="field-input"
              />
            </div>

            {services.length > 0 && (
              <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="field-label mb-0">Included Services (optional package builder)</label>
                  {includedServiceIds.length > 0 && (
                    <button
                      type="button"
                      onClick={applyBundleSuggestion}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
                    >
                      <Sparkles size={11} /> Auto-fill original price &amp; {bundleSuggestion.durationMinutes}m duration
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-stone-500">
                  Pick services included in this package (or leave blank for a standalone promotional offer).
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {services.map((svc) => {
                    const selected = includedServiceIds.includes(svc.id);
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() =>
                          setIncludedServiceIds((prev) =>
                            prev.includes(svc.id) ? prev.filter((id) => id !== svc.id) : [...prev, svc.id],
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                          selected
                            ? 'border-ink bg-ink text-white'
                            : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                        }`}
                      >
                        {selected && <Check size={11} />}
                        {svc.title}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="sm:col-span-2">
              <label className="field-label">Currencies for this offer</label>
              <CurrencyPicker
                value={currencyMode}
                onChange={setCurrencyMode}
                extraSuggestedCodes={parseCurrencyMode(provider.currencyMode)}
                helperText="Toggle currencies or add any custom currency code for this offer."
              />
            </div>

            {activeCurrencies.map((code) => {
              const offerAmt = Number(offerPrices[code]) || 0;
              const origAmt = Number(originalPrices[code]) || 0;
              const savings = computeOfferSavingsPercent(offerAmt, origAmt);
              return (
                <div
                  key={code}
                  className="grid gap-2.5 rounded-xl border border-stone-200 bg-stone-50/40 p-3 sm:col-span-2 sm:grid-cols-2"
                >
                  <div>
                    <label className="field-label">Offer Price ({code}) *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={offerPrices[code] ?? 0}
                      onChange={(e) => {
                        const nextVal = Number(e.target.value) || 0;
                        setOfferPrices((prev) => ({ ...prev, [code]: nextVal }));
                      }}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label className="field-label">Original Price Before Discount ({code})</label>
                      {savings !== null && (
                        <span className="status-tag py-0.5 text-[10px]">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                          -{savings}% OFF
                        </span>
                      )}
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={originalPrices[code] ?? 0}
                      onChange={(e) => {
                        const nextVal = Number(e.target.value) || 0;
                        setOriginalPrices((prev) => ({ ...prev, [code]: nextVal }));
                      }}
                      placeholder="Optional strikethrough price"
                      className="field-input"
                    />
                  </div>
                </div>
              );
            })}

            <div>
              <label className="field-label">Duration (minutes)</label>
              <input
                type="number"
                min="15"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value) || 60)}
                className="field-input"
              />
            </div>
            <div>
              <label className="field-label">
                Deposit Amount ({activeCurrencies[0] || 'EGP'} · 0 = store {provider.depositPercent}%)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={depositAmount}
                onChange={(e) => setDepositAmount(Number(e.target.value) || 0)}
                className="field-input"
              />
            </div>

            <div className="relative sm:col-span-2">
              <label className="field-label">Offer Details / What&apos;s Included</label>
              <FloatingSelectionToolbar
                textareaRef={descRef}
                value={description}
                onChangeValue={setDescription}
              />
              <textarea
                ref={descRef}
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe everything included in this offer or package…"
                className="field-input"
              />
            </div>

            {(provider.branches?.length ?? 0) > 1 && (
              <BranchScopePicker
                branches={provider.branches ?? []}
                value={branchIds}
                onChange={setBranchIds}
                label="Branches offering this deal"
              />
            )}

            {staffMembers.length > 0 && (
              <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="field-label mb-0">Staff for this offer</label>
                  <button
                    type="button"
                    onClick={() => setStaffIds([])}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      staffIds.length === 0
                        ? 'border-ink bg-ink text-white'
                        : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    All active staff ({staffMembers.length})
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  {staffMembers.map((member) => {
                    const selected = staffIds.includes(member.id);
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() =>
                          setStaffIds((cur) =>
                            cur.includes(member.id) ? cur.filter((x) => x !== member.id) : [...cur, member.id],
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                          selected
                            ? 'border-ink bg-ink text-white'
                            : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                        }`}
                      >
                        {selected && <Check size={12} />}
                        {member.displayName}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
              {imageUrl && (
                <img
                  src={imageUrl}
                  alt={title || 'Offer'}
                  className="h-12 w-12 shrink-0 rounded-lg border border-stone-200 bg-stone-50 object-contain"
                />
              )}
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-xs font-medium">
                <Upload size={13} />
                <span>{uploading ? 'Uploading…' : 'Upload offer image'}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setUploading(true);
                    void uploadMedia(file)
                      .then(setImageUrl)
                      .catch((err: unknown) => onError(err instanceof Error ? err.message : 'Upload failed'))
                      .finally(() => setUploading(false));
                  }}
                />
              </label>
              <input
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="Or paste image URL…"
                className="field-input flex-1 text-xs"
              />
            </div>

            <div className="flex gap-2 border-t border-stone-100 pt-3 sm:col-span-2">
              <button type="submit" disabled={saving || uploading} className="primary-button bg-ink">
                {saving ? 'Saving…' : 'Save Offer'}
              </button>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-[10px] border border-stone-200 px-4 text-sm font-medium hover:bg-stone-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {offers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center space-y-3">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-amber-50 text-amber-800">
            <Gift size={22} />
          </div>
          <h3 className="font-display text-xl">No offers or packages yet</h3>
          <p className="mx-auto max-w-md text-xs leading-5 text-stone-600">
            Bundle multiple services with a discount or create a seasonal Story offer — customers can book it straight from your Storefront or Instagram Comment / Story DMs.
          </p>
          <button type="button" onClick={openNew} className="primary-button bg-ink text-xs">
            <Plus size={14} /> Create First Offer
          </button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {offers.map((offer) => {
            const lines = getServicePriceLines(provider, offer);
            const main = lines[0];
            const origMain = main ? getOfferOriginalPriceForCurrency(offer, main.currency) : 0;
            const pct = main ? computeOfferSavingsPercent(main.amount, origMain) : null;
            const expired = isOfferExpired(offer, todayYmd);
            const includedNames = (offer.includedServiceIds ?? [])
              .map((id) => services.find((s) => s.id === id)?.title)
              .filter((x): x is string => Boolean(x));

            return (
              <article
                key={offer.id}
                className={`flex flex-col justify-between rounded-2xl border bg-white p-4 ${
                  offer.isActive && !expired ? 'border-stone-200' : 'border-stone-200 opacity-75'
                }`}
              >
                <div>
                  {offer.imageUrl && (
                    <img
                      src={offer.imageUrl}
                      alt={offer.title}
                      className="mb-3 aspect-[16/10] w-full rounded-xl bg-stone-100 object-cover"
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-md bg-ink px-2 py-0.5 text-[10.5px] font-semibold text-white">
                      <Tag size={10} /> {offer.badgeLabel || 'Offer'}
                    </span>
                    {pct !== null && !(offer.badgeLabel && /\d+\s*%/.test(offer.badgeLabel)) && (
                      <span className="status-tag py-0.5 text-[10.5px]">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                        -{pct}%
                      </span>
                    )}
                    {expired && (
                      <span className="status-tag py-0.5 text-[10.5px]">
                        <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />
                        Expired
                      </span>
                    )}
                  </div>
                  <h3 className="mt-2 font-display text-lg">{offer.title}</h3>
                  <div className="mt-1 flex flex-wrap items-baseline gap-2 text-xs">
                    <span className="font-semibold text-ink">
                      {lines.map((l) => formatCurrency(l.amount, l.currency)).join(' / ')}
                    </span>
                    {origMain > 0 && main && origMain > main.amount && (
                      <span className="text-stone-400 line-through">
                        {formatCurrency(origMain, main.currency)}
                      </span>
                    )}
                    <span className="text-stone-500">· {formatDurationLabel(offer.durationMinutes)}</span>
                  </div>
                  {includedNames.length > 0 && (
                    <p className="mt-1.5 text-[11px] text-stone-600">
                      Includes: {includedNames.join(' + ')}
                    </p>
                  )}
                  {offer.validUntil && (
                    <p className="mt-1 text-[11px] text-stone-500">Valid until {offer.validUntil}</p>
                  )}
                </div>

                <div className="mt-4 space-y-2 border-t border-stone-100 pt-3">
                  {onLaunchIgPromo && (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => onLaunchIgPromo(offer, 'story_reply')}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
                      >
                        <Instagram size={11} /> Story Reply DM
                      </button>
                      <button
                        type="button"
                        onClick={() => onLaunchIgPromo(offer, 'comment')}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1.5 text-[11px] font-semibold text-ink hover:bg-stone-100"
                      >
                        <Instagram size={11} /> Comment-to-DM
                      </button>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(offer)}
                      className="flex-1 rounded-lg border border-stone-200 py-1.5 text-xs font-medium hover:bg-stone-50"
                    >
                      <Pencil size={12} className="inline me-1" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleActive(offer)}
                      className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium"
                    >
                      {offer.isActive ? 'Pause' : 'Activate'}
                    </button>
                    <HoldToConfirmButton
                      compact
                      ariaLabel="Hold to delete offer"
                      icon={<Trash2 size={13} />}
                      onConfirm={() => remove(offer)}
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
